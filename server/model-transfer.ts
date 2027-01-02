import { createReadStream } from 'node:fs'
import { readFile, readdir } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import os from 'node:os'
import path from 'node:path'
import { createInterface } from 'node:readline'
import { buildSeededPromptBody } from '../shared/chat-request-seeding-copy.js'
import { getChatMessageAttachments } from '../shared/chat-attachments.js'
import type { ChatMessage, ChatRequest } from '../shared/schema.js'
import { accountHome, useAccountHome } from './provider-accounts.js'
import { getAppDataDir } from './app-paths.js'
import { inferClaudeWindow } from './claude-context-window.js'
import { parseClaudeToolResults, type ClaudeToolResult } from './claude-tool-result.js'
import { loadCompactedCardHistorySnapshot, mergeArchiveRecallSnapshots } from './compacted-card-history.js'
import { locateClaudeSession, resolveNativeSessionHomes } from './native-session-exists.js'
import { findGeminiSessionCandidates, GEMINI_CLI_TOKEN_LIMIT, readGeminiJsonlMessages } from './gemini-session-usage.js'
import { sliceMessagesAfterRouteSync } from '../shared/route-session-sync.js'

type Evidence = {
  input?: string
  result?: ClaudeToolResult
  images?: string[]
}

type Transfer = NonNullable<ChatRequest['modelTransfer']>
type Entry = { message: ChatMessage; text: string; images: string[]; dialogue: boolean }

const record = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const parseRecord = (text: string) => {
  try {
    const value: unknown = JSON.parse(text)
    return record(value) ? value : undefined
  } catch {
    return undefined
  }
}

const isInWorkspace = (workspace: string, cwd: unknown) => {
  if (typeof cwd !== 'string' || !path.isAbsolute(cwd)) return false
  const relative = path.relative(workspace, cwd)
  return !path.isAbsolute(relative) && relative !== '..' && !relative.startsWith('..' + path.sep)
}

const readToolImages = (blocks: unknown[]) => blocks.flatMap(block => {
  if (!record(block) || block.type !== 'image' || !record(block.source)) return []
  const { type, media_type: mime, data } = block.source
  return type === 'base64' && typeof mime === 'string' && /^image\/(png|jpeg|webp|gif)$/.test(mime) &&
    typeof data === 'string' && /^[A-Za-z0-9+/]+={0,2}$/.test(data)
    ? ['data:' + mime + ';base64,' + data] : []
})

// 2026-12-17：同一长会话的 78 个工具在原生转录里有 156 次 tool_use，保存后的
// 命令预览只剩首尾 512 字。只按卡中已有的调用 ID 回填，不能按位置配对或读整条转录：
// 分叉、子链、同会话后续的新指令都不属于这次交接。
const readClaudeEvidence = async (
  source: Transfer['source'], workspace: string, ids: Set<string>, env: NodeJS.ProcessEnv,
) => {
  const evidence = new Map<string, Evidence>()
  const id = source.sourceSessionId
  if (source.sourceProvider !== 'claude' || !id || ids.size === 0 ||
    !/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(id)) return evidence
  const file = await locateClaudeSession(id, env)
  if (!file) return evidence
  const lines = createInterface({ input: createReadStream(file, 'utf8'), crlfDelay: Infinity })
  for await (const line of lines) {
    if (!line.includes('tool_use') && !line.includes('tool_result')) continue
    const row = parseRecord(line)
    if (!row || row.isSidechain || row.sessionId !== id || !isInWorkspace(workspace, row.cwd) ||
        !record(row.message) || row.message.role !== row.type || !Array.isArray(row.message.content)) continue
    for (const block of row.message.content) {
      if (!record(block)) continue
      if (row.type === 'assistant' && block.type === 'tool_use' && typeof block.id === 'string' &&
          ids.has(block.id) && record(block.input)) {
        const item = evidence.get(block.id) ?? {}
        item.input = JSON.stringify(block.input)
        evidence.set(block.id, item)
      }
      if (row.type !== 'user' || block.type !== 'tool_result' ||
          typeof block.tool_use_id !== 'string' || !ids.has(block.tool_use_id)) continue
      const item = evidence.get(block.tool_use_id) ?? {}
      const content = block.content
      if (Array.isArray(content)) {
        const images = readToolImages(content)
        if (images.length) item.images = images
        block.content = content.filter(part => record(part) && part.type === 'text')
      }
      const [result] = parseClaudeToolResults({ content: [block] })
      if (result && (!item.result || result.text.length > item.result.text.length)) item.result = result
      evidence.set(block.tool_use_id, item)
    }
  }
  return evidence
}

const codexHome = (env: NodeJS.ProcessEnv) => env.CODEX_HOME?.trim() ||
  path.join(env.CHILL_VIBE_EXTERNAL_HISTORY_HOME || env.USERPROFILE || env.HOME || os.homedir(), '.codex')

const findRollout = async (root: string, id: string) => {
  const list = (dir: string) => readdir(dir).catch(() => [] as string[])
  const sessions = path.join(root, 'sessions')
  // Newest days first. Custom CODEX_HOME must win over the process user's default home.
  for (const year of (await list(sessions)).reverse()) {
    if (!/^\d{4}$/.test(year)) continue
    for (const month of (await list(path.join(sessions, year))).reverse()) {
      if (!/^\d{2}$/.test(month)) continue
      const parent = path.join(sessions, year, month)
      for (const day of (await list(parent)).reverse()) {
        if (!/^\d{2}$/.test(day)) continue
        const dir = path.join(parent, day)
        const file = (await list(dir)).find(name => name.startsWith('rollout-') && name.endsWith('-' + id + '.jsonl'))
        if (file) return path.join(dir, file)
      }
    }
  }
}

const textResult = (toolUseId: string, text: string, exitCode: number | null = null): ClaudeToolResult =>
  ({ toolUseId, text, exitCode, isError: exitCode !== null && exitCode !== 0 })

const readCodexEvidence = async (id: string, workspace: string, ids: Set<string>, env: NodeJS.ProcessEnv) => {
  const evidence = new Map<string, Evidence>()
  const roots = env.CODEX_HOME?.trim()
    ? [env.CODEX_HOME.trim()]
    : resolveNativeSessionHomes(env).map(home => path.join(home, '.codex'))
  let file: string | undefined
  for (const root of roots) {
    file = await findRollout(root, id)
    if (file) break
  }
  if (!file) return evidence
  let verified = false
  for await (const line of createInterface({input:createReadStream(file,'utf8'), crlfDelay:Infinity})) {
    const row = parseRecord(line)
    if (!row || !record(row.payload)) continue
    const p = row.payload
    if (row.type === 'session_meta') {
      verified = p.id === id && typeof p.cwd === 'string' && path.relative(workspace, p.cwd) === ''
      if (!verified) break
      continue
    }
    if (!verified) continue
    // 0.177.3: 58/58 commands matched the inner completed item; outer call_id matched none.
    // Never pair a sibling agent's completion by ordinal or import its reasoning.
    if (row.type === 'event_msg' && p.type === 'item_completed' && p.thread_id === id && record(p.item)) {
      const item = p.item
      if (typeof item.id !== 'string' || !ids.has(item.id)) continue
      if (item.type === 'CommandExecution' && typeof item.aggregated_output === 'string') {
        evidence.set(item.id, {result:textResult(item.id, item.aggregated_output,
          typeof item.exit_code === 'number' ? item.exit_code : null)})
      }
      if (item.type === 'McpToolCall' && record(item.result) && Array.isArray(item.result.content)) {
        const text = item.result.content.flatMap(c => record(c) && c.type === 'text' && typeof c.text === 'string' ? [c.text] : [])
        if (text.length) evidence.set(item.id,{result:textResult(item.id,text.join('\n'))})
      }
    }
    if (row.type === 'response_item' && typeof p.call_id === 'string' && ids.has(p.call_id) &&
        (p.type === 'function_call_output' || p.type === 'custom_tool_call_output') && typeof p.output === 'string' &&
        !evidence.has(p.call_id)) {
      evidence.set(p.call_id, {result:textResult(p.call_id, p.output)})
    }
  }
  return evidence
}

const readGeminiEvidence = async (id: string, workspace: string, ids: Set<string>, env: NodeJS.ProcessEnv) => {
  const evidence = new Map<string, Evidence>()
  const hash = createHash('sha256').update(path.resolve(workspace)).digest('hex')
  // 2026-12-17: os.homedir() pointed at Codex's isolated USERPROFILE. 0/86 Gemini
  // outputs matched there, 86/86 in HOME. An explicit CLI home still takes priority.
  const homes = env.GEMINI_CLI_HOME?.trim() ? [env.GEMINI_CLI_HOME.trim()] : resolveNativeSessionHomes(env)
  const candidates = await Promise.all(homes.map(GEMINI_CLI_HOME => findGeminiSessionCandidates(id, { GEMINI_CLI_HOME })))
  for (const {file,isJsonl} of candidates.flat()) {
    const project = path.dirname(path.dirname(file))
    const root = (await readFile(path.join(project,'.project_root'),'utf8').catch(()=>'')).trim()
    if (root ? path.relative(workspace,root) !== '' : path.basename(project) !== hash) continue
    const raw = await readFile(file,'utf8')
    const legacy = isJsonl ? undefined : parseRecord(raw)
    const messages = isJsonl ? readGeminiJsonlMessages(raw,id) : legacy?.sessionId === id ? legacy.messages : undefined
    if (!Array.isArray(messages)) continue
    for (const message of messages) {
      if (!record(message) || message.type !== 'gemini' || !Array.isArray(message.toolCalls)) continue
      for (const call of message.toolCalls) {
        if (!record(call) || typeof call.id !== 'string' || !ids.has(call.id)) continue
        const outputs: string[] = []
        const images: string[] = []
        for (const part of Array.isArray(call.result) ? call.result : []) {
          if (!record(part)) continue
          if (record(part.functionResponse) && record(part.functionResponse.response)) {
            const {output,error} = part.functionResponse.response
            if (typeof output === 'string') outputs.push(output)
            else if (typeof error === 'string') outputs.push(error)
          }
          if (record(part.inlineData)) images.push(...readToolImages([{type:'image',source:{
            type:'base64',media_type:part.inlineData.mimeType,data:part.inlineData.data,
          }}]))
        }
        const text = outputs.join('\n') || (typeof call.resultDisplay === 'string' ? call.resultDisplay : '')
        evidence.set(call.id, {input: record(call.args) ? JSON.stringify(call.args) : undefined,
          result: textResult(call.id,text), images})
      }
    }
    break
  }
  return evidence
}

const readEvidence = async (transfer: Transfer, messages: ChatMessage[], request: ChatRequest, env: NodeJS.ProcessEnv) => {
  const sources = [transfer.source, ...transfer.otherSources ?? []]
  const evidence = new Map<string, Evidence>()
  for (const source of sources) {
    const { sourceProvider: provider, sourceSessionId: id } = source
    if (!id || !/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(id)) continue
    const ids = new Set(messages.filter(m=>m.meta?.provider === provider).map(toolId).filter((key): key is string=>!!key))
    if (!ids.size) continue
    try {
      const sourceEnv = { ...env }
      const home = accountHome(provider, source.sourceAccountId)
      if (home) useAccountHome(provider, {env:sourceEnv, args:[]}, home)
      const results = provider === 'claude' ? await readClaudeEvidence(source,request.workspacePath,ids,sourceEnv)
        : provider === 'codex' ? await readCodexEvidence(id,request.workspacePath,ids,sourceEnv)
        : await readGeminiEvidence(id,request.workspacePath,ids,sourceEnv)
      for (const [key, result] of results) evidence.set(provider + ':' + key,result)
    } catch {
      // A missing or concurrently rotating transcript must not discard the other providers' evidence.
    }
  }
  return evidence
}

// Codex 0.177.3 rejects more than 1,048,576 input characters before any model call.
// UTF-8 bytes bound text tokens conservatively. This is a send budget, never a usage reading.
const inputCharacterLimit = 1_048_576
const imageReserve = 4096
const defaultNativeCodexWindow = 128_000
const positive = (n: unknown) => typeof n === 'number' && Number.isSafeInteger(n) && n > 0 ? n : undefined

export const readCodexModel = async (id: string, env: NodeJS.ProcessEnv) => {
  const cache = await readFile(path.join(codexHome(env), 'models_cache.json'), 'utf8').catch(() => '')
  const models = parseRecord(cache)?.models
  const model: unknown = Array.isArray(models) && models.find(m => record(m) && m.slug === id)
  return record(model) ? model : undefined
}

export const codexMaximum = (model: Record<string, unknown> | undefined) => positive(model?.max_context_window)

export const readConfiguredCodexWindow = async (env: NodeJS.ProcessEnv) => {
  const config = await readFile(path.join(codexHome(env), 'config.toml'), 'utf8').catch(() => '')
  const top = config.split(/^\s*\[/m, 1)[0]
  return positive(Number(/^\s*model_context_window\s*=\s*([\d_]+)\s*(?:#.*)?$/m.exec(top)?.[1]?.replaceAll('_', '')))
}

export const readCodexWindow = async (
  id: string, env: NodeJS.ProcessEnv,
  { fallbackBase, customRoute = Boolean(env.OPENAI_BASE_URL?.trim()) }: { fallbackBase?: number; customRoute?: boolean } = {},
) => {
  const [model, configured] = await Promise.all([readCodexModel(id, env), readConfiguredCodexWindow(env)])
  if (!model) return
  const base = positive(model.context_window) ?? fallbackBase
  if (!base) return
  const max = codexMaximum(model) ?? base
  const percent = Math.min(positive(model.effective_context_window_percent) ?? 95, 100)
  // An endpoint can reuse an official slug without supporting its extended window.
  const target = configured ?? (customRoute ? base : max)
  const effective = Math.floor(Math.min(target, max) * percent / 100)
  return fallbackBase === undefined ? positive(effective) : effective
}

const readBudget = async (request: ChatRequest, env: NodeJS.ProcessEnv, launchWindow?: number) => {
  const reserve = Buffer.byteLength(request.systemPrompt) + request.attachments.length * imageReserve
  const prior = request.sessionId ? request.modelTransfer?.priorUsage : undefined
  const available = (size: number) => Math.floor(size * 0.8) - reserve - (prior?.used ?? 0)
  const remaining = (size: number) => available(Math.min(prior?.size ?? size, size))
  // A parked Pi session may predate a window change. Its usage is still relevant,
  // but the old capacity cannot override the window registered for this turn.
  if (request.agentEngine) return launchWindow ? available(launchWindow) : remaining(128_000)
  if (launchWindow) return Math.min(inputCharacterLimit, remaining(launchWindow))
  if (request.provider === 'gemini') return remaining(GEMINI_CLI_TOKEN_LIMIT)
  if (request.provider === 'claude') {
    // 200k 只作为完全未知时的保守发送预算，不能封顶已知的大窗口或写回占用读数。
    return remaining(inferClaudeWindow(request.model ?? '', env) ?? prior?.size ?? 200_000)
  }
  // A partial cache can still constrain native handoff. Pi requires an evidenced base to set its window.
  const budget = await readCodexWindow(request.model, env, { fallbackBase: defaultNativeCodexWindow }) ?? defaultNativeCodexWindow
  return Math.min(inputCharacterLimit, remaining(budget))
}

const toolId = (m: ChatMessage) => m.role === 'assistant' && m.meta?.provider &&
  ['command', 'tool', 'edits', 'todo', 'ask-user'].includes(m.meta.kind) ? m.meta.itemId : undefined

const formatEntry = (message: ChatMessage, evidence?: Evidence): Entry => {
  const { role, content, meta } = message
  const lines = [role === 'user' ? 'User:' : 'Assistant:']
  const files = getChatMessageAttachments(message).filter(file => file.mimeType !== 'audio/wav')
  if (files.length) lines.push('Attachments: ' + files.map(file => file.fileName).join(', '))
  if (content.trim()) lines.push(content)
  const data = meta?.structuredData ? parseRecord(meta.structuredData) : undefined
  const result = evidence?.result
  if (data && meta?.kind === 'command') {
    const input = evidence?.input ? parseRecord(evidence.input) : undefined
    lines.push('Command: ' + String(input?.command ?? data.command ?? ''),
      'Exit code: ' + String(result?.exitCode ?? data.exitCode ?? 'unknown'))
    const output = result?.text || data.output
    if (output) lines.push('Output:\n' + String(output))
  } else {
    if (meta?.structuredData) lines.push((meta.kind ?? 'Activity') + ': ' + meta.structuredData)
    if (evidence?.input) lines.push('Input: ' + evidence.input)
    if (result?.text) lines.push((result.isError ? 'Error:\n' : 'Output:\n') + result.text)
  }
  const images = evidence?.images ?? []
  if (images.length) lines.push('Tool images: ' + images.length)
  return { message, text: lines.join('\n'), images, dialogue: role === 'user' || Boolean(content.trim()) }
}

const pack = (entries: Entry[], budget: number, request: ChatRequest) => {
  const inlineImages = !request.agentEngine && request.provider === 'codex'
  const included = new Set(request.attachments.map(file => file.id))
  const selected = new Set<Entry>()
  const keep = (entry: Entry) => {
    if (selected.has(entry)) return
    const cost = Buffer.byteLength(entry.text) + 2 + entry.images.length * (inlineImages ? imageReserve : 160)
    if (cost > budget) return
    budget -= cost
    selected.add(entry)
  }
  const firstUser = entries.find(entry => entry.message.role === 'user')
  if (firstUser) keep(firstUser)
  for (let i = entries.length - 1; i >= 0; i--) if (entries[i].dialogue) keep(entries[i])
  for (let i = entries.length - 1; i >= 0; i--) keep(entries[i])

  const overflow: ChatMessage[] = []
  const parts: string[] = []
  const images: string[] = []
  for (const entry of entries) {
    const { id, createdAt, role, meta } = entry.message
    if (selected.has(entry)) {
      parts.push(entry.text)
      // The persisted prefix can contain uploads no longer present in the renderer's
      // request. Their captions fit, but non-Codex targets do not mount that prefix.
      if (!inlineImages && role === 'user' && meta?.imageAttachments) {
        const missing = getChatMessageAttachments(entry.message)
          .filter(file => file.mimeType !== 'audio/wav' && !included.has(file.id))
        if (missing.length) {
          overflow.push({ id, createdAt, role, content: entry.text,
            meta: { imageAttachments: JSON.stringify(missing) } })
        }
      }
      if (inlineImages) {
        images.push(...entry.images)
        continue
      }
    } else {
      overflow.push({
        id, createdAt, role, content: entry.text,
        meta: { kind: meta?.kind ?? role, ...(meta?.imageAttachments ? {imageAttachments: meta.imageAttachments} : {}) },
      })
      const reference = '[Archived: ' + id + ']'
      if (Buffer.byteLength(reference) + 2 <= budget) {
        parts.push(reference)
        budget -= Buffer.byteLength(reference) + 2
      }
    }
    for (const [index, image] of entry.images.entries()) {
      const imageId = id + ':image:' + index
      if (selected.has(entry)) parts.push('[Tool screenshot: read_compacted_history itemId=' + imageId + ']')
      overflow.push({
        id: imageId, createdAt, role, content: 'Tool screenshot for ' + id,
        meta: { kind: 'tool-image', transferImage: image },
      })
    }
  }
  if (overflow.length) {
    parts.unshift('Originals in the thread archive: ' + overflow.length +
      '. Use search_compacted_history and read_compacted_history to retrieve omitted evidence. Follow nextOffset for long results.')
  }
  return { transcript: parts.join('\n\n'), images, overflow }
}

export const prepareModelTransfer = async (request: ChatRequest, env: NodeJS.ProcessEnv = process.env, launchWindow?: number) => {
  const transfer = request.modelTransfer
  if (!transfer || Boolean(request.sessionId) !== Boolean(transfer.after)) return
  const earlier = await loadCompactedCardHistorySnapshot(getAppDataDir(), request.archiveRecallCardId ?? request.cardId)
  const prefix = mergeArchiveRecallSnapshots(earlier, request.archiveRecall)?.messages ?? []
  // Only the persisted prefix still needs slicing. The renderer already used the precise
  // message ID for its suffix; slicing it again by timestamp drops same-millisecond replies.
  const unseen = transfer.after ? sliceMessagesAfterRouteSync(prefix, transfer.after) : prefix
  const byId = new Map([...unseen, ...transfer.messages].map(m => [m.id, m]))
  const messages = [...byId.values()].filter(m =>
    m.role !== 'system' && m.meta?.kind !== 'log' && m.meta?.kind !== 'reasoning' && m.meta?.compactBoundary !== 'true')
  if (!messages.length) return
  const [evidence, budget] = await Promise.all([
    readEvidence(transfer, messages, request, env),
    readBudget(request, env, launchWindow),
  ])
  const entries = messages.map(m => formatEntry(m, evidence.get(m.meta?.provider + ':' + toolId(m))))
  const wrap = (text: string) => (request.prompt.startsWith('/persistent ') ? '/persistent ' : '') +
    buildSeededPromptBody(request.language, text, transfer.latestTurn, Boolean(transfer.after))
  const { transcript, images, overflow } = pack(entries, budget - Buffer.byteLength(wrap('')) - 512, request)
  return { prompt: wrap(transcript), images, overflow }
}

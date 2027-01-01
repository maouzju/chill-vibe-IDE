import { accountHome } from './provider-accounts.js'
import fs from 'fs'
import os from 'os'
import path from 'path'

import { providerSupportsLosslessSessionFork } from '../shared/provider-session-fork.js'
import { CLAUDE_EMPTY_CONTINUE_PROMPT } from '../shared/claude-prompt-markers.js'

// Lossless conversation fork: copy the provider's own native session file,
// cut before a user prompt or through a completed loop answer, under a fresh session id.
// The forked card then resumes through the provider's normal native resume path
// (`claude -r` / `codex exec resume`) with full pre-fork context. Anything that
// cannot be mapped confidently returns null so the caller falls back to the
// existing seeded-transcript replay instead of guessing.

export type SessionForkPoint = {
  content: string
  createdAtMs?: number | null
  afterAssistant?: true
}

export type ForkProviderSessionOptions = {
  accountId?: string
  provider: 'claude' | 'codex' | 'gemini'
  workspacePath: string
  sessionId: string
  forkPoint: { content: string; createdAt?: string | null; afterAssistant?: true }
}

type ForkProviderSessionDependencies = {
  findClaudeSessionFile?: (sessionId: string) => string | null
  findCodexRolloutFile?: (sessionId: string) => string | null
  findGeminiSessionFile?: (sessionId: string) => string | null
}

// A containment match this far away from the UI message timestamp is more
// likely a coincidental repeat than the actual fork-point turn.
const matchToleranceMs = 10 * 60_000

// Containment-only matches (seeded replay wrappers) must sit far closer in
// time than direct matches — see findForkCutIndex.
const containmentToleranceMs = 2 * 60_000
// Attachment-only fork points have no text to anchor on; allow small clock skew
// between the renderer timestamp and the CLI transcript timestamp.
const emptyContentSkewMs = 5_000

const externalHistoryHomeEnvKey = 'CHILL_VIBE_EXTERNAL_HISTORY_HOME'

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null

const tryParseJson = (line: string): unknown | null => {
  try {
    return JSON.parse(line)
  } catch {
    return null
  }
}

const parseTimestampMs = (value: unknown): number | null => {
  if (typeof value !== 'string') {
    return null
  }
  const parsed = Date.parse(value)
  return Number.isFinite(parsed) ? parsed : null
}

type UserTurnCandidate = {
  lineIndex: number
  text: string
  timestampMs: number | null
}

// Synthetic user-role entries Codex injects around real prompts.
const syntheticCodexUserTextPattern =
  /^<(environment_context|user_instructions|permissions|turn_context|collaboration_mode)[\s>]/

// The CLIs inject AGENTS.md/CLAUDE.md as a user-role turn, so it satisfies the
// "some earlier user turn survives" guard on its own. A fork that keeps only
// repo rules carries no conversation at all — the caller must seed instead.
const injectedInstructionsPattern = /^#\s+\S+\.md instructions for /

const carriesConversation = (candidates: UserTurnCandidate[], cutIndex: number) =>
  candidates.some(
    (candidate) =>
      candidate.lineIndex < cutIndex &&
      !injectedInstructionsPattern.test(candidate.text.trimStart()),
  )

const collectTextBlocks = (content: unknown, textKey: string): string | null => {
  if (typeof content === 'string') {
    return content
  }
  if (!Array.isArray(content)) {
    return null
  }

  const texts: string[] = []
  for (const block of content) {
    if (!isRecord(block)) {
      continue
    }
    if (block.type === 'tool_result') {
      // Tool results ride on user-role entries but are not user turns.
      return null
    }
    if (block.type === textKey && typeof block.text === 'string') {
      texts.push(block.text)
    }
  }

  return texts.length > 0 ? texts.join('\n') : null
}

const getClaudeUserTurn = (entry: unknown): { text: string; timestampMs: number | null } | null => {
  if (!isRecord(entry) || entry.type !== 'user' || entry.isSidechain === true) {
    return null
  }
  if ('attachment' in entry) {
    return null
  }
  const message = entry.message
  if (!isRecord(message) || message.role !== 'user') {
    return null
  }
  const text = collectTextBlocks(message.content, 'text')
  if (text === null) {
    return null
  }
  return { text, timestampMs: parseTimestampMs(entry.timestamp) }
}

const getCodexUserTurn = (entry: unknown): { text: string; timestampMs: number | null } | null => {
  if (!isRecord(entry) || entry.type !== 'response_item') {
    return null
  }
  const payload = entry.payload
  if (!isRecord(payload) || payload.type !== 'message' || payload.role !== 'user') {
    return null
  }
  const text = collectTextBlocks(payload.content, 'input_text')
  if (text === null || syntheticCodexUserTextPattern.test(text.trimStart())) {
    return null
  }
  return { text, timestampMs: parseTimestampMs(entry.timestamp) }
}

const splitSourceLines = (sourceContent: string) => {
  const lines = sourceContent.split('\n')
  while (lines.length > 0 && lines[lines.length - 1]!.trim() === '') {
    lines.pop()
  }
  return lines
}

const pickTimestampClosest = (
  matches: UserTurnCandidate[],
  createdAtMs: number | null,
  toleranceMs: number,
): number | null => {
  if (matches.length === 0) {
    return null
  }
  if (createdAtMs === null) {
    return matches.length === 1 ? matches[0]!.lineIndex : null
  }

  let best: UserTurnCandidate | null = null
  let bestDistance = Number.POSITIVE_INFINITY
  for (const candidate of matches) {
    const distance =
      candidate.timestampMs === null
        ? Number.POSITIVE_INFINITY
        : Math.abs(candidate.timestampMs - createdAtMs)
    if (distance < bestDistance) {
      best = candidate
      bestDistance = distance
    }
  }

  if (!best) {
    return null
  }
  if (bestDistance !== Number.POSITIVE_INFINITY && bestDistance > toleranceMs) {
    return null
  }
  if (bestDistance === Number.POSITIVE_INFINITY && matches.length > 1) {
    return null
  }
  return best.lineIndex
}

const findForkCutIndex = (
  candidates: UserTurnCandidate[],
  forkPoint: SessionForkPoint,
): number | null => {
  const wantedText = forkPoint.content.trim()
  const createdAtMs = forkPoint.createdAtMs ?? null

  if (wantedText.length > 0) {
    const matches = candidates.filter((candidate) => candidate.text.includes(wantedText))
    if (matches.length === 0) {
      return null
    }

    // Symptom (07-31, AniBazaar): a recovery fork resumed a session holding
    // nothing but AGENTS.md, so the model answered "上下文里只有仓库规则".
    // Root cause: a seeded replay wrapper embeds the literal prompt ("当前用户
    // 消息：赶紧实现"), so containment ALSO matches the wrapper of an earlier
    // delivery — here one written 4m44s before the fork point, well inside the
    // 10min tolerance, and the cut landed before the whole seeded transcript.
    // A wrapper is written within seconds of the turn it carries, so first use
    // the closest match of any shape inside the tight window. This prevents an
    // older exact/prefix prompt from outranking a current image or seeded
    // wrapper. Only when there is no nearby match may an exact retry use the
    // wider tolerance; otherwise failing is safer than deleting real history.
    const nearbyCut = pickTimestampClosest(matches, createdAtMs, containmentToleranceMs)
    if (nearbyCut !== null) {
      return nearbyCut
    }
    const exact = matches.filter((candidate) => candidate.text.trim() === wantedText)
    return pickTimestampClosest(exact, createdAtMs, matchToleranceMs)
  }

  if (createdAtMs === null) {
    return null
  }

  for (const candidate of candidates) {
    if (candidate.timestampMs !== null && candidate.timestampMs >= createdAtMs - emptyContentSkewMs) {
      return candidate.lineIndex
    }
  }
  return null
}

type PlanOptions = {
  newSessionId: string
  forkPoint: SessionForkPoint
}

// The CLI writes turn-intake companions BEFORE the user entry of a new turn:
// Claude emits queue-operation lines (carrying the prompt text), an
// `isMeta: true` filler user entry, and a `<synthetic>` assistant entry; Codex
// emits `turn_context` and `event_msg` lines. Cutting at the fork-point user
// entry would keep those dangling at the fork tail, leaking the fork-point
// prompt into the forked context.
const isClaudeTurnBoundaryResidue = (entry: unknown) => {
  if (!isRecord(entry)) {
    return false
  }
  if (entry.type === 'queue-operation') {
    return true
  }
  if (entry.isMeta === true) {
    return true
  }
  if (entry.type === 'assistant' && isRecord(entry.message) && entry.message.model === '<synthetic>') {
    return true
  }
  return false
}

const isCodexTurnBoundaryResidue = (entry: unknown) =>
  isRecord(entry) && (entry.type === 'turn_context' || entry.type === 'event_msg')

const collectDuplicateDeliveryIndexes = (
  candidates: UserTurnCandidate[],
  forkPoint: SessionForkPoint,
) => {
  const wantedText = forkPoint.content.trim()
  if (!wantedText) {
    return new Set<number>()
  }
  // Deliberately still plain containment, unlike findForkCutIndex (pitfall
  // 232): trimTrailingResidue only walks backwards while every step is residue
  // or a duplicate, so a seeded wrapper is swallowed only when it sits
  // IMMEDIATELY before the cut with nothing but boundary lines between — i.e.
  // it really was an earlier delivery of this same turn that produced no
  // response. Any wrapper carrying real answered history has assistant entries
  // after it, which stop the walk. Tightening this to startsWith would instead
  // strip the retry-duplicate handling that pitfall 178 added.
  return new Set(
    candidates
      .filter((candidate) => candidate.text.includes(wantedText))
      .map((candidate) => candidate.lineIndex),
  )
}

const trimTrailingResidue = (
  cutIndex: number,
  parsed: (unknown | null)[],
  isResidue: (entry: unknown) => boolean,
  isDuplicateDelivery: (lineIndex: number) => boolean,
) => {
  let end = cutIndex
  // CLI-level retries re-deliver the same prompt several times, so the cut
  // must also swallow earlier duplicate deliveries of the fork-point turn
  // (they are only separated from the matched one by boundary residue).
  while (end > 0 && (isResidue(parsed[end - 1]) || isDuplicateDelivery(end - 1))) {
    end -= 1
  }
  return end
}

// 循环末轮后仍能追问。直接克隆整个文件会把后来对话带进分支；
// 答复相同或未落盘时宁可用已按消息 ID 截好的转录，不猜最近的一条。
const findAssistantEnd = (
  entries: unknown[],
  point: SessionForkPoint,
  getText: (entry: Record<string, unknown>) => string | null,
) => {
  const wanted = point.content.trim()
  if (!wanted) return null
  let end: number | null = null
  for (const [index, entry] of entries.entries()) {
    if (!isRecord(entry) || getText(entry)?.trim() !== wanted) continue
    const timestamp = parseTimestampMs(entry.timestamp)
    if (end !== null || (timestamp !== null && point.createdAtMs != null &&
        Math.abs(timestamp - point.createdAtMs) > matchToleranceMs)) return null
    end = index + 1
  }
  return end
}

const jsonlForkCut = (
  entries: unknown[],
  candidates: UserTurnCandidate[],
  point: SessionForkPoint,
  isResidue: (entry: unknown) => boolean,
  getAssistantText: (entry: Record<string, unknown>) => string | null,
) => {
  if (point.afterAssistant) return findAssistantEnd(entries, point, getAssistantText)
  const matched = findForkCutIndex(candidates, point)
  if (matched === null) return null
  const duplicates = collectDuplicateDeliveryIndexes(candidates, point)
  return trimTrailingResidue(matched, entries, isResidue, index => duplicates.has(index))
}

export const planClaudeSessionFork = (
  sourceContent: string,
  options: PlanOptions,
): string | null => {
  const lines = splitSourceLines(sourceContent)
  const parsed = lines.map((line) => tryParseJson(line))

  const candidates: UserTurnCandidate[] = []
  parsed.forEach((entry, lineIndex) => {
    const turn = getClaudeUserTurn(entry)
    if (turn) {
      candidates.push({ lineIndex, ...turn })
    }
  })

  const cutIndex = jsonlForkCut(parsed, candidates, options.forkPoint, isClaudeTurnBoundaryResidue, entry =>
    entry.type === 'assistant' && !entry.isSidechain && !isClaudeTurnBoundaryResidue(entry) &&
      isRecord(entry.message) && entry.message.role === 'assistant'
      ? collectTextBlocks(entry.message.content, 'text') : null,
  )

  // A fork whose native context holds no earlier user turn carries nothing
  // worth resuming; let the caller fall back to a plain fresh session.
  if (cutIndex === null || !carriesConversation(candidates, cutIndex)) {
    return null
  }

  return copyClaudePrefix(lines, parsed, cutIndex, options.newSessionId)
}

const copyClaudePrefix = (lines: string[], parsed: unknown[], cutIndex: number, sessionId: string) => {
  const keptLines = lines.slice(0, cutIndex).map((line, lineIndex) => {
    const entry = parsed[lineIndex]
    if (!isRecord(entry) || typeof entry.sessionId !== 'string') {
      return line
    }
    return JSON.stringify({ ...entry, sessionId })
  })

  return `${keptLines.join('\n')}\n`
}

const claudeRetryBookkeeping = new Set([
  'mode', 'api-request', 'api-request-blob', 'api-request-shape', 'queue-operation',
  'last-prompt', 'atis-latch', 'tools-used',
])
// 新进程会重新生成这些提示；任务通知、插话和未知附件不能当提示丢掉。
const claudeRetryHints = new Set(['todo_reminder', 'model', 'environment', 'mcp_instructions_delta', 'instructions'])

// 2026-12-22：CLI 重连把 19 次「继续」全部拼进下一次请求。
// 不能按上条可见提问回滚：压缩后的工具结果可能是本轮唯一的进度凭据。
// 逆向验证失败和 SDK 续传交替的父链，遇到其他输入立即止步，只在新副本裁剪。
const failedContinuationCut = (entries: unknown[], sessionId: string) => {
  let failures = 0
  let cut = entries.length
  let expectFailure = true
  let parent: unknown
  for (let i = entries.length - 1; i >= 0; i--) {
    const entry = entries[i]
    if (!isRecord(entry) || entry.sessionId !== sessionId || entry.isSidechain) return null
    if (!entry.uuid && typeof entry.type === 'string' && claudeRetryBookkeeping.has(entry.type)) continue
    if (parent !== undefined && entry.uuid !== parent) return null
    if (!expectFailure && entry.type === 'attachment' && isRecord(entry.attachment) &&
        typeof entry.attachment.type === 'string' && claudeRetryHints.has(entry.attachment.type)) {
      if (typeof entry.parentUuid !== 'string') return null
      parent = entry.parentUuid
      continue
    }
    const message = entry.message
    const matches = expectFailure
      ? entry.type === 'assistant' && entry.isApiErrorMessage === true &&
        entry.apiErrorStatus === 400 && isRecord(message) && message.model === '<synthetic>'
      : entry.type === 'user' && entry.promptSource === 'sdk' && !entry.isMeta &&
        !entry.isCompactSummary && !entry.attachment && isRecord(message) &&
        Array.isArray(message.content) && message.content.length === 1 &&
        message.content[0]?.type === 'text' && message.content[0].text === CLAUDE_EMPTY_CONTINUE_PROMPT
    if (!matches) return failures >= 2 ? cut : null
    if (expectFailure) failures++
    if (typeof entry.parentUuid !== 'string') return null
    parent = entry.parentUuid
    cut = i
    expectFailure = !expectFailure
  }
  return null
}

export const forkClaudeFailedContinuation = async (sessionId: string, find = findClaudeSessionFile) => {
  if (!/^[0-9a-f-]{36}$/i.test(sessionId)) return null
  try {
    const source = find(sessionId)
    if (!source) return null
    const before = await fs.promises.stat(source)
    const lines = splitSourceLines(await fs.promises.readFile(source, 'utf8'))
    const entries = lines.map(tryParseJson)
    const cut = failedContinuationCut(entries, sessionId)
    if (cut === null || !entries.slice(0, cut).some(entry => getClaudeUserTurn(entry))) return null
    const id = crypto.randomUUID()
    const content = copyClaudePrefix(lines, entries, cut, id)
    const after = await fs.promises.stat(source)
    if (before.size !== after.size || before.mtimeMs !== after.mtimeMs) return null
    await fs.promises.writeFile(path.join(path.dirname(source), id + '.jsonl'), content, { flag: 'wx' })
    return id
  } catch {
    return null
  }
}

export const planCodexSessionFork = (
  sourceContent: string,
  options: PlanOptions,
): string | null => {
  if (!options.newSessionId.trim()) {
    return null
  }
  const lines = splitSourceLines(sourceContent)
  const parsed = lines.map((line) => tryParseJson(line))

  const metaIndex = parsed.findIndex(
    (entry) => isRecord(entry) && entry.type === 'session_meta' && isRecord(entry.payload),
  )
  if (metaIndex < 0) {
    return null
  }

  const candidates: UserTurnCandidate[] = []
  parsed.forEach((entry, lineIndex) => {
    const turn = getCodexUserTurn(entry)
    if (turn) {
      candidates.push({ lineIndex, ...turn })
    }
  })

  const cutIndex = jsonlForkCut(parsed, candidates, options.forkPoint, isCodexTurnBoundaryResidue, entry =>
    entry.type === 'response_item' && isRecord(entry.payload) && entry.payload.type === 'message' &&
      entry.payload.role === 'assistant' ? collectTextBlocks(entry.payload.content, 'output_text') : null,
  )
  if (cutIndex === null || cutIndex <= metaIndex) {
    return null
  }

  if (!carriesConversation(candidates, cutIndex)) {
    return null
  }

  const keptLines = lines.slice(0, cutIndex).map((line, lineIndex) => {
    const meta = parsed[lineIndex]
    if (!isRecord(meta) || meta.type !== 'session_meta' || !isRecord(meta.payload)) {
      return line
    }
    const payload: Record<string, unknown> = { ...meta.payload, id: options.newSessionId }
    // 2026-12-20 复现于 0.177.3 格式，复制后旧 session_id 会使原生续聊报 HTTP 400。
    // 同步所有保留的元数据别名。正文和工具结果可能引用旧编号，不能全局替换。
    if (Object.hasOwn(payload, 'session_id')) {
      payload.session_id = options.newSessionId
    }
    return JSON.stringify({ ...meta, payload })
  })

  const metadata = parsed.slice(0, cutIndex).filter(
    (entry) => isRecord(entry) && entry.type === 'session_meta',
  )
  if (metadata.some((entry) => isRecord(entry) && isRecord(entry.payload) &&
    (entry.payload.id === options.newSessionId || entry.payload.session_id === options.newSessionId))) {
    return null
  }

  const plan = `${keptLines.join('\n')}\n`
  assertCodexForkIdentity(plan, options.newSessionId)
  return plan
}

const assertCodexForkIdentity = (content: string, sessionId: string) => {
  let metadataCount = 0
  for (const line of splitSourceLines(content)) {
    const entry = tryParseJson(line)
    if (!isRecord(entry) || entry.type !== 'session_meta') continue
    metadataCount += 1
    if (!isRecord(entry.payload) || entry.payload.id !== sessionId ||
      (Object.hasOwn(entry.payload, 'session_id') && entry.payload.session_id !== sessionId)) {
      throw new Error('Codex fork metadata IDs conflict. No session copy was saved. The source session is unchanged.')
    }
  }
  if (metadataCount === 0) {
    throw new Error('Codex fork metadata is missing. No session copy was saved. The source session is unchanged.')
  }
}

const extractGeminiMessageText = (content: unknown): string => {
  if (typeof content === 'string') {
    return content
  }
  if (Array.isArray(content)) {
    const parts: string[] = []
    for (const part of content) {
      if (typeof part === 'string') {
        parts.push(part)
      } else if (isRecord(part) && typeof part.text === 'string') {
        parts.push(part.text)
      }
    }
    return parts.join('\n')
  }
  return ''
}

const parseGeminiJsonlConversation = (
  sourceContent: string,
): { metadata: Record<string, unknown>; messages: Record<string, unknown>[] } | null => {
  const metadata: Record<string, unknown> = {}
  const messages = new Map<string, Record<string, unknown>>()
  let fallbackIndex = 0
  let sawValidLine = false

  for (const line of sourceContent.split(/\r?\n/)) {
    const trimmed = line.trim()
    if (!trimmed) continue
    const record = tryParseJson(trimmed)
    if (!isRecord(record)) continue
    sawValidLine = true
    if (typeof record.$rewindTo === 'string') {
      let found = false
      const toDelete: string[] = []
      for (const id of messages.keys()) {
        if (id === record.$rewindTo) found = true
        if (found) toDelete.push(id)
      }
      if (found) {
        for (const id of toDelete) messages.delete(id)
      } else {
        messages.clear()
      }
      continue
    }
    if (isRecord(record.$set)) {
      for (const [k, v] of Object.entries(record.$set)) {
        if (k === 'messages' && Array.isArray(v)) {
          messages.clear()
          for (const entry of v) {
            if (!isRecord(entry)) continue
            const id = typeof entry.id === 'string' ? entry.id : `__m_${fallbackIndex++}`
            messages.set(id, entry)
          }
        } else {
          metadata[k] = v
        }
      }
      continue
    }
    if (typeof record.id === 'string' && !('$patch' in record)) {
      messages.set(record.id, record)
      continue
    }
    if (typeof record.sessionId === 'string') {
      Object.assign(metadata, record)
    }
  }

  if (!sawValidLine || typeof metadata.sessionId !== 'string') {
    return null
  }
  return { metadata, messages: Array.from(messages.values()) }
}

export const planGeminiSessionFork = (
  sourceContent: string,
  options: PlanOptions,
): string | null => {
  const parsed = tryParseJson(sourceContent)
  const parsedJson =
    isRecord(parsed) && typeof parsed.sessionId === 'string' && Array.isArray(parsed.messages)
      ? parsed
      : null
  const jsonl = parsedJson ? null : parseGeminiJsonlConversation(sourceContent)
  if (!parsedJson && !jsonl) {
    return null
  }

  const allMessages: unknown[] = parsedJson ? (parsedJson.messages as unknown[]) : jsonl!.messages
  const candidates: UserTurnCandidate[] = []
  let latestPersistedMs: number | null = parseTimestampMs(
    parsedJson ? parsedJson.lastUpdated : jsonl!.metadata.lastUpdated,
  )
  allMessages.forEach((entry, index) => {
    if (!isRecord(entry)) {
      return
    }
    const entryTimestampMs = parseTimestampMs(entry.timestamp)
    if (entryTimestampMs !== null && (latestPersistedMs === null || entryTimestampMs > latestPersistedMs)) {
      latestPersistedMs = entryTimestampMs
    }
    if (entry.type !== 'user') {
      return
    }
    const text = extractGeminiMessageText(entry.content)
    // gemini-cli 将含图片的工具返回写成 type: 'user' 且以 `[Function Response:` 开头，不是用户输入。
    if (text.trimStart().startsWith('[Function Response:')) {
      return
    }
    candidates.push({
      lineIndex: index,
      text,
      timestampMs: entryTimestampMs,
    })
  })

  const matchedCutIndex = options.forkPoint.afterAssistant
    ? findAssistantEnd(allMessages, options.forkPoint, entry =>
        entry.type === 'gemini' ? extractGeminiMessageText(entry.content) : null)
    : findForkCutIndex(candidates, options.forkPoint)
  const forkCreatedAtMs = options.forkPoint.createdAtMs ?? null
  // 症状：用户在 Gemini 首轮读完一批文件后追发消息、数秒内点分叉修改错字（或追问首轮未落盘就出错恢复），
  // 分叉卡丢失原生会话退回 seeded 冷启动并把全部文件重读一遍（2026-12-03 实证：5b7d3ce9 -> e3c48eb9）。
  // 根因：gemini-cli 仅在整批工具完成或回合落定后才把该轮写入会话文件；此时未落盘的尾部追问不在文件里，
  // 现有文件本身就是分叉点之前的完整状态。只有当分叉点时间戳严格不早于文件内所有已落盘记录时才整份克隆，
  // 绝不把更晚的回合泄漏进更早的分叉点。
  const cutIndex =
    matchedCutIndex !== null
      ? matchedCutIndex
      : !options.forkPoint.afterAssistant && forkCreatedAtMs !== null &&
          latestPersistedMs !== null &&
          latestPersistedMs <= forkCreatedAtMs &&
          allMessages.length > 0
        ? allMessages.length
        : null
  if (cutIndex === null || cutIndex <= 0) {
    return null
  }

  if (!carriesConversation(candidates, cutIndex)) {
    return null
  }

  const keptMessages = allMessages.slice(0, cutIndex)
  const lastKept = keptMessages[keptMessages.length - 1]
  const baseLastUpdated = parsedJson ? parsedJson.lastUpdated : jsonl!.metadata.lastUpdated
  const lastUpdated =
    isRecord(lastKept) && typeof lastKept.timestamp === 'string'
      ? lastKept.timestamp
      : typeof baseLastUpdated === 'string'
        ? baseLastUpdated
        : new Date().toISOString()

  if (parsedJson) {
    return `${JSON.stringify({ ...parsedJson, sessionId: options.newSessionId, lastUpdated, messages: keptMessages }, null, 2)}\n`
  }

  const nextMeta: Record<string, unknown> = { ...jsonl!.metadata, sessionId: options.newSessionId, lastUpdated }
  delete nextMeta.messages
  const lines = [JSON.stringify(nextMeta), ...keptMessages.map((entry) => JSON.stringify(entry))]
  return `${lines.join('\n')}\n`
}

const resolveConfiguredPath = (value: string | undefined) => {
  const normalized = value?.trim()
  return normalized ? path.resolve(normalized) : null
}

const resolveHomeDirs = () => {
  const configured = process.env[externalHistoryHomeEnvKey]?.trim()
  if (configured) {
    return [path.resolve(configured)]
  }

  const candidates = [
    resolveConfiguredPath(process.env.HOME),
    resolveConfiguredPath(process.env.USERPROFILE),
    resolveConfiguredPath(
      process.env.HOMEDRIVE && process.env.HOMEPATH
        ? path.join(process.env.HOMEDRIVE, process.env.HOMEPATH)
        : undefined,
    ),
    resolveConfiguredPath(os.homedir()),
  ]

  const unique = new Set<string>()
  for (const candidate of candidates) {
    if (candidate) {
      unique.add(candidate)
    }
  }
  return Array.from(unique)
}

const listSubdirectories = (dirPath: string) => {
  try {
    return fs
      .readdirSync(dirPath, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => path.join(dirPath, entry.name))
  } catch {
    return []
  }
}

// Locate `<sessionId>.jsonl` by scanning project dirs instead of deriving the
// cwd slug: slug rules have drifted between CLI versions and a scan can never
// pick the wrong directory for an exact session-id filename.
export const findClaudeSessionFile = (sessionId: string, configDir?: string) => {
  const roots = configDir ? [configDir] : resolveHomeDirs().map(home => path.join(home, '.claude'))
  for (const root of roots) {
    const projectsDir = path.join(root, 'projects')
    for (const projectDir of listSubdirectories(projectsDir)) {
      const candidate = path.join(projectDir, `${sessionId}.jsonl`)
      if (fs.existsSync(candidate)) {
        return candidate
      }
    }
  }
  return null
}

export const findCodexRolloutFile = (sessionId: string, codexHome?: string) => {
  const roots = codexHome ? [codexHome] : resolveHomeDirs().map(home => path.join(home, '.codex'))
  for (const root of roots) {
    const sessionsDir = path.join(root, 'sessions')
    for (const yearDir of listSubdirectories(sessionsDir)) {
      for (const monthDir of listSubdirectories(yearDir)) {
        for (const dayDir of listSubdirectories(monthDir)) {
          let entries: string[]
          try {
            entries = fs.readdirSync(dayDir)
          } catch {
            continue
          }
          const match = entries.find(
            (name) => name.endsWith(`-${sessionId}.jsonl`) && name.startsWith('rollout-'),
          )
          if (match) {
            return path.join(dayDir, match)
          }
        }
      }
    }
  }
  return null
}

export const findGeminiSessionFile = (sessionId: string, accountDir?: string) => {
  const trimmed = sessionId.trim()
  if (trimmed.length < 8) {
    return null
  }
  const shortId = trimmed.slice(0, 8)
  const jsonSuffix = `-${shortId}.json`
  const jsonlSuffix = `-${shortId}.jsonl`
  const geminiHome = resolveConfiguredPath(process.env.GEMINI_CLI_HOME)
  const homeDirs = accountDir ? [accountDir] : geminiHome ? [geminiHome, ...resolveHomeDirs()] : resolveHomeDirs()
  let best: { filePath: string; mtimeMs: number } | null = null

  for (const homeDir of homeDirs) {
    const tmpDir = path.join(homeDir, '.gemini', 'tmp')
    for (const projectDir of listSubdirectories(tmpDir)) {
      const chatsDir = path.join(projectDir, 'chats')
      let entries: string[]
      try {
        entries = fs.readdirSync(chatsDir)
      } catch {
        continue
      }
      for (const name of entries) {
        if (!name.startsWith('session-')) {
          continue
        }
        const isJsonl = name.endsWith(jsonlSuffix)
        if (!isJsonl && !name.endsWith(jsonSuffix)) {
          continue
        }
        const candidate = path.join(chatsDir, name)
        try {
          const raw = fs.readFileSync(candidate, 'utf8')
          let matchedSessionId = false
          if (isJsonl) {
            const firstLine = raw.split(/\r?\n/, 1)[0]?.trim()
            if (firstLine) {
              const meta = JSON.parse(firstLine) as { sessionId?: unknown }
              matchedSessionId = meta.sessionId === trimmed
            }
          } else {
            const parsed = JSON.parse(raw) as { sessionId?: unknown }
            matchedSessionId = parsed.sessionId === trimmed
          }
          if (!matchedSessionId) {
            continue
          }
          const stats = fs.statSync(candidate)
          if (!best || stats.mtimeMs > best.mtimeMs) {
            best = { filePath: candidate, mtimeMs: stats.mtimeMs }
          }
        } catch {
          continue
        }
      }
    }
  }
  return best?.filePath ?? null
}

export const forkProviderSession = async (
  options: ForkProviderSessionOptions,
  dependencies: ForkProviderSessionDependencies = {},
): Promise<string | null> => {
  if (!providerSupportsLosslessSessionFork(options.provider)) {
    return null
  }

  try {
    const forkPoint: SessionForkPoint = {
      content: options.forkPoint.content,
      afterAssistant: options.forkPoint.afterAssistant,
      createdAtMs: parseTimestampMs(options.forkPoint.createdAt ?? undefined),
    }
    const newSessionId = crypto.randomUUID()

    if (options.provider === 'claude') {
      const sourcePath = (dependencies.findClaudeSessionFile ?? findClaudeSessionFile)(
        options.sessionId, accountHome(options.provider, options.accountId),
      )
      if (!sourcePath) {
        return null
      }
      const plan = planClaudeSessionFork(await fs.promises.readFile(sourcePath, 'utf8'), {
        newSessionId,
        forkPoint,
      })
      if (!plan) {
        return null
      }
      await fs.promises.writeFile(
        path.join(path.dirname(sourcePath), `${newSessionId}.jsonl`),
        plan,
        'utf8',
      )
      return newSessionId
    }

    if (options.provider === 'gemini') {
      const sourcePath = (dependencies.findGeminiSessionFile ?? findGeminiSessionFile)(
        options.sessionId, accountHome(options.provider, options.accountId),
      )
      if (!sourcePath) {
        return null
      }
      const plan = planGeminiSessionFork(await fs.promises.readFile(sourcePath, 'utf8'), {
        newSessionId,
        forkPoint,
      })
      if (!plan) {
        return null
      }
      const ext = sourcePath.endsWith('.jsonl') ? '.jsonl' : '.json'
      const oldSuffix = `-${options.sessionId.trim().slice(0, 8)}${ext}`
      const newSuffix = `-${newSessionId.slice(0, 8)}${ext}`
      const baseName = path.basename(sourcePath)
      const forkedName = baseName.endsWith(oldSuffix)
        ? `${baseName.slice(0, -oldSuffix.length)}${newSuffix}`
        : `session-${new Date().toISOString().slice(0, 16).replace(/:/g, '-')}${newSuffix}`
      await fs.promises.writeFile(path.join(path.dirname(sourcePath), forkedName), plan, 'utf8')
      return newSessionId
    }

    const sourcePath = (dependencies.findCodexRolloutFile ?? findCodexRolloutFile)(
      options.sessionId, accountHome('codex', options.accountId),
    )
    if (!sourcePath) {
      return null
    }
    const plan = planCodexSessionFork(await fs.promises.readFile(sourcePath, 'utf8'), {
      newSessionId,
      forkPoint,
    })
    if (!plan) {
      return null
    }
    const forkedName = path.basename(sourcePath).replace(`-${options.sessionId}.jsonl`, `-${newSessionId}.jsonl`)
    if (forkedName === path.basename(sourcePath)) {
      return null
    }
    await fs.promises.writeFile(path.join(path.dirname(sourcePath), forkedName), plan, { encoding: 'utf8', flag: 'wx' })
    return newSessionId
  } catch (error) {
    console.warn(`[session-fork] ${options.provider} native copy failed. The source session is unchanged.`, error)
    return null
  }
}

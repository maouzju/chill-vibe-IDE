import { codexMaximum, readCodexModel } from './model-transfer.js'
import { engineText } from '../shared/i18n.js'
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { open } from 'node:fs/promises'
import { promisify } from 'node:util'

import type { ChatRequest } from '../shared/schema.js'
import { buildAgentConventionState, getAgentConventionSessionStore } from './agent-convention-sync.js'
import { resolveProviderCommandLaunch } from './provider-command-launch.js'

type Rpc = (method: string, params: Record<string, unknown>, timeoutMs: number) => Promise<unknown>
const record = (value: unknown) =>
  value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined

// Only the CLI's own session header can establish that Chill Vibe replaced the base.
// Looking for tags in conversation text would also match users discussing these tags.
async function legacyHostBase(send: Rpc, threadId: string) {
  const result = await send('thread/read', { threadId, includeTurns: false }, 1500)
  const thread = record(record(result)?.thread)
  if (thread?.id !== threadId || typeof thread.path !== 'string') return undefined
  const file = await open(thread.path, 'r')
  try {
    const buffer = Buffer.alloc(256 * 1024)
    const { bytesRead } = await file.read(buffer, 0, buffer.length, 0)
    const end = buffer.subarray(0, bytesRead).indexOf(10)
    if (end < 0) return false
    const row = record(JSON.parse(buffer.toString('utf8', 0, end)))
    const meta = record(row?.payload)
    const text = record(meta?.base_instructions)?.text
    return row?.type === 'session_meta' && meta?.id === threadId && meta.originator === 'chill-vibe' &&
      typeof text === 'string' && text.includes('<ask-user-question>') && text.includes('<chill-vibe-pending')
  } finally {
    await file.close()
  }
}

// 0.177.3 keeps an old thread's saved base even when resume omits baseInstructions.
// Only repair a confirmed legacy base. debug prompt-input would start the user's MCPs again.
let catalog: { key: string; entries: Map<string, Record<string, unknown>> } | undefined
async function bundledModel(command: string, request: ChatRequest, env: NodeJS.ProcessEnv, version: string) {
  const key = JSON.stringify([command, version])
  if (version && catalog?.key === key) return catalog.entries.get(request.model)
  const launch = await resolveProviderCommandLaunch({ command, args: ['debug', 'models', '--bundled'] })
  const { stdout } = await promisify(execFile)(launch.command, launch.args, {
    cwd: request.workspacePath, env, windowsHide: true, timeout: 4000, maxBuffer: 8 * 1024 * 1024,
  })
  const models = record(JSON.parse(stdout))?.models
  if (!Array.isArray(models)) return
  const entries = new Map<string, Record<string, unknown>>()
  for (const item of models) {
    const model = record(item)
    if (typeof model?.slug === 'string') entries.set(model.slug, model)
  }
  if (version) catalog = { key, entries }
  return entries.get(request.model)
}

async function resolveWindowModel(request: ChatRequest, config: Record<string, unknown>, send: Rpc) {
  const selected = request.model?.trim()
  if (selected) return selected
  if (typeof config.model === 'string' && config.model.trim()) return config.model.trim()
  // A follow-default card has no model ID. Catalog order need not match the CLI default.
  const list = record(await send('model/list', { includeHidden: true }, 3000).catch(() => null))
  const entry = Array.isArray(list?.data) ? record(list.data.find(item => record(item)?.isDefault === true)) : undefined
  return typeof entry?.model === 'string' ? entry.model : undefined
}

export async function prepareCodexInstructions(
  request: ChatRequest, version: string, send: Rpc, command: () => Promise<string | undefined>, env: NodeJS.ProcessEnv,
  log: (message: string) => void,
) {
  const store = getAgentConventionSessionStore()
  const id = request.sessionId
  const key = (threadId: string) => 'codex:' + threadId
  const previous = id ? await store.get(key(id)) : undefined
  // Supplying developerInstructions replaces config.toml even when baseInstructions is absent.
  const result = await send('config/read', { cwd: request.workspacePath, includeLayers: false }, 1500).catch(() => null)
  const config = record(record(result)?.config)
  // Codex 0.177.3 defaults to 272k even when the account offers 872k. Pass the raw
  // maximum per thread, since the CLI applies its effective percentage itself.
  let windowConfig: { model_context_window: number } | undefined
  const windowModel = config && config.model_context_window == null && (!config.model_provider || config.model_provider === 'openai')
    ? await resolveWindowModel(request, config, send) : undefined
  if (windowModel) {
    let model = await readCodexModel(windowModel, env)
    if (!model && version) {
      const cli = await command().catch(() => undefined)
      if (cli) model = await bundledModel(cli, { ...request, model: windowModel }, env, version).catch(() => undefined)
    }
    const maximum = codexMaximum(model)
    if (maximum) windowConfig = { model_context_window: maximum }
  }
  const personal = config?.developer_instructions
  const canMerge = config && (personal == null || typeof personal === 'string')
  let baseInstructions: string | undefined
  // Failed metadata reads must not permanently classify an old thread as native.
  const legacy = id ? previous?.codexLegacyBase ?? await legacyHostBase(send, id).catch(() => undefined) : false
  // An explicit personal model file already takes precedence over the saved base on resume.
  if (legacy && !config?.model_instructions_file && !config?.instructions) {
    const cli = await command().catch(() => undefined)
    if (cli && config) {
      const base = (await bundledModel(cli, request, env, version).catch(() => undefined))?.base_instructions
      if (typeof base === 'string' && base.trim()) baseInstructions = base
    }
    if (!baseInstructions) log(engineText(request.language === 'en').oldThread)
  }
  // Build after managed sandbox narrowing (including retries) removes forbidden delegation.
  return (host: string) => {
    const developerInstructions = personal && typeof personal === 'string' ? personal + '\n\n' + host : host
    const state = {
      ...buildAgentConventionState(request),
      codexLegacyBase: legacy,
      codexInstructions: createHash('sha256').update(host).digest('hex'),
    }
    const start = { ...(windowConfig ? { config: windowConfig } : {}), ...(canMerge ? { developerInstructions } : {}) }
    return {
      start,
      resume: { ...start, ...(baseInstructions ? { baseInstructions } : {}) },
      async sync(threadId: string, resumed: boolean) {
        // CLI 0.177.3 replays developer history on resume; changing developerInstructions alone
        // does not update the current turn. Send one replacement only when the host rules change.
        if (resumed ? previous?.codexInstructions !== state.codexInstructions : !canMerge) {
          const heading = request.language === 'en'
            ? 'Current Chill Vibe instructions (replace earlier Chill Vibe rules only):'
            : '以下是当前 Chill Vibe 约定，仅替换之前的 Chill Vibe 约定：'
          await send('thread/inject_items', {
            threadId, items: [{ type: 'message', role: 'developer', content: [{ type: 'input_text', text: heading + '\n' + host }] }],
          }, 5000)
        }
        await store.remember(key(threadId), resumed ? state : { ...state, codexLegacyBase: false })
      },
    }
  }
}

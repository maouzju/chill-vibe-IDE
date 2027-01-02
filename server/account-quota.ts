import { prepareAccountHome } from './provider-accounts.js'
import { spawn } from 'node:child_process'
import { stat } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { createInterface } from 'node:readline'
import { z } from 'zod'
import type { AccountQuota } from '../shared/schema.js'
import { resolveProviderCommandLaunch } from './provider-command-launch.js'
import { inspectProviderLogin, isAccountClearing, stopChild } from './provider-login.js'

// Gemini CLI has no read-only quota request, so the UI only shows its command.
export type QuotaProvider = 'claude' | 'codex'

const windowSchema = z.object({
  usedPercent: z.number().min(0).max(100),
  windowDurationMins: z.number().int().positive(),
  resetsAt: z.number().int().positive().nullish().catch(null),
})
const responseSchema = z.object({
  rateLimits: z.object({ primary: z.unknown().optional(), secondary: z.unknown().optional() }),
})

export function parseCodexQuota(value: unknown): AccountQuota {
  const limits = responseSchema.safeParse(value).data?.rateLimits
  if (!limits) return []
  return [limits.primary, limits.secondary].flatMap(raw => {
    const window = windowSchema.safeParse(raw).data
    if (!window) return []
    return [{
      minutes: window.windowDurationMins,
      remaining: 100 - window.usedPercent,
      resetAt: window.resetsAt ? window.resetsAt * 1000 : null,
    }]
  })
}

const claudeWindowSchema = z.object({
  utilization: z.number().min(0),
  utilization_precise: z.number().min(0).nullish().catch(null),
  resets_at: z.string().nullish().catch(null),
})
const claudeResponseSchema = z.object({ rate_limits: z.record(z.string(), z.unknown()) })
const claudeWindows = [
  ['five_hour', 300],
  ['seven_day', 10080],
  ['seven_day_opus', 10080, 'Opus'],
  ['seven_day_sonnet', 10080, 'Sonnet'],
] as const

export function parseClaudeQuota(value: unknown): AccountQuota {
  const limits = claudeResponseSchema.safeParse(value).data?.rate_limits
  if (!limits) return []
  return claudeWindows.flatMap(([key, minutes, label]) => {
    const window = claudeWindowSchema.safeParse(limits[key]).data
    if (!window) return []
    const used = window.utilization_precise ?? window.utilization
    return [{
      minutes,
      remaining: Math.max(0, Math.round((100 - used) * 10) / 10),
      resetAt: (window.resets_at && Date.parse(window.resets_at)) || null,
      ...(label ? { label } : {}),
    }]
  })
}

// get_usage is a control request: no prompt is sent and no conversation is saved.
// User settings stay loaded because they may hold the proxy this machine needs.
async function queryClaudeQuota(home: string) {
  const { resolveCommand, resolveCliLoginRuntime } = await import('./providers.js')
  const command = await resolveCommand('claude')
  if (!command) return null
  const runtime = resolveCliLoginRuntime('claude', process.env)
  if (home !== defaultHome('claude')) await prepareAccountHome('claude', runtime, home)
  const launch = await resolveProviderCommandLaunch({ command, args: [
    ...runtime.args, '-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose',
    '--no-session-persistence', '--strict-mcp-config',
    '--settings', JSON.stringify({ env: runtime.claudeSettingsEnv, disableAllHooks: true }),
  ] })
  return new Promise<unknown>((resolve, reject) => {
    const child = spawn(launch.command, launch.args, {
      cwd: os.homedir(), env: runtime.env, stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true,
    })
    let result: unknown = null
    const timer = setTimeout(() => stopChild(child), 20_000)
    const send = (id: string, request: object) =>
      child.stdin.write(JSON.stringify({ type: 'control_request', request_id: id, request }) + '\n')
    child.stdin.on('error', () => {})
    child.on('error', error => { clearTimeout(timer); reject(error) })
    // Settle on close, not on the answer: sign-out waits for this read, and a CLI that is
    // still running can write refreshed credentials back after they were cleared.
    child.on('close', () => { clearTimeout(timer); resolve(result) })
    createInterface({ input: child.stdout }).on('line', line => {
      let response
      try { response = JSON.parse(line)?.response } catch { return }
      if (response?.request_id === 'init' && response.subtype === 'success') {
        send('usage', { subtype: 'get_usage', skip_behaviors: true })
      } else if (response?.request_id === 'init' || response?.request_id === 'usage') {
        if (response.subtype === 'success') result = response.response
        child.stdin.end()
      }
    })
    send('init', { subtype: 'initialize' })
  })
}

const defaultHome = (provider: QuotaProvider) => provider === 'claude'
  ? process.env.CLAUDE_CONFIG_DIR?.trim() || path.join(os.homedir(), '.claude')
  : process.env.CODEX_HOME?.trim() || path.join(os.homedir(), '.codex')
const loginFile = { claude: '.credentials.json', codex: 'auth.json' }
const parsers = { claude: parseClaudeQuota, codex: parseCodexQuota }

async function queryCodexQuota(home: string) {
  const { resolveCommand, resolveCliLoginRuntime, readCodexStartupValue } = await import('./providers.js')
  const command = await resolveCommand('codex')
  if (!command) return null
  const runtime = resolveCliLoginRuntime('codex', process.env)
  runtime.env.CODEX_HOME = home
  if (home !== defaultHome('codex')) await prepareAccountHome('codex', runtime, home)
  return readCodexStartupValue(command, runtime, {
    method: 'account/rateLimits/read',
  })
}

const cache = new Map<string, { key: string; until: number; result: Promise<AccountQuota> }>()

// A token refresh can replace the login file and invalidate the cache before the old process exits.
// Track every in-flight read so clearing a slot also waits for superseded queries.
const pending = new Map<string, Set<Promise<AccountQuota>>>()

export async function drainAccountQuota(provider: QuotaProvider, home: string) {
  await Promise.allSettled(pending.get(home) ?? [])
  cache.delete(path.join(home, loginFile[provider]))
}

export async function readAccountQuota(
  provider: QuotaProvider,
  home = defaultHome(provider),
  query: () => Promise<unknown> = () => provider === 'claude' ? queryClaudeQuota(home) : queryCodexQuota(home),
): Promise<AccountQuota> {
  if (isAccountClearing(path.basename(home))) return []
  const reads = pending.get(home) ?? new Set<Promise<AccountQuota>>()
  pending.set(home, reads)
  const result = loadQuota(provider, home, query)
  reads.add(result)
  try {
    return await result
  } finally {
    reads.delete(result)
    if (!reads.size) pending.delete(home)
  }
}

async function loadQuota(provider: QuotaProvider, home: string, query: () => Promise<unknown>, retry = true): Promise<AccountQuota> {
  const file = path.join(home, loginFile[provider])
  const version = async () => {
    const info = await stat(file, { bigint: true })
    return [file, info.ino, info.mtimeNs, info.size].join(':')
  }
  try {
    const key = await version()
    if (!(await inspectProviderLogin(provider, { codexHome: home, claudeHome: home })).loggedIn) return []
    const cached = cache.get(file)
    if (cached?.key === key && cached.until > Date.now()) return cached.result
    for (const [path, entry] of cache) if (entry.until <= Date.now()) cache.delete(path)
    const result = query().then(async value => {
      if (await version() === key) return parsers[provider](value)
      // 读额度时 CLI 可能顺手续期令牌并重写登录文件，与换号无法区分。旧结果照样丢弃，
      // 按新文件重读一次，否则久未使用的账号第一次总是「查不到额度」。
      return retry && !isAccountClearing(path.basename(home)) ? loadQuota(provider, home, query, false) : []
    }).catch(() => [])
    const entry = { key, until: Date.now() + 30000, result }
    cache.set(file, entry)
    const windows = await result
    if (cache.get(file) === entry) {
      entry.until = Math.min(entry.until, ...windows.map(w => w.resetAt ?? Infinity))
      if (!windows.length) entry.until = Date.now() + 3000
    }
    return windows
  } catch {
    return []
  }
}

import { prepareAccountHome } from './provider-accounts.js'
import { stat } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { z } from 'zod'
import type { CodexQuota } from '../shared/schema.js'
import { inspectProviderLogin, isAccountClearing } from './provider-login.js'

const windowSchema = z.object({
  usedPercent: z.number().min(0).max(100),
  windowDurationMins: z.number().int().positive(),
  resetsAt: z.number().int().positive().nullish().catch(null),
})
const responseSchema = z.object({
  rateLimits: z.object({ primary: z.unknown().optional(), secondary: z.unknown().optional() }),
})

export function parseCodexQuota(value: unknown): CodexQuota {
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

async function queryQuota(home: string) {
  const { resolveCommand, resolveCliLoginRuntime, readCodexStartupValue } = await import('./providers.js')
  const command = await resolveCommand('codex')
  if (!command) return null
  const runtime = resolveCliLoginRuntime('codex', process.env)
  runtime.env.CODEX_HOME = home
  if (home !== (process.env.CODEX_HOME?.trim() || path.join(os.homedir(), '.codex'))) await prepareAccountHome('codex', runtime, home)
  return readCodexStartupValue(command, runtime, {
    method: 'account/rateLimits/read',
  })
}

const cache = new Map<string, { key: string; until: number; result: Promise<CodexQuota> }>()

// A token refresh can replace auth.json and invalidate the cache before the old process exits.
// Track every in-flight read so clearing a slot also waits for superseded queries.
const pending = new Map<string, Set<Promise<CodexQuota>>>()

export async function drainCodexQuota(home: string) {
  await Promise.allSettled(pending.get(home) ?? [])
  cache.delete(path.join(home, 'auth.json'))
}

export async function readCodexQuota(
  codexHome = process.env.CODEX_HOME?.trim() || path.join(os.homedir(), '.codex'),
  query: () => Promise<unknown> = () => queryQuota(codexHome),
): Promise<CodexQuota> {
  if (isAccountClearing(path.basename(codexHome))) return []
  const reads = pending.get(codexHome) ?? new Set<Promise<CodexQuota>>()
  pending.set(codexHome, reads)
  const result = loadQuota(codexHome, query)
  reads.add(result)
  try {
    return await result
  } finally {
    reads.delete(result)
    if (!reads.size) pending.delete(codexHome)
  }
}

async function loadQuota(codexHome: string, query: () => Promise<unknown>): Promise<CodexQuota> {
  const file = path.join(codexHome, 'auth.json')
  const version = async () => {
    const info = await stat(file, { bigint: true })
    return [file, info.ino, info.mtimeNs, info.size].join(':')
  }
  try {
    const key = await version()
    if (!(await inspectProviderLogin('codex', { codexHome })).loggedIn) return []
    const cached = cache.get(file)
    if (cached?.key === key && cached.until > Date.now()) return cached.result
    for (const [path, entry] of cache) if (entry.until <= Date.now()) cache.delete(path)
    const result = query().then(async value => await version() === key ? parseCodexQuota(value) : []).catch(() => [])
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

import { useAccountHome } from './provider-accounts.js'
import { stat } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { z } from 'zod'
import type { CodexQuota } from '../shared/schema.js'
import { inspectProviderLogin } from './provider-login.js'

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
  if (home !== (process.env.CODEX_HOME?.trim() || path.join(os.homedir(), '.codex'))) useAccountHome('codex', runtime, home)
  return readCodexStartupValue(command, runtime, {
    method: 'account/rateLimits/read',
  })
}

const cache = new Map<string, { key: string; until: number; result: Promise<CodexQuota> }>()

export async function readCodexQuota(
  codexHome = process.env.CODEX_HOME?.trim() || path.join(os.homedir(), '.codex'),
  query: () => Promise<unknown> = () => queryQuota(codexHome),
): Promise<CodexQuota> {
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

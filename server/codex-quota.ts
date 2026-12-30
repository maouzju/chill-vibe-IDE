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

async function queryQuota() {
  const { resolveCommand, resolveCliLoginRuntime, readCodexStartupValue } = await import('./providers.js')
  const command = await resolveCommand('codex')
  if (!command) return null
  return readCodexStartupValue(command, resolveCliLoginRuntime('codex', process.env), {
    method: 'account/rateLimits/read',
  })
}

let cache: { key: string; until: number; result: Promise<CodexQuota> } | undefined

export async function readCodexQuota(
  codexHome = process.env.CODEX_HOME?.trim() || path.join(os.homedir(), '.codex'),
  query: () => Promise<unknown> = queryQuota,
): Promise<CodexQuota> {
  const file = path.join(codexHome, 'auth.json')
  const version = async () => {
    const info = await stat(file, { bigint: true })
    return [file, info.ino, info.mtimeNs, info.size].join(':')
  }
  try {
    const key = await version()
    if (!(await inspectProviderLogin('codex', { codexHome })).loggedIn) return []
    if (cache?.key === key && cache.until > Date.now()) return cache.result
    const result = query().then(async value => await version() === key ? parseCodexQuota(value) : []).catch(() => [])
    cache = { key, until: Date.now() + 30000, result }
    const windows = await result
    if (cache?.result === result) {
      cache.until = Math.min(cache.until, ...windows.map(w => w.resetAt ?? Infinity))
      if (!windows.length) cache.until = Date.now() + 3000
    }
    return windows
  } catch {
    return []
  }
}

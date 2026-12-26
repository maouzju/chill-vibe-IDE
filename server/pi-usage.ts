import { appendFile, mkdir, stat } from 'node:fs/promises'
import path from 'node:path'
import type { ProviderTurnUsage } from '../shared/schema.js'
import { getAppDataDir } from './app-paths.js'
import { readCompleteLines, toLocalDayKey, type UsageRow } from './usage-ledger-common.js'

// A Pi session contains full tool results and images. Record counters at the
// original event only, so opening Usage never scans or copies those histories.
const ledger = (dir: string) => path.join(dir, 'pi-usage.jsonl')

export async function appendPiUsage(
  sessionId: string,
  cwd: string,
  model: string,
  usage: ProviderTurnUsage,
  dir = getAppDataDir(),
  now = new Date(),
) {
  if (!(usage.used > 0)) return
  const row: UsageRow = {
    sessionId,
    cwd,
    model,
    day: toLocalDayKey(now),
    tokens: usage.used,
    outputTokens: usage.outputTokens ?? 0,
    replies: 1,
    lastTsMs: now.getTime(),
  }
  await mkdir(dir, { recursive: true })
  await appendFile(ledger(dir), JSON.stringify(row) + '\n', 'utf8')
}

export function createPiUsageReader(dir = getAppDataDir()) {
  const file = ledger(dir)
  const totals = new Map<string, UsageRow>()
  let offset = 0
  let identity: number | undefined
  let loading: Promise<void> | undefined
  const refresh = async () => {
    const info = await stat(file).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT') throw error
    })
    if (!info || info.size < offset || identity !== info.ino) {
      offset = 0
      totals.clear()
      identity = info?.ino
    }
    if (!info || info.size === offset) return
    const updates = new Map<string, UsageRow>()
    offset = await readCompleteLines(file, offset, info.size, (line) => {
      let row: UsageRow
      try {
        row = JSON.parse(line)
      } catch {
        return
      }
      if (
        !row ||
        typeof row.sessionId !== 'string' ||
        typeof row.cwd !== 'string' ||
        typeof row.day !== 'string' ||
        !/^\d{4}-\d{2}-\d{2}$/.test(row.day) ||
        !Number.isSafeInteger(row.tokens) ||
        row.tokens <= 0 ||
        !Number.isSafeInteger(row.outputTokens) ||
        !Number.isFinite(row.lastTsMs)
      )
        return
      const key = row.sessionId + '\0' + row.day
      const prev = updates.get(key) ?? totals.get(key)
      updates.set(
        key,
        prev
          ? {
              ...row,
              tokens: prev.tokens + row.tokens,
              outputTokens: prev.outputTokens + row.outputTokens,
              lastTsMs: Math.max(prev.lastTsMs, row.lastTsMs),
              replies: prev.replies + 1,
            }
          : { ...row, replies: 1 },
      )
    })
    for (const [key, row] of updates) totals.set(key, row)
  }
  return async () => {
    loading ??= refresh().finally(() => {
      loading = undefined
    })
    await loading
    return [...totals.values()]
  }
}

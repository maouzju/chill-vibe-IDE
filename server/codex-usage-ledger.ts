import { readFile, stat } from 'node:fs/promises'
import path from 'node:path'

import { getAppDataDir } from './app-paths.js'
import { getCodexArchivedDirs, getCodexSessionsDirs } from './external-history.js'
import {
  CACHE_FLUSH_INTERVAL_MS,
  hashKey,
  listFiles,
  numberOf,
  parseTimestamp,
  pruneSeen,
  readCompleteLines,
  seenAdd,
  seenHas,
  toLocalDayKey,
  writeJsonAtomic,
  type SeenStore,
  type UsageRow,
  type UsageScanState,
} from './usage-ledger-common.js'

/**
 * Codex 用量账本：增量扫描 ~/.codex/sessions（含 archived_sessions）下的 rollout jsonl，
 * 按 日 / 会话 / 模型 / cwd 聚合 token。SPEC：docs/specs/claude-usage-ledger「扩展：Codex / Gemini」EX-1/EX-2。
 *
 * 症状（要防的）：2026-11-30 实测本机 625 个 rollout 共 1.7 GB，统计卡完全看不到 Codex 的用量。
 * 根因：`token_count` 事件会被 CLI 重复发送（同一个累计值隔几十秒再发一遍），fork 出来的 rollout
 *   又会把父会话历史整段抄一遍——直接累加 `last_token_usage` 会把用量翻倍。
 * 为什么这样去重：同文件只在累计 `total_tokens` 比上次**增大**时入账；跨文件用「时间戳|累计值」哈希进
 *   已见集合。被否决的替代：只用 `token_usage_record.response_id` 去重——本机 540 个有 token_count 的
 *   rollout 里 7 个没有这种记录（老版本 CLI），会整份漏算。
 */

export const codexLedgerCacheFileName = 'codex-usage-ledger.json'
/** 口径变了就改这个数：旧缓存整份作废重扫。 */
export const codexLedgerCacheVersion = 1

/** [input, cachedInput, output, reasoning, total, replies, lastTsMs] */
type CodexBucket = [number, number, number, number, number, number, number]

type CodexFileEntry = {
  size: number
  offset: number
  sessionId: string
  cwd: string
  model: string
  /** 上一次入账时的累计 total_tokens；重复事件靠它挡掉。 */
  lastTotal: number
}

type CodexCache = {
  version: number
  lastScanAt: string | null
  files: Record<string, CodexFileEntry>
  buckets: Record<string, CodexBucket>
  seen: SeenStore
}

const createEmptyCache = (): CodexCache => ({
  version: codexLedgerCacheVersion,
  lastScanAt: null,
  files: {},
  buckets: {},
  seen: {},
})

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

type CodexLedgerOptions = {
  dataDir?: string
  /** 测试注入；默认 sessions + archived_sessions 两类目录（pitfall 32 多家目录）。 */
  sessionsDirs?: () => string[]
  now?: () => Date
}

export const createCodexUsageLedger = (options: CodexLedgerOptions = {}) => {
  const dataDir = options.dataDir ?? getAppDataDir()
  const sessionsDirs = options.sessionsDirs ?? (() => [...getCodexSessionsDirs(), ...getCodexArchivedDirs()])
  const now = options.now ?? (() => new Date())
  const cachePath = path.join(dataDir, codexLedgerCacheFileName)

  let cache: CodexCache | null = null
  let loadPromise: Promise<CodexCache> | null = null
  let dirty = false
  let writeChain: Promise<void> = Promise.resolve()
  let scanPromise: Promise<void> | null = null
  const scan: UsageScanState = { scanning: false, done: 0, total: 0, lastScanAt: null, error: null }

  const loadCache = async (): Promise<CodexCache> => {
    if (cache) return cache
    loadPromise ??= (async () => {
      try {
        const raw = JSON.parse(await readFile(cachePath, 'utf8')) as Partial<CodexCache>
        if (raw && raw.version === codexLedgerCacheVersion && raw.files && raw.buckets && raw.seen) {
          cache = {
            version: codexLedgerCacheVersion,
            lastScanAt: typeof raw.lastScanAt === 'string' ? raw.lastScanAt : null,
            files: raw.files,
            buckets: raw.buckets,
            seen: raw.seen,
          }
          scan.lastScanAt = cache.lastScanAt
        }
      } catch {
        // 没有缓存或读不出来：从头扫
      }
      cache ??= createEmptyCache()
      return cache
    })()
    return loadPromise
  }

  const flush = () => {
    if (!cache || !dirty) return writeChain
    const snapshot = JSON.stringify(cache)
    dirty = false
    writeChain = writeChain
      .then(() => writeJsonAtomic(dataDir, cachePath, snapshot))
      .catch((error) => {
        console.warn('[codex-usage-ledger] cache write failed', error)
      })
    return writeChain
  }

  const ingestLine = (store: CodexCache, entry: CodexFileEntry, line: string) => {
    const hasToken = line.includes('"token_count"')
    const hasTurn = line.includes('"turn_context"')
    const hasMeta = line.includes('"session_meta"')
    if (!hasToken && !hasTurn && !hasMeta) return
    let row: Record<string, unknown>
    try {
      row = JSON.parse(line) as Record<string, unknown>
    } catch {
      return
    }
    const payload = isRecord(row.payload) ? row.payload : null
    if (!payload) return

    if (row.type === 'session_meta') {
      const id = typeof payload.id === 'string' && payload.id ? payload.id : typeof payload.session_id === 'string' ? payload.session_id : ''
      if (id) entry.sessionId = id
      if (typeof payload.cwd === 'string' && payload.cwd) entry.cwd = payload.cwd
      return
    }

    if (row.type === 'turn_context') {
      if (typeof payload.model === 'string' && payload.model) entry.model = payload.model
      if (typeof payload.cwd === 'string' && payload.cwd) entry.cwd = payload.cwd
      return
    }

    if (row.type !== 'event_msg' || payload.type !== 'token_count') return
    const info = isRecord(payload.info) ? payload.info : null
    const total = info && isRecord(info.total_token_usage) ? info.total_token_usage : null
    const last = info && isRecord(info.last_token_usage) ? info.last_token_usage : null
    const timestamp = parseTimestamp(row.timestamp)
    if (!total || !last || !timestamp) return

    const totalTokens = numberOf(total.total_tokens)
    // 累计值没增大 = CLI 重发的同一个事件
    if (totalTokens <= entry.lastTotal) return
    entry.lastTotal = totalTokens

    const day = toLocalDayKey(timestamp)
    const hash = hashKey(`${String(row.timestamp)}|${totalTokens}|${numberOf(total.input_tokens)}`)
    if (seenHas(store.seen, day, hash)) return
    seenAdd(store.seen, day, hash)

    const bucketKey = `${day}|${entry.sessionId}|${entry.model}|${entry.cwd}`
    const bucket = store.buckets[bucketKey] ?? [0, 0, 0, 0, 0, 0, 0]
    bucket[0] += numberOf(last.input_tokens)
    bucket[1] += numberOf(last.cached_input_tokens)
    bucket[2] += numberOf(last.output_tokens)
    bucket[3] += numberOf(last.reasoning_output_tokens)
    bucket[4] += numberOf(last.total_tokens) || numberOf(last.input_tokens) + numberOf(last.output_tokens)
    bucket[5] += 1
    if (timestamp.getTime() > bucket[6]) bucket[6] = timestamp.getTime()
    store.buckets[bucketKey] = bucket
  }

  const ingestFile = async (store: CodexCache, filePath: string, size: number) => {
    const known = store.files[filePath]
    // 文件变小 = 被重写：从头重读（旧事件靠已见集合挡住），并把逐文件状态一并清零
    const rewound = !known || known.size > size
    const entry: CodexFileEntry =
      known && !rewound
        ? { ...known }
        : {
            size,
            offset: 0,
            sessionId: path.basename(filePath, '.jsonl'),
            cwd: known?.cwd ?? '',
            model: known?.model ?? '',
            lastTotal: 0,
          }
    const consumed = await readCompleteLines(filePath, entry.offset, size, (line) => ingestLine(store, entry, line))
    entry.size = size
    entry.offset = consumed
    store.files[filePath] = entry
    dirty = true
  }

  const runScan = async () => {
    const store = await loadCache()
    scan.scanning = true
    scan.error = null
    scan.done = 0
    scan.total = 0
    let lastFlushAt = Date.now()
    try {
      const todo: Array<{ filePath: string; size: number }> = []
      const seenPaths = new Set<string>()
      for (const root of sessionsDirs()) {
        for (const filePath of await listFiles(root, (name) => name.endsWith('.jsonl'))) {
          if (seenPaths.has(filePath)) continue
          seenPaths.add(filePath)
          let fileStat
          try {
            fileStat = await stat(filePath)
          } catch {
            continue
          }
          const known = store.files[filePath]
          if (!known || known.size !== fileStat.size) {
            todo.push({ filePath, size: fileStat.size })
          }
        }
      }
      scan.total = todo.length
      for (const item of todo) {
        try {
          await ingestFile(store, item.filePath, item.size)
        } catch (error) {
          console.warn('[codex-usage-ledger] skip unreadable file', item.filePath, error)
        }
        scan.done += 1
        if (Date.now() - lastFlushAt > CACHE_FLUSH_INTERVAL_MS) {
          lastFlushAt = Date.now()
          void flush()
        }
        // 让出事件循环：扫描跑在后台，不能把主进程占死
        await new Promise<void>((resolve) => setImmediate(resolve))
      }
      pruneSeen(store.seen, now())
      store.lastScanAt = now().toISOString()
      scan.lastScanAt = store.lastScanAt
      dirty = true
    } catch (error) {
      scan.error = error instanceof Error ? error.message : String(error)
    } finally {
      scan.scanning = false
      await flush()
    }
  }

  const ensureScan = ({ force }: { force: boolean }) => {
    if (scanPromise) return scanPromise
    if (!force && scan.lastScanAt) return null
    scanPromise = runScan().finally(() => {
      scanPromise = null
    })
    return scanPromise
  }

  const bucketRows = (store: CodexCache): UsageRow[] => {
    const rows: UsageRow[] = []
    for (const [bucketKey, bucket] of Object.entries(store.buckets)) {
      const first = bucketKey.indexOf('|')
      const second = bucketKey.indexOf('|', first + 1)
      const third = bucketKey.indexOf('|', second + 1)
      if (first < 0 || second < 0 || third < 0) continue
      rows.push({
        day: bucketKey.slice(0, first),
        sessionId: bucketKey.slice(first + 1, second),
        model: bucketKey.slice(second + 1, third),
        cwd: bucketKey.slice(third + 1),
        tokens: bucket[4],
        outputTokens: bucket[2],
        replies: bucket[5],
        lastTsMs: bucket[6],
      })
    }
    return rows
  }

  return {
    /** 等缓存加载完（同步读 rows / knownCwds 之前调）。 */
    async ready() {
      await loadCache()
    },
    /** 请求入口：按需在后台启动扫描（不等它），立刻返回扫描状态。 */
    async touch(force: boolean) {
      await loadCache()
      void ensureScan({ force })
    },
    /** 等一次完整扫描结束（测试与手动刷新用）。 */
    async scan() {
      await loadCache()
      await (ensureScan({ force: true }) ?? Promise.resolve())
    },
    /** 已入账的全部行（同步读缓存；还没加载过则为空）。 */
    rows: (): UsageRow[] => (cache ? bucketRows(cache) : []),
    /** 已见过的全部 cwd，给 Gemini 的项目哈希反算当候选。 */
    knownCwds: (): string[] => {
      const cwds = new Set<string>()
      for (const row of cache ? bucketRows(cache) : []) {
        if (row.cwd) cwds.add(row.cwd)
      }
      return Array.from(cwds)
    },
    flush,
    getScanState: (): UsageScanState => ({ ...scan }),
  }
}

export type CodexUsageLedger = ReturnType<typeof createCodexUsageLedger>

let sharedLedger: CodexUsageLedger | null = null

/** 懒建：数据目录在 Electron 配好 CHILL_VIBE_DATA_DIR 之后才算数（pitfall 77 / 79）。 */
export const getCodexUsageLedger = () => {
  sharedLedger ??= createCodexUsageLedger()
  return sharedLedger
}

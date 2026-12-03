import crypto from 'node:crypto'
import { readFile, stat } from 'node:fs/promises'
import path from 'node:path'

import { getAppDataDir } from './app-paths.js'
import { getGeminiTmpDirs } from './external-history.js'
import {
  CACHE_FLUSH_INTERVAL_MS,
  listFiles,
  parseTimestamp,
  readCompleteLines,
  toLocalDayKey,
  writeJsonAtomic,
  type UsageRow,
  type UsageScanState,
} from './usage-ledger-common.js'

/**
 * Gemini 用量账本：扫描 ~/.gemini/tmp/<项目哈希>/chats/session-*.json，按 日 / 模型 聚合 token。
 * SPEC：docs/specs/claude-usage-ledger「扩展：Codex / Gemini」EX-1/EX-2。
 *
 * 症状（要防的）：会话文件是**整份 JSON**（2026-11-30 实测本机 436 个、共 359 MB、最大 94 MB），
 *   `JSON.parse` 一个 94 MB 文件会在主进程瞬间吃掉几百 MB 堆（pitfall 55 的形状）。
 * 根因：Gemini CLI 不写 jsonl，每个回合把整份会话重写一遍。
 * 为什么这样读：CLI 用 `JSON.stringify(x, null, 2)` 写文件，消息对象的字段固定落在 6 格缩进、
 *   `tokens` 子字段在 8 格缩进，而 `content` 是转义后的单行字符串，不会弄乱缩进。所以逐行状态机就够了，
 *   内存上界是 1 MiB 块。被否决的替代：整文件 `JSON.parse`（上述内存问题）、引入流式 JSON 解析依赖
 *   （为一个固定格式不值得）。代价是 CLI 若改了缩进会静默算 0——`tests/gemini-usage-ledger.test.ts`
 *   把流式结果与 `JSON.parse` 逐项对拍，改了缩进测试会立刻红。
 */

export const geminiLedgerCacheFileName = 'gemini-usage-ledger.json'
/** 口径变了就改这个数：旧缓存整份作废重扫。 */
export const geminiLedgerCacheVersion = 2

/** [tokens, outputTokens(含 thoughts), replies, lastTsMs] */
type GeminiBucket = [number, number, number, number]

export type GeminiSessionScan = {
  sessionId: string
  /** key = `${day}|${model}` */
  buckets: Record<string, GeminiBucket>
}

type GeminiFileEntry = {
  size: number
  mtimeMs: number
  sessionId: string
  projectHash: string
  /** 0.72+ slug 目录里的 `.project_root` 标记直接给出真实项目路径；旧版为空串由调用方反算哈希。 */
  projectRoot?: string
  buckets: Record<string, GeminiBucket>
}

type GeminiCache = {
  version: number
  lastScanAt: string | null
  files: Record<string, GeminiFileEntry>
}

/** Gemini CLI 的项目目录名 = sha256(项目绝对路径)；本机实测与 Codex 的 cwd 逐个吻合。 */
export const geminiProjectHash = (projectPath: string) => crypto.createHash('sha256').update(projectPath).digest('hex')

const SESSION_ID_LINE = /^ {2}"sessionId": "([^"]*)",?$/
const MESSAGE_OPEN = /^ {4}\{$/
const MESSAGE_CLOSE = /^ {4}\},?$/
const TIMESTAMP_LINE = /^ {6}"timestamp": "([^"]*)",?$/
const TYPE_LINE = /^ {6}"type": "([^"]*)",?$/
const MODEL_LINE = /^ {6}"model": "([^"]*)",?$/
const TOKENS_OPEN = /^ {6}"tokens": \{$/
const TOKENS_CLOSE = /^ {6}\},?$/
const TOKEN_FIELD = /^ {8}"([A-Za-z]+)": (-?\d+(?:\.\d+)?),?$/

type PendingMessage = {
  timestamp: string
  type: string
  model: string
  tokens: Record<string, number> | null
}

/** 逐行状态机；文件读取和单测共用这一份。 */
export const createGeminiLineScanner = () => {
  const result: GeminiSessionScan = { sessionId: '', buckets: {} }
  let message: PendingMessage | null = null
  let inTokens = false

  const commit = (pending: PendingMessage) => {
    if (pending.type !== 'gemini' || !pending.model || !pending.tokens) return
    const timestamp = parseTimestamp(pending.timestamp)
    if (!timestamp) return
    const tokens = pending.tokens
    const input = tokens.input ?? 0
    const output = tokens.output ?? 0
    const thoughts = tokens.thoughts ?? 0
    const tool = tokens.tool ?? 0
    const total = tokens.total && tokens.total > 0 ? tokens.total : input + output + thoughts + tool
    if (total <= 0) return
    const key = `${toLocalDayKey(timestamp)}|${pending.model}`
    const bucket = result.buckets[key] ?? [0, 0, 0, 0]
    bucket[0] += total
    bucket[1] += output + thoughts
    bucket[2] += 1
    if (timestamp.getTime() > bucket[3]) bucket[3] = timestamp.getTime()
    result.buckets[key] = bucket
  }

  return {
    push(line: string) {
      if (!message) {
        if (MESSAGE_OPEN.test(line)) {
          message = { timestamp: '', type: '', model: '', tokens: null }
          inTokens = false
          return
        }
        const session = SESSION_ID_LINE.exec(line)
        if (session) result.sessionId = session[1]!
        return
      }
      if (inTokens) {
        const field = TOKEN_FIELD.exec(line)
        if (field) {
          message.tokens ??= {}
          message.tokens[field[1]!] = Number(field[2])
        } else if (TOKENS_CLOSE.test(line)) {
          inTokens = false
        }
        return
      }
      if (MESSAGE_CLOSE.test(line)) {
        commit(message)
        message = null
        return
      }
      const timestamp = TIMESTAMP_LINE.exec(line)
      if (timestamp) {
        message.timestamp = timestamp[1]!
        return
      }
      const type = TYPE_LINE.exec(line)
      if (type) {
        message.type = type[1]!
        return
      }
      const model = MODEL_LINE.exec(line)
      if (model) {
        message.model = model[1]!
        return
      }
      if (TOKENS_OPEN.test(line)) {
        inTokens = true
        message.tokens = {}
      }
    },
    result: () => result,
  }
}

/** 整段文本版本（单测用）；生产路径走 readCompleteLines 流式喂行。 */
export const scanGeminiSessionText = (text: string): GeminiSessionScan => {
  const scanner = createGeminiLineScanner()
  for (const line of text.split('\n')) {
    scanner.push(line.endsWith('\r') ? line.slice(0, -1) : line)
  }
  return scanner.result()
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

/**
 * 0.72+ `.jsonl` 会话扫描器：同一条消息可能先写无 tokens 再覆写带 tokens，因此按 id 保留最新一条，
 * 支持 `$rewindTo` 回退，扫描结束后再汇总到 buckets。
 */
export const createGeminiJsonlLineScanner = () => {
  let sessionId = ''
  const messages = new Map<string, PendingMessage>()
  let fallbackIndex = 0

  const extractPending = (record: Record<string, unknown>): PendingMessage => {
    const tokensRecord = isRecord(record.tokens) ? record.tokens : null
    let tokens: Record<string, number> | null = null
    if (tokensRecord) {
      tokens = {}
      for (const [k, v] of Object.entries(tokensRecord)) {
        if (typeof v === 'number' && Number.isFinite(v)) {
          tokens[k] = v
        }
      }
    }
    return {
      timestamp: typeof record.timestamp === 'string' ? record.timestamp : '',
      type: typeof record.type === 'string' ? record.type : '',
      model: typeof record.model === 'string' ? record.model : '',
      tokens,
    }
  }

  return {
    push(line: string) {
      const trimmed = line.trim()
      if (!trimmed) return
      let record: unknown
      try {
        record = JSON.parse(trimmed)
      } catch {
        return
      }
      if (!isRecord(record)) return
      if (typeof record.sessionId === 'string' && record.sessionId.trim()) {
        sessionId = record.sessionId.trim()
      }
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
        return
      }
      if (isRecord(record.$set) && Array.isArray(record.$set.messages)) {
        messages.clear()
        for (const entry of record.$set.messages) {
          if (!isRecord(entry)) continue
          const id = typeof entry.id === 'string' ? entry.id : `__m_${fallbackIndex++}`
          messages.set(id, extractPending(entry))
        }
        return
      }
      if (typeof record.id === 'string' && !('$patch' in record)) {
        messages.set(record.id, extractPending(record))
      }
    },
    result(): GeminiSessionScan {
      const buckets: Record<string, GeminiBucket> = {}
      for (const pending of messages.values()) {
        if (pending.type !== 'gemini' || !pending.model || !pending.tokens) continue
        const timestamp = parseTimestamp(pending.timestamp)
        if (!timestamp) continue
        const tokens = pending.tokens
        const input = tokens.input ?? 0
        const output = tokens.output ?? 0
        const thoughts = tokens.thoughts ?? 0
        const tool = tokens.tool ?? 0
        const total = tokens.total && tokens.total > 0 ? tokens.total : input + output + thoughts + tool
        if (total <= 0) continue
        const key = `${toLocalDayKey(timestamp)}|${pending.model}`
        const bucket = buckets[key] ?? [0, 0, 0, 0]
        bucket[0] += total
        bucket[1] += output + thoughts
        bucket[2] += 1
        if (timestamp.getTime() > bucket[3]) bucket[3] = timestamp.getTime()
        buckets[key] = bucket
      }
      return { sessionId, buckets }
    },
  }
}

const createEmptyCache = (): GeminiCache => ({ version: geminiLedgerCacheVersion, lastScanAt: null, files: {} })

type GeminiLedgerOptions = {
  dataDir?: string
  /** 测试注入；默认 ~/.gemini/tmp 候选目录。 */
  tmpDirs?: () => string[]
  now?: () => Date
}

export const createGeminiUsageLedger = (options: GeminiLedgerOptions = {}) => {
  const dataDir = options.dataDir ?? getAppDataDir()
  const tmpDirs = options.tmpDirs ?? getGeminiTmpDirs
  const now = options.now ?? (() => new Date())
  const cachePath = path.join(dataDir, geminiLedgerCacheFileName)

  let cache: GeminiCache | null = null
  let loadPromise: Promise<GeminiCache> | null = null
  let dirty = false
  let writeChain: Promise<void> = Promise.resolve()
  let scanPromise: Promise<void> | null = null
  const scan: UsageScanState = { scanning: false, done: 0, total: 0, lastScanAt: null, error: null }

  const loadCache = async (): Promise<GeminiCache> => {
    if (cache) return cache
    loadPromise ??= (async () => {
      try {
        const raw = JSON.parse(await readFile(cachePath, 'utf8')) as Partial<GeminiCache>
        if (raw && raw.version === geminiLedgerCacheVersion && raw.files) {
          cache = {
            version: geminiLedgerCacheVersion,
            lastScanAt: typeof raw.lastScanAt === 'string' ? raw.lastScanAt : null,
            files: raw.files,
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
        console.warn('[gemini-usage-ledger] cache write failed', error)
      })
    return writeChain
  }

  const ingestFile = async (store: GeminiCache, filePath: string, size: number, mtimeMs: number) => {
    const isJsonl = filePath.endsWith('.jsonl')
    const scanner = isJsonl ? createGeminiJsonlLineScanner() : createGeminiLineScanner()
    // .json 要认的字段行都在 200 字节以内，64 KiB 以上一定是内容载荷；.jsonl 每行是一整条消息 JSON，
    // 给到 512 KiB 防止常规消息被截断解析失败，同时避免单行几十 MB 导致 OOM。
    await readCompleteLines(filePath, 0, size, (line) => scanner.push(line), isJsonl ? 512 * 1024 : 64 * 1024)
    const result = scanner.result()
    const projectDir = path.dirname(path.dirname(filePath))
    const projectRootRaw = await readFile(path.join(projectDir, '.project_root'), 'utf8').catch(() => '')
    const projectRoot = projectRootRaw.trim()
    store.files[filePath] = {
      size,
      mtimeMs,
      sessionId: result.sessionId || path.basename(filePath, isJsonl ? '.jsonl' : '.json'),
      // 目录名才是 CLI 认的项目哈希或 0.72+ slug；文件里的 projectHash 字段与旧版一致，但目录名不依赖解析
      projectHash: path.basename(projectDir),
      ...(projectRoot ? { projectRoot } : {}),
      buckets: result.buckets,
    }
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
      const todo: Array<{ filePath: string; size: number; mtimeMs: number }> = []
      const present = new Set<string>()
      for (const root of tmpDirs()) {
        for (const filePath of await listFiles(
          root,
          (name) => name.startsWith('session-') && (name.endsWith('.json') || name.endsWith('.jsonl')),
        )) {
          // 只认 <项目哈希或slug>/chats/ 下的会话文件，其它目录里恰好叫 session-*.json(l) 的不算
          if (path.basename(path.dirname(filePath)) !== 'chats') continue
          present.add(filePath)
          let fileStat
          try {
            fileStat = await stat(filePath)
          } catch {
            continue
          }
          const known = store.files[filePath]
          if (!known || known.size !== fileStat.size || known.mtimeMs !== fileStat.mtimeMs) {
            todo.push({ filePath, size: fileStat.size, mtimeMs: fileStat.mtimeMs })
          }
        }
      }
      for (const known of Object.keys(store.files)) {
        if (!present.has(known)) {
          delete store.files[known]
          dirty = true
        }
      }
      scan.total = todo.length
      for (const item of todo) {
        try {
          await ingestFile(store, item.filePath, item.size, item.mtimeMs)
        } catch (error) {
          console.warn('[gemini-usage-ledger] skip unreadable file', item.filePath, error)
        }
        scan.done += 1
        if (Date.now() - lastFlushAt > CACHE_FLUSH_INTERVAL_MS) {
          lastFlushAt = Date.now()
          void flush()
        }
        // 让出事件循环：扫描跑在后台，不能把主进程占死
        await new Promise<void>((resolve) => setImmediate(resolve))
      }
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

  return {
    /** 等缓存加载完（同步读 rows / knownCwds 之前调）。 */
    async ready() {
      await loadCache()
    },
    /** 请求入口：按需在后台启动扫描（不等它）。 */
    async touch(force: boolean) {
      await loadCache()
      void ensureScan({ force })
    },
    /** 等一次完整扫描结束（测试与手动刷新用）。 */
    async scan() {
      await loadCache()
      await (ensureScan({ force: true }) ?? Promise.resolve())
    },
    /**
     * 已入账的全部行。`resolveCwd` 把项目哈希反算回路径（候选由调用方给）；反算不出返回 null，
     * 此时 `cwd` 为空串、调用方用 `projectHash` 兜底命名。
     */
    rows: (resolveCwd: (projectHash: string) => string | null): UsageRow[] => {
      if (!cache) return []
      const rows: UsageRow[] = []
      const resolved = new Map<string, string>()
      for (const entry of Object.values(cache.files)) {
        let cwd = entry.projectRoot?.trim() || ''
        if (!cwd) {
          const cached = resolved.get(entry.projectHash)
          if (cached === undefined) {
            cwd = resolveCwd(entry.projectHash) ?? ''
            resolved.set(entry.projectHash, cwd)
          } else {
            cwd = cached
          }
        }
        for (const [key, bucket] of Object.entries(entry.buckets)) {
          const sep = key.indexOf('|')
          if (sep < 0) continue
          rows.push({
            day: key.slice(0, sep),
            model: key.slice(sep + 1),
            sessionId: entry.sessionId,
            cwd,
            projectHash: entry.projectHash,
            tokens: bucket[0],
            outputTokens: bucket[1],
            replies: bucket[2],
            lastTsMs: bucket[3],
          })
        }
      }
      return rows
    },
    flush,
    getScanState: (): UsageScanState => ({ ...scan }),
  }
}

export type GeminiUsageLedger = ReturnType<typeof createGeminiUsageLedger>

let sharedLedger: GeminiUsageLedger | null = null

/** 懒建：数据目录在 Electron 配好 CHILL_VIBE_DATA_DIR 之后才算数（pitfall 77 / 79）。 */
export const getGeminiUsageLedger = () => {
  sharedLedger ??= createGeminiUsageLedger()
  return sharedLedger
}

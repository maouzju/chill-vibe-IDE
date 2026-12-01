import { mkdir, open, readdir, rename, writeFile } from 'node:fs/promises'
import path from 'node:path'

/**
 * Codex / Gemini 用量账本共用的小零件（docs/specs/claude-usage-ledger「扩展：Codex / Gemini」）。
 * Claude 账本是先写的、缓存口径已经定型，刻意不改它去共用这些——动它就可能让 12.7 MB 的缓存作废重扫。
 */

/** 一行账本记录：某天某会话用某模型在某 cwd 下的合计。项目归属留到查询层按 cwd 现算。 */
export type UsageRow = {
  day: string
  sessionId: string
  cwd: string
  /** Gemini 才有：反算不出 cwd 时用它给项目起名（`gemini:<哈希前 8 位>`）。 */
  projectHash?: string
  model: string
  /** 总 token（含缓存命中 / 思考）。口径见 requirements EX-2。 */
  tokens: number
  outputTokens: number
  /** 回复条数（一次模型调用算一条）。 */
  replies: number
  lastTsMs: number
}

export type UsageScanState = {
  scanning: boolean
  done: number
  total: number
  lastScanAt: string | null
  error: string | null
}

export const HASH_WIDTH = 11
export const SEEN_RETENTION_DAYS = 120
export const READ_CHUNK_BYTES = 1024 * 1024
export const CACHE_FLUSH_INTERVAL_MS = 10_000

const pad2 = (value: number) => (value < 10 ? `0${value}` : String(value))

/** 本地日期：用户看的是自己的作息，UTC 会把晚上八点以后的活推到第二天（与统计卡同口径）。 */
export const toLocalDayKey = (date: Date) =>
  `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`

export const parseTimestamp = (value: unknown): Date | null => {
  if (typeof value !== 'string' || !value) return null
  const parsed = new Date(value)
  return Number.isNaN(parsed.getTime()) ? null : parsed
}

export const numberOf = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) ? value : 0)

/** FNV-1a 52 bit → 11 位 base36。键集合只用于去重，碰撞概率在百万键量级上可忽略。 */
export const hashKey = (key: string) => {
  let hash = 0xcbf29ce484222325n
  for (let index = 0; index < key.length; index += 1) {
    hash ^= BigInt(key.charCodeAt(index))
    hash = (hash * 0x100000001b3n) & 0xfffffffffffffn
  }
  return hash.toString(36).padStart(HASH_WIDTH, '0').slice(-HASH_WIDTH)
}

/** day → 定宽哈希拼接；只保留最近 SEEN_RETENTION_DAYS 天，体积有上界。 */
export type SeenStore = Record<string, string>

export const seenHas = (seen: SeenStore, day: string, hash: string) => {
  const bucket = seen[day]
  if (!bucket) return false
  for (let index = 0; index < bucket.length; index += HASH_WIDTH) {
    if (bucket.startsWith(hash, index)) return true
  }
  return false
}

export const seenAdd = (seen: SeenStore, day: string, hash: string) => {
  seen[day] = (seen[day] ?? '') + hash
}

export const pruneSeen = (seen: SeenStore, now: Date) => {
  const cutoff = new Date(now)
  cutoff.setDate(cutoff.getDate() - SEEN_RETENTION_DAYS)
  const cutoffKey = toLocalDayKey(cutoff)
  for (const day of Object.keys(seen)) {
    if (day < cutoffKey) delete seen[day]
  }
}

export const listFiles = async (root: string, accept: (name: string) => boolean): Promise<string[]> => {
  const files: string[] = []
  const walk = async (dir: string) => {
    let entries
    try {
      entries = await readdir(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) {
        await walk(full)
      } else if (entry.isFile() && accept(entry.name)) {
        files.push(full)
      }
    }
  }
  await walk(root)
  return files
}

/** 单行上限：超过的行只交出开头这么多字节（其余丢弃）。见 readCompleteLines。 */
export const MAX_LINE_BYTES = 4 * 1024 * 1024

/**
 * 只读 [offset, size) 里完整的行，回调每行文本；返回已消费到的字节偏移。
 *
 * 用 Buffer 做块间拼接而不是字符串：多字节字符正好横跨 1 MiB 边界时，字符串解码会产出 U+FFFD，
 * 既弄坏那一行也让「已消费字节数」算错（Claude 账本那边的老写法有这个隐患，新账本不照搬）。
 *
 * 症状（2026-11-30 实测）：Gemini 会话文件里有单行几十 MB 的内容（整段工具输出 / 图片被转义成
 *   一行字符串），最大的文件 94 MB；把这样的行整行拼进内存，`--max-old-space-size=120` 下直接 OOM。
 * 为什么截断是安全的：账本要认的行（token_count / 消息的 type·model·tokens 字段行）都很短，
 *   超过 `maxLineBytes` 的一定是内容载荷；交出开头一截再丢弃余下，既不会丢数，也不会把一行读爆内存。
 *   被否决的替代：整行读完再判断——正是上面那个 OOM。
 */
export const readCompleteLines = async (
  filePath: string,
  offset: number,
  size: number,
  onLine: (line: string) => void,
  maxLineBytes = MAX_LINE_BYTES,
): Promise<number> => {
  const handle = await open(filePath, 'r')
  let consumed = offset
  try {
    const chunk = Buffer.allocUnsafe(READ_CHUNK_BYTES)
    let carry: Buffer = Buffer.alloc(0)
    // 正处在一条超长行的中间：已经交出过它的开头，余下的字节直接丢弃，直到见到换行
    let skipping = false
    let position = offset
    const emit = (buffer: Buffer, start: number, end: number) => {
      const stop = Math.min(end, start + maxLineBytes)
      const text = buffer.toString('utf8', start, stop)
      const trimmed = text.endsWith('\r') ? text.slice(0, -1) : text
      if (trimmed) onLine(trimmed)
    }
    while (position < size) {
      const { bytesRead } = await handle.read(chunk, 0, Math.min(READ_CHUNK_BYTES, size - position), position)
      if (bytesRead <= 0) break
      position += bytesRead
      const merged: Buffer = carry.length > 0 ? Buffer.concat([carry, chunk.subarray(0, bytesRead)]) : Buffer.from(chunk.subarray(0, bytesRead))
      let start = 0
      for (let newline = merged.indexOf(0x0a, start); newline >= 0; newline = merged.indexOf(0x0a, start)) {
        if (skipping) {
          skipping = false
        } else {
          emit(merged, start, newline)
        }
        start = newline + 1
      }
      const rest = merged.subarray(start)
      if (skipping) {
        carry = Buffer.alloc(0)
      } else if (rest.length > maxLineBytes) {
        emit(rest, 0, maxLineBytes)
        skipping = true
        carry = Buffer.alloc(0)
      } else {
        carry = rest
      }
      consumed = position - carry.length
    }
  } finally {
    await handle.close()
  }
  return consumed
}

/** tmp + rename 的异步落盘，调用方负责串行化（writeChain）。不借 state-store 的 atomicWriteFile（pitfall 15 / 58）。 */
export const writeJsonAtomic = async (dir: string, filePath: string, payload: string) => {
  await mkdir(dir, { recursive: true })
  const tmpPath = `${filePath}.${process.pid}.tmp`
  await writeFile(tmpPath, payload, 'utf8')
  await rename(tmpPath, filePath)
}

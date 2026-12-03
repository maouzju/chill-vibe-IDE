import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'

import { providerSchema, type Provider } from '../shared/schema.js'
import { getAppDataDir } from './app-paths.js'

// 「额外消耗」账本（docs/specs/relay-health-and-waste B1）：回合收尾时渲染端把这一回合的消耗连同中转站发过来，
// 这里按「本地日期 × 中转站」累加成桶，供统计卡按天、按中转站看。
//
// 被否决：从消息 meta 现算——归档会话送进渲染进程时 meta 已剥掉，关掉的卡数据就没了；
//   放进 AppState——每次落盘整份状态都要带上它，还要改共享 schema 与归档链路。
// 落盘沿用 proxy-stats-store 的「内存累积 + 节流异步写 + 退出同步兜底 + 序号防旧快照回写」（pitfall #269/#274）。

const TURN_WASTE_LEDGER_FILE = 'turn-waste-ledger.json'
const retentionDays = 400
const flushIntervalMs = 2_000
const maxRelayKeyLength = 256
const maxRelayLabelLength = 120

export type TurnWasteCounts = {
  disconnects: number
  turnResends: number
  sessionRestarts: number
  cacheRewriteCount: number
  cacheRewriteTokens: number
}

const wasteFields = [
  'disconnects',
  'turnResends',
  'sessionRestarts',
  'cacheRewriteCount',
  'cacheRewriteTokens',
] as const satisfies readonly (keyof TurnWasteCounts)[]

export type TurnWasteRecordRequest = {
  /** 回合收尾的时刻（毫秒）。 */
  at: number
  provider: Provider
  relayKey: string
  relayLabel: string
  waste: TurnWasteCounts
}

export type TurnWasteBucket = {
  /** 本地日期 `YYYY-MM-DD`。 */
  day: string
  provider: Provider
  relayKey: string
  relayLabel: string
  /** 记过消耗的回合数。 */
  turns: number
} & TurnWasteCounts

const pad2 = (value: number) => (value < 10 ? `0${value}` : String(value))

// 本地日期而不是 UTC：和统计卡日历同一口径（stats-card-metrics.ts 的 toLocalDayKey）。
const toLocalDayKey = (time: number) => {
  const date = new Date(time)
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`
}

const dayKeyPattern = /^\d{4}-\d{2}-\d{2}$/

const isProvider = (value: unknown): value is Provider => providerSchema.safeParse(value).success

const toCount = (value: unknown) =>
  typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.round(value) : 0

const clamp = (value: string, max: number) => (value.length > max ? value.slice(0, max) : value)

/** IPC / HTTP 进来的请求：字符串长度无界、数字可能是负数或 NaN，统一在这里收口。 */
export const parseTurnWasteRecordRequest = (value: unknown): TurnWasteRecordRequest => {
  if (!value || typeof value !== 'object') {
    throw new Error('Invalid turn waste record.')
  }

  const record = value as Record<string, unknown>
  const at = Number(record.at)
  const relayKey = typeof record.relayKey === 'string' ? clamp(record.relayKey.trim(), maxRelayKeyLength) : ''
  const relayLabel = typeof record.relayLabel === 'string' ? clamp(record.relayLabel.trim(), maxRelayLabelLength) : ''
  const rawWaste = record.waste && typeof record.waste === 'object' ? (record.waste as Record<string, unknown>) : null

  if (!Number.isFinite(at) || at <= 0 || !isProvider(record.provider) || !relayKey || !rawWaste) {
    throw new Error('Invalid turn waste record.')
  }

  const waste = {} as TurnWasteCounts
  for (const field of wasteFields) {
    waste[field] = toCount(rawWaste[field])
  }

  return { at, provider: record.provider, relayKey, relayLabel, waste }
}

const normalizeBucket = (input: unknown): TurnWasteBucket | null => {
  if (!input || typeof input !== 'object') {
    return null
  }

  const record = input as Record<string, unknown>
  if (typeof record.day !== 'string' || !dayKeyPattern.test(record.day) || !isProvider(record.provider)) {
    return null
  }

  const relayKey = typeof record.relayKey === 'string' ? clamp(record.relayKey, maxRelayKeyLength) : ''
  if (!relayKey) {
    return null
  }

  const bucket: TurnWasteBucket = {
    day: record.day,
    provider: record.provider,
    relayKey,
    relayLabel: typeof record.relayLabel === 'string' ? clamp(record.relayLabel, maxRelayLabelLength) : '',
    turns: toCount(record.turns),
    disconnects: 0,
    turnResends: 0,
    sessionRestarts: 0,
    cacheRewriteCount: 0,
    cacheRewriteTokens: 0,
  }
  for (const field of wasteFields) {
    bucket[field] = toCount(record[field])
  }
  return bucket
}

const bucketKey = (day: string, relayKey: string) => `${day}\u0000${relayKey}`

type TurnWasteLedgerOptions = {
  storePath?: string
  now?: () => number
  flushIntervalMs?: number
}

export class TurnWasteLedger {
  private readonly storePath: string
  private readonly now: () => number
  private readonly flushIntervalMs: number
  private readonly buckets = new Map<string, TurnWasteBucket>()
  private dirty = false
  private flushTimer: ReturnType<typeof setTimeout> | null = null
  private writeChain: Promise<void> = Promise.resolve()
  private writeSeq = 0
  private lastWrittenSeq = 0

  constructor(options: TurnWasteLedgerOptions = {}) {
    this.storePath = path.resolve(options.storePath ?? path.join(getAppDataDir(), TURN_WASTE_LEDGER_FILE))
    this.now = options.now ?? Date.now
    this.flushIntervalMs = options.flushIntervalMs ?? flushIntervalMs
    this.load()
  }

  private retentionCutoff() {
    return toLocalDayKey(this.now() - retentionDays * 86_400_000)
  }

  private load() {
    try {
      if (!fs.existsSync(this.storePath)) {
        return
      }
      const parsed = JSON.parse(fs.readFileSync(this.storePath, 'utf8')) as { buckets?: unknown }
      const cutoff = this.retentionCutoff()
      for (const raw of Array.isArray(parsed?.buckets) ? parsed.buckets : []) {
        const bucket = normalizeBucket(raw)
        if (bucket && bucket.day >= cutoff) {
          this.buckets.set(bucketKey(bucket.day, bucket.relayKey), bucket)
        }
      }
    } catch {
      // 账本坏了就从空开始：统计不能拦住应用启动。
    }
  }

  record(request: TurnWasteRecordRequest) {
    if (!wasteFields.some((field) => request.waste[field] > 0)) {
      return
    }

    const day = toLocalDayKey(request.at)
    const key = bucketKey(day, request.relayKey)
    const bucket =
      this.buckets.get(key) ??
      ({
        day,
        provider: request.provider,
        relayKey: request.relayKey,
        relayLabel: '',
        turns: 0,
        disconnects: 0,
        turnResends: 0,
        sessionRestarts: 0,
        cacheRewriteCount: 0,
        cacheRewriteTokens: 0,
      } satisfies TurnWasteBucket)

    bucket.turns += 1
    for (const field of wasteFields) {
      bucket[field] += request.waste[field]
    }
    // 改过名就跟着新名字；没带名字（CLI 自带配置）时保留原来的。
    if (request.relayLabel) {
      bucket.relayLabel = request.relayLabel
    }
    this.buckets.set(key, bucket)

    const cutoff = this.retentionCutoff()
    for (const [candidateKey, candidate] of this.buckets) {
      if (candidate.day < cutoff) {
        this.buckets.delete(candidateKey)
      }
    }

    this.markDirty()
  }

  /** 按日期升序；`sinceDay` 含当天。返回副本。 */
  getBuckets(sinceDay?: string): TurnWasteBucket[] {
    return [...this.buckets.values()]
      .filter((bucket) => !sinceDay || bucket.day >= sinceDay)
      .sort((left, right) => (left.day === right.day ? left.relayKey.localeCompare(right.relayKey) : left.day < right.day ? -1 : 1))
      .map((bucket) => ({ ...bucket }))
  }

  private serialize() {
    return `${JSON.stringify({ buckets: this.getBuckets() })}\n`
  }

  private markDirty() {
    this.dirty = true
    if (this.flushTimer) {
      return
    }
    this.flushTimer = setTimeout(() => {
      this.flushTimer = null
      void this.flush()
    }, this.flushIntervalMs)
    this.flushTimer.unref?.()
  }

  async flush(): Promise<void> {
    if (this.flushTimer) {
      clearTimeout(this.flushTimer)
      this.flushTimer = null
    }
    if (!this.dirty) {
      return this.writeChain
    }

    this.dirty = false
    const payload = this.serialize()
    const seq = ++this.writeSeq
    this.writeChain = this.writeChain.then(async () => {
      if (seq < this.lastWrittenSeq) {
        return
      }
      try {
        await fsp.mkdir(path.dirname(this.storePath), { recursive: true })
        await fsp.writeFile(this.storePath, payload, 'utf8')
      } catch {
        // 尽力而为：统计写不进去不能影响回合收尾。
      }
      this.lastWrittenSeq = Math.max(this.lastWrittenSeq, seq)
    })
    return this.writeChain
  }

  flushSync() {
    if (this.flushTimer) {
      clearTimeout(this.flushTimer)
      this.flushTimer = null
    }
    if (!this.dirty) {
      return
    }
    this.dirty = false
    this.lastWrittenSeq = ++this.writeSeq
    try {
      fs.mkdirSync(path.dirname(this.storePath), { recursive: true })
      fs.writeFileSync(this.storePath, this.serialize(), 'utf8')
    } catch {
      // 同上。
    }
  }
}

// 懒加载并跟随数据目录（pitfall #77：import 时就定路径会读错 Electron 后设的数据目录）。
let sharedLedger: TurnWasteLedger | null = null
let sharedLedgerPath: string | null = null
let exitFlushRegistered = false

const getSharedLedger = () => {
  const storePath = path.resolve(path.join(getAppDataDir(), TURN_WASTE_LEDGER_FILE))
  if (!sharedLedger || sharedLedgerPath !== storePath) {
    sharedLedger?.flushSync()
    sharedLedger = new TurnWasteLedger({ storePath })
    sharedLedgerPath = storePath
  }
  if (!exitFlushRegistered) {
    exitFlushRegistered = true
    process.on('exit', () => {
      sharedLedger?.flushSync()
    })
  }
  return sharedLedger
}

export const turnWasteLedger = {
  /** 渲染端发来的原始请求；坏请求抛错。 */
  record(request: unknown) {
    getSharedLedger().record(parseTurnWasteRecordRequest(request))
  },
  getBuckets(sinceDay?: unknown) {
    return getSharedLedger().getBuckets(typeof sinceDay === 'string' && dayKeyPattern.test(sinceDay) ? sinceDay : undefined)
  },
  flush() {
    return sharedLedger?.flush() ?? Promise.resolve()
  },
}

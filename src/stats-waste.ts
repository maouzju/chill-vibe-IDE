import { resolveRelayLabel } from '../shared/relay-health'
import type { AppLanguage } from '../shared/schema'
import type { TurnWasteBucket } from './api'

// 统计卡「额外消耗」的纯逻辑（docs/specs/relay-health-and-waste B1）：把账本的「天 × 中转站」桶
// 汇总成合计、按中转站排名、按天倒序三份。

export type WasteCounts = {
  turns: number
  disconnects: number
  turnResends: number
  sessionRestarts: number
  cacheRewriteCount: number
  cacheRewriteTokens: number
}

export type WasteRow = WasteCounts & {
  relayKey: string
  provider: TurnWasteBucket['provider']
  /** 空串 = 跑在 CLI 自带配置上，显示层套文案。 */
  label: string
}

export type WasteSummary = {
  total: WasteCounts
  /** 按「坑度」降序：事件总数（重试 + 重发 + 重开 + 缓存重写次数），相同再比缓存重写 token。 */
  byRelay: WasteRow[]
  /** 日期倒序，只列有消耗的天；每天内同样按坑度降序。 */
  byDay: Array<{ day: string; rows: WasteRow[] }>
}

export const statsWasteRangeDays = [7, 30] as const
export type StatsWasteRangeDays = (typeof statsWasteRangeDays)[number]

const emptyCounts = (): WasteCounts => ({
  turns: 0,
  disconnects: 0,
  turnResends: 0,
  sessionRestarts: 0,
  cacheRewriteCount: 0,
  cacheRewriteTokens: 0,
})

const countFields = [
  'turns',
  'disconnects',
  'turnResends',
  'sessionRestarts',
  'cacheRewriteCount',
  'cacheRewriteTokens',
] as const satisfies readonly (keyof WasteCounts)[]

const addInto = (target: WasteCounts, source: WasteCounts) => {
  for (const field of countFields) {
    target[field] += Number.isFinite(source[field]) ? source[field] : 0
  }
}

const pad2 = (value: number) => (value < 10 ? `0${value}` : String(value))

export const toWasteDayKey = (date: Date) =>
  `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`

export const wasteRangeStartDay = (now: Date, days: number) =>
  toWasteDayKey(new Date(now.getFullYear(), now.getMonth(), now.getDate() - (Math.max(1, days) - 1)))

const wasteScore = (row: WasteCounts) => row.disconnects + row.turnResends + row.sessionRestarts + row.cacheRewriteCount

const byWasteDesc = (left: WasteRow, right: WasteRow) =>
  wasteScore(right) - wasteScore(left) ||
  right.cacheRewriteTokens - left.cacheRewriteTokens ||
  left.relayKey.localeCompare(right.relayKey)

const toRow = (bucket: TurnWasteBucket): WasteRow => ({
  ...emptyCounts(),
  relayKey: bucket.relayKey,
  provider: bucket.provider,
  label: resolveRelayLabel(undefined, bucket.provider, bucket.relayKey, bucket.relayLabel),
})

export const summarizeWasteBuckets = (
  buckets: readonly TurnWasteBucket[],
  { now, days }: { now: Date; days: number },
): WasteSummary => {
  const startDay = wasteRangeStartDay(now, days)
  const total = emptyCounts()
  const relays = new Map<string, WasteRow>()
  const daysMap = new Map<string, Map<string, WasteRow>>()

  for (const bucket of buckets) {
    if (bucket.day < startDay) {
      continue
    }

    addInto(total, bucket)

    const relayRow = relays.get(bucket.relayKey) ?? toRow(bucket)
    addInto(relayRow, bucket)
    // 账本按天存名字，越新的天越接近现在的名字。
    relayRow.label = toRow(bucket).label || relayRow.label
    relays.set(bucket.relayKey, relayRow)

    const dayRows = daysMap.get(bucket.day) ?? new Map<string, WasteRow>()
    const dayRow = dayRows.get(bucket.relayKey) ?? toRow(bucket)
    addInto(dayRow, bucket)
    dayRows.set(bucket.relayKey, dayRow)
    daysMap.set(bucket.day, dayRows)
  }

  return {
    total,
    byRelay: [...relays.values()].sort(byWasteDesc),
    byDay: [...daysMap.entries()]
      .sort(([left], [right]) => (left < right ? 1 : left > right ? -1 : 0))
      .map(([day, rows]) => ({ day, rows: [...rows.values()].sort(byWasteDesc) })),
  }
}

// ---------------------------------------------------------------------------
// 文案（只这一块用，不进 shared/i18n.ts）
// ---------------------------------------------------------------------------

const plural = (count: number, one: string, many: string) => (count === 1 ? one : many)

export const getStatsWasteText = (language: AppLanguage) =>
  language === 'en'
    ? {
        title: 'Extra spend',
        rangeLabel: 'Extra spend range',
        range: (days: number) => `${days}d`,
        empty: (days: number) => `No extra spend in the last ${days} days`,
        unavailable: 'Extra spend is only recorded in the desktop app',
        columnDay: 'Day',
        columnRelay: 'Relay',
        columnRetries: 'Retries',
        columnResends: 'Resends',
        columnRestarts: 'Restarts',
        columnCache: 'Cache rewrite',
        totalRow: 'Total',
        today: 'Today',
        yesterday: 'Yesterday',
        cliDefault: 'CLI built-in config',
        cacheTitle: (count: number, tokens: string) => `Cache rewritten ${count} time${count === 1 ? '' : 's'}, about ${tokens} tokens`,
        summary: (total: WasteCounts, tokens: string) =>
          [
            total.disconnects > 0 ? `${total.disconnects} 503/disconnect ${plural(total.disconnects, 'retry', 'retries')}` : '',
            total.turnResends > 0 ? `${total.turnResends} full-turn ${plural(total.turnResends, 'resend', 'resends')}` : '',
            total.sessionRestarts > 0 ? `${total.sessionRestarts} session ${plural(total.sessionRestarts, 'restart', 'restarts')}` : '',
            total.cacheRewriteCount > 0 ? `cache rewritten ${total.cacheRewriteCount}× (~${tokens} tokens)` : '',
          ]
            .filter(Boolean)
            .join(' · '),
      }
    : {
        title: '额外消耗',
        rangeLabel: '额外消耗的时间范围',
        range: (days: number) => `近 ${days} 天`,
        empty: (days: number) => `近 ${days} 天没有额外消耗`,
        unavailable: '额外消耗只在桌面版里记录',
        columnDay: '日期',
        columnRelay: '中转站',
        columnRetries: '503/断线重试',
        columnResends: '整轮重发',
        columnRestarts: '会话重开',
        columnCache: '缓存重写',
        totalRow: '合计',
        today: '今天',
        yesterday: '昨天',
        cliDefault: 'CLI 自带配置',
        cacheTitle: (count: number, tokens: string) => `缓存整段重写 ${count} 次，约 ${tokens} tokens`,
        summary: (total: WasteCounts, tokens: string) =>
          [
            total.disconnects > 0 ? `503/断线重试 ${total.disconnects} 次` : '',
            total.turnResends > 0 ? `整轮重发 ${total.turnResends} 次` : '',
            total.sessionRestarts > 0 ? `会话清空重开 ${total.sessionRestarts} 次` : '',
            total.cacheRewriteCount > 0 ? `缓存整段重写 ${total.cacheRewriteCount} 次（约 ${tokens} tokens）` : '',
          ]
            .filter(Boolean)
            .join(' · '),
      }

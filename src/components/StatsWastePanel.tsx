import { useEffect, useState } from 'react'

import type { AppLanguage } from '../../shared/schema'
import { fetchTurnWasteLedger, type TurnWasteBucket } from '../api'
import {
  getStatsWasteText,
  statsWasteRangeDays,
  summarizeWasteBuckets,
  toWasteDayKey,
  wasteRangeStartDay,
  type StatsWasteRangeDays,
  type WasteRow,
} from '../stats-waste'
import { formatWasteTokens } from './turn-waste'

// 统计卡「额外消耗」（docs/specs/relay-health-and-waste B1）：账本在服务端，这里 30 秒拉一次，
// 和统计卡本体的节流同一节奏；不进 App 的 props 链（理由见 stats-card-source.ts 文件头）。
const REFRESH_INTERVAL_MS = 30_000

type StatsWastePanelProps = {
  language: AppLanguage
}

export function StatsWastePanel({ language }: StatsWastePanelProps) {
  const [rangeDays, setRangeDays] = useState<StatsWasteRangeDays>(7)
  const [buckets, setBuckets] = useState<TurnWasteBucket[] | null>(null)
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    let cancelled = false
    // 只拉最大范围：切 7 / 30 天不必重新请求。
    const load = () => {
      void fetchTurnWasteLedger(wasteRangeStartDay(new Date(), statsWasteRangeDays[statsWasteRangeDays.length - 1]))
        .then((next) => {
          if (!cancelled) {
            setBuckets(next)
            setFailed(false)
          }
        })
        .catch(() => {
          if (!cancelled) {
            setFailed(true)
          }
        })
    }

    load()
    const handle = window.setInterval(load, REFRESH_INTERVAL_MS)
    return () => {
      cancelled = true
      window.clearInterval(handle)
    }
  }, [])

  return (
    <StatsWasteView
      language={language}
      buckets={buckets}
      failed={failed}
      now={new Date()}
      rangeDays={rangeDays}
      onRangeChange={setRangeDays}
    />
  )
}

type StatsWasteViewProps = {
  language: AppLanguage
  buckets: readonly TurnWasteBucket[] | null
  failed: boolean
  now: Date
  rangeDays: StatsWasteRangeDays
  onRangeChange: (days: StatsWasteRangeDays) => void
}

const providerNames = { claude: 'Claude', codex: 'Codex', gemini: 'Gemini' } as const

/** 纯展示，SSR 可测。 */
export function StatsWasteView({ language, buckets, failed, now, rangeDays, onRangeChange }: StatsWasteViewProps) {
  const text = getStatsWasteText(language)
  // 桶是「天 × 中转站」，30 天也就几十个，直接算，不值得记忆化。
  const summary = buckets ? summarizeWasteBuckets(buckets, { now, days: rangeDays }) : null
  const todayKey = toWasteDayKey(now)
  const yesterdayKey = toWasteDayKey(new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1))

  const dayLabel = (day: string) =>
    day === todayKey ? text.today : day === yesterdayKey ? text.yesterday : day.slice(5)

  const cell = (value: number) =>
    value > 0 ? <b>{value}</b> : <span className="stats-waste-zero">–</span>

  const cacheCell = (row: WasteRow) =>
    row.cacheRewriteCount > 0 ? (
      <span title={text.cacheTitle(row.cacheRewriteCount, formatWasteTokens(row.cacheRewriteTokens, language))}>
        <b>{formatWasteTokens(row.cacheRewriteTokens, language)}</b>
        <span className="stats-waste-times">×{row.cacheRewriteCount}</span>
      </span>
    ) : (
      <span className="stats-waste-zero">–</span>
    )

  const relayCell = (row: WasteRow) => (
    <>
      <span className="stats-waste-relay-name">{row.label || text.cliDefault}</span>
      <span className="stats-waste-provider">{providerNames[row.provider]}</span>
    </>
  )

  const renderRow = (key: string, first: string, row: WasteRow, className?: string) => (
    <tr key={key} className={className}>
      <td className="stats-waste-day">{first}</td>
      <td className="stats-waste-relay">{relayCell(row)}</td>
      <td>{cell(row.disconnects)}</td>
      <td>{cell(row.turnResends)}</td>
      <td>{cell(row.sessionRestarts)}</td>
      <td>{cacheCell(row)}</td>
    </tr>
  )

  const hasRows = Boolean(summary && summary.byRelay.length > 0)

  return (
    <div className="stats-tokens stats-waste" data-stats-waste>
      <div className="stats-tokens-header">
        <span className="stats-section-label">{text.title}</span>
        <div className="stats-range-picker" role="group" aria-label={text.rangeLabel} data-picker="waste-range">
          {statsWasteRangeDays.map((days) => (
            <button
              key={days}
              type="button"
              className={`stats-range-button${days === rangeDays ? ' is-active' : ''}`}
              aria-pressed={days === rangeDays}
              onClick={() => onRangeChange(days)}
            >
              {text.range(days)}
            </button>
          ))}
        </div>
      </div>

      {!summary ? (
        <span className="stats-tokens-empty">{failed ? text.unavailable : '…'}</span>
      ) : !hasRows ? (
        <span className="stats-tokens-empty">{text.empty(rangeDays)}</span>
      ) : (
        <>
          <span className="stats-waste-summary">
            {text.summary(summary.total, formatWasteTokens(summary.total.cacheRewriteTokens, language))}
          </span>
          <div className="stats-waste-table-scroll">
            <table className="stats-waste-table">
              <thead>
                <tr>
                  <th>{text.columnDay}</th>
                  <th>{text.columnRelay}</th>
                  <th>{text.columnRetries}</th>
                  <th>{text.columnResends}</th>
                  <th>{text.columnRestarts}</th>
                  <th>{text.columnCache}</th>
                </tr>
              </thead>
              <tbody>
                {summary.byRelay.map((row, index) =>
                  renderRow(
                    `total-${row.relayKey}`,
                    index === 0 ? text.totalRow : '',
                    row,
                    `is-total${index === summary.byRelay.length - 1 ? ' is-group-end' : ''}`,
                  ),
                )}
                {summary.byDay.flatMap(({ day, rows }) =>
                  rows.map((row, index) =>
                    renderRow(
                      `${day}-${row.relayKey}`,
                      index === 0 ? dayLabel(day) : '',
                      row,
                      index === rows.length - 1 ? 'is-group-end' : undefined,
                    ),
                  ),
                )}
              </tbody>
            </table>
          </div>
        </>
      )}
    </div>
  )
}

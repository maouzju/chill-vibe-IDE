import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import type { TurnWasteBucket } from '../src/api.ts'
import { summarizeWasteBuckets } from '../src/stats-waste.ts'

const bucket = (patch: Partial<TurnWasteBucket>): TurnWasteBucket => ({
  day: '2026-12-03',
  provider: 'claude',
  relayKey: 'claude|https://duck',
  relayLabel: 'duck',
  turns: 1,
  disconnects: 0,
  turnResends: 0,
  sessionRestarts: 0,
  cacheRewriteCount: 0,
  cacheRewriteTokens: 0,
  ...patch,
})

// docs/specs/relay-health-and-waste B1：按天、按中转站看「哪家哪天最坑」。
describe('stats waste summary', () => {
  const now = new Date(2026, 11, 3, 15, 0, 0, 0)

  it('totals the range, ranks relays by how much they wasted, and lists days newest first', () => {
    const summary = summarizeWasteBuckets(
      [
        bucket({ day: '2026-12-03', disconnects: 3 }),
        bucket({ day: '2026-12-03', relayKey: 'claude|https://relay-b', relayLabel: 'RELAY-B', disconnects: 20, cacheRewriteCount: 2, cacheRewriteTokens: 60_000 }),
        bucket({ day: '2026-12-01', turnResends: 1, sessionRestarts: 1 }),
        // 超出近 7 天的不算。
        bucket({ day: '2026-11-20', disconnects: 99 }),
      ],
      { now, days: 7 },
    )

    assert.deepEqual(summary.total, {
      turns: 3,
      disconnects: 23,
      turnResends: 1,
      sessionRestarts: 1,
      cacheRewriteCount: 2,
      cacheRewriteTokens: 60_000,
    })
    assert.deepEqual(summary.byRelay.map((row) => row.label), ['RELAY-B', 'duck'])
    assert.equal(summary.byRelay[1]?.disconnects, 3)
    assert.equal(summary.byRelay[1]?.turnResends, 1)
    assert.deepEqual(summary.byDay.map((day) => day.day), ['2026-12-03', '2026-12-01'])
    assert.deepEqual(summary.byDay[0]?.rows.map((row) => row.label), ['RELAY-B', 'duck'])
  })

  it('names a relay that ran on the CLI built-in config instead of leaving it blank', () => {
    const summary = summarizeWasteBuckets(
      [bucket({ relayKey: 'codex|cli-default', relayLabel: '', provider: 'codex', disconnects: 1 })],
      { now, days: 7 },
    )
    assert.equal(summary.byRelay[0]?.label, '')
    assert.equal(summary.byRelay[0]?.provider, 'codex')
  })

  it('is empty when nothing was wasted in range', () => {
    const summary = summarizeWasteBuckets([], { now, days: 30 })
    assert.equal(summary.byRelay.length, 0)
    assert.equal(summary.byDay.length, 0)
    assert.equal(summary.total.turns, 0)
  })
})

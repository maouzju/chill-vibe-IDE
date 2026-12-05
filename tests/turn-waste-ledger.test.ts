import assert from 'node:assert/strict'
import { afterEach, beforeEach, describe, it } from 'node:test'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { TurnWasteLedger, parseTurnWasteRecordRequest } from '../server/turn-waste-ledger.ts'

// docs/specs/relay-health-and-waste B1：按「本地日期 × 中转站」累加回合收尾记下的额外消耗。
describe('turn waste ledger', () => {
  let tmpDir: string

  beforeEach(async () => {
    tmpDir = await mkdtemp(path.join(os.tmpdir(), 'chill-vibe-turn-waste-'))
  })

  afterEach(async () => {
    await rm(tmpDir, { recursive: true, force: true }).catch(() => undefined)
  })

  const at = (day: number, hour = 12) => new Date(2026, 11, day, hour, 0, 0, 0).getTime()
  const waste = (patch: Record<string, number>) => ({
    disconnects: 0,
    turnResends: 0,
    sessionRestarts: 0,
    cacheRewriteCount: 0,
    cacheRewriteTokens: 0,
    ...patch,
  })

  it('adds turns into one bucket per local day and relay, and keeps the latest label', async () => {
    const storePath = path.join(tmpDir, 'turn-waste-ledger.json')
    const ledger = new TurnWasteLedger({ storePath, now: () => at(3), flushIntervalMs: 60_000 })

    ledger.record({ at: at(3, 9), provider: 'claude', relayKey: 'claude|https://duck', relayLabel: 'duck', waste: waste({ disconnects: 3 }) })
    ledger.record({ at: at(3, 23), provider: 'claude', relayKey: 'claude|https://duck', relayLabel: 'duck2', waste: waste({ disconnects: 2, cacheRewriteCount: 1, cacheRewriteTokens: 30_000 }) })
    ledger.record({ at: at(3, 10), provider: 'claude', relayKey: 'claude|https://relay-b', relayLabel: 'RELAY-B', waste: waste({ turnResends: 1 }) })
    ledger.record({ at: at(2, 10), provider: 'claude', relayKey: 'claude|https://duck', relayLabel: 'duck', waste: waste({ sessionRestarts: 1 }) })

    const buckets = ledger.getBuckets()
    assert.equal(buckets.length, 3)
    const duckToday = buckets.find((bucket) => bucket.day === '2026-12-03' && bucket.relayKey === 'claude|https://duck')
    assert.deepEqual(duckToday, {
      day: '2026-12-03',
      provider: 'claude',
      relayKey: 'claude|https://duck',
      relayLabel: 'duck2',
      turns: 2,
      disconnects: 5,
      turnResends: 0,
      sessionRestarts: 0,
      cacheRewriteCount: 1,
      cacheRewriteTokens: 30_000,
    })

    await ledger.flush()
    const reloaded = new TurnWasteLedger({ storePath, now: () => at(3) })
    assert.deepEqual(reloaded.getBuckets(), buckets)
  })

  it('filters by day and drops buckets past the retention window', async () => {
    const storePath = path.join(tmpDir, 'turn-waste-ledger.json')
    const old = new Date(2025, 0, 1, 12).getTime()
    await writeFile(
      storePath,
      JSON.stringify({
        buckets: [
          { day: '2025-01-01', provider: 'codex', relayKey: 'codex|x', relayLabel: 'x', turns: 1, disconnects: 1 },
          { day: '2026-12-01', provider: 'codex', relayKey: 'codex|x', relayLabel: 'x', turns: 1, disconnects: 4 },
          { day: 'bogus', provider: 'codex', relayKey: 'codex|x', turns: 1, disconnects: 4 },
          { day: '2026-12-02', provider: 'nope', relayKey: 'nope|x', turns: 1, disconnects: 4 },
        ],
      }),
    )
    void old

    const ledger = new TurnWasteLedger({ storePath, now: () => at(3) })
    assert.deepEqual(ledger.getBuckets().map((bucket) => bucket.day), ['2026-12-01'])
    assert.deepEqual(ledger.getBuckets('2026-12-02'), [])
  })

  it('ignores turns without any waste and rejects malformed requests from the renderer', async () => {
    const storePath = path.join(tmpDir, 'turn-waste-ledger.json')
    const ledger = new TurnWasteLedger({ storePath, now: () => at(3), flushIntervalMs: 60_000 })
    ledger.record({ at: at(3), provider: 'codex', relayKey: 'codex|x', relayLabel: 'x', waste: waste({}) })
    assert.deepEqual(ledger.getBuckets(), [])

    assert.throws(() => parseTurnWasteRecordRequest(null))
    assert.throws(() => parseTurnWasteRecordRequest({ at: at(3), provider: 'nope', relayKey: 'x', relayLabel: '', waste: waste({ disconnects: 1 }) }))
    assert.throws(() => parseTurnWasteRecordRequest({ at: at(3), provider: 'claude', relayKey: '', relayLabel: '', waste: waste({ disconnects: 1 }) }))

    // IPC 传进来的字符串长度无界、数字可能是负数或 NaN：截断、夹到 0。
    const parsed = parseTurnWasteRecordRequest({
      at: at(3),
      provider: 'gemini',
      relayKey: `gemini|${'x'.repeat(5_000)}`,
      relayLabel: 'y'.repeat(5_000),
      waste: { disconnects: -4, turnResends: Number.NaN, sessionRestarts: 2.6, cacheRewriteCount: 1, cacheRewriteTokens: 1e12 },
    })
    assert.ok(parsed.relayKey.length <= 256)
    assert.ok(parsed.relayLabel.length <= 120)
    assert.deepEqual(parsed.waste, {
      disconnects: 0,
      turnResends: 0,
      sessionRestarts: 3,
      cacheRewriteCount: 1,
      cacheRewriteTokens: 1e12,
    })

    ledger.record(parsed)
    await ledger.flush()
    const raw = await readFile(storePath, 'utf8')
    assert.ok(raw.length < 1_000)
  })
})

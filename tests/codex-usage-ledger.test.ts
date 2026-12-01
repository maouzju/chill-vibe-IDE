import assert from 'node:assert/strict'
import { afterEach, beforeEach, describe, it } from 'node:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { codexLedgerCacheFileName, createCodexUsageLedger } from '../server/codex-usage-ledger.ts'

const ts = (day: string, hour = 12, minute = 0, second = 0) => {
  const [year, month, date] = day.split('-').map(Number)
  return new Date(year, month - 1, date, hour, minute, second, 0).toISOString()
}

type Counts = { input: number; cached?: number; output: number; reasoning?: number }

const usageOf = (counts: Counts) => ({
  input_tokens: counts.input,
  cached_input_tokens: counts.cached ?? 0,
  cache_write_input_tokens: 0,
  output_tokens: counts.output,
  reasoning_output_tokens: counts.reasoning ?? 0,
  total_tokens: counts.input + counts.output,
})

const metaLine = (id: string, cwd: string, timestamp = ts('2026-11-20')) =>
  JSON.stringify({ timestamp, type: 'session_meta', payload: { id, session_id: id, cwd, base_instructions: { text: 'x'.repeat(50) } } })

const turnLine = (model: string, cwd: string, timestamp = ts('2026-11-20')) =>
  JSON.stringify({ timestamp, type: 'turn_context', payload: { turn_id: 't', model, cwd } })

const tokenLine = (timestamp: string, total: Counts, last: Counts) =>
  JSON.stringify({
    timestamp,
    type: 'event_msg',
    payload: {
      type: 'token_count',
      info: { total_token_usage: usageOf(total), last_token_usage: usageOf(last), model_context_window: 258400 },
    },
  })

const emptyTokenLine = (timestamp: string) =>
  JSON.stringify({ timestamp, type: 'event_msg', payload: { type: 'token_count', info: null, rate_limits: {} } })

describe('codex usage ledger', () => {
  let root: string
  let sessionsDir: string
  let dataDir: string

  const makeLedger = () =>
    createCodexUsageLedger({
      dataDir,
      sessionsDirs: () => [sessionsDir],
      now: () => new Date(2026, 10, 30, 12, 0, 0),
    })

  const writeRollout = (name: string, lines: string[], trailingNewline = true) => {
    const file = path.join(sessionsDir, '2026', '11', '20', name)
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, lines.join('\n') + (trailingNewline ? '\n' : ''))
    return file
  }

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-ledger-'))
    sessionsDir = path.join(root, 'sessions')
    dataDir = path.join(root, 'data')
    fs.mkdirSync(sessionsDir, { recursive: true })
  })

  afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true })
  })

  it('sums last_token_usage per day / session / model / cwd', async () => {
    writeRollout('rollout-a.jsonl', [
      metaLine('s-a', 'D:\\Git\\demo-alpha'),
      turnLine('gpt-6.2-astra', 'D:\\Git\\demo-alpha'),
      tokenLine(ts('2026-11-20', 10), { input: 1000, cached: 800, output: 100, reasoning: 30 }, { input: 1000, cached: 800, output: 100, reasoning: 30 }),
      tokenLine(ts('2026-11-20', 11), { input: 3000, cached: 2000, output: 300, reasoning: 90 }, { input: 2000, cached: 1200, output: 200, reasoning: 60 }),
    ])
    const ledger = makeLedger()
    await ledger.scan()

    const rows = ledger.rows()
    assert.equal(rows.length, 1)
    assert.equal(rows[0]!.sessionId, 's-a')
    assert.equal(rows[0]!.model, 'gpt-6.2-astra')
    assert.equal(rows[0]!.cwd, 'D:\\Git\\demo-alpha')
    assert.equal(rows[0]!.tokens, 3300)
    assert.equal(rows[0]!.outputTokens, 300)
    assert.equal(rows[0]!.replies, 2)
  })

  it('ignores the duplicated token_count Codex re-emits and empty info events', async () => {
    writeRollout('rollout-dup.jsonl', [
      metaLine('s-dup', 'D:\\Git\\demo-alpha'),
      turnLine('gpt-6-astra', 'D:\\Git\\demo-alpha'),
      tokenLine(ts('2026-11-20', 10, 0, 0), { input: 500, output: 50 }, { input: 500, output: 50 }),
      // 同一个累计值又发了一遍（真实 rollout 里 ordinal 18/19 就是这样）
      tokenLine(ts('2026-11-20', 10, 0, 30), { input: 500, output: 50 }, { input: 500, output: 50 }),
      emptyTokenLine(ts('2026-11-20', 10, 1)),
    ])
    const ledger = makeLedger()
    await ledger.scan()

    assert.equal(ledger.rows().reduce((sum, row) => sum + row.tokens, 0), 550)
  })

  it('does not double count history that a forked rollout copied', async () => {
    const shared = [
      tokenLine(ts('2026-11-20', 10), { input: 500, output: 50 }, { input: 500, output: 50 }),
      tokenLine(ts('2026-11-20', 11), { input: 1500, output: 150 }, { input: 1000, output: 100 }),
    ]
    writeRollout('rollout-parent.jsonl', [metaLine('s-parent', 'D:\\Git\\demo-alpha'), turnLine('gpt-6-astra', 'D:\\Git\\demo-alpha'), ...shared])
    writeRollout('rollout-fork.jsonl', [
      metaLine('s-fork', 'D:\\Git\\demo-alpha'),
      turnLine('gpt-6-astra', 'D:\\Git\\demo-alpha'),
      ...shared,
      tokenLine(ts('2026-11-20', 12), { input: 2500, output: 250 }, { input: 1000, output: 100 }),
    ])
    const ledger = makeLedger()
    await ledger.scan()

    // 父 550 + 600 = 1650；分叉只多出最后一条 1100
    assert.equal(ledger.rows().reduce((sum, row) => sum + row.tokens, 0), 1650 + 1100)
  })

  it('skips a multi-megabyte tool-output line and still counts the events after it', async () => {
    const bigOutput = JSON.stringify({ timestamp: ts('2026-11-20', 10, 30), type: 'response_item', payload: { type: 'custom_tool_call_output', output: 'y'.repeat(5 * 1024 * 1024) } })
    writeRollout('rollout-big.jsonl', [
      metaLine('s-big', 'D:\\Git\\demo-alpha'),
      turnLine('gpt-6-astra', 'D:\\Git\\demo-alpha'),
      tokenLine(ts('2026-11-20', 10), { input: 500, output: 50 }, { input: 500, output: 50 }),
      bigOutput,
      tokenLine(ts('2026-11-20', 11), { input: 1500, output: 150 }, { input: 1000, output: 100 }),
    ])
    const ledger = makeLedger()
    await ledger.scan()
    assert.equal(ledger.rows().reduce((sum, row) => sum + row.tokens, 0), 1650)
  })

  it('reads incrementally: leaves a half-written line and picks it up next scan', async () => {
    const first = [
      metaLine('s-inc', 'D:\\Git\\demo-alpha'),
      turnLine('gpt-6-astra', 'D:\\Git\\demo-alpha'),
      tokenLine(ts('2026-11-20', 10), { input: 500, output: 50 }, { input: 500, output: 50 }),
    ]
    const second = tokenLine(ts('2026-11-20', 11), { input: 1500, output: 150 }, { input: 1000, output: 100 })
    const file = writeRollout('rollout-inc.jsonl', first)
    const ledger = makeLedger()
    await ledger.scan()
    assert.equal(ledger.rows().reduce((sum, row) => sum + row.tokens, 0), 550)

    // 先写半行：不能被吃掉
    fs.appendFileSync(file, second.slice(0, 40))
    await ledger.scan()
    assert.equal(ledger.rows().reduce((sum, row) => sum + row.tokens, 0), 550)

    fs.appendFileSync(file, second.slice(40) + '\n')
    await ledger.scan()
    assert.equal(ledger.rows().reduce((sum, row) => sum + row.tokens, 0), 550 + 1100)
  })

  it('does not recount when a file is rewritten shorter', async () => {
    const lines = [
      metaLine('s-rw', 'D:\\Git\\demo-alpha'),
      turnLine('gpt-6-astra', 'D:\\Git\\demo-alpha'),
      tokenLine(ts('2026-11-20', 10), { input: 500, output: 50 }, { input: 500, output: 50 }),
      tokenLine(ts('2026-11-20', 11), { input: 1500, output: 150 }, { input: 1000, output: 100 }),
    ]
    const file = writeRollout('rollout-rw.jsonl', lines)
    const ledger = makeLedger()
    await ledger.scan()
    assert.equal(ledger.rows().reduce((sum, row) => sum + row.tokens, 0), 1650)

    // 重写成更短的内容（前缀相同）→ 从头重读，已见键挡掉旧事件
    fs.writeFileSync(file, lines.slice(0, 3).join('\n') + '\n')
    await ledger.scan()
    assert.equal(ledger.rows().reduce((sum, row) => sum + row.tokens, 0), 1650)
  })

  it('persists to the cache file and a fresh ledger does not recount', async () => {
    writeRollout('rollout-p.jsonl', [
      metaLine('s-p', 'D:\\Git\\demo-alpha'),
      turnLine('gpt-6-astra', 'D:\\Git\\demo-alpha'),
      tokenLine(ts('2026-11-20', 10), { input: 500, output: 50 }, { input: 500, output: 50 }),
    ])
    const first = makeLedger()
    await first.scan()
    await first.flush()
    assert.ok(fs.existsSync(path.join(dataDir, codexLedgerCacheFileName)))

    const second = makeLedger()
    await second.scan()
    assert.equal(second.rows().reduce((sum, row) => sum + row.tokens, 0), 550)
    assert.deepEqual(second.knownCwds(), ['D:\\Git\\demo-alpha'])
  })

  it('falls back to session_meta cwd and an empty model when turn_context is missing', async () => {
    writeRollout('rollout-n.jsonl', [
      metaLine('s-n', 'D:\\Git\\demo-alpha'),
      tokenLine(ts('2026-11-20', 10), { input: 500, output: 50 }, { input: 500, output: 50 }),
    ])
    const ledger = makeLedger()
    await ledger.scan()
    const row = ledger.rows()[0]!
    assert.equal(row.cwd, 'D:\\Git\\demo-alpha')
    assert.equal(row.model, '')
  })
})

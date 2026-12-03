import assert from 'node:assert/strict'
import { afterEach, beforeEach, describe, it } from 'node:test'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import {
  createGeminiUsageLedger,
  geminiLedgerCacheFileName,
  geminiProjectHash,
  scanGeminiSessionText,
} from '../server/gemini-usage-ledger.ts'

const ts = (day: string, hour = 12, minute = 0) => {
  const [year, month, date] = day.split('-').map(Number)
  return new Date(year, month - 1, date, hour, minute, 0, 0).toISOString()
}

type Tokens = { input: number; output: number; cached?: number; thoughts?: number; tool?: number; total?: number }

const geminiMessage = (timestamp: string, tokens: Tokens | null, model = 'gemini-4-neon') => ({
  id: `m-${timestamp}`,
  timestamp,
  type: 'gemini',
  content: 'ok',
  // toolCalls / thoughts 里也有 timestamp / type / tokens 同名字段，但缩进更深，不能被误认成消息自己的
  toolCalls: [
    {
      id: 'call-1',
      name: 'read_file',
      args: { type: 'gemini', tokens: { input: 999999 } },
      status: 'success',
      timestamp: '2020-01-01T00:00:00.000Z',
      result: [{ functionResponse: { response: { output: '      "type": "user"' } } }],
    },
  ],
  thoughts: [{ subject: 's', description: 'd', timestamp: '2020-01-01T00:00:00.000Z' }],
  model,
  ...(tokens
    ? {
        tokens: {
          input: tokens.input,
          output: tokens.output,
          cached: tokens.cached ?? 0,
          thoughts: tokens.thoughts ?? 0,
          tool: tokens.tool ?? 0,
          total: tokens.total ?? tokens.input + tokens.output + (tokens.thoughts ?? 0) + (tokens.tool ?? 0),
        },
      }
    : {}),
})

const userMessage = (timestamp: string) => ({
  id: `u-${timestamp}`,
  timestamp,
  type: 'user',
  // 内容里故意写出看起来像字段行的文本；JSON 转义后它在文件里是同一行，不会破坏缩进判断
  content: 'line1\n      "type": "gemini",\n      "tokens": {',
})

const sessionJson = (sessionId: string, projectHash: string, messages: unknown[]) =>
  JSON.stringify(
    { sessionId, projectHash, startTime: ts('2026-11-20'), lastUpdated: ts('2026-11-20'), messages },
    null,
    2,
  )

describe('gemini usage ledger', () => {
  let root: string
  let tmpDir: string
  let dataDir: string

  const makeLedger = () =>
    createGeminiUsageLedger({ dataDir, tmpDirs: () => [tmpDir], now: () => new Date(2026, 10, 30, 12, 0, 0) })

  const writeSession = (projectHash: string, name: string, body: string) => {
    const file = path.join(tmpDir, projectHash, 'chats', name)
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, body)
    return file
  }

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'gemini-ledger-'))
    tmpDir = path.join(root, 'tmp')
    dataDir = path.join(root, 'data')
    fs.mkdirSync(tmpDir, { recursive: true })
  })

  afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true })
  })

  it('streams the pretty-printed file to the same numbers as JSON.parse', () => {
    const messages = [
      userMessage(ts('2026-11-20', 9)),
      geminiMessage(ts('2026-11-20', 10), { input: 1000, output: 100, cached: 400, thoughts: 50, tool: 10 }),
      geminiMessage(ts('2026-11-20', 11), null),
      geminiMessage(ts('2026-11-21', 10), { input: 2000, output: 200 }, 'gemini-4-flash'),
      geminiMessage(ts('2026-11-21', 11), { input: 3000, output: 300, total: 0 }),
    ]
    const text = sessionJson('sess-1', 'h1', messages)

    const streamed = scanGeminiSessionText(text)

    // 参照实现：整份 JSON.parse 再遍历
    const parsed = JSON.parse(text) as {
      messages: Array<{ type: string; model?: string; timestamp: string; tokens?: Record<string, number> }>
    }
    const expected: Record<string, number[]> = {}
    for (const message of parsed.messages) {
      if (message.type !== 'gemini' || !message.tokens || !message.model) continue
      const day = new Date(message.timestamp)
      const key = `${day.getFullYear()}-${String(day.getMonth() + 1).padStart(2, '0')}-${String(day.getDate()).padStart(2, '0')}|${message.model}`
      const t = message.tokens
      const total = t.total || t.input + t.output + t.thoughts + t.tool
      const row = (expected[key] ??= [0, 0, 0])
      row[0] += total
      row[1] += t.output + t.thoughts
      row[2] += 1
    }

    assert.equal(streamed.sessionId, 'sess-1')
    assert.deepEqual(
      Object.fromEntries(Object.entries(streamed.buckets).map(([key, bucket]) => [key, [bucket[0], bucket[1], bucket[2]]])),
      expected,
    )
    // total 缺省（0）时退回 input+output+thoughts+tool
    assert.equal(streamed.buckets[`2026-11-21|gemini-4-neon`]![0], 3300)
  })

  it('aggregates per day and model across files and ignores user / token-less messages', async () => {
    writeSession('hash-a', 'session-2026-11-20T10-00-aaaaaaaa.json', sessionJson('aaaaaaaa-1', 'hash-a', [
      userMessage(ts('2026-11-20', 9)),
      geminiMessage(ts('2026-11-20', 10), { input: 1000, output: 100, thoughts: 50 }),
      geminiMessage(ts('2026-11-20', 11), null),
    ]))
    writeSession('hash-b', 'session-2026-11-20T12-00-bbbbbbbb.json', sessionJson('bbbbbbbb-1', 'hash-b', [
      geminiMessage(ts('2026-11-20', 12), { input: 500, output: 50 }),
    ]))
    const ledger = makeLedger()
    await ledger.scan()

    const rows = ledger.rows(() => null)
    assert.equal(rows.length, 2)
    const a = rows.find((row) => row.sessionId === 'aaaaaaaa-1')!
    assert.equal(a.tokens, 1150)
    assert.equal(a.outputTokens, 150)
    assert.equal(a.model, 'gemini-4-neon')
    assert.equal(a.projectHash, 'hash-a')
    assert.equal(a.replies, 1)
  })

  it('survives a single multi-megabyte line without losing the numbers around it', async () => {
    // 症状（2026-11-30 实测）：真实会话里有单行几十 MB 的内容载荷，整行读进内存会 OOM
    const huge = { ...geminiMessage(ts('2026-11-20', 10), { input: 1000, output: 100 }), content: 'x'.repeat(6 * 1024 * 1024) }
    writeSession('hash-a', 'session-2026-11-20T10-00-aaaaaaaa.json', sessionJson('s-big', 'hash-a', [
      huge,
      geminiMessage(ts('2026-11-20', 11), { input: 2000, output: 200 }),
    ]))
    const ledger = makeLedger()
    await ledger.scan()
    assert.equal(ledger.rows(() => null).reduce((sum, row) => sum + row.tokens, 0), 3300)
  })

  it('replaces a file contribution when it changes instead of adding to it', async () => {
    const file = writeSession('hash-a', 'session-2026-11-20T10-00-aaaaaaaa.json', sessionJson('s-1', 'hash-a', [
      geminiMessage(ts('2026-11-20', 10), { input: 1000, output: 100 }),
    ]))
    const ledger = makeLedger()
    await ledger.scan()
    assert.equal(ledger.rows(() => null).reduce((sum, row) => sum + row.tokens, 0), 1100)

    fs.writeFileSync(file, sessionJson('s-1', 'hash-a', [
      geminiMessage(ts('2026-11-20', 10), { input: 1000, output: 100 }),
      geminiMessage(ts('2026-11-20', 11), { input: 2000, output: 200 }),
    ]))
    await ledger.scan()
    assert.equal(ledger.rows(() => null).reduce((sum, row) => sum + row.tokens, 0), 3300)
  })

  it('drops contributions of files that no longer exist', async () => {
    const file = writeSession('hash-a', 'session-2026-11-20T10-00-aaaaaaaa.json', sessionJson('s-1', 'hash-a', [
      geminiMessage(ts('2026-11-20', 10), { input: 1000, output: 100 }),
    ]))
    const ledger = makeLedger()
    await ledger.scan()
    fs.rmSync(file)
    await ledger.scan()
    assert.equal(ledger.rows(() => null).length, 0)
  })

  it('resolves a project hash back to a cwd through the supplied resolver', async () => {
    const cwd = 'D:\\Git\\demo-alpha'
    const hash = geminiProjectHash(cwd)
    assert.equal(hash, crypto.createHash('sha256').update(cwd).digest('hex'))
    writeSession(hash, 'session-2026-11-20T10-00-aaaaaaaa.json', sessionJson('s-1', hash, [
      geminiMessage(ts('2026-11-20', 10), { input: 1000, output: 100 }),
    ]))
    const ledger = makeLedger()
    await ledger.scan()

    const rows = ledger.rows((value) => (value === hash ? cwd : null))
    assert.equal(rows[0]!.cwd, cwd)
    assert.equal(ledger.rows(() => null)[0]!.cwd, '')
  })

  it('persists to the cache file and a fresh ledger reuses it without rescanning', async () => {
    writeSession('hash-a', 'session-2026-11-20T10-00-aaaaaaaa.json', sessionJson('s-1', 'hash-a', [
      geminiMessage(ts('2026-11-20', 10), { input: 1000, output: 100 }),
    ]))
    const first = makeLedger()
    await first.scan()
    await first.flush()
    assert.ok(fs.existsSync(path.join(dataDir, geminiLedgerCacheFileName)))

    const second = makeLedger()
    await second.scan()
    assert.equal(second.getScanState().total, 0)
    assert.equal(second.rows(() => null).reduce((sum, row) => sum + row.tokens, 0), 1100)
  })

  it('scans gemini-cli 0.72+ .jsonl sessions, deduplicates overwritten message ids, and honours $rewindTo', async () => {
    const lines = [
      JSON.stringify({ sessionId: 'jsonl-sess-1', projectHash: 'h-slug', startTime: ts('2026-12-03', 9) }),
      JSON.stringify(userMessage(ts('2026-12-03', 9))),
      // First write of g1 without tokens, then updated write of same id g1 with tokens
      JSON.stringify({ ...geminiMessage(ts('2026-12-03', 10), null), id: 'g1' }),
      JSON.stringify({ ...geminiMessage(ts('2026-12-03', 10), { input: 1000, output: 100, thoughts: 20 }), id: 'g1' }),
      // g2 gets rewound away
      JSON.stringify({ ...geminiMessage(ts('2026-12-03', 11), { input: 9000, output: 900 }), id: 'g2' }),
      JSON.stringify({ $rewindTo: 'g2' }),
      JSON.stringify({ ...geminiMessage(ts('2026-12-03', 12), { input: 500, output: 50 }), id: 'g3' }),
    ]
    writeSession('my-project-slug', 'session-2026-12-03T09-00-jsonlses.jsonl', `${lines.join('\n')}\n`)
    fs.writeFileSync(path.join(tmpDir, 'my-project-slug', '.project_root'), 'D:\\Git\\demo-slug\n', 'utf8')

    const ledger = makeLedger()
    await ledger.scan()

    const rows = ledger.rows(() => null)
    assert.equal(rows.length, 1)
    assert.equal(rows[0]!.sessionId, 'jsonl-sess-1')
    assert.equal(rows[0]!.tokens, 1120 + 550)
    assert.equal(rows[0]!.outputTokens, 120 + 50)
    assert.equal(rows[0]!.replies, 2)
    assert.equal(rows[0]!.cwd, 'D:\\Git\\demo-slug')
  })
})

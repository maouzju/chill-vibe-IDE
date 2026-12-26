import assert from 'node:assert/strict'
import { afterEach, beforeEach, describe, it } from 'node:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { createAllUsage } from '../server/all-usage.ts'
import { createClaudeUsageLedger } from '../server/claude-usage-ledger.ts'
import { createCodexUsageLedger } from '../server/codex-usage-ledger.ts'
import { createGeminiUsageLedger, geminiProjectHash } from '../server/gemini-usage-ledger.ts'
import { usageProviders, type ClaudeUsageRequest } from '../shared/schema.ts'

const ts = (day: string, hour = 12) => {
  const [year, month, date] = day.split('-').map(Number)
  return new Date(year, month - 1, date, hour, 0, 0, 0).toISOString()
}

const claudeLine = (id: string, cwd: string, day: string, sessionId: string) =>
  JSON.stringify({
    type: 'assistant',
    cwd,
    sessionId,
    requestId: `req-${id}`,
    timestamp: ts(day),
    message: {
      id,
      model: 'claude-opus-5-5',
      role: 'assistant',
      content: [{ type: 'text', text: 'hi' }],
      usage: { input_tokens: 1000, output_tokens: 100, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 },
    },
  })

const codexLines = (sessionId: string, cwd: string, day: string, tokens: number) => [
  JSON.stringify({ timestamp: ts(day, 9), type: 'session_meta', payload: { id: sessionId, cwd } }),
  JSON.stringify({ timestamp: ts(day, 9), type: 'turn_context', payload: { model: 'gpt-6.2-astra', cwd } }),
  JSON.stringify({
    timestamp: ts(day, 10),
    type: 'event_msg',
    payload: {
      type: 'token_count',
      info: {
        total_token_usage: { input_tokens: tokens - 100, output_tokens: 100, total_tokens: tokens },
        last_token_usage: { input_tokens: tokens - 100, output_tokens: 100, total_tokens: tokens },
      },
    },
  }),
]

const geminiSession = (sessionId: string, hash: string, day: string, total: number) =>
  JSON.stringify(
    {
      sessionId,
      projectHash: hash,
      messages: [
        {
          id: 'm1',
          timestamp: ts(day, 11),
          type: 'gemini',
          content: 'ok',
          model: 'gemini-4-neon',
          tokens: { input: total - 40, output: 30, cached: 0, thoughts: 10, tool: 0, total },
        },
      ],
    },
    null,
    2,
  )

describe('all usage (claude + codex + gemini)', () => {
  let root: string
  let claudeDir: string
  let codexDir: string
  let geminiDir: string

  const request = (overrides: Partial<ClaudeUsageRequest> = {}): ClaudeUsageRequest => ({
    from: '2026-11-01',
    to: '2026-11-30',
    providers: [...usageProviders],
    workspaces: [],
    urgeMessages: [],
    refresh: false,
    ...overrides,
  })

  const build = async () => {
    const claude = createClaudeUsageLedger({
      dataDir: path.join(root, 'data-claude'),
      projectsDirs: () => [claudeDir],
      homeDirs: () => [path.join(root, 'home')],
      tmpDir: path.join(root, 'tmpdir'),
    })
    const codex = createCodexUsageLedger({ dataDir: path.join(root, 'data-codex'), sessionsDirs: () => [codexDir] })
    const gemini = createGeminiUsageLedger({ dataDir: path.join(root, 'data-gemini'), tmpDirs: () => [geminiDir] })
    await Promise.all([claude.scan(), codex.scan(), gemini.scan()])
    return createAllUsage({ claude, codex, gemini, piDir: root, homeDirs: () => [path.join(root, 'home')], tmpDir: path.join(root, 'tmpdir') })
  }

  const write = (file: string, body: string) => {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, body)
  }

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'all-usage-'))
    claudeDir = path.join(root, 'claude')
    codexDir = path.join(root, 'codex')
    geminiDir = path.join(root, 'gemini')

    // Claude：demo-alpha 用了 1100 token（opus 有价格）
    write(path.join(claudeDir, 'p', 's1.jsonl'), claudeLine('m1', 'D:\\Git\\demo-alpha', '2026-11-20', 's1') + '\n')
    // Codex：demo-alpha 2000 token，demo-beta 500 token
    write(path.join(codexDir, '2026', '11', '20', 'rollout-a.jsonl'), codexLines('c1', 'D:\\Git\\demo-alpha', '2026-11-20', 2000).join('\n') + '\n')
    write(path.join(codexDir, '2026', '11', '21', 'rollout-b.jsonl'), codexLines('c2', 'D:\\Git\\demo-beta', '2026-11-21', 500).join('\n') + '\n')
    // Gemini：demo-alpha（哈希能由 Codex 见过的 cwd 反算）300 token；另一个哈希反算不出
    write(
      path.join(geminiDir, geminiProjectHash('D:\\Git\\demo-alpha'), 'chats', 'session-2026-11-20T11-00-aaaaaaaa.json'),
      geminiSession('g1', geminiProjectHash('D:\\Git\\demo-alpha'), '2026-11-20', 300),
    )
    write(
      path.join(geminiDir, 'f'.repeat(64), 'chats', 'session-2026-11-22T11-00-bbbbbbbb.json'),
      geminiSession('g2', 'f'.repeat(64), '2026-11-22', 100),
    )
  })

  afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true })
  })

  it('merges the three sources by project and keeps a per-provider breakdown', async () => {
    const usage = await build()
    const response = await usage.query(request())

    const demoAlpha = response.projects.find((project) => project.id === 'demo-alpha')!
    assert.deepEqual(demoAlpha.tokensByProvider, { claude: 1100, codex: 2000, gemini: 300 })
    assert.equal(demoAlpha.tokens, 3400)
    assert.equal(demoAlpha.sessions, 3)
    assert.ok(demoAlpha.costUsd > 0, 'Claude 部分有费用估算')
    assert.deepEqual(demoAlpha.tokensByProvider, { claude: 1100, codex: 2000, gemini: 300 })

    assert.equal(response.byProvider.codex?.tokens, 2500)
    assert.equal(response.byProvider.codex?.sessions, 2)
    assert.equal(response.byProvider.gemini?.tokens, 400)
    assert.equal(response.byProvider.claude?.tokens, 1100)
    assert.equal(response.kpi.totalTokens, 1100 + 2500 + 400)
    assert.equal(response.kpi.totalCostUsd, response.byProvider.claude?.costUsd)
    assert.equal(response.daily.tokens['2026-11-20']?.['demo-alpha'], 3400)
    assert.equal(response.daily.tokens['2026-11-21']?.['demo-beta'], 500)
  })

  it('switches share / ordering to tokens once Codex or Gemini is involved', async () => {
    const usage = await build()
    const response = await usage.query(request())
    assert.equal(response.shareBasis, 'tokens')
    assert.equal(response.projects[0]!.id, 'demo-alpha')
    assert.equal(response.kpi.topProject, 'demo-alpha')
    assert.ok(Math.abs(response.projects.reduce((sum, project) => sum + project.share, 0) - 1) < 1e-9)
    assert.deepEqual(response.colorOrder.slice(0, 2), ['demo-alpha', 'demo-beta'])
  })

  it('adds Pi usage exactly once, including concurrent cards and a later append, with no invented API costs', async () => {
    const { appendPiUsage } = await import('../server/pi-usage.ts')
    const { claudeUsageResponseSchema } = await import('../shared/schema.ts')
    const usage = await build()
    const before = await usage.query(request())
    assert.equal(before.hasPiUsage, undefined)
    const day = new Date(2026, 10, 22, 11)
    const append = (id: string) => appendPiUsage(id, 'D:/demo-alpha', 'custom', {used: 100, outputTokens: 9}, root, day)
    await Promise.all([append('a'),append('a'),append('b')])
    const [pi,all] = await Promise.all([usage.query(request({providers:['pi']})),usage.query(request())])
    assert.equal(claudeUsageResponseSchema.parse(pi).hasPiUsage, true)
    assert.deepEqual(pi.byProvider.pi,{tokens:300,outputTokens:27,costUsd:0,sessions:2})
    assert.equal(pi.kpi.sessions,2)
    assert.equal(all.kpi.totalTokens,before.kpi.totalTokens + 300)
    assert.equal(all.kpi.totalCostUsd,before.kpi.totalCostUsd)
    assert.equal(all.kpi.sessions,before.kpi.sessions+2)
    await append('b')
    assert.equal((await usage.query(request())).byProvider.pi?.tokens,400)
    assert.equal((await usage.query(request({providers:['codex']}))).byProvider.pi,undefined)
    assert.equal((await usage.query(request({providers:['claude']}))).hasPiUsage,true)
    assert.equal((await build().then(u=>u.query(request()))).byProvider.pi?.tokens,400)
  })

  it('keeps the cost-based behaviour when only Claude is selected', async () => {
    const usage = await build()
    const response = await usage.query(request({ providers: ['claude'] }))
    assert.equal(response.shareBasis, 'cost')
    assert.deepEqual(response.projects.map((project) => project.id), ['demo-alpha'])
    assert.deepEqual(response.projects[0]!.tokensByProvider, { claude: 1100 })
    assert.equal(response.byProvider.codex, undefined)
  })

  it('reports no cost when only Codex or Gemini is selected', async () => {
    const usage = await build()
    const response = await usage.query(request({ providers: ['codex'] }))
    assert.equal(response.kpi.totalCostUsd, 0)
    assert.equal(response.kpi.totalTokens, 2500)
    assert.equal(response.byProvider.claude, undefined)
    assert.deepEqual(response.projects.map((project) => project.id).sort(), ['demo-alpha', 'demo-beta'])
  })

  it('names a Gemini project from a hash it can resolve and falls back for the rest', async () => {
    const usage = await build()
    const response = await usage.query(request({ providers: ['gemini'] }))
    const ids = response.projects.map((project) => project.id).sort()
    assert.deepEqual(ids, ['demo-alpha', 'gemini:ffffffff'])
    assert.equal(response.projects.find((project) => project.id === 'gemini:ffffffff')!.path, null)
  })

  it('applies the date range to every source', async () => {
    const usage = await build()
    const response = await usage.query(request({ from: '2026-11-21', to: '2026-11-21' }))
    assert.equal(response.kpi.totalTokens, 500)
    assert.equal(response.kpi.activeDays, 1)
  })

  it('merges scan state: scanning if any source scans, counts add up', async () => {
    const usage = await build()
    const response = await usage.query(request())
    assert.equal(response.scan.scanning, false)
    assert.ok(response.scan.lastScanAt)
  })
})

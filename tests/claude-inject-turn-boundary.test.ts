import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import test from 'node:test'

import type { ChatRequest, StreamEventMap } from '../shared/schema.ts'
import { ClaudeSessionPool, type ClaudeSessionPoolChild } from '../server/claude-session-pool.ts'
import { createClaudeTurnParser } from '../server/providers.ts'

// 症状（2026-12-07 用户）：「给有很多子节点的会话发消息，可能会立即停下，还得再点下发送」。
// 根因（真机日志 + 真 CLI 探针 scripts/probe-claude-batch-detach-hold.mts，2.1.322）：
//   统一回收拖住中插话 → Stop 钩子放行一次 → CLI 先把这一回合收尾（result），立刻再为排队中的
//   插话起一个新回合（system/init + status:requesting，探针实测 result 后紧跟 init）。
//   IDE 把那条 result 当终态收尾 → 卡变 idle；新回合的模型首字要几十秒（中转站），
//   这段时间卡看起来就是「停下了」，用户只能再点一次发送。
// 修法：插话写进 stdin 后池子记「未消化」；解析器看到正常 result 时如果这条插话还没被模型
//   开口回应，就把 result 当回合边界而不是终态——流保持 streaming，继续收新回合的输出，
//   直到插话被回答后的下一条 result 再正常收尾。

const SESSION_ID = '6eb38ab0-334e-40aa-8c58-b81967868fc9'

const request: ChatRequest = {
  provider: 'claude',
  workspacePath: '.',
  model: 'claude-fable-5-2',
  reasoningEffort: 'high',
  thinkingEnabled: true,
  planMode: false,
  language: 'zh-CN',
  systemPrompt: '',
  modelPromptRules: [],
  crossProviderSkillReuseEnabled: true,
  sessionId: SESSION_ID,
  prompt: '插话后的新回合',
  attachments: [],
}

const initLine = { type: 'system', subtype: 'init', session_id: SESSION_ID }
const statusLine = { type: 'system', subtype: 'status', status: 'requesting', session_id: SESSION_ID }
const messageStart = {
  type: 'stream_event',
  session_id: SESSION_ID,
  parent_tool_use_id: null,
  event: { type: 'message_start', message: { id: 'msg_followup', role: 'assistant', content: [] } },
}
const textDelta = {
  type: 'stream_event',
  session_id: SESSION_ID,
  parent_tool_use_id: null,
  event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: '插话已收到' } },
}
const resultLine = {
  type: 'result',
  subtype: 'success',
  is_error: false,
  duration_ms: 30_000,
  duration_api_ms: 28_000,
  num_turns: 1,
  stop_reason: 'end_turn',
  result: '',
  session_id: SESSION_ID,
  total_cost_usd: 0,
  usage: { input_tokens: 4, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, output_tokens: 12 },
  result_index: 1,
}

const createParserHarness = (hasUnconsumedInjectedMessage: () => boolean) => {
  const events: string[] = []
  const donePayloads: (StreamEventMap['done'] | undefined)[] = []
  let settledCount = 0
  const parser = createClaudeTurnParser({
    request,
    language: 'zh-CN',
    killChild: () => {},
    hasUnconsumedInjectedMessage,
    onSettled: () => {
      settledCount += 1
    },
    sink: {
      onSession: () => {},
      onDelta: (text) => events.push(`delta:${text}`),
      onLog: () => {},
      onAssistantMessage: () => {},
      onActivity: () => {},
      onDone: (payload) => {
        events.push('done')
        donePayloads.push(payload)
      },
      onError: (message) => {
        events.push(`error:${message}`)
      },
    },
  })
  const feed = (lines: Record<string, unknown>[]) => {
    for (const line of lines) parser.handleLine(JSON.stringify(line))
  }
  return { parser, feed, events, donePayloads, settled: () => settledCount }
}

test('插话还没被模型开口回应时，紧跟的 result 只是回合边界，不收尾也不让池子回 idle', (t) => {
  let unconsumed = true
  const harness = createParserHarness(() => unconsumed)
  t.after(() => harness.parser.cancel())

  harness.feed([initLine, resultLine])

  // 旧行为：这里就 done + onSettled → 卡 idle，用户看到「停下」。
  assert.equal(harness.donePayloads.length, 0)
  assert.equal(harness.settled(), 0)
  assert.equal(harness.parser.settled(), false)

  // CLI 为排队中的插话起的新回合：输出照常进同一条流（卡一直显示生成中）。
  unconsumed = false
  harness.feed([initLine, statusLine, messageStart, textDelta, { ...resultLine, result: '插话已收到', result_index: 2 }])

  assert.deepEqual(harness.events, ['delta:插话已收到', 'done'])
  assert.equal(harness.donePayloads.length, 1)
  assert.equal(harness.settled(), 1)
})

test('插话已经被同一回合消化（模型开过口）时，result 照常收尾', (t) => {
  const harness = createParserHarness(() => false)
  t.after(() => harness.parser.cancel())

  harness.feed([initLine, statusLine, messageStart, textDelta, resultLine])

  assert.deepEqual(harness.events, ['delta:插话已收到', 'done'])
  assert.equal(harness.settled(), 1)
})

test('插话未消化但 result 是错误：照常报错收尾，不能挂在等待里', (t) => {
  const harness = createParserHarness(() => true)
  t.after(() => harness.parser.cancel())

  harness.feed([
    initLine,
    { ...resultLine, is_error: true, subtype: 'error_during_execution', result: 'API Error: 429' },
  ])

  assert.equal(harness.donePayloads.length, 0)
  assert.equal(harness.events.filter((event) => event.startsWith('error:')).length, 1)
  assert.equal(harness.settled(), 1)
})

// ---------------------------------------------------------------------------
// 池子：插话「未消化」标记的生命周期
// ---------------------------------------------------------------------------

type FakeChild = ClaudeSessionPoolChild & { stdinChunks: string[] }

const createFakeChild = (): FakeChild => {
  const emitter = new EventEmitter()
  const stdinChunks: string[] = []
  const child = {
    stdout: new PassThrough(),
    stderr: new PassThrough(),
    stdin: { write: (chunk: string) => { stdinChunks.push(chunk); return true }, end: () => {} },
    kill: () => { queueMicrotask(() => emitter.emit('close', null)); return true },
    on: (event: string, listener: (...args: unknown[]) => void) => { emitter.on(event, listener); return child },
    once: (event: string, listener: (...args: unknown[]) => void) => { emitter.once(event, listener); return child },
    stdinChunks,
  }
  return child as unknown as FakeChild
}

const attachment = { onLine: () => {}, onStderrLine: () => {}, onProcessClosed: () => {} }
const userLine = JSON.stringify({ type: 'user', message: { role: 'user', content: [{ type: 'text', text: 'hi' }] } })

const setupPool = async () => {
  const pool = new ClaudeSessionPool({ onUnsolicited: () => {} })
  const child = createFakeChild()
  const acquired = await pool.acquireForTurn({ key: 'card', signature: 'sig', sessionId: undefined, spawn: async () => child })
  assert.ok(acquired)
  pool.beginTurn('card', attachment, child)
  const serial = pool.getTurnSerial('card', child)!
  return { pool, child, serial }
}

const topLevelMessageStartLine = JSON.stringify(messageStart)
const sidechainMessageStartLine = JSON.stringify({
  ...messageStart,
  parent_tool_use_id: 'toolu_parent',
  event: { type: 'message_start', message: { id: 'msg_side', role: 'assistant', content: [] } },
})

test('池子：插话成功后标记未消化，模型开口后清除', async () => {
  const { pool, child, serial } = await setupPool()
  assert.equal(pool.hasUnconsumedInject('card', child, serial), false)

  assert.equal(pool.injectUserMessage('card', userLine, child, serial), true)
  assert.equal(pool.hasUnconsumedInject('card', child, serial), true)

  // 子 agent 的输出不算「主模型开口」。
  ;(child.stdout as PassThrough).write(`${sidechainMessageStartLine}\n`)
  assert.equal(pool.hasUnconsumedInject('card', child, serial), true)

  ;(child.stdout as PassThrough).write(`${topLevelMessageStartLine}\n`)
  assert.equal(pool.hasUnconsumedInject('card', child, serial), false)
  pool.dispose()
})

test('池子：未消化标记只认当前进程与当前轮次', async () => {
  const { pool, child, serial } = await setupPool()
  pool.injectUserMessage('card', userLine, child, serial)

  assert.equal(pool.hasUnconsumedInject('card', child, serial + 1), false)
  assert.equal(pool.hasUnconsumedInject('missing-card', child, serial), false)
  assert.equal(pool.hasUnconsumedInject('card', createFakeChild(), serial), false)
  pool.dispose()
})

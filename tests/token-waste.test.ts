import assert from 'node:assert/strict'
import test from 'node:test'

import { createMessage } from '../shared/default-state.ts'
import { mergeContextUsageEvents } from '../shared/context-usage.ts'
import type { ChatMessage, ChatRequest, StreamContextUsageEvent } from '../shared/schema.ts'
import { attachTurnTelemetry } from '../shared/turn-telemetry-summary.ts'
import {
  detectClaudeCacheRewrite,
  isClaudeApiRetryEvent,
  readClaudeMainThreadRequestStartUsage,
} from '../server/provider-turn-telemetry.ts'
import { createClaudeTurnParser } from '../server/providers.ts'
import { notifyResilientProxyRetry } from '../server/resilient-proxy.ts'
import { describeContextUsage } from '../src/components/context-usage.ts'
import {
  applyServerTurnWaste,
  consumeStreamResponded,
  getPendingTurnWaste,
  hasStreamResponded,
  noteStreamResponded,
  noteTurnWaste,
  resetStreamResponded,
  resetContextUsageStoreForTests,
  settleRunEndForCard,
} from '../src/components/context-usage-store.ts'
import {
  attachTurnWasteMeta,
  describeTurnWaste,
  describeTurnWasteInline,
  diffServerWasteTotals,
  EMPTY_TURN_WASTE,
  formatWasteTokens,
  hasReplayableModelOutput,
  hasTurnWaste,
  isBilledContextUsageEvent,
  readTurnWasteMeta,
  resolveRecoveryResendWaste,
  summarizeConversationWaste,
} from '../src/components/turn-waste.ts'

// docs/specs/token-waste-indicator

// ---------------------------------------------------------------------------
// 服务端：缓存整段重写 / CLI 自己的重试
// ---------------------------------------------------------------------------

test('detectClaudeCacheRewrite counts a request that rewrites most of its prefix', () => {
  assert.equal(
    detectClaudeCacheRewrite(
      { input_tokens: 3, cache_creation_input_tokens: 150_000, cache_read_input_tokens: 12_000 },
      { isFreshSessionFirstRequest: false },
    ),
    150_000,
  )
})

test('detectClaudeCacheRewrite ignores small writes, warm caches and a brand-new session', () => {
  // 写入不到 2 万：正常的增量写缓存。
  assert.equal(
    detectClaudeCacheRewrite(
      { cache_creation_input_tokens: 19_999, cache_read_input_tokens: 0 },
      { isFreshSessionFirstRequest: false },
    ),
    0,
  )
  // 读命中不少于写入的 20%：缓存还热，只是追加了一大段（比如读了个大文件）。
  assert.equal(
    detectClaudeCacheRewrite(
      { cache_creation_input_tokens: 50_000, cache_read_input_tokens: 10_000 },
      { isFreshSessionFirstRequest: false },
    ),
    0,
  )
  // 全新会话的第一次请求：冷启动本来就要整段写缓存。
  assert.equal(
    detectClaudeCacheRewrite(
      { cache_creation_input_tokens: 80_000, cache_read_input_tokens: 0 },
      { isFreshSessionFirstRequest: true },
    ),
    0,
  )
  assert.equal(detectClaudeCacheRewrite(undefined, { isFreshSessionFirstRequest: false }), 0)
  assert.equal(detectClaudeCacheRewrite({ input_tokens: 10 }, { isFreshSessionFirstRequest: false }), 0)
})

test('readClaudeMainThreadRequestStartUsage only reads main-thread message_start', () => {
  const usage = { cache_creation_input_tokens: 30_000, cache_read_input_tokens: 0 }
  const start = (parent: string | null) => ({
    type: 'stream_event',
    parent_tool_use_id: parent,
    event: { type: 'message_start', message: { usage } },
  })

  assert.deepEqual(readClaudeMainThreadRequestStartUsage(start(null)), usage)
  assert.equal(readClaudeMainThreadRequestStartUsage(start('toolu_sub')), undefined)
  assert.equal(
    readClaudeMainThreadRequestStartUsage({
      type: 'stream_event',
      parent_tool_use_id: null,
      event: { type: 'message_delta', usage },
    }),
    undefined,
  )
})

test('isClaudeApiRetryEvent recognizes the CLI retry notice (CLI 2.1.322 probe)', () => {
  assert.equal(
    isClaudeApiRetryEvent({
      type: 'system',
      subtype: 'api_retry',
      attempt: 1,
      max_retries: 1,
      retry_delay_ms: 619,
      error_status: 503,
      error: 'overloaded',
    }),
    true,
  )
  assert.equal(isClaudeApiRetryEvent({ type: 'system', subtype: 'init' }), false)
})

// ---------------------------------------------------------------------------
// 事件合并：累计值在 backlog 折叠后还在
// ---------------------------------------------------------------------------

test('mergeContextUsageEvents keeps the latest waste totals across folds and resets', () => {
  const folded = [
    { used: 1000 },
    { retryCount: 2 },
    { cacheRewriteCount: 1, cacheRewriteTokens: 40_000 },
    { reset: true as const },
    { used: 900, retryCount: 3 },
  ].reduce<StreamContextUsageEvent>((previous, next) => mergeContextUsageEvents(previous, next), {})

  assert.deepEqual(folded, {
    reset: true,
    comparison: { reset: { before: { used: 1000 }, after: { used: 900 } } },
    used: 900,
    retryCount: 3,
    cacheRewriteCount: 1,
    cacheRewriteTokens: 40_000,
  })
  // 首笔读数只增加比较依据，不凭空补消耗字段。
  assert.deepEqual(mergeContextUsageEvents({ used: 1 }, { size: 2 }), { used: 1, size: 2, comparison: { first: { used: 1, size: 2 } } })
})

// ---------------------------------------------------------------------------
// Claude 回合解析器：实时累计 + done.usage
// ---------------------------------------------------------------------------

const baseRequest: ChatRequest = {
  provider: 'claude',
  workspacePath: '.',
  model: 'claude-opus-5',
  reasoningEffort: 'max',
  thinkingEnabled: true,
  planMode: false,
  language: 'zh-CN',
  systemPrompt: '',
  modelPromptRules: [],
  crossProviderSkillReuseEnabled: true,
  prompt: 'test',
  attachments: [],
}

const createRecordingParser = (request: ChatRequest) => {
  const usageEvents: StreamContextUsageEvent[] = []
  const completions: Array<{ usage?: Record<string, unknown> } | undefined> = []
  const parser = createClaudeTurnParser({
    request,
    language: 'zh-CN',
    killChild: () => {},
    readCompletionBoundary: () => 'terminal',
    sink: {
      onSession: () => {},
      onDelta: () => {},
      onLog: () => {},
      onAssistantMessage: () => {},
      onActivity: () => {},
      onContextUsage: (event) => usageEvents.push(event),
      onDone: (payload?: unknown) => completions.push(payload as { usage?: Record<string, unknown> }),
      onError: () => {},
    },
  })
  return { parser, usageEvents, completions }
}

const messageStart = (usage: Record<string, number>, parent: string | null = null) =>
  JSON.stringify({
    type: 'stream_event',
    parent_tool_use_id: parent,
    event: { type: 'message_start', message: { id: 'msg', usage } },
  })

const lastWasteTotals = (events: StreamContextUsageEvent[]) =>
  events.reduce<StreamContextUsageEvent>((previous, next) => mergeContextUsageEvents(previous, next), {})

test('Claude parser counts cache rewrites on resumed sessions but not the cold start of a new one', () => {
  const resumed = createRecordingParser({ ...baseRequest, sessionId: 'session-a' })
  resumed.parser.handleLine(
    JSON.stringify({ type: 'system', subtype: 'init', session_id: 'session-a' }),
  )
  resumed.parser.handleLine(messageStart({ cache_creation_input_tokens: 120_000, cache_read_input_tokens: 4_000 }))
  // 子 Agent 自己的冷启动不算。
  resumed.parser.handleLine(
    messageStart({ cache_creation_input_tokens: 60_000, cache_read_input_tokens: 0 }, 'toolu_sub'),
  )
  resumed.parser.handleLine(messageStart({ cache_creation_input_tokens: 2_000, cache_read_input_tokens: 120_000 }))
  resumed.parser.handleLine(
    JSON.stringify({
      type: 'result',
      subtype: 'success',
      is_error: false,
      usage: { input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 124_000, cache_creation_input_tokens: 122_000 },
    }),
  )

  const totals = lastWasteTotals(resumed.usageEvents)
  assert.equal(totals.cacheRewriteCount, 1)
  assert.equal(totals.cacheRewriteTokens, 120_000)
  assert.equal(resumed.completions.at(-1)?.usage?.cacheRewriteCount, 1)
  assert.equal(resumed.completions.at(-1)?.usage?.cacheRewriteTokens, 120_000)

  const fresh = createRecordingParser(baseRequest)
  fresh.parser.handleLine(JSON.stringify({ type: 'system', subtype: 'init', session_id: 'session-new' }))
  fresh.parser.handleLine(messageStart({ cache_creation_input_tokens: 80_000, cache_read_input_tokens: 0 }))
  fresh.parser.handleLine(
    JSON.stringify({
      type: 'result',
      subtype: 'success',
      is_error: false,
      usage: { input_tokens: 10, output_tokens: 5, cache_creation_input_tokens: 80_000 },
    }),
  )

  assert.equal(lastWasteTotals(fresh.usageEvents).cacheRewriteCount, undefined)
  // 没有消耗时 done.usage 的形状和改动前一致。
  assert.equal('cacheRewriteCount' in (fresh.completions.at(-1)?.usage ?? {}), false)
})

test('Claude parser counts CLI retries and proxy retries for its own session only', () => {
  const { parser, usageEvents } = createRecordingParser({ ...baseRequest, sessionId: 'session-b' })
  parser.handleLine(JSON.stringify({ type: 'system', subtype: 'init', session_id: 'session-b' }))
  parser.handleLine(
    JSON.stringify({ type: 'system', subtype: 'api_retry', attempt: 1, max_retries: 10, error_status: 503 }),
  )
  notifyResilientProxyRetry('session-b')
  notifyResilientProxyRetry('someone-else')
  notifyResilientProxyRetry('session-b')

  assert.equal(lastWasteTotals(usageEvents).retryCount, 3)

  parser.handleLine(JSON.stringify({ type: 'result', subtype: 'success', is_error: false }))
  // 回合收尾后不再收别人的通知（订阅已退）。
  notifyResilientProxyRetry('session-b')
  assert.equal(lastWasteTotals(usageEvents).retryCount, 3)
})

// ---------------------------------------------------------------------------
// 渲染端纯函数
// ---------------------------------------------------------------------------

const runDuration = (meta: Record<string, string>): ChatMessage => ({
  ...createMessage('system', ''),
  meta: { kind: 'run-duration', durationMs: '1000', ...meta },
})

test('turn waste meta round-trips one key per number and sums across the conversation', () => {
  const recorded = attachTurnWasteMeta(runDuration({}), {
    ...EMPTY_TURN_WASTE,
    disconnects: 4,
    sessionRestarts: 1,
  })
  assert.equal(recorded.meta?.wasteDisconnects, '4')
  assert.equal(recorded.meta?.wasteSessionRestarts, '1')
  assert.equal(recorded.meta?.wasteTurnResends, undefined)
  assert.deepEqual(readTurnWasteMeta(recorded.meta), { ...EMPTY_TURN_WASTE, disconnects: 4, sessionRestarts: 1 })

  // 没有消耗：原样返回同一个引用。
  const untouched = runDuration({})
  assert.equal(attachTurnWasteMeta(untouched, EMPTY_TURN_WASTE), untouched)

  const total = summarizeConversationWaste(
    [
      recorded,
      createMessage('assistant', 'hi'),
      runDuration({ wasteTurnResends: '2', wasteCacheRewriteCount: '1', wasteCacheRewriteTokens: '50000' }),
    ],
    { ...EMPTY_TURN_WASTE, disconnects: 1 },
  )
  assert.deepEqual(total, {
    disconnects: 5,
    turnResends: 2,
    sessionRestarts: 1,
    cacheRewriteCount: 1,
    cacheRewriteTokens: 50_000,
  })
  assert.equal(hasTurnWaste(total), true)
  assert.equal(hasTurnWaste(EMPTY_TURN_WASTE), false)
})

test('attachTurnWasteMeta keeps the larger cache-rewrite figure already written from done.usage', () => {
  const telemetry = attachTurnTelemetry(runDuration({}), {
    usage: { used: 1, cacheRewriteCount: 1, cacheRewriteTokens: 40_000 },
  })
  assert.equal(telemetry.meta?.wasteCacheRewriteCount, '1')

  const recorded = attachTurnWasteMeta(telemetry, {
    ...EMPTY_TURN_WASTE,
    cacheRewriteCount: 2,
    cacheRewriteTokens: 90_000,
  })
  assert.equal(recorded.meta?.wasteCacheRewriteCount, '2')
  assert.equal(recorded.meta?.wasteCacheRewriteTokens, '90000')
})

test('formatWasteTokens uses 万 with at most one decimal in Chinese and k/M in English', () => {
  assert.equal(formatWasteTokens(300_000, 'zh-CN'), '30 万')
  assert.equal(formatWasteTokens(25_000, 'zh-CN'), '2.5 万')
  assert.equal(formatWasteTokens(23_456, 'zh-CN'), '2.3 万')
  assert.equal(formatWasteTokens(300_000, 'en'), '300k')
  assert.equal(formatWasteTokens(1_250_000, 'en'), '1.25M')
})

test('describeTurnWaste lists only the nonzero lines under a title', () => {
  assert.equal(describeTurnWaste(EMPTY_TURN_WASTE, 'zh-CN'), undefined)

  const zh = describeTurnWaste(
    { disconnects: 12, turnResends: 0, sessionRestarts: 1, cacheRewriteCount: 2, cacheRewriteTokens: 300_000 },
    'zh-CN',
  )
  assert.deepEqual(zh?.tooltip.split('\n'), [
    '额外消耗',
    '503/断线自动重试 12 次（一般不计费）',
    '会话清空后带摘要重开 1 次',
    '缓存整段重写 2 次，约 30 万 tokens',
  ])
  assert.equal(
    zh?.spoken,
    '额外消耗：503/断线自动重试 12 次（一般不计费）；会话清空后带摘要重开 1 次；缓存整段重写 2 次，约 30 万 tokens',
  )

  const en = describeTurnWaste({ ...EMPTY_TURN_WASTE, turnResends: 1, cacheRewriteCount: 1, cacheRewriteTokens: 300_000 }, 'en')
  assert.deepEqual(en?.tooltip.split('\n'), [
    'Extra spend',
    'Whole turn resent 1 time',
    'Cache fully rewritten 1 time, ~300k tokens',
  ])
})

// B4：耗时小行后面追加的一小段，只列不为 0 的项，用「 · 」隔开。
test('describeTurnWasteInline is a short tail for the run-duration row, empty when nothing was wasted', () => {
  assert.equal(describeTurnWasteInline(undefined, 'zh-CN'), undefined)
  assert.equal(describeTurnWasteInline(EMPTY_TURN_WASTE, 'zh-CN'), undefined)

  assert.equal(
    describeTurnWasteInline({ ...EMPTY_TURN_WASTE, disconnects: 3, cacheRewriteCount: 1, cacheRewriteTokens: 300_000 }, 'zh-CN'),
    '重试 3 次 · 缓存重写约 30 万',
  )
  assert.equal(
    describeTurnWasteInline(
      { disconnects: 0, turnResends: 2, sessionRestarts: 1, cacheRewriteCount: 2, cacheRewriteTokens: 25_000 },
      'zh-CN',
    ),
    '重发 2 次 · 会话重开 1 次 · 缓存重写 2 次约 2.5 万',
  )
  // 只有次数没有 token 数时不写「约 0 万」。
  assert.equal(describeTurnWasteInline({ ...EMPTY_TURN_WASTE, cacheRewriteCount: 1 }, 'zh-CN'), '缓存重写 1 次')

  assert.equal(
    describeTurnWasteInline({ ...EMPTY_TURN_WASTE, disconnects: 1, turnResends: 2, cacheRewriteCount: 1, cacheRewriteTokens: 300_000 }, 'en'),
    '1 retry · 2 resends · cache rewrite ~300k',
  )
  assert.equal(
    describeTurnWasteInline({ ...EMPTY_TURN_WASTE, sessionRestarts: 1, cacheRewriteCount: 3, cacheRewriteTokens: 1_200_000 }, 'en'),
    '1 session restart · cache rewritten 3 times ~1.2M',
  )
})

test('describeContextUsage appends the waste section to the hint and the spoken summary', () => {
  const waste = describeTurnWaste({ ...EMPTY_TURN_WASTE, turnResends: 2 }, 'zh-CN')
  const display = describeContextUsage({
    snapshot: { used: 144_000, size: 200_000 },
    language: 'zh-CN',
    autoCompactEnabled: false,
    autoCompactThresholdPercent: 80,
    waste,
  })

  assert.equal(display?.hasWaste, true)
  assert.equal(display?.summary, '上下文已用 144k / 200k（72%）。额外消耗：整轮重发 2 次')
  assert.equal(display?.tooltip, '上下文已用 144k / 200k（72%）\n额外消耗\n整轮重发 2 次')

  const clean = describeContextUsage({
    snapshot: { used: 144_000, size: 200_000 },
    language: 'zh-CN',
    autoCompactEnabled: false,
    autoCompactThresholdPercent: 80,
  })
  assert.equal(clean?.hasWaste, false)
  assert.equal(clean?.summary, '上下文已用 144k / 200k（72%）')
})

test('diffServerWasteTotals only counts what grew since the last event of the same stream', () => {
  const first = diffServerWasteTotals(undefined, 'stream-1', { retryCount: 2 })
  assert.deepEqual(first?.delta, { ...EMPTY_TURN_WASTE, disconnects: 2 })

  // 重连时 backlog 重放同一个累计值：增量为 0。
  const replay = diffServerWasteTotals(first?.totals, 'stream-1', { retryCount: 2 })
  assert.equal(hasTurnWaste(replay!.delta), false)

  const grew = diffServerWasteTotals(replay?.totals, 'stream-1', {
    retryCount: 3,
    cacheRewriteCount: 1,
    cacheRewriteTokens: 40_000,
  })
  assert.deepEqual(grew?.delta, {
    ...EMPTY_TURN_WASTE,
    disconnects: 1,
    cacheRewriteCount: 1,
    cacheRewriteTokens: 40_000,
  })

  // 整轮重发换了一条流：从 0 重新算。
  const resent = diffServerWasteTotals(grew?.totals, 'stream-2', { retryCount: 1 })
  assert.deepEqual(resent?.delta, { ...EMPTY_TURN_WASTE, disconnects: 1 })

  assert.equal(diffServerWasteTotals(resent?.totals, 'stream-2', { used: 10 }), undefined)
})

// ---------------------------------------------------------------------------
// store：待记账 → 回合收尾落到 run-duration 消息
// ---------------------------------------------------------------------------

test('pending turn waste accumulates live and lands on the run-duration message at settle', () => {
  resetContextUsageStoreForTests()
  noteTurnWaste('card-1', { turnResends: 1 })
  applyServerTurnWaste('card-1', 'stream-1', { retryCount: 3 })
  applyServerTurnWaste('card-1', 'stream-1', { retryCount: 3 })
  assert.deepEqual(getPendingTurnWaste('card-1'), { ...EMPTY_TURN_WASTE, turnResends: 1, disconnects: 3 })

  // 后台任务还挂着、没有 run-duration 消息：继续留着。
  settleRunEndForCard({
    cardId: 'card-1',
    messages: [createMessage('assistant', 'hi')],
    provider: 'claude',
    isAutoCompactRun: false,
    boundary: undefined,
  })
  assert.equal(getPendingTurnWaste('card-1')?.disconnects, 3)

  const settled = settleRunEndForCard({
    cardId: 'card-1',
    messages: [createMessage('assistant', 'hi')],
    provider: 'claude',
    isAutoCompactRun: false,
    boundary: { stopped: false },
    durationMessage: runDuration({}),
  })
  assert.equal(settled.durationMessage?.meta?.wasteDisconnects, '3')
  assert.equal(settled.durationMessage?.meta?.wasteTurnResends, '1')
  assert.equal(getPendingTurnWaste('card-1'), undefined)
  resetContextUsageStoreForTests()
})

// ---------------------------------------------------------------------------
// 整轮重发 / 会话重开：一个字都没拿到的那几圈不算（2026-12-04 Fable 挂 75 分钟，记出 11+11 次）
// ---------------------------------------------------------------------------

test('a resend after a stream that never got a response is not counted', () => {
  assert.equal(
    resolveRecoveryResendWaste({ clearsSession: false, abandonedStreamResponded: false, replaysModelOutput: false }),
    undefined,
  )
  assert.deepEqual(
    resolveRecoveryResendWaste({ clearsSession: false, abandonedStreamResponded: true, replaysModelOutput: false }),
    { turnResends: 1 },
  )
  // 原地续传不重放历史：前面有多少输出都和这次重发的代价无关。
  assert.equal(
    resolveRecoveryResendWaste({ clearsSession: false, abandonedStreamResponded: false, replaysModelOutput: true }),
    undefined,
  )
})

test('a session restart only counts when it re-bills model output', () => {
  // 截图场景：会话里只有用户那一条问题，被放弃的流一个字没回。
  assert.equal(
    resolveRecoveryResendWaste({ clearsSession: true, abandonedStreamResponded: false, replaysModelOutput: false }),
    undefined,
  )
  assert.deepEqual(
    resolveRecoveryResendWaste({ clearsSession: true, abandonedStreamResponded: true, replaysModelOutput: false }),
    { sessionRestarts: 1 },
  )
  assert.deepEqual(
    resolveRecoveryResendWaste({ clearsSession: true, abandonedStreamResponded: false, replaysModelOutput: true }),
    { sessionRestarts: 1 },
  )
})

test('hasReplayableModelOutput ignores the prompt, error echoes and run-duration rows', () => {
  assert.equal(hasReplayableModelOutput([createMessage('user', '拿着箱子对着门向下之后')]), false)
  assert.equal(
    hasReplayableModelOutput([
      createMessage('user', 'q'),
      createMessage('assistant', 'API Error: 503 upstream unavailable'),
      createMessage('system', '', { kind: 'run-duration', durationMs: '1000' }),
      createMessage('assistant', 'npm warn something', { kind: 'log' }),
    ]),
    false,
  )
  assert.equal(hasReplayableModelOutput([createMessage('user', 'q'), createMessage('assistant', '好的，我先看一下')]), true)
  assert.equal(
    hasReplayableModelOutput([
      createMessage('user', 'q'),
      createMessage('assistant', '', { kind: 'command', structuredData: '{"command":"ls"}' }),
    ]),
    true,
  )
})

test('only usage events that carry token numbers prove the request was billed', () => {
  assert.equal(isBilledContextUsageEvent({ retryCount: 12 }), false)
  assert.equal(isBilledContextUsageEvent({ reset: true }), false)
  assert.equal(isBilledContextUsageEvent({ size: 200_000 }), false)
  assert.equal(isBilledContextUsageEvent({ used: 0 }), false)
  assert.equal(isBilledContextUsageEvent({ used: 41_000, size: 200_000 }), true)
})

test('stream response marks live until the next stream is attached', () => {
  resetContextUsageStoreForTests()
  assert.equal(hasStreamResponded('card-1'), false)
  noteStreamResponded('card-1')
  assert.equal(hasStreamResponded('card-1'), true)
  assert.equal(hasStreamResponded('card-2'), false)
  resetStreamResponded('card-1')
  assert.equal(hasStreamResponded('card-1'), false)
  noteStreamResponded('card-1')
  resetContextUsageStoreForTests()
  assert.equal(hasStreamResponded('card-1'), false)
})

test('consumeStreamResponded reads and clears, so a failed resend cannot count the same abandoned stream twice', () => {
  const cardId = 'card-consume-once'
  resetStreamResponded(cardId)
  assert.equal(consumeStreamResponded(cardId), false)
  noteStreamResponded(cardId)
  assert.equal(consumeStreamResponded(cardId), true)
  assert.equal(consumeStreamResponded(cardId), false)
})

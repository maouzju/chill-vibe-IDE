import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import test from 'node:test'

import type { ChatMessage } from '../shared/schema'
import {
  getFallbackRetryDelayMs,
  isDuplicateTrailingErrorMessage,
  isFallbackRetryEnabled,
  shouldFireScheduledFallbackRetry,
  stripConsecutiveDuplicateErrorMessages,
} from '../src/fallback-retry'
import { ideReducer } from '../src/state'
import { createDefaultState } from '../shared/default-state'

const minute = 60_000

let seq = 0
const msg = (role: ChatMessage['role'], content: string, meta?: Record<string, string>): ChatMessage => ({
  id: `m${++seq}`,
  role,
  content,
  createdAt: new Date(1_700_000_000_000 + seq).toISOString(),
  ...(meta ? { meta } : {}),
})
const duration = () => msg('system', '', { kind: 'run-duration', durationMs: '1000' })

test('streamed error deduplication stays responsive on padding and incomplete request ids', () => {
  const child = spawnSync(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', `
    import { isDuplicateTrailingErrorMessage as duplicate } from './src/fallback-retry.ts'
    const msg = content => ({ id: 'm', content, role: 'system', createdAt: '' })
    const start = performance.now()
    for (const noise of [' '.repeat(80000), '(request id:'.repeat(15000)]) {
      const original = 'Error: ' + noise + 'detail'
      if (!duplicate([msg(original)], msg('(REQUEST ID: 1)' + original)))
        throw new Error('a complete id should not affect the comparison')
      if (!duplicate([msg(original)], msg(original)) || duplicate([msg('Error:')], msg(original)))
        throw new Error('unterminated ids or real text were lost')
    }
    console.log(performance.now() - start)
  `], { encoding: 'utf8', timeout: 8_000, windowsHide: true })
  assert.ifError(child.error)
  assert.equal(child.status, 0, child.stderr)
  assert.ok(Number(child.stdout) < 500, 'error handling stalled for ' + child.stdout.trim() + ' ms')
})

test('fallback retry starts at 5 minutes, grows by 5 per failed retry, caps at 30', () => {
  assert.deepEqual(
    [1, 2, 3, 4, 5, 6, 7, 20].map((n) => getFallbackRetryDelayMs(n) / minute),
    [5, 10, 15, 20, 25, 30, 30, 30],
  )
  assert.equal(getFallbackRetryDelayMs(0), 5 * minute)
})

test('auto-retry after failure is configurable and defaults to on', () => {
  assert.equal(isFallbackRetryEnabled({ fallbackRetryEnabled: true }), true)
  assert.equal(isFallbackRetryEnabled({ fallbackRetryEnabled: false }), false)
  // 老存档没有这个字段：保持历史行为（自动重试）。
  assert.equal(isFallbackRetryEnabled({}), true)
})

test('a scheduled fallback retry is dropped if the switch was turned off before it fired', () => {
  // 排期时开着、到点时还开着 → 执行。
  assert.equal(shouldFireScheduledFallbackRetry({ fallbackRetryEnabled: true }, 'error'), true)
  // 老存档无字段 → 默认开着。
  assert.equal(shouldFireScheduledFallbackRetry({}, 'error'), true)
  // 排期之后用户关掉了「失败后自动重试」→ 到点不能再续传，回到手动续传。
  assert.equal(shouldFireScheduledFallbackRetry({ fallbackRetryEnabled: false }, 'error'), false)
  // 卡片已经自己跑起来了 → 定时器不该插手。
  assert.equal(shouldFireScheduledFallbackRetry({ fallbackRetryEnabled: true }, 'streaming'), false)
})

test('a repeated error separated only by run-duration/empty bubbles counts as a duplicate', () => {
  const messages = [msg('user', 'do it'), msg('system', 'API Error: 503'), duration(), msg('assistant', '')]
  assert.equal(isDuplicateTrailingErrorMessage(messages, msg('system', 'API Error: 503 ')), true)
  assert.equal(isDuplicateTrailingErrorMessage(messages, msg('system', 'API Error: 500')), false)
  // 2026-11-18 截图：429 与工具/命令交替出现，一轮里堆了 15 条同文报错。同一轮（上一条用户消息之后）
  // 内同文报错不管中间有没有进展都只留第一条；新的一轮（新用户消息）则重新算。
  assert.equal(
    isDuplicateTrailingErrorMessage([...messages, msg('assistant', 'partial work')], msg('system', 'API Error: 503')),
    true,
  )
  assert.equal(
    isDuplicateTrailingErrorMessage([...messages, msg('user', 'again')], msg('system', 'API Error: 503')),
    false,
  )
})

test('same-text errors interleaved with tool/command progress collapse to one within a turn', () => {
  const user = msg('user', 'go')
  const err = (rid: string) => msg('assistant', `API Error: Request rejected (429) · 上游已负载 (request id: ${rid})`)
  const tool = () => msg('assistant', 'ran', { kind: 'tool', structuredData: '{}' })
  const e1 = err('a')
  const t1 = tool()
  const e2 = err('b')
  const t2 = tool()
  const e3 = err('c')
  const user2 = msg('user', 'next')
  const e4 = err('d')
  const stripped = stripConsecutiveDuplicateErrorMessages([user, e1, t1, e2, t2, e3, user2, e4])
  assert.deepEqual(stripped.map((m) => m.id), [user.id, e1.id, t1.id, t2.id, user2.id, e4.id])
})

test('stripping keeps the first error of each consecutive run and leaves everything else', () => {
  const user = msg('user', 'go')
  const e1 = msg('system', 'boom')
  const d1 = duration()
  const e2 = msg('system', 'boom')
  const d2 = duration()
  const e3 = msg('system', 'boom')
  const reply = msg('assistant', 'done')
  const user2 = msg('user', 'again')
  const e4 = msg('system', 'boom')
  const stripped = stripConsecutiveDuplicateErrorMessages([user, e1, d1, e2, d2, e3, reply, user2, e4])
  assert.deepEqual(stripped.map((m) => m.id), [user.id, e1.id, d1.id, d2.id, reply.id, user2.id, e4.id])
  const clean = [user, e1, reply]
  assert.equal(stripConsecutiveDuplicateErrorMessages(clean), clean)
})

test('appendMessages drops a consecutive duplicate error instead of stacking it', () => {
  const state = createDefaultState('workspace')
  const column = state.columns[0]!
  const cardId = Object.keys(column.cards)[0]!
  const append = (s: typeof state, m: ChatMessage) =>
    ideReducer(s, { type: 'appendMessages', columnId: column.id, cardId, messages: [m] })
  let next = append(state, msg('user', 'go'))
  next = append(next, msg('system', 'API Error: 503'))
  next = append(next, duration())
  next = append(next, msg('system', 'API Error: 503'))
  const contents = next.columns[0]!.cards[cardId]!.messages.map((m) => m.content)
  assert.equal(contents.filter((c) => c === 'API Error: 503').length, 1)
})

test('stripDuplicateErrorMessages action cleans legacy duplicates once the session recovers', () => {
  const state = createDefaultState('workspace')
  const column = state.columns[0]!
  const cardId = Object.keys(column.cards)[0]!
  const card = column.cards[cardId]!
  const seeded = {
    ...state,
    columns: [{ ...column, cards: { ...column.cards, [cardId]: { ...card, messages: [msg('user', 'go'), msg('system', 'x'), duration(), msg('system', 'x')] } } }],
  }
  const next = ideReducer(seeded, { type: 'stripDuplicateErrorMessages', columnId: column.id, cardId })
  assert.equal(next.columns[0]!.cards[cardId]!.messages.filter((m) => m.content === 'x').length, 1)
})

test('real-world shapes: assistant "API Error" bubbles and differing request ids still count as the same error', () => {
  // 2026-10-16 state.json 实测：CLI 把报错写成 assistant 气泡，IDE 又追一条同文 system；
  // 中转站每次失败的 request id 都不同，但对用户是同一句报错。
  const user = msg('user', 'go')
  const a1 = msg('assistant', 'API Error: 503 No accounts are currently available. (request id: 20261016154921071-73a29cf6) (request id: abc)')
  const d1 = duration()
  const a2 = msg('assistant', 'API Error: 503 No accounts are currently available. (request id: 20261016155302453-6620ec70) (request id: def)')
  const a3 = msg('assistant', 'API Error: Connection dropped (ECONNRESET)')
  const s3 = msg('system', 'API Error: Connection dropped (ECONNRESET)')
  const other = msg('assistant', 'API Error: 429 rejected')
  const reply = msg('assistant', 'done')
  const stripped = stripConsecutiveDuplicateErrorMessages([user, a1, d1, a2, a3, s3, other, reply])
  assert.deepEqual(stripped.map((m) => m.id), [user.id, a1.id, d1.id, a3.id, other.id, reply.id])
  // A normal assistant reply that merely mentions an error is never treated as an error bubble.
  const prose = [user, msg('assistant', 'The log says API Error: x'), msg('assistant', 'The log says API Error: x')]
  assert.equal(stripConsecutiveDuplicateErrorMessages(prose), prose)
})
test('upsertMessages also drops a new consecutive duplicate "API Error" bubble (2026-11-12 screenshot: 12 stacked)', () => {
  const state = createDefaultState('workspace')
  const column = state.columns[0]!
  const cardId = Object.keys(column.cards)[0]!
  const upsert = (s: typeof state, m: ChatMessage) =>
    ideReducer(s, { type: 'upsertMessages', columnId: column.id, cardId, messages: [m] })
  let next = upsert(state, msg('user', 'go'))
  next = upsert(next, msg('assistant', 'API Error: 400 上游已负载，请稍后重试 (request id: aaa)'))
  next = upsert(next, duration())
  next = upsert(next, msg('assistant', 'API Error: 400 上游已负载，请稍后重试 (request id: bbb)'))
  const errors = next.columns[0]!.cards[cardId]!.messages.filter((m) => m.content.startsWith('API Error'))
  assert.equal(errors.length, 1)
})

import assert from 'node:assert/strict'
import test from 'node:test'

import { createMessage } from '../shared/default-state.ts'
import { latestTurnCompletedNormally, shouldDropEmptySendToCompletedCard } from '../src/app-helpers.ts'

// 症状：已答完的空闲卡十几分钟后收到空发送，provider 层补一句「Please continue.」，
//   agent 当成用户批准，去做了上轮说「要做的话说一声」的事（2026-12-04 会话 bc119f06）。

const finished = (stopReason?: string) =>
  createMessage('system', '', { kind: 'run-duration', durationMs: '1000', ...(stopReason ? { turnStopReason: stopReason } : {}) })

const completedTurn = [createMessage('user', '做个东西'), createMessage('assistant', '做好了，要不要再加一个？说一声。'), finished('end_turn')]

test('latestTurnCompletedNormally: end_turn run-duration after the last user message = completed', () => {
  assert.equal(latestTurnCompletedNormally(completedTurn), true)
  // Codex / Gemini 的 run-duration 不带 turnStopReason，正常收尾一样算答完。
  assert.equal(latestTurnCompletedNormally([createMessage('user', 'x'), createMessage('assistant', 'y'), finished()]), true)
})

test('latestTurnCompletedNormally: stopped / truncated / still-open turns are not completed', () => {
  const stopped = [
    createMessage('user', 'x'),
    createMessage('assistant', 'half'),
    createMessage('system', '', { kind: 'run-stopped', stopReason: 'manual' }),
  ]
  assert.equal(latestTurnCompletedNormally(stopped), false)
  assert.equal(latestTurnCompletedNormally([createMessage('user', 'x'), createMessage('assistant', 'y'), finished('max_tokens')]), false)
  assert.equal(latestTurnCompletedNormally([...completedTurn, createMessage('user', '再来')]), false)
  assert.equal(latestTurnCompletedNormally([]), false)
})

test('shouldDropEmptySendToCompletedCard drops a blank user send to an idle, completed card', () => {
  const base = { messages: completedTurn, cardStatus: 'idle' as const, hasContent: false }
  assert.equal(shouldDropEmptySendToCompletedCard(base), true)
  assert.equal(shouldDropEmptySendToCompletedCard({ ...base, sendSource: 'remote-monitor' }), true)
  assert.equal(shouldDropEmptySendToCompletedCard({ ...base, sendSource: 'queued-send' }), true)
})

test('shouldDropEmptySendToCompletedCard keeps sends that carry content or are explicit automations', () => {
  const base = { messages: completedTurn, cardStatus: 'idle' as const, hasContent: false }
  assert.equal(shouldDropEmptySendToCompletedCard({ ...base, hasContent: true }), false)
  // 鞭策「纯继续」是用户开的开关，本来就是在答完后推一把。
  assert.equal(shouldDropEmptySendToCompletedCard({ ...base, origin: 'auto-urge' }), false)
  // 右键延后 → 计划唤醒到点释放，是用户点名的。
  assert.equal(shouldDropEmptySendToCompletedCard({ ...base, origin: 'wake-timer-release' }), false)
  assert.equal(shouldDropEmptySendToCompletedCard({ ...base, mode: 'defer' }), false)
  // 看板拖回「进行中」= 用户亲手让它接着干。
  assert.equal(shouldDropEmptySendToCompletedCard({ ...base, sendSource: 'automation-board-continue' }), false)
  // 被停掉 / 报错的卡，空发送就是「从这里接着来」，照旧。
  assert.equal(shouldDropEmptySendToCompletedCard({ ...base, cardStatus: 'error' }), false)
  assert.equal(
    shouldDropEmptySendToCompletedCard({
      ...base,
      messages: [createMessage('user', 'x'), createMessage('system', '', { kind: 'run-stopped', stopReason: 'manual' })],
    }),
    false,
  )
})

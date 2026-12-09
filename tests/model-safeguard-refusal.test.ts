import assert from 'node:assert/strict'
import test from 'node:test'

import { isModelSafeguardRefusal } from '../shared/model-safeguard-refusal.ts'
import {
  classifyProviderStreamErrorRecovery,
  isClaudePoisonedHistoryError,
} from '../server/provider-stream-recovery.ts'
import { shouldScheduleFallbackRetryAfterStreamFailure } from '../src/stream-recovery.ts'

// 2026-12-09 server.log 原文：真实模型安全审查拒答文案（含 safeguards flagged 与 can't help with this 两种变体）。
const opusSafeguardRefusal = [
  "API Error: Opus 5.5's safeguards flagged this message (https://www.anthropic.com/legal/aup). This sometimes happens with safe, normal conversations. Claude Code can't respond to this message with Opus 5.5.",
  '',
  'Try rephrasing the request in a new session or change your model.',
  '',
  'Details: `[reasoning_extraction]`',
].join(String.fromCharCode(10))

const fableSafeguardRefusal =
  "API Error: Fable 5.2's safeguards flagged this message (https://www.anthropic.com/legal/aup). This sometimes happens with safe, normal conversations. Claude Code can't respond to this message with Fable 5.2."

const sonnetStartNewSessionRefusal = [
  "API Error: claude-sonnet-5-5 can't help with this. Start a new session to continue.",
  '',
  'Learn more: https://www.anthropic.com/legal/aup',
  '',
  'Details: `[reasoning_extraction]`',
].join(String.fromCharCode(10))

const contentFilteringPolicyRefusal =
  'API Error: 400 Output blocked by content filtering policy'

test('recognises real Anthropic / Claude CLI safeguard refusal messages without false positives', () => {
  assert.equal(isModelSafeguardRefusal(opusSafeguardRefusal), true)
  assert.equal(isModelSafeguardRefusal(fableSafeguardRefusal), true)
  assert.equal(isModelSafeguardRefusal(sonnetStartNewSessionRefusal), true)
  assert.equal(isModelSafeguardRefusal(contentFilteringPolicyRefusal), true)

  assert.equal(isModelSafeguardRefusal('API Error: 503 No accounts are currently available.'), false)
  assert.equal(isModelSafeguardRefusal('API Error: 500 server-side issue, usually temporary'), false)
  assert.equal(isModelSafeguardRefusal('Please start a new session when you finish.'), false)
  assert.equal(isModelSafeguardRefusal('Review the safeguards module in server/'), false)
})

test('model safeguard refusals evict the pooled Claude process so stale refusal state is not reused', () => {
  assert.equal(isClaudePoisonedHistoryError(opusSafeguardRefusal), true)
  assert.equal(isClaudePoisonedHistoryError(fableSafeguardRefusal), true)
  assert.equal(isClaudePoisonedHistoryError(sonnetStartNewSessionRefusal), true)
  assert.equal(isClaudePoisonedHistoryError(contentFilteringPolicyRefusal), true)
  assert.equal(
    isClaudePoisonedHistoryError('API Error: 503 No accounts are currently available.'),
    false,
  )
})

test('model safeguard refusals stay strictly non-recoverable even if paired with retryable wording', () => {
  assert.deepEqual(
    classifyProviderStreamErrorRecovery(
      { sessionId: 'session-1' },
      `${opusSafeguardRefusal} This is a server-side issue, usually temporary.`,
    ),
    {},
  )
  assert.deepEqual(
    classifyProviderStreamErrorRecovery(
      { sessionId: 'session-1' },
      `${sonnetStartNewSessionRefusal} This is a server-side issue, usually temporary.`,
    ),
    {},
  )
  assert.deepEqual(
    classifyProviderStreamErrorRecovery(
      { sessionId: 'session-1' },
      `${contentFilteringPolicyRefusal} This is a server-side issue, usually temporary.`,
    ),
    {},
  )
})

test('model safeguard refusals do not enter the delayed fallback retry loop', () => {
  assert.equal(
    shouldScheduleFallbackRetryAfterStreamFailure({
      previouslyRejectedUpstream: false,
      lostStreamStopReason: false,
      sensitiveWordRejection: false,
      relaySessionBlocked: false,
      modelSafeguardRefusal: true,
    }),
    false,
  )
  assert.equal(
    shouldScheduleFallbackRetryAfterStreamFailure({
      previouslyRejectedUpstream: false,
      lostStreamStopReason: false,
      sensitiveWordRejection: false,
      relaySessionBlocked: false,
      modelSafeguardRefusal: false,
    }),
    true,
  )
})

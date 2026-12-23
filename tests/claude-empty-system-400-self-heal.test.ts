import assert from 'node:assert/strict'
import test from 'node:test'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { registerRejectedThinkingRepair, repairClaudeSessionForResume } from '../server/claude-session-repair.ts'

import type { ChatRequest } from '../shared/schema.ts'
import { describeClaudeResultFailure, createClaudeTurnParser, shouldUseClaudeKeepalive } from '../server/providers.ts'
import { classifyProviderStreamErrorRecovery, isClaudeEmptyThinkingRejection } from '../server/provider-stream-recovery.ts'

// 2026-09-29 现场：v0.20.31 已在 spawn 前摘合成回复（#386），用户仍红出
//   `API Error: 400 messages.1: system content must contain at least one block`，停在终态。
// 存档修复只在新起进程时跑；错误一旦出现，卡片既不续传、常驻进程也不丢，
// 下一条消息仍打到同一个带坏历史的进程上。
const message =
  'API Error: 400 messages.1: system content must contain at least one block (request id: 20260929001655864-338b3663)'

test('identical native JSON errors keep one rejection; mixed errors cannot authorize repair', () => {
  const error = 'API Error: 400 ' + JSON.stringify({ error: { message: 'thinking: each thinking block must contain thinking' } })
  const rejected = (errors: string[]) => isClaudeEmptyThinkingRejection(describeClaudeResultFailure({ errors }, 'en').message)
  assert.equal(rejected([error, error]), true)
  assert.equal(rejected(['invalid metadata', error]), false)
})

test('empty-system 400 is resumable so a fresh process can repair the transcript', () => {
  assert.deepEqual(
    classifyProviderStreamErrorRecovery({ sessionId: 's-1' }, message),
    { recoverable: true, recoveryMode: 'resume-session' },
  )
})

test('empty-system 400 discards the pooled process instead of reusing its poisoned history', () => {
  const request = {
    provider: 'claude', workspacePath: '.', model: 'claude-opus-5', reasoningEffort: 'max',
    thinkingEnabled: true, planMode: false, language: 'zh-CN', systemPrompt: '', modelPromptRules: [],
    crossProviderSkillReuseEnabled: true, prompt: 'test', attachments: [], sessionId: 's-1',
  } as ChatRequest
  let killed = 0
  const errors: string[] = []
  createClaudeTurnParser({
    request,
    language: 'zh-CN',
    killChild: () => { killed += 1 },
    sink: {
      onSession: () => {}, onDelta: () => {}, onLog: () => {}, onAssistantMessage: () => {},
      onActivity: () => {}, onDone: () => {}, onError: (m: string) => errors.push(m),
    },
  }).handleLine(JSON.stringify({
    type: 'result', subtype: 'success', is_error: true, api_error_status: 400, result: message,
  }))
  assert.equal(errors.length, 1)
  assert.equal(killed, 1)
})

const thinkingMessage =
  'API Error: 400 ...thinking: each thinking block must contain thinking (request id: 20261002111355699-3d98ed78)'

test('only a current thinking rejection qualifies for retry, not a quoted earlier error', () => {
  const reason = 'messages.1.content.0.thinking: each thinking block must contain thinking'
  const classify = (message: string) => classifyProviderStreamErrorRecovery({ sessionId: 's' }, message)
  assert.deepEqual(classify('API Error: 400 invalid metadata; previous ' + thinkingMessage), {})
  assert.deepEqual(classify('API Error: 400 messages_untrusted_note_thinking: each thinking block must contain thinking'), {})
  assert.equal(classify('API Error: 400 messages[1].content[0].thinking: each thinking block must contain thinking').recoverable, true)
  assert.deepEqual(classify('API Error: 400 ' + JSON.stringify({
    type: 'error', error: { type: 'invalid_request_error', message: reason },
  })), { recoverable: true, recoveryMode: 'resume-session' })
})

test('a missed first spawn cannot transfer repair permission to a later resume', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'thinking-missing-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const file = path.join(dir, 'session.jsonl')
  registerRejectedThinkingRepair('missing')
  assert.equal(await repairClaudeSessionForResume('missing', () => null), 0)
  const original = JSON.stringify({ type: 'assistant', message: {
    content: [{ type: 'thinking', thinking: '', signature: 'new' }],
  } })
  fs.writeFileSync(file, original)
  assert.equal(await repairClaudeSessionForResume('missing', () => file), 0)
  assert.equal(fs.readFileSync(file, 'utf8'), original)
})

test('only the rejected native session repairs signed blanks once, leaving request copies intact', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'thinking-rejection-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const file = path.join(dir, 'session.jsonl')
  const block = { type: 'thinking', thinking: '', signature: 'signed' }
  const snapshot = JSON.stringify({ type: 'api-request-blob', message: { content: [block] } })
  const original = JSON.stringify({ type: 'assistant', message: { content: [block] } }) + '\n' + snapshot
  fs.writeFileSync(file, original)
  const makeParser = () => createClaudeTurnParser({
    request: { provider: 'claude', sessionId: 'old' } as ChatRequest,
    language: 'zh-CN', killChild: () => {},
    sink: {
      onSession: () => {}, onDelta: () => {}, onLog: () => {}, onAssistantMessage: () => {},
      onActivity: () => {}, onDone: () => {}, onError: () => {},
    },
  })
  for (const extra of [
    { api_error_status: 503 },
    { api_error_status: 400, parent_tool_use_id: 'child-tool' },
    { api_error_status: 400, session_id: 'different' },
    { api_error_status: 400, result: 'API Error: 400 invalid metadata; previous ' + thinkingMessage },
    { result: 'network failed, previous ' + thinkingMessage },
    { api_error_status: 400, result: 'API Error: 400 ' + JSON.stringify({
      type: 'error', error: { type: 'invalid_request_error', message: 'invalid model' }, note: thinkingMessage,
    }) },
  ]) {
    makeParser().handleLine(JSON.stringify({ type: 'result', is_error: true, result: thinkingMessage, ...extra }))
    assert.equal(await repairClaudeSessionForResume('old', () => file), 0, JSON.stringify(extra))
  }
  const parser = makeParser()
  parser.handleLine(JSON.stringify({ type: 'system', subtype: 'init', session_id: 'actual' }))
  parser.handleLine(JSON.stringify({ type: 'result', is_error: true, api_error_status: 400, result: thinkingMessage }))
  assert.equal(await repairClaudeSessionForResume('old', () => file), 0)
  assert.equal(fs.readFileSync(file, 'utf8'), original)
  assert.equal(await repairClaudeSessionForResume('actual', () => file), 1)
  assert.equal(fs.readFileSync(file, 'utf8').split('\n')[1], snapshot)
  fs.writeFileSync(file, original)
  assert.equal(await repairClaudeSessionForResume('actual', () => file), 0)
})

test('empty-thinking 400 is resumable and discards the pooled process', () => {
  assert.deepEqual(
    classifyProviderStreamErrorRecovery({ sessionId: 's-1' }, thinkingMessage),
    { recoverable: true, recoveryMode: 'resume-session' },
  )
  const request = {
    provider: 'claude', workspacePath: '.', model: 'claude-opus-5', reasoningEffort: 'max',
    thinkingEnabled: true, planMode: false, language: 'zh-CN', systemPrompt: '', modelPromptRules: [],
    crossProviderSkillReuseEnabled: true, prompt: 'test', attachments: [], sessionId: 's-1',
  } as ChatRequest
  let killed = 0
  createClaudeTurnParser({
    request,
    language: 'zh-CN',
    killChild: () => { killed += 1 },
    sink: {
      onSession: () => {}, onDelta: () => {}, onLog: () => {}, onAssistantMessage: () => {},
      onActivity: () => {}, onDone: () => {}, onError: () => {},
    },
  }).handleLine(JSON.stringify({
    type: 'result', subtype: 'success', is_error: true, api_error_status: 400, result: thinkingMessage,
  }))
  assert.equal(killed, 1)
})

// 2026-10-14 现场（server.log 2026-10-13T17:31:01Z，sessionId=cabe086e…）：同一条 400 停在终态没续传。
// 中转站 request id 是时间戳，`20261014013102819` 里含子串 `401`，被当成鉴权错 hint=switch-config，
// 分类器见到 switch-config 直接判不可恢复。必须走真实 parser（带 hint）才能复现。
const liveThinkingMessage =
  'API Error: 400 ***.***.***.***.thinking: each thinking block must contain thinking (request id: 20261014013102819-9f987d9b) (request id: 202610131731028054108368268d9d6zeqjffA7) (request id: 202610131731025571881078268d9d6shrlbwm9) (request id: 202610131731018717590168268d9d6CjTj1TwS)'

test('empty-thinking 400 whose relay request ids contain 401/403 is still resumable', () => {
  const request = {
    provider: 'claude', workspacePath: '.', model: 'claude-opus-5', reasoningEffort: 'max',
    thinkingEnabled: true, planMode: false, language: 'zh-CN', systemPrompt: '', modelPromptRules: [],
    crossProviderSkillReuseEnabled: true, prompt: 'test', attachments: [], sessionId: 's-1',
  } as ChatRequest
  const errors: Array<{ hint: unknown; recovery: unknown }> = []
  createClaudeTurnParser({
    request,
    language: 'zh-CN',
    killChild: () => {},
    sink: {
      onSession: () => {}, onDelta: () => {}, onLog: () => {}, onAssistantMessage: () => {},
      onActivity: () => {}, onDone: () => {},
      onError: (_m: string, hint?: unknown, recovery?: unknown) => errors.push({ hint, recovery }),
    },
  }).handleLine(JSON.stringify({
    type: 'result', subtype: 'success', is_error: true, api_error_status: 400, result: liveThinkingMessage,
  }))
  assert.equal(errors.length, 1)
  assert.equal(errors[0]!.hint, undefined)
  assert.deepEqual(errors[0]!.recovery, { recoverable: true, recoveryMode: 'resume-session' })
})

const previouslyRejectedMessage =
  'API Error: 400 This request was previously rejected by the upstream provider and will not be retried. Please revise the content.'

test('previously-rejected upstream 400 is resumable and discards the pooled process', () => {
  assert.deepEqual(
    classifyProviderStreamErrorRecovery({ sessionId: 's-1' }, previouslyRejectedMessage),
    { recoverable: true, recoveryMode: 'resume-session' },
  )
  const request = {
    provider: 'claude', workspacePath: '.', model: 'claude-opus-5', reasoningEffort: 'max',
    thinkingEnabled: true, planMode: false, language: 'zh-CN', systemPrompt: '', modelPromptRules: [],
    crossProviderSkillReuseEnabled: true, prompt: 'test', attachments: [], sessionId: 's-1',
  } as ChatRequest
  let killed = 0
  createClaudeTurnParser({
    request,
    language: 'zh-CN',
    killChild: () => { killed += 1 },
    sink: {
      onSession: () => {}, onDelta: () => {}, onLog: () => {}, onAssistantMessage: () => {},
      onActivity: () => {}, onDone: () => {}, onError: () => {},
    },
  }).handleLine(JSON.stringify({
    type: 'result', subtype: 'success', is_error: true, api_error_status: 400, result: previouslyRejectedMessage,
  }))
  assert.equal(killed, 1)
})

test('previously-rejected recovery can force a one-shot Claude process', () => {
  assert.equal(
    shouldUseClaudeKeepalive({ poolAvailable: true, cardId: 'card-1', forceSingleShot: true }),
    false,
  )
})

import assert from 'node:assert/strict'
import { after, describe, it } from 'node:test'
import fs from 'fs'
import path from 'path'
import os from 'os'
import { chatRequestSchema, forkSessionRequestSchema } from '../shared/schema.ts'
import * as forks from '../server/session-fork.ts'
import { getNativeTurnCompletion } from '../server/native-turn-completion.ts'

import {
  forkProviderSession,
  planClaudeSessionFork,
  planCodexSessionFork,
  planGeminiSessionFork,
} from '../server/session-fork.ts'

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'session-fork-test-'))

after(() => {
  fs.rmSync(tmpDir, { recursive: true, force: true })
})

const srcClaudeId = 'aaaaaaaa-0000-0000-0000-000000000001'
const newClaudeId = 'bbbbbbbb-0000-0000-0000-000000000002'

const claudeUserEntry = (options: {
  uuid: string
  text: string
  timestamp: string
  parentUuid?: string | null
}) =>
  JSON.stringify({
    parentUuid: options.parentUuid ?? null,
    isSidechain: false,
    type: 'user',
    message: { role: 'user', content: [{ type: 'text', text: options.text }] },
    uuid: options.uuid,
    timestamp: options.timestamp,
    sessionId: srcClaudeId,
    cwd: 'D:\\Git\\project',
  })

const claudeAssistantEntry = (options: { uuid: string; text: string; timestamp: string }) =>
  JSON.stringify({
    parentUuid: null,
    isSidechain: false,
    type: 'assistant',
    message: { role: 'assistant', content: [{ type: 'text', text: options.text }] },
    uuid: options.uuid,
    timestamp: options.timestamp,
    sessionId: srcClaudeId,
  })

const claudeToolResultEntry = (options: { uuid: string; text: string; timestamp: string }) =>
  JSON.stringify({
    parentUuid: null,
    isSidechain: false,
    type: 'user',
    message: {
      role: 'user',
      content: [{ type: 'tool_result', tool_use_id: 'tool-1', content: options.text }],
    },
    uuid: options.uuid,
    timestamp: options.timestamp,
    sessionId: srcClaudeId,
  })

const queueLine = JSON.stringify({
  type: 'queue-operation',
  operation: 'enqueue',
  timestamp: '2026-07-01T10:00:00.000Z',
  sessionId: srcClaudeId,
})

const unparseableLine = 'this is not json {'

it('failed Claude continuations fork at the actual tool progress, never at the earlier user prompt', async () => {
  const source = path.join(tmpDir, srcClaudeId + '.jsonl')
  const request = chatRequestSchema.parse({
    provider: 'claude', sessionId: srcClaudeId, workspacePath: tmpDir, prompt: '',
    model: 'claude-opus-5-6', recoverClaudeFailedTip: true,
  })
  assert.equal(request.recoverClaudeFailedTip, true)
  const entry = (row: object) => JSON.stringify({ sessionId: srcClaudeId, ...row })
  const failure = (id: string, parentUuid: string, status = 400) => entry({
    type: 'assistant', uuid: id, parentUuid, isApiErrorMessage: true, apiErrorStatus: status,
    message: { role: 'assistant', model: '<synthetic>', content: [{ type: 'text', text: 'API Error: ' + status }] },
  })
  const nudge = (uuid: string, parentUuid: string, text = 'Please continue.') => entry({
    type: 'user', promptSource: 'sdk', uuid, parentUuid, message: { role: 'user', content: [{ type: 'text', text }] },
  })
  const progress = [
    entry({ type: 'system', subtype: 'compact_boundary', uuid: 'c' }),
    entry({ type: 'user', uuid: 'summary', isCompactSummary: true, message: { role: 'user', content: 'summary' } }),
    entry({ type: 'assistant', uuid: 'work', message: { role: 'assistant', content: [{ type: 'tool_use', id: 'tool-1' }] } }),
    claudeToolResultEntry({ uuid: 'progress', text: 'completed edit', timestamp: '2026-12-22T05:06:00.000Z' }),
  ]
  const tail = [nudge('u1', 'progress'), failure('e1', 'u1'), queueLine, nudge('u2', 'e1'),
    entry({ type: 'attachment', attachment: { type: 'environment' }, parentUuid: 'u2', uuid: 'env' }),
    entry({ type: 'attachment', attachment: { type: 'mcp_instructions_delta' }, parentUuid: 'env', uuid: 'm' }),
    entry({ type: 'attachment', attachment: { type: 'instructions' }, parentUuid: 'm', uuid: 'rules' }),
    entry({ type: 'attachment', attachment: { type: 'todo_reminder' }, parentUuid: 'rules', uuid: 'r' }),
    entry({ type: 'api-request' }), entry({ type: 'mode', mode: 'normal' }), failure('e2', 'r')]
  const attempt = async (lines: string[]) => {
    const original = lines.join('\n') + '\n'
    fs.writeFileSync(source, original)
    const target = await forks.forkClaudeFailedContinuation(srcClaudeId, () => source)
    assert.equal(fs.readFileSync(source, 'utf8'), original)
    return target
  }
  const copied = await attempt([...progress, ...tail])
  assert.ok(copied && copied !== srcClaudeId)
  assert.deepEqual(fs.readFileSync(path.join(tmpDir, copied + '.jsonl'), 'utf8').trim().split('\n').map(s => JSON.parse(s)),
    progress.map(s => ({ ...JSON.parse(s), sessionId: copied })))
  for (const invalid of [
    tail.slice(0, 2), [...tail.slice(0, -1), failure('e2', 'r', 503)],
    [...tail, nudge('new', 'e2', 'new request')], [...tail, unparseableLine],
    [...tail.slice(0, -1), failure('e2', 'different-branch')],
    tail.map(s => s.replace('todo_reminder', 'task_notification')),
    [...tail.slice(0, 3), nudge('u2', 'e1', 'new instructions'), ...tail.slice(4)],
  ]) assert.equal(await attempt([...progress, ...invalid]), null)
})

const buildClaudeFixture = () =>
  [
    queueLine,
    claudeUserEntry({ uuid: 'u1', text: '第一个问题', timestamp: '2026-07-01T10:00:01.000Z' }),
    claudeAssistantEntry({ uuid: 'a1', text: '第一个回答', timestamp: '2026-07-01T10:00:30.000Z' }),
    claudeToolResultEntry({ uuid: 'tr1', text: '工具结果 第二个问题', timestamp: '2026-07-01T10:00:40.000Z' }),
    unparseableLine,
    claudeUserEntry({ uuid: 'u2', text: '第二个问题', timestamp: '2026-07-01T10:05:00.000Z' }),
    claudeAssistantEntry({ uuid: 'a2', text: '第二个回答', timestamp: '2026-07-01T10:05:30.000Z' }),
  ].join('\n') + '\n'

describe('planClaudeSessionFork', () => {
  it('truncates before the fork-point user turn and rewrites every session id', () => {
    const plan = planClaudeSessionFork(buildClaudeFixture(), {
      newSessionId: newClaudeId,
      forkPoint: { content: '第二个问题', createdAtMs: Date.parse('2026-07-01T10:04:58.000Z') },
    })

    assert.ok(plan)
    const lines = plan.trimEnd().split('\n')
    assert.equal(lines.length, 5)
    assert.ok(!plan.includes('第二个回答'))
    assert.ok(!plan.includes('"u2"'))
    assert.equal(lines[4], unparseableLine)
    for (const line of lines) {
      if (line === unparseableLine) continue
      const parsed = JSON.parse(line) as { sessionId?: string }
      assert.equal(parsed.sessionId, newClaudeId)
    }
    assert.ok(plan.includes('第一个问题'))
  })

  it('matches wrapped request prompts by containment', () => {
    const wrapped = claudeUserEntry({
      uuid: 'u2',
      text: '请在一个新的会话里继续这段对话。\n当前用户消息：\n第二个问题\n请基于上面的 transcript 回答。',
      timestamp: '2026-07-01T10:05:00.000Z',
    })
    const content =
      [
        queueLine,
        claudeUserEntry({ uuid: 'u1', text: '第一个问题', timestamp: '2026-07-01T10:00:01.000Z' }),
        claudeAssistantEntry({ uuid: 'a1', text: '第一个回答', timestamp: '2026-07-01T10:00:30.000Z' }),
        wrapped,
        claudeAssistantEntry({ uuid: 'a2', text: '第二个回答', timestamp: '2026-07-01T10:05:30.000Z' }),
      ].join('\n') + '\n'

    const plan = planClaudeSessionFork(content, {
      newSessionId: newClaudeId,
      forkPoint: { content: '第二个问题', createdAtMs: Date.parse('2026-07-01T10:04:59.000Z') },
    })

    assert.ok(plan)
    assert.ok(!plan.includes('"u2"'))
    assert.ok(plan.includes('第一个回答'))
  })

  it('prefers a timestamp-close wrapped turn over an earlier prefix match', () => {
    const content =
      [
        claudeUserEntry({ uuid: 'u1', text: '准备工作', timestamp: '2026-07-01T10:00:01.000Z' }),
        claudeAssistantEntry({ uuid: 'a1', text: '回答一', timestamp: '2026-07-01T10:00:30.000Z' }),
        claudeUserEntry({ uuid: 'u2', text: '继续处理另一个任务', timestamp: '2026-07-01T10:04:00.000Z' }),
        claudeAssistantEntry({ uuid: 'a2', text: '回答二', timestamp: '2026-07-01T10:04:30.000Z' }),
        claudeUserEntry({
          uuid: 'u3',
          text: 'Analyze this image:\n继续',
          timestamp: '2026-07-01T10:05:01.000Z',
        }),
      ].join('\n') + '\n'

    const plan = planClaudeSessionFork(content, {
      newSessionId: newClaudeId,
      forkPoint: { content: '继续', createdAtMs: Date.parse('2026-07-01T10:05:01.000Z') },
    })

    assert.ok(plan)
    assert.ok(plan.includes('继续处理另一个任务'), 'the earlier prefix turn must survive')
    assert.ok(plan.includes('回答二'), 'the earlier answered context must survive')
    assert.ok(!plan.includes('Analyze this image'), 'the timestamp-close wrapped turn is the cut')
  })
  it('prefers a timestamp-close wrapped turn over an earlier exact short prompt', () => {
    const content =
      [
        claudeUserEntry({ uuid: 'u1', text: '准备工作', timestamp: '2026-07-01T10:00:01.000Z' }),
        claudeAssistantEntry({ uuid: 'a1', text: '回答一', timestamp: '2026-07-01T10:00:30.000Z' }),
        claudeUserEntry({ uuid: 'u2', text: '继续', timestamp: '2026-07-01T10:04:00.000Z' }),
        claudeAssistantEntry({ uuid: 'a2', text: '回答二', timestamp: '2026-07-01T10:04:30.000Z' }),
        claudeUserEntry({
          uuid: 'u3',
          text: 'Analyze this image:\n继续',
          timestamp: '2026-07-01T10:05:01.000Z',
        }),
      ].join('\n') + '\n'

    const plan = planClaudeSessionFork(content, {
      newSessionId: newClaudeId,
      forkPoint: { content: '继续', createdAtMs: Date.parse('2026-07-01T10:05:01.000Z') },
    })

    assert.ok(plan)
    assert.ok(plan.includes('回答二'), 'the earlier exact turn was answered and must survive')
    assert.ok(!plan.includes('Analyze this image'), 'the timestamp-close wrapped turn is the cut')
  })
  it('prefers the timestamp-closest candidate when texts repeat', () => {
    const content =
      [
        claudeUserEntry({ uuid: 'u1', text: '重试', timestamp: '2026-07-01T10:00:01.000Z' }),
        claudeAssistantEntry({ uuid: 'a1', text: '回答一', timestamp: '2026-07-01T10:00:30.000Z' }),
        claudeUserEntry({ uuid: 'u2', text: '重试', timestamp: '2026-07-01T11:00:00.000Z' }),
        claudeAssistantEntry({ uuid: 'a2', text: '回答二', timestamp: '2026-07-01T11:00:30.000Z' }),
      ].join('\n') + '\n'

    const plan = planClaudeSessionFork(content, {
      newSessionId: newClaudeId,
      forkPoint: { content: '重试', createdAtMs: Date.parse('2026-07-01T10:59:58.000Z') },
    })

    assert.ok(plan)
    assert.ok(plan.includes('回答一'))
    assert.ok(!plan.includes('回答二'))
  })

  it('returns null when no user turn matches', () => {
    const plan = planClaudeSessionFork(buildClaudeFixture(), {
      newSessionId: newClaudeId,
      forkPoint: { content: '不存在的消息', createdAtMs: Date.parse('2026-07-01T10:05:00.000Z') },
    })
    assert.equal(plan, null)
  })

  it('returns null when the fork point is the first user turn (empty context)', () => {
    const plan = planClaudeSessionFork(buildClaudeFixture(), {
      newSessionId: newClaudeId,
      forkPoint: { content: '第一个问题', createdAtMs: Date.parse('2026-07-01T10:00:00.000Z') },
    })
    assert.equal(plan, null)
  })

  it('never treats tool_result user entries as fork candidates', () => {
    const plan = planClaudeSessionFork(buildClaudeFixture(), {
      newSessionId: newClaudeId,
      forkPoint: { content: '工具结果 第二个问题', createdAtMs: Date.parse('2026-07-01T10:00:41.000Z') },
    })
    assert.equal(plan, null)
  })

  it('rejects a containment match far outside the timestamp tolerance', () => {
    const plan = planClaudeSessionFork(buildClaudeFixture(), {
      newSessionId: newClaudeId,
      forkPoint: { content: '第二个问题', createdAtMs: Date.parse('2026-07-01T14:00:00.000Z') },
    })
    assert.equal(plan, null)
  })

  it('refuses a seeded-wrapper containment match from an earlier delivery', () => {
    // The seeded replay wrapper embeds the literal prompt ("当前用户消息：X"), so
    // containment also matches a wrapper written for an EARLIER delivery of the
    // same text. A wrapper is written within seconds of the turn it carries, so
    // a minutes-old containment hit is a different turn — cutting there would
    // drop the whole seeded transcript.
    const content =
      [
        claudeUserEntry({ uuid: 'u1', text: '第一个问题', timestamp: '2026-07-01T10:00:01.000Z' }),
        claudeAssistantEntry({ uuid: 'a1', text: '第一个回答', timestamp: '2026-07-01T10:00:30.000Z' }),
        claudeUserEntry({
          uuid: 'u2',
          text: '请在一个新的会话里继续这段对话。\n当前用户消息：\n赶紧实现',
          timestamp: '2026-07-01T10:05:00.000Z',
        }),
        claudeAssistantEntry({ uuid: 'a2', text: '第二个回答', timestamp: '2026-07-01T10:05:30.000Z' }),
      ].join('\n') + '\n'

    const plan = planClaudeSessionFork(content, {
      newSessionId: newClaudeId,
      // The real turn was sent ~5 minutes later and is not in this file yet.
      forkPoint: { content: '赶紧实现', createdAtMs: Date.parse('2026-07-01T10:09:50.000Z') },
    })

    assert.equal(plan, null)
  })

  it('trims turn-boundary companion lines left dangling before the cut', () => {
    // Real Claude CLI turn intake: the resumed turn writes queue-operation
    // lines carrying the prompt text plus isMeta/synthetic filler BEFORE the
    // real user entry; none of that belongs to the forked context.
    const enqueueLine = JSON.stringify({
      type: 'queue-operation',
      operation: 'enqueue',
      timestamp: '2026-07-01T10:04:59.000Z',
      sessionId: srcClaudeId,
      content: '第二个问题',
    })
    const dequeueLine = JSON.stringify({
      type: 'queue-operation',
      operation: 'dequeue',
      timestamp: '2026-07-01T10:04:59.100Z',
      sessionId: srcClaudeId,
    })
    const metaUserLine = JSON.stringify({
      parentUuid: 'a1',
      isSidechain: false,
      isMeta: true,
      type: 'user',
      message: { role: 'user', content: [{ type: 'text', text: 'Continue from where you left off.' }] },
      uuid: 'meta-1',
      timestamp: '2026-07-01T10:04:59.200Z',
      sessionId: srcClaudeId,
    })
    const syntheticAssistantLine = JSON.stringify({
      parentUuid: 'meta-1',
      isSidechain: false,
      type: 'assistant',
      message: { model: '<synthetic>', role: 'assistant', content: [] },
      uuid: 'synth-1',
      timestamp: '2026-07-01T10:04:59.300Z',
      sessionId: srcClaudeId,
    })
    const content =
      [
        claudeUserEntry({ uuid: 'u1', text: '第一个问题', timestamp: '2026-07-01T10:00:01.000Z' }),
        claudeAssistantEntry({ uuid: 'a1', text: '第一个回答', timestamp: '2026-07-01T10:00:30.000Z' }),
        enqueueLine,
        dequeueLine,
        metaUserLine,
        syntheticAssistantLine,
        claudeUserEntry({ uuid: 'u2', text: '第二个问题', timestamp: '2026-07-01T10:05:00.000Z' }),
        claudeAssistantEntry({ uuid: 'a2', text: '第二个回答', timestamp: '2026-07-01T10:05:30.000Z' }),
      ].join('\n') + '\n'

    const plan = planClaudeSessionFork(content, {
      newSessionId: newClaudeId,
      forkPoint: { content: '第二个问题', createdAtMs: Date.parse('2026-07-01T10:04:58.000Z') },
    })

    assert.ok(plan)
    assert.ok(!plan.includes('queue-operation'), 'queue-operation residue must be trimmed')
    assert.ok(!plan.includes('Continue from where you left off.'), 'isMeta filler must be trimmed')
    assert.ok(!plan.includes('<synthetic>'), 'synthetic assistant filler must be trimmed')
    assert.ok(plan.includes('第一个回答'), 'real context must survive the trim')
  })
})

const srcCodexId = '019f0000-0000-7000-8000-000000000001'
const newCodexId = '019f0000-0000-7000-8000-000000000002'

const codexMetaLine = JSON.stringify({
  timestamp: '2026-07-01T10:00:00.000Z',
  type: 'session_meta',
  payload: { id: srcCodexId, cwd: 'D:\\Git\\project', originator: 'chill-vibe' },
})

const codexUserLine = (text: string, timestamp: string) =>
  JSON.stringify({
    timestamp,
    type: 'response_item',
    payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text }] },
  })

const codexAssistantLine = (text: string, timestamp: string) =>
  JSON.stringify({
    timestamp,
    type: 'response_item',
    payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text }] },
  })

const buildCodexFixture = () =>
  [
    codexMetaLine,
    codexUserLine('<environment_context>\n  <cwd>D:\\Git\\project</cwd>\n</environment_context>', '2026-07-01T10:00:01.000Z'),
    codexUserLine('问题一', '2026-07-01T10:00:02.000Z'),
    codexAssistantLine('回答一', '2026-07-01T10:00:30.000Z'),
    codexUserLine('问题二', '2026-07-01T10:05:00.000Z'),
    codexAssistantLine('回答二', '2026-07-01T10:05:30.000Z'),
  ].join('\n') + '\n'

describe('inclusive assistant boundary for completed loop runs', () => {
  const assistant = (content: string) => ({
    newSessionId: newCodexId,
    forkPoint: { content, afterAssistant: true as const, createdAtMs: Date.parse('2026-07-01T10:00:29.000Z') },
  })
  it('keeps the answer and excludes later input, including when the answer was the last turn', () => {
    const claude = planClaudeSessionFork(buildClaudeFixture(), assistant('第一个回答'))
    assert.ok(claude && claude.includes('第一个回答'))
    assert.ok(!claude.includes('第二个问题'))
    const codex = planCodexSessionFork(buildCodexFixture(), assistant('回答一'))
    assert.ok(codex && codex.includes('回答一'))
    assert.ok(!codex.includes('问题二'))
    assert.ok(planCodexSessionFork(buildCodexFixture(), assistant('回答二'))?.includes('回答二'))
    const gemini = JSON.stringify({ sessionId: 'old', messages: [
      { type: 'user', content: 'ask' }, { type: 'gemini', content: [{ text: 'reply' }] },
      { type: 'user', content: 'later', timestamp: '2026-07-01T10:00:20.000Z' },
    ] })
    const plan = planGeminiSessionFork(gemini, assistant('reply'))
    assert.ok(plan && plan.includes('reply'))
    assert.ok(!plan.includes('later'))
    assert.equal(planGeminiSessionFork(gemini, assistant('missing')), null)
  })
  it('does not guess from user text, ambiguous answers or partial matches', () => {
    assert.equal(planClaudeSessionFork(buildClaudeFixture(), assistant('第二个问题')), null)
    assert.equal(planCodexSessionFork(buildCodexFixture(), assistant('回答')), null)
    assert.equal(planCodexSessionFork(buildCodexFixture().replace('回答二', '回答一'), assistant('回答一')), null)
  })
  it('passes the new boundary through the bridge schema and writes a separate native session', async () => {
    const folder = fs.mkdtempSync(path.join(tmpDir, 'loop-'))
    const file = path.join(folder, 'rollout-2026-07-01T10-00-00-' + srcCodexId + '.jsonl')
    fs.writeFileSync(file, buildCodexFixture())
    const request = forkSessionRequestSchema.parse({
      provider: 'codex', workspacePath: folder, sessionId: srcCodexId,
      forkPoint: { content: '回答一', afterAssistant: true, createdAt: '2026-07-01T10:00:29.000Z' },
    })
    const id = await forkProviderSession(request, { findCodexRolloutFile: () => file })
    assert.ok(id && id !== srcCodexId)
    assert.equal(fs.readFileSync(file, 'utf8'), buildCodexFixture())
    const fork = fs.readFileSync(file.replace(srcCodexId, id), 'utf8')
    assert.ok(fork.includes(id) && fork.includes('回答一') && !fork.includes('问题二'))
  })
})

describe('planCodexSessionFork', () => {
  it('rewrites both modern metadata IDs while preserving every retained history line', () => {
    const metadata = JSON.parse(codexMetaLine)
    metadata.payload.session_id = srcCodexId
    metadata.payload.source = 'vscode'
    const toolLines = [
      JSON.stringify({ type: 'response_item', payload: {
        type: 'function_call', name: 'exec_command', call_id: 'call-original',
        arguments: JSON.stringify({ cmd: `echo ${srcCodexId}` }),
      } }),
      JSON.stringify({ type: 'response_item', payload: {
        type: 'function_call_output', call_id: 'call-original', output: srcCodexId,
      } }),
    ]
    const originalLines = buildCodexFixture().trimEnd().split('\n')
    originalLines[0] = JSON.stringify(metadata)
    originalLines.splice(3, 0, ...toolLines)
    const source = originalLines.join('\n') + '\n'
    const plan = planCodexSessionFork(source, {
      newSessionId: newCodexId,
      forkPoint: { content: '问题二', createdAtMs: Date.parse('2026-07-01T10:05:00.000Z') },
    })

    assert.ok(plan)
    const copiedLines = plan.trimEnd().split('\n')
    assert.deepEqual(JSON.parse(copiedLines[0]!), {
      ...metadata, payload: { ...metadata.payload, id: newCodexId, session_id: newCodexId },
    })
    assert.deepEqual(copiedLines.slice(1), originalLines.slice(1, 6))
    assert.equal(originalLines.join('\n') + '\n', source)
  })

  it('keeps legacy metadata without adding a session_id field', () => {
    const plan = planCodexSessionFork(buildCodexFixture(), {
      newSessionId: newCodexId,
      forkPoint: { content: '问题二' },
    })
    assert.ok(plan)
    const metadata = JSON.parse(plan.split('\n')[0]!)
    assert.equal(metadata.payload.id, newCodexId)
    assert.equal(Object.hasOwn(metadata.payload, 'session_id'), false)
  })

  it('normalizes every retained metadata record, including already inconsistent aliases', () => {
    const lines = buildCodexFixture().trimEnd().split('\n')
    const modern = JSON.parse(codexMetaLine)
    modern.payload.session_id = 'older-parent-session'
    lines[0] = JSON.stringify(modern)
    lines.splice(3, 0, JSON.stringify({ ...modern, timestamp: '2026-07-01T10:00:29.000Z' }))
    const plan = planCodexSessionFork(lines.join('\n') + '\n', {
      newSessionId: newCodexId,
      forkPoint: { content: '回答一', afterAssistant: true },
    })
    assert.ok(plan)
    const metadata = plan.trimEnd().split('\n').map(line => JSON.parse(line))
      .filter(entry => entry.type === 'session_meta')
    assert.equal(metadata.length, 2)
    for (const entry of metadata) {
      assert.equal(entry.payload.id, newCodexId)
      assert.equal(entry.payload.session_id, newCodexId)
    }
  })

  for (const newSessionId of ['', '   ', srcCodexId]) {
    it(`refuses an empty or reused fork identity ${JSON.stringify(newSessionId)}`, () => {
      assert.equal(planCodexSessionFork(buildCodexFixture(), {
        newSessionId, forkPoint: { content: '问题二' },
      }), null)
    })
  }

  it('rewrites the session_meta id and truncates before the fork point', () => {
    const plan = planCodexSessionFork(buildCodexFixture(), {
      newSessionId: newCodexId,
      forkPoint: { content: '问题二', createdAtMs: Date.parse('2026-07-01T10:04:58.000Z') },
    })

    assert.ok(plan)
    const lines = plan.trimEnd().split('\n')
    const meta = JSON.parse(lines[0]!) as { payload?: { id?: string } }
    assert.equal(meta.payload?.id, newCodexId)
    assert.ok(plan.includes('问题一'))
    assert.ok(plan.includes('回答一'))
    assert.ok(!plan.includes('问题二'))
    assert.ok(!plan.includes('回答二'))
  })

  it('ignores environment_context entries for empty-content fork points', () => {
    const plan = planCodexSessionFork(buildCodexFixture(), {
      newSessionId: newCodexId,
      forkPoint: { content: '', createdAtMs: Date.parse('2026-07-01T10:04:59.000Z') },
    })

    assert.ok(plan)
    assert.ok(!plan.includes('问题二'))
    assert.ok(plan.includes('回答一'))
  })

  it('trims dangling turn_context and event_msg lines before the cut', () => {
    // Real Codex rollouts write turn_context + event_msg task_started for the
    // new turn BEFORE the user response_item; the fork must not keep them.
    const turnContextLine = JSON.stringify({
      timestamp: '2026-07-01T10:04:59.000Z',
      type: 'turn_context',
      payload: { cwd: 'D:\\Git\\project' },
    })
    const taskStartedLine = JSON.stringify({
      timestamp: '2026-07-01T10:04:59.100Z',
      type: 'event_msg',
      payload: { type: 'task_started' },
    })
    const content =
      [
        codexMetaLine,
        codexUserLine('问题一', '2026-07-01T10:00:02.000Z'),
        codexAssistantLine('回答一', '2026-07-01T10:00:30.000Z'),
        turnContextLine,
        taskStartedLine,
        codexUserLine('问题二', '2026-07-01T10:05:00.000Z'),
        codexAssistantLine('回答二', '2026-07-01T10:05:30.000Z'),
      ].join('\n') + '\n'

    const plan = planCodexSessionFork(content, {
      newSessionId: newCodexId,
      forkPoint: { content: '问题二', createdAtMs: Date.parse('2026-07-01T10:04:58.000Z') },
    })

    assert.ok(plan)
    assert.ok(!plan.includes('turn_context'), 'dangling turn_context must be trimmed')
    assert.ok(!plan.includes('task_started'), 'dangling event_msg must be trimmed')
    assert.ok(plan.includes('回答一'))
  })

  it('trims duplicate fork-point deliveries left by CLI-level retries', () => {
    // A failed turn can be retried by the CLI/host several times, writing the
    // same user prompt repeatedly; the fork must cut before the FIRST delivery,
    // not just the timestamp-closest one.
    const taskStarted = (timestamp: string) =>
      JSON.stringify({ timestamp, type: 'event_msg', payload: { type: 'task_started' } })
    const turnContext = (timestamp: string) =>
      JSON.stringify({ timestamp, type: 'turn_context', payload: {} })
    const content =
      [
        codexMetaLine,
        codexUserLine('问题一', '2026-07-01T10:00:02.000Z'),
        codexAssistantLine('回答一', '2026-07-01T10:00:30.000Z'),
        turnContext('2026-07-01T10:04:59.000Z'),
        taskStarted('2026-07-01T10:04:59.100Z'),
        codexUserLine('问题二', '2026-07-01T10:05:00.000Z'),
        taskStarted('2026-07-01T10:05:20.000Z'),
        turnContext('2026-07-01T10:05:20.100Z'),
        codexUserLine('问题二', '2026-07-01T10:05:21.000Z'),
        taskStarted('2026-07-01T10:05:40.000Z'),
        turnContext('2026-07-01T10:05:40.100Z'),
        codexUserLine('问题二', '2026-07-01T10:05:41.000Z'),
      ].join('\n') + '\n'

    const plan = planCodexSessionFork(content, {
      newSessionId: newCodexId,
      forkPoint: { content: '问题二', createdAtMs: Date.parse('2026-07-01T10:05:40.000Z') },
    })

    assert.ok(plan)
    assert.ok(!plan.includes('问题二'), 'every duplicate delivery must be cut')
    assert.ok(!plan.includes('turn_context'))
    assert.ok(plan.includes('回答一'))
  })

  it('rolls a poisoned retry tail back to the complete turn before its original prompt', () => {
    const responseItemLine = (timestamp: string, payload: Record<string, unknown>) =>
      JSON.stringify({ timestamp, type: 'response_item', payload })
    const eventLine = (timestamp: string, payload: Record<string, unknown>) =>
      JSON.stringify({ timestamp, type: 'event_msg', payload })
    const turnContextLine = (timestamp: string, turnId: string) =>
      JSON.stringify({ timestamp, type: 'turn_context', payload: { turn_id: turnId } })
    const taskStartedLine = (timestamp: string, turnId: string) =>
      eventLine(timestamp, { type: 'task_started', turn_id: turnId })

    const completeTurnALines = [
      taskStartedLine('2026-07-01T10:00:01.000Z', 'turn-a'),
      turnContextLine('2026-07-01T10:00:01.100Z', 'turn-a'),
      codexUserLine('完整回合 A', '2026-07-01T10:00:02.000Z'),
      eventLine('2026-07-01T10:00:02.100Z', {
        type: 'user_message',
        message: '完整回合 A',
      }),
      responseItemLine('2026-07-01T10:00:05.000Z', {
        type: 'reasoning',
        id: 'reasoning-a',
        encrypted_content: 'encrypted-reasoning-a',
      }),
      responseItemLine('2026-07-01T10:00:10.000Z', {
        type: 'custom_tool_call',
        id: 'tool-a',
        call_id: 'call-a',
        name: 'shell_command',
        input: '{"command":"verify-a"}',
      }),
      responseItemLine('2026-07-01T10:00:11.000Z', {
        type: 'custom_tool_call_output',
        call_id: 'call-a',
        output: 'tool-output-a',
      }),
      codexAssistantLine('完整回答 A', '2026-07-01T10:00:30.000Z'),
    ]

    const failedTurnB = '失败回合 B 原始请求'
    const poisonedTailLines = [
      taskStartedLine('2026-07-01T10:04:59.000Z', 'turn-b'),
      turnContextLine('2026-07-01T10:04:59.100Z', 'turn-b'),
      codexUserLine(failedTurnB, '2026-07-01T10:05:00.000Z'),
      eventLine('2026-07-01T10:05:00.100Z', {
        type: 'user_message',
        message: failedTurnB,
      }),
      responseItemLine('2026-07-01T10:05:05.000Z', {
        type: 'reasoning',
        id: 'reasoning-b-residue',
        encrypted_content: 'encrypted-reasoning-b-residue',
      }),
      responseItemLine('2026-07-01T10:05:10.000Z', {
        type: 'custom_tool_call',
        id: 'tool-b-residue',
        call_id: 'call-b-residue',
        name: 'shell_command',
        input: '{"command":"partial-b"}',
      }),
      responseItemLine('2026-07-01T10:05:11.000Z', {
        type: 'custom_tool_call_output',
        call_id: 'call-b-residue',
        output: 'tool-output-b-residue',
      }),
      taskStartedLine('2026-07-01T10:06:00.000Z', 'continue-1'),
      turnContextLine('2026-07-01T10:06:00.100Z', 'continue-1'),
      codexUserLine('Please continue.', '2026-07-01T10:06:01.000Z'),
      responseItemLine('2026-07-01T10:06:05.000Z', {
        type: 'reasoning',
        id: 'reasoning-continue-1',
        encrypted_content: 'encrypted-continue-1',
      }),
      taskStartedLine('2026-07-01T10:07:00.000Z', 'continue-2'),
      turnContextLine('2026-07-01T10:07:00.100Z', 'continue-2'),
      codexUserLine('Please continue.', '2026-07-01T10:07:01.000Z'),
      responseItemLine('2026-07-01T10:07:05.000Z', {
        type: 'reasoning',
        id: 'reasoning-continue-2',
        encrypted_content: 'encrypted-continue-2',
      }),
      taskStartedLine('2026-07-01T10:08:00.000Z', 'continue-3'),
      turnContextLine('2026-07-01T10:08:00.100Z', 'continue-3'),
      codexUserLine('Please continue.', '2026-07-01T10:08:01.000Z'),
      responseItemLine('2026-07-01T10:08:05.000Z', {
        type: 'reasoning',
        id: 'reasoning-continue-3',
        encrypted_content: 'encrypted-continue-3',
      }),
    ]
    const content = [codexMetaLine, ...completeTurnALines, ...poisonedTailLines].join('\n') + '\n'

    const plan = planCodexSessionFork(content, {
      newSessionId: newCodexId,
      forkPoint: {
        content: failedTurnB,
        createdAtMs: Date.parse('2026-07-01T10:04:58.000Z'),
      },
    })

    assert.ok(plan)
    const forkedLines = plan.trimEnd().split('\n')
    const meta = JSON.parse(forkedLines[0]!) as { payload?: { id?: string } }
    assert.equal(meta.payload?.id, newCodexId)
    assert.deepEqual(
      forkedLines.slice(1),
      completeTurnALines,
      'the complete native records for turn A must be preserved byte-for-byte',
    )
    assert.ok(!plan.includes(failedTurnB), 'the unfinished original turn must be rolled back')
    assert.ok(!plan.includes('reasoning-b-residue'), 'failed-turn reasoning residue must be removed')
    assert.ok(!plan.includes('tool-output-b-residue'), 'failed-turn tool residue must be removed')
    assert.ok(!plan.includes('Please continue.'), 'every automatic continuation must be removed')
  })

  it('refuses a stale seeded-wrapper containment match instead of gutting the transcript', () => {
    // 07-31 AniBazaar regression: the card was seeded ("请在一个新的会话里继续这段
    // 对话…当前用户消息：赶紧实现"), the turn dropped, and stream recovery forked
    // with forkPoint.content = "赶紧实现". Containment matched the wrapper written
    // 4m44s earlier, the cut landed before it, and the resumed session carried
    // nothing but AGENTS.md — the model answered "上下文里只有仓库规则".
    const content =
      [
        codexMetaLine,
        codexUserLine(
          '# AGENTS.md instructions for D:\\Git\\project\n\n<INSTRUCTIONS>\n仓库规则\n</INSTRUCTIONS>',
          '2026-07-01T10:00:01.000Z',
        ),
        codexUserLine(
          '请在一个新的会话里继续这段对话。\n把下面的 transcript 当作这次回复的已有上下文。\n\n已有 transcript：\n用户:\n冰冻特效目前太差了\n\n当前用户消息：\n赶紧实现',
          '2026-07-01T10:00:02.000Z',
        ),
        codexAssistantLine('我先把需要的文件读全', '2026-07-01T10:01:00.000Z'),
      ].join('\n') + '\n'

    const plan = planCodexSessionFork(content, {
      newSessionId: newCodexId,
      forkPoint: { content: '赶紧实现', createdAtMs: Date.parse('2026-07-01T10:04:46.000Z') },
    })

    assert.equal(plan, null)
  })

  it('keeps a seeded wrapper that produced real answers when the cut lands on the reissued turn', () => {
    // Counterpart to the stale-wrapper refusal: once the real turn IS in the
    // file, the cut must land on it (direct match) and the duplicate-delivery
    // walk must stop at the wrapper's assistant reply instead of eating the
    // wrapper and everything before it.
    const turnContextLine = JSON.stringify({
      timestamp: '2026-07-01T10:05:00.000Z',
      type: 'turn_context',
      payload: { cwd: 'D:\\Git\\project' },
    })
    const content =
      [
        codexMetaLine,
        codexUserLine(
          '# AGENTS.md instructions for D:\\Git\\project\n\n<INSTRUCTIONS>\n仓库规则\n</INSTRUCTIONS>',
          '2026-07-01T10:00:01.000Z',
        ),
        codexUserLine('第一个真需求', '2026-07-01T10:00:02.000Z'),
        codexAssistantLine('回答一', '2026-07-01T10:00:30.000Z'),
        codexUserLine(
          '请在一个新的会话里继续这段对话。\n\n当前用户消息：\n赶紧实现',
          '2026-07-01T10:01:00.000Z',
        ),
        codexAssistantLine('回答二', '2026-07-01T10:01:30.000Z'),
        turnContextLine,
        codexUserLine('赶紧实现', '2026-07-01T10:05:01.000Z'),
      ].join('\n') + '\n'

    const plan = planCodexSessionFork(content, {
      newSessionId: newCodexId,
      forkPoint: { content: '赶紧实现', createdAtMs: Date.parse('2026-07-01T10:05:01.000Z') },
    })

    assert.ok(plan)
    assert.ok(plan.includes('第一个真需求'), 'earliest real request must survive')
    assert.ok(plan.includes('回答二'), 'the wrapper turn answered, so it is real history')
    assert.ok(plan.includes('当前用户消息'), 'the answered wrapper itself must survive')
    assert.ok(!plan.includes('turn_context'), 'boundary residue must still be trimmed')
    assert.equal(
      plan.split('赶紧实现').length - 1,
      1,
      'only the wrapper copy remains; the reissued turn is cut',
    )
  })

  it('refuses a fork whose surviving context is only injected instructions', () => {
    // AGENTS.md arrives as a user-role response_item, so it can satisfy the
    // "some earlier user turn survives" guard on its own. A fork that keeps
    // only repo rules carries no conversation and must fall back to seeding.
    const content =
      [
        codexMetaLine,
        codexUserLine(
          '# AGENTS.md instructions for D:\\Git\\project\n\n<INSTRUCTIONS>\n仓库规则\n</INSTRUCTIONS>',
          '2026-07-01T10:00:01.000Z',
        ),
        codexUserLine('第一个真需求', '2026-07-01T10:00:02.000Z'),
        codexAssistantLine('好的', '2026-07-01T10:00:30.000Z'),
      ].join('\n') + '\n'

    const plan = planCodexSessionFork(content, {
      newSessionId: newCodexId,
      forkPoint: { content: '第一个真需求', createdAtMs: Date.parse('2026-07-01T10:00:02.000Z') },
    })

    assert.equal(plan, null)
  })

  it('returns null when the rollout has no session_meta line', () => {
    const content = buildCodexFixture().split('\n').slice(1).join('\n')
    const plan = planCodexSessionFork(content, {
      newSessionId: newCodexId,
      forkPoint: { content: '问题二', createdAtMs: Date.parse('2026-07-01T10:04:58.000Z') },
    })
    assert.equal(plan, null)
  })
})

describe('forkProviderSession', () => {
  for (const provider of ['claude','gemini'] as const) {
    it('forks only inside the selected ' + provider + ' account', async () => {
      const previous = process.env.CHILL_VIBE_DATA_DIR
      process.env.CHILL_VIBE_DATA_DIR = tmpDir
      try {
        const id = provider+'-account-'+crypto.randomUUID()
        const dir = path.join(tmpDir,provider+'-accounts',id,provider === 'claude' ? 'projects/work' : '.gemini/tmp/work/chats')
        fs.mkdirSync(dir,{recursive:true})
        if (provider === 'claude') fs.writeFileSync(path.join(dir,srcClaudeId+'.jsonl'),buildClaudeFixture())
        else fs.writeFileSync(path.join(dir,'session-test-aaaaaaaa.json'),JSON.stringify({sessionId:srcClaudeId,messages:[
          {type:'user',content:'第一个问题'},{type:'gemini',content:'回答'},{type:'user',content:'第二个问题'},
        ]}))
        const req = forkSessionRequestSchema.parse({ provider, accountId:id, workspacePath:tmpDir,
          sessionId:srcClaudeId, forkPoint:{content:'第二个问题'} })
        assert.ok(await forkProviderSession(req))
        assert.equal(fs.readdirSync(dir).length,2)
        assert.equal(await forkProviderSession({...req,accountId:provider+'-account-'+crypto.randomUUID()}),null)
      } finally {
        if (previous === undefined) delete process.env.CHILL_VIBE_DATA_DIR
        else process.env.CHILL_VIBE_DATA_DIR = previous
      }
    })
  }
  it('forks and checks completion only under the selected Codex login even for colliding session IDs', async () => {
    const previous = process.env.CHILL_VIBE_DATA_DIR
    process.env.CHILL_VIBE_DATA_DIR = tmpDir
    try {
      const ids = ['codex-account-' + crypto.randomUUID(), 'codex-account-' + crypto.randomUUID()]
      const dirs = ids.map(id => path.join(tmpDir,'codex-accounts',id,'sessions','2026','07','01'))
      for (const [index,dir] of dirs.entries()) {
        fs.mkdirSync(dir,{recursive:true})
        const last = {type:'event_msg',payload:{type:index ? 'task_started' : 'task_complete'}}
        fs.writeFileSync(path.join(dir,'rollout-day-'+srcCodexId+'.jsonl'),buildCodexFixture()+'\n'+JSON.stringify(last))
      }
      const req = forkSessionRequestSchema.parse({
        provider:'codex',workspacePath:tmpDir,sessionId:srcCodexId,accountId:ids[0],
        forkPoint:{content:'问题二',createdAt:'2026-07-01T10:04:58.000Z'},
      })
      assert.ok(await forkProviderSession(req))
      assert.deepEqual(dirs.map(dir => fs.readdirSync(dir).length),[2,1])
      assert.equal(await getNativeTurnCompletion('codex',srcCodexId,ids[0]),'completed')
      assert.equal(await getNativeTurnCompletion('codex',srcCodexId,ids[1]),'incomplete')
    } finally {
      if (previous === undefined) delete process.env.CHILL_VIBE_DATA_DIR
      else process.env.CHILL_VIBE_DATA_DIR = previous
    }
  })

  it('reports an identity-validation failure before writing and preserves the source', async (context) => {
    const folder = fs.mkdtempSync(path.join(tmpDir, 'codex-invalid-identity-'))
    const sourcePath = path.join(folder, `rollout-test-${srcCodexId}.jsonl`)
    const source = buildCodexFixture().replace(
      codexMetaLine + '\n', codexMetaLine + '\n' + JSON.stringify({ type: 'session_meta', payload: null }) + '\n',
    )
    fs.writeFileSync(sourcePath, source)
    const warnings = context.mock.method(console, 'warn', () => {})
    const id = await forkProviderSession({
      provider: 'codex', workspacePath: folder, sessionId: srcCodexId,
      forkPoint: { content: '问题二' },
    }, { findCodexRolloutFile: () => sourcePath })
    assert.equal(id, null)
    assert.deepEqual(fs.readdirSync(folder), [path.basename(sourcePath)])
    assert.equal(fs.readFileSync(sourcePath, 'utf8'), source)
    assert.equal(warnings.mock.callCount(), 1)
    assert.match(String(warnings.mock.calls[0]?.arguments[1]), /metadata IDs conflict/)
  })

  it('never overwrites an existing Codex rollout if a generated filename collides', async (context) => {
    const folder = fs.mkdtempSync(path.join(tmpDir, 'codex-collision-'))
    const sourcePath = path.join(folder, `rollout-test-${srcCodexId}.jsonl`)
    const destination = path.join(folder, `rollout-test-${newCodexId}.jsonl`)
    const source = buildCodexFixture()
    fs.writeFileSync(sourcePath, source)
    fs.writeFileSync(destination, 'existing conversation')
    context.mock.method(crypto, 'randomUUID', () => newCodexId)
    const warnings = context.mock.method(console, 'warn', () => {})
    const id = await forkProviderSession({
      provider: 'codex', workspacePath: folder, sessionId: srcCodexId,
      forkPoint: { content: '问题二' },
    }, { findCodexRolloutFile: () => sourcePath })
    assert.equal(id, null)
    assert.equal(fs.readFileSync(sourcePath, 'utf8'), source)
    assert.equal(fs.readFileSync(destination, 'utf8'), 'existing conversation')
    assert.equal(warnings.mock.callCount(), 1)
  })

  for (const modern of [false, true]) {
    it(`safely forks ${modern ? 'modern' : 'legacy'} Codex files repeatedly at both boundaries`, async () => {
      const folder = fs.mkdtempSync(path.join(tmpDir, 'codex-identities-'))
      const sourcePath = path.join(folder, `rollout-2026-07-01T10-00-00-${srcCodexId}.jsonl`)
      const lines = buildCodexFixture().trimEnd().split('\n')
      const meta = JSON.parse(lines[0]!)
      if (modern) meta.payload.session_id = srcCodexId
      lines[0] = JSON.stringify(meta)
      const source = lines.join('\n') + '\n'
      fs.writeFileSync(sourcePath, source, 'utf8')
      const snapshots = new Map([[sourcePath, source]])
      const ids = new Set([srcCodexId])
      const copy = async (parentPath: string, parentId: string, afterAssistant: boolean) => {
        const id = await forkProviderSession({
          provider: 'codex', workspacePath: folder, sessionId: parentId,
          forkPoint: afterAssistant
            ? { content: '回答一', afterAssistant: true }
            : { content: '问题二' },
        }, { findCodexRolloutFile: () => parentPath })
        assert.ok(id)
        assert.equal(ids.has(id), false)
        ids.add(id)
        const file = path.join(folder, `rollout-2026-07-01T10-00-00-${id}.jsonl`)
        const content = fs.readFileSync(file, 'utf8')
        const payload = JSON.parse(content.split('\n')[0]!).payload
        assert.equal(payload.id, id)
        assert.equal(payload.session_id, modern ? id : undefined)
        assert.deepEqual(content.trimEnd().split('\n').slice(1), lines.slice(1, 4))
        for (const [oldPath, oldContent] of snapshots) {
          assert.equal(fs.readFileSync(oldPath, 'utf8'), oldContent)
        }
        snapshots.set(file, content)
        return { id, file }
      }
      const first = await copy(sourcePath, srcCodexId, false)
      await copy(sourcePath, srcCodexId, true)
      await copy(first.file, first.id, true)
      assert.equal(fs.readdirSync(folder).length, 4)
    })
  }

  it('forks a Claude session file next to the source without touching it', async () => {
    const projectDir = path.join(tmpDir, 'claude-project')
    fs.mkdirSync(projectDir, { recursive: true })
    const sourcePath = path.join(projectDir, `${srcClaudeId}.jsonl`)
    const sourceContent = buildClaudeFixture()
    fs.writeFileSync(sourcePath, sourceContent, 'utf8')

    const forkedId = await forkProviderSession(
      {
        provider: 'claude',
        workspacePath: 'D:\\Git\\project',
        sessionId: srcClaudeId,
        forkPoint: { content: '第二个问题', createdAt: '2026-07-01T10:04:58.000Z' },
      },
      { findClaudeSessionFile: () => sourcePath },
    )

    assert.ok(forkedId)
    assert.notEqual(forkedId, srcClaudeId)
    const forkedPath = path.join(projectDir, `${forkedId}.jsonl`)
    assert.ok(fs.existsSync(forkedPath))
    const forkedContent = fs.readFileSync(forkedPath, 'utf8')
    assert.ok(forkedContent.includes('第一个问题'))
    assert.ok(!forkedContent.includes('第二个回答'))
    assert.equal(fs.readFileSync(sourcePath, 'utf8'), sourceContent)
  })

  it('forks a Codex rollout with the new id in the filename and meta line', async () => {
    const dayDir = path.join(tmpDir, 'codex-sessions', '2026', '07', '01')
    fs.mkdirSync(dayDir, { recursive: true })
    const sourcePath = path.join(dayDir, `rollout-2026-07-01T10-00-00-${srcCodexId}.jsonl`)
    const sourceContent = buildCodexFixture()
    fs.writeFileSync(sourcePath, sourceContent, 'utf8')

    const forkedId = await forkProviderSession(
      {
        provider: 'codex',
        workspacePath: 'D:\\Git\\project',
        sessionId: srcCodexId,
        forkPoint: { content: '问题二', createdAt: '2026-07-01T10:04:58.000Z' },
      },
      { findCodexRolloutFile: () => sourcePath },
    )

    assert.ok(forkedId)
    assert.notEqual(forkedId, srcCodexId)
    const forkedPath = path.join(dayDir, `rollout-2026-07-01T10-00-00-${forkedId}.jsonl`)
    assert.ok(fs.existsSync(forkedPath))
    const forkedContent = fs.readFileSync(forkedPath, 'utf8')
    const meta = JSON.parse(forkedContent.split('\n')[0]!) as { payload?: { id?: string } }
    assert.equal(meta.payload?.id, forkedId)
    assert.ok(!forkedContent.includes('问题二'))
    assert.equal(fs.readFileSync(sourcePath, 'utf8'), sourceContent)
  })

  it('returns null when the source session file cannot be found', async () => {
    const forkedId = await forkProviderSession(
      {
        provider: 'claude',
        workspacePath: 'D:\\Git\\project',
        sessionId: 'cccccccc-0000-0000-0000-000000000009',
        forkPoint: { content: '第二个问题', createdAt: '2026-07-01T10:04:58.000Z' },
      },
      { findClaudeSessionFile: () => null },
    )
    assert.equal(forkedId, null)
  })

  it('forks a Gemini JSON session file, truncates before the fork point, and rewrites the session id and filename prefix', async () => {
    const chatsDir = path.join(tmpDir, 'gemini-tmp', 'projhash', 'chats')
    fs.mkdirSync(chatsDir, { recursive: true })
    const srcGeminiId = '267e9469-0793-4cef-8a74-165f6ab1d560'
    const sourcePath = path.join(chatsDir, 'session-2026-11-30T03-16-267e9469.json')
    const sourceObj = {
      sessionId: srcGeminiId,
      projectHash: 'projhash',
      startTime: '2026-11-30T03:16:00.000Z',
      lastUpdated: '2026-11-30T03:20:00.000Z',
      messages: [
        {
          id: 'g-u1',
          type: 'user',
          timestamp: '2026-11-30T03:16:01.000Z',
          content: '<system_instructions>\n规则\n</system_instructions>\n\n第一个问题',
        },
        {
          id: 'g-a1',
          type: 'gemini',
          timestamp: '2026-11-30T03:16:30.000Z',
          content: '第一个回答',
        },
        {
          id: 'g-u2',
          type: 'user',
          timestamp: '2026-11-30T03:18:00.000Z',
          content: '第二个问题',
        },
        {
          id: 'g-a2',
          type: 'gemini',
          timestamp: '2026-11-30T03:18:30.000Z',
          content: '第二个回答',
        },
      ],
    }
    const sourceContent = JSON.stringify(sourceObj, null, 2)
    fs.writeFileSync(sourcePath, sourceContent, 'utf8')

    // 纯规划函数也应正确截断并改写 sessionId。
    const planned = planGeminiSessionFork(sourceContent, {
      newSessionId: '99999999-1111-2222-3333-444444444444',
      forkPoint: { content: '第二个问题', createdAtMs: Date.parse('2026-11-30T03:17:58.000Z') },
    })
    assert.ok(planned)
    const parsedPlan = JSON.parse(planned) as { sessionId: string; messages: Array<{ id: string }> }
    assert.equal(parsedPlan.sessionId, '99999999-1111-2222-3333-444444444444')
    assert.deepEqual(
      parsedPlan.messages.map((m) => m.id),
      ['g-u1', 'g-a1'],
    )

    // 端到端文件分叉：落盘新文件名以新 sessionId 前 8 位结尾，且不改原文件。
    const forkedId = await forkProviderSession(
      {
        provider: 'gemini',
        workspacePath: 'D:\\Git\\project',
        sessionId: srcGeminiId,
        forkPoint: { content: '第二个问题', createdAt: '2026-11-30T03:17:58.000Z' },
      },
      { findGeminiSessionFile: () => sourcePath },
    )
    assert.ok(forkedId)
    assert.notEqual(forkedId, srcGeminiId)
    const expectedPath = path.join(
      chatsDir,
      `session-2026-11-30T03-16-${forkedId.slice(0, 8)}.json`,
    )
    assert.ok(fs.existsSync(expectedPath), `expected ${expectedPath} to exist`)
    const forked = JSON.parse(fs.readFileSync(expectedPath, 'utf8')) as {
      sessionId: string
      messages: Array<{ id: string }>
    }
    assert.equal(forked.sessionId, forkedId)
    assert.deepEqual(
      forked.messages.map((m) => m.id),
      ['g-u1', 'g-a1'],
    )
    assert.equal(fs.readFileSync(sourcePath, 'utf8'), sourceContent)
  })

  it('forks a Gemini 0.72+ JSONL session file and preserves .jsonl extension', async () => {
    const chatsDir = path.join(tmpDir, 'gemini-tmp', 'my-slug', 'chats')
    fs.mkdirSync(chatsDir, { recursive: true })
    const srcGeminiId = '367e9469-0793-4cef-8a74-165f6ab1d560'
    const sourcePath = path.join(chatsDir, 'session-2026-12-03T03-16-367e9469.jsonl')
    const sourceLines = [
      JSON.stringify({
        sessionId: srcGeminiId,
        projectHash: 'projhash',
        startTime: '2026-12-03T03:16:00.000Z',
        lastUpdated: '2026-12-03T03:20:00.000Z',
      }),
      JSON.stringify({
        id: 'g-u1',
        type: 'user',
        timestamp: '2026-12-03T03:16:01.000Z',
        content: '第一个问题',
      }),
      JSON.stringify({
        id: 'g-a1',
        type: 'gemini',
        timestamp: '2026-12-03T03:16:30.000Z',
        content: '第一个回答',
      }),
      JSON.stringify({
        id: 'g-u2',
        type: 'user',
        timestamp: '2026-12-03T03:18:00.000Z',
        content: '第二个问题',
      }),
      JSON.stringify({
        id: 'g-a2',
        type: 'gemini',
        timestamp: '2026-12-03T03:18:30.000Z',
        content: '第二个回答',
      }),
    ]
    const sourceContent = `${sourceLines.join('\n')}\n`
    fs.writeFileSync(sourcePath, sourceContent, 'utf8')

    const forkedId = await forkProviderSession(
      {
        provider: 'gemini',
        workspacePath: 'D:\\Git\\project',
        sessionId: srcGeminiId,
        forkPoint: { content: '第二个问题', createdAt: '2026-12-03T03:17:58.000Z' },
      },
      { findGeminiSessionFile: () => sourcePath },
    )
    assert.ok(forkedId)
    const expectedPath = path.join(
      chatsDir,
      `session-2026-12-03T03-16-${forkedId.slice(0, 8)}.jsonl`,
    )
    assert.ok(fs.existsSync(expectedPath), `expected ${expectedPath} to exist`)
    const outLines = fs.readFileSync(expectedPath, 'utf8').trim().split('\n').map((l) => JSON.parse(l) as Record<string, unknown>)
    assert.equal(outLines[0]?.sessionId, forkedId)
    assert.deepEqual(
      outLines.slice(1).map((m) => m.id),
      ['g-u1', 'g-a1'],
    )
  })

  it('clones the full Gemini session when forking a tail user turn not yet flushed to disk', () => {
    // 2026-12-03 现场（5b7d3ce9 -> e3c48eb9）：首轮读完 9 个文件，追问后 3 秒点分叉修改错字；
    // gemini-cli 还没把追问写进会话文件，文件末尾恰好就是分叉点前的完整上下文。
    const sourceObj = {
      sessionId: '409d7278-0000-4000-8000-000000000001',
      projectHash: 'projhash',
      startTime: '2026-12-03T15:44:43.000Z',
      lastUpdated: '2026-12-03T15:44:53.547Z',
      messages: [
        {
          id: 'g-u1',
          type: 'user',
          timestamp: '2026-12-03T15:44:43.634Z',
          content: '<system_instructions>\n规则\n</system_instructions>\n\n第一轮问题',
        },
        {
          id: 'g-a1',
          type: 'gemini',
          timestamp: '2026-12-03T15:44:53.547Z',
          content: '',
          toolCalls: [{ id: 'tc-1', name: 'read_file', args: { file_path: 'README.md' } }],
        },
      ],
    }

    const planned = planGeminiSessionFork(JSON.stringify(sourceObj, null, 2), {
      newSessionId: '99999999-1111-2222-3333-444444444445',
      forkPoint: {
        content: '你是指的就是洞见部分',
        createdAtMs: Date.parse('2026-12-03T15:45:00.294Z'),
      },
    })

    assert.ok(planned, 'expected unwritten tail fork point to clone the entire persisted pre-fork session')
    const parsedPlan = JSON.parse(planned) as { sessionId: string; messages: Array<{ id: string }> }
    assert.equal(parsedPlan.sessionId, '99999999-1111-2222-3333-444444444445')
    assert.deepEqual(
      parsedPlan.messages.map((m) => m.id),
      ['g-u1', 'g-a1'],
    )

    // 同理覆盖 0.72+ JSONL 格式。
    const jsonlSource = [
      JSON.stringify({
        sessionId: '409d7278-0000-4000-8000-000000000002',
        projectHash: 'projhash',
        startTime: '2026-12-03T15:44:43.000Z',
        lastUpdated: '2026-12-03T15:44:53.547Z',
      }),
      ...sourceObj.messages.map((m) => JSON.stringify(m)),
    ].join('\n')
    const plannedJsonl = planGeminiSessionFork(`${jsonlSource}\n`, {
      newSessionId: '99999999-1111-2222-3333-444444444446',
      forkPoint: {
        content: '你是指的就是洞见部分',
        createdAtMs: Date.parse('2026-12-03T15:45:00.294Z'),
      },
    })
    assert.ok(plannedJsonl)
    const outLines = plannedJsonl.trim().split('\n').map((l) => JSON.parse(l) as Record<string, unknown>)
    assert.equal(outLines[0]?.sessionId, '99999999-1111-2222-3333-444444444446')
    assert.deepEqual(
      outLines.slice(1).map((m) => m.id),
      ['g-u1', 'g-a1'],
    )
  })

  it('refuses unwritten-tail cloning when the Gemini session already has entries newer than the fork point or lacks a timestamp', () => {
    const sourceObj = {
      sessionId: '409d7278-0000-4000-8000-000000000003',
      projectHash: 'projhash',
      startTime: '2026-12-03T15:44:43.000Z',
      lastUpdated: '2026-12-03T15:46:00.000Z',
      messages: [
        {
          id: 'g-u1',
          type: 'user',
          timestamp: '2026-12-03T15:44:43.000Z',
          content: '第一轮问题',
        },
        {
          id: 'g-a1',
          type: 'gemini',
          timestamp: '2026-12-03T15:44:53.000Z',
          content: '第一轮回答',
        },
        {
          id: 'g-u2',
          type: 'user',
          timestamp: '2026-12-03T15:45:30.000Z',
          content: '第二轮问题',
        },
        {
          id: 'g-a2',
          type: 'gemini',
          timestamp: '2026-12-03T15:46:00.000Z',
          content: '第二轮回答',
        },
      ],
    }

    const earlierFork = planGeminiSessionFork(JSON.stringify(sourceObj), {
      newSessionId: '99999999-1111-2222-3333-444444444447',
      forkPoint: {
        content: '未匹配的早先消息',
        createdAtMs: Date.parse('2026-12-03T15:45:10.000Z'),
      },
    })
    assert.equal(earlierFork, null, 'must never leak later turns into an earlier fork')

    const noTimestampFork = planGeminiSessionFork(JSON.stringify(sourceObj), {
      newSessionId: '99999999-1111-2222-3333-444444444448',
      forkPoint: {
        content: '未落盘消息',
      },
    })
    assert.equal(noTimestampFork, null, 'must refuse tail cloning when forkPoint.createdAtMs is absent')

    const syntheticOnlySource = {
      ...sourceObj,
      lastUpdated: '2026-12-03T15:44:53.000Z',
      messages: [
        {
          id: 'g-fn',
          type: 'user',
          timestamp: '2026-12-03T15:44:53.000Z',
          content: '[Function Response: read_file]<image/png>',
        },
      ],
    }
    const syntheticOnlyFork = planGeminiSessionFork(JSON.stringify(syntheticOnlySource), {
      newSessionId: '99999999-1111-2222-3333-444444444449',
      forkPoint: {
        content: '新问题',
        createdAtMs: Date.parse('2026-12-03T15:45:00.000Z'),
      },
    })
    assert.equal(syntheticOnlyFork, null, 'function-response-only entries must not count as real conversation')
  })
})

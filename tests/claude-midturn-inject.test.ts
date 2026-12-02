import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { test } from 'node:test'

import { ClaudeSessionPool, type ClaudeSessionPoolChild } from '../server/claude-session-pool.ts'
import {
  CLAUDE_SIDE_QUESTION_REQUEST_PREFIX,
  createClaudeTurnParser,
  tryInjectProviderTurnMessage,
} from '../server/providers.ts'
import type { ChatRequest } from '../shared/schema.ts'

// 症状（2026-11-20 用户）：流式中发消息会杀掉会话里在跑的子 agent；用户要的是「消息立马发出去，
//   子 agent 别死」。真 CLI 探针 scripts/probe-claude-midturn-message.mjs（2.1.322）证明：
//   回合进行中不打断、直接往 stdin 写 user 帧，CLI 在下一个工具边界把它交给模型、同一轮作答，
//   后台子代理进程全程存活。所以这里只往活动回合里「插话」，绝不发 interrupt。

type FakeChild = ClaudeSessionPoolChild & { stdinChunks: string[]; killed: boolean }

const createFakeChild = (): FakeChild => {
  const emitter = new EventEmitter()
  const stdinChunks: string[] = []
  const child = {
    stdout: new PassThrough(),
    stderr: new PassThrough(),
    stdin: { write: (chunk: string) => { stdinChunks.push(chunk); return true }, end: () => {} },
    kill: () => { child.killed = true; queueMicrotask(() => emitter.emit('close', null)); return true },
    on: (event: string, listener: (...args: unknown[]) => void) => { emitter.on(event, listener); return child },
    once: (event: string, listener: (...args: unknown[]) => void) => { emitter.once(event, listener); return child },
    stdinChunks,
    killed: false,
  }
  return child as unknown as FakeChild
}

const attachment = { onLine: () => {}, onStderrLine: () => {}, onProcessClosed: () => {} }

const setup = async () => {
  const pool = new ClaudeSessionPool({ onUnsolicited: () => {} })
  const child = createFakeChild()
  const acquired = await pool.acquireForTurn({ key: 'card', signature: 'sig', sessionId: undefined, spawn: async () => child })
  assert.ok(acquired)
  return { pool, child }
}

const userLine = JSON.stringify({ type: 'user', message: { role: 'user', content: [{ type: 'text', text: 'hi' }] } })

test('injectUserMessage writes a user frame into the active turn without interrupting', async () => {
  const { pool, child } = await setup()
  pool.beginTurn('card', attachment, child)
  const serial = pool.getTurnSerial('card', child)!

  assert.equal(pool.injectUserMessage('card', userLine, child, serial), true)
  assert.equal(JSON.parse(child.stdinChunks[0]!).type, 'user')
  assert.doesNotMatch(child.stdinChunks.join(''), /"interrupt"/)
  assert.equal(child.killed, false)
  pool.dispose()
})

// 症状（2026-12-02 用户）：「子智能体全返回才唤起」上线后，父 agent 一次前台派 20 个子 agent
//   （统一回收，run_in_background: false），用户 06:22 插话成功写进 stdin，却要等整批跑完（1.5 小时+）
//   才被看到，像是「输入都不反应了」。
// 修法：插话照常只写 user 帧（整批照旧一起返回、子 agent 视图不变）；父 agent 阻塞在前台批次时再发
//   control_request side_question 先回用户一句。e737cd5 用 background_tasks 把批次转后台，用户否决。
test('injectUserMessage never backgrounds the foreground batch', async () => {
  const { pool, child } = await setup()
  pool.beginTurn('card', attachment, child)
  const serial = pool.getTurnSerial('card', child)!

  assert.equal(pool.injectUserMessage('card', userLine, child, serial), true)
  assert.equal(child.stdinChunks.length, 1)
  assert.doesNotMatch(child.stdinChunks.join(''), /background_tasks/)
  pool.dispose()
})

test('sendSideQuestion writes a side_question control request only into the live turn', async () => {
  const { pool, child } = await setup()
  assert.equal(pool.sendSideQuestion('card', 'chill-vibe-side-1', 'q', child, 0), false, 'idle process')
  pool.beginTurn('card', attachment, child)
  const serial = pool.getTurnSerial('card', child)!
  assert.equal(pool.sendSideQuestion('card', 'chill-vibe-side-1', 'q', child, serial - 1), false, 'stale turn')

  assert.equal(pool.sendSideQuestion('card', 'chill-vibe-side-1', 'hello?', child, serial), true)
  const frame = JSON.parse(child.stdinChunks.at(-1)!)
  assert.deepEqual(frame, {
    type: 'control_request',
    request_id: 'chill-vibe-side-1',
    request: { subtype: 'side_question', question: 'hello?' },
  })
  assert.equal(child.killed, false)
  pool.dispose()
})

const parserRequest = {
  provider: 'claude', workspacePath: '.', model: 'claude-opus-5-5', reasoningEffort: 'high', thinkingEnabled: true,
  planMode: false, language: 'zh-CN', systemPrompt: '', modelPromptRules: [], crossProviderSkillReuseEnabled: true,
  prompt: 'test', attachments: [],
} as unknown as ChatRequest

const createParser = () => {
  const assistantMessages: Array<{ itemId: string; content: string }> = []
  const parser = createClaudeTurnParser({
    request: parserRequest,
    language: 'zh-CN',
    killChild: () => {},
    sink: {
      onSession: () => {}, onDelta: () => {}, onLog: () => {}, onActivity: () => {}, onDone: () => {}, onError: () => {},
      onAssistantMessage: (message) => assistantMessages.push(message),
    },
  })
  return { parser, assistantMessages }
}

const agentToolUse = (id: string, runInBackground?: boolean) => JSON.stringify({
  type: 'assistant',
  parent_tool_use_id: null,
  message: { role: 'assistant', content: [{ type: 'tool_use', id, name: 'Agent', input: { prompt: 'x', ...(runInBackground === undefined ? {} : { run_in_background: runInBackground }) } }] },
})
const toolResult = (id: string) => JSON.stringify({
  type: 'user',
  parent_tool_use_id: null,
  message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: 'ok' }] },
})

test('Claude parser knows when the parent is blocked on a foreground Agent batch', () => {
  const { parser } = createParser()
  parser.handleLine(agentToolUse('bg', true))
  assert.equal(parser.hasBlockingForegroundAgents(), false, 'background launches do not block')
  parser.handleLine(agentToolUse('fg1', false))
  parser.handleLine(agentToolUse('fg2'))
  assert.equal(parser.hasBlockingForegroundAgents(), true)
  parser.handleLine(toolResult('fg1'))
  assert.equal(parser.hasBlockingForegroundAgents(), true, 'batch still has fg2')
  parser.handleLine(toolResult('fg2'))
  assert.equal(parser.hasBlockingForegroundAgents(), false)
  parser.cancel()
})

test('Claude parser shows a side_question answer as its own assistant bubble and swallows other control responses', () => {
  const { parser, assistantMessages } = createParser()
  parser.handleLine(JSON.stringify({ type: 'control_response', response: { subtype: 'success', request_id: 'chill-vibe-interrupt-1', response: {} } }))
  parser.handleLine(JSON.stringify({
    type: 'control_response',
    response: { subtype: 'success', request_id: `${CLAUDE_SIDE_QUESTION_REQUEST_PREFIX}abc`, response: { response: '收到，这批跑完就开始', synthetic: false } },
  }))
  assert.deepEqual(assistantMessages, [{ itemId: `claude-side-answer:${CLAUDE_SIDE_QUESTION_REQUEST_PREFIX}abc`, content: '收到，这批跑完就开始' }])
  assert.equal(parser.settled(), false, 'a side answer does not end the turn')
  parser.cancel()
})

test('injectUserMessage refuses idle processes, stale turns and interrupted turns', async () => {
  const { pool, child } = await setup()
  // 没有活动回合：插进去会被 CLI 当成新回合跑，而渲染端已不在监听。
  assert.equal(pool.injectUserMessage('card', userLine, child, 0), false)

  pool.beginTurn('card', attachment, child)
  const serial = pool.getTurnSerial('card', child)!
  assert.equal(pool.injectUserMessage('card', userLine, child, serial - 1), false, 'stale turn serial')

  pool.interruptTurn('card', child, serial)
  const before = child.stdinChunks.length
  assert.equal(pool.injectUserMessage('card', userLine, child, serial), false, 'turn already interrupted')
  assert.equal(child.stdinChunks.length, before)
  pool.dispose()
})

test('tryInjectProviderTurnMessage reports false when the child has no inject channel', async () => {
  assert.equal(await tryInjectProviderTurnMessage(null, { prompt: 'x', attachments: [] }), false)
  assert.equal(await tryInjectProviderTurnMessage({} as never, { prompt: 'x', attachments: [] }), false)
  const child = { injectUserMessage: async () => true }
  assert.equal(await tryInjectProviderTurnMessage(child as never, { prompt: 'x', attachments: [] }), true)
  const throwing = { injectUserMessage: async () => { throw new Error('boom') } }
  assert.equal(await tryInjectProviderTurnMessage(throwing as never, { prompt: 'x', attachments: [] }), false)
})

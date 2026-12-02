import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { PassThrough } from 'node:stream'
import { test } from 'node:test'

import {
  buildClaudeBatchHoldHookCommand,
  ClaudeBatchHold,
  CLAUDE_BATCH_HOLD_HOOK_TIMEOUT_SECONDS,
  getClaudeBatchHoldPath,
  getClaudeBatchHoldReleasePath,
} from '../server/claude-batch-hold.ts'
import { ClaudeSessionPool, type ClaudeSessionPoolChild } from '../server/claude-session-pool.ts'
import { buildClaudeArgs } from '../server/providers.ts'

// 症状（2026-12-02 用户）：「子智能体全返回才唤起」（统一回收）上线后，父 agent 前台等一批子 agent 时
//   用户发的消息 1.5 小时没反应。用户要的是：同一个父 agent 连贯地马上回、能用工具，整批结果仍一起回，
//   子 agent 视图不变。做法：插话时按 tool_use_id 把这批转后台 + Stop 钩子拖住收尾（pitfall #517）。

const agentCall = (id: string, background = false) =>
  JSON.stringify({
    type: 'assistant',
    message: { role: 'assistant', content: [{ type: 'tool_use', id, name: 'Agent', input: { prompt: 'x', ...(background ? { run_in_background: true } : {}) } }] },
  })
const toolResult = (id: string) =>
  JSON.stringify({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: 'ok' }] } })
const notification = (toolUseId: string, extra: Record<string, unknown> = {}) =>
  JSON.stringify({ type: 'system', subtype: 'task_notification', task_id: `t-${toolUseId}`, tool_use_id: toolUseId, status: 'completed', ...extra })
const messageStart = JSON.stringify({ type: 'stream_event', event: { type: 'message_start' } })

const tempHold = () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'cv-batch-hold-test-'))
  return { dir, holdPath: path.join(dir, 'card.hold') }
}

test('a message during a foreground batch backgrounds exactly that batch and arms the hold', () => {
  const { dir, holdPath } = tempHold()
  const hold = new ClaudeBatchHold(holdPath)
  hold.handleLine(agentCall('a1'))
  hold.handleLine(agentCall('a2'))
  hold.handleLine(agentCall('bg', true)) // 本来就后台派发的不归这一批
  hold.handleLine(JSON.stringify({ type: 'assistant', parent_tool_use_id: 'a1', message: { content: [{ type: 'tool_use', id: 'nested', name: 'Agent', input: {} }] } }))

  assert.deepEqual(hold.onUserMessage().sort(), ['a1', 'a2'])
  assert.equal(existsSync(holdPath), true, 'hold file must exist before the model can reach Stop')
  assert.equal(hold.active, true)

  // 转后台后 CLI 回执「Async agent launched」：不能当成这批结束。
  hold.handleLine(toolResult('a1'))
  hold.handleLine(toolResult('a2'))
  assert.equal(hold.active, true)

  // 子 agent 自己的后台命令结束不算；这批每个都结束才放。
  hold.handleLine(notification('a1'))
  hold.handleLine(notification('sub-bash', { owned_by_subagent: true }))
  assert.equal(existsSync(holdPath), true)
  hold.handleLine(notification('a2', { status: 'failed' }))
  assert.equal(existsSync(holdPath), false, 'all ended (failures count) → release so results come back together')
  assert.equal(hold.active, false)
  rmSync(dir, { recursive: true, force: true })
})

test('a message with no foreground batch and no hold changes nothing', () => {
  const { dir, holdPath } = tempHold()
  const hold = new ClaudeBatchHold(holdPath)
  assert.deepEqual(hold.onUserMessage(), [])
  hold.handleLine(agentCall('a1'))
  hold.handleLine(toolResult('a1')) // 前台 agent 正常返回
  assert.deepEqual(hold.onUserMessage(), [])
  assert.equal(existsSync(holdPath), false)
  assert.equal(existsSync(getClaudeBatchHoldReleasePath(holdPath)), false)
  rmSync(dir, { recursive: true, force: true })
})

test('a second message during the hold lets one Stop through, unless a tool boundary already took it', () => {
  const { dir, holdPath } = tempHold()
  const releasePath = getClaudeBatchHoldReleasePath(holdPath)
  const hold = new ClaudeBatchHold(holdPath)
  hold.handleLine(agentCall('a1'))
  hold.onUserMessage()
  hold.handleLine(toolResult('a1'))

  hold.onUserMessage()
  assert.equal(existsSync(releasePath), true, 'release marker lets the CLI end the held turn and take the message')

  // 插话在工具边界被模型收下：放行作废，否则这一轮收尾会白白放掉拖住。
  hold.handleLine(toolResult('bash-1'))
  hold.handleLine(messageStart)
  assert.equal(existsSync(releasePath), false)
  assert.equal(existsSync(holdPath), true)

  hold.dispose()
  assert.equal(existsSync(holdPath), false)
  rmSync(dir, { recursive: true, force: true })
})

const createFakeChild = () => {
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
  return child as unknown as ClaudeSessionPoolChild & { stdinChunks: string[]; stdout: PassThrough }
}

const flush = () => new Promise((resolve) => setImmediate(resolve))
const userLine = JSON.stringify({ type: 'user', message: { role: 'user', content: [{ type: 'text', text: 'hi' }] } })

test('pool: injecting during a foreground batch writes the user frame, then background_tasks per Agent call', async () => {
  const pool = new ClaudeSessionPool({ onUnsolicited: () => {} })
  const child = createFakeChild()
  const key = `batch-hold-pool-${process.pid}`
  assert.ok(await pool.acquireForTurn({ key, signature: 'sig', sessionId: undefined, spawn: async () => child }))
  pool.beginTurn(key, { onLine: () => {}, onStderrLine: () => {}, onProcessClosed: () => {} }, child)
  const serial = pool.getTurnSerial(key, child)!
  child.stdout.write(`${agentCall('toolu_a')}\n${agentCall('toolu_b')}\n`)
  await flush()

  assert.equal(pool.injectUserMessage(key, userLine, child, serial), true)
  const frames = child.stdinChunks.join('').split('\n').filter(Boolean).map((line) => JSON.parse(line))
  assert.equal(frames[0].type, 'user', 'the message goes in first so the early tool results carry it')
  const bg = frames.slice(1)
  assert.deepEqual(bg.map((f) => f.request?.subtype), ['background_tasks', 'background_tasks'])
  assert.deepEqual(bg.map((f) => f.request.tool_use_id).sort(), ['toolu_a', 'toolu_b'])
  assert.ok(!frames.some((f) => f.request?.subtype === 'interrupt'), 'never interrupt: that kills sub-agents')
  const holdPath = getClaudeBatchHoldPath(key)
  assert.equal(existsSync(holdPath), true)

  // 用户点停止：拖住必须立刻撤，否则 Stop 钩子把回合挂住。
  assert.equal(pool.interruptTurn(key, child, serial), true)
  assert.equal(existsSync(holdPath), false)
  pool.dispose()
})

test('pool: process close drops the hold file', async () => {
  const pool = new ClaudeSessionPool({ onUnsolicited: () => {} })
  const child = createFakeChild()
  const key = `batch-hold-close-${process.pid}`
  assert.ok(await pool.acquireForTurn({ key, signature: 'sig', sessionId: undefined, spawn: async () => child }))
  pool.beginTurn(key, { onLine: () => {}, onStderrLine: () => {}, onProcessClosed: () => {} }, child)
  child.stdout.write(`${agentCall('toolu_c')}\n`)
  await flush()
  pool.injectUserMessage(key, userLine, child, pool.getTurnSerial(key, child)!)
  assert.equal(existsSync(getClaudeBatchHoldPath(key)), true)
  pool.dispose()
  await flush()
  assert.equal(existsSync(getClaudeBatchHoldPath(key)), false)
})

test('Stop hooks carry the batch hold hook with a long timeout next to the completion boundary hook', () => {
  const holdHook = buildClaudeBatchHoldHookCommand('/tmp/x.hold', 'linux')
  const args = buildClaudeArgs(
    { provider: 'claude', workspacePath: os.tmpdir(), model: 'claude-opus-5', language: 'en', prompt: 'hi' } as never,
    [],
    { completionBoundaryHook: { command: '/bin/sh', args: ['-c', 'cat'] }, batchHoldHook: holdHook, platform: 'linux' },
  )
  const settings = JSON.parse(args[args.indexOf('--settings') + 1] ?? '{}')
  const hooks = settings.hooks.Stop.flatMap((group: { hooks: unknown[] }) => group.hooks)
  const hold = hooks.find((hook: { args?: string[] }) => hook.args?.join(' ').includes('x.hold'))
  assert.ok(hold, 'batch hold hook must be registered on Stop')
  assert.equal(hold.timeout, CLAUDE_BATCH_HOLD_HOOK_TIMEOUT_SECONDS)
  assert.ok(hooks.some((hook: { timeout?: number }) => hook.timeout === 5), 'completion boundary hook stays')
})

const runHook = (holdPath: string) => {
  const hook = buildClaudeBatchHoldHookCommand(holdPath)
  const child = spawn(hook.command, hook.args, { stdio: ['pipe', 'ignore', 'ignore'] })
  child.stdin.end('{}')
  return new Promise<number | null>((resolve) => child.once('close', resolve))
}
const waitMs = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

test('real hook script: returns at once without a hold, waits while held, returns on release or clear', async () => {
  const { dir, holdPath } = tempHold()
  assert.equal(await runHook(holdPath), 0)

  writeFileSync(holdPath, '1')
  let done = false
  const held = runHook(holdPath).then((code) => { done = true; return code })
  await waitMs(2500)
  assert.equal(done, false, 'must block while the hold file exists')
  writeFileSync(getClaudeBatchHoldReleasePath(holdPath), '1')
  assert.equal(await held, 0)
  assert.equal(existsSync(getClaudeBatchHoldReleasePath(holdPath)), false, 'release is one-shot')

  done = false
  const held2 = runHook(holdPath).then((code) => { done = true; return code })
  await waitMs(2500)
  assert.equal(done, false)
  rmSync(holdPath, { force: true })
  assert.equal(await held2, 0)
  rmSync(dir, { recursive: true, force: true })
})

// 拖住期间 CLI 不发任何钩子事件（2026-12-02 探针事件流里 0 条 hook_*）。插话后的新回合没有 Agent 调用，
//   provider 的停滞看门狗按 120s 算；剩下的子 agent 长时间不出声就会误杀进程，连带杀掉整批子 agent。
test('pool: while the hold is active it keeps the attached turn alive, and stops once the batch ends', async () => {
  const pool = new ClaudeSessionPool({ onUnsolicited: () => {}, batchHoldHeartbeatMs: 15 })
  const child = createFakeChild()
  const key = `batch-hold-beat-${process.pid}`
  assert.ok(await pool.acquireForTurn({ key, signature: 'sig', sessionId: undefined, spawn: async () => child }))
  let beats = 0
  pool.beginTurn(key, { onLine: () => {}, onStderrLine: () => {}, onProcessClosed: () => {}, onSidechainActivity: () => { beats += 1 } }, child)
  child.stdout.write(`${agentCall('toolu_d')}\n`)
  await flush()
  await waitMs(60)
  assert.equal(beats, 0, 'no heartbeat without a hold')

  pool.injectUserMessage(key, userLine, child, pool.getTurnSerial(key, child)!)
  await waitMs(80)
  assert.ok(beats >= 2, `expected heartbeats during the hold, got ${beats}`)

  child.stdout.write(`${notification('toolu_d')}\n`)
  await flush()
  const settled = beats
  await waitMs(60)
  assert.equal(beats, settled, 'heartbeat must stop once the batch ended')
  pool.dispose()
})

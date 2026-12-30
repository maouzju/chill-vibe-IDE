import assert from 'node:assert/strict'
import test from 'node:test'
import { createCodexSilenceTimer, observeCodexTurn, readCodexTurnReporter } from '../server/codex-silence.ts'

test('Codex tool inputs coalesce both delta types and stop reporting when execution starts', t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] })
  const events: unknown[] = []
  const timer = createCodexSilenceTimer({
    onWait: e => events.push(e), diagnose() {}, completed: async () => false, settle() {},
  })
  const stop = observeCodexTurn('root', 'live', kind => timer.restart(600_000, false, kind))
  t.after(stop)
  const send = readCodexTurnReporter(JSON.stringify({ thread_id: 'root', turn_id: 'live' }))!
  const tool = 'response.custom_tool_call_input.delta'
  send(tool, 'private')
  for (let i = 0; i < 200; i++) send(tool, 'private')
  send(tool, ' ')
  assert.deepEqual(events, [{ stage: 'tool-input', fragments: 1, elapsedSeconds: 0 }])
  t.mock.timers.tick(500)
  assert.deepEqual(events.at(-1), { stage: 'tool-input', fragments: 201, elapsedSeconds: 0 })
  t.mock.timers.tick(1100)
  send('response.function_call_arguments.delta', 'private')
  t.mock.timers.tick(100)
  assert.deepEqual(events.at(-1), { stage: 'tool-input', fragments: 202, elapsedSeconds: 1 })
  send(tool, 'queued')
  timer.restart(1_800_000, true)
  t.mock.timers.tick(6000)
  assert.deepEqual(events.slice(3), [{ stage: 'clear' }])
  send(tool, 'new')
  assert.deepEqual(events.at(-1), { stage: 'tool-input', fragments: 1, elapsedSeconds: 0 })
  timer.clear()
  t.mock.timers.tick(600_000)
  assert.deepEqual(events.slice(5), [{ stage: 'clear' }])
})

test('a quiet tool input stops claiming progress without postponing the silence warnings', t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] })
  const events: string[] = []
  const timer = createCodexSilenceTimer({
    onWait: e => events.push(e.stage), diagnose: () => events.push('diagnose'),
    completed: async () => false, settle() {},
  })
  timer.restart(60_000, false, 'response.function_call_arguments.delta')
  t.mock.timers.tick(5000)
  assert.deepEqual(events, ['tool-input', 'clear'])
  t.mock.timers.tick(4000)
  t.mock.timers.tick(9000)
  t.mock.timers.tick(12000)
  assert.deepEqual(events.slice(2), ['diagnose', 'slow', 'retry'])
  timer.restart(60_000, false, 'response.custom_tool_call_input.delta')
  timer.restart(60_000, false, 'item/reasoning/textDelta')
  assert.deepEqual(events.slice(-3), ['clear', 'tool-input', 'clear'])
  timer.clear()
})

test('a gap between argument chunks hides stale progress but keeps the count until the next phase', t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] })
  const events: unknown[] = []
  const timer = createCodexSilenceTimer({
    onWait: e => events.push(e), diagnose() {}, completed: async () => false, settle() {},
  })
  const chunk = () => timer.restart(600_000, false, 'response.custom_tool_call_input.delta')
  chunk()
  t.mock.timers.tick(6000)
  chunk()
  assert.deepEqual(events.at(-1), { stage: 'tool-input', fragments: 2, elapsedSeconds: 6 })
  timer.clearToolInput()
  chunk()
  assert.deepEqual(events.at(-1), { stage: 'tool-input', fragments: 1, elapsedSeconds: 0 })
  timer.clear()
})

test('Codex silence warnings clear on activity, stale completion checks cannot settle the live turn', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] })
  const events: string[] = []
  const timer = createCodexSilenceTimer({
    diagnose: () => events.push('diagnostic'),
    onWait: event => events.push(event.stage),
    completed: async () => true,
    settle: done => events.push(done ? 'done' : 'timeout'),
  })
  timer.restart(600_000)
  const tick = (ms: number) => t.mock.timers.tick(ms)
  tick(89_999)
  assert.deepEqual(events, [])
  tick(1)
  tick(90_000)
  tick(120_000)
  assert.deepEqual(events, ['diagnostic', 'slow', 'retry'])
  tick(300_000)
  timer.restart(600_000)
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(events, ['diagnostic', 'slow', 'retry', 'clear'])
  timer.restart(1_800_000, true)
  tick(1_799_999)
  assert.equal(events.length, 4)
  tick(1)
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(events.at(-1), 'done')
})

test('Responses progress is limited to nonempty generation events of the subscribed thread and turn', () => {
  const events: string[] = []
  const stop = observeCodexTurn('a', 'b', kind => events.push(kind))
  const reporter = (thread_id: string, turn_id: string) =>
    readCodexTurnReporter(JSON.stringify({ thread_id, turn_id }))
  const report = reporter('a', 'b')
  const tool = 'response.custom_tool_call_input.delta'
  reporter('other', 'b')?.(tool, 'x')
  reporter('a', 'old')?.(tool, 'x')
  readCodexTurnReporter('bad')?.(tool, 'x')
  report?.('response.in_progress', 'x')
  report?.('response.output_text.delta', 'Reconnecting... 1/5')
  report?.(tool, ' ')
  report?.(tool, 'x')
  report?.('response.function_call_arguments.delta', 'y')
  report?.('response.reasoning_summary_text.delta', 'z')
  stop()
  report?.(tool, 'late')
  assert.deepEqual(events, [tool, 'response.function_call_arguments.delta', 'response.reasoning_summary_text.delta'])
})

test('Codex native reconnect cannot silently consume the whole normal thinking window', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] })
  const settled: boolean[] = []
  const timer = createCodexSilenceTimer({
    diagnose() {}, completed: async () => false, settle: done => settled.push(done),
  })
  timer.restart(600_000)
  timer.reconnecting(90_000)
  t.mock.timers.tick(89_999)
  timer.reconnecting(90_000)
  assert.deepEqual(settled, [])
  t.mock.timers.tick(1)
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(settled, [false])
})

test('Codex reconnect deadline yields to progress, stop, native completion and executing work', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] })
  const settled: boolean[][] = []
  const timer = createCodexSilenceTimer({
    diagnose() {}, completed: async () => true, settle: (done, retry) => settled.push([done, retry]),
  })
  const tick = async (ms: number) => {
    t.mock.timers.tick(ms)
    await new Promise(resolve => setImmediate(resolve))
  }
  timer.restart(600_000)
  timer.reconnecting(90_000)
  await tick(89_000)
  timer.restart(600_000, false, 'item/reasoning/textDelta')
  await tick(91_000)
  timer.reconnecting(90_000)
  timer.clear()
  await tick(100_000)
  timer.restart(1_800_000, true)
  timer.reconnecting(90_000)
  await tick(100_000)
  assert.deepEqual(settled, [])
  timer.restart(600_000)
  timer.reconnecting(90_000)
  await tick(90_000)
  assert.deepEqual(settled, [[true, true]])
})

test('Codex reconnect honors both shorter and longer configured waits without extending normal silence', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] })
  const settled: boolean[] = []
  const timer = createCodexSilenceTimer({
    diagnose() {}, completed: async () => false, settle: (_, retry) => settled.push(retry),
  })
  for (const [configured, expected] of [[15_000, 15_000], [140_000, 140_000], [300_000, 180_000]] as const) {
    timer.restart(180_000)
    timer.reconnecting(configured)
    t.mock.timers.tick(expected - 1)
    await new Promise(resolve => setImmediate(resolve))
    assert.deepEqual(settled, [])
    t.mock.timers.tick(1)
    await new Promise(resolve => setImmediate(resolve))
    assert.deepEqual(settled.splice(0), [true])
  }
})

import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { test } from 'node:test'

import {
  ClaudeSessionPool,
  type ClaudeSessionPoolChild,
  type ClaudeTurnAttachment,
} from '../server/claude-session-pool.ts'

type FakeChild = ClaudeSessionPoolChild & {
  stdoutStream: PassThrough
  stderrStream: PassThrough
  stdinChunks: string[]
  killed: boolean
  emitExit: (code: number | null) => void
}

const createFakeChild = (): FakeChild => {
  const stdout = new PassThrough()
  const stderr = new PassThrough()
  const emitter = new EventEmitter()
  const stdinChunks: string[] = []

  const child = {
    stdout,
    stderr,
    stdin: {
      write: (chunk: string) => {
        stdinChunks.push(chunk)
        return true
      },
      end: () => {},
    },
    kill: () => {
      if (child.killed) {
        return true
      }
      child.killed = true
      queueMicrotask(() => emitter.emit('close', null))
      return true
    },
    on: (event: string, listener: (...args: unknown[]) => void) => {
      emitter.on(event, listener)
      return child
    },
    once: (event: string, listener: (...args: unknown[]) => void) => {
      emitter.once(event, listener)
      return child
    },
    stdoutStream: stdout,
    stderrStream: stderr,
    stdinChunks,
    killed: false,
    emitExit: (code: number | null) => {
      child.killed = true
      emitter.emit('close', code)
    },
  }

  return child as FakeChild
}

const waitFor = async (predicate: () => boolean, timeoutMs = 1_000) => {
  const startedAt = Date.now()
  while (!predicate()) {
    if (Date.now() - startedAt > timeoutMs) {
      throw new Error('Timed out waiting for condition.')
    }
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
}

type AttachmentLog = {
  lines: string[]
  stderrLines: string[]
  closures: Array<number | null>
}

const createAttachment = (): { attachment: ClaudeTurnAttachment; log: AttachmentLog } => {
  const log: AttachmentLog = { lines: [], stderrLines: [], closures: [] }
  return {
    attachment: {
      onLine: (line) => log.lines.push(line),
      onStderrLine: (line) => log.stderrLines.push(line),
      onProcessClosed: (code) => log.closures.push(code),
    },
    log,
  }
}

const createPool = (overrides?: {
  onUnsolicited?: ConstructorParameters<typeof ClaudeSessionPool>[0]['onUnsolicited']
  onIdleClose?: ConstructorParameters<typeof ClaudeSessionPool>[0]['onIdleClose']
  idleTimeoutMs?: number
  backgroundIdleTimeoutMs?: number
}) => {
  return new ClaudeSessionPool({
    onUnsolicited: overrides?.onUnsolicited ?? (() => {}),
    onIdleClose: overrides?.onIdleClose,
    idleTimeoutMs: overrides?.idleTimeoutMs,
    backgroundIdleTimeoutMs: overrides?.backgroundIdleTimeoutMs,
  })
}

test('进程观察者跨空闲和回合接收顶层行，替换时释放且不接收子链', async () => {
  const lines: string[] = []
  let disposed = 0
  const pool = new ClaudeSessionPool({
    onUnsolicited: () => {},
    shouldWakeOnLine: () => false,
    shouldIgnoreIdleLine: (line) => line === 'sidechain',
  })
  const child = createFakeChild()
  try {
    await pool.acquireForTurn({ key: 'card', signature: 'one', sessionId: 'session', spawn: async () => child })
    pool.observeProcess('card', child, { onLine: (line: string) => lines.push(line), dispose: () => { disposed += 1 } })
    child.stdoutStream.write('idle\nsidechain\n')
    pool.beginTurn('card', createAttachment().attachment, child)
    child.stdoutStream.write('active\n')
    pool.endTurn('card', child)
    child.stdoutStream.write('idle-again\n')
    assert.deepEqual(lines, ['idle', 'active', 'idle-again'])
    pool.releaseEntry('card', child)
    assert.equal(disposed, 1)
    child.emitExit(0)
    assert.equal(disposed, 1)
  } finally { pool.dispose() }
})

test('acquireForTurn spawns a new process for an unknown card', async () => {
  const pool = createPool()
  const child = createFakeChild()
  let spawnCount = 0

  const acquired = await pool.acquireForTurn({
    key: 'card-1',
    signature: 'sig-a',
    sessionId: undefined,
    spawn: async () => {
      spawnCount += 1
      return child
    },
  })

  assert.ok(acquired)
  assert.equal(acquired.reused, false)
  assert.equal(spawnCount, 1)
  pool.dispose()
})

test('active owner-card turns continue discarding child-agent sidechain lines', async () => {
  const child = createFakeChild()
  const pool = new ClaudeSessionPool({
    onUnsolicited: () => {},
    shouldIgnoreIdleLine: (line) => line.includes('toolu_parent'),
  })
  const acquired = await pool.acquireForTurn({
    key: 'card-active-sidechain',
    signature: 'sig',
    sessionId: undefined,
    spawn: async () => child,
  })
  assert.ok(acquired)

  const { attachment, log } = createAttachment()
  pool.beginTurn('card-active-sidechain', attachment)
  child.stdoutStream.write(`${JSON.stringify({
    type: 'assistant',
    parent_tool_use_id: 'toolu_parent',
    message: { content: [{ type: 'text', text: 'child-only' }] },
  })}\n`)
  child.stdoutStream.write(`${JSON.stringify({
    type: 'assistant',
    parent_tool_use_id: null,
    message: { content: [{ type: 'text', text: 'owner' }] },
  })}\n`)

  await waitFor(() => log.lines.length > 0)
  assert.equal(log.lines.length, 1)
  assert.match(log.lines[0] ?? '', /owner/)
  assert.doesNotMatch(log.lines[0] ?? '', /child-only/)
  pool.dispose()
})

// 子 agent 统一回收（docs/specs/subagent-batch-return）：父回合整轮卡在等前台子 agent 时，
// 2026-12-01 探针实测父流上只有 CLI 每 30 秒一行带 parent_tool_use_id 的 tool_progress 心跳。
// 这些行不是主卡内容（上一条测试），但它们是「CLI 还活着、子 agent 还在跑」的唯一证据——
// 池必须把它们作为存活信号报给回合，否则停滞看门狗 11 分钟后把整批子 agent 连带杀掉。
test('sidechain lines during an active turn are reported as liveness, never as content', async () => {
  const child = createFakeChild()
  const pool = new ClaudeSessionPool({
    onUnsolicited: () => {},
    shouldIgnoreIdleLine: (line) => line.includes('toolu_parent'),
  })
  await pool.acquireForTurn({ key: 'card-liveness', signature: 'sig', sessionId: undefined, spawn: async () => child })
  const heartbeat = `${JSON.stringify({
    type: 'tool_progress',
    tool_name: 'Agent',
    parent_tool_use_id: 'toolu_parent',
    heartbeat: true,
    elapsed_time_seconds: 30,
  })}\n`
  try {
    // 空闲期（没有回合挂着）：子链行照旧整行丢弃，不能凭空报存活。
    let liveness = 0
    const { attachment, log } = createAttachment()
    child.stdoutStream.write(heartbeat)
    pool.beginTurn('card-liveness', { ...attachment, onSidechainActivity: () => { liveness += 1 } })
    assert.equal(liveness, 0)

    child.stdoutStream.write(heartbeat)
    child.stdoutStream.write(heartbeat)
    child.stdoutStream.write('{"type":"assistant","parent_tool_use_id":null}\n')
    await waitFor(() => log.lines.length > 0)
    assert.equal(liveness, 2, '回合进行中的每条子链行都要报一次存活')
    assert.equal(log.lines.length, 1, '子链行仍然不得作为内容送进回合')

    pool.endTurn('card-liveness', child)
    child.stdoutStream.write(heartbeat)
    assert.equal(liveness, 2, '回合结束后不再向旧回合报存活')
  } finally {
    pool.dispose()
  }
})

test('acquireForTurn reuses a live idle process when signature and session match', async () => {
  const pool = createPool()
  const first = createFakeChild()

  const initial = await pool.acquireForTurn({
    key: 'card-1',
    signature: 'sig-a',
    sessionId: undefined,
    spawn: async () => first,
  })
  assert.ok(initial)

  const { attachment } = createAttachment()
  pool.beginTurn('card-1', attachment)
  pool.updateSessionId('card-1', 'session-1')
  pool.endTurn('card-1')

  let spawnedAgain = false
  const second = await pool.acquireForTurn({
    key: 'card-1',
    signature: 'sig-a',
    sessionId: 'session-1',
    spawn: async () => {
      spawnedAgain = true
      return createFakeChild()
    },
  })

  assert.ok(second)
  assert.equal(second.reused, true)
  assert.equal(spawnedAgain, false)
  assert.equal(first.killed, false)
  pool.dispose()
})

test('acquireForTurn kills and respawns when the reuse signature changes', async () => {
  const pool = createPool()
  const first = createFakeChild()

  await pool.acquireForTurn({
    key: 'card-1',
    signature: 'sig-a',
    sessionId: undefined,
    spawn: async () => first,
  })
  const { attachment } = createAttachment()
  pool.beginTurn('card-1', attachment)
  pool.updateSessionId('card-1', 'session-1')
  pool.endTurn('card-1')

  const replacement = createFakeChild()
  const second = await pool.acquireForTurn({
    key: 'card-1',
    signature: 'sig-b',
    sessionId: 'session-1',
    spawn: async () => replacement,
  })

  assert.ok(second)
  assert.equal(second.reused, false)
  assert.equal(first.killed, true)
  pool.dispose()
})

test('acquireForTurn kills and respawns when the requested session does not match', async () => {
  const pool = createPool()
  const first = createFakeChild()

  await pool.acquireForTurn({
    key: 'card-1',
    signature: 'sig-a',
    sessionId: undefined,
    spawn: async () => first,
  })
  const { attachment } = createAttachment()
  pool.beginTurn('card-1', attachment)
  pool.updateSessionId('card-1', 'session-1')
  pool.endTurn('card-1')

  const second = await pool.acquireForTurn({
    key: 'card-1',
    signature: 'sig-a',
    sessionId: 'session-other',
    spawn: async () => createFakeChild(),
  })

  assert.ok(second)
  assert.equal(second.reused, false)
  assert.equal(first.killed, true)
  pool.dispose()
})

test('turn lines route to the active attachment and endTurn keeps the process alive', async () => {
  const pool = createPool()
  const child = createFakeChild()

  await pool.acquireForTurn({
    key: 'card-1',
    signature: 'sig-a',
    sessionId: undefined,
    spawn: async () => child,
  })

  const { attachment, log } = createAttachment()
  pool.beginTurn('card-1', attachment)

  child.stdoutStream.write('{"type":"system"}\n')
  child.stderrStream.write('warning line\n')
  await waitFor(() => log.lines.length === 1 && log.stderrLines.length === 1)

  assert.deepEqual(log.lines, ['{"type":"system"}'])
  assert.deepEqual(log.stderrLines, ['warning line'])

  pool.endTurn('card-1')
  assert.equal(child.killed, false)
  assert.equal(pool.hasEntry('card-1'), true)
  pool.dispose()
})

test('idle stdout triggers onUnsolicited once and replays buffered lines to the late attachment', async () => {
  const unsolicitedKeys: string[] = []
  let pendingAttach: ((attachment: ClaudeTurnAttachment) => void) | null = null

  const pool = createPool({
    onUnsolicited: (entry, attach) => {
      unsolicitedKeys.push(entry.key)
      pendingAttach = attach
    },
  })
  const child = createFakeChild()

  await pool.acquireForTurn({
    key: 'card-1',
    signature: 'sig-a',
    sessionId: undefined,
    spawn: async () => child,
  })
  const { attachment } = createAttachment()
  pool.beginTurn('card-1', attachment)
  pool.endTurn('card-1')

  child.stdoutStream.write('{"type":"assistant","note":"first"}\n')
  child.stdoutStream.write('{"type":"assistant","note":"second"}\n')
  await waitFor(() => unsolicitedKeys.length === 1 && pendingAttach !== null)

  // Additional idle output must not fire the callback again while unattached.
  child.stdoutStream.write('{"type":"assistant","note":"third"}\n')
  await new Promise((resolve) => setTimeout(resolve, 20))
  assert.equal(unsolicitedKeys.length, 1)

  const late = createAttachment()
  pendingAttach!(late.attachment)
  await waitFor(() => late.log.lines.length === 3)

  assert.deepEqual(late.log.lines, [
    '{"type":"assistant","note":"first"}',
    '{"type":"assistant","note":"second"}',
    '{"type":"assistant","note":"third"}',
  ])

  // The unsolicited turn now behaves like a normal active turn.
  pool.endTurn('card-1')
  assert.equal(child.killed, false)
  pool.dispose()
})

test('process exit during an active turn notifies the attachment', async () => {
  const pool = createPool()
  const child = createFakeChild()

  await pool.acquireForTurn({
    key: 'card-1',
    signature: 'sig-a',
    sessionId: undefined,
    spawn: async () => child,
  })
  const { attachment, log } = createAttachment()
  pool.beginTurn('card-1', attachment)

  child.emitExit(1)
  await waitFor(() => log.closures.length === 1)

  assert.deepEqual(log.closures, [1])
  assert.equal(pool.hasEntry('card-1'), false)
  pool.dispose()
})

test('process exit while idle removes the entry without firing onUnsolicited', async () => {
  let unsolicitedCount = 0
  const pool = createPool({
    onUnsolicited: () => {
      unsolicitedCount += 1
    },
  })
  const child = createFakeChild()

  await pool.acquireForTurn({
    key: 'card-1',
    signature: 'sig-a',
    sessionId: undefined,
    spawn: async () => child,
  })
  const { attachment } = createAttachment()
  pool.beginTurn('card-1', attachment)
  pool.endTurn('card-1')

  child.emitExit(0)
  await waitFor(() => pool.hasEntry('card-1') === false)

  assert.equal(unsolicitedCount, 0)
  pool.dispose()
})

test('idle process exit reports a terminal loss only while native background work is pending', async () => {
  const idleClosures: Array<{ key: string; code: number | null }> = []
  const pool = createPool({
    onIdleClose: (entry, code) => idleClosures.push({ key: entry.key, code }),
  })
  const child = createFakeChild()

  await pool.acquireForTurn({
    key: 'card-background-pending',
    signature: 'sig-a',
    sessionId: undefined,
    meta: { backgroundWorkPending: false },
    spawn: async () => child,
  })
  const { attachment } = createAttachment()
  pool.beginTurn('card-background-pending', attachment)
  pool.updateMeta('card-background-pending', { backgroundWorkPending: true }, child)
  pool.endTurn('card-background-pending', child)

  child.emitExit(1)
  await waitFor(() => idleClosures.length === 1)

  assert.deepEqual(idleClosures, [{ key: 'card-background-pending', code: 1 }])
  pool.dispose()
})

test('a slower older acquire cannot replace or leak the newer process for the same card', async () => {
  const pool = createPool()
  const olderChild = createFakeChild()
  const newerChild = createFakeChild()
  let resolveOlder!: () => void
  let resolveNewer!: () => void
  const olderGate = new Promise<void>((resolve) => { resolveOlder = resolve })
  const newerGate = new Promise<void>((resolve) => { resolveNewer = resolve })

  const olderAcquire = pool.acquireForTurn({
    key: 'card-1',
    signature: 'sig-old',
    sessionId: undefined,
    spawn: async () => {
      await olderGate
      return olderChild
    },
  })
  const newerAcquire = pool.acquireForTurn({
    key: 'card-1',
    signature: 'sig-new',
    sessionId: undefined,
    spawn: async () => {
      await newerGate
      return newerChild
    },
  })

  resolveNewer()
  const newerResult = await newerAcquire
  resolveOlder()
  const olderResult = await olderAcquire

  assert.equal(newerResult?.child, newerChild)
  assert.equal(olderResult, null)
  assert.equal(olderChild.killed, true)
  assert.equal(pool.beginTurn('card-1', createAttachment().attachment, newerChild), true)
  pool.dispose()
})

test('a delayed settled callback from a replaced entry cannot end the new active turn', async () => {
  const pool = createPool()
  const oldChild = createFakeChild()
  const newChild = createFakeChild()

  await pool.acquireForTurn({
    key: 'card-1',
    signature: 'sig-old',
    sessionId: undefined,
    spawn: async () => oldChild,
  })
  pool.beginTurn('card-1', createAttachment().attachment, oldChild)

  await pool.acquireForTurn({
    key: 'card-1',
    signature: 'sig-new',
    sessionId: undefined,
    spawn: async () => newChild,
  })
  pool.beginTurn('card-1', createAttachment().attachment, newChild)

  pool.endTurn('card-1', oldChild)

  assert.equal(pool.isTurnActive('card-1'), true)
  assert.equal(newChild.killed, false)
  pool.dispose()
})

test('a pending unsolicited turn that loses its process replays lines then reports closure', async () => {
  let pendingAttach: ((attachment: ClaudeTurnAttachment) => void) | null = null
  const pool = createPool({
    onUnsolicited: (_entry, attach) => {
      pendingAttach = attach
    },
  })
  const child = createFakeChild()

  await pool.acquireForTurn({
    key: 'card-1',
    signature: 'sig-a',
    sessionId: undefined,
    spawn: async () => child,
  })
  const { attachment } = createAttachment()
  pool.beginTurn('card-1', attachment)
  pool.endTurn('card-1')

  child.stdoutStream.write('{"type":"assistant","note":"tail"}\n')
  await waitFor(() => pendingAttach !== null)
  child.emitExit(1)

  const late = createAttachment()
  pendingAttach!(late.attachment)
  await waitFor(() => late.log.closures.length === 1)

  assert.deepEqual(late.log.lines, ['{"type":"assistant","note":"tail"}'])
  assert.deepEqual(late.log.closures, [1])
  pool.dispose()
})

test('writeUserMessage writes one JSON line to stdin for the pooled process', async () => {
  const pool = createPool()
  const child = createFakeChild()

  await pool.acquireForTurn({
    key: 'card-1',
    signature: 'sig-a',
    sessionId: undefined,
    spawn: async () => child,
  })

  const written = pool.writeUserMessage('card-1', '{"type":"user"}')
  assert.equal(written, true)
  assert.deepEqual(child.stdinChunks, ['{"type":"user"}\n'])
  pool.dispose()
})

// stdin.write returning false only signals backpressure — Node has already
// queued the chunk. Treating it as failure used to kill the CLI mid-launch for
// long prompts that overflow the pipe's high-water mark.
test('writeUserMessage treats stdin backpressure as success', async () => {
  const pool = createPool()
  const child = createFakeChild()
  child.stdin!.write = (chunk: string) => {
    child.stdinChunks.push(chunk)
    return false
  }

  await pool.acquireForTurn({
    key: 'card-1',
    signature: 'sig-a',
    sessionId: undefined,
    spawn: async () => child,
  })

  const written = pool.writeUserMessage('card-1', '{"type":"user","big":"prompt"}')
  assert.equal(written, true, 'backpressure must not be reported as a failed write')
  assert.deepEqual(child.stdinChunks, ['{"type":"user","big":"prompt"}\n'])
  pool.dispose()
})

test('an idle process is recycled after the idle timeout but stdout resets the timer', async () => {
  const pool = createPool({ idleTimeoutMs: 60 })
  const child = createFakeChild()

  await pool.acquireForTurn({
    key: 'card-1',
    signature: 'sig-a',
    sessionId: undefined,
    spawn: async () => child,
  })
  const { attachment } = createAttachment()
  pool.beginTurn('card-1', attachment)
  pool.endTurn('card-1')

  // Keep the entry warm past the original deadline with idle output, then let
  // the unsolicited turn finish so the idle timer arms again.
  await new Promise((resolve) => setTimeout(resolve, 40))
  child.stdoutStream.write('{"type":"assistant","note":"keepwarm"}\n')
  await new Promise((resolve) => setTimeout(resolve, 40))
  assert.equal(child.killed, false)

  await waitFor(() => child.killed === true, 2_000)
  assert.equal(pool.hasEntry('card-1'), false)
  pool.dispose()
})

// 同一个根因的空闲期变体：后台子 agent 在父回合结束后继续跑，它的输出全是子链行。
// 设计 D6 写的是「任何 stdout 输出都重置空闲计时器」，子链行不是内容，但它证明进程在干活；
// 被当成安静回收的话，后台子 agent 会连同进程一起被杀。
test('idle sidechain output keeps the pooled process warm without waking the owner card', async () => {
  let unsolicited = 0
  const pool = new ClaudeSessionPool({
    onUnsolicited: () => { unsolicited += 1 },
    shouldIgnoreIdleLine: (line) => line.includes('toolu_parent'),
    idleTimeoutMs: 60,
  })
  const child = createFakeChild()
  await pool.acquireForTurn({ key: 'card-1', signature: 'sig-a', sessionId: undefined, spawn: async () => child })
  pool.beginTurn('card-1', createAttachment().attachment)
  pool.endTurn('card-1')

  await new Promise((resolve) => setTimeout(resolve, 40))
  child.stdoutStream.write('{"type":"assistant","parent_tool_use_id":"toolu_parent"}\n')
  await new Promise((resolve) => setTimeout(resolve, 40))
  assert.equal(child.killed, false, '子链行到达后 40ms，进程不该按原来的 60ms 期限被回收')
  assert.equal(unsolicited, 0, '子链行不得把主卡叫醒')

  await waitFor(() => child.killed === true, 2_000)
  pool.dispose()
})

test('idle timeout reports pending native background work before recycling the process', async () => {
  const idleClosures: string[] = []
  const pool = createPool({
    idleTimeoutMs: 30,
    backgroundIdleTimeoutMs: 30,
    onIdleClose: (entry) => idleClosures.push(entry.key),
  })
  const child = createFakeChild()

  await pool.acquireForTurn({
    key: 'card-background-timeout',
    signature: 'sig-a',
    sessionId: undefined,
    meta: { backgroundWorkPending: true },
    spawn: async () => child,
  })

  await waitFor(() => child.killed && idleClosures.length === 1, 2_000)
  assert.deepEqual(idleClosures, ['card-background-timeout'])
  pool.dispose()
})

test('closeAll kills every pooled process', async () => {
  const pool = createPool()
  const childA = createFakeChild()
  const childB = createFakeChild()

  await pool.acquireForTurn({
    key: 'card-a',
    signature: 'sig-a',
    sessionId: undefined,
    spawn: async () => childA,
  })
  await pool.acquireForTurn({
    key: 'card-b',
    signature: 'sig-b',
    sessionId: undefined,
    spawn: async () => childB,
  })

  pool.closeAll()

  assert.equal(childA.killed, true)
  assert.equal(childB.killed, true)
  assert.equal(pool.hasEntry('card-a'), false)
  assert.equal(pool.hasEntry('card-b'), false)
  pool.dispose()
})

test('acquireForTurn waits for an interrupted turn to settle and reuses the process', async (t) => {
  const pool = createPool()
  t.after(() => pool.dispose())
  const first = createFakeChild()

  const initial = await pool.acquireForTurn({
    key: 'card-1',
    signature: 'sig-a',
    sessionId: undefined,
    spawn: async () => first,
  })
  assert.ok(initial)

  const { attachment } = createAttachment()
  pool.beginTurn('card-1', attachment)
  pool.updateSessionId('card-1', 'session-1')
  assert.equal(pool.interruptTurn('card-1', first), true)

  let spawnedAgain = false
  let settled = false
  const pending = pool
    .acquireForTurn({
      key: 'card-1',
      signature: 'sig-a',
      sessionId: 'session-1',
      spawn: async () => {
        spawnedAgain = true
        return createFakeChild()
      },
    })
    .then((result) => {
      settled = true
      return result
    })

  await new Promise((resolve) => setTimeout(resolve, 25))
  assert.equal(settled, false, 'acquire must wait for the interrupted turn to drain')
  assert.equal(first.killed, false, 'a process draining an interrupt must not be killed')

  pool.endTurn('card-1', first)
  const second = await pending

  assert.ok(second)
  assert.equal(second.reused, true)
  assert.equal(second.child, first)
  assert.equal(spawnedAgain, false)
  assert.equal(first.killed, false)
})

test('acquireForTurn spawns fresh once the interrupt drain timer gives up on the process', async (t) => {
  const pool = new ClaudeSessionPool({
    onUnsolicited: () => {},
    interruptDrainTimeoutMs: 30,
  })
  t.after(() => pool.dispose())
  const first = createFakeChild()

  await pool.acquireForTurn({
    key: 'card-1',
    signature: 'sig-a',
    sessionId: undefined,
    spawn: async () => first,
  })
  const { attachment } = createAttachment()
  pool.beginTurn('card-1', attachment)
  pool.updateSessionId('card-1', 'session-1')
  assert.equal(pool.interruptTurn('card-1', first), true)

  const replacement = createFakeChild()
  const second = await pool.acquireForTurn({
    key: 'card-1',
    signature: 'sig-a',
    sessionId: 'session-1',
    spawn: async () => replacement,
  })

  assert.ok(second)
  assert.equal(second.reused, false)
  assert.equal(second.child, replacement)
  assert.equal(first.killed, true)
})

for (const outcome of ['close', 'release', 'dispose', 'newer-acquire', 'changed-signature'] as const) {
  test(`中断收尾等待被 ${outcome} 结束时不会悬挂或抢占新进程`, async (t) => {
    const pool = createPool()
    t.after(() => pool.dispose())
    const child = createFakeChild()
    await pool.acquireForTurn({ key: 'card', signature: 'sig', sessionId: undefined, spawn: async () => child })
    pool.beginTurn('card', createAttachment().attachment, child)
    pool.updateSessionId('card', 'session', child)
    pool.interruptTurn('card', child)

    let spawnCount = 0
    const replacement = createFakeChild()
    const options = {
      key: 'card', signature: 'sig', sessionId: 'session',
      spawn: async () => { spawnCount += 1; return replacement },
    }
    const pending = pool.acquireForTurn(options)
    let newer: ReturnType<typeof pool.acquireForTurn> | undefined
    if (outcome === 'close') child.emitExit(1)
    if (outcome === 'release') pool.releaseEntry('card', child)
    if (outcome === 'dispose') pool.dispose()
    if (outcome === 'newer-acquire') {
      newer = pool.acquireForTurn(options)
      pool.endTurn('card', child)
    }
    if (outcome === 'changed-signature') {
      // 签名变了也要先等同 session 的中断收尾（2026-09-26，见文件末回归），不能当场抢占。
      newer = pool.acquireForTurn({ ...options, signature: 'changed' })
      pool.endTurn('card', child)
    }

    const result = await pending
    if (outcome === 'close') {
      assert.equal(result?.child, replacement)
      assert.equal(result?.reused, false)
      assert.equal(spawnCount, 1)
    } else {
      assert.equal(result, null, '已撤销/过期的等待不能再取得池所有权')
    }
    if (outcome === 'newer-acquire') {
      assert.equal((await newer)?.child, child)
      assert.equal(child.killed, false)
      assert.equal(spawnCount, 0)
    } else if (outcome === 'changed-signature') {
      assert.equal((await newer)?.child, replacement)
      assert.equal(child.killed, true)
      assert.equal(spawnCount, 1)
    }
  })
}

// 2026-09-26 回归：停止后切思考深度（签名变了）再秒发，旧实现当场 kill 正在收尾中断的旧进程并
// 立刻 --resume 同一 session，两个 CLI 并发写同一份转录，API 回 400
// 「system content must contain at least one block」。新进程必须等旧进程收尾并退出后才 spawn。
test('签名变更的同 session 重发会等中断收尾且旧进程退出后才 spawn', async () => {
  const pool = createPool()
  const first = createFakeChild()
  await pool.acquireForTurn({ key: 'card-1', signature: 'sig-a', sessionId: undefined, spawn: async () => first })
  pool.beginTurn('card-1', createAttachment().attachment, first)
  pool.updateSessionId('card-1', 'session-1')
  assert.equal(pool.interruptTurn('card-1', first), true)

  const events: string[] = []
  const replacement = createFakeChild()
  const acquire = pool.acquireForTurn({
    key: 'card-1',
    signature: 'sig-b',
    sessionId: 'session-1',
    spawn: async () => {
      events.push(`spawn:${first.killed ? 'old-closed' : 'old-alive'}`)
      return replacement
    },
  })

  await new Promise((resolve) => setTimeout(resolve, 20))
  assert.deepEqual(events, [])
  assert.equal(first.killed, false)

  pool.endTurn('card-1', first)
  const result = await acquire
  assert.equal(result?.child, replacement)
  assert.deepEqual(events, ['spawn:old-closed'])
  pool.dispose()
})

// 2026-11-20 审查：中断收尾等到的是「兜底计时器把旧进程 kill 了」时，旧实现醒来发现 entry 已不在池里，
// 就跳过「等旧进程退出」直接修档 + --resume 同一 session，而旧进程此刻只是收到了 kill、还没 close。
test('兜底 kill 结束中断收尾等待后，同 session 的新进程要等旧进程真正退出才 spawn', async (t) => {
  const pool = new ClaudeSessionPool({ onUnsolicited: () => {}, interruptDrainTimeoutMs: 30 })
  t.after(() => pool.dispose())
  const first = createFakeChild()
  // kill 已发出，但进程迟迟不退出（Windows 经 shim、或还在刷最后几行转录）。
  first.kill = () => {
    first.killed = true
    return true
  }
  let oldClosed = false
  await pool.acquireForTurn({ key: 'card-1', signature: 'sig-a', sessionId: undefined, spawn: async () => first })
  pool.beginTurn('card-1', createAttachment().attachment, first)
  pool.updateSessionId('card-1', 'session-1')
  assert.equal(pool.interruptTurn('card-1', first), true)

  const events: string[] = []
  const replacement = createFakeChild()
  const acquire = pool.acquireForTurn({
    key: 'card-1',
    signature: 'sig-a',
    sessionId: 'session-1',
    spawn: async () => {
      events.push(`spawn:${oldClosed ? 'old-closed' : 'old-alive'}`)
      return replacement
    },
  })

  await waitFor(() => first.killed)
  await new Promise((resolve) => setTimeout(resolve, 40))
  assert.deepEqual(events, [], '旧进程还没退出，不能 spawn 去 --resume 同一 session')

  oldClosed = true
  first.emitExit(null)
  const result = await acquire
  assert.equal(result?.child, replacement)
  assert.equal(result?.reused, false)
  assert.deepEqual(events, ['spawn:old-closed'])
})

test('兜底 kill 后旧进程始终不退出时，等待有上界，新请求不会被永久挂住', async (t) => {
  const pool = new ClaudeSessionPool({
    onUnsolicited: () => {},
    interruptDrainTimeoutMs: 30,
    respawnCloseWaitMs: 60,
  })
  t.after(() => pool.dispose())
  const first = createFakeChild()
  first.kill = () => {
    first.killed = true
    return true
  }
  await pool.acquireForTurn({ key: 'card-1', signature: 'sig-a', sessionId: undefined, spawn: async () => first })
  pool.beginTurn('card-1', createAttachment().attachment, first)
  pool.updateSessionId('card-1', 'session-1')
  assert.equal(pool.interruptTurn('card-1', first), true)

  const replacement = createFakeChild()
  const result = await pool.acquireForTurn({
    key: 'card-1',
    signature: 'sig-a',
    sessionId: 'session-1',
    spawn: async () => replacement,
  })
  assert.equal(result?.child, replacement)
})

// 2026-10-16：父 agent 用 CronCreate 定的 3 小时自查闹钟不出任何 stdout，30 分钟空闲回收会把它连同进程一起杀掉。
test('pending native background work (e.g. a session cron) keeps the idle process alive for the longer background window', async () => {
  const pool = createPool({ idleTimeoutMs: 40, backgroundIdleTimeoutMs: 400 })
  const child = createFakeChild()
  await pool.acquireForTurn({ key: 'card-cron', signature: 'sig-a', sessionId: undefined, spawn: async () => child })
  const { attachment } = createAttachment()
  pool.beginTurn('card-cron', attachment)
  pool.endTurn('card-cron')
  // 回合收尾后 Stop 钩子才报出 session_crons：此时已按短窗口计时，必须改按长窗口重新计时。
  pool.updateMeta('card-cron', { backgroundWorkPending: true })
  await new Promise((resolve) => setTimeout(resolve, 150))
  assert.equal(child.killed, false)
  await waitFor(() => child.killed === true, 2_000)
  pool.dispose()
})

test('forwards ignored sidechain lines to observer.onSidechainLine without leaking them to turn or idle wake-up', async (t) => {
  let unsolicitedCount = 0
  const pool = new ClaudeSessionPool({
    onUnsolicited: () => { unsolicitedCount += 1 },
    shouldIgnoreIdleLine: (line) => line.includes('"parent_tool_use_id":"toolu_parent"'),
  })
  t.after(() => pool.dispose())
  const child = createFakeChild()
  await pool.acquireForTurn({ key: 'card-side', signature: 'sig-a', sessionId: undefined, spawn: async () => child })
  const topLines: string[] = []
  const sidechainLines: string[] = []
  pool.observeProcess('card-side', child, {
    onLine: (line) => topLines.push(line),
    onSidechainLine: (line) => sidechainLines.push(line),
    dispose: () => {},
  })

  const retryLine = JSON.stringify({
    type: 'tool_progress',
    tool_use_id: 'agent_msg_1',
    parent_tool_use_id: 'toolu_parent',
    subagent_retry: { agent_id: 'a-1', attempt: 1, max_retries: 5, retry_delay_ms: 2000, error_status: 429, error_category: 'rate_limit' },
  })
  child.stdoutStream.write(`${retryLine}\n`)
  await waitFor(() => sidechainLines.length === 1, 1_000)
  assert.deepEqual(sidechainLines, [retryLine])
  assert.deepEqual(topLines, [])
  assert.equal(unsolicitedCount, 0)
})

// pitfall #524（2026-12-03 现场卡 a4a93faa）：父 agent 派了 4 个后台子 agent 后回合结束，用户在空闲卡上
//   发下一条，签名不一致（期间改过设置 / 切过中转站等）→ 池子杀进程 --resume，4 个子 agent 全被杀、面板清空。
test('acquireForTurn keeps the old process on signature change while background agents are still running', async () => {
  const pool = createPool()
  const first = createFakeChild()

  await pool.acquireForTurn({ key: 'card-1', signature: 'sig-a', sessionId: undefined, spawn: async () => first })
  const { attachment } = createAttachment()
  pool.beginTurn('card-1', attachment)
  pool.updateSessionId('card-1', 'session-1')
  pool.endTurn('card-1')
  assert.equal(pool.canReplaceFailedSession('card-1', 'session-1'), true)
  assert.equal(pool.canReplaceFailedSession('card-1', 'other'), false)
  pool.updateMeta('card-1', { backgroundWorkPending: true })
  assert.equal(pool.canReplaceFailedSession('card-1', 'session-1'), false)
  pool.updateMeta('card-1', { backgroundWorkPending: false })
  pool.observeProcess('card-1', first, { onLine: () => {}, dispose: () => {}, hasLiveAgents: () => true })
  assert.equal(pool.canReplaceFailedSession('card-1', 'session-1'), false)

  let spawnedAgain = false
  const second = await pool.acquireForTurn({
    key: 'card-1',
    signature: 'sig-b',
    sessionId: 'session-1',
    spawn: async () => {
      spawnedAgain = true
      return createFakeChild()
    },
  })

  assert.ok(second)
  assert.equal(second.reused, true)
  assert.equal(second.keptForLiveAgents, true)
  assert.equal(spawnedAgain, false)
  assert.equal(first.killed, false)
  pool.dispose()
})

test('acquireForTurn still respawns on signature change once no background agent is running', async () => {
  const pool = createPool()
  const first = createFakeChild()

  await pool.acquireForTurn({ key: 'card-1', signature: 'sig-a', sessionId: undefined, spawn: async () => first })
  const { attachment } = createAttachment()
  pool.beginTurn('card-1', attachment)
  pool.updateSessionId('card-1', 'session-1')
  pool.endTurn('card-1')
  pool.observeProcess('card-1', first, { onLine: () => {}, dispose: () => {}, hasLiveAgents: () => false })

  const second = await pool.acquireForTurn({
    key: 'card-1',
    signature: 'sig-b',
    sessionId: 'session-1',
    spawn: async () => createFakeChild(),
  })

  assert.ok(second)
  assert.equal(second.reused, false)
  assert.equal(first.killed, true)
  pool.dispose()
})

test('acquireForTurn never keeps a live-agent process for a different session', async () => {
  const pool = createPool()
  const first = createFakeChild()

  await pool.acquireForTurn({ key: 'card-1', signature: 'sig-a', sessionId: undefined, spawn: async () => first })
  const { attachment } = createAttachment()
  pool.beginTurn('card-1', attachment)
  pool.updateSessionId('card-1', 'session-1')
  pool.endTurn('card-1')
  pool.observeProcess('card-1', first, { onLine: () => {}, dispose: () => {}, hasLiveAgents: () => true })

  const second = await pool.acquireForTurn({
    key: 'card-1',
    signature: 'sig-a',
    sessionId: 'session-2',
    spawn: async () => createFakeChild(),
  })

  assert.ok(second)
  assert.equal(second.reused, false)
  assert.equal(first.killed, true)
  pool.dispose()
})

// pitfall #524 同根：空闲回收计时只认 backgroundWorkPending（回合开始会被清掉，Stop 钩子没报时不会补回），
//   后台子 agent 跑一条半小时不出声的命令时，30 分钟空闲回收会把进程连同它们一起杀掉。
test('idle recycling waits the longer background window while background agents are still running', async () => {
  const pool = createPool({ idleTimeoutMs: 40, backgroundIdleTimeoutMs: 400 })
  const child = createFakeChild()
  await pool.acquireForTurn({ key: 'card-agents', signature: 'sig-a', sessionId: undefined, spawn: async () => child })
  let live = true
  pool.observeProcess('card-agents', child, { onLine: () => {}, dispose: () => {}, hasLiveAgents: () => live })
  const { attachment } = createAttachment()
  pool.beginTurn('card-agents', attachment)
  pool.endTurn('card-agents')
  await new Promise((resolve) => setTimeout(resolve, 150))
  assert.equal(child.killed, false)
  live = false
  await waitFor(() => child.killed === true, 2_000)
  pool.dispose()
})

test('live agents never keep a process across an official account switch', async () => {
  const pool = createPool()
  const first = createFakeChild()
  try {
    await pool.acquireForTurn({ key:'card', accountHome:'one', signature:'a', sessionId:'session', spawn:async()=>first })
    pool.observeProcess('card',first,{ onLine:()=>{}, dispose:()=>{}, hasLiveAgents:()=>true })
    const second = await pool.acquireForTurn({ key:'card', accountHome:'two', signature:'b', sessionId:'session', spawn:async()=>createFakeChild() })
    assert.equal(second?.reused,false)
  } finally { pool.dispose() }
})

test('account cleanup refuses a live turn and releases only matching idle processes', async () => {
  const pool = createPool()
  const child = createFakeChild()
  const other = createFakeChild()
  try {
    for (const [key, process] of [['a',child],['b',other]] as const)
      await pool.acquireForTurn({ key, accountHome:key, signature:key, sessionId:undefined, spawn:async()=>process })
    pool.beginTurn('a',createAttachment().attachment,child)
    assert.equal(await pool.releaseAccount('a'),false)
    pool.endTurn('a',child)
    const released = pool.releaseAccount('a')
    child.emitExit(0)
    assert.equal(await released,true)
    assert.equal(pool.isCurrentChild('a',child), false)
    assert.equal(pool.isCurrentChild('b',other), true)
  } finally { pool.dispose() }
})

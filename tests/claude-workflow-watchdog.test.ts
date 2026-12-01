import assert from 'node:assert/strict'
import { test } from 'node:test'

import type { ChatRequest, StreamActivity } from '../shared/schema.ts'
import { createClaudeTurnParser, isClaudeSidechainLine } from '../server/providers.ts'

// Regression coverage for the stall watchdog vs. synchronously-awaited background
// tools (the Workflow tool and subagents). In headless `claude -p` mode the CLI
// WAITS for a dispatched Workflow/subagent to finish — emitting no stdout for the
// whole run (default cap 10 min, CLAUDE_CODE_PRINT_BG_WAIT_CEILING_MS) — and the
// result comes back on the same turn. The 120s stall watchdog used to false-kill
// the CLI mid-workflow because Workflow is not a `command` tool and never
// disarmed the watchdog. These tests pin: a Workflow turn stays patient, while an
// ordinary silent turn is still killed.

const baseRequest: ChatRequest = {
  provider: 'claude',
  workspacePath: '.',
  model: '',
  reasoningEffort: 'max',
  thinkingEnabled: true,
  planMode: false,
  language: 'zh-CN',
  systemPrompt: '',
  modelPromptRules: [],
  crossProviderSkillReuseEnabled: true,
  prompt: 'hi',
  attachments: [],
}

const createRecordingSink = () => {
  const record = {
    deltas: [] as string[],
    errors: [] as string[],
    done: false,
    killed: false,
    settled: false,
  }
  return {
    record,
    sink: {
      onSession: () => {},
      onDelta: (content: string) => record.deltas.push(content),
      onLog: () => {},
      onAssistantMessage: () => {},
      onActivity: () => {},
      onDone: () => {
        record.done = true
      },
      onError: (message: string) => {
        record.errors.push(message)
      },
    },
  }
}

const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

const waitFor = async (predicate: () => boolean, timeoutMs = 2_000) => {
  const startedAt = Date.now()
  while (!predicate()) {
    if (Date.now() - startedAt > timeoutMs) {
      throw new Error('Timed out waiting for condition.')
    }
    await delay(10)
  }
}

const initLine = JSON.stringify({ type: 'system', subtype: 'init', session_id: 's1' })
const workflowToolLine = JSON.stringify({
  type: 'assistant',
  message: {
    content: [
      {
        type: 'tool_use',
        id: 'tool-workflow-1',
        name: 'Workflow',
        input: { description: 'diagnose', script: 'export const meta = {}' },
      },
    ],
  },
})
const textDeltaLine = (text: string) =>
  JSON.stringify({
    type: 'stream_event',
    event: { type: 'content_block_delta', delta: { type: 'text_delta', text } },
  })
const resultLine = JSON.stringify({ type: 'result', subtype: 'success' })

test('Workflow elapsed time advances during silence and its terminal snapshot reaches the UI', (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setInterval', 'setTimeout'], now: 1_000_000 })
  const activities: StreamActivity[] = []
  const { record, sink } = createRecordingSink()
  const parser = createClaudeTurnParser({
    request: baseRequest,
    language: 'zh-CN',
    killChild: () => {},
    sink: {
      ...sink,
      onActivity: (activity) => activities.push(activity),
      onDone: () => {
        const last = activities.at(-1)
        assert.equal(last?.kind, 'agents')
        if (last?.kind === 'agents') assert.deepEqual(last.agents, [])
        record.done = true
      },
    },
  })
  try {
    parser.handleLine(workflowToolLine)
    t.mock.timers.tick(90_000)
    const running = activities.at(-1)
    assert.equal(running?.kind, 'agents')
    if (running?.kind === 'agents') {
      assert.deepEqual(running.agents[0]?.activity, ['⏳ 已运行 1分30秒'])
    }
    parser.handleLine(resultLine)
    assert.equal(record.done, true, '结束快照必须先于完成事件送到 UI')
    const count = activities.length
    t.mock.timers.tick(60_000)
    assert.equal(activities.length, count, '结束后不得继续推送运行中快照')
  } finally {
    parser.cancel()
    t.mock.timers.reset()
  }
})

const withShortStallWindow = async (run: () => Promise<void>) => {
  const origStall = process.env.CHILL_VIBE_LOCAL_PROVIDER_STALL_TIMEOUT_MS
  const origFirst = process.env.CHILL_VIBE_LOCAL_PROVIDER_FIRST_BYTE_TIMEOUT_MS
  // 50ms is the minimum the env parser accepts; keep the windows tiny so the
  // watchdog would fire well within the test's own 200ms silent wait.
  process.env.CHILL_VIBE_LOCAL_PROVIDER_STALL_TIMEOUT_MS = '50'
  process.env.CHILL_VIBE_LOCAL_PROVIDER_FIRST_BYTE_TIMEOUT_MS = '50'
  try {
    await run()
  } finally {
    if (origStall === undefined) delete process.env.CHILL_VIBE_LOCAL_PROVIDER_STALL_TIMEOUT_MS
    else process.env.CHILL_VIBE_LOCAL_PROVIDER_STALL_TIMEOUT_MS = origStall
    if (origFirst === undefined) delete process.env.CHILL_VIBE_LOCAL_PROVIDER_FIRST_BYTE_TIMEOUT_MS
    else process.env.CHILL_VIBE_LOCAL_PROVIDER_FIRST_BYTE_TIMEOUT_MS = origFirst
  }
}

test('stall watchdog stays patient while a Workflow tool runs (no false kill)', async () => {
  await withShortStallWindow(async () => {
    const { record, sink } = createRecordingSink()
    const parser = createClaudeTurnParser({
      request: baseRequest,
      sink,
      language: 'zh-CN',
      killChild: () => {
        record.killed = true
      },
      onSettled: () => {
        record.settled = true
      },
    })

    parser.armWatchdog()
    parser.handleLine(initLine)
    // The model dispatches a Workflow; the CLI now waits for it, emitting nothing.
    parser.handleLine(workflowToolLine)

    // Stay silent for far longer than the (50ms) stall window.
    await delay(200)

    assert.deepEqual(record.errors, [], 'watchdog must not fire while a Workflow is awaited')
    assert.equal(record.killed, false, 'the pooled CLI must not be killed mid-workflow')
    assert.equal(parser.settled(), false, 'the turn must still be live')

    // The background workflow finishes and its synthesis streams on the same turn.
    parser.handleLine(textDeltaLine('synthesis complete'))
    parser.handleLine(resultLine)
    await waitFor(() => record.done)

    assert.deepEqual(record.errors, [])
    assert.ok(record.deltas.join('').includes('synthesis complete'))
  })
})

test('stall watchdog still kills an ordinary silent turn (control)', async () => {
  await withShortStallWindow(async () => {
    const { record, sink } = createRecordingSink()
    const parser = createClaudeTurnParser({
      request: baseRequest,
      sink,
      language: 'zh-CN',
      killChild: () => {
        record.killed = true
      },
      onSettled: () => {
        record.settled = true
      },
    })

    parser.armWatchdog()
    parser.handleLine(initLine)
    parser.handleLine(textDeltaLine('hello'))
    // No background tool in flight: prolonged silence must trip the watchdog.
    await delay(200)

    assert.ok(record.errors.length > 0, 'watchdog must fire for a genuinely stalled turn')
    assert.equal(record.killed, true)
    assert.equal(parser.settled(), true)
  })
})

// 子 agent 统一回收（docs/specs/subagent-batch-return）：父 agent 在同一条消息里前台并行派发一批
// Agent，然后整轮都卡在等它们返回。2026-12-01 探针实测这段时间父流只有 CLI 每 30 秒一行的
// tool_progress 心跳（带非空 parent_tool_use_id），子 agent 自己跑长命令时别的什么都没有。
// 心跳到达看门狗有两条路，两条都要钉住：
//   - 单次进程（web）：整行直接进 handleLine；
//   - 桌面版会话池：带 parent_tool_use_id 的行被池当子链丢弃（isClaudeSidechainLine），
//     只通过 attachment.onSidechainActivity → parser.noteSidechainActivity 报存活。
// 心跳停了 = CLI 真死，既有窗口照常兜底。
const foregroundAgentToolLine = JSON.stringify({
  type: 'assistant',
  message: {
    content: [
      {
        type: 'tool_use',
        id: 'toolu_fg_agent_1',
        name: 'Agent',
        input: { description: 'helper', prompt: 'do the thing', run_in_background: false },
      },
    ],
  },
})
const agentHeartbeatLine = (index: number) =>
  JSON.stringify({
    type: 'tool_progress',
    tool_use_id: `toolu_fg_agent_1-heartbeat-${index}`,
    tool_name: 'Agent',
    parent_tool_use_id: 'toolu_fg_agent_1',
    elapsed_time_seconds: (index + 1) * 30,
    heartbeat: true,
    session_id: 's1',
  })

for (const route of ['single-shot', 'pooled'] as const) {
  test(`batch return (${route}): a foreground Agent wait outlives any stall window while the CLI heartbeat keeps arriving`, (t) => {
    const watchdogEnvKeys = [
      'CHILL_VIBE_LOCAL_PROVIDER_STALL_TIMEOUT_MS',
      'CHILL_VIBE_LOCAL_PROVIDER_FIRST_BYTE_TIMEOUT_MS',
      'CHILL_VIBE_LOCAL_PROVIDER_ABSOLUTE_HARD_CAP_MS',
      'CLAUDE_CODE_PRINT_BG_WAIT_CEILING_MS',
    ]
    const savedEnv = watchdogEnvKeys.map((key) => [key, process.env[key]] as const)
    for (const key of watchdogEnvKeys) delete process.env[key]
    t.mock.timers.enable({ apis: ['Date', 'setInterval', 'setTimeout'], now: 1_000_000 })
    const { record, sink } = createRecordingSink()
    const parser = createClaudeTurnParser({
      request: baseRequest,
      sink,
      language: 'zh-CN',
      killChild: () => {
        record.killed = true
      },
    })
    // 与 ClaudeSessionPool.handleStdoutLine 同一个分流：子链行只报存活，其余才是内容。
    const deliver = (line: string) => {
      if (route === 'pooled' && isClaudeSidechainLine(line)) parser.noteSidechainActivity()
      else parser.handleLine(line)
    }
    try {
      assert.equal(isClaudeSidechainLine(agentHeartbeatLine(0)), true, '心跳行带 parent_tool_use_id，会被池当子链丢弃')
      parser.armWatchdog()
      deliver(initLine)
      deliver(foregroundAgentToolLine)

      // 40 分钟：远超普通停滞窗口（2 分钟）、Agent 工具锁存的窗口（11 分钟）和绝对上限（30 分钟）。
      for (let index = 0; index < 80; index += 1) {
        t.mock.timers.tick(30_000)
        deliver(agentHeartbeatLine(index))
      }
      assert.deepEqual(record.errors, [], '心跳还在，看门狗不得触发')
      assert.equal(record.killed, false, '整批前台子 agent 不得被连带杀掉')
      assert.equal(parser.settled(), false)

      // 心跳停了：11 分钟窗口内必须收口，不能因为「在等子 agent」就永远挂着。
      t.mock.timers.tick(11 * 60_000 + 1_000)
      assert.equal(record.errors.length, 1, '心跳停止后既有窗口仍要兜底')
      assert.equal(record.killed, true)
    } finally {
      parser.cancel()
      t.mock.timers.reset()
      for (const [key, value] of savedEnv) {
        if (value === undefined) delete process.env[key]
        else process.env[key] = value
      }
    }
  })
}

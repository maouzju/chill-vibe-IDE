import assert from 'node:assert/strict'
import test from 'node:test'

import {
  createCodexAgentStatusTracker,
  summarizeCodexAgentActivityItem,
} from '../server/codex-agent-status'

const rootThreadId = '00000000-0000-0000-0000-000000000001'
const childThreadId = '00000000-0000-0000-0000-000000000002'
const nestedThreadId = '00000000-0000-0000-0000-000000000003'

const childStarted = (threadId = childThreadId, parentThreadId = rootThreadId) => ({
  method: 'thread/started',
  params: {
    thread: {
      id: threadId,
      parentThreadId,
      agentNickname: threadId === childThreadId ? 'Robie' : 'Bob',
      agentRole: threadId === childThreadId ? 'explorer' : 'worker',
      status: { type: 'active', activeFlags: [] },
    },
  },
})

const subAgentActivity = (
  threadId: string,
  path: string,
  kind: 'started' | 'interacted' | 'interrupted' | 'completed' = 'started',
  senderThreadId = rootThreadId,
) => ({
  method: 'item/completed',
  params: {
    threadId: senderThreadId,
    turnId: `turn-${senderThreadId}`,
    item: {
      id: `subagent-${threadId}-${kind}`,
      type: 'subAgentActivity',
      kind,
      agentThreadId: threadId,
      agentPath: path,
    },
  },
})

const childItem = (item: Record<string, unknown>, method = 'item/completed') => ({
  method,
  params: {
    threadId: childThreadId,
    turnId: 'turn-child',
    item,
  },
})

test('shows a newly started child before its canonical path activity arrives', () => {
  const tracker = createCodexAgentStatusTracker({ rootThreadId })

  const update = tracker.handleNotification(childStarted())

  assert.deepEqual(update.activity?.agents, [
    {
      threadId: childThreadId,
      nickname: 'Robie',
      role: 'explorer',
      status: 'running',
      activity: [],
    },
  ])
})

test('tracks v2 child and nested sub-agent activity in stable first-seen order', () => {
  const tracker = createCodexAgentStatusTracker({ rootThreadId })

  assert.equal(tracker.handleNotification(childStarted()).handled, true)
  tracker.handleNotification(subAgentActivity(childThreadId, '/root/reviewer'))
  tracker.handleNotification(childStarted(nestedThreadId, childThreadId))
  const update = tracker.handleNotification(
    subAgentActivity(nestedThreadId, '/root/reviewer/worker', 'started', childThreadId),
  )

  assert.equal(update.handled, true)
  assert.deepEqual(
    update.activity?.agents.map((agent) => ({
      threadId: agent.threadId,
      path: agent.path,
      status: agent.status,
    })),
    [
      { threadId: childThreadId, path: '/root/reviewer', status: 'running' },
      { threadId: nestedThreadId, path: '/root/reviewer/worker', status: 'running' },
    ],
  )
})

test('ignores unrelated child trees while accepting descendants of tracked agents', () => {
  const tracker = createCodexAgentStatusTracker({ rootThreadId })

  tracker.handleNotification(childStarted('thread-unrelated', 'thread-other-root'))
  tracker.handleNotification(
    subAgentActivity('thread-unrelated-agent', '/other/reviewer', 'started', 'thread-other-root'),
  )

  assert.equal(tracker.getAgent('thread-unrelated'), undefined)
  assert.equal(tracker.getAgent('thread-unrelated-agent'), undefined)
  assert.deepEqual(tracker.snapshot().agents, [])

  tracker.handleNotification(childStarted())
  tracker.handleNotification(subAgentActivity(childThreadId, '/root/reviewer'))
  tracker.handleNotification(childStarted(nestedThreadId, childThreadId))

  assert.equal(tracker.isChildThread(nestedThreadId), true)
})

test('suppresses unknown non-root notifications without creating a phantom running agent', () => {
  const tracker = createCodexAgentStatusTracker({ rootThreadId })
  const update = tracker.handleNotification({
    method: 'item/agentMessage/delta',
    params: {
      threadId: 'thread-unknown',
      turnId: 'turn-unknown',
      itemId: 'message-unknown',
      delta: 'must not leak',
    },
  })

  assert.equal(update.handled, true)
  assert.equal(tracker.getAgent('thread-unknown'), undefined)
  assert.equal(tracker.hasRunningAgents(), false)
  assert.equal(tracker.markRootTurnCompleted(), 'finish')
})

test('a child reporting back to /root never turns the root thread into a tracked agent', () => {
  const tracker = createCodexAgentStatusTracker({ rootThreadId })
  tracker.handleNotification(childStarted())
  tracker.handleNotification(subAgentActivity(childThreadId, '/root/pairings_a'))

  const rootCommand = (id: string) => ({
    method: 'item/completed',
    params: {
      threadId: rootThreadId,
      turnId: 'turn-root',
      item: { id, type: 'commandExecution', command: `npm test ${id}` },
    },
  })
  assert.equal(tracker.handleNotification(rootCommand('before')).handled, false)

  // 2026-09-02 实测 codex 0.144.1：子线程给父线程发消息时，app-server 从子线程视角推
  // subAgentActivity{agentThreadId: <root>, agentPath: "/root", kind: "interacted"}。
  const reportBack = tracker.handleNotification(
    subAgentActivity(rootThreadId, '/root', 'interacted', childThreadId),
  )
  assert.equal(reportBack.handled, true, 'child-side notification stays out of the parent parser')
  assert.equal(tracker.getAgent(rootThreadId), undefined, 'root must never be registered as a sub-agent')
  assert.deepEqual(
    reportBack.activity?.agents.map((agent) => ({ threadId: agent.threadId, activity: agent.activity })),
    [{ threadId: childThreadId, activity: ['Started /root/pairings_a', 'Contacted /root'] }],
    'the interaction is attributed to the child that sent it',
  )

  assert.equal(
    tracker.handleNotification(rootCommand('after')).handled,
    false,
    'root items after the report-back must still reach the normal renderer path',
  )
  assert.equal(
    tracker.handleNotification({
      method: 'item/agentMessage/delta',
      params: { threadId: rootThreadId, turnId: 'turn-root', itemId: 'final', delta: '已修复' },
    }).handled,
    false,
    'root assistant deltas after the report-back must not be swallowed',
  )
  assert.equal(
    tracker.handleNotification({
      method: 'turn/completed',
      params: { threadId: rootThreadId, turn: { id: 'turn-root', status: 'completed', items: [] } },
    }).handled,
    false,
    'root turn/completed must fall through so the run can finish',
  )
})

test('a nested child reporting back to its parent never revives the completed parent', () => {
  // 2026-09-12 实测 codex 0.153.4（rollout 01a0962d-4749 / 01a0962d-a5bb / 01a09652-fef5）：
  //   /root/skills_logic 16:07 完成 → 其孙 /root/skills_logic/audit_progression 16:10~16:19 五次
  //   send_message 回报父线程，app-server 从孙线程视角推 subAgentActivity{agentThreadId: <父>,
  //   agentPath: '/root/skills_logic', kind: 'interacted'}；父线程 idle 时收到消息并不开新回合
  //   （子 rollout 此后没有任何 task_started）。
  const tracker = createCodexAgentStatusTracker({ rootThreadId })
  tracker.handleNotification(childStarted())
  tracker.handleNotification(subAgentActivity(childThreadId, '/root/skills_logic'))
  tracker.handleNotification(childStarted(nestedThreadId, childThreadId))
  tracker.handleNotification(
    subAgentActivity(nestedThreadId, '/root/skills_logic/audit_progression', 'started', childThreadId),
  )
  tracker.handleNotification(subAgentActivity(childThreadId, '/root/skills_logic', 'completed'))
  assert.equal(tracker.getAgent(childThreadId)?.status, 'completed')

  const reportBack = tracker.handleNotification(
    subAgentActivity(childThreadId, '/root/skills_logic', 'interacted', nestedThreadId),
  )

  assert.equal(reportBack.handled, true, 'nested-side notification stays out of the parent parser')
  assert.equal(
    tracker.getAgent(childThreadId)?.status,
    'completed',
    'a report-back from a descendant must not flip the parent back to running',
  )
  assert.deepEqual(
    reportBack.activity?.agents.map((agent) => ({ threadId: agent.threadId, activity: agent.activity })),
    [
      {
        threadId: nestedThreadId,
        activity: ['Started /root/skills_logic/audit_progression', 'Contacted /root/skills_logic'],
      },
    ],
    'the interaction is attributed to the descendant that sent it',
  )

  tracker.handleNotification(
    subAgentActivity(nestedThreadId, '/root/skills_logic/audit_progression', 'completed', childThreadId),
  )
  assert.equal(tracker.hasRunningAgents(), false)
  assert.equal(
    tracker.markRootTurnCompleted(),
    'finish',
    'root completion must not be deferred behind a parent that only received mail',
  )
})

test('a report-back is recognised by canonical path when the nested thread/started never arrived', () => {
  const tracker = createCodexAgentStatusTracker({ rootThreadId })
  tracker.handleNotification(childStarted())
  tracker.handleNotification(subAgentActivity(childThreadId, '/root/skills_logic'))
  // 孙线程没有 thread/started（拿不到 parentThreadId），只从父线程视角拿到 canonical path。
  tracker.handleNotification(
    subAgentActivity(nestedThreadId, '/root/skills_logic/audit_progression', 'started', childThreadId),
  )
  tracker.handleNotification(subAgentActivity(childThreadId, '/root/skills_logic', 'completed'))

  tracker.handleNotification(
    subAgentActivity(childThreadId, '/root/skills_logic', 'interacted', nestedThreadId),
  )

  assert.equal(tracker.getAgent(childThreadId)?.status, 'completed')
  assert.deepEqual(tracker.snapshot().agents.map((agent) => agent.threadId), [nestedThreadId])
})

test('a parent contacting its own child still marks that child as running again', () => {
  // 反向（父 → 子 followup_task）是真的开新回合：2026-09-12 root followup_task /root/visual_ui
  //   15:45:17 → visual_ui task_started 15:45:17.977。祖先判定不能误伤这条。
  const tracker = createCodexAgentStatusTracker({ rootThreadId })
  tracker.handleNotification(childStarted())
  tracker.handleNotification(subAgentActivity(childThreadId, '/root/skills_logic'))
  tracker.handleNotification(childStarted(nestedThreadId, childThreadId))
  tracker.handleNotification(
    subAgentActivity(nestedThreadId, '/root/skills_logic/audit_progression', 'completed', childThreadId),
  )
  assert.equal(tracker.getAgent(nestedThreadId)?.status, 'completed')

  tracker.handleNotification(
    subAgentActivity(nestedThreadId, '/root/skills_logic/audit_progression', 'interacted', childThreadId),
  )

  assert.equal(tracker.getAgent(nestedThreadId)?.status, 'running')
})

test('settling running agents at run end empties the live panel without inventing completion', () => {
  const tracker = createCodexAgentStatusTracker({ rootThreadId })
  tracker.handleNotification(childStarted())
  tracker.handleNotification(subAgentActivity(childThreadId, '/root/worker'))
  assert.equal(tracker.hasRunningAgents(), true)

  const settled = tracker.settleRunningAgents('interrupted')

  assert.deepEqual(settled.agents, [])
  assert.equal(tracker.getAgent(childThreadId)?.status, 'interrupted')
  assert.equal(tracker.hasRunningAgents(), false)
})

test('deduplicates item lifecycle updates and retains only the latest six previews', () => {
  const tracker = createCodexAgentStatusTracker({ rootThreadId })
  tracker.handleNotification(childStarted())
  tracker.handleNotification(subAgentActivity(childThreadId, '/root/reviewer'))

  tracker.handleNotification(childItem({
    id: 'command-1',
    type: 'commandExecution',
    command: 'pnpm test',
    aggregatedOutput: 'must never leak',
  }, 'item/started'))
  tracker.handleNotification(childItem({
    id: 'command-1',
    type: 'commandExecution',
    command: 'pnpm test',
    aggregatedOutput: 'must never leak',
  }))

  for (let index = 2; index <= 7; index += 1) {
    tracker.handleNotification(childItem({
      id: `message-${index}`,
      type: 'agentMessage',
      text: `activity ${index}`,
    }))
  }

  const activity = tracker.snapshot()
  assert.deepEqual(activity.agents[0]?.activity, [
    'activity 2',
    'activity 3',
    'activity 4',
    'activity 5',
    'activity 6',
    'activity 7',
  ])
  assert.doesNotMatch(JSON.stringify(activity), /must never leak/)
})

test('uses reasoning summaries without exposing raw reasoning content', () => {
  const tracker = createCodexAgentStatusTracker({ rootThreadId })
  tracker.handleNotification(childStarted())
  tracker.handleNotification(subAgentActivity(childThreadId, '/root/reviewer'))

  tracker.handleNotification(childItem({
    id: 'reasoning-1',
    type: 'reasoning',
    summary: ['older summary', 'safe summary'],
    content: ['hidden raw reasoning'],
  }))
  tracker.handleNotification(childItem({
    id: 'reasoning-2',
    type: 'reasoning',
    summary: [],
    content: ['raw-only reasoning'],
  }))

  const serialized = JSON.stringify(tracker.snapshot())
  assert.match(serialized, /safe summary/)
  assert.doesNotMatch(serialized, /older summary|hidden raw reasoning|raw-only reasoning/)
})

test('completed sub-agent activity settles a child before root completion', () => {
  const tracker = createCodexAgentStatusTracker({ rootThreadId })
  tracker.handleNotification(childStarted())
  tracker.handleNotification(subAgentActivity(childThreadId, '/root/reviewer'))

  const update = tracker.handleNotification(subAgentActivity(childThreadId, '/root/reviewer', 'completed'))

  assert.equal(tracker.getAgent(childThreadId)?.status, 'completed')
  assert.deepEqual(update.activity?.agents, [])
  assert.equal(update.releaseDeferredRootCompletion, undefined, 'a child cannot finish an active root')
  assert.equal(tracker.markRootTurnCompleted(), 'finish')
  assert.ok(tracker.getAgent(childThreadId)?.activity?.includes('Completed /root/reviewer'))
})

test('completed sub-agent activities release deferred root only once after every nested child settles', () => {
  const tracker = createCodexAgentStatusTracker({ rootThreadId })
  tracker.handleNotification(childStarted())
  tracker.handleNotification(childStarted(nestedThreadId, childThreadId))
  assert.equal(tracker.markRootTurnCompleted(), 'defer')

  const childDone = tracker.handleNotification(subAgentActivity(childThreadId, '/root/reviewer', 'completed'))
  assert.equal(childDone.releaseDeferredRootCompletion, undefined)
  assert.deepEqual(childDone.activity?.agents.map((agent) => agent.threadId), [nestedThreadId])

  const nestedDone = subAgentActivity(nestedThreadId, '/root/reviewer/worker', 'completed', childThreadId)
  assert.equal(tracker.handleNotification({ ...nestedDone, method: 'item/started' }).releaseDeferredRootCompletion, true)
  assert.equal(tracker.handleNotification(nestedDone).releaseDeferredRootCompletion, undefined)
  assert.equal(tracker.hasRunningAgents(), false)
})

test('a completed child may run again when explicitly started or contacted', () => {
  for (const kind of ['started', 'interacted'] as const) {
    const tracker = createCodexAgentStatusTracker({ rootThreadId })
    tracker.handleNotification(childStarted())
    tracker.handleNotification(subAgentActivity(childThreadId, '/root/reviewer', 'completed'))
    assert.equal(tracker.hasRunningAgents(), false)
    tracker.handleNotification(subAgentActivity(childThreadId, '/root/reviewer', kind))
    assert.equal(tracker.hasRunningAgents(), true)
  }
})

test('defers root completion until the final running child settles', () => {
  const tracker = createCodexAgentStatusTracker({ rootThreadId })
  tracker.handleNotification(childStarted())
  tracker.handleNotification(subAgentActivity(childThreadId, '/root/reviewer'))

  assert.equal(tracker.markRootTurnCompleted(), 'defer')

  const update = tracker.handleNotification({
    method: 'turn/completed',
    params: {
      threadId: childThreadId,
      turn: { id: 'turn-child', status: 'completed', items: [] },
    },
  })

  assert.equal(update.handled, true)
  assert.equal(update.releaseDeferredRootCompletion, true)
  assert.deepEqual(update.activity?.agents, [])
  assert.equal(tracker.markRootTurnCompleted(), 'finish')
})

test('keeps root completion deferred until every concurrent child settles', () => {
  const tracker = createCodexAgentStatusTracker({ rootThreadId })
  tracker.handleNotification(childStarted())
  tracker.handleNotification(subAgentActivity(childThreadId, '/root/reviewer'))
  tracker.handleNotification(childStarted(nestedThreadId, rootThreadId))
  tracker.handleNotification(subAgentActivity(nestedThreadId, '/root/tester'))

  assert.equal(tracker.markRootTurnCompleted(), 'defer')

  const firstDone = tracker.handleNotification({
    method: 'turn/completed',
    params: {
      threadId: childThreadId,
      turn: { id: 'turn-child', status: 'completed', items: [] },
    },
  })
  assert.equal(firstDone.releaseDeferredRootCompletion, undefined)
  assert.deepEqual(firstDone.activity?.agents.map((agent) => agent.path), ['/root/tester'])

  const finalDone = tracker.handleNotification({
    method: 'turn/completed',
    params: {
      threadId: nestedThreadId,
      turn: { id: 'turn-tester', status: 'completed', items: [] },
    },
  })
  assert.equal(finalDone.releaseDeferredRootCompletion, true)
  assert.deepEqual(finalDone.activity?.agents, [])
})

test('maps child failures, interruptions, idle, and close without treating them as running', () => {
  const cases = [
    {
      notification: {
        method: 'turn/completed',
        params: {
          threadId: childThreadId,
          turn: {
            id: 'turn-child',
            status: 'failed',
            error: { message: 'tool timeout' },
            items: [],
          },
        },
      },
      status: 'errored',
    },
    {
      notification: subAgentActivity(childThreadId, '/root/reviewer', 'interrupted'),
      status: 'interrupted',
    },
    {
      notification: {
        method: 'thread/status/changed',
        params: { threadId: childThreadId, status: { type: 'idle' } },
      },
      status: 'completed',
    },
    {
      notification: {
        method: 'thread/closed',
        params: { threadId: childThreadId },
      },
      status: 'shutdown',
    },
  ] as const

  for (const entry of cases) {
    const tracker = createCodexAgentStatusTracker({ rootThreadId })
    tracker.handleNotification(childStarted())
    tracker.handleNotification(subAgentActivity(childThreadId, '/root/reviewer'))
    tracker.handleNotification(entry.notification)

    assert.equal(tracker.getAgent(childThreadId)?.status, entry.status)
    assert.deepEqual(tracker.snapshot().agents, [])
  }
})

test('summarizes Codex CLI preview categories with whitespace and length bounds', () => {
  assert.equal(summarizeCodexAgentActivityItem({
    id: 'command',
    type: 'commandExecution',
    command: '  pnpm   test\n--filter focused  ',
    aggregatedOutput: 'ignored output',
  }), '$ pnpm test --filter focused')
  assert.equal(summarizeCodexAgentActivityItem({
    id: 'files',
    type: 'fileChange',
    changes: [{}, {}, {}],
  }), 'Updated 3 file(s)')
  assert.equal(summarizeCodexAgentActivityItem({
    id: 'mcp',
    type: 'mcpToolCall',
    server: 'docs',
    tool: 'search',
  }), 'MCP docs/search')
  assert.equal(summarizeCodexAgentActivityItem({
    id: 'dynamic',
    type: 'dynamicToolCall',
    namespace: 'collaboration',
    tool: 'spawn_agent',
  }), 'Tool collaboration/spawn_agent')
  assert.equal(summarizeCodexAgentActivityItem({
    id: 'user',
    type: 'userMessage',
    content: 'ignore me',
  }), null)

  const long = summarizeCodexAgentActivityItem({
    id: 'long',
    type: 'agentMessage',
    text: '🧠'.repeat(300),
  })
  assert.equal(Array.from(long ?? '').length, 240)

  const family = '👨‍👩‍👧‍👦'
  const graphemeBounded = summarizeCodexAgentActivityItem({
    id: 'grapheme-long',
    type: 'agentMessage',
    text: family.repeat(300),
  })
  const segmenter = new Intl.Segmenter('en', { granularity: 'grapheme' })
  assert.equal([...segmenter.segment(graphemeBounded ?? '')].length, 240)
  assert.equal(graphemeBounded, family.repeat(240))
})

test('thread/started carries the child model and reasoning effort into the status snapshot', () => {
  const tracker = createCodexAgentStatusTracker({ rootThreadId })
  const started = childStarted()
  started.params.thread = {
    ...started.params.thread,
    model: 'gpt-5.6-luna',
    reasoningEffort: 'medium',
  } as typeof started.params.thread & { model: string; reasoningEffort: string }
  tracker.handleNotification(started)

  const [agent] = tracker.snapshot().agents
  assert.equal(agent?.model, 'gpt-5.6-luna')
  assert.equal(agent?.reasoningEffort, 'medium')

  // 后续活动快照不能把模型冲掉。
  tracker.handleNotification(subAgentActivity(childThreadId, '/root/explorer'))
  assert.equal(tracker.snapshot().agents[0]?.model, 'gpt-5.6-luna')
})

test('a child thread without model fields stays free of undefined model keys', () => {
  const tracker = createCodexAgentStatusTracker({ rootThreadId })
  tracker.handleNotification(childStarted())

  const [agent] = tracker.snapshot().agents
  assert.equal(agent !== undefined && 'model' in agent, false)
  assert.equal(agent !== undefined && 'reasoningEffort' in agent, false)
})

test('spawnAgent collab call supplies the child model when thread/started never reports one', () => {
  // 2026-09-25 实测：Codex 子 agent 只经 subAgentActivity 入表，面板无模型；
  // 而父线程的 collabAgentToolCall(spawnAgent) 带着 model/reasoningEffort。
  const tracker = createCodexAgentStatusTracker({ rootThreadId })
  const spawn = {
    method: 'item/completed',
    params: {
      threadId: rootThreadId,
      turnId: 'turn-root',
      item: {
        id: 'spawn-1',
        type: 'collabAgentToolCall',
        tool: 'spawnAgent',
        status: 'completed',
        senderThreadId: rootThreadId,
        receiverThreadIds: [childThreadId],
        prompt: null,
        model: 'gpt-6-sol',
        reasoningEffort: 'high',
        agentsStates: {},
      },
    },
  }
  // 两种先后顺序都要覆盖：spawn 先到，或子 agent 先入表。
  tracker.handleNotification(spawn)
  tracker.handleNotification(subAgentActivity(childThreadId, '/root/broad_review'))
  assert.equal(tracker.snapshot().agents[0]?.model, 'gpt-6-sol')
  assert.equal(tracker.snapshot().agents[0]?.reasoningEffort, 'high')

  const later = createCodexAgentStatusTracker({ rootThreadId })
  later.handleNotification(subAgentActivity(childThreadId, '/root/broad_review'))
  const update = later.handleNotification(spawn)
  assert.equal(update.activity?.agents[0]?.model, 'gpt-6-sol')
})

// CLI 0.156.1 实测：子线程不发 thread/started、也不发 subAgentActivity，只有父线程的
// collabAgentToolCall(spawnAgent) + 子线程自己的 turn/thread 通知。
const spawnCompleted = (receiver = childThreadId, fieldStyle: 'camel' | 'snake' = 'camel') => ({
  method: 'item/completed',
  params: {
    threadId: rootThreadId,
    item: {
      type: 'collabAgentToolCall',
      id: 'call-spawn',
      tool: 'spawnAgent',
      status: 'completed',
      ...(fieldStyle === 'snake'
        ? { sender_thread_id: rootThreadId, receiver_thread_ids: [receiver] }
        : { senderThreadId: rootThreadId, receiverThreadIds: [receiver] }),
      model: 'gpt-6.1-sol',
      reasoningEffort: 'low',
      agentsStates: { [receiver]: { status: 'pendingInit', message: null } },
    },
  },
})
const childTurnCompleted = (threadId = childThreadId) => ({
  method: 'turn/completed',
  params: { threadId, turn: { id: 't', status: 'completed' } },
})

test('registers a sub-agent from the spawnAgent tool call when no thread/started arrives', () => {
  const tracker = createCodexAgentStatusTracker({ rootThreadId })
  const update = tracker.handleNotification(spawnCompleted())
  assert.equal(update.activity?.agents.length, 1)
  assert.equal(update.activity?.agents[0]?.threadId, childThreadId)
  assert.equal(update.activity?.agents[0]?.model, 'gpt-6.1-sol')
  assert.equal(tracker.hasRunningAgents(), true)

  const done = tracker.handleNotification(childTurnCompleted())
  assert.equal(done.activity?.agents.length, 0)
  assert.equal(tracker.hasRunningAgents(), false)
})

test('a sub-agent that finished before the spawn item arrived is not stuck running', () => {
  const tracker = createCodexAgentStatusTracker({ rootThreadId })
  tracker.handleNotification(childTurnCompleted())
  const update = tracker.handleNotification(spawnCompleted())
  assert.equal(tracker.hasRunningAgents(), false)
  assert.equal(update.activity?.agents.length ?? 0, 0)
})
test('registers a snake_case spawnAgent payload from the compatibility parser', () => {
  const tracker = createCodexAgentStatusTracker({ rootThreadId })
  const update = tracker.handleNotification(spawnCompleted(childThreadId, 'snake'))
  assert.equal(update.activity?.agents[0]?.threadId, childThreadId)
  assert.equal(tracker.hasRunningAgents(), true)
})

test('replays an early completed child status even when thread/started arrives before spawn', () => {
  const tracker = createCodexAgentStatusTracker({ rootThreadId })
  tracker.handleNotification(childTurnCompleted())
  tracker.handleNotification(childStarted())
  const update = tracker.handleNotification(spawnCompleted())
  assert.equal(tracker.hasRunningAgents(), false)
  assert.equal(update.activity?.agents.length ?? 0, 0)
})

test('replays an early idle child status as settled when spawn arrives later', () => {
  const tracker = createCodexAgentStatusTracker({ rootThreadId })
  tracker.handleNotification({
    method: 'thread/status/changed',
    params: { threadId: childThreadId, status: { type: 'idle' } },
  })
  const update = tracker.handleNotification(spawnCompleted())
  assert.equal(tracker.hasRunningAgents(), false)
  assert.equal(update.activity?.agents.length ?? 0, 0)
})

test('child error notification with willRetry marks the sub-agent reconnecting and recovers on next item', () => {
  const tracker = createCodexAgentStatusTracker({ rootThreadId })
  tracker.handleNotification(childStarted())

  const retryUpdate = tracker.handleNotification({
    method: 'error',
    params: {
      threadId: childThreadId,
      turnId: 'turn-1',
      willRetry: true,
      error: {
        message: 'Reconnecting... 2/5',
        additionalDetails: 'HTTP 503 Service Unavailable',
      },
    },
  })
  assert.equal(retryUpdate.handled, true)
  assert.equal(retryUpdate.activity?.agents.length, 1)
  assert.equal(retryUpdate.activity?.agents[0]?.status, 'reconnecting')
  assert.equal(tracker.hasRunningAgents(), true)
  assert.ok(
    retryUpdate.activity?.agents[0]?.activity?.some((line) => line.includes('Reconnecting... 2/5') || line.includes('503')),
    `expected reconnect detail in activity: ${JSON.stringify(retryUpdate.activity?.agents[0]?.activity)}`,
  )

  const recovered = tracker.handleNotification({
    method: 'item/started',
    params: {
      threadId: childThreadId,
      item: { id: 'cmd-1', type: 'commandExecution', command: 'pnpm test' },
    },
  })
  assert.equal(recovered.activity?.agents[0]?.status, 'running')
  assert.ok(!recovered.activity?.agents[0]?.activity?.some((line) => line.includes('Reconnecting')))
})

test('child terminal error notification (willRetry: false) settles the sub-agent as errored', () => {
  const tracker = createCodexAgentStatusTracker({ rootThreadId })
  tracker.handleNotification(childStarted())

  const failed = tracker.handleNotification({
    method: 'error',
    params: {
      threadId: childThreadId,
      turnId: 'turn-1',
      willRetry: false,
      error: { message: 'Upstream rejected request' },
    },
  })
  assert.equal(failed.handled, true)
  assert.equal(failed.activity?.agents.length, 0)
  assert.equal(tracker.hasRunningAgents(), false)
  assert.equal(tracker.getAgent(childThreadId)?.status, 'errored')
  assert.equal(tracker.getAgent(childThreadId)?.message, 'Upstream rejected request')
})

test('settleRunningAgents clears stale retry preview when settling a reconnecting sub-agent', () => {
  const tracker = createCodexAgentStatusTracker({ rootThreadId })
  tracker.handleNotification(childStarted())
  tracker.handleNotification({
    method: 'error',
    params: {
      threadId: childThreadId,
      turnId: 'turn-1',
      willRetry: true,
      error: { message: 'Reconnecting... 1/5' },
    },
  })
  assert.equal(tracker.getAgent(childThreadId)?.status, 'reconnecting')
  tracker.settleRunningAgents('interrupted')
  assert.equal(tracker.getAgent(childThreadId)?.status, 'interrupted')
  assert.ok(!tracker.getAgent(childThreadId)?.activity?.some((line) => line.includes('Reconnecting')))
})


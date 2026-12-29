import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createMessage } from '../shared/default-state.ts'
import test from 'node:test'

import {
  canSendEmptyContinuation,
  shouldSyncOllamaStatus,
  createStoppedRunMessage,
  createStructuredActivityMessage,
  createStructuredMessageId,
  finalizeStructuredActivityMessage,
  finalizeStreamedAssistantMessage,
  finishAbandonedAutoCompactRun,
  finishFailedTurnStart,
  getAgentDoneSoundUrl,
  getAllAgentsDoneSoundUrl,
  getCompletionSoundPlan,
  getStreamDonePlan,
  getColumnById,
  getResumeSessionIdForModel,
  isAllAgentWorkComplete,
  isCardRuntimeActive,
  resolveChatReplayMode,
  resolvePaneTabTitle,
  resolveTabMoveSideEffects,
  shouldDropEmptyContinuationWhileStreaming,
  shouldQueueSendToKeepSubagentsAlive,
  shouldTryMidTurnInject,
  willMoveTabAcrossColumns,
  resolveStreamedAssistantMessageTarget,
} from '../src/app-helpers.ts'
import {
  isWakeTimerConditionReady,
  pruneIdleWorkspaceWakeTimerTargets,
} from '../src/components/wake-timer.ts'
import { AUTOMATIONBOARD_TOOL_MODEL, BRAINSTORM_TOOL_MODEL, GIT_TOOL_MODEL, STICKYNOTE_TOOL_MODEL } from '../shared/models.ts'
import type { ChatMessage } from '../shared/schema.ts'
import { getLatestAssistantReply, getLatestAssistantTurnText } from '../src/components/chat-auto-urge.ts'

const makeMessage = (role: ChatMessage['role'], content = ''): ChatMessage => ({
  id: `msg-${role}-${content || 'empty'}`,
  role,
  content,
  createdAt: '2026-06-28T00:00:00.000Z',
})

test('a full replacement repairs a replay gap even if its visible text is unchanged', () => {
  const message = {
    ...makeMessage('assistant', 'end'), id: 'codex:s:item:a',
    meta: { provider: 'codex', itemId: 'a', streamGap: '42', model: 'test' },
  }
  const [repaired] = finalizeStreamedAssistantMessage([message], message.id, 'codex', 's', { itemId: 'a', content: 'end' })
  assert.deepEqual(repaired?.meta, { provider: 'codex', itemId: 'a', model: 'test' })
  assert.equal(message.meta.streamGap, '42')
})

test('a replay gap blocks controls, not the judge excerpt, until the full frame arrives', () => {
  const text = '<chill-vibe-pending>example</chill-vibe-pending>'
  const previous = makeMessage('assistant', '<chill-vibe-confident-close>older</chill-vibe-confident-close>')
  const tail = { ...makeMessage('assistant', text), meta: { streamGap: '16' } }
  const messages = [previous, tail]
  assert.equal(getLatestAssistantReply(messages), '')
  assert.equal(getLatestAssistantTurnText(messages), text)
  const restored = finalizeStreamedAssistantMessage(messages, tail.id, 'codex', 's', { itemId: 'a', content: text })
  assert.equal(getLatestAssistantReply(restored), text)
})

test('streamed text checks the live tail without walking history or trusting a stale active item', () => {
  const target = {
    provider: 'codex' as const, streamId: 'turn', itemId: ' reply ',
    activeItemId: 'reply', activeMessageId: createStructuredMessageId('codex', 'turn', 'reply'),
  }
  let historyReads = 0
  const history = Array.from({ length: 320 }, (_, i) => ({
    ...makeMessage('assistant'), get id() { historyReads++; return 'old-' + i },
  }))
  const tail = { ...makeMessage('assistant'), id: target.activeMessageId }
  const expected = { messageId: tail.id, assistantItemId: 'reply' }
  assert.deepEqual(resolveStreamedAssistantMessageTarget({ ...target, messages: [...history, tail] }), expected)
  assert.equal(historyReads, 0)
  assert.deepEqual(resolveStreamedAssistantMessageTarget({
    ...target, messages: [tail, makeMessage('assistant', 'interleaved')],
  }), expected)
  const stale = resolveStreamedAssistantMessageTarget({ ...target, messages: history })
  assert.equal(stale.messageToAppend?.id, tail.id)
})

test('anonymous chunks cannot target a vanished bubble after a restore', () => {
  const target = { provider: 'claude' as const, streamId: 'stream', activeMessageId: 'missing' }
  const restored = resolveStreamedAssistantMessageTarget({ ...target, messages: [makeMessage('user')] })
  assert.ok(restored.messageToAppend)
  assert.equal(restored.messageToAppend.id, restored.messageId)
  assert.deepEqual(resolveStreamedAssistantMessageTarget({
    ...target, messages: [restored.messageToAppend], activeMessageId: restored.messageId,
  }), { messageId: restored.messageId })
})

test('agent-done sound URL respects the active base path', () => {
  assert.equal(getAgentDoneSoundUrl('/'), '/agent-done.wav')
  assert.equal(getAgentDoneSoundUrl('./'), './agent-done.wav')
  assert.equal(getAgentDoneSoundUrl('/chill-vibe/'), '/chill-vibe/agent-done.wav')
})

test('all-agents-done sound URL respects the active base path', () => {
  assert.equal(getAllAgentsDoneSoundUrl('/'), '/all-agents-done.wav')
  assert.equal(getAllAgentsDoneSoundUrl('./'), './all-agents-done.wav')
  assert.equal(getAllAgentsDoneSoundUrl('/chill-vibe/'), '/chill-vibe/all-agents-done.wav')
})

test('all-agents-done sound asset contains three separated notes', () => {
  const wav = readFileSync(new URL('../public/all-agents-done.wav', import.meta.url))
  assert.equal(wav.toString('ascii', 0, 4), 'RIFF')
  assert.equal(wav.toString('ascii', 8, 12), 'WAVE')

  const sampleRate = wav.readUInt32LE(24)
  const windowFrames = Math.round(sampleRate * 0.01)
  const samples = new Int16Array(
    wav.buffer,
    wav.byteOffset + 44,
    Math.floor((wav.byteLength - 44) / 2),
  )
  const activeWindows: boolean[] = []
  for (let start = 0; start < samples.length; start += windowFrames) {
    let energy = 0
    const end = Math.min(samples.length, start + windowFrames)
    for (let index = start; index < end; index += 1) {
      const sample = samples[index] ?? 0
      energy += sample * sample
    }
    activeWindows.push(Math.sqrt(energy / Math.max(1, end - start)) > 500)
  }

  let noteCount = 0
  let wasActive = false
  for (const active of activeWindows) {
    if (active && !wasActive) {
      noteCount += 1
    }
    wasActive = active
  }
  assert.equal(noteCount, 3)
})

test('completion sound toggles stay independent when the last agent finishes', () => {
  assert.deepEqual(
    getCompletionSoundPlan({
      stopped: false,
      agentDoneSoundEnabled: true,
      allAgentsDoneSoundEnabled: true,
      workspaceDoneSoundEnabled: false,
    }),
    { playAgentDone: true, checkAllAgentsDone: true, checkWorkspaceDone: false },
  )
  assert.deepEqual(
    getCompletionSoundPlan({
      stopped: false,
      agentDoneSoundEnabled: false,
      allAgentsDoneSoundEnabled: true,
      workspaceDoneSoundEnabled: false,
    }),
    { playAgentDone: false, checkAllAgentsDone: true, checkWorkspaceDone: false },
  )
  assert.deepEqual(
    getCompletionSoundPlan({
      stopped: true,
      agentDoneSoundEnabled: true,
      allAgentsDoneSoundEnabled: true,
      workspaceDoneSoundEnabled: false,
    }),
    { playAgentDone: false, checkAllAgentsDone: false, checkWorkspaceDone: false },
  )
})

test('workspace-done sound is gated by its own toggle and manual stops', () => {
  assert.deepEqual(
    getCompletionSoundPlan({
      stopped: false,
      agentDoneSoundEnabled: false,
      allAgentsDoneSoundEnabled: false,
      workspaceDoneSoundEnabled: true,
    }),
    { playAgentDone: false, checkAllAgentsDone: false, checkWorkspaceDone: true },
  )
  assert.deepEqual(
    getCompletionSoundPlan({
      stopped: true,
      agentDoneSoundEnabled: true,
      allAgentsDoneSoundEnabled: true,
      workspaceDoneSoundEnabled: true,
    }),
    { playAgentDone: false, checkAllAgentsDone: false, checkWorkspaceDone: false },
  )
})

test('native background completion pauses the transport without finalizing the logical run', () => {
  assert.deepEqual(
    getStreamDonePlan({ stopped: false, completion: 'background-pending' }),
    {
      kind: 'background-pending',
      finalizeLogicalRun: false,
      runSuccessCallbacks: false,
      releaseQueuedSends: true,
    },
  )
  assert.deepEqual(
    getStreamDonePlan({ stopped: false }),
    {
      kind: 'terminal',
      finalizeLogicalRun: true,
      runSuccessCallbacks: true,
      releaseQueuedSends: true,
    },
  )
  assert.deepEqual(
    getStreamDonePlan({ stopped: true, completion: 'background-pending' }),
    {
      kind: 'stopped',
      finalizeLogicalRun: true,
      runSuccessCallbacks: false,
      releaseQueuedSends: true,
    },
  )
})

test('all-agents-done waits for streams and both queue types to drain', () => {
  const idleCard = { status: 'idle' as const, wakeTimerQueuedSends: [] }

  assert.equal(isAllAgentWorkComplete({
    activeStreamCount: 0,
    queuedSendCount: 0,
    cards: [idleCard],
  }), true)
  assert.equal(isAllAgentWorkComplete({
    activeStreamCount: 1,
    queuedSendCount: 0,
    cards: [idleCard],
  }), false)
  assert.equal(isAllAgentWorkComplete({
    activeStreamCount: 0,
    queuedSendCount: 1,
    cards: [idleCard],
  }), false)
  assert.equal(isAllAgentWorkComplete({
    activeStreamCount: 0,
    queuedSendCount: 0,
    cards: [{ status: 'streaming' as const, wakeTimerQueuedSends: [] }],
  }), false)
  assert.equal(isAllAgentWorkComplete({
    activeStreamCount: 0,
    queuedSendCount: 0,
    cards: [{ status: 'idle' as const, wakeTimerQueuedSends: [{ id: 'wake-1' }] }],
  }), false)
  assert.equal(isAllAgentWorkComplete({
    activeStreamCount: 0,
    queuedSendCount: 0,
    cards: [{ status: 'idle' as const, backgroundWorkPending: true, wakeTimerQueuedSends: [] }],
  }), false)
})

test('idle card runtime activity includes running subagents and active board runs', () => {
  const runningSubagents: ChatMessage = {
    id: 'agents-1',
    role: 'assistant',
    content: '',
    createdAt: '2026-12-29T00:00:00.000Z',
    meta: {
      provider: 'claude',
      kind: 'agents',
      itemId: 'agent-status:claude',
      structuredData: JSON.stringify({
        itemId: 'agent-status:claude',
        kind: 'agents',
        status: 'completed',
        view: 'status',
        agents: [{ threadId: 'task-1', status: 'running', activity: [] }],
      }),
    },
  }
  const idleWithSubagents = {
    id: 'card-a',
    status: 'idle' as const,
    messages: [runningSubagents],
  } as never
  assert.equal(isCardRuntimeActive(idleWithSubagents, { 'card-a': idleWithSubagents }), true)

  const plainIdle = { id: 'card-b', status: 'idle' as const, messages: [] } as never
  assert.equal(isCardRuntimeActive(plainIdle, { 'card-b': plainIdle }), false)

  const worker = { id: 'worker', status: 'streaming' as const, messages: [] } as never
  const boardCard = {
    id: 'board',
    model: AUTOMATIONBOARD_TOOL_MODEL,
    status: 'idle' as const,
    messages: [],
    automationBoard: {
      items: [{ id: 'item-1', cardId: 'worker', lane: 'running' }],
    },
  } as never
  assert.equal(isCardRuntimeActive(boardCard, { board: boardCard, worker }), true)
  assert.equal(
    isCardRuntimeActive(boardCard, { board: boardCard, worker: { ...(worker as object), status: 'idle' } as never }),
    false,
  )
})

test('willMoveTabAcrossColumns only accepts a move the reducer will really perform', () => {
  const pane = (id: string, tabs: string[]) => ({
    type: 'pane' as const,
    id,
    tabs,
    activeTabId: tabs[0] ?? '',
    tabHistory: [],
  })
  const state = {
    columns: [
      { id: 'column-1', layout: pane('pane-1', ['card-1']), cards: { 'card-1': { id: 'card-1' } } },
      { id: 'column-2', layout: pane('pane-2', []), cards: {} },
    ],
  }
  const move = {
    sourceColumnId: 'column-1',
    sourcePaneId: 'pane-1',
    tabId: 'card-1',
    targetColumnId: 'column-2',
    targetPaneId: 'pane-2',
  }

  assert.equal(willMoveTabAcrossColumns(state, move), true)
  assert.equal(
    willMoveTabAcrossColumns(state, { ...move, targetColumnId: 'column-1', targetPaneId: 'pane-1' }),
    false,
    'a same-column move keeps the run in place',
  )
  assert.equal(
    willMoveTabAcrossColumns(state, { ...move, targetPaneId: 'pane-gone' }),
    false,
    'a stale target pane aborts the move, so the run must not be stopped',
  )
  assert.equal(
    willMoveTabAcrossColumns(state, { ...move, sourcePaneId: 'pane-gone' }),
    false,
    'a stale source pane aborts the move, so the run must not be stopped',
  )
  assert.equal(willMoveTabAcrossColumns(state, { ...move, tabId: 'card-gone' }), false)
  assert.equal(
    willMoveTabAcrossColumns(
      {
        columns: [
          { ...state.columns[0]!, cards: { 'card-1': { id: 'card-1', model: AUTOMATIONBOARD_TOOL_MODEL } } },
          state.columns[1]!,
        ],
      },
      move,
    ),
    false,
    'the reducer refuses to move a board card across columns, so nothing must be stopped',
  )
})

// 停掉一次运行实际上是**两个**必须成对出现的动作：拆流 + 清队列。closeStream 只做前者，
// 而 dispatchNextQueuedSend 只挂在 SSE 的终态回调上，本地 close 之后永远不会再触发，
// 所以漏掉后者就等于让排队消息永久停摆。这条把"成对"钉死在决策函数上。
// 旧版这里是对 App.tsx 源码做 assert.match 的文本快照：它对等价重构会误红，又证明不了
// 任何行为，而且恰恰漏掉了 clearQueuedSends 这一半——照样全绿。
test('a cross-workspace tab move must stop the run and clear its queued sends together', () => {
  const pane = (id: string, tabs: string[]) => ({
    type: 'pane' as const,
    id,
    tabs,
    activeTabId: tabs[0] ?? '',
    tabHistory: [],
  })
  const state = {
    columns: [
      { id: 'column-1', layout: pane('pane-1', ['card-1']), cards: { 'card-1': { id: 'card-1' } } },
      { id: 'column-2', layout: pane('pane-2', []), cards: {} },
    ],
  }
  const move = {
    sourceColumnId: 'column-1',
    sourcePaneId: 'pane-1',
    tabId: 'card-1',
    targetColumnId: 'column-2',
    targetPaneId: 'pane-2',
  }

  assert.deepEqual(resolveTabMoveSideEffects(state, move), {
    stopBackgroundRun: true,
    clearQueuedSends: true,
  })

  // 移动被 reducer 拒绝的每一种情形，都绝不能杀掉用户还在跑的 agent、也不能吞掉它的队列。
  for (const [label, rejected] of [
    ['same column', { ...move, targetColumnId: 'column-1', targetPaneId: 'pane-1' }],
    ['stale target pane', { ...move, targetPaneId: 'pane-gone' }],
    ['stale source pane', { ...move, sourcePaneId: 'pane-gone' }],
    ['missing card', { ...move, tabId: 'card-gone' }],
  ] as const) {
    assert.deepEqual(
      resolveTabMoveSideEffects(state, rejected),
      { stopBackgroundRun: false, clearQueuedSends: false },
      `${label}: a rejected move must have no side effects at all`,
    )
  }
})

/**
 * 驱动真正的收尾编排。'compacting' 是那张自动压缩回合刚被放弃的卡，'waiter' 挂着
 * 「等工作区里其他 Agent 跑完」的唤醒条件。
 *
 * 和真实的 App 一样：commit 之后那张卡瞬间是 idle；排在后面的用户消息要到下一个微任务才
 * 真正发出去，那时卡才变回 streaming。flush 用的是真实的唤醒判据（wake-timer.ts），所以
 * 测试看的是「等待方有没有在这个 idle 的瞬间被放行」，而不是某个函数调没调。
 */
const runAbandonedAutoCompact = ({ queuedSendCount }: { queuedSendCount: number }) => {
  const trace: string[] = []
  let compactingStatus: 'streaming' | 'idle' = 'streaming'
  let waiterPendingTargetIds = ['compacting']
  let waiterWoken = false

  finishAbandonedAutoCompactRun({
    queuedSendCount,
    actions: ['settle-compact-run'],
    buildWaiterReleaseActions: () => ['release-waiters'],
    commitActions: (actions) => {
      trace.push(`commit:${actions.join('+')}`)
      compactingStatus = 'idle'

      if (actions.includes('release-waiters')) {
        waiterPendingTargetIds = []
      }
    },
    dispatchNextQueuedSend: () => {
      // 只是排了一个微任务：这一刻卡片还是 idle。
      trace.push('dispatchNextQueuedSend')
    },
    flushReadyWakeTimers: () => {
      trace.push('flushReadyWakeTimers')
      waiterPendingTargetIds = pruneIdleWorkspaceWakeTimerTargets({
        mode: 'workspace-agents',
        explicitTargets: false,
        targetIds: waiterPendingTargetIds,
        cards: [{ id: 'compacting', status: compactingStatus, isAgent: true }],
      })
      waiterWoken = isWakeTimerConditionReady({
        mode: 'workspace-agents',
        ownerStatus: 'idle',
        pendingTargetIds: waiterPendingTargetIds,
        activePeerIds: compactingStatus === 'streaming' ? ['compacting'] : [],
        wakeAt: undefined,
        nowMs: 0,
      })
    },
  })

  return { trace, waiterPendingTargetIds, waiterWoken }
}

// 症状：卡 A 的自动压缩失败（或压根没发出去）时，挂着「等工作区其他 Agent 完成」的卡 B 当场被
//   唤醒——可 A 排在压缩后面的那条用户消息下一个微任务就要发出去，A 根本没闲下来。
// 根因（2026-11-12 独立审查）：收尾把 A 置回 idle 之后紧跟着同步刷了一遍唤醒条件；
//   判据只认「此刻在不在跑」，不认「马上要发的排队消息」。
test('an abandoned auto-compact run does not wake cards waiting on it while its queued send is about to go out', () => {
  const { trace, waiterPendingTargetIds, waiterWoken } = runAbandonedAutoCompact({ queuedSendCount: 1 })

  assert.equal(waiterWoken, false, 'the waiter must keep waiting: the card is about to run the queued user message')
  assert.deepEqual(waiterPendingTargetIds, ['compacting'], 'the card stays on the waiter list')
  assert.deepEqual(trace, ['commit:settle-compact-run', 'dispatchNextQueuedSend'])
})

// 反过来：排队的消息在压缩期间被撤回输入框的话，这张卡后面不会再有「真正的完成」来广播，
// 等它的人必须在这里放行，否则要白等到兜底超时。
test('an abandoned auto-compact run with nothing queued releases the cards waiting on it', () => {
  const { trace, waiterPendingTargetIds, waiterWoken } = runAbandonedAutoCompact({ queuedSendCount: 0 })

  assert.equal(waiterWoken, true)
  assert.deepEqual(waiterPendingTargetIds, [])
  assert.deepEqual(trace, [
    'commit:settle-compact-run+release-waiters',
    'dispatchNextQueuedSend',
    'flushReadyWakeTimers',
  ])
})

// 症状：一轮的启动请求（POST /api/chat、续传、恢复）直接失败后，卡片停在 error，
//   等它的超管要白等兜底超时才醒，排在后面的延后消息也一直挂着。
// 根因（2026-11-20 审查）：attachStream 的 onError 终态分支会放行等待者并派发队列，
//   启动失败的 catch 只置 error、排兜底重试，三件事一件没做。
test('a failed turn start releases its waiters when nothing is queued', () => {
  const trace: string[] = []

  finishFailedTurnStart({
    queuedSendCount: 0,
    actions: ['mark-error'],
    buildWaiterReleaseActions: () => ['release-waiters'],
    commitActions: (actions) => trace.push(`commit:${actions.join('+')}`),
    dispatchNextQueuedSend: () => trace.push('dispatchNextQueuedSend'),
    flushReadyWakeTimers: () => trace.push('flushReadyWakeTimers'),
  })

  assert.deepEqual(trace, [
    'commit:mark-error+release-waiters',
    'dispatchNextQueuedSend',
    'flushReadyWakeTimers',
  ])
})

test('a failed turn start hands off to the next queued send instead of waking waiters early', () => {
  const trace: string[] = []

  finishFailedTurnStart({
    queuedSendCount: 2,
    actions: ['mark-error'],
    buildWaiterReleaseActions: () => ['release-waiters'],
    commitActions: (actions) => trace.push(`commit:${actions.join('+')}`),
    dispatchNextQueuedSend: () => trace.push('dispatchNextQueuedSend'),
    flushReadyWakeTimers: () => trace.push('flushReadyWakeTimers'),
  })

  assert.deepEqual(trace, ['commit:mark-error', 'dispatchNextQueuedSend'])
})

// 启动失败的出口：sendMessage / resumeInterruptedSession / recoverLiveStream 的 catch，
// 以及 recoverLiveStream 的「本地 CLI 不可用」（同样排了兜底重试）。各写各的就是这个缺陷的来源。
test('every failed turn-start exit in App.tsx goes through the shared settle step', () => {
  const appSource = readFileSync(new URL('../src/App.tsx', import.meta.url), 'utf8')

  assert.equal(appSource.match(/\bfinishFailedTurnStart\(\{/g)?.length ?? 0, 4)
})

// 症状：报错卡上输入 /status、或消息被收进待唤醒队列后，兜底续传被撤销清零，
//   卡片永远停在 error，横幅却还显示「HH:MM 自动续传」。
// 根因（2026-11-20 审查）：撤销放在 sendMessage 第一行，排在几条不起新回合的提前 return 之前。
// 2026-12-05：用户明确要求「永远别丢原会话」。手动重连 / 兜底续传与自动续传都不得再传 clearSessionId: true，
// 且 recoverLiveStream 必须经 resolveRecoverySessionAction 守住「有可恢复原会话就绝不清空」不变量。
test('manual and automatic stream recovery never pass clearSessionId and delegate to resolveRecoverySessionAction', () => {
  const appSource = readFileSync(new URL('../src/App.tsx', import.meta.url), 'utf8')
  const start = appSource.indexOf('const manuallyRecoverStream = useCallback(')
  const end = appSource.indexOf('manuallyRecoverStreamRef.current = manuallyRecoverStream', start)
  assert.ok(start >= 0 && end > start, 'manuallyRecoverStream should still be found')
  const body = appSource.slice(start, end)

  const planAt = body.indexOf('resolveManualRecoveryPlan({')
  const inPlaceAt = body.indexOf('recoverLiveStreamRef.current?.(columnId, cardId)')
  const checkpointAt = body.indexOf('preferNativeCheckpoint: true')
  assert.ok(planAt >= 0, 'manual recovery should consult resolveManualRecoveryPlan')
  assert.ok(inPlaceAt > planAt, 'the in-place resume should follow the plan')
  assert.ok(checkpointAt > inPlaceAt, 'native checkpoint stays the fallback branch')
  assert.equal(body.includes('clearSessionId: true'), false, 'manual recovery must never request clearSessionId')

  const recoverStart = appSource.indexOf('const recoverLiveStream = useCallback(async (')
  const recoverEnd = appSource.indexOf('recoverLiveStreamRef.current = recoverLiveStream', recoverStart)
  assert.ok(recoverStart >= 0 && recoverEnd > recoverStart, 'recoverLiveStream should still be found')
  const recoverBody = appSource.slice(recoverStart, recoverEnd)
  assert.ok(
    recoverBody.includes('resolveRecoverySessionAction({'),
    'recoverLiveStream must enforce session preservation through resolveRecoverySessionAction',
  )
})

test('plain sends do not yield to a redundant async slash check before dispatch', () => {
  const source = readFileSync(new URL('../src/App.tsx', import.meta.url), 'utf8')
  const send = source.slice(source.indexOf('const sendMessage = async ('), source.indexOf('const sendOrigin = options.origin'))
  assert.match(send, /if\s*\(\s*parsedSlashCommand\s*&&[^{}]*await handleLocalSlashCommand\(columnId, card, parsedSlashCommand\)/)
})

test('sendMessage only retires the fallback retry once it is really starting a new turn', () => {
  const appSource = readFileSync(new URL('../src/App.tsx', import.meta.url), 'utf8')
  const start = appSource.indexOf('const sendMessage = async (')
  const end = appSource.indexOf('sendMessageRef.current = sendMessage', start)
  assert.ok(start >= 0 && end > start, 'sendMessage should still be found')
  const body = appSource.slice(start, end)

  const cancelAt = body.indexOf('cancelFallbackRetry(cardId, { resetCount: true })')
  assert.ok(cancelAt >= 0, 'sendMessage should still retire the fallback retry')
  for (const earlyReturn of [
    'handleLocalSlashCommand(columnId, card, parsedSlashCommand)',
    'enqueueWakeTimerSend(',
    'shouldDropEmptyContinuationWhileStreaming({',
  ]) {
    const at = body.indexOf(earlyReturn)
    assert.ok(at >= 0, `${earlyReturn} should still be in sendMessage`)
    assert.ok(cancelAt > at, `the fallback retry must survive the ${earlyReturn} early return`)
  }
})

// 放弃自动压缩的出口有两个（压缩回合出错 / 流丢了；压缩请求压根没发出去）。两处各写各的
// 正是这个缺陷能同时出现在两处的原因，所以都得走上面那个编排。
test('both abandoned auto-compact exits in App.tsx go through the shared settle step', () => {
  const appSource = readFileSync(new URL('../src/App.tsx', import.meta.url), 'utf8')

  assert.equal(appSource.match(/\bfinishAbandonedAutoCompactRun\(\{/g)?.length ?? 0, 2)
})

// 自动压缩回合是 App 替用户发的 /compact：请求体要带上来源，服务端才不把它当成用户消息
// 镜像给手机监工、手机也才不会为它响铃 / 弹「跑完了」。能发出自动压缩回合的只有正常发送
// 那一处 requestChat（压缩回合出错走「放弃」，不走另两处的流恢复）。
test('the auto-compact send tags its chat request with the auto-compact origin', () => {
  const appSource = readFileSync(new URL('../src/App.tsx', import.meta.url), 'utf8')
  const sendStart = appSource.indexOf("const isAutoCompactSend = sendOrigin === 'auto-compact'")
  assert.ok(sendStart >= 0, 'sendMessage should still derive isAutoCompactSend')
  const requestStart = appSource.indexOf('requestChat({', sendStart)
  const requestEnd = appSource.indexOf('if (response.streamId !== streamId)', requestStart)
  assert.ok(requestStart >= 0 && requestEnd > requestStart, 'the send path should still call requestChat')

  assert.match(
    appSource.slice(requestStart, requestEnd),
    /\.\.\.\(isAutoCompactSend \? \{ origin: 'auto-compact'(?: as const)? \} : \{\}\)/,
  )
})

test('getColumnById resolves a board column by its id', () => {
  const columns = [
    { id: 'column-1', title: 'One' },
    { id: 'column-2', title: 'Two' },
  ]

  assert.equal(getColumnById(columns, 'column-2')?.id, 'column-2')
  assert.equal(getColumnById(columns, 'missing'), undefined)
})

test('getResumeSessionIdForModel refuses model-unknown sessions when the requested model is explicit', () => {
  assert.equal(
    getResumeSessionIdForModel(
      { sessionId: 'legacy-session-without-model', sessionModel: undefined },
      'claude-opus-4-8',
    ),
    undefined,
  )
})

test('getResumeSessionIdForModel returns the native session only for the matching model', () => {
  assert.equal(
    getResumeSessionIdForModel(
      { sessionId: 'claude-session-opus-48', sessionModel: 'claude-opus-4-8' },
      'claude-opus-4-8',
    ),
    'claude-session-opus-48',
  )
  assert.equal(
    getResumeSessionIdForModel(
      { sessionId: 'claude-session-opus-47', sessionModel: 'claude-opus-4-7' },
      'claude-opus-4-8',
    ),
    undefined,
  )
})

test('createStructuredMessageId gives assistant snapshots a stable stream item id', () => {
  assert.equal(
    createStructuredMessageId('claude', 'stream-1', 'assistant-item-1'),
    'claude:stream-1:item:assistant-item-1',
  )
})

test('resolveChatReplayMode uses high-fidelity replay for every pending cross-model transfer', () => {
  const fromClaude = {
    sourceProvider: 'claude' as const,
    sourceModel: 'claude-fable-5',
    sourceSessionId: 'fable-session',
  }
  const fromCodex = {
    sourceProvider: 'codex' as const,
    sourceModel: 'gpt-5-codex',
    sourceSessionId: 'codex-session',
  }

  assert.equal(
    resolveChatReplayMode({ provider: 'codex', contextTransfer: fromClaude }, undefined),
    'model-transfer',
  )
  assert.equal(
    resolveChatReplayMode({ provider: 'codex', contextTransfer: fromClaude }, 'codex-session'),
    'fallback',
  )
  // Codex/Sol -> Claude/Fable is the same lossy seeded replay in the other
  // direction: without protection the ~6000-character budget drops the oldest
  // user turns, so the first request of the conversation silently disappears.
  assert.equal(
    resolveChatReplayMode({ provider: 'claude', contextTransfer: fromCodex }, undefined),
    'model-transfer',
  )
  // Switching models inside the same provider also seeds a fresh session.
  assert.equal(
    resolveChatReplayMode({ provider: 'claude', contextTransfer: fromClaude }, undefined),
    'model-transfer',
  )
  assert.equal(
    resolveChatReplayMode({ provider: 'claude', contextTransfer: fromCodex }, 'claude-session'),
    'fallback',
  )
  assert.equal(resolveChatReplayMode({ provider: 'claude', contextTransfer: undefined }, undefined), 'fallback')
})

test('Codex deltas reuse one message target when command activity interrupts the same item', () => {
  const first = resolveStreamedAssistantMessageTarget({
    messages: [],
    provider: 'codex',
    streamId: 'stream-1',
    itemId: 'assistant-item-1',
    model: 'gpt-5.6-sol',
  })

  assert.equal(first.messageId, 'codex:stream-1:item:assistant-item-1')
  assert.equal(first.assistantItemId, 'assistant-item-1')
  assert.equal(first.messageToAppend?.meta?.itemId, 'assistant-item-1')

  const interruptedMessages: ChatMessage[] = [
    {
      ...first.messageToAppend!,
      content: '用 Demo 两天完成',
    },
    {
      id: 'codex:stream-1:item:command-1',
      role: 'assistant',
      content: '',
      createdAt: '2026-07-15T02:30:02.304Z',
      meta: {
        provider: 'codex',
        kind: 'command',
        itemId: 'command-1',
      },
    },
  ]

  const resumed = resolveStreamedAssistantMessageTarget({
    messages: interruptedMessages,
    provider: 'codex',
    streamId: 'stream-1',
    itemId: 'assistant-item-1',
    model: 'gpt-5.6-sol',
  })

  assert.equal(resumed.messageId, first.messageId)
  assert.equal(resumed.messageToAppend, undefined)

  const finalized = finalizeStreamedAssistantMessage(
    interruptedMessages,
    resumed.messageId,
    'codex',
    'stream-1',
    {
      itemId: 'assistant-item-1',
      content: '用 Demo 两天完成，项目几个月收不了尾。',
    },
    'gpt-5.6-sol',
  )
  assert.equal(finalized.filter((message) => message.meta?.itemId === 'assistant-item-1').length, 1)
  assert.equal(finalized[0]?.content, '用 Demo 两天完成，项目几个月收不了尾。')
})

test('a new Codex item cannot append into the previous completed assistant message', () => {
  const previousMessageId = createStructuredMessageId('codex', 'stream-1', 'assistant-item-1')
  const target = resolveStreamedAssistantMessageTarget({
    messages: [
      {
        id: previousMessageId,
        role: 'assistant',
        content: 'Previous sub-agent report',
        createdAt: '2026-07-15T02:29:52.588Z',
        meta: {
          provider: 'codex',
          itemId: 'assistant-item-1',
        },
      },
    ],
    provider: 'codex',
    streamId: 'stream-1',
    itemId: 'assistant-item-2',
    activeMessageId: previousMessageId,
    activeItemId: 'assistant-item-1',
  })

  assert.equal(target.messageId, 'codex:stream-1:item:assistant-item-2')
  assert.notEqual(target.messageId, previousMessageId)
  assert.equal(target.messageToAppend?.meta?.itemId, 'assistant-item-2')
})

test('createStoppedRunMessage uses the user-interrupted copy for follow-up interrupts', () => {
  const interrupted = createStoppedRunMessage('zh-CN', 'user-interrupt')
  const stopped = createStoppedRunMessage('zh-CN')

  assert.equal(interrupted.role, 'system')
  assert.equal(interrupted.content, '用户打断')
  assert.equal(interrupted.meta?.kind, 'run-stopped')
  assert.equal(interrupted.meta?.stopReason, 'user-interrupt')
  assert.equal(stopped.content, '这次运行已停止。')
  assert.equal(stopped.meta?.stopReason, 'manual')
})

test('ask-user activities reuse a stable message id within the same stream', () => {
  const first = createStructuredActivityMessage('claude', 'stream-1', {
    itemId: 'tooluse_first',
    kind: 'ask-user',
    status: 'completed',
    question: 'Which direction should we take?',
    header: 'Clarify scope',
    multiSelect: false,
    options: [
      { label: 'Option A', description: 'Keep the current layout.' },
      { label: 'Option B', description: 'Switch to a VSCode-like layout.' },
    ],
  })

  const second = createStructuredActivityMessage('claude', 'stream-1', {
    itemId: 'tooluse_second',
    kind: 'ask-user',
    status: 'completed',
    question: 'Which direction should we take?',
    header: 'Clarify scope',
    multiSelect: false,
    options: [
      { label: 'Option A', description: 'Keep the current layout.' },
      { label: 'Option B', description: 'Switch to a VSCode-like layout.' },
    ],
  })

  const planApproval = createStructuredActivityMessage('claude', 'stream-1', {
    itemId: 'tooluse_plan',
    kind: 'ask-user',
    status: 'completed',
    question: 'Plan is ready for review',
    header: 'Plan approval',
    multiSelect: false,
    options: [
      { label: 'Approve plan', description: '' },
      { label: 'Reject plan', description: '' },
    ],
    planFile: 'C:/Users/demo/.claude/plans/test.md',
  })

  assert.equal(first.id, second.id)
  assert.notEqual(first.id, planApproval.id)
})

test('todo activities reuse a stable message id within the same stream', () => {
  const first = createStructuredActivityMessage('claude', 'stream-1', {
    itemId: 'tooluse_todo_1',
    kind: 'todo',
    status: 'completed',
    items: [
      {
        id: 'todo-1',
        content: 'Inspect the provider stream',
        status: 'completed',
      },
      {
        id: 'todo-2',
        content: 'Render a VS Code-like task list',
        activeForm: 'Rendering a VS Code-like task list',
        status: 'in_progress',
      },
    ],
  })

  const second = createStructuredActivityMessage('claude', 'stream-1', {
    itemId: 'tooluse_todo_2',
    kind: 'todo',
    status: 'completed',
    items: [
      {
        id: 'todo-1',
        content: 'Inspect the provider stream',
        status: 'completed',
      },
      {
        id: 'todo-2',
        content: 'Render a VS Code-like task list',
        status: 'completed',
      },
    ],
  })

  assert.equal(first.id, second.id)
})

test('finalizeStreamedAssistantMessage replaces the live streamed bubble in place', () => {
  const existingMessages = [
    {
      id: 'assistant-live-1',
      role: 'assistant' as const,
      content: 'First paragraph Second paragraph',
      createdAt: '2026-04-13T00:00:00.000Z',
      meta: {
        provider: 'codex' as const,
      },
    },
  ]

  const nextMessages = finalizeStreamedAssistantMessage(
    existingMessages,
    'assistant-live-1',
    'codex',
    'stream-1',
    {
      itemId: 'assistant-item-1',
      content: 'First paragraph\n\nSecond paragraph',
    },
  )

  assert.equal(nextMessages.length, 1)
  assert.equal(nextMessages[0]?.id, 'assistant-live-1')
  assert.equal(nextMessages[0]?.content, 'First paragraph\n\nSecond paragraph')
  assert.equal(nextMessages[0]?.meta?.provider, 'codex')
  assert.equal(nextMessages[0]?.meta?.itemId, 'assistant-item-1')
})

// 2026-09-16「完成。末」+「已完成。……」：上游断流后 CLI 进程内重试，服务端对被弃的半截
// 发一条空 content 的 assistant_message 作为撤回信号。空正文的孤儿气泡必须整条移除，
// 而不是留一个空壳；找不到对应气泡时不能凭空造一条空消息。
test('finalizeStreamedAssistantMessage with empty content removes the orphaned streamed bubble', () => {
  const orphanId = 'claude:stream-1:item:msg_dead:text:0'
  const messages = [
    { id: 'user-1', role: 'user' as const, content: '继续', createdAt: '2026-09-16T08:43:00.000Z' },
    {
      id: orphanId,
      role: 'assistant' as const,
      content: '完成。末',
      createdAt: '2026-09-16T08:44:09.000Z',
      meta: { provider: 'claude' as const, itemId: 'msg_dead:text:0' },
    },
  ]

  const next = finalizeStreamedAssistantMessage(messages, orphanId, 'claude', 'stream-1', {
    itemId: 'msg_dead:text:0',
    content: '',
  })
  assert.deepEqual(next.map((m) => m.id), ['user-1'])

  const untouched = finalizeStreamedAssistantMessage(
    messages.slice(0, 1),
    undefined,
    'claude',
    'stream-1',
    { itemId: 'msg_never_streamed:text:0', content: '' },
  )
  assert.deepEqual(untouched.map((m) => m.id), ['user-1'], 'no phantom empty bubble is created')
})

test('finalizeStreamedAssistantMessage records the requested model on assistant output', () => {
  const nextMessages = finalizeStreamedAssistantMessage(
    [
      {
        id: 'assistant-live-1',
        role: 'assistant' as const,
        content: 'Old text',
        createdAt: '2026-05-29T00:00:00.000Z',
        meta: {
          provider: 'claude' as const,
        },
      },
    ],
    'assistant-live-1',
    'claude',
    'stream-1',
    {
      itemId: 'assistant-item-1',
      content: '我是 Claude Opus 4.7。',
    },
    'claude-opus-4-8',
  )

  assert.equal(nextMessages[0]?.meta?.model, 'claude-opus-4-8')
})

test('finalizeStructuredActivityMessage replaces a live ask-user XML bubble with the structured card', () => {
  const existingMessages = [
    {
      id: 'assistant-live-1',
      role: 'assistant' as const,
      content:
        '<ask-user-question>{"header":"Confirmation","question":"Which path should I use?","multiSelect":false,"options":[{"label":"Delete normally","description":"Delete only the current skill."},{"label":"Check impact first","description":"Inspect remotes and refs before deciding."}]}</ask-user-question>',
      createdAt: '2026-04-16T00:00:00.000Z',
      meta: {
        provider: 'codex' as const,
      },
    },
  ]

  const nextMessages = finalizeStructuredActivityMessage(
    existingMessages,
    'assistant-live-1',
    'codex',
    'stream-1',
    {
      itemId: 'agent_message_1',
      kind: 'ask-user',
      status: 'completed',
      header: 'Confirmation',
      question: 'Which path should I use?',
      multiSelect: false,
      options: [
        {
          label: 'Delete normally',
          description: 'Delete only the current skill.',
        },
        {
          label: 'Check impact first',
          description: 'Inspect remotes and refs before deciding.',
        },
      ],
    },
  )

  assert.equal(nextMessages.length, 1)
  assert.equal(nextMessages[0]?.id, 'codex:stream-1:item:ask-user:question')
  assert.equal(nextMessages[0]?.content, '')
  assert.equal(nextMessages[0]?.createdAt, '2026-04-16T00:00:00.000Z')
  assert.equal(nextMessages[0]?.meta?.kind, 'ask-user')
  assert.equal(nextMessages[0]?.meta?.itemId, 'agent_message_1')
  assert.match(nextMessages[0]?.meta?.structuredData ?? '', /Which path should I use\?/)
})

test('finalizeStructuredActivityMessage removes a truncated live ask-user XML prefix', () => {
  const existingMessages = [
    {
      id: 'assistant-live-truncated',
      role: 'assistant' as const,
      content: '<ask-user-question>{"questions":[',
      createdAt: '2026-07-19T00:00:00.000Z',
      meta: {
        provider: 'codex' as const,
      },
    },
  ]

  const nextMessages = finalizeStructuredActivityMessage(
    existingMessages,
    'assistant-live-truncated',
    'codex',
    'stream-truncated',
    {
      itemId: 'agent_message_truncated',
      kind: 'ask-user',
      status: 'completed',
      header: 'Scope',
      question: 'Which direction?',
      multiSelect: false,
      options: [
        { label: 'A', description: 'First direction.' },
        { label: 'B', description: 'Second direction.' },
      ],
    },
  )

  assert.equal(nextMessages.length, 1)
  assert.equal(nextMessages[0]?.meta?.kind, 'ask-user')
  assert.equal(nextMessages[0]?.content, '')
})

test('finalizeStructuredActivityMessage keeps a live assistant text bubble when an ask-user activity arrives alongside it', () => {
  const existingMessages = [
    {
      id: 'assistant-live-2',
      role: 'assistant' as const,
      content: '好的，我先帮你确认一下方向。',
      createdAt: '2026-04-16T00:00:00.000Z',
      meta: {
        provider: 'claude' as const,
      },
    },
  ]

  const nextMessages = finalizeStructuredActivityMessage(
    existingMessages,
    'assistant-live-2',
    'claude',
    'stream-2',
    {
      itemId: 'tooluse_ask_1',
      kind: 'ask-user',
      status: 'completed',
      header: 'Confirmation',
      question: 'Which path should I use?',
      multiSelect: false,
      options: [
        { label: 'Option A', description: 'Keep current approach.' },
        { label: 'Option B', description: 'Try a new approach.' },
      ],
    },
  )

  assert.equal(nextMessages.length, 2)
  assert.equal(nextMessages[0]?.id, 'assistant-live-2')
  assert.equal(nextMessages[0]?.content, '好的，我先帮你确认一下方向。')
  assert.equal(nextMessages[1]?.id, 'claude:stream-2:item:ask-user:question')
  assert.equal(nextMessages[1]?.meta?.kind, 'ask-user')
})

test('finalizeStructuredActivityMessage keeps Claude prose before an ask-user tool even when XML appears later', () => {
  const existingMessages = [
    {
      id: 'assistant-live-3',
      role: 'assistant' as const,
      content:
        'I reviewed the previous work and found the risky path.\n\n<ask-user-question>{"header":"Confirmation","question":"Which path should I use?","multiSelect":false,"options":[{"label":"Patch now","description":"Keep the smallest diff."},{"label":"Refactor first","description":"Clean the flow before patching."}]}</ask-user-question>',
      createdAt: '2026-04-16T00:00:00.000Z',
      meta: {
        provider: 'claude' as const,
      },
    },
  ]

  const nextMessages = finalizeStructuredActivityMessage(
    existingMessages,
    'assistant-live-3',
    'claude',
    'stream-3',
    {
      itemId: 'toolu_ask_1',
      kind: 'ask-user',
      status: 'completed',
      header: 'Confirmation',
      question: 'Which path should I use?',
      multiSelect: false,
      options: [
        { label: 'Patch now', description: 'Keep the smallest diff.' },
        { label: 'Refactor first', description: 'Clean the flow before patching.' },
      ],
    },
  )

  assert.equal(nextMessages.length, 2)
  assert.equal(nextMessages[0]?.id, 'assistant-live-3')
  assert.equal(nextMessages[0]?.content, 'I reviewed the previous work and found the risky path.')
  assert.equal(nextMessages[1]?.id, 'claude:stream-3:item:ask-user:question')
  assert.equal(nextMessages[1]?.meta?.kind, 'ask-user')
})

test('canSendEmptyContinuation allows an idle card with assistant history', () => {
  assert.equal(
    canSendEmptyContinuation({
      messages: [makeMessage('user', 'hi'), makeMessage('assistant', 'hello')],
      sessionId: undefined,
      status: 'idle',
    }),
    true,
  )
})

test('canSendEmptyContinuation allows an idle card that only has a resumable session', () => {
  assert.equal(
    canSendEmptyContinuation({
      messages: [],
      sessionId: 'codex-session-1',
      status: 'idle',
    }),
    true,
  )
})

test('canSendEmptyContinuation allows continuing an error/interrupted card', () => {
  assert.equal(
    canSendEmptyContinuation({
      messages: [makeMessage('user', 'do it'), makeMessage('assistant', 'partial...')],
      sessionId: undefined,
      status: 'error',
    }),
    true,
  )
})

test('canSendEmptyContinuation refuses while the card is streaming', () => {
  assert.equal(
    canSendEmptyContinuation({
      messages: [makeMessage('user', 'hi'), makeMessage('assistant', 'hello')],
      sessionId: 'codex-session-1',
      status: 'streaming',
    }),
    false,
  )
})

test('canSendEmptyContinuation refuses a fresh card with no history and no session', () => {
  assert.equal(
    canSendEmptyContinuation({
      messages: [],
      sessionId: undefined,
      status: 'idle',
    }),
    false,
  )
})

test('canSendEmptyContinuation refuses a card that only holds a system notice', () => {
  assert.equal(
    canSendEmptyContinuation({
      messages: [makeMessage('system', 'Local CLI unavailable')],
      sessionId: undefined,
      status: 'idle',
    }),
    false,
  )
})

// 症状：点「继续」后 0.5~4.6 秒又被停下，得再点一次。
// 根因（渲染端这一路）：输入框的可发送判定用的是渲染时刻的卡片状态，点击到 sendMessage
//   之间卡片可能已被自发轮次 / 鞭策 / 唤醒拉成 streaming；这条空发送走进 streaming 分支，
//   被当成「打断并排队」：把刚起的那一轮当场软中断，还把一条空消息排进队列。
// 为什么不改 sendDisabled：它本来就对 streaming 卡拒绝空继续，竞态只在渲染与点击之间。
test('shouldDropEmptyContinuationWhileStreaming drops a plain empty send on a running card', () => {
  assert.equal(
    shouldDropEmptyContinuationWhileStreaming({
      cardStatus: 'streaming',
      hasContent: false,
      answersPendingAskUser: false,
    }),
    true,
  )
  assert.equal(
    shouldDropEmptyContinuationWhileStreaming({
      cardStatus: 'streaming',
      hasContent: false,
      answersPendingAskUser: false,
      mode: 'auto',
      origin: 'user',
    }),
    true,
  )
})

test('shouldDropEmptyContinuationWhileStreaming keeps every send that carries intent', () => {
  const base = { cardStatus: 'streaming' as const, hasContent: false, answersPendingAskUser: false }

  // 有内容的发送照旧排队 / 打断。
  assert.equal(shouldDropEmptyContinuationWhileStreaming({ ...base, hasContent: true }), false)
  // 回答 ask-user 必须走「排队 + 停止」，哪怕答案是空串。
  assert.equal(shouldDropEmptyContinuationWhileStreaming({ ...base, answersPendingAskUser: true }), false)
  // 显式打断（队列「立即发送」/ 唤醒批次立即发送）与显式延后是用户点名的动作。
  assert.equal(shouldDropEmptyContinuationWhileStreaming({ ...base, mode: 'interrupt' }), false)
  assert.equal(shouldDropEmptyContinuationWhileStreaming({ ...base, mode: 'defer' }), false)
  // 自动化入口（鞭策 / 唤醒释放）不归这条守卫管。
  assert.equal(shouldDropEmptyContinuationWhileStreaming({ ...base, origin: 'auto-urge' }), false)
  assert.equal(shouldDropEmptyContinuationWhileStreaming({ ...base, origin: 'wake-timer-release' }), false)
})

test('shouldDropEmptyContinuationWhileStreaming never touches a card that is not streaming', () => {
  for (const cardStatus of ['idle', 'error'] as const) {
    assert.equal(
      shouldDropEmptyContinuationWhileStreaming({
        cardStatus,
        hasContent: false,
        answersPendingAskUser: false,
      }),
      false,
    )
  }
})

const paneTabLabels = { fallbackTitle: '新会话', pendingWakeTitle: '待唤醒' }

test('an untitled chat tab with queued wake-timer sends is labelled as waiting to wake', () => {
  assert.equal(
    resolvePaneTabTitle(
      { title: '', model: 'claude-opus-4-8', wakeTimerQueuedSends: [{ id: 'queued-1' }] },
      paneTabLabels,
    ),
    '待唤醒',
  )
})

test('an untitled chat tab without queued wake-timer sends keeps the new-chat label', () => {
  assert.equal(
    resolvePaneTabTitle({ title: '', model: 'claude-opus-4-8', wakeTimerQueuedSends: [] }, paneTabLabels),
    '新会话',
  )
  assert.equal(resolvePaneTabTitle({ title: '', model: 'claude-opus-4-8' }, paneTabLabels), '新会话')
})

test('a named chat tab keeps its own title even while a wake-timer send is queued', () => {
  assert.equal(
    resolvePaneTabTitle(
      { title: '重构状态机', model: 'claude-opus-4-8', wakeTimerQueuedSends: [{ id: 'queued-1' }] },
      paneTabLabels,
    ),
    '重构状态机',
  )
})

test('tool tabs keep their fixed labels regardless of queued wake-timer sends', () => {
  assert.equal(
    resolvePaneTabTitle(
      { title: '', model: GIT_TOOL_MODEL, wakeTimerQueuedSends: [{ id: 'queued-1' }] },
      paneTabLabels,
    ),
    'Git',
  )
  assert.equal(
    resolvePaneTabTitle(
      { title: '', model: BRAINSTORM_TOOL_MODEL, wakeTimerQueuedSends: [{ id: 'queued-1' }] },
      paneTabLabels,
    ),
    'Brainstorm',
  )
})

test('a custom tool tab title overrides derived labels without changing their sources', () => {
  for (const model of [GIT_TOOL_MODEL, STICKYNOTE_TOOL_MODEL]) {
    const card = { title: '原名', model, stickyNote: '正文', toolTabTitle: '发布清单' }
    assert.equal(resolvePaneTabTitle(card, paneTabLabels), '发布清单')
  }
})

test('sticky note tabs use the first content line as their title', () => {
  assert.equal(
    resolvePaneTabTitle(
      {
        title: '便签',
        model: STICKYNOTE_TOOL_MODEL,
        stickyNote: '  发布清单  \n第二行内容',
      },
      paneTabLabels,
    ),
    '发布清单',
  )
  assert.equal(
    resolvePaneTabTitle(
      { title: '便签', model: STICKYNOTE_TOOL_MODEL, stickyNote: '\n正文第二行' },
      paneTabLabels,
    ),
    '便签',
  )
})

// 本地模型的模型名下拉要读 Ollama 已装列表，而那个 UI 在「路由」页；原先的探测条件却是
// 「设置页 + 开了自动鞭策」，于是打开路由页时 ollamaStatus 多半还是 null——装了 Ollama 也
// 选不到任何模型，离线提示还因为 `undefined === false` 为假而不显示，用户只看到一个空框。
test('ollama status syncs on the routing tab regardless of the urge judge setting', () => {
  assert.equal(
    shouldSyncOllamaStatus({ activeTopTab: 'routing', autoUrgeEnabled: false }),
    true,
  )
  assert.equal(
    shouldSyncOllamaStatus({ activeTopTab: 'settings', autoUrgeEnabled: true }),
    true,
  )
  // 设置页但没开自动鞭策：判官用不上它，路由页也没打开，不必去探
  assert.equal(
    shouldSyncOllamaStatus({ activeTopTab: 'settings', autoUrgeEnabled: false }),
    false,
  )
  assert.equal(
    shouldSyncOllamaStatus({ activeTopTab: 'ambience', autoUrgeEnabled: true }),
    false,
  )
})

// 症状：API 标签拖拽手柄松在别的服务商的输入框上，会把 profile id 当文本塞进去。
// 根因：dragstart 用 text/plain 传 id，Chromium 对输入框的默认 drop 会插入文本。
// 为什么不能换回：必须是自定义 MIME，输入框不接收。
test('profile reorder drag payload never uses text/plain', () => {
  const appSource = readFileSync(new URL('../src/App.tsx', import.meta.url), 'utf8')
  assert.match(appSource, /setData\('application\/x-chill-vibe-profile', profile\.id\)/)
  assert.doesNotMatch(appSource, /setData\('text\/plain', profile\.id\)/)
})

// 症状（2026-11-20 用户）：流式中左键发消息，会话里在跑的子 agent / 后台 Workflow 全被杀。
// 根因：auto 模式发送 = 排队 + 软打断，CLI 的 interrupt 会 kill 全部 running 子代理（pitfall #318 三路实证）。
// 决策：卡上有运行中子代理时 auto 发送只排队，回合结束再发；显式「立即发送」(interrupt) 仍可打断。
const makeRunningAgentsMessage = (status: string) =>
  createMessage('assistant', '', {
    provider: 'claude',
    kind: 'agents',
    itemId: 'agent-status:claude',
    structuredData: JSON.stringify({
      itemId: 'agent-status:claude',
      kind: 'agents',
      status: 'completed',
      view: 'status',
      agents: [{ threadId: 'task-1', role: 'Explore', status, activity: [] }],
    }),
  })

test('shouldQueueSendToKeepSubagentsAlive queues auto sends while a subagent is running', () => {
  const messages = [createMessage('user', 'go'), makeRunningAgentsMessage('running')]
  assert.equal(shouldQueueSendToKeepSubagentsAlive({ mode: 'auto', messages }), true)
  assert.equal(shouldQueueSendToKeepSubagentsAlive({ messages }), true)
  assert.equal(
    shouldQueueSendToKeepSubagentsAlive({ mode: 'auto', messages: [makeRunningAgentsMessage('pendingInit')] }),
    true,
  )
})

test('shouldQueueSendToKeepSubagentsAlive leaves explicit interrupts and agent-free cards alone', () => {
  const running = [makeRunningAgentsMessage('running')]
  assert.equal(shouldQueueSendToKeepSubagentsAlive({ mode: 'interrupt', messages: running }), false)
  assert.equal(shouldQueueSendToKeepSubagentsAlive({ mode: 'auto', messages: [createMessage('user', 'go')] }), false)
  assert.equal(
    shouldQueueSendToKeepSubagentsAlive({ mode: 'auto', messages: [makeRunningAgentsMessage('completed')] }),
    false,
  )
})

test('sendMessage streaming branch consults the subagent keep-alive guard', () => {
  const source = readFileSync(new URL('../src/App.tsx', import.meta.url), 'utf8')
  assert.match(source, /shouldQueueSendToKeepSubagentsAlive\(\{\s*mode: sendMode,\s*messages: card\.messages/)
})

// 用户要的是「消息立马发、子 agent 别死」：流式中普通发送先插进正在跑的回合，插不进才退回排队 / 打断。
test('shouldTryMidTurnInject only covers plain auto sends with content', () => {
  const base = { hasContent: true, isSlashCommand: false, waitsForCompaction: false }
  assert.equal(shouldTryMidTurnInject(base), true)
  assert.equal(shouldTryMidTurnInject({ ...base, mode: 'auto' }), true)
  assert.equal(shouldTryMidTurnInject({ ...base, mode: 'interrupt' }), false)
  assert.equal(shouldTryMidTurnInject({ ...base, mode: 'defer' }), false)
  assert.equal(shouldTryMidTurnInject({ ...base, hasContent: false }), false)
  assert.equal(shouldTryMidTurnInject({ ...base, isSlashCommand: true }), false)
  assert.equal(shouldTryMidTurnInject({ ...base, waitsForCompaction: true }), false)
})

test('sendMessage streaming branch tries mid-turn inject before queue/interrupt', () => {
  const source = readFileSync(new URL('../src/App.tsx', import.meta.url), 'utf8')
  const injectAt = source.indexOf('await injectChatMessage(liveStreamId')
  const interruptAt = source.indexOf("await requestStopForCard(cardId, 'user-interrupt')")
  assert.ok(injectAt > 0 && interruptAt > injectAt, 'inject must be attempted before interrupting')
})

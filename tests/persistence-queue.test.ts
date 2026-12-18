import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { createDefaultState } from '../shared/default-state.ts'
import {
  createQueuedStateSaveScheduler,
  createQueuedPersistenceStateSnapshot,
  drainStreamRenderBufferActions,
  defaultQueuedStateSaveDelayMs,
  enqueueStreamActivity,
  enqueueStreamDeltaBufferEntry,
  getLiveChatContentChars,
  getQueuedStateSaveDelayMs,
  getPersistenceVersion,
  getStreamRenderFlushIntervalMs,
  getStreamRenderInteractionDelayMs,
  getStreamRenderBufferColumnIds,
  getStreamingCardCount,
  isBusyStreamingState,
  streamRenderFlushIntervalMs,
  streamRenderColumnYieldMs,
  streamRenderInteractionProtectionMs,
  streamRenderMaxInteractionDeferralMs,
  takeStreamActivitiesForCard,
  takeStreamDeltaBufferEntriesForCard,
  shouldResetQueuedStateSaveTimer,
  shouldPersistActionImmediately,
  shouldUseQueuedPersistenceForAction,
  shouldSyncRuntimeSettings,
  shouldPauseQueuedStateSave,
  streamingQueuedStateSaveDelayMs,
} from '../src/hooks/persistence-queue.ts'

describe('persistence queue', () => {
  it('uses updatedAt as the lightweight persistence version when present', () => {
    const state = createDefaultState('')
    state.updatedAt = '2026-04-07T10:00:00.000Z'

    assert.equal(getPersistenceVersion(state), '2026-04-07T10:00:00.000Z')
  })

  it('keeps queued saves active while cards are streaming so completed messages survive a crash', () => {
    const state = createDefaultState('')
    const activeCardId = state.columns[0]?.layout.type === 'pane'
      ? state.columns[0].layout.activeTabId
      : ''

    if (!activeCardId) {
      throw new Error('Expected default state to include an active card.')
    }

    state.columns[0]!.cards[activeCardId] = {
      ...state.columns[0]!.cards[activeCardId]!,
      status: 'streaming',
    }

    assert.equal(shouldPauseQueuedStateSave(state), false)
  })

  it('keeps queued saves enabled when no card is streaming', () => {
    const state = createDefaultState('')

    assert.equal(shouldPauseQueuedStateSave(state), false)
  })

  it('uses a longer non-resetting queued save window while streams are active', () => {
    const state = createDefaultState('')
    const activeCardId = state.columns[0]?.layout.type === 'pane'
      ? state.columns[0].layout.activeTabId
      : ''

    if (!activeCardId) {
      throw new Error('Expected default state to include an active card.')
    }

    assert.equal(getQueuedStateSaveDelayMs(state), defaultQueuedStateSaveDelayMs)
    assert.equal(shouldResetQueuedStateSaveTimer(state), true)

    state.columns[0]!.cards[activeCardId] = {
      ...state.columns[0]!.cards[activeCardId]!,
      status: 'streaming',
    }

    assert.equal(getQueuedStateSaveDelayMs(state), streamingQueuedStateSaveDelayMs)
    assert.equal(shouldResetQueuedStateSaveTimer(state), false)
  })

  it('flushes one stream fast enough to read as live typing while batching all render work together', () => {
    assert.equal(streamRenderFlushIntervalMs, 80)
    assert.equal(streamRenderColumnYieldMs, 50)
  })

  it('backs off the unified renderer flush as more sessions stream concurrently', () => {
    assert.equal(getStreamRenderFlushIntervalMs(0), 80)
    assert.equal(getStreamRenderFlushIntervalMs(1), 80)
    assert.equal(getStreamRenderFlushIntervalMs(2), 400)
    assert.equal(getStreamRenderFlushIntervalMs(3), 400)
    assert.equal(getStreamRenderFlushIntervalMs(4), 800)
    assert.equal(getStreamRenderFlushIntervalMs(7), 800)
  })

  it('keeps ordinary stream commits out of the immediate user-interaction frame without starving output', () => {
    assert.equal(streamRenderInteractionProtectionMs, 250)
    assert.equal(streamRenderMaxInteractionDeferralMs, 1_000)

    assert.equal(getStreamRenderInteractionDelayMs({
      nowMs: 1_000,
      lastInteractionAtMs: 940,
      firstAttemptAtMs: 1_000,
    }), 190)
    assert.equal(getStreamRenderInteractionDelayMs({
      nowMs: 1_290,
      lastInteractionAtMs: 1_280,
      firstAttemptAtMs: 1_000,
    }), 240)
    assert.equal(getStreamRenderInteractionDelayMs({
      nowMs: 1_300,
      lastInteractionAtMs: 1_295,
      firstAttemptAtMs: 1_000,
    }), 245)
    assert.equal(getStreamRenderInteractionDelayMs({
      nowMs: 2_100,
      lastInteractionAtMs: 2_095,
      firstAttemptAtMs: 1_000,
    }), 0)
    assert.equal(getStreamRenderInteractionDelayMs({
      nowMs: 1_000,
      lastInteractionAtMs: 800,
      firstAttemptAtMs: 1_000,
    }), 50)
  })

  it('keeps interleaved agent-message deltas in separate lossless buffer slots', () => {
    const buffer = new Map()
    enqueueStreamDeltaBufferEntry(buffer, {
      columnId: 'column-1',
      cardId: 'card-1',
      messageId: 'assistant-a',
      buffer: 'A1',
    })
    enqueueStreamDeltaBufferEntry(buffer, {
      columnId: 'column-1',
      cardId: 'card-1',
      messageId: 'assistant-b',
      buffer: 'B1',
    })
    enqueueStreamDeltaBufferEntry(buffer, {
      columnId: 'column-1',
      cardId: 'card-1',
      messageId: 'assistant-a',
      buffer: 'A2',
    })

    assert.equal(buffer.size, 2)
    assert.deepEqual(
      takeStreamDeltaBufferEntriesForCard(buffer, 'card-1').map((entry) => ({
        messageId: entry.messageId,
        buffer: entry.buffer,
      })),
      [
        { messageId: 'assistant-a', buffer: 'A1A2' },
        { messageId: 'assistant-b', buffer: 'B1' },
      ],
    )
    assert.equal(buffer.size, 0)
  })

  it('isolates equal message IDs across cards for both immediate and scheduled text drains', () => {
    const buffer = new Map()
    const entry = { columnId: 'left', cardId: 'a', messageId: 'same', buffer: 'A', model: 'test' }
    enqueueStreamDeltaBufferEntry(buffer, entry)
    enqueueStreamDeltaBufferEntry(buffer, { ...entry, columnId: 'right', cardId: 'b', buffer: 'B' })
    enqueueStreamDeltaBufferEntry(buffer, entry)
    assert.deepEqual(takeStreamDeltaBufferEntriesForCard(buffer, 'a'), [{ ...entry, buffer: 'AA' }])
    assert.deepEqual(drainStreamRenderBufferActions(buffer, new Map(), 'right'), [{
      type: 'appendAssistantDelta', columnId: 'right', cardId: 'b', messageId: 'same', delta: 'B', model: 'test',
    }])
    assert.equal(buffer.size, 0)
  })

  it('preserves first activity time and latest payload even if both arrive within one frame', () => {
    const first = { id: 'cmd', role: 'assistant' as const, content: 'running', createdAt: '2026-12-17T00:00:00.000Z' }
    const last = { ...first, content: 'done', createdAt: '2026-12-17T00:00:00.045Z' }
    const buffer = new Map()
    for (const cardId of ['a', 'b']) {
      enqueueStreamActivity(buffer, 'col', cardId, first)
      enqueueStreamActivity(buffer, 'col', cardId, last)
    }
    const messages = [{ ...last, createdAt: first.createdAt }]
    assert.deepEqual(takeStreamActivitiesForCard(buffer, 'b')?.messages, messages)
    assert.deepEqual(drainStreamRenderBufferActions(new Map(), buffer, 'col'), [
      { type: 'upsertMessages', cardId: 'a', columnId: 'col', messages },
    ])
    assert.equal(last.createdAt, '2026-12-17T00:00:00.045Z')
  })

  it('drains one column of text and structured work per reducer batch', () => {
    const activityMessage = {
      id: 'tool-1',
      role: 'assistant' as const,
      content: '',
      createdAt: '2026-07-18T00:00:00.000Z',
    }
    const deltaBuffer = new Map([
      ['assistant-a', {
        columnId: 'column-1',
        cardId: 'card-1',
        messageId: 'assistant-a',
        buffer: 'hello',
        model: 'gpt-test',
      }],
      ['assistant-b', {
        columnId: 'column-2',
        cardId: 'card-2',
        messageId: 'assistant-b',
        buffer: 'world',
      }],
    ])
    const activityBuffer = new Map([
      ['card-2', {
        columnId: 'column-2',
        cardId: 'card-2',
        messages: new Map([[activityMessage.id, activityMessage]]),
      }],
    ])

    assert.deepEqual(getStreamRenderBufferColumnIds(deltaBuffer, activityBuffer), [
      'column-1',
      'column-2',
    ])
    assert.deepEqual(
      drainStreamRenderBufferActions(deltaBuffer, activityBuffer, 'column-2'),
      [
        {
          type: 'appendAssistantDelta',
          columnId: 'column-2',
          cardId: 'card-2',
          messageId: 'assistant-b',
          delta: 'world',
          model: undefined,
        },
        {
          type: 'upsertMessages',
          columnId: 'column-2',
          cardId: 'card-2',
          messages: [activityMessage],
        },
      ],
    )
    assert.deepEqual(drainStreamRenderBufferActions(deltaBuffer, activityBuffer, 'column-1'), [
      {
        type: 'appendAssistantDelta',
        columnId: 'column-1',
        cardId: 'card-1',
        messageId: 'assistant-a',
        delta: 'hello',
        model: 'gpt-test',
      },
    ])
    assert.equal(deltaBuffer.size, 0)
    assert.equal(activityBuffer.size, 0)
  })

  it('coalesces only within a card and drains the latest value once, in first-seen order', () => {
    const buffer = new Map()
    let reads = 0
    const events = Array.from({ length: 320 }, (_, i) => ({
      get id() { reads++; return 'item-' + i }, role: 'assistant' as const, content: '',
      createdAt: '2026-12-17T00:00:00Z',
    }))
    for (const message of events) enqueueStreamActivity(buffer, 'col', 'a', message)
    assert.ok(reads <= 3 * events.length, `read ${reads} buffered IDs`)
    const updated = { ...events[0]!, content: 'done' }
    enqueueStreamActivity(buffer, 'col', 'b', events[0]!)
    enqueueStreamActivity(buffer, 'col', 'a', updated)
    const immediate = takeStreamActivitiesForCard(buffer, 'a')
    assert.deepEqual(immediate, {
      type: 'upsertMessages', columnId: 'col', cardId: 'a', messages: [updated, ...events.slice(1)],
    })
    assert.equal(takeStreamActivitiesForCard(buffer, 'a'), undefined)
    enqueueStreamActivity(buffer, 'col', 'a', events[0]!)
    const drained = drainStreamRenderBufferActions(new Map(), buffer, 'col')
    assert.deepEqual(drained, ['b', 'a'].map(cardId => ({
      type: 'upsertMessages', columnId: 'col', cardId, messages: [events[0]],
    })))
    assert.equal(buffer.size, 0)
    assert.equal(immediate?.messages[0], updated)
  })

  it('backs off queued saves further when several sessions stream at once', () => {
    const state = createDefaultState('')
    const firstColumn = state.columns[0]
    const activeCardId = firstColumn?.layout.type === 'pane'
      ? firstColumn.layout.activeTabId
      : ''

    if (!firstColumn || !activeCardId) {
      throw new Error('Expected default state to include an active card.')
    }

    const secondCardId = 'second-streaming-card'
    firstColumn.cards[activeCardId] = {
      ...firstColumn.cards[activeCardId]!,
      status: 'streaming',
    }
    firstColumn.cards[secondCardId] = {
      ...firstColumn.cards[activeCardId]!,
      id: secondCardId,
      status: 'streaming',
    }

    assert.equal(getStreamingCardCount(state), 2)
    assert.equal(isBusyStreamingState(state), true)
    assert.ok(
      getQueuedStateSaveDelayMs(state) > streamingQueuedStateSaveDelayMs,
      'multi-session streaming should use a larger save window than a single active stream',
    )
    assert.equal(shouldResetQueuedStateSaveTimer(state), false)
  })

  it('backs off queued saves for one very large live streaming transcript', () => {
    const state = createDefaultState('')
    const activeCardId = state.columns[0]?.layout.type === 'pane'
      ? state.columns[0].layout.activeTabId
      : ''

    if (!activeCardId) {
      throw new Error('Expected default state to include an active card.')
    }

    state.columns[0]!.cards[activeCardId] = {
      ...state.columns[0]!.cards[activeCardId]!,
      status: 'streaming',
      messages: [
        {
          id: 'large-live-message',
          role: 'assistant',
          content: 'x'.repeat(800_000),
          createdAt: '2026-05-03T11:00:00.000Z',
        },
      ],
    }

    assert.ok(getLiveChatContentChars(state) >= 800_000)
    assert.equal(isBusyStreamingState(state), true)
    assert.ok(getQueuedStateSaveDelayMs(state) > streamingQueuedStateSaveDelayMs)
  })

  it('backs off queued saves after restoring a large archived transcript', () => {
    const state = createDefaultState('')
    const activeCardId = state.columns[0]?.layout.type === 'pane'
      ? state.columns[0].layout.activeTabId
      : ''

    if (!activeCardId) {
      throw new Error('Expected default state to include an active card.')
    }

    state.columns[0]!.cards[activeCardId] = {
      ...state.columns[0]!.cards[activeCardId]!,
      status: 'idle',
      messages: Array.from({ length: 900 }, (_, index) => ({
        id: `restored-large-${index + 1}`,
        role: index % 2 === 0 ? 'user' : 'assistant',
        content: 'x'.repeat(1_000),
        createdAt: '2026-05-03T11:00:00.000Z',
      })),
    }

    assert.ok(getQueuedStateSaveDelayMs(state) > defaultQueuedStateSaveDelayMs)
    assert.equal(shouldResetQueuedStateSaveTimer(state), false)
  })

  it('keeps the high-pressure save window after a large transcript leaves streaming', () => {
    const state = createDefaultState('')
    const activeCardId = state.columns[0]?.layout.type === 'pane'
      ? state.columns[0].layout.activeTabId
      : ''

    if (!activeCardId) {
      throw new Error('Expected default state to include an active card.')
    }

    state.columns[0]!.cards[activeCardId] = {
      ...state.columns[0]!.cards[activeCardId]!,
      status: 'idle',
      streamId: undefined,
      messages: [
        {
          id: 'large-idle-message',
          role: 'assistant',
          content: 'x'.repeat(800_000),
          createdAt: '2026-05-03T11:00:00.000Z',
        },
      ],
    }

    assert.equal(isBusyStreamingState(state), true)
    assert.equal(shouldResetQueuedStateSaveTimer(state), false)
    assert.ok(getQueuedStateSaveDelayMs(state) > streamingQueuedStateSaveDelayMs)
  })

  it('creates a compact queued persistence snapshot before crossing the Electron IPC bridge', () => {
    const state = createDefaultState('')
    const activeCardId = state.columns[0]?.layout.type === 'pane'
      ? state.columns[0].layout.activeTabId
      : ''

    if (!activeCardId) {
      throw new Error('Expected default state to include an active card.')
    }

    const hugeOutput = 'A'.repeat(40_000)
    state.columns[0]!.cards[activeCardId] = {
      ...state.columns[0]!.cards[activeCardId]!,
      messages: [
        {
          id: 'huge-command',
          role: 'assistant',
          content: '',
          createdAt: '2026-05-03T11:00:00.000Z',
          meta: {
            kind: 'command',
            structuredData: JSON.stringify({
              kind: 'command',
              command: 'pnpm test',
              output: hugeOutput,
            }),
          },
        },
      ],
    }

    const snapshot = createQueuedPersistenceStateSnapshot(state)
    const originalStructuredData = state.columns[0]!.cards[activeCardId]!.messages[0]!.meta?.structuredData ?? ''
    const snapshotStructuredData = snapshot.columns[0]!.cards[activeCardId]!.messages[0]!.meta?.structuredData ?? ''

    assert.equal(originalStructuredData.includes(hugeOutput), true)
    assert.ok(snapshotStructuredData.length < originalStructuredData.length)
    assert.match(snapshotStructuredData, /Output truncated in queued state save/)
  })

  it('reuses compacted message snapshots so repeated sends do not reprocess unchanged tool output', () => {
    const state = createDefaultState('')
    const activeCardId = state.columns[0]?.layout.type === 'pane'
      ? state.columns[0].layout.activeTabId
      : ''

    if (!activeCardId) {
      throw new Error('Expected default state to include an active card.')
    }

    const hugeOutput = 'A'.repeat(40_000)
    const historicalMessage = {
      id: 'cached-command',
      role: 'assistant' as const,
      content: '',
      createdAt: '2026-07-21T08:30:00.000Z',
      meta: {
        kind: 'command' as const,
        structuredData: JSON.stringify({
          kind: 'command',
          command: 'pnpm test',
          output: hugeOutput,
        }),
      },
    }
    state.columns[0]!.cards[activeCardId] = {
      ...state.columns[0]!.cards[activeCardId]!,
      messages: [historicalMessage],
    }

    const firstSnapshot = createQueuedPersistenceStateSnapshot(state)
    const firstSnapshotMessage = firstSnapshot.columns[0]!.cards[activeCardId]!.messages[0]!

    const nextState = {
      ...state,
      updatedAt: '2026-07-21T08:30:01.000Z',
      columns: state.columns.map((column, index) => index === 0
        ? {
            ...column,
            cards: {
              ...column.cards,
              [activeCardId]: {
                ...column.cards[activeCardId]!,
                status: 'streaming' as const,
                messages: [
                  historicalMessage,
                  {
                    id: 'new-user-message',
                    role: 'user' as const,
                    content: '继续',
                    createdAt: '2026-07-21T08:30:01.000Z',
                  },
                ],
              },
            },
          }
        : column),
    }

    const secondSnapshot = createQueuedPersistenceStateSnapshot(nextState)
    const secondSnapshotMessage = secondSnapshot.columns[0]!.cards[activeCardId]!.messages[0]!

    assert.equal(
      secondSnapshotMessage,
      firstSnapshotMessage,
      'an unchanged historical tool message should reuse its already-compacted snapshot',
    )
    assert.notEqual(firstSnapshotMessage, historicalMessage)
    assert.ok((firstSnapshotMessage.meta?.structuredData?.length ?? 0) < historicalMessage.meta.structuredData.length)
  })

  // 真实事故回归：edits 载荷没有顶层 output/content 字符串，旧逻辑对原始 JSON
  // 整串头尾截断，产出非法 JSON —— 重启后改动卡解析失败、渲染降级。
  it('keeps oversized edits structuredData valid JSON in queued snapshots', () => {
    const state = createDefaultState('')
    const activeCardId = state.columns[0]?.layout.type === 'pane'
      ? state.columns[0].layout.activeTabId
      : ''

    if (!activeCardId) {
      throw new Error('Expected default state to include an active card.')
    }

    const hugePatch = `@@ -1,2 +1,2 @@\n-${'a'.repeat(9_000)}\n+${'b'.repeat(9_000)}\n`
    state.columns[0]!.cards[activeCardId] = {
      ...state.columns[0]!.cards[activeCardId]!,
      messages: [
        {
          id: 'huge-edits',
          role: 'assistant',
          content: '',
          createdAt: '2026-05-03T11:00:00.000Z',
          meta: {
            kind: 'edits',
            structuredData: JSON.stringify({
              itemId: 'toolu_x',
              kind: 'edits',
              status: 'completed',
              files: [
                { path: 'src/renderer/app.js', kind: 'modified', addedLines: 1, removedLines: 1, patch: hugePatch },
                { path: 'src/other.ts', kind: 'modified', addedLines: 1, removedLines: 1, patch: hugePatch },
              ],
            }),
          },
        },
      ],
    }

    const snapshot = createQueuedPersistenceStateSnapshot(state)
    const snapshotStructuredData = snapshot.columns[0]!.cards[activeCardId]!.messages[0]!.meta?.structuredData ?? ''
    const original = state.columns[0]!.cards[activeCardId]!.messages[0]!.meta?.structuredData ?? ''

    assert.ok(snapshotStructuredData.length < original.length, 'oversized edits payload should shrink')

    const parsed = JSON.parse(snapshotStructuredData) as {
      kind?: string
      files?: Array<{ path?: string; patch?: string }>
    }
    assert.equal(parsed.kind, 'edits')
    assert.equal(parsed.files?.length, 2)
    assert.equal(parsed.files?.[0]?.path, 'src/renderer/app.js')
    assert.match(parsed.files?.[0]?.patch ?? '', /truncated in queued state save/)
  })

  it('keeps model picks on the queued path even when another card is still streaming', () => {
    const state = createDefaultState('')
    const activeCardId = state.columns[0]?.layout.type === 'pane'
      ? state.columns[0].layout.activeTabId
      : ''

    if (!activeCardId) {
      throw new Error('Expected default state to include an active card.')
    }

    state.columns[0]!.cards[activeCardId] = {
      ...state.columns[0]!.cards[activeCardId]!,
      status: 'streaming',
    }

    assert.equal(shouldPersistActionImmediately('selectCardModel', state), false)
    assert.equal(shouldPersistActionImmediately('updateRequestModels', state), false)
  })

  it('keeps model picks on the queued path when no stream is active', () => {
    const state = createDefaultState('')

    assert.equal(shouldPersistActionImmediately('selectCardModel', state), false)
  })

  it('routes high-churn chat mutations through queued persistence', () => {
    assert.equal(shouldUseQueuedPersistenceForAction('appendAssistantDelta'), true)
    assert.equal(shouldUseQueuedPersistenceForAction('appendMessages'), true)
    assert.equal(shouldUseQueuedPersistenceForAction('upsertMessages'), true)
    assert.equal(shouldUseQueuedPersistenceForAction('updateCard'), true)
    assert.equal(shouldUseQueuedPersistenceForAction('rememberModelReasoningEffort'), true)
    assert.equal(shouldUseQueuedPersistenceForAction('importExternalSession'), true)
    assert.equal(shouldUseQueuedPersistenceForAction('removeSessionHistory'), true)
    assert.equal(shouldUseQueuedPersistenceForAction('resetCardConversation'), false)
    assert.equal(shouldUseQueuedPersistenceForAction('replace'), false)
  })

  // 症状：切 tab / 打字 / 拖列宽时整窗卡顿，长时间使用后无退出日志地闪退。
  // 根因：2026-08-11 实测这些纯 UI 高频动作走 persistImmediately，每次把完整
  // 1.17MB state 过 IPC，主进程 Zod 全量校验后回传，渲染进程再 Zod 校验一次；
  // 拖列宽/resizePane 逐帧触发，打字逐键触发，单次往返产生 ~5MB 深克隆垃圾。
  // 不能改成"只在拖拽结束保存"：这些动作分散在多个组件里，白名单是唯一的收口点。
  it('routes high-frequency UI-only mutations through queued persistence', () => {
    assert.equal(shouldUseQueuedPersistenceForAction('setCardDraft'), true)
    assert.equal(shouldUseQueuedPersistenceForAction('setActiveTab'), true)
    assert.equal(shouldUseQueuedPersistenceForAction('setColumnWidth'), true)
    assert.equal(shouldUseQueuedPersistenceForAction('setColumnWidths'), true)
    assert.equal(shouldUseQueuedPersistenceForAction('resizePane'), true)
    assert.equal(shouldUseQueuedPersistenceForAction('reorderTab'), true)
  })

  // 结构性动作必须保持立即落盘：崩溃时丢一次防抖窗口的差异会留下悬空引用。
  it('keeps structural mutations on the immediate persistence path', () => {
    assert.equal(shouldUseQueuedPersistenceForAction('addColumn'), false)
    assert.equal(shouldUseQueuedPersistenceForAction('removeColumn'), false)
    assert.equal(shouldUseQueuedPersistenceForAction('closeTab'), false)
    assert.equal(shouldUseQueuedPersistenceForAction('duplicateColumn'), false)
    assert.equal(shouldUseQueuedPersistenceForAction('restoreSession'), false)
  })

  it('flags runtime-routing changes for immediate backend sync', () => {
    const state = createDefaultState('')

    assert.equal(shouldSyncRuntimeSettings({ type: 'updateSettings', patch: { cliRoutingEnabled: false } }), true)
    assert.equal(shouldSyncRuntimeSettings({ type: 'updateSettings', patch: { resilientProxyEnabled: false } }), true)
    assert.equal(shouldSyncRuntimeSettings({ type: 'updateSettings', patch: { resilientProxyStallTimeoutSec: 120 } }), true)
    assert.equal(shouldSyncRuntimeSettings({ type: 'updateSettings', patch: { codexSilenceTimeoutMinutes: 7 } }), true)
    assert.equal(shouldSyncRuntimeSettings({ type: 'updateSettings', patch: { resilientProxyFirstByteTimeoutSec: 180 } }), true)
    assert.equal(shouldSyncRuntimeSettings({ type: 'updateSettings', patch: { resilientProxyMaxRetries: -1 } }), true)
    assert.equal(
      shouldSyncRuntimeSettings({
        type: 'updateSettings',
        patch: { closeBehavior: 'tray' } as never,
      }),
      true,
    )
    assert.equal(
      shouldSyncRuntimeSettings({
        type: 'updateRequestModels',
        patch: { claude: 'claude-opus-4-8' },
      }),
      true,
    )
    assert.equal(
      shouldSyncRuntimeSettings({
        type: 'updateSettings',
        patch: {
          providerProfiles: state.settings.providerProfiles,
        },
      }),
      true,
    )
    assert.equal(
      shouldSyncRuntimeSettings({
        type: 'upsertProviderProfile',
        provider: 'codex',
        profile: {
          id: 'codex-profile-1',
          name: 'Codex Proxy',
          apiKey: 'sk-codex',
          baseUrl: 'https://codex.example/v1',
        },
      }),
      true,
    )
    assert.equal(
      shouldSyncRuntimeSettings({
        type: 'setActiveProviderProfile',
        provider: 'codex',
        profileId: 'codex-profile-1',
      }),
      true,
    )
    assert.equal(
      shouldSyncRuntimeSettings({
        type: 'removeProviderProfile',
        provider: 'codex',
        profileId: 'codex-profile-1',
      }),
      true,
    )
    assert.equal(shouldSyncRuntimeSettings({ type: 'updateSettings', patch: { theme: 'dark' } }), false)
  })

  it('batches rapid schedules and flushes only the newest state', () => {
    const queuedTitles: string[] = []
    const pendingTimers = new Map<unknown, () => void>()
    let nextTimerId = 1

    const scheduler = createQueuedStateSaveScheduler({
      delayMs: 200,
      queueStateSave: (state) => {
        queuedTitles.push(state.columns[0]?.title ?? '')
      },
      setTimeoutFn: (callback) => {
        const id = nextTimerId++
        pendingTimers.set(id, callback)
        return id
      },
      clearTimeoutFn: (id) => {
        pendingTimers.delete(id)
      },
    })

    const first = createDefaultState('')
    first.updatedAt = '2026-04-07T10:00:00.000Z'
    first.columns[0]!.title = 'First save'

    const second = createDefaultState('')
    second.updatedAt = '2026-04-07T10:00:01.000Z'
    second.columns[0]!.title = 'Latest save'

    scheduler.schedule(first)
    scheduler.schedule(second)

    assert.equal(pendingTimers.size, 1, 'expected a single pending flush after rescheduling')

    pendingTimers.values().next().value?.()

    assert.deepEqual(queuedTitles, ['Latest save'])
  })

  it('flushes pending state immediately when requested', () => {
    const queuedTitles: string[] = []

    const scheduler = createQueuedStateSaveScheduler({
      delayMs: 200,
      queueStateSave: (state) => {
        queuedTitles.push(state.columns[0]?.title ?? '')
      },
      setTimeoutFn: (callback) => callback as unknown as number,
      clearTimeoutFn: () => undefined,
    })

    const state = createDefaultState('')
    state.updatedAt = '2026-04-07T10:00:00.000Z'
    state.columns[0]!.title = 'Flush now'

    scheduler.schedule(state)
    scheduler.flush()

    assert.deepEqual(queuedTitles, ['Flush now'])
  })

  it('keeps one in-flight streaming save timer while replacing the pending state', () => {
    const queuedTitles: string[] = []
    const pendingTimers = new Map<unknown, () => void>()
    const scheduledDelays: number[] = []
    let nextTimerId = 1

    const scheduler = createQueuedStateSaveScheduler({
      delayMs: 200,
      queueStateSave: (state) => {
        queuedTitles.push(state.columns[0]?.title ?? '')
      },
      setTimeoutFn: (callback, delayMs) => {
        const id = nextTimerId++
        pendingTimers.set(id, callback)
        scheduledDelays.push(delayMs)
        return id
      },
      clearTimeoutFn: (id) => {
        pendingTimers.delete(id)
      },
    })

    const first = createDefaultState('')
    first.updatedAt = '2026-04-07T10:00:00.000Z'
    first.columns[0]!.title = 'First streaming save'

    const second = createDefaultState('')
    second.updatedAt = '2026-04-07T10:00:01.000Z'
    second.columns[0]!.title = 'Latest streaming save'

    scheduler.schedule(first, {
      delayMs: streamingQueuedStateSaveDelayMs,
      resetTimer: false,
    })
    scheduler.schedule(second, {
      delayMs: streamingQueuedStateSaveDelayMs,
      resetTimer: false,
    })

    assert.equal(pendingTimers.size, 1, 'expected only the original streaming timer to remain')
    assert.deepEqual(scheduledDelays, [streamingQueuedStateSaveDelayMs])

    pendingTimers.values().next().value?.()

    assert.deepEqual(queuedTitles, ['Latest streaming save'])
  })
})

import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { attachImagesToMessageMeta } from '../shared/chat-attachments.ts'
import { resolveChatRequestPayloadForCard } from '../src/chat-request-seeding.ts'
import { withoutRouteSessionSyncCursor } from '../src/route-session-sync.ts'
import { archiveCardToHistory, createDefaultSettings } from '../shared/default-state.ts'
import { getDuplicateColumnTitle } from '../shared/i18n.ts'
import {
  BRAINSTORM_TOOL_MODEL,
  DEFAULT_CODEX_MODEL,
  DEFAULT_GEMINI_MODEL,
  IMAGEEDITOR_TOOL_MODEL,
  STICKYNOTE_TOOL_MODEL,
  TEXTEDITOR_TOOL_MODEL,
  WEATHER_TOOL_MODEL,
} from '../shared/models.ts'
import { defaultAutoUrgeProfileId } from '../shared/schema.ts'
import type {
  AppState,
  BoardColumn,
  ChatCard,
  ChatMessage,
  PaneNode,
  SplitNode,
} from '../shared/schema.ts'
import { findNearestLargerPane, findPaneInLayout, ideReducer } from '../src/state.ts'

const timestamp = '2026-04-04T12:00:00.000Z'

const assistantMessage: ChatMessage = {
  id: 'msg-assistant',
  role: 'assistant',
  content: 'Hello',
  createdAt: timestamp,
}

const createCard = (overrides: Partial<ChatCard> = {}): ChatCard => ({
  id: overrides.id ?? 'card-1',
  title: overrides.title ?? 'Chat 1',
  sessionId: overrides.sessionId,
  sessionModel: overrides.sessionModel,
  providerSessions: overrides.providerSessions ?? {},
  contextTransfer: overrides.contextTransfer,
  streamId: overrides.streamId,
  status: overrides.status ?? 'idle',
  provider: overrides.provider ?? 'codex',
  model: overrides.model ?? DEFAULT_CODEX_MODEL,
  reasoningEffort: overrides.reasoningEffort ?? 'medium',
  thinkingEnabled: overrides.thinkingEnabled ?? true,
  planMode: overrides.planMode ?? false,
  autoUrgeActive: overrides.autoUrgeActive ?? false,
  autoUrgeProfileId: overrides.autoUrgeProfileId ?? defaultAutoUrgeProfileId,
  collapsed: overrides.collapsed ?? false,
  unread: overrides.unread ?? false,
  completionGlow: overrides.completionGlow,
  backgroundWorkPending: overrides.backgroundWorkPending,
  draft: overrides.draft ?? '',
  stickyNote: overrides.stickyNote ?? '',
  draftAttachments: overrides.draftAttachments ?? [],
  queuedSends: overrides.queuedSends ?? [],
  brainstorm: overrides.brainstorm ?? {
    prompt: '',
    provider: 'codex',
    model: DEFAULT_CODEX_MODEL,
    answerCount: 6,
    answers: [],
    failedAnswers: [],
  },
  messages: overrides.messages ?? [assistantMessage],
})

const createPane = (id: string, tabs: string[], activeTabId = tabs[0] ?? ''): PaneNode => ({
  type: 'pane',
  id,
  tabs,
  activeTabId,
})

const createSplit = (
  id: string,
  direction: SplitNode['direction'],
  children: Array<PaneNode | SplitNode>,
  ratios = children.map(() => 1 / children.length),
): SplitNode => ({
  type: 'split',
  id,
  direction,
  children,
  ratios,
})

const createColumn = (overrides: Partial<BoardColumn> = {}): BoardColumn => {
  const cards = overrides.cards ?? {
    'card-1': createCard({ id: 'card-1', provider: 'codex', model: DEFAULT_CODEX_MODEL }),
    'card-2': createCard({ id: 'card-2', title: 'Chat 2', provider: 'codex', model: DEFAULT_CODEX_MODEL }),
  }

  return {
    id: overrides.id ?? 'column-1',
    title: overrides.title ?? 'Workspace 1',
    provider: overrides.provider ?? 'codex',
    workspacePath: overrides.workspacePath ?? 'D:/repo/one',
    model: overrides.model ?? DEFAULT_CODEX_MODEL,
    width: overrides.width,
    layout: overrides.layout ?? createPane('pane-1', Object.keys(cards), 'card-1'),
    cards,
  }
}

const createState = (): AppState => ({
  version: 1,
  updatedAt: timestamp,
  stickyNoteArchive: {},
  automationBoards: {},
  settings: {
    ...createDefaultSettings(),
    requestModels: {
      codex: DEFAULT_CODEX_MODEL,
      claude: 'claude-sonnet-4-6',
      gemini: 'gemini-3.8-flash',
    },
  },
  columns: [
    createColumn({
      id: 'column-1',
      provider: 'codex',
      workspacePath: 'D:/repo/one',
      model: DEFAULT_CODEX_MODEL,
      layout: createPane('pane-1', ['card-1', 'card-2'], 'card-1'),
      cards: {
        'card-1': createCard({
          id: 'card-1',
          provider: 'codex',
          model: DEFAULT_CODEX_MODEL,
          sessionId: 'session-1',
          streamId: 'stream-1',
          status: 'streaming',
          draft: 'Keep this note',
        }),
        'card-2': createCard({
          id: 'card-2',
          title: 'Chat 2',
          provider: 'codex',
          model: DEFAULT_CODEX_MODEL,
          messages: [],
        }),
      },
    }),
    createColumn({
      id: 'column-2',
      title: 'Workspace 2',
      provider: 'claude',
      workspacePath: 'D:/repo/two',
      model: 'claude-opus-4-7',
      layout: createPane('pane-2', ['card-3'], 'card-3'),
      cards: {
        'card-3': createCard({
          id: 'card-3',
          title: 'Claude Chat',
          provider: 'claude',
          model: 'claude-opus-4-7',
          messages: [],
        }),
      },
    }),
  ],
  sessionHistory: [],
})

describe('wake timer completion receipts', () => {
  it('keeps completion across local command output, but not a conversation reset', () => {
    const state = createState()
    const card = state.columns[0]!.cards['card-2']!
    card.messages = [assistantMessage]
    card.wakeTimerCompleted = true
    const logged = ideReducer(state, {
      type: 'appendMessages', columnId: 'column-1', cardId: card.id,
      messages: [{ ...assistantMessage, id: 'model-log', role: 'system' }],
    })
    assert.equal(logged.columns[0]!.cards[card.id]!.wakeTimerCompleted, true)
    const reset = ideReducer(logged, { type: 'resetCardConversation', columnId: 'column-1', cardId: card.id })
    assert.equal(reset.columns[0]!.cards[card.id]!.wakeTimerCompleted, undefined)
  })

  it('forgets a previous success when a new run starts even before the transcript changes', () => {
    const state = createState()
    const card = state.columns[0]!.cards['card-2']!
    card.messages = [assistantMessage]
    card.wakeTimerCompleted = true
    const next = ideReducer(state, {
      type: 'updateCard', columnId: 'column-1', cardId: card.id, patch: { status: 'streaming' },
    })
    assert.equal(next.columns[0]!.cards[card.id]!.wakeTimerCompleted, undefined)
  })
})

describe('ideReducer pane layout', () => {
  it('applies a burst of activity updates with linear ID reads while retaining the first slot and timestamp', () => {
    const state = createState()
    let reads = 0
    const history = Array.from({ length: 320 }, (_, i) => ({
      ...assistantMessage, get id() { reads++; return 'cmd-' + i },
    }))
    const duplicate = { ...assistantMessage, id: 'cmd-0', content: 'legacy' }
    const card = state.columns[0]!.cards['card-1']!
    card.messages = [...history, duplicate]
    Object.freeze(card.messages)
    const replay = history.map((_, i) => ({
      ...assistantMessage, id: 'cmd-' + i, createdAt: 'later', content: 'done',
    }))
    const first = { ...assistantMessage, id: 'new', createdAt: 'first' }
    const next = ideReducer(state, {
      type: 'upsertMessages', columnId: 'column-1', cardId: card.id,
      messages: [...replay.toReversed(), first, { ...first, createdAt: 'last', content: 'updated' }],
    }).columns[0]!.cards[card.id]!.messages
    assert.ok(reads <= 3 * history.length, `read ${reads} historical IDs for ${history.length} updates`)
    assert.deepEqual(next.slice(0, history.length), replay.map(m => ({ ...m, createdAt: timestamp })))
    assert.equal(next[history.length], duplicate)
    assert.equal(next.length, history.length + 2)
    assert.deepEqual(next.at(-1), { ...first, content: 'updated' })
  })

  it('appends a batch without copying the historical prefix for each addition', () => {
    const state = createState()
    const card = state.columns[0]!.cards['card-1']!
    let reads = 0
    const history = Array.from({ length: 40 }, (_, i) => ({ ...assistantMessage, id: 'old-' + i }))
    card.messages = new Proxy(history, {
      get(target, key, receiver) {
        if (key === '0') reads++
        return Reflect.get(target, key, receiver)
      },
    })
    const additions = history.map((m, i) => ({ ...m, id: 'new-' + i }))
    const next = ideReducer(state, {
      type: 'appendMessages', columnId: 'column-1', cardId: card.id, messages: additions,
    }).columns[0]!.cards[card.id]!.messages
    assert.deepEqual(next, [...history, ...additions])
    assert.ok(reads <= 3, `copied the history prefix ${reads} times`)
  })

  it('does not reserve filtered errors in upserts, but append dedupes every submitted ID', () => {
    const state = createState()
    const card = state.columns[0]!.cards['card-1']!
    const error = { ...assistantMessage, content: 'API Error: busy (request id: 1)' }
    card.messages = [error]
    const retry = { ...error, id: 'retry', content: 'API Error: busy (request id: 2)' }
    const boundary = { ...assistantMessage, id: 'prompt', role: 'user' as const }
    const batch = [...Array.from({ length: 20 }, (_, i) => ({ ...assistantMessage, id: 'log-' + i })), retry, boundary, retry]
    for (const type of ['upsertMessages', 'appendMessages'] as const) {
      const result = ideReducer(state, { type, columnId: 'column-1', cardId: card.id, messages: batch })
      const messages = result.columns[0]!.cards[card.id]!.messages
      assert.deepEqual(messages.filter(m => m.id === 'retry'), type === 'upsertMessages' ? [retry] : [])
      assert.equal(messages[0], error)
    }
  })

  it('keeps appendMessages idempotent when a streamed message is replayed', () => {
    const state = createState()
    state.columns[0]!.cards['card-1']!.messages = [assistantMessage]

    const next = ideReducer(state, {
      type: 'appendMessages',
      columnId: 'column-1',
      cardId: 'card-1',
      messages: [
        {
          ...assistantMessage,
          content: '',
        },
        {
          id: 'msg-new',
          role: 'assistant',
          content: 'New streamed item',
          createdAt: timestamp,
        },
        {
          id: 'msg-new',
          role: 'assistant',
          content: 'Duplicate replay',
          createdAt: timestamp,
        },
      ],
    })

    const messages = next.columns[0]!.cards['card-1']!.messages
    assert.deepEqual(messages.map((message) => message.id), ['msg-assistant', 'msg-new'])
    assert.equal(messages[0]?.content, 'Hello')
    assert.equal(messages[1]?.content, 'New streamed item')
  })

  it('clears persisted deferred sends when resetting a conversation', () => {
    const state = createState()
    state.columns[0]!.cards['card-1']!.queuedSends = [{
      id: 'queued-1',
      prompt: 'send later',
      attachments: [],
    }]

    const reset = ideReducer(state, {
      type: 'resetCardConversation',
      columnId: 'column-1',
      cardId: 'card-1',
    })

    assert.deepEqual(reset.columns[0]!.cards['card-1']!.queuedSends, [])
  })

  it('clears the persisted transcript count when resetting a conversation', () => {
    const state = createState()
    state.columns[0]!.cards['card-1']!.messageCount = 640

    const reset = ideReducer(state, {
      type: 'resetCardConversation',
      columnId: 'column-1',
      cardId: 'card-1',
    })

    assert.equal(reset.columns[0]!.cards['card-1']!.messageCount, 0)
  })

  it('clears a persisted wake timer batch when resetting a conversation', () => {
    const state = createState()
    const card = state.columns[0]!.cards['card-1']!
    card.wakeTimerActive = true
    card.wakeTimerQueuedSends = [{ id: 'wake-1', prompt: 'later', attachments: [] }]
    card.wakeTimerArmedAt = '2026-07-25T00:00:00.000Z'
    card.wakeTimerWakeAt = '2026-07-25T00:30:00.000Z'
    card.wakeTimerPendingTargetIds = ['card-2']

    const reset = ideReducer(state, {
      type: 'resetCardConversation',
      columnId: 'column-1',
      cardId: 'card-1',
    })
    const resetCard = reset.columns[0]!.cards['card-1']!

    assert.equal(resetCard.wakeTimerActive, false)
    assert.deepEqual(resetCard.wakeTimerQueuedSends, [])
    assert.equal(resetCard.wakeTimerArmedAt, undefined)
    assert.equal(resetCard.wakeTimerWakeAt, undefined)
    assert.deepEqual(resetCard.wakeTimerPendingTargetIds, [])
  })

  it('stores normalized custom accent colors through the settings action', () => {
    const state = createState()
    const customized = ideReducer(state, {
      type: 'updateSettings',
      patch: { accentColor: '#AbC' },
    })

    assert.equal(customized.settings.accentColor, '#aabbcc')

    const reset = ideReducer(customized, {
      type: 'updateSettings',
      patch: { accentColor: null },
    })

    assert.equal(reset.settings.accentColor, null)
  })

  it('switches into the custom theme and keeps its base appearance', () => {
    const state = createState()
    const custom = ideReducer(state, {
      type: 'updateSettings',
      patch: { theme: 'custom', customThemeBase: 'light' },
    })

    assert.equal(custom.settings.theme, 'custom')
    assert.equal(custom.settings.customThemeBase, 'light')

    const backToDark = ideReducer(custom, {
      type: 'updateSettings',
      patch: { theme: 'dark' },
    })

    assert.equal(backToDark.settings.theme, 'dark')
    assert.equal(backToDark.settings.customThemeBase, 'light')
  })

  it('finds the nearest larger pane for auxiliary tabs like plan previews', () => {
    const layout = createSplit(
      'split-root',
      'horizontal',
      [
        createPane('pane-large', ['card-1'], 'card-1'),
        createSplit(
          'split-right',
          'vertical',
          [
            createPane('pane-small-top', ['card-2'], 'card-2'),
            createPane('pane-small-bottom', ['card-3'], 'card-3'),
          ],
          [0.4, 0.6],
        ),
      ],
      [0.68, 0.32],
    )

    assert.equal(findNearestLargerPane(layout, 'pane-small-top')?.id, 'pane-small-bottom')
    assert.equal(findNearestLargerPane(layout, 'pane-small-bottom')?.id, 'pane-large')
    assert.equal(findNearestLargerPane(layout, 'pane-large'), null)
  })

  it('resets chat sessions when the column provider changes', () => {
    const next = ideReducer(createState(), {
      type: 'updateColumn',
      columnId: 'column-1',
      patch: { provider: 'claude' },
    })

    const updated = next.columns[0]
    assert.equal(updated.provider, 'claude')
    assert.equal(updated.model, 'claude-sonnet-4-6')
    assert.equal(updated.cards['card-1']?.sessionId, undefined)
    assert.equal(updated.cards['card-1']?.streamId, undefined)
    assert.equal(updated.cards['card-1']?.status, 'idle')
    assert.equal(updated.cards['card-1']?.draft, 'Keep this note')
  })

  it('restores crash-archived sessions back into the matching workspace with one action', () => {
    const state = createState()
    state.sessionHistory = [
      {
        id: 'session-history-1',
        title: 'Recovered build thread',
        sessionId: 'session-history-1',
        provider: 'codex',
        model: DEFAULT_CODEX_MODEL,
        workspacePath: 'D:/repo/one',
        messages: [
          {
            id: 'msg-recovered',
            role: 'assistant',
            content: 'Recovered from crash archive',
            createdAt: timestamp,
          },
        ],
        archivedAt: '2026-04-11T05:30:00.000Z',
      },
    ]

    const next = ideReducer(state, {
      type: 'restoreSessionEntries',
      entryIds: ['session-history-1'],
    })

    assert.equal(next.sessionHistory.length, 0, 'restored entries should leave session history')

    const restoredColumn = next.columns[0]
    const restoredPane = restoredColumn.layout as PaneNode
    const restoredCardId = restoredPane.activeTabId
    const restoredCard = restoredColumn.cards[restoredCardId]

    assert.ok(restoredCard, 'expected the restored chat to be reopened in the matching workspace')
    assert.equal(restoredCard?.title, 'Recovered build thread')
    assert.equal(restoredCard?.messages[0]?.content, 'Recovered from crash archive')
  })

  it('skips no-op card patches so identical auto-urge updates do not churn the whole board', () => {
    const state = createState()

    const next = ideReducer(state, {
      type: 'updateCard',
      columnId: 'column-1',
      cardId: 'card-1',
      patch: {
        autoUrgeProfileId: state.columns[0]!.cards['card-1']!.autoUrgeProfileId,
      },
    })

    assert.equal(next, state)
    assert.equal(next.updatedAt, state.updatedAt)
  })

  it('restores a history session with its archived provider, model, and session id', () => {
    const state = createState()
    state.sessionHistory = [
      {
        id: 'session-history-claude',
        title: 'Claude archived thread',
        sessionId: 'claude-session-1',
        contextTransfer: {
          sourceProvider: 'codex',
          sourceModel: 'gpt-5.6-sol',
          sourceSessionId: 'codex-return-session',
        },
        provider: 'claude',
        model: 'claude-sonnet-4-6',
        workspacePath: 'D:/repo/one',
        messages: [assistantMessage],
        archivedAt: '2026-04-11T05:45:00.000Z',
      },
    ]

    const next = ideReducer(state, {
      type: 'restoreSession',
      columnId: 'column-1',
      entryId: 'session-history-claude',
    })

    const restoredColumn = next.columns[0]
    const restoredPane = restoredColumn.layout as PaneNode
    const restoredCard = restoredColumn.cards[restoredPane.activeTabId]

    assert.ok(restoredCard, 'expected the archived chat to reopen')
    assert.equal(restoredCard?.provider, 'claude')
    assert.equal(restoredCard?.model, 'claude-sonnet-4-6')
    assert.equal(restoredCard?.sessionId, 'claude-session-1')
    assert.deepEqual(restoredCard?.contextTransfer, state.sessionHistory[0]?.contextTransfer)
  })

  // 症状（2026-09-26）：关闭再重开会话/工作区后，沉底面板仍显示「正在运行的子智能体…运行中」。
  // 关闭时 CLI 进程已结束，存档里的 running 快照再无推送能结算它。
  it('retires running Claude sub-agent snapshots when a closed session or workspace is reopened', () => {
    const agentsMessage: ChatMessage = {
      id: 'claude:stream-1:item:agent-status:claude',
      role: 'assistant',
      content: '',
      createdAt: timestamp,
      meta: {
        provider: 'claude',
        kind: 'agents',
        itemId: 'agent-status:claude',
        structuredData: JSON.stringify({
          view: 'status',
          agents: [{ threadId: 'workflow:1', title: 'Workflow', status: 'running' }],
        }),
      },
    }
    const statusOf = (card: ChatCard | undefined) =>
      JSON.parse(card?.messages.find((m) => m.meta?.kind === 'agents')?.meta?.structuredData ?? '{}')
        .agents?.[0]?.status

    const state = createState()
    state.sessionHistory = [{
      id: 'h1', title: 't', sessionId: 's1', provider: 'claude', model: 'claude-sonnet-4-6',
      workspacePath: 'D:/repo/one', messages: [agentsMessage], archivedAt: timestamp,
    }]
    const reopened = ideReducer(state, { type: 'restoreSession', columnId: 'column-1', entryId: 'h1' })
    const pane = reopened.columns[0]!.layout as PaneNode
    assert.equal(statusOf(reopened.columns[0]!.cards[pane.activeTabId]), 'interrupted')

    const wsState = createState()
    const next = ideReducer(wsState, {
      type: 'restoreClosedWorkspace',
      columnId: wsState.columns[0]!.id,
      snapshot: {
        closeId: 'c1',
        closedAt: timestamp,
        column: createColumn({
          id: 'closed', layout: createPane('p', ['k'], 'k'),
          cards: { k: createCard({ id: 'k', provider: 'claude', messages: [agentsMessage] }) },
        }),
      },
    })
    assert.equal(statusOf(next.columns[0]!.cards.k), 'interrupted')

    // 症状（2026-10-17）：历史侧栏重开会话后，沉底面板仍冻结在「运行中 2分33秒」。
    // 根因：UI 的 handleRestoreSession 与崩溃恢复都走 importExternalSession，不走 restoreSession。
    const imported = ideReducer(createState(), {
      type: 'importExternalSession',
      columnId: 'column-1',
      entry: state.sessionHistory[0]!,
    })
    const importedPane = imported.columns[0]!.layout as PaneNode
    assert.equal(statusOf(imported.columns[0]!.cards[importedPane.activeTabId]), 'interrupted')
  })

  it('keeps agent-created history ineligible for reflection through both reopen paths', () => {
    for (const origin of [{ spawnedByAgent: true }, { parentCardId: 'old-parent' }, {}]) {
      const state = createState()
      state.sessionHistory = archiveCardToHistory([], { ...createCard(), ...origin }, 'D:/repo')
      const entry = state.sessionHistory[0]!
      for (const type of ['restoreSession', 'importExternalSession'] as const) {
        const reopened = ideReducer(state, type === 'restoreSession'
          ? { type, columnId: 'column-1', entryId: entry.id }
          : { type, columnId: 'column-1', entry })
        const column = reopened.columns[0]!
        const card = column.cards[(column.layout as PaneNode).activeTabId]!
        assert.equal(!!card.spawnedByAgent, Object.keys(origin).length > 0, type)
        assert.equal(card.parentCardId, undefined)
      }
    }
  })

  it('imports an external session with its archived provider, model, and session id', () => {
    const state = createState()

    const next = ideReducer(state, {
      type: 'importExternalSession',
      columnId: 'column-1',
      entry: {
        id: 'external-session-1',
        title: 'Imported Claude thread',
        sessionId: 'external-claude-session-1',
        provider: 'claude',
        model: 'claude-haiku-4-5-20251001',
        workspacePath: 'D:/repo/three',
        messages: [assistantMessage],
        archivedAt: '2026-04-11T06:00:00.000Z',
      },
    })

    const restoredColumn = next.columns[0]
    const restoredPane = restoredColumn.layout as PaneNode
    const restoredCard = restoredColumn.cards[restoredPane.activeTabId]

    assert.ok(restoredCard, 'expected the imported chat to open in the target column')
    assert.equal(restoredCard?.provider, 'claude')
    assert.equal(restoredCard?.model, 'claude-haiku-4-5-20251001')
    assert.equal(restoredCard?.sessionId, 'external-claude-session-1')
  })

  it('restores a history session as the newest tab even if the pane tab history still points at an existing tab', () => {
    const state = createState()
    state.columns[0] = createColumn({
      id: 'column-1',
      provider: 'codex',
      workspacePath: 'D:/repo/one',
      model: DEFAULT_CODEX_MODEL,
      layout: {
        ...createPane('pane-1', ['card-1', 'card-2'], 'card-2'),
        tabHistory: ['card-1', 'card-2'],
      },
      cards: {
        'card-1': createCard({
          id: 'card-1',
          title: 'Already Open 1',
          provider: 'codex',
          model: DEFAULT_CODEX_MODEL,
        }),
        'card-2': createCard({
          id: 'card-2',
          title: 'Already Open 2',
          provider: 'codex',
          model: DEFAULT_CODEX_MODEL,
        }),
      },
    })

    const next = ideReducer(state, {
      type: 'importExternalSession',
      columnId: 'column-1',
      paneId: 'pane-1',
      entry: {
        id: 'external-history-newest-tab',
        title: 'Restored History Should Open',
        sessionId: 'external-history-newest-session',
        provider: 'claude',
        model: 'claude-sonnet-4-6',
        workspacePath: 'D:/repo/one',
        messages: [assistantMessage],
        archivedAt: '2026-04-11T06:08:00.000Z',
      },
    })

    const restoredColumn = next.columns[0]
    const restoredPane = restoredColumn.layout as PaneNode
    const restoredCardId = Object.keys(restoredColumn.cards).find((cardId) => !state.columns[0]?.cards[cardId])

    assert.ok(restoredCardId, 'expected a new history card to be inserted')
    assert.equal(restoredPane.tabs[0], restoredCardId, 'restored history should be inserted at the front')
    assert.equal(restoredPane.activeTabId, restoredCardId, 'restored history should become the active tab')
    assert.equal(
      restoredPane.tabHistory?.at(-1),
      restoredCardId,
      'restored history must be the newest tab-history entry so normalization cannot reactivate an old tab',
    )
  })

  it('restores a history session into the requested pane instead of always hijacking the first pane', () => {
    const state = createState()
    state.columns[0] = createColumn({
      id: 'column-1',
      provider: 'codex',
      workspacePath: 'D:/repo/one',
      model: DEFAULT_CODEX_MODEL,
      layout: createSplit(
        'split-root',
        'horizontal',
        [createPane('pane-left', ['card-1'], 'card-1'), createPane('pane-right', ['card-2'], 'card-2')],
      ),
      cards: {
        'card-1': createCard({
          id: 'card-1',
          title: 'Left Chat',
          provider: 'codex',
          model: DEFAULT_CODEX_MODEL,
        }),
        'card-2': createCard({
          id: 'card-2',
          title: 'Right Chat',
          provider: 'codex',
          model: DEFAULT_CODEX_MODEL,
        }),
      },
    })

    const next = ideReducer(state, {
      type: 'importExternalSession',
      columnId: 'column-1',
      paneId: 'pane-right',
      entry: {
        id: 'external-session-target-pane',
        title: 'Restore Me Here',
        sessionId: 'target-pane-session',
        provider: 'claude',
        model: 'claude-sonnet-4-6',
        workspacePath: 'D:/repo/one',
        messages: [assistantMessage],
        archivedAt: '2026-04-11T06:10:00.000Z',
      },
    })

    const restoredColumn = next.columns[0]
    const leftPane = findPaneInLayout(restoredColumn.layout, 'pane-left')
    const rightPane = findPaneInLayout(restoredColumn.layout, 'pane-right')
    const newCardId = Object.keys(restoredColumn.cards).find((cardId) => !state.columns[0]?.cards[cardId])
    const restoredCard = newCardId ? restoredColumn.cards[newCardId] : undefined

    assert.ok(newCardId, 'expected a restored card to be inserted')
    assert.ok(leftPane, 'expected the left pane to remain in the layout')
    assert.ok(rightPane, 'expected the right pane to remain in the layout')
    assert.equal(leftPane?.activeTabId, 'card-1', 'the left pane should keep its active tab')
    assert.equal(
      rightPane?.activeTabId,
      newCardId,
      'the restored history session should open in the requested pane',
    )
    assert.equal(restoredCard?.title, 'Restore Me Here')
    assert.equal(restoredCard?.provider, 'claude')
    assert.equal(restoredCard?.sessionId, 'target-pane-session')
  })

  it('rebases workspace-scoped session history when a column workspace path changes', () => {
    const state = createState()
    state.sessionHistory = [
      {
        id: 'history-current-workspace',
        title: 'Current workspace archive',
        sessionId: 'session-current-workspace',
        provider: 'codex',
        model: DEFAULT_CODEX_MODEL,
        workspacePath: 'D:/repo/one',
        messages: [assistantMessage],
        archivedAt: '2026-04-11T07:00:00.000Z',
      },
      {
        id: 'history-other-workspace',
        title: 'Other workspace archive',
        sessionId: 'session-other-workspace',
        provider: 'claude',
        model: 'claude-sonnet-4-6',
        workspacePath: 'D:/repo/two',
        messages: [assistantMessage],
        archivedAt: '2026-04-11T07:05:00.000Z',
      },
    ]

    const next = ideReducer(state, {
      type: 'updateColumn',
      columnId: 'column-1',
      patch: { workspacePath: 'D:/repo/new' },
    })

    assert.equal(
      next.sessionHistory.find((entry) => entry.id === 'history-current-workspace')?.workspacePath,
      'D:/repo/new',
      'history archived from the edited column should follow the current workspace path',
    )
    assert.equal(
      next.sessionHistory.find((entry) => entry.id === 'history-other-workspace')?.workspacePath,
      'D:/repo/two',
      'history from a different workspace should stay untouched',
    )
  })

  it('duplicates a column by cloning its cards and pane layout', () => {
    const state = createState()
    state.columns[0]!.cards['card-1']!.wakeTimerActive = true
    state.columns[0]!.cards['card-1']!.wakeTimerQueuedSends = [
      { id: 'wake-copy-guard', prompt: 'must not duplicate', attachments: [] },
    ]
    const next = ideReducer(state, {
      type: 'duplicateColumn',
      columnId: 'column-1',
    })

    const duplicated = next.columns[2]
    assert.ok(duplicated)
    assert.equal(duplicated?.title, getDuplicateColumnTitle(next.settings.language, 'Workspace 1'))
    assert.equal(duplicated?.provider, 'codex')
    assert.equal(duplicated?.workspacePath, 'D:/repo/one')
    assert.equal(duplicated?.model, DEFAULT_CODEX_MODEL)
    assert.notEqual(duplicated?.id, 'column-1')

    const duplicatedCardIds = Object.keys(duplicated?.cards ?? {})
    assert.equal(duplicatedCardIds.length, 2)
    assert.ok(!duplicatedCardIds.includes('card-1'))
    assert.ok(!duplicatedCardIds.includes('card-2'))

    const duplicatedCards = Object.values(duplicated?.cards ?? {})
    assert.deepEqual(
      duplicatedCards.map((card) => card.title),
      ['Chat 1', 'Chat 2'],
    )
    assert.equal(duplicatedCards[0]?.sessionId, undefined)
    assert.equal(duplicatedCards[0]?.streamId, undefined)
    assert.equal(duplicatedCards[0]?.status, 'idle')
    assert.equal(duplicatedCards[0]?.draft, 'Keep this note')
    assert.equal(duplicatedCards[0]?.messages.length, 1)
    assert.equal(duplicatedCards[0]?.wakeTimerActive, false)
    assert.deepEqual(duplicatedCards[0]?.wakeTimerQueuedSends, [])

    const duplicatedLayout = duplicated?.layout as PaneNode
    assert.equal(duplicatedLayout.type, 'pane')
    assert.equal(duplicatedLayout.tabs.length, 2)
    assert.ok(duplicatedLayout.tabs.every((tabId) => duplicatedCardIds.includes(tabId)))
    assert.ok(duplicatedCardIds.includes(duplicatedLayout.activeTabId))
  })

  it('adds a new tab to the target pane and activates it', () => {
    const next = ideReducer(createState(), {
      type: 'addTab',
      columnId: 'column-1',
      paneId: 'pane-1',
    })

    const pane = next.columns[0].layout as PaneNode
    assert.equal(pane.type, 'pane')
    assert.equal(pane.tabs.length, 3)
    assert.ok(pane.activeTabId in next.columns[0].cards)
    assert.ok(!['card-1', 'card-2'].includes(pane.activeTabId))
    assert.equal(next.columns[0].cards[pane.activeTabId]?.provider, 'codex')
    assert.equal(next.columns[0].cards[pane.activeTabId]?.model, DEFAULT_CODEX_MODEL)
  })

  // 用户 2026-12-01：对方经派发链接开的会话和自己开的长得一样，被当成自己的关掉了。
  it('marks a tab opened through a dispatch link so the host can tell it from their own', () => {
    const next = ideReducer(createState(), {
      type: 'addTab',
      columnId: 'column-1',
      paneId: 'pane-1',
      cardId: 'remote-card',
      remoteDispatched: true,
    })

    assert.equal(next.columns[0].cards['remote-card']?.remoteDispatched, true)

    // 用户 2026-12-01：对方一开会话，主机正在打字的 tab 就被顶走、输入被打断。
    // 和 agent 派发的会话同一个规矩：静默加在后台，活动 tab 不动。
    const before = createState().columns[0].layout as PaneNode
    const pane = next.columns[0].layout as PaneNode
    assert.ok(before.activeTabId)
    assert.equal(pane.activeTabId, before.activeTabId)
    assert.equal(pane.tabs.at(-1), 'remote-card')

    const own = ideReducer(next, { type: 'addTab', columnId: 'column-1', paneId: 'pane-1' })
    const ownPane = own.columns[0].layout as PaneNode
    assert.equal(own.columns[0].cards[ownPane.activeTabId]?.remoteDispatched, undefined)
  })

  it('keeps auto urge manual for new chats even when the feature is enabled globally', () => {
    const state = createState()
    state.settings.autoUrgeEnabled = true

    const next = ideReducer(state, {
      type: 'addTab',
      columnId: 'column-1',
      paneId: 'pane-1',
    })

    const pane = next.columns[0].layout as PaneNode
    const newCard = next.columns[0].cards[pane.activeTabId] as ChatCard & {
      autoUrgeActive?: boolean
      autoUrgeProfileId?: string
    }

    assert.equal(newCard.autoUrgeActive, false)
    assert.equal(newCard.autoUrgeProfileId, defaultAutoUrgeProfileId)
  })

  it('seeds a new tab with the remembered wake condition instead of the built-in default', () => {
    const state = createState()
    state.settings.wakeTimerDefaultMode = 'duration'
    state.settings.wakeTimerDefaultDurationMinutes = 90

    const next = ideReducer(state, {
      type: 'addTab',
      columnId: 'column-1',
      paneId: 'pane-1',
    })

    const pane = next.columns[0].layout as PaneNode
    const newCard = next.columns[0].cards[pane.activeTabId] as ChatCard

    assert.equal(newCard.wakeTimerMode, 'duration')
    assert.equal(newCard.wakeTimerDurationMinutes, 90)
    // The remembered condition is a seed for new tabs only; it must not switch
    // the timer on by itself.
    assert.equal(newCard.wakeTimerActive, false)
    assert.notEqual((next.columns[0].cards['card-1'] as ChatCard).wakeTimerMode, 'duration')
  })

  it('remembers a wake condition picked in the composer as the default for later tabs', () => {
    const next = ideReducer(createState(), {
      type: 'updateSettings',
      patch: { wakeTimerDefaultMode: 'left-tab', wakeTimerDefaultDurationMinutes: 15 },
    })

    assert.equal(next.settings.wakeTimerDefaultMode, 'left-tab')
    assert.equal(next.settings.wakeTimerDefaultDurationMinutes, 15)
  })

  // 2026-08-16 发布前审计：看板模板的触发器会在**后台、无人操作**时替实例卡换
  // 模型。走同一个 selectCardModel 就意味着它顺手把新 tab 的继承链（lastModel、
  // 列种子）也改掉：用户明明选的是 sonnet，某个监工模板配了 opus，触发一次
  // 之后所有新开的 tab 都变成 opus。这是 pitfall 40 的反向（实例 → 全局），
  // 所以程序化调用必须能关掉"记住偏好"。（2026-09-02 起用户亲手换模型也不再
  // 回写 settings.requestModels，见 pitfall #356；这里连带守住它。）
  it('leaves the global model preference alone when the switch is programmatic', () => {
    const before = createState()
    const selected = ideReducer(before, {
      type: 'selectCardModel',
      columnId: 'column-2',
      cardId: 'card-3',
      provider: 'claude',
      model: 'claude-sonnet-4-6',
      rememberGlobalPreference: false,
    })

    // 卡自己必须真的换过去。
    assert.equal(selected.columns[1]?.cards['card-3']?.model, 'claude-sonnet-4-6')
    // 而全局默认、lastModel、列种子一个都不许动。
    assert.equal(selected.settings.requestModels.claude, before.settings.requestModels.claude)
    assert.equal(selected.settings.lastModel?.model, before.settings.lastModel?.model)
    assert.equal(selected.columns[1]?.model, before.columns[1]?.model)
  })

  it('drops the custom tool tab title when switching away from the tool', () => {
    const before = createState()
    const card = before.columns[1]!.cards['card-3']!
    card.model = STICKYNOTE_TOOL_MODEL
    card.toolTabTitle = '工作便签'
    const selected = ideReducer(before, {
      type: 'selectCardModel', columnId: 'column-2', cardId: card.id,
      provider: 'claude', model: 'claude-sonnet-4-6',
    })
    assert.equal(selected.columns[1]!.cards[card.id]!.toolTabTitle, undefined)
  })

  it('remembers the last selected chat model for future tabs in the same provider column', () => {
    const before = createState()
    before.settings.requestModels.claude = 'claude-fable-5-1'
    const selected = ideReducer(before, {
      type: 'selectCardModel',
      columnId: 'column-2',
      cardId: 'card-3',
      provider: 'claude',
      model: 'claude-sonnet-4-6',
    })

    // 新 tab 的继承链走 lastModel 与列种子，设置面板的默认不参与。
    assert.equal(selected.settings.requestModels.claude, 'claude-fable-5-1')
    assert.deepEqual(selected.settings.lastModel, { provider: 'claude', model: 'claude-sonnet-4-6' })
    assert.equal(selected.columns[1]?.model, 'claude-sonnet-4-6')

    const next = ideReducer(selected, {
      type: 'addTab',
      columnId: 'column-2',
      paneId: 'pane-2',
    })

    const pane = next.columns[1]?.layout as PaneNode
    const newCard = next.columns[1]?.cards[pane.activeTabId]

    assert.equal(newCard?.provider, 'claude')
    assert.equal(newCard?.model, 'claude-sonnet-4-6')
  })

  it('prefers the column remembered model over a global lastModel from the same provider', () => {
    const state = createState()
    state.columns[1] = {
      ...state.columns[1]!,
      model: 'claude-sonnet-4-6',
      cards: {
        'card-3': createCard({
          id: 'card-3',
          title: 'Claude Sonnet Chat',
          provider: 'claude',
          model: 'claude-sonnet-4-6',
          messages: [],
        }),
      },
      layout: createPane('pane-2', ['card-3'], 'card-3'),
    }
    state.settings.requestModels.claude = 'claude-opus-4-7'
    state.settings.lastModel = { provider: 'claude', model: 'claude-opus-4-7' }

    const next = ideReducer(state, {
      type: 'addTab',
      columnId: 'column-2',
      paneId: 'pane-2',
    })

    const pane = next.columns[1]?.layout as PaneNode
    const newCard = next.columns[1]?.cards[pane.activeTabId]

    assert.equal(newCard?.provider, 'claude')
    assert.equal(newCard?.model, 'claude-sonnet-4-6')
  })

  it('inherits the active pane chat provider before a stale global lastModel from another provider', () => {
    const state = createState()
    state.settings.lastModel = { provider: 'claude', model: 'claude-haiku-4-5-20251001' }
    state.columns[1] = {
      ...state.columns[1]!,
      provider: 'claude',
      model: 'claude-opus-4-7',
      cards: {
        'card-3': createCard({
          id: 'card-3',
          title: 'Codex Chat in Claude Column',
          provider: 'codex',
          model: DEFAULT_CODEX_MODEL,
          messages: [],
        }),
      },
      layout: createPane('pane-2', ['card-3'], 'card-3'),
    }

    const next = ideReducer(state, {
      type: 'addTab',
      columnId: 'column-2',
      paneId: 'pane-2',
    })

    const pane = next.columns[1]?.layout as PaneNode
    const newCard = next.columns[1]?.cards[pane.activeTabId]

    assert.equal(newCard?.provider, 'codex')
    assert.equal(newCard?.model, DEFAULT_CODEX_MODEL)
  })

  it('inherits the most recent pane chat model when a tool tab is active', () => {
    const state = createState()
    state.columns[1] = {
      ...state.columns[1]!,
      provider: 'claude',
      model: 'claude-fable-5',
      cards: {
        'card-sol': createCard({
          id: 'card-sol',
          title: 'Sol Chat',
          provider: 'codex',
          model: DEFAULT_CODEX_MODEL,
          messages: [],
        }),
        'card-tool': createCard({
          id: 'card-tool',
          title: 'Weather',
          provider: 'codex',
          model: WEATHER_TOOL_MODEL,
          messages: [],
        }),
      },
      layout: {
        ...createPane('pane-2', ['card-sol', 'card-tool'], 'card-tool'),
        tabHistory: ['card-sol', 'card-tool'],
      },
    }
    state.settings.lastModel = { provider: 'claude', model: 'claude-fable-5' }

    const next = ideReducer(state, {
      type: 'addTab',
      columnId: 'column-2',
      paneId: 'pane-2',
    })

    const pane = next.columns[1]?.layout as PaneNode
    const newCard = next.columns[1]?.cards[pane.activeTabId]

    assert.equal(newCard?.provider, 'codex')
    assert.equal(newCard?.model, DEFAULT_CODEX_MODEL)
  })

  it('prefers the most recent pane chat model over a stale column model from the same provider', () => {
    const state = createState()
    state.columns[1] = {
      ...state.columns[1]!,
      provider: 'claude',
      model: 'claude-fable-5',
      cards: {
        'card-chat': createCard({
          id: 'card-chat',
          title: 'Current Sonnet chat',
          provider: 'claude',
          model: 'claude-sonnet-5',
          messages: [],
        }),
        'card-tool': createCard({
          id: 'card-tool',
          title: 'Weather',
          provider: 'codex',
          model: WEATHER_TOOL_MODEL,
          messages: [],
        }),
      },
      layout: {
        ...createPane('pane-2', ['card-chat', 'card-tool'], 'card-tool'),
        tabHistory: ['card-chat', 'card-tool'],
      },
    }
    state.settings.requestModels.claude = 'claude-fable-5'
    state.settings.lastModel = { provider: 'claude', model: 'claude-sonnet-5' }

    const next = ideReducer(state, {
      type: 'addTab',
      columnId: 'column-2',
      paneId: 'pane-2',
    })

    const pane = next.columns[1]?.layout as PaneNode
    const newCard = next.columns[1]?.cards[pane.activeTabId]

    assert.equal(newCard?.provider, 'claude')
    assert.equal(newCard?.model, 'claude-sonnet-5')
  })

  it('uses the global last chat when a tool-only pane belongs to a stale Fable column', () => {
    const state = createState()
    state.columns[1] = {
      ...state.columns[1]!,
      provider: 'claude',
      model: 'claude-fable-5',
      cards: {
        'card-note': createCard({
          id: 'card-note',
          title: 'Design notes',
          provider: 'claude',
          model: STICKYNOTE_TOOL_MODEL,
          messages: [],
        }),
      },
      layout: createPane('pane-2', ['card-note'], 'card-note'),
    }
    state.settings.requestModels.claude = 'claude-fable-5'
    state.settings.lastModel = { provider: 'codex', model: DEFAULT_CODEX_MODEL }

    const next = ideReducer(state, {
      type: 'addTab',
      columnId: 'column-2',
      paneId: 'pane-2',
    })

    const pane = next.columns[1]?.layout as PaneNode
    const newCard = next.columns[1]?.cards[pane.activeTabId]

    assert.equal(newCard?.provider, 'codex')
    assert.equal(newCard?.model, DEFAULT_CODEX_MODEL)
  })

  // 陈旧 Fable 列的判定必须跟着模型 id 走，不能钉死在某一代的字面量上：
  // Fable 5.1 上线后列里残留的是 `claude-fable-5-1`，精确等值判定认不出它，
  // 于是那张按 Sonnet 聊过的 pane 新建 tab 又会被拉回昂贵的 Fable。
  it('prefers the recent pane chat over a stale Fable 5.1 column model', () => {
    const state = createState()
    state.columns[1] = {
      ...state.columns[1]!,
      provider: 'claude',
      model: 'claude-fable-5-1',
      cards: {
        'card-chat': createCard({
          id: 'card-chat',
          title: 'Current Sonnet chat',
          provider: 'claude',
          model: 'claude-sonnet-5',
          messages: [],
        }),
        'card-tool': createCard({
          id: 'card-tool',
          title: 'Weather',
          provider: 'codex',
          model: WEATHER_TOOL_MODEL,
          messages: [],
        }),
      },
      layout: {
        ...createPane('pane-2', ['card-chat', 'card-tool'], 'card-tool'),
        tabHistory: ['card-chat', 'card-tool'],
      },
    }
    state.settings.requestModels.claude = 'claude-fable-5-1'
    state.settings.lastModel = { provider: 'claude', model: 'claude-sonnet-5' }

    const next = ideReducer(state, {
      type: 'addTab',
      columnId: 'column-2',
      paneId: 'pane-2',
    })

    const pane = next.columns[1]?.layout as PaneNode
    const newCard = next.columns[1]?.cards[pane.activeTabId]

    assert.equal(newCard?.provider, 'claude')
    assert.equal(newCard?.model, 'claude-sonnet-5')
  })

  it('uses the updated provider default for future chats after settings change', () => {
    const state = createState()
    state.columns[1] = {
      ...state.columns[1]!,
      model: '',
      cards: {
        'card-3': createCard({
          id: 'card-3',
          title: 'Claude Chat',
          provider: 'claude',
          model: '',
          messages: [],
        }),
      },
      layout: createPane('pane-2', ['card-3'], 'card-3'),
    }

    const updated = ideReducer(state, {
      type: 'updateRequestModels',
      patch: { claude: 'claude-haiku-4-5-20251001' },
    })

    assert.equal(updated.settings.requestModels.claude, 'claude-haiku-4-5-20251001')

    const afterAddTab = ideReducer(updated, {
      type: 'addTab',
      columnId: 'column-2',
      paneId: 'pane-2',
    })

    const pane = afterAddTab.columns[1]?.layout as PaneNode
    const newCard = afterAddTab.columns[1]?.cards[pane.activeTabId]

    assert.equal(newCard?.provider, 'claude')
    assert.equal(newCard?.model, 'claude-haiku-4-5-20251001')

    const afterAddColumn = ideReducer(updated, { type: 'addColumn' })
    const addedColumn = afterAddColumn.columns.at(-1)

    assert.equal(addedColumn?.provider, 'claude')
    assert.equal(addedColumn?.model, 'claude-haiku-4-5-20251001')
  })

  it('uses a custom typed Claude default over a stale column model for future chats', () => {
    const state = createState()
    state.settings.requestModels.claude = 'claude-opus-4-7'
    state.columns[1] = {
      ...state.columns[1]!,
      provider: 'claude',
      model: 'claude-opus-4-7',
      cards: {
        'card-3': createCard({
          id: 'card-3',
          title: 'Claude Chat',
          provider: 'claude',
          model: 'claude-opus-4-7',
          messages: [assistantMessage],
        }),
      },
      layout: createPane('pane-2', ['card-3'], 'card-3'),
    }

    const updated = ideReducer(state, {
      type: 'updateRequestModels',
      patch: { claude: 'claude-opus-4-8' },
    })

    const afterAddTab = ideReducer(updated, {
      type: 'addTab',
      columnId: 'column-2',
      paneId: 'pane-2',
    })

    const pane = afterAddTab.columns[1]?.layout as PaneNode
    const newCard = afterAddTab.columns[1]?.cards[pane.activeTabId]

    assert.equal(newCard?.provider, 'claude')
    assert.equal(newCard?.model, 'claude-opus-4-8')
  })

  it('keeps an idle open chat card on its model when the typed Claude default changes', () => {
    const state = createState()
    state.settings.requestModels.claude = 'claude-opus-4-7'
    state.columns[1] = {
      ...state.columns[1]!,
      provider: 'claude',
      model: 'claude-opus-4-7',
      cards: {
        'card-3': createCard({
          id: 'card-3',
          title: 'Existing Claude Chat',
          provider: 'claude',
          model: 'claude-opus-4-7',
          sessionId: 'claude-old-default-session',
          sessionModel: 'claude-opus-4-7',
          providerSessions: { codex: 'saved-codex-session' },
          status: 'idle',
          messages: [assistantMessage],
        }),
      },
      layout: createPane('pane-2', ['card-3'], 'card-3'),
    }

    const updated = ideReducer(state, {
      type: 'updateRequestModels',
      patch: { claude: 'claude-opus-4-8' },
    })

    assert.equal(updated.settings.requestModels.claude, 'claude-opus-4-8')
    assert.equal(updated.columns[1]?.model, 'claude-opus-4-8')
    assert.equal(updated.columns[1]?.cards['card-3']?.model, 'claude-opus-4-7')
    assert.equal(updated.columns[1]?.cards['card-3']?.sessionId, 'claude-old-default-session')
    assert.equal(updated.columns[1]?.cards['card-3']?.sessionModel, 'claude-opus-4-7')
    assert.deepEqual(updated.columns[1]?.cards['card-3']?.providerSessions, {
      codex: 'saved-codex-session',
    })
  })

  it('preserves Codex 5.4 when editing the configured default model', () => {
    const state = createState()

    const updated = ideReducer(state, {
      type: 'updateRequestModels',
      patch: { codex: 'gpt-5.4' },
    })

    assert.equal(updated.settings.requestModels.codex, 'gpt-5.4')
    assert.equal(updated.columns[0]?.model, 'gpt-5.4')

    const afterAddTab = ideReducer(updated, {
      type: 'addTab',
      columnId: 'column-1',
      paneId: 'pane-1',
    })

    const pane = afterAddTab.columns[0]?.layout as PaneNode
    const newCard = afterAddTab.columns[0]?.cards[pane.activeTabId]

    assert.equal(newCard?.provider, 'codex')
    assert.equal(newCard?.model, 'gpt-5.4')
  })

  it('reorders provider profiles without touching the active profile or sessions', () => {
    const state = createState()
    const mk = (id: string) => ({ id, name: id, baseUrl: `https://${id}.example.com`, apiKey: 'k' })
    state.settings.providerProfiles.codex = {
      activeProfileId: 'b',
      profiles: [mk('a'), mk('b'), mk('c')],
    }
    state.columns[0]!.cards['card-1'] = createCard({
      id: 'card-1',
      provider: 'codex',
      model: DEFAULT_CODEX_MODEL,
      sessionId: 'keep-me',
    })

    const next = ideReducer(state, {
      type: 'reorderProviderProfile',
      provider: 'codex',
      profileId: 'c',
      targetProfileId: 'a',
      placement: 'before',
    })

    assert.deepEqual(next.settings.providerProfiles.codex.profiles.map((p) => p.id), ['c', 'a', 'b'])
    assert.equal(next.settings.providerProfiles.codex.activeProfileId, 'b')
    assert.equal(next.columns[0]!.cards['card-1']?.sessionId, 'keep-me')

    const after = ideReducer(next, {
      type: 'reorderProviderProfile',
      provider: 'codex',
      profileId: 'c',
      targetProfileId: 'b',
      placement: 'after',
    })
    assert.deepEqual(after.settings.providerProfiles.codex.profiles.map((p) => p.id), ['a', 'b', 'c'])
  })

  it('clears provider-native sessions when the active Codex routing profile changes', () => {
    const state = createState()
    state.settings.providerProfiles.codex = {
      activeProfileId: 'codex-profile-old',
      profiles: [
        {
          id: 'codex-profile-old',
          name: 'Old Codex',
          baseUrl: 'https://old.example.com/v1',
          apiKey: 'sk-old',
        },
        {
          id: 'codex-profile-new',
          name: 'New Codex',
          baseUrl: 'https://new.example.com/v1',
          apiKey: 'sk-new',
        },
      ],
    }
    state.columns[0]!.cards['card-1'] = createCard({
      id: 'card-1',
      provider: 'codex',
      model: DEFAULT_CODEX_MODEL,
      sessionId: 'codex-session-old-profile',
      providerSessions: {
        claude: 'claude-session-safe',
      },
    })
    state.columns[1]!.cards['card-3'] = createCard({
      id: 'card-3',
      provider: 'claude',
      model: 'claude-opus-4-7',
      sessionId: 'claude-session-active',
      providerSessions: {
        codex: 'codex-session-saved-old-profile',
      },
      contextTransfer: {
        sourceProvider: 'codex',
        sourceModel: DEFAULT_CODEX_MODEL,
        sourceSessionId: 'codex-transfer-old-profile',
      },
    })
    state.sessionHistory = [
      {
        id: 'history-codex-old-profile',
        title: 'Old Codex history',
        sessionId: 'codex-history-session-old-profile',
        contextTransfer: {
          sourceProvider: 'codex',
          sourceModel: DEFAULT_CODEX_MODEL,
          sourceSessionId: 'codex-history-transfer-old-profile',
        },
        provider: 'codex',
        model: DEFAULT_CODEX_MODEL,
        workspacePath: 'D:/repo/one',
        messages: [assistantMessage],
        archivedAt: timestamp,
      },
    ]

    const next = ideReducer(state, {
      type: 'setActiveProviderProfile',
      provider: 'codex',
      profileId: 'codex-profile-new',
    })

    assert.equal(next.settings.providerProfiles.codex.activeProfileId, 'codex-profile-new')
    assert.equal(next.columns[0]!.cards['card-1']?.sessionId, undefined)
    // 旧中转站的会话按中转站寄存在带 @route: 的键里（切回时归还），不再是可直接续接的 codex 键。
    const card1Sessions = next.columns[0]!.cards['card-1']?.providerSessions ?? {}
    assert.equal(card1Sessions.claude, 'claude-session-safe')
    assert.equal(card1Sessions.codex, undefined)
    assert.equal(next.columns[1]!.cards['card-3']?.sessionId, 'claude-session-active')
    assert.equal(next.columns[1]!.cards['card-3']?.providerSessions.codex, undefined)
    assert.equal(next.columns[1]!.cards['card-3']?.contextTransfer, undefined)
    assert.equal(next.sessionHistory[0]?.sessionId, undefined)
    assert.equal(next.sessionHistory[0]?.contextTransfer, undefined)
  })

  // 2026-12-03 用户实证：Claude 中转站 A→B→A 来回切了一次，所有 Claude 卡（含几天没动的
  // 空闲卡）会话号全被清空，重启后一张都接不回原会话，只能用摘要续传重开。切回原中转站时，
  // 原会话本来完全可用。
  it('restores each card’s native session when switching back to the original routing profile', () => {
    const state = createState()
    state.settings.providerProfiles.claude = {
      activeProfileId: 'duck',
      profiles: [
        { id: 'duck', name: 'Duck', baseUrl: 'https://duck.example.com', apiKey: 'sk-duck' },
        { id: 'relay-b', name: 'Relay-B', baseUrl: 'https://relay-b.example.com', apiKey: 'sk-relay-b' },
      ],
    }
    state.columns[1]!.cards['card-3'] = createCard({
      id: 'card-3',
      provider: 'claude',
      model: 'claude-opus-4-7',
      sessionId: 'claude-idle-session-on-duck',
      sessionModel: 'claude-opus-4-7',
    })
    state.columns[1]!.cards['card-4'] = createCard({
      id: 'card-4',
      provider: 'claude',
      model: 'claude-opus-4-7',
      sessionId: 'claude-busy-session-on-duck',
      sessionModel: 'claude-opus-4-7',
    })
    state.columns[0]!.cards['card-1'] = createCard({
      id: 'card-1',
      provider: 'codex',
      model: DEFAULT_CODEX_MODEL,
      sessionId: 'codex-session',
      providerSessions: { claude: 'claude-saved-on-duck' },
    })

    const onRelayB = ideReducer(state, {
      type: 'setActiveProviderProfile',
      provider: 'claude',
      profileId: 'relay-b',
    })
    // 换到别家中转站时照旧不带着原会话续接。
    assert.equal(onRelayB.columns[1]!.cards['card-3']?.sessionId, undefined)
    assert.equal(onRelayB.columns[1]!.cards['card-4']?.sessionId, undefined)
    assert.equal(onRelayB.columns[0]!.cards['card-1']?.providerSessions.claude, undefined)

    // card-4 在 RELAY-B 上又跑了一轮，拿到了新会话。
    const ranOnRelayB = ideReducer(onRelayB, {
      type: 'updateCard',
      columnId: 'column-2',
      cardId: 'card-4',
      patch: { sessionId: 'claude-new-session-on-relay-b', sessionModel: 'claude-opus-4-7' },
    })

    const backOnDuck = ideReducer(ranOnRelayB, {
      type: 'setActiveProviderProfile',
      provider: 'claude',
      profileId: 'duck',
    })

    const idleCard = backOnDuck.columns[1]!.cards['card-3']
    assert.equal(idleCard?.sessionId, 'claude-idle-session-on-duck')
    assert.equal(idleCard?.sessionModel, 'claude-opus-4-7')
    assert.equal(idleCard?.providerSessions['claude@sync-after'], undefined)
    assert.equal(backOnDuck.columns[0]!.cards['card-1']?.providerSessions.claude, 'claude-saved-on-duck')
    assert.equal(backOnDuck.columns[0]!.cards['card-1']?.sessionId, 'codex-session')
    // 2026-12-05：在 RELAY-B 上跑过的卡，切回 duck 时仍恢复 duck 的原会话以保住前缀缓存；
    // RELAY-B 的会话也会被寄存下来，供之后再切回 RELAY-B 时复用。
    assert.equal(backOnDuck.columns[1]!.cards['card-4']?.sessionId, 'claude-busy-session-on-duck')
    assert.equal(backOnDuck.columns[1]!.cards['card-4']?.sessionModel, 'claude-opus-4-7')

    // 再切回 RELAY-B：card-4 在 duck 上没动过，RELAY-B 那条新会话照样还回来。
    const onRelayBAgain = ideReducer(backOnDuck, {
      type: 'setActiveProviderProfile',
      provider: 'claude',
      profileId: 'relay-b',
    })
    assert.equal(onRelayBAgain.columns[1]!.cards['card-4']?.sessionId, 'claude-new-session-on-relay-b')
    assert.equal(onRelayBAgain.columns[1]!.cards['card-3']?.sessionId, undefined)
  })

  it('keeps the original session and tracks the catch-up cursor after chatting on another profile and switching back', () => {
    const state = createState()
    state.settings.providerProfiles.claude = {
      activeProfileId: 'duck',
      profiles: [
        { id: 'duck', name: 'Duck', baseUrl: 'https://duck.example.com', apiKey: 'sk-duck' },
        { id: 'relay-b', name: 'Relay-B', baseUrl: 'https://relay-b.example.com', apiKey: 'sk-relay-b' },
        { id: 'relay-c', name: 'Relay-C', baseUrl: 'https://relay-c.example.com', apiKey: 'sk-relay-c' },
      ],
    }
    const msgA1 = { ...assistantMessage, id: 'msg-a1', role: 'user' as const, content: '在 A 聊的第一句', createdAt: '2026-12-05T01:00:00.000Z' }
    const msgA2 = { ...assistantMessage, id: 'msg-a2', role: 'assistant' as const, content: 'A 的回复', createdAt: '2026-12-05T01:01:00.000Z' }
    state.columns[1]!.cards['card-4'] = createCard({
      id: 'card-4',
      provider: 'claude',
      model: 'claude-opus-4-7',
      sessionId: 'sess-duck',
      sessionModel: 'claude-opus-4-7',
      messages: [msgA1, msgA2],
    })

    // A -> B
    const onB = ideReducer(state, {
      type: 'setCardProviderProfile',
      columnId: 'column-2',
      cardId: 'card-4',
      profileId: 'relay-b',
    })
    assert.equal(onB.columns[1]!.cards['card-4']?.sessionId, undefined)

    // 在 B 上发消息并产生新会话
    const msgB1 = { ...assistantMessage, id: 'msg-b1', role: 'user' as const, content: '在 B 追问', createdAt: '2026-12-05T01:02:00.000Z' }
    const msgB2 = { ...assistantMessage, id: 'msg-b2', role: 'assistant' as const, content: 'B 的回答', createdAt: '2026-12-05T01:03:00.000Z' }
    const chattedOnB = ideReducer(
      ideReducer(onB, {
        type: 'appendMessages',
        columnId: 'column-2',
        cardId: 'card-4',
        messages: [msgB1, msgB2],
      }),
      {
        type: 'updateCard',
        columnId: 'column-2',
        cardId: 'card-4',
        patch: { sessionId: 'sess-b', sessionModel: 'claude-opus-4-7' },
      },
    )

    // B -> A：恢复 A 的原生会话，并记录同步游标为离开 A 时的 msg-a2
    const backOnA = ideReducer(chattedOnB, {
      type: 'setCardProviderProfile',
      columnId: 'column-2',
      cardId: 'card-4',
      profileId: '',
    })
    const cardOnA = backOnA.columns[1]!.cards['card-4']!
    assert.equal(cardOnA.sessionId, 'sess-duck')
    assert.equal(cardOnA.sessionModel, 'claude-opus-4-7')
    assert.equal(cardOnA.providerSessions['claude@sync-after'], 'msg-a2')
    assert.equal(cardOnA.providerSessions['claude@sync-after-at'], '2026-12-05T01:01:00.000Z')

    // A（未发消息）-> B：B 纯净恢复（离开 B 时就是 msg-b2），A 寄存时必须保留旧游标 msg-a2 而不是 msg-b2
    const backOnB = ideReducer(backOnA, {
      type: 'setCardProviderProfile',
      columnId: 'column-2',
      cardId: 'card-4',
      profileId: 'relay-b',
    })
    const cardOnB = backOnB.columns[1]!.cards['card-4']!
    assert.equal(cardOnB.sessionId, 'sess-b')
    assert.equal(cardOnB.providerSessions['claude@sync-after'], undefined)

    // B -> C 聊一轮 -> A：A 仍恢复 sess-duck 且游标依然停在 msg-a2（涵盖 B 和 C 的全部增量）
    const onC = ideReducer(backOnB, {
      type: 'setCardProviderProfile',
      columnId: 'column-2',
      cardId: 'card-4',
      profileId: 'relay-c',
    })
    const msgC1 = { ...assistantMessage, id: 'msg-c1', role: 'user' as const, content: '在 C 追问', createdAt: '2026-12-05T01:04:00.000Z' }
    const chattedOnC = ideReducer(
      ideReducer(onC, {
        type: 'appendMessages',
        columnId: 'column-2',
        cardId: 'card-4',
        messages: [msgC1],
      }),
      {
        type: 'updateCard',
        columnId: 'column-2',
        cardId: 'card-4',
        patch: { sessionId: 'sess-c', sessionModel: 'claude-opus-4-7' },
      },
    )
    const backOnAAgain = ideReducer(chattedOnC, {
      type: 'setCardProviderProfile',
      columnId: 'column-2',
      cardId: 'card-4',
      profileId: '',
    })
    assert.equal(backOnAAgain.columns[1]!.cards['card-4']?.sessionId, 'sess-duck')
    assert.equal(backOnAAgain.columns[1]!.cards['card-4']?.providerSessions['claude@sync-after'], 'msg-a2')
  })

  // 2026-12-05 需求：个别会话单独切到另一个接口，其它会话继续跟随全局。
  it('pins a single card to another provider profile and swaps only that card’s session', () => {
    const state = createState()
    state.settings.providerProfiles.claude = {
      activeProfileId: 'duck',
      profiles: [
        { id: 'duck', name: 'Duck', baseUrl: 'https://duck.example.com', apiKey: 'sk-duck' },
        { id: 'relay-b', name: 'Relay-B', baseUrl: 'https://relay-b.example.com', apiKey: 'sk-relay-b' },
      ],
    }
    state.columns[1]!.cards['card-3'] = createCard({
      id: 'card-3',
      provider: 'claude',
      model: 'claude-opus-4-7',
      sessionId: 'card3-on-duck',
      sessionModel: 'claude-opus-4-7',
    })
    state.columns[1]!.cards['card-4'] = createCard({
      id: 'card-4',
      provider: 'claude',
      model: 'claude-opus-4-7',
      sessionId: 'card4-on-duck',
      sessionModel: 'claude-opus-4-7',
    })

    const pinned = ideReducer(state, {
      type: 'setCardProviderProfile',
      columnId: 'column-2',
      cardId: 'card-3',
      profileId: 'relay-b',
    })
    assert.equal(pinned.columns[1]!.cards['card-3']?.profileId, 'relay-b')
    assert.equal(pinned.columns[1]!.cards['card-3']?.sessionId, undefined)
    assert.equal(pinned.columns[1]!.cards['card-4']?.sessionId, 'card4-on-duck')
    assert.equal(pinned.settings.providerProfiles.claude.activeProfileId, 'duck')

    // 全局切到 relay-b：钉在 relay-b 的 card-3 路由没变，会话不动；card-4 照常寄存。
    const ranOnRelayB = ideReducer(pinned, {
      type: 'updateCard',
      columnId: 'column-2',
      cardId: 'card-3',
      patch: { sessionId: 'card3-on-relay-b', sessionModel: 'claude-opus-4-7' },
    })
    const globalRelayB = ideReducer(ranOnRelayB, {
      type: 'setActiveProviderProfile',
      provider: 'claude',
      profileId: 'relay-b',
    })
    assert.equal(globalRelayB.columns[1]!.cards['card-3']?.sessionId, 'card3-on-relay-b')
    assert.equal(globalRelayB.columns[1]!.cards['card-4']?.sessionId, undefined)

    // 切回跟随全局（此时全局 = relay-b）：路由没变，会话保留。
    const followGlobal = ideReducer(globalRelayB, {
      type: 'setCardProviderProfile',
      columnId: 'column-2',
      cardId: 'card-3',
      profileId: '',
    })
    assert.equal(followGlobal.columns[1]!.cards['card-3']?.profileId, undefined)
    assert.equal(followGlobal.columns[1]!.cards['card-3']?.sessionId, 'card3-on-relay-b')
  })

  // 2026-12-05 用户补充：切的接口要持久化——关掉再从历史打开，仍走原接口、接回原会话。
  it('keeps a card’s pinned profile and session through archive and restore', () => {
    const state = createState()
    state.settings.providerProfiles.claude = {
      activeProfileId: 'duck',
      profiles: [
        { id: 'duck', name: 'Duck', baseUrl: 'https://duck.example.com', apiKey: 'sk-duck' },
        { id: 'relay-b', name: 'Relay-B', baseUrl: 'https://relay-b.example.com', apiKey: 'sk-relay-b' },
      ],
    }
    const card = createCard({
      id: 'card-9',
      provider: 'claude',
      model: 'claude-opus-4-7',
      sessionId: 'card9-on-relay-b',
      sessionModel: 'claude-opus-4-7',
      messages: [assistantMessage],
    })
    card.profileId = 'relay-b'
    state.sessionHistory = archiveCardToHistory([], card, 'D:/repo/one', undefined, 'zh-CN')
    assert.equal(state.sessionHistory[0]?.profileId, 'relay-b')

    // 全局换接口不影响钉住接口的归档条目。
    const switched = ideReducer(state, { type: 'setActiveProviderProfile', provider: 'claude', profileId: 'relay-b' })
    const switchedBack = ideReducer(switched, { type: 'setActiveProviderProfile', provider: 'claude', profileId: 'duck' })
    assert.equal(switchedBack.sessionHistory[0]?.sessionId, 'card9-on-relay-b')

    const next = ideReducer(switchedBack, {
      type: 'restoreSession',
      columnId: 'column-1',
      entryId: switchedBack.sessionHistory[0]!.id,
    })
    const restoredPane = next.columns[0]!.layout as PaneNode
    const restored = next.columns[0]!.cards[restoredPane.activeTabId]
    assert.equal(restored?.profileId, 'relay-b')
    assert.equal(restored?.sessionId, 'card9-on-relay-b')
  })

  it('keeps a card’s pinned profile when reopened via importExternalSession (UI history restore)', () => {
    const state = createState()
    const card = createCard({
      id: 'card-9b',
      provider: 'claude',
      model: 'claude-opus-5-5',
      sessionId: 'card9b-on-relay-b',
      sessionModel: 'claude-opus-5-5',
      messages: [assistantMessage],
    })
    card.profileId = 'relay-b'
    const [archivedEntry] = archiveCardToHistory([], card, 'D:/repo/one', undefined, 'zh-CN')
    assert.equal(archivedEntry?.profileId, 'relay-b')

    const next = ideReducer(state, {
      type: 'importExternalSession',
      columnId: 'column-1',
      entry: archivedEntry!,
    })
    const restoredPane = next.columns[0]!.layout as PaneNode
    const restored = next.columns[0]!.cards[restoredPane.activeTabId]
    assert.equal(restored?.profileId, 'relay-b')
    assert.equal(restored?.model, 'claude-opus-5-5')
    assert.equal(restored?.sessionId, 'card9b-on-relay-b')
  })

  it('keeps a card’s pinned profile when forking a conversation', () => {
    const state = createState()
    const sourceCard = state.columns[0]!.cards['card-1']!
    sourceCard.provider = 'claude'
    sourceCard.model = 'claude-opus-5-5'
    sourceCard.sessionId = 'sess-source'
    sourceCard.sessionModel = 'claude-opus-5-5'
    sourceCard.profileId = 'relay-b'
    sourceCard.messages = [
      { id: 'u1', role: 'user', content: 'first prompt', createdAt: '2026-12-05T00:00:00.000Z' },
      assistantMessage,
    ]

    const next = ideReducer(state, {
      type: 'forkConversation',
      columnId: 'column-1',
      cardId: 'card-1',
      messageId: 'u1',
      forkedSessionId: 'sess-forked',
    })
    const pane = next.columns[0]!.layout as PaneNode
    const forked = next.columns[0]!.cards[pane.activeTabId]
    assert.notEqual(forked?.id, 'card-1')
    assert.equal(forked?.profileId, 'relay-b')
    assert.equal(forked?.model, 'claude-opus-5-5')
    assert.equal(forked?.sessionId, 'sess-forked')
  })

  it('returns the original session when a card is pinned back to its original profile', () => {
    const state = createState()
    state.settings.providerProfiles.claude = {
      activeProfileId: 'duck',
      profiles: [
        { id: 'duck', name: 'Duck', baseUrl: 'https://duck.example.com', apiKey: 'sk-duck' },
        { id: 'relay-b', name: 'Relay-B', baseUrl: 'https://relay-b.example.com', apiKey: 'sk-relay-b' },
      ],
    }
    state.columns[1]!.cards['card-3'] = createCard({
      id: 'card-3',
      provider: 'claude',
      model: 'claude-opus-4-7',
      sessionId: 'card3-on-duck',
      sessionModel: 'claude-opus-4-7',
    })
    const away = ideReducer(state, {
      type: 'setCardProviderProfile',
      columnId: 'column-2',
      cardId: 'card-3',
      profileId: 'relay-b',
    })
    const back = ideReducer(away, {
      type: 'setCardProviderProfile',
      columnId: 'column-2',
      cardId: 'card-3',
      profileId: '',
    })
    assert.equal(back.columns[1]!.cards['card-3']?.sessionId, 'card3-on-duck')
    assert.equal(back.columns[1]!.cards['card-3']?.sessionModel, 'claude-opus-4-7')
  })

  it('never writes the routing api key into card session stash keys', () => {
    const state = createState()
    state.settings.providerProfiles.claude = {
      activeProfileId: 'duck',
      profiles: [
        { id: 'duck', name: 'Duck', baseUrl: 'https://duck.example.com', apiKey: 'sk-secret-duck-key' },
        { id: 'relay-b', name: 'Relay-B', baseUrl: 'https://relay-b.example.com', apiKey: 'sk-secret-relayb' },
      ],
    }
    state.columns[1]!.cards['card-3'] = createCard({
      id: 'card-3',
      provider: 'claude',
      model: 'claude-opus-4-7',
      sessionId: 'claude-session',
      sessionModel: 'claude-opus-4-7',
    })

    const next = ideReducer(state, {
      type: 'setActiveProviderProfile',
      provider: 'claude',
      profileId: 'relay-b',
    })

    const serialized = JSON.stringify(next.columns)
    assert.equal(serialized.includes('sk-secret'), false)
    assert.equal(serialized.includes('duck.example.com'), false)
  })

  it('changes only the selected card and leaves other open chats on their model', () => {
    const state = createState()
    state.settings.requestModels.claude = 'claude-opus-4-7'
    const claudeColumn = state.columns[1]!
    claudeColumn.cards['card-4'] = createCard({
      id: 'card-4',
      title: '',
      provider: 'claude',
      model: 'claude-opus-4-7',
      messages: [],
    })
    claudeColumn.cards['card-5'] = createCard({
      id: 'card-5',
      title: 'Pinned Opus Chat',
      provider: 'claude',
      model: 'claude-opus-4-7',
    })
    claudeColumn.layout = createPane('pane-2', ['card-3', 'card-4', 'card-5'], 'card-3')

    const next = ideReducer(state, {
      type: 'selectCardModel',
      columnId: 'column-2',
      cardId: 'card-3',
      provider: 'claude',
      model: 'claude-sonnet-4-6',
    })

    assert.equal(next.settings.requestModels.claude, 'claude-opus-4-7')
    assert.equal(next.columns[1]?.cards['card-3']?.model, 'claude-sonnet-4-6')
    assert.equal(next.columns[1]?.cards['card-4']?.model, 'claude-opus-4-7')
    assert.equal(next.columns[1]?.cards['card-5']?.model, 'claude-opus-4-7')
  })

  // 2026-09-02 用户实证：「每次打新包之后，设置里的 Claude 默认模型都被重置为
  // opus5」。排查后没有任何启动 / 打包 / 自动更新 / 规范化路径会写
  // settings.requestModels —— 真凶是卡上换模型（下拉、/model、手机远程）顺手把
  // 「设置→模型」的全局默认改成那张卡刚选的模型，而发版会话恰好总跑在 Opus 5 上，
  // 于是每次新包启动后进设置一看都是 opus5。用户认知里那个框只由设置面板改。
  // 卡上的选择只喂新 tab 的继承链（lastModel + 当前列种子），不再回写全局默认；
  // 其它列的种子也不再被"顺手对齐"。
  it('keeps the settings-panel default untouched when a card switches to another model', () => {
    const state = createState()
    state.settings.requestModels.claude = 'claude-fable-5-1'
    state.settings.lastModel = { provider: 'claude', model: 'claude-fable-5-1' }
    state.columns[1]!.model = 'claude-fable-5-1'
    state.columns.push(
      createColumn({
        id: 'column-3',
        title: 'Workspace 3',
        provider: 'claude',
        workspacePath: 'D:/repo/three',
        model: 'claude-fable-5-1',
        layout: createPane('pane-3', ['card-6'], 'card-6'),
        cards: {
          'card-6': createCard({
            id: 'card-6',
            title: 'Other Claude column',
            provider: 'claude',
            model: 'claude-fable-5-1',
            messages: [],
          }),
        },
      }),
    )

    const selected = ideReducer(state, {
      type: 'selectCardModel',
      columnId: 'column-2',
      cardId: 'card-3',
      provider: 'claude',
      model: 'claude-opus-5',
    })

    // 这张卡真的换过去了，新 tab 的继承链也跟着记住。
    assert.equal(selected.columns[1]?.cards['card-3']?.model, 'claude-opus-5')
    assert.deepEqual(selected.settings.lastModel, { provider: 'claude', model: 'claude-opus-5' })
    assert.equal(selected.columns[1]?.model, 'claude-opus-5')
    // 但「设置→模型」里的默认值纹丝不动，别的 Claude 列的种子也不动。
    assert.equal(selected.settings.requestModels.claude, 'claude-fable-5-1')
    assert.equal(selected.columns[2]?.model, 'claude-fable-5-1')
  })

  it('still lets the settings panel change the default and refresh columns that follow it', () => {
    const state = createState()
    state.settings.requestModels.claude = 'claude-fable-5-1'
    state.columns[1]!.model = 'claude-fable-5-1'

    const next = ideReducer(state, {
      type: 'updateRequestModels',
      patch: { claude: 'claude-opus-5' },
    })

    assert.equal(next.settings.requestModels.claude, 'claude-opus-5')
    assert.equal(next.columns[1]?.model, 'claude-opus-5')
    assert.equal(next.columns[1]?.cards['card-3']?.model, 'claude-opus-4-7')
  })

  it('does not replace future chat defaults when switching the current card to a tool model', () => {
    const selected = ideReducer(createState(), {
      type: 'selectCardModel',
      columnId: 'column-1',
      cardId: 'card-1',
      provider: 'codex',
      model: WEATHER_TOOL_MODEL,
    })

    assert.equal(selected.settings.requestModels.codex, DEFAULT_CODEX_MODEL)
    assert.equal(selected.columns[0]?.model, DEFAULT_CODEX_MODEL)

    const next = ideReducer(selected, {
      type: 'addTab',
      columnId: 'column-1',
      paneId: 'pane-1',
    })

    const pane = next.columns[0]?.layout as PaneNode
    const newCard = next.columns[0]?.cards[pane.activeTabId]

    assert.equal(newCard?.provider, 'codex')
    assert.equal(newCard?.model, DEFAULT_CODEX_MODEL)
  })

  it('drops stale provider sessions when switching an image-bearing chat to another provider', () => {
    const state = createState()
    state.columns[0]!.cards['card-1'] = createCard({
      id: 'card-1',
      title: 'Image review',
      provider: 'codex',
      model: DEFAULT_CODEX_MODEL,
      sessionId: 'codex-session-active',
      providerSessions: {
        claude: 'claude-session-stale',
      },
      status: 'idle',
      streamId: undefined,
      messages: [
        {
          id: 'msg-user-image',
          role: 'user',
          content: 'Please compare this screenshot before we switch providers.',
          createdAt: timestamp,
          meta: attachImagesToMessageMeta([
            {
              id: 'image-1',
              fileName: 'board.png',
              mimeType: 'image/png',
              sizeBytes: 2048,
            },
          ]),
        },
      ],
    })

    const next = ideReducer(state, {
      type: 'selectCardModel',
      columnId: 'column-1',
      cardId: 'card-1',
      provider: 'claude',
      model: 'claude-sonnet-4-6',
    })

    const updated = next.columns[0]!.cards['card-1']
    assert.equal(updated?.provider, 'claude')
    assert.equal(updated?.model, 'claude-sonnet-4-6')
    assert.equal(
      updated?.sessionId,
      undefined,
      'switching providers with historical images must force a fresh seeded session',
    )
    assert.deepEqual(
      updated?.providerSessions,
      {},
      'stale provider-specific sessions must not survive after an image-bearing provider switch',
    )
  })

  // 2026-10-12 之前这两条断言 Claude 卡内换模型必须丢会话：下一条以 seeded 摘要冷启动，
  // 历史截图被 collectSeededChatAttachments 重新附上，模型只能再 Read 一遍。真 CLI 探针
  // （haiku 读图 → `-r <同会话> --model sonnet`）0 次工具调用就答出图里细节，与 CLI 的 /model 一致。
  it('keeps the native Claude session when switching models inside an image-bearing chat', () => {
    const state = createState()
    state.columns[1]!.cards['card-3'] = createCard({
      id: 'card-3',
      title: 'Claude image review',
      provider: 'claude',
      model: 'claude-opus-4-7',
      sessionId: 'claude-session-active',
      sessionModel: 'claude-opus-4-7',
      providerSessions: {
        codex: 'codex-session-stale',
      },
      status: 'idle',
      streamId: undefined,
      messages: [
        {
          id: 'msg-user-image',
          role: 'user',
          content: 'Inspect this screenshot and keep it available after the model switch.',
          createdAt: timestamp,
          meta: attachImagesToMessageMeta([
            {
              id: 'image-2',
              fileName: 'screenshot.png',
              mimeType: 'image/png',
              sizeBytes: 4096,
            },
          ]),
        },
      ],
    })

    const next = ideReducer(state, {
      type: 'selectCardModel',
      columnId: 'column-2',
      cardId: 'card-3',
      provider: 'claude',
      model: 'claude-sonnet-4-6',
    })

    const updated = next.columns[1]!.cards['card-3']
    assert.equal(updated?.provider, 'claude')
    assert.equal(updated?.model, 'claude-sonnet-4-6')
    assert.equal(
      updated?.sessionId,
      'claude-session-active',
      'the native session already holds the screenshot; a fresh seeded session would re-attach and re-read it',
    )
    assert.equal(
      updated?.sessionModel,
      'claude-sonnet-4-6',
      'the next send must resume this session with --model set to the new model',
    )
    assert.equal(updated?.contextTransfer, undefined, 'resuming the live session needs no transcript replay')
    assert.deepEqual(updated?.providerSessions, { codex: 'codex-session-stale' })
  })

  it('keeps the native Claude session when switching models inside a text-only chat', () => {
    const state = createState()
    state.columns[1]!.cards['card-3'] = createCard({
      id: 'card-3',
      title: 'Claude architecture review',
      provider: 'claude',
      model: 'claude-opus-4-7',
      sessionId: 'claude-session-active',
      sessionModel: 'claude-opus-4-7',
      providerSessions: {
        codex: 'codex-session-stale',
      },
      status: 'idle',
      streamId: undefined,
      messages: [
        {
          id: 'msg-user-text',
          role: 'user',
          content: 'Keep reviewing this reducer, but switch me to Sonnet first.',
          createdAt: timestamp,
        },
      ],
    })

    const next = ideReducer(state, {
      type: 'selectCardModel',
      columnId: 'column-2',
      cardId: 'card-3',
      provider: 'claude',
      model: 'claude-sonnet-4-6',
    })

    const updated = next.columns[1]!.cards['card-3']
    assert.equal(updated?.model, 'claude-sonnet-4-6')
    assert.equal(updated?.sessionId, 'claude-session-active')
    assert.equal(updated?.sessionModel, 'claude-sonnet-4-6')
    assert.equal(updated?.contextTransfer, undefined)
    assert.deepEqual(updated?.providerSessions, { codex: 'codex-session-stale' })
  })

  it('resumes the live Claude session instead of an older same-provider transfer anchor', () => {
    const state = createState()
    state.columns[1]!.cards['card-3'] = createCard({
      id: 'card-3',
      title: 'Seeded once, now native',
      provider: 'claude',
      model: 'claude-opus-4-7',
      sessionId: 'claude-opus-live',
      sessionModel: 'claude-opus-4-7',
      contextTransfer: {
        sourceProvider: 'claude',
        sourceModel: 'claude-sonnet-4-6',
        sourceSessionId: 'claude-sonnet-older',
      },
      status: 'idle',
      streamId: undefined,
      messages: [
        {
          id: 'msg-user-text',
          role: 'user',
          content: 'Turns after the transfer only exist in the live Opus session.',
          createdAt: timestamp,
        },
      ],
    })

    const next = ideReducer(state, {
      type: 'selectCardModel',
      columnId: 'column-2',
      cardId: 'card-3',
      provider: 'claude',
      model: 'claude-sonnet-4-6',
    })

    const updated = next.columns[1]!.cards['card-3']
    assert.equal(
      updated?.sessionId,
      'claude-opus-live',
      'the older anchor misses every turn after the transfer; the live session is the superset',
    )
    assert.equal(updated?.sessionModel, 'claude-sonnet-4-6')
    assert.equal(updated?.contextTransfer, undefined)
  })

  it('keeps a cross-provider return anchor while switching Claude models on the live session', () => {
    const state = createState()
    const solAnchor = {
      sourceProvider: 'codex' as const,
      sourceModel: 'gpt-5.6-sol',
      sourceSessionId: 'sol-session-active',
    }
    state.columns[1]!.cards['card-3'] = createCard({
      id: 'card-3',
      title: 'Back from Sol',
      provider: 'claude',
      model: 'claude-opus-4-7',
      sessionId: 'claude-opus-live',
      sessionModel: 'claude-opus-4-7',
      contextTransfer: solAnchor,
      status: 'idle',
      streamId: undefined,
      messages: [
        {
          id: 'msg-user-text',
          role: 'user',
          content: 'Switch Claude models but keep the way back to Sol.',
          createdAt: timestamp,
        },
      ],
    })

    const next = ideReducer(state, {
      type: 'selectCardModel',
      columnId: 'column-2',
      cardId: 'card-3',
      provider: 'claude',
      model: 'claude-sonnet-4-6',
    })

    const updated = next.columns[1]!.cards['card-3']
    assert.equal(updated?.sessionId, 'claude-opus-live')
    assert.equal(updated?.sessionModel, 'claude-sonnet-4-6')
    assert.deepEqual(updated?.contextTransfer, solAnchor)
  })

  it('still drops an untagged legacy Claude session when switching models (pitfall #47)', () => {
    const state = createState()
    state.columns[1]!.cards['card-3'] = createCard({
      id: 'card-3',
      title: 'Legacy session',
      provider: 'claude',
      model: 'claude-opus-4-7',
      sessionId: 'claude-session-unknown-model',
      sessionModel: undefined,
      status: 'idle',
      streamId: undefined,
      messages: [
        {
          id: 'msg-user-text',
          role: 'user',
          content: 'Old session without a model tag.',
          createdAt: timestamp,
        },
      ],
    })

    const next = ideReducer(state, {
      type: 'selectCardModel',
      columnId: 'column-2',
      cardId: 'card-3',
      provider: 'claude',
      model: 'claude-sonnet-4-6',
    })

    assert.equal(next.columns[1]!.cards['card-3']?.sessionId, undefined)
  })

  it('keeps the native Codex thread when switching Codex models inside an image-bearing chat', () => {
    const state = createState()
    state.columns[1]!.cards['card-3'] = createCard({
      id: 'card-3',
      title: 'Codex chat',
      provider: 'codex',
      model: 'gpt-5.5',
      sessionId: 'codex-session-active',
      sessionModel: 'gpt-5.5',
      status: 'idle',
      streamId: undefined,
      messages: [
        {
          id: 'msg-user-image',
          role: 'user',
          content: 'Here is the screenshot.',
          createdAt: timestamp,
          meta: attachImagesToMessageMeta([
            {
              id: 'image-3',
              fileName: 'screen.png',
              mimeType: 'image/png',
              sizeBytes: 4096,
            },
          ]),
        },
      ],
    })

    const next = ideReducer(state, {
      type: 'selectCardModel',
      columnId: 'column-2',
      cardId: 'card-3',
      provider: 'codex',
      model: 'gpt-5.6-sol',
    })

    const card = next.columns[1]!.cards['card-3']
    assert.equal(card?.sessionId, 'codex-session-active')
    assert.equal(card?.sessionModel, 'gpt-5.6-sol')
    assert.equal(card?.contextTransfer, undefined)
  })

  it('anchors a Fable session while switching to Sol and restores it when switching back', () => {
    const state = createState()
    state.columns[1]!.cards['card-3'] = createCard({
      id: 'card-3',
      title: 'Long-running Fable design chat',
      provider: 'claude',
      model: 'claude-fable-5',
      sessionId: 'fable-session-active',
      sessionModel: 'claude-fable-5',
      status: 'idle',
      streamId: undefined,
      messages: [
        {
          id: 'msg-user-context',
          role: 'user',
          content: 'Keep every earlier design decision when changing models.',
          createdAt: timestamp,
        },
      ],
    })

    const switchedToSol = ideReducer(state, {
      type: 'selectCardModel',
      columnId: 'column-2',
      cardId: 'card-3',
      provider: 'codex',
      model: 'gpt-5.6-sol',
    })
    const solCard = switchedToSol.columns[1]!.cards['card-3']

    assert.equal(solCard?.sessionId, undefined)
    assert.deepEqual(solCard?.contextTransfer, {
      sourceProvider: 'claude',
      sourceModel: 'claude-fable-5',
      sourceSessionId: 'fable-session-active',
    })

    const switchedBack = ideReducer(switchedToSol, {
      type: 'selectCardModel',
      columnId: 'column-2',
      cardId: 'card-3',
      provider: 'claude',
      model: 'claude-fable-5',
    })
    const restoredFableCard = switchedBack.columns[1]!.cards['card-3']

    assert.equal(restoredFableCard?.sessionId, 'fable-session-active')
    assert.equal(restoredFableCard?.sessionModel, 'claude-fable-5')
    assert.equal(restoredFableCard?.contextTransfer, undefined)

    const solSessionEstablished = ideReducer(switchedToSol, {
      type: 'updateCard',
      columnId: 'column-2',
      cardId: 'card-3',
      patch: {
        sessionId: 'sol-session-active',
        sessionModel: 'gpt-5.6-sol',
      },
    })
    const switchedBackAfterSolTurn = ideReducer(solSessionEstablished, {
      type: 'selectCardModel',
      columnId: 'column-2',
      cardId: 'card-3',
      provider: 'claude',
      model: 'claude-fable-5',
    })
    const fableWithSolReturnAnchor = switchedBackAfterSolTurn.columns[1]!.cards['card-3']

    assert.equal(fableWithSolReturnAnchor?.sessionId, 'fable-session-active')
    assert.deepEqual(fableWithSolReturnAnchor?.contextTransfer, {
      sourceProvider: 'codex',
      sourceModel: 'gpt-5.6-sol',
      sourceSessionId: 'sol-session-active',
    })
  })

  it('multi-hop returns restore each provider pin but never resume a session on a different route', () => {
    let state = createState()
    const target = {columnId: 'column-1', cardId: 'card-1'}
    const models = {codex: DEFAULT_CODEX_MODEL, claude: 'claude-fable-5-2', gemini: DEFAULT_GEMINI_MODEL}
    for (const provider of ['codex', 'claude'] as const) {
      state.settings.providerProfiles[provider] = {
        activeProfileId: provider + '-global',
        profiles: ['global', 'pinned'].map(name => ({
          id: provider + '-' + name, name, baseUrl: 'https://example.com/' + name, apiKey: 'fixture',
        })),
      }
    }
    const card = () => state.columns[0]!.cards[target.cardId]!
    const select = (provider: keyof typeof models) => {
      state = ideReducer(state, {type: 'selectCardModel', ...target, provider, model: models[provider]})
    }
    for (const provider of ['codex', 'claude', 'gemini'] as const) {
      select(provider)
      if (provider !== 'gemini') state = ideReducer(state, {
        type: 'setCardProviderProfile', ...target, profileId: provider + '-pinned',
      })
      state = ideReducer(state, { type: 'updateCard', ...target, patch: {
        sessionId: provider + '-thread', sessionModel: card().model,
      }})
      state = ideReducer(state, { type: 'appendMessages', ...target, messages: [
        {id: provider, role: 'user', content: provider, createdAt: timestamp},
      ] })
    }
    const parked = structuredClone(state)
    select('codex')
    assert.equal(card().profileId, 'codex-pinned')
    assert.equal(card().sessionId, 'codex-thread')
    select('claude')
    assert.equal(card().profileId, 'claude-pinned')
    assert.equal(card().sessionId, 'claude-thread')
    state = parked
    state.settings.providerProfiles.codex.profiles[1]!.baseUrl = 'https://changed.example.com'
    select('codex')
    assert.equal(card().sessionId, undefined)
    assert.ok(!JSON.stringify(card().providerSessions).includes('fixture'))
  })

  it('multi-hop model switches keep unseen turns once even through unsent intermediate selections', () => {
    let state = createState()
    const columnId = 'column-1'
    const cardId = 'card-1'
    const models = {claude: 'claude-fable-5-2', codex: DEFAULT_CODEX_MODEL, gemini: DEFAULT_GEMINI_MODEL}
    const card = () => state.columns[0]!.cards[cardId]!
    const step = (provider: keyof typeof models, model = models[provider]) => {
      state = ideReducer(state, {type:'selectCardModel', columnId, cardId, provider, model})
    }
    const turn = (id: string) => {
      const current = card()
      state = ideReducer(state, {type:'updateCard', columnId, cardId, patch: {
        sessionId: current.provider + '-thread', sessionModel: current.model,
        providerSessions: withoutRouteSessionSyncCursor(current.providerSessions,current.provider),
      }})
      state = ideReducer(state, {type:'appendMessages', columnId, cardId, messages:[
        {id, role:'assistant', content:id, createdAt:timestamp, meta:{provider:current.provider}},
      ]})
    }
    const request = () => resolveChatRequestPayloadForCard({
      card: card(), language:'en', resumeSessionId:card().sessionId, prompt:'next', attachments:[],
    })
    state.columns[0]!.cards[cardId] = createCard({
      id:cardId, provider:'claude', model:models.claude, messages:[
        {id:'root', role:'user', content:'START-ONLY', createdAt:timestamp},
      ],
    })
    turn('SEEN-BY-CLAUDE')
    step('codex')
    turn('CODEX-DELTA')
    step('claude')
    assert.equal(card().sessionId, 'claude-thread')
    assert.ok(request().prompt.includes('CODEX-DELTA'))
    assert.ok(!request().prompt.includes('START-ONLY'))
    step('gemini')
    turn('GEMINI-DELTA')
    step('codex')
    assert.equal(card().sessionId, 'codex-thread')
    assert.equal(request().usedRouteCatchUp,true)
    assert.deepEqual(request().modelTransfer?.messages.map(m => m.id),['GEMINI-DELTA'])
    step('claude')
    assert.equal(card().sessionId, 'claude-thread')
    assert.deepEqual(request().modelTransfer?.messages.map(m => m.id),['CODEX-DELTA','GEMINI-DELTA'])
    turn('CLAUDE-RETURNED')
    assert.equal(request().prompt,'next')
    assert.equal(request().modelTransfer,undefined)
    step('gemini')
    assert.equal(card().sessionId,'gemini-thread')
    assert.deepEqual(request().modelTransfer?.messages.map(m => m.id),['CLAUDE-RETURNED'])
    turn('GEMINI-RETURNED')
    step('gemini','gemini-4-carbon')
    assert.equal(card().sessionId, 'gemini-thread')
    assert.equal(request().prompt,'next')
  })

  it('legacy return anchors use a matching recorded native boundary rather than skipping later work', () => {
    const state = createState()
    state.columns[0]!.cards['card-1'] = createCard({
      provider:'codex', model:DEFAULT_CODEX_MODEL, sessionId:'B', sessionModel:DEFAULT_CODEX_MODEL,
      contextTransfer:{sourceProvider:'claude',sourceModel:'claude-sonnet-5-5',sourceSessionId:'A'},
      messages:[
        {id:'a',role:'assistant',content:'old text',createdAt:timestamp,meta:{provider:'claude'}},
        {id:'end',role:'system',content:'',createdAt:timestamp,meta:{kind:'run-duration',contextUsageSessionId:'A',contextUsageProvider:'claude'}},
        {id:'b',role:'user',content:'intervening question',createdAt:timestamp},
        {id:'new',role:'assistant',content:'new text',createdAt:timestamp,meta:{provider:'codex'}},
      ],
    })
    const next = ideReducer(state, {type:'selectCardModel',columnId:'column-1',cardId:'card-1',
      provider:'claude',model:'claude-sonnet-5-5'})
    const restored = next.columns[0]!.cards['card-1']!
    assert.equal(restored.sessionId,'A')
    assert.equal(restored.providerSessions['claude@sync-after'],'end')
    const [entry] = archiveCardToHistory([],restored,'D:/repo/one')
    assert.deepEqual(entry!.providerSessions,restored.providerSessions)
    const opened = ideReducer({...next,sessionHistory:[entry!]},{type:'restoreSession',columnId:'column-1',entryId:entry!.id})
    const panel = opened.columns[0]!.layout as PaneNode
    assert.deepEqual(opened.columns[0]!.cards[panel.activeTabId]!.providerSessions,restored.providerSessions)
  })

  it('even unsent switches back to a sessionless source keep the full model-transfer path', () => {
    const state = createState()
    state.columns[0]!.cards['card-1'] = createCard({
      provider:'gemini',model:DEFAULT_GEMINI_MODEL,sessionId:undefined,sessionModel:undefined,
      messages:[{id:'task',role:'user',content:'original',createdAt:timestamp}],
      contextTransfer:{sourceProvider:'codex',sourceModel:DEFAULT_CODEX_MODEL},
    })
    const next = ideReducer(state, {type:'selectCardModel',columnId:'column-1',cardId:'card-1',
      provider:'codex',model:DEFAULT_CODEX_MODEL})
    const card = next.columns[0]!.cards['card-1']!
    const request = resolveChatRequestPayloadForCard({card,resumeSessionId:undefined,language:'en',prompt:'',attachments:[]})
    assert.ok(request.modelTransfer)
  })

  it('does not make an unknown-model legacy session resumable through a transfer anchor', () => {
    const state = createState()
    state.columns[1]!.cards['card-3'] = createCard({
      id: 'card-3',
      title: 'Legacy Fable chat',
      provider: 'claude',
      model: 'claude-fable-5',
      sessionId: 'legacy-session-without-model-tag',
      sessionModel: undefined,
      messages: [
        {
          id: 'legacy-user-context',
          role: 'user',
          content: 'Preserve this visible context safely.',
          createdAt: timestamp,
        },
      ],
    })

    const switchedToSol = ideReducer(state, {
      type: 'selectCardModel',
      columnId: 'column-2',
      cardId: 'card-3',
      provider: 'codex',
      model: 'gpt-5.6-sol',
    })
    const solCard = switchedToSol.columns[1]!.cards['card-3']

    assert.deepEqual(solCard?.contextTransfer, {
      sourceProvider: 'claude',
      sourceModel: 'claude-fable-5',
    })

    const switchedBack = ideReducer(switchedToSol, {
      type: 'selectCardModel',
      columnId: 'column-2',
      cardId: 'card-3',
      provider: 'claude',
      model: 'claude-fable-5',
    })

    assert.equal(switchedBack.columns[1]!.cards['card-3']?.sessionId, undefined)
  })

  it('keeps the session when an image-bearing chat switches from an explicit model to the same configured default', () => {
    const state = createState()
    state.settings.requestModels.claude = 'claude-sonnet-4-6'
    state.columns[1]!.cards['card-3'] = createCard({
      id: 'card-3',
      title: 'Pinned sonnet chat',
      provider: 'claude',
      model: 'claude-sonnet-4-6',
      sessionId: 'claude-session-active',
      providerSessions: {
        codex: 'codex-session-stale',
      },
      status: 'idle',
      streamId: undefined,
      messages: [
        {
          id: 'msg-user-image',
          role: 'user',
          content: 'Keep this screenshot context while unpinning back to the default model.',
          createdAt: timestamp,
          meta: attachImagesToMessageMeta([
            {
              id: 'image-3',
              fileName: 'default-model.png',
              mimeType: 'image/png',
              sizeBytes: 1024,
            },
          ]),
        },
      ],
    })

    const next = ideReducer(state, {
      type: 'selectCardModel',
      columnId: 'column-2',
      cardId: 'card-3',
      provider: 'claude',
      model: '',
    })

    const updated = next.columns[1]!.cards['card-3']
    assert.equal(updated?.provider, 'claude')
    assert.equal(updated?.model, '')
    assert.equal(
      updated?.sessionId,
      'claude-session-active',
      'switching to the same effective configured default should not force a fresh session',
    )
    assert.deepEqual(
      updated?.providerSessions,
      { codex: 'codex-session-stale' },
      'equivalent model selections should preserve saved provider sessions',
    )
  })

  it('adds a preconfigured tool tab with the requested title and model', () => {
    const next = ideReducer(createState(), {
      type: 'addTab',
      columnId: 'column-1',
      paneId: 'pane-1',
      title: 'Weather',
      model: WEATHER_TOOL_MODEL,
    })

    const pane = next.columns[0].layout as PaneNode
    const toolCard = next.columns[0].cards[pane.activeTabId]

    assert.ok(toolCard)
    assert.equal(toolCard?.title, 'Weather')
    assert.equal(toolCard?.model, WEATHER_TOOL_MODEL)
    assert.equal(toolCard?.provider, 'codex')
  })


  it('adds a brainstorm tool tab with default target count and empty failure history', () => {
    const next = ideReducer(createState(), {
      type: 'addTab',
      columnId: 'column-1',
      paneId: 'pane-1',
      title: 'Brainstorm',
      model: BRAINSTORM_TOOL_MODEL,
    })

    const pane = next.columns[0].layout as PaneNode
    const toolCard = next.columns[0].cards[pane.activeTabId]

    assert.ok(toolCard)
    assert.equal(toolCard?.title, 'Brainstorm')
    assert.equal(toolCard?.model, BRAINSTORM_TOOL_MODEL)
    assert.equal(toolCard?.provider, 'codex')
    assert.deepEqual(toolCard?.brainstorm, {
      prompt: '',
      provider: 'codex',
      model: DEFAULT_CODEX_MODEL,
      answerCount: 6,
      answers: [],
      failedAnswers: [],
    })
  })

  it('splits a pane and moves the requested tab into the new sibling pane', () => {
    const next = ideReducer(createState(), {
      type: 'splitPane',
      columnId: 'column-1',
      paneId: 'pane-1',
      direction: 'horizontal',
      tabId: 'card-2',
    })

    const root = next.columns[0].layout as SplitNode
    assert.equal(root.type, 'split')
    assert.equal(root.direction, 'horizontal')
    assert.deepEqual(root.ratios, [0.5, 0.5])

    const firstPane = root.children[0] as PaneNode
    const secondPane = root.children[1] as PaneNode
    assert.deepEqual(firstPane.tabs, ['card-1'])
    assert.equal(firstPane.activeTabId, 'card-1')
    assert.deepEqual(secondPane.tabs, ['card-2'])
    assert.equal(secondPane.activeTabId, 'card-2')
  })

  it('cross-pane drag-to-split creates an empty new pane without stealing a tab', () => {
    // Simulates the cross-pane drag-to-split flow from PaneView:
    // 1. splitPane with no tabId → should create an empty new pane
    // 2. moveTab moves the dragged tab into the new pane
    const newPaneId = 'new-pane'
    let next = ideReducer(createState(), {
      type: 'splitPane',
      columnId: 'column-1',
      paneId: 'pane-1',
      direction: 'horizontal',
      tabId: undefined,
      newPaneId,
    })

    // The new pane must exist (not collapsed) and the original pane must keep all its tabs
    const root = next.columns[0].layout as SplitNode
    assert.equal(root.type, 'split', 'layout should be a split after splitPane with no tabId')

    const originalPane = root.children.find(
      (child) => child.type === 'pane' && child.id === 'pane-1',
    ) as PaneNode | undefined
    const newPane = root.children.find(
      (child) => child.type === 'pane' && child.id === newPaneId,
    ) as PaneNode | undefined

    assert.ok(originalPane, 'original pane must still exist')
    assert.ok(newPane, 'new empty pane must exist (not collapsed)')
    assert.deepEqual(originalPane.tabs, ['card-1', 'card-2'], 'original pane must keep all tabs')
    assert.deepEqual(newPane.tabs, [], 'new pane should start empty')

    // Step 2: move the dragged tab into the new pane
    next = ideReducer(next, {
      type: 'moveTab',
      sourceColumnId: 'column-2',
      sourcePaneId: 'pane-2',
      tabId: 'card-3',
      targetColumnId: 'column-1',
      targetPaneId: newPaneId,
    })

    const rootAfter = next.columns[0].layout as SplitNode
    const pane1After = rootAfter.children.find(
      (child) => child.type === 'pane' && child.id === 'pane-1',
    ) as PaneNode | undefined
    const newPaneAfter = rootAfter.children.find(
      (child) => child.type === 'pane' && child.id === newPaneId,
    ) as PaneNode | undefined

    assert.ok(pane1After)
    assert.ok(newPaneAfter)
    assert.deepEqual(pane1After.tabs, ['card-1', 'card-2'], 'original pane still has both tabs')
    assert.deepEqual(newPaneAfter.tabs, ['card-3'], 'new pane has only the moved tab')
  })

  it('atomically splits the target pane and moves a same-column tab into the new sibling pane', () => {
    const state = createState()
    state.columns[0] = createColumn({
      id: 'column-1',
      provider: 'codex',
      workspacePath: 'D:/repo/one',
      model: DEFAULT_CODEX_MODEL,
      layout: createSplit(
        'split-root',
        'horizontal',
        [
          createPane('pane-left', ['card-1'], 'card-1'),
          createPane('pane-right', ['card-2'], 'card-2'),
        ],
        [0.5, 0.5],
      ),
      cards: {
        'card-1': createCard({ id: 'card-1', provider: 'codex', model: DEFAULT_CODEX_MODEL, messages: [] }),
        'card-2': createCard({ id: 'card-2', title: 'Chat 2', provider: 'codex', model: DEFAULT_CODEX_MODEL, messages: [] }),
      },
    })

    const next = ideReducer(state, {
      type: 'splitMoveTab',
      columnId: 'column-1',
      sourcePaneId: 'pane-left',
      targetPaneId: 'pane-right',
      tabId: 'card-1',
      direction: 'vertical',
      placement: 'after',
      newPaneId: 'pane-bottom',
    })

    const root = next.columns[0].layout as SplitNode
    assert.equal(root.type, 'split')
    assert.equal(root.direction, 'vertical')
    assert.deepEqual(root.ratios, [0.5, 0.5])

    const topPane = root.children[0] as PaneNode
    const bottomPane = root.children[1] as PaneNode
    assert.deepEqual(topPane.tabs, ['card-2'])
    assert.deepEqual(bottomPane.tabs, ['card-1'])
    assert.equal(bottomPane.activeTabId, 'card-1')
    assert.ok(next.columns[0].cards['card-1'], 'moved tab should stay in the same-column card map')
  })

  it('rebalances to an even split when a pane is turned into a vertical split elsewhere', () => {
    const state = createState()
    state.columns[0] = createColumn({
      id: 'column-1',
      provider: 'codex',
      workspacePath: 'D:/repo/one',
      model: DEFAULT_CODEX_MODEL,
      layout: createSplit(
        'split-root',
        'vertical',
        [
          createPane('pane-top', ['card-1'], 'card-1'),
          createPane('pane-bottom', ['card-2'], 'card-2'),
        ],
        [0.25, 0.75],
      ),
      cards: {
        'card-1': createCard({ id: 'card-1', provider: 'codex', model: DEFAULT_CODEX_MODEL, messages: [] }),
        'card-2': createCard({ id: 'card-2', title: 'Chat 2', provider: 'codex', model: DEFAULT_CODEX_MODEL, messages: [] }),
      },
    })

    const next = ideReducer(state, {
      type: 'splitMoveTab',
      columnId: 'column-1',
      sourcePaneId: 'pane-top',
      targetPaneId: 'pane-bottom',
      tabId: 'card-1',
      direction: 'vertical',
      placement: 'after',
      newPaneId: 'pane-moved',
    })

    const root = next.columns[0].layout as SplitNode
    assert.equal(root.type, 'split')
    assert.equal(root.direction, 'vertical')
    assert.deepEqual(root.ratios, [0.5, 0.5])
  })

  it('splits the tiny target pane evenly instead of inheriting the dragged pane height', () => {
    const state = createState()
    state.columns[0] = createColumn({
      id: 'column-1',
      provider: 'codex',
      workspacePath: 'D:/repo/one',
      model: DEFAULT_CODEX_MODEL,
      layout: createSplit(
        'split-root',
        'horizontal',
        [
          createPane('pane-left', ['card-1'], 'card-1'),
          createSplit(
            'split-right',
            'vertical',
            [
              createPane('pane-right-top', ['card-2'], 'card-2'),
              createPane('pane-right-bottom', ['card-3'], 'card-3'),
            ],
            [0.1, 0.9],
          ),
        ],
        [0.5, 0.5],
      ),
      cards: {
        'card-1': createCard({ id: 'card-1', provider: 'codex', model: DEFAULT_CODEX_MODEL, messages: [] }),
        'card-2': createCard({ id: 'card-2', title: 'Chat 2', provider: 'codex', model: DEFAULT_CODEX_MODEL, messages: [] }),
        'card-3': createCard({ id: 'card-3', title: 'Chat 3', provider: 'codex', model: DEFAULT_CODEX_MODEL, messages: [] }),
      },
    })

    const next = ideReducer(state, {
      type: 'splitMoveTab',
      columnId: 'column-1',
      sourcePaneId: 'pane-left',
      targetPaneId: 'pane-right-top',
      tabId: 'card-1',
      direction: 'vertical',
      placement: 'after',
      newPaneId: 'pane-moved',
    })

    const root = next.columns[0].layout as SplitNode
    assert.equal(root.type, 'split')
    assert.equal(root.id, 'split-right')
    assert.equal(root.direction, 'vertical')

    const upperBranch = root.children[0] as SplitNode
    assert.equal(upperBranch.type, 'split')
    assert.equal(upperBranch.direction, 'vertical')
    assert.deepEqual(upperBranch.ratios, [0.5, 0.5])
  })

  it('splits the tiny target pane evenly instead of inheriting the dragged pane width', () => {
    const state = createState()
    state.columns[0] = createColumn({
      id: 'column-1',
      provider: 'codex',
      workspacePath: 'D:/repo/one',
      model: DEFAULT_CODEX_MODEL,
      layout: createSplit(
        'split-root',
        'vertical',
        [
          createPane('pane-top', ['card-1'], 'card-1'),
          createSplit(
            'split-bottom',
            'horizontal',
            [
              createPane('pane-bottom-left', ['card-2'], 'card-2'),
              createPane('pane-bottom-right', ['card-3'], 'card-3'),
            ],
            [0.1, 0.9],
          ),
        ],
        [0.5, 0.5],
      ),
      cards: {
        'card-1': createCard({ id: 'card-1', provider: 'codex', model: DEFAULT_CODEX_MODEL, messages: [] }),
        'card-2': createCard({ id: 'card-2', title: 'Chat 2', provider: 'codex', model: DEFAULT_CODEX_MODEL, messages: [] }),
        'card-3': createCard({ id: 'card-3', title: 'Chat 3', provider: 'codex', model: DEFAULT_CODEX_MODEL, messages: [] }),
      },
    })

    const next = ideReducer(state, {
      type: 'splitMoveTab',
      columnId: 'column-1',
      sourcePaneId: 'pane-top',
      targetPaneId: 'pane-bottom-left',
      tabId: 'card-1',
      direction: 'horizontal',
      placement: 'after',
      newPaneId: 'pane-moved',
    })

    const root = next.columns[0].layout as SplitNode
    assert.equal(root.type, 'split')
    assert.equal(root.id, 'split-bottom')
    assert.equal(root.direction, 'horizontal')
    assert.deepEqual(root.ratios, [0.1, 0.9])

    const leftBranch = root.children[0] as SplitNode
    assert.equal(leftBranch.type, 'split')
    assert.equal(leftBranch.direction, 'horizontal')
    assert.deepEqual(leftBranch.ratios, [0.5, 0.5])
  })

  it('reorders tabs within a pane without touching the card map', () => {
    const next = ideReducer(createState(), {
      type: 'reorderTab',
      columnId: 'column-1',
      paneId: 'pane-1',
      tabId: 'card-2',
      index: 0,
    })

    const pane = next.columns[0].layout as PaneNode
    assert.deepEqual(pane.tabs, ['card-2', 'card-1'])
    assert.equal(next.columns[0].cards['card-1']?.title, 'Chat 1')
    assert.equal(next.columns[0].cards['card-2']?.title, 'Chat 2')
  })

  it('moves a tab across workspaces and rebinds it to the target provider defaults', () => {
    const next = ideReducer(createState(), {
      type: 'moveTab',
      sourceColumnId: 'column-1',
      sourcePaneId: 'pane-1',
      tabId: 'card-1',
      targetColumnId: 'column-2',
      targetPaneId: 'pane-2',
      index: 0,
    })

    const sourcePane = next.columns[0].layout as PaneNode
    const targetPane = next.columns[1].layout as PaneNode

    assert.deepEqual(sourcePane.tabs, ['card-2'])
    assert.deepEqual(targetPane.tabs, ['card-1', 'card-3'])
    assert.equal(next.columns[0].cards['card-1'], undefined)
    assert.equal(next.columns[1].cards['card-1']?.provider, 'claude')
    assert.equal(next.columns[1].cards['card-1']?.model, 'claude-sonnet-4-6')
    assert.equal(next.columns[1].cards['card-1']?.sessionId, undefined)
    assert.equal(next.columns[1].cards['card-1']?.streamId, undefined)
    assert.equal(next.columns[1].cards['card-1']?.status, 'idle')
  })

  it('promotes the most recently active remaining tab when the active tab moves away', () => {
    const state = createState()
    state.columns[0] = createColumn({
      id: 'column-1',
      provider: 'codex',
      workspacePath: 'D:/repo/one',
      model: DEFAULT_CODEX_MODEL,
      layout: createPane('pane-1', ['card-1', 'card-2', 'card-4'], 'card-1'),
      cards: {
        'card-1': createCard({ id: 'card-1', provider: 'codex', model: DEFAULT_CODEX_MODEL, messages: [] }),
        'card-2': createCard({ id: 'card-2', title: 'Chat 2', provider: 'codex', model: DEFAULT_CODEX_MODEL, messages: [] }),
        'card-4': createCard({ id: 'card-4', title: 'Chat 4', provider: 'codex', model: DEFAULT_CODEX_MODEL, messages: [] }),
      },
    })

    const afterSelectingSecond = ideReducer(state, {
      type: 'setActiveTab',
      columnId: 'column-1',
      paneId: 'pane-1',
      tabId: 'card-2',
    })

    const selected = ideReducer(afterSelectingSecond, {
      type: 'setActiveTab',
      columnId: 'column-1',
      paneId: 'pane-1',
      tabId: 'card-4',
    })

    const next = ideReducer(selected, {
      type: 'moveTab',
      sourceColumnId: 'column-1',
      sourcePaneId: 'pane-1',
      tabId: 'card-4',
      targetColumnId: 'column-2',
      targetPaneId: 'pane-2',
      index: 0,
    })

    const sourcePane = next.columns[0].layout as PaneNode
    assert.deepEqual(sourcePane.tabs, ['card-1', 'card-2'])
    assert.equal(sourcePane.activeTabId, 'card-2')
  })

  it('closes a batch once, ignoring duplicates and moved tabs and preserving MRU and PM links', () => {
    const state = createState()
    const column = state.columns[0]
    const tabs = ['keep-a', 'close-a', 'keep-b', 'close-b']
    column.layout = createSplit('split', 'horizontal', [
      { ...createPane('pane-1', tabs, 'close-b'), tabHistory: ['keep-b', 'keep-a', 'close-a', 'close-b'] },
      createPane('other', ['moved']),
    ])
    column.cards = Object.fromEntries([...tabs, 'moved'].map(id => [id, createCard({ id })]))
    const linked = state.columns[1].cards['card-3']
    linked.pmTaskCardId = 'close-a'
    linked.pmOwnerCardId = 'moved'
    const action = {
      type: 'closeTabs' as const, columnId: column.id, paneId: 'pane-1',
      tabs: ['close-a', 'moved', 'close-a', 'missing', 'close-b'].map((tabId, i) => ({
        tabId, archiveEntryId: `archive-${i}`,
      })),
    }
    const next = ideReducer(state, action)
    const pane = (next.columns[0].layout as SplitNode).children[0] as PaneNode
    assert.deepEqual(pane.tabs, ['keep-a', 'keep-b'])
    assert.equal(pane.activeTabId, 'keep-a')
    assert.deepEqual(pane.tabHistory, ['keep-b', 'keep-a'])
    assert.deepEqual(Object.keys(next.columns[0].cards), ['keep-a', 'keep-b', 'moved'])
    assert.deepEqual(next.sessionHistory.map(entry => entry.id), ['archive-4', 'archive-0'])
    assert.equal(next.columns[1].cards['card-3'].pmTaskCardId, '')
    assert.equal(next.columns[1].cards['card-3'].pmOwnerCardId, 'moved')
    assert.equal(linked.pmTaskCardId, 'close-a')
    assert.equal(ideReducer(next, action), next)
  })

  it('closes the final tab in a pane, archives it, and collapses the parent split', () => {
    const state = createState()
    state.columns[0] = createColumn({
      id: 'column-1',
      layout: createSplit('split-root', 'horizontal', [
        createPane('pane-a', ['card-1'], 'card-1'),
        createPane('pane-b', ['card-2'], 'card-2'),
      ]),
      cards: {
        'card-1': createCard({ id: 'card-1', title: 'Archived Chat', messages: [assistantMessage] }),
        'card-2': createCard({ id: 'card-2', title: 'Remaining Chat', messages: [] }),
      },
    })

    const next = ideReducer(state, {
      type: 'closeTab',
      columnId: 'column-1',
      paneId: 'pane-a',
      tabId: 'card-1',
    })

    const layout = next.columns[0].layout as PaneNode
    assert.equal(layout.type, 'pane')
    assert.equal(layout.id, 'pane-b')
    assert.deepEqual(layout.tabs, ['card-2'])
    assert.equal(next.columns[0].cards['card-1'], undefined)
    assert.equal(next.sessionHistory.length, 1)
    assert.equal(next.sessionHistory[0]?.title, 'Archived Chat')
  })

  it('promotes the most recently active remaining tab when the active tab closes', () => {
    const state = createState()
    state.columns[0] = createColumn({
      id: 'column-1',
      provider: 'codex',
      workspacePath: 'D:/repo/one',
      model: DEFAULT_CODEX_MODEL,
      layout: createPane('pane-1', ['card-1', 'card-2', 'card-4'], 'card-1'),
      cards: {
        'card-1': createCard({ id: 'card-1', provider: 'codex', model: DEFAULT_CODEX_MODEL, messages: [] }),
        'card-2': createCard({ id: 'card-2', title: 'Chat 2', provider: 'codex', model: DEFAULT_CODEX_MODEL, messages: [] }),
        'card-4': createCard({ id: 'card-4', title: 'Chat 4', provider: 'codex', model: DEFAULT_CODEX_MODEL, messages: [assistantMessage] }),
      },
    })

    const afterSelectingSecond = ideReducer(state, {
      type: 'setActiveTab',
      columnId: 'column-1',
      paneId: 'pane-1',
      tabId: 'card-2',
    })

    const selected = ideReducer(afterSelectingSecond, {
      type: 'setActiveTab',
      columnId: 'column-1',
      paneId: 'pane-1',
      tabId: 'card-4',
    })

    const next = ideReducer(selected, {
      type: 'closeTab',
      columnId: 'column-1',
      paneId: 'pane-1',
      tabId: 'card-4',
    })

    const pane = next.columns[0].layout as PaneNode
    assert.deepEqual(pane.tabs, ['card-1', 'card-2'])
    assert.equal(pane.activeTabId, 'card-2')
  })

  it('aborts the whole move when the target pane id is stale', () => {
    const state = createState()

    const next = ideReducer(state, {
      type: 'moveTab',
      sourceColumnId: 'column-1',
      sourcePaneId: 'pane-1',
      tabId: 'card-1',
      targetColumnId: 'column-2',
      targetPaneId: 'pane-does-not-exist',
      index: 0,
    })

    assert.equal(next, state, 'a stale target pane must leave state untouched')

    const sourcePane = next.columns[0].layout as PaneNode
    assert.deepEqual(sourcePane.tabs, ['card-1', 'card-2'], 'the dragged tab must stay in the source pane')
    assert.ok(next.columns[0].cards['card-1'], 'the dragged card must not be deleted')
    assert.equal(next.columns[1].cards['card-1'], undefined, 'the card must not appear in the target column')
  })

  it('aborts the whole move when the source pane id is stale', () => {
    const state = createState()

    const next = ideReducer(state, {
      type: 'moveTab',
      sourceColumnId: 'column-1',
      sourcePaneId: 'pane-does-not-exist',
      tabId: 'card-1',
      targetColumnId: 'column-2',
      targetPaneId: 'pane-2',
      index: 0,
    })

    assert.equal(next, state, 'a stale source pane must leave state untouched')
    assert.ok(next.columns[0].cards['card-1'], 'the card must stay in the source column')
    assert.equal(next.columns[1].cards['card-1'], undefined, 'the card must not be duplicated into the target column')

    const targetPane = next.columns[1].layout as PaneNode
    assert.deepEqual(targetPane.tabs, ['card-3'], 'the target pane must not gain the tab')
  })

  it('moves a same-column tab into an empty sibling pane without collapsing the drop target', () => {
    const state = createState()
    state.columns[0] = createColumn({
      id: 'column-1',
      provider: 'codex',
      workspacePath: 'D:/repo/one',
      model: DEFAULT_CODEX_MODEL,
      layout: createSplit('split-root', 'horizontal', [
        createPane('pane-a', ['card-1'], 'card-1'),
        createPane('pane-b', [], ''),
      ]),
      cards: {
        'card-1': createCard({ id: 'card-1', provider: 'codex', model: DEFAULT_CODEX_MODEL, messages: [] }),
      },
    })

    const next = ideReducer(state, {
      type: 'moveTab',
      sourceColumnId: 'column-1',
      sourcePaneId: 'pane-a',
      tabId: 'card-1',
      targetColumnId: 'column-1',
      targetPaneId: 'pane-b',
      index: 0,
    })

    const layout = next.columns[0].layout as PaneNode
    assert.equal(layout.type, 'pane', 'the emptied source pane should collapse away')
    assert.equal(layout.id, 'pane-b', 'the drop target pane must survive the collapse')
    assert.deepEqual(layout.tabs, ['card-1'], 'the dragged tab must land in the drop target')
    assert.equal(layout.activeTabId, 'card-1')
    assert.ok(next.columns[0].cards['card-1'], 'the moved card must not become an orphan')
  })

  it('does not archive a card when closeTab uses a stale pane id', () => {
    const state = createState()

    const next = ideReducer(state, {
      type: 'closeTab',
      columnId: 'column-1',
      paneId: 'pane-does-not-exist',
      tabId: 'card-1',
    })

    assert.equal(next, state, 'a stale pane id must leave state untouched')
    assert.equal(next.sessionHistory.length, 0, 'no ghost session-history entry may be created')
    assert.ok(next.columns[0].cards['card-1'], 'the card must stay open')

    const again = ideReducer(next, {
      type: 'closeTab',
      columnId: 'column-1',
      paneId: 'pane-does-not-exist',
      tabId: 'card-1',
    })

    assert.equal(again.sessionHistory.length, 0, 'repeated stale closes must not stack archive entries')
  })

  it('updates split ratios when a pane group is resized', () => {
    const state = createState()
    state.columns[0] = createColumn({
      id: 'column-1',
      layout: createSplit('split-root', 'vertical', [
        createPane('pane-a', ['card-1'], 'card-1'),
        createPane('pane-b', ['card-2'], 'card-2'),
      ]),
      cards: {
        'card-1': createCard({ id: 'card-1' }),
        'card-2': createCard({ id: 'card-2', title: 'Chat 2', messages: [] }),
      },
    })

    const next = ideReducer(state, {
      type: 'resizePane',
      columnId: 'column-1',
      splitId: 'split-root',
      ratios: [0.25, 0.75],
    })

    const layout = next.columns[0].layout as SplitNode
    assert.deepEqual(layout.ratios, [0.25, 0.75])
  })

  it('persists a coordinated column resize across multiple columns', () => {
    const state = createState()
    const next = ideReducer(state, {
      type: 'setColumnWidths',
      widths: [
        { columnId: 'column-1', width: 420 },
        { columnId: 'column-2', width: 560 },
      ],
    })

    assert.equal(next.columns[0]?.width, 420)
    assert.equal(next.columns[1]?.width, 560)
  })

  it('redistributes freed width across the remaining columns when one column is removed', () => {
    const state = createState()
    state.columns = [
      createColumn({
        id: 'column-1',
        width: 480,
      }),
      createColumn({
        id: 'column-2',
        width: 720,
      }),
      createColumn({
        id: 'column-3',
        width: 600,
      }),
    ]

    const next = ideReducer(state, {
      type: 'removeColumn',
      columnId: 'column-2',
    })

    assert.deepEqual(
      next.columns.map((column) => column.id),
      ['column-1', 'column-3'],
    )
    assert.equal(next.columns[0]?.width, 800)
    assert.equal(next.columns[1]?.width, 1000)
  })

  it('archives non-empty chats when a workspace column is removed', () => {
    const state = createState()
    state.columns = [
      createColumn({
        id: 'column-1',
        workspacePath: 'D:/repo/one',
        layout: createPane('pane-1', ['card-1', 'card-2'], 'card-1'),
        cards: {
          'card-1': createCard({
            id: 'card-1',
            title: 'Keep this history',
            messages: [assistantMessage],
            contextTransfer: {
              sourceProvider: 'claude',
              sourceModel: 'claude-fable-5',
              sourceSessionId: 'fable-history-anchor',
            },
          }),
          'card-2': createCard({ id: 'card-2', title: 'Empty scratch', messages: [] }),
        },
      }),
      createColumn({
        id: 'column-2',
        workspacePath: 'D:/repo/two',
      }),
    ]

    const next = ideReducer(state, {
      type: 'removeColumn',
      columnId: 'column-1',
      workspaceCloseId: 'workspace-close-batch',
    })

    assert.deepEqual(
      next.columns.map((column) => column.id),
      ['column-2'],
    )
    assert.equal(next.sessionHistory.length, 1)
    assert.equal(next.sessionHistory[0]?.title, 'Keep this history')
    assert.equal(next.sessionHistory[0]?.workspacePath, 'D:/repo/one')
    assert.equal(next.sessionHistory[0]?.workspaceCloseId, 'workspace-close-batch')
    assert.deepEqual(next.sessionHistory[0]?.contextTransfer, {
      sourceProvider: 'claude',
      sourceModel: 'claude-fable-5',
      sourceSessionId: 'fable-history-anchor',
    })
  })

  it('restores an exact closed workspace snapshot into an untouched placeholder column', () => {
    const state = createState()
    state.columns = [
      createColumn({
        id: 'placeholder-column',
        title: 'New workspace',
        workspacePath: '',
        width: 640,
        layout: createPane('placeholder-pane', ['placeholder-card'], 'placeholder-card'),
        cards: {
          'placeholder-card': createCard({
            id: 'placeholder-card',
            title: '',
            messages: [],
            draft: '',
            sessionId: undefined,
            streamId: undefined,
            status: 'idle',
          }),
        },
      }),
      createColumn({ id: 'other-column', workspacePath: 'D:/repo/other' }),
    ]
    state.sessionHistory = [
      {
        id: 'closed-history-1',
        title: 'Archived duplicate',
        provider: 'codex',
        model: DEFAULT_CODEX_MODEL,
        workspacePath: 'D:/repo/reopen',
        archivedAt: timestamp,
        workspaceCloseId: 'close-batch-1',
        messages: [assistantMessage],
      },
      {
        id: 'unrelated-history',
        title: 'Keep history',
        provider: 'codex',
        model: DEFAULT_CODEX_MODEL,
        workspacePath: 'D:/repo/reopen',
        archivedAt: '2026-04-03T12:00:00.000Z',
        messages: [assistantMessage],
      },
    ]

    const archivedColumn = createColumn({
      id: 'closed-column',
      title: 'Reopened workspace',
      workspacePath: 'D:/repo/reopen',
      width: 420,
      layout: createSplit(
        'closed-split',
        'horizontal',
        [
          createPane('closed-pane-left', ['closed-card-1'], 'closed-card-1'),
          createPane('closed-pane-right', ['closed-card-2'], 'closed-card-2'),
        ],
        [0.4, 0.6],
      ),
      cards: {
        'closed-card-1': createCard({
          id: 'closed-card-1',
          title: 'First restored tab',
          sessionId: 'native-session-1',
          messages: [assistantMessage],
        }),
        'closed-card-2': createCard({
          id: 'closed-card-2',
          title: 'Second restored tab',
          messages: [],
          draft: 'unfinished draft',
        }),
      },
    })

    const next = ideReducer(state, {
      type: 'restoreClosedWorkspace',
      columnId: 'placeholder-column',
      snapshot: {
        closeId: 'close-batch-1',
        closedAt: timestamp,
        column: archivedColumn,
      },
    })

    const restored = next.columns[0]!
    assert.equal(restored.id, 'placeholder-column', 'the mounted target column id should stay stable')
    assert.equal(restored.width, 640, 'the current board width should not jump back to the archived width')
    assert.equal(restored.workspacePath, 'D:/repo/reopen')
    assert.deepEqual(Object.keys(restored.cards), ['closed-card-1', 'closed-card-2'])
    assert.equal(restored.cards['closed-card-1']?.sessionId, 'native-session-1')
    assert.equal(restored.cards['closed-card-2']?.draft, 'unfinished draft')
    assert.equal(restored.layout.type, 'split')
    assert.deepEqual(
      (restored.layout as SplitNode).children.map((child) => child.type === 'pane' ? child.tabs : []),
      [['closed-card-1'], ['closed-card-2']],
    )
    assert.deepEqual((restored.layout as SplitNode).ratios, [0.4, 0.6])
    assert.deepEqual(next.sessionHistory.map((entry) => entry.id), ['unrelated-history'])
  })

  it('restores legacy close-batch history as chat tabs when no exact snapshot exists', () => {
    const state = createState()
    state.columns = [
      createColumn({
        id: 'placeholder-column',
        workspacePath: '',
        layout: createPane('placeholder-pane', ['placeholder-card'], 'placeholder-card'),
        cards: {
          'placeholder-card': createCard({
            id: 'placeholder-card',
            title: '',
            messages: [],
            draft: '',
            sessionId: undefined,
            streamId: undefined,
            status: 'idle',
          }),
        },
      }),
    ]
    const firstEntry = {
      id: 'legacy-history-newest',
      title: 'Second original tab',
      provider: 'claude' as const,
      model: 'claude-opus-4-7',
      workspacePath: 'D:/repo/legacy-reopen',
      archivedAt: timestamp,
      sessionId: 'legacy-session-2',
      messages: [assistantMessage],
    }
    const secondEntry = {
      ...firstEntry,
      id: 'legacy-history-older',
      title: 'First original tab',
      archivedAt: '2026-04-04T11:59:59.900Z',
      sessionId: 'legacy-session-1',
    }
    state.sessionHistory = [firstEntry, secondEntry]

    const next = ideReducer(state, {
      type: 'restoreLegacyClosedWorkspace',
      columnId: 'placeholder-column',
      workspacePath: 'D:/repo/legacy-reopen',
      entries: [firstEntry, secondEntry],
    })

    const restored = next.columns[0]!
    const restoredPane = restored.layout as PaneNode
    assert.equal(restored.workspacePath, 'D:/repo/legacy-reopen')
    assert.equal(restoredPane.tabs.length, 2)
    assert.deepEqual(
      restoredPane.tabs.map((tabId) => restored.cards[tabId]?.title),
      ['First original tab', 'Second original tab'],
    )
    assert.deepEqual(next.sessionHistory, [])
  })

  it('does not rebase another open column history when a shared-path placeholder selects a new workspace', () => {
    const state = createState()
    state.columns[1] = createColumn({
      id: 'column-2',
      workspacePath: 'D:/repo/one',
      layout: createPane('pane-placeholder', ['card-placeholder'], 'card-placeholder'),
      cards: {
        'card-placeholder': createCard({
          id: 'card-placeholder',
          title: '',
          messages: [],
          draft: '',
          sessionId: undefined,
          streamId: undefined,
          status: 'idle',
        }),
      },
    })
    state.sessionHistory = [{
      id: 'history-open-workspace',
      title: 'Belongs to the still-open workspace',
      provider: 'codex',
      model: DEFAULT_CODEX_MODEL,
      workspacePath: 'D:/repo/one',
      archivedAt: timestamp,
      messages: [assistantMessage],
    }]

    const next = ideReducer(state, {
      type: 'updateColumn',
      columnId: 'column-2',
      patch: { workspacePath: 'D:/repo/reopened' },
    })

    assert.equal(next.sessionHistory[0]?.workspacePath, 'D:/repo/one')
  })

  it('switches the active tab inside a pane', () => {
    const next = ideReducer(createState(), {
      type: 'setActiveTab',
      columnId: 'column-1',
      paneId: 'pane-1',
      tabId: 'card-2',
    })

    const pane = next.columns[0].layout as PaneNode
    assert.equal(pane.activeTabId, 'card-2')
  })

  it('turns a stopped streaming card idle without replacing streamed assistant text', () => {
    const state = createState()
    state.columns[0] = createColumn({
      id: 'column-1',
      layout: createPane('pane-1', ['card-1'], 'card-1'),
      cards: {
        'card-1': createCard({
          id: 'card-1',
          provider: 'codex',
          status: 'streaming',
          streamId: 'stream-1',
          sessionId: 'codex-session-being-written',
          sessionModel: 'gpt-5.4',
          providerSessions: {
            codex: 'codex-session-being-written',
            claude: 'claude-session-safe-to-keep',
          },
          messages: [
            {
              id: 'live-assistant-1',
              role: 'assistant',
              content: 'Partially generated answer that must survive interrupt.',
              createdAt: timestamp,
            },
          ],
        }),
      },
    })

    const next = ideReducer(state, {
      type: 'finishStoppedStream',
      columnId: 'column-1',
      cardId: 'card-1',
      stoppedMessage: {
        id: 'stopped-1',
        role: 'system',
        content: 'User interrupted',
        createdAt: timestamp,
        meta: {
          kind: 'run-stopped',
          stopReason: 'user-interrupt',
        },
      },
    })

    const card = next.columns[0]?.cards['card-1']
    assert.equal(card?.status, 'idle')
    assert.equal(card?.streamId, undefined)
    assert.equal(card?.messages[0]?.id, 'live-assistant-1')
    assert.equal(card?.messages[0]?.content, 'Partially generated answer that must survive interrupt.')
    assert.equal(card?.messages[1]?.meta?.kind, 'run-stopped')
    assert.equal(card?.sessionId, undefined)
    assert.equal(card?.sessionModel, undefined)
    assert.deepEqual(card?.providerSessions, {
      claude: 'claude-session-safe-to-keep',
    })
  })

  it('keeps the Claude session when the server confirmed a soft interrupt', () => {
    const state = createState()
    state.columns[0] = createColumn({
      id: 'column-1',
      layout: createPane('pane-1', ['card-1'], 'card-1'),
      cards: {
        'card-1': createCard({
          id: 'card-1',
          provider: 'claude',
          status: 'streaming',
          streamId: 'stream-1',
          sessionId: 'claude-session-still-alive',
          sessionModel: 'claude-opus-4-7',
          providerSessions: {
            claude: 'claude-session-still-alive',
            codex: 'codex-session-safe-to-keep',
          },
          messages: [
            {
              id: 'live-assistant-1',
              role: 'assistant',
              content: 'Partial Claude answer that survives a soft interrupt.',
              createdAt: timestamp,
            },
          ],
        }),
      },
    })

    const next = ideReducer(state, {
      type: 'finishStoppedStream',
      columnId: 'column-1',
      cardId: 'card-1',
      softInterrupted: true,
      stoppedMessage: {
        id: 'stopped-1',
        role: 'system',
        content: 'User interrupted',
        createdAt: timestamp,
        meta: {
          kind: 'run-stopped',
          stopReason: 'user-interrupt',
        },
      },
    })

    const card = next.columns[0]?.cards['card-1']
    assert.equal(card?.status, 'idle')
    assert.equal(card?.streamId, undefined)
    assert.equal(card?.messages[1]?.meta?.kind, 'run-stopped')
    assert.equal(card?.sessionId, 'claude-session-still-alive')
    assert.equal(card?.sessionModel, 'claude-opus-4-7')
    assert.deepEqual(card?.providerSessions, {
      claude: 'claude-session-still-alive',
      codex: 'codex-session-safe-to-keep',
    })
    assert.equal(card?.autoUrgeActive, false)
  })

  it('keeps the Codex session when the server confirmed a soft interrupt', () => {
    const state = createState()
    state.columns[0] = createColumn({
      id: 'column-1',
      layout: createPane('pane-1', ['card-1'], 'card-1'),
      cards: {
        'card-1': createCard({
          id: 'card-1',
          provider: 'codex',
          status: 'streaming',
          streamId: 'stream-1',
          sessionId: 'codex-thread-still-alive',
          sessionModel: 'gpt-6-astra',
          providerSessions: {
            codex: 'codex-thread-still-alive',
            claude: 'claude-session-safe-to-keep',
          },
          messages: [
            {
              id: 'live-assistant-1',
              role: 'assistant',
              content: 'Partial Codex answer that survives turn/interrupt.',
              createdAt: timestamp,
            },
          ],
        }),
      },
    })

    const next = ideReducer(state, {
      type: 'finishStoppedStream',
      columnId: 'column-1',
      cardId: 'card-1',
      softInterrupted: true,
      stoppedMessage: {
        id: 'stopped-1',
        role: 'system',
        content: 'User interrupted',
        createdAt: timestamp,
        meta: {
          kind: 'run-stopped',
          stopReason: 'user-interrupt',
        },
      },
    })

    const card = next.columns[0]?.cards['card-1']
    assert.equal(card?.status, 'idle')
    assert.equal(card?.streamId, undefined)
    assert.equal(card?.messages[1]?.meta?.kind, 'run-stopped')
    assert.equal(card?.sessionId, 'codex-thread-still-alive')
    assert.equal(card?.sessionModel, 'gpt-6-astra')
    assert.deepEqual(card?.providerSessions, {
      codex: 'codex-thread-still-alive',
      claude: 'claude-session-safe-to-keep',
    })
  })

  it('still clears the Claude session when the interrupt fell back to a hard kill', () => {
    const state = createState()
    state.columns[0] = createColumn({
      id: 'column-1',
      layout: createPane('pane-1', ['card-1'], 'card-1'),
      cards: {
        'card-1': createCard({
          id: 'card-1',
          provider: 'claude',
          status: 'streaming',
          streamId: 'stream-1',
          sessionId: 'claude-session-killed',
          sessionModel: 'claude-opus-4-7',
          providerSessions: {
            claude: 'claude-session-killed',
            codex: 'codex-session-safe-to-keep',
          },
        }),
      },
    })

    const next = ideReducer(state, {
      type: 'finishStoppedStream',
      columnId: 'column-1',
      cardId: 'card-1',
      stoppedMessage: {
        id: 'stopped-1',
        role: 'system',
        content: 'User interrupted',
        createdAt: timestamp,
        meta: {
          kind: 'run-stopped',
          stopReason: 'user-interrupt',
        },
      },
    })

    const card = next.columns[0]?.cards['card-1']
    assert.equal(card?.sessionId, undefined)
    assert.equal(card?.sessionModel, undefined)
    assert.deepEqual(card?.providerSessions, {
      codex: 'codex-session-safe-to-keep',
    })
  })

  it('keeps the Gemini session on user-interrupt so follow-up messages resume instead of re-reading files in a fresh session', () => {
    const state = createState()
    state.columns[0] = createColumn({
      id: 'column-1',
      layout: createPane('pane-1', ['card-1'], 'card-1'),
      cards: {
        'card-1': createCard({
          id: 'card-1',
          provider: 'gemini',
          model: 'gemini-4-neon',
          status: 'streaming',
          streamId: 'stream-1',
          sessionId: 'gemini-session-still-resumable',
          sessionModel: 'gemini-4-neon',
          providerSessions: {
            gemini: 'gemini-session-still-resumable',
            claude: 'claude-session-safe-to-keep',
          },
          messages: [
            {
              id: 'live-assistant-1',
              role: 'assistant',
              content: 'Finished reading files before the user added another requirement.',
              createdAt: timestamp,
            },
          ],
        }),
      },
    })

    const next = ideReducer(state, {
      type: 'finishStoppedStream',
      columnId: 'column-1',
      cardId: 'card-1',
      stoppedMessage: {
        id: 'stopped-1',
        role: 'system',
        content: 'User interrupted',
        createdAt: timestamp,
        meta: {
          kind: 'run-stopped',
          stopReason: 'user-interrupt',
        },
      },
    })

    const card = next.columns[0]?.cards['card-1']
    assert.equal(card?.status, 'idle')
    assert.equal(card?.streamId, undefined)
    assert.equal(card?.messages[1]?.meta?.kind, 'run-stopped')
    assert.equal(card?.sessionId, 'gemini-session-still-resumable')
    assert.equal(card?.sessionModel, 'gemini-4-neon')
    assert.deepEqual(card?.providerSessions, {
      gemini: 'gemini-session-still-resumable',
      claude: 'claude-session-safe-to-keep',
    })
    assert.equal(card?.autoUrgeActive, false)
  })

  it('turns off auto urge when a streaming card is stopped manually', () => {
    const state = createState()
    state.columns[0] = createColumn({
      id: 'column-1',
      layout: createPane('pane-1', ['card-1'], 'card-1'),
      cards: {
        'card-1': createCard({
          id: 'card-1',
          status: 'streaming',
          streamId: 'stream-1',
          sessionId: 'session-safe-to-resume',
          sessionModel: 'gpt-5.4',
          providerSessions: { codex: 'session-safe-to-resume' },
          autoUrgeActive: true,
          messages: [
            {
              id: 'live-assistant-1',
              role: 'assistant',
              content: 'Still verifying.',
              createdAt: timestamp,
            },
          ],
        }),
      },
    })

    const next = ideReducer(state, {
      type: 'finishStoppedStream',
      columnId: 'column-1',
      cardId: 'card-1',
      stoppedMessage: {
        id: 'stopped-1',
        role: 'system',
        content: 'This run was stopped.',
        createdAt: timestamp,
        meta: {
          kind: 'run-stopped',
          stopReason: 'manual',
        },
      },
    })

    const card = next.columns[0]?.cards['card-1']
    assert.equal(card?.status, 'idle')
    assert.equal(card?.autoUrgeActive, false)
    assert.equal(card?.sessionId, 'session-safe-to-resume')
    assert.equal(card?.sessionModel, 'gpt-5.4')
    assert.deepEqual(card?.providerSessions, { codex: 'session-safe-to-resume' })
  })

  it('clears native background waiting state when the user stops the stream', () => {
    const state = createState()
    state.columns[0] = createColumn({
      id: 'column-1',
      layout: createPane('pane-1', ['card-1'], 'card-1'),
      cards: {
        'card-1': createCard({
          id: 'card-1',
          status: 'streaming',
          streamId: 'stream-1',
          backgroundWorkPending: true,
        }),
      },
    })

    const next = ideReducer(state, {
      type: 'finishStoppedStream',
      columnId: 'column-1',
      cardId: 'card-1',
    })

    assert.equal(next.columns[0]?.cards['card-1']?.backgroundWorkPending, false)
  })

  it('settles in-progress command activity when a streaming card is stopped', () => {
    const state = createState()
    state.columns[0] = createColumn({
      id: 'column-1',
      layout: createPane('pane-1', ['card-1'], 'card-1'),
      cards: {
        'card-1': createCard({
          id: 'card-1',
          status: 'streaming',
          streamId: 'stream-1',
          messages: [
            {
              id: 'cmd-1',
              role: 'assistant',
              content: '',
              createdAt: timestamp,
              meta: {
                provider: 'claude',
                kind: 'command',
                itemId: 'toolu_cmd_1',
                structuredData: JSON.stringify({
                  itemId: 'toolu_cmd_1',
                  kind: 'command',
                  status: 'in_progress',
                  command: 'pnpm test',
                  output: '',
                  exitCode: null,
                }),
              },
            },
          ],
        }),
      },
    })

    const next = ideReducer(state, {
      type: 'finishStoppedStream',
      columnId: 'column-1',
      cardId: 'card-1',
      stoppedMessage: {
        id: 'stopped-1',
        role: 'system',
        content: 'This run was stopped.',
        createdAt: timestamp,
        meta: {
          kind: 'run-stopped',
          stopReason: 'manual',
        },
      },
    })

    const card = next.columns[0]?.cards['card-1']
    assert.equal(card?.status, 'idle')
    const commandPayload = JSON.parse(card?.messages[0]?.meta?.structuredData ?? '{}') as {
      status?: string
    }
    assert.equal(commandPayload.status, 'declined')
    assert.equal(card?.messages[1]?.meta?.kind, 'run-stopped')
  })

  it('marks live sub-agents interrupted when a streaming card is stopped', () => {
    const state = createState()
    state.columns[0] = createColumn({
      id: 'column-1',
      layout: createPane('pane-1', ['card-1'], 'card-1'),
      cards: {
        'card-1': createCard({
          id: 'card-1',
          status: 'streaming',
          streamId: 'stream-1',
          messages: [
            {
              id: 'agents-1',
              role: 'assistant',
              content: '',
              createdAt: timestamp,
              meta: {
                provider: 'codex',
                kind: 'agents',
                itemId: 'agent-status:root',
                structuredData: JSON.stringify({
                  itemId: 'agent-status:root',
                  kind: 'agents',
                  status: 'completed',
                  view: 'status',
                  agents: [
                    {
                      threadId: 'thread-child',
                      path: '/root/reviewer',
                      status: 'running',
                      activity: ['$ pnpm test'],
                    },
                  ],
                }),
              },
            },
          ],
        }),
      },
    })

    const next = ideReducer(state, {
      type: 'finishStoppedStream',
      columnId: 'column-1',
      cardId: 'card-1',
    })

    const payload = JSON.parse(
      next.columns[0]?.cards['card-1']?.messages[0]?.meta?.structuredData ?? '{}',
    ) as { agents?: { threadId: string; path?: string; status: string; activity?: string[] }[] }
    assert.deepEqual(payload.agents, [
      {
        threadId: 'thread-child',
        path: '/root/reviewer',
        status: 'interrupted',
        activity: ['$ pnpm test'],
      },
    ])
  })

  it('keeps dispatched sub-agents on the panel after an interrupt instead of wiping the roster', () => {
    const state = createState()
    state.columns[0] = createColumn({
      id: 'column-1',
      layout: createPane('pane-1', ['card-1'], 'card-1'),
      cards: {
        'card-1': createCard({
          id: 'card-1',
          status: 'streaming',
          streamId: 'stream-1',
          messages: [
            {
              id: 'agents-1',
              role: 'assistant',
              content: '',
              createdAt: timestamp,
              meta: {
                provider: 'claude',
                kind: 'agents',
                itemId: 'agent-status:claude',
                structuredData: JSON.stringify({
                  itemId: 'agent-status:claude',
                  kind: 'agents',
                  status: 'completed',
                  view: 'status',
                  agents: [
                    {
                      threadId: 'thread-done',
                      nickname: 'reviewer',
                      status: 'completed',
                      activity: ['reviewed 12 files'],
                    },
                    { threadId: 'thread-live', nickname: 'explorer', status: 'running' },
                    { threadId: 'thread-queued', nickname: 'planner', status: 'pendingInit' },
                    { threadId: 'thread-bad', nickname: 'builder', status: 'errored' },
                  ],
                }),
              },
            },
          ],
        }),
      },
    })

    const next = ideReducer(state, {
      type: 'finishStoppedStream',
      columnId: 'column-1',
      cardId: 'card-1',
      stoppedMessage: {
        id: 'stopped-1',
        role: 'system',
        content: 'User interrupted',
        createdAt: timestamp,
        meta: {
          kind: 'run-stopped',
          stopReason: 'user-interrupt',
        },
      },
    })

    const payload = JSON.parse(
      next.columns[0]?.cards['card-1']?.messages[0]?.meta?.structuredData ?? '{}',
    ) as { agents?: { threadId: string; status: string; activity?: string[] }[] }

    assert.deepEqual(
      payload.agents?.map((agent) => [agent.threadId, agent.status]),
      [
        ['thread-done', 'completed'],
        ['thread-live', 'interrupted'],
        ['thread-queued', 'interrupted'],
        ['thread-bad', 'errored'],
      ],
    )
    assert.deepEqual(payload.agents?.[0]?.activity, ['reviewed 12 files'])
  })

  it('settles live stream activities without changing the card status', () => {
    const state = createState()
    state.columns[0] = createColumn({
      id: 'column-1',
      layout: createPane('pane-1', ['card-1'], 'card-1'),
      cards: {
        'card-1': createCard({
          id: 'card-1',
          status: 'streaming',
          streamId: 'stream-1',
          messages: [
            {
              id: 'agents-1',
              role: 'assistant',
              content: '',
              createdAt: timestamp,
              meta: {
                provider: 'codex',
                kind: 'agents',
                structuredData: JSON.stringify({
                  itemId: 'agent-status:root',
                  kind: 'agents',
                  status: 'completed',
                  view: 'status',
                  agents: [{ threadId: 'thread-child', status: 'running' }],
                }),
              },
            },
          ],
        }),
      },
    })

    const next = ideReducer(state, {
      type: 'settleStreamActivities',
      columnId: 'column-1',
      cardId: 'card-1',
    })

    const card = next.columns[0]?.cards['card-1']
    const payload = JSON.parse(card?.messages[0]?.meta?.structuredData ?? '{}') as {
      agents?: { threadId: string; status: string }[]
    }
    assert.equal(card?.status, 'streaming')
    assert.deepEqual(payload.agents, [{ threadId: 'thread-child', status: 'interrupted' }])
  })

});
describe('addColumn follows last-used provider/model when available', () => {
  it('uses the last-used provider and model even when the last column uses another provider', () => {
    const baseState = createState()
    const state: AppState = {
      ...baseState,
      columns: [baseState.columns[1]!],
      settings: {
        ...createDefaultSettings(),
        requestModels: { codex: DEFAULT_CODEX_MODEL, claude: 'claude-opus-4-7', gemini: DEFAULT_GEMINI_MODEL },
        lastModel: { provider: 'codex', model: DEFAULT_CODEX_MODEL },
      },
    }

    const next = ideReducer(state, { type: 'addColumn' })
    const added = next.columns.at(-1)!

    assert.equal(added.provider, 'codex')
    assert.equal(added.model, DEFAULT_CODEX_MODEL)
  })

  it('selectCardModel updates global lastModel', () => {
    const state = createState()
    const next = ideReducer(state, {
      type: 'selectCardModel',
      columnId: 'column-1',
      cardId: 'card-1',
      provider: 'claude',
      model: 'claude-sonnet-4-6',
    })

    assert.deepEqual(next.settings.lastModel, { provider: 'claude', model: 'claude-sonnet-4-6' })
  })

  it('reuses the remembered model when it matches the new column provider', () => {
    const baseState = createState()
    const state: AppState = {
      ...baseState,
      columns: [baseState.columns[1]!],
      settings: {
        ...createDefaultSettings(),
        requestModels: { codex: DEFAULT_CODEX_MODEL, claude: 'claude-opus-4-7', gemini: DEFAULT_GEMINI_MODEL },
        lastModel: { provider: 'claude', model: 'claude-sonnet-4-6' },
      },
    }

    const afterAdd = ideReducer(state, { type: 'addColumn' })
    const added = afterAdd.columns.at(-1)!
    assert.equal(added.provider, 'claude')
    assert.equal(added.model, 'claude-sonnet-4-6')
  })

  it('falls back to the configured provider default when no lastModel is set', () => {
    const state = createState()
    // No lastModel in settings, so new columns should use the current provider default.
    assert.equal(state.settings.lastModel, undefined)

    const next = ideReducer(state, { type: 'addColumn' })
    const added = next.columns.at(-1)!

    assert.equal(added.provider, 'claude')
    assert.equal(added.model, 'claude-sonnet-4-6')
  })
});

describe('setActiveTab no-op short-circuit', () => {
  it('returns the same state reference when the tab is already active', () => {
    const state = createState()
    const pane = state.columns[0]!.layout as PaneNode
    assert.equal(pane.activeTabId, 'card-1', 'precondition: card-1 is already active')

    const next = ideReducer(state, {
      type: 'setActiveTab',
      columnId: 'column-1',
      paneId: 'pane-1',
      tabId: 'card-1',
    })

    assert.equal(state, next, 'state reference must be identical when tab is already active')
    assert.equal(state.updatedAt, next.updatedAt, 'updatedAt must not change')
  })

  it('returns a new state when switching to a different tab', () => {
    const state = createState()

    const next = ideReducer(state, {
      type: 'setActiveTab',
      columnId: 'column-1',
      paneId: 'pane-1',
      tabId: 'card-2',
    })

    assert.notEqual(state, next, 'state reference must change for a real tab switch')
    const nextPane = next.columns[0]!.layout as PaneNode
    assert.equal(nextPane.activeTabId, 'card-2')
  })

  it('returns the same state for a non-existent column', () => {
    const state = createState()

    const next = ideReducer(state, {
      type: 'setActiveTab',
      columnId: 'no-such-column',
      paneId: 'pane-1',
      tabId: 'card-2',
    })

    assert.equal(state, next)
  })
});

// 2026-10-14 用户报「重命名文件有 bug」：文件树改名/拖动后，打开着的编辑器 tab
// 还挂在旧路径上，自动保存又把旧文件写回来。改名成功后必须把 tab 的路径跟过去。
describe('remapEditorTabPaths follows renamed or moved workspace entries', () => {
  const createEditorState = (): AppState => {
    const state = createState()
    const column = state.columns[0]!
    return {
      ...state,
      columns: [
        {
          ...column,
          layout: createPane('pane-1', ['card-1', 'editor-a', 'editor-b', 'image-c', 'editor-x'], 'editor-a'),
          cards: {
            ...column.cards,
            'editor-a': createCard({ id: 'editor-a', title: 'notes.md', model: TEXTEDITOR_TOOL_MODEL, stickyNote: 'docs/notes.md', messages: [] }),
            'editor-b': createCard({ id: 'editor-b', title: 'guide.md', model: TEXTEDITOR_TOOL_MODEL, stickyNote: 'docs\\deep\\guide.md', messages: [] }),
            'image-c': createCard({ id: 'image-c', title: 'logo.png', model: IMAGEEDITOR_TOOL_MODEL, stickyNote: 'docs/img/logo.png', messages: [] }),
            'editor-x': createCard({ id: 'editor-x', title: 'docs-old.md', model: TEXTEDITOR_TOOL_MODEL, stickyNote: 'docs-old.md', messages: [] }),
          },
        },
        state.columns[1]!,
      ],
    }
  }

  it('rewrites the path and default title of a tab whose file was renamed', () => {
    const state = createEditorState()
    const next = ideReducer(state, {
      type: 'remapEditorTabPaths',
      workspacePath: 'D:/repo/one',
      fromPath: 'docs/notes.md',
      toPath: 'docs/notes-v2.md',
    })

    const card = next.columns[0]!.cards['editor-a']!
    assert.equal(card.stickyNote, 'docs/notes-v2.md')
    assert.equal(card.title, 'notes-v2.md')
    assert.equal(next.columns[0]!.cards['editor-b'], state.columns[0]!.cards['editor-b'])
    assert.equal(next.columns[1], state.columns[1], 'other workspaces stay untouched')
  })

  it('rewrites every editor and image tab nested under a renamed folder', () => {
    const state = createEditorState()
    const next = ideReducer(state, {
      type: 'remapEditorTabPaths',
      workspacePath: 'd:\\repo\\one\\',
      fromPath: 'docs',
      toPath: 'documentation',
    })

    const cards = next.columns[0]!.cards
    assert.equal(cards['editor-a']!.stickyNote, 'documentation/notes.md')
    assert.equal(cards['editor-b']!.stickyNote, 'documentation/deep/guide.md')
    assert.equal(cards['image-c']!.stickyNote, 'documentation/img/logo.png')
    assert.equal(cards['editor-a']!.title, 'notes.md', 'basename did not change, so title stays')
    assert.equal(cards['editor-x'], state.columns[0]!.cards['editor-x'], 'docs-old.md is not inside docs/')
    assert.equal(cards['card-1'], state.columns[0]!.cards['card-1'], 'chat cards are never touched')
  })

  it('keeps a custom tab title and returns the same state when nothing matches', () => {
    const state = createEditorState()
    const custom: AppState = {
      ...state,
      columns: [
        {
          ...state.columns[0]!,
          cards: {
            ...state.columns[0]!.cards,
            'editor-a': { ...state.columns[0]!.cards['editor-a']!, title: 'Plan' },
          },
        },
        state.columns[1]!,
      ],
    }
    const renamed = ideReducer(custom, {
      type: 'remapEditorTabPaths',
      workspacePath: 'D:/repo/one',
      fromPath: 'docs/notes.md',
      toPath: 'docs/moved/notes.md',
    })
    assert.equal(renamed.columns[0]!.cards['editor-a']!.stickyNote, 'docs/moved/notes.md')
    assert.equal(renamed.columns[0]!.cards['editor-a']!.title, 'Plan')

    const untouched = ideReducer(state, {
      type: 'remapEditorTabPaths',
      workspacePath: 'D:/repo/two',
      fromPath: 'docs/notes.md',
      toPath: 'docs/notes-v2.md',
    })
    assert.equal(untouched, state)
  })
})

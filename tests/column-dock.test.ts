import assert from 'node:assert/strict'
import { describe, it, beforeEach, afterEach } from 'node:test'
import { mkdir, rm } from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'

import {
  createAutomationBoardCard,
  createCard,
  createColumn,
  createDefaultState,
} from '../shared/default-state.ts'
import {
  boardColumnSchema,
  type AppState,
  type BoardColumn,
  type ChatCard,
  type ChatMessage,
} from '../shared/schema.ts'
import { ideReducer, isColumnVisibleOnBoard, selectDockedColumnStatus, selectDockedColumnActivity } from '../src/state.ts'
import { latestResultSummary } from '../src/session-result.ts'

it('docked preview only includes unread, finished, reachable and visible tabs', () => {
  const make = (title: string) => ({ ...createCard(title), unread: true })
  const mine = make('mine')
  const other = { ...make('other'), remoteDispatched: true }
  const busy = { ...make('busy'), status: 'streaming' as const }
  const read = { ...make('read'), unread: false, completionGlow: true }
  const cards = [mine, other, busy, read]
  const column = createColumn({ cards: Object.fromEntries(cards.map(c => [c.id, c])) })
  const orphan = make('orphan')
  column.cards[orphan.id] = orphan
  assert.deepEqual(selectDockedColumnActivity(column, true).unread.map(c => c.title), ['mine'])
  assert.deepEqual(selectDockedColumnActivity(column, false).unread.map(c => c.title), ['mine', 'other'])
  assert.equal(selectDockedColumnActivity(column, true).running, true)
  assert.equal(mine.unread, true)
})

it('result preview skips tool activity, never leaks a previous turn, and prefers an explicit result', () => {
  const msg = (role: ChatMessage['role'], content: string, kind?: string): ChatMessage =>
    ({ id: 'm', createdAt: new Date().toISOString(), role, content, ...(kind ? { meta: { kind } } : {}) })
  const messages = [msg('assistant', '旧结果'), msg('user', '新问题')]
  assert.equal(latestResultSummary(messages), '')
  messages.push(msg('assistant', '**已修复布局。**\n\n已解决'), msg('assistant', 'pnpm test', 'command'), msg('system', '', 'run-duration'))
  assert.equal(latestResultSummary(messages), '已修复布局。')
  messages.push(msg('assistant', '检查已经结束。最后确认的版本是 0.22.27。'))
  assert.equal(latestResultSummary(messages), '最后确认的版本是 0.22.27。')
  messages.push(msg('assistant', 'Details in src/App.tsx. Only two files changed.'))
  assert.equal(latestResultSummary(messages), 'Only two files changed.')
  messages.push(msg('assistant', '正文\n<chill-vibe-confident-close>已生成两张截图</chill-vibe-confident-close>'))
  assert.equal(latestResultSummary(messages), '已生成两张截图')
  messages.push(msg('assistant', '已修复。\n<chill-vibe-reply>看看效果。</chill-vibe-reply>'), msg('system', '', 'run-duration'))
  assert.equal(latestResultSummary(messages), '已修复。')
})
import {
  getAutoReadCardIdsForVisiblePanes,
  shouldMarkCardUnreadOnStreamDone,
} from '../src/components/pane-read-state.ts'

const createState = (): AppState => {
  const base = createDefaultState('D:/Git/other-repo', 'en')
  return {
    ...base,
    updatedAt: '2026-09-10T00:00:00.000Z',
    columns: [
      createColumn({ id: 'column-1', workspacePath: 'D:/Git/other-repo' }, 'en'),
      createColumn({ id: 'column-2', workspacePath: 'D:/Git/docs-site' }, 'en'),
      createColumn({ id: 'column-3', workspacePath: 'D:/Git/notes' }, 'en'),
    ],
  }
}

describe('workspace column dock', () => {
  it('dockColumn marks the column docked without changing column order', () => {
    const state = createState()
    const next = ideReducer(state, { type: 'dockColumn', columnId: 'column-2' })

    assert.notEqual(next, state)
    assert.deepEqual(
      next.columns.map((column) => column.id),
      ['column-1', 'column-2', 'column-3'],
    )
    assert.equal(next.columns[1]?.docked, true)
    assert.equal(next.columns[0]?.docked, undefined)
    assert.equal(next.columns[2]?.docked, undefined)
    assert.notEqual(next.updatedAt, state.updatedAt)
  })

  it('dockColumn is a no-op for an already docked column or an unknown column', () => {
    const state = createState()
    const docked = ideReducer(state, { type: 'dockColumn', columnId: 'column-2' })

    assert.equal(ideReducer(docked, { type: 'dockColumn', columnId: 'column-2' }), docked)
    assert.equal(ideReducer(state, { type: 'dockColumn', columnId: 'missing' }), state)
  })

  it('undockColumn restores the column in its original position and drops the flag', () => {
    const state = createState()
    const docked = ideReducer(state, { type: 'dockColumn', columnId: 'column-2' })
    const next = ideReducer(docked, { type: 'undockColumn', columnId: 'column-2' })

    assert.notEqual(next, docked)
    assert.deepEqual(
      next.columns.map((column) => column.id),
      ['column-1', 'column-2', 'column-3'],
    )
    assert.equal(next.columns[1]?.docked, undefined)
    assert.equal('docked' in (next.columns[1] ?? {}), false)
    // Everything else on the column survives the round trip.
    assert.deepEqual(next.columns[1]?.cards, state.columns[1]?.cards)
    assert.deepEqual(next.columns[1]?.layout, state.columns[1]?.layout)
  })

  it('undockColumn is a no-op for a column that is not docked', () => {
    const state = createState()

    assert.equal(ideReducer(state, { type: 'undockColumn', columnId: 'column-1' }), state)
    assert.equal(ideReducer(state, { type: 'undockColumn', columnId: 'missing' }), state)
  })

  it('boardColumnSchema accepts saved columns with and without the docked flag', () => {
    const legacy = createColumn({ id: 'legacy' }, 'en')
    const parsedLegacy = boardColumnSchema.parse(legacy)
    assert.equal(parsedLegacy.docked, undefined)

    const parsedDocked = boardColumnSchema.parse({ ...legacy, docked: true })
    assert.equal(parsedDocked.docked, true)
  })

  it('createColumn only carries the docked flag when explicitly asked', () => {
    assert.equal('docked' in createColumn({}, 'en'), false)
    assert.equal(createColumn({ docked: true }, 'en').docked, true)
  })
})

// 症状: 把一列收进顶栏，重启应用后它又回到看板上，顶栏 chip 消失。
// 根因: server/state-store.ts 的 normalizePersistedColumn 逐字段重建 BoardColumn，
//       width 抄了、docked 没抄 —— reducer 与 schema 的测试全绿也照样丢。
// 为什么测到 loadState 这一层: 只测 reducer / schema 证明不了字段能活过一次存取，
//       这一族 bug（usageTotals 等）每次都是从逐字段 normalizer 漏出去的。
describe('docked columns survive persistence', () => {
  let tmpDir: string

  beforeEach(async () => {
    tmpDir = path.join(os.tmpdir(), `chill-vibe-dock-${Date.now()}-${Math.random().toString(36).slice(2)}`)
    await mkdir(tmpDir, { recursive: true })
    process.env.CHILL_VIBE_DATA_DIR = tmpDir
  })

  afterEach(async () => {
    delete process.env.CHILL_VIBE_DATA_DIR
    await rm(tmpDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }).catch(() => {})
  })

  it('keeps the docked flag across a save and load round trip', async () => {
    const { saveState, loadState } = await import('../server/state-store.ts')
    const state = createState()
    const docked = ideReducer(state, { type: 'dockColumn', columnId: 'column-3' })
    assert.equal(docked.columns[2]?.docked, true)

    await saveState(docked)
    const loaded = await loadState()

    assert.equal(loaded.columns[2]?.docked, true)
    // 未停靠的列不能凭空长出这个键，否则旧存档的形状就被改了。
    assert.equal('docked' in (loaded.columns[0] ?? {}), false)
    assert.equal('docked' in (loaded.columns[1] ?? {}), false)
  })
})

describe('docked column status badge', () => {
  const columnWith = (cards: Array<Partial<ChatCard>>): BoardColumn => {
    const base = createColumn({ id: 'c', workspacePath: 'D:/Git/other-repo' }, 'en')
    return {
      ...base,
      layout: { type: 'pane', id: 'p', tabs: cards.map((_, i) => `card-${i}`), activeTabId: 'card-0' } as BoardColumn['layout'],
      cards: Object.fromEntries(
        cards.map((patch, index) => {
          const card = {
            ...createCard(`card-${index}`, undefined, 'codex', undefined, undefined, 'en'),
            id: `card-${index}`,
            ...patch,
          }
          return [card.id, card]
        }),
      ),
    }
  }

  it('ignores unread cards that are not in the layout (orphans)', () => {
    const column = columnWith([{ status: 'idle', unread: true }])
    const orphan = { ...column, layout: { ...column.layout, tabs: [] } as BoardColumn['layout'] }
    assert.equal(selectDockedColumnStatus(orphan).hasNewResult, false)
  })

  it('reports running when any card is streaming', () => {
    const status = selectDockedColumnStatus(
      columnWith([{ status: 'idle' }, { status: 'streaming' }]),
    )
    assert.equal(status.running, true)
  })

  it('is not running when every card is idle or errored', () => {
    const status = selectDockedColumnStatus(columnWith([{ status: 'idle' }, { status: 'error' }]))
    assert.equal(status.running, false)
  })

  it('reports a new result when an idle card is unread', () => {
    const status = selectDockedColumnStatus(columnWith([{ status: 'idle', unread: true }]))
    assert.equal(status.hasNewResult, true)
  })

  // 症状（2026-09-10 用户报）: 收起的列偶尔亮着"有新结果"蓝点，拖回来却没有任何没看过的回答。
  // 根因: `completionGlow` 只在用户**触碰**卡片（pointerdown/focus/input/click）时清除，
  //       而"看板可见时自动已读"只清 `unread`。一张卡在用户眼前跑完（unread=false）、
  //       用户读了结果但没点它，glow 仍为 true —— 这时收起列就误报。
  // 判据: glow 表示"没碰过"，不表示"没看过"；chip 只认 `unread`。
  it('a completion glow alone is not a new result', () => {
    const status = selectDockedColumnStatus(
      columnWith([{ status: 'idle', unread: false, completionGlow: true }]),
    )
    assert.equal(status.hasNewResult, false)
  })

  // A column can be both: one card still streaming while an earlier one already
  // finished unread. The chip must be able to show both affordances at once.
  it('reports running and a new result independently', () => {
    const status = selectDockedColumnStatus(
      columnWith([{ status: 'streaming' }, { status: 'idle', unread: true }]),
    )
    assert.equal(status.running, true)
    assert.equal(status.hasNewResult, true)
  })

  it('reports neither for an empty or fully-read column', () => {
    assert.deepEqual(selectDockedColumnStatus(columnWith([])), {
      running: false,
      hasNewResult: false,
    })
    assert.deepEqual(selectDockedColumnStatus(columnWith([{ status: 'idle', unread: false }])), {
      running: false,
      hasNewResult: false,
    })
  })

  // 症状（2026-10-14 用户报）: 会话主回合答完、子 agent 还在后台跑，收起后 chip 不呼吸，
  //   反而亮"有新结果"蓝点，看着像全干完了。
  // 判据: chip 的"在跑"与 pane tab 的橙色同一个判据（idle 但子 agent 在跑也算）；
  //   同一张卡在跑时它的 unread 先不算新结果，跑完再亮 —— 与卡片 is-subagents-running 压过完成光一致。
  const agentsStatusMessage = (agentStatus: 'running' | 'completed'): ChatMessage => ({
    id: `agents-${agentStatus}`,
    role: 'assistant',
    content: '',
    createdAt: '2026-10-14T00:00:00.000Z',
    meta: {
      provider: 'claude',
      kind: 'agents',
      itemId: 'agent-status:claude',
      structuredData: JSON.stringify({
        itemId: 'agent-status:claude',
        kind: 'agents',
        status: 'completed',
        view: 'status',
        agents: [{ threadId: 'task-1', role: 'Explore', status: agentStatus, activity: [] }],
      }),
    },
  })

  it('an idle card whose subagents are still running counts as running', () => {
    const status = selectDockedColumnStatus(
      columnWith([{ status: 'idle', messages: [agentsStatusMessage('running')] }]),
    )
    assert.equal(status.running, true)
  })

  it('a card still running subagents holds its new-result dot until they settle', () => {
    const running = selectDockedColumnStatus(
      columnWith([{ status: 'idle', unread: true, messages: [agentsStatusMessage('running')] }]),
    )
    assert.deepEqual(running, { running: true, hasNewResult: false })

    const settled = selectDockedColumnStatus(
      columnWith([{ status: 'idle', unread: true, messages: [agentsStatusMessage('completed')] }]),
    )
    assert.deepEqual(settled, { running: false, hasNewResult: true })
  })

  it('an automation board with a running-lane item counts as running', () => {
    const base = columnWith([])
    const board: ChatCard = {
      ...createAutomationBoardCard('Board', 'en'),
      id: 'board-1',
      automationBoard: {
        items: [{ cardId: 'item-a', lane: 'running', requirement: 'req', templateId: '' }],
      },
    }
    const item: ChatCard = {
      ...createCard('Item', undefined, 'codex', undefined, undefined, 'en'),
      id: 'item-a',
      status: 'streaming',
      streamId: 'stream-a',
    }
    const status = selectDockedColumnStatus({
      ...base,
      layout: { type: 'pane', id: 'p', tabs: ['board-1'], activeTabId: 'board-1' } as BoardColumn['layout'],
      cards: { 'board-1': board, 'item-a': item },
    })
    assert.equal(status.running, true)
  })
})

describe('docked columns are not auto-marked read', () => {
  // 症状: 收起的列跑完后蓝点立刻消失，用户永远看不到"有新结果"。
  // 根因: 自动已读把每个 pane 的活动 tab 当成"用户正看着"，但停靠列根本没渲染。
  // 这里锁死判据本身：停靠列必须当作不可见处理（boardVisible=false）。
  it('a docked column layout must be treated as not visible', () => {
    const column = createColumn({ id: 'c', workspacePath: 'D:/Git/other-repo', docked: true }, 'en')
    const cardId = Object.keys(column.cards)[0] ?? ''
    assert.ok(cardId, 'fixture should have a card')

    const cards = { [cardId]: { id: cardId, unread: true } }

    // 看板可见时会自动已读 —— 这正是停靠列必须避开的行为。
    assert.deepEqual(getAutoReadCardIdsForVisiblePanes(column.layout, cards, true), [cardId])
    // 停靠列按不可见处理后，未读得以保留。
    assert.deepEqual(getAutoReadCardIdsForVisiblePanes(column.layout, cards, false), [])
    // 收起状态下派生出的"有新结果"必须仍然为真。
    assert.equal(
      selectDockedColumnStatus({
        layout: column.layout,
        cards: { [cardId]: { ...column.cards[cardId]!, unread: true } },
      }).hasNewResult,
      true,
    )
  })
})

describe('stream completion inside a docked column', () => {
  // 既然 chip 不再拿 `completionGlow` 兜底，`unread` 就必须自己扛住"收起列里跑完"这一幕：
  // 完成回调原本只按 layout 的活动 tab 判可见，不知道整列已经被收起 ——
  // 活动 tab 上跑完的卡会被记成 unread=false，蓝点根本亮不起来。
  // 两个调用点（完成回调 / 自动已读）共用同一个可见性判据，免得再次分叉。
  it('a docked column is never visible on the board, whatever tab is active', () => {
    const docked = createColumn({ id: 'c', workspacePath: 'D:/Git/other-repo', docked: true }, 'en')
    const shown = createColumn({ id: 'd', workspacePath: 'D:/Git/other-repo' }, 'en')

    assert.equal(isColumnVisibleOnBoard(docked, true), false)
    assert.equal(isColumnVisibleOnBoard(docked, false), false)
    assert.equal(isColumnVisibleOnBoard(shown, true), true)
    assert.equal(isColumnVisibleOnBoard(shown, false), false)
  })

  it('marks the active-tab card unread when its column is docked', () => {
    const column = createColumn({ id: 'c', workspacePath: 'D:/Git/other-repo', docked: true }, 'en')
    const cardId = Object.keys(column.cards)[0] ?? ''
    assert.ok(cardId, 'fixture should have a card')

    // 同一张卡、同一份 layout：列在看板上时它是活动 tab，不记未读；收起后必须记未读。
    assert.equal(
      shouldMarkCardUnreadOnStreamDone(column.layout, cardId, isColumnVisibleOnBoard({ ...column, docked: undefined }, true)),
      false,
    )
    assert.equal(
      shouldMarkCardUnreadOnStreamDone(column.layout, cardId, isColumnVisibleOnBoard(column, true)),
      true,
    )
  })
})

describe('docked column chip order', () => {
  it('orders docked chips by dock time, not board order', async () => {
    const { selectDockedColumnsInOrder } = await import('../src/state.ts')
    let state = createState()
    state = ideReducer(state, { type: 'dockColumn', columnId: 'column-3' })
    state = ideReducer(state, { type: 'dockColumn', columnId: 'column-1' })
    assert.deepEqual(selectDockedColumnsInOrder(state.columns).map((c) => c.id), ['column-3', 'column-1'])
    state = ideReducer(state, { type: 'dockColumn', columnId: 'column-2' })
    assert.deepEqual(
      selectDockedColumnsInOrder(state.columns).map((c) => c.id),
      ['column-3', 'column-1', 'column-2'],
    )
    // round-trips through schema
    assert.equal(boardColumnSchema.parse(state.columns[0]).dockedOrder !== undefined, true)
  })

  it('reorderDockedColumn moves a chip before/after another', async () => {
    const { selectDockedColumnsInOrder } = await import('../src/state.ts')
    let state = createState()
    for (const id of ['column-1', 'column-2', 'column-3']) {
      state = ideReducer(state, { type: 'dockColumn', columnId: id })
    }
    state = ideReducer(state, {
      type: 'reorderDockedColumn',
      columnId: 'column-3',
      targetColumnId: 'column-1',
      placement: 'before',
    })
    assert.deepEqual(selectDockedColumnsInOrder(state.columns).map((c) => c.id), ['column-3', 'column-1', 'column-2'])
    state = ideReducer(state, {
      type: 'reorderDockedColumn',
      columnId: 'column-3',
      targetColumnId: 'column-2',
      placement: 'after',
    })
    assert.deepEqual(selectDockedColumnsInOrder(state.columns).map((c) => c.id), ['column-1', 'column-2', 'column-3'])
    // undock then redock goes to the end
    state = ideReducer(state, { type: 'undockColumn', columnId: 'column-1' })
    state = ideReducer(state, { type: 'dockColumn', columnId: 'column-1' })
    assert.deepEqual(selectDockedColumnsInOrder(state.columns).map((c) => c.id), ['column-2', 'column-3', 'column-1'])
  })

  it('dockColumn can insert the new chip before/after a chosen docked chip', async () => {
    const { selectDockedColumnsInOrder } = await import('../src/state.ts')
    const dockTwo = () => {
      let state = createState()
      for (const id of ['column-1', 'column-2']) {
        state = ideReducer(state, { type: 'dockColumn', columnId: id })
      }
      return state
    }
    const order = (state: AppState) => selectDockedColumnsInOrder(state.columns).map((c) => c.id)

    assert.deepEqual(
      order(ideReducer(dockTwo(), { type: 'dockColumn', columnId: 'column-3', targetColumnId: 'column-1', placement: 'before' })),
      ['column-3', 'column-1', 'column-2'],
    )
    assert.deepEqual(
      order(ideReducer(dockTwo(), { type: 'dockColumn', columnId: 'column-3', targetColumnId: 'column-1', placement: 'after' })),
      ['column-1', 'column-3', 'column-2'],
    )
    // a target that is not a docked chip falls back to appending at the end
    assert.deepEqual(
      order(ideReducer(dockTwo(), { type: 'dockColumn', columnId: 'column-3', targetColumnId: 'missing', placement: 'before' })),
      ['column-1', 'column-2', 'column-3'],
    )
  })

  it('puts a newly docked column after legacy docked columns without an order', () => {
    const state = createState()
    state.columns = state.columns.map((column, index) =>
      index < 2 ? { ...column, docked: true } : column,
    )

    const next = ideReducer(state, { type: 'dockColumn', columnId: 'column-3' })
    assert.deepEqual(
      next.columns
        .filter((column) => column.docked === true)
        .sort((a, b) => (a.dockedOrder ?? Infinity) - (b.dockedOrder ?? Infinity))
        .map((column) => column.id),
      ['column-1', 'column-2', 'column-3'],
    )
  })
})

it('a result summary does not pick a sample close notice from the tail of a long code block', () => {
  const content = 'Example:\n~~~xml\n' + 'sample line\n'.repeat(390) +
    '<chill-vibe-confident-close>Wrong.</chill-vibe-confident-close>\n~~~\nActual result.'
  assert.equal(latestResultSummary([{ id: 'long', role: 'assistant', content, createdAt: '' }]), 'Actual result.')
})

it('a result summary cannot trust a close example after a replay gap', () => {
  const content = '<chill-vibe-confident-close>Wrong.</chill-vibe-confident-close>\n~~~\nActual result.'
  assert.equal(latestResultSummary([{ id: 'short', role: 'assistant', content, createdAt: '',
    meta: { streamGap: '20' } }]), 'Actual result.')
})

import { archiveCopy } from '../shared/i18n'
import { createPane } from '../shared/default-state'
import { isToolCardModel } from '../shared/models'
import type { AppState, BoardColumn, ChatCard, IdleArchiveRequest, LayoutNode, SessionHistoryEntry } from '../shared/schema'

const idleMs = 7 * 86_400_000
const keepRecent = 20
const batchSize = 8
export const archiveTime = (time: number | string | undefined, zh: boolean) =>
  time && Number.isFinite(new Date(time).getTime())
    ? new Date(time).toLocaleString(zh ? 'zh-CN' : 'en', { dateStyle: 'medium', timeStyle: 'short' })
    : archiveCopy[zh ? 'zh-CN' : 'en'].unknown

export type Candidate = { columnId: string; workspacePath: string; card: ChatCard; activity: number }
export type ArchivedTab = { columnId: string; cardId: string; entry: SessionHistoryEntry }

const panes = (layout: LayoutNode): Extract<LayoutNode, { type: 'pane' }>[] =>
  layout.type === 'pane' ? [layout] : layout.children.flatMap(panes)

// 用离开时间而非进入时间：连续看了几天的老会话刚切走也不能被收走。
// 只在布局变化时检查，不能在每个流式 token 上重扫全部会话。
export const markViewedTabs = (before: AppState, next: AppState): AppState => {
  if (before.columns === next.columns) return next
  let changed = false
  const columns = next.columns.map((column, i) => {
    const old = before.columns[i]
    if (!old || old.id !== column.id || old.layout === column.layout) return column
    const currentPanes = panes(column.layout)
    const updates: BoardColumn['cards'] = {}
    for (const { activeTabId: id } of panes(old.layout)) {
      const card = column.cards[id]
      // 分叉也会切走标签，但仍在回复的源卡片必须保持原引用。
      if (card && card.status !== 'streaming' && !card.streamId && !isToolCardModel(card.model) &&
          currentPanes.some(pane => pane.activeTabId !== id && pane.tabs.includes(id))) {
        updates[id] = { ...card, lastViewedAt: Date.parse(next.updatedAt) }
      }
    }
    if (!Object.keys(updates).length) return column
    changed = true
    return { ...column, cards: { ...column.cards, ...updates } }
  })
  return changed ? { ...next, columns } : next
}

const isIdleChat = (c: ChatCard, includeDrafts: boolean) =>
  c.status === 'idle' && !c.streamId && !c.tabPinned && !c.backgroundWorkPending &&
  !c.agentPendingReason && !c.agentPendingUntil && (includeDrafts || (!c.unread && !c.draft && !c.draftAttachments.length)) &&
  !c.queuedSends.length && !c.wakeTimerActive && !c.wakeTimerArmedAt && !c.wakeTimerWakeAt &&
  !c.wakeTimerQueuedSends?.length && !c.wakeTimerPendingTargetIds?.length && !c.wakeTimerTargetCardIds?.length &&
  !c.autoUrgeActive && !c.repeatLoopActive && !c.automationBoard && !c.automationBoardTemplateId &&
  !c.parentCardId && !c.pmOwnerCardId && !c.pmTaskCardId && !c.spawnedByAgent && !c.remoteDispatched &&
  !c.messages.some(m => m.meta?.compactPending === 'true')

const projectKey = (path: string) => {
  const value = path.trim().replaceAll('\\', '/').replace(/\/+$/, '')
  return /^[A-Za-z]:|^\/\//.test(value) ? value.toLowerCase() : value
}

export const dockLastUsed = (column: BoardColumn) => Object.values(column.cards).reduce((time, card) =>
  card.messages.reduce((latest, m) => Math.max(latest, Date.parse(m.createdAt) || 0),
    Math.max(time, card.lastViewedAt ?? 0)), 0)

// 整区是显式确认的离线快照，不能把「进行中」泳道当作运行时状态，
// 也不能只检查可见标签：看板的后台卡、唤醒目标都不一定在 tabs 里。
export const canArchiveDock = (state: AppState, column: BoardColumn, blocked?: (id: string) => boolean) => {
  if (!column.docked || !column.workspacePath.trim() || !state.columns.includes(column) ||
      !state.columns.some(c => !c.docked) || state.archivedDocks?.some(e => e.columnId === column.id)) return false
  const owns = (id?: string) => !!id && Object.hasOwn(column.cards, id)
  if (state.settings.projectSchedules?.some(schedule => schedule.enabled &&
    (projectKey(schedule.path) === projectKey(column.workspacePath) || owns(schedule.lastRun?.cardId)))) return false
  for (const other of state.columns) {
    for (const card of Object.values(other.cards)) {
      const inside = other === column
      if (inside && (blocked?.(card.id) || card.status !== 'idle' || card.streamId || card.backgroundWorkPending ||
        card.agentPendingReason || card.agentPendingUntil || card.remoteDispatched || card.queuedSends.length ||
        card.wakeTimerActive || card.wakeTimerArmedAt || card.wakeTimerWakeAt || card.wakeTimerQueuedSends?.length ||
        card.wakeTimerPendingTargetIds?.length || card.autoUrgeActive || card.repeatLoopActive ||
        card.messages.some(m => m.meta?.compactPending === 'true'))) return false
      const links = [card.parentCardId, card.pmOwnerCardId, card.pmTaskCardId,
        ...card.wakeTimerPendingTargetIds ?? [], ...card.wakeTimerTargetCardIds ?? []]
      if (links.some(id => id && owns(id) !== inside) || (!inside && owns(card.id))) return false
    }
  }
  return true
}

export const getIdleCandidates = (state: AppState, now: number): Candidate[] => {
  if (!state.settings.idleArchiveEnabled) return []
  const protectedIds = new Set<string | undefined>()
  const projects = new Map<string, Candidate[]>()
  for (const schedule of state.settings.projectSchedules ?? []) protectedIds.add(schedule.lastRun?.cardId)
  for (const workspace of Object.values(state.automationBoards)) {
    workspace.templates.forEach(t => protectedIds.add(t.instanceCardId))
    workspace.board?.items.forEach(item => protectedIds.add(item.cardId))
  }
  for (const column of state.columns) {
    for (const c of Object.values(column.cards)) {
      protectedIds.add(c.parentCardId)
      protectedIds.add(c.pmTaskCardId)
      protectedIds.add(c.pmOwnerCardId)
      c.automationBoard?.items.forEach(item => protectedIds.add(item.cardId))
      c.wakeTimerPendingTargetIds?.forEach(id => protectedIds.add(id))
      c.wakeTimerTargetCardIds?.forEach(id => protectedIds.add(id))
    }
    const key = projectKey(column.workspacePath)
    if (column.docked) continue
    if (!key || column.workspacePath !== column.workspacePath.trim()) continue
    const chats = projects.get(key) ?? []
    projects.set(key, chats)
    for (const pane of panes(column.layout)) {
      protectedIds.add(pane.activeTabId)
      for (const id of pane.tabs) {
        const card = column.cards[id]
        if (!card || !card.messages.length || isToolCardModel(card.model)) continue
        let activity = card.lastViewedAt ?? 0
        for (const message of card.messages) activity = Math.max(activity, Date.parse(message.createdAt))
        if (Number.isFinite(activity) && activity > 0) {
          chats.push({ columnId: column.id, workspacePath: column.workspacePath, card, activity })
        }
      }
    }
  }
  return [...projects.values()].flatMap(chats => chats.sort((a, b) => b.activity - a.activity)
    .slice(keepRecent).filter(({card, activity}) =>
      now - activity > idleMs && !protectedIds.has(card.id) && isIdleChat(card, state.settings.idleArchiveIncludeDrafts)))
}

type Batch = {
  approved?: readonly Candidate[]
  read: () => AppState
  blocked: (id: string) => boolean
  attempted: Set<string>
  prepare: (request: IdleArchiveRequest) => Promise<SessionHistoryEntry | null>
  commit: (items: ArchivedTab[]) => void
}

export const runIdleArchiveBatch = async ({ read, blocked, attempted, prepare, commit, approved }: Batch) => {
  const now = Date.now()
  // 用户只确认了弹窗中的版本；新变为闲置、换列或被编辑过的会话都不能补位。
  const allowed = approved && new Map(approved.map(row => [row.card, row]))
  const candidates = getIdleCandidates(read(), now).filter(({ card, columnId, workspacePath }) => {
    const row = allowed?.get(card)
    return (!allowed || (row?.columnId === columnId && row.workspacePath === workspacePath)) &&
      !attempted.has(card.id) && !blocked(card.id)
  })
  const prepared = new Map<ChatCard, ArchivedTab>()
  for (const { columnId, workspacePath, card } of candidates.slice(0, batchSize)) {
    attempted.add(card.id)
    const current = read()
    const column = current.columns.find(c => c.id === columnId)
    if (blocked(card.id) || !current.settings.idleArchiveEnabled ||
        column?.cards[card.id] !== card || column.workspacePath !== workspacePath) continue
    const entry = await prepare({ card, workspacePath, language: current.settings.language })
    if (entry?.messagesPreview && entry.workspacePath === workspacePath && entry.provider === card.provider &&
        entry.sessionId === card.sessionId) prepared.set(card, { columnId, cardId: card.id, entry })
  }
  // 写盘期间用户可能激活、输入、改项目、启动任务或关掉开关。逐卡核对原对象及全部关联保护。
  const items: ArchivedTab[] = []
  for (const { card, columnId, workspacePath } of getIdleCandidates(read(), now)) {
    const item = prepared.get(card)
    if (item && item.columnId === columnId && item.entry.workspacePath === workspacePath && !blocked(card.id)) {
      items.push(item)
    }
  }
  if (items.length) await commit(items)
  return candidates.length > batchSize
}

export const archiveIdleTabs = (state: AppState, items: ArchivedTab[]): AppState => {
  if (!state.settings.idleArchiveEnabled || !items.length) return state
  const entries: SessionHistoryEntry[] = []
  const columns = state.columns.map(column => {
    const ids = new Set<string>()
    const active = new Set(panes(column.layout).map(pane => pane.activeTabId))
    const cards = { ...column.cards }
    for (const item of items) {
      const card = cards[item.cardId]
      if (column.id !== item.columnId || !card || active.has(card.id) || !isIdleChat(card, state.settings.idleArchiveIncludeDrafts) ||
          column.workspacePath !== item.entry.workspacePath || !item.entry.messagesPreview) continue
      delete cards[card.id]
      ids.add(card.id)
      entries.push(item.entry)
    }
    if (!ids.size) return column
    const remove = (node: LayoutNode): LayoutNode => node.type === 'split'
      ? { ...node, children: node.children.map(remove) }
      : createPane(node.tabs.filter(id => !ids.has(id)), node.activeTabId, node.id, node.tabHistory)
    return { ...column, layout: remove(column.layout), cards }
  })
  if (!entries.length) return state
  return { ...state, columns, sessionHistory: [...entries.reverse(), ...state.sessionHistory] }
}

import { useSyncExternalStore } from 'react'

import type { BoardColumn } from '../shared/schema'

// 「收起对方开的会话」：项目栏头右侧的开关，按项目（列）记住，纯界面偏好，不进 state.json。
// 只是不在 tab 条上显示，卡片照常挂载、照常跑；对方那边完全无感。
// 记在 localStorage 而不是列字段：这是主机自己看着清爽与否的偏好，不该随状态同步/导出走，
// 也省得给持久化结构加字段和迁移。

const STORAGE_KEY = 'chill-vibe:hidden-remote-tab-columns'

const readInitial = (): Set<string> => {
  try {
    const raw = globalThis.localStorage?.getItem(STORAGE_KEY)
    const parsed: unknown = raw ? JSON.parse(raw) : []
    return new Set(Array.isArray(parsed) ? parsed.filter((entry): entry is string => typeof entry === 'string') : [])
  } catch {
    return new Set()
  }
}

let hiddenColumnIds: Set<string> | null = null
const listeners = new Set<() => void>()

const getHidden = () => {
  hiddenColumnIds ??= readInitial()
  return hiddenColumnIds
}

export const isRemoteTabsHidden = (columnId: string) => getHidden().has(columnId)

export const setRemoteTabsHidden = (columnId: string, hidden: boolean) => {
  const next = new Set(getHidden())
  if (hidden) {
    next.add(columnId)
  } else {
    next.delete(columnId)
  }
  hiddenColumnIds = next
  try {
    globalThis.localStorage?.setItem(STORAGE_KEY, JSON.stringify([...next]))
  } catch {
    // 存不下就只在本次运行里生效，不影响功能。
  }
  listeners.forEach((listener) => listener())
}

const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export const useRemoteTabsHidden = (columnId: string) =>
  useSyncExternalStore(subscribe, () => isRemoteTabsHidden(columnId), () => false)

type Cards = BoardColumn['cards']

const isRemote = (cards: Cards, tabId: string) => cards[tabId]?.remoteDispatched === true

/**
 * 收起时 tab 条上还剩哪些 tab。
 * - 当前选中的 tab 即使是对方开的也留着（比如从子 agent 面板跳过去），免得界面上看不到自己正在看哪张卡。
 * - 整个分栏全是对方开的：照常全显示——这种分栏在 LayoutRenderer 里整块收起，
 *   只有它是整列唯一的分栏时才会走到这里，此时再藏就什么都不剩了。
 */
export const resolveVisiblePaneTabIds = (
  tabIds: readonly string[],
  activeTabId: string | null | undefined,
  cards: Cards,
  hidden: boolean,
): readonly string[] => {
  if (!hidden) {
    return tabIds
  }
  if (tabIds.every((tabId) => isRemote(cards, tabId))) {
    return tabIds
  }
  return tabIds.filter((tabId) => tabId === activeTabId || !isRemote(cards, tabId))
}

/** 分栏里有 tab 且全是对方开的：收起时整块分栏一起收。 */
export const isPaneAllRemote = (tabIds: readonly string[], cards: Cards) =>
  tabIds.length > 0 && tabIds.every((tabId) => isRemote(cards, tabId))

type LayoutNode = BoardColumn['layout']

/** 子树里每个分栏都全是对方开的。 */
export const isLayoutNodeAllRemote = (node: LayoutNode, cards: Cards): boolean =>
  node.type === 'split'
    ? node.children.every((child) => isLayoutNodeAllRemote(child, cards))
    : isPaneAllRemote(node.tabs, cards)

/**
 * 收起那一刻：选中的是对方开的会话的分栏，改选同分栏里最近的一张自己的卡。
 * 返回要切换的 [paneId, tabId] 列表；分栏里没有自己的卡就不动。
 */
export const resolveActiveTabFallbacks = (node: LayoutNode, cards: Cards): Array<[string, string]> => {
  if (node.type === 'split') {
    return node.children.flatMap((child) => resolveActiveTabFallbacks(child, cards))
  }
  if (!node.activeTabId || !isRemote(cards, node.activeTabId)) {
    return []
  }
  const activeIndex = node.tabs.indexOf(node.activeTabId)
  const candidates = node.tabs
    .map((tabId, index) => ({ tabId, distance: Math.abs(index - activeIndex), before: index < activeIndex }))
    .filter(({ tabId }) => !isRemote(cards, tabId))
    .sort((a, b) => a.distance - b.distance || Number(b.before) - Number(a.before))
  return candidates[0] ? [[node.id, candidates[0].tabId]] : []
}

export const countRemoteCards = (cards: Cards) =>
  Object.values(cards).filter((card) => card.remoteDispatched === true).length

/**
 * 对方派发的会话在「收起对方开的会话」状态下跑完：不标未读蓝点。
 * 收起本来就是把它们挪出视线，跑完又让顶栏 / 列头亮蓝点等于把注意力拽回来；
 * 自己开的会话、没收起的列都照常提醒。
 */
export const shouldSuppressRemoteCompletionUnread = (
  card: { remoteDispatched?: boolean } | undefined,
  remoteTabsHidden: boolean,
) => remoteTabsHidden && card?.remoteDispatched === true

/**
 * 收起部分分栏后重算剩余可见分栏的 flex 权重：
 * CSS Flexbox 规范里若所有可见子项的 flex-grow 之和小于 1（比如 0.58 + 0.42 藏掉 0.42 后只剩 0.58），
 * 剩余项只会吃掉 58% 空间，右边会空出一大片（2026-12-03 双主题截图实测复现）。
 * 把可见项按自身和归一化到 1，既保留相对比例又铺满整列。
 */
export const resolveVisibleSplitFlexes = (
  ratios: readonly number[],
  hiddenFlags: readonly boolean[],
): number[] => {
  const hasHidden = hiddenFlags.some(Boolean)
  if (!hasHidden) {
    return hiddenFlags.map((_, index) => ratios[index] ?? 1)
  }
  const visibleSum = hiddenFlags.reduce(
    (sum, hidden, index) => (hidden ? sum : sum + (ratios[index] ?? 1)),
    0,
  )
  return hiddenFlags.map((hidden, index) => {
    if (hidden) return 0
    const raw = ratios[index] ?? 1
    return visibleSum > 0 ? raw / visibleSum : 1
  })
}

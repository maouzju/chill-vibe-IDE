import { IMAGEEDITOR_TOOL_MODEL, STICKYNOTE_TOOL_MODEL, TEXTEDITOR_TOOL_MODEL, isToolCardModel } from '../../shared/models'

type PinCard = { model?: string | null; tabPinned?: boolean }

/**
 * tab 是否按「固定」样式显示（只剩图标、没有关闭按钮、右键关闭）。
 *
 * 用户 2026-12-05：非会话窗口（Git、文件树、便签……）默认就该是固定的，平时
 * 不需要标题；只有同一窗格开了多个便签时，后开的便签才恢复带标题，好分辨。
 * 所以 tabPinned 是三态：true/false 是用户在右键菜单里显式选过的，undefined
 * 走这里的默认规则。不能在建卡时写死 true —— 工具卡多数是「改已有卡的 model」
 * 变出来的，建卡路径很多，漏一条就不一致；老存档里的工具卡也要直接生效。
 */
export const getDefaultPaneTabPinned = (
  tabId: string,
  paneTabIds: readonly string[],
  cards: Readonly<Record<string, PinCard | undefined>>,
): boolean => {
  const card = cards[tabId]
  if (!card || !isToolCardModel(card.model)) {
    return false
  }

  // 文件编辑器 tab（文本/图片）是用户点开的具体文件，需要看标题、能点 × 关掉，
  // 不能默认固定成只剩图标且没有关闭按钮的样子（2026-12-08：点开文本文件像被锁在 tab 里）。
  if (card.model === TEXTEDITOR_TOOL_MODEL || card.model === IMAGEEDITOR_TOOL_MODEL) {
    return false
  }

  if (card.model !== STICKYNOTE_TOOL_MODEL) {
    return true
  }

  // 同窗格里排在最前的那个便签默认固定，后面多开的便签带标题。
  const firstStickyNote = paneTabIds.find((id) => cards[id]?.model === STICKYNOTE_TOOL_MODEL)
  return firstStickyNote === tabId
}

export const isPaneTabPinned = (
  tabId: string,
  paneTabIds: readonly string[],
  cards: Readonly<Record<string, PinCard | undefined>>,
): boolean => {
  const explicit = cards[tabId]?.tabPinned
  if (explicit === true || explicit === false) {
    return explicit
  }
  return getDefaultPaneTabPinned(tabId, paneTabIds, cards)
}

/** 右键「固定/取消固定」要写回的值：与默认一致就清成 undefined，跟随默认。 */
export const resolveTogglePinPatch = (
  tabId: string,
  paneTabIds: readonly string[],
  cards: Readonly<Record<string, PinCard | undefined>>,
): boolean | undefined => {
  const next = !isPaneTabPinned(tabId, paneTabIds, cards)
  return next === getDefaultPaneTabPinned(tabId, paneTabIds, cards) ? undefined : next
}

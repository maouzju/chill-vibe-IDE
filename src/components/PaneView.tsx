import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type DragEvent, type MouseEvent, type PointerEvent } from 'react'
import { createPortal } from 'react-dom'

import { getLocaleText } from '../../shared/i18n'
import { resolveVisiblePaneTabIds, useRemoteTabsHidden } from '../remote-tabs-visibility'
import type { CodexChatSettings } from '../../shared/codex-chat-settings'
import {
  AUTOMATIONBOARD_TOOL_MODEL,
  BRAINSTORM_TOOL_MODEL,
  FILETREE_TOOL_MODEL,
  GIT_TOOL_MODEL,
  IMAGEEDITOR_TOOL_MODEL,
  MODEL_PICKER_HIDDEN_TOOL_MODELS,
  MUSIC_TOOL_MODEL,
  STATS_TOOL_MODEL,
  STICKYNOTE_TOOL_MODEL,
  TEXTEDITOR_TOOL_MODEL,
  WEATHER_TOOL_MODEL,
  WHITENOISE_TOOL_MODEL,
  isToolCardModel,
  type ModelPickerCustomization,
} from '../../shared/models'
import type {
  AppLanguage,
  AutoUrgeProfile,
  BoardColumn,
  ChatCard as ChatCardState,
  ImageAttachment,
  LocalModelEntry,
  ModelPromptRule,
  PaneNode,
  Provider,
  ProviderStatus,
} from '../../shared/schema'
import { clearDragPayload, readDragPayload, releaseDragPayloadIfStale, writeDragPayload } from '../dnd'
import { resolvePaneTabTitle } from '../app-helpers'
import { clampFilePathContextMenuPosition } from './file-path-context-menu'
import { useComposerIme } from './useComposerIme'
import { isProviderStatusExplicitlyUnavailable, resolveCardProviderStatus } from '../app-initial-load'
import type { CardRecoveryStatus } from '../stream-recovery-feedback'
import {
  composerFocusRequestEventName,
  decideComposerFocusRequest,
  type ComposerFocusRequestDetail,
} from './composer-focus'
import { automationBoardHasActiveRun } from './automation-board-transitions'
import type { AutomationBoardCardProps } from './AutomationBoardCard'
import type {
  AutomationBoardActions,
  AutomationBoardWorkspaceView,
} from './automation-board-host'
import { resolveTabAbsorbTarget } from './pane-tab-board-absorb'
import { resolvePaneTabCloseTargets } from './pane-tab-close-targets'
import { isPaneTabPinned, resolveTogglePinPatch } from './pane-tab-pin'
import { decideDragStartViewSwap } from './pane-tab-drag-view'
import { decideMisroutedTabPointerRescue, isPointerWithinRect } from './pane-tab-rescue'
import { decideTabStripWheelScroll } from './pane-tab-wheel'
import {
  measureTabSwitchForForensics,
  notifyForensicsRescueEvent,
  recordPanelUnmountForForensics,
} from '../diagnostics/stuck-pane-forensics'
import type { QueuedSendHandler, QueuedSendSummary, SendMessageOptions } from './deferred-send-queue'
import { arePaneViewPropsEqual, cardKeepsPaneRuntimeWhenInactive, hasRunningSubagentsCached } from './layout-memoization'
import { getAutomationBoard, getLayoutTabIds } from '../../shared/default-state'
import { getAutoReadCardId } from './pane-read-state'
import { syncMessageListElementToBottom } from './pane-scroll'
import { ChatCard } from './ChatCard'
import type { ContinueLoopRun } from './repeat-loop'
import {
  CloseIcon,
  PlusIcon,
} from './Icons'
import type { GitAgentSessionHandle, GitAgentSessionRequest } from './git-operation-hub'
import { getPaneTabIcon } from './pane-tab-icon'
import type { SubagentTabSummary } from './subagent-cross-column-navigation'
import { isAgentDeclaredPending } from '../../shared/agent-pending-marker'

type DropEdge = 'left' | 'right' | 'top' | 'bottom'
type DropPlacement = 'before' | 'after'
const tabPointerDownFallbackDelayMs = 80

export type PaneViewProps = {
  column: BoardColumn
  subagentColumns?: BoardColumn[]
  pane: PaneNode
  providers: Record<string, ProviderStatus>
  language: AppLanguage
  systemPrompt: string
  modelPromptRules?: ModelPromptRule[]
  codexChatSettings?: CodexChatSettings
  crossProviderSkillReuseEnabled: boolean
  musicAlbumCoverEnabled: boolean
  weatherCity: string
  gitAgentModel: string
  brainstormRequestModel: string
  availableQuickToolModels: string[]
  // 症状：设置页里本地模型条目存得好好的，卡片的模型选择器里却永远看不到它。
  // 根因：这条 prop 从 App 一路传到 LayoutRenderer 都在，唯独漏在 PaneView 这一层
  //   （2026-08-29）。ChatCard 那边它是可选 prop 且带 `= []` 默认值，于是漏传既不报
  //   类型错也不报运行时错，只是选择器静默少一项 —— 症状看着像"没保存成功"。
  // 为什么不把 ChatCard 的默认值去掉：可选 + 默认是给工具卡等不关心本地模型的调用点
  //   留的，去掉会波及一堆无关渲染点；改由 tests/local-model-panel.spec.ts 端到端钉住
  //   这条转发链，比靠类型系统更贴近用户实际看到的东西。
  localModelEntries?: LocalModelEntry[]
  modelPickerCustomization?: ModelPickerCustomization
  autoUrgeEnabled: boolean
  autoUrgeProfiles?: AutoUrgeProfile[]
  autoUrgeMessage: string
  autoUrgeSuccessKeyword: string
  autoCompactEnabled?: boolean
  autoCompactThresholdPercent?: number
  globalUrgeActive: boolean
  globalUrgeProfileId: string
  repeatLoopEnabled?: boolean
  wakeTimerEnabled?: boolean
  resolveDefaultReasoningEffort?: (provider: Provider, model: string) => string
  defaultAdminAccess?: boolean
  onSetAutoUrgeEnabled: (enabled: boolean) => void
  onAddTab: (paneId: string) => void
  onSplitPane: (
    paneId: string,
    direction: 'horizontal' | 'vertical',
    placement?: DropPlacement,
    tabId?: string,
    newPaneId?: string,
  ) => void
  onSplitMoveTab: (
    sourcePaneId: string,
    targetPaneId: string,
    tabId: string,
    direction: 'horizontal' | 'vertical',
    placement: DropPlacement,
    newPaneId: string,
  ) => void
  onCloseTab: (paneId: string, tabIds: string | string[]) => void
  onMoveTab: (
    sourceColumnId: string,
    sourcePaneId: string,
    tabId: string,
    targetColumnId: string,
    targetPaneId: string,
    index?: number,
  ) => void
  onReorderTab: (paneId: string, tabId: string, index: number) => void
  onSetActiveTab: (paneId: string, tabId: string) => void
  getSubagentChildTabs?: (parentCardId: string) => SubagentTabSummary[]
  onNavigateToCard?: (cardId: string) => void
  onActivatePane: (paneId: string) => void
  onChangeCardModel: (cardId: string, provider: Provider, model: string) => void
  onChangeCardReasoningEffort: (cardId: string, reasoningEffort: string) => void
  onToggleCardPlanMode: (cardId: string) => void
  onToggleCardThinking: (cardId: string) => void
  onToggleCardCollapsed: (cardId: string) => void
  onMarkCardRead: (cardId: string) => void
  onChangeCardDraft: (cardId: string, draft: string) => void
  onChangeCardStickyNote: (cardId: string, content: string) => void
  stickyNoteArchivedContent?: string
  stickyNoteArchivedViewState?: import('../../shared/schema').StickyNoteViewState
  automationBoardActions?: AutomationBoardActions
  automationBoardWorkspace?: AutomationBoardWorkspaceView
  onPatchCard: (
    cardId: string,
    patch: Partial<
      Pick<
        ChatCardState,
        | 'status'
        | 'sessionId'
        | 'brainstorm'
        | 'replySuggestions'
        | 'autoUrgeActive'
        | 'autoUrgeProfileId'
        | 'repeatLoopActive'
        | 'wakeTimerActive'
        | 'wakeTimerMode'
        | 'wakeTimerDurationMinutes'
        | 'tabPinned'
        | 'toolTabTitle'
        | 'profileId'
        | 'agentEngine'
      >
    >,
  ) => void
  onChangeCardTitle: (cardId: string, title: string) => void
  onSendMessage: (
    cardId: string,
    prompt: string,
    attachments: ImageAttachment[],
    options?: SendMessageOptions,
  ) => Promise<void>
  onStopMessage: (cardId: string) => Promise<void>
  onCancelQueuedSends?: (cardId: string) => void
  onChangeQueuedSend?: QueuedSendHandler
  onSendNextQueuedNow?: (cardId: string) => void
  onCancelWakeTimerBatch?: (cardId: string) => void
  onWakeTimerBatchNow?: (cardId: string) => void
  onManualRecoverStream?: (cardId: string) => Promise<unknown>
  onForkConversation?: (cardId: string, messageId: string) => void
  onContinueLoopRun?: ContinueLoopRun
  onOpenFile?: (paneId: string, relativePath: string, options?: { line?: number }) => void
  onOpenAgentSession?: (paneId: string, request: GitAgentSessionRequest) => boolean | GitAgentSessionHandle
  cardRecoveryStatuses?: ReadonlyMap<string, CardRecoveryStatus>
  queuedSendSummaries?: ReadonlyMap<string, QueuedSendSummary>
}

const getHorizontalPlacement = (event: DragEvent<HTMLElement>): DropPlacement => {
  const bounds = event.currentTarget.getBoundingClientRect()
  return event.clientX <= bounds.left + bounds.width / 2 ? 'before' : 'after'
}

const getPaneEdge = (event: DragEvent<HTMLElement>): DropEdge | null => {
  const bounds = event.currentTarget.getBoundingClientRect()
  const relX = event.clientX - bounds.left
  const relY = event.clientY - bounds.top
  const xRatio = bounds.width > 0 ? relX / bounds.width : 0.5
  const yRatio = bounds.height > 0 ? relY / bounds.height : 0.5

  const centerBand = {
    left: 0.3,
    right: 0.7,
    top: 0.3,
    bottom: 0.7,
  }

  const inCenterX = xRatio > centerBand.left && xRatio < centerBand.right
  const inCenterY = yRatio > centerBand.top && yRatio < centerBand.bottom

  // If cursor is in the center zone, treat as merge (no edge)
  if (inCenterX && inCenterY) return null

  if (inCenterX) {
    return yRatio < 0.5 ? 'top' : 'bottom'
  }

  if (inCenterY) {
    return xRatio < 0.5 ? 'left' : 'right'
  }

  const xOutsideCenter =
    xRatio < centerBand.left ? centerBand.left - xRatio : xRatio > centerBand.right ? xRatio - centerBand.right : 0
  const yOutsideCenter =
    yRatio < centerBand.top ? centerBand.top - yRatio : yRatio > centerBand.bottom ? yRatio - centerBand.bottom : 0

  if (yOutsideCenter > xOutsideCenter + Number.EPSILON) {
    return yRatio < 0.5 ? 'top' : 'bottom'
  }

  if (xOutsideCenter > yOutsideCenter + Number.EPSILON) {
    return xRatio < 0.5 ? 'left' : 'right'
  }

  const distances = [
    { edge: 'left' as const, distance: relX },
    { edge: 'right' as const, distance: bounds.width - relX },
    { edge: 'top' as const, distance: relY },
    { edge: 'bottom' as const, distance: bounds.height - relY },
  ]
  return distances.reduce((best, current) => (current.distance < best.distance ? current : best)).edge
}

const edgeToSplit = (edge: DropEdge): { direction: 'horizontal' | 'vertical'; placement: DropPlacement } =>
  edge === 'left'
    ? { direction: 'horizontal', placement: 'before' }
    : edge === 'right'
      ? { direction: 'horizontal', placement: 'after' }
      : edge === 'top'
        ? { direction: 'vertical', placement: 'before' }
        : { direction: 'vertical', placement: 'after' }

const isTabCloseTarget = (target: EventTarget | null) =>
  target instanceof Element && target.closest('.pane-tab-close') !== null

const isTabChromeActionTarget = (target: EventTarget | null) =>
  target instanceof Element &&
  (target.closest('.pane-tab') !== null || target.closest('.pane-add-tab') !== null)

function TabTitleInput({ label, initial, onFinish }: {
  label: string
  initial: string
  onFinish: (value?: string) => void
}) {
  const { begin, end, consumesKey } = useComposerIme()
  return (
    <input
      className="pane-tab-title-input"
      aria-label={label}
      autoFocus
      defaultValue={initial}
      onFocus={(event) => event.currentTarget.select()}
      onCompositionStart={(event) => begin(event.currentTarget.value)}
      onCompositionEnd={() => end()}
      onKeyDown={(event) => {
        event.stopPropagation()
        if (consumesKey(event)) return
        if (event.key === 'Escape' || event.key === 'Enter') {
          event.preventDefault()
          if (event.key === 'Escape') event.currentTarget.value = initial
          event.currentTarget.blur()
        }
      }}
      onBlur={(event) => {
        const value = event.currentTarget.value
        onFinish(value === initial ? undefined : value.trim())
      }}
    />
  )
}

const cardUsesComposer = (card: ChatCardState) =>
  ![
    AUTOMATIONBOARD_TOOL_MODEL,
    FILETREE_TOOL_MODEL,
    BRAINSTORM_TOOL_MODEL,
    GIT_TOOL_MODEL,
    MUSIC_TOOL_MODEL,
    STATS_TOOL_MODEL,
    STICKYNOTE_TOOL_MODEL,
    TEXTEDITOR_TOOL_MODEL,
    IMAGEEDITOR_TOOL_MODEL,
    WEATHER_TOOL_MODEL,
    WHITENOISE_TOOL_MODEL,
  ].includes(card.model)

const dragHintExpiryMs = 1200

// Forensics probe (dump 2026-07-11T07-19): React commitDeletion removed the
// focused `pane-tab-panel.is-active` and remounted the same tabId moments
// later, while the reducer has no tab-removal path in a streaming window. The
// cleanup fires at the exact unmount commit and records whether the DATA
// layer still holds the tab — divergence is the React-lane smoking gun.
// Dependencies stay [tabId, paneId] only, so prop churn never fakes an
// unmount; isActive rides a ref for the same reason.
const PaneTabPanelUnmountProbe = ({
  tabId,
  paneId,
  isActive,
}: {
  tabId: string
  paneId: string
  isActive: boolean
}) => {
  const activeRef = useRef(isActive)
  useEffect(() => {
    activeRef.current = isActive
  })
  useEffect(
    () => () =>
      recordPanelUnmountForForensics({ tabId, paneId, activeAtUnmount: activeRef.current }),
    [tabId, paneId],
  )
  return null
}

const PaneViewView = ({
  column,
  pane,
  providers,
  language,
  systemPrompt,
  modelPromptRules = [],
  codexChatSettings,
  crossProviderSkillReuseEnabled,
  musicAlbumCoverEnabled,
  weatherCity,
  gitAgentModel,
  brainstormRequestModel,
  availableQuickToolModels,
  localModelEntries,
  modelPickerCustomization,
  autoUrgeEnabled,
  autoUrgeProfiles = [],
  autoUrgeMessage,
  autoUrgeSuccessKeyword,
  autoCompactEnabled,
  autoCompactThresholdPercent,
  globalUrgeActive,
  globalUrgeProfileId,
  repeatLoopEnabled = false,
  wakeTimerEnabled = false,
  resolveDefaultReasoningEffort,
  defaultAdminAccess = false,
  onSetAutoUrgeEnabled,
  onAddTab,
  onSplitPane,
  onSplitMoveTab,
  onCloseTab,
  onMoveTab,
  onReorderTab,
  onSetActiveTab,
  getSubagentChildTabs = () => [],
  onNavigateToCard = () => undefined,
  onActivatePane,
  onChangeCardModel,
  onChangeCardReasoningEffort,
  onToggleCardPlanMode,
  onToggleCardThinking,
  onToggleCardCollapsed,
  onMarkCardRead,
  onChangeCardDraft,
  onChangeCardStickyNote,
  stickyNoteArchivedContent,
  stickyNoteArchivedViewState,
  automationBoardActions,
  automationBoardWorkspace,
  onPatchCard,
  onChangeCardTitle,
  onSendMessage,
  onStopMessage,
  onCancelQueuedSends,
  onChangeQueuedSend,
  onSendNextQueuedNow,
  onCancelWakeTimerBatch,
  onWakeTimerBatchNow,
  onManualRecoverStream,
  onForkConversation,
  onContinueLoopRun,
  onOpenFile,
  onOpenAgentSession,
  cardRecoveryStatuses,
  queuedSendSummaries,
}: PaneViewProps) => {
  const text = getLocaleText(language)
  const tabTitleLabels = { fallbackTitle: text.newChat, pendingWakeTitle: text.wakeTimerPendingStatus }
  const tabStripRef = useRef<HTMLDivElement | null>(null)
  const paneContentRef = useRef<HTMLDivElement | null>(null)
  const [tabDropHint, setTabDropHint] = useState<{ tabId: string; placement: DropPlacement } | null>(null)
  const [contentDropEdge, setContentDropEdge] = useState<DropEdge | null>(null)
  const tabSizingRef = useRef<'fit' | 'shrink'>('fit')
  const dragHintExpiryRef = useRef<number | null>(null)
  const tabStripRefCallback = useCallback((el: HTMLDivElement | null) => {
    tabStripRef.current = el
    if (el) el.dataset.sizing = tabSizingRef.current
  }, [])
  const [composerFocusRequest, setComposerFocusRequest] = useState(0)

  // Keyboard tab shortcuts (Ctrl+T / Ctrl+Tab) live in App and cannot reach
  // this pane-local counter directly; they dispatch an app-wide focus request
  // event instead (investigation §4.3).
  useEffect(() => {
    const handleComposerFocusRequest = (event: Event) => {
      const detail = (event as CustomEvent<ComposerFocusRequestDetail>).detail
      if (detail?.paneId !== pane.id) {
        return
      }
      setComposerFocusRequest((current) => current + 1)
    }

    window.addEventListener(composerFocusRequestEventName, handleComposerFocusRequest)
    return () => {
      window.removeEventListener(composerFocusRequestEventName, handleComposerFocusRequest)
    }
  }, [pane.id])

  // A stale compositor hit-test surface can misroute tab-strip pointerdowns to
  // unrelated subtrees, leaving tabs impossible to activate or close from the
  // user's side (investigation §3.6/F8). Watch at document capture — misrouted
  // events never bubble through this pane — and route manually only when the
  // pure decision core confirms coordinates + layout truth against the target.
  const tabRescueActionsRef = useRef<{
    activate: (tabId: string) => void
    close: (tabId: string) => void
  }>({ activate: () => {}, close: () => {} })

  useEffect(() => {
    const handleMisroutedTabPointerDown = (event: globalThis.PointerEvent) => {
      if (event.button !== 0) {
        return
      }

      const strip = tabStripRef.current
      if (!strip) {
        return
      }

      const point = { x: event.clientX, y: event.clientY }
      if (!isPointerWithinRect(point, strip.getBoundingClientRect())) {
        return
      }

      const target = event.target
      const tabs = [...strip.querySelectorAll<HTMLButtonElement>('button[data-pane-tab-id]')].map(
        (button) => ({
          tabId: button.dataset.paneTabId ?? '',
          rect: button.getBoundingClientRect(),
          ownsEventTarget: target instanceof Node && button.contains(target),
          ownsElement: (element: Element) => button.contains(element),
          ownsCloseElement: (element: Element) =>
            button.querySelector('.pane-tab-close')?.contains(element) ?? false,
        }),
      )

      const decision = decideMisroutedTabPointerRescue(point, tabs, () =>
        document.elementFromPoint(point.x, point.y),
      )
      if (decision.kind === 'activate') {
        notifyForensicsRescueEvent('tab-rescue')
        tabRescueActionsRef.current.activate(decision.tabId)
      } else if (decision.kind === 'close') {
        notifyForensicsRescueEvent('tab-rescue')
        tabRescueActionsRef.current.close(decision.tabId)
      }
    }

    document.addEventListener('pointerdown', handleMisroutedTabPointerDown, true)
    return () => {
      document.removeEventListener('pointerdown', handleMisroutedTabPointerDown, true)
    }
  }, [])

  // Tab strip wheel scrolling lives on the same misroute-proof footing as the
  // pointerdown rescue above: a React onWheel handler needs the event target
  // to bubble through this pane, so a stale compositor hit-test surface that
  // routes the wheel elsewhere makes an overflowing tab bar impossible to
  // scroll. Watch at document capture with a non-passive listener (React
  // registers root wheel listeners passive, so its preventDefault never
  // worked) and decide purely from pointer geometry + layout truth.
  useEffect(() => {
    const handleTabStripWheel = (event: globalThis.WheelEvent) => {
      const strip = tabStripRef.current
      const bar = strip?.parentElement
      if (!strip || !bar) {
        return
      }

      const point = { x: event.clientX, y: event.clientY }
      const decision = decideTabStripWheelScroll(
        point,
        { deltaX: event.deltaX, deltaY: event.deltaY },
        {
          rect: bar.getBoundingClientRect(),
          scrollLeft: strip.scrollLeft,
          scrollWidth: strip.scrollWidth,
          clientWidth: strip.clientWidth,
        },
        () => {
          const hit = document.elementFromPoint(point.x, point.y)
          return hit !== null && bar.contains(hit)
        },
      )

      if (decision.kind !== 'scroll') {
        return
      }

      strip.scrollLeft = decision.nextScrollLeft
      event.preventDefault()
      event.stopPropagation()
    }

    document.addEventListener('wheel', handleTabStripWheel, { capture: true, passive: false })
    return () => {
      document.removeEventListener('wheel', handleTabStripWheel, { capture: true })
    }
  }, [])

  const [contextMenu, setContextMenu] = useState<{
    tabId: string; x: number; y: number; editingTitle?: string
  } | null>(null)
  const contextMenuRef = useRef<HTMLDivElement | null>(null)
  const contextCard = contextMenu && column.cards[contextMenu.tabId]
  const activeCard = pane.activeTabId ? column.cards[pane.activeTabId] : undefined
  const activeTabMounted = pane.activeTabId ? pane.tabs.includes(pane.activeTabId) : false
  // 项目栏头「收起对方开的会话」：只影响 tab 条显示，卡片仍全部挂载照常跑。
  const remoteTabsHidden = useRemoteTabsHidden(column.id)
  const visibleStripTabIds = useMemo(
    () => resolveVisiblePaneTabIds(pane.tabs, pane.activeTabId, column.cards, remoteTabsHidden),
    [pane.tabs, pane.activeTabId, column.cards, remoteTabsHidden],
  )

  // Stable key that only changes when tab titles change, not on every card mutation.
  // Prevents tabSizing from flickering during streaming.
  const tabTitleKey = useMemo(
    () =>
      pane.tabs
        .map((id) => {
          const card = column.cards[id]
          const pendingWake = (card?.wakeTimerQueuedSends?.length ?? 0) > 0 ? '1' : '0'
          return `${card?.toolTabTitle ?? card?.title ?? ''}${pendingWake}`
        })
        .join('\0'),
    [pane.tabs, column.cards],
  )

  useEffect(() => {
    const strip = tabStripRef.current
    if (!strip) {
      return
    }

    const activeTab = strip.querySelector<HTMLElement>('.pane-tab.is-active')
    if (!activeTab) {
      return
    }

    const nextScrollLeft = (() => {
      const visibleLeft = strip.scrollLeft
      const visibleRight = visibleLeft + strip.clientWidth
      const tabLeft = activeTab.offsetLeft
      const tabRight = tabLeft + activeTab.offsetWidth

      if (tabLeft < visibleLeft) {
        return tabLeft
      }

      if (tabRight > visibleRight) {
        return tabRight - strip.clientWidth
      }

      return null
    })()

    if (nextScrollLeft !== null) {
      strip.scrollTo({ left: nextScrollLeft, behavior: 'auto' })
    }
  }, [pane.activeTabId, pane.tabs])

  useLayoutEffect(() => {
    const strip = tabStripRef.current
    if (!strip) {
      return
    }

    const updateSizing = () => {
      const tabCount = strip.querySelectorAll('.pane-tab').length
      if (tabCount === 0) {
        if (tabSizingRef.current !== 'fit') {
          tabSizingRef.current = 'fit'
          strip.dataset.sizing = 'fit'
        }
        return
      }

      // Use a fixed per-tab width estimate (min-width in fit mode) to avoid
      // oscillation: reading scrollWidth while in 'shrink' mode yields smaller
      // values, which would flip back to 'fit', triggering an infinite loop.
      const fitWidth = tabCount * 120
      const next = fitWidth <= strip.clientWidth ? 'fit' : 'shrink'
      if (tabSizingRef.current !== next) {
        tabSizingRef.current = next
        strip.dataset.sizing = next
      }
    }

    updateSizing()

    const resizeObserver = new ResizeObserver(() => updateSizing())
    resizeObserver.observe(strip)

    return () => resizeObserver.disconnect()
  }, [pane.tabs, pane.activeTabId, tabTitleKey, visibleStripTabIds])

  useLayoutEffect(() => {
    if (!pane.activeTabId || !activeTabMounted) {
      return
    }

    const frameHandles: number[] = []
    const timeoutHandles: number[] = []
    let shouldKeepSyncing = true
    let lastAppliedScrollTop: number | null = null
    const content = paneContentRef.current
    const stopOnScrollUp = (event: WheelEvent) => {
      if (event.deltaY < 0 && !event.ctrlKey && event.target instanceof Element &&
          event.target.closest('.pane-tab-panel.is-active .message-list')) {
        shouldKeepSyncing = false
      }
    }

    const syncActiveMessageListToBottom = () => {
      if (!shouldKeepSyncing) {
        return false
      }

      const activeMessageList = paneContentRef.current?.querySelector<HTMLElement>('.pane-tab-panel.is-active .message-list')
      if (!activeMessageList) {
        return false
      }

      // A snippet restore already chose its message in the child layout effect. Stop the
      // entire 720 ms pinning sequence, not just the first scroll (deep-session-history-search).
      if (activeMessageList.hasAttribute('data-history-jump')) {
        shouldKeepSyncing = false
        return false
      }

      if (
        lastAppliedScrollTop !== null &&
        Math.abs(activeMessageList.scrollTop - lastAppliedScrollTop) > 1
      ) {
        shouldKeepSyncing = false
        return false
      }

      syncMessageListElementToBottom(activeMessageList)
      // At 125% zoom a reflow alone moved the list by 0.8 CSS px. Keep that
      // tolerance for layout, but let a wheel gesture cancel even before scroll fires.
      lastAppliedScrollTop = activeMessageList.scrollTop
      return true
    }

    const detachWheel = () => content?.removeEventListener('wheel', stopOnScrollUp, true)
    const scheduleFrame = (final = false) => {
      frameHandles.push(window.requestAnimationFrame(() => {
        syncActiveMessageListToBottom()
        if (final) detachWheel()
      }))
    }

    content?.addEventListener('wheel', stopOnScrollUp, { passive: true, capture: true })
    syncActiveMessageListToBottom()
    scheduleFrame()

    for (const delayMs of [60, 180, 360, 720]) {
      timeoutHandles.push(
        window.setTimeout(() => {
          if (syncActiveMessageListToBottom()) {
            scheduleFrame(delayMs === 720)
          } else if (delayMs === 720) {
            detachWheel()
          }
        }, delayMs),
      )
    }

    return () => {
      detachWheel()
      for (const frameHandle of frameHandles) {
        window.cancelAnimationFrame(frameHandle)
      }
      for (const timeoutHandle of timeoutHandles) {
        window.clearTimeout(timeoutHandle)
      }
    }
  }, [activeTabMounted, pane.activeTabId])

  const clearDragHintExpiry = useCallback(() => {
    if (dragHintExpiryRef.current === null) {
      return
    }

    window.clearTimeout(dragHintExpiryRef.current)
    dragHintExpiryRef.current = null
  }, [])

  const clearHints = useCallback(() => {
    clearDragHintExpiry()
    setTabDropHint(null)
    setContentDropEdge(null)
  }, [clearDragHintExpiry, setContentDropEdge, setTabDropHint])

  const scheduleDragHintExpiry = useCallback(() => {
    clearDragHintExpiry()
    const arm = () => {
      dragHintExpiryRef.current = window.setTimeout(() => {
        dragHintExpiryRef.current = null
        setTabDropHint(null)
        setContentDropEdge(null)
        // Stale hints may be cleared, but the shared drag payload must
        // survive a drag that is still in flight — dragover handlers cannot
        // read dataTransfer mid-drag, so releasing it would silently kill
        // every remaining drop target. Re-arm so a drag that later dies
        // without dragend/drop (pitfall 132) still gets cleaned up.
        if (!releaseDragPayloadIfStale(Date.now())) {
          arm()
        }
      }, dragHintExpiryMs)
    }
    arm()
  }, [clearDragHintExpiry, setContentDropEdge, setTabDropHint])

  useEffect(() => () => clearDragHintExpiry(), [clearDragHintExpiry])

  useEffect(() => {
    if (!tabDropHint && !contentDropEdge) {
      return
    }

    const clearActiveDragState = () => {
      clearDragPayload()
      clearHints()
    }

    window.addEventListener('dragend', clearActiveDragState)
    window.addEventListener('drop', clearActiveDragState)
    window.addEventListener('blur', clearActiveDragState)

    return () => {
      window.removeEventListener('dragend', clearActiveDragState)
      window.removeEventListener('drop', clearActiveDragState)
      window.removeEventListener('blur', clearActiveDragState)
    }
  }, [clearHints, contentDropEdge, tabDropHint])

  const moveIntoPane = (
    sourceColumnId: string,
    sourcePaneId: string,
    tabId: string,
    index?: number,
  ) => {
    if (sourceColumnId === column.id && sourcePaneId === pane.id) {
      onReorderTab(pane.id, tabId, index ?? pane.tabs.length)
      return
    }

    onMoveTab(sourceColumnId, sourcePaneId, tabId, column.id, pane.id, index)
  }

  const cancelPendingTabSwitch = () => {
    if (pendingTabSwitchRef.current === null) {
      return
    }

    window.clearTimeout(pendingTabSwitchRef.current)
    pendingTabSwitchRef.current = null
  }

  /**
   * 把为了亮出看板泳道而让位的那个 tab 切回来。
   *
   * 晚一帧再判断是刻意的：`drop` 先于 `dragend` 派发，而 drop 里的 dispatch 要等
   * React 提交完这次渲染，本函数闭包里的 `pane` 可能还是吸收发生之前那份。用
   * `paneStateRef` 读提交后的真实 tabs，才能区分「拖拽半途取消，该切回去」和
   * 「已经被看板吸收，切回去就是切到一个不存在的 tab」。
   */
  const restoreViewAfterBoardReveal = () => {
    const restoreTabId = boardRevealRestoreRef.current
    boardRevealRestoreRef.current = null
    if (!restoreTabId) {
      return
    }

    window.requestAnimationFrame(() => {
      const current = paneStateRef.current
      if (current.tabs.includes(restoreTabId) && current.activeTabId !== restoreTabId) {
        onSetActiveTab(current.id, restoreTabId)
      }
    })
  }

  const handleTabDragStart = (tabId: string) => (event: DragEvent<HTMLButtonElement>) => {
    const card = column.cards[tabId]
    if (!card) {
      event.preventDefault()
      return
    }

    cancelPendingTabSwitch()

    // 拖动期间 pane 必须显示得出落点，否则「把 chat tab 拖进本 pane 的自动化看板
    // 泳道」永远做不到：落点要么被自己这一拖切没了，要么（拖的就是当前视图时）
    // 从一开始就没露出来。两种判据都在 decideDragStartViewSwap 里。
    const gesture = tabPointerDownRef.current
    const { activateTabId, restoreOnDragEndTabId } = decideDragStartViewSwap({
      draggedTabId: tabId,
      gesture: gesture
        ? { tabId: gesture.tabId, activeTabIdAtPointerDown: gesture.activeTabIdAtPointerDown }
        : null,
      currentActiveTabId: pane.activeTabId,
      paneTabIds: pane.tabs,
      boardTabIds: pane.tabs.filter((paneTabId) =>
        Boolean(getAutomationBoard(column.cards[paneTabId])),
      ),
    })
    if (activateTabId) {
      // 只有「为了亮出看板而让位」需要还原：撤回手势自己造成的切换本来就是回到
      // 用户原本在看的东西，再还原一次等于把它又切走。
      boardRevealRestoreRef.current = restoreOnDragEndTabId
      onSetActiveTab(pane.id, activateTabId)
    }

    if (gesture && gesture.tabId === tabId) {
      // dragstart 的原生阈值（~5px）比这里的 12px 判定更早，标记 dragging 以免
      // 拖完之后 pointerup/click 兜底再把视图切走一次。
      tabPointerDownRef.current = { ...gesture, dragging: true }
      suppressNextTabClickRef.current = tabId
    }

    writeDragPayload(event, { type: 'tab', columnId: column.id, paneId: pane.id, tabId })
  }

  const handleTabDrop = (targetTabId: string) => (event: DragEvent<HTMLElement>) => {
    const payload = readDragPayload(event)
    if (
      payload?.type !== 'tab' &&
      !(payload?.type === 'automation-board-item' && payload.columnId === column.id)
    ) {
      return
    }

    event.preventDefault()
    event.stopPropagation()
    const targetIndex = pane.tabs.findIndex((tabId) => tabId === targetTabId)
    const placement = getHorizontalPlacement(event)
    const index = placement === 'before' ? targetIndex : targetIndex + 1

    if (payload.type === 'automation-board-item') {
      automationBoardActions?.popOutItem(column.id, payload.boardCardId, payload.cardId, pane.id, index)
    } else {
      moveIntoPane(payload.columnId, payload.paneId, payload.tabId, index)
    }

    clearDragPayload()
    clearHints()
  }

  const pendingTabSwitchRef = useRef<number | null>(null)
  const tabPointerDownRef = useRef<{
    tabId: string
    pointerId: number
    x: number
    y: number
    dragging: boolean
    activeTabIdAtPointerDown: string | null
  } | null>(null)
  const suppressNextTabClickRef = useRef<string | null>(null)
  // 为了亮出看板泳道而临时切走的那个 tab。松手时如果它还在本 pane 里（没被看板
  // 吸收掉），必须切回去 —— 否则每一次半途取消的拖拽都会偷换用户的视图。
  const boardRevealRestoreRef = useRef<string | null>(null)
  // 提交后的 pane 快照，供 dragend 的还原判断使用（详见 restoreViewAfterBoardReveal）。
  // 必须走 layout effect 而不是渲染期赋值：渲染期改 ref 会被 react-hooks/refs 拦下，
  // 而 rAF 回调总在 layout effect 之后跑，拿到的仍是最新那一份。
  const paneStateRef = useRef(pane)
  useLayoutEffect(() => {
    paneStateRef.current = pane
  }, [pane])

  const activateTab = (tabId: string) => {
    if (pane.activeTabId === tabId) {
      // Re-clicking the already-active tab is the user's natural recovery
      // gesture when the composer looks dead (stale hit-test surfaces);
      // re-request composer focus instead of silently doing nothing.
      requestComposerFocus(tabId)
      return
    }

    cancelPendingTabSwitch()

    // 自动化复现不出用户报的数秒卡顿（真实档案 + 真实窗口实测只有 120ms），
    // 所以每条切换路径各自留证：慢到可感就自动 dump，下次带着数字定位。
    // 注意 activateTab **不是**唯一收口 —— 新建 tab 和 Ctrl+Tab 各走各的，
    // 见 TabSwitchSource 的说明；它们的探针分别在 createTab 和 App.tsx 里。
    measureTabSwitchForForensics({
      source: 'activate',
      fromTabId: pane.activeTabId,
      toTabId: tabId,
      fromDraftLength: (column.cards[pane.activeTabId ?? '']?.draft ?? '').length,
      streamingCardCount: Object.values(column.cards).filter(
        (card) => card.status === 'streaming',
      ).length,
    })

    const autoReadCardId = getAutoReadCardId(column.cards[tabId], true)
    onSetActiveTab(pane.id, tabId)
    if (autoReadCardId) {
      onMarkCardRead(autoReadCardId)
    }
    requestComposerFocus(tabId)
  }

  const schedulePointerDownTabActivation = (tabId: string) => {
    cancelPendingTabSwitch()
    pendingTabSwitchRef.current = window.setTimeout(() => {
      pendingTabSwitchRef.current = null
      activateTab(tabId)
    }, tabPointerDownFallbackDelayMs)
  }

  const requestComposerFocus = (tabId: string) => {
    // The rescue reads tab ids from the live DOM but runs the previous
    // render's closure: in the one-frame window after a new tab mounts, its
    // card is not in this cards map yet — never dereference it.
    const card = column.cards[tabId]
    const decision = decideComposerFocusRequest({
      cardPresent: card != null,
      cardUsesComposer: card != null && cardUsesComposer(card),
    })
    if (decision === 'bump') {
      setComposerFocusRequest((current) => current + 1)
    }
  }

  // Keep the document-capture tab rescue pointed at this render's handlers
  // without re-registering the listener on every render. Rescued actions must
  // also activate the pane: the native click would have done it via the
  // section's onMouseDownCapture, but a misrouted event travelled through a
  // different React subtree — without this, global shortcuts (Ctrl+W/T) keep
  // targeting the previously active pane while this pane looks active.
  useEffect(() => {
    tabRescueActionsRef.current = {
      activate: (tabId: string) => {
        onActivatePane(pane.id)
        activateTab(tabId)
      },
      close: (tabId: string) => {
        onActivatePane(pane.id)
        onCloseTab(pane.id, tabId)
      },
    }
  })

  // 症状：用户报"在新开的会话里输入点东西再切走，窗口卡好几秒"。
  // 根因：2026-08-11 尚未定位，但探针有盲区 —— 新建 tab 走 onAddTab → reducer
  //   addTab，**完全不经过 activateTab**，所以此前这条路径一条记录都不会留；
  //   而 addTab 会换掉 column.cards 引用（setActiveTab 不会），是开销完全不同的一条路。
  // 为什么测量必须在 onAddTab 之前起跳：新卡是空的、挂载几乎零成本，贵的是旧卡
  //   unmount + 全局 memo 失效，只包住 onAddTab 这个调用本身量到的是 0。
  const createTab = () => {
    measureTabSwitchForForensics({
      source: 'create',
      fromTabId: pane.activeTabId,
      // 新卡 id 由 reducer 现场生成，此刻还不存在。
      toTabId: null,
      fromDraftLength: (column.cards[pane.activeTabId ?? '']?.draft ?? '').length,
      streamingCardCount: Object.values(column.cards).filter(
        (card) => card.status === 'streaming',
      ).length,
    })

    onAddTab(pane.id)
    setComposerFocusRequest((current) => current + 1)
  }

  const handleAddTab = () => {
    createTab()
  }

  const handleTabBarDoubleClick = (event: MouseEvent<HTMLDivElement>) => {
    if (event.button !== 0 || isTabChromeActionTarget(event.target)) {
      return
    }

    event.preventDefault()
    createTab()
  }

  const handleTabPointerDown = (tabId: string) => (event: PointerEvent<HTMLButtonElement>) => {
    if (event.button !== 0 || isTabCloseTarget(event.target)) {
      return
    }

    // The stale-suppress reset must precede the coordinate guard: a rejected
    // pointerdown that skipped it would let a stranded suppress (touch-drag
    // cancel paths) eat the next legitimate click.
    suppressNextTabClickRef.current = null

    // A stale-routed pointerdown can name this tab as target while its real
    // coordinates sit on a different surface; scheduling the 80ms fallback
    // from such an event phantom-activates a tab the user never touched
    // (investigation §3.5). Only coordinate-confirmed pointerdowns count.
    if (
      !isPointerWithinRect(
        { x: event.clientX, y: event.clientY },
        event.currentTarget.getBoundingClientRect(),
      )
    ) {
      return
    }
    tabPointerDownRef.current = {
      tabId,
      pointerId: event.pointerId,
      x: event.clientX,
      y: event.clientY,
      dragging: false,
      activeTabIdAtPointerDown: pane.activeTabId,
    }
    schedulePointerDownTabActivation(tabId)
  }

  const handleTabPointerMove = (event: PointerEvent<HTMLButtonElement>) => {
    const pointerDown = tabPointerDownRef.current
    if (!pointerDown || pointerDown.pointerId !== event.pointerId) {
      return
    }

    const deltaX = Math.abs(event.clientX - pointerDown.x)
    const deltaY = Math.abs(event.clientY - pointerDown.y)
    if (deltaX > 12 || deltaY > 12) {
      tabPointerDownRef.current = { ...pointerDown, dragging: true }
      suppressNextTabClickRef.current = pointerDown.tabId
      cancelPendingTabSwitch()
    }
  }

  const handleTabPointerCancel = (event: PointerEvent<HTMLButtonElement>) => {
    const pointerDown = tabPointerDownRef.current
    if (pointerDown?.pointerId === event.pointerId) {
      if (pointerDown.dragging) {
        suppressNextTabClickRef.current = pointerDown.tabId
      }
      tabPointerDownRef.current = null
      cancelPendingTabSwitch()
    }
  }

  const handleTabPointerUp = (tabId: string) => (event: PointerEvent<HTMLButtonElement>) => {
    const pointerDown = tabPointerDownRef.current
    if (!pointerDown || pointerDown.pointerId !== event.pointerId) {
      return
    }

    tabPointerDownRef.current = null
    if (pointerDown.tabId === tabId && !pointerDown.dragging) {
      cancelPendingTabSwitch()
      activateTab(tabId)
      suppressNextTabClickRef.current = tabId
    }
  }

  const handleTabClick = (tabId: string) => (event: MouseEvent<HTMLButtonElement>) => {
    if (event.button !== 0 || isTabCloseTarget(event.target)) {
      return
    }

    // Same phantom guard as pointerdown: a stale surface that misroutes both
    // halves of a click delivers a click whose coordinates sit elsewhere, and
    // acting on it would override the capture rescue's correct routing.
    // Keyboard-synthesized clicks (Enter on the focused tab) carry detail 0
    // and no meaningful coordinates — they always pass.
    if (
      event.detail > 0 &&
      !isPointerWithinRect(
        { x: event.clientX, y: event.clientY },
        event.currentTarget.getBoundingClientRect(),
      )
    ) {
      return
    }

    if (suppressNextTabClickRef.current === tabId) {
      suppressNextTabClickRef.current = null
      return
    }

    activateTab(tabId)
  }

  const handleTabMouseDown = () => (event: MouseEvent<HTMLButtonElement>) => {
    // Never preventDefault a left mousedown here: starting a drag is part of
    // mousedown's default action, so cancelling it kills dragstart on this
    // draggable tab in every browser. The button briefly taking native focus
    // is fine — activateTab always re-requests composer focus and the
    // verify+retry driver moves focus onto the textarea unconditionally.
    if (event.button !== 1) {
      return
    }

    event.preventDefault()
  }

  const handleTabAuxClick = (tabId: string) => (event: MouseEvent<HTMLButtonElement>) => {
    if (event.button !== 1) {
      return
    }

    // 固定的 tab 不响应中键关闭（没有关闭按钮就不该被误关）。
    if (isPaneTabPinned(tabId, pane.tabs, column.cards)) {
      return
    }

    // Middle-click close is destructive; never act on a phantom-routed event
    // whose coordinates disagree with this button (investigation §3.5).
    if (
      !isPointerWithinRect(
        { x: event.clientX, y: event.clientY },
        event.currentTarget.getBoundingClientRect(),
      )
    ) {
      return
    }

    event.preventDefault()
    event.stopPropagation()
    onCloseTab(pane.id, tabId)
  }

  const handleContentDrop = (event: DragEvent<HTMLDivElement>) => {
    const payload = readDragPayload(event)
    if (payload?.type === 'automation-board-item') {
      if (payload.columnId !== column.id) {
        return
      }

      event.preventDefault()
      const boardDropEdge = getPaneEdge(event) ?? contentDropEdge

      // Split first, then pop the item into the brand-new pane. The pane is
      // created with no tabs, so `onSplitPane` must be called without a tabId
      // and the item lands in it by id afterwards.
      if (boardDropEdge) {
        const newPaneId = crypto.randomUUID()
        const { direction, placement } = edgeToSplit(boardDropEdge)
        onSplitPane(pane.id, direction, placement, undefined, newPaneId)
        automationBoardActions?.popOutItem(
          column.id,
          payload.boardCardId,
          payload.cardId,
          newPaneId,
        )
      } else {
        automationBoardActions?.popOutItem(column.id, payload.boardCardId, payload.cardId, pane.id)
      }

      clearDragPayload()
      clearHints()
      return
    }

    if (payload?.type !== 'tab') {
      return
    }

    if (payload.columnId === column.id && payload.paneId === pane.id && pane.tabs.length <= 1) {
      clearDragPayload()
      clearHints()
      return
    }

    event.preventDefault()
    const dropEdge = getPaneEdge(event) ?? contentDropEdge

    if (dropEdge) {
      const newPaneId = crypto.randomUUID()
      const { direction, placement } = edgeToSplit(dropEdge)

      if (payload.columnId === column.id && payload.paneId === pane.id) {
        onSplitPane(pane.id, direction, placement, payload.tabId, newPaneId)
      } else if (payload.columnId === column.id) {
        onSplitMoveTab(payload.paneId, pane.id, payload.tabId, direction, placement, newPaneId)
      } else {
        onSplitPane(pane.id, direction, placement, undefined, newPaneId)
        onMoveTab(payload.columnId, payload.paneId, payload.tabId, column.id, newPaneId)
      }
    } else {
      moveIntoPane(payload.columnId, payload.paneId, payload.tabId)
    }

    clearDragPayload()
    clearHints()
  }

  useLayoutEffect(() => {
    const menu = contextMenuRef.current
    if (!contextMenu || !menu) return
    const position = () => {
      const { width, height } = menu.getBoundingClientRect()
      const { left, top } = clampFilePathContextMenuPosition({
        x: contextMenu.x, y: contextMenu.y, width, height,
        viewportWidth: window.innerWidth, viewportHeight: window.innerHeight,
      })
      menu.style.left = `${left}px`
      menu.style.top = `${top}px`
    }
    position()
    window.addEventListener('resize', position)
    return () => window.removeEventListener('resize', position)
  }, [contextMenu])

  // 编辑时交给输入框 blur 提交；mousedown 先卸载它会吞掉点击外部的改名。
  useEffect(() => {
    if (!contextMenu || contextMenu.editingTitle !== undefined) return
    const handleClick = (event: globalThis.MouseEvent) => {
      if (contextMenuRef.current && !contextMenuRef.current.contains(event.target as Node)) {
        setContextMenu(null)
      }
    }
    const handleKey = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape') setContextMenu(null)
    }
    window.addEventListener('mousedown', handleClick)
    window.addEventListener('keydown', handleKey)
    return () => {
      window.removeEventListener('mousedown', handleClick)
      window.removeEventListener('keydown', handleKey)
    }
  }, [contextMenu])

  const handleTabContextMenu = (tabId: string) => (event: MouseEvent<HTMLButtonElement>) => {
    event.preventDefault()
    event.stopPropagation()
    const tab = event.currentTarget.getBoundingClientRect()
    setContextMenu({ tabId, x: event.clientX || tab.left, y: tab.bottom })
  }

  const contextMenuActions = contextMenu
    ? (() => {
        const {
          others: otherTabsAll,
          toTheLeft: tabsBeforeAll,
          toTheRight: tabsAfterAll,
        } = resolvePaneTabCloseTargets(visibleStripTabIds, contextMenu.tabId)
        // 固定的 tab 不参与任何关闭（含批量关闭其他/左侧/右侧）。
        const isPinnedTab = (id: string) => isPaneTabPinned(id, pane.tabs, column.cards)
        const contextTabPinned = isPinnedTab(contextMenu.tabId)
        const otherTabs = otherTabsAll.filter((id) => !isPinnedTab(id))
        const tabsBefore = tabsBeforeAll.filter((id) => !isPinnedTab(id))
        const tabsAfter = tabsAfterAll.filter((id) => !isPinnedTab(id))
        // 「收进看板」：拖回去的那条路要求泳道落点当场可见，这条不要求。判据与
        // 泳道选择见 resolveTabAbsorbTarget。
        const absorbTarget = automationBoardActions
          ? resolveTabAbsorbTarget({
              tabId: contextMenu.tabId,
              paneTabIds: pane.tabs,
              columnTabIds: getLayoutTabIds(column.layout),
              cards: column.cards,
            })
          : null
        return {
          absorbIntoBoard: absorbTarget
            ? () => {
                automationBoardActions?.absorbTab(
                  column.id,
                  absorbTarget.boardCardId,
                  { columnId: column.id, paneId: pane.id, tabId: contextMenu.tabId },
                  absorbTarget.lane,
                )
                setContextMenu(null)
              }
            : null,
          // 固定的 tab 没有关闭按钮、不响应中键，右键「关闭」就是它唯一的关法
          // （用户 2026-12-05：工具窗口默认固定，平时右键关）。批量关闭仍跳过它。
          close: () => {
            onCloseTab(pane.id, contextMenu.tabId)
            setContextMenu(null)
          },
          pinned: contextTabPinned,
          togglePin: () => {
            onPatchCard(contextMenu.tabId, {
              tabPinned: resolveTogglePinPatch(contextMenu.tabId, pane.tabs, column.cards),
            })
            setContextMenu(null)
          },
          closeOthers: otherTabs.length > 0
            ? () => {
                onCloseTab(pane.id, otherTabs)
                setContextMenu(null)
              }
            : null,
          closeLeft: tabsBefore.length > 0
            ? () => {
                onCloseTab(pane.id, tabsBefore)
                setContextMenu(null)
              }
            : null,
          closeRight: tabsAfter.length > 0
            ? () => {
                onCloseTab(pane.id, tabsAfter)
                setContextMenu(null)
              }
            : null,
          splitRight: () => {
            onSplitPane(pane.id, 'horizontal', 'after', contextMenu.tabId)
            setContextMenu(null)
          },
          splitDown: () => {
            onSplitPane(pane.id, 'vertical', 'after', contextMenu.tabId)
            setContextMenu(null)
          },
        }
      })()
    : null

  return (
    <section
      className="pane-view"
      onMouseDownCapture={() => onActivatePane(pane.id)}
      onFocusCapture={() => onActivatePane(pane.id)}
    >
      <div
        className="pane-tab-bar"
        onDoubleClick={handleTabBarDoubleClick}
        onDragOver={(event) => {
          const payload = readDragPayload(event)
          if (payload?.type === 'automation-board-item') {
            if (payload.columnId !== column.id) {
              return
            }
            event.preventDefault()
            setContentDropEdge(null)
            return
          }

          if (payload?.type !== 'tab') {
            return
          }

          event.preventDefault()
          setContentDropEdge(null)
        }}
        onDrop={(event) => {
          const payload = readDragPayload(event)
          if (payload?.type === 'automation-board-item') {
            if (payload.columnId !== column.id) {
              return
            }
            event.preventDefault()
            automationBoardActions?.popOutItem(column.id, payload.boardCardId, payload.cardId, pane.id)
            clearDragPayload()
            clearHints()
            return
          }

          if (payload?.type !== 'tab') {
            return
          }

          event.preventDefault()
          moveIntoPane(payload.columnId, payload.paneId, payload.tabId)
          clearDragPayload()
          clearHints()
        }}
      >
        <div
          ref={tabStripRefCallback}
          className="pane-tab-strip"
          onDragOver={(event) => {
            const payload = readDragPayload(event)
            if (payload?.type !== 'tab') {
              return
            }

            event.preventDefault()
            event.stopPropagation()
            setContentDropEdge(null)
          }}
          onDrop={(event) => {
            const payload = readDragPayload(event)
            if (payload?.type !== 'tab') {
              return
            }

            event.preventDefault()
            event.stopPropagation()
            moveIntoPane(payload.columnId, payload.paneId, payload.tabId)
            clearDragPayload()
            clearHints()
          }}
        >
          {visibleStripTabIds.map((tabId, index) => {
            const card = column.cards[tabId]
            if (!card) {
              return null
            }

            const tabTitle = resolvePaneTabTitle(card, tabTitleLabels)

            const isActive = tabId === pane.activeTabId
            // 看板 tab 的橙色是**派生**的：任何 running 道项或监工在跑就点亮。
            // 绝不能靠把看板卡片的 status 写成 'streaming' 来实现 —— 那会在磁盘上
            // 留一张没有 streamId 的假 streaming 卡，重启恢复会把它当中断会话
            // （AGENTS.md pitfall 113）。
            // 主回合已结束但子代理/后台 Workflow 还在跑：tab 也要保持运行态，
            // 与卡片的 is-subagents-running 同判据（按 messages 引用缓存，免得每次渲染扫全部 tab）。
            const isStreaming =
              card.status === 'streaming' ||
              (card.status === 'idle' && hasRunningSubagentsCached(card.messages)) ||
              (card.status === 'idle' && isAgentDeclaredPending(card)) ||
              automationBoardHasActiveRun(getAutomationBoard(card), column.cards)
            const isBeforeActive = visibleStripTabIds[index + 1] === pane.activeTabId
            const isTabPinned = isPaneTabPinned(tabId, pane.tabs, column.cards)
            const tabClassName = [
              'pane-tab',
              isActive ? 'is-active' : '',
              isStreaming ? 'is-streaming' : '',
              isBeforeActive ? 'is-before-active' : '',
              card.remoteDispatched === true ? 'is-remote-dispatched' : '',
              isTabPinned ? 'is-pinned' : '',
              tabDropHint?.tabId === tabId ? `drop-${tabDropHint.placement}` : '',
            ].filter(Boolean).join(' ')

            return (
              <button
                key={tabId}
                type="button"
                className={tabClassName}
                title={card.remoteDispatched === true ? `${tabTitle} · ${text.remoteDispatchedTabHint}` : tabTitle}
                data-pane-tab-id={tabId}
                draggable
                onClick={handleTabClick(tabId)}
                onPointerDown={handleTabPointerDown(tabId)}
                onPointerMove={handleTabPointerMove}
                onPointerUp={handleTabPointerUp(tabId)}
                onPointerCancel={handleTabPointerCancel}
                onMouseDown={handleTabMouseDown()}
                onAuxClick={handleTabAuxClick(tabId)}
                onContextMenu={handleTabContextMenu(tabId)}
                onDragStart={handleTabDragStart(tabId)}
                onDragEnd={() => {
                  suppressNextTabClickRef.current = null
                  restoreViewAfterBoardReveal()
                  clearDragPayload()
                  clearHints()
                }}
                onDragOver={(event) => {
                  const payload = readDragPayload(event)
                  if (payload?.type === 'automation-board-item') {
                    if (payload.columnId !== column.id) {
                      return
                    }
                    event.preventDefault()
                    event.stopPropagation()
                    setContentDropEdge(null)
                    setTabDropHint({ tabId, placement: getHorizontalPlacement(event) })
                    scheduleDragHintExpiry()
                    return
                  }

                  if (payload?.type !== 'tab') {
                    return
                  }

                  if (payload.columnId === column.id && payload.paneId === pane.id && payload.tabId === tabId) {
                    return
                  }

                  event.preventDefault()
                  event.stopPropagation()
                  setContentDropEdge(null)
                  setTabDropHint({ tabId, placement: getHorizontalPlacement(event) })
                  scheduleDragHintExpiry()
                }}
                onDragLeave={(event) => {
                  const nextTarget = event.relatedTarget
                  if (nextTarget instanceof Node && event.currentTarget.contains(nextTarget)) {
                    return
                  }
                  setTabDropHint((current) => (current?.tabId === tabId ? null : current))
                }}
                onDrop={handleTabDrop(tabId)}
              >
                {getPaneTabIcon(card)}
                {isTabPinned ? null : <span className="pane-tab-label">{tabTitle}</span>}
                {card.unread && !isActive ? <span className="pane-tab-status is-unread" /> : null}
                {isTabPinned ? null : <span
                  className="pane-tab-close"
                  role="button"
                  tabIndex={0}
                  onMouseDown={(event) => {
                    event.stopPropagation()
                  }}
                  onClick={(event) => {
                    event.stopPropagation()
                    // Destructive close must ignore phantom-routed clicks whose
                    // coordinates sit outside this control; keyboard-synthesized
                    // clicks (detail 0) pass — Enter/Space use onKeyDown anyway.
                    if (
                      event.detail > 0 &&
                      !isPointerWithinRect(
                        { x: event.clientX, y: event.clientY },
                        event.currentTarget.getBoundingClientRect(),
                      )
                    ) {
                      return
                    }
                    onCloseTab(pane.id, tabId)
                  }}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter' || event.key === ' ') {
                      event.preventDefault()
                      event.stopPropagation()
                      onCloseTab(pane.id, tabId)
                    }
                  }}
                >
                  <CloseIcon />
                </span>}
              </button>
            )
          })}
        </div>

        <div className="pane-tab-actions">
          <button
            type="button"
            className="pane-add-tab"
            aria-label={text.addChat}
            title={text.addChat}
            onClick={handleAddTab}
          >
            <PlusIcon />
          </button>
        </div>
        </div>

        <div
          ref={paneContentRef}
          className={`pane-content${contentDropEdge ? ` is-drop-${contentDropEdge}` : ''}`}
          onDragOverCapture={(event) => {
            const target = event.target
            if (!(target instanceof Element) || !target.closest('.automation-board-lane-body')) {
              return
            }

            // 症状：tab 穿过 pane 上沿进入自动化看板泳道后，蓝色分栏预览仍盖在上方。
            // 根因：泳道会 stopPropagation，pane 的冒泡 dragover 收不到“已进入内层落点”的信号。
            // 不能只等 dragend/超时：被看板吸收的源 tab 会立即卸载，原生 dragend 可能根本不到达。
            setTabDropHint(null)
            setContentDropEdge(null)
          }}
          onDragOver={(event) => {
            const payload = readDragPayload(event)
            if (payload?.type === 'automation-board-item') {
              if (payload.columnId !== column.id) {
                return
              }
              event.preventDefault()
              setContentDropEdge(getPaneEdge(event))
              scheduleDragHintExpiry()
              return
            }
          if (payload?.type !== 'tab') {
            return
          }

          if (payload.columnId === column.id && payload.paneId === pane.id && pane.tabs.length <= 1) {
            return
          }

          event.preventDefault()
          setTabDropHint(null)
          setContentDropEdge(getPaneEdge(event))
          scheduleDragHintExpiry()
        }}
        onDragLeave={(event) => {
          const nextTarget = event.relatedTarget
          if (nextTarget instanceof Node && event.currentTarget.contains(nextTarget)) {
            return
          }
          setContentDropEdge(null)
        }}
        onDrop={handleContentDrop}
      >
        {pane.tabs.map((tabId) => {
          const card = column.cards[tabId]
          if (!card) return null
          const isActive = tabId === pane.activeTabId
          const keepInactiveRuntime = !isActive && cardKeepsPaneRuntimeWhenInactive(card)
          const tabIndex = pane.tabs.indexOf(tabId)
          const leftTabId = tabIndex > 0 ? pane.tabs[tabIndex - 1] : undefined
          const leftCard = leftTabId ? column.cards[leftTabId] : undefined
          const leftWakeTimerTarget =
            leftCard && !MODEL_PICKER_HIDDEN_TOOL_MODELS.has(leftCard.model)
              ? { id: leftCard.id, title: leftCard.title }
              : null
          const wakeTimerTargetOptions = Object.values(column.cards)
            .filter((entry) => entry.id !== card.id && !MODEL_PICKER_HIDDEN_TOOL_MODELS.has(entry.model))
            .map((entry) => ({ id: entry.id, title: entry.title }))
          const workspaceWakeTimerAgentCount = wakeTimerTargetOptions.length
          // The board's props are bound here rather than inside ChatCard because
          // only this component holds the column (and therefore the card record,
          // workspacePath, and the pane a popped-out item should land in).
          const automationBoardProps: AutomationBoardCardProps | undefined =
            getAutomationBoard(card) &&
            automationBoardActions &&
            automationBoardWorkspace
              ? {
                  boardCardId: card.id,
                  columnId: column.id,
                  workspacePath: column.workspacePath,
                  language,
                  board: getAutomationBoard(card)!,
                  cards: column.cards,
                  templates: automationBoardWorkspace.templates,
                  defaultProvider: column.provider,
                  defaultAdminAccess,
                  defaultModel: column.model,
                  resolveDefaultReasoningEffort,
                  wakeTimerEnabled: wakeTimerEnabled === true,
                  repeatLoopEnabled: repeatLoopEnabled === true,
                  crossProviderSkillReuseEnabled,
                  onCreateItem: (lane, requirement, index, options) =>
                    automationBoardActions.createItem(
                      column.id,
                      card.id,
                      lane,
                      requirement,
                      index,
                      options,
                    ),
                  onMoveItem: (cardId, lane, index) =>
                    automationBoardActions.moveItem(column.id, card.id, cardId, lane, index),
                  onPopOutItem: (cardId) =>
                    automationBoardActions.popOutItem(column.id, card.id, cardId, pane.id),
                  onAbsorbTab: (source, lane, index) =>
                    automationBoardActions.absorbTab(column.id, card.id, source, lane, index),
                  onInstantiateTemplate: (templateId, lane, index) =>
                    automationBoardActions.instantiateTemplate(
                      column.id,
                      card.id,
                      templateId,
                      lane,
                      index,
                    ),
                  onDeleteItem: (cardId) =>
                    automationBoardActions.deleteItem(column.id, card.id, cardId),
                  onClearLane: (lane) =>
                    automationBoardActions.clearLane(column.id, card.id, lane),
                  onRunAllStandby: (cardIds) =>
                    automationBoardActions.runAllStandby(column.id, card.id, cardIds),
                  onSaveTemplate: (cardId) =>
                    automationBoardActions.saveTemplate(column.id, card.id, cardId),
                  onRenameTemplate: (templateId, name) =>
                    automationBoardActions.renameTemplate(column.workspacePath, templateId, name),
                  onDeleteTemplate: (templateId) =>
                    automationBoardActions.deleteTemplate(column.workspacePath, templateId),
                  onStopItem: (cardId) => automationBoardActions.stopItem(cardId),
                  onSendToItem: (cardId, message) =>
                    automationBoardActions.sendToItem(column.id, cardId, message),
                  onPatchItemCard: (cardId, patch) =>
                    automationBoardActions.patchItemCard(column.id, cardId, patch),
                  onUpdateTemplate: (templateId, patch) =>
                    automationBoardActions.updateTemplate(column.workspacePath, templateId, patch),
                  onRunTemplateNow: (templateId) =>
                    automationBoardActions.runTemplateNow(column.id, card.id, templateId),
                  onSetLaneWidths: (widths) =>
                    automationBoardActions.setLaneWidths(column.id, card.id, widths),
                  onSetComposeDefaults: (patch) =>
                    automationBoardActions.setComposeDefaults(column.id, card.id, patch),
                  onSetComposerDraft: (draft, source) =>
                    automationBoardActions.setComposerDraft(column.id, card.id, draft, source),
                  draftAttachments: card.draftAttachments,
                  onSetDraftAttachments: (attachments) =>
                    automationBoardActions.patchItemCard(column.id, card.id, {
                      draftAttachments: attachments,
                    }),
                }
              : undefined
          return (
            <div
              key={tabId}
              className={`pane-tab-panel${isActive ? ' is-active' : ''}`}
              data-pane-tab-panel-id={tabId}
              hidden={!isActive}
            >
              <PaneTabPanelUnmountProbe tabId={tabId} paneId={pane.id} isActive={isActive} />
              {isActive || keepInactiveRuntime ? (
                <ChatCard
                  card={card}
                  providerReady={!isProviderStatusExplicitlyUnavailable(
                    resolveCardProviderStatus(card, localModelEntries, providers[card.provider]),
                  )}
                  workspacePath={column.workspacePath}
                  language={language}
                  systemPrompt={systemPrompt}
                  modelPromptRules={modelPromptRules}
                  codexChatSettings={codexChatSettings}
                  crossProviderSkillReuseEnabled={crossProviderSkillReuseEnabled}
                  musicAlbumCoverEnabled={musicAlbumCoverEnabled}
                  weatherCity={weatherCity}
                  gitAgentModel={gitAgentModel}
                  brainstormRequestModel={brainstormRequestModel}
                  availableQuickToolModels={availableQuickToolModels}
                  localModelEntries={localModelEntries}
                  modelPickerCustomization={modelPickerCustomization}
                  autoUrgeEnabled={autoUrgeEnabled}
                  autoUrgeProfiles={autoUrgeProfiles}
                  autoUrgeMessage={autoUrgeMessage}
                  autoUrgeSuccessKeyword={autoUrgeSuccessKeyword}
                  autoCompactEnabled={autoCompactEnabled}
                  autoCompactThresholdPercent={autoCompactThresholdPercent}
                  globalUrgeActive={globalUrgeActive}
                  globalUrgeProfileId={globalUrgeProfileId}
                  repeatLoopEnabled={repeatLoopEnabled}
                  wakeTimerEnabled={wakeTimerEnabled}
                  leftWakeTimerTarget={leftWakeTimerTarget}
                  workspaceWakeTimerAgentCount={workspaceWakeTimerAgentCount}
                  wakeTimerTargetOptions={wakeTimerTargetOptions}
                  automationBoardProps={automationBoardProps}
                  onSetAutoUrgeEnabled={onSetAutoUrgeEnabled}
                  onRemove={() => onCloseTab(pane.id, card.id)}
                  queuedSendSummary={queuedSendSummaries?.get(card.id)}
                  onSend={(prompt, attachments, options) => onSendMessage(card.id, prompt, attachments, options)}
                  onStop={() => onStopMessage(card.id)}
                  onCancelQueuedSends={
                    onCancelQueuedSends
                      ? () => onCancelQueuedSends(card.id)
                      : undefined
                  }
                  onChangeQueuedSend={onChangeQueuedSend}
                  onSendNextQueuedNow={
                    onSendNextQueuedNow
                      ? () => onSendNextQueuedNow(card.id)
                      : undefined
                  }
                  onCancelWakeTimerBatch={
                    onCancelWakeTimerBatch
                      ? () => onCancelWakeTimerBatch(card.id)
                      : undefined
                  }
                  onWakeTimerBatchNow={
                    onWakeTimerBatchNow
                      ? () => onWakeTimerBatchNow(card.id)
                      : undefined
                  }
                  onManualRecoverStream={
                    onManualRecoverStream
                      ? () => onManualRecoverStream(card.id)
                      : undefined
                  }
                  onContinueLoopRun={onContinueLoopRun}
                  onForkConversation={
                    onForkConversation
                      ? (messageId) => onForkConversation(card.id, messageId)
                      : undefined
                  }
                  onDraftChange={(draft) => onChangeCardDraft(card.id, draft)}
                  onStickyNoteChange={(content) => onChangeCardStickyNote(card.id, content)}
                  stickyNoteArchivedContent={stickyNoteArchivedContent}
                  stickyNoteArchivedViewState={stickyNoteArchivedViewState}
                  onPatchCard={(patch) => onPatchCard(card.id, patch)}
                  onChangeTitle={(title) => onChangeCardTitle(card.id, title)}
                  onChangeModel={(provider, model) => onChangeCardModel(card.id, provider, model)}
                  onChangeReasoningEffort={(reasoningEffort) =>
                    onChangeCardReasoningEffort(card.id, reasoningEffort)
                  }
                  onTogglePlanMode={() => onToggleCardPlanMode(card.id)}
                  onToggleThinking={() => onToggleCardThinking(card.id)}
                  onToggleCollapsed={() => onToggleCardCollapsed(card.id)}
                  onMarkRead={() => onMarkCardRead(card.id)}
                  onOpenFile={(relativePath, options) => onOpenFile?.(pane.id, relativePath, options)}
                  onOpenAgentSession={
                    onOpenAgentSession ? (request) => onOpenAgentSession(pane.id, request) : undefined
                  }
                  isRestored={false}
                  chromeMode="pane"
                  isActive={isActive}
                  composerFocusRequest={composerFocusRequest}
                  recoveryStatus={cardRecoveryStatuses?.get(card.id)}
                  childTabs={getSubagentChildTabs(card.id)}
                  onOpenChildTab={onNavigateToCard}
                  onReturnToParent={card.parentCardId ? () => onNavigateToCard(card.parentCardId!) : undefined}
                />
              ) : null}
            </div>
          )
        })}
        {!activeCard && <div className="empty-pane" />}
      </div>

      {contextMenu && contextMenuActions && contextCard ? createPortal(
        <div
          ref={contextMenuRef}
          className="pane-tab-context-menu"
        >
          {contextMenu.editingTitle !== undefined ? (
            <TabTitleInput
              label={text.paneTabRename}
              initial={contextMenu.editingTitle}
              onFinish={(title) => {
                setContextMenu(null)
                if (title === undefined) return
                if (isToolCardModel(contextCard.model)) {
                  onPatchCard(contextMenu.tabId, { toolTabTitle: title || undefined })
                } else {
                  onChangeCardTitle(contextMenu.tabId, title)
                }
              }}
            />
          ) : (
            <>
              <button type="button" onClick={() => setContextMenu({
                ...contextMenu, editingTitle: resolvePaneTabTitle(contextCard, tabTitleLabels),
              })}>
                {text.paneTabRename}
              </button>
              <button type="button" onClick={contextMenuActions.togglePin}>
                {contextMenuActions.pinned ? text.paneTabUnpin : text.paneTabPin}
              </button>
              <hr className="pane-tab-context-divider" />
              <button
                type="button"
                disabled={!contextMenuActions.close}
                onClick={contextMenuActions.close ?? undefined}
              >
                {language === 'zh-CN' ? '\u5173\u95ed' : 'Close'}
              </button>
              <button
                type="button"
                disabled={!contextMenuActions.closeOthers}
                onClick={contextMenuActions.closeOthers ?? undefined}
              >
                {language === 'zh-CN' ? '\u5173\u95ed\u5176\u4ed6' : 'Close Others'}
              </button>
              <button
                type="button"
                disabled={!contextMenuActions.closeLeft}
                onClick={contextMenuActions.closeLeft ?? undefined}
              >
                {language === 'zh-CN' ? '\u5173\u95ed\u5de6\u4fa7' : 'Close to the Left'}
              </button>
              <button
                type="button"
                disabled={!contextMenuActions.closeRight}
                onClick={contextMenuActions.closeRight ?? undefined}
              >
                {language === 'zh-CN' ? '\u5173\u95ed\u53f3\u4fa7' : 'Close to the Right'}
              </button>
              <hr className="pane-tab-context-divider" />
              <button type="button" onClick={contextMenuActions.splitRight}>
                {language === 'zh-CN' ? '\u62c6\u5206\u5230\u53f3\u4fa7' : 'Split Right'}
              </button>
              <button type="button" onClick={contextMenuActions.splitDown}>
                {language === 'zh-CN' ? '\u62c6\u5206\u5230\u4e0b\u65b9' : 'Split Down'}
              </button>
              <hr className="pane-tab-context-divider" />
              <button
                type="button"
                disabled={!contextMenuActions.absorbIntoBoard}
                onClick={contextMenuActions.absorbIntoBoard ?? undefined}
              >
                {text.automationBoardAbsorbTabAction}
              </button>
            </>
          )}
        </div>,
        document.body,
      ) : null}
    </section>
  )
}

export const PaneView = memo(PaneViewView, arePaneViewPropsEqual)
PaneView.displayName = 'PaneView'

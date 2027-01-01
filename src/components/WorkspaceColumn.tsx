import { archiveCopy } from '../../shared/i18n'
import type { ModelPickerCustomization } from '../../shared/models'
import {
  memo,
  useCallback,
  useDeferredValue,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type DragEvent,
  type FocusEvent,
  type MouseEvent,
  type PointerEvent,
} from 'react'
import { createPortal } from 'react-dom'

import { minColumnWidth } from '../../shared/default-state'
import { formatLocalizedDateTime, getLocaleText, getProviderLabel } from '../../shared/i18n'
import type {
  AppLanguage,
  AutoUrgeProfile,
  BoardColumn,
  DataMaintenanceStatus,
  ExternalSessionSummary,
  ImageAttachment,
  LocalModelEntry,
  ModelPromptRule,
  Provider,
  ProviderStatus,
  RecentWorkspace,
  SessionHistoryEntry,
  SessionHistoryHit,
  SessionHistoryResult,
} from '../../shared/schema'
import type { CodexChatSettings } from '../../shared/codex-chat-settings'
import { listExternalHistory, listInternalSessionHistory, loadExternalSession } from '../api'
import { resizeColumnGroups } from '../column-resize'
import { clearDragPayload, readDragPayload, type Placement, writeDragPayload } from '../dnd'
import type { CardRecoveryStatus } from '../stream-recovery-feedback'
import type { QueuedSendHandler, QueuedSendSummary, SendMessageOptions } from './deferred-send-queue'
import { areWorkspaceColumnPropsEqual } from './layout-memoization'
import type { SubagentTabSummary } from './subagent-cross-column-navigation'
import {
  filterExternalSessionHistory,
  externalHistoryFallback,
  filterCatalogSessionHistoryForWorkspace,
  filterSessionHistoryEntries,
  getSessionHistoryDisplayMessageCount,
  getSessionHistoryLifecycle,
  getSessionHistoryLifecycleLabel,
  hasSessionHistorySearch,
  mergeSessionHistorySearchResults,
  removeSessionHistoryEntryById,
} from './workspace-column-history'
import { clampFilePathContextMenuPosition } from './file-path-context-menu'
import { CloseIcon, FolderIcon, HistoryIcon, IconButton, RemoteGuestIcon, SettingsIcon } from './Icons'
import type {
  AutomationBoardActions,
  AutomationBoardWorkspaceView,
} from './automation-board-host'
import type { GitAgentSessionHandle, GitAgentSessionRequest } from './git-operation-hub'
import { LayoutRenderer } from './LayoutRenderer'
import type { PaneViewProps } from './PaneView'
import type { ContinueLoopRun } from './repeat-loop'
import {
  countRemoteCards,
  resolveActiveTabFallbacks,
  setRemoteTabsHidden,
  useRemoteTabsHidden,
} from '../remote-tabs-visibility'

const openFolderNative = async (): Promise<FolderDialogResult> => {
  if (typeof window === 'undefined' || typeof window.electronAPI?.openFolderDialog !== 'function') {
    return {
      status: 'error',
      message: 'Electron desktop bridge is unavailable.',
    }
  }

  try {
    const picked = await (window as Window & typeof globalThis & {
      electronAPI?: {
        openFolderDialog?: () => Promise<string | null>
      }
    }).electronAPI?.openFolderDialog?.()
    return picked ? { status: 'selected', path: picked } : { status: 'cancelled' }
  } catch (error) {
    return {
      status: 'error',
      message: error instanceof Error ? error.message : 'Unknown error',
    }
  }
}

type FolderDialogResult =
  | { status: 'selected'; path: string }
  | { status: 'cancelled' }
  | { status: 'error'; message: string }

const getFixedColumnFlexStyle = (width: number) => ({
  flexBasis: width,
  flexGrow: width,
  flexShrink: 1,
})

type PrimaryMouseDownActivationOptions = {
  preventDefault?: boolean
  stopPropagation?: boolean
}

const usePrimaryMouseDownActivation = <T extends HTMLElement>(
  onActivate: (event: MouseEvent<T>) => void,
  {
    preventDefault = true,
    stopPropagation = false,
  }: PrimaryMouseDownActivationOptions = {},
) => {
  const activatedOnMouseDownRef = useRef(false)

  return useMemo(
    () => ({
      onMouseDown: (event: MouseEvent<T>) => {
        if (event.button !== 0) {
          return
        }

        activatedOnMouseDownRef.current = true
        if (preventDefault) {
          event.preventDefault()
        }
        if (stopPropagation) {
          event.stopPropagation()
        }
        onActivate(event)
      },
      onClick: (event: MouseEvent<T>) => {
        if (activatedOnMouseDownRef.current) {
          activatedOnMouseDownRef.current = false
          if (preventDefault) {
            event.preventDefault()
          }
          if (stopPropagation) {
            event.stopPropagation()
          }
          return
        }

        if (stopPropagation) {
          event.stopPropagation()
        }
        onActivate(event)
      },
    }),
    [onActivate, preventDefault, stopPropagation],
  )
}

type WorkspaceColumnProps = {
  column: BoardColumn
  subagentColumns: BoardColumn[]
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
  onProjectSchedules?: () => void
  onChangeColumn: (
    patch: Partial<Pick<BoardColumn, 'title' | 'provider' | 'workspacePath' | 'model'>>,
  ) => void
  onChangeCardModel: (cardId: string, provider: Provider, model: string) => void
  onChangeCardReasoningEffort: (cardId: string, reasoningEffort: string) => void
  onToggleCardPlanMode: (cardId: string) => void
  onToggleCardThinking: (cardId: string) => void
  onToggleCardCollapsed: (cardId: string) => void
  onMarkCardRead: (cardId: string) => void
  onChangeCardDraft: (cardId: string, draft: string) => void
  onChangeCardStickyNote: (cardId: string, content: string) => void
  stickyNoteArchivedContent?: string
  automationBoardActions?: AutomationBoardActions
  automationBoardWorkspace?: AutomationBoardWorkspaceView
  stickyNoteArchivedViewState?: import('../../shared/schema').StickyNoteViewState
  onPatchCard: PaneViewProps['onPatchCard']
  onChangeCardTitle: (cardId: string, title: string) => void
  onReorderColumn: (sourceColumnId: string, targetColumnId: string, placement: Placement) => void
  onRemoveColumn: () => void
  onDockColumn?: () => void
  onResizeColumn: (widths: Array<{ columnId: string; width: number }>) => void
  onAddTab: (paneId: string) => void
  onSplitPane: (
    paneId: string,
    direction: 'horizontal' | 'vertical',
    placement?: Placement,
    tabId?: string,
    newPaneId?: string,
  ) => void
  onSplitMoveTab: (
    sourcePaneId: string,
    targetPaneId: string,
    tabId: string,
    direction: 'horizontal' | 'vertical',
    placement: Placement,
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
  getSubagentChildTabs: (parentCardId: string) => SubagentTabSummary[]
  onNavigateToCard: (cardId: string) => void
  onResizePane: (splitId: string, ratios: number[]) => void
  onActivatePane: (paneId: string) => void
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
  recentWorkspaces: RecentWorkspace[]
  onRecordRecentWorkspace: (path: string) => void
  onRemoveRecentWorkspaces: (paths: string[]) => void
  sessionHistory: SessionHistoryEntry[]
  onRestoreSession: (entryId: string, hit?: SessionHistoryHit, archived?: boolean) => void
  onDeleteHistoryEntry?: (entry: SessionHistoryEntry) => Promise<void>
  onArchiveHistoryEntry?: (entry: SessionHistoryEntry) => Promise<void>
  onImportExternalSession: (entry: SessionHistoryEntry) => void
  cardRecoveryStatuses?: ReadonlyMap<string, CardRecoveryStatus>
  queuedSendSummaries?: ReadonlyMap<string, QueuedSendSummary>
}

const getHorizontalPlacement = (event: DragEvent<HTMLElement>) => {
  const bounds = event.currentTarget.getBoundingClientRect()
  return event.clientX <= bounds.left + bounds.width / 2 ? 'before' : 'after'
}

const WorkspaceColumnView = ({
  column,
  subagentColumns,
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
  onProjectSchedules,
  onChangeColumn,
  onChangeCardModel,
  onChangeCardReasoningEffort,
  onToggleCardPlanMode,
  onToggleCardThinking,
  onToggleCardCollapsed,
  onMarkCardRead,
  onChangeCardDraft,
  onChangeCardStickyNote,
  stickyNoteArchivedContent,
  automationBoardActions,
  automationBoardWorkspace,
  stickyNoteArchivedViewState,
  onPatchCard,
  onChangeCardTitle,
  onReorderColumn,
  onRemoveColumn,
  onDockColumn,
  onResizeColumn,
  onAddTab,
  onSplitPane,
  onSplitMoveTab,
  onCloseTab,
  onMoveTab,
  onReorderTab,
  onSetActiveTab,
  getSubagentChildTabs,
  onNavigateToCard,
  onResizePane,
  onActivatePane,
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
  recentWorkspaces,
  onRecordRecentWorkspace,
  onRemoveRecentWorkspaces,
  sessionHistory,
  onRestoreSession,
  onDeleteHistoryEntry,
  onArchiveHistoryEntry,
  onImportExternalSession,
  cardRecoveryStatuses,
  queuedSendSummaries,
}: WorkspaceColumnProps) => {
  const text = getLocaleText(language)
  const archiveText = archiveCopy[language]
  const remoteCardCount = useMemo(() => countRemoteCards(column.cards), [column.cards])
  const remoteTabsHidden = useRemoteTabsHidden(column.id)
  const toggleRemoteTabsHidden = () => {
    const nextHidden = !remoteTabsHidden
    if (nextHidden) {
      // 收起那一刻正看着对方的会话：先切到同分栏最近的自己的卡，免得收了还停在对方那张上。
      for (const [paneId, tabId] of resolveActiveTabFallbacks(column.layout, column.cards)) {
        onSetActiveTab(paneId, tabId)
      }
    }
    setRemoteTabsHidden(column.id, nextHidden)
  }
  const [editingPath, setEditingPath] = useState(() => !column.workspacePath.trim())
  const [pathValue, setPathValue] = useState(column.workspacePath)
  const [pathPickerNotice, setPathPickerNotice] = useState<{
    tone: 'info' | 'error'
    message: string
  } | null>(null)
  const [columnDropHint, setColumnDropHint] = useState<Placement | null>(null)
  const [columnDragging, setColumnDragging] = useState(false)
  const isColumnResizingRef = useRef(false)
  const pathInputRef = useRef<HTMLInputElement>(null)
  const [recentMenuView, setRecentMenuView] = useState<false | 'list' | 'clear'>(() =>
    !column.workspacePath.trim() ? 'list' : false,
  )
  const [clearSelection, setClearSelection] = useState<Set<string>>(new Set())
  const recentMenuRef = useRef<HTMLDivElement>(null)
  const [historyMenuOpen, setHistoryMenuOpen] = useState(false)
  const [historyTab, setHistoryTab] = useState<'internal' | 'external'>('internal')
  const [historySearch, setHistorySearch] = useState('')
  const [includeArchived, setIncludeArchived] = useState(false)
  const [archiveNote, setArchiveNote] = useState('')
  const [archiveRevision, setArchiveRevision] = useState(0)
  const [externalSessions, setExternalSessions] = useState<ExternalSessionSummary[]>([])
  const [externalLoading, setExternalLoading] = useState(false)
  const [catalogSessions, setCatalogSessions] = useState<SessionHistoryResult[]>([])
  const [loadOlderHistory, setLoadOlderHistory] = useState<{ run: () => void; retry: boolean } | null>(null)
  const [internalMaintenance, setInternalMaintenance] = useState<DataMaintenanceStatus>({
    phase: 'idle',
    processed: 0,
    skipped: 0,
  })
  const [internalLoading, setInternalLoading] = useState(false)
  const [importingSessionId, setImportingSessionId] = useState<string | null>(null)
  const [historyEntryMenu, setHistoryEntryMenu] = useState<{
    entry: SessionHistoryEntry
    x: number
    y: number
  } | null>(null)
  const [historyEntryMenuPosition, setHistoryEntryMenuPosition] = useState<{
    left: number
    top: number
  } | null>(null)
  const historyMenuRef = useRef<HTMLDivElement>(null)
  const historyEntryMenuRef = useRef<HTMLDivElement | null>(null)
  const deferredHistorySearch = useDeferredValue(historySearch)
  const filteredSessionHistory = useMemo(() => {
    const visible = (entry: SessionHistoryEntry) => includeArchived || (!entry.archiveKind && !entry.id.startsWith('idle-'))
    return mergeSessionHistorySearchResults(
      filterSessionHistoryEntries(sessionHistory.filter(visible), deferredHistorySearch),
      filterCatalogSessionHistoryForWorkspace(catalogSessions.filter(visible), column.workspacePath),
    )
  }, [catalogSessions, column.workspacePath, deferredHistorySearch, sessionHistory, includeArchived])
  const [archivedSessionKeys, setArchivedSessionKeys] = useState<string[]>([])
  const filteredExternalSessions = useMemo(
    () => historyTab === 'internal'
      ? externalHistoryFallback(externalSessions, filteredSessionHistory, deferredHistorySearch, archivedSessionKeys)
      : filterExternalSessionHistory(externalSessions, deferredHistorySearch),
    [archivedSessionKeys, deferredHistorySearch, externalSessions, filteredSessionHistory, historyTab],
  )
  const hasHistorySearch = hasSessionHistorySearch(deferredHistorySearch)

  const closeHistoryMenu = useCallback(() => {
    setHistoryMenuOpen(false)
    setArchiveNote('')
    setHistorySearch('')
    setHistoryEntryMenu(null)
    setHistoryEntryMenuPosition(null)
  }, [])

  // 右键项目名直接收起到顶栏（11-11 用户要求：不要先弹菜单再点一下）。
  const handleTitleContextMenu = useCallback(
    (event: MouseEvent<HTMLElement>) => {
      if (!onDockColumn) {
        return
      }

      event.preventDefault()
      event.stopPropagation()
      onDockColumn()
    },
    [onDockColumn],
  )

  const closeHistoryEntryMenu = useCallback(() => {
    setHistoryEntryMenu(null)
    setHistoryEntryMenuPosition(null)
  }, [])

  const [historyBusy, setHistoryBusy] = useState(false)
  const canArchive = (entry: SessionHistoryEntry) => !entry.archiveKind && !entry.id.startsWith('idle-')

  const handleHistoryEntryContextMenu = useCallback(
    (event: MouseEvent<HTMLElement>, entry: SessionHistoryEntry) => {
      if (historyBusy || (!onDeleteHistoryEntry && !(onArchiveHistoryEntry && canArchive(entry)))) {
        event.preventDefault()
        return
      }

      event.preventDefault()
      event.stopPropagation()
      setHistoryEntryMenu({ entry, x: event.clientX, y: event.clientY })
      setHistoryEntryMenuPosition({ left: event.clientX, top: event.clientY })
    },
    [historyBusy, onDeleteHistoryEntry, onArchiveHistoryEntry],
  )

  const confirmHistoryAction = async (action: 'archive' | 'delete') => {
    const entry = historyEntryMenu?.entry
    closeHistoryEntryMenu()
    const deleting = action === 'delete'
    const run = deleting ? onDeleteHistoryEntry : onArchiveHistoryEntry
    if (!entry || !run || historyBusy) return
    const confirm = deleting ? archiveText.confirmDelete : text.archiveSessionHistoryEntryConfirm
    if (!window.confirm(confirm(entry.title))) return

    setHistoryBusy(true)
    setArchiveNote(deleting ? archiveText.deleting : archiveText.archiving)
    try {
      await run(entry)
      setCatalogSessions(current => removeSessionHistoryEntryById(current, entry.id))
      setArchiveRevision(n => n + 1)
      setArchiveNote(deleting ? archiveText.deleted : archiveText.success)
    } catch {
      setArchiveNote(deleting ? archiveText.deleteFailed : archiveText.failure)
    } finally {
      setHistoryBusy(false)
    }
  }
  const confirmArchiveHistoryEntry = () => confirmHistoryAction('archive')
  const confirmDeleteHistoryEntry = () => confirmHistoryAction('delete')

  useEffect(() => {
    if (!historyEntryMenu) {
      return
    }

    const handlePointerDown = (event: globalThis.MouseEvent) => {
      if (historyEntryMenuRef.current && !historyEntryMenuRef.current.contains(event.target as Node)) {
        closeHistoryEntryMenu()
      }
    }
    const handleEscape = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape') {
        closeHistoryEntryMenu()
      }
    }

    window.addEventListener('mousedown', handlePointerDown)
    window.addEventListener('keydown', handleEscape)
    window.addEventListener('blur', closeHistoryEntryMenu)

    return () => {
      window.removeEventListener('mousedown', handlePointerDown)
      window.removeEventListener('keydown', handleEscape)
      window.removeEventListener('blur', closeHistoryEntryMenu)
    }
  }, [closeHistoryEntryMenu, historyEntryMenu])

  useLayoutEffect(() => {
    if (!historyEntryMenu) {
      return
    }

    const node = historyEntryMenuRef.current
    if (!node) {
      return
    }

    const rect = node.getBoundingClientRect()
    const next = clampFilePathContextMenuPosition({
      x: historyEntryMenu.x,
      y: historyEntryMenu.y,
      width: rect.width,
      height: rect.height,
      viewportWidth: window.innerWidth,
      viewportHeight: window.innerHeight,
    })

    setHistoryEntryMenuPosition((current) =>
      current && current.left === next.left && current.top === next.top ? current : next,
    )
  }, [historyEntryMenu])

  useEffect(() => {
    setPathValue(column.workspacePath)
  }, [column.workspacePath])

  useEffect(() => {
    if (!recentMenuView) {
      return
    }

    const handleOutsideClick = (event: globalThis.MouseEvent) => {
      if (recentMenuRef.current && !recentMenuRef.current.contains(event.target as Node)) {
        setRecentMenuView(false)
      }
    }

    document.addEventListener('mousedown', handleOutsideClick)
    return () => document.removeEventListener('mousedown', handleOutsideClick)
  }, [recentMenuView])

  useEffect(() => {
    if (!historyMenuOpen) {
      return
    }

    const handleOutsideClick = (event: globalThis.MouseEvent) => {
      // 症状：右键历史条目弹出的菜单点不动，一按就整个历史下拉先关掉。
      // 根因：该菜单 portal 到 document.body，它的 mousedown 落在 historyMenuRef 之外，
      //   于是先被判成"点了外面"并关掉下拉，菜单项还没收到 click 就随之卸载。
      // 不能改成把菜单渲染进下拉里：下拉是 overflow-y:auto 的滚动容器，菜单会跟着裁切/滚走。
      if (historyEntryMenuRef.current?.contains(event.target as Node)) {
        return
      }

      if (historyMenuRef.current && !historyMenuRef.current.contains(event.target as Node)) {
        closeHistoryMenu()
      }
    }

    document.addEventListener('mousedown', handleOutsideClick)
    return () => document.removeEventListener('mousedown', handleOutsideClick)
  }, [closeHistoryMenu, historyMenuOpen])

  useEffect(() => {
    if (!historyMenuOpen || historyTab !== 'internal' || !column.workspacePath.trim()) {
      return
    }

    let cancelled = false
    let timer: ReturnType<typeof setTimeout> | undefined
    setCatalogSessions([])
    setLoadOlderHistory(null)
    const query = deferredHistorySearch
    let found: SessionHistoryResult[] = []
    let busy = false
    let needsMaintenance = false
    const loadCatalog = async (start = 0) => {
      if (busy || cancelled) return
      busy = true
      setInternalLoading(true)
      setLoadOlderHistory(null)
      try {
        let offset = start
        let batches = 0
        const target = start ? found.length + 100 : Math.max(100, found.length)
        if (!start) found = []
        for (;;) {
          const response = await listInternalSessionHistory({
            workspacePath: column.workspacePath, includeArchived, query,
            ...(offset ? { candidateOffset: offset } : {}),
          })
          if (cancelled) return
          if (!offset) setArchivedSessionKeys(response.archivedSessionKeys ?? [])
          found = mergeSessionHistorySearchResults(found, response.entries)
          setCatalogSessions(found)
          needsMaintenance = response.maintenance.phase === 'running'
          setInternalMaintenance(response.maintenance)
          const next = response.nextCandidateOffset
          if (next === undefined || next <= offset || !query.trim()) break
          // 第一批可能全是误中；自动补查一批后由用户继续，不能让常用字或
          // 高碰撞的指纹把一次输入放大为连续读取整个历史库。
          if (++batches >= 2 || found.length >= target) {
            setLoadOlderHistory({ run: () => void loadCatalog(next), retry: false })
            break
          }
          offset = next
        }
      } catch {
        if (!cancelled) {
          setInternalMaintenance({
            phase: 'degraded',
            processed: 0,
            skipped: 0,
            lastError: 'history catalog unavailable',
          })
          setLoadOlderHistory({ run: () => void loadCatalog(start), retry: true })
        }
      } finally {
        busy = false
        if (!cancelled) setInternalLoading(false)
      }
    }

    // 维护只推进旧索引，不在轮询时重复读取正文。索引完成后从新顺序重新定位。
    const maintain = async () => {
      try {
        const { maintenance } = await listInternalSessionHistory({
          workspacePath: column.workspacePath, includeArchived, query: '',
        })
        if (cancelled) return
        setInternalMaintenance(maintenance)
        if (maintenance.phase === 'running' || busy) {
          timer = setTimeout(() => void maintain(), 300)
        } else {
          await loadCatalog()
        }
      } catch {
        if (!cancelled) setInternalMaintenance({ phase: 'degraded', processed: 0, skipped: 0 })
      }
    }
    const initial = async () => {
      await loadCatalog()
      if (!cancelled && needsMaintenance) timer = setTimeout(() => void maintain(), 300)
    }
    if (deferredHistorySearch.trim()) {
      setInternalLoading(true)
      timer = setTimeout(() => void initial(), 250)
    } else {
      void initial()
    }
    return () => {
      cancelled = true
      if (timer) clearTimeout(timer)
    }
  }, [column.workspacePath, deferredHistorySearch, historyMenuOpen, historyTab, includeArchived, archiveRevision])

  useEffect(() => {
    if (!historyMenuOpen || (historyTab !== 'external' && !hasHistorySearch) || !column.workspacePath.trim()) {
      return
    }

    let cancelled = false
    setExternalSessions([])
    setExternalLoading(true)

    listExternalHistory({ workspacePath: column.workspacePath })
      .then((response) => {
        if (!cancelled) {
          setExternalSessions(response.sessions)
        }
      })
      .catch(() => {
        if (!cancelled) {
          setExternalSessions([])
        }
      })
      .finally(() => {
        if (!cancelled) {
          setExternalLoading(false)
        }
      })

    return () => {
      cancelled = true
    }
  }, [column.workspacePath, hasHistorySearch, historyMenuOpen, historyTab])

  const commitPath = () => {
    setEditingPath(false)
    setRecentMenuView(false)
    const trimmed = pathValue.trim()
    if (pathValue !== column.workspacePath) {
      onChangeColumn({ workspacePath: pathValue })
    }
    if (trimmed) {
      onRecordRecentWorkspace(trimmed)
    }
  }

  const startEditing = () => {
    closeHistoryMenu()
    setEditingPath(true)
    setRecentMenuView('list')
    setClearSelection(new Set())
    window.setTimeout(() => pathInputRef.current?.focus(), 0)
  }

  const openSessionHistory = () => {
    setEditingPath(false)
    setRecentMenuView(false)
    setHistoryTab('internal')
    setHistorySearch('')
    setHistoryMenuOpen(true)
  }

  const historyMenuTogglePressHandlers = usePrimaryMouseDownActivation<HTMLButtonElement>(
    () => {
      setEditingPath(false)
      setRecentMenuView(false)
      setHistoryMenuOpen((current) => {
        if (current) {
          setHistorySearch('')
          return false
        }

        setHistoryTab('internal')
        setHistorySearch('')
        return true
      })
    },
    { stopPropagation: true },
  )

  const handlePathEditorBlur = (event: FocusEvent<HTMLDivElement>) => {
    const nextTarget = event.relatedTarget
    if (nextTarget instanceof Node && event.currentTarget.contains(nextTarget)) {
      return
    }

    if (nextTarget instanceof Node && recentMenuRef.current?.contains(nextTarget)) {
      return
    }

    commitPath()
  }

  const handleFolderClick = (event: MouseEvent) => {
    event.stopPropagation()
    void (async () => {
      const result = await openFolderNative()
      if (result.status === 'selected') {
        setPathPickerNotice(null)
        setPathValue(result.path)
        onChangeColumn({ workspacePath: result.path })
        onRecordRecentWorkspace(result.path)
        setEditingPath(false)
        setRecentMenuView(false)
        return
      }

      if (result.status === 'error') {
        setPathPickerNotice({
          tone: 'error',
          message: text.pathPickerOpenFailed(result.message),
        })
        startEditing()
        return
      }

      setPathPickerNotice(null)
      startEditing()
    })()
  }

  const handleColumnDragStart = (event: DragEvent<HTMLElement>) => {
    if (editingPath) {
      event.preventDefault()
      return
    }

    setColumnDragging(true)
    writeDragPayload(event, { type: 'column', columnId: column.id })
  }

  const handleColumnDragOver = (event: DragEvent<HTMLElement>) => {
    const payload = readDragPayload(event)
    if (payload?.type !== 'column' || payload.columnId === column.id) {
      return
    }

    event.preventDefault()
    setColumnDropHint(getHorizontalPlacement(event))
  }

  const handleColumnDrop = (event: DragEvent<HTMLElement>) => {
    const payload = readDragPayload(event)
    if (payload?.type !== 'column' || payload.columnId === column.id) {
      return
    }

    event.preventDefault()
    onReorderColumn(payload.columnId, column.id, getHorizontalPlacement(event))
    clearDragPayload()
    setColumnDropHint(null)
  }

  const activatedHistoryRestoreIdRef = useRef<string | null>(null)
  const activatedExternalImportIdRef = useRef<string | null>(null)

  const restoreSessionHistoryEntry = useCallback(
    (entryId: string, hit?: SessionHistoryHit) => {
      const row = filteredSessionHistory.find(item => item.id === entryId)
      onRestoreSession(entryId, hit, !!row?.archiveKind || entryId.startsWith('idle-'))
      closeHistoryMenu()
    },
    [closeHistoryMenu, onRestoreSession, filteredSessionHistory],
  )

  const handleRestoreSessionHistoryPress = useCallback(
    (event: MouseEvent<HTMLButtonElement>, entryId: string, hit?: SessionHistoryHit) => {
      if (event.button !== 0) {
        return
      }

      event.preventDefault()
      activatedHistoryRestoreIdRef.current = entryId
      window.setTimeout(() => {
        if (activatedHistoryRestoreIdRef.current === entryId) {
          activatedHistoryRestoreIdRef.current = null
        }
      }, 0)
      restoreSessionHistoryEntry(entryId, hit)
    },
    [restoreSessionHistoryEntry],
  )

  const handleRestoreSessionHistoryClick = useCallback(
    (entryId: string, hit?: SessionHistoryHit) => {
      if (activatedHistoryRestoreIdRef.current === entryId) {
        activatedHistoryRestoreIdRef.current = null
        return
      }

      restoreSessionHistoryEntry(entryId, hit)
    },
    [restoreSessionHistoryEntry],
  )

  const handleImportExternalSession = useCallback(
    async (session: ExternalSessionSummary) => {
      setImportingSessionId(session.id)

      try {
        const response = await loadExternalSession({
          provider: session.provider,
          sessionId: session.id,
          workspacePath: session.workspacePath,
        })

        onImportExternalSession(response.entry)
        closeHistoryMenu()
        setHistoryTab('internal')
      } catch {
        // Ignore import errors and leave the menu open.
      } finally {
        setImportingSessionId(null)
      }
    },
    [closeHistoryMenu, onImportExternalSession],
  )

  const handleImportExternalSessionPress = useCallback(
    (event: MouseEvent<HTMLButtonElement>, session: ExternalSessionSummary) => {
      if (event.button !== 0 || importingSessionId === session.id) {
        return
      }

      event.preventDefault()
      activatedExternalImportIdRef.current = session.id
      window.setTimeout(() => {
        if (activatedExternalImportIdRef.current === session.id) {
          activatedExternalImportIdRef.current = null
        }
      }, 0)
      void handleImportExternalSession(session)
    },
    [handleImportExternalSession, importingSessionId],
  )

  const handleImportExternalSessionClick = useCallback(
    (session: ExternalSessionSummary) => {
      if (activatedExternalImportIdRef.current === session.id) {
        activatedExternalImportIdRef.current = null
        return
      }

      void handleImportExternalSession(session)
    },
    [handleImportExternalSession],
  )

  const handleColumnResizeStart = (event: PointerEvent<HTMLDivElement>) => {
    event.preventDefault()
    const section = event.currentTarget.closest('.workspace-column') as HTMLElement | null
    if (!section) {
      return
    }

    const columnElements = Array.from(section.parentElement?.children ?? []).filter(
      (node): node is HTMLElement => node instanceof HTMLElement && node.classList.contains('workspace-column'),
    )
    const dividerIndex = columnElements.indexOf(section)

    if (dividerIndex < 0 || dividerIndex >= columnElements.length - 1) {
      return
    }

    const startWidths = columnElements.map((element) =>
      Math.max(minColumnWidth, Math.round(element.getBoundingClientRect().width)),
    )
    const resizeTargets = columnElements.map((element, index) => ({
      element,
      columnId: element.dataset.columnId ?? (index === dividerIndex ? column.id : ''),
    }))

    if (resizeTargets.some((target) => target.columnId.length === 0)) {
      return
    }

    const startX = event.clientX
    let nextWidths = resizeTargets.map((target, index) => ({
      columnId: target.columnId,
      width: startWidths[index] ?? minColumnWidth,
    }))

    isColumnResizingRef.current = true
    document.body.classList.add('is-col-resizing')

    const handleMove = (moveEvent: globalThis.PointerEvent) => {
      const resizedWidths = resizeColumnGroups(startWidths, dividerIndex, moveEvent.clientX - startX)
      nextWidths = resizeTargets.map((target, index) => ({
        columnId: target.columnId,
        width: resizedWidths[index] ?? startWidths[index] ?? minColumnWidth,
      }))

      nextWidths.forEach((target, index) => {
        const element = resizeTargets[index]?.element
        if (!element) {
          return
        }

        element.style.flexBasis = `${target.width}px`
        element.style.flexGrow = `${target.width}`
        element.style.flexShrink = '1'
      })
    }

    const handleStop = () => {
      isColumnResizingRef.current = false
      document.body.classList.remove('is-col-resizing')
      window.removeEventListener('pointermove', handleMove)
      window.removeEventListener('pointerup', handleStop)
      window.removeEventListener('pointercancel', handleStop)
      window.removeEventListener('blur', handleStop)
      onResizeColumn(nextWidths)
    }

    window.addEventListener('pointermove', handleMove)
    window.addEventListener('pointerup', handleStop)
    window.addEventListener('pointercancel', handleStop)
    window.addEventListener('blur', handleStop)
  }

  const workspaceLabel =
    column.workspacePath.split(/[/\\]/).filter(Boolean).at(-1) ?? text.clickToSetPath

  return (
    <section
      data-column-id={column.id}
      className={`workspace-column${columnDropHint ? ` drop-${columnDropHint}` : ''}${columnDragging ? ' is-dragging' : ''}`}
      style={typeof column.width === 'number' ? getFixedColumnFlexStyle(column.width) : undefined}
      onDragOver={handleColumnDragOver}
      onDragLeave={(event) => {
        const nextTarget = event.relatedTarget
        if (nextTarget instanceof Node && event.currentTarget.contains(nextTarget)) {
          return
        }
        setColumnDropHint(null)
      }}
      onDrop={handleColumnDrop}
    >
      <header className="column-header">
        <div className="column-title-row">
          <div
            className="column-headline"
            draggable={!editingPath}
            onDragStart={handleColumnDragStart}
            onDragEnd={() => {
              setColumnDragging(false)
              clearDragPayload()
              setColumnDropHint(null)
            }}
          >
            {editingPath ? (
              <div className="workspace-path-stack" onBlur={handlePathEditorBlur}>
                <div className="workspace-path-row">
                  <input
                    ref={pathInputRef}
                    className="control workspace-path-input"
                    placeholder={text.pathPlaceholder}
                    value={pathValue}
                    onChange={(event) => {
                      setPathPickerNotice(null)
                      setPathValue(event.target.value)
                    }}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter') {
                        commitPath()
                      }
                      if (event.key === 'Escape') {
                        setEditingPath(false)
                        setRecentMenuView(false)
                        setPathValue(column.workspacePath)
                      }
                    }}
                    onClick={(event) => event.stopPropagation()}
                  />
                  <IconButton label={text.selectFolder} onClick={handleFolderClick}>
                    <FolderIcon />
                  </IconButton>
                </div>
                {pathPickerNotice ? (
                  <p
                    className={`workspace-path-note is-${pathPickerNotice.tone}`}
                    role={pathPickerNotice.tone === 'error' ? 'alert' : 'status'}
                  >
                    {pathPickerNotice.message}
                  </p>
                ) : null}
              </div>
            ) : (
              <button
                type="button"
                className="column-title-btn"
                draggable={false}
                onClick={startEditing}
                onContextMenu={handleTitleContextMenu}
                title={column.workspacePath || text.clickToSetPath}
              >
                {workspaceLabel}
              </button>
            )}
          </div>

          <div className="column-actions" data-column-header-control="true">
            <div className="column-actions-main">
              {/* 局域网派发：对方开的会话可以一键收进这里，再点一下放出来。没有对方的会话就不显示。 */}
              {remoteCardCount > 0 ? (
                <button
                  type="button"
                  className={`column-remote-tabs-toggle${remoteTabsHidden ? ' is-collapsed' : ''}`}
                  aria-label={remoteTabsHidden ? text.expandRemoteTabs(remoteCardCount) : text.collapseRemoteTabs(remoteCardCount)}
                  aria-pressed={remoteTabsHidden}
                  title={remoteTabsHidden ? text.expandRemoteTabs(remoteCardCount) : text.collapseRemoteTabs(remoteCardCount)}
                  draggable={false}
                  onClick={toggleRemoteTabsHidden}
                >
                  <RemoteGuestIcon aria-hidden="true" />
                  {remoteTabsHidden ? <span className="column-remote-tabs-count">{remoteCardCount}</span> : null}
                </button>
              ) : null}
              {onProjectSchedules && column.workspacePath.trim() && (
                <IconButton
                  label={language === 'zh-CN' ? '项目设置 · 计划任务与默认接口' : 'Project settings · Scheduled tasks and default profiles'}
                  className="column-secondary-action"
                  onClick={onProjectSchedules}
                >
                  <SettingsIcon />
                </IconButton>
              )}
              <IconButton
                label={text.sessionHistory}
                className="column-secondary-action"
                draggable={false}
                {...historyMenuTogglePressHandlers}
              >
                <HistoryIcon />
              </IconButton>
            </div>
            <IconButton
              label={text.deleteColumn}
              className="column-close-button column-secondary-action"
              onClick={onRemoveColumn}
            >
              <CloseIcon />
            </IconButton>
          </div>
        </div>

        {recentMenuView && (
          <div className="recent-workspaces-menu" ref={recentMenuRef}>
            {recentMenuView === 'list' ? (
              <>
                <div className="recent-workspaces-header">{text.recentWorkspaces}</div>
                {recentWorkspaces.length === 0 ? (
                  <div className="recent-workspace-empty">{text.noRecentWorkspaces}</div>
                ) : (
                  recentWorkspaces.map((workspace) => {
                    const label = workspace.path.split(/[/\\]/).filter(Boolean).at(-1) ?? workspace.path
                    return (
                      <button
                        key={workspace.path}
                        type="button"
                        className="recent-workspace-item"
                        title={workspace.path}
                        onClick={() => {
                          setPathValue(workspace.path)
                          onChangeColumn({ workspacePath: workspace.path })
                          onRecordRecentWorkspace(workspace.path)
                          setEditingPath(false)
                          setRecentMenuView(false)
                        }}
                      >
                        <span className="recent-workspace-label">{label}</span>
                        <span className="recent-workspace-path">{workspace.path}</span>
                      </button>
                    )
                  })
                )}
                {recentWorkspaces.length > 0 ? (
                  <button
                    type="button"
                    className="recent-workspace-action"
                    onClick={() => {
                      setRecentMenuView('clear')
                      setClearSelection(new Set())
                    }}
                  >
                    {text.clearRecent}
                  </button>
                ) : null}
                <button type="button" className="recent-workspace-action" onClick={openSessionHistory}>
                  {text.sessionHistory}
                </button>
              </>
            ) : (
              <>
                <div className="recent-workspaces-header">
                  <button
                    type="button"
                    className="recent-workspaces-back"
                    onClick={() => setRecentMenuView('list')}
                  >
                    {text.back}
                  </button>
                  <span>{text.clearRecent}</span>
                </div>
                {recentWorkspaces.map((workspace) => {
                  const label = workspace.path.split(/[/\\]/).filter(Boolean).at(-1) ?? workspace.path
                  const checked = clearSelection.has(workspace.path)
                  return (
                    <label key={workspace.path} className="recent-clear-item" title={workspace.path}>
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => {
                          setClearSelection((current) => {
                            const next = new Set(current)
                            if (next.has(workspace.path)) {
                              next.delete(workspace.path)
                            } else {
                              next.add(workspace.path)
                            }
                            return next
                          })
                        }}
                      />
                      <span>{label}</span>
                    </label>
                  )
                })}
                <div className="recent-clear-actions">
                  <button
                    type="button"
                    disabled={clearSelection.size === 0}
                    onClick={() => {
                      onRemoveRecentWorkspaces(Array.from(clearSelection))
                      setClearSelection(new Set())
                      setRecentMenuView('list')
                    }}
                  >
                    {text.removeSelected}
                  </button>
                </div>
              </>
            )}
          </div>
        )}

        {historyMenuOpen && (
          <div className="session-history-menu" ref={historyMenuRef}>
            <div className="session-history-tabs">
              <button
                type="button"
                className={`session-history-tab${historyTab === 'internal' ? ' is-active' : ''}`}
                onClick={() => setHistoryTab('internal')}
              >
                {text.sessionHistory}
              </button>
              <button
                type="button"
                className={`session-history-tab${historyTab === 'external' ? ' is-active' : ''}`}
                onClick={() => setHistoryTab('external')}
              >
                {text.externalHistory}
              </button>
            </div>
            <div className="session-history-search-row">
              <input
                type="search"
                className="control session-history-search"
                placeholder={text.searchSessionHistoryPlaceholder}
                aria-label={text.searchSessionHistory}
                value={historySearch}
                autoFocus
                onChange={(event) => setHistorySearch(event.target.value)}
              />
              {historyTab === 'internal' && <label className="history-include-archived">
                <input type="checkbox" checked={includeArchived} onChange={e => {
                  setIncludeArchived(e.target.checked)
                  setArchiveNote('')
                }} />
                {archiveText.include}
              </label>}
              {historyTab === 'internal' && archiveNote && <div role="status" className="settings-note">{archiveNote}</div>}
            </div>

            {historyTab === 'internal' ? (
              filteredSessionHistory.length === 0 && (internalLoading || internalMaintenance.phase === 'running' || (hasHistorySearch && externalLoading)) ? (
                <div className="session-history-empty" role="status">
                  {language === 'zh-CN'
                    ? `正在安全整理历史 ${internalMaintenance.processed}/${internalMaintenance.total ?? '…'}`
                    : `Safely indexing history ${internalMaintenance.processed}/${internalMaintenance.total ?? '…'}`}
                </div>
              ) : !loadOlderHistory && filteredSessionHistory.length === 0 && filteredExternalSessions.length === 0 ? (
                <div className="session-history-empty">
                  {hasHistorySearch ? text.noMatchingSessionHistory : text.noSessionHistory}
                  {internalMaintenance.phase === 'degraded' && internalMaintenance.skipped > 0
                    ? language === 'zh-CN'
                      ? `（已跳过 ${internalMaintenance.skipped} 个异常或过大的归档）`
                      : ` (${internalMaintenance.skipped} damaged or oversized archives skipped)`
                    : ''}
                </div>
              ) : (
                <>
                  {internalMaintenance.phase === 'running' ? (
                    <div className="session-history-empty" role="status">
                      {language === 'zh-CN'
                        ? `仍在后台整理 ${internalMaintenance.processed}/${internalMaintenance.total ?? '…'}`
                        : `Still indexing ${internalMaintenance.processed}/${internalMaintenance.total ?? '…'}`}
                    </div>
                  ) : null}
                  {filteredSessionHistory.map((entry) => {
                    const titleButton = <button
                      key={entry.id}
                      type="button"
                      className={`session-history-item is-${getSessionHistoryLifecycle(entry)}`}
                      disabled={historyBusy}
                      title={entry.title}
                      onMouseDown={(event) => handleRestoreSessionHistoryPress(event, entry.id)}
                      onClick={() => handleRestoreSessionHistoryClick(entry.id)}
                      onContextMenu={(event) => handleHistoryEntryContextMenu(event, entry)}
                    >
                      <span className="session-history-title-row">
                        <span className="session-history-title">{entry.title}</span>
                        <span className="session-history-status">
                          {entry.archiveKind || entry.id.startsWith('idle-') ? (archiveText.archived) : getSessionHistoryLifecycleLabel(entry, language)}
                        </span>
                      </span>
                      <span className="session-history-meta">
                        {getProviderLabel(language, entry.provider)}
                        {' · '}
                        {formatLocalizedDateTime(language, entry.archivedAt)}
                        {getSessionHistoryDisplayMessageCount(entry) > 0
                          ? ` · ${getSessionHistoryDisplayMessageCount(entry)} msgs`
                          : ''}
                      </span>
                    </button>
                    const hit = entry.hit
                    if (!hit || !hasHistorySearch) return titleButton
                    return (
                      <div className="session-history-result" key={entry.id}>
                        {titleButton}
                        <button
                          type="button"
                          className="session-history-hit"
                          disabled={historyBusy}
                          title={text.historyJumpToMessage}
                          onMouseDown={(event) => handleRestoreSessionHistoryPress(event, entry.id, hit)}
                          onClick={() => handleRestoreSessionHistoryClick(entry.id, hit)}
                          onContextMenu={(event) => handleHistoryEntryContextMenu(event, entry)}
                        >
                          <span><bdi>{hit.before.replace(/\s+/g, ' ')}</bdi></span>
                          <mark>{hit.match}</mark>
                          <span>{hit.after.replace(/\s+/g, ' ')}</span>
                        </button>
                      </div>
                    )
                  })}
                </>
              )
            ) : null}
            {historyTab === 'internal' && loadOlderHistory && (
              <button type="button" className="session-history-tab" onClick={loadOlderHistory.run}>
                {loadOlderHistory.retry
                  ? archiveText.retry
                  : archiveText.older}
              </button>
            )}
            {historyTab === 'internal' && (externalLoading || filteredExternalSessions.length === 0) ? null : externalLoading ? (
              <div className="session-history-empty">{text.loadingExternalHistory}</div>
            ) : filteredExternalSessions.length === 0 ? (
              <div className="session-history-empty">
                {hasHistorySearch ? text.noMatchingExternalHistory : text.noExternalHistory}
              </div>
            ) : (
              filteredExternalSessions.map((session) => (
                <button
                  key={session.id}
                  type="button"
                  className="session-history-item"
                  title={session.title}
                  disabled={importingSessionId === session.id}
                  onMouseDown={(event) => handleImportExternalSessionPress(event, session)}
                  onClick={() => handleImportExternalSessionClick(session)}
                >
                  <span className="session-history-title">{session.title}</span>
                  <span className="session-history-meta">
                    {historyTab === 'internal' ? `${text.externalHistory} · ` : ''}
                    {getProviderLabel(language, session.provider)}
                    {' · '}
                    {formatLocalizedDateTime(language, session.updatedAt)}
                    {` · ${session.messageCount} msgs`}
                    {importingSessionId === session.id ? ` · ${text.importingSession}` : ''}
                  </span>
                </button>
              ))
            )}
          </div>
        )}

        {historyEntryMenu && historyEntryMenuPosition && typeof document !== 'undefined'
          ? createPortal(
              <div
                ref={historyEntryMenuRef}
                role="menu"
                className="pane-tab-context-menu session-history-context-menu"
                style={{ left: historyEntryMenuPosition.left, top: historyEntryMenuPosition.top }}
              >
                {onArchiveHistoryEntry && canArchive(historyEntryMenu.entry) && (
                  <button type="button" role="menuitem" onClick={confirmArchiveHistoryEntry}>
                    {text.archiveSessionHistoryEntry}
                  </button>
                )}
                {onDeleteHistoryEntry && (
                  <button type="button" role="menuitem" className="is-danger" onClick={confirmDeleteHistoryEntry}>
                    {archiveText.deleteEntry}
                  </button>
                )}
              </div>,
              document.body,
            )
          : null}
      </header>

      <div className="column-body">
        <LayoutRenderer
          column={column}
          subagentColumns={subagentColumns}
          node={column.layout}
          getSubagentChildTabs={getSubagentChildTabs}
          onNavigateToCard={onNavigateToCard}
          providers={providers}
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
          resolveDefaultReasoningEffort={resolveDefaultReasoningEffort}
          defaultAdminAccess={defaultAdminAccess}
          onSetAutoUrgeEnabled={onSetAutoUrgeEnabled}
          onAddTab={onAddTab}
          onSplitPane={onSplitPane}
          onSplitMoveTab={onSplitMoveTab}
          onCloseTab={onCloseTab}
          onMoveTab={onMoveTab}
          onReorderTab={onReorderTab}
          onSetActiveTab={onSetActiveTab}
          onResizePane={onResizePane}
          onActivatePane={onActivatePane}
          onChangeCardModel={onChangeCardModel}
          onChangeCardReasoningEffort={onChangeCardReasoningEffort}
          onToggleCardPlanMode={onToggleCardPlanMode}
          onToggleCardThinking={onToggleCardThinking}
          onToggleCardCollapsed={onToggleCardCollapsed}
          onMarkCardRead={onMarkCardRead}
          onChangeCardDraft={onChangeCardDraft}
          onChangeCardStickyNote={onChangeCardStickyNote}
          stickyNoteArchivedContent={stickyNoteArchivedContent}
          automationBoardActions={automationBoardActions}
          automationBoardWorkspace={automationBoardWorkspace}
          stickyNoteArchivedViewState={stickyNoteArchivedViewState}
          onPatchCard={onPatchCard}
          onChangeCardTitle={onChangeCardTitle}
          onSendMessage={onSendMessage}
          onStopMessage={onStopMessage}
          onCancelQueuedSends={onCancelQueuedSends}
          onChangeQueuedSend={onChangeQueuedSend}
          onSendNextQueuedNow={onSendNextQueuedNow}
          onCancelWakeTimerBatch={onCancelWakeTimerBatch}
          onWakeTimerBatchNow={onWakeTimerBatchNow}
          onManualRecoverStream={onManualRecoverStream}
          onForkConversation={onForkConversation}
          onContinueLoopRun={onContinueLoopRun}
        onOpenFile={onOpenFile}
        onOpenAgentSession={onOpenAgentSession}
        cardRecoveryStatuses={cardRecoveryStatuses}
        queuedSendSummaries={queuedSendSummaries}
      />
      </div>

      <div
        className="column-resize-handle"
        onPointerDown={handleColumnResizeStart}
        title={text.resizeColumn}
      />
    </section>
  )
}

export const WorkspaceColumn = memo(WorkspaceColumnView, areWorkspaceColumnPropsEqual)
WorkspaceColumn.displayName = 'WorkspaceColumn'

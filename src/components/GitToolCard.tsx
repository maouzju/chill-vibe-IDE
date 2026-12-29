import {
  startTransition,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react'

import {
  fetchGitStatusPreview,
  fetchGitStatus,
  initGitWorkspace,
} from '../api'
import {
  dispatchOpenSettings,
  dispatchPickWorkspace,
  findEnclosingColumnId,
  getGitMissingCopy,
  getSelectWorkspaceButtonLabel,
} from '../onboarding-guidance'
import { defaultGitToolCardSize, minGitToolCardSize } from '../../shared/default-state'
import {
  defaultCodexChatSettings,
  type CodexChatSettings,
} from '../../shared/codex-chat-settings'
import type { AppLanguage, GitStatus, ModelPromptRule } from '../../shared/schema'
import { getGitLocaleText } from '../../shared/i18n'
import {
  errorMessage,
  computeTotalStats,
  getRepositoryName,
  shouldShowConflictBanner,
  shouldShowGitSyncButton,
} from './git-utils'
import { GitFullDialog, type GitFullDialogMode } from './GitFullDialog'
import { GitAgentPanel } from './GitAgentPanel'
import { GitNotice } from './GitFailureText'
import { GitSyncPanel } from './GitSyncPanel'
import { HoverTooltip } from './HoverTooltip'
import { useFilePathContextMenu } from './use-file-path-context-menu'
import { GitBranchIcon } from './Icons'
import {
  gitOperationHub,
  type GitAgentSessionHandle,
  type GitAgentSessionRequest,
  type GitOperationContext,
  type GitOperationNotice as NoticeState,
} from './git-operation-hub'
import {
  getGitDashboardFileListWindow,
  getGitDashboardVisibleChanges,
} from './git-dashboard-windowing'
import {
  resolveExternalGitRefreshDelay,
  subscribeGitWorkspaceChange,
} from './git-external-change-signal'
import {
  gitStatusRefreshThrottleMs,
  mergeGitStatusPreservingPreviews,
  needsFullGitStatusFetch,
  resolveGitStatusFidelity,
  resolveGitStatusRefreshPlan,
  shouldRefreshGitStatus,
  type GitStatusFidelity,
  type GitStatusRefreshTrigger,
} from './git-status-previews'

const isIndexLockFailure = (notice: NoticeState | null) =>
  notice?.tone === 'error' && /\bindex\.lock\b/i.test(notice.message)

export type GitInfoSummary = {
  repoName: string
  branch: string
  ahead: number
  behind: number
}

type GitToolCardProps = {
  workspacePath: string
  language: AppLanguage
  gitAgentModel: string
  systemPrompt: string
  modelPromptRules?: ModelPromptRule[]
  codexChatSettings?: CodexChatSettings
  crossProviderSkillReuseEnabled: boolean
  isActive?: boolean
  requestedHeight: number
  onCompactHeightChange?: (height: number) => void
  onAgentPanelToggle?: (open: boolean) => void
  onGitInfoChange?: (info: GitInfoSummary | null) => void
  onOpenFile?: (relativePath: string, options?: { line?: number }) => void
  onOpenAgentSession?: (request: GitAgentSessionRequest) => boolean | GitAgentSessionHandle
}

const legacyGitToolCompactHeight = 190
const gitCompactBottomPadding = 12
const serverNotRepositoryNote = 'This workspace is not a Git repository yet.'
const compactableGitCardHeights = new Set([
  minGitToolCardSize,
  defaultGitToolCardSize,
  legacyGitToolCompactHeight,
  380,
  440,
  470,
  560,
])

export const GitToolCard = ({
  workspacePath,
  language,
  gitAgentModel,
  systemPrompt,
  modelPromptRules = [],
  codexChatSettings = defaultCodexChatSettings,
  crossProviderSkillReuseEnabled,
  isActive = true,
  requestedHeight,
  onCompactHeightChange,
  onAgentPanelToggle,
  onGitInfoChange,
  onOpenFile,
  onOpenAgentSession,
}: GitToolCardProps) => {
  const text = useMemo(() => getGitLocaleText(language), [language])

  // 已改动文件行复用聊天转录那套右键菜单（打开文件 / 打开文件位置 / 复制路径），
  // 靠 data-open-file-path 标记识别目标，不再为 git 卡片单独铺一条回调链路。
  const {
    handleContextMenu: handleFilePathContextMenu,
    handleClick: handleFilePathClick,
    menu: filePathContextMenu,
  } =
    useFilePathContextMenu({ language, workspacePath, onOpenFile })

  // 进行中的 git 操作（AI 分析、策略执行、同步、快速提交）全部住在 gitOperationHub 里，
  // 卡片被拖到别的 pane / unmount 时操作继续跑，remount 后从快照恢复画面。
  const subscribeToHub = useCallback(
    (listener: () => void) => gitOperationHub.subscribe(workspacePath, listener),
    [workspacePath],
  )
  const getHubSnapshot = useCallback(
    () => gitOperationHub.getSnapshot(workspacePath),
    [workspacePath],
  )
  const operationState = useSyncExternalStore(subscribeToHub, getHubSnapshot, getHubSnapshot)
  const {
    agentPanelOpen,
    agentPhase,
    syncPanelOpen,
    syncStep,
    blockedFiles,
    commitingBlocked,
    commitNewPending,
  } = operationState

  const operationContext = useMemo<GitOperationContext>(
    () => ({
      workspacePath,
      language,
      gitAgentModel,
      systemPrompt,
      modelPromptRules,
      codexChatSettings,
      crossProviderSkillReuseEnabled,
      openAgentSession: onOpenAgentSession,
    }),
    [
      crossProviderSkillReuseEnabled,
      codexChatSettings,
      gitAgentModel,
      language,
      modelPromptRules,
      onOpenAgentSession,
      systemPrompt,
      workspacePath,
    ],
  )

  const [gitStatus, setGitStatus] = useState<GitStatus | null>(
    () => gitOperationHub.getSnapshot(workspacePath).lastStatus,
  )
  const [loadState, setLoadState] = useState<'idle' | 'loading' | 'preview' | 'ready' | 'error'>(
    () => (gitOperationHub.getSnapshot(workspacePath).lastStatus ? 'ready' : 'idle'),
  )
  const [notice, setNotice] = useState<NoticeState | null>(null)
  const [fullDialogMode, setFullDialogMode] = useState<GitFullDialogMode | null>(null)
  const [createRepoPending, setCreateRepoPending] = useState(false)
  const [fileListMetrics, setFileListMetrics] = useState({ scrollTop: 0, clientHeight: 0 })
  const cardRef = useRef<HTMLDivElement>(null)
  const fileListRef = useRef<HTMLDivElement>(null)
  const gitStatusRef = useRef<GitStatus | null>(null)
  const refreshingRef = useRef(false)
  const refreshingWorkspacePathRef = useRef('')
  const autoCompactedRef = useRef(false)
  const activeRefreshIdRef = useRef(0)
  // 自动刷新的节流时钟；聚焦和 tab 激活共用同一个，否则来回切 tab 就能绕过节流。
  const lastRefreshRef = useRef(0)
  // 外部变化信号被节流 / 在途顺延后还没兑现的那一发。
  const externalRefreshOwedRef = useRef(false)
  // 当前这份 gitStatus 里的 patch 是服务端刚算的，还是自动刷新时从上一轮 merge 回来的旧内容。
  const statusFidelityRef = useRef<GitStatusFidelity>('preview')

  useEffect(() => {
    gitStatusRef.current = gitStatus
  }, [gitStatus])

  // 每次落地新 status 都同步更新 ref：refreshStatus 内部会在同一个 tick 里连着读它做 merge，
  // 靠上面那个 effect（渲染后才跑）会读到上一轮的旧值。
  const applyStatus = useCallback((nextStatus: GitStatus, fidelity: GitStatusFidelity) => {
    gitStatusRef.current = nextStatus
    statusFidelityRef.current = fidelity
  }, [])

  const refreshStatus = useCallback(async (
    nextNotice?: NoticeState | null,
    options?: { trigger?: GitStatusRefreshTrigger },
  ) => {
    const nextWorkspacePath = workspacePath.trim()

    if (!nextWorkspacePath) {
      activeRefreshIdRef.current += 1
      refreshingRef.current = false
      refreshingWorkspacePathRef.current = ''
      gitStatusRef.current = null
      statusFidelityRef.current = 'preview'
      startTransition(() => {
        setGitStatus(null)
        setLoadState('idle')
        setNotice(nextNotice ?? null)
      })
      return
    }

    if (refreshingRef.current && refreshingWorkspacePathRef.current === nextWorkspacePath) {
      if (nextNotice !== undefined) {
        startTransition(() => {
          setNotice(nextNotice)
        })
      }
      return
    }
    refreshingRef.current = true
    refreshingWorkspacePathRef.current = nextWorkspacePath
    const refreshId = activeRefreshIdRef.current + 1
    activeRefreshIdRef.current = refreshId

    setLoadState((current) =>
      gitStatusRef.current?.workspacePath === nextWorkspacePath ? current : 'loading',
    )

    const hasCurrentWorkspaceStatus = gitStatusRef.current?.workspacePath === nextWorkspacePath
    const plan = resolveGitStatusRefreshPlan({
      trigger: options?.trigger ?? 'manual',
      hasStatusForWorkspace: hasCurrentWorkspaceStatus,
    })

    const priorNotice = gitOperationHub.getSnapshot(nextWorkspacePath).notice
    const clearResolvedLock = (status: GitStatus) => {
      if (status.isRepository && status.clean && isIndexLockFailure(priorNotice)
        && gitOperationHub.getSnapshot(nextWorkspacePath).notice === priorNotice) {
        gitOperationHub.clearNotice(nextWorkspacePath)
      }
    }

    let previewResolved = false

    try {
      if (plan.preview) {
        try {
          const previewStatus = await fetchGitStatusPreview(nextWorkspacePath)

          if (activeRefreshIdRef.current === refreshId) {
            previewResolved = true
            const previousStatus = gitStatusRef.current
            // 轻量刷新不带 diff，把上一轮的 patch / 行数合并回来，
            // 否则紧凑卡片的 +/- 统计会闪成 "+? / -?"，下游消费方也会突然拿到空 patch。
            const mergedStatus =
              previousStatus?.workspacePath === previewStatus.workspacePath
                ? mergeGitStatusPreservingPreviews(previousStatus, previewStatus)
                : previewStatus

            applyStatus(mergedStatus, 'preview')
            clearResolvedLock(mergedStatus)
            startTransition(() => {
              setGitStatus(mergedStatus)
              setLoadState('preview')
              setNotice(nextNotice ?? null)
            })
          }
        } catch (error) {
          if (!plan.full) {
            throw error
          }
          // The full status request below still owns the final error message.
        }
      }

      if (!plan.full) {
        return
      }

      const nextStatus = await fetchGitStatus(nextWorkspacePath)

      if (activeRefreshIdRef.current !== refreshId) {
        return
      }

      applyStatus(nextStatus, resolveGitStatusFidelity(nextStatus))
      gitOperationHub.reportStatus(nextWorkspacePath, nextStatus)
      clearResolvedLock(nextStatus)
      startTransition(() => {
        setGitStatus(nextStatus)
        setLoadState('ready')
        setNotice(nextNotice ?? null)
      })
    } catch (error) {
      if (activeRefreshIdRef.current !== refreshId) {
        return
      }

      startTransition(() => {
        setLoadState(previewResolved ? 'preview' : 'error')
        setNotice({
          tone: 'error',
          message: errorMessage(error, text.refreshError),
        })
      })
    } finally {
      if (activeRefreshIdRef.current === refreshId) {
        refreshingRef.current = false
        refreshingWorkspacePathRef.current = ''
      }
    }
  }, [applyStatus, text.refreshError, workspacePath])

  // 自动刷新（聚焦、tab 激活）的唯一入口：一个节流时钟 + 真正的 in-flight 去重。
  // 之所以不复用 isBusy：setLoadState 只在 workspacePath 变化时才置 'loading'，
  // 请求在途期间 isBusy 仍然是 false，拿它当去重等于没有去重。
  const requestAutoRefresh = useCallback((clearHubNotice: boolean) => {
    const nextWorkspacePath = workspacePath.trim()
    const now = Date.now()
    const decision = shouldRefreshGitStatus({
      now,
      lastRefreshAt: lastRefreshRef.current,
      inFlight: refreshingRef.current || createRepoPending || commitNewPending,
      hasWorkspace: nextWorkspacePath.length > 0,
    })

    if (!decision.shouldRefresh) {
      return
    }

    externalRefreshOwedRef.current = false
    lastRefreshRef.current = now

    if (clearHubNotice && !isIndexLockFailure(gitOperationHub.getSnapshot(workspacePath).notice)) {
      gitOperationHub.clearNotice(workspacePath)
    }

    void refreshStatus(undefined, { trigger: 'auto' })
  }, [commitNewPending, createRepoPending, refreshStatus, workspacePath])

  useEffect(() => {
    if (!isActive) {
      return
    }

    requestAutoRefresh(false)
  }, [isActive, requestAutoRefresh])

  // 外部变化信号：同仓库的会话跑完一条命令 / 回合结束（App.tsx 发），或窗口从别处切回来。
  // 没有它，卡片常驻并排时 agent 在隔壁提交完，这里还挂着提交前的列表（2026-11-18 用户报）。
  // 信号不能丢只能顺延（见 resolveExternalGitRefreshDelay）；非激活时不用管，重新激活那一下自己会刷。
  useEffect(() => {
    if (!isActive || !workspacePath.trim()) {
      // 后台没有订阅，恢复时若还在节流窗口或旧请求在途，必须留一次补读。
      externalRefreshOwedRef.current = Boolean(workspacePath.trim())
      return
    }

    let timer: ReturnType<typeof setTimeout> | null = null
    const pump = () => {
      if (timer !== null) {
        clearTimeout(timer)
        timer = null
      }

      const now = Date.now()
      const delayMs = resolveExternalGitRefreshDelay({
        now,
        lastRefreshAt: lastRefreshRef.current,
        inFlight: refreshingRef.current || createRepoPending || commitNewPending,
        throttleMs: gitStatusRefreshThrottleMs,
      })

      if (delayMs > 0) {
        externalRefreshOwedRef.current = true
        timer = setTimeout(pump, delayMs)
        return
      }

      externalRefreshOwedRef.current = false
      lastRefreshRef.current = now
      void refreshStatus(undefined, { trigger: 'auto' })
    }

    // 2026-12-29 并发提交：占锁进程可能在窗口保持聚焦时完成，没有下一次外部信号。
    // 只在锁失败后限次复查，复用节流和在途合并，不重复提交或常驻轮询。
    const retries = isIndexLockFailure(operationState.notice) && !commitNewPending
      ? [1, 2, 4, 8, 16].map((factor) => setTimeout(pump, factor * gitStatusRefreshThrottleMs))
      : []
    const unsubscribe = subscribeGitWorkspaceChange(workspacePath, pump)
    window.addEventListener('focus', pump)

    // 依赖变化（如提交 pending 翻转）会重跑本 effect 并清掉定时器，欠着的那一发在这里补上。
    const recheckFailure = !commitNewPending && operationState.notice?.tone === 'error'
      && !isIndexLockFailure(operationState.notice)
    if (externalRefreshOwedRef.current || recheckFailure) {
      pump()
    }

    return () => {
      retries.forEach((retry) => clearTimeout(retry))
      unsubscribe()
      window.removeEventListener('focus', pump)
      if (timer !== null) {
        clearTimeout(timer)
      }
    }
  }, [commitNewPending, createRepoPending, isActive, operationState.notice, refreshStatus, workspacePath])

  // 后台操作（同步、提交、策略执行）在 hub 里完成后回写的最新仓库状态
  useEffect(() => {
    const nextStatus = operationState.lastStatus
    if (!nextStatus || nextStatus === gitStatusRef.current) {
      return
    }

    activeRefreshIdRef.current += 1
    refreshingRef.current = false
    refreshingWorkspacePathRef.current = ''
    applyStatus(nextStatus, resolveGitStatusFidelity(nextStatus))
    startTransition(() => {
      setGitStatus(nextStatus)
      setLoadState('ready')
    })
  }, [applyStatus, operationState.lastStatus])

  useEffect(() => {
    onAgentPanelToggle?.(agentPanelOpen)
  }, [agentPanelOpen, onAgentPanelToggle])

  useLayoutEffect(() => {
    if (autoCompactedRef.current || agentPanelOpen || !onCompactHeightChange) {
      return
    }

    if (!compactableGitCardHeights.has(requestedHeight)) {
      return
    }

    const card = cardRef.current
    const compactContent = card?.matches('.git-tool-empty-state')
      ? card
      : (card?.querySelector('.git-dashboard-compact-content, .git-dashboard-empty') as HTMLDivElement | null)

    if (!card || !compactContent) {
      return
    }

    const cardRect = card.getBoundingClientRect()
    const compactContentRect = compactContent.getBoundingClientRect()
    const contentHeight = Math.max(
      compactContent.scrollHeight,
      Math.ceil(compactContentRect.bottom - cardRect.top),
    )
    const compactHeight = Math.max(
      minGitToolCardSize,
      Math.ceil(contentHeight + gitCompactBottomPadding),
    )

    if (requestedHeight - compactHeight < 24) {
      return
    }

    autoCompactedRef.current = true
    onCompactHeightChange(compactHeight)
  }, [agentPanelOpen, gitStatus, loadState, notice, onCompactHeightChange, requestedHeight, syncPanelOpen])

  const hasWorkspace = workspacePath.trim().length > 0
  const isBusy = loadState === 'loading' || commitNewPending || createRepoPending
  const hasFloatingPanelOpen = agentPanelOpen || syncPanelOpen
  const createRepoButtonLabel = language === 'zh-CN' ? '创建 Git 仓库' : 'Create Git Repository'
  const creatingRepoButtonLabel = language === 'zh-CN' ? '正在创建 Git 仓库...' : 'Creating Git repository...'
  const createRepoSuccessMessage = language === 'zh-CN' ? '已创建 Git 仓库。' : 'Created a new Git repository.'
  const createRepoErrorMessage = language === 'zh-CN' ? '无法创建 Git 仓库。' : 'Unable to create the Git repository.'
  const notRepoKicker = language === 'zh-CN' ? '还没开始版本管理' : 'Version control is not started'
  const notRepoPathLabel = language === 'zh-CN' ? '工作区' : 'Workspace'
  const notRepoHintLabel = language === 'zh-CN' ? '创建后会开启这些 Git 功能' : 'Git features enabled after setup'
  const notRepoHints = language === 'zh-CN'
    ? ['初始化 .git', '查看改动', 'AI 分析提交']
    : ['Initialize .git', 'Review changes', 'AI commit help']
  const normalizeNotRepoMessage = (message?: string) => {
    if (!message || message === serverNotRepositoryNote) {
      return text.notRepoCopy
    }

    return message
  }
  // 后台操作产生的通知优先展示，其次才是本卡片本地的刷新错误等提示
  const displayNotice = operationState.notice ?? notice

  // 真实聚焦意图才刷新（节流 3s、in-flight 去重都在 requestAutoRefresh 里）。
  // 这里刻意没有 onMouseEnter：鼠标划过卡片就打一发主进程全量 git 管线，
  // 是本次卡顿事故里最离谱的过度触发。
  // 2026-09-20：根节点必须带 tabIndex={-1}。React 的 onFocus 靠子元素冒泡，根节点自身不可聚焦时
  // 只有点到按钮才会刷新，点文件列表/标题/空白处毫无反应，用户感受就是"聚焦更新没生效"。
  // 不能改成 onClick：focus 语义天然覆盖键盘 Tab 进卡片，且 -1 不进入 Tab 序列不打扰导航。
  const handleCardFocus = useCallback(() => {
    requestAutoRefresh(true)
  }, [requestAutoRefresh])
  const syncFileListMetrics = useCallback(() => {
    const node = fileListRef.current
    if (!node) {
      return
    }

    setFileListMetrics((current) => {
      const next = {
        scrollTop: node.scrollTop,
        clientHeight: node.clientHeight,
      }

      return current.scrollTop === next.scrollTop && current.clientHeight === next.clientHeight
        ? current
        : next
    })
  }, [])
  const repositoryName = getRepositoryName(gitStatus?.repoRoot ?? workspacePath)
  const totalStats = useMemo(() => computeTotalStats(gitStatus?.changes ?? []), [gitStatus?.changes])
  const totalStatsLabel = totalStats.hasKnownLineStats
    ? text.totalAddRemove(totalStats.added ?? 0, totalStats.removed ?? 0)
    : '+? / -?'
  const fileListWindow = useMemo(
    () =>
      gitStatus && !gitStatus.clean
        ? getGitDashboardFileListWindow({
            changeCount: gitStatus.changes.length,
            viewportHeight: fileListMetrics.clientHeight,
            scrollTop: fileListMetrics.scrollTop,
          })
        : null,
    [fileListMetrics.clientHeight, fileListMetrics.scrollTop, gitStatus],
  )
  const virtualizedFileListWindow = fileListWindow?.isVirtualized ? fileListWindow : null
  const isFileListVirtualized = virtualizedFileListWindow !== null
  const visibleGitChanges = useMemo(() => {
    if (!gitStatus || gitStatus.clean) {
      return []
    }

    return getGitDashboardVisibleChanges(gitStatus.changes, fileListWindow)
  }, [fileListWindow, gitStatus])

  const prevGitInfoRef = useRef<GitInfoSummary | null>(null)

  useEffect(() => {
    if (!onGitInfoChange || !isActive) return
    if (gitStatus?.isRepository) {
      const next: GitInfoSummary = {
        repoName: repositoryName,
        branch: gitStatus.branch,
        ahead: gitStatus.ahead,
        behind: gitStatus.behind,
      }
      const prev = prevGitInfoRef.current
      if (
        prev &&
        prev.repoName === next.repoName &&
        prev.branch === next.branch &&
        prev.ahead === next.ahead &&
        prev.behind === next.behind
      ) {
        return
      }
      prevGitInfoRef.current = next
      onGitInfoChange(next)
    } else {
      if (prevGitInfoRef.current !== null) {
        prevGitInfoRef.current = null
        onGitInfoChange(null)
      }
    }
  }, [gitStatus, isActive, onGitInfoChange, repositoryName])

  useLayoutEffect(() => {
    if (!gitStatus || gitStatus.clean || !isFileListVirtualized) {
      return
    }

    syncFileListMetrics()
  }, [gitStatus, isFileListVirtualized, syncFileListMetrics])

  useEffect(() => {
    if (!gitStatus || gitStatus.clean || !isFileListVirtualized) {
      return
    }

    if (typeof ResizeObserver === 'undefined') {
      return
    }

    const observer = new ResizeObserver(() => {
      syncFileListMetrics()
    })
    const node = fileListRef.current
    if (node) {
      observer.observe(node)
    }

    return () => {
      observer.disconnect()
    }
  }, [gitStatus, isFileListVirtualized, syncFileListMetrics])

  const handleStatusChange = useCallback((nextStatus: GitStatus) => {
    activeRefreshIdRef.current += 1
    refreshingRef.current = false
    refreshingWorkspacePathRef.current = ''

    applyStatus(nextStatus, resolveGitStatusFidelity(nextStatus))
    gitOperationHub.reportStatus(workspacePath.trim(), nextStatus)
    startTransition(() => {
      setGitStatus(nextStatus)
      setLoadState('ready')
    })
  }, [applyStatus, workspacePath])

  // 常规自动刷新只带轻量状态，所以真正吃 patch 的入口（分析变更、重试分析）
  // 必须在开工前自己补一次全量 —— 这是本次改动唯一的真实回归风险点。
  // 拿不到全量就返回 null，宁可不跑，也不拿上一轮的旧 diff 去喂 AI。
  const ensureFullGitStatus = useCallback(async (): Promise<GitStatus | null> => {
    const nextWorkspacePath = workspacePath.trim()

    if (!nextWorkspacePath) {
      return null
    }

    if (
      !needsFullGitStatusFetch({
        status: gitStatusRef.current,
        workspacePath: nextWorkspacePath,
        trackedFidelity: statusFidelityRef.current,
      })
    ) {
      return gitStatusRef.current
    }

    try {
      const nextStatus = await fetchGitStatus(nextWorkspacePath)

      activeRefreshIdRef.current += 1
      refreshingRef.current = false
      refreshingWorkspacePathRef.current = ''
      lastRefreshRef.current = Date.now()

      applyStatus(nextStatus, resolveGitStatusFidelity(nextStatus))
      gitOperationHub.reportStatus(nextWorkspacePath, nextStatus)
      startTransition(() => {
        setGitStatus(nextStatus)
        setLoadState('ready')
      })

      return nextStatus
    } catch (error) {
      startTransition(() => {
        setNotice({
          tone: 'error',
          message: errorMessage(error, text.refreshError),
        })
      })

      return null
    }
  }, [applyStatus, text.refreshError, workspacePath])

  const handleCommitNew = useCallback(() => {
    void gitOperationHub.runCommitNew(operationContext)
  }, [operationContext])

  const handleCreateRepository = useCallback(async () => {
    const nextWorkspacePath = workspacePath.trim()

    if (!nextWorkspacePath || createRepoPending) {
      return
    }

    setCreateRepoPending(true)
    startTransition(() => {
      setNotice(null)
    })

    try {
      const result = await initGitWorkspace({ workspacePath: nextWorkspacePath })
      startTransition(() => {
        handleStatusChange(result.status)
        setNotice({
          tone: 'success',
          message: language === 'zh-CN' ? createRepoSuccessMessage : (result.message ?? createRepoSuccessMessage),
        })
      })
    } catch (error) {
      startTransition(() => {
        setNotice({
          tone: 'error',
          message: errorMessage(error, createRepoErrorMessage),
        })
      })
    } finally {
      setCreateRepoPending(false)
    }
  }, [
    createRepoErrorMessage,
    createRepoPending,
    createRepoSuccessMessage,
    handleStatusChange,
    language,
    workspacePath,
  ])

  const handleCloseAgentPanel = useCallback(() => {
    gitOperationHub.closeAgentPanel(workspacePath)
  }, [workspacePath])

  const renderNotRepositoryState = (message?: string) => (
    <div
      ref={cardRef}
      className="git-tool-card git-tool-empty-state git-onboarding-empty"
      tabIndex={-1}
      onFocus={handleCardFocus}
    >
      <div className="git-onboarding-header">
        <div className="git-onboarding-orb" aria-hidden="true">
          <GitBranchIcon />
        </div>
        <div className="git-onboarding-copy">
          <span className="git-onboarding-kicker">{notRepoKicker}</span>
          <strong className="git-onboarding-title">{text.notRepoTitle}</strong>
          <p>{normalizeNotRepoMessage(message)}</p>
        </div>
      </div>

      <div className="git-onboarding-path" title={workspacePath}>
        <span>{notRepoPathLabel}</span>
        <code>{workspacePath}</code>
      </div>

      <div className="git-onboarding-hints" aria-label={notRepoHintLabel}>
        {notRepoHints.map((hint) => (
          <span key={hint} className="git-onboarding-hint">{hint}</span>
        ))}
      </div>

      <div className="git-onboarding-actions">
        <button
          type="button"
          className="git-tool-button is-primary"
          onClick={() => void handleCreateRepository()}
          disabled={createRepoPending}
        >
          {createRepoPending ? creatingRepoButtonLabel : createRepoButtonLabel}
        </button>
        <button
          type="button"
          className="git-tool-button is-subtle"
          onClick={() => void refreshStatus()}
          disabled={createRepoPending}
        >
          {text.refresh}
        </button>
      </div>
    </div>
  )

  const renderGitMissingState = () => {
    const missingCopy = getGitMissingCopy(language)
    return (
      <div
        ref={cardRef}
        className="git-tool-card git-tool-empty-state git-onboarding-empty git-missing-empty"
        tabIndex={-1}
        onFocus={handleCardFocus}
      >
        <div className="git-onboarding-header">
          <div className="git-onboarding-orb" aria-hidden="true">
            <GitBranchIcon />
          </div>
          <div className="git-onboarding-copy">
            <span className="git-onboarding-kicker">{missingCopy.kicker}</span>
            <strong className="git-onboarding-title">{missingCopy.title}</strong>
            <p>{missingCopy.description}</p>
          </div>
        </div>

        <div className="git-onboarding-actions">
          <button
            type="button"
            className="git-tool-button is-primary"
            onClick={() => dispatchOpenSettings({ tab: 'settings', itemId: 'environment' })}
          >
            {missingCopy.openEnvironment}
          </button>
          <button
            type="button"
            className="git-tool-button is-subtle"
            onClick={() => void refreshStatus()}
          >
            {text.refresh}
          </button>
        </div>
      </div>
    )
  }

  // ── Early returns ────────────────────────────────────────────────────────

  if (!hasWorkspace) {
    return (
      <div ref={cardRef} className="git-tool-card git-tool-empty-state">
        <strong>{text.noWorkspaceTitle}</strong>
        <p>{text.noWorkspaceCopy}</p>
        <button
          type="button"
          className="git-tool-button is-primary"
          onClick={(event) => dispatchPickWorkspace(findEnclosingColumnId(event.currentTarget))}
        >
          {getSelectWorkspaceButtonLabel(language)}
        </button>
      </div>
    )
  }

  if (!gitStatus && loadState === 'loading') {
    return (
      <div ref={cardRef} className="git-tool-card git-tool-empty-state">
        <strong>{text.loading}</strong>
      </div>
    )
  }

  if (!gitStatus) {
    return (
      <div
        ref={cardRef}
        className="git-tool-card git-tool-empty-state"
        tabIndex={-1}
        onFocus={handleCardFocus}
      >
        <strong>{text.notRepoTitle}</strong>
        <p>{notice?.message ?? text.notRepoCopy}</p>
        <button type="button" className="git-tool-button" onClick={() => void refreshStatus()}>
          {text.refresh}
        </button>
      </div>
    )
  }

  if (gitStatus.gitMissing) {
    return renderGitMissingState()
  }

  if (!gitStatus.isRepository) {
    return renderNotRepositoryState(notice?.message ?? gitStatus.note)
  }

  const syncButton = shouldShowGitSyncButton(gitStatus) ? (
    <HoverTooltip content={text.syncTooltip}>
      <button
        type="button"
        className="git-tool-button"
        disabled={isBusy || syncPanelOpen || agentPanelOpen || blockedFiles !== null || commitingBlocked}
        onClick={() => void gitOperationHub.beginSync(operationContext)}
      >
        {text.sync}
        {(gitStatus.ahead > 0 || gitStatus.behind > 0) ? (
          <span className="git-sync-counts">
            {gitStatus.ahead > 0 ? <span className="git-sync-ahead">↑{gitStatus.ahead}</span> : null}
            {gitStatus.behind > 0 ? <span className="git-sync-behind">↓{gitStatus.behind}</span> : null}
          </span>
        ) : null}
      </button>
    </HoverTooltip>
  ) : null

  return (
    <div
      ref={cardRef}
      className={`git-tool-card${hasFloatingPanelOpen ? ' is-agent-panel-open' : ''}`}
      tabIndex={-1}
      onFocus={handleCardFocus}
    >
      {/* ── Notice ─────────────────────────────────────────────────────────── */}
      {displayNotice ? (
        displayNotice.transient ? (
          // 飘字走绝对定位浮层：成功提示不该把整张卡的内容往下顶一次、过两秒再弹回来
          <div className="git-tool-toast" role="status" aria-live="polite">
            <span className={`git-tool-toast-body is-${displayNotice.tone}`}>
              {displayNotice.message}
            </span>
          </div>
        ) : (
          <GitNotice notice={displayNotice} language={language} />
        )
      ) : null}

      {/* ── Conflict banner ────────────────────────────────────────────────── */}
      {shouldShowConflictBanner({ hasConflicts: gitStatus.hasConflicts, syncPanelOpen }) ? (
        <div className="git-tool-conflict-banner" role="alert">
          <strong>{text.conflicted}</strong>
          <p>{text.resolveConflicts}</p>
        </div>
      ) : null}

      {/* ── Change summary (top) ─────────────────────────────────────────── */}
      {gitStatus.clean ? (
        <div className="git-dashboard-empty">
          <div className="git-dashboard-empty-row">
            <span style={{ fontSize: '0.85em', opacity: 0.7 }}>{text.cleanTitle}</span>
            <div className="git-dashboard-actions-inline">
              {syncButton}
              <HoverTooltip content={text.openFullGitTooltip}>
                <button
                  type="button"
                  className="git-tool-button"
                  onClick={() => setFullDialogMode('full')}
                >
                  {text.openFullGit}
                </button>
              </HoverTooltip>
            </div>
          </div>
        </div>
      ) : (
        <div className="git-dashboard-compact-content">
          <div className="git-dashboard-summary-top">
            <div className="git-dashboard-summary-inline">
              <span className="git-dashboard-summary-count">
                {text.changedFiles(gitStatus.changes.length)}
              </span>
              <span className="git-dashboard-stats">
                {totalStatsLabel}
              </span>
            </div>
            <div className="git-dashboard-actions-bar">
              <div className="git-dashboard-actions-inline">
                {/* ── Action buttons ────────────────────────────────────────── */}
                <HoverTooltip content={text.commitNewTooltip}>
                  <button
                    type="button"
                    className="git-tool-button"
                    disabled={isBusy || gitStatus.clean || syncPanelOpen || agentPanelOpen}
                    onClick={handleCommitNew}
                  >
                    {text.commitNew}
                  </button>
                </HoverTooltip>
              {syncButton}
              <HoverTooltip content={text.openFullGitTooltip}>
                <button
                  type="button"
                  className="git-tool-button"
                  onClick={() => setFullDialogMode('full')}
                  >
                    {text.openFullGit}
                  </button>
                </HoverTooltip>
              </div>
            </div>
          </div>

          <div
            ref={fileListRef}
            className="git-dashboard-file-list"
            data-virtualized={isFileListVirtualized ? 'true' : 'false'}
            onScroll={isFileListVirtualized ? syncFileListMetrics : undefined}
            onContextMenu={handleFilePathContextMenu}
            onClick={handleFilePathClick}
          >
            {virtualizedFileListWindow && virtualizedFileListWindow.topSpacerHeight > 0 ? (
              <div
                aria-hidden="true"
                style={{
                  flex: '0 0 auto',
                  height: `${virtualizedFileListWindow.topSpacerHeight}px`,
                }}
              />
            ) : null}
            {visibleGitChanges.map((change) => (
              <span
                key={change.path}
                className="git-dashboard-file-item"
                title={change.path}
                data-open-file-path={change.path}
                data-open-file-reveal-only={change.kind === 'deleted' ? 'true' : undefined}
              >
                {change.kind === 'deleted' ? (
                  <>
                    <span>{language === 'en' ? 'Deleted' : '已删除'}</span>
                    <del>{change.path}</del>
                  </>
                ) : change.path}
              </span>
            ))}
            {virtualizedFileListWindow && virtualizedFileListWindow.bottomSpacerHeight > 0 ? (
              <div
                aria-hidden="true"
                style={{
                  flex: '0 0 auto',
                  height: `${virtualizedFileListWindow.bottomSpacerHeight}px`,
                }}
              />
            ) : null}
          </div>
        </div>
      )}

      {/* ── Agent panel (analysis summary + strategy cards) ────────────────── */}
      {agentPanelOpen && gitStatus && !gitStatus.clean ? (
        <div className="git-agent-panel-shell">
          <GitAgentPanel
            phase={agentPhase}
            language={language}
            onExecute={(strategy, index) => {
              void gitOperationHub.executeAgentStrategy(operationContext, strategy, index)
            }}
            onRetry={() => {
              void (async () => {
                const statusForRetry = await ensureFullGitStatus()
                if (statusForRetry) {
                  void gitOperationHub.openAgentAnalysis(operationContext, statusForRetry)
                }
              })()
            }}
            onClose={handleCloseAgentPanel}
          />
        </div>
      ) : null}

      {/* ── Blocked files confirmation ──────────────────────────────────── */}
      {blockedFiles !== null && !syncPanelOpen ? (
        <div className="git-agent-panel-shell">
          <div className="git-agent-panel">
            {commitingBlocked ? (
            <div className="git-agent-loading">
              <span>{text.syncStepCommit}</span>
            </div>
          ) : (
            <>
              <span>{text.syncConfirmCommitMessage(blockedFiles.length)}</span>
              <ul className="git-sync-blocked-files">
                {blockedFiles.map((f) => <li key={f}>{f}</li>)}
              </ul>
              <div className="git-agent-error-actions">
                <button
                  type="button"
                  className="git-tool-button"
                  onClick={() => void gitOperationHub.confirmBlockedCommit(operationContext)}
                >
                  {text.syncConfirmCommitYes}
                </button>
                <button
                  type="button"
                  className="git-tool-button"
                  onClick={() => gitOperationHub.dismissBlockedFiles(workspacePath)}
                >
                  {text.syncConfirmCommitNo}
                </button>
              </div>
            </>
          )}
          </div>
        </div>
      ) : null}

      {/* ── Sync panel ─────────────────────────────────────────────────────── */}
      {syncPanelOpen && gitStatus ? (
        <div className="git-agent-panel-shell">
          <GitSyncPanel
            step={syncStep}
            language={language}
            onRetry={() => void gitOperationHub.retrySync(operationContext)}
            onClose={() => gitOperationHub.closeSyncPanel(workspacePath)}
          />
        </div>
      ) : null}

      {/* ── Full dialog overlay ────────────────────────────────────────────── */}
      {/* patch 消费方之二：对话框自己在挂载 effect 里 fetchGitStatus 拉全量
          （GitFullDialog.tsx:303），并通过 onStatusChange 把全量结果回灌给本卡片，
          所以这里不再额外补一发全量 —— 补了就是同一份 diff 在主进程上算两遍。 */}
      {fullDialogMode ? (
        <GitFullDialog
          gitStatus={gitStatus}
          workspacePath={workspacePath}
          language={language}
          mode={fullDialogMode}
          onClose={() => setFullDialogMode(null)}
          onStatusChange={handleStatusChange}
        />
      ) : null}

      {filePathContextMenu}
    </div>
  )
}

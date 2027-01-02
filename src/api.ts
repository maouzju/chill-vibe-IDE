import { cliCompatStatusSchema, type CliCompatRequest, type CliCompatStatus } from '../shared/cli-compat'
import type { ProviderModelDiscovery } from '../shared/model-discovery'
import { z } from 'zod'

import {
  clearAccountResultSchema,
  providerLoginRunSchema,
  accountQuotaSchema,
  providerLoginStatusSchema,
  type ProviderLoginRun,
  type ProviderLoginStatus,
  claudeAgentStatusPushSchema,
  appSettingsSchema,
  attachmentUploadRequestSchema,
  appStateLoadResponseSchema,
  appStateSchema,
  ccSwitchImportRequestSchema,
  ccSwitchImportResponseSchema,
  closedWorkspaceLoadRequestSchema,
  closedWorkspaceLoadResponseSchema,
  closedWorkspaceSnapshotSchema,
  compactedCardHistoryLoadRequestSchema,
  compactedCardHistoryLoadResponseSchema,
  externalHistoryListRequestSchema,
  externalHistoryListResponseSchema,
  claudeUsageRequestSchema,
  claudeUsageResponseSchema,
  externalSessionLoadRequestSchema,
  externalSessionLoadResponseSchema,
  internalSessionHistoryLoadRequestSchema,
  internalSessionHistoryLoadResponseSchema,
  internalSessionHistoryDeleteRequestSchema,
  internalSessionHistoryHideRequestSchema,
  internalSessionHistoryListRequestSchema,
  internalSessionHistoryListResponseSchema,
  chatStartResponseSchema,
  forkSessionRequestSchema,
  nativeTurnCompletionRequestSchema,
  nativeTurnCompletionResponseSchema,
  forkSessionResponseSchema,
  gitCommitAllRequestSchema,
  gitCommitDiffRequestSchema,
  gitCommitDiffResponseSchema,
  gitCommitRequestSchema,
  gitCommitResponseSchema,
  gitDiscardRequestSchema,
  gitLogRequestSchema,
  gitLogResponseSchema,
  gitOperationResponseSchema,
  gitPullRequestSchema,
  gitPushRequestSchema,
  gitStageRequestSchema,
  gitStatusSchema,
  fileCreateRequestSchema,
  fileDeleteRequestSchema,
  fileMoveRequestSchema,
  fileRenameRequestSchema,
  fileSearchRequestSchema,
  fileSearchResponseSchema,
  imageAttachmentSchema,
  onboardingStatusSchema,
  workspaceAdminCommandSchema,
  remoteMonitorCommandSchema,
  remoteDispatchLinkSchema,
  type RemoteDispatchAccess,
  type RemoteDispatchLink,
  type WorkspaceAdminCommand,
  type WorkspaceSessionMirror,
  type RemoteMonitorCommand,
  providerStatusSchema,
  recentCrashRecoverySchema,
  rendererCrashCaptureRequestSchema,
  slashCommandRequestSchema,
  slashCommandSchema,
  stickyNoteDocumentSchema,
  stickyNoteListRequestSchema,
  stickyNoteListResponseSchema,
  stickyNoteRequestSchema,
  stickyNoteSaveRequestSchema,
  stickyNoteSearchRequestSchema,
  stickyNoteVersionDocumentSchema,
  stickyNoteVersionRequestSchema,
  setupRunRequestSchema,
  setupStatusSchema,
  ollamaJudgeRequestSchema,
  ollamaJudgeResponseSchema,
  ollamaPullRequestSchema,
  ollamaStatusSchema,
  ollamaTaskSchema,
  stateRecoverySelectionSchema,
  type AppStateLoadResponse,
  type AppSettings,
  type AppState,
  type AttachmentUploadRequest,
  type CcSwitchImportRequest,
  type CcSwitchImportResponse,
  type ChatRequest,
  type ChatStartResponse,
  type ClosedWorkspaceLoadRequest,
  type ClosedWorkspaceLoadResponse,
  type ClosedWorkspaceSnapshot,
  type CompactedCardHistoryLoadRequest,
  type CompactedCardHistoryLoadResponse,
  type ForkSessionRequest,
  type NativeTurnCompletionRequest,
  type NativeTurnCompletionResponse,
  type ExternalHistoryListRequest,
  type ExternalHistoryListResponse,
  type ClaudeUsageRequest,
  type ClaudeUsageResponse,
  type ExternalSessionLoadRequest,
  type ExternalSessionLoadResponse,
  type InternalSessionHistoryLoadRequest,
  type InternalSessionHistoryLoadResponse,
  type InternalSessionHistoryDeleteRequest,
  type InternalSessionHistoryHideRequest,
  type InternalSessionHistoryListRequest,
  type InternalSessionHistoryListResponse,
  type GitCommitAllRequest,
  type GitCommitDiffRequest,
  type GitCommitDiffResponse,
  type GitCommitRequest,
  type GitCommitResponse,
  type GitDiscardRequest,
  type GitLogRequest,
  type GitLogResponse,
  type GitOperationResponse,
  type GitPullRequest,
  type GitPushRequest,
  type GitStageRequest,
  type GitStatus,
  type FileCreateRequest,
  type FileDeleteRequest,
  type FileMoveRequest,
  type FileSearchEntry,
  type FileRenameRequest,
  type ImageAttachment,
  type OnboardingStatus,
  type Provider,
  type ProviderStatus,
  type RecentCrashRecovery,
  type RendererCrashCaptureRequest,
  type SetupRunRequestInput,
  type SetupStatus,
  type OllamaJudgeRequest,
  type OllamaJudgeResponse,
  type OllamaStatus,
  type OllamaTask,
  type SlashCommand,
  type SlashCommandRequest,
  type StateRecoverySelection,
  type StickyNoteDocument,
  type StickyNoteListRequest,
  type StickyNoteListResponse,
  type StickyNoteRequest,
  type StickyNoteSaveRequest,
  type StickyNoteSearchRequest,
  type StickyNoteVersionDocument,
  type StickyNoteVersionRequest,
  type StreamEventMap,
} from '../shared/schema'

type StreamHandlers = {
  onSession?: (payload: StreamEventMap['session']) => void
  onDelta?: (payload: StreamEventMap['delta']) => void
  onLog?: (payload: StreamEventMap['log']) => void
  onAssistantMessage?: (payload: StreamEventMap['assistant_message']) => void
  onActivity?: (payload: StreamEventMap['activity']) => void
  onContextUsage?: (payload: StreamEventMap['context_usage']) => void
  onCodexWait?: (payload: StreamEventMap['codex_wait']) => void
  onStats?: (payload: StreamEventMap['stats']) => void
  onDone?: (payload: StreamEventMap['done']) => void
  onError?: (payload: StreamEventMap['error'] & { recoverable?: boolean; transientOnly?: boolean }) => void
}

export type ChatStreamSource = {
  close: () => void
}

// 桌面桥流事件 → handler 的分发。error 必须显式匹配而不是 fall-through
// 兜底：服务端会新增事件种类（如镜像给手机监工的 user_message），电脑端
// 不认识的事件要安静忽略，不能把正常对话渲染成"出错"。
export const dispatchChatStreamEvent = (
  eventName: string,
  data: unknown,
  handlers: StreamHandlers,
) => {
  if (eventName === 'session') {
    handlers.onSession?.(data as StreamEventMap['session'])
  } else if (eventName === 'delta') {
    handlers.onDelta?.(data as StreamEventMap['delta'])
  } else if (eventName === 'log') {
    handlers.onLog?.(data as StreamEventMap['log'])
  } else if (eventName === 'assistant_message') {
    handlers.onAssistantMessage?.(data as StreamEventMap['assistant_message'])
  } else if (eventName === 'activity') {
    handlers.onActivity?.(data as StreamEventMap['activity'])
  } else if (eventName === 'context_usage') {
    handlers.onContextUsage?.(data as StreamEventMap['context_usage'])
  } else if (eventName === 'codex_wait') {
    handlers.onCodexWait?.(data as StreamEventMap['codex_wait'])
  } else if (eventName === 'stats') {
    handlers.onStats?.(data as StreamEventMap['stats'])
  } else if (eventName === 'done') {
    handlers.onDone?.(data as StreamEventMap['done'])
  } else if (eventName === 'error') {
    const errorPayload = data as StreamEventMap['error']
    handlers.onError?.({
      ...errorPayload,
      recoverable: errorPayload.recoverable ?? false,
    })
  }
}

const desktopBridgeUnavailableMessage = 'Electron desktop bridge is unavailable.'

const getDesktopApi = () =>
  typeof window !== 'undefined' ? window.electronAPI : undefined

const requireDesktopAction = <T extends (...args: never[]) => unknown>(
  action: T | undefined,
) => {
  if (typeof action !== 'function') {
    throw new Error(desktopBridgeUnavailableMessage)
  }

  return action
}

const readDesktop = async <T>(
  action: () => Promise<unknown>,
  parser: { parse: (value: unknown) => T },
) => {
  try {
    return parser.parse(await action())
  } catch (error) {
    throw error instanceof Error ? error : new Error(String(error))
  }
}

const desktopAppStateLoadResponseSchema = appStateLoadResponseSchema.or(appStateSchema).transform((value) =>
  'state' in value
    ? value
    : {
        state: value,
        recovery: {
          startup: null,
          recentCrash: null,
          interruptedSessions: null,
          promptVault: null,
        },
      },
)

export const fetchState = async (): Promise<AppStateLoadResponse> =>
  readDesktop(requireDesktopAction(getDesktopApi()?.fetchState), desktopAppStateLoadResponseSchema)

// ── Remote Monitor（手机远程监工，仅桌面端）──────────────────────────────────
const remoteMonitorStartResponseSchema = z.object({
  url: z.string().min(1),
  port: z.number().int(),
  token: z.string().min(1),
  lanFallback: z.boolean(),
  qrDataUrl: z.string().min(1),
})
export type RemoteMonitorStartResponse = z.infer<typeof remoteMonitorStartResponseSchema>

const remoteMonitorStatusSchema = z.object({
  running: z.boolean(),
  url: z.string().optional(),
  port: z.number().int().optional(),
  clientCount: z.number().int(),
})
export type RemoteMonitorStatusResponse = z.infer<typeof remoteMonitorStatusSchema>

export const isRemoteMonitorSupported = () =>
  typeof getDesktopApi()?.startRemoteMonitor === 'function'

export const startRemoteMonitor = async (): Promise<RemoteMonitorStartResponse> =>
  readDesktop(
    requireDesktopAction(getDesktopApi()?.startRemoteMonitor),
    remoteMonitorStartResponseSchema,
  )

export const stopRemoteMonitor = async (): Promise<void> => {
  await requireDesktopAction(getDesktopApi()?.stopRemoteMonitor)()
}

export const fetchRemoteMonitorStatus = async (): Promise<RemoteMonitorStatusResponse> =>
  readDesktop(
    requireDesktopAction(getDesktopApi()?.fetchRemoteMonitorStatus),
    remoteMonitorStatusSchema,
  )

// ── 局域网远程派发（docs/specs/lan-remote-dispatch，仅桌面端）─────────────────
export const isRemoteDispatchSupported = () =>
  typeof getDesktopApi()?.createRemoteDispatchLink === 'function'

export const createRemoteDispatchLink = async (request: {
  columnId: string
  access?: RemoteDispatchAccess
}): Promise<RemoteDispatchLink> =>
  remoteDispatchLinkSchema.parse(
    await requireDesktopAction(getDesktopApi()?.createRemoteDispatchLink)(request),
  )

export const revokeRemoteDispatchLink = async (id: string): Promise<void> => {
  await requireDesktopAction(getDesktopApi()?.revokeRemoteDispatchLink)(id)
}

export const setRemoteDispatchLinkAccess = async (
  id: string,
  access: RemoteDispatchAccess,
): Promise<RemoteDispatchLink | null> =>
  remoteDispatchLinkSchema
    .nullable()
    .parse(await requireDesktopAction(getDesktopApi()?.setRemoteDispatchLinkAccess)({ id, access }))

export const listRemoteDispatchLinks = async (): Promise<RemoteDispatchLink[]> =>
  z
    .array(remoteDispatchLinkSchema)
    .parse(await requireDesktopAction(getDesktopApi()?.listRemoteDispatchLinks)())

export const loadSessionHistoryEntry = async (
  request: InternalSessionHistoryLoadRequest,
): Promise<InternalSessionHistoryLoadResponse> => {
  const parsed = internalSessionHistoryLoadRequestSchema.parse(request)
  const fn = requireDesktopAction(getDesktopApi()?.loadSessionHistoryEntry)

  return readDesktop(() => fn(parsed), internalSessionHistoryLoadResponseSchema)
}

export const loadCompactedCardHistory = async (
  request: CompactedCardHistoryLoadRequest,
): Promise<CompactedCardHistoryLoadResponse> => {
  const parsed = compactedCardHistoryLoadRequestSchema.parse(request)
  const desktop = getDesktopApi()

  if (desktop?.loadCompactedCardHistory) {
    return readDesktop(
      () => desktop.loadCompactedCardHistory!(parsed),
      compactedCardHistoryLoadResponseSchema,
    )
  }

  const response = await fetch(`/api/compacted-card-history/${encodeURIComponent(parsed.cardId)}`)
  if (!response.ok) {
    throw new Error(`Failed to load compacted card history (${response.status}).`)
  }

  return compactedCardHistoryLoadResponseSchema.parse(await response.json())
}

export const saveClosedWorkspaceSnapshot = async (
  snapshot: ClosedWorkspaceSnapshot,
): Promise<ClosedWorkspaceSnapshot> => {
  const parsed = closedWorkspaceSnapshotSchema.parse(snapshot)
  const fn = requireDesktopAction(getDesktopApi()?.saveClosedWorkspaceSnapshot)
  return readDesktop(() => fn(parsed), closedWorkspaceSnapshotSchema)
}

export const loadClosedWorkspaceSnapshot = async (
  request: ClosedWorkspaceLoadRequest,
): Promise<ClosedWorkspaceLoadResponse> => {
  const parsed = closedWorkspaceLoadRequestSchema.parse(request)
  const fn = requireDesktopAction(getDesktopApi()?.loadClosedWorkspaceSnapshot)
  return readDesktop(() => fn(parsed), closedWorkspaceLoadResponseSchema)
}

export const listInternalSessionHistory = async (
  request: InternalSessionHistoryListRequest,
): Promise<InternalSessionHistoryListResponse> => {
  const parsed = internalSessionHistoryListRequestSchema.parse(request)
  const fn = requireDesktopAction(getDesktopApi()?.listInternalSessionHistory)
  return readDesktop(() => fn(parsed), internalSessionHistoryListResponseSchema)
}

export const hideInternalSessionHistory = async (
  request: InternalSessionHistoryHideRequest,
): Promise<void> => {
  const parsed = internalSessionHistoryHideRequestSchema.parse(request)
  const fn = requireDesktopAction(getDesktopApi()?.hideInternalSessionHistory)
  await fn(parsed)
}

export const deleteInternalSessionHistory = async (
  request: InternalSessionHistoryDeleteRequest,
): Promise<void> => {
  const parsed = internalSessionHistoryDeleteRequestSchema.parse(request)
  const fn = requireDesktopAction(getDesktopApi()?.deleteInternalSessionHistory)
  await fn(parsed)
}

// 症状：打字/切 tab 时整窗卡顿，长时间使用后无退出日志地闪退。
// 根因：2026-08-11 实测保存的返回值从未被使用（usePersistence 只 await 不取值），
// 但这里仍对主进程回传的完整 state 跑一次 appStateSchema.parse，1.17MB 的真实档案
// 实测约 5ms 阻塞 + 一份等量深克隆垃圾，每次保存白付一遍。
// 不能改用瘦身快照来省：立即保存必须保全量数据，裁剪只允许发生在排队路径上。
// 2026-08-12 补齐另一半：主进程 handler 也不再返回 state（electron/backend.ts），
// 否则 ipcMain.handle 仍会把那 1MB 结构化克隆一路送回来，只是没人 parse 而已。
export const saveState = async (state: AppState): Promise<void> => {
  const desktopSaveState = requireDesktopAction(getDesktopApi()?.saveState)

  await desktopSaveState(state)
}

export const syncRuntimeSettings = async (settings: AppSettings): Promise<void> => {
  const parsed = appSettingsSchema.parse(settings)
  const fn = requireDesktopAction(getDesktopApi()?.syncRuntimeSettings)
  return fn(parsed) as Promise<void>
}

/**
 * Records the accessibility opt-in for the next launch. Chromium switches are
 * fixed once the app is ready, so this never changes the running process.
 */
export const syncAccessibilitySupport = async (enabled: boolean): Promise<void> => {
  const fn = getDesktopApi()?.setAccessibilitySupport
  if (!fn) {
    return
  }
  await fn(enabled)
}

export const queueStateSave = (state: AppState) => {
  const queue = requireDesktopAction(getDesktopApi()?.queueStateSave)
  queue(state)
  return true
}

export const resetState = async (): Promise<AppState> =>
  readDesktop(requireDesktopAction(getDesktopApi()?.resetState), appStateSchema)

export const resolveStateRecoveryOption = async (
  request: StateRecoverySelection,
): Promise<AppStateLoadResponse> => {
  const parsed = stateRecoverySelectionSchema.parse(request)
  const fn = requireDesktopAction(getDesktopApi()?.resolveStateRecoveryOption)

  return readDesktop(() => fn(parsed), appStateLoadResponseSchema)
}

export const captureRendererCrash = async (
  request: RendererCrashCaptureRequest,
): Promise<RecentCrashRecovery | null> => {
  const parsed = rendererCrashCaptureRequestSchema.parse(request)
  const fn = requireDesktopAction(getDesktopApi()?.captureRendererCrash)

  return readDesktop(() => fn(parsed), recentCrashRecoverySchema.nullable())
}

export const dismissRecentCrashRecovery = async () => {
  const fn = requireDesktopAction(getDesktopApi()?.dismissRecentCrashRecovery)
  await fn()
}

export const minimizeWindow = async () => {
  const fn = requireDesktopAction(getDesktopApi()?.minimizeWindow)
  await fn()
}

export const toggleMaximizeWindow = async (): Promise<boolean> => {
  const fn = requireDesktopAction(getDesktopApi()?.toggleMaximizeWindow)
  return Boolean(await fn())
}

// 顶栏标签拖动窗口的三段桥接。没有桥接（浏览器模式）时静默：顶栏导航按钮不能
// 因为一个可选手势变成异常源。
export const beginWindowPointerDrag = async (): Promise<boolean> => {
  const fn = getDesktopApi()?.beginWindowPointerDrag

  if (typeof fn !== 'function') {
    return false
  }

  return Boolean(await fn())
}

export const moveWindowPointerDrag = () => {
  getDesktopApi()?.moveWindowPointerDrag?.()
}

export const endWindowPointerDrag = () => {
  getDesktopApi()?.endWindowPointerDrag?.()
}

export const closeWindow = async () => {
  const fn = requireDesktopAction(getDesktopApi()?.closeWindow)
  await fn()
}

export const flashWindowOnce = async (): Promise<boolean> => {
  const fn = getDesktopApi()?.flashWindowOnce

  if (typeof fn !== 'function') {
    return false
  }

  return Boolean(await fn())
}

export const isWindowMaximized = async (): Promise<boolean> => {
  const fn = requireDesktopAction(getDesktopApi()?.isWindowMaximized)
  return Boolean(await fn())
}

export const onWindowMaximizedChanged = (listener: (maximized: boolean) => void) => {
  const fn = requireDesktopAction(getDesktopApi()?.onWindowMaximizedChanged)
  return fn(listener) as () => void
}

export const openMessageLocalLink = async (href: string, workspacePath?: string, openInBrowser?: boolean) => {
  const fn = requireDesktopAction(getDesktopApi()?.openMessageLocalLink)
  await fn(href, workspacePath, openInBrowser)
}

export const runLocalFile = async (href: string, workspacePath?: string) => {
  const fn = requireDesktopAction(getDesktopApi()?.runLocalFile)
  await fn(href, workspacePath)
}

export const openExternalLink = async (href: string) => {
  const fn = requireDesktopAction(getDesktopApi()?.openExternalLink)
  await fn(href)
}

export const fetchProviders = async (): Promise<ProviderStatus[]> =>
  readDesktop(requireDesktopAction(getDesktopApi()?.fetchProviders), providerStatusSchema.array())

export const fetchAccountQuota = async (provider: 'claude' | 'codex', accountId?: string) =>
  readDesktop(() => requireDesktopAction(getDesktopApi()?.readAccountQuota)(provider, accountId), accountQuotaSchema)

export const fetchProviderLoginStatus = async (provider: Provider, accountId?: string): Promise<ProviderLoginStatus> =>
  readDesktop(
    () => requireDesktopAction(getDesktopApi()?.providerLoginStatus)(provider, accountId),
    providerLoginStatusSchema,
  )

export const startProviderLogin = async (provider: Provider, accountId?: string): Promise<ProviderLoginRun> =>
  readDesktop(
    () => requireDesktopAction(getDesktopApi()?.startProviderLogin)(provider, accountId),
    providerLoginRunSchema,
  )

export const signOutProviderAccount = (provider: Provider, accountId: string) =>
  readDesktop(
    () => requireDesktopAction(getDesktopApi()?.signOutProviderAccount)(provider, accountId),
    clearAccountResultSchema,
  )

export const cancelProviderLogin = (provider: Provider, startedAt: string, accountId?: string) =>
  readDesktop(
    () => requireDesktopAction(getDesktopApi()?.cancelProviderLogin)(provider, startedAt, accountId),
    providerLoginRunSchema,
  )

const codexManagementPolicySchema = z.object({
  supported: z.boolean(),
  allowedSandboxModes: z.array(z.enum(['read-only', 'workspace-write', 'danger-full-access'])),
  allowedApprovalPolicies: z.array(z.enum(['never', 'on-request'])),
  effectiveSandboxMode: z.enum(['read-only', 'workspace-write', 'danger-full-access']),
  message: z.string().optional(),
})

export type CodexManagementPolicy = z.infer<typeof codexManagementPolicySchema>

export const fetchCodexManagementPolicy = async (): Promise<CodexManagementPolicy> =>
  readDesktop(
    requireDesktopAction(getDesktopApi()?.fetchCodexManagementPolicy),
    codexManagementPolicySchema,
  )

export const importCcSwitchRouting = async (
  request: CcSwitchImportRequest,
): Promise<CcSwitchImportResponse> => {
  const parsed = ccSwitchImportRequestSchema.parse(request)
  const desktopImport = requireDesktopAction(getDesktopApi()?.importCcSwitchRouting)

  return readDesktop(() => desktopImport(parsed), ccSwitchImportResponseSchema)
}

export const listExternalHistory = async (
  request: ExternalHistoryListRequest,
): Promise<ExternalHistoryListResponse> => {
  const parsed = externalHistoryListRequestSchema.parse(request)
  const fn = requireDesktopAction(getDesktopApi()?.listExternalHistory)

  return readDesktop(() => fn(parsed), externalHistoryListResponseSchema)
}

// 发消息前的原生会话存活探测（服务端实现见 server/native-session-exists.ts）。
// 返回 null = 判断不了（照原样续传）；false = CLI 那边确实没有这条会话的文件。
export const fetchNativeSessionExists = async (request: {
  provider: 'claude' | 'codex' | 'gemini'
  sessionId: string
}): Promise<boolean | null> => {
  const query = new URLSearchParams({ provider: request.provider, sessionId: request.sessionId })
  const response = await fetch(`/api/provider-session/exists?${query.toString()}`)
  if (!response.ok) {
    throw new Error('Failed to check native session')
  }
  const payload = (await response.json()) as { exists?: boolean | null }
  return typeof payload.exists === 'boolean' ? payload.exists : null
}

/** 桌面走 IPC、浏览器走 fetch（docs/specs/claude-usage-ledger FR-6）。 */
export const fetchClaudeUsage = async (request: ClaudeUsageRequest): Promise<ClaudeUsageResponse> => {
  const parsed = claudeUsageRequestSchema.parse(request)
  const desktop = getDesktopApi()
  if (desktop?.getClaudeUsage) {
    return readDesktop(() => desktop.getClaudeUsage!(parsed), claudeUsageResponseSchema)
  }

  const query = new URLSearchParams({ from: parsed.from, to: parsed.to })
  for (const workspace of parsed.workspaces) query.append('workspace', workspace)
  for (const urge of parsed.urgeMessages) query.append('urge', urge)
  for (const provider of parsed.providers) query.append('provider', provider)
  if (parsed.refresh) query.set('refresh', '1')
  const response = await fetch(`/api/claude-usage?${query.toString()}`)
  if (!response.ok) throw new Error('Failed to fetch Claude usage')
  return claudeUsageResponseSchema.parse(await response.json())
}

export const loadExternalSession = async (
  request: ExternalSessionLoadRequest,
): Promise<ExternalSessionLoadResponse> => {
  const parsed = externalSessionLoadRequestSchema.parse(request)
  const fn = requireDesktopAction(getDesktopApi()?.loadExternalSession)

  return readDesktop(() => fn(parsed), externalSessionLoadResponseSchema)
}

export const fetchSetupStatus = async (): Promise<SetupStatus> =>
  readDesktop(requireDesktopAction(getDesktopApi()?.fetchSetupStatus), setupStatusSchema)

export const runEnvironmentSetup = async (request: SetupRunRequestInput = {}): Promise<SetupStatus> => {
  const parsed = setupRunRequestSchema.parse(request)
  const desktopSetup = requireDesktopAction(getDesktopApi()?.runEnvironmentSetup)

  return readDesktop(() => desktopSetup(parsed), setupStatusSchema)
}

const postJson = async (url: string, body: unknown) => {
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body ?? {}),
  })

  if (!response.ok) {
    throw new Error(`Request to ${url} failed with HTTP ${response.status}`)
  }

  return (await response.json()) as unknown
}

// 新模型自动发现：失败一律当「没发现」，这是锦上添花的提示，不能给启动添堵。
export const discoverModels = async (): Promise<ProviderModelDiscovery[]> => {
  try {
    const desktop = getDesktopApi()
    const raw = desktop?.discoverModels ? await desktop.discoverModels() : await (async () => {
      const response = await fetch('/api/models/discover')
      if (!response.ok) throw new Error('Failed to discover models')
      return (await response.json()) as unknown
    })()
    if (!Array.isArray(raw)) return []
    return raw.filter(
      (entry): entry is ProviderModelDiscovery =>
        Boolean(entry) && typeof entry.provider === 'string' && Array.isArray(entry.ids),
    )
  } catch {
    return []
  }
}

export const fetchCliCompatStatus = async (): Promise<CliCompatStatus> => {
  const desktop = getDesktopApi()
  if (desktop?.fetchCliCompatStatus) {
    return readDesktop(() => desktop.fetchCliCompatStatus!(), cliCompatStatusSchema)
  }

  const response = await fetch('/api/cli-compat/status')
  if (!response.ok) throw new Error('Failed to fetch CLI compat status')
  return cliCompatStatusSchema.parse(await response.json())
}

export const installCliCompat = async (provider: CliCompatRequest['provider']): Promise<CliCompatStatus> => {
  const desktop = getDesktopApi()
  if (desktop?.installCliCompat) {
    return readDesktop(() => desktop.installCliCompat!({ provider }), cliCompatStatusSchema)
  }

  return cliCompatStatusSchema.parse(await postJson('/api/cli-compat/install', { provider }))
}

export const setCliCompatActive = async (provider: CliCompatRequest['provider'], active: boolean): Promise<CliCompatStatus> => {
  const desktop = getDesktopApi()
  if (desktop?.setCliCompatActive) {
    return readDesktop(() => desktop.setCliCompatActive!({ provider, active }), cliCompatStatusSchema)
  }

  return cliCompatStatusSchema.parse(await postJson('/api/cli-compat/active', { provider, active }))
}

export const fetchOllamaStatus = async (): Promise<OllamaStatus> => {
  const desktop = getDesktopApi()
  if (desktop?.fetchOllamaStatus) {
    return readDesktop(() => desktop.fetchOllamaStatus!(), ollamaStatusSchema)
  }

  const response = await fetch('/api/ollama/status')
  if (!response.ok) throw new Error('Failed to fetch Ollama status')
  return ollamaStatusSchema.parse(await response.json())
}

export const runOllamaInstall = async (): Promise<OllamaTask> => {
  const desktop = getDesktopApi()
  if (desktop?.runOllamaInstall) {
    return readDesktop(() => desktop.runOllamaInstall!(), ollamaTaskSchema)
  }

  return ollamaTaskSchema.parse(await postJson('/api/ollama/install', {}))
}

export const runOllamaPull = async (model: string): Promise<OllamaTask> => {
  const parsed = ollamaPullRequestSchema.parse({ model })
  const desktop = getDesktopApi()
  if (desktop?.runOllamaPull) {
    return readDesktop(() => desktop.runOllamaPull!(parsed), ollamaTaskSchema)
  }

  return ollamaTaskSchema.parse(await postJson('/api/ollama/pull', parsed))
}

export const judgeUrgeWithOllama = async (
  request: OllamaJudgeRequest,
): Promise<OllamaJudgeResponse> => {
  const parsed = ollamaJudgeRequestSchema.parse(request)
  const desktop = getDesktopApi()
  if (desktop?.judgeUrgeWithOllama) {
    return readDesktop(() => desktop.judgeUrgeWithOllama!(parsed), ollamaJudgeResponseSchema)
  }

  return ollamaJudgeResponseSchema.parse(await postJson('/api/ollama/judge', parsed))
}

export const fetchOnboardingStatus = async (): Promise<OnboardingStatus> =>
  readDesktop(requireDesktopAction(getDesktopApi()?.fetchOnboardingStatus), onboardingStatusSchema)

export const fetchGitStatus = async (workspacePath: string): Promise<GitStatus> => {
  const desktopFetchGitStatus = requireDesktopAction(getDesktopApi()?.fetchGitStatus)

  return readDesktop(() => desktopFetchGitStatus(workspacePath), gitStatusSchema)
}

export const fetchGitStatusPreview = async (workspacePath: string): Promise<GitStatus> => {
  const desktopFetchGitStatusPreview = requireDesktopAction(getDesktopApi()?.fetchGitStatusPreview)

  return readDesktop(() => desktopFetchGitStatusPreview(workspacePath), gitStatusSchema)
}

export const setGitStage = async (request: GitStageRequest): Promise<GitStatus> => {
  const parsed = gitStageRequestSchema.parse(request)
  const desktopSetGitStage = requireDesktopAction(getDesktopApi()?.setGitStage)

  return readDesktop(() => desktopSetGitStage(parsed), gitStatusSchema)
}

export const discardGitChanges = async (request: GitDiscardRequest): Promise<GitStatus> => {
  const parsed = gitDiscardRequestSchema.parse(request)
  const desktopDiscardGitChanges = requireDesktopAction(getDesktopApi()?.discardGitChanges)

  return readDesktop(() => desktopDiscardGitChanges(parsed), gitStatusSchema)
}

export const initGitWorkspace = async (request: GitPullRequest): Promise<GitOperationResponse> => {
  const parsed = gitPullRequestSchema.parse(request)
  const desktopInitGitWorkspace = requireDesktopAction(getDesktopApi()?.initGitWorkspace)

  return readDesktop(() => desktopInitGitWorkspace(parsed), gitOperationResponseSchema)
}

export const commitGitChanges = async (
  request: GitCommitRequest,
): Promise<GitCommitResponse> => {
  const parsed = gitCommitRequestSchema.parse(request)
  const desktopCommitGitChanges = requireDesktopAction(getDesktopApi()?.commitGitChanges)

  return readDesktop(() => desktopCommitGitChanges(parsed), gitCommitResponseSchema)
}

export const pullGitChanges = async (request: GitPullRequest): Promise<GitOperationResponse> => {
  const parsed = gitPullRequestSchema.parse(request)
  const desktopPullGitChanges = requireDesktopAction(getDesktopApi()?.pullGitChanges)

  return readDesktop(() => desktopPullGitChanges(parsed), gitOperationResponseSchema)
}

export const pushGitChanges = async (request: GitPushRequest): Promise<GitOperationResponse> => {
  const parsed = gitPushRequestSchema.parse(request)
  const desktopPushGitChanges = requireDesktopAction(getDesktopApi()?.pushGitChanges)

  return readDesktop(() => desktopPushGitChanges(parsed), gitOperationResponseSchema)
}

export const commitAllGitChanges = async (
  request: GitCommitAllRequest,
): Promise<GitCommitResponse> => {
  const parsed = gitCommitAllRequestSchema.parse(request)
  const desktopCommitAllGitChanges = requireDesktopAction(getDesktopApi()?.commitAllGitChanges)

  return readDesktop(() => desktopCommitAllGitChanges(parsed), gitCommitResponseSchema)
}

export const fetchGitLog = async (request: GitLogRequest): Promise<GitLogResponse> => {
  const parsed = gitLogRequestSchema.parse(request)
  const desktopFetchGitLog = requireDesktopAction(getDesktopApi()?.fetchGitLog)

  return readDesktop(() => desktopFetchGitLog(parsed), gitLogResponseSchema)
}

export const fetchCommitDiff = async (
  request: GitCommitDiffRequest,
): Promise<GitCommitDiffResponse> => {
  const parsed = gitCommitDiffRequestSchema.parse(request)
  const desktopFetchCommitDiff = requireDesktopAction(getDesktopApi()?.fetchCommitDiff)

  return readDesktop(() => desktopFetchCommitDiff(parsed), gitCommitDiffResponseSchema)
}

type SlashCommandCacheEntry = {
  expiresAt: number
  promise: Promise<SlashCommand[]>
}

const slashCommandCache = new Map<string, SlashCommandCacheEntry>()
const slashCommandCacheTtlMs = 5_000
const slashCommandCacheMaxEntries = 32

export const fetchSlashCommands = async (request: SlashCommandRequest): Promise<SlashCommand[]> => {
  const parsed = slashCommandRequestSchema.parse(request)
  const now = Date.now()
  const cacheKey = `${parsed.provider}:${parsed.workspacePath}:${parsed.language}:${parsed.crossProviderSkillReuseEnabled}`
  const cached = slashCommandCache.get(cacheKey)

  if (cached && cached.expiresAt > now) {
    return cached.promise
  }

  if (cached) {
    slashCommandCache.delete(cacheKey)
  }

  const promise = (async () => {
    const desktopFetchSlashCommands = requireDesktopAction(getDesktopApi()?.fetchSlashCommands)

    return readDesktop(
      () => desktopFetchSlashCommands(parsed),
      slashCommandSchema.array(),
    )
  })().catch((error) => {
    slashCommandCache.delete(cacheKey)
    throw error
  })

  for (const [key, entry] of slashCommandCache) {
    if (entry.expiresAt <= now) {
      slashCommandCache.delete(key)
    }
  }

  while (slashCommandCache.size >= slashCommandCacheMaxEntries) {
    const oldestKey = slashCommandCache.keys().next().value
    if (typeof oldestKey !== 'string') {
      break
    }
    slashCommandCache.delete(oldestKey)
  }

  slashCommandCache.set(cacheKey, {
    expiresAt: now + slashCommandCacheTtlMs,
    promise,
  })
  return promise
}

export const requestChat = async (request: ChatRequest): Promise<ChatStartResponse> => {
  const desktopRequestChat = requireDesktopAction(getDesktopApi()?.requestChat)

  return readDesktop(() => desktopRequestChat(request), chatStartResponseSchema)
}

// Lossless fork: ask the backend to copy the provider's native session file
// truncated before the fork point. Returns the new session id, or null when no
// native fork was possible (caller falls back to the seeded replay path).
export const forkProviderSession = async (request: ForkSessionRequest): Promise<string | null> => {
  if (request.sessionId.startsWith('pi-')) return null
  const parsed = forkSessionRequestSchema.parse(request)
  const fn = requireDesktopAction(getDesktopApi()?.forkProviderSession)
  const response = await readDesktop(() => fn(parsed), forkSessionResponseSchema)
  return response.sessionId
}

// Fact-check before an auto-resume: ask the backend whether the provider's
// native on-disk session transcript shows the last turn already finished.
// Fail-open by contract — any transport or lookup failure reports 'unknown'
// so the caller keeps the existing resume behavior.
export const getNativeTurnCompletion = async (
  request: NativeTurnCompletionRequest,
): Promise<NativeTurnCompletionResponse['completion']> => {
  try {
    const parsed = nativeTurnCompletionRequestSchema.parse(request)
    const desktop = getDesktopApi()
    const response = desktop?.getNativeTurnCompletion
      ? await readDesktop(
          () => desktop.getNativeTurnCompletion!(parsed),
          nativeTurnCompletionResponseSchema,
        )
      : nativeTurnCompletionResponseSchema.parse(
          await postJson('/api/chat/native-turn-completion', parsed),
        )
    return response.completion
  } catch {
    return 'unknown'
  }
}

export type UnsolicitedStreamNotification = {
  cardId: string
  streamId: string
  sessionId?: string | null
  agentStatus?: import('../shared/schema').StreamAgentsActivity
}

// Desktop push channel: a pooled Claude keepalive process woke itself between
// turns (background task finished → agent re-invoked). The payload names the
// owning card and the fresh stream it should attach to.
export const subscribeUnsolicitedStreams = (
  handler: (notification: UnsolicitedStreamNotification) => void,
) => {
  const listener = (event: Event) => {
    const detail = (event as CustomEvent<UnsolicitedStreamNotification>).detail
    if (detail && 'agentStatus' in detail) {
      const parsed = claudeAgentStatusPushSchema.safeParse(detail)
      if (parsed.success) handler(parsed.data)
      return
    }
    if (
      detail &&
      typeof detail.cardId === 'string' &&
      detail.cardId.length > 0 &&
      typeof detail.streamId === 'string' &&
      detail.streamId.length > 0
    ) {
      handler(detail)
    }
  }

  window.addEventListener('chill-vibe:unsolicited-stream', listener)

  return () => {
    window.removeEventListener('chill-vibe:unsolicited-stream', listener)
  }
}

// 手机监工写命令的渲染端入口：主进程广播 → preload CustomEvent → 这里
// schema 校验后交给 App 的执行器（复用电脑端 handler）。
export const subscribeRemoteCommands = (handler: (command: RemoteMonitorCommand) => void) => {
  const listener = (event: Event) => {
    const parsed = remoteMonitorCommandSchema.safeParse((event as CustomEvent<unknown>).detail)
    if (parsed.success) {
      handler(parsed.data)
    }
  }

  window.addEventListener('chill-vibe:remote-command', listener)

  return () => {
    window.removeEventListener('chill-vibe:remote-command', listener)
  }
}

// 超管权限 MCP 的写命令：主进程广播 → preload CustomEvent → 这里 schema
// 校验后交给 App 的执行器（复用电脑端 handler，与手机监工同一条规矩）。
export const subscribeWorkspaceAdminCommands = (
  handler: (command: WorkspaceAdminCommand) => void,
) => {
  const listener = (event: Event) => {
    const parsed = workspaceAdminCommandSchema.safeParse((event as CustomEvent<unknown>).detail)
    if (parsed.success) {
      handler(parsed.data)
    }
  }

  window.addEventListener('chill-vibe:workspace-admin-command', listener)

  return () => {
    window.removeEventListener('chill-vibe:workspace-admin-command', listener)
  }
}

/**
 * 把整个工作区列的实时会话镜像推给主进程，供工作区 MCP 读取。
 *
 * Web 端没有桥（也没有 MCP 子进程），静默 no-op 即可 —— 这条路径绝不能因为
 * 缺少 desktop bridge 就抛错，否则一次推送失败会打断渲染。
 */
export const publishWorkspaceSessionMirror = (mirror: WorkspaceSessionMirror) => {
  const publish = getDesktopApi()?.publishWorkspaceSessionMirror
  if (typeof publish !== 'function') {
    return
  }

  void publish(mirror).catch(() => undefined)
}

export const forgetWorkspaceSessionMirror = (columnId: string) => {
  const forget = getDesktopApi()?.forgetWorkspaceSessionMirror
  if (typeof forget !== 'function') {
    return
  }

  void forget(columnId).catch(() => undefined)
}

export const uploadImageAttachment = async (
  request: AttachmentUploadRequest,
): Promise<ImageAttachment> => {
  const parsed = attachmentUploadRequestSchema.parse(request)
  const desktopUploadImageAttachment = requireDesktopAction(getDesktopApi()?.uploadImageAttachment)

  return readDesktop(() => desktopUploadImageAttachment(parsed), imageAttachmentSchema)
}

export type StopChatResult = {
  // 条件停止只有收到明确的成功回执才能接管原流。
  stopped?: boolean
  // > 0 表示服务端刻意推迟了终态（正在等收尾 workspace diff），最长这么久。
  // 渲染端的"服务端没回应"本地兜底必须据此顺延，否则会抢在终态之前 close 掉
  // EventSource，把改动卡连同文件清单一起丢掉（Known Pitfall 244）。
  settlingWithinMs: number
  // 服务端确认这次是软中断（进程与原生会话都活着）。done 丢了、渲染端只能本地收尾时，
  // 靠它决定保不保 sessionId；缺省按硬杀处理（pitfall #118 的旧前提）。
  interrupted?: boolean
  // 服务端不认识这条流，或它早已终态：这次 stop 是空操作，不会再有 done 过来。
  // 调用方要是还看着这条流在「生成中」，只能自己本地收尾。
  notRunning?: boolean
}

const noDeferredSettle: StopChatResult = { settlingWithinMs: 0 }

// 回合中插话：消息直接进正在跑的回合，不打断、不杀子代理。桥缺失 / 服务端拒绝 / IPC 出错一律
// 返回 false，调用方退回排队路径，消息绝不丢。
export const injectChatMessage = async (
  streamId: string,
  request: { prompt: string; attachments: ImageAttachment[]; liveEffort?: string },
): Promise<boolean> => {
  const inject = getDesktopApi()?.injectChatMessage
  if (typeof inject !== 'function') {
    return false
  }
  try {
    const result = await inject(streamId, request)
    return (result as { injected?: boolean } | undefined)?.injected === true
  } catch {
    return false
  }
}

// origin 标明停止来源。codex-wait-retry 由后端复核当前流是否仍处于等待阶段。
export const stopChat = async (streamId: string, origin?: string): Promise<StopChatResult> => {
  const stop = requireDesktopAction(getDesktopApi()?.stopChat)
  try {
    const result = await stop(streamId, origin)
    // 旧桥（以及被 stub 掉 stopChat 的测试）返回 undefined —— 一律按"没有推迟"处理，
    // 也就是保持这次改动之前的兜底时序，不会因为缺字段而永远不兜底。
    const settlingWithinMs = (result as StopChatResult | undefined)?.settlingWithinMs
    const interrupted = (result as StopChatResult | undefined)?.interrupted === true
    // 桌面桥透传 ChatManager.stop 的 { stopped }；只有明确的 false 才算空操作，
    // 旧桥 / 测试桩的 undefined 不算。
    const notRunning = result?.stopped === false
    return {
      ...(result?.stopped === true ? { stopped: true } : {}),
      settlingWithinMs:
        Number.isFinite(settlingWithinMs) && (settlingWithinMs as number) > 0
          ? (settlingWithinMs as number)
          : 0,
      ...(interrupted ? { interrupted } : {}),
      ...(notRunning ? { notRunning } : {}),
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    if (message.includes('Stream not found') || message.includes('already finished')) {
      return { ...noDeferredSettle, notRunning: true }
    }

    throw error
  }
}

// ── Music API ──────────────────────────────────────────────────────────────────

export type MusicLoginStatus = {
  authenticated: boolean
  userId: number
  nickname: string
  avatarUrl: string
}

export type MusicQrLoginResult = { key: string; qrUrl: string; qrImage: string }

export type MusicQrCheckResult = {
  status: 'waiting' | 'confirm' | 'expired' | 'authorized'
  message: string
  cookie: string
  userId?: number
  nickname?: string
  avatarUrl?: string
}

export type MusicPlaylistSummary = {
  id: number
  sourcePlaylistId: number
  name: string
  trackCount: number
  coverUrl: string
  specialType: number
  subscribed: boolean
  creatorId: number
  creatorName: string
  description: string
  playCount: number
  copywriter: string
  exploreSourceLabel: string
  isExplore: boolean
}

export type MusicTrack = {
  id: number
  name: string
  artists: string[]
  artistEntries: { id: number; name: string }[]
  album: string
  albumId: number
  albumCoverUrl: string
  durationMs: number
  position: number
}

export type MusicSongSource = {
  url: string | null
  level: string
  streamDurationMs: number
  previewStartMs: number
  previewEndMs: number
  fee: number
  code: number
  freeTrialInfo: unknown
}

export const fetchMusicLoginStatus = async (): Promise<MusicLoginStatus> => {
  const fn = requireDesktopAction(getDesktopApi()?.fetchMusicLoginStatus)
  return fn() as Promise<MusicLoginStatus>
}

export const createMusicQrLogin = async (): Promise<MusicQrLoginResult> => {
  const fn = requireDesktopAction(getDesktopApi()?.createMusicQrLogin)
  return fn() as Promise<MusicQrLoginResult>
}

export const checkMusicQrLogin = async (key: string): Promise<MusicQrCheckResult> => {
  const fn = requireDesktopAction(getDesktopApi()?.checkMusicQrLogin)
  return fn(key) as Promise<MusicQrCheckResult>
}

export const musicLogout = async (): Promise<void> => {
  const fn = requireDesktopAction(getDesktopApi()?.musicLogout)
  await fn()
}

export const fetchMusicPlaylists = async (): Promise<MusicPlaylistSummary[]> => {
  const fn = requireDesktopAction(getDesktopApi()?.fetchMusicPlaylists)
  return fn() as Promise<MusicPlaylistSummary[]>
}

export const fetchMusicPlaylistTracks = async (playlistId: number): Promise<MusicTrack[]> => {
  const fn = requireDesktopAction(getDesktopApi()?.fetchMusicPlaylistTracks)
  return fn(playlistId) as Promise<MusicTrack[]>
}

export const getMusicSongUrl = async (songId: number, quality?: string): Promise<MusicSongSource> => {
  const fn = requireDesktopAction(getDesktopApi()?.getMusicSongUrl)
  return fn(songId, quality) as Promise<MusicSongSource>
}

export const recordMusicPlay = async (trackId: number): Promise<number> => {
  const fn = requireDesktopAction(getDesktopApi()?.recordMusicPlay)
  return fn(trackId) as Promise<number>
}

export const fetchMusicExplorePlaylists = async (query?: string): Promise<MusicPlaylistSummary[]> => {
  const fn = requireDesktopAction(getDesktopApi()?.fetchMusicExplorePlaylists)
  return fn(query) as Promise<MusicPlaylistSummary[]>
}

// ── White Noise ─────────────────────────────────────────────────────────────

export type NoiseGeneratorType = string
export type NoiseLayer = { id: string; label: string; generator: NoiseGeneratorType; volume: number; url?: string }
export type NoiseScene = { id: string; title: string; prompt: string; layers: NoiseLayer[]; createdAt: string }

export const fetchWhiteNoiseScenes = async (): Promise<NoiseScene[]> => {
  const fn = requireDesktopAction(getDesktopApi()?.fetchWhiteNoiseScenes)
  return fn() as Promise<NoiseScene[]>
}

export const generateWhiteNoiseScene = async (prompt: string | null): Promise<NoiseScene[]> => {
  const fn = requireDesktopAction(getDesktopApi()?.generateWhiteNoiseScene)
  return fn(prompt) as Promise<NoiseScene[]>
}

export const deleteWhiteNoiseScene = async (sceneId: string): Promise<NoiseScene[]> => {
  const fn = requireDesktopAction(getDesktopApi()?.deleteWhiteNoiseScene)
  return fn(sceneId) as Promise<NoiseScene[]>
}

export const ensureAmbientAudio = async (generator: string, url?: string): Promise<string> => {
  const fn = requireDesktopAction(getDesktopApi()?.ensureAmbientAudio)
  return fn(generator, url)
}

export const readAmbientAudioBuffer = async (generator: string, url?: string): Promise<ArrayBuffer> => {
  const fn = requireDesktopAction(getDesktopApi()?.readAmbientAudioBuffer)
  return fn(generator, url) as Promise<ArrayBuffer>
}

// ── Proxy Stats ──────────────────────────────────────────────────────────────

export type ProxyStatsCounts = {
  requests: number
  disconnects: number
  recoverySuccesses: number
  recoveryFailures: number
}

export type ProxyStatsSummary = {
  history: ProxyStatsCounts
  currentSession: ProxyStatsCounts
  startedAt: number
  entries: Array<{
    timestamp: number
    provider: string
    event: string
    endpoint: string
    attempt?: number
    errorType?: string
    /** 上游地址（中转站标识）；渲染端补记的事件没有。 */
    upstream?: string
    firstTokenMs?: number
  }>
}

export type ProxyStatsEvent = 'request' | 'disconnect' | 'recovery_success' | 'recovery_fail'

export type ProxyStatsRecordRequest = {
  provider: 'codex' | 'claude' | 'gemini'
  event: ProxyStatsEvent
  endpoint: string
  attempt?: number
  errorType?: string
}

export const fetchProxyStats = async (since?: number): Promise<ProxyStatsSummary> => {
  const fn = requireDesktopAction(getDesktopApi()?.fetchProxyStats)
  return fn(since) as Promise<ProxyStatsSummary>
}

export const resetProxyStats = async (): Promise<void> => {
  const fn = requireDesktopAction(getDesktopApi()?.resetProxyStats)
  return fn() as Promise<void>
}

export const recordProxyStatsEvent = async (request: ProxyStatsRecordRequest): Promise<void> => {
  const fn = requireDesktopAction(getDesktopApi()?.recordProxyStatsEvent)
  return fn(request) as Promise<void>
}

// ── 额外消耗账本（docs/specs/relay-health-and-waste B1）────────────────────────

export type TurnWasteBucket = {
  day: string
  provider: 'codex' | 'claude' | 'gemini'
  relayKey: string
  relayLabel: string
  turns: number
  disconnects: number
  turnResends: number
  sessionRestarts: number
  cacheRewriteCount: number
  cacheRewriteTokens: number
}

export type TurnWasteRecordRequest = {
  at: number
  provider: 'codex' | 'claude' | 'gemini'
  relayKey: string
  relayLabel: string
  waste: {
    disconnects: number
    turnResends: number
    sessionRestarts: number
    cacheRewriteCount: number
    cacheRewriteTokens: number
  }
}

export const fetchTurnWasteLedger = async (sinceDay?: string): Promise<TurnWasteBucket[]> => {
  const desktop = getDesktopApi()
  const result = desktop?.fetchTurnWasteLedger
    ? await desktop.fetchTurnWasteLedger(sinceDay)
    : await fetch(`/api/turn-waste${sinceDay ? `?since=${encodeURIComponent(sinceDay)}` : ''}`).then((response) => {
        if (!response.ok) throw new Error('Failed to fetch turn waste ledger')
        return response.json() as Promise<unknown>
      })
  return Array.isArray(result) ? (result as TurnWasteBucket[]) : []
}

export const recordTurnWaste = async (request: TurnWasteRecordRequest): Promise<void> => {
  const desktop = getDesktopApi()
  if (desktop?.recordTurnWaste) {
    await desktop.recordTurnWaste(request)
    return
  }
  const response = await fetch('/api/turn-waste', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(request),
  })
  if (!response.ok) throw new Error('Failed to record turn waste')
}

// ── Weather ───────────────────────────────────────────────────────────────────

export type WeatherData = {
  condition: string
  city: string
  temperature: number
  isDay: boolean
  fetchedAt: string
}

export const fetchWeatherData = async (city?: string): Promise<WeatherData> => {
  const fn = requireDesktopAction(getDesktopApi()?.fetchWeather)
  return fn(city) as Promise<WeatherData>
}

export type CitySuggestion = {
  name: string
  country: string
  admin1: string
  latitude: number
  longitude: number
}

export const searchCities = async (query: string): Promise<CitySuggestion[]> => {
  const fn = requireDesktopAction(getDesktopApi()?.searchCities)
  return fn(query) as Promise<CitySuggestion[]>
}

// ── File System ─────────────────────────────────────────────────────────────

import type {
  FileEntry,
  FileReadResponse,
  FileWriteResponse,
  GitFileHeadStateResponse,
  GitFileLineDiffResponse,
} from '../shared/schema'

export const fetchFileList = async (workspacePath: string, relativePath = ''): Promise<FileEntry[]> => {
  const desktop = getDesktopApi()
  if (desktop?.listFiles) {
    const result = await desktop.listFiles({ workspacePath, relativePath })
    return result.entries
  }

  const response = await fetch('/api/files/list', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ workspacePath, relativePath }),
  })

  if (!response.ok) throw new Error('Failed to list files')
  const data = await response.json()
  return data.entries as FileEntry[]
}

export const searchFiles = async (
  workspacePath: string,
  query: string,
  limit = 200,
): Promise<FileSearchEntry[]> => {
  const request = fileSearchRequestSchema.parse({ workspacePath, query, limit })
  const desktop = getDesktopApi()

  if (desktop?.searchFiles) {
    const result = await desktop.searchFiles(request)
    return fileSearchResponseSchema.parse(result).entries
  }

  const response = await fetch('/api/files/search', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(request),
  })

  if (!response.ok) throw new Error('Failed to search files')
  return fileSearchResponseSchema.parse(await response.json()).entries
}

export const createWorkspaceFile = async (
  workspacePath: string,
  parentRelativePath: string,
  name: string,
): Promise<void> => {
  const request: FileCreateRequest = fileCreateRequestSchema.parse({
    workspacePath,
    parentRelativePath,
    name,
  })
  const desktop = getDesktopApi()

  if (desktop?.createFile) {
    return desktop.createFile(request)
  }

  const response = await fetch('/api/files/create', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(request),
  })

  if (!response.ok) {
    const payload = await response.json().catch(() => null)
    throw new Error(
      payload && typeof payload.message === 'string' ? payload.message : 'Failed to create file',
    )
  }
}

const postStickyNoteRequest = async <T>(
  endpoint: string,
  request: unknown,
  parse: (value: unknown) => T,
): Promise<T> => {
  const response = await fetch(endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(request),
  })
  const payload = await response.json().catch(() => null)
  if (!response.ok) {
    throw new Error(
      payload && typeof payload.message === 'string' ? payload.message : 'Sticky note request failed',
    )
  }
  return parse(payload)
}

export const listStickyNotes = async (
  request: StickyNoteListRequest,
): Promise<StickyNoteListResponse> => {
  const parsed = stickyNoteListRequestSchema.parse(request)
  const desktop = getDesktopApi()
  if (desktop?.listStickyNotes) {
    return stickyNoteListResponseSchema.parse(await desktop.listStickyNotes(parsed))
  }
  return postStickyNoteRequest('/api/sticky-notes/list', parsed, (value) =>
    stickyNoteListResponseSchema.parse(value),
  )
}

export const loadStickyNote = async (request: StickyNoteRequest): Promise<StickyNoteDocument> => {
  const parsed = stickyNoteRequestSchema.parse(request)
  const desktop = getDesktopApi()
  if (desktop?.loadStickyNote) {
    return stickyNoteDocumentSchema.parse(await desktop.loadStickyNote(parsed))
  }
  return postStickyNoteRequest('/api/sticky-notes/load', parsed, (value) =>
    stickyNoteDocumentSchema.parse(value),
  )
}

export const saveStickyNote = async (
  request: StickyNoteSaveRequest,
): Promise<StickyNoteDocument> => {
  const parsed = stickyNoteSaveRequestSchema.parse(request)
  const desktop = getDesktopApi()
  if (desktop?.saveStickyNote) {
    return stickyNoteDocumentSchema.parse(await desktop.saveStickyNote(parsed))
  }
  return postStickyNoteRequest('/api/sticky-notes/save', parsed, (value) =>
    stickyNoteDocumentSchema.parse(value),
  )
}

export const searchStickyNotes = async (
  request: StickyNoteSearchRequest,
): Promise<StickyNoteListResponse> => {
  const parsed = stickyNoteSearchRequestSchema.parse(request)
  const desktop = getDesktopApi()
  if (desktop?.searchStickyNotes) {
    return stickyNoteListResponseSchema.parse(await desktop.searchStickyNotes(parsed))
  }
  return postStickyNoteRequest('/api/sticky-notes/search', parsed, (value) =>
    stickyNoteListResponseSchema.parse(value),
  )
}

export const loadStickyNoteVersion = async (
  request: StickyNoteVersionRequest,
): Promise<StickyNoteVersionDocument> => {
  const parsed = stickyNoteVersionRequestSchema.parse(request)
  const desktop = getDesktopApi()
  if (desktop?.loadStickyNoteVersion) {
    return stickyNoteVersionDocumentSchema.parse(await desktop.loadStickyNoteVersion(parsed))
  }
  return postStickyNoteRequest('/api/sticky-notes/version', parsed, (value) =>
    stickyNoteVersionDocumentSchema.parse(value),
  )
}

export const restoreStickyNoteVersion = async (
  request: StickyNoteVersionRequest,
): Promise<StickyNoteDocument> => {
  const parsed = stickyNoteVersionRequestSchema.parse(request)
  const desktop = getDesktopApi()
  if (desktop?.restoreStickyNoteVersion) {
    return stickyNoteDocumentSchema.parse(await desktop.restoreStickyNoteVersion(parsed))
  }
  return postStickyNoteRequest('/api/sticky-notes/restore', parsed, (value) =>
    stickyNoteDocumentSchema.parse(value),
  )
}

export const revealStickyNoteLocation = async (workspacePath: string) => {
  const normalized = workspacePath.trim()
  if (!normalized) throw new Error('A workspace path is required.')
  const fn = requireDesktopAction(getDesktopApi()?.revealStickyNoteLocation)
  await fn(normalized)
}

export const createWorkspaceDirectory = async (
  workspacePath: string,
  parentRelativePath: string,
  name: string,
): Promise<void> => {
  const request: FileCreateRequest = fileCreateRequestSchema.parse({
    workspacePath,
    parentRelativePath,
    name,
  })
  const desktop = getDesktopApi()

  if (desktop?.createDirectory) {
    return desktop.createDirectory(request)
  }

  const response = await fetch('/api/files/create-directory', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(request),
  })

  if (!response.ok) {
    const payload = await response.json().catch(() => null)
    throw new Error(
      payload && typeof payload.message === 'string'
        ? payload.message
        : 'Failed to create directory',
    )
  }
}

export const renameWorkspaceEntry = async (
  workspacePath: string,
  relativePath: string,
  nextName: string,
): Promise<void> => {
  const request: FileRenameRequest = fileRenameRequestSchema.parse({
    workspacePath,
    relativePath,
    nextName,
  })
  const desktop = getDesktopApi()

  if (desktop?.renameEntry) {
    return desktop.renameEntry(request)
  }

  const response = await fetch('/api/files/rename', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(request),
  })

  if (!response.ok) {
    const payload = await response.json().catch(() => null)
    throw new Error(
      payload && typeof payload.message === 'string' ? payload.message : 'Failed to rename entry',
    )
  }
}

export const moveWorkspaceEntry = async (
  workspacePath: string,
  relativePath: string,
  destinationParentRelativePath: string,
): Promise<void> => {
  const request: FileMoveRequest = fileMoveRequestSchema.parse({
    workspacePath,
    relativePath,
    destinationParentRelativePath,
  })
  const desktop = getDesktopApi()

  if (desktop?.moveEntry) {
    return desktop.moveEntry(request)
  }

  const response = await fetch('/api/files/move', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(request),
  })

  if (!response.ok) {
    const payload = await response.json().catch(() => null)
    throw new Error(
      payload && typeof payload.message === 'string' ? payload.message : 'Failed to move entry',
    )
  }
}

export const deleteWorkspaceEntry = async (
  workspacePath: string,
  relativePath: string,
): Promise<void> => {
  const request: FileDeleteRequest = fileDeleteRequestSchema.parse({
    workspacePath,
    relativePath,
  })
  const desktop = getDesktopApi()

  if (desktop?.deleteEntry) {
    return desktop.deleteEntry(request)
  }

  const response = await fetch('/api/files/delete', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(request),
  })

  if (!response.ok) {
    const payload = await response.json().catch(() => null)
    throw new Error(
      payload && typeof payload.message === 'string' ? payload.message : 'Failed to delete entry',
    )
  }
}

export const fetchFileContent = async (workspacePath: string, relativePath: string): Promise<FileReadResponse> => {
  const desktop = getDesktopApi()
  if (desktop?.readFile) {
    return desktop.readFile({ workspacePath, relativePath })
  }

  const response = await fetch('/api/files/read', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ workspacePath, relativePath }),
  })

  if (!response.ok) {
    // Keep the server's reason (ENOENT, permission, …). Collapsing every failure
    // into "Failed to read file" hides the one case the chat file links can
    // actually produce — a path the model named that does not exist.
    const reason = await response
      .json()
      .then((body: unknown) =>
        typeof body === 'object' && body !== null && typeof (body as { message?: unknown }).message === 'string'
          ? (body as { message: string }).message
          : null,
      )
      .catch(() => null)

    throw new Error(reason || 'Failed to read file')
  }
  return response.json() as Promise<FileReadResponse>
}

export const copyFileToClipboard = async (workspacePath: string, relativePath: string): Promise<void> => {
  const desktop = getDesktopApi()
  if (desktop?.copyFileToClipboard) {
    await desktop.copyFileToClipboard({ workspacePath, relativePath })
    return
  }

  const response = await fetch('/api/files/copy-to-clipboard', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ workspacePath, relativePath }),
  })

  if (!response.ok) {
    const payload = await response.json().catch(() => null)
    throw new Error(
      payload && typeof payload.message === 'string'
        ? payload.message
        : 'Failed to copy file to clipboard',
    )
  }
}

export const fetchNearestTsconfig = async (
  workspacePath: string,
  relativePath: string,
): Promise<{ compilerOptions: Record<string, unknown> | null }> => {
  const desktop = getDesktopApi()
  if (desktop?.readNearestTsconfig) {
    return desktop.readNearestTsconfig({ workspacePath, relativePath })
  }

  const response = await fetch('/api/files/nearest-tsconfig', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ workspacePath, relativePath }),
  })

  if (!response.ok) throw new Error('Failed to locate tsconfig')
  return response.json() as Promise<{ compilerOptions: Record<string, unknown> | null }>
}

export const fetchGitHeadFileState = async (
  workspacePath: string,
  relativePath: string,
): Promise<GitFileHeadStateResponse> => {
  const desktop = getDesktopApi()
  if (desktop?.readGitHeadFile) {
    return desktop.readGitHeadFile({ workspacePath, relativePath })
  }

  const response = await fetch('/api/git/head-file', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ workspacePath, relativePath }),
  })

  if (!response.ok) throw new Error('Failed to read HEAD file')
  return response.json() as Promise<GitFileHeadStateResponse>
}

export const fetchGitFileLineDiff = async (
  workspacePath: string,
  relativePath: string,
): Promise<GitFileLineDiffResponse> => {
  const desktop = getDesktopApi()
  if (desktop?.readGitFileLineDiff) {
    return desktop.readGitFileLineDiff({ workspacePath, relativePath })
  }

  const response = await fetch('/api/git/file-line-diff', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ workspacePath, relativePath }),
  })

  if (!response.ok) throw new Error('Failed to diff file')
  return response.json() as Promise<GitFileLineDiffResponse>
}

/**
 * Subscribes to push-based change events for a single workspace file.
 * Returns an unsubscribe function, or null when the desktop watcher bridge is
 * unavailable (browser mode) so callers can fall back to polling.
 */
export const subscribeFileChanges = (
  workspacePath: string,
  relativePath: string,
  onChange: () => void,
): (() => void) | null => {
  const desktop = getDesktopApi()
  if (!desktop?.watchFile || !desktop.unwatchFile) {
    return null
  }

  const subscriptionId = crypto.randomUUID()
  const handler = (event: WindowEventMap['chill-vibe:file-changed']) => {
    if (event.detail?.subscriptionId === subscriptionId) {
      onChange()
    }
  }

  window.addEventListener('chill-vibe:file-changed', handler)
  void desktop.watchFile({ workspacePath, relativePath, subscriptionId }).catch(() => {
    // A failed arm leaves the polling fallback in charge.
  })

  return () => {
    window.removeEventListener('chill-vibe:file-changed', handler)
    void desktop.unwatchFile?.(subscriptionId)
  }
}

export const saveFileContent = async (
  workspacePath: string,
  relativePath: string,
  content: string,
  expectedRevision?: string,
  encoding?: string,
): Promise<FileWriteResponse> => {
  const desktop = getDesktopApi()
  if (desktop?.writeFile) {
    const result = await desktop.writeFile({ workspacePath, relativePath, content, expectedRevision, encoding })
    return result ?? {}
  }

  const response = await fetch('/api/files/write', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ workspacePath, relativePath, content, expectedRevision, encoding }),
  })

  if (response.status === 409) return { conflict: true }
  if (!response.ok) throw new Error('Failed to write file')

  const raw = await response.text()
  if (!raw) return {}
  return JSON.parse(raw) as FileWriteResponse
}

// ── App Update ───────────────────────────────────────────────────────────────

export type UpdateCheckResult = {
  hasUpdate: boolean
  currentVersion: string
  latestVersion?: string
  assetUrl?: string
  assetDigest?: string
  downloadedPath?: string
  releaseNotes?: string
  htmlUrl?: string
  error?: string
}

export const getAppVersion = async (): Promise<string> => {
  const fn = requireDesktopAction(getDesktopApi()?.getAppVersion)
  return fn() as Promise<string>
}

export const checkForUpdate = async (): Promise<UpdateCheckResult> => {
  const fn = requireDesktopAction(getDesktopApi()?.checkForUpdate)
  return fn() as Promise<UpdateCheckResult>
}

export const downloadUpdate = async (assetUrl: string): Promise<string> => {
  const fn = requireDesktopAction(getDesktopApi()?.downloadUpdate)
  return fn(assetUrl) as Promise<string>
}

export const installUpdate = async (assetPath: string): Promise<void> => {
  const fn = requireDesktopAction(getDesktopApi()?.installUpdate)
  await fn(assetPath)
}

export const clearUserData = async (): Promise<void> => {
  const fn = requireDesktopAction(getDesktopApi()?.clearUserData)
  await fn()
}

export const onUpdateDownloadProgress = (listener: (progress: number) => void): (() => void) => {
  const fn = requireDesktopAction(getDesktopApi()?.onUpdateDownloadProgress)
  return fn(listener) as () => void
}

// 症状：并发多路流式输出时整个窗口卡死 1~19 秒，主进程 CPU 为 0 却在 IPC 管道上读写 3.8/5.9MB。
// 根因：2026-08-10 实测，每路 openChatStream 各自往 window 挂一条桥接监听器，preload 把每条
//       chat:stream-event 广播给全部 N 条，再由各自比对 subscriptionId 丢弃；5 路 streaming
//       时每条事件被分发处理 5 次，卡顿瞬间 renderer 侧实测 3.5-5.1MB / 500+ ops。
// 被否决：在回调体内提前 return —— 那正是现状，浪费发生在 window 的事件分发本身而非回调体内。
//       改为「一条共享监听器 + 按订阅 ID 精确路由」，分发次数从 O(并发路数) 降回 O(1)。
const chatStreamHandlers = new Map<string, StreamHandlers>()
let chatStreamBridgeTarget: Window | null = null

const onChatStreamBridgeEvent = (event: WindowEventMap['chill-vibe:chat-stream']) => {
  const handlers = chatStreamHandlers.get(event.detail.subscriptionId)
  if (!handlers) {
    return
  }

  dispatchChatStreamEvent(event.detail.event, event.detail.data, handlers)
}

const attachChatStreamBridge = () => {
  if (chatStreamBridgeTarget === window) {
    return
  }

  chatStreamBridgeTarget?.removeEventListener('chill-vibe:chat-stream', onChatStreamBridgeEvent)
  window.addEventListener('chill-vibe:chat-stream', onChatStreamBridgeEvent)
  chatStreamBridgeTarget = window
}

// 只有最后一路订阅关闭后才摘监听器，否则仍存活的订阅会静默收不到事件。
const detachChatStreamBridgeIfIdle = () => {
  if (chatStreamHandlers.size > 0 || !chatStreamBridgeTarget) {
    return
  }

  chatStreamBridgeTarget.removeEventListener('chill-vibe:chat-stream', onChatStreamBridgeEvent)
  chatStreamBridgeTarget = null
}

export const openChatStream = (streamId: string, handlers: StreamHandlers): ChatStreamSource => {
  const desktopApi = getDesktopApi()
  const subscribeChatStream = requireDesktopAction(desktopApi?.subscribeChatStream)
  const unsubscribeChatStream = requireDesktopAction(desktopApi?.unsubscribeChatStream)

  if (typeof window === 'undefined') {
    throw new Error(desktopBridgeUnavailableMessage)
  }

  const subscriptionId = crypto.randomUUID()

  chatStreamHandlers.set(subscriptionId, handlers)
  attachChatStreamBridge()

  void subscribeChatStream(streamId, subscriptionId).catch((error) => {
    // 迁移 / 重挂已解绑时，旧 invoke 的失败也必须和旧流事件一样丢弃。
    if (!chatStreamHandlers.delete(subscriptionId)) return
    detachChatStreamBridgeIfIdle()
    handlers.onError?.({
      message: error instanceof Error ? error.message : 'The desktop stream could not be opened.',
      recoverable: false,
    })
  })

  return {
    close() {
      if (!chatStreamHandlers.delete(subscriptionId)) return
      detachChatStreamBridgeIfIdle()
      void unsubscribeChatStream(subscriptionId)
    },
  }
}

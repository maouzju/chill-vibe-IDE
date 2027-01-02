import type { CliCompatRequest, CliCompatStatus } from '../shared/cli-compat'
import type { ProviderModelDiscovery } from '../shared/model-discovery'
import type {
  Provider,
  ClearAccountResult,
  ProviderLoginRun,
  AccountQuota,
  ProviderLoginStatus,
  AppSettings,
  AppState,
  BoardColumn,
  DockArchive,
  ArchiveRestoreReceipt,
  AppStateLoadResponse,
  AttachmentUploadRequest,
  CcSwitchImportRequest,
  CcSwitchImportResponse,
  ChatRequest,
  ChatStartResponse,
  ClosedWorkspaceLoadRequest,
  ClosedWorkspaceLoadResponse,
  ClosedWorkspaceSnapshot,
  CompactedCardHistoryLoadRequest,
  CompactedCardHistoryLoadResponse,
  ForkSessionRequest,
  ForkSessionResponse,
  NativeTurnCompletionRequest,
  NativeTurnCompletionResponse,
  ExternalHistoryListRequest,
  ExternalHistoryListResponse,
  ClaudeUsageRequest,
  ClaudeUsageResponse,
  ExternalSessionLoadRequest,
  ExternalSessionLoadResponse,
  InternalSessionHistoryLoadRequest,
  InternalSessionHistoryLoadResponse,
  InternalSessionHistoryDeleteRequest,
  IdleArchiveRequest,
  SessionHistoryEntry,
  InternalSessionHistoryHideRequest,
  InternalSessionHistoryListRequest,
  InternalSessionHistoryListResponse,
  FileCreateRequest,
  FileDeleteRequest,
  FileListRequest,
  FileListResponse,
  FileMoveRequest,
  FileSearchRequest,
  FileSearchResponse,
  FileReadRequest,
  FileReadResponse,
  FileRenameRequest,
  FileWriteRequest,
  FileWriteResponse,
  GitCommitAllRequest,
  GitCommitDiffRequest,
  GitCommitDiffResponse,
  GitCommitRequest,
  GitCommitResponse,
  GitDiscardRequest,
  GitFileHeadStateResponse,
  GitFileLineDiffResponse,
  GitFilePathRequest,
  GitLogRequest,
  GitLogResponse,
  GitOperationResponse,
  GitPullRequest,
  GitPushRequest,
  GitStageRequest,
  GitStatus,
  ImageAttachment,
  OnboardingStatus,
  ProviderStatus,
  RecentCrashRecovery,
  RendererCrashCaptureRequest,
  SetupRunRequestInput,
  SetupStatus,
  OllamaJudgeRequest,
  OllamaJudgeResponse,
  OllamaPullRequest,
  OllamaStatus,
  OllamaTask,
  SlashCommand,
  SlashCommandRequest,
  StateRecoverySelection,
  StickyNoteDocument,
  StickyNoteListRequest,
  StickyNoteListResponse,
  StickyNoteRequest,
  StickyNoteSaveRequest,
  StickyNoteSearchRequest,
  StickyNoteVersionDocument,
  StickyNoteVersionRequest,
  StreamEventMap,
} from '../shared/schema'

type DesktopStreamEventDetail = {
  subscriptionId: string
  event: keyof StreamEventMap
  data: StreamEventMap[keyof StreamEventMap]
}

declare global {
  interface Window {
    electronAPI?: {
      publishWorkspaceSessionMirror?: (mirror: unknown) => Promise<boolean>
      forgetWorkspaceSessionMirror?: (columnId: string) => Promise<void>
      minimizeWindow?: () => Promise<void>
      toggleMaximizeWindow?: () => Promise<boolean>
      closeWindow?: () => Promise<void>
      flashWindowOnce?: () => Promise<boolean>
      setUiZoomFactor?: (zoomFactor: number) => Promise<void>
      isWindowMaximized?: () => Promise<boolean>
      beginWindowPointerDrag?: () => Promise<boolean>
      moveWindowPointerDrag?: () => void
      endWindowPointerDrag?: () => void
      requestWindowHitTestRebuild?: (reason: string) => Promise<string>
      onWindowMaximizedChanged?: (listener: (maximized: boolean) => void) => (() => void)
      openFolderDialog?: () => Promise<string | null>
      openMessageLocalLink?: (href: string, workspacePath?: string, openInBrowser?: boolean) => Promise<void>
      runLocalFile?: (href: string, workspacePath?: string) => Promise<void>
      openExternalLink?: (href: string) => Promise<void>
      fetchState?: () => Promise<AppStateLoadResponse | AppState>
      prepareIdleArchive?: (request: IdleArchiveRequest) => Promise<SessionHistoryEntry | null>
      archiveHistoryEntry?: (id: string) => Promise<void>
      finishArchiveRestore?: (receipt: ArchiveRestoreReceipt) => Promise<void>
      saveDockArchive?: (column: BoardColumn) => Promise<DockArchive>
      loadDockArchive?: (key: string) => Promise<BoardColumn>
      loadSessionHistoryEntry?: (request: InternalSessionHistoryLoadRequest) => Promise<InternalSessionHistoryLoadResponse>
      loadCompactedCardHistory?: (request: CompactedCardHistoryLoadRequest) => Promise<CompactedCardHistoryLoadResponse>
      saveClosedWorkspaceSnapshot?: (snapshot: ClosedWorkspaceSnapshot) => Promise<ClosedWorkspaceSnapshot>
      loadClosedWorkspaceSnapshot?: (request: ClosedWorkspaceLoadRequest) => Promise<ClosedWorkspaceLoadResponse>
      listInternalSessionHistory?: (request: InternalSessionHistoryListRequest) => Promise<InternalSessionHistoryListResponse>
      hideInternalSessionHistory?: (request: InternalSessionHistoryHideRequest) => Promise<void>
      deleteInternalSessionHistory?: (request: InternalSessionHistoryDeleteRequest) => Promise<void>
      // Resolves with nothing on purpose: the desktop handler used to return the
      // whole state, and `ipcMain.handle` cloned that ~1MB payload back to the
      // renderer on every save even though no caller ever read it (2026-08-12).
      saveState?: (state: AppState) => Promise<void>
      syncRuntimeSettings?: (settings: AppSettings) => Promise<void>
      setAccessibilitySupport?: (
        enabled: boolean,
      ) => Promise<{ enabled: boolean; restartRequired: boolean }>
      queueStateSave?: (state: AppState) => void
      resetState?: () => Promise<AppState>
      resolveStateRecoveryOption?: (request: StateRecoverySelection) => Promise<AppStateLoadResponse>
      captureRendererCrash?: (request: RendererCrashCaptureRequest) => Promise<RecentCrashRecovery | null>
      dismissRecentCrashRecovery?: () => Promise<void>
      fetchProviders?: () => Promise<ProviderStatus[]>
      readAccountQuota?: (provider: 'claude' | 'codex', accountId?: string) => Promise<AccountQuota>
      providerLoginStatus?: (provider: Provider, accountId?: string) => Promise<ProviderLoginStatus>
      startProviderLogin?: (provider: Provider, accountId?: string) => Promise<ProviderLoginRun>
      signOutProviderAccount?: (provider: Provider, accountId: string) => Promise<ClearAccountResult>
      cancelProviderLogin?: (provider: Provider, startedAt: string, accountId?: string) => Promise<ProviderLoginRun>
      fetchCodexManagementPolicy?: () => Promise<{
        supported: boolean
        allowedSandboxModes: Array<'read-only' | 'workspace-write' | 'danger-full-access'>
        allowedApprovalPolicies: Array<'never' | 'on-request'>
        effectiveSandboxMode: 'read-only' | 'workspace-write' | 'danger-full-access'
        message?: string
      }>
      importCcSwitchRouting?: (request: CcSwitchImportRequest) => Promise<CcSwitchImportResponse>
      fetchSetupStatus?: () => Promise<SetupStatus>
      runEnvironmentSetup?: (request?: SetupRunRequestInput) => Promise<SetupStatus>
      discoverModels?: () => Promise<ProviderModelDiscovery[]>
      fetchCliCompatStatus?: () => Promise<CliCompatStatus>
      installCliCompat?: (request: CliCompatRequest) => Promise<CliCompatStatus>
      setCliCompatActive?: (request: CliCompatRequest) => Promise<CliCompatStatus>
      fetchOllamaStatus?: () => Promise<OllamaStatus>
      runOllamaInstall?: () => Promise<OllamaTask>
      runOllamaPull?: (request: OllamaPullRequest) => Promise<OllamaTask>
      judgeUrgeWithOllama?: (request: OllamaJudgeRequest) => Promise<OllamaJudgeResponse>
      fetchOnboardingStatus?: () => Promise<OnboardingStatus>
      fetchGitStatus?: (workspacePath: string) => Promise<GitStatus>
      fetchGitStatusPreview?: (workspacePath: string) => Promise<GitStatus>
      setGitStage?: (request: GitStageRequest) => Promise<GitStatus>
      discardGitChanges?: (request: GitDiscardRequest) => Promise<GitStatus>
      initGitWorkspace?: (request: GitPullRequest) => Promise<GitOperationResponse>
      commitGitChanges?: (request: GitCommitRequest) => Promise<GitCommitResponse>
      pullGitChanges?: (request: GitPullRequest) => Promise<GitOperationResponse>
      pushGitChanges?: (request: GitPushRequest) => Promise<GitOperationResponse>
      commitAllGitChanges?: (request: GitCommitAllRequest) => Promise<GitCommitResponse>
      fetchGitLog?: (request: GitLogRequest) => Promise<GitLogResponse>
      fetchCommitDiff?: (request: GitCommitDiffRequest) => Promise<GitCommitDiffResponse>
      fetchSlashCommands?: (request: SlashCommandRequest) => Promise<SlashCommand[]>
      requestChat?: (request: ChatRequest) => Promise<ChatStartResponse>
      forkProviderSession?: (request: ForkSessionRequest) => Promise<ForkSessionResponse>
      getNativeTurnCompletion?: (
        request: NativeTurnCompletionRequest,
      ) => Promise<NativeTurnCompletionResponse>
      uploadImageAttachment?: (request: AttachmentUploadRequest) => Promise<ImageAttachment>
      // Resolves with the stop result when the bridge is new enough; older
      // packaged bridges (and test stubs) resolve with undefined, which callers
      // must read as "the terminal envelope was not deferred".
      injectChatMessage?: (streamId: string, request: { prompt: string; attachments: ImageAttachment[] }) => Promise<{ injected?: boolean } | void>
      stopChat?: (streamId: string, origin?: string) => Promise<{ stopped?: boolean; settlingWithinMs?: number; interrupted?: boolean } | void>
      listExternalHistory?: (request: ExternalHistoryListRequest) => Promise<ExternalHistoryListResponse>
      getClaudeUsage?: (request: ClaudeUsageRequest) => Promise<ClaudeUsageResponse>
      loadExternalSession?: (request: ExternalSessionLoadRequest) => Promise<ExternalSessionLoadResponse>
      subscribeChatStream?: (streamId: string, subscriptionId: string) => Promise<void>
      unsubscribeChatStream?: (subscriptionId: string) => Promise<void>
      getAttachmentUrl?: (attachmentId: string) => string
      getPathForFile?: (file: File) => string

      // Remote Monitor
      startRemoteMonitor?: () => Promise<unknown>
      stopRemoteMonitor?: () => Promise<void>
      fetchRemoteMonitorStatus?: () => Promise<unknown>
      createRemoteDispatchLink?: (request: unknown) => Promise<unknown>
      revokeRemoteDispatchLink?: (id: string) => Promise<unknown>
      setRemoteDispatchLinkAccess?: (request: unknown) => Promise<unknown>
      listRemoteDispatchLinks?: () => Promise<unknown>

      // Music
      fetchMusicLoginStatus?: () => Promise<unknown>
      createMusicQrLogin?: () => Promise<unknown>
      checkMusicQrLogin?: (key: string) => Promise<unknown>
      musicLogout?: () => Promise<void>
      fetchMusicPlaylists?: () => Promise<unknown>
      fetchMusicPlaylistTracks?: (playlistId: number) => Promise<unknown>
      getMusicSongUrl?: (songId: number, quality?: string) => Promise<unknown>
      recordMusicPlay?: (trackId: number) => Promise<unknown>
      fetchMusicExplorePlaylists?: (query?: string) => Promise<unknown>

      // Proxy Stats
      fetchProxyStats?: (since?: number) => Promise<unknown>
      resetProxyStats?: () => Promise<void>
      recordProxyStatsEvent?: (request: {
        provider: 'codex' | 'claude' | 'gemini'
        event: 'request' | 'disconnect' | 'recovery_success' | 'recovery_fail'
        endpoint: string
        attempt?: number
        errorType?: string
      }) => Promise<void>
      fetchTurnWasteLedger?: (sinceDay?: string) => Promise<unknown>
      recordTurnWaste?: (request: unknown) => Promise<void>

      // White Noise
      fetchWhiteNoiseScenes?: () => Promise<unknown>
      generateWhiteNoiseScene?: (prompt: string | null) => Promise<unknown>
      deleteWhiteNoiseScene?: (sceneId: string) => Promise<unknown>
      ensureAmbientAudio?: (generator: string, url?: string) => Promise<string>
      readAmbientAudioBuffer?: (generator: string, url?: string) => Promise<ArrayBuffer>

      listStickyNotes?: (request: StickyNoteListRequest) => Promise<StickyNoteListResponse>
      loadStickyNote?: (request: StickyNoteRequest) => Promise<StickyNoteDocument>
      saveStickyNote?: (request: StickyNoteSaveRequest) => Promise<StickyNoteDocument>
      searchStickyNotes?: (request: StickyNoteSearchRequest) => Promise<StickyNoteListResponse>
      loadStickyNoteVersion?: (request: StickyNoteVersionRequest) => Promise<StickyNoteVersionDocument>
      restoreStickyNoteVersion?: (request: StickyNoteVersionRequest) => Promise<StickyNoteDocument>
      revealStickyNoteLocation?: (workspacePath: string) => Promise<void>

      // Weather
      fetchWeather?: (city?: string) => Promise<unknown>
      searchCities?: (query: string) => Promise<unknown>

      // File System
      listFiles?: (request: FileListRequest) => Promise<FileListResponse>
      searchFiles?: (request: FileSearchRequest) => Promise<FileSearchResponse>
      createFile?: (request: FileCreateRequest) => Promise<void>
      createDirectory?: (request: FileCreateRequest) => Promise<void>
      renameEntry?: (request: FileRenameRequest) => Promise<void>
      moveEntry?: (request: FileMoveRequest) => Promise<void>
      deleteEntry?: (request: FileDeleteRequest) => Promise<void>
      readFile?: (request: FileReadRequest) => Promise<FileReadResponse>
      copyFileToClipboard?: (request: FileReadRequest) => Promise<void>
      prepareImageCopy?: (request: { src: string }) => Promise<{ copied: true } | { mimeType: string; data: Uint8Array }>
      writeFile?: (request: FileWriteRequest) => Promise<FileWriteResponse | void>
      readNearestTsconfig?: (request: FileReadRequest) => Promise<{
        compilerOptions: Record<string, unknown> | null
      }>
      readGitHeadFile?: (request: GitFilePathRequest) => Promise<GitFileHeadStateResponse>
      readGitFileLineDiff?: (request: GitFilePathRequest) => Promise<GitFileLineDiffResponse>
      // Explicit subscribe protocol: a serializable result, never a bare
      // boolean, so a failed arm stays distinguishable across the bridge.
      watchFile?: (request: {
        workspacePath: string
        relativePath: string
        subscriptionId: string
      }) => Promise<{ subscribed: boolean; reason?: string }>
      unwatchFile?: (subscriptionId: string) => Promise<void>

      // App Update
      syncProjectLaunch?: (times: string[]) => Promise<void>
      getAppVersion?: () => Promise<string>
      checkForUpdate?: () => Promise<unknown>
      downloadUpdate?: (assetUrl: string) => Promise<string>
      installUpdate?: (assetPath: string) => Promise<void>
      clearUserData?: () => Promise<void>
      onUpdateDownloadProgress?: (listener: (progress: number) => void) => (() => void)

      // Crash Logging
      logError?: (level: string, message: string, meta?: unknown) => Promise<void>
    }
  }

  interface WindowEventMap {
    'chill-vibe:chat-stream': CustomEvent<DesktopStreamEventDetail>
    'chill-vibe:file-changed': CustomEvent<{ subscriptionId: string }>
  }
}

export {}

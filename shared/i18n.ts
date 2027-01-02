import type { AppLanguage, ChatMessage, ContextCompactionReason, Provider, SlashCommandSource } from './schema.js'

export const defaultAppLanguage: AppLanguage = 'zh-CN'

export const settingsNavigationText = {
  zh: {
    basicsNote: '常用设置的快捷入口，完整选项可按分类查看。',
    categories: {
      connections: '账号与连接',
      models: '模型',
      agent: 'Agent 行为',
      automation: '自动化',
      appearance: '工作区与外观',
      system: '系统维护',
    },
    categoryNotes: {
      connections: '连接账号、配置接口和代理，检查 CLI 环境。',
      models: '选择默认模型和思考档位，管理模型列表。',
      agent: 'Agent 行为导航',
      automation: '安排唤醒、循环执行和空闲会话归档。',
      appearance: '选择工作区卡片，调整主题、字体和编辑器。',
      system: '检查更新，管理应用行为。实验功能和本地数据在高级设置中。',
    },
  },
  en: {
    basicsNote: 'Shortcuts to frequently used settings. Browse the categories for all options.',
    categories: {
      connections: 'Accounts & connections',
      models: 'Models',
      agent: 'Agent behavior',
      automation: 'Automation',
      appearance: 'Workspace & appearance',
      system: 'System maintenance',
    },
    categoryNotes: {
      connections: 'Connect accounts, manage routing and proxies, and check the CLI environment.',
      models: 'Choose a default model and reasoning effort, and manage the model list.',
      agent: 'Agent behavior navigation',
      automation: 'Schedule wake-ups, repeat tasks and archive idle chats.',
      appearance: 'Choose cards and adjust the theme, fonts and editor.',
      system: 'Check for updates and configure app behavior. Find experiments and local data in Advanced settings.',
    },
  },
}

export const settingsScopeText = {
  zh: {
    globalDefault: '全局默认',
    currentSession: '当前会话',
    goToSession: '去会话设置',
  },
  en: {
    globalDefault: 'Global default',
    currentSession: 'Current chat',
    goToSession: 'Open chat settings',
  },
}

type LocaleText = {
  paneTabRename: string
  paneTabPin: string
  paneTabUnpin: string
  loadingEyebrow: string
  loadingTitle: string
  loadingDescription: string
  serviceErrorTitle: string
  serviceErrorDescription: string
  retry: string
  reset: string
  openSettings: string
  closeSettings: string
  preferences: string
  settingsTitle: string
  settingsPanelHeading: string
  settingsGroupAppearance: string
  settingsGroupMusic: string
  settingsGroupEditor: string
  editorFontSizeLabel: string
  editorWordWrapLabel: string
  editorMinimapLabel: string
  editorTabSizeLabel: string
  settingsGroupModels: string
  settingsGroupCodexSafety: string
  settingsGroupEnvironment: string
  settingsGroupUtility: string
  settingsGroupExperimental: string
  settingsGroupData: string

  experimentalMusicLabel: string
  experimentalWhiteNoiseLabel: string
  experimentalWeatherLabel: string
  experimentalStatsLabel: string
  agentDoneSoundLabel: string
  agentDoneSoundVolumeLabel: string
  allAgentsDoneSoundLabel: string
  workspaceDoneSoundLabel: string
  autoUrgeLabel: string
  autoUrgeHint: string
  autoUrgeTypesLabel: string
  autoUrgeTypesHint: string
  autoUrgeTypeNameLabel: string
  autoUrgeTypeNamePlaceholder: string
  autoUrgeAddType: string
  autoUrgeUseType: string
  autoUrgeCurrentType: string
  autoUrgeRemoveType: string
  autoUrgeRunningStatus: string
  contextUsageSummary: (used: string, size: string, percent: number) => string
  contextUsageSummaryUnknownWindow: (used: string) => string
  contextUsageAutoCompactHint: (summary: string, thresholdPercent: number) => string
  contextUsageCacheHit: (percent: number) => string
  contextUsageCacheDrop: (percent: number, previousPercent: number) => string
  contextUsageAwaitingReading: string
  contextUsageComparison: (reason: ContextCompactionReason | undefined, before: string, after: string | undefined) => string
  turnWasteTitle: string
  turnWasteDisconnects: (count: number) => string
  turnWasteTurnResends: (count: number) => string
  turnWasteSessionRestarts: (count: number) => string
  turnWasteCacheRewrites: (count: number, tokens: string) => string
  turnWasteSpoken: (lines: readonly string[]) => string
  // 耗时小行后面追加的短段（docs/specs/token-waste-indicator「耗时行」）。
  turnWasteInlineRetries: (count: number) => string
  turnWasteInlineResends: (count: number) => string
  turnWasteInlineRestarts: (count: number) => string
  turnWasteInlineCacheRewrite: (count: number, tokens: string | undefined) => string
  autoUrgeMessageLabel: string
  autoUrgeMessagePlaceholder: string
  autoUrgeSuccessKeywordLabel: string
  autoUrgeSuccessKeywordPlaceholder: string
  autoUrgeReenableHint: string
  autoUrgeToggleTooltip: string
  autoUrgeGlobalControlLabel: string
  autoUrgeGlobalControlHint: string
  autoUrgeGlobalToggleLabel: string
  autoUrgeGlobalTypeAriaLabel: string
  autoUrgeJudgeModeLabel: string
  autoUrgeJudgeModeKeyword: string
  autoUrgeJudgeModeLocalModel: string
  autoUrgeJudgeModelLabel: string
  autoUrgeJudgeModelEmpty: string
  repeatLoopFeatureLabel: string
  repeatLoopFeatureHint: string
  repeatLoopLabel: string
  repeatLoopHint: string
  repeatLoopCountLabel: string
  repeatLoopCountHint: string
  repeatLoopCountUnlimited: string
  repeatLoopStatusLabel: string
  repeatLoopStatusHint: string
  repeatLoopReport: string
  repeatLoopRange: (first: number, last: number) => string
  repeatLoopRun: (run: number, total?: number) => string
  repeatLoopCompleted: (count: number) => string
  repeatLoopLast: string
  repeatLoopError: string
  repeatLoopStopped: string
  repeatLoopEmpty: string
  repeatLoopRecent: (count: number) => string
  repeatLoopUnavailable: string
  repeatLoopChooseRun: string
  repeatLoopContinue: string
  repeatLoopOpening: string
  repeatLoopOpenFailed: string
  wakeTimerFeatureLabel: string
  wakeTimerFeatureHint: string
  wakeTimerLabel: string
  wakeTimerHint: string
  wakeTimerModeLabel: string
  wakeTimerModeHint: string
  wakeTimerModeWorkspace: string
  wakeTimerModeLeftTab: string
  wakeTimerModeDuration: string
  wakeTimerSendAfterMinutes: (minutes: number) => string
  wakeTimerTurnOff: string
  wakeTimerModeSessions: string
  wakeTimerSessionsHint: string
  wakeTimerSessionsEmpty: string
  wakeTimerSessionsTimeoutLabel: string
  wakeTimerSessionsTimeoutHint: string
  wakeTimerWaitingSessions: (count: number, titles: readonly string[]) => string
  wakeTimerWaitingAgents: (count: number, titles: readonly string[]) => string
  wakeTimerDurationLabel: string
  wakeTimerDurationHint: string
  wakeTimerMinutes: string
  wakeTimerWorkspaceAgentCount: (count: number) => string
  wakeTimerLeftUnavailable: string
  wakeTimerBatchRearms: string
  wakeTimerPendingStatus: string
  wakeTimerWakeNow: string
  wakeTimerCancel: string
  ollamaSectionTitle: string
  ollamaSectionHint: string
  ollamaStatusNotInstalled: string
  ollamaStatusNotRunning: string
  ollamaStatusRunning: string
  ollamaModelsLabel: string
  ollamaInstallButton: string
  ollamaStartButton: string
  ollamaPullRecommendedButton: string
  ollamaRecommendHint: string
  ollamaRefreshButton: string
  ollamaTaskRunningLabel: string
  ollamaTaskErrorLabel: string
  ollamaTaskSuccessLabel: string
  weatherCityLabel: string
  weatherCityPlaceholder: string
  language: string
  languageChinese: string
  languageEnglish: string
  theme: string
  light: string
  dark: string
  systemTheme: string
  customTheme: string
  customThemeBase: string
  accentColor: string
  accentColorHint: string
  defaultAccentColor: string
  resetAccentColor: string
  uiScale: string
  fontFamily: string
  fontScale: string
  lineHeight: string
  neteaseMusic: string
  showAlbumCover: string
  neteaseLogout: string
  defaultRequestModels: string
  codexPersonalityLabel: string
  codexPersonalityNote: string
  codexPersonalityDefault: string
  codexPersonalityNone: string
  codexPersonalityFriendly: string
  codexPersonalityPragmatic: string
  codexFastModeLabel: string
  replyLabel: string
  replyHint: string
  sessionFastLabel: string
  sessionFastHint: string
  sessionFastConfirm: string
  sessionFollowProject: (enabled: boolean) => string
  sessionFastGlobal: (enabled: boolean) => string
  sessionFastOn: string
  sessionFastOff: string
  codexFastModeNote: string
  codexFastModeDialogTitle: string
  codexFastModeDialogBody: string
  codexFastModeDialogWarning: string
  codexFastModeDialogCancel: string
  codexFastModeDialogConfirm: string
  modelUpgradeDialogTitle: string
  modelUpgradeDialogBody: string
  modelUpgradeDialogNote: string
  modelUpgradeDialogKeep: string
  modelUpgradeItemSeparator: string
  modelUpgradeDialogConfirm: string
  modelDiscoveryDialogTitle: string
  modelDiscoveryDialogBody: string
  modelDiscoveryDialogNote: string
  modelDiscoveryDialogAddOne: string
  modelDiscoveryDialogAddAll: string
  modelDiscoveryDialogIgnore: string
  agentOutsideWorkspaceWriteLabel: string
  agentOutsideWorkspaceWriteNote: string
  computerUseLabel: string
  computerUseNote: string
  desktopControlLabel: string
  desktopControlNote: string
  confidentCloseLabel: string
  confidentCloseNote: string
  confidentCloseNoticeLabel: string
  confidentCloseNoticeRestore: string
  confidentCloseNoticeDismiss: string
  confidentCloseLogTitle: string
  confidentCloseTrayButtonLabel: (count: number) => string
  confidentCloseLogEmpty: string
  confidentCloseLogClear: string
  confidentCloseLogRestored: string
  confidentCloseLogGone: string
  confidentCloseLogWorkspaceClosed: string
  jevExplainMcp: string
  jevExplainJev: string
  jevLabel: string
  jevNote: string
  jevApiKeyLabel: string
  jevApiKeyPlaceholder: string
  jevApiKeyMissing: string
  jevApiUrlLabel: string
  jevApiUrlPlaceholder: string
  codexManagementPolicyTitle: string
  codexManagementPolicyDetecting: string
  codexManagementPolicyRefresh: string
  codexManagementPolicyAllowed: (modes: string) => string
  codexManagementPolicyUnavailable: (message: string) => string
  codexDestructiveCommandProtectionLabel: string
  attackPatternProtectionLabel: string
  attackPatternProtectionNote: string
  memoryBudgetLabel: string
  memoryBudgetNote: string
  memoryBudgetMinFreeLabel: string
  memoryBudgetMinCommitLabel: string
  memoryBudgetMaxCpuLabel: string
  claudeMaxConcurrentSubagentsLabel: string
  claudeMaxConcurrentSubagentsNote: string
  codexDestructiveCommandProtectionNote: string
  codexIsolatedHomeLabel: string
  codexIsolatedHomeNote: string
  remoteMonitorButtonLabel: string
  remoteMonitorDialogTitle: string
  remoteMonitorDialogBody: string
  remoteMonitorStarting: string
  remoteMonitorStartFailed: (message: string) => string
  remoteMonitorCopyLink: string
  remoteMonitorLinkCopied: string
  remoteMonitorStop: string
  remoteMonitorCloseDialog: string
  remoteMonitorLanFallbackWarning: string
  remoteMonitorClientCount: (count: number) => string
  remoteMonitorSecurityNote: string
  remoteDispatchTitle: string
  remoteDispatchBody: string
  remoteDispatchProjectLabel: string
  remoteDispatchCreate: string
  remoteDispatchCreateFailed: (message: string) => string
  remoteDispatchEmpty: string
  remoteDispatchLinkMeta: (sessionCount: number, viewerCount: number) => string
  remoteDispatchLinkUsage: (tokens: string, minutesAgo: number | null) => string
  remoteDispatchAllowProject: string
  remoteDispatchRevoke: string
  remoteDispatchSecurityNote: string
  gitAgentModel: string
  gitAgentModelNote: string
  gitAgentModelProviderHint: string
  systemPromptLabel: string
  systemPromptNote: string
  crossProviderSkillReuseLabel: string
  crossProviderSkillReuseNote: string
  accessibilitySupportLabel: string
  accessibilitySupportNote: string
  closeBehaviorLabel: string
  closeBehaviorNote: string
  closeBehaviorQuit: string
  closeBehaviorMinimize: string
  closeBehaviorTray: string
  restoreDefaultSystemPrompt: string
  applyToExistingChats: string
  resetInterfaceDefaults: string
  clickToSetPath: string
  pathPlaceholder: string
  selectFolder: string
  pathPickerUnavailable: string
  pathPickerOpenFailed: (message: string) => string
  copyColumn: string
  addChat: string
  deleteColumn: string
  closeWorkspaceDialogTitle: string
  closeWorkspaceDialogBody: string
  closeWorkspaceDialogHistory: string
  closeWorkspaceDialogStreams: string
  closeWorkspaceCancel: string
  closeWorkspaceConfirm: string
  closeWorkspacePending: string
  remoteDispatchedTabHint: string
  collapseRemoteTabs: (count: number) => string
  expandRemoteTabs: (count: number) => string
  closeRemoteSessionDialogTitle: (count: number) => string
  closeRemoteSessionDialogBody: (count: number) => string
  closeRemoteSessionConfirm: string
  empty: string
  emptyColumnTitle: string
  emptyColumnDescription: string
  addWorkspace: string
  dockColumnZoneLabel: string
  dockColumnToTopbar: string
  restoreDockedColumn: (name: string) => string
  dockedColumnRunning: string
  dockedColumnNewResult: string
  resizeColumn: string
  deleteCard: string
  planMode: string
  planModeHint: string
  // 超管权限：这个会话能读写同一工作区里的其他会话。任何卡片都能开。
  adminAccessLabel: string
  defaultAdminAccessLabel: string
  defaultAdminAccessHint: string
  adminAccessHint: string
  adminAccessBadgeTitle: string
  placeholderSetWorkspace: string
  placeholderInputTask: string
  placeholderCliUnavailable: string
  removeAttachment: string
  pastedImageAlt: (index: number) => string
  pastedImagesReady: (count: number) => string
  imageAttachmentsRequireCodex: string
  stopRun: string
  sendMessage: string
  deferSendMessage: string
  queuedSendSummary: (count: number, preview: string, attachmentCount: number) => string
  wakeTimerQueuePreview: (preview: string, attachmentCount: number) => string
  queuedSendNow: string
  queuedSendFirstNow: string
  queuedSendCancel: string
  queuedSendCount: (count: number) => string
  queuedSendEdit: string
  queuedSendWithdraw: string
  queuedSendWithdrawAll: string
  queuedSendSave: string
  queuedSendDiscard: string
  agentPendingStatus: (reason: string, checkInTime: string) => string
  agentPendingCheckInNow: string
  agentPendingMarkDone: string
  slashCommands: string
  loadingSlashCommands: string
  noMatchingSlashCommands: string
  resizeCard: string
  resizeCardTitle: string
  appBadge: string
  nativeBadge: string
  skillBadge: string
  codexDefaultModelLabel: string
  claudeDefaultModelLabel: string
  geminiDefaultModelLabel: string
  you: string
  assistant: string
  system: string
  log: string
  logWithProvider: (provider: string) => string
  unexpectedError: string
  runStopped: string
  attackPatternStopMessage: string
  userInterrupted: string
  localCliUnavailable: string
  statusProvider: string
  statusModel: string
  cardProfileSection: string
  cardProfileFollowGlobal: string
  statusWorkspace: string
  statusSession: string
  statusCli: string
  statusSlashMode: string
  statusProviderDefaultModel: string
  statusWorkspaceUnset: string
  statusSessionPending: string
  statusCliAvailable: string
  statusCliUnavailable: string
  codexSlashMode: string
  claudeSlashMode: string
  currentModel: string
  modelCommandUsage: string
  unknownModel: (value: string) => string
  customModelApplied: (value: string) => string
  switchedModel: (model: string) => string
  newChat: string
  doubleClickToRename: string
  genericWorkspaceChannel: string
  developmentChannel: string
  reviewChannel: string
  featureChat: string
  planChat: string
  draftChat: string
  appSlashCommandsTitle: string
  appSlashHelp: string
  appSlashModel: string
  appSlashNew: string
  appSlashClear: string
  appSlashStatus: string
  claudeSlashCommandsFooter: string
  codexSlashCommandsFooterOne: string
  codexSlashCommandsFooterTwo: string
  claudeNativeCommandPrefix: string
  codexNativeCommandPrefix: string
  recentWorkspaces: string
  editPath: string
  clearRecent: string
  removeSelected: string
  noRecentWorkspaces: string
  back: string
  sessionHistory: string
  historyRecentMessagesBelow: string
  historyJumpToMessage: string
  scheduleRunStatus: Record<'dispatched' | 'running' | 'failed' | 'stopped' | 'completed', string>
  scheduleLastRun: (time: string) => string
  scheduleOpenFailed: string
  scheduleOpening: string
  scheduleViewChat: string
  scheduleUnavailable: string
  searchSessionHistory: string
  searchSessionHistoryPlaceholder: string
  noSessionHistory: string
  noMatchingSessionHistory: string
  archiveSessionHistoryEntry: string
  archiveSessionHistoryEntryConfirm: (title: string) => string
  externalHistory: string
  importSession: string
  loadingExternalHistory: string
  noExternalHistory: string
  noMatchingExternalHistory: string
  importingSession: string
  whiteNoiseEmptyTitle: string
  whiteNoiseEmptyDescription: string
  whiteNoisePlaceholder: string
  whiteNoiseGenerate: string
  whiteNoiseRandom: string
  whiteNoiseGenerating: string
  whiteNoiseDelete: string
  whiteNoiseStop: string
  whiteNoisePlaying: string
  whiteNoiseMasterVolume: string
  whiteNoiseNoLayers: string
  weatherCardLabel: string
  weatherFetchError: string
  weatherLoading: string
  weatherConditions: Record<string, string>
  forkConversation: string
  messageExcludedFromContext: string
  thinking: string
  thinkingHint: string
  thinkingDepthLabel: string
  thinkingDepthHint: string
  reasoningKnobTitle: (tier: string, level: number | null, levels: number) => string
  thinkingDepthInactiveHint: string
  ultracodeLabel: string
  ultracodeHint: string
  persistentLabel: string
  persistentHint: string
  composerSettings: string
  stickyNotePlaceholder: string
  stickyNoteTitle: string
  stickyNoteRestorePrompt: string
  stickyNoteRestoreAction: string
  stickyNoteHistoryAction: string
  stickyNoteLocationAction: string
  stickyNoteExistingTitle: string
  stickyNoteOpenAction: string
  stickyNoteNoHistory: string
  stickyNoteRestoreVersionAction: string
  stickyNoteHistoryLoading: string
  stickyNoteLocalSaveError: string
  stickyNoteSearchPlaceholder: string
  stickyNoteSearchResults: string
  stickyNoteNoSearchResults: string
  stickyNoteImageInsertAction: string
  stickyNoteImagesLabel: string
  stickyNoteImageUploading: string
  stickyNoteImageUploadError: string
  stickyNoteImageCopyAction: string
  stickyNoteImageCopied: string
  stickyNoteImageCopyError: string
  brainstormTitle: string
  brainstormPlaceholder: string
  brainstormAnswerCountLabel: string
  brainstormStart: string
  brainstormDeleteAll: string
  brainstormDeleteAnswer: string
  brainstormIdeaLabel: string
  brainstormRejectedCount: (count: number) => string
  brainstormGenerating: string
  brainstormWaiting: string
  brainstormIdleSlot: string
  brainstormEmptyHint: (count: number) => string
  emptyStateToolsLabel: string
  emptyStateGitDescription: string
  emptyStateFilesTitle: string
  emptyStateFilesDescription: string
  emptyStateStickyDescription: string
  emptyStateBrainstormDescription: string
  emptyStateWeatherDescription: string
  emptyStateMusicDescription: string
  emptyStateWhiteNoiseDescription: string
  emptyStateAutomationBoardTitle: string
  emptyStateAutomationBoardDescription: string
  emptyStateStatsTitle: string
  emptyStateStatsDescription: string

  // Stats card
  statsCardTitle: string
  statsRange90: string
  statsRange180: string
  statsRange365: string
  statsSessionsLabel: string
  statsMessagesLabel: string
  statsStreakLabel: string
  statsActiveDaysLabel: string
  statsDaysUnit: string
  statsSessionsBreakdown: (live: number, archived: number) => string
  /**
   * 「消息」「活跃天数」两块的副标题统计的是**会话数**，与上方的主值不是同一个维度，
   * 所以单位词不能省：写成「最近 7 天 · 3」会被读成"最近 7 天只有 3 条消息"。
   */
  statsRecentSessions: (window: string, sessions: number) => string
  statsRecent7: string
  statsRecent30: string
  statsProviderLabel: string
  statsHeatmapLess: string
  statsHeatmapMore: string
  // 两个数字都要报，包括 0 ——「这天 0 段会话」和「这天没数据」是两件事。
  statsHeatmapTooltip: (date: string, messages: number, sessions: number) => string
  // 日历按哪个口径着色：消息条数 / 会话段数。
  statsHeatMetricLabel: string
  statsHeatMetricMessages: string
  statsHeatMetricSessions: string
  statsTokensTitle: string
  statsTokensScopeHint: (sessionsMissingUsage: number, archivedPerWorkspaceCap: number) => string
  statsTokensEmpty: string
  statsTokensInput: string
  statsTokensOutput: string
  statsTokensCacheRead: string
  statsTokensCacheWrite: string
  statsTokensTurns: string
  statsTokensPeak: string
  statsTokensCost: string
  statsWeekdayLabels: readonly string[]
  statsMonthLabels: readonly string[]

  // Stats card — 「全部 Claude 用量」视图（docs/specs/claude-usage-ledger）
  statsViewLabel: string
  statsViewBoard: string
  statsViewClaude: string
  usagePresetToday: string
  usagePresetYesterday: string
  usagePresetLast7: string
  usagePresetLast30: string
  usagePresetThisMonth: string
  usagePresetLastMonth: string
  usagePresetAll: string
  usageRefresh: string
  usageScanning: (done: number, total: number) => string
  usageUpdatedAt: (time: string) => string
  usageNeverScanned: string
  usageLoadFailed: string
  usageKpiTotalCost: string
  usageKpiDailyAverage: string
  usageKpiActiveDays: (days: number) => string
  usageKpiTokens: string
  usageKpiOutputTokens: (tokens: string) => string
  usageKpiSessions: string
  usageKpiProjects: (count: number) => string
  usageKpiTop: string
  usageKpiTopShare: (percent: string) => string
  usageKpiTopShareTokens: (percent: string) => string
  usageMetricCost: string
  usageMetricTokens: string
  usageMetricPrompts: string
  usageMetricPromptChars: string
  usageChartTitle: Record<'cost' | 'tokens' | 'prompts' | 'promptChars', string>
  usageOtherProjects: string
  usageTooltipRest: (count: number) => string
  usageTooltipEmpty: string
  usageTableTitle: string
  usageSearchPlaceholder: string
  usageColProject: string
  usageColCost: string
  usageColShare: string
  usageColTokens: string
  usageColModels: string
  usageColSessions: string
  usageColPrompts: string
  usageColChars: string
  usageColLastUsed: string
  usageTableEmpty: string
  usagePriceNote: (copiedOn: string) => string
  usageProviderFilterLabel: string
  usageProviderAll: string
  usageColProviders: string
  usageColShareTokens: string
  usageKpiCostClaudeOnly: string
  usageProjectLabels: Record<'(temp)' | '(git-root)' | '(claude-config)' | '(home)' | '(unknown)', string>
  usageFamilyLabels: Record<'fable' | 'opus' | 'sonnet' | 'haiku', string>

  // Automation Board
  automationBoardTitle: string
  automationBoardLaneStandby: string
  automationBoardLaneRunning: string
  automationBoardLaneDone: string
  automationBoardLaneStandbyHint: string
  automationBoardLaneRunningHint: string
  automationBoardLaneDoneHint: string
  automationBoardNewRequirementPlaceholder: string
  // 项卡片底部的输入框发给的是这一项自己，不是"加入待命"，必须和上面那条分开。
  automationBoardItemNudgePlaceholder: string
  automationBoardItemMoreAction: string
  automationBoardItemLessAction: string
  automationBoardAddRequirement: string
  // 待命输入区的执行参数折叠开关。这组参数在创建那一刻就写进新项，不是事后改。
  automationBoardComposeSettingsLabel: string
  automationBoardComposeSettingsHint: string
  automationBoardEmptyLane: string
  automationBoardResizeLane: string
  automationBoardItemCount: (count: number) => string
  // 泳道头上"此刻真的在跑几个"，点一下逐个定位过去。
  automationBoardRunningCount: (count: number) => string
  automationBoardLocateRunningHint: string
  automationBoardPopOutAction: string
  // 拖出去的反向操作，挂在 tab 右键菜单上：拖回去要求泳道落点当场可见，这条不要求。
  automationBoardAbsorbTabAction: string
  automationBoardStopAction: string
  automationBoardStartAction: string
  automationBoardDeleteAction: string
  automationBoardClearLaneAction: string
  automationBoardClearLaneConfirm: (count: number) => string
  automationBoardRunAllStandbyAction: string
  automationBoardSaveTemplateAction: string
  automationBoardMoveToStandby: string
  automationBoardMoveToRunning: string
  automationBoardMoveToDone: string
  automationBoardTemplatesLabel: string
  automationBoardTemplatesEmpty: string
  automationBoardTemplateRenameAction: string
  automationBoardTemplateDeleteAction: string
  automationBoardTemplateNamePrompt: string
  automationBoardTemplateSaved: string
  // 内置模板名。v2 起监工就是这个模板，没有独立的监工实体。
  automationBoardSupervisorTemplateName: string
  automationBoardTemplateConfigureAction: string
  automationBoardTemplateCloseAction: string
  automationBoardTemplateNameLabel: string
  automationBoardTemplateRequirementLabel: string
  automationBoardTemplateModelLabel: string
  automationBoardTemplateExecutionLabel: string
  automationBoardTemplateAdminAccessLabel: string
  automationBoardTemplateAdminAccessHint: string
  automationBoardTemplateRunNowAction: string
  automationBoardTemplateResetRequirementAction: string
  automationBoardTriggerLabel: string
  automationBoardTriggerHint: string
  automationBoardTriggerEnableLabel: string
  automationBoardTriggerKindLastItemSettled: string
  automationBoardTriggerLaneLabel: string
  automationBoardTriggerIntervalLabel: string
  automationBoardTriggerBadgeTitle: string
  // 计划唤醒在看板语境下的方位文案：普通 tab 是"左侧"，看板项是"上方"。
  automationBoardWakeAboveLabel: string
  automationBoardWakeModeHint: string
  automationBoardWakeAboveTargetHint: (title: string) => string
  automationBoardWakeAboveUnavailable: string
  automationBoardCrossWorkspaceRejected: string
  automationBoardMessagesTruncated: (hidden: number) => string

  // App Update
  settingsGroupUpdate: string
  imageGenerated: string
  updateDesktopOnly: string
  updateReminderToggle: string
  updateSchedule: string
  updateCancel: string
  updateIdleHint: string
  updateNoNotes: string
  updateView: string
  updateDismiss: string
  updateChecking: string
  updateAvailable: (version: string) => string
  updateDownloading: (percent: number) => string
  updateReady: (version: string) => string
  updateInstalling: string
  updateInstallNow: string
  updateCheckNow: string
  updateNoUpdate: string
  updateError: string
  updateCurrentVersion: (version: string) => string
  clearUserDataButton: string
  clearUserDataDialogTitle: string
  clearUserDataDialogBody: string
  clearUserDataDialogChats: string
  clearUserDataDialogSettings: string
  clearUserDataDialogCaches: string
  clearUserDataDialogWarning: string
  clearUserDataCancel: string
  clearUserDataConfirm: string
  clearUserDataPending: string
  streamRecoveryReconnecting: (attempt: number, max: number | 'unlimited') => string
  streamRecoveryNativeReconnecting: string
  streamRecoveryResumed: string
  streamRecoveryFailed: string
  streamRecoveryAutoRetryScheduled: (time: string, attempt: number) => string
  streamRecoveryManualResume: string
  codexSilenceTimeout: string
  codexSilenceMinutes: (minutes: number) => string
  codexSilenceTimeoutNote: string
  codexWaitSlow: string
  codexToolInput: string
  codexToolInputProgress: (fragments: number, seconds: number) => string
  codexWaitRetry: string
  codexWaitReconnect: string
}

const localeTextByLanguage: Record<AppLanguage, LocaleText> = {
  'zh-CN': {
    paneTabRename: '重命名标签页',
    paneTabPin: '固定到标签栏',
    paneTabUnpin: '取消固定',
    loadingEyebrow: 'Chill Vibe',
    loadingTitle: '正在连接本地工作区服务',
    loadingDescription: '正在恢复看板，并检查本地 CLI 是否可用。',
    serviceErrorTitle: '无法连接本地工作区服务',
    serviceErrorDescription: '请先启动开发服务器，然后再试一次。',
    retry: '重试',
    reset: '重置',
    openSettings: '打开设置',
    closeSettings: '关闭设置',
    settingsPanelHeading: '\u754c\u9762\u548c\u8bf7\u6c42\u8bbe\u7f6e',
    preferences: '偏好',
    settingsTitle: '设置',
    settingsGroupAppearance: '外观',
    settingsGroupMusic: '音乐',
    settingsGroupEditor: '编辑器',
    editorFontSizeLabel: '字号',
    editorWordWrapLabel: '自动换行',
    editorMinimapLabel: '缩略图',
    editorTabSizeLabel: '缩进宽度',
    settingsGroupModels: '模型',
    settingsGroupCodexSafety: 'Agent 安全防护',
    settingsGroupEnvironment: '环境设置',
    settingsGroupUtility: '实用',
    settingsGroupExperimental: '卡片类型',
    settingsGroupData: '本地数据',

    experimentalMusicLabel: '网易云音乐',
    experimentalWhiteNoiseLabel: '白噪音',
    experimentalWeatherLabel: '天气',
    experimentalStatsLabel: '统计',
    agentDoneSoundLabel: 'Agent 完成音效',
    agentDoneSoundVolumeLabel: '音量',
    allAgentsDoneSoundLabel: '全完成提示音',
    workspaceDoneSoundLabel: '单工作区全完成提示音',
    autoUrgeLabel: '自动鞭策',
    autoUrgeHint: '这个会话每答完一轮就自动追发一条催办消息，直到回复里出现成功触发词。适合让 Agent 自己把活干完，不用你守着按回车。',
    autoUrgeTypesLabel: '鞭策类型',
    autoUrgeTypesHint: '选这次用哪套催办话术：不同类型有各自的消息内容和成功触发词，可在设置 → 自动鞭策里增删。',
    autoUrgeTypeNameLabel: '类型名称',
    autoUrgeTypeNamePlaceholder: '例如：严格验收',
    autoUrgeAddType: '新增鞭策类型',
    autoUrgeUseType: '使用此类型',
    autoUrgeCurrentType: '当前类型',
    autoUrgeRemoveType: '删除类型',
    autoUrgeRunningStatus: '鞭策中...',
    contextUsageSummary: (used, size, percent) => `上下文已用 ${used} / ${size}（${percent}%）`,
    contextUsageSummaryUnknownWindow: (used) => `上下文已用 ${used}`,
    contextUsageAutoCompactHint: (summary, thresholdPercent) =>
      `${summary}。到 ${thresholdPercent}% 时，下一条消息发出前会先自动压缩。`,
    contextUsageCacheHit: (percent) => `最近一轮缓存命中 ${percent}%`,
    contextUsageCacheDrop: (percent, previousPercent) =>
      `最近一轮缓存命中 ${percent}%（较上轮 ${previousPercent}% 骤降）`,
    contextUsageAwaitingReading: '等待新的上下文占用读数',
    contextUsageComparison: (reason, before, after) => {
      const label = reason ? { 'before-send': '发送前自动压缩', manual: '手动压缩', 'cli-auto': 'CLI 自动压缩' }[reason] : after ? '最近回落' : '压缩前后'
      return `${label}：${before} → ${after ?? '等待新读数'}`
    },
    turnWasteTitle: '额外消耗',
    turnWasteDisconnects: (count) => `503/断线自动重试 ${count} 次（一般不计费）`,
    turnWasteTurnResends: (count) => `整轮重发 ${count} 次`,
    turnWasteSessionRestarts: (count) => `会话清空后带摘要重开 ${count} 次`,
    turnWasteCacheRewrites: (count, tokens) => `缓存整段重写 ${count} 次，约 ${tokens} tokens`,
    turnWasteSpoken: (lines) => `额外消耗：${lines.join('；')}`,
    turnWasteInlineRetries: (count) => `重试 ${count} 次`,
    turnWasteInlineResends: (count) => `重发 ${count} 次`,
    turnWasteInlineRestarts: (count) => `会话重开 ${count} 次`,
    turnWasteInlineCacheRewrite: (count, tokens) =>
      `缓存重写${count > 1 || !tokens ? ` ${count} 次` : ''}${tokens ? `约 ${tokens}` : ''}`,
    autoUrgeMessageLabel: '鞭策消息',
    autoUrgeMessagePlaceholder: '每次 Agent 回答后自动发送的消息',
    autoUrgeSuccessKeywordLabel: '成功触发词',
    autoUrgeSuccessKeywordPlaceholder: 'Agent 回复包含此词时停止鞭策',
    autoUrgeReenableHint: '当前已全局关闭；在这里勾选会重新打开，并只为当前会话启用。',
    autoUrgeToggleTooltip: '自动鞭策',
    autoUrgeGlobalControlLabel: '全员鞭策按钮',
    autoUrgeGlobalControlHint: '勾选后，顶部栏右侧会出现全员鞭策开关和鞭策类型选择，作用于所有没有单独开启鞭策的 agent 窗口。',
    autoUrgeGlobalToggleLabel: '全员鞭策',
    autoUrgeGlobalTypeAriaLabel: '全员鞭策类型',
    autoUrgeJudgeModeLabel: '判定方式',
    autoUrgeJudgeModeKeyword: '关键词匹配',
    autoUrgeJudgeModeLocalModel: '由本地大模型判断',
    autoUrgeJudgeModelLabel: '判定模型',
    autoUrgeJudgeModelEmpty: '暂无可用本地模型，请先在下方"本地大模型"区安装',
    repeatLoopFeatureLabel: '循环重复功能',
    repeatLoopFeatureHint: '在输入框设置里开启循环后，每轮都会用新会话重跑首条提示。所有结果汇总在原标签内。',
    repeatLoopLabel: '循环重复',
    repeatLoopHint: '每轮用新会话重跑首条提示，结果汇总在这个标签里。',
    repeatLoopCountLabel: '重复次数',
    repeatLoopCountHint: '还要再跑几轮；留空就是一直循环下去，直到你手动取消勾选。',
    repeatLoopCountUnlimited: '不限',
    repeatLoopStatusLabel: '循环重复已开启',
    repeatLoopStatusHint: '下一轮会用新会话重跑首条提示，结果汇总在这里。',
    repeatLoopReport: '循环汇总',
    repeatLoopRange: (first, last) => `第 ${first}–${last} 轮`,
    repeatLoopRun: (run, total) => total ? `第 ${run} / ${total} 轮` : `第 ${run} 轮`,
    repeatLoopCompleted: count => `已完成 ${count} 轮`,
    repeatLoopLast: '最后一轮',
    repeatLoopError: '本轮出错',
    repeatLoopStopped: '本轮已停止',
    repeatLoopEmpty: '本轮没有文字答复',
    repeatLoopRecent: count => `仅显示最近 ${count} 轮，更早的对话可在会话历史查看。`,
    repeatLoopUnavailable: '暂时无法读取完整答复，请在会话历史查看。',
    repeatLoopChooseRun: '选择轮次',
    repeatLoopContinue: '接着这轮聊',
    repeatLoopOpening: '正在打开…',
    repeatLoopOpenFailed: '没能读取这轮对话，请重试或查看会话历史。',
    wakeTimerFeatureLabel: '计划唤醒',
    wakeTimerFeatureHint: '开启后，每个 Agent 会话的输入设置中会出现计划唤醒模块，可先写好消息，等其他 Agent、左侧 Tab 完成或到时后整批激活。',
    wakeTimerLabel: '计划唤醒',
    wakeTimerHint: '先把消息写好放着不发，等下面的条件满足了再自动发出去。适合排队等前一批 Agent 干完再接着干。',
    wakeTimerModeLabel: '唤醒条件',
    wakeTimerModeHint: '决定什么时候把攒下的消息发出去：等本工作区其他 Agent 都空闲、等左边那个 Tab 跑完、或者干脆等一段固定时间。',
    wakeTimerModeWorkspace: '其他 Agent 完成',
    wakeTimerModeLeftTab: '左侧 Tab 完成',
    wakeTimerModeDuration: '指定时长',
    wakeTimerSendAfterMinutes: (minutes) => `${minutes} 分钟后发送`,
    wakeTimerTurnOff: '关闭计划唤醒',
    wakeTimerModeSessions: '指定会话完成',
    wakeTimerSessionsHint: '只等勾选的这几个会话结束，其他会话（包括你自己正在聊的窗口）在跑也不影响。',
    wakeTimerSessionsEmpty: '本工作区没有别的会话可以等',
    wakeTimerSessionsTimeoutLabel: '最长等待',
    wakeTimerSessionsTimeoutHint: '勾选的会话被停止、报错或一直没开跑时不会发完成信号，到这个时长就强制唤醒。',
    wakeTimerWaitingSessions: (count, titles) =>
      titles.length > 0 ? `等待 ${count} 个会话完成：${titles.join('、')}` : `等待 ${count} 个会话完成`,
    wakeTimerWaitingAgents: (count, titles) =>
      titles.length > 0 ? `等待 ${count} 个其他 Agent 完成：${titles.join('、')}` : `等待 ${count} 个其他 Agent 完成`,
    wakeTimerDurationLabel: '等待时长',
    wakeTimerDurationHint: '从挂起那一刻算起要等多少分钟，最长 7 天（10080 分钟）。',
    wakeTimerMinutes: '分钟',
    wakeTimerWorkspaceAgentCount: (count) => `本工作区有 ${count} 个其他 Agent`,
    wakeTimerLeftUnavailable: '左侧没有可等待的 Agent Tab',
    wakeTimerBatchRearms: '改条件会立刻给当前这批消息改期。',
    wakeTimerPendingStatus: '待唤醒',
    wakeTimerWakeNow: '立即唤醒',
    wakeTimerCancel: '取消',
    ollamaSectionTitle: '本地大模型（Ollama）',
    ollamaSectionHint: '用于鞭策判定等本地 AI 能力。安装与模型都在本机运行，不产生 API 费用。',
    ollamaStatusNotInstalled: '未安装',
    ollamaStatusNotRunning: '已安装，服务未运行',
    ollamaStatusRunning: '运行中',
    ollamaModelsLabel: '已安装模型',
    ollamaInstallButton: '一键安装 Ollama',
    ollamaStartButton: '启动服务',
    ollamaPullRecommendedButton: '安装推荐模型',
    ollamaRecommendHint: '按本机内存推荐',
    ollamaRefreshButton: '刷新',
    ollamaTaskRunningLabel: '任务进行中…',
    ollamaTaskErrorLabel: '任务失败',
    ollamaTaskSuccessLabel: '任务完成',
    weatherCityLabel: '天气城市',
    weatherCityPlaceholder: '留空自动定位，如：上海、Tokyo',
    language: '语言',
    languageChinese: '中文',
    languageEnglish: 'English',
    theme: '主题',
    light: '浅色',
    dark: '深色',
    systemTheme: '系统',
    customTheme: '自定义',
    customThemeBase: '底色',
    accentColor: '主题色',
    accentColorHint: '用于按钮、选中和高亮，会根据底色自动适配。',
    defaultAccentColor: '默认',
    resetAccentColor: '恢复默认',
    uiScale: '界面缩放',
    fontFamily: '字体',
    fontScale: '字体缩放',
    lineHeight: '行高',
    neteaseMusic: '网易云音乐',
    showAlbumCover: '显示专辑封面',
    neteaseLogout: '注销网易云',
    defaultRequestModels: '默认请求模型',
    codexPersonalityLabel: 'Codex Agent 人格',
    codexPersonalityNote: '默认跟随 Codex CLI；只在需要固定表达风格时覆盖。',
    codexPersonalityDefault: '跟随 Codex',
    codexPersonalityNone: '无预设',
    codexPersonalityFriendly: '友好',
    codexPersonalityPragmatic: '务实',
    codexFastModeLabel: 'Codex Fast 加速',
    replyLabel: '自动补全',
    replyHint: '回答结束后，输入框会显示建议回复。按 Tab 填入，编辑后按回车发送。',
    sessionFastLabel: '快速模式',
    sessionFastHint: '只影响当前会话。快速模式可能增加用量和费用。',
    sessionFastConfirm: '为当前会话开启快速模式？用量和费用可能大幅增加。',
    sessionFollowProject: enabled => enabled ? '跟随项目（开）' : '跟随项目（关）',
    sessionFastGlobal: enabled => `跟随全局（${enabled ? '开' : '关'}）`,
    sessionFastOn: '开启',
    sessionFastOff: '关闭',
    codexFastModeNote: '使用费用较高的 priority 服务档提高响应速度；默认关闭，开启前需要确认。',
    codexFastModeDialogTitle: '开启 Codex Fast 加速？',
    codexFastModeDialogBody: 'Fast 会使用 priority 服务档提高响应速度，但可能显著增加用量和费用。',
    codexFastModeDialogWarning:
      '开启后，普通聊天、恢复与重试、Brainstorm 和 Git Agent 的 Codex 请求都会使用高价服务档，直到你再次关闭。',
    codexFastModeDialogCancel: '保持关闭',
    codexFastModeDialogConfirm: '了解费用并开启',
    modelUpgradeDialogTitle: '有更强的新模型',
    modelUpgradeDialogBody: '你设置的默认模型，已被内置的新型号全面超越：',
    modelUpgradeDialogNote: '只提示这一次；之后可在 设置 → 模型 里随时改。已开的会话不受影响。',
    modelUpgradeDialogKeep: '保持不变',
    modelUpgradeItemSeparator: '：',
    modelUpgradeDialogConfirm: '设为新模型',
    modelDiscoveryDialogTitle: '发现新模型',
    modelDiscoveryDialogBody: '你正在用的接口已经能用这些新型号：',
    modelDiscoveryDialogNote: '每个型号只问一次；加入后可在 设置 → 模型下拉菜单 里删掉。',
    modelDiscoveryDialogAddOne: '加入下拉',
    modelDiscoveryDialogAddAll: '全部加入',
    modelDiscoveryDialogIgnore: '忽略',
    computerUseLabel: '允许 Agent 使用浏览器（Computer Use）',
    computerUseNote:
      '打开后 Claude 与 Codex 会话都会拿到浏览器控制工具，可以替你打开网页、点击、填表、读取页面。Claude 装了 Claude in Chrome 扩展时优先走扩展；否则两者都使用 Playwright MCP，需要先执行 npm i -g @playwright/mcp（或本机能用 npx）。浏览器会以你的身份操作已登录网站，默认关闭。切换后下一条消息生效。',
    desktopControlLabel: '允许 Agent 操控电脑桌面（Windows）',
    desktopControlNote:
      '打开后 Claude 与 Codex 会话都能截屏、读窗口、点击、打字、按快捷键、启动应用，操作的是整个 Windows 桌面上的任意软件。用的是 Windows-MCP，需要先执行 uv tool install windows-mcp（或本机能用 uvx）。它动的是你真实的鼠标键盘，挪动鼠标就能抢回控制；它自带的 PowerShell、文件、进程、注册表工具已关闭，但能点击和打字就意味着能打开终端，请只在信任当前任务时开启；只读和计划模式的回合不会挂载它。默认关闭，切换后下一条消息生效。',
    confidentCloseLabel: '自信关闭：Agent 非常确定已解决时自动关闭会话',
    confidentCloseNote:
      '打开后，Agent 做完任务并且非常确定已经解决时，会自己把会话关掉，不用你再点开看一眼。只适用于结果能客观判定「解决了 / 没解决」的需求（明确的 bug 修复、确定性的小改动）；视觉、文案、设计、数值、方案这类要你验收好坏的不会自动关。光写「已解决」不算，它必须实际验证过、全部做完、没有要你决定的事。输入框里有草稿、有排队消息、别的会话在等它时也不会关。关掉时右下角弹一条通知（4 秒后自动消失，可一键恢复）；之后收进窗口顶部的数字徽标，点开能查看、恢复和清空，也能从会话历史里找回。默认关闭；切换后新开的会话生效，已经在聊的会话不一定跟上。',
    confidentCloseNoticeLabel: '已自动关闭',
    confidentCloseNoticeRestore: '恢复',
    confidentCloseNoticeDismiss: '知道了',
    confidentCloseLogTitle: '最近自动关闭',
    confidentCloseTrayButtonLabel: (count) => `已自动关闭 ${count} 个会话，点开查看`,
    confidentCloseLogEmpty: '还没有自动关闭过的会话。',
    confidentCloseLogClear: '清空记录',
    confidentCloseLogRestored: '已恢复',
    confidentCloseLogGone: '已不在会话历史',
    confidentCloseLogWorkspaceClosed: '工作区未打开',
    jevExplainMcp:
      'MCP 是什么：给 AI 外接工具的通用插口。插上一个 MCP，AI 在对话里就多了一样能自己决定用不用的工具。',
    jevExplainJev:
      'JEV 是什么：TypeSafe 出的「判断专用」小模型，不会写字，只回答「是不是 / 选哪个 / 打几分」，一次约 0.1~1 秒、按量计费很便宜。适合让 AI 先把几十上百个文件快速筛一遍，再只读真正相关的那几个。',
    jevLabel: '让 Agent 使用 JEV 快速判断',
    jevNote:
      '打开并填好 key 后，Claude 与 Codex 会话都会多一个 jev_ask 工具，AI 觉得有用时自己调用；只追加一句话的说明，不占多少上下文。关闭时什么都不注入。切换后下一条消息生效。',
    jevApiKeyLabel: 'JEV API key',
    jevApiKeyPlaceholder: 'OpenRouter（sk-or- 开头）或 TypeSafe 的 key',
    jevApiKeyMissing: '还没填 key：开关打开也不会生效。',
    jevApiUrlLabel: 'JEV 请求地址（可选）',
    jevApiUrlPlaceholder: '留空自动选择；也可填兼容 JEV 的完整接口地址',
    agentOutsideWorkspaceWriteLabel: '允许 Agent 修改项目文件夹外的文件',
    agentOutsideWorkspaceWriteNote:
      '这是 Chill Vibe 的权限请求上限。Codex 会在运行前自动读取并服从本机或组织管理策略，直接选择允许的最宽权限，不修改或绕过系统策略。关闭后只写当前项目：Codex 使用工作区沙箱；Claude 在支持的平台使用严格沙箱，原生 Windows 用 IDE 路径防护兜底（不是完整 OS 沙箱）。项目外 Skill、配置和附件仍可读取。',
    codexManagementPolicyTitle: 'Codex 管理策略',
    codexManagementPolicyDetecting: '正在自动检测…',
    codexManagementPolicyRefresh: '重新检测',
    codexManagementPolicyAllowed: (modes: string) => `允许的沙箱：${modes}`,
    codexManagementPolicyUnavailable: (message: string) => `暂时无法读取：${message}`,
    codexDestructiveCommandProtectionLabel: '阻止 Agent 高风险删除命令',
    codexDestructiveCommandProtectionNote:
      '默认同时保护 Codex 和 Claude CLI。执行前拦截主目录、工作区外路径、工作区根目录、Git 元数据、未解析变量和大范围不可恢复删除；递归清理需使用工作区内绝对路径。不改变 Full Access、审批或 Claude 权限模式。这不是完整 OS 沙箱，关闭后两个 CLI 都会恢复原有无额外 IDE 拦截的行为。',
    attackPatternProtectionLabel: '检测到疑似攻击形状时立即中断会话',
    attackPatternProtectionNote:
      '默认关闭。开启后在每次工具调用执行前检查已知攻击形状：远程内容直接管道进解释器、base64 编码执行、计划任务/服务/自启动等持久化写入、切换 npm/pip 包源、矿池与匿名网络、即时通讯机器人回传。命中时命令不执行，且整个会话立即停止并说明情况，是否继续由你决定。这是按固定规则匹配的机械检查，只覆盖最省事的一档攻击写法；攻击者换个写法即可绕过，不构成完整防护。',
    memoryBudgetLabel: 'AI 资源预算：内存或 CPU 紧张时暂缓 Agent 的重任务',
    memoryBudgetNote:
      '默认关闭。打开后，Agent 要跑 node、pnpm、python、测试、打包、eslint 这类吃内存的命令前，先看整机：空闲内存或剩余可提交内存低于下限，或整机 CPU 占用达到上限（填 0 不查 CPU），这条命令就不执行，Agent 会收到当前数字和占用最大的几个进程，按提示等一会儿、降低并发，或先停掉它自己开的进程。git、看文件、查看和结束进程不受影响；检查本身出错时照常放行。Claude、Codex、Gemini 都生效。',
    memoryBudgetMinFreeLabel: '最低空闲内存（GB）',
    memoryBudgetMinCommitLabel: '最低剩余可提交内存（GB）',
    memoryBudgetMaxCpuLabel: '整机 CPU 占用上限（%）',
    claudeMaxConcurrentSubagentsLabel: 'Claude 子 agent 同时运行上限',
    claudeMaxConcurrentSubagentsNote:
      '默认 50。一个 Claude 会话最多同时跑多少个子 agent，超出的会被拒绝派发；Claude Code 自带的默认是 20。开得越多越容易被中转站限流、也越吃内存。改动对新启动的 Claude 进程生效。不影响 Workflow 内部的并发。',
    codexIsolatedHomeLabel: '使用隔离的 Codex Agent 主目录',
    codexIsolatedHomeNote:
      '默认开启。在 Windows 隔离 USERPROFILE 和 PowerShell 的 $HOME；其他平台隔离 HOME，降低主目录变量展开错误的风险。Codex 登录、配置及 Windows Git 全局配置仍沿用原位置。它不能隔离绝对路径或任意外部程序，需与上方命令防护配合。',
    remoteMonitorButtonLabel: '手机监工',
    remoteMonitorDialogTitle: '手机远程监工',
    remoteMonitorDialogBody:
      '用手机扫码打开监工页面：实时查看流式输出与文件改动、发送需求、停止会话、调整模型，任务跑完手机会震动提醒。',
    remoteMonitorStarting: '正在启动监工服务…',
    remoteMonitorStartFailed: (message: string) => `监工服务启动失败：${message}`,
    remoteMonitorCopyLink: '复制链接',
    remoteMonitorLinkCopied: '已复制',
    remoteMonitorStop: '停止监工',
    remoteMonitorCloseDialog: '关闭',
    remoteMonitorLanFallbackWarning: '没有找到局域网地址，这个链接只有本机能打开，手机可能连不上。',
    remoteMonitorClientCount: (count: number) => `${count} 台设备在看`,
    remoteMonitorSecurityNote: '链接内含访问令牌，拿到链接即可远程发送需求、停止会话、调整模型；请只在可信的局域网内分享。',
    remoteDispatchTitle: '局域网派发',
    remoteDispatchBody:
      '给同一局域网的人一条项目链接：对方在浏览器里就能往这个项目开会话、发需求。他开的会话会直接出现在你这里，你能实时看到，也能随时接手。',
    remoteDispatchProjectLabel: '要派发的项目',
    remoteDispatchCreate: '生成链接',
    remoteDispatchCreateFailed: (message: string) => `链接生成失败：${message}`,
    remoteDispatchEmpty: '还没有派发链接。',
    remoteDispatchLinkMeta: (sessionCount: number, viewerCount: number) =>
      `对方开了 ${sessionCount} 个会话 · ${viewerCount} 个页面在线`,
    remoteDispatchLinkUsage: (tokens: string, minutesAgo: number | null) =>
      minutesAgo === null
        ? '累计用量 0 token · 还没用过'
        : `累计用量 ${tokens} token · ${
            minutesAgo < 1
              ? '刚刚'
              : minutesAgo < 60
                ? `${minutesAgo} 分钟前`
                : minutesAgo < 1440
                  ? `${Math.floor(minutesAgo / 60)} 小时前`
                  : `${Math.floor(minutesAgo / 1440)} 天前`
          }活跃`,
    remoteDispatchAllowProject: '允许对方查看和操作我在这个项目里的会话',
    remoteDispatchRevoke: '作废链接',
    remoteDispatchSecurityNote:
      '默认对方只看得到他自己开的会话。注意：对方开的会话是在你的电脑上、以你的身份运行的，能执行命令和读写文件，只把链接给信得过的人。作废后链接立刻失效；不作废就一直有效，重启 Chill Vibe 也不影响。',
    gitAgentModel: 'Git 卡片 AI 模型',
    gitAgentModelNote:
      '格式：模型名称 推理强度（如 gpt-6-luna medium、claude-sonnet-5-6 high）。按模型名自动选择 Codex / Claude / Gemini CLI，认不出的自定义名走 Codex；只写 claude 或 gemini 则用该 CLI 的默认模型。',
    gitAgentModelProviderHint: '按模型名自动识别的 CLI',
    systemPromptLabel: '系统提示词',
    systemPromptNote: '每次 AI 运行前都会附加这条系统提示词。恢复默认可回到内置提示词。',
    crossProviderSkillReuseLabel: '跨 CLI Skill 互相复用',
    crossProviderSkillReuseNote:
      '启用后，斜杠菜单和实际 AI 运行都可以复用当前工作区或用户目录里的 .codex/skills、.claude/skills 和 .gemini/skills，不用复制多份。',
    accessibilitySupportLabel: '无障碍 / 辅助输入支持',
    accessibilitySupportNote:
      '开启后微信语音输入、读屏软件、语音听写等辅助工具才能直接把文字写进输入框，否则它们看不见界面元素。会让浏览器内核额外维护一份界面结构树，长会话下略微增加内存与渲染开销，改完需要重启应用生效。',
    closeBehaviorLabel: '点击关闭按钮时',
    closeBehaviorNote:
      '仅桌面版生效。选“最小化”或“缩到托盘”时，Chill Vibe 不会退出，后台 Agent 也不会中断；缩到托盘还会让出任务栏格位，只在右下角通知区留一个图标，单击即可叫回窗口。',
    closeBehaviorQuit: '退出应用',
    closeBehaviorMinimize: '最小化到任务栏',
    closeBehaviorTray: '缩到系统托盘',
    restoreDefaultSystemPrompt: '恢复内置提示词',
    applyToExistingChats: '应用到现有会话',
    resetInterfaceDefaults: '重置界面默认值',
    clickToSetPath: '点击设置路径',
    pathPlaceholder: '例如 D:\\项目\\示例目录',
    selectFolder: '选择文件夹',
    pathPickerUnavailable:
      '当前窗口没有系统目录选择能力。请直接粘贴绝对路径，或用 `pnpm electron:dev` 启动桌面版。',
    pathPickerOpenFailed: (message) => `打开目录选择器失败：${message}`,
    copyColumn: '复制列',
    addChat: '新增会话',
    deleteColumn: '关闭工作区',
    closeWorkspaceDialogTitle: '关闭这个工作区？',
    closeWorkspaceDialogBody: '这只会从看板移除这一列，不会删除磁盘上的项目文件。',
    closeWorkspaceDialogHistory: '有内容的会话会先保存到这个工作区的历史会话里，之后可从“历史会话”恢复。',
    closeWorkspaceDialogStreams: '正在运行的任务会先停止，未发送的排队消息会取消。',
    closeWorkspaceCancel: '取消',
    closeWorkspaceConfirm: '关闭工作区',
    closeWorkspacePending: '正在关闭...',
    remoteDispatchedTabHint: '对方通过派发链接开的会话',
    collapseRemoteTabs: (count: number) => `收起对方开的 ${count} 个会话（照常运行）`,
    expandRemoteTabs: (count: number) => `展开对方开的 ${count} 个会话`,
    closeRemoteSessionDialogTitle: (count: number) =>
      count > 1 ? `关闭对方开的 ${count} 个会话？` : '关闭对方开的会话？',
    closeRemoteSessionDialogBody: (count: number) =>
      `${count > 1 ? `这 ${count} 个会话` : '这个会话'}是对方通过派发链接开的。关掉后对方没法接着用，页面会提示「已被主机关闭」。`,
    closeRemoteSessionConfirm: '关闭会话',
    empty: '空列',
    emptyColumnTitle: '这一列已经没有卡片了',
    emptyColumnDescription: '点击右上角加号可以新建会话，也可以把别的卡片拖进来。',
    addWorkspace: '新增工作区',
    dockColumnZoneLabel: '拖到这里收起',
    dockColumnToTopbar: '收到上方',
    restoreDockedColumn: (name) => `恢复工作区 ${name}`,
    dockedColumnRunning: '正在运行',
    dockedColumnNewResult: '有新结果',
    resizeColumn: '拖拽调整列宽',
    deleteCard: '删除卡片',
    planMode: '计划模式',
    planModeHint: 'Claude 专用：先只读地调研并给出方案，等你点头再动代码。适合大改动前先看清楚它想干什么。',
    adminAccessLabel: '超管权限',
    defaultAdminAccessLabel: '默认开启超管模式',
    defaultAdminAccessHint: '仅对之后新建的会话生效，允许查看和操作本工作区的其他会话。已有会话不变，单个会话和看板参数仍可单独关闭；Agent 自建会话不自动获得超管权限。',
    adminAccessHint: '开启后，这个会话可以查看并操作本工作区的其他会话（发消息、换泳道、挂唤醒）。',
    adminAccessBadgeTitle: '这个会话有超管权限',
    forkConversation: '从此处分叉',
    messageExcludedFromContext: '这条不会发给模型（报错 / 系统提示）',
    thinking: '思考',
    thinkingHint: '让模型先想再答。答得更稳，但更慢也更费额度；部分模型强制开启，关不掉。',
    thinkingDepthLabel: '思考深度',
    reasoningKnobTitle: (tier, level, levels) =>
      `设置 · 思考深度：${tier}${level === null ? '' : `（第 ${level}/${levels} 档）`} · 悬停滚轮调节`,
    thinkingDepthHint: '思考多久：低=快而省，高/最高=遇到难题更靠谱但明显更慢。简单活儿用低就够。',
    thinkingDepthInactiveHint: '思考已关，这一档暂时不生效；直接选一个深度就会自动开启思考。',
    ultracodeLabel: 'Ultracode',
    ultracodeHint: 'Claude 专用：在当前思考深度上，让 Claude 自动编排多 Agent 工作流来做实质任务。和思考深度互不影响，耗量明显更大。',
    persistentLabel: 'Persistent 长任务',
    persistentHint: 'GPT-6.3 Astra 专用：勾选后每轮都以长任务模式执行（24 小时预算），可能消耗更多额度；取消勾选恢复正常档位。',
    composerSettings: '对话设置',
    placeholderSetWorkspace: '先点上方栏目标题，选一个项目文件夹',
    placeholderInputTask: '输入任务，回车发送',
    placeholderCliUnavailable: '命令行不可用',
    removeAttachment: '移除图片',
    pastedImageAlt: (index) => `粘贴图片 ${index}`,
    pastedImagesReady: (count) => `已粘贴 ${count} 张图片，可随下一条消息一起发送。`,
    imageAttachmentsRequireCodex: '粘贴图片暂不支持当前 provider，请移除图片后重试。',
    stopRun: '停止运行',
    sendMessage: '发送消息',
    deferSendMessage: '延后发送',
    queuedSendSummary: (count, preview, attachmentCount) => {
      const suffix = attachmentCount > 0 ? `，含 ${attachmentCount} 张图片` : ''
      return `已延后 ${count} 条：${preview || '图片消息'}${suffix}`
    },
    wakeTimerQueuePreview: (preview, attachmentCount) => {
      const suffix = attachmentCount > 0 ? `，含 ${attachmentCount} 张图片` : ''
      return `${preview || '图片消息'}${suffix}`
    },
    queuedSendNow: '立即发送',
    queuedSendFirstNow: '立即发送第一条',
    queuedSendCancel: '取消',
    queuedSendCount: (count) => `已延后 ${count} 条`,
    queuedSendEdit: '编辑',
    queuedSendWithdraw: '撤回',
    queuedSendWithdrawAll: '全部撤回',
    queuedSendSave: '保存',
    queuedSendDiscard: '放弃修改',
    agentPendingStatus: (reason, checkInTime) => `后台未完成：${reason} · ${checkInTime} 自查`,
    agentPendingCheckInNow: '立即自查',
    agentPendingMarkDone: '标为已完成',
    slashCommands: '斜杠命令',
    loadingSlashCommands: '正在加载斜杠命令...',
    noMatchingSlashCommands: '没有匹配的斜杠命令。',
    resizeCard: '调整卡片高度',
    resizeCardTitle: '拖动调整卡片高度',
    appBadge: '应用',
    nativeBadge: '原生',
    skillBadge: 'Skill',
    // 这两项在下拉里与「GPT-5.6 Sol」等具体模型并列，光写 Codex/Claude 看不出它们的含义是
    // 「跟随设置里配置的默认模型」——而设置里那个自由文本框是填自定义模型名的唯一入口，
    // 用户找不到它就等于被锁死在硬编码的几个模型上（2026-08-14 用户同事的实际卡点）。
    // 英文侧本来就是 Codex default / Claude CLI default，中文这边此前漏了限定词。
    codexDefaultModelLabel: 'Codex 默认',
    claudeDefaultModelLabel: 'Claude 默认',
    geminiDefaultModelLabel: 'Gemini 默认',
    you: '你',
    assistant: '助手',
    system: '系统',
    log: '日志',
    logWithProvider: (provider) => `日志 · ${provider}`,
    unexpectedError: '发生了未知错误。',
    runStopped: '这次运行已停止。',
    attackPatternStopMessage:
      '检测到疑似攻击形状，本次运行已中断，被拦的命令没有执行。请核对上方命令卡里的说明：确认是你本人意图，就重新发送继续；如果不是你发起的，不要继续，先查这个会话是从哪里来的。',
    userInterrupted: '用户打断',
    localCliUnavailable: '本地 CLI 不可用。',
    statusProvider: '提供方',
    statusModel: '卡片类型',
    cardProfileSection: '这个会话的接口',
    cardProfileFollowGlobal: '跟随全局',
    statusWorkspace: '工作区',
    statusSession: '会话',
    statusCli: 'CLI',
    statusSlashMode: '斜杠命令模式',
    statusProviderDefaultModel: '提供方默认值',
    statusWorkspaceUnset: '未设置',
    statusSessionPending: '尚未开始',
    statusCliAvailable: '可用',
    statusCliUnavailable: '不可用',
    codexSlashMode:
      '仅支持本地子集（这个看板使用 `codex exec`，不是交互式 Codex TUI）。',
    claudeSlashMode: '支持应用内命令，以及 Claude CLI 在当前工作区暴露的原生命令。',
    currentModel: '当前模型',
    modelCommandUsage: '用法：/model <name>',
    unknownModel: (value) =>
      `未知模型“${value}”。使用 /model 查看这个卡片支持的模型别名。`,
    customModelApplied: (value) =>
      `已切换到自定义模型“${value}”。它不在内置列表里——能不能用取决于你的服务商是否提供这个模型名。`,
    switchedModel: (model) => `已切换到模型 ${model}。`,
    newChat: '新会话',
    doubleClickToRename: '双击重命名',
    genericWorkspaceChannel: '工作区通道',
    developmentChannel: '开发通道',
    reviewChannel: '评审通道',
    featureChat: '功能会话',
    planChat: '方案会话',
    draftChat: '草稿会话',
    appSlashCommandsTitle: '应用内斜杠命令：',
    appSlashHelp: '/help - 显示这份帮助',
    appSlashModel: '/model <name> - 切换当前卡片模型',
    appSlashNew: '/new - 在当前卡片中开始新会话',
    appSlashClear: '/clear - 清空消息并重置当前会话',
    appSlashStatus: '/status - 查看提供方、模型、工作区与会话信息',
    claudeSlashCommandsFooter:
      '当本地 CLI 在当前工作区暴露命令时，Claude 原生斜杠命令也可用。',
    codexSlashCommandsFooterOne:
      '除了这组子集之外，Codex 原生斜杠命令需要交互式 Codex TUI。',
    codexSlashCommandsFooterTwo: '这个看板当前通过 `codex exec` 与 Codex 通信。',
    claudeNativeCommandPrefix: 'Claude 原生斜杠命令',
    codexNativeCommandPrefix: 'Codex 原生斜杠命令',
    recentWorkspaces: '最近工作区',
    editPath: '编辑路径...',
    clearRecent: '清除最近打开...',
    removeSelected: '移除选中',
    noRecentWorkspaces: '没有最近的工作区',
    back: '返回',
    sessionHistory: '会话历史',
    historyRecentMessagesBelow: '以下是最近的消息',
    historyJumpToMessage: '跳到这条消息',
    scheduleRunStatus: { dispatched: '已派发', running: '运行中', failed: '失败', stopped: '已停止', completed: '已结束' },
    scheduleLastRun: time => `上次 ${time}`,
    scheduleOpenFailed: '暂时无法打开这次会话。',
    scheduleOpening: '打开中…',
    scheduleViewChat: '查看会话',
    scheduleUnavailable: '会话不可用',
    searchSessionHistory: '\u641c\u7d22\u4f1a\u8bdd\u5386\u53f2',
    searchSessionHistoryPlaceholder: '\u6309\u6807\u9898\u3001\u6a21\u578b\u3001\u8def\u5f84\u6216\u6d88\u606f\u5185\u5bb9\u641c\u7d22',
    noSessionHistory: '没有历史会话',
    noMatchingSessionHistory: '\u6ca1\u6709\u5339\u914d\u7684\u5386\u53f2\u4f1a\u8bdd',
    archiveSessionHistoryEntry: '归档此条会话',
    archiveSessionHistoryEntryConfirm: (title: string) =>
      `归档「${title}」？归档后，勾选「包含归档对话」即可查找并恢复。`,
    externalHistory: '外部历史',
    importSession: '导入',
    loadingExternalHistory: '正在扫描外部历史...',
    noExternalHistory: '未找到外部会话',
    noMatchingExternalHistory: '\u6ca1\u6709\u5339\u914d\u7684\u5916\u90e8\u4f1a\u8bdd',
    importingSession: '导入中...',
    whiteNoiseEmptyTitle: '还没有场景',
    whiteNoiseEmptyDescription: '描述你想要的氛围，AI 会为你生成一个白噪音场景。',
    whiteNoisePlaceholder: '描述你想要的氛围...',
    whiteNoiseGenerate: '生成',
    whiteNoiseRandom: '随机',
    whiteNoiseGenerating: '正在生成...',
    whiteNoiseDelete: '删除场景',
    whiteNoiseStop: '停止',
    whiteNoisePlaying: '正在播放',
    whiteNoiseMasterVolume: '主音量',
    whiteNoiseNoLayers: '该场景暂无音频图层，等待 AI 补充音源。',
    weatherCardLabel: '天气氛围',
    weatherFetchError: '无法获取天气',
    weatherLoading: '加载中...',
    weatherConditions: {
      'sunny': '晴',
      'clear-night': '晴夜',
      'partly-cloudy': '多云',
      'cloudy': '阴',
      'overcast': '阴天',
      'rainy': '雨',
      'drizzle': '小雨',
      'thunderstorm': '雷阵雨',
      'snowy': '雪',
      'foggy': '雾',
      'windy': '有风',
    },
    stickyNotePlaceholder: '写点什么…',
    stickyNoteTitle: '便签',
    stickyNoteRestorePrompt: '此工作区有之前的便签记录',
    stickyNoteRestoreAction: '恢复',
    stickyNoteHistoryAction: '历史版本',
    stickyNoteLocationAction: '打开本地位置',
    stickyNoteExistingTitle: '已有便签',
    stickyNoteOpenAction: '打开',
    stickyNoteNoHistory: '还没有历史版本',
    stickyNoteRestoreVersionAction: '恢复此版本',
    stickyNoteHistoryLoading: '正在读取历史…',
    stickyNoteLocalSaveError: '本地便签保存失败',
    stickyNoteSearchPlaceholder: '搜索便签',
    stickyNoteSearchResults: '搜索结果',
    stickyNoteNoSearchResults: '没有匹配的便签',
    stickyNoteImageInsertAction: '插入图片',
    stickyNoteImagesLabel: '便签图片',
    stickyNoteImageUploading: '正在插入图片…',
    stickyNoteImageUploadError: '图片插入失败',
    stickyNoteImageCopyAction: '复制图片',
    stickyNoteImageCopied: '已复制',
    stickyNoteImageCopyError: '图片复制失败',
    brainstormTitle: '头脑风暴',
    brainstormPlaceholder: '输入主题…',
    brainstormAnswerCountLabel: '答案数量',
    brainstormStart: '开始头脑风暴',
    brainstormDeleteAll: '全部删除',
    brainstormDeleteAnswer: '删除答案',
    brainstormIdeaLabel: '方案',
    brainstormRejectedCount: (count) => `已记录 ${count} 条失败案例，补位时会自动避开这些思路。`,
    brainstormGenerating: '正在生成方案…',
    brainstormWaiting: '等待补位…',
    brainstormIdleSlot: '等待开始',
    brainstormEmptyHint: (count) => `开始后会并行生成 ${count} 条方案。`,
    emptyStateToolsLabel: '快捷功能卡',
    emptyStateGitDescription: '查看仓库状态，分析改动并继续同步。',
    emptyStateFilesTitle: '文件',
    emptyStateFilesDescription: '快速浏览和跳转工作区内容。',
    emptyStateStickyDescription: '随手记下想法和待办。',
    emptyStateBrainstormDescription: '让多个 agent 并行给出不同脑暴方向，删掉弱答案后会自动补位。',
    emptyStateWeatherDescription: '让当前环境更有感觉。',
    emptyStateMusicDescription: '在工作时挂一条背景声轨。',
    emptyStateWhiteNoiseDescription: '生成一组专注白噪音，铺一层工作氛围。',
    emptyStateAutomationBoardTitle: '自动化看板',
    emptyStateAutomationBoardDescription: '把一批需求排成看板，执行中的自动开跑，跑完让监工接手。',
    emptyStateStatsTitle: '统计',
    emptyStateStatsDescription: '会话与消息的每日热力图，外加上下文用量概览。',

    statsCardTitle: '统计',
    statsRange90: '近 3 个月',
    statsRange180: '近半年',
    statsRange365: '近一年',
    statsSessionsLabel: '会话',
    statsMessagesLabel: '消息',
    statsStreakLabel: '连续活跃',
    statsActiveDaysLabel: '活跃天数',
    statsDaysUnit: '天',
    statsSessionsBreakdown: (live, archived) => `进行中 ${live} · 已归档 ${archived}`,
    statsRecentSessions: (window, sessions) => `最近 ${window} · ${sessions} 段会话`,
    statsRecent7: '7 天',
    statsRecent30: '30 天',
    statsProviderLabel: '服务商',
    statsHeatmapLess: '少',
    statsHeatmapMore: '多',
    statsHeatmapTooltip: (date, messages, sessions) =>
      `${date}：${sessions} 段会话 · ${messages} 条消息`,
    statsHeatMetricLabel: '日历口径',
    statsHeatMetricMessages: '消息',
    statsHeatMetricSessions: '会话',
    statsTokensTitle: '上下文用量',
    statsTokensScopeHint: (sessionsMissingUsage, archivedPerWorkspaceCap) =>
      sessionsMissingUsage > 0
        ? `含已归档会话（每个工作区最近 ${archivedPerWorkspaceCap} 段）· 其中 ${sessionsMissingUsage} 段无用量记录`
        : `含已归档会话（每个工作区最近 ${archivedPerWorkspaceCap} 段）`,
    statsTokensEmpty: '还没有回合上报过用量',
    statsTokensInput: '输入',
    statsTokensOutput: '输出',
    statsTokensCacheRead: '缓存命中',
    statsTokensCacheWrite: '缓存写入',
    statsTokensTurns: '回合',
    statsTokensPeak: '单轮峰值',
    statsTokensCost: '费用',
    statsWeekdayLabels: ['日', '一', '二', '三', '四', '五', '六'],
    statsMonthLabels: [
      '1月', '2月', '3月', '4月', '5月', '6月',
      '7月', '8月', '9月', '10月', '11月', '12月',
    ],

    statsViewLabel: '统计范围',
    statsViewBoard: '本应用',
    statsViewClaude: '全部用量',
    usagePresetToday: '今天',
    usagePresetYesterday: '昨天',
    usagePresetLast7: '近 7 天',
    usagePresetLast30: '近 30 天',
    usagePresetThisMonth: '本月',
    usagePresetLastMonth: '上月',
    usagePresetAll: '全部',
    usageRefresh: '刷新',
    usageScanning: (done, total) => `正在读取会话记录 ${done}/${total}（首次较慢，之后只读新增）`,
    usageUpdatedAt: (time) => `数据更新于 ${time}`,
    usageNeverScanned: '还没扫描过',
    usageLoadFailed: '读取用量失败',
    usageKpiTotalCost: '总费用',
    usageKpiDailyAverage: '日均费用',
    usageKpiActiveDays: (days) => `${days} 个有使用的日子`,
    usageKpiTokens: '总 Token',
    usageKpiOutputTokens: (tokens) => `其中输出 ${tokens}`,
    usageKpiSessions: '会话数',
    usageKpiProjects: (count) => `${count} 个项目`,
    usageKpiTop: '最大头',
    usageKpiTopShare: (percent) => `占 ${percent}`,
    usageKpiTopShareTokens: (percent) => `占 ${percent} Token`,
    usageMetricCost: '费用',
    usageMetricTokens: 'Token',
    usageMetricPrompts: '提示词次数',
    usageMetricPromptChars: '提示词字符数',
    usageChartTitle: {
      cost: '每日费用',
      tokens: '每日 Token',
      prompts: '每日提示词次数',
      promptChars: '每日提示词字符数',
    },
    usageOtherProjects: '其他',
    usageTooltipRest: (count) => `其余 ${count} 个`,
    usageTooltipEmpty: '没有使用',
    usageTableTitle: '各项目消耗',
    usageSearchPlaceholder: '搜索项目 / 路径',
    usageColProject: '项目',
    usageColCost: '费用',
    usageColShare: '占比',
    usageColTokens: 'Token',
    usageColModels: '模型构成',
    usageColSessions: '会话',
    usageColPrompts: '提示词',
    usageColChars: '字符数',
    usageColLastUsed: '最近使用',
    usageTableEmpty: '这个时段没有使用记录',
    usagePriceNote: (copiedOn) =>
      `Claude 的费用按 API 公开价估算（${copiedOn} 抄录，含缓存读写）；Codex / Gemini 暂无价格表，只统计 Token，不折算费用。提示词只统计 Claude，且只算你亲手打的部分。`,
    usageProviderFilterLabel: '统计来源',
    usageProviderAll: '全部',
    usageColProviders: '来源',
    usageColShareTokens: '占比（Token）',
    usageKpiCostClaudeOnly: '只有 Claude 有价格估算',
    usageProjectLabels: {
      '(temp)': '临时目录',
      '(git-root)': 'Git 根目录',
      '(claude-config)': 'Claude 配置',
      '(home)': '用户目录',
      '(unknown)': '未知目录',
    },
    usageFamilyLabels: { fable: 'Fable', opus: 'Opus', sonnet: 'Sonnet', haiku: 'Haiku' },

    automationBoardTitle: '自动化看板',
    automationBoardLaneStandby: '待命',
    automationBoardLaneRunning: '执行中',
    automationBoardLaneDone: '已完成',
    automationBoardLaneStandbyHint: '拖进来会立即中断，保留会话与上下文。',
    automationBoardLaneRunningHint: '拖进来会立即开始执行。',
    automationBoardLaneDoneHint: '拖进来会中断并停止所有自动化。',
    automationBoardNewRequirementPlaceholder: '写一个需求，回车加入待命…',
    automationBoardItemNudgePlaceholder: '给这条需求补一句，回车发送…',
    automationBoardItemMoreAction: '更多操作',
    automationBoardItemLessAction: '收起操作',
    automationBoardAddRequirement: '加入待命',
    automationBoardComposeSettingsLabel: '参数',
    automationBoardComposeSettingsHint:
      '这一组会在需求加入待命的那一刻写进新卡片，并被这张看板记住 —— 连着加十条不用重选十次。',
    automationBoardEmptyLane: '把需求或 tab 拖到这里',
    automationBoardResizeLane: '拖拽调整泳道宽度，双击恢复均分',
    automationBoardItemCount: (count) => `${count} 项`,
    automationBoardRunningCount: (count) => `${count} 在跑`,
    automationBoardLocateRunningHint: '点一下逐个定位正在运行的需求',
    automationBoardPopOutAction: '拖出为独立 tab',
    automationBoardAbsorbTabAction: '收进自动化看板',
    automationBoardStopAction: '中断',
    automationBoardStartAction: '开始执行',
    automationBoardDeleteAction: '删除需求',
    automationBoardClearLaneAction: '清空已完成',
    automationBoardClearLaneConfirm: (count) =>
      `清空「已完成」里的 ${count} 项？它们的会话会归档进历史，之后能从历史里找回。`,
    automationBoardRunAllStandbyAction: '全部执行',
    automationBoardSaveTemplateAction: '保存为模板',
    automationBoardMoveToStandby: '移到待命',
    automationBoardMoveToRunning: '移到执行中',
    automationBoardMoveToDone: '移到已完成',
    automationBoardTemplatesLabel: '模板',
    automationBoardTemplatesEmpty: '还没有模板。在需求卡上选「保存为模板」。',
    automationBoardTemplateRenameAction: '重命名',
    automationBoardTemplateDeleteAction: '删除模板',
    automationBoardTemplateNamePrompt: '模板名称',
    automationBoardTemplateSaved: '已保存为模板',
    automationBoardSupervisorTemplateName: '看板监工',
    automationBoardTemplateConfigureAction: '配置模板',
    automationBoardTemplateCloseAction: '收起配置',
    automationBoardTemplateNameLabel: '名称',
    automationBoardTemplateRequirementLabel: '需求',
    automationBoardTemplateModelLabel: '模型',
    automationBoardTemplateExecutionLabel: '执行方式',
    automationBoardTemplateAdminAccessLabel: '超管权限',
    automationBoardTemplateAdminAccessHint: '由这个模板起的会话可以查看并操作本工作区的其他会话。',
    automationBoardTemplateRunNowAction: '立即执行一次',
    automationBoardTemplateResetRequirementAction: '恢复默认需求',
    automationBoardTriggerLabel: '触发器',
    automationBoardTriggerHint: '到点了自动把这个模板放进泳道，等于替你拖一次。',
    automationBoardTriggerEnableLabel: '启用触发器',
    automationBoardTriggerKindLastItemSettled: '最后一个执行中的需求结束时',
    automationBoardTriggerLaneLabel: '放进哪条道',
    automationBoardTriggerIntervalLabel: '最小触发间隔（分钟）',
    automationBoardTriggerBadgeTitle: '触发器已启用',
    automationBoardWakeAboveLabel: '上方需求完成',
    automationBoardWakeModeHint:
      '决定什么时候把这一项发车：等本工作区其他 Agent 都空闲、等同一条泳道里它上面那条需求跑完、或者干脆等一段固定时间。',
    automationBoardWakeAboveTargetHint: (title) => `等「${title}」结束后发车`,
    automationBoardWakeAboveUnavailable: '上方没有可等待的需求',
    automationBoardCrossWorkspaceRejected: '看板只能接收同一个工作区的需求。',
    automationBoardMessagesTruncated: (hidden) => `上方还有 ${hidden} 条，拖出为 tab 可查看全部`,

    settingsGroupUpdate: '应用更新',
    imageGenerated: '已生成图片',
    updateDesktopOnly: '请在桌面端检查和安装更新。',
    updateReminderToggle: '有新版本时提醒我',
    updateSchedule: '下次空闲时自动更新',
    updateCancel: '取消预约',
    updateIdleHint: '任务结束且 1 分钟无操作后，自动更新并重启。',
    updateNoNotes: '此版本暂无更新说明。',
    updateView: '查看更新',
    updateDismiss: '不再提醒此版本',
    updateChecking: '正在检查更新...',
    updateAvailable: (version) => `发现新版本 ${version}`,
    updateDownloading: (percent) => `正在下载更新... ${percent}%`,
    updateReady: (version) => `新版本 ${version} 已下载完成。`,
    updateInstalling: '正在替换应用文件并重启，请不要重复点击。',
    updateInstallNow: '更新并重启',
    updateCheckNow: '检查更新',
    updateNoUpdate: '当前已是最新版本。',
    updateError: '检查更新时出错。',
    updateCurrentVersion: (version) => `当前版本：${version}`,
    clearUserDataButton: '清理用户数据',
    clearUserDataDialogTitle: '清理用户数据？',
    clearUserDataDialogBody: '这会删除当前设备上的本地数据，并在清理后自动重启应用。',
    clearUserDataDialogChats: '聊天记录、看板布局和会话元数据',
    clearUserDataDialogSettings: 'Provider 配置、API Key、音乐登录状态和偏好设置',
    clearUserDataDialogCaches: '附件缓存、白噪音音频缓存和其他本地缓存文件',
    clearUserDataDialogWarning: '此操作不可撤销。',
    clearUserDataCancel: '取消',
    clearUserDataConfirm: '清理并重启',
    clearUserDataPending: '正在清理并重启...',
    streamRecoveryReconnecting: (attempt, max) =>
      `正在重连… ${attempt}/${max === 'unlimited' ? '无限' : max}`,
    streamRecoveryResumed: '已恢复',
    streamRecoveryNativeReconnecting: '正在重连…',
    streamRecoveryFailed: '重连失败',
    streamRecoveryAutoRetryScheduled: (time, attempt) => `重连失败 · ${time} 自动重试（第 ${attempt} 次）`,
    streamRecoveryManualResume: '手动续传',
    codexSilenceTimeout: 'Codex 静默超时',
    codexSilenceMinutes: (minutes: number) => `${minutes} 分钟`,
    codexSilenceTimeoutNote:
      '从下一回合起，应用按此时限等待 Codex 的首次或后续进展。关闭代理和自动重试后仍生效。使用应用管理的自定义接口时，CLI 和已启用的代理至少多等 1 分钟，代理原有超时更长时取更长值。由 CLI 管理的接口沿用自身网络超时设置。',
    codexWaitSlow: 'Codex 响应较慢，仍在等待…',
    codexToolInput: '正在生成工具参数',
    codexToolInputProgress: (fragments, seconds) => `已接收 ${fragments} 个片段 · ${seconds} 秒`,
    codexWaitRetry: '仍在等待 Codex 响应…',
    codexWaitReconnect: '手动重连',
  },
  en: {
    paneTabRename: 'Rename Tab',
    paneTabPin: 'Pin Tab',
    paneTabUnpin: 'Unpin',
    loadingEyebrow: 'Chill Vibe',
    loadingTitle: 'Connecting to the local workspace service',
    loadingDescription: 'Restoring your board and checking whether the local CLIs are available.',
    serviceErrorTitle: 'Unable to reach the local workspace service',
    serviceErrorDescription: 'Start the dev server first, then try again.',
    retry: 'Retry',
    reset: 'Reset',
    openSettings: 'Open settings',
    closeSettings: 'Close settings',
    preferences: 'Preferences',
    settingsTitle: 'Settings',
    settingsPanelHeading: 'Interface and request settings',
    settingsGroupAppearance: 'Appearance',
    settingsGroupMusic: 'Music',
    settingsGroupEditor: 'Editor',
    editorFontSizeLabel: 'Font size',
    editorWordWrapLabel: 'Word wrap',
    editorMinimapLabel: 'Minimap',
    editorTabSizeLabel: 'Tab size',
    settingsGroupModels: 'Models',
    settingsGroupCodexSafety: 'Agent Safety',
    settingsGroupEnvironment: 'Environment',
    settingsGroupUtility: 'Utility',
    settingsGroupExperimental: 'Card Type',
    settingsGroupData: 'Local Data',

    experimentalMusicLabel: 'NetEase Music',
    experimentalWhiteNoiseLabel: 'White Noise',
    experimentalWeatherLabel: 'Weather',
    experimentalStatsLabel: 'Stats',
    agentDoneSoundLabel: 'Agent Done Sound',
    agentDoneSoundVolumeLabel: 'Volume',
    allAgentsDoneSoundLabel: 'All Agents Done Sound',
    workspaceDoneSoundLabel: 'Workspace Done Sound',
    autoUrgeLabel: 'Auto Urge',
    autoUrgeHint: 'After every reply this chat automatically sends a follow-up nudge, until the answer contains the success keyword. Lets an agent finish on its own instead of waiting on your Enter key.',
    autoUrgeTypesLabel: 'Urge Types',
    autoUrgeTypesHint: 'Which nudge script to use — each type carries its own message and success keyword, editable in Settings → Auto Urge.',
    autoUrgeTypeNameLabel: 'Type Name',
    autoUrgeTypeNamePlaceholder: 'e.g. Release Guard',
    autoUrgeAddType: 'Add Auto Urge Type',
    autoUrgeUseType: 'Use This Type',
    autoUrgeCurrentType: 'Current Type',
    autoUrgeRemoveType: 'Remove Type',
    autoUrgeRunningStatus: 'Urging...',
    contextUsageSummary: (used, size, percent) => `Context used: ${used} / ${size} (${percent}%)`,
    contextUsageSummaryUnknownWindow: (used) => `Context used: ${used}`,
    contextUsageAutoCompactHint: (summary, thresholdPercent) =>
      `${summary}. At ${thresholdPercent}%, the conversation is compacted before your next message goes out.`,
    contextUsageCacheHit: (percent) => `Last turn cache hit: ${percent}%`,
    contextUsageCacheDrop: (percent, previousPercent) =>
      `Last turn cache hit: ${percent}% (dropped from ${previousPercent}%)`,
    contextUsageAwaitingReading: 'Waiting for a new context reading',
    contextUsageComparison: (reason, before, after) => {
      const label = reason ? { 'before-send': 'Auto-compacted before sending', manual: 'Manually compacted', 'cli-auto': 'Automatically compacted by the CLI' }[reason] : after ? 'Last drop' : 'Compaction'
      return `${label}: ${before} → ${after ?? 'awaiting a new reading'}`
    },
    turnWasteTitle: 'Extra spend',
    turnWasteDisconnects: (count) =>
      `Auto-retried after 503/disconnect ${count} ${count === 1 ? 'time' : 'times'} (usually not billed)`,
    turnWasteTurnResends: (count) => `Whole turn resent ${count} ${count === 1 ? 'time' : 'times'}`,
    turnWasteSessionRestarts: (count) =>
      `Session cleared and reopened with a summary ${count} ${count === 1 ? 'time' : 'times'}`,
    turnWasteCacheRewrites: (count, tokens) =>
      `Cache fully rewritten ${count} ${count === 1 ? 'time' : 'times'}, ~${tokens} tokens`,
    turnWasteSpoken: (lines) => `Extra spend: ${lines.join('; ')}`,
    turnWasteInlineRetries: (count) => `${count} ${count === 1 ? 'retry' : 'retries'}`,
    turnWasteInlineResends: (count) => `${count} ${count === 1 ? 'resend' : 'resends'}`,
    turnWasteInlineRestarts: (count) => `${count} session ${count === 1 ? 'restart' : 'restarts'}`,
    turnWasteInlineCacheRewrite: (count, tokens) =>
      `${count > 1 ? `cache rewritten ${count} times` : 'cache rewrite'}${tokens ? ` ~${tokens}` : ''}`,
    autoUrgeMessageLabel: 'Urge Message',
    autoUrgeMessagePlaceholder: 'Message sent automatically after each agent response',
    autoUrgeSuccessKeywordLabel: 'Success Keyword',
    autoUrgeSuccessKeywordPlaceholder: 'Stop urging when agent reply contains this keyword',
    autoUrgeReenableHint:
      'Auto Urge is currently off globally. Checking it here turns it back on for this chat.',
    autoUrgeToggleTooltip: 'Auto Urge',
    autoUrgeGlobalControlLabel: 'Global Urge Button',
    autoUrgeGlobalControlHint:
      'When checked, a global urge toggle and urge type picker appear on the right side of the top bar, applying the urge to every agent window without its own urge setting.',
    autoUrgeGlobalToggleLabel: 'Urge All',
    autoUrgeGlobalTypeAriaLabel: 'Global urge type',
    autoUrgeJudgeModeLabel: 'Judge mode',
    autoUrgeJudgeModeKeyword: 'Keyword match',
    autoUrgeJudgeModeLocalModel: 'Judged by local LLM',
    autoUrgeJudgeModelLabel: 'Judge model',
    autoUrgeJudgeModelEmpty: 'No local models yet — install one in the Local LLM section below.',
    repeatLoopFeatureLabel: 'Repeat loop',
    repeatLoopFeatureHint: 'Enable Repeat loop in composer settings to rerun the first prompt in fresh sessions. Results stay together in the same tab.',
    repeatLoopLabel: 'Repeat loop',
    repeatLoopHint: 'Rerun the first prompt in a fresh session each time. Results stay in this tab.',
    repeatLoopCountLabel: 'Repeat count',
    repeatLoopCountHint: 'How many more runs to go. Leave it empty to keep looping until you uncheck the switch.',
    repeatLoopCountUnlimited: 'Unlimited',
    repeatLoopStatusLabel: 'Repeat loop is on',
    repeatLoopStatusHint: 'Each run starts fresh with the first prompt. Results appear here.',
    repeatLoopReport: 'Loop results',
    repeatLoopRange: (first, last) => `Runs ${first}–${last}`,
    repeatLoopRun: (run, total) => total ? `Run ${run} of ${total}` : `Run ${run}`,
    repeatLoopCompleted: count => `${count} run${count === 1 ? '' : 's'} completed`,
    repeatLoopLast: 'Last run',
    repeatLoopError: 'Run failed',
    repeatLoopStopped: 'Run stopped',
    repeatLoopEmpty: 'No text reply for this run',
    repeatLoopRecent: count => `Showing the last ${count} runs. See session history for earlier runs.`,
    repeatLoopUnavailable: 'Full reply unavailable. Check session history.',
    repeatLoopChooseRun: 'Choose a run',
    repeatLoopContinue: 'Continue this run',
    repeatLoopOpening: 'Opening…',
    repeatLoopOpenFailed: 'Could not load this run. Try again or check session history.',
    wakeTimerFeatureLabel: 'Wake Timer',
    wakeTimerFeatureHint: 'Adds a wake-timer module to each agent composer so messages can wait for peer agents, the tab on the left, or a duration, then activate as one batch.',
    wakeTimerLabel: 'Wake timer',
    wakeTimerHint: 'Write the message now but hold it back: it is sent automatically once the condition below is met. Handy for queueing work behind another batch of agents.',
    wakeTimerModeLabel: 'Wake condition',
    wakeTimerModeHint: 'What releases the held message: every other agent in this workspace going idle, the tab on the left finishing, or a fixed wait.',
    wakeTimerModeWorkspace: 'Other agents finish',
    wakeTimerModeLeftTab: 'Left tab finishes',
    wakeTimerModeDuration: 'After a duration',
    wakeTimerSendAfterMinutes: (minutes) => `Send after ${minutes} min`,
    wakeTimerTurnOff: 'Turn off',
    wakeTimerModeSessions: 'Chosen sessions finish',
    wakeTimerSessionsHint: 'Wait only for the sessions ticked below; anything else running (including your own chat windows) does not hold it back.',
    wakeTimerSessionsEmpty: 'No other session in this workspace to wait for',
    wakeTimerSessionsTimeoutLabel: 'Wait at most',
    wakeTimerSessionsTimeoutHint: 'A ticked session that is stopped, errors out or never starts sends no completion; wake anyway once this many minutes pass.',
    wakeTimerWaitingSessions: (count, titles) =>
      titles.length > 0
        ? `Waiting for ${count} session${count === 1 ? '' : 's'}: ${titles.join(', ')}`
        : `Waiting for ${count} session${count === 1 ? '' : 's'}`,
    wakeTimerWaitingAgents: (count, titles) =>
      titles.length > 0
        ? `Waiting for ${count} other agent${count === 1 ? '' : 's'}: ${titles.join(', ')}`
        : `Waiting for ${count} other agent${count === 1 ? '' : 's'}`,
    wakeTimerDurationLabel: 'Wait time',
    wakeTimerDurationHint: 'Minutes to wait from the moment the message is armed, up to 7 days (10080 minutes).',
    wakeTimerMinutes: 'minutes',
    wakeTimerWorkspaceAgentCount: (count) =>
      `${count} other agent${count === 1 ? '' : 's'} in this workspace`,
    wakeTimerLeftUnavailable: 'No agent tab is available directly on the left',
    wakeTimerBatchRearms: 'Changing the condition re-schedules the pending batch right away.',
    wakeTimerPendingStatus: 'Waiting to wake',
    wakeTimerWakeNow: 'Wake now',
    wakeTimerCancel: 'Cancel',
    ollamaSectionTitle: 'Local LLM (Ollama)',
    ollamaSectionHint:
      'Powers local AI features such as urge verdicts. Everything runs on this machine with no API cost.',
    ollamaStatusNotInstalled: 'Not installed',
    ollamaStatusNotRunning: 'Installed, service not running',
    ollamaStatusRunning: 'Running',
    ollamaModelsLabel: 'Installed models',
    ollamaInstallButton: 'Install Ollama',
    ollamaStartButton: 'Start service',
    ollamaPullRecommendedButton: 'Install recommended model',
    ollamaRecommendHint: 'recommended for this machine’s memory',
    ollamaRefreshButton: 'Refresh',
    ollamaTaskRunningLabel: 'Task running…',
    ollamaTaskErrorLabel: 'Task failed',
    ollamaTaskSuccessLabel: 'Task done',
    weatherCityLabel: 'Weather city',
    weatherCityPlaceholder: 'Auto-detect if empty, e.g. Shanghai, Tokyo',
    language: 'Language',
    languageChinese: 'Chinese',
    languageEnglish: 'English',
    theme: 'Theme',
    light: 'Light',
    dark: 'Dark',
    systemTheme: 'System',
    customTheme: 'Custom',
    customThemeBase: 'Base',
    accentColor: 'Accent color',
    accentColorHint: 'Used for buttons, selections, and highlights; adapts to the base appearance.',
    defaultAccentColor: 'Default',
    resetAccentColor: 'Reset',
    uiScale: 'UI scale',
    fontFamily: 'Font',
    fontScale: 'Font scale',
    lineHeight: 'Line height',
    neteaseMusic: 'NetEase Music',
    showAlbumCover: 'Show album cover',
    neteaseLogout: 'Sign out of NetEase',
    defaultRequestModels: 'Default request models',
    codexPersonalityLabel: 'Codex Agent personality',
    codexPersonalityNote: 'Follow Codex CLI by default; override only when you need a fixed communication style.',
    codexPersonalityDefault: 'Follow Codex',
    codexPersonalityNone: 'None',
    codexPersonalityFriendly: 'Friendly',
    codexPersonalityPragmatic: 'Pragmatic',
    codexFastModeLabel: 'Codex Fast mode',
    replyLabel: 'Reply suggestions',
    replyHint: 'Press Tab to fill in a suggested reply, then Enter to send.',
    sessionFastLabel: 'Fast mode',
    sessionFastHint: 'Only this chat. Fast mode may cost more.',
    sessionFastConfirm: 'Enable Fast mode for this chat? Usage and cost may increase significantly.',
    sessionFollowProject: enabled => enabled ? 'Project default (on)' : 'Project default (off)',
    sessionFastGlobal: enabled => `Global: ${enabled ? 'On' : 'Off'}`,
    sessionFastOn: 'On',
    sessionFastOff: 'Off',
    codexFastModeNote: 'Uses the higher-cost priority service tier for faster responses. Off by default and requires confirmation.',
    codexFastModeDialogTitle: 'Enable Codex Fast mode?',
    codexFastModeDialogBody: 'Fast uses the priority service tier for quicker responses, but may significantly increase usage and cost.',
    codexFastModeDialogWarning:
      'Once enabled, Codex requests from regular chats, recovery and retries, Brainstorm, and Git Agent will use the higher-cost tier until you turn it off.',
    codexFastModeDialogCancel: 'Keep off',
    codexFastModeDialogConfirm: 'I understand the cost — enable',
    modelUpgradeDialogTitle: 'A stronger model is available',
    modelUpgradeDialogBody: 'A built-in model now clearly outperforms your default:',
    modelUpgradeDialogNote: 'Shown only once; change it anytime in Settings → Models. Open sessions are unaffected.',
    modelUpgradeDialogKeep: 'Keep current',
    modelUpgradeItemSeparator: ': ',
    modelUpgradeDialogConfirm: 'Switch to new model',
    modelDiscoveryDialogTitle: 'New models found',
    modelDiscoveryDialogBody: 'Your endpoint now serves these new models:',
    modelDiscoveryDialogNote: 'Asked once per model; remove them anytime in Settings → Model menu.',
    modelDiscoveryDialogAddOne: 'Add to menu',
    modelDiscoveryDialogAddAll: 'Add all',
    modelDiscoveryDialogIgnore: 'Ignore',
    computerUseLabel: 'Allow Agent to use the browser (Computer Use)',
    computerUseNote:
      'When on, both Claude and Codex sessions get browser-control tools to open pages, click, fill forms, and read page state on your behalf. Claude prefers the Claude in Chrome extension when it is installed; otherwise both use the Playwright MCP, which needs npm i -g @playwright/mcp (or a working npx). The browser acts as you on sites you are signed in to, so this is off by default. Takes effect from the next message.',
    desktopControlLabel: 'Allow Agent to control the desktop (Windows)',
    desktopControlNote:
      'When on, both Claude and Codex sessions can capture the screen, read windows, click, type, press shortcuts, and launch apps anywhere on your Windows desktop. It uses Windows-MCP, which needs uv tool install windows-mcp (or a working uvx). It drives your real mouse and keyboard; move the mouse to take control back. Its own PowerShell, file, process, and registry tools are switched off, but being able to click and type means it can still open a terminal, so only enable it for tasks you trust. Read-only and plan-mode turns never get it. Off by default; takes effect from the next message.',
    confidentCloseLabel: 'Confident close: let the Agent close a session it is certain it resolved',
    confidentCloseNote:
      'When on, an Agent that finishes a task and is certain it is resolved closes the session itself, so you do not have to open it just to close it. It only applies to requests with an objective solved / not solved outcome (a concrete bug fix, a deterministic small change); anything you would need to judge — visuals, copy, design, numbers, plans — is never closed automatically. Saying "resolved" is not enough: it must have verified the result, finished everything, and have nothing for you to decide. It also stays open when the composer has a draft, messages are queued, or another session is waiting on it. A closed session shows a notice in the bottom-right corner for 4 seconds with one-click restore; afterwards a number badge in the top bar keeps the recent ones so you can review, restore, or clear them, and they stay in session history. Off by default; applies to new sessions after switching, and sessions already in progress may not pick it up.',
    confidentCloseNoticeLabel: 'Closed automatically',
    confidentCloseNoticeRestore: 'Restore',
    confidentCloseNoticeDismiss: 'Got it',
    confidentCloseLogTitle: 'Recently closed automatically',
    confidentCloseTrayButtonLabel: (count) => `${count} session${count === 1 ? '' : 's'} closed automatically — open the list`,
    confidentCloseLogEmpty: 'No session has been closed automatically yet.',
    confidentCloseLogClear: 'Clear',
    confidentCloseLogRestored: 'Restored',
    confidentCloseLogGone: 'No longer in history',
    confidentCloseLogWorkspaceClosed: 'Workspace not open',
    jevExplainMcp:
      'What is MCP: a standard plug for giving the AI extra tools. Plug one in and the AI gains a tool it can choose to use during a chat.',
    jevExplainJev:
      'What is JEV: a judgment-only small model from TypeSafe. It never writes text; it only answers yes/no, pick-one, or a score, in about 0.1-1s each and at very low per-use cost. Good for letting the AI sweep dozens or hundreds of files first, then read only the relevant ones.',
    jevLabel: 'Let the Agent use JEV quick judgments',
    jevNote:
      'With this on and a key filled in, Claude and Codex chats get a jev_ask tool the AI calls when it helps; it adds only one sentence of instructions. Nothing is injected while off. Takes effect from the next message.',
    jevApiKeyLabel: 'JEV API key',
    jevApiKeyPlaceholder: 'OpenRouter (starts with sk-or-) or TypeSafe key',
    jevApiKeyMissing: 'No key yet: the toggle has no effect until you add one.',
    jevApiUrlLabel: 'JEV request URL (optional)',
    jevApiUrlPlaceholder: 'Leave empty for auto-detection, or enter a JEV-compatible endpoint',
    agentOutsideWorkspaceWriteLabel: 'Allow Agent writes outside the project folder',
    agentOutsideWorkspaceWriteNote:
      'This is Chill Vibe’s requested access ceiling. Before each run, Codex automatically reads and follows machine or organization policy, selecting the widest permitted access without modifying or bypassing system policy. Turn it off to keep writes in the current project: Codex uses workspace-write; Claude uses strict sandboxing where supported and IDE path guards on native Windows (not a complete OS sandbox). Skills, configuration, and attachments remain readable.',
    codexManagementPolicyTitle: 'Codex managed policy',
    codexManagementPolicyDetecting: 'Detecting automatically…',
    codexManagementPolicyRefresh: 'Detect again',
    codexManagementPolicyAllowed: (modes: string) => `Allowed sandboxes: ${modes}`,
    codexManagementPolicyUnavailable: (message: string) => `Unable to read: ${message}`,
    codexDestructiveCommandProtectionLabel: 'Block high-risk Agent deletion commands',
    codexDestructiveCommandProtectionNote:
      'On by default for both Codex and Claude CLI. Blocks common shell/script forms of machine-scale or irreversible deletion involving home paths, targets outside the workspace, workspace roots, Git metadata, unresolved variables, and unsafe broad targets before execution. Recursive cleanup must use an absolute path inside the workspace. It does not change Full Access, approval, or Claude permission modes and is not a complete OS sandbox.',
    attackPatternProtectionLabel: 'Stop the session when an attack shape is detected',
    attackPatternProtectionNote:
      'Off by default. When enabled, every tool call is checked before execution for known attack shapes: remote content piped straight into an interpreter, base64-encoded execution, persistence writes (scheduled tasks, services, auto-start), package registry switches, mining pools and anonymity networks, and chat-bot data exfiltration. On a hit the command does not run and the whole session stops with an explanation; whether to continue is your call. This is a fixed-rule mechanical check covering the laziest tier of attack writing only, so a different phrasing walks past it.',
    memoryBudgetLabel: 'AI resource budget: hold heavy Agent commands when memory or CPU is tight',
    memoryBudgetNote:
      'Off by default. When on, before an Agent runs a memory-hungry command (node, pnpm, python, tests, builds, eslint…), the whole machine is checked. If free memory or remaining commit memory is below the limit, or whole-machine CPU usage reaches the cap (0 skips the CPU check), the command does not run. The Agent gets the current numbers and the heaviest processes, and is told to wait, lower its parallelism, or stop processes it started itself. git, reading files, and listing or stopping processes are never held. If the check itself fails, the command runs. Applies to Claude, Codex and Gemini.',
    memoryBudgetMinFreeLabel: 'Min free memory (GB)',
    memoryBudgetMinCommitLabel: 'Min commit memory left (GB)',
    memoryBudgetMaxCpuLabel: 'Max machine CPU usage (%)',
    claudeMaxConcurrentSubagentsLabel: 'Max concurrent Claude sub-agents',
    claudeMaxConcurrentSubagentsNote:
      'Default 50. How many sub-agents one Claude session may run at once; launches beyond that are refused. Claude Code itself defaults to 20. Higher values hit relay rate limits and use more memory. Applies to newly started Claude processes. Does not change Workflow concurrency.',
    codexIsolatedHomeLabel: 'Use an isolated Codex Agent home',
    codexIsolatedHomeNote:
      'On by default. Windows isolates USERPROFILE and PowerShell $HOME while other platforms isolate HOME, reducing damage from home-variable expansion mistakes. Codex login/configuration and Windows Git global config stay in their original location. Absolute paths and arbitrary external programs are not isolated, so keep the command guard above enabled too.',
    remoteMonitorButtonLabel: 'Phone monitor',
    remoteMonitorDialogTitle: 'Remote monitor on your phone',
    remoteMonitorDialogBody:
      'Scan the QR code to open the monitor page: watch live output and file edits, send prompts, stop runs, change models, and get a vibration alert when a run finishes.',
    remoteMonitorStarting: 'Starting the monitor service…',
    remoteMonitorStartFailed: (message: string) => `Failed to start the monitor service: ${message}`,
    remoteMonitorCopyLink: 'Copy link',
    remoteMonitorLinkCopied: 'Copied',
    remoteMonitorStop: 'Stop monitoring',
    remoteMonitorCloseDialog: 'Close',
    remoteMonitorLanFallbackWarning:
      'No LAN address was found — this link only works on this machine, so your phone may not reach it.',
    remoteMonitorClientCount: (count: number) => `${count} device(s) watching`,
    remoteMonitorSecurityNote:
      'The link embeds an access token that allows sending prompts, stopping runs, and changing models remotely; share it only on a trusted local network.',
    remoteDispatchTitle: 'LAN dispatch',
    remoteDispatchBody:
      'Give someone on the same network a link to one project: they can open sessions and send prompts from their browser. Their sessions show up here live, and you can step in at any time.',
    remoteDispatchProjectLabel: 'Project to share',
    remoteDispatchCreate: 'Create link',
    remoteDispatchCreateFailed: (message: string) => `Failed to create the link: ${message}`,
    remoteDispatchEmpty: 'No dispatch links yet.',
    remoteDispatchLinkMeta: (sessionCount: number, viewerCount: number) =>
      `${sessionCount} session(s) opened · ${viewerCount} page(s) online`,
    remoteDispatchLinkUsage: (tokens: string, minutesAgo: number | null) =>
      minutesAgo === null
        ? '0 tokens used · not used yet'
        : `${tokens} tokens used · active ${
            minutesAgo < 1
              ? 'just now'
              : minutesAgo < 60
                ? `${minutesAgo} min ago`
                : minutesAgo < 1440
                  ? `${Math.floor(minutesAgo / 60)} h ago`
                  : `${Math.floor(minutesAgo / 1440)} d ago`
          }`,
    remoteDispatchAllowProject: 'Let them view and control my sessions in this project',
    remoteDispatchRevoke: 'Revoke link',
    remoteDispatchSecurityNote:
      'By default they only see the sessions they opened. Note: those sessions run on your computer as you, and can run commands and read or write files, so only share the link with people you trust. Revoking takes effect immediately; until then the link keeps working, even after Chill Vibe restarts.',
    gitAgentModel: 'Git card AI model',
    gitAgentModelNote:
      'Format: model-name reasoning-effort (e.g. gpt-6-luna medium, claude-sonnet-5-6 high). The Codex / Claude / Gemini CLI is picked from the model name; unrecognized custom names run on Codex, and a bare claude or gemini uses that CLI’s default model.',
    gitAgentModelProviderHint: 'CLI detected from the model name',
    systemPromptLabel: 'System prompt',
    systemPromptNote:
      'This prompt is appended before each AI run. Restore default to go back to the built-in prompt.',
    crossProviderSkillReuseLabel: 'Reuse skills across CLIs',
    crossProviderSkillReuseNote:
      'When enabled, slash menus and provider runs can reuse .codex/skills, .claude/skills, and .gemini/skills from the current workspace or user home without copying them.',
    accessibilitySupportLabel: 'Accessibility / assistive input support',
    accessibilitySupportNote:
      'Lets screen readers, dictation, and voice-input tools see the composer and type into it directly. Chromium keeps an extra accessibility tree while this is on, which costs some memory and frame time on long transcripts. Restart the app to apply.',
    closeBehaviorLabel: 'When the close button is clicked',
    closeBehaviorNote:
      'Desktop only. "Minimize" and "Hide to tray" both keep Chill Vibe and background Agents running. Hiding to the tray also gives up the taskbar slot and leaves only a notification-area icon — click it to bring the window back.',
    closeBehaviorQuit: 'Quit the app',
    closeBehaviorMinimize: 'Minimize to the taskbar',
    closeBehaviorTray: 'Hide to the system tray',
    restoreDefaultSystemPrompt: 'Restore built-in prompt',
    applyToExistingChats: 'Apply to existing chats',
    resetInterfaceDefaults: 'Reset interface defaults',
    clickToSetPath: 'Click to set path',
    pathPlaceholder: 'For example D:\\projects\\demo',
    selectFolder: 'Select folder',
    pathPickerUnavailable:
      'This window cannot open the system folder picker. Paste an absolute path, or launch the desktop app with `pnpm electron:dev`.',
    pathPickerOpenFailed: (message) => `Failed to open the folder picker: ${message}`,
    copyColumn: 'Copy column',
    addChat: 'Add chat',
    deleteColumn: 'Close workspace',
    closeWorkspaceDialogTitle: 'Close this workspace?',
    closeWorkspaceDialogBody: 'This only removes the column from the board. It does not delete project files on disk.',
    closeWorkspaceDialogHistory:
      'Chats with messages are saved to this workspace history first, so you can restore them from Session history later.',
    closeWorkspaceDialogStreams: 'Running tasks are stopped first, and queued unsent messages are canceled.',
    closeWorkspaceCancel: 'Cancel',
    closeWorkspaceConfirm: 'Close workspace',
    closeWorkspacePending: 'Closing...',
    remoteDispatchedTabHint: 'Opened by someone else through a dispatch link',
    collapseRemoteTabs: (count: number) => `Hide ${count} session${count === 1 ? '' : 's'} someone else opened (they keep running)`,
    expandRemoteTabs: (count: number) => `Show ${count} session${count === 1 ? '' : 's'} someone else opened`,
    closeRemoteSessionDialogTitle: (count: number) =>
      count > 1 ? `Close ${count} sessions someone else opened?` : 'Close a session someone else opened?',
    closeRemoteSessionDialogBody: (count: number) =>
      `${count > 1 ? `These ${count} sessions were` : 'This session was'} opened through a dispatch link. Once closed, they can no longer use ${count > 1 ? 'them' : 'it'}, and their page will say it was closed by the host.`,
    closeRemoteSessionConfirm: 'Close session',
    empty: 'Empty',
    emptyColumnTitle: 'This column has no cards yet',
    emptyColumnDescription: 'Use the add button above, or drag a card here to keep going.',
    addWorkspace: 'Add workspace',
    dockColumnZoneLabel: 'Drop here to tuck away',
    dockColumnToTopbar: 'Tuck into top bar',
    restoreDockedColumn: (name) => `Restore workspace ${name}`,
    dockedColumnRunning: 'Running',
    dockedColumnNewResult: 'New result',
    resizeColumn: 'Drag to resize column width',
    deleteCard: 'Delete card',
    planMode: 'Plan mode',
    planModeHint: 'Claude only: research read-only and propose a plan first, then wait for your approval before touching code. Useful before a large change.',
    adminAccessLabel: 'Admin access',
    defaultAdminAccessLabel: 'Enable admin access by default',
    defaultAdminAccessHint: 'New sessions can view and operate other sessions in this workspace. Existing sessions stay unchanged; session and board settings can override this. Agent-created sessions never receive admin access automatically.',
    adminAccessHint:
      'Lets this session inspect and act on the other sessions in this workspace — message them, move them between lanes, arm wake timers.',
    adminAccessBadgeTitle: 'This session has admin access',
    forkConversation: 'Fork from here',
    messageExcludedFromContext: 'Not sent to the model (error / system notice)',
    thinking: 'Thinking',
    thinkingHint: 'Let the model reason before answering. Steadier results, but slower and more expensive; some models always think and cannot turn it off.',
    thinkingDepthLabel: 'Thinking depth',
    reasoningKnobTitle: (tier, level, levels) =>
      `Settings · Thinking depth: ${tier}${level === null ? '' : ` (${level}/${levels})`} · scroll to adjust`,
    thinkingDepthHint: 'How long it reasons: low is fast and cheap, high/max holds up better on hard problems but is noticeably slower.',
    thinkingDepthInactiveHint: 'Thinking is off, so this tier is not in effect yet — picking a depth turns thinking back on.',
    ultracodeLabel: 'Ultracode',
    ultracodeHint: 'Claude only: at the current thinking depth, Claude orchestrates multi-agent workflows for substantive tasks. Independent of thinking depth; uses noticeably more tokens.',
    persistentLabel: 'Persistent mode',
    persistentHint: 'GPT-6.3 Astra only: every turn runs in long-running mode (24-hour budget) and may use more quota. Uncheck to return to normal reasoning tiers.',
    composerSettings: 'Chat settings',
    placeholderSetWorkspace: 'Click the column title above to pick a project folder first',
    placeholderInputTask: 'Type a task and press Enter',
    placeholderCliUnavailable: 'CLI unavailable',
    removeAttachment: 'Remove image',
    pastedImageAlt: (index) => `Pasted image ${index}`,
    pastedImagesReady: (count) =>
      `${count} pasted image${count === 1 ? '' : 's'} ready to send with the next message.`,
    imageAttachmentsRequireCodex:
      'Image attachments are not supported by the current provider. Remove the images and try again.',
    stopRun: 'Stop run',
    sendMessage: 'Send message',
    deferSendMessage: 'Send later',
    queuedSendSummary: (count, preview, attachmentCount) => {
      const suffix = attachmentCount > 0
        ? `, ${attachmentCount} image${attachmentCount === 1 ? '' : 's'}`
        : ''
      return `${count} queued: ${preview || 'image message'}${suffix}`
    },
    wakeTimerQueuePreview: (preview, attachmentCount) => {
      const suffix = attachmentCount > 0
        ? `, ${attachmentCount} image${attachmentCount === 1 ? '' : 's'}`
        : ''
      return `${preview || 'image message'}${suffix}`
    },
    queuedSendNow: 'Send now',
    queuedSendFirstNow: 'Send first now',
    queuedSendCancel: 'Cancel',
    queuedSendCount: (count) => `${count} queued`,
    queuedSendEdit: 'Edit',
    queuedSendWithdraw: 'Withdraw',
    queuedSendWithdrawAll: 'Cancel all',
    queuedSendSave: 'Save',
    queuedSendDiscard: 'Discard',
    agentPendingStatus: (reason, checkInTime) => `Still running in background: ${reason} · check-in at ${checkInTime}`,
    agentPendingCheckInNow: 'Check now',
    agentPendingMarkDone: 'Mark done',
    slashCommands: 'Slash commands',
    loadingSlashCommands: 'Loading slash commands...',
    noMatchingSlashCommands: 'No matching slash commands.',
    resizeCard: 'Resize card height',
    resizeCardTitle: 'Drag to resize card height',
    appBadge: 'App',
    nativeBadge: 'Native',
    skillBadge: 'Skill',
    codexDefaultModelLabel: 'Codex default',
    claudeDefaultModelLabel: 'Claude CLI default',
    geminiDefaultModelLabel: 'Gemini CLI default',
    you: 'You',
    assistant: 'Assistant',
    system: 'System',
    log: 'Log',
    logWithProvider: (provider) => `Log · ${provider}`,
    unexpectedError: 'An unexpected error occurred.',
    runStopped: 'This run was stopped.',
    attackPatternStopMessage:
      'An attack shape was detected and this run was interrupted. The blocked command did not execute. Check the note on the command card above: if this was your own intent, send again to continue. If it was not yours, do not continue — first find out where this session came from.',
    userInterrupted: 'User interrupted',
    localCliUnavailable: 'The local CLI is not available.',
    statusProvider: 'Provider',
    statusModel: 'Card Type',
    cardProfileSection: 'Endpoint for this chat',
    cardProfileFollowGlobal: 'Follow global',
    statusWorkspace: 'Workspace',
    statusSession: 'Session',
    statusCli: 'CLI',
    statusSlashMode: 'Slash mode',
    statusProviderDefaultModel: 'provider default',
    statusWorkspaceUnset: 'not set',
    statusSessionPending: 'not started yet',
    statusCliAvailable: 'available',
    statusCliUnavailable: 'unavailable',
    codexSlashMode:
      'Local subset only (this board uses `codex exec`, not the interactive Codex TUI).',
    claudeSlashMode:
      'App-local commands plus Claude native commands exposed for this workspace.',
    currentModel: 'Current model',
    modelCommandUsage: 'Usage: /model <name>',
    unknownModel: (value) =>
      `Unknown model "${value}". Use /model to list the supported model aliases for this card.`,
    customModelApplied: (value) =>
      `Switched to the custom model "${value}". It is not in the built-in list, so whether it works depends on your provider serving that name.`,
    switchedModel: (model) => `Switched model to ${model}.`,
    newChat: 'New chat',
    doubleClickToRename: 'Double-click to rename',
    genericWorkspaceChannel: 'Workspace channel',
    developmentChannel: 'Development channel',
    reviewChannel: 'Review channel',
    featureChat: 'Feature chat',
    planChat: 'Plan chat',
    draftChat: 'Draft chat',
    appSlashCommandsTitle: 'App slash commands:',
    appSlashHelp: '/help - show this help',
    appSlashModel: '/model <name> - switch the current card model',
    appSlashNew: '/new - start a fresh chat in this card',
    appSlashClear: '/clear - clear messages and reset the current chat',
    appSlashStatus: '/status - show provider, model, workspace, and session info',
    claudeSlashCommandsFooter:
      'Claude native slash commands are also available when the local CLI exposes them for this workspace.',
    codexSlashCommandsFooterOne:
      'Codex native slash commands beyond this subset require the interactive Codex TUI.',
    codexSlashCommandsFooterTwo:
      'This board currently talks to Codex through `codex exec`.',
    claudeNativeCommandPrefix: 'Claude slash command',
    codexNativeCommandPrefix: 'Codex slash command',
    recentWorkspaces: 'Recent workspaces',
    editPath: 'Edit path...',
    clearRecent: 'Clear recent...',
    removeSelected: 'Remove selected',
    noRecentWorkspaces: 'No recent workspaces',
    back: 'Back',
    sessionHistory: 'Session history',
    historyRecentMessagesBelow: 'Recent messages below',
    historyJumpToMessage: 'Jump to this message',
    scheduleRunStatus: { dispatched: 'Dispatched', running: 'Running', failed: 'Failed', stopped: 'Stopped', completed: 'Finished' },
    scheduleLastRun: time => `Last ${time}`,
    scheduleOpenFailed: 'Could not open this session.',
    scheduleOpening: 'Opening…',
    scheduleViewChat: 'View chat',
    scheduleUnavailable: 'Chat unavailable',
    searchSessionHistory: 'Search session history',
    searchSessionHistoryPlaceholder: 'Search by title, model, path, or message text',
    noSessionHistory: 'No session history',
    noMatchingSessionHistory: 'No matching session history',
    archiveSessionHistoryEntry: 'Archive this chat',
    archiveSessionHistoryEntryConfirm: (title: string) =>
      `Archive “${title}”? Select “Include archived chats” to find and restore it.`,
    externalHistory: 'External history',
    importSession: 'Import',
    loadingExternalHistory: 'Scanning external history...',
    noExternalHistory: 'No external sessions found',
    noMatchingExternalHistory: 'No matching external sessions',
    importingSession: 'Importing...',
    whiteNoiseEmptyTitle: 'No scenes yet',
    whiteNoiseEmptyDescription: 'Describe the vibe you want and AI will generate an ambient scene for you.',
    whiteNoisePlaceholder: 'Describe the vibe you want...',
    whiteNoiseGenerate: 'Generate',
    whiteNoiseRandom: 'Random',
    whiteNoiseGenerating: 'Generating...',
    whiteNoiseDelete: 'Delete scene',
    whiteNoiseStop: 'Stop',
    whiteNoisePlaying: 'Playing',
    whiteNoiseMasterVolume: 'Master volume',
    whiteNoiseNoLayers: 'This scene has no audio layers yet. AI will find sources later.',
    weatherCardLabel: 'Weather Ambience',
    weatherFetchError: 'Unable to fetch weather',
    weatherLoading: 'Loading...',
    weatherConditions: {
      'sunny': 'Sunny',
      'clear-night': 'Clear Night',
      'partly-cloudy': 'Partly Cloudy',
      'cloudy': 'Cloudy',
      'overcast': 'Overcast',
      'rainy': 'Rain',
      'drizzle': 'Drizzle',
      'thunderstorm': 'Thunderstorm',
      'snowy': 'Snow',
      'foggy': 'Foggy',
      'windy': 'Windy',
    },
    stickyNotePlaceholder: 'Write something…',
    stickyNoteTitle: 'Sticky Note',
    stickyNoteRestorePrompt: 'This workspace has a previous note',
    stickyNoteRestoreAction: 'Restore',
    stickyNoteHistoryAction: 'Version history',
    stickyNoteLocationAction: 'Open local location',
    stickyNoteExistingTitle: 'Saved notes',
    stickyNoteOpenAction: 'Open',
    stickyNoteNoHistory: 'No saved versions yet',
    stickyNoteRestoreVersionAction: 'Restore this version',
    stickyNoteHistoryLoading: 'Loading history…',
    stickyNoteLocalSaveError: 'Could not save the local note',
    stickyNoteSearchPlaceholder: 'Search notes',
    stickyNoteSearchResults: 'Search results',
    stickyNoteNoSearchResults: 'No matching notes',
    stickyNoteImageInsertAction: 'Insert image',
    stickyNoteImagesLabel: 'Note images',
    stickyNoteImageUploading: 'Inserting image…',
    stickyNoteImageUploadError: 'Could not insert image',
    stickyNoteImageCopyAction: 'Copy image',
    stickyNoteImageCopied: 'Copied',
    stickyNoteImageCopyError: 'Could not copy image',
    brainstormTitle: 'Brainstorm',
    brainstormPlaceholder: 'Enter a topic…',
    brainstormAnswerCountLabel: 'Answer count',
    brainstormStart: 'Start Brainstorm',
    brainstormDeleteAll: 'Delete all',
    brainstormDeleteAnswer: 'Delete answer',
    brainstormIdeaLabel: 'Idea',
    brainstormRejectedCount: (count) =>
      `${count} rejected idea${count === 1 ? '' : 's'} will be avoided during refill.`,
    brainstormGenerating: 'Generating ideas…',
    brainstormWaiting: 'Waiting for refill…',
    brainstormIdleSlot: 'Waiting to start.',
    brainstormEmptyHint: (count) => `Will generate ${count} idea${count === 1 ? '' : 's'}.`,
    emptyStateToolsLabel: 'Quick tool cards',
    emptyStateGitDescription: 'Review repo status, analyze changes, and keep sync close by.',
    emptyStateFilesTitle: 'Files',
    emptyStateFilesDescription: 'Open the file tree for quick workspace browsing and jumps.',
    emptyStateStickyDescription: 'Open a scratchpad for quick notes and loose todos.',
    emptyStateBrainstormDescription:
      'Run multiple agents in parallel, delete weak ideas, and auto-refill with fresher angles.',
    emptyStateWeatherDescription: 'Bring in the weather ambience card for the current mood.',
    emptyStateMusicDescription: 'Open NetEase Music and keep a soundtrack running nearby.',
    emptyStateWhiteNoiseDescription: 'Generate a layered focus scene with ambient white noise.',
    emptyStateAutomationBoardTitle: 'Automation Board',
    emptyStateAutomationBoardDescription:
      'Queue a batch of requirements. Running ones start immediately; a supervisor takes over when they finish.',
    emptyStateStatsTitle: 'Stats',
    emptyStateStatsDescription: 'A daily heatmap of sessions and messages, plus context usage at a glance.',

    statsCardTitle: 'Stats',
    statsRange90: 'Last 3 months',
    statsRange180: 'Last 6 months',
    statsRange365: 'Last year',
    statsSessionsLabel: 'Sessions',
    statsMessagesLabel: 'Messages',
    statsStreakLabel: 'Current streak',
    statsActiveDaysLabel: 'Active days',
    statsDaysUnit: 'd',
    statsSessionsBreakdown: (live, archived) => `${live} live · ${archived} archived`,
    statsRecentSessions: (window, sessions) =>
      `Recent ${window} · ${sessions} ${sessions === 1 ? 'session' : 'sessions'}`,
    statsRecent7: '7 days',
    statsRecent30: '30 days',
    statsProviderLabel: 'Providers',
    statsHeatmapLess: 'Less',
    statsHeatmapMore: 'More',
    statsHeatmapTooltip: (date, messages, sessions) =>
      `${date}: ${sessions} session${sessions === 1 ? '' : 's'} · ${messages} message${
        messages === 1 ? '' : 's'
      }`,
    statsHeatMetricLabel: 'Calendar metric',
    statsHeatMetricMessages: 'Messages',
    statsHeatMetricSessions: 'Sessions',
    statsTokensTitle: 'Context usage',
    statsTokensScopeHint: (sessionsMissingUsage, archivedPerWorkspaceCap) =>
      sessionsMissingUsage > 0
        ? `Includes archived sessions (latest ${archivedPerWorkspaceCap} per workspace) · ${sessionsMissingUsage} of them ${
            sessionsMissingUsage === 1 ? 'has' : 'have'
          } no usage record`
        : `Includes archived sessions (latest ${archivedPerWorkspaceCap} per workspace)`,
    statsTokensEmpty: 'No turn has reported usage yet',
    statsTokensInput: 'Input',
    statsTokensOutput: 'Output',
    statsTokensCacheRead: 'Cache read',
    statsTokensCacheWrite: 'Cache write',
    statsTokensTurns: 'Turns',
    statsTokensPeak: 'Peak turn',
    statsTokensCost: 'Cost',
    statsWeekdayLabels: ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'],
    statsMonthLabels: [
      'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun',
      'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec',
    ],

    statsViewLabel: 'Scope',
    statsViewBoard: 'This app',
    statsViewClaude: 'All usage',
    usagePresetToday: 'Today',
    usagePresetYesterday: 'Yesterday',
    usagePresetLast7: 'Last 7 days',
    usagePresetLast30: 'Last 30 days',
    usagePresetThisMonth: 'This month',
    usagePresetLastMonth: 'Last month',
    usagePresetAll: 'All time',
    usageRefresh: 'Refresh',
    usageScanning: (done, total) => `Reading session logs ${done}/${total} (first pass is slow; later passes read only new lines)`,
    usageUpdatedAt: (time) => `Updated ${time}`,
    usageNeverScanned: 'Not scanned yet',
    usageLoadFailed: 'Could not load usage',
    usageKpiTotalCost: 'Total cost',
    usageKpiDailyAverage: 'Daily average',
    usageKpiActiveDays: (days) => `${days} active ${days === 1 ? 'day' : 'days'}`,
    usageKpiTokens: 'Total tokens',
    usageKpiOutputTokens: (tokens) => `${tokens} output`,
    usageKpiSessions: 'Sessions',
    usageKpiProjects: (count) => `${count} ${count === 1 ? 'project' : 'projects'}`,
    usageKpiTop: 'Top project',
    usageKpiTopShare: (percent) => `${percent} of cost`,
    usageKpiTopShareTokens: (percent) => `${percent} of tokens`,
    usageMetricCost: 'Cost',
    usageMetricTokens: 'Tokens',
    usageMetricPrompts: 'Prompts',
    usageMetricPromptChars: 'Prompt chars',
    usageChartTitle: {
      cost: 'Daily cost',
      tokens: 'Daily tokens',
      prompts: 'Daily prompts',
      promptChars: 'Daily prompt characters',
    },
    usageOtherProjects: 'Other',
    usageTooltipRest: (count) => `${count} more`,
    usageTooltipEmpty: 'No usage',
    usageTableTitle: 'By project',
    usageSearchPlaceholder: 'Search project / path',
    usageColProject: 'Project',
    usageColCost: 'Cost',
    usageColShare: 'Share',
    usageColTokens: 'Tokens',
    usageColModels: 'Models',
    usageColSessions: 'Sessions',
    usageColPrompts: 'Prompts',
    usageColChars: 'Chars',
    usageColLastUsed: 'Last used',
    usageTableEmpty: 'No usage in this period',
    usagePriceNote: (copiedOn) =>
      `Claude cost is an estimate at public API prices (copied ${copiedOn}, cache reads/writes included). Codex and Gemini have no price table, so only tokens are counted. Prompts are Claude-only and count just what you typed yourself.`,
    usageProviderFilterLabel: 'Sources',
    usageProviderAll: 'All',
    usageColProviders: 'Source',
    usageColShareTokens: 'Share (tokens)',
    usageKpiCostClaudeOnly: 'Only Claude is priced',
    usageProjectLabels: {
      '(temp)': 'Temp folders',
      '(git-root)': 'Git root',
      '(claude-config)': 'Claude config',
      '(home)': 'Home folder',
      '(unknown)': 'Unknown folder',
    },
    usageFamilyLabels: { fable: 'Fable', opus: 'Opus', sonnet: 'Sonnet', haiku: 'Haiku' },

    automationBoardTitle: 'Automation Board',
    automationBoardLaneStandby: 'Standby',
    automationBoardLaneRunning: 'Running',
    automationBoardLaneDone: 'Done',
    automationBoardLaneStandbyHint: 'Dropping here interrupts immediately and keeps the session.',
    automationBoardLaneRunningHint: 'Dropping here starts execution immediately.',
    automationBoardLaneDoneHint: 'Dropping here interrupts and stops all automation.',
    automationBoardNewRequirementPlaceholder: 'Write a requirement, press Enter to add…',
    automationBoardItemNudgePlaceholder: 'Message this requirement, press Enter to send…',
    automationBoardItemMoreAction: 'More actions',
    automationBoardItemLessAction: 'Hide actions',
    automationBoardAddRequirement: 'Add to standby',
    automationBoardComposeSettingsLabel: 'Settings',
    automationBoardComposeSettingsHint:
      'Applied the moment a requirement joins standby, and remembered by this board — no need to re-pick for every item.',
    automationBoardEmptyLane: 'Drop a requirement or a tab here',
    automationBoardResizeLane: 'Drag to resize lanes, double-click to reset',
    automationBoardItemCount: (count) => `${count} item${count === 1 ? '' : 's'}`,
    automationBoardRunningCount: (count) => `${count} running`,
    automationBoardLocateRunningHint: 'Click to jump through the running items',
    automationBoardPopOutAction: 'Pop out as a tab',
    automationBoardAbsorbTabAction: 'Move into automation board',
    automationBoardStopAction: 'Interrupt',
    automationBoardStartAction: 'Start',
    automationBoardDeleteAction: 'Delete requirement',
    automationBoardClearLaneAction: 'Clear done',
    automationBoardClearLaneConfirm: (count) =>
      `Clear ${count} item${count === 1 ? '' : 's'} from Done? Their sessions are archived to history, so you can find them again there.`,
    automationBoardRunAllStandbyAction: 'Run all',
    automationBoardSaveTemplateAction: 'Save as template',
    automationBoardMoveToStandby: 'Move to standby',
    automationBoardMoveToRunning: 'Move to running',
    automationBoardMoveToDone: 'Move to done',
    automationBoardTemplatesLabel: 'Templates',
    automationBoardTemplatesEmpty: 'No templates yet. Use "Save as template" on a requirement.',
    automationBoardTemplateRenameAction: 'Rename',
    automationBoardTemplateDeleteAction: 'Delete template',
    automationBoardTemplateNamePrompt: 'Template name',
    automationBoardTemplateSaved: 'Saved as template',
    automationBoardSupervisorTemplateName: 'Board supervisor',
    automationBoardTemplateConfigureAction: 'Configure template',
    automationBoardTemplateCloseAction: 'Close configuration',
    automationBoardTemplateNameLabel: 'Name',
    automationBoardTemplateRequirementLabel: 'Requirement',
    automationBoardTemplateModelLabel: 'Model',
    automationBoardTemplateExecutionLabel: 'Execution',
    automationBoardTemplateAdminAccessLabel: 'Admin access',
    automationBoardTemplateAdminAccessHint:
      'Sessions started from this template can inspect and act on the other sessions in this workspace.',
    automationBoardTemplateRunNowAction: 'Run once now',
    automationBoardTemplateResetRequirementAction: 'Restore default requirement',
    automationBoardTriggerLabel: 'Trigger',
    automationBoardTriggerHint:
      'Drops this template into a lane on its own — exactly as if you had dragged it there.',
    automationBoardTriggerEnableLabel: 'Enable trigger',
    automationBoardTriggerKindLastItemSettled: 'When the last running requirement settles',
    automationBoardTriggerLaneLabel: 'Target lane',
    automationBoardTriggerIntervalLabel: 'Minimum trigger interval (minutes)',
    automationBoardTriggerBadgeTitle: 'Trigger enabled',
    automationBoardWakeAboveLabel: 'Requirement above finishes',
    automationBoardWakeModeHint:
      'What releases this requirement: every other agent in this workspace going idle, the requirement above it in the same lane finishing, or a fixed wait.',
    automationBoardWakeAboveTargetHint: (title) => `Waits for "${title}" to finish`,
    automationBoardWakeAboveUnavailable: 'No requirement above to wait for',
    automationBoardCrossWorkspaceRejected: 'A board only accepts requirements from its own workspace.',
    automationBoardMessagesTruncated: (hidden) => `${hidden} earlier message(s) hidden — pop out as a tab to see all`,

    settingsGroupUpdate: 'App Update',
    imageGenerated: 'Image generated',
    updateDesktopOnly: 'Open the desktop app to check for and install updates.',
    updateReminderToggle: 'Notify me about new versions',
    updateSchedule: 'Update when idle',
    updateCancel: 'Cancel scheduled update',
    updateIdleHint: 'After tasks finish and 1 minute of inactivity, the app will update and restart.',
    updateNoNotes: 'No release notes for this version.',
    updateView: 'View update',
    updateDismiss: 'Dismiss this version',
    updateChecking: 'Checking for updates...',
    updateAvailable: (version) => `Version ${version} is available`,
    updateDownloading: (percent) => `Downloading update... ${percent}%`,
    updateReady: (version) =>
      `Version ${version} is ready.`,
    updateInstalling: 'Replacing app files and restarting. Please do not click again.',
    updateInstallNow: 'Update and Restart',
    updateCheckNow: 'Check for Updates',
    updateNoUpdate: 'You are on the latest version.',
    updateError: 'Error checking for updates.',
    updateCurrentVersion: (version) => `Current version: ${version}`,
    clearUserDataButton: 'Clear User Data',
    clearUserDataDialogTitle: 'Clear User Data?',
    clearUserDataDialogBody: 'This removes local app data on this device and restarts Chill Vibe with a clean state.',
    clearUserDataDialogChats: 'Local chat history, board layout, and session metadata',
    clearUserDataDialogSettings: 'Provider profiles, API keys, music sign-in, and saved preferences',
    clearUserDataDialogCaches: 'Cached attachments, white-noise audio, and other local cached files',
    clearUserDataDialogWarning: 'This action cannot be undone.',
    clearUserDataCancel: 'Cancel',
    clearUserDataConfirm: 'Clear and Restart',
    clearUserDataPending: 'Clearing and restarting...',
    streamRecoveryReconnecting: (attempt, max) => `Reconnecting… ${attempt}/${max === 'unlimited' ? '∞' : max}`,
    streamRecoveryResumed: 'Resumed',
    streamRecoveryNativeReconnecting: 'Reconnecting…',
    streamRecoveryFailed: 'Reconnect failed',
    streamRecoveryAutoRetryScheduled: (time, attempt) => `Reconnect failed · auto-retry at ${time} (#${attempt})`,
    streamRecoveryManualResume: 'Resume manually',
    codexSilenceTimeout: 'Codex silence timeout',
    codexSilenceMinutes: (minutes: number) => `${minutes} min`,
    codexSilenceTimeoutNote:
      'Starting next turn, this is how long the app waits for the first or next sign of Codex progress, even with retries off. For custom endpoints managed by the app, the CLI and any enabled proxy wait at least 1 minute longer. Longer proxy timeouts still apply. CLI-managed endpoints keep their own network timeouts.',
    codexWaitSlow: 'Codex is taking longer than usual…',
    codexToolInput: 'Generating tool arguments',
    codexToolInputProgress: (fragments, seconds) => `${fragments} chunk${fragments === 1 ? '' : 's'} · ${seconds}s`,
    codexWaitRetry: 'Still waiting for Codex…',
    codexWaitReconnect: 'Reconnect',
  },
}

export const normalizeLanguage = (language?: AppLanguage | null): AppLanguage =>
  language === 'en' ? 'en' : defaultAppLanguage

export const getLocaleText = (language: AppLanguage) =>
  localeTextByLanguage[normalizeLanguage(language)]

// ── Git locale text ─────────────────────────────────────────────────────────

type GitLocaleText = {
  failureDetails: string
  commitFailed: string
  loading: string
  refresh: string
  pull: string
  push: string
  commitSelected: string
  commitAll: string
  commitAllPlaceholder: string
  summary: string
  description: string
  branch: string
  repository: string
  actions: string
  changesTab: string
  historyTab: string
  filterLabel: string
  filterPlaceholder: string
  staged: string
  unstaged: string
  untracked: string
  conflicted: string
  cleanTitle: string
  cleanCopy: string
  noWorkspaceTitle: string
  noWorkspaceCopy: string
  notRepoTitle: string
  notRepoCopy: string
  lastCommit: string
  diffPreview: string
  composeCommit: string
  selectChangeTitle: string
  selectChangeCopy: string
  noMatchesTitle: string
  noMatchesCopy: string
  noDiffTitle: string
  noDiffCopy: string
  noHistoryTitle: string
  noHistoryCopy: string
  changedFiles: (count: number) => string
  totalAddRemove: (added: number, removed: number) => string
  moreFiles: (count: number) => string
  ahead: (count: number) => string
  behind: (count: number) => string
  commitPlaceholder: string
  descriptionPlaceholder: string
  resolveConflicts: string
  markResolved: string
  stagedToggleOn: (path: string) => string
  stagedToggleOff: (path: string) => string
  refreshError: string
  stageError: string
  pullError: string
  pushError: string
  commitError: string
  commitAllError: string
  commitSuccess: (hash: string, summary: string) => string
  commitAllSuccess: (hash: string, summary: string) => string
  pushSuccess: string
  analyzeChanges: string
  commitNew: string
  analyzing: string
  openFullGit: string
  closeFullGit: string
  commitNewEmptyTitle: string
  commitNewEmptyCopy: string
  analyzeChangesTooltip: string
  commitNewTooltip: string
  syncTooltip: string
  openFullGitTooltip: string
  stageAll: string
  unstageAll: string
  discardChanges: string
  discardAll: string
  discardConfirmTitle: (count: number) => string
  discardConfirmCopy: string
  discardConfirm: string
  discardCancel: string
  discardError: string
  discardSuccess: (count: number) => string
  discardSelected: (count: number) => string
  multiSelectTitle: (count: number) => string
  multiSelectCopy: string
  agentSuggestion: string
  executeStrategy: string
  agentCommitAll: string
  agentCommitPartial: string
  cancelStrategy: string
  loadMore: string
  commitDiff: string
  noUpstream: string
  sync: string
  syncing: string
  syncSuccess: string
  syncError: string
  syncConflictHandedOff: string
  syncConflictSessionTitle: string
  syncConflictNoSession: string
  syncConflictPending: string
  syncStepPull: string
  syncStepPush: string
  syncStepConflict: string
  syncConfirmCommitMessage: (count: number) => string
  syncConfirmCommitYes: string
  syncConfirmCommitNo: string
  syncStepCommit: string
}

const gitLocaleTextByLanguage: Record<AppLanguage, GitLocaleText> = {
  'zh-CN': {
    failureDetails: '详细输出',
    commitFailed: '提交失败',
    loading: '正在加载本地改动...',
    refresh: '刷新',
    pull: '拉取',
    push: '推送',
    commitSelected: '提交已暂存内容',
    commitAll: '全部提交',
    commitAllPlaceholder: '输入提交信息后一键全部提交',
    summary: '摘要',
    description: '描述',
    branch: '当前分支',
    repository: '当前仓库',
    actions: '仓库操作',
    changesTab: '变更',
    historyTab: '历史',
    filterLabel: '筛选变更',
    filterPlaceholder: '筛选改动文件',
    staged: '已暂存',
    unstaged: '未暂存',
    untracked: '未跟踪',
    conflicted: '冲突',
    cleanTitle: '工作区已干净',
    cleanCopy: '当前没有等待提交的本地改动。',
    noWorkspaceTitle: '请先设置工作区路径',
    noWorkspaceCopy: 'Git 卡片需要一个可用的工作区才能检查状态。',
    notRepoTitle: '当前工作区不是 Git 仓库',
    notRepoCopy: '请在这里运行 git init，或切换到已检出的仓库路径。',
    lastCommit: '最近一次提交',
    diffPreview: '差异预览',
    composeCommit: '填写提交信息',
    selectChangeTitle: '选择一个文件',
    selectChangeCopy: '从左侧选择一个改动文件后，就会在这里显示补丁预览。',
    noMatchesTitle: '没有匹配的文件',
    noMatchesCopy: '试试更短的关键字，或者清空筛选框。',
    noDiffTitle: '没有可内联预览的差异',
    noDiffCopy: '这个文件仍然可以暂存和提交，只是当前没有生成文本补丁。',
    noHistoryTitle: '还没有历史记录',
    noHistoryCopy: '先创建一次提交，这里就会显示出来。',
    changedFiles: (count) => `${count} 个已改动文件`,
    totalAddRemove: (added, removed) => `+${added} / -${removed}`,
    moreFiles: (count) => `还有 ${count} 个文件...`,
    ahead: (count) => `领先 ${count}`,
    behind: (count) => `落后 ${count}`,
    commitPlaceholder: '输入简短摘要',
    descriptionPlaceholder: '可选：补充提交正文细节。',
    resolveConflicts: '合并冲突会阻止提交。请先在编辑器里解决冲突，然后回到这里刷新并暂存。',
    markResolved: '冲突解决后请刷新，这里会重新显示可暂存状态。',
    stagedToggleOn: (path) => `暂存 ${path}`,
    stagedToggleOff: (path) => `取消暂存 ${path}`,
    refreshError: '无法刷新 Git 状态。',
    stageError: '无法更新暂存文件。',
    pullError: '无法拉取最新改动。',
    pushError: '无法推送改动。',
    commitError: '无法创建提交。',
    commitAllError: '无法提交所有改动。',
    commitSuccess: (hash, summary) => `已创建 ${hash}: ${summary}`,
    commitAllSuccess: (hash, summary) => `已提交全部改动 ${hash}: ${summary}`,
    pushSuccess: '推送成功。',
    analyzeChanges: '分析改动',
    commitNew: '提交新增',
    analyzing: '正在分析...',
    openFullGit: '古法 Git',
    closeFullGit: '关闭',
    commitNewEmptyTitle: '上次快照以来没有新增改动',
    commitNewEmptyCopy: '这里只会提交自上次打开 Git 以来新增或发生变化的文件。',
    analyzeChangesTooltip: '让 Agent 总结当前改动，并给出提交策略。',
    commitNewTooltip: '一键提交自上次 Git 快照以来新增或变化的文件。',
    syncTooltip: '先拉取远程改动，必要时尝试自动解决冲突，然后再推送。',
    openFullGitTooltip: '打开完整 Git 视图，手动勾选文件、查看 diff 和历史。',
    stageAll: '全选',
    unstageAll: '取消全选',
    discardChanges: '回退改动',
    discardAll: '全部回退',
    discardConfirmTitle: (count) =>
      count === 1 ? '回退这个文件的改动？' : `回退 ${count} 个文件的改动？`,
    discardConfirmCopy: '本地修改会恢复到最近一次提交，新文件会被删除。此操作无法撤销。',
    discardConfirm: '确认回退',
    discardCancel: '取消',
    discardError: '无法回退所选改动。',
    discardSuccess: (count) => `已回退 ${count} 个文件的改动。`,
    discardSelected: (count) => (count === 1 ? '回退改动' : `回退 ${count} 个文件的改动`),
    multiSelectTitle: (count) => `已选择 ${count} 个文件`,
    multiSelectCopy: '右键任意选中行即可批量回退这些文件的改动。',
    agentSuggestion: 'Agent 建议',
    executeStrategy: '执行策略',
    agentCommitAll: '全部提交',
    agentCommitPartial: '部分提交',
    cancelStrategy: '取消',
    loadMore: '加载更多',
    commitDiff: '查看差异',
    noUpstream: '尚未设置上游分支，将自动设置。',
    sync: '同步',
    syncing: '正在同步...',
    syncSuccess: '同步完成。',
    syncError: '同步失败。',
    syncConflictHandedOff: '检测到冲突，已打开新会话「解决合并冲突」接手处理。',
    syncConflictSessionTitle: '解决合并冲突',
    syncConflictNoSession: '检测到合并冲突，但无法打开会话处理，请手动解决后再同步。',
    syncConflictPending: '冲突解决会话仍在进行，请在该会话里完成解决、提交与推送。',
    syncStepPull: '正在拉取远程改动...',
    syncStepPush: '正在推送到远程...',
    syncStepConflict: '正在解决合并冲突...',
    syncConfirmCommitMessage: (count) => `检测到 ${count} 个本地文件与远端改动冲突，需要先提交这些文件才能同步。是否现在提交？`,
    syncConfirmCommitYes: '提交后同步',
    syncConfirmCommitNo: '取消',
    syncStepCommit: '正在提交本地改动...',
  },
  en: {
    failureDetails: 'Details',
    commitFailed: 'Commit failed',
    loading: 'Loading local changes...',
    refresh: 'Refresh',
    pull: 'Pull',
    push: 'Push',
    commitSelected: 'Commit selected',
    commitAll: 'Commit all',
    commitAllPlaceholder: 'Enter a message to commit all changes',
    summary: 'Summary',
    description: 'Description',
    branch: 'Current branch',
    repository: 'Current repository',
    actions: 'Repository actions',
    changesTab: 'Changes',
    historyTab: 'History',
    filterLabel: 'Filter changes',
    filterPlaceholder: 'Filter changed files',
    staged: 'Staged',
    unstaged: 'Unstaged',
    untracked: 'Untracked',
    conflicted: 'Conflicted',
    cleanTitle: 'Working tree clean',
    cleanCopy: 'No local changes are waiting to be committed.',
    noWorkspaceTitle: 'Set a workspace path first',
    noWorkspaceCopy: 'The Git tool needs an active workspace to inspect.',
    notRepoTitle: 'This workspace is not a Git repository',
    notRepoCopy: 'Run git init here or point the card at a checked-out repository.',
    lastCommit: 'Last commit',
    diffPreview: 'Diff preview',
    composeCommit: 'Compose commit',
    selectChangeTitle: 'Select a file',
    selectChangeCopy: 'Choose a changed file to inspect its patch.',
    noMatchesTitle: 'No matching files',
    noMatchesCopy: 'Try a shorter filter or clear it.',
    noDiffTitle: 'No inline diff available',
    noDiffCopy: 'This file can still be staged and committed, but no text diff was produced.',
    noHistoryTitle: 'No history yet',
    noHistoryCopy: 'Create the first commit to see it here.',
    changedFiles: (count) => `${count} changed file${count === 1 ? '' : 's'}`,
    totalAddRemove: (added, removed) => `+${added} / -${removed}`,
    moreFiles: (count) => `${count} more file${count === 1 ? '' : 's'}...`,
    ahead: (count) => `Ahead ${count}`,
    behind: (count) => `Behind ${count}`,
    commitPlaceholder: 'Write a short summary',
    descriptionPlaceholder: 'Optional details for the body of the commit message.',
    resolveConflicts:
      'Merge conflicts are blocking commits. Resolve the files in your editor, then refresh and stage them here.',
    markResolved: 'Refresh after resolving conflicts to stage the files here.',
    stagedToggleOn: (path) => `Stage ${path}`,
    stagedToggleOff: (path) => `Unstage ${path}`,
    refreshError: 'Unable to refresh the Git status.',
    stageError: 'Unable to update the staged files.',
    pullError: 'Unable to pull the latest changes.',
    pushError: 'Unable to push changes.',
    commitError: 'Unable to create the commit.',
    commitAllError: 'Unable to commit all changes.',
    commitSuccess: (hash, summary) => `Created ${hash}: ${summary}`,
    commitAllSuccess: (hash, summary) => `Committed all changes ${hash}: ${summary}`,
    pushSuccess: 'Pushed successfully.',
    analyzeChanges: 'Analyze changes',
    commitNew: 'Commit new',
    analyzing: 'Analyzing...',
    openFullGit: 'Full Git',
    closeFullGit: 'Close',
    commitNewEmptyTitle: 'No changes since the last Git snapshot',
    commitNewEmptyCopy: 'This flow only commits files that changed since the last time Git was opened here.',
    analyzeChangesTooltip: 'Ask the agent to review the current changes and suggest commit strategies.',
    commitNewTooltip: 'One-click commit files changed since the last Git snapshot.',
    syncTooltip: 'Pull remote changes, resolve conflicts when needed, then push.',
    openFullGitTooltip: 'Open the full Git view for diffs, history, and manual staging.',
    stageAll: 'Select all',
    unstageAll: 'Deselect all',
    discardChanges: 'Discard changes',
    discardAll: 'Discard all',
    discardConfirmTitle: (count) =>
      count === 1 ? 'Discard changes to this file?' : `Discard changes to ${count} files?`,
    discardConfirmCopy:
      'Local edits are restored to the last commit and new files are deleted. This cannot be undone.',
    discardConfirm: 'Discard',
    discardCancel: 'Cancel',
    discardError: 'Unable to discard the selected changes.',
    discardSuccess: (count) => `Discarded changes to ${count} file${count === 1 ? '' : 's'}.`,
    discardSelected: (count) =>
      count === 1 ? 'Discard changes' : `Discard changes to ${count} files`,
    multiSelectTitle: (count) => `${count} files selected`,
    multiSelectCopy: 'Right-click any selected row to discard these files together.',
    agentSuggestion: 'Agent suggestion',
    executeStrategy: 'Execute strategy',
    agentCommitAll: 'Commit all',
    agentCommitPartial: 'Partial commit',
    cancelStrategy: 'Cancel',
    loadMore: 'Load more',
    commitDiff: 'View diff',
    noUpstream: 'No upstream branch set; will configure automatically.',
    sync: 'Sync',
    syncing: 'Syncing...',
    syncSuccess: 'Sync complete.',
    syncError: 'Sync failed.',
    syncConflictHandedOff: 'Conflicts detected. Opened a new "Resolve merge conflicts" session to handle them.',
    syncConflictSessionTitle: 'Resolve merge conflicts',
    syncConflictNoSession: 'Merge conflicts detected, but no session could be opened. Resolve them manually, then sync again.',
    syncConflictPending: 'The conflict session is still open. Finish resolving, committing and pushing there.',
    syncStepPull: 'Pulling remote changes...',
    syncStepPush: 'Pushing to remote...',
    syncStepConflict: 'Resolving merge conflicts...',
    syncConfirmCommitMessage: (count) => `${count} local file(s) conflict with incoming remote changes. Commit them before syncing?`,
    syncConfirmCommitYes: 'Commit & sync',
    syncConfirmCommitNo: 'Cancel',
    syncStepCommit: 'Committing conflicting files...',
  },
}

export const getGitLocaleText = (language: AppLanguage) =>
  gitLocaleTextByLanguage[normalizeLanguage(language)]

export const getProviderLabel = (_language: AppLanguage, provider: Provider) =>
  provider === 'claude' ? 'Claude' : provider === 'gemini' ? 'Gemini' : 'Codex'

export const getWorkspaceTitle = (language: AppLanguage, index: number) =>
  language === 'en' ? `Workspace ${index}` : `工作区 ${index}`

export const getDuplicateColumnTitle = (language: AppLanguage, title: string) =>
  language === 'en' ? `${title} Copy` : `${title} 副本`

export const getForkConversationTitle = (language: AppLanguage, title: string) =>
  language === 'en' ? `${title} (fork)` : `${title} (分叉)`

export const getIndexedChatTitle = (language: AppLanguage, index: number) =>
  language === 'en' ? `Question ${index}` : `问题${index}`

// 症状：CPU 吃紧时在流式输出中切 tab，主线程一次阻塞 1374ms（空闲同操作 659ms）。
// 根因：2026-08-11 的 CDP profile 栈顶实测 formatMessageHoverTimestamp 186ms +
//   formatLocalizedTime 100ms —— 这两个函数原先每次调用都 `new Intl.DateTimeFormat`，
//   而 MessageBubble.tsx 每个气泡要调三次（hover 内部又调一次 time），切一次 tab
//   挂 271 个气泡就是 813 次构造。Intl 构造要现加载 locale 数据，比 format() 贵几十倍。
// 为什么不能换写法：格式化结果必须逐字符不变（tests/i18n-datetime-format-caching.test.ts
//   拿未缓存的实现做逐样本比对守着），所以只能缓存实例，不能手写字符串拼接绕过 Intl。
const dateTimeFormatCache = new Map<string, Intl.DateTimeFormat>()

const getDateTimeFormat = (locale: string, options: Intl.DateTimeFormatOptions) => {
  // locale 只有 zh-CN / en 两种，options 是模块内写死的字面量，键的基数是常数级，
  // 不会无界增长，所以不需要 LRU。
  const key = `${locale}|${JSON.stringify(options)}`
  const cached = dateTimeFormatCache.get(key)
  if (cached) {
    return cached
  }

  const created = new Intl.DateTimeFormat(locale, options)
  dateTimeFormatCache.set(key, created)
  return created
}

const localizedTimeOptions: Intl.DateTimeFormatOptions = {
  hour: '2-digit',
  minute: '2-digit',
}

const localizedDateTimeOptions: Intl.DateTimeFormatOptions = {
  month: 'short',
  day: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
}

export const formatLocalizedTime = (language: AppLanguage, value: string) =>
  getDateTimeFormat(normalizeLanguage(language), localizedTimeOptions).format(new Date(value))

export const formatLocalizedDateTime = (language: AppLanguage, value: string) =>
  getDateTimeFormat(normalizeLanguage(language), localizedDateTimeOptions).format(new Date(value))

export const formatMessageHoverTimestamp = (
  language: AppLanguage,
  value: string,
  now: Date = new Date(),
) => {
  const time = formatLocalizedTime(language, value)
  const created = new Date(value)
  const startOfDay = (date: Date) =>
    new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime()
  const dayDiff = Math.round((startOfDay(now) - startOfDay(created)) / 86_400_000)

  // 按日历日（而非 24 小时差）区分今天/昨天；未来或无效差值不加前缀。
  if (!Number.isFinite(dayDiff) || dayDiff <= 0) {
    return time
  }

  if (dayDiff === 1) {
    return language === 'en' ? `Yesterday ${time}` : `昨天 ${time}`
  }

  return language === 'en' ? `${dayDiff} days ago ${time}` : `${dayDiff}天前 ${time}`
}

export const getSlashCommandSourceLabel = (
  language: AppLanguage,
  source: SlashCommandSource,
) => {
  const text = getLocaleText(language)
  if (source === 'skill') {
    return text.skillBadge
  }

  return source === 'native' ? text.nativeBadge : text.appBadge
}

export const getMessageLabel = (language: AppLanguage, message: ChatMessage) => {
  const text = getLocaleText(language)

  if (message.meta?.kind === 'log') {
    if (message.meta.driver === 'light') return text.logWithProvider(localLightText[language === 'en' ? 'en' : 'zh'].driver)
    const provider = message.meta.provider as Provider | undefined
    return provider ? text.logWithProvider(getProviderLabel(language, provider)) : text.log
  }

  if (message.role === 'user') {
    return text.you
  }

  if (message.role === 'assistant') {
    const provider = message.meta?.provider as Provider | undefined
    return provider ? getProviderLabel(language, provider) : text.assistant
  }

  return text.system
}

export function getAccountText(language: AppLanguage, label: string, name: string) {
  const en = language === 'en'
  const messages = en ? {
    missing: 'Install ' + label + ' CLI in Settings first.',
    timeout: 'Sign-in timed out. Try again.',
    failed: 'Sign-in failed. Check your connection and retry.',
    unsupported: 'Update ' + label + ' CLI in Settings to sign in.',
  } : {
    missing: '请先在设置里安装 ' + label + ' CLI。',
    timeout: '登录超时，请重试。',
    failed: '登录没完成，请检查网络后重试。',
    unsupported: '请先在设置里更新 ' + label + ' CLI。',
  }
  const text = {
    unavailable: en ? 'Could not check sign-in' : '无法确认登录状态',
    pending: en ? 'Finish in your browser' : '请在浏览器中确认',
    checking: en ? 'Checking…' : '正在检查…',
    active: en ? 'In use' : '已启用',
    signed: en ? 'Signed in' : '已登录',
    apiKey: en ? 'CLI uses an API key' : '本机使用 API key',
    unknown: en ? 'Unknown status' : '无法读取登录状态',
    unsigned: en ? 'Not signed in' : '未登录',
    confirm: en ? 'Signing in replaces the local Codex CLI credentials. API keys saved in Chill Vibe will not change. Continue?' : '登录会替换本机 Codex 的登录凭据（包括 API key）。Chill Vibe 里保存的接口密钥不会变。继续登录？',
    open: en ? 'Open sign-in page' : '打开登录页',
    cancel: en ? 'Cancel' : '取消',
    settings: en ? 'Open settings' : '去设置',
    enable: en ? 'Use account' : '启用账号',
    verify: en ? 'Verify again' : '重新验证',
    again: en ? 'Sign in again' : '重新登录',
    signIn: en ? 'Sign in with ' + name : '用 ' + name + ' 登录',
    linkError: en ? 'Could not open browser' : '无法打开浏览器，请检查默认浏览器设置。',
  }
  return { messages, text }
}

type ArchiveReport = { keptOpen: number; docks: number; closed: number; skipped: number; failed: boolean }
export const scheduleFormCopy = {
  'zh-CN': {
    prompt: '任务指令',
    repeat: '重复日期',
    weekends: '周末',
    runTimes: '执行时间',
    addTime: '添加时间',
    runAt: (index: number) => `执行时间 ${index}`,
    remove: (time: string) => `移除 ${time}`,
    duplicate: '时间重复了，请修改或移除。',
    options: '执行选项',
    selectDays: '请选择日期',
    runs: (count: number, daily: boolean) => `${daily ? '每天' : '每周'} ${count} 次`,
    launchLimit: (limit: number) => `Windows 自动启动最多支持 ${limit} 种时间和截止日期组合。请减少时间或关闭自动启动。`,
  },
  en: {
    prompt: 'What should the agent do?',
    repeat: 'Repeat',
    weekends: 'Weekends',
    runTimes: 'Run times',
    addTime: 'Add time',
    runAt: (index: number) => `Run at ${index}`,
    remove: (time: string) => `Remove ${time}`,
    duplicate: 'Change or remove duplicate times.',
    options: 'Run options',
    selectDays: 'Select days',
    runs: (count: number, daily: boolean) => `${count} ${count === 1 ? 'run' : 'runs'}/${daily ? 'day' : 'week'}`,
    launchLimit: (limit: number) => `Windows auto-launch supports up to ${limit} distinct combinations of time and end date. Remove a time or turn off auto-launch.`,
  },
} as const

export const delegationCopy = {
  'zh-CN': { title: '子智能体', wait: '等待结果', delegate: '派发任务' },
  en: { title: 'Sub-agents', wait: 'Wait for results', delegate: 'Delegate tasks' },
} as const

export const projectSettingsCopy = {
  'zh-CN': {
    title: '项目设置',
    general: '常规',
    scheduled: '计划任务',
    defaultProfiles: '默认接口',
    defaultProfileSuffix: ' 默认接口',
    followGlobal: '跟随全局',
    unavailable: '接口已失效，请重新选择',
    hint: '新会话和计划任务使用所选接口。已有对话保留原接口。',
    addProfile: '请先在「接口」页添加账号或 API。',
    preferences: '会话偏好',
    confirmFast: '为本项目开启快速模式？用量和费用可能大幅增加。',
    precedence: '单个会话另有设置时，以会话设置为准。',
    open: '项目设置 · 计划任务与默认接口',
  },
  en: {
    title: 'Project settings',
    general: 'General',
    scheduled: 'Scheduled tasks',
    defaultProfiles: 'Default profiles',
    defaultProfileSuffix: ' default profile',
    followGlobal: 'Follow global',
    unavailable: 'Unavailable · choose again',
    hint: 'Applies to new chats and scheduled runs. Existing chats keep their profiles.',
    addProfile: 'Add an account or API profile under Routing first.',
    preferences: 'Chat preferences',
    confirmFast: 'Enable fast mode for this project? Usage and costs may increase significantly.',
    precedence: 'Individual chat settings take precedence.',
    open: 'Project settings · Scheduled tasks and default profiles',
  },
} as const

export const providerAccountCopy = {
  'zh-CN': {
    hint: '每个项目都可以单独选择账号。',
    active: '全局默认',
    local: '本机账号',
    manage: '管理',
    count: (n: number) => '已登录 ' + n + ' 个账号',
    unknown: '部分状态未知',
    setDefault: '设为全局',
    add: (name: string) => '添加 ' + name + ' 账号',
    remaining: '剩余额度',
    geminiCheckUsage: '在对应账号下查额度',
    geminiUsageHint: '在对应账号的 Gemini CLI 中输入 /stats model 查看额度',
    geminiUpgrade: '请更新 Gemini CLI 后再使用独立账号。',
    unavailable: (name: string) => name + ' 账号不可用。请在接口页重新登录，或为这张卡选择其他接口。',
  },
  en: {
    hint: 'Choose accounts for each project in project settings.',
    active: 'Global default',
    local: 'Local account',
    manage: 'Manage',
    count: (n: number) => n + (n === 1 ? ' account signed in' : ' accounts signed in'),
    unknown: 'Some statuses unknown',
    setDefault: 'Set as default',
    add: (name: string) => 'Add ' + name + ' account',
    remaining: 'Remaining',
    geminiCheckUsage: 'In the matching account, run',
    geminiUsageHint: 'Check limits in Gemini CLI with /stats model',
    geminiUpgrade: 'Update Gemini CLI to use separate accounts.',
    unavailable: (name: string) => name + ' account unavailable. Sign in again or choose a different account.',
  },
} as const

export const autoUrgeSettingsCopy = {
  label: { 'zh-CN': '自动鞭策', en: 'Auto urge' },
  hint: { 'zh-CN': '任务没完成时，按条件提醒 AI 继续。', en: 'Prompt the agent to continue until the task is complete.' },
} as const

export const reflectionCopy = {
  'zh-CN': {
    label: '常用消息',
    modes: ['关闭', '手动', '自动'],
    action: '反思',
    hint: '手动时，点回答下方的消息名发送。自动时，每轮答完只发送选中的一条。',
    models: '匹配模型 · ',
    edit: '管理常用消息',
    title: '常用消息',
    description: '名称会显示在回答下方。模型名包含关键字时才能发送，大小写不限。',
    prompt: '消息内容',
    placeholder: '输入要发送的消息',
    defaultPrompt: '请换个角度重新看刚才的成果。即使满足了字面要求，用户实际用起来最可能不满意哪里？有没有更简单、效果明显更好的做法？在原任务和授权范围内，值得改的地方直接改好并验证。没有值得改的地方就简短说明，不要为了反思而改动。',
    notice: '已发送反思消息',
    sendMode: '发送方式',
    sent: (name: string) => `已发送「${name}」`,
    sectionHint: '在普通会话答完后，手动选择或自动发送一条消息。',
    section: '常用消息',
    name: '消息名称',
    auto: '自动时发送',
    add: '新增消息',
    duplicate: '消息名称重复，请换个名字。',
    save: '保存',
    empty: '还没有常用消息',
  },
  en: {
    label: 'Quick messages',
    modes: ['Off', 'Manual', 'Auto'],
    action: 'Reflect',
    hint: 'Click a message below the reply in Manual mode. Auto sends only the selected message once per turn.',
    models: 'Matching models · ',
    edit: 'Manage quick messages',
    title: 'Quick messages',
    description: 'Names appear below replies. The model name must contain the keyword, ignoring case.',
    prompt: 'Message',
    placeholder: 'Enter a message',
    defaultPrompt: 'Review your last result from the user’s perspective. Even if it meets the stated requirements, what might disappoint them in practice? Is there a simpler, materially better approach? Make and verify worthwhile improvements within the original scope and permissions. Otherwise briefly say why no change is needed.',
    notice: 'Reflection prompt sent',
    sendMode: 'Send mode',
    sent: (name: string) => `Sent “${name}”`,
    sectionHint: 'Choose a follow-up after a reply or send one automatically in regular chats.',
    section: 'Quick messages',
    name: 'Message name',
    auto: 'In Auto mode',
    add: 'Add message',
    duplicate: 'Choose a different name for each message.',
    save: 'Save',
    empty: 'No quick messages yet',
  },
} as const

export const archiveCopy = {
  'zh-CN': {
    enable: '自动归档闲置会话',
    policy: '自动检查保留当前标签、固定会话、运行中或定时任务、看板和挂起分区。已关闭会话已单独保存。',
    drafts: '也归档未读或带草稿的会话（恢复草稿和附件，不自动发送）',
    now: '立即归档',
    preview: '预览待归档会话',
    archiveDocks: '归档挂起分区',
    archived: '已归档',
    hourly: '已开启，每小时自动检查一次。',
    empty: '暂无可归档会话',
    restoreHint: '在「已归档」查看内容或恢复分区。单个会话可从项目的「会话历史」恢复。',
    dockHint: '勾选的分区将从顶栏移出，连同布局、看板、未读和草稿一起保存。只执行这一次，可整区恢复。',
    safety: '每个项目保留最近 20 个会话，只归档闲置超过 7 天的会话。先备份再收起，不删除聊天内容。',
    includeHint: '确认后，也会归档未读和草稿。草稿不会发送。',
    confirmHint: '确认后开启每小时自动归档，默认保留未读和草稿。',
    selectAll: '全选可归档的挂起分区',
    cardsLastUsed: (count: number) => `${count} 张卡片 · 上次使用`,
    protectedItem: ' · 运行中、有任务关联或需保留工作区',
    additional: '此外将归档以下闲置会话',
    untitled: '未命名会话',
    lastUsed: '上次使用',
    unread: ' · 未读',
    draft: ' · 有草稿',
    done: '完成',
    review: '查看已归档',
    cancel: '取消',
    confirm: '确认并立即归档',
    enableOnly: '确认开启',
    enableNow: '开启并立即归档',
    readingDock: '正在读取分区…',
    dockUnavailable: '无法读取分区，归档仍保留。',
    lastMessage: '最后消息',
    messages: (count: number) => `${count} 条消息`,
    archivedAt: '归档时间',
    untitledCard: '未命名卡片',
    dockRead: '点击卡片只读查看。恢复会将整个分区放回顶栏，不发送草稿。',
    closedRead: '已关闭的会话已单独保存，不重复归档。点击只读查看，继续聊天请从项目的「会话历史」恢复。',
    organize: '整理顶栏挂起分区',
    loading: '正在读取…',
    partial: '仅显示可读取的部分消息。',
    earlier: '显示更早的消息',
    noText: '没有可显示的文字消息。',
    you: '我',
    system: '系统',
    workspace: '挂起分区 · ',
    loadingArchives: '正在读取归档…',
    partialList: '无法加载完整列表，仅显示可用记录。',
    noArchives: '暂无归档记录。',
    automatic: '自动归档 · ',
    manual: '手动归档 · ',
    closed: '已关闭 · ',
    more: '查看更多',
    back: '返回列表',
    cleanupFailed: '分区已恢复到顶栏，但未能清理归档。',
    restored: '已恢复到顶栏。',
    conflict: '分区或卡片已存在，未覆盖。',
    saveFailed: '分区已打开，但保存失败。原归档已保留。',
    restore: '恢复到顶栏',
    close: '关闭',
    deleteEntry: '永久删除',
    confirmDelete: (title: string) => `永久删除「${title}」？\n\n这条记录将从 Chill Vibe 的会话历史和归档中删除，无法恢复。项目文件和外部工具的记录不受影响。`,
    deleting: '正在删除…',
    deleted: '会话记录已删除。',
    deleteFailed: '删除失败，请重试。',
    archiving: '正在归档…',
    success: '已归档。勾选「包含归档对话」可查看。',
    failure: '归档失败，原会话已保留。',
    include: '包含归档对话',
    retry: '历史加载失败，点击重试',
    older: '查找更早的会话',
    unknown: '未知',
    colon: '：',
    dismiss: '知道了',
    load: '会话恢复失败，原记录未清理。请确认项目仍打开后重试。',
    save: '会话已打开，但保存失败。原归档已保留，请勿关闭当前标签。',
    cleanup: '会话已保存，但归档清理未完成。请继续使用已打开的会话，无需重复恢复。',
    section: '自动归档',
    hint: '每个项目保留最近使用的 20 个会话。更早的会话闲置超过 7 天后，先备份再收起，可从「会话历史」恢复。',
    filters: ['全部', '已关闭及手动归档', '自动归档', '已归档分区'],
    summary: (report: ArchiveReport) =>
      `已归档 ${report.docks ? report.docks + ' 个分区、' : ''}${report.closed} 个会话，跳过 ${report.skipped} 个。${report.keptOpen ? report.keptOpen + ' 个会话在保存时有变动，已保留打开的标签。' : ''}${report.failed ? '备份失败，未完成的项目仍保留。' : report.skipped ? '已变动、过大或记录不完整的项目仍保留。' : ''}`,
    progress: (count: number) => `正在备份并归档… ${count}`,
    latest: (title: string, time: string) => `最近归档：${title} · ${time}`,
    selection: (count: number, cards: number, chats: number) =>
      `已选 ${count} 个分区（${cards} 张卡片）${chats ? '，另有 ' + chats + ' 个闲置会话' : ''}`,
    confirmChats: (count: number) => `确认归档这 ${count} 个会话？`,
  },
  en: {
    enable: 'Auto-archive idle chats',
    policy: 'Automatic checks skip active and pinned tabs, running or scheduled jobs, boards and docked workspaces. Closed chats are stored separately.',
    drafts: 'Include unread chats and drafts (restore drafts and attachments without sending)',
    now: 'Archive now',
    preview: 'Preview eligible chats',
    archiveDocks: 'Archive docked workspaces',
    archived: 'Archived',
    hourly: 'Enabled. Checks automatically every hour.',
    empty: 'No eligible chats',
    restoreHint: 'Review or restore workspaces in Archived. Restore chats from Session History.',
    dockHint: 'Selected workspaces leave the top bar. Layouts, boards, unread chats and drafts are saved together. One time only.',
    safety: 'Keep the 20 most recent chats per project. Only chats idle for over 7 days are archived. Backups are saved first.',
    includeHint: 'Also include unread chats and drafts. Drafts will not be sent.',
    confirmHint: 'Confirm to enable hourly auto-archive. Unread chats and drafts stay open by default.',
    selectAll: 'Select all eligible docked workspaces',
    cardsLastUsed: (count: number) => `${count} ${count === 1 ? 'card' : 'cards'} · Last used`,
    protectedItem: ' · Active, linked or required workspace',
    additional: 'Also archive these idle chats',
    untitled: 'Untitled chat',
    lastUsed: 'Last used',
    unread: ' · Unread',
    draft: ' · Draft',
    done: 'Done',
    review: 'View archived chats',
    cancel: 'Cancel',
    confirm: 'Confirm and archive',
    enableOnly: 'Enable',
    enableNow: 'Enable and archive now',
    readingDock: 'Loading workspace…',
    dockUnavailable: 'Cannot read workspace. Archive retained.',
    lastMessage: 'Last message',
    messages: (count: number) => `${count} ${count === 1 ? 'message' : 'messages'}`,
    archivedAt: 'Archived',
    untitledCard: 'Untitled card',
    dockRead: 'Read only. Restore returns the workspace to the top bar without sending drafts.',
    closedRead: 'Closed chats are already stored separately. Read here, or resume from Session History.',
    organize: 'Organize docked workspaces',
    loading: 'Loading…',
    partial: 'Only a partial transcript is available.',
    earlier: 'Show earlier messages',
    noText: 'No text messages available.',
    you: 'You',
    system: 'System',
    workspace: 'Workspace · ',
    loadingArchives: 'Loading archives…',
    partialList: 'Could only load partial results.',
    noArchives: 'No archives yet.',
    automatic: 'Automatic · ',
    manual: 'Manual · ',
    closed: 'Closed · ',
    more: 'Show more',
    back: 'Back to list',
    cleanupFailed: 'Workspace restored, but archive cleanup failed.',
    restored: 'Restored to the top bar.',
    conflict: 'Workspace or card already exists. Nothing overwritten.',
    saveFailed: 'Workspace opened but could not be saved. Archive retained.',
    restore: 'Restore to top bar',
    close: 'Close',
    deleteEntry: 'Delete permanently',
    confirmDelete: (title: string) => `Permanently delete “${title}”?\n\nThis removes the chat from Chill Vibe history and archives. This cannot be undone. Project files and external tools’ records are unaffected.`,
    deleting: 'Deleting…',
    deleted: 'Chat deleted.',
    deleteFailed: 'Could not delete this chat. Try again.',
    archiving: 'Archiving…',
    success: 'Archived. Select “Include archived chats” to view it.',
    failure: 'Archive failed. The original chat was retained.',
    include: 'Include archived chats',
    retry: 'Could not load history. Retry',
    older: 'Find older chats',
    unknown: 'Unknown',
    colon: ': ',
    dismiss: 'Dismiss',
    load: 'Could not restore the chat. The original was not removed. Check the workspace and try again.',
    save: 'Chat opened but could not be saved. Archive retained. Keep this tab open.',
    cleanup: 'Chat saved, but archive cleanup did not finish. Use the open tab instead of restoring again.',
    section: 'Auto-archive',
    hint: 'Keep the 20 most recent chats per project. Back up older chats idle for over 7 days before closing them. Restore via Session History.',
    filters: ['All', 'Closed & manual', 'Automatic', 'Workspaces'],
    summary: (report: ArchiveReport) =>
      `Archived ${report.docks} workspaces, ${report.closed} chats, skipped ${report.skipped}. ${report.keptOpen ? report.keptOpen + ' changed chats remain open. ' : ''}${report.failed ? 'Backup failed. Remaining items stay open.' : ''}`,
    progress: (count: number) => `Backing up and archiving… ${count}`,
    latest: (title: string, time: string) => `Last archived: ${title} · ${time}`,
    selection: (count: number, cards: number, chats: number) => `${count} workspaces (${cards} cards) + ${chats} idle chats`,
    confirmChats: (count: number) => `Archive these ${count} chats?`,
  },
} as const

const engineMessages = {
  en: {
    setup: 'Set up Pi…',
    native: 'Native',
    engine: 'Agent engine',
    hint: 'Only this card changes. Pi can use your Codex login, an API profile or a local model. Pi Chat uses Chat Completions. Install Pi in Settings → CLI compatibility.',
    install: 'Install Pi',
    optional: 'Pi (optional)',
    usage: ' Pi counts tokens separately, without pricing.',
    args: 'args',
    skill: 'skill',
    newSession: ': your next message starts a new session with chat history. Switch back to resume the original.',
    resume: ': your next message resumes the earlier session with updates since you left.',
    exited: 'Pi exited before completion',
    continuePrompt: 'Please continue.',
    thinking: 'Pi uses thinking level: ',
    binding: 'Pi session belongs to another account, endpoint or key. Restore the original profile or start a new card.',
    rpc: 'Pi returned an invalid or incomplete RPC response.',
    timeout: 'Pi did not answer the startup handshake.',
    history: 'Pi history is unavailable in this workspace.',
    file: 'The Pi session file is missing.',
    busy: 'Pi session is busy. Try again shortly.',
    match: 'A matching Pi session is required.',
    sandbox: 'This sandbox requires the native CLI.',
    select: 'Select a specific model and a valid profile for Pi.',
    missing: (pinned: string) => 'Install Pi ' + pinned + ' in Settings → CLI compatibility (Node.js 22.19+).',
    empty: 'Pi returned no complete answer.',
    interrupted: 'Pi was interrupted.',
    invalidProfile: 'The selected profile or local model is unavailable. Check the routing settings for this card.',
    memberHistory: 'Pi session file is missing. The original account cannot be verified. Start a new card.',
    memberLogin: 'Pi could not use your Codex login. Check that Codex is installed and sign in with ChatGPT again.',
    memberChat: 'To use your Codex subscription, switch the engine from Pi Chat to Pi.',
    memberNative: 'To use this subscription, switch the engine to Native.',
    wav: 'Pi does not accept WAV. Use native GPT-6.3 Astra.',
    switchBack: 'Switch back to Pi to continue this session.',
    oldThread: 'Unable to restore the original model instructions for this old thread. A new chat uses the CLI defaults.',
  },
  zh: {
    setup: '安装 Pi…',
    native: '原生',
    engine: '执行引擎',
    hint: '只改这张卡。Pi 可沿用 Codex 会员登录，也可用 API 接口或本地模型。Pi Chat 走 Chat Completions。可在设置 → CLI 兼容版本安装 Pi。',
    install: '安装 Pi',
    optional: 'Pi（可选）',
    usage: ' Pi 单独统计 Token，不估算费用。',
    args: '参数',
    skill: '技能',
    newSession: '：下条消息会带上聊天记录开启新会话，切回可继续原会话。',
    resume: '：下条消息会接回原会话，并补上期间的新消息。',
    exited: 'Pi 在回合结束前退出',
    continuePrompt: '请继续。',
    thinking: 'Pi 实际思考档位：',
    binding: '这条 Pi 会话属于其他账号、接口或密钥，请恢复原配置或新建卡片。',
    rpc: 'Pi 返回了无效或不完整的 RPC 响应。',
    timeout: 'Pi 启动或接收消息超时。',
    history: '此工作区无法读取原 Pi 会话。',
    file: '找不到 Pi 会话文件。',
    busy: 'Pi 会话尚未结束，请稍后再试。',
    match: '没有可用的同一引擎 Pi 会话。',
    sandbox: '当前沙箱策略需要原生引擎。',
    select: '请为 Pi 选择具体模型和有效接口。',
    missing: (pinned: string) => '请在设置的「CLI 兼容版本」安装 Pi ' + pinned + '（需要 Node.js 22.19 以上）。',
    empty: 'Pi 未返回完整答复。',
    interrupted: 'Pi 已中断。',
    invalidProfile: '当前接口或本地模型不可用，请检查这张卡的接口配置。',
    memberHistory: '找不到 Pi 会话文件，无法核对原账号。请新建卡片。',
    memberLogin: 'Pi 无法使用当前 Codex 登录。请确认已安装 Codex，并用 ChatGPT 账号重新登录。',
    memberChat: '要用 Codex 会员，请将执行引擎从 Pi Chat 切换到 Pi。',
    memberNative: '要用这家服务的会员账号，请将执行引擎切回原生。',
    wav: 'Pi 不接收 WAV，请改用原生 GPT-6.3 Astra。',
    switchBack: '请切回 Pi 继续此会话。',
    oldThread: '这条旧会话无法核实原生指令，已保留原记录。新会话会使用 CLI 默认指令。',
  },
} as const

export const engineText = (en: boolean) => en ? engineMessages.en : engineMessages.zh

export const localLightText = {
  en: {
    driver: 'Chill Vibe · Lightweight',
    budget: 'Context budget (tokens)',
    auto: 'Auto · Follow model',
    full: 'When context fills up',
    summary: 'Summarize older messages and continue',
    trim: 'Drop older messages first',
    info: 'Auto uses the loaded model’s window first. The model can drop individual messages. Your chat stays intact. Supports text and read-only project files.',
    network: ' Allow Bing searches and public HTTPS pages',
    privacy: 'Search terms go to Bing. If a proxy returns a synthetic IP, Google Public DNS resolves the domain.',
    continuePrompt: 'Please continue.',
    endpoint: 'Requires /v1/chat/completions.',
    missing: 'Local model unavailable. Select another model.',
    native: 'Select the lightweight model on a native text card.',
    unavailable: 'Local model unavailable.',
    changed: 'Local model unavailable. Select another model.',
    select: 'Re-select the local model.',
    stopped: 'Lightweight CLI stopped.',
    thinking: 'Server controls thinking.',
    fallback: 'Using text tool protocol.',
    key: 'Check the API key.',
    access: 'Check model access.',
    model: 'Check the model name and endpoint.',
    busy: 'Server busy. Try again later.',
    window: 'Context budget: ',
    unknown: 'Window unknown. Adapting to the server response.',
    shorten: 'Shorten the prompt or increase the context budget.',
    textOnly: 'There is only enough space for a text reply. Tools are off for this turn.',
    results: 'Tool results exceed the context budget.',
    summarized: 'Summarized older messages.',
    noSummary: 'Summary unavailable. Trimming history.',
    trimmed: 'Trimmed older messages.',
    retry: 'Server context full. Retrying with a smaller budget.',
    limit: 'Output limit reached.',
    repeated: 'The model repeated a tool request. Asking for an answer from existing results.',
    noAnswer: 'The model kept requesting tools without answering.',
    tool: 'Tool · ',
    steps: 'Completed 16 tool rounds. Asking for an answer from existing results.',
    failure: 'Check the local service and Chat Completions endpoint.',
    keyNote: 'Leave the key blank if your server does not require one.',
    'Incomplete model stream': 'Incomplete model stream',
    'Model stream error': 'Model stream error',
    'Incomplete tool call': 'Incomplete tool call',
    'Empty model response': 'Empty model response',
    'context overflow': 'context overflow'
  },
  zh: {
    driver: 'Chill Vibe 轻量驱动',
    budget: '上下文预算（token）',
    auto: '自动跟随模型',
    full: '上下文快满时',
    summary: '让模型总结旧消息后继续',
    trim: '优先裁掉旧消息',
    info: '自动模式优先使用模型实际加载的窗口。模型也能主动裁剪单条消息，聊天记录会保留。支持文字对话和只读查阅项目文件。',
    network: ' 允许用必应搜索和读取公开 HTTPS 网页',
    privacy: '搜索词会发给必应。代理返回虚拟地址时，会通过 Google 公共 DNS 查询域名。',
    continuePrompt: '请继续。',
    endpoint: '接口需支持 /v1/chat/completions。',
    missing: '找不到本地模型，请重新选择模型。',
    native: '请用原生引擎选择轻量模型，并移除附件。',
    unavailable: '本地模型配置已变化，请重新选择。',
    changed: '本地模型配置已变化，请重新选择模型。',
    select: '请重新选择本地模型。',
    stopped: '轻量驱动已停止。',
    thinking: '服务不支持关闭思考，已沿用服务端设置。',
    fallback: '模型不支持原生工具，已使用文本调用。',
    key: '请检查本地模型的接口密钥。',
    access: '请检查该接口是否允许访问这个模型。',
    model: '请检查模型名和接口地址，确认服务已加载该模型。',
    busy: '服务繁忙，请稍后再试。',
    window: '上下文预算：',
    unknown: '服务未提供窗口大小，将按请求内容和服务反馈调整。',
    shorten: '当前问题和系统提示太长，请缩短内容或调高上下文预算。',
    textOnly: '剩余上下文只够文字回答，本轮已关闭工具。',
    results: '工具结果超过上下文预算，请增加预算。',
    summarized: '已总结旧消息，继续处理。',
    noSummary: '摘要失败，改为裁剪旧消息。',
    trimmed: '已裁剪旧消息。',
    retry: '服务端窗口已满，缩减请求后重试。',
    limit: '已达到输出上限。',
    repeated: '模型重复调用了同一工具，正让它根据已有结果回答。',
    noAnswer: '模型仍在请求工具，未能给出回答。',
    tool: '工具 · ',
    steps: '已完成 16 轮工具调用，正让模型根据已有结果回答。',
    failure: '无法连接或解析模型回复，请检查服务和接口地址。',
    keyNote: '本地服务不需要密钥时可留空。',
    'Incomplete model stream': '模型回复中断，已保留收到的内容。',
    'Model stream error': '模型服务在生成过程中报错。',
    'Incomplete tool call': '模型没有完整返回工具指令，已停止执行。',
    'Empty model response': '模型未返回正文，请检查思考设置和上下文预算。',
    'context overflow': '服务端窗口不足，请缩短当前消息或检查模型配置。'
  }
} as const

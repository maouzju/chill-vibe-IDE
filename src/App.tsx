import { useIdleUpdate } from './use-idle-update'
import { hasUnsavedCachedText } from './components/text-editor-model-cache'
import { useAppUpdate } from './use-app-update'
import { archiveCopy, reflectionCopy } from '../shared/i18n'
import { applyClaudeAgentStatusPush } from '../shared/claude-agent-push'
import { SetupHelp } from './components/SetupHelp'
import { CLI_MISSING_EVENT, dispatchCliMissing, getCliMissingCopy, shouldPromptCliMissing, type CliMissingEventDetail } from './cli-missing-prompt'
import {
  OPEN_SETTINGS_EVENT,
  PICK_WORKSPACE_EVENT,
  type OpenSettingsTarget,
  type PickWorkspaceEventDetail,
} from './onboarding-guidance'
import { isRemoteTabsHidden, resolveVisiblePaneTabIds, shouldSuppressRemoteCompletionUnread } from './remote-tabs-visibility'
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
  type ChangeEvent,
  type DragEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from 'react'
import {
  BaseStyles,
  ThemeProvider,
} from '@primer/react'

import {
  createAutoUrgeProfile,
  createDefaultState,
  createId,
  createMessage,
  appFontFamilyOptions,
  getAvailableQuickToolModels,
  getFirstPane,
  isQuickToolModelEnabled,
  getOrderedColumnCards,
  maxFontScale,
  maxLineHeightScale,
  maxUiScale,
  minFontScale,
  minLineHeightScale,
  minUiScale,
  resolveAppFontFamilyCss,
  createAutomationBoardTemplateFromCard,
  createDefaultAutomationBoardWorkspaceState,
  getAutomationBoard,
  getPreferredReasoningEffort,
  titleFromPrompt,
} from '../shared/default-state'
import { attachImagesToMessageMeta } from '../shared/chat-attachments'
import { buildCodexChatRequestOverrides, resolveReplySuggestions, projectChatSettings, projectPreferencesFor } from '../shared/codex-chat-settings'
import { createCodexAgentStatusSnapshotActivity } from './codex-agent-status-slash'
import { formatLocalizedDateTime, getLocaleText, getProviderLabel, providerAccountCopy } from '../shared/i18n'
import {
  DEFAULT_CLAUDE_MODEL,
  DEFAULT_CODEX_MODEL,
  DEFAULT_GEMINI_MODEL,
  FILETREE_TOOL_MODEL,
  IMAGEEDITOR_TOOL_MODEL,
  MODEL_PICKER_HIDDEN_TOOL_MODELS,
  TEXTEDITOR_TOOL_MODEL,
  findModelUpgradeSuggestions,
  getModelLabel,
  getModelOptions,
  getModelPickerOptionKey,
  isModelPickerOptionEnabled,
  isModelPickerOptionVisible,
  isValidCustomPickerModelName,
  listConfigurableModelPickerOptions,
  listReasoningDefaultModels,
  normalizeModel,
  resolveSlashModelInput,
  type ModelOption,
} from '../shared/models'
import { isImageFilePath } from './components/image-file-routing'
import { SmartComparePanel } from './components/SmartComparePanel'
import {
  mergeImportedProviderProfiles,
  summarizeImportedProfiles,
} from '../shared/provider-profile-import'
import { getReasoningLabel, getReasoningOptionsForModel, normalizeReasoningEffort } from '../shared/reasoning'
import { getInterruptedSessionResumeRequest } from '../shared/interrupted-session-recovery'
import { formatLocalSlashHelp, parseSlashCommandInput, type ParsedSlashCommand } from '../shared/slash-commands'
import {
  buildSystemPromptForModel,
  defaultSystemPrompt,
  type ModelPromptRule,
} from '../shared/system-prompt'
import {
  createThemeAccentTokens,
  createThemeSurfaceTokens,
  getDefaultThemeAccentColor,
  getDefaultThemeSurfaceColor,
  getSurfaceBaseAppearance,
} from '../shared/theme'
import {
  createStreamRecoveryRetryScheduler,
  getRecoverableStreamRetryDelayMs,
  getRecoverableStreamRetryLimit,
  getRecoverableStreamErrorSessionId,
  resolveNextFailedResumeSessionAttempt,
  resolveManualRecoveryPlan,
  resolveRecoverySessionAction,
  resolveRelayBlockedSessionRecoveryOptions,
  resolveFreshSessionRecoveryTurn,
  isClaudePreviouslyRejectedUpstreamError,
  shouldRecoverPreviouslyRejectedWithNativeCheckpoint,
  resolveStreamRecoveryCheckpointTurn,
  resolveStreamRecoveryMode,
  claimSingleFlight,
  runManualRecoveryOnce,
  shouldAbandonFailedAutoCompactRun,
  shouldKeepRecoveringResumeWithFreshSession,
  shouldScheduleFallbackRetryAfterStreamFailure,
  shouldResetStreamRecoveryAttemptsForActivity,
  shouldResetStreamRecoveryAttemptsForText,
} from './stream-recovery'
import {
  beginOrContinueLocalRecoveryStatsRun,
  continueLocalRecoveryStatsRun,
  noteLocalRecoveryDisconnect,
  settleLocalRecoveryStatsRun,
  type LocalRecoveryStatsState,
} from './stream-recovery-stats'
import { publishStatsSource } from './stats-card-source'
import {
  computeRecoveryStatusAfterFinalFailure,
  computeRecoveryStatusAfterNativeRetry,
  computeRecoveryStatusAfterRetryScheduled,
  computeRecoveryStatusAfterSuccess,
  shouldClearRecoveryStatusForNewStream,
  shouldClearRecoveryStatusOnStreamIdle,
  type CardRecoveryStatus,
} from './stream-recovery-feedback'
import { getFallbackRetryDelayMs, isFallbackRetryEnabled, shouldFireScheduledFallbackRetry } from './fallback-retry'
import { isModelSafeguardRefusal } from '../shared/model-safeguard-refusal'
import { isRelaySessionBlockedMessage } from '../shared/relay-session-blocked'
import { isSensitiveWordRejection } from '../shared/sensitive-word-rejection'
import {
  consumeRunDurationMessage,
  recordRunStart,
} from './run-duration-summary'
import { attachTurnTelemetry } from './turn-telemetry-summary'
import {
  runAutomationBoardStandbyBatch,
  type AutomationBoardActions,
  type AutomationBoardWorkspaceView,
} from './components/automation-board-host'
import type {
  SetupRunRequest,
  AppLanguage,
  AppState,
  AutomationBoardLane,
  AutoUrgeProfile,
  CcSwitchImportProfile,
  ChatCard,
  ChatMessage,
  CodexWaitEvent,
  ImageAttachment,
  InterruptedSessionEntry,
  InterruptedSessionRecovery,
  PromptVaultEntry,
  LocalModelEntry,
  OnboardingStatus,
  Provider,
  ProviderStatus,
  RecentCrashRecovery,
  SessionHistoryEntry,
  SessionHistoryHit,
  SetupStatus,
  OllamaStatus,
  StartupStateRecovery,
  StateRecoveryIssue,
  StateRecoveryOption,
  TopTabName,
  WakeTimerMode,
} from '../shared/schema'
import { isProviderAccount, selectedAccountId, isCliLoginProfile, isCliRoutingEnabledFor, setProviderRouting } from '../shared/schema'
import { describeProfileRelayHealth, resolveTurnRelay } from '../shared/relay-health'
import {
  getProviderFailoverBackupRank,
  isProviderFailoverDue,
  resolveCardFailoverTarget,
} from '../shared/provider-failover'
import { useRelayHealthEntries } from './components/use-relay-health'
import {
  closeWindow,
  type ChatStreamSource,
  flashWindowOnce,
  fetchCliCompatStatus,
  fetchOnboardingStatus,
  installCliCompat,
  setCliCompatActive,
  fetchProviders,
  fetchCodexManagementPolicy,
  fetchProxyStats,
  recordProxyStatsEvent,
  recordTurnWaste,
  fetchSetupStatus,
  deleteInternalSessionHistory,
  hideInternalSessionHistory,
  loadClosedWorkspaceSnapshot,
  loadSessionHistoryEntry,
  fetchState,
  importCcSwitchRouting,
  isWindowMaximized,
  minimizeWindow,
  moveWindowPointerDrag,
  endWindowPointerDrag,
  beginWindowPointerDrag,
  onWindowMaximizedChanged,
  openChatStream,
  requestChat,
  forkProviderSession,
  getNativeTurnCompletion,
  resetState,
  runEnvironmentSetup,
  fetchOllamaStatus,
  runOllamaInstall,
  runOllamaPull,
  saveClosedWorkspaceSnapshot,
  stopChat,
  injectChatMessage,
  subscribeUnsolicitedStreams,
  syncAccessibilitySupport,
  syncRuntimeSettings,
  toggleMaximizeWindow,
  type ProxyStatsCounts,
  type ProxyStatsSummary,
  clearUserData,
  dismissRecentCrashRecovery,
  fetchFileList,
  searchFiles,
  resolveStateRecoveryOption,
  searchCities,
  type CitySuggestion,
  type CodexManagementPolicy,
  fetchRemoteMonitorStatus,
  isRemoteMonitorSupported,
  createRemoteDispatchLink,
  isRemoteDispatchSupported,
  listRemoteDispatchLinks,
  revokeRemoteDispatchLink,
  setRemoteDispatchLinkAccess,
  startRemoteMonitor,
  stopRemoteMonitor,
  forgetWorkspaceSessionMirror,
  publishWorkspaceSessionMirror,
  subscribeWorkspaceAdminCommands,
  subscribeRemoteCommands,
  judgeUrgeWithOllama,
  loadCompactedCardHistory,
  discoverModels,
  fetchNativeSessionExists,
  type RemoteMonitorStartResponse,
} from './api'
import { findDiscoveredNewModels, type DiscoveredModel, type ProviderModelDiscovery } from '../shared/model-discovery'
import {
  getLatestAssistantReply,
  getLatestAssistantTurnText,
  planAutoUrgeForCompletedCard,
  planReflection,
} from './components/chat-auto-urge'
import { buildWorkflowFailureWakePrompt, detectWorkflowCatastrophicFailure } from './components/workflow-failure-wake'
import {
  resolveAgentPendingCheckIn,
  buildAgentPendingCheckInPrompt,
  buildAgentPendingGiveUpNotice,
  isAgentDeclaredPending,
  parseAgentPendingMarker,
  planAgentPendingDeadlines,
} from '../shared/agent-pending-marker'
import { parseConfidentCloseMarker, resolveConfidentClose } from '../shared/confident-close-marker'
import { resolveAppLoadError } from './app-load-error'
import { clearDragPayload, peekDragPayload, readDragPayload, releaseDragPayloadIfStale } from './dnd'
import { resolveDockInsertion, type DockInsertion } from './components/docked-chip-insertion'
import {
  captureColumnDockAnimation,
  captureColumnUndockAnimation,
  playColumnDockAnimation,
  playColumnUndockAnimation,
} from './components/column-dock-animation'
import { useTopbarChipDensity } from './components/useTopbarDensity'
import { DockedColumnChip } from './components/DockedColumnChip'
import {
  isProviderStatusExplicitlyUnavailable,
  startInitialAppLoad,
} from './app-initial-load'
import { getResolvedAppTheme, subscribeToSystemThemeChange } from './theme'
import { WeatherAmbientOverlay } from './components/WeatherAmbientOverlay'
import {
  type ActiveStream,
  type LoadStatus,
  type OnboardingAccountState,
  type OnboardingImportState,
  type OnboardingModelState,
  type OnboardingStage,
  type ProfileDraft,
  type SaveStatus,
  type StoppedRunReason,
  createStoppedRunMessage,
  alignStreamReplay,
  createLogMessages,
  createStructuredActivityMessage,
  createStructuredMessageId,
  emptyLocalModelDraft,
  emptyProfileDraft,
  errorMessage,
  finalizeStructuredActivityMessage,
  finalizeStreamedAssistantMessage,
  finishAbandonedAutoCompactRun,
  finishFailedTurnStart,
  canSendEmptyContinuation,
  shouldDropEmptyContinuationWhileStreaming,
  shouldQueueSendToKeepSubagentsAlive,
  shouldTryMidTurnInject,
  shouldSyncOllamaStatus,
  getAgentDoneSoundUrl,
  getAllAgentsDoneSoundUrl,
  getCompletionSoundPlan,
  getStreamDonePlan,
  getColumnById,
  getResumeSessionIdForModel,
  isAllAgentWorkComplete,
  isCardRuntimeActive,
  getRoutingImportText,
  importErrorMessage,
  isFirstOpenState,
  onboardingLanguages,
  onboardingStorageKey,
  readFileAsBase64,
  resolvePaneTabTitle,
  resolveStreamedAssistantMessageTarget,
  resolveTabMoveSideEffects,
  runWorkspaceClose,
  shouldRunCompletionCallbacksForLostStream,
} from './app-helpers'
import {
  clearPendingCompactBoundaryMessage,
  finalizePendingCompactBoundaryMessage,
  getPendingCompactBoundaryMessage,
  isAppAutoCompactRunOnCard,
  isCompactBoundaryMessage,
  markAppAutoCompactRun,
  markCompactBoundaryMessage,
  shouldWaitForCompactionBeforeSending,
} from './components/chat-card-compaction'
import {
  getContextUsagePercent,
  readPersistedContextUsage,
  shouldAutoCompactBeforeSend,
  summarizeAutoCompactFailureDetail,
} from './components/context-usage'
import {
  applyContextUsageEvent,
  bindContextUsageSession,
  applyServerTurnWaste,
  forgetContextUsage,
  hasStreamResponded,
  consumeStreamResponded,
  noteStreamResponded,
  noteTurnWaste,
  resetStreamResponded,
  seedContextUsage,
  setTurnWasteRecorder,
  settleRunEndForCard,
} from './components/context-usage-store'
import {
  hasReplayableModelOutput,
  isBilledContextUsageEvent,
  resolveRecoveryResendWaste,
} from './components/turn-waste'
import { collectChangesSummaryFilesForStream } from './components/chat-card-parsing'
import {
  buildQueuedSendRuntimeState,
  changeQueuedSend,
  QueuedSendEdits,
  type QueuedSendHandler,
  resolveQueuedSendTargetColumnId,
  shouldSuppressStreamOutputAfterAskUserActivity,
  shouldStopStreamForAskUserActivity,
  shouldStopRunForAttackPattern,
  summarizeQueuedSends,
  type QueuedSendRequest,
  type QueuedSendSummary,
  type SendMessageOptions,
} from './components/deferred-send-queue'
import { hasPendingAskUserMessage, shouldExitPlanModeForAskUserAnswer } from './components/ask-user-answer-state'
import {
  armWakeTimerBatch,
  buildWakeTimerTopologySignature,
  resolveSupervisorWakeTargets,
  selectWakeTimerCandidateCards,
  rearmWakeTimerBatchForPatch,
  buildCanceledWakeTimerDraft,
  buildWakeTimerBatchEndPatch,
  collectWakeTimerDefaultPreference,
  isWakeTimerConditionReady,
  isWakeTimerPeerBackgroundBusy,
  mergeWakeTimerRequests,
  removeCompletedWakeTimerTarget,
  pruneIdleWorkspaceWakeTimerTargets,
  shouldArmWakeTimerForDeferSend,
  shouldReleaseCompletedWakeTimerTarget,
  shouldQueueWakeTimerSend,
  shouldConfirmWakeTimerCompletion,
  wakeTimerCompletionStabilityMs,
} from './components/wake-timer'
import {
  hasAutomationBoardHistory,
  resolveAutomationBoardTransition,
  resolveWakeTimerNeighbourIds,
  type AutomationBoardLocation,
} from './components/automation-board-transitions'
import {
  createAutomationBoardTriggerChainTracker,
  resolveAutomationBoardTemplateInstanceCardId,
  resolveAutomationBoardTemplateTriggerDecisions,
  type AutomationBoardCardActivity,
} from './components/automation-board-auto-trigger'
import {
  buildWorkspaceSessionMirror,
  getWorkspaceSessionMirrorSignature,
  workspaceSessionMirrorPublishIntervalMs,
} from './components/automation-board-mirror'
import { resolveAutomationBoardTemplateInstanceSync } from './components/automation-board-template-sync'

/**
 * 一个工作区还没有任何模板状态时该看到什么。
 *
 * 症状（要防的）：全新工作区第一次打开看板，模板条是空的 —— 内置的"看板监工"
 *   模板根本不出现，用户以为 FR6 没实现（2026-08-11 真实 Electron 实测到）。
 * 根因：`automationBoards` 是按 workspacePath 惰性建 entry 的，reducer 侧的
 *   `getAutomationBoardWorkspaceState` 读不到就造带内置模板的默认值，但渲染层
 *   这里当初写死了 `{ templates: [] }`，两边对"默认"的定义不一致。
 * 被否决：在建工作区时就写 entry —— 那会让"用户删光模板"和"还没初始化"变得
 *   不可区分，删掉的内置模板每次加载又被种回来。
 *
 * 必须按语言缓存而不是每次调用新建：模板名是本地化的，而每帧新对象会让
 * PaneView 的记忆化因 automationBoardWorkspace 身份变化而重渲染每个 pane。
 */
const defaultAutomationBoardWorkspaceByLanguage = new Map<
  AppLanguage,
  AutomationBoardWorkspaceView
>()

const getDefaultAutomationBoardWorkspace = (
  language: AppLanguage,
): AutomationBoardWorkspaceView => {
  const cached = defaultAutomationBoardWorkspaceByLanguage.get(language)
  if (cached) {
    return cached
  }

  const created = createDefaultAutomationBoardWorkspaceState(language)
  defaultAutomationBoardWorkspaceByLanguage.set(language, created)
  return created
}

const resolveAutomationBoardWorkspace = (
  state: AppState,
  workspacePath: string,
): AutomationBoardWorkspaceView =>
  state.automationBoards[workspacePath] ?? getDefaultAutomationBoardWorkspace(state.settings.language)
import {
  getRepeatLoopRequestContext,
  getRepeatLoopResult,
  isMessageWindowTrimmed,
  planRepeatLoopRound,
  resolveRepeatLoopForkSource,
  type RepeatLoopCompletionKind,
} from './components/repeat-loop'
import { getAutoReadCardIdsForVisiblePanes, shouldMarkCardUnreadOnStreamDone } from './components/pane-read-state'
import { clearFileTreeCacheForCard } from './components/tool-card-state'
import { refreshBoardComposers } from './components/chat-composer-textarea'
import { evictTextEditorModel, retargetTextEditorPaths } from './components/text-editor-model-cache'
import { normalizeWorkspaceRoot as normalizeWorkspaceHistoryKey, isSameWorkspacePath, WORKSPACE_ENTRY_MOVED_EVENT, type WorkspaceEntryMovedDetail } from './workspace-entry-remap'
import { setPendingEditorReveal } from './components/text-editor-reveal'
import { resolveExistingWorkspaceFilePath } from './components/workspace-file-fallback'
import {
  publishTextEditorSettings,
  registerTextEditorSettingsPatchHandler,
} from './components/text-editor-settings'
import {
  resolveChatRequestPayloadForCard,
  resolveMissingSessionReplay,
  shouldProbeNativeSessionExists,
} from './chat-request-seeding'
import { withoutRouteSessionSyncCursor } from './route-session-sync'
import { buildArchiveRecallSnapshot } from './archive-recall'
import { getOnboardingText, getPanelText, getResilientProxyText, getTopTabText } from './app-panel-text'
import { ClearAccountAction, ProviderAccounts, LinkedProviderAccount, ProviderAccount, type LoginSummaries } from './components/ProviderAccount'
import { useProviderLogin, useNewProviderLogin } from './use-provider-login'
import { AppButton } from './components/AppButton'
import { ConfidentCloseNotice } from './components/ConfidentCloseNotice'
import { playConfidentCloseExit } from './confident-close-exit'
import { useIdleArchive } from './components/useIdleArchive'
import {
  appendConfidentCloseLog,
  loadConfidentCloseLog,
  markConfidentCloseLogRestored,
  resolveConfidentCloseHistoryEntryId,
  saveConfidentCloseLog,
  type ConfidentCloseLogEntry,
} from './confident-close-log'
import { RemoteDispatchSection } from './components/RemoteDispatchSection'
import type { RemoteDispatchAccess, RemoteDispatchLink } from '../shared/schema'
import { CliCompatSettings } from './components/CliCompatSettings'
import { CliCompatReminder } from './components/CliCompatReminder'
import { dispatchComposerFocusRequest } from './components/composer-focus'
import {
  createTopbarWindowDragController,
  type TopbarWindowDragController,
} from './components/topbar-window-drag'
import {
  installStuckPaneForensics,
  measureTabSwitchForForensics,
  recordAppliedActionsForForensics,
  registerForensicsAppStateTruth,
} from './diagnostics/stuck-pane-forensics'
import { createInterfaceDefaultsPatch } from './settings-layout'
import { EnvironmentHealthCard } from './components/settings/EnvironmentHealthCard'
import { openSessionSettingEvent, resolveSettingsChat, supportsSessionSetting, type SessionSettingRequest } from './components/settings/control-search'
import { SettingsPanel, type SettingsPanelItem } from './components/settings/SettingsPanel'
import {
  deriveEnvironmentHealth,
  resolveOnboardingWizardStage,
  type HealthFix,
} from './components/settings/settings-model'
import { getSettingsPanelText } from './components/settings/settings-text'
import { quickMessageName } from '../shared/reflection'
import type { QuickMessage } from '../shared/schema'
import { ManualReflectionContext } from './components/manual-reflection-context'
import { PiSetupContext } from './components/pi-setup-context'
import { cliCompatNeedsAction, compatibleCliVersions, type CliCompatStatus } from '../shared/cli-compat'
import { findChildCards, getSubagentNavigationActions } from './components/subagent-cross-column-navigation'
import {
  CloseIcon,
  MaximizeWindowIcon,
  MinimizeWindowIcon,
  ModelIcon,
  PhoneMonitorIcon,
  PlusIcon,
  RestoreWindowIcon,
  EyeIcon,
  EyeOffIcon,
} from './components/Icons'
import { ProjectSchedules } from './components/ProjectSchedules'
import { dueTask, hasPendingScheduledRun, launchTimes, nextRun, scheduleRunView, updateScheduleList } from './project-schedules'
import { WorkspaceColumn } from './components/WorkspaceColumn'
import {
  resolveGitAgentModel,
  type GitAgentSessionHandle,
  type GitAgentSessionRequest,
} from './components/git-operation-hub'
import {
  notifyGitWorkspaceMayHaveChanged,
  shouldSignalGitChangeForActivity,
} from './components/git-external-change-signal'
import {
  collectCardDraftEvent,
  collectPendingStateEvent,
  drainStreamRenderBufferActions,
  createQueuedPersistenceStateSnapshot,
  enqueueStreamActivity,
  enqueueStreamDeltaBufferEntry,
  getPersistenceVersion,
  getStreamRenderBufferColumnIds,
  getStreamRenderFlushIntervalMs,
  getStreamRenderInteractionDelayMs,
  shouldPersistActionImmediately,
  shouldSyncRuntimeSettings,
  shouldUseQueuedPersistenceForAction,
  streamDeltaBufferKey,
  streamRenderColumnYieldMs,
  takeStreamActivitiesForCard,
  takeStreamDeltaBufferEntriesForCard,
  type StreamActivityBufferEntry,
  type StreamDeltaBufferEntry,
} from './hooks/persistence-queue'
import { usePersistence } from './hooks/usePersistence'
import { getBoardWheelDisposition, overflowScrollablePattern } from './board-wheel'
import { updateLatestKnownAppState } from './renderer-crash-state'
import { resolveSessionHistoryEntryForRestore } from './session-history-restore'
import {
  findPaneForTab,
  findPaneInLayout,
  hasChatMessageId,
  ideReducer,
  isColumnVisibleOnBoard,
  isUntouchedWorkspacePlaceholderColumn,
  resolveForkPointMessage,
  selectDockedColumnActivity,
  selectDockedColumnsInOrder,
  type IdeAction,
} from './state'

const emptyProxyStatsCounts: ProxyStatsCounts = {
  requests: 0,
  disconnects: 0,
  recoverySuccesses: 0,
  recoveryFailures: 0,
}
const emptySessionHistory: SessionHistoryEntry[] = []
const maxResumeSessionLoopAttempts = 2
const defaultRecoverableStreamRetryLimit = 6
const maxConcurrentInterruptedSessionResumes = 2
// 新模型自动发现：启动就绪后再等这么久才问端点（不和启动探测抢资源）。
const modelDiscoveryDelayMs = 3000
const interruptedSessionResumeBatchDelayMs = 350
// 服务端说"终态最长推迟 N 毫秒"之后，本地兜底再多等这一点：覆盖 IPC 往返与
// 终态事件的渲染排队，免得兜底刚好卡在服务端发 done 的同一毫秒上抢跑。
const stopSettleFallbackGraceMs = 750
// 左键打断的本地兜底在 stop 回执未到时按这个节奏复查，最多等到上限仍无回执才按硬杀收尾。
const interruptFallbackPollMs = 250
const interruptFallbackAckWaitCapMs = 5000

const prepareReflection = (
  card: ChatCard | undefined, column: AppState['columns'][number] | undefined,
  settings: AppState['settings'], canReflect: boolean,
) => {
  const eligible = canReflect && card && column && findPaneForTab(column.layout, card.id)
  return {
    reflection: eligible ? planReflection(card, settings, true)[0] : undefined,
    manualReflectionModel: eligible ? card.reflectionModel : undefined,
  }
}

// 正常完成和原生断线补确认共用结算。看板内部项仍遵循原先的标签边界。
const prepareRepeatLoop = (
  state: AppState, columnId: string, cardId: string, completionKind: RepeatLoopCompletionKind,
) => {
  const column = getColumnById(state.columns, columnId)
  const card = column?.cards[cardId]
  if (!column || !card || (!card.repeatLoopActive && !card.repeatLoopBatch)) return null
  const step = planRepeatLoopRound({ card, featureEnabled: state.settings.repeatLoopEnabled, completionKind })
  if (!step || !findPaneForTab(column.layout, cardId)) return null
  const action: Extract<IdeAction, { type: 'completeRepeatLoopRound' }> = {
    type: 'completeRepeatLoopRound',
    columnId,
    cardId,
    expectedHistoryKey: card.repeatLoopBatch?.historyKey ?? cardId,
    archiveEntryId: step.kind === 'finish' ? undefined : createId(),
  }
  return { step, action }
}

const findSessionRestoreColumnId = (state: AppState, entry: Pick<SessionHistoryEntry, 'workspacePath'>) =>
  state.columns.find(
    (column) => normalizeWorkspaceHistoryKey(column.workspacePath) === normalizeWorkspaceHistoryKey(entry.workspacePath),
  )?.id ?? state.columns[0]?.id

const getStateRecoveryOptionLabel = (
  language: AppState['settings']['language'],
  option: StateRecoveryOption,
) => {
  if (language === 'zh-CN') {
    switch (option.source) {
      case 'current-state':
        return '\u5f53\u524d\u4e3b\u72b6\u6001'
      case 'temp-state':
        return '\u672a\u5b8c\u6210\u4fdd\u5b58\u7684\u4e34\u65f6\u72b6\u6001'
      case 'snapshot':
        return '\u6700\u8fd1\u5feb\u7167'
      default:
        return option.fileName
    }
  }

  switch (option.source) {
    case 'current-state':
      return 'Current state'
    case 'temp-state':
      return 'Interrupted temp state'
    case 'snapshot':
      return 'Recent snapshot'
    default:
      return option.fileName
  }
}

const delayInterruptedSessionResumeBatch = () =>
  new Promise<void>((resolve) => {
    window.setTimeout(resolve, interruptedSessionResumeBatchDelayMs)
  })

const getStateRecoveryIssueLabel = (
  language: AppState['settings']['language'],
  issue: StateRecoveryIssue,
) => {
  if (language === 'zh-CN') {
    return issue.kind === 'corrupted-wal'
      ? 'state.wal \u5df2\u635f\u574f'
      : '\u53d1\u73b0\u6bd4 state.json \u66f4\u65b0\u7684\u4e34\u65f6\u72b6\u6001\u6587\u4ef6'
  }

  return issue.kind === 'corrupted-wal'
    ? 'state.wal is corrupted'
    : 'A newer temp state file was found'
}

// 压缩状态行写的是「谁」压的：Claude CLI 回合中途自己压缩时也会走到这里，
// 不能再写死 Codex。
const getAutoCompactStatusMessage = (
  language: AppState['settings']['language'],
  provider: Provider,
) =>
  language === 'en'
    ? `${getProviderLabel(language, provider)} auto-compacted earlier session context, including hidden history and tool output, before continuing this reply.`
    : `${getProviderLabel(language, provider)} 已自动压缩更早的会话上下文（包括已折叠的历史和工具输出），然后继续当前回复。`

const getCompactionStatusMessage = (
  language: AppState['settings']['language'],
  trigger: 'manual' | 'auto',
  provider: Provider,
) => {
  if (trigger === 'auto') {
    return getAutoCompactStatusMessage(language, provider)
  }

  return language === 'en'
    ? `${getProviderLabel(language, provider)} compacted the current session context.`
    : `\u5df2\u5b8c\u6210 ${getProviderLabel(language, provider)} \u4f1a\u8bdd\u4e0a\u4e0b\u6587\u538b\u7f29\u3002`
}

/** 自动压缩回合里唯一一行可见说明：为什么用户的消息没有立刻发出去。 */
const getAutoCompactBeforeSendMessage = (
  language: AppState['settings']['language'],
  percent: number | undefined,
) => {
  if (percent === undefined) {
    return language === 'en'
      ? 'Context is almost full. Compacting it before sending your message.'
      : '上下文快满了，先自动压缩，再发送你的消息。'
  }

  return language === 'en'
    ? `Context is ${percent}% full. Compacting it before sending your message.`
    : `上下文已用 ${percent}%，先自动压缩，再发送你的消息。`
}

/**
 * 自动压缩没压成时补的一行。没有它，上面那句「先自动压缩，再发送」之后就没有下文，
 * 指示器却还停在高位，看着像是坏了。`detail` 是 CLI 给的报错原文（有才带）。
 */
const getAutoCompactNotCompletedMessage = (
  language: AppState['settings']['language'],
  detail?: string,
) => {
  const shownDetail = summarizeAutoCompactFailureDetail(detail)

  if (language === 'en') {
    return shownDetail
      ? `Auto-compact did not complete; the context was left as is. (${shownDetail})`
      : 'Auto-compact did not complete; the context was left as is.'
  }

  return shownDetail
    ? `自动压缩没有完成，上下文保持原样。（${shownDetail}）`
    : '自动压缩没有完成，上下文保持原样。'
}

/** 和「先自动压缩，再发送」那行一样是一条不起眼的日志行，不是报错气泡。 */
const createAutoCompactNotCompletedMessage = (
  language: AppState['settings']['language'],
  provider: Provider,
  detail?: string,
) => createMessage('system', getAutoCompactNotCompletedMessage(language, detail), { kind: 'log', provider })

const getModelPromptRulesSummary = (
  rules: ModelPromptRule[],
  language: AppState['settings']['language'],
) => {
  if (rules.length === 0) {
    return language === 'zh-CN' ? '还没有规则' : 'No rules yet'
  }

  if (language === 'zh-CN') {
    return `已配置 ${rules.length} 条规则`
  }

  return `${rules.length} rule${rules.length === 1 ? '' : 's'} configured`
}

const createCompactionStatusMessage = ({
  provider,
  streamId,
  itemId,
  language,
  trigger,
}: {
  provider: Provider
  streamId: string
  itemId: string
  language: AppState['settings']['language']
  trigger: 'manual' | 'auto'
}): ChatMessage => ({
  id: `${provider}:${streamId}:compaction-status:${itemId}`,
  role: 'system',
  content: getCompactionStatusMessage(language, trigger, provider),
  createdAt: new Date().toISOString(),
  meta: {
    kind: 'log',
    provider,
  },
})

const createAutoCompactionBoundaryMessage = ({
  provider,
  streamId,
  itemId,
}: {
  provider: Provider
  streamId: string
  itemId: string
}): ChatMessage =>
  markCompactBoundaryMessage(
    {
      id: `${provider}:${streamId}:compact-boundary:${itemId}`,
      role: 'user',
      content: '/compact',
      createdAt: new Date().toISOString(),
    },
    {
      trigger: 'auto',
      hidden: true,
    },
  )

// React wheel listeners are passive. In Chromium a manual 100px step plus the
// uncancelled native step moved the transcript 200px (2026-12-28). Let the
// browser scroll cards and respect controls that already consumed the wheel.
function bindBoardWheel(board: HTMLElement | null) {
  if (!board) return

  const handleWheel = (event: WheelEvent) => {
    if (event.defaultPrevented || !event.cancelable || event.ctrlKey ||
      Math.abs(event.deltaY) < Math.abs(event.deltaX) || event.deltaY === 0) {
      return
    }

    const disposition = getBoardWheelDisposition(event.target, board, event.deltaY, event.composedPath())
    if (disposition.type === 'pass') return
    if (disposition.type === 'trap') {
      event.preventDefault()
      return
    }

    const scrollHost = getAppScrollHost()
    const maxScrollTop = Math.max(scrollHost.scrollHeight - scrollHost.clientHeight, 0)
    const nextScrollTop = Math.min(Math.max(scrollHost.scrollTop + event.deltaY, 0), maxScrollTop)
    if (Math.abs(nextScrollTop - scrollHost.scrollTop) < 1) return

    event.preventDefault()
    scrollHost.scrollTop = nextScrollTop
  }

  board.addEventListener('wheel', handleWheel, { passive: false })
  return () => board.removeEventListener('wheel', handleWheel)
}

function getAppScrollHost() {
  const appShell = document.querySelector('.app-shell')
  if (appShell instanceof HTMLElement) {
    const shellStyle = getComputedStyle(appShell)
    if (overflowScrollablePattern.test(shellStyle.overflowY) && appShell.scrollHeight > appShell.clientHeight + 1) {
      return appShell
    }
  }

  return document.scrollingElement instanceof HTMLElement ? document.scrollingElement : document.documentElement
}

function isInteractiveEscapeTarget(target: EventTarget | null) {
  return (
    target instanceof Element &&
    (target.closest(
      [
        'a[href]',
        'button',
        'input',
        'select',
        'textarea',
        '[contenteditable="true"]',
        '[role="button"]',
        '[role="combobox"]',
        '[role="menuitem"]',
        '[role="option"]',
        '[role="tab"]',
        '[role="textbox"]',
      ].join(', '),
    ) !== null ||
      target.closest('#app-panel-routing, #app-panel-settings') !== null)
  )
}

type PaneTarget = {
  columnId: string
  paneId: string
}

type StreamRecoveryTurnSnapshot = {
  forkPoint: {
    content: string
    createdAt: string
  }
  prompt: string
  attachments: ImageAttachment[]
}

type RecoverLiveStreamOptions = {
  recoverClaudeFailedTip?: true
  clearSessionId?: boolean
  preferNativeCheckpoint?: boolean
  freshSessionOnly?: boolean
  missingSessionReplay?: NonNullable<ReturnType<typeof resolveMissingSessionReplay>>
}

const hasLatestPendingAskUserMessage = (
  messages: ChatMessage[],
  latestPrompt?: string,
) => {
  const lastAskUserIndex = messages.findLastIndex((message) => message.meta?.kind === 'ask-user')

  if (lastAskUserIndex < 0) {
    return false
  }

  const lastUserIndex = messages.findLastIndex((message) => message.role === 'user')

  const trimmedLatestPrompt = latestPrompt?.trim()

  if (lastAskUserIndex > lastUserIndex) {
    return true
  }

  if (lastUserIndex < 0 || lastUserIndex < lastAskUserIndex) {
    return true
  }

  if (!trimmedLatestPrompt) {
    return false
  }

  return messages
    .slice(lastAskUserIndex + 1)
    .some((message) => message.role === 'user' && message.content.trim() === trimmedLatestPrompt)
}

function App() {
  const [appState, dispatch] = useReducer(ideReducer, createDefaultState(''))
  // 与 dispatch 同批提交的序号：这一帧渲染出来的 appState 已经包含到第几批 applyActions。
  // 用途见下方回写 appStateRef 的 effect。
  const [renderedActionSeq, setRenderedActionSeq] = useState(0)
  const appliedActionSeqRef = useRef(0)
  const [providers, setProviders] = useState<ProviderStatus[]>([])
  const [loadStatus, setLoadStatus] = useState<LoadStatus>('loading')
  const [loadError, setLoadError] = useState<unknown>(null)
  const [, setSaveStatus] = useState<SaveStatus>('idle')
  const [startupRecovery, setStartupRecovery] = useState<StartupStateRecovery | null>(null)
  const [recentCrashRecovery, setRecentCrashRecovery] = useState<RecentCrashRecovery | null>(null)
  const [interruptedSessionRecovery, setInterruptedSessionRecovery] = useState<InterruptedSessionRecovery | null>(null)
  const [promptVaultOffer, setPromptVaultOffer] = useState<PromptVaultEntry | null>(null)
  const [stateRecoveryPending, setStateRecoveryPending] = useState(false)
  const [stateRecoveryError, setStateRecoveryError] = useState<string | null>(null)
  const [recentCrashActionPending, setRecentCrashActionPending] = useState(false)
  const [recentCrashActionError, setRecentCrashActionError] = useState<string | null>(null)
  const [interruptedSessionActionPending, setInterruptedSessionActionPending] = useState(false)
  const [interruptedSessionActionError, setInterruptedSessionActionError] = useState<string | null>(null)
  const interruptedSessionResumeFlightRef = useRef(false)
  const manualRecoveryStarts = useRef(new Set<string>())
  const [historyRestoreError, setHistoryRestoreError] = useState<'load' | 'save' | 'cleanup' | null>(null)
  const [switchNotice, setSwitchNotice] = useState<string | null>(null)
  const [routingSubTab, setRoutingSubTab] = useState<'providers' | 'proxy' | 'compare'>('providers')
  const [visibleApiKeys, setVisibleApiKeys] = useState<Set<string>>(() => new Set())
  const [profileDrag, setProfileDrag] = useState<{
    provider: Provider
    profileId: string
    overId: string | null
    placement: 'before' | 'after'
  } | null>(null)
  const [settingsNotice, setSettingsNotice] = useState<string | null>(null)
  const [codexManagementPolicy, setCodexManagementPolicy] = useState<CodexManagementPolicy | null>(null)
  const [codexManagementPolicyPending, setCodexManagementPolicyPending] = useState(false)
  const [resolvedTheme, setResolvedTheme] = useState(() => getResolvedAppTheme('dark'))
  const [rulesEditor, setRulesEditor] = useState<'modelPromptRules' | 'reflectionRules' | null>(null)
  const [modelPromptRulesDraft, setModelPromptRulesDraft] = useState<QuickMessage[]>([])
  const [setupStatus, setSetupStatus] = useState<SetupStatus | null>(null)
  const [setupReadFailed, setSetupReadFailed] = useState(false)
  // Only a full install is expected to make every environment check ready. A targeted
  // CLI install from the missing-CLI dialog leaves other tools missing by design.
  const [setupRunScope, setSetupRunScope] = useState<'full' | 'partial'>('full')
  const [setupStatusPending, setSetupStatusPending] = useState(false)
  const [ollamaStatus, setOllamaStatus] = useState<OllamaStatus | null>(null)
  const [ollamaActionPending, setOllamaActionPending] = useState(false)
  const [cliUpdateTarget, setCliUpdateTarget] = useState<SetupRunRequest['cli']>('all')
  const [cliUpdateVersion, setCliUpdateVersion] = useState('')
  const [routingImportPending, setRoutingImportPending] = useState(false)
  const [onboardingCandidate, setOnboardingCandidate] = useState(false)
  const [onboardingInitialized, setOnboardingInitialized] = useState(false)
  const [onboardingOpen, setOnboardingOpen] = useState(false)
  const [onboardingLanguage, setOnboardingLanguage] = useState<AppState['settings']['language']>(
    appState.settings.language,
  )
  const [onboardingStatus, setOnboardingStatus] = useState<OnboardingStatus | null>(null)
  const [onboardingStatusPending, setOnboardingStatusPending] = useState(false)
  const [onboardingSetupSkipped, setOnboardingSetupSkipped] = useState(false)
  const [onboardingImportState, setOnboardingImportState] = useState<OnboardingImportState>('idle')
  const [onboardingImportNotice, setOnboardingImportNotice] = useState<string | null>(null)
  const [onboardingImportError, setOnboardingImportError] = useState<string | null>(null)
  const [onboardingAccountState, setOnboardingAccountState] = useState<OnboardingAccountState>('idle')
  const [onboardingModelState, setOnboardingModelState] = useState<OnboardingModelState>('idle')
  const [onboardingAccountDraft, setOnboardingAccountDraft] = useState<{ provider: Provider } & ProfileDraft>(
    () => ({ provider: 'claude', ...emptyProfileDraft() }),
  )
  const [cliCompatStatus, setCliCompatStatus] = useState<CliCompatStatus | null>(null)
  const [cliCompatRefreshSignal, setCliCompatRefreshSignal] = useState(0)
  const [healthFixPending, setHealthFixPending] = useState(false)
  const [settingsFocusRequest, setSettingsFocusRequest] = useState<{ id: string; token: number } | null>(null)
  const [profileDrafts, setProfileDrafts] = useState<Record<Provider, ProfileDraft>>({
    codex: emptyProfileDraft(),
    claude: emptyProfileDraft(),
    gemini: emptyProfileDraft(),
  })
  const [localModelDraft, setLocalModelDraft] =
    useState<Omit<LocalModelEntry, 'id'>>(emptyLocalModelDraft)
  const [modelPickerDraft, setModelPickerDraft] = useState<{
    provider: Provider
    model: string
    label: string
    profileId: string
  }>({ provider: 'codex', model: '', label: '', profileId: '' })
  const text = useMemo(() => getLocaleText(appState.settings.language), [appState.settings.language])
  const codexChatSettings = useMemo(
    () => ({
      codexPersonality: appState.settings.codexPersonality,
      projectProfiles: appState.settings.projectProfiles,
      projectPreferences: appState.settings.projectPreferences,
      codexFastMode: appState.settings.codexFastMode,
      replySuggestions: appState.settings.replySuggestions,
      computerUseEnabled: appState.settings.computerUseEnabled,
      desktopControlEnabled: appState.settings.desktopControlEnabled,
      confidentCloseEnabled: appState.settings.confidentCloseEnabled,
      jevEnabled: appState.settings.jevEnabled,
      jevApiUrl: appState.settings.jevApiUrl,
      agentOutsideWorkspaceWriteEnabled:
        appState.settings.agentOutsideWorkspaceWriteEnabled,
      codexDestructiveCommandProtectionEnabled:
        appState.settings.codexDestructiveCommandProtectionEnabled,
      attackPatternProtectionEnabled: appState.settings.attackPatternProtectionEnabled,
      codexIsolatedHomeEnabled: appState.settings.codexIsolatedHomeEnabled,
      memoryBudgetEnabled: appState.settings.memoryBudgetEnabled,
      memoryBudgetMinFreeGb: appState.settings.memoryBudgetMinFreeGb,
      memoryBudgetMinCommitGb: appState.settings.memoryBudgetMinCommitGb,
      memoryBudgetMaxCpuPercent: appState.settings.memoryBudgetMaxCpuPercent,
    }),
    [
      appState.settings.memoryBudgetEnabled,
      appState.settings.memoryBudgetMinFreeGb,
      appState.settings.memoryBudgetMinCommitGb,
      appState.settings.memoryBudgetMaxCpuPercent,
      appState.settings.agentOutsideWorkspaceWriteEnabled,
      appState.settings.codexDestructiveCommandProtectionEnabled,
      appState.settings.attackPatternProtectionEnabled,
      appState.settings.projectProfiles,
      appState.settings.projectPreferences,
      appState.settings.codexFastMode,
      appState.settings.replySuggestions,
      appState.settings.computerUseEnabled,
      appState.settings.desktopControlEnabled,
      appState.settings.confidentCloseEnabled,
      appState.settings.jevEnabled,
      appState.settings.jevApiUrl,
      appState.settings.codexIsolatedHomeEnabled,
      appState.settings.codexPersonality,
    ],
  )
  const panelText = useMemo(() => getPanelText(appState.settings.language), [appState.settings.language])
  const sessionAccount = (card: Pick<ChatCard, 'provider' | 'profileId'>) =>
    selectedAccountId(appStateRef.current.settings, card.provider, card.profileId)
  const claudeAccount = selectedAccountId(appState.settings, 'claude')
  const codexAccount = selectedAccountId(appState.settings, 'codex')
  const geminiAccount = selectedAccountId(appState.settings, 'gemini')
  const modelPickerCustomization = useMemo(
    () => ({
      visibility: appState.settings.modelPickerVisibility,
      customModels: appState.settings.modelPickerCustomModels,
      providerProfiles: appState.settings.providerProfiles,
      defaultAccounts: { claude:claudeAccount, codex:codexAccount, gemini:geminiAccount },
    }),
    [
      claudeAccount, codexAccount, geminiAccount,
      appState.settings.modelPickerCustomModels,
      appState.settings.modelPickerVisibility,
      appState.settings.providerProfiles,
    ],
  )
  const topTabText = useMemo(() => getTopTabText(appState.settings.language), [appState.settings.language])
  const autoUrgeDescription = appState.settings.language === 'zh-CN'
    ? '\u5728\u8fd9\u91cc\u4fdd\u5b58\u591a\u4e2a\u547d\u540d\u7684\u97ad\u7b56\u7c7b\u578b\uff1b\u5f00\u542f\u540e\u53ea\u4f1a\u8ba9\u6bcf\u4e2a\u4f1a\u8bdd\u53ef\u4ee5\u624b\u52a8\u542f\u7528\uff0c\u5177\u4f53\u4f7f\u7528\u54ea\u79cd\u7c7b\u578b\u5728\u4f1a\u8bdd\u5185\u5355\u72ec\u9009\u3002'
    : 'Save multiple named urge types here. Enabling the feature only makes it available per chat, and each chat still chooses its own type manually.'
  const resilientProxyText = useMemo(() => getResilientProxyText(panelText), [panelText])
  const modelPromptRulesSummary = useMemo(
    () => getModelPromptRulesSummary(appState.settings.modelPromptRules ?? [], appState.settings.language),
    [appState.settings.language, appState.settings.modelPromptRules],
  )
  const [proxyStats, setProxyStats] = useState<ProxyStatsSummary | null>(null)
  const [proxyStatsRange, setProxyStatsRange] = useState<'all' | 'session' | '1h' | '24h'>('all')
  const [windowMaximized, setWindowMaximized] = useState(false)
  // 顶栏停靠落区只在"正在拖一列"期间存在（ui-principles 规则 3：闲置 chrome 退场）。
  const [columnDragInFlight, setColumnDragInFlight] = useState(false)
  const [dockZoneOver, setDockZoneOver] = useState(false)
  const [draggingDockedChipId, setDraggingDockedChipId] = useState<string | null>(null)
  const [dockInsertion, setDockInsertion] = useState<DockInsertion | null>(null)
  const topbarTabListRef = useRef<HTMLDivElement>(null)
  const {
    canCheckForUpdates, appVersion, updateStatus, updateResult, downloadProgress, updateDownloadError,
    handleCheckForUpdate, handleInstallUpdate, reminderVersion, dismissReminder,
    remindersEnabled, setRemindersEnabled, highlights,
  } = useAppUpdate()
  const [codexFastModeDialogOpen, setCodexFastModeDialogOpen] = useState(false)
  const [remoteMonitorDialogOpen, setRemoteMonitorDialogOpen] = useState(false)
  const [remoteMonitorInfo, setRemoteMonitorInfo] = useState<RemoteMonitorStartResponse | null>(null)
  const [remoteMonitorError, setRemoteMonitorError] = useState<string | null>(null)
  const [remoteMonitorClientCount, setRemoteMonitorClientCount] = useState(0)
  const [remoteMonitorLinkCopied, setRemoteMonitorLinkCopied] = useState(false)
  // 局域网远程派发（docs/specs/lan-remote-dispatch）：链接只活在后端内存里，这里是它的镜像。
  const [remoteDispatchLinks, setRemoteDispatchLinks] = useState<RemoteDispatchLink[]>([])
  const [remoteDispatchColumnId, setRemoteDispatchColumnId] = useState('')
  const [remoteDispatchError, setRemoteDispatchError] = useState<string | null>(null)
  const [remoteDispatchCopiedId, setRemoteDispatchCopiedId] = useState<string | null>(null)
  const [clearUserDataDialogOpen, setClearUserDataDialogOpen] = useState(false)
  const [clearUserDataPending, setClearUserDataPending] = useState(false)
  const [schedulePath, setSchedulePath] = useState('')
  const [launchFailed, setLaunchFailed] = useState(false)
  const [closeWorkspaceDialogColumnId, setCloseWorkspaceDialogColumnId] = useState<string | null>(null)
  const [closeWorkspacePending, setCloseWorkspacePending] = useState(false)
  const [closeWorkspaceError, setCloseWorkspaceError] = useState<string | null>(null)
  // 等主机确认要不要关的「对方开的会话」。一次批量关闭（关闭其他 / 左侧 / 右侧）可能带来多张，攒在一起只问一次。
  const [remoteCloseConfirmTargets, setRemoteCloseConfirmTargets] = useState<
    Array<{ columnId: string; paneId: string; cardIds: string[] }>
  >([])
  const remoteCloseConfirmCount = remoteCloseConfirmTargets.reduce((sum, target) => sum + target.cardIds.length, 0)
  // 「自信关闭」自动关掉的会话留下的通知（docs/specs/confident-close）。只在内存里：重启即清，会话本身仍在历史。
  const [confidentCloseNotices, setConfidentCloseNotices] = useState<
    Array<{
      id: string
      columnId: string
      workspacePath: string
      title: string
      summary: string
      entryId?: string
      sessionId?: string
    }>
  >([])
  // 「最近自动关闭」记录：通知 4 秒就走，这里留底供顶栏徽标点开翻看（src/confident-close-log.ts）。
  const [confidentCloseLog, setConfidentCloseLog] = useState<ConfidentCloseLogEntry[]>(loadConfidentCloseLog)
  // 顶栏「已自动关闭」托盘（2026-12-02 用户要求：从设置挪到顶栏，平时只显示数字，点开看全部、可清空）。
  const [confidentCloseTrayAnchor, setConfidentCloseTrayAnchor] = useState<{ top: number; left: number } | null>(null)
  const updateConfidentCloseLog = useCallback(
    (update: (current: ConfidentCloseLogEntry[]) => ConfidentCloseLogEntry[]) =>
      setConfidentCloseLog((current) => {
        const next = update(current)
        saveConfidentCloseLog(next)
        return next
      }),
    [],
  )
  const workspaceOpenRequestRef = useRef(new Map<string, string>())
  const [weatherCityDraft, setWeatherCityDraft] = useState('')
  const [weatherCitySuggestions, setWeatherCitySuggestions] = useState<CitySuggestion[]>([])
  const [weatherCitySuggestionsOpen, setWeatherCitySuggestionsOpen] = useState(false)
  const [weatherCitySelectedIndex, setWeatherCitySelectedIndex] = useState(0)
  const weatherCityTimerRef = useRef<number>(0)
  const weatherCityWrapperRef = useRef<HTMLDivElement>(null)
  const onboardingText = useMemo(() => getOnboardingText(onboardingLanguage), [onboardingLanguage])
  const activeTab = appState.settings.activeTopTab
  const settingsOpen = activeTab === 'settings'
  const routingOpen = activeTab === 'routing'
  // 中转站条目下那行近 1 小时健康度（docs/specs/relay-health-and-waste B2）；只在中转站列表打开时拉。
  const relayHealth = useRelayHealthEntries(routingOpen && routingSubTab === 'providers')
  const historyProxyStats = proxyStats?.history ?? emptyProxyStatsCounts
  const currentProxyStats = proxyStats?.currentSession ?? emptyProxyStatsCounts
  const displayedProxyStats = proxyStatsRange === 'session' ? currentProxyStats : historyProxyStats
  const topTabs = useMemo<ReadonlyArray<{ id: TopTabName; label: string }>>(
    () => [
      { id: 'ambience', label: topTabText.ambience },
      { id: 'routing', label: topTabText.routing },
      { id: 'settings', label: topTabText.settings },
    ],
    [topTabText],
  )
  const visibleColumns = useMemo(
    () => appState.columns.filter((column) => column.docked !== true),
    [appState.columns],
  )
  const dockedColumns = useMemo(
    () => selectDockedColumnsInOrder(appState.columns),
    [appState.columns],
  )
  const dockedChips = useMemo(
    () =>
      dockedColumns.map((column) => ({
        column,
        label: column.workspacePath.split(/[/\\]/).filter(Boolean).at(-1) ?? column.title,
        status: selectDockedColumnActivity(column, isRemoteTabsHidden(column.id)),
      })),
    [dockedColumns],
  )
  const draggingDockedColumnIdRef = useRef<string | null>(null)
  const dockedChipsLayoutSignature = `${dockedChips
    .map(({ column, label, status }) => `${column.id}:${label}:${status.unread.length ? 1 : 0}`)
    .join('|')}#${columnDragInFlight ? 1 : 0}#${appState.settings.language}`
  useTopbarChipDensity(topbarTabListRef, dockedChipsLayoutSignature)

  useEffect(() => {
    // dragstart 走冒泡阶段：WorkspaceColumn 的 React handler 已经 writeDragPayload，
    // 这里才能从 peekDragPayload 认出"拖的是一列"。drop / dragend 同样走冒泡，
    // 让落区自己的 onDrop 先于这里的收尾执行。
    const handleDragStart = () => {
      if (peekDragPayload()?.type === 'column') {
        setColumnDragInFlight(true)
      }
    }
    const handleDragFinish = () => {
      setColumnDragInFlight(false)
      setDockZoneOver(false)
    }
    // 症状：文件拖到窗口任意非落区松手，Chromium 默认导航到 file://，整个界面被替换。
    // 根因：当时主进程没有 will-navigate 守卫（2026-11-20 已补，#443），pane / 看板的 onDrop 对不认识的 payload 也不 preventDefault。
    //   守卫补上后这层仍保留：守卫是兜底，在这里吞掉就不会走到被拦截再记一条告警日志那一步。
    // composer 自己的 drop 先 stopPropagation 落地路径（SPEC composer-drop-file-path），其余带 Files 的一律吞掉。
    const swallowStrayFileDrag = (event: globalThis.DragEvent) => {
      if (Array.from(event.dataTransfer?.types ?? []).includes('Files')) {
        event.preventDefault()
      }
    }
    document.addEventListener('dragstart', handleDragStart)
    document.addEventListener('dragend', handleDragFinish)
    document.addEventListener('drop', handleDragFinish)
    document.addEventListener('dragover', swallowStrayFileDrag)
    document.addEventListener('drop', swallowStrayFileDrag)
    return () => {
      document.removeEventListener('dragstart', handleDragStart)
      document.removeEventListener('dragend', handleDragFinish)
      document.removeEventListener('drop', handleDragFinish)
      document.removeEventListener('dragover', swallowStrayFileDrag)
      document.removeEventListener('drop', swallowStrayFileDrag)
    }
  }, [])

  useEffect(() => {
    if (!columnDragInFlight) {
      return
    }
    // Electron 会丢 dragend（pitfall 132）：没有这个看门狗，落区会永久留在顶栏上。
    // releaseDragPayloadIfStale 只在拖拽真的停止活动 800ms 后才释放，不会误杀飞行中的拖拽（pitfall 196）。
    const timer = window.setInterval(() => {
      if (releaseDragPayloadIfStale(Date.now())) {
        setColumnDragInFlight(false)
        setDockZoneOver(false)
      }
    }, 500)
    return () => window.clearInterval(timer)
  }, [columnDragInFlight])

  const resolveTopbarDockInsertion = useCallback(
    (event: DragEvent<HTMLElement>, excludeId?: string): DockInsertion | null => {
      const list = topbarTabListRef.current
      if (!list) {
        return null
      }
      const chips = Array.from(list.querySelectorAll<HTMLElement>('.app-topbar-docked-column'))
        .filter((element) => element.dataset.columnId)
        .map((element) => {
          const rect = element.getBoundingClientRect()
          return {
            id: element.dataset.columnId as string,
            left: rect.left,
            right: rect.right,
            top: rect.top,
            bottom: rect.bottom,
          }
        })
      if (event.target instanceof Element && event.target.closest('.app-topbar-dock-zone')) {
        // 拖工作区落在落区 = 照旧追加到最后；拖 chip 落在落区 = 移到最后。
        const last = excludeId === undefined ? undefined : chips.filter((chip) => chip.id !== excludeId).at(-1)
        return last ? { targetId: last.id, placement: 'after' } : null
      }
      return resolveDockInsertion(chips, { x: event.clientX, y: event.clientY }, excludeId)
    },
    [],
  )

  const handleTopbarDockDragOver = useCallback(
    (event: DragEvent<HTMLElement>) => {
      const draggedChipId = draggingDockedColumnIdRef.current
      const isColumnDrag = draggedChipId === null && readDragPayload(event)?.type === 'column'
      if (draggedChipId === null && !isColumnDrag) {
        return
      }
      event.preventDefault()
      event.dataTransfer.dropEffect = 'move'
      setDockZoneOver(
        isColumnDrag && event.target instanceof Element && event.target.closest('.app-topbar-dock-zone') !== null,
      )
      const next = resolveTopbarDockInsertion(event, draggedChipId ?? undefined)
      setDockInsertion((previous) =>
        previous?.targetId === next?.targetId && previous?.placement === next?.placement ? previous : next,
      )
    },
    [resolveTopbarDockInsertion],
  )

  const handleTopbarDockDragLeave = useCallback((event: DragEvent<HTMLElement>) => {
    const nextTarget = event.relatedTarget
    if (nextTarget instanceof Node && event.currentTarget.contains(nextTarget)) {
      return
    }
    setDockZoneOver(false)
    setDockInsertion(null)
  }, [])

  const availableQuickToolModels = useMemo(
    () => getAvailableQuickToolModels(appState.settings, appState.columns),
    [appState.settings, appState.columns],
  )

  // 统计卡走模块级快照而不是 props，理由见 src/stats-card-source.ts 顶部注释。
  // 这里只是一次 O(1) 赋值，故意不做条件判断——漏一次就等于统计卡看到旧数据。
  publishStatsSource(
    appState.columns,
    appState.sessionHistory,
    appState.settings.autoUrgeProfiles.map((profile) => profile.message),
  )
  const autoUrgeProfileTemplate =
    appState.settings.autoUrgeProfiles[appState.settings.autoUrgeProfiles.length - 1] ?? null
  const activeAutoUrgeProfile =
    appState.settings.autoUrgeProfiles.find(
      (profile) => profile.id === appState.settings.autoUrgeActiveProfileId,
    ) ??
    appState.settings.autoUrgeProfiles[0] ??
    null
  const isDesktopRuntime = typeof window !== 'undefined' && typeof window.electronAPI !== 'undefined'
  const desktopPlatform = useMemo(() => {
    if (!isDesktopRuntime || typeof navigator === 'undefined') {
      return 'unknown'
    }

    const userAgent = navigator.userAgent.toLowerCase()

    if (userAgent.includes('windows')) {
      return 'win32'
    }

    if (userAgent.includes('mac os')) {
      return 'darwin'
    }

    if (userAgent.includes('linux')) {
      return 'linux'
    }

    return 'unknown'
  }, [isDesktopRuntime])
  const usesCustomWindowFrame = desktopPlatform === 'win32' || desktopPlatform === 'linux'
  const desktopPlatformClass = desktopPlatform === 'unknown' ? '' : ` is-${desktopPlatform}`

  const activeStreamsRef = useRef(new Map<string, ActiveStream>())
  const queuedSendEdits = useRef(new QueuedSendEdits())
  const queuedSendRequestsRef = useRef(
    new Map<string, QueuedSendRequest[]>(),
  )
  const queueFollowUpDuringStreamRef = useRef(new Map<string, boolean>())
  const pendingAskUserDuringStreamRef = useRef(new Map<string, boolean | 'async'>())
  // 存 fire 而不只是 timer id：服务端可能回话说"终态我刻意推迟了，最长 N 毫秒"，
  // 此时要把这个兜底原地顺延而不是取消，所以必须留着原来的收尾动作重新挂一次。
  const stopCompletionFallbackTimersRef = useRef(
    new Map<string, { timer: number; fire: () => void }>(),
  )
  const stoppedRunReasonRef = useRef(new Map<string, StoppedRunReason>())
  // 按 streamId 记 stop 回执：'pending' = stop 还没回，'soft' / 'hard' = 服务端回报的停法。
  // 只给「没等到 done 的本地兜底收尾」用，终态走正常 done 时条目随之删除。
  const stopAckByStreamIdRef = useRef(new Map<string, 'pending' | 'soft' | 'hard'>())
  const runStartedAtRef = useRef(new Map<string, number>())
  const appStateRef = useRef(appState)
  const activePaneTargetRef = useRef<PaneTarget | null>(null)
  const [settingsTarget, setSettingsTarget] = useState<PaneTarget | null>(null)
  const streamRetryCountRef = useRef(new Map<string, number>())
  // 占位符错误（不占预算）的连续次数，只用来退避；与 streamRetryCountRef 同生共死。
  const transientRetryStreakRef = useRef(new Map<string, number>())
  // 断线后「在等下一次续传」的可撤销句柄；停止要先撤它（原因见 createStreamRecoveryRetryScheduler）。
  const streamRecoveryRetrySchedulerRef = useRef(
    createStreamRecoveryRetryScheduler<number>({
      setTimer: (run, delayMs) => window.setTimeout(run, delayMs),
      clearTimer: (handle) => window.clearTimeout(handle),
    }),
  )
  const finalizeStoppedStreamWithoutServerAckRef = useRef<
    ((columnId: string, cardId: string, reason: StoppedRunReason) => void) | null
  >(null)
  const resumeSessionLoopCountRef = useRef(new Map<string, number>())
  const freshRecoveryAttemptRef = useRef(new Set<string>())
  // 卡 id：会话是被断线恢复清掉的（recoverLiveStream 清会话重开），之后还没接上新会话。
  // 这期间用户再发的消息又要带着整段历史重开，同样记进「额外消耗」（docs/specs/token-waste-indicator）；
  // 换模型 / 换 provider 那种用户自己要的重开不在这里，不算。
  const sessionClearedByRecoveryRef = useRef(new Set<string>())
  // 卡 id → 被中转站屏蔽的会话号（shared/relay-session-blocked.ts）。recoverLiveStream 靠它把
  // 这张卡之后的每一种恢复都改成「用可见历史重开」；卡换到新会话后这条记录自然不再命中。
  const relayBlockedSessionRef = useRef(new Map<string, string>())
  // 「额外消耗」账本记账器（docs/specs/relay-health-and-waste B1）：回合收尾时由 settleRunEndForCard 调用，
  // 按当时的设置和卡片认出这一回合跑在哪个中转站上，再交给服务端按天累加。
  useEffect(() => {
    setTurnWasteRecorder((cardId, provider, waste) => {
      const state = appStateRef.current
      const card = state.columns
        .flatMap((column) => Object.values(column.cards ?? {}))
        .find((candidate) => candidate.id === cardId)
      const relay = resolveTurnRelay(state.settings, provider, card?.model, card?.profileId)
      void recordTurnWaste({ at: Date.now(), provider, relayKey: relay.key, relayLabel: relay.label, waste }).catch(
        () => undefined,
      )
    })
    return () => setTurnWasteRecorder(undefined)
  }, [])
  // 卡 id → 上一次手动「重连」/兜底续传原地续的那个会话号（resolveManualRecoveryPlan 的逃生舱判据）。
  // 一轮正常收尾或用户发新消息时随兜底续传的计数一起清掉。
  const inPlaceResumeRecoveryRef = useRef(new Map<string, string>())
  // 当前这条流有没有真实进展（文本/工具，不含 reasoning 和 session 握手），
  // 供 resolveNextFailedResumeSessionAttempt 区分「连环死」与「隔很久各抽一次」。
  const streamMeaningfulProgressRef = useRef(new Set<string>())
  const streamRecoveryTurnRef = useRef(new Map<string, StreamRecoveryTurnSnapshot>())
  const localRecoveryStatsRef = useRef(new Map<string, LocalRecoveryStatsState>())
  const [cardRecoveryStatuses, setCardRecoveryStatuses] = useState<
    ReadonlyMap<string, CardRecoveryStatus>
  >(() => new Map())
  // 等待只临时替换状态栏文案。原来的重连次数、恢复判据和聊天记录都不受它影响。
  const [codexWaits, setCodexWaits] = useState<
    ReadonlyMap<string, Extract<CardRecoveryStatus, { kind: 'codex-wait' }>>
  >(() => new Map())
  const waitRecoveryRef = useRef(new Map<string, { stoppedId: string; startingId?: string }>())
  const displayedStreamStatuses = useMemo(() => {
    if (!codexWaits.size) return cardRecoveryStatuses
    return new Map([...cardRecoveryStatuses, ...codexWaits])
  }, [cardRecoveryStatuses, codexWaits])
  // 卡片主动停止、关闭或接入新流时一并撤掉旧提示。异步回调只能撤自己的提示。
  const clearCodexWait = useCallback((cardId: string, streamId?: string) => {
    setCodexWaits((current) => {
      const wait = current.get(cardId)
      if (!wait || (streamId !== undefined && wait.streamId !== streamId)) return current
      const next = new Map(current)
      next.delete(cardId)
      return next
    })
  }, [])
  const [queuedSendSummaries, setQueuedSendSummaries] = useState<
    ReadonlyMap<string, QueuedSendSummary>
  >(() => new Map())
  const recoveryResumedTimersRef = useRef(new Map<string, ReturnType<typeof setTimeout>>())
  const updateRecoveryStatus = useCallback(
    (
      cardId: string,
      updater: (previous: CardRecoveryStatus | undefined) => CardRecoveryStatus | undefined,
    ) => {
      setCardRecoveryStatuses((current) => {
        const previous = current.get(cardId)
        const next = updater(previous)
        if (previous === next) return current
        const copy = new Map(current)
        if (next === undefined) copy.delete(cardId)
        else copy.set(cardId, next)
        return copy
      })
    },
    [],
  )
  const clearRecoveryResumedTimer = useCallback((cardId: string) => {
    const timer = recoveryResumedTimersRef.current.get(cardId)
    if (timer !== undefined) {
      clearTimeout(timer)
      recoveryResumedTimersRef.current.delete(cardId)
    }
  }, [])
  const markRecoveryReconnecting = useCallback(
    (cardId: string, retryCount: number, maxAttempts = defaultRecoverableStreamRetryLimit) => {
      clearRecoveryResumedTimer(cardId)
      updateRecoveryStatus(cardId, (previous) =>
        computeRecoveryStatusAfterRetryScheduled(retryCount, maxAttempts, previous),
      )
    },
    [clearRecoveryResumedTimer, updateRecoveryStatus],
  )
  const markRecoveryResumedIfActive = useCallback(
    (cardId: string) => {
      updateRecoveryStatus(cardId, (previous) => {
        const next = computeRecoveryStatusAfterSuccess(previous)
        if (
          next?.kind === 'resumed' &&
          (previous?.kind === 'reconnecting' || previous?.kind === 'native-reconnecting')
        ) {
          clearRecoveryResumedTimer(cardId)
          const timer = setTimeout(() => {
            recoveryResumedTimersRef.current.delete(cardId)
            updateRecoveryStatus(cardId, (inner) =>
              inner?.kind === 'resumed' ? undefined : inner,
            )
          }, 2000)
          recoveryResumedTimersRef.current.set(cardId, timer)
        }
        return next
      })
    },
    [clearRecoveryResumedTimer, updateRecoveryStatus],
  )
  const markRecoveryFailed = useCallback(
    (cardId: string, streamId?: string) => {
      clearRecoveryResumedTimer(cardId)
      updateRecoveryStatus(cardId, () => computeRecoveryStatusAfterFinalFailure(streamId))
    },
    [clearRecoveryResumedTimer, updateRecoveryStatus],
  )
  // 症状：中转站长时间抽风时，短间隔断线续传预算一用完，卡片就永久停在「重连失败」。
  // 2026-10-16 用户需求：永远不要真正的错误中断状态 —— 终态报错改为按 5/10/…/30 分钟
  // 退避的无限兜底续传；用户发新消息、手动续传或一轮正常收尾即撤销/清零。
  const cancelFallbackRetry = useCallback((cardId: string, options?: { resetCount?: boolean }) => {
    if (options?.resetCount) {
      inPlaceResumeRecoveryRef.current.delete(cardId)
    }
    const entry = fallbackRetryRef.current.get(cardId)
    if (!entry) {
      return
    }
    if (entry.timer !== undefined) {
      window.clearTimeout(entry.timer)
      entry.timer = undefined
    }
    if (options?.resetCount) {
      fallbackRetryRef.current.delete(cardId)
    }
  }, [])
  const scheduleFallbackRetry = useCallback(
    (columnId: string, cardId: string, streamId?: string) => {
      // 「失败后自动重试」关掉时不再排期：卡片直接停在「重连失败 · 手动续传」，
      // 由用户决定什么时候再试。默认开启（老存档缺这个字段也走开启）。
      if (!isFallbackRetryEnabled(appStateRef.current.settings)) {
        markRecoveryFailed(cardId, streamId)
        return
      }
      cancelFallbackRetry(cardId)
      const previous = fallbackRetryRef.current.get(cardId)
      const failureCount = (previous?.failureCount ?? 0) + 1
      const now = Date.now()
      const firstFailedAt = previous?.firstFailedAt ?? now
      let retryAt = now + getFallbackRetryDelayMs(failureCount)
      // 备用接口自动切换（docs/specs/provider-profile-failover）：有可切目标时，退避别越过切换时刻，
      // 到点由定时器先把这张卡切到下一个接口再续传。
      const scheduledState = appStateRef.current
      const scheduledCard = getColumnById(scheduledState.columns, columnId)?.cards[cardId]
      // 失败动作会锁定计划结果。仅在锁定前为本轮排期的定时器可重新结算，普通追问不能改写原结果。
      const scheduledPromptId = hasPendingScheduledRun(scheduledState, cardId)
        ? scheduledCard?.messages.findLast(message => message.role === 'user')?.id
        : undefined
      if (scheduledCard && resolveCardFailoverTarget(scheduledState.settings, scheduledCard)) {
        const failoverAt = firstFailedAt + scheduledState.settings.providerFailoverMinutes * 60_000
        retryAt = Math.min(retryAt, Math.max(now + 1_500, failoverAt))
      }
      const entry: { timer?: number; failureCount: number; firstFailedAt: number } = { failureCount, firstFailedAt }
      entry.timer = window.setTimeout(() => {
        entry.timer = undefined
        const liveCard = getColumnById(appStateRef.current.columns, columnId)?.cards[cardId]
        if (!liveCard) {
          fallbackRetryRef.current.delete(cardId)
          return
        }
        if (liveCard.status === 'streaming') {
          return
        }
        if (!shouldFireScheduledFallbackRetry(appStateRef.current.settings, liveCard.status)) {
          // 排期之后用户关掉了「失败后自动重试」：放弃这次自动续传，回到「重连失败 · 手动续传」。
          fallbackRetryRef.current.delete(cardId)
          markRecoveryFailed(cardId, streamId)
          return
        }
        if (
          isProviderFailoverDue(entry.firstFailedAt, Date.now(), appStateRef.current.settings.providerFailoverMinutes) &&
          applyProviderFailoverRef.current?.(columnId, cardId)
        ) {
          // 换了接口：失败计时和退避次数从零开始。
          entry.failureCount = 0
          entry.firstFailedAt = Date.now()
        }
        void manuallyRecoverStreamRef.current?.(columnId, cardId, scheduledPromptId)
      }, retryAt - Date.now())
      fallbackRetryRef.current.set(cardId, entry)
      clearRecoveryResumedTimer(cardId)
      updateRecoveryStatus(cardId, () => ({
        ...computeRecoveryStatusAfterFinalFailure(streamId),
        autoRetryAt: retryAt,
        autoRetryAttempt: failureCount,
      }))
    },
    [cancelFallbackRetry, clearRecoveryResumedTimer, markRecoveryFailed, updateRecoveryStatus],
  )
  useEffect(() => {
    const retries = fallbackRetryRef.current
    return () => {
      for (const entry of retries.values()) {
        if (entry.timer !== undefined) window.clearTimeout(entry.timer)
      }
    }
  }, [])
  // Any genuinely new stream on this card retires a sticky `failed` banner from a
  // previous, dead stream. Without this the card can be visibly working again
  // (Claude keepalive unsolicited turn, or any future re-stream entrypoint) while
  // still showing "重连失败" — see shouldClearRecoveryStatusForNewStream.
  const clearRecoveryStatusForNewStream = useCallback(
    (cardId: string, streamId: string) => {
      updateRecoveryStatus(cardId, (previous) =>
        shouldClearRecoveryStatusForNewStream(previous, streamId) ? undefined : previous,
      )
    },
    [updateRecoveryStatus],
  )
  const clearRecoveryStatusIfAllowed = useCallback(
    (cardId: string) => {
      updateRecoveryStatus(cardId, (previous) =>
        shouldClearRecoveryStatusOnStreamIdle(previous) ? undefined : previous,
      )
      clearRecoveryResumedTimer(cardId)
    },
    [clearRecoveryResumedTimer, updateRecoveryStatus],
  )
  const forceResetRecoveryStatus = useCallback(
    (cardId: string) => {
      clearRecoveryResumedTimer(cardId)
      updateRecoveryStatus(cardId, () => undefined)
    },
    [clearRecoveryResumedTimer, updateRecoveryStatus],
  )
  const sendMessageRef = useRef<(
    (
      columnId: string,
      cardId: string,
      prompt: string,
      attachments: ImageAttachment[],
      options?: SendMessageOptions,
    ) => Promise<void>
  ) | null>(null)
  // 这张卡刚由 App 发过一次自动压缩：紧接着的那条用户消息不再压，压失败了也不会连环重压。
  const autoCompactAttemptedRef = useRef(new Set<string>())
  const flushReadyWakeTimersRef = useRef<(() => void) | null>(null)
  // 每个 `${cardId}:${workflowThreadId}` 只叫醒一次父卡（见 workflow-failure-wake.ts）。
  const workflowFailureWakesSentRef = useRef(new Set<string>())
  const fireAutomationBoardTemplateTriggerRef = useRef<
    ((columnId: string, boardCardId: string, templateId: string) => void) | null
  >(null)
  const evaluateAutomationBoardTemplateTriggersRef = useRef<((settledCardId: string) => void) | null>(
    null,
  )
  // 触发器要在复用实例前把模板的模型追平，而换模型的回调定义在它后面（换模型
  // 依赖 getColumnCard/persistAfterAction 这一串）。ref 转发是这个文件里既有的
  // 破环写法，与 sendMessageRef 同一套。
  const changeCardModelSelectionRef = useRef<
    | ((
        columnId: string,
        cardId: string,
        provider: Provider,
        model: string,
        rememberGlobalPreference?: boolean,
      ) => void)
    | null
  >(null)
  const wakeTimerCompletionTimersRef = useRef(new Map<string, number>())
  // 原生会话检查在 streaming 之前。只标记真正准备开跑的发送，不把本地命令算成新一轮。
  const pendingTurnStartsRef = useRef(new Map<string, { count: number }>())
  const cancelStableCompletion = useCallback((cardId: string) => {
    const timer = wakeTimerCompletionTimersRef.current.get(cardId)
    if (timer !== undefined) {
      window.clearTimeout(timer)
      wakeTimerCompletionTimersRef.current.delete(cardId)
    }
  }, [])
  const confidentCloseTimersRef = useRef(new Map<string, number>())
  const scheduleConfidentCloseRef = useRef<((columnId: string, cardId: string) => void) | null>(null)
  // agent 声明未完成：每张卡连续自动自查了几次 / 哪个截止时间已经发过自查。
  const agentPendingFiredRef = useRef(new Map<string, string>())
  const allAgentsDoneSoundTimerRef = useRef<number | null>(null)
  const workspaceDoneSoundTimersRef = useRef(new Map<string, number>())
  const recoverLiveStreamRef = useRef<(
    (
      columnId: string,
      cardId: string,
      options?: RecoverLiveStreamOptions,
    ) => Promise<boolean>
  ) | null>(null)
  const manuallyRecoverStreamRef = useRef<((columnId: string, cardId: string, scheduledPromptId?: string) => Promise<boolean>) | null>(null)
  // 兜底重试（fallback-retry.ts）：每张卡一个待触发的定时器 + 已连续失败次数。
  const fallbackRetryRef = useRef(new Map<string, { timer?: number; failureCount: number; firstFailedAt?: number }>())
  // 到点把这张卡切到下一个备用接口；成功切换返回 true（定义在 applyActions 之后，经 ref 调用）。
  const applyProviderFailoverRef = useRef<((columnId: string, cardId: string) => boolean) | null>(null)
  const routingImportInputRef = useRef<HTMLInputElement | null>(null)
  const onboardingAutoSetupStartedRef = useRef(false)
  const hydrateRequestIdRef = useRef(0)
  const hydrateRef = useRef<(() => Promise<void>) | null>(null)
  // Streaming delta buffer: coalesces per-token SSE deltas into a single
  // dispatch window to avoid re-rendering on every character when several
  // sessions stream at once.
  const deltaBufferRef = useRef(
    new Map<string, StreamDeltaBufferEntry>(),
  )
  const streamRenderFlushHandleRef = useRef<number | null>(null)
  const streamRenderCycleColumnIdsRef = useRef<string[]>([])
  const streamRenderInteractionDeferralStartedAtRef = useRef<number | null>(null)
  const lastStreamRenderInteractionAtRef = useRef(Number.NEGATIVE_INFINITY)
  const activityBufferRef = useRef(
    new Map<string, StreamActivityBufferEntry>(),
  )
  // Forensics counter: edits activities received per card during the live
  // stream. If the turn ends with edits received but zero edits messages in
  // state, something between onActivity and the reducer ate them — log loudly
  // so the next occurrence in the wild is attributable (真实事故取证缺口).
  const streamEditsActivityCountRef = useRef(new Map<string, number>())

  // 症状：点「重连」后卡片永久挂在「生成中」，停止键也没用（2026-11-20 现场卡了近 9 小时）。
  // 根因：applyActions 同步把新状态写进 appStateRef，React 稍后才渲染。上一帧的这个 effect
  //   若在中间触发，会把 ref 冲回旧状态；此时 requestChat 的回执到达，stale-response-guard
  //   读到「卡上的 streamId 不是我」就把刚启动 7ms 的新流停掉，下一帧提交后卡片又认回这条死流。
  //   探针 32 种回执时序里 2 种复现。
  // 为什么不能直接删掉回写：reducer 在 React 里会重跑一遍，ref 要以渲染结果为准对齐；
  //   所以只在「这一帧已包含全部已应用的 action」时才回写，落后的帧跳过。
  useEffect(() => {
    if (renderedActionSeq === appliedActionSeqRef.current) {
      appStateRef.current = appState
    }
    updateLatestKnownAppState(appStateRef.current)
  }, [appState, renderedActionSeq])

  // Stuck-pane crime-scene capture: Ctrl+Shift+F9 dumps focus/pane/hit-test
  // state to logs/, and repeated rescue firings auto-dump. This is how a
  // misroute recurrence in the wild finally becomes attributable instead of
  // symptom-guessed (docs/specs/composer-focus-loss/investigation.md §3.8).
  useEffect(() => installStuckPaneForensics(), [])

  // File tree rename/move: open editor tabs follow the entry to its new path.
  // Retarget the model cache + live editor handles BEFORE dispatching, so the
  // old editor's unmount cleanups (park model, unmount-save) already see the
  // new path instead of recreating the old file (see retargetTextEditorPaths).
  useEffect(() => {
    if (typeof window === 'undefined') {
      return
    }

    const handleEntryMoved = (event: Event) => {
      const detail = (event as CustomEvent<WorkspaceEntryMovedDetail>).detail
      if (!detail?.workspacePath || !detail.fromPath || !detail.toPath) {
        return
      }

      retargetTextEditorPaths(detail.workspacePath, detail.fromPath, detail.toPath)
      dispatch({
        type: 'remapEditorTabPaths',
        workspacePath: detail.workspacePath,
        fromPath: detail.fromPath,
        toPath: detail.toPath,
      })
    }

    window.addEventListener(WORKSPACE_ENTRY_MOVED_EVENT, handleEntryMoved)
    return () => window.removeEventListener(WORKSPACE_ENTRY_MOVED_EVENT, handleEntryMoved)
  }, [])

  useEffect(() => {
    const markInteraction = () => {
      lastStreamRenderInteractionAtRef.current = performance.now()
    }
    const interactionEvents: Array<keyof WindowEventMap> = [
      'pointerdown',
      'click',
      'keydown',
      'input',
      'compositionstart',
      'compositionupdate',
      'compositionend',
      'wheel',
    ]
    const listenerOptions: AddEventListenerOptions = { capture: true, passive: true }

    for (const eventName of interactionEvents) {
      window.addEventListener(eventName, markInteraction, listenerOptions)
    }

    return () => {
      for (const eventName of interactionEvents) {
        window.removeEventListener(eventName, markInteraction, true)
      }
    }
  }, [])

  // The panel-unmount probe needs the data-layer truth (appStateRef, updated
  // synchronously in applyActions) to tell "render dropped a tab the data
  // still holds" (React lane divergence) apart from a real tab removal.
  useEffect(() => {
    registerForensicsAppStateTruth(() => appStateRef.current)
    return () => registerForensicsAppStateTruth(null)
  }, [])

  useEffect(() => {
    if (!usesCustomWindowFrame) {
      return
    }

    let cancelled = false
    void isWindowMaximized().then((maximized) => {
      if (!cancelled) {
        setWindowMaximized(maximized)
      }
    }).catch(() => undefined)

    const unsubscribe = onWindowMaximizedChanged((maximized) => {
      if (!cancelled) {
        setWindowMaximized(maximized)
      }
    })

    return () => {
      cancelled = true
      unsubscribe()
    }
  }, [usesCustomWindowFrame])

  useEffect(() => {
    if (!routingOpen || routingSubTab !== 'proxy') {
      return
    }

    let cancelled = false
    const since = proxyStatsRange === '1h' ? Date.now() - 3_600_000
      : proxyStatsRange === '24h' ? Date.now() - 86_400_000
      : undefined

    const poll = () => {
      void fetchProxyStats(since).then((stats) => {
        if (!cancelled) setProxyStats(stats)
      }).catch(() => undefined)
    }

    poll()
    const handle = window.setInterval(poll, 5_000)
    return () => { cancelled = true; window.clearInterval(handle) }
  }, [routingOpen, routingSubTab, proxyStatsRange])

  useEffect(() => {
    if (!clearUserDataDialogOpen) {
      return
    }

    const previousOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !clearUserDataPending) {
        setClearUserDataDialogOpen(false)
      }
    }

    window.addEventListener('keydown', handleKeyDown)
    return () => {
      window.removeEventListener('keydown', handleKeyDown)
      document.body.style.overflow = previousOverflow
    }
  }, [clearUserDataDialogOpen, clearUserDataPending])

  useEffect(() => {
    if (!codexFastModeDialogOpen) {
      return
    }

    const previousOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setCodexFastModeDialogOpen(false)
      }
    }

    window.addEventListener('keydown', handleKeyDown)
    return () => {
      window.removeEventListener('keydown', handleKeyDown)
      document.body.style.overflow = previousOverflow
    }
  }, [codexFastModeDialogOpen])

  const openClearUserDataDialog = useCallback(() => {
    setClearUserDataDialogOpen(true)
  }, [])

  const closeClearUserDataDialog = useCallback(() => {
    if (clearUserDataPending) {
      return
    }
    setClearUserDataDialogOpen(false)
  }, [clearUserDataPending])

  const handleClearUserData = useCallback(() => {
    setClearUserDataPending(true)
    void clearUserData().catch(() => {
      setClearUserDataPending(false)
      setClearUserDataDialogOpen(false)
    })
  }, [])

  const {
    persistImmediately,
    flushPendingState,
    persistQueued,
    lastSavedSnapshot,
    lastQueuedSnapshot,
    lastSavedState,
    lastQueuedState,
  } = usePersistence(appState, appStateRef, loadStatus, setSaveStatus)

  const commitLoadedState = useCallback((
    state: AppState,
    recovery: {
      startup: StartupStateRecovery | null
      recentCrash: RecentCrashRecovery | null
      interruptedSessions: InterruptedSessionRecovery | null
      promptVault?: PromptVaultEntry | null
    } = {
      startup: null,
      recentCrash: null,
      interruptedSessions: null,
    },
  ) => {
    const restoredQueuedSends = buildQueuedSendRuntimeState(state.columns)
    queuedSendEdits.current.clear()
    queuedSendRequestsRef.current = restoredQueuedSends.queues
    setQueuedSendSummaries(restoredQueuedSends.summaries)
    appStateRef.current = state
    updateLatestKnownAppState(state)
    void syncRuntimeSettings(state.settings).catch(() => undefined)
    const snapshot = getPersistenceVersion(state)
    lastSavedSnapshot.current = snapshot
    lastQueuedSnapshot.current = snapshot
    lastSavedState.current = state
    lastQueuedState.current = state
    setOnboardingCandidate(isFirstOpenState(state))
    setOnboardingInitialized(false)
    setOnboardingOpen(false)
    setOnboardingLanguage(state.settings.language)
    setOnboardingStatus(null)
    setOnboardingImportState('idle')
    setOnboardingImportNotice(null)
    setOnboardingImportError(null)
    setOnboardingSetupSkipped(false)
    setLoadError(null)
    setSaveStatus('saved')
    setStartupRecovery(recovery.startup)
    setRecentCrashRecovery(recovery.recentCrash)
    setInterruptedSessionRecovery(recovery.interruptedSessions)
    setPromptVaultOffer(recovery.promptVault ?? null)
    setStateRecoveryError(null)
    setRecentCrashActionError(null)
    setInterruptedSessionActionError(null)
    setInterruptedSessionActionPending(false)

    dispatch({ type: 'replace', state })
    appliedActionSeqRef.current += 1
    setRenderedActionSeq(appliedActionSeqRef.current)
    setLoadStatus('ready')
  }, [
    lastQueuedSnapshot,
    lastQueuedState,
    lastSavedSnapshot,
    lastSavedState,
  ])

  const applyActions = useCallback((requested: IdeAction[]) => {
    if (requested.length === 0) {
      return appStateRef.current
    }

    // 2026-12-17：插话回执能越过更早收到的命令。不能按事件来源逐个补 flush：
    // 在写入新条目的共同入口，先插入该卡待落地的活动，其他卡仍按列分帧。
    const buffer = activityBufferRef.current
    const actions = buffer.size ? requested.flatMap<IdeAction>(action => {
      if (action.type !== 'appendMessages' && action.type !== 'upsertMessages') return action
      const pending = takeStreamActivitiesForCard(buffer, action.cardId)
      return pending ? [pending, action] : action
    }) : requested
    const nextState = actions.reduce(ideReducer, appStateRef.current)
    appStateRef.current = nextState
    recordAppliedActionsForForensics(actions.map((action) => action.type))
    if (actions.some((action) => shouldSyncRuntimeSettings(action))) {
      void syncRuntimeSettings(nextState.settings).catch(() => undefined)
    }

    for (const action of actions) {
      // 上一轮的稳定窗口不能替下一轮（包括刚启动又被停止的回合）确认完成。
      // 本地 /model、/agent 也会追加消息，只有实际开跑或重置才取消旧计时器。
      if (action.type === 'resetCardConversation' ||
          (action.type === 'updateCard' && action.patch.status === 'streaming')) {
        cancelStableCompletion(action.cardId)
        if (action.type === 'resetCardConversation') pendingTurnStartsRef.current.delete(action.cardId)
      }
      dispatch(action)
    }
    appliedActionSeqRef.current += 1
    setRenderedActionSeq(appliedActionSeqRef.current)

    return nextState
  }, [cancelStableCompletion])

  const applyAction = useCallback((action: IdeAction) => applyActions([action]), [applyActions])

  const dockColumnWithAnimation = useCallback(
    (columnId: string, insertion?: DockInsertion | null, dropPoint?: { x: number; y: number } | null) => {
      const animation = captureColumnDockAnimation(columnId, dropPoint)
      applyAction({
        type: 'dockColumn',
        columnId,
        ...(insertion ? { targetColumnId: insertion.targetId, placement: insertion.placement } : {}),
      })
      playColumnDockAnimation(animation)
    },
    [applyAction],
  )

  const undockColumnWithAnimation = useCallback(
    (columnId: string) => {
      const animation = captureColumnUndockAnimation(columnId)
      applyAction({ type: 'undockColumn', columnId })
      playColumnUndockAnimation(animation)
    },
    [applyAction],
  )

  const handleTopbarDockDrop = useCallback(
    (event: DragEvent<HTMLElement>) => {
      const draggedChipId = draggingDockedColumnIdRef.current
      const payload = draggedChipId === null ? readDragPayload(event) : null
      if (draggedChipId === null && payload?.type !== 'column') {
        return
      }
      event.preventDefault()
      const insertion = resolveTopbarDockInsertion(event, draggedChipId ?? undefined)
      if (draggedChipId !== null) {
        draggingDockedColumnIdRef.current = null
        setDraggingDockedChipId(null)
        if (insertion) {
          applyAction({
            type: 'reorderDockedColumn',
            columnId: draggedChipId,
            targetColumnId: insertion.targetId,
            placement: insertion.placement,
          })
        }
      } else if (payload?.type === 'column') {
        dockColumnWithAnimation(payload.columnId, insertion, { x: event.clientX, y: event.clientY })
        clearDragPayload()
        setColumnDragInFlight(false)
      }
      setDockZoneOver(false)
      setDockInsertion(null)
    },
    [applyAction, dockColumnWithAnimation, resolveTopbarDockInsertion],
  )

  const closeCodexFastModeDialog = useCallback(() => {
    setCodexFastModeDialogOpen(false)
  }, [])

  // 手机远程监工：打开弹窗即启动只读服务（幂等），关闭弹窗不停服务 ——
  // 用户扫完码就去沙发了，服务要一直挂着；只有点"停止监工"才真正关。
  const openRemoteMonitorDialog = useCallback(() => {
    setRemoteMonitorDialogOpen(true)
    setRemoteMonitorError(null)
    setRemoteMonitorLinkCopied(false)
    void startRemoteMonitor()
      .then((info) => {
        setRemoteMonitorInfo(info)
      })
      .catch((error: unknown) => {
        setRemoteMonitorError(error instanceof Error ? error.message : String(error))
      })
  }, [])

  const closeRemoteMonitorDialog = useCallback(() => {
    setRemoteMonitorDialogOpen(false)
  }, [])

  const handleStopRemoteMonitor = useCallback(() => {
    void stopRemoteMonitor().catch(() => undefined)
    setRemoteMonitorInfo(null)
    setRemoteMonitorClientCount(0)
    setRemoteMonitorDialogOpen(false)
  }, [])

  const handleCopyRemoteMonitorLink = useCallback(() => {
    const url = remoteMonitorInfo?.url
    if (!url) {
      return
    }
    void navigator.clipboard
      .writeText(url)
      .then(() => {
        setRemoteMonitorLinkCopied(true)
        window.setTimeout(() => setRemoteMonitorLinkCopied(false), 2000)
      })
      .catch(() => undefined)
  }, [remoteMonitorInfo])

  const refreshRemoteDispatchLinks = useCallback(() => {
    if (!isRemoteDispatchSupported()) {
      return
    }
    void listRemoteDispatchLinks()
      .then(setRemoteDispatchLinks)
      .catch(() => undefined)
  }, [])

  // 弹窗开着时轮询：会话数 / 在线人数是对方那边的动作带来的，本地没有事件可听。
  useEffect(() => {
    if (!remoteMonitorDialogOpen) {
      return
    }

    refreshRemoteDispatchLinks()
    const timer = window.setInterval(refreshRemoteDispatchLinks, 4000)
    return () => window.clearInterval(timer)
  }, [remoteMonitorDialogOpen, refreshRemoteDispatchLinks])

  const handleCreateRemoteDispatchLink = useCallback((columnId: string) => {
    if (!columnId) {
      return
    }
    setRemoteDispatchError(null)
    void createRemoteDispatchLink({ columnId })
      .then((link) => {
        setRemoteDispatchLinks((current) => [...current.filter((entry) => entry.id !== link.id), link])
      })
      .catch((error: unknown) => {
        setRemoteDispatchError(error instanceof Error ? error.message : String(error))
      })
  }, [])

  const handleRevokeRemoteDispatchLink = useCallback(
    (id: string) => {
      // 先从界面上拿掉：作废是「立刻失效」的承诺，不等往返。失败时下一次轮询会把它带回来。
      setRemoteDispatchLinks((current) => current.filter((entry) => entry.id !== id))
      void revokeRemoteDispatchLink(id)
        .catch(() => undefined)
        .then(refreshRemoteDispatchLinks)
    },
    [refreshRemoteDispatchLinks],
  )

  const handleSetRemoteDispatchAccess = useCallback(
    (id: string, access: RemoteDispatchAccess) => {
      setRemoteDispatchLinks((current) =>
        current.map((entry) => (entry.id === id ? { ...entry, access } : entry)),
      )
      void setRemoteDispatchLinkAccess(id, access)
        .catch(() => undefined)
        .then(refreshRemoteDispatchLinks)
    },
    [refreshRemoteDispatchLinks],
  )

  const handleCopyRemoteDispatchLink = useCallback((link: RemoteDispatchLink) => {
    void navigator.clipboard
      .writeText(link.url)
      .then(() => {
        setRemoteDispatchCopiedId(link.id)
        window.setTimeout(
          () => setRemoteDispatchCopiedId((current) => (current === link.id ? null : current)),
          2000,
        )
      })
      .catch(() => undefined)
  }, [])

  useEffect(() => {
    if (!remoteMonitorDialogOpen || !remoteMonitorInfo) {
      return
    }

    const timer = window.setInterval(() => {
      void fetchRemoteMonitorStatus()
        .then((status) => {
          setRemoteMonitorClientCount(status.clientCount)
          if (!status.running) {
            setRemoteMonitorInfo(null)
          }
        })
        .catch(() => undefined)
    }, 4000)

    return () => window.clearInterval(timer)
  }, [remoteMonitorDialogOpen, remoteMonitorInfo])

  const handleCodexFastModeToggle = useCallback(
    (enabled: boolean) => {
      if (enabled) {
        setCodexFastModeDialogOpen(true)
        return
      }

      setCodexFastModeDialogOpen(false)
      applyAction({
        type: 'updateSettings',
        patch: { codexFastMode: false },
      })
    },
    [applyAction],
  )

  const confirmCodexFastMode = useCallback(() => {
    applyAction({
      type: 'updateSettings',
      patch: { codexFastMode: true },
    })
    setCodexFastModeDialogOpen(false)
  }, [applyAction])

  // 「默认模型有更强新型号」提示：弹不弹完全由已落盘的 settings 推导（无独立 open 状态），
  // 点任何一个出口都把键写进 acknowledgedModelUpgrades，所以每条换代只会弹一次。
  const modelUpgradeSuggestions = useMemo(
    () =>
      findModelUpgradeSuggestions(
        appState.settings.requestModels,
        appState.settings.acknowledgedModelUpgrades,
      ),
    [appState.settings.requestModels, appState.settings.acknowledgedModelUpgrades],
  )
  const modelUpgradeDialogVisible =
    loadStatus === 'ready' &&
    modelUpgradeSuggestions.length > 0 &&
    !onboardingOpen &&
    !startupRecovery &&
    !recentCrashRecovery &&
    !interruptedSessionRecovery

  const acknowledgeModelUpgrades = useCallback(
    (extraActions: IdeAction[]) => {
      applyActions([
        ...extraActions,
        {
          type: 'updateSettings',
          patch: {
            acknowledgedModelUpgrades: [
              ...appStateRef.current.settings.acknowledgedModelUpgrades,
              ...modelUpgradeSuggestions.map((suggestion) => suggestion.key),
            ],
          },
        },
      ])
    },
    [applyActions, modelUpgradeSuggestions],
  )

  const dismissModelUpgrade = useCallback(() => {
    acknowledgeModelUpgrades([])
  }, [acknowledgeModelUpgrades])

  const confirmModelUpgrade = useCallback(() => {
    acknowledgeModelUpgrades([
      {
        type: 'updateRequestModels',
        patch: Object.fromEntries(modelUpgradeSuggestions.map((suggestion) => [suggestion.provider, suggestion.to])),
      },
    ])
  }, [acknowledgeModelUpgrades, modelUpgradeSuggestions])

  useEffect(() => {
    if (!modelUpgradeDialogVisible) {
      return
    }

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        dismissModelUpgrade()
      }
    }

    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [dismissModelUpgrade, modelUpgradeDialogVisible])

  // 新模型自动发现：启动就绪后问一次端点的模型列表（SPEC model-auto-discovery）。
  // 弹不弹同样由已落盘的 settings 推导：任一出口都把键写进 seenDiscoveredModels，每个型号只问一次。
  // 让位于上面的换代提示，两个弹窗不叠着出。
  const [discoveredModelLists, setDiscoveredModelLists] = useState<ProviderModelDiscovery[]>([])
  const modelDiscoveryStartedRef = useRef(false)
  useEffect(() => {
    if (loadStatus !== 'ready' || modelDiscoveryStartedRef.current) {
      return
    }
    modelDiscoveryStartedRef.current = true
    // 晚几秒再问：启动时 CLI 探测、会话恢复都在抢网络和主进程，这条提示不急。
    const timer = window.setTimeout(() => {
      void discoverModels().then(setDiscoveredModelLists)
    }, modelDiscoveryDelayMs)
    return () => window.clearTimeout(timer)
  }, [loadStatus])

  const newDiscoveredModels = useMemo(
    () =>
      discoveredModelLists.flatMap((entry) =>
        findDiscoveredNewModels({
          provider: entry.provider,
          ids: entry.ids,
          customModels: appState.settings.modelPickerCustomModels,
          seen: appState.settings.seenDiscoveredModels,
        }).filter((candidate) => isValidCustomPickerModelName(candidate.model)),
      ),
    [discoveredModelLists, appState.settings.modelPickerCustomModels, appState.settings.seenDiscoveredModels],
  )
  const modelDiscoveryDialogVisible =
    loadStatus === 'ready' &&
    newDiscoveredModels.length > 0 &&
    !modelUpgradeDialogVisible &&
    !onboardingOpen &&
    !startupRecovery &&
    !recentCrashRecovery &&
    !interruptedSessionRecovery

  const resolveDiscoveredModels = useCallback(
    (entries: DiscoveredModel[], add: boolean) => {
      const settings = appStateRef.current.settings
      applyAction({
        type: 'updateSettings',
        patch: {
          seenDiscoveredModels: [...settings.seenDiscoveredModels, ...entries.map((entry) => entry.key)],
          ...(add
            ? {
                modelPickerCustomModels: [
                  ...settings.modelPickerCustomModels,
                  ...entries.map((entry) => ({
                    id: crypto.randomUUID(),
                    provider: entry.provider,
                    model: entry.model,
                    label: entry.label,
                  })),
                ],
              }
            : {}),
        },
      })
    },
    [applyAction],
  )

  const dismissModelDiscovery = useCallback(() => {
    resolveDiscoveredModels(newDiscoveredModels, false)
  }, [newDiscoveredModels, resolveDiscoveredModels])

  useEffect(() => {
    if (!modelDiscoveryDialogVisible) {
      return
    }

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        dismissModelDiscovery()
      }
    }

    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [dismissModelDiscovery, modelDiscoveryDialogVisible])

  const persistAfterAction = useCallback(
    (actionType: IdeAction['type'], nextState: AppState) => {
      if (shouldUseQueuedPersistenceForAction(actionType)) {
        persistQueued(nextState)
        return
      }

      persistImmediately(nextState)
    },
    [persistImmediately, persistQueued],
  )

  applyProviderFailoverRef.current = (columnId: string, cardId: string) => {
    const state = appStateRef.current
    const card = getColumnById(state.columns, columnId)?.cards[cardId]
    const target = card ? resolveCardFailoverTarget(state.settings, card) : null
    if (!card || !target) {
      return false
    }
    const language = state.settings.language
    const notice =
      language === 'zh-CN'
        ? `接口「${target.fromLabel}」连续 ${state.settings.providerFailoverMinutes} 分钟没连上，这个会话已自动切到「${target.toLabel}」（只改这张卡）。`
        : `"${target.fromLabel}" kept failing for ${state.settings.providerFailoverMinutes} minutes; this session switched to "${target.toLabel}" (this card only).`
    const actions: IdeAction[] = [
      { type: 'setCardProviderProfile', columnId, cardId, profileId: target.profileId },
      {
        type: 'appendMessages',
        columnId,
        cardId,
        messages: [createMessage('system', notice, { kind: 'log', provider: card.provider })],
      },
    ]
    console.info(`[provider-failover] card ${cardId}: ${target.fromLabel} -> ${target.toLabel}`)
    persistImmediately(applyActions(actions))
    return true
  }

  const persistAfterActions = useCallback(
    (actions: IdeAction[], nextState: AppState) => {
      if (actions.length > 0 && actions.every((action) => shouldUseQueuedPersistenceForAction(action.type))) {
        persistQueued(nextState)
        return
      }

      persistImmediately(nextState)
    },
    [persistImmediately, persistQueued],
  )

  const flushBufferedAssistantDeltaForCard = useCallback(
    (cardId: string) => {
      const bufferEntries = takeStreamDeltaBufferEntriesForCard(deltaBufferRef.current, cardId)
      if (bufferEntries.length === 0) {
        return appStateRef.current
      }

      if (
        deltaBufferRef.current.size === 0 &&
        activityBufferRef.current.size === 0 &&
        streamRenderCycleColumnIdsRef.current.length === 0 &&
        streamRenderFlushHandleRef.current !== null
      ) {
        window.clearTimeout(streamRenderFlushHandleRef.current)
        streamRenderFlushHandleRef.current = null
        streamRenderInteractionDeferralStartedAtRef.current = null
      }

      const actions: IdeAction[] = bufferEntries
        .filter((entry) => entry.buffer.length > 0)
        .map((entry) => ({
          type: 'appendAssistantDelta',
          columnId: entry.columnId,
          cardId: entry.cardId,
          messageId: entry.messageId,
          delta: entry.buffer,
          model: entry.model,
        }))
      if (actions.length === 0) {
        return appStateRef.current
      }

      return applyActions(actions)
    },
    [applyActions],
  )

  useEffect(() => {
    // 2026-12-17：连续到达的工具、正文和退出信号可能早于下一次按列刷新。
    // 保存边界同步排空一次；不能直接调用定时刷新，它可能为输入让路或只取首列。
    const collect = () => {
      const actions = drainStreamRenderBufferActions(deltaBufferRef.current, activityBufferRef.current)
      if (streamRenderFlushHandleRef.current !== null) {
        window.clearTimeout(streamRenderFlushHandleRef.current)
        streamRenderFlushHandleRef.current = null
      }
      streamRenderCycleColumnIdsRef.current.length = 0
      streamRenderInteractionDeferralStartedAtRef.current = null
      if (actions.length) applyActions(actions)
    }
    window.addEventListener(collectPendingStateEvent, collect)
    return () => window.removeEventListener(collectPendingStateEvent, collect)
  }, [applyActions])

  const flushStreamRenderBuffers = useCallback(() => {
    streamRenderFlushHandleRef.current = null
    const cycleColumnIds = streamRenderCycleColumnIdsRef.current
    const hasBufferedRenderWork =
      cycleColumnIds.length > 0 ||
      deltaBufferRef.current.size > 0 ||
      activityBufferRef.current.size > 0
    if (!hasBufferedRenderWork) {
      streamRenderInteractionDeferralStartedAtRef.current = null
      return
    }

    const nowMs = performance.now()
    const firstAttemptAtMs = streamRenderInteractionDeferralStartedAtRef.current ?? nowMs
    const interactionDelayMs = getStreamRenderInteractionDelayMs({
      nowMs,
      lastInteractionAtMs: lastStreamRenderInteractionAtRef.current,
      firstAttemptAtMs,
    })
    if (interactionDelayMs > 0) {
      streamRenderInteractionDeferralStartedAtRef.current = firstAttemptAtMs
      streamRenderFlushHandleRef.current = window.setTimeout(
        flushStreamRenderBuffers,
        interactionDelayMs,
      )
      return
    }
    streamRenderInteractionDeferralStartedAtRef.current = null

    if (cycleColumnIds.length === 0) {
      cycleColumnIds.push(...getStreamRenderBufferColumnIds(
        deltaBufferRef.current,
        activityBufferRef.current,
      ))
    }

    const columnId = cycleColumnIds.shift()
    if (columnId) {
      const actions = drainStreamRenderBufferActions(
        deltaBufferRef.current,
        activityBufferRef.current,
        columnId,
      )
      if (actions.length > 0) {
        // Delta and activity timers used to race independently and flush every
        // streaming column in one full-board commit. On the production
        // software compositor that saturated the GPU process and eventually
        // entered BrowserWindow unresponsive with no JS stack. Keep one urgent
        // React lane, but isolate each commit to one column and yield between
        // columns so input/compositor work can run between paint slices.
        persistAfterActions(actions, applyActions(actions))
      }
    }

    if (cycleColumnIds.length > 0) {
      streamRenderFlushHandleRef.current = window.setTimeout(
        flushStreamRenderBuffers,
        streamRenderColumnYieldMs,
      )
      return
    }

    if (deltaBufferRef.current.size > 0 || activityBufferRef.current.size > 0) {
      streamRenderFlushHandleRef.current = window.setTimeout(
        flushStreamRenderBuffers,
        getStreamRenderFlushIntervalMs(activeStreamsRef.current.size),
      )
    }
  }, [applyActions, persistAfterActions])

  const flushBufferedActivitiesForCard = useCallback(
    (cardId: string) => {
      const action = takeStreamActivitiesForCard(activityBufferRef.current, cardId)
      if (!action) {
        return appStateRef.current
      }

      if (
        activityBufferRef.current.size === 0 &&
        deltaBufferRef.current.size === 0 &&
        streamRenderCycleColumnIdsRef.current.length === 0 &&
        streamRenderFlushHandleRef.current !== null
      ) {
        window.clearTimeout(streamRenderFlushHandleRef.current)
        streamRenderFlushHandleRef.current = null
        streamRenderInteractionDeferralStartedAtRef.current = null
      }

      return applyAction(action)
    },
    [applyAction],
  )

  const enqueueActivityMessage = useCallback(
    (columnId: string, cardId: string, message: ChatMessage) => {
      enqueueStreamActivity(activityBufferRef.current, columnId, cardId, message)

      if (
        streamRenderFlushHandleRef.current === null &&
        streamRenderCycleColumnIdsRef.current.length === 0
      ) {
        streamRenderFlushHandleRef.current = window.setTimeout(
          flushStreamRenderBuffers,
          getStreamRenderFlushIntervalMs(activeStreamsRef.current.size),
        )
      }
    },
    [flushStreamRenderBuffers],
  )

  const updateAutoUrgeProfiles = useCallback(
    (
      autoUrgeProfiles: AutoUrgeProfile[],
      autoUrgeActiveProfileId: string = appState.settings.autoUrgeActiveProfileId,
    ) => {
      applyAction({
        type: 'updateSettings',
        patch: {
          autoUrgeProfiles,
          autoUrgeActiveProfileId,
        },
      })
    },
    [applyAction, appState.settings.autoUrgeActiveProfileId],
  )

  const refreshOllamaStatus = useCallback(async () => {
    try {
      setOllamaStatus(await fetchOllamaStatus())
    } catch {
      setOllamaStatus(null)
    }
  }, [])

  const handleOllamaInstall = useCallback(async () => {
    setOllamaActionPending(true)
    try {
      await runOllamaInstall()
    } catch {
      // status refresh below surfaces the failure
    } finally {
      setOllamaActionPending(false)
      void refreshOllamaStatus()
    }
  }, [refreshOllamaStatus])

  const handleOllamaPullRecommended = useCallback(async () => {
    const model = ollamaStatus?.recommendedModel.name
    if (!model) {
      return
    }

    setOllamaActionPending(true)
    try {
      await runOllamaPull(model)
    } catch {
      // status refresh below surfaces the failure
    } finally {
      setOllamaActionPending(false)
      void refreshOllamaStatus()
    }
  }, [ollamaStatus?.recommendedModel.name, refreshOllamaStatus])

  const ollamaTaskState = ollamaStatus?.task.state
  // 只取判定真正读的两个字段，别把整个 settings 塞进依赖 —— 那会让任何一处设置改动都
  // 重启这个轮询。
  const ollamaSyncEnabled = shouldSyncOllamaStatus({
    activeTopTab: appState.settings.activeTopTab,
    autoUrgeEnabled: appState.settings.autoUrgeEnabled,
  })
  useEffect(() => {
    if (!ollamaSyncEnabled) {
      return
    }

    let cancelled = false
    const sync = async () => {
      try {
        const status = await fetchOllamaStatus()
        if (!cancelled) {
          setOllamaStatus(status)
        }
      } catch {
        if (!cancelled) {
          setOllamaStatus(null)
        }
      }
    }

    void sync()
    const timer =
      ollamaTaskState === 'running' ? window.setInterval(() => void sync(), 2000) : null

    return () => {
      cancelled = true
      if (timer !== null) {
        window.clearInterval(timer)
      }
    }
  }, [ollamaSyncEnabled, ollamaTaskState])

  const updateAutoUrgeProfile = useCallback(
    (
      profileId: string,
      patch: Partial<
        Pick<AutoUrgeProfile, 'name' | 'message' | 'successKeyword' | 'judgeMode' | 'judgeModel'>
      >,
    ) => {
      updateAutoUrgeProfiles(
        appState.settings.autoUrgeProfiles.map((profile) =>
          profile.id === profileId
            ? {
                ...profile,
                ...patch,
              }
            : profile,
        ),
      )
    },
    [appState.settings.autoUrgeProfiles, updateAutoUrgeProfiles],
  )

  const setActiveAutoUrgeProfile = useCallback(
    (profileId: string) => {
      if (profileId === appState.settings.autoUrgeActiveProfileId) {
        return
      }

      updateAutoUrgeProfiles(appState.settings.autoUrgeProfiles, profileId)
    },
    [
      appState.settings.autoUrgeActiveProfileId,
      appState.settings.autoUrgeProfiles,
      updateAutoUrgeProfiles,
    ],
  )

  const addAutoUrgeProfile = useCallback(() => {
    const nextProfile = createAutoUrgeProfile(
      appState.settings.language,
      {
        message: autoUrgeProfileTemplate?.message,
        successKeyword: autoUrgeProfileTemplate?.successKeyword,
      },
      { index: appState.settings.autoUrgeProfiles.length },
    )

    updateAutoUrgeProfiles(
      [...appState.settings.autoUrgeProfiles, nextProfile],
      nextProfile.id,
    )
  }, [
    appState.settings.autoUrgeProfiles,
    appState.settings.language,
    autoUrgeProfileTemplate,
    updateAutoUrgeProfiles,
  ])

  const removeAutoUrgeProfile = useCallback(
    (profileId: string) => {
      const remainingProfiles = appState.settings.autoUrgeProfiles.filter((profile) => profile.id !== profileId)

      if (remainingProfiles.length === 0) {
        const fallbackProfile = createAutoUrgeProfile(appState.settings.language, {}, { index: 0 })
        updateAutoUrgeProfiles([fallbackProfile], fallbackProfile.id)
        return
      }

      updateAutoUrgeProfiles(
        remainingProfiles,
        appState.settings.autoUrgeActiveProfileId === profileId
          ? remainingProfiles[0]?.id
          : appState.settings.autoUrgeActiveProfileId,
      )
    },
    [
      appState.settings.autoUrgeActiveProfileId,
      appState.settings.autoUrgeProfiles,
      appState.settings.language,
      updateAutoUrgeProfiles,
    ],
  )

  const manualReflection = useMemo(() => appState.settings.reflectionEnabled === 'manual'
    ? { reflectionEnabled: 'manual' as const, reflectionRules: appState.settings.reflectionRules }
    : null, [appState.settings.reflectionEnabled, appState.settings.reflectionRules])

  const renderReflectionSettings = () => {
    const { language, reflectionEnabled, reflectionRules = [], autoReflectionId } = appState.settings
    const copy = reflectionCopy[language]
    return (
      <div className="settings-hover-detail" data-reflection-settings="">
        <div className="settings-actions" role="group" aria-label={copy.label} aria-describedby="reflection-note">
          <strong>{copy.sendMode}</strong>
          {([false, 'manual', true] as const).map((mode, index) => (
            <button
              key={String(mode)}
              type="button"
              className={`theme-chip${reflectionEnabled === mode ? ' is-active' : ''}`}
              aria-pressed={reflectionEnabled === mode}
              disabled={mode !== false && !reflectionRules.length}
              onClick={() => applyAction({ type: 'updateSettings', patch: { reflectionEnabled: mode } })}
            >
              {copy.modes[index]}
            </button>
          ))}
        </div>
        <p id="reflection-note" className="settings-note settings-hover-note" role="tooltip">
          {copy.hint}
        </p>
        <div className="settings-actions">
          {reflectionRules.length ? (
            <label className="quick-message-select">
              <span className="settings-note">{copy.auto}</span>
              <select className="control settings-input" value={autoReflectionId ?? reflectionRules[0]?.id}
                onChange={event => applyAction({ type: 'updateSettings', patch: { autoReflectionId: event.target.value } })}>
                {reflectionRules.map(rule => (
                  <option key={rule.id} value={rule.id}>{quickMessageName(rule, language)} · {rule.modelMatch}</option>
                ))}
              </select>
            </label>
          ) : <span className="settings-note">{copy.empty}</span>}
          <AppButton type="button" onClick={() => openModelPromptRulesDialog('reflectionRules')}>
            {copy.edit}
          </AppButton>
        </div>
      </div>
    )
  }

  const renderAutoUrgeSettings = () => (
    <>
      <div className="settings-hover-detail">
        <label className="settings-toggle" htmlFor="auto-urge-toggle">
          <span>{text.autoUrgeLabel}</span>
          <input
            id="auto-urge-toggle"
            type="checkbox"
            aria-describedby="auto-urge-note"
            checked={appState.settings.autoUrgeEnabled}
            onChange={(event) =>
              applyAction({
                type: 'updateSettings',
                patch: { autoUrgeEnabled: event.target.checked },
              })
            }
          />
        </label>
        <p id="auto-urge-note" className="settings-note settings-hover-note" role="tooltip">
          {autoUrgeDescription}
        </p>
      </div>

      {appState.settings.autoUrgeEnabled && (
        <div className="settings-sub-field auto-urge-settings">
          <div className="settings-hover-detail">
            <label className="settings-toggle" htmlFor="global-urge-control-toggle">
              <span>{text.autoUrgeGlobalControlLabel}</span>
              <input
                id="global-urge-control-toggle"
                type="checkbox"
                aria-describedby="global-urge-control-note"
                checked={appState.settings.autoUrgeGlobalControlEnabled}
                onChange={(event) =>
                  applyAction({
                    type: 'updateSettings',
                    patch: { autoUrgeGlobalControlEnabled: event.target.checked },
                  })
                }
              />
            </label>
            <p
              id="global-urge-control-note"
              className="settings-note settings-hover-note"
              role="tooltip"
            >
              {text.autoUrgeGlobalControlHint}
            </p>
          </div>

          <div className="auto-urge-settings-header">
            <div className="settings-row-copy auto-urge-types-header">
              <label>{text.autoUrgeTypesLabel}</label>
            </div>
            <div className="settings-actions auto-urge-settings-actions">
              <AppButton type="button" onClick={addAutoUrgeProfile}>
                {text.autoUrgeAddType}
              </AppButton>
            </div>
          </div>

          <div className="auto-urge-profile-list">
            {appState.settings.autoUrgeProfiles.map((profile) => {
              const active = profile.id === activeAutoUrgeProfile?.id
              const displayName = profile.name.trim() || text.autoUrgeTypeNamePlaceholder
              const messagePreview = profile.message.trim()
              const usesLocalModelJudge = profile.judgeMode === 'local-model'
              const successKeyword = usesLocalModelJudge
                ? profile.judgeModel.trim() || text.autoUrgeJudgeModeLocalModel
                : profile.successKeyword.trim() || '-'
              const successKeywordLabel = usesLocalModelJudge
                ? text.autoUrgeJudgeModeLabel
                : text.autoUrgeSuccessKeywordLabel

              return (
                <div
                  key={profile.id}
                  className={`auto-urge-profile-card${active ? ' is-active' : ' is-inactive'}`}
                >
                  <div className="auto-urge-profile-card-header">
                    {active ? (
                      <div className="auto-urge-profile-card-heading">
                        <div className="auto-urge-profile-card-title-row">
                          <div className="auto-urge-profile-card-title">{displayName}</div>
                          <span className="auto-urge-profile-card-state">{text.autoUrgeCurrentType}</span>
                        </div>
                        <div className="auto-urge-profile-card-meta">
                          <span className="auto-urge-profile-card-keyword-label">
                            {successKeywordLabel}
                          </span>
                          <span className="auto-urge-profile-card-keyword">{successKeyword}</span>
                        </div>
                      </div>
                    ) : (
                      <button
                        type="button"
                        className="auto-urge-profile-card-select"
                        onClick={() => setActiveAutoUrgeProfile(profile.id)}
                      >
                        <div className="auto-urge-profile-card-heading">
                          <div className="auto-urge-profile-card-title">{displayName}</div>
                          <div className="auto-urge-profile-card-meta">
                            <span className="auto-urge-profile-card-keyword-label">
                              {successKeywordLabel}
                            </span>
                            <span className="auto-urge-profile-card-keyword">{successKeyword}</span>
                          </div>
                          {messagePreview ? (
                            <p className="auto-urge-profile-card-preview">{messagePreview}</p>
                          ) : null}
                        </div>
                      </button>
                    )}
                    <div className="settings-actions auto-urge-profile-actions">
                      <AppButton
                        type="button"
                        disabled={appState.settings.autoUrgeProfiles.length === 1}
                        onClick={() => removeAutoUrgeProfile(profile.id)}
                      >
                        {text.autoUrgeRemoveType}
                      </AppButton>
                    </div>
                  </div>

                  {active ? (
                    <div className="auto-urge-profile-card-body">
                      <div className="auto-urge-profile-field-grid">
                        <div className="auto-urge-profile-field">
                          <label className="settings-label" htmlFor={`auto-urge-name-${profile.id}`}>
                            {text.autoUrgeTypeNameLabel}
                          </label>
                          <input
                            id={`auto-urge-name-${profile.id}`}
                            className="control settings-input"
                            value={profile.name}
                            onChange={(event) =>
                              updateAutoUrgeProfile(profile.id, { name: event.target.value })
                            }
                            placeholder={text.autoUrgeTypeNamePlaceholder}
                          />
                        </div>

                        <div className="auto-urge-profile-field">
                          <label className="settings-label" htmlFor={`auto-urge-judge-mode-${profile.id}`}>
                            {text.autoUrgeJudgeModeLabel}
                          </label>
                          <select
                            id={`auto-urge-judge-mode-${profile.id}`}
                            className="control settings-input"
                            value={profile.judgeMode}
                            onChange={(event) =>
                              updateAutoUrgeProfile(profile.id, {
                                judgeMode:
                                  event.target.value === 'local-model' ? 'local-model' : 'keyword',
                              })
                            }
                          >
                            <option value="keyword">{text.autoUrgeJudgeModeKeyword}</option>
                            <option value="local-model">{text.autoUrgeJudgeModeLocalModel}</option>
                          </select>
                        </div>

                        {usesLocalModelJudge ? (
                          <div className="auto-urge-profile-field">
                            <label
                              className="settings-label"
                              htmlFor={`auto-urge-judge-model-${profile.id}`}
                            >
                              {text.autoUrgeJudgeModelLabel}
                            </label>
                            {(() => {
                              const installedModels = ollamaStatus?.models.map((model) => model.name) ?? []
                              const currentModel = profile.judgeModel.trim()
                              const options = currentModel && !installedModels.includes(currentModel)
                                ? [currentModel, ...installedModels]
                                : installedModels

                              if (options.length === 0) {
                                return <p className="settings-note">{text.autoUrgeJudgeModelEmpty}</p>
                              }

                              return (
                                <select
                                  id={`auto-urge-judge-model-${profile.id}`}
                                  className="control settings-input"
                                  value={currentModel}
                                  onChange={(event) =>
                                    updateAutoUrgeProfile(profile.id, { judgeModel: event.target.value })
                                  }
                                >
                                  {currentModel ? null : <option value="">—</option>}
                                  {options.map((modelName) => (
                                    <option key={modelName} value={modelName}>
                                      {modelName}
                                    </option>
                                  ))}
                                </select>
                              )
                            })()}
                          </div>
                        ) : (
                          <div className="auto-urge-profile-field">
                            <label className="settings-label" htmlFor={`auto-urge-keyword-${profile.id}`}>
                              {text.autoUrgeSuccessKeywordLabel}
                            </label>
                            <input
                              id={`auto-urge-keyword-${profile.id}`}
                              className="control settings-input"
                              value={profile.successKeyword}
                              onChange={(event) =>
                                updateAutoUrgeProfile(profile.id, { successKeyword: event.target.value })
                              }
                              placeholder={text.autoUrgeSuccessKeywordPlaceholder}
                            />
                          </div>
                        )}

                        <div className="auto-urge-profile-field auto-urge-profile-field-message">
                          <label className="settings-label" htmlFor={`auto-urge-message-${profile.id}`}>
                            {text.autoUrgeMessageLabel}
                          </label>
                          <textarea
                            id={`auto-urge-message-${profile.id}`}
                            className="control settings-input settings-textarea"
                            value={profile.message}
                            onChange={(event) =>
                              updateAutoUrgeProfile(profile.id, { message: event.target.value })
                            }
                            placeholder={text.autoUrgeMessagePlaceholder}
                            rows={4}
                          />
                        </div>
                      </div>
                    </div>
                  ) : null}
                </div>
              )
            })}
          </div>

          <div className="ollama-settings">
            <div className="settings-hover-detail">
              <div className="auto-urge-settings-header">
                <div className="settings-row-copy">
                  <label aria-describedby="ollama-section-note">{text.ollamaSectionTitle}</label>
                </div>
                <div className="settings-actions">
                  <AppButton
                    type="button"
                    disabled={ollamaActionPending}
                    onClick={() => void refreshOllamaStatus()}
                  >
                    {text.ollamaRefreshButton}
                  </AppButton>
                </div>
              </div>
              <p id="ollama-section-note" className="settings-note settings-hover-note" role="tooltip">
                {text.ollamaSectionHint}
              </p>
            </div>
            <p className="settings-note ollama-status-line">
              {ollamaStatus === null
                ? text.ollamaStatusNotInstalled
                : ollamaStatus.running
                  ? `${text.ollamaStatusRunning}${ollamaStatus.version ? ` · v${ollamaStatus.version}` : ''}`
                  : ollamaStatus.installed
                    ? text.ollamaStatusNotRunning
                    : text.ollamaStatusNotInstalled}
            </p>
            {ollamaStatus?.running ? (
              <p className="settings-note">
                {text.ollamaModelsLabel}
                {': '}
                {ollamaStatus.models.length > 0
                  ? ollamaStatus.models.map((model) => model.name).join(', ')
                  : '-'}
              </p>
            ) : null}
            <div className="settings-actions ollama-actions">
              {!ollamaStatus?.running ? (
                <AppButton
                  type="button"
                  disabled={ollamaActionPending || ollamaStatus?.task.state === 'running'}
                  onClick={() => void handleOllamaInstall()}
                >
                  {ollamaStatus?.installed ? text.ollamaStartButton : text.ollamaInstallButton}
                </AppButton>
              ) : null}
              {ollamaStatus?.running &&
              !ollamaStatus.models.some(
                (model) => model.name === ollamaStatus.recommendedModel.name,
              ) ? (
                <AppButton
                  type="button"
                  disabled={ollamaActionPending || ollamaStatus.task.state === 'running'}
                  onClick={() => void handleOllamaPullRecommended()}
                >
                  {`${text.ollamaPullRecommendedButton} ${ollamaStatus.recommendedModel.name}（${text.ollamaRecommendHint} ${ollamaStatus.recommendedModel.totalMemoryGb}GB）`}
                </AppButton>
              ) : null}
            </div>
            {ollamaStatus && ollamaStatus.task.state !== 'idle' ? (
              <p
                className={`settings-note ollama-task-line${ollamaStatus.task.state === 'error' ? ' is-error' : ''}`}
              >
                {ollamaStatus.task.state === 'running'
                  ? text.ollamaTaskRunningLabel
                  : ollamaStatus.task.state === 'error'
                    ? text.ollamaTaskErrorLabel
                    : text.ollamaTaskSuccessLabel}
                {ollamaStatus.task.logs.length > 0
                  ? ` — ${ollamaStatus.task.logs[ollamaStatus.task.logs.length - 1]?.message ?? ''}`
                  : ''}
              </p>
            ) : null}
          </div>
        </div>
      )}
    </>
  )

  const renderWakeTimerSettings = () => (
    <div className="settings-hover-detail">
      <label className="settings-toggle" htmlFor="wake-timer-feature-toggle">
        <span>{text.wakeTimerFeatureLabel}</span>
        <input
          id="wake-timer-feature-toggle"
          type="checkbox"
          aria-describedby="wake-timer-feature-note"
          checked={appState.settings.wakeTimerEnabled}
          onChange={(event) =>
            applyAction({
              type: 'updateSettings',
              patch: { wakeTimerEnabled: event.target.checked },
            })
          }
        />
      </label>
      <p id="wake-timer-feature-note" className="settings-note settings-hover-note" role="tooltip">
        {text.wakeTimerFeatureHint}
      </p>
    </div>
  )

  const renderCloseBehaviorSettings = () => (
    <div className="settings-hover-detail is-field">
      <label className="settings-field" htmlFor="close-behavior-select">
        <span className="settings-field-label">
          <span className="settings-field-label-text">{text.closeBehaviorLabel}</span>
        </span>
        <select
          id="close-behavior-select"
          className="control settings-input"
          aria-describedby="close-behavior-note"
          value={appState.settings.closeBehavior}
          onChange={(event) =>
            applyAction({
              type: 'updateSettings',
              patch: {
                closeBehavior: event.target.value as AppState['settings']['closeBehavior'],
              },
            })
          }
        >
          <option value="quit">{text.closeBehaviorQuit}</option>
          <option value="minimize">{text.closeBehaviorMinimize}</option>
          <option value="tray">{text.closeBehaviorTray}</option>
        </select>
      </label>
      <p id="close-behavior-note" className="settings-note settings-hover-note" role="tooltip">
        {text.closeBehaviorNote}
      </p>
    </div>
  )

  const renderRepeatLoopSettings = () => (
    <div className="settings-hover-detail">
      <label className="settings-toggle" htmlFor="repeat-loop-feature-toggle">
        <span>{text.repeatLoopFeatureLabel}</span>
        <input
          id="repeat-loop-feature-toggle"
          type="checkbox"
          aria-describedby="repeat-loop-feature-note"
          checked={appState.settings.repeatLoopEnabled}
          onChange={(event) =>
            applyAction({
              type: 'updateSettings',
              patch: { repeatLoopEnabled: event.target.checked },
            })
          }
        />
      </label>
      <p id="repeat-loop-feature-note" className="settings-note settings-hover-note" role="tooltip">
        {text.repeatLoopFeatureHint}
      </p>
    </div>
  )

  const setAutoUrgeEnabled = useCallback(
    (enabled: boolean) => {
      if (enabled === appState.settings.autoUrgeEnabled) {
        return
      }

      applyAction({
        type: 'updateSettings',
        patch: { autoUrgeEnabled: enabled },
      })
    },
    [appState.settings.autoUrgeEnabled, applyAction],
  )

  const setActiveTopTab = useCallback(
    (nextTab: TopTabName) => {
      if (appStateRef.current.settings.activeTopTab === nextTab) {
        return
      }

      if (nextTab === 'settings') setSettingsTarget(activePaneTargetRef.current)
      applyAction({
        type: 'updateSettings',
        patch: { activeTopTab: nextTab },
      })
    },
    [applyAction],
  )

  const handleToggleWindowMaximize = useCallback(() => {
    void toggleMaximizeWindow().then((maximized) => {
      setWindowMaximized(maximized)
    }).catch(() => undefined)
  }, [])

  // 症状：2026-09-11 用户报顶栏「Chill Vibe / 接口 / 设置」按住拖不动窗口。
  // 根因：标签必须是 app-region: no-drag —— Windows 无边框窗口里 drag 元素由系统接管、
  // DOM 收不到 click，标成 drag 就再也点不了。所以手势在渲染层识别，超阈值后请主进程
  // 按光标移动窗口；松手后吞掉一次 click，拖完不切标签。只在自定义窗框下挂载。
  // 被否决：只把 padding 做成 drag —— 用户按在文字上照样拖不动。见 docs/specs/topbar-tab-window-drag。
  const topbarWindowDragRef = useRef<TopbarWindowDragController | null>(null)
  if (topbarWindowDragRef.current === null) {
    topbarWindowDragRef.current = createTopbarWindowDragController({
      begin: () => {
        void beginWindowPointerDrag().catch(() => undefined)
      },
      move: moveWindowPointerDrag,
      end: endWindowPointerDrag,
    })
  }
  const topbarWindowDrag = topbarWindowDragRef.current
  const topbarTabDragHandlers = useMemo(
    () =>
      usesCustomWindowFrame
        ? {
            onPointerDown: (event: ReactPointerEvent<HTMLButtonElement>) => {
              if (topbarWindowDrag.onPointerDown(event)) {
                // 捕获指针：窗口一动，光标相对窗口的位置就变了，不捕获的话 move/up
                // 会落到别的元素上，拖动半途失联。
                try {
                  event.currentTarget.setPointerCapture(event.pointerId)
                } catch {
                  // 不支持指针捕获的环境（测试桩）退化为普通点击。
                }
              }
            },
            onPointerMove: (event: ReactPointerEvent<HTMLButtonElement>) => {
              topbarWindowDrag.onPointerMove(event)
            },
            onPointerUp: (event: ReactPointerEvent<HTMLButtonElement>) => {
              topbarWindowDrag.onPointerUp(event)
            },
            onPointerCancel: (event: ReactPointerEvent<HTMLButtonElement>) => {
              topbarWindowDrag.onPointerCancel(event)
            },
            onLostPointerCapture: (event: ReactPointerEvent<HTMLButtonElement>) => {
              topbarWindowDrag.onLostPointerCapture(event)
            },
          }
        : {},
    [topbarWindowDrag, usesCustomWindowFrame],
  )

  const cliMissingMessage = useCallback(
    (provider: Provider) => getCliMissingCopy(appState.settings.language, provider).systemMessage,
    [appState.settings.language],
  )

  const syncProviderStatuses = useCallback(async () => {
    try {
      setProviders(await fetchProviders())
    } catch {
      // Ignore background refresh failures and keep the last known CLI status.
    }
  }, [])

  const loadSetup = useCallback(async () => {
    setSetupStatusPending(true)
    try {
      const [status, environment] = await Promise.all([fetchSetupStatus(), fetchOnboardingStatus()])
      setSetupStatus(status)
      setOnboardingStatus(environment)
      setSetupReadFailed(false)
    } catch {
      setSetupReadFailed(true)
    } finally {
      setSetupStatusPending(false)
    }
  }, [])

  const loadOnboarding = useCallback(async () => {
    setOnboardingStatusPending(true)
    try {
      const status = await fetchOnboardingStatus()
      setOnboardingStatus(status)
      return status
    } finally {
      setOnboardingStatusPending(false)
    }
  }, [])

  const updateDraft = useCallback((provider: Provider, patch: Partial<ProfileDraft>) => {
    setProfileDrafts((current) => ({
      ...current,
      [provider]: {
        ...current[provider],
        ...patch,
      },
    }))
  }, [])

  const addProviderProfile = useCallback(
    (provider: Provider) => {
      const draft = profileDrafts[provider]
      const apiKey = draft.apiKey.trim()

      if (!apiKey) {
        return
      }

      const collection = appStateRef.current.settings.providerProfiles[provider]
      const profiles = collection.profiles
      const profile = {
        id: crypto.randomUUID(),
        name: draft.name.trim() || `${getProviderLabel(appStateRef.current.settings.language, provider)} ${profiles.length + 1}`,
        baseUrl: draft.baseUrl.trim(),
        apiKey,
      }
      // 添加新接口只入库、不抢当前启用项；只有这个服务商完全没有任何可用接口时才启用它。
      const hasActiveProfile = profiles.some((existing) => existing.id === collection.activeProfileId)
      const actions: IdeAction[] = [
        {
          type: 'upsertProviderProfile',
          provider,
          profile,
        },
        ...(hasActiveProfile
          ? []
          : [
              {
                type: 'setActiveProviderProfile' as const,
                provider,
                profileId: profile.id,
              },
            ]),
      ]
      persistAfterActions(actions, applyActions(actions))

      setSwitchNotice(null)
      setProfileDrafts((current) => ({
        ...current,
        [provider]: emptyProfileDraft(),
      }))
    },
    [applyActions, persistAfterActions, profileDrafts],
  )

  // 本机 CLI 登录只复用本机接口。独立账号在自己的目录授权，不能在此被重新绑定。
  const addCliLoginProviderProfile = useCallback(
    (provider: Provider) => {
      const existing = appStateRef.current.settings.providerProfiles[provider].profiles.find(p => isCliLoginProfile(p) && !isProviderAccount(p.id))
      const profile = existing ?? {
        id: crypto.randomUUID(),
        name: panelText.cliLoginProfileName,
        baseUrl: '',
        apiKey: '',
        authMode: 'cli-login' as const,
      }
      const actions: IdeAction[] = [
        { type: 'updateSettings', patch: setProviderRouting(appStateRef.current.settings, provider, true) },
        ...(existing ? [] : [{ type: 'upsertProviderProfile' as const, provider, profile }]),
        { type: 'setActiveProviderProfile', provider, profileId: profile.id },
      ]
      persistAfterActions(actions, applyActions(actions))
      setSwitchNotice(null)
    },
    [applyActions, panelText.cliLoginProfileName, persistAfterActions],
  )

  const showAccounts = (routingOpen && routingSubTab === 'providers') || onboardingOpen
  const accounts = {
    claude: useProviderLogin('claude', showAccounts, appState.settings, addCliLoginProviderProfile),
    codex: useProviderLogin('codex', showAccounts, appState.settings, addCliLoginProviderProfile),
    gemini: useProviderLogin('gemini', showAccounts, appState.settings, addCliLoginProviderProfile),
  }
  const [summaries, setSummaries] = useState<LoginSummaries>({})
  const saveNewAccount = useCallback((provider: Provider, id: string) => {
    const settings = appStateRef.current.settings
    const profiles = settings.providerProfiles[provider].profiles
    const label = getProviderLabel(settings.language, provider)
    let index = 1
    while (profiles.some(p => p.name === label + ' ' + index)) index++
    const actions: IdeAction[] = [{
      type: 'upsertProviderProfile', provider,
      profile: { id, authMode: 'cli-login', name: label + ' ' + index, apiKey: '', baseUrl: '' },
    }]
    persistAfterActions(actions, applyActions(actions))
  }, [applyActions, persistAfterActions])
  const drafts = {
    claude: useNewProviderLogin('claude', routingOpen, appState.settings, saveNewAccount),
    codex: useNewProviderLogin('codex', routingOpen, appState.settings, saveNewAccount),
    gemini: useNewProviderLogin('gemini', routingOpen, appState.settings, saveNewAccount),
  }
  const onboardingLogin = accounts[onboardingAccountDraft.provider]
  const onboardingConnecting = onboardingLogin.busy || onboardingLogin.pending

  const updateProviderProfile = useCallback(
    (
      provider: Provider,
      profileId: string,
      patch: Partial<Pick<ProfileDraft, 'name' | 'baseUrl' | 'apiKey'>> & { failover?: boolean },
    ) => {
      const existing = appStateRef.current.settings.providerProfiles[provider].profiles.find(
        (profile) => profile.id === profileId,
      )

      if (!existing) {
        return
      }

      applyAction({
        type: 'upsertProviderProfile',
        provider,
        profile: {
          ...existing,
          ...patch,
        },
      })
      setSwitchNotice(null)
    },
    [applyAction],
  )

  // 只有模型名是必填。地址与密钥留空是**正常路径**，由 resolveProviderRuntime 补成本机
  // Ollama 地址与占位密钥（并按 harness 决定要不要 /v1）。
  const addLocalModelEntry = useCallback(() => {
    const model = localModelDraft.model.trim()

    if (!model) {
      return
    }

    applyAction({
      type: 'upsertLocalModelEntry',
      entry: {
        id: crypto.randomUUID(),
        label: localModelDraft.label.trim(),
        harness: localModelDraft.harness,
        baseUrl: localModelDraft.baseUrl.trim(),
        apiKey: localModelDraft.apiKey.trim(),
        model,
      },
    })
    setLocalModelDraft(emptyLocalModelDraft())
  }, [applyAction, localModelDraft])

  // 覆盖表只记「和内置默认不一样」的项：勾回默认状态就删键，以后内置目录改可见性时没碰过的项照常跟随。
  const setModelPickerOptionEnabled = useCallback(
    (option: ModelOption, enabled: boolean) => {
      const key = getModelPickerOptionKey(option)
      const next = { ...appStateRef.current.settings.modelPickerVisibility }
      if (enabled === !option.hiddenFromPicker) {
        delete next[key]
      } else {
        next[key] = enabled
      }
      applyAction({ type: 'updateSettings', patch: { modelPickerVisibility: next } })
    },
    [applyAction],
  )

  const modelPickerDraftModel = modelPickerDraft.model.trim()
  const modelPickerDraftError = !modelPickerDraftModel
    ? null
    : !isValidCustomPickerModelName(modelPickerDraftModel)
      ? panelText.modelPickerInvalidName
      : [...listConfigurableModelPickerOptions(), ...appState.settings.modelPickerCustomModels].some(
            (option) => getModelPickerOptionKey(option) === `${modelPickerDraft.provider}:${modelPickerDraftModel}`,
          )
        ? panelText.modelPickerDuplicate
        : null

  const addModelPickerCustomModel = useCallback(() => {
    const model = modelPickerDraft.model.trim()
    if (!model || !isValidCustomPickerModelName(model)) {
      return
    }
    applyAction({
      type: 'updateSettings',
      patch: {
        modelPickerCustomModels: [
          ...appStateRef.current.settings.modelPickerCustomModels,
          {
            id: crypto.randomUUID(),
            provider: modelPickerDraft.provider,
            model,
            label: modelPickerDraft.label.trim(),
            ...(modelPickerDraft.profileId ? { profileId: modelPickerDraft.profileId } : {}),
          },
        ],
      },
    })
    setModelPickerDraft((prev) => ({ ...prev, model: '', label: '', profileId: '' }))
  }, [applyAction, modelPickerDraft])

  const removeModelPickerCustomModel = useCallback(
    (id: string) => {
      applyAction({
        type: 'updateSettings',
        patch: {
          modelPickerCustomModels: appStateRef.current.settings.modelPickerCustomModels.filter(
            (entry) => entry.id !== id,
          ),
        },
      })
    },
    [applyAction],
  )

  const updateLocalModelEntry = useCallback(
    (entryId: string, patch: Partial<Omit<LocalModelEntry, 'id'>>) => {
      const existing = appStateRef.current.settings.localModelEntries.find(
        (entry) => entry.id === entryId,
      )

      if (!existing) {
        return
      }

      applyAction({ type: 'upsertLocalModelEntry', entry: { ...existing, ...patch } })
    },
    [applyAction],
  )

  const applyImportedRoutingProfiles = useCallback(
    (
      source: string,
      importedProfiles: readonly CcSwitchImportProfile[],
      language: AppState['settings']['language'] = appStateRef.current.settings.language,
    ) => {
      const currentProfiles = appStateRef.current.settings.providerProfiles
      const nextClaude = mergeImportedProviderProfiles(currentProfiles.claude, 'claude', importedProfiles)
      const nextCodex = mergeImportedProviderProfiles(currentProfiles.codex, 'codex', importedProfiles)
      const counts = summarizeImportedProfiles(importedProfiles)
      const importText = getRoutingImportText(language)

      applyAction({
        type: 'updateSettings',
        patch: {
          providerProfiles: {
            ...currentProfiles,
            claude: nextClaude.collection,
            codex: nextCodex.collection,
          },
        },
      })

      setSwitchNotice(
        importText.importSummary(
          source,
          importedProfiles.length,
          counts.claude,
          counts.codex,
          nextClaude.added + nextCodex.added,
          nextClaude.updated + nextCodex.updated,
        ),
      )

      return importText.importSummary(
        source,
        importedProfiles.length,
        counts.claude,
        counts.codex,
        nextClaude.added + nextCodex.added,
        nextClaude.updated + nextCodex.updated,
      )
    },
    [applyAction],
  )

  const runCcSwitchImport = useCallback(
    async (
      request: { mode: 'default' } | { mode: 'upload'; fileName: string; dataBase64: string },
      language: AppState['settings']['language'] = appStateRef.current.settings.language,
    ) => {
      const importText = getRoutingImportText(language)
      setRoutingImportPending(true)

      try {
        const result = await importCcSwitchRouting(request)
        return {
          summary: applyImportedRoutingProfiles(result.source, result.importedProfiles, language),
        }
      } catch (error) {
        const message = importErrorMessage(error, importText.importError, importText.importTooLarge)
        setSwitchNotice(message)
        throw new Error(message)
      } finally {
        setRoutingImportPending(false)
      }
    },
    [applyImportedRoutingProfiles],
  )

  const openCcSwitchImportPicker = useCallback(() => {
    routingImportInputRef.current?.click()
  }, [])

  const handleCcSwitchFileImport = useCallback(
    async (event: ChangeEvent<HTMLInputElement>) => {
      const file = event.target.files?.[0]
      event.target.value = ''

      if (!file) {
        return
      }

      try {
        const dataBase64 = await readFileAsBase64(file)
        await runCcSwitchImport({
          mode: 'upload',
          fileName: file.name,
          dataBase64,
        })
      } catch (error) {
        setSwitchNotice(importErrorMessage(error, panelText.importError, panelText.importTooLarge))
      }
    },
    [panelText.importError, panelText.importTooLarge, runCcSwitchImport],
  )

  const clearStopCompletionFallbackTimer = useCallback((cardId: string) => {
    const fallback = stopCompletionFallbackTimersRef.current.get(cardId)
    if (fallback === undefined) {
      return
    }

    window.clearTimeout(fallback.timer)
    stopCompletionFallbackTimersRef.current.delete(cardId)
  }, [])

  const armStopCompletionFallbackTimer = useCallback(
    (cardId: string, fire: () => void, delayMs: number) => {
      const existing = stopCompletionFallbackTimersRef.current.get(cardId)
      if (existing) {
        window.clearTimeout(existing.timer)
      }

      const timer = window.setTimeout(() => {
        stopCompletionFallbackTimersRef.current.delete(cardId)
        fire()
      }, delayMs)
      stopCompletionFallbackTimersRef.current.set(cardId, { timer, fire })
    },
    [],
  )

  // 症状：服务端为了让 edits 改动卡排在 done 之前，会把终态推迟到收尾 workspace diff
  //   完成（最长 workspaceDiffHardTimeoutMs）；而这里的本地兜底只等 250ms 就 close 掉
  //   EventSource 并本地收尾，于是那次推迟白做——改动卡与文件清单照样整个丢失。
  // 根因：2026-08-02 审计——两端各自持有一个硬编码等待时间，谁也不知道对方存在。
  //   250ms 是为"服务端永远不回应"设计的（Known Pitfall 224），而"服务端明确说了它
  //   正在收尾"是一个全新的、合法的第三态，旧代码把它误当成了前者。
  // 为什么不是简单把 250ms 调大：那会让真正的"服务端失联"场景一律慢下来。让服务端
  //   在 stop 的返回值里报出它自己的上限，兜底只对这一次顺延，两端不再互相猜。
  const deferStopCompletionFallbackTimer = useCallback(
    (cardId: string, settlingWithinMs: number) => {
      const existing = stopCompletionFallbackTimersRef.current.get(cardId)
      if (!existing || settlingWithinMs <= 0) {
        return
      }

      window.clearTimeout(existing.timer)
      const timer = window.setTimeout(() => {
        stopCompletionFallbackTimersRef.current.delete(cardId)
        existing.fire()
      }, settlingWithinMs + stopSettleFallbackGraceMs)
      stopCompletionFallbackTimersRef.current.set(cardId, { timer, fire: existing.fire })
    },
    [],
  )

  // 本地冲刷和解绑必须同步完成，返回的只是后端停流回执。关标签要立刻归档最后一段输出。
  const closeStream = useCallback((cardId: string, stopRemote = false) => {
    freshRecoveryAttemptRef.current.delete(cardId)
    const active = activeStreamsRef.current.get(cardId)
    if (!active) {
      clearCodexWait(cardId)
      runStartedAtRef.current.delete(cardId)
      streamRetryCountRef.current.delete(cardId)
      transientRetryStreakRef.current.delete(cardId)
      resumeSessionLoopCountRef.current.delete(cardId)
      streamRecoveryTurnRef.current.delete(cardId)
      queueFollowUpDuringStreamRef.current.delete(cardId)
      pendingAskUserDuringStreamRef.current.delete(cardId)
      return
    }

    // Flush any buffered streaming deltas for this card before tearing down
    // the stream. Otherwise a follow-up stream can overwrite the per-card
    // buffer before the next animation-frame flush and make visible text vanish.
    flushBufferedAssistantDeltaForCard(cardId)
    flushBufferedActivitiesForCard(cardId)

    active.source.close()
    activeStreamsRef.current.delete(cardId)
    runStartedAtRef.current.delete(cardId)
    clearStopCompletionFallbackTimer(cardId)
    streamRetryCountRef.current.delete(cardId)
    transientRetryStreakRef.current.delete(cardId)
    resumeSessionLoopCountRef.current.delete(cardId)
    streamRecoveryTurnRef.current.delete(cardId)
    queueFollowUpDuringStreamRef.current.delete(cardId)
    pendingAskUserDuringStreamRef.current.delete(cardId)
    const settledRecoveryStats = settleLocalRecoveryStatsRun(
      localRecoveryStatsRef.current.get(cardId),
      'abandoned',
    )
    localRecoveryStatsRef.current.delete(cardId)
    for (const event of settledRecoveryStats.events) {
      void recordProxyStatsEvent({
        provider: active.provider,
        event,
        endpoint: '/cli/local-stream',
      }).catch(() => undefined)
    }

    if (stopRemote) {
      return stopChat(active.streamId, 'close-stream').catch(() => undefined)
    }
  }, [clearCodexWait, clearStopCompletionFallbackTimer, flushBufferedActivitiesForCard, flushBufferedAssistantDeltaForCard])

  const requestStopForCard = useCallback(
    async (cardId: string, reason: StoppedRunReason = 'manual') => {
      const active = activeStreamsRef.current.get(cardId)
      const owner = appStateRef.current.columns.find((column) => Boolean(column.cards[cardId]))
      const liveCard = owner?.cards[cardId]
      const streamId = active?.streamId ?? liveCard?.streamId

      if (!streamId) {
        return false
      }

      // 用户叫停 = 接手：5~30 分钟的兜底续传也一并撤销清零。
      clearCodexWait(cardId)
      cancelFallbackRetry(cardId, { resetCount: true })
      // 静默重连已停掉原流，正在核对原生回合。此刻用户接管要同步撤销，不能等第二次 stop。
      if (owner && !active && waitRecoveryRef.current.get(cardId)?.stoppedId === streamId) {
        forceResetRecoveryStatus(cardId)
        finalizeStoppedStreamWithoutServerAckRef.current?.(owner.id, cardId, reason)
        return true
      }
      // 这张卡正在等下一次断线续传：服务端那条流早已终态，stopChat 打过去是空操作。
      // 撤掉待触发的续传并本地收尾，否则到点（最长 5 分钟）它会自己再跑起来。
      // `!active`：续传等待期里 EventSource 已经关掉；有活连接说明新一轮已经接上，
      // 残留的句柄不算数，必须照常让服务端去停，否则界面停了、进程还在跑。
      if (owner && !active && streamRecoveryRetrySchedulerRef.current.cancel(cardId)) {
        forceResetRecoveryStatus(cardId)
        finalizeStoppedStreamWithoutServerAckRef.current?.(owner.id, cardId, reason)
        return true
      }

      // 旧停止请求可能晚于 done 和下一轮的首字。不得排空新流、删掉新订阅或改写它的状态。
      const stillOwnsStream = () => {
        const current = appStateRef.current.columns.find(column => column.cards[cardId])?.cards[cardId]
        return current?.streamId === streamId && current.status === 'streaming' &&
          (!active || activeStreamsRef.current.get(cardId)?.source === active.source)
      }
      try {
        stoppedRunReasonRef.current.set(streamId, reason)
        if (!stopAckByStreamIdRef.current.has(streamId)) {
          stopAckByStreamIdRef.current.set(streamId, 'pending')
        }
        const { settlingWithinMs, interrupted, notRunning } = await stopChat(streamId, reason)
        if (!stillOwnsStream()) {
          stoppedRunReasonRef.current.delete(streamId)
          stopAckByStreamIdRef.current.delete(streamId)
          return true
        }
        // 症状：卡片挂在「生成中」，停止键怎么点都没反应，只能关掉这张卡。
        // 根因：2026-11-20 现场，卡上的 streamId 服务端早已没有（新流被 stale-response-guard
        //   误停，见 #431），停止键 19 连点全是 unknown-stream 空操作；手动停止这条路没有
        //   「等不到 done」的本地兜底，卡了近 9 小时。
        // 为什么不能等 done：服务端说这条流不在跑，就不会再有终态事件；只要卡片还认着
        //   这条流在生成，就在这里收尾。done 已经先到的话卡片早已换了状态，下面的判断会放过。
        if (notRunning) {
          stoppedRunReasonRef.current.delete(streamId)
          const stuckOwner = appStateRef.current.columns.find((column) => Boolean(column.cards[cardId]))
          const stuckCard = stuckOwner?.cards[cardId]
          if (stuckOwner && stuckCard?.status === 'streaming' && stuckCard.streamId === streamId) {
            // 重连启动还没拿到回执，后端也确认没有运行中的流。追发消息可沿用原会话。
            const recovery = waitRecoveryRef.current.get(cardId)
            if (!active && recovery?.startingId === streamId) recovery.stoppedId = streamId
            forceResetRecoveryStatus(cardId)
            finalizeStoppedStreamWithoutServerAckRef.current?.(stuckOwner.id, cardId, reason)
          }
          return true
        }
        // done 先到时收尾路径已删掉条目，这里不再写回（否则每次停止漏一条）；
        // 重复 stop 只回报首次的结果（服务端幂等），已确认的软中断不被降级。
        const ack = stopAckByStreamIdRef.current.get(streamId)
        if (ack !== undefined && ack !== 'soft') {
          stopAckByStreamIdRef.current.set(streamId, interrupted ? 'soft' : 'hard')
        }
        // 服务端刻意推迟了终态（正在等收尾 workspace diff）：把本地兜底顺延到它
        // 承诺的上限之后，否则兜底会抢在 edits 改动卡之前 close 掉 EventSource。
        deferStopCompletionFallbackTimer(cardId, settlingWithinMs)
        return true
      } catch (error) {
        stoppedRunReasonRef.current.delete(streamId)
        stopAckByStreamIdRef.current.delete(streamId)
        if (!stillOwnsStream()) return false
        flushBufferedAssistantDeltaForCard(cardId)
        flushBufferedActivitiesForCard(cardId)
        active?.source.close()
        activeStreamsRef.current.delete(cardId)
        clearStopCompletionFallbackTimer(cardId)
        streamRetryCountRef.current.delete(cardId)
        transientRetryStreakRef.current.delete(cardId)
        resumeSessionLoopCountRef.current.delete(cardId)
        streamRecoveryTurnRef.current.delete(cardId)
        queueFollowUpDuringStreamRef.current.delete(cardId)
        pendingAskUserDuringStreamRef.current.delete(cardId)

        if (!owner) {
          runStartedAtRef.current.delete(cardId)
          return false
        }

        const durationMessage = consumeRunDurationMessage(runStartedAtRef.current, cardId)
        const actions: IdeAction[] = [
          {
            type: 'appendMessages',
            columnId: owner.id,
            cardId,
            messages: [createMessage('system', errorMessage(error, text.unexpectedError))],
          },
          {
            type: 'updateCard',
            columnId: owner.id,
            cardId,
            patch: { status: 'error', streamId: undefined, backgroundWorkPending: false },
          },
        ]
        if (durationMessage) {
          actions.push({
            type: 'appendMessages',
            columnId: owner.id,
            cardId,
            messages: [durationMessage],
          })
        }
        persistAfterActions(actions, applyActions(actions))
        return false
      }
    },
    [
      applyActions,
      cancelFallbackRetry,
      clearCodexWait,
      clearStopCompletionFallbackTimer,
      deferStopCompletionFallbackTimer,
      flushBufferedActivitiesForCard,
      flushBufferedAssistantDeltaForCard,
      forceResetRecoveryStatus,
      persistAfterActions,
      text.unexpectedError,
    ],
  )

  // 关卡时队列随卡一起从状态中删除，停流前只需撤销运行时投递。
  // 2026-12-16：逐卡提交空队列会让关 80 个标签先复制并保存 80 次尚未关闭的全看板。
  const discardRuntimeQueues = useCallback((cardIds: readonly string[]) => {
    let changed = false
    for (const id of cardIds) {
      queuedSendEdits.current.clear(id)
      if (queuedSendRequestsRef.current.delete(id)) changed = true
    }
    if (changed) {
      setQueuedSendSummaries(current => {
        const copy = new Map(current)
        for (const id of cardIds) copy.delete(id)
        return copy
      })
    }
  }, [])

  const commitQueuedSends = useCallback((cardId: string, queue: readonly QueuedSendRequest[]) => {
    const nextQueue = queue.map((request) => ({
      ...request,
      attachments: request.attachments.map((attachment) => ({ ...attachment })),
    }))
    const nextSummary = summarizeQueuedSends(nextQueue)
    if (nextSummary) {
      queuedSendRequestsRef.current.set(cardId, nextQueue)
      setQueuedSendSummaries((current) => {
        const previousSummary = current.get(cardId)
        if (
          previousSummary &&
          previousSummary.count === nextSummary.count &&
          previousSummary.nextPreview === nextSummary.nextPreview &&
          previousSummary.nextAttachmentCount === nextSummary.nextAttachmentCount
        ) {
          return current
        }
        return new Map(current).set(cardId, nextSummary)
      })
    } else {
      discardRuntimeQueues([cardId])
    }

    const owner = appStateRef.current.columns.find((column) => Boolean(column.cards[cardId]))
    if (!owner) {
      return
    }

    const action: IdeAction = {
      type: 'updateCard',
      columnId: owner.id,
      cardId,
      patch: { queuedSends: nextQueue },
    }
    persistImmediately(applyAction(action))
  }, [applyAction, discardRuntimeQueues, persistImmediately])

  const enqueueQueuedSend = useCallback((cardId: string, request: QueuedSendRequest) => {
    const currentQueue = queuedSendRequestsRef.current.get(cardId) ?? []
    commitQueuedSends(cardId, [...currentQueue, request])
  }, [commitQueuedSends])

  const clearQueuedSends = useCallback((cardId: string) => {
    commitQueuedSends(cardId, [])
  }, [commitQueuedSends])

  // 症状：点「取消延后」后排队的文字和图片直接消失，用户得重打。
  // 根因：取消只调 clearQueuedSends 清队列，从没把内容放回输入框草稿。
  // 为什么不能换写法：必须在清队列前先读队列，并拼在现有草稿前面而不是覆盖用户正在打的字。
  const cancelQueuedSendsToDraft = useCallback((cardId: string) => {
    const queue = queuedSendRequestsRef.current.get(cardId) ?? []
    const owner = appStateRef.current.columns.find((column) => Boolean(column.cards[cardId]))
    const restoredPrompt = queue.map((request) => request.prompt).filter((prompt) => prompt.trim()).join('\n\n')
    const restoredAttachments = queue.flatMap((request) => request.attachments)
    clearQueuedSends(cardId)
    if (!owner || (!restoredPrompt && restoredAttachments.length === 0)) {
      return
    }

    const card = appStateRef.current.columns.find((column) => column.id === owner.id)?.cards[cardId]
    const currentDraft = card?.draft ?? ''
    const actions: IdeAction[] = []
    if (restoredPrompt) {
      actions.push({
        type: 'setCardDraft',
        columnId: owner.id,
        cardId,
        draft: currentDraft.trim() ? `${restoredPrompt}\n\n${currentDraft}` : restoredPrompt,
      })
    }
    if (restoredAttachments.length > 0) {
      actions.push({
        type: 'updateCard',
        columnId: owner.id,
        cardId,
        patch: { draftAttachments: [...(card?.draftAttachments ?? []), ...restoredAttachments] },
      })
    }
    persistAfterActions(actions, applyActions(actions))
  }, [applyActions, clearQueuedSends, persistAfterActions])

  const resolveQueuedSendColumnId = useCallback((fallbackColumnId: string, cardId: string) => {
    return resolveQueuedSendTargetColumnId(appStateRef.current.columns, fallbackColumnId, cardId)
  }, [])

  const dispatchNextQueuedSend = useCallback((columnId: string, cardId: string, interrupt = false) => {
    const currentQueue = queuedSendRequestsRef.current.get(cardId)
    if (!currentQueue || currentQueue.length === 0) {
      return
    }

    const targetColumnId = resolveQueuedSendColumnId(columnId, cardId)
    if (!targetColumnId) {
      clearQueuedSends(cardId)
      return
    }

    const nextRequest = currentQueue[0]
    if (!nextRequest || queuedSendEdits.current.blocks(cardId, nextRequest.id, !interrupt)) {
      return
    }

    commitQueuedSends(cardId, currentQueue.slice(1))

    queueMicrotask(() => {
      void sendMessageRef.current?.(targetColumnId, cardId, nextRequest.prompt, nextRequest.attachments, {
        mode: interrupt ? 'interrupt' : 'auto',
        queuedRequest: nextRequest,
        sendSource: interrupt ? 'queued-send-interrupt' : 'queued-send',
      })
    })
  }, [clearQueuedSends, commitQueuedSends, resolveQueuedSendColumnId])

  const finalizeStoppedStreamWithoutServerAck = useCallback((
    columnId: string,
    cardId: string,
    reason: StoppedRunReason,
  ) => {
    const active = activeStreamsRef.current.get(cardId)
    flushBufferedAssistantDeltaForCard(cardId)
    flushBufferedActivitiesForCard(cardId)
    active?.source.close()
    activeStreamsRef.current.delete(cardId)
    clearStopCompletionFallbackTimer(cardId)
    streamRetryCountRef.current.delete(cardId)
    transientRetryStreakRef.current.delete(cardId)
    resumeSessionLoopCountRef.current.delete(cardId)
    streamRecoveryTurnRef.current.delete(cardId)
    queueFollowUpDuringStreamRef.current.delete(cardId)
    pendingAskUserDuringStreamRef.current.delete(cardId)

    if (active?.streamId) {
      stoppedRunReasonRef.current.delete(active.streamId)
    }

    const liveCard = appStateRef.current.columns.find((column) => column.id === columnId)?.cards[cardId]
    const stoppedStreamId = active?.streamId ?? liveCard?.streamId
    // done 没到但 stop 回执说了软中断：进程与原生会话都活着，和 done 带 interrupted:true
    // 同等对待（#369），否则 follow-up 被迫 seeded 冷启动、把历史截图重附重读。
    const softInterrupted = stoppedStreamId
      ? stopAckByStreamIdRef.current.get(stoppedStreamId) === 'soft' || waitRecoveryRef.current.get(cardId)?.stoppedId === stoppedStreamId
      : false
    if (stoppedStreamId) {
      stopAckByStreamIdRef.current.delete(stoppedStreamId)
    }
    if (!liveCard) {
      return
    }

    // 等不到服务端确认的停止同样是回合收尾：占用照记，挂着的压缩边界照定。
    // App 发起的压缩在这里被停掉时不另加「没有完成」的说明——下面已经有一行「已停止」。
    const runEnd = settleRunEndForCard({
      cardId,
      messages: liveCard.messages,
      provider: liveCard.provider,
      isAutoCompactRun: isAppAutoCompactRunOnCard(liveCard.messages, stoppedStreamId),
      boundary: { stopped: true },
      durationMessage: consumeRunDurationMessage(runStartedAtRef.current, cardId),
    })
    const actions: IdeAction[] = [
      {
        type: 'finishStoppedStream',
        columnId,
        cardId,
        stoppedMessage:
          reason !== 'ask-user-answer'
            ? createStoppedRunMessage(appStateRef.current.settings.language, reason)
            : undefined,
        ...(softInterrupted ? { softInterrupted: true } : {}),
      },
    ]
    if (runEnd.updates.length > 0) {
      actions.unshift({
        type: 'upsertMessages',
        columnId,
        cardId,
        messages: runEnd.updates,
      })
    }
    if (runEnd.durationMessage) {
      actions.push({
        type: 'appendMessages',
        columnId,
        cardId,
        messages: [runEnd.durationMessage],
      })
    }

    persistAfterActions(actions, applyActions(actions))
    dispatchNextQueuedSend(columnId, cardId)
  }, [
    applyActions,
    clearStopCompletionFallbackTimer,
    dispatchNextQueuedSend,
    flushBufferedActivitiesForCard,
    flushBufferedAssistantDeltaForCard,
    persistAfterActions,
  ])
  finalizeStoppedStreamWithoutServerAckRef.current = finalizeStoppedStreamWithoutServerAck

  const changeQueuedSendItem = useCallback<QueuedSendHandler>((cardId, action) => {
    const current = queuedSendRequestsRef.current.get(cardId)
    const owner = appStateRef.current.columns.find((column) => column.cards[cardId])
    if (!owner || !current?.some((request) => request.id === action.id)) {
      queuedSendEdits.current.finish(cardId, action.id)
      return false
    }
    if (action.type === 'begin') return queuedSendEdits.current.begin(cardId, action.id)

    const due = queuedSendEdits.current.finish(cardId, action.id)
    if (action.type !== 'withdraw' && due === undefined) return false
    if (action.type !== 'discard') {
      const next = changeQueuedSend(current, action.id, action.type === 'save' ? action.prompt : null)
      if (next !== current) commitQueuedSends(cardId, next)
    }
    if (due && current[0]?.id === action.id && owner.cards[cardId]?.status !== 'streaming') {
      dispatchNextQueuedSend(owner.id, cardId)
    }
    return true
  }, [commitQueuedSends, dispatchNextQueuedSend])

  const buildWakeTimerTargetReleaseActions = useCallback((
    finishedCardId: string,
    { forceRelease = false }: { forceRelease?: boolean } = {},
  ): IdeAction[] => {
    const actions: IdeAction[] = []
    const finishedCard = appStateRef.current.columns
      .flatMap((column) => Object.values(column.cards))
      .find((card) => card.id === finishedCardId)
    const completedTargetHasPendingWakeBatch =
      (finishedCard?.wakeTimerQueuedSends?.length ?? 0) > 0
    for (const column of appStateRef.current.columns) {
      for (const card of Object.values(column.cards)) {
        const currentTargetIds = card.wakeTimerPendingTargetIds ?? []
        if (!currentTargetIds.includes(finishedCardId)) {
          continue
        }

        // 症状：左邻本轮结束后仍处于待唤醒，右侧链却被完成广播提前放行。
        // 根因：首次入队虽识别 pending batch，但后续广播只看 idle；workspace 模式又不能跟等批次，否则会死锁。
        // 被否决：全局压住完成广播；左邻和点名等待都要等下一批，取消批次则 forceRelease 显式解锁。
        if (!shouldReleaseCompletedWakeTimerTarget({
          waitingMode: card.wakeTimerMode ?? 'workspace-agents',
          completedTargetHasPendingWakeBatch,
          forceRelease,
          explicitTargets: card.wakeTimerExplicitTargets === true,
        })) {
          continue
        }

        actions.push({
          type: 'updateCard',
          columnId: column.id,
          cardId: card.id,
          patch: {
            wakeTimerPendingTargetIds: removeCompletedWakeTimerTarget(
              currentTargetIds,
              finishedCardId,
            ),
          },
        })
      }
    }
    return actions
  }, [])

  const clearWakeTimerBatch = useCallback((columnId: string, cardId: string) => {
    const column = appStateRef.current.columns.find((entry) => entry.id === columnId)
    const card = column?.cards[cardId]
    if (!card) {
      return
    }

    const action: IdeAction = {
      type: 'updateCard',
      columnId,
      cardId,
      patch: {
        wakeTimerQueuedSends: [],
        wakeTimerArmedAt: undefined,
        wakeTimerWakeAt: undefined,
        wakeTimerPendingTargetIds: [],
        wakeTimerExplicitTargets: undefined,
        ...buildWakeTimerBatchEndPatch({
          autoActivated: card.wakeTimerAutoActivated === true,
        }),
      },
    }
    persistImmediately(applyAction(action))
  }, [applyAction, persistImmediately])

  const cancelWakeTimerBatch = useCallback((columnId: string, cardId: string) => {
    const card = appStateRef.current.columns.find((entry) => entry.id === columnId)?.cards[cardId]
    const queue = card?.wakeTimerQueuedSends ?? []
    if (!card || queue.length === 0) {
      return
    }

    const restoredDraft = buildCanceledWakeTimerDraft({
      requests: queue,
      currentDraft: card.draft,
      currentDraftAttachments: card.draftAttachments ?? [],
    })
    // 症状：2026-07-27 用户取消计时器后，待唤醒消息会直接消失。
    // 根因：旧路径只清空持久化队列，没有把 payload 转回 composer 草稿。
    // 被否决：只在 UI 临时回填会在切 Tab/重启后再次丢失；见 wake-timer SPEC。
    const actions: IdeAction[] = [
      {
        type: 'updateCard',
        columnId,
        cardId,
        patch: {
          ...restoredDraft,
          wakeTimerQueuedSends: [],
          wakeTimerArmedAt: undefined,
          wakeTimerWakeAt: undefined,
          wakeTimerPendingTargetIds: [],
          wakeTimerExplicitTargets: undefined,
          ...buildWakeTimerBatchEndPatch({
            autoActivated: card.wakeTimerAutoActivated === true,
          }),
        },
      },
      // 取消后这张卡永远不会自己开跑，也就永远不会发出完成广播；下游 left-tab 链
      // 若继续等它就永久卡死。「立即唤醒」不走这里——那张卡马上 streaming，正常
      // 完成广播会接手。见 wake-timer SPEC「链式待唤醒」。
      ...buildWakeTimerTargetReleaseActions(cardId, { forceRelease: true }),
    ]
    persistAfterActions(actions, applyActions(actions))
    queueMicrotask(() => flushReadyWakeTimersRef.current?.())
  }, [applyActions, buildWakeTimerTargetReleaseActions, persistAfterActions])

  /**
   * 卡片 patch 的统一入口，顺带处理「挂起批次改唤醒条件」。
   *
   * 症状：待唤醒卡上换唤醒方式，下拉变了但等待条件还是老的。
   * 根因：arm 数据只在首条消息入队时算，patch 不回流。
   * 被否决：在 UI 侧各自调 armWakeTimerBatch —— composer 状态行、设置菜单、
   *   看板抽屉三个入口都能改条件，任何一处漏掉就是同一个 bug；
   *   见 wake-timer SPEC「随时改条件」。
   */
  const patchCardWithWakeTimerRearm = useCallback((
    columnId: string,
    cardId: string,
    patch: Partial<ChatCard>,
    // 只有用户自己在 composer 设置菜单里选的条件才成为新会话默认；看板抽屉和
    // 超管 MCP 共用这条通道，Agent 设的模式不能变成用户偏好（pitfall #40 同源）。
    { rememberPreference = false }: { rememberPreference?: boolean } = {},
  ) => {
    const state = appStateRef.current
    const column = state.columns.find((entry) => entry.id === columnId)
    const card = column?.cards[cardId]
    const targetCardIds = patch.wakeTimerTargetCardIds ?? card?.wakeTimerTargetCardIds
    const rearm = column && card
      ? rearmWakeTimerBatchForPatch({
          patch,
          card,
          // 显式名单可跨工作区点名：候选卡必须来自全部工作区列（见 selectWakeTimerCandidateCards）。
          cards: selectWakeTimerCandidateCards({
            columns: state.columns,
            columnId,
            targetCardIds,
          }).map((entry) => ({
            id: entry.id,
            status: entry.status,
            isAgent: !MODEL_PICKER_HIDDEN_TOOL_MODELS.has(entry.model),
            hasPendingWakeBatch: (entry.wakeTimerQueuedSends?.length ?? 0) > 0,
            backgroundWorkPending: isWakeTimerPeerBackgroundBusy(entry),
          })),
          paneTabIds: resolveWakeTimerNeighbourIds({
            cardId,
            paneTabIds: findPaneForTab(column.layout, cardId)?.tabs,
            cards: column.cards,
          }),
          nowMs: Date.now(),
        })
      : null

    // 切进一个永远不会满足的条件（left-tab 没有左邻）等于把批次埋掉，保持原条件。
    if (rearm && !rearm.ok) {
      return
    }

    const action: IdeAction = {
      type: 'updateCard',
      columnId,
      cardId,
      patch: rearm ? { ...patch, ...rearm.patch } : patch,
    }
    // 见 wake-timer SPEC「记住上次的唤醒方式」。
    const wakeTimerPreference = rememberPreference
      ? collectWakeTimerDefaultPreference(patch)
      : null
    if (wakeTimerPreference) {
      const actions: IdeAction[] = [action, { type: 'updateSettings', patch: wakeTimerPreference }]
      persistAfterActions(actions, applyActions(actions))
    } else {
      persistAfterAction(action.type, applyAction(action))
    }

    if (rearm) {
      queueMicrotask(() => flushReadyWakeTimersRef.current?.())
    }
  }, [applyAction, applyActions, persistAfterAction, persistAfterActions])

  const enqueueWakeTimerSend = useCallback((
    columnId: string,
    cardId: string,
    request: QueuedSendRequest,
    // 空闲卡右键发送时逐卡开关可能还没开。它必须和批次写进同一个 patch：
    // arm 可能返回 left-target-unavailable 并回落到立即发送，先写开关会留下
    // 一个"开着但没有批次"的假状态。见 wake-timer SPEC「右键发送 → 计划唤醒」。
    {
      activateCard = false,
      explicitTargets,
    }: {
      activateCard?: boolean
      /**
       * 超管点名的等待名单 + 兜底上限，直接 seed 进 arm 数据，**不经过**
       * `armWakeTimerBatch`：那个函数只认 streaming 快照与左邻拓扑，算不出
       * "刚被建出来、还没开跑的那张卡"。
       */
      explicitTargets?: { targetIds: readonly string[]; timeoutMinutes: number }
    } = {},
  ) => {
    const state = appStateRef.current
    const column = state.columns.find((entry) => entry.id === columnId)
    const card = column?.cards[cardId]
    if (!column || !card) {
      return false
    }

    const currentQueue = card.wakeTimerQueuedSends ?? []
    // 用户自己攒着的批次不能被超管劫持：改掉它的条件会让用户排在三小时后的那
    // 几条消息跟着 note 一起提前发出去。这种情况下只把 note 追加进去，条件沿用
    // 用户的。反过来，覆盖超管自己上一次注册的等待是正常的"刷新等待对象"。
    const seedExplicitTargets = explicitTargets !== undefined
      && (currentQueue.length === 0 || card.wakeTimerExplicitTargets === true)
    let armPatch: Pick<
      ChatCard,
      | 'wakeTimerArmedAt'
      | 'wakeTimerWakeAt'
      | 'wakeTimerPendingTargetIds'
      | 'wakeTimerExplicitTargets'
      | 'wakeTimerMode'
    >

    if (seedExplicitTargets && explicitTargets) {
      const nowMs = Date.now()
      armPatch = {
        wakeTimerArmedAt: new Date(nowMs).toISOString(),
        wakeTimerWakeAt: new Date(nowMs + explicitTargets.timeoutMinutes * 60_000).toISOString(),
        wakeTimerPendingTargetIds: [...explicitTargets.targetIds],
        wakeTimerExplicitTargets: true,
        // 条件判定按 mode 分流，而 `duration` 那条**完全忽略** pendingTargetIds ——
        // 卡上残留的旧模式会把"等这几张卡"悄悄变成"干等 N 分钟"。
        wakeTimerMode: 'workspace-agents',
      }
    } else if (currentQueue.length > 0 && card.wakeTimerArmedAt) {
      armPatch = {
        wakeTimerArmedAt: card.wakeTimerArmedAt,
        wakeTimerWakeAt: card.wakeTimerWakeAt,
        wakeTimerPendingTargetIds: card.wakeTimerPendingTargetIds ?? [],
      }
    } else {
      const pane = findPaneForTab(column.layout, cardId)
      const arm = armWakeTimerBatch({
        mode: card.wakeTimerMode ?? 'workspace-agents',
        ownerCardId: cardId,
        durationMinutes: card.wakeTimerDurationMinutes ?? 30,
        targetCardIds: card.wakeTimerTargetCardIds,
        nowMs: Date.now(),
        // 显式名单可跨工作区点名：候选卡必须来自全部工作区列（见 selectWakeTimerCandidateCards）。
        cards: selectWakeTimerCandidateCards({
          columns: state.columns,
          columnId,
          targetCardIds: card.wakeTimerTargetCardIds,
        }).map((entry) => ({
          id: entry.id,
          status: entry.status,
          isAgent: !MODEL_PICKER_HIDDEN_TOOL_MODELS.has(entry.model),
          hasPendingWakeBatch: (entry.wakeTimerQueuedSends?.length ?? 0) > 0,
          backgroundWorkPending: isWakeTimerPeerBackgroundBusy(entry),
        })),
        // 看板项不在任何 pane.tabs 里，所以 left-tab 模式的"左邻"要换成它
        // 所在泳道的上一项 —— 需求里的"左侧变为上方"。
        paneTabIds: resolveWakeTimerNeighbourIds({
          cardId,
          paneTabIds: pane?.tabs,
          cards: column.cards,
        }),
      })
      if (!arm.ok) {
        return false
      }
      armPatch = {
        wakeTimerArmedAt: arm.armedAt,
        wakeTimerWakeAt: arm.wakeAt,
        wakeTimerPendingTargetIds: arm.pendingTargetIds,
        wakeTimerExplicitTargets: arm.explicitTargets === true ? true : undefined,
      }
    }

    const action: IdeAction = {
      type: 'updateCard',
      columnId,
      cardId,
      patch: {
        wakeTimerQueuedSends: [...currentQueue, request],
        // 右键替用户开的开关必须留下来源标记，否则批次结束后无法判断该不该关回去，
        // 这张卡会永久吞掉之后每一次普通回车。见 wake-timer.ts buildWakeTimerBatchEndPatch。
        ...(activateCard ? { wakeTimerActive: true, wakeTimerAutoActivated: true } : {}),
        ...armPatch,
      },
    }
    persistImmediately(applyAction(action))
    queueMicrotask(() => flushReadyWakeTimersRef.current?.())
    return true
  }, [applyAction, persistImmediately])

  const flushReadyWakeTimers = useCallback(() => {
    const state = appStateRef.current
    const nowMs = Date.now()
    const actions: IdeAction[] = []
    const readyBatches: Array<{
      columnId: string
      cardId: string
      prompt: string
      attachments: ImageAttachment[]
    }> = []

    // 目标存不存在按**整个 state** 算，不按本列算：卡可以被拖到另一列（moveTab
    // 支持跨列），而"不在这一列"不等于"已经完成"。按列算会让一次拖拽被当成
    // 目标交付，等待方立刻误醒。
    const validTargetIds = new Set(
      state.columns
        .flatMap((column) => Object.values(column.cards))
        .filter((card) => !MODEL_PICKER_HIDDEN_TOOL_MODELS.has(card.model))
        .map((card) => card.id),
    )

    const allCardSnapshots = state.columns
      .flatMap((column) => Object.values(column.cards))
      .map((entry) => ({
        id: entry.id,
        status: entry.status,
        isAgent: true,
        backgroundWorkPending: isWakeTimerPeerBackgroundBusy(entry),
        hasPendingWakeBatch: (entry.wakeTimerQueuedSends?.length ?? 0) > 0,
        stableCompletion: entry.wakeTimerCompleted === true && !pendingTurnStartsRef.current.has(entry.id),
      }))

    for (const column of state.columns) {
      for (const card of Object.values(column.cards)) {
        const queue = card.wakeTimerQueuedSends ?? []
        if (queue.length === 0) {
          continue
        }

        const currentTargetIds = card.wakeTimerPendingTargetIds ?? []
        const mode: WakeTimerMode = card.wakeTimerMode ?? 'workspace-agents'
        const pendingTargetIds = pruneIdleWorkspaceWakeTimerTargets({
          mode,
          explicitTargets: card.wakeTimerExplicitTargets === true,
          targetIds: currentTargetIds.filter(
            (targetId) => targetId !== card.id && validTargetIds.has(targetId),
          ),
          cards: allCardSnapshots,
          settlingTargetIds: new Set(wakeTimerCompletionTimersRef.current.keys()),
        })
        const activePeerIds = mode === 'workspace-agents'
          ? Object.values(column.cards)
              .filter((peer) =>
                peer.id !== card.id &&
                (peer.status === 'streaming' || isWakeTimerPeerBackgroundBusy(peer)) &&
                !MODEL_PICKER_HIDDEN_TOOL_MODELS.has(peer.model),
              )
              .map((peer) => peer.id)
          : []
        const ready = isWakeTimerConditionReady({
          mode,
          ownerStatus: card.status,
          ownerBackgroundWorkPending: card.backgroundWorkPending === true,
          pendingTargetIds,
          activePeerIds,
          explicitTargets: card.wakeTimerExplicitTargets === true,
          wakeAt: card.wakeTimerWakeAt,
          nowMs,
        })

        if (ready) {
          readyBatches.push({
            columnId: column.id,
            cardId: card.id,
            ...mergeWakeTimerRequests(queue),
          })
          actions.push({
            type: 'updateCard',
            columnId: column.id,
            cardId: card.id,
            patch: {
              wakeTimerQueuedSends: [],
              wakeTimerArmedAt: undefined,
              wakeTimerWakeAt: undefined,
              wakeTimerPendingTargetIds: [],
              wakeTimerExplicitTargets: undefined,
              ...buildWakeTimerBatchEndPatch({
                autoActivated: card.wakeTimerAutoActivated === true,
              }),
            },
          })
        } else if (
          pendingTargetIds.length !== currentTargetIds.length ||
          pendingTargetIds.some((targetId, index) => targetId !== currentTargetIds[index])
        ) {
          actions.push({
            type: 'updateCard',
            columnId: column.id,
            cardId: card.id,
            patch: { wakeTimerPendingTargetIds: pendingTargetIds },
          })
        }
      }
    }

    if (actions.length > 0) {
      persistAfterActions(actions, applyActions(actions))
    }

    if (readyBatches.length > 0) {
      queueMicrotask(() => {
        void Promise.all(
          readyBatches.map((batch) =>
            sendMessageRef.current?.(
              batch.columnId,
              batch.cardId,
              batch.prompt,
              batch.attachments,
              { origin: 'wake-timer-release' },
            ),
          ),
        )
      })
    }
  }, [applyActions, persistAfterActions])
  flushReadyWakeTimersRef.current = flushReadyWakeTimers

  const sendWakeTimerBatchNow = useCallback((columnId: string, cardId: string) => {
    const card = appStateRef.current.columns.find((column) => column.id === columnId)?.cards[cardId]
    const queue = card?.wakeTimerQueuedSends ?? []
    if (!card || queue.length === 0) {
      return
    }

    const batch = mergeWakeTimerRequests(queue)
    clearWakeTimerBatch(columnId, cardId)
    queueMicrotask(() => {
      void sendMessageRef.current?.(columnId, cardId, batch.prompt, batch.attachments, {
        mode: 'interrupt',
        origin: 'wake-timer-release',
      })
    })
  }, [clearWakeTimerBatch])

  // 症状：开着鞭策的卡在**非活动 tab** 上跑完就再也不被鞭策（2026-08-27 用户 state.json
  //   实证：那张 armed 卡 status 已 idle、末尾写着「尚未解决：…」，却停着不动）。
  // 根因：判定原先只挂在 ChatCard 的 streaming→idle effect 上，而非活动 tab 的 ChatCard
  //   整棵子树会被卸载，那次状态跳变没有观察者；切回去也不补发。
  // 被否决：把聊天卡加进 `cardKeepsPaneRuntimeWhenInactive` 常驻白名单 —— 会让所有非活动
  //   卡常驻渲染，重开 streaming textarea 抢焦点那一族老坑。
  // 因此改挂在这条 App 层的稳定完成广播上：它读 appStateRef，与组件挂不挂载无关。
  const runAutoUrgeForSettledCard = useCallback(
    async (columnId: string, settledCard: ChatCard, isCurrent: () => boolean) => {
      const settings = appStateRef.current.settings
      const plan = planAutoUrgeForCompletedCard(
        {
          messages: settledCard.messages,
          sessionId: settledCard.sessionId,
          status: settledCard.status,
          model: settledCard.model,
          autoUrgeActive: settledCard.autoUrgeActive === true,
          autoUrgeProfileId: settledCard.autoUrgeProfileId,
          backgroundWorkPending: settledCard.backgroundWorkPending === true,
          repeatLoopActive: settledCard.repeatLoopActive === true,
        },
        {
          autoUrgeEnabled: settings.autoUrgeEnabled,
          autoUrgeProfiles: settings.autoUrgeProfiles,
          autoUrgeMessage: settings.autoUrgeMessage,
          autoUrgeSuccessKeyword: settings.autoUrgeSuccessKeyword,
          autoUrgeGlobalControlEnabled: settings.autoUrgeGlobalControlEnabled,
          autoUrgeGlobalActive: settings.autoUrgeGlobalActive,
          autoUrgeGlobalProfileId: settings.autoUrgeGlobalProfileId,
          repeatLoopEnabled: settings.repeatLoopEnabled,
        },
      )

      if (plan.kind === 'skip') {
        return
      }

      const disableCardUrge = () => {
        // 全局鞭策不写卡：关掉的应该是那个全局开关，而不是替用户把某张卡的开关按掉。
        if (plan.source !== 'card') {
          return
        }
        const action: IdeAction = {
          type: 'updateCard',
          columnId,
          cardId: settledCard.id,
          patch: { autoUrgeActive: false },
        }
        persistAfterAction(action.type, applyAction(action))
      }

      if (plan.kind === 'disable') {
        disableCardUrge()
        return
      }

      const sendUrge = (message: string) => {
        // 判定期间用户可能已经手动发了消息；只鞭策仍然闲着的卡。
        const stillIdle = appStateRef.current.columns
          .find((column) => column.id === columnId)
          ?.cards[settledCard.id]
        if (!stillIdle || stillIdle.status !== 'idle') {
          return
        }
        return sendMessageRef.current?.(columnId, settledCard.id, message, [], {
          origin: 'auto-urge',
          isCurrentAutoUrge: isCurrent,
          sendSource: `auto-urge-settled:${plan.source}`,
        })
      }

      if (plan.kind === 'judge') {
        const judgeModel = plan.judgeModel.trim()
        const judgeText = getLatestAssistantTurnText(settledCard.messages)
        if (!judgeModel || !judgeText) {
          return
        }

        const verdict = await judgeUrgeWithOllama({ model: judgeModel, text: judgeText })
          .catch(() => undefined)
        // 判官不可用或答案读不懂就闭嘴，不要盲目鞭策。
        if (!isCurrent() || !verdict?.ok || typeof verdict.shouldContinue !== 'boolean') {
          return
        }
        if (!verdict.shouldContinue) {
          disableCardUrge()
          return
        }
      }

      return sendUrge(plan.message)
    },
    [applyAction, persistAfterAction],
  )

  const startReflection = useCallback((columnId: string, cardId: string, rule: QuickMessage) => {
    void sendMessageRef.current?.(columnId, cardId, rule.prompt, [], {
      quickMessageName: rule.name,
      origin: 'reflection', skipLocalSlashCommands: true,
    })
  }, [])

  const startNextRepeatLoopRound = useCallback(async (plan: NonNullable<ReturnType<typeof prepareRepeatLoop>>, onArchiveFinish: () => void) => {
    const { step, action } = plan
    const { columnId, cardId, archiveEntryId, expectedHistoryKey } = action
    if (step.kind === 'finish') return
    const readCard = () => getColumnById(appStateRef.current.columns, columnId)?.cards[cardId]
    let prompt: string | null
    if (step.kind === 'archive') {
      // 归档取回时用户可能已接手、关循环或换轮。仅 status=idle 不足以排除期间刚跑完的另一轮。
      const tailId = readCard()?.messages.at(-1)?.id
      let archivedPrefix: ChatMessage[] = []
      try {
        const response = await loadCompactedCardHistory({ cardId: expectedHistoryKey })
        archivedPrefix = response.snapshot?.messages ?? []
      } catch (error) {
        console.warn('[repeat-loop] failed to load archived first prompt', error)
      }
      const card = readCard()
      if (!card || card.status !== 'idle' || card.messages.at(-1)?.id !== tailId ||
        (card.repeatLoopBatch?.historyKey ?? card.id) !== expectedHistoryKey) return
      const current = planRepeatLoopRound({
        card, featureEnabled: appStateRef.current.settings.repeatLoopEnabled, completionKind: 'terminal',
      }, archivedPrefix)
      if (!current || current.kind === 'archive') return
      if (current.kind === 'finish') {
        if (card.repeatLoopBatch) {
          persistAfterAction(action.type, applyAction({ ...action, archiveEntryId: undefined }))
        } else {
          const stop: IdeAction = { type: 'updateCard', columnId, cardId, patch: { repeatLoopActive: false } }
          persistAfterAction(stop.type, applyAction(stop))
        }
        onArchiveFinish()
        return
      }
      prompt = current.prompt
      persistAfterAction(action.type, applyAction({ ...action, archivedPrefix }))
    } else {
      prompt = step.prompt
    }
    // 不在旧会话上重发：reducer 必须已原子归档并切换到这一次的空白会话。
    const next = readCard()
    if (next?.repeatLoopBatch?.historyKey === archiveEntryId && next?.messages.length === 0) {
      void sendMessageRef.current?.(columnId, cardId, prompt, [])
    }
  }, [applyAction, persistAfterAction])

  const scheduleStableWakeTimerCompletion = useCallback((completedCardId: string, finishedLoop = false) => {
    const previousTimer = wakeTimerCompletionTimersRef.current.get(completedCardId)
    if (previousTimer !== undefined) {
      window.clearTimeout(previousTimer)
    }

    const timer = window.setTimeout(async () => {
      // 判官和原生会话检查可能异步返回。保留稳定窗口标记，避免期间把空闲误判为完成；
      // 一旦实际开跑或重置，旧回调即失效，不能替新一轮发完成广播。
      const isCurrent = () => wakeTimerCompletionTimersRef.current.get(completedCardId) === timer
      const findOwner = () => appStateRef.current.columns.find(column => Object.hasOwn(column.cards, completedCardId))
      const owner = findOwner()
      const settledCard = owner?.cards[completedCardId]
      try {
        if (owner && settledCard && !finishedLoop) {
          await runAutoUrgeForSettledCard(owner.id, settledCard, isCurrent)
        }
        if (!isCurrent()) return
      } finally {
        if (isCurrent()) wakeTimerCompletionTimersRef.current.delete(completedCardId)
      }
      const completedColumn = findOwner()
      const completedCard = completedColumn?.cards[completedCardId]
      if (!completedColumn || !completedCard || !shouldConfirmWakeTimerCompletion({
        normalCompletion: true,
        statusAfterStability: completedCard.status,
        backgroundWorkPending: completedCard.backgroundWorkPending === true,
      })) {
        // 稳定窗口里目标转成 error/消失：它不再算 settling，重扫一次让闲置剪枝摘掉它，
        // 否则要等下一次拓扑变化才发车。
        flushReadyWakeTimersRef.current?.()
        return
      }

      const actions = buildWakeTimerTargetReleaseActions(completedCardId)
      actions.push({
        type: 'updateCard', columnId: completedColumn.id, cardId: completedCardId,
        patch: { wakeTimerCompleted: true },
      })
      persistAfterActions(actions, applyActions(actions))
      flushReadyWakeTimersRef.current?.()
      // 自动化看板的自动触发挂在同一个稳定窗口上：这样"AI 真的结束了"这个
      // 判断与唤醒链共用同一套已经调好的判据（含原生后台等待），不另造一套。
      evaluateAutomationBoardTemplateTriggersRef.current?.(completedCardId)
    }, wakeTimerCompletionStabilityMs)
    wakeTimerCompletionTimersRef.current.set(completedCardId, timer)
  }, [
    applyActions,
    buildWakeTimerTargetReleaseActions,
    persistAfterActions,
    runAutoUrgeForSettledCard,
  ])

  const scheduleAllAgentsDoneSound = useCallback(() => {
    if (allAgentsDoneSoundTimerRef.current !== null) {
      window.clearTimeout(allAgentsDoneSoundTimerRef.current)
    }

    allAgentsDoneSoundTimerRef.current = window.setTimeout(() => {
      allAgentsDoneSoundTimerRef.current = null
      const state = appStateRef.current
      if (!state.settings.allAgentsDoneSoundEnabled) {
        return
      }

      const agentCards = state.columns
        .flatMap((column) => Object.values(column.cards))
        .filter((card) => !MODEL_PICKER_HIDDEN_TOOL_MODELS.has(card.model))
      const queuedSendCount = [...queuedSendRequestsRef.current.values()]
        .reduce((total, queue) => total + queue.length, 0)
      if (!isAllAgentWorkComplete({
        activeStreamCount: activeStreamsRef.current.size,
        queuedSendCount,
        cards: agentCards,
      })) {
        return
      }

      const audio = new Audio(getAllAgentsDoneSoundUrl())
      audio.volume = state.settings.allAgentsDoneSoundVolume
      audio.play().catch(() => {})
    }, wakeTimerCompletionStabilityMs + 200)
  }, [])

  // 单工作区版：只看该列自己的卡，别的工作区还在跑也照响。
  const scheduleWorkspaceDoneSound = useCallback((columnId: string) => {
    const pending = workspaceDoneSoundTimersRef.current.get(columnId)
    if (pending !== undefined) {
      window.clearTimeout(pending)
    }

    const timer = window.setTimeout(() => {
      workspaceDoneSoundTimersRef.current.delete(columnId)
      const state = appStateRef.current
      if (!state.settings.workspaceDoneSoundEnabled) {
        return
      }

      const column = state.columns.find((candidate) => candidate.id === columnId)
      if (!column) {
        return
      }

      const columnCards = Object.values(column.cards)
        .filter((card) => !MODEL_PICKER_HIDDEN_TOOL_MODELS.has(card.model))
      const columnCardIds = new Set(Object.keys(column.cards))
      const activeStreamCount = [...activeStreamsRef.current.keys()]
        .filter((cardId) => columnCardIds.has(cardId)).length
      const queuedSendCount = [...queuedSendRequestsRef.current.entries()]
        .filter(([cardId]) => columnCardIds.has(cardId))
        .reduce((total, [, queue]) => total + queue.length, 0)
      if (!isAllAgentWorkComplete({
        activeStreamCount,
        queuedSendCount,
        cards: columnCards,
      })) {
        return
      }

      const audio = new Audio(getAllAgentsDoneSoundUrl())
      audio.volume = state.settings.workspaceDoneSoundVolume
      audio.play().catch(() => {})
    }, wakeTimerCompletionStabilityMs + 200)
    workspaceDoneSoundTimersRef.current.set(columnId, timer)
  }, [])

  const wakeTimerTopologySignature = useMemo(
    () => buildWakeTimerTopologySignature(
      appState.columns.map((column) => ({
        id: column.id,
        cards: Object.values(column.cards).map((card) => ({
          id: card.id,
          status: card.status,
          backgroundWorkPending: card.backgroundWorkPending === true,
          wakeTimerMode: card.wakeTimerMode,
          wakeTimerQueuedSendCount: card.wakeTimerQueuedSends?.length ?? 0,
          wakeTimerPendingTargetIds: card.wakeTimerPendingTargetIds,
          wakeTimerWakeAt: card.wakeTimerWakeAt,
          subagentsRunning: isWakeTimerPeerBackgroundBusy(card),
          wakeTimerExplicitTargets: card.wakeTimerExplicitTargets === true,
        })),
      })),
    ),
    [appState.columns],
  )
  useEffect(() => {
    queueMicrotask(() => flushReadyWakeTimersRef.current?.())
  }, [wakeTimerTopologySignature])

  // agent 声明「未完成」的到点自查（docs/specs/agent-declared-pending）。只挂一个定时器到最早
  // 到期点；签名带 status，卡开始/结束 streaming 都会重算。firedRef 防同一个截止时间重复发。
  const agentPendingSignature = useMemo(() => {
    const parts: string[] = []
    for (const column of appState.columns) {
      for (const card of Object.values(column.cards)) {
        if (isAgentDeclaredPending(card)) {
          parts.push(`${card.id}:${card.status}:${card.agentPendingUntil}`)
        }
      }
    }
    return parts.sort().join(',')
  }, [appState.columns])
  useEffect(() => {
    if (!agentPendingSignature) {
      return
    }
    let timer: number | undefined
    const run = () => {
      timer = undefined
      const state = appStateRef.current
      const entries = state.columns.flatMap((column) =>
        Object.values(column.cards).map((entryCard) => ({ columnId: column.id, card: entryCard })),
      )
      const plan = planAgentPendingDeadlines(entries.map((entry) => entry.card), Date.now())
      for (const dueCardId of plan.due) {
        const entry = entries.find((candidate) => candidate.card.id === dueCardId)
        const until = entry?.card.agentPendingUntil
        if (!entry || !until || agentPendingFiredRef.current.get(dueCardId) === until) {
          continue
        }
        agentPendingFiredRef.current.set(dueCardId, until)
        const language = state.settings.language
        // 次数记在卡片上随存档走：记在内存里重启就清零，上限形同虚设（2026-12-01 token 审计）。
        const checkIn = resolveAgentPendingCheckIn(entry.card.agentPendingCheckIns)
        if (checkIn.kind === 'give-up') {
          const actions: IdeAction[] = [
            {
              type: 'updateCard',
              columnId: entry.columnId,
              cardId: dueCardId,
              patch: { backgroundWorkPending: false, agentPendingCheckIns: undefined },
            },
            {
              type: 'appendMessages',
              columnId: entry.columnId,
              cardId: dueCardId,
              messages: [createMessage('assistant', buildAgentPendingGiveUpNotice(language))],
            },
          ]
          persistAfterActions(actions, applyActions(actions))
          continue
        }
        const countAction: IdeAction = {
          type: 'updateCard',
          columnId: entry.columnId,
          cardId: dueCardId,
          patch: { agentPendingCheckIns: checkIn.nextCount },
        }
        persistAfterAction(countAction.type, applyAction(countAction))
        void sendMessageRef.current?.(
          entry.columnId,
          dueCardId,
          buildAgentPendingCheckInPrompt(entry.card.agentPendingReason ?? '', language),
          [],
          { origin: 'agent-pending-checkin', mode: 'auto' },
        )
      }
      if (plan.nextAt !== undefined) {
        timer = window.setTimeout(run, Math.max(0, plan.nextAt - Date.now()) + 50)
      }
    }
    run()
    return () => {
      if (timer !== undefined) {
        window.clearTimeout(timer)
      }
    }
  }, [agentPendingSignature, applyAction, applyActions, persistAfterAction, persistAfterActions])

  // 不再只给 duration 排定时器：wakeAt 现在是所有批次的硬上界（超管注册的等待
  // 靠它兜底），漏排就等于那条上界不存在。
  //
  // 只收**未来**的时间戳：一个已经过期却仍不满足释放条件的批次（例如 owner 还在
  // streaming）会把这个 memo 永久钉在同一个过去的值上，effect 依赖不变 → 此后
  // 再也不排任何定时器，别人的兜底超时被它一起拖死。
  const nextWakeTimerTimestamp = useMemo(() => {
    const nowMs = Date.now()
    let nextTimestamp: number | null = null
    for (const column of appState.columns) {
      for (const card of Object.values(column.cards)) {
        if ((card.wakeTimerQueuedSends?.length ?? 0) === 0 || !card.wakeTimerWakeAt) {
          continue
        }
        const timestamp = Date.parse(card.wakeTimerWakeAt)
        if (
          Number.isFinite(timestamp) &&
          timestamp > nowMs &&
          (nextTimestamp === null || timestamp < nextTimestamp)
        ) {
          nextTimestamp = timestamp
        }
      }
    }
    return nextTimestamp
  }, [appState.columns])
  useEffect(() => {
    if (nextWakeTimerTimestamp === null) {
      return
    }
    const timer = window.setTimeout(
      () => flushReadyWakeTimersRef.current?.(),
      Math.max(0, nextWakeTimerTimestamp - Date.now()),
    )
    return () => window.clearTimeout(timer)
  }, [nextWakeTimerTimestamp])

  const finalizeStoppedAskUserWithoutServerAck = useCallback(async (
    columnId: string,
    cardId: string,
  ) => {
    finalizeStoppedStreamWithoutServerAck(columnId, cardId, 'ask-user-answer')
  }, [
    finalizeStoppedStreamWithoutServerAck,
  ])

  const providerByName = useMemo(
    () => Object.fromEntries(providers.map((provider) => [provider.provider, provider])),
    [providers],
  )
  const sessionHistoryByWorkspacePath = useMemo(() => {
    const grouped = new Map<string, SessionHistoryEntry[]>()

    for (const entry of appState.sessionHistory ?? []) {
      const key = normalizeWorkspaceHistoryKey(entry.workspacePath)
      if (!key) {
        continue
      }

      const existing = grouped.get(key)
      if (existing) {
        existing.push(entry)
      } else {
        grouped.set(key, [entry])
      }
    }

    return grouped
  }, [appState.sessionHistory])
  const getColumn = useCallback(
    (columnId: string) => appStateRef.current.columns.find((column) => column.id === columnId),
    [],
  )

  const openWorkspacePath = useCallback((columnId: string, workspacePath: string) => {
    const requestId = createId()
    workspaceOpenRequestRef.current.set(columnId, requestId)

    void (async () => {
      const trimmedPath = workspacePath.trim()
      const initialColumn = getColumn(columnId)
      const workspaceKey = normalizeWorkspaceHistoryKey(trimmedPath)
      const canRestore = Boolean(
        trimmedPath &&
        isUntouchedWorkspacePlaceholderColumn(initialColumn) &&
        !appStateRef.current.columns.some(
          (column) =>
            column.id !== columnId &&
            normalizeWorkspaceHistoryKey(column.workspacePath) === workspaceKey,
        ),
      )

      const isCurrentRequest = () => workspaceOpenRequestRef.current.get(columnId) === requestId
      const applyPlainWorkspacePath = () => {
        if (!isCurrentRequest()) {
          return
        }
        workspaceOpenRequestRef.current.delete(columnId)
        applyAction({
          type: 'updateColumn',
          columnId,
          patch: { workspacePath },
        })
      }

      if (!canRestore) {
        applyPlainWorkspacePath()
        return
      }

      try {
        const response = await loadClosedWorkspaceSnapshot({ workspacePath: trimmedPath })
        if (!isCurrentRequest()) {
          return
        }

        const latestColumn = getColumn(columnId)
        const anotherColumnOpenedWorkspace = appStateRef.current.columns.some(
          (column) =>
            column.id !== columnId &&
            normalizeWorkspaceHistoryKey(column.workspacePath) === workspaceKey,
        )
        if (!isUntouchedWorkspacePlaceholderColumn(latestColumn) || anotherColumnOpenedWorkspace) {
          applyPlainWorkspacePath()
          return
        }

        if (response.snapshot) {
          const snapshot = response.snapshot
          const archivedDuplicates = appStateRef.current.sessionHistory.filter(
            (entry) => entry.workspaceCloseId === snapshot.closeId,
          )
          const action: IdeAction = {
            type: 'restoreClosedWorkspace',
            columnId,
            snapshot,
          }
          workspaceOpenRequestRef.current.delete(columnId)
          const nextState = applyAction(action)
          persistAfterAction(action.type, nextState)
          updateLatestKnownAppState(nextState)
          await Promise.all(
            archivedDuplicates.map((entry) =>
              hideInternalSessionHistory({
                entryId: entry.id,
                provider: entry.provider,
                sessionId: entry.sessionId,
              }).catch(() => undefined),
            ),
          )
          return
        }

        if (response.legacyEntryIds.length > 0) {
          const entries = await Promise.all(
            response.legacyEntryIds.map(async (entryId) =>
              (await loadSessionHistoryEntry({ entryId })).entry,
            ),
          )
          if (!isCurrentRequest()) {
            return
          }

          const action: IdeAction = {
            type: 'restoreLegacyClosedWorkspace',
            columnId,
            workspacePath: trimmedPath,
            entries,
          }
          workspaceOpenRequestRef.current.delete(columnId)
          const nextState = applyAction(action)
          persistAfterAction(action.type, nextState)
          updateLatestKnownAppState(nextState)
          await Promise.all(
            entries.map((entry) =>
              hideInternalSessionHistory({
                entryId: entry.id,
                provider: entry.provider,
                sessionId: entry.sessionId,
              }).catch(() => undefined),
            ),
          )
          return
        }

        applyPlainWorkspacePath()
      } catch (error) {
        console.error('[workspace] Failed to restore closed workspace tabs.', error)
        applyPlainWorkspacePath()
      }
    })()
  }, [applyAction, getColumn, persistAfterAction])

  const getColumnCard = useCallback(
    (columnId: string, cardId: string) => getColumn(columnId)?.cards[cardId],
    [getColumn],
  )

  const getFallbackPaneTarget = useCallback((): PaneTarget | null => {
    for (const column of appStateRef.current.columns) {
      const pane = getFirstPane(column.layout)
      if (pane) {
        return { columnId: column.id, paneId: pane.id }
      }
    }

    return null
  }, [])

  const rememberPaneTarget = useCallback((columnId: string, paneId: string) => {
    activePaneTargetRef.current = { columnId, paneId }
  }, [])

  const getSubagentChildTabs = useCallback(
    (parentCardId: string) => findChildCards(appStateRef.current.columns, parentCardId),
    [],
  )

  const navigateToCard = useCallback(
    (cardId: string) => {
      const actions = getSubagentNavigationActions(appStateRef.current.columns, cardId)
      const target = actions.find((action) => action.type === 'setActiveTab')
      if (!target || target.type !== 'setActiveTab') return
      rememberPaneTarget(target.columnId, target.paneId)
      for (const action of actions) applyAction(action)
    },
    [applyAction, rememberPaneTarget],
  )

  const resolvePaneTarget = useCallback((): PaneTarget | null => {
    const current = activePaneTargetRef.current
    if (current) {
      const column = getColumn(current.columnId)
      if (column && findPaneInLayout(column.layout, current.paneId)) {
        return current
      }
    }

    const fallback = getFallbackPaneTarget()
    activePaneTargetRef.current = fallback
    return fallback
  }, [getColumn, getFallbackPaneTarget])

  const resolveColumnPaneTarget = useCallback((columnId: string): string | undefined => {
    const current = activePaneTargetRef.current
    if (!current || current.columnId !== columnId) {
      return undefined
    }

    const column = getColumn(columnId)
    return column && findPaneInLayout(column.layout, current.paneId)
      ? current.paneId
      : undefined
  }, [getColumn])

  const openTextEditorTab = useCallback(
    (columnId: string, paneId: string, relativePath: string, title: string, line?: number) => {
      rememberPaneTarget(columnId, paneId)
      const workspacePath = getColumn(columnId)?.workspacePath ?? ''
      setPendingEditorReveal(workspacePath, relativePath, line)
      applyAction({
        type: 'addTab',
        columnId,
        paneId,
        title,
        model: isImageFilePath(relativePath) ? IMAGEEDITOR_TOOL_MODEL : TEXTEDITOR_TOOL_MODEL,
        stickyNote: relativePath,
      })
    },
    [applyAction, getColumn, rememberPaneTarget],
  )

  // Git 同步遇到冲突时交给一个看得见的会话接手（SPEC git-sync-conflict-session）。
  // 与超管 create_session 的 running 路径同法：预生成 cardId 原子建卡，再复用 sendMessage。
  // 不带 spawnedByAgent，新 tab 直接成为活动 tab —— "显式打开"正是这次需求本身。
  const openAgentSessionTab = useCallback(
    (columnId: string, paneId: string, request: GitAgentSessionRequest): GitAgentSessionHandle | false => {
      const column = getColumn(columnId)
      if (!column) {
        return false
      }

      // pull 可能跑了好几秒，期间 Git 卡被拖走会让原 pane 消失，退回列内可用的 pane。
      const targetPaneId = findPaneInLayout(column.layout, paneId)
        ? paneId
        : (resolveColumnPaneTarget(columnId) ?? getFirstPane(column.layout).id)
      const cardId = crypto.randomUUID()
      const addTab: IdeAction = {
        type: 'addTab',
        columnId,
        paneId: targetPaneId,
        cardId,
        title: request.title,
        provider: request.provider,
        ...(request.model ? { model: request.model } : {}),
        ...(request.reasoningEffort ? { reasoningEffort: request.reasoningEffort } : {}),
      }
      rememberPaneTarget(columnId, targetPaneId)
      persistAfterAction(addTab.type, applyAction(addTab))
      void sendMessageRef.current?.(columnId, cardId, request.prompt, [])
      // 关 tab / 删卡会把卡从 column.cards 移走；跨列拖动仍算在，所以查所有列。
      return {
        isOpen: () => appStateRef.current.columns.some((entry) => Boolean(entry.cards[cardId])),
      }
    },
    [applyAction, getColumn, persistAfterAction, rememberPaneTarget, resolveColumnPaneTarget],
  )

  // 症状：正文里的 `PlayerRunSystem.OverflowLoot.cs:195` 点开只显示「工作区里没有这个文件」。
  // 根因：模型在散文里写的是裸文件名，而路径解析是纯字符串的，会当成工作区根下的文件
  //   （2026-08-05 实测）。真实文件在深层目录里，于是必然 ENOENT。
  // 被否决的替代方案：在 markdown 渲染阶段预校验每个候选——那会把跨进程 IO 拖进渲染路径。
  //   这里只在点击时探测一次目录，找不到才走一次全仓搜索。
  const openTextEditorTabWithLookup = useCallback(
    (columnId: string, paneId: string, relativePath: string, line?: number) => {
      const workspacePath = getColumn(columnId)?.workspacePath ?? ''
      const openTab = (targetPath: string) => {
        openTextEditorTab(columnId, paneId, targetPath, targetPath.split('/').pop() ?? targetPath, line)
      }

      if (!workspacePath.trim()) {
        openTab(relativePath)
        return
      }

      void resolveExistingWorkspaceFilePath(relativePath, {
        listDirectory: (relativeDir) => fetchFileList(workspacePath, relativeDir),
        searchFiles: (query) => searchFiles(workspacePath, query),
      })
        .then(openTab)
        .catch(() => openTab(relativePath))
    },
    [getColumn, openTextEditorTab],
  )

  const openModelPromptRulesDialog = useCallback((key: 'modelPromptRules' | 'reflectionRules') => {
    setModelPromptRulesDraft(
      (appStateRef.current.settings[key] ?? []).map(rule => key === 'reflectionRules'
        ? { ...rule, name: quickMessageName(rule, appStateRef.current.settings.language) }
        : { ...rule }),
    )
    setRulesEditor(key)
  }, [])

  const closeModelPromptRulesDialog = useCallback(() => {
    setRulesEditor(null)
    setModelPromptRulesDraft([])
  }, [])

  const saveModelPromptRulesDialog = useCallback(() => {
    applyAction({
      type: 'updateSettings',
      patch: {
        ...(rulesEditor === 'reflectionRules'
          ? { reflectionRules: modelPromptRulesDraft, ...(modelPromptRulesDraft.length ? {} : { reflectionEnabled: false }) }
          : { modelPromptRules: modelPromptRulesDraft }),
      },
    })
    closeModelPromptRulesDialog()
  }, [applyAction, closeModelPromptRulesDialog, modelPromptRulesDraft, rulesEditor])

  const renderModelPromptRulesDialog = () => {
    if (!rulesEditor) {
      return null
    }

    const reflection = rulesEditor === 'reflectionRules'
    const copy = reflectionCopy[appState.settings.language]
    const dialogTitle = reflection ? copy.title : appState.settings.language === 'zh-CN' ? '基于模型的提示词' : 'Model prompt rules'
    const dialogDescription = reflection
      ? copy.description
      : appState.settings.language === 'zh-CN'
      ? '按模型关键字匹配，例如 claude 会命中 claude-sonnet-4-6。多条命中时会按顺序依次追加。'
      : 'Match by model keyword substring. For example, claude matches claude-sonnet-4-6. When multiple rules match, prompts are appended in order.'
    const keywordLabel = appState.settings.language === 'zh-CN' ? '模型关键字' : 'Model keyword'
    const keywordPlaceholder = appState.settings.language === 'zh-CN'
      ? '例如：claude / sonnet / gpt-5.6'
      : 'For example: claude / sonnet / gpt-5.6'
    const promptLabel = reflection ? copy.prompt : appState.settings.language === 'zh-CN' ? '追加提示词' : 'Prompt to append'
    const promptPlaceholder = reflection ? copy.placeholder : appState.settings.language === 'zh-CN'
      ? '命中这个模型时追加的系统提示词'
      : 'System prompt text to append when this rule matches'
    const names = modelPromptRulesDraft.map(rule => rule.name?.trim().toLowerCase())
    const duplicate = reflection && new Set(names.filter(Boolean)).size < names.filter(Boolean).length
    const addLabel = reflection ? copy.add : appState.settings.language === 'zh-CN' ? '新增规则' : 'Add rule'
    const saveLabel = reflection ? copy.save : appState.settings.language === 'zh-CN' ? '保存规则' : 'Save rules'
    const cancelLabel = appState.settings.language === 'zh-CN' ? '取消' : 'Cancel'
    const deleteLabel = appState.settings.language === 'zh-CN' ? '删除' : 'Delete'

    return (
      <div className="structured-preview-layer">
        <div className="structured-preview-backdrop" onClick={closeModelPromptRulesDialog} />
        <section
          className="structured-preview-dialog model-prompt-rules-dialog"
          role="dialog"
          aria-modal="true"
          aria-labelledby="model-prompt-rules-dialog-title"
        >
          <div className="structured-preview-card model-prompt-rules-card">
            <div className="structured-preview-header">
              <div className="structured-preview-copy">
                <h3 id="model-prompt-rules-dialog-title">{dialogTitle}</h3>
                <p className="settings-note">{dialogDescription}</p>
              </div>

              <button
                type="button"
                className="btn btn-ghost structured-preview-close"
                onClick={closeModelPromptRulesDialog}
                aria-label={cancelLabel}
              >
                <CloseIcon />
              </button>
            </div>

            <div className="structured-preview-body">
              <div className="model-prompt-rules-list">
                {modelPromptRulesDraft.map((rule, index) => (
                  <div key={rule.id} className="model-prompt-rule-card">
                    <div className={reflection ? 'quick-message-fields' : undefined}>
                      {reflection && (
                        <label className="settings-field">
                          <span className="settings-field-label">{copy.name}</span>
                          <input className="control settings-input" maxLength={32} value={rule.name ?? ''}
                            onChange={event => setModelPromptRulesDraft(current => current.map(entry =>
                              entry.id === rule.id ? { ...entry, name: event.target.value } : entry))} />
                        </label>
                      )}
                      <label className="settings-field">
                        <span className="settings-field-label">
                          <span className="settings-field-label-text">{keywordLabel}</span>
                        </span>
                        <input
                          className="control settings-input"
                          value={rule.modelMatch}
                          placeholder={keywordPlaceholder}
                          onChange={(event) =>
                            setModelPromptRulesDraft((current) =>
                              current.map((entry, entryIndex) =>
                                entryIndex === index
                                  ? { ...entry, modelMatch: event.target.value }
                                  : entry,
                              ),
                            )
                          }
                        />
                      </label>
                    </div>

                    <label className="settings-field">
                      <span className="settings-field-label">
                        <span className="settings-field-label-text">{promptLabel}</span>
                      </span>
                      <textarea
                        className="control settings-input settings-textarea"
                        rows={reflection ? 6 : 4}
                        value={rule.prompt}
                        placeholder={promptPlaceholder}
                        onChange={(event) =>
                          setModelPromptRulesDraft((current) =>
                            current.map((entry, entryIndex) =>
                              entryIndex === index
                                ? { ...entry, prompt: event.target.value }
                                : entry,
                            ),
                          )
                        }
                      />
                    </label>

                    <div className="settings-actions model-prompt-rule-actions">
                      <AppButton
                        type="button"
                        onClick={() =>
                          setModelPromptRulesDraft((current) =>
                            current.filter((entry) => entry.id !== rule.id),
                          )
                        }
                      >
                        {deleteLabel}
                      </AppButton>
                    </div>
                  </div>
                ))}
              </div>

              <div className="settings-actions">
                <AppButton
                  type="button"
                  onClick={() =>
                    setModelPromptRulesDraft((current) => [
                      ...current,
                      {
                        id: crypto.randomUUID(),
                        modelMatch: reflection ? current.at(-1)?.modelMatch || 'gpt' : '',
                        prompt: '',
                      },
                    ])
                  }
                >
                  {addLabel}
                </AppButton>
              </div>

              {duplicate && <p role="alert" className="settings-note">{copy.duplicate}</p>}
              <div className="settings-actions model-prompt-rules-dialog-actions">
                <AppButton type="button" onClick={closeModelPromptRulesDialog}>
                  {cancelLabel}
                </AppButton>
                <AppButton tone="primary" type="button" onClick={saveModelPromptRulesDialog}
                  disabled={duplicate || (reflection && modelPromptRulesDraft.some(rule => !rule.name?.trim() || !rule.modelMatch.trim() || !rule.prompt.trim()))}>
                  {saveLabel}
                </AppButton>
              </div>
            </div>
          </div>
        </section>
      </div>
    )
  }

  // ---------------------------------------------------------------------------
  // 自动化看板编排层
  //
  // 这一层刻意很薄：结构变更走 reducer 的原子动作，副作用只经既有 handler
  // （sendMessage / requestStopForCard）。所有"要不要中断、要不要发送、发什么"
  // 的判断集中在 resolveAutomationBoardTransition 一个纯函数里，绝不散落到
  // 各个拖放落点（AGENTS.md pitfall 246）。
  // ---------------------------------------------------------------------------
  // 触发节流按 `${boardCardId}:${templateId}` 记：同一个模板在不同看板上是
  // 两条独立的自动化，一个刚跑过不该把另一个也挡住。不入盘 —— 重启后允许再
  // 触发一次是可接受且更安全的行为。
  const automationBoardLastFiredAtRef = useRef(new Map<string, number>())
  const automationBoardTriggerChainsRef = useRef(createAutomationBoardTriggerChainTracker())

  const applyAutomationBoardTransition = useCallback(
    (
      columnId: string,
      boardCardId: string,
      cardId: string,
      from: AutomationBoardLocation,
      to: AutomationBoardLocation,
      commitStructure: () => AppState | undefined,
    ) => {
      const card = getColumnCard(columnId, cardId)
      const effects = resolveAutomationBoardTransition({
        from,
        to,
        isStreaming: card?.status === 'streaming',
        hasHistory: hasAutomationBoardHistory(card),
      })
      const requirement =
        getColumnCard(columnId, boardCardId)?.automationBoard?.items.find(
          (item) => item.cardId === cardId,
        )?.requirement ?? card?.draft ?? ''

      const nextState = commitStructure()
      if (!nextState) {
        return
      }

      if (effects.stamp !== 'none') {
        const stamp: IdeAction = {
          type: 'stampAutomationBoardItem',
          columnId,
          boardCardId,
          cardId,
          patch:
            effects.stamp === 'started'
              ? { startedAt: new Date().toISOString() }
              : { completedAt: new Date().toISOString() },
        }
        persistAfterAction(stamp.type, applyAction(stamp))
      }

      if (effects.interrupt) {
        void requestStopForCard(cardId, 'manual')
      }

      if (effects.send === 'requirement') {
        // 「加入待命」时粘的图片一直存在草稿附件里，这一刻才随需求发出去。
        // 发完就清：不清的话这张卡每次被拖回待命再拖出来都会重复投递同一批图。
        const attachments = card?.draftAttachments ?? []

        if (attachments.length > 0) {
          const clear: IdeAction = {
            type: 'updateCard',
            columnId,
            cardId,
            patch: { draftAttachments: [] },
          }
          persistAfterAction(clear.type, applyAction(clear))
        }

        void sendMessageRef.current?.(columnId, cardId, requirement, attachments)
      } else if (effects.send === 'continue') {
        // 空续传：语义是"接着干"，而不是把原需求再投一遍。
        void sendMessageRef.current?.(columnId, cardId, '', [], { sendSource: 'automation-board-continue' })
      }
    },
    [applyAction, getColumnCard, persistAfterAction, requestStopForCard],
  )

  /**
   * 由模板实例化出一张看板项卡，返回新卡的 id。
   *
   * 手动拖模板与触发器到点走的是**同一个**函数 —— 这就是 v2 一致化的落点：
   * 触发不引入任何新的执行语义，它只是替用户拖了一次。
   *
   * `adminAccess` 与 `templateId` 是这里唯二会写进产物的"监工性"字段：前者
   * 决定这张卡的回合能不能拿到工作区 MCP，后者是触发器防自触发的依据。
   */
  const instantiateAutomationBoardTemplate = useCallback(
    (
      columnId: string,
      boardCardId: string,
      templateId: string,
      lane: AutomationBoardLane,
      index?: number,
    ): string => {
      const column = getColumn(columnId)
      const template = column
        ? resolveAutomationBoardWorkspace(appStateRef.current, column.workspacePath).templates.find(
            (entry) => entry.id === templateId,
          )
        : undefined
      if (!column || !template) {
        return ''
      }

      const cardId = crypto.randomUUID()
      const action: IdeAction = {
        type: 'createAutomationBoardItem',
        columnId,
        boardCardId,
        lane,
        requirement: template.requirement,
        index,
        cardId,
        templateId: template.id,
        adminAccess: template.adminAccess,
        provider: template.provider,
        model: template.model,
        reasoningEffort: template.reasoningEffort,
        thinkingEnabled: template.thinkingEnabled,
        planMode: template.planMode,
        wakeTimerActive: template.wakeTimerActive,
        wakeTimerMode: template.wakeTimerMode,
        wakeTimerDurationMinutes: template.wakeTimerDurationMinutes,
        repeatLoopActive: template.repeatLoopActive,
        repeatLoopRemaining: template.repeatLoopRemaining,
      }
      persistAfterAction(action.type, applyAction(action))

      if (lane === 'running') {
        void sendMessageRef.current?.(columnId, cardId, template.requirement, [])
        const stamp: IdeAction = {
          type: 'stampAutomationBoardItem',
          columnId,
          boardCardId,
          cardId,
          patch: { startedAt: new Date().toISOString() },
        }
        persistAfterAction(stamp.type, applyAction(stamp))
      }

      return cardId
    },
    [applyAction, getColumn, persistAfterAction],
  )

  // 看板深度留空 = 跟随设置里该模型记住的档位；下拉要显示真正会跑的那一档。
  const appSettings = appState.settings
  const resolveBoardDefaultReasoningEffort = useCallback(
    (provider: Provider, model: string) => getPreferredReasoningEffort(appSettings, provider, model),
    [appSettings],
  )

  const automationBoardActions = useMemo<AutomationBoardActions>(
    () => ({
      createItem: (columnId, boardCardId, lane, requirement, index, options) => {
        const cardId = crypto.randomUUID()
        const column = getColumn(columnId)
        const action: IdeAction = {
          type: 'createAutomationBoardItem',
          columnId,
          boardCardId,
          lane,
          requirement,
          index,
          cardId,
          provider: options?.provider ?? column?.provider,
          model: options?.model ?? column?.model,
          // reducer 一直就收这几个字段（模板实例化那条路在用），v2.3 之前只是没人
          // 从 composer 递过来 —— 这就是"模板存了思考深度却配不了"的另一半。
          reasoningEffort: options?.reasoningEffort,
          thinkingEnabled: options?.thinkingEnabled,
          planMode: options?.planMode,
          adminAccess: options?.adminAccess,
          spawnedByAgent: options?.spawnedByAgent,
          parentCardId: options?.parentCardId,
        }
        const nextState = applyAction(action)
        persistAfterAction(action.type, nextState)

        const attachments = options?.attachments ?? []

        // 待命项还没开跑，图片先挂在卡片的草稿附件上 —— 等它被拖进执行中道时
        // 再跟需求一起发出去。落在执行中道的直接随首轮发送，就不必再存一份
        // （存了不清会在下一次发送时重复投递同一张图）。
        if (attachments.length > 0 && lane !== 'running') {
          const patch: IdeAction = {
            type: 'updateCard',
            columnId,
            cardId,
            patch: { draftAttachments: attachments },
          }
          persistAfterAction(patch.type, applyAction(patch))
        }

        // 新建即落在执行中道时立刻开跑；落在待命道只是排着。
        if (lane === 'running') {
          void sendMessageRef.current?.(columnId, cardId, requirement, attachments)
          const stamp: IdeAction = {
            type: 'stampAutomationBoardItem',
            columnId,
            boardCardId,
            cardId,
            patch: { startedAt: new Date().toISOString() },
          }
          persistAfterAction(stamp.type, applyAction(stamp))
        }
      },
      moveItem: (columnId, boardCardId, cardId, lane, index) => {
        const fromLane = getColumnCard(columnId, boardCardId)?.automationBoard?.items.find(
          (item) => item.cardId === cardId,
        )?.lane
        if (!fromLane) {
          return
        }

        applyAutomationBoardTransition(
          columnId,
          boardCardId,
          cardId,
          { kind: 'lane', lane: fromLane },
          { kind: 'lane', lane },
          () => {
            const action: IdeAction = {
              type: 'setAutomationBoardItemLane',
              columnId,
              boardCardId,
              cardId,
              lane,
              index,
            }
            const nextState = applyAction(action)
            persistAfterAction(action.type, nextState)
            return nextState
          },
        )
      },
      popOutItem: (columnId, boardCardId, cardId, paneId, index) => {
        const board = getAutomationBoard(getColumnCard(columnId, boardCardId))
        const fromLane = board?.items.find((item) => item.cardId === cardId)?.lane
        if (!fromLane) {
          return
        }

        // 出到 tab 是零副作用的（transition 表钉死），所以正在飞的流原样继续。
        applyAutomationBoardTransition(
          columnId,
          boardCardId,
          cardId,
          { kind: 'lane', lane: fromLane },
          { kind: 'tab' },
          () => {
            const action: IdeAction = {
              type: 'moveAutomationBoardItemToPane',
              columnId,
              boardCardId,
              cardId,
              paneId,
              index,
            }
            const nextState = applyAction(action)
            persistAfterAction(action.type, nextState)
            return nextState
          },
        )
      },
      absorbTab: (columnId, boardCardId, source, lane, index) => {
        applyAutomationBoardTransition(
          columnId,
          boardCardId,
          source.tabId,
          { kind: 'tab' },
          { kind: 'lane', lane },
          () => {
            const action: IdeAction = {
              type: 'moveTabToAutomationBoard',
              columnId,
              paneId: source.paneId,
              tabId: source.tabId,
              boardCardId,
              lane,
              index,
            }
            const nextState = applyAction(action)
            persistAfterAction(action.type, nextState)
            return nextState
          },
        )
      },
      instantiateTemplate: (columnId, boardCardId, templateId, lane, index) => {
        instantiateAutomationBoardTemplate(columnId, boardCardId, templateId, lane, index)
      },
      deleteItem: (columnId, boardCardId, cardId) => {
        // 删除前先停流，否则后端会留下一个没有卡片可投递的孤儿流。
        void requestStopForCard(cardId, 'manual')
        const action: IdeAction = {
          type: 'removeAutomationBoardItem',
          columnId,
          boardCardId,
          cardId,
          deleteCard: true,
        }
        persistAfterAction(action.type, applyAction(action))
      },
      clearLane: (columnId, boardCardId, lane) => {
        const board = getColumn(columnId)?.cards[boardCardId]?.automationBoard
        if (!board) {
          return
        }

        // 与单项删除同一条规矩：先停流，否则后端会留下没有卡片可投递的孤儿流。
        // 已完成道的项理论上都已中断，但拖进来那一刻的中断是异步的，这里不赌。
        for (const item of board.items) {
          if (item.lane === lane) {
            void requestStopForCard(item.cardId, 'manual')
          }
        }

        const action: IdeAction = {
          type: 'clearAutomationBoardLane',
          columnId,
          boardCardId,
          lane,
        }
        persistAfterAction(action.type, applyAction(action))
      },
      runAllStandby: (columnId, boardCardId, cardIds) => {
        // 症状：批量开跑若另造发送路径，会与单项拖入的续传/附件规则漂移。
        // 根因：这些副作用统一封装在 moveItem 的 transition 判定里。
        // 方案：固定点击瞬间的 id 批次，逐项回到唯一入口；见 automation-board v2.8。
        runAutomationBoardStandbyBatch(cardIds, (cardId) =>
          automationBoardActions.moveItem(columnId, boardCardId, cardId, 'running'),
        )
      },
      saveTemplate: (columnId, boardCardId, cardId) => {
        const column = getColumn(columnId)
        const card = column?.cards[cardId]
        const requirement =
          column?.cards[boardCardId]?.automationBoard?.items.find(
            (item) => item.cardId === cardId,
          )?.requirement ?? ''
        if (!column || !card || !column.workspacePath.trim()) {
          return
        }

        const action: IdeAction = {
          type: 'saveAutomationBoardTemplate',
          workspacePath: column.workspacePath,
          template: createAutomationBoardTemplateFromCard({
            card,
            requirement: requirement || card.draft,
            id: crypto.randomUUID(),
          }),
        }
        persistAfterAction(action.type, applyAction(action))
      },
      renameTemplate: (workspacePath, templateId, name) => {
        const action: IdeAction = {
          type: 'renameAutomationBoardTemplate',
          workspacePath,
          templateId,
          name,
        }
        persistAfterAction(action.type, applyAction(action))
      },
      deleteTemplate: (workspacePath, templateId) => {
        const action: IdeAction = {
          type: 'removeAutomationBoardTemplate',
          workspacePath,
          templateId,
        }
        persistAfterAction(action.type, applyAction(action))
      },
      stopItem: (cardId) => {
        void requestStopForCard(cardId, 'manual')
      },
      sendToItem: (columnId, cardId, message) => {
        void sendMessageRef.current?.(columnId, cardId, message, [], { sendSource: 'automation-board-item' })
      },
      patchItemCard: (columnId, cardId, patch) => {
        patchCardWithWakeTimerRearm(columnId, cardId, patch)
      },
      updateTemplate: (workspacePath, templateId, patch) => {
        const action: IdeAction = {
          type: 'updateAutomationBoardTemplate',
          workspacePath,
          templateId,
          patch,
        }
        persistAfterAction(action.type, applyAction(action))
      },
      runTemplateNow: (columnId, boardCardId, templateId) => {
        fireAutomationBoardTemplateTriggerRef.current?.(columnId, boardCardId, templateId)
      },
      setLaneWidths: (columnId, boardCardId, widths) => {
        const action: IdeAction = {
          type: 'setAutomationBoardLaneWidths',
          columnId,
          boardCardId,
          widths,
        }
        persistAfterAction(action.type, applyAction(action))
      },
      setComposeDefaults: (columnId, boardCardId, patch) => {
        const action: IdeAction = {
          type: 'setAutomationBoardComposeDefaults',
          columnId,
          boardCardId,
          patch,
        }
        persistAfterAction(action.type, applyAction(action))
      },
      setComposerDraft: (columnId, boardCardId, draft, source) => {
        const action: IdeAction = {
          type: 'setAutomationBoardDraft',
          columnId,
          boardCardId,
          draft,
        }
        const next = applyAction(action)
        if (source !== 'snapshot') persistAfterAction(action.type, next)
      },
    }),
    [
      applyAction,
      applyAutomationBoardTransition,
      getColumn,
      getColumnCard,
      instantiateAutomationBoardTemplate,
      patchCardWithWakeTimerRearm,
      persistAfterAction,
      requestStopForCard,
    ],
  )

  /**
   * 触发一次模板。这是 v2 里"监工"仅存的运行入口，而它不包含任何监工专属逻辑
   * —— 触发 = 替用户把这个模板拖进目标泳道，走的是手动拖拽同一个函数。
   *
   * 复用实例而不是每次新建：否则 running 道很快堆满一排监工，且每一张都从零
   * 开始看板、跨轮上下文全丢（判定见 resolveAutomationBoardTemplateInstanceCardId）。
   * 复用路径不能只发消息就完事 —— 实例上一轮可能已经被移进 done，必须先经
   * applyAutomationBoardTransition 挪回目标道，中断/发送语义才与拖拽一致。
   */
  const fireAutomationBoardTemplateTrigger = useCallback(
    (
      columnId: string,
      boardCardId: string,
      templateId: string,
      // 拉起这次触发的那条链；手动「立即运行」不传，即新链起点。
      parentTriggerChain: readonly string[] = [],
    ) => {
      const column = getColumn(columnId)
      const board = getAutomationBoard(column?.cards[boardCardId])
      if (!column || !board || !column.workspacePath.trim()) {
        return
      }

      const template = resolveAutomationBoardWorkspace(
        appStateRef.current,
        column.workspacePath,
      ).templates.find((entry) => entry.id === templateId)
      if (!template) {
        return
      }

      const lane = template.trigger.lane
      automationBoardLastFiredAtRef.current.set(`${boardCardId}:${templateId}`, Date.now())

      const reuseCardId = resolveAutomationBoardTemplateInstanceCardId({
        board,
        templateId,
        instanceCardId: template.instanceCardId,
      })

      if (!reuseCardId) {
        const cardId = instantiateAutomationBoardTemplate(columnId, boardCardId, templateId, lane)
        if (cardId && lane === 'running') {
          automationBoardTriggerChainsRef.current.recordFired(cardId, parentTriggerChain, templateId)
        }
        if (cardId) {
          const remember: IdeAction = {
            type: 'setAutomationBoardTemplateInstance',
            workspacePath: column.workspacePath,
            templateId,
            cardId,
          }
          persistAfterAction(remember.type, applyAction(remember))
        }
        return
      }

      // 复用路径刻意**不走** applyAutomationBoardTransition 的发送分支。
      //
      // 症状（要防的）：第二次触发时监工收到的是一次空续传（语义"接着干"），
      //   而它上一轮已经答完"本轮检查结束"，于是原地不动或随便续几句。
      // 根因：transition 表对"移进 running 且有历史"判 continue —— 那对用户
      //   手动拖回一个被暂停的需求是对的，但触发的语义是"用这段需求文本再跑
      //   一轮"，两者不同。
      // 被否决：先 moveItem 再补发 requirement —— 同一轮里两次投递。
      // 复用的是上一轮那张卡，而模板的执行参数可能已经被用户改过了。不在这里
      // 追平，改模板就等于白改（见 automation-board-template-sync.ts 顶部）。
      const reuseCard = column.cards[reuseCardId]
      const sync = reuseCard
        ? resolveAutomationBoardTemplateInstanceSync(template, reuseCard, appStateRef.current.settings)
        : null
      if (sync?.model) {
        changeCardModelSelectionRef.current?.(
          columnId,
          reuseCardId,
          sync.model.provider,
          sync.model.model,
          // 后台触发：不许把模板的模型记成用户的全局默认（pitfall 40 的反向）。
          false,
        )
      }
      if (sync?.patch) {
        const patch: IdeAction = {
          type: 'updateCard',
          columnId,
          cardId: reuseCardId,
          patch: sync.patch,
        }
        persistAfterAction(patch.type, applyAction(patch))
      }

      const fromLane = board.items.find((item) => item.cardId === reuseCardId)?.lane
      if (fromLane && fromLane !== lane) {
        const relane: IdeAction = {
          type: 'setAutomationBoardItemLane',
          columnId,
          boardCardId,
          cardId: reuseCardId,
          lane,
        }
        persistAfterAction(relane.type, applyAction(relane))
      }

      if (lane === 'running') {
        const stamp: IdeAction = {
          type: 'stampAutomationBoardItem',
          columnId,
          boardCardId,
          cardId: reuseCardId,
          patch: { startedAt: new Date().toISOString() },
        }
        persistAfterAction(stamp.type, applyAction(stamp))
        automationBoardTriggerChainsRef.current.recordFired(reuseCardId, parentTriggerChain, templateId)
        void sendMessageRef.current?.(columnId, reuseCardId, template.requirement, [])
      }

      if (template.instanceCardId !== reuseCardId) {
        const remember: IdeAction = {
          type: 'setAutomationBoardTemplateInstance',
          workspacePath: column.workspacePath,
          templateId,
          cardId: reuseCardId,
        }
        persistAfterAction(remember.type, applyAction(remember))
      }
    },
    [applyAction, getColumn, instantiateAutomationBoardTemplate, persistAfterAction],
  )
  fireAutomationBoardTemplateTriggerRef.current = fireAutomationBoardTemplateTrigger

  const evaluateAutomationBoardTemplateTriggers = useCallback(
    (settledCardId: string) => {
      const state = appStateRef.current
      // 先取走（取即删）：同一张卡的链只给它这一次稳定完成用，见 createAutomationBoardTriggerChainTracker。
      const triggerChainTemplateIds = automationBoardTriggerChainsRef.current.takeForSettledCard(settledCardId)

      for (const column of state.columns) {
        if (!column.workspacePath.trim()) {
          continue
        }

        const { templates } = resolveAutomationBoardWorkspace(state, column.workspacePath)
        if (!templates.length) {
          continue
        }

        for (const boardCard of Object.values(column.cards)) {
          const board = getAutomationBoard(boardCard)
          if (!board) {
            continue
          }

          const cardActivity: Record<string, AutomationBoardCardActivity> = {}
          for (const item of board.items) {
            const card = column.cards[item.cardId]
            if (card) {
              cardActivity[card.id] = {
                status: card.status,
                backgroundWorkPending: card.backgroundWorkPending === true,
              }
            }
          }

          const lastFiredAtMs: Record<string, number> = {}
          for (const template of templates) {
            const fired = automationBoardLastFiredAtRef.current.get(
              `${boardCard.id}:${template.id}`,
            )
            if (typeof fired === 'number') {
              lastFiredAtMs[template.id] = fired
            }
          }

          const decisions = resolveAutomationBoardTemplateTriggerDecisions({
            templates,
            board,
            settledCardId,
            cardActivity,
            lastFiredAtMs,
            nowMs: Date.now(),
            triggerChainTemplateIds,
          })

          for (const decision of decisions) {
            if (decision.fire) {
              fireAutomationBoardTemplateTrigger(
                column.id,
                boardCard.id,
                decision.templateId,
                triggerChainTemplateIds,
              )
            }
          }
        }
      }
    },
    [fireAutomationBoardTemplateTrigger],
  )
  evaluateAutomationBoardTemplateTriggersRef.current = evaluateAutomationBoardTemplateTriggers

  const changeCardModelSelection = useCallback(
    (
      columnId: string,
      cardId: string,
      provider: Provider,
      model: string,
      // 只有用户亲手在选单里点过，才配改新 tab 的继承链（lastModel 与列种子）；
      // 「设置→模型」的全局默认只由设置面板改（pitfall #356）。
      // 看板模板的触发器走的是同一个出口但没人在场，见 state.ts 的 action 定义。
      rememberGlobalPreference = true,
    ) => {
      const card = getColumnCard(columnId, cardId)

      if (!card) {
        return
      }

      const action: IdeAction = {
        type: 'selectCardModel',
        columnId,
        cardId,
        provider,
        model,
        rememberGlobalPreference,
      }
      const nextState = applyAction(action)

      if (shouldPersistActionImmediately(action.type, nextState)) {
        persistAfterAction(action.type, nextState)
      }
    },
    [applyAction, getColumnCard, persistAfterAction],
  )
  changeCardModelSelectionRef.current = changeCardModelSelection

  const changeCardReasoningEffort = useCallback(
    (columnId: string, cardId: string, reasoningEffort: string) => {
      const card = getColumnCard(columnId, cardId)

      if (!card) {
        return
      }

      const normalizedReasoningEffort = normalizeReasoningEffort(card.provider, reasoningEffort)
      if (card.provider === 'codex' && card.model === 'gpt-6.3-astra' && card.status === 'streaming' && card.streamId) {
        void injectChatMessage(card.streamId, { prompt: '', attachments: [], liveEffort: normalizedReasoningEffort })
      }

      const actions: IdeAction[] = [
        {
          type: 'updateCard',
          columnId,
          cardId,
          patch: {
            reasoningEffort: normalizedReasoningEffort,
          },
        },
        {
          type: 'rememberModelReasoningEffort',
          provider: card.provider,
          model: card.model,
          reasoningEffort: normalizedReasoningEffort,
        },
      ]
      persistAfterActions(actions, applyActions(actions))
    },
    [applyActions, getColumnCard, persistAfterActions],
  )

  const toggleCardPlanMode = useCallback(
    (columnId: string, cardId: string) => {
      const card = getColumnCard(columnId, cardId)

      if (!card) {
        return
      }

      const action: IdeAction = {
        type: 'updateCard',
        columnId,
        cardId,
        patch: { planMode: !card.planMode },
      }
      persistAfterAction(action.type, applyAction(action))
    },
    [applyAction, getColumnCard, persistAfterAction],
  )

  const toggleCardThinking = useCallback(
    (columnId: string, cardId: string) => {
      const card = getColumnCard(columnId, cardId)

      if (!card) {
        return
      }

      const action: IdeAction = {
        type: 'updateCard',
        columnId,
        cardId,
        patch: { thinkingEnabled: card.thinkingEnabled === false ? true : false },
      }
      persistAfterAction(action.type, applyAction(action))
    },
    [applyAction, getColumnCard, persistAfterAction],
  )

  const toggleCardCollapsed = useCallback(
    (columnId: string, cardId: string) => {
      const card = getColumnCard(columnId, cardId)

      if (!card) {
        return
      }

      const action: IdeAction = {
        type: 'updateCard',
        columnId,
        cardId,
        patch: { collapsed: !card.collapsed },
      }
      persistAfterAction(action.type, applyAction(action))
    },
    [applyAction, getColumnCard, persistAfterAction],
  )

  const appendCardLogs = useCallback(
    (columnId: string, cardId: string, provider: Provider, message: string) => {
      const messages = createLogMessages(provider, message)
      if (messages.length === 0) {
        return
      }

      // Urgent on purpose — see flushStreamRenderBuffers: reducer updates must stay in
      // one React lane or interleaved commits can render rebased intermediate
      // states (2026-07-11 panel delete/remount oscillation).
      const action: IdeAction = {
        type: 'appendMessages',
        columnId,
        cardId,
        messages,
      }
      persistAfterAction(action.type, applyAction(action))
    },
    [applyAction, persistAfterAction],
  )

  const ensureAssistantMessage = useCallback(
    (
      columnId: string,
      cardId: string,
      provider: Provider,
      streamId: string,
      source: ChatStreamSource,
      itemId?: string,
      model?: string,
      linkedMessageId?: string,
    ) => {
      const active = activeStreamsRef.current.get(cardId)
      const messages = getColumn(columnId)?.cards[cardId]?.messages ?? []
      const target = resolveStreamedAssistantMessageTarget({
        messages,
        provider,
        streamId,
        itemId,
        linkedMessageId,
        activeMessageId: active?.assistantMessageId,
        activeItemId: active?.assistantItemId,
        model,
      })

      // 2026-12-17：A、无编号 B、补发 A、续写 B 会变成三个气泡。
      // 能定位旧气泡的增量只写它自己，和下方终态一样，不抢当前气泡的后续输入。
      const revisiting = target.assistantItemId && active?.assistantMessageId && active.assistantMessageId !== target.messageId &&
        (linkedMessageId !== undefined || !target.messageToAppend)
      if (!revisiting) {
        activeStreamsRef.current.set(cardId, {
          cardId,
          streamId,
          provider,
          source,
          assistantMessageId: target.messageId,
          assistantItemId: target.assistantItemId,
          assistantSegmentId: linkedMessageId,
          suppressOutputAfterAskUser: active?.suppressOutputAfterAskUser,
        })
      }

      if (!target.messageToAppend) {
        return target.messageId
      }

      const action: IdeAction = {
        type: 'appendMessages',
        columnId,
        cardId,
        messages: [target.messageToAppend],
      }
      persistAfterAction(action.type, applyAction(action))

      return target.messageId
    },
    [applyAction, getColumn, persistAfterAction],
  )

  const enqueueAssistantDelta = useCallback(
    (columnId: string, cardId: string, messageId: string, delta: string, model?: string) => {
      if (!delta) return
      const buffer = deltaBufferRef.current
      enqueueStreamDeltaBufferEntry(buffer, {
        columnId,
        cardId,
        messageId,
        buffer: delta,
        model,
      })

      if (
        streamRenderFlushHandleRef.current === null &&
        streamRenderCycleColumnIdsRef.current.length === 0
      ) {
        streamRenderFlushHandleRef.current = window.setTimeout(
          flushStreamRenderBuffers,
          getStreamRenderFlushIntervalMs(activeStreamsRef.current.size),
        )
      }
    },
    [flushStreamRenderBuffers],
  )

  const attachStream = useCallback(
    function attachStreamToCard(columnId: string, card: ChatCard) {
      if (!card.streamId) {
        return
      }

      const latestUserCreatedAt = [...card.messages]
        .reverse()
        .find((message) => message.role === 'user')
        ?.createdAt
      const restoredStartedAtMs = latestUserCreatedAt ? Date.parse(latestUserCreatedAt) : Number.NaN
      recordRunStart(
        runStartedAtRef.current,
        card.id,
        Number.isFinite(restoredStartedAtMs) ? restoredStartedAtMs : Date.now(),
      )

      const existing = activeStreamsRef.current.get(card.id)
      if (existing?.streamId === card.streamId) {
        return
      }

      // Every re-stream entrypoint funnels through here (send, auto-recovery,
      // manual resume, startup re-attach, Claude keepalive unsolicited wake-up),
      // so this is the one place that reliably retires a stale "重连失败" banner
      // left behind by a stream that is now dead.
      clearRecoveryStatusForNewStream(card.id, card.streamId)
      clearCodexWait(card.id)

      if (existing) {
        flushBufferedAssistantDeltaForCard(card.id)
        flushBufferedActivitiesForCard(card.id)
        existing.source.close()
        activeStreamsRef.current.delete(card.id)
      }

      streamMeaningfulProgressRef.current.delete(card.id)
      resetStreamResponded(card.id)
      // 仅为迟到的编号和撤回过的项保留本流内的绑定。不换已显示的消息 ID，
      // 也不凭别轮可能复用的 itemId 查找历史。
      const itemBindings = new Map<string, string>()
      // null：该条已追上存档，之后的增量全是新内容。只在回放期间保留尚未抵扣的条目。
      const replayPrefixes = new Map<string, ChatMessage | null>()
      const streamId = card.streamId
      let waitEvent: CodexWaitEvent | undefined
      let retryStop: Promise<boolean> | undefined
      const dismissWait = () => {
        if (!waitEvent) return
        waitEvent = undefined
        if (!retryStop) clearCodexWait(card.id, streamId)
      }
      const ownsLiveStream = () =>
        activeStreamsRef.current.get(card.id)?.source === source &&
        getColumn(columnId)?.cards[card.id]?.streamId === streamId &&
        !stoppedRunReasonRef.current.has(streamId)
      const retryWaitingStream = async () => {
        if (waitEvent?.stage !== 'retry' || retryStop || !ownsLiveStream()) return
        // 先保留订阅。若点击到达时服务端已有进度，会拒绝这次停止，原流必须还能继续收消息。
        retryStop = stopChat(streamId, 'codex-wait-retry').then((ack) => ack.stopped === true, () => false)
        setCodexWaits((current) => new Map(current).set(card.id, { kind: 'codex-wait', streamId, retrying: true }))
        const stopped = await retryStop
        retryStop = undefined
        if (!ownsLiveStream()) return
        if (!stopped) {
          if (waitEvent) showWait(waitEvent)
          else clearCodexWait(card.id, streamId)
          return
        }
        flushBufferedAssistantDeltaForCard(card.id)
        flushBufferedActivitiesForCard(card.id)
        subscription.close()
        activeStreamsRef.current.delete(card.id)
        clearStopCompletionFallbackTimer(card.id)
        streamEditsActivityCountRef.current.delete(card.id)
        // 静默期间没有失败的回合可回滚。原流号一直保留到原生完成核验结束，以便识别中途接管。
        const recovery = { stoppedId: streamId }
        waitRecoveryRef.current.set(card.id, recovery)
        try {
          const live = getColumn(columnId)?.cards[card.id]
          if (live?.streamId !== streamId) return
          await recoverLiveStreamRef.current?.(columnId, card.id, live.sessionId ? undefined : { preferNativeCheckpoint: true })
        } finally {
          if (waitRecoveryRef.current.get(card.id) === recovery) waitRecoveryRef.current.delete(card.id)
          clearCodexWait(card.id, streamId)
        }
      }
      const showWait = (event: CodexWaitEvent) => {
        waitEvent = event
        if (retryStop) return
        setCodexWaits((current) => new Map(current).set(card.id, {
          kind: 'codex-wait', streamId,
          ...(event.stage === 'retry' ? { retry: retryWaitingStream } : {}),
          ...(event.stage === 'tool-input' ? { toolInput: event } : {}),
        }))
      }
      const source: ChatStreamSource = {
        close() {
          if (waitEvent || retryStop) clearCodexWait(card.id, streamId)
          subscription.close()
        },
      }
      const subscription = openChatStream(streamId, {
        onCodexWait: (event) => {
          if (event.stage === 'clear') {
            dismissWait()
            return
          }
          if (card.provider !== 'codex' || !ownsLiveStream()) return
          if (event.stage !== 'tool-input' && waitEvent?.stage === event.stage) return
          showWait(event)
        },
        onSession: ({ sessionId }) => {
          const before = getColumn(columnId)?.cards[card.id]
          bindContextUsageSession(card.id, sessionId, before?.sessionId, () =>
            before ? readPersistedContextUsage(before.messages, before.provider, sessionId) : undefined,
          )
          if (shouldResetStreamRecoveryAttemptsForActivity('session')) {
            streamRetryCountRef.current.delete(card.id)
            transientRetryStreakRef.current.delete(card.id)
            markRecoveryResumedIfActive(card.id)
          }
          const action: IdeAction = {
            type: 'updateCard',
            columnId,
            cardId: card.id,
            patch: { sessionId, sessionModel: card.model },
          }
          persistAfterAction(action.type, applyAction(action))
        },
        onDelta: ({ content, itemId, segmentId, replayOffset, replayLeading = 0 }) => {
          const active = activeStreamsRef.current.get(card.id)
          if (active?.suppressOutputAfterAskUser) {
            return
          }
          noteStreamResponded(card.id)

          const messageId = ensureAssistantMessage(
            columnId,
            card.id,
            card.provider,
            card.streamId!,
            source,
            itemId,
            card.model,
            segmentId ?? (itemId ? itemBindings.get(itemId.trim()) : undefined),
          )

          if (replayOffset !== undefined) {
            let saved = replayPrefixes.get(messageId)
            if (saved === undefined) {
              saved = getColumn(columnId)?.cards[card.id]?.messages.findLast(message => message.id === messageId)
            }
            if (saved) {
              const aligned = alignStreamReplay(saved, content, replayOffset, replayLeading)
              content = aligned.content
              if (aligned.repaired) {
                applyAction({ type: 'upsertMessages', columnId, cardId: card.id, messages: [aligned.repaired] })
              }
              replayPrefixes.set(messageId, content ? null : saved)
              if (!content) return
            }
          } else if (replayPrefixes.size) replayPrefixes.clear()
          if (shouldResetStreamRecoveryAttemptsForText(content)) {
            dismissWait()
            streamRetryCountRef.current.delete(card.id)
            transientRetryStreakRef.current.delete(card.id)
            streamMeaningfulProgressRef.current.add(card.id)
            markRecoveryResumedIfActive(card.id)
          }
          enqueueAssistantDelta(columnId, card.id, messageId, content, card.model)
        },
        onLog: ({ message, messageId }) => {
          const active = activeStreamsRef.current.get(card.id)
          if (active?.suppressOutputAfterAskUser) {
            return
          }

          const messages = createLogMessages(card.provider, message, messageId)
          if (messages.length === 0) {
            return
          }

          if (shouldResetStreamRecoveryAttemptsForActivity('log')) {
            streamRetryCountRef.current.delete(card.id)
            transientRetryStreakRef.current.delete(card.id)
            streamMeaningfulProgressRef.current.add(card.id)
            markRecoveryResumedIfActive(card.id)
          }
          const action: IdeAction = {
            type: 'appendMessages',
            columnId,
            cardId: card.id,
            messages,
          }
          persistAfterAction(action.type, applyAction(action))
        },
        onAssistantMessage: (payload) => {
          const active = activeStreamsRef.current.get(card.id)
          if (active?.suppressOutputAfterAskUser) {
            return
          }

          noteStreamResponded(card.id)
          flushBufferedActivitiesForCard(card.id)
          if (
            shouldResetStreamRecoveryAttemptsForActivity('assistant_message') &&
            shouldResetStreamRecoveryAttemptsForText(payload.content)
          ) {
            dismissWait()
            streamRetryCountRef.current.delete(card.id)
            transientRetryStreakRef.current.delete(card.id)
            streamMeaningfulProgressRef.current.add(card.id)
            markRecoveryResumedIfActive(card.id)
          }
          // 2026-12-17：A 的迟到终态/撤回曾清掉 B 的未编号首段。先找本条的
          // 既有位置，再决定能否认领当前气泡；迟到的旧项不能夺走后续增量的目标。
          const itemId = payload.itemId.trim()
          const canonicalId = createStructuredMessageId(card.provider, card.streamId!, itemId)
          const linkedId = payload.segmentId ?? itemBindings.get(itemId)
          const knownId = linkedId ?? canonicalId
          const activeId = active?.assistantMessageId
          const earlier = activeId && activeId !== knownId &&
            (!payload.content || linkedId !== undefined || active.assistantSegmentId !== undefined ||
              hasChatMessageId(getColumn(columnId)?.cards[card.id]?.messages ?? [], knownId))
          const assistantMessageId = !earlier && activeId && !active.assistantItemId ? activeId : knownId
          // 撤回后气泡已经消失。保留规范 ID，使重复撤回仍指向空位置，而非下一条回复。
          if (!payload.content) itemBindings.set(itemId, canonicalId)
          else if (assistantMessageId !== canonicalId) itemBindings.set(itemId, assistantMessageId)
          // 已保存 A22，再回放整条 A 和两次 2 时，不能沿用旧 A22 抵扣。
          if (replayPrefixes.size) replayPrefixes.set(assistantMessageId, null)
          deltaBufferRef.current.delete(streamDeltaBufferKey(card.id, assistantMessageId))
          flushBufferedAssistantDeltaForCard(card.id)
          if (active && !earlier) {
            activeStreamsRef.current.set(card.id, {
              ...active,
              assistantMessageId,
              assistantItemId: itemId,
              assistantSegmentId: payload.segmentId,
            })
          }

          const liveCard = getColumn(columnId)?.cards[card.id]
          const nextMessages = liveCard
            ? finalizeStreamedAssistantMessage(
                liveCard.messages,
                assistantMessageId,
                card.provider,
                card.streamId!,
                payload,
                card.model,
              )
            : null

          if (nextMessages) {
            const action: IdeAction = {
              type: 'updateCard',
              columnId,
              cardId: card.id,
              patch: {
                messages: nextMessages,
              },
            }
            persistAfterAction(action.type, applyAction(action))
            return
          }

          const action: IdeAction = {
            type: 'updateCard',
            columnId,
            cardId: card.id,
            patch: {
              messages: finalizeStreamedAssistantMessage(
                [],
                undefined,
                card.provider,
                card.streamId!,
                payload,
                card.model,
              ),
            },
          }
          persistAfterAction(action.type, applyAction(action))
        },
        onActivity: (payload) => {
          const currentActive = activeStreamsRef.current.get(card.id)
          if (currentActive?.suppressOutputAfterAskUser && payload.kind !== 'ask-user') {
            return
          }
          // 推理也结束静默，是否恢复重试预算仍按下面的独立判据处理。
          dismissWait()
          // 思考也算：思考 token 同样计费（额外消耗的「被放弃的流拿到过回复」）。
          noteStreamResponded(card.id)

          // 命令落定就提醒同仓库的 Git 卡重读（agent 可能刚 commit），见 git-external-change-signal.ts。
          if (shouldSignalGitChangeForActivity(payload)) {
            notifyGitWorkspaceMayHaveChanged(getColumn(columnId)?.workspacePath ?? '')
          }

          if (shouldResetStreamRecoveryAttemptsForActivity('activity', payload.kind)) {
            streamRetryCountRef.current.delete(card.id)
            transientRetryStreakRef.current.delete(card.id)
            streamMeaningfulProgressRef.current.add(card.id)
            markRecoveryResumedIfActive(card.id)
          }

          // Make the structured block decision against the full live text, not a
          // stale state snapshot while token deltas are still sitting in the
          // coalescing buffer. This is especially important for Claude ask-user
          // XML: the XML may arrive as buffered text right before the structured
          // ask-user activity, and delayed flushing would otherwise leak or
          // preserve the wrong bubble.
          flushBufferedAssistantDeltaForCard(card.id)

          // Clear the current assistant message so that any subsequent onDelta
          // (the agent's final answer after tool calls) creates a new message
          // instead of appending to the one that sits *before* the tool calls.
          const active = activeStreamsRef.current.get(card.id)
          const streamingMessageId = active?.assistantMessageId
          if (active) {
            activeStreamsRef.current.set(card.id, {
              ...active,
              assistantMessageId: undefined,
              assistantItemId: undefined,
              assistantSegmentId: undefined,
            })
          }

          if (payload.kind === 'compaction') {
            flushBufferedActivitiesForCard(card.id)
            const liveCard = getColumn(columnId)?.cards[card.id]
            const pendingCompactBoundary = liveCard
              ? getPendingCompactBoundaryMessage(liveCard.messages)
              : null
            const boundaryMessage = pendingCompactBoundary
              ? finalizePendingCompactBoundaryMessage(pendingCompactBoundary)
              : payload.trigger === 'auto'
                ? createAutoCompactionBoundaryMessage({
                    provider: card.provider,
                    streamId: card.streamId!,
                    itemId: payload.itemId,
                  })
                : markCompactBoundaryMessage({
                    id: `${card.provider}:${card.streamId!}:compact-boundary:${payload.itemId}`,
                    role: 'user',
                    content: '/compact',
                    createdAt: new Date().toISOString(),
                  })

            const action: IdeAction = {
              type: 'upsertMessages',
              columnId,
              cardId: card.id,
              messages: [
                boundaryMessage,
                createCompactionStatusMessage({
                  provider: card.provider,
                  streamId: card.streamId!,
                  itemId: payload.itemId,
                  language: appStateRef.current.settings.language,
                  trigger: payload.trigger,
                }),
              ],
            }
            persistAfterAction(action.type, applyAction(action))
            return
          }

          if (payload.kind === 'ask-user') {
            const liveCard = getColumn(columnId)?.cards[card.id]
            pendingAskUserDuringStreamRef.current.set(card.id, payload.asyncDelivery ? 'async' : true)
            const activityFlushedState = flushBufferedActivitiesForCard(card.id)
            const liveMessages = activityFlushedState.columns
              .find((column) => column.id === columnId)
              ?.cards[card.id]?.messages

            const action: IdeAction = {
              type: 'updateCard',
              columnId,
              cardId: card.id,
              patch: {
                messages: finalizeStructuredActivityMessage(
                  liveMessages ?? liveCard?.messages ?? [],
                  streamingMessageId,
                  card.provider,
                  card.streamId!,
                  payload,
                ),
              },
            }
            persistAfterAction(action.type, applyAction(action))

            // When ExitPlanMode provides a plan file, open it as a TextEditor card
            if (payload.planFile) {
              const col = getColumnById(appStateRef.current.columns, columnId)
              const sourcePane = col ? findPaneForTab(col.layout, card.id) : null
              if (sourcePane) {
                openTextEditorTab(columnId, sourcePane.id, payload.planFile, 'Plan')
              }
            }

            if (shouldStopStreamForAskUserActivity(payload)) {
              const activeAfterAskUser = activeStreamsRef.current.get(card.id)
              if (activeAfterAskUser && shouldSuppressStreamOutputAfterAskUserActivity(payload)) {
                activeStreamsRef.current.set(card.id, {
                  ...activeAfterAskUser,
                  suppressOutputAfterAskUser: true,
                })
              }
              queueMicrotask(() => {
                void requestStopForCard(card.id, 'ask-user-answer')
              })
            }

            return
          }

          if (payload.kind === 'edits') {
            streamEditsActivityCountRef.current.set(
              card.id,
              (streamEditsActivityCountRef.current.get(card.id) ?? 0) + 1,
            )
          }

          // 疑似攻击形状命中：guard 已让命令失败（命令一定没执行），但模型会拿到
          // 拒绝结果继续换写法，所以这里必须掐掉整个 run，把决定权交回用户。
          // 判据是 guard 写进 stderr 的固定前缀（即工具结果的 output 原文）；
          // 不走 exitCode —— CLI 只把 "Exit code N" 这种正文交给解析器，
          // hook 的退出码不会出现在命令卡上。
          // 开关关闭时不再停流：用户已明确表态由自己承担（见 shouldStopRunForAttackPattern）。
          if (shouldStopRunForAttackPattern(payload, appStateRef.current.settings)) {
            enqueueActivityMessage(
              columnId,
              card.id,
              createStructuredActivityMessage(card.provider, card.streamId!, payload),
            )
            queueMicrotask(() => {
              void requestStopForCard(card.id, 'attack-pattern-detected')
            })
            return
          }

          enqueueActivityMessage(
            columnId,
            card.id,
            createStructuredActivityMessage(card.provider, card.streamId!, payload),
          )
        },
        // 回合进行中的上下文占用只进外部 store（指示器自己订阅），不走 reducer：
        // 一回合里每次请求都会报一次，走 reducer 会拖垮持久化队列和整条 memo 链。
        // 落盘在 onDone 里跟着耗时消息一起做。
        onContextUsage: (payload) => {
          // 额外消耗的服务端累计值（重试、缓存重写）：按 streamId 只记增量，重连重放不重复计数。
          applyServerTurnWaste(card.id, card.streamId, payload)
          if (isBilledContextUsageEvent(payload)) {
            noteStreamResponded(card.id)
          }
          applyContextUsageEvent(card.id, payload, () => {
            const liveCard = getColumn(columnId)?.cards[card.id]
            return liveCard
              ? readPersistedContextUsage(liveCard.messages, liveCard.provider, liveCard.sessionId)
              : undefined
          })
        },
        onStats: (payload) => {
          const previousLocalRecoveryStats = localRecoveryStatsRef.current.get(card.id)
          const disconnectedLocalRecoveryStats = payload.event === 'disconnect'
            ? noteLocalRecoveryDisconnect(previousLocalRecoveryStats)
            : {
                state: previousLocalRecoveryStats ?? { hadRecoverableDisconnect: false },
                events: [payload.event],
              }
          localRecoveryStatsRef.current.set(card.id, disconnectedLocalRecoveryStats.state)
          // 症状：原生重试不再刷日志后，气泡却仍只显示普通等待状态。
          // 根因：2026-09-06 回放的 alreadyRecorded 提前返回，漏掉了状态更新。
          // 先更新幂等原生反馈再跳过重复记账，不借用 IDE 续传次数。见 stream-recovery-feedback。
          if (
            payload.event === 'disconnect' &&
            payload.endpoint === '/cli/local-stream'
          ) {
            clearRecoveryResumedTimer(card.id)
            updateRecoveryStatus(card.id, computeRecoveryStatusAfterNativeRetry)
          }
          if (payload.alreadyRecorded) {
            return
          }
          for (const event of disconnectedLocalRecoveryStats.events) {
            void recordProxyStatsEvent({
              provider: card.provider,
              event,
              endpoint: payload.endpoint,
              attempt: payload.attempt,
              errorType: payload.errorType,
            }).catch(() => undefined)
          }
        },
        onDone: async ({ stopped, interrupted, completion, turnStopReason, usage }) => {
          // Electron 可能先送 stopped 再返回 stop 回执。等重连接管后再判定，避免硬停止清掉原会话。
          if (stopped && retryStop) {
            await retryStop
            if (activeStreamsRef.current.get(card.id)?.source !== source) return
          }
          // 回合结束兜底再提醒一次 Git 卡：改文件 / 提交不一定都走 command 活动（如原生编辑工具）。
          notifyGitWorkspaceMayHaveChanged(getColumn(columnId)?.workspacePath ?? '')
          flushBufferedAssistantDeltaForCard(card.id)
          const activityFlushedState = flushBufferedActivitiesForCard(card.id)
          const receivedEditsActivities = streamEditsActivityCountRef.current.get(card.id) ?? 0
          streamEditsActivityCountRef.current.delete(card.id)
          source.close()
          activeStreamsRef.current.delete(card.id)
          clearStopCompletionFallbackTimer(card.id)
          streamRetryCountRef.current.delete(card.id)
          transientRetryStreakRef.current.delete(card.id)
          resumeSessionLoopCountRef.current.delete(card.id)
          freshRecoveryAttemptRef.current.delete(card.id)
          streamRecoveryTurnRef.current.delete(card.id)
          queueFollowUpDuringStreamRef.current.delete(card.id)
          pendingAskUserDuringStreamRef.current.delete(card.id)
          const settledLocalRecoveryStats = settleLocalRecoveryStatsRun(
            localRecoveryStatsRef.current.get(card.id),
            stopped ? 'abandoned' : 'success',
          )
          localRecoveryStatsRef.current.delete(card.id)
          for (const event of settledLocalRecoveryStats.events) {
            void recordProxyStatsEvent({
              provider: card.provider,
              event,
              endpoint: '/cli/local-stream',
            }).catch(() => undefined)
          }
          // Normal completion clears reconnecting/resumed but preserves failed
          // (failed should only clear when a brand-new stream starts on this card).
          clearRecoveryStatusIfAllowed(card.id)
          const stoppedRunReason = card.streamId
            ? (stoppedRunReasonRef.current.get(card.streamId) ?? 'manual')
            : 'manual'
          if (card.streamId) {
            stoppedRunReasonRef.current.delete(card.streamId)
            stopAckByStreamIdRef.current.delete(card.streamId)
          }

          // App 自己插的那一回合 /compact 不是「用户的任务跑完了」：不响提示音、不闪窗口、
          // 不标未读、不触发鞭策 / 循环 / 唤醒这些「跑完之后」的回调。真正的完成是
          // 紧跟其后、由队列发出的那条用户消息。
          const isAutoCompactRun = isAppAutoCompactRunOnCard(
            getColumnById(activityFlushedState.columns, columnId)?.cards[card.id]?.messages,
            card.streamId,
          )
          // agent 在本回合最终回复里用 <chill-vibe-pending> 显式声明「还没做完」：与原生后台
          // 等待走同一条 background-pending 结算（不响完成、不放行唤醒、不鞭策），另记原因和自查时间。
          // 见 docs/specs/agent-declared-pending。
          const agentPendingMarker = !stopped && !isAutoCompactRun
            ? parseAgentPendingMarker(
                getLatestAssistantReply(
                  getColumnById(activityFlushedState.columns, columnId)?.cards[card.id]?.messages ?? [],
                ),
              )
            : null
          const donePlan = getStreamDonePlan({
            stopped,
            completion: agentPendingMarker ? 'background-pending' : completion,
          })
          const liveColumn = getColumnById(activityFlushedState.columns, columnId)
          const target = liveColumn?.cards[card.id]
          const canReflect = donePlan.runSuccessCallbacks && !isAutoCompactRun && !interrupted &&
            target?.streamId === card.streamId && !queuedSendRequestsRef.current.get(card.id)?.length
          const { reflection, manualReflectionModel } = prepareReflection(
            target, liveColumn, activityFlushedState.settings, canReflect,
          )
          const runSuccessCallbacks = donePlan.runSuccessCallbacks && !isAutoCompactRun && !reflection

          const repeatLoopPlan = !isAutoCompactRun && !reflection
            ? prepareRepeatLoop(activityFlushedState, columnId, card.id, donePlan.kind)
            : null
          const continuesLoop = repeatLoopPlan != null && repeatLoopPlan.step.kind !== 'finish'
          const notifyDone = () => {
            const completionSoundPlan = runSuccessCallbacks
              ? getCompletionSoundPlan({
                  stopped: false,
                  agentDoneSoundEnabled: appStateRef.current.settings.agentDoneSoundEnabled,
                  allAgentsDoneSoundEnabled: appStateRef.current.settings.allAgentsDoneSoundEnabled,
                  workspaceDoneSoundEnabled: appStateRef.current.settings.workspaceDoneSoundEnabled,
                })
              : { playAgentDone: false, checkAllAgentsDone: false, checkWorkspaceDone: false }
            if (completionSoundPlan.playAgentDone) {
              const audio = new Audio(getAgentDoneSoundUrl())
              audio.volume = appStateRef.current.settings.agentDoneSoundVolume
              audio.play().catch(() => {})
            }

            if (runSuccessCallbacks) {
              void flashWindowOnce().catch(() => undefined)
            }

            if (completionSoundPlan.checkAllAgentsDone) {
              scheduleAllAgentsDoneSound()
            }
            if (completionSoundPlan.checkWorkspaceDone) {
              scheduleWorkspaceDoneSound(columnId)
            }
          }

          // 收起的列整棵 layout 都没渲染，活动 tab 上跑完的卡同样没人看见 ——
          // 可见性必须连 docked 一起判，否则顶栏 chip 的蓝点亮不起来（见 isColumnVisibleOnBoard）。
          // 对方派发的会话在「收起对方开的会话」状态下跑完也不亮蓝点：收起就是不想被打扰。
          const unread =
            liveColumn
              ? !shouldSuppressRemoteCompletionUnread(liveColumn.cards[card.id], isRemoteTabsHidden(liveColumn.id)) &&
                shouldMarkCardUnreadOnStreamDone(
                  liveColumn.layout,
                  card.id,
                  isColumnVisibleOnBoard(
                    liveColumn,
                    appStateRef.current.settings.activeTopTab === 'ambience',
                  ),
                )
              : true

          const liveCard = liveColumn?.cards[card.id]
          const actions: IdeAction[] = []
          const latestUserMessageOnDone = liveCard
            ? [...liveCard.messages].reverse().find((message) => message.role === 'user')
            : undefined
          const isCompactRunOnDone =
            isAutoCompactRun ||
            Boolean(latestUserMessageOnDone && isCompactBoundaryMessage(latestUserMessageOnDone, card.provider))
          const cleanedProviderSessions =
            liveCard && !isCompactRunOnDone && (donePlan.kind !== 'stopped' || hasStreamResponded(card.id))
              ? withoutRouteSessionSyncCursor(liveCard.providerSessions, card.provider)
              : undefined
          const clearsRouteSyncCursor = Boolean(
            liveCard && cleanedProviderSessions && cleanedProviderSessions !== liveCard.providerSessions,
          )

          if (donePlan.kind === 'stopped') {
            actions.push({
              type: 'finishStoppedStream',
              columnId,
              cardId: card.id,
              softInterrupted: interrupted === true,
              // 被停止的回合没有"新结果"可读，标未读会让收起列的蓝点凭空亮起。
              unread: false,
              stoppedMessage:
                stoppedRunReason !== 'ask-user-answer'
                  ? createStoppedRunMessage(appStateRef.current.settings.language, stoppedRunReason)
                  : undefined,
            })
            if (clearsRouteSyncCursor && cleanedProviderSessions) {
              actions.push({
                type: 'updateCard',
                columnId,
                cardId: card.id,
                patch: { providerSessions: cleanedProviderSessions },
              })
            }
            // 被打断的卡不会走稳定完成广播（那条只挂在正常终态上），可它这一轮
            // 确确实实结束了。不在这里放行，等它的人就只能干等到兜底超时 ——
            // 最讽刺的组合是超管在等 B、用户看不下去把 B 停了，超管从此醒不过来。
            actions.push(...buildWakeTimerTargetReleaseActions(card.id, { forceRelease: true }))
          } else if (donePlan.kind === 'background-pending') {
            // 症状：Claude 等后台 Agent 时先发 result，旧逻辑立刻亮完成光并释放队列/计时唤醒。
            // 根因：2026-08-01 原生 Stop Hook 仍报告 background_tasks/session_crons 非空。
            // 被否决：靠回复文本猜“还在等”不可靠；这里只结算 transport，见 native-agent-completion-boundary SPEC。
            actions.push({
              type: 'updateCard',
              columnId,
              cardId: card.id,
              patch: {
                status: 'idle',
                streamId: undefined,
                backgroundWorkPending: true,
                agentPendingReason: agentPendingMarker?.reason,
                agentPendingUntil: agentPendingMarker
                  ? new Date(Date.now() + agentPendingMarker.minutes * 60_000).toISOString()
                  : undefined,
                completionGlow: false,
                sessionModel: card.model,
                ...(clearsRouteSyncCursor && cleanedProviderSessions
                  ? { providerSessions: cleanedProviderSessions }
                  : {}),
              },
            })
          } else {
            actions.push({
              type: 'updateCard',
              columnId,
              cardId: card.id,
              patch: {
                status: 'idle',
                streamId: undefined,
                // 自动压缩回合没有「新结果」可读，也不算跑完：不标未读、不亮完成光。
                reflectionModel: undefined,
                manualReflectionModel,
                ...(isAutoCompactRun || reflection ? {} : { unread }),
                completionGlow: !isAutoCompactRun && !reflection,
                backgroundWorkPending: false,
                // 这一轮没再声明未完成：连续自查到此为止。
                agentPendingCheckIns: undefined,
                sessionModel: card.model,
                ...(clearsRouteSyncCursor && cleanedProviderSessions
                  ? { providerSessions: cleanedProviderSessions }
                  : {}),
              },
            })
            if (isAutoCompactRun && (queuedSendRequestsRef.current.get(card.id)?.length ?? 0) === 0) {
              // 用户在压缩期间把排队的消息撤回了输入框：后面不会再有「真正的完成」来广播，
              // 压缩期间才开始等这张卡的人得在这里放行，否则要白等到兜底超时。
              actions.push(...buildWakeTimerTargetReleaseActions(card.id, { forceRelease: true }))
            }
          }

          // Collect all file edits from this conversation and append a changes summary
          if (liveCard && !stopped) {
            const summaryFiles = collectChangesSummaryFilesForStream(
              liveCard.messages,
              card.provider,
              card.streamId!,
            )

            if (receivedEditsActivities > 0 && summaryFiles.length === 0) {
              // Received live edits activities but none survived into card
              // state — the exact silent-loss shape we could not attribute in
              // the wild. Keep this loud so main.log captures the next hit.
              console.error(
                `[chill-vibe] stream ${card.streamId} on card ${card.id} received ${receivedEditsActivities} edits activities but zero edits messages survived to stream completion`,
              )
            }

            if (summaryFiles.length > 0) {
              actions.push({
                type: 'appendMessages',
                columnId,
                cardId: card.id,
                messages: [
                  createMessage('assistant', '', {
                    kind: 'changes-summary',
                    structuredData: JSON.stringify(summaryFiles),
                  }),
                ],
              })
            }
          }

          const consumedDurationMessage = donePlan.finalizeLogicalRun
            ? consumeRunDurationMessage(runStartedAtRef.current, card.id)
            : undefined
          // 回合之间指示器和「发送前要不要先压缩」只认落盘值，所以收尾时把占用记到消息上，
          // 和 status: 'idle' 同一批 action 提交，指示器不会闪一下旧值。挂着的压缩边界也在这里定。
          const runEnd = settleRunEndForCard({
            cardId: card.id,
            messages: liveCard?.messages ?? [],
            provider: card.provider,
            isAutoCompactRun,
            // 后台任务还挂着的普通回合不算跑完，边界留到真正跑完再定。App 自己发起的压缩例外：
            // 排在它后面的用户消息马上就要发出去，到下一回合开头「压没压成」的信号就被清掉了，
            // 留着不定的边界会被当成没压成撤销掉——压缩成功了，指示器却还显示快满。
            boundary:
              donePlan.finalizeLogicalRun || isAutoCompactRun ? { stopped: Boolean(stopped) } : undefined,
            // 遥测搭在 run-duration 这条既有消息上：它每个逻辑回合结束都产生一条，
            // 读它的地方只认 kind + durationMs，多挂几个 meta 键对它们透明。
            // 另发一条新 kind 的 system 消息会新增一条渲染路径（未知 kind 会渲染
            // 成空气泡），代价远大于收益。
            durationMessage: consumedDurationMessage
              ? attachTurnTelemetry(consumedDurationMessage, {
                  turnStopReason,
                  usage,
                  // card 是订阅这条流时捕获的，所以这里拿到的是**这一轮开始时**
                  // 生效的配置，而不是用户此刻可能已经改过的当前值。切模型/档位
                  // 在本仓库没有任何协议事件，不落在这里就永远追溯不到。
                  model: card.model,
                  reasoningEffort: card.reasoningEffort,
                  thinkingEnabled: card.thinkingEnabled,
                  planMode: card.planMode,
                })
              : undefined,
          })

          if (runEnd.updates.length > 0) {
            // 排在最前：upsertMessages 是整条替换，放在 finishStoppedStream 之后会用这里的旧副本
            // 盖掉 reducer 刚收敛过的命令卡 / 子代理状态。
            actions.unshift({
              type: 'upsertMessages',
              columnId,
              cardId: card.id,
              messages: runEnd.updates,
            })
          }

          if (runEnd.autoCompactNotCompleted && !stopped) {
            // 被停止的回合已经有一行「已停止」，不再重复解释。
            actions.push({
              type: 'appendMessages',
              columnId,
              cardId: card.id,
              messages: [
                createAutoCompactNotCompletedMessage(appStateRef.current.settings.language, card.provider),
              ],
            })
          }

          if (runEnd.durationMessage) {
            actions.push({
              type: 'appendMessages',
              columnId,
              cardId: card.id,
              messages: [runEnd.durationMessage],
            })
          }

          if (runSuccessCallbacks && hasPendingScheduledRun(activityFlushedState, card.id)) {
            actions.push({ type: 'finishProjectScheduleRun', columnId, cardId: card.id })
          }
          if (repeatLoopPlan && repeatLoopPlan.step.kind !== 'archive') {
            actions.push(repeatLoopPlan.action)
          }
          persistAfterActions(actions, applyActions(actions))
          if (!donePlan.finalizeLogicalRun) {
            if (donePlan.releaseQueuedSends) {
              dispatchNextQueuedSend(columnId, card.id)
            }
            return
          }
          // 一轮正常收尾 = 会话已恢复：兜底重试清零，并剥掉此前堆叠的连续重复报错。
          cancelFallbackRetry(card.id, { resetCount: true })
          const stripAction: IdeAction = { type: 'stripDuplicateErrorMessages', columnId, cardId: card.id }
          persistAfterAction(stripAction.type, applyAction(stripAction))
          if (reflection) {
            startReflection(columnId, card.id, reflection)
            return
          }
          if (runSuccessCallbacks && !continuesLoop) {
            scheduleStableWakeTimerCompletion(card.id, repeatLoopPlan?.step.kind === 'finish')
            // 自信关闭：这里只看「有没有资格排队」，真正关不关在稳定窗口过后按当时的卡片状态重判。
            if (
              appStateRef.current.settings.confidentCloseEnabled &&
              !repeatLoopPlan &&
              parseConfidentCloseMarker(getLatestAssistantReply(liveCard?.messages ?? []))
            ) {
              scheduleConfidentCloseRef.current?.(columnId, card.id)
            }
          }
          dispatchNextQueuedSend(columnId, card.id)
          if (!continuesLoop) notifyDone()
          if (repeatLoopPlan) void startNextRepeatLoopRound(repeatLoopPlan, () => {
            notifyDone()
            if (runSuccessCallbacks) scheduleStableWakeTimerCompletion(card.id, true)
          })
        },
        onError: ({ message, hint, recoverable, recoveryMode, transientOnly, sessionId }) => {
          const missingHistory = recoveryMode === 'replay-history'
          if (missingHistory && getColumn(columnId)?.cards[card.id]?.streamId !== card.streamId) return
          flushBufferedAssistantDeltaForCard(card.id)
          const errorFlushedState = flushBufferedActivitiesForCard(card.id)
          streamEditsActivityCountRef.current.delete(card.id)
          source.close()
          activeStreamsRef.current.delete(card.id)
          clearStopCompletionFallbackTimer(card.id)
          // 这一轮"为什么停"必须在清表之前读走：下面的 `Stream not found.` 收尾
          // 要靠它区分「用户打断」和「流自己没了」，删掉就永远读不到了。
          const lostStreamStopReason = card.streamId
            ? stoppedRunReasonRef.current.get(card.streamId)
            : undefined
          if (card.streamId) {
            stoppedRunReasonRef.current.delete(card.streamId)
            stopAckByStreamIdRef.current.delete(card.streamId)
          }
          // 出错的是不是 App 自己在发送前插的那一回合 /compact（见下面的放弃分支）。
          const isAutoCompactRun = isAppAutoCompactRunOnCard(
            getColumnById(errorFlushedState.columns, columnId)?.cards[card.id]?.messages,
            card.streamId,
          )

          const relaySessionBlocked = isRelaySessionBlockedMessage(message)
          if (relaySessionBlocked) {
            const blockedSessionId =
              sessionId?.trim() ||
              getColumn(columnId)?.cards[card.id]?.sessionId?.trim() ||
              card.sessionId?.trim()
            if (blockedSessionId) {
              relayBlockedSessionRef.current.set(card.id, blockedSessionId)
            }
          }

          // 空文件没有可以原地续的回合。2026-12-17 实测 4 个新号、0 次模型请求。
          // 只允许失效线程的所有者重放一次；不能把停流、压缩或再次丢档交给网络重试。
          if (missingHistory) {
            const live = getColumn(columnId)?.cards[card.id]
            if (
              recoverable && !lostStreamStopReason && !isAutoCompactRun &&
              live && (live.provider === 'codex' || live.agentEngine) && live.status === 'streaming' &&
              sessionId && live.sessionId?.trim() === sessionId &&
              !freshRecoveryAttemptRef.current.has(card.id)
            ) {
              const replay = resolveMissingSessionReplay(live, appStateRef.current.settings.language)
              if (replay) {
                freshRecoveryAttemptRef.current.add(card.id)
                void recoverLiveStreamRef.current?.(columnId, card.id, { missingSessionReplay: replay })
                return
              }
            }
          } else if (recoverable) {
            if (!streamRecoveryTurnRef.current.has(card.id)) {
              const liveCard = getColumn(columnId)?.cards[card.id] ?? card
              const inferredCheckpointTurn = resolveStreamRecoveryCheckpointTurn({
                messages: liveCard.messages,
                streamId: card.streamId,
              })
              if (inferredCheckpointTurn) {
                streamRecoveryTurnRef.current.set(card.id, {
                  forkPoint: {
                    content: inferredCheckpointTurn.message.content,
                    createdAt: inferredCheckpointTurn.message.createdAt,
                  },
                  prompt: inferredCheckpointTurn.prompt,
                  attachments: inferredCheckpointTurn.attachments,
                })
              }
            }
            const recoverySessionId = getRecoverableStreamErrorSessionId({
              recoverable,
              recoveryMode,
              sessionId,
            })
            if (recoverySessionId) {
              const liveCard = getColumn(columnId)?.cards[card.id]
              if (liveCard?.sessionId?.trim() !== recoverySessionId) {
                const action: IdeAction = {
                  type: 'updateCard',
                  columnId,
                  cardId: card.id,
                  patch: { sessionId: recoverySessionId, sessionModel: card.model },
                }
                persistAfterAction(action.type, applyAction(action))
              }
            }
            const disconnectedLocalRecoveryStats = noteLocalRecoveryDisconnect(
              localRecoveryStatsRef.current.get(card.id),
            )
            localRecoveryStatsRef.current.set(card.id, disconnectedLocalRecoveryStats.state)
            for (const event of disconnectedLocalRecoveryStats.events) {
              void recordProxyStatsEvent({
                provider: card.provider,
                event,
                endpoint: '/cli/local-stream',
                attempt: streamRetryCountRef.current.get(card.id) ?? 0,
                errorType: 'local-provider-recoverable',
              }).catch(() => undefined)
            }
            const retryCount = streamRetryCountRef.current.get(card.id) ?? 0
            const maxRecoverableRetries = getRecoverableStreamRetryLimit(
              appStateRef.current.settings.resilientProxyMaxRetries,
            )
            const previouslyRejectedUpstream =
              card.provider === 'claude' && isClaudePreviouslyRejectedUpstreamError(message)
            // 被屏蔽的会话同理只自动重开一次：重开的新会话又被屏蔽，就交给慢节奏的兜底续传，
            // 不在这里按秒级节奏反复重放整段历史。
            const freshRecoveryAlreadyAttempted =
              (previouslyRejectedUpstream || relaySessionBlocked) &&
              freshRecoveryAttemptRef.current.has(card.id)
            // 自动压缩回合只有「重连同一条流」可以照常恢复；续传、换新会话都放弃
            // （原因在 shouldAbandonFailedAutoCompactRun 的注释里）。
            const abandonAutoCompactRun =
              isAutoCompactRun &&
              shouldAbandonFailedAutoCompactRun({ recoverable, recoveryMode, previouslyRejectedUpstream })

            if (
              retryCount < maxRecoverableRetries &&
              !freshRecoveryAlreadyAttempted &&
              !abandonAutoCompactRun
            ) {
              const shouldCountAgainstBudget = transientOnly !== true
              // This counter tracks failed resume turns, not visible progress.
              // A poisoned Codex session can emit reasoning (or even partial
              // output) and still end in the stall watchdog; only a terminal
              // completion proves that the resumed session is healthy again.
              const resumeSessionAttempt =
                recoveryMode === 'resume-session'
                  ? resolveNextFailedResumeSessionAttempt({
                      previousAttempt: resumeSessionLoopCountRef.current.get(card.id) ?? 0,
                      madeMeaningfulProgress: streamMeaningfulProgressRef.current.has(card.id),
                      message,
                    })
                  : 0
              if (resumeSessionAttempt > 0) {
                resumeSessionLoopCountRef.current.set(card.id, resumeSessionAttempt)
              } else {
                resumeSessionLoopCountRef.current.delete(card.id)
              }
              const transientOnlyStreak = shouldCountAgainstBudget
                ? 0
                : transientRetryStreakRef.current.get(card.id) ?? 0
              if (shouldCountAgainstBudget) {
                streamRetryCountRef.current.set(card.id, retryCount + 1)
                transientRetryStreakRef.current.delete(card.id)
              } else {
                transientRetryStreakRef.current.set(card.id, transientOnlyStreak + 1)
              }
              // Show the reconnecting banner. The helper adds 1 internally so the
              // visible label becomes "n/max" where n is the attempt about to run.
              // Transient placeholder-only errors do not move the retry budget,
              // but the visible counter still advances so unlimited recovery does
              // not look stuck on "1/unlimited".
              markRecoveryReconnecting(card.id, retryCount, maxRecoverableRetries)

              streamRecoveryRetrySchedulerRef.current.schedule(card.id, () => {
                const liveCard = getColumn(columnId)?.cards[card.id]
                if (liveCard && liveCard.streamId === card.streamId) {
                  const hasLiveSessionId =
                    typeof liveCard.sessionId === 'string' &&
                    liveCard.sessionId.trim().length > 0
                  // 中转站的拒绝不等于整段聊天历史有毒；恢复时只尝试原生无损分叉回滚当前未完成回合，
                  // 分叉拿不到切点时绝不清空原会话（2026-12-05：永远别丢原会话）。
                  if (
                    isClaudePreviouslyRejectedUpstreamError(message) &&
                    shouldRecoverPreviouslyRejectedWithNativeCheckpoint({
                      provider: card.provider,
                      hasSessionId: hasLiveSessionId,
                    })
                  ) {
                    freshRecoveryAttemptRef.current.add(card.id)
                    resumeSessionLoopCountRef.current.delete(card.id)
                    void recoverLiveStreamRef.current?.(columnId, card.id, {
                      preferNativeCheckpoint: true,
                    })
                    return
                  }
                  if (
                    shouldKeepRecoveringResumeWithFreshSession({
                      recoverable,
                      recoveryMode,
                      hasSessionId: hasLiveSessionId,
                      resumeAttempt: resumeSessionAttempt,
                      maxResumeAttempts: maxResumeSessionLoopAttempts,
                    })
                  ) {
                    resumeSessionLoopCountRef.current.delete(card.id)
                    void recoverLiveStreamRef.current?.(columnId, card.id, {
                      preferNativeCheckpoint: true,
                    })
                    return
                  }

                  const nextRecoveryMode = resolveStreamRecoveryMode(
                    {
                      recoverable,
                      recoveryMode,
                    },
                    hasLiveSessionId,
                  )

                  if (nextRecoveryMode === 'resume-session') {
                    // 同一轮先原地续一次。仅第二次观察原生失败尾巴，不重放用户任务，
                    // 也不为无限次重试反复复制会话。是否真有两次连续 400 由 CLI 转录确认。
                    const checkTip = card.provider === 'claude' && retryCount === 1 &&
                      shouldCountAgainstBudget && /^API Error:\s*400\b/i.test(message.trim())
                    void recoverLiveStreamRef.current?.(columnId, card.id,
                      checkTip ? { recoverClaudeFailedTip: true } : undefined)
                    return
                  }

                  attachStreamToCard(columnId, liveCard)
                }
              }, getRecoverableStreamRetryDelayMs(retryCount, shouldCountAgainstBudget, transientOnlyStreak))

              return
            }
          }

          streamRetryCountRef.current.delete(card.id)
          transientRetryStreakRef.current.delete(card.id)
          resumeSessionLoopCountRef.current.delete(card.id)
          queueFollowUpDuringStreamRef.current.delete(card.id)
          pendingAskUserDuringStreamRef.current.delete(card.id)
          const settledLocalRecoveryStats = settleLocalRecoveryStatsRun(
            localRecoveryStatsRef.current.get(card.id),
            'failure',
          )
          localRecoveryStatsRef.current.delete(card.id)
          for (const event of settledLocalRecoveryStats.events) {
            void recordProxyStatsEvent({
              provider: card.provider,
              event,
              endpoint: '/cli/local-stream',
              errorType: 'local-provider-final',
            }).catch(() => undefined)
          }

          // App 自己发起的那次压缩出错了，或者它那条流丢了：放弃这次压缩，不当成这张卡的故障。
          //
          // 症状（照下面普通回合的失败收尾会怎样）：卡片变成报错状态、挂上「恢复失败」横幅，
          //   还排一个兜底重试去重发一个只有 /compact 的回合——而排在后面的用户消息根本没受影响，
          //   它才是用户要的东西。
          // 压缩本来就只是「顺手」：撤掉边界、把当时的占用记成基线（settleRunEndForCard，
          //   这样不会每隔一条消息白压一次）、留一行说明，然后照常把用户的消息发出去。
          if (isAutoCompactRun) {
            forceResetRecoveryStatus(card.id)
            streamRecoveryTurnRef.current.delete(card.id)
            freshRecoveryAttemptRef.current.delete(card.id)
            const activityFlushedState = flushBufferedActivitiesForCard(card.id)
            const liveCard = getColumnById(activityFlushedState.columns, columnId)?.cards[card.id]
            const runEnd = settleRunEndForCard({
              cardId: card.id,
              messages: liveCard?.messages ?? [],
              provider: card.provider,
              isAutoCompactRun: true,
              boundary: { stopped: true },
              durationMessage: consumeRunDurationMessage(runStartedAtRef.current, card.id),
            })
            const actions: IdeAction[] = [
              {
                type: 'settleStreamActivities',
                columnId,
                cardId: card.id,
              },
              {
                type: 'updateCard',
                columnId,
                cardId: card.id,
                // 不是 error：这张卡没坏，只是没压成。
                patch: { status: 'idle', streamId: undefined, backgroundWorkPending: false },
              },
            ]

            if (runEnd.updates.length > 0) {
              actions.unshift({
                type: 'upsertMessages',
                columnId,
                cardId: card.id,
                messages: runEnd.updates,
              })
            }

            if (runEnd.autoCompactNotCompleted) {
              actions.push({
                type: 'appendMessages',
                columnId,
                cardId: card.id,
                messages: [
                  createAutoCompactNotCompletedMessage(
                    appStateRef.current.settings.language,
                    card.provider,
                    // 「Stream not found.」是内部的连接状态，对用户不是原因。
                    message === 'Stream not found.' ? undefined : message,
                  ),
                ],
              })
            }

            if (runEnd.durationMessage) {
              actions.push({
                type: 'appendMessages',
                columnId,
                cardId: card.id,
                messages: [runEnd.durationMessage],
              })
            }

            // 和 onDone 里一样：排队的消息被撤回输入框之后，后面不会再有「真正的完成」，
            // 压缩期间才开始等这张卡的人得在这里放行；还排着消息就不放行、也不刷唤醒条件
            // （见 finishAbandonedAutoCompactRun）。
            finishAbandonedAutoCompactRun({
              queuedSendCount: queuedSendRequestsRef.current.get(card.id)?.length ?? 0,
              actions,
              buildWaiterReleaseActions: () =>
                buildWakeTimerTargetReleaseActions(card.id, { forceRelease: true }),
              commitActions: (nextActions) => persistAfterActions(nextActions, applyActions(nextActions)),
              dispatchNextQueuedSend: () => dispatchNextQueuedSend(columnId, card.id),
              flushReadyWakeTimers: () => flushReadyWakeTimersRef.current?.(),
            })
            return
          }

          // Stream expired or server restarted — gracefully return to idle
          // so the user can continue chatting with their existing messages.
          if (message === 'Stream not found.') {
            forceResetRecoveryStatus(card.id)
            const activityFlushedState = flushBufferedActivitiesForCard(card.id)
            const liveCard = getColumnById(activityFlushedState.columns, columnId)?.cards[card.id]
            // 出错 / 流丢了的回合同样把占用记下来：上下文超限恰恰是以报错收尾的，
            // 不记的话下一条消息就不知道该先压缩。挂着的手动 /compact 边界按没压成撤掉。
            const runEnd = settleRunEndForCard({
              cardId: card.id,
              messages: liveCard?.messages ?? [],
              provider: card.provider,
              isAutoCompactRun: false,
              boundary: { stopped: true },
              durationMessage: consumeRunDurationMessage(runStartedAtRef.current, card.id),
            })
            const actions: IdeAction[] = [
              {
                type: 'settleStreamActivities',
                columnId,
                cardId: card.id,
              },
              {
                type: 'updateCard',
                columnId,
                cardId: card.id,
                patch: { status: 'idle', streamId: undefined, backgroundWorkPending: false },
              },
            ]
            if (runEnd.durationMessage) {
              actions.push({
                type: 'appendMessages',
                columnId,
                cardId: card.id,
                messages: [runEnd.durationMessage],
              })
            }

            if (runEnd.updates.length > 0) {
              actions.unshift({
                type: 'upsertMessages',
                columnId,
                cardId: card.id,
                messages: runEnd.updates,
              })
            }

            // 同 stopped：这一轮以"流没了"收场，等它的人必须被放行。
            actions.push(...buildWakeTimerTargetReleaseActions(card.id, { forceRelease: true }))
            persistAfterActions(actions, applyActions(actions))
            // 用户打断（流式中直接发新消息）也以"流没了"收场，但那不是正常结束：
            // 无条件跑成功回调会让自动鞭策把刚被叫停的卡重新启动、看板模板误触发。
            // 放行下游的 forceRelease 在上面照常执行，这里只压成功回调。
            if (shouldRunCompletionCallbacksForLostStream({
              stopReason: lostStreamStopReason,
            })) {
              scheduleStableWakeTimerCompletion(card.id)
            }
            dispatchNextQueuedSend(columnId, card.id)
            flushReadyWakeTimersRef.current?.()
            return
          }

          // 报错不再自动跳到设置/路由页（2026-10-16 用户要求）：打断用户正在看的地方，
          // 而兜底重试会自己再试；配置问题用户看报错文本自行去改。
          // Final, unrecoverable failure (or recoverable retries exhausted) —
          // show the failed recovery banner so the user isn't left wondering.
          // Tag it with the dying stream so a later stream on this card can
          // retire the banner without a late signal from THIS stream reviving it.
          // 敏感词拦截：服务端能打码的已经走 recoverable 续传了，走到这里说明词不在可改的历史里，
          // 兜底重试只会每 5~30 分钟再撞一次同一堵墙（2026-10-21 死循环现场），直接停。
          const previouslyRejectedUpstream =
            card.provider === 'claude' && isClaudePreviouslyRejectedUpstreamError(message)
          if (!shouldScheduleFallbackRetryAfterStreamFailure({
            agentEngine: card.agentEngine,
            recoverable,
            message,
            recoveryMode,
            previouslyRejectedUpstream,
            lostStreamStopReason: Boolean(lostStreamStopReason),
            sensitiveWordRejection: isSensitiveWordRejection(message),
            relaySessionBlocked,
            modelSafeguardRefusal: isModelSafeguardRefusal(message),
          })) {
            markRecoveryFailed(card.id, card.streamId)
          } else {
            scheduleFallbackRetry(columnId, card.id, card.streamId)
          }
          const activityFlushedState = flushBufferedActivitiesForCard(card.id)
          const liveCard = getColumnById(activityFlushedState.columns, columnId)?.cards[card.id]
          // 占用照记、挂着的手动 /compact 边界按没压成撤掉（同上面的 `Stream not found.` 收尾）。
          const runEnd = settleRunEndForCard({
            cardId: card.id,
            messages: liveCard?.messages ?? [],
            provider: card.provider,
            isAutoCompactRun: false,
            boundary: { stopped: true },
            durationMessage: consumeRunDurationMessage(runStartedAtRef.current, card.id),
          })
          const actions: IdeAction[] = [
            {
              type: 'settleStreamActivities',
              columnId,
              cardId: card.id,
            },
            {
              type: 'appendMessages',
              columnId,
              cardId: card.id,
              messages: [createMessage('system', message, hint ? { errorHint: hint } : undefined)],
            },
            {
              type: 'updateCard',
              columnId,
              cardId: card.id,
              patch: { status: 'error', streamId: undefined, backgroundWorkPending: false },
            },
          ]
          if (runEnd.durationMessage) {
            actions.push({
              type: 'appendMessages',
              columnId,
              cardId: card.id,
              messages: [runEnd.durationMessage],
            })
          }

          if (runEnd.updates.length > 0) {
            actions.unshift({
              type: 'upsertMessages',
              columnId,
              cardId: card.id,
              messages: runEnd.updates,
            })
          }

          // 报错的卡同样再也不会自己广播完成。等它的人靠兜底超时能醒，但那要白
          // 等最多一小时，而"这一轮已经结束"此刻就是既成事实。
          actions.push(...buildWakeTimerTargetReleaseActions(card.id, { forceRelease: true }))
          persistAfterActions(actions, applyActions(actions))
          dispatchNextQueuedSend(columnId, card.id)
          flushReadyWakeTimersRef.current?.()
        },
      })

      activeStreamsRef.current.set(card.id, {
        cardId: card.id,
        streamId: card.streamId,
        provider: card.provider,
        source,
      })
    },
    [
      startReflection,
      startNextRepeatLoopRound,
      applyAction,
      applyActions,
      buildWakeTimerTargetReleaseActions,
      clearCodexWait,
      clearRecoveryResumedTimer,
      clearRecoveryStatusForNewStream,
      clearRecoveryStatusIfAllowed,
      clearStopCompletionFallbackTimer,
      dispatchNextQueuedSend,
      enqueueAssistantDelta,
      enqueueActivityMessage,
      ensureAssistantMessage,
      forceResetRecoveryStatus,
      flushBufferedActivitiesForCard,
      flushBufferedAssistantDeltaForCard,
      getColumn,
      markRecoveryFailed,
      markRecoveryReconnecting,
      markRecoveryResumedIfActive,
      openTextEditorTab,
      cancelFallbackRetry,
      scheduleFallbackRetry,
      persistAfterAction,
      persistAfterActions,
      requestStopForCard,
      scheduleAllAgentsDoneSound,
      scheduleWorkspaceDoneSound,
      scheduleStableWakeTimerCompletion,
      updateRecoveryStatus,
    ],
  )

  const clearTransientRuntimeState = useCallback(() => {
    activeStreamsRef.current.forEach((stream) => {
      stream.source.close()
    })
    activeStreamsRef.current.clear()
    waitRecoveryRef.current.clear()
    setCodexWaits(new Map())
    runStartedAtRef.current.clear()
    queuedSendRequestsRef.current.clear()
    queuedSendEdits.current.clear()
    setQueuedSendSummaries(new Map())
    queueFollowUpDuringStreamRef.current.clear()
    pendingAskUserDuringStreamRef.current.clear()
    stopCompletionFallbackTimersRef.current.forEach(({ timer }) => window.clearTimeout(timer))
    stopCompletionFallbackTimersRef.current.clear()
    wakeTimerCompletionTimersRef.current.forEach((timer) => window.clearTimeout(timer))
    wakeTimerCompletionTimersRef.current.clear()
    pendingTurnStartsRef.current.clear()
    confidentCloseTimersRef.current.forEach((timer) => window.clearTimeout(timer))
    confidentCloseTimersRef.current.clear()
    if (allAgentsDoneSoundTimerRef.current !== null) {
      window.clearTimeout(allAgentsDoneSoundTimerRef.current)
      allAgentsDoneSoundTimerRef.current = null
    }
    workspaceDoneSoundTimersRef.current.forEach((timer) => window.clearTimeout(timer))
    workspaceDoneSoundTimersRef.current.clear()
    if (streamRenderFlushHandleRef.current !== null) {
      window.clearTimeout(streamRenderFlushHandleRef.current)
      streamRenderFlushHandleRef.current = null
    }
    streamRenderInteractionDeferralStartedAtRef.current = null
    deltaBufferRef.current.clear()
    activityBufferRef.current.clear()
    streamRenderCycleColumnIdsRef.current.length = 0
    stoppedRunReasonRef.current.clear()
    streamRetryCountRef.current.clear()
    transientRetryStreakRef.current.clear()
    streamRecoveryRetrySchedulerRef.current.clear()
    resumeSessionLoopCountRef.current.clear()
    streamRecoveryTurnRef.current.clear()
    localRecoveryStatsRef.current.clear()
  }, [])

  const attachStreamsForState = useCallback((state: AppState) => {
    for (const column of state.columns) {
      for (const card of getOrderedColumnCards(column)) {
        if (card.status === 'streaming' && card.streamId) {
          attachStream(column.id, card)
        }
      }
    }
  }, [attachStream])

  // Claude keepalive: a pooled CLI process woke itself between turns (a
  // background task finished and re-invoked the agent). The server wrapped the
  // new turn in a fresh stream — attach the owning card so the unsolicited
  // report renders exactly like a normal streamed reply.
  useEffect(() => {
    return subscribeUnsolicitedStreams(({ cardId, streamId, sessionId, agentStatus }) => {
      for (const column of appStateRef.current.columns) {
        const card = column.cards[cardId]
        if (!card) {
          continue
        }

        if (agentStatus) {
          const next = applyClaudeAgentStatusPush(card, { cardId, streamId, sessionId: sessionId ?? null, agentStatus })
          if (next !== card) {
            const action: IdeAction = { type: 'updateCard', columnId: column.id, cardId, patch: { messages: next.messages } }
            persistAfterAction(action.type, applyAction(action))
            for (const hit of detectWorkflowCatastrophicFailure(card, next)) {
              const key = `${cardId}:${hit.threadId}`
              if (workflowFailureWakesSentRef.current.has(key)) continue
              workflowFailureWakesSentRef.current.add(key)
              // 父卡正在答别的就排到这轮之后，绝不打断它。
              void sendMessageRef.current?.(
                column.id,
                cardId,
                buildWorkflowFailureWakePrompt(hit, appStateRef.current.settings.language),
                [],
                { origin: 'workflow-failure-wake', mode: card.status === 'streaming' ? 'defer' : 'auto' },
              )
            }
          }
          return
        }

        if (card.status === 'streaming' && card.streamId) {
          // The card already has a live stream (the user just sent a follow-up
          // in parallel); that request supersedes the unsolicited turn.
          return
        }

        const action: IdeAction = {
          type: 'updateCard',
          columnId: column.id,
          cardId,
          patch: { status: 'streaming', streamId },
        }
        persistAfterAction(action.type, applyAction(action))

        const liveCard = getColumn(column.id)?.cards[cardId]
        if (liveCard && liveCard.streamId === streamId) {
          attachStream(column.id, liveCard)
        }
        return
      }

      // The card is gone (closed/deleted): stop the orphaned stream so the
      // pooled process is not left running an unobserved turn.
      if (!agentStatus) void stopChat(streamId, 'orphan-unsolicited').catch(() => undefined)
    })
  }, [applyAction, attachStream, getColumn, persistAfterAction])

  // 超管权限 MCP 的写命令执行器。与手机监工同一条规矩：绝不自己另写一条捷径，
  // "移到某道"必须经 automationBoardActions.moveItem，这样中断/执行语义仍然由
  // resolveAutomationBoardTransition 决定，模型无法绕过它。
  //
  // 命令只带 columnId 不带 boardCardId：目标看板是 state 的事实，模型既不该
  // 也无法知道 —— 这里按"该卡已在哪张看板里"解析，没有就落到本列第一张看板。
  useEffect(() => {
    return subscribeWorkspaceAdminCommands((command) => {
      const owner = appStateRef.current.columns.find((column) => column.id === command.columnId)
      if (!owner) {
        return
      }

      switch (command.type) {
        case 'admin-move-session-to-lane': {
          const boardCards = Object.values(owner.cards).filter((card) =>
            Boolean(getAutomationBoard(card)),
          )
          const owning = boardCards.find((card) =>
            getAutomationBoard(card)?.items.some((item) => item.cardId === command.cardId),
          )
          const board = owning ?? boardCards[0]
          if (!board) {
            return
          }

          if (owning) {
            automationBoardActions.moveItem(owner.id, board.id, command.cardId, command.lane)
            return
          }

          // 目标还是个普通 tab：把它吸收进看板，语义与用户把 tab 拖进泳道相同。
          const pane = findPaneForTab(owner.layout, command.cardId)
          if (pane) {
            automationBoardActions.absorbTab(
              owner.id,
              board.id,
              { columnId: owner.id, paneId: pane.id, tabId: command.cardId },
              command.lane,
            )
          }
          return
        }
        case 'admin-create-session': {
          const board = Object.values(owner.cards).find((card) => Boolean(getAutomationBoard(card)))
          if (board) {
            automationBoardActions.createItem(
              owner.id,
              board.id,
              command.lane,
              command.requirement,
              undefined,
              { provider: command.provider, model: command.model, adminAccess: false, spawnedByAgent: true, parentCardId: owner.id },
            )
            return
          }

          // 本列还没有看板卡就落成普通 tab 会话，走用户点「＋」新建 tab 的同一条路径。
          // 这条降级不是可选项：超管报"我没有新建会话的工具"的现场恰恰是空工作区
          // （一张卡都没有，因此也没有看板卡），在那里失败等于这个工具白加。
          const cardId = crypto.randomUUID()
          const addTab: IdeAction = {
            type: 'addTab',
            columnId: owner.id,
            paneId: getFirstPane(owner.layout).id,
            cardId,
            // 默认开关是用户新建的授权种子，不能让 MCP 自建会话扩散权限。
            // 见 default-admin-access 与 workspace-admin-create-session SPEC。
            adminAccess: false,
            provider: command.provider,
            model: command.model,
            spawnedByAgent: true,
          }
          persistAfterAction(addTab.type, applyAction(addTab))

          // lane 在这条路径上表达的是"要不要立刻开跑"：running 直接把需求当第一条
          // 消息发出去，standby 只把它存进草稿等用户/超管之后再启动。
          if (command.lane === 'running') {
            void sendMessageRef.current?.(owner.id, cardId, command.requirement, [])
            return
          }

          const draft: IdeAction = {
            type: 'setCardDraft',
            columnId: owner.id,
            cardId,
            draft: command.requirement,
          }
          persistAfterAction(draft.type, applyAction(draft))
          return
        }
        case 'admin-send-session-message':
          automationBoardActions.sendToItem(owner.id, command.cardId, command.message)
          return
        case 'admin-set-session-wake-timer':
          automationBoardActions.patchItemCard(owner.id, command.cardId, {
            wakeTimerActive: true,
            // 这个开关是 Agent 替用户拧的，必须留下来源标记，否则批次释放后它永远
            // 不会关回去，那张卡从此把每一条普通消息都吞进待唤醒队列 —— 包括超管
            // 自己随后发过去的"鞭策"（sendToItem 走的是 origin: 'user'）。
            ...(owner.cards[command.cardId]?.wakeTimerActive === true
              ? {}
              : { wakeTimerAutoActivated: true }),
            wakeTimerMode: command.mode,
            ...(typeof command.durationMinutes === 'number'
              ? { wakeTimerDurationMinutes: command.durationMinutes }
              : {}),
            // 点名 = 写名单；没点名 = 按 mode 走，并把旧名单清掉 —— 名单非空时会
            // 压过 mode（armWakeTimerBatch），不清等于这次 mode 白设。
            wakeTimerTargetCardIds: command.targetCardIds?.filter((id) => id !== command.cardId) ?? [],
          })
          return
        case 'admin-await-sessions': {
          // 显式名单可以跨工作区（超管能点名任意一列的会话）；省略名单时仍只等
          // 调用者自己那一列 —— 与 MCP 侧 validateAwaitTargets 的口径一致。
          const candidateCards = command.targetCardIds.length > 0
            ? appStateRef.current.columns.flatMap((column) => Object.values(column.cards))
            : Object.values(owner.cards)
          const resolved = resolveSupervisorWakeTargets({
            ownerCardId: command.cardId,
            requestedTargetIds: command.targetCardIds,
            cards: candidateCards.map((entry) => ({
              id: entry.id,
              status: entry.status,
              isAgent: !MODEL_PICKER_HIDDEN_TOOL_MODELS.has(entry.model),
              hasPendingWakeBatch: (entry.wakeTimerQueuedSends?.length ?? 0) > 0,
              backgroundWorkPending: isWakeTimerPeerBackgroundBusy(entry),
              pendingWakeTargetIds: entry.wakeTimerPendingTargetIds,
            })),
          })

          if (!resolved.ok) {
            // 没有可等的会话时挂一个空名单批次，等于本轮一结束就自唤醒。与其留下
            // 那个 0 秒等待，不如当场把 note 送回去：超管醒来调一次 list_sessions
            // 就会看到工作区是空的，自己知道该派活。
            void sendMessageRef.current?.(owner.id, command.cardId, command.note, [])
            return
          }

          enqueueWakeTimerSend(
            owner.id,
            command.cardId,
            { id: crypto.randomUUID(), prompt: command.note, attachments: [] },
            {
              explicitTargets: {
                targetIds: resolved.targetIds,
                timeoutMinutes: command.timeoutMinutes,
              },
            },
          )
          return
        }
        default:
          return
      }
    })
  }, [applyAction, automationBoardActions, enqueueWakeTimerSend, persistAfterAction])

  // 实时工作区镜像：节流推给主进程供超管 MCP 读取。签名比对确保只有对模型有
  // 意义的变化才跨 IPC —— 单条消息的流式增长不刷新签名，否则每个 delta 都会
  // 推一次几十 KB 的载荷（AGENTS.md pitfall 258）。
  const workspaceMirrorSignaturesRef = useRef(new Map<string, string>())
  useEffect(() => {
    const publishAll = () => {
      const state = appStateRef.current
      const liveColumnIds = new Set<string>()

      for (const column of state.columns) {
        const mirror = buildWorkspaceSessionMirror({
          column,
          generatedAt: new Date().toISOString(),
        })

        liveColumnIds.add(column.id)
        const signature = getWorkspaceSessionMirrorSignature(mirror)
        if (workspaceMirrorSignaturesRef.current.get(column.id) === signature) {
          continue
        }

        workspaceMirrorSignaturesRef.current.set(column.id, signature)
        publishWorkspaceSessionMirror(mirror)
      }

      for (const columnId of [...workspaceMirrorSignaturesRef.current.keys()]) {
        if (!liveColumnIds.has(columnId)) {
          workspaceMirrorSignaturesRef.current.delete(columnId)
          forgetWorkspaceSessionMirror(columnId)
        }
      }
    }

    publishAll()
    const timer = window.setInterval(publishAll, workspaceSessionMirrorPublishIntervalMs)
    return () => window.clearInterval(timer)
  }, [])

  // 手机监工的写命令执行器：与电脑端共用同一批 handler，保证行为一致
  //（模型切换的 session 作废在 selectCardModel reducer，发送的 session
  // 续传在 sendMessage 内部 —— 这里绝不自己另写一条捷径）。
  useEffect(() => {
    return subscribeRemoteCommands((command) => {
      const findColumnIdForCard = (cardId: string) =>
        appStateRef.current.columns.find((column) => Boolean(column.cards[cardId]))?.id

      switch (command.type) {
        case 'send-message': {
          const columnId = findColumnIdForCard(command.cardId)
          if (columnId) {
            void sendMessageRef.current?.(columnId, command.cardId, command.prompt, command.attachments ?? [], {
              sendSource: 'remote-monitor',
            })
          }
          return
        }
        case 'stop-stream': {
          void requestStopForCard(command.cardId, 'manual')
          return
        }
        case 'add-tab': {
          const column = appStateRef.current.columns.find((entry) => entry.id === command.columnId)
          if (column) {
            // cardId 只有派发链接会带：服务端先生成并登记归属，这里必须原样用它建卡。
            // 立即落盘是因为远程页面的快照读的是落盘态，晚一拍对方就看不到刚建的会话。
            // 同一个判据给卡打上「对方开的」标记；手机监工是主机自己，不带 cardId，也就不标。
            persistAfterAction(
              'addTab',
              applyAction({
                type: 'addTab',
                columnId: column.id,
                paneId: getFirstPane(column.layout).id,
                ...(command.cardId ? { cardId: command.cardId, remoteDispatched: true } : {}),
                // 对方这台设备上次用过的模型/档位（服务端已校验）。空串模型 = provider 默认，
                // 只给 provider，让 reducer 按设置解析默认模型。
                ...(command.provider ? { provider: command.provider } : {}),
                ...(command.provider && command.model ? { model: command.model } : {}),
                ...(command.provider && command.reasoningEffort
                  ? { reasoningEffort: command.reasoningEffort }
                  : {}),
              }),
            )
          }
          return
        }
        case 'close-tab': {
          // 对方关掉了自己开的会话：主机这边跟着关，不再问一遍（确认是防主机误关，这次是对方本人要关）。
          // 范围由服务端把关（只放行那条链接自己开的卡）；这里再认一次标记，全权链接也碰不到主机自己的 tab。
          const column = appStateRef.current.columns.find((entry) => Boolean(entry.cards[command.cardId]))
          const pane = column ? findPaneForTab(column.layout, command.cardId) : null
          // 对方已自行关掉：若主机的关闭确认框还开着这张卡，顺手撤掉，免得点确认变成空操作。
          setRemoteCloseConfirmTargets(current => current.flatMap(group => {
            const cardIds = group.cardIds.filter(id => id !== command.cardId)
            return cardIds.length ? [{ ...group, cardIds }] : []
          }))
          // byOwner = 主机本人在手机监工上点了 ×（服务端按全权令牌盖的戳），主机自己的会话也照关。
          if (column && pane && (command.byOwner === true || column.cards[command.cardId]?.remoteDispatched === true)) {
            void closeTabRef.current(column.id, pane.id, command.cardId, { remoteCloseConfirmed: true })
          }
          return
        }
        case 'set-card-model': {
          const columnId = findColumnIdForCard(command.cardId)
          if (columnId) {
            changeCardModelSelection(columnId, command.cardId, command.provider, command.model)
          }
          return
        }
        case 'set-card-reasoning-effort': {
          const columnId = findColumnIdForCard(command.cardId)
          if (columnId) {
            changeCardReasoningEffort(columnId, command.cardId, command.reasoningEffort)
          }
          return
        }
      }
    })
  }, [applyAction, changeCardModelSelection, changeCardReasoningEffort, persistAfterAction, requestStopForCard])

  const hydrate = useCallback(async () => {
    clearTransientRuntimeState()
    const requestId = hydrateRequestIdRef.current + 1
    hydrateRequestIdRef.current = requestId

    try {
      const { state, recovery, providersPromise } = await startInitialAppLoad({ fetchState, fetchProviders })

      if (hydrateRequestIdRef.current !== requestId) {
        return
      }

      commitLoadedState(state, recovery)

      void providersPromise.then((nextProviders) => {
        if (hydrateRequestIdRef.current !== requestId) {
          return
        }

        if (nextProviders) {
          setProviders(nextProviders)
        } else {
          void syncProviderStatuses()
        }
      })

      if (!recovery.startup && !recovery.recentCrash) {
        attachStreamsForState(state)
      }
    } catch (error) {
      setOnboardingCandidate(false)
      setLoadError(error)
      setLoadStatus('error')
      setSaveStatus('error')
      setStartupRecovery(null)
      setRecentCrashRecovery(null)
      setInterruptedSessionRecovery(null)
      setStateRecoveryError(null)
      setRecentCrashActionError(null)
      setInterruptedSessionActionError(null)
    }
  }, [attachStreamsForState, clearTransientRuntimeState, commitLoadedState, syncProviderStatuses])

  useEffect(() => {
    hydrateRef.current = hydrate
  }, [hydrate])

  useEffect(() => {
    void hydrateRef.current?.()
    const activeStreams = activeStreamsRef.current
    const retryCounts = streamRetryCountRef.current
    const resumeSessionLoopCounts = resumeSessionLoopCountRef.current
    const streamRecoveryTurns = streamRecoveryTurnRef.current
    const deltaBuffer = deltaBufferRef.current
    const activityBuffer = activityBufferRef.current
    const streamRenderCycleColumnIds = streamRenderCycleColumnIdsRef.current

    return () => {
      activeStreams.forEach((stream) => {
        stream.source.close()
      })
      activeStreams.clear()
      if (streamRenderFlushHandleRef.current !== null) {
        window.clearTimeout(streamRenderFlushHandleRef.current)
        streamRenderFlushHandleRef.current = null
      }
      streamRenderInteractionDeferralStartedAtRef.current = null
      deltaBuffer.clear()
      activityBuffer.clear()
      streamRenderCycleColumnIds.length = 0
      retryCounts.clear()
      resumeSessionLoopCounts.clear()
      streamRecoveryTurns.clear()
    }
  }, [])

  // Chromium reads the accessibility switches before the app is ready, so this
  // only records the choice for the next launch. Gated on a successful load:
  // the pre-hydration reducer default is always `false`, and writing that would
  // clear a genuinely enabled sidecar if startup failed before hydration.
  useEffect(() => {
    if (loadStatus !== 'ready') {
      return
    }
    void syncAccessibilitySupport(appState.settings.accessibilitySupportEnabled).catch(
      () => undefined,
    )
  }, [appState.settings.accessibilitySupportEnabled, loadStatus])

  useEffect(() => {
    setResolvedTheme(getResolvedAppTheme(appState.settings.theme, appState.settings.customThemeBase))

    if (appState.settings.theme !== 'system') {
      return
    }

    return subscribeToSystemThemeChange(() => {
      setResolvedTheme(getResolvedAppTheme('system'))
    })
  }, [appState.settings.theme, appState.settings.customThemeBase])

  useEffect(() => {
    const root = document.documentElement
    const fontFamily = resolveAppFontFamilyCss(appState.settings.fontFamily)
    root.lang = appState.settings.language
    root.dataset.theme = resolvedTheme
    root.style.fontFamily = fontFamily
    root.style.setProperty('--BaseStyles-fontFamily', fontFamily)
    root.style.setProperty('--ui-font-scale', appState.settings.fontScale.toFixed(2))
    root.style.setProperty('--ui-line-height-scale', appState.settings.lineHeightScale.toFixed(2))
  }, [
    appState.settings.fontFamily,
    appState.settings.fontScale,
    appState.settings.language,
    appState.settings.lineHeightScale,
    resolvedTheme,
  ])

  useEffect(() => {
    const root = document.documentElement
    const surfaceTokens =
      appState.settings.theme === 'custom'
        ? createThemeSurfaceTokens(appState.settings.customBaseColor)
        : null

    if (!surfaceTokens) {
      return
    }

    for (const [property, value] of Object.entries(surfaceTokens)) {
      root.style.setProperty(property, value)
    }

    return () => {
      for (const property of Object.keys(surfaceTokens)) {
        root.style.removeProperty(property)
      }
    }
  }, [appState.settings.customBaseColor, appState.settings.theme])

  // Surface tokens run before accent tokens so the accent-specific border and
  // highlight values remain authoritative when both custom controls are set.
  useEffect(() => {
    const root = document.documentElement
    const accentTokens =
      appState.settings.theme === 'custom'
        ? createThemeAccentTokens(appState.settings.accentColor, resolvedTheme)
        : null

    if (!accentTokens) {
      return
    }

    for (const [property, value] of Object.entries(accentTokens)) {
      root.style.setProperty(property, value)
    }

    return () => {
      for (const property of Object.keys(accentTokens)) {
        root.style.removeProperty(property)
      }
    }
  }, [appState.settings.accentColor, appState.settings.theme, resolvedTheme])

  useEffect(() => {
    const root = document.documentElement
    const zoomFactor = appState.settings.uiScale.toFixed(2)
    const nativeZoomSetter =
      typeof window !== 'undefined' ? window.electronAPI?.setUiZoomFactor : undefined
    const nativeZoomSupported = typeof nativeZoomSetter === 'function'

    root.style.setProperty('--ui-scale', zoomFactor)
    root.style.setProperty('--ui-scale-font-factor', nativeZoomSupported ? '1.00' : zoomFactor)

    if (nativeZoomSupported) {
      void nativeZoomSetter(appState.settings.uiScale).catch(() => undefined)
    }
  }, [appState.settings.uiScale])

  useEffect(() => {
    // Mounted editor cards pick this up through the settings bridge.
    publishTextEditorSettings(appState.settings.editor)
  }, [appState.settings.editor])

  useEffect(
    () =>
      registerTextEditorSettingsPatchHandler((patch) => {
        applyAction({
          type: 'updateSettings',
          patch: { editor: { ...appStateRef.current.settings.editor, ...patch } },
        })
      }),
    [applyAction],
  )

  // Settings keeps the board mounted. ResizeObserver + rAF left the old
  // draft height visible for a frame (158px instead of 211px after a line
  // spacing change). Refresh on reveal, never on the keystroke path.
  const previousTopTab = useRef(activeTab)
  useLayoutEffect(() => {
    const returning = previousTopTab.current !== 'ambience' && activeTab === 'ambience'
    previousTopTab.current = activeTab
    if (!returning) return
    const board = document.getElementById('app-panel-ambience')
    if (board) refreshBoardComposers(board)
  }, [activeTab])

  useEffect(() => {
    if (activeTab === 'ambience') {
      return
    }

    const handleKeyDown = (event: KeyboardEvent) => {
      if (
        event.key === 'Escape' &&
        !isInteractiveEscapeTarget(event.target) &&
        !isInteractiveEscapeTarget(document.activeElement)
      ) {
        setActiveTopTab('ambience')
      }
    }

    window.addEventListener('keydown', handleKeyDown)

    return () => {
      window.removeEventListener('keydown', handleKeyDown)
    }
  }, [activeTab, setActiveTopTab])

  useEffect(() => {
    if (activeTab !== 'ambience') {
      return
    }

    const actions: IdeAction[] = []

    for (const column of appState.columns) {
      // 症状: 收起到顶栏的列，跑完的蓝点会立刻自己消失，用户永远看不到"有新结果"。
      // 根因: 自动已读把"每个 pane 的活动 tab"当成用户正看着它，可停靠列整棵
      //       layout 根本没渲染 —— 它唯一的可见代表是顶栏那个 chip。
      // 被否决的替代: 在 pane-read-state 里判 docked —— 那个模块只认 layout，
      //       不该知道列级的停靠状态；可见性判断留在调用点才是它的语义。
      //       判据与流结束时的 unread 计算共用 isColumnVisibleOnBoard，不许各写一份。
      if (!isColumnVisibleOnBoard(column, true)) {
        continue
      }

      for (const cardId of getAutoReadCardIdsForVisiblePanes(column.layout, column.cards, true)) {
        actions.push({
          type: 'updateCard',
          columnId: column.id,
          cardId,
          patch: { unread: false },
        })
      }
    }

    if (actions.length > 0) {
      persistAfterActions(actions, applyActions(actions))
    }
  }, [activeTab, appState.columns, applyActions, persistAfterActions])

  useEffect(() => {
    if (!onboardingCandidate || onboardingInitialized || loadStatus !== 'ready') {
      return
    }

    try {
      if (window.localStorage.getItem(onboardingStorageKey) === 'done') {
        setOnboardingInitialized(true)
        return
      }
    } catch {
      // Ignore local storage read failures and keep the guide available.
    }

    let cancelled = false

    const prepare = async () => {
      setOnboardingStatusPending(true)

      try {
        const [nextStatus, nextSetupStatus] = await Promise.all([fetchOnboardingStatus(), fetchSetupStatus()])

        if (cancelled) {
          return
        }

        setOnboardingStatus(nextStatus)
        setSetupStatus(nextSetupStatus)
        setSetupReadFailed(false)
        setOnboardingOpen(true)
      } catch {
        if (!cancelled) {
          setSetupReadFailed(true)
          setOnboardingOpen(true)
        }
      } finally {
        if (!cancelled) {
          setOnboardingStatusPending(false)
          setOnboardingInitialized(true)
        }
      }
    }

    void prepare()

    return () => {
      cancelled = true
    }
  }, [loadStatus, onboardingCandidate, onboardingInitialized])

  // Keep the install button busy through the provider probe. The script can succeed
  // even if an optional tool was skipped, or fail after the requested tool was installed.
  const checkSetupResult = useCallback(async (status: SetupStatus) => {
    if (status.state !== 'success' && status.state !== 'error') return
    await syncProviderStatuses()
    try {
      await loadOnboarding()
    } catch {
      // A failed re-read after a successful install must say the status is unreadable,
      // not report the stale pre-install environment as missing tools.
      if (status.state === 'success') setSetupReadFailed(true)
    }
  }, [loadOnboarding, syncProviderStatuses])

  // Starting setup returns immediately. Keep watching even when the dialog closes.
  // Serialize reads so a slow running response cannot overwrite a terminal result.
  useEffect(() => {
    if (setupStatus?.state !== 'running' || setupReadFailed) return
    let cancelled = false
    let timer: number
    let failures = 0
    const poll = async () => {
      try {
        const next = await fetchSetupStatus()
        if (cancelled) return
        setSetupStatus(next)
        setSetupReadFailed(false)
        await checkSetupResult(next)
        if (cancelled) return
        failures = 0
        if (next.state !== 'running') return
      } catch {
        if (cancelled) return
        if (++failures >= 3) {
          setSetupReadFailed(true)
          return
        }
      }
      timer = window.setTimeout(poll, 1500)
    }
    void poll()
    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  }, [checkSetupResult, setupStatus?.state, setupReadFailed])

  useEffect(() => {
    if (!settingsOpen) return
    void loadSetup()
  }, [loadSetup, settingsOpen])

  const detectCodexManagementPolicy = useCallback(async () => {
    setCodexManagementPolicyPending(true)
    try {
      setCodexManagementPolicy(await fetchCodexManagementPolicy())
    } catch (error) {
      setCodexManagementPolicy({
        supported: false,
        allowedSandboxModes: [],
        allowedApprovalPolicies: [],
        effectiveSandboxMode: appStateRef.current.settings.agentOutsideWorkspaceWriteEnabled
          ? 'danger-full-access'
          : 'workspace-write',
        message: error instanceof Error ? error.message : String(error),
      })
    } finally {
      setCodexManagementPolicyPending(false)
    }
  }, [])

  useEffect(() => {
    if (settingsOpen) {
      void detectCodexManagementPolicy()
    }
  }, [detectCodexManagementPolicy, settingsOpen])

  useEffect(() => {
    if (setupStatus?.state === 'success') {
      void fetchCliCompatStatus()
        .then((status) => setCliCompatStatus(status))
        .catch(() => undefined)
      setCliCompatRefreshSignal((current) => current + 1)
    }
  }, [setupStatus?.state])


  const handleLocalSlashCommand = useCallback(
    async (columnId: string, card: ChatCard, parsed: ParsedSlashCommand) => {
      const column = getColumn(columnId)
      if (!column) {
        return false
      }

      const providerStatus = card.agentEngine ? undefined : providerByName[card.provider] as ProviderStatus | undefined
      const language = appStateRef.current.settings.language
      const languageText = getLocaleText(language)
      const currentModel =
        normalizeModel(
          card.provider,
          card.model || appStateRef.current.settings.requestModels[card.provider],
        ) || languageText.statusProviderDefaultModel
      const currentReasoning = normalizeReasoningEffort(card.provider, card.reasoningEffort)
      const thinkingDepthLabel = language === 'en' ? 'Thinking depth' : '思考深度'

      switch (parsed.name) {
        case 'help': {
          appendCardLogs(
            columnId,
            card.id,
            card.provider,
            formatLocalSlashHelp(card.provider, language),
          )
          return true
        }
        case 'status': {
          const lines = [
            `${languageText.statusProvider}: ${getProviderLabel(language, card.provider)}`,
            `${languageText.statusModel}: ${currentModel}`,
            `${thinkingDepthLabel}: ${getReasoningLabel(card.provider, currentReasoning, language)} (${currentReasoning})`,
            `${languageText.statusWorkspace}: ${column.workspacePath || languageText.statusWorkspaceUnset}`,
            `${languageText.statusSession}: ${card.sessionId ?? languageText.statusSessionPending}`,
            `${languageText.statusCli}: ${card.agentEngine ? 'Pi' : providerStatus?.available ? (providerStatus.command ?? languageText.statusCliAvailable) : languageText.statusCliUnavailable}`,
          ]

          if (!card.agentEngine && card.provider === 'codex') {
            lines.push(`${languageText.statusSlashMode}: ${languageText.codexSlashMode}`)
          } else if (!card.agentEngine && card.provider === 'claude') {
            lines.push(`${languageText.statusSlashMode}: ${languageText.claudeSlashMode}`)
          }

          appendCardLogs(columnId, card.id, card.provider, lines.join('\n'))
          return true
        }
        case 'agent':
        case 'subagents': {
          if (card.provider !== 'codex' || parsed.args) {
            return false
          }

          const snapshotId = `agent-status-snapshot:${crypto.randomUUID()}`
          const message = createStructuredActivityMessage(
            'codex',
            `local-agent-status:${card.id}`,
            createCodexAgentStatusSnapshotActivity(card.messages, snapshotId),
          )
          const action: IdeAction = {
            type: 'appendMessages',
            columnId,
            cardId: card.id,
            messages: [message],
          }
          persistAfterAction(action.type, applyAction(action))
          return true
        }
        case 'model': {
          const settings = appStateRef.current.settings
          const availableModelOptions = getModelOptions(card.provider).filter(
            (option) => isModelPickerOptionVisible(option) && isQuickToolModelEnabled(settings, option.model),
          )

          if (!parsed.args) {
            const availableModels = availableModelOptions
              .map((option) =>
                option.model
                  ? `- ${option.label}: ${option.model}`
                  : language === 'en'
                    ? `- ${option.label}: configured default (${appStateRef.current.settings.requestModels[card.provider]})`
                    : `- ${option.label}: 已配置默认值（${appStateRef.current.settings.requestModels[card.provider]}）`,
              )
              .join('\n')

            appendCardLogs(
              columnId,
              card.id,
              card.provider,
              [`${languageText.currentModel}: ${currentModel}`, languageText.modelCommandUsage, availableModels].join(
                '\n\n',
              ),
            )
            return true
          }

          // 内置列表只有我们维护的几个官方模型，而多数用户接的是中转站，模型名由服务商决定。
          // 白名单没命中就拒绝，会让服务商不上架这几个模型的用户彻底无路可走（2026-08-14
          // 用户的两名同事正是卡在硬编码默认的 gpt-5.6-sol 上）。形状合法就放行，是否存在
          // 交给服务商回答——现在那条错误也会被翻译成人话。
          const resolvedModelInput = resolveSlashModelInput(card.provider, parsed.args)
          if (
            resolvedModelInput === null ||
            (!resolvedModelInput.custom && !isQuickToolModelEnabled(settings, resolvedModelInput.model))
          ) {
            appendCardLogs(
              columnId,
              card.id,
              card.provider,
              languageText.unknownModel(parsed.args),
            )
            return true
          }

          const nextModel = resolvedModelInput.model
          if (resolvedModelInput.custom) {
            appendCardLogs(columnId, card.id, card.provider, languageText.customModelApplied(nextModel))
          }

          const nextModelLabel =
            availableModelOptions.find((option) => option.model === nextModel)?.label ?? nextModel

          const actions: IdeAction[] = [
            {
              type: 'selectCardModel',
              columnId,
              cardId: card.id,
              provider: card.provider,
              model: nextModel,
            },
            {
              type: 'appendMessages',
              columnId,
              cardId: card.id,
              messages: createLogMessages(card.provider, languageText.switchedModel(nextModelLabel)),
            },
          ]
          persistAfterActions(actions, applyActions(actions))
          return true
        }
        case 'clear':
        case 'new': {
          await closeStream(card.id, true)
          clearQueuedSends(card.id)
          const action: IdeAction = {
            type: 'resetCardConversation',
            columnId,
            cardId: card.id,
          }
          persistAfterAction(action.type, applyAction(action))
          return true
        }
        default:
          return false
      }
    },
    [appendCardLogs, applyAction, applyActions, clearQueuedSends, closeStream, getColumn, persistAfterAction, persistAfterActions, providerByName],
  )

  const sendMessage = async (
    columnId: string,
    cardId: string,
    prompt: string,
    attachments: ImageAttachment[],
    options: SendMessageOptions = {},
  ) => {
    const column = getColumn(columnId)
    const card = column?.cards[cardId]

    if (!column || !card || !column.workspacePath.trim()) {
      return
    }

    // 反思跳过异步会话探测，同步占用卡片前复核按钮对应的回合，避免连点变成排队追问。
    if (options.manualReflectionTailId && (
      card.messages.at(-1)?.id !== options.manualReflectionTailId ||
      queuedSendRequestsRef.current.get(cardId)?.length ||
      !planReflection(card, appStateRef.current.settings, !!findPaneForTab(column.layout, cardId), 'manual')
        .some(rule => rule.id === options.quickMessageId && rule.prompt === prompt && rule.name === options.quickMessageName)
    )) return
    const providerStatus = card.agentEngine ? undefined : providerByName[card.provider] as ProviderStatus | undefined
    const resolvedModel = normalizeModel(
      card.provider,
      card.model || appStateRef.current.settings.requestModels[card.provider],
    )
    const resolvedReasoningEffort = normalizeReasoningEffort(card.provider, card.reasoningEffort)
    const parsedSlashCommand = parseSlashCommandInput(prompt)

    // 普通消息也 await 一次空检查，会让清空草稿的重绘插到发送前。
    // 2026-12-15 同页对照：点击到请求 149–196ms → 6–7ms。只等真正的命令。
    if (
      parsedSlashCommand &&
      !options.skipLocalSlashCommands &&
      attachments.length === 0 &&
      (await handleLocalSlashCommand(columnId, card, parsedSlashCommand))
    ) {
      return
    }

    if (options.isCurrentAutoUrge?.() === false) return
    const sendOrigin = options.origin ?? 'user'
    // 自动自查只数「连续」的：任何别的来源发出的消息都说明有人接手了，计数归零。
    if (sendOrigin !== 'agent-pending-checkin' && card.agentPendingCheckIns !== undefined) {
      const resetAction: IdeAction = {
        type: 'updateCard',
        columnId,
        cardId,
        patch: { agentPendingCheckIns: undefined },
      }
      persistAfterAction(resetAction.type, applyAction(resetAction))
    }
    const answersPendingAskUser =
      card.status === 'streaming' &&
      (
        pendingAskUserDuringStreamRef.current.get(cardId) === true ||
        hasPendingAskUserMessage(card.messages) ||
        hasLatestPendingAskUserMessage(card.messages, prompt)
      )
    const hasSendContent = prompt.trim().length > 0 || attachments.length > 0
    const isEmptyContinuation =
      !hasSendContent &&
      !MODEL_PICKER_HIDDEN_TOOL_MODELS.has(card.model) &&
      canSendEmptyContinuation(card)
    // 空闲卡上的右键发送 = 计划唤醒：用户已经表达了"先别发"，而 FIFO 延后队列
    // 只在有正在跑的回合时才有释放条件。见 wake-timer SPEC「右键发送 → 计划唤醒」。
    const armsWakeTimerFromDeferSend = shouldArmWakeTimerForDeferSend({
      featureEnabled: appStateRef.current.settings.wakeTimerEnabled,
      mode: options.mode,
      origin: sendOrigin,
      cardStatus: card.status,
      isToolCard: MODEL_PICKER_HIDDEN_TOOL_MODELS.has(card.model),
    })
    if (!options.queuedRequest && shouldQueueWakeTimerSend({
      featureEnabled: appStateRef.current.settings.wakeTimerEnabled,
      cardActive: card.wakeTimerActive === true || armsWakeTimerFromDeferSend,
      origin: sendOrigin,
      answersPendingAskUser,
      hasContent: hasSendContent,
      isContinuation: isEmptyContinuation,
    })) {
      const queued = enqueueWakeTimerSend(
        column.id,
        cardId,
        {
          id: crypto.randomUUID(),
          prompt,
          attachments,
          ...(isEmptyContinuation ? { isContinuation: true as const } : {}),
        },
        { activateCard: armsWakeTimerFromDeferSend && card.wakeTimerActive !== true },
      )
      if (queued) {
        return
      }
    }

    // 症状：点「继续」后 0.5~4.6 秒又被停下，得再点一次。输入框放行空继续时卡片还是空闲，
    //   到这里已被自发轮次 / 鞭策 / 唤醒拉成 streaming，空发送若走下面的 streaming 分支，
    //   会把刚起的那一轮当场软中断，并往持久化队列里塞一条空消息（空队列项是 2026-07-26
    //   崩过存档的非法形态）。这次点击本来就没有可继续的东西：整个丢掉，零副作用。
    if (shouldDropEmptyContinuationWhileStreaming({
      cardStatus: card.status,
      hasContent: hasSendContent,
      answersPendingAskUser,
      mode: options.mode,
      origin: sendOrigin,
    })) {
      return
    }

    // 用户亲自发了新消息就是接手了，兜底重试撤销并清零。
    // 必须放在上面几条提前 return（本地斜杠命令、收进待唤醒队列、丢弃空继续）之后：那几条不起
    // 新回合，提前撤销会让报错卡永远停在 error、横幅还挂着到点不会发生的续传时间（2026-11-20 审查）。
    cancelFallbackRetry(cardId, { resetCount: true })
    // A brand-new send clears any previous recovery banner (including failed),
    // otherwise stale "Reconnect failed" can linger on the card after the user
    // retries manually.
    forceResetRecoveryStatus(cardId)

    if (card.status === 'streaming') {
      // 自动压缩还没发出去，卡片就被别的来源拉起了新回合：不抢、也不排队。
      // 用户那条消息还在队首，这一轮收尾时照常发出。
      if (sendOrigin === 'auto-compact') {
        return
      }

      const sendMode = options.mode ?? 'auto'
      const queueForCompletion = () => {
        // 立即发送第一条走 stop → done；如果排回队尾，第二条会抢先发送。
        if (options.queuedRequest) {
          commitQueuedSends(cardId, [options.queuedRequest, ...(queuedSendRequestsRef.current.get(cardId) ?? [])])
        } else {
          enqueueQueuedSend(cardId, { id: crypto.randomUUID(), prompt, attachments })
        }
      }
      const latestUserMessage = [...card.messages].reverse().find((message) => message.role === 'user')
      const shouldAnswerAskUser =
        pendingAskUserDuringStreamRef.current.get(cardId) === true ||
        hasPendingAskUserMessage(card.messages) ||
        hasLatestPendingAskUserMessage(card.messages, prompt)
      const waitsForCompaction = shouldWaitForCompactionBeforeSending(
        latestUserMessage,
        card.provider,
        card.streamId,
      )
      const shouldQueueUntilDone =
        shouldAnswerAskUser ||
        waitsForCompaction ||
        shouldQueueSendToKeepSubagentsAlive({
          mode: sendMode,
          messages: card.messages,
        })
      const asyncAnswer = pendingAskUserDuringStreamRef.current.get(cardId) === 'async'
      if (shouldAnswerAskUser && !asyncAnswer) {
        pendingAskUserDuringStreamRef.current.set(cardId, true)
        queueForCompletion()
        queueMicrotask(() => {
          void requestStopForCard(cardId, 'ask-user-answer')
        })
        if (!stopCompletionFallbackTimersRef.current.has(cardId)) {
          armStopCompletionFallbackTimer(
            cardId,
            () => {
              const liveCard = getColumn(columnId)?.cards[cardId]
              if (!liveCard || liveCard.status !== 'streaming') {
                return
              }
              if (pendingAskUserDuringStreamRef.current.get(cardId) === true) {
                void finalizeStoppedAskUserWithoutServerAck(columnId, cardId)
                return
              }
            },
            250,
          )
        }
        return
      }
      // 症状：2026-11-20 用户——流式中发消息会杀掉会话里在跑的子 agent，要的是「消息立马发、子 agent 别死」。
      // 根因：auto 发送 = 排队 + 软打断，CLI 的 interrupt 会 kill 全部 running 子代理（pitfall #318）。
      // 决策：先把消息直接插进正在跑的回合（真 CLI 探针证实下一个工具边界就被模型看到、子代理存活，
      //   scripts/probe-claude-midturn-message.mjs）；插不进（Codex / 非常驻进程 / 回合恰好收尾）才退回
      //   下面的旧路径。显式「立即发送」(interrupt) 与「延后」(defer) 不走插话。
      if (
        shouldTryMidTurnInject({
          mode: sendMode,
          hasContent: hasSendContent,
          isSlashCommand: Boolean(parsedSlashCommand),
          waitsForCompaction,
        })
      ) {
        const liveStreamId = activeStreamsRef.current.get(cardId)?.streamId ?? card.streamId
        if (
          liveStreamId &&
          (await injectChatMessage(liveStreamId, { prompt, attachments: attachments.slice() }))
        ) {
          if (asyncAnswer && activeStreamsRef.current.get(cardId)?.streamId === liveStreamId &&
              pendingAskUserDuringStreamRef.current.get(cardId) === 'async') {
            pendingAskUserDuringStreamRef.current.delete(cardId)
          }
          const injectActions: IdeAction[] = [
            {
              type: 'appendMessages',
              columnId,
              cardId,
              messages: [createMessage('user', prompt, attachImagesToMessageMeta(attachments))],
            },
          ]
          persistAfterActions(injectActions, applyActions(injectActions))
          return
        }
        // 插话往返期间这一轮可能已经收尾：再按旧路径「排队 + 打断」，排队消息就没人派发了。
        // 卡已不在跑就按空闲卡重新走一遍发送（不会再进这个分支，不会递归）。
        if (getColumn(columnId)?.cards[cardId]?.status !== 'streaming') {
          await sendMessage(columnId, cardId, prompt, attachments, options)
          return
        }
      }
      // 症状：旧流卡在 `/compact` 后，队列“立即发送”会取出再入队，永远无法中断。
      // 根因：2026-07-28 现场 latest user 一直是 compact boundary，覆盖了显式 interrupt 意图。
      // 普通 follow-up 仍等 compact；只有用户明确点“立即发送”才旁路等待（Known Pitfall #225）。
      queueForCompletion()
      if (!(shouldQueueUntilDone && sendMode !== 'interrupt') && sendMode !== 'defer') {
        const interruptedStreamId = activeStreamsRef.current.get(cardId)?.streamId ?? card.streamId
        if (!interruptedStreamId) {
          // `streaming` without any stream owner is already an impossible stale state.
          // Waiting for stop/done here would strand every queued send permanently.
          finalizeStoppedStreamWithoutServerAck(columnId, cardId, 'user-interrupt')
          return
        }
        // 症状：旧 stream 的 done 丢失后，左键发送只会排队，卡片永久 streaming。
        // 根因：stop IPC 成功不代表 renderer 仍订阅终态；2026-07-28 现场原生 turn 已完成 4h 仍未收尾。
        // 不能只等服务端 ack；短宽限后仅对同一个旧 stream 做本地幂等收尾（Known Pitfall #224）。
        // 症状：2026-10-12 用户实证 Claude 卡左键打断后，已读过的截图在 follow-up 里又被 Read。
        // 根因：stop IPC 437ms 才到服务端（02:05 那次 98ms 就没事），250ms 兜底先按「没回执」
        //   收尾，#118 硬杀年代的规则清掉 sessionId，排队消息 seeded 冷启动重附历史图片；
        //   服务端随后其实软中断成功。兜底分不清「服务端失联」和「回执还在路上」。
        // 被否决：把 250ms 调大——#224 的「done 丢了」场景会一律变慢；回执未到就保会话——
        //   硬杀回退（写 stdin 失败）留下的残缺会话尾巴正是 #118 要避开的。回执未到就等
        //   （有上限），到了按它定保不保会话，与 done 带 interrupted 的口径一致（pitfall #396）。
        if (
          interruptedStreamId &&
          !stopCompletionFallbackTimersRef.current.has(cardId)
        ) {
          const fallbackArmedAt = Date.now()
          const fireInterruptFallback = () => {
            const liveCard = getColumn(columnId)?.cards[cardId]
            if (
              !liveCard ||
              liveCard.status !== 'streaming' ||
              (activeStreamsRef.current.get(cardId)?.streamId ?? liveCard.streamId) !== interruptedStreamId
            ) {
              return
            }
            if (
              stopAckByStreamIdRef.current.get(interruptedStreamId) === 'pending' &&
              Date.now() - fallbackArmedAt < interruptFallbackAckWaitCapMs
            ) {
              armStopCompletionFallbackTimer(cardId, fireInterruptFallback, interruptFallbackPollMs)
              return
            }
            finalizeStoppedStreamWithoutServerAck(columnId, cardId, 'user-interrupt')
          }
          armStopCompletionFallbackTimer(cardId, fireInterruptFallback, interruptFallbackPollMs)
        }
        await requestStopForCard(cardId, 'user-interrupt')
      }
      return
    }

    let resumeSessionId = getResumeSessionIdForModel(card, resolvedModel)
    // 症状（2026-12-10 现场）：Gemini 卡点「继续」后模型说没承接到上文，用户一轮需求白丢。
    // 根因：上一轮只跑了 2 秒就被停掉（`[chat-stop] ageMs=1987`），CLI 还没把会话写盘，
    //   但卡片已经认领了这个会话号；下一次 `--resume 死号` 报会话不存在，providers 的兜底
    //   会开一个空会话、却只把「请继续。」发过去，历史留在原地。
    // 做法：带会话号发送前先探一次原生会话文件；确定不存在就放弃续传，让 seeding 全量重放。
    // 流式期间不探：那正是会话号已认领、文件还没落盘的窗口，扫不到只会误清仍存活的会话号。
    let lostNativeSession = false
    if (
      // 反思紧接同一会话的成功终态，同步占用卡片，避免探测期间与用户新消息抢发。
      options.origin !== 'reflection' &&
      shouldProbeNativeSessionExists({
        provider: card.provider,
        resumeSessionId,
        messageCount: card.messages.length,
        streaming: false,
      })
    ) {
      // 鞭策的探测已由稳定窗口保护。若重复计入起跑数，用户接管并完成后，
      // 迟迟不返回的旧探测仍会拦住新一轮的晚登记。
      const starts = options.isCurrentAutoUrge ? undefined : pendingTurnStartsRef.current.get(cardId) ?? { count: 0 }
      if (starts) {
        cancelStableCompletion(cardId)
        starts.count++
        pendingTurnStartsRef.current.set(cardId, starts)
      }
      const probedSessionId = resumeSessionId
      const nativeSessionExists = await fetchNativeSessionExists({
        provider: card.provider,
        sessionId: resumeSessionId!,
      }).catch(() => null)
      // 清空后即使卡号复用也不能按旧快照续跑；手动接管也要阻止上一轮的鞭策。
      if (starts) {
        if (pendingTurnStartsRef.current.get(cardId) !== starts) return
        if (--starts.count === 0) pendingTurnStartsRef.current.delete(cardId)
      }
      const liveCard = getColumn(columnId)?.cards[cardId]
      if (!liveCard || options.isCurrentAutoUrge?.() === false) return
      // 探测是异步的：回来时卡上的会话号可能刚被重连/恢复写成新号，只有仍是同一个才敢清。
      const liveSessionId = liveCard.sessionId
      if (nativeSessionExists === false && liveSessionId === probedSessionId) {
        resumeSessionId = undefined
        lostNativeSession = true
        const clearDeadSessionAction: IdeAction = {
          type: 'updateCard',
          columnId,
          cardId,
          patch: { sessionId: undefined, sessionModel: undefined },
        }
        persistAfterAction(clearDeadSessionAction.type, applyAction(clearDeadSessionAction))
      }
    }
    const shouldStartFreshForModelChange = Boolean(card.sessionId?.trim()) && !resumeSessionId

    // 发送前先压缩（docs/specs/context-usage-auto-compact）：上下文快满时，把用户这条消息
    // 放回队首（队列是落盘的，压缩期间关掉应用也不会丢），先替他发一条 /compact；压缩回合
    // 收尾时既有的 dispatchNextQueuedSend 会把它照常发出。标记只被用户来源的发送消耗，
    // 所以压完紧接着的那一条不会再压一遍，压失败了也不会连环重压。
    // 同一供应商切换路由也会切换原生会话。压缩判定和新回合必须共用目标会话的读数。
    const usageBeforeSend = readPersistedContextUsage(card.messages, card.provider, resumeSessionId)
    const autoCompactRecentlyAttempted =
      sendOrigin === 'user' && autoCompactAttemptedRef.current.delete(cardId)
    if (
      shouldAutoCompactBeforeSend({
        enabled: appStateRef.current.settings.autoCompactEnabled,
        thresholdPercent: appStateRef.current.settings.autoCompactThresholdPercent,
        provider: card.provider,
        origin: sendOrigin,
        hasResumableSession: Boolean(resumeSessionId),
        hasSendContent,
        isSlashCommand: Boolean(parsedSlashCommand),
        isToolCard: MODEL_PICKER_HIDDEN_TOOL_MODELS.has(card.model),
        providerUnavailable: isProviderStatusExplicitlyUnavailable(providerStatus),
        answersAskUser: hasPendingAskUserMessage(card.messages),
        recentlyAttempted: autoCompactRecentlyAttempted,
        usage: usageBeforeSend,
      })
    ) {
      autoCompactAttemptedRef.current.add(cardId)
      commitQueuedSends(cardId, [
        { id: crypto.randomUUID(), prompt, attachments },
        ...(queuedSendRequestsRef.current.get(cardId) ?? []),
      ])
      queueMicrotask(() => {
        void sendMessageRef.current?.(columnId, cardId, '/compact', [], { origin: 'auto-compact' })
      })
      return
    }

    const isAutoCompactSend = sendOrigin === 'auto-compact'
    // 压缩发不出去（本地 CLI 不可用，或这一瞬间会话已经接不上了）：不在对话里留任何痕迹，
    // 直接放行排在后面的那条用户消息，由它自己照常发送或报错。
    if (
      isAutoCompactSend &&
      (isProviderStatusExplicitlyUnavailable(providerStatus) || !resumeSessionId)
    ) {
      dispatchNextQueuedSend(columnId, cardId)
      return
    }

    // A user-authored turn starts a new recovery lifecycle. This also protects
    // reused card ids after a terminal startup/provider failure left no active
    // stream to own the normal cleanup path.
    runStartedAtRef.current.delete(cardId)
    streamRetryCountRef.current.delete(cardId)
    transientRetryStreakRef.current.delete(cardId)
    freshRecoveryAttemptRef.current.delete(cardId)
    resumeSessionLoopCountRef.current.delete(cardId)
    streamRecoveryTurnRef.current.delete(cardId)
    pendingAskUserDuringStreamRef.current.delete(cardId)
    // Approving a plan-approval card must drop plan mode before this send:
    // resuming with `--permission-mode plan` would intercept the model's next
    // ExitPlanMode call again and re-emit the same approval card forever.
    const approvedPlanExit =
      card.planMode === true && shouldExitPlanModeForAskUserAnswer(card.messages, prompt)
    const effectivePlanMode = approvedPlanExit ? false : card.planMode ?? false
    const nextTitle =
      card.messages.length === 0 && !card.title
        ? titleFromPrompt(prompt)
        : card.title
    const archiveRecall = buildArchiveRecallSnapshot({
      messages: card.messages,
      provider: card.provider,
      status: card.status,
    })
    const isManualCodexCompactRequest =
      card.provider === 'codex' &&
      attachments.length === 0 &&
      parsedSlashCommand?.name === 'compact' &&
      parsedSlashCommand.args.length === 0
    // An empty send on a normal chat card that already has history or a native
    // session means "continue from here". The user typed nothing, so no blank
    // user bubble should be appended, even if the provider later reports that
    // the local CLI is unavailable.
    const streamId = crypto.randomUUID()
    // App 自己发起的压缩：一条隐藏的自动边界，先挂着（pending）。压成了才生效；被停止、
    // 失败或 CLI 根本没压，就把标记清掉，历史照旧完整显示（见 onDone / onError）。
    const baseUserMessage = isAutoCompactSend
      ? markAppAutoCompactRun(
          markCompactBoundaryMessage(createMessage('user', '/compact'), {
            trigger: 'auto',
            hidden: true,
            pending: true,
          }),
          streamId,
        )
      : isManualCodexCompactRequest
        ? markCompactBoundaryMessage(
            createMessage('user', '/compact', attachImagesToMessageMeta(attachments)),
            { pending: true },
          )
        : markCompactBoundaryMessage(
            createMessage('user', prompt, attachImagesToMessageMeta(attachments)),
          )
    const language = appStateRef.current.settings.language
    const resolvedRequestPayload = resolveChatRequestPayloadForCard({
      card,
      model: resolvedModel,
      resumeSessionId,
      language,
      prompt,
      attachments,
      skipCatchUp: isAutoCompactSend || isManualCodexCompactRequest,
      lostNativeSession,
    })
    const seedsTranscript = shouldStartFreshForModelChange || resolvedRequestPayload.seedsTranscript
    const seededRequestPrompt = resolvedRequestPayload.prompt
    const seededRequestAttachments = resolvedRequestPayload.attachments

    if (isProviderStatusExplicitlyUnavailable(providerStatus)) {
      dispatchCliMissing(card.provider, 'send')
      streamRetryCountRef.current.delete(cardId)
      transientRetryStreakRef.current.delete(cardId)
      resumeSessionLoopCountRef.current.delete(cardId)
      const durationMessage = consumeRunDurationMessage(runStartedAtRef.current, cardId)
      const actions: IdeAction[] = [
        {
          type: 'appendMessages',
          columnId,
          cardId,
          messages: [
            ...(isEmptyContinuation || sendOrigin === 'reflection' ? [] : [baseUserMessage]),
            createMessage('system', cliMissingMessage(card.provider), { errorHint: 'env-setup' }),
          ],
        },
        {
          type: 'updateCard',
          columnId,
          cardId,
          patch: {
            model: resolvedModel,
            reasoningEffort: resolvedReasoningEffort,
            status: 'error',
            streamId: undefined,
            backgroundWorkPending: false,
            title: nextTitle,
          },
        },
      ]
      if (durationMessage) {
        actions.push({
          type: 'appendMessages',
          columnId,
          cardId,
          messages: [durationMessage],
        })
      }
      persistAfterActions(actions, applyActions(actions))
      return
    }

    const userMessage = sendOrigin === 'reflection'
      ? {
          ...baseUserMessage,
          meta: {
            ...baseUserMessage.meta,
            sendOrigin,
            ...(options.quickMessageName ? { quickMessageName: options.quickMessageName } : {}),
          },
        }
      : baseUserMessage
    let requestPrompt = seededRequestPrompt
    let requestAttachments = seededRequestAttachments
    const autoCompactPercent = isAutoCompactSend ? getContextUsagePercent(usageBeforeSend) : undefined
    const requestMessages = isEmptyContinuation
      ? []
      : isAutoCompactSend
        ? [
            userMessage,
            createMessage(
              'system',
              getAutoCompactBeforeSendMessage(
                language,
                autoCompactPercent === undefined ? undefined : Math.floor(autoCompactPercent),
              ),
              { kind: 'log', provider: card.provider },
            ),
          ]
        : [userMessage]

    if (isManualCodexCompactRequest) {
      requestPrompt = '/compact'
      requestAttachments = []
    }

    if (!isEmptyContinuation) {
      streamRecoveryTurnRef.current.set(cardId, {
        forkPoint: {
          content: userMessage.content,
          createdAt: userMessage.createdAt,
        },
        // Keep the user-authored turn, not a seeded transcript wrapper. A
        // native checkpoint already contains every completed earlier turn.
        prompt,
        attachments: attachments.slice(),
      })
    }

    recordRunStart(runStartedAtRef.current, cardId, Date.now())
    const startedLocalRecoveryStats = beginOrContinueLocalRecoveryStatsRun(
      localRecoveryStatsRef.current.get(cardId),
    )
    localRecoveryStatsRef.current.set(cardId, startedLocalRecoveryStats.state)
    for (const event of startedLocalRecoveryStats.events) {
      void recordProxyStatsEvent({
        provider: card.provider,
        event,
        endpoint: '/cli/local-stream',
      }).catch(() => undefined)
    }
    // 每个回合开始时把实时占用对齐到落盘值：接着同一个 CLI 会话聊就沿用上一回合记下的数，
    // 另开会话（换模型、带着历史重发）就是「还不知道」，免得指示器顶着旧会话的数字跑一整轮。
    seedContextUsage(cardId, resumeSessionId && !seedsTranscript ? { ...usageBeforeSend, sessionId: resumeSessionId } : undefined)
    // 断线恢复清掉的会话还没接上，这条消息又要带着整段历史重开：记一次「会话清空后带摘要重开」。
    // 用户自己换模型的重开（shouldStartFreshForModelChange）不算；接回会话后的普通发送清掉标记。
    if (!seedsTranscript) {
      sessionClearedByRecoveryRef.current.delete(cardId)
    } else if (
      !shouldStartFreshForModelChange &&
      sessionClearedByRecoveryRef.current.has(cardId) &&
      hasReplayableModelOutput(card.messages)
    ) {
      // 要重放的历史里没有模型产出（只有几句没回成的提问）就不算：和第一次发送花的一样。
      noteTurnWaste(cardId, { sessionRestarts: 1 })
    }
    queueFollowUpDuringStreamRef.current.set(cardId, isCompactBoundaryMessage(userMessage, card.provider))
    const startActions: IdeAction[] = [
      {
        type: 'appendMessages',
        columnId,
        cardId,
        messages: requestMessages,
      },
      {
        type: 'updateCard',
        columnId,
        cardId,
        patch: {
          model: resolvedModel,
          manualReflectionModel: undefined,
          reflectionModel: sendOrigin === 'user' || sendOrigin === 'wake-timer-release'
            ? (isManualCodexCompactRequest ? undefined : resolvedModel)
            : sendOrigin === 'agent-pending-checkin' ? card.reflectionModel : undefined,
          reasoningEffort: resolvedReasoningEffort,
          status: 'streaming',
          streamId,
          backgroundWorkPending: false,
          completionGlow: false,
          title: nextTitle,
          ...(approvedPlanExit ? { planMode: false } : {}),
        },
      },
    ]
    persistAfterActions(startActions, applyActions(startActions))

    try {
      const composedSystemPrompt = buildSystemPromptForModel(
        appStateRef.current.settings.systemPrompt,
        resolvedModel,
        appStateRef.current.settings.modelPromptRules,
      )
      const chatSettings = projectChatSettings(appStateRef.current.settings, column.workspacePath)
      const response = await requestChat({
        provider: card.provider,
        ...buildCodexChatRequestOverrides(card.provider, chatSettings, card.codexFastMode),
        ...(resolveReplySuggestions(card, chatSettings) ? { replySuggestions: true } : {}),
        workspacePath: column.workspacePath,
        model: resolvedModel,
        ...(card.profileId ? { profileId: card.profileId } : {}),
        ...(card.agentEngine ? { agentEngine: card.agentEngine } : {}),
        reasoningEffort: resolvedReasoningEffort,
        thinkingEnabled: card.thinkingEnabled !== false,
        planMode: effectivePlanMode,
        ultracode: card.ultracode === true,
        persistentMode: card.persistentMode === true,
        language,
        systemPrompt: composedSystemPrompt,
        modelPromptRules: appStateRef.current.settings.modelPromptRules,
        crossProviderSkillReuseEnabled:
          appStateRef.current.settings.crossProviderSkillReuseEnabled,
        streamId,
        sessionId: resumeSessionId,
        cardId,
        prompt: requestPrompt,
        attachments: requestAttachments,
        modelTransfer: resolvedRequestPayload.modelTransfer,
        archiveRecall,
        ...getRepeatLoopRequestContext(card, appStateRef.current.settings.repeatLoopEnabled),
        // 超管权限判定放在这里，而不是让调用方带标记。
        //
        // 症状（要防的）：开了超管的会话在"唤醒发车 / 循环重复 / 队列 dispatch /
        //   MCP 转发的鞭策"这些入口发出的回合拿不到工具，表现为工具时有时无。
        // 根因：发送入口有五六个，任何"由调用方决定要不要带"的写法都会漏掉其中
        //   几个，而漏掉的那几个恰恰是自动化路径 —— 最不容易被人工发现。
        // 被否决：给 SendMessageOptions 加一个 adminAccess 标记让调用方传 —— 那
        //   正是上面这个形态。判定只放在这个唯一必经的请求构建处。
        ...(card.adminAccess === true
          ? { adminAccess: { columnId, selfCardId: cardId } }
          : {}),
        // App 替用户发的 /compact：告诉服务端这不是用户消息，手机监工才不把它镜像成
        // 用户气泡、不为它响铃（docs/specs/context-usage-auto-compact）。
        ...(isAutoCompactSend ? { origin: 'auto-compact' as const } : {}),
        sendSource: options.sendSource ?? sendOrigin,
      })

      if (response.streamId !== streamId) {
        const action: IdeAction = {
          type: 'updateCard',
          columnId,
          cardId,
          patch: { streamId: response.streamId },
        }
        persistAfterAction(action.type, applyAction(action))
      }

      const liveCard = getColumn(columnId)?.cards[cardId]
      if (!liveCard || liveCard.streamId !== response.streamId) {
        await stopChat(response.streamId, 'stale-response-guard').catch(() => undefined)
        return
      }

      attachStream(columnId, liveCard)
    } catch (error) {
      queueFollowUpDuringStreamRef.current.delete(cardId)
      pendingAskUserDuringStreamRef.current.delete(cardId)

      if (isAutoCompactSend) {
        // 压缩没发出去：和压缩回合出错（attachStream 的 onError）一个口径——不当成这张卡的故障，
        // 不兜底重试（重试只会再发一遍 /compact）。撤掉边界、把当时的占用记成基线、留一行说明，
        // 然后把排在后面的用户消息照常发出。
        streamRecoveryTurnRef.current.delete(cardId)
        const runEnd = settleRunEndForCard({
          cardId,
          messages: getColumn(columnId)?.cards[cardId]?.messages ?? [],
          provider: card.provider,
          isAutoCompactRun: true,
          boundary: { stopped: true },
          durationMessage: consumeRunDurationMessage(runStartedAtRef.current, cardId),
        })
        const actions: IdeAction[] = [
          {
            type: 'updateCard',
            columnId,
            cardId,
            patch: { status: 'idle', streamId: undefined, backgroundWorkPending: false },
          },
        ]

        if (runEnd.updates.length > 0) {
          actions.unshift({
            type: 'upsertMessages',
            columnId,
            cardId,
            messages: runEnd.updates,
          })
        }

        if (runEnd.autoCompactNotCompleted) {
          actions.push({
            type: 'appendMessages',
            columnId,
            cardId,
            messages: [
              createAutoCompactNotCompletedMessage(
                language,
                card.provider,
                errorMessage(error, text.unexpectedError),
              ),
            ],
          })
        }

        if (runEnd.durationMessage) {
          actions.push({
            type: 'appendMessages',
            columnId,
            cardId,
            messages: [runEnd.durationMessage],
          })
        }

        // 排队的消息在这期间被撤回输入框的话，后面不会再有「真正的完成」，压缩期间才开始等
        // 这张卡的人得在这里放行；还排着消息就不放行、也不刷唤醒条件
        // （见 finishAbandonedAutoCompactRun）。
        finishAbandonedAutoCompactRun({
          queuedSendCount: queuedSendRequestsRef.current.get(cardId)?.length ?? 0,
          actions,
          buildWaiterReleaseActions: () =>
            buildWakeTimerTargetReleaseActions(cardId, { forceRelease: true }),
          commitActions: (nextActions) => persistAfterActions(nextActions, applyActions(nextActions)),
          dispatchNextQueuedSend: () => dispatchNextQueuedSend(columnId, cardId),
          flushReadyWakeTimers: () => flushReadyWakeTimersRef.current?.(),
        })
        return
      }

      const actions: IdeAction[] = [
        {
          type: 'appendMessages',
          columnId,
          cardId,
          messages: [createMessage('system', errorMessage(error, text.unexpectedError))],
        },
        {
          type: 'updateCard',
          columnId,
          cardId,
          patch: { status: 'error', streamId: undefined, backgroundWorkPending: false },
        },
      ]
      const durationMessage = consumeRunDurationMessage(runStartedAtRef.current, cardId)
      if (durationMessage) {
        actions.push({
          type: 'appendMessages',
          columnId,
          cardId,
          messages: [durationMessage],
        })
      }

      if (isManualCodexCompactRequest) {
        actions.unshift({
          type: 'upsertMessages',
          columnId,
          cardId,
          messages: [clearPendingCompactBoundaryMessage(userMessage)],
        })
      }

      if (!isManualCodexCompactRequest) {
        scheduleFallbackRetry(columnId, cardId)
      }
      // 这张卡此后不会再广播完成：放行等它的人、派发排在后面的消息（见 finishFailedTurnStart）。
      finishFailedTurnStart({
        queuedSendCount: queuedSendRequestsRef.current.get(cardId)?.length ?? 0,
        actions,
        buildWaiterReleaseActions: () =>
          buildWakeTimerTargetReleaseActions(cardId, { forceRelease: true }),
        commitActions: (nextActions) => persistAfterActions(nextActions, applyActions(nextActions)),
        dispatchNextQueuedSend: () => dispatchNextQueuedSend(columnId, cardId),
        flushReadyWakeTimers: () => flushReadyWakeTimersRef.current?.(),
      })
    }
  }
  sendMessageRef.current = sendMessage

  const scheduleTriggers = appState.settings.projectSchedules?.length
    ? launchTimes(appState.settings.projectSchedules, appState.columns).join(',')
    : ''
  useEffect(() => {
    const sync = window.electronAPI?.syncProjectLaunch
    if (!sync || loadStatus !== 'ready') return
    const key = 'project-launch-registered'
    if (!scheduleTriggers && !localStorage.getItem(key)) return
    let active = true
    localStorage.setItem(key, '1')
    void sync(scheduleTriggers ? scheduleTriggers.split(',') : []).then(() => {
      if (!active) return
      if (!scheduleTriggers) localStorage.removeItem(key)
      setLaunchFailed(false)
    }, () => { if (active) setLaunchFailed(true) })
    return () => { active = false }
  }, [loadStatus, scheduleTriggers])

  const reservingSchedule = useRef(false)
  const schedulesEnabled = appState.settings.projectSchedules?.some(t => t.enabled)
  useEffect(() => {
    if (loadStatus !== 'ready' || !schedulesEnabled) return
    const timer = window.setInterval(() => {
      const { columns, settings } = appStateRef.current
      const tasks = settings.projectSchedules ?? []
      const now = new Date()
      const due = dueTask(tasks, columns, +now)
      if (!due || !sendMessageRef.current) return
      if (reservingSchedule.current) return
      const { task } = due
      // 2026-12-29：先发送再等写盘，磁盘失败时重启会再次执行同一指令。
      // 先推进本次时间。等待期间用户可能暂停、改任务或关闭项目，回执后重新判断。
      const reserved = { ...task, next: nextRun(task, now) }
      const projectSchedules = tasks.map(t => t === task ? reserved : t)
      reservingSchedule.current = true
      void persistImmediately(applyActions([{ type: 'updateSettings', patch: { projectSchedules } }])).then(saved => {
        reservingSchedule.current = false
        const live = appStateRef.current
        const current = live.settings.projectSchedules ?? []
        if (!current.includes(reserved)) return
        const ready = dueTask([task], live.columns, Date.now())
        if (!saved || !ready || !sendMessageRef.current) {
          const restored = current.map(t => t === reserved ? task : t)
          applyActions([{ type: 'updateSettings', patch: { projectSchedules: restored } }])
          return
        }
        const { column } = ready
        const cardId = crypto.randomUUID()
        const started = current.map(t => t === reserved ? { ...t, last: Date.now(), lastRun: { cardId } } : t)
        void persistImmediately(applyActions([
          { type: 'updateSettings', patch: { projectSchedules: started } },
          { type: 'addTab', columnId: column.id, paneId: getFirstPane(column.layout).id,
            cardId, title: task.prompt.slice(0, 40), adminAccess: false, spawnedByAgent: true,
            ...task.agent },
          { type: 'updateCard', columnId: column.id, cardId, patch: { planMode: task.planMode ?? false } },
        ]))
        void sendMessageRef.current(column.id, cardId, task.prompt, [], { skipLocalSlashCommands: true })
      })
    }, 5000)
    return () => window.clearInterval(timer)
  }, [loadStatus, schedulesEnabled, applyActions, persistImmediately])

  const resumeInterruptedSession = useCallback(async (entry: InterruptedSessionEntry) => {
    const { columnId, cardId } = entry
    const column = getColumn(columnId)
    const card = column?.cards[cardId]

    // 启动恢复分批执行，排到这里之前用户可能已经自行接手。
    if (!column || !card || card.status === 'streaming' || card.streamId || card.provider !== entry.provider) {
      return
    }

    const resolvedModel = normalizeModel(
      card.provider,
      card.model || appStateRef.current.settings.requestModels[card.provider],
    )
    const resolvedReasoningEffort = normalizeReasoningEffort(card.provider, card.reasoningEffort)
    const resumeRequest = getInterruptedSessionResumeRequest({
      sessionId: card.sessionId ?? entry.sessionId,
      sessionModel: card.sessionModel ?? entry.sessionModel,
      resumeMode: entry.resumeMode,
      resumePrompt: entry.resumePrompt,
      resumeAttachments: entry.resumeAttachments,
      provider: card.provider,
      interruptedAgents: entry.interruptedAgents,
    }, resolvedModel)

    if (!column.workspacePath.trim() || !resumeRequest) {
      const action: IdeAction = {
        type: 'updateCard',
        columnId,
        cardId,
        patch: { status: 'idle', streamId: undefined, backgroundWorkPending: false },
      }
      persistAfterAction(action.type, applyAction(action))
      return
    }

    const providerStatus = card.agentEngine ? undefined : providerByName[card.provider] as ProviderStatus | undefined

    if (isProviderStatusExplicitlyUnavailable(providerStatus)) {
      dispatchCliMissing(card.provider, 'send')
      const actions: IdeAction[] = [
        {
          type: 'appendMessages',
          columnId,
          cardId,
          messages: [createMessage('system', cliMissingMessage(card.provider), { errorHint: 'env-setup' })],
        },
        {
          type: 'updateCard',
          columnId,
          cardId,
          patch: {
            model: resolvedModel,
            reasoningEffort: resolvedReasoningEffort,
            status: 'error',
            streamId: undefined,
            backgroundWorkPending: false,
          },
        },
      ]
      persistAfterActions(actions, applyActions(actions))
      return
    }

    const archiveRecall = buildArchiveRecallSnapshot({
      messages: card.messages,
      provider: card.provider,
      status: card.status,
    })
    const streamId = crypto.randomUUID()
    const restoredSession = resumeRequest.sessionId
    seedContextUsage(cardId, restoredSession ? {
      ...readPersistedContextUsage(card.messages, card.provider, restoredSession), sessionId: restoredSession,
    } : undefined)
    recordRunStart(runStartedAtRef.current, cardId, Date.now())
    const continuedLocalRecoveryStats = continueLocalRecoveryStatsRun(
      localRecoveryStatsRef.current.get(cardId),
    )
    if (continuedLocalRecoveryStats.state) {
      localRecoveryStatsRef.current.set(cardId, continuedLocalRecoveryStats.state)
    } else {
      localRecoveryStatsRef.current.delete(cardId)
    }
    for (const event of continuedLocalRecoveryStats.events) {
      void recordProxyStatsEvent({
        provider: card.provider,
        event,
        endpoint: '/cli/local-stream',
      }).catch(() => undefined)
    }
    const startAction: IdeAction = {
      type: 'updateCard',
      columnId,
      cardId,
      patch: {
        model: resolvedModel,
        reasoningEffort: resolvedReasoningEffort,
        status: 'streaming',
        streamId,
        backgroundWorkPending: false,
        completionGlow: false,
      },
    }
    persistAfterAction(startAction.type, applyAction(startAction))

    try {
      const composedSystemPrompt = buildSystemPromptForModel(
        appStateRef.current.settings.systemPrompt,
        resolvedModel,
        appStateRef.current.settings.modelPromptRules,
      )
      const chatSettings = projectChatSettings(appStateRef.current.settings, column.workspacePath)
      const response = await requestChat({
        provider: card.provider,
        ...buildCodexChatRequestOverrides(card.provider, chatSettings, card.codexFastMode),
        ...(resolveReplySuggestions(card, chatSettings) ? { replySuggestions: true } : {}),
        workspacePath: column.workspacePath,
        model: resolvedModel,
        ...(card.profileId ? { profileId: card.profileId } : {}),
        ...(card.agentEngine ? { agentEngine: card.agentEngine } : {}),
        reasoningEffort: resolvedReasoningEffort,
        thinkingEnabled: card.thinkingEnabled !== false,
        planMode: card.planMode ?? false,
        ultracode: card.ultracode === true,
        persistentMode: card.persistentMode === true,
        language: appStateRef.current.settings.language,
        systemPrompt: composedSystemPrompt,
        modelPromptRules: appStateRef.current.settings.modelPromptRules,
        crossProviderSkillReuseEnabled:
          appStateRef.current.settings.crossProviderSkillReuseEnabled,
        streamId,
        sessionId: resumeRequest.sessionId,
        cardId,
        prompt: resumeRequest.prompt,
        attachments: resumeRequest.attachments,
        archiveRecall,
        ...getRepeatLoopRequestContext(card, appStateRef.current.settings.repeatLoopEnabled),
      })

      if (response.streamId !== streamId) {
        const action: IdeAction = {
          type: 'updateCard',
          columnId,
          cardId,
          patch: { streamId: response.streamId },
        }
        persistAfterAction(action.type, applyAction(action))
      }

      const liveCard = getColumn(columnId)?.cards[cardId]
      if (!liveCard || liveCard.streamId !== response.streamId) {
        await stopChat(response.streamId, 'stale-response-guard').catch(() => undefined)
        return
      }

      attachStream(columnId, liveCard)
    } catch (error) {
      streamRetryCountRef.current.delete(cardId)
      transientRetryStreakRef.current.delete(cardId)
      resumeSessionLoopCountRef.current.delete(cardId)
      const settledLocalRecoveryStats = settleLocalRecoveryStatsRun(
        localRecoveryStatsRef.current.get(cardId),
        'failure',
      )
      localRecoveryStatsRef.current.delete(cardId)
      for (const event of settledLocalRecoveryStats.events) {
        void recordProxyStatsEvent({
          provider: card.provider,
          event,
          endpoint: '/cli/local-stream',
          errorType: 'local-provider-start-failed',
        }).catch(() => undefined)
      }
      scheduleFallbackRetry(columnId, cardId)
      const actions: IdeAction[] = [
        {
          type: 'appendMessages',
          columnId,
          cardId,
          messages: [createMessage('system', errorMessage(error, text.unexpectedError))],
        },
        {
          type: 'updateCard',
          columnId,
          cardId,
          patch: { status: 'error', streamId: undefined, backgroundWorkPending: false },
        },
      ]
      const durationMessage = consumeRunDurationMessage(runStartedAtRef.current, cardId)
      if (durationMessage) {
        actions.push({
          type: 'appendMessages',
          columnId,
          cardId,
          messages: [durationMessage],
        })
      }
      finishFailedTurnStart({
        queuedSendCount: queuedSendRequestsRef.current.get(cardId)?.length ?? 0,
        actions,
        buildWaiterReleaseActions: () =>
          buildWakeTimerTargetReleaseActions(cardId, { forceRelease: true }),
        commitActions: (nextActions) => persistAfterActions(nextActions, applyActions(nextActions)),
        dispatchNextQueuedSend: () => dispatchNextQueuedSend(columnId, cardId),
        flushReadyWakeTimers: () => flushReadyWakeTimersRef.current?.(),
      })
    }
  }, [
    applyAction,
    applyActions,
    attachStream,
    buildWakeTimerTargetReleaseActions,
    dispatchNextQueuedSend,
    getColumn,
    scheduleFallbackRetry,
    persistAfterAction,
    persistAfterActions,
    providerByName,
    cliMissingMessage,
    text.unexpectedError,
  ])

  const recoverLiveStream = useCallback(async (
    columnId: string,
    cardId: string,
    options?: RecoverLiveStreamOptions,
  ) => {
    const column = getColumn(columnId)
    const card = column?.cards[cardId]

    if (!column || !card || !column.workspacePath.trim()) {
      return false
    }

    const {
      preferNativeCheckpoint: prefersNativeCheckpoint,
      clearSessionId: requestsSessionClear,
      freshSessionOnly: requestsFreshSessionOnly,
    } = resolveRelayBlockedSessionRecoveryOptions({
      options,
      sessionId: card.sessionId,
      blockedSessionId: relayBlockedSessionRef.current.get(cardId),
    })
    if (!requestsSessionClear && !prefersNativeCheckpoint && !requestsFreshSessionOnly && !card.sessionId) {
      return false
    }

    const providerStatus = card.agentEngine ? undefined : providerByName[card.provider] as ProviderStatus | undefined
    const resolvedModel = normalizeModel(
      card.provider,
      card.model || appStateRef.current.settings.requestModels[card.provider],
    )
    const resolvedReasoningEffort = normalizeReasoningEffort(card.provider, card.reasoningEffort)

    if (isProviderStatusExplicitlyUnavailable(providerStatus)) {
      dispatchCliMissing(card.provider, 'send')
      streamRetryCountRef.current.delete(cardId)
      transientRetryStreakRef.current.delete(cardId)
      resumeSessionLoopCountRef.current.delete(cardId)
      const durationMessage = consumeRunDurationMessage(runStartedAtRef.current, cardId)
      const actions: IdeAction[] = [
        {
          type: 'appendMessages',
          columnId,
          cardId,
          messages: [createMessage('system', cliMissingMessage(card.provider), { errorHint: 'env-setup' })],
        },
        {
          type: 'updateCard',
          columnId,
          cardId,
          patch: {
            model: resolvedModel,
            reasoningEffort: resolvedReasoningEffort,
            status: 'error',
            streamId: undefined,
            backgroundWorkPending: false,
          },
        },
      ]
      if (durationMessage) {
        actions.push({
          type: 'appendMessages',
          columnId,
          cardId,
          messages: [durationMessage],
        })
      }
      scheduleFallbackRetry(columnId, cardId)
      finishFailedTurnStart({
        queuedSendCount: queuedSendRequestsRef.current.get(cardId)?.length ?? 0,
        actions,
        buildWaiterReleaseActions: () =>
          buildWakeTimerTargetReleaseActions(cardId, { forceRelease: true }),
        commitActions: (nextActions) => persistAfterActions(nextActions, applyActions(nextActions)),
        dispatchNextQueuedSend: () => dispatchNextQueuedSend(columnId, cardId),
        flushReadyWakeTimers: () => flushReadyWakeTimersRef.current?.(),
      })
      return false
    }

    const inferredCheckpointTurn = prefersNativeCheckpoint
      ? resolveStreamRecoveryCheckpointTurn({
          messages: card.messages,
          streamId: card.streamId,
        })
      : null
    const freshSessionRecoveryTurn = requestsFreshSessionOnly
      ? resolveFreshSessionRecoveryTurn({ messages: card.messages, streamId: card.streamId })
      : null
    const checkpointTurn = prefersNativeCheckpoint
      ? (
          streamRecoveryTurnRef.current.get(cardId) ??
          (inferredCheckpointTurn
            ? {
                forkPoint: {
                  content: inferredCheckpointTurn.message.content,
                  createdAt: inferredCheckpointTurn.message.createdAt,
                },
                prompt: inferredCheckpointTurn.prompt,
                attachments: inferredCheckpointTurn.attachments,
              }
            : null)
        )
      : null
    const sourceSessionId = card.sessionId?.trim() || null
    const sourceStreamId = card.streamId
    const forkedSessionId =
      !requestsFreshSessionOnly && checkpointTurn && sourceSessionId
        ? await forkProviderSession({
            accountId: sessionAccount(card),
            provider: card.provider,
            workspacePath: column.workspacePath,
            sessionId: sourceSessionId,
            forkPoint: checkpointTurn.forkPoint,
          }).catch(() => null)
        : null

    if (prefersNativeCheckpoint) {
      const liveCard = getColumn(columnId)?.cards[cardId]
      if (
        !liveCard ||
        liveCard.streamId !== sourceStreamId ||
        (liveCard.sessionId?.trim() || null) !== sourceSessionId
      ) {
        // The local file fork is async. Never let a late result overwrite a
        // newer send/manual action that already took ownership of this card.
        return false
      }
    }

    const missingSessionReplay = options?.missingSessionReplay
    const resumableSessionId = missingSessionReplay ? undefined : getResumeSessionIdForModel(card, resolvedModel)
    const recoverySessionAction = resolveRecoverySessionAction({
      hasResumableSessionId: Boolean(resumableSessionId),
      forkedSessionId,
      requestsSessionClear: requestsSessionClear || Boolean(missingSessionReplay),
      prefersNativeCheckpoint,
      requestsFreshSessionOnly,
    })
    const shouldClearSessionId = recoverySessionAction === 'start-fresh'

    // Fact-check against the provider's native on-disk transcript before
    // resuming: a flaky relay can eat or corrupt the terminal event after the
    // reply already finished, and resuming a finished turn silently wakes the
    // model with an empty continuation — it then invents follow-up work
    // ("已解决" replies that revive themselves). 'completed' finalizes the card
    // instead of waking the provider; 'incomplete'/'unknown' fall through to
    // the normal resume so a genuinely interrupted turn is never stranded.
    if (!shouldClearSessionId && !forkedSessionId && card.sessionId) {
      const completion = await getNativeTurnCompletion({
        accountId: sessionAccount(card),
        provider: card.provider,
        sessionId: card.sessionId,
      })
      const liveCard = getColumn(columnId)?.cards[cardId]
      if (!liveCard || liveCard.streamId !== card.streamId) {
        // Another send/recovery took over while we were checking.
        return false
      }
      if (completion === 'completed') {
        cancelFallbackRetry(cardId, { resetCount: true })
        streamRetryCountRef.current.delete(cardId)
        transientRetryStreakRef.current.delete(cardId)
        resumeSessionLoopCountRef.current.delete(cardId)
        streamRecoveryTurnRef.current.delete(cardId)
        forceResetRecoveryStatus(cardId)
        const activityFlushedState = flushBufferedActivitiesForCard(cardId)
        const flushedColumn = getColumnById(activityFlushedState.columns, columnId)
        const flushedCard = flushedColumn?.cards[cardId]
        const canReflect = !queuedSendRequestsRef.current.get(cardId)?.length &&
          !parseAgentPendingMarker(getLatestAssistantReply(flushedCard?.messages ?? []))
        const { reflection, manualReflectionModel } = prepareReflection(
          flushedCard, flushedColumn, activityFlushedState.settings, canReflect,
        )
        const repeatLoopPlan = reflection ? null : prepareRepeatLoop(activityFlushedState, columnId, cardId, 'terminal')
        // 事后才从 CLI 的转录确认「早就跑完了」的回合也是收尾：占用照记。挂着的压缩边界和原来
        // 一样撤掉——「压缩完成」的事件没到过这边，不能当它压成了。
        // App 自己发起的压缩到不了这里：它的续传在 onError 里就被放弃了
        // （shouldAbandonFailedAutoCompactRun），所以不用问 isAppAutoCompactRunOnCard。
        const runEnd = settleRunEndForCard({
          cardId,
          messages: flushedCard?.messages ?? [],
          provider: card.provider,
          isAutoCompactRun: false,
          boundary: { stopped: true },
          durationMessage: consumeRunDurationMessage(runStartedAtRef.current, cardId),
        })
        const finalizeActions: IdeAction[] = [
          {
            type: 'updateCard',
            columnId,
            cardId,
            patch: {
              status: 'idle', streamId: undefined, backgroundWorkPending: false, reflectionModel: undefined,
              manualReflectionModel,
            },
          },
        ]
        if (runEnd.durationMessage) {
          finalizeActions.push({
            type: 'appendMessages',
            columnId,
            cardId,
            messages: [runEnd.durationMessage],
          })
        }
        if (runEnd.updates.length > 0) {
          finalizeActions.unshift({
            type: 'upsertMessages',
            columnId,
            cardId,
            messages: runEnd.updates,
          })
        }
        if (!reflection && hasPendingScheduledRun(activityFlushedState, cardId)) {
          finalizeActions.push({ type: 'finishProjectScheduleRun', columnId, cardId })
        }
        if (repeatLoopPlan && repeatLoopPlan.step.kind !== 'archive') {
          finalizeActions.push(repeatLoopPlan.action)
        }
        persistAfterActions(finalizeActions, applyActions(finalizeActions))
        if (reflection) {
          startReflection(columnId, cardId, reflection)
          return true
        }
        if (!repeatLoopPlan || repeatLoopPlan.step.kind === 'finish') {
          scheduleStableWakeTimerCompletion(cardId, Boolean(repeatLoopPlan))
        }
        dispatchNextQueuedSend(columnId, cardId)
        if (repeatLoopPlan) void startNextRepeatLoopRound(repeatLoopPlan, () => scheduleStableWakeTimerCompletion(cardId, true))
        return true
      }
    }

    const language = appStateRef.current.settings.language
    // A native checkpoint already owns its history. Only a genuine seeded recovery
    // needs the same transfer payload as the first send (cross-provider-context-transfer).
    const replay = !forkedSessionId && shouldClearSessionId && !freshSessionRecoveryTurn
      ? missingSessionReplay ?? resolveChatRequestPayloadForCard({
          card,
          resumeSessionId: undefined,
          language,
          prompt: language === 'en' ? 'Please continue.' : '请继续。',
          attachments: [],
        })
      : undefined
    const recovery = forkedSessionId
      ? checkpointTurn
      : shouldClearSessionId ? replay ?? freshSessionRecoveryTurn : null
    const recoveryPrompt = recovery?.prompt ?? ''
    const recoveryAttachments = recovery?.attachments ?? []
    const archiveRecall = forkedSessionId
      ? undefined
      : buildArchiveRecallSnapshot({
          messages: card.messages,
          provider: card.provider,
          status: card.status,
        })
    const streamId = crypto.randomUUID()
    // 额外消耗（docs/specs/token-waste-indicator）：走到这里就是真要把这一轮重新发出去了
    // （「其实已经跑完」的事实核对在上面已经提前返回）。清会话重开要把整段上下文重新计费一遍，
    // 单独记；原地续 / 原生分叉只记整轮重发。手动「重连」也算：一样是 503 引出来的又一轮。
    // 被放弃的流一个字没回（503 在回复开始前就被拒）、重开也只重放用户那句话时不记：什么都没多花
    // （2026-12-04 Fable 挂 75 分钟，一句话的卡记出重发 11 + 重开 11，见 resolveRecoveryResendWaste）。
    if (shouldClearSessionId) {
      sessionClearedByRecoveryRef.current.add(cardId)
    }
    const resendWaste = resolveRecoveryResendWaste({
      clearsSession: shouldClearSessionId,
      abandonedStreamResponded: consumeStreamResponded(cardId),
      replaysModelOutput: shouldClearSessionId && !requestsFreshSessionOnly && hasReplayableModelOutput(card.messages),
    })
    if (resendWaste) {
      noteTurnWaste(cardId, resendWaste)
    }
    recordRunStart(runStartedAtRef.current, cardId, Date.now())
    const startedLocalRecoveryStats = beginOrContinueLocalRecoveryStatsRun(
      localRecoveryStatsRef.current.get(cardId),
    )
    localRecoveryStatsRef.current.set(cardId, startedLocalRecoveryStats.state)
    for (const event of startedLocalRecoveryStats.events) {
      void recordProxyStatsEvent({
        provider: card.provider,
        event,
        endpoint: '/cli/local-stream',
      }).catch(() => undefined)
    }
    const checkpointProviderSessions = { ...card.providerSessions }
    delete checkpointProviderSessions[card.provider]
    // 2026-12-18：分叉续传不重报已知线程号，导致新读数落在旧号上、圆环消失。
    // 不能等 onSession，也不能每次从历史重置，否则原地续传会丢掉本轮未结算的读数。
    const targetSessionId = forkedSessionId ?? (shouldClearSessionId ? undefined : resumableSessionId)
    if (targetSessionId) {
      bindContextUsageSession(cardId, targetSessionId, card.sessionId, () =>
        readPersistedContextUsage(card.messages, card.provider, targetSessionId))
    } else {
      seedContextUsage(cardId, undefined)
    }
    const startAction: IdeAction = {
      type: 'updateCard',
      columnId,
      cardId,
      patch: {
        model: resolvedModel,
        reasoningEffort: resolvedReasoningEffort,
        status: 'streaming',
        streamId,
        backgroundWorkPending: false,
        completionGlow: false,
        ...(forkedSessionId
          ? {
              sessionId: forkedSessionId,
              sessionModel: card.sessionModel ?? resolvedModel,
              providerSessions: checkpointProviderSessions,
            }
          : shouldClearSessionId
          ? {
              sessionId: undefined,
              sessionModel: undefined,
              providerSessions: missingSessionReplay ? checkpointProviderSessions : {},
            }
          : {}),
      },
    }
    // The card reads as `streaming` from here, but `attachStream` (where the
    // banner is normally retired) only runs after the awaited requestChat below.
    // Retire it up front so the window in between can never render "重连失败"
    // over a card that already shows as working. Same idempotent streamId-scoped
    // check, so a reconnect-in-progress state is left untouched.
    clearRecoveryStatusForNewStream(cardId, streamId)
    const waitRecovery = waitRecoveryRef.current.get(cardId)
    if (waitRecovery && waitRecovery.stoppedId === sourceStreamId) waitRecovery.startingId = streamId
    persistAfterAction(startAction.type, applyAction(startAction))

    let ownedStreamId: string = streamId
    try {
      const composedSystemPrompt = buildSystemPromptForModel(
        appStateRef.current.settings.systemPrompt,
        resolvedModel,
        appStateRef.current.settings.modelPromptRules,
      )
      const chatSettings = projectChatSettings(appStateRef.current.settings, column.workspacePath)
      const response = await requestChat({
        provider: card.provider,
        ...buildCodexChatRequestOverrides(card.provider, chatSettings, card.codexFastMode),
        ...(resolveReplySuggestions(card, chatSettings) ? { replySuggestions: true } : {}),
        workspacePath: column.workspacePath,
        model: resolvedModel,
        ...(card.profileId ? { profileId: card.profileId } : {}),
        ...(card.agentEngine ? { agentEngine: card.agentEngine } : {}),
        reasoningEffort: resolvedReasoningEffort,
        thinkingEnabled: card.thinkingEnabled !== false,
        planMode: card.planMode ?? false,
        ultracode: card.ultracode === true,
        persistentMode: card.persistentMode === true,
        language,
        systemPrompt: composedSystemPrompt,
        modelPromptRules: appStateRef.current.settings.modelPromptRules,
        crossProviderSkillReuseEnabled:
          appStateRef.current.settings.crossProviderSkillReuseEnabled,
        streamId,
        sessionId: targetSessionId,
        cardId,
        prompt: recoveryPrompt,
        attachments: recoveryAttachments,
        modelTransfer: replay?.modelTransfer,
        archiveRecall,
        ...getRepeatLoopRequestContext(card, appStateRef.current.settings.repeatLoopEnabled),
        sendSource: 'stream-recovery',
        ...(options?.recoverClaudeFailedTip && { recoverClaudeFailedTip: true as const }),
        // Native-checkpoint recovery keeps the full conversation; a one-shot process is
        // only needed by the explicit fresh-session path. Normal turns remain pooled.
        forceClaudeSingleShot:
          card.provider === 'claude' && requestsFreshSessionOnly,
      })

      // 重连启动期间用户可能已停止或改发新消息。先核对本地流号，再接纳服务端返回的流号，
      // 否则写回迟到的回执会覆盖新流，让后面的归属检查永远通过。
      if (getColumn(columnId)?.cards[cardId]?.streamId !== streamId) {
        await stopChat(response.streamId, 'stale-response-guard').catch(() => undefined)
        return false
      }
      if (response.streamId !== streamId) {
        ownedStreamId = response.streamId
        const action: IdeAction = {
          type: 'updateCard',
          columnId,
          cardId,
          patch: { streamId: response.streamId },
        }
        persistAfterAction(action.type, applyAction(action))
      }

      const liveCard = getColumn(columnId)?.cards[cardId]
      if (!liveCard || liveCard.streamId !== response.streamId) {
        await stopChat(response.streamId, 'stale-response-guard').catch(() => undefined)
        return false
      }

      attachStream(columnId, liveCard)
      return true
    } catch (error) {
      if (getColumn(columnId)?.cards[cardId]?.streamId !== ownedStreamId) return false
      streamRetryCountRef.current.delete(cardId)
      transientRetryStreakRef.current.delete(cardId)
      resumeSessionLoopCountRef.current.delete(cardId)
      const settledLocalRecoveryStats = settleLocalRecoveryStatsRun(
        localRecoveryStatsRef.current.get(cardId),
        'failure',
      )
      localRecoveryStatsRef.current.delete(cardId)
      for (const event of settledLocalRecoveryStats.events) {
        void recordProxyStatsEvent({
          provider: card.provider,
          event,
          endpoint: '/cli/local-stream',
          errorType: 'local-provider-start-failed',
        }).catch(() => undefined)
      }
      scheduleFallbackRetry(columnId, cardId)
      const actions: IdeAction[] = [
        {
          type: 'appendMessages',
          columnId,
          cardId,
          messages: [createMessage('system', errorMessage(error, text.unexpectedError))],
        },
        {
          type: 'updateCard',
          columnId,
          cardId,
          patch: { status: 'error', streamId: undefined, backgroundWorkPending: false },
        },
      ]
      const durationMessage = consumeRunDurationMessage(runStartedAtRef.current, cardId)
      if (durationMessage) {
        actions.push({
          type: 'appendMessages',
          columnId,
          cardId,
          messages: [durationMessage],
        })
      }
      finishFailedTurnStart({
        queuedSendCount: queuedSendRequestsRef.current.get(cardId)?.length ?? 0,
        actions,
        buildWaiterReleaseActions: () =>
          buildWakeTimerTargetReleaseActions(cardId, { forceRelease: true }),
        commitActions: (nextActions) => persistAfterActions(nextActions, applyActions(nextActions)),
        dispatchNextQueuedSend: () => dispatchNextQueuedSend(columnId, cardId),
        flushReadyWakeTimers: () => flushReadyWakeTimersRef.current?.(),
      })
      return false
    }
  }, [
    startReflection,
    startNextRepeatLoopRound,
    applyAction,
    applyActions,
    attachStream,
    buildWakeTimerTargetReleaseActions,
    cancelFallbackRetry,
    scheduleFallbackRetry,
    clearRecoveryStatusForNewStream,
    dispatchNextQueuedSend,
    flushBufferedActivitiesForCard,
    forceResetRecoveryStatus,
    getColumn,
    persistAfterAction,
    persistAfterActions,
    providerByName,
    scheduleStableWakeTimerCompletion,
    cliMissingMessage,
    text.unexpectedError,
  ])
  recoverLiveStreamRef.current = recoverLiveStream

  const manuallyRecoverStream = useCallback(
    (columnId: string, cardId: string, scheduledPromptId?: string) => runManualRecoveryOnce(manualRecoveryStarts.current, cardId, async () => {
      const liveCard = getColumn(columnId)?.cards[cardId]
      if (!liveCard) {
        return false
      }
      // 手动续传与兜底定时器是同一动作，撤掉待触发的那次；失败次数保留，这次再失败继续往上退避。
      cancelFallbackRetry(cardId)
      streamRecoveryRetrySchedulerRef.current.cancel(cardId)
      if (liveCard.provider === 'codex') freshRecoveryAttemptRef.current.delete(cardId)

      if (!streamRecoveryTurnRef.current.has(cardId)) {
        const inferredCheckpointTurn = resolveStreamRecoveryCheckpointTurn({
          messages: liveCard.messages,
          streamId: liveCard.streamId,
        })
        if (inferredCheckpointTurn) {
          streamRecoveryTurnRef.current.set(cardId, {
            forkPoint: {
              content: inferredCheckpointTurn.message.content,
              createdAt: inferredCheckpointTurn.message.createdAt,
            },
            prompt: inferredCheckpointTurn.prompt,
            attachments: inferredCheckpointTurn.attachments,
          })
        }
      }

      if (liveCard.streamId) {
        activeStreamsRef.current.get(cardId)?.source.close()
        activeStreamsRef.current.delete(cardId)
        clearStopCompletionFallbackTimer(cardId)
        stoppedRunReasonRef.current.set(liveCard.streamId, 'manual')
        await stopChat(liveCard.streamId, 'manual-recover').catch(() => undefined)
        stoppedRunReasonRef.current.delete(liveCard.streamId)
        if (getColumn(columnId)?.cards[cardId]?.streamId !== liveCard.streamId) return false
      }

      const settledLocalRecoveryStats = settleLocalRecoveryStatsRun(
        localRecoveryStatsRef.current.get(cardId),
        'abandoned',
      )
      localRecoveryStatsRef.current.delete(cardId)
      for (const event of settledLocalRecoveryStats.events) {
        void recordProxyStatsEvent({
          provider: liveCard.provider,
          event,
          endpoint: '/cli/local-stream',
        }).catch(() => undefined)
      }

      streamRetryCountRef.current.delete(cardId)
      transientRetryStreakRef.current.delete(cardId)
      resumeSessionLoopCountRef.current.delete(cardId)
      queueFollowUpDuringStreamRef.current.delete(cardId)
      pendingAskUserDuringStreamRef.current.delete(cardId)
      forceResetRecoveryStatus(cardId)

      const currentCard = getColumn(columnId)?.cards[cardId]
      if (!currentCard) {
        return false
      }

      const action: IdeAction = {
        type: 'updateCard',
        columnId,
        cardId,
        patch: {
          streamId: undefined,
        },
      }
      if (scheduledPromptId) {
        const actions: IdeAction[] = [
          { type: 'retryProjectScheduleRun', columnId, cardId, promptId: scheduledPromptId },
          action,
        ]
        persistAfterActions(actions, applyActions(actions))
      } else {
        persistAfterAction(action.type, applyAction(action))
      }

      // 没有无损分叉的 provider（Gemini）先原地续传，别一上来就清会话（原因见 resolveManualRecoveryPlan）。
      const resumeSessionId = getResumeSessionIdForModel(
        currentCard,
        normalizeModel(
          currentCard.provider,
          currentCard.model || appStateRef.current.settings.requestModels[currentCard.provider],
        ),
      )
      const recoveryPlan = resolveManualRecoveryPlan({
        provider: currentCard.provider,
        resumeSessionId,
        previousInPlaceResumeSessionId: inPlaceResumeRecoveryRef.current.get(cardId),
        madeMeaningfulProgress: streamMeaningfulProgressRef.current.has(cardId),
      })
      if (recoveryPlan === 'resume-in-place' && resumeSessionId) {
        // 「有没有进展」只算这一次原地续传自己的：先清掉上一条流留下的记号。
        inPlaceResumeRecoveryRef.current.set(cardId, resumeSessionId.trim())
        streamMeaningfulProgressRef.current.delete(cardId)
        return recoverLiveStreamRef.current?.(columnId, cardId) ?? false
      }
      inPlaceResumeRecoveryRef.current.delete(cardId)

      return recoverLiveStreamRef.current?.(columnId, cardId, {
        preferNativeCheckpoint: true,
      }) ?? false
    }),
    [
      applyAction,
      cancelFallbackRetry,
      clearStopCompletionFallbackTimer,
      forceResetRecoveryStatus,
      getColumn,
      applyActions,
      persistAfterActions,
      persistAfterAction,
    ],
  )
  manuallyRecoverStreamRef.current = manuallyRecoverStream


  const closeTab = async (
    columnId: string,
    paneId: string,
    tabIds: string | string[],
    options?: { remoteCloseConfirmed?: boolean },
  ) => {
    const column = appStateRef.current.columns.find((entry) => entry.id === columnId)
    const pane = column && findPaneInLayout(column.layout, paneId)
    if (!column || !pane) return

    // 派发会话必须在清队列、停流之前拦下。取消确认不能影响这些卡，其他本地卡照常关闭。
    const available = new Set(pane.tabs)
    const closing: string[] = []
    const pending: string[] = []
    for (const id of typeof tabIds === 'string' ? [tabIds] : tabIds) {
      const card = column.cards[id]
      if (!card || !available.delete(id)) continue
      if (card.remoteDispatched && !options?.remoteCloseConfirmed) pending.push(id)
      else closing.push(id)
    }
    if (pending.length) {
      setRemoteCloseConfirmTargets((current) => {
        const group = current.find(target => target.columnId === columnId && target.paneId === paneId)
        if (!group) return [...current, { columnId, paneId, cardIds: pending }]
        const cardIds = [...new Set([...group.cardIds, ...pending])]
        return current.map(target => target === group ? { ...group, cardIds } : target)
      })
    }
    if (!closing.length) return

    // Ctrl+W 不触发失焦。卸载后卡已移除，归档必须先收齐输入框的最后一笔。
    for (const id of closing) window.dispatchEvent(new Event(collectCardDraftEvent(id)))
    discardRuntimeQueues(closing)
    const stopping = closing.map(id => closeStream(id, true))
    const tabs = closing.map(tabId => {
      const card = column.cards[tabId]
      forgetContextUsage(tabId)
      autoCompactAttemptedRef.current.delete(tabId)
      if (card.model === FILETREE_TOOL_MODEL) clearFileTreeCacheForCard(tabId)
      if (card.model === TEXTEDITOR_TOOL_MODEL || card.model === IMAGEEDITOR_TOOL_MODEL) {
        evictTextEditorModel(column.workspacePath, card.stickyNote ?? '')
      }
      // 归档 id 在 reducer 外生成，保证同步预计算与 React 重放一致（#521）。
      return { tabId, archiveEntryId: createId() }
    })
    // 一条慢停流不应拖住整个窗格。先提交已冲刷的状态，再等回执。
    applyAction({ type: 'closeTabs', columnId, paneId, tabs })
    await Promise.all(stopping)
  }

  // Global keyboard shortcuts for tab management
  const closeTabRef = useRef(closeTab)
  closeTabRef.current = closeTab

  // 自信关闭（docs/specs/confident-close）：Agent 在最终回复里写了独立标记、且 Chill Vibe 侧硬条件全过，才自动关。
  // 为什么不在 onDone 里立刻关：稳定窗口里还要跑自动鞭策、计时唤醒放行、自动化看板触发、完成提示音，
  //   它们都按卡 id 找这张卡；先关掉，等它的人只能等到兜底超时。所以排在稳定窗口之后，并按**当时**的状态重判
  //   （这段时间里用户可能已经开始打字或发了新消息）。
  const scheduleConfidentClose = (columnId: string, cardId: string) => {
    const previousTimer = confidentCloseTimersRef.current.get(cardId)
    if (previousTimer !== undefined) {
      window.clearTimeout(previousTimer)
    }

    const timer = window.setTimeout(() => {
      confidentCloseTimersRef.current.delete(cardId)
      const state = appStateRef.current
      const column =
        state.columns.find((entry) => entry.id === columnId && entry.cards[cardId]) ??
        state.columns.find((entry) => Object.prototype.hasOwnProperty.call(entry.cards, cardId))
      const storedCard = column?.cards[cardId]
      // 症状（2026-12-02 端到端测试）：回合结束后用户马上接着打字，会话照样被关掉，打的字跟着没了。
      // 根因：输入框的字空闲 3 秒才同步进 card.draft（draftSyncIdleMs），而这里 1.6 秒就判定，看到的还是空草稿。
      // 所以以输入框里实际的字为准；卡不在屏幕上（切走的 tab）时输入框已卸载并同步过，card.draft 就是准的。
      const liveDraft = Array.from(
        document.querySelectorAll<HTMLTextAreaElement>('textarea[data-composer-card-id]'),
      ).find((element) => element.dataset.composerCardId === cardId)?.value
      const card = storedCard && liveDraft !== undefined ? { ...storedCard, draft: liveDraft } : storedCard
      const decision = resolveConfidentClose({
        enabled: state.settings.confidentCloseEnabled,
        finalText: card ? getLatestAssistantReply(card.messages) : '',
        card,
        queuedSendCount: queuedSendRequestsRef.current.get(cardId)?.length ?? 0,
        awaitedByOtherCards: state.columns.some((entry) =>
          Object.values(entry.cards).some(
            (other) =>
              other.id !== cardId &&
              ((other.wakeTimerPendingTargetIds ?? []).includes(cardId) ||
                (other.wakeTimerTargetCardIds ?? []).includes(cardId)),
          ),
        ),
      })
      const pane = column ? findPaneForTab(column.layout, cardId) : null
      if (!decision.close || !column || !card || !pane) {
        if (!decision.close) {
          console.info(`[confident-close] kept card ${cardId} open: ${decision.reason}`)
        }
        return
      }

      const exit = playConfidentCloseExit(cardId)
      void exit.finished.then(() => {
        // 退场动画这半秒里用户可能抢着打字或发了消息：按播完时的状态再判一次，不关就把卡原样还回来。
        const latest = appStateRef.current
        const latestColumn = latest.columns.find((entry) => Object.prototype.hasOwnProperty.call(entry.cards, cardId))
        const latestCard = latestColumn?.cards[cardId]
        const latestDraft =
          Array.from(document.querySelectorAll<HTMLTextAreaElement>('textarea[data-composer-card-id]')).find(
            (element) => element.dataset.composerCardId === cardId,
          )?.value ?? latestCard?.draft ?? ''
        const latestPane = latestColumn ? findPaneForTab(latestColumn.layout, cardId) : null
        if (
          !latestColumn ||
          !latestCard ||
          !latestPane ||
          latestCard.status !== card.status ||
          latestCard.messages.length !== card.messages.length ||
          latestDraft.trim() !== '' ||
          (queuedSendRequestsRef.current.get(cardId)?.length ?? 0) > 0
        ) {
          exit.cancel()
          console.info(`[confident-close] kept card ${cardId} open: changed during exit animation`)
          return
        }

        const knownEntryIds = new Set(latest.sessionHistory.map((entry) => entry.id))
        return closeTabRef.current(latestColumn.id, latestPane.id, cardId).then(() => {
          const after = appStateRef.current
          if (after.columns.some((entry) => Object.prototype.hasOwnProperty.call(entry.cards, cardId))) {
            // 没真关掉（卡还在）：撤掉退场标记，否则 tab 和面板会永久停在淡出态。
            exit.cancel()
            return
          }
          // 归档条目的 id 是关闭时新生成的：从关闭前后的差集里认，供通知上的「恢复」使用。
          const archived = after.sessionHistory.find(
            (entry) => !knownEntryIds.has(entry.id) && entry.workspacePath === column.workspacePath,
          )
          console.info(`[confident-close] closed card ${cardId}`)
          const notice = {
            id: createId(),
            columnId: column.id,
            workspacePath: column.workspacePath,
            title: archived?.title ?? card.title,
            summary: decision.summary,
            entryId: archived?.id,
            sessionId: archived?.sessionId ?? card.sessionId,
          }
          setConfidentCloseNotices((current) => [notice, ...current].slice(0, 5))
          updateConfidentCloseLog((current) =>
            appendConfidentCloseLog(current, { ...notice, closedAt: new Date().toISOString() }),
          )
        })
      })
    }, wakeTimerCompletionStabilityMs + 400)
    confidentCloseTimersRef.current.set(cardId, timer)
  }
  scheduleConfidentCloseRef.current = scheduleConfidentClose

  const hasPendingChatWork = useCallback((id: string) =>
    activeStreamsRef.current.has(id) || fallbackRetryRef.current.has(id) ||
    streamRecoveryRetrySchedulerRef.current.isPending(id) || pendingAskUserDuringStreamRef.current.has(id) ||
    !!queuedSendRequestsRef.current.get(id)?.length || stopCompletionFallbackTimersRef.current.has(id) ||
    confidentCloseTimersRef.current.has(id), [])

  const updateTarget = updateResult?.hasUpdate && updateResult.assetUrl &&
    (updateStatus === 'ready' || updateStatus === 'downloading' || updateStatus === 'checking')
    ? JSON.stringify([updateResult.latestVersion, updateResult.assetUrl, updateResult.assetDigest]) : undefined
  const { scheduled, toggle: toggleIdleUpdate } = useIdleUpdate({
    target: updateTarget,
    ready: updateStatus === 'ready',
    isBusy: () => {
      if (loadStatus !== 'ready' || startupRecovery || recentCrashRecovery || interruptedSessionRecovery ||
        onboardingOpen || pendingTurnStartsRef.current.size || document.querySelector('.text-editor-status[data-unsaved]')) return true
      const columns = appStateRef.current.columns
      const cards = columns.flatMap(column => Object.values(column.cards))
      return !isAllAgentWorkComplete({
        activeStreamCount: activeStreamsRef.current.size,
        queuedSendCount: queuedSendRequestsRef.current.size,
        cards,
      }) || cards.some(card => hasPendingChatWork(card.id)) ||
        columns.some(column => Object.values(column.cards).some(card => isCardRuntimeActive(card, column.cards)))
    },
    save: async () => {
      if (hasUnsavedCachedText()) return false
      flushPendingState()
      const state = appStateRef.current
      return await persistImmediately(state) && state === appStateRef.current && !hasUnsavedCachedText()
    },
    install: handleInstallUpdate,
  })

  const readIdleArchiveState = useCallback(() => appStateRef.current, [])
  const idleArchive = useIdleArchive({
    state: appState, read: readIdleArchiveState, blocked: hasPendingChatWork,
    ready: loadStatus === 'ready' && !startupRecovery && !recentCrashRecovery && !interruptedSessionRecovery && !onboardingOpen,
    apply: applyAction, persist: persistImmediately,
  })

  const dismissConfidentCloseNotice = (noticeId: string) =>
    setConfidentCloseNotices((current) => current.filter((entry) => entry.id !== noticeId))

  const cancelRemoteSessionClose = useCallback(() => setRemoteCloseConfirmTargets([]), [])
  const confirmRemoteSessionClose = () => {
    const targets = remoteCloseConfirmTargets
    setRemoteCloseConfirmTargets([])
    for (const { columnId, paneId, cardIds } of targets) {
      void closeTab(columnId, paneId, cardIds, { remoteCloseConfirmed: true })
    }
  }

  useEffect(() => {
    const handleShortcut = (event: KeyboardEvent) => {
      const ctrl = event.ctrlKey || event.metaKey
      if (!ctrl) return

      const target = resolvePaneTarget()
      if (!target) return

      const column = appStateRef.current.columns.find((c) => c.id === target.columnId)
      if (!column) return

      const paneNode = findPaneInLayout(column.layout, target.paneId)
      if (!paneNode) return

      // 键盘的新建/切换都绕开 PaneView 的探针（那条挂在 activateTab 上），
      // 所以这里各自留证，否则用户用快捷键复现时 dump 里一片空白。
      const readTabSwitchCost = () => ({
        fromTabId: paneNode.activeTabId,
        fromDraftLength: (column.cards[paneNode.activeTabId ?? '']?.draft ?? '').length,
        streamingCardCount: Object.values(column.cards).filter(
          (card) => card.status === 'streaming',
        ).length,
      })

      if (event.key === 'w' || event.key === 'W') {
        event.preventDefault()
        if (paneNode.activeTabId) {
          void closeTabRef.current(target.columnId, target.paneId, paneNode.activeTabId)
        }
        return
      }

      if (event.key === 't' || event.key === 'T') {
        event.preventDefault()
        rememberPaneTarget(target.columnId, target.paneId)
        // Ctrl+T 记成 create 而不是 keyboard：决定开销的是 reducer 路径
        // （addTab 换掉 column.cards 引用），不是输入设备。
        measureTabSwitchForForensics({
          source: 'create',
          // 新卡 id 由 reducer 现场生成，此刻还不存在。
          toTabId: null,
          ...readTabSwitchCost(),
        })
        applyAction({ type: 'addTab', columnId: target.columnId, paneId: target.paneId })
        // Keyboard tab creation must focus the new composer just like the
        // pointer path does; the pane-local counter is bumped via this event.
        dispatchComposerFocusRequest(target.paneId)
        return
      }

      if (event.key === 'Tab') {
        event.preventDefault()
        const tabs = resolveVisiblePaneTabIds(
          paneNode.tabs,
          paneNode.activeTabId,
          column.cards,
          isRemoteTabsHidden(column.id),
        )
        if (tabs.length < 2) return
        const currentIndex = tabs.indexOf(paneNode.activeTabId)
        const nextIndex = event.shiftKey
          ? (currentIndex - 1 + tabs.length) % tabs.length
          : (currentIndex + 1) % tabs.length
        measureTabSwitchForForensics({
          source: 'keyboard',
          toTabId: tabs[nextIndex]!,
          ...readTabSwitchCost(),
        })
        applyAction({ type: 'setActiveTab', columnId: target.columnId, paneId: target.paneId, tabId: tabs[nextIndex]! })
        dispatchComposerFocusRequest(target.paneId)
        return
      }

      if (event.key === '\\') {
        event.preventDefault()
        applyAction({
          type: 'splitPane',
          columnId: target.columnId,
          paneId: target.paneId,
          direction: event.shiftKey ? 'vertical' : 'horizontal',
        })
        return
      }
    }

    window.addEventListener('keydown', handleShortcut)
    return () => window.removeEventListener('keydown', handleShortcut)
  }, [resolvePaneTarget, rememberPaneTarget, applyAction])

  const openCloseWorkspaceDialog = useCallback((columnId: string) => {
    setCloseWorkspaceError(null)
    setCloseWorkspaceDialogColumnId(columnId)
  }, [])

  const closeCloseWorkspaceDialog = useCallback(() => {
    if (closeWorkspacePending) {
      return
    }

    setCloseWorkspaceError(null)
    setCloseWorkspaceDialogColumnId(null)
  }, [closeWorkspacePending])

  const removeColumn = async (columnId: string) => {
    const column = getColumn(columnId)
    if (!column) {
      setCloseWorkspaceDialogColumnId(null)
      return
    }

    const workspaceCloseId = createId()

    // 三步顺序（flush → 快照 → 不可逆拆卸）被两条互斥约束夹住，整个编排连同它的决策
    // 注释都收在 app-helpers 的 runWorkspaceClose 里，由 tests/close-workspace 的顺序
    // 守卫钉住——这里只负责把副作用接上去。
    await runWorkspaceClose({
      cardIds: getOrderedColumnCards(column).map((card) => card.id),
      flushCardBuffers: (cardId) => {
        window.dispatchEvent(new Event(collectCardDraftEvent(cardId)))
        flushBufferedAssistantDeltaForCard(cardId)
        flushBufferedActivitiesForCard(cardId)
      },
      readColumn: () => getColumn(columnId) ?? column,
      shouldSnapshot: (liveColumn) => Boolean(liveColumn.workspacePath.trim()),
      saveSnapshot: async (liveColumn) => {
        // 不在这里做 streaming→idle 的收尾：saveClosedWorkspaceSnapshot 服务端侧已经
        // 无条件跑 normalizeClosedWorkspaceColumn 做同一件事，客户端再做一遍不仅是重复，
        // 还会让"streaming 但零消息"的空卡在服务端被误判成未动过的空卡而换掉模型。
        const compactedColumn = createQueuedPersistenceStateSnapshot({
          ...appStateRef.current,
          columns: [liveColumn],
        }).columns[0]!
        await saveClosedWorkspaceSnapshot({
          closeId: workspaceCloseId,
          closedAt: new Date().toISOString(),
          column: compactedColumn,
        })
      },
      clearQueuedSends: discardRuntimeQueues,
      closeStream: async (cardId) => {
        await closeStream(cardId, true)
        forgetContextUsage(cardId)
        autoCompactAttemptedRef.current.delete(cardId)
      },
      removeColumn: () => applyAction({ type: 'removeColumn', columnId, workspaceCloseId }),
    })

    setCloseWorkspaceDialogColumnId(null)
  }

  const confirmCloseWorkspace = async () => {
    if (!closeWorkspaceDialogColumnId || closeWorkspacePending) {
      return
    }

    setCloseWorkspacePending(true)
    setCloseWorkspaceError(null)
    try {
      await removeColumn(closeWorkspaceDialogColumnId)
    } catch (error) {
      console.error('[workspace] Failed to preserve the closed workspace snapshot.', error)
      setCloseWorkspaceError(
        errorMessage(
          error,
          appState.settings.language === 'zh-CN'
            ? '保存工作区标签失败，工作区尚未关闭，请重试。'
            : 'Failed to save the workspace tabs. The workspace was not closed; please try again.',
        ),
      )
    } finally {
      setCloseWorkspacePending(false)
    }
  }

  const stopCard = async (cardId: string) => {
    await requestStopForCard(cardId, 'manual')
  }


  const handleReset = async () => {
    await Promise.all([...activeStreamsRef.current.keys()].map((cardId) => closeStream(cardId, true)))
    queuedSendRequestsRef.current.clear()
    queuedSendEdits.current.clear()
    setQueuedSendSummaries(new Map())
    queueFollowUpDuringStreamRef.current.clear()
    pendingAskUserDuringStreamRef.current.clear()
    stopCompletionFallbackTimersRef.current.forEach(({ timer }) => window.clearTimeout(timer))
    stopCompletionFallbackTimersRef.current.clear()
    wakeTimerCompletionTimersRef.current.forEach((timer) => window.clearTimeout(timer))
    wakeTimerCompletionTimersRef.current.clear()
    pendingTurnStartsRef.current.clear()
    confidentCloseTimersRef.current.forEach((timer) => window.clearTimeout(timer))
    confidentCloseTimersRef.current.clear()
    if (allAgentsDoneSoundTimerRef.current !== null) {
      window.clearTimeout(allAgentsDoneSoundTimerRef.current)
      allAgentsDoneSoundTimerRef.current = null
    }
    workspaceDoneSoundTimersRef.current.forEach((timer) => window.clearTimeout(timer))
    workspaceDoneSoundTimersRef.current.clear()

    try {
      const state = await resetState()
      setProviders([])
      commitLoadedState(state)
    } catch {
      setSaveStatus('error')
    }
  }

  const handleResolveStartupRecovery = useCallback(async (optionId: string) => {
    setStateRecoveryPending(true)
    setStateRecoveryError(null)
    clearTransientRuntimeState()

    try {
      const response = await resolveStateRecoveryOption({ optionId })
      commitLoadedState(response.state, response.recovery)
      if (!response.recovery.startup && !response.recovery.recentCrash) {
        attachStreamsForState(response.state)
      }
    } catch (error) {
      setStateRecoveryError(
        errorMessage(
          error,
          appState.settings.language === 'zh-CN'
            ? '恢复失败，请换一个状态版本再试。'
            : 'Failed to restore the selected state. Try another option.',
        ),
      )
    } finally {
      setStateRecoveryPending(false)
    }
  }, [
    appState.settings.language,
    attachStreamsForState,
    clearTransientRuntimeState,
    commitLoadedState,
  ])

  const handleDismissRecentCrash = useCallback(async () => {
    setRecentCrashActionPending(true)
    setRecentCrashActionError(null)

    try {
      await dismissRecentCrashRecovery()
      setRecentCrashRecovery(null)
    } catch (error) {
      setRecentCrashActionError(
        errorMessage(
          error,
          appState.settings.language === 'zh-CN'
            ? '清除最近会话恢复提示失败，请稍后再试。'
            : 'Failed to dismiss the recent-session recovery notice. Please try again.',
        ),
      )
    } finally {
      setRecentCrashActionPending(false)
    }
  }, [appState.settings.language])

  const handleRestoreRecentCrashSessions = useCallback(async () => {
    if (!recentCrashRecovery) {
      return
    }

    setRecentCrashActionPending(true)
    setRecentCrashActionError(null)

    try {
      const restoredEntries = await Promise.all(
        recentCrashRecovery.sessionHistoryEntryIds.map(async (entryId) => {
          const response = await loadSessionHistoryEntry({ entryId })
          return response.entry
        }),
      )
      const restoreActions: IdeAction[] = []

      for (const entry of restoredEntries) {
        const columnId = findSessionRestoreColumnId(appStateRef.current, entry)
        if (!columnId) {
          continue
        }

        restoreActions.push({
          type: 'importExternalSession',
          columnId,
          entry,
        })
      }

      restoreActions.push({
        type: 'removeSessionHistory',
        entryIds: restoredEntries.map((entry) => entry.id),
      })
      const nextState = applyActions(restoreActions)
      persistImmediately(nextState)
      updateLatestKnownAppState(nextState)
      await dismissRecentCrashRecovery()
      setRecentCrashRecovery(null)
    } catch (error) {
      setRecentCrashActionError(
        errorMessage(
          error,
          appState.settings.language === 'zh-CN'
            ? '恢复最近会话失败，请稍后再试。'
            : 'Failed to restore the recent sessions. Please try again.',
        ),
      )
    } finally {
      setRecentCrashActionPending(false)
    }
  }, [
    appState.settings.language,
    applyActions,
    persistImmediately,
    recentCrashRecovery,
  ])

  const loadHistoryForNewCard = useCallback(
    (entryId: string, cardId: string, hit?: SessionHistoryHit) => resolveSessionHistoryEntryForRestore({
      entryId,
      hit,
      state: appStateRef.current,
      loadEntry: async request => {
        // 刚关闭的长会话在内存中只有尾部；先确保完整正文可供新卡移交。
        const current = appStateRef.current
        if (current.sessionHistory.some(e => e.id === entryId && e.compactedFromCardId) &&
            !await persistImmediately(current)) throw new Error('History not saved')
        return loadSessionHistoryEntry({ ...request, restoreCardId: cardId })
      },
    }),
    [persistImmediately],
  )

  const handleContinueLoopRun = async (columnId: string, card: ChatCard, run: number) => {
    const column = getColumn(columnId)
    const batch = card.repeatLoopBatch
    const result = getRepeatLoopResult(batch, run)
    if (!column || !batch || !result?.messageId) return false
    const branchCardId = createId()
    const entry = result.archiveEntryId ? await loadHistoryForNewCard(result.archiveEntryId, branchCardId) : undefined
    if (entry && !isSameWorkspacePath(column.workspacePath, entry.workspacePath)) return false
    const prefix = !entry && isMessageWindowTrimmed(card)
      ? (await loadCompactedCardHistory({ cardId: batch.historyKey })).snapshot?.messages : undefined
    const source = resolveRepeatLoopForkSource(card, run, entry, prefix)
    const answer = source?.messages.at(-1)
    if (!source || !answer) return false
    const forkedSessionId = source.sessionId && answer.role === 'assistant' && result.reply
      ? await forkProviderSession({
          accountId: sessionAccount(source),
          provider: source.provider,
          workspacePath: column.workspacePath,
          sessionId: source.sessionId,
          forkPoint: { content: answer.content, createdAt: answer.createdAt, afterAssistant: true },
        }).catch(() => null)
      : null
    const target = getColumn(columnId)
    if (!target || !isSameWorkspacePath(target.workspacePath, column.workspacePath)) return false
    const next = applyAction({
      type: 'forkRepeatLoopRun', columnId, cardId: card.id, branchCardId, run, source,
      forkedSessionId: forkedSessionId ?? undefined,
    })
    if (!next.columns.find(c => c.id === columnId)?.cards[branchCardId]) return false
    persistAfterAction('forkRepeatLoopRun', next)
    return true
  }

  const handleRestoreSession = useCallback(
    async (columnId: string, entryId: string, hit?: SessionHistoryHit, archived = false) => {
      let stage: 'load' | 'save' | 'cleanup' = 'load'
      setHistoryRestoreError(null)
      try {
        const column = getColumn(columnId)
        if (!column) throw new Error('Workspace not open')
        const paneId = resolveColumnPaneTarget(columnId) ?? getFirstPane(column.layout).id
        const cardId = createId()
        const restoringArchive = archived || entryId.startsWith('idle-')
        const entry = await loadHistoryForNewCard(entryId, cardId, hit)
        // Loading a deep archive is async. Don't consume it if its project closed or changed meanwhile.
        const target = getColumn(columnId)
        if (!target || !isSameWorkspacePath(target.workspacePath, entry.workspacePath) ||
          !isSameWorkspacePath(column.workspacePath, target.workspacePath)) throw new Error('Workspace changed')
        const actions: IdeAction[] = [
          {
            type: 'importExternalSession',
            columnId,
            paneId,
            cardId,
            entry,
          },
          {
            type: 'removeSessionHistory',
            entryIds: [entryId],
          },
        ]
        const nextState = applyActions(actions)

        updateLatestKnownAppState(nextState)
        if (!nextState.columns.find(c => c.id === columnId)?.cards[cardId]) throw new Error('Missing restored tab')
        if (restoringArchive || entry.archiveKind) {
          stage = 'save'
          if (!await persistImmediately(nextState)) throw new Error('Save failed')
          stage = 'cleanup'
          const finish = window.electronAPI?.finishArchiveRestore
          if (!finish) throw new Error('Archive cleanup unavailable')
          await finish({kind:'chat',entryId,cardId})
          return true
        }
        persistAfterActions(actions, nextState)
        void hideInternalSessionHistory({
          entryId,
          provider: entry.provider,
          sessionId: entry.sessionId,
        }).catch(error => console.error('[history] Failed to hide restored entry.', error))
        return true
      } catch (error) {
        setHistoryRestoreError(stage)
        console.error('[history] Failed to restore archived session.', error)
        return false
      }
    },
    [applyActions, getColumn, loadHistoryForNewCard, persistImmediately, persistAfterActions, resolveColumnPaneTarget],
  )

  const restoreConfidentClosedSession = (notice: {
    id?: string
    columnId: string
    workspacePath: string
    title?: string
    closedAt?: string
    entryId?: string
    sessionId?: string
  }) => {
    // 工作区已经关了就不动，会话留在历史里等用户自己恢复。
    const targetColumn =
      getColumn(notice.columnId) ??
      appStateRef.current.columns.find((entry) => entry.workspacePath === notice.workspacePath)
    const resolvedEntryId = resolveConfidentCloseHistoryEntryId(appStateRef.current.sessionHistory, {
      entryId: notice.entryId,
      sessionId: notice.sessionId,
      workspacePath: notice.workspacePath,
      title: notice.title ?? '',
      closedAt: notice.closedAt ?? '',
    })
    if (!resolvedEntryId || !targetColumn) {
      return
    }
    handleRestoreSession(targetColumn.id, resolvedEntryId)
    setConfidentCloseNotices((current) =>
      current.filter(
        (entry) =>
          entry.entryId !== resolvedEntryId &&
          (notice.entryId === undefined || entry.entryId !== notice.entryId) &&
          (notice.id === undefined || entry.id !== notice.id),
      ),
    )
    updateConfidentCloseLog((current) =>
      markConfidentCloseLogRestored(current, resolvedEntryId, new Date().toISOString(), notice.id),
    )
  }

  const handleDeleteHistoryEntry = useCallback(
    async (entry: SessionHistoryEntry) => {
      // 先排空刚关闭标签的保存，避免删除后旧快照又写回正文。
      if (!await persistImmediately(appStateRef.current)) throw new Error('Save failed')
      await deleteInternalSessionHistory({
        entryId: entry.id, provider: entry.provider, sessionId: entry.sessionId,
      })
      const nextState = applyAction({ type: 'removeSessionHistory', entryIds: [entry.id] })
      updateLatestKnownAppState(nextState)
      await persistImmediately(nextState)
    },
    [applyAction, persistImmediately],
  )

  const handleArchiveHistoryEntry = useCallback(
    async (entry: SessionHistoryEntry) => {
      const archive = window.electronAPI?.archiveHistoryEntry
      if (!archive) throw new Error('Archive unavailable')
      // 刚关闭的标签可能仍在等待首次保存。正文及索引都落盘后，才移除最近列表的预览。
      if (!await persistImmediately(appStateRef.current)) throw new Error('Save failed')
      await archive(entry.id)
      const nextState = applyAction({type:'removeSessionHistory', entryIds:[entry.id]})
      updateLatestKnownAppState(nextState)
      await persistImmediately(nextState)
    },
    [applyAction, persistImmediately],
  )

  const handleDismissInterruptedSessions = useCallback(() => {
    if (!interruptedSessionRecovery || interruptedSessionResumeFlightRef.current) {
      return
    }

    setInterruptedSessionActionPending(true)
    setInterruptedSessionActionError(null)

    try {
      const actions: IdeAction[] = interruptedSessionRecovery.entries.map((entry) => ({
        type: 'updateCard',
        columnId: entry.columnId,
        cardId: entry.cardId,
        patch: { status: 'idle' as const, streamId: undefined },
      }))
      const nextState = applyActions(actions)
      persistAfterActions(actions, nextState)
      updateLatestKnownAppState(nextState)
      setInterruptedSessionRecovery(null)
    } catch (error) {
      setInterruptedSessionActionError(
        errorMessage(
          error,
          appState.settings.language === 'zh-CN'
            ? '清除中断会话提示失败，请稍后再试。'
            : 'Failed to dismiss the interrupted-session recovery notice. Please try again.',
        ),
      )
    } finally {
      setInterruptedSessionActionPending(false)
    }
  }, [
    appState.settings.language,
    applyActions,
    interruptedSessionRecovery,
    persistAfterActions,
  ])

  const handleResumeInterruptedSessions = useCallback(async () => {
    if (!interruptedSessionRecovery || !claimSingleFlight(interruptedSessionResumeFlightRef)) {
      return
    }

    setInterruptedSessionActionPending(true)
    setInterruptedSessionActionError(null)

    try {
      const unrecoverableEntries = interruptedSessionRecovery.entries.filter((entry) => !entry.recoverable)
      if (unrecoverableEntries.length > 0) {
        const actions: IdeAction[] = unrecoverableEntries.map((entry) => ({
          type: 'updateCard',
          columnId: entry.columnId,
          cardId: entry.cardId,
          patch: { status: 'idle' as const, streamId: undefined },
        }))
        const nextState = applyActions(actions)
        persistAfterActions(actions, nextState)
        updateLatestKnownAppState(nextState)
      }

      const recoverableEntries = interruptedSessionRecovery.entries.filter((entry) => entry.recoverable)
      for (let index = 0; index < recoverableEntries.length; index += maxConcurrentInterruptedSessionResumes) {
        const batch = recoverableEntries.slice(index, index + maxConcurrentInterruptedSessionResumes)
        await Promise.all(batch.map((entry) => resumeInterruptedSession(entry)))

        if (index + maxConcurrentInterruptedSessionResumes < recoverableEntries.length) {
          await delayInterruptedSessionResumeBatch()
        }
      }

      setInterruptedSessionRecovery(null)
    } catch (error) {
      setInterruptedSessionActionError(
        errorMessage(
          error,
          appState.settings.language === 'zh-CN'
            ? '恢复中断会话失败，请稍后再试。'
            : 'Failed to resume the interrupted sessions. Please try again.',
        ),
      )
    } finally {
      setInterruptedSessionActionPending(false)
      interruptedSessionResumeFlightRef.current = false
    }
  }, [
    appState.settings.language,
    applyActions,
    interruptedSessionRecovery,
    persistAfterActions,
    resumeInterruptedSession,
  ])

  const handleRunSetup = useCallback(async (cli: SetupRunRequest['cli'] = 'all') => {
    setSettingsNotice(null)
    setSetupStatusPending(true)

    try {
      setSetupRunScope(cli === 'all' ? 'full' : 'partial')
      const next = await runEnvironmentSetup({ cli })
      setSetupStatus(next)
      setSetupReadFailed(false)
      await checkSetupResult(next)
    } catch (error) {
      setSetupStatus({ state: 'error', message: errorMessage(error, text.unexpectedError), logs: [] })
    } finally {
      setSetupStatusPending(false)
    }
  }, [checkSetupResult, text.unexpectedError])

  const handleUpdateCli = useCallback(async (overrideVersion?: string) => {
    setSettingsNotice(null)
    setSetupStatusPending(true)

    try {
      setSetupRunScope('partial')
      const next = await runEnvironmentSetup({
        mode: 'update-cli',
        cli: cliUpdateTarget,
        version: (overrideVersion ?? cliUpdateVersion).trim() || 'latest',
      })
      setSetupStatus(next)
      setSetupReadFailed(false)
      await checkSetupResult(next)
    } catch (error) {
      setSetupStatus({
        state: 'error',
        message: errorMessage(error, text.unexpectedError),
        logs: [],
      })
    } finally {
      setSetupStatusPending(false)
    }
  }, [checkSetupResult, cliUpdateTarget, cliUpdateVersion, text.unexpectedError])

  const setGuideLanguage = useCallback(
    (language: AppState['settings']['language']) => {
      setOnboardingLanguage(language)
    },
    [],
  )

  const saveOnboardingAccount = useCallback(() => {
    const apiKey = onboardingAccountDraft.apiKey.trim()
    if (!apiKey) {
      return
    }
    const provider = onboardingAccountDraft.provider
    const profiles = appStateRef.current.settings.providerProfiles[provider].profiles
    const profile = {
      id: crypto.randomUUID(),
      name: onboardingAccountDraft.name.trim() || `${getProviderLabel(onboardingLanguage, provider)} ${profiles.length + 1}`,
      baseUrl: onboardingAccountDraft.baseUrl.trim(),
      apiKey,
    }
    const actions: IdeAction[] = [
      { type: 'upsertProviderProfile', provider, profile },
      { type: 'setActiveProviderProfile', provider, profileId: profile.id },
    ]
    persistAfterActions(actions, applyActions(actions))
    setOnboardingAccountState('connected')
    setOnboardingImportError(null)
  }, [applyActions, onboardingAccountDraft, onboardingLanguage, persistAfterActions])

  const refreshEnvironmentHealth = useCallback(async () => {
    await Promise.all([
      loadOnboarding().catch(() => undefined),
      syncProviderStatuses(),
      fetchCliCompatStatus()
        .then((status) => setCliCompatStatus(status))
        .catch(() => undefined),
    ])
  }, [loadOnboarding, syncProviderStatuses])

  useEffect(() => {
    let disposed = false
    const refresh = () => {
      void fetchCliCompatStatus()
        .then((status) => { if (!disposed) setCliCompatStatus(status) })
        .catch(() => undefined)
    }
    refresh()
    const timer = window.setInterval(refresh, 3600_000)
    return () => {
      disposed = true
      window.clearInterval(timer)
    }
  }, [settingsOpen])

  // 09-25 用户报「下载兼容版」点了没反应：体检卡的修复按钮只触发后台 npm 下载就返回，
  // 这里原先不轮询，按钮立刻恢复、失败也不提示，看起来像没点上。进行中轮询到结束，失败进 settingsNotice。
  const cliCompatRunning = cliCompatStatus?.entries.some((entry) => entry.task?.status === 'running') ?? false
  const cliCompatPreviousTasksRef = useRef<Record<string, string | null>>({})
  useEffect(() => {
    if (!cliCompatRunning) return
    const timer = window.setInterval(() => {
      fetchCliCompatStatus()
        .then((status) => setCliCompatStatus(status))
        .catch(() => undefined)
    }, 1500)
    return () => window.clearInterval(timer)
  }, [cliCompatRunning])
  useEffect(() => {
    const previous = cliCompatPreviousTasksRef.current
    const current = Object.fromEntries(
      (cliCompatStatus?.entries ?? []).map((entry) => [entry.provider, entry.task?.status ?? null]),
    ) as Record<string, string | null>
    const transitions = Object.keys(current).filter(
      (provider) => previous[provider] === 'running' && current[provider] !== 'running',
    )
    const failedProvider = transitions.find((provider) => current[provider] === 'failed')
    if (failedProvider) {
      const failed = cliCompatStatus?.entries.find((entry) => entry.provider === failedProvider)
      setSettingsNotice(failed?.task?.message ?? text.unexpectedError)
    }
    if (transitions.length > 0) {
      void syncProviderStatuses()
    }
    cliCompatPreviousTasksRef.current = current
  }, [cliCompatStatus, syncProviderStatuses, text.unexpectedError])
  const focusSettingsItem = useCallback((id: string) => {
    setSettingsFocusRequest((current) => ({ id, token: (current?.token ?? 0) + 1 }))
  }, [])

  const openPiSetup = useCallback(() => {
    setActiveTopTab('settings')
    focusSettingsItem('cli-compat')
  }, [focusSettingsItem, setActiveTopTab])
  const piNeedsSetup = cliCompatStatus?.entries.some(entry => entry.provider === 'pi' && cliCompatNeedsAction(entry))

  // 新手引导：输入框聚焦或发送时发现没装 CLI，弹「需要先安装」对话框（见 src/cli-missing-prompt.ts）。
  const [cliMissingProvider, setCliMissingProvider] = useState<Provider | null>(null)
  const [cliInstallRequested, setCliInstallRequested] = useState(false)
  const cliMissingInstallState = cliMissingProvider && providerByName[cliMissingProvider]?.available
    ? 'success'
    : setupReadFailed || setupStatus?.state === 'unsupported' ? 'error'
    : setupStatus?.state === 'running' || (cliInstallRequested && setupStatusPending) ? 'running'
    : cliInstallRequested ? 'error' : 'idle'
  const cliMissingPromptedRef = useRef(new Set<Provider>())
  const cliMissingProvidersRef = useRef(providerByName)
  cliMissingProvidersRef.current = providerByName

  useEffect(() => {
    const handler = (event: Event) => {
      const { provider, trigger } = (event as CustomEvent<CliMissingEventDetail>).detail
      const status = cliMissingProvidersRef.current[provider] as ProviderStatus | undefined
      const alreadyPrompted = cliMissingPromptedRef.current.has(provider)
      if (!shouldPromptCliMissing({ status, trigger, alreadyPrompted })) return
      cliMissingPromptedRef.current.add(provider)
      setCliInstallRequested(false)
      setCliMissingProvider(provider)
    }
    window.addEventListener(CLI_MISSING_EVENT, handler)
    return () => window.removeEventListener(CLI_MISSING_EVENT, handler)
  }, [])

  useEffect(() => {
    const onOpenSettings = (event: Event) => {
      const target = (event as CustomEvent<OpenSettingsTarget>).detail
      if (!target) return
      if (target.tab === 'routing') {
        setActiveTopTab('routing')
        return
      }
      setActiveTopTab('settings')
      if (target.itemId) {
        focusSettingsItem(target.itemId)
      }
    }

    const onPickWorkspace = (event: Event) => {
      const { columnId } = (event as CustomEvent<PickWorkspaceEventDetail>).detail ?? {}
      if (!columnId) return
      const openFolderDialog = (
        window as Window & typeof globalThis & {
          electronAPI?: { openFolderDialog?: () => Promise<string | null> }
        }
      ).electronAPI?.openFolderDialog

      const focusColumnPathInput = () => {
        const columnEl = Array.from(document.querySelectorAll<HTMLElement>('.workspace-column')).find(
          (node) => node.dataset.columnId === columnId,
        )
        const input = columnEl?.querySelector<HTMLInputElement>('.workspace-path-input')
        if (input) {
          input.focus()
          return
        }
        columnEl?.querySelector<HTMLButtonElement>('.column-title-btn')?.click()
      }

      if (typeof openFolderDialog !== 'function') {
        focusColumnPathInput()
        return
      }

      void openFolderDialog()
        .then((picked) => {
          if (!picked) {
            focusColumnPathInput()
            return
          }
          openWorkspacePath(columnId, picked)
          applyAction({ type: 'recordRecentWorkspace', path: picked })
        })
        .catch(() => {
          focusColumnPathInput()
        })
    }

    window.addEventListener(OPEN_SETTINGS_EVENT, onOpenSettings)
    window.addEventListener(PICK_WORKSPACE_EVENT, onPickWorkspace)
    return () => {
      window.removeEventListener(OPEN_SETTINGS_EVENT, onOpenSettings)
      window.removeEventListener(PICK_WORKSPACE_EVENT, onPickWorkspace)
    }
  }, [applyAction, focusSettingsItem, openWorkspacePath, setActiveTopTab])

  const recheckSetup = () => {
    void loadSetup()
    void syncProviderStatuses()
  }

  const handleHealthFix = useCallback(
    async (fix: HealthFix) => {
      if (fix.kind === 'connect-account') {
        focusSettingsItem('account')
        return
      }
      if (fix.kind === 'install-cli') {
        focusSettingsItem('environment')
        await handleRunSetup()
        return
      }
      setHealthFixPending(true)
      try {
        const next =
          fix.kind === 'install-compat'
            ? await installCliCompat(fix.provider)
            : await setCliCompatActive(fix.provider, true)
        setCliCompatStatus(next)
        void syncProviderStatuses()
      } catch (error) {
        setSettingsNotice(errorMessage(error, text.unexpectedError))
      } finally {
        setHealthFixPending(false)
      }
    },
    [focusSettingsItem, handleRunSetup, syncProviderStatuses, text.unexpectedError],
  )

  const completeOnboarding = useCallback(() => {
    try {
      window.localStorage.setItem(onboardingStorageKey, 'done')
    } catch {
      // Ignore local storage failures and still let the user continue.
    }

    applyAction({
      type: 'updateSettings',
      patch: { language: onboardingLanguage },
    })
    setOnboardingOpen(false)
    setOnboardingCandidate(false)
    setOnboardingInitialized(true)
    setOnboardingImportError(null)
  }, [applyAction, onboardingLanguage])

  const handleOnboardingImport = useCallback(async () => {
    setOnboardingImportError(null)

    try {
      const result = await runCcSwitchImport({ mode: 'default' }, onboardingLanguage)
      setOnboardingImportState('imported')
      setOnboardingImportNotice(result.summary)
    } catch (error) {
      setOnboardingImportError(errorMessage(error, getRoutingImportText(onboardingLanguage).importError))
    }
  }, [onboardingLanguage, runCcSwitchImport])

  const setupHeadline =
    setupStatus?.state === 'running'
      ? panelText.setupRunning
      : setupStatus?.state === 'success'
        ? panelText.setupSuccess
        : setupStatus?.state === 'error'
          ? panelText.setupError
          : setupStatus?.state === 'unsupported'
            ? panelText.setupUnsupported
            : onboardingStatusPending || !onboardingStatus
              ? panelText.setupLoading
              : onboardingStatus.environment.checks.some((check) => !check.available && !check.optional)
                ? panelText.setupDetectedMissing
                : panelText.setupIdle
  const setupLogs = setupStatus?.logs ?? []
  const hasRunSetup = (setupStatus?.state ?? 'idle') !== 'idle'
  const hasSetupLogs = setupLogs.length > 0
  const missingEnvironmentChecks = useMemo(
    () => onboardingStatus?.environment.checks.filter((check) => !check.available && !check.optional) ?? [],
    [onboardingStatus],
  )
  const hasMissingEnvironmentChecks = missingEnvironmentChecks.length > 0
  const onboardingMissingTools = useMemo(
    () => missingEnvironmentChecks.map((check) => check.label).join(', '),
    [missingEnvironmentChecks],
  )
  const onboardingEnvironmentReady = Boolean(onboardingStatus?.environment.ready)
  const failedSetup = setupStatus?.state === 'error' || setupStatus?.state === 'unsupported' ? setupStatus : null
  const guideZh = onboardingLanguage === 'zh-CN'
  const recheckLabel = appState.settings.language === 'zh-CN' ? '重新检测' : 'Check again'
  const detectionMessage = (zh: boolean) => zh
    ? '暂时读不到安装状态。请重新检测，确认哪些工具已经装好。'
    : 'Setup status is unavailable. Check again to see which tools are installed.'
  const showSettingsSetupPanel =
    Boolean(onboardingStatus) || setupReadFailed
  const setupStatusMessage =
    setupStatusPending
      ? panelText.setupLoading
      : hasMissingEnvironmentChecks
        ? panelText.setupReadyToInstall
        : panelText.setupIdle
  const onboardingHasUsableAccount = useMemo(
    () =>
      (['claude', 'codex', 'gemini'] as const).some((provider) => {
        if (!isCliRoutingEnabledFor(appState.settings, provider)) return true
        const collection = appState.settings.providerProfiles[provider]
        const active = collection.profiles.find((profile) => profile.id === collection.activeProfileId)
        return Boolean(active && (isCliLoginProfile(active) || active.apiKey.trim()))
      }),
    [appState.settings],
  )
  const onboardingStage: OnboardingStage = resolveOnboardingWizardStage({
    statusLoaded: !onboardingStatusPending && Boolean(onboardingStatus),
    environmentReady: onboardingEnvironmentReady,
    setupSkipped: onboardingSetupSkipped,
    importState: onboardingImportState,
    accountState: onboardingAccountState,
    hasUsableAccount: onboardingHasUsableAccount,
    modelState: onboardingModelState,
  })
  const wizardText = useMemo(() => getSettingsPanelText(onboardingLanguage).wizard, [onboardingLanguage])
  const settingsPanelCopy = useMemo(() => getSettingsPanelText(appState.settings.language), [appState.settings.language])
  const onboardingSetupSummary = onboardingSetupSkipped
    ? onboardingText.setupSkipped
    : onboardingEnvironmentReady
      ? onboardingText.environmentReady
      : setupReadFailed ? (guideZh ? '等待重新检测' : 'Waiting for a check')
      : onboardingMissingTools ? onboardingText.missingTools(onboardingMissingTools) : onboardingText.loadingDescription
  const onboardingImportSummary =
    onboardingImportState === 'imported' && onboardingImportNotice
      ? onboardingImportNotice
      : onboardingAccountState === 'connected'
        ? wizardText.accountConnected(getProviderLabel(onboardingLanguage, onboardingAccountDraft.provider))
        : onboardingImportState === 'skipped' || onboardingAccountState === 'skipped'
          ? wizardText.accountSkipped
          : onboardingHasUsableAccount
            ? wizardText.accountExisting
            : onboardingStatus?.ccSwitch.available
              ? onboardingText.ccSwitchDetected(onboardingStatus.ccSwitch.source ?? '~/.cc-switch/cc-switch.db')
              : wizardText.accountPending
  const onboardingModelSummary =
    onboardingModelState === 'confirmed'
      ? wizardText.modelConfirmed(
          appState.settings.requestModels.claude || DEFAULT_CLAUDE_MODEL,
          appState.settings.requestModels.codex || DEFAULT_CODEX_MODEL,
        )
      : wizardText.modelPending
  const needsCheck = setupReadFailed || (setupRunScope === 'full' && setupStatus?.state === 'success' && !onboardingEnvironmentReady && !onboardingStatusPending)
  const guideCheck = needsCheck && (onboardingStage === 'loading' || onboardingStage === 'setup')
  const checkMessage = (zh: boolean) => setupReadFailed ? detectionMessage(zh) : zh
    ? '安装已结束，但还有工具没检测到。请重新检测，仍未找到时退出并重新打开 Chill Vibe。'
    : 'Some tools are still missing after setup. Check again, then reopen Chill Vibe if needed.'
  const onboardingCurrentTitle =
    onboardingStage === 'loading'
      ? onboardingText.loadingTitle
      : onboardingStage === 'setup'
        ? onboardingText.setupStepTitle
        : onboardingStage === 'account'
          ? wizardText.accountTitle
          : onboardingStage === 'model'
            ? wizardText.modelTitle
            : onboardingText.completeTitle
  const onboardingCurrentDescription =
    onboardingStage === 'loading'
      ? onboardingText.loadingDescription
      : onboardingStage === 'setup'
        ? onboardingText.runningSetup
        : onboardingStage === 'account'
          ? wizardText.accountDescription
          : onboardingStage === 'model'
            ? wizardText.modelDescription
            : onboardingText.completeDescription
  const onboardingSetupButtonLabel =
    setupStatusPending || setupStatus?.state === 'running'
      ? onboardingText.installing
      : setupStatus?.state === 'error' || setupStatus?.state === 'unsupported'
        ? onboardingText.retrySetup
        : panelText.installMissingTools

  useEffect(() => {
    if (!onboardingOpen || onboardingStage !== 'setup') {
      onboardingAutoSetupStartedRef.current = false
      return
    }

    if (
      onboardingEnvironmentReady ||
      onboardingSetupSkipped ||
      setupStatusPending ||
      needsCheck ||
      setupStatus?.state === 'running' ||
      setupStatus?.state === 'error' ||
      setupStatus?.state === 'unsupported'
    ) {
      return
    }

    if (onboardingAutoSetupStartedRef.current) {
      return
    }

    onboardingAutoSetupStartedRef.current = true
    void handleRunSetup()
  }, [
    handleRunSetup,
    onboardingEnvironmentReady,
    needsCheck,
    onboardingOpen,
    onboardingSetupSkipped,
    onboardingStage,
    setupStatus?.state,
    setupStatusPending,
  ])

  // Sync weatherCityDraft when settings change externally
  useEffect(() => {
    setWeatherCityDraft(appState.settings.weatherCity)
  }, [appState.settings.weatherCity])

  // Click-outside to close weather city suggestions
  useEffect(() => {
    const handler = (e: MouseEvent) => {
      if (weatherCityWrapperRef.current && !weatherCityWrapperRef.current.contains(e.target as Node)) {
        setWeatherCitySuggestionsOpen(false)
      }
    }
    document.addEventListener('mousedown', handler)
    return () => document.removeEventListener('mousedown', handler)
  }, [])

  const handleWeatherCityInput = (value: string) => {
    setWeatherCityDraft(value)
    setWeatherCitySelectedIndex(0)
    window.clearTimeout(weatherCityTimerRef.current)

    if (!value.trim()) {
      setWeatherCitySuggestions([])
      setWeatherCitySuggestionsOpen(false)
      applyAction({ type: 'updateSettings', patch: { weatherCity: '' } })
      return
    }

    weatherCityTimerRef.current = window.setTimeout(async () => {
      try {
        const results = await searchCities(value)
        setWeatherCitySuggestions(results)
        setWeatherCitySuggestionsOpen(results.length > 0)
      } catch {
        setWeatherCitySuggestions([])
        setWeatherCitySuggestionsOpen(false)
      }
    }, 300)
  }

  const handleWeatherCitySelect = (suggestion: CitySuggestion) => {
    const label = [suggestion.name, suggestion.admin1, suggestion.country].filter(Boolean).join(', ')
    setWeatherCityDraft(label)
    setWeatherCitySuggestionsOpen(false)
    applyAction({ type: 'updateSettings', patch: { weatherCity: suggestion.name } })
  }

  const handleWeatherCityKeyDown = (e: React.KeyboardEvent) => {
    if (!weatherCitySuggestionsOpen || weatherCitySuggestions.length === 0) return
    if (e.key === 'ArrowDown') {
      e.preventDefault()
      setWeatherCitySelectedIndex((i) => Math.min(i + 1, weatherCitySuggestions.length - 1))
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      setWeatherCitySelectedIndex((i) => Math.max(i - 1, 0))
    } else if (e.key === 'Enter') {
      e.preventDefault()
      handleWeatherCitySelect(weatherCitySuggestions[weatherCitySelectedIndex])
    } else if (e.key === 'Escape') {
      setWeatherCitySuggestionsOpen(false)
    }
  }

  const renderWithPrimer = (content: ReactNode) => (
    <ThemeProvider colorMode={resolvedTheme}>
      <BaseStyles>{content}</BaseStyles>
    </ThemeProvider>
  )

  const selectedAppFontFamilyCss = resolveAppFontFamilyCss(appState.settings.fontFamily)
  const renderFontFamilySettings = (selectId: string) => (
    <div className="settings-section">
      <label className="settings-field" htmlFor={selectId}>
        <span>{text.fontFamily}</span>
        <select
          id={selectId}
          className="control settings-input"
          value={appState.settings.fontFamily}
          onChange={(event) =>
            applyAction({
              type: 'updateSettings',
              patch: { fontFamily: event.target.value as AppState['settings']['fontFamily'] },
            })
          }
        >
          {appFontFamilyOptions.map((option) => (
            <option key={option.value} value={option.value}>
              {appState.settings.language === 'en' ? option.labelEn : option.label}
            </option>
          ))}
        </select>
      </label>
      <div
        className="font-preview-card"
        style={{ fontFamily: selectedAppFontFamilyCss }}
        aria-label={appState.settings.language === 'en' ? 'Font preview' : '字体预览'}
      >
        <div className="font-preview-title">
          {appState.settings.language === 'en' ? 'Preview' : '预览'}
        </div>
        <div className="font-preview-sample">你好 Chill Vibe · The quick brown fox jumps over 12345</div>
        <div className="font-preview-meta">Aa Bb Cc · 中文字体测试 · 0O1lI</div>
      </div>
    </div>
  )

  const renderConfidentCloseSettings = () => (
    <div className="codex-safety-settings">
      <div className="settings-hover-detail">
        <label className="settings-toggle" htmlFor="settings-confident-close">
          <span>{text.confidentCloseLabel}</span>
          <input
            id="settings-confident-close"
            type="checkbox"
            aria-describedby="settings-confident-close-note"
            checked={appState.settings.confidentCloseEnabled}
            onChange={(event) =>
              applyAction({
                type: 'updateSettings',
                patch: { confidentCloseEnabled: event.target.checked },
              })
            }
          />
        </label>
        <p
          id="settings-confident-close-note"
          className="settings-note settings-hover-note"
          role="tooltip"
        >
          {text.confidentCloseNote}
        </p>
      </div>
    </div>
  )

  const formatConfidentCloseTime = (iso: string) => {
    const date = new Date(iso)
    if (Number.isNaN(date.getTime())) {
      return ''
    }
    return date.toLocaleString(appState.settings.language === 'zh-CN' ? 'zh-CN' : 'en', {
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    })
  }

  const toggleConfidentCloseTray = (button: HTMLElement) => {
    if (confidentCloseTrayAnchor) {
      setConfidentCloseTrayAnchor(null)
      return
    }
    const rect = button.getBoundingClientRect()
    // 徽标在顶栏靠左：按右边缘往左展开会让弹层左半截出窗口（12-02 截图实测），改为从徽标左缘往右展开并夹在窗口内。
    const trayWidth = Math.min(416, window.innerWidth - 16)
    const left = Math.max(8, Math.min(rect.left, window.innerWidth - trayWidth - 8))
    setConfidentCloseTrayAnchor({ top: rect.bottom + 6, left })
  }

  const renderConfidentCloseTray = () => {
    if (!confidentCloseTrayAnchor || confidentCloseLog.length === 0) {
      return null
    }
    return (
      <>
        <div className="confident-close-tray-backdrop" onClick={() => setConfidentCloseTrayAnchor(null)} />
        <div
          className="confident-close-tray"
          role="dialog"
          aria-label={text.confidentCloseLogTitle}
          style={{ top: confidentCloseTrayAnchor.top, left: confidentCloseTrayAnchor.left }}
          onKeyDown={(event) => {
            if (event.key === 'Escape') {
              setConfidentCloseTrayAnchor(null)
            }
          }}
        >
          {renderConfidentCloseLog()}
        </div>
      </>
    )
  }

  const renderConfidentCloseLog = () => {
    return (
      <div className="confident-close-log" data-testid="confident-close-log">
        <div className="confident-close-log-head">
          <span className="confident-close-log-title">{text.confidentCloseLogTitle}</span>
          {confidentCloseLog.length > 0 ? (
            <button
              type="button"
              className="confident-close-log-clear"
              onClick={() => {
                updateConfidentCloseLog(() => [])
                setConfidentCloseTrayAnchor(null)
              }}
            >
              {text.confidentCloseLogClear}
            </button>
          ) : null}
        </div>
        {confidentCloseLog.length === 0 ? (
          <p className="settings-note confident-close-log-empty">{text.confidentCloseLogEmpty}</p>
        ) : (
          <ul className="confident-close-log-list">
            {confidentCloseLog.map((entry) => {
              const resolvedEntryId = resolveConfidentCloseHistoryEntryId(appState.sessionHistory, entry)
              const inHistory = Boolean(resolvedEntryId)
              const workspaceOpen = appState.columns.some(
                (column) => column.id === entry.columnId || column.workspacePath === entry.workspacePath,
              )
              const status = entry.restoredAt
                ? text.confidentCloseLogRestored
                : !inHistory
                  ? text.confidentCloseLogGone
                  : !workspaceOpen
                    ? text.confidentCloseLogWorkspaceClosed
                    : null
              const workspaceName = entry.workspacePath.split(/[/\\]/).filter(Boolean).at(-1) ?? entry.workspacePath
              return (
                <li key={entry.id} className="confident-close-log-item">
                  <div className="confident-close-log-copy">
                    <div className="confident-close-log-meta">
                      <time dateTime={entry.closedAt}>{formatConfidentCloseTime(entry.closedAt)}</time>
                      <span title={entry.workspacePath}>{workspaceName}</span>
                    </div>
                    <strong className="confident-close-log-item-title" title={entry.title}>
                      {entry.title}
                    </strong>
                    {entry.summary ? <p className="confident-close-log-summary">{entry.summary}</p> : null}
                  </div>
                  {status ? (
                    <span className="confident-close-log-status">{status}</span>
                  ) : (
                    <AppButton
                      type="button"
                      onClick={() => restoreConfidentClosedSession({ ...entry, entryId: resolvedEntryId })}
                    >
                      {text.confidentCloseNoticeRestore}
                    </AppButton>
                  )}
                </li>
              )
            })}
          </ul>
        )}
      </div>
    )
  }

  const renderAdminControl = (idPrefix: string) => (
    <div className="settings-hover-detail">
      <label className="settings-toggle" htmlFor={`${idPrefix}-default-admin-access`}>
        <span>{text.defaultAdminAccessLabel}</span>
        <input
          id={`${idPrefix}-default-admin-access`}
          type="checkbox"
          aria-describedby={`${idPrefix}-default-admin-access-note`}
          checked={appState.settings.defaultAdminAccess}
          onChange={(event) => applyAction({
            type: 'updateSettings',
            patch: { defaultAdminAccess: event.target.checked },
          })}
        />
      </label>
      <p id={`${idPrefix}-default-admin-access-note`} className="settings-note settings-hover-note" role="tooltip">
        {text.defaultAdminAccessHint}
      </p>
    </div>
  )

  const renderCodexSafetySettings = (idPrefix: string) => (
    <div className="codex-safety-settings">
      {renderAdminControl(idPrefix)}
      {codexManagementPolicy?.supported ? (
        <div className="settings-toggle codex-management-policy-row">
          <span>
            <strong>{text.codexManagementPolicyTitle}</strong>
            <small className="settings-note" data-testid="codex-management-policy-status">
              {text.codexManagementPolicyAllowed(codexManagementPolicy.allowedSandboxModes.join(' / '))}
            </small>
          </span>
          <button
            type="button"
            className="control"
            disabled={codexManagementPolicyPending}
            onClick={() => void detectCodexManagementPolicy()}
          >
            {codexManagementPolicyPending
              ? text.codexManagementPolicyDetecting
              : text.codexManagementPolicyRefresh}
          </button>
        </div>
      ) : null}
      <div className="settings-hover-detail">
        <label className="settings-toggle" htmlFor={`${idPrefix}-agent-outside-workspace-write`}>
          <span>{text.agentOutsideWorkspaceWriteLabel}</span>
          <input
            id={`${idPrefix}-agent-outside-workspace-write`}
            type="checkbox"
            aria-describedby={`${idPrefix}-agent-outside-workspace-write-note`}
            checked={appState.settings.agentOutsideWorkspaceWriteEnabled}
            onChange={(event) =>
              applyAction({
                type: 'updateSettings',
                patch: { agentOutsideWorkspaceWriteEnabled: event.target.checked },
              })
            }
          />
        </label>
        <p
          id={`${idPrefix}-agent-outside-workspace-write-note`}
          className="settings-note settings-hover-note"
          role="tooltip"
        >
          {text.agentOutsideWorkspaceWriteNote}
        </p>
      </div>

      <div className="settings-hover-detail">
        <label className="settings-toggle" htmlFor={`${idPrefix}-codex-destructive-command-protection`}>
          <span>{text.codexDestructiveCommandProtectionLabel}</span>
          <input
            id={`${idPrefix}-codex-destructive-command-protection`}
            type="checkbox"
            aria-describedby={`${idPrefix}-codex-destructive-command-protection-note`}
            checked={appState.settings.codexDestructiveCommandProtectionEnabled}
            onChange={(event) =>
              applyAction({
                type: 'updateSettings',
                patch: { codexDestructiveCommandProtectionEnabled: event.target.checked },
              })
            }
          />
        </label>
        <p
          id={`${idPrefix}-codex-destructive-command-protection-note`}
          className="settings-note settings-hover-note"
          role="tooltip"
        >
          {text.codexDestructiveCommandProtectionNote}
        </p>
      </div>

      <div className="settings-hover-detail">
        <label
          className="settings-toggle"
          htmlFor={`${idPrefix}-attack-pattern-protection`}
        >
          <span>{text.attackPatternProtectionLabel}</span>
          <input
            id={`${idPrefix}-attack-pattern-protection`}
            type="checkbox"
            aria-describedby={`${idPrefix}-attack-pattern-protection-note`}
            checked={appState.settings.attackPatternProtectionEnabled}
            onChange={(event) =>
              applyAction({
                type: 'updateSettings',
                patch: { attackPatternProtectionEnabled: event.target.checked },
              })
            }
          />
        </label>
        <p
          id={`${idPrefix}-attack-pattern-protection-note`}
          className="settings-note settings-hover-note"
          role="tooltip"
        >
          {text.attackPatternProtectionNote}
        </p>
      </div>

      <div className="settings-hover-detail">
        <label className="settings-toggle" htmlFor={`${idPrefix}-codex-isolated-home`}>
          <span>{text.codexIsolatedHomeLabel}</span>
          <input
            id={`${idPrefix}-codex-isolated-home`}
            type="checkbox"
            aria-describedby={`${idPrefix}-codex-isolated-home-note`}
            checked={appState.settings.codexIsolatedHomeEnabled}
            onChange={(event) =>
              applyAction({
                type: 'updateSettings',
                patch: { codexIsolatedHomeEnabled: event.target.checked },
              })
            }
          />
        </label>
        <p
          id={`${idPrefix}-codex-isolated-home-note`}
          className="settings-note settings-hover-note"
          role="tooltip"
        >
          {text.codexIsolatedHomeNote}
        </p>
      </div>

      <div className="settings-hover-detail">
        <label className="settings-toggle" htmlFor={`${idPrefix}-computer-use`}>
          <span>{text.computerUseLabel}</span>
          <input
            id={`${idPrefix}-computer-use`}
            type="checkbox"
            aria-describedby={`${idPrefix}-computer-use-note`}
            checked={appState.settings.computerUseEnabled}
            onChange={(event) =>
              applyAction({
                type: 'updateSettings',
                patch: { computerUseEnabled: event.target.checked },
              })
            }
          />
        </label>
        <p
          id={`${idPrefix}-computer-use-note`}
          className="settings-note settings-hover-note"
          role="tooltip"
        >
          {text.computerUseNote}
        </p>
      </div>

      <div className="settings-hover-detail">
        <label className="settings-toggle" htmlFor={`${idPrefix}-desktop-control`}>
          <span>{text.desktopControlLabel}</span>
          <input
            id={`${idPrefix}-desktop-control`}
            type="checkbox"
            aria-describedby={`${idPrefix}-desktop-control-note`}
            checked={appState.settings.desktopControlEnabled}
            onChange={(event) =>
              applyAction({
                type: 'updateSettings',
                patch: { desktopControlEnabled: event.target.checked },
              })
            }
          />
        </label>
        <p
          id={`${idPrefix}-desktop-control-note`}
          className="settings-note settings-hover-note"
          role="tooltip"
        >
          {text.desktopControlNote}
        </p>
      </div>

      <div className="settings-hover-detail is-note-above">
        <label className="settings-toggle" htmlFor={`${idPrefix}-memory-budget`}>
          <span>{text.memoryBudgetLabel}</span>
          <input
            id={`${idPrefix}-memory-budget`}
            type="checkbox"
            aria-describedby={`${idPrefix}-memory-budget-note`}
            checked={appState.settings.memoryBudgetEnabled}
            onChange={(event) =>
              applyAction({
                type: 'updateSettings',
                patch: { memoryBudgetEnabled: event.target.checked },
              })
            }
          />
        </label>
        <p
          id={`${idPrefix}-memory-budget-note`}
          className="settings-note settings-hover-note"
          role="tooltip"
        >
          {text.memoryBudgetNote}
        </p>
      </div>
      {appState.settings.memoryBudgetEnabled ? (
        <div className="memory-budget-fields">
          {(
            [
              ['min-free', 'memoryBudgetMinFreeGb', text.memoryBudgetMinFreeLabel, 0, 256],
              ['min-commit', 'memoryBudgetMinCommitGb', text.memoryBudgetMinCommitLabel, 0, 256],
              ['max-cpu', 'memoryBudgetMaxCpuPercent', text.memoryBudgetMaxCpuLabel, 0, 100],
            ] as const
          ).map(([suffix, key, label, min, max]) => (
            <label className="settings-field" htmlFor={`${idPrefix}-memory-budget-${suffix}`} key={key}>
              <span>{label}</span>
              <input
                id={`${idPrefix}-memory-budget-${suffix}`}
                className="control settings-input"
                type="number"
                inputMode="numeric"
                min={min}
                max={max}
                step={1}
                value={appState.settings[key]}
                onChange={(event) => {
                  const next = Number(event.target.value)
                  if (event.target.value.trim() === '' || !Number.isFinite(next)) {
                    return
                  }
                  applyAction({
                    type: 'updateSettings',
                    patch: { [key]: Math.round(Math.min(max, Math.max(min, next))) } as {
                      [K in typeof key]?: number
                    },
                  })
                }}
              />
            </label>
          ))}
        </div>
      ) : null}

      <div className="settings-hover-detail is-note-above">
        <label className="settings-toggle" htmlFor={`${idPrefix}-claude-max-subagents`}>
          <span>{text.claudeMaxConcurrentSubagentsLabel}</span>
          <input
            id={`${idPrefix}-claude-max-subagents`}
            className="control settings-input settings-inline-number"
            type="number"
            inputMode="numeric"
            min={1}
            max={1000}
            step={1}
            aria-describedby={`${idPrefix}-claude-max-subagents-note`}
            value={appState.settings.claudeMaxConcurrentSubagents}
            onChange={(event) => {
              const next = Number(event.target.value)
              if (event.target.value.trim() === '' || !Number.isFinite(next)) {
                return
              }
              applyAction({
                type: 'updateSettings',
                patch: { claudeMaxConcurrentSubagents: Math.round(Math.min(1000, Math.max(1, next))) },
              })
            }}
          />
        </label>
        <p
          id={`${idPrefix}-claude-max-subagents-note`}
          className="settings-note settings-hover-note"
          role="tooltip"
        >
          {text.claudeMaxConcurrentSubagentsNote}
        </p>
      </div>
    </div>
  )

  const renderThemeToggle = () => {
    const themeOptions: Array<{ value: AppState['settings']['theme']; label: string }> = [
      { value: 'light', label: text.light },
      { value: 'dark', label: text.dark },
      { value: 'system', label: text.systemTheme },
      { value: 'custom', label: text.customTheme },
    ]
    const isCustomTheme = appState.settings.theme === 'custom'
    const displayedAccentColor =
      appState.settings.accentColor ?? getDefaultThemeAccentColor(resolvedTheme)
    const customBaseOptions: Array<{ value: AppState['settings']['customThemeBase']; label: string }> = [
      { value: 'light', label: text.light },
      { value: 'dark', label: text.dark },
    ]
    const customBaseColor = appState.settings.customBaseColor
    const displayedBaseColor =
      customBaseColor ?? getDefaultThemeSurfaceColor(appState.settings.customThemeBase)

    return (
      <div className="theme-settings">
        <div className="theme-toggle">
          {themeOptions.map((option) => (
            <button
              key={option.value}
              type="button"
              className={`theme-chip${appState.settings.theme === option.value ? ' is-active' : ''}`}
              onClick={() => applyAction({ type: 'updateSettings', patch: { theme: option.value } })}
            >
              {option.label}
            </button>
          ))}
        </div>

        {isCustomTheme && (
          <div className="theme-custom-settings">
            <div className="theme-custom-base">
              <span className="theme-custom-base-label">{text.customThemeBase}</span>
              <div className="theme-toggle">
                {customBaseOptions.map((option) => (
                  <button
                    key={option.value}
                    type="button"
                    className={`theme-chip${
                      !customBaseColor && appState.settings.customThemeBase === option.value
                        ? ' is-active'
                        : ''
                    }`}
                    onClick={() =>
                      applyAction({
                        type: 'updateSettings',
                        patch: { customThemeBase: option.value, customBaseColor: null },
                      })
                    }
                  >
                    {option.label}
                  </button>
                ))}
              </div>
              <label
                className={`theme-color-picker theme-base-picker${customBaseColor ? ' is-custom' : ''}`}
                title={text.customThemeBase}
              >
                <input
                  type="color"
                  value={displayedBaseColor}
                  aria-label={text.customThemeBase}
                  onChange={(event) => {
                    const nextBaseColor = event.target.value
                    applyAction({
                      type: 'updateSettings',
                      patch: {
                        customBaseColor: nextBaseColor,
                        customThemeBase: getSurfaceBaseAppearance(nextBaseColor) ?? 'dark',
                      },
                    })
                  }}
                />
              </label>
              {customBaseColor && <code className="theme-base-color-value">{customBaseColor}</code>}
            </div>

            <div className={`theme-color-control${appState.settings.accentColor ? ' is-custom' : ''}`}>
              <label className="theme-color-picker" title={text.accentColor}>
                <input
                  type="color"
                  value={displayedAccentColor}
                  aria-label={text.accentColor}
                  onChange={(event) =>
                    applyAction({
                      type: 'updateSettings',
                      patch: { accentColor: event.target.value },
                    })
                  }
                />
              </label>
              <div className="theme-color-copy">
                <div className="theme-color-heading">
                  <span>{text.accentColor}</span>
                  <code>{displayedAccentColor}</code>
                  {!appState.settings.accentColor && <em>{text.defaultAccentColor}</em>}
                </div>
                <p>{text.accentColorHint}</p>
              </div>
              <button
                type="button"
                className="theme-color-reset"
                disabled={!appState.settings.accentColor}
                onClick={() =>
                  applyAction({
                    type: 'updateSettings',
                    patch: { accentColor: null },
                  })
                }
              >
                {text.resetAccentColor}
              </button>
            </div>
          </div>
        )}
      </div>
    )
  }

  const startupRecoveryCopy =
    appState.settings.language === 'zh-CN'
      ? {
          eyebrow: 'State Recovery',
          title: '\u68c0\u6d4b\u5230\u5f02\u5e38\u7684\u672c\u5730\u72b6\u6001\u6587\u4ef6',
          description:
            '\u542f\u52a8\u65f6\u53d1\u73b0\u635f\u574f\u7684 state.wal \u6216\u66f4\u65b0\u7684\u4e34\u65f6\u72b6\u6001\u6587\u4ef6\u3002\u8bf7\u9009\u62e9\u8981\u6253\u5f00\u7684\u7248\u672c\uff0c\u5e94\u7528\u4e0d\u4f1a\u9759\u9ed8\u7ee7\u7eed\u3002',
          issuesTitle: '\u68c0\u6d4b\u5230\u7684\u95ee\u9898',
          optionsTitle: '\u9009\u62e9\u8981\u6062\u590d\u7684\u72b6\u6001',
          recommended: '\u63a8\u8350',
          current: '\u5f53\u524d',
          restoring: '\u6b63\u5728\u6062\u590d...',
          updatedAt: '\u66f4\u65b0\u65f6\u95f4',
        }
      : {
          eyebrow: 'State Recovery',
          title: 'Saved state needs attention before startup',
          description: 'Startup found a corrupted state.wal or a newer temp state file. Pick which version to open instead of continuing silently.',
          issuesTitle: 'Detected issues',
          optionsTitle: 'Choose a state to open',
          recommended: 'Recommended',
          current: 'Current',
          restoring: 'Restoring...',
          updatedAt: 'Updated',
        }

  const recentCrashCopy =
    appState.settings.language === 'zh-CN'
      ? {
          eyebrow: 'State Recovery',
          title: '\u4e0a\u6b21\u767d\u5c4f\u524d\u7684\u6700\u8fd1\u4f1a\u8bdd\u5df2\u4fdd\u7559',
          description: (count: number) =>
            `\u5df2\u81ea\u52a8\u5f52\u6863 ${count} \u4e2a\u6700\u8fd1\u4f1a\u8bdd\uff0c\u53ef\u4ee5\u73b0\u5728\u6062\u590d\uff1b\u5982\u679c\u9009\u62e9\u6c38\u4e45\u653e\u5f03\uff0c\u8fd9\u6b21\u5d29\u6e83\u5f52\u6863\u4f1a\u88ab\u5220\u9664\uff0c\u4e0d\u4f1a\u518d\u5f39\u7a97\u3002`,
          detailsTitle: '\u672c\u6b21\u5d29\u6e83\u8bb0\u5f55',
          restore: '\u4e00\u952e\u6062\u590d\u6700\u8fd1\u4f1a\u8bdd',
          dismiss: '\u6c38\u4e45\u653e\u5f03',
          crashedAt: '\u5d29\u6e83\u65f6\u95f4',
          errorSummary: '\u5d29\u6e83\u6458\u8981',
          pending: '\u6b63\u5728\u5904\u7406...',
        }
      : {
          eyebrow: 'State Recovery',
          title: 'Recent sessions were preserved before the last renderer crash',
          description: (count: number) =>
            `${count} recent sessions were archived automatically. Restore them now, or permanently discard this crash archive so it will not prompt again.`,
          detailsTitle: 'This crash archive',
          restore: 'Restore recent sessions',
          dismiss: 'Permanently discard',
          crashedAt: 'Crashed at',
          errorSummary: 'Crash summary',
          pending: 'Working...',
        }

  const interruptedSessionCopy =
    appState.settings.language === 'zh-CN'
      ? {
          title: '上次退出前还有运行中的会话',
          description: (count: number, recoverableCount: number) =>
            recoverableCount === count
              ? `${count} 个会话在退出前仍在运行。现在可以继续它们，也可以先回到普通可编辑状态。`
              : `${count} 个会话在退出前仍在运行，其中 ${recoverableCount} 个可以直接继续，其余会回到普通可编辑状态。`,
          continue: '继续这些会话',
          dismiss: '先不继续',
          pending: '正在处理...',
        }
      : {
          title: 'Some sessions were still running when the app last closed',
          description: (count: number, recoverableCount: number) =>
            recoverableCount === count
              ? `${count} sessions were still running when the app closed. You can continue them now or return them to an editable idle state.`
              : `${count} sessions were still running when the app closed. ${recoverableCount} can continue directly, and the rest will return to an editable idle state.`,
          continue: 'Continue sessions',
          dismiss: 'Not now',
          pending: 'Working...',
        }

  if (loadStatus === 'loading') {
    return renderWithPrimer(
      <div className="loading-shell">
        <div className="loading-card">
          <div className="eyebrow">{text.loadingEyebrow}</div>
          <h1>{text.loadingTitle}</h1>
          <p>{text.loadingDescription}</p>
        </div>
      </div>,
    )
  }

  if (loadStatus === 'error') {
    const loadErrorCopy = resolveAppLoadError(appState.settings.language, loadError)

    return renderWithPrimer(
      <div className="loading-shell">
        <div className="loading-card">
          <div className="eyebrow">{text.loadingEyebrow}</div>
          <h1>{loadErrorCopy.title}</h1>
          <p>{loadErrorCopy.description}</p>
          <div className="loading-actions">
            <AppButton tone="primary" type="button" onClick={() => void hydrateRef.current?.()}>
              {text.retry}
            </AppButton>
            <AppButton type="button" onClick={() => void handleReset()}>
              {text.reset}
            </AppButton>
          </div>
        </div>
      </div>,
    )
  }

  if (startupRecovery) {
    return renderWithPrimer(
      <div className="loading-shell">
        <section
          className="structured-preview-dialog state-recovery-dialog"
          role="dialog"
          aria-modal="true"
          aria-labelledby="state-recovery-title"
        >
          <div className="structured-preview-card state-recovery-card">
            <div className="structured-preview-header">
              <div className="structured-preview-copy">
                <div className="eyebrow">{startupRecoveryCopy.eyebrow}</div>
                <h3 id="state-recovery-title">{startupRecoveryCopy.title}</h3>
                <p className="settings-note">{startupRecoveryCopy.description}</p>
              </div>
            </div>

            <div className="structured-preview-body state-recovery-body">
              <div className="state-recovery-section">
                <div className="settings-section-title">{startupRecoveryCopy.issuesTitle}</div>
                <div className="state-recovery-issue-list">
                  {startupRecovery.issues.map((issue) => (
                    <div key={`${issue.kind}-${issue.fileName}`} className="state-recovery-issue">
                      <strong>{getStateRecoveryIssueLabel(appState.settings.language, issue)}</strong>
                      <div className="state-recovery-issue-meta">
                        <span>{issue.fileName}</span>
                        {issue.updatedAt ? (
                          <span>
                            {startupRecoveryCopy.updatedAt}:{' '}
                            {formatLocalizedDateTime(appState.settings.language, issue.updatedAt)}
                          </span>
                        ) : null}
                      </div>
                      {issue.details.trim() ? <p>{issue.details}</p> : null}
                    </div>
                  ))}
                </div>
              </div>

              <div className="state-recovery-section">
                <div className="settings-section-title">{startupRecoveryCopy.optionsTitle}</div>
                <div className="state-recovery-option-list">
                  {startupRecovery.options.map((option) => (
                    <button
                      key={option.id}
                      type="button"
                      className={`state-recovery-option${
                        option.recommended ? ' is-recommended' : ''
                      }${option.id === startupRecovery.currentOptionId ? ' is-current' : ''}`}
                      disabled={stateRecoveryPending}
                      onClick={() => void handleResolveStartupRecovery(option.id)}
                    >
                      <div className="state-recovery-option-head">
                        <strong>{getStateRecoveryOptionLabel(appState.settings.language, option)}</strong>
                        {option.recommended ? (
                          <span className="state-recovery-chip">{startupRecoveryCopy.recommended}</span>
                        ) : null}
                        {option.id === startupRecovery.currentOptionId ? (
                          <span className="state-recovery-chip is-muted">{startupRecoveryCopy.current}</span>
                        ) : null}
                      </div>
                      <div className="state-recovery-option-meta">
                        <span>{option.fileName}</span>
                        {option.updatedAt ? (
                          <span>
                            {startupRecoveryCopy.updatedAt}:{' '}
                            {formatLocalizedDateTime(appState.settings.language, option.updatedAt)}
                          </span>
                        ) : null}
                      </div>
                    </button>
                  ))}
                </div>
              </div>

              {stateRecoveryError ? (
                <div className="panel-alert" role="alert">
                  {stateRecoveryError}
                </div>
              ) : null}

              {stateRecoveryPending ? (
                <div className="state-recovery-pending" role="status">
                  {startupRecoveryCopy.restoring}
                </div>
              ) : null}
            </div>
          </div>
        </section>
      </div>,
    )
  }

  const openAccountSetup = (section: string) => {
    setActiveTopTab('settings')
    focusSettingsItem(section)
  }

  const renderRoutingToggle = () => (
      <div className="settings-section">
        <div className="settings-toggle-row">
          <div>
            <label>{resilientProxyText.cliRoutingEnabled}</label>
          </div>
          <label className="toggle-switch">
            <input
              type="checkbox"
              checked={
                appState.settings.cliRoutingEnabled &&
                appState.settings.cliRoutingDisabledProviders.length === 0
              }
              onChange={(event) =>
                applyAction({
                  type: 'updateSettings',
                  patch: event.target.checked
                    ? { cliRoutingEnabled: true, cliRoutingDisabledProviders: [] }
                    : { cliRoutingEnabled: false },
                })
              }
            />
            <span className="toggle-switch-track" />
            <span className="toggle-switch-knob" />
          </label>
        </div>
      </div>
  )

  const renderRoutingImport = () => (
      <div className="settings-section">
        <p className="settings-note">{panelText.importDescription}</p>
        <p className="settings-note">{panelText.importSupportedFiles}</p>

        <div className="routing-import-card">
          <div className="settings-actions routing-import-actions">
            <AppButton
              tone="primary"
              type="button"
              disabled={routingImportPending}
              onClick={() => {
                void runCcSwitchImport({ mode: 'default' }).catch(() => undefined)
              }}
            >
              {panelText.importDefault}
            </AppButton>
            <AppButton
              type="button"
              disabled={routingImportPending}
              onClick={openCcSwitchImportPicker}
            >
              {panelText.importChooseFile}
            </AppButton>
          </div>

          {routingImportPending ? (
            <p className="settings-note routing-import-note">{panelText.importPending}</p>
          ) : null}
        </div>
      </div>
  )

  const renderProviderFailoverSetting = () => (
    <div className="settings-section provider-failover-setting">
      <div className="settings-toggle-row">
        <div>
          <label htmlFor="provider-failover-toggle">{panelText.failoverEnabledLabel}</label>
        </div>
        <label className="toggle-switch">
          <input
            id="provider-failover-toggle"
            type="checkbox"
            checked={appState.settings.providerFailoverEnabled}
            onChange={(event) =>
              applyAction({ type: 'updateSettings', patch: { providerFailoverEnabled: event.target.checked } })
            }
          />
          <span className="toggle-switch-track" />
          <span className="toggle-switch-knob" />
        </label>
      </div>
      {appState.settings.providerFailoverEnabled ? (
      <label className="settings-toggle provider-failover-minutes-row" htmlFor="provider-failover-minutes">
        <span>{panelText.failoverMinutesLabel}</span>
        <input
          id="provider-failover-minutes"
          className="control settings-input settings-inline-number"
          type="number"
          inputMode="numeric"
          min={5}
          max={240}
          step={5}
          value={appState.settings.providerFailoverMinutes}
          onChange={(event) => {
            const next = Number(event.target.value)
            if (event.target.value.trim() === '' || !Number.isFinite(next)) {
              return
            }
            applyAction({
              type: 'updateSettings',
              patch: { providerFailoverMinutes: Math.round(Math.min(240, Math.max(5, next))) },
            })
          }}
        />
      </label>
      ) : null}
      <p className="settings-note">{panelText.failoverMinutesNote}</p>
    </div>
  )

  const renderProviderProfiles = () => (
    <>
    {(['claude', 'codex', 'gemini'] as const).map((provider) => {
      const collection = appState.settings.providerProfiles[provider]
      const providerLabel = getProviderLabel(appState.settings.language, provider)
      const draft = profileDrafts[provider]

      return (
        <div
          key={provider}
          className="settings-group routing-group switch-provider-group switch-provider-section"
        >
          <div className="settings-toggle-row routing-provider-toggle-row">
            <h3 className="settings-group-title">{providerLabel}</h3>
            <label className="toggle-switch" title={resilientProxyText.cliRoutingProviderToggle}>
              <input
                type="checkbox"
                aria-label={providerLabel}
                checked={isCliRoutingEnabledFor(appState.settings, provider)}
                onChange={(event) =>
                  applyAction({
                    type: 'updateSettings',
                    patch: setProviderRouting(appState.settings, provider, event.target.checked),
                  })
                }
              />
              <span className="toggle-switch-track" />
              <span className="toggle-switch-knob" />
            </label>
          </div>

          <div className="settings-section switch-provider-group-body">
            {collection.profiles.length === 0 ? (
              <div className="provider-profile-empty">
                <strong>{panelText.noProfiles}</strong>
                <span>{panelText.noProfilesDescription}</span>
              </div>
            ) : null}

            {collection.profiles.map((profile) => {
              const active = collection.activeProfileId === profile.id
              const remove = <AppButton type="button" onClick={() =>
                applyAction({ type: 'removeProviderProfile', provider, profileId: profile.id })
              }>{panelText.removeProfile}</AppButton>
              const failoverRank = active
                ? null
                : getProviderFailoverBackupRank(appState.settings, provider, profile.id)

              return (
                <div
                  key={profile.id}
                  data-provider-profile-card={profile.id}
                  className={`provider-profile-card${active ? ' is-active' : ''}${
                    profileDrag?.provider === provider && profileDrag.profileId === profile.id
                      ? ' is-dragging'
                      : ''
                  }${
                    profileDrag?.provider === provider && profileDrag.overId === profile.id
                      ? ` is-drop-${profileDrag.placement}`
                      : ''
                  }`}
                  onDragOver={(event) => {
                    if (!profileDrag || profileDrag.provider !== provider) return
                    event.preventDefault()
                    const rect = event.currentTarget.getBoundingClientRect()
                    const placement = event.clientY < rect.top + rect.height / 2 ? 'before' : 'after'
                    if (profileDrag.overId !== profile.id || profileDrag.placement !== placement) {
                      setProfileDrag({ ...profileDrag, overId: profile.id, placement })
                    }
                  }}
                  onDrop={(event) => {
                    if (!profileDrag || profileDrag.provider !== provider) return
                    event.preventDefault()
                    const rect = event.currentTarget.getBoundingClientRect()
                    const placement =
                      rect.height > 0 && event.clientY > 0
                        ? event.clientY < rect.top + rect.height / 2
                          ? 'before'
                          : 'after'
                        : profileDrag.placement
                    applyAction({
                      type: 'reorderProviderProfile',
                      provider,
                      profileId: profileDrag.profileId,
                      targetProfileId: profile.id,
                      placement,
                    })
                    setProfileDrag(null)
                  }}
                >
                  <span
                    className="provider-profile-drag-handle"
                    role="button"
                    aria-label={panelText.dragProfile}
                    title={panelText.dragProfile}
                    draggable
                    onDragStart={(event) => {
                      const card = event.currentTarget.parentElement
                      if (card) event.dataTransfer.setDragImage(card, 16, 16)
                      event.dataTransfer.effectAllowed = 'move'
                      event.dataTransfer.setData('application/x-chill-vibe-profile', profile.id)
                      setProfileDrag({ provider, profileId: profile.id, overId: null, placement: 'before' })
                    }}
                    onDragEnd={() => setProfileDrag(null)}
                  >
                    ⠿
                  </span>
                  <label className="settings-field">
                    <span>{panelText.profileName}</span>
                    <input
                      className="control settings-input"
                      value={profile.name}
                      onChange={(event) =>
                        updateProviderProfile(provider, profile.id, { name: event.target.value })
                      }
                    />
                  </label>

                  {isProviderAccount(profile.id) && (
                    <LinkedProviderAccount provider={provider} setSummaries={setSummaries} settings={appState.settings} accountId={profile.id}
                      onActivate={() => {
                        const actions: IdeAction[] = [
                          { type: 'updateSettings', patch: setProviderRouting(appStateRef.current.settings, provider, true) },
                          { type: 'setActiveProviderProfile', provider, profileId: profile.id },
                        ]
                        persistAfterActions(actions, applyActions(actions))
                      }} />
                  )}
                  {!isCliLoginProfile(profile) && (
                  <>
                  <div className="settings-field">
                    <span>{panelText.apiKey}</span>
                    <div className="api-key-field">
                      <input
                        className="control settings-input"
                        type={visibleApiKeys.has(profile.id) ? 'text' : 'password'}
                        value={profile.apiKey}
                        onChange={(event) =>
                          updateProviderProfile(provider, profile.id, { apiKey: event.target.value })
                        }
                      />
                      <button
                        type="button"
                        className="api-key-eye"
                        onClick={() => setVisibleApiKeys((prev) => {
                          const next = new Set(prev)
                          if (next.has(profile.id)) next.delete(profile.id)
                          else next.add(profile.id)
                          return next
                        })}
                      >
                        {visibleApiKeys.has(profile.id) ? <EyeOffIcon /> : <EyeIcon />}
                      </button>
                    </div>
                  </div>

                  <label className="settings-field">
                    <span>{panelText.baseUrl}</span>
                    <input
                      className="control settings-input"
                      value={profile.baseUrl}
                      placeholder={
                        provider === 'claude'
                        ? 'https://api.anthropic.com'
                        : provider === 'gemini'
                          ? 'https://generativelanguage.googleapis.com'
                          : 'https://api.openai.com/v1'
                      }
                      onChange={(event) =>
                        updateProviderProfile(provider, profile.id, { baseUrl: event.target.value })
                      }
                    />
                  </label>
                  </>
                  )}

                  <p className="provider-profile-health" data-provider-profile-health={profile.id}>
                    {describeProfileRelayHealth({
                      settings: appState.settings,
                      provider,
                      profile,
                      entries: relayHealth.entries,
                      now: relayHealth.fetchedAt || Date.now(),
                      language: appState.settings.language,
                    })}
                  </p>

                  <div className="settings-actions provider-profile-actions">
                    {!isProviderAccount(profile.id) && <AppButton
                      tone={active ? 'primary' : 'ghost'}
                      type="button"
                      disabled={isCliLoginProfile(profile) && !accounts[provider].login?.loggedIn}
                      onClick={() => {
                        if (isCliLoginProfile(profile)) {
                          accounts[provider].enable()
                          return
                        }
                        applyAction({
                          type: 'setActiveProviderProfile',
                          provider,
                          profileId: profile.id,
                        })
                        setSwitchNotice(null)
                      }}
                    >
                      {active ? panelText.activeProfile : panelText.activateProfile}
                    </AppButton>}
                    {active || isProviderAccount(profile.id) ? null : (
                      <label
                        className="provider-profile-failover"
                        data-provider-profile-failover-rank={failoverRank ?? undefined}
                        title={panelText.failoverProfileTitle}
                      >
                        <input
                          type="checkbox"
                          data-provider-profile-failover={profile.id}
                          checked={profile.failover === true}
                          onChange={(event) =>
                            updateProviderProfile(provider, profile.id, { failover: event.target.checked })
                          }
                        />
                        <span>
                          {failoverRank ? panelText.failoverProfileRanked(failoverRank) : panelText.failoverProfile}
                        </span>
                      </label>
                    )}
                    {isProviderAccount(profile.id) ? (
                      <ClearAccountAction provider={provider} accountId={profile.id} name={profile.name}
                        summary={summaries[profile.id]} en={appState.settings.language === 'en'}
                        onCleared={() => {
                          const settings = appStateRef.current.settings
                          const actions: IdeAction[] = [{ type: 'removeProviderProfile', provider, profileId: profile.id }]
                          if (settings.projectProfiles?.some(item => item.profileId === profile.id)) {
                            actions.push({ type: 'updateSettings', patch: {
                              projectProfiles: settings.projectProfiles.filter(item => item.profileId !== profile.id),
                            } })
                          }
                          persistImmediately(applyActions(actions))
                        }}>
                        {remove}
                      </ClearAccountAction>
                    ) : remove}
                  </div>
                </div>
              )
            })}

            <div className="provider-profile-card is-draft">
              <label className="settings-field">
                <span>{panelText.profileName}</span>
                <input
                  className="control settings-input"
                  value={draft.name}
                  onChange={(event) => updateDraft(provider, { name: event.target.value })}
                />
              </label>

              <div className="settings-field">
                <span>{panelText.apiKey}</span>
                <div className="api-key-field">
                  <input
                    className="control settings-input"
                    type={visibleApiKeys.has(`draft-${provider}`) ? 'text' : 'password'}
                    value={draft.apiKey}
                    onChange={(event) => updateDraft(provider, { apiKey: event.target.value })}
                  />
                  <button
                    type="button"
                    className="api-key-eye"
                    onClick={() => setVisibleApiKeys((prev) => {
                      const next = new Set(prev)
                      const key = `draft-${provider}`
                      if (next.has(key)) next.delete(key)
                      else next.add(key)
                      return next
                    })}
                  >
                    {visibleApiKeys.has(`draft-${provider}`) ? <EyeOffIcon /> : <EyeIcon />}
                  </button>
                </div>
              </div>

              <label className="settings-field">
                <span>{panelText.baseUrl}</span>
                <input
                  className="control settings-input"
                  value={draft.baseUrl}
                  placeholder={
                    provider === 'claude'
                        ? 'https://api.anthropic.com'
                        : provider === 'gemini'
                          ? 'https://generativelanguage.googleapis.com'
                          : 'https://api.openai.com/v1'
                  }
                  onChange={(event) => updateDraft(provider, { baseUrl: event.target.value })}
                />
              </label>

              <p className="settings-note">{panelText.baseUrlNote}</p>

              <div className="settings-actions provider-profile-actions">
                <AppButton
                  tone="primary"
                  type="button"
                  disabled={!draft.apiKey.trim()}
                  onClick={() => addProviderProfile(provider)}
                >
                  {panelText.addProfile}
                </AppButton>
              </div>
            </div>
          </div>
        </div>
      )
    })}
    </>
  )

  const renderRetryToggle = (hintId?: string) => (
    <input
      type="checkbox"
      aria-label={resilientProxyText.fallbackRetryLabel}
      aria-describedby={hintId}
      checked={appState.settings.fallbackRetryEnabled}
      onChange={(event) =>
        applyAction({
          type: 'updateSettings',
          patch: { fallbackRetryEnabled: event.target.checked },
        })
      }
    />
  )

  const setCodexSilenceTimeout = (minutes: number) =>
    applyAction({ type: 'updateSettings', patch: { codexSilenceTimeoutMinutes: minutes } })

  const renderResilientProxySettings = (idPrefix: string) => (
    <>
      <div className="settings-section">
        <p className="settings-note">{resilientProxyText.description}</p>
        <p className="settings-note">{resilientProxyText.footnote}</p>
      </div>

      <div className="settings-section">
        <div className="settings-toggle-row">
          <label>{resilientProxyText.status}</label>
          <label className="toggle-switch">
            <input
              type="checkbox"
              checked={appState.settings.resilientProxyEnabled}
              onChange={(event) =>
                applyAction({
                  type: 'updateSettings',
                  patch: { resilientProxyEnabled: event.target.checked },
                })
              }
            />
            <span className="toggle-switch-track" />
            <span className="toggle-switch-knob" />
          </label>
        </div>
      </div>

      <div className="settings-section">
        <div className="settings-toggle-row">
          <label>{resilientProxyText.fallbackRetryLabel}</label>
          <label className="toggle-switch">
            {renderRetryToggle()}
            <span className="toggle-switch-track" />
            <span className="toggle-switch-knob" />
          </label>
        </div>
        <p className="settings-note">{resilientProxyText.fallbackRetryNote}</p>
      </div>

      <div className="settings-section">
        <div className="settings-row settings-hover-detail">
          <div className="settings-row-copy">
            <label htmlFor={`${idPrefix}codex-silence-timeout`}>{text.codexSilenceTimeout}</label>
            <span>{text.codexSilenceMinutes(appState.settings.codexSilenceTimeoutMinutes)}</span>
          </div>
          <input
            id={`${idPrefix}codex-silence-timeout`}
            aria-describedby={`${idPrefix}codex-silence-timeout-note`}
            aria-valuetext={text.codexSilenceMinutes(appState.settings.codexSilenceTimeoutMinutes)}
            className="settings-range"
            type="range"
            min={1}
            max={30}
            step={1}
            value={appState.settings.codexSilenceTimeoutMinutes}
            onChange={(event) => setCodexSilenceTimeout(event.target.valueAsNumber)}
          />
          <div className="settings-actions" role="group" aria-label={text.codexSilenceTimeout}>
            {[3, 5, 10, 15, 30].map((minutes) => (
              <button
                key={minutes}
                type="button"
                className={`theme-chip${appState.settings.codexSilenceTimeoutMinutes === minutes ? ' is-active' : ''}`}
                aria-pressed={appState.settings.codexSilenceTimeoutMinutes === minutes}
                onClick={() => setCodexSilenceTimeout(minutes)}
              >
                {text.codexSilenceMinutes(minutes)}
              </button>
            ))}
          </div>
          <p id={`${idPrefix}codex-silence-timeout-note`} className="settings-note settings-hover-note" role="tooltip">
            {text.codexSilenceTimeoutNote}
          </p>
        </div>

        <div className="settings-row">
          <div className="settings-row-copy">
            <label htmlFor={`${idPrefix}proxy-stall-timeout`}>{resilientProxyText.stallTimeout}</label>
            <span>{appState.settings.resilientProxyStallTimeoutSec}s</span>
          </div>
          <input
            id={`${idPrefix}proxy-stall-timeout`}
            className="settings-range"
            type="range"
            min={10}
            max={300}
            step={5}
            value={appState.settings.resilientProxyStallTimeoutSec}
            onChange={(event) =>
              applyAction({
                type: 'updateSettings',
                patch: { resilientProxyStallTimeoutSec: Number(event.target.value) },
              })
            }
          />
          <p className="settings-note">{resilientProxyText.stallTimeoutNote}</p>
        </div>

        <div className="settings-row">
          <div className="settings-row-copy">
            <label htmlFor={`${idPrefix}proxy-first-byte-timeout`}>{resilientProxyText.firstByteTimeout}</label>
            <span>{appState.settings.resilientProxyFirstByteTimeoutSec}s</span>
          </div>
          <input
            id={`${idPrefix}proxy-first-byte-timeout`}
            className="settings-range"
            type="range"
            min={30}
            max={600}
            step={10}
            value={appState.settings.resilientProxyFirstByteTimeoutSec}
            onChange={(event) =>
              applyAction({
                type: 'updateSettings',
                patch: { resilientProxyFirstByteTimeoutSec: Number(event.target.value) },
              })
            }
          />
          <p className="settings-note">{resilientProxyText.firstByteTimeoutNote}</p>
        </div>

        <div className="settings-row">
          <div className="settings-row-copy">
            <label htmlFor={`${idPrefix}proxy-max-retries`}>{resilientProxyText.maxRetries}</label>
            <span>
              {appState.settings.resilientProxyMaxRetries === -1
                ? resilientProxyText.unlimited
                : appState.settings.resilientProxyMaxRetries}
            </span>
          </div>
          <input
            id={`${idPrefix}proxy-max-retries`}
            className="settings-range"
            type="range"
            min={-1}
            max={50}
            step={1}
            value={appState.settings.resilientProxyMaxRetries}
            onChange={(event) =>
              applyAction({
                type: 'updateSettings',
                patch: { resilientProxyMaxRetries: Number(event.target.value) },
              })
            }
          />
          <p className="settings-note">{resilientProxyText.maxRetriesNote}</p>
        </div>
      </div>

      <div className="settings-section">
        <div className="settings-section-title">{resilientProxyText.featureTitle}</div>
        <ul className="proxy-feature-list">
          {resilientProxyText.features.map((feature, i) => (
            <li key={i} className="settings-note">{feature}</li>
          ))}
        </ul>
      </div>
    </>
  )

  const renderProxyStats = () => (
      <div className="settings-section">
        <div className="proxy-stats-filter" role="group" aria-label={resilientProxyText.statsTimeFilter}>
          {(['all', 'session', '1h', '24h'] as const).map((range) => (
            <button
              key={range}
              type="button"
              className={`theme-chip${proxyStatsRange === range ? ' is-active' : ''}`}
              onClick={() => setProxyStatsRange(range)}
            >
              {range === 'all' ? resilientProxyText.statsAll
                : range === 'session' ? resilientProxyText.statsCurrentSession
                : range === '1h' ? resilientProxyText.statsLast1h
                : resilientProxyText.statsLast24h}
            </button>
          ))}
        </div>

        <div className="proxy-stats-grid">
          <div className="proxy-stat-card">
            <span className="proxy-stat-value">{displayedProxyStats.requests}</span>
            <span className="proxy-stat-label">{resilientProxyText.statsRequests}</span>
          </div>
          <div className="proxy-stat-card">
            <span className="proxy-stat-value">{displayedProxyStats.disconnects}</span>
            <span className="proxy-stat-label">{resilientProxyText.statsDisconnects}</span>
          </div>
          <div className="proxy-stat-card">
            <span className="proxy-stat-value">{displayedProxyStats.recoverySuccesses}</span>
            <span className="proxy-stat-label">{resilientProxyText.statsRecoveries}</span>
          </div>
          <div className="proxy-stat-card">
            <span className="proxy-stat-value">{displayedProxyStats.recoveryFailures}</span>
            <span className="proxy-stat-label">{resilientProxyText.statsFailures}</span>
          </div>
        </div>
      </div>
  )

  // 与 Git 卡真实路由同一个判据，用户填完就能看到会走哪个 CLI（2026-10-17）。
  const gitAgentModelProvider = resolveGitAgentModel(appState.settings.gitAgentModel).provider

  const personalityControl = (
    <div className="settings-hover-detail is-field">
      <label className="settings-field">
        <span className="settings-field-label">
          <ModelIcon className="settings-field-icon" aria-hidden="true" />
          <span className="settings-field-label-text">{text.codexPersonalityLabel}</span>
        </span>
        <select
          className="control settings-input"
          aria-describedby="codex-personality-note"
          value={appState.settings.codexPersonality}
          onChange={(event) =>
            applyAction({
              type: 'updateSettings',
              patch: {
                codexPersonality: event.target.value as AppState['settings']['codexPersonality'],
              },
            })
          }
        >
          <option value="default">{text.codexPersonalityDefault}</option>
          <option value="none">{text.codexPersonalityNone}</option>
          <option value="friendly">{text.codexPersonalityFriendly}</option>
          <option value="pragmatic">{text.codexPersonalityPragmatic}</option>
        </select>
      </label>
      <p id="codex-personality-note" className="settings-note settings-hover-note" role="tooltip">
        {text.codexPersonalityNote}
      </p>
    </div>
  )
  const fastControl = (
    <div className="settings-hover-detail">
      <label className="settings-toggle">
        <span>{text.codexFastModeLabel}</span>
        <input
          type="checkbox"
          aria-describedby="codex-fast-mode-note"
          checked={appState.settings.codexFastMode}
          onChange={(event) => handleCodexFastModeToggle(event.target.checked)}
        />
      </label>
      <p id="codex-fast-mode-note" className="settings-note settings-hover-note" role="tooltip">
        {text.codexFastModeNote}
      </p>
    </div>
  )
  const replyControl = (
    <div className="settings-hover-detail">
      <label className="settings-toggle">
        <span>{text.replyLabel}</span>
        <input
          type="checkbox"
          aria-describedby="reply-suggestions-note"
          checked={appState.settings.replySuggestions}
          onChange={event => applyAction({ type: 'updateSettings', patch: { replySuggestions: event.target.checked } })}
        />
      </label>
      <p id="reply-suggestions-note" className="settings-note settings-hover-note" role="tooltip">
        {text.replyHint}
      </p>
    </div>
  )
  const gitAgentControl = (
    <div className="settings-hover-detail is-field">
      <label className="settings-field" htmlFor="git-agent-model-input">
        <span className="settings-field-label">
          <ModelIcon className="settings-field-icon" aria-hidden="true" />
          <span className="settings-field-label-text">{text.gitAgentModel}</span>
          <span
            className="settings-tag git-agent-model-provider-tag"
            data-provider={gitAgentModelProvider}
            title={text.gitAgentModelProviderHint}
          >
            {getProviderLabel(appState.settings.language, gitAgentModelProvider)} CLI
          </span>
        </span>
        <input
          id="git-agent-model-input"
          className="control settings-input"
          aria-describedby="git-agent-model-note"
          value={appState.settings.gitAgentModel}
          onChange={(event) =>
            applyAction({
              type: 'updateSettings',
              patch: { gitAgentModel: event.target.value },
            })
          }
          placeholder="gpt-6-luna medium"
        />
      </label>
      <p id="git-agent-model-note" className="settings-note settings-hover-note" role="tooltip">
        {text.gitAgentModelNote}
      </p>
    </div>
  )
  const skillReuseControl = (
    <div className="settings-hover-detail is-note-above">
      <label className="settings-toggle" htmlFor="cross-provider-skill-reuse-toggle">
        <span>{text.crossProviderSkillReuseLabel}</span>
        <input
          id="cross-provider-skill-reuse-toggle"
          type="checkbox"
          aria-describedby="cross-provider-skill-reuse-note"
          checked={appState.settings.crossProviderSkillReuseEnabled}
          onChange={(event) =>
            applyAction({
              type: 'updateSettings',
              patch: { crossProviderSkillReuseEnabled: event.target.checked },
            })
          }
        />
      </label>
      <p
        id="cross-provider-skill-reuse-note"
        className="settings-note settings-hover-note"
        role="tooltip"
      >
        {text.crossProviderSkillReuseNote}
      </p>
    </div>
  )

  const settingsChat = settingsOpen ? resolveSettingsChat(visibleColumns, settingsTarget) : null
  const settingsItems: SettingsPanelItem[] = [
    {
      // 接口配置本体只在「接口」选项卡；设置里只报当前在用什么 + 跳转（09-23 用户反馈重复）。
      id: 'account',
      node: (
        <div className="settings-section settings-account-summary">
          <ul className="settings-account-summary-list">
            {appState.settings.cliRoutingEnabled ? (
              (['claude', 'codex', 'gemini'] as const).map((provider) => {
                const collection = appState.settings.providerProfiles[provider]
                const active = collection.profiles.find((profile) => profile.id === collection.activeProfileId)
                const label = getProviderLabel(appState.settings.language, provider)
                return (
                  <li key={provider} className="settings-note">
                    {!isCliRoutingEnabledFor(appState.settings, provider)
                      ? settingsPanelCopy.accountSummary.providerRoutingOff(label)
                      : active
                      ? settingsPanelCopy.accountSummary.using(label, active.name || label)
                      : settingsPanelCopy.accountSummary.noProfile(label)}
                  </li>
                )
              })
            ) : (
              <li className="settings-note">{settingsPanelCopy.accountSummary.routingOff}</li>
            )}
          </ul>
          <div className="settings-actions">
            <AppButton type="button" onClick={() => {
              setRoutingSubTab('providers')
              setActiveTopTab('routing')
            }}>
              {settingsPanelCopy.accountSummary.open}
            </AppButton>
          </div>
        </div>
      ),
    },
    {
      id: 'cli-compat',
      node: (
        <CliCompatSettings
          language={appState.settings.language}
          onStatusChange={setCliCompatStatus}
          refreshSignal={cliCompatRefreshSignal}
        />
      ),
    },
    {
      id: 'models',
      node: (
        <div className="settings-section">
        <label className="settings-field" htmlFor="codex-model-input">
          <span className="settings-field-label">
            <ModelIcon className="settings-field-icon" aria-hidden="true" />
            <span className="settings-field-label-text">Codex</span>
          </span>
          <input
            id="codex-model-input"
            className="control settings-input"
            value={appState.settings.requestModels.codex}
            onChange={(event) =>
              applyAction({
                type: 'updateRequestModels',
                patch: { codex: event.target.value },
              })
            }
            placeholder={DEFAULT_CODEX_MODEL}
          />
        </label>

        <label className="settings-field" htmlFor="claude-model-input">
          <span className="settings-field-label">
            <ModelIcon className="settings-field-icon" aria-hidden="true" />
            <span className="settings-field-label-text">Claude</span>
          </span>
          <input
            id="claude-model-input"
            className="control settings-input"
            value={appState.settings.requestModels.claude}
            onChange={(event) =>
              applyAction({
                type: 'updateRequestModels',
                patch: { claude: event.target.value },
              })
            }
            placeholder={DEFAULT_CLAUDE_MODEL}
          />
        </label>

        <label className="settings-field" htmlFor="gemini-model-input">
          <span className="settings-field-label">
            <ModelIcon className="settings-field-icon" aria-hidden="true" />
            <span className="settings-field-label-text">Gemini</span>
          </span>
          <input
            id="gemini-model-input"
            className="control settings-input"
            value={appState.settings.requestModels.gemini}
            onChange={(event) =>
              applyAction({
                type: 'updateRequestModels',
                patch: { gemini: event.target.value },
              })
            }
            placeholder={DEFAULT_GEMINI_MODEL}
          />
        </label>

          <div className="settings-actions">
          <AppButton
            tone="primary"
            type="button"
            onClick={() => applyAction({ type: 'applyConfiguredModels' })}
          >
            {text.applyToExistingChats}
          </AppButton>
          </div>
        </div>
      ),
    },
    {
      // 11-06 群友：卡上为特定任务调高档位，之后新会话全被带偏（docs/specs/pin-new-session-defaults）。
      id: 'reasoning-defaults',
      node: (
        <div className="settings-section reasoning-defaults-settings" data-testid="reasoning-defaults-settings">
          <div className="settings-hover-detail">
            <label className="settings-toggle" htmlFor="pin-new-session-defaults">
              <span>{panelText.pinNewSessionDefaultsLabel}</span>
              <input
                id="pin-new-session-defaults"
                type="checkbox"
                aria-describedby="pin-new-session-defaults-note"
                checked={appState.settings.pinNewSessionDefaults}
                onChange={(event) => applyAction({
                  type: 'updateSettings',
                  patch: { pinNewSessionDefaults: event.target.checked },
                })}
              />
            </label>
            <p id="pin-new-session-defaults-note" className="settings-note settings-hover-note" role="tooltip">
              {panelText.pinNewSessionDefaultsHint}
            </p>
          </div>
          {/* 10-10 用户删过全局思考深度下拉（「已经没啥意义了」）：卡上一调就被覆盖。表只在开关打开、
              它真正说了算时才出现；关着就和以前一样只剩这一行开关。 */}
          {appState.settings.pinNewSessionDefaults ? <p className="settings-note">{panelText.reasoningDefaultsDescription}</p> : null}
          {appState.settings.pinNewSessionDefaults ? (['codex', 'claude'] as const).map((provider) => (
            <fieldset className="model-picker-group" key={provider}>
              <legend>{getProviderLabel(appState.settings.language, provider)}</legend>
              <div className="reasoning-defaults-grid">
                {listReasoningDefaultModels(appState.settings)
                  .filter((entry) => entry.provider === provider)
                  .map((entry) => (
                    <label className="reasoning-defaults-row" key={entry.model}>
                      <span className="reasoning-defaults-model">
                        <span title={entry.model}>{entry.label}</span>
                        {entry.isConfiguredDefault ? (
                          <small className="model-picker-option-tag">{panelText.reasoningDefaultsConfiguredTag}</small>
                        ) : null}
                      </span>
                      <select
                        className="control settings-input"
                        data-reasoning-default-model={entry.model}
                        value={getPreferredReasoningEffort(appState.settings, provider, entry.model)}
                        onChange={(event) =>
                          applyAction({
                            type: 'setModelReasoningEffortDefault',
                            provider,
                            model: entry.model,
                            reasoningEffort: event.target.value,
                          })
                        }
                      >
                        {getReasoningOptionsForModel(provider, entry.model, appState.settings.language).map((option) => (
                          <option key={option.value} value={option.value}>
                            {option.label}
                          </option>
                        ))}
                      </select>
                    </label>
                  ))}
              </div>
            </fieldset>
          )) : null}
        </div>
      ),
    },
    {
      // 09-29 用户反馈：系统提示词是最重要的设置，从「对话行为」里拆出来放进「基础」第一项。
      id: 'system-prompt',
      node: (
        <div className="settings-section">
        <div className="settings-hover-detail is-field">
          <label className="settings-field" htmlFor="system-prompt-input">
            <span className="settings-field-label">
              <ModelIcon className="settings-field-icon" aria-hidden="true" />
              <span className="settings-field-label-text">{text.systemPromptLabel}</span>
            </span>
            <textarea
              id="system-prompt-input"
              className="control settings-input"
              rows={4}
              aria-describedby="system-prompt-note"
              value={appState.settings.systemPrompt}
              onChange={(event) =>
                applyAction({
                  type: 'updateSettings',
                  patch: { systemPrompt: event.target.value },
                })
              }
            />
          </label>
          <p id="system-prompt-note" className="settings-note settings-hover-note" role="tooltip">
            {text.systemPromptNote}
          </p>
        </div>

        <div className="settings-hover-detail is-field">
          <div
            className="settings-field model-prompt-rules-summary-row"
            aria-describedby="model-prompt-rules-note"
          >
            <span className="settings-field-label">
              <ModelIcon className="settings-field-icon" aria-hidden="true" />
              <span className="settings-field-label-text">
                {appState.settings.language === 'zh-CN' ? '基于模型的提示词' : 'Model prompt rules'}
              </span>
            </span>
            <div className="model-prompt-rules-summary">
              {/* 规则条数是实时状态，按 ui-principles 第 3 条留在面板上；
                  「怎么匹配」是解释，收进悬停气泡。 */}
              <strong>{modelPromptRulesSummary}</strong>
            </div>
          </div>
          <p
            id="model-prompt-rules-note"
            className="settings-note settings-hover-note"
            role="tooltip"
          >
            {appState.settings.language === 'zh-CN'
              ? '按模型关键字做包含匹配。命中后，会把规则提示词追加到系统提示词后面。'
              : 'Rules match by model keyword substring. Matching prompts are appended after the base system prompt.'}
          </p>
        </div>

        {promptVaultOffer && appState.settings.systemPrompt.trim() === defaultSystemPrompt.trim() ? (
          // 当前提示词已是内置默认，而 prompt-vault.json 里还存着上次自定义的那份：让用户一键找回。
          // 冲掉它的路径没查全（见 server/prompt-vault.ts），所以不自动写回，由用户决定。
          <div className="prompt-vault-offer">
            <p className="settings-note">
              {appState.settings.language === 'zh-CN'
                ? `系统提示词现在是内置默认，但找到了你 ${new Date(promptVaultOffer.savedAt).toLocaleString('zh-CN')} 保存的自定义提示词${promptVaultOffer.modelPromptRules.length > 0 ? `（含 ${promptVaultOffer.modelPromptRules.length} 条模型规则）` : ''}。`
                : `The system prompt is the built-in default, but a custom prompt saved ${new Date(promptVaultOffer.savedAt).toLocaleString('en')} was found${promptVaultOffer.modelPromptRules.length > 0 ? ` (with ${promptVaultOffer.modelPromptRules.length} model rule${promptVaultOffer.modelPromptRules.length === 1 ? '' : 's'})` : ''}.`}
            </p>
            <div className="settings-actions">
              <AppButton
                type="button"
                onClick={() => {
                  applyAction({
                    type: 'updateSettings',
                    patch: {
                      systemPrompt: promptVaultOffer.systemPrompt,
                      modelPromptRules: promptVaultOffer.modelPromptRules,
                    },
                  })
                  setPromptVaultOffer(null)
                }}
              >
                {appState.settings.language === 'zh-CN' ? '找回自定义提示词' : 'Restore custom prompt'}
              </AppButton>
              <AppButton
                type="button"
                onClick={() => {
                  applyAction({
                    type: 'updateSettings',
                    patch: { promptVaultDismissedAt: promptVaultOffer.savedAt },
                  })
                  setPromptVaultOffer(null)
                }}
              >
                {appState.settings.language === 'zh-CN' ? '忽略' : 'Dismiss'}
              </AppButton>
            </div>
          </div>
        ) : null}

        <div className="settings-actions">
          <AppButton type="button" onClick={() => openModelPromptRulesDialog('modelPromptRules')}>
            {appState.settings.language === 'zh-CN' ? '编辑规则' : 'Edit rules'}
          </AppButton>
          <AppButton
            type="button"
            onClick={() =>
              applyAction({
                type: 'updateSettings',
                patch: { systemPrompt: defaultSystemPrompt },
              })
            }
          >
            {text.restoreDefaultSystemPrompt}
          </AppButton>
        </div>
        </div>
      ),
    },
    {
      id: 'model-behavior',
      node: (
        <div className="settings-section">
          {personalityControl}
          {fastControl}
          {replyControl}
          {gitAgentControl}
          {skillReuseControl}

        </div>
      ),
    },
    {
      // 上下文快满时发送前先自动 /compact（docs/specs/context-usage-auto-compact）。
      id: 'auto-compact',
      node: (
        <div className="settings-section" data-testid="auto-compact-settings">
          <div className="settings-hover-detail">
            <label className="settings-toggle" htmlFor="auto-compact-toggle">
              <span>{panelText.autoCompactLabel}</span>
              <input
                id="auto-compact-toggle"
                type="checkbox"
                aria-describedby="auto-compact-note"
                checked={appState.settings.autoCompactEnabled}
                onChange={(event) =>
                  applyAction({
                    type: 'updateSettings',
                    patch: { autoCompactEnabled: event.target.checked },
                  })
                }
              />
            </label>
            <p id="auto-compact-note" className="settings-note settings-hover-note" role="tooltip">
              {panelText.autoCompactHint}
            </p>
          </div>
          {appState.settings.autoCompactEnabled ? (
            <div className="settings-row">
              <div className="settings-row-copy">
                <label htmlFor="auto-compact-threshold">{panelText.autoCompactThresholdLabel}</label>
                <span>{appState.settings.autoCompactThresholdPercent}%</span>
              </div>
              <input
                id="auto-compact-threshold"
                className="settings-range"
                type="range"
                min={50}
                max={95}
                step={5}
                value={appState.settings.autoCompactThresholdPercent}
                onChange={(event) =>
                  applyAction({
                    type: 'updateSettings',
                    patch: { autoCompactThresholdPercent: Number(event.target.value) },
                  })
                }
              />
            </div>
          ) : null}
        </div>
      ),
    },
    {
      id: 'model-picker',
      node: (
        <div className="settings-section model-picker-settings" data-testid="model-picker-settings">
          <p className="settings-note">{panelText.modelPickerDescription}</p>
          {(['codex', 'claude', 'gemini'] as const).map((provider) => (
            <fieldset className="model-picker-group" key={provider}>
              <legend>{getProviderLabel(appState.settings.language, provider)}</legend>
              <div className="model-picker-option-grid">
                {listConfigurableModelPickerOptions()
                  .filter((option) => option.provider === provider)
                  .map((option) => {
                    const key = getModelPickerOptionKey(option)
                    return (
                      <label className="model-picker-option" key={key}>
                        <input
                          className="settings-checkbox"
                          type="checkbox"
                          data-model-picker-key={key}
                          checked={isModelPickerOptionEnabled(option, appState.settings.modelPickerVisibility)}
                          onChange={(event) => setModelPickerOptionEnabled(option, event.target.checked)}
                        />
                        <span>
                          {option.usesConfiguredDefault
                            ? provider === 'claude'
                              ? text.claudeDefaultModelLabel
                              : provider === 'gemini'
                                ? text.geminiDefaultModelLabel
                                : text.codexDefaultModelLabel
                            : option.label}
                        </span>
                        {option.hiddenFromPicker && !option.usesConfiguredDefault ? (
                          <small className="model-picker-option-tag">{panelText.modelPickerRetired}</small>
                        ) : null}
                      </label>
                    )
                  })}
              </div>
            </fieldset>
          ))}
          <div className="settings-actions">
            <AppButton
              type="button"
              disabled={Object.keys(appState.settings.modelPickerVisibility).length === 0}
              onClick={() => applyAction({ type: 'updateSettings', patch: { modelPickerVisibility: {} } })}
            >
              {panelText.modelPickerReset}
            </AppButton>
          </div>

          <h4 className="settings-section-title model-picker-custom-title">{panelText.modelPickerCustomTitle}</h4>
          {appState.settings.modelPickerCustomModels.length === 0 ? (
            <p className="settings-note">{panelText.modelPickerCustomEmpty}</p>
          ) : (
            <ul className="model-picker-custom-list">
              {appState.settings.modelPickerCustomModels.map((entry) => (
                <li className="model-picker-custom-row" key={entry.id}>
                  <span className="model-picker-custom-provider">
                    {getProviderLabel(appState.settings.language, entry.provider)}
                  </span>
                  <code className="model-picker-custom-model">{entry.model}</code>
                  <span className="model-picker-custom-label">{entry.label}</span>
                  {entry.profileId ? (
                    <small className="model-picker-option-tag">
                      {appState.settings.providerProfiles[entry.provider].profiles.find(
                        (profile) => profile.id === entry.profileId,
                      )?.name || panelText.modelPickerEndpointMissing}
                    </small>
                  ) : null}
                  <AppButton type="button" onClick={() => removeModelPickerCustomModel(entry.id)}>
                    {panelText.modelPickerRemove}
                  </AppButton>
                </li>
              ))}
            </ul>
          )}
          <div className="model-picker-custom-draft">
            <label className="settings-field">
              <span>{panelText.modelPickerProviderField}</span>
              <select
                className="control settings-input"
                value={modelPickerDraft.provider}
                onChange={(event) =>
                  setModelPickerDraft((prev) => ({
                    ...prev,
                    profileId: '',
                    provider:
                      event.target.value === 'claude' || event.target.value === 'gemini'
                        ? event.target.value
                        : 'codex',
                  }))
                }
              >
                {(['codex', 'claude', 'gemini'] as const).map((provider) => (
                  <option key={provider} value={provider}>
                    {getProviderLabel(appState.settings.language, provider)}
                  </option>
                ))}
              </select>
            </label>
            <label className="settings-field">
              <span>{panelText.modelPickerModelField}</span>
              <input
                className="control settings-input"
                spellCheck={false}
                autoComplete="off"
                value={modelPickerDraft.model}
                placeholder={panelText.modelPickerModelPlaceholder}
                aria-invalid={modelPickerDraftError ? true : undefined}
                onChange={(event) => setModelPickerDraft((prev) => ({ ...prev, model: event.target.value }))}
                onKeyDown={(event) => {
                  if (event.key === 'Enter' && modelPickerDraftModel && !modelPickerDraftError) {
                    addModelPickerCustomModel()
                  }
                }}
              />
            </label>
            <label className="settings-field">
              <span>{panelText.modelPickerLabelField}</span>
              <input
                className="control settings-input"
                value={modelPickerDraft.label}
                placeholder={panelText.modelPickerLabelPlaceholder}
                onChange={(event) => setModelPickerDraft((prev) => ({ ...prev, label: event.target.value }))}
              />
            </label>
            {modelPickerDraft.provider !== 'gemini' ? (
              <label className="settings-field">
                <span>{panelText.modelPickerEndpointField}</span>
                <select
                  className="control settings-input"
                  data-testid="model-picker-endpoint-select"
                  value={modelPickerDraft.profileId}
                  onChange={(event) => setModelPickerDraft((prev) => ({ ...prev, profileId: event.target.value }))}
                >
                  <option value="">{panelText.modelPickerEndpointFollowGlobal}</option>
                  {appState.settings.providerProfiles[modelPickerDraft.provider].profiles
                    .filter((profile) => profile.authMode !== 'cli-login')
                    .map((profile) => (
                      <option key={profile.id} value={profile.id}>
                        {profile.name || profile.baseUrl || profile.id}
                      </option>
                    ))}
                </select>
              </label>
            ) : null}
            <AppButton
              tone="primary"
              type="button"
              disabled={!modelPickerDraftModel || Boolean(modelPickerDraftError)}
              onClick={addModelPickerCustomModel}
            >
              {panelText.modelPickerAdd}
            </AppButton>
          </div>
          {modelPickerDraftError ? (
            <p className="settings-note model-picker-draft-error" role="alert">
              {modelPickerDraftError}
            </p>
          ) : null}
        </div>
      ),
    },
    {
      id: 'jev',
      node: (
        <div className="settings-section" data-testid="jev-settings">
          <p className="settings-note">{text.jevExplainMcp}</p>
          <p className="settings-note">{text.jevExplainJev}</p>
          <div className="settings-hover-detail">
            <label className="settings-toggle" htmlFor="settings-jev-enabled">
              <span>{text.jevLabel}</span>
              <input
                id="settings-jev-enabled"
                type="checkbox"
                aria-describedby="settings-jev-note"
                checked={appState.settings.jevEnabled}
                onChange={(event) =>
                  applyAction({
                    type: 'updateSettings',
                    patch: { jevEnabled: event.target.checked },
                  })
                }
              />
            </label>
            <p id="settings-jev-note" className="settings-note settings-hover-note" role="tooltip">
              {text.jevNote}
            </p>
          </div>
          <label className="settings-field" htmlFor="settings-jev-api-key">
            <span>{text.jevApiKeyLabel}</span>
            <input
              id="settings-jev-api-key"
              className="control settings-input"
              type="password"
              autoComplete="off"
              spellCheck={false}
              placeholder={text.jevApiKeyPlaceholder}
              value={appState.settings.jevApiKey}
              onChange={(event) =>
                applyAction({
                  type: 'updateSettings',
                  patch: { jevApiKey: event.target.value.trim() },
                })
              }
            />
          </label>
          <label className="settings-field" htmlFor="settings-jev-api-url">
            <span>{text.jevApiUrlLabel}</span>
            <input
              id="settings-jev-api-url"
              className="control settings-input"
              type="url"
              autoComplete="off"
              spellCheck={false}
              placeholder={text.jevApiUrlPlaceholder}
              value={appState.settings.jevApiUrl}
              onChange={(event) =>
                applyAction({
                  type: 'updateSettings',
                  patch: { jevApiUrl: event.target.value.trim() },
                })
              }
            />
          </label>
          {appState.settings.jevEnabled && !appState.settings.jevApiKey ? (
            <p className="settings-note">{text.jevApiKeyMissing}</p>
          ) : null}
        </div>
      ),
    },
    {
      id: 'local-models',
      node: (
        <>
      <div className="settings-section">
        <p className="settings-note">{panelText.localModelsDescription}</p>
      </div>

      <div className="settings-section provider-profile-list">
        {appState.settings.localModelEntries.length === 0 ? (
          <div className="settings-empty">
            <strong>{panelText.noLocalModels}</strong>
            <span>{panelText.noLocalModelsDescription}</span>
          </div>
        ) : null}

        {appState.settings.localModelEntries.map((entry) => (
          <div className="provider-profile-card" key={entry.id}>
            <label className="settings-field">
              <span>{panelText.localModelLabelField}</span>
              <input
                className="control settings-input"
                value={entry.label}
                onChange={(event) =>
                  updateLocalModelEntry(entry.id, { label: event.target.value })
                }
              />
            </label>

            <label className="settings-field">
              <span>{panelText.localModelHarnessField}</span>
              <select
                className="control settings-input"
                value={entry.harness}
                onChange={(event) =>
                  updateLocalModelEntry(entry.id, {
                    harness: event.target.value === 'codex' ? 'codex' : 'claude',
                  })
                }
              >
                <option value="claude">Claude CLI</option>
                <option value="codex">Codex CLI</option>
              </select>
            </label>

            <label className="settings-field">
              <span>{panelText.localModelNameField}</span>
              <input
                className="control settings-input"
                list="local-model-installed-list"
                value={entry.model}
                placeholder={panelText.localModelNamePlaceholder}
                onChange={(event) =>
                  updateLocalModelEntry(entry.id, { model: event.target.value })
                }
              />
            </label>

            <details className="settings-section">
              <summary>{panelText.localModelAdvanced}</summary>

              <label className="settings-field">
                <span>{panelText.baseUrl}</span>
                <input
                  className="control settings-input"
                  value={entry.baseUrl}
                  placeholder={
                    entry.harness === 'codex'
                      ? 'http://127.0.0.1:11434/v1'
                      : panelText.localModelBaseUrlPlaceholder
                  }
                  onChange={(event) =>
                    updateLocalModelEntry(entry.id, { baseUrl: event.target.value })
                  }
                />
              </label>

              <label className="settings-field">
                <span>{panelText.apiKey}</span>
                <input
                  className="control settings-input"
                  value={entry.apiKey}
                  placeholder={panelText.localModelApiKeyPlaceholder}
                  onChange={(event) =>
                    updateLocalModelEntry(entry.id, { apiKey: event.target.value })
                  }
                />
              </label>
            </details>

            <div className="settings-actions provider-profile-actions">
              <AppButton
                type="button"
                onClick={() =>
                  applyAction({ type: 'removeLocalModelEntry', entryId: entry.id })
                }
              >
                {panelText.removeProfile}
              </AppButton>
            </div>
          </div>
        ))}

        {/* 新建只要求两项：驱动方式 + 模型名。地址与密钥留空由后端补齐
            （resolveLocalModelDefaultBaseUrl / 占位密钥），要连非默认端口或远程
            机器再展开"高级"。 */}
        <div className="provider-profile-card is-draft">
          <label className="settings-field">
            <span>{panelText.localModelHarnessField}</span>
            <select
              className="control settings-input"
              value={localModelDraft.harness}
              onChange={(event) =>
                setLocalModelDraft((prev) => ({
                  ...prev,
                  harness: event.target.value === 'codex' ? 'codex' : 'claude',
                }))
              }
            >
              <option value="claude">Claude CLI</option>
              <option value="codex">Codex CLI</option>
            </select>
          </label>

          <label className="settings-field">
            <span>{panelText.localModelNameField}</span>
            <input
              className="control settings-input"
              list="local-model-installed-list"
              value={localModelDraft.model}
              placeholder={panelText.localModelNamePlaceholder}
              onChange={(event) =>
                setLocalModelDraft((prev) => ({ ...prev, model: event.target.value }))
              }
            />
          </label>
          {/* 本机已装的 Ollama 模型直接可选，但保留手输：LM Studio / vLLM 这些
              不在 Ollama 列表里的服务同样要能用。 */}
          <datalist id="local-model-installed-list">
            {(ollamaStatus?.models ?? []).map((model) => (
              <option key={model.name} value={model.name} />
            ))}
          </datalist>

          {/* 判据用「列表是否为空」而不是「Ollama 是否在跑」：没装、没启动、装了
              但一个模型都没拉、探测本身失败，对用户都是同一件事——选不到东西。
              用 `running === false` 会漏掉状态为 null 的那两种，提示反而不出现。 */}
          {(ollamaStatus?.models.length ?? 0) === 0 ? (
            <p className="settings-note">{panelText.localModelOllamaOffline}</p>
          ) : null}

          <details className="settings-section">
            <summary>{panelText.localModelAdvanced}</summary>

            <label className="settings-field">
              <span>{panelText.localModelLabelField}</span>
              <input
                className="control settings-input"
                value={localModelDraft.label}
                placeholder={localModelDraft.model || panelText.localModelNamePlaceholder}
                onChange={(event) =>
                  setLocalModelDraft((prev) => ({ ...prev, label: event.target.value }))
                }
              />
            </label>

            <label className="settings-field">
              <span>{panelText.baseUrl}</span>
              <input
                className="control settings-input"
                value={localModelDraft.baseUrl}
                placeholder={
                  localModelDraft.harness === 'codex'
                    ? 'http://127.0.0.1:11434/v1'
                    : panelText.localModelBaseUrlPlaceholder
                }
                onChange={(event) =>
                  setLocalModelDraft((prev) => ({ ...prev, baseUrl: event.target.value }))
                }
              />
            </label>

            <p className="settings-note">
              {localModelDraft.harness === 'codex'
                ? panelText.localModelCodexBaseUrlNote
                : panelText.localModelClaudeBaseUrlNote}
            </p>

            <label className="settings-field">
              <span>{panelText.apiKey}</span>
              <input
                className="control settings-input"
                value={localModelDraft.apiKey}
                placeholder={panelText.localModelApiKeyPlaceholder}
                onChange={(event) =>
                  setLocalModelDraft((prev) => ({ ...prev, apiKey: event.target.value }))
                }
              />
            </label>

            <p className="settings-note">{panelText.localModelApiKeyNote}</p>
          </details>

          <div className="settings-actions provider-profile-actions">
            <AppButton
              tone="primary"
              type="button"
              disabled={!localModelDraft.model.trim()}
              onClick={addLocalModelEntry}
            >
              {panelText.addLocalModel}
            </AppButton>
          </div>
        </div>
      </div>
        </>
      ),
    },
    {
      id: 'language-theme',
      node: (
        <>
      <div className="settings-section">
        <label className="settings-field" htmlFor="language-select">
          <span>{text.language}</span>
          <select
            id="language-select"
            className="control settings-input"
            value={appState.settings.language}
            onChange={(event) =>
              applyAction({
                type: 'updateSettings',
                patch: { language: event.target.value as AppState['settings']['language'] },
              })
            }
          >
            {onboardingLanguages.map((language) => (
              <option key={language.value} value={language.value}>
                {`${language.flag} ${language.label}`}
              </option>
            ))}
          </select>
        </label>
      </div>

      <div className="settings-section">
        <div className="settings-section-title">{text.theme}</div>
        {renderThemeToggle()}
      </div>

      <div className="settings-actions">
        <AppButton
          type="button"
          onClick={() =>
            applyAction({
              type: 'updateSettings',
              patch: createInterfaceDefaultsPatch(),
            })
          }
        >
          {text.resetInterfaceDefaults}
        </AppButton>
      </div>
        </>
      ),
    },
    {
      id: 'typography',
      node: (
        <>
      {renderFontFamilySettings('font-family-select')}

      <div className="settings-section">
        <div className="settings-row">
          <div className="settings-row-copy">
            <label htmlFor="ui-scale-range">{text.uiScale}</label>
            <span>{Math.round(appState.settings.uiScale * 100)}%</span>
          </div>
          <input
            id="ui-scale-range"
            className="settings-range"
            type="range"
            min={minUiScale}
            max={maxUiScale}
            step={0.05}
            value={appState.settings.uiScale}
            onChange={(event) =>
              applyAction({
                type: 'updateSettings',
                patch: { uiScale: Number(event.target.value) },
              })
            }
          />
        </div>

        <div className="settings-row">
          <div className="settings-row-copy">
            <label htmlFor="font-scale-range">{text.fontScale}</label>
            <span>{Math.round(appState.settings.fontScale * 100)}%</span>
          </div>
          <input
            id="font-scale-range"
            className="settings-range"
            type="range"
            min={minFontScale}
            max={maxFontScale}
            step={0.05}
            value={appState.settings.fontScale}
            onChange={(event) =>
              applyAction({
                type: 'updateSettings',
                patch: { fontScale: Number(event.target.value) },
              })
            }
          />
        </div>

        <div className="settings-row">
          <div className="settings-row-copy">
            <label htmlFor="line-height-range">{text.lineHeight}</label>
            <span>{appState.settings.lineHeightScale.toFixed(2)}x</span>
          </div>
          <input
            id="line-height-range"
            className="settings-range"
            type="range"
            min={minLineHeightScale}
            max={maxLineHeightScale}
            step={0.05}
            value={appState.settings.lineHeightScale}
            onChange={(event) =>
              applyAction({
                type: 'updateSettings',
                patch: { lineHeightScale: Number(event.target.value) },
              })
            }
          />
        </div>
      </div>
        </>
      ),
    },
    {
      id: 'editor',
      node: (
        <>
      <div className="settings-section">
        <div className="settings-row">
          <div className="settings-row-copy">
            <label htmlFor="editor-font-size-range">{text.editorFontSizeLabel}</label>
            <span>{appState.settings.editor.fontSize}px</span>
          </div>
          <input
            id="editor-font-size-range"
            className="settings-range"
            type="range"
            min={10}
            max={24}
            step={1}
            value={appState.settings.editor.fontSize}
            onChange={(event) =>
              applyAction({
                type: 'updateSettings',
                patch: {
                  editor: { ...appState.settings.editor, fontSize: Number(event.target.value) },
                },
              })
            }
          />
        </div>

        <div className="settings-row">
          <label className="settings-toggle" htmlFor="editor-word-wrap-toggle">
            <span>{text.editorWordWrapLabel}</span>
            <input
              id="editor-word-wrap-toggle"
              type="checkbox"
              checked={appState.settings.editor.wordWrap}
              onChange={(event) =>
                applyAction({
                  type: 'updateSettings',
                  patch: {
                    editor: { ...appState.settings.editor, wordWrap: event.target.checked },
                  },
                })
              }
            />
          </label>
        </div>

        <div className="settings-row">
          <label className="settings-toggle" htmlFor="editor-minimap-toggle">
            <span>{text.editorMinimapLabel}</span>
            <input
              id="editor-minimap-toggle"
              type="checkbox"
              checked={appState.settings.editor.minimap}
              onChange={(event) =>
                applyAction({
                  type: 'updateSettings',
                  patch: {
                    editor: { ...appState.settings.editor, minimap: event.target.checked },
                  },
                })
              }
            />
          </label>
        </div>

        <div className="settings-row">
          <div className="settings-row-copy">
            <label htmlFor="editor-tab-size-select">{text.editorTabSizeLabel}</label>
          </div>
          <select
            id="editor-tab-size-select"
            className="control settings-input"
            value={appState.settings.editor.tabSize}
            onChange={(event) =>
              applyAction({
                type: 'updateSettings',
                patch: {
                  editor: {
                    ...appState.settings.editor,
                    tabSize: Number(event.target.value) === 4 ? 4 : 2,
                  },
                },
              })
            }
          >
            <option value={2}>2</option>
            <option value={4}>4</option>
          </select>
        </div>
      </div>
        </>
      ),
    },
    { id: 'wake-timer', node: <div className="settings-section">{renderWakeTimerSettings()}</div> },
    { id: 'quick-messages', node: <div className="settings-section">{renderReflectionSettings()}</div> },
    { id: 'auto-urge', node: <div className="settings-section">{renderAutoUrgeSettings()}</div> },
    { id: 'repeat-loop', node: <div className="settings-section">{renderRepeatLoopSettings()}</div> },
    { id: 'confident-close', node: <div className="settings-section">{renderConfidentCloseSettings()}</div> },
    { id: 'idle-archive', node: idleArchive.settings },
    {
      id: 'tool-cards',
      node: (
        <div className="settings-section">
        <label className="settings-toggle" htmlFor="git-card-toggle">
          <span>Git</span>
          <input
            id="git-card-toggle"
            type="checkbox"
            checked={appState.settings.gitCardEnabled}
            onChange={(event) =>
              applyAction({
                type: 'updateSettings',
                patch: { gitCardEnabled: event.target.checked },
              })
            }
          />
        </label>

        <label className="settings-toggle" htmlFor="filetree-card-toggle">
          <span>{text.emptyStateFilesTitle}</span>
          <input
            id="filetree-card-toggle"
            type="checkbox"
            checked={appState.settings.fileTreeCardEnabled}
            onChange={(event) =>
              applyAction({
                type: 'updateSettings',
                patch: { fileTreeCardEnabled: event.target.checked },
              })
            }
          />
        </label>

        <label className="settings-toggle" htmlFor="stickynote-card-toggle">
          <span>{text.stickyNoteTitle}</span>
          <input
            id="stickynote-card-toggle"
            type="checkbox"
            checked={appState.settings.stickyNoteCardEnabled}
            onChange={(event) =>
              applyAction({
                type: 'updateSettings',
                patch: { stickyNoteCardEnabled: event.target.checked },
              })
            }
          />
        </label>

        <label className="settings-toggle" htmlFor="automation-board-card-toggle">
          <span>{text.automationBoardTitle}</span>
          <input
            id="automation-board-card-toggle"
            type="checkbox"
            checked={appState.settings.automationBoardCardEnabled}
            onChange={(event) =>
              applyAction({
                type: 'updateSettings',
                patch: { automationBoardCardEnabled: event.target.checked },
              })
            }
          />
        </label>
        </div>
      ),
    },
    {
      id: 'codex-safety',
      node: (
      <div className="settings-section">
        {renderCodexSafetySettings('modal')}
      </div>
      ),
    },
    {
      id: 'update',
      node: (
      <div className="settings-section">
        {appVersion ? (
          <p className="settings-note">{text.updateCurrentVersion(appVersion)}</p>
        ) : null}

        {canCheckForUpdates ? (
          <label className="settings-toggle">
            <span>{text.updateReminderToggle}</span>
            <input
              type="checkbox"
              checked={remindersEnabled}
              onChange={event => setRemindersEnabled(event.target.checked)}
            />
          </label>
        ) : (
          <div className="update-banner" role="status">
            <span>{text.updateDesktopOnly}</span>
          </div>
        )}

        {updateTarget ? (
          <div className="update-notes">
            {highlights.length ? <ul>{highlights.map((line, i) => <li key={i}>{line}</li>)}</ul> : text.updateNoNotes}
          </div>
        ) : null}

        {updateStatus === 'checking' ? (
          <div className="update-banner is-checking" role="status">
            <span>{text.updateChecking}</span>
          </div>
        ) : null}

        {updateStatus === 'downloading' ? (
          <div className="update-banner is-downloading" role="status">
            <span>
              {updateResult?.latestVersion
                ? `${text.updateAvailable(updateResult!.latestVersion!)} — ${text.updateDownloading(downloadProgress)}`
                : text.updateDownloading(downloadProgress)}
            </span>
            <div className="update-progress-bar">
              <div
                className="update-progress-fill"
                style={{ width: `${downloadProgress}%` }}
              />
            </div>
          </div>
        ) : null}

        {updateStatus === 'ready' && updateResult?.latestVersion ? (
          <div className="update-banner is-ready" role="status">
            <span>{text.updateReady(updateResult!.latestVersion!)}</span>
            <AppButton tone="primary" type="button" onClick={handleInstallUpdate}>
              {text.updateInstallNow}
            </AppButton>
          </div>
        ) : null}

        {updateStatus === 'installing' ? (
          <div className="update-banner is-downloading" role="status">
            <span>{text.updateInstalling}</span>
          </div>
        ) : null}

        {updateStatus === 'no-update' ? (
          <div className="update-banner is-current" role="status">
            <span>{text.updateNoUpdate}</span>
          </div>
        ) : null}

        {updateStatus === 'error' ? (
          <div className="update-banner is-error" role="alert">
            <span>{updateDownloadError ?? updateResult?.error ?? text.updateError}</span>
          </div>
        ) : null}

        {scheduled && <p className="settings-note" role="status">{text.updateIdleHint}</p>}
        <div className="settings-actions">
          {updateTarget && (
            <AppButton type="button" onClick={toggleIdleUpdate} title={text.updateIdleHint}>
              {scheduled ? text.updateCancel : text.updateSchedule}
            </AppButton>
          )}
          <AppButton
            type="button"
            disabled={!canCheckForUpdates || updateStatus === 'checking' || updateStatus === 'downloading' || updateStatus === 'installing'}
            onClick={handleCheckForUpdate}
          >
            {text.updateCheckNow}
          </AppButton>
        </div>
      </div>
      ),
    },
    {
      id: 'general',
      node: (
        <div className="settings-section">
        {renderCloseBehaviorSettings()}

        <label className="settings-toggle" htmlFor="agent-done-sound-toggle">
          <span>{text.agentDoneSoundLabel}</span>
          <input
            id="agent-done-sound-toggle"
            type="checkbox"
            checked={appState.settings.agentDoneSoundEnabled}
            onChange={(event) =>
              applyAction({
                type: 'updateSettings',
                patch: { agentDoneSoundEnabled: event.target.checked },
              })
            }
          />
        </label>

        {appState.settings.agentDoneSoundEnabled && (
          <div className="settings-row">
            <div className="settings-row-copy">
              <label htmlFor="agent-done-sound-volume">{text.agentDoneSoundVolumeLabel}</label>
              <span>{Math.round(appState.settings.agentDoneSoundVolume * 100)}%</span>
            </div>
            <input
              id="agent-done-sound-volume"
              className="settings-range"
              type="range"
              min={0}
              max={1}
              step={0.05}
              value={appState.settings.agentDoneSoundVolume}
              onChange={(event) =>
                applyAction({
                  type: 'updateSettings',
                  patch: { agentDoneSoundVolume: Number(event.target.value) },
                })
              }
              onMouseUp={(event) => {
                const audio = new Audio(getAgentDoneSoundUrl())
                audio.volume = Number((event.target as HTMLInputElement).value)
                audio.play().catch(() => {})
              }}
              onTouchEnd={(event) => {
                const audio = new Audio(getAgentDoneSoundUrl())
                audio.volume = Number((event.target as HTMLInputElement).value)
                audio.play().catch(() => {})
              }}
            />
          </div>
        )}

        <label className="settings-toggle" htmlFor="all-agents-done-sound-toggle">
          <span>{text.allAgentsDoneSoundLabel}</span>
          <input
            id="all-agents-done-sound-toggle"
            type="checkbox"
            checked={appState.settings.allAgentsDoneSoundEnabled}
            onChange={(event) =>
              applyAction({
                type: 'updateSettings',
                patch: { allAgentsDoneSoundEnabled: event.target.checked },
              })
            }
          />
        </label>

        {appState.settings.allAgentsDoneSoundEnabled && (
          <div className="settings-row">
            <div className="settings-row-copy">
              <label htmlFor="all-agents-done-sound-volume">{text.agentDoneSoundVolumeLabel}</label>
              <span>{Math.round(appState.settings.allAgentsDoneSoundVolume * 100)}%</span>
            </div>
            <input
              id="all-agents-done-sound-volume"
              className="settings-range"
              type="range"
              min={0}
              max={1}
              step={0.05}
              value={appState.settings.allAgentsDoneSoundVolume}
              onChange={(event) =>
                applyAction({
                  type: 'updateSettings',
                  patch: { allAgentsDoneSoundVolume: Number(event.target.value) },
                })
              }
              onMouseUp={(event) => {
                const audio = new Audio(getAllAgentsDoneSoundUrl())
                audio.volume = Number((event.target as HTMLInputElement).value)
                audio.play().catch(() => {})
              }}
              onTouchEnd={(event) => {
                const audio = new Audio(getAllAgentsDoneSoundUrl())
                audio.volume = Number((event.target as HTMLInputElement).value)
                audio.play().catch(() => {})
              }}
            />
          </div>
        )}

        <label className="settings-toggle" htmlFor="workspace-done-sound-toggle">
          <span>{text.workspaceDoneSoundLabel}</span>
          <input
            id="workspace-done-sound-toggle"
            type="checkbox"
            checked={appState.settings.workspaceDoneSoundEnabled}
            onChange={(event) =>
              applyAction({
                type: 'updateSettings',
                patch: { workspaceDoneSoundEnabled: event.target.checked },
              })
            }
          />
        </label>

        {appState.settings.workspaceDoneSoundEnabled && (
          <div className="settings-row">
            <div className="settings-row-copy">
              <label htmlFor="workspace-done-sound-volume">{text.agentDoneSoundVolumeLabel}</label>
              <span>{Math.round(appState.settings.workspaceDoneSoundVolume * 100)}%</span>
            </div>
            <input
              id="workspace-done-sound-volume"
              className="settings-range"
              type="range"
              min={0}
              max={1}
              step={0.05}
              value={appState.settings.workspaceDoneSoundVolume}
              onChange={(event) =>
                applyAction({
                  type: 'updateSettings',
                  patch: { workspaceDoneSoundVolume: Number(event.target.value) },
                })
              }
              onMouseUp={(event) => {
                const audio = new Audio(getAllAgentsDoneSoundUrl())
                audio.volume = Number((event.target as HTMLInputElement).value)
                audio.play().catch(() => {})
              }}
              onTouchEnd={(event) => {
                const audio = new Audio(getAllAgentsDoneSoundUrl())
                audio.volume = Number((event.target as HTMLInputElement).value)
                audio.play().catch(() => {})
              }}
            />
          </div>
        )}

        <div className="settings-hover-detail">
          <label className="settings-toggle" htmlFor="accessibility-support-toggle">
            <span>{text.accessibilitySupportLabel}</span>
            <input
              id="accessibility-support-toggle"
              type="checkbox"
              aria-describedby="accessibility-support-note"
              checked={appState.settings.accessibilitySupportEnabled}
              onChange={(event) =>
                applyAction({
                  type: 'updateSettings',
                  patch: { accessibilitySupportEnabled: event.target.checked },
                })
              }
            />
          </label>
          <p
            id="accessibility-support-note"
            className="settings-note settings-hover-note"
            role="tooltip"
          >
            {text.accessibilitySupportNote}
          </p>
        </div>
        </div>
      ),
    },
    {
      id: 'experimental',
      node: (
        <div className="settings-section">

        <label className="settings-toggle" htmlFor="experimental-weather-toggle">
          <span>{text.experimentalWeatherLabel}</span>
          <input
            id="experimental-weather-toggle"
            type="checkbox"
            checked={appState.settings.experimentalWeatherEnabled}
            onChange={(event) =>
              applyAction({
                type: 'updateSettings',
                patch: { experimentalWeatherEnabled: event.target.checked },
              })
            }
          />
        </label>

        {appState.settings.experimentalWeatherEnabled && (
          <div className="settings-sub-field" ref={weatherCityWrapperRef}>
            <div className="weather-city-input-wrapper">
              <input
                id="weather-city-input"
                className="control settings-input"
                value={weatherCityDraft}
                onChange={(e) => handleWeatherCityInput(e.target.value)}
                onKeyDown={handleWeatherCityKeyDown}
                onFocus={() => {
                  if (weatherCitySuggestions.length > 0) setWeatherCitySuggestionsOpen(true)
                }}
                placeholder={text.weatherCityPlaceholder}
                autoComplete="off"
              />
              {weatherCitySuggestionsOpen && weatherCitySuggestions.length > 0 && (
                <div className="weather-city-suggestions">
                  {weatherCitySuggestions.map((s, i) => (
                    <button
                      key={`${s.latitude}-${s.longitude}`}
                      type="button"
                      className={`weather-city-suggestion${i === weatherCitySelectedIndex ? ' is-selected' : ''}`}
                      onMouseDown={() => handleWeatherCitySelect(s)}
                      onMouseEnter={() => setWeatherCitySelectedIndex(i)}
                    >
                      <span className="weather-city-suggestion-name">{s.name}</span>
                      <span className="weather-city-suggestion-detail">
                        {[s.admin1, s.country].filter(Boolean).join(', ')}
                      </span>
                    </button>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}

        <label className="settings-toggle" htmlFor="experimental-music-toggle">
          <span>{text.experimentalMusicLabel}</span>
          <input
            id="experimental-music-toggle"
            type="checkbox"
            checked={appState.settings.experimentalMusicEnabled}
            onChange={(event) =>
              applyAction({
                type: 'updateSettings',
                patch: { experimentalMusicEnabled: event.target.checked },
              })
            }
          />
        </label>

        <label className="settings-toggle" htmlFor="experimental-whitenoise-toggle">
          <span>{text.experimentalWhiteNoiseLabel}</span>
          <input
            id="experimental-whitenoise-toggle"
            type="checkbox"
            checked={appState.settings.experimentalWhiteNoiseEnabled}
            onChange={(event) =>
              applyAction({
                type: 'updateSettings',
                patch: { experimentalWhiteNoiseEnabled: event.target.checked },
              })
            }
          />
        </label>
        </div>
      ),
    },
  ]

  if (showSettingsSetupPanel) {
    settingsItems.push({
      id: 'environment',
      node: (
      <div className="settings-section">
        <p className="settings-note">{panelText.setupDescription}</p>

        {hasMissingEnvironmentChecks ? (
          <div className="setup-missing-shell">
            <div className="settings-section-title">{panelText.setupMissingListTitle}</div>
            <p className="settings-note">{panelText.setupMissingListDescription}</p>
            <ul className="setup-missing-list">
              {missingEnvironmentChecks.map((check) => (
                <li key={check.id}>{check.label}</li>
              ))}
            </ul>
          </div>
        ) : null}

        {settingsNotice ? (
          <div className="panel-alert" role="alert">
            {settingsNotice}
          </div>
        ) : null}

        {setupReadFailed ? (
          <p role="alert">{detectionMessage(appState.settings.language === 'zh-CN')}</p>
        ) : failedSetup ? (
          <SetupHelp key={failedSetup.finishedAt} status={failedSetup} language={appState.settings.language} />
        ) : (
          <div className={`setup-status-card is-${setupStatus?.state ?? 'idle'}`}>
            <strong>{needsCheck ? panelText.setupDetectedMissing : setupHeadline}</strong>
            {(!hasRunSetup || needsCheck) && (
              <p className="settings-note">{needsCheck ? checkMessage(appState.settings.language === 'zh-CN') : setupStatusMessage}</p>
            )}
          </div>
        )}

        <div className="settings-actions">
          {hasMissingEnvironmentChecks && !setupReadFailed && setupStatus?.state !== 'unsupported' ? (
            <AppButton
              tone="primary"
              type="button"
              disabled={setupStatusPending || setupStatus?.state === 'running'}
              onClick={() => void handleRunSetup()}
            >
              {hasRunSetup ? panelText.rerunSetup : panelText.installMissingTools}
            </AppButton>
          ) : null}
          <AppButton
            type="button"
            disabled={setupStatusPending || (!setupReadFailed && setupStatus?.state === 'running')}
            onClick={recheckSetup}
          >
            {panelText.refreshSetup}
          </AppButton>
        </div>

        <div className="cli-update-shell">
          <div className="settings-hover-detail">
            <div className="settings-section-title" aria-describedby="cli-update-note">
              {panelText.cliUpdateTitle}
            </div>
            <p id="cli-update-note" className="settings-note settings-hover-note" role="tooltip">
              {panelText.cliUpdateDescription}
            </p>
          </div>
          <div className="cli-update-grid">
            <label className="settings-field" htmlFor="cli-update-target">
              <span>{panelText.cliUpdateTarget}</span>
              <select
                id="cli-update-target"
                className="control settings-input"
                value={cliUpdateTarget}
                onChange={(event) =>
                  setCliUpdateTarget(event.target.value as SetupRunRequest['cli'])
                }
              >
                <option value="all">{panelText.cliUpdateTargetAll}</option>
                <option value="claude">Claude</option>
                <option value="codex">Codex</option>
                <option value="gemini">Gemini</option>
              </select>
            </label>

            <div className="settings-hover-detail">
              <label className="settings-field" htmlFor="cli-update-version">
                <span>{panelText.cliUpdateVersion}</span>
                <input
                  id="cli-update-version"
                  className="control settings-input"
                  aria-describedby="cli-update-version-note"
                  value={cliUpdateVersion}
                  placeholder={panelText.cliUpdateVersionPlaceholder}
                  onChange={(event) => setCliUpdateVersion(event.target.value)}
                />
              </label>
              <p
                id="cli-update-version-note"
                className="settings-note settings-hover-note"
                role="tooltip"
              >
                {panelText.cliUpdateVersionNote}
              </p>
            </div>
          </div>
          <div className="settings-actions cli-update-actions">
            <AppButton
              type="button"
              disabled={setupStatusPending || setupStatus?.state === 'running'}
              onClick={() => void handleUpdateCli()}
            >
              {panelText.cliUpdateButton}
            </AppButton>
            <AppButton
              type="button"
              disabled={setupStatusPending || setupStatus?.state === 'running'}
              title={
                cliUpdateTarget === 'all'
                  ? `Claude v${compatibleCliVersions.claude.version} · Codex v${compatibleCliVersions.codex.version} · Gemini v${compatibleCliVersions.gemini.version}`
                  : `v${compatibleCliVersions[cliUpdateTarget].version}`
              }
              onClick={() => void handleUpdateCli('compatible')}
            >
              {cliUpdateTarget === 'all'
                ? panelText.cliUpdateCompatibleButton
                : `${panelText.cliUpdateCompatibleButton} (v${compatibleCliVersions[cliUpdateTarget].version})`}
            </AppButton>
          </div>
        </div>

        {hasSetupLogs && !failedSetup ? (
          <div className="setup-log-shell">
            <div className="settings-section-title">{panelText.setupLogs}</div>
            <div className="setup-log-list">
              {setupLogs.map((entry, index) => (
                <div key={`${entry.createdAt}-${index}`} className={`setup-log-entry is-${entry.level}`}>
                  {entry.message}
                </div>
              ))}
            </div>
          </div>
        ) : null}
      </div>
      ),
    })
  }

  settingsItems.push({
    id: 'data',
    node: (
      <div className="settings-section settings-danger-section">
        <p className="settings-note">{text.clearUserDataDialogBody}</p>

        <div className="settings-actions">
          <AppButton
            type="button"
            className="settings-danger-button"
            onClick={openClearUserDataDialog}
          >
            {text.clearUserDataButton}
          </AppButton>
        </div>
      </div>
    ),
  })

  const environmentHealth = deriveEnvironmentHealth({
    onboardingStatus,
    providers,
    cliCompatStatus,
    settings: appState.settings,
  })


  return renderWithPrimer(
    <div className={`app-shell${isDesktopRuntime ? ` is-desktop-shell${desktopPlatformClass}` : ''}`}>
      <WeatherAmbientOverlay />
      <header className="app-topbar">
        <div
          className={`app-topbar-frame${
            columnDragInFlight || draggingDockedChipId !== null ? ' is-column-drop-target' : ''
          }`}
          onDragOver={columnDragInFlight || draggingDockedChipId !== null ? handleTopbarDockDragOver : undefined}
          onDragLeave={columnDragInFlight || draggingDockedChipId !== null ? handleTopbarDockDragLeave : undefined}
          onDrop={columnDragInFlight || draggingDockedChipId !== null ? handleTopbarDockDrop : undefined}
        >
          <div ref={topbarTabListRef} className="app-tab-list" role="tablist" aria-label={topTabText.navLabel}>
            {topTabs.map((tab) => {
              const active = activeTab === tab.id

              return (
                <button
                  key={tab.id}
                  id={`app-tab-${tab.id}`}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  aria-controls={`app-panel-${tab.id}`}
                  tabIndex={active ? 0 : -1}
                  className={`app-tab${active ? ' is-active' : ''}`}
                  onClick={() => {
                    if (topbarWindowDrag.consumeSuppressedClick()) {
                      return
                    }
                    setActiveTopTab(tab.id)
                  }}
                  {...topbarTabDragHandlers}
                >
                  {tab.label}
                </button>
              )
            })}
            <button
              type="button"
              className="app-topbar-add-column"
              title={text.addWorkspace}
              aria-label={text.addWorkspace}
              onClick={() => applyAction({ type: 'addColumn' })}
            >
              <PlusIcon />
            </button>
            {dockedChips.map(({ column, label, status: { running, unread } }) => {
              const hasNewResult = unread.length > 0
              const statusSuffix = running
                ? ` — ${text.dockedColumnRunning}`
                : hasNewResult
                  ? ` — ${text.dockedColumnNewResult}`
                  : ''
              const dropClass =
                dockInsertion?.targetId === column.id
                  ? dockInsertion.placement === 'before'
                    ? ' is-drop-before'
                    : ' is-drop-after'
                  : ''
              return (
                <DockedColumnChip
                  key={column.id}
                  unread={unread}
                  language={appState.settings.language}
                  dragging={columnDragInFlight || draggingDockedChipId !== null}
                  onPick={(cardId) => {
                    setActiveTopTab('ambience')
                    navigateToCard(cardId)
                  }}
                  type="button"
                  className={`app-topbar-docked-column${running ? ' is-running' : ''}${
                    hasNewResult ? ' has-new-result' : ''
                  }${draggingDockedChipId === column.id ? ' is-dragging' : ''}${dropClass}`}
                  data-column-id={column.id}
                  title={`${column.workspacePath || column.title}${statusSuffix}`}
                  aria-label={`${text.restoreDockedColumn(label)}${statusSuffix}`}
                  onClick={() => undockColumnWithAnimation(column.id)}
                  draggable
                  onDragStart={(event) => {
                    draggingDockedColumnIdRef.current = column.id
                    event.dataTransfer.effectAllowed = 'move'
                    event.dataTransfer.setData('application/x-chill-vibe-docked-column', column.id)
                    // 推迟到 dragstart 之后再改 DOM，避免 Chromium 因拖拽源在 dragstart 内被改动而取消拖拽。
                    window.setTimeout(() => {
                      if (draggingDockedColumnIdRef.current === column.id) {
                        setDraggingDockedChipId(column.id)
                      }
                    }, 0)
                  }}
                  onDragEnd={() => {
                    draggingDockedColumnIdRef.current = null
                    setDraggingDockedChipId(null)
                    setDockInsertion(null)
                  }}
                >
                  {label}
                  {hasNewResult ? <span className="app-topbar-docked-column-dot" /> : null}
                </DockedColumnChip>
              )
            })}
            {columnDragInFlight ? (
              <div className={`app-topbar-dock-zone${dockZoneOver ? ' is-over' : ''}`}>
                {text.dockColumnZoneLabel}
              </div>
            ) : null}
            {isRemoteMonitorSupported() ? (
              <button
                type="button"
                className={`app-topbar-remote-monitor${remoteMonitorInfo || remoteDispatchLinks.length > 0 ? ' is-active' : ''}`}
                title={text.remoteMonitorButtonLabel}
                aria-label={text.remoteMonitorButtonLabel}
                onClick={openRemoteMonitorDialog}
              >
                <PhoneMonitorIcon />
              </button>
            ) : null}
            {confidentCloseLog.length > 0 ? (
              <button
                key={confidentCloseLog[0]?.id}
                type="button"
                className={`app-topbar-confident-close${confidentCloseTrayAnchor ? ' is-open' : ''}`}
                title={text.confidentCloseTrayButtonLabel(confidentCloseLog.length)}
                aria-label={text.confidentCloseTrayButtonLabel(confidentCloseLog.length)}
                aria-expanded={confidentCloseTrayAnchor !== null}
                onClick={(event) => toggleConfidentCloseTray(event.currentTarget)}
              >
                {confidentCloseLog.length}
              </button>
            ) : null}
          </div>

          {appState.settings.autoUrgeEnabled && appState.settings.autoUrgeGlobalControlEnabled ? (
            <div className="app-topbar-urge">
              <label className="app-topbar-urge-toggle" htmlFor="global-urge-active-toggle">
                <input
                  id="global-urge-active-toggle"
                  type="checkbox"
                  checked={appState.settings.autoUrgeGlobalActive}
                  onChange={(event) =>
                    applyAction({
                      type: 'updateSettings',
                      patch: { autoUrgeGlobalActive: event.target.checked },
                    })
                  }
                />
                <span>{text.autoUrgeGlobalToggleLabel}</span>
              </label>
              <select
                className="app-topbar-urge-type"
                aria-label={text.autoUrgeGlobalTypeAriaLabel}
                value={appState.settings.autoUrgeGlobalProfileId}
                onChange={(event) =>
                  applyAction({
                    type: 'updateSettings',
                    patch: { autoUrgeGlobalProfileId: event.target.value },
                  })
                }
              >
                {appState.settings.autoUrgeProfiles.map((profile) => (
                  <option key={profile.id} value={profile.id}>
                    {profile.name.trim() || text.autoUrgeTypeNamePlaceholder}
                  </option>
                ))}
              </select>
            </div>
          ) : null}

          {usesCustomWindowFrame ? (
            <div className="app-titlebar-controls" aria-label="Window controls">
              <button
                type="button"
                className="window-control-button"
                aria-label="Minimize window"
                onClick={() => void minimizeWindow().catch(() => undefined)}
              >
                <MinimizeWindowIcon />
              </button>
              <button
                type="button"
                className="window-control-button"
                aria-label={windowMaximized ? 'Restore window' : 'Maximize window'}
                onClick={handleToggleWindowMaximize}
              >
                {windowMaximized ? <RestoreWindowIcon /> : <MaximizeWindowIcon />}
              </button>
              <button
                type="button"
                className="window-control-button is-close"
                aria-label="Close window"
                onClick={() => void closeWindow().catch(() => undefined)}
              >
                <CloseIcon />
              </button>
            </div>
          ) : isDesktopRuntime ? (
            <div className="app-titlebar-controls-spacer" aria-hidden="true" />
          ) : null}
        </div>
      </header>

      <div className="app-view-stack">
        {historyRestoreError && (
          <section className="state-recovery-banner" role="alert">
            <div className="state-recovery-banner-copy">
              {archiveCopy[appState.settings.language][historyRestoreError]}
            </div>
            <AppButton type="button" onClick={() => setHistoryRestoreError(null)}>
              {archiveCopy[appState.settings.language].dismiss}
            </AppButton>
          </section>
        )}
        {interruptedSessionRecovery ? (
          <section className="state-recovery-banner" role="status" aria-live="polite">
            <div className="state-recovery-banner-copy">
              <strong>{interruptedSessionCopy.title}</strong>
              <p className="state-recovery-banner-summary">
                {interruptedSessionCopy.description(
                  interruptedSessionRecovery.entries.length,
                  interruptedSessionRecovery.entries.filter((entry) => entry.recoverable).length,
                )}
              </p>
              {interruptedSessionActionError ? (
                <div className="panel-alert" role="alert">
                  {interruptedSessionActionError}
                </div>
              ) : null}
            </div>

            <div className="state-recovery-banner-actions">
              <AppButton
                tone="primary"
                type="button"
                disabled={interruptedSessionActionPending}
                onClick={() => void handleResumeInterruptedSessions()}
              >
                {interruptedSessionActionPending ? interruptedSessionCopy.pending : interruptedSessionCopy.continue}
              </AppButton>
              <AppButton
                type="button"
                disabled={interruptedSessionActionPending}
                onClick={() => void handleDismissInterruptedSessions()}
              >
                {interruptedSessionCopy.dismiss}
              </AppButton>
            </div>
          </section>
        ) : null}

        <section
          id="app-panel-routing"
          className="app-panel-shell"
          role="tabpanel"
          aria-labelledby="app-tab-routing"
          hidden={!routingOpen}
        >
          <section className="settings-panel switch-panel">
            <h2 className="visually-hidden">{panelText.switchTitle}</h2>
            <div className="routing-sub-tabs">
              <button
                type="button"
                className={`routing-sub-tab${routingSubTab === 'providers' ? ' is-active' : ''}`}
                onClick={() => setRoutingSubTab('providers')}
              >
                {resilientProxyText.tabProviders}
              </button>
              <button
                type="button"
                className={`routing-sub-tab${routingSubTab === 'proxy' ? ' is-active' : ''}`}
                onClick={() => setRoutingSubTab('proxy')}
              >
                {resilientProxyText.tabProxy}
              </button>
              <button
                type="button"
                className={`routing-sub-tab${routingSubTab === 'compare' ? ' is-active' : ''}`}
                onClick={() => setRoutingSubTab('compare')}
              >
                {resilientProxyText.tabCompare}
              </button>
            </div>

            {routingSubTab === 'providers' ? (
              <div className="routing-panel-columns is-providers">
                <div className="settings-group provider-account-group">
                  <div className="provider-account-heading">
                    <h3 className="settings-group-title">{panelText.accountsTitle}</h3>
                    <span>{providerAccountCopy[appState.settings.language].hint}</span>
                  </div>
                  <div className="provider-account-list">
                    {Object.values(accounts).map(account => (
                      <ProviderAccounts key={account.provider} settings={appState.settings} local={account}
                        draft={drafts[account.provider]} summaries={summaries} openSetup={openAccountSetup} />
                    ))}
                  </div>
                </div>
                <div className="settings-group routing-group routing-group-overview">
                  <h3 className="settings-group-title">{panelText.switchTitle}</h3>

                  {renderRoutingToggle()}

                  {switchNotice ? (
                    <div className="panel-alert" role="alert">
                      {switchNotice}
                    </div>
                  ) : null}

                  <div className="settings-section">
                    <p className="settings-note">{panelText.switchDescription}</p>
                    <p className="settings-note">{panelText.switchStorageNote}</p>
                  </div>

                  {renderProviderFailoverSetting()}

                  <div className="settings-section">
                    <div className="settings-section-title">{panelText.importTitle}</div>
                    {renderRoutingImport()}
                  </div>
                </div>

                {renderProviderProfiles()}

              </div>
            ) : routingSubTab === 'proxy' ? (
              <div className="routing-panel-columns">
                <div className="settings-group routing-group routing-group-overview">
                  <h3 className="settings-group-title">{resilientProxyText.tabProxy}</h3>

                  {renderResilientProxySettings('')}
                </div>

                <div className="settings-group routing-group">
                  <h3 className="settings-group-title">{resilientProxyText.statsTitle}</h3>

                  {renderProxyStats()}
                </div>
              </div>
            ) : null}

            <SmartComparePanel
              hidden={routingSubTab !== 'compare'}
              language={appState.settings.language}
              settings={appState.settings}
              workspacePath={appState.columns[0]?.workspacePath || '.'}
              onOpenProvidersTab={() => setRoutingSubTab('providers')}
            />
          </section>
        </section>

        <section
          id="app-panel-settings"
          className="app-panel-shell"
          role="tabpanel"
          aria-labelledby="app-tab-settings"
          hidden={!settingsOpen}
        >
          <SettingsPanel
            language={appState.settings.language}
            heading={text.settingsPanelHeading}
            items={settingsItems}
            controls={{
              fast: fastControl,
              reply: replyControl,
              personality: personalityControl,
              'git-agent': gitAgentControl,
              'skill-reuse': skillReuseControl,
              admin: renderAdminControl('modal'),
              retry: (
                <div className="settings-hover-detail">
                  <label className="settings-toggle">
                    <span>{resilientProxyText.fallbackRetryLabel}</span>
                    {renderRetryToggle('retry-search-note')}
                  </label>
                  <p id="retry-search-note" className="settings-note settings-hover-note" role="tooltip">
                    {resilientProxyText.fallbackRetryNote}
                  </p>
                </div>
              ),
            }}
            session={settingsChat && {
              title: resolvePaneTabTitle(settingsChat, {
                fallbackTitle: text.newChat,
                pendingWakeTitle: text.wakeTimerPendingStatus,
              }),
              supports: setting => supportsSessionSetting(setting, settingsChat, appState.settings),
              status: setting => {
                const field = setting === 'fast' ? 'codexFastMode' : setting === 'reply' ? 'replySuggestions' : null
                if (!field) return ''
                const path = visibleColumns.find(c => c.cards[settingsChat.id])?.workspacePath ?? ''
                const local = projectPreferencesFor(appState.settings, path)?.[field]
                return settingsChat[field] === undefined
                  ? local === undefined ? text.sessionFastGlobal(appState.settings[field]) : text.sessionFollowProject(local)
                  : settingsChat[field] ? text.sessionFastOn : text.sessionFastOff
              },
              open: setting => {
                const current = resolveSettingsChat(appStateRef.current.columns.filter(c => !c.docked), settingsTarget)
                if (current?.id !== settingsChat.id || !supportsSessionSetting(setting, current, appStateRef.current.settings)) return
                setActiveTopTab('ambience')
                window.dispatchEvent(new CustomEvent<SessionSettingRequest>(openSessionSettingEvent, {
                  detail: { cardId: current.id, setting },
                }))
              },
            }}
            focusRequest={settingsFocusRequest}
            banner={
              <EnvironmentHealthCard
                language={appState.settings.language}
                health={environmentHealth}
                pending={healthFixPending || setupStatusPending || setupStatus?.state === 'running' || cliCompatRunning}
                onFix={(fix) => void handleHealthFix(fix)}
                onRefresh={() => void refreshEnvironmentHealth()}
              />
            }
          />
          <input
            ref={routingImportInputRef}
            hidden
            type="file"
            accept=".db,.sql,application/octet-stream,text/plain"
            onChange={(event) => void handleCcSwitchFileImport(event)}
          />
        </section>
      </div>

      <main
        id="app-panel-ambience"
        className="board"
        role="tabpanel"
        aria-labelledby="app-tab-ambience"
        hidden={activeTab !== 'ambience'}
        ref={bindBoardWheel}
      >
        <ManualReflectionContext.Provider value={manualReflection}>
        <PiSetupContext.Provider value={piNeedsSetup ? openPiSetup : null}>
        {visibleColumns.map((column) => {
          const sessionHistory =
            sessionHistoryByWorkspacePath.get(normalizeWorkspaceHistoryKey(column.workspacePath)) ?? emptySessionHistory

          return (
            <WorkspaceColumn
            key={column.id}
            column={column}
            subagentColumns={appState.columns}
            getSubagentChildTabs={getSubagentChildTabs}
            onNavigateToCard={navigateToCard}
            providers={providerByName}
            language={appState.settings.language}
            systemPrompt={appState.settings.systemPrompt}
            modelPromptRules={appState.settings.modelPromptRules}
            codexChatSettings={codexChatSettings}
            crossProviderSkillReuseEnabled={appState.settings.crossProviderSkillReuseEnabled}
            musicAlbumCoverEnabled={appState.settings.musicAlbumCoverEnabled}
            weatherCity={appState.settings.weatherCity}
            gitAgentModel={appState.settings.gitAgentModel}
            brainstormRequestModel={appState.settings.requestModels.codex}
            availableQuickToolModels={availableQuickToolModels}
            localModelEntries={appState.settings.localModelEntries}
            modelPickerCustomization={modelPickerCustomization}
            autoUrgeEnabled={appState.settings.autoUrgeEnabled}
            autoUrgeProfiles={appState.settings.autoUrgeProfiles}
            autoUrgeMessage={appState.settings.autoUrgeMessage}
            autoUrgeSuccessKeyword={appState.settings.autoUrgeSuccessKeyword}
            autoCompactEnabled={appState.settings.autoCompactEnabled}
            autoCompactThresholdPercent={appState.settings.autoCompactThresholdPercent}
            globalUrgeActive={
              appState.settings.autoUrgeEnabled &&
              appState.settings.autoUrgeGlobalControlEnabled &&
              appState.settings.autoUrgeGlobalActive
            }
            globalUrgeProfileId={appState.settings.autoUrgeGlobalProfileId}
            repeatLoopEnabled={appState.settings.repeatLoopEnabled}
            wakeTimerEnabled={appState.settings.wakeTimerEnabled}
            resolveDefaultReasoningEffort={resolveBoardDefaultReasoningEffort}
            defaultAdminAccess={appState.settings.defaultAdminAccess}
            onSetAutoUrgeEnabled={setAutoUrgeEnabled}
            onProjectSchedules={() => setSchedulePath(column.workspacePath)}
            onChangeColumn={(patch) => {
              if (patch.workspacePath !== undefined) {
                openWorkspacePath(column.id, patch.workspacePath)
                return
              }
              applyAction({ type: 'updateColumn', columnId: column.id, patch })
            }}
            onChangeCardModel={(cardId, provider, model) =>
              changeCardModelSelection(column.id, cardId, provider, model)
            }
            onChangeCardReasoningEffort={(cardId, reasoningEffort) =>
              changeCardReasoningEffort(column.id, cardId, reasoningEffort)
            }
            onToggleCardPlanMode={(cardId) => toggleCardPlanMode(column.id, cardId)}
            onToggleCardThinking={(cardId) => toggleCardThinking(column.id, cardId)}
            onToggleCardCollapsed={(cardId) => toggleCardCollapsed(column.id, cardId)}
            onMarkCardRead={(cardId) =>
              (() => {
                const action: IdeAction = {
                  type: 'updateCard',
                  columnId: column.id,
                  cardId,
                  patch: { unread: false, completionGlow: false },
                }
                persistAfterAction(action.type, applyAction(action))
              })()
            }
            onChangeCardDraft={(cardId, draft) => {
              const currentDraft = column.cards[cardId]?.draft ?? ''
              if (currentDraft === draft) {
                return
              }

              const nextState = applyAction({ type: 'setCardDraft', columnId: column.id, cardId, draft })

              // Empty drafts are less urgent than send/clear flows; queue them so
              // repeated composer edits cannot force synchronous full-state saves.
              if (draft.length === 0) {
                persistQueued(nextState)
              }
            }}
            onChangeCardStickyNote={(cardId, content) =>
              (() => {
                const action: IdeAction = {
                  type: 'updateCard',
                  columnId: column.id,
                  cardId,
                  patch: { stickyNote: content },
                }
                persistAfterAction(action.type, applyAction(action))
              })()
            }
            automationBoardActions={automationBoardActions}
            automationBoardWorkspace={resolveAutomationBoardWorkspace(
              appState,
              column.workspacePath,
            )}
            stickyNoteArchivedContent={
              appState.stickyNoteArchive[column.workspacePath]?.content ?? ''
            }
            stickyNoteArchivedViewState={
              appState.stickyNoteArchive[column.workspacePath]?.viewState
            }
            onPatchCard={(cardId, patch) => {
              if ('agentEngine' in patch) {
                cancelFallbackRetry(cardId, { resetCount: true })
                streamRecoveryRetrySchedulerRef.current.cancel(cardId)
                const action: IdeAction = { type: 'setCardAgentEngine', columnId: column.id, cardId, agentEngine: patch.agentEngine }
                persistAfterAction(action.type, applyAction(action))
                return
              }
              // 换接口要连带寄存 / 归还原生会话，走专门的 action 而不是普通 updateCard。
              if ('profileId' in patch) {
                const { profileId, ...rest } = patch
                const action: IdeAction = {
                  type: 'setCardProviderProfile',
                  columnId: column.id,
                  cardId,
                  profileId: profileId ?? '',
                }
                persistAfterAction(action.type, applyAction(action))
                if (Object.keys(rest).length === 0) return
                patch = rest
              }
              patchCardWithWakeTimerRearm(column.id, cardId, patch, {
                rememberPreference: true,
              })
            }}
            onChangeCardTitle={(cardId, title) =>
              (() => {
                const action: IdeAction = {
                  type: 'updateCard',
                  columnId: column.id,
                  cardId,
                  patch: { title },
                }
                persistAfterAction(action.type, applyAction(action))
              })()
            }
            onReorderColumn={(sourceColumnId, targetColumnId, placement) =>
              applyAction({
                type: 'reorderColumn',
                sourceColumnId,
                targetColumnId,
                placement,
              })
            }
            onRemoveColumn={() => openCloseWorkspaceDialog(column.id)}
            onDockColumn={() => dockColumnWithAnimation(column.id)}
            onResizeColumn={(widths) =>
              applyAction({
                type: 'setColumnWidths',
                widths,
              })
            }
            onAddTab={(paneId) =>
              {
                rememberPaneTarget(column.id, paneId)
                applyAction({
                  type: 'addTab',
                  columnId: column.id,
                  paneId,
                })
              }
            }
            onSplitPane={(paneId, direction, placement, tabId, newPaneId) =>
              applyAction({
                type: 'splitPane',
                columnId: column.id,
                paneId,
                direction,
                placement,
                tabId,
                newPaneId,
              })
            }
            onSplitMoveTab={(sourcePaneId, targetPaneId, tabId, direction, placement, newPaneId) =>
              applyAction({
                type: 'splitMoveTab',
                columnId: column.id,
                sourcePaneId,
                targetPaneId,
                tabId,
                direction,
                placement,
                newPaneId,
              })
            }
            onCloseTab={(paneId, tabIds) => void closeTab(column.id, paneId, tabIds)}
            onMoveTab={(sourceColumnId, sourcePaneId, tabId, targetColumnId, targetPaneId, index) => {
              // 跨工作区搬走的卡片会被 reducer 重绑到新列并清掉 session，旧进程留着只会继续
              // 改旧工作区、把回复投递到已经不存在的位置，所以这里必须把它停掉，并同时清掉
              // 它的待发送队列（两者必须成对，见 app-helpers 的决策注释）。
              const moveSideEffects = resolveTabMoveSideEffects(appStateRef.current, {
                sourceColumnId,
                sourcePaneId,
                tabId,
                targetColumnId,
                targetPaneId,
              })

              // 流缓冲和旧输入框都绑定源列。先搬卡再停流会把最后一段写到空位置，
              // 组件卸载时才同步草稿也已经太迟。只在确认允许跨列后收集这一张。
              if (moveSideEffects.stopBackgroundRun) {
                window.dispatchEvent(new Event(collectCardDraftEvent(tabId)))
                void closeStream(tabId, true)
              }

              applyAction({
                type: 'moveTab',
                sourceColumnId,
                sourcePaneId,
                tabId,
                targetColumnId,
                targetPaneId,
                index,
              })

              if (moveSideEffects.clearQueuedSends) {
                clearQueuedSends(tabId)
              }
            }}
            onReorderTab={(paneId, tabId, index) =>
              applyAction({
                type: 'reorderTab',
                columnId: column.id,
                paneId,
                tabId,
                index,
              })
            }
            onSetActiveTab={(paneId, tabId) =>
              {
                rememberPaneTarget(column.id, paneId)
                applyAction({
                  type: 'setActiveTab',
                  columnId: column.id,
                  paneId,
                  tabId,
                })
              }
            }
            onResizePane={(splitId, ratios) =>
              applyAction({
                type: 'resizePane',
                columnId: column.id,
                splitId,
                ratios,
              })
            }
            onActivatePane={(paneId) => rememberPaneTarget(column.id, paneId)}
            onSendMessage={(cardId, prompt, attachments, options) =>
              sendMessage(column.id, cardId, prompt, attachments, options)
            }
            onStopMessage={(cardId) => stopCard(cardId)}
            onCancelQueuedSends={(cardId) => cancelQueuedSendsToDraft(cardId)}
            onChangeQueuedSend={changeQueuedSendItem}
            onSendNextQueuedNow={(cardId) => dispatchNextQueuedSend(column.id, cardId, true)}
            onCancelWakeTimerBatch={(cardId) => cancelWakeTimerBatch(column.id, cardId)}
            onWakeTimerBatchNow={(cardId) => sendWakeTimerBatchNow(column.id, cardId)}
            onManualRecoverStream={(cardId) => manuallyRecoverStream(column.id, cardId)}
            onContinueLoopRun={(card, run) => handleContinueLoopRun(column.id, card, run)}
            onForkConversation={(cardId, messageId) => {
              void (async () => {
                // Lossless path: copy the provider's native session file
                // truncated before the fork point, so the forked card resumes
                // with full context instead of the budgeted transcript replay.
                const sourceCard = column.cards[cardId]
                const forkPoint = sourceCard
                  ? resolveForkPointMessage(sourceCard.messages, messageId)
                  : null
                const forkedSessionId =
                  sourceCard?.sessionId?.trim() && forkPoint && forkPoint.messageIndex > 0
                    ? await forkProviderSession({
                        accountId: sessionAccount(sourceCard),
                        provider: sourceCard.provider,
                        workspacePath: column.workspacePath,
                        sessionId: sourceCard.sessionId,
                        forkPoint: {
                          content: forkPoint.message.content,
                          createdAt: forkPoint.message.createdAt,
                        },
                      }).catch(() => null)
                    : null
                const action: IdeAction = {
                  type: 'forkConversation',
                  columnId: column.id,
                  cardId,
                  messageId,
                  ...(forkedSessionId ? { forkedSessionId } : {}),
                }
                persistAfterAction(action.type, applyAction(action))
              })()
            }}
            onOpenFile={(paneId, relativePath, options) => {
              openTextEditorTabWithLookup(column.id, paneId, relativePath, options?.line)
            }}
            onOpenAgentSession={(paneId, request) => openAgentSessionTab(column.id, paneId, request)}
            recentWorkspaces={appState.settings.recentWorkspaces}
            onRecordRecentWorkspace={(path) => applyAction({ type: 'recordRecentWorkspace', path })}
            onRemoveRecentWorkspaces={(paths) => applyAction({ type: 'removeRecentWorkspaces', paths })}
            sessionHistory={sessionHistory}
            cardRecoveryStatuses={displayedStreamStatuses}
            queuedSendSummaries={queuedSendSummaries}
            onRestoreSession={(entryId, hit, archived) => handleRestoreSession(column.id, entryId, hit, archived)}
            onDeleteHistoryEntry={handleDeleteHistoryEntry}
            onArchiveHistoryEntry={handleArchiveHistoryEntry}
            onImportExternalSession={(entry) =>
              applyAction({
                type: 'importExternalSession',
                columnId: column.id,
                paneId: resolveColumnPaneTarget(column.id),
                entry,
              })
            }
            />
          )
        })}
        </PiSetupContext.Provider>
        </ManualReflectionContext.Provider>
      </main>

      {cliMissingProvider ? (() => {
        const copy = getCliMissingCopy(appState.settings.language, cliMissingProvider)
        const closeDialog = () => setCliMissingProvider(null)
        const zh = appState.settings.language === 'zh-CN'
        const tool = getProviderLabel(appState.settings.language, cliMissingProvider)
        const cliError = cliMissingInstallState === 'error'
        const cliReady = cliMissingInstallState === 'success'
        return (
          <div className="structured-preview-layer">
            <div className="structured-preview-backdrop" onClick={closeDialog} />
            <section
              className="structured-preview-dialog state-recovery-dialog cli-missing-dialog"
              role="dialog"
              aria-modal="true"
              aria-labelledby="cli-missing-title"
            >
              <div className="structured-preview-card state-recovery-card">
                <div className="structured-preview-header">
                  <div className="structured-preview-copy">
                    {cliMissingInstallState === 'idle' && <div className="eyebrow">{copy.eyebrow}</div>}
                    <h3 id="cli-missing-title">{cliMissingInstallState === 'idle' ? copy.title : `${tool} CLI`}</h3>
                    {cliMissingInstallState === 'idle' && <p className="settings-note">{copy.description}</p>}
                  </div>
                </div>
                <div className="structured-preview-body state-recovery-body">
                  {cliMissingInstallState === 'idle' && <p className="settings-note"><code>{copy.manualHint}</code></p>}
                  {cliReady ? (
                    <div className="panel-alert is-success" role="status">{copy.success}</div>
                  ) : cliError && failedSetup && !setupReadFailed ? (
                    <SetupHelp status={failedSetup} language={appState.settings.language} />
                  ) : cliError ? (
                    <div className="panel-alert" role="alert">
                      {setupReadFailed ? detectionMessage(zh) : zh
                        ? `仍未检测到 ${tool}。请重新检测，若已装好仍找不到，请退出并重新打开 Chill Vibe。`
                        : `${tool} was not detected. Check again or reopen Chill Vibe if it is already installed.`}
                    </div>
                  ) : null}
                  <div className="state-recovery-dialog-actions">
                    {cliReady ? (
                      <AppButton tone="primary" type="button" onClick={closeDialog}>
                        {appState.settings.language === 'zh-CN' ? '好的' : 'OK'}
                      </AppButton>
                    ) : (
                      <AppButton
                        tone="primary"
                        type="button"
                        disabled={cliMissingInstallState === 'running' || setupStatusPending || setupStatus?.state === 'unsupported' || setupReadFailed}
                        onClick={() => {
                          setCliInstallRequested(true)
                          void handleRunSetup(cliMissingProvider)
                        }}
                      >
                        {cliMissingInstallState === 'running' ? copy.installing : cliError ? (zh ? '重试安装' : 'Retry setup') : copy.install}
                      </AppButton>
                    )}
                    {cliError && <AppButton type="button" disabled={setupStatusPending} onClick={recheckSetup}>{recheckLabel}</AppButton>}
                    <AppButton
                      type="button"
                      onClick={() => {
                        closeDialog()
                        setActiveTopTab('settings')
                        focusSettingsItem('environment')
                      }}
                    >
                      {copy.openSettings}
                    </AppButton>
                    {!cliReady && <AppButton type="button" onClick={closeDialog}>
                      {copy.later}
                    </AppButton>}
                  </div>
                </div>
              </div>
            </section>
          </div>
        )
      })() : null}

      {recentCrashRecovery && !startupRecovery ? (
        <div className="structured-preview-layer">
          <div className="structured-preview-backdrop" />
          <section
            className="structured-preview-dialog state-recovery-dialog"
            role="dialog"
            aria-modal="true"
            aria-labelledby="recent-crash-recovery-title"
          >
            <div className="structured-preview-card state-recovery-card">
              <div className="structured-preview-header">
                <div className="structured-preview-copy">
                  <div className="eyebrow">{recentCrashCopy.eyebrow}</div>
                  <h3 id="recent-crash-recovery-title">{recentCrashCopy.title}</h3>
                  <p className="settings-note">
                    {recentCrashCopy.description(recentCrashRecovery.sessionHistoryEntryIds.length)}
                  </p>
                </div>
              </div>

              <div className="structured-preview-body state-recovery-body">
                <div className="state-recovery-section">
                  <div className="settings-section-title">{recentCrashCopy.detailsTitle}</div>
                  <div className="state-recovery-issue">
                    <div className="state-recovery-issue-meta">
                      <span>
                        {recentCrashCopy.crashedAt}:{' '}
                        {formatLocalizedDateTime(appState.settings.language, recentCrashRecovery.crashedAt)}
                      </span>
                      <span>
                        {recentCrashRecovery.sessionHistoryEntryIds.length}
                        {appState.settings.language === 'zh-CN' ? ' 个会话已归档' : ' archived sessions'}
                      </span>
                    </div>
                    {recentCrashRecovery.errorSummary.trim() ? (
                      <p>
                        {recentCrashCopy.errorSummary}: {recentCrashRecovery.errorSummary.trim()}
                      </p>
                    ) : null}
                  </div>
                </div>

                {recentCrashActionError ? (
                  <div className="panel-alert" role="alert">
                    {recentCrashActionError}
                  </div>
                ) : null}

                <div className="state-recovery-dialog-actions">
                  <AppButton
                    tone="primary"
                    type="button"
                    disabled={recentCrashActionPending}
                    onClick={() => void handleRestoreRecentCrashSessions()}
                  >
                    {recentCrashActionPending ? recentCrashCopy.pending : recentCrashCopy.restore}
                  </AppButton>
                  <AppButton
                    type="button"
                    disabled={recentCrashActionPending}
                    onClick={() => void handleDismissRecentCrash()}
                  >
                    {recentCrashActionPending ? recentCrashCopy.pending : recentCrashCopy.dismiss}
                  </AppButton>
                </div>
              </div>
            </div>
          </section>
        </div>
      ) : null}

      {reminderVersion && !settingsOpen && !onboardingOpen && (
        <aside className="app-update-notice" role="status">
          <strong>{text.updateAvailable(reminderVersion)}</strong>
          <button className="update-dismiss" type="button" aria-label={text.updateDismiss} title={text.updateDismiss}
            onClick={dismissReminder}>×</button>
          <div className="update-notes">
            {highlights.length ? <ul>{highlights.slice(0, 2).map((line, i) => <li key={i}>{line}</li>)}</ul> : text.updateNoNotes}
          </div>
          {scheduled && <div className="update-idle-hint">{text.updateIdleHint}</div>}
          <div className="update-notice-actions">
            {updateTarget && (
              <button type="button" onClick={toggleIdleUpdate} title={text.updateIdleHint}>
                {scheduled ? text.updateCancel : text.updateSchedule}
              </button>
            )}
            <button type="button" onClick={() => {
              dismissReminder()
              setActiveTopTab('settings')
              focusSettingsItem('update')
            }}>{text.updateView}</button>
          </div>
        </aside>
      )}
      {activeTab === 'ambience' && !onboardingOpen && cliCompatStatus && (
        <CliCompatReminder
          status={cliCompatStatus}
          language={appState.settings.language}
          onSettings={() => {
            setActiveTopTab('settings')
            focusSettingsItem('cli-compat')
          }}
        />
      )}
      {onboardingOpen ? (
        <div className="onboarding-shell">
          <div className="onboarding-backdrop" />
          <section
            className="onboarding-dialog"
            role="dialog"
            aria-modal="true"
            aria-labelledby="onboarding-title"
          >
            <div className="onboarding-card">
              <div className="onboarding-head">
                <div className="onboarding-copy">
                  <div className="eyebrow">{onboardingText.eyebrow}</div>
                  <h2 id="onboarding-title">{onboardingText.title}</h2>
                </div>

                <div className="wizard-language-toggle" role="group" aria-label={onboardingText.languageToggle}>
                  {onboardingLanguages.map((language) => {
                    const active = onboardingLanguage === language.value

                    return (
                      <button
                        key={language.value}
                        id={language.value === 'zh-CN' ? 'wizard-language-zh' : 'wizard-language-en'}
                        type="button"
                        className={`wizard-language-chip${active ? ' is-active' : ''}`}
                        aria-pressed={active}
                        aria-label={language.label}
                        onClick={() => setGuideLanguage(language.value)}
                      >
                        <span aria-hidden="true">{language.flag}</span>
                        <span>{language.label}</span>
                      </button>
                    )
                  })}
                </div>
              </div>

              <div className="onboarding-summary-list">
                <div
                  className={`onboarding-summary-item${
                    onboardingStage === 'setup'
                      ? ' is-current'
                      : onboardingEnvironmentReady || onboardingSetupSkipped
                        ? ' is-complete'
                        : ''
                  }`}
                >
                  <div className="onboarding-summary-number">1</div>
                  <div>
                    <strong>{onboardingText.setupStepTitle}</strong>
                    <p>{onboardingSetupSummary}</p>
                  </div>
                </div>

                <div
                  className={`onboarding-summary-item${
                    onboardingStage === 'account'
                      ? ' is-current'
                      : onboardingStage === 'model' || onboardingStage === 'complete'
                        ? ' is-complete'
                        : ''
                  }`}
                >
                  <div className="onboarding-summary-number">2</div>
                  <div>
                    <strong>{wizardText.stepAccount}</strong>
                    <p>{onboardingImportSummary}</p>
                  </div>
                </div>

                <div
                  className={`onboarding-summary-item${
                    onboardingStage === 'model'
                      ? ' is-current'
                      : onboardingStage === 'complete'
                        ? ' is-complete'
                        : ''
                  }`}
                >
                  <div className="onboarding-summary-number">3</div>
                  <div>
                    <strong>{wizardText.stepModel}</strong>
                    <p>{onboardingModelSummary}</p>
                  </div>
                </div>
              </div>

              {onboardingImportError ? (
                <div className="panel-alert" role="alert">
                  {onboardingImportError}
                </div>
              ) : null}

              <div className="onboarding-stage-card">
                {guideCheck ? (
                  <p role="alert">{checkMessage(guideZh)}</p>
                ) : onboardingStage === 'setup' && failedSetup ? (
                  <SetupHelp key={failedSetup.finishedAt} status={failedSetup} language={onboardingLanguage} />
                ) : (
                  <>
                    <div className="settings-section-title">{onboardingCurrentTitle}</div>
                    <p className="settings-note">{onboardingCurrentDescription}</p>
                  </>
                )}

                {onboardingStage === 'account' ? (
                  <div className="onboarding-account-form" data-testid="onboarding-account-form">
                    <label className="settings-field" htmlFor="onboarding-account-provider">
                      <span>{wizardText.accountProvider}</span>
                      <select
                        id="onboarding-account-provider"
                        className="control settings-input"
                        value={onboardingAccountDraft.provider}
                        disabled={onboardingConnecting}
                        onChange={(event) =>
                          setOnboardingAccountDraft((prev) => ({
                            ...prev,
                            provider:
                              event.target.value === 'codex' || event.target.value === 'gemini'
                                ? event.target.value
                                : 'claude',
                          }))
                        }
                      >
                        <option value="claude">Claude</option>
                        <option value="codex">Codex</option>
                        <option value="gemini">Gemini</option>
                      </select>
                    </label>
                    <ProviderAccount key={onboardingLogin.provider} account={onboardingLogin} language={onboardingLanguage} disabled={routingImportPending} />
                    <label className="settings-field" htmlFor="onboarding-account-api-key">
                      <span>{wizardText.accountApiKey}</span>
                      <input
                        id="onboarding-account-api-key"
                        className="control settings-input"
                        type="password"
                        autoComplete="off"
                        placeholder={wizardText.accountApiKeyPlaceholder}
                        value={onboardingAccountDraft.apiKey}
                        onChange={(event) =>
                          setOnboardingAccountDraft((prev) => ({ ...prev, apiKey: event.target.value }))
                        }
                      />
                    </label>
                    <label className="settings-field" htmlFor="onboarding-account-base-url">
                      <span>{wizardText.accountBaseUrl}</span>
                      <input
                        id="onboarding-account-base-url"
                        className="control settings-input"
                        value={onboardingAccountDraft.baseUrl}
                        placeholder={
                          onboardingAccountDraft.provider === 'claude'
                            ? 'https://api.anthropic.com'
                            : onboardingAccountDraft.provider === 'gemini'
                              ? 'https://generativelanguage.googleapis.com'
                              : 'https://api.openai.com/v1'
                        }
                        onChange={(event) =>
                          setOnboardingAccountDraft((prev) => ({ ...prev, baseUrl: event.target.value }))
                        }
                      />
                    </label>
                    {!onboardingAccountDraft.apiKey.trim() ? (
                      <p className="settings-note onboarding-account-hint" data-testid="onboarding-account-hint">
                        {wizardText.accountSaveHint}
                      </p>
                    ) : null}
                  </div>
                ) : null}

                {onboardingStage === 'model' ? (
                  <div className="onboarding-model-form" data-testid="onboarding-model-form">
                    {(['claude', 'codex', 'gemini'] as const).map((provider) => (
                      <label className="settings-field" htmlFor={`onboarding-model-${provider}`} key={provider}>
                        <span>{getProviderLabel(onboardingLanguage, provider)}</span>
                        <input
                          id={`onboarding-model-${provider}`}
                          className="control settings-input"
                          value={appState.settings.requestModels[provider]}
                          placeholder={provider === 'claude' ? DEFAULT_CLAUDE_MODEL : provider === 'gemini' ? DEFAULT_GEMINI_MODEL : DEFAULT_CODEX_MODEL}
                          onChange={(event) =>
                            applyAction({ type: 'updateRequestModels', patch: { [provider]: event.target.value } })
                          }
                        />
                      </label>
                    ))}
                  </div>
                ) : null}
              </div>

              <div className="settings-actions onboarding-actions">
                {guideCheck ? (
                  <>
                    <AppButton type="button" tone="primary" disabled={setupStatusPending} onClick={recheckSetup}>
                      {guideZh ? '重新检测' : 'Check again'}
                    </AppButton>
                    <AppButton type="button" onClick={() => onboardingStatus ? setOnboardingSetupSkipped(true) : setOnboardingOpen(false)}>
                      {onboardingText.skipForNow}
                    </AppButton>
                  </>
                ) : onboardingStage === 'loading' ? (
                  <AppButton tone="primary" type="button" disabled>{onboardingText.installing}</AppButton>
                ) : onboardingStage === 'setup' ? (
                  <>
                    {setupStatus?.state !== 'unsupported' && (
                      <AppButton
                        tone="primary"
                        type="button"
                        disabled={setupStatusPending || setupStatus?.state === 'running'}
                        onClick={() => void handleRunSetup()}
                      >
                        {onboardingSetupButtonLabel}
                      </AppButton>
                    )}
                    {(failedSetup || setupStatus?.state === 'running') && (
                      <AppButton type="button" onClick={() => setOnboardingSetupSkipped(true)}>
                        {failedSetup ? onboardingText.skipForNow : guideZh ? '后台安装，先继续' : 'Continue in background'}
                      </AppButton>
                    )}
                  </>
                ) : null}

                {onboardingStage === 'account' ? (
                  <>
                    {onboardingStatus?.ccSwitch.available ? (
                      <AppButton
                        tone="primary"
                        type="button"
                        disabled={onboardingConnecting || routingImportPending}
                        onClick={() => void handleOnboardingImport()}
                      >
                        {onboardingText.importNow}
                      </AppButton>
                    ) : null}
                    <AppButton
                      tone={onboardingStatus?.ccSwitch.available ? 'ghost' : 'primary'}
                      type="button"
                      disabled={onboardingConnecting || routingImportPending || !onboardingAccountDraft.apiKey.trim()}
                      title={!onboardingAccountDraft.apiKey.trim() ? wizardText.accountSaveDisabledReason : undefined}
                      onClick={saveOnboardingAccount}
                    >
                      {wizardText.accountSave}
                    </AppButton>
                    <AppButton
                      type="button"
                      disabled={onboardingConnecting || routingImportPending}
                      onClick={() => {
                        setOnboardingAccountState('skipped')
                        setOnboardingImportError(null)
                      }}
                    >
                      {onboardingText.skipForNow}
                    </AppButton>
                  </>
                ) : null}

                {onboardingStage === 'model' ? (
                  <AppButton tone="primary" type="button" onClick={() => setOnboardingModelState('confirmed')}>
                    {wizardText.modelConfirm}
                  </AppButton>
                ) : null}

                {onboardingStage === 'complete' ? (
                  <AppButton tone="primary" type="button" onClick={completeOnboarding}>
                    {onboardingText.openWorkspace}
                  </AppButton>
                ) : null}
              </div>
            </div>
          </section>
        </div>
      ) : null}

      {idleArchive.dialog}
      {clearUserDataDialogOpen ? (
        <div className="structured-preview-layer">
          <div className="structured-preview-backdrop" onClick={closeClearUserDataDialog} />
          <section
            className="structured-preview-dialog settings-danger-dialog"
            role="dialog"
            aria-modal="true"
            aria-labelledby="clear-user-data-dialog-title"
          >
            <div className="structured-preview-card settings-danger-card">
              <div className="structured-preview-header">
                <div className="structured-preview-copy">
                  <h3 id="clear-user-data-dialog-title">{text.clearUserDataDialogTitle}</h3>
                  <p className="settings-note">{text.clearUserDataDialogBody}</p>
                </div>

                <button
                  type="button"
                  className="btn btn-ghost structured-preview-close"
                  onClick={closeClearUserDataDialog}
                  disabled={clearUserDataPending}
                  aria-label={text.clearUserDataCancel}
                >
                  <CloseIcon />
                </button>
              </div>

              <div className="structured-preview-body settings-danger-body">
                <ul className="settings-danger-list">
                  <li>{text.clearUserDataDialogChats}</li>
                  <li>{text.clearUserDataDialogSettings}</li>
                  <li>{text.clearUserDataDialogCaches}</li>
                </ul>
                <p className="settings-danger-warning" role="alert">
                  {text.clearUserDataDialogWarning}
                </p>

                <div className="settings-actions settings-danger-actions">
                  <AppButton
                    type="button"
                    disabled={clearUserDataPending}
                    onClick={closeClearUserDataDialog}
                  >
                    {text.clearUserDataCancel}
                  </AppButton>
                  <AppButton
                    type="button"
                    className="settings-danger-button settings-danger-button-confirm"
                    disabled={clearUserDataPending}
                    onClick={handleClearUserData}
                  >
                    {clearUserDataPending ? text.clearUserDataPending : text.clearUserDataConfirm}
                  </AppButton>
                </div>
              </div>
            </div>
          </section>
        </div>
      ) : null}

      {remoteMonitorDialogOpen ? (
        <div className="structured-preview-layer">
          <div className="structured-preview-backdrop" onClick={closeRemoteMonitorDialog} />
          <section
            className="structured-preview-dialog remote-monitor-dialog"
            role="dialog"
            aria-modal="true"
            aria-labelledby="remote-monitor-dialog-title"
          >
            <div className="structured-preview-card remote-monitor-card">
              <div className="structured-preview-header">
                <div className="structured-preview-copy">
                  <h3 id="remote-monitor-dialog-title">{text.remoteMonitorDialogTitle}</h3>
                  <p className="settings-note">{text.remoteMonitorDialogBody}</p>
                </div>

                <button
                  type="button"
                  className="btn btn-ghost structured-preview-close"
                  onClick={closeRemoteMonitorDialog}
                  aria-label={text.remoteMonitorCloseDialog}
                >
                  <CloseIcon />
                </button>
              </div>

              <div className="structured-preview-body remote-monitor-body">
                <div className="remote-monitor-pane">
                {remoteMonitorError ? (
                  <p className="settings-danger-warning" role="alert">
                    {text.remoteMonitorStartFailed(remoteMonitorError)}
                  </p>
                ) : remoteMonitorInfo ? (
                  <>
                    <div className="remote-monitor-qr-frame">
                      <img
                        className="remote-monitor-qr-image"
                        src={remoteMonitorInfo.qrDataUrl}
                        alt={text.remoteMonitorDialogTitle}
                      />
                    </div>
                    {remoteMonitorInfo.lanFallback ? (
                      <p className="settings-danger-warning" role="alert">
                        {text.remoteMonitorLanFallbackWarning}
                      </p>
                    ) : null}
                    <button
                      type="button"
                      className="remote-monitor-url"
                      title={text.remoteMonitorCopyLink}
                      onClick={handleCopyRemoteMonitorLink}
                    >
                      {remoteMonitorInfo.url}
                    </button>
                    <p className="settings-note remote-monitor-meta">
                      {remoteMonitorLinkCopied
                        ? text.remoteMonitorLinkCopied
                        : text.remoteMonitorClientCount(remoteMonitorClientCount)}
                    </p>
                    <p className="settings-note">{text.remoteMonitorSecurityNote}</p>
                    <div className="settings-actions remote-monitor-actions">
                      <AppButton type="button" onClick={handleCopyRemoteMonitorLink}>
                        {text.remoteMonitorCopyLink}
                      </AppButton>
                      <AppButton
                        type="button"
                        className="settings-danger-button settings-danger-button-confirm"
                        onClick={handleStopRemoteMonitor}
                      >
                        {text.remoteMonitorStop}
                      </AppButton>
                    </div>
                  </>
                ) : (
                  <p className="settings-note">{text.remoteMonitorStarting}</p>
                )}
                </div>

                {isRemoteDispatchSupported() ? (
                  <RemoteDispatchSection
                    text={text}
                    columns={appState.columns}
                    links={remoteDispatchLinks}
                    selectedColumnId={remoteDispatchColumnId}
                    error={remoteDispatchError}
                    copiedLinkId={remoteDispatchCopiedId}
                    onSelectColumn={setRemoteDispatchColumnId}
                    onCreate={handleCreateRemoteDispatchLink}
                    onCopy={handleCopyRemoteDispatchLink}
                    onRevoke={handleRevokeRemoteDispatchLink}
                    onSetAccess={handleSetRemoteDispatchAccess}
                  />
                ) : null}
              </div>
            </div>
          </section>
        </div>
      ) : null}

      {codexFastModeDialogOpen ? (
        <div className="structured-preview-layer">
          <div className="structured-preview-backdrop" onClick={closeCodexFastModeDialog} />
          <section
            className="structured-preview-dialog settings-danger-dialog codex-fast-mode-dialog"
            role="dialog"
            aria-modal="true"
            aria-labelledby="codex-fast-mode-dialog-title"
          >
            <div className="structured-preview-card settings-danger-card">
              <div className="structured-preview-header">
                <div className="structured-preview-copy">
                  <h3 id="codex-fast-mode-dialog-title">{text.codexFastModeDialogTitle}</h3>
                  <p className="settings-note">{text.codexFastModeDialogBody}</p>
                </div>

                <button
                  type="button"
                  className="btn btn-ghost structured-preview-close"
                  onClick={closeCodexFastModeDialog}
                  aria-label={text.codexFastModeDialogCancel}
                >
                  <CloseIcon />
                </button>
              </div>

              <div className="structured-preview-body settings-danger-body">
                <p className="settings-danger-warning" role="alert">
                  {text.codexFastModeDialogWarning}
                </p>

                <div className="settings-actions settings-danger-actions">
                  <AppButton type="button" onClick={closeCodexFastModeDialog}>
                    {text.codexFastModeDialogCancel}
                  </AppButton>
                  <AppButton
                    type="button"
                    className="settings-danger-button settings-danger-button-confirm"
                    onClick={confirmCodexFastMode}
                  >
                    {text.codexFastModeDialogConfirm}
                  </AppButton>
                </div>
              </div>
            </div>
          </section>
        </div>
      ) : null}

      {modelUpgradeDialogVisible ? (
        <div className="structured-preview-layer">
          <div className="structured-preview-backdrop" onClick={dismissModelUpgrade} />
          <section
            className="structured-preview-dialog model-upgrade-dialog"
            role="dialog"
            aria-modal="true"
            aria-labelledby="model-upgrade-dialog-title"
          >
            <div className="structured-preview-card">
              <div className="structured-preview-header">
                <div className="structured-preview-copy">
                  <h3 id="model-upgrade-dialog-title">{text.modelUpgradeDialogTitle}</h3>
                  <p className="settings-note">{text.modelUpgradeDialogBody}</p>
                </div>
              </div>

              <div className="structured-preview-body">
                <ul className="model-upgrade-list">
                  {modelUpgradeSuggestions.map((suggestion) => (
                    <li key={suggestion.key}>
                      <strong>{getProviderLabel(appState.settings.language, suggestion.provider)}</strong>
                      {text.modelUpgradeItemSeparator}
                      {getModelLabel(suggestion.provider, suggestion.from)}
                      {' → '}
                      <strong>{getModelLabel(suggestion.provider, suggestion.to)}</strong>
                    </li>
                  ))}
                </ul>
                <p className="settings-note">{text.modelUpgradeDialogNote}</p>

                <div className="settings-actions">
                  <AppButton type="button" onClick={dismissModelUpgrade}>
                    {text.modelUpgradeDialogKeep}
                  </AppButton>
                  <AppButton tone="primary" type="button" onClick={confirmModelUpgrade}>
                    {text.modelUpgradeDialogConfirm}
                  </AppButton>
                </div>
              </div>
            </div>
          </section>
        </div>
      ) : null}

      {modelDiscoveryDialogVisible ? (
        <div className="structured-preview-layer">
          <div className="structured-preview-backdrop" onClick={dismissModelDiscovery} />
          <section
            className="structured-preview-dialog model-upgrade-dialog model-discovery-dialog"
            role="dialog"
            aria-modal="true"
            aria-labelledby="model-discovery-dialog-title"
          >
            <div className="structured-preview-card">
              <div className="structured-preview-header">
                <div className="structured-preview-copy">
                  <h3 id="model-discovery-dialog-title">{text.modelDiscoveryDialogTitle}</h3>
                  <p className="settings-note">{text.modelDiscoveryDialogBody}</p>
                </div>
              </div>

              <div className="structured-preview-body">
                <ul className="model-upgrade-list model-discovery-list">
                  {newDiscoveredModels.map((entry) => (
                    <li key={entry.key}>
                      <span className="model-discovery-name">
                        <strong>{entry.label}</strong>
                        <span className="model-discovery-meta">
                          {getProviderLabel(appState.settings.language, entry.provider)}
                          {text.modelUpgradeItemSeparator}
                          <code>{entry.model}</code>
                        </span>
                      </span>
                      <AppButton type="button" onClick={() => resolveDiscoveredModels([entry], true)}>
                        {text.modelDiscoveryDialogAddOne}
                      </AppButton>
                    </li>
                  ))}
                </ul>
                <p className="settings-note">{text.modelDiscoveryDialogNote}</p>

                <div className="settings-actions">
                  <AppButton type="button" onClick={dismissModelDiscovery}>
                    {text.modelDiscoveryDialogIgnore}
                  </AppButton>
                  <AppButton tone="primary" type="button" onClick={() => resolveDiscoveredModels(newDiscoveredModels, true)}>
                    {text.modelDiscoveryDialogAddAll}
                  </AppButton>
                </div>
              </div>
            </div>
          </section>
        </div>
      ) : null}

      {schedulePath && (
        <ProjectSchedules
          settings={appState.settings}
          customization={modelPickerCustomization}
          path={schedulePath}
          setPreferences={projectPreferences => {
            void persistImmediately(applyAction({ type: 'updateSettings', patch: { projectPreferences } }))
          }}
          setProfiles={projectProfiles => {
            void persistImmediately(applyAction({ type: 'updateSettings', patch: { projectProfiles } }))
          }}
          zh={appState.settings.language === 'zh-CN'}
          tasks={appState.settings.projectSchedules ?? []}
          columns={appState.columns}
          openRun={async taskId => {
            const { columns, settings } = appStateRef.current
            const task = settings.projectSchedules?.find(t => t.id === taskId)
            if (!task?.lastRun) return false
            const view = scheduleRunView(task, columns)
            if (!view?.columnId) return false
            if (task.lastRun.entryId) return handleRestoreSession(view.columnId, task.lastRun.entryId)
            navigateToCard(task.lastRun.cardId)
            return true
          }}
          launchFailed={launchFailed}
          close={() => setSchedulePath('')}
          change={(id, update) => {
            const tasks = appStateRef.current.settings.projectSchedules ?? []
            const projectSchedules = updateScheduleList(tasks, id, update)
            persistImmediately(applyAction({ type: 'updateSettings', patch: { projectSchedules } }))
          }}
        />
      )}
      {closeWorkspaceDialogColumnId ? (
        <div className="structured-preview-layer">
          <div className="structured-preview-backdrop" onClick={closeCloseWorkspaceDialog} />
          <section
            className="structured-preview-dialog close-workspace-dialog"
            role="dialog"
            aria-modal="true"
            aria-labelledby="close-workspace-dialog-title"
          >
            <div className="structured-preview-card close-workspace-card">
              <div className="structured-preview-header">
                <div className="structured-preview-copy">
                  <h3 id="close-workspace-dialog-title">{text.closeWorkspaceDialogTitle}</h3>
                  <p className="settings-note">{text.closeWorkspaceDialogBody}</p>
                </div>

                <button
                  type="button"
                  className="btn btn-ghost structured-preview-close"
                  onClick={closeCloseWorkspaceDialog}
                  disabled={closeWorkspacePending}
                  aria-label={text.closeWorkspaceCancel}
                >
                  <CloseIcon />
                </button>
              </div>

              <div className="structured-preview-body close-workspace-body">
                <ul className="settings-danger-list">
                  <li>{text.closeWorkspaceDialogHistory}</li>
                  <li>{text.closeWorkspaceDialogStreams}</li>
                </ul>

                {closeWorkspaceError ? (
                  <p className="settings-note" role="alert">{closeWorkspaceError}</p>
                ) : null}

                <div className="settings-actions settings-danger-actions">
                  <AppButton
                    type="button"
                    disabled={closeWorkspacePending}
                    onClick={closeCloseWorkspaceDialog}
                  >
                    {text.closeWorkspaceCancel}
                  </AppButton>
                  <AppButton
                    type="button"
                    className="settings-danger-button settings-danger-button-confirm"
                    disabled={closeWorkspacePending}
                    onClick={confirmCloseWorkspace}
                  >
                    {closeWorkspacePending ? text.closeWorkspacePending : text.closeWorkspaceConfirm}
                  </AppButton>
                </div>
              </div>
            </div>
          </section>
        </div>
      ) : null}

      {remoteCloseConfirmTargets.length > 0 ? (
        <div className="structured-preview-layer">
          <div className="structured-preview-backdrop" onClick={cancelRemoteSessionClose} />
          <section
            className="structured-preview-dialog close-workspace-dialog close-remote-session-dialog"
            role="dialog"
            aria-modal="true"
            aria-labelledby="close-remote-session-dialog-title"
          >
            <div className="structured-preview-card close-workspace-card">
              <div className="structured-preview-header">
                <div className="structured-preview-copy">
                  <h3 id="close-remote-session-dialog-title">
                    {text.closeRemoteSessionDialogTitle(remoteCloseConfirmCount)}
                  </h3>
                  <p className="settings-note">
                    {text.closeRemoteSessionDialogBody(remoteCloseConfirmCount)}
                  </p>
                </div>

                <button
                  type="button"
                  className="btn btn-ghost structured-preview-close"
                  onClick={cancelRemoteSessionClose}
                  aria-label={text.closeWorkspaceCancel}
                >
                  <CloseIcon />
                </button>
              </div>

              <div className="structured-preview-body close-workspace-body">
                <div className="settings-actions settings-danger-actions">
                  <AppButton type="button" onClick={cancelRemoteSessionClose}>
                    {text.closeWorkspaceCancel}
                  </AppButton>
                  <AppButton
                    type="button"
                    className="settings-danger-button settings-danger-button-confirm"
                    onClick={confirmRemoteSessionClose}
                  >
                    {text.closeRemoteSessionConfirm}
                  </AppButton>
                </div>
              </div>
            </div>
          </section>
        </div>
      ) : null}

      {confidentCloseNotices.length > 0 ? (
        <div className="confident-close-stack" role="status" aria-live="polite">
          {confidentCloseNotices.map((notice) => (
            <ConfidentCloseNotice
              key={notice.id}
              title={notice.title}
              summary={notice.summary}
              label={text.confidentCloseNoticeLabel}
              restoreLabel={text.confidentCloseNoticeRestore}
              dismissLabel={text.confidentCloseNoticeDismiss}
              canRestore={Boolean(notice.entryId)}
              onRestore={() => restoreConfidentClosedSession(notice)}
              onDismiss={() => dismissConfidentCloseNotice(notice.id)}
            />
          ))}
        </div>
      ) : null}

      {renderConfidentCloseTray()}
      {renderModelPromptRulesDialog()}
    </div>,
  )
}

export default App

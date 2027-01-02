import { projectChatSettings, projectPreferencesFor } from '../../shared/codex-chat-settings'
import { isCliLoginProfile, isProviderAccount } from '../../shared/schema'
import { ModelQuota, ProfileQuotaHint } from './ModelQuota'
import { canInterpretAssistantMarkers, splitReplySuggestion } from '../../shared/assistant-control-markers'
import type { QuickMessage } from '../../shared/schema'
import { engineText, reflectionCopy } from '../../shared/i18n'
import { isMessageWindowTrimmed, type ContinueLoopRun } from './repeat-loop'
import {
  buildPendingRouteSwitchNotice,
  detectPendingRouteSwitch,
} from './chat-route-switch-notice'
import { memo, useCallback, useContext, useDeferredValue, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { dispatchCliMissing, getCliMissingCopy } from '../cli-missing-prompt'
import { clearHistoryFocus, getHistoryFocus } from '../session-history-restore'
import type {
  ClipboardEvent,
  CompositionEvent,
  CSSProperties,
  DragEvent,
  FocusEvent,
  KeyboardEvent,
  MouseEvent,
  ReactNode,
  RefObject,
} from 'react'
import { createPortal } from 'react-dom'

import {
  getImageAttachmentUrl,
  providerSupportsImageAttachments,
} from '../../shared/chat-attachments'
import { parseImageAttachmentsFromClipboardHtml } from '../../shared/image-attachment-clipboard'
import { buildAgentPendingCheckInPrompt, isAgentDeclaredPending } from '../../shared/agent-pending-marker'
import {
  getLocaleText,
  getSlashCommandSourceLabel,
} from '../../shared/i18n'
import {
  AUTOMATIONBOARD_TOOL_MODEL,
  BRAINSTORM_TOOL_MODEL,
  FILETREE_TOOL_MODEL,
  GIT_TOOL_MODEL,
  IMAGEEDITOR_TOOL_MODEL,
  MUSIC_TOOL_MODEL,
  STATS_TOOL_MODEL,
  STICKYNOTE_TOOL_MODEL,
  TEXTEDITOR_TOOL_MODEL,
  WEATHER_TOOL_MODEL,
  WHITENOISE_TOOL_MODEL,
  MODEL_OPTIONS,
  TOOL_CARD_MODELS,
  buildModelPickerOptions,
  getModelPickerOptionKey,
  isCodexNoneEffortUnsupportedModel,
  normalizeStoredModel,
  stepModelPickerOption,
  lightUsageKey,
  type ModelOption,
  type ModelPickerCustomization,
} from '../../shared/models'
import {
  getReasoningOptionsForModel,
  getReasoningShortLabel,
  isClaudeAlwaysThinkingModel,
  normalizeReasoningEffortForModel,
  shouldEnableThinkingForDepthChange,
  stepReasoningEffort,
} from '../../shared/reasoning'
import {
  filterSlashCommands,
  getLocalSlashCommands,
  getSlashCompletionQuery,
  isLocalSlashCommandInput,
} from '../../shared/slash-commands'
import type {
  AppLanguage,
  AutoUrgeProfile,
  ChatCard as ChatCardModel,
  ChatMessage,
  ImageAttachment,
  LocalModelEntry,
  ModelPromptRule,
  Provider,
  SlashCommand,
  WakeTimerMode,
} from '../../shared/schema'
import {
  defaultCodexChatSettings,
  resolveReplySuggestions,
  type CodexChatSettings,
} from '../../shared/codex-chat-settings'
import {
  buildRenderableMessages,
  getAskUserAnswerKey,
  getRestoredStickyUserAnchor,
  getRenderableEntryStructureKey,
  getTopVisibleRenderableEntryId,
  getStickyRenderableUserMessageId,
  getStickyPrompt,
  getToolGroupKey,
  selectDockedAgentStatus,
  selectDockedTodo,
  type RenderableMessage,
} from './chat-card-parsing'
import { createScrollDriftWatcher, type ScrollDriftWatcher } from './chat-scroll-drift-watcher'
import {
  getCompactMessageWindow,
  getPendingCompactBoundaryMessage,
  isCompactBoundaryMessage,
  mergeCompactedHistoryForDisplay,
  type CompactMessageWindow,
} from './chat-card-compaction'
import {
  getAutoScrollStateAfterCardUpdate,
  getAutoScrollStateAfterObservedScroll,
  compactHistoryAutoRevealTopThresholdPx,
  getCompactedHistoryAutoRevealMode,
  getDistanceToBottom,
  getAutoScrollStateDuringProgrammaticScroll,
  getRestoredMessageListScrollPlan,
  getScrollTopToRevealChild,
  getScrollTopToRevealChildWithTopClearance,
  getScrollTopAfterCompactedHistoryReveal,
  getProgrammaticBottomScrollTarget,
  programmaticScrollInterruptTolerancePx,
  shouldAutoRevealCompactedHistoryImmediately,
  shouldPinToBottomAfterContentGrowth,
  type ProgrammaticScrollIntent,
} from './chat-scroll'
import { syncComposerLayout } from './chat-composer-textarea'
import { canConsumeVerticalWheel } from '../board-wheel'
import { ManualReflectionContext } from './manual-reflection-context'
import { PiSetupContext } from './pi-setup-context'
import { ComposerSettingsRow } from './ComposerSettingsRow'
import { WakeTimerSettingsPanel } from './WakeTimerSettingsPanel'
import { WakeTimerStatus } from './WakeTimerStatus'
import { hasWakeTimerTargetList, summarizeWakeTimerBatch } from './wake-timer'
import {
  collectPastedFilePaths,
  partitionDroppedFiles,
  formatPastedFilePathInsertion,
  getPastedClipboardText,
  insertTextAtSelection,
} from './composer-paste'
import {
  collectPersistedDraftAttachments,
  hydrateDraftAttachments,
  mergeUploadedDraftAttachments,
  promoteDraftAttachment,
  resolveComposerAfterSubmit,
  sameImageAttachmentLists,
  type PendingComposerAttachment,
} from './composer-draft-attachments'
import {
  collectPastedImageSources,
  fetchPastedImageFiles,
  supportedImageMimeTypes,
  uploadPendingImage,
} from './composer-image-paste'
import {
  composerBlurOutsidePressWindowMs,
  composerBlurFollowUpDelayMs,
  composerFocusGuardDelaysMs,
  decideHitTestRepairScope,
  decideTextareaPressFocusVerification,
  hitTestRepairEscalationWindowMs,
  isComposerFocusEffectivelyVacant,
  isReclaimableOwnPaneChrome,
  shouldPreserveComposerFocusAfterVacantFocusOut,
  shouldRefocusAfterComposerBlur,
  shouldRescueComposerFocusOnClick,
  shouldSkipComposerRescueForIgnoredSurface,
  startComposerFocusAttempt,
  type ComposerFocusAttemptDeps,
} from './composer-focus'
import { openSessionSettingEvent, type SessionSettingRequest, type SessionSetting } from './settings/control-search'
import { createWindowHitTestRebuildTracker } from './window-hit-test-rebuild'
import {
  notifyForensicsRescueEvent,
  recordAppliedActionsForForensics,
  recordMissingComposerForForensics,
} from '../diagnostics/stuck-pane-forensics'
import { RepeatLoopStatus } from './RepeatLoopStatus'
import { createDraftEchoTracker, createDraftSyncScheduler, draftSyncIdleMs } from './chat-draft-sync'
import { collectCardDraftEvent, collectPendingStateEvent } from '../hooks/persistence-queue'
import { useComposerIme } from './useComposerIme'
import {
  evaluateAutoUrge,
  planReflection,
  getLatestAssistantTurnText,
  getNextAutoUrgeToggleState,
  resolveEffectiveAutoUrge,
} from './chat-auto-urge'
import {
  fetchSlashCommands,
  judgeUrgeWithOllama,
  loadCompactedCardHistory,
} from '../api'
import { canSendEmptyContinuation } from '../app-helpers'
import { GitToolCard, type GitInfoSummary } from './GitToolCard'
import type { GitAgentSessionHandle, GitAgentSessionRequest } from './git-operation-hub'
import { MusicCard } from './MusicCard'
import { WhiteNoiseCard } from './WhiteNoiseCard'
import { WeatherCard } from './WeatherCard'
import { StickyNoteCard } from './StickyNoteCard'
import { FileTreeCard } from './FileTreeCard'
import { useFilePathContextMenu } from './use-file-path-context-menu'
import { TextEditorCard } from './TextEditorCard'
import { ImageEditorCard } from './ImageEditorCard'
import { ImageLightbox, type LightboxImage } from './ImageLightbox'
import {
  AutomationBoardCard,
  type AutomationBoardCardProps,
} from './AutomationBoardCard'
import { StatsCard } from './StatsCard'
import { BrainstormCard } from './BrainstormCard'
import { resolveBrainstormRequestTarget } from './brainstorm-card-utils'
import { getLatestUserAnswerAfterAskUserMessage, hasPendingAskUserMessage } from './ask-user-answer-state'
import { formatAskUserFollowUpPrompt } from './ask-user-follow-up'
import { ContextUsageIndicator } from './ContextUsageIndicator'
import { HoverTooltip } from './HoverTooltip'
import { MessageFileOpenContext } from './message-file-open-context'
import type { MessageFileOpenContextValue } from './message-file-open-context'
import {
  areSlashCommandListsEqual,
  getSlashCommandsLoadKey,
  resolveSlashMenuDismissedAfterQueryChange,
  resolveSlashCommandsStatusAfterLoadStart,
  resolveSlashCommandsLoadKeyAfterCancel,
  resolveRemoteSlashCommands,
  shouldLoadRemoteSlashCommands,
  shouldStartSlashCommandsLoad,
} from './chat-card-slash-commands'
import {
  shouldShowManualStreamRecoveryControl,
  type CardRecoveryStatus,
} from '../stream-recovery-feedback'
import type { QueuedSendHandler, QueuedSendSummary, SendMessageOptions } from './deferred-send-queue'
import { QueuedSendNotice } from './QueuedSendNotice'
import { MessageBubble, StreamingIndicator } from './MessageBubble'
import { quickMessageName, reflectionNotice } from '../../shared/reflection'
import { getStructuredLabels } from './chat-card-rendering'
import { useDialogFocus } from './dialog-focus'
import {
  StructuredAgentsCard,
  StructuredTodoDock,
  StructuredToolGroupCard,
} from './StructuredBlocks'
import type { SkillFilePathLookup } from './structured-tool-details'
import {
  ChartIcon,
  ClaudeIcon,
  CloudIcon,
  CloseIcon,
  FileTextIcon,
  FolderIcon,
  GitBranchIcon,
  GeminiIcon,
  GptIcon,
  HeadphonesIcon,
  IconButton,
  KanbanIcon,
  MusicIcon,
  NeteaseCloudMusicIcon,
  RefreshIcon,
  SendIcon,
  ShieldIcon,
  ReasoningKnobIcon,
  SlidersIcon,
  SparklesIcon,
  StickyNoteIcon,
  StopIcon,
} from './Icons'
import { createWheelStepAccumulator, pickWheelPreviewToCommit } from './wheel-step'


// 曾经手抄一份，漏了自动化看板，于是看板卡被自动鞭策当成普通聊天卡。
// 名单只在 shared/models.ts 维护一份。
const urgeExcludedToolModels = TOOL_CARD_MODELS

type ReadingAnchor = {
  cardId: string
  startId?: string
  tools?: { key: string; count: number }
}

const emptyCompactMessageWindow: CompactMessageWindow = {
  hiddenMessageCount: 0,
  compactMessageId: null,
  hiddenReason: null,
  compactTrigger: null,
  visibleMessages: [],
}
const compactHistoryRevealBatchSize = 32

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

type PendingAttachment = PendingComposerAttachment

const isPendingWav = (entry: PendingAttachment) =>
  (entry.kind === 'local' ? entry.file.type : entry.attachment.mimeType) === 'audio/wav'

type ComposerAttachmentPreview = {
  attachment: PendingAttachment
  altText: string
}

const getPendingAttachmentFileName = (attachment: PendingAttachment) =>
  attachment.kind === 'local' ? attachment.file.name : attachment.attachment.fileName

const ComposerAttachmentPreviewDialog = ({
  language,
  preview,
  onClose,
}: {
  language: AppLanguage
  preview: ComposerAttachmentPreview
  onClose: () => void
}) => {
  const labels = getStructuredLabels(language)
  const titleId = useId()
  const dialogRef = useDialogFocus<HTMLElement>({ isOpen: true, onClose })
  const title = getPendingAttachmentFileName(preview.attachment) || preview.altText

  const dialogLayer = (
    <div className="structured-preview-layer">
      <div
        className="structured-preview-backdrop"
        onClick={onClose}
      />
      <section
        ref={dialogRef}
        className="structured-preview-dialog composer-attachment-preview-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
      >
        <div className="structured-preview-card composer-attachment-preview-card">
          <div className="structured-preview-header">
            <div className="structured-preview-copy">
              <h3 id={titleId}>{title}</h3>
            </div>

            <button
              type="button"
              className="btn btn-ghost structured-preview-close composer-attachment-preview-close"
              onClick={onClose}
              aria-label={labels.closeDetails}
            >
              <CloseIcon />
            </button>
          </div>

          <div className="structured-preview-body composer-attachment-preview-body">
            <img
              className="composer-attachment-preview-image"
              src={preview.attachment.previewUrl}
              alt={preview.altText}
            />
          </div>
        </div>
      </section>
    </div>
  )

  return typeof document !== 'undefined'
    ? createPortal(dialogLayer, document.body)
    : dialogLayer
}

type EmptyStateToolEntry = {
  model: string
  title: string
  description: string
  icon: ReactNode
}

const getCompactionBannerCopy = (
  language: AppLanguage,
  hiddenMessageCount: number,
  hiddenReason: CompactMessageWindow['hiddenReason'],
  compactTrigger: CompactMessageWindow['compactTrigger'],
) => {
  const isPerformanceWindow = hiddenReason === 'performance'
  const isAutoCompact = hiddenReason === 'compact' && compactTrigger === 'auto'

  if (language === 'en') {
    return {
      message: `${hiddenMessageCount} earlier ${
        hiddenMessageCount === 1 ? 'message is' : 'messages are'
      } ${
        isPerformanceWindow
          ? 'temporarily hidden to keep long chats responsive.'
          : isAutoCompact
            ? 'hidden after automatic context compaction. You are viewing the compacted segment now.'
            : 'hidden after /compact to keep the active chat lighter.'
      } Use the button below to show earlier history.`,
      action: 'Show all earlier messages',
    }
  }

  if (isAutoCompact) {
    return {
      message: `\u5df2\u5728\u81ea\u52a8\u4e0a\u4e0b\u6587\u538b\u7f29\u540e\u6298\u53e0\u66f4\u65e9\u7684 ${hiddenMessageCount} \u6761\u6d88\u606f\u3002\u4f60\u5f53\u524d\u770b\u5230\u7684\u662f\u538b\u7f29\u540e\u7684\u7247\u6bb5\uff0c\u5982\u9700\u67e5\u770b\u66f4\u65e9\u5386\u53f2\uff0c\u8bf7\u70b9\u51fb\u4e0b\u65b9\u6309\u94ae\u3002`,
      action: '\u663e\u793a\u5168\u90e8\u66f4\u65e9\u6d88\u606f',
    }
  }

  return {
    message: isPerformanceWindow
      ? `\u5df2\u4e34\u65f6\u6298\u53e0\u66f4\u65e9\u7684 ${hiddenMessageCount} \u6761\u6d88\u606f\uff0c\u51cf\u5c11\u8d85\u957f\u4f1a\u8bdd\u7684\u6e32\u67d3\u8d1f\u62c5\u3002\u5982\u9700\u67e5\u770b\u66f4\u65e9\u5386\u53f2\uff0c\u8bf7\u70b9\u51fb\u4e0b\u65b9\u6309\u94ae\u3002`
      : `\u5df2\u5728 /compact \u540e\u6298\u53e0\u66f4\u65e9\u7684 ${hiddenMessageCount} \u6761\u6d88\u606f\uff0c\u51cf\u5c11\u5f53\u524d\u804a\u5929\u5361\u7247\u7684\u6e32\u67d3\u8d1f\u62c5\u3002\u5982\u9700\u67e5\u770b\u66f4\u65e9\u5386\u53f2\uff0c\u8bf7\u70b9\u51fb\u4e0b\u65b9\u6309\u94ae\u3002`,
    action: '\u663e\u793a\u5168\u90e8\u66f4\u65e9\u6d88\u606f',
  }

}
type ChatCardProps = {
  card: ChatCardModel
  providerReady: boolean
  workspacePath: string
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
  leftWakeTimerTarget?: { id: string; title: string } | null
  workspaceWakeTimerAgentCount?: number
  /** 同列里可点名等待的会话（不含自己和工具卡），「指定会话」条件用。 */
  wakeTimerTargetOptions?: readonly { id: string; title: string }[]
  // Fully bound by PaneView (it owns the column and the App callbacks) so this
  // component stays a pure pass-through for the board — no board logic here.
  automationBoardProps?: AutomationBoardCardProps
  queuedSendSummary?: QueuedSendSummary
  onSetAutoUrgeEnabled: (enabled: boolean) => void
  onRemove: () => void
  onSend: (
    prompt: string,
    attachments: ImageAttachment[],
    options?: SendMessageOptions,
  ) => Promise<void>
  onStop: () => Promise<void>
  onCancelQueuedSends?: () => void
  onChangeQueuedSend?: QueuedSendHandler
  onSendNextQueuedNow?: () => void
  onCancelWakeTimerBatch?: () => void
  onWakeTimerBatchNow?: () => void
  onManualRecoverStream?: () => void
  onDraftChange: (draft: string) => void
  onChangeModel: (provider: Provider, model: string) => void
  onChangeReasoningEffort: (reasoningEffort: string) => void
  onTogglePlanMode: () => void
  onToggleThinking: () => void
  onToggleCollapsed: () => void
  onMarkRead: () => void
  onStickyNoteChange: (content: string) => void
  stickyNoteArchivedContent?: string
  stickyNoteArchivedViewState?: import('../../shared/schema').StickyNoteViewState
  onPatchCard: (
    patch: Partial<
      Pick<
        ChatCardModel,
        | 'status'
        | 'sessionId'
        | 'brainstorm'
        | 'replySuggestions'
        | 'autoUrgeActive'
        | 'autoUrgeProfileId'
        | 'repeatLoopActive'
        | 'repeatLoopRemaining'
        | 'draftAttachments'
        | 'wakeTimerActive'
        | 'wakeTimerAutoActivated'
        | 'wakeTimerMode'
        | 'wakeTimerDurationMinutes'
        | 'wakeTimerTargetCardIds'
        | 'stickyNote'
        | 'stickyNoteId'
        | 'stickyNoteViewState'
        | 'title'
        | 'adminAccess'
        | 'codexFastMode'
        | 'ultracode'
        | 'persistentMode'
        | 'reasoningEffort'
        | 'backgroundWorkPending'
        | 'profileId'
        | 'agentEngine'
      >
    >,
  ) => void
  onChangeTitle: (title: string) => void
  onForkConversation?: (messageId: string) => void
  onContinueLoopRun?: ContinueLoopRun
  onOpenFile?: (relativePath: string, options?: { line?: number }) => void
  onOpenAgentSession?: (request: GitAgentSessionRequest) => boolean | GitAgentSessionHandle
  isRestored: boolean
  chromeMode?: 'card' | 'pane'
  isActive?: boolean
  composerFocusRequest?: number
  recoveryStatus?: CardRecoveryStatus
  childTabs?: Array<{ id: string; title: string }>
  onOpenChildTab?: (cardId: string) => void
  onReturnToParent?: () => void
}

const getSelectValue = (provider: Provider, model: string) =>
  `${provider}:${normalizeStoredModel(provider, model)}`

const getModelOptionIcon = (option: ModelOption): ReactNode => {
  if (option.model === GIT_TOOL_MODEL) {
    return <GitBranchIcon className="model-option-icon" aria-hidden="true" />
  }
  if (option.model === MUSIC_TOOL_MODEL) {
    return <MusicIcon className="model-option-icon" aria-hidden="true" />
  }
  if (option.model === WHITENOISE_TOOL_MODEL) {
    return <HeadphonesIcon className="model-option-icon" aria-hidden="true" />
  }
  if (option.model === WEATHER_TOOL_MODEL) {
    return <CloudIcon className="model-option-icon" aria-hidden="true" />
  }
  if (option.model === STICKYNOTE_TOOL_MODEL) {
    return <StickyNoteIcon className="model-option-icon" aria-hidden="true" />
  }
  if (option.model === FILETREE_TOOL_MODEL) {
    return <FolderIcon className="model-option-icon" aria-hidden="true" />
  }
  if (option.model === BRAINSTORM_TOOL_MODEL) {
    return <SparklesIcon className="model-option-icon" aria-hidden="true" />
  }
  if (option.model === TEXTEDITOR_TOOL_MODEL) {
    return <FileTextIcon className="model-option-icon" aria-hidden="true" />
  }
  if (option.model === STATS_TOOL_MODEL) {
    return <ChartIcon className="model-option-icon" aria-hidden="true" />
  }
  if (option.provider === 'claude') {
    return <ClaudeIcon className="model-option-icon" aria-hidden="true" />
  }
  if (option.provider === 'gemini') {
    return <GeminiIcon className="model-option-icon" aria-hidden="true" />
  }
  return <GptIcon className="model-option-icon" aria-hidden="true" />
}

const SessionToggle = ({ label, hint, className, text, value, globalValue, project, onChange }: {
  label: string
  hint: string
  className: string
  text: ReturnType<typeof getLocaleText>
  value: boolean | undefined
  project?: boolean
  globalValue: boolean
  onChange: (next: boolean | undefined) => void
}) => (
  <ComposerSettingsRow label={label} hint={hint}>
    <select
      className={`reasoning-select ${className}`}
      aria-label={label}
      value={String(value ?? 'global')}
      onChange={event => {
        const selected = event.target.value
        onChange(selected === 'global' ? undefined : selected === 'true')
      }}
    >
      <option value="global">{project ? text.sessionFollowProject(globalValue) : text.sessionFastGlobal(globalValue)}</option>
      <option value="true">{text.sessionFastOn}</option>
      <option value="false">{text.sessionFastOff}</option>
    </select>
  </ComposerSettingsRow>
)

const getEmptyStateToolEntry = (
  model: string,
  text: ReturnType<typeof getLocaleText>,
): EmptyStateToolEntry | null => {
  if (model === GIT_TOOL_MODEL) {
    return {
      model,
      title: 'Git',
      description: text.emptyStateGitDescription,
      icon: <GitBranchIcon aria-hidden="true" />,
    }
  }

  if (model === STICKYNOTE_TOOL_MODEL) {
    return {
      model,
      title: text.stickyNoteTitle,
      description: text.emptyStateStickyDescription,
      icon: <StickyNoteIcon aria-hidden="true" />,
    }
  }

  if (model === FILETREE_TOOL_MODEL) {
    return {
      model,
      title: text.emptyStateFilesTitle,
      description: text.emptyStateFilesDescription,
      icon: <FolderIcon aria-hidden="true" />,
    }
  }


  if (model === AUTOMATIONBOARD_TOOL_MODEL) {
    return {
      model,
      title: text.emptyStateAutomationBoardTitle,
      description: text.emptyStateAutomationBoardDescription,
      icon: <KanbanIcon aria-hidden="true" />,
    }
  }

  if (model === BRAINSTORM_TOOL_MODEL) {
    return {
      model,
      title: text.brainstormTitle,
      description: text.emptyStateBrainstormDescription,
      icon: <SparklesIcon aria-hidden="true" />,
    }
  }

  if (model === WEATHER_TOOL_MODEL) {
    return {
      model,
      title: text.weatherCardLabel,
      description: text.emptyStateWeatherDescription,
      icon: <CloudIcon aria-hidden="true" />,
    }
  }

  if (model === MUSIC_TOOL_MODEL) {
    return {
      model,
      title: text.experimentalMusicLabel,
      description: text.emptyStateMusicDescription,
      icon: <NeteaseCloudMusicIcon aria-hidden="true" />,
    }
  }

  if (model === WHITENOISE_TOOL_MODEL) {
    return {
      model,
      title: text.experimentalWhiteNoiseLabel,
      description: text.emptyStateWhiteNoiseDescription,
      icon: <HeadphonesIcon aria-hidden="true" />,
    }
  }

  if (model === STATS_TOOL_MODEL) {
    return {
      model,
      title: text.emptyStateStatsTitle,
      description: text.emptyStateStatsDescription,
      icon: <ChartIcon aria-hidden="true" />,
    }
  }

  return null
}


const cardHeaderControlSelector =
  'button, label, select, input, textarea, a, [role="button"], [role="link"], [contenteditable="true"], [data-card-header-control="true"]'

const isCardHeaderControlTarget = (target: EventTarget | null) =>
  target instanceof Element && target.closest(cardHeaderControlSelector) !== null

const composerFocusRescueIgnoredSelector = [
  // 2027-01-02 取证：原生弹窗的背景点击也命中 dialog。漏掉它会误触发整窗还原再最大化。
  'dialog:modal',
  '[aria-modal="true"]',
  '[role="dialog"]',
  '.structured-preview-layer',
  '.onboarding-shell',
  '.model-dropdown-menu',
  '.composer-settings-menu',
  '.slash-command-menu',
  '.pane-tab-context-menu',
  '.session-history-menu',
  '.recent-workspace-menu',
  '.weather-city-suggestions',
  '.file-tree-name-dialog-layer',
  '.git-agent-panel-shell',
].join(', ')

const shouldIgnoreComposerFocusRescueTarget = (target: EventTarget | null) =>
  target instanceof Element && target.closest(composerFocusRescueIgnoredSelector) !== null

type SlashMenuStyle = {
  top: number
  left: number
  width: number
  maxHeight: number
}

const clampNumber = (value: number, min: number, max: number) =>
  Math.min(Math.max(value, min), Math.max(min, max))

const isTransparentComposerFocusBlocker = (target: EventTarget | null) => {
  if (!(target instanceof Element)) {
    return false
  }

  const style = window.getComputedStyle(target)
  if (
    style.pointerEvents === 'none' ||
    style.visibility === 'hidden' ||
    style.display === 'none'
  ) {
    return false
  }

  const opacity = Number(style.opacity || '1')
  const visibleControl = target.closest(cardHeaderControlSelector)
  if (visibleControl && opacity > 0.02) {
    return false
  }

  const backgroundColor = style.backgroundColor
  const transparentBackground =
    backgroundColor === 'transparent' ||
    backgroundColor === 'rgba(0, 0, 0, 0)' ||
    backgroundColor.endsWith(', 0)')

  return opacity <= 0.02 || (!visibleControl && transparentBackground)
}

const canRetireTransparentComposerHoverBlocker = (
  target: EventTarget | null,
  textarea: HTMLTextAreaElement,
): target is HTMLElement =>
  target instanceof HTMLElement &&
  target !== document.body &&
  target !== document.documentElement &&
  !target.contains(textarea) &&
  isTransparentComposerFocusBlocker(target)

const hitTestRepairThrottleMs = 1500
const retiredHoverBlockerRestoreMs = 2500

const retiredHoverBlockerTimers = new Map<HTMLElement, number>()

// Retiring a transparent hover blocker must be temporary: if a stale-routed
// event ever names a real app surface as the blocker, a permanent inline
// pointer-events: none would silently kill that surface's interaction until
// remount. Real stale overlays simply get re-retired after the restore window.
const retireTransparentHoverBlockerTemporarily = (blocker: HTMLElement) => {
  const existingTimer = retiredHoverBlockerTimers.get(blocker)
  if (existingTimer !== undefined) {
    window.clearTimeout(existingTimer)
  }
  blocker.style.pointerEvents = 'none'
  const timer = window.setTimeout(() => {
    retiredHoverBlockerTimers.delete(blocker)
    blocker.style.pointerEvents = ''
  }, retiredHoverBlockerRestoreMs)
  retiredHoverBlockerTimers.set(blocker, timer)
}

// Clears stray inline pointer-events: none from the textarea's ancestor chain.
// Only inline styles are touched — that is the only damage the hover retire
// path can leave behind; stylesheet-driven pointer-events stay untouched.
const healDisabledComposerAncestors = (textarea: HTMLTextAreaElement) => {
  let healed = false
  let node: HTMLElement | null = textarea.parentElement
  while (node && node !== document.body) {
    if (node.style.pointerEvents === 'none') {
      node.style.pointerEvents = ''
      retiredHoverBlockerTimers.delete(node)
      healed = true
    }
    node = node.parentElement
  }
  return healed
}

type ComposerPointerRouting =
  | 'expected'
  | 'misrouted-to-textarea'
  | 'misrouted-to-composer'
  | 'unrelated'

const classifyComposerPointerRouting = (
  textarea: HTMLTextAreaElement,
  event: globalThis.PointerEvent,
): ComposerPointerRouting => {
  const scope = textarea.closest('.composer') ?? textarea
  if (event.target instanceof Node && scope.contains(event.target)) {
    return 'expected'
  }

  // Layout truth for this point: any genuinely visible overlay (menu, dialog,
  // covering control) wins elementFromPoint, so a composer hit here proves the
  // event was routed through a stale Chromium compositor hit-test surface —
  // the long-lived-pane bug where the composer stops responding to hover.
  const hit = document.elementFromPoint(event.clientX, event.clientY)
  if (!hit || !scope.contains(hit)) {
    return 'unrelated'
  }
  return hit === textarea ? 'misrouted-to-textarea' : 'misrouted-to-composer'
}

// Toggling a transient transform rebuilds the subtree's compositor layers and
// hit-test data — the lightweight equivalent of the pane/tab switch that
// historically cleared the stale surface. The data attribute is an
// observability hook for tests and triage.
const applyTransientHitTestRepair = (element: HTMLElement) => {
  element.dataset.hitTestRepairCount = String(
    Number(element.dataset.hitTestRepairCount ?? '0') + 1,
  )
  element.classList.add('is-hit-test-repair')
  window.requestAnimationFrame(() => {
    window.requestAnimationFrame(() => {
      element.classList.remove('is-hit-test-repair')
    })
  })
}

// 症状：所有输入框无法悬停聚焦、缩小窗口后自愈（2026-09-08，pitfall #129C）。
// 根因：卡级/面板级 transform 重建只重建自己子树的合成层，对窗口级陈旧
// hit-test 无效，唯一已知有效手势是改窗口几何；而 hover 路径的修复此前只加
// dataset 计数，自动 dump 永远不触发，纯悬停失效零痕迹。
// 被否决的替代：每次误路由都抖窗口——菜单收起瞬间的单次误路由也会触发。
// 这里每次真正应用的修复都记入取证，由 tracker 判定"子树重建已证明无效"
// （多卡同窗口内都误路由 / 面板重建后仍误路由）后才请主进程抖动窗口边界。
// 卡的 key 必须是 card.id，不能是 .card-shell 元素：tab 切走再切回会卸载重挂
// ChatCard，同一张卡换了 shell 就被算成"两张卡都误路由"，一次 tab 往返就把
// 门槛降到两次孤立误路由（回归钉在 card-title-editing.spec 的 remount 用例）。
const windowHitTestRebuildTracker = createWindowHitTestRebuildTracker()

const noteHitTestRepairForWindowRebuild = (
  cardKey: string,
  scope: 'card' | 'card-and-panel',
  nowMs: number,
) => {
  notifyForensicsRescueEvent(`hit-test-repair:${scope}`)
  const decision = windowHitTestRebuildTracker.note({ atMs: nowMs, cardKey, scope })
  if (decision !== 'request') {
    return
  }
  recordAppliedActionsForForensics(['window-hit-test-rebuild'])
  notifyForensicsRescueEvent('window-hit-test-rebuild')
  void window.electronAPI?.requestWindowHitTestRebuild?.(`stale-hit-test:${scope}`)?.catch(() => {
    // The main process logs its own outcome; a rejected bridge call carries
    // nothing the renderer could act on.
  })
}

const repairStaleCardHitTest = (
  textarea: HTMLTextAreaElement,
  lastRepairAtRef: RefObject<number>,
  cardId: string,
  options?: { escalateToPanel?: boolean },
) => {
  const shell = textarea.closest('.card-shell')
  if (!(shell instanceof HTMLElement)) {
    return
  }

  const now = Date.now()
  const decidedScope = decideHitTestRepairScope(
    now,
    lastRepairAtRef.current,
    hitTestRepairThrottleMs,
    hitTestRepairEscalationWindowMs,
  )
  // Caller-forced escalations (rescue dead end, focus-ladder exhaustion) are
  // click-driven and rare; the hover-frequency throttle must not swallow them
  // or the promised "dead end → immediate panel rebuild" degrades to "third
  // click, 1.5s later" under the frantic re-clicking a stuck pane provokes.
  if (decidedScope === 'skip' && !options?.escalateToPanel) {
    return
  }
  // A second repair inside the escalation window means the card-level rebuild
  // demonstrably did not clear the misrouting; a caller-forced escalation
  // carries the same meaning.
  const scope = options?.escalateToPanel ? 'card-and-panel' : decidedScope
  lastRepairAtRef.current = now

  applyTransientHitTestRepair(shell)
  // Only a panel that actually got rebuilt counts as "panel rebuild proved
  // ineffective" for the window-level escalation; a card outside pane chrome
  // has no panel to rebuild and stays a card-level repair.
  let panelRebuilt = false
  if (scope === 'card-and-panel') {
    const panel = shell.closest('.pane-tab-panel')
    if (panel instanceof HTMLElement) {
      applyTransientHitTestRepair(panel)
      panelRebuilt = true
    }
  }
  noteHitTestRepairForWindowRebuild(cardId, panelRebuilt ? 'card-and-panel' : 'card', now)
}

// Diagnostic trail for the one rescue path that ends with no action: target
// and layout agree on a non-composer element under the pointer and no inline
// pointer-events damage was found. Recurrences in the wild are only
// attributable if this dead end leaves a trace (investigation §3.8).
const markComposerRescueUnhandled = (
  textarea: HTMLTextAreaElement,
  event: globalThis.PointerEvent,
) => {
  const shell = textarea.closest('.card-shell')
  if (shell instanceof HTMLElement) {
    shell.dataset.composerRescueUnhandledCount = String(
      Number(shell.dataset.composerRescueUnhandledCount ?? '0') + 1,
    )
  }
  const target = event.target instanceof Element ? event.target : null
  const targetLabel = target
    ? `${target.tagName.toLowerCase()}${target.getAttribute('class') ? `.${target.getAttribute('class')}` : ''}`
    : String(event.target)
  console.debug(
    `[composer-rescue] unhandled pointerdown inside textarea rect at (${event.clientX}, ${event.clientY}); target=${targetLabel}`,
  )
  notifyForensicsRescueEvent('composer-rescue-unhandled')
}

const areChatCardPropsEqual = (previous: ChatCardProps, next: ChatCardProps) =>
  previous.card === next.card &&
  previous.providerReady === next.providerReady &&
  previous.workspacePath === next.workspacePath &&
  previous.language === next.language &&
  previous.systemPrompt === next.systemPrompt &&
  previous.modelPromptRules === next.modelPromptRules &&
  previous.codexChatSettings === next.codexChatSettings &&
  previous.crossProviderSkillReuseEnabled === next.crossProviderSkillReuseEnabled &&
  previous.musicAlbumCoverEnabled === next.musicAlbumCoverEnabled &&
  previous.weatherCity === next.weatherCity &&
  previous.gitAgentModel === next.gitAgentModel &&
  previous.brainstormRequestModel === next.brainstormRequestModel &&
  previous.availableQuickToolModels === next.availableQuickToolModels &&
  previous.localModelEntries === next.localModelEntries &&
  previous.modelPickerCustomization === next.modelPickerCustomization &&
  previous.autoUrgeEnabled === next.autoUrgeEnabled &&
  previous.autoUrgeProfiles === next.autoUrgeProfiles &&
  previous.autoUrgeMessage === next.autoUrgeMessage &&
  previous.autoUrgeSuccessKeyword === next.autoUrgeSuccessKeyword &&
  previous.autoCompactEnabled === next.autoCompactEnabled &&
  previous.autoCompactThresholdPercent === next.autoCompactThresholdPercent &&
  previous.globalUrgeActive === next.globalUrgeActive &&
  previous.globalUrgeProfileId === next.globalUrgeProfileId &&
  previous.repeatLoopEnabled === next.repeatLoopEnabled &&
  previous.wakeTimerEnabled === next.wakeTimerEnabled &&
  // 唤醒条件下方不再回显左邻标题（只保留"没有可等待的 Tab"警告），
  // 所以 title 变化对这张卡的渲染无影响，比较它只会让左邻改标题时白白重渲染整卡。
  previous.leftWakeTimerTarget?.id === next.leftWakeTimerTarget?.id &&
  previous.workspaceWakeTimerAgentCount === next.workspaceWakeTimerAgentCount &&
  wakeTimerTargetOptionsKey(previous.wakeTimerTargetOptions) ===
    wakeTimerTargetOptionsKey(next.wakeTimerTargetOptions) &&
  previous.automationBoardProps === next.automationBoardProps &&
  previous.queuedSendSummary === next.queuedSendSummary &&
  previous.isRestored === next.isRestored &&
  previous.chromeMode === next.chromeMode &&
  previous.isActive === next.isActive &&
  previous.composerFocusRequest === next.composerFocusRequest &&
  previous.recoveryStatus === next.recoveryStatus &&
  previous.onManualRecoverStream === next.onManualRecoverStream

const noQuickMessages: QuickMessage[] = []

type ChatTranscriptProps = {
  quickMessages: QuickMessage[]
  onReflect: (rule: QuickMessage) => void
  isActive: boolean
  language: AppLanguage
  workspacePath: string
  cardStatus: ChatCardModel['status']
  recoveryStatus?: CardRecoveryStatus
  onManualRecoverStream?: () => void
  messages: ChatCardModel['messages']
  messageListRef: RefObject<HTMLDivElement | null>
  renderableMessages: RenderableMessage[]
  earlierHistoryHit?: ChatMessage
  restoreBottomSpacerPx: number
  compactionBannerCopy: ReturnType<typeof getCompactionBannerCopy> | null
  collapsedGroups: Set<string>
  readingTools?: ReadingAnchor['tools']
  showsWakeTimerStatus: boolean
  wakeTimerQueueLength: number
  wakeTimerConditionText: string
  wakeTimerPendingStatusLabel: string
  wakeTimerQueuePreviewText: string
  wakeTimerMode: WakeTimerMode
  wakeTimerDurationMinutes: number
  wakeTimerNeighbourAvailable: boolean
  wakeTimerTargetOptions?: readonly { id: string; title: string }[]
  wakeTimerTargetCardIds: readonly string[]
  wakeTimerPendingTargetIds: readonly string[]
  wakeTimerExplicitTargets: boolean
  wakeTimerWakeNowLabel: string
  wakeTimerCancelLabel: string
  showsQuickToolGrid: boolean
  quickToolEntries: EmptyStateToolEntry[]
  emptyStateToolsLabel: string
  askUserAnswers: Record<string, string>
  onScroll: () => void
  onRevealAllCompactedHistory: () => void
  onRevealMoreCompactedHistory: () => void
  onWakeTimerBatchNow?: () => void
  onCancelWakeTimerBatch?: () => void
  onChangeWakeTimerMode?: (mode: WakeTimerMode) => void
  onChangeWakeTimerDurationMinutes?: (minutes: number) => void
  onChangeWakeTimerTargetCardIds?: (targetCardIds: string[]) => void
  onActivateQuickTool: (entry: EmptyStateToolEntry) => void
  onToggleToolGroup: (key: string) => void
  onSelectAskUserOption: (answerKey: string, label: string) => void
  onJumpToStickyMessageSource: (targetScrollTop: number) => void
  onOpenFile?: (relativePath: string, options?: { line?: number }) => void
  skillPaths?: SkillFilePathLookup
  onForkConversation?: (messageId: string) => void
  childTabs?: Array<{ id: string; title: string }>
  onOpenChildTab?: (cardId: string) => void
  onReturnToParent?: () => void
}

// 名单每次渲染都是新数组；按内容比，别让 PaneView 的一次重渲染把整张卡拖下水。
const wakeTimerTargetOptionsKey = (options?: readonly { id: string; title: string }[]) =>
  options ? options.map((option) => `${option.id}\u0000${option.title}`).join('\u0001') : ''

const ChatTranscript = memo(
  ({
    isActive,
    language,
    workspacePath,
    cardStatus,
    recoveryStatus,
    onManualRecoverStream,
    quickMessages,
    onReflect,
    messages,
    messageListRef,
    renderableMessages,
    earlierHistoryHit,
    restoreBottomSpacerPx,
    compactionBannerCopy,
    collapsedGroups,
    readingTools,
    showsWakeTimerStatus,
    wakeTimerQueueLength,
    wakeTimerConditionText,
    wakeTimerPendingStatusLabel,
    wakeTimerQueuePreviewText,
    wakeTimerMode,
    wakeTimerDurationMinutes,
    wakeTimerNeighbourAvailable,
    wakeTimerTargetOptions,
    wakeTimerTargetCardIds,
    wakeTimerPendingTargetIds,
    wakeTimerExplicitTargets,
    wakeTimerWakeNowLabel,
    wakeTimerCancelLabel,
    showsQuickToolGrid,
    quickToolEntries,
    emptyStateToolsLabel,
    askUserAnswers,
    onScroll,
    onRevealAllCompactedHistory,
    onRevealMoreCompactedHistory,
    onWakeTimerBatchNow,
    onCancelWakeTimerBatch,
    onChangeWakeTimerMode,
    onChangeWakeTimerDurationMinutes,
    onChangeWakeTimerTargetCardIds,
    onActivateQuickTool,
    onToggleToolGroup,
    onSelectAskUserOption,
    onJumpToStickyMessageSource,
    onOpenFile,
    skillPaths,
    onForkConversation,
    childTabs,
    onOpenChildTab,
    onReturnToParent,
  }: ChatTranscriptProps) => {
    // 右键任意可打开的文件行（改动汇总 / 编辑列表 / 工具详情 / 正文里的文件引用）都能
    // 直接跳到资源管理器。走 message-list 上的一次事件委托而不是给每个卡片单独接一份
    // 菜单状态：那些行早就统一打了 data-open-file-path，重复接线只会让每张气泡多背一份
    // portal 和监听器，在多路流式时白烧帧预算。
    const {
      handleContextMenu: handleFilePathContextMenu,
      handleClick: handleFilePathClick,
      menu: filePathContextMenu,
    } =
      useFilePathContextMenu({ language, workspacePath, onOpenFile })
    const renderableEntryRefs = useRef(new Map<string, HTMLElement>())
    const renderableMessagesRef = useRef(renderableMessages)
    const stickySyncFrameRef = useRef<number | null>(null)
    const stickyPreviewRef = useRef<HTMLDivElement | null>(null)
    const [stickyMessageId, setStickyMessageId] = useState<string | null>(null)
    // Perf guardrail (pitfall 214) — do NOT "simplify" this back to `renderableMessages`.
    // Symptom: under multi-pane streaming the ResizeObserver / sticky-layout scan /
    // scroll-watch rAF ladder below were torn down and rebuilt on every token, per visible
    // card, eating the renderer frame budget. Root cause: `buildRenderableMessages` returns
    // a fresh array on every content delta, so any effect that lists it re-runs even when
    // no DOM entry changed identity. This key is a stable entry ID/order signature, and the
    // latest content stays in `renderableMessagesRef`, so content-only deltas reuse the
    // existing observers. Guarded by tests/chat-card-parsing.test.ts.
    const renderableEntryStructureKey = getRenderableEntryStructureKey(renderableMessages)

    useLayoutEffect(() => {
      renderableMessagesRef.current = renderableMessages
    }, [renderableMessages])

    const registerRenderableEntry = useCallback((entryId: string, node: HTMLElement | null) => {
      if (node) {
        renderableEntryRefs.current.set(entryId, node)
        return
      }

      renderableEntryRefs.current.delete(entryId)
    }, [])

    const syncStickyMessageId = useCallback(() => {
      const messageList = messageListRef.current
      if (!messageList) {
        setStickyMessageId(null)
        return
      }

      const messageListTop = messageList.getBoundingClientRect().top + 1
      const activeContentEntryId = getTopVisibleRenderableEntryId(renderableMessagesRef.current, (entryId) => {
        const entryNode = renderableEntryRefs.current.get(entryId)
        if (!entryNode) {
          return false
        }

        return entryNode.getBoundingClientRect().bottom > messageListTop
      })

      const nextStickyMessageId = getStickyRenderableUserMessageId(
        renderableMessagesRef.current,
        activeContentEntryId,
      )
      setStickyMessageId((current) => (current === nextStickyMessageId ? current : nextStickyMessageId))
    }, [messageListRef])

    const scheduleStickyMessageIdSync = useCallback(() => {
      if (!isActive) {
        setStickyMessageId(null)
        return
      }

      if (typeof window === 'undefined') {
        syncStickyMessageId()
        return
      }

      if (stickySyncFrameRef.current !== null) {
        window.cancelAnimationFrame(stickySyncFrameRef.current)
      }

      stickySyncFrameRef.current = window.requestAnimationFrame(() => {
        stickySyncFrameRef.current = null
        syncStickyMessageId()
      })
    }, [isActive, syncStickyMessageId])

    const scheduleHistoryRevealRef = useRef<(() => void) | null>(null)
    const handleScroll = useCallback(() => {
      onScroll()
      scheduleHistoryRevealRef.current?.()
      scheduleStickyMessageIdSync()
    }, [onScroll, scheduleStickyMessageIdSync])

    useLayoutEffect(() => {
      // 窗口外的搜索命中固定在折叠区上方。自动展开会把下方新增的高度
      // 误算作命中上方的内容，导致跳走；此时仍可手动展开。
      if (!isActive || !compactionBannerCopy || earlierHistoryHit) {
        return
      }

      const messageList = messageListRef.current
      if (!messageList) {
        return
      }

      // 设置页下列表高度为 0。此时同步展开会反复进入 layout effect，
      // 50 多批就触发 React #185；可见时也要等父组件恢复滚动锚点后再测量。
      let frame: number | null = null
      let observer: ResizeObserver | undefined
      const schedule = () => {
        if (frame !== null) return
        frame = window.requestAnimationFrame(() => {
          frame = null
          if (messageList.clientHeight <= 0 && typeof ResizeObserver !== 'undefined') {
            if (!observer) {
              observer = new ResizeObserver(schedule)
              observer.observe(messageList)
            }
            return
          }
          observer?.disconnect()
          observer = undefined
          const mode = getCompactedHistoryAutoRevealMode(messageList, compactHistoryAutoRevealTopThresholdPx)
          if (shouldAutoRevealCompactedHistoryImmediately(mode)) {
            onRevealMoreCompactedHistory()
          }
        })
      }
      scheduleHistoryRevealRef.current = schedule
      schedule()
      return () => {
        scheduleHistoryRevealRef.current = null
        if (frame !== null) window.cancelAnimationFrame(frame)
        observer?.disconnect()
      }
    }, [compactionBannerCopy, earlierHistoryHit, isActive, messageListRef, onRevealMoreCompactedHistory])

    useLayoutEffect(() => {
      if (!isActive) {
        return
      }

      if (stickySyncFrameRef.current !== null) {
        window.cancelAnimationFrame(stickySyncFrameRef.current)
      }

      // PaneView restores scrollTop after the child layout effects. Its scroll
      // notification must run at layout priority: React onScroll and rAF both
      // exposed a bare reply for one frame on tab activation (2026-12-30).
      const list = messageListRef.current
      const syncRestoredPin = (event: Event) => {
        if (!event.isTrusted) syncStickyMessageId()
      }
      list?.addEventListener('scroll', syncRestoredPin)
      stickySyncFrameRef.current = window.requestAnimationFrame(() => {
        stickySyncFrameRef.current = null
        syncStickyMessageId()
      })

      return () => {
        list?.removeEventListener('scroll', syncRestoredPin)
        if (stickySyncFrameRef.current !== null) {
          window.cancelAnimationFrame(stickySyncFrameRef.current)
          stickySyncFrameRef.current = null
        }
      }
    }, [isActive, messageListRef, syncStickyMessageId])

    // 只在这里持有 watcher，读 scrollTop 的节奏由它决定 —— 见
    // chat-scroll-drift-watcher.ts 顶部那段：每帧读会在流式下变成每帧强制重排。
    const handleScrollRef = useRef(handleScroll)
    useLayoutEffect(() => {
      handleScrollRef.current = handleScroll
    }, [handleScroll])

    const scrollDriftWatcherRef = useRef<ScrollDriftWatcher | null>(null)
    // 惰性创建放在这个 callback 里而不是渲染体里：直接在渲染期调
    // createScrollDriftWatcher 会把 messageListRef 交给一个渲染期执行的函数，
    // react-hooks/refs 会红（ref 在渲染期可能被读）。只有 effect 会调它，
    // 而 effect 跑在提交之后，那时读 ref 是合法的。
    const ensureScrollDriftWatcher = useCallback(() => {
      if (scrollDriftWatcherRef.current === null) {
        scrollDriftWatcherRef.current = createScrollDriftWatcher({
          readScrollTop: () => messageListRef.current?.scrollTop ?? null,
          onDrift: () => {
            handleScrollRef.current()
          },
          requestFrame: (callback) => window.requestAnimationFrame(callback),
          cancelFrame: (handle) => {
            window.cancelAnimationFrame(handle)
          },
        })
      }

      return scrollDriftWatcherRef.current
    }, [messageListRef])

    useLayoutEffect(() => {
      const watcher = ensureScrollDriftWatcher()

      if (!isActive || typeof window === 'undefined') {
        watcher.cancel()
        return
      }

      const node = messageListRef.current
      if (!node) {
        return
      }

      // 基线只在切到这张卡时读一次。结构变化走下面的 extend，不重读 —— 重读一次
      // 就是一次强制重排，而流式下结构变化比帧还密，重读会把省下的开销又赔回去。
      watcher.start(node.scrollTop)

      return () => {
        watcher.cancel()
      }
    }, [ensureScrollDriftWatcher, isActive, messageListRef])

    useLayoutEffect(() => {
      if (!isActive) {
        return
      }

      // 结构变了，把观察窗口续上；循环已经在跑就不动它。基线交给 onDrift 自然推进，
      // 这比原来"每次结构变化都把基线拉到当前位置"更敏感，不会漏掉累积漂移。
      scrollDriftWatcherRef.current?.extend()
    }, [isActive, renderableEntryStructureKey])

    useEffect(() => {
      if (!isActive) {
        return
      }

      if (typeof ResizeObserver === 'undefined') {
        return
      }

      const resizeObserver = new ResizeObserver(() => {
        scheduleStickyMessageIdSync()
      })

      const messageListNode = messageListRef.current
      if (messageListNode) {
        resizeObserver.observe(messageListNode)
      }

      for (const node of renderableEntryRefs.current.values()) {
        resizeObserver.observe(node)
      }

      return () => {
        resizeObserver.disconnect()
      }
    }, [isActive, messageListRef, renderableEntryStructureKey, scheduleStickyMessageIdSync])

    const stickyPrompt = useMemo(
      () => isActive && stickyMessageId ? getStickyPrompt(renderableMessages, stickyMessageId) : null,
      [isActive, renderableMessages, stickyMessageId],
    )
    const stickyMessage = stickyPrompt?.message

    const stickyJumpLabel =
      language === 'en' ? 'Jump to the original prompt position' : '\u8df3\u5230\u539f\u6d88\u606f\u4f4d\u7f6e'

    const handleJumpToStickyMessage = useCallback(() => {
      if (!stickyMessageId) {
        return
      }

      const messageList = messageListRef.current
      const stickySourceEntry = renderableEntryRefs.current.get(stickyMessageId)
      if (!messageList || !stickySourceEntry) {
        return
      }

      const messageListRect = messageList.getBoundingClientRect()
      const stickySourceRect = stickySourceEntry.getBoundingClientRect()
      const stickyPreviewHeight = stickyPreviewRef.current?.offsetHeight ?? 0
      const nextScrollTop = getScrollTopToRevealChildWithTopClearance(
        {
          scrollTop: messageList.scrollTop,
          clientHeight: messageList.clientHeight,
        },
        {
          offsetTop: stickySourceRect.top - messageListRect.top + messageList.scrollTop,
          offsetHeight: stickySourceRect.height,
        },
        stickyPreviewHeight + 12,
      )

      onJumpToStickyMessageSource(nextScrollTop)
    }, [messageListRef, onJumpToStickyMessageSource, stickyMessageId])

    const handleStickyPreviewKeyDown = useCallback((event: KeyboardEvent<HTMLDivElement>) => {
      if (event.key !== 'Enter' && event.key !== ' ') {
        return
      }

      event.preventDefault()
      handleJumpToStickyMessage()
    }, [handleJumpToStickyMessage])
    const revealAllCompactedHistoryPressHandlers = usePrimaryMouseDownActivation<HTMLButtonElement>(
      onRevealAllCompactedHistory,
    )
    // 运行状态与本轮跨类型派发回执共用一个沉底面板。
    // 数据来自转录里最新一张 status 快照（docs/specs/claude-subagent-progress Slice 3）。
    const dockedAgentStatus = useMemo(
      () => selectDockedAgentStatus(messages, { includeSettled: (childTabs?.length ?? 0) > 0, showDelegationReceipt: true }),
      [childTabs, messages],
    )
    // 任务清单同样沉底：取最新一张快照，未完成就一直显示（2026-11-30，见 selectDockedTodo）。
    const dockedTodo = useMemo(() => selectDockedTodo(messages), [messages])

    return (
      <>
        <div className="message-transcript-shell">
          {isActive && stickyMessage ? (
            <div className="message-sticky-overlay">
              <div
                ref={stickyPreviewRef}
                className="message-sticky-jump-target"
                role="button"
                tabIndex={0}
                aria-label={stickyJumpLabel}
                title={stickyJumpLabel}
                onClick={handleJumpToStickyMessage}
                onKeyDown={handleStickyPreviewKeyDown}
              >
                <div aria-hidden="true">
                  <MessageBubble
                    language={language}
                    message={stickyMessage}
                    workspacePath={workspacePath}
                    answeredOption={askUserAnswers[getAskUserAnswerKey(stickyMessage)] ?? null}
                    onSelectAskUserOption={onSelectAskUserOption}
                    isStickyToTop
                  />
                </div>
              </div>
              {stickyPrompt?.reflectionId && (
                <div className="message-reflection-notice" role="note">{reflectionNotice(language, stickyPrompt.quickMessageName)}</div>
              )}
            </div>
          ) : null}
          <div
            ref={messageListRef}
            className={`message-list${cardStatus === 'streaming' ? ' is-streaming' : ''}${showsQuickToolGrid || showsWakeTimerStatus ? ' is-empty-state' : ''}`}
            onScroll={isActive ? handleScroll : undefined}
            onContextMenu={handleFilePathContextMenu}
            onClick={handleFilePathClick}
          >
            {earlierHistoryHit ? (
              <>
                <MessageBubble
                  language={language}
                  message={earlierHistoryHit}
                  workspacePath={workspacePath}
                  answeredOption={null}
                  onSelectAskUserOption={onSelectAskUserOption}
                  onOpenFile={onOpenFile}
                />
                <div className="session-history-meta">
                  {getLocaleText(language).historyRecentMessagesBelow}
                </div>
              </>
            ) : null}
            {compactionBannerCopy ? (
              <article className="message message-system">
                <div className="message-content">
                  <p>{compactionBannerCopy.message}</p>
                  <button
                    type="button"
                    className="btn btn-ghost"
                    {...revealAllCompactedHistoryPressHandlers}
                  >
                    {compactionBannerCopy.action}
                  </button>
                </div>
              </article>
            ) : null}

            {showsWakeTimerStatus ? (
              <WakeTimerStatus
                language={language}
                queueLength={wakeTimerQueueLength}
                conditionText={wakeTimerConditionText}
                pendingStatusLabel={wakeTimerPendingStatusLabel}
                queuePreviewText={wakeTimerQueuePreviewText}
                wakeTimerMode={wakeTimerMode}
                wakeTimerDurationMinutes={wakeTimerDurationMinutes}
                neighbourAvailable={wakeTimerNeighbourAvailable}
                targetOptions={wakeTimerTargetOptions}
                targetCardIds={wakeTimerTargetCardIds}
                pendingTargetIds={wakeTimerPendingTargetIds}
                explicitTargets={wakeTimerExplicitTargets}
                wakeNowLabel={wakeTimerWakeNowLabel}
                cancelLabel={wakeTimerCancelLabel}
                isEmptyState
                onChangeMode={onChangeWakeTimerMode}
                onChangeDurationMinutes={onChangeWakeTimerDurationMinutes}
                onChangeTargetCardIds={onChangeWakeTimerTargetCardIds}
                onWakeNow={onWakeTimerBatchNow}
                onCancel={onCancelWakeTimerBatch}
              />
            ) : null}

            {showsQuickToolGrid ? (
              <div className="chat-empty-tool-grid" role="list" aria-label={emptyStateToolsLabel}>
                {quickToolEntries.map((entry) => (
                  <button
                    key={entry.model}
                    type="button"
                    className="chat-empty-tool-button"
                    onClick={() => onActivateQuickTool(entry)}
                  >
                    <span className="chat-empty-tool-icon">{entry.icon}</span>
                    <span className="chat-empty-tool-copy">
                      <span className="chat-empty-tool-title">{entry.title}</span>
                      <span className="chat-empty-tool-description">{entry.description}</span>
                    </span>
                  </button>
                ))}
              </div>
            ) : null}

            {renderableMessages.map((entry, idx) => {
              if (entry.type === 'tool-group') {
                const groupKey = getToolGroupKey(entry.items)
                const isLastGroupAndStreaming =
                  cardStatus === 'streaming' && idx === renderableMessages.length - 1
                const effectiveCollapsed = collapsedGroups.has(groupKey) && !isLastGroupAndStreaming
                return (
                  <StructuredToolGroupCard
                    key={groupKey}
                    entryId={groupKey}
                    entryRef={(node) => registerRenderableEntry(groupKey, node)}
                    language={language}
                    workspacePath={workspacePath}
                    items={entry.items}
                    collapsed={effectiveCollapsed}
                    readingItemCount={readingTools?.key === groupKey ? readingTools.count : undefined}
                    onToggle={() => onToggleToolGroup(groupKey)}
                    onOpenFile={onOpenFile}
                    skillPaths={skillPaths}
                  />
                )
              }

              return (
                <MessageBubble
                  key={entry.message.id}
                  entryRef={(node) => registerRenderableEntry(entry.message.id, node)}
                  language={language}
                  message={entry.message}
                  workspacePath={workspacePath}
                  answeredOption={
                    askUserAnswers[getAskUserAnswerKey(entry.message)] ??
                    (entry.message.meta?.kind === 'ask-user'
                      ? getLatestUserAnswerAfterAskUserMessage(messages, entry.message)
                      : null)
                  }
                  onSelectAskUserOption={onSelectAskUserOption}
                  onOpenFile={onOpenFile}
                  skillPaths={skillPaths}
                  onForkFromHere={
                    onForkConversation && entry.message.role === 'user'
                      ? () => onForkConversation(entry.message.id)
                      : undefined
                  }
                  isStreamingTail={
                    cardStatus === 'streaming' && idx === renderableMessages.length - 1
                  }
                />
              )
            })}
            {quickMessages.length > 0 && (
              <div className="message-quick-actions" role="group" aria-label={reflectionCopy[language].label}>
                {quickMessages.map(rule => (
                  <button key={rule.id} type="button" className="btn btn-ghost message-reflect"
                    title={rule.prompt} onClick={() => onReflect(rule)}>
                    {quickMessageName(rule, language)}
                  </button>
                ))}
              </div>
            )}
            {restoreBottomSpacerPx > 0 ? (
              <div
                aria-hidden="true"
                className="message-list-restore-spacer"
                style={{ height: `${restoreBottomSpacerPx}px`, flex: '0 0 auto' }}
              />
            ) : null}
          </div>
        </div>

        {dockedTodo ? (
          <div className="todo-dock-shell">
            <StructuredTodoDock language={language} data={dockedTodo} />
          </div>
        ) : null}

        {dockedAgentStatus ? (
          <div className="subagent-dock" data-testid="subagent-dock">
            <StructuredAgentsCard language={language} data={dockedAgentStatus} childTabs={childTabs} onOpenChildTab={onOpenChildTab} />
          </div>
        ) : null}

        {onReturnToParent ? (
          <div className="subagent-dock" data-testid="subagent-return-dock">
            <button type="button" className="structured-agent-launcher" onClick={onReturnToParent}>
              {language === 'zh-CN' ? '收回到父会话' : 'Return to parent'}
            </button>
          </div>
        ) : null}

        {cardStatus === 'streaming' || recoveryStatus?.kind === 'failed' ? (
          <StreamingIndicator
            messages={messages}
            language={language}
            recoveryStatus={recoveryStatus}
            onManualRecoverStream={onManualRecoverStream}
          />
        ) : null}
        {filePathContextMenu}
      </>
    )
  },
)
ChatTranscript.displayName = 'ChatTranscript'

const ChatCardView = ({
  card,
  providerReady,
  workspacePath,
  language,
  systemPrompt,
  modelPromptRules = [],
  codexChatSettings: baseChatSettings = defaultCodexChatSettings,
  crossProviderSkillReuseEnabled,
  musicAlbumCoverEnabled,
  weatherCity,
  gitAgentModel,
  brainstormRequestModel,
  availableQuickToolModels = [],
  localModelEntries = [],
  modelPickerCustomization,
  autoUrgeEnabled,
  autoUrgeProfiles = [],
  autoUrgeMessage,
  autoUrgeSuccessKeyword,
  autoCompactEnabled = false,
  autoCompactThresholdPercent,
  globalUrgeActive,
  globalUrgeProfileId,
  repeatLoopEnabled = false,
  wakeTimerEnabled = false,
  leftWakeTimerTarget = null,
  workspaceWakeTimerAgentCount = 0,
  wakeTimerTargetOptions,
  automationBoardProps,
  queuedSendSummary,
  onSetAutoUrgeEnabled,
  onRemove,
  onSend,
  onStop,
  onCancelQueuedSends,
  onChangeQueuedSend,
  onSendNextQueuedNow,
  onCancelWakeTimerBatch,
  onWakeTimerBatchNow,
  onDraftChange,
  onChangeModel,
  onChangeReasoningEffort,
  onTogglePlanMode,
  onToggleThinking,
  onToggleCollapsed,
  onMarkRead,
  onStickyNoteChange,
  stickyNoteArchivedContent,
  stickyNoteArchivedViewState,
  onPatchCard,
  onChangeTitle,
  onForkConversation,
  onContinueLoopRun,
  onOpenFile,
  onOpenAgentSession,
  onManualRecoverStream,
  isRestored,
  chromeMode = 'card',
  isActive = true,
  composerFocusRequest = 0,
  recoveryStatus,
  childTabs,
  onOpenChildTab,
  onReturnToParent,
}: ChatCardProps) => {
  const localDefaults = projectPreferencesFor(baseChatSettings, workspacePath)
  const codexChatSettings = useMemo(() => projectChatSettings(baseChatSettings, workspacePath), [baseChatSettings, workspacePath])
  const text = useMemo(() => getLocaleText(language), [language])
  const localSlashCommands = useMemo(() => getLocalSlashCommands(language), [language])
  const localSlashCommandsRef = useRef(localSlashCommands)
  const draftValueRef = useRef(card.draft ?? '')
  const draftHasTextRef = useRef(draftValueRef.current.trim().length > 0)
  const slashDraftRef = useRef(
    draftValueRef.current.trimStart().startsWith('/') ? draftValueRef.current : '',
  )
  const [draftHasText, setDraftHasText] = useState(() => draftHasTextRef.current)
  const [composerFileDropActive, setComposerFileDropActive] = useState(false)
  const [slashDraft, setSlashDraft] = useState(() => slashDraftRef.current)
  const [remoteSlashCommands, setRemoteSlashCommands] = useState<SlashCommand[]>(localSlashCommands)
  const [slashCommandsStatus, setSlashCommandsStatus] = useState<'idle' | 'loading' | 'ready' | 'error'>('idle')
  const slashCommandsStatusRef = useRef(slashCommandsStatus)
  const slashCommandsLoadKeyRef = useRef<string | null>(null)
  const [selectedSlashIndex, setSelectedSlashIndex] = useState(0)
  const [slashMenuDismissed, setSlashMenuDismissed] = useState(false)
  const [slashMenuStyle, setSlashMenuStyle] = useState<SlashMenuStyle | null>(null)
  const [pendingAttachments, setPendingAttachments] = useState<PendingAttachment[]>(() =>
    hydrateDraftAttachments(card.draftAttachments ?? []),
  )
  const [composerError, setComposerError] = useState<string | null>(null)
  const [composerAttachmentPreview, setComposerAttachmentPreview] =
    useState<ComposerAttachmentPreview | null>(null)
  const [askUserAnswers, setAskUserAnswers] = useState<Record<string, string>>({})
  const [modelMenuOpen, setModelMenuOpen] = useState(false)
  // 滚轮切模型先只改按钮显示，停手后才提交一次（SPEC model-picker-customization）。
  const [wheelPreviewKey, setWheelPreviewKey] = useState<string | null>(null)
  const modelWheelRef = useRef<{ step: (direction: 1 | -1) => void; flush: () => void }>({
    step: () => {},
    flush: () => {},
  })
  const openPiSetup = useContext(PiSetupContext)
  const [settingsMenuOpen, setSettingsMenuOpen] = useState(false)
  // 滚轮调档后短暂报出档位名；seq 每次自增让同一档名的气泡也能重播动画。
  const [reasoningFlash, setReasoningFlash] = useState<{ value: string; seq: number } | null>(null)
  const [editingTitle, setEditingTitle] = useState(false)
  const [editingTitleValue, setEditingTitleValue] = useState('')
  const pendingImmediateAutoUrgeRef = useRef(false)
  const [autoUrgeActive, setAutoUrgeActive] = useState(() => card.autoUrgeActive === true)
  const [selectedAutoUrgeProfileId, setSelectedAutoUrgeProfileId] = useState(
    () => card.autoUrgeProfileId,
  )
  const repeatLoopControlsAutomation = repeatLoopEnabled && card.repeatLoopActive === true
  const effectiveUrge = resolveEffectiveAutoUrge({
    cardAutoUrgeActive: autoUrgeActive && !repeatLoopControlsAutomation,
    cardAutoUrgeProfileId: selectedAutoUrgeProfileId,
    globalUrgeActive: globalUrgeActive && !repeatLoopControlsAutomation,
    globalUrgeProfileId,
    isToolCard: urgeExcludedToolModels.has(card.model),
  })
  const effectiveUrgeSourceRef = useRef(effectiveUrge.source)
  effectiveUrgeSourceRef.current = effectiveUrge.source
  const activeAutoUrgeProfile = useMemo(
    () =>
      autoUrgeProfiles.find((profile) => profile.id === effectiveUrge.profileId) ??
      autoUrgeProfiles[0] ??
      null,
    [autoUrgeProfiles, effectiveUrge.profileId],
  )
  const effectiveAutoUrgeProfileId = activeAutoUrgeProfile?.id ?? ''
  const effectiveAutoUrgeMessage = activeAutoUrgeProfile?.message ?? autoUrgeMessage
  const effectiveAutoUrgeSuccessKeyword =
    activeAutoUrgeProfile?.successKeyword ?? autoUrgeSuccessKeyword
  const composerAutoUrgeChecked = autoUrgeEnabled && autoUrgeActive
  const effectiveAutoUrgeJudgeMode = activeAutoUrgeProfile?.judgeMode ?? 'keyword'
  const effectiveAutoUrgeJudgeModel = activeAutoUrgeProfile?.judgeModel ?? ''
  const autoUrgeJudgeModelRef = useRef(effectiveAutoUrgeJudgeModel)
  autoUrgeJudgeModelRef.current = effectiveAutoUrgeJudgeModel
  const cardStatusRef = useRef(card.status)
  cardStatusRef.current = card.status
  const autoUrgeStateRef = useRef({
    messages: card.messages,
    active: effectiveUrge.active,
    enabled: autoUrgeEnabled,
    message: effectiveAutoUrgeMessage,
    successKeyword: effectiveAutoUrgeSuccessKeyword,
    canSendEmptyContinuation: false,
    judgeMode: effectiveAutoUrgeJudgeMode,
    backgroundWorkPending: card.backgroundWorkPending === true,
  })
  const titleInputRef = useRef<HTMLInputElement>(null)
  const modelMenuRef = useRef<HTMLDivElement>(null)
  const modelDropdownRef = useRef<HTMLDivElement>(null)
  const settingsMenuRef = useRef<HTMLDivElement>(null)
  const settingsDropdownRef = useRef<HTMLDivElement>(null)
  const pendingSettingFocus = useRef<SessionSetting | null>(null)
  const activeSlashItemRef = useRef<HTMLButtonElement>(null)
  const slashMenuElRef = useRef<HTMLDivElement>(null)
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const lastHitTestRepairAtRef = useRef(0)
  const composerResizeFrameRef = useRef<number | null>(null)
  const messageListRef = useRef<HTMLDivElement>(null)
  const shouldStartPinnedToBottom = isRestored || card.status === 'streaming' || card.messages.length === 0
  const shouldAutoScrollRef = useRef(shouldStartPinnedToBottom)
  const previousAutoScrollCardIdRef = useRef(card.id)
  const lastScrollTopRef = useRef(0)
  const autoScrollFrameRef = useRef<number | null>(null)
  const programmaticScrollGuardRef = useRef(false)
  const programmaticScrollGuardFrameRef = useRef<number | null>(null)
  const programmaticScrollIntentRef = useRef<ProgrammaticScrollIntent | null>(null)
  const lastMessageListMetricsRef = useRef<{
    scrollHeight: number
    clientHeight: number
  } | null>(null)
  const restoredScrollBootstrapCardIdRef = useRef<string | null>(null)
  const restoredAnchorLockedCardIdRef = useRef<string | null>(null)
  const pendingRestoredAnchorScrollTopRef = useRef<number | null>(null)
  const [restoredScrollSpacerPx, setRestoredScrollSpacerPx] = useState(0)

  useEffect(() => {
    shouldAutoScrollRef.current = getAutoScrollStateAfterCardUpdate({
      previousCardId: previousAutoScrollCardIdRef.current,
      currentCardId: card.id,
      previousShouldAutoScroll: shouldAutoScrollRef.current,
      shouldStartPinnedToBottom,
      isRestoredAnchorLocked: restoredAnchorLockedCardIdRef.current === card.id,
    })
    previousAutoScrollCardIdRef.current = card.id
  }, [card.id, shouldStartPinnedToBottom])
  // 症状：从飞书复制带多张图的表格再粘贴，缩略图里一部分裂成「粘贴图片 N」的 alt 文字。
  // 根因（2026-10-09）：8 张图的上传几乎同时落地，曾有个 effect 在每次渲染后把 ref 回写成
  // 旧的 state 快照，把已换成服务端地址的条目还原成已 revoke 的 blob: 条目。
  // 决策：ref 只由 applyPendingAttachments 写入（初值取自 state），不要再加 state→ref 的回写；
  // 见 tests/composer-multi-image-paste.spec.ts。
  const pendingAttachmentsRef = useRef<PendingAttachment[]>(pendingAttachments)
  // The ref is the source of truth for pending attachments so async upload
  // callbacks and unmount-time persistence never race a stale render snapshot.
  const applyPendingAttachments = useCallback((next: readonly PendingAttachment[]) => {
    pendingAttachmentsRef.current = [...next]
    setPendingAttachments([...next])
  }, [])
  const { getConfirmedPrefix, begin, end, interrupt, resumeEditing, consumesKey } = useComposerIme()
  const submitUploadInFlightRef = useRef(false)
  const composerRef = useRef<HTMLDivElement>(null)
  const hasWorkspacePath = workspacePath.trim().length > 0
  const openFileHandlerRef = useRef(onOpenFile)
  openFileHandlerRef.current = onOpenFile
  const providerCanSendImages = providerSupportsImageAttachments(card.provider)
  const isGitToolCard = card.model === GIT_TOOL_MODEL
  const isMusicToolCard = card.model === MUSIC_TOOL_MODEL
  const isWhiteNoiseCard = card.model === WHITENOISE_TOOL_MODEL
  const isWeatherCard = card.model === WEATHER_TOOL_MODEL
  const isStickyNoteCard = card.model === STICKYNOTE_TOOL_MODEL
  const isFileTreeCard = card.model === FILETREE_TOOL_MODEL
  const isBrainstormCard = card.model === BRAINSTORM_TOOL_MODEL
  const isTextEditorCard = card.model === TEXTEDITOR_TOOL_MODEL
  const isImageEditorCard = card.model === IMAGEEDITOR_TOOL_MODEL
  const isAutomationBoardCard = card.model === AUTOMATIONBOARD_TOOL_MODEL
  const isStatsCard = card.model === STATS_TOOL_MODEL
  const isTopbarToolCard = isMusicToolCard || isWhiteNoiseCard || isWeatherCard
  const isToolCard =
    isGitToolCard ||
    isMusicToolCard ||
    isWhiteNoiseCard ||
    isWeatherCard ||
    isStickyNoteCard ||
    isFileTreeCard ||
    isBrainstormCard ||
    isTextEditorCard ||
    isImageEditorCard ||
    isAutomationBoardCard ||
    isStatsCard
  const usesPaneChrome = chromeMode === 'pane'
  const suspendPaneRuntimeEffects = usesPaneChrome && !isActive
  const deferInactivePaneChatBody = suspendPaneRuntimeEffects && !isToolCard
  const slashCommandsEnabled = !usesPaneChrome || isActive
  const wakeTimerQueue = card.wakeTimerQueuedSends ?? []
  const hasWakeTimerBatch = wakeTimerQueue.length > 0
  const wakeTimerMode = card.wakeTimerMode ?? 'workspace-agents'
  // 指定会话优先于保存的模式，与 armWakeTimerBatch 一致。否则从左侧 Tab 改为
  // 点名后，左邻一旦变成工具页，发送按钮仍会被旧模式禁用。
  const nextWakeMode = hasWakeTimerTargetList(card.wakeTimerTargetCardIds) ? 'sessions' : wakeTimerMode
  const wakeTimerLeftUnavailable = nextWakeMode === 'left-tab' && !leftWakeTimerTarget
  const answeringPendingQuestion = card.status === 'streaming' && hasPendingAskUserMessage(card.messages)
  const showWakeNotice = wakeTimerEnabled && card.wakeTimerActive === true && !hasWakeTimerBatch && !isToolCard && !answeringPendingQuestion
  const nextWakeCondition = (() => {
    if (!showWakeNotice) return ''
    if (nextWakeMode === 'sessions') return text.wakeTimerModeSessions
    if (nextWakeMode === 'left-tab') return wakeTimerLeftUnavailable ? text.wakeTimerLeftUnavailable : text.wakeTimerModeLeftTab
    if (nextWakeMode === 'duration') {
      const minutes = card.wakeTimerDurationMinutes ?? 30
      return text.wakeTimerSendAfterMinutes(minutes)
    }
    return text.wakeTimerModeWorkspace
  })()
  const [wakeTimerNow, setWakeTimerNow] = useState(() => Date.now())
  useEffect(() => {
    if (!isActive || !hasWakeTimerBatch || wakeTimerMode !== 'duration') {
      return
    }
    setWakeTimerNow(Date.now())
    const timer = window.setInterval(() => setWakeTimerNow(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [hasWakeTimerBatch, isActive, wakeTimerMode])
  const wakeTimerConditionText = (() => {
    if (wakeTimerMode === 'duration') {
      const wakeAt = card.wakeTimerWakeAt ? Date.parse(card.wakeTimerWakeAt) : Number.NaN
      const remainingSeconds = Number.isFinite(wakeAt)
        ? Math.max(0, Math.ceil((wakeAt - wakeTimerNow) / 1000))
        : 0
      const hours = Math.floor(remainingSeconds / 3600)
      const minutes = Math.floor((remainingSeconds % 3600) / 60)
      const seconds = remainingSeconds % 60
      const clock = [hours, minutes, seconds]
        .map((value) => String(value).padStart(2, '0'))
        .join(':')
      return language === 'en' ? `Wakes in ${clock}` : `${clock} 后唤醒`
    }
    // 点名的等待名单（超管 MCP 或用户勾选）：数量就是点的那几张卡，说"其他 Agent"
    // 会让用户以为它在等整列，再把标题列出来用户才知道在等谁。这条要排在 mode
    // 分支之前 —— 名单批次的 mode 只是个载体。
    if (card.wakeTimerExplicitTargets === true) {
      const pendingIds = card.wakeTimerPendingTargetIds ?? []
      const titles = pendingIds.map((id) =>
        wakeTimerTargetOptions?.find((option) => option.id === id)?.title || id.slice(0, 8),
      )
      return pendingIds.length > 0
        ? text.wakeTimerWaitingSessions(pendingIds.length, titles)
        : (language === 'en' ? 'Watched sessions are complete' : '等待的会话已完成')
    }
    if (wakeTimerMode === 'left-tab') {
      return (card.wakeTimerPendingTargetIds?.length ?? 0) > 0
        ? (language === 'en' ? 'Waiting for the left tab' : '等待左侧 Tab 完成')
        : (language === 'en' ? 'Left tab is complete' : '左侧 Tab 已完成')
    }
    // 2026-11-07 用户看遍 tab 找不到在跑的卡，只能手点立即唤醒：只给数量不给名字，
    // 用户没法判断是判据错了还是自己漏看了哪张，所以和点名名单一样把标题列出来。
    const pendingIds = card.wakeTimerPendingTargetIds ?? []
    const titles = pendingIds.flatMap((id) => {
      const title = wakeTimerTargetOptions?.find((option) => option.id === id)?.title
      return title ? [title] : []
    })
    return pendingIds.length > 0
      ? text.wakeTimerWaitingAgents(pendingIds.length, titles)
      : (language === 'en' ? 'Other agents are complete' : '其他 Agent 已完成')
  })()
  const wakeTimerQueuedSends = card.wakeTimerQueuedSends
  const wakeTimerQueuePreviewText = useMemo(() => {
    if (!wakeTimerQueuedSends || wakeTimerQueuedSends.length === 0) {
      return ''
    }
    const summary = summarizeWakeTimerBatch(wakeTimerQueuedSends)
    return text.wakeTimerQueuePreview(summary.preview, summary.attachmentCount)
  }, [text, wakeTimerQueuedSends])
  const [musicTitleOverride, setMusicTitleOverride] = useState<string | null>(null)
  const [gitAgentPanelOpen, setGitAgentPanelOpen] = useState(false)
  const [gitInfo, setGitInfo] = useState<GitInfoSummary | null>(null)
  const [modelMenuStyle, setModelMenuStyle] = useState<{
    top: number
    left: number
    minWidth: number
    maxWidth: number
    maxHeight: number
  } | null>(null)
  const [settingsMenuStyle, setSettingsMenuStyle] = useState<{
    top: number
    left: number
    maxWidth: number
    maxHeight: number
  } | null>(null)
  // 2027-01-02: dropping a single old row moved the text by 50px at constant scrollTop.
  // Preserve both rolling windows while reading, without overriding native wheel movement.
  const readingCandidate = useRef<ReadingAnchor | null>(null)
  const [readingAnchor, setReadingAnchor] = useState<ReadingAnchor | null>(null)
  const reading = readingAnchor?.cardId === card.id ? readingAnchor : null
  const [collapsedGroups, setCollapsedGroups] = useState<Set<string>>(() => new Set())
  const historyFocus = useMemo(() => getHistoryFocus(card.messages), [card.messages])
  const [revealedCompactedHistoryCount, setRevealedCompactedHistoryCount] = useState(() => {
    if (!historyFocus) return 0
    const target = card.messages.findIndex(message => message.id === historyFocus.id)
    if (target < 0) return 0
    const { hiddenMessageCount } = getCompactMessageWindow(card.messages, card.provider, card.status)
    return target < hiddenMessageCount ? hiddenMessageCount - target + compactHistoryRevealBatchSize : 0
  })
  const [archivedCompactedMessages, setArchivedCompactedMessages] = useState<ChatMessage[]>([])
  const compactedHistoryLoadCardIdRef = useRef<string | null>(null)
  const compactedHistoryLoadGenerationRef = useRef(0)
  const pendingCompactedHistoryRevealRef = useRef<{
    scrollHeight: number
    scrollTop: number
    // 症状：压缩后会话自动跳到最上方。根因：压缩后列表变短(unscrollable)→自动展开历史，
    // 展开无条件关掉贴底并按「旧 scrollTop+增量」定位，旧 scrollTop≈0 就停在顶部。
    // 展开前本来就贴底的，展开后必须继续贴底，不能换成锚点定位。
    wasPinned?: boolean
  } | null>(null)
  const userExpandedRef = useRef<Set<string>>(new Set())
  const [referenceLightbox, setReferenceLightbox] = useState<{
    images: LightboxImage[]
    index: number
  } | null>(null)
  const handlePreviewReferenceImage = useCallback(
    (images: LightboxImage[], index: number) => {
      if (images.length === 0) return
      setReferenceLightbox({ images, index })
    },
    [],
  )
  const handleOpenWorkspaceFile = useCallback(
    (relativePath: string, options?: { line?: number }) => {
      openFileHandlerRef.current?.(relativePath, options)
    },
    [],
  )
  const openFileCallback = onOpenFile ? handleOpenWorkspaceFile : undefined
  // Chat markdown reaches for this through context instead of a prop chain — see
  // src/components/message-file-open-context.ts for why.
  const messageFileOpenValue = useMemo<MessageFileOpenContextValue | null>(
    () =>
      openFileCallback
        ? {
            open: openFileCallback,
            previewImage: handlePreviewReferenceImage,
            language,
          }
        : null,
    [openFileCallback, handlePreviewReferenceImage, language],
  )

  useEffect(() => {
    localSlashCommandsRef.current = localSlashCommands
  }, [localSlashCommands])

  useEffect(() => {
    slashCommandsStatusRef.current = slashCommandsStatus
  }, [slashCommandsStatus])

  const showsCardTitle =
    !usesPaneChrome &&
    !isGitToolCard &&
    !isWhiteNoiseCard &&
    !isWeatherCard &&
    !(isMusicToolCard && !musicTitleOverride)
  const showsComposerModelSelect = !isToolCard
  const showsHeaderModelSelect =
    isToolCard &&
    !isTopbarToolCard &&
    !isGitToolCard &&
    !isStickyNoteCard &&
    !isFileTreeCard &&
    !isTextEditorCard &&
    !isImageEditorCard &&
    !isStatsCard
  /**
   * 症状：给 header 加了盾牌角标，但在实际使用的 pane 模式下永远看不见。
   * 根因：pane chrome 下 `showsCardTitle` 恒为 false，普通会话的
   *   `showsHeaderModelSelect` 也是 false —— header 整块根本不渲染。
   * 被否决：把角标塞进转录区顶部当横幅。超管权限是常驻属性不是事件，
   *   横幅会跟着消息一起滚走，做不到"一眼可见"。
   */
  const showsAdminAccessBadge = !isToolCard && card.adminAccess === true
  const showsCardHeader =
    showsHeaderModelSelect || showsCardTitle || showsAdminAccessBadge || (isGitToolCard && gitInfo)
  const isCollapsed = usesPaneChrome ? false : card.collapsed
  const displayTitle =
    (isMusicToolCard && musicTitleOverride ? musicTitleOverride : card.title) ||
    (isStickyNoteCard
      ? text.stickyNoteTitle
      : isBrainstormCard
        ? text.brainstormTitle
        : isStatsCard
          ? text.statsCardTitle
          : text.newChat)

  // Draft persistence is decoupled from the live textarea. Fast typing updates
  // the DOM and refs immediately; React state only tracks lightweight derived
  // flags so the composer does not rerender on every keystroke.
  const onDraftChangeRef = useRef(onDraftChange)
  useEffect(() => {
    onDraftChangeRef.current = onDraftChange
  }, [onDraftChange])
  const draftEchoTrackerRef = useRef<ReturnType<typeof createDraftEchoTracker> | null>(null)
  if (draftEchoTrackerRef.current === null) {
    draftEchoTrackerRef.current = createDraftEchoTracker()
  }
  const draftSyncSchedulerRef = useRef<ReturnType<typeof createDraftSyncScheduler> | null>(null)
  if (draftSyncSchedulerRef.current === null) {
    draftSyncSchedulerRef.current = createDraftSyncScheduler({
      idleMs: draftSyncIdleMs,
      onSync: (nextValue) => {
        draftEchoTrackerRef.current?.noteOutgoing(nextValue)
        onDraftChangeRef.current(nextValue)
      },
    })
  }
  const holdDraftSync = (nextValue: string) => {
    draftSyncSchedulerRef.current?.markPending(nextValue)
  }
  const scheduleDraftSync = (nextValue: string) => {
    draftSyncSchedulerRef.current?.schedule(nextValue)
  }
  const flushPendingDraftSync = () => draftSyncSchedulerRef.current?.flush() ?? false
  const discardPendingDraftSync = () => {
    draftSyncSchedulerRef.current?.cancel()
  }
  const scheduleComposerResize = useCallback(() => {
    if (typeof window === 'undefined') {
      syncComposerLayout(textareaRef.current, messageListRef.current?.parentElement)
      return
    }

    if (composerResizeFrameRef.current !== null) {
      window.cancelAnimationFrame(composerResizeFrameRef.current)
    }

    composerResizeFrameRef.current = window.requestAnimationFrame(() => {
      composerResizeFrameRef.current = null
      syncComposerLayout(textareaRef.current, messageListRef.current?.parentElement)
    })
  }, [])
  const syncDraftDerivedState = useCallback((nextValue: string) => {
    const hasText = nextValue.trim().length > 0
    if (draftHasTextRef.current !== hasText) {
      draftHasTextRef.current = hasText
      setDraftHasText(hasText)
    }

    const nextSlashDraft = nextValue.trimStart().startsWith('/') ? nextValue : ''
    if (slashDraftRef.current !== nextSlashDraft) {
      slashDraftRef.current = nextSlashDraft
      setSlashDraft(nextSlashDraft)
    }
  }, [])
  const syncLocalDraft = (nextValue: string, composing = false) => {
    if (!composing) resumeEditing()
    draftValueRef.current = nextValue
    syncDraftDerivedState(nextValue)
    // 组词时保留开始前的确认值。临时拼音只更新输入框，不覆盖可安全收集的草稿。
    if (getConfirmedPrefix() === null) scheduleDraftSync(nextValue)
    setSelectedSlashIndex(0)
    scheduleComposerResize()
  }
  useEffect(() => {
    const collectDraft = collectCardDraftEvent(card.id)
    window.addEventListener(collectPendingStateEvent, flushPendingDraftSync)
    window.addEventListener(collectDraft, flushPendingDraftSync)

    return () => {
      window.removeEventListener(collectPendingStateEvent, flushPendingDraftSync)
      window.removeEventListener(collectDraft, flushPendingDraftSync)
      flushPendingDraftSync()
      discardPendingDraftSync()
    }
  }, [card.id])

  const syncDraftFromCard = useCallback(
    (nextDraft: string) => {
      // 自己刚同步出去的旧值回来时不回写，见 createDraftEchoTracker。
      const isOwnEcho = draftEchoTrackerRef.current?.consumeIncoming(nextDraft) ?? false
      if (getConfirmedPrefix() !== null) return
      if (draftValueRef.current === nextDraft || isOwnEcho) {
        return
      }

      draftValueRef.current = nextDraft
      if (textareaRef.current && textareaRef.current.value !== nextDraft) {
        textareaRef.current.value = nextDraft
      }
      syncDraftDerivedState(nextDraft)
      scheduleComposerResize()
    },
    [getConfirmedPrefix, scheduleComposerResize, syncDraftDerivedState],
  )
  const onPatchCardRef = useRef(onPatchCard)
  const onSendRef = useRef(onSend)
  useEffect(() => {
    onPatchCardRef.current = onPatchCard
    onSendRef.current = onSend
  }, [onPatchCard, onSend])
  const patchCard = useCallback(
    (
      patch: Partial<
        Pick<
          ChatCardModel,
          'status' | 'sessionId' | 'brainstorm' | 'replySuggestions'
        | 'autoUrgeActive' | 'autoUrgeProfileId'
        >
      >,
    ) => {
      onPatchCardRef.current(patch)
    },
    [],
  )
  const sendAutoUrge = useCallback((message: string) => {
    void onSendRef.current(message, [], { origin: 'auto-urge', sendSource: 'auto-urge-activation' })
  }, [])
  const runAutoUrge = useCallback(
    (
      trigger:
        | {
            type: 'stream-finished'
            previousStatus: ChatCardModel['status']
            status: ChatCardModel['status']
          }
        | {
            type: 'manual-activation'
            status: ChatCardModel['status']
            source?: 'card' | 'global'
          },
    ) => {
      const result = evaluateAutoUrge(trigger, autoUrgeStateRef.current)

      if (result.kind === 'disable') {
        if (effectiveUrgeSourceRef.current === 'card') {
          setAutoUrgeActive(false)
          patchCard({ autoUrgeActive: false })
        }
        return
      }

      if (result.kind === 'judge') {
        const judgeModel = autoUrgeJudgeModelRef.current.trim()
        const judgeText = getLatestAssistantTurnText(autoUrgeStateRef.current.messages)
        if (!judgeModel || !judgeText) {
          return
        }

        void judgeUrgeWithOllama({ model: judgeModel, text: judgeText })
          .then((verdict) => {
            if (!verdict.ok || typeof verdict.shouldContinue !== 'boolean') {
              // Judge unavailable or unparseable — stay quiet rather than
              // urging blindly.
              return
            }

            if (!verdict.shouldContinue) {
              if (effectiveUrgeSourceRef.current === 'card') {
                setAutoUrgeActive(false)
                patchCard({ autoUrgeActive: false })
              }
              return
            }

            // The card may have started a new turn while the local model was
            // thinking; only urge a still-idle chat.
            if (cardStatusRef.current !== 'idle') {
              return
            }

            sendAutoUrge(result.message)
          })
          .catch(() => undefined)
        return
      }

      if (result.kind === 'send') {
        sendAutoUrge(result.message)
      }
    },
    [patchCard, sendAutoUrge],
  )

  const draftEchoCardIdRef = useRef(card.id)
  useEffect(() => {
    if (draftEchoCardIdRef.current !== card.id) {
      // 换卡后旧卡推出去的值不能被当成新卡的回声。
      draftEchoCardIdRef.current = card.id
      draftEchoTrackerRef.current = createDraftEchoTracker()
    }
    // The local draft stays responsive while persisted state can still restore or clear it.
    syncDraftFromCard(card.draft ?? '')
  }, [card.draft, card.id, syncDraftFromCard])

  const hydratedAttachmentsCardIdRef = useRef(card.id)
  useEffect(() => {
    if (hydratedAttachmentsCardIdRef.current === card.id) return
    // Card switched (e.g. fork created a new tab) —pull the persisted draft attachments in.
    for (const existing of pendingAttachmentsRef.current) {
      if (existing.kind === 'local') {
        URL.revokeObjectURL(existing.previewUrl)
      }
    }
    applyPendingAttachments(hydrateDraftAttachments(card.draftAttachments ?? []))
    setComposerAttachmentPreview(null)
    hydratedAttachmentsCardIdRef.current = card.id
  }, [applyPendingAttachments, card.id, card.draftAttachments])

  useEffect(() => {
    scheduleComposerResize()

    return () => {
      if (composerResizeFrameRef.current !== null) {
        window.cancelAnimationFrame(composerResizeFrameRef.current)
        composerResizeFrameRef.current = null
      }
    }
  }, [card.id, scheduleComposerResize])

  useEffect(() => {
    const node = textareaRef.current
    if (!node || typeof ResizeObserver === 'undefined') {
      return
    }

    // 自动增高依赖宽度（换行数随宽度变化），但布局记忆化只在输入时失效；
    // 面板拖拽/窗口缩放改变宽度后必须重算，否则旧宽度下量出的高度会一直留着。
    let lastWidth = node.clientWidth
    const observer = new ResizeObserver(() => {
      const nextWidth = node.clientWidth
      if (nextWidth !== lastWidth) {
        lastWidth = nextWidth
        scheduleComposerResize()
      }
    })
    observer.observe(node)

    return () => {
      observer.disconnect()
    }
  }, [scheduleComposerResize])

  useEffect(() => {
    const nextAutoUrgeActive = card.autoUrgeActive === true
    setAutoUrgeActive((current) =>
      current === nextAutoUrgeActive ? current : nextAutoUrgeActive,
    )
  }, [card.autoUrgeActive, card.id])

  useEffect(() => {
    pendingImmediateAutoUrgeRef.current = false
  }, [card.id])

  useEffect(() => {
    setSelectedAutoUrgeProfileId((current) =>
      current === card.autoUrgeProfileId ? current : card.autoUrgeProfileId,
    )
  }, [card.autoUrgeProfileId, card.id])

  useEffect(() => {
    autoUrgeStateRef.current = {
      messages: card.messages,
      active: effectiveUrge.active,
      enabled: autoUrgeEnabled,
      message: effectiveAutoUrgeMessage,
      successKeyword: effectiveAutoUrgeSuccessKeyword,
      canSendEmptyContinuation:
        !isToolCard &&
        canSendEmptyContinuation({
          messages: card.messages,
          sessionId: card.sessionId,
          status: card.status,
        }),
      judgeMode: effectiveAutoUrgeJudgeMode,
      backgroundWorkPending: card.backgroundWorkPending === true,
    }
  }, [
    card.messages,
    card.sessionId,
    card.status,
    card.backgroundWorkPending,
    effectiveUrge.active,
    autoUrgeEnabled,
    effectiveAutoUrgeMessage,
    effectiveAutoUrgeSuccessKeyword,
    effectiveAutoUrgeJudgeMode,
    isToolCard,
  ])

  useEffect(() => {
    // An INACTIVE card must never arm the focus ladder: a streaming card that
    // the user just switched away from would otherwise keep re-grabbing focus
    // on every streaming re-render, gluing focus to its textarea while the user
    // clicks other tabs (dump 2026-07-07T03-25-44). isActive is a dependency so
    // this effect's cleanup tears the ladder down the instant the card stops
    // being active.
    if (!usesPaneChrome || isToolCard || !isActive || composerFocusRequest === 0) {
      return
    }

    // A bare one-shot rAF focus is lost whenever the frame is dropped or the
    // focus call races another mount; verify and retry while focus stays
    // vacant, but never steal focus a user moved elsewhere (investigation §4.2).
    let followUpCancel: (() => void) | null = null

    // Focus resting on this pane's own tab strip is the direct result of the
    // click that requested composer focus — retrying over it is the point of
    // the request. Any other pane's chrome means the user moved on, and a
    // non-active tab button in this same strip is a switch-away to another
    // session that must not be wrestled back (dump 2026-07-06T03-24-57).
    const isOwnPaneChrome = (element: Element) =>
      isReclaimableOwnPaneChrome(element, textareaRef.current?.closest('.pane-view') ?? null)

    const makeDeps = (withEscalation: boolean): ComposerFocusAttemptDeps => ({
      focusTextarea: () => {
        const textarea = textareaRef.current
        if (!textarea) {
          return false
        }
        textarea.focus({ preventScroll: true })
        return true
      },
      isFocusSettled: () =>
        textareaRef.current !== null && document.activeElement === textareaRef.current,
      isFocusVacant: () =>
        isComposerFocusEffectivelyVacant(document.activeElement, document.body, isOwnPaneChrome),
      requestFrame: (callback) => window.requestAnimationFrame(callback),
      cancelFrame: (handle) => window.cancelAnimationFrame(handle),
      schedule: (callback, delayMs) => window.setTimeout(callback, delayMs),
      cancel: (handle) => window.clearTimeout(handle),
      // 焦点请求扑了个空：卡还 active，textarea 却不在 DOM 里。这条路径连
      // onExhausted 都到不了（推导见 composer-focus.ts 的 onMissingTextarea
      // 注释），而下面那些 dataset 计数器又都得从 textarea 往上找 .card-shell
      // 才写得进去 —— 没有 textarea 就没有落点。所以只能记进模块级取证账本，
      // 否则 dump 里一点痕迹都不会留。
      onMissingTextarea: () => {
        recordMissingComposerForForensics({ cardId: card.id })
        console.debug(
          '[composer-focus] focus requested but this active card has no textarea in the DOM',
        )
      },
      onExhausted: withEscalation
        ? () => {
            // Every focus() in the ladder was issued and none landed while
            // focus stayed vacant: the new-tab stuck-pane signature. Rebuild
            // the panel's layer tree, then run one follow-up ladder — without
            // an exhaustion handler, so a truly unfocusable composer cannot
            // loop (F9).
            const textarea = textareaRef.current
            if (!textarea) {
              // No DOM anchor to repair from, but the dead end must not be
              // silent — an unmounted textarea after a focus request is the
              // severest new-tab failure shape there is.
              console.debug(
                '[composer-focus] retry ladder exhausted but the textarea is unmounted; nothing to repair',
              )
              return
            }
            const shell = textarea.closest('.card-shell')
            if (shell instanceof HTMLElement) {
              shell.dataset.composerFocusExhaustedCount = String(
                Number(shell.dataset.composerFocusExhaustedCount ?? '0') + 1,
              )
            }
            console.debug(
              '[composer-focus] retry ladder exhausted with focus still vacant; escalating to a panel-level repair',
            )
            repairStaleCardHitTest(textarea, lastHitTestRepairAtRef, card.id, { escalateToPanel: true })
            followUpCancel?.()
            followUpCancel = startComposerFocusAttempt(makeDeps(false))
          }
        : undefined,
    })

    const cancelInitial = startComposerFocusAttempt(makeDeps(true))
    return () => {
      cancelInitial()
      followUpCancel?.()
    }
  }, [card.id, composerFocusRequest, isActive, isToolCard, usesPaneChrome])

  // Rescue for the forensic "locked in the input but nothing works" freeze:
  // clicks land on the textarea (agree=true) yet native focus falls to <body>,
  // and the request-driven ladder above never wakes because no structural
  // action fired. On blur, if focus went vacant while this active card still
  // owns the composer, pull it back — but only then, so a deliberate move to
  // another real element is never wrestled away. A press outside the composer
  // also leaves focus vacant (message text is not focusable) and must be left
  // alone: reclaiming there kills a conversation-text drag-selection.
  const lastPointerDownOutsideComposerAtRef = useRef(Number.NEGATIVE_INFINITY)
  const handleComposerBlur = useCallback(
    (event: FocusEvent<HTMLTextAreaElement>) => {
      interrupt()
      flushPendingDraftSync()
      if (!usesPaneChrome || isToolCard || !isActive || isCollapsed) {
        return
      }
      // React can clear textareaRef before removeChild dispatches focusout.
      // The synthetic event still owns the exact node that lost focus, so use
      // currentTarget as the durable handoff anchor across the deletion commit.
      const textarea = event.currentTarget
      const blurCausedByPointerOutsideComposer =
        event.timeStamp - lastPointerDownOutsideComposerAtRef.current <
        composerBlurOutsidePressWindowMs
      const pane = textarea.closest('.pane-view')
      const focusPreservationArmed = shouldPreserveComposerFocusAfterVacantFocusOut({
        targetIsComposerTextarea: event.target === textarea,
        cardIsActive: isActive,
        cardUsesComposer: !isToolCard,
        blurCausedByPointerOutsideComposer,
        documentStillFocused: document.hasFocus(),
        focusWentNowhere: event.relatedTarget === null,
      })
      const isOwnPaneChrome = (element: Element) => isReclaimableOwnPaneChrome(element, pane)
      // Focus moves after blur; check on the next frame, then again shortly after
      // in case the vacancy is created a beat later by a competing focus handler.
      const reclaim = () => {
        // A React deletion commit can disconnect the textarea that fired this
        // focusout, then mount its replacement in the same active pane. Resolve
        // the live DOM instead of returning on the stale ref (dump 07-10T04-23).
        const focusTarget =
          (textarea.isConnected ? textarea : null) ??
          (focusPreservationArmed
            ? pane?.querySelector<HTMLTextAreaElement>(
                '.pane-tab-panel.is-active:not([hidden]) textarea.control.textarea',
              )
            : null) ??
          null
        if (!focusTarget?.isConnected) {
          return
        }
        const focusBecameVacant = isComposerFocusEffectivelyVacant(
          document.activeElement,
          document.body,
          isOwnPaneChrome,
        )
        if (
          shouldRefocusAfterComposerBlur({
            focusBecameVacant,
            cardHoldsFocus: true,
            blurCausedByPointerOutsideComposer,
          })
        ) {
          focusTarget.focus({ preventScroll: true })
        }
      }
      window.requestAnimationFrame(reclaim)
      window.setTimeout(reclaim, composerBlurFollowUpDelayMs)
      // flushPendingDraftSync is a stable ref-backed closure (no reactive
      // captures), so it is intentionally omitted to keep this callback stable.
    },
    [interrupt, isActive, isCollapsed, isToolCard, usesPaneChrome],
  )

  useEffect(() => {
    if (isToolCard || !isActive || isCollapsed) {
      return
    }

    const isPointerInsideTextarea = (
      textarea: HTMLTextAreaElement,
      clientX: number,
      clientY: number,
    ) => {
      const rect = textarea.getBoundingClientRect()
      return (
        clientX >= rect.left &&
        clientX <= rect.right &&
        clientY >= rect.top &&
        clientY <= rect.bottom
      )
    }

    const recoverComposerHoverRouting = (event: globalThis.PointerEvent) => {
      const textarea = textareaRef.current
      if (!textarea || !textarea.isConnected || event.buttons !== 0 || event.defaultPrevented) {
        return
      }

      if (!isPointerInsideTextarea(textarea, event.clientX, event.clientY)) {
        return
      }

      // The ignore list must not trust the stale event target alone: a
      // misrouted event can falsely name a long-lived menu/panel as target.
      // Skip only when layout confirms an ignored surface covers this point.
      if (
        shouldSkipComposerRescueForIgnoredSurface(
          shouldIgnoreComposerFocusRescueTarget(event.target),
          () => document.elementFromPoint(event.clientX, event.clientY),
          shouldIgnoreComposerFocusRescueTarget,
        )
      ) {
        return
      }

      if (canRetireTransparentComposerHoverBlocker(event.target, textarea)) {
        const blocker = event.target
        // A long-lived transparent layer above the composer can leave Chromium
        // routing hover/clicks to the stale layer instead of the textarea. Do not
        // focus on hover; only make that transparent stale layer non-interactive
        // so normal textarea hover and future clicks work again.
        //
        // Retire only when the layout engine itself reports this element at the
        // pointer position: a stale-routed event can name a far-away transparent
        // surface (another card's shell or tab panel) as target, and disabling
        // that real surface would kill the whole neighbor card's interaction.
        const hit = document.elementFromPoint(event.clientX, event.clientY)
        if (hit !== null && (hit === blocker || blocker.contains(hit))) {
          retireTransparentHoverBlockerTemporarily(blocker)
          return
        }
      }

      // The pointer is physically over the textarea but the event landed on an
      // unrelated (often opaque) element — e.g. the body or another card chunk —
      // while layout proves nothing covers this point. Rebuild the card's layer
      // tree so the next real hover/click resolves against fresh hit-test data.
      // No focus here: hover must never steal focus.
      const routing = classifyComposerPointerRouting(textarea, event)
      if (routing === 'misrouted-to-textarea' || routing === 'misrouted-to-composer') {
        repairStaleCardHitTest(textarea, lastHitTestRepairAtRef, card.id)
        return
      }

      // Target and layout agree on a non-composer element even though the
      // pointer sits on the textarea: that is the killed-card signature — a
      // stray inline pointer-events: none on this card's ancestors makes every
      // event fall through to the opaque pane background. Heal it in place.
      if (routing === 'unrelated' && healDisabledComposerAncestors(textarea)) {
        repairStaleCardHitTest(textarea, lastHitTestRepairAtRef, card.id)
      }
    }

    // Verify ladder for a press that directly hits the textarea (forensic dump
    // 07-05T14-58: native click-to-focus silently failed there). One pending
    // ladder at a time; a follow-up runs once after an exhaustion repair.
    let cancelTextareaPressVerify: (() => void) | null = null
    let cancelTextareaPressFollowUp: (() => void) | null = null
    const disarmTextareaPressVerify = () => {
      cancelTextareaPressVerify?.()
      cancelTextareaPressVerify = null
      cancelTextareaPressFollowUp?.()
      cancelTextareaPressFollowUp = null
    }

    const makeTextareaPressVerifyDeps = (withEscalation: boolean): ComposerFocusAttemptDeps => ({
      focusTextarea: () => {
        const textarea = textareaRef.current
        if (!textarea) {
          return false
        }
        textarea.focus({ preventScroll: true })
        return true
      },
      // Guard phase (dump 07-08T04-05): focus settles on the press, then gets
      // silently stolen (no blur fires on unmount/remount or disable), so the
      // ladder must keep watching after settling. Each reclaim is counted on
      // the shell for the forensics dump — >0 proves the silent-steal class.
      guardDelaysMs: composerFocusGuardDelaysMs,
      onGuardReclaim: () => {
        const shell = textareaRef.current?.closest('.card-shell')
        if (shell instanceof HTMLElement) {
          shell.dataset.composerFocusGuardReclaimCount = String(
            Number(shell.dataset.composerFocusGuardReclaimCount ?? '0') + 1,
          )
        }
      },
      isFocusSettled: () =>
        textareaRef.current !== null && document.activeElement === textareaRef.current,
      isFocusVacant: () => {
        const pane = textareaRef.current?.closest('.pane-view') ?? null
        return isComposerFocusEffectivelyVacant(
          document.activeElement,
          document.body,
          (element) => isReclaimableOwnPaneChrome(element, pane),
        )
      },
      requestFrame: (callback) => window.requestAnimationFrame(callback),
      cancelFrame: (handle) => window.cancelAnimationFrame(handle),
      schedule: (callback, delayMs) => window.setTimeout(callback, delayMs),
      cancel: (handle) => window.clearTimeout(handle),
      // 同一个盲区的第二条入口：按下时 textarea 还在（不然这条梯子不会武装），
      // 但验证期内 panel 被删掉就同样扑空。两条梯子共用一个探针。
      onMissingTextarea: () => {
        recordMissingComposerForForensics({ cardId: card.id })
        console.debug(
          '[composer-focus] press verification found no textarea on this active card',
        )
      },
      onExhausted: withEscalation
        ? () => {
            // Every focus() was issued on a press that named the textarea
            // itself and none landed: the strongest native-focus-failure
            // signal there is. Same escalation as the request ladder.
            const textarea = textareaRef.current
            if (!textarea) {
              return
            }
            const shell = textarea.closest('.card-shell')
            if (shell instanceof HTMLElement) {
              shell.dataset.composerFocusExhaustedCount = String(
                Number(shell.dataset.composerFocusExhaustedCount ?? '0') + 1,
              )
            }
            console.debug(
              '[composer-focus] textarea press verification exhausted with focus still vacant; escalating to a panel-level repair',
            )
            repairStaleCardHitTest(textarea, lastHitTestRepairAtRef, card.id, { escalateToPanel: true })
            cancelTextareaPressFollowUp?.()
            cancelTextareaPressFollowUp = startComposerFocusAttempt(
              makeTextareaPressVerifyDeps(false),
            )
          }
        : undefined,
    })

    const handleDocumentPointerDownCapture = (event: globalThis.PointerEvent) => {
      const textarea = textareaRef.current
      if (!textarea || !textarea.isConnected) {
        return
      }

      const composerScope = textarea.closest('.composer') ?? textarea
      const pressVerification = decideTextareaPressFocusVerification({
        pressInsideTextareaRect: isPointerInsideTextarea(textarea, event.clientX, event.clientY),
        targetIsTextarea: event.target === textarea,
        targetInsideComposer:
          event.target instanceof Node && composerScope.contains(event.target),
        isPrimaryButton: event.button === 0,
      })

      if (pressVerification === 'cancel') {
        // A press outside the composer rect is a deliberate departure — often
        // the start of a conversation-text drag-selection. The blur rescue
        // reads this stamp to avoid reclaiming focus over it, and any pending
        // press verification must disarm for the same reason: a late retry
        // would reclaim focus mid-drag. Recorded before the button gate so
        // non-left presses count too.
        lastPointerDownOutsideComposerAtRef.current = event.timeStamp
        disarmTextareaPressVerify()
        return
      }

      if (event.button !== 0) {
        return
      }

      // The ignore list must not trust the stale event target alone: a
      // misrouted event can falsely name a long-lived menu/panel as target.
      // Skip only when layout confirms an ignored surface covers this point.
      if (
        shouldSkipComposerRescueForIgnoredSurface(
          shouldIgnoreComposerFocusRescueTarget(event.target),
          () => document.elementFromPoint(event.clientX, event.clientY),
          shouldIgnoreComposerFocusRescueTarget,
        )
      ) {
        return
      }

      if (pressVerification === 'arm') {
        // Native focus handles the normal case — but the 07-05T14-58 forensic
        // dump proved this exact press can leave focus on <body> (target
        // correct, agree=true, every rescue counter 0). Arm the shared verify
        // ladder: it no-ops once native focus settles and yields the moment
        // any other real element takes focus.
        disarmTextareaPressVerify()
        cancelTextareaPressVerify = startComposerFocusAttempt(
          makeTextareaPressVerifyDeps(true),
        )
        return
      }

      const shouldRescueTransparentBlocker = isTransparentComposerFocusBlocker(event.target)
      // Stale-routed clicks can carry defaultPrevented from the wrong target's
      // handlers (e.g. a pane tab's drag setup), so rescue paths ignore it.
      const routing = shouldRescueTransparentBlocker
        ? 'unrelated'
        : classifyComposerPointerRouting(textarea, event)

      if (routing === 'misrouted-to-textarea' || routing === 'misrouted-to-composer') {
        repairStaleCardHitTest(textarea, lastHitTestRepairAtRef, card.id)
        // The click physically landed inside the textarea rect and only stale
        // routing sent it elsewhere; both misrouted flavors must restore focus
        // or the user's click is silently swallowed (investigation §3.2).
        requestAnimationFrame(() => textareaRef.current?.focus({ preventScroll: true }))
        return
      }

      if (shouldRescueTransparentBlocker) {
        requestAnimationFrame(() => textareaRef.current?.focus({ preventScroll: true }))
        return
      }

      // Killed-card signature: target and layout agree on a non-composer
      // element under the pointer because a stray inline pointer-events: none
      // on this card's ancestors lets clicks fall through to the pane
      // background (which also blurs the textarea). Heal the ancestors, then
      // focus only if the layout now resolves this point to the composer.
      if (routing === 'unrelated' && !shouldRescueTransparentBlocker) {
        if (!healDisabledComposerAncestors(textarea)) {
          markComposerRescueUnhandled(textarea, event)
          // Layout truth itself disagrees with what the user is clicking at —
          // the strongest stuck-pane signal there is (frozen frame / stale
          // paint, investigation §3.6). Rebuild the whole panel's layer tree
          // instead of returning silently (F9).
          repairStaleCardHitTest(textarea, lastHitTestRepairAtRef, card.id, { escalateToPanel: true })
          return
        }
        repairStaleCardHitTest(textarea, lastHitTestRepairAtRef, card.id)
        const healedHit = document.elementFromPoint(event.clientX, event.clientY)
        const scope = textarea.closest('.composer') ?? textarea
        if (healedHit !== null && scope.contains(healedHit)) {
          requestAnimationFrame(() => textareaRef.current?.focus({ preventScroll: true }))
        }
      }
    }

    document.addEventListener('pointermove', recoverComposerHoverRouting, true)
    document.addEventListener('pointerdown', handleDocumentPointerDownCapture, true)
    return () => {
      document.removeEventListener('pointermove', recoverComposerHoverRouting, true)
      document.removeEventListener('pointerdown', handleDocumentPointerDownCapture, true)
      disarmTextareaPressVerify()
    }
  }, [card.id, isActive, isCollapsed, isToolCard])

  useEffect(
    () => () => {
      for (const attachment of pendingAttachmentsRef.current) {
        if (attachment.kind === 'local') {
          URL.revokeObjectURL(attachment.previewUrl)
        }
      }
    },
    [],
  )

  useEffect(() => {
    if (!modelMenuOpen) return
    const handleClickOutside = (event: Event) => {
      const target = event.target as Node
      if (modelMenuRef.current?.contains(target) || modelDropdownRef.current?.contains(target)) return
      setModelMenuStyle(null)
      setModelMenuOpen(false)
    }
    const handleEscape = (event: Event) => {
      if ((event as globalThis.KeyboardEvent).key === 'Escape') {
        setModelMenuStyle(null)
        setModelMenuOpen(false)
      }
    }
    document.addEventListener('mousedown', handleClickOutside)
    document.addEventListener('keydown', handleEscape)
    return () => {
      document.removeEventListener('mousedown', handleClickOutside)
      document.removeEventListener('keydown', handleEscape)
    }
  }, [modelMenuOpen])

  const updateModelMenuPosition = useCallback(() => {
    const anchor = modelMenuRef.current
    const dropdown = modelDropdownRef.current

    if (!anchor || !dropdown) {
      return
    }

    const anchorRect = anchor.getBoundingClientRect()
    const dropdownRect = dropdown.getBoundingClientRect()
    const containerRect =
      anchor.closest('.pane-content')?.getBoundingClientRect() ??
      anchor.closest('.card-shell')?.getBoundingClientRect()
    const edgeInset = 8
    const gap = anchor.classList.contains('is-composer-anchor') ? 6 : 4
    const preferAbove = anchor.classList.contains('is-composer-anchor')
    const minLeft = Math.max(edgeInset, containerRect?.left ?? edgeInset)
    const maxRight = Math.min(
      window.innerWidth - edgeInset,
      containerRect?.right ?? window.innerWidth - edgeInset,
    )
    const maxWidth = Math.max(anchorRect.width, maxRight - minLeft)
    const nextWidth = Math.min(dropdownRect.width, maxWidth)
    const nextLeft = Math.min(
      Math.max(anchorRect.left, minLeft),
      Math.max(minLeft, maxRight - nextWidth),
    )
    const minTop = Math.max(edgeInset, containerRect?.top ?? edgeInset)
    const maxBottom = Math.min(
      window.innerHeight - edgeInset,
      containerRect?.bottom ?? window.innerHeight - edgeInset,
    )
    const availableAbove = Math.max(0, anchorRect.top - gap - minTop)
    const availableBelow = Math.max(0, maxBottom - (anchorRect.bottom + gap))
    const fitsAbove = dropdownRect.height <= availableAbove
    const fitsBelow = dropdownRect.height <= availableBelow
    const placeAbove =
      preferAbove
        ? fitsAbove || (!fitsBelow && availableAbove >= availableBelow)
        : fitsBelow ? false : fitsAbove ? true : availableAbove > availableBelow
    const maxHeight = Math.max(0, placeAbove ? availableAbove : availableBelow)
    const nextHeight = Math.min(dropdownRect.height, maxHeight)
    const rawTop = placeAbove
      ? anchorRect.top - gap - nextHeight
      : anchorRect.bottom + gap
    const nextTop = Math.min(
      Math.max(rawTop, minTop),
      Math.max(minTop, maxBottom - nextHeight),
    )
    const nextStyle = {
      top: nextTop,
      left: nextLeft,
      minWidth: anchorRect.width,
      maxWidth,
      maxHeight,
    }

    setModelMenuStyle((current) =>
      current &&
      Math.abs(current.top - nextStyle.top) < 0.5 &&
      Math.abs(current.left - nextStyle.left) < 0.5 &&
      Math.abs(current.minWidth - nextStyle.minWidth) < 0.5 &&
      Math.abs(current.maxWidth - nextStyle.maxWidth) < 0.5 &&
      Math.abs(current.maxHeight - nextStyle.maxHeight) < 0.5
        ? current
        : nextStyle,
    )
  }, [])

  useLayoutEffect(() => {
    if (!modelMenuOpen) return

    updateModelMenuPosition()
    const frame = window.requestAnimationFrame(() => updateModelMenuPosition())
    const handleLayout = () => updateModelMenuPosition()

    window.addEventListener('resize', handleLayout)
    window.addEventListener('scroll', handleLayout, true)

    return () => {
      window.cancelAnimationFrame(frame)
      window.removeEventListener('resize', handleLayout)
      window.removeEventListener('scroll', handleLayout, true)
    }
  }, [modelMenuOpen, updateModelMenuPosition])

  useEffect(() => {
    if (!settingsMenuOpen) return
    const handleClickOutside = (event: Event) => {
      const target = event.target as Node
      if (settingsMenuRef.current?.contains(target) || settingsDropdownRef.current?.contains(target)) return
      setSettingsMenuStyle(null)
      setSettingsMenuOpen(false)
    }
    const handleEscape = (event: Event) => {
      if ((event as globalThis.KeyboardEvent).key === 'Escape') {
        setSettingsMenuStyle(null)
        setSettingsMenuOpen(false)
      }
    }
    document.addEventListener('mousedown', handleClickOutside)
    document.addEventListener('keydown', handleEscape)
    return () => {
      document.removeEventListener('mousedown', handleClickOutside)
      document.removeEventListener('keydown', handleEscape)
    }
  }, [settingsMenuOpen])

  useEffect(() => {
    if (!isActive || isToolCard) return
    const openSetting = (event: Event) => {
      const request = (event as CustomEvent<SessionSettingRequest>).detail
      if (request.cardId !== card.id) return
      pendingSettingFocus.current = request.setting
      setSettingsMenuStyle(null)
      setSettingsMenuOpen(true)
    }
    window.addEventListener(openSessionSettingEvent, openSetting)
    return () => window.removeEventListener(openSessionSettingEvent, openSetting)
  }, [card.id, isActive, isToolCard])

  // 菜单先以 visibility:hidden 测量，定位后才能聚焦。不能模拟点击，碰思考档位会开启思考。
  useLayoutEffect(() => {
    const target = pendingSettingFocus.current
    if (!target || !settingsMenuOpen || !settingsMenuStyle) return
    pendingSettingFocus.current = null
    const selectors: Record<SessionSetting, string> = {
      fast: '.session-fast-select',
      reply: '.session-reply-select',
      'reasoning-defaults': '[data-setting="reasoning-defaults"]',
      admin: '.composer-admin-access-row input',
      'repeat-loop': '.repeat-loop-settings-row input',
      'wake-timer': '.composer-wake-timer-module input[type="checkbox"]',
      'auto-urge': '[data-setting="auto-urge"]',
    }
    settingsDropdownRef.current?.querySelector<HTMLElement>(selectors[target])?.focus()
  }, [settingsMenuOpen, settingsMenuStyle])

  const updateSettingsMenuPosition = useCallback(() => {
    const anchor = settingsMenuRef.current
    const dropdown = settingsDropdownRef.current

    if (!anchor || !dropdown) {
      return
    }

    const anchorRect = anchor.getBoundingClientRect()
    const dropdownRect = dropdown.getBoundingClientRect()
    const cardRect = anchor.closest('.card-shell')?.getBoundingClientRect()
    const edgeInset = 8
    const gap = 6
    // In a narrow right pane the menu's CSS minimum wins over max-width, pushing
    // controls off screen. Use the viewport only when the pane cannot fit that minimum.
    const cardLeft = Math.max(edgeInset, cardRect?.left ?? edgeInset)
    const cardRight = Math.min(window.innerWidth - edgeInset, cardRect?.right ?? window.innerWidth - edgeInset)
    const fitsCard = cardRight - cardLeft >= Number.parseFloat(getComputedStyle(dropdown).minWidth)
    const minLeft = fitsCard ? cardLeft : edgeInset
    const maxRight = fitsCard ? cardRight : window.innerWidth - edgeInset
    const maxWidth = Math.max(0, maxRight - minLeft)
    const nextWidth = Math.min(dropdownRect.width, maxWidth)
    const rawLeft = anchorRect.right - nextWidth
    const nextLeft = Math.min(Math.max(rawLeft, minLeft), Math.max(minLeft, maxRight - nextWidth))
    const maxBottom = Math.min(window.innerHeight - edgeInset, anchorRect.top - gap)
    const cardTop = Math.max(edgeInset, cardRect?.top ?? edgeInset)
    const minTop = maxBottom - cardTop >= anchorRect.height ? cardTop : edgeInset
    const maxHeight = Math.max(0, maxBottom - minTop)
    const nextHeight = Math.min(dropdownRect.height, maxHeight)
    const nextTop = maxBottom - nextHeight
    const nextStyle = {
      top: nextTop,
      left: nextLeft,
      maxWidth,
      maxHeight,
    }

    setSettingsMenuStyle((current) =>
      current &&
      Math.abs(current.top - nextStyle.top) < 0.5 &&
      Math.abs(current.left - nextStyle.left) < 0.5 &&
      Math.abs(current.maxWidth - nextStyle.maxWidth) < 0.5 &&
      Math.abs(current.maxHeight - nextStyle.maxHeight) < 0.5
        ? current
        : nextStyle,
    )
  }, [])

  useLayoutEffect(() => {
    if (!settingsMenuOpen) return

    updateSettingsMenuPosition()
    const frame = window.requestAnimationFrame(() => updateSettingsMenuPosition())
    const handleLayout = () => updateSettingsMenuPosition()
    const resizeObserver = typeof ResizeObserver === 'undefined'
      ? null
      : new ResizeObserver(handleLayout)

    if (resizeObserver) {
      const anchor = settingsMenuRef.current
      const dropdown = settingsDropdownRef.current
      if (anchor) resizeObserver.observe(anchor)
      if (dropdown) resizeObserver.observe(dropdown)
      const cardShell = anchor?.closest('.card-shell')
      if (cardShell instanceof HTMLElement) resizeObserver.observe(cardShell)
    }

    window.addEventListener('resize', handleLayout)
    window.addEventListener('scroll', handleLayout, true)

    return () => {
      window.cancelAnimationFrame(frame)
      resizeObserver?.disconnect()
      window.removeEventListener('resize', handleLayout)
      window.removeEventListener('scroll', handleLayout, true)
    }
  }, [
    autoUrgeEnabled,
    autoUrgeProfiles.length,
    card.provider,
    card.wakeTimerActive,
    hasWakeTimerBatch,
    language,
    settingsMenuOpen,
    updateSettingsMenuPosition,
    wakeTimerEnabled,
    wakeTimerMode,
  ])

  useLayoutEffect(() => {
    const list = messageListRef.current
    if (!list || suspendPaneRuntimeEffects || isToolCard) return

    // 2026-12-31：wheel 到原生 scroll 之间一次输出可把正文下推 522px。
    // 提前暂停跟随，位移仍交给浏览器，避免重复滚动（Known Pitfalls 588）。
    const pauseFollowing = (event: WheelEvent) => {
      if (event.defaultPrevented || event.ctrlKey || event.shiftKey ||
          event.deltaY >= 0 || Math.abs(event.deltaX) > -event.deltaY || list.scrollTop <= 0) return
      for (const target of event.composedPath()) {
        if (target === list) break
        if (target instanceof HTMLElement && canConsumeVerticalWheel(target, event.deltaY)) return
      }
      shouldAutoScrollRef.current = false
      if (!reading) setReadingAnchor(readingCandidate.current)
    }
    list.addEventListener('wheel', pauseFollowing, { passive: true })
    return () => list.removeEventListener('wheel', pauseFollowing)
  }, [card.id, isToolCard, reading, suspendPaneRuntimeEffects])

  const applyObservedFollow = useCallback((follow: boolean) => {
    if (follow === shouldAutoScrollRef.current) return
    shouldAutoScrollRef.current = follow
    setReadingAnchor(follow ? null : readingCandidate.current)
  }, [])

  const syncAutoScrollPreference = useCallback(() => {
    if (suspendPaneRuntimeEffects) {
      return
    }

    const node = messageListRef.current
    if (!node) {
      return
    }

    if (programmaticScrollGuardRef.current) {
      const next = getAutoScrollStateDuringProgrammaticScroll(
        programmaticScrollIntentRef.current,
        node.scrollTop,
        shouldAutoScrollRef.current,
        undefined,
        Math.max(0, node.scrollHeight - node.clientHeight),
      )

      applyObservedFollow(next.shouldAutoScroll)
      lastScrollTopRef.current = next.lastScrollTop
      lastMessageListMetricsRef.current = {
        scrollHeight: node.scrollHeight,
        clientHeight: node.clientHeight,
      }

      if (next.interrupted) {
        programmaticScrollGuardRef.current = false
        programmaticScrollIntentRef.current = null
        if (programmaticScrollGuardFrameRef.current !== null) {
          window.cancelAnimationFrame(programmaticScrollGuardFrameRef.current)
          programmaticScrollGuardFrameRef.current = null
        }
      }

      return
    }

    const currentMetrics = {
      scrollTop: node.scrollTop,
      scrollHeight: node.scrollHeight,
      clientHeight: node.clientHeight,
    }
    const next = getAutoScrollStateAfterObservedScroll({
      previousScrollTop: lastScrollTopRef.current,
      currentMetrics,
      previousMetrics: lastMessageListMetricsRef.current,
      previousShouldAutoScroll: shouldAutoScrollRef.current,
      isVisible:
        (typeof document === 'undefined' || document.visibilityState === 'visible') &&
        node.isConnected &&
        node.getClientRects().length > 0 &&
        node.clientHeight > programmaticScrollInterruptTolerancePx,
    })
    if (next.ignored) {
      return
    }
    restoredAnchorLockedCardIdRef.current = null
    pendingRestoredAnchorScrollTopRef.current = null
    if (restoredScrollSpacerPx > 0) {
      setRestoredScrollSpacerPx(0)
    }
    lastScrollTopRef.current = next.lastScrollTop
    applyObservedFollow(next.shouldAutoScroll)
    lastMessageListMetricsRef.current = {
      scrollHeight: node.scrollHeight,
      clientHeight: node.clientHeight,
    }
  }, [applyObservedFollow, restoredScrollSpacerPx, suspendPaneRuntimeEffects])

  const scrollMessageListTo = useCallback((targetScrollTop: number, behavior: ScrollBehavior = 'instant') => {
    const el = messageListRef.current
    if (!el) {
      return
    }

    const maxScrollTop = getProgrammaticBottomScrollTarget({
      scrollHeight: el.scrollHeight,
      clientHeight: el.clientHeight,
    })
    const nextScrollTop = Math.min(Math.max(targetScrollTop, 0), maxScrollTop)

    programmaticScrollGuardRef.current = true
    programmaticScrollIntentRef.current = {
      behavior,
      startScrollTop: el.scrollTop,
      targetScrollTop: nextScrollTop,
    }
    if (programmaticScrollGuardFrameRef.current !== null) {
      window.cancelAnimationFrame(programmaticScrollGuardFrameRef.current)
    }
    programmaticScrollGuardFrameRef.current = window.requestAnimationFrame(() => {
      programmaticScrollGuardFrameRef.current = null
      programmaticScrollGuardRef.current = false
      programmaticScrollIntentRef.current = null
    })

    lastScrollTopRef.current = nextScrollTop
    lastMessageListMetricsRef.current = {
      scrollHeight: el.scrollHeight,
      clientHeight: el.clientHeight,
    }
    el.scrollTo({
      top: nextScrollTop,
      behavior,
    })
  }, [])

  const scrollMessageListToBottom = useCallback((behavior: ScrollBehavior = 'instant') => {
    restoredAnchorLockedCardIdRef.current = null
    pendingRestoredAnchorScrollTopRef.current = null
    if (restoredScrollSpacerPx > 0) {
      setRestoredScrollSpacerPx(0)
    }
    applyObservedFollow(true)

    const el = messageListRef.current
    if (!el) {
      return
    }

    scrollMessageListTo(
      getProgrammaticBottomScrollTarget({
        scrollHeight: el.scrollHeight,
        clientHeight: el.clientHeight,
      }),
      behavior,
    )
  }, [applyObservedFollow, restoredScrollSpacerPx, scrollMessageListTo])

  const keepMessageListPinnedToBottom = useCallback(function keepPinnedToBottom(
    behavior: ScrollBehavior,
    remainingFrames = 6,
  ) {
    scrollMessageListToBottom(behavior)

    if (remainingFrames <= 0) {
      return
    }

    autoScrollFrameRef.current = window.requestAnimationFrame(() => {
      autoScrollFrameRef.current = null

      const el = messageListRef.current
      if (!el || !shouldAutoScrollRef.current) {
        return
      }

      if (Math.abs(el.scrollTop - lastScrollTopRef.current) > programmaticScrollInterruptTolerancePx) {
        shouldAutoScrollRef.current = false
        lastScrollTopRef.current = el.scrollTop
        return
      }

      if (
        getDistanceToBottom({
          scrollTop: el.scrollTop,
          scrollHeight: el.scrollHeight,
          clientHeight: el.clientHeight,
        }) <= 1
      ) {
        return
      }

      keepPinnedToBottom('instant', remainingFrames - 1)
    })
  }, [scrollMessageListToBottom])

  const jumpToStickyMessageSource = useCallback((targetScrollTop: number) => {
    restoredAnchorLockedCardIdRef.current = null
    pendingRestoredAnchorScrollTopRef.current = null
    if (restoredScrollSpacerPx > 0) {
      setRestoredScrollSpacerPx(0)
    }
    shouldAutoScrollRef.current = false
    scrollMessageListTo(targetScrollTop, 'smooth')
  }, [restoredScrollSpacerPx, scrollMessageListTo])

  const renderableMessagesRef = useRef<RenderableMessage[]>([])
  const bootstrapRestoredMessageListScroll = useCallback(() => {
    const messageList = messageListRef.current
    const restoredAnchor = getRestoredStickyUserAnchor(renderableMessagesRef.current)

    if (
      card.status !== 'streaming' &&
      messageList &&
      restoredAnchor
    ) {
      const renderableEntries = Array.from(
        messageList.querySelectorAll<HTMLElement>('[data-renderable-id]'),
      )
      const stickyEntry = renderableEntries.find(
        (entry) => entry.dataset.renderableId === restoredAnchor.stickyMessageId,
      )
      const anchorEntry = renderableEntries.find(
        (entry) => entry.dataset.renderableId === restoredAnchor.anchorEntryId,
      )

      if (stickyEntry && anchorEntry) {
        const messageListRect = messageList.getBoundingClientRect()
        const currentScrollTop = messageList.scrollTop
        const anchorScrollTop =
          anchorEntry.getBoundingClientRect().top - messageListRect.top + currentScrollTop
        const scrollPlan = getRestoredMessageListScrollPlan({
          scrollHeight: messageList.scrollHeight,
          clientHeight: messageList.clientHeight,
          anchorScrollTop,
        })

        if (scrollPlan.mode === 'anchor') {
          restoredAnchorLockedCardIdRef.current = card.id
          shouldAutoScrollRef.current = false
          pendingRestoredAnchorScrollTopRef.current = scrollPlan.scrollTop
          if (scrollPlan.bottomSpacerPx !== restoredScrollSpacerPx) {
            setRestoredScrollSpacerPx(scrollPlan.bottomSpacerPx)
          } else {
            pendingRestoredAnchorScrollTopRef.current = null
            scrollMessageListTo(scrollPlan.scrollTop, 'instant')
          }
          return
        }
      }
    }

    restoredAnchorLockedCardIdRef.current = null
    pendingRestoredAnchorScrollTopRef.current = null
    if (restoredScrollSpacerPx > 0) {
      setRestoredScrollSpacerPx(0)
    }
    shouldAutoScrollRef.current = true
    keepMessageListPinnedToBottom('instant', 0)
  }, [
    card.id,
    card.status,
    keepMessageListPinnedToBottom,
    restoredScrollSpacerPx,
    scrollMessageListTo,
  ])

  useLayoutEffect(() => {
    if (suspendPaneRuntimeEffects) {
      return
    }

    if (!isRestored || restoredScrollBootstrapCardIdRef.current === card.id) {
      return
    }

    restoredScrollBootstrapCardIdRef.current = card.id
    bootstrapRestoredMessageListScroll()
  }, [bootstrapRestoredMessageListScroll, card.id, isRestored, suspendPaneRuntimeEffects])

  useLayoutEffect(() => {
    if (suspendPaneRuntimeEffects) {
      return
    }

    const pendingRestoredAnchorScrollTop = pendingRestoredAnchorScrollTopRef.current
    if (pendingRestoredAnchorScrollTop === null) {
      return
    }

    const messageList = messageListRef.current
    if (!messageList) {
      return
    }

    const maxScrollTop = getProgrammaticBottomScrollTarget({
      scrollHeight: messageList.scrollHeight,
      clientHeight: messageList.clientHeight,
    })

    if (maxScrollTop + programmaticScrollInterruptTolerancePx < pendingRestoredAnchorScrollTop) {
      return
    }

    pendingRestoredAnchorScrollTopRef.current = null
    scrollMessageListTo(pendingRestoredAnchorScrollTop, 'instant')
  }, [card.id, restoredScrollSpacerPx, scrollMessageListTo, suspendPaneRuntimeEffects])

  useLayoutEffect(() => {
    if (autoScrollFrameRef.current !== null) {
      window.cancelAnimationFrame(autoScrollFrameRef.current)
      autoScrollFrameRef.current = null
    }

    if (suspendPaneRuntimeEffects) {
      return
    }

    if (!isRestored && card.status !== 'streaming' && card.messages.length > 0 && lastScrollTopRef.current <= 1) {
      return
    }

    const el = messageListRef.current
    const currentMetrics = el
      ? {
          scrollTop: el.scrollTop,
          scrollHeight: el.scrollHeight,
          clientHeight: el.clientHeight,
        }
      : null
    const observedScroll =
      el &&
      currentMetrics &&
      getAutoScrollStateAfterObservedScroll({
        previousScrollTop: lastScrollTopRef.current,
        currentMetrics,
        previousMetrics: lastMessageListMetricsRef.current,
        previousShouldAutoScroll: shouldAutoScrollRef.current,
        isVisible:
          (typeof document === 'undefined' || document.visibilityState === 'visible') &&
          el.isConnected &&
          el.getClientRects().length > 0 &&
          el.clientHeight > programmaticScrollInterruptTolerancePx,
      })

    if (observedScroll?.ignored) {
      return
    }

    const externalScrollOverride =
      el && Math.abs(el.scrollTop - lastScrollTopRef.current) > programmaticScrollInterruptTolerancePx

    if (externalScrollOverride && observedScroll) {
      applyObservedFollow(observedScroll.shouldAutoScroll)
      lastScrollTopRef.current = el.scrollTop
      lastMessageListMetricsRef.current = {
        scrollHeight: el.scrollHeight,
        clientHeight: el.clientHeight,
      }
      return
    }

    if (shouldAutoScrollRef.current) {
      // Instant scroll avoids smooth-scroll intermediate positions from being
      // misread as a user escape during streaming completion and tool-group
      // collapse reflows.
      keepMessageListPinnedToBottom('instant', card.status === 'streaming' ? 6 : 0)
    }
  }, [applyObservedFollow, card.id, card.messages, card.status, collapsedGroups, reading, keepMessageListPinnedToBottom, isRestored, suspendPaneRuntimeEffects])

  useEffect(() => () => {
    if (autoScrollFrameRef.current !== null) {
      window.cancelAnimationFrame(autoScrollFrameRef.current)
      autoScrollFrameRef.current = null
    }
    if (programmaticScrollGuardFrameRef.current !== null) {
      window.cancelAnimationFrame(programmaticScrollGuardFrameRef.current)
      programmaticScrollGuardFrameRef.current = null
    }
    programmaticScrollGuardRef.current = false
    programmaticScrollIntentRef.current = null
  }, [])

  // Re-pin to the bottom when async content growth (late image/code-highlight/
  // mermaid layout, visibility-change flushes) expands the list after the
  // React-driven auto-scroll loop has already exited. Without this observer
  // the user returns to a tab that is "almost but not quite" at the bottom
  // and has to nudge it by hand.
  const scrollMessageListToBottomRef = useRef(scrollMessageListToBottom)
  useEffect(() => {
    scrollMessageListToBottomRef.current = scrollMessageListToBottom
  }, [scrollMessageListToBottom])

  useEffect(() => {
    if (suspendPaneRuntimeEffects) {
      return
    }

    const node = messageListRef.current
    if (!node || typeof ResizeObserver === 'undefined') {
      return
    }

    lastMessageListMetricsRef.current = {
      scrollHeight: node.scrollHeight,
      clientHeight: node.clientHeight,
    }

    let previousScrollHeight = node.scrollHeight
    let previousBottomScrollTop = getProgrammaticBottomScrollTarget({
      scrollHeight: node.scrollHeight,
      clientHeight: node.clientHeight,
    })

    const observer = new ResizeObserver(() => {
      const el = messageListRef.current
      if (!el) {
        return
      }

      if (el.scrollHeight === previousScrollHeight) {
        return
      }
      lastMessageListMetricsRef.current = {
        scrollHeight: el.scrollHeight,
        clientHeight: el.clientHeight,
      }

      const metrics = {
        scrollTop: el.scrollTop,
        scrollHeight: el.scrollHeight,
        clientHeight: el.clientHeight,
      }

      if (
        shouldPinToBottomAfterContentGrowth({
          previousBottomScrollTop,
          currentMetrics: metrics,
          wasPinned: shouldAutoScrollRef.current,
        })
      ) {
        scrollMessageListToBottomRef.current('instant')
      }

      previousScrollHeight = el.scrollHeight
      previousBottomScrollTop = getProgrammaticBottomScrollTarget(metrics)
    })

    observer.observe(node)

    return () => {
      observer.disconnect()
    }
  }, [card.id, suspendPaneRuntimeEffects])

  const deferredSlashDraft = useDeferredValue(slashDraft)
  const slashQuery = useMemo(() => getSlashCompletionQuery(deferredSlashDraft), [deferredSlashDraft])
  const loadRemoteSlashCommands = shouldLoadRemoteSlashCommands({
    isToolCard,
    hasWorkspacePath,
    slashCommandsEnabled,
  })

  useEffect(() => {
    if (!loadRemoteSlashCommands) {
      slashCommandsLoadKeyRef.current = null
      return
    }

    const request = {
      provider: card.provider,
      workspacePath: workspacePath.trim(),
      language,
      crossProviderSkillReuseEnabled,
    }
    const loadKey = getSlashCommandsLoadKey(request)
    if (!shouldStartSlashCommandsLoad(slashCommandsLoadKeyRef.current, loadKey)) {
      return
    }

    slashCommandsLoadKeyRef.current = loadKey
    let cancelled = false
    setSlashCommandsStatus(resolveSlashCommandsStatusAfterLoadStart)

    void fetchSlashCommands(request)
      .then((commands) => {
        if (cancelled || slashCommandsLoadKeyRef.current !== loadKey) {
          return
        }

        setRemoteSlashCommands((current) => {
          const nextCommands = resolveRemoteSlashCommands(commands, localSlashCommandsRef.current)
          return areSlashCommandListsEqual(current, nextCommands) ? current : nextCommands
        })
        setSlashCommandsStatus((current) => current === 'ready' ? current : 'ready')
      })
      .catch(() => {
        if (cancelled || slashCommandsLoadKeyRef.current !== loadKey) {
          return
        }

        setRemoteSlashCommands((current) =>
          areSlashCommandListsEqual(current, localSlashCommandsRef.current)
            ? current
            : localSlashCommandsRef.current,
        )
        setSlashCommandsStatus((current) => current === 'error' ? current : 'error')
      })

    return () => {
      cancelled = true
      slashCommandsLoadKeyRef.current = resolveSlashCommandsLoadKeyAfterCancel(
        slashCommandsLoadKeyRef.current,
        loadKey,
      )
    }
  }, [
    card.provider,
    crossProviderSkillReuseEnabled,
    language,
    loadRemoteSlashCommands,
    workspacePath,
  ])

  const slashCommands = loadRemoteSlashCommands ? remoteSlashCommands : localSlashCommands
  const effectiveSlashCommandsStatus =
    loadRemoteSlashCommands ? slashCommandsStatus : 'ready'

  // 技能调用卡要能点开看 SKILL.md：slash 命令表里每条 skill 都带服务端发现的绝对路径。
  // 单独 memo 成稳定引用，免得流式 token 刷新把整批工具组卡重渲染拖下水。
  const skillPaths = useMemo<SkillFilePathLookup>(() => {
    const lookup: Record<string, string> = Object.create(null)
    for (const command of slashCommands) {
      if (command.source !== 'skill' || !command.skillPath) continue
      const key = command.name.trim().toLowerCase()
      if (key && !(key in lookup)) lookup[key] = command.skillPath
    }
    return lookup
  }, [slashCommands])

  useEffect(() => {
    setSlashMenuDismissed(resolveSlashMenuDismissedAfterQueryChange)
  }, [slashQuery])

  const filteredSlashCommands = useMemo(() => {
    if (slashQuery === null) {
      return []
    }

    const commands = !card.agentEngine && card.provider === 'codex' && card.model === 'gpt-6.3-astra'
      ? [...slashCommands.filter(command => command.name !== 'persistent'), {
          name: 'persistent',
          description: language === 'en' ? 'Run this task in long-running mode (may use more quota)' : '本次用长任务模式执行，可能消耗更多额度',
          source: 'app' as const,
        }]
      : slashCommands
    return filterSlashCommands(commands, slashQuery)
  }, [card.agentEngine, card.model, card.provider, language, slashCommands, slashQuery])
  const activeSlashIndex =
    filteredSlashCommands.length === 0
      ? 0
      : Math.min(selectedSlashIndex, filteredSlashCommands.length - 1)

  const hasPendingAttachments = pendingAttachments.length > 0
  const composerNotice = useMemo(() => {
    if (composerError) {
      return {
        tone: 'error' as const,
        message: composerError,
      }
    }

    if (hasPendingAttachments && !providerCanSendImages) {
      return {
        tone: 'info' as const,
        message: text.imageAttachmentsRequireCodex,
      }
    }

    return null
  }, [composerError, hasPendingAttachments, providerCanSendImages, text])
  const localSlashDraft = !hasPendingAttachments && isLocalSlashCommandInput(slashDraft)
  // An empty draft normally disables Send. On a chat card that already has a
  // conversation (AI finished or the run was interrupted), an empty send means
  // "continue from here", so allow it.
  const canContinueEmpty = !isToolCard && canSendEmptyContinuation(card)
  const sendDisabled =
    (!draftHasText && !hasPendingAttachments && !canContinueEmpty) ||
    (hasPendingAttachments && !providerCanSendImages) ||
    (!localSlashDraft && !workspacePath.trim()) ||
    (!localSlashDraft && showWakeNotice && wakeTimerLeftUnavailable)

  // Mirror the uploaded subset of pending attachments into the persisted card
  // draft so pasted images survive a ChatCard unmount (pane tab switch, restart).
  const persistDraftAttachments = (next: readonly PendingAttachment[]) => {
    const persisted = collectPersistedDraftAttachments(next)
    if (!sameImageAttachmentLists(persisted, card.draftAttachments ?? [])) {
      onPatchCard({ draftAttachments: persisted })
    }
  }
  const persistDraftAttachmentsRef = useRef(persistDraftAttachments)
  persistDraftAttachmentsRef.current = persistDraftAttachments

  const promotePendingAttachmentUpload = async (entry: PendingAttachment) => {
    if (entry.kind !== 'local') return
    let uploaded: ImageAttachment
    try {
      uploaded = await uploadPendingImage(entry)
    } catch {
      // Keep the local entry; submit retries the upload and surfaces the error.
      return
    }
    const { next, replaced } = promoteDraftAttachment(
      pendingAttachmentsRef.current,
      entry.id,
      uploaded,
      getImageAttachmentUrl(uploaded.id),
    )
    if (!replaced) return
    if (replaced.kind === 'local') {
      URL.revokeObjectURL(replaced.previewUrl)
    }
    applyPendingAttachments(next)
    persistDraftAttachmentsRef.current(next)
  }

  const removePendingAttachment = (attachmentId: string) => {
    const current = pendingAttachmentsRef.current
    const match = current.find((attachment) => attachment.id === attachmentId)

    if (match) {
      URL.revokeObjectURL(match.previewUrl)
    }

    const next = current.filter((attachment) => attachment.id !== attachmentId)
    applyPendingAttachments(next)
    persistDraftAttachments(next)
    setComposerAttachmentPreview((preview) =>
      preview?.attachment.id === attachmentId ? null : preview,
    )
  }

  const handleMessageListCopy = useCallback(async (event: globalThis.ClipboardEvent) => {
    const selection = window.getSelection()
    if (!selection || selection.isCollapsed) return

    const range = selection.getRangeAt(0)
    const fragment = range.cloneContents()
    const images = fragment.querySelectorAll('img')
    if (images.length === 0) return

    event.preventDefault()

    const plainText = selection.toString()

    await Promise.all(
      Array.from(images).map(async (img) => {
        try {
          const response = await fetch(img.src)
          const blob = await response.blob()
          const reader = new FileReader()
          const dataUrl = await new Promise<string>((resolve) => {
            reader.onloadend = () => resolve(reader.result as string)
            reader.readAsDataURL(blob)
          })
          img.src = dataUrl
        } catch {
          // keep original src if fetch fails
        }
      }),
    )

    const wrapper = document.createElement('div')
    wrapper.appendChild(fragment)
    const htmlContent = wrapper.innerHTML

    try {
      await navigator.clipboard.write([
        new ClipboardItem({
          'text/html': new Blob([htmlContent], { type: 'text/html' }),
          'text/plain': new Blob([plainText], { type: 'text/plain' }),
        }),
      ])
    } catch {
      await navigator.clipboard.writeText(plainText)
    }
  }, [])

  useEffect(() => {
    const el = messageListRef.current
    if (!el) return

    const listener = (event: globalThis.ClipboardEvent) => {
      void handleMessageListCopy(event)
    }

    el.addEventListener('copy', listener)
    return () => el.removeEventListener('copy', listener)
  }, [handleMessageListCopy])

  const handlePaste = (event: ClipboardEvent<HTMLTextAreaElement>) => {
    const html = event.clipboardData.getData('text/html')
    const pastedText = getPastedClipboardText(event.clipboardData.getData('text/plain'), html)
    const insertPastedText = () => {
      if (!pastedText) return
      const textarea = textareaRef.current
      const currentValue = textarea?.value ?? draftValueRef.current
      const { value, caret } = insertTextAtSelection(
        currentValue,
        textarea?.selectionStart ?? currentValue.length,
        textarea?.selectionEnd ?? currentValue.length,
        pastedText,
      )
      if (textarea) {
        textarea.value = value
        textarea.setSelectionRange(caret, caret)
      }
      syncLocalDraft(value)
    }

    const copiedAttachments = parseImageAttachmentsFromClipboardHtml(html)
    const htmlImageSources = collectPastedImageSources(html)
    if (copiedAttachments.length > 0) {
      event.preventDefault()
      setComposerError(null)
      // 症状：复制带图消息/表格时，旧分支只复用图片附件，文字会被直接吞掉。
      // 根因（2026-10-08）：附件元数据与 text/plain、text/html 是同一份剪贴板的并行格式。
      // 决策：先插入纯文本/TSV，再复用内部附件，保持 textarea 的中文输入、撤销和光标稳定。
      // 便签的「复制图片」把 text/plain 写成文件名只是给外部应用兜底，粘回聊天框不该多出一行文件名。
      const copiedFileNames = new Set(copiedAttachments.map((attachment) => attachment.fileName.trim()))
      if (!copiedFileNames.has(pastedText.trim())) insertPastedText()
      const next = mergeUploadedDraftAttachments(pendingAttachmentsRef.current, copiedAttachments)
      applyPendingAttachments(next)
      persistDraftAttachments(next)
      return
    }

    const fileItems = Array.from(event.clipboardData.items).filter((item) => item.kind === 'file')
    const imageFiles = fileItems
      .filter((item) => supportedImageMimeTypes.has(item.type))
      .map((item) => item.getAsFile())
      .filter((file): file is File => file !== null)
    const pathCandidateFiles = fileItems
      .filter((item) => !supportedImageMimeTypes.has(item.type))
      .map((item) => item.getAsFile())
      .filter((file): file is File => file !== null)

    if (htmlImageSources.length > 0) {
      event.preventDefault()
      insertPastedText()
      setComposerError(null)
      // 症状：浏览器里右键「复制图片」粘进来会出现两张一样的缩略图。
      // 根因：同一张图在剪贴板里既有原生 image File 又有 <img src>，两条通道各消费一次。
      // 决策：原生图片够数就只用原生；HTML 图片更多时（表格带多图）改取抓回来的那批，
      //   抓回的比原生还少（跨域/登录失败）就退回原生；非图片文件路径始终保留。
      if (imageFiles.length >= htmlImageSources.length) {
        ingestExternalFiles(imageFiles, pathCandidateFiles)
        return
      }
      ingestExternalFiles([], pathCandidateFiles)
      void fetchPastedImageFiles(htmlImageSources).then((fetchedFiles) => {
        ingestExternalFiles(fetchedFiles.length >= imageFiles.length ? fetchedFiles : imageFiles, [])
      })
      return
    }

    if (ingestExternalFiles(imageFiles, pathCandidateFiles)) event.preventDefault()
  }
  // Paste and OS file drop share one landing path (SPEC composer-drop-file-path):
  // raster images become attachments, everything else lands as a quoted absolute
  // path at the caret. Returns whether anything was consumed so the caller can
  // decide about preventDefault.
  const ingestExternalFiles = (imageFiles: File[], pathCandidateFiles: File[]): boolean => {
    if (card.provider === 'codex' && card.model === 'gpt-6.3-astra') {
      const audio = pathCandidateFiles.filter(file => /\.wav$/i.test(file.name))
      if (audio.length) {
        imageFiles = [...imageFiles, ...audio.map(file => new File([file], file.name, { type: 'audio/wav' }))]
        pathCandidateFiles = pathCandidateFiles.filter(file => !audio.includes(file))
      }
    }
    const getPathForFile = window.electronAPI?.getPathForFile
    const pastedFilePaths = getPathForFile
      ? collectPastedFilePaths(pathCandidateFiles, getPathForFile)
      : []

    if (imageFiles.length === 0 && pastedFilePaths.length === 0) {
      return false
    }

    setComposerError(null)
    if (imageFiles.length > 0) {
      const added = imageFiles.map<PendingAttachment>((file) => ({
        kind: 'local',
        id: crypto.randomUUID(),
        file,
        previewUrl: URL.createObjectURL(file),
      }))
      applyPendingAttachments([...pendingAttachmentsRef.current, ...added])
      // Upload in the background so the image survives an unmount (tab/window
      // switch) via card.draftAttachments instead of dying with the local File.
      for (const entry of added) {
        void promotePendingAttachmentUpload(entry)
      }
    }

    if (pastedFilePaths.length > 0) {
      const textarea = textareaRef.current
      const currentValue = textarea?.value ?? draftValueRef.current
      const { value, caret } = insertTextAtSelection(
        currentValue,
        textarea?.selectionStart ?? currentValue.length,
        textarea?.selectionEnd ?? currentValue.length,
        formatPastedFilePathInsertion(pastedFilePaths),
      )
      if (textarea) {
        textarea.value = value
        textarea.setSelectionRange(caret, caret)
      }
      syncLocalDraft(value)
    }
    return true
  }

  // Only a drag carrying OS files is ours. Pane-tab / board-item / column drags
  // ride the module-level payload and never list `Files`, so leaving them alone
  // keeps their own drop targets working. Reading `dataTransfer.files` during
  // dragover is forbidden by the browser (pitfall 196 family) - only `types`.
  const dragCarriesFiles = (event: DragEvent<HTMLElement>) =>
    Array.from(event.dataTransfer?.types ?? []).includes('Files')

  const handleComposerDragOver = (event: DragEvent<HTMLDivElement>) => {
    if (!dragCarriesFiles(event)) return
    event.preventDefault()
    event.dataTransfer.dropEffect = 'copy'
    if (!composerFileDropActive) setComposerFileDropActive(true)
  }

  const handleComposerDragLeave = (event: DragEvent<HTMLDivElement>) => {
    const nextTarget = event.relatedTarget
    if (nextTarget instanceof Node && event.currentTarget.contains(nextTarget)) return
    setComposerFileDropActive(false)
  }

  const handleComposerDrop = (event: DragEvent<HTMLDivElement>) => {
    setComposerFileDropActive(false)
    if (!dragCarriesFiles(event)) return
    // Always claim a file drop over the composer: even when nothing usable is
    // inside, letting it through would make Chromium navigate to file://.
    event.preventDefault()
    event.stopPropagation()
    const { imageFiles, pathCandidateFiles } = partitionDroppedFiles(
      Array.from(event.dataTransfer.files),
      supportedImageMimeTypes,
    )
    ingestExternalFiles(imageFiles, pathCandidateFiles)
    textareaRef.current?.focus()
  }

  const handleSubmit = async (options?: SendMessageOptions) => {
    // 症状：粘贴大图后立刻 Enter，上传那几百毫秒里再按一次会把同一条连发两遍；期间新敲的字 / 新粘的图被清空。
    // 根因（2026-11-20 审查）：sendDisabled 是渲染期快照，等上传时不会变；上传完又无条件清空整个输入框。
    // 决策：只在等上传这段挡重入（不挡到 onSend 结束，见 pitfall 123），清空只去掉这次真正发出去的部分。
    if (sendDisabled || submitUploadInFlightRef.current) return
    // 滚轮预览还没提交就按了发送：先落定，否则按钮显示的模型和这条消息实际用的对不上。
    // sendMessage 读的是 appStateRef，换模型的 applyAction 同步更新它。
    modelWheelRef.current.flush()
    const draftAtSubmit = draftValueRef.current
    const prompt = draftAtSubmit.trim()
    if (card.provider === 'codex' && card.model === 'gpt-6.3-astra' && /^\/persistent$/i.test(prompt)) {
      setComposerError(language === 'en' ? 'Add your task after /persistent.' : '请在 /persistent 后写上任务。')
      return
    }
    // The ref is the attachment source of truth: a background paste upload may
    // have promoted entries after this render's state snapshot was taken.
    const sentAttachments = pendingAttachmentsRef.current
    if (sentAttachments.some(isPendingWav) && (card.provider !== 'codex' || card.model !== 'gpt-6.3-astra')) {
      setComposerError(language === 'en' ? 'Switch to GPT-6.3 Astra or remove the WAV file.' : '请切回 GPT-6.3 Astra 或移除 WAV 附件。')
      return
    }
    let attachments: ImageAttachment[] = []

    submitUploadInFlightRef.current = true
    try {
      attachments = await Promise.all(sentAttachments.map((attachment) => uploadPendingImage(attachment)))
    } catch (error) {
      setComposerError(error instanceof Error ? error.message : text.unexpectedError)
      return
    } finally {
      submitUploadInFlightRef.current = false
    }
    const remaining = resolveComposerAfterSubmit({
      draftAtSubmit,
      draftNow: draftValueRef.current,
      sentAttachments,
      pendingNow: pendingAttachmentsRef.current,
    })
    resumeEditing()
    draftValueRef.current = remaining.draft
    if (textareaRef.current) {
      if (textareaRef.current.value !== remaining.draft) {
        textareaRef.current.value = remaining.draft
      }
      textareaRef.current.focus()
    }
    syncDraftDerivedState(remaining.draft)
    scheduleComposerResize()
    applyPendingAttachments(remaining.attachments)
    setComposerAttachmentPreview(null)
    setComposerError(null)
    discardPendingDraftSync()
    onDraftChange(remaining.draft)
    // The background paste upload may have persisted draft attachments after
    // this render's card snapshot, so clear whenever anything was sent too.
    if (sentAttachments.length > 0 || (card.draftAttachments ?? []).length > 0) {
      onPatchCard({ draftAttachments: collectPersistedDraftAttachments(remaining.attachments) })
    }

    scrollMessageListToBottom('instant')
    await onSend(prompt, attachments, options)

    for (const attachment of sentAttachments) {
      if (attachment.kind === 'local') {
        URL.revokeObjectURL(attachment.previewUrl)
      }
    }
  }

  const handleCancelWakeTimerBatch = () => {
    // Persist the live textarea first so App merges against the user's newest
    // draft instead of the last debounced snapshot.
    flushPendingDraftSync()

    const currentAttachmentIds = new Set(
      collectPersistedDraftAttachments(pendingAttachmentsRef.current).map((attachment) => attachment.id),
    )
    const restoredQueuedAttachments = hydrateDraftAttachments(
      wakeTimerQueue
        .flatMap((request) => request.attachments)
        .filter((attachment) => !currentAttachmentIds.has(attachment.id)),
    )
    if (restoredQueuedAttachments.length > 0) {
      applyPendingAttachments([...restoredQueuedAttachments, ...pendingAttachmentsRef.current])
      setComposerAttachmentPreview(null)
    }

    onCancelWakeTimerBatch?.()
    requestAnimationFrame(() => textareaRef.current?.focus())
  }

  // 待唤醒状态行上的两个控件走同一条卡片 patch 通道；重新计时由 App 侧的
  // rearmWakeTimerBatchForPatch 统一处理，UI 这层不自己算 arm 数据。
  const handleChangeWakeTimerMode = (mode: WakeTimerMode) => {
    // 名单非空会压过 mode（armWakeTimerBatch），换回普通条件必须一起清掉。
    onPatchCard({ wakeTimerMode: mode, wakeTimerTargetCardIds: [] })
  }

  const handleChangeWakeTimerDurationMinutes = (minutes: number) => {
    onPatchCard({ wakeTimerDurationMinutes: minutes })
  }

  const handleChangeWakeTimerTargetCardIds = (targetCardIds: string[]) => {
    onPatchCard({ wakeTimerTargetCardIds: targetCardIds })
  }

  const handleSendButtonContextMenu = (event: MouseEvent<HTMLButtonElement>) => {
    event.preventDefault()
    if (sendDisabled) return
    void handleSubmit({ mode: 'defer' })
  }

  const applySlashCommand = (command: SlashCommand) => {
    const nextDraft = `/${command.name} `
    resumeEditing()
    draftValueRef.current = nextDraft
    if (textareaRef.current) {
      textareaRef.current.value = nextDraft
    }
    syncDraftDerivedState(nextDraft)
    scheduleComposerResize()
    discardPendingDraftSync()
    onDraftChange(nextDraft)
    setSelectedSlashIndex(0)
    requestAnimationFrame(() => textareaRef.current?.focus())
  }

  const handleCompositionStart = () => {
    if (begin(draftValueRef.current)) holdDraftSync(draftValueRef.current)
  }

  const handleCompositionEnd = (event: CompositionEvent<HTMLTextAreaElement>) => {
    const committedValue = event.currentTarget.value
    end(() => {
      const nextValue = textareaRef.current?.value ?? committedValue
      if (draftValueRef.current !== nextValue) {
        syncLocalDraft(nextValue)
      }
    })
    syncLocalDraft(committedValue)
  }

  const brainstormRequestTarget = resolveBrainstormRequestTarget(card.brainstorm, brainstormRequestModel)
  const effectiveProvider = isToolCard ? 'codex' : (card.provider ?? 'codex')
  const selectValue = isBrainstormCard
    ? getSelectValue(brainstormRequestTarget.provider, brainstormRequestTarget.model)
    : getSelectValue(effectiveProvider, card.model ?? '')
  const selectOptions = useMemo(
    () =>
      buildModelPickerOptions({
        localModelEntries,
        customization: modelPickerCustomization,
        current: isBrainstormCard
          ? { provider: brainstormRequestTarget.provider, model: brainstormRequestTarget.model }
          : { provider: effectiveProvider, model: card.model ?? '' },
        mode: isBrainstormCard ? 'brainstorm' : 'chat',
      }),
    [
      brainstormRequestTarget.model,
      brainstormRequestTarget.provider,
      card.model,
      effectiveProvider,
      isBrainstormCard,
      localModelEntries,
      modelPickerCustomization,
    ],
  )
  const currentModelOption =
    selectOptions.find((option) => `${option.provider}:${option.model}` === selectValue) ??
    MODEL_OPTIONS.find((option) => `${option.provider}:${option.model}` === selectValue) ??
    selectOptions[0]
  // 这个会话单独走哪个接口（docs/specs/per-card-provider-profile）。同一服务商只有一个配置时没得选，不显示。
  const cardProviderProfiles =
    isToolCard || isBrainstormCard
      ? []
      : (modelPickerCustomization?.providerProfiles?.[effectiveProvider]?.profiles ?? []).filter(
          // 与 getCardPinnedProviderProfile 同口径：没密钥的配置钉了也会回落全局，干脆不列。
          (profile) => profile.authMode === 'cli-login' || profile.apiKey.trim(),
        )
  const showCardProfilePicker = cardProviderProfiles.length >= 2 || Boolean(card.profileId) || cardProviderProfiles.some(p => isProviderAccount(p.id))
  const pinnedCardProfile = card.profileId
    ? cardProviderProfiles.find((profile) => profile.id === card.profileId)
    : undefined
  const activeProviderProfileId = modelPickerCustomization?.providerProfiles?.[effectiveProvider]?.activeProfileId ?? ''
  const accountIds = { ...modelPickerCustomization?.defaultAccounts }
  if (card.profileId) accountIds[effectiveProvider] = isProviderAccount(card.profileId) ? card.profileId : undefined
  const getProviderProfileLabel = (profile: { name: string; baseUrl: string }) => {
    const name = profile.name.trim()
    if (name) return name
    try {
      return new URL(profile.baseUrl.trim()).host || profile.baseUrl.trim()
    } catch {
      return profile.baseUrl.trim()
    }
  }
  // 接口切换后，卡片下一次发送会走新接口开新会话（或切回原接口时增量补发），发送前先告知用户。
  const pendingRouteSwitchMode = isToolCard ? null : detectPendingRouteSwitch(card)
  const routeSwitchProfile =
    pinnedCardProfile ??
    cardProviderProfiles.find((profile) => profile.id === activeProviderProfileId)
  const pendingRouteSwitchNotice = pendingRouteSwitchMode
    ? buildPendingRouteSwitchNotice(
        pendingRouteSwitchMode,
        routeSwitchProfile ? getProviderProfileLabel(routeSwitchProfile) : '',
        language,
        card.agentEngine ? 'Pi' : card.contextTransfer?.sourceSessionId?.startsWith('pi-')
          ? (engineText(language === 'en').native) : undefined,
      )
    : null
  const displayedModelOption =
    (wheelPreviewKey !== null
      ? selectOptions.find((option) => getModelPickerOptionKey(option) === wheelPreviewKey)
      : undefined) ?? currentModelOption
  const getModelOptionLabel = (option: ModelOption) =>
    option.usesConfiguredDefault
      ? option.provider === 'claude'
        ? text.claudeDefaultModelLabel
        : option.provider === 'gemini'
          ? text.geminiDefaultModelLabel
          : text.codexDefaultModelLabel
      : option.label
  const applyModelPickerOption = (option: ModelOption) => {
    if (isBrainstormCard) {
      onPatchCard({
        brainstorm: {
          ...card.brainstorm,
          provider: option.provider,
          model: normalizeStoredModel(option.provider, option.model),
        },
      })
    } else {
      onChangeModel(option.provider, option.model)
    }
  }
  const wheelCommitTimerRef = useRef<number | null>(null)
  const wheelPreviewKeyRef = useRef<string | null>(null)
  useEffect(() => {
    const clearCommitTimer = () => {
      if (wheelCommitTimerRef.current !== null) {
        window.clearTimeout(wheelCommitTimerRef.current)
        wheelCommitTimerRef.current = null
      }
    }
    modelWheelRef.current = {
      step: (direction) => {
        if (card.status === 'streaming' || modelMenuOpen) {
          return
        }
        const next = stepModelPickerOption(selectOptions, wheelPreviewKeyRef.current ?? selectValue, direction)
        if (next) {
          wheelPreviewKeyRef.current = next
          setWheelPreviewKey(next)
        }
        if (wheelPreviewKeyRef.current === null) {
          return
        }
        clearCommitTimer()
        wheelCommitTimerRef.current = window.setTimeout(() => modelWheelRef.current.flush(), 450)
      },
      // 换模型是复合动作（作废/保留 session、跨 provider 存取 providerSessions、含图卡清会话、
      // 记 lastModel 并落盘），逐格提交会让滚过的每个中间型号都把会话状态折腾一遍；
      // 所以只在停手 / 鼠标移出 / 发送 / 卸载时从原模型一步提交到目标模型。
      flush: () => {
        clearCommitTimer()
        const target = pickWheelPreviewToCommit({
          preview: wheelPreviewKeyRef.current,
          current: selectValue,
          streaming: card.status === 'streaming',
        })
        wheelPreviewKeyRef.current = null
        setWheelPreviewKey(null)
        if (target === null) {
          return
        }
        const option = selectOptions.find((entry) => getModelPickerOptionKey(entry) === target)
        if (option) {
          applyModelPickerOption(option)
        }
      },
    }
  })
  useEffect(() => () => modelWheelRef.current.flush(), [])
  // React 的根 wheel 监听是 passive 的，preventDefault 无效（pitfall #129B），所以挂原生监听。
  // 按钮在卡头 / 输入框两处各渲染一份，回调 ref 各自挂卸（React 19 支持 ref 返回清理函数）。
  const attachModelSelectWheel = useCallback((button: HTMLButtonElement | null) => {
    if (!button) {
      return
    }
    const toStep = createWheelStepAccumulator()
    const handleWheel = (event: globalThis.WheelEvent) => {
      if (button.disabled) {
        return
      }
      event.preventDefault()
      event.stopPropagation()
      const direction = toStep(event)
      if (direction !== 0) {
        modelWheelRef.current.step(direction)
      }
    }
    const handlePointerLeave = () => modelWheelRef.current.flush()
    button.addEventListener('wheel', handleWheel, { passive: false })
    button.addEventListener('pointerleave', handlePointerLeave)
    return () => {
      button.removeEventListener('wheel', handleWheel)
      button.removeEventListener('pointerleave', handlePointerLeave)
    }
  }, [])
  const reasoningModel =
    card.model || (effectiveProvider === 'codex' ? brainstormRequestModel : '')
  const noneUnsupportedModel =
    effectiveProvider === 'codex' && isCodexNoneEffortUnsupportedModel(reasoningModel)
  // 旧 Astra / GPT-6.1 Sol 卡的 false 在请求层落 low；界面必须显示同一档位。
  // 选深度仍要清掉旧 false，否则用户选了 Ultra，请求却继续发 low。
  // 不在渲染期间迁移存量状态，见 gpt-6-astra-support / gpt-6-1-sol-support。
  // Gemini 3.x 以后关不掉思考（minimal 被拒，见 shared/reasoning.ts），只能调深浅。
  const alwaysThinkingModel =
    (effectiveProvider === 'claude' && isClaudeAlwaysThinkingModel(reasoningModel)) ||
    effectiveProvider === 'gemini' ||
    noneUnsupportedModel
  const storedReasoningValue = noneUnsupportedModel && card.thinkingEnabled === false ? 'low' : normalizeReasoningEffortForModel(
    effectiveProvider,
    reasoningModel,
    card.reasoningEffort,
  )
  // Claude 的 ultracode 是独立勾选项（CLI 2.1.322 起与档位正交，见 isClaudeUltracodeActive）。
  // 旧卡 / 看板模板存的 'ultracode' 档位 = 超高 + 勾选：档位旋钮显示超高，勾选框显示已勾。
  const legacyUltracodeTier = effectiveProvider === 'claude' && storedReasoningValue === 'ultracode'
  const reasoningValue = legacyUltracodeTier ? 'xhigh' : storedReasoningValue
  const ultracodeChecked = effectiveProvider === 'claude' && (card.ultracode === true || legacyUltracodeTier)
  const menuMinWidth = modelMenuStyle?.minWidth ?? 0
  const menuMaxWidth = modelMenuStyle?.maxWidth ?? 0
  const menuMaxHeight = modelMenuStyle?.maxHeight ?? 0
  const reasoningOptions = useMemo(
    () =>
      getReasoningOptionsForModel(effectiveProvider, reasoningModel, language).filter(
        (option) => option.value !== 'ultracode',
      ),
    [effectiveProvider, language, reasoningModel],
  )
  // 模型有多档可调时，设置按钮变成档位旋钮：图标显示当前档，悬停滚轮一格一档。
  // 只有一档时仍是普通设置图标。React 的 onWheel 是 passive，
  // preventDefault 无效会顺带滚动消息区，所以必须原生非 passive 监听。
  // 「自动」不占刻度（见 stepReasoningEffort），刻度只列明确档位，自动时 index = -1。
  const reasoningDialOptions = useMemo(
    () => reasoningOptions.filter((option) => option.value !== 'auto'),
    [reasoningOptions],
  )
  const reasoningKnobEnabled = reasoningDialOptions.length > 1
  const reasoningKnobIndex =
    reasoningValue === 'auto'
      ? -1
      : Math.max(0, reasoningDialOptions.findIndex((option) => option.value === reasoningValue))
  const reasoningKnobLabel =
    reasoningOptions.find((option) => option.value === reasoningValue)?.label ?? reasoningValue
  const reasoningThinkingActive = alwaysThinkingModel || card.thinkingEnabled !== false
  const reasoningFlashText = (() => {
    if (!reasoningFlash) {
      return ''
    }
    const label =
      reasoningOptions.find((option) => option.value === reasoningFlash.value)?.label ?? reasoningFlash.value
    const level = reasoningDialOptions.findIndex((option) => option.value === reasoningFlash.value)
    return level >= 0 ? `${label} · ${level + 1}/${reasoningDialOptions.length}` : label
  })()
  const reasoningKnobWheelRef = useRef<(direction: 1 | -1) => void>(() => {})
  useLayoutEffect(() => {
    // 同帧两格后立刻发送曾只升一档，还会把刚开启的思考切回关闭（2026-12-15）。
    // 原生 wheel 可能先于下一次提交到达；在两次提交之间沿用已选档，不等重绘或保存。
    let current = reasoningValue
    let thinkingEnabled = card.thinkingEnabled
    reasoningKnobWheelRef.current = (direction) => {
      const next = stepReasoningEffort(reasoningOptions, current, direction)
      if (next) {
        current = next
        onChangeReasoningEffort(next)
      }
      // 到头不动也报一下当前档，让用户知道已经顶到 / 落到底了。菜单开着时菜单里已有档位，
      // 不再记气泡，否则关菜单那一刻会补播一个过期的气泡。
      if (!settingsMenuOpen) {
        const value = current
        setReasoningFlash((prev) => ({ value, seq: (prev?.seq ?? 0) + 1 }))
      }
      if (
        (next || direction === 1) &&
        shouldEnableThinkingForDepthChange(
          thinkingEnabled,
          alwaysThinkingModel && !noneUnsupportedModel,
        )
      ) {
        thinkingEnabled = true
        onToggleThinking()
      }
    }
  })
  useEffect(() => {
    const shell = settingsMenuRef.current
    if (!shell || !reasoningKnobEnabled) {
      return
    }
    const toStep = createWheelStepAccumulator()
    const handleWheel = (event: globalThis.WheelEvent) => {
      event.preventDefault()
      event.stopPropagation()
      const direction = toStep(event)
      if (direction !== 0) {
        reasoningKnobWheelRef.current(direction)
      }
    }
    shell.addEventListener('wheel', handleWheel, { passive: false })
    return () => {
      shell.removeEventListener('wheel', handleWheel)
    }
    // 输入框随折叠 / 工具卡 / 后台 tab 延迟渲染挂卸，监听要跟着重挂。
  }, [reasoningKnobEnabled, isCollapsed, isToolCard, deferInactivePaneChatBody])
  const trimmedHistory = isMessageWindowTrimmed(card)
  const mergedDisplayHistory = useMemo(
    () => mergeCompactedHistoryForDisplay(archivedCompactedMessages, card.messages, {
      // 症状：500 条上限把 compact boundary 一并裁掉后，sidecar 与 live tail 可能零重叠。
      // 根因：sidecar 只存 boundary 之前的前缀；messageCount 是仍有缺失前缀的持久化证据。
      // 不能默认盲拼无重叠归档，否则同 cardId 重置后的旧 sidecar 会串进新会话；见对应 SPEC。
      allowUnanchoredArchive: trimmedHistory,
    }),
    [archivedCompactedMessages, card.messages, trimmedHistory],
  )
  const displayMessages = mergedDisplayHistory.messages
  const compactMessageWindow = useMemo(
    () =>
      deferInactivePaneChatBody
        ? emptyCompactMessageWindow
        : getCompactMessageWindow(displayMessages, card.provider, card.status, {
            readingStartId: reading?.startId,
            revealedHiddenMessageCount: revealedCompactedHistoryCount,
            archivedHiddenMessageCount: mergedDisplayHistory.prependedMessageCount,
          }),
    [
      card.provider,
      card.status,
      deferInactivePaneChatBody,
      displayMessages,
      mergedDisplayHistory.prependedMessageCount,
      revealedCompactedHistoryCount,
      reading?.startId,
    ],
  )
  const renderableMessages = useMemo(
    () => (deferInactivePaneChatBody ? [] : buildRenderableMessages(compactMessageWindow.visibleMessages)),
    [compactMessageWindow.visibleMessages, deferInactivePaneChatBody],
  )
  useLayoutEffect(() => {
    const tail = renderableMessages.at(-1)
    readingCandidate.current = {
      cardId: card.id,
      startId: compactMessageWindow.compactMessageId ?? displayMessages[0]?.id,
      tools: card.status === 'streaming' && tail?.type === 'tool-group'
        ? { key: getToolGroupKey(tail.items), count: tail.items.length }
        : undefined,
    }
  }, [card.id, card.status, compactMessageWindow, displayMessages, renderableMessages])
  const jumpedToHistory = useRef(false)
  useLayoutEffect(() => {
    if (!historyFocus || suspendPaneRuntimeEffects) return
    const list = messageListRef.current
    if (!list || !list.clientHeight) return
    if (jumpedToHistory.current) return
    const group = renderableMessages.find(entry =>
      entry.type === 'tool-group' && entry.items.some(item => item.message.id === historyFocus.id))
    const targetId = group?.type === 'tool-group' ? getToolGroupKey(group.items) : historyFocus.id
    const target = Array.from(list.querySelectorAll<HTMLElement>('[data-renderable-id]'))
      .find(node => node.dataset.renderableId === targetId)
    if (!target) return
    if (group) userExpandedRef.current.add(targetId)
    jumpedToHistory.current = true
    list.setAttribute('data-history-jump', '')
    queueMicrotask(() => list.removeAttribute('data-history-jump'))
    clearHistoryFocus(card.messages)
    pendingCompactedHistoryRevealRef.current = null
    restoredAnchorLockedCardIdRef.current = card.id
    shouldAutoScrollRef.current = false
    const offset = target.getBoundingClientRect().top - list.getBoundingClientRect().top
    scrollMessageListTo(list.scrollTop + offset - list.clientHeight / 3)
  }, [card.id, card.messages, historyFocus, renderableMessages, scrollMessageListTo, suspendPaneRuntimeEffects])
  useEffect(() => {
    renderableMessagesRef.current = renderableMessages
  }, [renderableMessages])
  const latestAssistantContent = useMemo(
    () => [...card.messages].reverse().find((message) => message.role === 'assistant')?.content ?? '',
    [card.messages],
  )

  const hasCompactBoundary = useMemo(
    () => card.messages.some(
      (message) =>
        isCompactBoundaryMessage(message, card.provider) &&
        getPendingCompactBoundaryMessage(card.messages)?.id !== message.id,
    ),
    [card.messages, card.provider],
  )
  const shouldLoadArchivedHistory =
    (card.provider === 'codex' && hasCompactBoundary) ||
    trimmedHistory
  const historyCardId = card.repeatLoopBatch?.historyKey ?? card.id
  const compactedHistoryLoadKey = `${historyCardId}:${card.provider}`

  useEffect(() => {
    if (deferInactivePaneChatBody || !shouldLoadArchivedHistory) {
      compactedHistoryLoadCardIdRef.current = null
      compactedHistoryLoadGenerationRef.current += 1
      setArchivedCompactedMessages((current) => (current.length === 0 ? current : []))
      return
    }

    if (compactedHistoryLoadCardIdRef.current === compactedHistoryLoadKey) {
      return
    }

    compactedHistoryLoadCardIdRef.current = compactedHistoryLoadKey
    const generation = compactedHistoryLoadGenerationRef.current + 1
    compactedHistoryLoadGenerationRef.current = generation
    void loadCompactedCardHistory({ cardId: historyCardId })
      .then((response) => {
        if (
          generation !== compactedHistoryLoadGenerationRef.current ||
          compactedHistoryLoadCardIdRef.current !== compactedHistoryLoadKey
        ) {
          return
        }

        const messages = response.snapshot?.messages ?? []
        const node = messageListRef.current
        if (
          node &&
          pendingCompactedHistoryRevealRef.current === null &&
          messages.length > 0
        ) {
          pendingCompactedHistoryRevealRef.current = {
            scrollHeight: node.scrollHeight,
            scrollTop: node.scrollTop,
            wasPinned: shouldAutoScrollRef.current,
          }
        }
        setArchivedCompactedMessages((current) =>
          current.length === messages.length && current.every((message, index) => message.id === messages[index]?.id)
            ? current
            : messages,
        )
      })
      .catch(() => {
        if (
          generation === compactedHistoryLoadGenerationRef.current &&
          compactedHistoryLoadCardIdRef.current === compactedHistoryLoadKey
        ) {
          setArchivedCompactedMessages([])
        }
      })
    return () => {
      compactedHistoryLoadGenerationRef.current += 1
      if (compactedHistoryLoadCardIdRef.current === compactedHistoryLoadKey) {
        compactedHistoryLoadCardIdRef.current = null
      }
    }
  }, [
    historyCardId,
    compactedHistoryLoadKey,
    deferInactivePaneChatBody,
    messageListRef,
    shouldLoadArchivedHistory,
  ])

  const showManualStreamRecovery =
    typeof onManualRecoverStream === 'function' &&
    shouldShowManualStreamRecoveryControl({
      cardStatus: card.status,
      recoveryStatus,
      latestAssistantContent,
    })
  const compactBoundaryRef = useRef<string | null>(compactMessageWindow.compactMessageId)
  useEffect(() => {
    if (deferInactivePaneChatBody) {
      return
    }

    if (compactMessageWindow.compactMessageId !== compactBoundaryRef.current) {
      compactBoundaryRef.current = compactMessageWindow.compactMessageId
      pendingCompactedHistoryRevealRef.current = null
      setRevealedCompactedHistoryCount(0)
    }
  }, [compactMessageWindow.compactMessageId, deferInactivePaneChatBody])

  useLayoutEffect(() => {
    const pendingReveal = pendingCompactedHistoryRevealRef.current
    const node = messageListRef.current
    if (!pendingReveal || !node) {
      return
    }

    pendingCompactedHistoryRevealRef.current = null
    if (pendingReveal.wasPinned) {
      const bottomScrollTop = getProgrammaticBottomScrollTarget({
        scrollHeight: node.scrollHeight,
        clientHeight: node.clientHeight,
      })
      shouldAutoScrollRef.current = true
      lastScrollTopRef.current = bottomScrollTop
      node.scrollTop = bottomScrollTop
      return
    }
    const nextScrollTop = getScrollTopAfterCompactedHistoryReveal({
      previousScrollTop: pendingReveal.scrollTop,
      previousScrollHeight: pendingReveal.scrollHeight,
      nextScrollHeight: node.scrollHeight,
    })
    shouldAutoScrollRef.current = false
    lastScrollTopRef.current = nextScrollTop
    node.scrollTop = nextScrollTop
  }, [compactMessageWindow.visibleMessages])

  const compactionBannerCopy = useMemo(
    () =>
      !deferInactivePaneChatBody && compactMessageWindow.hiddenMessageCount > 0
        ? getCompactionBannerCopy(
            language,
            compactMessageWindow.hiddenMessageCount,
            compactMessageWindow.hiddenReason,
            compactMessageWindow.compactTrigger,
          )
        : null,
    [
      compactMessageWindow.hiddenMessageCount,
      compactMessageWindow.hiddenReason,
      compactMessageWindow.compactTrigger,
      deferInactivePaneChatBody,
      language,
    ],
  )
  const quickToolEntries = useMemo(
    () =>
      deferInactivePaneChatBody
        ? []
        : availableQuickToolModels
          .map((model) => getEmptyStateToolEntry(model, text))
          .filter((entry): entry is EmptyStateToolEntry => entry !== null),
    [availableQuickToolModels, deferInactivePaneChatBody, text],
  )
  const showsQuickToolGrid =
    !deferInactivePaneChatBody &&
    !isToolCard &&
    !hasWakeTimerBatch &&
    card.status !== 'streaming' &&
    renderableMessages.length === 0 &&
    !draftHasText &&
    pendingAttachments.length === 0 &&
    quickToolEntries.length > 0
  const showsWakeTimerEmptyState =
    !deferInactivePaneChatBody &&
    !isToolCard &&
    hasWakeTimerBatch &&
    renderableMessages.length === 0

  const toggleToolGroup = useCallback((key: string) => {
    setCollapsedGroups((prev) => {
      const next = new Set(prev)
      if (next.has(key)) {
        next.delete(key)
        userExpandedRef.current.add(key)
      } else {
        next.add(key)
        userExpandedRef.current.delete(key)
      }
      return next
    })
  }, [])

  const revealCompactedHistory = useCallback(
    (requestedMessageCount: number) => {
      if (
        deferInactivePaneChatBody ||
        compactMessageWindow.hiddenMessageCount <= 0 ||
        requestedMessageCount <= 0
      ) {
        return
      }

      const node = messageListRef.current
      const wasPinned = shouldAutoScrollRef.current
      if (node) {
        pendingCompactedHistoryRevealRef.current = {
          scrollHeight: node.scrollHeight,
          scrollTop: node.scrollTop,
          wasPinned,
        }
      }

      shouldAutoScrollRef.current = wasPinned && node !== null
      setRevealedCompactedHistoryCount((current) =>
        current + Math.min(requestedMessageCount, compactMessageWindow.hiddenMessageCount),
      )
    },
    [compactMessageWindow.hiddenMessageCount, deferInactivePaneChatBody],
  )

  const revealNextCompactedHistoryBatch = useCallback(() => {
    // ChatTranscript's first layout sees scrollTop=0 before the parent lands on the hit.
    // A reveal here would restore that pre-jump anchor and move the hit off screen.
    if (historyFocus && !jumpedToHistory.current) return
    revealCompactedHistory(compactHistoryRevealBatchSize)
  }, [historyFocus, revealCompactedHistory])

  const revealAllCompactedHistory = useCallback(() => {
    revealCompactedHistory(compactMessageWindow.hiddenMessageCount)
  }, [compactMessageWindow.hiddenMessageCount, revealCompactedHistory])

  const activateQuickTool = useCallback(
    (entry: EmptyStateToolEntry) => {
      onChangeTitle(entry.title)
      onChangeModel('codex', entry.model)
    },
    [onChangeModel, onChangeTitle],
  )

  const handleSelectAskUserOption = useCallback(
    (answerKey: string, label: string) => {
      setAskUserAnswers((prev) => (prev[answerKey] === label ? prev : { ...prev, [answerKey]: label }))
      void onSend(formatAskUserFollowUpPrompt(label, language), [])
    },
    [language, onSend],
  )

  // Layer 1: auto-collapse tool-groups once the assistant has clearly moved on
  // to another renderable block, including reasoning / ask-user / plain text.
  const autoCollapsedKeys = useMemo(() => {
    if (deferInactivePaneChatBody) {
      return new Set<string>()
    }

    const keys = new Set<string>()
    for (let i = 0; i < renderableMessages.length; i++) {
      const entry = renderableMessages[i]!
      if (entry.type !== 'tool-group') continue
      const next = renderableMessages[i + 1]
      if (
        next &&
        (next.type === 'tool-group' ||
          (next.type === 'message' && next.message.role === 'assistant'))
      ) {
        keys.add(getToolGroupKey(entry.items))
      }
    }
    return keys
  }, [deferInactivePaneChatBody, renderableMessages])

  useEffect(() => {
    if (deferInactivePaneChatBody) {
      return
    }

    setCollapsedGroups((prev) => {
      const next = new Set(prev)
      let changed = false
      for (const key of autoCollapsedKeys) {
        if (key !== reading?.tools?.key && !userExpandedRef.current.has(key) && !next.has(key)) {
          next.add(key)
          changed = true
        }
      }
      return changed ? next : prev
    })
  }, [autoCollapsedKeys, deferInactivePaneChatBody, reading?.tools?.key])

  // Layer 2: collapse all tool-groups when streaming ends
  const prevStatusRef = useRef(card.status)
  useEffect(() => {
    if (deferInactivePaneChatBody) {
      prevStatusRef.current = card.status
      return
    }

    const wasStreaming = prevStatusRef.current === 'streaming'
    // A system notice after the last command does not trigger Layer 1.
    // Defer completion folding until the reader releases the group.
    if (wasStreaming && card.status === 'idle' && reading?.tools) return

    prevStatusRef.current = card.status
    if (wasStreaming && card.status === 'idle') {
      setCollapsedGroups(() => {
        const allKeys = new Set<string>()
        for (const entry of renderableMessages) {
          if (entry.type === 'tool-group') {
            const key = getToolGroupKey(entry.items)
            if (!userExpandedRef.current.has(key)) {
              allKeys.add(key)
            }
          }
        }
        return allKeys
      })
    }
  }, [card.status, deferInactivePaneChatBody, renderableMessages, reading?.tools])
  const slashMenuOpen = !hasPendingAttachments && slashQuery !== null && !slashMenuDismissed
  useLayoutEffect(() => {
    if (!slashMenuOpen) {
      activeSlashItemRef.current = null
      return
    }

    const menu = slashMenuElRef.current
    const activeItem = activeSlashItemRef.current
    if (!menu || !activeItem) {
      return
    }

    const nextScrollTop = getScrollTopToRevealChild(
      {
        scrollTop: menu.scrollTop,
        clientHeight: menu.clientHeight,
      },
      {
        offsetTop: activeItem.offsetTop,
        offsetHeight: activeItem.offsetHeight,
      },
    )

    if (Math.abs(nextScrollTop - menu.scrollTop) > 0.5) {
      menu.scrollTop = nextScrollTop
    }
  }, [activeSlashIndex, filteredSlashCommands.length, slashMenuOpen])
  useEffect(() => {
    if (!slashMenuOpen) return
    const handleClickOutside = (event: Event) => {
      const target = event.target as Node
      if (
        slashMenuElRef.current &&
        !slashMenuElRef.current.contains(target) &&
        !composerRef.current?.contains(target)
      ) {
        setSlashMenuDismissed(true)
      }
    }
    const handleEscape = (event: Event) => {
      if ((event as globalThis.KeyboardEvent).key === 'Escape') {
        setSlashMenuDismissed(true)
      }
    }
    document.addEventListener('mousedown', handleClickOutside)
    document.addEventListener('keydown', handleEscape)
    return () => {
      document.removeEventListener('mousedown', handleClickOutside)
      document.removeEventListener('keydown', handleEscape)
    }
  }, [slashMenuOpen])

  useLayoutEffect(() => {
    if (!slashMenuOpen) {
      setSlashMenuStyle(null)
      return
    }

    const updateSlashMenuStyle = () => {
      const composer = composerRef.current
      if (!composer || typeof window === 'undefined') {
        return
      }

      const composerRect = composer.getBoundingClientRect()
      const paneRect = composer.closest('.pane-content')?.getBoundingClientRect()
      const boundaryRect = paneRect ?? composer.closest('.card-shell')?.getBoundingClientRect() ?? composerRect
      const viewportPadding = 8
      const gap = 6
      const paneLeft = clampNumber(boundaryRect.left, viewportPadding, window.innerWidth - viewportPadding)
      const paneRight = clampNumber(boundaryRect.right, viewportPadding, window.innerWidth - viewportPadding)
      const paneTop = clampNumber(boundaryRect.top, viewportPadding, window.innerHeight - viewportPadding)
      const paneBottom = clampNumber(boundaryRect.bottom, viewportPadding, window.innerHeight - viewportPadding)
      const availableWidth = Math.max(160, paneRight - paneLeft)
      const targetWidth = Math.min(448, Math.max(288, availableWidth))
      const width = Math.min(targetWidth, availableWidth)
      const preferredLeft = composerRect.left
      const left = clampNumber(preferredLeft, paneLeft, paneRight - width)
      const availableAbove = Math.max(0, composerRect.top - paneTop - gap)
      const availableBelow = Math.max(0, paneBottom - composerRect.bottom - gap)
      const openAbove = availableAbove >= Math.min(288, availableBelow)
      const maxHeight = Math.max(96, Math.min(384, openAbove ? availableAbove : availableBelow || availableAbove))
      const top = openAbove
        ? Math.max(paneTop, composerRect.top - gap - maxHeight)
        : Math.min(composerRect.bottom + gap, paneBottom - maxHeight)

      setSlashMenuStyle((current) => {
        const next = { top, left, width, maxHeight }
        return current &&
          Math.abs(current.top - next.top) < 0.5 &&
          Math.abs(current.left - next.left) < 0.5 &&
          Math.abs(current.width - next.width) < 0.5 &&
          Math.abs(current.maxHeight - next.maxHeight) < 0.5
          ? current
          : next
      })
    }

    updateSlashMenuStyle()
    const frame = window.requestAnimationFrame(updateSlashMenuStyle)
    window.addEventListener('resize', updateSlashMenuStyle)
    window.addEventListener('scroll', updateSlashMenuStyle, true)

    return () => {
      window.cancelAnimationFrame(frame)
      window.removeEventListener('resize', updateSlashMenuStyle)
      window.removeEventListener('scroll', updateSlashMenuStyle, true)
    }
  }, [slashMenuOpen])

  // Auto-Urge 的「一轮跑完了要不要接着催」已经搬到 App 层的稳定完成广播
  // （`runAutoUrgeForSettledCard`）。这里刻意不再监听 streaming→idle：非活动 tab 的
  // ChatCard 整棵子树会被卸载，挂在组件上的那次判定根本没有观察者，卡就此停摆
  // （2026-08-27 用户 state.json 实证）。组件只保留「用户手动打开开关」这一路。
  useEffect(() => {
    if (!pendingImmediateAutoUrgeRef.current || card.status !== 'idle') {
      return
    }

    pendingImmediateAutoUrgeRef.current = false
    runAutoUrge({
      type: 'manual-activation',
      status: card.status,
      source: 'card',
    })
  }, [autoUrgeActive, card.status, card.id, runAutoUrge])

  // 2026-12-16 实测：循环次数耗尽时解除互斥，已有的全局鞭策变成 effective，
  // 把两轮变成三次发送。手动激活只认开关本身从关到开，不认其他机制退出。
  const previousGlobalUrgeRef = useRef(globalUrgeActive)
  useEffect(() => {
    const wasActive = previousGlobalUrgeRef.current
    previousGlobalUrgeRef.current = globalUrgeActive
    if (wasActive || !globalUrgeActive || effectiveUrge.source !== 'global' || card.status !== 'idle') {
      return
    }

    runAutoUrge({
      type: 'manual-activation',
      status: card.status,
      source: 'global',
    })
  }, [globalUrgeActive, effectiveUrge.source, card.status, runAutoUrge])

  const hasFloatingUi = gitAgentPanelOpen
  const slashMenuRef = (el: HTMLDivElement | null) => {
    slashMenuElRef.current = el
  }
  const highlightedSlashCommand =
    filteredSlashCommands.length > 0 ? filteredSlashCommands[activeSlashIndex] : null

  // 主回合已结束但子代理/后台 Workflow 还在跑：卡片不能亮"完成"蓝光，
  // 要保持淡黄的"仍在运行"态，否则用户会误以为全部干完了。
  const hasRunningSubagents = useMemo(
    () => card.status === 'idle' && selectDockedAgentStatus(card.messages) !== null,
    [card.messages, card.status],
  )
  const statusClass =
    card.status === 'streaming'
      ? ' is-streaming'
      : card.status === 'error'
        ? ' is-error'
        : hasRunningSubagents
          ? ' is-subagents-running'
          : card.completionGlow
          ? ' is-complete-unread'
          : ''
  const sendButtonLabel = text.sendMessage
  const sendButtonTooltip = answeringPendingQuestion
    ? sendButtonLabel
    : showWakeNotice && !localSlashDraft
    ? `${text.wakeTimerLabel} · ${nextWakeCondition}`
    : card.status === 'streaming'
      ? `${text.sendMessage} \u00b7 ${language === 'en' ? 'Left-click sends now and stops the current answer. Right-click sends later.' : '\u5de6\u952e\u7acb\u5373\u53d1\u9001\u5e76\u505c\u6b62\u5f53\u524d\u56de\u7b54\uff1b\u53f3\u952e\u5ef6\u540e\u53d1\u9001\u3002'}`
      : wakeTimerEnabled
        ? `${text.sendMessage} \u00b7 ${language === 'en' ? 'Right-click holds the message for a scheduled wake instead of sending now.' : '\u53f3\u952e\u6539\u4e3a\u8ba1\u5212\u5524\u9192\uff1a\u5148\u6512\u7740\uff0c\u6ee1\u8db3\u5524\u9192\u6761\u4ef6\u518d\u53d1\u3002'}`
        : `${text.sendMessage} \u00b7 ${language === 'en' ? 'Right-click sends later if an answer is running.' : '\u5982\u679c\u6b63\u5728\u56de\u7b54\uff0c\u53f3\u952e\u4f1a\u5ef6\u540e\u53d1\u9001\u3002'}`
  // agent 用 <chill-vibe-pending> 声明了「还没做完」：告诉用户在等什么、几点自查（docs/specs/agent-declared-pending）。
  const agentPendingText =
    card.status === 'idle' && isAgentDeclaredPending(card)
      ? text.agentPendingStatus(
          card.agentPendingReason ?? '',
          new Date(card.agentPendingUntil!).toLocaleTimeString(language, { hour: '2-digit', minute: '2-digit' }),
        )
      : ''
  const handleAgentPendingCheckInNow = () => {
    void onSend(buildAgentPendingCheckInPrompt(card.agentPendingReason ?? '', language), [], {
      origin: 'agent-pending-checkin',
    })
  }
  const handleAgentPendingMarkDone = () => {
    onPatchCard({ backgroundWorkPending: false })
  }
  const slashMenuInlineStyle: CSSProperties = slashMenuStyle
    ? {
        position: 'fixed',
        top: `${slashMenuStyle.top}px`,
        left: `${slashMenuStyle.left}px`,
        width: `${slashMenuStyle.width}px`,
        maxHeight: `${slashMenuStyle.maxHeight}px`,
      }
    : {
        position: 'fixed',
        top: '0px',
        left: '0px',
        visibility: 'hidden',
      }
  const slashMenu = slashMenuOpen && typeof document !== 'undefined'
    ? createPortal(
        <div
          ref={slashMenuRef}
          className="slash-command-menu"
          role="listbox"
          aria-label={text.slashCommands}
          style={slashMenuInlineStyle}
        >
          {filteredSlashCommands.length > 0 ? (
            filteredSlashCommands.map((command, index) => (
              <button
                key={`${command.source}:${command.name}`}
                ref={index === activeSlashIndex ? activeSlashItemRef : undefined}
                type="button"
                className={`slash-command-item${index === activeSlashIndex ? ' is-selected' : ''}`}
                title={command.description ?? `/${command.name}`}
                onMouseDown={(event) => {
                  event.preventDefault()
                  applySlashCommand(command)
                }}
              >
                <span className="slash-command-header">
                  <span className="slash-command-name">/{command.name}</span>
                  <span className="slash-command-badges">
                    <span className={`slash-command-badge is-${command.source}`}>
                      {getSlashCommandSourceLabel(language, command.source)}
                    </span>
                    {command.source === 'skill' && command.skillProvider ? (
                      <span className={`slash-command-badge is-provider-${command.skillProvider}`}>
                        {command.skillProvider === 'codex' ? 'Codex' : command.skillProvider === 'gemini' ? 'Gemini' : 'Claude'}
                      </span>
                    ) : null}
                  </span>
                </span>
                <span className="slash-command-description">
                  {command.description ?? `/${command.name}`}
                </span>
              </button>
            ))
          ) : (
            <div className="slash-command-empty">
              {effectiveSlashCommandsStatus === 'loading'
                ? text.loadingSlashCommands
                : text.noMatchingSlashCommands}
            </div>
          )}
        </div>,
        document.body,
      )
    : null

  const handleRemoveClick = (event: MouseEvent<HTMLButtonElement>) => {
    event.stopPropagation()
    onRemove()
  }
  const stopRunPressHandlers = usePrimaryMouseDownActivation<HTMLButtonElement>(() => {
    void onStop()
  })

  const startTitleEditing = () => {
    if (!showsCardTitle) {
      return
    }

    setEditingTitleValue(isMusicToolCard && musicTitleOverride ? musicTitleOverride : card.title)
    setEditingTitle(true)
    requestAnimationFrame(() => titleInputRef.current?.select())
  }

  const manualReflection = useContext(ManualReflectionContext)
  const quickMessages = useMemo(() => manualReflection && card.manualReflectionModel && providerReady && workspacePath.trim()
    ? planReflection(card, manualReflection, true, 'manual') : noQuickMessages, [card, manualReflection, providerReady, workspacePath])
  const handleReflect = useCallback((rule: QuickMessage) => {
    const manualReflectionTailId = card.messages.at(-1)?.id
    if (!manualReflectionTailId) return
    void onSendRef.current(rule.prompt, [], {
      origin: 'reflection', skipLocalSlashCommands: true, manualReflectionTailId,
      quickMessageId: rule.id, quickMessageName: rule.name,
    })
  }, [card.messages])
  const latestReply = !isToolCard && card.status === 'idle' && resolveReplySuggestions(card, codexChatSettings)
    ? card.messages.findLast(message => message.role === 'user' ||
      (message.role === 'assistant' && !message.meta?.kind && message.content.trim()))
    : undefined
  const [dismissedReply, setDismissedReply] = useState<string>()
  const replySuggestion = providerReady && workspacePath.trim() &&
    latestReply?.role === 'assistant' && latestReply.id !== dismissedReply && canInterpretAssistantMarkers(latestReply)
    ? splitReplySuggestion(latestReply.content).suggestion : ''

  const handleTextareaKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (consumesKey(event)) return
    if (replySuggestion && !slashMenuOpen && !event.currentTarget.value &&
      !event.nativeEvent.isComposing && !event.shiftKey && !event.ctrlKey && !event.altKey && !event.metaKey &&
      (event.key === 'Tab' || event.key === 'Escape')) {
      event.preventDefault()
      setDismissedReply(latestReply?.id)
      if (event.key === 'Tab') {
        event.currentTarget.value = replySuggestion
        syncLocalDraft(replySuggestion)
      }
      return
    }
    if (slashMenuOpen) {
      if (event.key === 'ArrowDown' && filteredSlashCommands.length > 0) {
        event.preventDefault()
        setSelectedSlashIndex((current) => (current + 1) % filteredSlashCommands.length)
        return
      }

      if (event.key === 'ArrowUp' && filteredSlashCommands.length > 0) {
        event.preventDefault()
        setSelectedSlashIndex((current) =>
          current === 0 ? filteredSlashCommands.length - 1 : current - 1,
        )
        return
      }

      if ((event.key === 'Tab' || event.key === 'Enter') && highlightedSlashCommand) {
        event.preventDefault()
        applySlashCommand(highlightedSlashCommand)
        return
      }
    }

    if (event.key !== 'Enter') return
    if (event.ctrlKey) {
      event.preventDefault()
      const textarea = event.currentTarget
      const { selectionStart, selectionEnd, value } = textarea
      const next = `${value.slice(0, selectionStart)}\n${value.slice(selectionEnd)}`
      textarea.value = next
      syncLocalDraft(next)
      requestAnimationFrame(() => {
        textarea.selectionStart = textarea.selectionEnd = selectionStart + 1
      })
      return
    }

    if (event.shiftKey) return
    if (sendDisabled) return

    event.preventDefault()
    void handleSubmit()
  }

  const renderModelSelect = (location: 'header' | 'composer') => (
    <div
      className={`model-select-shell${card.agentEngine ? ' has-agent-engine' : ''}${location === 'composer' ? ' composer-model-select is-composer-anchor' : ''}${showCardProfilePicker && pinnedCardProfile ? ' has-card-profile' : ''}`}
      ref={modelMenuRef}
    >
      <button
        ref={attachModelSelectWheel}
        type="button"
        className={`model-select${modelMenuOpen ? ' is-open' : ''}${showCardProfilePicker && pinnedCardProfile ? ' has-card-profile' : ''}`}
        aria-label={text.statusModel}
        aria-haspopup="listbox"
        aria-expanded={modelMenuOpen}
        title={card.agentEngine && displayedModelOption
          ? 'Pi · ' + getModelOptionLabel(displayedModelOption)
          : text.statusModel}
        draggable={false}
        disabled={card.status === 'streaming'}
        onClick={(event) => {
          event.stopPropagation()
          setModelMenuStyle(null)
          setModelMenuOpen((prev) => !prev)
        }}
      >
        {displayedModelOption ? (
          <>
            {getModelOptionIcon(displayedModelOption)}
            <span className="model-select-label">
              {card.agentEngine ? (card.agentEngine === 'pi-chat' && card.provider === 'codex' ? 'Pi Chat · ' : 'Pi · ') : ''}
              {getModelOptionLabel(displayedModelOption)}
            </span>
            {showCardProfilePicker && pinnedCardProfile ? (
              <span className="model-select-profile">{getProviderProfileLabel(pinnedCardProfile)}</span>
            ) : null}
          </>
        ) : null}
      </button>
      {modelMenuOpen && typeof document !== 'undefined'
        ? createPortal(
            <div
              ref={modelDropdownRef}
              className="model-dropdown-menu"
              role="listbox"
              style={
                modelMenuStyle
                    ? {
                        position: 'fixed',
                        top: `${modelMenuStyle.top}px`,
                        left: `${modelMenuStyle.left}px`,
                        minWidth: `${menuMinWidth}px`,
                        maxWidth: `${menuMaxWidth}px`,
                        maxHeight: `${menuMaxHeight}px`,
                      }
                  : {
                      position: 'fixed',
                      top: '0px',
                      left: '0px',
                      minWidth: `${menuMinWidth}px`,
                      visibility: 'hidden',
                    }
              }
            >
              <ModelQuota english={language === 'en'} onResize={updateModelMenuPosition}
                accountIds={accountIds} provider={effectiveProvider}
                key={[accountIds.claude, accountIds.codex, accountIds.gemini].join('|')} />
              {selectOptions.map((option) => {
                const value = `${option.provider}:${option.model}`
                const label = getModelOptionLabel(option)
                return (
                  <button
                    key={value}
                    type="button"
                    role="option"
                    className={`model-dropdown-option${value === selectValue ? ' is-selected' : ''}`}
                    aria-selected={value === selectValue}
                    onClick={(event) => {
                      event.stopPropagation()
                      applyModelPickerOption(option)
                      setModelMenuStyle(null)
                      setModelMenuOpen(false)
                    }}
                  >
                    {getModelOptionIcon(option)}
                    <span>{label}</span>
                  </button>
                )
              })}
              {showCardProfilePicker ? (
                <div className="model-dropdown-section" role="group" aria-label={text.cardProfileSection}>
                  <div className="model-dropdown-section-title">{text.cardProfileSection}</div>
                  {[
                    { id: '', label: text.cardProfileFollowGlobal, detail: getProviderProfileLabel(
                      cardProviderProfiles.find((profile) => profile.id === activeProviderProfileId) ?? { name: '', baseUrl: '' },
                    ), official: false },
                    ...cardProviderProfiles.map((profile) => ({ id: profile.id, label: getProviderProfileLabel(profile), detail: '', official: isCliLoginProfile(profile) })),
                  ].map((entry) => {
                    const selected = (card.profileId ?? '') === entry.id
                    return (
                      <button
                        key={`profile:${entry.id}`}
                        type="button"
                        role="option"
                        className={`model-dropdown-option is-profile${selected ? ' is-selected' : ''}`}
                        aria-selected={selected}
                        onClick={(event) => {
                          event.stopPropagation()
                          if (!selected) onPatchCard({ profileId: entry.id || undefined })
                          setModelMenuStyle(null)
                          setModelMenuOpen(false)
                        }}
                      >
                        <span>{entry.label}</span>
                        {entry.detail ? <span className="model-dropdown-option-detail">{entry.detail}</span> : null}
                        {entry.official && effectiveProvider !== 'gemini' ? (
                          <ProfileQuotaHint provider={effectiveProvider} en={language === 'en'} onResize={updateModelMenuPosition}
                            accountId={isProviderAccount(entry.id) ? entry.id : undefined} />
                        ) : null}
                      </button>
                    )
                  })}
                </div>
              ) : null}
            </div>,
            document.body,
          )
        : null}
    </div>
  )

  return (
    <MessageFileOpenContext.Provider value={messageFileOpenValue}>
    <article
      className={`card-shell${isCollapsed ? ' is-collapsed' : ''}${hasFloatingUi ? ' has-floating-ui' : ''}${usesPaneChrome ? ' is-pane-embedded' : ''}${statusClass}`}
      style={isCollapsed ? undefined : { height: '100%' }}
      onPointerDownCapture={() => {
        if (card.unread || card.completionGlow) onMarkRead()
      }}
      onFocusCapture={() => {
        if (card.unread || card.completionGlow) onMarkRead()
      }}
      onInputCapture={() => {
        if (card.unread || card.completionGlow) onMarkRead()
      }}
      onClickCapture={(event) => {
        if (card.unread || card.completionGlow) onMarkRead()
        // Recover focus based on the *current* focus state, not a shared
        // last-focused-card flag: the flag drifts out of sync once focus leaves
        // the textarea (header control, blur, etc.) while still pointing at this
        // card, which then blocks the click-capture rescue and leaves the
        // composer un-clickable. Rescue whenever the click lands inside this
        // card's composer and the textarea is not already focused.
        const textarea = textareaRef.current
        // Composer-owned controls (wake-timer <select>, buttons) keep their own
        // focus; refocusing the textarea here closed the select popup instantly.
        const clickedInComposer = shouldRescueComposerFocusOnClick(
          event.target instanceof Element ? event.target : null,
        )
        if (
          !isToolCard &&
          textarea &&
          clickedInComposer &&
          document.activeElement !== textarea
        ) {
          requestAnimationFrame(() => textareaRef.current?.focus())
        }
      }}
    >
      {!usesPaneChrome && card.unread && <span className="card-unread-dot" />}
      {showsCardHeader ? (
        <header
          className="card-header"
          onClick={(event) => {
            if (!usesPaneChrome && !isCardHeaderControlTarget(event.target)) {
              onToggleCollapsed()
            }
          }}
        >
          <div className="card-title-row">
            <div className="card-actions">
              {showsHeaderModelSelect ? renderModelSelect('header') : null}

              {showsCardTitle ? (
                editingTitle ? (
                  <input
                    ref={titleInputRef}
                    className="card-title-input"
                    value={editingTitleValue}
                    onChange={(e) => setEditingTitleValue(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        onChangeTitle(editingTitleValue.trim())
                        setEditingTitle(false)
                      }
                      if (e.key === 'Escape') setEditingTitle(false)
                    }}
                    onBlur={() => {
                      onChangeTitle(editingTitleValue.trim())
                      setEditingTitle(false)
                    }}
                  />
                ) : (
                  <h2
                    className={`card-title${!card.title && !isMusicToolCard ? ' is-placeholder' : ''}`}
                    data-card-header-control="true"
                    onClick={(event) => {
                      event.stopPropagation()
                      startTitleEditing()
                    }}
                  >
                    {displayTitle}
                  </h2>
                )
              ) : null}

              {isGitToolCard && gitInfo ? (
                <div className="git-header-info">
                  <span className="git-header-repo">{gitInfo.repoName}</span>
                  <span className="git-header-sep" aria-hidden="true">/</span>
                  <span className="git-header-branch">{gitInfo.branch}</span>
                </div>
              ) : null}

              {showsAdminAccessBadge ? (
                <span
                  className="card-admin-access-badge"
                  title={text.adminAccessBadgeTitle}
                  aria-label={text.adminAccessBadgeTitle}
                >
                  <ShieldIcon />
                </span>
              ) : null}

            </div>
          </div>
        </header>
      ) : null}

      {!usesPaneChrome ? (
        <IconButton
          label={text.deleteCard}
          className="card-close-button"
          data-card-header-control="true"
          onClick={handleRemoveClick}
        >
          <CloseIcon />
        </IconButton>
      ) : null}

      {isGitToolCard && (
        <div style={isCollapsed ? { display: 'none' } : { display: 'contents' }}>
          <GitToolCard
            workspacePath={workspacePath}
            language={language}
            gitAgentModel={gitAgentModel}
            systemPrompt={systemPrompt}
            modelPromptRules={modelPromptRules}
            codexChatSettings={codexChatSettings}
            crossProviderSkillReuseEnabled={crossProviderSkillReuseEnabled}
            isActive={!suspendPaneRuntimeEffects}
            requestedHeight={card.size ?? 440}
            onAgentPanelToggle={setGitAgentPanelOpen}
            onGitInfoChange={setGitInfo}
            onOpenFile={openFileCallback}
            onOpenAgentSession={onOpenAgentSession}
          />
        </div>
      )}

      {isMusicToolCard && (
        <div style={isCollapsed ? { display: 'none' } : { display: 'contents' }}>
          <MusicCard workspacePath={workspacePath} language={language} showAlbumCover={musicAlbumCoverEnabled} onTitleChange={setMusicTitleOverride} />
        </div>
      )}

      {isWhiteNoiseCard && (
        <div style={isCollapsed ? { display: 'none' } : { display: 'contents' }}>
          <WhiteNoiseCard language={language} />
        </div>
      )}

      {isWeatherCard && (
        <div style={isCollapsed ? { display: 'none' } : { display: 'contents' }}>
          <WeatherCard language={language} city={weatherCity} />
        </div>
      )}

      {isStickyNoteCard && (
        <div style={isCollapsed ? { display: 'none' } : { display: 'contents' }}>
          <StickyNoteCard
            cardId={card.id}
            content={card.stickyNote}
            workspacePath={workspacePath}
            noteId={card.stickyNoteId ?? card.id}
            title={card.title || text.stickyNoteTitle}
            archivedContent={stickyNoteArchivedContent}
            archivedViewState={card.stickyNoteViewState ?? stickyNoteArchivedViewState}
            language={language}
            onChange={onStickyNoteChange}
            onViewStateChange={(viewState) => onPatchCard({ stickyNoteViewState: viewState })}
            onBindNote={(nextNoteId, nextTitle, nextContent) => onPatchCard({
              stickyNoteId: nextNoteId,
              title: nextTitle,
              stickyNote: nextContent,
            })}
            onChangeTitle={onChangeTitle}
          />
        </div>
      )}


      {isStatsCard && !isCollapsed && <StatsCard language={language} />}

      {isFileTreeCard && !isCollapsed && (
        <FileTreeCard
          cardId={card.id}
          workspacePath={workspacePath}
          language={language}
          onOpenFile={handleOpenWorkspaceFile}
        />
      )}

      {isBrainstormCard && !isCollapsed && (
        <BrainstormCard
          card={card}
          language={language}
          systemPrompt={systemPrompt}
          modelPromptRules={modelPromptRules}
          codexChatSettings={codexChatSettings}
          crossProviderSkillReuseEnabled={crossProviderSkillReuseEnabled}
          providerReady={providerReady}
          workspacePath={workspacePath}
          requestModel={brainstormRequestModel}
          onDraftChange={onDraftChange}
          onChangeTitle={onChangeTitle}
          onPatchCard={onPatchCard}
        />
      )}

      {isTextEditorCard && !isCollapsed && (
        <TextEditorCard
          workspacePath={workspacePath}
          filePath={card.stickyNote}
          language={language}
        />
      )}

      {isImageEditorCard && !isCollapsed && (
        <ImageEditorCard
          workspacePath={workspacePath}
          filePath={card.stickyNote}
          language={language}
        />
      )}

      {/* Board items keep running while this tab is hidden: their cards belong
          to the column, not to this subtree, so unmounting the board body never
          touches a running stream and no hidden-body opt-in is needed
          (contrast pitfall 135, where the tool runtime lived inside the body). */}
      {isAutomationBoardCard && !isCollapsed && automationBoardProps && (
        <AutomationBoardCard {...automationBoardProps} />
      )}


      {!isCollapsed && (
        <>
          {!isToolCard && !deferInactivePaneChatBody && (
            <>
              {repeatLoopControlsAutomation || card.repeatLoopBatch ? (
                <RepeatLoopStatus
                  card={card}
                  onContinueLoopRun={onContinueLoopRun}
                  active={repeatLoopControlsAutomation}
                  language={language}
                  workspacePath={workspacePath}
                />
              ) : null}
              <ChatTranscript
                quickMessages={quickMessages}
                onReflect={handleReflect}
                isActive={!suspendPaneRuntimeEffects}
                language={language}
                workspacePath={workspacePath}
                cardStatus={card.status}
                recoveryStatus={recoveryStatus}
                childTabs={childTabs}
                onOpenChildTab={onOpenChildTab}
                onReturnToParent={onReturnToParent}
                onManualRecoverStream={showManualStreamRecovery ? onManualRecoverStream : undefined}
                messages={card.messages}
                messageListRef={messageListRef}
                renderableMessages={renderableMessages}
                earlierHistoryHit={historyFocus && !card.messages.includes(historyFocus) ? historyFocus : undefined}
                restoreBottomSpacerPx={restoredScrollSpacerPx}
                compactionBannerCopy={compactionBannerCopy}
                collapsedGroups={collapsedGroups}
                readingTools={reading?.tools}
                showsWakeTimerStatus={showsWakeTimerEmptyState}
                wakeTimerQueueLength={wakeTimerQueue.length}
                wakeTimerConditionText={wakeTimerConditionText}
                wakeTimerPendingStatusLabel={text.wakeTimerPendingStatus}
                wakeTimerQueuePreviewText={wakeTimerQueuePreviewText}
                wakeTimerMode={wakeTimerMode}
                wakeTimerDurationMinutes={card.wakeTimerDurationMinutes ?? 30}
                wakeTimerNeighbourAvailable={Boolean(leftWakeTimerTarget)}
                wakeTimerTargetOptions={wakeTimerTargetOptions}
                wakeTimerTargetCardIds={card.wakeTimerTargetCardIds ?? []}
                wakeTimerPendingTargetIds={card.wakeTimerPendingTargetIds ?? []}
                wakeTimerExplicitTargets={card.wakeTimerExplicitTargets === true}
                wakeTimerWakeNowLabel={text.wakeTimerWakeNow}
                wakeTimerCancelLabel={text.wakeTimerCancel}
                showsQuickToolGrid={showsQuickToolGrid}
                quickToolEntries={quickToolEntries}
                emptyStateToolsLabel={text.emptyStateToolsLabel}
                askUserAnswers={askUserAnswers}
                onScroll={syncAutoScrollPreference}
                onRevealAllCompactedHistory={revealAllCompactedHistory}
                onRevealMoreCompactedHistory={revealNextCompactedHistoryBatch}
                onWakeTimerBatchNow={onWakeTimerBatchNow}
                onCancelWakeTimerBatch={handleCancelWakeTimerBatch}
                onChangeWakeTimerMode={handleChangeWakeTimerMode}
                onChangeWakeTimerTargetCardIds={handleChangeWakeTimerTargetCardIds}
                onChangeWakeTimerDurationMinutes={handleChangeWakeTimerDurationMinutes}
                onActivateQuickTool={activateQuickTool}
                onToggleToolGroup={toggleToolGroup}
                onSelectAskUserOption={handleSelectAskUserOption}
                onJumpToStickyMessageSource={jumpToStickyMessageSource}
                onOpenFile={openFileCallback}
                skillPaths={skillPaths}
                onForkConversation={onForkConversation}
              />

              <footer className="card-footer">
                {isActive && queuedSendSummary ? (
                  <QueuedSendNotice
                    key={card.id}
                    cardId={card.id}
                    queue={card.queuedSends}
                    summary={queuedSendSummary}
                    language={language}
                    onChange={onChangeQueuedSend}
                    onSendNow={onSendNextQueuedNow}
                    onCancel={onCancelQueuedSends}
                  />
                ) : null}
                <div className="composer" ref={composerRef}>
              {pendingAttachments.length > 0 ? (
                <div className="composer-attachment-list">
                  {pendingAttachments.map((attachment, index) => (
                    <div key={attachment.id} className={isPendingWav(attachment) ? 'composer-attachment-item is-audio' : 'composer-attachment-item'}>
                      {isPendingWav(attachment) ? (
                        <span className="wav-attachment" title={getPendingAttachmentFileName(attachment)}>
                          ♪ {getPendingAttachmentFileName(attachment)}
                        </span>
                      ) : (
                        <button
                          type="button"
                          className="composer-attachment-preview-trigger"
                          aria-label={getStructuredLabels(language).openDetails(
                            getPendingAttachmentFileName(attachment) || text.pastedImageAlt(index + 1),
                          )}
                          onClick={() =>
                            setComposerAttachmentPreview({
                              attachment,
                              altText: text.pastedImageAlt(index + 1),
                            })
                          }
                        >
                          <img
                            className="composer-attachment-image"
                            src={attachment.previewUrl}
                            alt={text.pastedImageAlt(index + 1)}
                          />
                        </button>
                      )}
                      <button
                        type="button"
                        className="composer-attachment-remove"
                        aria-label={text.removeAttachment}
                        title={text.removeAttachment}
                        onClick={() => removePendingAttachment(attachment.id)}
                      >
                        <CloseIcon />
                      </button>
                    </div>
                  ))}
                </div>
              ) : null}

              {composerAttachmentPreview ? (
                <ComposerAttachmentPreviewDialog
                  language={language}
                  preview={composerAttachmentPreview}
                  onClose={() => setComposerAttachmentPreview(null)}
                />
              ) : null}

              {showWakeNotice ? (
                <div className={`composer-wake-notice${wakeTimerLeftUnavailable ? ' is-warning' : ''}`}>
                  <span role="status">{text.wakeTimerLabel} · {nextWakeCondition}</span>
                  <button
                    type="button"
                    className="composer-queued-send-action"
                    onClick={() => {
                      onPatchCard({ wakeTimerActive: false, wakeTimerAutoActivated: false })
                      textareaRef.current?.focus()
                    }}
                  >
                    {text.wakeTimerTurnOff}
                  </button>
                </div>
              ) : null}

              {hasWakeTimerBatch && !showsWakeTimerEmptyState ? (
                <WakeTimerStatus
                  language={language}
                  queueLength={wakeTimerQueue.length}
                  conditionText={wakeTimerConditionText}
                  pendingStatusLabel={text.wakeTimerPendingStatus}
                  queuePreviewText={wakeTimerQueuePreviewText}
                  wakeTimerMode={wakeTimerMode}
                  wakeTimerDurationMinutes={card.wakeTimerDurationMinutes ?? 30}
                  neighbourAvailable={Boolean(leftWakeTimerTarget)}
                  targetOptions={wakeTimerTargetOptions}
                  targetCardIds={card.wakeTimerTargetCardIds ?? []}
                  pendingTargetIds={card.wakeTimerPendingTargetIds ?? []}
                  explicitTargets={card.wakeTimerExplicitTargets === true}
                  wakeNowLabel={text.wakeTimerWakeNow}
                  cancelLabel={text.wakeTimerCancel}
                  onChangeMode={handleChangeWakeTimerMode}
                  onChangeDurationMinutes={handleChangeWakeTimerDurationMinutes}
                  onChangeTargetCardIds={handleChangeWakeTimerTargetCardIds}
                  onWakeNow={onWakeTimerBatchNow}
                  onCancel={handleCancelWakeTimerBatch}
                />
              ) : null}

              {agentPendingText ? (
                <div
                  className="composer-queued-send composer-agent-pending"
                  role="status"
                  title={agentPendingText}
                >
                  <span className="composer-agent-pending-dot" aria-hidden="true" />
                  <span className="composer-queued-send-text">{agentPendingText}</span>
                  <button
                    type="button"
                    className="composer-queued-send-action"
                    onClick={handleAgentPendingCheckInNow}
                  >
                    {text.agentPendingCheckInNow}
                  </button>
                  <button
                    type="button"
                    className="composer-queued-send-action"
                    onClick={handleAgentPendingMarkDone}
                  >
                    {text.agentPendingMarkDone}
                  </button>
                </div>
              ) : null}

              <div
                className={`composer-input-row${composerFileDropActive ? ' is-file-drop-target' : ''}`}
                onDragOver={handleComposerDragOver}
                onDragLeave={handleComposerDragLeave}
                onDrop={handleComposerDrop}
              >
                {showsComposerModelSelect ? renderModelSelect('composer') : null}
                <textarea
                  ref={textareaRef}
                  // App 层靠它读「正在打、还没同步进 card.draft 的字」（草稿空闲 3 秒才同步，见 confident-close）。
                  data-composer-card-id={card.id}
                  className="control textarea"
                  rows={1}
                  placeholder={
                    !workspacePath.trim()
                      ? text.placeholderSetWorkspace
                      : providerReady
                        ? replySuggestion ? `Tab · ${replySuggestion}` : ''
                        : getCliMissingCopy(language, card.provider).placeholder
                  }
                  onFocus={providerReady ? undefined : () => dispatchCliMissing(card.provider)}
                  defaultValue={draftValueRef.current}
                  onChange={(event) => {
                    if (replySuggestion) setDismissedReply(latestReply?.id)
                    syncLocalDraft(event.target.value, (event.nativeEvent as InputEvent).isComposing)
                  }}
                  onPaste={handlePaste}
                  onCompositionStart={handleCompositionStart}
                  onCompositionEnd={handleCompositionEnd}
                  onBlur={handleComposerBlur}
                  onKeyDown={handleTextareaKeyDown}
                />
                <div className="composer-actions">
                  <ContextUsageIndicator
                    cardId={card.id}
                    messages={card.messages}
                    provider={card.provider}
                    streaming={card.status === 'streaming'}
                    sessionId={card.sessionId}
                    lightModel={lightUsageKey(card.model, localModelEntries)}
                    language={language}
                    autoCompactEnabled={autoCompactEnabled}
                    autoCompactThresholdPercent={autoCompactThresholdPercent}
                  />
                  {autoUrgeEnabled && effectiveUrge.active ? (
                    <span className="composer-auto-urge-status">{text.autoUrgeRunningStatus}</span>
                  ) : null}
                  <div className="composer-settings-shell" ref={settingsMenuRef}>
                    <IconButton
                      label={
                        reasoningKnobEnabled
                          ? text.reasoningKnobTitle(
                              reasoningKnobLabel,
                              reasoningKnobIndex >= 0 ? reasoningKnobIndex + 1 : null,
                              reasoningDialOptions.length,
                            )
                          : text.composerSettings
                      }
                      data-reasoning-effort={reasoningKnobEnabled ? reasoningValue : undefined}
                      className={`composer-settings-trigger${reasoningKnobEnabled ? ' is-reasoning-knob' : ''}${reasoningKnobEnabled && !reasoningThinkingActive ? ' is-thinking-off' : ''}${settingsMenuOpen ? ' is-open' : ''}${autoUrgeEnabled && effectiveUrge.active ? ' has-auto-urge' : ''}${wakeTimerEnabled && card.wakeTimerActive === true ? ' has-wake-timer' : ''}${repeatLoopControlsAutomation ? ' has-repeat-loop' : ''}`}
                      aria-expanded={settingsMenuOpen}
                      onClick={() => {
                        setSettingsMenuStyle(null)
                        setReasoningFlash(null)
                        setSettingsMenuOpen((prev) => !prev)
                      }}
                    >
                      {reasoningKnobEnabled ? (
                        <ReasoningKnobIcon
                          steps={reasoningDialOptions.length}
                          index={reasoningKnobIndex}
                          label={getReasoningShortLabel(reasoningValue)}
                        />
                      ) : (
                        <SlidersIcon />
                      )}
                    </IconButton>
                    {reasoningKnobEnabled && reasoningFlash && !settingsMenuOpen ? (
                      <span
                        key={reasoningFlash.seq}
                        className="composer-reasoning-flash"
                        aria-hidden="true"
                        onAnimationEnd={() => setReasoningFlash(null)}
                      >
                        {reasoningFlashText}
                      </span>
                    ) : null}
                  </div>
                  {settingsMenuOpen && typeof document !== 'undefined'
                    ? createPortal(
                        <div
                          ref={settingsDropdownRef}
                          className="composer-settings-menu"
                          style={
                            settingsMenuStyle
                              ? {
                                  position: 'fixed',
                                  top: `${settingsMenuStyle.top}px`,
                                  left: `${settingsMenuStyle.left}px`,
                                  maxWidth: `${settingsMenuStyle.maxWidth}px`,
                                  maxHeight: `${settingsMenuStyle.maxHeight}px`,
                                }
                              : {
                                  position: 'fixed',
                                  top: '0px',
                                  left: '0px',
                                  visibility: 'hidden',
                                }
                          }
                        >
                          {repeatLoopEnabled ? (
                            <div className="repeat-loop-settings-module">
                              <ComposerSettingsRow
                                className="repeat-loop-settings-row"
                                label={text.repeatLoopLabel}
                                hint={text.repeatLoopHint}
                              >
                                <input
                                  type="checkbox"
                                  className="composer-settings-checkbox"
                                  checked={card.repeatLoopActive === true}
                                  onChange={(event) =>
                                    onPatchCard({
                                      repeatLoopActive: event.target.checked,
                                      ...(event.target.checked && card.repeatLoopRemaining === 0
                                        ? { repeatLoopRemaining: undefined }
                                        : {}),
                                    })
                                  }
                                />
                              </ComposerSettingsRow>
                              {card.repeatLoopActive === true ? (
                                <ComposerSettingsRow
                                  className="repeat-loop-count-row"
                                  label={text.repeatLoopCountLabel}
                                  hint={text.repeatLoopCountHint}
                                >
                                  <input
                                    type="number"
                                    min={1}
                                    step={1}
                                    placeholder={text.repeatLoopCountUnlimited}
                                    value={card.repeatLoopRemaining ?? ''}
                                    onChange={(event) => {
                                      const value = Number.parseInt(event.target.value, 10)
                                      onPatchCard({
                                        repeatLoopRemaining: Number.isFinite(value) && value > 0 ? value : undefined,
                                      })
                                    }}
                                  />
                                </ComposerSettingsRow>
                              ) : null}
                            </div>
                          ) : null}
                          {wakeTimerEnabled ? (
                            <WakeTimerSettingsPanel
                              language={language}
                              context="tab"
                              card={card}
                              neighbourTarget={leftWakeTimerTarget ?? null}
                              targetOptions={wakeTimerTargetOptions}
                              workspaceAgentCount={workspaceWakeTimerAgentCount}
                              locked={hasWakeTimerBatch}
                              onPatch={onPatchCard}
                            />
                          ) : null}
                          <ComposerSettingsRow label={text.thinking} hint={text.thinkingHint}>
                            <input
                              type="checkbox"
                              className="composer-settings-checkbox"
                              checked={alwaysThinkingModel || card.thinkingEnabled !== false}
                              disabled={alwaysThinkingModel}
                              onChange={() => onToggleThinking()}
                            />
                          </ComposerSettingsRow>
                          <ComposerSettingsRow
                            as="div"
                            label={text.thinkingDepthLabel}
                            hint={text.thinkingDepthHint}
                          >
                            {/* 与看板模板面板同一条语义：碰这个控件即开思考，判据出口在
                                `shouldEnableThinkingForDepthChange`。
                                判据是"碰过"而不是"值变了"：`onChange` 只在值真的变了时才发，
                                而用户报障那张截图里卡上存的**就是**屏幕上灰着的那一档，
                                再选一次它浏览器一个事件都不发，思考仍然是关的（2026-08-16
                                发布前审计补的洞，`tests/thinking-depth-selectable.spec.ts`）。
                                三条路（pointerdown / keydown / change）都要挂：真实鼠标走
                                前者，键盘方向键走中间，而程序化 `selectOption` 只发 change。
                                这是 toggle 回调不是 patch，多调一次就会又关回去 —— 靠
                                `shouldEnableThinkingForDepthChange` 读**已更新**的 card 挡住：
                                pointerdown 开启后 React 先重渲染，随后的 change 判出 false。 */}
                            <select
                              data-setting="reasoning-defaults"
                              className={`reasoning-select${
                                alwaysThinkingModel || card.thinkingEnabled !== false
                                  ? ''
                                  : ' is-thinking-off'
                              }`}
                              value={reasoningValue}
                              title={
                                alwaysThinkingModel || card.thinkingEnabled !== false
                                  ? undefined
                                  : text.thinkingDepthInactiveHint
                              }
                              onPointerDown={() => {
                                if (
                                  shouldEnableThinkingForDepthChange(
                                    card.thinkingEnabled,
                                    alwaysThinkingModel && !noneUnsupportedModel,
                                  )
                                ) {
                                  onToggleThinking()
                                }
                              }}
                              onKeyDown={(event) => {
                                // Tab / Esc 是路过和取消，不表达"我要调思考"。
                                if (event.key === 'Tab' || event.key === 'Escape') {
                                  return
                                }
                                if (
                                  shouldEnableThinkingForDepthChange(
                                    card.thinkingEnabled,
                                    alwaysThinkingModel && !noneUnsupportedModel,
                                  )
                                ) {
                                  onToggleThinking()
                                }
                              }}
                              onChange={(event) => {
                                onChangeReasoningEffort(event.target.value)
                                if (
                                  shouldEnableThinkingForDepthChange(
                                    card.thinkingEnabled,
                                    alwaysThinkingModel && !noneUnsupportedModel,
                                  )
                                ) {
                                  onToggleThinking()
                                }
                              }}
                            >
                              {reasoningOptions.map((option) => (
                                <option key={option.value} value={option.value}>
                                  {option.label}
                                </option>
                              ))}
                            </select>
                          </ComposerSettingsRow>
                          <ComposerSettingsRow
                            as="div"
                            label={engineText(language === 'en').engine}
                            hint={engineText(language === 'en').hint}
                          >
                            <select
                              className="reasoning-select composer-engine-select"
                              aria-label={engineText(language === 'en').engine}
                              disabled={card.status === 'streaming' || hasRunningSubagents || card.backgroundWorkPending || isAgentDeclaredPending(card)}
                              value={!card.agentEngine ? 'native' : card.provider === 'codex' ? card.agentEngine : 'pi'}
                              onChange={event => {
                                const value = event.target.value
                                if (value === 'setup') {
                                  setSettingsMenuOpen(false)
                                  openPiSetup?.()
                                  return
                                }
                                onPatchCard({ agentEngine: value === 'pi' || value === 'pi-chat' ? value : undefined })
                              }}
                            >
                              <option value="native">{engineText(language === 'en').native}</option>
                              {!openPiSetup || card.agentEngine ? <option value="pi">Pi</option> : null}
                              {card.provider === 'codex' && (!openPiSetup || card.agentEngine) ? <option value="pi-chat">Pi Chat</option> : null}
                              {openPiSetup ? <option value="setup">{engineText(language === 'en').setup}</option> : null}
                            </select>
                          </ComposerSettingsRow>
                          {!card.agentEngine && effectiveProvider === 'codex' && reasoningModel === 'gpt-6.3-astra' ? (
                            <ComposerSettingsRow
                              label={text.persistentLabel}
                              hint={text.persistentHint}
                            >
                              <input
                                type="checkbox"
                                className="composer-settings-checkbox"
                                checked={card.persistentMode === true}
                                onChange={(event) => onPatchCard({ persistentMode: event.target.checked })}
                              />
                            </ComposerSettingsRow>
                          ) : null}
                          {!card.agentEngine && effectiveProvider === 'codex' ? (
                            <SessionToggle
                              label={text.sessionFastLabel}
                              hint={text.sessionFastHint}
                              className="session-fast-select"
                              text={text}
                              project={localDefaults?.codexFastMode !== undefined}
                              value={card.codexFastMode}
                              globalValue={codexChatSettings.codexFastMode}
                              onChange={next => {
                                const global = codexChatSettings.codexFastMode
                                if ((next ?? global) && !(card.codexFastMode ?? global) &&
                                  !window.confirm(text.sessionFastConfirm)) return
                                onPatchCard({ codexFastMode: next })
                              }}
                            />
                          ) : null}
                          {!isToolCard && !card.agentEngine && card.provider === 'codex' ? (
                            <SessionToggle
                              label={text.replyLabel}
                              hint={text.replyHint}
                              className="session-reply-select"
                              text={text}
                              project={localDefaults?.replySuggestions !== undefined}
                              value={card.replySuggestions}
                              globalValue={codexChatSettings.replySuggestions ?? true}
                              onChange={replySuggestions => onPatchCard({ replySuggestions })}
                            />
                          ) : null}
                          {!card.agentEngine && effectiveProvider === 'claude' ? (
                            <ComposerSettingsRow label={text.ultracodeLabel} hint={text.ultracodeHint}>
                              <input
                                type="checkbox"
                                className="composer-settings-checkbox"
                                checked={ultracodeChecked}
                                onChange={() =>
                                  onPatchCard(
                                    ultracodeChecked
                                      ? {
                                          ultracode: false,
                                          // 取消旧 'ultracode' 档位时落回它原本的超高档。
                                          ...(legacyUltracodeTier ? { reasoningEffort: 'xhigh' } : {}),
                                        }
                                      : { ultracode: true },
                                  )
                                }
                              />
                            </ComposerSettingsRow>
                          ) : null}
                          {card.provider === 'claude' ? (
                            <ComposerSettingsRow label={text.planMode} hint={text.planModeHint}>
                              <input
                                type="checkbox"
                                className="composer-settings-checkbox"
                                checked={card.planMode}
                                onChange={() => onTogglePlanMode()}
                              />
                            </ComposerSettingsRow>
                          ) : null}
                          {/* 超管权限没有 provider / 工具卡的门槛：任何会话都能开。
                              整个 composer 只在 !isToolCard 时渲染，所以工具卡拿不到
                              这一行，不需要再加条件。 */}
                          <ComposerSettingsRow
                            className={`composer-admin-access-row${card.adminAccess === true ? ' is-admin' : ''}`}
                            label={text.adminAccessLabel}
                            hint={text.adminAccessHint}
                          >
                            <input
                              type="checkbox"
                              className="composer-settings-checkbox"
                              checked={card.adminAccess === true}
                              onChange={() => onPatchCard({ adminAccess: !card.adminAccess })}
                            />
                          </ComposerSettingsRow>
                          <>
                            <ComposerSettingsRow
                              label={text.autoUrgeLabel}
                              hint={
                                autoUrgeEnabled
                                  ? text.autoUrgeHint
                                  : `${text.autoUrgeHint}\n${text.autoUrgeReenableHint}`
                              }
                            >
                              <input
                                type="checkbox"
                                className="composer-settings-checkbox"
                                data-setting="auto-urge"
                                checked={composerAutoUrgeChecked}
                                onChange={() => {
                                  const nextToggle = getNextAutoUrgeToggleState({
                                    featureEnabled: autoUrgeEnabled,
                                    chatActive: autoUrgeActive,
                                    status: card.status,
                                  })
                                  pendingImmediateAutoUrgeRef.current = nextToggle.shouldSendImmediately
                                  if (nextToggle.featureEnabled !== autoUrgeEnabled) {
                                    onSetAutoUrgeEnabled(nextToggle.featureEnabled)
                                  }
                                  setAutoUrgeActive(nextToggle.chatActive)
                                  onPatchCard({ autoUrgeActive: nextToggle.chatActive })
                                }}
                              />
                            </ComposerSettingsRow>
                            <ComposerSettingsRow
                              as="div"
                              label={text.autoUrgeTypesLabel}
                              hint={text.autoUrgeTypesHint}
                            >
                              <select
                                className="reasoning-select composer-auto-urge-profile-select"
                                value={effectiveAutoUrgeProfileId}
                                onChange={(event) => {
                                  const nextProfileId = event.target.value
                                  setSelectedAutoUrgeProfileId(nextProfileId)
                                  onPatchCard({ autoUrgeProfileId: nextProfileId })
                                }}
                                disabled={autoUrgeProfiles.length <= 1}
                              >
                                {autoUrgeProfiles.map((profile) => (
                                  <option key={profile.id} value={profile.id}>
                                    {profile.name}
                                  </option>
                                ))}
                              </select>
                            </ComposerSettingsRow>
                          </>
                        </div>,
                        document.body,
                      )
                    : null}
                  {showManualStreamRecovery ? (
                    <IconButton
                      label={text.streamRecoveryManualResume}
                      className="manual-stream-recovery-composer-button"
                      onClick={onManualRecoverStream}
                    >
                      <RefreshIcon />
                    </IconButton>
                  ) : null}
                  {card.status === 'streaming' ? (
                    <IconButton label={text.stopRun} {...stopRunPressHandlers}>
                      <StopIcon />
                    </IconButton>
                  ) : null}
                  <HoverTooltip content={sendButtonTooltip}>
                    <IconButton
                      label={sendButtonLabel}
                      tone="primary"
                      onClick={() => void handleSubmit()}
                      onContextMenu={handleSendButtonContextMenu}
                      disabled={sendDisabled}
                      title={sendButtonTooltip}
                    >
                      <SendIcon />
                    </IconButton>
                  </HoverTooltip>
                </div>
              </div>

              {pendingRouteSwitchNotice ? (
                <div
                  className="composer-attachment-note composer-route-switch-notice"
                  role="status"
                >
                  {pendingRouteSwitchNotice}
                </div>
              ) : null}

              {composerNotice ? (
                <div
                  className={`composer-attachment-note is-${composerNotice.tone}`}
                  role={composerNotice.tone === 'error' ? 'alert' : 'status'}
                >
                  {composerNotice.message}
                </div>
              ) : null}

              {slashMenu}
                </div>
              </footer>
            </>
          )}

        </>
      )}
    </article>
    {referenceLightbox ? (
      <ImageLightbox
        images={referenceLightbox.images}
        initialIndex={referenceLightbox.index}
        onClose={() => setReferenceLightbox(null)}
      />
    ) : null}
    </MessageFileOpenContext.Provider>
  )
}

export const ChatCard = memo(ChatCardView, areChatCardPropsEqual)
ChatCard.displayName = 'ChatCard'

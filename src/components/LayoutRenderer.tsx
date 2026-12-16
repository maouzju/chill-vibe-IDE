import {
  isLayoutNodeAllRemote,
  resolveVisibleSplitFlexes,
  useRemoteTabsHidden,
} from '../remote-tabs-visibility'
import type { ModelPickerCustomization } from '../../shared/models'
import type {
  AutoUrgeProfile,
  BoardColumn,
  ImageAttachment,
  LayoutNode,
  LocalModelEntry,
  ModelPromptRule,
  Provider,
  ProviderStatus,
  StickyNoteViewState,
} from '../../shared/schema'
import type { AppLanguage } from '../../shared/schema'
import type { CodexChatSettings } from '../../shared/codex-chat-settings'
import type { CardRecoveryStatus } from '../stream-recovery-feedback'
import type { QueuedSendHandler, QueuedSendSummary, SendMessageOptions } from './deferred-send-queue'
import type {
  AutomationBoardActions,
  AutomationBoardWorkspaceView,
} from './automation-board-host'
import type { GitAgentSessionHandle, GitAgentSessionRequest } from './git-operation-hub'
import type { SubagentTabSummary } from './subagent-cross-column-navigation'
import { PaneView } from './PaneView'
import { SplitResizeHandle } from './SplitResizeHandle'

type LayoutRendererProps = {
  column: BoardColumn
  subagentColumns?: BoardColumn[]
  node: LayoutNode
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
  onAddTab: (paneId: string) => void
  onSplitPane: (
    paneId: string,
    direction: 'horizontal' | 'vertical',
    placement?: 'before' | 'after',
    tabId?: string,
    newPaneId?: string,
  ) => void
  onSplitMoveTab: (
    sourcePaneId: string,
    targetPaneId: string,
    tabId: string,
    direction: 'horizontal' | 'vertical',
    placement: 'before' | 'after',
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
  onResizePane: (splitId: string, ratios: number[]) => void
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
  stickyNoteArchivedViewState?: StickyNoteViewState
  automationBoardActions?: AutomationBoardActions
  automationBoardWorkspace?: AutomationBoardWorkspaceView
  onPatchCard: (
    cardId: string,
    patch: Partial<
      Pick<
        BoardColumn['cards'][string],
        | 'status'
        | 'sessionId'
        | 'brainstorm'
        | 'autoUrgeActive'
        | 'autoUrgeProfileId'
        | 'repeatLoopActive'
        | 'wakeTimerActive'
        | 'wakeTimerMode'
        | 'wakeTimerDurationMinutes'
        | 'profileId'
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
  onOpenFile?: (paneId: string, relativePath: string, options?: { line?: number }) => void
  onOpenAgentSession?: (paneId: string, request: GitAgentSessionRequest) => boolean | GitAgentSessionHandle
  cardRecoveryStatuses?: ReadonlyMap<string, CardRecoveryStatus>
  queuedSendSummaries?: ReadonlyMap<string, QueuedSendSummary>
  getSubagentChildTabs?: (parentCardId: string) => SubagentTabSummary[]
  onNavigateToCard?: (cardId: string) => void
}

export const LayoutRenderer = ({
  column,
  subagentColumns,
  node,
  onResizePane,
  ...props
}: LayoutRendererProps) => {
  const remoteTabsHidden = useRemoteTabsHidden(column.id)
  if (node.type === 'split') {
    // 收起对方开的会话时，全是对方会话的分栏整块藏起来（display:none 保持挂载，会话照跑）；
    // 至少留一块可见，免得整列空掉。拖拽把手只留在两块相邻的可见分栏之间，比例下标才对得上。
    const hiddenChildren = node.children.map(
      (child) => remoteTabsHidden && isLayoutNodeAllRemote(child, column.cards),
    )
    if (hiddenChildren.every(Boolean)) {
      hiddenChildren.fill(false)
    }
    const visibleFlexes = resolveVisibleSplitFlexes(node.ratios, hiddenChildren)
    return (
      <div className="split-container" data-direction={node.direction}>
        {node.children.map((child, index) => [
          <div
            key={child.id}
            className="split-child"
            style={hiddenChildren[index] ? { display: 'none' } : { flex: visibleFlexes[index] ?? 1 }}
            data-remote-collapsed={hiddenChildren[index] ? 'true' : undefined}
          >
            <LayoutRenderer
              {...props}
              column={column}
              subagentColumns={subagentColumns}
              node={child}
              onResizePane={onResizePane}
            />
          </div>,
          index < node.children.length - 1 && !hiddenChildren[index] && !hiddenChildren[index + 1] ? (
            <SplitResizeHandle
              key={`${node.id}-handle-${child.id}`}
              direction={node.direction}
              splitId={node.id}
              index={index}
              ratios={node.ratios}
              onResize={onResizePane}
            />
          ) : null,
        ])}
      </div>
    )
  }

  return (
    <PaneView
      {...props}
      column={column}
      subagentColumns={subagentColumns}
      pane={node}
    />
  )
}

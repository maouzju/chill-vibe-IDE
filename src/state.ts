import { archiveIdleTabs, canArchiveDock, markViewedTabs, type ArchivedTab } from './idle-auto-archive'
import type { DockArchive } from '../shared/schema'
import {
  archiveCardsToHistory,
  archiveCardToHistory,
  createAutomationBoardItemCard,
  createCard,
  createId,
  createColumn,
  createDefaultAutomationBoardWorkspaceState,
  createDefaultPmState,
  createPane,
  createSplit,
  defaultProviderByIndex,
  getEffectiveCardModel,
  getConfiguredModel,
  getNewSessionModel,
  getCardPinnedProviderProfile,
  projectProfileId,
  getModelBoundProviderProfile,
  getFirstPane,
  getAutomationBoard,
  getLayoutTabIds,
  getOrderedColumnCards,
  getPreferredReasoningEffort,
  maxRecentWorkspaces,
  normalizeAppSettings,
  normalizeColumnWidth,
  normalizeLayoutNode,
  normalizeSplitRatios,
  rememberModelReasoningEffort,
  resetCardSessions,
  restoredHistoryDraft,
  resolveAutomationBoardReasoningEffort,
  touchState,
  upsertStickyNoteArchiveEntry,
  updateStickyNoteArchiveViewState,
} from '../shared/default-state'
import { providerSchema, isProviderAccount, selectedAccountId, isCliRoutingEnabledFor } from '../shared/schema'
import { createDefaultBrainstormState } from '../shared/brainstorm'
import {
  getRepeatLoopResult, isRepeatLoopRoundDue, recordRepeatLoopRound, withRepeatLoopPrefix, type RepeatLoopForkSource,
} from './components/repeat-loop'
import { automationBoardHasActiveRun } from './components/automation-board-transitions'
import { hasRunningSubagentsCached } from './components/layout-memoization'
import { retireUntrackedClaudeAgents } from '../shared/claude-agent-push'
import { getChatMessageAttachments } from '../shared/chat-attachments'
import { getDuplicateColumnTitle, getForkConversationTitle, getLocaleText, getWorkspaceTitle } from '../shared/i18n'
import {
  AUTOMATIONBOARD_TOOL_MODEL,
  buildLocalModelToken,
  localModelProvider,
  IMAGEEDITOR_TOOL_MODEL,
  isLocalModelToken,
  normalizeStoredModel,
  STICKYNOTE_TOOL_MODEL,
  TEXTEDITOR_TOOL_MODEL,
  TOOL_CARD_MODELS,
} from '../shared/models'
import {
  getWorkspaceEntryBaseName,
  normalizeWorkspaceRoot as normalizeWorkspacePathKey,
  isSameWorkspacePath,
  remapWorkspaceEntryPath,
} from './workspace-entry-remap'
import {
  ROUTE_SYNC_FROM_START,
  readRouteSessionSyncCursor,
  routeSessionSyncAfterAtKey,
  routeSessionSyncAfterKey,
  sessionModelKey,
  withoutRouteSessionSyncCursor,
} from './route-session-sync'
import type {
  AppSettings,
  AppState,
  AutomationBoard,
  AutomationBoardItem,
  AutomationBoardLane,
  AutomationBoardComposeDefaults,
  AutomationBoardLaneWidths,
  AutomationBoardTemplate,
  AutomationBoardWorkspaceState,
  BoardColumn,
  ChatCard,
  ChatMessage,
  ClosedWorkspaceSnapshot,
  LayoutNode,
  LocalModelEntry,
  PaneNode,
  Provider,
  ProviderProfile,
  RequestModelSettings,
  SessionHistoryEntry,
  SplitNode,
  WakeTimerMode,
} from '../shared/schema'
import { isDuplicateTrailingErrorMessage, stripConsecutiveDuplicateErrorMessages } from './fallback-retry'
import { automationBoardRequirementMaxChars, defaultAutoUrgeProfileId } from '../shared/schema'
import { isAgentDeclaredPending } from '../shared/agent-pending-marker'
import { mapScheduledRuns, rebindScheduledRun, settleScheduledRun } from './project-schedules'

type Placement = 'before' | 'after'

// 这里以前是一份手抄的第二名单，漏了自动化看板就把看板模型当成真模型记进
// settings/column（症状与实证见 shared/models.ts 的 TOOL_CARD_MODELS 注释）。
// 只引用，不重抄 —— 重抄就是下一次同样的 bug。
const toolCardModels = TOOL_CARD_MODELS

export const isUntouchedWorkspacePlaceholderColumn = (column: BoardColumn | undefined) => {
  if (!column) {
    return false
  }

  const cards = Object.values(column.cards)
  if (cards.length !== 1) {
    return false
  }

  const [card] = cards
  return Boolean(
    card &&
    !toolCardModels.has(card.model) &&
    card.status === 'idle' &&
    card.messages.length === 0 &&
    !card.draft.trim() &&
    (card.draftAttachments?.length ?? 0) === 0 &&
    (card.queuedSends?.length ?? 0) === 0 &&
    !card.sessionId &&
    !card.streamId &&
    !card.stickyNote?.trim(),
  )
}

/**
 * Whether a column's panes are actually on screen. Both places that reason
 * about "is the user looking at this card" (the stream-done unread decision and
 * the visible-pane auto-read sweep in App.tsx) must go through this, so a
 * docked column cannot be treated as visible by one and invisible by the other.
 *
 * This lives here rather than in pane-read-state.ts on purpose: that module
 * only knows layouts, and column-level docking is not a layout concern.
 */
/** 顶栏 chip 顺序：按 dockedOrder 升序；旧存档没有该字段的排最后，保持看板相对顺序。 */
export const selectDockedColumnsInOrder = <T extends Pick<BoardColumn, 'docked' | 'dockedOrder'>>(columns: T[]): T[] =>
  columns
    .map((column, index) => ({ column, index }))
    .filter(({ column }) => column.docked === true)
    .sort((a, b) => (a.column.dockedOrder ?? Infinity) - (b.column.dockedOrder ?? Infinity) || a.index - b.index)
    .map(({ column }) => column)

export const isColumnVisibleOnBoard = (
  column: Pick<BoardColumn, 'docked'>,
  boardTabActive: boolean,
): boolean => boardTabActive && column.docked !== true

export interface DockedColumnStatus {
  /** At least one card in the column is still streaming. */
  readonly running: boolean
  /** At least one card finished with output the user has not looked at yet. */
  readonly hasNewResult: boolean
}

/**
 * Aggregates a docked column's cards into the two signals its top-bar chip can
 * show. A docked column is invisible on the board, so without this the only way
 * to notice a run finishing is to restore the column and look — see
 * docs/specs/workspace-column-dock (the "no status badge" non-goal, lifted
 * 2026-09-10 at the user's request).
 *
 * The two flags are deliberately independent rather than one enum: a column can
 * have one card still streaming while an earlier one already finished unread,
 * and collapsing that into a single state would silently drop the finished one.
 */
export const selectDockedColumnActivity = (
  column: Pick<BoardColumn, 'cards' | 'layout'>,
  remoteTabsHidden = false,
) => {
  let running = false
  const unread: ChatCard[] = []

  // 症状（2026-10-09）: 收起的列亮蓝点，展开后没有任何带蓝点的窗口。
  // 根因: 存档里有不在 layout 任何 tab 里的游离卡带 unread=true（TaleCity 实测 2 张），
  //       自动已读只扫可见 pane 的活动 tab，永远清不掉它们。
  // 被否决的替代: 启动时清游离卡 —— 数据迁移风险大，且卡可能是用户想找回的会话。
  for (const id of new Set(getLayoutTabIds(column.layout))) {
    const card = column.cards[id]
    if (!card || (remoteTabsHidden && card.remoteDispatched)) continue
    // 症状（2026-10-14 用户报）: 主回合答完、子 agent 还在后台跑，收起后 chip 不呼吸，
    //   反而亮"有新结果"蓝点，看着像全干完了。
    // 根因: 这里只认 status==='streaming'；pane tab 早已额外认"idle 但子 agent 在跑"
    //   和"看板 running 道有活卡"（PaneView isStreaming），两处判据分了叉。
    // 被否决的替代: 认 backgroundWorkPending —— 它没有上界（会粘住），tab 也不认它；
    //   chip 必须与 tab 同判据，否则展开后 tab 不亮、chip 却在呼吸。
    // agent 显式声明的「未完成」有上界（到点自查），不会像原生 backgroundWorkPending 那样粘住。
    const cardRunning =
      card.status === 'streaming' ||
      (card.status === 'idle' && hasRunningSubagentsCached(card.messages)) ||
      (card.status === 'idle' && isAgentDeclaredPending(card)) ||
      automationBoardHasActiveRun(getAutomationBoard(card), column.cards)
    if (cardRunning) running = true
    // 症状（2026-09-10）: 收起的列偶尔亮"有新结果"，拖回来却没有没看过的回答。
    // 根因: 这里曾把 `completionGlow` 也当"有新结果"。可 glow 只在用户**触碰**卡片
    //       时清除（ChatCard pointerdown/focus/input/click），而"看板可见时自动已读"
    //       只清 `unread` —— 一张卡在用户眼前跑完、读了没点，glow 仍为 true，
    //       这时收起列就误报。glow 的语义是"没碰过"，不是"没看过"。
    // 被否决的替代: 让自动已读顺手清 glow —— 那会让板上的完成光效在用户没看到
    //       结果时就熄灭（比如卡在视口外的 pane 里跑完），改坏另一个信号。
    //       当初拿 glow 兜底是因为完成回调不知道列已收起、把活动 tab 上的卡记成
    //       unread=false；现在 isColumnVisibleOnBoard 让 `unread` 自己扛住这一幕。
    // 同一张卡还在跑子 agent 时，它的 unread 先不算新结果，跑完再亮 ——
    // 与卡片上 is-subagents-running 压过完成光一致。
    if (card.unread && !cardRunning) unread.push(card)
  }

  return { running, unread }
}

export const selectDockedColumnStatus = (
  column: Pick<BoardColumn, 'cards' | 'layout'>,
): DockedColumnStatus => {
  const { running, unread } = selectDockedColumnActivity(column)
  return { running, hasNewResult: unread.length > 0 }
}

const providerRoutingSignature = (settings: AppSettings, provider: Provider) => {
  const collection = settings.providerProfiles[provider]
  // Routing off uses the machine home. Never resume an isolated login's session in it.
  if (isProviderAccount(collection.activeProfileId) && !isCliRoutingEnabledFor(settings, provider)) return '\0\0'
  const activeProfile = collection.profiles.find((profile) => profile.id === collection.activeProfileId)

  return [
    collection.activeProfileId.trim(),
    activeProfile?.baseUrl.trim() ?? '',
    activeProfile?.apiKey.trim() ?? '',
  ].join('\0')
}

// 中转站寄存键：只放签名的短哈希，不把 baseUrl / apiKey 写进卡片（卡片会进历史、远程监工、导出）。
const hashRoutingSignature = (signature: string) => {
  let hash = 0x811c9dc5
  for (let index = 0; index < signature.length; index += 1) {
    hash ^= signature.charCodeAt(index)
    hash = Math.imul(hash, 0x01000193)
  }
  return (hash >>> 0).toString(16).padStart(8, '0')
}
const routeSessionStashPrefix = (provider: Provider) => `${provider}@route:`
const routeSessionStashKey = (provider: Provider, signature: string) =>
  `${routeSessionStashPrefix(provider)}${hashRoutingSignature(signature)}`
const routeSessionStashAfterKey = (key: string) => `${key}#after`
const routeSessionStashAfterAtKey = (key: string) => `${key}#afterAt`
const parkedProfileKey = (provider: Provider) => `${provider}#profile`
const parkedRouteKey = (provider: Provider) => `${provider}#route`

// 症状：2026-12-03 用户把 Claude 中转站 A→B→A 来回切了一次，所有 Claude 卡（含几天没动的
//   空闲卡）会话号全被清空；2026-12-05 用户追问：在 B 发过消息后再切回 A，只要能接回 A 的
//   原会话号，前面的前缀仍然一字不差，缓存照样能命中。
// 根因：换中转站时不能把 A 的原生会话带给 B，但切回 A 时旧逻辑把「在 B 跑过新会话的卡」的 A
//   寄存直接作废，导致只能新开会话 + 摘要重放，前缀断掉、缓存 100% 失效。
// 为什么这样修：离开某路由时把会话号、模型与当时的消息位置（#after / #afterAt）一起寄存在
//   card.providerSessions 里，不再清空别家的寄存；切回目标路由时恢复它的原生会话，若期间在
//   别家新增了消息，则把游标写到 @sync-after，下一次发送时把期间增量附在用户消息前发给原会话
//   （保住原前缀命中缓存）；期间没新增消息则纯净恢复。
// 卡片自己的路由签名（docs/specs/per-card-provider-profile）：卡钉住了可用的 profile 就用那个 profile，
// 切换服务商会替换卡上的 profileId；寄存的会话仍须按原来的钉选计算路由。
const cardRoutingSignature = (settings: AppSettings, card: ChatCard, provider: Provider,
  model = card.provider === provider ? card.model : card.providerSessions[sessionModelKey(provider)]) => {
  const pin = card.provider === provider ? card.profileId : card.providerSessions[parkedProfileKey(provider)]
  const engine = card.agentEngine === 'pi-chat' && provider !== 'codex' ? 'pi' : card.agentEngine
  if (engine && isLocalModelToken(model)) {
    // A parked Pi session is bound to the endpoint, even after switching away from the local model.
    const entry = settings.localModelEntries.find(item => buildLocalModelToken(item.id) === model)
    return JSON.stringify([engine, model, entry?.baseUrl, entry?.apiKey, entry?.harness, entry?.model])
  }
  const pinned = getCardPinnedProviderProfile(settings, provider, pin) ??
    (engine ? getModelBoundProviderProfile(settings, provider, model) : undefined)
  const signature = pinned
    ? [pinned.id, pinned.baseUrl.trim(), pinned.apiKey.trim()].join('\0')
    : providerRoutingSignature(settings, provider)
  // Preserve existing native stash keys. Different RPC engines never share an ID.
  return engine ? engine + '\0' + signature : signature
}

// 单张卡换中转站：切走时寄存会话与消息游标，切回时恢复原会话并在有新增消息时标记增量游标。签名没变原样返回。
const swapCardRouteSession = (
  card: ChatCard,
  provider: Provider,
  previousSignature: string,
  nextSignature: string,
): ChatCard => {
  if (previousSignature === nextSignature) {
    return card
  }
  const ownsProvider = card.provider === provider
  const currentSessionId = (ownsProvider ? card.sessionId : card.providerSessions[provider])?.trim() || undefined
  const currentSessionModel = ownsProvider ? card.sessionModel?.trim() || undefined : card.providerSessions[sessionModelKey(provider)]
  const previousKey = routeSessionStashKey(provider, previousSignature)
  const nextKey = routeSessionStashKey(provider, nextSignature)
  const existingSyncCursor = readRouteSessionSyncCursor(card.providerSessions, provider)
  const lastMessage = card.messages[card.messages.length - 1]

  const providerSessions = withoutRouteSessionSyncCursor({ ...card.providerSessions }, provider)
  delete providerSessions[provider]
  delete providerSessions[sessionModelKey(provider)]
  delete providerSessions[parkedRouteKey(provider)]

  if (currentSessionId) {
    providerSessions[previousKey] = currentSessionId
    if (currentSessionModel) {
      providerSessions[sessionModelKey(previousKey)] = currentSessionModel
    } else {
      delete providerSessions[sessionModelKey(previousKey)]
    }
    // 若当前会话自己就还带着未发出的同步游标（例如 A→B(聊了)→A(未发)→B），离开时必须沿用旧游标，
    // 否则 A 会误以为自己已经见过 B 聊过的那几轮。
    const stashAfterId = existingSyncCursor?.afterMessageId ?? lastMessage?.id ?? ROUTE_SYNC_FROM_START
    const stashAfterAt = existingSyncCursor ? existingSyncCursor.afterCreatedAt : lastMessage?.createdAt
    providerSessions[routeSessionStashAfterKey(previousKey)] = stashAfterId
    if (stashAfterAt) {
      providerSessions[routeSessionStashAfterAtKey(previousKey)] = stashAfterAt
    } else {
      delete providerSessions[routeSessionStashAfterAtKey(previousKey)]
    }
  }

  const restoredSessionId = providerSessions[nextKey]?.trim() || undefined
  const restoredSessionModel = providerSessions[sessionModelKey(nextKey)]?.trim() || undefined
  const restoredAfter = providerSessions[routeSessionStashAfterKey(nextKey)]?.trim() || undefined
  const restoredAfterAt = providerSessions[routeSessionStashAfterAtKey(nextKey)]?.trim() || undefined
  delete providerSessions[nextKey]
  delete providerSessions[sessionModelKey(nextKey)]
  delete providerSessions[routeSessionStashAfterKey(nextKey)]
  delete providerSessions[routeSessionStashAfterAtKey(nextKey)]

  if (restoredSessionId) {
    if (!ownsProvider) {
      providerSessions[provider] = restoredSessionId
      providerSessions[parkedRouteKey(provider)] = nextKey
      if (restoredSessionModel) providerSessions[sessionModelKey(provider)] = restoredSessionModel
    }
    const needsCatchUp =
      Boolean(restoredAfter) &&
      card.messages.length > 0 &&
      (restoredAfter === ROUTE_SYNC_FROM_START || lastMessage?.id !== restoredAfter)
    if (needsCatchUp && restoredAfter) {
      providerSessions[routeSessionSyncAfterKey(provider)] = restoredAfter
      if (restoredAfterAt) {
        providerSessions[routeSessionSyncAfterAtKey(provider)] = restoredAfterAt
      }
    }
  }

  const sessionId = ownsProvider ? restoredSessionId : card.sessionId
  const sessionModel = ownsProvider ? (restoredSessionId ? restoredSessionModel : undefined) : card.sessionModel
  const contextTransfer =
    card.contextTransfer?.sourceProvider === provider ? undefined : card.contextTransfer
  const providerSessionsChanged =
    Object.keys(providerSessions).length !== Object.keys(card.providerSessions).length ||
    Object.entries(providerSessions).some(([key, value]) => card.providerSessions[key] !== value)
  if (
    sessionId === card.sessionId &&
    sessionModel === card.sessionModel &&
    contextTransfer === card.contextTransfer &&
    !providerSessionsChanged
  ) {
    return card
  }

  return {
    ...card,
    sessionId,
    sessionModel,
    providerSessions,
    contextTransfer,
  }
}

const switchProviderNativeSessions = (
  state: AppState,
  provider: Provider,
  previousSettings: AppSettings,
  nextSettings: AppSettings,
): AppState => {
  const globalChanged =
    providerRoutingSignature(previousSettings, provider) !== providerRoutingSignature(nextSettings, provider)
  let cardsChanged = false
  const columns = state.columns.map((column) => {
    let columnChanged = false
    const cards = Object.fromEntries(
      Object.entries(column.cards).map(([cardId, card]) => {
        const nextCard = swapCardRouteSession(
          card,
          provider,
          cardRoutingSignature(previousSettings, card, provider),
          cardRoutingSignature(nextSettings, card, provider),
        )
        if (nextCard !== card) columnChanged = true
        return [cardId, nextCard]
      }),
    )
    if (!columnChanged) return column
    cardsChanged = true
    return { ...column, cards }
  })

  if (!cardsChanged && !globalChanged) {
    return state
  }

  return {
    ...state,
    columns: cardsChanged ? columns : state.columns,
    // 会话历史条目不带钉住信息，仍只在全局路由变化时清。
    sessionHistory: !globalChanged
      ? state.sessionHistory
      : state.sessionHistory.map((entry) => {
          // 归档时钉住了可用接口的条目，全局切换不影响它自己的会话。
          const clearsSession =
            entry.provider === provider &&
            Boolean(entry.sessionId) &&
            !getCardPinnedProviderProfile(previousSettings, provider, entry.profileId)
          const clearsTransfer = entry.contextTransfer?.sourceProvider === provider
          const parked = entry.providerSessions
          const clearsParked = Boolean(parked?.[provider] || readRouteSessionSyncCursor(parked, provider))
          const remaining = clearsParked ? withoutRouteSessionSyncCursor({ ...parked }, provider) : undefined
          if (remaining) {
            delete remaining[provider]
            delete remaining[sessionModelKey(provider)]
          }
          return clearsSession || clearsTransfer || clearsParked
            ? {
                ...entry,
                ...(remaining ? { providerSessions: remaining } : {}),
                ...(clearsSession ? { sessionId: undefined, sessionModel: undefined } : {}),
                ...(clearsTransfer ? { contextTransfer: undefined } : {}),
              }
            : entry
        }),
  }
}

// 本地模型条目换了端点/密钥/模型，指向它的卡必须丢掉原生 session —— 否则会把上一个端点
// 的 session id 发给下一个端点（provider profile 切换早就踩过这个坑，见上面的 routing
// signature）。这里刻意只清**指向该条目**的卡，而不是像 profile 那样整个 provider 清光：
// 条目是逐卡生效的，误清同 provider 的云端卡等于白丢一份上下文。
const clearLocalModelEntrySessions = (state: AppState, entryId: string): AppState => {
  const token = buildLocalModelToken(entryId)
  const entry = state.settings.localModelEntries.find(item => item.id === entryId)
  const provider = entry && localModelProvider(entry)
  const reset = <T extends ChatCard | SessionHistoryEntry>(row: T) => {
    if (row.model !== token) return row
    return {
      ...row,
      ...(provider && provider !== row.provider ? {
        provider,
        profileId: undefined,
        reasoningEffort: getPreferredReasoningEffort(state.settings, provider, token),
      } : {}),
      sessionId: undefined,
      sessionModel: undefined,
      providerSessions: {},
      contextTransfer: undefined,
    }
  }

  return {
    ...state,
    sessionHistory: state.sessionHistory.map(row => reset(row)),
    columns: state.columns.map(column => ({
      ...column,
      cards: Object.fromEntries(Object.entries(column.cards).map(([id, card]) => [id, reset(card)])),
    })),
  }
}

const localModelEntryRoutingChanged = (
  previous: AppSettings['localModelEntries'],
  entry: AppSettings['localModelEntries'][number],
) => {
  const existing = previous.find((candidate) => candidate.id === entry.id)
  if (!existing) {
    return false
  }

  return (
    existing.baseUrl !== entry.baseUrl ||
    existing.apiKey !== entry.apiKey ||
    existing.model !== entry.model ||
    existing.harness !== entry.harness
  )
}

const clearSessionsForRoutingChanges = (
  previous: AppState,
  next: AppState,
  providers: Provider[] = ['codex', 'claude', 'gemini'],
) =>
  previous.settings.providerProfiles === next.settings.providerProfiles &&
  providers.every(provider => providerRoutingSignature(previous.settings, provider) === providerRoutingSignature(next.settings, provider))
    ? next
    : providers.reduce(
        (current, provider) => switchProviderNativeSessions(current, provider, previous.settings, next.settings),
        next,
      )

export type IdeAction =
  | { type: 'replace'; state: AppState }
  | { type: 'addColumn'; column?: BoardColumn }
  | { type: 'duplicateColumn'; columnId: string }
  | {
      type: 'updateSettings'
      patch: Partial<
        Pick<
          AppSettings,
          | 'language'
          | 'theme'
          | 'customThemeBase'
          | 'customBaseColor'
          | 'accentColor'
          | 'activeTopTab'
          | 'editor'
          | 'uiScale'
          | 'fontFamily'
          | 'fontScale'
          | 'lineHeightScale'
          | 'resilientProxyEnabled'
          | 'fallbackRetryEnabled'
          | 'cliRoutingEnabled'
          | 'cliRoutingDisabledProviders'
          | 'resilientProxyStallTimeoutSec'
          | 'codexSilenceTimeoutMinutes'
          | 'resilientProxyFirstByteTimeoutSec'
          | 'resilientProxyMaxRetries'
          | 'musicAlbumCoverEnabled'
          | 'gitCardEnabled'
          | 'fileTreeCardEnabled'
          | 'stickyNoteCardEnabled'
          | 'automationBoardCardEnabled'
          | 'pmCardEnabled'
          | 'brainstormCardEnabled'
          | 'experimentalMusicEnabled'
          | 'experimentalWhiteNoiseEnabled'
          | 'experimentalWeatherEnabled'
          | 'experimentalStatsEnabled'
          | 'agentDoneSoundEnabled'
          | 'agentDoneSoundVolume'
          | 'allAgentsDoneSoundEnabled'
          | 'allAgentsDoneSoundVolume'
          | 'workspaceDoneSoundEnabled'
          | 'workspaceDoneSoundVolume'
          | 'crossProviderSkillReuseEnabled'
          | 'accessibilitySupportEnabled'
          | 'closeBehavior'
          | 'autoUrgeEnabled'
          | 'autoUrgeProfiles'
          | 'autoUrgeActiveProfileId'
          | 'autoUrgeMessage'
          | 'autoUrgeSuccessKeyword'
          | 'autoUrgeGlobalControlEnabled'
          | 'autoUrgeGlobalActive'
          | 'autoUrgeGlobalProfileId'
          | 'repeatLoopEnabled'
          | 'autoCompactEnabled'
          | 'autoCompactThresholdPercent'
          | 'projectSchedules'
          | 'projectProfiles'
          | 'projectPreferences'
          | 'wakeTimerEnabled'
          | 'wakeTimerDefaultMode'
          | 'wakeTimerDefaultDurationMinutes'
          | 'weatherCity'
          | 'promptVaultDismissedAt'
          | 'acknowledgedModelUpgrades'
          | 'seenDiscoveredModels'
          | 'systemPrompt'
          | 'modelPromptRules'
          | 'reflectionRules'
          | 'autoReflectionId'
          | 'reflectionEnabled'
          | 'codexPersonality'
          | 'codexFastMode'
          | 'replySuggestions'
          | 'agentOutsideWorkspaceWriteEnabled'
          | 'codexDestructiveCommandProtectionEnabled'
          | 'attackPatternProtectionEnabled'
          | 'memoryBudgetEnabled'
          | 'memoryBudgetMinFreeGb'
          | 'memoryBudgetMinCommitGb'
          | 'memoryBudgetMaxCpuPercent'
          | 'claudeMaxConcurrentSubagents'
          | 'providerFailoverEnabled'
          | 'providerFailoverMinutes'
          | 'defaultAdminAccess'
          | 'pinNewSessionDefaults'
          | 'codexIsolatedHomeEnabled'
          | 'computerUseEnabled'
          | 'desktopControlEnabled'
          | 'confidentCloseEnabled'
          | 'idleArchiveEnabled'
          | 'idleArchiveIncludeDrafts'
          | 'jevEnabled'
          | 'jevApiKey'
          | 'jevApiUrl'
          | 'gitAgentModel'
          | 'modelPickerVisibility'
          | 'modelPickerCustomModels'
          | 'providerProfiles'
        >
      >
    }
  | {
      type: 'updateRequestModels'
      patch: Partial<RequestModelSettings>
    }
  | {
      /** 卡上拧档位顺手记成该模型的新会话默认；开了 pinNewSessionDefaults 时不记。 */
      type: 'rememberModelReasoningEffort'
      provider: Provider
      model: string
      reasoningEffort?: string
    }
  | {
      /** 设置「默认思考档位」表的出口，不受 pinNewSessionDefaults 影响。 */
      type: 'setModelReasoningEffortDefault'
      provider: Provider
      model: string
      reasoningEffort: string
    }
  | {
      type: 'upsertProviderProfile'
      provider: Provider
      profile: ProviderProfile
    }
  | {
      type: 'removeProviderProfile'
      provider: Provider
      profileId: string
    }
  | {
      type: 'reorderProviderProfile'
      provider: Provider
      profileId: string
      targetProfileId: string
      placement: 'before' | 'after'
    }
  | {
      type: 'setActiveProviderProfile'
      provider: Provider
      profileId: string
    }
  | {
      // 单张卡改走另一个供应商配置；'' = 跟随全局（docs/specs/per-card-provider-profile）。
      type: 'setCardProviderProfile'
      columnId: string
      cardId: string
      profileId: string
    }
  | {
      type: 'setCardAgentEngine'
      columnId: string
      cardId: string
      agentEngine?: ChatCard['agentEngine']
    }
  | {
      type: 'upsertLocalModelEntry'
      entry: LocalModelEntry
    }
  | {
      type: 'removeLocalModelEntry'
      entryId: string
    }
  | { type: 'applyConfiguredModels' }
  | {
      type: 'updateColumn'
      columnId: string
      patch: Partial<Pick<BoardColumn, 'title' | 'provider' | 'workspacePath' | 'model'>>
    }
  | { type: 'setColumnWidth'; columnId: string; width: number }
  | { type: 'setColumnWidths'; widths: Array<{ columnId: string; width: number }> }
  | {
      type: 'reorderColumn'
      sourceColumnId: string
      targetColumnId: string
      placement: Placement
    }
  | { type: 'dockColumn'; columnId: string; targetColumnId?: string; placement?: 'before' | 'after' }
  | { type: 'undockColumn'; columnId: string }
  | { type: 'reorderDockedColumn'; columnId: string; targetColumnId: string; placement: 'before' | 'after' }
  | { type: 'removeColumn'; columnId: string; workspaceCloseId?: string }
  | {
      type: 'restoreClosedWorkspace'
      columnId: string
      snapshot: ClosedWorkspaceSnapshot
    }
  | {
      type: 'restoreLegacyClosedWorkspace'
      columnId: string
      workspacePath: string
      entries: SessionHistoryEntry[]
    }
  | {
      type: 'addTab'
      columnId: string
      paneId: string
      cardId?: string
      title?: string
      provider?: Provider
      model?: string
      reasoningEffort?: string
      stickyNote?: string
      adminAccess?: boolean
      spawnedByAgent?: boolean
      /** 别人经局域网派发链接开的会话（远程写命令执行器才会带）。 */
      remoteDispatched?: boolean
      parentCardId?: string
    }
  | {
      /** A workspace file/folder was renamed or moved: editor tabs follow it. */
      type: 'remapEditorTabPaths'
      workspacePath: string
      fromPath: string
      toPath: string
    }
  | {
      type: 'completeRepeatLoopRound'
      columnId: string
      cardId: string
      expectedHistoryKey: string
      archiveEntryId?: string
      archivedPrefix?: ChatMessage[]
    }
  | {
      type: 'splitPane'
      columnId: string
      paneId: string
      direction: SplitNode['direction']
      placement?: Placement
      tabId?: string
      newPaneId?: string
      splitId?: string
    }
  | {
      type: 'splitMoveTab'
      columnId: string
      sourcePaneId: string
      targetPaneId: string
      tabId: string
      direction: SplitNode['direction']
      placement?: Placement
      newPaneId: string
      splitId?: string
    }
  | { type: 'closeTabs'; columnId: string; paneId: string; tabs: { tabId: string; archiveEntryId: string }[] }
  | { type: 'closeTab'; columnId: string; paneId: string; tabId: string; archiveEntryId?: string }
  | { type: 'archiveIdleTabs'; items: ArchivedTab[] }
  | { type: 'archiveDock'; entry: DockArchive; column: BoardColumn }
  | { type: 'restoreDock'; key: string; column: BoardColumn }
  | {
      type: 'moveTab'
      sourceColumnId: string
      sourcePaneId: string
      tabId: string
      targetColumnId: string
      targetPaneId: string
      index?: number
    }
  | { type: 'reorderTab'; columnId: string; paneId: string; tabId: string; index: number }
  | { type: 'setActiveTab'; columnId: string; paneId: string; tabId: string }
  | { type: 'resizePane'; columnId: string; splitId: string; ratios: number[] }
  | { type: 'setCardDraft'; columnId: string; cardId: string; draft: string }
  | { type: 'clearStickyNoteArchive'; workspacePath: string }
  | {
      type: 'updateStickyNoteViewState'
      workspacePath: string
      viewState: { scrollTop: number; selectionStart: number; selectionEnd: number }
    }
  | { type: 'appendMessages'; columnId: string; cardId: string; messages: ChatMessage[] }
  | { type: 'upsertMessages'; columnId: string; cardId: string; messages: ChatMessage[] }
  | { type: 'stripDuplicateErrorMessages'; columnId: string; cardId: string }
  | { type: 'resetCardConversation'; columnId: string; cardId: string; title?: string }
  | {
      type: 'forkRepeatLoopRun'
      columnId: string
      cardId: string
      branchCardId: string
      run: number
      source: RepeatLoopForkSource
      forkedSessionId?: string
    }
  | {
      type: 'forkConversation'
      columnId: string
      cardId: string
      messageId: string
      // Native provider session copied for this fork (lossless path); absent
      // when the fork falls back to the seeded-transcript replay.
      forkedSessionId?: string
    }
  | {
      type: 'selectCardModel'
      columnId: string
      cardId: string
      provider: Provider
      model: string
      /**
       * 默认 true：用户在 UI 上亲手换模型，顺手记成新 tab 的继承链 —— lastModel
       * 与当前列种子。「设置→模型」里的全局默认不在这条链上，只由设置面板改
       * （pitfall #356）。
       *
       * 程序化调用（看板模板触发器）必须显式传 false —— 它在后台无人操作时替
       * 实例卡换模型，记住偏好就等于替用户改掉之后每个新 tab 的模型（pitfall 40 的反向）。
       */
      rememberGlobalPreference?: boolean
    }
  | {
      type: 'updateCard'
      columnId: string
      cardId: string
      patch: Partial<
        Pick<
          ChatCard,
          | 'title'
          | 'toolTabTitle'
          | 'tabPinned'
          | 'status'
          | 'sessionId'
          | 'sessionModel'
          | 'providerSessions'
          | 'streamId'
          | 'provider'
          | 'model'
          | 'reasoningEffort'
          | 'thinkingEnabled'
          | 'planMode'
          | 'codexFastMode'
          | 'ultracode'
          | 'persistentMode'
          | 'replySuggestions'
          | 'autoUrgeActive'
          | 'reflectionModel'
          | 'manualReflectionModel'
          | 'autoUrgeProfileId'
          | 'repeatLoopActive'
          | 'repeatLoopRemaining'
          | 'collapsed'
          | 'unread'
          | 'completionGlow'
          | 'backgroundWorkPending'
          | 'agentPendingReason'
          | 'agentPendingUntil'
          | 'agentPendingCheckIns'
          | 'stickyNote'
          | 'stickyNoteId'
          | 'stickyNoteViewState'
          | 'messages'
          | 'brainstorm'
          | 'draftAttachments'
          | 'queuedSends'
          | 'wakeTimerActive'
          | 'wakeTimerMode'
          | 'wakeTimerDurationMinutes'
          | 'wakeTimerQueuedSends'
          | 'wakeTimerArmedAt'
          | 'wakeTimerWakeAt'
          | 'wakeTimerPendingTargetIds'
          | 'wakeTimerCompleted'
          | 'wakeTimerExplicitTargets'
          | 'wakeTimerTargetCardIds'
        >
      >
    }
  | {
      type: 'appendAssistantDelta'
      columnId: string
      cardId: string
      messageId: string
      delta: string
      model?: string
    }
  | {
      type: 'finishStoppedStream'
      columnId: string
      cardId: string
      softInterrupted?: boolean
      stoppedMessage?: ChatMessage
      unread?: boolean
    }
  | { type: 'settleStreamActivities'; columnId: string; cardId: string }
  | { type: 'finishProjectScheduleRun'; columnId: string; cardId: string }
  | { type: 'retryProjectScheduleRun'; columnId: string; cardId: string; promptId: string }
  | { type: 'recordRecentWorkspace'; path: string }
  | { type: 'removeRecentWorkspaces'; paths: string[] }
  | { type: 'restoreSession'; columnId: string; entryId: string; paneId?: string }
  | { type: 'restoreSessionEntries'; entryIds: string[] }
  | { type: 'removeSessionHistory'; entryIds: string[] }
  | { type: 'importExternalSession'; columnId: string; paneId?: string; entry: SessionHistoryEntry; cardId?: string }
  | {
      type: 'createAutomationBoardItem'
      columnId: string
      boardCardId: string
      lane: AutomationBoardLane
      requirement: string
      index?: number
      provider?: Provider
      model?: string
      reasoningEffort?: string
      thinkingEnabled?: boolean
      planMode?: boolean
      wakeTimerActive?: boolean
      wakeTimerMode?: WakeTimerMode
      wakeTimerDurationMinutes?: number
      repeatLoopActive?: boolean
      repeatLoopRemaining?: number
      cardId?: string
      /** 由哪个模板实例化而来。手动新建的项留空，这是触发器防自触发的唯一依据。 */
      templateId?: string
      /** 实例化自带超管权限的模板时为 true —— "监工性"的全部就是这两个字段。 */
      adminAccess?: boolean
      spawnedByAgent?: boolean
      parentCardId?: string
    }
  | {
      type: 'setAutomationBoardItemLane'
      columnId: string
      boardCardId: string
      cardId: string
      lane: AutomationBoardLane
      index?: number
    }
  | {
      type: 'setAutomationBoardLaneWidths'
      columnId: string
      boardCardId: string
      /** `null` = 恢复均分，做法是删掉字段而不是写一份 {1,1,1}。 */
      widths: AutomationBoardLaneWidths | null
    }
  | {
      type: 'setAutomationBoardComposeDefaults'
      columnId: string
      boardCardId: string
      /** 面板一次只改一个字段，所以这里是 patch 不是整个对象。 */
      patch: Partial<AutomationBoardComposeDefaults>
    }
  | {
      type: 'setAutomationBoardDraft'
      columnId: string
      boardCardId: string
      draft: string
    }
  | {
      type: 'removeAutomationBoardItem'
      columnId: string
      boardCardId: string
      cardId: string
      deleteCard: boolean
    }
  | {
      /**
       * 清空一条泳道：项与它们的卡片一起删掉。
       *
       * 不是"循环发 N 次 removeAutomationBoardItem"：那样会产生 N 次 touchState、
       * N 次全列镜像与 N 次落盘，已完成道攒到几十项时点一下能卡住一整帧。
       */
      type: 'clearAutomationBoardLane'
      columnId: string
      boardCardId: string
      lane: AutomationBoardLane
    }
  | {
      type: 'stampAutomationBoardItem'
      columnId: string
      boardCardId: string
      cardId: string
      patch: { requirement?: string; startedAt?: string; completedAt?: string }
    }
  | {
      type: 'moveAutomationBoardItemToPane'
      columnId: string
      boardCardId: string
      cardId: string
      paneId: string
      index?: number
    }
  | {
      type: 'moveTabToAutomationBoard'
      columnId: string
      paneId: string
      tabId: string
      boardCardId: string
      lane: AutomationBoardLane
      index?: number
    }
  | { type: 'saveAutomationBoardTemplate'; workspacePath: string; template: AutomationBoardTemplate }
  | { type: 'removeAutomationBoardTemplate'; workspacePath: string; templateId: string }
  | { type: 'renameAutomationBoardTemplate'; workspacePath: string; templateId: string; name: string }
  | {
      type: 'updateAutomationBoardTemplate'
      workspacePath: string
      templateId: string
      patch: Partial<AutomationBoardTemplate>
    }
  | {
      type: 'setAutomationBoardTemplateInstance'
      workspacePath: string
      templateId: string
      cardId: string
    }

const clampInsertIndex = (index: number | undefined, length: number) => {
  if (typeof index !== 'number' || Number.isNaN(index)) {
    return length
  }

  return Math.max(0, Math.min(length, Math.trunc(index)))
}

const insertAt = (tabs: string[], tabId: string, index?: number) => {
  const nextTabs = tabs.filter((currentTabId) => currentTabId !== tabId)
  nextTabs.splice(clampInsertIndex(index, nextTabs.length), 0, tabId)
  return nextTabs
}

const getAutomationBoardCard = (column: BoardColumn | undefined, boardCardId: string) => {
  const card = column?.cards[boardCardId]
  return card?.model === AUTOMATIONBOARD_TOOL_MODEL && card.automationBoard ? card : undefined
}

/**
 * 把一个项放到目标泳道的指定位置。
 *
 * items 是**一个**扁平数组，泳道顺序 = 按 lane 过滤后的相对顺序。所以插入
 * 位置要先算出目标泳道内的绝对下标，再插进扁平数组，否则跨道拖拽的落点会
 * 相对错位。
 */
const placeAutomationBoardItem = (
  items: readonly AutomationBoardItem[],
  entry: AutomationBoardItem,
  index?: number,
): AutomationBoardItem[] => {
  const rest = items.filter((item) => item.cardId !== entry.cardId)
  const laneOffsets = rest.flatMap((item, position) => (item.lane === entry.lane ? [position] : []))
  const laneIndex = clampInsertIndex(index, laneOffsets.length)
  const insertPosition =
    laneIndex < laneOffsets.length
      ? laneOffsets[laneIndex]!
      : laneOffsets.length > 0
        ? laneOffsets[laneOffsets.length - 1]! + 1
        : rest.length

  const next = [...rest]
  next.splice(insertPosition, 0, entry)
  return next
}

const updateAutomationBoard = (
  state: AppState,
  columnId: string,
  boardCardId: string,
  patch: (board: AutomationBoard, column: BoardColumn) => AutomationBoard | null,
): AppState => {
  const column = state.columns.find((entry) => entry.id === columnId)
  const boardCard = getAutomationBoardCard(column, boardCardId)

  if (!column || !boardCard) {
    return state
  }

  const nextBoard = patch(boardCard.automationBoard!, column)
  if (!nextBoard) {
    return state
  }

  return touchState(
    updateColumn(state, columnId, (current) => ({
      ...current,
      cards: {
        ...current.cards,
        [boardCardId]: { ...current.cards[boardCardId]!, automationBoard: nextBoard },
      },
    })),
  )
}

/**
 * 默认值里带着内置的监工模板，但这**不会**把用户删掉的模板种回来：兜底只在
 * 这个工作区**根本没有状态条目**时走，而删模板的那一刻条目已经存在了（哪怕
 * templates 变成空数组）。"读不到"与"读到了一个空的"是两件事。
 */
const getAutomationBoardWorkspaceState = (
  state: AppState,
  workspacePath: string,
): AutomationBoardWorkspaceState =>
  state.automationBoards[workspacePath] ?? createDefaultAutomationBoardWorkspaceState()

const withAutomationBoardWorkspaceState = (
  state: AppState,
  workspacePath: string,
  patch: (current: AutomationBoardWorkspaceState) => AutomationBoardWorkspaceState,
): AppState => {
  if (!workspacePath.trim()) {
    return state
  }

  return touchState({
    ...state,
    automationBoards: {
      ...state.automationBoards,
      [workspacePath]: patch(getAutomationBoardWorkspaceState(state, workspacePath)),
    },
  })
}

/**
 * 一张卡被看板吸收时的"原始需求"。首条用户消息优先于草稿：跑过的会话里
 * 草稿可能是后来随手写的半句话，而监工要拿它跟交付情况比对。
 */
export const resolveAutomationBoardRequirementFromCard = (card: ChatCard): string => {
  const firstUserMessage = card.messages.find(
    (message) => message.role === 'user' && message.content.trim().length > 0,
  )

  return (firstUserMessage?.content ?? card.draft ?? '').slice(0, automationBoardRequirementMaxChars)
}

const duplicateChatMessage = (message: ChatMessage): ChatMessage => ({
  ...message,
  meta: message.meta ? { ...message.meta } : undefined,
})

const duplicateCardForColumn = (card: ChatCard): ChatCard => ({
  ...card,
  id: createId(),
  sessionId: undefined,
  sessionModel: undefined,
  providerSessions: {},
  streamId: undefined,
  status: 'idle',
  pm: card.pm ? { ...card.pm } : createDefaultPmState(),
  pmTaskCardId: '',
  pmOwnerCardId: '',
  repeatLoopActive: false,
  repeatLoopRemaining: undefined,
  repeatLoopBatch: undefined,
  wakeTimerActive: false,
  wakeTimerQueuedSends: [],
  wakeTimerArmedAt: undefined,
  wakeTimerWakeAt: undefined,
  wakeTimerPendingTargetIds: [],
  wakeTimerCompleted: undefined,
  messages: card.messages.map(duplicateChatMessage),
})

const duplicateLayoutForColumn = (
  layout: LayoutNode,
  duplicatedCardIds: ReadonlyMap<string, string>,
): LayoutNode => {
  if (layout.type === 'pane') {
    const tabs = layout.tabs.flatMap((tabId) => {
      const duplicatedTabId = duplicatedCardIds.get(tabId)
      return duplicatedTabId ? [duplicatedTabId] : []
    })

    const tabHistory = (layout.tabHistory ?? []).flatMap((tabId) => {
      const duplicatedTabId = duplicatedCardIds.get(tabId)
      return duplicatedTabId ? [duplicatedTabId] : []
    })

    return createPane(tabs, duplicatedCardIds.get(layout.activeTabId) ?? '', createId(), tabHistory)
  }

  return createSplit(
    layout.direction,
    layout.children.map((child) => duplicateLayoutForColumn(child, duplicatedCardIds)),
    layout.ratios,
    createId(),
  )
}

const duplicateColumnState = (
  column: BoardColumn,
  language: AppState['settings']['language'],
): BoardColumn => {
  const duplicatedCardIds = new Map<string, string>()
  const duplicatedCards = Object.fromEntries(
    Object.entries(column.cards).map(([cardId, card]) => {
      const duplicatedCard = duplicateCardForColumn(card)
      duplicatedCardIds.set(cardId, duplicatedCard.id)
      return [duplicatedCard.id, duplicatedCard]
    }),
  )

  return createColumn(
    {
      title: getDuplicateColumnTitle(language, column.title),
      provider: column.provider,
      workspacePath: column.workspacePath,
      model: column.model,
      width: column.width,
      layout: duplicateLayoutForColumn(column.layout, duplicatedCardIds),
      cards: duplicatedCards,
    },
    language,
  )
}

const ensurePane = (pane: PaneNode): PaneNode =>
  createPane(pane.tabs, pane.activeTabId, pane.id, pane.tabHistory)

export const findPaneInLayout = (layout: LayoutNode, paneId: string): PaneNode | null => {
  if (layout.type === 'pane') {
    return layout.id === paneId ? layout : null
  }

  for (const child of layout.children) {
    const pane = findPaneInLayout(child, paneId)
    if (pane) {
      return pane
    }
  }

  return null
}

export const findPaneForTab = (layout: LayoutNode, tabId: string): PaneNode | null => {
  if (layout.type === 'pane') {
    return layout.tabs.includes(tabId) ? layout : null
  }

  for (const child of layout.children) {
    const pane = findPaneForTab(child, tabId)
    if (pane) {
      return pane
    }
  }

  return null
}

export const findNodeParent = (
  layout: LayoutNode,
  nodeId: string,
): { parent: SplitNode; index: number } | null => {
  if (layout.type === 'pane') {
    return null
  }

  const directIndex = layout.children.findIndex((child) => child.id === nodeId)
  if (directIndex >= 0) {
    return { parent: layout, index: directIndex }
  }

  for (const child of layout.children) {
    const result = findNodeParent(child, nodeId)
    if (result) {
      return result
    }
  }

  return null
}

const firstPaneIn = (node: LayoutNode): PaneNode | null => {
  if (node.type === 'pane') return node
  for (const child of node.children) {
    const found = firstPaneIn(child)
    if (found) return found
  }
  return null
}

export const findAdjacentPane = (layout: LayoutNode, paneId: string): PaneNode | null => {
  const parentInfo = findNodeParent(layout, paneId)
  if (!parentInfo) return null
  const { parent, index } = parentInfo
  const siblingIndex = index + 1 < parent.children.length ? index + 1 : index - 1
  if (siblingIndex < 0 || siblingIndex >= parent.children.length) return null
  return firstPaneIn(parent.children[siblingIndex])
}

type PaneBounds = {
  pane: PaneNode
  left: number
  top: number
  width: number
  height: number
  area: number
}

const collectPaneBounds = (
  node: LayoutNode,
  left = 0,
  top = 0,
  width = 1,
  height = 1,
): PaneBounds[] => {
  if (node.type === 'pane') {
    return [
      {
        pane: node,
        left,
        top,
        width,
        height,
        area: width * height,
      },
    ]
  }

  const ratios = normalizeSplitRatios(node.ratios, node.children.length)
  let offset = 0

  return node.children.flatMap((child, index) => {
    const ratio = ratios[index] ?? 0

    if (node.direction === 'horizontal') {
      const childLeft = left + width * offset
      offset += ratio
      return collectPaneBounds(child, childLeft, top, width * ratio, height)
    }

    const childTop = top + height * offset
    offset += ratio
    return collectPaneBounds(child, left, childTop, width, height * ratio)
  })
}

const getPaneGapDistance = (source: PaneBounds, target: PaneBounds) => {
  const horizontalGap = Math.max(
    0,
    Math.max(source.left - (target.left + target.width), target.left - (source.left + source.width)),
  )
  const verticalGap = Math.max(
    0,
    Math.max(source.top - (target.top + target.height), target.top - (source.top + source.height)),
  )

  return Math.hypot(horizontalGap, verticalGap)
}

const getPaneCenterDistance = (source: PaneBounds, target: PaneBounds) => {
  const sourceCenterX = source.left + source.width / 2
  const sourceCenterY = source.top + source.height / 2
  const targetCenterX = target.left + target.width / 2
  const targetCenterY = target.top + target.height / 2

  return Math.hypot(sourceCenterX - targetCenterX, sourceCenterY - targetCenterY)
}

export const findNearestLargerPane = (layout: LayoutNode, paneId: string): PaneNode | null => {
  const panes = collectPaneBounds(layout)
  const source = panes.find(({ pane }) => pane.id === paneId)

  if (!source) {
    return null
  }

  const sourceArea = source.area
  const largerPanes = panes.filter(
    ({ pane, area }) => pane.id !== paneId && area > sourceArea + Number.EPSILON,
  )

  if (largerPanes.length === 0) {
    return null
  }

  let best = largerPanes[0]!
  let bestGapDistance = getPaneGapDistance(source, best)
  let bestCenterDistance = getPaneCenterDistance(source, best)

  for (let index = 1; index < largerPanes.length; index += 1) {
    const candidate = largerPanes[index]!
    const candidateGapDistance = getPaneGapDistance(source, candidate)
    const candidateCenterDistance = getPaneCenterDistance(source, candidate)

    const isBetter =
      candidateGapDistance < bestGapDistance - Number.EPSILON ||
      (Math.abs(candidateGapDistance - bestGapDistance) <= Number.EPSILON &&
        (candidateCenterDistance < bestCenterDistance - Number.EPSILON ||
          (Math.abs(candidateCenterDistance - bestCenterDistance) <= Number.EPSILON &&
            candidate.area > best.area + Number.EPSILON)))

    if (isBetter) {
      best = candidate
      bestGapDistance = candidateGapDistance
      bestCenterDistance = candidateCenterDistance
    }
  }

  return best.pane
}

const updateLayoutNode = (
  layout: LayoutNode,
  nodeId: string,
  updater: (node: LayoutNode) => LayoutNode,
): LayoutNode => {
  if (layout.id === nodeId) {
    return updater(layout)
  }

  if (layout.type === 'pane') {
    return layout
  }

  return {
    ...layout,
    children: layout.children.map((child) => updateLayoutNode(child, nodeId, updater)),
  }
}

const updatePaneNode = (
  layout: LayoutNode,
  paneId: string,
  updater: (pane: PaneNode) => PaneNode,
): LayoutNode =>
  updateLayoutNode(layout, paneId, (node) => (node.type === 'pane' ? updater(node) : node))

const updateSplitNode = (
  layout: LayoutNode,
  splitId: string,
  updater: (split: SplitNode) => SplitNode,
): LayoutNode =>
  updateLayoutNode(layout, splitId, (node) => (node.type === 'split' ? updater(node) : node))

const collapseLayout = (layout: LayoutNode, isRoot = true): LayoutNode => {
  if (layout.type === 'pane') {
    return ensurePane(layout)
  }

  const children = layout.children
    .map((child) => collapseLayout(child, false))
    .filter((child) => child.type !== 'pane' || child.tabs.length > 0)

  if (children.length === 0) {
    return isRoot ? createPane([], '', getFirstPane(layout).id) : createPane([])
  }

  if (children.length === 1) {
    return children[0]!
  }

  return createSplit(layout.direction, children, layout.ratios, layout.id)
}

export const removePaneFromLayout = (layout: LayoutNode, paneId: string): LayoutNode | null => {
  if (layout.type === 'pane') {
    return layout.id === paneId ? null : layout
  }

  const children = layout.children
    .map((child) => removePaneFromLayout(child, paneId))
    .filter((child): child is LayoutNode => child !== null)

  if (children.length === 0) {
    return null
  }

  if (children.length === 1) {
    return children[0]!
  }

  return createSplit(layout.direction, children, layout.ratios, layout.id)
}

export const insertPaneInSplit = (
  layout: LayoutNode,
  splitId: string,
  pane: PaneNode,
  index?: number,
): LayoutNode =>
  updateSplitNode(layout, splitId, (split) => {
    const children = [...split.children]
    children.splice(clampInsertIndex(index, children.length), 0, pane)
    return createSplit(split.direction, children, split.ratios, split.id)
  })

// 2026-12-17：逐段从头查找会为尾部回复反复读完全部历史。只判断存在性，
// 从尾部找即可；不能只信 active ID，恢复时对应气泡可能还没补回来。
export const hasChatMessageId = (messages: ChatMessage[], id: string) => {
  for (let index = messages.length - 1; index >= 0; index--) {
    if (messages[index]!.id === id) return true
  }
  return false
}

const upsertCardMessages = (messages: ChatMessage[], updates: ChatMessage[]) => {
  if (updates.length === 0) {
    return messages
  }

  const nextMessages = messages.slice()
  // 重连回放 320 项曾读 51,360 次旧 ID（2026-12-17）。倒序建表保留 findIndex
  // 的首次命中语义；实测约 8 项起建表才抵消分配成本，日常一两条仍直接查找。
  const positions = updates.length >= 8 ? new Map<string, number>() : null
  if (positions) {
    for (let index = messages.length - 1; index >= 0; index--) {
      positions.set(messages[index]!.id, index)
    }
  }

  for (const update of updates) {
    const existingIndex = positions
      ? positions.get(update.id) ?? -1
      : nextMessages.findIndex((message) => message.id === update.id)

    if (existingIndex < 0) {
      // 流式路径走 upsert 而不是 append，之前只在 append 去重，2026-11-12 截图连续 12 条
      // 「API Error: 400 上游已负载」照样堆满；新增条目同样按连续重复报错丢弃。
      if (isDuplicateTrailingErrorMessage(nextMessages, update)) {
        continue
      }
      positions?.set(update.id, nextMessages.length)
      nextMessages.push(update)
      continue
    }

    nextMessages[existingIndex] = {
      ...update,
      createdAt: nextMessages[existingIndex]?.createdAt ?? update.createdAt,
    }
  }

  return nextMessages
}

const appendUniqueCardMessages = (messages: ChatMessage[], additions: ChatMessage[]) => {
  if (additions.length === 0) {
    return messages
  }

  const seenIds = additions.length > 1 ? new Set(messages.map((message) => message.id)) : null
  let nextMessages = messages

  for (const addition of additions) {
    if (seenIds ? seenIds.has(addition.id) : hasChatMessageId(messages, addition.id)) {
      continue
    }

    seenIds?.add(addition.id)
    // 兜底重试每轮失败都会追加同一句报错；连续重复只留第一条（fallback-retry.ts）。
    if (isDuplicateTrailingErrorMessage(nextMessages, addition)) {
      continue
    }
    if (nextMessages === messages) nextMessages = messages.slice()
    nextMessages.push(addition)
  }

  return nextMessages
}

const settleStoppedStreamMessages = (messages: ChatMessage[]) => {
  let didChange = false

  const nextMessages = messages.map((message) => {
    if (typeof message.meta?.structuredData !== 'string') {
      return message
    }

    try {
      const payload = JSON.parse(message.meta.structuredData) as Record<string, unknown>
      let nextPayload: Record<string, unknown> | null = null
      if (message.meta.kind === 'command' && payload.status === 'in_progress') {
        nextPayload = {
          ...payload,
          status: 'declined',
        }
      } else if (
        message.meta.kind === 'agents' &&
        payload.view === 'status' &&
        Array.isArray(payload.agents) &&
        payload.agents.length > 0
      ) {
        // 症状：打断 Claude/Codex 会话后，这一轮派发过的子代理面板整个变成"暂无正在运行的子代理"，
        //   连已跑完的子代理和它们的活动记录都一起消失（2026-08-16 用户报"打断后子 agent 会丢失"）。
        // 根因：收尾时把 agents 数组清空成 []，而不是只收敛未完成项的状态。结构化卡片是这份名单的
        //   唯一载体，清空即等于永久删掉这一轮的子代理历史。
        // 被否决的替代：保持清空、让渲染层记住旧值——渲染层缓存重启即失效，且与同函数里 command 卡
        //   "in_progress → declined" 的收敛写法不一致。
        const priorAgents = payload.agents as Record<string, unknown>[]
        const settledAgents = priorAgents.map((agent) =>
          agent && (agent.status === 'running' || agent.status === 'pendingInit' || agent.status === 'reconnecting')
            ? { ...agent, status: 'interrupted' }
            : agent,
        )
        if (settledAgents.some((agent, index) => agent !== priorAgents[index])) {
          nextPayload = {
            ...payload,
            agents: settledAgents,
          }
        }
      }

      if (!nextPayload) return message
      didChange = true
      return {
        ...message,
        meta: {
          ...message.meta,
          structuredData: JSON.stringify(nextPayload),
        },
      }
    } catch {
      return message
    }
  })

  return didChange ? nextMessages : messages
}

const getAverageColumnWidth = (columns: BoardColumn[]) => {
  const widths = columns
    .map((column) => normalizeColumnWidth(column.width))
    .filter((width): width is number => width !== undefined)

  if (widths.length === 0) {
    return undefined
  }

  return normalizeColumnWidth(widths.reduce((sum, width) => sum + width, 0) / widths.length)
}

const sumColumnWidths = (widths: number[]) => widths.reduce((sum, width) => sum + width, 0)

const roundColumnWidthsToTotal = (widths: number[], targetTotal: number) => {
  const floors = widths.map((width) => Math.floor(width))
  const rounded = [...floors]
  const remainder = targetTotal - sumColumnWidths(floors)

  if (remainder <= 0) {
    return rounded
  }

  const byFraction = widths
    .map((width, index) => ({ index, fraction: width - floors[index]! }))
    .sort((left, right) => right.fraction - left.fraction || left.index - right.index)

  for (let index = 0; index < remainder; index += 1) {
    rounded[byFraction[index]?.index ?? 0] += 1
  }

  return rounded
}

const scaleColumnWidthsToTotal = (widths: number[], targetTotal: number) => {
  if (widths.length === 0) {
    return []
  }

  const currentTotal = sumColumnWidths(widths)
  if (currentTotal <= 0 || currentTotal === targetTotal) {
    return widths
  }

  return roundColumnWidthsToTotal(
    widths.map((width) => width * targetTotal / currentTotal),
    targetTotal,
  ).map((width) => normalizeColumnWidth(width) ?? width)
}

const redistributeWidthsAfterColumnRemoval = (columns: BoardColumn[], removedColumnId: string) => {
  const removedColumn = columns.find((column) => column.id === removedColumnId)
  if (!removedColumn) {
    return columns
  }

  const remainingColumns = columns.filter((column) => column.id !== removedColumnId)
  if (remainingColumns.length === 0) {
    return remainingColumns
  }

  const removedWidth = normalizeColumnWidth(removedColumn.width)
  const remainingWidths = remainingColumns.map((column) => normalizeColumnWidth(column.width))
  const canPreserveExplicitWidths =
    removedWidth !== undefined && remainingWidths.every((width): width is number => width !== undefined)

  if (!canPreserveExplicitWidths) {
    return remainingColumns.map((column) =>
      column.width === undefined
        ? column
        : {
            ...column,
            width: undefined,
          },
    )
  }

  const scaledWidths = scaleColumnWidthsToTotal(
    remainingWidths,
    sumColumnWidths(remainingWidths) + removedWidth,
  )

  return remainingColumns.map((column, index) => {
    const nextWidth = scaledWidths[index]
    if (column.width === nextWidth) {
      return column
    }

    return {
      ...column,
      width: nextWidth,
    }
  })
}

const archiveChats = (
  state: AppState,
  cards: readonly { card: ChatCard; entryId?: string; includeDraft?: boolean }[],
  workspacePath: string,
  workspaceCloseId?: string,
) => {
  const { sessionHistory, entryIds } = archiveCardsToHistory(
    state.sessionHistory, cards, workspacePath, workspaceCloseId, state.settings.language,
  )
  if (sessionHistory === state.sessionHistory) return state
  // 按归档动作本身绑定。计划常常每天创建同名会话，按标题或时间找会串到另一天。
  return mapScheduledRuns({ ...state, sessionHistory }, run => {
    const entryId = entryIds.get(run.cardId)
    return entryId && !run.entryId ? { ...run, entryId, outcome: run.outcome ?? 'stopped' } : run
  })
}

const updateColumn = (
  state: AppState,
  columnId: string,
  updater: (column: BoardColumn) => BoardColumn,
) => ({
  ...state,
  columns: state.columns.map((column) => (column.id === columnId ? updater(column) : column)),
})

const updateCard = (
  state: AppState,
  columnId: string,
  cardId: string,
  updater: (card: ChatCard) => ChatCard,
) =>
  updateColumn(state, columnId, (column) => {
    const current = column.cards[cardId]
    if (!current) {
      return column
    }

    const next = dropStaleAgentPendingDeclaration(updater(current))
    return {
      ...column,
      cards: {
        ...column.cards,
        [cardId]: next.wakeTimerCompleted && (next.status !== 'idle' || next.backgroundWorkPending)
          ? { ...next, wakeTimerCompleted: undefined }
          : next,
      },
    }
  })

// agent 声明的「未完成」只能挂在 backgroundWorkPending 上：~20 处结算路径都只写
// backgroundWorkPending: false，在这里统一带走声明字段，免得 tab 一直呼吸。
const dropStaleAgentPendingDeclaration = (card: ChatCard): ChatCard => {
  if (
    card.backgroundWorkPending === true ||
    (card.agentPendingReason === undefined && card.agentPendingUntil === undefined)
  ) {
    return card
  }
  const next = { ...card }
  delete next.agentPendingReason
  delete next.agentPendingUntil
  return next
}

const clearPmLinksForCardIds = (state: AppState, removed: ReadonlySet<string>) => ({
  ...state,
  columns: state.columns.map((column) => {
    let cards = column.cards
    for (const [cardId, card] of Object.entries(column.cards)) {
      const clearTask = removed.has(card.pmTaskCardId ?? '')
      const clearOwner = removed.has(card.pmOwnerCardId ?? '')
      if (!clearTask && !clearOwner) continue
      if (cards === column.cards) cards = { ...column.cards }
      cards[cardId] = {
        ...card,
        ...(clearTask ? { pmTaskCardId: '' } : {}),
        ...(clearOwner ? { pmOwnerCardId: '' } : {}),
      }
    }
    return cards === column.cards ? column : { ...column, cards }
  }),
})

const detachPmLinksForCardId = (state: AppState, cardId: string) => {
  const nextState = clearPmLinksForCardIds(state, new Set([cardId]))

  return {
    ...nextState,
    columns: nextState.columns.map((column) => {
      const card = column.cards[cardId]
      if (!card) {
        return column
      }

      if ((card.pmTaskCardId ?? '') === '' && (card.pmOwnerCardId ?? '') === '') {
        return column
      }

      return {
        ...column,
        cards: {
          ...column.cards,
          [cardId]: {
            ...card,
            pmTaskCardId: '',
            pmOwnerCardId: '',
          },
        },
      }
    }),
  }
}

const mergeSettings = (state: AppState, patch: Partial<AppSettings>) => ({
  ...state,
  settings: normalizeAppSettings({
    ...state.settings,
    ...patch,
    requestModels: patch.requestModels ?? state.settings.requestModels,
    modelPromptRules: patch.modelPromptRules ?? state.settings.modelPromptRules,
    modelReasoningEfforts: patch.modelReasoningEfforts ?? state.settings.modelReasoningEfforts,
    providerProfiles: patch.providerProfiles ?? state.settings.providerProfiles,
  }),
})

const applyRequestModelPatch = (state: AppState, patch: Partial<RequestModelSettings>) => {
  if (Object.keys(patch).length === 0) {
    return state
  }

  const nextRequestModels = {
    ...state.settings.requestModels,
    ...patch,
  }
  const updatedProviders = Object.keys(patch) as Provider[]
  const nextLastModel =
    state.settings.lastModel && updatedProviders.includes(state.settings.lastModel.provider)
      ? {
          provider: state.settings.lastModel.provider,
          model: nextRequestModels[state.settings.lastModel.provider],
        }
      : state.settings.lastModel
  const next = mergeSettings(state, {
    requestModels: nextRequestModels,
    lastModel: nextLastModel,
  })

  // Default-model changes only affect future chats: refresh the column's
  // remembered model (the seed for newly opened tabs) when it was just carrying
  // the previous default, but never touch already-open cards — their model and
  // session stay pinned to what the user sees.
  return {
    ...next,
    columns: next.columns.map((column) => {
      const providerWasUpdated = updatedProviders.includes(column.provider)
      const previousConfiguredModel = state.settings.requestModels[column.provider]
      const nextConfiguredModel = next.settings.requestModels[column.provider]
      const shouldUpdateColumnModel =
        providerWasUpdated && (column.model.trim().length === 0 || column.model === previousConfiguredModel)

      if (!shouldUpdateColumnModel) {
        return column
      }

      return {
        ...column,
        model: nextConfiguredModel,
      }
    }),
  }
}

const selectCardModel = (
  state: AppState,
  columnId: string,
  cardId: string,
  provider: Provider,
  model: string,
  // 换模型其实是个复合动作：改这张卡 + 作废旧 session + 记 lastModel + 挪列种子。
  // 只有最后两件是"用户亲手点的"才成立，所以程序化调用点用它把后半段关掉。
  rememberGlobalPreference = true,
) => {
  const column = state.columns.find((entry) => entry.id === columnId)
  const card = column?.cards[cardId]

  if (!column || !card) {
    return state
  }

  const normalizedModel = normalizeStoredModel(provider, model)
  // 开了「卡上改的只管这一张」就整条继承链都不记（SPEC pin-new-session-defaults）。
  const remembersNewSessionSeed = rememberGlobalPreference && !state.settings.pinNewSessionDefaults
  // 本地模型令牌不能写进新 tab 的继承链（lastModel / column.model）：条目一旦被删，
  // 之后新建的每张卡都会默认落到一个不存在的条目上 —— 和工具卡令牌进继承链时造出空壳卡
  // 是同一类问题。本地条目本来就是逐卡生效的（SPEC local-model-entries 需求 #4）。
  const shouldRememberLastModel =
    remembersNewSessionSeed &&
    normalizedModel.length > 0 &&
    !toolCardModels.has(normalizedModel) &&
    !isLocalModelToken(normalizedModel)
  // 症状：2026-09-02 用户实证「每次打新包之后设置里的 Claude 默认模型都被重置为 opus5」。
  // 根因：这里曾顺手 applyRequestModelPatch 把「设置→模型」的全局默认改成卡上刚选的模型；
  //   发版会话恰好总跑在 Opus 5 上，于是每次新包启动后进设置一看都是 opus5，被当成新包干的。
  //   落盘结果与设置面板亲手改完全一样（requestModels 与 lastModel 永远同步），事后无从分辨。
  // 被否决的替代：保留回写、只在设置面板提示"最近一次卡上选的模型也会成为默认" —— 用户
  //   认知里那个框只由设置面板改；而新 tab 的继承链（addTab / addColumn）本就只看 lastModel
  //   与列种子，不需要全局默认跟着走。见 AGENTS.md pitfall #356。
  const nextState = shouldRememberLastModel
    ? mergeSettings(state, { lastModel: { provider, model: normalizedModel } })
    : state
  const providerChanged = card.provider !== provider
  const previousEffectiveModel = getEffectiveCardModel(nextState.settings, card.provider, card.model)
  const nextEffectiveModel = getEffectiveCardModel(nextState.settings, provider, normalizedModel)
  const modelChanged = providerChanged || previousEffectiveModel !== nextEffectiveModel
  const hasTransferableContext = card.messages.some(
    (message) =>
      (message.role === 'user' || message.role === 'assistant') &&
      (message.content.trim().length > 0 ||
        Boolean(message.meta?.structuredData?.trim()) ||
        getChatMessageAttachments(message).length > 0),
  )
  const previousSessionId = card.sessionModel?.trim() === previousEffectiveModel
    ? card.sessionId?.trim() || undefined : undefined
  const chatSwitch = !toolCardModels.has(normalizedModel) && !toolCardModels.has(card.model)
  const compatible = (from: string, to: string) =>
    !isLocalModelToken(from) && !isLocalModelToken(to)
  const sourceAccountId = selectedAccountId(nextState.settings, card.provider, card.profileId)
  const existingTransfer = card.contextTransfer
  let sessionPatch: Pick<Partial<ChatCard>, 'sessionId' | 'sessionModel' | 'providerSessions' | 'contextTransfer' | 'profileId'> = {}
  const fromRoute = card.agentEngine && modelChanged && chatSwitch && !providerChanged
    ? cardRoutingSignature(nextState.settings, card, provider, previousEffectiveModel) : undefined
  const toRoute = fromRoute && cardRoutingSignature(nextState.settings, card, provider, nextEffectiveModel)
  if (fromRoute && toRoute && fromRoute !== toRoute) {
    const swapped = swapCardRouteSession(card, provider, fromRoute, toRoute)
    sessionPatch = {
      sessionId: swapped.sessionId, sessionModel: swapped.sessionId ? nextEffectiveModel : undefined,
      providerSessions: swapped.providerSessions,
      contextTransfer: hasTransferableContext
        ? { sourceProvider: provider, ...(sourceAccountId ? { sourceAccountId } : {}), sourceModel: previousEffectiveModel, sourceSessionId: previousSessionId }
        : undefined,
    }
  } else if (modelChanged && chatSwitch && !providerChanged && previousSessionId &&
      compatible(previousEffectiveModel, nextEffectiveModel)) {
    // Each CLI can resume its own tagged native conversation when only the model changes.
    // Do not replace a live session with an older anchor (pitfall #397).
    sessionPatch = {
      sessionModel: nextEffectiveModel,
      contextTransfer: existingTransfer?.sourceProvider === provider ? undefined : existingTransfer,
    }
  } else if (modelChanged && chatSwitch) {
    const saved = { ...card.providerSessions }
    // A → B → C → A 时 B 的钉选不能把 A 的原生会话带到另一接口。
    // 归档正文可能早于设置修改，恢复时也核对接口，不能只靠切配置时清理预览。
    const route = saved[parkedRouteKey(provider)]
    const routeMatches = !route || route === routeSessionStashKey(provider, cardRoutingSignature(nextState.settings, card, provider, nextEffectiveModel))
    const parkedPin = saved[parkedProfileKey(provider)]
    const targetPinId = getCardPinnedProviderProfile(nextState.settings, provider, parkedPin)?.id ??
      (isProviderAccount(parkedPin) ? parkedPin : !route && !saved[provider]
        ? projectProfileId(nextState.settings, column.workspacePath, provider) : undefined)
    const parkedModel = saved[sessionModelKey(provider)]
    const parked = parkedModel && compatible(parkedModel, nextEffectiveModel) ? saved[provider] : undefined
    const sourceId = existingTransfer?.sourceSessionId
    const sameEngine = card.agentEngine ? sourceId?.startsWith('pi-' + provider + '-') &&
      (sourceId.includes('-chat-') === (card.agentEngine === 'pi-chat' && provider === 'codex')) : !sourceId?.startsWith('pi-')
    const anchor = sameEngine && existingTransfer?.sourceProvider === provider &&
      normalizeStoredModel(provider, existingTransfer.sourceModel) === nextEffectiveModel &&
      !isLocalModelToken(nextEffectiveModel) ? existingTransfer : undefined
    const restored = routeMatches ? parked || anchor?.sourceSessionId : undefined
    delete saved[provider]
    delete saved[sessionModelKey(provider)]
    delete saved[parkedRouteKey(provider)]
    if (providerChanged) {
      delete saved[provider + '#account']
      if (sourceAccountId) saved[card.provider + '#account'] = sourceAccountId
      else delete saved[card.provider + '#account']
      delete saved[parkedProfileKey(provider)]
      if (card.profileId) saved[parkedProfileKey(card.provider)] = card.profileId
      else delete saved[parkedProfileKey(card.provider)]
    }

    // 2026-12-17: merely swapping the A/B session IDs lost all intervening work on return.
    // Reuse route catch-up cursors. Leaving again before sending must keep the OLD cursor;
    // otherwise A → B → A (no send) → C → A omits B. Never revive an untagged session.
    if (providerChanged && previousSessionId && !isLocalModelToken(previousEffectiveModel)) {
      saved[card.provider] = previousSessionId
      saved[sessionModelKey(card.provider)] = previousEffectiveModel
      saved[parkedRouteKey(card.provider)] = routeSessionStashKey(card.provider,
        cardRoutingSignature(nextState.settings, card, card.provider))
      if (!readRouteSessionSyncCursor(saved, card.provider)) {
        const last = card.messages.at(-1)
        saved[routeSessionSyncAfterKey(card.provider)] = last?.id ?? ROUTE_SYNC_FROM_START
        if (last) saved[routeSessionSyncAfterAtKey(card.provider)] = last.createdAt
      }
    }
    // Older archives have only contextTransfer. A recorded native ID is a safe
    // boundary; do not guess one from assistant prose or from another session.
    if (restored && !readRouteSessionSyncCursor(saved, provider)) {
      const last = card.messages.findLast(message => message.meta?.contextUsageSessionId === restored &&
        message.meta.contextUsageProvider === provider)
      if (last) {
        saved[routeSessionSyncAfterKey(provider)] = last.id
        saved[routeSessionSyncAfterAtKey(provider)] = last.createdAt
      }
    }
    const cursor = readRouteSessionSyncCursor(saved, provider)
    const needsSync = restored && cursor && cursor.afterMessageId !== card.messages.at(-1)?.id
    const source = previousSessionId || !existingTransfer
      ? {
          sourceProvider: card.provider,
          ...(sourceAccountId ? { sourceAccountId } : {}),
          sourceModel: previousEffectiveModel,
          ...(previousSessionId ? { sourceSessionId: previousSessionId } : {}),
        }
      : existingTransfer.sourceProvider !== provider || (!restored && routeMatches) ? existingTransfer : undefined
    sessionPatch = {
      ...(providerChanged ? { profileId: targetPinId } : {}),
      sessionId: restored,
      sessionModel: restored ? nextEffectiveModel : undefined,
      providerSessions: needsSync ? saved : withoutRouteSessionSyncCursor(saved, provider),
      contextTransfer: hasTransferableContext ? source : undefined,
    }
  } else if (modelChanged) {
    // A tool resets conversation history, but provider-specific choices must survive a round trip.
    const pins: ChatCard['providerSessions'] = {}
    for (const owner of providerSchema.options) {
      const key = parkedProfileKey(owner)
      const pin = owner === card.provider ? card.profileId : card.providerSessions[key]
      if (pin) pins[key] = pin
    }
    const target = parkedProfileKey(provider)
    const profileId = pins[target] ?? (toolCardModels.has(normalizedModel) || isLocalModelToken(normalizedModel)
      ? undefined : projectProfileId(nextState.settings, column.workspacePath, provider))
    delete pins[target]
    sessionPatch = { profileId, sessionId: undefined, sessionModel: undefined, providerSessions: pins, contextTransfer: undefined }
  }

  const updatedState = updateColumn(nextState, columnId, (currentColumn) => {
    const currentCard = currentColumn.cards[cardId]
    if (!currentCard) {
      return currentColumn
    }

    const shouldRememberColumnModel =
      remembersNewSessionSeed &&
      provider === currentColumn.provider &&
      !toolCardModels.has(normalizedModel) &&
      !isLocalModelToken(normalizedModel)

    return {
      ...currentColumn,
      model: shouldRememberColumnModel ? normalizedModel : currentColumn.model,
      cards: {
        ...currentColumn.cards,
        [cardId]: {
          ...currentCard,
          provider,
          model: normalizedModel,
          toolTabTitle: currentCard.model === normalizedModel ? currentCard.toolTabTitle : undefined,
          stickyNoteId:
            normalizedModel === STICKYNOTE_TOOL_MODEL
              ? currentCard.stickyNoteId?.trim() || currentCard.id
              : currentCard.stickyNoteId,
          // 症状：从空态工具栅格或模型选择器建看板，卡片一片空白。
          // 根因：这两条路径都只是"改这张卡的 model"，不会新建卡片，而看板的
          //   渲染完全依赖 `automationBoard` 这个 blob —— 不在这里种下去，
          //   卡片就是一张什么都不渲染的空壳。
          // 切走时**保留** blob（切回来就还在），因为读取一律经
          // `getAutomationBoard` 按 model 把关，留着不会让非看板卡冒充看板。
          // 自己没有 blob 时找工作区要上一块（FR13）：这张卡可能是用户关掉
          // 旧看板后新建的，编排该原样接回来，孤儿卡也在这一步被收编。
          automationBoard:
            normalizedModel === AUTOMATIONBOARD_TOOL_MODEL
              ? currentCard.automationBoard ??
                restoreAutomationBoardForColumn(nextState, currentColumn, cardId)
              : currentCard.automationBoard,
          pmTaskCardId: '',
          pmOwnerCardId: '',
          backgroundWorkPending: false,
          reasoningEffort: getPreferredReasoningEffort(nextState.settings, provider, normalizedModel),
          ...sessionPatch,
        },
      },
    }
  })

  return updatedState
}

const buildRestoredCard = (state: AppState, entry: SessionHistoryEntry, id: string = createId()): ChatCard => ({
  id,
  ...(entry.spawnedByAgent ? { spawnedByAgent: true } : {}),
  title: entry.title,
  sessionId: entry.sessionId,
  sessionModel: entry.sessionModel,
  contextTransfer: entry.contextTransfer,
  providerSessions: { ...entry.providerSessions },
  streamId: undefined,
  status: 'idle',
  provider: entry.provider,
  model: entry.model,
  ...(entry.profileId ? { profileId: entry.profileId } : {}),
  ...(entry.agentEngine ? { agentEngine: entry.agentEngine } : {}),
  reasoningEffort: getPreferredReasoningEffort(state.settings, entry.provider, entry.model),
  thinkingEnabled: true,
  planMode: false,
  autoUrgeActive: false,
  autoUrgeProfileId: defaultAutoUrgeProfileId,
  repeatLoopActive: false,
  repeatLoopRemaining: undefined,
  repeatLoopBatch: entry.repeatLoopBatch ? { ...entry.repeatLoopBatch, finished: true } : undefined,
  collapsed: false,
  unread: false,
  // 关闭时还挂着的待唤醒消息回到输入框，由用户决定重发还是丢弃；不自动重新武装计时器。
  ...restoredHistoryDraft(entry),
  queuedSends: [],
  wakeTimerActive: false,
  wakeTimerAutoActivated: false,
  wakeTimerMode: 'workspace-agents',
  wakeTimerDurationMinutes: 30,
  wakeTimerQueuedSends: [],
  wakeTimerPendingTargetIds: [],
  stickyNote: '',
  brainstorm: createDefaultBrainstormState(),
  pm: createDefaultPmState(),
  pmTaskCardId: '',
  pmOwnerCardId: '',
  // 关闭时 CLI 已结束，存档里 running 的子代理快照再无推送能结算，重开会残留「运行中」面板。
  messages: retireUntrackedClaudeAgents(entry.messages),
})

const restoreSessionEntryToColumn = (
  state: AppState,
  columnId: string,
  entry: SessionHistoryEntry,
  paneId?: string,
) => {
  const restoredCard = buildRestoredCard(state, entry)

  return rebindScheduledRun(insertCardIntoColumn(state, columnId, restoredCard, paneId), entry.id, restoredCard.id)
}

const restoreClosedWorkspaceSnapshotToColumn = (
  state: AppState,
  columnId: string,
  snapshot: ClosedWorkspaceSnapshot,
) => {
  const next = updateColumn(state, columnId, (currentColumn) => {
    const cards = Object.fromEntries(
      Object.entries(snapshot.column.cards).map(([cardId, card]) => [
        cardId,
        {
          ...card,
          status: card.status === 'streaming' ? 'idle' : card.status,
          streamId: undefined,
          messages: retireUntrackedClaudeAgents(card.messages),
        },
      ]),
    )

    return {
      ...snapshot.column,
      id: currentColumn.id,
      width: currentColumn.width,
      cards,
      layout: normalizeLayoutNode(snapshot.column.layout, cards),
    }
  })

  return mapScheduledRuns({
    ...next,
    sessionHistory: next.sessionHistory.filter(entry => entry.workspaceCloseId !== snapshot.closeId),
  }, run => run.entryId && snapshot.column.cards[run.cardId] &&
    next.sessionHistory.some(entry => entry.id === run.entryId && entry.workspaceCloseId === snapshot.closeId)
    ? { ...run, entryId: undefined } : run)
}

const restoreLegacyClosedWorkspaceToColumn = (
  state: AppState,
  columnId: string,
  workspacePath: string,
  entries: SessionHistoryEntry[],
) => {
  if (entries.length === 0) {
    return state
  }

  const restoredCards = entries.slice().reverse().map(entry => {
    const card = buildRestoredCard(state, entry)
    state = rebindScheduledRun(state, entry.id, card.id)
    return card
  })
  const cards = Object.fromEntries(restoredCards.map((card) => [card.id, card]))
  const entryIds = new Set(entries.map((entry) => entry.id))
  const next = updateColumn(state, columnId, (currentColumn) => {
    const paneId = getFirstPane(currentColumn.layout).id
    const tabs = restoredCards.map((card) => card.id)

    return {
      ...currentColumn,
      workspacePath,
      cards,
      layout: createPane(tabs, tabs.at(-1) ?? '', paneId),
    }
  })

  return {
    ...next,
    sessionHistory: next.sessionHistory.filter((entry) => !entryIds.has(entry.id)),
  }
}


const rebaseSessionHistoryWorkspacePath = (
  history: SessionHistoryEntry[],
  fromWorkspacePath: string,
  toWorkspacePath: string,
) => {
  const fromKey = normalizeWorkspacePathKey(fromWorkspacePath)
  const toPath = toWorkspacePath.trim()

  if (!fromKey || !toPath || fromKey === normalizeWorkspacePathKey(toPath)) {
    return history
  }

  let changed = false
  const nextHistory = history.map((entry) => {
    if (normalizeWorkspacePathKey(entry.workspacePath) !== fromKey) {
      return entry
    }

    changed = true
    return {
      ...entry,
      workspacePath: toPath,
    }
  })

  return changed ? nextHistory : history
}

const insertCardIntoColumn = (
  state: AppState,
  columnId: string,
  card: ChatCard,
  paneId?: string,
) =>
  updateColumn(state, columnId, (column) => {
    const firstPane = getFirstPane(column.layout)
    if (!firstPane) {
      return column
    }

    const targetPaneId =
      paneId && findPaneInLayout(column.layout, paneId)
        ? paneId
        : firstPane.id

    return {
      ...column,
      cards: {
        ...column.cards,
        [card.id]: card,
      },
      layout: updatePaneNode(column.layout, targetPaneId, (pane) =>
        createPane(
          [card.id, ...pane.tabs.filter((existingTabId) => existingTabId !== card.id)],
          card.id,
          pane.id,
          pane.tabHistory,
        ),
      ),
    }
  })

const findBestRestoreColumnId = (state: AppState, entry: SessionHistoryEntry) =>
  state.columns.find((column) => isSameWorkspacePath(column.workspacePath, entry.workspacePath))?.id
  ?? state.columns[0]?.id

const rebindCardToColumn = (
  state: AppState,
  targetColumn: BoardColumn,
  card: ChatCard,
): ChatCard => {
  const provider = targetColumn.provider
  const nextModel = toolCardModels.has(card.model)
    ? card.model
    : getConfiguredModel(state.settings, provider)

  return {
    ...card,
    provider,
    model: nextModel,
    reasoningEffort: getPreferredReasoningEffort(state.settings, provider, nextModel),
    sessionId: undefined,
    sessionModel: undefined,
    providerSessions: {},
    streamId: undefined,
    status: 'idle',
    pmTaskCardId: '',
    pmOwnerCardId: '',
  }
}

const applyConfiguredModels = (state: AppState) => ({
  ...state,
  columns: state.columns.map((column) => ({
    ...column,
    model: getConfiguredModel(state.settings, column.provider),
    cards: Object.fromEntries(
      Object.entries(column.cards).map(([cardId, card]) => {
        if (toolCardModels.has(card.model)) {
          return [cardId, { ...card, provider: column.provider }]
        }

        const nextModel = getConfiguredModel(state.settings, column.provider)
        return [
          cardId,
          {
            ...card,
            provider: column.provider,
            model: nextModel,
            reasoningEffort: getPreferredReasoningEffort(state.settings, column.provider, nextModel),
          },
        ]
      }),
    ),
  })),
})

const updateProviderProfileCollection = (
  state: AppState,
  provider: Provider,
  updater: (collection: AppState['settings']['providerProfiles'][Provider]) => AppState['settings']['providerProfiles'][Provider],
) =>
  mergeSettings(state, {
    providerProfiles: {
      ...state.settings.providerProfiles,
      [provider]: updater(state.settings.providerProfiles[provider]),
    },
  })

const reorderColumn = (
  state: AppState,
  sourceColumnId: string,
  targetColumnId: string,
  placement: Placement,
) => {
  const sourceIndex = state.columns.findIndex((column) => column.id === sourceColumnId)
  const targetIndex = state.columns.findIndex((column) => column.id === targetColumnId)

  if (sourceIndex < 0 || targetIndex < 0 || sourceIndex === targetIndex) {
    return state
  }

  const nextColumns = [...state.columns]
  const [column] = nextColumns.splice(sourceIndex, 1)
  const adjustedTargetIndex = sourceIndex < targetIndex ? targetIndex - 1 : targetIndex
  const insertIndex = placement === 'after' ? adjustedTargetIndex + 1 : adjustedTargetIndex

  nextColumns.splice(insertIndex, 0, column)

  if (nextColumns.every((item, index) => item.id === state.columns[index]?.id)) {
    return state
  }

  return {
    ...state,
    columns: nextColumns,
  }
}

// Shared by the fork reducer and the App fork handler: forking from an
// assistant message falls back to the preceding user prompt, and the fork
// context is everything strictly before that user message.
export const resolveForkPointMessage = (
  messages: ChatMessage[],
  messageId: string,
): { messageIndex: number; message: ChatMessage } | null => {
  const selectedMessageIndex = messages.findIndex((message) => message.id === messageId)
  if (selectedMessageIndex < 0) return null

  const messageIndex =
    messages[selectedMessageIndex]?.role === 'user'
      ? selectedMessageIndex
      : messages
          .slice(0, selectedMessageIndex)
          .map((message, index) => ({ message, index }))
          .reverse()
          .find(({ message }) => message.role === 'user')?.index ?? -1
  if (messageIndex < 0) return null

  return { messageIndex, message: messages[messageIndex]! }
}

/**
 * 会改动"某一列有没有看板卡 / 看板卡里装着什么"的 action。
 *
 * 只对这些 action 跑镜像，是因为镜像要遍历每一列找看板卡，而 reducer 在流式
 * 输出期间每秒要跑几十次（pitfall 187/49）；把它挂到全部 action 上等于给每一帧
 * 加一次全列扫描。名单写死在这里而不是"名字里带 AutomationBoard 就算"，因为
 * closeTab / moveTab / selectCardModel 这三条恰恰是带走看板卡的主力，名字里
 * 一个字都不沾。
 */
const automationBoardMirroringActions = new Set<IdeAction['type']>([
  'closeTab',
  'closeTabs',
  'moveTab',
  'splitMoveTab',
  'selectCardModel',
  'createAutomationBoardItem',
  'setAutomationBoardItemLane',
  'setAutomationBoardLaneWidths',
  'setAutomationBoardComposeDefaults',
  'setAutomationBoardDraft',
  'stampAutomationBoardItem',
  'removeAutomationBoardItem',
  'clearAutomationBoardLane',
  'moveAutomationBoardItemToPane',
  'moveTabToAutomationBoard',
])

const findColumnAutomationBoard = (column: BoardColumn | undefined) =>
  column
    ? Object.values(column.cards)
        .map((card) => getAutomationBoard(card))
        .find((entry): entry is AutomationBoard => Boolean(entry))
    : undefined

/**
 * 把每一列的看板 blob 同步进 `automationBoards[workspacePath].board`（FR13）。
 *
 * 关键在于**看板卡消失的那一次也要同步**，而且同步的是它消失前的样子：所以这里
 * 收下 `previous`，next 里找不到看板卡时回落到上一版。少了这一步，关 tab 这条
 * 最常见的丢失路径恰恰是唯一同步不到的 —— 而它正是本需求要修的东西。
 * 反过来，一列**从来没有过**看板卡时两边都找不到，工作区那份原样保留，不会被
 * 无关操作抹平。
 */
const mirrorAutomationBoardsToWorkspaces = (state: AppState, previous: AppState): AppState => {
  let nextWorkspaces: AppState['automationBoards'] | null = null

  for (const column of state.columns) {
    const workspacePath = column.workspacePath.trim()
    if (!workspacePath) {
      continue
    }

    const board =
      findColumnAutomationBoard(column) ??
      findColumnAutomationBoard(previous.columns.find((entry) => entry.id === column.id))

    if (!board) {
      continue
    }

    const current: AutomationBoardWorkspaceState | undefined = (nextWorkspaces ??
      state.automationBoards)[workspacePath]
    if (current?.board === board) {
      continue
    }

    nextWorkspaces = {
      ...(nextWorkspaces ?? state.automationBoards),
      [workspacePath]: {
        ...(current ?? createDefaultAutomationBoardWorkspaceState()),
        board,
      },
    }
  }

  return nextWorkspaces ? { ...state, automationBoards: nextWorkspaces } : state
}

/**
 * 一张卡刚变成看板时，把这个工作区上次的编排交回给它（FR13）。
 *
 * 两件事一起做：
 * - 交回工作区存着的项，逐项校验卡片是否仍在本列 —— 真正被删掉的卡片不能
 *   复活成一条指向空气的项。
 * - **收编孤儿**：本列里"在 cards 里却不在任何 pane.tabs 里"的卡片，在本产品
 *   里只可能由看板产生（design.md 里项卡刻意不做 tab）。看板一没，它们就再也
 *   没有入口；收进待命道是唯一能让它们重新可见的路径，也顺带修好存量数据。
 */
const restoreAutomationBoardForColumn = (
  state: AppState,
  column: BoardColumn,
  boardCardId: string,
): AutomationBoard => {
  const stored = state.automationBoards[column.workspacePath.trim()]?.board
  const items = (stored?.items ?? []).filter(
    (item) => item.cardId !== boardCardId && Boolean(column.cards[item.cardId]),
  )

  const claimed = new Set(items.map((item) => item.cardId))
  const reachable = new Set(getLayoutTabIds(column.layout))
  const orphans = Object.keys(column.cards).filter(
    (cardId) => cardId !== boardCardId && !reachable.has(cardId) && !claimed.has(cardId),
  )

  return {
    ...stored,
    items: [
      ...items,
      ...orphans.map((cardId) => ({
        cardId,
        lane: 'standby' as const,
        requirement: resolveAutomationBoardRequirementFromCard(column.cards[cardId]!),
        templateId: column.cards[cardId]!.automationBoardTemplateId ?? '',
      })),
    ],
  }
}

// Persist the choice on the card so changing a project default cannot redirect a live or archived thread.
const pinProjectDefaults = (before: AppState, next: AppState, action: IdeAction) => {
  if (!next.settings.projectProfiles?.length && !before.settings.projectProfiles?.length &&
      !(action.type === 'addTab' && action.parentCardId)) return next
  const changedDefaults = action.type === 'updateSettings' && 'projectProfiles' in action.patch
  let changed = false
  const columns = next.columns.map(column => {
    const old = before.columns.find(c => c.id === column.id)
    if (!changedDefaults && old === column) return column
    let cards = column.cards
    for (const card of Object.values(column.cards)) {
      const prior = old?.cards[card.id]
      // Tools and local models skip project routing. Their first cloud chat needs the same default as a new tab.
      const wasChat = prior?.provider === card.provider && !toolCardModels.has(prior.model) && !isLocalModelToken(prior.model)
      if (!changedDefaults && wasChat && old?.workspacePath === column.workspacePath) continue
      if (card.messages.length || card.sessionId || card.streamId || Object.keys(card.providerSessions).length ||
          toolCardModels.has(card.model) || isLocalModelToken(card.model)) continue
      const oldDefault = projectProfileId(before.settings, old?.workspacePath ?? '', card.provider)
      // Changing A must not repin an empty chat in B that explicitly opted back into global routing.
      const currentDefault = projectProfileId(next.settings, column.workspacePath, card.provider)
      if (changedDefaults && currentDefault === oldDefault) continue
      if (wasChat && card.profileId !== oldDefault) continue
      if (!wasChat && card.profileId) continue
      const parent = card.parentCardId ? column.cards[card.parentCardId] : undefined
      const inherited = parent?.provider === card.provider ? parent.profileId : undefined
      const profileId = inherited || currentDefault
      if (profileId === card.profileId) continue
      if (cards === column.cards) cards = { ...cards }
      cards[card.id] = { ...card, profileId }
    }
    if (cards === column.cards) return column
    changed = true
    return { ...column, cards }
  })
  return changed ? { ...next, columns } : next
}

export const ideReducer = (state: AppState, action: IdeAction): AppState => {
  let next = ideReducerCore(state, action)
  if (next !== state && action.type !== 'replace' &&
      (action.type === 'addTab' || action.type === 'addColumn' || action.type === 'updateColumn' ||
       action.type === 'updateSettings' || action.type === 'selectCardModel' || action.type === 'splitPane')) {
    next = pinProjectDefaults(state, next, action)
  }
  if (action.type !== 'replace' && next !== state) next = markViewedTabs(state, next)
  if (next !== state && (action.type === 'finishStoppedStream' ||
    (action.type === 'updateCard' && action.patch.status === 'error'))) {
    next = settleScheduledRun(next, action.columnId, action.cardId, action.type === 'finishStoppedStream' ? 'stopped' : 'failed')
  }
  // core 原样返回 = 这次 action 什么都没干（stale paneId、找不到卡、非法 lane…）。
  // 这类分支的守卫测试断言的是**引用相等**，镜像哪怕只写一次工作区也会把它们
  // 全部打红，而且确实不该有副作用：没变的东西没什么可镜像的。
  if (next === state || !automationBoardMirroringActions.has(action.type)) {
    return next
  }

  return mirrorAutomationBoardsToWorkspaces(next, state)
}

const ideReducerCore = (state: AppState, action: IdeAction): AppState => {
  switch (action.type) {
    case 'replace':
      return action.state
    case 'addColumn': {
      const lastColumn = state.columns.at(-1)
      const remembered = state.settings.lastModel
      const provider =
        remembered?.provider ?? lastColumn?.provider ?? defaultProviderByIndex(state.columns.length)
      const language = state.settings.language
      const model = getNewSessionModel(state.settings, provider, { remembered: remembered?.model })
      const nextColumn =
        action.column ??
        createColumn(
          {
            title: getWorkspaceTitle(language, state.columns.length + 1),
            provider,
            workspacePath: state.columns.at(-1)?.workspacePath ?? '',
            model,
            width: getAverageColumnWidth(state.columns),
          },
          language,
        )

      return touchState({
        ...state,
        columns: [...state.columns, action.column ? nextColumn : {
          ...nextColumn,
          cards: Object.fromEntries(Object.entries(nextColumn.cards).map(([id, card]) => [id, {
            ...card,
            // createColumn 只按模型硬默认种档位；新列首卡与新 tab 一样取设置里的默认档位表。
            reasoningEffort: getPreferredReasoningEffort(state.settings, card.provider, card.model),
            adminAccess: !toolCardModels.has(card.model) && state.settings.defaultAdminAccess,
          }])),
        }],
      })
    }
    case 'duplicateColumn': {
      const source = state.columns.find((column) => column.id === action.columnId)
      if (!source) {
        return state
      }

      return touchState({
        ...state,
        columns: [
          ...state.columns,
          duplicateColumnState(source, state.settings.language),
        ],
      })
    }
    case 'updateSettings': {
      const next = mergeSettings(state, action.patch)
      return touchState(
        'providerProfiles' in action.patch || 'cliRoutingEnabled' in action.patch || 'cliRoutingDisabledProviders' in action.patch
          ? clearSessionsForRoutingChanges(state, next)
          : next,
      )
    }
    case 'updateRequestModels': {
      return touchState(applyRequestModelPatch(state, action.patch))
    }
    case 'rememberModelReasoningEffort':
      // 2026-11-06 群友：卡上为特定任务开了高档位，之后所有新会话都跟着高了。
      // 卡上的档位与设置表走两个 action，是因为 reducer 看不到"谁在改"，
      // 而开关只该拦卡上那一路（SPEC pin-new-session-defaults）。
      if (state.settings.pinNewSessionDefaults) {
        return state
      }
      return touchState(
        mergeSettings(state, {
          modelReasoningEfforts: rememberModelReasoningEffort(
            state.settings,
            action.provider,
            action.model,
            action.reasoningEffort,
          ),
        }),
      )
    case 'setModelReasoningEffortDefault':
      return touchState(
        mergeSettings(state, {
          modelReasoningEfforts: rememberModelReasoningEffort(
            state.settings,
            action.provider,
            action.model,
            action.reasoningEffort,
          ),
        }),
      )
    case 'upsertProviderProfile': {
      const next = updateProviderProfileCollection(state, action.provider, (collection) => {
          const exists = collection.profiles.some((profile) => profile.id === action.profile.id)
          const profiles = exists
            ? collection.profiles.map((profile) =>
                profile.id === action.profile.id ? action.profile : profile,
              )
            : [...collection.profiles, action.profile]

          return {
            activeProfileId: collection.activeProfileId || (isProviderAccount(action.profile.id) ? '' : action.profile.id),
            profiles,
          }
        })

      return touchState(clearSessionsForRoutingChanges(state, next, [action.provider]))
    }
    case 'removeProviderProfile': {
      const next = updateProviderProfileCollection(state, action.provider, (collection) => {
          const profiles = collection.profiles.filter((profile) => profile.id !== action.profileId)
          return {
            activeProfileId:
              collection.activeProfileId === action.profileId ? (profiles.find(p => !isProviderAccount(p.id))?.id ?? '') : collection.activeProfileId,
            profiles,
          }
        })

      return touchState(clearSessionsForRoutingChanges(state, next, [action.provider]))
    }
    case 'reorderProviderProfile': {
      // 只改展示顺序，不改路由（active 不变），所以不走 clearSessionsForRoutingChanges。
      const profiles = state.settings.providerProfiles[action.provider].profiles
      const source = profiles.find((profile) => profile.id === action.profileId)
      if (!source || action.profileId === action.targetProfileId) {
        return state
      }
      const rest = profiles.filter((profile) => profile.id !== action.profileId)
      const targetIndex = rest.findIndex((profile) => profile.id === action.targetProfileId)
      if (targetIndex < 0) {
        return state
      }
      rest.splice(action.placement === 'before' ? targetIndex : targetIndex + 1, 0, source)
      return touchState(
        updateProviderProfileCollection(state, action.provider, (collection) => ({
          ...collection,
          profiles: rest,
        })),
      )
    }
    case 'setCardAgentEngine': {
      const current = state.columns.find(column => column.id === action.columnId)?.cards[action.cardId]
      if (!current || current.agentEngine === action.agentEngine || current.status === 'streaming' ||
          hasRunningSubagentsCached(current.messages) || isAgentDeclaredPending(current) || current.backgroundWorkPending ||
          toolCardModels.has(current.model)) return state
      let next: ChatCard = { ...current, agentEngine: action.agentEngine }
      // A → B → change engine → A must also swap A's parked ID, not only the visible card's.
      for (const provider of ['codex', 'claude', 'gemini'] as const) {
        next = swapCardRouteSession(next, provider,
          cardRoutingSignature(state.settings, current, provider),
          cardRoutingSignature(state.settings, next, provider))
      }
      if (current.messages.length && (!next.sessionId || readRouteSessionSyncCursor(next.providerSessions, next.provider))) {
        next.contextTransfer = current.sessionId && current.sessionModel
          ? { sourceProvider: current.provider, sourceAccountId: selectedAccountId(state.settings, current.provider, current.profileId), sourceModel: current.sessionModel, sourceSessionId: current.sessionId }
          : current.contextTransfer
      }
      return touchState(updateCard(state, action.columnId, action.cardId, () => next))
    }
    case 'setCardProviderProfile': {
      const current = state.columns.find((column) => column.id === action.columnId)?.cards[action.cardId]
      if (!current) {
        return state
      }
      const profileId = action.profileId.trim() || undefined
      if (profileId === (current.profileId?.trim() || undefined)) {
        return state
      }
      const pinnedCard: ChatCard = { ...current, profileId }
      if (!profileId) {
        delete pinnedCard.profileId
      }
      const nextCard = swapCardRouteSession(
        pinnedCard,
        current.provider,
        cardRoutingSignature(state.settings, current, current.provider),
        cardRoutingSignature(state.settings, pinnedCard, current.provider),
      )
      return touchState(updateCard(state, action.columnId, action.cardId, () => nextCard))
    }
    case 'setActiveProviderProfile': {
      const next = updateProviderProfileCollection(state, action.provider, (collection) => ({
          activeProfileId:
            action.profileId && collection.profiles.some((profile) => profile.id === action.profileId)
              ? action.profileId
              : '',
          profiles: collection.profiles,
        }))

      return touchState(clearSessionsForRoutingChanges(state, next, [action.provider]))
    }
    case 'upsertLocalModelEntry': {
      const entries = state.settings.localModelEntries
      const exists = entries.some((entry) => entry.id === action.entry.id)
      const nextEntries = exists
        ? entries.map((entry) => (entry.id === action.entry.id ? action.entry : entry))
        : [...entries, action.entry]
      const next: AppState = {
        ...state,
        settings: { ...state.settings, localModelEntries: nextEntries },
      }

      return touchState(
        localModelEntryRoutingChanged(entries, action.entry)
          ? clearLocalModelEntrySessions(next, action.entry.id)
          : next,
      )
    }
    case 'removeLocalModelEntry': {
      const nextEntries = state.settings.localModelEntries.filter(
        (entry) => entry.id !== action.entryId,
      )
      if (nextEntries.length === state.settings.localModelEntries.length) {
        return state
      }

      const next: AppState = {
        ...state,
        settings: { ...state.settings, localModelEntries: nextEntries },
      }

      return touchState(clearLocalModelEntrySessions(next, action.entryId))
    }
    case 'applyConfiguredModels':
      return touchState(applyConfiguredModels(state))
    case 'updateColumn': {
      const currentColumn = state.columns.find((column) => column.id === action.columnId)
      const previousWorkspacePath = currentColumn?.workspacePath ?? ''
      const nextWorkspacePath =
        action.patch.workspacePath !== undefined ? action.patch.workspacePath : previousWorkspacePath
      const next = updateColumn(state, action.columnId, (column) => {
        const providerChanged = action.patch.provider && action.patch.provider !== column.provider
        const workspaceChanged =
          action.patch.workspacePath !== undefined && action.patch.workspacePath !== column.workspacePath
        const provider = action.patch.provider ?? column.provider
        const model =
          action.patch.model ?? (providerChanged ? getConfiguredModel(state.settings, provider) : column.model)
        const cards = providerChanged || workspaceChanged ? resetCardSessions(column.cards) : column.cards

        return {
          ...column,
          ...action.patch,
          provider,
          model,
          cards: providerChanged
            ? Object.fromEntries(
                Object.entries(cards).map(([cardId, card]) => {
                  const nextModel = toolCardModels.has(card.model) ? card.model : model
                  return [
                    cardId,
                    {
                      ...card,
                      provider,
                      model: nextModel,
                      reasoningEffort: getPreferredReasoningEffort(state.settings, provider, nextModel),
                    },
                  ]
                }),
              )
            : cards,
        }
      })

      const sessionHistory =
        action.patch.workspacePath !== undefined &&
        !state.columns.some(
          (column) =>
            column.id !== action.columnId &&
            normalizeWorkspacePathKey(column.workspacePath) === normalizeWorkspacePathKey(previousWorkspacePath),
        )
          ? rebaseSessionHistoryWorkspacePath(
              next.sessionHistory,
              previousWorkspacePath,
              nextWorkspacePath,
            )
          : next.sessionHistory

      return touchState(sessionHistory === next.sessionHistory ? next : { ...next, sessionHistory })
    }
    case 'setColumnWidth': {
      const width = normalizeColumnWidth(action.width)
      const current = state.columns.find((column) => column.id === action.columnId)

      if (!current || current.width === width) {
        return state
      }

      const next = updateColumn(state, action.columnId, (column) => ({
        ...column,
        width,
      }))

      return touchState(next)
    }
    case 'setColumnWidths': {
      const widthByColumnId = new Map(
        action.widths.map(({ columnId, width }) => [columnId, normalizeColumnWidth(width)]),
      )
      let changed = false

      const nextColumns = state.columns.map((column) => {
        if (!widthByColumnId.has(column.id)) {
          return column
        }

        const nextWidth = widthByColumnId.get(column.id)
        if (column.width === nextWidth) {
          return column
        }

        changed = true
        return {
          ...column,
          width: nextWidth,
        }
      })

      if (!changed) {
        return state
      }

      return touchState({
        ...state,
        columns: nextColumns,
      })
    }
    case 'reorderColumn': {
      const next = reorderColumn(state, action.sourceColumnId, action.targetColumnId, action.placement)
      return next === state ? state : touchState(next)
    }
    case 'dockColumn': {
      const target = state.columns.find((column) => column.id === action.columnId)
      if (!target || target.docked === true) {
        return state
      }

      const dockedColumns = state.columns.filter((column) => column.docked === true)
      const maxOrder = dockedColumns.reduce(
        (max, column) =>
          typeof column.dockedOrder === 'number' && Number.isFinite(column.dockedOrder)
            ? Math.max(max, column.dockedOrder)
            : max,
        0,
      )
      const legacyOrders = new Map<string, number>()
      dockedColumns.forEach((column) => {
        if (typeof column.dockedOrder !== 'number' || !Number.isFinite(column.dockedOrder)) {
          legacyOrders.set(column.id, maxOrder + legacyOrders.size + 1)
        }
      })

      const anchorId = action.targetColumnId
      if (anchorId !== undefined && dockedColumns.some((column) => column.id === anchorId)) {
        // 指定了插入位置：按当前顺序整体重编号，新 chip 插到锚点前/后。
        const ordered = selectDockedColumnsInOrder(state.columns).map((column) => column.id)
        ordered.splice(ordered.indexOf(anchorId) + (action.placement === 'before' ? 0 : 1), 0, action.columnId)
        return touchState({
          ...state,
          columns: state.columns.map((column) =>
            column.id === action.columnId
              ? { ...column, docked: true, dockedOrder: ordered.indexOf(column.id) + 1 }
              : column.docked === true
                ? { ...column, dockedOrder: ordered.indexOf(column.id) + 1 }
                : column,
          ),
        })
      }

      return touchState({
        ...state,
        columns: state.columns.map((column) => {
          if (column.id === action.columnId) {
            return { ...column, docked: true, dockedOrder: maxOrder + legacyOrders.size + 1 }
          }
          const legacyOrder = legacyOrders.get(column.id)
          return legacyOrder === undefined ? column : { ...column, dockedOrder: legacyOrder }
        }),
      })
    }
    case 'reorderDockedColumn': {
      const ordered = selectDockedColumnsInOrder(state.columns).map((column) => column.id)
      if (!ordered.includes(action.columnId) || !ordered.includes(action.targetColumnId) || action.columnId === action.targetColumnId) {
        return state
      }
      const without = ordered.filter((id) => id !== action.columnId)
      const targetIndex = without.indexOf(action.targetColumnId)
      without.splice(action.placement === 'before' ? targetIndex : targetIndex + 1, 0, action.columnId)
      if (without.every((id, index) => id === ordered[index])) {
        return state
      }
      return touchState({
        ...state,
        columns: state.columns.map((column) =>
          column.docked === true ? { ...column, dockedOrder: without.indexOf(column.id) + 1 } : column,
        ),
      })
    }
    case 'undockColumn': {
      const target = state.columns.find((column) => column.id === action.columnId)
      if (!target || target.docked !== true) {
        return state
      }

      // 顺序不动：停靠只是隐藏，恢复后列回到原来的位置。
      return touchState({
        ...state,
        columns: state.columns.map((column) => {
          if (column.id !== action.columnId) {
            return column
          }
          const rest = { ...column }
          delete rest.docked
          delete rest.dockedOrder
          return rest
        }),
      })
    }
    case 'removeColumn': {
      const column = state.columns.find((item) => item.id === action.columnId)
      const archived = column ? archiveChats(
        state, getOrderedColumnCards(column).map(card => ({ card })), column.workspacePath, action.workspaceCloseId,
      ) : state
      return touchState({
        ...archived,
        columns: redistributeWidthsAfterColumnRemoval(state.columns, action.columnId),
      })
    }
    case 'restoreClosedWorkspace':
      return touchState(restoreClosedWorkspaceSnapshotToColumn(state, action.columnId, action.snapshot))
    case 'restoreLegacyClosedWorkspace':
      return touchState(
        restoreLegacyClosedWorkspaceToColumn(
          state,
          action.columnId,
          action.workspacePath,
          action.entries,
        ),
      )
    case 'addTab': {
      const next = updateColumn(state, action.columnId, (column) => {
        const pane = findPaneInLayout(column.layout, action.paneId)
        if (!pane) {
          return column
        }

        const activeCardId = pane.activeTabId || pane.tabs[0] || ''
        const activeCard = column.cards[activeCardId]
        const recentChatCard = [
          ...(pane.tabHistory ?? []).slice().reverse(),
          ...pane.tabs.slice().reverse(),
        ]
          .map((tabId) => column.cards[tabId])
          .find((card) => card && !toolCardModels.has(card.model))
        const inheritedChatCard =
          activeCard && !toolCardModels.has(activeCard.model) ? activeCard : recentChatCard
        const activeChatProvider = inheritedChatCard?.provider
        const hasExplicitProvider = action.provider !== undefined
        const hasExplicitModel = action.model !== undefined
        const rememberedGlobal =
          !hasExplicitProvider && !hasExplicitModel ? state.settings.lastModel : undefined
        const provider = toolCardModels.has(action.model ?? '')
          ? 'codex'
          : state.settings.pinNewSessionDefaults
            ? (action.provider ?? column.provider)
            : (action.provider ?? activeChatProvider ?? rememberedGlobal?.provider ?? column.provider)
        const model = action.model ?? getNewSessionModel(state.settings, provider, {
          column: !hasExplicitProvider && provider === column.provider ? column.model : undefined,
          active: !hasExplicitProvider && inheritedChatCard?.provider === provider ? inheritedChatCard.model : undefined,
          remembered: rememberedGlobal?.provider === provider ? rememberedGlobal.model : undefined,
        })
        const newCard = {
          ...createCard(
            action.title,
            undefined,
            provider,
            model,
            action.reasoningEffort ?? getPreferredReasoningEffort(state.settings, provider, model),
            state.settings.language,
          ),
          id: action.cardId ?? createId(),
          adminAccess: !toolCardModels.has(model) && (action.adminAccess ?? state.settings.defaultAdminAccess),
          ...(action.spawnedByAgent ? { spawnedByAgent: true } : {}),
          ...(action.remoteDispatched ? { remoteDispatched: true } : {}),
          ...(action.parentCardId ? { parentCardId: action.parentCardId } : {}),
          // 唤醒方式跟模型默认同一个语义：只喂新 Tab，不回溯改写已开的卡
          // （AGENTS.md pitfall #40）。开关本身仍默认关闭 —— 记住的是"怎么等"，
          // 不是"要不要等"。
          wakeTimerMode: state.settings.wakeTimerDefaultMode,
          wakeTimerDurationMinutes: state.settings.wakeTimerDefaultDurationMinutes,
        }

        if (action.stickyNote) {
          newCard.stickyNote = action.stickyNote
        }

        return {
          ...column,
          cards: {
            ...column.cards,
            [newCard.id]: newCard,
          },
          // 症状（2026-09-20）：用户正在别的卡上操作，超管 agent 用 create_session 建的
          //   普通 tab 会话一落地就成为活动 tab，把用户的视图顶走。
          // 修法：agent 派发的 tab 静默追加在后台，活动 tab 不动；用户点「＋」仍照旧切过去。
          //   空 pane（没有活动 tab）才让它顶上，否则用户面对一个空白面板。
          // 2026-12-01 同一症状换了个来源：对方经派发链接开会话，主机正在打字的 tab 被顶走、
          //   输入被打断。同一条规矩，对方开的也只加在后台。
          layout: updatePaneNode(column.layout, action.paneId, (pane) =>
            createPane(
              [...pane.tabs, newCard.id],
              (action.spawnedByAgent || action.remoteDispatched) && pane.activeTabId
                ? pane.activeTabId
                : newCard.id,
              pane.id,
              pane.tabHistory,
            ),
          ),
        }
      })

      return touchState(next)
    }
    case 'remapEditorTabPaths': {
      // 症状 (2026-10-14): 文件树改名/拖动后，打开着的编辑器 tab 仍指向旧路径，自动保存或关 tab 时的
      //   卸载保存把旧文件原样写回来（服务端把 ENOENT 当作「外部删除后恢复」放行，见 file-system.test）。
      // 根因: tab 的路径存在 card.stickyNote 里，改名流程从没通知过它。
      // 为什么改 stickyNote 而不是让服务端拒写: 「恢复被删文件」是有意保留的契约；路径跟随也让
      //   文件夹改名后的子文件 tab 继续可用，而不是从此每次保存都失败。
      let changed = false
      const columns = state.columns.map((column) => {
        if (!isSameWorkspacePath(column.workspacePath, action.workspacePath)) {
          return column
        }

        let cards: BoardColumn['cards'] | null = null
        for (const [cardId, card] of Object.entries(column.cards)) {
          if (card.model !== TEXTEDITOR_TOOL_MODEL && card.model !== IMAGEEDITOR_TOOL_MODEL) {
            continue
          }

          const previousPath = card.stickyNote ?? ''
          const nextPath = remapWorkspaceEntryPath(column.workspacePath, previousPath, action.fromPath, action.toPath)
          if (nextPath === null) {
            continue
          }

          const keepsCustomTitle = card.title !== getWorkspaceEntryBaseName(previousPath)
          cards ??= { ...column.cards }
          cards[cardId] = {
            ...card,
            stickyNote: nextPath,
            title: keepsCustomTitle ? card.title : getWorkspaceEntryBaseName(nextPath),
          }
        }

        if (!cards) {
          return column
        }

        changed = true
        return { ...column, cards }
      })

      return changed ? touchState({ ...state, columns }) : state
    }
    case 'completeRepeatLoopRound': {
      const column = state.columns.find((entry) => entry.id === action.columnId)
      const card = column?.cards[action.cardId]
      if (
        !column || !card || card.status !== 'idle' || card.backgroundWorkPending ||
        !findPaneForTab(column.layout, card.id) || toolCardModels.has(card.model) ||
        (card.repeatLoopBatch?.historyKey ?? card.id) !== action.expectedHistoryKey
      ) return state

      if (!action.archiveEntryId) {
        if (!card.repeatLoopBatch || card.repeatLoopBatch.finished) return state
        return touchState(updateCard(state, column.id, card.id, (current) => ({
          ...current,
          repeatLoopBatch: recordRepeatLoopRound(current),
          repeatLoopActive: state.settings.repeatLoopEnabled ? false : current.repeatLoopActive,
        })))
      }
      if (!isRepeatLoopRoundDue({ card, featureEnabled: state.settings.repeatLoopEnabled, completionKind: 'terminal' })) {
        return state
      }

      // 标签和输入框属于整批，原生 session、消息和压缩归档只属于这一轮。
      // 只隐藏旧标签仍会积累运行时、旧循环开关和完成提醒；换轮时直接归档旧会话。
      const historyCard = {
        ...card,
        // 换轮已经按轮次键取回前缀；不能再用共用的标签 ID 拼入第一轮。
        messageWindowTrimmed: action.archivedPrefix ? undefined : card.messageWindowTrimmed,
        repeatLoopBatch: card.repeatLoopBatch?.finished ? card.repeatLoopBatch : undefined,
        messages: withRepeatLoopPrefix(card.messages, action.archivedPrefix),
      }
      const archived = archiveChats(state, [{ card: historyCard, entryId: action.archiveEntryId }], column.workspacePath)
      return touchState(updateCard(archived, column.id, card.id, (current) => ({
        ...current,
        repeatLoopBatch: recordRepeatLoopRound(current, action.archiveEntryId),
        repeatLoopRemaining: current.repeatLoopRemaining === undefined ? undefined : current.repeatLoopRemaining - 1,
        sessionId: undefined,
        sessionModel: undefined,
        providerSessions: {},
        contextTransfer: undefined,
        messageCount: undefined,
        messageWindowTrimmed: undefined,
        messages: [],
        wakeTimerCompleted: undefined,
        completionGlow: false,
        unread: false,
      })))
    }
    case 'splitPane': {
      const next = updateColumn(state, action.columnId, (column) => {
        const pane = findPaneInLayout(column.layout, action.paneId)
        if (!pane) {
          return column
        }

        const hasExplicitTab = action.tabId != null && pane.tabs.includes(action.tabId)
        const tabId = hasExplicitTab
          ? action.tabId
          : (pane.activeTabId || pane.tabs[0] || '')
        const currentPaneTabs = hasExplicitTab ? pane.tabs.filter((currentTabId) => currentTabId !== tabId) : pane.tabs
        const currentPane = createPane(
          currentPaneTabs,
          pane.activeTabId,
          pane.id,
          pane.tabHistory,
        )
        const newPane = createPane(hasExplicitTab ? [tabId!] : [], hasExplicitTab ? tabId! : '', action.newPaneId ?? createId())
        const children =
          action.placement === 'before' ? [newPane, currentPane] : [currentPane, newPane]
        const replacement = createSplit(action.direction, children, [0.5, 0.5], action.splitId ?? createId())

        const updatedLayout = updateLayoutNode(column.layout, action.paneId, () => replacement)
        return {
          ...column,
          layout: hasExplicitTab ? collapseLayout(updatedLayout) : updatedLayout,
        }
      })

      return touchState(next)
    }
    case 'splitMoveTab': {
      const next = updateColumn(state, action.columnId, (column) => {
        const sourcePane = findPaneInLayout(column.layout, action.sourcePaneId)
        const targetPane = findPaneInLayout(column.layout, action.targetPaneId)

        if (
          !sourcePane ||
          !targetPane ||
          sourcePane.id === targetPane.id ||
          !column.cards[action.tabId] ||
          !sourcePane.tabs.includes(action.tabId)
        ) {
          return column
        }

        let layout = collapseLayout(
          updatePaneNode(column.layout, action.sourcePaneId, (pane) =>
            createPane(
              pane.tabs.filter((tabId) => tabId !== action.tabId),
              pane.activeTabId === action.tabId ? '' : pane.activeTabId,
              pane.id,
              pane.tabHistory,
            ),
          ),
        )

        const updatedTargetPane = findPaneInLayout(layout, action.targetPaneId)
        if (!updatedTargetPane) {
          return {
            ...column,
            layout: normalizeLayoutNode(layout, column.cards),
          }
        }

        const currentTargetPane = createPane(
          updatedTargetPane.tabs,
          updatedTargetPane.activeTabId,
          updatedTargetPane.id,
          updatedTargetPane.tabHistory,
        )
        const newPane = createPane([action.tabId], action.tabId, action.newPaneId)
        const children =
          action.placement === 'before' ? [newPane, currentTargetPane] : [currentTargetPane, newPane]
        const replacement = createSplit(
          action.direction,
          children,
          [0.5, 0.5],
          action.splitId ?? createId(),
        )

        layout = updateLayoutNode(layout, action.targetPaneId, () => replacement)

        return {
          ...column,
          layout: normalizeLayoutNode(layout, column.cards),
        }
      })

      return touchState(next)
    }
    case 'archiveDock': {
      const { entry, column } = action
      if (entry.columnId !== column.id || entry.workspacePath !== column.workspacePath ||
          !canArchiveDock(state, column)) return state
      return touchState({ ...state, columns: state.columns.filter(c => c !== column),
        archivedDocks: [entry, ...state.archivedDocks ?? []] })
    }
    case 'restoreDock': {
      const { key, column } = action
      const entry = state.archivedDocks?.find(row => row.key === key)
      if (!entry || !column.docked || column.id !== entry.columnId || column.workspacePath !== entry.workspacePath ||
          state.columns.some(c => c.id === column.id || Object.keys(c.cards).some(id => Object.hasOwn(column.cards, id)))) return state
      const columns = [...state.columns]
      columns.splice(entry.position, 0, column)
      return touchState({ ...state, columns,
        archivedDocks: state.archivedDocks?.filter(row => row.key !== key),
        restoredDockKeys: [...state.restoredDockKeys ?? [], key],
      })
    }
    case 'archiveIdleTabs': {
      const next = archiveIdleTabs(state, action.items)
      return next === state ? state : touchState(next)
    }
    case 'closeTab':
    case 'closeTabs': {
      const column = state.columns.find((entry) => entry.id === action.columnId)
      const pane = column && findPaneInLayout(column.layout, action.paneId)
      if (!column || !pane) return state

      // 等待确认期间，标签可能已移到别处。只归档仍在目标窗格的卡，而且只归档一次。
      const remaining = new Set(pane.tabs)
      const removed = new Set<string>()
      const closing = []
      for (const { tabId, archiveEntryId } of action.type === 'closeTab' ? [action] : action.tabs) {
        const card = column.cards[tabId]
        if (!card || !remaining.delete(tabId)) continue
        removed.add(tabId)
        closing.push({ card, entryId: archiveEntryId, includeDraft: true })
      }
      if (!removed.size) return state

      const archived = column.workspacePath.trim() ? archiveChats(state, closing, column.workspacePath) : state
      const cards = { ...column.cards }
      for (const id of removed) delete cards[id]
      const layout = collapseLayout(
        updatePaneNode(column.layout, pane.id, () =>
          createPane([...remaining], pane.activeTabId, pane.id, pane.tabHistory),
        ),
      )
      const next = updateColumn(archived, column.id, () => ({
        ...column,
        cards,
        layout: normalizeLayoutNode(layout, cards),
      }))
      return touchState(clearPmLinksForCardIds(next, removed))
    }
    case 'moveTab': {
      const sourceColumn = state.columns.find((column) => column.id === action.sourceColumnId)
      const targetColumn = state.columns.find((column) => column.id === action.targetColumnId)
      const movingCard = sourceColumn?.cards[action.tabId]

      if (!sourceColumn || !targetColumn || !movingCard) {
        return state
      }

      // 症状：拖动标签后卡片整张消失（目标 paneId 过期）或同一张卡同时挂在两列（源 paneId 过期）。
      // 根因：2026-08-02 审计——搬运原本是两次独立的 updateColumn，各自带内部 findPaneInLayout 守卫；
      //   过期的一端只让其中一步静默跳过，另一步已经提交（删了没写 / 写了没删）。
      // 为什么不在第二步补救：删除已经发生，回滚要重建整列；照 splitMoveTab 的范式在动手前一次性校验两端更简单可靠。
      if (
        !findPaneInLayout(sourceColumn.layout, action.sourcePaneId) ||
        !findPaneInLayout(targetColumn.layout, action.targetPaneId)
      ) {
        return state
      }

      if (
        action.sourceColumnId === action.targetColumnId &&
        action.sourcePaneId === action.targetPaneId
      ) {
        const next = updateColumn(state, action.sourceColumnId, (column) => ({
          ...column,
          layout: updatePaneNode(column.layout, action.sourcePaneId, (pane) => {
            if (!pane.tabs.includes(action.tabId)) {
              return pane
            }

            const tabs = insertAt(pane.tabs, action.tabId, action.index)
            return createPane(
              tabs,
              pane.activeTabId === action.tabId ? action.tabId : pane.activeTabId,
              pane.id,
              pane.tabHistory,
            )
          }),
        }))

        return touchState(next)
      }

      if (action.sourceColumnId === action.targetColumnId) {
        // 症状：同列跨 pane 拖到刚 split 出来的空 pane，卡片变成不在任何 pane 里的孤儿（Known Pitfall 21）。
        // 根因：先删源再写目标的两步式里，第一步的 collapseLayout 会顺手删掉此刻仍为空的 targetPane，
        //   第二步的 findPaneInLayout 守卫必然落空，于是删除已提交、写入被跳过。
        // 为什么不是"折叠后二次确认再回滚"（splitMoveTab:1955 那种）：这里两个 pane 在同一棵 layout 里，
        //   先插入再统一折叠即可——目标 pane 此时已非空不会被折叠掉，正是 pitfall 21 要求的原子路径。
        const next = updateColumn(state, action.sourceColumnId, (column) => {
          const withTabInserted = updatePaneNode(column.layout, action.targetPaneId, (pane) =>
            createPane(insertAt(pane.tabs, action.tabId, action.index), action.tabId, pane.id, pane.tabHistory),
          )

          const layout = collapseLayout(
            updatePaneNode(withTabInserted, action.sourcePaneId, (pane) =>
              createPane(
                pane.tabs.filter((tabId) => tabId !== action.tabId),
                pane.activeTabId === action.tabId ? '' : pane.activeTabId,
                pane.id,
                pane.tabHistory,
              ),
            ),
          )

          return {
            ...column,
            layout: normalizeLayoutNode(layout, column.cards),
          }
        })

        return touchState(next)
      }

      // 症状：看板卡拖到另一列后目标看板三道全空，项卡留在源列成了游离卡，跑着的项卡还在写源工作区。
      // 根因（2026-11-20 审查）：项卡只在 column.cards、不在 pane.tabs，这里只搬了看板卡这一张。
      // 为什么不连项卡一起搬：项卡的会话属于源工作区，跨工作区要逐张 rebind 并停流，还会覆盖目标工作区的看板存档；先拒绝。
      if (movingCard.model === AUTOMATIONBOARD_TOOL_MODEL) {
        return state
      }

      let nextState = state

      nextState = updateColumn(nextState, action.sourceColumnId, (column) => {
        if (!column.cards[action.tabId]) {
          return column
        }

        const cards = { ...column.cards }
        delete cards[action.tabId]

        const layout = collapseLayout(
          updatePaneNode(column.layout, action.sourcePaneId, (pane) =>
            createPane(
              pane.tabs.filter((tabId) => tabId !== action.tabId),
              pane.activeTabId === action.tabId ? '' : pane.activeTabId,
              pane.id,
              pane.tabHistory,
            ),
          ),
        )

        return {
          ...column,
          cards,
          layout: normalizeLayoutNode(layout, cards),
        }
      })

      nextState = updateColumn(nextState, action.targetColumnId, (column) => {
        if (!findPaneInLayout(column.layout, action.targetPaneId)) {
          return column
        }

        const cards = {
          ...column.cards,
          [action.tabId]: rebindCardToColumn(state, column, movingCard),
        }

        return {
          ...column,
          cards,
          layout: updatePaneNode(column.layout, action.targetPaneId, (pane) =>
            createPane(insertAt(pane.tabs, action.tabId, action.index), action.tabId, pane.id, pane.tabHistory),
          ),
        }
      })

      return touchState(detachPmLinksForCardId(nextState, action.tabId))
    }
    case 'reorderTab': {
      const next = updateColumn(state, action.columnId, (column) => ({
        ...column,
        layout: updatePaneNode(column.layout, action.paneId, (pane) => {
          if (!pane.tabs.includes(action.tabId)) {
            return pane
          }

          const tabs = insertAt(pane.tabs, action.tabId, action.index)
          return createPane(
            tabs,
            pane.activeTabId === action.tabId ? action.tabId : pane.activeTabId,
            pane.id,
            pane.tabHistory,
          )
        }),
      }))

      return touchState(next)
    }
    case 'setActiveTab': {
      const targetColumn = state.columns.find((column) => column.id === action.columnId)
      if (!targetColumn) {
        return state
      }

      let alreadyActive = false
      updatePaneNode(targetColumn.layout, action.paneId, (pane) => {
        alreadyActive = pane.activeTabId === action.tabId || !pane.tabs.includes(action.tabId)
        return pane
      })

      if (alreadyActive) {
        return state
      }

      const next = updateColumn(state, action.columnId, (column) => ({
        ...column,
        layout: updatePaneNode(column.layout, action.paneId, (pane) =>
          createPane(pane.tabs, action.tabId, pane.id, pane.tabHistory),
        ),
      }))

      return touchState(next)
    }
    case 'resizePane': {
      const next = updateColumn(state, action.columnId, (column) => ({
        ...column,
        layout: updateSplitNode(column.layout, action.splitId, (split) =>
          createSplit(
            split.direction,
            split.children,
            normalizeSplitRatios(action.ratios, split.children.length),
            split.id,
          ),
        ),
      }))

      return touchState(next)
    }
    case 'setCardDraft': {
      const current = state.columns.find((column) => column.id === action.columnId)?.cards[action.cardId]
      if (!current || current.draft === action.draft) {
        return state
      }

      return touchState(
        updateCard(state, action.columnId, action.cardId, (card) => ({
          ...card,
          draft: action.draft,
        })),
      )
    }
    case 'clearStickyNoteArchive': {
      if (!(action.workspacePath in state.stickyNoteArchive)) {
        return state
      }

      const stickyNoteArchive = { ...state.stickyNoteArchive }
      delete stickyNoteArchive[action.workspacePath]
      return touchState({ ...state, stickyNoteArchive })
    }
    case 'updateStickyNoteViewState': {
      const stickyNoteArchive = updateStickyNoteArchiveViewState(
        state.stickyNoteArchive,
        action.workspacePath,
        action.viewState,
      )
      return stickyNoteArchive === state.stickyNoteArchive
        ? state
        : touchState({ ...state, stickyNoteArchive })
    }
    case 'appendMessages':
      return touchState(
        updateCard(state, action.columnId, action.cardId, (card) => ({
          ...card,
          messages: appendUniqueCardMessages(card.messages, action.messages),
        })),
      )
    case 'stripDuplicateErrorMessages': {
      const card = state.columns.find((column) => column.id === action.columnId)?.cards[action.cardId]
      if (!card || stripConsecutiveDuplicateErrorMessages(card.messages) === card.messages) {
        return state
      }
      return touchState(
        updateCard(state, action.columnId, action.cardId, (current) => ({
          ...current,
          messages: stripConsecutiveDuplicateErrorMessages(current.messages),
        })),
      )
    }
    case 'upsertMessages':
      return touchState(
        updateCard(state, action.columnId, action.cardId, (card) => ({
          ...card,
          messages: upsertCardMessages(card.messages, action.messages),
        })),
      )
    case 'resetCardConversation': {
      const resetColumn = state.columns.find((column) => column.id === action.columnId)
      const resetCard = resetColumn?.cards[action.cardId]
      const archived =
        resetCard && resetColumn?.workspacePath
          ? archiveChats(state, [{ card: resetCard }], resetColumn.workspacePath)
          : state

      const next = updateCard(archived, action.columnId, action.cardId, (card) => ({
        ...card,
        title: action.title ?? '',
        status: 'idle',
        sessionId: undefined,
        sessionModel: undefined,
        providerSessions: {},
        contextTransfer: undefined,
        streamId: undefined,
        backgroundWorkPending: false,
        autoUrgeActive: false,
        repeatLoopActive: false,
        repeatLoopRemaining: undefined,
        repeatLoopBatch: undefined,
        messageWindowTrimmed: undefined,
        unread: false,
        draft: '',
        queuedSends: [],
        wakeTimerActive: false,
        wakeTimerAutoActivated: false,
        wakeTimerQueuedSends: [],
        wakeTimerArmedAt: undefined,
        wakeTimerWakeAt: undefined,
        wakeTimerPendingTargetIds: [],
        wakeTimerCompleted: undefined,
        messages: [],
        messageCount: 0,
      }))

      return touchState(next)
    }
    case 'selectCardModel':
      return touchState(
        selectCardModel(
          state,
          action.columnId,
          action.cardId,
          action.provider,
          action.model,
          action.rememberGlobalPreference,
        ),
      )
    case 'updateCard': {
      const current = state.columns.find((column) => column.id === action.columnId)?.cards[action.cardId]
      if (!current) {
        return state
      }

      const changed = Object.entries(action.patch).some(([key, value]) =>
        !Object.is(current[key as keyof ChatCard], value),
      )
      if (!changed) {
        return state
      }

      const next = touchState(
        updateCard(state, action.columnId, action.cardId, (card) => ({
          ...card,
          ...action.patch,
        })),
      )

      // Sticky note edits also refresh the per-workspace archive so the note
      // survives closing the card or the whole workspace column. Editor tool
      // cards reuse `stickyNote` as a file path and must not be archived.
      if (
        typeof action.patch.stickyNote === 'string' &&
        current.model === STICKYNOTE_TOOL_MODEL &&
        !current.stickyNoteId?.trim()
      ) {
        const workspacePath =
          state.columns.find((column) => column.id === action.columnId)?.workspacePath ?? ''
        const archive = upsertStickyNoteArchiveEntry(
          next.stickyNoteArchive,
          workspacePath,
          action.patch.stickyNote,
        )
        if (archive !== next.stickyNoteArchive) {
          return { ...next, stickyNoteArchive: archive }
        }
      }

      return next
    }
    case 'appendAssistantDelta':
      return touchState(
        updateCard(state, action.columnId, action.cardId, (card) => {
          const last = card.messages[card.messages.length - 1]
          if (last && last.id === action.messageId) {
            const nextMeta = action.model?.trim()
              ? { ...(last.meta ?? {}), model: action.model.trim() }
              : last.meta
            return {
              ...card,
              messages: [
                ...card.messages.slice(0, -1),
                { ...last, content: `${last.content}${action.delta}`, meta: nextMeta },
              ],
            }
          }

          return {
            ...card,
            messages: card.messages.map((message) =>
              message.id === action.messageId
                ? {
                    ...message,
                    content: `${message.content}${action.delta}`,
                    meta: action.model?.trim()
                      ? { ...(message.meta ?? {}), model: action.model.trim() }
                      : message.meta,
                  }
                : message,
            ),
          }
        }),
      )
    case 'retryProjectScheduleRun': {
      const card = state.columns.find(column => column.id === action.columnId)?.cards[action.cardId]
      if (card?.status !== 'error' || card.messages.findLast(message => message.role === 'user')?.id !== action.promptId) {
        return state
      }
      const next = mapScheduledRuns(state, run =>
        run.cardId === action.cardId && !run.entryId && run.outcome === 'failed' ? { cardId: run.cardId } : run)
      return next === state ? state : touchState(next)
    }
    case 'finishProjectScheduleRun': {
      const next = settleScheduledRun(state, action.columnId, action.cardId, 'completed')
      return next === state ? state : touchState(next)
    }
    case 'finishStoppedStream':
      return touchState(
        updateCard(state, action.columnId, action.cardId, (card) => {
          const settledMessages = settleStoppedStreamMessages(card.messages)
          const stopReason = action.stoppedMessage?.meta?.kind === 'run-stopped'
            ? action.stoppedMessage.meta.stopReason
            : undefined
          // 攻形中断同列：命令没跑、决定权在用户，自动催续会把它重新启动。
          const shouldCancelAutoUrge =
            stopReason === 'manual' ||
            stopReason === 'user-interrupt' ||
            stopReason === 'attack-pattern-detected'
          // 2026-09-11：软中断进程仍活着，一律清会话会强迫下一轮 seeded 冷启动。
          // 只信 done 终态信封的明确标记；无终态兜底 / 硬杀回退仍按 #118 清理，见 #369。
          // 2026-09-21：Codex 也接上 app-server turn/interrupt（#382）——此前按 provider 区分，
          // 3 天 328 个 gpt-6 rollout 里 135 个是打断后的 seeded 冷启动壳子，最多省略 263 条。
          // 2026-12-03：Gemini 是单次无头进程，既无插话也无软中断，运行中追发需求必走硬杀；
          // 实测 gemini-cli 仅在整批工具完成后才同步落盘（无悬空 toolCall），被杀会话直接 --resume
          // 可完整保留已读文件与缓存（未落盘的极短首轮由 launchGeminiRun 自动回退新会话），见 #530。
          const shouldResetInterruptedSession =
            stopReason === 'user-interrupt' &&
            action.softInterrupted !== true &&
            card.provider !== 'gemini'
          const nextProviderSessions = shouldResetInterruptedSession
            ? { ...card.providerSessions }
            : card.providerSessions

          if (shouldResetInterruptedSession) {
            delete nextProviderSessions[card.provider]
          }

          return {
            ...card,
            status: 'idle',
            streamId: undefined,
            sessionId: shouldResetInterruptedSession ? undefined : card.sessionId,
            sessionModel: shouldResetInterruptedSession ? undefined : card.sessionModel,
            providerSessions: nextProviderSessions,
            autoUrgeActive: shouldCancelAutoUrge ? false : card.autoUrgeActive,
            completionGlow: false,
            backgroundWorkPending: false,
            unread: action.unread ?? card.unread,
            messages: action.stoppedMessage
              ? [...settledMessages, action.stoppedMessage]
              : settledMessages,
          }
        }),
      )
    case 'settleStreamActivities':
      return touchState(
        updateCard(state, action.columnId, action.cardId, (card) => ({
          ...card,
          messages: settleStoppedStreamMessages(card.messages),
        })),
      )
    case 'recordRecentWorkspace': {
      const path = action.path.trim()
      if (!path) {
        return state
      }

      const now = new Date().toISOString()
      const existing = state.settings.recentWorkspaces.filter(
        (workspace) => workspace.path.toLowerCase() !== path.toLowerCase(),
      )
      const recentWorkspaces = [{ path, openedAt: now }, ...existing].slice(0, maxRecentWorkspaces)

      return touchState({
        ...state,
        settings: { ...state.settings, recentWorkspaces },
      })
    }
    case 'removeRecentWorkspaces': {
      const lower = new Set(action.paths.map((path) => path.toLowerCase()))
      const recentWorkspaces = state.settings.recentWorkspaces.filter(
        (workspace) => !lower.has(workspace.path.toLowerCase()),
      )

      return touchState({
        ...state,
        settings: { ...state.settings, recentWorkspaces },
      })
    }
    case 'restoreSession': {
      const entry = state.sessionHistory.find((item) => item.id === action.entryId)
      if (!entry) {
        return state
      }

      const next = restoreSessionEntryToColumn(state, action.columnId, entry, action.paneId)

      return touchState({
        ...next,
        sessionHistory: next.sessionHistory.filter((item) => item.id !== action.entryId),
      })
    }
    case 'restoreSessionEntries': {
      const entryIds = new Set(action.entryIds)
      const entriesToRestore = state.sessionHistory
        .filter((entry) => entryIds.has(entry.id))
        .slice()
        .reverse()

      if (entriesToRestore.length === 0) {
        return state
      }

      let nextState = state

      for (const entry of entriesToRestore) {
        const columnId = findBestRestoreColumnId(nextState, entry)
        if (!columnId) {
          continue
        }

        nextState = restoreSessionEntryToColumn(nextState, columnId, entry)
      }

      return touchState({
        ...nextState,
        sessionHistory: nextState.sessionHistory.filter((entry) => !entryIds.has(entry.id)),
      })
    }
    case 'removeSessionHistory': {
      const idsToRemove = new Set(action.entryIds)
      return touchState({
        ...mapScheduledRuns(state, run => run.entryId && idsToRemove.has(run.entryId) ? undefined : run),
        sessionHistory: state.sessionHistory.filter((entry) => !idsToRemove.has(entry.id)),
      })
    }
    case 'importExternalSession': {
      const importedCard = buildRestoredCard(state, action.entry, action.cardId)
      if (action.cardId && (action.entry.messageCount ?? 0) > action.entry.messages.length) {
        importedCard.messageCount = action.entry.messageCount
        importedCard.messageWindowTrimmed = true
      }

      const next = rebindScheduledRun(
        insertCardIntoColumn(state, action.columnId, importedCard, action.paneId), action.entry.id, importedCard.id,
      )

      return touchState({
        ...next,
        sessionHistory: [action.entry, ...next.sessionHistory],
      })
    }
    case 'forkRepeatLoopRun':
    case 'forkConversation': {
      const column = state.columns.find((c) => c.id === action.columnId)
      if (!column) return state

      const sourceCard = column.cards[action.cardId]
      if (!sourceCard) return state

      const loop = action.type === 'forkRepeatLoopRun' ? action : null
      const forkPoint = action.type === 'forkConversation'
        ? resolveForkPointMessage(sourceCard.messages, action.messageId) : null
      if (loop) {
        const result = getRepeatLoopResult(sourceCard.repeatLoopBatch, loop.run)
        if (!result?.messageId || result.messageId !== loop.source.messages.at(-1)?.id ||
          result.archiveEntryId !== loop.source.archiveEntryId || column.cards[loop.branchCardId]) return state
      } else if (!forkPoint) return state
      const context = loop?.source ?? sourceCard
      // 症状：分叉出的卡已空闲，子代理面板却一直写「运行中」（2026-10-15 实证，Workflow wbnohzxd3）。
      // 根因：源会话的子代理只属于源进程，分叉卡永远收不到它的终态通知，复制过来的 running 永不收敛。
      // 不能只靠启动时的 retireUntrackedClaudeAgents：不重启应用就一直挂着。
      const forkedMessages = settleStoppedStreamMessages(context.messages.slice(0, forkPoint?.messageIndex))
      const language = state.settings.language

      const requestedSession = action.forkedSessionId?.trim()
      const forkedSessionId = requestedSession && requestedSession !== context.sessionId &&
        requestedSession !== sourceCard.sessionId ? requestedSession : undefined
      const forkedCard: ChatCard = {
        id: loop?.branchCardId ?? createId(),
        title: loop
          ? [getLocaleText(language).repeatLoopRun(loop.run), sourceCard.title].filter(Boolean).join(' · ')
          : getForkConversationTitle(language, sourceCard.title),
        ...(loop?.source.messageCount ? { messageCount: loop.source.messageCount, messageWindowTrimmed: true } : {}),
        sessionId: forkedSessionId,
        // A natively forked session carries the source model's context, so the
        // resume guard (pitfall 47) must keep the same session model tag.
        sessionModel: forkedSessionId ? context.sessionModel : undefined,
        providerSessions: {},
        streamId: undefined,
        status: 'idle',
        provider: context.provider,
        model: context.model,
        ...(context.profileId ? { profileId: context.profileId } : {}),
        ...(context.agentEngine ? { agentEngine: context.agentEngine } : {}),
        reasoningEffort: context.provider === sourceCard.provider && context.model === sourceCard.model
          ? sourceCard.reasoningEffort : getPreferredReasoningEffort(state.settings, context.provider, context.model),
        thinkingEnabled: sourceCard.thinkingEnabled,
        ...(context.provider === 'codex' && context.model === 'gpt-6.3-astra' && sourceCard.persistentMode === true
          ? { persistentMode: true }
          : {}),
        planMode: false,
        autoUrgeActive: false,
        autoUrgeProfileId: sourceCard.autoUrgeProfileId,
        repeatLoopActive: false,
        collapsed: false,
        unread: false,
        draft: forkPoint?.message.content ?? '',
        draftAttachments: forkPoint ? getChatMessageAttachments(forkPoint.message) : [],
        queuedSends: [],
        wakeTimerActive: false,
        wakeTimerAutoActivated: false,
        wakeTimerMode: sourceCard.wakeTimerMode ?? 'workspace-agents',
        wakeTimerDurationMinutes: sourceCard.wakeTimerDurationMinutes ?? 30,
        wakeTimerQueuedSends: [],
        wakeTimerPendingTargetIds: [],
        stickyNote: '',
        brainstorm: createDefaultBrainstormState(),
        pm: sourceCard.pm ? { ...sourceCard.pm } : createDefaultPmState(),
        pmTaskCardId: '',
        pmOwnerCardId: '',
        messages: forkedMessages,
      }

      const pane = findPaneForTab(column.layout, action.cardId)
      if (!pane) return state

      return touchState(
        updateColumn(state, action.columnId, (col) => ({
          ...col,
          cards: { ...col.cards, [forkedCard.id]: forkedCard },
          layout: updatePaneNode(col.layout, pane.id, (p) =>
            createPane([...p.tabs, forkedCard.id], forkedCard.id, p.id, p.tabHistory),
          ),
        })),
      )
    }
    case 'createAutomationBoardItem': {
      const column = state.columns.find((entry) => entry.id === action.columnId)
      const boardCard = getAutomationBoardCard(column, action.boardCardId)

      if (!column || !boardCard) {
        return state
      }

      const requirement = action.requirement.slice(0, automationBoardRequirementMaxChars)
      const provider = action.provider ?? column.provider
      // 症状（2026-09-08）：设置→模型里 Claude 默认已是 Fable 5.1，看板选「Claude」
      //   （= 用默认模型，存空串）建出来的项卡却是 claude-opus-5。
      // 根因：这里曾把空串兜成 shared/models 写死的 DEFAULT_*_MODEL，从没看
      //   settings.requestModels；聊天卡走的一直是 getEffectiveCardModel。
      // 为什么不留空串让发送时再解析：看板项卡在列表上直接显示 card.model，
      //   template-sync 也拿它和模板比对，都需要一个具体型号（pitfall #363）。
      const itemModel = getEffectiveCardModel(state.settings, provider, action.model ?? column.model)
      const itemCard: ChatCard = {
        ...createAutomationBoardItemCard({
          requirement,
          provider,
          model: itemModel,
          // 空串 / 未给 = 跟随设置里该模型记住的档位，与新开聊天卡同一条规则（2026-10-29）。
          reasoningEffort: resolveAutomationBoardReasoningEffort(
            state.settings,
            provider,
            itemModel,
            action.reasoningEffort,
          ),
          thinkingEnabled: action.thinkingEnabled,
          planMode: action.planMode,
          // 与 addTab 同一道守卫：工具卡永不提权，默认开关只播种给会话卡（default-admin-access SPEC）。
          adminAccess: !toolCardModels.has(itemModel) && (action.adminAccess ?? state.settings.defaultAdminAccess),
          language: state.settings.language,
        }),
        ...(action.cardId ? { id: action.cardId } : {}),
        ...(action.spawnedByAgent ? { spawnedByAgent: true } : {}),
        ...(action.parentCardId ? { parentCardId: action.parentCardId } : {}),
        ...(action.wakeTimerActive !== undefined ? { wakeTimerActive: action.wakeTimerActive } : {}),
        ...(action.wakeTimerMode ? { wakeTimerMode: action.wakeTimerMode } : {}),
        ...(typeof action.wakeTimerDurationMinutes === 'number'
          ? { wakeTimerDurationMinutes: action.wakeTimerDurationMinutes }
          : {}),
        ...(action.repeatLoopActive !== undefined ? { repeatLoopActive: action.repeatLoopActive } : {}),
        ...(typeof action.repeatLoopRemaining === 'number'
          ? { repeatLoopRemaining: action.repeatLoopRemaining }
          : {}),
      }

      // 卡片进 column.cards 但绝不进 pane.tabs —— 那正是"看板项"的定义。
      return touchState(
        updateColumn(state, action.columnId, (current) => ({
          ...current,
          cards: {
            ...current.cards,
            [itemCard.id]: itemCard,
            [action.boardCardId]: {
              ...current.cards[action.boardCardId]!,
              automationBoard: {
                ...boardCard.automationBoard!,
                items: placeAutomationBoardItem(
                  boardCard.automationBoard!.items,
                  {
                    cardId: itemCard.id,
                    lane: action.lane,
                    requirement,
                    templateId: action.templateId ?? '',
                    createdAt: new Date().toISOString(),
                  },
                  action.index,
                ),
              },
            },
          },
        })),
      )
    }
    case 'setAutomationBoardItemLane': {
      return updateAutomationBoard(state, action.columnId, action.boardCardId, (board) => {
        const existing = board.items.find((item) => item.cardId === action.cardId)
        if (!existing) {
          return null
        }

        return {
          ...board,
          items: placeAutomationBoardItem(
            board.items,
            { ...existing, lane: action.lane },
            action.index,
          ),
        }
      })
    }
    case 'setAutomationBoardLaneWidths': {
      return updateAutomationBoard(state, action.columnId, action.boardCardId, (board) => {
        if (!action.widths) {
          if (!board.laneWidths) {
            return null
          }

          // 刻意 delete 而不是写回 {1,1,1}："从没调过"与"调回均分"在磁盘上必须
          // 是同一种状态，否则每个存档都会凭空长出一个等于默认值的字段。
          const next = { ...board }
          delete next.laneWidths
          return next
        }

        return { ...board, laneWidths: action.widths }
      })
    }
    case 'setAutomationBoardComposeDefaults': {
      return updateAutomationBoard(state, action.columnId, action.boardCardId, (board, column) => ({
        ...board,
        // 基底是"当前值 ?? 列默认"而不是 schema 默认：面板一次只发一个字段，用
        // schema 默认兜底会让第一次拨思考深度顺手把 provider/model 抹成 codex/空。
        composeDefaults: {
          ...(board.composeDefaults ?? {
            provider: column.provider,
            model: column.model,
            reasoningEffort: '',
            thinkingEnabled: true,
            planMode: false,
            // 必须与 AutomationBoardCard 未落盘时的显示兜底同口径（2026-11-20 审查：
            // 写死 false 会让第一次只改模型就把界面上勾着的超管悄悄落盘成关）。
            adminAccess: state.settings.defaultAdminAccess,
          }),
          ...action.patch,
        },
      }))
    }
    case 'setAutomationBoardDraft': {
      return updateAutomationBoard(state, action.columnId, action.boardCardId, (board) => {
        const draft = action.draft.slice(0, automationBoardRequirementMaxChars)
        if ((board.draft ?? '') === draft) {
          return null
        }

        if (!draft) {
          // 清空就删字段，别在每个存档里留一个空串（同 laneWidths 那条规矩）。
          const next = { ...board }
          delete next.draft
          return next
        }

        return { ...board, draft }
      })
    }
    case 'stampAutomationBoardItem': {
      return updateAutomationBoard(state, action.columnId, action.boardCardId, (board) => {
        if (!board.items.some((item) => item.cardId === action.cardId)) {
          return null
        }

        return {
          ...board,
          items: board.items.map((item) =>
            item.cardId === action.cardId
              ? {
                  ...item,
                  ...(action.patch.requirement !== undefined
                    ? { requirement: action.patch.requirement.slice(0, automationBoardRequirementMaxChars) }
                    : {}),
                  ...(action.patch.startedAt !== undefined ? { startedAt: action.patch.startedAt } : {}),
                  ...(action.patch.completedAt !== undefined
                    ? { completedAt: action.patch.completedAt }
                    : {}),
                }
              : item,
          ),
        }
      })
    }
    case 'removeAutomationBoardItem': {
      const column = state.columns.find((entry) => entry.id === action.columnId)
      const boardCard = getAutomationBoardCard(column, action.boardCardId)

      if (!column || !boardCard || !boardCard.automationBoard!.items.some((item) => item.cardId === action.cardId)) {
        return state
      }

      // 症状：从看板删掉一项，那张卡的整段会话人间蒸发，历史里也找不回；
      //   而同样"我不看它了"的关标签（case 'closeTab'）是归档，可恢复。
      // 根因：2026-08-16——看板删除分支从上线起就没碰过 sessionHistory，
      //   与 moveAutomationBoardItemToPane 那条"刻意不归档"不同，这里是漏了。
      // 为什么不是加个"保留卡片"选项：卡片不在任何 pane 里，留着就是孤儿；
      //   归档才是这条路径唯一能让用户找回的出口。
      const removedCard = action.deleteCard ? column.cards[action.cardId] : undefined
      const sessionHistory =
        removedCard && column.workspacePath.trim() !== ''
          ? archiveCardToHistory(state.sessionHistory, removedCard, column.workspacePath, undefined, state.settings.language)
          : state.sessionHistory

      return touchState(
        updateColumn({ ...state, sessionHistory }, action.columnId, (current) => {
          const cards = { ...current.cards }
          if (action.deleteCard) {
            delete cards[action.cardId]
          }

          cards[action.boardCardId] = {
            ...current.cards[action.boardCardId]!,
            automationBoard: {
              ...boardCard.automationBoard!,
              items: boardCard.automationBoard!.items.filter((item) => item.cardId !== action.cardId),
            },
          }

          return { ...current, cards }
        }),
      )
    }
    case 'clearAutomationBoardLane': {
      const column = state.columns.find((entry) => entry.id === action.columnId)
      const boardCard = getAutomationBoardCard(column, action.boardCardId)
      const board = boardCard?.automationBoard
      const doomed = board?.items.filter((item) => item.lane === action.lane) ?? []

      // 空泳道原样返回：白写一次盘会打穿整列的 memo（pitfall 49 同族）。
      if (!column || !boardCard || !board || doomed.length === 0) {
        return state
      }

      const doomedIds = new Set(doomed.map((item) => item.cardId))

      // 与单项删除同一条规矩：清空前逐张入档，否则一次点击带走几十段会话且无从找回。
      // 顺序按泳道原顺序遍历，prependSessionHistoryEntry 会把它们倒序压栈，
      // 结果与逐个关标签一致（最后处理的排在历史最前）。
      let sessionHistory = state.sessionHistory
      if (column.workspacePath.trim() !== '') {
        for (const item of doomed) {
          const card = column.cards[item.cardId]
          if (card) {
            sessionHistory = archiveCardToHistory(sessionHistory, card, column.workspacePath, undefined, state.settings.language)
          }
        }
      }

      return touchState(
        updateColumn({ ...state, sessionHistory }, action.columnId, (current) => {
          const cards = { ...current.cards }
          for (const cardId of doomedIds) {
            delete cards[cardId]
          }

          cards[action.boardCardId] = {
            ...current.cards[action.boardCardId]!,
            automationBoard: {
              ...board,
              items: board.items.filter((item) => !doomedIds.has(item.cardId)),
            },
          }

          return { ...current, cards }
        }),
      )
    }
    case 'moveAutomationBoardItemToPane': {
      const column = state.columns.find((entry) => entry.id === action.columnId)
      const boardCard = getAutomationBoardCard(column, action.boardCardId)
      const board = boardCard?.automationBoard

      // pitfall 237：多步搬运必须在动手前一次性校验两端，否则过期的一端会让
      // "摘除已提交 / 插入被跳过"落地，卡片变成不在任何容器里的孤儿。
      if (
        !column ||
        !board ||
        !column.cards[action.cardId] ||
        !board.items.some((item) => item.cardId === action.cardId) ||
        !findPaneInLayout(column.layout, action.paneId)
      ) {
        return state
      }

      // 项一旦被摘掉，`templateId` 这条血缘就只剩卡片能承载了——不落一次，拖回来
      // 的实例会变成"不属于任何模板"，防自触发随之失效（见 schema 里的注释）。
      // 只在真有血缘时才写，否则会破坏"卡片对象身份不变"这条无缝性保证。
      const poppedTemplateId = board.items.find((item) => item.cardId === action.cardId)?.templateId
      const poppedCard = column.cards[action.cardId]!
      const stampedCard =
        poppedTemplateId && poppedCard.automationBoardTemplateId !== poppedTemplateId
          ? { ...poppedCard, automationBoardTemplateId: poppedTemplateId }
          : poppedCard

      // 刻意不归档进 sessionHistory：卡片没有被关闭，只是换了展现容器。
      return touchState(
        updateColumn(state, action.columnId, (current) => ({
          ...current,
          cards: {
            ...current.cards,
            [action.cardId]: stampedCard,
            [action.boardCardId]: {
              ...current.cards[action.boardCardId]!,
              automationBoard: {
                ...board,
                items: board.items.filter((item) => item.cardId !== action.cardId),
              },
            },
          },
          layout: updatePaneNode(current.layout, action.paneId, (pane) =>
            createPane(
              insertAt(pane.tabs, action.cardId, action.index),
              action.cardId,
              pane.id,
              pane.tabHistory,
            ),
          ),
        })),
      )
    }
    case 'moveTabToAutomationBoard': {
      const column = state.columns.find((entry) => entry.id === action.columnId)
      const boardCard = getAutomationBoardCard(column, action.boardCardId)
      const board = boardCard?.automationBoard
      const movingCard = column?.cards[action.tabId]
      const sourcePane = column ? findPaneInLayout(column.layout, action.paneId) : undefined

      if (
        !column ||
        !board ||
        !movingCard ||
        !sourcePane ||
        !sourcePane.tabs.includes(action.tabId) ||
        // 看板不能吞掉自己，也不能吞掉另一张看板卡（会造成拥有关系成环）。
        action.tabId === action.boardCardId ||
        movingCard.model === AUTOMATIONBOARD_TOOL_MODEL
      ) {
        return state
      }

      const requirement = resolveAutomationBoardRequirementFromCard(movingCard)

      return touchState(
        updateColumn(state, action.columnId, (current) => {
          const layout = collapseLayout(
            updatePaneNode(current.layout, action.paneId, (pane) =>
              createPane(
                pane.tabs.filter((tabId) => tabId !== action.tabId),
                pane.activeTabId === action.tabId ? '' : pane.activeTabId,
                pane.id,
                pane.tabHistory,
              ),
            ),
          )

          const cards = {
            ...current.cards,
            [action.boardCardId]: {
              ...current.cards[action.boardCardId]!,
              automationBoard: {
                ...board,
                items: placeAutomationBoardItem(
                  board.items,
                  {
                    cardId: action.tabId,
                    lane: action.lane,
                    requirement,
                    // 平常吸收进来的会话不属于任何模板，否则触发器会把它误判成
                    // 自触发。但一张**曾经被拖出去的模板实例**必须认回自己的血缘，
                    // 不然监工拖出再拖回就会开始无限自触发（见 schema 注释）。
                    templateId: movingCard.automationBoardTemplateId ?? '',
                    createdAt: new Date().toISOString(),
                  },
                  action.index,
                ),
              },
            },
          }

          return { ...current, cards, layout: normalizeLayoutNode(layout, cards) }
        }),
      )
    }
    case 'saveAutomationBoardTemplate': {
      return withAutomationBoardWorkspaceState(state, action.workspacePath, (current) => {
        const rest = current.templates.filter((template) => template.id !== action.template.id)
        const existingIndex = current.templates.findIndex(
          (template) => template.id === action.template.id,
        )

        if (existingIndex < 0) {
          return { ...current, templates: [...rest, action.template] }
        }

        const templates = [...rest]
        templates.splice(existingIndex, 0, action.template)
        return { ...current, templates }
      })
    }
    case 'removeAutomationBoardTemplate': {
      return withAutomationBoardWorkspaceState(state, action.workspacePath, (current) => ({
        ...current,
        templates: current.templates.filter((template) => template.id !== action.templateId),
      }))
    }
    case 'renameAutomationBoardTemplate': {
      return withAutomationBoardWorkspaceState(state, action.workspacePath, (current) => ({
        ...current,
        templates: current.templates.map((template) =>
          template.id === action.templateId ? { ...template, name: action.name.trim() } : template,
        ),
      }))
    }
    /**
     * 刻意是**浅**合并。trigger 是个对象，调用方一律传完整的 trigger；深合并
     * 会让"把某个子字段关掉"变得不可表达（undefined 与"没传"分不开）。
     */
    case 'updateAutomationBoardTemplate': {
      return withAutomationBoardWorkspaceState(state, action.workspacePath, (current) => ({
        ...current,
        templates: current.templates.map((template) =>
          template.id === action.templateId ? { ...template, ...action.patch } : template,
        ),
      }))
    }
    case 'setAutomationBoardTemplateInstance': {
      return withAutomationBoardWorkspaceState(state, action.workspacePath, (current) => ({
        ...current,
        templates: current.templates.map((template) =>
          template.id === action.templateId
            ? { ...template, instanceCardId: action.cardId }
            : template,
        ),
      }))
    }
    default:
      return state
  }
}

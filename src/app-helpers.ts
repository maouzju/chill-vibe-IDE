import { createDefaultState, createMessage, getAutomationBoard, getOrderedColumnCards } from '../shared/default-state'
import type {
  AppLanguage,
  AppState,
  BoardColumn,
  ChatCard,
  ChatMessage,
  LayoutNode,
  LocalModelEntry,
  Provider,
  StreamActivity,
  StreamAssistantMessage,
  StreamCompletion,
} from '../shared/schema'
import { findPaneInLayout, hasChatMessageId } from './state'
import { claudeQuestionBlocks } from '../shared/claude-text-context'
import { getLocaleText } from '../shared/i18n'
import { AUTOMATIONBOARD_TOOL_MODEL, BRAINSTORM_TOOL_MODEL, GIT_TOOL_MODEL, STICKYNOTE_TOOL_MODEL, isToolCardModel } from '../shared/models'
import type { ChatStreamSource } from './api'
import type { SendMessageOrigin } from './components/deferred-send-queue'
import { selectDockedAgentStatus } from './components/chat-card-parsing'
import { hasRunningSubagentsCached } from './components/layout-memoization'
import { automationBoardHasActiveRun } from './components/automation-board-transitions'
import { isAgentDeclaredPending } from '../shared/agent-pending-marker'

// 什么时候值得去探一次本机 Ollama 状态。两个消费方互不相干：
// · 「路由」页的本地模型条目 —— 模型名下拉要列出已装模型，与自动鞭策没有任何关系；
// · 「设置」页的鞭策判官 —— 只有开了自动鞭策才用得上。
// 漏掉路由页这一支的后果是：打开路由页时状态仍是 null，装了 Ollama 也列不出模型，
// 而离线提示又因为 `undefined === false` 为假而不显示，用户只看到一个空的输入框。
export const shouldSyncOllamaStatus = (settings: {
  activeTopTab: string
  autoUrgeEnabled: boolean
}) =>
  settings.activeTopTab === 'routing' ||
  (settings.activeTopTab === 'settings' && settings.autoUrgeEnabled)

export type LoadStatus = 'loading' | 'ready' | 'error'
export type SaveStatus = 'idle' | 'saving' | 'saved' | 'error'

export type ActiveStream = {
  cardId: string
  streamId: string
  provider: Provider
  source: ChatStreamSource
  assistantMessageId?: string
  assistantItemId?: string
  assistantSegmentId?: string
  suppressOutputAfterAskUser?: boolean
}

export type OnboardingStage = 'loading' | 'setup' | 'account' | 'model' | 'complete'
export type OnboardingAccountState = 'idle' | 'connected' | 'skipped'
export type OnboardingModelState = 'idle' | 'confirmed'
export type OnboardingImportState = 'idle' | 'imported' | 'skipped'

export type ProfileDraft = {
  name: string
  baseUrl: string
  apiKey: string
}

export type StoppedRunReason =
  | 'manual'
  | 'user-interrupt'
  | 'ask-user-answer'
  | 'attack-pattern-detected'

// 会话历史里算「被中断」而不是「正常结束」的原因。
// 攻形中断和用户主动停止一样是没跑完的会话，必须同列，否则历史列表会把它
// 显示成正常结束（workspace-column-history 的 lifecycle 判据）。
export const interruptedRunReasons: readonly StoppedRunReason[] = [
  'manual',
  'user-interrupt',
  'attack-pattern-detected',
]

export const isInterruptedRunReason = (reason: string | undefined): boolean =>
  interruptedRunReasons.some((entry) => entry === reason)

/**
 * 流以「Stream not found.」收场时，要不要跑"这一轮正常结束"的那串回调
 * （自动鞭策 / 自动化看板模板触发）。
 *
 * 症状：用户在流式输出中直接发新消息触发自动打断后，被打断的这一轮仍被当成
 *   正常结束——自动鞭策把刚被用户叫停的卡重新启动，看板模板也跟着误触发。
 * 根因：该收尾分支从不查本轮 stopReason，而打断路径早已把 'user-interrupt'
 *   写进 stoppedRunReasonRef；normalCompletion 在那里被硬编码成 true。
 * 被否决：整条分支不再收尾 —— 唤醒链的 forceRelease 必须照常放行，否则等这张
 *   卡的下游会永久卡死（见 wake-timer design.md「链断点的解锁」）。这里只压住
 *   成功回调，收尾本身不动。
 * 规格：wake-timer requirements.md 第 19 条「手动停止、用户打断、终端错误也不算完成」。
 */
export const shouldRunCompletionCallbacksForLostStream = ({
  stopReason,
}: {
  stopReason: StoppedRunReason | undefined
}): boolean => !isInterruptedRunReason(stopReason)

export const emptyProfileDraft = (): ProfileDraft => ({
  name: '',
  baseUrl: '',
  apiKey: '',
})

// 「新增本地模型」草稿的初始值。抽成函数是因为 App.tsx 有两处要用（初始化与保存后重置），
// 之前两处各写一份字面量，改默认 harness 时极易只改一处、留下一半旧默认。
// harness 默认与 createLocalModelEntry / localModelEntrySchema 保持一致（codex）。
export const emptyLocalModelDraft = (): Omit<LocalModelEntry, 'id'> => ({
  label: '',
  harness: 'codex',
  baseUrl: '',
  apiKey: '',
  model: '',
})

export const onboardingStorageKey = 'chill-vibe:onboarding:v1'
export const onboardingLanguages = [
  { value: 'zh-CN' as const, flag: '\u{1F1E8}\u{1F1F3}', label: '\u4E2D\u6587' },
  { value: 'en' as const, flag: '\u{1F1FA}\u{1F1F8}', label: 'English' },
] as const

export const getAgentDoneSoundUrl = (baseUrl?: string) => {
  const resolvedBaseUrl =
    baseUrl ??
    (typeof import.meta !== 'undefined' && typeof import.meta.env?.BASE_URL === 'string'
      ? import.meta.env.BASE_URL
      : '/')

  return `${resolvedBaseUrl.endsWith('/') ? resolvedBaseUrl : `${resolvedBaseUrl}/`}agent-done.wav`
}

export const getAllAgentsDoneSoundUrl = (baseUrl?: string) => {
  const resolvedBaseUrl =
    baseUrl ??
    (typeof import.meta !== 'undefined' && typeof import.meta.env?.BASE_URL === 'string'
      ? import.meta.env.BASE_URL
      : '/')

  return `${resolvedBaseUrl.endsWith('/') ? resolvedBaseUrl : `${resolvedBaseUrl}/`}all-agents-done.wav`
}

export const getCompletionSoundPlan = ({
  stopped,
  agentDoneSoundEnabled,
  allAgentsDoneSoundEnabled,
  workspaceDoneSoundEnabled,
}: {
  stopped: boolean | undefined
  agentDoneSoundEnabled: boolean
  allAgentsDoneSoundEnabled: boolean
  workspaceDoneSoundEnabled: boolean
}) => ({
  playAgentDone: !stopped && agentDoneSoundEnabled,
  checkAllAgentsDone: !stopped && allAgentsDoneSoundEnabled,
  checkWorkspaceDone: !stopped && workspaceDoneSoundEnabled,
})

export const getStreamDonePlan = ({
  stopped,
  completion,
}: {
  stopped?: boolean
  completion?: StreamCompletion
}) => {
  const kind = stopped
    ? 'stopped'
    : completion === 'background-pending'
      ? 'background-pending'
      : 'terminal'

  return {
    kind,
    finalizeLogicalRun: kind !== 'background-pending',
    runSuccessCallbacks: kind === 'terminal',
    // 症状：用户报「延后消息有时不会触发发送」（2026-11-03），卡片已 idle，「已延后 N 条」一直挂着。
    // 根因：Stop 钩子只要 session_crons / background_tasks 非空就判 background-pending，而
    //   Chill Vibe 自己就让父 agent 给后台 Workflow 定 3 小时自查闹钟；闹钟/后台 shell 不散，
    //   每一轮都是 pending，延后队列只在 terminal 才放行，最多挂到 4 小时空闲回收。
    // 为什么不能只放行 terminal：「延后」的语义是"等这一轮回复说完"，pending 时 CLI 已空闲、
    //   可以接新输入（用户左键直接发也是这么走的）；后台任务没有上界，不能让队列陪着等。
    releaseQueuedSends: true,
  } as const
}

export const isAllAgentWorkComplete = ({
  activeStreamCount,
  queuedSendCount,
  cards,
}: {
  activeStreamCount: number
  queuedSendCount: number
  cards: ReadonlyArray<{
    status: ChatCard['status']
    backgroundWorkPending?: boolean
    wakeTimerQueuedSends?: readonly unknown[]
  }>
}) =>
  activeStreamCount === 0 &&
  queuedSendCount === 0 &&
  cards.every(
    (card) =>
      card.status !== 'streaming' &&
      card.backgroundWorkPending !== true &&
      (card.wakeTimerQueuedSends?.length ?? 0) === 0,
  )

/**
 * 2026-12-29：空闲自动更新/归档复用的「卡片是否仍在运转」，与 PaneView/state 的
 * tab 运行态同口径。主回合已结束（status=idle）但子 agent 或看板 running 道还在跑时，
 * 重启应用会打断它们，不能因为 isAllAgentWorkComplete 为真就安装更新。
 */
export const isCardRuntimeActive = (
  card: ChatCard,
  columnCards: Record<string, ChatCard>,
) =>
  card.status === 'streaming' ||
  (card.status === 'idle' && (hasRunningSubagentsCached(card.messages) || isAgentDeclaredPending(card))) ||
  automationBoardHasActiveRun(getAutomationBoard(card), columnCards)

// An untitled chat only gets a real title after its first turn, so a queued
// wake-timer send would otherwise sit behind an anonymous "新会话" tab. Surface
// the waiting state on the tab label until the chat earns its own title.
export const resolvePaneTabTitle = (
  card: {
    title: string
    model: string
    toolTabTitle?: string
    stickyNote?: string
    wakeTimerQueuedSends?: readonly unknown[]
  },
  labels: { fallbackTitle: string; pendingWakeTitle: string },
) => {
  if (card.toolTabTitle && isToolCardModel(card.model)) {
    return card.toolTabTitle
  }

  if (card.model === GIT_TOOL_MODEL) {
    return 'Git'
  }

  if (card.model === BRAINSTORM_TOOL_MODEL) {
    return card.title || 'Brainstorm'
  }

  if (card.model === STICKYNOTE_TOOL_MODEL) {
    const firstLine = card.stickyNote?.split(/\r?\n/, 1)[0]?.trim()
    return firstLine || card.title || '便签'
  }

  if (card.title) {
    return card.title
  }

  if ((card.wakeTimerQueuedSends?.length ?? 0) > 0) {
    return labels.pendingWakeTitle
  }

  return labels.fallbackTitle
}

export const readFileAsBase64 = (file: File) =>
  new Promise<string>((resolve, reject) => {
    const reader = new FileReader()

    reader.onload = () => {
      if (typeof reader.result !== 'string') {
        reject(new Error('Unable to read the selected file.'))
        return
      }

      const commaIndex = reader.result.indexOf(',')
      resolve(commaIndex >= 0 ? reader.result.slice(commaIndex + 1) : reader.result)
    }

    reader.onerror = () => {
      reject(new Error('Unable to read the selected file.'))
    }

    reader.readAsDataURL(file)
  })

export const errorMessage = (error: unknown, fallback: string) =>
  error instanceof Error ? error.message : fallback

export const getColumnById = <T extends Pick<BoardColumn, 'id'>>(columns: T[], columnId: string) =>
  columns.find((column) => column.id === columnId)

export const importErrorMessage = (error: unknown, fallback: string, tooLargeFallback: string) => {
  const message = errorMessage(error, fallback)
  return /cc-switch export is too large|payload is too large|entity too large/i.test(message)
    ? tooLargeFallback
    : message
}

export const getResumeSessionIdForModel = (
  card: Pick<ChatCard, 'sessionId' | 'sessionModel'>,
  model: string,
) => {
  if (!card.sessionId?.trim()) {
    return undefined
  }

  const requestedModel = model.trim()
  const sessionModel = card.sessionModel?.trim()
  if (!sessionModel) {
    return undefined
  }

  return sessionModel === requestedModel ? card.sessionId : undefined
}

// 换模型后的重放档位由 seeding 模块定，这里只是给既有调用方留着导入路径。
export { resolveChatReplayMode } from './chat-request-seeding'

// An empty send means "continue from here": only allowed when the card already
// has something to continue (resumable session or user/assistant history) and
// is not mid-stream. A card holding just a system notice is not continuable.
export const canSendEmptyContinuation = (
  card: Pick<ChatCard, 'messages' | 'sessionId' | 'status'>,
): boolean => {
  if (card.status === 'streaming') {
    return false
  }

  const hasResumableSession = Boolean(card.sessionId?.trim())
  const hasHistory = card.messages.some(
    (message) => message.role === 'user' || message.role === 'assistant',
  )

  return hasResumableSession || hasHistory
}

// 症状：点「继续」后 0.5~4.6 秒又被停下，得再点一次。
// 根因：sendDisabled 用的是渲染时刻的卡片状态，点击到 sendMessage 之间卡片可能已被自发
//   轮次 / 鞭策 / 唤醒拉成 streaming；这条空发送走进 streaming 分支会被当成「打断并排队」，
//   把刚起的那一轮当场软中断，还往队列里塞一条空消息。
// 为什么不把 canSendEmptyContinuation 改宽：它对 streaming 卡本来就返回 false，
//   竞态发生在渲染与点击之间，只有 sendMessage 拿着实时状态才判得准。
// 只丢「用户自己点的、无内容、非 ask-user 答复、非显式打断/延后」的空发送；有内容的、
//   答 ask-user 的、队列/唤醒批次的「立即发送」和自动化入口都是用户或系统点名的动作，照旧。
export const shouldDropEmptyContinuationWhileStreaming = (input: {
  cardStatus: ChatCard['status']
  hasContent: boolean
  answersPendingAskUser: boolean
  mode?: 'auto' | 'defer' | 'interrupt'
  origin?: SendMessageOrigin
}): boolean =>
  input.cardStatus === 'streaming' &&
  !input.hasContent &&
  !input.answersPendingAskUser &&
  (input.mode ?? 'auto') === 'auto' &&
  (input.origin ?? 'user') === 'user'

// 症状：2026-11-20 用户反馈「聊天容易直接杀掉会话里的子 agent」——流式中左键发消息，
//   在跑的子代理 / 后台 Workflow 当场全灭。
// 根因：auto 发送在流式中 = 排队 + 软打断，而 CLI 的 interrupt 会 kill 全部 running 子代理
//   （pitfall #318 三路实证；不打断、回合结束再发则子代理全程存活，见 probe-claude-subagent-next-turn）。
// 决策：卡上最新子代理快照还有运行中条目时，auto 发送只排队不打断；显式「立即发送」(interrupt) 照旧。
export const shouldQueueSendToKeepSubagentsAlive = (input: {
  mode?: 'auto' | 'defer' | 'interrupt'
  messages: ChatMessage[]
}): boolean =>
  (input.mode ?? 'auto') === 'auto' && selectDockedAgentStatus(input.messages) !== null

// 流式中哪些发送先尝试「插进正在跑的回合」：只有普通的 auto 发送、带内容、不是斜杠命令、
// 不在等压缩。显式 interrupt / defer 是用户点名的语义；斜杠命令插进去会被当正文。
export const shouldTryMidTurnInject = (input: {
  mode?: 'auto' | 'defer' | 'interrupt'
  hasContent: boolean
  isSlashCommand: boolean
  waitsForCompaction: boolean
}): boolean =>
  (input.mode ?? 'auto') === 'auto' &&
  input.hasContent &&
  !input.isSlashCommand &&
  !input.waitsForCompaction

export const getRoutingImportText = (language: AppState['settings']['language']) =>
  language === 'en'
    ? {
        importSummary: (
          source: string,
          total: number,
          claudeCount: number,
          codexCount: number,
          addedCount: number,
          updatedCount: number,
        ) =>
          `Imported ${total} profiles from ${source} (Claude ${claudeCount}, Codex ${codexCount}). Added ${addedCount}, updated ${updatedCount}.`,
        importError: 'Unable to import cc-switch routing settings.',
        importTooLarge:
          'That cc-switch export is too large to upload. Use "Import default db" or choose a smaller SQL export.',
      }
    : {
        importSummary: (
          source: string,
          total: number,
          claudeCount: number,
          codexCount: number,
          addedCount: number,
          updatedCount: number,
        ) =>
          `已从 ${source} 导入 ${total} 个配置（Claude ${claudeCount}，Codex ${codexCount}）。新增 ${addedCount} 个，更新 ${updatedCount} 个。`,
        importError: '无法导入 cc-switch 路由配置。',
        importTooLarge:
          '所选 cc-switch 导出文件太大，无法上传。请使用"导入默认数据库"或选择更小的 SQL 导出文件。',
      }

export const isFirstOpenState = (state: AppState) => {
  const providerProfiles = state.settings.providerProfiles
  const hasProfiles =
    providerProfiles.claude.profiles.length > 0 ||
    providerProfiles.codex.profiles.length > 0 ||
    Boolean(providerProfiles.claude.activeProfileId) ||
    Boolean(providerProfiles.codex.activeProfileId)
  if (hasProfiles || state.columns.length !== 2) {
    return false
  }
  const [developmentColumn, reviewColumn] = state.columns
  if (!developmentColumn || !reviewColumn) {
    return false
  }
  const expectedState = createDefaultState(developmentColumn.workspacePath, state.settings.language)
  const expectedTitles = [
    new Set([expectedState.columns[0]?.title, '\u5F00\u53D1\u9891\u9053'].filter(Boolean)),
    new Set([expectedState.columns[1]?.title, '\u8BC4\u5BA1\u9891\u9053'].filter(Boolean)),
  ]
  const matchesDefaultLayout = state.columns.every((column, columnIndex) => {
    const expectedColumn = expectedState.columns[columnIndex]
    if (!expectedColumn) {
      return false
    }
    const cards = getOrderedColumnCards(column)
    const expectedCards = getOrderedColumnCards(expectedColumn)
    if (
      column.provider !== expectedColumn.provider ||
      column.workspacePath !== expectedColumn.workspacePath ||
      column.model !== expectedColumn.model ||
      cards.length !== expectedCards.length ||
      !expectedTitles[columnIndex]?.has(column.title)
    ) {
      return false
    }
    return cards.every((card, cardIndex) => {
      const expectedCard = expectedCards[cardIndex]
      return Boolean(expectedCard) && (
        card.title === expectedCard.title &&
        card.provider === expectedCard.provider &&
        card.model === expectedCard.model &&
        card.reasoningEffort === expectedCard.reasoningEffort &&
        card.size === expectedCard.size
      )
    })
  })
  const allCardsIdle = state.columns.every((column) =>
    getOrderedColumnCards(column).every(
      (card) => card.status === 'idle' && card.messages.length === 0 && !card.draft.trim() && !card.sessionId,
    ),
  )
  return matchesDefaultLayout && allCardsIdle
}

export const createLogMessages = (provider: Provider | 'light', message: string, messageId?: string) => {
  const normalized = message
    .split(/\r?\n/)
    .map((line) => line.trimEnd())
    .join('\n')
    .trim()

  if (!normalized) {
    return []
  }

  const log = createMessage('system', normalized, provider === 'light'
    ? { kind: 'log', driver: 'light' }
    : { kind: 'log', provider })
  if (messageId) log.id = messageId
  return [log]
}

// 症状：把一张正在跑的卡片拖到另一个工作区后，reducer 会 rebind 卡片（清 session、状态置 idle），
// 但后台进程仍在旧工作区里改文件，之后的回复也只会投递给旧列，用户在新位置什么都看不到。
// 根因：onMoveTab 只是一句 applyAction，跨列移动从来没有停止或迁移后台流（closeTab 一直是有停的）。
// 被否决的替代方案：直接禁止拖动 streaming 标签 —— 那会把 pitfall 176 的 draggable 雷区重新引进来，
// 而且跨列移动本来就必须换工作区重开会话，停掉旧进程才是自洽语义。
// 这里必须先复算一遍 reducer 的接受条件：pane id 过期时 moveTab 整体回退（见 state.ts 的双端校验），
// 那种情况下卡片没搬走，绝不能把用户还在跑的 agent 杀掉。
export const willMoveTabAcrossColumns = (
  state: {
    columns: readonly {
      id: string
      layout: LayoutNode
      cards: Record<string, unknown>
    }[]
  },
  move: {
    sourceColumnId: string
    sourcePaneId: string
    tabId: string
    targetColumnId: string
    targetPaneId: string
  },
): boolean => {
  if (move.sourceColumnId === move.targetColumnId) return false

  const sourceColumn = state.columns.find((column) => column.id === move.sourceColumnId)
  const targetColumn = state.columns.find((column) => column.id === move.targetColumnId)
  if (!sourceColumn || !targetColumn) return false
  const movingCard = sourceColumn.cards[move.tabId]
  if (!movingCard) return false
  // 与 state.ts moveTab 同口径：看板卡跨列被 reducer 拒绝（2026-11-20 审查），不能停它的流/清队列。
  if ((movingCard as { model?: unknown }).model === AUTOMATIONBOARD_TOOL_MODEL) return false
  if (!findPaneInLayout(sourceColumn.layout, move.sourcePaneId)) return false
  if (!findPaneInLayout(targetColumn.layout, move.targetPaneId)) return false

  return true
}

export type TabMoveSideEffects = {
  stopBackgroundRun: boolean
  clearQueuedSends: boolean
}

/**
 * 症状：跨工作区拖走一张还排着待发送消息的卡片后，那些消息永远发不出去。
 * 根因：2026-08-02 审计——停流用的 `closeStream` 是个纯"拆流"原语，不碰队列；而
 *   `dispatchNextQueuedSend` 的每个调用点都挂在 SSE 的 onDone/onError 上，本地 close
 *   之后再也不会触发。于是"停掉这张卡的运行"实际上是**两个**必须成对出现的动作，
 *   而 closeTab / removeColumn / moveTab 三处各自手写了这对组合，moveTab 漏了后一半。
 * 为什么把它做成返回值而不是直接在 App.tsx 里写两行：成对约束写成散落的调用顺序时，
 *   没有任何东西能阻止下一处新增的停流点再漏一次；做成一个可导入的决策值之后，
 *   "停流必然同时清队列"这条不变量就有了唯一的落点，并被 tests/app-helpers 钉住。
 */
export const resolveTabMoveSideEffects = (
  state: Parameters<typeof willMoveTabAcrossColumns>[0],
  move: Parameters<typeof willMoveTabAcrossColumns>[1],
): TabMoveSideEffects => {
  // 卡片换了工作区、session 也被 reducer 清掉，把旧工作区语境下写的消息投递给新工作区
  // 是错的，所以是 clear 而不是 dispatch——对齐 closeTab 的既有选择。
  const leavesWorkspace = willMoveTabAcrossColumns(state, move)

  return { stopBackgroundRun: leavesWorkspace, clearQueuedSends: leavesWorkspace }
}

export type WorkspaceCloseEffects<TColumn> = {
  cardIds: readonly string[]
  /** 把该卡片还在渲染缓冲区里的助手文本与活动写回 appState（同步、纯数据、可重入）。 */
  flushCardBuffers: (cardId: string) => void
  /** flush 之后重新读这一列——闭包里那份引用已经是过期数据了。 */
  readColumn: () => TColumn | undefined
  shouldSnapshot: (column: TColumn) => boolean
  saveSnapshot: (column: TColumn) => Promise<void>
  clearQueuedSends: (cardIds: readonly string[]) => void
  closeStream: (cardId: string) => Promise<void>
  removeColumn: () => void
}

/**
 * 关闭工作区的三步编排。**顺序被两条互相拉扯的约束同时夹住，这个函数存在的唯一理由
 * 就是给那个顺序一个能被测试钉住的落点**——它在 2026-08-02 之前的半年里坏过两次，
 * 每次都是因为顺序只以"App.tsx 里几行代码的先后"形式存在，一次无害重排就能悄悄打破。
 *
 * 症状 ①（快照排在最后）：快照保存失败时 Agent 已被杀、待发送队列已被清空并同步落盘，
 *   重试也救不回来。
 * 症状 ②（快照排在 flush 之前）：关闭一个正在流式输出的工作区后重开，助手最后一段回复
 *   凭空缺失——渲染缓冲区里积压最长可达 800ms，而点击关闭确认这个动作本身还会触发
 *   120ms 的交互保护去主动推迟 flush，命中概率很高。
 * 根因：flush（纯数据、可逆）过去和杀进程（不可逆）绑在同一次 closeStream 调用里，
 *   于是"快照要晚于 flush"和"快照要早于不可逆操作"直接互斥，怎么排都会漏一头。
 * 为什么不能只调换两行：把 flush 单独拆出来是让两条约束能同时成立的**前提**；顺序本身
 *   则必须有守卫测试，注释挡不住下一次重排（AGENTS.md：决策注释不能替代守卫测试）。
 */
export const runWorkspaceClose = async <TColumn>(
  effects: WorkspaceCloseEffects<TColumn>,
): Promise<void> => {
  effects.cardIds.forEach((cardId) => effects.flushCardBuffers(cardId))

  const column = effects.readColumn()
  if (column && effects.shouldSnapshot(column)) {
    // 故意不 catch：快照失败必须整个中止，一步破坏性操作都不做，这样重试才有意义。
    await effects.saveSnapshot(column)
  }

  effects.clearQueuedSends(effects.cardIds)
  await Promise.all(effects.cardIds.map((cardId) => effects.closeStream(cardId)))
  effects.removeColumn()
}

export type AbandonedAutoCompactRunEffects<TAction> = {
  /** 这张卡此刻还排着几条消息——取在 dispatchNextQueuedSend 之前，它会把队首取走。 */
  queuedSendCount: number
  /** 收尾要应用的 action（撤销边界、记占用、把卡置回 idle、那行「没压成」的说明）。 */
  actions: readonly TAction[]
  /** 把这张卡从「等它跑完」的人的名单里摘掉。 */
  buildWaiterReleaseActions: () => TAction[]
  /** 应用并落盘。 */
  commitActions: (actions: TAction[]) => void
  /** 把排在后面的用户消息发出去；真实实现里要到下一个微任务才真正开始发。 */
  dispatchNextQueuedSend: () => void
  flushReadyWakeTimers: () => void
}

/**
 * App 自己发起的那次压缩被放弃之后的最后一步：落盘收尾、把排在后面的用户消息发出去、
 * 决定要不要放行「等这张卡跑完」的其他卡。放弃的出口有两个（压缩回合出错 / 流丢了；
 * 压缩请求压根没发出去），都走这里。
 *
 * 症状：卡 A 的自动压缩失败时，挂着「等工作区其他 Agent 完成」的卡 B 当场被唤醒——可 A 排在
 *   压缩后面的那条用户消息下一个微任务就要发出去，A 根本没闲下来。
 * 根因（2026-11-12 独立审查）：收尾把 A 置回 idle 之后紧跟着同步刷了一遍唤醒条件
 *   （flushReadyWakeTimers）。判据只认「此刻在不在跑」（wake-timer.ts 的
 *   pruneIdleWorkspaceWakeTimerTargets），不认「马上要发的排队消息」，而排队的消息要到
 *   下一个微任务才把卡置回 streaming。
 * 所以「放行等待方」和「刷唤醒条件」绑在同一个条件上：后面还排着消息就两样都不做——那条
 *   消息的回合收尾时自然会广播完成；它要是没发成（本地命令、发送失败），卡片状态一变，
 *   App.tsx 里跟着拓扑签名走的那次刷新会接手。
 * 被否决的替代方案：
 * - 让判据把「有排队消息的卡」也算忙：队列可能因为别的原因一直挂着（卡片报错后的「已延后
 *   N 条」），等待方会被一张闲着的卡压到兜底超时。
 * - 只在两处各加一个 if：这个缺陷之所以同时出现在两处，就是因为收尾是各写各的。
 */
export const finishAbandonedAutoCompactRun = <TAction>(
  effects: AbandonedAutoCompactRunEffects<TAction>,
): void => {
  const handsOffToQueuedSend = effects.queuedSendCount > 0

  effects.commitActions(
    handsOffToQueuedSend
      ? [...effects.actions]
      : [...effects.actions, ...effects.buildWaiterReleaseActions()],
  )
  effects.dispatchNextQueuedSend()

  if (!handsOffToQueuedSend) {
    effects.flushReadyWakeTimers()
  }
}

/**
 * 一轮的启动请求失败（POST /api/chat、续传/恢复请求抛错、本地 CLI 不可用）后的收尾。
 *
 * 症状：卡片停在 error，等它的超管白等兜底超时（最长约 1 小时）才醒，排在后面的延后消息一直挂着。
 * 根因（2026-11-20 审查）：attachStream 的 onError 终态分支放行等待者并派发队列，启动失败的
 *   catch 只置 error、排兜底重试——这张卡此后不会再广播完成，等于把下游晾着。
 * 放行与派发的取舍与 finishAbandonedAutoCompactRun 同一条规则（还排着消息就交给那一轮去广播），
 *   所以直接复用，不另写一份。
 */
export const finishFailedTurnStart = <TAction>(
  effects: AbandonedAutoCompactRunEffects<TAction>,
): void => finishAbandonedAutoCompactRun(effects)

export const createStoppedRunMessage = (
  language: AppLanguage,
  reason: StoppedRunReason = 'manual',
): ChatMessage =>
  createMessage(
    'system',
    reason === 'user-interrupt'
      ? getLocaleText(language).userInterrupted
      : reason === 'attack-pattern-detected'
        ? getLocaleText(language).attackPatternStopMessage
        : getLocaleText(language).runStopped,
    {
      kind: 'run-stopped',
      stopReason: reason,
    },
  )

export const createStructuredMessageId = (provider: Provider, streamId: string, itemId: string) =>
  `${provider}:${streamId}:item:${itemId}`

// 2026-12-17：首次接入只剩第 50 字后的「尾巴」，第二次重挂成了「尾巴尾巴」。
// 只在真的缺了一段时记下绝对位置差，不保存额外正文。整条覆盖后基准重新归零。
// 不能按尾部文字去重：完全相同的下一片可能正是用户要看到的第三个「哈」。
export const alignStreamReplay = (
  saved: ChatMessage,
  content: string,
  offset: number,
  leading: number,
): { content: string; repaired?: ChatMessage } => {
  const gap = Number(saved.meta?.streamGap)
  let start = offset
  if (Number.isSafeInteger(gap) && gap > 0) {
    start -= gap
    if (start < 0) {
      content = content.slice(-start)
      start = 0
    }
  } else if (saved.meta?.provider === 'claude' && saved.content && !/^\s/.test(saved.content)) {
    start -= leading
    if (!start) content = content.trimStart()
  }
  if (start > saved.content.length) {
    return {
      content,
      repaired: { ...saved, meta: { ...saved.meta, streamGap: String(offset - saved.content.length) } },
    }
  }
  const overlap = Math.min(content.length, saved.content.length - start)
  return { content: overlap > 0 && saved.content.startsWith(content.slice(0, overlap), start)
    ? content.slice(overlap) : content }
}

export const resolveStreamedAssistantMessageTarget = ({
  messages,
  provider,
  streamId,
  itemId,
  linkedMessageId,
  activeMessageId,
  activeItemId,
  model,
}: {
  messages: ChatMessage[]
  provider: Provider
  streamId: string
  itemId?: string
  linkedMessageId?: string
  activeMessageId?: string
  activeItemId?: string
  model?: string
}): {
  messageId: string
  assistantItemId?: string
  messageToAppend?: ChatMessage
} => {
  const normalizedItemId = itemId?.trim()
  if (normalizedItemId) {
    const messageId = linkedMessageId ?? createStructuredMessageId(provider, streamId, normalizedItemId)
    if (hasChatMessageId(messages, messageId)) {
      return { messageId, assistantItemId: normalizedItemId }
    }

    const message = createMessage('assistant', '', { provider })
    return {
      messageId,
      assistantItemId: normalizedItemId,
      messageToAppend: {
        ...message,
        id: messageId,
        meta: {
          ...(message.meta ?? {}),
          provider,
          itemId: normalizedItemId,
          ...(model?.trim() ? { model: model.trim() } : {}),
        },
      },
    }
  }

  const anonymousId = linkedMessageId ?? (!activeItemId ? activeMessageId : undefined)
  if (anonymousId && hasChatMessageId(messages, anonymousId)) {
    return { messageId: anonymousId }
  }

  const message = createMessage('assistant', '', { provider })
  if (linkedMessageId) message.id = linkedMessageId
  return {
    messageId: message.id,
    messageToAppend: {
      ...message,
      meta: {
        ...(message.meta ?? {}),
        ...(model?.trim() ? { model: model.trim() } : {}),
      },
    },
  }
}

const getStructuredMessageKey = (payload: StreamActivity | StreamAssistantMessage) => {
  if ('content' in payload) {
    return payload.itemId
  }

  if (payload.kind === 'todo') {
    return 'todo:list'
  }

  if (payload.kind !== 'ask-user') {
    return payload.itemId
  }

  return payload.planFile ? 'ask-user:plan-approval' : 'ask-user:question'
}

export const createStructuredAssistantMessage = (
  provider: Provider,
  streamId: string,
  payload: StreamAssistantMessage,
  model?: string,
): ChatMessage => ({
  id: payload.segmentId ?? createStructuredMessageId(provider, streamId, getStructuredMessageKey(payload)),
  role: 'assistant',
  content: payload.content,
  createdAt: new Date().toISOString(),
  meta: {
    provider,
    itemId: payload.itemId,
    ...(model?.trim() ? { model: model.trim() } : {}),
  },
})

export const finalizeStreamedAssistantMessage = (
  messages: ChatMessage[],
  streamingMessageId: string | undefined,
  provider: Provider,
  streamId: string,
  payload: StreamAssistantMessage,
  model?: string,
): ChatMessage[] => {
  const normalizedModel = model?.trim()
  // 空正文 = 服务端撤回信号（2026-09-16「完成。末」案：上游断流后 CLI 进程内重试，被弃的
  // 半截块没有任何落盘事件，服务端在下一个 message_start 时发空 assistant_message 收回它）。
  // 整条移除而不是留空壳；找不到对应气泡就什么都不做，绝不凭空造一条空消息。
  if (payload.content === '') {
    const retractIds = new Set<string>([
      createStructuredMessageId(provider, streamId, getStructuredMessageKey(payload)),
      ...(streamingMessageId ? [streamingMessageId] : []),
    ])
    const next = messages.filter(
      (message) =>
        !(retractIds.has(message.id) && message.role === 'assistant' && !message.meta?.structuredData),
    )
    return next.length === messages.length ? messages : next
  }
  if (streamingMessageId) {
    const existingIndex = messages.findIndex((message) => message.id === streamingMessageId)

    if (existingIndex >= 0) {
      const existing = messages[existingIndex]!
      const nextMeta: NonNullable<ChatMessage['meta']> = {
        ...(existing.meta ?? {}),
        provider,
        itemId: payload.itemId,
        ...(normalizedModel ? { model: normalizedModel } : {}),
      }
      delete nextMeta.streamGap

      if (
        existing.content === payload.content &&
        !existing.meta?.streamGap &&
        existing.meta?.provider === provider &&
        existing.meta?.itemId === payload.itemId &&
        (!normalizedModel || existing.meta?.model === normalizedModel)
      ) {
        return messages
      }

      return [
        ...messages.slice(0, existingIndex),
        {
          ...existing,
          role: 'assistant',
          content: payload.content,
          meta: nextMeta,
        },
        ...messages.slice(existingIndex + 1),
      ]
    }
  }

  const nextMessage = createStructuredAssistantMessage(provider, streamId, payload, normalizedModel)
  const existingIndex = messages.findIndex((message) => message.id === nextMessage.id)

  if (existingIndex < 0) {
    return [...messages, nextMessage]
  }

  if (
    messages[existingIndex]?.content === nextMessage.content &&
    !messages[existingIndex]?.meta?.streamGap &&
    messages[existingIndex]?.meta?.provider === nextMessage.meta?.provider &&
    messages[existingIndex]?.meta?.itemId === nextMessage.meta?.itemId &&
    (!normalizedModel || messages[existingIndex]?.meta?.model === normalizedModel)
  ) {
    return messages
  }

  return [
    ...messages.slice(0, existingIndex),
    {
      ...nextMessage,
      createdAt: messages[existingIndex]?.createdAt ?? nextMessage.createdAt,
    },
    ...messages.slice(existingIndex + 1),
  ]
}

export const createStructuredActivityMessage = (
  provider: Provider,
  streamId: string,
  payload: StreamActivity,
): ChatMessage => ({
  id: createStructuredMessageId(provider, streamId, getStructuredMessageKey(payload)),
  role: 'assistant',
  content: '',
  createdAt: new Date().toISOString(),
  meta: {
    provider,
    kind: payload.kind,
    itemId: payload.itemId,
    structuredData: JSON.stringify(payload),
  },
})

const emptyMarkdownFencePattern = /```[a-zA-Z0-9]*\s*```/g

const stripAskUserXmlBlocksFromAssistantText = (content: string) => {
  let cursor = 0
  let result = ''
  for (const { from, to } of claudeQuestionBlocks(content)) {
    result += content.slice(cursor, from)
    cursor = to
  }
  if (!cursor) return content
  return (result + content.slice(cursor))
    .replace(emptyMarkdownFencePattern, '')
    .replace(/(?<![ \t])[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

export const finalizeStructuredActivityMessage = (
  messages: ChatMessage[],
  streamingMessageId: string | undefined,
  provider: Provider,
  streamId: string,
  payload: StreamActivity,
): ChatMessage[] => {
  const nextMessage = createStructuredActivityMessage(provider, streamId, payload)
  const streamingIndex =
    streamingMessageId
      ? messages.findIndex((message) => message.id === streamingMessageId)
      : -1
  const existingStructuredIndex = messages.findIndex((message) => message.id === nextMessage.id)
  const streamingContent =
    streamingIndex >= 0 ? messages[streamingIndex]?.content ?? '' : ''
  const strippedStreamingContent =
    payload.kind === 'ask-user'
      ? stripAskUserXmlBlocksFromAssistantText(streamingContent)
      : streamingContent
  const streamingHasAskUserXmlBlock = strippedStreamingContent !== streamingContent
  // Only drop the live streaming bubble when it is purely a synthetic
  // <ask-user-question> XML blob that the structured card is replacing. If Claude
  // produced real prose before that XML, keep the prose and strip only the XML so
  // the user does not lose the context that led to the choice.
  const streamingIsAskUserXmlBlob =
    streamingHasAskUserXmlBlock && strippedStreamingContent.length === 0
  const shouldReplaceStreaming =
    streamingIndex >= 0 &&
    messages[streamingIndex]?.id !== nextMessage.id &&
    (payload.kind !== 'ask-user' || streamingIsAskUserXmlBlob)
  const createdAt =
    messages[existingStructuredIndex]?.createdAt ??
    (shouldReplaceStreaming ? messages[streamingIndex]?.createdAt : undefined) ??
    nextMessage.createdAt

  const nextMessages = shouldReplaceStreaming
    ? messages.filter((message) => message.id !== streamingMessageId)
    : [...messages]

  if (!shouldReplaceStreaming && streamingHasAskUserXmlBlock && streamingMessageId) {
    const nextStreamingIndex = nextMessages.findIndex((message) => message.id === streamingMessageId)
    const streamingMessage = nextMessages[nextStreamingIndex]

    if (streamingMessage && streamingMessage.content !== strippedStreamingContent) {
      nextMessages[nextStreamingIndex] = {
        ...streamingMessage,
        content: strippedStreamingContent,
      }
    }
  }

  const nextIndex = nextMessages.findIndex((message) => message.id === nextMessage.id)

  if (nextIndex < 0) {
    return [
      ...nextMessages,
      {
        ...nextMessage,
        createdAt,
      },
    ]
  }

  const existing = nextMessages[nextIndex]!

  if (
    existing.content === nextMessage.content &&
    existing.meta?.provider === nextMessage.meta?.provider &&
    existing.meta?.itemId === nextMessage.meta?.itemId &&
    existing.meta?.kind === nextMessage.meta?.kind &&
    existing.meta?.structuredData === nextMessage.meta?.structuredData
  ) {
    return nextMessages
  }

  return [
    ...nextMessages.slice(0, nextIndex),
    {
      ...nextMessage,
      createdAt,
    },
    ...nextMessages.slice(nextIndex + 1),
  ]
}

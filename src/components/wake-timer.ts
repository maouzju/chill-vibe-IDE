import {
  maxWakeTimerDurationMinutes,
  minWakeTimerDurationMinutes,
  wakeTimerModes,
  type CardStatus,
  type ChatCard,
  type ImageAttachment,
  type QueuedSendRequest,
  type WakeTimerMode,
} from '../../shared/schema'
import { isAgentDeclaredPending } from '../../shared/agent-pending-marker'
import { getQueuedSendPreview } from './deferred-send-queue'
import { hasRunningSubagentsCached } from './layout-memoization'
import type { SendMessageMode, SendMessageOrigin } from './deferred-send-queue'

export const wakeTimerCompletionStabilityMs = 1200

/**
 * App 级唤醒重扫所依赖的最小状态快照。
 *
 * 症状：2026-08-23 复现倒计时归零后仍显示「待唤醒」，Claude 后台任务随后已结束但消息不发车。
 * 根因：`wakeAt` 到点时只重扫排队卡的队列/模式，`backgroundWorkPending` 的变化没有让 effect 重新执行。
 * 被否决：给每个过期批次另挂一个常驻轮询；把所有卡的运行态纳入签名即可在真实完成边界精准重扫。
 */
export type WakeTimerTopologyCardSnapshot = {
  id: string
  status: CardStatus
  backgroundWorkPending?: boolean
  /** 见 isWakeTimerPeerBackgroundBusy：子 agent 跑完不改 status/backgroundWorkPending，也要触发重扫。 */
  subagentsRunning?: boolean
  wakeTimerMode?: WakeTimerMode
  wakeTimerQueuedSendCount?: number
  wakeTimerPendingTargetIds?: readonly string[]
  wakeTimerWakeAt?: string
  wakeTimerExplicitTargets?: boolean
}

export type WakeTimerTopologyColumnSnapshot = {
  id: string
  cards: readonly WakeTimerTopologyCardSnapshot[]
}

export const buildWakeTimerTopologySignature = (
  columns: readonly WakeTimerTopologyColumnSnapshot[],
) => columns.map((column) => {
  const cardIds = column.cards.map((card) => card.id).sort().join(',')
  const runtime = column.cards
    .map((card) => [
      card.id,
      card.status,
      card.backgroundWorkPending === true ? '1' : '0',
      card.subagentsRunning === true ? '1' : '0',
    ].join(':'))
    .sort()
    .join(',')
  const queued = column.cards
    .filter((card) => (card.wakeTimerQueuedSendCount ?? 0) > 0)
    .map((card) => [
      card.id,
      card.wakeTimerMode ?? 'workspace-agents',
      card.wakeTimerQueuedSendCount ?? 0,
      (card.wakeTimerPendingTargetIds ?? []).join(','),
      card.wakeTimerWakeAt ?? '',
      card.wakeTimerExplicitTargets === true ? '1' : '0',
    ].join(':'))
    .sort()
    .join('|')

  return [column.id, cardIds, runtime, queued].join('|')
}).join('||')

/**
 * 空闲卡上的右键发送 = 计划唤醒。
 *
 * 症状：新会话写好第一条指令后右键发送，消息立刻发了出去 —— 用户表达的"先别发"
 *   被丢掉，因为 `mode: 'defer'` 只有 `status === 'streaming'` 那一条分支读它。
 * 根因：延后发送队列是为"打断正在跑的回合"设计的，空闲卡上右键与左键完全等价。
 * 被否决：把空闲态右键也塞进 FIFO `queuedSends` —— 那个队列的释放条件是"当前回合
 *   结束"，空闲卡没有回合可等，消息会永远躺在队列里。等待条件必须是计划唤醒的
 *   三选一；见 wake-timer SPEC「右键发送 → 计划唤醒」。
 */
export const shouldArmWakeTimerForDeferSend = ({
  featureEnabled,
  mode,
  origin,
  cardStatus,
  isToolCard = false,
}: {
  featureEnabled: boolean
  mode: SendMessageMode | undefined
  origin: SendMessageOrigin
  cardStatus: CardStatus
  isToolCard?: boolean
}) =>
  featureEnabled &&
  mode === 'defer' &&
  origin === 'user' &&
  cardStatus !== 'streaming' &&
  !isToolCard

/**
 * 从一次卡片 patch 里取出"用户刚选的唤醒方式"，用来更新新会话的默认值。
 *
 * 只认用户交互入口传下来的 patch。看板超管 MCP 的 `admin-set-session-wake-timer`
 * 走的是另一条 `patchItemCard` 路径，不能让 Agent 自己设的模式变成用户偏好。
 */
export const collectWakeTimerDefaultPreference = (
  patch: Partial<ChatCard>,
): { wakeTimerDefaultMode?: WakeTimerMode; wakeTimerDefaultDurationMinutes?: number } | null => {
  const preference: {
    wakeTimerDefaultMode?: WakeTimerMode
    wakeTimerDefaultDurationMinutes?: number
  } = {}

  if (patch.wakeTimerMode && (wakeTimerModes as readonly string[]).includes(patch.wakeTimerMode)) {
    preference.wakeTimerDefaultMode = patch.wakeTimerMode
  }

  const duration = patch.wakeTimerDurationMinutes
  if (
    typeof duration === 'number' &&
    Number.isFinite(duration) &&
    duration >= minWakeTimerDurationMinutes &&
    duration <= maxWakeTimerDurationMinutes
  ) {
    preference.wakeTimerDefaultDurationMinutes = duration
  }

  return Object.keys(preference).length > 0 ? preference : null
}

/**
 * 批次结束后要不要把逐卡开关关回去。
 *
 * 症状：2026-08-16 用户报"会话 streaming 久了之后再输入消息，居然自动变成延后消息"。
 * 根因：右键发送会替用户打开 `wakeTimerActive`，但释放/取消/清空批次的三条路径
 *   都只清队列不碰开关，于是这张卡从此每一次普通回车都被 `shouldQueueWakeTimerSend`
 *   静默吞进待唤醒批次（它只看 cardActive，不看 mode）；卡自己在 streaming 时
 *   释放条件又要求 ownerStatus === 'idle'，消息就一直挂着。
 * 被否决：批次结束一律关开关 —— 用户自己在设置里开的逐卡计时器就该持续攒消息
 *   （wake-timer SPEC 需求 5/9），所以必须靠 `wakeTimerAutoActivated` 区分来源。
 */
export const buildWakeTimerBatchEndPatch = ({
  autoActivated,
}: {
  autoActivated: boolean
}): Pick<ChatCard, 'wakeTimerActive' | 'wakeTimerAutoActivated'> | null =>
  autoActivated ? { wakeTimerActive: false, wakeTimerAutoActivated: false } : null

export const shouldQueueWakeTimerSend = ({
  featureEnabled,
  cardActive,
  origin,
  answersPendingAskUser = false,
  hasContent = true,
  isContinuation = false,
}: {
  featureEnabled: boolean
  cardActive: boolean
  origin: SendMessageOrigin
  answersPendingAskUser?: boolean
  // Plain empty queue entries remain invalid after the 2026-07-26 persistence
  // crash. A user-triggered empty continuation is real work, but it must carry
  // the explicit schema marker before entering the queue.
  hasContent?: boolean
  isContinuation?: boolean
}) =>
  featureEnabled &&
  cardActive &&
  origin === 'user' &&
  !answersPendingAskUser &&
  (hasContent || isContinuation)

export const shouldConfirmWakeTimerCompletion = ({
  normalCompletion,
  statusAfterStability,
  backgroundWorkPending = false,
}: {
  normalCompletion: boolean
  statusAfterStability: CardStatus
  backgroundWorkPending?: boolean
}) => normalCompletion && statusAfterStability === 'idle' && !backgroundWorkPending

/**
 * 邻卡的「后台等待」在唤醒判据里算不算忙。
 *
 * 症状：2026-11-07 待唤醒卡挂在「等待 1 个其他 Agent 完成」，用户看遍 tab 没有一张在跑，只能手点立即唤醒。
 * 根因：邻卡本轮结束时留着后台 Bash（npm run play）和 Monitor，Stop 钩子判 background-pending
 *   （后台 shell / Monitor / 自查闹钟都算），卡变成 idle + backgroundWorkPending，tab 不亮，判据却算它忙，最长压 4 小时。
 * 被否决：所有后台等待一律不算忙 —— 子 agent 还在跑时用户看得见（tab 呼吸），那是真在干活；
 *   判据与 tab 的 is-streaming 同口径（hasRunningSubagentsCached），用户看不见的就不挡。
 *   owner 自己的 backgroundWorkPending 不走这里，仍按原样挡自己。
 */
export const isWakeTimerPeerBackgroundBusy = (
  card: Pick<ChatCard, 'messages'> & { backgroundWorkPending?: boolean; agentPendingUntil?: string },
) =>
  card.backgroundWorkPending === true &&
  // agent 用 <chill-vibe-pending> 显式说了「还没做完」：有上界（到点自查），tab 也在呼吸，算忙。
  (hasRunningSubagentsCached(card.messages) || isAgentDeclaredPending(card))

export type WakeTimerCardSnapshot = {
  id: string
  status: CardStatus
  isAgent: boolean
  // CardStatus has no "待唤醒" member, so a card holding an unreleased batch is
  // indistinguishable from a finished one by status alone. left-tab chaining
  // needs that distinction; see isWakeTimerTargetBusy.
  hasPendingWakeBatch?: boolean
  backgroundWorkPending?: boolean
  /** 这张卡自己在等谁。只有一处用它：显式名单的一层环检测，见 resolveSupervisorWakeTargets。 */
  pendingWakeTargetIds?: readonly string[]
  stableCompletion?: boolean
}

// 症状：2026-07-28 左邻自己也在待唤醒时，右侧卡把它当成"已完成"立刻发车，链式接力断掉。
// 根因：CardStatus 只有 idle|streaming|error，待唤醒卡就是 idle，条件判定从不查目标的 wakeTimerQueuedSends。
// 被否决：给 CardStatus 加 'pending-wake' 会污染所有 status 分支（发送门控、音效、恢复），
//         而这里只需要"忙不忙"这一个布尔；见 wake-timer SPEC「链式待唤醒」。
const isWakeTimerTargetBusy = (card: WakeTimerCardSnapshot) =>
  card.status === 'streaming' ||
  card.backgroundWorkPending === true ||
  card.hasPendingWakeBatch === true

export type WakeTimerArmResult =
  | {
      ok: true
      armedAt: string
      wakeAt: string | undefined
      pendingTargetIds: string[]
      /** 名单 arm 出来的批次；调用方要把它写成 `wakeTimerExplicitTargets: true`。 */
      explicitTargets?: true
    }
  | { ok: false; reason: 'left-target-unavailable' }

/**
 * 「指定会话」：名单非空时它压过 mode。
 *
 * 症状：2026-09-20 用户反馈"待唤醒只能等其他 Agent 完成，用户自己正在聊的窗口
 *   也算 Agent，超管/普通卡被无关会话无限压住"。
 * 根因：三种条件里唯一等别人的 `workspace-agents` 是全对全，名单不可定制；
 *   只有超管 MCP 的 `wake_me_when_sessions_finish` 能点名，且只能点给自己。
 * 被否决：加第四种 `wakeTimerMode` —— 它会顺着 `wakeTimerDefaultMode` 和看板模板
 *   泄漏成普通卡永远算不出名单的默认值（见 schema 上 wakeTimerExplicitTargets 的注释）。
 *   名单作为独立字段附加，UI 下拉里的「指定会话」只是它的投影。
 */
export const hasWakeTimerTargetList = (targetCardIds: readonly string[] | undefined): targetCardIds is readonly string[] =>
  Array.isArray(targetCardIds) && targetCardIds.length > 0

/**
 * 显式名单（`wakeTimerTargetCardIds`）可以跨工作区点名：候选卡快照必须来自全部
 * 工作区列，否则另一列的 cardId 解析不到，pending 变成空名单 → 卡一空闲就提前唤醒。
 * 其它条件（workspace-agents / left-tab）仍只看调用者自己那一列。
 */
export const selectWakeTimerCandidateCards = <T>({
  columns,
  columnId,
  targetCardIds,
}: {
  columns: readonly { id: string; cards: Record<string, T> }[]
  columnId: string
  targetCardIds?: readonly string[]
}): T[] => {
  if (hasWakeTimerTargetList(targetCardIds)) {
    return columns.flatMap((column) => Object.values(column.cards))
  }
  const column = columns.find((entry) => entry.id === columnId)
  return column ? Object.values(column.cards) : []
}

export const armWakeTimerBatch = ({
  mode,
  ownerCardId,
  durationMinutes,
  nowMs,
  cards,
  paneTabIds,
  targetCardIds,
}: {
  mode: WakeTimerMode
  ownerCardId: string
  durationMinutes: number
  nowMs: number
  cards: readonly WakeTimerCardSnapshot[]
  paneTabIds: readonly string[]
  /** 「指定会话」名单；非空时忽略 mode，按 resolveSupervisorWakeTargets 的口径等这几张。 */
  targetCardIds?: readonly string[]
}): WakeTimerArmResult => {
  const armedAt = new Date(nowMs).toISOString()

  if (hasWakeTimerTargetList(targetCardIds)) {
    const resolved = resolveSupervisorWakeTargets({
      ownerCardId,
      requestedTargetIds: targetCardIds,
      cards,
    })
    return {
      ok: true,
      armedAt,
      // 名单里的卡可能被打断/报错/从没开跑，永远不广播完成（pitfall 327）：
      // durationMinutes 在这里是兜底上限，不是等待时长。
      wakeAt: new Date(nowMs + durationMinutes * 60_000).toISOString(),
      // 名单全部失效（卡都关了）→ 空名单 + 上限：本轮一结束就发车，比永久挂起好。
      pendingTargetIds: resolved.ok ? resolved.targetIds : [],
      explicitTargets: true,
    }
  }

  if (mode === 'duration') {
    return {
      ok: true,
      armedAt,
      wakeAt: new Date(nowMs + durationMinutes * 60_000).toISOString(),
      pendingTargetIds: [],
    }
  }

  if (mode === 'left-tab') {
    const ownerIndex = paneTabIds.indexOf(ownerCardId)
    const leftId = ownerIndex > 0 ? paneTabIds[ownerIndex - 1] : undefined
    const leftCard = leftId ? cards.find((card) => card.id === leftId) : undefined
    if (!leftCard?.isAgent) {
      return { ok: false, reason: 'left-target-unavailable' }
    }

    return {
      ok: true,
      armedAt,
      wakeAt: undefined,
      pendingTargetIds: isWakeTimerTargetBusy(leftCard) ? [leftCard.id] : [],
    }
  }

  // workspace-agents 看真实执行中（streaming 或原生后台等待），但仍不把 hasPendingWakeBatch 算忙：
  // 后者是全对全的“等待发车”，两张卡同时排队会互相等待、永久死锁。
  // left-tab 只指向更小的 Tab 索引，天然无环；见 wake-timer 与 native completion SPEC。
  return {
    ok: true,
    armedAt,
    wakeAt: undefined,
    pendingTargetIds: cards
      .filter((card) => card.id !== ownerCardId && card.isAgent && (
        card.status === 'streaming' || card.backgroundWorkPending === true
      ))
      .map((card) => card.id),
  }
}

export type SupervisorWakeTargetResult =
  | { ok: true; targetIds: string[] }
  | { ok: false; reason: 'no-live-target' }

/**
 * 超管点名的等待名单 → 真正能等的那几张卡。
 *
 * 与另外三种条件的根本差别：名单是命令给的，不是从拓扑推出来的，所以这里
 * **刻意不按忙闲过滤** —— 刚被 `create_session` 建出来的卡还没进 streaming，
 * 按忙闲筛会让名单当场为空，本轮一结束就自唤醒，这个工具就废了。
 *
 * 只剔三类：自己（等自己结束就是等一个永远不会到达的事件，这条批次恰恰要在
 * 自己空闲之后才发车）、工具卡（看板 / 统计 / 便签不是会话）、以及已经不存在
 * 的 id（卡被关掉了）。
 *
 * 第四类是环：`workspace-agents` 靠"不把待唤醒算作忙"规避成环，`left-tab` 靠
 * 严格更小的 Tab 索引天然无环，而显式名单是任意集合，两条护栏都没有。A 等 B、
 * B 等 A 时两边都不再产生回合、也就都不会广播完成，只有兜底超时能拆开 —— 与其
 * 让两个超管互相钉住一小时，不如在这里把对方摘掉。
 */
export const resolveSupervisorWakeTargets = ({
  ownerCardId,
  requestedTargetIds,
  cards,
}: {
  ownerCardId: string
  requestedTargetIds: readonly string[]
  cards: readonly WakeTimerCardSnapshot[]
}): SupervisorWakeTargetResult => {
  const requested = new Set(requestedTargetIds)
  const waitsOnOwner = (card: WakeTimerCardSnapshot) =>
    (card.pendingWakeTargetIds ?? []).includes(ownerCardId)

  const targetIds = cards
    .filter((card) =>
      card.id !== ownerCardId &&
      card.isAgent &&
      (requested.size === 0 || requested.has(card.id)) &&
      !waitsOnOwner(card),
    )
    .map((card) => card.id)

  // 空名单 = 本轮一结束立刻自唤醒。宁可注册失败，也不要一个 0 秒的等待。
  return targetIds.length > 0 ? { ok: true, targetIds } : { ok: false, reason: 'no-live-target' }
}

/**
 * 挂起中的批次改唤醒方式 = 按新条件重新 arm，而不是"下一批才生效"。
 *
 * 症状：2026-08-15 用户在待唤醒卡上改条件，UI 上模式变了，实际仍按老条件等待。
 * 根因：arm 数据（等待目标 / 到点时间）只在首条消息入队时算一次，之后任何
 *   `wakeTimerMode` / `wakeTimerDurationMinutes` 改动都不回流到 arm 数据。
 * 被否决：继续沿用"配置冻结"（改动只影响下一批）—— 用户改条件的唯一动机就是
 *   给手上这批改期，冻结等于这个交互永远不生效；见 wake-timer SPEC「随时改条件」。
 *   duration 也刻意从"改的这一刻"重新计时，沿用旧 armedAt 会让改期后立刻到点。
 */
export const rearmWakeTimerBatchForPatch = ({
  patch,
  card,
  cards,
  paneTabIds,
  nowMs,
}: {
  patch: Partial<ChatCard>
  card: Pick<
    ChatCard,
    | 'id'
    | 'wakeTimerMode'
    | 'wakeTimerDurationMinutes'
    | 'wakeTimerQueuedSends'
    | 'wakeTimerExplicitTargets'
  > & Partial<Pick<ChatCard, 'wakeTimerTargetCardIds' | 'wakeTimerPendingTargetIds'>>
  cards: readonly WakeTimerCardSnapshot[]
  paneTabIds: readonly string[]
  nowMs: number
}):
  | {
      ok: true
      patch: Pick<
        ChatCard,
        | 'wakeTimerArmedAt'
        | 'wakeTimerWakeAt'
        | 'wakeTimerPendingTargetIds'
        | 'wakeTimerExplicitTargets'
      >
    }
  | { ok: false; reason: 'left-target-unavailable' }
  | null => {
  const changesCondition =
    patch.wakeTimerMode !== undefined ||
    patch.wakeTimerDurationMinutes !== undefined ||
    patch.wakeTimerTargetCardIds !== undefined
  if (!changesCondition || (card.wakeTimerQueuedSends?.length ?? 0) === 0) {
    return null
  }

  const targetCardIds = patch.wakeTimerTargetCardIds ?? card.wakeTimerTargetCardIds
  const durationMinutes = patch.wakeTimerDurationMinutes ?? card.wakeTimerDurationMinutes ?? 30

  if (card.wakeTimerExplicitTargets === true && !hasWakeTimerTargetList(targetCardIds)) {
    // 超管用 wake_me_when_sessions_finish 点的名**没有**持久化名单：它算不出来
    // （armWakeTimerBatch 只认 streaming 快照和左邻拓扑），重算会把点名的那几张
    // 换成"此刻在跑的所有 agent"、并把兜底超时一起置空。用户碰一下时长框就会走到
    // 这里，所以必须在重算之前退出；只有用户明确换了条件（patch 带 mode 或名单）
    // 才往下走 —— 那是有意放弃点名，UI 上「指定会话」一项已经把这一点摆明了。
    if (patch.wakeTimerMode === undefined && patch.wakeTimerTargetCardIds === undefined) {
      return null
    }
  }

  const arm = armWakeTimerBatch({
    mode: patch.wakeTimerMode ?? card.wakeTimerMode ?? 'workspace-agents',
    ownerCardId: card.id,
    durationMinutes,
    nowMs,
    cards,
    paneTabIds,
    targetCardIds,
  })

  if (!arm.ok) {
    return arm
  }

  // 症状：「指定会话」批次里 A 已跑完被摘掉，改超时 / 加勾 C 后 A 又回到名单，批次只能干等兜底超时。
  // 根因（2026-11-20 审查）：名单按完整 wakeTimerTargetCardIds 重新 resolve，而 resolve 刻意不看忙闲（见上），
  //   已空闲的 A 不会再广播完成。决策：已是名单批次时只保留「上次 pending 还剩的」+「这次新勾的」；
  //   不能改成按忙闲过滤——刚建的卡还没进 streaming，会被当场剔掉。
  const previousTargetIds = card.wakeTimerTargetCardIds
  const previousPendingIds = card.wakeTimerPendingTargetIds
  const pendingTargetIds =
    arm.explicitTargets === true &&
    card.wakeTimerExplicitTargets === true &&
    hasWakeTimerTargetList(previousTargetIds) &&
    Array.isArray(previousPendingIds)
      ? arm.pendingTargetIds.filter((id) => previousPendingIds.includes(id) || !previousTargetIds.includes(id))
      : arm.pendingTargetIds

  return {
    ok: true,
    patch: {
      wakeTimerArmedAt: arm.armedAt,
      wakeTimerWakeAt: arm.wakeAt,
      wakeTimerPendingTargetIds: pendingTargetIds,
      wakeTimerExplicitTargets: arm.explicitTargets === true ? true : undefined,
    },
  }
}

export const isWakeTimerConditionReady = ({
  mode,
  ownerStatus,
  ownerBackgroundWorkPending = false,
  pendingTargetIds,
  activePeerIds = [],
  explicitTargets = false,
  wakeAt,
  nowMs,
}: {
  mode: WakeTimerMode
  ownerStatus: CardStatus
  ownerBackgroundWorkPending?: boolean
  pendingTargetIds: readonly string[]
  activePeerIds?: readonly string[]
  /** 等待名单是超管点名的显式集合（见 resolveSupervisorWakeTargets）。 */
  explicitTargets?: boolean
  wakeAt: string | undefined
  nowMs: number
}) => {
  if (ownerBackgroundWorkPending || ownerStatus === 'streaming') {
    return false
  }

  // 显式名单的 owner 允许停在 error：那一轮在 provider 侧失败（中转空 200、重试
  // 耗尽）不调完成广播、也不进拓扑签名，一刀切要求 idle 会让这张卡连兜底超时都
  // 等不到，等于永久挂起。用户自己挂的三种条件行为一个字不改。
  if (!explicitTargets && ownerStatus !== 'idle') {
    return false
  }

  // wakeAt 是**所有**模式的硬上界，不再是 duration 独占：被打断 / 报错 / 从没
  // 开跑的目标永远不会广播完成，没有上界就是一次永久挂起。另外三种条件的
  // wakeAt 恒为 undefined，所以这一步对它们是空操作。
  const wakeTimestamp = wakeAt ? Date.parse(wakeAt) : Number.NaN
  if (Number.isFinite(wakeTimestamp) && nowMs >= wakeTimestamp) {
    return true
  }

  // 症状：UI 上给一张「指定时长 30 分钟」的卡改选「指定会话完成」并勾了 peer，
  //   peer 早就跑完，这张卡仍干等满 30 分钟。
  // 根因：名单只写 wakeTimerTargetCardIds，wakeTimerMode 原样保留，而这里的
  //   duration 短路完全忽略 pendingTargetIds / explicitTargets。MCP 那条路径是
  //   靠把 mode 归一到 workspace-agents 绕开的（App.tsx admin-set-session-wake-timer），
  //   UI 没有同样的归一。
  // 被否决：在每个写名单的 UI 回调里补一次 mode 归一 —— 写入口不止一个（状态行、
  //   设置面板、将来的入口），判据这一层认名单才是一次性覆盖所有路径。
  if (mode === 'duration' && !explicitTargets) {
    return false
  }

  // 全对全的"等这一列没人在跑"只对用户自己挂的条件成立。超管点了名，就不该被
  // 一个无关的长跑 tab 永久压住 —— 那等于把它点的名当没看见。
  if (mode === 'workspace-agents' && !explicitTargets && activePeerIds.length > 0) {
    return false
  }

  return pendingTargetIds.length === 0
}

/**
 * 症状：2026-10-30 待唤醒条卡在「等待 1 个其他 Agent 完成」，该项目早已没有在跑的 agent，消息不发车。
 * 根因：pendingTargetIds 只靠完成广播摘除；目标被打断 / 报错 / 流丢失时不广播，id 永远留着，
 *   而 flush 只剔「卡已不存在」的 id。
 * 被否决：给每种终止路径各补一次广播 —— 终止路径太多；判据直接认目标当前是否还在跑。
 *   只有普通 workspace-agents 可以按忙闲剪枝。点名等待必须有本轮稳定完成的凭据。
 * settlingTargetIds：done 刚到、完成稳定窗口还没走完的目标照旧保留 —— 否则 idle 一闪就被剔，
 *   绕过「真正完成」判据提前发车（2026-11-01 chat-interrupt「stays normally completed」e2e 红）。
 */
export const pruneIdleWorkspaceWakeTimerTargets = ({
  mode,
  explicitTargets,
  targetIds,
  cards,
  settlingTargetIds,
}: {
  mode: WakeTimerMode
  explicitTargets: boolean
  targetIds: readonly string[]
  cards: readonly WakeTimerCardSnapshot[]
  settlingTargetIds?: ReadonlySet<string>
}) => {
  // 2026-12-28：10 张卡里 7 张在登记前已经广播完毕。补认已确认的完成，
  // 不能把所有 idle 都摘掉：刚创建、尚未开跑的卡也是 idle。
  if (explicitTargets) {
    const completed = new Set(cards
      .filter(card => card.stableCompletion && card.status === 'idle' && !isWakeTimerTargetBusy(card))
      .map(card => card.id))
    return targetIds.filter(id => !completed.has(id) || settlingTargetIds?.has(id) === true)
  }
  if (mode !== 'workspace-agents') {
    return [...targetIds]
  }
  const busy = new Set(
    cards
      .filter((card) => card.status === 'streaming' || card.backgroundWorkPending === true)
      .map((card) => card.id),
  )
  return targetIds.filter((targetId) => busy.has(targetId) || settlingTargetIds?.has(targetId) === true)
}

export const removeCompletedWakeTimerTarget = (
  targetIds: readonly string[],
  completedCardId: string,
) => [...new Set(targetIds.filter((targetId) => targetId !== completedCardId))]

export const shouldReleaseCompletedWakeTimerTarget = ({
  waitingMode,
  completedTargetHasPendingWakeBatch,
  forceRelease = false,
  explicitTargets = false,
}: {
  waitingMode: WakeTimerMode
  completedTargetHasPendingWakeBatch: boolean
  forceRelease?: boolean
  /** 等待方挂的是显式名单（见 isWakeTimerConditionReady 的同名参数）。 */
  explicitTargets?: boolean
}) =>
  forceRelease ||
  // 名单是点名等这几张卡，与左邻拓扑无关：卡上残留的 left-tab 不该让点到的
  // 目标永远出不了 pendingTargetIds，那样只剩兜底超时能拆开。
  explicitTargets ||
  waitingMode !== 'left-tab' ||
  !completedTargetHasPendingWakeBatch

export const mergeWakeTimerRequests = (
  requests: readonly QueuedSendRequest[],
): { prompt: string; attachments: ImageAttachment[] } => ({
  prompt: requests
    .map((request) => request.prompt.trim())
    .filter(Boolean)
    .join('\n\n'),
  attachments: requests.flatMap((request) => request.attachments.map((attachment) => ({ ...attachment }))),
})

/**
 * 待唤醒卡只报"N 条消息 · 条件"，用户回头看不出攒的是哪件事。
 * 摘要走 mergeWakeTimerRequests 而不是 summarizeQueuedSends 的"下一条"：
 * 唤醒是整批合并一次发出，只预览首条会漏掉后面追加的内容。
 */
export const summarizeWakeTimerBatch = (
  requests: readonly QueuedSendRequest[],
): { count: number; preview: string; attachmentCount: number } => {
  const merged = mergeWakeTimerRequests(requests)

  return {
    count: requests.length,
    preview: getQueuedSendPreview({ prompt: merged.prompt }),
    attachmentCount: merged.attachments.length,
  }
}

export const buildCanceledWakeTimerDraft = ({
  requests,
  currentDraft,
  currentDraftAttachments,
}: {
  requests: readonly QueuedSendRequest[]
  currentDraft: string
  currentDraftAttachments: readonly ImageAttachment[]
}): { draft: string; draftAttachments: ImageAttachment[] } => {
  const canceledBatch = mergeWakeTimerRequests(requests)
  const draftParts = [canceledBatch.prompt]
  if (currentDraft.trim()) {
    draftParts.push(currentDraft)
  }

  return {
    draft: draftParts.filter(Boolean).join('\n\n'),
    draftAttachments: [
      ...canceledBatch.attachments,
      ...currentDraftAttachments.map((attachment) => ({ ...attachment })),
    ],
  }
}

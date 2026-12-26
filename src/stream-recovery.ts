import { getChatMessageAttachments } from '../shared/chat-attachments.js'
import { isPreviouslyRejectedUpstreamMessage } from '../shared/previously-rejected-upstream.js'
import { isRequestTooLarge } from '../shared/request-too-large.js'
import { activeWriterThread, isRetryableStreamDisconnect } from '../shared/stream-error-text.js'
import { providerSupportsLosslessSessionFork } from '../shared/provider-session-fork.js'
import type {
  AgentEngine,
  ChatMessage,
  ImageAttachment,
  Provider,
  StreamActivity,
  StreamErrorEvent,
  StreamErrorRecoveryMode,
} from '../shared/schema.js'

// 批量恢复的按钮禁用要到下一次渲染才生效，先同步占位。
export const claimSingleFlight = (flight: { current: boolean }) => {
  if (flight.current) {
    return false
  }

  flight.current = true
  return true
}

// 单卡重连包含异步停流、查档和启动，连点不能重入，其他卡不必等它。
export const runManualRecoveryOnce = async (pending: Set<string>, cardId: string, start: () => Promise<boolean>) => {
  if (pending.has(cardId)) return false
  pending.add(cardId)
  try {
    return await start()
  } finally {
    pending.delete(cardId)
  }
}

const transientRecoveryPlaceholderPattern = /^reconnecting(?:\s*(?:\.{3}|\u2026))?(?:\s+\d+\s*\/\s*\d+)?$/i
const transientRecoveryPlaceholderSequencePattern =
  /^(?:reconnecting(?:\s*(?:\.{3}|\u2026))?(?:\s+\d+\s*\/\s*\d+)?\s*)+$/i
// 症状：中转连续吐空 200，CLI 每次都把 `API Error: …` 当 assistant 文本打出来；
// 2026-09-03 实测一张卡攒了 45 条，既让重试预算每次归零，又在 fresh-session
// 续传时把 6000 字符的重放预算吃光、原始需求整条被省略，模型只拿到"请继续"
// 就去翻工作目录捡别的会话的活干。错误回显不是进展，按占位符同等对待。
const providerErrorEchoPattern = /^API Error:/i

// 中转站说「previously rejected」不是普通网络抖动：继续 --resume 可能再次命中。
// 恢复时保留原生会话上下文，只回滚当前未完成回合。
export const isClaudePreviouslyRejectedUpstreamError = isPreviouslyRejectedUpstreamMessage

export const shouldRecoverPreviouslyRejectedWithNativeCheckpoint = ({
  provider,
  hasSessionId,
}: {
  provider: string
  hasSessionId: boolean
}) => provider === 'claude' && hasSessionId

// 2026-12-05 变更（用户明确要求「永远别丢原会话」）：
// 以前中转站 403 屏蔽该会话时会把所有恢复选项覆写成 clearSessionId: true 强行用截断摘要重开；
// 现保持原选项不动，绝不替用户清空原 sessionId（用户切到另一家线路可无损续原会话，或主动 /new）。
export const resolveRelayBlockedSessionRecoveryOptions = ({
  options,
}: {
  options: { clearSessionId?: boolean; preferNativeCheckpoint?: boolean; freshSessionOnly?: boolean } | undefined
  sessionId: string | undefined
  blockedSessionId: string | undefined
}) => ({
  clearSessionId: options?.clearSessionId === true,
  preferNativeCheckpoint: options?.preferNativeCheckpoint === true,
  freshSessionOnly: options?.freshSessionOnly === true,
})

// 症状（2026-12-05）：第三方中转站持续 503/超时/限流时，自动续传连撞 2 次看门狗或兜底重试进手动重连，
//   原生分叉找不到切点后就落进 clearSessionId，把几十万 token 的完整原生会话清空，换成 6000 字截断摘要
//   （单卡刷出 28～67 次「会话清空后带摘要重开」），原本读过的文件、工具结果和推理全部永久丢失。
// 决策：流恢复路径永远不得清空已有的可恢复原生会话：
//   - 无损分叉成功（forkedSessionId 非空）→ 切到分叉会话（100% 保留完整原生上下文，只回滚当前未完成回合）；
//   - 只要还持有可恢复的原 sessionId，其余情况一律原地 --resume，绝不清空退化成截断摘要；
//   - 只有卡片本来就没有可恢复的原 sessionId（例如首轮尚未建立会话就断流）才走 start-fresh 重发。
// 被否决：只豁免 503/超时而在其他报错时继续清空——用户明确要求任何恢复路径都永远别丢原会话。
export const resolveRecoverySessionAction = ({
  hasResumableSessionId,
  forkedSessionId,
  requestsSessionClear,
  prefersNativeCheckpoint,
  requestsFreshSessionOnly,
}: {
  hasResumableSessionId: boolean
  forkedSessionId: string | null
  requestsSessionClear: boolean
  prefersNativeCheckpoint: boolean
  requestsFreshSessionOnly: boolean
}): 'use-forked' | 'resume-existing' | 'start-fresh' => {
  if (forkedSessionId) {
    return 'use-forked'
  }
  if (hasResumableSessionId) {
    return 'resume-existing'
  }
  if (requestsSessionClear || prefersNativeCheckpoint || requestsFreshSessionOnly) {
    return 'start-fresh'
  }
  return 'resume-existing'
}

// 2026-11-26 / 2026-12-05：Gemini 手动重连和兜底续传始终优先原地 --resume 同一会话，
// 不再在连续无产出后放弃原会话；Claude / Codex 有无损分叉时尝试无损分叉，分叉失败时同样由
// resolveRecoverySessionAction 兜底保留原会话原地续传，绝不清空。
export const resolveManualRecoveryPlan = ({
  provider,
  resumeSessionId,
}: {
  provider: Provider
  resumeSessionId: string | undefined
  previousInPlaceResumeSessionId: string | undefined
  madeMeaningfulProgress: boolean
}): 'resume-in-place' | 'checkpoint-or-fresh' => {
  const sessionId = resumeSessionId?.trim()
  if (!sessionId || (provider !== 'gemini' && providerSupportsLosslessSessionFork(provider))) {
    return 'checkpoint-or-fresh'
  }
  return 'resume-in-place'
}

export const shouldScheduleFallbackRetryAfterStreamFailure = ({
  agentEngine,
  recoverable,
  message = '',
  recoveryMode,
  previouslyRejectedUpstream,
  lostStreamStopReason,
  sensitiveWordRejection,
  relaySessionBlocked = false,
  modelSafeguardRefusal = false,
}: {
  agentEngine?: AgentEngine
  recoverable?: boolean
  message?: string
  recoveryMode?: StreamErrorRecoveryMode
  previouslyRejectedUpstream: boolean
  lostStreamStopReason: boolean
  sensitiveWordRejection: boolean
  relaySessionBlocked?: boolean
  modelSafeguardRefusal?: boolean
}) =>
  !(agentEngine && recoverable === false) &&
  recoveryMode !== 'replay-history' &&
  !previouslyRejectedUpstream &&
  !lostStreamStopReason &&
  !sensitiveWordRejection &&
  !relaySessionBlocked &&
  !modelSafeguardRefusal &&
  !activeWriterThread(message) &&
  !isRequestTooLarge(message)

export const resolveStreamRecoveryMode = (
  error: Pick<StreamErrorEvent, 'recoverable' | 'recoveryMode'>,
  hasSessionId: boolean,
): StreamErrorRecoveryMode | null => {
  if (!error.recoverable || error.recoveryMode === 'replay-history') {
    return null
  }

  if (error.recoveryMode === 'resume-session') {
    return hasSessionId ? 'resume-session' : 'reattach-stream'
  }

  return 'reattach-stream'
}

/**
 * App 自己在发送前发起的那次压缩（docs/specs/context-usage-auto-compact）出错了：
 * 是放弃这次压缩，还是照常恢复。只有「重连同一条流」可以照常恢复。
 *
 * 症状（照常走完整恢复链会怎样）：续传之后这个回合的收尾被当成普通回合——响提示音、标未读，
 *   循环发送也可能被触发；空提示续传是让模型凭空「继续」一个只有 /compact 的回合；
 *   换新会话重放则是在一个空会话里再发一遍 /compact，原来的上下文反而丢了。
 * 根因（2026-11-12 读 App.tsx 的 recoverLiveStream）：续传一律换新的 streamId，而自动压缩
 *   回合是靠「那条 /compact 记着的 streamId == 卡上的 streamId」认出来的
 *   （chat-card-compaction.ts 的 isAppAutoCompactRun）。服务端发的可恢复错误又全是
 *   resume-session（server/providers.ts、server/provider-stream-recovery.ts）。
 * 被否决的替代方案：让续传沿用原 streamId——服务端按 streamId 建流，旧流的 backlog 会串进来；
 *   给续传后的新回合重新打自动压缩记号——空提示续传根本不会再执行 /compact，记号是假的。
 *
 * 放弃不等于卡住：压缩本来就只是「顺手」，放弃后排在它后面的用户消息照常发出。
 */
export const shouldAbandonFailedAutoCompactRun = ({
  recoverable,
  recoveryMode,
  previouslyRejectedUpstream,
}: {
  recoverable: boolean | undefined
  recoveryMode: StreamErrorRecoveryMode | undefined
  previouslyRejectedUpstream: boolean
}) => recoverable !== true || recoveryMode === 'resume-session' || previouslyRejectedUpstream

export const getRecoverableStreamErrorSessionId = (
  error: Pick<StreamErrorEvent, 'recoverable' | 'recoveryMode' | 'sessionId'>,
) => {
  if (error.recoverable !== true || error.recoveryMode !== 'resume-session') {
    return null
  }

  const sessionId = error.sessionId?.trim()
  return sessionId && sessionId.length > 0 ? sessionId : null
}

const defaultRecoverableStreamRetryLimit = 6

export const getRecoverableStreamRetryLimit = (configuredMaxRetries?: number) => {
  if (configuredMaxRetries === -1) {
    return Number.POSITIVE_INFINITY
  }

  if (
    typeof configuredMaxRetries === 'number' &&
    Number.isInteger(configuredMaxRetries) &&
    configuredMaxRetries >= 0 &&
    configuredMaxRetries <= 50
  ) {
    return configuredMaxRetries
  }

  return defaultRecoverableStreamRetryLimit
}

const recoverableStreamRetryFastAttempts = 6
const recoverableStreamRetryFastCapMs = 1500
const recoverableStreamRetryBackoffCapMs = 5 * 60 * 1000

// 症状：中转站长时间故障时同一张卡被机关枪式续传，每次新开会话或克隆整份存档。
// 根因：2026-11-16 实证 resilientProxyMaxRetries = -1（无限）而两次续传之间封顶 1.5 秒；
//   02:46~05:16 中转站持续吐空 200，同一张卡重试 639 次（约每 14 秒一次，每次带 3 万字种子），
//   两周内 2111 个续传冷启动会话有 1685 个零输出。
// 被否决：把无限改成有上限——用户要的是「不出永久失败」（pitfall #401）；改的是节奏不是次数。
//   前 6 次保持原节奏，短抖动照旧秒接；封顶 5 分钟与兜底续传的起步间隔对齐。
//   连续失败计数在出现真实进展时清零（shouldResetStreamRecoveryAttemptsFor*），退避随之复位。
//
// 症状（2026-12-01 token 审计）：占位符错误（transientOnly）不占预算、固定 250ms，连续撞同一种错时
//   没有任何节流，而每连续 2 次失败就清会话整段重建。
// 决策：给它单独的连续次数（transientOnlyStreak），前 6 次照旧秒接，之后走同一条翻倍退避。
// 被否决：让它占预算——预算耗尽会提前落进 5 分钟起步的兜底续传，短暂的占位符抖动就接不上了。
export const getRecoverableStreamRetryDelayMs = (
  retryCount: number,
  countsAgainstBudget: boolean,
  transientOnlyStreak = 0,
) => {
  if (!countsAgainstBudget) {
    if (transientOnlyStreak < recoverableStreamRetryFastAttempts) {
      return 250
    }
    const doublings = Math.min(transientOnlyStreak - recoverableStreamRetryFastAttempts + 1, 20)
    return Math.min(recoverableStreamRetryBackoffCapMs, recoverableStreamRetryFastCapMs * 2 ** doublings)
  }

  if (retryCount < recoverableStreamRetryFastAttempts) {
    return Math.min(recoverableStreamRetryFastCapMs, 250 * (retryCount + 1))
  }

  const doublings = Math.min(retryCount - recoverableStreamRetryFastAttempts + 1, 20)
  return Math.min(recoverableStreamRetryBackoffCapMs, recoverableStreamRetryFastCapMs * 2 ** doublings)
}

// 症状：手动停止的会话过一会又自己跑起来（2026-11-18 用户反馈）。
// 根因：可恢复断线后要等一段再续传，等的这段时间卡片仍显示「运行中 / 重连中」，但服务端那条流
//   早已终态。此时点停止，请求打到死流上是空操作（server.log 实证 origin=manual、
//   outcome=already-terminal 共 8 次），卡片不变，到点照样续传。2026-11-16 把等待封顶从 1.5 秒
//   抬到 5 分钟后，这个窗口才大到用户按得中。
// 为什么不能换写法：只在到点回调里比对 streamId 挡不住——停止没改任何状态，streamId 还是那条死流；
//   必须有一个「这张卡正在等续传」的可撤销句柄，停止先撤它、再本地收尾。
export type StreamRecoveryRetryTimers<Handle> = {
  setTimer: (run: () => void, delayMs: number) => Handle
  clearTimer: (handle: Handle) => void
}

export const createStreamRecoveryRetryScheduler = <Handle>(timers: StreamRecoveryRetryTimers<Handle>) => {
  const pending = new Map<string, Handle>()

  /** 撤掉这张卡在等的续传；返回它刚才是否真的在等。 */
  const cancel = (cardId: string) => {
    if (!pending.has(cardId)) {
      return false
    }
    timers.clearTimer(pending.get(cardId) as Handle)
    pending.delete(cardId)
    return true
  }

  return {
    schedule: (cardId: string, run: () => void, delayMs: number) => {
      cancel(cardId)
      const handle = timers.setTimer(() => {
        // 另一轮已经重排过就不是「我这一次」了，别把它的句柄删掉。
        if (pending.get(cardId) === handle) {
          pending.delete(cardId)
        }
        run()
      }, delayMs)
      pending.set(cardId, handle)
    },
    cancel,
    isPending: (cardId: string) => pending.has(cardId),
    clear: () => {
      for (const handle of pending.values()) {
        timers.clearTimer(handle)
      }
      pending.clear()
    },
  }
}

export const shouldResetStreamRecoveryAttemptsForText = (content: string) => {
  const normalized = content.trim()

  if (!normalized) {
    return false
  }

  return !(
    transientRecoveryPlaceholderPattern.test(normalized) ||
    transientRecoveryPlaceholderSequencePattern.test(normalized) ||
    providerErrorEchoPattern.test(normalized)
  )
}

// 玩家需求（2026-11-18）：不会发给模型的消息在会话里置灰，一眼看出哪些是「只给人看」的噪音。
// 口径必须和回放过滤同源：assistant 侧的 `API Error:` / Reconnecting 回显（isReplayableMessage 与 CLI
// 都会丢掉）、以及不带 kind 的普通 system 提示（回放只收 user/assistant）。带 kind 的结构化条目
// （工具/命令/耗时等）各有自己的样式，不在此列；用户自己贴的报错是真实需求，不置灰。
export const isContextExcludedMessage = (
  message: Pick<ChatMessage, 'role' | 'content' | 'meta'>,
) => {
  if (message.meta?.kind || message.meta?.structuredData) {
    return false
  }
  if (message.role === 'system') {
    return message.content.trim().length > 0
  }
  if (message.role === 'assistant') {
    return (
      message.content.trim().length > 0 &&
      !shouldResetStreamRecoveryAttemptsForText(message.content)
    )
  }
  return false
}

export const shouldResetStreamRecoveryAttemptsForActivity = (
  source: 'session' | 'log' | 'activity' | 'assistant_message',
  activityKind?: StreamActivity['kind'],
) =>
  source === 'assistant_message' ||
  (source === 'activity' && activityKind !== 'reasoning')

export type StreamRecoveryCheckpointTurn = {
  message: ChatMessage
  prompt: string
  attachments: ImageAttachment[]
}

// Fresh-session recovery has no native checkpoint to validate against. Once a
// relay has explicitly rejected the old Claude session, appended error/system
// messages must not make us fall back to replaying the whole transcript.
export const resolveFreshSessionRecoveryTurn = ({
  messages,
  streamId,
}: {
  messages: ChatMessage[]
  streamId?: string
}): StreamRecoveryCheckpointTurn | null => {
  const userMessageIndex = messages.findLastIndex((candidate) => candidate.role === 'user')
  if (userMessageIndex < 0) {
    return null
  }

  const message = messages[userMessageIndex]!
  const attachments = getChatMessageAttachments(message)
  if (!message.content.trim() && attachments.length === 0) {
    return null
  }

  // 空续传（唤醒/鞭策）没有新的用户消息：最后一条 user 属于已完成的旧回合，
  // 重放它会让模型把做完的活重做一遍。error 回显（system）不算回合归属，
  // 其余尾随消息必须属于当前 streamId，否则返回 null 退回 seeded 整段续传。
  const ownedByOlderTurn = messages
    .slice(userMessageIndex + 1)
    .some(
      (trailing) =>
        trailing.role === 'user' ||
        (trailing.role !== 'system' && (!streamId || trailing.meta?.streamId !== streamId)),
    )
  if (ownedByOlderTurn) {
    return null
  }

  return {
    message,
    prompt: message.content,
    attachments,
  }
}

export const resolveStreamRecoveryCheckpointTurn = ({
  messages,
  streamId,
}: {
  messages: ChatMessage[]
  streamId?: string
}): StreamRecoveryCheckpointTurn | null => {
  const userMessageIndex = messages.findLastIndex((message) => message.role === 'user')
  if (userMessageIndex < 0) {
    return null
  }

  const message = messages[userMessageIndex]!
  const attachments = getChatMessageAttachments(message)
  if (!message.content.trim() && attachments.length === 0) {
    // Empty continuation sends intentionally have no new visible user turn.
    // Never roll back to and replay an older prompt by guessing.
    return null
  }

  const trailingMessages = messages.slice(userMessageIndex + 1)
  if (
    trailingMessages.length > 0 &&
    (
      !streamId ||
      trailingMessages.some(
        (trailing) =>
          trailing.role === 'user' || trailing.meta?.streamId !== streamId,
      )
    )
  ) {
    // The visible user message belongs to an older completed turn unless every
    // later message is provably owned by the stream currently being recovered.
    return null
  }

  return {
    message,
    prompt: message.content,
    attachments,
  }
}

// 中转/网关层的瞬时故障与首字前看门狗超时：HTTP 层就坏了（HTML 错误页、5xx、429、建连失败、
// 断 socket）或压根没收到过任何输出（如上游持续 503 让代理重试超过 120s），与会话内容无关。
// 吐出过输出后的停滞（stalled after emitting stream output）与 Reconnecting 占位不在此列——
// 那些可能是毒化的会话尖端，允许尝试无损分叉回滚当前回合。
const sessionIndependentUpstreamFailurePatterns = [
  'empty or malformed response',
  'last_content_type=none',
  'server-side issue, usually temporary',
  'repeated 529 overloaded',
  'api is at capacity',
  'model is at capacity',
  'is experiencing high load',
  'our servers are currently overloaded',
  'no accounts are currently available',
  'request rejected (429)',
  '上游已负载',
  'unable to connect to api',
  'connection refused',
  'econnrefused',
  'socket connection was closed',
  'connection closed mid-response',
  'stalled without emitting stream output',
] as const

export const isSessionIndependentUpstreamFailure = (message: string) => {
  const normalized = message.trim().toLowerCase()
  return isRetryableStreamDisconnect(normalized) ||
    sessionIndependentUpstreamFailurePatterns.some((pattern) => normalized.includes(pattern))
}

// 症状（2026-09-29 / 2026-12-05）：中转持续 503 / 429 / 吐空 200 / 首字前 120s 看门狗超时时，
//   连续两次失败（即使中间毫无产出）会凑满 maxResumeSessionLoopAttempts=2 触发逃生舱，
//   反复克隆原生会话文件甚至退回截断摘要。
// 决策：只要报错本身属于与会话内容无关的上游传输故障 / 首字前停滞，计数始终停在 1，
//   保持原地 --resume 同一原生会话与前缀缓存；只有吐过输出后的停滞或非传输类失败才累加并尝试无损分叉。
export const resolveNextFailedResumeSessionAttempt = ({
  previousAttempt,
  message,
}: {
  previousAttempt: number
  madeMeaningfulProgress: boolean
  message: string
}) =>
  isSessionIndependentUpstreamFailure(message) ? 1 : previousAttempt + 1

export const shouldFallbackToFreshSessionAfterResumeLoop = ({
  recoverable,
  recoveryMode,
  hasSessionId,
  resumeAttempt,
  maxResumeAttempts,
}: {
  recoverable?: boolean
  recoveryMode?: StreamErrorRecoveryMode
  hasSessionId: boolean
  resumeAttempt: number
  maxResumeAttempts: number
}) =>
  recoverable === true &&
  recoveryMode === 'resume-session' &&
  hasSessionId &&
  resumeAttempt >= maxResumeAttempts

export const shouldKeepRecoveringResumeWithFreshSession = ({
  recoverable,
  recoveryMode,
  hasSessionId,
  resumeAttempt,
  maxResumeAttempts,
}: {
  recoverable?: boolean
  recoveryMode?: StreamErrorRecoveryMode
  hasSessionId: boolean
  resumeAttempt: number
  maxResumeAttempts: number
}) =>
  recoverable === true &&
  recoveryMode === 'resume-session' &&
  (
    !hasSessionId ||
    shouldFallbackToFreshSessionAfterResumeLoop({
      recoverable,
      recoveryMode,
      hasSessionId,
      resumeAttempt,
      maxResumeAttempts,
    })
  )

export const shouldFallbackToFreshSessionAfterTransientResumeLoop = ({
  recoverable,
  recoveryMode,
  transientOnly,
  hasSessionId,
  transientResumeAttempt,
  maxTransientResumeAttempts,
}: {
  recoverable?: boolean
  recoveryMode?: StreamErrorRecoveryMode
  transientOnly?: boolean
  hasSessionId: boolean
  transientResumeAttempt: number
  maxTransientResumeAttempts: number
}) =>
  transientOnly === true &&
  shouldFallbackToFreshSessionAfterResumeLoop({
    recoverable,
    recoveryMode,
    hasSessionId,
    resumeAttempt: transientResumeAttempt,
    maxResumeAttempts: maxTransientResumeAttempts,
  })

export const shouldKeepRecoveringTransientResumeWithFreshSession = ({
  recoverable,
  recoveryMode,
  transientOnly,
  hasSessionId,
  transientResumeAttempt,
  maxTransientResumeAttempts,
}: {
  recoverable?: boolean
  recoveryMode?: StreamErrorRecoveryMode
  transientOnly?: boolean
  hasSessionId: boolean
  transientResumeAttempt: number
  maxTransientResumeAttempts: number
}) =>
  transientOnly === true &&
  shouldKeepRecoveringResumeWithFreshSession({
    recoverable,
    recoveryMode,
    hasSessionId,
    resumeAttempt: transientResumeAttempt,
    maxResumeAttempts: maxTransientResumeAttempts,
  })

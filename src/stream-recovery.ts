import { getChatMessageAttachments } from '../shared/chat-attachments.js'
import { isPreviouslyRejectedUpstreamMessage } from '../shared/previously-rejected-upstream.js'
import { providerSupportsLosslessSessionFork } from '../shared/provider-session-fork.js'
import type {
  ChatMessage,
  ImageAttachment,
  Provider,
  StreamActivity,
  StreamErrorEvent,
  StreamErrorRecoveryMode,
} from '../shared/schema.js'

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

// 中转站屏蔽了这张卡当前的会话（shared/relay-session-blocked.ts）：屏蔽按对话内容算，
// 原生分叉（新会话号、同一段历史）照样 403，所以这张卡之后的每一种恢复——自动续传、手动「重连」、
// 兜底续传——只要还指着被屏蔽的那个会话，都必须改成「清会话、用可见历史重开」。
// 卡已经换到别的会话（或本来就没有会话）时原样放行。
export const resolveRelayBlockedSessionRecoveryOptions = ({
  options,
  sessionId,
  blockedSessionId,
}: {
  options: { clearSessionId?: boolean; preferNativeCheckpoint?: boolean; freshSessionOnly?: boolean } | undefined
  sessionId: string | undefined
  blockedSessionId: string | undefined
}) => {
  const requested = {
    clearSessionId: options?.clearSessionId === true,
    preferNativeCheckpoint: options?.preferNativeCheckpoint === true,
    freshSessionOnly: options?.freshSessionOnly === true,
  }
  const current = sessionId?.trim()
  if (!current || current !== blockedSessionId?.trim()) {
    return requested
  }
  return { clearSessionId: true, preferNativeCheckpoint: false, freshSessionOnly: false }
}

// 症状：Gemini 卡每次兜底续传 / 手动「重连」后把同一批文件重读一遍，像失忆。
// 根因：2026-11-26 实证——这条路一律「原生分叉，分不了就清会话用可见历史重开」，而 Gemini 没有
//   无损分叉（shared/provider-session-fork.ts），于是 9 次重试开了 9 个新会话；重开用的可见历史里
//   只有「跑过哪些命令」，没有文件内容。同日实测：对被上游掐断的会话 `gemini --resume`，模型
//   0 次工具调用就答对了之前读到的文件内容。
// 决策：没有无损分叉的 provider 先原地续传；同一个会话原地续传后一点输出都没有就再断，才判它
//   坏了、退回清会话重开（否则坏会话会被兜底续传无限续下去）。
// 被否决：把工具输出塞进可见历史——存档里的输出早已压成摘要，重放预算也装不下。
// Gemini 虽已支持消息分叉的原生会话手术，但手动重连/兜底续传仍优先原地 --resume 同一会话
// （避免在第一轮或断流边界因找不到截断点而意外退回 seeded 回放）。
export const resolveManualRecoveryPlan = ({
  provider,
  resumeSessionId,
  previousInPlaceResumeSessionId,
  madeMeaningfulProgress,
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
  if (previousInPlaceResumeSessionId?.trim() === sessionId && !madeMeaningfulProgress) {
    return 'checkpoint-or-fresh'
  }
  return 'resume-in-place'
}

export const shouldScheduleFallbackRetryAfterStreamFailure = ({
  previouslyRejectedUpstream,
  lostStreamStopReason,
  sensitiveWordRejection,
}: {
  previouslyRejectedUpstream: boolean
  lostStreamStopReason: boolean
  sensitiveWordRejection: boolean
}) => !previouslyRejectedUpstream && !lostStreamStopReason && !sensitiveWordRejection

export const resolveStreamRecoveryMode = (
  error: Pick<StreamErrorEvent, 'recoverable' | 'recoveryMode'>,
  hasSessionId: boolean,
): StreamErrorRecoveryMode | null => {
  if (!error.recoverable) {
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

// 中转/网关层的瞬时故障：HTTP 层就坏了（HTML 错误页、5xx、429、建连失败、断 socket），
// 与会话内容无关。停滞看门狗、Reconnecting 占位这类**不在**这里——那些可能是 Codex
// 毒化的会话尖端，吐完半截输出照样死。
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
] as const

export const isSessionIndependentUpstreamFailure = (message: string) => {
  const normalized = message.trim().toLowerCase()
  return sessionIndependentUpstreamFailurePatterns.some((pattern) => normalized.includes(pattern))
}

// 症状：长任务里中转偶发吐 HTML 空 200，续上后跑了一堆命令又抽一次，卡片就回滚到本轮
//   用户消息重发（fork 失败时更糟：seeded 冷启动），模型说「之前的摸底记录被截断了」。
// 根因：2026-09-29 截图 + 回归钉死。失败续传计数只在整轮 done 时清零，两次互不相干的
//   中转抽风（中间有真实工具进展）也凑满 maxResumeSessionLoopAttempts=2 触发逃生舱。
// 被否决：不在任意进展后清零——Codex 毒化尖端会先吐半截输出再停滞（stream-recovery-feedback
//   design），那样会无限续传；只对与会话无关的传输类故障、且确有进展时重开计数。
export const resolveNextFailedResumeSessionAttempt = ({
  previousAttempt,
  madeMeaningfulProgress,
  message,
}: {
  previousAttempt: number
  madeMeaningfulProgress: boolean
  message: string
}) =>
  madeMeaningfulProgress && isSessionIndependentUpstreamFailure(message) ? 1 : previousAttempt + 1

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

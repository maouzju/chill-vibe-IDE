import { getLocaleText } from '../../shared/i18n'
import type { AppLanguage, ChatMessage, StreamContextUsageEvent } from '../../shared/schema'
import { shouldResetStreamRecoveryAttemptsForText } from '../stream-recovery'

// 「额外消耗」的渲染端纯逻辑（docs/specs/token-waste-indicator）。
//
// 四个计数：503/断线自动重试、整轮重发、会话清空后带摘要重开、缓存整段重写（次数 + token）。
// 每个回合收尾时记到 run-duration 消息的 meta 上，一个数一个键（pitfall #180：别 JSON.stringify 成一个键）；
// 指示器把这段对话里的记录加起来，再加上还没落盘的「待记账」。

export type TurnWaste = {
  disconnects: number
  turnResends: number
  sessionRestarts: number
  cacheRewriteCount: number
  cacheRewriteTokens: number
}

export const EMPTY_TURN_WASTE: TurnWaste = Object.freeze({
  disconnects: 0,
  turnResends: 0,
  sessionRestarts: 0,
  cacheRewriteCount: 0,
  cacheRewriteTokens: 0,
})

const turnWasteFields = [
  'disconnects',
  'turnResends',
  'sessionRestarts',
  'cacheRewriteCount',
  'cacheRewriteTokens',
] as const satisfies readonly (keyof TurnWaste)[]

const turnWasteMetaKeys = {
  disconnects: 'wasteDisconnects',
  turnResends: 'wasteTurnResends',
  sessionRestarts: 'wasteSessionRestarts',
  // 和 shared/turn-telemetry-summary.ts 的 done.usage 键是同一对。
  cacheRewriteCount: 'wasteCacheRewriteCount',
  cacheRewriteTokens: 'wasteCacheRewriteTokens',
} as const satisfies Record<keyof TurnWaste, string>

const toCount = (value: unknown): number =>
  typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0

export const hasTurnWaste = (waste: TurnWaste | undefined): boolean =>
  waste !== undefined && turnWasteFields.some((field) => waste[field] > 0)

export const addTurnWaste = (left: TurnWaste, right: Partial<TurnWaste>): TurnWaste => ({
  disconnects: left.disconnects + toCount(right.disconnects),
  turnResends: left.turnResends + toCount(right.turnResends),
  sessionRestarts: left.sessionRestarts + toCount(right.sessionRestarts),
  cacheRewriteCount: left.cacheRewriteCount + toCount(right.cacheRewriteCount),
  cacheRewriteTokens: left.cacheRewriteTokens + toCount(right.cacheRewriteTokens),
})

/** 读一条消息上记的消耗；一个键都没有就是 undefined。 */
export const readTurnWasteMeta = (meta: Record<string, string> | undefined): TurnWaste | undefined => {
  if (!meta) {
    return undefined
  }

  let found = false
  const waste = { ...EMPTY_TURN_WASTE }

  for (const field of turnWasteFields) {
    const raw = meta[turnWasteMetaKeys[field]]

    if (raw === undefined) {
      continue
    }

    found = true
    waste[field] = toCount(Number(raw))
  }

  return found ? waste : undefined
}

/**
 * 把待记账写到回合的 run-duration 消息上。没有消耗时原样返回同一个引用。
 *
 * 每个数取「消息上已有的」和「待记账」的较大值：缓存重写的两个数 attachTurnTelemetry 已经按
 * done.usage 写过一遍（那只是最后一条流的），待记账覆盖整个逻辑回合（含被整轮重发掉的流），只会更大。
 */
export const attachTurnWasteMeta = (message: ChatMessage, waste: TurnWaste | undefined): ChatMessage => {
  if (!hasTurnWaste(waste)) {
    return message
  }

  const recorded = readTurnWasteMeta(message.meta) ?? EMPTY_TURN_WASTE
  const additions: Record<string, string> = {}

  for (const field of turnWasteFields) {
    const value = Math.max(recorded[field], waste![field])

    if (value > 0 && message.meta?.[turnWasteMetaKeys[field]] !== String(value)) {
      additions[turnWasteMetaKeys[field]] = String(value)
    }
  }

  if (Object.keys(additions).length === 0) {
    return message
  }

  return { ...message, meta: { ...message.meta, ...additions } }
}

/** 这段对话里记下的消耗加上还没落盘的待记账。 */
export const summarizeConversationWaste = (
  messages: readonly ChatMessage[],
  pending?: TurnWaste,
): TurnWaste => {
  let total = pending ? addTurnWaste(EMPTY_TURN_WASTE, pending) : { ...EMPTY_TURN_WASTE }

  for (const message of messages) {
    const recorded = readTurnWasteMeta(message.meta)

    if (recorded) {
      total = addTurnWaste(total, recorded)
    }
  }

  return total
}

/** 中文按「万」、最多一位小数（30 万 / 2.5 万）；英文 300k / 1.25M。 */
export const formatWasteTokens = (tokens: number, language: AppLanguage): string => {
  const value = Math.max(0, Math.round(tokens))

  if (language !== 'en') {
    return `${Number((value / 10_000).toFixed(1))} 万`
  }

  if (value < 1_000_000) {
    return `${Number((value / 1000).toFixed(1))}k`
  }

  return `${Number((value / 1_000_000).toFixed(2))}M`
}

export type TurnWasteDescription = {
  /** 悬停提示追加的那一段：标题一行，下面每个不为 0 的计数一行。 */
  tooltip: string
  /** 读屏用的同一段内容，一句话。 */
  spoken: string
}

/** 没有任何消耗时返回 undefined。 */
export const describeTurnWaste = (
  waste: TurnWaste | undefined,
  language: AppLanguage,
): TurnWasteDescription | undefined => {
  if (!waste || !hasTurnWaste(waste)) {
    return undefined
  }

  const text = getLocaleText(language)
  const lines: string[] = []

  if (waste.disconnects > 0) {
    lines.push(text.turnWasteDisconnects(waste.disconnects))
  }

  if (waste.turnResends > 0) {
    lines.push(text.turnWasteTurnResends(waste.turnResends))
  }

  if (waste.sessionRestarts > 0) {
    lines.push(text.turnWasteSessionRestarts(waste.sessionRestarts))
  }

  if (waste.cacheRewriteCount > 0) {
    lines.push(
      text.turnWasteCacheRewrites(
        waste.cacheRewriteCount,
        formatWasteTokens(waste.cacheRewriteTokens, language),
      ),
    )
  }

  if (lines.length === 0) {
    return undefined
  }

  return {
    tooltip: [text.turnWasteTitle, ...lines].join('\n'),
    spoken: text.turnWasteSpoken(lines),
  }
}

/**
 * 耗时小行（「已运行 3分钟24秒」）后面追加的一小段，如「重试 3 次 · 缓存重写约 30 万」。
 * 只读回合收尾时记在 run-duration 消息上的数；没有任何消耗时返回 undefined，什么都不画。
 */
export const describeTurnWasteInline = (
  waste: TurnWaste | undefined,
  language: AppLanguage,
): string | undefined => {
  if (!waste || !hasTurnWaste(waste)) {
    return undefined
  }

  const text = getLocaleText(language)
  const parts: string[] = []

  if (waste.disconnects > 0) {
    parts.push(text.turnWasteInlineRetries(waste.disconnects))
  }

  if (waste.turnResends > 0) {
    parts.push(text.turnWasteInlineResends(waste.turnResends))
  }

  if (waste.sessionRestarts > 0) {
    parts.push(text.turnWasteInlineRestarts(waste.sessionRestarts))
  }

  if (waste.cacheRewriteCount > 0) {
    parts.push(
      text.turnWasteInlineCacheRewrite(
        waste.cacheRewriteCount,
        waste.cacheRewriteTokens > 0 ? formatWasteTokens(waste.cacheRewriteTokens, language) : undefined,
      ),
    )
  }

  return parts.length > 0 ? parts.join(' · ') : undefined
}

// ---------------------------------------------------------------------------
// 整轮重发 / 会话重开：什么时候才真算一次「额外消耗」
// ---------------------------------------------------------------------------
//
// 症状（2026-12-04）：中转站上的 Fable 5.2 整整 75 分钟一条都没回成，一张只发了一句话的卡每 4 分钟
//   「等 2 分钟没字 → 原地续一次 → 再等 2 分钟 → 清会话重开」，角标记出整轮重发 11 次、会话重开 11 次，
//   用户看到「这么点上下文就整轮重开这么多次」。可这 22 次一个字都没拿到，503 在回复开始前就被拒，
//   重开时要重放的也只有用户那一句——一分钱没多花。
// 根因：recoverLiveStream 只要真发出续传请求就记一次，不看被放弃的那条流有没有被计过费。
// 口径：原地续传 / 原生分叉只在被放弃的流拿到过回复时算（否则什么都没丢）；清会话重开还要算上
//   「重放的历史里有模型产出」（那部分要按全价再计一遍）。
// 被否决：直接复用 streamMeaningfulProgressRef——它是给续传决策用的，不认只有思考的流（思考也计费），
//   手动重连还会在调 recoverLiveStream 之前把它清掉。

/** context_usage 带着真实 token 数才说明这次请求被上游受理（计费了）；只有重试计数 / 窗口大小的不算。 */
export const isBilledContextUsageEvent = (event: StreamContextUsageEvent): boolean =>
  toCount(event.used) > 0

/** 这段消息里有没有模型产出过的东西（文字回复或工具调用）。用户提问、报错回显、日志、耗时行都不算。 */
export const hasReplayableModelOutput = (messages: readonly ChatMessage[]): boolean =>
  messages.some((message) => {
    if (message.role !== 'assistant' || message.meta?.kind === 'log') {
      return false
    }

    if (message.meta?.structuredData) {
      return true
    }

    return shouldResetStreamRecoveryAttemptsForText(message.content)
  })

/** 一次续传请求该记哪一项；什么都不该记时返回 undefined。 */
export const resolveRecoveryResendWaste = ({
  clearsSession,
  abandonedStreamResponded,
  replaysModelOutput,
}: {
  clearsSession: boolean
  /** 被放弃的那条流拿到过回复（文字、思考、工具、带 token 数的用量）。 */
  abandonedStreamResponded: boolean
  /** 清会话重开时要重放的历史里有模型产出。原地续传不看这一项。 */
  replaysModelOutput: boolean
}): Partial<TurnWaste> | undefined => {
  if (clearsSession) {
    return abandonedStreamResponded || replaysModelOutput ? { sessionRestarts: 1 } : undefined
  }

  return abandonedStreamResponded ? { turnResends: 1 } : undefined
}

// ---------------------------------------------------------------------------
// 服务端累计值 → 增量
// ---------------------------------------------------------------------------

export type ServerWasteTotals = {
  streamId: string
  retryCount: number
  cacheRewriteCount: number
  cacheRewriteTokens: number
}

/**
 * context_usage 带来的是「这条流到目前为止」的累计值。和这张卡上次见到的值比，只返回增长的部分。
 *
 * 症状（直接累加会怎样）：重连时服务端把 backlog 折成一条重放，同一个累计值再来一遍，计数翻倍。
 * 换了一条流（整轮重发、keepalive 唤醒）就从 0 重新比。事件里没有任何消耗字段时返回 undefined。
 */
export const diffServerWasteTotals = (
  previous: ServerWasteTotals | undefined,
  streamId: string,
  event: StreamContextUsageEvent,
): { totals: ServerWasteTotals; delta: TurnWaste } | undefined => {
  if (
    event.retryCount === undefined &&
    event.cacheRewriteCount === undefined &&
    event.cacheRewriteTokens === undefined
  ) {
    return undefined
  }

  const base: ServerWasteTotals =
    previous?.streamId === streamId
      ? previous
      : { streamId, retryCount: 0, cacheRewriteCount: 0, cacheRewriteTokens: 0 }
  const totals: ServerWasteTotals = {
    streamId,
    retryCount: Math.max(base.retryCount, toCount(event.retryCount)),
    cacheRewriteCount: Math.max(base.cacheRewriteCount, toCount(event.cacheRewriteCount)),
    cacheRewriteTokens: Math.max(base.cacheRewriteTokens, toCount(event.cacheRewriteTokens)),
  }

  return {
    totals,
    delta: {
      ...EMPTY_TURN_WASTE,
      disconnects: totals.retryCount - base.retryCount,
      cacheRewriteCount: totals.cacheRewriteCount - base.cacheRewriteCount,
      cacheRewriteTokens: totals.cacheRewriteTokens - base.cacheRewriteTokens,
    },
  }
}

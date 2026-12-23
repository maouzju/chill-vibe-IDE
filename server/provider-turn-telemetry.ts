import type { ProviderTurnStopReason, ProviderTurnUsage } from '../shared/schema.js'

// 回合遥测：把 provider 已经在报、但此前被我们整个丢掉的两样东西读出来——
// 终态原因与上下文占用。两者都对齐 ACP v1 的语义（StopReason / UsageUpdate），
// 抽成纯函数模块而不是内联进 providers.ts 的 fold，是为了能被真实夹具直接钉住
// （pitfall #248：只有可导入的纯函数才测得动）。

const readRecord = (value: unknown): Record<string, unknown> | undefined =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined

const readFiniteNumber = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isFinite(value) ? value : undefined

// 与 Claude 流分发保持一致，空白字符串不算父工具 ID。异常的非字符串值仍不采信。
export const isClaudeSidechainEvent = (event: Record<string, unknown>) =>
  typeof event.parent_tool_use_id === 'string'
    ? event.parent_tool_use_id.trim().length > 0
    : event.parent_tool_use_id !== null && event.parent_tool_use_id !== undefined

// 只映射语义明确的取值。刻意不收 `tool_use`：result 级出现它是上游异常
// （pitfall #141 的空 tool_use 块），映射成 end_turn 会把那个 bug 盖掉。
const claudeStopReasons: Record<string, ProviderTurnStopReason> = {
  end_turn: 'end_turn',
  stop_sequence: 'end_turn',
  max_tokens: 'max_tokens',
  refusal: 'refusal',
}

// 轮次上限不在 stop_reason 里，它由 result 的 subtype 携带。
const claudeSubtypeStopReasons: Record<string, ProviderTurnStopReason> = {
  error_max_turns: 'max_turn_requests',
}

/**
 * 把 Claude `result` 事件的终态映射成 ACP 语义的回合停止原因。
 *
 * 认不出来就返回 undefined —— 编一个兜底值会让下游分不清「上游没给」和
 * 「上游真的是这个原因」，那正是这条链路此前最贵的信息损失。
 */
export const mapClaudeTurnStopReason = (
  event: Record<string, unknown>,
): ProviderTurnStopReason | undefined => {
  const subtype = typeof event.subtype === 'string' ? event.subtype : undefined
  if (subtype && claudeSubtypeStopReasons[subtype]) {
    return claudeSubtypeStopReasons[subtype]
  }

  const stopReason = typeof event.stop_reason === 'string' ? event.stop_reason : undefined
  if (stopReason && claudeStopReasons[stopReason]) {
    return claudeStopReasons[stopReason]
  }

  return undefined
}

/**
 * CLI 为一条「不需要模型作答」的 task-notification 自己发的空收尾：零轮次、非错误、来源是通知。
 *
 * 2026-11-27 实测（claude 2.1.322，scripts/probe-claude-resume-killed-agents.mjs）：会话里挂着后台
 * 子代理时进程树被杀，新进程 `--resume` 后 0.7s 就先吐一条
 * `system/task_notification status=stopped`（…didn't finish before the previous session ended）
 * 和这个 result，写进 stdin 的那条 user 消息 20 多秒后才有自己的 message_start 和第二个 result。
 * 只认 origin + num_turns：本地斜杠命令 / 压缩回合同样零用量，但它们没有 task-notification 来源。
 */
export const isClaudeNoOpTaskNotificationResult = (event: Record<string, unknown>): boolean =>
  event.type === 'result' &&
  event.is_error !== true &&
  event.num_turns === 0 &&
  readRecord(event.origin)?.kind === 'task-notification'

// 占用只统计主线程；子代理可能有更大的窗口。仅在旧事件无法归属时保留最大值兜底。
export const readClaudeContextWindow = (event: Record<string, unknown>, model?: string): number | undefined => {
  const modelUsage = readRecord(event.modelUsage)
  if (!modelUsage) {
    return undefined
  }

  let largest: number | undefined
  const normalized = (id: string) => id.trim().toLowerCase().replace(/\[1m\]$/, '')
  let equivalent: number | undefined
  for (const [id, entry] of Object.entries(modelUsage)) {
    const window = readFiniteNumber(readRecord(entry)?.contextWindow)
    if (window === undefined || !Number.isSafeInteger(window) || window <= 0) continue
    if (model && id.toLowerCase() === model.trim().toLowerCase()) return window
    if (model && normalized(id) === normalized(model)) equivalent = window
    if (largest === undefined || window > largest) {
      largest = window
    }
  }

  return equivalent ?? largest
}

/**
 * 读出一个 Claude `result` 事件的上下文占用。
 *
 * used 把两类缓存也算进去：cache_read 与 cache_creation 都是**真实占着上下文窗口**
 * 的 token，只是计费不同。只加 input+output 会把一个 45k 的回合报成 7 token
 * （2026-08-16 实测夹具：3 + 4 + 45042 + 0）。
 */
export const readClaudeTurnUsage = (
  event: Record<string, unknown>,
  model?: string,
): ProviderTurnUsage | undefined => {
  const usage = readRecord(event.usage)
  if (!usage) {
    return undefined
  }

  const inputTokens = readFiniteNumber(usage.input_tokens)
  const outputTokens = readFiniteNumber(usage.output_tokens)
  const cacheReadTokens = readFiniteNumber(usage.cache_read_input_tokens)
  const cacheCreationTokens = readFiniteNumber(usage.cache_creation_input_tokens)

  const used =
    (inputTokens ?? 0) +
    (outputTokens ?? 0) +
    (cacheReadTokens ?? 0) +
    (cacheCreationTokens ?? 0)

  if (
    inputTokens === undefined &&
    outputTokens === undefined &&
    cacheReadTokens === undefined &&
    cacheCreationTokens === undefined
  ) {
    return undefined
  }

  return {
    used,
    size: readClaudeContextWindow(event, model),
    inputTokens,
    outputTokens,
    cacheReadTokens,
    cacheCreationTokens,
    costUsd: readFiniteNumber(event.total_cost_usd),
  }
}

// ---------------------------------------------------------------------------
// 上下文占用的实时信号（docs/specs/context-usage-auto-compact）
//
// 上面的 readClaudeTurnUsage 读的是 result.usage —— 一回合里**所有请求之和**
// （pitfall #322），带工具调用的回合会远超窗口大小，不能当「现在占了多少」。
// 占用要看最近一次主线程请求：它的输入侧就是此刻整段上下文。
// ---------------------------------------------------------------------------

/**
 * 读出一次 Claude **主线程**请求的上下文占用（输入侧含两类缓存 + 输出）。
 *
 * 2026-11-12 实测 CLI 2.1.233：
 * - `message_start` 的用量在 `event.message.usage`，请求一发出就有输入侧；
 * - `message_delta` 的用量在 `event.usage`（不是 `delta.usage`），是这次请求的最终值。
 *
 * 只认 `parent_tool_use_id` 为空的事件：子 Agent 有自己的窗口，算进来会让占用乱跳。
 * `message_delta` 没带任何输入侧字段时返回 undefined —— 否则 45k 的占用会被报成
 * 只有输出的几十个 token。
 */
export const readClaudeRequestContextUsage = (
  event: Record<string, unknown>,
): number | undefined => {
  if (event.type !== 'stream_event') {
    return undefined
  }

  if (isClaudeSidechainEvent(event)) {
    return undefined
  }

  const streamEvent = readRecord(event.event)
  const usage =
    streamEvent?.type === 'message_start'
      ? readRecord(readRecord(streamEvent.message)?.usage)
      : streamEvent?.type === 'message_delta'
        ? readRecord(streamEvent.usage)
        : undefined

  if (!usage) {
    return undefined
  }

  const inputTokens = readFiniteNumber(usage.input_tokens)
  const cacheReadTokens = readFiniteNumber(usage.cache_read_input_tokens)
  const cacheCreationTokens = readFiniteNumber(usage.cache_creation_input_tokens)

  if (
    inputTokens === undefined &&
    cacheReadTokens === undefined &&
    cacheCreationTokens === undefined
  ) {
    return undefined
  }

  return (
    (inputTokens ?? 0) +
    (cacheReadTokens ?? 0) +
    (cacheCreationTokens ?? 0) +
    (readFiniteNumber(usage.output_tokens) ?? 0)
  )
}

// ---------------------------------------------------------------------------
// 额外消耗（docs/specs/token-waste-indicator）
// ---------------------------------------------------------------------------

/** 一次 Claude **主线程**请求开头（`message_start`）的用量；子 Agent 的、`message_delta` 的都不认。 */
export const readClaudeMainThreadRequestStartUsage = (
  event: Record<string, unknown>,
): Record<string, unknown> | undefined => {
  if (event.type !== 'stream_event') {
    return undefined
  }

  if (isClaudeSidechainEvent(event)) {
    return undefined
  }

  const streamEvent = readRecord(event.event)
  return streamEvent?.type === 'message_start'
    ? readRecord(readRecord(streamEvent.message)?.usage)
    : undefined
}

const cacheRewriteMinCreationTokens = 20_000
const cacheRewriteMaxReadRatio = 0.2

/**
 * 这一次请求是不是把整段上下文重新写进了缓存；是就返回写入的 token 数，否则 0。
 *
 * 症状：中转站连着 503 时回合会卡在中途，超过 5 分钟提示词缓存就过期，下一次请求整段上下文按
 *   「写缓存」重新计费（2026-12-03 实测约占当天花费 9%），用户完全看不见。
 * 根因：只有请求级用量能看出来——写入很大、读命中却几乎没有。阈值：写入 ≥ 2 万且读命中 < 写入的 20%；
 *   读了个大文件那种「追加一大段」读命中仍然很高，不会误报。
 * 被否决：按两次请求的间隔猜缓存过期——服务端不知道上游真实的缓存 TTL，读写比就是结果本身。
 * 全新会话（不带 --resume 起的进程）的第一次请求是正常冷启动，不算。
 */
export const detectClaudeCacheRewrite = (
  usage: Record<string, unknown> | undefined,
  options: { isFreshSessionFirstRequest: boolean },
): number => {
  if (!usage || options.isFreshSessionFirstRequest) {
    return 0
  }

  const creation = readFiniteNumber(usage.cache_creation_input_tokens) ?? 0
  const read = readFiniteNumber(usage.cache_read_input_tokens) ?? 0

  return creation >= cacheRewriteMinCreationTokens && read < creation * cacheRewriteMaxReadRatio
    ? creation
    : 0
}

/**
 * CLI 自己的重试通知。2026-12-02 用假中转站实测 CLI 2.1.322：上游回 503 时 stdout 上是
 * `{"type":"system","subtype":"api_retry","attempt":1,"error_status":503,...}`。
 */
export const isClaudeApiRetryEvent = (event: Record<string, unknown>): boolean =>
  event.type === 'system' && event.subtype === 'api_retry'

export type ClaudeCompactBoundary = {
  trigger: 'manual' | 'auto'
  preTokens: number | undefined
}

/**
 * 识别 Claude 的 `system/compact_boundary`。
 *
 * 只实测到过 `trigger: "manual"`（用户发 `/compact`）。CLI 回合内自带的自动压缩
 * 没能在 `-p` 模式下触发出来，所以「不是 manual」一律按自动处理，不去猜具体字面量。
 * 刻意不返回 `post_tokens`：实测 891，而下一次请求真实输入侧 45261（它不含系统提示
 * 和工具定义），拿它当压缩后占用会骗人。
 */
export const readClaudeCompactBoundary = (
  event: Record<string, unknown>,
): ClaudeCompactBoundary | undefined => {
  if (event.type !== 'system' || event.subtype !== 'compact_boundary') {
    return undefined
  }

  const metadata = readRecord(event.compact_metadata)

  return {
    trigger: metadata?.trigger === 'manual' ? 'manual' : 'auto',
    preTokens: readFiniteNumber(metadata?.pre_tokens),
  }
}

export type CodexContextUsage = {
  threadId: string | undefined
  used: number
  size: number | undefined
}

/**
 * 读出 Codex `thread/tokenUsage/updated` 通知的占用。
 *
 * 取 `tokenUsage.last`（最近一次请求）而不是 `total`（整个线程累计，会越过窗口）。
 * 窗口取 `modelContextWindow`，协议里它可以是 null。
 */
export const readCodexContextUsage = (
  params: Record<string, unknown>,
): CodexContextUsage | undefined => {
  const tokenUsage = readRecord(params.tokenUsage)
  const used = readFiniteNumber(readRecord(tokenUsage?.last)?.totalTokens)

  if (used === undefined) {
    return undefined
  }

  return {
    threadId: typeof params.threadId === 'string' ? params.threadId : undefined,
    used,
    size: readFiniteNumber(tokenUsage?.modelContextWindow),
  }
}

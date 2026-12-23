import type { ChatRequest, StreamActivity, StreamErrorEvent, StreamErrorHint } from '../shared/schema.js'
import { isModelSafeguardRefusal } from '../shared/model-safeguard-refusal.js'
import { isPreviouslyRejectedUpstreamMessage } from '../shared/previously-rejected-upstream.js'
import { isRelaySessionBlockedMessage } from '../shared/relay-session-blocked.js'
import { isRequestTooLarge } from '../shared/request-too-large.js'
import { isRetryableStreamDisconnect } from '../shared/stream-error-text.js'
import { isSensitiveWordRejection } from '../shared/sensitive-word-rejection.js'

// Whether a structured activity proves the turn actually produced output for the
// user. Reasoning/thinking is the model's internal monologue, so it does NOT
// count — otherwise enabling thinking (on by default) would mark every turn as
// "did work" and silently disable the typed-as-text tool-call recovery below
// (see shouldRecoverEmptyToolCallTurn). Every other activity (command, tool,
// edits, todo, compaction, ask-user, agents) is real, user-visible work.
export const structuredActivityCountsAsTurnOutput = (kind: StreamActivity['kind']): boolean =>
  kind !== 'reasoning'

// 2026-12-23 真 CLI：400 invalid metadata 后会原样带出被引用的历史 400。
// 此判断还授权下次恢复改档，不能把任意位置的旧错误、JSON 旁注当作当前拒绝。
export const isClaudeEmptyThinkingRejection = (message: string) => {
  let reason = message.trim().replace(/^(?:API Error:\s*)?400\b[\s:-]*/i, '')
  if (reason.startsWith('{')) {
    try {
      const body = JSON.parse(reason)
      reason = body.error?.message ?? body.message
      if (typeof reason !== 'string') return false
    } catch {
      return false
    }
  }
  const detail = reason.replace(/^(?:messages(?:\.\d+|\[\d+\])\.content(?:\.\d+|\[\d+\])\.|[.*]*)thinking:\s*/i, '')
  return /^each thinking block must contain thinking(?:[.\s]|$)/i.test(detail)
}

const recoverableErrorPatterns = [
  'ended without emitting a terminal completion event',
  'closed before completion',
  'stream closed before',
  // 2026-09-06 截图里的 Codex 断流终态；只匹配固定短语，保留 session/预算护栏。
  // 不用裸 overloaded 或 error，否则认证、配置类永久错误也会被反复续传。
  'upstream stream ended without a terminal event',
  'our servers are currently overloaded',
  // The Anthropic SDK / Node fetch (undici) surfaces a dropped socket mid-stream
  // as "The socket connection was closed unexpectedly" — a transient network
  // disconnect in the same class as "closed before completion", so resume it.
  'socket connection was closed',
  'unexpected completion',
  'stalled without emitting stream output',
  'stalled after emitting stream output',
  'selected model is at capacity',
  'model is at capacity',
  // 症状：卡片红出 `API Error: Repeated 529 Overloaded errors. The API is at
  //   capacity — this is usually temporary...`，停在「重连失败」等用户手点。
  // 根因：2026-09-03 现场。CLI 自带的 529 重试耗尽后用这组固定文案收尾，词形是
  //   "API is at capacity" / "529 Overloaded"，上面的 'model is at capacity' 命不中。
  //   它和 model-at-capacity 同属瞬时上游容量故障，稍等再续一轮通常就好。
  // 被否决：不拿裸 '529' 或 'overloaded' 当判据——工具输出里回显的 HTTP 日志也会带
  //   这些词；只接 CLI 这两个完整短语。
  'repeated 529 overloaded',
  'api is at capacity',
  // 2026-09-03 从 claude.exe 的固定文案表对齐（pitfall #358）：CLI 把所有 HTTP ≥500
  //   统一收尾成 "...This is a server-side issue, usually temporary — try again in a
  //   moment."，把模型级过载收尾成 "<Model> is experiencing high load, please use
  //   /model to switch to Sonnet"。都是 CLI 自己判定的瞬时故障，与 529 同类。
  'server-side issue, usually temporary',
  'is experiencing high load',
  // Anthropic intermittently returns stop_reason: tool_use with no tool_use
  // block, so the CLI's own retry fails and it surfaces "tool call could not be
  // parsed". Re-issuing a fresh turn usually succeeds, so treat it as resumable.
  'could not be parsed',
  // A proxy/gateway in front of Claude can intermittently return HTTP 200 with an
  // empty or malformed body; the CLI surfaces it as "API returned an empty or
  // malformed response". The turn produced no real output (only stray fragments
  // from the broken stream), so it is a transient upstream failure that should
  // auto-resume rather than dead-end the chat with an error bubble.
  'empty or malformed response',
  // 症状：卡片显示"重连失败"，可它上面的终端/编辑活动仍在滚动。
  // 根因：中转站在回复中途掐断 socket，Claude CLI 报 "API Error: Connection
  // closed mid-response. The response above may be incomplete."。这条不在名单里
  // 就走最终失败分支，但 keepalive 池里的 CLI 进程并没有被 kill（result.is_error
  // 只 onSettled），后台任务跑完自己醒来又把卡片推回 streaming —— 于是"已宣告失败
  // 却还在干活"。2026-07-31 实测：03:44:29 判失败，03:47/03:52 又各结算一轮，
  // 一路输出到 03:59:27。它与上面的 'closed before completion' 是同一类瞬时断连，
  // 应当续传而不是给用户一个死胡同。
  'connection closed mid-response',
  // 症状：关掉 CLI 的非流式降级后（pitfall #498），流被截断时卡片红出 `API Error: Connection to
  //   the API was lost (StreamTruncated). This is usually temporary — try again.` 停在终态。
  // 根因：2026-11-29 在钉住的 CLI 2.1.322 上实测的固定文案；以前这种断流被降级吞掉，轮不到它露面。
  //   与上一条同属回复中途断连。只接这句完整短语，不拿裸 'lost' / 'truncated' 当判据。
  'connection to the api was lost',
  // 症状：短暂的上游/代理抖动会直接把卡片红成 `API Error: Unable to connect
  //   to API (ConnectionRefused)`，用户只能手点续传。
  // 根因：2026-08-23 现场：CLI 对建连失败使用这一组固定文案，既不包含
  //   `closed before completion`，也不包含 `socket connection was closed`，所以
  //   现有断线名单完全命不中。它与上述瞬时 socket 断连同属可恢复网络故障。
  // 被否决：把所有 `fetch failed` / `timeout` 都放进名单会把代理配置、DNS 和
  //   认证类永久错误拖进重试；这里只接 CLI 明确的 connection-refused 词形，
  //   仍由 live session + renderer retry budget 两道护栏限流。
  'unable to connect to api',
  'connectionrefused',
  'connection refused',
  'econnrefused',
  // 症状：`invalid_encrypted_content` 会把已有 live session 的卡片直接终止成永久错误。
  // 根因：2026-08-06 现场 relay 重连与密钥/会话轮换竞态，session 本身仍可继续。
  // 不能硬失败或新建会话，否则会丢失未完成 turn；按 stream-recovery-feedback SPEC 走 resume。
  'invalid_encrypted_content',
  'encrypted content could not be decrypted or parsed',
  // 症状：卡片跑了二十几秒就红出 `[ede_diagnostic] result_type=assistant
  //   last_content_type=none stop_reason=null`，停在「重连失败」等用户手点续传。
  // 根因：2026-08-14 现场。claude CLI 的终结判据 `buo()` 要求最后一条 assistant 的
  //   末个 content block 是 text/thinking，而这里**一个 block 都没有**、stop_reason
  //   也是 null —— 中转返回了 HTTP 200 空回复。与上面的 'empty or malformed
  //   response' 是同一类瞬时上游故障，重发一轮通常就好。
  // 为什么不匹配整个 `[ede_diagnostic]` 前缀：CLI 把该诊断串放在 errors[0]，其后还会
  //   拼接真实异常（余额不足这类不该重试的也走同一条），只有"末块为空"确定是瞬时的。
  'last_content_type=none',
  // 症状：卡片红出 `API Error: Unable to connect to API
  //   (UNKNOWN_CERTIFICATE_VERIFICATION_ERROR)` 停在终态，用户只能手点续传。
  // 根因：2026-09-10 现场（server.log apiErrorStatus=null，同一节点前后几分钟都正常）。
  //   这是 Bun 的兜底 TLS 码（"验证失败但归不进任何具体原因"），CLI 按
  //   `Unable to connect to API (${code})` 原样透传；在中转/代理链路上它是握手抖动，
  //   与 ConnectionRefused 同类。下面 isPermanentConnectError 为 pitfall #358 加的
  //   "含 certificate 即永久错"排除把它一起吃掉了，所以这里显式点名放行。
  // 被否决：不放行括号形式的全部 TLS 码——CERT_HAS_EXPIRED 这类真是配置错。
  'unknown_certificate_verification_error',
  // 症状：中转站（relay-a.example）账号池耗尽时回 `503 No accounts are currently
  //   available. Please try again later.`。2026-09-10 现场它带着 CLI 的 ≥500 固定后缀
  //   已能命中上面的 'server-side issue, usually temporary' 并自动续上（连续 5 条 503
  //   后接回正常输出）。这里把中转站自己的文案也钉进名单，Codex 路径和 CLI 改后缀
  //   的形态就不再依赖那个后缀。
  'no accounts are currently available',
  // 症状：卡片红出 `API Error: Request rejected (429) · 上游已负载，请稍后重试
  //   (request id: ...)` 停在终态等用户手点续传（2026-09-19 现场，已跑 15 分 40 秒）。
  // 根因：429 是 <500，claude CLI 不给它加 'server-side issue, usually temporary'
  //   后缀，名单里的容量类词形（529 / at capacity / high load / 503 no accounts）
  //   全都命不中。它与 503 账号池耗尽同属中转站瞬时限流，稍等再续一轮通常就好。
  // 被否决：不拿裸 '429' 当判据——工具输出里回显的 HTTP 日志也带这个数字；只接
  //   CLI 的 `request rejected (429)` 词形、中转站的中文「上游已负载」，以及
  //   429 与 rate-limit 同现的标准文案（下面的 rateLimitPattern）。
  'request rejected (429)',
  '上游已负载',
  // 症状：v0.20.31 已在 spawn 前摘合成回复（#386），2026-09-29 用户仍红出
  //   `400 messages.1: system content must contain at least one block` 停在终态。
  // 根因：存档修复只在新起进程时跑；报错后卡片不续传、常驻进程也不丢，下一条仍打到
  //   同一个内存里带坏历史的进程上。配合 providers.ts 丢进程，续传会新起进程先修存档。
  // 被否决：不放行其它 400——那些多是请求本身非法，续传只会刷满 retry budget。
  'system content must contain at least one block',
  // 症状：中转站返回 previously rejected by the upstream provider 后，常驻 Claude 进程
  // 会继续携带同一条被拒上下文，后续每轮都立即 400。丢进程并续传，让新进程
  // 重新读取已修复的存档；不要扩大到其它 400，避免非法请求无限重试。
  'previously rejected by the upstream provider',
  // 症状：Gemini 卡红出 `[API Error: Resource not found]` 停在终态，像卡住（2026-11-30 截图，
  //   重启后 3 张卡同一秒一起红）。
  // 根因：同日实测 Gemini 中转站同一型号并发 8 次请求有 1 次回 `404 Resource not found`、其余 200
  //   ——中转站间歇转发失败，不是型号真不存在。
  // 被否决：不拿裸 404 / not found 当判据——型号真不存在时 Google 文案是
  //   `models/xxx is not found for API version ...`，续传只会刷满预算。
  'resource not found',
] as const

// 只丢掉常驻 CLI 进程里的请求状态，避免复用池内 stdin；卡片消息和原生会话历史不删除。
export const isClaudePoisonedHistoryError = (message: string) => {
  const normalizedMessage = message.toLowerCase()
  return (
    normalizedMessage.includes('system content must contain at least one block') ||
    isClaudeEmptyThinkingRejection(message) ||
    isPreviouslyRejectedUpstreamMessage(message) ||
    // 常驻进程还握着被屏蔽的那段对话，留着它下一条消息照样 403。
    isRelaySessionBlockedMessage(message) ||
    // 模型安全审查拒答后，常驻进程仍握着拒答状态，先释放进程避免复用；不丢原会话历史。
    isModelSafeguardRefusal(message)
  )
}

const zeroExitPattern = /\b(?:codex|claude) exited with status code:\s*0\b/i

// 标准限流文案：必须 429 与 rate limit/too many requests 同现，避免把工具输出里
// 单独回显的 429 日志行、或泛泛的 'rate limit' 文字当成可恢复错误。
// 窗口刻意用 [^\n] 限在同一行：真实限流文案永远是一句话，而 [\s\S] 能横跨换行
// 把「某行回显的 429 日志」和「另一行无关的 rate limit 字样」凑成可恢复错误，
// 让一条永久错误（例如认证失败）被反复续传到 retry budget 耗尽。
const rateLimitPattern =
  /\b429\b[^\n]{0,200}?(?:rate limit|too many requests)|(?:rate limit|too many requests)[^\n]{0,200}?\b429\b/i

// 同一张 CLI 文案表里 "Unable to connect to API: SSL certificate ..." / "Self-signed
// certificate detected" 与 ConnectionRefused 共用前缀，却是证书/代理配置的永久错；
// 续传只会把同一条红错再刷到 retry budget 耗尽。只在 unable-to-connect 前缀下排除，
// 不影响其他名单项。
const permanentConnectErrorPatterns = ['ssl', 'certificate'] as const

// CLI 自己归类出的证书错走冒号形式 `Unable to connect to API: SSL certificate …` /
// `: Self-signed certificate detected`；括号形式 `(UNKNOWN_CERTIFICATE_VERIFICATION_ERROR)`
// 是 CLI 归不了类才透传的 Bun 兜底码，实测为瞬时握手抖动（见名单里的说明）。
// 只豁免这一个词形，其余带 ssl/certificate 的 unable-to-connect 仍按永久错处理。
const transientCertificateErrorCodes = ['unknown_certificate_verification_error'] as const

const isPermanentConnectError = (normalizedMessage: string) =>
  normalizedMessage.includes('unable to connect to api') &&
  !transientCertificateErrorCodes.some((code) => normalizedMessage.includes(code)) &&
  permanentConnectErrorPatterns.some((pattern) => normalizedMessage.includes(pattern))

const recoverableSwitchConfigErrorPatterns = [
  'third-party apps now draw from your extra usage',
  'claim it at',
  'settings/usage',
  'keep going',
] as const

const isRecoverableSwitchConfigError = (normalizedMessage: string) =>
  recoverableSwitchConfigErrorPatterns.every((pattern) => normalizedMessage.includes(pattern))

export const classifyProviderStreamErrorRecovery = (
  request: Pick<ChatRequest, 'sessionId'>,
  message: string,
  hint?: StreamErrorHint,
): Pick<StreamErrorEvent, 'recoverable' | 'recoveryMode'> => {
  if (!request.sessionId?.trim()) {
    return {}
  }

  const normalizedMessage = message.trim().toLowerCase()
  if (!normalizedMessage) {
    return {}
  }

  // 2026-12-05 变更（用户明确要求「永远别丢原会话」）：
  // 中转站 403 屏蔽该会话时，原地 --resume 必 403，而唯一自动绕过手段是清空原会话重开，
  // 会永久毁掉原本几十万 token 的上下文；停在报错并保留原 sessionId，让用户换另一家线路
  // 继续原会话或自行 /new。
  if (isRelaySessionBlockedMessage(message) || isModelSafeguardRefusal(message) || isRequestTooLarge(message)) {
    return {}
  }

  const switchConfigRecoverable = isRecoverableSwitchConfigError(normalizedMessage)

  if (hint === 'env-setup' || (hint === 'switch-config' && !switchConfigRecoverable)) {
    return {}
  }

  if (isPermanentConnectError(normalizedMessage)) {
    return {}
  }

  // 敏感词拦截带着 CLI 的「server-side issue, usually temporary」后缀，但重试必挂；
  // 能不能续传由 providers.ts 看存档里有没有这个词、打码后再决定。
  if (isSensitiveWordRejection(message)) {
    return {}
  }

  if (
    switchConfigRecoverable ||
    isClaudeEmptyThinkingRejection(message) ||
    isRetryableStreamDisconnect(normalizedMessage) ||
    isPreviouslyRejectedUpstreamMessage(message) ||
    recoverableErrorPatterns.some((pattern) => normalizedMessage.includes(pattern)) ||
    zeroExitPattern.test(normalizedMessage) ||
    rateLimitPattern.test(normalizedMessage)
  ) {
    return {
      recoverable: true,
      recoveryMode: 'resume-session',
    }
  }

  return {}
}

// A Claude turn can "succeed" (non-error `result`) yet do no real work: the
// model may type a tool call as text instead of issuing a native tool_use block,
// the stripper removes that XML, and the UI is left with either an empty bubble
// or a misleading lead-in such as "先把任务设为进行中。". That prose alone is not
// proof that the requested action happened. If the turn contained a stripped
// tool-call block but produced no real structured activity, classify it as
// resumable so the bounded renderer retry machinery re-issues a fresh turn
// (Pitfall #141: re-issuing usually succeeds).
export const shouldRecoverEmptyToolCallTurn = (input: {
  consumedRealToolCallBlock: boolean
  sawStructuredActivity: boolean
  sawMeaningfulAssistantText: boolean
  hasSessionId: boolean
}): Pick<StreamErrorEvent, 'recoverable' | 'recoveryMode'> | null => {
  if (!input.hasSessionId) {
    return null
  }

  if (!input.consumedRealToolCallBlock) {
    return null
  }

  if (input.sawStructuredActivity) {
    return null
  }

  return {
    recoverable: true,
    recoveryMode: 'resume-session',
  }
}

// Decide how long the Claude stream may stay silent before the watchdog fires,
// or `null` to disarm. The claude CLI runs tools (e.g. Bash) internally and emits
// no stdout for the entire command duration, so while any command is in progress
// the watchdog must disarm and let the CLI own its own per-tool timeout —
// otherwise a legitimately long command would be false-killed. The same is true
// for a synchronously-awaited background tool (Workflow/subagent): `claude -p`
// waits for it (default cap 10 min via CLAUDE_CODE_PRINT_BG_WAIT_CEILING_MS) and
// streams nothing meanwhile, so the watchdog must stretch to that ceiling (or
// disarm when the wait is uncapped) instead of false-killing the CLI mid-run.
// With nothing in flight, a shorter first-byte window covers a launch that never
// produces output, and a longer between-events window covers a process that
// streamed something and then went silent without a terminal event (#42/#134).
// `absoluteHardCapMs` is a last-resort ceiling that bounds even the intentionally
// disarmed cases (an in-progress command, or an uncapped background-await). Those
// disarm the watchdog so a legitimately long command/workflow is never false-
// killed — but if the CLI process silently dies or wedges without ever emitting
// the command's `completed` event or a terminal result (child `close` never
// fires either), the disarm becomes permanent and the card spins in `streaming`
// forever (observed: 5 cards stuck, main.log silent 14 min). The hard cap sits
// far above any real command/workflow, so it only trips on genuine silent death.
export const resolveLocalStreamStallTimeoutMs = (input: {
  sawStreamOutput: boolean
  openCommandCount: number
  firstByteTimeoutMs: number
  stallTimeoutMs: number
  backgroundAwaitActive?: boolean
  backgroundAwaitTimeoutMs?: number | null
  absoluteHardCapMs?: number | null
}): number | null => {
  const hardCap =
    typeof input.absoluteHardCapMs === 'number' && input.absoluteHardCapMs > 0
      ? input.absoluteHardCapMs
      : null

  if (input.openCommandCount > 0) {
    return hardCap
  }

  if (input.backgroundAwaitActive) {
    // Honor the (shorter) background-await ceiling when present, else fall back
    // to the hard cap so an uncapped wait can never disarm the watchdog forever.
    return input.backgroundAwaitTimeoutMs ?? hardCap
  }

  return input.sawStreamOutput ? input.stallTimeoutMs : input.firstByteTimeoutMs
}

# Stream Recovery Feedback — Design

## Approach

Keep the change tightly scoped. Do **not** modify `chatCardSchema` or persistence. Track recovery state in a React `useState<Map<cardId, RecoveryStatus>>` inside `App.tsx`, expose it to `ChatCard` / `StreamingIndicator` via props, and clear it when the card leaves streaming status.

## New types (internal, not in schema)

```ts
type CardRecoveryStatus =
  | { kind: 'reconnecting'; attempt: number; max: number | 'unlimited' }
  | { kind: 'native-reconnecting' }
  | { kind: 'resumed' }     // shown briefly, auto-clears after ~2s
  | { kind: 'failed'; streamId?: string } // sticky until a new stream starts
```

## Pure state-transition function

All state transitions use pure helpers for red-first unit testing:

```ts
// src/stream-recovery-feedback.ts
export const computeRecoveryStatusAfterRetryScheduled = (
  currentAttempt: number,
  max: number,
  previous?: CardRecoveryStatus,
): CardRecoveryStatus => ({
  kind: 'reconnecting',
  attempt:
    previous?.kind === 'reconnecting'
      ? Math.max(currentAttempt + 1, previous.attempt + 1)
      : currentAttempt + 1,
  max: Number.isFinite(max) ? max : 'unlimited',
})

export const computeRecoveryStatusAfterNativeRetry = (
  previous?: CardRecoveryStatus,
): CardRecoveryStatus => {
  if (
    previous?.kind === 'failed' ||
    previous?.kind === 'native-reconnecting' ||
    previous?.kind === 'reconnecting'
  ) return previous
  return { kind: 'native-reconnecting' }
}

export const computeRecoveryStatusAfterSuccess = (
  previous: CardRecoveryStatus | undefined,
): CardRecoveryStatus | undefined =>
  previous?.kind === 'reconnecting' || previous?.kind === 'native-reconnecting'
    ? { kind: 'resumed' }
    : previous

export const computeRecoveryStatusAfterFinalFailure = (streamId?: string): CardRecoveryStatus => ({
  kind: 'failed',
  ...(streamId ? { streamId } : {}),
})

export const shouldClearRecoveryStatusOnStreamIdle = (
  previous: CardRecoveryStatus | undefined,
): boolean => previous?.kind !== 'failed' // keep failed until stream restarts
```

## Integration points

1. **`App.tsx`**:
   - Add `const [recoveryStatuses, setRecoveryStatuses] = useState<Map<string, CardRecoveryStatus>>(new Map())`.
   - In `onError` recoverable branch (before the `setTimeout`): call `computeRecoveryStatusAfterRetryScheduled`.
   - In `onError` final-failure branch: `computeRecoveryStatusAfterFinalFailure`.
   - In `onData` / the text/activity reset branch (wherever `shouldResetStreamRecoveryAttempts*` returns `true`): call `computeRecoveryStatusAfterSuccess` + schedule a 2s clear.
   - When a card transitions to `idle` after `streaming`: clear unless `failed` (use `shouldClearRecoveryStatusOnStreamIdle`).
   - `failed` is sticky, but it is **scoped to the stream that died**. `markRecoveryFailed` tags it with that `streamId`, and `attachStream` calls `shouldClearRecoveryStatusForNewStream` before opening any stream: a different `streamId` retires the banner, the same one keeps it. This is what stops a card from showing `重连失败` while it is visibly working again — the Claude keepalive pool does not kill the CLI on a `result.is_error` turn, so the pooled process can finish its background work and push an **unsolicited** turn (`subscribeUnsolicitedStreams` in `App.tsx`) that puts the card back into `streaming` without going through `sendMessage`/manual resume. Putting the check in `attachStream` covers every present and future re-stream entrypoint instead of one more per-call-site reset.
   - Track every consecutive failed `resume-session` turn, not only errors marked `transientOnly`. A dead Codex turn can append an internal reasoning record and then hit `Codex stalled after emitting stream output`; that error is recoverable but non-transient, so a placeholder-only counter never advances and unlimited retry mode otherwise loops forever. After two failed resume turns, stop retrying the poisoned tip. Meaningful text/tool activity may reset the visible retry budget, but internal reasoning does not, and only terminal completion clears the failed-resume counter. Exception (2026-09-29, pitfall #387): when the stream that just failed made meaningful text/tool progress **and** the error is a session-independent upstream transport failure (empty/malformed HTTP 200, CLI ≥500 suffix, 429, 529/capacity, connection refused, dropped socket), `resolveNextFailedResumeSessionAttempt` restarts the streak at 1 so two unrelated relay hiccups in one long agentic turn never roll back that turn's tool work. Stall-watchdog and placeholder failures keep counting across partial output.
   - Resolve the unfinished visible user turn conservatively: it is either the last card message, or later messages must belong to the current `streamId`. Use its content/timestamp as the existing `forkProviderSession` fork point and its attachment metadata as the replay payload. Empty continuations or ambiguous turn ownership do not guess.
   - Ask the backend to fork the native provider transcript strictly before that user turn. On success, patch the card to the new native `sessionId`, preserve the session model, clear parked provider sessions, and resend only the unfinished user prompt/attachments. This rolls back failed reasoning/tool residue while retaining the full completed native context.
   - If native fork creation returns `null` or throws, use the existing `clearSessionId + buildSeededChatPrompt` path as the last-resort lossy fallback; placeholder reconnect messages remain filtered from that seeded transcript.
   - Both the automatic two-failure escape hatch and **手动续传** call this same native-checkpoint-first recovery flow.
   - Fresh-session seeded prompts must preserve long user-authored transcript turns in full. The size budget may still omit older non-protected turns and compact structured/tool output, but it must not silently drop the middle of a pasted multi-hundred-line user prompt.
   - Claude 的 `previously rejected by the upstream provider` 400 不再进入 keepalive 池：清掉 session 后使用一次性 `claude -p` 进程发送最新用户回合，避免新 CLI 对池化 stdin 回合继续沿用被拒的请求形状；普通回合仍使用 keepalive。
   - A Codex card with a confirmed missing/empty rollout uses the one-shot history replay below. A standalone caller with actual input and no card can still start a fresh thread with that input.
   - Apply the native completion fact-check to Codex as well as Claude. `server/native-turn-completion.ts` reads the latest root `task_started` / `task_complete` marker from the matching rollout; `completed` finalizes locally, while `incomplete` / `unknown` remain fail-open. Both the HTTP route and packaged Electron `getNativeTurnCompletion` bridge must route Codex requests; a Claude-only bridge guard silently turns every packaged Codex result into `unknown`.
   - Drive the Codex stall timer through `resolveLocalStreamStallTimeoutMs()` for normal silence, in-progress commands, and active sub-agents. All open-work states are bounded by the absolute hard cap. On expiry, consult the native rollout before emitting a recoverable error so a lost terminal notification does not trigger a ghost continuation.
   - When `thread/resume` returns a thread in `active` or `idle` state for a recovered Codex session, always send a follow-up blank `turn/start` so the stream has a real terminal path.
   - Resolve the UI retry ceiling from `settings.resilientProxyMaxRetries` via `getRecoverableStreamRetryLimit()`. The value `-1` maps to `Infinity`, so long conversations do not stop after the old hard-coded six attempts when the user intentionally selected unlimited retries.
   - Keep the visible reconnect attempt separate from the retry-budget counter for placeholder-only/transient retries. Those retries still must not consume the budget, but the label should advance from `1/无限` to `2/无限`, `3/无限`, etc. so the user can tell recovery is still actively looping.

2. **Runtime proxy settings sync**:
   - `shouldSyncRuntimeSettings()` treats `resilientProxyStallTimeoutSec`, `resilientProxyFirstByteTimeoutSec`, and `resilientProxyMaxRetries` like routing settings.
   - `syncRuntimeSettings()` updates `setProviderRuntimeSettingsOverride()` and reconfigures the singleton `resilientProxyPool`, disposing existing proxy listeners when timeout/retry settings change.
   - `resolveProviderRuntime()` passes the current timeout/retry values into `resilientProxyPool.resolveBaseUrl()` so newly created provider proxies use the live settings.
   - Proxy retries are bound to the client connection (2026-11-19, Known Pitfalls #430). `watchClientDisconnect()` in `server/resilient-proxy.ts` turns a `response` `close` before `end` into one abort signal per request; that signal is passed to the upstream `fetch`, the backoff `delay`, and the Responses tail poll, so a client that gave up (CLI timeout, user stop, mid-stream send) ends the loop immediately instead of being retried forever under `resilientProxyMaxRetries = -1`. A stream that is left before it drained (stall timeout, client gone) is cancelled with `reader.cancel()` so the abandoned generation does not keep running upstream. Client departures are not upstream faults and are not written to the disconnect stats.

3. **Prop drilling**:
   - `App.tsx` → `ChatCard` (new optional prop `recoveryStatus?: CardRecoveryStatus`).
   - `ChatCard` → `StreamingIndicator` via the existing render site at ChatCard.tsx:876.

4. **`StreamingIndicator`** (`src/components/MessageBubble.tsx`):
   - Accept optional `recoveryStatus?: CardRecoveryStatus`.
   - If present, render a `<span className="streaming-recovery">` line below the dots with the localized label, replacing the default label while in `reconnecting`/`failed`. For `resumed` show the localized `已恢复` briefly.

5. **Local recovery stats bridge**:
   - Provider runs may emit an in-band `stats` stream event for local-only recovery signals that happen before the terminal `error` event. The first native reconnect placeholder maps to one `disconnect` stat with `errorType: 'native-reconnect-placeholder'`, including when the placeholder is seen only in a Codex JSON-RPC error response or stderr diagnostics.
   - Codex app-server records native reconnect placeholder disconnects into the backend proxy-stats store immediately and marks the emitted stream stats payload as `alreadyRecorded`; `App.tsx` still updates its in-memory local recovery state but skips a second `recordProxyStatsEvent()` write for that payload.
   - Later recoverable `onError` handling still runs through `noteLocalRecoveryDisconnect()` so local recovery state is consistent and duplicate disconnect stats are not emitted.
   - Auto recovery retries call `beginOrContinueLocalRecoveryStatsRun()` instead of always starting a new run, so request counts describe user-visible chat requests rather than every internal retry.

6. **Provider capacity recovery**:
   - `classifyProviderStreamErrorRecovery()` treats model-capacity messages as recoverable only when a session id is available.
   - Codex app-server JSON-RPC failures after `thread/start` and Claude `result.is_error` failures both pass the emitted session id into that classifier, so transient capacity pressure resumes the existing conversation instead of ending the card.
   - `ChatManager` also attaches the latest backend-known session id to recoverable `resume-session` error events. The renderer patches that id into the card before choosing the recovery mode, covering the race where `session` and `error` arrive close together and persistence has not yet caught up.

7. **Native reconnect placeholder suppression**:
   - `item/agentMessage/delta` chunks, `item/completed` assistant messages, JSON-RPC error responses, and stderr diagnostic lines that are only Codex native `Reconnecting... n/5` placeholders are treated as recovery control signals.
   - These placeholders update recovery/stats state, but they are not forwarded as visible `delta`, `assistant_message`, or final error text and are not replayed into fresh-session seeded prompts.

7A. **Native-transcript fact-check before auto-resume (ghost-continuation fix)**:
   - Problem: a flaky relay can eat or corrupt the terminal event *after* the reply already finished (empty/malformed HTTP 200 bodies, missing `result`, zero-exit without terminal event). The error classifier correctly marks those recoverable, but resuming a finished Claude turn feeds the model an invisible empty continuation — it treats that as "keep going" and invents follow-up work right after answering "已解决".
   - Fix: `server/native-turn-completion.ts` reads the Claude CLI's own on-disk session jsonl (located via `findClaudeSessionFile`) and classifies the tail: the last substantive entry being a text assistant whose `stop_reason` is not `tool_use` → `completed`; a `tool_use` assistant, `tool_result` user, thinking-only assistant, or unanswered user prompt → `incomplete`; anything unreadable → `unknown`. Bookkeeping lines (`ai-title`, `last-prompt`, `mode`, `attachment`, `system`, meta fillers, `<synthetic>` assistants) and sidechain traffic are skipped.
   - Wiring: exposed as `getNativeTurnCompletion` through the desktop IPC bridge (`desktop:get-native-turn-completion`) and the web route `POST /api/chat/native-turn-completion`. `recoverLiveStream` in `App.tsx` calls it on the Claude `resume-session` path (not the fresh-session path) before issuing the resume request: `completed` finalizes the card in place (reset retry counters, flush buffered activities, clear any pending compact boundary, set `idle`, dispatch queued sends) without waking the provider; `incomplete`/`unknown` fall through to the existing resume behavior (fail-open — a genuinely interrupted turn is never stranded). Codex reports `unknown` for now.

8. **Silent local-provider stall watchdog**:
   - After a Codex `turn/start` request is accepted, start a local first-byte watchdog. Reset it whenever a visible delta, assistant message, or completed non-command activity arrives.
   - Pause the watchdog while a command activity is `in_progress`, because long local commands can legitimately run without producing additional stream output.
   - If the watchdog fires before visible output or a terminal event, emit `Codex stalled without emitting stream output.` and classify it as recoverable `resume-session`.
   - If visible output happened and the stream later goes quiet outside an in-progress command, emit `Codex stalled after emitting stream output.` through the same recoverable path.

8A. **Short network outage classification**:
   - Keep the transport fix in the shared provider error classifier rather than adding provider-specific retry code. Match the CLI's explicit connection-refused wording (`unable to connect to api`, `connectionrefused`, and the spaced/`ECONNREFUSED` variants) as a transient stream failure.
   - Preserve the existing session-id guard and renderer retry budget. A connection error without a native session cannot be resumed safely and remains a normal start failure; a live session uses the same `resume-session` / native-checkpoint escape hatch as other recoverable stream failures.

8B. **Unclassified TLS code and relay 503 (2026-09-10)**:
   - The CLI phrase table has two certificate shapes. Colon form (`Unable to connect to API: SSL certificate …`, `: Self-signed certificate detected`) is a CLI-classified permanent configuration error and stays excluded by `isPermanentConnectError`. Parenthesised form (`Unable to connect to API (${code})`) passes through a raw Bun TLS code the CLI could not classify; `UNKNOWN_CERTIFICATE_VERIFICATION_ERROR` is Bun's fallback code and shows up as a one-off handshake wobble on relay links (server.log `apiErrorStatus: null`, same node healthy minutes before and after).
   - Exempt only that one code from the permanent-certificate exclusion and list it explicitly in `recoverableErrorPatterns`. Do not exempt every parenthesised TLS code — `CERT_HAS_EXPIRED` and friends are genuine configuration errors.
   - Pin the relay's own text `no accounts are currently available` in the pattern list. It already resumes today through the CLI's generic >=500 suffix `server-side issue, usually temporary`; the explicit entry keeps the Codex path and any future CLI wording change covered without depending on that suffix.

9. **Renderer/window lifetime cleanup**:
   - Electron main owns stream subscription cleanup by `BrowserWindow` / `WebContents` lifetime.
   - Cleanup runs on `close`, `closed`, `webContents.destroyed`, and `render-process-gone`, so provider stream events stop before they can keep sending into a destroyed renderer.
   - `sendChatStreamEventSafely()` checks both `isDestroyed()` and `isCrashed()` before forwarding events.

10. **Interrupted-session resume pacing**:
   - Startup recovery resumes interrupted sessions in small batches instead of starting every provider run at once.
   - This reduces simultaneous stream events, React updates, and queued persistence writes after a crash/reopen.

11. **i18n**: add three keys in `shared/i18n.ts`:
   - `streamRecoveryReconnecting(attempt, max)` → finite retries: `正在重连… ${n}/${max}` / `Reconnecting… ${n}/${max}`; unlimited retries: `正在重连… ${n}/无限` / `Reconnecting… ${n}/unlimited`.
   - `streamRecoveryResumed` → `已恢复` / `Resumed`
   - `streamRecoveryFailed` → `重连失败` / `Reconnect failed`

### 2026-09-06 completed-command label repair

`getStreamingLabel` selects active work from the current user turn using the existing structured-data parser. Explicit terminal command/activity states are excluded; active work survives later assistant progress notes. Plain assistant text supersedes only the status-less legacy fallback. Agent snapshots and question payloads retain their distinct lifecycle semantics. Add focused label tests and align the existing light/dark command-group regression with completed-command behavior.

## Testing

### 2026-09-06 native retry noise repair

Reuse the existing local disconnect stats emitter for Codex `willRetry: true` notifications instead of `sink.onLog`. Do not mark raw retry errors as placeholder-only assistant content, because that would incorrectly bypass the configured retry budget. Share the emitter's per-run statistical deduplication with native placeholder diagnostics, but re-emit the control signal when real output has occurred since the previous reconnect. In `App.tsx`, a local disconnect stats event enters an idempotent `native-reconnecting` state before honoring `alreadyRecorded`. Native feedback has no attempt denominator; IDE-scheduled resume retains the configured attempt label. Real output uses the existing resumed transition, while `willRetry: false` keeps the final diagnostic path. Extend only the two observed fixed upstream phrases in the shared, session-guarded classifier.

### 2026-12-05 never-drop-original-session invariant

- `resolveRecoverySessionAction()` in `src/stream-recovery.ts` is the single gate inside `recoverLiveStream`:
  - `forkedSessionId` present → `'use-forked'` (lossless native fork, 100% context preserved).
  - Otherwise, if `hasResumableSessionId` is true → `'resume-existing'` (never clear `sessionId`, never fall back to `buildSeededChatPromptForCard`).
  - Only when `hasResumableSessionId` is false (no original session exists yet) may recovery enter `'start-fresh'`.
- `isSessionIndependentUpstreamFailure()` includes `stalled without emitting stream output`, and `resolveNextFailedResumeSessionAttempt()` keeps the attempt counter at `1` for any session-independent upstream failure regardless of `madeMeaningfulProgress`, preventing sustained upstream 503/timeouts from cloning large session files every 4 minutes.
- `manuallyRecoverStream` and automatic `onError` recovery no longer pass `clearSessionId: true`. `resolveManualRecoveryPlan` keeps Gemini in `'resume-in-place'` whenever a session exists.
- Relay 403 session-blocked errors (`isRelaySessionBlockedMessage`) return `{}` in `classifyProviderStreamErrorRecovery` and do not schedule fallback retries, leaving the original `sessionId` intact so switching relays preserves full context.

### Tier 1 (logic) — red-first

Native retry notifications must preserve an existing IDE `reconnecting` state. Its attempt label describes an already scheduled IDE resume and is also the monotonic counter for placeholder-only retries; replacing it with `native-reconnecting` would reset the next visible attempt to 1. Only an initial native retry, or a new native disconnect after resumed output, enters the count-free state.

Unit test `src/stream-recovery-feedback.ts`:
- Transition to `reconnecting` increments attempt count.
- `resumed` only emits when previous was `reconnecting` or `native-reconnecting` (no false positives on fresh streams).
- `failed` overrides `reconnecting`.
- `shouldClearRecoveryStatusOnStreamIdle` preserves `failed` but clears others.
- `shouldFallbackToFreshSessionAfterResumeLoop` triggers for any recoverable repeated `resume-session` failure at the configured threshold, including ordinary stall errors where `transientOnly` is false.
- The legacy transient-only wrapper retains its narrower contract for callers/tests that explicitly need placeholder semantics.
- Recovery-turn selection rejects ambiguous/empty-continuation shapes and accepts a latest user message followed only by messages owned by the current stream.
- Runtime recovery proves that the second ordinary resume failure requests a native fork and sends the unfinished turn against the forked session; a null fork response still reaches seeded replay.
- `buildSeededChatPrompt` skips placeholder reconnect messages when replaying a fresh-session recovery prompt.
- `buildSeededChatPrompt` keeps long user-authored historical prompts intact while still bounding noisy replay content such as structured tool output.
- Codex app-server JSON-RPC-error-only and stderr-only placeholder diagnostics produce recoverable failure text, stay out of user-visible errors, and record one disconnect stat.
- Codex app-server silent stalls produce a recoverable resume-session error instead of timing out forever.
- Codex active resumed threads start a blank follow-up turn, matching the idle resumed-thread path.

Register the new file in `tests/index.test.ts`.

### Tier 2 (UI) — theme check

Add/extend a `tests/theme-check.spec.ts` snapshot for `StreamingIndicator` with recovery status (optional — the indicator reuses existing `streaming-*` tokens, so if time presses the existing coverage is sufficient).

## Risk

- Low. No schema or persistence change. No new dependencies. Feature is additive and renders only while streaming.
- Pitfall #60 alignment: we deliberately tie the `resumed` transition to the *same* predicate (`shouldResetStreamRecoveryAttemptsForText` / `shouldResetStreamRecoveryAttemptsForActivity`) that governs retry-budget reset, so placeholder reconnect deltas cannot flip the bubble to `resumed`.

## 2026-10-16 fallback retry design

- `fallback-retry.ts` owns the pure backoff schedule and consecutive-error normalization helpers; the schedule is 5, 10, 15, 20, 25, then 30 minutes and remains in renderer memory only.
- `stream-recovery.ts` `getRecoverableStreamRetryDelayMs` owns the delay between recoverable (in-run) retries: 250 ms steps up to 1.5 s for the first six consecutive failures, then doubling up to a 5-minute cap. The streak resets on real progress. Added 2026-11-16 after an unlimited-retry card issued 639 attempts in 2.5 hours during a relay outage (AGENTS.md Known Pitfalls #427).
- `ChatCard` schedules fallback recovery through the existing manual-recovery path after a final error, while user stops, new sends, normal completion, and native-completed checks cancel/reset the pending timer.
- Recovery banners use the existing localized stream-recovery copy and include the next retry time/attempt; no error path opens Settings or Routing automatically.
- `workflow-failure-wake.ts` derives a single parent-card wake-up from workflow counts, deferring while the parent is streaming and deduplicating by workflow identity.
- Persisted state and schemas remain backward-compatible: the new workflow count payload is optional and is not stored as a new recovery persistence field.

## 2026-12-15 Responses 请求体

仅 Responses 及其 compact 的 POST 默认上限升至 128 MiB。保留显式上限、其他路径的 32 MiB 和续写增长保护。Responses 重试无需修改输入，复用原始字节，避免多次深拷贝与重新编码。服务端和卡片共用超限判定，优先级高于重连占位信号。

## 2026-12-17 缺失的 Codex 原生记录

以 app-server 的 `thread/resume` 结果为准，不在每次请求前遍历多年目录，不把孤立的文件读取错误当成丢档。确认缺失时在分配新线程前返回 `replay-history` 和失败的会话号，桌面与网页共用同一流事件。此时没有发出模型请求，不是网络断流。

卡片核对流、会话及停止状态后，复用丢档时的换模型重放预算和附件去重规则。只把可归属本次的追问作为最新输入，其余按空继续处理。重放只发一次，不再携带死号；没有任务、压缩或重复失败时停止，不做延迟重试。不动其他供应商的原生记录，不向普通续聊附加备份历史。

## 2026-12-18 快速恢复

服务端与渲染端共享传输错误判据，连续网关断流不进入原生分叉。单卡手动重连先撤销尚未执行的自动恢复，并在异步停止后核对流归属。启动恢复跳过已接手的卡片。
只有 thread/resume 明确表示同一线程仍被占用时，才在同一个 app-server 内有限退避，等候覆盖旧进程中断宽限；这时尚未发送 turn/start。不能把写锁占用当成断流，否则空继续可能替换原始追问。持续冲突保留会话供手动处理。

### Codex 历史会话的临时线路失效（2026-12-20）

从历史打开或原卡继续时仍先按原号调用 `thread/resume`。Codex 0.177.3 将历史绑定到原 provider，不能靠 resume 参数覆盖。仅在 app-server 明确报 provider 不再配置且名称精确等于 IDE 自有的 `chill_vibe_switch` 时，用同一组线程参数（原号、工作目录、模型、权限和指令）调用 `thread/fork`，沿用当前路由。不匹配的错误交还原错误处理；不把线路失效送去丢档重放。

换号的提交点是分叉成功返回非空、不同于原号的线程 ID，而不是收到启动通知或压缩开始。确认后的新号通过既有 `session` 事件绑定卡片和上下文占用，旧号占用不移给新号；旧记录不改写。其后按请求分支：

- 普通续聊在选定线程提交本轮输入；分叉路径不在原号先发一轮。
- 用户手动 `/compact` 与渲染端以 `origin: 'auto-compact'` 发出的发送前压缩，在 app-server 侧共用同一原生入口：先取得线程，再向该号发 `thread/compact/start`，不发 `turn/start`。原号可恢复就原地压；只有上述缺失线路走分叉。压缩没有可用原生线程时不新建空会话。
- 自动压缩先把用户原消息及附件放回队首，压缩结束或失败后由现有队列重读卡片再发送。已绑定新号就续新号，未成功换号则保留原号，交由普通消息的续接流程处理；不因压缩失败重压，也不回滚已确认的分叉。手动压缩不会生成这条自动续发的消息。是否压成仍由压缩终态判定，不能由新号推断。

已有普通续聊的真实 CLI 回环和协议夹具，覆盖范围见 [tasks.md](tasks.md)；两条压缩路径的换号边界不以该续聊探针代验。

## 2026-12-22 Claude 连续请求被拒后的原生续传

仅在原地续传的第二次预算内重试传递一次性检查意图。服务端只接受空续传，查验 Claude 原生末尾至少两个连续 400、其间只有 SDK 续传与白名单记账项。只在新副本去掉失败尾巴，接着通过正常 -r 发一次继续；不修改原档，不依据中转站名称或账户提示猜测。原生 init 才确认新号。遇到新活动、未完成子代理、无法证明边界或复制失败不切号。保留现有 429/503 和特定损坏历史修复规则。

即使没有活跃子代理，后台工作未完成时也不换号。终态缺少错误详情时保留本轮 CLI 合成诊断，真实终态详情和正常中止优先。

2026-12-22：退出保存超时后，空继续与旧写者可能重叠超过停止宽限。仅无正文、无附件的续聊将同号写锁等待放宽到 90 秒，按实际耗时截止，超过常规宽限降低频率。普通追问保持原预算。


## 2026-12-30 ????

????????????? ChatManager ??????????????????????????????????????????

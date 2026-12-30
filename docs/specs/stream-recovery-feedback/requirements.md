# Stream Recovery Feedback — Requirements

## Context

When a streaming chat reply is interrupted and the recoverable-retry loop kicks in, the current UI shows nothing to the user. The assistant bubble goes quiet for several seconds, or fails silently after the configured retry budget is exhausted. Users cannot tell whether the app is hung, reconnecting, or permanently failed.

Related pitfalls (AGENTS.md):
- **#22** — some Claude streams end without `message_stop`, triggering a recoverable retry.
- **#60** — placeholder deltas like `Reconnecting... n/5` must not reset the retry budget.
- **#91** - Codex can emit only reconnect placeholders before exit; treat as recoverable but not against retry budget.
- **#109** - Codex native reconnect placeholders can arrive on stderr, JSON-RPC stdout events, and JSON-RPC error responses.

## User-facing goal

When a chat card's stream enters recovery, the user sees a short status line **inside the streaming assistant bubble** — not a toast, not a global banner.

## Functional requirements

Codex can be actively generating tool arguments while the CLI emits no visible text. Follow
[the Codex silence policy](../codex-silence/requirements.md) for diagnostics, the temporary
waiting indicator and the live-session retry. Waiting alone never counts as a disconnect or recovery.

1. **Reconnecting state** — When `onError` receives a recoverable error and a retry is scheduled, the card's streaming indicator must show `正在重连… n/{max}` (or English equivalent) with the current retry attempt count and the configured retry budget; when retries are unlimited, use an explicit unlimited label instead of a misleading fixed denominator.
2. **Resumed state** — When real assistant output resumes (i.e. the next `onData` event passes `shouldResetStreamRecoveryAttemptsForText` / `shouldResetStreamRecoveryAttemptsForActivity`), the status line briefly shows `已恢复` (~2s) then disappears so the normal streaming indicator resumes. Internal reasoning alone is not recovery success and must not reset the finite retry budget.
3. **Failed state** — When the configured retry budget is exhausted, or an unrecoverable final error arrives, the status line shows `重连失败` and stays until the card leaves streaming status. The existing error-message append in the transcript is still written.
4. **Dead resumed-session escape hatch** — If the same provider session repeatedly fails to complete after resume — including placeholder-only `Reconnecting... n/5` loops and turns that emit only internal reasoning before the local stall watchdog fires — Chill Vibe must stop retrying the poisoned tip. Before using the budgeted visible-transcript replay, it must copy the provider's native session at the last stable boundary immediately before the current user turn, resume the new native session, and replay only that unfinished turn. Completed native history, tool context, and hidden provider context must survive. **手动续传** uses the same native-checkpoint-first path. Visible-transcript seeding remains only the graceful fallback when no conservative native checkpoint can be produced.
5. **No extra persistence** — Recovery state is per-session in-memory only. It resets on app restart.
6. **No toast, no global alert** — Per user decision, feedback lives inside the assistant bubble area only.
7. **User retry budget honored** - The in-app chat recovery loop must use the same `resilientProxyMaxRetries` setting shown in Settings -> Routing -> Auto-retry. `-1` means unlimited recoverable retries instead of silently falling back to the hard-coded default.
8. **Runtime proxy settings are live** - Changes to stall timeout, first-byte timeout, and max retries must be synced to the Electron backend/proxy runtime immediately; otherwise long chats keep using stale retry behavior until a restart.
9. **Stats reflect local reconnects** - When Codex emits native `Reconnecting... n/5` placeholders before a recoverable local-stream retry, whether as JSON-RPC stdout events, JSON-RPC error responses, or stderr diagnostics, Settings -> Routing -> Auto-retry stats must count a disconnect immediately, and automated recovery attempts must not inflate the request count.
10. **Native placeholders stay out of chat text** - Codex native `Reconnecting... n/5` placeholder deltas, completed assistant-message items, JSON-RPC error messages, or stderr diagnostics are control signals only; they must not be persisted or rendered as normal assistant content/error text.
11. **Capacity errors keep resuming** - If a provider reports that the selected model is at capacity after a live session id exists, treat it as recoverable and continue via session resume instead of surfacing a final hard error.
12. **Silent local-provider stalls recover** - If a Codex app-server turn starts but no user-visible stream output or terminal event arrives within the local provider first-byte timeout, emit a recoverable `resume-session` error so the card shows reconnecting instead of staying on `Thinking` forever.
13. **Encrypted payload verification failures recover** - If a live provider session reports `invalid_encrypted_content` / "Encrypted content could not be decrypted or parsed", treat it as a transient stream failure and resume the unfinished turn instead of ending the card with a permanent error bubble.
14. **Active resumed threads continue** - If Codex `thread/resume` returns an already-active thread for a recovered card, still start a follow-up blank turn. A resumed active thread with no follow-up turn must not leave the renderer waiting for a terminal event that can never arrive.
15. **Codex native completion is authoritative** — Before auto-resuming a recoverable Codex stream, inspect the matching native rollout. If its latest root task already has `task_complete`, settle the card locally instead of injecting `Please continue.` and inventing extra work; incomplete or unreadable rollouts keep the existing fail-open resume behavior.
16. **Codex open work stays bounded** — In-progress Codex commands and active sub-agents may use the long absolute timeout, but they must never disable all watchdogs. The same hard cap must cover both paths, and a timeout must first check whether the native rollout already completed.
17. **Packaged completion parity** — The packaged Electron IPC bridge must return the same Claude/Codex native completion result as the web route. It must never discard a valid Codex `task_complete` result as `unknown`, because that re-enables ghost continuation in the shipped app even when browser tests pass.
18. **Transient connection-refused recovery** — Provider errors that explicitly report a short-lived API connection failure (for example `API Error: Unable to connect to API (ConnectionRefused)`) must enter the existing bounded `resume-session` loop when a live provider session is available. They must not be surfaced as an immediate permanent error bubble.

19. **Transient TLS-code and relay-503 recovery** — The Bun fallback TLS code `API Error: Unable to connect to API (UNKNOWN_CERTIFICATE_VERIFICATION_ERROR)` and the relay pool-exhaustion text `503 No accounts are currently available` must enter the same bounded `resume-session` loop when a live provider session exists. CLI-classified certificate failures (`Unable to connect to API: SSL certificate …`, `: Self-signed certificate detected`) stay permanent.
### 2026-09-06 running-label correctness

The streaming indicator must not describe completed, failed, or declined commands as still running. Explicitly active commands retain their label even if a later assistant progress note arrives. Legacy activities without status may provide a fallback only until newer assistant text supersedes them. Interpret snapshot activities (agents and questions) using their own lifecycle semantics, not their top-level serialization status. No layout, theme, or persistence change is needed.

### 2026-09-06 Codex native retry feedback

- Codex `error` notifications with `willRetry: true` are intermediate recovery signals, not transcript log entries or terminal failures. Show the existing in-bubble reconnect status without appending raw upstream errors for every attempt.
- Native CLI reconnect status has no attempt denominator: its retry budget is not the IDE resume budget. A later disconnect after real output must show reconnecting again even though the per-run statistical disconnect remains deduplicated.
- Count one local disconnect per provider run even when both native retry errors and reconnect placeholders describe it. Backend-recorded events must not be recorded again by the renderer.
- Real output after a native retry must continue in the same stream and transition the indicator to resumed; only the actual terminal event completes or fails the turn. Preserve the final diagnostic and existing recovery budget.
- The explicit upstream phrases `Our servers are currently overloaded` and `Upstream stream ended without a terminal event` may resume only with a live session and the existing bounded recovery path. Authentication, routing configuration, and generic error strings remain outside this extension.

### 2026-10-16 fallback retry — no permanent error stop

- A final error (retry budget exhausted, unrecoverable error, start failure, local CLI unavailable) must not be a dead end. Chill Vibe schedules a fallback auto-recovery through the manual-recovery path: first after 5 minutes, +5 minutes after each further failure, capped at 30 minutes, unlimited attempts. The failed banner shows the next retry time and attempt number.
- A user stop never schedules a fallback retry. A new user message, a normally completed turn, or a native-completed check cancels it and resets the backoff; manual recovery cancels only the pending timer.
- Errors never auto-open the Settings or Routing page.
- Consecutive identical error messages (separated only by run-duration rows or empty bubbles) are not appended again; once the session completes a turn normally, legacy consecutive duplicates are stripped from the transcript.
- Fallback state is in-memory only and does not survive restart.
- 2026-11-26: manual recovery and the fallback retry must not throw away a provider session that has no lossless fork (Gemini). They resume that session in place (`--resume`, empty prompt → `请继续。`) so everything the model already read stays in context.
- 2026-12-05 (**Never discard an existing native session**): stream recovery (automatic retries, manual reconnect, and delayed fallback retries) must **never** clear an existing resumable `sessionId` and degrade it to a truncated seeded-transcript cold start. When a lossless native checkpoint fork succeeds, recovery may switch to the forked native session (preserving 100% of prior native context); when a fork is unavailable or returns `null`, recovery must stay on the original `sessionId` in place (`--resume`). Pre-first-byte stalls (`stalled without emitting stream output`) and session-independent upstream transport failures (5xx, 429, malformed 200, connection drops) must not escalate into repeated checkpoint forks. Relay 403 session-blocked errors stay terminal without clearing the session so the user can switch relays and keep the full session or start a new session explicitly.
- 2026-12-08 (**Fallback retry is configurable, default on**): Settings → Routing → Auto-retry exposes a `fallbackRetryEnabled` switch (「失败后自动重试」). When off, a final error stops at the failed banner with manual recovery only — no fallback timer is scheduled. Older profiles without the field default to on, preserving the historical behavior.
- 2026-12-09 (**Model safeguard refusals stay terminal and never auto-retry**): Anthropic / Claude CLI safeguard refusals (`safeguards flagged this message`, `can't help with this. Start a new session to continue`, `Output blocked by content filtering policy`) must remain strictly non-recoverable, evict the pooled keepalive process holding the refused turn, and never enter the delayed fallback retry loop. It must preserve the card's existing session and transcript so the user can rephrase, switch models, or start a new session deliberately instead of auto-hammering the flagged conversation every 5–30 minutes.

## Non-goals

- General recovery retry transport logic (already exists in `resilient-proxy.ts` and `App.tsx:onError`), except for the dead resumed-session escape hatch above.
- `InterruptedSessionEntry` restore menu (already exists on startup).
- Global notification / toast infrastructure.

## Theme / UI

Must render correctly in both light and dark themes. Reuse existing `streaming-indicator` layout and token colors.

## 2026-12-15 多媒体会话

- Codex 的长音频、图片等历史超过 32 MiB 时，常规请求和压缩请求仍须完整送达；不得删改历史或自动换会话。
- 明确的 HTTP 413 不能靠重发恢复。保留报错和手动操作，禁止应用自动续传及延迟重发；网络中断仍可恢复。

## 2026-12-17 Codex 空会话

- 首轮刚开始便停止，可能只拿到线程号，没有写出可续的历史。切回 Codex 后的空发送、追问、手动和自动续传都必须带上原任务和图片，不能只发「继续」或反复新建空线程。
- 仅当 Codex 明确确认该线程的记录为空或缺失时，才允许从卡片恢复一次。有效原生会话照常续聊；权限、网络和未知读错不算丢失。不得破坏其他模型的返程会话。
- 无可重放上下文、压缩命令、用户已停止或旧流已被替代时，不得暗中启动新任务。没有恢复成功前不声称已经恢复。

## 2026-12-18 连续断流和快速恢复

- Codex 明确的 EOF、可重试网关断流按原生会话续传，沿用重试预算、退避及停止语义。仅有断流前缀、配置或鉴权错误不新增快速重试。
- 恢复时旧写入者还没释放线程，短暂等待后重试获取同一线程。不得重复提交任务、丢掉本次输入、清空或复制会话。持续占用有截止时间，期间可停止。启动批次和单卡重连均防连点。

## 2026-12-20 Codex 历史会话的 IDE 临时线路失效（v0.22.38）

- 先用原会话号续接。只有 Codex 明确报原记录使用的 IDE 自有临时线路 `chill_vibe_switch` 已不再配置，才允许按当前线路原生分叉，保留旧记录和原生上下文。名称相似或用户自设的线路、普通配置错误和断流都不触发此迁移，也不得把线路失效当成丢档而截断重放。
- 普通续聊在新号确认后绑定卡片，本轮输入只交给新线程一次。自动发送前压缩和用户手动 `/compact` 同样先续原号；只有命中上述条件并成功分叉才可换号。压缩本身不换号、不补发普通回合；原记录实际丢失时也不能靠开空线程压缩。
- 分叉失败不得换号。若分叉已确认、但之后压缩失败，不回滚到旧号，也不把换号当成压缩成功。自动压缩保留排队的原消息，压缩结束或失败后按队列正常发送；手动压缩按原有流程反馈结果，不替用户发新消息。

## 2026-12-22 Claude 连续请求被拒后的原生续传

Claude 可恢复 400 连续失败时，先原号续一次；仍失败且原生记录证实连续拒绝，允许在当前进度处无损换号一次，不回滚到用户提问前。保留压缩摘要、工具结果、用户输入和原档。CLI 合成的 API 错误不算回答，终态仍须报告。遵守关闭重试、次数、退避、停止和后台任务保护。

重启空继续遇到同线程暂时占用时，在原线程等候，可停止；不清历史、不重发回合。


## 2026-12-30 ????

?????????????????????????????????????????????????

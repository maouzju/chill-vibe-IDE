# Stream Recovery Feedback — Tasks

## Slice 1 — pure transition helpers (red → green)

1. Create `tests/stream-recovery-feedback.test.ts` with failing cases for:
   - `computeRecoveryStatusAfterRetryScheduled` produces `{ kind: 'reconnecting', attempt: retryCount + 1, max }`.
   - `computeRecoveryStatusAfterSuccess` returns `{ kind: 'resumed' }` only when previous was `reconnecting`; returns previous otherwise.
   - `computeRecoveryStatusAfterFinalFailure` returns `{ kind: 'failed' }`.
   - `shouldClearRecoveryStatusOnStreamIdle` returns false for `failed`, true for others / undefined.
2. Register the new test in `tests/index.test.ts`.
3. Run — confirm red.
4. Create `src/stream-recovery-feedback.ts` with the helpers.
5. Run — confirm green.

## Slice 2 — i18n

6. Add `streamRecoveryReconnecting`, `streamRecoveryResumed`, `streamRecoveryFailed` to the `LocaleText` type and both zh-CN and en-US dictionaries in `shared/i18n.ts`.

## Slice 3 — UI wiring

7. Update `StreamingIndicator` in `src/components/MessageBubble.tsx` to accept `recoveryStatus` prop and render the localized label when present.
8. Thread `recoveryStatus` from `ChatCardView` → `ChatTranscript` → `StreamingIndicator`.

## Slice 4 — App.tsx state management

9. Add `recoveryStatuses` state in `App.tsx`.
10. Dispatch on:
    - `onError` recoverable branch → `reconnecting`.
    - `onError` final failure (including retry budget exhaustion) → `failed`.
    - `onData` when a reset predicate returns true for the card → `resumed` + schedule 2s timer to clear.
    - Card transitions from `streaming` → non-streaming: clear via `shouldClearRecoveryStatusOnStreamIdle`.
11. Pass `recoveryStatus={recoveryStatuses.get(card.id)}` to each `ChatCardView`.

## Slice 5 - Codex native placeholder handling

12. Treat stderr-only and JSON-RPC-error-only Codex native `Reconnecting... n/5` diagnostics as recovery control signals.
13. Keep those diagnostics out of final user-visible error text and record one local reconnect disconnect stat.
14. Add focused provider tests for stderr-only and JSON-RPC-error-only placeholder suppression and stats.

## Slice 6 - active resume and silent-stall recovery

15. Add focused provider tests showing an `active` Codex `thread/resume` still receives a follow-up blank `turn/start`.
16. Implement the active-resume continuation path so recovered cards cannot remain on `Thinking` with no terminal event.
17. Add focused provider tests for a local Codex stream that accepts `turn/start` but emits no visible output or terminal event before the first-byte timeout.
18. Implement the local stream stall watchdog and classify the timeout as recoverable `resume-session`, pausing it while command activity is in progress.

## Slice 6A - dead non-transient resume escape hatch

19. Add a red-first helper test proving two consecutive ordinary `resume-session` stall failures switch to fresh-session recovery even when `transientOnly` is false.
20. Count all failed session-resume turns in `App.tsx`, clear the count only after terminal cleanup/new user control flow, and route the threshold hit through the shared recovery entry used by **手动续传**.

## Slice 6B - lossless native-checkpoint recovery

21. Add red-first tests for conservative current-turn selection and a runtime recovery that forks before the failed user turn, keeps the native context, and replays only that turn.
22. Reuse `forkProviderSession` from the lossless-fork flow in automatic recovery and **手动续传**.
23. Keep seeded transcript replay only when native fork creation is unavailable or the current turn cannot be mapped safely.

## Slice 7 - verification

24. Run the focused unit/runtime recovery tests and confirm green.
25. Run `pnpm test:quality` (narrow scope).
26. Restart the active runtime (Electron via `pnpm dev:restart`).
27. Update handoff notes.

## Slice 8 - 2026-07-28 overnight stale Codex stream

28. Reproduce the field chain: native rollout completed, renderer card remained streaming, restart injected `Please continue.`.
29. Add Codex rollout-tail completion classification and use it before automatic resume.
30. Bound silent Codex commands and sub-agent waits with the shared absolute hard cap.
31. Add red→green provider and browser regressions for missing terminal events and stale-stream send-now recovery.

## Slice 9 - 2026-07-28 packaged bridge and compact queue deadlock

32. Add a red desktop-backend test proving packaged Codex `task_complete` is not discarded as `unknown`.
33. Remove the Claude-only Electron bridge guard and prove the desktop path returns `completed`.
34. Add a red browser test for `/compact` → deferred follow-up → **Send now** with no old-stream `done`.
35. Preserve ordinary compact waiting, but let explicit interrupt escape the compact boundary and locally settle impossible streaming-without-streamId states.

## Slice 10 - transient API connection refusal

36. Add a red-first provider recovery test for `API Error: Unable to connect to API (ConnectionRefused)` (plus the common spaced/`ECONNREFUSED` spellings) with a live session.
37. Classify those explicit short-lived connection failures as bounded `resume-session` errors while keeping the no-session guard.
38. Run the focused provider recovery tests and `pnpm test:quality`; package the verified bug fix and restart the active runtime.

## Slice 11 - completed command label (2026-09-06)

- [x] Reproduce completed command and legacy-command-plus-reply labels with failing tests.
- [x] Exclude terminal work while preserving explicitly active concurrent work and snapshot-specific lifecycles.
- [x] Verify current-turn boundaries, light/dark command-group rendering, and package alongside the child-completion repair.

Verification: `tests/message-local-link.test.ts` passed 25/25 after red-first coverage; the file-scoped `streaming structured command groups` Playwright case passed in both themes with unchanged snapshots. Default `pnpm test:theme` was blocked by another project's 5173 listener, so verification used a temporary derived repo config on port 5196. Quality passed; Windows handoff shares `dist/release-20260906-224336/` with the child-completion fix. This scoped repair extends the existing SPEC rather than creating a new feature SPEC.

## Slice 12 - Codex native retry noise (2026-09-06)

- [x] Red-first provider regressions: five retry notifications append no logs, emit one backend-recorded disconnect, and retain the final diagnostic; recovery may continue output and complete normally.
- [x] Red-first fixed-phrase classification with live-session and permanent-error guards.
- [x] Red-first renderer regression: backend-recorded stats show reconnecting without starting another request or duplicating stats, then real output resumes.
- [x] Replace intermediate raw log emission with the existing stats signal and wire that signal to existing recovery feedback.
- [x] Separate native reconnect feedback from the IDE retry denominator and re-arm feedback after real output without duplicating the per-run disconnect count.
- [x] Preserve an existing IDE resume counter across native retry notifications; red-first `scheduled -> native -> scheduled` coverage proves unlimited placeholder-only attempts advance from 1 to 2.
- [x] Verify focused provider, classifier, and renderer coverage, then share integrated quality/package evidence in the parent handoff.

Integrated verification (2026-09-06): 126 focused classifier/parser/renderer/helper Node tests plus 25 Codex provider cases passed. All 21 targeted browser recovery/theme cases passed on isolated port 5198; `pnpm test:quality` passed. Six new snapshots were reviewed, preserving actual failures and valid agent results. `pnpm test:theme` could not own 5173 because another project uses it; no user process was stopped. `pnpm electron:build` produced `dist/release-20260906-232949/Chill Vibe-0.20.15-win.zip` plus `win-unpacked/Chill Vibe.exe`. The existing packaged user instance remains running, so the fix takes effect when switching to the new build. This is a focused extension of the existing SPEC, not a new feature or a claim to fix remote service capacity.

Node verification: the initial five-case proving run failed four cases (5 raw retry logs instead of 0, and both screenshot phrases classified as non-recoverable), then passed 5/5. The additional native-label/second-disconnect red tests failed before their implementation, then passed. Final focused checks passed 77/77 helper/classifier/MessageBubble tests and 19/19 Codex reconnect/provider tests, including backend record-count verification and final finite-budget recovery. Renderer red was confirmed on the isolated port 5198 because the reconnect element was missing; integrated green/theme/quality/package verification is tracked by the parent handoff.


## Slice 13 - unclassified TLS code and relay 503 (2026-09-10)

- [x] Red-first classifier coverage: `UNKNOWN_CERTIFICATE_VERIFICATION_ERROR` with a live session resumes, without a session stays a start failure, and the four CLI-classified certificate phrasings stay permanent.
- [x] Red-first classifier coverage: `503 No accounts are currently available` resumes both with and without the CLI >=500 suffix, and stays non-resumable without a session.
- [x] Exempt the single Bun fallback code from the permanent-certificate exclusion and pin both literal substrings in `recoverableErrorPatterns`.
- [x] Run the focused provider recovery tests and `pnpm test:quality`; package the verified bug fix.

2026-09-11 续接验证：接手时本切片的代码与测试已在工作区，未重写生产逻辑。把当前测试放到隔离副本，对照 `HEAD` 分类器得到预期的 2 项失败（未知证书码、无 CLI 后缀的 503）；当前分类器与续传策略/反馈测试共 86 项通过。证据位于 `dist/tls-recovery-proof-20260911/`。整库 `pnpm test:quality` 的 lint 通过，但另一个尚未完成的停止会话切片在 `server/index.ts:936` 读取不存在的 `ChatStreamStopResult.interrupted`，导致类型检查失败；本次不修改该切片，改在仅包含本修复的隔离候选上验证和打包。沿用现有 `stream-recovery-feedback` SPEC 与 AGENTS.md 的窄范围恢复规则，不另建功能 SPEC。

交付确认：修复已独立提交为 `5d26578`；在该提交的干净隔离候选上，86 项定向测试与 `pnpm test:quality` 全通过，`pnpm electron:build` 成功。产物已移回主仓库 `dist/release-20260911-155631/Chill Vibe-0.20.19-win.zip`，免解压入口为同目录 `win-unpacked/Chill Vibe.exe`。从包内 `app.asar` 提取分类器确认与已验证编译产物逐字节相同，并实际断言未知 TLS 错误进入续传、无 session 与证书过期仍不续传；ZIP 顶层仅有 `Chill Vibe IDE`。当前用户运行的是 `release-20260910-133457` 发布包，按规则未关闭或重启，修复需切换新包后生效。此次只交付窄范围修复，不包含其他未完成改动，也未发布 GitHub Release。

## Slice 14 - fallback retry and workflow failure wake (2026-10-16)

- [x] Red-first coverage for 5-minute linear backoff capped at 30 minutes and duplicate error normalization.
- [x] Red-first coverage for final-error fallback scheduling, cancellation on user stop/new send/completion, and in-memory reset.
- [x] Red-first coverage for workflow failure majority wake-up, streaming defer, and per-workflow deduplication.
- [x] Add localized retry scheduling copy and keep Settings/Routing closed on final errors.
- [x] Register `fallback-retry.test.ts` and `workflow-failure-wake.test.ts` in the manifest.
- [x] Verify focused Node coverage and the affected recovery/reasoning Playwright specs before release gating.

Verification record (2026-10-16): `pnpm test` passed 3245 tests with 2 skipped; focused provider/recovery/reasoning coverage passed. Full release verification remains the release-pipeline gate.

## Slice 13 - Claude upstream previously-rejected 400 (2026-11-11)

- [x] Add red-first coverage for previously rejected by the upstream provider 400 responses.
- [x] Classify only this fixed 400 phrase as bounded `resume-session`; discard the pooled Claude process before retrying, then create a fresh Claude session and replay only the current user turn.
- [x] Cap fresh-session recovery at one automatic retry per card; if the new session is rejected too, surface the final error instead of looping.
- [x] Run focused recovery tests, quality checks, package the Windows build, and start the isolated verified runtime.
- [x] Claude 的 previously-rejected 400 恢复改走一次性进程；避免 2.1.3xx 的 keepalive stdin 会话继续复用被拒请求形状。

## Recoverable retry backoff (2026-11-16)

- [x] Red-first: `tests/stream-recovery.test.ts` asserts the fast window, the doubling ramp, the 5-minute cap, and a bounded attempt count across a 2.5-hour outage.
- [x] `getRecoverableStreamRetryDelayMs` replaces the inline 1.5 s-capped delay in `src/App.tsx`.

## Proxy zombie retries (2026-11-19)

- [x] Red-first: `tests/resilient-proxy.test.ts` proves the proxy keeps hitting the upstream after the client left (messages / responses / chat completions), regenerates a completed reply with nobody listening, and leaves a stalled stream running while it retries.
- [x] `watchClientDisconnect` + `ClientGoneError`: one abort signal per request for the upstream fetch, the backoff wait, and the Responses tail poll; `relaySseStream` cancels a stream it did not drain.
- [x] Network-layer failures are labelled `network_<code>` in the disconnect stats instead of `unknown`.
- [x] Run the focused proxy tests and `pnpm test:quality`; package the verified bug fix.

## 2026-12-15 多媒体会话

- [x] 隔离 Codex 0.177.3 + 44 段合成 WAV：旧版 413，新版回环收到 35,728,462 字节并完成。回归验证重试及压缩的字节摘要、显式上限。
- [x] 修复 Responses 体积限制和 413 重发；验证 503 重试、重连占位、上游 413 只请求一次及其他路径原上限。
- [x] 173 项定向测试通过，质量检查通过，Windows ZIP 及免解压目录已生成。

## 2026-12-17 Codex 空会话

- [x] 真 Codex 0.177.3 隔离回环：旧实现对空文件和缺失文件各生成一个新号，实际模型请求为零。复测命令：`node --import tsx scripts/probe-codex-stale-resume.mts`。
- [x] 区分明确丢档与一般读错，透传原会话号；卡片按原任务、有效图片和本次输入重放一次。现场副本重放含三条用户要求及一张图片，重启 CLI 后可原生续聊。
- [x] 正常续聊、用户停止、压缩、手动重连和无历史反例已覆盖。定向 Node、22 项流恢复 Playwright、质量检查、Windows ZIP 和免解压目录通过。

## 2026-12-18

- [x] 单卡双击从 2 次停止变为 1 次。隔离 Codex 0.177.3 回环，两个进程争用同一线程重现 active writer；旧写者 2.6 秒后退出，3.13 秒收到新答复，原追问仅请求一次。协议夹具另验主动取消和持续占用。
- [x] 连续两次 EOF / 502 从误分叉改为原线程续传；无会话、配置、鉴权与无效模型反例不新增快速重试。
- [x] 验证恢复后的终态：模拟桥延迟 900ms 返回请求回执时，原用例在订阅前丢掉 done，改为等待真实订阅后再发，延迟与普通回执都通过。未调整生产计时器。

## 2026-12-20 v0.22.38：Codex IDE 临时线路失效（`61572b5`）

- [x] 真实 Codex CLI 0.177.3，隔离配置、本地模拟 Responses（不是线上模型或打包桌面）：`node --import tsx scripts/probe-codex-stale-resume.mts` 通过。撤掉 `chill_vibe_switch` 后，原生分叉换到当前线路，分叉后的请求仍含原任务、图片和先前回复；下一轮沿新号继续，探针核对了每轮请求数和线路。空或缺失记录的对照没有发出模型请求。
- [x] 定向 Node 协议夹具 `codex forks only a missing IDE routing provider and sends the pending prompt once` 通过：精确匹配时按 `thread/resume` → `thread/fork` → `turn/start`，只绑定一次新号、只提交一次本轮输入；`chill_vibe_switch_backup` 和 `external` 只尝试原号 resume，不分叉、不换号。
- [x] 定向协议夹具验证：手动压缩只向已确认的新线程发送压缩指令，不发送聊天；分叉失败时忽略提前到达的新号通知，等待分叉时主动打断保留旧号，两条失败路径均不提交聊天回合。
- 压缩专项证据来自协议夹具，未做额外实机压缩回环；本版本全量门禁另存发布证据。

## 2026-12-22 Claude 连续请求被拒后的原生续传

- [x] 复现 CLI 合成错误误入正文、失败续传堆积和缺失的恢复分支。真实 2.1.322 + 隔离转录，18 次拒绝后再续传，实际请求携带 19 条继续提示。
- [x] 补守卫、实现一次原生副本续传。真实 CLI 模拟两次 400 后返回成功：继续提示 1 → 2 → 1，压缩摘要与 5 对工具调用及结果不变。另测进程重启时的环境、MCP、指令附件和 mode 行；未收到 result 的退出仍有报错，纯续传不能去掉 -r 空跑。
- [x] 反例：用户已停止、出现新回答、子线程、403/429/503/529 均不复制；合成错误后恢复真实输出再退出，不回显旧错。474 项 Node、36 项重连运行时测试、test:quality 通过。Windows 包已检查 ZIP 根目录、EXE 及 app.asar。模拟验证不推断真实上游为何返回 400。

- [x] 重启续聊：旧实现超过 8 秒失败；同号延迟、异号拒绝、停止及持续占用通过。Codex 0.177.3 隔离回环旧请求占用 18 秒，25.8 秒后续聊完成，保留旧内容且只发送一次继续。


## 2026-12-30 ????

- [x] ????????????????????????????????????????15:13 ????? Blink ?????????????????

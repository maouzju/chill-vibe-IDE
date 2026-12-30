# Tasks: Codex Multi-Agent UI Parity

## Regression fix - empty completed wait history (2026-09-06)

- [x] Inspect installed 0.153.4 protocol and freeze the historical wait filtering boundary.
- [x] Add red-first cases for saved empty waits, invalid results, preserved failures/in-progress/metadata, live empty status, and terminal activity delivery.
- [x] Filter only content-free completed waits at render parsing; keep provider lifecycle updates intact.
- [x] Run focused parser/renderer tests and quality checks.
- [x] Inspect both themes at desktop and narrow widths; all four new snapshots deliberately reviewed.
- [x] Package through the parent task.

Verification: three new renderer proving tests failed before implementation; all 48 parser/renderer tests passed afterward. The related parser/performance/agent-status sweep passed 116 tests. `pnpm test:quality` passed. The provider completion test confirms both started and completed updates remain available under the same item id.

Integrated verification: 2026-09-06, 151 focused Node tests and 21 recovery/theme Playwright cases passed; quality passed. Four empty-wait snapshots (light/dark, 1280/440px) and two native-retry snapshots were deliberately reviewed. `pnpm test:theme` was blocked by another project's 5173 listener; the relevant theme and runtime cases ran with the existing repo config derived on isolated port 5198. Windows zip: `dist/release-20260906-232949/Chill Vibe-0.20.15-win.zip`; runnable executable: `win-unpacked/Chill Vibe.exe` in the same release directory. The user's packaged instance was not restarted. This scoped bug fix extends the existing SPEC and follows `docs/ui-principles.md`; no new feature SPEC is needed.

## Slice 1 - freeze parity and proving tests

- [x] Inspect installed Codex CLI version and matching official source tag.
- [x] Document root/child routing, v2 activity, bounded preview, and rendering contracts.
- [x] Add failing tracker tests for v2 child lifecycle, nesting, stable order, dedupe, privacy, and bounds.
- [x] Add failing provider tests for root/child session and completion isolation.
- [x] Add failing renderer/parser tests for live and empty status panels.
- [x] Add failing local slash-command coverage for `/agent` and `/subagents`.

## Slice 2 - structured schema and tracker

- [x] Extend the existing `agents` payload compatibly with `view`, `path`, and `activity`.
- [x] Add the pure Codex child-agent status tracker and activity summarizer.
- [x] Route child thread/item/delta/status/close events away from the parent transcript.
- [x] Defer parent completion while child agents are still active.
- [x] Emit one stable live status activity that updates in place.

## Slice 3 - renderer and local command parity

- [x] Render Codex-style live and empty status views.
- [x] Preserve and tighten legacy tool-call history rendering.
- [x] Remove the unsupported disabled `Open` control and mention hint.
- [x] Add `/agent` and `/subagents` to Codex slash commands and handle them locally.
- [x] Add theme-safe, narrow-safe styles using existing tokens.

## Slice 4 - verification and handoff

- [x] Run focused tracker, parser, provider, reducer, and renderer tests.
- [x] Run `pnpm test:quality`.
- [x] Run theme verification in light and dark; inspect diffs deliberately.
- [x] Run a fake app-server integration flow covering parent plus nested child events.
- [x] Add a red-first regression proving a silent child still trips the absolute hard cap after root completion.
- [x] Run the justified broader regression gate for provider-stream changes.
- [x] Build the Windows zip handoff with `pnpm electron:build`.
- [x] Restart the active development runtime and verify the intended checkout owns it.

## Regression fix - child visible before canonical path (2026-08-04)

- [x] Add a focused tracker regression for `thread/started` arriving before canonical-path activity.
- [x] Keep the running child visible through nickname/role/thread-id fallback until its path arrives.

## Regression fix - completed activity remains running (2026-09-06)

- [x] Compare root/child native completion records with the saved card and inspect the installed 0.153.4 protocol.
- [x] Add red-first tracker/provider tests for completed activities before/after root completion, concurrent/nested agents, and exactly-once completion.
- [x] Map the new terminal activity kind without changing ordinary parent/child waiting semantics.
- [x] Run focused regressions and quality checks, then package a Windows zip/executable without stopping the user's release instance.

Verification: four new proving cases failed before the tracker fix and passed afterward; 155 related Node tests passed, followed by 39 tracker/label tests after the final label adjustment. `pnpm test:quality` passed. The existing light/dark command-group Playwright case passed on isolated port 5196 with no snapshot updates (5173 belongs to another project). Build: `dist/release-20260906-224336/Chill Vibe-0.20.15-win.zip`, executable in its `win-unpacked/`. The currently used packaged instance was deliberately left running; no runtime restart or user-state rewrite was performed.

## Regression fix - descendant report-back revives a completed parent (2026-09-12)

- [x] Align root / child / grandchild rollouts with the saved card: `/root/skills_logic` completed 16:07:12Z, five grandchild `send_message` report-backs 16:10-16:19Z flipped it back to running, root `task_complete` 17:01:49Z, card finalised by the 30-minute hard cap at 17:31:49Z, panel still "运行中" on the idle card.
- [x] Red-first tracker tests: descendant report-back keeps the parent completed (parentThreadId chain and canonical-path fallback), parent → child contact still marks the child running, `settleRunningAgents` empties the live panel.
- [x] Red-first provider test: silent child + native-rollout completion finalises `done` only after pushing an empty agents snapshot.
- [x] Tracker: treat `interacted` from a descendant of the target as a report-back attributed to the sender; provider: settle running agents before `onDone`/`onError`.
- [x] Focused regressions, `pnpm test:quality`, Windows zip build.

Verification: 18/18 `tests/codex-agent-status.test.ts` (3 new cases red before the fix), 11/11 sub-agent/stall provider cases, 71/71 across the tracker/slash/stream-recovery files, lint + 4× tsc clean. Pitfall #370 records the two-root-cause split of the 30-minute fingerprint.

## Regression fix - transport closes with a stale running child (2026-09-18)

- [x] Add a red-first provider regression where the Codex app-server exits before a child emits its terminal event; the parent answer has already been emitted, but the latest status snapshot still says `running`.
- [x] On Codex `close`/`error`, publish an interrupted agents snapshot before the terminal error so the dock cannot retain the stale running child.
- [x] Keep the normal deferred-child and keepalive paths unchanged; this cleanup only applies after the transport itself has ended.

Verification: the new provider regression failed before the fix and passed afterward; the focused provider-system-prompt file passed 119/119 tests. No new persisted fields or renderer changes were needed.

## Regression fix - Codex 0.156.1 spawnAgent without thread/started (2026-10-01)

- [x] Add red-first tracker coverage for completed `spawnAgent` calls that supply only receiver thread ids.
- [x] Accept camelCase and snake_case receiver/sender fields and preserve model/reasoning metadata.
- [x] Cache early child terminal and thread-status events so out-of-order notifications do not leave phantom running children.
- [x] Run focused tracker/renderer tests and the full Node manifest; document the compatibility path in the design.

Verification: 68 focused tracker/structured-renderer tests and the full 3,162-test Node manifest passed. Theme coverage now exercises the idle-card/sub-agent-running border path in both themes; snapshot review remains part of the release gate.

## 2026-12-30 子智能体操作摘要

- [x] 验证连续调用、空等待与失败、展开收起和两种主题下的窄屏显示。

- [x] 验证同前缀编号的批量发送、重复收件人与状态变化。

# Repo Notes For AI Agents

## Project Overview

**Chill Vibe IDE** — a lightweight, local-first AI IDE for parallel vibe coding.
Board-first layout with multiple workspace columns, each bound to a provider (`codex` or `claude`) CLI.
Ships as an Electron desktop app.

## Tech Stack

| Layer | Technology |
|-------|-----------|
| Frontend | React 19, TypeScript, styled-components, Primer React |
| Backend | Express 5, Node 20+ |
| Desktop | Electron 36, electron-builder |
| Validation | Zod |
| Build | Vite (client), tsup (Electron), ESLint |
| Tests | Node native `--test` runner (unit), Playwright (E2E / visual regression) |
| Music | Netease Cloud Music API |

## Directory Map

```
src/              React app — components, state, styles
server/           Express API — chat, git, providers, music, persistence
shared/           Zod schemas, default state, shared types (imported by both client and server)
electron/         Main process, preload, backend bridge
tests/            Unit tests + Playwright specs + visual regression snapshots
docs/             UI principles, design docs
scripts/          PowerShell/Node dev & test harnesses
build/            Electron build assets (icons, etc.)
```

## First Rule

Changes fall into three tiers with different verification requirements:

### Tier 1 — Logic changes (risk-based TDD)
Applies to: bug fixes, behavior changes, state mutations, server handlers, schemas, Electron bridges.

- Default to strict `red → green` for high-risk logic: bug fixes, reducer/state mutations, persistence or restore paths, server handlers, schemas, Electron bridges, and any change that can corrupt saved state or cross process boundaries.
- For those high-risk changes, write or update a focused test **before** changing production code.
- Run that test first and confirm it **fails** so the issue is demonstrated, not assumed.
- Only after a failing test is observed may you implement the fix.
- Low-risk logic changes may use a prove-after path when red-first would add more ceremony than signal: pure refactors with no intended behavior change, small glue code, static catalog/config data tweaks (e.g. moving a settings item between tiers), logging/telemetry wiring, prototypes, or exploratory spikes.
- The prove-after path still requires targeted verification before handoff: add or update the narrowest relevant test after implementation when practical, or explain why runtime/manual verification is the better fit.
- If you skip red-first for a logic change, say why in the handoff and keep the verification narrow and concrete.
- Before ending your response, rerun the relevant tests and confirm they pass.

### Tier 2 — Style / UI changes (visual regression)
Applies to: CSS, layout, theme tokens, component styling, animations.

- No hand-written unit test required — visual regression snapshots are the primary gate.
- If the change touches a theme-sensitive surface, run `pnpm test:theme` and review snapshot diffs.
- If no existing snapshot covers the changed surface, add one to [`tests/theme-check.spec.ts`](./tests/theme-check.spec.ts).
- Before ending your response, confirm snapshots are updated deliberately, not blindly accepted.

### Tier 3 — Config / docs / tooling (exempt)
Applies to: `AGENTS.md`, `CLAUDE.md`, `docs/`, ESLint config, CI scripts, `package.json` metadata.

- No test required. Verify the change is syntactically valid where applicable (e.g. `pnpm test:quality` for lint/type-check config).

### Shared rule across all tiers
- Do not finish with an unverified code change. Every tier has its own verification step — follow it.

## Docs-first Operating Contract

This section governs agents working on **this Chill Vibe IDE repository**. It is not a product feature and must not be implemented by injecting extra prompts into Chill Vibe-launched Codex/Claude runtime sessions unless the user explicitly asks for that.

- Start every non-trivial repo task from the docs, not from source code. Read `AGENTS.md` first, then the most relevant file under `docs/` or `docs/specs/` before editing production code.
- For net-new features, multi-step behavior changes, cross-cutting product work, or any request that asks for a spec / requirements / design / plan, create or update `docs/specs/<slug>/requirements.md`, `design.md`, and `tasks.md` before touching `src/`, `server/`, `shared/`, or `electron/`.
- For behavior, workflow, UX, packaging, persistence, provider-routing, or test-process changes, update the matching docs in the same task. Code and docs should land together.
- Small scoped bug fixes, pure refactors, and docs/config/tooling-only edits may skip a new SPEC, but the handoff must say why skipping SPEC was reasonable and which existing docs/rules were checked.
- If an agent realizes it started from code without the required docs pass, it must stop, read the relevant docs, and correct the process before continuing.
- Do not treat app runtime prompt changes as a substitute for this repository-level agent contract. The source of truth for agent behavior while developing Chill Vibe is this `AGENTS.md` plus the relevant docs/specs.

## Decision Comments — 注释即 ADR

- **A guard test is the primary defense; a decision comment is not a substitute for one.** If a fix can be silently "cleaned up" back into the broken form, the first fix is a failing-then-passing test (Tier 1). The comment carries only what a test cannot: why the obvious alternative was rejected.
- When that reasoning is non-obvious, leave ~3 lines above the changed code — 症状 (user-visible failure) / 根因 with dated evidence (e.g. `2026-07-15 实测：698k entries → 4s`) / 被否决的替代方案 and why. Reference the **Known Pitfalls** row or SPEC slug instead of restating it.
- Expected on recovery, persistence, provider-stream, focus/hit-test, and performance-guardrail changes — the areas that keep regressing. Do not narrate ordinary code.
- Delete or rewrite the comment in the same change that reverses its decision. A confidently-worded stale comment costs more than no comment.

## SPEC-first Workflow

- For net-new features, multi-step behavior changes, cross-cutting product work, or any task where the user explicitly asks for a spec / requirements / design / plan, start with a SPEC under `docs/specs/<slug>/`.
- The minimum SPEC set is `requirements.md`, `design.md`, and `tasks.md`. Treat those documents as the source of truth for the implementation.
- Do not edit production code in `src/`, `server/`, `shared/`, or `electron/` until `requirements.md` and `design.md` are coherent and `tasks.md` contains a clear first implementation slice.
- If requirements or design are ambiguous, stop and ask the user to review or clarify the SPEC before coding.
- Small, well-scoped bug fixes, refactors with no intended behavior change, and docs-only/config-only edits may skip SPEC-first, but the handoff should say why skipping it was reasonable.
- Maintain SPEC docs directly under `docs/specs/`; do not depend on any in-app SPEC card or tool to enforce this workflow.

## Agent Posture

- Before changing production code, read `AGENTS.md` and the most relevant docs under `docs/` or `docs/specs/`; do not start from code alone.
- If the task changes behavior, workflow, or user expectations, update the matching docs in the same task so they do not drift.
- The agent should act as an optimizer for the team's workflow, not wait for the user to repeatedly point out the same friction.
- When a repeated collaboration issue, review comment, or operating preference becomes clear, convert it into a durable rule in `AGENTS.md` instead of relying on the user to restate it.
- For larger tasks (multi-step, cross-cutting, broad audits/migrations, release sweeps, or any job too big to hold comfortably in one linear pass), drive the work through an orchestration harness instead of a single long linear run: **Claude** uses the `Workflow` tool (fan-out subagents, pipeline/parallel stages, adversarial verify + synthesis); **Codex** uses its goal mode. Scout inline first to discover the work-list, then orchestrate over it. Small, well-scoped changes stay linear.
- Prefer proactive process improvement and memory capture over reactive compliance on repetitive issues.
- **Repeated reviews:** Keep independent judgment, not repeated setup. For a multi-round audit, map the change and highest-impact failure modes first; on subsequent passes check the actual delta and choose a different unproven boundary or combination. For example, vary ordering, interruption, or recovery instead of rerunning the same happy path. Use the relevant SPEC task log to record a short scope → evidence → remaining gap entry, not a new report each round. Challenge prior conclusions; never defer a known issue to a future run, skip required gates, or invent findings to fill a round. Separate regressions from pre-existing issues using the same reproducer on the baseline when available; count user-visible causes, not failed assertions.
- **Relay neutrality (this is an open-source repo):** do not name a specific third-party relay / API reseller in code, comments, tests, docs, or commit messages — write「一家第三方中转站」. When a failure comes from one relay's own behavior, the deliverable is a diagnosis plus a report the user can forward to that relay's operator; do not add relay-specific workarounds, probes, health-check scripts, or request rewriting to Chill Vibe on your own initiative (user decision, 2026-12-05).
- For state, restore, persistence, and provider stream recovery work, optimize for small reversible slices: document the intended slice, add the narrow proving test first when behavior can regress, make one recovery-path change at a time, and keep a clear rollback point before starting the next adjacent fix.

## Handoff Style

- Final answers should default to plain human language. Do not make the user ask for a separate “说人话版” summary after the main report.
- Lead with what changed, what now works, and anything the user actually needs to care about; keep implementation trivia secondary unless it matters for risk or follow-up.
- When technical terms are necessary, explain them briefly in context instead of stacking jargon.
- When referencing files in chat, prefer a plain absolute path link target and mention line numbers in prose instead of appending `#L...` to Windows paths, because this UI may not open anchored file links reliably.

## Packaging Defaults

- Keep `dist/` for packaging scripts, release directories and required build/runtime paths. Put screenshots, GIFs, logs, scratch scripts and verification outputs in `.codex-artifacts/<task>/` or `.tmp/<task>/`. Never use `dist/` as an agent scratch directory.

- **Auto-package after confirmed bug fixes (mandatory):** once an agent confirms a bug fix is verified (proving test green / verification passed), it must automatically run `pnpm electron:build` before finishing the handoff — do not wait for the user to ask. Multiple fixes confirmed in the same response share one build at the end. Report the artifact path (or the build failure) in the handoff. Docs/config/tooling-only changes (Tier 3) do not trigger this.
- For routine Windows handoff builds, default to a zipped app payload instead of a single-file `portable` executable.
- Windows zip handoff artifacts should extract into a single top-level `Chill Vibe IDE` folder instead of spilling loose binaries into the unzip target.
- Every published version release must include a matching Windows `.zip` asset on the cloud/GitHub release; a versioned release is not complete until that zip is uploaded and visible on the release page.
- **Local/remote release convergence is mandatory:** before publishing a tag or GitHub Release, the verified candidate must be integrated into the checked-out local `main`, pushed with `git push origin main`, then fetched and proven to have local/remote divergence `0 0`. A release worktree must never use `git push origin HEAD:main`; if local `main` cannot safely accept the candidate because of WIP, conflicts, or concurrent writes, block the release instead of leaving the normal workspace behind `origin/main`.
- Only build `portable` or `nsis` artifacts when the user explicitly asks for them.
- If a collaborator has made it clear they expect a ready-to-run Windows handoff, do not stop at handing over a `.zip` path; also provide a no-manual-unzip path by extracting to `dist/release/win-unpacked` or by producing the installer they asked for, and state the exact executable or installer path.
- Prefer the repo scripts (`pnpm electron:build`, `pnpm electron:build:zip`, `pnpm electron:build:installer`, `pnpm electron:build:portable`) over ad-hoc `electron-builder` commands so the packaging mode stays consistent.
- For manual Windows handoff packaging, prefer a fresh timestamped output root such as `dist/release-YYYYMMDD-HHmmss` so side-by-side zip extraction and reruns do not collide with an older `win-unpacked`.
- Keep a simple runnable `.bat` entry under `dist\` for the timestamped packaging flow when a collaborator asks for a double-clickable handoff build command.
- When publishing or refreshing a GitHub release, verify the release asset list after upload and include the final zip asset name plus direct download path in the handoff instead of assuming the CLI upload completed just because the command exited.

## Theme Safety

- This app ships with both `light` and `dark` themes. Any UI change must be checked in both themes before you finish.
- Prefer shared tokens in [`src/index.css`](./src/index.css) over hard-coded light-only colors.
- When you add or restyle UI, verify these states in both themes: default, hover, focus, selected, empty, drag/drop, and disabled.
- Theme-sensitive surfaces include empty states, drop targets, menus, inputs, buttons, cards, and headers.
- If you add a new theme-sensitive surface, extend [`tests/theme-check.spec.ts`](./tests/theme-check.spec.ts) with a regression check.

## UI Governance

- Frontend changes must follow [`docs/ui-principles.md`](./docs/ui-principles.md) before they are presented for review.
- Treat board seams, header/body alignment, and idle interaction chrome as product invariants, not styling preferences.
- Default to subtractive design: if a border, divider, guide, glow, or handle is not needed at rest, hide or remove it.
- For layout changes, verify both desktop and a narrow viewport instead of judging only one breakpoint.
- PM surfaces should feel like an ongoing conversation with a product manager, not a dashboard; keep agent chat as the execution core and present PM-maintained todo boards plus concise user-facing updates.

## State & Schema Conventions

- All shared types live in [`shared/schema.ts`](./shared/schema.ts) as Zod schemas. When adding or modifying a data shape, update the schema first.
- Default values and factory functions (`createCard`, `createColumn`, `createDefaultSettings`) live in [`shared/default-state.ts`](./shared/default-state.ts).
- Client state is managed by a pure reducer (`ideReducer` in [`src/state.ts`](./src/state.ts)). Add new mutations as `IdeAction` union members; do not reach for external state libraries.
- When a new field is added to any persisted type, add normalization logic in `normalizeAppSettings()` or the relevant restore path so existing saved state upgrades gracefully.
- Avoid storing heavyweight in-state snapshots for restore/undo flows. Persist lightweight restore tokens or compact sidecars that reuse message trimming, structured-data compaction, id regeneration, and layout normalization.

## AI Request Routing

- All AI requests (chat, white noise generation, etc.) must go through the local CLI (`claude`/`codex`) routing path — the same path used by Agent chat cards.
- The CLI resolves authentication and base URLs from the provider profile configured in Settings → Routing.
- Only fall back to direct API calls via local settings if the CLI routing is not available.
- When adding a new feature that needs AI, reuse `resolveCommand` and `resolveProviderRuntime` from [`server/providers.ts`](./server/providers.ts) rather than making direct HTTP API calls.
- On the Electron host, Claude chat turns run through a per-card keepalive process pool ([`server/claude-session-pool.ts`](./server/claude-session-pool.ts), spec in `docs/specs/claude-session-keepalive/`): the CLI stays alive between turns (`--input-format stream-json`), follow-up messages go over stdin, and idle-period output (a background task waking the agent) becomes an unsolicited stream pushed to the owning card. The plain web server path stays single-shot. Escape hatches: `CHILL_VIBE_CLAUDE_KEEPALIVE=0` disables pooling, `CHILL_VIBE_CLAUDE_KEEPALIVE_IDLE_MS` tunes idle recycling.

## Test Organization

- **Node tests** use the manifest in [`tests/index.test.ts`](./tests/index.test.ts), but `pnpm test` launches each registered file as an isolated Node `--test` entrypoint with bounded concurrency. Register Electron runtime files in [`scripts/run-electron-runtime-tests.ps1`](./scripts/run-electron-runtime-tests.ps1) and the separate chat performance test in [`scripts/run-electron-chat-performance.ps1`](./scripts/run-electron-chat-performance.ps1). Each test belongs to exactly one runner.
- **Playwright specs** (`.spec.ts`) handle E2E and visual regression. Visual snapshots live alongside their spec in `*-snapshots/` dirs.
- When updating UI that has visual regression coverage, expect snapshot diffs. Update snapshots deliberately; do not blindly accept.
- When a failing test, fixture, or snapshot is clearly out of sync with the current intended product behavior, update that coverage in the same task instead of preserving a known-stale assertion. Confirm the live behavior first, then align the test.

## Regression Workflow

- Treat changes to production logic, persistence, Electron bridges, server handlers, schemas, shared state, and interactive UI behavior as risky changes.
- Prefer the narrowest proof that matches the risk: strict red-first TDD for high-risk logic, targeted post-change verification for low-risk logic, and only expand to broader suites when the surface area or the user request justifies it.
- For a broad regression sweep, release verification, or any task where the user explicitly wants comprehensive validation, invoke the repo-local `chill-vibe-full-regression` skill and follow its workflow.
- Do not treat `pnpm test:risk` or `pnpm test:full` as unconditional handoff gates for every risky change; start with the narrowest proving test unless the user asks for a wider sweep.
- Full-suite sweeps (`pnpm test`, `pnpm test:release` / `pnpm test:full`) belong to the release-pipeline flow: run them there and fix what they surface during release verification. Routine changes hand off with the narrowest proving tests plus `pnpm test:quality`.
- Use the repo Playwright scripts instead of bare `playwright test`; `pnpm test:playwright` is the default smoke sweep, `pnpm test:playwright:full` is the exhaustive suite, and `pnpm test:theme` covers theme snapshots through the same harness.
- Repo-local browser verification is headless-only by default and by policy; do not add headed validation scripts back into the standard release/test workflow.
- Repo-local Electron validation is hidden-window by default; do not rely on visible desktop windows as a standard release gate.
- When a narrow failing test is enough to iterate locally, run it first and expand coverage only as far as the task and user request justify.
- For Git-related changes, include the real card switch flow: switch a normal card to the `Git` model and verify the Git tool UI after the switch, not only a pre-seeded Git card state.

### Quick Reference — Test Scripts

| Command | What it runs |
|---------|-------------|
| `pnpm test` | Manifest-registered Node tests in isolated files with bounded concurrency |
| `pnpm test:theme` | Headless Playwright visual regression (theme-check + board-layout) via the repo harness |
| `pnpm test:playwright` | Default Playwright smoke suite via the repo harness in headless mode |
| `pnpm test:playwright:full` | Full Playwright suite via PowerShell harness |
| `pnpm test:perf` | Headless browser performance smoke: compaction + memoization + add-card freeze regression |
| `pnpm test:perf:electron` | Hidden-window Electron responsiveness smoke for desktop-only performance issues |
| `pnpm test:electron` | Hidden-window Electron runtime tests; release chat performance runs separately after build |
| `pnpm test:quality` | ESLint + TypeScript type-check |
| `pnpm test:risk` | quality → unit → Playwright smoke → electron |
| `pnpm test:release` | Resumable exact-tree release gates: legal → quality → Node → full Playwright → Electron → build → 30s chat performance |
| `pnpm test:full` | Compatibility alias for `pnpm test:release` |

## Runtime Restart

- After making changes, restart the runtime the user is actively using before you finish.
- If the user is working in the browser, restart the web server.
- If the user is working in Electron, restart the Electron client.
- Never stop, kill, or restart a packaged/release Chill Vibe instance that the user may be actively using unless the user explicitly asks for that exact instance to be closed or restarted.
- Treat running packaged builds as user-work surfaces, not disposable test processes; when dev/runtime conflicts appear, isolate or restart the dev instance first instead of touching the release app.
- Restart only the currently active surface unless the user explicitly asks for both.
- If it is unclear which surface the user has open, inspect the running project processes or ports, make the best-supported choice, and state that assumption in your handoff.
- In this repo, a listener on `5173` is usually the Electron renderer dev server, not proof of a standalone web product.
- Prefer `pnpm dev:restart` for repo-local runtime restarts; it should restart the Electron runtime when this repo is configured for `electron:dev`.

## CSS Architecture

- All global styles and theme tokens live in [`src/index.css`](./src/index.css). Component-level overrides use the same token variables.
- Theme switching is driven by `data-theme` attribute on `:root` (`light` | `dark`). Dark theme overrides are scoped under `:root[data-theme='dark']`.
- When adding a new color or spacing value, check for an existing token before introducing a literal. If the literal appears more than twice, promote it to a CSS custom property.

## Known Pitfalls

- [Known Pitfalls](docs/known-pitfalls.md) is the living incident log, including every historical numbered row. Before changing a sensitive area, search that file for the feature, file, symptom or pitfall number and read the relevant entries. Do not inject the entire log into every session.
- When you find a new non-obvious failure mode, add a concise symptom, cause and guard **in that log**, not here. Remove permanently obsolete entries. Keep this file for current rules and pointers; stay below 32 KiB so later requirements reach agents.

## Worktree Policy

- If a task touches 3+ files or spans multiple modules, work in a git worktree (`EnterWorktree`) so that parallel agents do not interfere with each other.
- Single-file fixes, config tweaks, or quick questions can stay on the current branch.
- Within the same user session window, default to the current branch or current worktree for follow-up requests instead of opening a new worktree for each new requirement. Only start another worktree when the user asks for isolation, parallel work, or a truly separate line of work.
- A worktree is not considered cleaned up until both the Git registration and the on-disk directory are gone; verify `git worktree list` and the matching `chill-vibe-*` folder set before handoff.
- If a merged worktree is dirty at cleanup time, preserve its delta first with `git stash push -u` or an equivalent explicit backup, then remove the worktree in the same task instead of leaving a merged-but-dirty checkout behind.
- The agent must handle the full worktree lifecycle autonomously — the user should not need to manage worktrees manually:
  1. `EnterWorktree` to start isolated work.
  2. Commit all changes inside the worktree.
  3. Merge the worktree branch back to main (`git checkout main && git merge <branch>`).
  4. After merge, rerun the narrowest proving tests for the merged change (plus `pnpm test:quality` when types/lint surface was touched); full-suite sweeps stay in the release-pipeline flow.
  5. `ExitWorktree` with `action: "remove"` to clean up.
  6. If merge conflicts occur, resolve them automatically; only ask the user when the intent is ambiguous.
- When multiple agents run in parallel, split tasks along module boundaries (e.g., `shared/` vs `src/components/`) to minimize merge conflicts.

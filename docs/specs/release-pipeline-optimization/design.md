# Release Pipeline Optimization — Design

## 主题测试调度

上轮 3 个进程跑浏览器测试耗时 21 分钟，其中主题文件串行占 13.2 分钟。显式指定 PW_WORKERS 时仅在该文件启用用例并行，沿用原有独立页面和模拟接口，避免影响依赖顺序的其他文件。没有指定并发时保持原有调度。

## Current Bottlenecks

1. `tests/release-prune.test.ts` imports `build-timestamped-release.mjs`, whose unconditional `main()` call starts a full package build. A successful release therefore packages once during Node tests and again in the explicit build/release stages.
2. ZIP mode passes `zip` to electron-builder, then patches the unpacked executable and overwrites the archive with the custom ZIP writer. The first compression is discarded.
3. `tests/index.test.ts` imports all tests into one Node test process. This limits file-level isolation and lets process-global test state collide.
4. `test:full` is a shell `&&` chain. A late failure loses information about unreached stages and encourages full reruns after host interruption.
5. A Git pathspec regression creates 700 real long-named files to exceed the Windows command-line limit even though the behavior under test is the NUL-delimited stdin encoder. That one fixture previously consumed about 262 seconds.

## Packaging Changes

### Direct-execution guard

Export a small `isDirectExecution(moduleUrl, argvEntry)` helper. Resolve both paths with `fileURLToPath`/`path.resolve` and call `main()` only when they match. Pure exports remain safe to import.

### Electron-builder target selection

Create a pure `createElectronBuilderArgs(target, outputDir)` helper:

- `zip` → `--win --dir`
- `nsis` → `--win nsis`
- `portable` → `--win portable`

All modes keep `signAndEditExecutable=false` and the timestamped output directory. ZIP mode then patches the executable and invokes `writeZipFromDirectory` exactly once.

### Production dependency staging

The repository remains a pnpm project, but the package-manager graph used by
electron-builder is staged outside the checkout before packaging. The staging
root first receives the complete `package.json` and `pnpm-lock.yaml`, then runs
`pnpm install --prod --node-linker=hoisted --ignore-scripts --frozen-lockfile`.
Only after that install succeeds is its package metadata rewritten to remove
development scripts/dependencies, remove the pnpm lock marker, and add
`packageManager: "npm@10"` plus the resolved Electron version. The explicit npm
marker makes electron-builder use its npm collector against the hoisted tree;
this avoids the pnpm collector's deduped-node traversal bug that omitted deep
runtime modules such as `strtok3` → `peek-readable`. The staging directory is
temporary and is removed after electron-builder (or the manual ZIP fallback)
has copied the payload.

## Node Test Runner

Add `scripts/run-node-tests.mjs`.

1. Read `tests/index.test.ts` as a manifest.
2. Parse static side-effect imports matching `./*.test.*`.
3. Resolve and validate every registered path.
4. Launch Node with `--import tsx --test --test-concurrency=<N>` and the registered files as separate entrypoints.
5. Default concurrency is 2 on Windows (4 elsewhere, bounded by available CPUs) and configurable through `CHILL_VIBE_TEST_CONCURRENCY` or `--concurrency`.
6. `--files` accepts a comma-separated focused subset while still validating that each requested file is registered.
7. Probe whether the active Node supports `--test-force-exit`; enable it when available so a completed file with leaked handles cannot hold the whole release gate open.

Running each file as its own Node test entrypoint isolates `process.env`, module caches, and other process-global state. Node can schedule independent files concurrently instead of treating the manifest as one large test file.

Electron runtime tests run through `scripts/run-electron-runtime-tests.ps1`; the release chat performance check has its own `scripts/run-electron-chat-performance.ps1` stage. Neither belongs in the Node manifest. `tests/node-test-runner.test.ts` compares the combined registrations against the test files on disk (excluding the manifest itself), so missing or duplicate registrations fail the normal Node suite.

On a busy machine set `PW_WORKERS` to a positive integer to bound concurrent browser workers without changing the tests or timeouts. If unset, Playwright keeps its default. Chat interruption tests wait for the persisted stream before checking saved answers. Clock masks do not prevent AM/PM width shifts, so the close-tray screenshot starts from a fixed local morning with timers running. The check-all wrapper records native stderr alongside stdout and uses the exit code, not the presence of warnings, to decide whether a step failed.

The long-path Git regression is split into a pure encoder boundary test using 700 in-memory paths and a representative 12-file integration flow. This preserves the Windows overflow guarantee without manufacturing hundreds of filesystem entries.

## Release Verification Runner

Add `scripts/run-release-verification.mjs`.

### Fingerprint

The verifier hashes:

- repository identity and absolute root;
- `git rev-parse HEAD`;
- `git diff --binary HEAD` (covers staged and unstaged tracked changes);
- every untracked path plus its content hash.

The state directory lives outside the repository under the OS temp directory. This avoids changing the tree being verified and survives Codex/terminal restarts.

### State

Each fingerprint directory contains:

- `state.json` with stage status, command, start/end time, duration, and log path;
- one UTF-8 log per stage.

Only `passed` stages for the same fingerprint are reused. Failed, interrupted, missing, or malformed state is rerun. `--fresh` ignores prior results.

### Execution

Stages remain sequential because Playwright, Electron, Vite, and build outputs share ports/directories. The runner does not stop at the first failure: it completes all selected stages and prints one summary table. This improves diagnosis without introducing resource races.

Supported controls:

- `--fresh`: rerun every stage;
- `--stage <id>`: run one or more named stages;
- `--plan`: print the fingerprint and resume decision without executing commands.

## Package Scripts

- `test` → new Node test runner.
- `test:release` → release verification runner.
- `test:full` and `verify` → aliases of `test:release` for compatibility.
- Individual gates remain unchanged for narrow reruns.

2026-07-23 follow-up: the exact-tree release runner adds a bounded 30-second Electron chat performance
stage after the production build. It reuses that build instead of compiling twice; the existing 5-minute
manual gate and 30-minute soak remain available for performance fixes and high-risk release candidates.

## Branch Convergence and Publish Gate

The default release source is the checked-out local `main`. An isolated worktree remains useful for long verification or for assembling an audited candidate without disturbing unrelated work, but it is no longer a remote publication surface.

### Candidate preparation

1. Fetch `origin/main` and confirm local `main` is not behind it before candidate assembly.
2. Keep unfinished work off `main`. If the current checkout mixes releasable and excluded work, move the excluded work to a named branch/worktree before the final release gate; do not hide it with an implicit stash or discard it.
3. Create any release worktree from the current local `main` commit, not from a stale `origin/main` baseline.
4. Run verification and create the versioned release commit on the release branch when isolation is necessary.

### Local-first integration

Before any push to `origin/main`:

1. Re-check the recorded refs: `origin/main` must still equal the remote base; when a release worktree was used, local `main` must still equal its local base; when the candidate was committed directly on `main`, local `main` must equal the verified candidate commit. An unexpected move invalidates the exact-tree fingerprint and requires reconciliation plus verification of the new candidate.
2. Require the primary `main` checkout to be clean and free of unmerged paths.
3. Integrate the verified release branch into local `main` with `git merge --ff-only release/vX.Y.Z`. If fast-forward is impossible, stop and reconcile deliberately; do not bypass the problem with `git push origin HEAD:main`.
4. Push with `git push origin main`.

This ordering ensures the branch visible in the user's normal workspace is the branch that is published.

### Convergence proof

Immediately after the push and before creating the tag:

1. `git fetch origin main`
2. Compare `git rev-parse main` and `git rev-parse origin/main`.
3. Require `git rev-list --left-right --count main...origin/main` to print `0 0`.
4. Create the annotated tag from local `main`, then require `git rev-parse vX.Y.Z^{}` to equal both branch hashes.

Any mismatch leaves the release incomplete. The workflow must repair the branch state and re-verify as needed rather than reporting success or cleaning up the release worktree.

### Documentation contract test

`tests/release-pipeline-skill.test.ts` reads the checked-in skill and treats the publish order as a repository contract. It verifies that local fast-forward integration precedes `git push origin main`, that the post-push fetch/divergence proof precedes tag and Release creation, and that every occurrence of `git push origin HEAD:main` is explicitly prohibitive. This keeps a future skill rewrite from silently restoring the remote-only failure mode.

### Concurrency behavior

If another agent is actively changing the primary checkout, verification may continue in isolation, but publication waits. The release is blocked until the local-first integration and convergence proof can run safely. This trades a delayed release for a deterministic branch history and avoids recreating the v0.18.12/v0.18.13 remote-only divergence.

## Safety

- Resume is content-addressed, not time-based or path-risk-based.
- Any tracked/staged/untracked content change invalidates all cached evidence.
- The verifier never marks an interrupted process green.
- Existing full Playwright, Electron, legal, quality, and build gates remain mandatory.
- Release isolation must not leave the primary local branch behind the branch it publishes.
- Force-push, hard reset, automatic stash, and direct worktree-to-`main` refspecs are not convergence mechanisms.

## Sensitive-content guard and log redaction

The release path has two separate trust boundaries: the candidate tree entering GitHub, and the text emitted while verification/build commands run. Both are guarded explicitly instead of relying on a reviewer remembering a grep command.

### Candidate audit

`scripts/audit-release-safety.mjs` is a pure-enumeration CLI with an importable scanner. It accepts `--base <ref>` (default `origin/main`) and reads the candidate through Git's NUL-delimited path/diff interfaces. The scanner combines:

1. a diff scan for newly introduced bytes (the normal release case);
2. a candidate-tree scan for untracked files and files whose contents are newly reachable from the candidate; and
3. a path scan for blocked debug/session artifacts.

High-confidence secret regular expressions are classified without returning the matched value. Local-path checks compare against the base tree so existing synthetic fixtures do not create noise. The allowlist is small, named, and checked into the script: zero-value bearer fixtures and the repository's own `D:/Git/chill-vibe` examples are permitted, while user-home paths and known external project names are not. Commit metadata, including author/committer emails, is intentionally outside the scanner's input.

The command exits non-zero on any finding or on an enumeration/base-ref error. Its machine-readable `--json` output contains only categories, relative paths, and line numbers; it never includes source excerpts or matched values. The release skill runs it before the version bump and again on the exact candidate tree immediately before the commit.

### Output redaction

`scripts/audit-release-safety.mjs` exposes `redactReleaseLogText()` and a small streaming redactor, shared by the release verifier and packaging script. It masks credential-shaped substrings, home-directory usernames, and the current repository root (including slash/backslash and `file://` variants) while preserving command status and useful relative artifact names. `run-release-verification.mjs` applies it to child stdout/stderr and its own headers; packaging applies it to command/path messages. The child environment is not indiscriminately stripped because provider-specific tests and builds may need it; only the observable output is sanitized. The module stays plain `.mjs` because CI runs the audit before dependencies are installed.

### CI placement

The GitHub release workflow runs the audit after checkout and before dependency installation/build. The local skill runs the same command before any release mutation. This makes a tag-triggered build fail closed even if a local reviewer skipped the skill or a release note was edited after the local audit.

## Reachable history audit

`scripts/audit-git-history.mjs` enumerates `git rev-list --objects --all`, then streams the resulting object ids through one `git cat-file --batch` process. It reuses the release safety content/path rules, keeps only history-relevant categories, and resolves each finding back to introducing/removing commits plus containing refs. Every Git child has a bounded timeout. Diagnostics contain no matched value or source line, and commit metadata is never passed to the content scanner, so author/committer email addresses remain untouched.

The local release verifier and tag workflow run this history audit before the candidate-diff audit. The history scrub itself is performed in an external mirror with a verified bundle backup; rewritten commits/tags preserve author, committer, tagger, messages, and timestamps unless the sensitive blob content forces a new object id.

Force-updating refs is not the same as server-side object destruction: GitHub may continue serving an unreachable commit/blob by SHA from its object database or cached views. After a rewrite, verify the public heads/tags with the GitHub API, record any old object ids that remain addressable, and open a GitHub Support purge request. Closed or third-party pull refs are documented as permission boundaries; they must never be presented as cleaned merely because the default branch is clean.

Windows executable resource patching writes the package version to both fixed and display versions, and sets the product name alongside the icon before archiving. Windows Explorer and the updater must agree. Local builds retain the checked-out version so later published fixes are still offered.

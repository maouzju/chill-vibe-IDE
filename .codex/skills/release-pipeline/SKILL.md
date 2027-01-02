---
name: release-pipeline
description: Audit the current Chill Vibe repo diff for sensitive or irrelevant changes, run release-safety verification, bump the version, commit and push to GitHub, then publish a new GitHub release with the verified Windows zip asset. Use when the user asks for one-stop release work, safe publish, version bump plus release, or wants local changes reviewed before pushing and releasing.
---

# Release Pipeline

Use this skill from the `chill-vibe` repo root when the task is not just “run tests”, but “safely turn the current checkout into a shipped GitHub release”.

Reuse the verification posture from `../chill-vibe-full-regression/SKILL.md`, but own the full release chain: pre-flight → diff audit → final version bump → exact-tree verification → local `main` integration → push/convergence proof → tag/release (server-side build) → asset verification.

**Primary asset path: pushing the `v*` tag triggers `.github/workflows/release-zip.yml`, which builds the Windows zip server-side, uploads the canonical `Chill.Vibe-<version>-win.zip` (spaces normalized to dots), and verifies asset state + download URL itself — normally within ~3–4 minutes.** Do NOT build the zip locally or `gh release upload` manually on the happy path; that wastes minutes and races the workflow (HTTP 404/409). Local build is a fallback only (step 6b).

## Workflow

The linked step files beside SKILL.md are mandatory parts of the Workflow. Read each in full, one at a time, before acting on that step, including on resume. Read every linked file for a step before starting that step. On resume, also read all earlier steps and their files, recheck prerequisites and reuse only valid evidence. Stop on missing or truncated instructions until restored. Apply the rules below throughout. For step 8, maintain each instruction in its owning step file and keep this entry in sync.

1. Pre-flight — inspect repo state and rule out interference before touching anything:
   - Required before any pre-flight action: [Pre-flight, concurrency and workspace checks](preflight.md).
2. Audit the pending diff for release blockers before any commit:
   - Required before starting the audit: [Red CI, hard blockers and prior evidence](blockers.md).
   - **A green local history audit is not proof that GitHub has already destroyed unreachable objects.** After a rewrite, verify the controllable public refs through the GitHub API and query any old object ids (`gh api repos/<owner>/<repo>/git/blobs/<sha> --jq .size` — size only, never the content); if an old commit/blob is still retrievable by SHA, record a GitHub Support purge request and keep the cleanup **unresolved** until server-side purge is confirmed. Closed or third-party PR refs are a permissions boundary; never claim those objects were removed.
   - 用户明确批准历史清理后，先验证外部完整 bundle 和未提交改动补丁，再在外部镜像定点改写；比较各引用末端 tree、作者/日期/消息和未提交内容保持一致。仅对授权引用使用原子推送和逐引用精确 lease，先发布净化后的原远端基线，不夹带尚未验证的本地候选。旧标签更新会触发打包时，先记录工作流状态与旧附件清单，短暂停用该工作流，完成更新后立即恢复原状态并核对旧附件未变。GitHub Support 草稿不等于已提交工单；没有工单回执时明确报告未提交。
   - **Run the full reachable-history audit before the candidate diff audit:** `pnpm release:history-audit --json`. It streams every blob reachable from local heads, remotes, tags, stash, and other refs, reports only category/path/line plus safe object/ref locations, and deliberately does not inspect commit author/committer emails. A finding in any controllable ref blocks publication until that ref is scrubbed or removed, unless the user has explicitly acknowledged that exact finding and authorized a documented risk waiver; a third-party fork ref remains a permissions blocker and cannot be waived by repository maintainers.
   - **A red `history-safety` is only covered by an earlier waiver when the finding count and paths match what was waived.** v0.21.31 shipped with 717 findings described as "the old waived blob"; they were new, and 708 of them were false positives on invented test fixture roots, caused by a scanner change the day before (escaped `\\` paths started matching, and the history audit has no unchanged-baseline to spare old tests). Classify the findings by path prefix first (a repo-external script that reads only the flagged lines and prints the prefix); a prefix that does not exist on this machine is a scanner defect to fix red→green, not something to waive or rewrite history for. Since v0.21.32 the scanner checks invented `D:/Git/<name>` / `C:/Users/<name>` roots in tests against the local disk, so a non-empty history set should now mean real names only.
   - **Run the fail-closed sensitive-content audit first, before any version bump or release mutation:** `pnpm release:audit --base origin/main --json`. **Do not write the `pnpm <script> -- --flag` form** — this repo's pnpm forwards the `--` itself, so the script receives a literal `--` argument and dies with `Unknown argument: --` / exit 2 before scanning anything (v0.20.8 lost a round-trip to it; the same trap already bites `pnpm test --files=`). The same rule applies inside `scripts/run-release-verification.mjs`: its audit-stage argument arrays must not carry a standalone `--` either — keep `pnpm release:history-audit --json` and `pnpm release:audit --base origin/main --json` in sync with the workflow and guard test. It scans changed tracked files and non-ignored untracked files relative to the resolved base, plus any release-notes file; it does not inspect commit author/committer emails (personal email is not a release-safety signal). A missing/unresolvable base, unsafe symlink, oversized/unscannable file, credential-shaped value, newly introduced personal/external path, or debug/session artifact blocks the release. Findings may contain only category, relative path, and line; never copy a matched token, source line, raw diff, or child-process output into notes/logs.
   - Required before assessing the candidate: [Base selection, final candidate rescans and rendered diff](candidate.md).
   - treat obvious test fixtures like `sk-test` as expected only if they stay inside tests. **盘根 tmp 目录下的具体文件路径（盘符 + `/tmp/` + 文件名）会被 `release:audit` 判 `machine-path`**（测试白名单只放单段盘根、编造用户名/项目名下的合成根目录；SKILL.md 这类非 tests 文件不放行任何具体盘符路径）；v0.22.45 新测试夹具写了这种 tmp 下的 png 路径，命中 4 行，改成同文件已有的 `C:/Users/demo/...` 合成用户路径即可，不要为此改扫描器白名单。审计同时扫工作区和索引，修完先 `git add` 该文件再复扫。
   - **judge local paths and usernames against the remote baseline, not against a regex.** This repo legitimately carries `D:\Git\chill-vibe` in dozens of test fixtures, so a raw grep drowns you in false positives while a genuinely new leak hides in the noise. Diff instead: `git grep -l <token> origin/main` — zero hits on the remote plus hits in the candidate is the finding. That is how v0.19.0 caught a bench script hardcoding `C:/Users/<name>/AppData/...` into a public repo.
   - Required before starting code review: [Node pre-check, quality, parallel correctness review and UI scope](correctness.md).
   - Required before deciding UI coverage (run the triage even for apparent non-UI changes): [Playwright triage and affected specs](ui.md).
   - Required before closing the audit or bumping the version: [SPECs, test registration, candidate scope, audit completion and baseline comparison](evidence.md).
3. Set the final release version after the audit and before the final verification:
   - **default to the next patch version. "This release has a lot of features" is NOT a reason to bump the minor.** The owner reserves the minor position for two things only: a major *stability* milestone (v0.19.0 moving the whole backend into a utilityProcess is the reference case), or a batch of accumulated patch releases that deserves a marker. v0.20.0 was bumped on feature volume — new board UI plus a never-working MCP surface finally connecting — and the owner corrected it on the spot. When in doubt, ship a patch: an extra patch costs nothing, a premature minor spends a milestone slot. An explicit owner request for a minor (v0.21.0: "前进到0.21") overrides this default.
   - update `package.json` and any other repo-owned version references that must stay in sync
   - **Edit the version with a byte-exact, single-line replacement — never `sed -i`, and verify with `git diff --stat` before anything else.** `package.json` in this repo is CRLF, and MSYS `sed -i` rewrites every line ending in the file: v0.20.23's one-digit bump came back as `160 insertions(+), 160 deletions(-)`, which would have buried the real change and churned the whole file in the release commit. The trap has a second layer — that file also carries **one** line ending in a bare LF instead of CRLF (`    "version":  "0.20.22",`, with two spaces after the colon), so a CRLF-assuming replacement fails to match at all. Read the actual bytes first (`od -c`), replace the exact single line, then require `git diff --stat package.json` to report exactly `1 insertion(+), 1 deletion(-)`. Any other number means stop and restore. The same trap bites any tool that rewrites a whole file: a Python `open(..., newline='')` write after a universal-newlines read silently converts the entire file to LF — it hit this very SKILL.md during the v0.20.23 retrospective, one commit after the lesson was written.
   - stage the version bump together with the already-audited product changes
   - rerun `pnpm release:audit --base origin/main --json` after the version edit; a green pre-bump audit does not cover generated release notes or newly created files
   - the final release verifier fingerprints the complete tree, so changing the version after verification would invalidate every cached gate and force another full pass
4. Verify the final versioned tree — a release warrants the release posture from `../chill-vibe-full-regression/SKILL.md`:
   - Required before starting or resuming verification: [Resume checks, full release gate and fingerprint rules](gate.md).
   - Required before launching or interpreting the gate: [Runtime, resource limits, unchanged tree and failure handling](runtime.md).
5. Integrate into local `main`, push, prove convergence, tag, and **immediately create the release** (order is load-bearing):
   - Before committing, including on resume, repeat [concurrency checks](preflight.md) and [exact-tree checks](gate.md). Require the verified index tree, no unstaged or untracked files and a matching commit tree before push. Stop if evidence is missing or the candidate changed.
   - write a concise release-oriented commit message and commit only the intended verified files. If the commit was created in a release worktree, record its branch and commit hash, then return to the primary checkout.

     - **在共享检出里按显式路径暂存，绝不要 `git add -A`。** 同一工作区里另一个会话的切片可能在门禁结束后才落盘（本版 20:59:31 出现 6 个未跟踪文件，21:00:51 又改了 8 个跟踪文件），`git add -A` 会把它们的未跟踪文件卷进发布提交。发现后回收：`git reset --soft HEAD~1` → `git restore --staged <外来路径>` → 重新提交，外来文件保持原样；提交后用 `git show --stat` 对照审计路径集逐行核对。
   - before publication, fetch `origin/main` again and require it to still equal the recorded remote base. If a release worktree was used, require local `main` to still equal its recorded local base; if the candidate was committed directly on local `main`, require `main` to equal the verified candidate commit. Also require the primary checkout to have no unmerged paths or unrelated dirty files. If an expected ref moved or the checkout cannot safely integrate, stop, reconcile, and rerun verification for the changed fingerprint.
   - advance the primary local branch first: when a release branch was used, run `git merge --ff-only release/v<version>` from the local `main` checkout. If fast-forward is impossible, do not bypass it with a direct refspec; reconcile the history deliberately and re-verify.
  - **When step 2 rewrote unpushed local commits** (a finding removed from a blob that only local `main` reached), fast-forward is impossible by design: the old `main` commits are not ancestors of the replayed branch. The verified path is: keep the replayed branch in the release worktree, let the gate pass there, then run `git -C <primary> reset --keep release/v<version>`. `--keep` aborts if a file that differs between old and new HEAD has local changes, and it leaves unrelated WIP untouched, so it is the safe way to move a dirty primary checkout. Re-run `pnpm release:history-audit --json` on the primary afterwards.
   - when the primary checkout contains the same uncommitted candidate that was verified and committed in the release worktree, compare the complete dirty path set and normalized file contents before cleaning the duplicate. Preserve a repo-external patch for tracked changes, then remember that `git reset --hard` does **not** remove duplicated untracked additions: remove only the individually verified untracked paths already secured in the release commit before the `--ff-only` merge. Never use a broad clean command here.
   - **When the primary checkout holds another session's idle, uncommitted WIP that overlaps a release file, the `--ff-only` merge refuses.** v0.21.32 had one overlapping file (WIP untouched for over an hour). What worked without stashing the whole slice: save `git diff --binary` for all tracked WIP plus that one file to a repo-external folder, prove the single-file patch applies with `git -C <release-worktree> apply --check`, then `git checkout -- <file>`, `git merge --ff-only`, `git apply` the patch, and require the `+`/`-` lines of the new `git diff -- <file>` to equal the saved patch. If `--check` fails, or the WIP is still being written, the release is blocked.
   - push only the local branch ref: `git push origin main`. **Never use `git push origin HEAD:main` from a release worktree or detached checkout.**
   - immediately run `git fetch origin main`, require `git rev-parse main` to equal `git rev-parse origin/main`, and require `git rev-list --left-right --count main...origin/main` to return `0 0`. In PowerShell, parse the two counts with `@((git rev-list --left-right --count main...origin/main).Trim() -split '\s+')`; do not compare against single-quoted `'0`t0'`, because PowerShell leaves the backtick literal there and can falsely block a converged release. A release is not publishable while the normal local workspace is ahead, behind, or diverged from the remote branch it just updated.
   - create the annotated tag from synchronized local `main`: `git tag -a v<version> -m "v<version>" main`. Require `git rev-parse v<version>^{}` to equal both branch hashes, then `git push origin v<version>`.
   - **推送 main 之后、打 tag 之前，本地 main 若又出现新提交（例如用户中途合并一笔修复并说「一起发布」），不要给旧提交打 tag。** v0.22.45 在门禁绿、main 已推送后收到 `8e224212 fix(codex): …`：先对新切片跑正确性审查与窄测，修掉 `release:audit` 命中（新测试夹具用了 tmp 目录下的具体文件路径，不在合成路径白名单，改成 `C:/Users/demo/...` 合成用户路径），把修复并入未推送提交，再对新 HEAD 完整重跑 `pnpm test:release`（旧门禁指纹作废），推送并确认收敛后才打 tag。v0.22.62 的变体：候选提交在发布分支上、门禁运行期间另一个会话把新切片提交到本地 `main`；把发布提交 rebase 到新 `main`，对新切片跑窄测、`release:audit` 和 `release:history-audit`，再整轮重跑门禁后才推送。截图更新跑（`--update-snapshots=all`）在机器负载高时可能多例在 `page.goto` 30 秒超时（断言尚未执行），先看日志确认是加载超时再用 `--workers=1` 重跑，不要放宽用例超时。
   - write concise notes to a repo-external temporary UTF-8 file, audit them with `pnpm release:audit --base origin/main --notes-file <notes-file> --json`, then **immediately after the tag push:** `gh release create v<version> --verify-tag --title v<version> --notes-file <notes-file>`. Never pass release-note text through `--notes` or paste a raw diff/token into the command line or process list.
   - Why immediately: the tag push already started `release-zip.yml`, and its "Remove stale in-progress zip assets" step does `gh api releases/tags/<tag>` — it hard-fails with HTTP 404 if no release exists yet (v0.17.8 and v0.17.11 both died here after 3+ min of server build). Recovery is cheap (`gh release create v<tag> --verify-tag --notes ...` then `gh run rerun <failed-run-id>`), but the right order avoids it entirely.
6. Let the workflow deliver the asset, then verify:
   - Required before monitoring or recovering the upload: [Asset verification and fallback](asset.md).
7. Restart the active repo runtime before handoff:
   - follow `AGENTS.md`; prefer `pnpm dev:restart`
   - if step 4 stopped an unrelated `5173` owner under explicit user authorization, restore it **here**, from the recorded launch commands (the `suspended-servers.json` → `restore-servers.ps1` pattern), and keep the restored-process record next to the release evidence. v0.20.16 wrote the restore script at 09:47 and nobody ran it until after publication — two unrelated dev servers stayed down all day. Check that port `5173` is free and every candidate Playwright run has finished before restoring.
   - **skip the restart if the concurrency check (step 1) found another active agent** — never restart the shared dev runtime while another agent is working
   - remove any release worktree created in step 1 only after local `main`, `origin/main`, and the release tag have passed the equality checks and the release asset is verified
8. Retrospect and update this skill (mandatory, see Skill Self-Maintenance):
   - First read [Skill Self-Maintenance](maintenance.md).
   - review the run you just did: where did reality diverge from this document? Which step was wasted, wrong, missing, or only survived thanks to improvisation?
   - apply the resulting edits to this SKILL.md before handoff — a release is not finished while the skill still describes a flow you did not actually follow
   - 在 Windows 上运行 skill 校验器时使用 `python -X utf8 <skill-creator>/scripts/quick_validate.py <skill-dir>`；其默认 `read_text()` 可能按 GBK 解码中文文档，解码失败不代表文件损坏。

## Audit Rules

- Do not assume “no leak” because the diff looks code-like. Search for:
  - real secrets or keys
  - bearer tokens or auth headers
  - local machine paths such as `C:\Users\...` or `D:\...`
  - temp/debug leftovers (`console.log`, `debugger`, scratch docs, throwaway fixtures)
- 在 Windows PowerShell 5.1 中筛查中文时用 `git diff -U0 -- src shared | Where-Object { $_ -match '^\+.*[一-龥]' }`，并对已知中文行做阳性对照。默认编码下管道再接原生 rg 可能只收到问号，零命中不代表已完成检查。
- **New user-visible copy must come from `shared/i18n.ts` with both a zh and an en value.** No gate catches a literal pasted into JSX: v0.20.2 shipped `<span>{text.automationBoardTitle}（实验性）</span>`, which renders "Automation Board（实验性）" in the English UI. Typecheck, lint, Node tests and every screenshot (taken in one language) stay green. Grep the diff for CJK characters inside `src/**/*.tsx`, `src/**/*.ts` and `server/**/*.ts` (provider-generated Markdown links and notices are visible copy too; check both languages even when tests already assert both labels) — outside `shared/i18n.ts` and code comments, a hit is almost always this bug.
- Expected test-only placeholders are acceptable when they are fake and obviously scoped to tests.
- Review deleted files too; make sure a deletion is intentional, not accidental.
- If unrelated files slipped in, unstage or revert them before the release commit.

## Verification Rules

- Prefer repo scripts over ad hoc commands.
- Use the release posture from `../chill-vibe-full-regression/SKILL.md`.
- If a verification command fails, do not publish anyway unless the failure is clearly a pre-existing harness issue and you can explain why the release remains safe.

## Versioning Rules

- Default bump: patch. Minor is reserved for a major stability milestone or a marker over many accumulated patches — never for feature volume (see Workflow step 3).
- Tag format: `v<package.json version>`.
- CLI compatibility pin: before tagging, if this release was verified against a newer Claude Code / Codex CLI, update `compatibleCliVersions` in `shared/cli-compat.ts` (it drives the Settings → CLI 兼容版本 one-click download). Each entry is a range: bump `version` (recommended build = range max) and leave `minVersion` alone unless this release's code starts depending on a flag/protocol field/tool that older CLIs lack — CLIs inside `[minVersion, version]` are never nagged to update. Cheap diff before bumping: `--help` diff old vs new, `codex app-server generate-json-schema` diff, and `scripts/probe-codex-tool-schema.mjs` tool-list diff. Verify with `claude --version`/`codex --version`, `scripts/probe-codex-app-server.mjs`, and one `claude -p --output-format stream-json` turn; list the pinned versions in the release notes.
- Keep the release title equal to the tag unless the user asked for a different naming scheme.
- Release notes can be concise and derived from the audited diff summary; do not paste huge raw diffs.

## GitHub Release Rules

- Server-side build via `release-zip.yml` is the canonical asset path; a green workflow run is the asset verification.
- Local `main`, `origin/main`, and the annotated release tag must resolve to the same commit before the release is created. Remote-only success is a failed release handoff.
- Confirm the release asset actually exists after the run; do not trust command success alone.
- In the final handoff, report:
  - commit hash
  - pushed branch
  - new version
  - tag
  - GitHub release URL
  - final downloadable asset URL (and local zip path only if the fallback was used)

## Skill Self-Maintenance
   - Required before editing this skill at step 8: [Skill Self-Maintenance](maintenance.md).
## Release Pitfalls / Fast Recovery

Always protect the gate: batch candidate fixes before restarting; a mid-gate change invalidates the evidence. Never run Playwright alongside `pnpm test:quality`, even with a separate port. Verify smoke evidence belongs to this run.
- Windows test trap: `const env = { ...process.env }` is a plain case-sensitive copy, so `env.SystemRoot` is `undefined` when the real key is `SYSTEMROOT`, and a PATH built from it becomes `//System32` — `where.exe` then fails and `resolveCommand` returns `undefined` for every `.cmd` shim. Read system variables from `process.env` directly (v0.22.64, `tests/project-accounts.test.ts`).
- Before handoff:
- Clean up release scratch files before final handoff (`.tmp-release-notes-*`, `.tmp-gh-upload-*`, `.tmp-curl-*`) unless they are intentionally needed for audit evidence.
- If the full Playwright gate has one isolated timeout while the rest of the run passes, rerun the affected spec through `scripts/run-playwright-specs.ps1 -Specs <spec>` on a free `PW_PORT`; record both the full-run count and the focused rerun instead of accepting or hiding the failure.

Read only the relevant recovery section when its condition applies. Current workflow rules take precedence; prior releases do not grant approval.

- PowerShell arguments, quoting, uploads with spaces, line endings → [Shell and files](references/recovery.md#shell-and-files).
- Gate stalls, cancellation, ENOSPC, Playwright baseline or shifted snapshots → [Gate and baseline](references/recovery.md#gate-and-baseline).
- Smoke checks or truncated audit results → [Audit evidence](references/recovery.md#audit-evidence).
- Authentication, network errors, drafts or missing assets → [GitHub and assets](references/recovery.md#github-and-assets).
- Replacing installed files → [Installation](references/recovery.md#installation).

[Suggested Prompt Shapes](examples.md) (invocation examples only).


This skill maintains itself. Step 8 of the Workflow is not optional: every run ends with a retrospective edit pass over this file. History shows why — the "push tag → create release immediately" rule and the concurrency worktree rule both sat in the pitfall list for multiple releases while the main Workflow kept teaching the outdated local-build flow, and agents following the main flow re-hit the same failures.

Classify every lesson from the run before writing it down:

- **It changed how the release should be done** (a step order, a command, a decision rule) → edit the Workflow step itself. Never record a flow change only as a pitfall bullet; that is how the main flow drifts.
- **One-off with a reusable recovery** → update the matching symptom in [recovery](references/recovery.md). Keep historical versions and postmortems out of the active checklist.
- **A recorded pitfall no longer applies** (the main flow now prevents it, or the referenced tool/workflow changed) → delete it. Stale pitfalls are as harmful as missing ones.

Guardrails:

- Keep the recovery index under ten entries. Merge by symptom. If a version-specific example must be retained, put it only in [history](references/history.md), never below Suggested Prompt Shapes.
- Also check for silent drift even on a clean run: do the commands and file paths this skill references (`.github/workflows/release-zip.yml`, `package.json` scripts like `test:release` / `electron:build:zip`, `gh` invocations) still exist and behave as described? If the repo moved, move the skill.
- If the release commit/tag is already pushed, make the skill update a separate follow-up commit so the shipped tag stays immutable. Otherwise fold it into the release commit.
- **Never write a machine-specific path (another checkout's `D:\Git\<name>`, a `C:\Users\<name>` dir) into this file when recording a lesson — describe it as "another unrelated checkout".** v0.20.13's retrospective wrote the port-owner's repo path into the pitfall list; the follow-up docs commit was already on `origin/main` before anyone ran `release:history-audit`, so from v0.20.14 on the `history-safety` stage is permanently red on that blob (`external-project-path`) unless the public history is rewritten. Scrubbing the current tree does not clear it. Run `pnpm release:audit --base origin/main --json` on the retrospective edit before committing it, exactly like product code.
- Release-specific traps belong here, not only in `AGENTS.md`.

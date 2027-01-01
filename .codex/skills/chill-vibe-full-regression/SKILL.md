---
name: chill-vibe-full-regression
description: Run Chill Vibe's repo-local broad regression workflow. Use when working in this repo and the user explicitly wants a comprehensive validation sweep, release verification, or test automation, or when you judge a risky change needs wider coverage than the narrow proving test.
---

# Chill Vibe Full Regression

Use this skill from the `chill-vibe` repo root. Favor the repo scripts over ad hoc commands so Playwright and Electron checks stay aligned with the desktop runtime this app ships. This skill is opt-in broad coverage, not a mandatory finish gate for every risky edit.

## Workflow

1. Write or update the narrowest relevant test before changing production code.
2. Run that narrow test first and confirm it fails when fixing a bug or regression.
3. For routine changes, run the narrow proving tests and `pnpm test:quality` as specified in AGENTS.md. A risk label alone does not trigger a full sweep.
4. When broader verification is in scope, choose the smallest matching sweep:
   - `pnpm test:quality` for lint and type confidence.
   - `pnpm test:risk` for broad runtime coverage without a production build.
   - `pnpm test:release` only when the user asks for full verification, release validation, or a build-confirmed handoff. It records exact-tree stage evidence and resumes green stages only while the working-tree fingerprint is unchanged.
5. Restart the active runtime with `pnpm dev:restart` only when the user wants a runtime restart or the handoff specifically needs a live runtime check.

## Command Set

- `pnpm test:quality`: ESLint plus TypeScript checks.
- `pnpm test`: manifest-registered Node tests launched as isolated files with bounded concurrency.
- `pnpm test:playwright`: full Playwright browser-flow coverage through `scripts/run-playwright-specs.ps1`.
- `pnpm test:electron`: real Electron runtime plus release responsiveness coverage through one `scripts/run-electron-runtime-tests.ps1` session.
- `pnpm test:risk`: quality checks, Node tests, Playwright flows, and Electron runtime smoke coverage.
- `pnpm test:release`: history safety, candidate safety, legal, quality, Node, full Playwright, Electron, production build and chat performance checks with per-stage logs and exact-tree resume.
- `pnpm test:full` / `pnpm verify`: compatibility aliases for `pnpm test:release`.
- `pnpm dev:restart`: restart the Electron runtime used for local development in this repo.

## UI Guardrails

- Verify light and dark themes for any UI change.
- For layout changes, verify both desktop and narrow widths.
- Use `pnpm test:playwright` instead of bare `playwright test`.
- For Git-related UI work, include the switch flow in `tests/git-tool-switch.spec.ts` so the card is changed to `Git` through the model picker before asserting the Git tool behavior.
- Extend `tests/theme-check.spec.ts` when adding or restyling a theme-sensitive surface.

## Electron Notes

- This product is Electron-first. A listener on `5173` is usually the Electron renderer dev server, not proof of a separate web product.
- Keep `CHILL_VIBE_DATA_DIR` and `CHILL_VIBE_DEFAULT_WORKSPACE` overrides intact in runtime tests so temporary Git repos and state directories stay isolated.

## Failure Triage

- Start from the failing layer instead of rerunning everything blindly.
- If only a Node test is failing, fix and rerun that narrow test first, then return to the broader sweep you actually need.
- If only a Playwright spec is failing, rerun that spec first through `scripts/run-playwright-specs.ps1`, then return to the broader sweep you actually need.
- If the Electron smoke fails, inspect `.chill-vibe/test-electron-dev.stdout.log` and `.chill-vibe/test-electron-dev.stderr.log`, fix the runtime issue, then rerun `pnpm test:electron` plus whatever broader sweep the task still calls for.

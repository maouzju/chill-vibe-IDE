# Cross-Provider Context Transfer — Tasks

1. [x] Write requirements/design/tasks before production changes.
2. [x] Add red-first reducer and replay tests.
3. [x] Add `contextTransfer` schema, state normalization, archive, and restore support.
4. [x] Implement model-selection anchoring and switch-back restore.
5. [x] Implement dialogue-first `model-transfer` seeded replay for pending Codex transfers.
6. [x] Run focused tests and `pnpm test:quality`.
7. [x] Build the Windows Electron zip payload and restart the active Electron development runtime.

## 2026-12-17 — Original evidence on transfer to Codex

- [x] Reproduce the per-field and total cuts, shortened disk previews and unsearchable overflow.
- [x] Pass the one-shot transfer through request validation and merge matched native evidence.
- [x] Fit the target limits; archive overflow for the target thread and test isolation and paging.
- [x] Verify against the original local transcript, an isolated real CLI, focused tests, quality and packaging.

Local replay of a stopped Claude run: 76/76 text results (304,715 characters), 2/2 tool images,
1/1 user image and 4/4 dialogue texts matched. No private transcript was sent to a provider.
The synthetic loopback probe (Codex 0.177.3) verified a 329,020-character result and an image
on the wire and no duplicate on native resume. Dark/light model switch tests, request/telemetry,
archive and provider guards, quality and Windows ZIP passed.

## All model switches

- [x] Prove all six directions and the A → B → C → A gap, including no-send hops.
- [x] Generalize the transfer envelope, source readers, native return and delta cursors.
- [x] Wire every target's input and archive, preserving isolation, history and normal resumes.
- [x] Exercise real CLIs via loopback, browser switching and focused regression; verify build.

2026-12-17: `scripts/probe-model-transfer.mjs` checked first send and follow-up on each directed
pair with synthetic input and real CLI processes. The Gemini follow-up also changed model.
Offline comparisons included 76 original Claude text results plus two tool images in both
directions out of Claude, 58 long Codex results to Claude, and 86 long Gemini results to
Codex (0 with the wrong isolated profile, 86 after using the native session home candidates).
The 44 headless model/stream cases include all six switches in light and dark themes.

- [x] Release review: verified pinned multi-hop returns, a changed endpoint and retrieval of a trimmed upload whose caption fits the target window.

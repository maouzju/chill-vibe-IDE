# Cross-Provider Context Transfer — Design

## Overview

Add a lightweight persisted `contextTransfer` anchor to chat cards. It records the most recent
alternate provider/model/session that owns the visible conversation context. Model selection still
invalidates incompatible active sessions, but it no longer forgets where the conversation came
from.

The first send without a matching target session uses `model-transfer` replay. The bounded
renderer prompt remains the compatibility fallback. For a model handoff the backend
assembles the original evidence before sending instead of using that preview.

### Initial Codex handoff (2026-12-17, generalized below)

- Only a real new cross-provider Codex turn carries an optional request-only transfer payload.
  Keep the latest input separate, including empty continuation and persistent mode. No extra state
  snapshots, no new provider session IDs, no changes to ordinary sends, resumptions or usage.
- Merge the card's existing earlier archive and current records by message ID. In the backend
  stream the anchored Claude JSONL; accept only the expected session, workspace and main-thread
  tool IDs represented on the card. Match by tool ID, never by order. Select tool input/result
  blocks, not raw JSONL or thought blocks. A missing result falls back to card data. Do not send
  native file contents through renderer IPC or back into state.json.
- Use a conservative text budget from the destination CLI's local model limits and configuration,
  reserving room for instructions, media and new work. Codex 0.177.3 loopback accepted 920k
  characters but rejected 1.2M before sending (limit 1,048,576). This budget is not a usage reading.
  Keep entries whole, prefer opening and dialogue then recent tools, and emit in original order.
- Expose overflow in the existing archive MCP, with paged reads for a single very long result.
  Bind only the overflow to the new Codex thread and workspace, separate from the board's scroll
  history. Resume reopens that archive without retransmitting history. No backup of private blocks.
  The original Claude file remains read-only; cannot recover data already absent from both sources.

### All providers and return trips (2026-12-17)

- One optional request-only model transfer carries the current source, other parked native
  references, relevant messages, latest input and (only on return) the existing sync cursor.
  No provider-specific switch list by model name. Compatible same-CLI changes keep the native ID.
- Park only tagged sessions. Reuse providerSessions and route sync keys, including the timestamp
  fallback. Preserve pending cursors on an intermediate switch. Discard stale untagged references
  and invalidate against endpoint changes. Keep cursors across archive/restore, clear on reset.
- The backend reads only matching main-thread activities. Claude uses tool_use_id, Codex prefers
  item_completed.item.id (not the outer function call ID), Gemini uses toolCalls[].id after
  rewind/replace handling. Guard native ID and project. Never ingest arbitrary paths from output.
- Share the chronological packer and read-only search/paged read tools. Allow a smaller budget on
  unknown, local and already-running targets. Transfer screenshots by the destination's supported
  image path or the read-only archive, not pasted base64. Separate archives by provider, workspace
  and native thread, and merge later overflow instead of replacing it. Keep existing Codex archives.
- The source remains untouched. No change to telemetry, pricing, authentication or permission
  settings. A provider's own truncation or missing native files cannot be reversed.

## Data shape

`ChatCard` and `SessionHistoryEntry` gain an optional field:

```ts
contextTransfer?: {
  sourceProvider: Provider
  sourceModel: string
  sourceSessionId?: string
}
```

The field is optional for backwards compatibility. Persistence normalization accepts only known
providers and normalized non-empty model/session strings.

## Model selection

When the effective provider/model changes on a non-empty chat:

1. Keep the existing native-session invalidation guard. Within one CLI, switching a tagged
   non-local chat between compatible model names resumes that thread instead.
2. If the current card has a native session, store its provider, effective session model, and id as
   `contextTransfer`.
3. If the card is already waiting to transfer and has no target session yet, preserve the older
   anchor instead of replacing it with an empty intermediate selection.
4. If the selected provider/model matches the anchor, restore the anchored native session and swap
   the current matching session back into the anchor when available.

Tool-card selection does not create transfer metadata.

## Request construction

`buildSeededChatPrompt` gains an explicit replay mode:

- `fallback` (default): current bounded behavior, including the small prompt budget.
- `model-transfer`: meaningful user/assistant prose is protected from total-budget eviction;
  structured-only entries remain bounded/disposable.

`resolveChatReplayMode` selects `model-transfer` whenever the card carries a `contextTransfer`
anchor and no provider-native session matches the requested target model — in every direction
(Codex→Claude, Claude→Codex, and same-provider model switches). The provider check that originally
gated this on Codex alone was removed on 2026-07-28 (pitfall 226).

Once the CLI emits its new session id, the active `sessionId/sessionModel` match the card model, so
subsequent sends resume normally and do not seed again. The alternate anchor remains available for
an explicit switch back.

### Single entry point (2026-12-17)

`resolveChatRequestPayloadForCard` in `src/chat-request-seeding.ts` owns the model transfer,
bounded fallback and return delta. New sends and seeded recovery call the same resolver;
ordinary native resumes and checkpoints do not carry a second copy of history. A returning
session's recorded usage limits the incremental evidence budget. The provider percentages
still come exclusively from real CLI readings.

## Persistence and history

- State normalization preserves valid transfer metadata and drops malformed legacy values.
- Archiving and restoring preserve the anchor, parked model IDs and unconsumed cursors.
- Reset/new conversation clears the anchor.
- Park the card's pin with each provider, not on the next provider. Verify a parked session's route fingerprint on return, including after an archive restore. Never store credentials on the card.
- When dialogue fits but an earlier upload was trimmed from the renderer request, keep that upload reachable through the transfer archive. Already included pictures need no second reference.

## Testing

1. Reducer red-first test: Fable → Sol stores a return anchor and clears the incompatible active
   session; switching back restores the Fable session.
2. Seeding red-first test: hundreds of recent structured activities cannot evict the earliest
   meaningful dialogue in `model-transfer` mode, while fallback mode remains bounded.
3. Persistence tests: transfer metadata survives normalize/archive/restore and malformed metadata
   is discarded.
4. App helper test: pending transfers and returning deltas use the same backend regardless of target.

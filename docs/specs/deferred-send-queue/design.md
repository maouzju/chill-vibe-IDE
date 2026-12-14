# Design — Deferred Send Queue

## Scope

Persist the queue on its owning `ChatCard` so the existing app-state save/restore path carries it across renderer reloads and full IDE restarts. Keep the current renderer ref as the low-churn dispatch cache, but make every queue mutation update both the cache and the persisted card field through the reducer.

## State

Add a shared `queuedSendRequestSchema` and a `queuedSends` array on `chatCardSchema`:

- each item has `id`, `prompt`, and `attachments`
- `createCard()` defaults the field to an empty array
- persisted-state normalization restores valid items, drops malformed/empty entries, and defaults legacy cards to an empty queue
- uploaded attachment metadata is persisted with the prompt; image bytes remain in the existing attachment store

`App.tsx` keeps the existing per-card `queuedSendRequestsRef` and lightweight React summaries for dispatch/UI performance. `commitLoadedState()` repopulates both from `queuedSends`, and enqueue/dequeue/cancel mutations synchronously update the ref, summary, and reducer state before requesting an immediate save.

## Sending behavior

1. `ChatCard` uploads pending image attachments exactly like a normal send before handing the request to `App.tsx`.
2. `onSend` accepts an optional mode:
   - `auto`: idle cards send now; streaming cards interrupt and send now unless a special case must wait
   - `defer`: always enqueue for a streaming card; idle cards may send normally
   - `interrupt`: send immediately, stopping the running stream if needed
3. Ordinary click and Enter use `auto`, so a normal running-card send behaves like send-now/interruption.
   A `user-interrupt` completion clears the active provider session before dispatching the queued follow-up. The normal sessionless replay path then seeds the fresh request from the settled visible transcript, including any partial assistant text that survived the interrupt. This avoids racing Codex `thread/resume` against a rollout file that is still empty or being finalized.
4. Send-button right-click uses `defer` and prevents the browser context menu.
5. Ask-user follow-up sends keep their existing immediate-stop behavior, including restored ask-user cards whose old stream may not emit a final `done` event after `stop`, or whose stale stream id is already missing from the backend.
6. Ordinary left-click/Enter interrupts use the same safety principle: after requesting stop, arm a short fallback keyed to the interrupted `streamId`. If `done` is missing and the card still owns that exact stream, finalize it locally and dispatch the queued follow-up. If normal completion or a newer stream already took ownership, the fallback is a no-op.
7. `/compact` follow-ups submitted through the ordinary send path continue to wait until compaction finishes. The wait is gated on `shouldWaitForCompactionBeforeSending()`, which only fires for a **manual** boundary (`getCompactBoundaryTrigger(...) === 'manual'`). The auto-compaction boundary that `createAutoCompactionBoundaryMessage()` injects mid-stream stays the latest user message for the rest of that run, so keying the wait on "is a compact boundary" (the pre-2026-08-16 behaviour) silently queued every ordinary send for the remainder of a long stream. The queue's explicit `interrupt` mode is the escape hatch: it bypasses the compact-boundary wait, requests stop, and dispatches the queued prompt. This prevents a stale stream plus a persisted `/compact` boundary from trapping **Send now** in a dequeue/requeue loop.
   Since 2026-11-12 `shouldWaitForCompactionBeforeSending()` takes the card's current `streamId` as a third argument and also fires for one kind of hidden auto boundary: the one the app creates when it compacts **before** sending (`docs/specs/context-usage-auto-compact`). `markAppAutoCompactRun()` stamps that boundary with `meta.compactRunStreamId`, and the wait applies only while that id equals the card's current `streamId`. The stream id changes as soon as the turn ends, so the boundary stops gating sends on its own and cannot reintroduce the 2026-08-16 "everything turns into a deferred message" failure; mid-stream auto-compaction boundaries carry no such stamp and still never make sends wait. Rejected: a runtime ref that remembers "this card is auto-compacting" — stop, error, retry and conversation-reset paths add up to eight-plus cleanup points, and missing one leaves a card that can never send again.
8. When a stream reaches `done`, `error`, or `Stream not found`, `dispatchNextQueuedSend()` starts the next queued item.
9. Startup hydration restores the queue but does not dispatch merely because the restored card is idle. A resumed interrupted stream still reaches the normal completion path and dispatches FIFO; otherwise the restored controls remain available for an explicit user choice.
10. Conversation reset and card/workspace removal clear the owning queue. Moving a card preserves it because the data travels with the card.

## UI

`ChatCard` receives a queue summary and two actions:

- `queuedSendSummary?: { count: number; nextPreview: string }`
- `onCancelQueuedSends?: () => void`
- `onSendNextQueuedNow?: () => void`

The composer renders a quiet status row above the input:

- count + preview
- **Send now** text button
- **Cancel** text button
- a hover tooltip on the send button that explains left-click sends now and right-click sends later while the card is running

Use existing theme tokens and subdued composer-note styling so the queue does not become louder than message content.

## Individual edits and pane width

Render the card queue and use a temporary editor separate from the composer draft. Apply changes by request ID against the latest runtime queue. Keep one in-memory edit lock per card; only a terminal release blocked at the head records a due turn. Discard on unmount and clear locks on cancellation/reset or restore. When releasing a due turn check the current owner, head and running status. A paused turn does not survive restart.

Size the composer by its container, not the viewport. Reuse the existing textarea and its width observer so resizing and typing follow the same height and focus rules.

## Validation

- Add focused Playwright coverage for:
  1. left-click while streaming stops the current answer and sends immediately
  2. right-click while streaming queues
  3. queued message can be cancelled
  4. queued message can be sent now
  5. queued FIFO sends after stream completion
  6. left-click send still dispatches when stop receives no `done` event
  7. a queued follow-up behind `/compact` can still use **Send now** to interrupt and dispatch
- Add focused unit coverage proving:
  1. a queued prompt and its attachment metadata survive save/load normalization
  2. legacy and malformed persisted queues normalize safely
  3. loaded queues rebuild the runtime cache/summary without auto-dispatch
- Run the focused spec via the repo Playwright wrapper.
- Run `pnpm test:quality` to prove TypeScript/ESLint.

# Design: Codex Multi-Agent UI Parity

## Reference behavior

The implementation follows Codex CLI `0.144.1` rather than the older screenshot-oriented first slice.

Codex keeps a per-thread event store, recognizes v2 `subAgentActivity` items, separates root and child notifications by `threadId`, and derives a bounded `/agent` status view from recent child activity. Chill Vibe will reproduce those behavioral contracts in its existing app-server stream architecture.

## Data model

Extend the existing `agents` structured activity without changing the persisted card schema.

```ts
type StreamAgentEntry = {
  threadId: string
  nickname?: string
  role?: string
  path?: string
  status: StreamAgentStatus
  message?: string | null
  activity?: string[]
}

type StreamAgentsActivity = {
  itemId: string
  kind: 'agents'
  status: 'completed'
  view?: 'toolCall' | 'status'
  tool?: StreamAgentTool
  callStatus?: StreamAgentToolCallStatus
  prompt?: string | null
  model?: string | null
  reasoningEffort?: string | null
  agents: StreamAgentEntry[]
}
```

`view` is optional so saved first-slice payloads remain valid and default to `toolCall`. A live panel uses `view: 'status'`, a stable `itemId`, and agents filtered to the currently running set.

## Server-side tracker

Add a small pure tracker module owned by the Codex app-server adapter.

### State

- root thread id;
- child metadata keyed by thread id;
- stable first-seen order;
- canonical path, nickname, role, and lifecycle status;
- latest six previewable items per child, deduplicated by item id;
- whether the root turn has completed while children remain active.

### Routing rules

1. A root `thread/started` notification may establish the root id.
2. A `thread/started` notification with `parentThreadId` registers a child only when its parent is the root or an already tracked child.
3. Any `subAgentActivity` item registers or updates its target child and canonical path. This also covers nested descendants.
   The live panel includes a running child as soon as `thread/started` provides its nickname/role/thread id; canonical path is enrichment, not a visibility prerequisite.
   Exception: when the target is the root thread (`agentThreadId === rootThreadId` or `agentPath === '/root'`) — which is how codex 0.144.1 reports a child sending a message back to its parent, from the child's point of view — the root is never registered as a child. The interaction is attributed to the sending child's preview instead (`Contacted /root`). Registering the root would make every later root notification look like tracked-child traffic and swallow the parent's commands, deltas, and `turn/completed` (AGENTS.md pitfall #355).
   Generalisation (2026-09-12, codex 0.153.4, AGENTS.md pitfall #370): the same report-back shape appears one level down — a grandchild's `send_message` to its parent is pushed from the grandchild's perspective as `subAgentActivity{agentThreadId: <parent>, agentPath: <parent path>, kind: 'interacted'}`. An `interacted` whose **sender is a descendant of the target** (parentThreadId chain, falling back to canonical-path prefix when the nested `thread/started` never arrived) is attributed to the sender's preview and never changes the target's status; an idle parent that merely receives mail does not start a new turn, so nothing would ever settle a resurrected `running`. Downward contact (parent → child `followup_task`/`send_message`) still marks the child running because it does start a child turn.
   Compatibility path (2026-10-01, Codex CLI 0.156.1): a completed `collabAgentToolCall` for `spawnAgent` may carry `receiverThreadIds` or `receiver_thread_ids` without any `thread/started` or `subAgentActivity` event. Register valid receivers, inherit model/reasoning effort and sender metadata, and replay an early terminal/thread status so out-of-order notifications do not leave a phantom running child. This path is additive to the canonical routes and must not create a child for an incomplete spawn call.
4. Once the root id is known, notifications carrying a different tracked `threadId` are consumed by the child tracker and are not passed to the normal parent parser.
5. Child deltas are not forwarded as parent assistant deltas. Completed child items provide the bounded preview instead.
6. Root `turn/completed` completes the normal run only when no child is active. Otherwise it records deferred completion and the process stays attached.
7. When the final active child settles, deferred root completion is released exactly once.
8. Deferring completion must not disable every recovery ceiling. An independent absolute-hard-cap timer starts when child work becomes active and is cleared only after the child set settles or the run finishes.
9. When the run ends by any path (`finishWithDone`, `finishWithError`, including the hard cap and the native-rollout completion fallback), the tracker settles every still-running child (`completed` on done, `interrupted` on error) and pushes that snapshot **before** the terminal event. The renderer's docked panel renders the latest snapshot's running entries only, so without this push an idle card keeps showing "运行中" forever. On the normal path all children have already settled and the push is a no-op.

### Status mapping

- child thread/turn active or `subAgentActivity.started` -> `running`;
- turn completed or thread idle -> `completed`;
- `subAgentActivity.completed` -> `completed` (Codex 0.153.4 also reports child completion through the parent thread);
- turn interrupted or `subAgentActivity.interrupted` -> `interrupted`;
- failed turn or system error -> `errored`;
- thread closed/not loaded -> `shutdown`;
- metadata-only child before a turn begins -> `pendingInit`.

Only `pendingInit` and `running` entries appear in the live running panel. The tracker retains settled metadata during the process lifetime so a later interaction can reactivate the same entry without changing its original order.

### 2026-09-06 completed activity compatibility

The reported root rollout completed at 21:18:14 and its child completed at 21:17:24, but the saved card still marked the child running. The installed 0.153.4 experimental protocol defines `SubAgentActivityKind` as `started | interacted | interrupted | completed`; the old mapping treated every non-interrupted kind as running. Map explicit completion to the existing terminal path and summarize it as `Completed <path>`. Preserve root-target filtering, concurrent/nested child isolation, and the hard cap. Do not add status polling for a lifecycle event already available in the protocol.

## Preview summarization

Implement a pure summary function mirroring `codex-rs/tui/src/app/agent_status_feed.rs`:

- normalize whitespace;
- truncate to 240 Unicode grapheme clusters;
- never include command output or raw reasoning;
- retain no more than six unique item summaries;
- update, rather than duplicate, an item when both started and completed events arrive;
- send the renderer the ordered summaries, oldest to newest.

The renderer joins the summaries as separate quiet lines and visually clamps the block to the latest three lines, matching the CLI's bounded status view.

## Rendering

`StructuredAgentsCard` supports two variants:

### Tool-call history (`view: 'toolCall'` or missing)

- Keep legacy spawn/send/resume/wait/close information.
- Use Codex naming syntax `Nickname [role]`.
- Keep prompt, model/effort, call status, result message, and error states.
- Remove the unsupported disabled `Open` control and mention hint.

### 2026-09-06 empty wait history correction

The installed 0.153.4 experimental `ThreadItem` protocol describes `collabAgentToolCall.status` as the status of the tool call, not the target agents. `receiverThreadIds` and `agentsStates` can both be empty, so successful polling must not become a `0 background agents / Completed` result card.

Keep the provider's started/completed activity stream intact: suppressing the terminal update would strand its earlier in-progress item in saved state. In the existing frontend structured-message parser, omit only successful tool-call waits whose normalized agent list and prompt/model/reasoning metadata are all empty. This same read-time path covers saved messages and causes the transcript grouping code to skip empty shells. Do not migrate or rewrite user history. Preserve failed/in-progress waits and all meaningful metadata; those targetless calls use an uncounted title. Preserve the separate `view: 'status'` empty panel unchanged.

### Live status (`view: 'status'`)

- Header: `Sub-agents running` / `正在运行的子智能体`.
- Empty state: `No sub-agents running.` / `没有正在运行的子智能体。`.
- Row title: canonical path in a code-like accent treatment, falling back to nickname/role/thread id.
- Body: latest bounded activity; if empty, `No recent activity yet.`.
- Running status remains explicit and accessible.

Use the existing structured-card tokens and minimal seams. The panel updates in place through the existing message-id upsert path.

## Local slash commands

Add Codex-native local aliases `agent` and `subagents` to the provider slash-command list. Handling is local:

- never send the slash command to the model;
- append a snapshot of the latest live-status payload;
- when no payload exists, append the localized empty status panel;
- allow invocation while the parent stream is active without stopping or steering it.

## Testing strategy

### Red-first unit tests

1. Child `thread/started` does not replace the root session.
2. Child deltas/items do not leak into the parent transcript.
3. Child `turn/completed` does not finish the parent run.
4. Root completion waits for active children and releases after the final child settles.
5. Nested agents and first-seen ordering remain stable.
6. Preview categories, bounds, whitespace normalization, reasoning privacy, and item-id dedupe match Codex CLI.
7. Old structured payloads still parse.
8. Renderer shows status and empty variants with no `Open` button or mention hint.
9. `/agent` and `/subagents` are local commands and do not launch a provider request.

### Verification

- focused Node tests first;
- `pnpm test:quality`;
- theme coverage in both light and dark;
- narrow Playwright/Electron flow with a fake app-server emitting root plus child notifications;
- broader regression only as justified by the provider-stream and UI surface risk;
- `pnpm electron:build` after the bug-risk changes are verified.

## 2026-12-30 子智能体操作摘要

将相邻的 Codex 历史调用编为独立工具组，沿用命令摘要的交互、窗口和定位。保留 spawn/close 回声过滤，按调用区分发送记录，不改存储、实时面板及普通命令的自动展开。

只在展开后的可见窗口内合并同一操作、相同参数的成功发送。重复收件人、不同指令和失败保留独立记录。无昵称的长编号保留尾部，避免同一时段创建的子节点看起来相同。

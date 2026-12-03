# Sub-agent Status Abnormalities — Design

## Data Model

1. **`shared/schema.ts`**
   - Extend `streamAgentStatusSchema` with `'reconnecting'`:
     ```ts
     export const streamAgentStatusSchema = z.enum([
       'pendingInit',
       'running',
       'reconnecting',
       'interrupted',
       'completed',
       'errored',
       'shutdown',
       'notFound',
     ])
     ```
   - Export a shared helper `isLiveStreamAgentStatus(status: unknown): boolean` (or in `shared/schema.ts` / `shared/claude-agent-push.ts`) returning `status === 'running' || status === 'pendingInit' || status === 'reconnecting'` so all live-agent checks stay in sync:
     - `server/claude-agent-status.ts` (`isRunningStatus`)
     - `server/codex-agent-status.ts` (`isRunningStatus`)
     - `server/state-store.ts` (startup normalization of live agents → `interrupted`)
     - `shared/claude-agent-push.ts` (`retireUntrackedClaudeAgents`)
     - `shared/interrupted-session-recovery.ts` (`isRunningAgentStatus`)
     - `src/components/chat-card-parsing.ts` (`isRunningAgentEntry`)
     - `src/components/chat-card-rendering.tsx` (status badge & streaming summary)
     - `src/state.ts` (`settleStoppedStreamMessages`)
   - Keep `message?: string | null` on `StreamAgentEntry` (already exists in schema) to optionally carry the short retry/exception detail when needed, and also keep the concise status line in `activity` so the docked card and remote monitor both show it cleanly without changing persisted card schema shape.

## Signal Sources & Routing

### Claude CLI

1. **Wire format (verified against installed `claude.exe` 2026-12-03)**:
   - Sub-agent retry start:
     ```json
     {
       "type": "tool_progress",
       "tool_use_id": "agent_msg_...",
       "tool_name": "Agent",
       "parent_tool_use_id": "toolu_...",
       "elapsed_time_seconds": 0,
       "subagent_type": "Explore",
       "subagent_retry": {
         "agent_id": "a123...",
         "attempt": 1,
         "max_retries": 10,
         "retry_delay_ms": 2000,
         "error_status": 429,
         "error_category": "rate_limit"
       }
     }
     ```
   - Sub-agent retry resolved:
     Same `type: "tool_progress"` with `tool_use_id: "agent_..."` and `subagent_retry` omitted (`undefined`), plus `parent_tool_use_id` or `subagent_type`.
   - Quota / usage-limit pause on `system:task_progress`:
     `usage_limit_wait: { resets_at: ... }` + `summary: "Paused · continues after ..."`.

2. **Pool & Runtime routing (`server/claude-session-pool.ts`, `server/claude-agent-runtime.ts`)**:
   - Currently, `ClaudeSessionPool.handleStdoutLine` returns early on `this.shouldIgnoreIdleLine(line)` (any line with non-empty `parent_tool_use_id`) **before** calling `entry.observer?.onLine(line)`.
   - And `createClaudeAgentRuntime.onLine` returns early on `event.parent_tool_use_id`.
   - Fix:
     - In `ClaudeSessionPool.handleStdoutLine`, when `this.shouldIgnoreIdleLine(line)` is true, still notify `entry.observer?.onSidechainLine?.(line)` (or pass the line to `observer` via a dedicated `onSidechainLine` method so `observer.onLine` semantics for top-level lines never change, and the active turn / idle buffer / wake-up logic remain 100% untouched — preserving pitfall #223 and #516).
     - In `createClaudeAgentRuntime`, expose `onSidechainLine(line)` which parses JSON and only forwards `tool_progress` (for `subagent_retry` / retry-resolved) and `assistant` (for `attachSidechainModel` if present) to `tracker.handleEvent(event)`, publishing if `update.activity` is returned.
     - Single-shot `server/providers.ts` already passes all lines to `claudeAgentTracker.handleEvent(event)`.

3. **Tracker logic (`server/claude-agent-status.ts`)**:
   - Track `retryNote?: string` on `TrackedAgent`.
   - In `handleEvent(value)`:
     - When `value.type === 'tool_progress'`:
       - Match target agent by:
         1. `subagent_retry.agent_id` (via `resolveTask`)
         2. `task_id` (via `resolveTask`)
         3. `parent_tool_use_id` (via `toolUseIds.get(...)` or `syntheticClaudeAgentId(...)`)
         4. `tool_use_id` (via `toolUseIds.get(...)` or `syntheticClaudeAgentId(...)`)
       - Only act if a live tracked agent is found (or if `subagent_retry` is present and we can match it).
       - If `isRecord(value.subagent_retry)`:
         - Set `agent.status = 'reconnecting'`.
         - Format a concise retry line (e.g. zh-CN: `断线续传 1/10 · 429 限流` / en: `Reconnecting 1/10 · 429 rate limit`, with delay if `retry_delay_ms >= 1000`).
         - Store it on `agent.retryNote` (rendered in `publicAgent.activity` right before the `⏳` elapsed line, or replacing the previous retry line) and return `{ handled: true, activity: snapshot() }`.
       - Else if `agent.status === 'reconnecting'` and `value.heartbeat !== true` (i.e. retry-resolved `tool_progress` where `subagent_retry` was omitted):
         - Set `agent.status = 'running'`, clear `agent.retryNote`, return `{ handled: true, activity: snapshot() }`.
     - In `task_progress`:
       - If `isRecord(value.usage_limit_wait)`:
         - Set `agent.status = 'reconnecting'` and `agent.retryNote` from `summary` (or localized quota-wait text).
       - Else if `agent.status === 'reconnecting'`:
         - Clear `agent.retryNote` and set `agent.status = 'running'`.
     - In `setStatus`: clear `agent.retryNote` when leaving `reconnecting`.

### Codex CLI

1. **Tracker logic (`server/codex-agent-status.ts`)**:
   - In `handleNotification`, when `method === 'error'` and `trackedAgent` is found (non-root child thread):
     - Read `willRetry = params.willRetry === true`.
     - Extract error detail from `params.error.additionalDetails`, `params.error.message`, or `params.message`.
     - If `willRetry`:
       - Set `agent.status = 'reconnecting'`.
       - Upsert a preview line under a stable synthetic key `'__retry__'` (e.g. `Reconnecting... 1/5` or the extracted detail) so it updates in place without spamming the 6-item preview ring.
       - Return `settleUpdate(true, true)`.
     - If `!willRetry`:
       - Set `agent.status = 'errored'`, `agent.message = detail ?? null`.
       - Return `settleUpdate(true, true)`.
   - When `item/started`, `item/completed`, or `turn/started` arrives for `trackedAgent`:
     - If `agent.status === 'reconnecting'`, remove the `'__retry__'` preview item and set `agent.status = 'running'`.
   - Also handle `earlyChildStatus`: if an `error` notification with `willRetry: false` arrives before `thread/started`, record `'errored'`; if `willRetry: true`, record `'reconnecting'`.

## UI & CSS

1. **`src/components/chat-card-rendering.tsx`**:
   - Add `reconnecting: 'Reconnecting'` (en) and `reconnecting: '断线续传'` (zh-CN) to `agentStatus`.
2. **`src/components/StructuredBlocks.tsx`**:
   - `StructuredAgentsCard` already renders `<span className={`structured-agent-status is-${agent.status}`}>{labels.agentStatus[agent.status]}</span>`.
   - Also add `is-${agent.status}` to `.structured-agent-status-entry` if helpful, and ensure `.structured-agent-status.is-reconnecting` has clear visual styling in both themes.
3. **`src/index.css`**:
   - Add status color rules for `.structured-agent-status.is-running`, `.structured-agent-status.is-pendingInit`, `.structured-agent-status.is-reconnecting` (`color: var(--warn)`), `.structured-agent-status.is-errored` (`color: var(--danger)`), `.structured-agent-status.is-interrupted` (`color: var(--warn)`), plus `.structured-agent-row.is-reconnecting .structured-agent-status`.
   - Ensure no infinite animation is added (respecting `tests/idle-animation-budget.test.ts` and pitfall #218).
4. **`server/remote-monitor-page.ts`**:
   - Map `reconnecting` status label cleanly in remote monitor page as well if status text is displayed.

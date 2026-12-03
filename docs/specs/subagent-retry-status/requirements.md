# Sub-agent Status Abnormalities — Requirements

## Background

When a parent Claude or Codex session runs multiple sub-agents, individual sub-agents can hit transient API failures (429 rate limit, 529 overloaded, 5xx, network disconnects, quota/usage-limit waits) and enter automatic retry / reconnect while the sub-agent is still alive. Previously, the docked sub-agent panel (`StructuredAgentsCard`, `view: 'status'`) only showed `running` (`运行中`) for every live sub-agent, hiding per-sub-agent retry/reconnect/paused states.

## Requirements

1. **Per-sub-agent live retrying / reconnecting status**
   - Add a live `reconnecting` status to `StreamAgentStatus` (UI label: `断线续传` in zh-CN, `Reconnecting` in en).
   - A `reconnecting` sub-agent is still **active/live**:
     - It stays visible in the docked sub-agent panel (`selectDockedAgentStatus`).
     - It keeps the parent card's running-subagent indicator, docked-column running chip, wake-timer peer busy detection, and interrupted-session recovery collection working identically to `running` / `pendingInit`.
     - When the parent turn/app stops or retires untracked agents, `reconnecting` settles to `interrupted` just like `running` / `pendingInit`.
   - In the docked sub-agent panel, `reconnecting` displays with a warning accent color (`var(--warn)`) distinct from `running` (`var(--accent-2)` / muted), and shows concise retry detail (e.g., error status/category, attempt count `attempt/maxRetries`, or wait reason) in the sub-agent's status/activity line when available.

2. **Claude CLI signal ingestion**
   - In `server/claude-agent-status.ts`:
     - Handle `tool_progress` events carrying `subagent_retry` (emitted by Claude CLI for sub-agent `agent_api_retry` progress):
       - Resolve the target tracked sub-agent via `subagent_retry.agent_id`, `task_id`, `parent_tool_use_id`, or `tool_use_id`.
       - Mark that sub-agent's status as `reconnecting` and attach a concise retry detail line/message (e.g., `断线续传 1/10 · 429` or `Reconnecting 1/10 · 429`).
       - When a `tool_progress` event for that sub-agent arrives with `subagent_retry` omitted/resolved (or when normal `task_progress` resumes without `usage_limit_wait`), transition the sub-agent back to `running` and clear the transient retry notice.
     - Handle `system:task_progress` events carrying `usage_limit_wait` (quota wait / pause):
       - Mark the sub-agent as `reconnecting` (or show the paused/wait summary) until a subsequent `task_progress` without `usage_limit_wait` arrives, which transitions it back to `running`.
     - Ensure `claude-session-pool.ts` and `claude-agent-runtime.ts` do not silently drop `tool_progress` with `subagent_retry` (even when `parent_tool_use_id` is non-empty) before the agent tracker/observer can inspect it, while still keeping sidechain lines out of owner-card content and idle wake-up buffers (preserving pitfall #223 & #516).

3. **Codex CLI signal ingestion**
   - In `server/codex-agent-status.ts`:
     - Handle `method === 'error'` notifications whose `params.threadId` belongs to a tracked child agent:
       - When `willRetry === true`, mark that child agent's status as `reconnecting` and record a concise retry preview/message (extracting `additionalDetails` or `error.message` / `message`).
       - When `willRetry === false`, mark that child agent's status as `errored` and record the failure message.
     - When a subsequent `item/started`, `item/completed`, or `turn/started` arrives for that child agent, transition its status back to `running`.

4. **UI & Theme Safety**
   - Style `.structured-agent-status.is-reconnecting` and `.structured-agent-row.is-reconnecting .structured-agent-status` using shared theme tokens (`var(--warn)`) in `src/index.css`, verified in both `light` and `dark` themes.
   - Ensure narrow-column / narrow-viewport layout has no overflow or clipping.
   - Update `StructuredAgentsCard` rendering and `tests/theme-check.spec.ts` with a visual regression check for a reconnecting sub-agent in both themes.

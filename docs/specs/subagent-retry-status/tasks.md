# Sub-agent Status Abnormalities — Tasks

- [x] 1. Add `'reconnecting'` to `streamAgentStatusSchema` and shared live-agent status checks (`shared/schema.ts`, `shared/claude-agent-push.ts`, `shared/interrupted-session-recovery.ts`, `server/state-store.ts`, `src/state.ts`, `src/components/chat-card-parsing.ts`, `src/components/chat-card-rendering.tsx`).
- [x] 2. Write failing unit tests for Claude sub-agent retry / usage-limit-wait tracking and sidechain observer routing (`tests/claude-agent-status.test.ts`, `tests/claude-agent-runtime.test.ts`, `tests/claude-session-pool.test.ts`).
- [x] 3. Implement Claude sub-agent `subagent_retry` and `usage_limit_wait` tracking in `server/claude-agent-status.ts`, `server/claude-agent-runtime.ts`, and `server/claude-session-pool.ts`, and verify tests turn green.
- [x] 4. Write failing unit tests for Codex child-agent `error` (`willRetry: true` → `reconnecting`, recovery on next item, `willRetry: false` → `errored`) in `tests/codex-agent-status.test.ts`.
- [x] 5. Implement Codex child-agent error/reconnecting handling in `server/codex-agent-status.ts`, and verify tests turn green.
- [x] 6. Update UI labels, CSS tokens, and SSR/Playwright tests (`src/components/chat-card-rendering.tsx`, `src/components/StructuredBlocks.tsx`, `src/index.css`, `tests/structured-chat-blocks.test.tsx`, `tests/theme-check.spec.ts`), verify in both light and dark themes + narrow viewport, and capture screenshots.
- [x] 7. Run `pnpm test:quality`, targeted Node unit tests, and Playwright visual checks; then run `pnpm electron:build` per packaging defaults.

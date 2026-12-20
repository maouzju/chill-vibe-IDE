# Lossless Fork — Tasks

1. [x] SPEC (this directory).
2. [x] `server/session-fork.ts` — pure core: `planClaudeSessionFork`, `planCodexSessionFork`,
   turn-boundary residue trim (queue-operation / isMeta / synthetic / turn_context / event_msg),
   duplicate-delivery trim for CLI-level retries, path scan locators, `forkProviderSession` IO
   wrapper. TDD red → green in `tests/session-fork.test.ts` (16 cases), registered in
   `tests/index.test.ts`.
3. [x] `shared/schema.ts` — `forkSessionRequestSchema` / `forkSessionResponseSchema`.
4. [x] Server route `POST /api/chat/fork-session` (`server/index.ts`) + Electron bridge
   (`electron/backend.ts` `forkProviderSession`, `electron/main.ts` IPC, `electron/preload.ts`,
   `src/electron.d.ts`).
5. [x] `src/api.ts` — `forkProviderSession()` client.
6. [x] `src/state.ts` — `forkConversation` accepts optional `forkedSessionId`; forked card keeps
   `sessionModel` (pitfall 47) and fresh `providerSessions`. `resolveForkPointMessage` extracted
   and shared with the App handler. Reducer tests updated red → green.
7. [x] `src/App.tsx` — fork handler requests the native fork first, dispatches with
   `forkedSessionId`, falls back to the old sessionless fork on null/error.
8. [x] Real-CLI smoke:
   - Claude (haiku, 2-turn session, fork at turn 2): forked session verbatim-recalled the turn-1
     message, contained zero turn-2 content, parent file md5 unchanged.
   - Codex: fork of a real rollout accepted by `codex exec resume` (locates + loads the forked
     file; full reply blocked only by an upstream provider outage unrelated to the fork —
     the same outage failed identical resumes of the unforked parent).
9. [x] `pnpm test:quality` + narrow unit tests green; merged to main; `pnpm electron:build`.
10. [x] Reuse the native fork for stream-recovery/manual-resume checkpoint rollback, with red-first
    current-turn selection and renderer runtime coverage; keep seeded replay as graceful fallback.
11. [x] 基于 GitHub `e376fbe`（0.22.38）独立修复 Codex 复制会话的双编号。
    先在未修改业务代码的基线上复现失败，再仅修正共用复制函数，补充重复元数据、
    旧格式、正文和工具历史保留、连续复制、校验失败及目标文件碰撞的回归用例。
    交付源码只允许包含本问题的业务代码、测试和现有规格更新，排除本地模型核对功能。
    干净基线先出现 8 项失败，修复后 40 项分叉用例全部通过，质量检查通过。
12. [x] 运行相关回归和质量检查，重新构建 Windows zip。使用 Codex CLI 0.177.3
    在隔离数据中验证真实复制续聊、关闭重开、连续复制和旧格式续聊，并核对最终包。
    436 项相关用例全部通过，合入干净主分支后复跑的 260 项用例全部通过。
    最终打包版完成所有上述真实链路，原会话文件逐字节不变，重启后仍可打开。
    包内分叉模块与受测编译文件一致，扫描 293 个自有代码和样式文件，未发现
    模型核对功能的文件或标记。相对 GitHub 基线仅修改 1 个业务代码文件、1 个
    回归测试文件和本规格下的 3 份文档。此次为针对性回归，没有执行全项目回归。
    按用户要求，不修改本地会话，也不替换正在运行的程序。

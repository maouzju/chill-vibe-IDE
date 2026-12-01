# Tasks: 子 agent 统一回收

- [x] 探针实测后台 vs 前台并行的父 agent 请求数（`scripts/probe-claude-subagent-batch-return.mjs`）
- [x] 查 Codex `wait_agent` 语义（只能等任一，本期不做）
- [x] 红测试：Claude 追加提示含统一回收约定（中英），Codex 不含
- [x] `server/providers.ts` 新增 `getClaudeSubagentBatchReturnInstruction` 并接入 `buildClaudeArgs`
- [x] 红→绿：会话池把回合进行中的子链行报成存活信号（`onSidechainActivity` → `noteSidechainActivity`），内容仍丢弃
- [x] 红→绿：空闲期子链行重置回收计时器、不叫醒主卡（同一根因的空闲变体）
- [x] 红→绿：两条送达路径下，前台 Agent 心跳都让停滞看门狗保持耐心，心跳停了仍兜底
- [x] 探针 `VARIANT=err`：其中一个子 agent 报错，其余跑完后才统一续接
- [x] 真机：真 CLI + 真会话池，前台等子 agent 时内容静默期间存活信号持续到达（`scripts/probe-claude-pool-sidechain-liveness.mts`）
- [x] 真机：真实系统提示下，按「统一回收」点名派发，父 agent 只续接一次
- [x] `pnpm test:quality`，AGENTS.md 记录约定与探针坑位

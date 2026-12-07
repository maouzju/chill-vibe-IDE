# Design: 子 agent 面板悬停细节 + 统一回收进度

## 数据（shared/schema.ts，全部可选，老快照照常解析）

- `StreamAgentEntry.usage?: { totalTokens?, toolUses?, durationMs? }` —— Claude tracker 从 `task_progress` / `task_notification` 的 `usage` 抄过来。Workflow 条目的 usage 是整个工作流的累计值，它本来就代表整个工作流，照抄。
- `StreamAgentEntry.retryCount?: number` —— 进入 `subagent_retry`（新的一次 attempt）计一次；配额等待不算。
- `StreamAgentEntry.startedAt?: number` —— 条目开始时间（epoch ms），悬停时实时算耗时，不用每次快照都改一个字段。
- `StreamAgentsActivity.batch?: { total, returned, detached? }` —— 当前统一回收批次。

## 批次识别（server/claude-agent-status.ts）

- 与 `ClaudeBatchHold` 同口径：主流 assistant 里的 `Agent` / `Task` tool_use，`input.run_in_background !== true` 即前台。CLI 的 stream-json 一条消息按内容块分多次发 assistant 事件，所以按 `message.id` 归组（没有 id 时退回按事件归组）。
- CLI 2.1.322 起并行派发的 Agent 是 async 启动（tool_result 立刻回「Async agent launched successfully.」并带 agentId，父 agent 不等结果、继续下一条消息再派）。新消息开始一批时，把上一批里**还没回来**的成员（条目缺失也算没回来）带进新批次，已回来的旧成员丢掉；不这样分母就只剩最新那条消息，和面板在跑数对不上（2026-12-07 用户截图：8 路在跑写 0/5）。不能改成按回合无限累计（已回来的旧成员会一直占分母）。
- 批次成员按 tool_use_id 记；成员「已回来」= `toolUseIds` 找得到的条目已不在运行中。还没 `task_started` 的成员算没回来。
- 快照只带最新一个仍有成员没回来、且 `total ≥ 2` 的批次；全部回来就丢掉（进程常驻，不能攒）。
- 转后台：成员的 `task_updated {patch:{is_backgrounded:true}}`（真 CLI 2.1.322 实测，`%TEMP%/claude-detach-hold-*/events.jsonl`：插话后三条成员各收到一条）→ `detached = true`。Chill Vibe 不设 `CLAUDE_AUTO_BACKGROUND_TASKS`，前台批次成员被转后台只有插话这一条路。

被否决：在会话池 `releaseForegroundBatch` 里直接推「已转后台」——tracker 在 runtime 里，池只管进程；CLI 自己会对每个成员发 is_backgrounded，同源更可靠，单发版（非会话池）也自动适用。

## 界面（src/components/StructuredBlocks.tsx）

- 标题行：`batch` 存在时在计数徽标前加 `.structured-agents-batch`「已回来 N/M」。
- 展开后列表上方：`batch.detached` 时一行 `.structured-agents-batch-note`「这批已转后台，全部结束后一次交回」。
- 每个条目包一个悬停锚点，气泡 `SubagentDetailTooltip` 用 portal 挂到 body、`position: fixed`，优先放在条目上方、放不下放下方、水平夹在视口内。不用现成 `HoverTooltip`：它是 absolute，会被 `.subagent-dock` 的滚动区裁掉（面板只有一行时完全看不见）。
- token 格式：<1000 原样，<1M 一位小数 k，否则一位小数 M。

## 验证

- 红→绿 `tests/claude-agent-status.test.ts`：usage/retryCount/startedAt；前台批次计数、转后台、全部回来后消失；后台派发和单个前台不出批次。
- 红→绿 `tests/structured-chat-blocks.test.tsx`：解析保留新字段；渲染出「已回来 2/3」与转后台提示。
- Tier 2：`tests/theme-check.spec.ts` 新增「批次 + 悬停气泡」明暗两套快照。

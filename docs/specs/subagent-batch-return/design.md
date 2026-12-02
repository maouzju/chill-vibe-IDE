# Design: 子 agent 统一回收

## 1. 选型：用 CLI 原生的前台并行，Chill Vibe 只负责把它变成一条有名字的约定

Agent 工具本身就带这个选项：`run_in_background: false`。同一条消息里的多个前台 Agent 调用并行执行，CLI 等它们全部返回才把 tool_result 一起交给模型——正好是「没有还在跑的子 agent 才回到父 agent」。子 agent 报错或被停时，对应那一个调用带着错误结果返回，不会让整批永远等下去。

Agent 默认不这么用，是因为 CLI 自带的工具描述写着 "Set to false only when your very next action depends on this agent's result…otherwise leave it in the background"。所以缺的不是能力，是授权和判断标准——和 `agent-model-choice` 同一类问题，解法也相同：在 Claude 的系统提示里加一段约定，给它起名「统一回收」，skill 里写这四个字就能点名。

### 实测依据（2026-12-01，CLI 2.1.322，keepalive 同款启动参数）

- 父 agent 模型请求数：后台 5 次（3 次是被叫醒），前台并行 2 次（0 次被叫醒）。
- CLI 里有一条「前台 agent 满 120 秒自动转后台」的计时器（`autoBackgroundMs: 120000`），只在设了 `CLAUDE_AUTO_BACKGROUND_TASKS` 时武装；Chill Vibe 不设这个变量，实测 160 秒的前台子 agent 没有被转后台（没有 "Async agent launched" 回执）。**以后别给 CLI 注入这个变量，否则统一回收会在 2 分钟处静默退化成逐个通知。**
- 前台 Agent 等待期间父流不是静默的：CLI 每 30 秒发一行 `{"type":"tool_progress","tool_name":"Agent","heartbeat":true,"elapsed_time_seconds":N,"parent_tool_use_id":"toolu_…"}`。子 agent 自己在跑一条长命令时，这是父流上唯一的输出。
- 其中一个子 agent 报错不会拖垮整批（`VARIANT=err`，把 Helper 1 指到不存在的模型）：它派发 3 秒后带 `is_error` 的结果先落下，另外两个照常跑完（结果分别在第 35 秒、第 52 秒落下），父 agent 到第 55 秒才续接，全程只续接这一次，回复里如实写了哪个失败。

## 2. 被否决的方案

- **Chill Vibe 拦住中间通知、凑齐再放行**：通知在 CLI 进程内部入队并直接发起模型请求，不经过 stdin/stdout 之间任何我们能插手的点。
- **MCP 阻塞等待工具（后台派发后调 `wait_for_subagents`）**：要给每张卡多挂一个 MCP 子进程；CLI 对 MCP 调用有自己的自动转后台逻辑（`callMcpToolWithAutoBackground`）要另外关；等待结束后排队的通知怎么注入还得再赌一次 CLI 行为。原生前台并行零新增机制就达到同样效果。
- **SubagentStop 钩子把先结束的子 agent 扣住**：钩子有超时，报错结束的子 agent 不一定触发它，而且 CLI 对同时到达的多条通知仍是一条一轮（实测两条相隔 1 秒也各起一轮）。
- **界面开关**：用户明确说这是给 Agent 的选项，要能在 skill 里规定。

## 3. 改动点

### 3.1 约定

`server/providers.ts`：新增 `getClaudeSubagentBatchReturnInstruction(language)`（中英各一份），接入 `buildClaudeArgs` 的 `systemPrompt` 数组，放在子 agent 模型自选之后、后台自查闹钟之前（三段都在讲子 agent，挨在一起）。Codex / Gemini 的拼装不动。

### 3.2 桌面版：子链行要算存活信号

统一回收让「父回合长时间只等子 agent」从偶发变成常态，顺带暴露一个既有缺口：

- 网页版（单次进程）整行进 `createClaudeTurnParser.handleLine`，任何一行都重置停滞看门狗，心跳自然生效。
- 桌面版走会话池，`ClaudeSessionPool.handleStdoutLine` 把带 `parent_tool_use_id` 的行整行丢弃（子链不是主卡内容）。心跳恰好带这个字段，于是看门狗一行都看不到：Agent 工具把窗口锁存在 11 分钟（`CLAUDE_CODE_PRINT_BG_WAIT_CEILING_MS` + 60s），子 agent 一条命令跑过 11 分钟，父进程连同整批子 agent 被杀。
- 同一个根因的空闲期变体：v0.20.18（9390a6b）把这次丢弃提到函数开头后，空闲期的子链行不再重置空闲回收计时器（D6 写的是「任何 stdout 输出都重置」，函数里原有的那句重置变成了走不到的代码）。后台子 agent 只出子链行时，进程会被当成安静回收。

改法：`ClaudeTurnAttachment` 加可选回调 `onSidechainActivity`，池在回合进行中丢弃子链行时调用它；解析器对外加 `noteSidechainActivity`（就是重排看门狗计时），两处 `beginTurn` 挂接点接上。空闲期丢弃子链行时重置空闲回收计时器。两种情况下子链行的内容都不进回合、不进观察者、不进空闲缓冲，也不叫醒主卡——只算存活。顺手删掉函数里两处因此走不到的重复判断。

被否决：把子链行放给解析器——会把子 agent 的文本和工具调用当成主卡内容，正是 v0.20.18 那次丢弃要防的；按 `task_progress`（顶层、每次子 agent 调工具时发）续命——子 agent 卡在一条长命令里时它不发。

真机（2026-12-02，`scripts/probe-claude-pool-sidechain-liveness.mts`，真 CLI + 真 `ClaudeSessionPool`，一个前台子 agent 跑 80 秒的命令）：池交给回合的内容行在第 12.4 秒到第 89.5 秒之间一行都没有（静默 77 秒，随子 agent 命令时长等比拉长），这段时间里存活信号到了 2 次（第 34.9 秒、第 64.9 秒，正是 CLI 的 30 秒心跳）。

没有 schema、状态、界面改动。

## 4. 已知边界

- 同一条消息里的并行工具调用受 CLI 的 `CLAUDE_CODE_MAX_TOOL_USE_CONCURRENCY`（默认 10）限制，超出的排队执行，仍然统一返回。
- 等待期间用户点停止会连前台子 agent 一起中断（既有行为，见 `claude-soft-interrupt-guard`），同时撤掉拖住文件。用户发新消息：~~走既有的插话排队，等这批结束才被处理~~。2026-12-02 实证这个代价不可接受（现场 20 个子 agent，插话 1.5 小时+没人看到）。用户先后否决整批转后台后逐个通知、`side_question` 旁路（不能用工具）、`--fork-session` 副本（不连贯）。现行做法：插话写进 stdin 后，会话池按 tool_use_id 发 `control_request {subtype:'background_tasks', tool_use_id}` 只把这批前台 Agent 调用转后台——阻塞的调用提前回执，同一个父 agent 立刻看到插话、能用工具作答；Stop 钩子（`server/claude-batch-hold.ts`）在拖住文件存在时不返回，剩余完成通知在 CLI 里排队，这批全部结束后删文件，CLI 把排队的通知一次交给模型；拖住期间再插话写「放行一次」标记，让回合收尾去处理新消息、之后照旧拖住。子 agent 面板不变（tracker 本来就认 is_backgrounded）。真 CLI 探针 `scripts/probe-claude-batch-detach-hold.mts`（pitfall #517）。
- 分两条消息先后发前台 Agent 会变成串行，所以约定里强调「同一条消息」。

## 5. 验证

- 红→绿：`tests/provider-system-prompt.test.ts` 断言 Claude 追加提示（中英）含统一回收约定的关键要素；Codex 的 base instructions 不含。
- 红→绿：`tests/claude-session-pool.test.ts` 两条：回合进行中的子链行逐条报存活、内容仍不进回合、回合外不向回合报；空闲期的子链行重置回收计时器且不叫醒主卡。
- 红→绿：`tests/claude-workflow-watchdog.test.ts` 用假时钟按两条送达路径（single-shot 整行进解析器 / pooled 只报存活）各跑一遍：前台 Agent 等待 40 分钟、每 30 秒一条心跳，看门狗不触发；心跳停止后 11 分钟窗口内仍会触发。
- 真机：`scripts/probe-claude-subagent-batch-return.mjs`（`VARIANT=fg|bg`）复现 requirements.md 里的对照表，`VARIANT=err` 验证出错兜底；`VARIANT=skill|plain` 带上真实追加提示（`scripts/print-claude-append-prompt.mts` 导出）验证约定本身。

### 约定真机结果（2026-12-02，3 个子 agent，耗时 10/20/30s）

| 变体 | 父模型 | Agent 调用 | 其中前台 | 分布在几条消息 | 父模型请求数 | 被叫醒次数 |
|---|---|---|---|---|---|---|
| skill（指令里只有一句「派发子 agent 时一律统一回收」，不提任何参数） | Sonnet 5.5 | 3 | 3 | 1 | 2 | 0 |
| skill（同上） | Haiku 5.5 | 3 | 3 | 1 | 2 | 0 |
| plain（不点名，只说「全部结束后汇总回复」） | Sonnet 5.5 | 3 | 3 | 1 | 2 | 0 |

plain 那一行说明：任务本身要等全部结果时，agent 会按约定里的判断标准自行选用——这正是「Agent 可以自行决定」。需要 agent 边等边干活的任务不在这次验证里，约定文案把它留给后台派发。

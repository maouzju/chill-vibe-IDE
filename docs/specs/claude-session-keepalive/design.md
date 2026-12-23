# Claude 长驻会话进程 — 设计

## 核心架构决策

### D1：保持"一个 stream = 一个 turn"不变量
现有 `ChatManager` 的 stream 生命周期（backlog、terminal、5 分钟 cleanup）与持久化（`card.streamId`）全链路都假设 stream 终结即终结（pitfall #113 重灾区）。本设计**不改动**这一不变量：

- 进程生命周期与 stream 解耦：**进程按卡片长驻**（新模块 `server/claude-session-pool.ts`），stream 仍然一 turn 一个。
- turn 结束（`result`）→ 当前 stream 照常 `onDone()` → terminal → 卡片回 idle。进程保留在池里。
- **自发输出**（task-notification 唤醒的新 turn）→ 池回调通知宿主 → `ChatManager.createUnsolicitedStream(cardId)` 创建**新的** stream → Electron 桥广播 `chat:unsolicited-stream { cardId, streamId }` → renderer 把卡片 attach 到新 stream（置 streaming）→ 走完全现成的事件渲染路径。

与 Codex 的 thread 模型同构（进程长驻、turn 短命），renderer 侧"未经请求的推送"仿照 file-watcher 先例（`electron/main.ts` 的 `file:changed` 转发模式）。

### D2：池键控与复用条件

进程不复用不等于历史损坏。普通恢复只清理无签名的空思考和旧占位；有签名的空正文可能是合法隐藏思考。仅在主回合返回明确的空思考拒绝后，按原生会话号登记一次短时修复，下一次启动前消费，复用原有续传预算。只处理 assistant 对话记录，不碰 api-request-blob 等按内容引用的副本。占用仍按上游实测显示，不用历史最大值掩盖回落。

拒绝须来自当前 API 错误正文而非回显、请求编号或旁注。若同一存档存在无签名空块，先只修这些确定异常的块；若随后再次明确拒绝且已没有无签名空块，才允许处理带签名空块。不增加重试预算。
池按 `cardId` 键控。复用必须**全部满足**：

- `request.sessionId` 非空且 === 进程当前 sessionId（CLI `system/init` 事件回报的 id）
- model、reasoningEffort/thinkingEnabled、workspace（cwd）、planMode（permission-mode）一致 —— 这些都是进程级参数
- 进程存活且无活跃 turn

任一不满足：kill 旧进程（若存在），按 keepalive 模式 spawn 新进程（带 `-r sessionId` 恢复历史）。用户打断（stop）优先走 CLI 控制通道软中断（`interruptTurn`），进程与会话存活，done 信封带 `interrupted:true`；随后到达的 `acquireForTurn` 若命中同签名同会话的 turn-active 条目，等 `endTurn` 后复用而不是杀。软中断失败才退回 `child.kill()`，池在 exit 处理中清掉注册表项 —— 下次请求不复用（pitfall #118 的硬杀分支，2026-09-11 修订）。

### D3：CLI 启动形态（keepalive 变体）
```
claude -p --verbose --output-format stream-json --include-partial-messages \
  --input-format stream-json \
  [-r <sessionId>] --permission-mode ... --settings ... --model ... --effort ... \
  --append-system-prompt ...
```
与现有 `buildClaudeArgs` 的差异只有两点：**追加 `--input-format stream-json`**、**不带位置 prompt 参数**。首条及后续用户消息都写 stdin，一行一个 JSON：

```json
{"type":"user","message":{"role":"user","content":[{"type":"text","text":"<getClaudePrompt() 输出>"}]}}
```

注意：keepalive 模式不能同时把 prompt 放进 argv。长对话恢复会把完整用户原文写入 replay prompt，若再作为 positional 参数传给 Claude CLI，会在 Windows 上撞命令行长度限制；stdin 是唯一的用户消息通道。

`spawnProvider` 的 stdio 需要 stdin: 'pipe'（现为 'ignore'，加参数开关）。

### D4：turn 路由状态机（池内每进程）
```
状态：idle（无活跃 sink）⇄ turn-active（有活跃 sink）

sendTurn(request, sink)：写 stdin → 状态 turn-active，事件按现有 stream-json 解析折叠路由到 sink
result 事件        ：sink.onDone()（或恢复分类）→ 状态 idle，进程保留
idle 状态收到输出   ：触发 onUnsolicited(cardId) → 宿主创建 unsolicited stream 返回新 sink → 状态 turn-active，该 turn 事件路由到新 sink
进程 exit：
  - turn-active：走现有 close 处理（stderr 解析 → recovery 分类 → sink.onError）
  - idle：静默清理注册表（下次请求自然 -r 起新进程）
```

stream-json 解析复用 providers.ts 现有折叠逻辑（事件类型、stripper、watchdog、openCommandCount），通过把现有 Claude 行处理器抽成可复用函数（按 turn 实例化）实现，不复制粘贴。

空闲输出的 turn-start gate 必须区分顶层主 Agent 与子代理 sidechain：带非空 `parent_tool_use_id` 的 stdout 行仍归属于此前 `Agent` / `Task` 工具启动的子代理，即使它在父回合结束后才到达，也只作为后台进度忽略，不能创建 unsolicited stream。真实 task-notification 重新调用主 Agent 时，后续顶层 `init` / `message_start` 等行的 `parent_tool_use_id` 为空，仍按原链路唤醒并回放此前缓冲的任务通知。

turn-start gate 还必须接住**首 token 前就失败的唤醒回合**（2026-11-16）：这种回合没有 `message_start`，只有 `status` / `api_retry` / 合成 assistant / `result(is_error)`。顶层 `result` 且 `is_error === true` 视为唤醒信号，缓冲行整体回放给 parser，由通用报错路径决定续传；重试期间的 bookkeeping 与成功 `result` 不唤醒。见 AGENTS.md Known Pitfalls #426。

**CLI 的空收尾 `result` 不是回合终点**（2026-11-27）：`--resume` 一个挂着后台子代理时被杀掉的会话，CLI 会先自产一条 `system/task_notification status=stopped`（…didn't finish before the previous session ended）并紧跟一个 `num_turns: 0`、用量全 0、`origin.kind === 'task-notification'` 的成功 `result`，我们写进 stdin 的那条 user 消息是它之后的第二轮。parser 在本回合还没见过顶层 `message_start` 时忽略这种 result（`isClaudeNoOpTaskNotificationResult`），否则卡片 1 秒内被判跑完、循环重复被误触发；子代理面板的 runtime observer 同样不拿它结算。模型已经开过口之后到达的、带错误的、或没有 task-notification 来源的 result 一律照常收尾。探针：`scripts/probe-claude-resume-killed-agents.mjs`。见 AGENTS.md Known Pitfalls #493。

### D5：watchdog 适配
- turn-active：first-byte / stall / `openCommandCount>0` 时 disarm。
- **后台等待型工具豁免（Workflow / 子代理）**：headless `claude -p` 对 `Workflow`/`Task`/`Agent` 这类工具是**同步等待**的——结果是本 turn 最终输出的一部分，CLI 默认等到 10 分钟（`CLAUDE_CODE_PRINT_BG_WAIT_CEILING_MS`，`0`=不限时），其间不吐 stdout。这类工具不会增加 `openCommandCount`，所以 120s 的 stall 看门狗会在 workflow 还没跑完时误杀 CLI（卡片表现为"卡住/回答中断"）。`createClaudeTurnParser` 现在用 `isClaudeBackgroundAwaitTool` 在解析到这类 tool_use 时**按 turn 锁存** `sawBackgroundAwaitTool`，`resolveLocalStreamStallTimeoutMs` 据此把 stall 窗口拉到 `CLAUDE_CODE_PRINT_BG_WAIT_CEILING_MS + 60s`（不限时则完全 disarm），让 CLI 自己的 cap / 进程关闭兜底，workflow 合成结果随后在**同一条 stream** 上正常续出。
- **子链行算存活、不算内容**（2026-12-02）：带非空 `parent_tool_use_id` 的行（子 agent 输出、前台 Agent 每 30 秒的 `tool_progress` 心跳）不进回合解析、不进观察者、不进空闲缓冲，但回合进行中经 `attachment.onSidechainActivity` → `parser.noteSidechainActivity` 重置 stall 看门狗，空闲期重置 D6 的回收计时器。父回合前台等子 agent 时这是父流上唯一的输出，漏掉它会在 11 分钟处误杀整批子 agent。见 `docs/specs/subagent-batch-return` §3.2、AGENTS.md Known Pitfalls #516。
- idle（turn 之间）：**完全 disarm** —— 静默是正常态。
- 自发 turn 开始：作为新 turn 布防 stall watchdog。

### D6：空闲回收
- 进程级空闲计时器：**任何 stdout 输出**或新 turn 开始都重置；超时（默认 30 分钟，`CHILL_VIBE_CLAUDE_KEEPALIVE_IDLE_MS` 可覆盖）且状态为 idle 时优雅退出（end stdin → 兜底 kill）。
- 后台任务完成会产生自发输出（重置计时器），所以"安静 30 分钟"≈ 无后台活动，可安全回收。
- 逃生门：`CHILL_VIBE_CLAUDE_KEEPALIVE=0` 完全禁用 keepalive，回退现状单次进程。

### D7：仅 Electron 启用
`ChatManager` 增加可选构造依赖 `claudeSessionPool` + `onUnsolicitedStream` 回调。`electron/backend.ts` 创建池并注入；Express 宿主（`server/index.ts`）不注入 → 走现状路径。web 模式零改动。

## 数据/接口变更

- `shared/schema.ts`：`chatRequestSchema` 加可选 `cardId: z.string().optional()` —— unsolicited 通知需要把进程归属到卡片。renderer `requestChat` 时带上。
- 新 IPC：main → renderer `chat:unsolicited-stream`（payload `{ cardId, streamId }`），preload 转成 window CustomEvent `chill-vibe:unsolicited-stream`，`src/api.ts` 暴露 `subscribeUnsolicitedStreams(handler)`。
- `src/App.tsx`：handler 反查卡片归属列 → `updateCard(status:'streaming', streamId)` → 复用现有 `attachStream` 订阅。卡片已在 streaming（竞态）时忽略通知。

## 触及文件

| 文件 | 改动 |
|------|------|
| `server/claude-session-pool.ts` | 新增：池 + turn 状态机 + 空闲回收 |
| `server/providers.ts` | buildClaudeArgs keepalive 变体；Claude 行处理器抽函数；launchProviderRun Claude 分支接池 |
| `server/chat-manager.ts` | 池注入、createUnsolicitedStream、closeAll/dispose 纳入池 |
| `shared/schema.ts` | chatRequest.cardId 可选字段 |
| `electron/backend.ts` / `main.ts` / `preload.ts` | 池启用 + unsolicited 广播桥 |
| `src/api.ts` / `src/App.tsx` | 订阅通知 + attach 卡片 |
| `tests/claude-session-pool.test.ts`（+ index 注册） | 池单测（红→绿） |

## 风险与对策

- **池/providers 循环依赖**：池为独立模块，providers 与 chat-manager 单向引用它；unsolicited 用回调注入，不反向 import。
- **stdin 写入与 CLI 兼容**：本机 CLI 2.1.158 已确认支持 `--input-format stream-json`；fake CLI 集成测试 + 真 CLI 手动冒烟双重验证。
- **自发 turn 与用户同时发送竞态**：池 sendTurn 仅在 idle 时接受；turn-active 时新用户请求按"不可复用"处理（杀进程起新进程会丢后台任务 —— 但该场景 = 用户在 agent 自发汇报中途发新消息，与现状打断语义一致，可接受）。
- **泄漏**：closeAll/dispose 必杀全部池进程；BrowserWindow close 清理沿用现有路径（pitfall #112/#136 不触碰）。

## 2026-07-18 lifecycle hardening

- Reuse identity includes the resolved runtime environment and every attachment authorization parent directory. Environment keys are sorted before serialization so equivalent profiles do not cause needless respawns.
- Every pool mutation may carry the expected child identity. Delayed callbacks from a replaced process are ignored and cannot end, rename, write to, or release the newer process.
- Concurrent acquisition for one card uses a monotonic generation. If an older spawn resolves after a newer acquisition, the older child is killed and is never installed in the pool.
- Stop requested before provider launch completes is sticky: a late child is killed immediately rather than escaping stream ownership.

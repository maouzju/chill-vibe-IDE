# 设计：超管 MCP 跨工作区

## 作用域怎么扩

镜像（`WorkspaceSessionMirror`）本来就是**按工作区列**发布的，渲染进程每 2 秒把
`state.columns` 里每一列都推给后端（`src/App.tsx` 的 `publishAll`）。后端 `automation-board-session.ts`
的 `mirrors` Map 已经同时存着所有列的镜像，`readWorkspaceSessionTranscript` 也已经是
跨全部镜像按 cardId 查找。缺的只是三处"只看自己那一列"：

1. 桥接只暴露 `GET /workspace?columnId=`（单个）；
2. MCP 子进程只拉自己那一列，`list_sessions` 只渲染那一列；
3. 写命令的 `columnId` 硬取自环境变量，渲染端 `owner = columns.find(id === command.columnId)`
   找不到目标卡就静默返回。

## 关键设计决定

### 1. 目标列的解析放在 MCP 侧，按 cardId → 镜像反查

`cardId` 是全局唯一 id。MCP 在投递前先 `GET /workspaces` 拿到全部镜像，按 cardId 找到它所属的
`columnId`，再把该 `columnId` 写进命令。渲染端执行器一个字都不用改（它本来就按 `command.columnId`
找 `owner` 列），`admin-create-session` / `admin-await-sessions` 也是同一形状。

被否决：让渲染端在命令的 `columnId` 找不到卡时自己全 state 搜一遍。那样 MCP 的
"幽灵 cardId 校验"就没法做了（命令是单向投递，渲染端没法回传错误），超管会以为发成功了。

### 2. 空工作区也发布镜像

`buildWorkspaceSessionMirror` 原来在「没有会话也没有看板卡」时返回 null，`publishAll` 会跳过并
`forget` 该列。跨工作区后，空工作区正是 `create_session` 往那里派活的目标，必须能被 `list_sessions`
看见、被 `create_session` 校验为存在。改动是让它始终返回镜像（`sessions: []`、`boardCardIds: []`），
载荷有界（空数组），成本可忽略。

### 3. `GET /workspaces` 新路由 + 旧路由保留

同一套 bearer token 与 loopback/Host 校验。MCP 的 `fetchWorkspaces` 优先打 `/workspaces`，
遇到 404（旧宿主）回退到 `/workspace?columnId=<自己的列>` 并包成单元素数组 —— 升级中途
不至于让在跑的旧宿主超管会话全部报错。

### 4. `create_session` 用可选 `columnId` 指定目标工作区

`list_sessions` 输出里每个工作区都带 `columnId`、标题、路径，模型要往别的工作区派活就传
`columnId`。省略 = 自己的列（老行为不变）。MCP 侧用镜像校验该 `columnId` 存在，不存在时
把可选列出来；`create_session` 的模型目录（`CHILL_VIBE_ADMIN_MCP_MODELS`）是全应用共享的
候选表，跨列不需要额外处理。

### 5. `wake_me_when_sessions_finish` 的默认名单仍只限自己的列

`cardIds` 省略时语义保持「自己工作区里所有其它 agent 会话」（渲染端 `resolveSupervisorWakeTargets`
传入的候选卡仍是 `owner.cards`）；传了 `cardIds` 时渲染端改为传全 state 的卡，
让跨列点名能解析。MCP 侧的目标存在性校验始终查全部镜像（显式名单），空名单的
"本工作区没有别的会话"早报错仍只看自己的列，避免跨列有卡时误放行一个注定空等的默认等待。

### 6. 唤醒完成/释放链路不用动

`flushReadyWakeTimers` 的 `validTargetIds` 按全 state 算、`buildWakeTimerTargetReleaseActions`
遍历所有列、`pruneIdleWorkspaceWakeTimerTargets` 对显式名单原样返回 —— 跨列等待目标天然成立。

## 涉及文件

| 文件 | 改动 |
|---|---|
| `shared/schema.ts` | `workspaceSessionMirrorSchema` 加 `title` |
| `src/components/automation-board-mirror.ts` | 镜像带 `title`、始终返回；签名纳入 `title` |
| `server/automation-board-session.ts` | `readWorkspaceSessionMirrors()`，接进桥接 |
| `server/automation-board-bridge.ts` | `GET /workspaces` 路由 + deps |
| `server/automation-board-mcp.js` | 全工作区 list 校验、目标列解析、`create_session.columnId`、工具描述 |
| `server/automation-board-mcp.d.ts` | context 加 `fetchWorkspaces`、工具定义 |
| `server/automation-board-runtime.ts` | 中英文系统提示改「所有工作区」口径 |
| `src/App.tsx` | `admin-await-sessions` 显式名单跨列解析；镜像发布去 null 分支；显式唤醒名单的候选卡来自全部工作区 |
| `src/components/wake-timer.ts` | `selectWakeTimerCandidateCards`（显式名单跨列取卡） |
| `tests/automation-board-mcp.test.ts` | 跨工作区工具/桥接/真子进程用例 |
| `tests/automation-board-mirror.test.ts` | `title` 与空列镜像 |

## 验证策略

- Tier 1，`red → green`：先加测试跑出精确失败，再改生产代码。
- 真子进程端到端用例覆盖跨工作区 `send_session_message` 的命令形状过一次共享 zod schema；`create_session(columnId)` 与 `read_session` 跨列由工具层用例覆盖。
- 渲染端执行器由 `pnpm test:quality` 类型检查 + Electron 运行时用例兜底（含跨工作区显式唤醒名单落盘）。

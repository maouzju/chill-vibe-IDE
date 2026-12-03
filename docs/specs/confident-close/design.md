# 自信关闭 — 设计

## 标记

```
<chill-vibe-confident-close>修了导出按钮点两次才生效，回归测试已通过并提交</chill-vibe-confident-close>
```

`shared/confident-close-marker.ts`：

- `parseConfidentCloseMarker(text)` → `{ summary } | null`。只认**独占一行**、闭合、不在代码块里的标记；多个取最后一个。
- `stripConfidentCloseMarkers(text)`：删闭合块 + 流式中从行首开始的未闭合尾巴（同 pitfall #509 的教训，行中间提到标签名不吞）。
- `buildConfidentCloseInstruction(language)`：注入系统提示的约定。
- `resolveConfidentClose(input)` → `{ close: true, summary } | { close: false, reason }`：纯函数，Chill Vibe 侧全部硬条件。

## 设置与请求

- `AppSettings.confidentCloseEnabled`（默认 false，`normalizeAppSettings` 兜底）。
- `ChatRequest.confidentCloseEnabled`（optional，只在打开时带，服务端只认 `=== true`），经 `buildCodexChatRequestOverrides` 下发。
- 四个系统提示拼装点（Claude / Codex exec / Codex app-server / Gemini 首回合）在 `=== true` 时追加约定。
- Claude 常驻进程签名加 `confidentClose`：系统提示是 argv 的一部分，不换进程就一直是旧约定。

## 已有会话（2026-12-03，C1）

开关或约定文本（含「会话未完成」约定，随语言变）变化后，已有会话的**下一条消息**就按新约定走，之后不再重复带：

- Claude：每次起进程都重带系统提示，常驻进程签名含 `confidentClose`，切换后换进程。
- Codex：exec resume 的 `-c instructions=` 和 app-server `thread/resume` 的 `baseInstructions` 每轮都被 CLI 拿来重建开头的 developer 消息（2026-12-03 codex-cli 0.156.1 真 CLI 抓包，原会话记录里的旧指令不再出现），不用另补。
- Gemini：`--resume` 不带系统提示，由 `server/agent-convention-sync.ts` 补：服务端按会话号把「上次生效的约定指纹」记在数据目录 `agent-convention-sessions.json`（最多 1000 个会话），续聊时指纹不同就在这条 stdin 前加一段 `<system_instructions>`：打开 → 两段约定全文；关闭 → 一句「此约定已停用」；只有「会话未完成」约定变了 → 只补它。回合正常结束（onDone）才记，失败的回合下一轮再补。没有记录的旧会话按「自信关闭关着」算：开着补一次，关着什么都不带。
- Claude 路径没动，提示词缓存不受影响；Gemini 只在变化后那一轮多一段文字。

## 结算

`App.tsx` 的 `onDone`，正常终态（`runSuccessCallbacks`）且设置打开、最终回复能解析出标记时，
挂一个定时器（`wakeTimerCompletionStabilityMs + 400ms`）。

为什么不在 `onDone` 里立刻关：稳定窗口里还要跑自动鞭策、计时唤醒放行、自动化看板触发，它们都按卡 id 找这张卡；
先关掉会让等它的人只能等到兜底超时。

定时器触发时按**当时的**卡片状态重新过一遍 `resolveConfidentClose`（这段时间里用户可能已经开始打字或发了新消息），
草稿以输入框里实际的字为准（`textarea[data-composer-card-id]`）：`card.draft` 空闲 3 秒才同步，比判定晚（pitfall #516）。
通过才调 `closeTab`（在 `closeTab` 内先生成确定性的 `archiveEntryId` 再 dispatch，避免 `applyActions` 与 React `useReducer` 两次调用 `ideReducer` 产出不同归档 id），
再从关闭前后 `sessionHistory` 的差集里拿到归档条目 id 与 `sessionId`，供通知和顶栏记录上的「恢复」使用（走既有的 `handleRestoreSession`）。
渲染与恢复读取历史条目时统一走 `resolveConfidentCloseHistoryEntryId`：优先按 `entryId` 精确匹配，命不中再按工作区 + `sessionId`（或无 `sessionId` 时的标题 + 时间窗）兜底认回旧记录。

## 通知

`App` 内存态 `confidentCloseNotices`（最多保留 5 条，旧的挤掉；不持久化，重启即清，会话仍在历史里）。
右下角固定浮层 `.confident-close-stack`，每条：标题、摘要、「恢复」「知道了」。

## 测试

`tests/agent-convention-sync.test.ts`：已有会话补带（只补一次、关闭说停用、失败重补、Gemini stdin 形状、Codex resume 带当前指令）。
`tests/confident-close-marker.test.ts`：解析 / 剥离 / 判定各条硬条件 / 设置归一化 / 请求下发 / 四个系统提示开关两态 / 常驻进程签名。
`tests/chat-interrupt.spec.ts`：真跑一遍「关闭 → 通知 → 恢复」（明暗两套通知快照），以及三种不关：只写了已解决、开关没开、用户已经开始打字。
`tests/theme-check.spec.ts`：设置页多出的开关（默认不勾）。

# 「额外消耗」角标 — 设计

## 四个计数，各从哪儿来

| 计数 | 谁数 | 挂在哪 |
| --- | --- | --- |
| 503/断线自动重试 `disconnects` | 服务端，按流累计 | 断线续传代理的每次重试（按请求头认卡）+ Claude `system/api_retry` + Codex 原生重连 |
| 整轮重发 `turnResends` | 渲染端 | `recoverLiveStream` 真正发出续传请求、且没有清会话，**且被放弃的流拿到过回复** |
| 会话清空后带摘要重开 `sessionRestarts` | 渲染端 | `recoverLiveStream` 清会话重开；之后这张卡仍没会话时用户再发的带历史请求。**都要求被放弃的流拿到过回复，或要重放的历史里有模型产出** |
| 缓存整段重写 `cacheRewriteCount/Tokens` | 服务端，仅 Claude 主线程 | 每次主线程请求的 `message_start` |

### 503 重试为什么要改代理

起初打算用渲染端的 `onStats(disconnect)`。核实代码后不成立：断线续传代理（`server/resilient-proxy.ts`，默认开、默认 6 次）
是按 provider 共用的一个本地服务，重试只记进全局 `proxy-stats`，从不进任何一张卡的流；`onStats(disconnect)` 只有 Codex 原生
重连占位那一处在发，而且会在重连时随 backlog 重放，渲染端照单累加会重复计数。

2026-12-02 用假中转站实测 Claude CLI 2.1.322：每个请求都带 `X-Claude-Code-Session-Id`，值就是 `system/init` 的 `session_id`；
CLI 自己的重试在 stdout 上是 `system/api_retry`（`error_status: 503`）。于是：

- 代理在「这次失败之后还会重试」时，按请求头里的会话号通知订阅方（`subscribeResilientProxyRetries`），不改重试本身；
- Claude 回合解析器订阅它，只认自己会话号的；`system/api_retry` 同样计入；
- Codex 原生重连占位（原来只发 `onStats`）同时累加这一项。

三者都变成「这条流到目前为止重试了几次」的累计值，随 `context_usage` 事件发出。

### 缓存整段重写的判据（`detectClaudeCacheRewrite`）

`cache_creation_input_tokens >= 20000` 且 `cache_read_input_tokens < 0.2 × cache_creation_input_tokens` 记一次，tokens 记
`cache_creation_input_tokens`。全新会话（请求没带会话号 → 进程不带 `--resume` 起，keepalive 池也只在带会话号时复用进程）的第一次
主线程请求是正常冷启动，不算。只看 `parent_tool_use_id` 为空的 `message_start`：子 Agent 各有各的缓存前缀。

被否决：按距离上一次请求的时间判断缓存过期——服务端拿不到上游的真实缓存 TTL，用量里的读写比才是结果本身。

## 事件与落盘

- `StreamContextUsageEvent` 加三个可选字段 `retryCount` / `cacheRewriteCount` / `cacheRewriteTokens`，都是**这条流的累计值**。
  `mergeContextUsageEvents` 取后一条有的值（累计值只增不减），压缩的 `reset` 不清它们。
- `ProviderTurnUsage`（`done.usage`）加 `cacheRewriteCount` / `cacheRewriteTokens`，只在 > 0 时出现，没有时 payload 形状不变。
- 渲染端按 `streamId` 记上一次见到的累计值，只把增量加进这张卡的「待记账」：重连时 backlog 重放同一个累计值，增量为 0，
  不会重复计数；整轮重发换了 `streamId`，从 0 重新算。
- 「待记账」放在 `context-usage-store.ts`（和占用同一个外部 store、同一组订阅者）：每次变化只让指示器重渲染（pitfall #256/#265）。
- 回合收尾统一出口 `settleRunEndForCard`：有 run-duration 消息时把待记账写进它的 meta 并清零；没有（后台任务还挂着）就继续留着，
  等下一次收尾。meta 每个数一个键（pitfall #180）：`wasteDisconnects`、`wasteTurnResends`、`wasteSessionRestarts`、
  `wasteCacheRewriteCount`、`wasteCacheRewriteTokens`。`done.usage` 的两个缓存字段经 `attachTurnTelemetry` 写进同名键，
  记账时取两者较大值（待记账覆盖了整个逻辑回合，含被重发掉的流）。

### 一个字没回的重发 / 重开不算（2026-12-04）

中转站上 Fable 5.2 挂了 75 分钟，一张只发了一句话的卡每 4 分钟「原地续一次 → 清会话重开一次」，记出重发 11 + 重开 11。
这 22 次一个字都没拿到（503 在回复开始前就被拒），重开要重放的也只有用户那一句，没有多花钱。于是：

- 渲染端记「当前这条流拿到过回复」：文字、`assistant_message`、任何 activity（含思考——思考也计费）、带 `used` 的 `context_usage`
  （只带重试计数 / 窗口大小的不算）。`attachStream` 接上新流时清零；不按 streamId 记，因为出错收尾会先清掉卡上的 streamId。
- `resolveRecoveryResendWaste`：原地续传 / 原生分叉只在被放弃的流拿到过回复时记重发；清会话重开在「拿到过回复」或
  「要重放的历史里有模型产出」（`hasReplayableModelOutput`：assistant 文字或工具调用，报错回显 / 日志不算）时记重开。
  只重放最后一句的 fresh-only 重开不看历史。
- 503 重试次数照旧记（本来就标了「一般不计费」）。

## 显示

- `src/components/turn-waste.ts` 纯函数：读写 meta、把整段对话的记录加起来、加上待记账、生成提示行。
- `describeContextUsage` 接受 `waste`：有消耗时提示末尾追加「额外消耗」一段、`aria-label` 同步追加，并返回 `hasWaste`。
- 指示器有消耗时在圆环右上角画 `.composer-context-usage-waste`：绝对定位、`--warn` 底、`--panel-strong` 色的「!」（画成 SVG：9px 的圆里用字体画，1 倍缩放下糊成一团），外圈一道
  `--panel-strong` 描边把它和同色的警示档圆环隔开；150ms 淡入。圆环不在（窗口未知）时贴在数字右上角。
- 气泡加 `white-space: pre-line`，按行显示；原来缓存命中那行的 `\n` 之前被折成空格，这里顺带变成真换行。

## 耗时行

- 记账本来就落在 run-duration 消息的 meta 上，`MessageBubble` 渲染耗时行时用 `readTurnWasteMeta` 读同一条消息，
  `describeTurnWasteInline` 拼短段（只列不为 0 的项，`·` 分隔），挂在 `.message-run-duration-waste` 里，颜色沿用耗时行本身，不加警示色。
- 有短段时整行 `title` 用 `describeTurnWaste().tooltip`（和圆环悬停同一段文字）。
- 视觉回归：`tests/theme-check.spec.ts` 的 `agent run duration waste tail`（明暗两张，断言一行放得下）。

# 中转站健康度与「额外消耗」统计 — 设计

## 中转站标识

`shared/relay-health.ts`：中转站用 `provider|规范化上游地址` 作键（去空白、去末尾 `/`、小写），不用 profile id——
断线续传代理按上游地址共用（`ResilientProxyPool` 的键），代理根本不知道是哪个 profile；按地址认还能让改名不拆历史。
条目没填地址时按 CLI 官方默认地址（与 `server/providers.ts` 同一份 `defaultProviderBaseUrls`）。

`resolveTurnRelay(settings, provider, model)` 复刻服务端 `resolveProviderRuntimeCore` 的选路顺序：本地模型条目 →
模型绑定的 profile（有 key）→ 路由关着 = 「CLI 自带配置」→ 官方会员登录 → 当前启用的 profile（有 key）→ 否则「CLI 自带配置」。
显示名优先取当前设置里同键 profile 的名字，取不到用记录时的名字，再取不到用主机名。

## B2：代理统计补字段

- `ProxyStatsEntry` 加可选 `upstream`（上游地址，按字段截断）与 `firstTokenMs`。老文件没有这两个字段照常读。
- `record()` 返回一个句柄 `{ setFirstTokenMs(ms) }`：首字到达时改**同一条** request 记录，不另起一条（条数上限 1000，
  加一条会把能回看的时间窗口砍半）。只写第一次；记录已被挤出上限时静默忽略。仍走节流异步落盘（pitfall #269/#274）。
- 首字：本地代理从收到请求起，到第一个「不是心跳/开场」的 SSE 块转给 CLI 为止（`isFirstTokenSseBlock`：
  跳过注释行、`ping`、`message_start`、`response.created/in_progress/queued`、`error`、`[DONE]`）。包含中间重试的等待——这就是用户实际等的时间。
- Gemini 清洗代理（`server/gemini-sse-proxy.ts`）只对流式请求（URL 含 `streamGenerateContent`）记 request / 首字；
  上游 5xx 或连接失败记 `disconnect` + `recovery_fail`（它不重试）。
- 失败率 = 失败的上游请求 / 发出的上游请求。断线续传代理每次失败都记一条 `disconnect`，除了最后放弃那次，后面都跟着一次重试，
  所以发出的上游请求 = `request + disconnect − recovery_fail`。只认带 `upstream` 的记录（渲染端补记的那几类没有地址，不混进来）。
- 渲染端复用已有的 `fetchProxyStats(since)`，不加新 IPC；设置 → 路由打开时每 15 秒拉一次近 1 小时的记录，按条目算。

## B1：额外消耗账本

- 回合收尾 `settleRunEndForCard` 把待记账写进 run-duration 消息后，同一份数据经注册的记账器发给服务端：
  `{ at, provider, relayKey, relayLabel, waste }`。记账器由 App 注册一次（读当时的设置与卡片解析中转站），
  不改 `settleRunEndForCard` 的签名和三个调用点。
- 服务端 `server/turn-waste-ledger.ts`：按「本地日期 × 中转站键」累加成桶，存 `turn-waste-ledger.json`，留 400 天；
  只在有消耗的回合收尾时写，2 秒节流异步落盘 + 退出同步兜底（与 proxy-stats 同一套序号防旧快照回写）。
- 传输：桌面 IPC `desktop:turn-waste-ledger` / `desktop:record-turn-waste`；纯 web 走 `GET /api/turn-waste` 与 `POST /api/turn-waste`。
- 统计卡「额外消耗」：合计一行 → 按中转站表 → 按天表（日期倒序，只列有消耗的天 × 中转站）。按中转站表按事件总数排序。
  不改原有的 30 秒节流重算；这块自己 30 秒拉一次账本。

被否决：从消息 meta 现算——归档会话送进渲染进程时 meta 已剥掉，关掉的卡就没了；把账本放进 AppState——每次落盘整份状态都带上它，
还要改共享 schema 与归档链路。

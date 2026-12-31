# 手机远程监工模式 — Design

## 总体架构

```
手机浏览器 ── HTTP/SSE(0.0.0.0:8791?token=...) ──> RemoteMonitorManager (server/remote-monitor.ts)
                                                        │ deps 注入
                                    ┌───────────────────┼───────────────────────┐
                            loadSnapshot()        tapStreams(listener)    listActiveStreams()
                                    │                   │                       │
                        loadStateForRenderer()      ChatManager.tapAll     ChatManager.listActiveStreams
                                                        └── 同一个 ChatManager 实例（electron/backend.ts）

桌面 UI（App.tsx 顶栏按钮 + QR 弹窗）── IPC desktop:remote-monitor-* ──> electron/main.ts ──> backend
```

## 模块设计

流回放与桌面共用 `streaming-transcript-cost` 传递的位置和身份。只在当前流内按原气泡或原生编号定位文本。回放携带绝对位置，实时输出一律追加，整条覆盖会重设位置。历史接管按流号或确切的无编号段 ID，不拿往轮工具或答案的同名编号去重。

同轮较早的气泡也可能滚出回放。只替换能逐条匹配的消息，明确撤回与没见过分开处理。每条连续输出只记一段，有断档才新开段；渲染时从主机历史按位置取缺口，历史有缺口时只传合法的缺失字符数，不附带其他元数据。结束后先核对正文，不能只因看到一条同轮消息就交接。

### 1. `server/chat-manager.ts` 扩展

- `StreamRecord` 增加 `cardId?: string`（`createStream` 时从 `request.cardId` 记录；unsolicited 流用 `entry.key`）。
- `tapAll(listener: (event: ChatStreamTapEvent) => void): () => void` — 全局订阅。`emit()` 在通知 per-stream subscribers 之后广播 `{ streamId, cardId, envelope }`。`createStream` 时先广播一条 `{ streamId, cardId, envelope: null, created: true }`？——不引入特殊事件：tap 事件统一为 `{ streamId, cardId, envelope }`，新流的第一条真实事件天然携带 streamId，手机端据此建流。（快照里有 card.streamId 可对齐。）
- `listActiveStreams(): Array<{ streamId, cardId?, terminal, backlog: StreamEnvelope[] }>` — 直接暴露各流 backlog 的浅拷贝，供 SSE 连接时回放。
- 导出类型 `ChatStreamTapEvent = { streamId: string; cardId?: string; envelope: StreamEnvelope }`。

### 2. `server/remote-monitor.ts`（新）

```ts
type RemoteMonitorDeps = {
  loadSnapshot: () => Promise<RemoteMonitorSnapshot>
  tapStreams: (listener: (event: ChatStreamTapEvent) => void) => () => void
  listActiveStreams: () => ActiveStreamView[]
}
createRemoteMonitorManager(deps) => {
  start(options?: { port?: number; host?: string }): Promise<RemoteMonitorRuntimeInfo>
  stop(): Promise<void>
  getStatus(): { running: boolean; url?: string; port?: number; clientCount: number }
}
```

- `start()`：幂等（已运行直接返回现状）。`crypto.randomBytes(16).toString('hex')` 生成 token。`http.createServer` 监听 `0.0.0.0`；优先端口 `CHILL_VIBE_REMOTE_MONITOR_PORT` ?? 8791，`EADDRINUSE` 时回退 `listen(0)`。启动时 `tapStreams` 挂 tap，`stop()` 时解除。
- URL 构造：`http://<lanIPv4>:<port>/?token=<token>`；LAN IP 取 `os.networkInterfaces()` 第一个非 internal IPv4（找不到时回退 `127.0.0.1` 并在状态里标注）。
- 路由（全部先过 token 校验，非 GET 一律 405）：
  - `GET /` → `text/html` 手机页面（模板字符串，token 通过 URL query 带入页面 JS）。
  - `GET /api/snapshot` → `application/json`。
  - `GET /api/events` → SSE：先对 `listActiveStreams()` 的每个流回放 backlog（每条事件包一层 `{ streamId, cardId, event, data }`，SSE event 名统一 `stream`），再实时转发 tap 事件；15s 心跳注释行防中间设备断连。
- 只读保证：整个 server 没有任何会调用写路径的分支。
- SSE 客户端计数暴露在 `getStatus().clientCount`。

### 3. snapshot 形状（`RemoteMonitorSnapshot`）

从 `loadStateForRenderer()` 的 `response.state` 映射：

```ts
{
  generatedAt: number,
  columns: Array<{
    id, title,
    cards: Array<{
      id, title, provider, model, status, streamId?,
      lastMessagePreview?: string   // 最后一条 assistant/user 消息文本前 200 字符
    }>
  }>
}
```

注意：**不发 messages 全量**（pitfall 183 的教训——不把整段转录发出去）。

### 4. Electron 接线

- `electron/backend.ts`：`ChatManagerLike` 增加 `tapAll`/`listActiveStreams`；懒加载 `remoteMonitorManager`（模仿 MusicManager 模式，pitfall 79：构造保持惰性），deps 用真实 `loadStateForRenderer` + `getChatManager()`。新方法：
  - `startRemoteMonitor(): Promise<{ url, port, token, lanFallback }>`（内部同时用 `qrcode` 生成 `qrDataUrl` 一并返回）
  - `stopRemoteMonitor(): Promise<void>`
  - `getRemoteMonitorStatus()`
  - `dispose()` 里追加 remote monitor 关停。
- `electron/main.ts`：三个 `ipcMain.handle('desktop:remote-monitor-start|stop|status', ...)`。
- `electron/preload.ts` + `src/electron.d.ts`：暴露 `startRemoteMonitor/stopRemoteMonitor/fetchRemoteMonitorStatus`。
- `src/api.ts`：`requireDesktopAction` 模式（无 web fallback——web 模式本来就是浏览器，不需要监工服务）。

### 5. 手机页面（内联模板）

单 HTML：顶部状态条（连接状态/通知开关）＋卡片列表；点卡片进入流视图（delta 累积文本 + assistant_message 覆盖 + edits activity 渲染文件列表，`<details>` 折叠 patch）。
通知：SSE `done`/`error` → `navigator.vibrate([200,100,200])` + WebAudio 短提示音（首次 touch 解锁 AudioContext）+ `document.title = '✅ ...'` + 尽力 `Notification`。
纯 vanilla JS，无依赖；深色配色手写（不进主题 token 体系——独立页面）。

### 6. 桌面 UI

- App.tsx 顶栏 `app-topbar-frame` 内、`app-titlebar-controls` 前加 `app-topbar-remote-monitor` 按钮（手机图标 SVG，`title`/`aria-label` 走 i18n）。运行中时按钮加 `is-active` 状态色。
- 弹窗模仿 Codex Fast Mode 弹窗（`structured-preview-layer/backdrop/dialog/card/header/body` + `AppButton`）：显示 QR `<img>`（data URL）、URL 文本（点击复制）、客户端连接数、"停止监工"按钮。
- i18n：`LocaleText` 增加 `remoteMonitor*` 键，zh-CN + en 同步补齐。

## 安全考量

- token 随机 128-bit，启动即生成，停止即失效；URL query 携带（局域网 HTTP 场景的现实折中，QR 码即物理授权）。
- 服务只读，最坏泄露面为会话输出内容本身；监听 0.0.0.0 需要用户显式点击开启（默认关闭、不持久化）。
- 对 token 比较使用 `crypto.timingSafeEqual`。

## 测试设计（先红后绿）

`tests/remote-monitor.test.ts`（fake deps 注入，`listen` 后用 fetch 打真实端口——仿 `tests/resilient-proxy.test.ts`）：
1. 无 token / 错 token → 401；POST → 405。
2. `/api/snapshot` 返回注入的快照 JSON。
3. `/api/events` 连接后先收到 backlog 回放，再收到 tap 实时事件（含 done）。
4. `stop()` 后端口拒绝连接、tap 解除。
5. `/` 返回含 token 引导的 HTML。

`tests/chat-manager-tap.test.ts`：
1. `tapAll` 收到 emit 的事件（带 streamId/cardId）。
2. `listActiveStreams` 返回 backlog；terminal 流被剔除或标注。
3. 退订后不再收到。

（ChatManager 测试需要 fake provider——检查现有 `tests/chat-manager-backlog.test.ts` 怎么做，复用其手法。）

注册进 `tests/index.test.ts`（pitfall 3）。

## V2 — 互动命令链（2026-07-10）

### 原则

渲染进程是 board state 的唯一主人（reducer + 现有 handler 承载全部业务规则：
模型切换的 session 作废、发送的 session 续传/模型解析、addTab 的模型继承）。
手机写命令因此**不在主进程执行**，而是转发进渲染进程复用同一条代码路径：

```
手机 POST /api/actions（token + zod 校验）
  → RemoteMonitorManager deps.dispatchCommand(command)
  → electron/main.ts: 广播 webContents.send('remote:command', command)（无窗口 → false → 503）
  → preload: CustomEvent 'chill-vibe:remote-command'
  → src/api.ts: subscribeRemoteCommands(handler)
  → App.tsx useEffect 执行器（仿 unsolicited-stream 先例）：
      send-message              → sendMessageRef.current(columnId 反查, cardId, prompt, [])
      stop-stream               → requestStopForCard(cardId, 'manual')
      add-tab                   → applyAction({type:'addTab', columnId, paneId: getFirstPane(layout).id})
      set-card-model            → changeCardModelSelection(columnId, cardId, provider, model)
      set-card-reasoning-effort → changeCardReasoningEffort(columnId, cardId, effort)
```

命令为 fire-and-forget（主→渲染单向 send）；手机端提交后延时刷新 snapshot 观察结果，
流式反馈天然经由已有 SSE tap 到达。

### 命令 schema（shared/schema.ts）

`remoteMonitorCommandSchema` = discriminatedUnion('type')：
- `send-message` { cardId, prompt: min(1) }
- `stop-stream` { cardId }
- `add-tab` { columnId }
- `set-card-model` { cardId, provider, model }
- `set-card-reasoning-effort` { cardId, reasoningEffort }

服务端 POST /api/actions 用它校验（400 on 校验失败），渲染端执行器共享同一类型。

### snapshot V2

每卡追加：`reasoningEffort`、`modelOptions: [{model,label}]`（shared/models.ts 按 provider 过滤
picker-visible）、`reasoningOptions: [{value,label}]`（shared/reasoning.ts 按 provider+model
过滤，zh-CN 标签）。列追加 `provider`。

### 手机页面 V2

- 详情页底部固定 composer（textarea + 发送；运行中变停止）；
- 详情页头部模型/档位 select，改动即 POST set-card-model / set-card-reasoning-effort；
- 列表页每列尾 "＋ 新会话"（POST add-tab 后延时刷 snapshot）；
- 详情视图以 cardId 为主键（streams 按 cardId 关联最新 streamId），发送后新流自动接上。

### 安全升级

token 从"只读观看"升级为"远程操作"。i18n `remoteMonitorSecurityNote` 更新为操作权警示。
405 语义调整：仅 `/api/actions` 接受 POST，其余端点仍 GET-only。

## V2.4 — 混合模型列表与吸顶返回

- `RemoteMonitorCardSnapshot.modelOptions` 从 `{ model, label }[]` 扩为 `{ provider, model, label }[]`。快照直接遍历共享 `MODEL_OPTIONS`，按 `isModelPickerOptionVisible()` 过滤工具模型，不再按卡片当前 provider 截断列表。
- 手机端 `<option>` 同时保存 provider 与 model；change 事件从当前选项读取两者并发送 `set-card-model`，从 Codex 切 Claude（或反向）时复用现有 renderer handler 完成 session 作废与状态更新。
- `backBtn` 移入已有 `position: sticky` 的全局 `<header>`，详情页显示、列表页隐藏。打开详情时页头标题改为卡片名，返回列表时恢复“Chill Vibe 监工”，保证长会话中随时能返回。
- 根文档使用 `min-height: 100%` 而不是固定 `height: 100%`；固定高度会把 sticky 元素的包含块限制为一个视口，长会话滚过首屏后页头仍会被带走。

## V3 — 与局域网派发共用服务（2026-12-01）

同一个 HTTP/SSE 服务现在还承载「局域网远程派发」的按项目限定范围的链接，见 `docs/specs/lan-remote-dispatch/`。
对监工本身的影响只有两点：

- 监听端口与全权令牌解耦：「停止监工」调 `stopOwnerAccess()`，只作废全权令牌；还有有效派发链接时服务继续开着。
- `getStatus().running` 表示「全权链接是否开着」，`clientCount` 只数全权连接。
- 手机监工页同样获得贴图、发送即回显、历史自动重拉（页面是同一张）。

以同一流的历史消息为位置锚点，已经显示的文字和活动不在末尾重画。开场只与本轮之前尚未匹配的末尾用户消息核对；已撤回条目不恢复。确认历史包含当前文字和活动且命令状态没有落后，再交还给历史。

### 远程正文与桌面一致（2026-12-31）

随 Electron 编译一份离线浏览器入口，复用桌面 Markdown、主题排版、GIF 和看图器，远程只适配资源地址。每个分栏按消息身份复用节点，用户主动上翻后停止跟随。历史传消息编号，流式传原始气泡或流和条目编号。
主机从受信任的卡片和助手正文、活动流核对资源引用，复用桌面路径解析和消息快照。只提供图片、媒体与隔离预览的独立 HTML，拒绝网络文件路径，不提供通用目录服务。派发按当前范围和工作区真实路径复核。HTML 脚本不能接触监工令牌或同源存储。

独立 HTML 在不允许同源访问的沙盒内运行。外层固定文档基址，预览可刷新，页面脚本拿不到主机链接参数。需要记住选项时，按链接和文件区分浏览器本机存储，只转发此沙盒自己的键值，最多 256 Ki 个字符。预览不加载项目里的其他文件，不同步其他设备的选择。

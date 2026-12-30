# 局域网远程派发 — Design

## 总体

不新开服务，直接在 `server/remote-monitor.ts` 的同一个 HTTP/SSE 服务上加「访问范围」：

```
令牌 ──resolveAccess──> { kind: 'owner' }                     手机监工，全权（原行为）
                    └─> { kind: 'dispatch', link }            派发链接，范围 = link
```

写命令仍然只走 `deps.dispatchCommand` → 渲染进程复用电脑端 handler（remote-monitor design 的 V2 原则不变）：
对方建的会话因此就是用户项目里的普通 tab，「主机实时可见、可干预」不需要任何额外同步。

## 持久化（2026-12-02）

- 数据目录下 `remote-links.json`：`{ version: 1, port, ownerToken, links: [{ id, token, columnId, projectName, access, createdAt, cardIds, closedCardIds, selfClosedCardIds }] }`。
- 由 `createRemoteMonitorManager` 的可选依赖 `persistence: { load, save }` 读写；每次令牌 / 链接 / 归属变化后排队整份重写（串行，后写覆盖先写）。
  `stop()`（应用退出）只关服务、**不**改盘上记录；`stopOwnerAccess` / `revokeDispatchLink` 才把对应令牌从盘上去掉。
- 启动：主进程开好窗口后调后端 `restoreRemoteMonitor()` → `manager.restore()`，盘上有有效令牌才监听，端口优先用记录的那个。
  仍守 pitfall 79：后端构造期不读盘，恢复由主进程在数据目录配好之后显式触发。
  `start()` / `createDispatchLink()` 先等恢复完成，免得弹窗抢先生成一个新令牌把旧的顶掉。
- 恢复时 `seenSavedCardIds = cardIds`：重启后落盘态就是权威，盘上已经没有的卡直接判成「被主机关闭」。
- `seenLiveCardIds`、`columnCardIds`、上传登记等运行期信息不入盘。

## 链接模型

```ts
type DispatchLink = {
  id: string            // 给桌面 UI 用的句柄，不是令牌
  token: string         // 128-bit 随机
  columnId: string      // 绑定的项目（工作区列）
  projectName: string   // 生成时的列显示名，进 URL 路径
  access: 'own' | 'project'
  cardIds: Set<string>  // 本链接创建的卡
  columnCardIds: Set<string>      // 最近一次快照里该列的全部卡（project 权限判定用）
  foreignCardIds: Map<string, number>  // 判定为「不在本列」的卡 → 判定时间，15s 过期
}
```

URL：`http://<host>:<port>/p/<encodeURIComponent(projectName)>?token=<token>`。`/` 与 `/p/*` 返回同一张页面。

## 范围判定

- `own`：只认 `cardIds`。
- `project`：`cardIds` ∪ 该列当前的卡。列成员来自 `deps.loadSnapshot()`，按需刷新（单飞）。
  快照来自落盘态，可能比渲染进程晚一拍，所以「不在本列」的结论只缓存 15 秒，不做永久否定。

各端点在派发范围下：

| 端点 | 行为 |
|---|---|
| `GET /api/snapshot` | 只回绑定列；`own` 再按 `cardIds` 过滤；附 `scope: { kind: 'dispatch', projectName, access }` |
| `GET /api/history` | 卡不在范围内回 404（与「卡不存在」同码，不泄露存在性） |
| `GET /api/events` | 回放与实时都按范围过滤；`project` 下遇到未知卡先挂起、刷新列成员后按原顺序放行或丢弃 |
| `POST /api/actions` | `add-tab`：忽略客户端给的 columnId / cardId，服务端生成 cardId、登记到链接、强制绑定列，202 回 `{ accepted, cardId }`；其余命令的 cardId 不在范围内回 403 且不转发 |

`remoteMonitorCommandSchema` 的 `add-tab` 增加可选 `cardId`，渲染端执行器原样传给 `addTab` action
（reducer 本来就支持指定 cardId，超管建会话是先例）。

## 生命周期

- 服务监听与「全权令牌」解耦：`ensureServer()` 负责监听 + 挂 tap；`start()` = ensureServer + 启用全权令牌。
- `stopOwnerAccess()`：还有派发链接时只作废全权令牌并断开全权连接；没有链接时等同 `stop()`。
- `revokeDispatchLink(id)`：删链接 → 给它的 SSE 连接写 `event: revoked` 后断开 → 没有链接且全权也关着时 `stop()`。
- `setDispatchLinkAccess(id, access)`：改权限 → 给它的 SSE 连接写 `event: scope`。
- `stop()` / `dispose()`：全停，链接清空。
- `getStatus().running` 仍表示「手机监工（全权）是否开着」，`clientCount` 只数全权连接。

## Electron 接线

`backend`：`createRemoteDispatchLink / revokeRemoteDispatchLink / setRemoteDispatchLinkAccess / listRemoteDispatchLinks`；
`stopRemoteMonitor` 改调 `stopOwnerAccess()`。`main.ts` 四个 `desktop:remote-dispatch-*` IPC，preload / `electron.d.ts` / `src/api.ts` 同步。

## 桌面 UI

沿用顶栏手机图标弹窗，在监工二维码下方加「局域网派发」区：选项目 → 生成链接；
已有链接逐条显示 项目名 / 链接（点击复制）/ 会话数与在线数 / 「允许查看和操作我的会话」开关 / 「作废」。
有有效链接时顶栏图标同样点亮。

## 远程页面

同一张页面，按快照里的 `scope` 调整：标题显示项目名；401 或 `revoked` 事件 → 全屏「链接已失效」并停止重连；
`scope` 事件 → 重新拉快照，当前打开的卡不在范围内了就退回列表；新建会话拿到 cardId 后轮询快照直到卡出现并自动打开。
宽屏（≥960px）且打开了会话时变成左列表右对话的双栏，手机窄屏保持原样。

## 安全

- 派发令牌与全权令牌互不相通；比较一律 `timingSafeEqual`。
- 默认 `own`：对方读不到、也碰不到主机的任何会话；`project` 也越不出绑定的项目。
- 需要讲清的事实：对方的 agent 以主机用户的身份在主机上跑，能执行命令、读写磁盘 —— 这不是只读分享。UI 文案必须写明。

## 测试（先红后绿）

- `tests/remote-dispatch.test.ts`：own 范围的快照 / 历史 / 写命令 / 事件过滤；add-tab 服务端生成 cardId 并强制列；
  project 权限放开与收回（含放开后才新建的会话事件不丢不乱序）；作废后 401 + SSE 断开；停止监工不影响派发链接。
- `scripts/smoke-remote-dispatch.mjs`：真服务 + 无头浏览器，走「打开链接 → 新建 → 发需求 → 放开 → 收回 → 作废」并可出截图。
- `tests/theme-check.spec.ts`：弹窗派发区两套主题截图，并断言一屏放得下。

## 贴图与历史对话（2026-12-01 追加）

### 贴图

- `POST /api/attachments?token=`：JSON `{ fileName?, mimeType, dataBase64 }`（`attachmentUploadRequestSchema`，体积上限 15MB），
  经 `deps.storeAttachment` 落进主机的附件目录（与桌面端粘贴同一个 `storeImageAttachment`），201 回 `{ attachment }`。
  每条派发链接最多登记 300 张（防灌盘，数值可调）。
- 服务内存里登记 `uploads: id → { attachment, link }`。`send-message.attachments` 只认登记过、且是**同一条链接**（全权链接对全权链接）
  上传的 id，文件名 / 大小以登记的为准；否则 400 且不转发。附件 id 就是主机附件目录里的文件名，
  不这样卡，对方可以拿一个猜来的 id 把主机的图塞进自己的消息再读回去。
- `GET /api/attachment?id=&token=`：全权链接任意可读；派发链接只能读「自己上传的」或「经历史接口下发过的消息里的图」
  （`link.viewableAttachmentIds`，权限收回时清空）。其余一律 404。
- 渲染端执行器把 `command.attachments` 原样传给 `sendMessage`，之后与桌面端粘贴走完全相同的路径。

### 历史对话

症状（2026-12-01 用户）：对方发完消息页面上什么都没有、也看不到历史对话。
根因：页面只在点开会话那一刻拉一次历史，之后全靠流事件；而会话正在跑时发的消息是**插进当前回合**或排队的，
主机不新开一轮，页面一条事件都收不到。

- 快照每张卡带 `revision`（消息条数 + 最后一条的 id 与长度）。页面发现打开着的那张卡指纹变了，就后台重拉历史。
- 动作成功 / 回合结束之后补看快照三次（1.2s、4s、10s）——主机是排队写盘的，落盘比事件晚一拍。不做常驻轮询：每次快照主机都要整份读盘。
- 发送成功后本地立刻回显（灰色「待确认」）；主机那边出现同文消息（流事件或历史，数量比发出时多）后回显撤掉。
- 渲染以落库历史为底稿。助手消息 / 活动的落库 id 带着所属回合的 streamId（`createStructuredMessageId`），据此：
  - 一轮流在「历史还没完整收进它」期间自己画，历史里属于它的半截内容让位，避免同一段话两遍；
  - 流结束、且结束之后拉到的历史里已经有它 → 完全交给历史；
  - 流里的用户消息只与历史**末尾**（最后一条助手输出之后）的用户消息去重，更早的同文消息不误伤。

### 验证

- `tests/remote-dispatch.test.ts`：上传 / 带图发送 / 伪造附件 id / 跨链接隔离 / 主机图片随权限可读与收回。
- `tests/remote-monitor-page.test.ts`：回显与交接、历史接手不重复、半截历史让位给实时流（真跑页面脚本）。
- `scripts/e2e-remote-dispatch-electron.mjs`：真 Electron + 真模型：贴一张红图让模型说颜色、回合进行中再发一条、刷新后历史与图片都在。

## 对方开的会话：主机侧标识与关闭（2026-12-01 追加）

症状（2026-12-01 用户）：第二个同事拿到链接新建了会话，主机以为是自己开的顺手关了；对方接着发消息，
页面提示「已发送」，主机这边什么都没出现。
根因两条：① 对方建的卡就是普通 tab，主机这边没有任何区别；② 链接的 `cardIds` 只进不出，关掉的卡仍被当成
「本链接的会话」放行，命令转给渲染进程后因为找不到卡被静默丢掉。

### 主机侧

- 卡片字段 `remoteDispatched`（`shared/schema.ts`，`normalizePersistedCard` 白名单同步）。渲染端执行器只在
  `add-tab` 带 `cardId`（= 派发链接建的）时给 `addTab` action 加 `remoteDispatched: true`。
- `getPaneTabIcon` 里优先于 provider 图标；tab 加 `is-remote-dispatched`，颜色走 `--remote-guest` /
  `--remote-guest-contrast` 两个 token（与运行中的暖色、有新结果的蓝色都不撞）。
- 关闭确认放在 `App.tsx` 的 `closeTab` 开头 —— 所有关闭入口都汇到这里，且必须在停流、清排队之前拦下。
  待确认的目标攒在 `remoteCloseConfirmTargets`，批量关闭只弹一次。

### 服务端：「被主机关掉」的判定

- 链接多记两样：`closedCardIds`，以及「确实在主机上出现过」的卡（`seenLiveCardIds` / `seenSavedCardIds`）。
  **出现过又没了**才算关闭；刚建、主机还没来得及建卡的不算。
- 两个来源各记各的，不能混：
  - `noteHostCards(liveCardIds)`：`electron/backend.ts` 在 `saveState` / `queueStateSave` 收到渲染进程的状态时喂进来，
    比落盘早一拍；判出关闭就给这条链接的连接推 `scope` 事件，对方页面当场重拉快照。
  - 快照（落盘态）：`applyColumnMembers` 里同样对一遍，给没有喂名单的宿主兜底。
  拿前者见过的卡去对后者，会把还没落盘的新会话误判成已关闭。
- 关闭的卡从 `cardIds` 挪到 `closedCardIds`：快照里不再出现（project 权限下也滤掉，落盘态会多留一拍），
  `scope.closedCardIds` 带给页面；写命令回 `410`。宿主没喂过名单时，写命令前先对一次落盘态。
- 被否决：让渲染进程回执「执行了没有」。写命令是广播给所有窗口的，没有单一应答方。

### 远程页面

- 快照里当前打开的卡没了：在 `scope.closedCardIds` 里 → 退回列表 + 「这个会话已被主机关闭」；不在（权限被收回）→ 照旧只退回列表。
- `POST /api/actions` 回 410 → 拉一次快照，走同一条路。
- 会话被关光后，空列表的说明换成「之前的会话已被主机关闭…」：提示条几秒就收起，得留一句常驻的。

### 验证

- `tests/remote-dispatch.test.ts`：关闭后 410 且不转发、快照带 `closedCardIds`；保存早于落盘时当场通知；没落盘的新会话不误判。
- `tests/remote-monitor-page.test.ts`：打开着的会话被关 → 退回列表并说明；向已关闭的会话发消息不提示「已发送」。
- `tests/state.test.ts` / `tests/state-store.test.ts`：建卡带标记、落盘白名单保留。
- `tests/theme-check.spec.ts`：tab 标识与关闭确认弹窗，两套主题。
- `scripts/e2e-remote-dispatch-electron.mjs`：真机走「主机点关闭 → 取消 → 再关并确认 → 对方页面提示」。

### 不打断主机 / 对方关闭会话（2026-12-01 追加）

- `addTab` 里 `remoteDispatched` 与 `spawnedByAgent` 走同一个分支：面板已有活动 tab 时新卡只追加、不激活。
  症状是「对方一开会话，主机正在打字的 tab 被顶走」。
- 新写命令 `close-tab { cardId }`（`remoteMonitorCommandSchema`）：
  - 服务端：派发链接下只放行 `link.cardIds` 里的卡，否则 403（project 权限也一样）；转发成功后把卡从 `cardIds`
    挪到 `selfClosedCardIds` —— 不能走「出现过又没了 = 被主机关闭」那条判定，否则对方自己关的会被说成主机关的；
    同链接的其他连接收一条 `scope` 事件。
  - 渲染端执行器：只认带 `remoteDispatched` 的卡（全权链接也碰不到主机自己的 tab），
    用 `closeTab(..., { remoteCloseConfirmed: true })` 直接关，不弹主机侧的确认。
- 快照里派发范围的卡带 `closable`（= 是不是本链接开的），页面据此显示「关闭会话」；手机监工的快照没有这个字段，也就没有按钮。
- 验证：`tests/state.test.ts`（不抢活动 tab）、`tests/remote-dispatch.test.ts`（can close the sessions it created, and only those）、
  `tests/remote-monitor-page.test.ts`（对方自己关闭会话 / 不是自己开的没有按钮）、真机 e2e 末尾两步。

## 页面布局改成 tab + 分栏、tab 带 ×（2026-12-02 追加）

用户原话：「再加个关闭会话的功能，加个叉叉就行；视图最好和 chill vibe 统一，是那种可以随意切分分配布局的 tab」。
上面「远程页面」一节里的列表 / 详情 / 双栏已被取代：

- 每个工作区一棵切分树（`{pane: tabs, active} | {split: dir, ratio, a, b}`），只存在浏览器 localStorage，不回写主机。
  宽屏把 tab 拖到对话区边缘 = 往那边切出新分栏，拖到中间或 tab 栏 = 并进去；分栏空了自动收掉；中间的分隔条可拖可双击复位。
  窄屏（≤760px）不切分，只画一个分栏，tab 栏里是全部会话，宽屏的切分留着。
- 每个分栏自带输入框（模型 / 档位 / 图片 / 停止 / 发送），草稿按会话存，切 tab 不丢。
  分栏结构不变时只更新内容不重搭 DOM，否则快照一来正在打字的输入框就丢焦点。
- tab 上的 × 关会话（先确认）：派发链接只能关自己开的；手机监工是主机本人，任何会话都能关。
  服务端给全权链接的 `close-tab` 盖 `byOwner: true`（客户端自报的一律覆盖），电脑端见到这个戳才关主机自己的会话。
- 多个工作区（手机监工）用顶栏下拉切换；手机上有下拉时标题让位。

## 对方用量 / 提问卡可点（2026-12-03 追加）

### 对方用量（A5）

- `DispatchLink` 多两项 `usageTokens` / `lastActiveAt`，`describeLink` 原样带出，`remote-links.json` 一并落盘
  （旧记录没有这两项，按 0 / null 恢复）；`remoteDispatchLinkSchema` 两项带默认值，旧后端也解析得了。
- 记账在 `routeTapEvent` 里（`tallyLinkUsage`）：事件的卡在 `link.cardIds` 里才算 —— 任何事件刷新 `lastActiveAt`；
  `done.usage` 按「输入 + 输出 + 缓存读写」（无分项时退回 `used`）加进 `usageTokens`；`done` / `error` 时落盘一次。
  backlog 重放不经过 tap，不会重复计。
- 对方经链接发来、被接受的写命令也刷新 `lastActiveAt` 并落盘。
- 被否决：弹窗打开时再去读会话转录汇总 —— 对方关掉的会话归档后换了 id（pitfall #521）对不上，而且每次都要整份读盘。
- 已知局限：Codex 回合的 `done` 目前不带 `usage`，Codex 会话只记活跃时间、不记 token。
- UI：`RemoteDispatchSection` 在链接名下面加一行 `.remote-dispatch-link-usage`；「N 分钟前」的参照时间用组件内每 20 秒走一格的状态
  （渲染期不能取 `Date.now()`）。App 弹窗开着时本来就每 4 秒重拉列表。

### 提问卡可点（A6）

- `renderBlocks` 先算每张提问卡的作答状态（`askContexts`）：后面第一句用户消息（含本地回显）就是它的回答；
  只有最后一张、后面还没有用户消息的提问能点。
- 单题点一下直接发；多题逐题点选（存在页面内 `askPicks`），选完「提交回答」，拼成 `[n] 问题 → 选项` 一行一题。
  以 `-` / `/` 开头的选项包一层「我选择：」（同 `src/components/ask-user-follow-up.ts`）。
- 发送走与输入框同一个 `postMessage` → `send-message` 写命令 → 电脑端执行器的 `sendMessage`，
  计划审批卡退出计划模式等规矩都在那里，页面不另写捷径。
- 桌面卡的「其他」不搬：页面底部输入框就是「其他」。
- 验证：`tests/remote-monitor-page.test.ts` 四条「提问卡」用例；`tests/remote-dispatch.test.ts`
  「each link tallies the tokens…」；`tests/theme-check.spec.ts` 派发区两套主题截图。

## 主机侧一键收起对方开的会话（2026-12-03 追加）

- 偏好存储：`src/remote-tabs-visibility.ts` 维护按 `columnId` 索引的折叠集合，经 `useSyncExternalStore` 订阅并持久化到 `localStorage`（`chill-vibe:hidden-remote-tab-columns`），不改 `state.json` schema。
- 入口：`WorkspaceColumn.tsx` 头部 `.column-actions-main` 在 `remoteCardCount > 0` 时渲染 `.column-remote-tabs-toggle`（展开态为紫色人像图标，收起态为带数量的小胶囊）。点击收起时先按 `resolveActiveTabFallbacks` 把当前选中着对方会话的分栏切到最近一张自己的卡。
- 渲染收敛：
  - `PaneView.tsx` 用 `resolveVisiblePaneTabIds` 过滤 tab 条、`resolvePaneTabCloseTargets` 同样基于可见列表（避免批量关误碰隐藏的远程会话）；仅剩对方会话的独栏保留显示，避免空白。
  - `LayoutRenderer.tsx` 在分栏中把全是对方会话的子树设 `display: none`（保持挂载照常跑；全为远程分栏时至少保留可见），并隐藏相邻失效的拖拽把手。
  - `App.tsx` 的 `Ctrl+Tab` / `Ctrl+Shift+Tab` 同步走 `resolveVisiblePaneTabIds`。
- 验证：`tests/remote-tabs-visibility.test.ts`（纯逻辑 + 状态存储）与 `tests/theme-check.spec.ts`（双主题展开/收起交互与快照）。

## 本地启动路径（2026-12-30）

仅 Windows 本机明确启用固定目录的 dist/release-时间戳/win-unpacked 参与。拿到单实例锁后、创建后端之前，将用户选中的构建完整复制到临时目录，核对后切换到 desktop-app，通过 Electron 重启。复用桌面启动器的 .local-build 标记。固定目录自身、普通解压包、开发和绕过单实例锁的验证不跳转。切换失败保留原版并从所选路径启动，不改变服务恢复逻辑。

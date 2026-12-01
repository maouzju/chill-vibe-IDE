# 局域网远程派发 — Design

## 总体

不新开服务，直接在 `server/remote-monitor.ts` 的同一个 HTTP/SSE 服务上加「访问范围」：

```
令牌 ──resolveAccess──> { kind: 'owner' }                     手机监工，全权（原行为）
                    └─> { kind: 'dispatch', link }            派发链接，范围 = link
```

写命令仍然只走 `deps.dispatchCommand` → 渲染进程复用电脑端 handler（remote-monitor design 的 V2 原则不变）：
对方建的会话因此就是用户项目里的普通 tab，「主机实时可见、可干预」不需要任何额外同步。

## 链接模型（仅内存）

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

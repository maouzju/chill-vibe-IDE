# 局域网远程派发 — Tasks

- [x] SPEC：requirements / design / tasks
- [x] `tests/remote-dispatch.test.ts`：派发范围用例（先红）
- [x] `shared/schema.ts`：`add-tab` 可选 `cardId`
- [x] `server/remote-monitor.ts`：链接模型、范围判定、四个端点的范围过滤、生命周期解耦
- [x] `server/remote-monitor-page.ts`：scope 标题、失效遮罩、新建后自动打开、宽屏双栏
- [x] `scripts/smoke-remote-dispatch.mjs`：真服务 + 无头浏览器走完整流程（页面行为在这里验，不进假 DOM 装置）
- [x] `tests/theme-check.spec.ts`：弹窗派发区两套主题截图
- [x] `electron/backend.ts` / `main.ts` / `preload.ts` / `src/electron.d.ts` / `src/api.ts`：四个派发接口
- [x] `src/App.tsx` + `shared/i18n.ts` + `src/index.css`：弹窗里的派发区；执行器给 `add-tab` 传 cardId
- [x] 真实服务端到端自测 + 远程页面截图

## 追加（2026-12-01，用户试用后）

- [x] 贴图：`POST /api/attachments` + `GET /api/attachment`，按链接隔离；`send-message.attachments`
- [x] 发送即回显；快照 `revision` 驱动历史自动重拉；历史为底稿的渲染模型
- [x] 回车发送
- [x] `scripts/e2e-remote-dispatch-electron.mjs`：真 Electron + 真模型端到端

## 追加（2026-12-01，主机误关对方的会话）

- [x] 卡片 `remoteDispatched` 标记：schema / 落盘白名单 / `addTab` / 远程执行器
- [x] 主机 tab 标识（人像徽章 + 标题同色）与关闭前确认
- [x] 服务端判定「被主机关掉」：`noteHostCards` + 快照兜底、`closedCardIds`、写命令 410
- [x] 远程页面：退回列表并提示「这个会话已被主机关闭」
- [x] 真机端到端补「主机关闭 → 对方提示」
- [x] 对方开的会话只加在后台，不抢主机的活动 tab
- [x] `close-tab` 命令：对方页面「关闭会话」→ 主机对应 tab 自动关（只限本链接开的会话）

## 追加（2026-12-02，链接永久有效）

- [x] `remote-links.json` 持久化：令牌、链接、归属、已关闭集合；`stop()` 不动盘
- [x] `manager.restore()` + 后端 `restoreRemoteMonitor()`，主进程开窗后触发；`start` / `createDispatchLink` 先等恢复
- [x] 测试：重启（新 manager 读同一份记录）后旧令牌仍可用、归属与关闭记录还在；作废 / 停止监工后重启仍无效

## 追加（2026-12-03，对方用量 / 提问卡可点）

- [x] 服务端按链接记账：`usageTokens` / `lastActiveAt`，落盘、重启不清零（`tests/remote-dispatch.test.ts`）
- [x] 弹窗每条链接显示「累计用量 · 最近活跃」，theme-check 两套主题截图更新
- [x] 远程网页提问卡选项可点：单题即发、多题逐题选完提交，格式与桌面一致（`tests/remote-monitor-page.test.ts`）

## 后续（未做）

- 远程页面 Markdown / 代码高亮渲染

## 本地换包重复授权（2026-12-30）

- [x] 复现不同时间戳路径重复授权，验证换包、回退、未启用和复制失败。
- [x] 在启动远程服务前完成固定目录切换，验证 Windows 实际启动进程和旧链接恢复。

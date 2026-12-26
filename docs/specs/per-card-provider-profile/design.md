# Design

- 数据：`chatCardSchema.profileId?: string`（缺省 = 跟随全局）；`chatRequestSchema.profileId?: string`，三个回合发送入口从卡上带出。
- 解析：`shared/default-state.ts` 的 `getCardPinnedProviderProfile(settings, provider, profileId)`——profile 存在且（有 key 或是官方登录）才算钉住。
  - 服务端 `resolveProviderRuntimeCore`：本地条目 → 卡片钉住 → 模型绑定 → 路由开关 → 全局 active。
  - `shared/relay-health.ts` 的 `resolveTurnRelay` 同序。
- 会话寄存：`src/state.ts` 的路由签名改为逐卡计算（卡钉住时用钉住 profile 的签名，否则用全局签名），
  全局切换与卡片切换共用 `swapCardRouteSession`；签名没变的卡原样返回。会话历史条目仍只在全局签名变化时清。
  - 切回续缓存（增量补发）：复用 `card.providerSessions`（零 schema 变更）。离开路由时额外寄存 `${key}#after`（当时最后一条消息 id，空卡为 `__start__`）与 `${key}#afterAt`（时间戳兜底，防 300 条裁剪丢失 id）；若当前路由本来就带有未发送的同步游标 `${provider}@sync-after`，离开时沿用该旧游标而非当前末尾。
  - 在新接口跑出新会话后再切回原接口时，不再作废别家的 `@route:` 寄存：先寄存当前路由，再取出目标路由的 `sessionId` / `sessionModel` / `#after`。若期间有新增消息，则把游标写入 `${provider}@sync-after`（与 `${provider}@sync-after-at`）；若无新增消息则纯净恢复。
  - 发送下一条消息时（`App.tsx`），若 `resumeSessionId` 存在、非 `/compact`、且存在同步游标，则切出游标之后的增量消息，经 `buildRouteCatchUpPrompt` / `collectRouteCatchUpAttachments` 附在当前用户消息前发出（仍带原 `sessionId` 以保住前缀缓存）。回合完成（非 compact，且非零响应停止）后清除同步游标；用量统计的 `stripChillVibePromptShell` 同步识别增量补发壳子。
- Action：`setCardProviderProfile { columnId, cardId, profileId }`，`''` = 跟随全局。
- UI：`ChatCard` 模型下拉菜单底部加「接口」分组；按钮标签在钉住时追加接口名。
  - 待切换提示：`src/components/chat-route-switch-notice.ts` 的 `detectPendingRouteSwitch` 只看 `card.providerSessions`（`${provider}@route:` 寄存键 / `@sync-after` 游标）与 `sessionId`，渲染在输入区提示条里，发送完成后随 `sessionId` / 游标清理自动消失。

### Pi 引擎

卡片选择 Pi 后，寄存签名还包含引擎和实际绑定接口。切回原生引擎使用原有签名；补发只走一次已有游标。模型服务商和执行引擎是两个独立维度，见 pi-harness。

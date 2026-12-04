# Design

- 数据：`chatCardSchema.profileId?: string`（缺省 = 跟随全局）；`chatRequestSchema.profileId?: string`，三个回合发送入口从卡上带出。
- 解析：`shared/default-state.ts` 的 `getCardPinnedProviderProfile(settings, provider, profileId)`——profile 存在且（有 key 或是官方登录）才算钉住。
  - 服务端 `resolveProviderRuntimeCore`：本地条目 → 卡片钉住 → 模型绑定 → 路由开关 → 全局 active。
  - `shared/relay-health.ts` 的 `resolveTurnRelay` 同序。
- 会话寄存：`src/state.ts` 的路由签名改为逐卡计算（卡钉住时用钉住 profile 的签名，否则用全局签名），
  全局切换与卡片切换共用 `swapCardRouteSession`；签名没变的卡原样返回。会话历史条目仍只在全局签名变化时清。
- Action：`setCardProviderProfile { columnId, cardId, profileId }`，`''` = 跟随全局。
- UI：`ChatCard` 模型下拉菜单底部加「接口」分组；按钮标签在钉住时追加接口名。

# Design

- 数据：`providerProfileSchema.failover?: boolean`（备用标记，缺省 false，老数据零迁移）；
  `AppSettings.providerFailoverMinutes`（int 5–240，默认 30）。`normalizeProviderProfiles` 保留 `failover: true`。
- 纯逻辑 `shared/provider-failover.ts`：
  - `getProviderFailoverChain(settings, provider)`：[启用项, ...按顺序勾了备用的]，去重，过滤不可用（无 key 且非官方登录）。
  - `resolveCardFailoverTarget(settings, card)`：按需求 5 判断能否切；当前接口 = 钉住的可用 profile ?? 启用项；
    返回名单中当前之后的下一个 `{ profileId, fromLabel, toLabel }`，目标是启用项时 `profileId = ''`。
  - `isProviderFailoverDue(firstFailedAt, now, minutes)`。
- App：`fallbackRetryRef` 每卡条目加 `firstFailedAt`（第一次兜底失败时刻，条目被 resetCount 删除即清零）。
  `scheduleFallbackRetry` 里到期且有目标时：派发 `setCardProviderProfile` + 追加 `kind: 'log'` 的系统提示，
  条目重置为 `{ failureCount: 0, firstFailedAt: now }`，1.5 秒后续传（不走 5 分钟退避）。
- UI：设置 → 路由 → 每个 profile 卡片的操作行加「备用」勾选；服务商列表上方加「自动切换等待（分钟）」。

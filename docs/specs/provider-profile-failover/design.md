# Design

- 数据：`providerProfileSchema.failover?: boolean`（备用标记，缺省 false，老数据零迁移）；
  `AppSettings.providerFailoverEnabled`（默认 true）与 `AppSettings.providerFailoverMinutes`（int 5–240，默认 30）。`normalizeProviderProfiles` 保留 `failover: true`。
- 纯逻辑 `shared/provider-failover.ts`：
  - `getProviderFailoverChain(settings, provider)`：[启用项, ...按顺序勾了备用的]，去重，过滤不可用（无 key 且非官方登录）。
  - `getProviderFailoverBackupRank(settings, provider, profileId)`：返回某个非启用且可用的备用配置在当前摆放顺序里的 1-based 优先级序号（不可用/未勾选/当前启用返回 `null`），UI 据此在「备用」旁直接显示 `#1 / #2`。
  - `resolveCardFailoverTarget(settings, card)`：按需求 5 判断能否切；当前接口 = 钉住的可用 profile ?? 启用项；
    返回名单中当前之后的下一个 `{ profileId, fromLabel, toLabel }`，目标是启用项时 `profileId = ''`。
  - `isProviderFailoverDue(firstFailedAt, now, minutes)`。
- App：`fallbackRetryRef` 每卡条目加 `firstFailedAt`（第一次兜底失败时刻，条目被 resetCount 删除即清零）。
  `scheduleFallbackRetry` 里到期且有目标时：派发 `setCardProviderProfile` + 追加 `kind: 'log'` 的系统提示，
  条目重置为 `{ failureCount: 0, firstFailedAt: now }`，1.5 秒后续传（不走 5 分钟退避）。
- UI：设置 → 路由 → 每个 profile 卡片的操作行加「备用」勾选；服务商列表上方加「自动切换等待（分钟）」。

## 界面（12-05 第二版）
- 「接口配置」子页里 Claude / Codex / Gemini 三家并排三列（≤900px 回到一列），配置卡收紧：小标签、矮输入框，已保存的配置不再重复「留空 Base URL…」说明（只留在新增卡上），「移除」靠右。
- 自动切换总开关改成和「全部启用」同款的拨动开关。

## 子智能体
- 卡片派出的子智能体和主会话跑在同一个 CLI 进程里，用的就是这张卡的接口；卡切到备用接口后，之后派出的子智能体自动走新接口。
- 切换那一刻还在跑的后台子智能体不会被杀（pitfall #524 的约定），它们跑完后下一次发送才换进程，期间续传仍走旧接口。
- 不支持：单个子智能体自己失败而主会话正常时单独切换；Claude 卡通过命令行派出的 Codex / Gemini 子智能体用各自服务商的全局启用项，不跟着这张卡切。

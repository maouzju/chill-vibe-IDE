# 「额外消耗」角标 — 任务

- [x] 1. 先写失败测试（`tests/token-waste.test.ts`）：`detectClaudeCacheRewrite` / `isClaudeApiRetryEvent`、
      `mergeContextUsageEvents` 保留累计值、Claude 解析器的累计与 `done.usage`、`turn-waste.ts` 汇总 / 提示行 / 增量记账、
      store 收尾落盘；代理重试按会话号通知（`tests/resilient-proxy.test.ts`）
- [x] 2. `shared/schema.ts`：`StreamContextUsageEvent`、`ProviderTurnUsage` 加字段；`shared/context-usage.ts` 合并；
      `shared/turn-telemetry-summary.ts` 的 usage 键
- [x] 3. `server/provider-turn-telemetry.ts` 纯函数；`server/resilient-proxy.ts` 重试通知；`server/providers.ts` Claude 解析器
      计数 + 订阅、Codex 原生重连计数、`done.usage`
- [x] 4. `src/components/turn-waste.ts` + `context-usage-store.ts` 待记账 + `settleRunEndForCard` 落盘
- [x] 5. `src/App.tsx`：`onContextUsage` 记服务端增量；`recoverLiveStream` 记整轮重发 / 会话重开；`sendMessage` 记恢复清会话后的带历史重发
- [x] 6. `ContextUsageIndicator.tsx` + `context-usage.ts` 的提示 / 读屏文本 + `shared/i18n.ts` 文案 + `src/index.css` 角标
- [x] 7. `tests/theme-check.spec.ts`：角标明暗两张 + 悬停气泡明暗两张；量位移、气泡不被裁
- [x] 8. 相关单测、`pnpm test:quality`
- [x] 9. 耗时行追加短段：`describeTurnWasteInline` + i18n 短词 + `MessageBubble`；单测 `tests/token-waste.test.ts`，快照 `agent-run-duration-waste-{dark,light}`

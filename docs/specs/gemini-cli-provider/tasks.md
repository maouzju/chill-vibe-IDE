# Gemini CLI Provider — Tasks

1. [x] SPEC
2. [x] 测试先行：`tests/gemini-provider.test.ts` —— args 构造、stream-json 解析、旧存档 normalize 补 gemini 键、模型目录解析别名
3. [x] schema/default-state/models 扩枚举 + 补默认
4. [x] server/gemini-runtime.ts + launchProviderRun 分支 + 状态检查
5. [x] 修全仓 TS 报错（Record<Provider> 表、标签、i18n）
6. [x] test:quality + 窄测试 + 打包

## 2026-12-03 Gemini CLI 0.72+ 配套升级
7. [x] 调研 0.72.0 与 0.24.5 差异 + 更新 SPEC
8. [x] 测试先行 + 实现：`server/gemini-home-overlay.ts`（0.72+ 走隔离 `GEMINI_CLI_HOME` + `hooksConfig`，共享真实 `~/.gemini` 运行目录/凭据，消除 ACL 警告）
9. [x] 测试先行 + 实现：`server/gemini-model-pins.ts` 补齐 0.72.0 内置模型名单
10. [x] 测试先行 + 实现：`.jsonl` 会话格式 + `projects.json` slug 目录兼容（`gemini-session-usage.ts`、`gemini-usage-ledger.ts`、`all-usage.ts`、`session-fork.ts`、`gemini-runtime.ts`）
11. [x] 升级 `shared/cli-compat.ts` 的 `gemini.version` 至 `0.72.0`（保留 `minVersion: '0.24.0'`）
12. [x] 0.24.5 + 0.72.0 双版本真机验证 + 全套相关单测 + `pnpm test:quality` + `pnpm electron:build`

## 2026-12-09 上下文占用实时上报
13. [x] 测试先行 + 实现：`.jsonl` 尾部扩窗快读（64KiB 起、4 倍扩窗、遇 `$rewindTo`/`$set.messages` 回退全量）+ `createGeminiSessionUsageReader` stat 缓存 + `createGeminiLiveUsageTracker` 在 `onDelta`/`onActivity` 节流实时上报，`onDone`/`onError` 收尾补读（`onError` 仅本轮有输出时补读）
14. [x] 守卫：`tests/gemini-provider.test.ts`（live tracker / error-path flush）、`tests/chat-manager-stop-race.test.ts`；`pnpm test:quality`


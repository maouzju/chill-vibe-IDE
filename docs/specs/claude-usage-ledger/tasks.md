# Claude 用量账本 — Tasks

## Slice 1 — Schema 与共享纯函数（红→绿）✅ 2026-10-28
- [x] `shared/schema.ts`：`claudeUsageRequestSchema` / `claudeUsageResponseSchema`
      （`costByFamily` 必须是 `z.partialRecord`，见 AGENTS.md pitfall 412）。
- [x] `tests/claude-pricing.test.ts` 红 → `shared/claude-pricing.ts` 绿。
- [x] `shared/claude-prompt-markers.ts` + `shared/chat-request-seeding-copy.ts`（从
      `server/providers.ts` / `src/chat-request-seeding.ts` 提出常量，原处改为引用）。
- [x] `tests/claude-prompt-shell.test.ts` 红 → `shared/claude-prompt-shell.ts` 绿。

## Slice 2 — 服务端账本（红→绿）✅
- [x] `server/external-history.ts` 导出 `getClaudeProjectsDirs` / `getExternalHistoryHomeDirs`。
- [x] `tests/claude-usage-ledger.test.ts` 红（临时目录 jsonl fixture）→
      `server/claude-usage-ledger.ts` 绿：增量读 / 去重 / 桶聚合 / 缓存 / 查询 / 项目归属。
- [x] `server/index.ts` 路由、`electron/backend.ts` + `main.ts` + `preload.ts` +
      `src/electron.d.ts` IPC、`src/api.ts` 客户端函数。

## Slice 3 — 前端 ✅
- [x] `tests/claude-usage-view-model.test.ts` 红 → `src/claude-usage-view-model.ts` 绿。
- [x] `shared/i18n.ts` 双语文案。
- [x] `src/stats-card-source.ts` + `src/App.tsx`：快照多带鞭策名单。
- [x] `src/components/ClaudeUsageView.tsx`、`src/components/StatsCard.tsx` 视图切换。
- [x] `src/index.css`：样式 + `--usage-*` 双主题 token + 容器查询。

## Slice 4 — 验证 ✅
- [x] 四个 Node 测试登记进 `tests/index.test.ts` 并全绿（连同 stats-card / seeding 邻居共 101 条）。
- [x] `pnpm test:quality`：lint 绿；tsc 的 app / server / node 配置绿，test 配置唯一的红是
      别的会话未提交的 `tests/claude-agent-status.test.ts`（`language: 'zh'`），与本功能无关。
- [x] `tests/stats-card-theme.spec.ts` 补新视图亮 / 暗 / 窄卡三张截图 + 悬停 / 切口径断言，
      file-scoped 8/8 绿。
- [x] 真实 `~/.claude/projects` 跑一遍（17,634 个文件 / 21.5 GB，首扫 126 s，缓存 12.7 MB）：
      近 30 天 $29,945 / 30.68B token / 3,029 会话，token-dashboard 用**同一份** prices.json
      算同窗口是 $29,808（它截图里的 $45,133 是 10-28 03:11 改价前的旧价表）。

## 已知取舍 / 后续可选
- 鞭策名单变化不回溯已入账的提示词计数（FR-5 明说）。
- 已见键只保留 120 天：四个月前的会话若被新建 fork 再抄一遍，那一天会重复计一次。
- AI 项目简介、git 提交量、`~/.codex`、自定义日期区间、表头排序：见 requirements 非目标。

## Slice 5 — Codex / Gemini 扩展（2026-11-30 立项，2026-12-01 完成）
- [x] `shared/schema.ts`：`providers` / `tokensByProvider` / `byProvider`（partialRecord，pitfall 412）。
- [x] `tests/codex-usage-ledger.test.ts` 红 → `server/codex-usage-ledger.ts` 绿。
- [x] `tests/gemini-usage-ledger.test.ts` 红 → `server/gemini-usage-ledger.ts` 绿（含流式 vs JSON.parse 对拍）。
- [x] `tests/all-usage.test.ts` 红 → `server/all-usage.ts` 绿（合并、来源筛选、colorOrder）。
- [x] 入口换成 `getAllUsage`；`src/api.ts` 带 `provider` 参数；前端来源筛选条 / 来源列 / 文案。
- [x] 主题回归截图、`pnpm test:quality`、真实数据对数。

### Slice 5 验证记录
- 新增 Node 测试 22 条（codex 8 / gemini 7 / all-usage 7）+ view-model 3 条，连同 claude 账本 / stats-card 邻居共 105 条全绿；`pnpm test:quality` 绿。
- 真实数据（本机）：Codex 625 个 rollout / 1.7 GB 首扫 6.2 s，1.03B token / 526 会话；Gemini 436 个会话文件 / 359 MB 首扫 3.4 s，0.27B token / 275 会话；
  流式结果与 `JSON.parse` 对拍 447 个文件 0 不一致（>40 MB 的 1 个文件跳过对拍）；`--max-old-space-size=120` 下 Gemini 全量扫描不 OOM。
- 11 月合并查询：24 个项目，Gemini 12 个项目哈希里 6 个反算不出（多为已删除 / 临时目录），以 `gemini:<哈希前 8 位>` 显示。
- 主题回归：`stats-card-usage-{light,dark,narrow-light}` 三张快照按新界面刷新并人工看过；新增「只选 Codex 时费用/口径收起」断言。
- 已知取舍：Gemini 同一会话若被拆成多个文件会各算各的；Codex 子 agent rollout 各算一个会话；未打包（未被要求）。

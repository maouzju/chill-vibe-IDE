# 接口页「智能对比」— 任务清单

1. **后端与协议层（Tier 1 TDD）**
   - [x] 编写失败测试 `tests/smart-compare-subagent-disable.test.ts`（覆盖 `chatRequestSchema.disableSubagents`、Claude/Codex/Gemini 参数与系统提示、Gemini overlay `tools.exclude` 合并、ChatManager 跳过只读无子 Agent 快照）。
   - [x] 在 `shared/schema.ts`、`server/providers.ts`、`server/gemini-model-pins.ts`、`server/gemini-home-overlay.ts`、`server/chat-manager.ts` 实现 `disableSubagents` 并在测试中转绿。

2. **评测套件、解析器与 3D 投影核心（Tier 1 TDD）**
   - [x] 编写失败测试 `tests/smart-compare-parser.test.ts`（覆盖 JSON 容错提取、SVG 白名单安全清洗、三套预设解析与校验、3D 网格构建与投影、多接口完全同参请求构造）。
   - [x] 实现 `src/components/smart-compare-presets.ts`、`src/components/smart-compare-parser.ts`、`src/components/smart-compare-3d.ts` 并转绿。
   - [x] 将两个新单测注册进 `tests/index.test.ts`。

3. **智能对比前端界面与样式（Tier 2）**
   - [x] 在 `src/app-panel-text.ts` 补齐「智能对比」子标签中英文文案。
   - [x] 实现 `src/components/SmartComparePanel.tsx`（含杀戮尖塔卡牌墙、多尺寸像素画网格、可拖拽旋转 3D LOD 视口、自定义对比、盲测模式、并发流管理与客观指标条）。
   - [x] 在 `src/App.tsx` 的 `#app-panel-routing` 中接入第 3 个子标签「智能对比」并保持切换保活。
   - [x] 在 `src/index.css` 补充双主题 token 化样式与窄屏响应式规则（遵守 `idle-animation-budget`）。

4. **端到端验证与截图验收**
   - [x] 新增 Playwright 端到端与视觉测试 `tests/smart-compare.spec.ts`，覆盖默认套件的 3D 场景与两张像素画、盲测与明暗双主题，并人工查看运行时截图。
   - [x] 跑现有路由相关 Playwright 测试并仅针对 `.routing-sub-tabs` 第 3 项的变化有意更新路由面板基线快照。
   - [x] 运行 `pnpm test:quality` 与相关 Node 测试确认全绿；发布门禁 `pnpm test:release` 负责跑全量 Playwright。

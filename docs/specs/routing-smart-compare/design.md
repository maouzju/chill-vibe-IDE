# 接口页「智能对比」— 设计

## 1. 协议与后端改动

### 1.1 `shared/schema.ts`
- 在 `chatRequestSchema` 新增可选字段 `disableSubagents: z.boolean().optional()`（位于 `readOnly` 旁，不改 `origin` 枚举以保持既有契约测试通过）。

### 1.2 `server/providers.ts` / `server/gemini-model-pins.ts` / `server/gemini-home-overlay.ts`
- 新增统一禁止子 Agent 的简明指令 `getDisableSubagentsInstruction(language)`（中/英）。
- **Claude (`buildClaudeArgs`)**：
  - 定义 `CLAUDE_SUBAGENT_DENIED_TOOLS = ['Agent', 'Task', 'Workflow', 'TaskOutput', 'TaskStop', 'SendMessage']`。
  - 当 `request.disableSubagents === true` 时：
    - `permissions.deny` 合并 `CLAUDE_SUBAGENT_DENIED_TOOLS`（若同时 `readOnly === true`，与 `CLAUDE_READ_ONLY_DENIED_TOOLS` 合并去重）。
    - `ultracodeActive` 强制为 `false`。
    - `systemPrompt` 剔除 `getClaudeSubagentModelInstruction`、`getClaudeSubagentBatchReturnInstruction`、`getClaudeBackgroundCheckInInstruction`，改为追加 `getDisableSubagentsInstruction`。
- **Codex (`buildCodexAppServerArgs` / `buildCodexArgs` / `buildCodexAppServerBaseInstructions`)**：
  - 定义 `CODEX_DISABLE_SUBAGENTS_ARGS = ['-c', 'features.multi_agent=false', '-c', 'features.multi_agent_v2=false']`（2026-12-07 `codex features list` 实测确认两个稳定特性名）。
  - `buildCodexAppServerArgs(runtimeArgs, { disableSubagents })` 与 `buildCodexArgs` 在 `request.disableSubagents === true` 时附加上述参数。
  - `buildCodexAppServerBaseInstructions` 与 `buildCodexArgs` 剔除 `getCodexSubagentModelInstruction` 并追加 `getDisableSubagentsInstruction`。
- **Gemini (`server/gemini-model-pins.ts` / `server/gemini-home-overlay.ts` / `server/providers.ts`)**：
  - 定义 `GEMINI_SUBAGENT_EXCLUDED_TOOLS = ['delegate_to_agent', 'invoke_agent', 'codebase_investigator', 'cli_help', 'generalist']` 及只读补充排除列表 `GEMINI_READ_ONLY_EXCLUDED_TOOLS = ['run_shell_command', 'write_file', 'replace']`。
  - `applyGeminiModelSettings` 增加可选 `excludeTools?: readonly string[]`，写入派生设置的 `tools.exclude`（去重合并）。
  - `mergeGeminiOverlayIntoUserSettings` 对 `tools.exclude` 使用 `mergeUniqueStrings` 合并，确保 gemini-cli `>=0.25.0` 的 overlay 模式同样生效。
  - `buildGeminiSystemPrompt` 在 `request.disableSubagents === true` 时追加 `getDisableSubagentsInstruction`。

### 1.3 `server/chat-manager.ts`
- 在 `startProvider` 中，若 `request.readOnly === true && request.disableSubagents === true`，跳过发消息前的 `workspaceSnapshotter` 以及收尾时的 `diffWorkspaceSnapshot`（仍保留 `pendingUsage` 等待，确保 Gemini 用量也能正常上报）。

## 2. 前端模块拆分

### 2.1 评测套件与解析器 (`src/components/smart-compare-presets.ts` & `src/components/smart-compare-parser.ts`)
- `smart-compare-presets.ts`：
  - 定义 3 个预设：`aesthetic-trio`（默认，动森场景 + 64×64 像素 + 32×32 像素三图）、`slay-cards`、`custom`。
  - 每个预设给出紧凑、结构化 JSON 约束明确的中英文提示词（明确要求仅返回单个 JSON 对象、不要调用任何工具/子 Agent、控制元素规模以保证 15～45 秒内出结果）。
  - 提供纯函数 `buildSmartCompareRequest(...)` 构造每个选中接口的 `ChatRequest`（保证除 `profileId` 与 `streamId` 外所有字段完全一致）。
- `smart-compare-parser.ts`：
  - `extractJsonObject(rawText)`: 支持剥离 Markdown 代码围栏与前后散文，按字符串/转义感知的括号平衡提取顶层 JSON。
  - `sanitizeInlineSvg(svgMarkup)`: 白名单标签与属性清洗器，剥离 `<script>`/`<foreignObject>`/`<iframe>`/`<object>`/`<embed>`、事件属性 `on*`、外部/脚本 `href`，规范化 `viewBox`。
  - 当前 UI 接线使用 `parseAestheticTrioResult`（默认套件，解析 3D 场景部件与两张像素画）与 `parseSlayCardsResult`（卡牌墙）；`parsePixelArtResult` / `parseThreeModelsResult` 保留为独立解析入口（校验声明尺寸的 `rows`、多精度模型），目前未在主界面使用。
  - 校验摘要：卡牌统计有效卡牌数与有效 SVG 数；像素画按 JSON 声明的 `width/height` 精确比对行数与每行长度；3D 场景校验部件几何类型与坐标合法。

### 2.2 零依赖可旋转 3D 渲染器 (`src/components/smart-compare-3d.ts` & `Scene3DArtworkFrame`)
- 纯 TypeScript 几何体网格生成器 (`buildThreeModelTriangles`)：支持 `box`、`sphere`、`cylinder`、`cone`、`torus`、`octahedron`。
- 应用 `scale → rot(Euler XYZ) → pos` 变换，自动计算包围盒并居中缩放适配视口。
- Canvas 2D 透视投影 (`buildProjectedMeshFaces`) + 背面剔除 + 画家算法按面心深度排序 + 环境光/主方向光/背缘光着色 + 可选线框叠加。
- 支持鼠标/触控拖拽 360° 轨道旋转与双击复位视角；每块视口只按需重绘（无持续 `requestAnimationFrame` 循环，遵守 `tests/idle-animation-budget.test.ts` 与性能规范）。

### 2.3 主界面组件 (`src/components/SmartComparePanel.tsx`)
- 挂载在 `src/App.tsx` 的 `#app-panel-routing` 内（`.routing-sub-tabs` 第 3 个标签），切走子标签时通过 `hidden` 保活状态。
- 布局遵循 `docs/ui-principles.md`：
  - 顶部控制区：服务商切换、接口多选（带「盲测」开关）、统一模型与思考参数栏、评测套件分段选择、开始/停止主按钮。
  - 对比列表（`.sc-list` / `.sc-row`）：每个接口一行，行首为名称（或盲测代号）、耗时、token、状态与「详情 / 重跑」入口；下方直接并排铺开该接口的 3 张大效果图，各接口同列垂直对齐。
  - 流式过程、思考内容、原始 JSON 与报错详情收进点击「详情」打开的二级弹窗。
  - 主体使用主题变量；状态色（成功/失败/警告/信息）为固定色值，配暗色覆盖，保证明暗主题都清晰可读。

## 3. 验证计划
- **Tier 1 单元测试**（先红后绿）：
  - `tests/smart-compare-subagent-disable.test.ts`：验证 Claude / Codex / Gemini 在 `disableSubagents: true` 时的参数、工具排除、系统提示与 `ChatManager` 跳过快照行为。
  - `tests/smart-compare-parser.test.ts`：验证 JSON 提取、SVG XSS 清洗、杀戮尖塔卡牌 / 像素画精确尺寸校验 / 3D 模型 LOD 解析、3D 网格投影边界与统一请求构造。
  - 注册到 `tests/index.test.ts`。
- **Tier 2 视觉与交互测试**：
  - 新增 `tests/smart-compare.spec.ts`：覆盖切换「智能对比」标签、并发运行 2 个接口（mock 相同参数校验 + 真实流式推送）、默认三图套件的 3D 场景与两张像素画渲染、盲测切换、明暗双主题；运行时截图作为审查产物，不是视觉基线（无 `toHaveScreenshot`）。
  - 核对并有意更新受 `.routing-sub-tabs` 新增第 3 项影响的现有路由面板快照（`routing-panel-*`、`routing-failover-dark`）。
- **质量门禁**：运行 `pnpm test:quality` 与上述定向测试，检查视觉效果图。

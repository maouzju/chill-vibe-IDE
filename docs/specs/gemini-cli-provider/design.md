# Gemini CLI Provider — Design

## 数据层
- `providerSchema` 扩成 `['codex','claude','gemini']`。所有 `Record<Provider,…>` 表补 `gemini` 键；schema 里 `requestModels` / `systemPrompts` 等对象 schema 对 `gemini` 加 `.default(...)`，于是旧存档 parse 时自动补齐（需求 8）。
- 本地模型条目 `harness` 改用独立的 `localModelHarnessSchema = z.enum(['codex','claude'])`，Gemini 不进本地模型路径。

## 运行层（server/gemini-runtime.ts）
- `buildGeminiArgs(request)`：`-o stream-json --approval-mode yolo [-m model] [--resume sessionId]`，prompt 走 stdin（避免 Windows 命令行长度与引号问题，`-p` 已废弃，stdin 内容会作为输入）。系统提示词拼在 prompt 前（Gemini CLI 无 append-system-prompt 参数；`GEMINI_SYSTEM_MD` 会整段替换内置提示词，过重）。
- `createGeminiStreamParser(sink)`：逐行 JSON；
  - `init` → `sink.onSession(session_id)`
  - `message(role=assistant)` → `sink.onDelta(content)`
  - `tool_use` / `tool_result` → `sink.onActivity`：`run_shell_command` 与不认识的工具是 command 活动（in_progress → completed/failed）；`write_file` / `replace` 成功后发 edits；`read_file` / `glob` / `search_file_content` / `list_directory` / `web_fetch` / `google_web_search` 翻成 Claude 同义 tool 活动；`write_todos` 发 todo（2026-11-29，pitfall #502）
  - 上下文占用：回合结束前读 CLI 会话文件最后一条 gemini 消息的 tokens，发 `context_usage`（`server/gemini-session-usage.ts`）
  - 思考档位：自动/低/中/高，经派生 system settings 的 `modelConfigs.customOverrides` 写 thinkingConfig（`applyGeminiModelSettings`）
  - `error(severity=error)` → `sink.onLog`
  - `result` → success: `sink.onDone()`（带 stats）；error: `sink.onError(message)`
  - 进程退出但无 result → 非 0 时 onError(stderr 摘要)，0 时 onDone。
- `launchProviderRun` 在 codex 分支之前加 `gemini` 分支调用 `launchGeminiRun`。

## 中转站心跳（server/gemini-sse-proxy.ts，2026-11-26）
- 用户填了自定义端点时，`GOOGLE_GEMINI_BASE_URL` 指向本机回环上的清洗代理，代理再转发到真正的端点；没填端点（官方）不套。
- 代理只做一件事：把流式回复规整成 CLI 认得的 `data: <JSON>` 事件——丢掉 SSE 注释心跳（`: ping`）和 `event` / `id` / `retry` 字段，统一换行。不重试、不改内容、不记录请求正文。
- 为什么必须有：gemini-cli 0.24.5 的流解析器不认 SSE 注释，中转站首字慢时发的心跳会让整段回复被判成 `Incomplete JSON segment at the end`（AGENTS.md pitfall #492）。
- 不吞报错：非流式回复原样透传；挂着 event-stream 头的裸 JSON 报错体原样放行；最后一个事件真被截断时保持原样。
- 与「断线续传代理」开关无关（那是 OpenAI / Anthropic 流格式的重试层，Gemini 不走）。代理起不来时退回直连。
- 已知限制：心跳被吞后 CLI 在首字前收不到任何字节，首字超过 5 分钟（Node fetch 的分块间隔超时）仍会断。
- 工具结果回合补标记（2026-12-02）：生成请求（`generateContent` / `streamGenerateContent`）里只含 `functionResponse` 的 user 回合，末尾补一个文字 part `[End of tool results]`；别的请求和解析不了的正文原样透传。原因：经中转站时，上下文一长、最新一条只有工具结果，模型就完全不思考，机械重读同几段代码；补一段文字就恢复思考（重放实证，AGENTS.md pitfall #519）。每个这样的回合都补，历史前缀逐轮不变，不影响前缀缓存。

## 防空转护栏（server/gemini-runtime.ts，2026-12-02，兜底；根治见上节「工具结果回合补标记」）
- 同一回合里一模一样的工具调用（工具名 + 参数）到第 12 次（`GEMINI_REPEATED_TOOL_CALL_LIMIT`），解析器在卡上打一条日志说明重复了哪个操作，按**正常收尾**结算，再停掉 CLI 进程。
- 成功写文件 / 替换后计数清零：改完再读是正当的。
- 为什么按正常收尾而不是报错：终态报错会触发兜底续传，续上又是同一个循环。
- 为什么 12：12-02 全量回放 737 个历史回合，只命中 5 个真空转回合（18~74 次重复），正常回合同一调用最多 9 次。
- 背景：中转站不回 `thoughtSignature` 时模型会退化成无思考的工具循环，CLI 自带的「Loop detected」只认连续相同调用，认不出几处轮流读（AGENTS.md pitfall #519）。

## 别的会话里调 Gemini（2026-11-29）
- Claude / Codex 会话的运行环境里一并带上 Gemini 卡会拿到的 `GEMINI_API_KEY` 和清洗代理地址，agent 在 shell 里直接 `gemini -m <型号>` 就能用应用里配的账号。
- 走中转站时，CLI 内部调用的型号钉到设置里的默认 Gemini 型号（agent 传哪个 `-m` 事先不知道）。
- 只加不删：Gemini 路由关了、没填 key、或选了官方会员登录时，不动宿主环境。
- 不写 `~/.gemini`：清洗代理端口每次启动都变，写盘的地址在应用关掉后失效（AGENTS.md pitfall #501）。

## 模型目录
`shared/models.ts` 增 `DEFAULT_GEMINI_MODEL = 'gemini-3.8-flash'` 与目录项；`getDefaultModel` 改为 switch。

## UI
provider 标签 `Gemini`；模型选择器按 provider 分组自动出现。

## 读取 CLAUDE.md 与 AGENTS.md（2026-11-29 / 11-30）

- 需求：同一个项目里 Claude 读 `CLAUDE.md`，Codex / 通用仓库读 `AGENTS.md`，Gemini 卡默认只认 `GEMINI.md`，项目规则它看不到。
- 做法：`server/gemini-context-files.ts` 在 Gemini 卡每回合启动前，把 `context.fileName = ["GEMINI.md", "CLAUDE.md", "AGENTS.md"]` 叠进 system 设置层（与安全钩子层、型号钉子层同一机制，派生文件按内容哈希命名放在应用数据目录 `gemini-context-files/`）。CLI 沿用自己的分层发现：项目根、上级目录、子目录里的规则文件都会读。
- system 层会盖掉用户层 / 工作区层的 `fileName`，所以把 `~/.gemini/settings.json` 和 `<工作区>/.gemini/settings.json` 里已配的名字并进来。
- 不做：不读 `~/.claude/CLAUDE.md`（CLI 的全局层只在 `~/.gemini/` 下找）；不改用户的 `~/.gemini/settings.json`；Claude / Codex 会话里通过 shell 调起的 `gemini` 不带这层。

## 2026-11-30 一等公民与三家互通补齐

- **三家 Skill 复用**：`server/provider-skills.ts` 从两两配对改为 Codex / Claude / Gemini 三家互通，并把工作区外的外部技能目录（如 `~/.claude/skills`）透传给 Gemini CLI 的 `--include-directories`。
- **双向 CLI 互调**：`server/providers.ts` 的 `resolveSiblingProviderEnv` 为 Gemini 会话也注入已启用的 Claude / Codex 账号与代理环境变量（只加不删、不动全局配置）。
- **MCP 注入**：`server/gemini-mcp-servers.ts` 将已开启的浏览器（Playwright）、桌面操控（Windows-MCP）、超管工作区和 JEV MCP 叠进派生 system 设置的 `mcpServers`（`trust: true`）。
- **无损分叉**：`shared/provider-session-fork.ts` 与 `server/session-fork.ts`（`planGeminiSessionFork` / `findGeminiSessionFile`）支持截断 Gemini CLI 的 JSON 会话文件并生成新 `sessionId`；手动重连/兜底续传仍优先原地 `--resume`。
- **Shell 子 Agent 面板**：`server/gemini-runtime.ts` 复用 `detectShellAgentDispatch`，当 Gemini 通过 `run_shell_command` 派出 Codex / Claude / Gemini CLI 时在卡片子 Agent 面板实时展示状态与型号。
- **粘贴图片读图**：gemini-cli 0.24.5 无头模式不消费 `--include-directories`（只在交互 TUI 的 `useIncludeDirsTrust` 消费），因此工作区外的粘贴截图会被 `handleAtCommand` 跳过且被 `read_file` 拦截；`launchGeminiRun` 在启动前调用 `stageGeminiAttachmentPaths` 把工作区外的附件复制到 CLI 的项目临时目录（`~/.gemini/tmp/<sha256(path.resolve(workspacePath))>/attachments/`），让 `read_file` 直接放行且不污染用户工作区。

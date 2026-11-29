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

## 别的会话里调 Gemini（2026-11-29）
- Claude / Codex 会话的运行环境里一并带上 Gemini 卡会拿到的 `GEMINI_API_KEY` 和清洗代理地址，agent 在 shell 里直接 `gemini -m <型号>` 就能用应用里配的账号。
- 走中转站时，CLI 内部调用的型号钉到设置里的默认 Gemini 型号（agent 传哪个 `-m` 事先不知道）。
- 只加不删：Gemini 路由关了、没填 key、或选了官方会员登录时，不动宿主环境。
- 不写 `~/.gemini`：清洗代理端口每次启动都变，写盘的地址在应用关掉后失效（AGENTS.md pitfall #501）。

## 模型目录
`shared/models.ts` 增 `DEFAULT_GEMINI_MODEL = 'gemini-3.8-flash'` 与目录项；`getDefaultModel` 改为 switch。

## UI
provider 标签 `Gemini`；模型选择器按 provider 分组自动出现。

## 读取 CLAUDE.md（2026-11-29）

- 需求：同一个项目里 Claude 读 `CLAUDE.md`，Gemini 卡默认只认 `GEMINI.md`，项目规则它看不到。
- 做法：`server/gemini-context-files.ts` 在 Gemini 卡每回合启动前，把 `context.fileName = ["GEMINI.md", "CLAUDE.md"]` 叠进 system 设置层（与安全钩子层、型号钉子层同一机制，派生文件按内容哈希命名放在应用数据目录 `gemini-context-files/`）。CLI 沿用自己的分层发现：项目根、上级目录、子目录里的 `CLAUDE.md` 都会读。
- system 层会盖掉用户层 / 工作区层的 `fileName`，所以把 `~/.gemini/settings.json` 和 `<工作区>/.gemini/settings.json` 里已配的名字并进来。
- 不做：不读 `~/.claude/CLAUDE.md`（CLI 的全局层只在 `~/.gemini/` 下找）；不改用户的 `~/.gemini/settings.json`；Claude / Codex 会话里通过 shell 调起的 `gemini` 不带这层。
- 验证：`tests/gemini-context-files.test.ts`；用 gemini-cli 0.24.5 自己的 `loadSettings` + `loadServerHierarchicalMemory` 实跑，项目根与子目录的 `CLAUDE.md`、`GEMINI.md` 三份内容都进了记忆。

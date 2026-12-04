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

## 防空转护栏（server/gemini-runtime.ts，2026-12-02）
- 同一回合里一模一样的工具调用（工具名 + 参数）到第 12 次（`GEMINI_REPEATED_TOOL_CALL_LIMIT`），解析器在卡上打一条日志说明重复了哪个操作，按**正常收尾**结算，再停掉 CLI 进程。
- 成功写文件 / 替换后计数清零：改完再读是正当的。
- 为什么按正常收尾而不是报错：终态报错会触发兜底续传，续上又是同一个循环。
- 为什么 12：12-02 全量回放 737 个历史回合，只命中 5 个真空转回合（18~74 次重复），正常回合同一调用最多 9 次。
- 这是止损不是治本：治本是用回 `thoughtSignature` 的中转站（12-02 实测 relay-c 回、relay-b.example 不回）。不在代理里改写请求去「提醒」模型——真 CLI A/B 没有证据，且会影响所有用户。
- 背景：中转站不回 `thoughtSignature` 时模型会退化成无思考的工具循环，CLI 自带的「Loop detected」只认连续相同调用，认不出几处轮流读（AGENTS.md pitfall #519）。

## 编造工具结果护栏（server/gemini-runtime.ts，2026-12-04）
- 正文行首出现「[Tool result for <工具名>]:」即判定模型在编造执行结果（没真调工具，自己续写整段对话，常以「已解决」收尾）。
- 截掉标记及之后的正文，打日志说明，按**正常收尾**结算并停进程（理由同防空转护栏）；分块切在标记半截时先扣住那一行，等下一块再判。
- 只认行首 + 工具名 + 冒号：正文里用反引号举例不会误伤。12-04 回放本机 698 个 Gemini 会话，只命中 4 条，全是当晚 relay-d 期间的编造回复。
- 根因在中转站：relay-d 的部分后端把工具调用历史压平成带 `[Tool result for x]:` / `[Assistant]:` 标签的纯文本再喂给模型，模型照着格式续写（12-04 直发探测：同一请求 prompt 278→605 token，模型能逐字复述这两个标签；relay-b.example 10/10 保持结构化）。AGENTS.md pitfall #538。
- 真 CLI 已复核（12-04 深夜，gemini-cli 0.24.5 真读两个文件后让模型自述）：走 relay-d 3/3 看到 `[Tool result for read_file]:`，走 relay-b.example 2/2 结构化。
- Chill Vibe 侧绕不过去，不要再试改写请求：落到压平线路时，只要请求带工具就压平（20/20），一回合只调一个工具、给历史调用补占位 `thoughtSignature`、去掉调用 id、改非流式都一样；不带工具的纯对话不受影响。护栏只负责让用户当场看出来。
- 压平的是中转站多条上游线路里的一条，而且同一个请求体总落在同一条线路上：relay-d 的 gemini-4-neon 在 12-04 23:37 起，三个固定探测请求 22/22 结构化（prompt 605→7779 token），同一分钟里换了问法的请求、真 gemini-cli、带随机编号的请求却仍然全被压平。固定请求体的探测会把坏中转站误报成「已恢复」。
- 体检脚本：`node scripts/probe-gemini-relay.mjs`（读应用里配的全部 Gemini 中转站，各发几条最小请求，每条带随机编号以采到不同线路）——查工具历史有没有被压平、工具调用带不带 `thoughtSignature`、回的型号对不对、prompt 被多算多少 token。只要有一次被压平，就不要拿它跑 Agent。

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

## 新版 Gemini CLI（0.72+）配套升级与双版本兼容（2026-12-03）
- **鉴权覆盖**：`gemini-cli` 0.72.0 的 `getAuthTypeFromEnv()` 见到 `GOOGLE_GEMINI_BASE_URL` 会优先返回 `gateway`，但无头校验 `validateAuthMethod()` 未覆盖 `gateway`，直接报 `Invalid auth method selected.`（exit 41）退出。API Key 配置（含 Claude/Codex 互调继承环境）统一注入 `GEMINI_CLI_AUTH_OVERRIDE=gemini-api-key`；官方会员登录模式清除该变量。
- **目录信任**：0.72.0 在未信任目录下会把 `--approval-mode yolo` 降级为 `default`；Gemini 运行时与互调环境默认注入 `GEMINI_CLI_TRUST_WORKSPACE=true`（0.24.5 实测会静默忽略上述两个变量）。
- **配置注入双模式（`server/gemini-home-overlay.ts`）**：
  - 0.72.0 起对 `GEMINI_CLI_SYSTEM_SETTINGS_PATH` 及其祖先目录做 Windows ACL 校验（仅 Administrators/SYSTEM 可写），`AppData` 下的派生系统配置会被跳过；同时 `0.72.0` 把钩子开关从 `hooks.enabled`/`hooks.disabled` 迁到了 `hooksConfig.enabled`/`hooksConfig.disabled`，给 `hooks.enabled` 传 boolean 会触发 schema 校验报错。
  - 启动前探测当前 `gemini` CLI 版本（复用按路径+mtime 缓存的 `readCliVersion`）：
    - **0.24.x / 版本未知**：沿用现有 `GEMINI_CLI_SYSTEM_SETTINGS_PATH` 派生系统配置层（完全保持既有行为）。
    - **>= 0.25.0（含 0.72.0+）**：通过 `GEMINI_CLI_HOME` 指向应用数据目录下的隔离 home overlay（`<dataDir>/gemini-home-overlay/<hash>`），在该目录下生成合并后的 `.gemini/settings.json`（先读用户原 `~/.gemini/settings.json`，再把安全钩子、内部模型改道、思考档位、`context.fileName`、MCP 叠进去，并把 `hooks.enabled`/`hooks.disabled` 规范到 `hooksConfig`，且不设 `GEMINI_CLI_SYSTEM_SETTINGS_PATH` 彻底消除 ACL 警告）。
    - overlay 的 `.gemini/` 下把真实 `~/.gemini` 里的 `tmp`、`history`、`skills`、`commands`、`agents`、`extensions`、`policies`、`acknowledgments` 等目录做 junction/symlink 挂载，把 `projects.json`、`oauth_creds.json`、`google_accounts.json`、`mcp-oauth-tokens.json`、`a2a-oauth-tokens.json`、`trustedFolders.json`、`GEMINI.md`、`installation_id`、`policy_integrity.json` 做硬链接（跨卷回退复制），从而完整共享用户原有的登录态、历史会话与项目注册表，同时绝不修改用户原 `~/.gemini/settings.json`。
- **内置内部模型改道表补全（`server/gemini-model-pins.ts`）**：补齐 0.72.0 `DEFAULT_MODEL_CONFIGS` 新增的内置型号（`gemini-3.1-pro-preview`、`gemini-3.1-pro-preview-customtools`、`gemini-3.1-flash-lite-preview`、`gemini-3.1-flash-lite`、`gemini-3.5-flash-lite`、`gemini-3.5-flash`、`gemini-3.8-flash`、`flash-lite`），避免中转站场景下压缩/循环检测/路由分类器回退到未开通的内置型号。
- **项目目录 slug 与 `.jsonl` 会话格式双兼容**：
  - 0.72.0 把 `~/.gemini/tmp/<sha256>` 迁成了 `~/.gemini/projects.json` 映射的 slug 目录，且新建/续聊的会话文件从整份 `.json` 改为追加写 `.jsonl`（每行一条 metadata / message / `$set` / `$patch` / `$rewindTo`）。
  - **上下文占用（`server/gemini-session-usage.ts`）**：同时匹配 `session-*-<id8>.json` 与 `.jsonl`，新增 `extractGeminiJsonlSessionContextUsage`（按 id 归并覆盖、支持 `$rewindTo`），读取最后一条 `gemini` 消息的 tokens。
  - **用量账本（`server/gemini-usage-ledger.ts` + `server/all-usage.ts`）**：同时扫描 `session-*.json`（原流式状态机）和 `session-*.jsonl`（新增逐行累加器，按 message id 去重防同一消息写两次重复记账，支持 `$rewindTo`），项目归属优先查 `~/.gemini/projects.json` 和目录内 `.project_root` 标记，再回落原 sha256 反算。
  - **无损分叉（`server/session-fork.ts`）**：`findGeminiSessionFile` 同时认 `.json` 和 `.jsonl`；`planGeminiSessionFork` 对 `.jsonl` 先归并还原当前消息列表，再按同一 forkPoint 截断，生成新的 `.jsonl`（首行 metadata + 保留的消息行）。
  - **粘贴图片暂存（`server/gemini-runtime.ts`）**：`resolveGeminiProjectTempDir` 优先查 `~/.gemini/projects.json` 对应的 slug 目录（0.72.0），查不到回落 sha256 目录（0.24.5）；同时 0.72.0 无头模式已消费 `--include-directories`，两边都能稳定读图。

## 运行中追发打断保留会话与未落盘兜底（2026-12-03）
- **背景**：Gemini 为单次无头进程，既不支持回合中插话也不支持软中断。用户在运行中追加需求时，`injectChatMessage` 返回 `false` 后走 `user-interrupt` 杀进程（`softInterrupted: false`），原先 `finishStoppedStream` 一律清空 `sessionId`，导致紧随其后的追问被迫以 6000 字 seeded 摘要冷启动新会话，丢掉已读文件正文并触发模型把前面读过的文件全部重读一遍。
- **修复**：
  - `src/state.ts` 的 `finishStoppedStream` 对 `card.provider === 'gemini'` 在 `user-interrupt` 时保留 `sessionId`、`sessionModel` 与 `providerSessions.gemini`（实测 `gemini-cli` 在 `nonInteractiveCli` 中仅于整批工具执行完毕后才同步调用 `recordCompletedToolCalls` 落盘，不会留下悬空 `toolCall`，被杀会话直接 `--resume` 可完整复原已读文件与上下文缓存）。
  - `server/gemini-runtime.ts` 新增 `isGeminiStaleResumedSession` 与解析器的 `sawStreamOutput` / `getDiagnostics` / `cancel`；`server/providers.ts` 的 `launchGeminiRun` 在 `--resume` 首包前遇到 `Invalid session identifier` / `No previous sessions found` / `Error resuming session`（例如首轮发完 `init` 尚未写盘即被打断）时自动去掉 `--resume` 重开新会话并重新注入系统提示词，同时遵守停止空窗取消守卫（`managedChild.isStopped`）。




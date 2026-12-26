# 三家 CLI 的能力差异与代码落点

一家 CLI 出问题，先看这张表定位「这条链路归谁管」，再去对应文件。
行号会漂，函数名和文件名是稳定的锚点。

## 总表

| 维度 | Claude Code | Codex CLI | Gemini CLI |
|---|---|---|---|
| 推荐 / 最低版本 | 2.1.358 / 2.1.354 | 0.177.3 / 0.177.3 | 0.72.0 / 0.24.0 |
| 无头模式 | `-p --output-format stream-json --include-partial-messages` | `codex exec` / `codex app-server` | `-o stream-json` |
| 长驻 / 插话 | keepalive + `--input-format stream-json` | app-server + `turn/steer` | 单次进程，无插话 / 无软中断 |
| prompt 传递 | 位置参数（必须在可变参数之后） | app-server JSON-RPC | stdin（不走 `-p`） |
| 续聊 | `-r <sessionId>`，**没有** `--session-id` | `thread/resume` | `--resume <id>` |
| 会话文件 | `~/.claude/projects/**/<id>.jsonl` | `~/.codex/sessions/**/rollout-*.jsonl` | `~/.gemini/tmp/<hash>/chats/session-*.json(l)` |
| 完成边界 | `Stop` 钩子的 `background_tasks` / `session_crons` | 根线程 `wait_agent`；子线程完成 ≠ 根完成 | `result` 事件 / 进程退出 |
| 子 agent | `Task` / `Agent`、sidechain、`task_*` 事件 | `spawn_agent` + 原生 reportback | 自带 `codebase_investigator` 等 + `delegate_to_agent` |
| 思考档位 | `--effort`（不收 `ultracode`） | `reasoning`，顶档 `xhigh`，`none` 逐型号 | 无参数，走 `thinkingConfig` / `customOverrides` |
| 上下文用量 | 流事件 / 转录 | rollout `token_count` | 会话文件 `tokens.input` |
| 认证 | API key / OAuth；`ANTHROPIC_*` | `~/.codex/auth.json` / `model_provider` | API key / Google OAuth |

---

## Claude Code

**核心文件（改兼容面先看这四处）**

- `server/providers.ts` 的 `buildClaudeArgs()`：**唯一 argv 组装点**，单发与 keepalive 共用。
  - `-p --verbose --output-format stream-json --include-partial-messages`
  - keepalive 追加 `--input-format stream-json`
  - `--permission-mode`、`--mcp-config`、`--add-dir`、`--settings`、`-r`、`--model`、`--effort`、`--append-system-prompt`
  - 提示词是最后一个位置参数；**不能排在 `--mcp-config` 后面**（可变参数会吞掉它）
- `server/claude-runtime-environment.ts`：行为开关与 Windows Git Bash 路径
  - `CLAUDE_CODE_DISABLE_NONSTREAMING_FALLBACK`
  - `CLAUDE_CODE_ENABLE_TODO_TOOLS` / `CLAUDE_CODE_ENABLE_TASKS`
  - `CLAUDE_CODE_SILENT_TURN_REMINDER`
  - `CLAUDE_CODE_MAX_CONCURRENT_SUBAGENTS`
- `shared/cli-compat.ts`：版本事实源（推荐 / 最低）
- `server/claude-agent-status.ts`：子 agent 事件语义、批次分母、终态

**能力探测**：`server/claude-capabilities.ts` 解析 `claude --help`，进程级缓存，fail-open；不靠版本号猜 flag。

**模型与别名**：`shared/models.ts` 的 `MODEL_OPTIONS` / `MODEL_SUCCESSORS` /
`CLAUDE_AGENT_MODEL_ALIASES`；`buildClaudeAgentAliasModelEnv()` 生成
`ANTHROPIC_DEFAULT_{HAIKU,SONNET,OPUS,FABLE}_MODEL` 与 `ANTHROPIC_SMALL_FAST_MODEL`。
自定义端点时必须钉住，否则子 agent 会走 CLI 默认。

**会话修复**：`server/claude-session-repair.ts`
- 摘 `model:"<synthetic>"` 的 `No response requested.`
- 摘空 thinking 块并补占位
- 敏感词打码（thinking 块跳过）
- 悬空尾判定 `transcriptTailDangles()`

**完成边界**：`server/claude-completion-boundary.ts` 读 Stop 钩子的
`background_tasks` / `session_crons`，返回 `terminal | background-pending | unknown`。

**兜底分类**：`server/provider-stream-recovery.ts`
- 空 / 坏 200、`each thinking block must contain thinking`、敏感词、403 屏蔽、`Resource not found`
- 永久证书错、403 屏蔽不能无脑续传
- `isClaudePoisonedHistoryError()` 命中要丢进程，让新进程先修档

**进程池**：`server/claude-session-pool.ts`
- 有后台子 agent 时签名变化 → 保留旧进程
- 同 session 换进程必须等旧进程 close
- 空闲回收要有上界

**探针**：见 [`verification.md`](verification.md#2-claude-cli-探针)。

---

## Codex CLI

**GPT-6.3 Astra（2026-12-11 真机结论）**

- Codex CLI `0.177.3` 的 `model/list` 含 `gpt-6.3-astra`；`0.177.1` 与 `0.176.1` 不含。
- `gpt-6.3-astra` 固定推理档位为 `low / medium / high / xhigh / max / ultra`，且 `supportsPersonality=false`。
- `persistent` 长任务模式不在本次 Chill Vibe 切片接入；它需要独立的生命周期、停止/恢复和状态展示设计。
- 真机运行 `scripts/probe-codex-tool-schema.mjs --model gpt-6.3-astra --tool spawn_agent`：工具位于 `input.additional_tools`，`spawn_agent` 含 `model` 与 `reasoning_effort` 参数。

**先记住一件事：主聊天路径早已是 `codex app-server`（NDJSON JSON-RPC），不是 `codex exec`。**
`exec` 只保留在 `buildCodexArgs`（测试 / 旧路径）和白噪音生成里。排障时先确认走的是哪套，
否则会对着不在线上路径的 argv 查半天。

**app-server 主路径**

- `server/providers.ts` 的 `buildCodexAppServerArgs()`：只拼 `[...runtimeArgs, 'app-server']`，
  **刻意不传 `--listen stdio://`** 以兼容旧 CLI。
- `CODEX_DISABLE_SUBAGENTS_ARGS`：`-c features.multi_agent=false` + `features.multi_agent_v2=false`。
- 线程参数三个唯一出口：
  - `buildCodexThreadStartParams()`：`model / cwd / approvalPolicy / sandbox / baseInstructions`
  - `buildCodexThreadResumeParams()`：`threadId + 同一组字段`
  - `buildCodexTurnStartParams()`：每回合 `threadId / input / cwd / approvalPolicy / sandboxPolicy / model / effort / personality`
- 沙箱档位：`read-only → workspace-write → danger-full-access`；
  `getCodexSandboxMode()` / `getCodexApprovalPolicy()` / `buildCodexSandboxPolicy()`。
  `sandboxPolicy.networkAccess` 必须传布尔值，不能传 `enabled` / `restricted`。
- 本机 / 组织 `requirements` 拒绝 `danger-full-access` 时，降级到策略允许的最宽内置沙箱，
  只影响当前运行，不写回用户配置。

**exec 路径（保留）**

- `buildCodexArgs()`：`exec [resume] --json --skip-git-repo-check`，
  `--model`、`--image`、`--sandbox`、`-c approval_policy="never"`、
  `-c model_reasoning_effort`、`-c instructions=<TOML>`。
- **0.144 已从 exec 删除 `--ask-for-approval` / `-q`**，代码统一用 `-c` 显式钉审批；
  改 argv 前先跑 `tests/codex-exec-argv-compatibility.test.ts`。

**会话解析**

- 目录：`~/.codex/sessions`、`~/.codex/archived_sessions`、`session_index.jsonl`；多 home 要都扫。
- `server/native-turn-completion.ts` 的 `classifyCodexSessionTailCompletion()`：
  - `task_complete` → completed
  - `task_started` / `task_interrupted` → incomplete
  - 更晚的 user `response_item` → incomplete
  - 尾部窗口 64KB → 8MB 回退，半行安全。
- 用量：`server/codex-usage-ledger.ts`，`token_count` 只在累计 total 增大时入账。

**子 agent**

- `server/codex-agent-status.ts`：
  - 根线程永不进表；`subAgentActivity` 里目标是 root 时只算发送方预览。
  - 子 agent 的 reportback **不能复活已完成的父线程**（Pitfall #370）。
  - 新 CLI 0.156.1 不再发子线程 `thread/started`，要按 `receiverThreadIds` 登记。
  - `deferRootCompletion()`：所有子 agent 收尾后才允许根回合完成。
- 30 分钟不是 Codex 专属：`getLocalProviderAbsoluteHardCapMs()` 是通用本地 provider 硬顶。

**兜底与诊断**

- 模型无渠道 / `unknown provider for model` / `no available channel`：点名模型 + 指向设置页 +
  说明「同服务商 ≠ 同 key 分组」。
- `willRetry` 是重连中，不是终态；真因优先读 `additionalDetails`。
- 官方登录只钉 `-c model_provider="openai"`；**禁止 `forced_login_method="chatgpt"`**
  （0.156.1 会直接删 `auth.json`）。
- 硬中断才清 `sessionId`；软中断必须保留会话。
- 后台 shell 里跑的 `codex exec` 要识别成子 agent，但 `--help` / `--version` / 引号内的字样不算。

**探针**：

- `scripts/probe-codex-app-server.mjs`（区分应用 bug 与中转站故障）
- `scripts/probe-codex-tool-schema.mjs`（真实工具表）
- `scripts/probe-codex-midturn-steer.mjs`
- `scripts/probe-codex-model-switch-resume.mjs`
- `scripts/diagnose-codex-config.mjs`（两台机器同配置一台能用一台不能）

---

## Gemini CLI

**启动**：`server/gemini-runtime.ts` 的 `buildGeminiArgs()` / `buildGeminiPrompt()`
- `--output-format stream-json`
- `--approval-mode` 按只读选 `default` / `yolo`
- `--include-directories`
- `--model`
- `--resume`
- 系统提示词以 `<system_instructions>` 前导块拼进 stdin；续聊不重复注入
- 空发送兜底一句话（否则 exit 42）

**环境**：`server/providers.ts`
- `GEMINI_API_KEY`、`GEMINI_CLI_AUTH_OVERRIDE=gemini-api-key`、`GEMINI_CLI_TRUST_WORKSPACE=true`
- 自定义地址时 `GOOGLE_GEMINI_BASE_URL` 指向本地清洗代理
- 官方登录模式要清掉 API key / base URL

**home 隔离**：`server/gemini-home-overlay.ts`
- `>= 0.25.0` 生成隔离 `GEMINI_CLI_HOME`
- 合并不覆盖用户真实 settings；清 `GEMINI_CLI_SYSTEM_SETTINGS_PATH/DEFAULTS`
- `tmp` / `history` / OAuth 文件用链接共享

**模型 pin**：`server/gemini-model-pins.ts`
- 0.24.5 内部调用（压缩、循环检测、编辑纠错、代码调查子 agent）写死 2.5 型号
- `mergeGeminiInternalModelPins()` 用 `modelConfigs.customOverrides` 改道到卡上型号
- `mergeGeminiThinkingOverride()` 注入 `generateContentConfig.thinkingConfig`
- 只在自定义端点时 pin 型号；档位始终可注入

**会话**：`server/gemini-session-usage.ts`
- 0.24.x：pretty-printed `.json`，找最后一条 `type === 'gemini'` 的 `tokens.input`
- 0.72+：`.jsonl`，处理 `$set.messages`、`$patch`、`$rewindTo`
- 收尾窗口内并行读，避免被终态守卫丢掉

**流清洗**：`server/gemini-sse-proxy.ts`
- 剥 SSE 注释 / `: ping` 心跳
- 按上游地址复用代理池
- 不重试；失败同时记 disconnect + recovery_fail

**shell 编码**：`server/gemini-console-codepage.ts`
- Windows 注入 `NODE_OPTIONS --require` 预加载，让 `chcp` 返回 65001

**工具映射**：`server/gemini-runtime.ts`
- `read_file`、`read_many_files`、`glob`、`search_file_content`、`list_directory`、`web_fetch`、`google_web_search`
- `write_file` / `replace` 成功才转 edits，失败显示失败命令
- 同工具 + 同参数第 12 次停轮
- 正文出现 `[Tool result for ...]` 截停

**子 agent 识别**：
- 原生 `delegate_to_agent` / `invoke_agent`
- 无 `-p` 的 `gemini -m ... -o stream-json`
- shell 里派发的 CLI（`server/claude-agent-status.ts`）

---

## 三家的共性设计

1. **版本只写一处**：`shared/cli-compat.ts`，其他代码不要散落「>= X」判断。
2. **模型只写一处**：`shared/models.ts`，子 agent 目录只认内置列表。
3. **错误分类只写一处**：`server/provider-stream-recovery.ts`。
4. **argv 只写一处**：每个 provider 一个 `build*Args()`。
5. **会话与模型 / 接口绑定**：换之前寄存，切回来归还。
6. **新能力先探针**：探针脚本进 `scripts/probe-<provider>-*`，可重复运行。

## 可选引擎 Pi

Pi 1.12.0 走 RPC，复用模型族与接口，不扩展 Provider。入口 server/pi-runtime.ts，扩展 server/pi-bridge.mjs，事件 server/pi-stream.ts。只走配置的密钥或本地服务，原生会员登录、Fast、Ultracode 和 persistent 留在原生引擎。

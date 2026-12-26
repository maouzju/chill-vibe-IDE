---
name: cli-compat-playbook
description: 为本地 AI CLI（Claude Code / Codex / Gemini CLI）做兼容适配的固定流程。用于接入新 provider CLI、升级或跟进 CLI 版本、跟进新模型、跨 CLI 能力对齐，或收到「某家 CLI 的卡坏了 / 某功能不生效」需要先归因再修时。含 10 层兼容面 checklist、四层归因法、真机探针优先原则、验证矩阵，以及 2026-08~12 的兼容史和坑位索引。
---

# CLI 兼容适配手册

这个 skill 只回答一件事：**CLI 变了，Chill Vibe 该怎么跟上，并且不重复踩过的坑。**

- 逐条历史案例（症状 → 根因层 → 修法 → 守卫）：[`references/history.md`](references/history.md)
- 三家 CLI 的能力差异与代码落点：[`references/provider-matrix.md`](references/provider-matrix.md)
- 接入新 provider 的逐项 checkbox：[`references/onboarding-checklist.md`](references/onboarding-checklist.md)
- 跟进新模型的逐项 checkbox：[`references/model-followup.md`](references/model-followup.md)
- 真机探针与回归命令：[`references/verification.md`](references/verification.md)
- 反复踩的坑与反模式：[`references/known-traps.md`](references/known-traps.md)

---

## 铁律（违反任何一条，先停下来）

1. **先归因，再动代码。** 症状出现在卡上，根因可能在四层中的任何一层：
   - **CLI 自身**：版本、参数、协议、默认行为；
   - **中转站 / 上游包装层**：剥 thinking、压平工具历史、插心跳、限流、按会话内容屏蔽；
   - **宿主 Chill Vibe**：argv 拼装、流解析器、状态机、UI 映射；
   - **运行环境**：Windows / PowerShell / 编码 / 权限 / 登录 / 端口 / 数据目录。

   2026-11~12 至少有四例「看起来像 A 层，实际是 B 层」：Gemini 反复读文件（中转站剥 `thoughtSignature` + shell GBK 乱码）、Gemini 编造工具结果（中转站把工具历史压平成文本）、满屏「正在核对…」（CLI 沉默提醒计时）、GPT-6 丢上下文（宿主停止硬杀 + 清 `sessionId` 冷启动）。

2. **真 CLI 探针 > 抓请求体 > 模型自述 > 官方文档。** 不要用 `strings` 抠二进制猜能力，不要问模型「你有没有这个工具」。**固定请求复测会误报「已恢复」**（2026-12-04 实测），一次通过不代表稳定。

3. **能力探测先行。** CLI 的 flag / 工具表 / 事件表按版本变化。启动前探测、失败降级，不要让未知 flag 静默失效（历史上的 `claude` / `codex` 都踩过）。

4. **会话是资产，默认不清。** 清会话重开 = 丢上下文 + 重读文件 + 提示词缓存全废。只有原地续传一点输出都没有时，才退回可见历史重开。

5. **任何自动重试都要有上界和节流。** 无限续传会演化成 503 风暴、清会话风暴、子 agent 被杀。

6. **客户端只做护栏，治不了上游。** 上游自己的行为 → 诊断 + 可转给站长的反馈（见 `AGENTS.md` 的 Relay neutrality），不擅自加单站补救、体检脚本或请求改写。

7. **旧存档必须无损。** 新增字段进 schema 的同时补 `normalizeAppSettings()` / default / 白名单，否则旧 state 直接崩（Pitfall #5/#6）。

8. **完成 ≠ 终态事件。** Claude 后台子 agent / Codex `wait_agent` 期间，干净的 `result` 或进程退出只是**中间暂停**，不是整件事完成。

9. **失败面必须显式覆盖。** 空 stdin、空 system、空 / 坏 200、SSE 心跳、非流式降级、断网、编码、权限、未登录、ACL。

10. **验证要真机 A/B。** fake CLI / 直发接口只能证明一半；结论以真 CLI 跑一轮为准，并保留探针脚本。

---

## 10 层兼容面（一切 checklist 的骨架）

| 层 | 要确认什么 | 典型历史故障 |
|---|---|---|
| 1 发现与安装 | binary / npm 入口解析、版本读取、可选还是必需、一键安装、兼容区间、系统 CLI 回退 | 只有 npm shim；兼容副本起不来不会退回系统 CLI |
| 2 启动契约 | argv、环境变量、cwd、home 隔离、登录态、代理、`--effort`、`--mcp-config` | `claude --mcp-config` 吞位置参数；Codex 本机/组织 requirements 拒绝沙箱 |
| 3 输入契约 | prompt 走位置参数 / stdin / 文件；空发送；图片；多行；超长；编码 | Gemini 空 stdin 报 `No input provided`；Windows argv 上限 |
| 4 输出与流 | 流格式（JSONL / SSE / 纯文本）、增量 vs 整块、结束信号、错误结构、心跳、断流 | `message_delta` 后没有 `message_stop`；中转站 `: ping` 噎死解析器 |
| 5 会话 | session id、续聊、resume、fork、清理、跨版本文件格式、多 home | Codex `thread/resume` 空 rollout；Gemini 0.24 与 0.72 会话格式不同 |
| 6 能力 | 工具表、子 agent、任务清单、计划模式、审批/沙箱、思考档位、上下文用量、MCP、skills、hooks | 新模型没有 TodoWrite；Gemini 不给思考档位；`none` 档逐型号被拒 |
| 7 安全 | 危险命令防护、沙箱、权限降级、密钥不落渲染进程 | 原生 `PowerShell` 工具绕过 matcher；Gemini 完全没接防护 |
| 8 UI | 模型选择器、档位旋钮、上下文圈、工具卡、改动卡、用量统计、错误条、重连 | Gemini 的 `write_file` 被当终端命令；工具卡文件行没接灯箱 |
| 9 持久化 | provider 白名单、旧存档、restart 恢复、跨 provider 切换、会话寄存/归还 | 重启后 Gemini 卡变 Codex；换接口把原生会话作废 |
| 10 观测 | 用量账本、缓存命中、额外消耗、健康度、日志判据 | 统计卡只算 Claude；把中转站错误算成模型错误 |

---

## 五阶段流程

### 阶段 0 — 取证（不写代码）

1. 确认**实际在跑的 CLI 版本与路径**：设置里的兼容副本优先，否则系统 CLI；再和 `shared/cli-compat.ts` 的区间对。
2. 抓现场：
   - `server.log` / `main.log` 的相关行（`[chat-stop]`、`[gemini-sse-proxy]`、`stale-response-guard` 等）；
   - CLI 自己的转录 / rollout / session 文件（Claude `~/.claude/projects`、Codex `~/.codex/sessions`、Gemini `~/.gemini/tmp`）；
   - `state.json` 里这张卡的真实状态（`streaming`？`sessionId`？错误结构？）。
3. 记录**症状最低层**：这条错误/行为最靠近哪个进程边界。不要从 UI 文案反推根因。

### 阶段 1 — 分层归因

按四层逐层排除，每层给一个**可证伪的判据**：

- CLI：换一个已知版本 / `--version` / `--help` 看 flag 是否还在；
- 上游：同一请求直发接口 vs 经中转站；换一个 profile 复测；看响应里是否少字段；
- 宿主：用 fake CLI 或录制回放隔离 argv/解析器；看同一 CLI 在 TUI / 官方客户端是否正常；
- 环境：编码、shell、权限、登录凭据、端口、数据目录。

判据写进结论。**没有判据的归因 = 猜。**

### 阶段 2 — 真机探针（先红）

- 优先复用 `scripts/probe-*`；没有就新建一个**仓库外或 `scripts/` 下**的最小探针。
- 探针必须：隔离数据目录 / home、静音、无头、超时退出、不污染真实会话。
- 先跑出**可复现的失败**，再改生产代码。Tier 1 高风险逻辑按 `AGENTS.md` 走 red → green。
- 记录探针命令和输出摘要，作为修复前的基线。

### 阶段 3 — 最小兼容层 + 守卫测试

- 兼容逻辑集中在一处：providers / runtime / 解析器 / 模型目录 / 兼容版本表，不要散落到 UI。
- 新增分支用**能力探测或显式配置**，不要用「版本号大于 X 就假定支持 Y」的硬编码；确实必须按版本门禁时，写进 `shared/cli-compat.ts` 并注明实测日期。
- 先加**守卫测试**再修：测试名写清「症状 + 根因」；能被后人“顺手清理”回坏形态的逻辑，必须有测试兜底。
- 决策注释只写测试写不下的：症状 / 带日期的根因数字 / 被否决的替代方案。

### 阶段 4 — 真机 A/B + 失败面矩阵

至少覆盖：

- 正常一轮、续聊一轮、长回答、工具调用、子 agent；
- 空发送 / 空 stdin / 空会话 / 无登录；
- 断网 / 中途断流 / 非流式降级 / 503 / 403；
- 换模型 / 换接口 / 重启恢复 / 跨 provider 切换；
- Windows PowerShell 5.1（`&&`、exit code、GBK）与中文输出。

修复前后各跑一次，结论写进交接。

### 阶段 5 — 收尾（缺一不可）

- 更新 `shared/cli-compat.ts`（推荐版本 / minVersion，注明实测日期和验证手段）；
- 新坑写进 `AGENTS.md` 所链接的 `docs/known-pitfalls.md`（编号 + 症状 + 诱因 + 修法 + 守卫）；
- 行为/UX 变化同步 `docs/specs/<slug>/`；
- 需要时更新本 skill 的 `references/history.md` 和 `known-traps.md`；
- 按 `AGENTS.md` 打包（确认修复后自动 `pnpm electron:build`）。

---

## 症状 → 先查哪一层（反查表）

| 症状 | 先查 | 关键判据 |
|---|---|---|
| 一张卡怎么重连都连不上，其它卡正常 | 上游 | 403「请开启新会话」/ 按内容屏蔽；503 期间只显示 503 |
| 满屏「正在核对…/正在确认…」 | CLI | 沉默提醒计时模式，不是中转站重连 |
| 回复停在半句 / 只剩一个字 | 宿主 | 原文是否完整；首 token 后停滞看门狗 |
| 某个文件被反复读、几个小时不停 | 上游 + 环境 | `thoughtSignature` 是否被剥；shell 输出是否乱码 |
| 模型在正文里编造工具结果 | 上游 | 该回合 `toolCalls` 是否为 0；工具历史是否被压平 |
| 子 agent 不显示 / 一发消息就消失 | 宿主 + CLI | 派发方式（shell / 无 `-p` / 原生）；`[chat-stop]` 的 origin |
| 答完仍显示「生成中」，停止键无效 | 宿主 | `stale-response-guard` / 终态是否丢失 |
| 停止后过一会又自己开 | 宿主 | 重连等待期点停止是否空操作 |
| 改文件只显示终端命令 / 没档位 / 没上下文圈 | 宿主 | 事件映射、档位表、回合收尾时序 |
| 新模型没有任务清单 / 没有某工具 | CLI | init 事件 `tools` 列表 |
| 换模型 / 换接口后失忆 | 宿主 | 是否清了 `sessionId`；是否 seeded 冷启动 |
| CLI 版本对了但新参数不生效 | 宿主 | 兼容副本 vs 系统 CLI；能力探测是否吞参数 |

---

## 接入新 provider 的完成定义

同时满足以下六项才算接完：

1. **能跑**：启动、流式、续聊、停止、错误可见；
2. **能恢复**：断线续传不清会话，重启能接回；
3. **能观测**：用量、上下文、档位、日志判据齐全；
4. **能约束**：安全防护、沙箱、密钥边界；
5. **能兼容旧档**：旧 state 无损，旧版本 CLI 在区间内可用；
6. **有证据**：真机探针脚本 + 守卫测试 + `cli-compat.ts` 实测记录 + 坑位条目。

详细逐项打勾见 [`references/onboarding-checklist.md`](references/onboarding-checklist.md)。

---

## 维护约定

这个 skill 是活文档，跟着兼容修复一起长：

- 每修一个新兼容问题：`references/history.md` 加一行（症状 / 根因层 / 修法），新反模式进 `known-traps.md`，完整判据进 `docs/known-pitfalls.md`。
- 每次抬 CLI 版本：更新 `references/provider-matrix.md` 的版本行，并同步 `shared/cli-compat.ts` 的实测注释。
- 每次接新 provider / 新模型：按对应 checklist 逐项打勾，缺的项就是还没做完。
- 只写可复用的判断和落点，不抄整段代码；行号会漂，函数名和文件名才是锚点。
- 与用户偏好冲突时以 `AGENTS.md` 和用户当次指令为准。

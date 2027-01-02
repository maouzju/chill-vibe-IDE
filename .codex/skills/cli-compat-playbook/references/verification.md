# 验证配方（探针 / 回归 / 判据）

原则：**先在隔离环境里复现失败，再改代码；改完用同一条探针证明。**
结论写「命令 + 版本 + 日期 + 前后差异」，不写「应该没问题」。

---

## 1. 准备

- 用**仓库外**的临时目录隔离 home / 数据目录，避免污染真实会话和日志。
  打包版冒烟要同时隔离数据目录、home、临时目录（见记忆 `packaged-smoke-must-isolate-datadir`）。
- 探针一律：无头、静音、超时退出、不弹窗。
- 跑模拟 / 批量前先看空闲内存（< 8GB 不开），整机并发不超过 24 路。

## 2. Claude CLI 探针

| 目的 | 命令 |
|---|---|
| 能不能无头流式、`--resume`、软打断 | `claude -p --output-format stream-json` 实跑一轮 |
| 参数是否还在 | `claude --help` 对照用到的 21 个参数 |
| 中途发消息不杀子 agent | `node scripts/probe-claude-midturn-message.mjs` |
| 子 agent 统一回收 / 插话 / 打断 | `scripts/probe-claude-subagent-batch-return.mjs`、`probe-claude-subagent-interrupt.mjs`、`probe-claude-subagent-next-turn.mjs` |
| 后台唤醒轮次 | `scripts/probe-claude-foreground-batch-interject.mjs` |
| 非流式降级 | `scripts/probe-claude-nonstreaming-fallback.mts` |
| 恢复空闲/被打断的子 agent | `probe-claude-resume-idle-agents.mjs`、`probe-claude-resume-killed-agents.mjs` |
| 中断后再发送 | `scripts/probe-interrupt-then-send.mjs` |

判据：
- init 事件的 `tools` 列表决定「新模型有没有任务清单」；
- `Stop` 钩子的 `background_tasks` / `session_crons` 决定是否只是中间暂停；
- 并行派发是 **async 启动**，批次分母要按消息重置（Pitfall #543）。

## 3. Codex CLI 探针

| 目的 | 命令 |
|---|---|
| app-server 协议能力 | `node scripts/probe-codex-app-server.mjs` |
| **真实工具表**（不靠文档） | `node scripts/probe-codex-tool-schema.mjs [--model X] [--tool spawn_agent]` |
| mid-turn steer | `node scripts/probe-codex-midturn-steer.mjs` |
| 换模型后 resume | `node scripts/probe-codex-model-switch-resume.mjs` |
| 配置/上游诊断 | `node scripts/diagnose-codex-config.mjs` |

`probe-codex-tool-schema.mjs` 的三个已知坑（改脚本前先看）：
1. `tool_mode: "code_mode_only"` 的模型，工具在 `input[].type === "additional_tools"`，不在顶层 `tools`；
2. 不带 `</dev/null` / `stdin=ignore` 会卡在 `Reading additional input from stdin...`；
3. 收到 500 后 Codex 会重连 5 次，同一请求有多份，只取第一份。

判据：
- **主路径是 app-server**；`codex exec` 只用于测试 / 白噪音，别拿 exec 的 argv 判断线上行为；
- 终态看 rollout 最新 root `event_msg.payload.type`：`task_complete` = 已完成，
  `task_started` / `task_interrupted` = 未完成，更晚的 user `response_item` 也算未完成；
- 根线程与子线程必须分开，子线程完成不等于根线程完成；
- 上游 `willRetry` 是重连中，不是终态；真因优先看 `additionalDetails`；
- 官方登录只应看到 `-c model_provider="openai"`，出现 `forced_login_method` 会删 `auth.json`。

## 4. Gemini CLI 探针

目前**没有** `probe-gemini-*` 脚本；需要时新建，按下面最小骨架：

1. 隔离 `GEMINI_CLI_HOME`；
2. 用 `-o stream-json` 跑一轮，抓 stdout 的原始 JSONL；
3. 另跑一轮经中转站，对比工具事件里有没有 `thoughtSignature`；
4. 对比 `~/.gemini/tmp/*/chats/session-*.json(l)` 的 `tokens.input`；
5. 单独验 shell 中文输出的编码。

已知判据：
- `: ping` / SSE 注释 → 本地清洗代理（`server/gemini-sse-proxy.ts`）；
- 同一工具 + 同参数第 12 次 → 应用侧停轮；
- 正文出现 `[Tool result for ...]` 且该回合 `toolCalls` 为 0 → 上游压平了工具历史，不是渲染泄露；
- 含中文的 shell 结果约 77% 乱码 → ConPTY 按 GBK 解码。

## 5. 回归命令

```powershell
pnpm test:quality          # lint + type-check
pnpm test                  # Node 测试（窄测试要先注册进 tests/index.test.ts）
pnpm test:theme            # 视觉回归
pnpm test:playwright       # 端到端
pnpm test:release          # 发版前全量门禁（日常不要跑）
pnpm electron:build        # 确认修复后打包
```

注意：
- 新增 Node 测试文件必须注册到 `tests/index.test.ts`，否则不会跑（Pitfall #3）；
- Playwright 端口是 5199 / `PW_PORT`，不要动别人的 5173（Pitfall #8）；
- 全量测试只在发版流程跑；日常用窄测试 + `test:quality`。

## 6. 失败面矩阵（每次兼容修复至少覆盖）

| 维度 | 用例 |
|---|---|
| 正常 | 一轮问答、续聊、长回答、工具调用、子 agent |
| 输入 | 空发送、超长、多行、中文、图片/附件、工作区外路径 |
| 流 | 正常结束、无 `message_stop`、半包、心跳、断网、503/403/404 |
| 会话 | 新会话、resume、失效 resume、分叉、重启恢复、换模型、换接口 |
| 环境 | Windows PowerShell 5.1、`.cmd` shim、中文输出、未登录、无 key |
| 兼容 | 兼容区间内最老 CLI、系统 CLI、旧 state |

## 7. 记录模板

```
日期：
CLI / 版本 / 路径：
探针命令：
修复前：
修复后：
结论：根因层（CLI / 上游 / 宿主 / 环境）
守卫：测试名 / 脚本 / 坑位编号
```

Pi：准备 PATH 上的 Pi 1.12.0 后运行 `node --import tsx scripts/probe-pi-harness.mts`；配齐原生 CLI 可加 `--compare` 比较同一输入首个请求体的 UTF-8 字节，不代表实际账单。构建后用 `node --import tsx scripts/probe-pi-desktop.mts` 验证隐藏窗口发送和冷重启续聊。

本地多协议服务用 `node --import tsx scripts/probe-local-native.mts http://127.0.0.1:端口/v1 模型名 --pool --pi`。先在 PATH 选好 CLI，去掉 `--pool` 可验证 Claude 单发，去掉 `--pi` 可跳过可选引擎。使用隔离目录和测试代号，Codex 只读沙箱的工具限制另用定向回归验证。

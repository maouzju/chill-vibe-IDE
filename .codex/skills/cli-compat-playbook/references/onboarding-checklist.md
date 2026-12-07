# 接入新 CLI Provider — 逐项 Checklist

适用：给 Chill Vibe 增加第四家本地 CLI，或把已有 provider 从「能跑」补到「完整支持」。
**打勾 = 代码 + 测试或真机探针 + 文档三样都有**，只写代码不算。

先读 `AGENTS.md` 的 SPEC-first 与 Tier 1 规则。新 provider 属于跨切面功能，必须先落
`docs/specs/<provider>-cli-provider/{requirements,design,tasks}.md`。

---

## 0. 先决问题（决定架构，别急着写代码）

- [ ] 有没有无头模式？输出是 JSONL / SSE / 纯文本？增量还是整块？
- [ ] 有没有 session id / resume / fork？
- [ ] prompt 走位置参数、stdin 还是文件？Windows 命令行长度上限多少？
- [ ] 工具体系：内置工具名、子 agent、任务清单、MCP、skills、hooks、计划模式？
- [ ] 认证：API key / OAuth / 官方登录；配置目录在哪？
- [ ] 能不能隔离 home / 数据目录，不写用户全局设置？
- [ ] 终止语义：有 `result` 事件，还是只能看进程退出？
- [ ] 思考档位怎么表达：参数 / 配置字段 / 请求体？
- [ ] 上下文用量从哪读：流事件 / 会话文件 / 都没有？

把答案写进 `design.md`，再决定复用哪条 provider 管线。

---

## 1. 发现与安装

- [ ] 可执行名候选（Windows 同时考虑 `.cmd` / `.exe`，npm shim 要能解析到真实入口）
- [ ] npm 包名 + 版本读取（缓存版本，但升级后要失效）
- [ ] 标记为必需还是可选（缺失不能拉红整体环境灯）
- [ ] 一键安装 / 更新到「兼容版本」
- [ ] `shared/cli-compat.ts` 加 `{ version, minVersion, npmPackage }`，注释写实测日期与验证手段
- [ ] 兼容副本起不来时回退系统 CLI
- [ ] 设置页能显示实际在用的版本（副本 vs 系统）

**守卫**：`tests/cli-compat-manager.test.ts`、`tests/setup-*.test.ts`。

## 2. 启动契约

- [ ] 参数的**唯一拼装入口**（如 `buildGeminiArgs`），不要散落在 provider 分支里
- [ ] 环境变量注入：API key、base URL、trust/审批、auth override
- [ ] cwd 与工作区根
- [ ] home 隔离：派生设置 / overlay，绝不改用户真实 `~/.xxx/settings.json`
- [ ] 登录态：官方登录与 API key 互斥，切换时清掉另一套变量
- [ ] 代理 / 中转地址只在明确配置时启用，起不来要能退回直连
- [ ] 平台差异：PowerShell 5.1 不认 `&&`；`.cmd` 的 argv 引号
- [ ] 未知 flag 的降级路径（能力探测失败不要静默）

**守卫**：argv 快照测试（`tests/codex-app-server-args.test.ts`、`tests/gemini-provider.test.ts`）。

## 3. 输入契约

- [ ] 长 prompt 不被命令行长度截断（优先 stdin）
- [ ] 空发送兜底一句话，stdin 不能是空串
- [ ] 图片 / 附件：路径形式、是否要 `--include-directories` / `--add-dir`
- [ ] 系统提示注入方式：参数 / stdin 前导块 / 文件；**续聊是否重复注入**
- [ ] 多行 / 中文 / emoji 编码
- [ ] 中断后重发的输入不重复、不丢失

**守卫**：空 stdin、长输入、中文输入、附件目录。

## 4. 输出与流

- [ ] 事件类型全映射：init / message / tool_use / tool_result / result / error
- [ ] 增量文本按内容块 id 连续，不靠「最后一条」
- [ ] 结束信号：`message_delta.stop_reason` 后可能没有 `message_stop`；Codex 可能没有 `turn.completed`
- [ ] 嵌套错误解包；错误分类（可续传 / 终态 / 登录 / 权限 / 上游）
- [ ] 心跳、SSE 注释、`Reconnecting... n/5` 占位符
- [ ] 非流式降级不要卡死（超时 + 续传判定）
- [ ] 断流、半包、超长单行（防渲染 OOM）
- [ ] 工具失败的 `tool_result` 不能被当成成功

**守卫**：录制 fixture 回放测试；每条错误分类一个用例。

## 5. 会话契约

- [ ] init 的 session id 回写卡片
- [ ] resume 走原地续，不清会话
- [ ] 失效 resume 能识别并重开一次（只一次）
- [ ] 分叉：原生会话文件手术；没有原生分叉就明确降级
- [ ] 跨版本会话格式（如 Gemini 0.24 `.json` vs 0.72 `.jsonl`）
- [ ] 多 home（`HOME` vs `USERPROFILE`）
- [ ] 换模型 / 换接口时：原生会话与模型、接口指纹绑定；切走寄存、切回归还
- [ ] 重启后能接回后台子 agent / 未完成轮次

**守卫**：旧档加载、失效 session、跨版本 fixture、切换往返测试。

## 6. 能力契约

- [ ] 启动后用 init 事件 / 抓请求体拿到**真实工具表**，不要按文档假设
- [ ] 子 agent：原生工具、无 `-p` 派发、shell 里 `xxx exec` 三种都要识别
- [ ] 任务清单：新模型可能没给 TodoWrite → 需要提示补齐
- [ ] 审批 / 沙箱：默认值、降级策略、本机/组织 requirements 冲突
- [ ] 思考档位：参数 / 配置 / 请求体三种表达；按型号白名单处理不支持档位
- [ ] 上下文用量：流事件没有就从会话文件读，注意收尾时序
- [ ] MCP / skills / rules：合并而不是覆盖用户配置
- [ ] slash 命令探测不要阻塞、不要泄漏

**守卫**：能力探测测试 + 一个真实 CLI 探针脚本。

## 7. 安全契约

- [ ] 危险命令防护覆盖**所有** shell 工具名（`Bash`、`PowerShell`、`run_shell_command`…）
- [ ] 攻击形状扫描有回放证据，避免误杀
- [ ] 写文件边界：允许工作区外写入时要显式配置
- [ ] 退出码原样传递（PowerShell 别吞 exit 2）
- [ ] 密钥不返回渲染进程，不进命令行可见参数（走文件/env）
- [ ] 隔离测试用数据目录，不污染真实日志与会话

**守卫**：`tests/*-safety.test.ts`、`tests/*-destructive-*.test.ts`；改钩子必须真机验 exit code = 2。

## 8. UI 契约

- [ ] 模型选择器：目录、别名、隐藏项、升级提示、滚轮
- [ ] 思考档位旋钮：档位表与默认值
- [ ] 上下文占用圈：读不到时不要永远转圈
- [ ] 工具卡 / 改动卡：读、写、编辑、搜索、todo 各自的展示
- [ ] 用量 / 统计 / 额外消耗
- [ ] 错误条 / 重连 / 停止 / 续传状态
- [ ] 子 agent 面板：原生、shell 派发、无 `-p`
- [ ] 主题快照覆盖新控件

**守卫**：`tests/*-composer-ui.spec.ts` + `pnpm test:theme`。

## 9. 持久化与迁移

- [ ] `Provider` 联合类型、zod schema、默认状态三处同步
- [ ] 旧 state 缺键补默认；未知 provider 不要崩
- [ ] 读档白名单包含新 provider（历史上 Gemini 漏过，重启变 Codex）
- [ ] 重启恢复：卡、列、看板模板、会话 id
- [ ] 跨 provider 切换：原生会话不串用，返回锚点保留
- [ ] 会话历史归档 / 恢复

**守卫**：旧档 fixture 加载测试、restart 测试、切换往返测试。

## 10. 观测与运维

- [ ] 统一日志前缀，判据写进本 skill / AGENTS.md
- [ ] 用量账本（流式扫描，防 OOM）
- [ ] 中转健康度 / 失败归因
- [ ] 探针脚本放 `scripts/probe-<provider>-*`，可重复运行
- [ ] 真机验证记录（版本、日期、命令、结论）

---

## 完成定义

1. **能跑**：启动、流式、续聊、停止、错误可见；
2. **能恢复**：断线不清会话，重启能接回；
3. **能观测**：用量、上下文、档位、日志判据；
4. **能约束**：安全防护、沙箱、密钥边界；
5. **能兼容旧档**：旧 state 无损，区间内旧 CLI 可用；
6. **有证据**：探针脚本 + 守卫测试 + `cli-compat.ts` 实测记录 + 坑位条目。

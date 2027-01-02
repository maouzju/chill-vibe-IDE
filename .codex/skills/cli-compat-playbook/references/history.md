# CLI 兼容事件史（2026-08 ~ 2026-12）

按时间记录「症状 → 根因在哪一层 → 怎么修 → 拿什么守住」。
历史坑位编号的完整判据见 `docs/known-pitfalls.md`。

## 一、2026-08 ~ 09：双 CLI 打底期

| 日期 | 症状 | 根因层 | 修法 / 守卫 |
|---|---|---|---|
| 08-16 | CLI 新增 flag 不认时静默失效，功能看起来「没坏但没用」 | 宿主 | 加 CLI 能力探测，未知 flag 显式降级（commit `79f5ea4`）；fake CLI 要免疫探测（`6b64084`） |
| 08-16 | ACP 协议 8 处缺陷 | 协议 | 7 修 1 证伪；形成「先写协议 fixture 再改」的习惯 |
| 08-21 | 会话突然永久 400 `each thinking block must contain thinking` | 上游 | 中转站剥空 thinking；救援脚本 `scripts/repair-empty-thinking-blocks.mjs`，错误分类标可修复（Pitfall #398/#432/#449） |
| 08-29 | 应用里配的端点不生效，请求全走用户 `~/.claude/settings.json` | 环境 | `settings.json` 的 env 优先于进程环境变量；判据是透明代理收到 0 个请求 |
| 09-02 | Codex 子 agent 回报被当成根线程，主线程被吞 | CLI/宿主 | 区分根线程与 reportback；30 分钟硬上限兜底；Pitfall #370 同族 |
| 09-03 | 在卡上换模型把全局默认模型也改了 | 宿主 | 卡级写回隔离；Pitfall #119 |
| 09-03 | 续传种子丢掉原需求，agent 干起别的会话的活 | 宿主 | 续传种子必须保留首条 user 需求；核实看首条 user |
| 09-13 | 孙 agent 回报把已完成的父 agent 复活 | 宿主 | 完成状态单调；Pitfall #370 |
| 09-20 | Codex `request_user_input_async` 的 XML 直接漏进气泡 | CLI | 异步提问映射成 ask-user 卡；Pitfall #82/#381 |
| 09-21 | Codex 子 agent 换不了模型 | 宿主 | 实测 `spawn_agent` 原生能选模型，expose 开关是空操作；抠 `strings`/数 rollout 会答错 |
| 09-23 | 用户装了不兼容 CLI，功能半坏不报错 | 宿主 | CLI 兼容管理器（`705764e`）：推荐版本 + 兼容副本 + 系统 CLI 回退（`4400e24`） |
| 09-29 | 新模型能选但服务端 400，或子 agent 别名不认 | CLI 版本 | Sonnet 5.5 跟进；`--effort` 不收 `ultracode`；用 `ANTHROPIC_DEFAULT_*_MODEL` 钉住别名（Pitfall #388） |
| 09-30 | GPT-6.1 Sol 在 `effort=none` 档被拒 | 型号能力 | 逐型号黑名单 `CODEX_NONE_EFFORT_UNSUPPORTED_MODELS`，不要全局映射（Pitfall #392） |

## 二、2026-10：第三家 CLI 与模型目录

| 日期 | 症状 | 根因层 | 修法 / 守卫 |
|---|---|---|---|
| 10-08 | 长 Codex 会话切 Claude 后工具/命令时间线消失 | 宿主 | 跨 provider 转移保留结构化活动，但正文优先 |
| 10-12 | 已读截图被重复读取 | 宿主 | 两条根因：打断兜底抢跑（Pitfall #396）、换模型清会话（#397） |
| 10-14 | Gemini 能否无头流式/续聊未知 | 探针 | 实测 0.24.5 的 `-o stream-json` / `--resume` / `--approval-mode` |
| 10-15 | 只有两家 provider | 新接入 | Gemini CLI provider 上线：流式、续聊、模型目录、旧档无损（`docs/specs/gemini-cli-provider`） |
| 10-16 | 多个 checkout 抢 Playwright 端口 | 测试环境 | 端口改 5199 / `PW_PORT`，禁止 spec 写死 origin |
| 10-17 | 新模型要改代码发版才能选 | 宿主 | 模型按钮滚轮切换 + 设置自定义下拉；Git 卡按模型名自动选 CLI |
| 10-22 | 「X 出了，跟进下」重复劳动 | 宿主 | 端点自动发现新模型，只提示真正新的，失败静默 |
| 10-26 | 会员/官方登录与中转配置互相污染 | 环境 | 官方订阅登录 profile；先中和全局中转配置 |
| 10-29 | 看板任务不跟随用户默认档位 | 宿主 | 空串只解析硬默认 → 改为跟随设置记住的档位（Pitfall #413） |

## 三、2026-11：协议深水区（三家并行）

| 日期 | 症状 | 根因层 | 修法 / 守卫 |
|---|---|---|---|
| 11-03 | 延后消息一直不发 | 宿主 | 回合因后台任务判 pending，队列只认 terminal（Pitfall #416） |
| 11-10 | 新模型服务端要求更新 CLI | CLI 版本 | Claude 钉 2.1.322，minVersion 抬到 2.1.290；`shared/cli-compat.ts` 是唯一出处 |
| 11-14 | 重启后 Gemini 卡变成 Codex | 宿主 | 读档白名单漏了 gemini；整项目扫修（`6b76a51`） |
| 11-16 | 中转站一抖，同一张卡机关枪重试 | 上游/宿主 | 重试封顶 + 退避；测试子 agent 不要继承真实数据目录（Pitfall #427） |
| 11-18 | GPT-6.2 型号与档位 | 型号能力 | 目录 + 旧别名隐藏 + 升级映射；推理选项按 CLI 能力约束 |
| 11-19 | 满屏 500，VPN 却正常 | 上游 | 断线续传代理僵尸重试；客户端离开后立即停止重试（Pitfall #430） |
| 11-20 | Gemini 卡完全没有危险命令防护 | 宿主 | `launchGeminiRun` 补安全运行时；同时修 PowerShell 吞 exit 2（Pitfall #444） |
| 11-27 | Claude 原生 `PowerShell` 工具绕过防护 | 宿主 | matcher / `shellToolPattern` 加 `PowerShell`（Pitfall #495） |
| 11-20 | 流式中发消息会杀掉子 agent | 宿主 | Claude/Codex 改用原生 mid-turn 注入 / `turn/steer`，不再 interrupt（Pitfall #488） |
| 11-26 | Gemini 读文件顺、写文件/长回答必断 | 上游 | 中转站 `: ping` 心跳噎死 CLI 解析器 → 本地 SSE 清洗代理（Pitfall #492） |
| 11-26 | Gemini 空发送报 `No input provided via stdin` | 宿主 | stdin 不能是空串（Pitfall #490） |
| 11-26 | Gemini 每次重连都重读文件 | 宿主 | 兜底续传改成原地续，不原地清会话（Pitfall #491） |
| 11-26 | 一张卡怎么重连都 403，其它卡正常 | 上游 | 按会话内容屏蔽；403 被 CLI 加上鉴权前缀后误判终态（Pitfall #489） |
| 11-27 | Gemini 长会话报 `gemini-2.5-pro not supported` | CLI | 0.24.5 内部调用写死 2.5 型号，不跟随 `--model`（Pitfall #497） |
| 11-27 | Claude 空/坏 200 响应无法恢复 | 上游 | 空/畸形 200 归入可恢复；会话修复 |
| 11-29 | 兄弟会话调不到 Gemini，说没登录 | 宿主 | 应用内 Gemini 配置只注入 Gemini 卡自己（Pitfall #501） |
| 11-29 | 断网恢复后某张卡一直连不上 | CLI | 流式失败后降级非流式、约 3 分钟被掐；改续传判定（Pitfall #498） |
| 11-29 | shell 里 `codex exec` 派的子 agent 不显示 | 宿主 | 后台 shell 派发的 CLI 识别成子 agent（Pitfall #500） |
| 11-30 | Gemini 卡没有规则/Skill/MCP/兄弟 CLI | 宿主 | 共享 harness：rules、skills、MCP、sibling CLIs（`eb7772c`） |
| 11-30 | Gemini 0.72 启动/设置不兼容 | CLI 版本 | home overlay 隔离、鉴权覆盖、ACL 警告 |
| 11-30 | 新模型没有任务清单 | CLI | 新模型不给 TodoWrite → 提示补任务工具（Pitfall #505） |
| 11-30 | Gemini 说 `Shell 被策略禁用` | 环境 | PowerShell 5.1 不认 `&&`；系统提示明确警告（Pitfall #506） |
| 11-30 | Gemini 没有改动卡/档位/上下文圈 | 宿主 | `write_file` 映射 edits、档位 `thinkingConfig`、收尾窗口内读占用（Pitfall #502/#507） |
| 11-30 | Gemini 没有无损分叉 | 宿主 | 原生会话文件手术，不再 seeded 冷启动 |
| 11-30 | Gemini `Resource not found` 直接终态 | 上游 | 实测 8 并发 1×404 → 归入可续传（Pitfall #504） |

## 四、2026-12：0.72 深适配与续传治理

| 日期 | 症状 | 根因层 | 修法 / 守卫 |
|---|---|---|---|
| 12-01 | 统计卡只算 Claude | 宿主 | 加 Codex/Gemini 账本；Gemini 流式扫描 + 单行截断防 OOM（Pitfall #510） |
| 12-02 | Gemini 反复读同几段代码、跑几小时 | 上游 | `thoughtSignature` 被中转站剥掉，模型每步都失去思考；补标记方案已撤回，只留 12 次重复调用护栏（Pitfall #519） |
| 12-02 | 统一回收时用户插话石沉大海 | 宿主 | 旁路回答 + 按 id 转后台；不要逐个通知或分叉副本（Pitfall #516/#517） |
| 12-03 | Gemini 0.72 带中转站秒退 `Invalid auth method` | CLI 版本 | `GEMINI_CLI_AUTH_OVERRIDE`、信任 env、隔离 home（Pitfall #520） |
| 12-03 | 中文 Windows 上 shell 输出乱码，像反复读文件 | 环境 | ConPTY 按 GBK 解码 UTF-8 → 注入 `chcp` 伪装 65001（Pitfall #533） |
| 12-03 | Gemini 运行中追加需求，前面文件全重读 | CLI | 单次无头进程没有插话/软中断，追发必硬杀；只能提示代价 |
| 12-03 | 追问后立刻分叉，原生会话丢失 | 宿主 | Gemini 只在工具批次/回合落定时写盘，分叉要等落盘 |
| 12-03 | 满屏「正在核对…」 | CLI | 沉默提醒计时模式，不是中转站；关掉 CLI 的逐步汇报（Pitfall #523） |
| 12-03 | 有后台子 agent 时发消息，子 agent 被杀 | 宿主 | 进程签名不一致会换进程；加「沿用进程」判定（Pitfall #524） |
| 12-03 | 切走再切回中转站，各卡会话丢了 | 宿主 | 按「服务商 + 接口指纹」寄存/归还原生会话 |
| 12-04 | Gemini 正文编造工具结果并谎报已解决 | 上游 | 工具历史被压平成文本；客户端只能识别 `[Tool result for ...]` 截停（Pitfall #538） |
| 12-04 | 子 agent 面板不显示 Gemini 自带/无 `-p` 派发 | 宿主 | 识别 `delegate_to_agent`、位置参数 + stream-json/yolo（Pitfall #537） |
| 12-04 | 窗口反复卡死 8 秒自动重置 | 上游 | 中转站把整页网页当报错（130 万字符单行）；消息渲染加截断（Pitfall #536） |
| 12-04 | 固定请求复测显示「已恢复」 | 方法论 | 探针记录：固定请求会误报，必须真 CLI 多轮 |
| 12-05 | 503 期间卡片反复清会话重开 28~67 次 | 宿主 | `maxResumeSessionLoopAttempts=2` 太激进；加节流和 5→30 分钟兜底 |
| 12-05 | 个别会话想走另一个接口 | 宿主 | 逐卡 profile：会话寄存/归还 + 增量续接，不作废原生会话 |
| 12-05 | 一家中转站抽风拖死整张卡 | 宿主 | 逐卡自动 failover，只切那一张，等待 30 分钟可调 |
| 12-05 | 已答完的空闲卡被拦空发送 | 宿主 | 用户明确否决；空回车继续是常用功能（Pitfall #539） |
| 12-06 | 高危命令防护大量误报 | 宿主 | 回放 2,673 份会话 45,225 条命令；`Remove-Item` 未查 `-Recurse` 等（Pitfall #541） |
| 12-06 | 攻击形状规则误杀正常会话 | 宿主 | 回放 25,362 份会话；规则按实证收敛（Pitfall #542） |
| 12-07 | 子 agent 面板「已回来 0/5」但实际 8 路在跑 | 宿主 | CLI 2.1.322 的并行派发是 async 启动，批次分母按消息重置（Pitfall #543） |
| 12-17 | Claude 转 Codex 上下文骤降 | 宿主 | 用原始工具 ID 补回保存预览缺失的结果，超窗按线程回查。真机探针 probe-codex-transfer.mts 验证首发与续聊。 |
| 12-17 | 多跳切回漏中间轮次；其他目标仍只接到预览 | 宿主 | 复用增量游标，三家读各自原生工具记录。probe-model-transfer.mjs 验证六向首次发送和续聊。 |
| 12-15 | Claude 无法把子任务派给 Astra | CLI + 宿主 | 原生 Agent 只认四个别名；跨类型改用独立 MCP 调目标 CLI，见 probe-cross-provider-subagents.mjs |
| 12-17 | Codex 空继续反复换号却没有模型请求 | 宿主 | 0.177.3 在 thread/resume 拒绝空文件或缺失线程。换号前由卡片重放历史和图片；权限错误保留原号（Pitfall #92） |
| 12-22 | Claude 2.1.322 连续 400，重连时累积重复的继续提示、刷出错误气泡 | CLI + 宿主 | 过滤合成错误，原生父链确认后只复制到失败前的进度。真实 CLI + 本地模拟接口，核对摘要和工具对，不以模拟成功推断上游状态。见 #574。 |
| 12-24 | Opus 5.6 / Sonnet 5.6 官方要求 CLI 2.1.354+，旧区间不提示升级；区间内低于推荐版也不提醒 | CLI 版本 | 推荐版钉 2.1.358、minVersion 抬到 2.1.354；2.1.357/2.1.358 实跑参数、单发/常驻、续聊、签名、Stop 钩子全通；原生报告 1M 且 modelUsage 去掉 `[1m]` 后缀；新增 `cliCompatBehindRecommended`/`cliCompatNeedsPrompt`，健康卡/横幅/兼容设置都会建议对齐推荐版 |

## 从历史里反复出现的五个模式

1. **「看起来像上游，其实是 CLI 默认行为」**：满屏汇报、非流式降级、内部模型硬编码。
2. **「看起来像 CLI，其实是宿主」**：丢上下文、子 agent 消失、会话被清、档位不生效。
3. **「看起来像模型，其实是编码/权限」**：中文乱码导致反复读文件、`&&` 被拒、ACL 警告。
4. **「上游的毛病，客户端只能护栏」**：剥 thinking、剥签名、压平工具历史、心跳、按内容屏蔽。
5. **「修一次不够，要修到有守卫」**：同一族问题（子 agent、续传、会话）平均复发 3 次以上。

2026-12-26：Pi 1.12.0 作为可选执行引擎。用真实 CLI 回环验证四种协议、工具门禁、跨进程续聊和停止；安装状态与会话归属见坑位 576–578。

2027-01-02：本地模型从 Codex 切 Claude Code 或 Pi Messages 会遇到严格路径 404，原生窗口也可能大于服务容量。按地址和进程适配，复用同模型元数据，连续拒绝按原生记录停止。见 #594、#595。

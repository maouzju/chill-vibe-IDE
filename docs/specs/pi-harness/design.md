# 设计

## 边界
不增加第四个 Provider。扩展独立的兼容包枚举来安装 Pi；卡、历史和请求增加可选 agentEngine（pi / pi-chat，缺省代表原生）。Pi 默认随模型族走 Responses / Messages / Google；pi-chat 在 OpenAI 路由用 Chat Completions。先支持明确 API 配置与本地条目。会员授权仍由原生 CLI 消费。执行引擎并入既有路由寄存签名，沿用补发游标；切走、切回、换接口各自保持会话，流中禁切。Pi 原生记录的宿主句柄独立命名，不传给其他 CLI 或按外部路径打开。不可原生分叉时用可见历史。

## 真机依据（2026-12-26，Windows，Pi 1.12.0，Node 24）
临时 npm 前缀验证 `--mode rpc --session <file> --agent-dir <dir> --offline --no-approve --no-extensions -e <bridge>`。临时目录按回合隔离，保留受管会话，关闭自动发现用户扩展与项目配置，保留项目上下文。无 .pi 全局写入。启动扩展注册精确模型和 API 路由，消费后删除密钥环境变量；只信宿主传入的安全配置。用 session_start 和 get_state 核验安全钩子、模型、路径之后再写一次 prompt（UTF-8 JSONL，图片内联）。tool_call 经扩展 RPC 回宿主走危险命令、越界及预算检查，拒绝或超时不能放行。只读不提供 shell、写和授权 MCP。不提供比原生更强的沙箱保证，无法兑现的限制必须拒绝。

message_update 为增量，message_end 是整条权威正文和单次 usage。工具以 toolCallId 关联。agent_end 后仍可能有任务，agent_settled 才收口。拒绝、断流、协议错误和无内容不可报成功；停用 Pi 的额外自动重试，停止用 abort 加限时兜底，不在宿主跨引擎补发。CLI 每回合独立进程，持久化 session 文件恢复，避免多列空闲驻留。外部 CLI 通过既有 resolveCommand / resolveProviderRuntime 调度，不嵌入 SDK。不修改用户的全局配置。

## 减负
项目根 AGENTS.md 保留执行规则、工作树要求、查阅和维护入口，历史独立为 docs/known-pitfalls.md。对重复路径、冗长且跨引擎重复的说明做无损合并，避免截断用户提示。比较相同设置的宿主提示 UTF-8 字节和真实回环请求；文件体积不等于计费 token。

## 统计与恢复
把 Pi 作为用量来源而不是模型服务商。用量账本只接收本次实际响应的数字、时间、项目与会话标识，不扫描聊天正文或复制密钥。按需读取增量，按天/项目/会话合并；未使用 Pi 不创建账本，无独立计价。复用原生尾读预算做恢复判定。分叉请求不得把 Pi 会话号发给其他 CLI。

## 操作与限制

- 卡片设置中的「执行引擎」只作用于当前聊天卡；未装时可跳转到设置里的 CLI 兼容版本。需 Node.js 22.19+、npm、可用的 API 接口（开启路由、钉选或模型绑定）或本地条目。Pi Chat 是 OpenAI 兼容 Chat Completions 模式。回到原生不改变其它卡、默认模型和原生 CLI 登录。
- 有意不加载个人 Pi 配置、认证、插件、项目代码扩展；项目指令继续生效。Pi 通过宿主的受控 MCP 调用跨类型子任务，子任务按原有授权走它们自己的原生 CLI。原生订阅、Codex Fast / persistent、Claude Ultracode、原生分叉和 WAV 不借用。Pi 计划模式只开放读工具。原生 CLI 独有的强沙箱或交互审批策略不支持时拒绝启动。
- 会话文件在应用数据目录的 pi-sessions，密钥不进 argv、配置文件、会话或工具进程；内部用每个会话独立的接口指纹核对。失效或重复的接口拒绝发送。只有确认文件不存在且本次尚未访问模型时才走受限历史重放。普通失败保留会话，显式终止的错误不进入延后自动扣费重试；Pi 不经过宿主原生断线重试代理。

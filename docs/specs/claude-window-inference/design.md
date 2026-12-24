# 窗口来源

主请求的第一次真实用量携带本次 CLI 启动指定的窗口，result 读数最终校准。未指定窗口不猜测，单次启动和常驻进程使用相同来源，后台续跑只传窗口数值，不保存环境变量。Sonnet 与 Opus 5.6 均保留自动档且不能关闭自适应思考。参考 https://platform.claude.com/docs/en/models/sonnet-5-6/overview 。

2026-12-22 实测 Claude Code 2.1.322：claude-opus-5-6 的 low/max 都成功，但未识别时返回 200000，单设 MAX_CONTEXT_TOKENS 仍报 200000；传 [1m] 后返回 1000000，canonicalModel 仍是原 ID。依据 https://code.claude.com/docs/en/model-config 和 https://platform.claude.com/docs/en/models/opus-5-6/overview 。

2026-12-24 实测 Claude Code 2.1.354 / 2.1.357 / 2.1.358：Opus 5.6 / Sonnet 5.6 已在 CLI 内置，裸 ID 即报告 1000000；仍接受 `[1m]` 后缀且上游 ID 不带后缀，但 `result.modelUsage` 的键改为不带 `[1m]`，读取端按去后缀后的 ID 匹配。maxOutputTokens 从 32000 变为 128000。

只在启动 CLI 时编码窗口，存档、计价与路由保留原名。优先尊重用户限制、显式窗口和同端点模型发现元数据，其次识别标准长窗口系列的新版本。其他容量用 CLI 环境变量。无信号时不扩大未知模型的交接预算。上下文圈和压缩仍用 CLI 真实读数，优先主模型而非跨模型最大值。交接扣除已用量和预留，不把发送预算冒充占用。

手填的 [1m] 也服从禁用或小窗口配置。启动参数与终态用量按同一规则选择型号，避免同名不同窗口的子代理覆盖主线程。

2.1.357 本地对照：[1m] 仍默认 effectiveWindow=380000。复用共享启动环境 CLAUDE_CODE_AUTO_COMPACT_WINDOW，设为 1000000 后为 980000，余量由 CLI 保留。低于 CLI 最低 100k 或未知不强设；不用旧版可能不认识的参数。常驻签名已包含环境。

# 一键登录官方账号（cli-login one-click）

## 背景

「官方会员登录」（`authMode: 'cli-login'`）目前只是运行时中和中转配置，用户仍须自己去终端跑 `codex login` / 在 Claude、Gemini 里完成 OAuth。2026-12-12 用户实际经历：为了用上自己的 ChatGPT 额度，手工做了「终端 codex login → 改 `~/.codex/config.toml` → 回设置里点启用」三步，切换成本高，要求做进应用。

## 需求

1. 「官方会员登录」配置卡上显示**当前登录状态**（已登录 ChatGPT 会员 / 使用的是 API key / 未登录 / 读取失败），不必打开终端就能判断能不能用。
2. 卡上提供**一键登录**按钮：应用后端完成 OAuth 启动，浏览器打开授权页，登录完成后按钮区显示成功，并自动把该配置设为启用。
3. 一键登录只做 Codex（`codex login` 有非交互入口）。Claude / Gemini 的登录只能走各自 TUI，卡上保留一行说明，不提供按钮。
4. 登录状态轮询有上限，失败要给出可读原因（例如「未找到 codex 命令」）。
5. 整个流程不改写 `~/.codex/config.toml`：运行时已由 `-c model_provider="openai"` 覆盖；登录只写 `~/.codex/auth.json`（CLI 自己的行为）。

## 非目标

- 不做 cc-switch 官方条目自动映射（另一个待办）。
- 不做 Claude / Gemini 的程序化登录。
- 不替用户选择中转 vs 官方：切换仍是设置里点「当前启用」。

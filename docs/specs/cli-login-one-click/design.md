# 设计

三家的状态检测仅在后端读本地登录标记，返回状态而非文件内容；不以本地登录推断在线有效期。共享运行时去除中转环境的规则。Codex 用 login；Claude Code 2.1.322 支持 auth login --claudeai；Gemini CLI 0.72.0 真机 --acp initialize 返回 oauth-personal，协商后发 authenticate，不发对话，不模拟终端按键。Google 运行时钉住 OAuth，避免被原 API key 设置覆盖。CLI 自己管理凭据与回调。仅返回当前平台白名单授权链接，不回显 CLI 输出。

ProviderLoginManager 按平台保存独立进程和 3 分钟定时器，以本次运行对象隔离过期回调。Electron 和 HTTP 的取消必须匹配启动时间，不杀后续重试。渲染层先等启动回包再轮询，切页不打断，旧成功不重放，明确切换的配置优先。官方账号区与新手引导共享按钮，卡片继续负责排序、命名和备用配置。

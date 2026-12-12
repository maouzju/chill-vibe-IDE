# CLI 版本更新需求

## 背景

设置页已经支持一键安装缺失的 Git、Node、Claude CLI、Codex CLI，但已有 CLI 时只跳过，不会升级。用户需要在设置里主动把 Claude / Codex / Gemini CLI 更新到指定版本、最新版，或直接更新到当前 IDE 验证过的兼容版本；同时「CLI 兼容版本」管理也需要覆盖 Gemini CLI。

## 需求

1. 设置页环境区域必须提供「更新 CLI」入口，可选择全部、Claude、Codex 或 Gemini 更新。
2. 版本输入为空时必须按 `latest` 处理。
3. 版本输入非空时必须安装到用户填写的 npm dist-tag 或 semver 版本，例如 `latest`、`1.2.3`、`0.10.0-beta.1`。
4. 更新入口必须提供「更新到兼容版本」选项（同时支持在版本框输入 `compatible`）：单个 CLI 时安装该 CLI 的推荐兼容版本，选择「全部」时分别安装各 CLI 对应的推荐兼容版本，版本单一来源为 `shared/cli-compat.ts` 的 `compatibleCliVersions`。
5. 「CLI 兼容版本」配置与状态检测必须覆盖 Claude、Codex 和 Gemini 三个 provider；Gemini 仍为可选工具，未安装时不让环境健康灯报警，但已安装且版本落在兼容区间外时允许一键下载/切换兼容版。
6. 更新动作必须复用现有安装日志和状态卡，让用户看到执行过程和失败原因；更新成功后自动刷新 CLI 兼容状态。
7. 只更新选中的 CLI，不改变 Git、Node 或路由/API 配置。
8. Windows 自动更新沿用现有 PowerShell 脚本和 Electron/服务端 IPC 通道；非 Windows 保持 unsupported 状态。

## 非目标

- 不做可视化版本列表拉取。
- 不自动修改用户的 npm registry。
- 不在更新完成后自动启动登录或认证流程。

## 看板兼容提醒
仅提醒已检测到且实际使用版本越界的 CLI。看板非阻塞展示，暂缓 24 小时，查看设置不等于关闭。列出可能无法发送消息、恢复会话的风险，二次确认才停止当前版本提醒。

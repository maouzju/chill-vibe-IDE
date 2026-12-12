# CLI 版本更新任务

- [x] 明确需求与设计。
- [x] 为 setup manager 增加请求参数测试，先观察失败。
- [x] 扩展 shared schema、Electron preload/main/backend、server endpoint。
- [x] 扩展 PowerShell 脚本支持更新 CLI 到 latest 或指定版本。
- [x] 在设置页环境区域加入 CLI 更新表单。
- [x] 跑窄测试、质量检查，并重启开发运行时。
- [x] 兼容版升级时自动迁移越界的 active.json 指针。
- [x] 为 Gemini 兼容版本管理与「更新到兼容版本」参数解析编写红阶段单测并确认失败。
- [x] 将 Gemini 加入 `shared/cli-compat.ts`、`server/cli-compat-manager.ts`、`src/components/CliCompatSettings.tsx`。
- [x] 在 `server/setup-manager.ts`、`scripts/setup-ai-cli.ps1` 和设置页「更新 CLI 版本」区域实现更新到兼容版本，并在更新成功后刷新兼容状态。
- [x] 跑窄单测、Playwright 验证与 `pnpm test:quality`，并自动打包 `pnpm electron:build`。

- [x] 先验证提醒筛选和期限，再接入看板、兼容设置跳转和风险确认，检查双主题及重载。

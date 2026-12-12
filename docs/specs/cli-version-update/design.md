# CLI 版本更新设计

## 入口

在设置页「环境设置」区域里新增 CLI 更新小节。该小节包含：

- CLI 范围选择：全部 CLI、Claude、Codex、Gemini。
- 版本输入框：占位为 `latest`，留空等价于 `latest`，也支持填 `compatible`。
- 主按钮：更新 CLI（按输入框版本或 `latest` 更新）。
- 兼容版本按钮：更新到兼容版本（单选 CLI 时展示对应推荐版本号，全选时各 CLI 分别安装自己的推荐兼容版本）。

为了让环境已就绪时也能更新 CLI，设置页环境区域不再只在缺失工具时显示；缺失工具列表仍只在有缺失项时显示。

## 数据与 IPC

新增共享请求结构：

```ts
setupRunRequest = {
  mode?: 'install-missing' | 'update-cli'
  cli?: 'all' | 'claude' | 'codex' | 'gemini'
  version?: string // 'latest' | 'compatible' | semver / dist-tag
}
```

`runEnvironmentSetup()` 接收该请求并透传到 Electron preload / main / backend / server endpoint。旧调用不传请求时等价于 `install-missing`，保证 onboarding 不受影响。

## CLI 兼容版本（覆盖 Gemini）

- `shared/cli-compat.ts` 的 `cliCompatProviderSchema` 扩展为 `claude | codex | gemini`。
- `server/cli-compat-manager.ts` 的受管列表加入 `gemini`，复用现有的隔离安装目录、`active.json` 指针与启动探针逻辑。
- `src/components/CliCompatSettings.tsx` 展示 Gemini 行，并在设置页更新 CLI 成功后同步刷新兼容状态。
- 环境健康灯（`deriveEnvironmentHealth`）维持 Gemini 可选：未安装时不报警；已安装且不在 `[minVersion, version]` 区间内时提示可切换兼容版。

## 跨版本激活指针

- `active.json` 可能保留在旧版本已经不在当前兼容区间内。
- 启动前如果发现激活版本越界，但当前 pinned 兼容包已安装且可启动，自动将指针迁移到 pinned 版本。
- pinned 包不可用时不拦截请求，回落系统 CLI，并由现有状态卡提示重新下载。

## PowerShell 脚本

`scripts/setup-ai-cli.ps1` 新增参数：

- `-Mode install-missing|update-cli`
- `-Cli all|claude|codex|gemini`
- `-Version latest`
- `-ClaudeVersion ''` / `-CodexVersion ''` / `-GeminiVersion ''`（由 `server/setup-manager.ts` 在 `version === 'compatible'` 且 `cli === 'all'` 时注入，避免脚本里硬编码一份会漂移的版本号）

`install-missing` 保持原行为：已有 CLI 直接跳过。

`update-cli` 行为：

- 校验 Node/npm 可用，不主动安装 Git/Node。
- 对选中的 CLI 执行 `npm install -g <package>@<version>`；若传了该 CLI 的专属版本参数则优先使用。
- 版本为空或空白时归一为 `latest`。
- 若 `version === 'compatible'` 但未提供对应 CLI 的版本号，显式报错，不把字面量 `compatible` 传给 npm。
- 日志打印目标 CLI 和版本。

## 验证策略

- 先用单元测试锁定 setup manager 的参数转 PowerShell argv 行为：默认更新为 `latest`，指定版本会变成 `<package>@<version>` 的脚本参数。
- 用现有 `pnpm test` 覆盖 schema、backend、setup manager 变化。
- UI 是设置页表单变更，使用 `pnpm test:quality` 做类型和 lint 验证；如 Playwright 主题检查仍受仓库已知 runner 问题影响，则说明原因。

## 提醒周期
启动及每小时刷新兼容状态，复用设置的检测和切换结果。按提供方、实际版本、兼容区间在本机 localStorage 分别记录暂缓截止时间或明确确认，定时到期再检查。未安装、下载中、版本未知或兼容时不提示。

# 设计

## 数据

`server/provider-login.ts`：

```ts
type ProviderLoginState = {
  provider: Provider
  supported: boolean          // codex = true
  loggedIn: boolean
  mode: 'chatgpt' | 'api-key' | 'none' | 'unknown'
  message: string             // 给 UI 的一行说明（含失败原因）
  checkedAt: string
}

type ProviderLoginRun = {
  state: 'idle' | 'running' | 'success' | 'error' | 'unsupported'
  url?: string                // 从进程输出里抓到的授权 URL
  message?: string
  startedAt?: string
  finishedAt?: string
}
```

`inspectProviderLogin(provider, opts)` 纯函数可测：读 `$CODEX_HOME/auth.json`（默认 `~/.codex/auth.json`）。

| 文件内容 | mode | loggedIn |
|---|---|---|
| `auth_mode === 'chatgpt'` 且有 `tokens` | chatgpt | true |
| `auth_mode === 'apikey'` 或 `OPENAI_API_KEY` 非空 | api-key | false |
| 文件不存在 | none | false |
| JSON 解析失败 | unknown | false |

## 运行（ProviderLoginManager）

- `start('codex')`：spawn `codex login`，env 去掉 `OPENAI_API_KEY/OPENAI_BASE_URL`（与 cli-login 运行时同口径），`windowsHide: true`，命令解析复用 `resolveProviderCommandLaunch`。
- 逐行扫描 stdout/stderr，`parseProviderLoginUrl(line)` 抓 `https://auth.openai.com/...` 存入 `url`；前端显示并 `openExternalLink` 打开（CLI 自己也会尝试打开浏览器，双保险）。
- `close` 事件：codex 0 → `success`；非 0 → `error` + 末行输出。
- 同一 provider 同时只允许一个进程；`dispose()` 结束进程。
- 其他 provider：`start` 返回 `unsupported`，message 提示各自 CLI 的登录命令。

## 界面（App.tsx 接口选项卡 cli-login 卡片）

- 卡片内新增一行状态：`已登录（ChatGPT 会员）/ 正在使用 API key / 未登录 / 无法读取`。
- Codex 的 cli-login 卡片：显示「一键登录 / 重新登录」按钮；点击后状态行变成「等待浏览器完成登录…」，每 1.5s 轮询，成功/失败后停止（3 分钟超时）。
- 登录成功后自动调用 `addCliLoginProviderProfile(provider)`（已存在则设为启用）。
- Claude / Gemini 的卡片：保留说明「请在该 CLI 里完成登录」，不显示按钮。

## 路由 / 桥接

| 层 | 新增 |
|---|---|
| `server/index.ts` | `GET /api/provider-login/status?provider=`、`POST /api/provider-login/start` |
| `electron/backend.ts` | `providerLoginStatus(provider)`、`startProviderLogin(provider)` |
| `electron/main.ts` | `ipcMain.handle('desktop:provider-login-status' / 'desktop:start-provider-login')` |
| `electron/preload.ts` | 同名两个方法 |
| `src/api.ts` / `src/electron.d.ts` | 桥接与类型 |

## 测试

`tests/provider-login.test.ts`：URL 解析、auth.json 四种状态、unsupported provider、重复 start 幂等。

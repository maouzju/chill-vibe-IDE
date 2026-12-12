import { spawn, type ChildProcess } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import type { Provider } from '../shared/schema.js'
import { resolveProviderCommandLaunch } from './provider-command-launch.js'

// 官方会员登录的一键登录（docs/specs/cli-login-one-click）。
// 只做 Codex：`codex login` 有非交互入口，启动后自己起本地回调服务并打印授权 URL。
// Claude / Gemini 的登录只能进各自 TUI，程序化拉不起来，这里只报 unsupported。

export type ProviderLoginMode = 'chatgpt' | 'api-key' | 'none' | 'unknown'

export type ProviderLoginState = {
  provider: Provider
  supported: boolean
  loggedIn: boolean
  mode: ProviderLoginMode
  message: string
  checkedAt: string
}

export type ProviderLoginRunState = 'idle' | 'running' | 'success' | 'error' | 'unsupported'

export type ProviderLoginRun = {
  state: ProviderLoginRunState
  url?: string
  message?: string
  startedAt?: string
  finishedAt?: string
}

export type InspectProviderLoginOptions = {
  codexHome?: string
  now?: () => string
}

const codexLoginUrlPattern = /https:\/\/auth\.openai\.com\/[^\s"'<>)\]]+/i

// 输出里两种形态都要认：整行就是 URL（codex login 打印过），以及「navigate to this URL:」后面跟 URL。
export const parseProviderLoginUrl = (text: string): string | null =>
  text.match(codexLoginUrlPattern)?.[0] ?? null

const loginHints: Record<Provider, string> = {
  codex: '用 ChatGPT 会员账号登录 Codex。',
  claude: '请在 Claude CLI 里完成登录（claude 后输入 /login）。',
  gemini: '请在 Gemini CLI 里完成登录（首次启动会打开浏览器）。',
}

const resolveCodexHome = (options: InspectProviderLoginOptions) =>
  options.codexHome?.trim() || process.env.CODEX_HOME?.trim() || path.join(os.homedir(), '.codex')

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

export const inspectProviderLogin = async (
  provider: Provider,
  options: InspectProviderLoginOptions = {},
): Promise<ProviderLoginState> => {
  const checkedAt = options.now?.() ?? new Date().toISOString()
  const base = { provider, checkedAt }

  if (provider !== 'codex') {
    return {
      ...base,
      supported: false,
      loggedIn: false,
      mode: 'none',
      message: loginHints[provider],
    }
  }

  let raw: string
  try {
    raw = await readFile(path.join(resolveCodexHome(options), 'auth.json'), 'utf8')
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (code === 'ENOENT') {
      return { ...base, supported: true, loggedIn: false, mode: 'none', message: '还没登录过 ChatGPT 账号。' }
    }
    return {
      ...base,
      supported: true,
      loggedIn: false,
      mode: 'unknown',
      message: `读取 Codex 登录状态失败：${(error as Error).message}`,
    }
  }

  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return {
      ...base,
      supported: true,
      loggedIn: false,
      mode: 'unknown',
      message: 'Codex 的 auth.json 无法解析，可能在写入中断或格式已变。',
    }
  }

  if (!isRecord(parsed)) {
    return {
      ...base,
      supported: true,
      loggedIn: false,
      mode: 'unknown',
      message: 'Codex 的 auth.json 格式不认识。',
    }
  }

  const tokens = parsed.tokens
  const authMode = typeof parsed.auth_mode === 'string' ? parsed.auth_mode : ''
  const hasChatgptTokens = isRecord(tokens) && Object.keys(tokens).length > 0

  if (authMode === 'chatgpt' || hasChatgptTokens) {
    return {
      ...base,
      supported: true,
      loggedIn: true,
      mode: 'chatgpt',
      message: loginHints.codex,
    }
  }

  if (authMode === 'apikey' || typeof parsed.OPENAI_API_KEY === 'string') {
    return {
      ...base,
      supported: true,
      loggedIn: false,
      mode: 'api-key',
      message: '当前用的是 API key，不是 ChatGPT 会员账号。',
    }
  }

  return {
    ...base,
    supported: true,
    loggedIn: false,
    mode: 'unknown',
    message: 'Codex 的登录状态无法识别。',
  }
}

// 与 cli-login 运行时同口径：登录进程不能继承中转站的 key，否则 codex 会拿它打官方接口。
const buildLoginEnv = () => {
  const env = { ...process.env }
  delete env.OPENAI_API_KEY
  delete env.OPENAI_BASE_URL
  return env
}

export class ProviderLoginManager {
  private child: ChildProcess | null = null

  private runs = new Map<Provider, ProviderLoginRun>()

  getRun(provider: Provider): ProviderLoginRun {
    return this.runs.get(provider) ?? { state: 'idle' }
  }

  async start(provider: Provider): Promise<ProviderLoginRun> {
    if (provider !== 'codex') {
      const run: ProviderLoginRun = {
        state: 'unsupported',
        message: loginHints[provider],
        finishedAt: new Date().toISOString(),
      }
      this.runs.set(provider, run)
      return run
    }

    const current = this.getRun(provider)
    if (current.state === 'running') {
      return current
    }

    const startedAt = new Date().toISOString()
    this.runs.set(provider, { state: 'running', startedAt })

    const finish = (patch: ProviderLoginRun) => {
      this.child = null
      this.runs.set(provider, { ...this.getRun(provider), ...patch, finishedAt: new Date().toISOString() })
    }

    try {
      // providers.ts 体积大且依赖多，测试只测纯函数，运行时再取命令解析。
      const { resolveCommand } = await import('./providers.js')
      const command = await resolveCommand(provider)
      if (!command) {
        finish({ state: 'error', message: '没找到 codex 命令，先在环境里把它装好。' })
        return this.getRun(provider)
      }

      const launch = await resolveProviderCommandLaunch({ command, args: ['login'] })
      const child = spawn(launch.command, launch.args, {
        env: buildLoginEnv(),
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      })
      this.child = child

      const captureUrl = (chunk: Buffer | string) => {
        const url = parseProviderLoginUrl(chunk.toString())
        if (url) {
          this.runs.set(provider, { ...this.getRun(provider), url })
        }
      }

      child.stdout?.on('data', captureUrl)
      child.stderr?.on('data', captureUrl)

      child.on('error', (error) => {
        finish({ state: 'error', message: `启动 codex login 失败：${error.message}` })
      })

      child.on('close', (code) => {
        if (code === 0) {
          finish({ state: 'success', message: '已登录 ChatGPT 账号。' })
          return
        }
        finish({ state: 'error', message: `登录没有完成（退出码 ${code ?? 'unknown'}）。` })
      })
    } catch (error) {
      finish({ state: 'error', message: `启动 codex login 失败：${(error as Error).message}` })
    }

    return this.getRun(provider)
  }

  dispose() {
    this.child?.kill()
    this.child = null
  }
}

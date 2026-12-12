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

// 只认授权页：codex 报错里也会打印 auth.openai.com 的 API 端点，按 host 匹配会把它当登录地址。
const codexLoginUrlPattern = /https:\/\/auth\.openai\.com\/(?:oauth\/)?authorize[^\s"'<>)\]]*/i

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

  // auth_mode 显式时以它为准：切回 API key 后 tokens 常留着上次登录的残留，
  // 先看 tokens 会把「正在用 API key」误报成「已登录会员账号」。
  if (authMode === 'chatgpt') {
    return {
      ...base,
      supported: true,
      loggedIn: true,
      mode: 'chatgpt',
      message: loginHints.codex,
    }
  }

  if (authMode === 'apikey') {
    return {
      ...base,
      supported: true,
      loggedIn: false,
      mode: 'api-key',
      message: '当前用的是 API key，不是 ChatGPT 会员账号。',
    }
  }

  if (hasChatgptTokens) {
    return {
      ...base,
      supported: true,
      loggedIn: true,
      mode: 'chatgpt',
      message: loginHints.codex,
    }
  }

  if (typeof parsed.OPENAI_API_KEY === 'string') {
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

// 前端 3 分钟放弃等待；后端同一时长判过期，重试才能真正拉起新进程，
// 否则 running 会永久卡住（只有重启应用能恢复）。
export const LOGIN_RUN_TTL_MS = 3 * 60_000

export const isStaleLoginRun = (
  run: ProviderLoginRun,
  now: number,
  ttlMs = LOGIN_RUN_TTL_MS,
): boolean => {
  if (run.state !== 'running' || !run.startedAt) {
    return false
  }
  const started = Date.parse(run.startedAt)
  return Number.isFinite(started) && now - started > ttlMs
}

export class ProviderLoginManager {
  private child: ChildProcess | null = null

  private runs = new Map<Provider, ProviderLoginRun>()

  getRun(provider: Provider): ProviderLoginRun {
    const run = this.runs.get(provider) ?? { state: 'idle' }
    if (!isStaleLoginRun(run, Date.now())) {
      return run
    }
    this.killChild()
    const expired: ProviderLoginRun = {
      state: 'error',
      message: '登录超时，请重新发起。',
      url: run.url,
      startedAt: run.startedAt,
      finishedAt: new Date().toISOString(),
    }
    this.runs.set(provider, expired)
    return expired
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

    // getRun 会把过期仍 running 的 run 判杀并转成 error，这里拿到后就能重开。
    const current = this.getRun(provider)
    if (current.state === 'running') {
      return current
    }

    const startedAt = new Date().toISOString()
    this.runs.set(provider, { state: 'running', startedAt })

    // error 与 close 可能先后到（spawn 失败时 error 先于 close），只认第一次结果，
    // 否则真实原因会被「退出码 unknown」覆盖。非 0 退出时带上 CLI 最后一行输出。
    let settled = false
    let lastOutput = ''
    const finish = (patch: ProviderLoginRun) => {
      if (settled) {
        return
      }
      settled = true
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
        const text = chunk.toString()
        const lines = text
          .split(/\r?\n/)
          .map((line) => line.trim())
          .filter(Boolean)
        if (lines.length > 0) {
          lastOutput = lines[lines.length - 1]!.slice(0, 300)
        }
        const url = parseProviderLoginUrl(text)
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
        const detail = lastOutput ? `：${lastOutput}` : ''
        finish({ state: 'error', message: `登录没有完成（退出码 ${code ?? 'unknown'}）${detail}` })
      })
    } catch (error) {
      finish({ state: 'error', message: `启动 codex login 失败：${(error as Error).message}` })
    }

    return this.getRun(provider)
  }

  // codex.js 只是包装层，真正的 codex.exe 是它的子进程；Windows 上只 kill 包装层会留下
  // 仍然占着 1455 回调端口的孙进程，下次登录直接失败。用 taskkill /T 杀整棵树。
  private killChild() {
    const child = this.child
    this.child = null
    if (!child || child.exitCode !== null) {
      return
    }
    if (process.platform === 'win32' && child.pid) {
      try {
        spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], {
          windowsHide: true,
          stdio: 'ignore',
        })
        return
      } catch {
        // taskkill 不可用时退回普通 kill。
      }
    }
    child.kill()
  }

  dispose() {
    this.killChild()
  }
}

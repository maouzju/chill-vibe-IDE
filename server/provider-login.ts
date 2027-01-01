import { spawn, type ChildProcess } from 'node:child_process'
import { accountHome, useAccountHome } from './codex-accounts.js'
import { mkdir, readFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { createInterface } from 'node:readline'
import { stripVTControlCharacters } from 'node:util'

import { providerSchema, type Provider, type ProviderLoginRun, type ProviderLoginState } from '../shared/schema.js'
import { resolveProviderCommandLaunch } from './provider-command-launch.js'

type InspectProviderLoginOptions = {
  codexHome?: string
  claudeHome?: string
  geminiHome?: string
  now?: () => string
}

const authorizationPages: Record<Provider, RegExp> = {
  codex: /https:\/\/auth\.openai\.com\/(?:oauth\/)?authorize\?[^\s"'<>)\]]+/i,
  claude: /https:\/\/(?:claude\.ai|claude\.com|platform\.claude\.com|console\.anthropic\.com)\/oauth\/authorize\?[^\s"'<>)\]]+/i,
  gemini: /https:\/\/accounts\.google\.com\/o\/oauth2\/(?:v2\/)?auth\?[^\s"'<>)\]]+/i,
}

export const parseProviderLoginUrl = (text: string, provider: Provider = 'codex'): string | null =>
  stripVTControlCharacters(text).match(authorizationPages[provider])?.[0] ?? null

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const present = (value: unknown) => typeof value === 'string' && Boolean(value.trim())

const loginMode = (provider: Provider, data: unknown): ProviderLoginState['mode'] => {
  if (!isRecord(data)) return 'unknown'
  if (provider === 'claude') {
    const oauth = data.claudeAiOauth
    return isRecord(oauth) && (present(oauth.accessToken) || present(oauth.refreshToken)) ? 'oauth' : 'none'
  }
  if (provider === 'gemini') {
    return present(data.access_token) || present(data.refresh_token) ? 'oauth' : 'none'
  }
  // Switching to a key can leave stale tokens in auth.json. An explicit method wins.
  if (data.auth_mode === 'apikey') return 'api-key'
  const tokens = data.tokens
  if (isRecord(tokens) && [tokens.access_token, tokens.refresh_token, tokens.id_token].some(present)) return 'chatgpt'
  return present(data.OPENAI_API_KEY) ? 'api-key' : 'unknown'
}

// Display only. Never treat unverified token claims as proof of identity or send a token to the renderer.
function maskedHint(data: unknown) {
  if (!isRecord(data) || !isRecord(data.tokens) || typeof data.tokens.id_token !== 'string') return
  try {
    const payload = data.tokens.id_token.split('.')[1]
    if (!payload) return
    const value = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'))
    if (typeof value?.email !== 'string' || !/^[^@\s]{1,64}@[a-zA-Z0-9.-]{1,180}$/.test(value.email)) return
    const [name, domain] = value.email.split('@')
    return name.slice(0, Math.min(2, name.length - 1)) + '***@' + domain
  } catch { return undefined }
}

export const inspectProviderLogin = async (
  provider: Provider,
  options: InspectProviderLoginOptions = {},
): Promise<ProviderLoginState> => {
  providerSchema.parse(provider)
  const home = os.homedir()
  const files = {
    codex: path.join(options.codexHome || process.env.CODEX_HOME?.trim() || path.join(home, '.codex'), 'auth.json'),
    claude: path.join(options.claudeHome || process.env.CLAUDE_CONFIG_DIR?.trim() || path.join(home, '.claude'), '.credentials.json'),
    gemini: path.join(options.geminiHome || path.join(process.env.GEMINI_CLI_HOME?.trim() || home, '.gemini'), 'oauth_creds.json'),
  }
  let accountHint: string | undefined
  let mode: ProviderLoginState['mode']
  try {
    const data: unknown = JSON.parse(await readFile(files[provider], 'utf8'))
    mode = loginMode(provider, data)
    if (mode === 'chatgpt') accountHint = maskedHint(data)
  } catch (error) {
    mode = (error as NodeJS.ErrnoException).code === 'ENOENT' ? 'none' : 'unknown'
  }
  const loggedIn = mode === 'chatgpt' || mode === 'oauth'
  return {
    provider, supported: true, loggedIn, mode,
    ...(accountHint ? { accountHint } : {}),
    message: loggedIn ? '已登录' : mode === 'api-key' ? '正在使用 API key' : mode === 'none' ? '未登录' : '无法读取登录状态',
    checkedAt: options.now?.() ?? new Date().toISOString(),
  }
}

export const LOGIN_RUN_TTL_MS = 3 * 60_000

export const isStaleLoginRun = (run: ProviderLoginRun, now: number, ttlMs = LOGIN_RUN_TTL_MS) =>
  run.state === 'running' && Boolean(run.startedAt) && now - Date.parse(run.startedAt!) >= ttlMs

type LoginLaunch = { command: string; args: string[]; env?: NodeJS.ProcessEnv }
const resolveLoginLaunch = async (provider: Provider, accountId?: string): Promise<LoginLaunch | null> => {
  const { resolveCommand, resolveCliLoginRuntime } = await import('./providers.js')
  const command = await resolveCommand(provider)
  if (!command) return null
  const { args, env, claudeSettingsEnv } = resolveCliLoginRuntime(provider, process.env)
  if (provider === 'claude') {
    args.push('--settings', JSON.stringify({ env: claudeSettingsEnv }), 'auth', 'login', '--claudeai')
  } else if (provider === 'codex') {
    const home = accountHome(provider, accountId)
    if (home) {
      await mkdir(home, { recursive: true, mode: 0o700 })
      useAccountHome({ env, args }, home)
    }
    args.push('login')
  } else {
    // 在 ACP 协商之前强制 OAuth 会让部分 CLI 先弹手动验证码、把 initialize 当验证码读走。
    // 已有凭据时保留 override：否则 ACP 从其它方式切换时会主动清除旧的 Google 登录。
    if (!(await inspectProviderLogin(provider)).loggedIn) delete env.GEMINI_CLI_AUTH_OVERRIDE
    args.push('--acp')
  }
  return { ...await resolveProviderCommandLaunch({ command, args }), env }
}

type Attempt = {
  accountId?: string
  run: ProviderLoginRun
  child?: ChildProcess
  timer?: ReturnType<typeof setTimeout>
}

const stopChild = (child?: ChildProcess) => {
  if (!child || child.exitCode !== null || child.signalCode !== null) return
  // Windows npm shims leave the callback port occupied if only the parent exits.
  if (process.platform === 'win32' && child.pid) {
    spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], {
      windowsHide: true, stdio: 'ignore',
    }).on('error', () => child.kill())
  } else {
    child.kill()
  }
}

export class ProviderLoginManager {
  private attempts = new Map<Provider, Attempt>()
  private lastStart = 0

  private readonly launch: typeof resolveLoginLaunch

  constructor(launch = resolveLoginLaunch) {
    this.launch = launch
  }

  private settle(provider: Provider, attempt: Attempt, result: ProviderLoginRun) {
    if (this.attempts.get(provider) !== attempt || attempt.run.state !== 'running') return
    clearTimeout(attempt.timer)
    attempt.run = { startedAt: attempt.run.startedAt, finishedAt: new Date().toISOString(), ...result }
    stopChild(attempt.child)
    attempt.child = undefined
  }

  getRun(provider: Provider, accountId?: string): ProviderLoginRun {
    const attempt = this.attempts.get(provider)
    if (!attempt || attempt.accountId !== accountId) return { state: 'idle' }
    if (isStaleLoginRun(attempt.run, Date.now())) this.settle(provider, attempt, { state: 'error', reason: 'timeout' })
    return attempt.run
  }

  cancel(provider: Provider, startedAt: string, accountId?: string): ProviderLoginRun {
    const attempt = this.attempts.get(provider)
    if (attempt && attempt.accountId === accountId && startedAt === attempt.run.startedAt) this.settle(provider, attempt, { state: 'idle' })
    return this.getRun(provider, accountId)
  }

  async start(provider: Provider, accountId?: string): Promise<ProviderLoginRun> {
    providerSchema.parse(provider)
    accountHome(provider, accountId)
    const existing = this.attempts.get(provider)
    const current = this.getRun(provider, existing?.accountId)
    // Codex owns one localhost callback port. A different slot cannot attach to that OAuth response.
    if (current.state === 'running') return existing?.accountId === accountId ? current : { state: 'error', reason: 'failed' }

    this.lastStart = Math.max(Date.now(), this.lastStart + 1)
    const startedAt = new Date(this.lastStart).toISOString()
    const attempt: Attempt = { accountId, run: { state: 'running', startedAt } }
    this.attempts.set(provider, attempt)
    const finish = (result: ProviderLoginRun) => this.settle(provider, attempt, result)
    const fail = () => finish({ state: 'error', reason: 'failed' })
    attempt.timer = setTimeout(() => finish({ state: 'error', reason: 'timeout' }), LOGIN_RUN_TTL_MS)
    attempt.timer.unref()

    try {
      const launch = await this.launch(provider, accountId)
      if (attempt.run.state !== 'running') return attempt.run
      if (!launch) {
        finish({ state: 'error', reason: 'missing' })
        return attempt.run
      }
      const acp = provider === 'gemini'
      const child = spawn(launch.command, launch.args, {
        cwd: os.homedir(), env: launch.env, windowsHide: true,
        stdio: [acp ? 'pipe' : 'ignore', 'pipe', 'pipe'],
      })
      attempt.child = child
      child.once('error', fail)
      child.stdin?.on('error', fail)
      const capture = (line: string) => {
        if (attempt.run.state !== 'running') return
        const url = parseProviderLoginUrl(line, provider)
        if (url) attempt.run = { ...attempt.run, url }
      }
      createInterface({ input: child.stderr! }).on('line', capture)
      const output = createInterface({ input: child.stdout! })
      if (acp) {
        const send = (id: number, method: string, params: object) =>
          child.stdin!.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n')
        let authenticating = false
        output.on('line', (line) => {
          if (attempt.run.state !== 'running') return
          capture(line)
          let reply: unknown
          try { reply = JSON.parse(line) } catch { return }
          if (!isRecord(reply) || reply.jsonrpc !== '2.0' || reply.id !== (authenticating ? 2 : 1)) return
          if (reply.error || !('result' in reply)) return fail()
          if (authenticating) return finish({ state: 'success' })
          const methods = isRecord(reply.result) && reply.result.authMethods
          if (!Array.isArray(methods) || !methods.some(m => isRecord(m) && m.id === 'oauth-personal')) {
            return finish({ state: 'unsupported', reason: 'unsupported' })
          }
          authenticating = true
          send(2, 'authenticate', { methodId: 'oauth-personal' })
        })
        send(1, 'initialize', { protocolVersion: 1, clientCapabilities: {} })
      } else {
        output.on('line', capture)
      }
      child.once('close', (code) => {
        if (attempt.run.state !== 'running') return
        if (acp || code !== 0) return fail()
        finish({ state: 'success' })
      })
    } catch {
      fail()
    }
    return attempt.run
  }

  dispose() {
    for (const [provider, attempt] of this.attempts) this.settle(provider, attempt, { state: 'idle' })
    this.attempts.clear()
  }
}

import { spawn, type ChildProcess } from 'node:child_process'
import { accountHome, useAccountHome } from './provider-accounts.js'
import { readCachedCliVersion } from './cli-compat-manager.js'
import { shouldUseGeminiHomeOverlayForVersion } from './gemini-home-overlay.js'
import { lstat, mkdir, readFile, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { createInterface } from 'node:readline'
import { stripVTControlCharacters } from 'node:util'

import { clearAccountSchema, type ClearAccountResult, providerSchema, type Provider, type ProviderLoginRun, type ProviderLoginState } from '../shared/schema.js'
import { resolveProviderCommandLaunch } from './provider-command-launch.js'

type InspectProviderLoginOptions = {
  accountId?: string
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
function maskEmail(email: unknown) {
  if (typeof email !== 'string' || !/^[^@\s]{1,64}@[a-zA-Z0-9.-]{1,180}$/.test(email)) return
  const [name, domain] = email.split('@')
  return name.slice(0, Math.min(2, name.length - 1)) + '***@' + domain
}

async function localAccountHint(provider: 'claude' | 'gemini', dir: string) {
  try {
    const file = provider === 'claude' ? '.claude.json' : 'google_accounts.json'
    const data = JSON.parse(await readFile(path.join(dir, file), 'utf8'))
    return maskEmail(provider === 'claude' ? data?.oauthAccount?.emailAddress : data?.active)
  } catch { return undefined }
}

function maskedHint(data: unknown) {
  if (!isRecord(data) || !isRecord(data.tokens) || typeof data.tokens.id_token !== 'string') return
  try {
    const payload = data.tokens.id_token.split('.')[1]
    if (!payload) return
    const value = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'))
    return maskEmail(value?.email)
  } catch { return undefined }
}

export const inspectProviderLogin = async (
  provider: Provider,
  options: InspectProviderLoginOptions = {},
): Promise<ProviderLoginState> => {
  providerSchema.parse(provider)
  const isolated = accountHome(provider, options.accountId)
  const home = os.homedir()
  const files = {
    codex: path.join(isolated || options.codexHome || process.env.CODEX_HOME?.trim() || path.join(home, '.codex'), 'auth.json'),
    claude: path.join(isolated || options.claudeHome || process.env.CLAUDE_CONFIG_DIR?.trim() || path.join(home, '.claude'), '.credentials.json'),
    gemini: path.join(options.geminiHome || path.join(isolated || process.env.GEMINI_CLI_HOME?.trim() || home, '.gemini'), 'oauth_creds.json'),
  }
  let accountHint: string | undefined
  let mode: ProviderLoginState['mode']
  try {
    const data: unknown = JSON.parse(await readFile(files[provider], 'utf8'))
    mode = loginMode(provider, data)
    if (mode === 'chatgpt') accountHint = maskedHint(data)
    if (mode === 'oauth' && provider !== 'codex') accountHint = await localAccountHint(provider, path.dirname(files[provider]))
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

type LoginLaunch = { cwd?: string; command: string; args: string[]; env?: NodeJS.ProcessEnv }
const resolveLoginLaunch = async (provider: Provider, accountId?: string): Promise<LoginLaunch | 'unsupported' | null> => {
  const { resolveCommand, resolveCliLoginRuntime } = await import('./providers.js')
  const command = await resolveCommand(provider)
  if (!command) return null
  // Old Gemini CLIs ignore GEMINI_CLI_HOME and would overwrite the machine login.
  if (accountId && provider === 'gemini' && !shouldUseGeminiHomeOverlayForVersion(await readCachedCliVersion(command))) {
    return 'unsupported'
  }
  const { args, env, claudeSettingsEnv } = resolveCliLoginRuntime(provider, process.env)
  const home = accountHome(provider, accountId)
  if (home) {
    await mkdir(home, { recursive: true, mode: 0o700 })
    useAccountHome(provider, { env, args }, home)
  }
  if (provider === 'claude') {
    args.push('--settings', JSON.stringify({ env: claudeSettingsEnv }), 'auth', 'login', '--claudeai')
  } else if (provider === 'codex') {
    args.push('login')
  } else {
    // 在 ACP 协商之前强制 OAuth 会让部分 CLI 先弹手动验证码、把 initialize 当验证码读走。
    // 已有凭据时保留 override：否则 ACP 从其它方式切换时会主动清除旧的 Google 登录。
    if (!(await inspectProviderLogin(provider, { accountId })).loggedIn) delete env.GEMINI_CLI_AUTH_OVERRIDE
    args.push('--acp')
  }
  return { ...await resolveProviderCommandLaunch({ command, args }), env, cwd: home }
}

type Attempt = {
  accountId?: string
  run: ProviderLoginRun
  child?: ChildProcess
  timer?: ReturnType<typeof setTimeout>
}

const stopChild = (child?: ChildProcess) => {
  if (!child?.pid || child.exitCode !== null || child.signalCode !== null) return
  // Windows npm shims leave the callback port occupied if only the parent exits.
  if (process.platform === 'win32' && child.pid) {
    spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], {
      windowsHide: true, stdio: 'ignore',
    }).on('error', () => child.kill())
  } else {
    child.kill()
  }
}

const clearing = new Set<string>()
export const isAccountClearing = (id: string) => clearing.has(id)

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

  async clearAccount(
    provider: Provider, accountId: string,
    release: (home: string) => boolean | Promise<boolean>,
  ): Promise<ClearAccountResult> {
    if (!clearAccountSchema.safeParse({ provider, accountId }).success) return 'failed'
    const home = accountHome(provider, accountId)
    if (!home) return 'failed'
    if (clearing.has(accountId) || this.getRun(provider, accountId).state === 'running') return 'busy'
    clearing.add(accountId)
    try {
      if (!await release(home)) return 'busy'
      // A valid slot ID still must not allow a provider directory junction to redirect deletion.
      for (const dir of [path.dirname(home), home]) {
        const info = await lstat(dir).catch((error: NodeJS.ErrnoException) => {
          if (error.code !== 'ENOENT') throw error
        })
        if (info && (!info.isDirectory() || info.isSymbolicLink())) return 'failed'
      }
      await rm(home, { recursive: true, force: true, maxRetries: 3 })
      if (this.attempts.get(provider)?.accountId === accountId) this.attempts.delete(provider)
      return 'cleared'
    } catch {
      return 'failed'
    } finally {
      clearing.delete(accountId)
    }
  }

  async start(provider: Provider, accountId?: string): Promise<ProviderLoginRun> {
    providerSchema.parse(provider)
    accountHome(provider, accountId)
    if (accountId && clearing.has(accountId)) return { state: 'error', reason: 'failed' }
    const existing = this.attempts.get(provider)
    const current = this.getRun(provider, existing?.accountId)
    // Each provider owns its login callback. A different slot cannot attach to that OAuth response.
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
      if (launch === 'unsupported') {
        finish({ state:'error', reason:'unsupported' })
        return attempt.run
      }
      if (!launch) {
        finish({ state: 'error', reason: 'missing' })
        return attempt.run
      }
      const acp = provider === 'gemini'
      const child = spawn(launch.command, launch.args, {
        cwd: launch.cwd ?? os.homedir(), env: launch.env, windowsHide: true,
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

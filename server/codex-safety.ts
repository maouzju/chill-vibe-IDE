import crypto from 'node:crypto'
import { chmod, mkdir, readFile, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import type { AppLanguage, ChatRequest } from '../shared/schema.js'
import { getAppDataDir } from './app-paths.js'
import { pruneStaleCodexAgentHomes } from './codex-agent-home-prune.js'

const safetyHookMatcher = 'Bash|apply_patch|Edit|Write|NotebookEdit'
const safetyHookTimeoutSec = 5
const guardScriptPath = fileURLToPath(new URL('./codex-destructive-command-guard.js', import.meta.url))
const safetyEnvironmentKeys = [
  'CHILL_VIBE_PROTECTED_HOME',
  'CHILL_VIBE_PROTECTED_WORKSPACE',
  'CHILL_VIBE_PROTECTED_CODEX_HOME',
  'CHILL_VIBE_PROTECTED_APP_DATA',
  'CHILL_VIBE_DESTRUCTIVE_COMMAND_PROTECTION_ENABLED',
  'CHILL_VIBE_OUTSIDE_WORKSPACE_WRITE_ENABLED',
  'CHILL_VIBE_ATTACK_PATTERN_PROTECTION_ENABLED',
  'CHILL_VIBE_MEMORY_BUDGET_ENABLED',
  'CHILL_VIBE_MEMORY_BUDGET_MIN_FREE_GB',
  'CHILL_VIBE_MEMORY_BUDGET_MIN_COMMIT_GB',
  'CHILL_VIBE_MEMORY_BUDGET_MAX_CPU_PERCENT',
  'CHILL_VIBE_MEMORY_BUDGET_MAX_HEAVY_PROCESSES',
  'CHILL_VIBE_CODEX_GUARD_EXECUTABLE',
  'CHILL_VIBE_CODEX_GUARD_SCRIPT',
  'CHILL_VIBE_CODEX_SAFETY_HOOK_COMMAND',
] as const

export type PreparedCodexSafetyRuntime = {
  args: string[]
  env: NodeJS.ProcessEnv
  hookCommand?: string
}

export type PreparedDestructiveCommandGuardRuntime = {
  env: NodeJS.ProcessEnv
  hookCommand?: string
}

const formatTomlString = (value: string) => JSON.stringify(value)

const normalizeHookCommand = (value: string) =>
  value.trim().replace(/^(["'])(.*)\1$/, '$2').replace(/[\\/]+/g, path.sep).toLowerCase()

const resolveOriginalHome = (env: NodeJS.ProcessEnv) =>
  env.CHILL_VIBE_PROTECTED_HOME?.trim() ||
  env.USERPROFILE?.trim() ||
  env.HOME?.trim() ||
  os.homedir()

const resolveOriginalCodexHome = (env: NodeJS.ProcessEnv, originalHome: string) =>
  env.CODEX_HOME?.trim() || path.join(originalHome, '.codex')

const buildRuntimeKey = (request: ChatRequest) =>
  crypto
    .createHash('sha256')
    .update(`${request.cardId?.trim() ?? ''}\0${path.resolve(request.workspacePath)}`)
    .digest('hex')
    .slice(0, 20)

const writeLauncherIfNeeded = async (launcherPath: string, content: string) => {
  const current = await readFile(launcherPath, 'utf8').catch(() => null)
  if (current === content) {
    return
  }

  try {
    await writeFile(launcherPath, content, { encoding: 'utf8', flag: 'wx' })
  } catch {
    const afterConcurrentWrite = await readFile(launcherPath, 'utf8').catch(() => null)
    if (afterConcurrentWrite !== content) {
      await writeFile(launcherPath, content, 'utf8')
    }
  }
}

const writeSafetyLauncher = async (launcherPath: string) => {
  if (process.platform === 'win32') {
    const content = [
      '@echo off',
      'setlocal',
      'if not defined CHILL_VIBE_CODEX_GUARD_EXECUTABLE exit /b 2',
      'if not defined CHILL_VIBE_CODEX_GUARD_SCRIPT exit /b 2',
      'set "ELECTRON_RUN_AS_NODE=1"',
      '"%CHILL_VIBE_CODEX_GUARD_EXECUTABLE%" "%CHILL_VIBE_CODEX_GUARD_SCRIPT%"',
      'exit /b %ERRORLEVEL%',
      '',
    ].join('\r\n')
    await writeLauncherIfNeeded(launcherPath, content)
    return
  }

  const content = [
    '#!/bin/sh',
    '[ -n "$CHILL_VIBE_CODEX_GUARD_EXECUTABLE" ] || exit 2',
    '[ -n "$CHILL_VIBE_CODEX_GUARD_SCRIPT" ] || exit 2',
    'export ELECTRON_RUN_AS_NODE=1',
    'exec "$CHILL_VIBE_CODEX_GUARD_EXECUTABLE" "$CHILL_VIBE_CODEX_GUARD_SCRIPT"',
    '',
  ].join('\n')
  await writeLauncherIfNeeded(launcherPath, content)
  await chmod(launcherPath, 0o700)
}

const buildSafetyHookConfig = (hookCommand: string) => [
  '-c',
  [
    'hooks.PreToolUse=[{',
    `matcher=${formatTomlString(safetyHookMatcher)},`,
    'hooks=[{',
    'type="command",',
    `command=${formatTomlString(hookCommand)},`,
    `command_windows=${formatTomlString(hookCommand)},`,
    `timeout=${safetyHookTimeoutSec},`,
    'statusMessage="Chill Vibe safety check"',
    '}]',
    '}]',
  ].join(' '),
]

export const prepareDestructiveCommandGuardRuntime = async (
  request: ChatRequest,
  baseEnv: NodeJS.ProcessEnv,
  options?: {
    originalHome?: string
    originalCodexHome?: string
  },
): Promise<PreparedDestructiveCommandGuardRuntime> => {
  const env = { ...baseEnv }

  for (const key of safetyEnvironmentKeys) {
    delete env[key]
  }

  const destructiveCommandProtectionEnabled =
    request.codexDestructiveCommandProtectionEnabled === true
  const outsideWorkspaceWriteEnabled = request.agentOutsideWorkspaceWriteEnabled !== false

  // 疑似攻击形状检测：默认关闭，与上面两项相互独立 —— 用户可能既不想拦常规
  // 高风险命令，又想单独开这一项（2026-09-17 玩家要求默认关闭）。
  const attackPatternProtectionEnabled = request.attackPatternProtectionEnabled === true

  // AI 内存预算（docs/specs/agent-memory-budget）：与上面三项独立，单独开着也要注入同一个钩子。
  const memoryBudget = request.memoryBudget

  if (
    outsideWorkspaceWriteEnabled &&
    !destructiveCommandProtectionEnabled &&
    !attackPatternProtectionEnabled &&
    !memoryBudget
  ) {
    return { env }
  }

  const appDataDir = getAppDataDir()
  const originalHome = options?.originalHome ?? resolveOriginalHome(baseEnv)
  const originalCodexHome =
    options?.originalCodexHome ?? resolveOriginalCodexHome(baseEnv, originalHome)
  const safetyDir = path.join(appDataDir, 'codex-safety')
  await mkdir(safetyDir, { recursive: true })
  const launcherPath = path.join(
    safetyDir,
    process.platform === 'win32' ? 'pre-tool-use-guard.cmd' : 'pre-tool-use-guard.sh',
  )
  await writeSafetyLauncher(launcherPath)

  env.CHILL_VIBE_PROTECTED_HOME = originalHome
  env.CHILL_VIBE_PROTECTED_WORKSPACE = path.resolve(request.workspacePath)
  env.CHILL_VIBE_PROTECTED_CODEX_HOME = originalCodexHome
  env.CHILL_VIBE_PROTECTED_APP_DATA = appDataDir
  env.CHILL_VIBE_DESTRUCTIVE_COMMAND_PROTECTION_ENABLED =
    destructiveCommandProtectionEnabled ? '1' : '0'
  env.CHILL_VIBE_OUTSIDE_WORKSPACE_WRITE_ENABLED = outsideWorkspaceWriteEnabled ? '1' : '0'
  env.CHILL_VIBE_ATTACK_PATTERN_PROTECTION_ENABLED = attackPatternProtectionEnabled ? '1' : '0'
  if (memoryBudget) {
    // 阈值只走环境变量：钩子命令文本必须所有卡一致，否则 Codex 信任哈希互相打架（pitfall #206）。
    env.CHILL_VIBE_MEMORY_BUDGET_ENABLED = '1'
    env.CHILL_VIBE_MEMORY_BUDGET_MIN_FREE_GB = String(memoryBudget.minFreeGb)
    env.CHILL_VIBE_MEMORY_BUDGET_MIN_COMMIT_GB = String(memoryBudget.minCommitGb)
    if (typeof memoryBudget.maxCpuPercent === 'number') {
      env.CHILL_VIBE_MEMORY_BUDGET_MAX_CPU_PERCENT = String(memoryBudget.maxCpuPercent)
    }
  }
  env.CHILL_VIBE_CODEX_GUARD_EXECUTABLE = process.execPath
  env.CHILL_VIBE_CODEX_GUARD_SCRIPT = guardScriptPath

  const hookCommand = process.platform === 'win32'
    // 根因：PowerShell 把 U+2018~U+201B 弯引号也当单引号定界符，只加倍 ASCII ' 挡不住（2026-11-20 审查）。
    // 症状：守卫判拦截（exit 2），Claude / Gemini 照样执行危险命令（2026-11-20 实测）。
    // 根因：钩子都由 `powershell -Command` 执行，`& 'x.cmd'` 失败后 PowerShell 一律以 1 退出，
    //   而 Claude Code 与 Gemini CLI 只把 2 当阻断，1 是「警告后放行」。必须显式透传 $LASTEXITCODE。
    ? `& '${launcherPath.replace(/['‘’‚‛]/g, '$&$&')}'; exit $LASTEXITCODE`
    : `'${launcherPath.replace(/'/g, `'"'"'`)}'`
  env.CHILL_VIBE_CODEX_SAFETY_HOOK_COMMAND = hookCommand

  return { env, hookCommand }
}

// 节流：实测该根目录已有 1469 个子目录，每次启动 Codex 都全量 stat 一遍纯属浪费 IO
// （本次排查正是在追查主进程被 IO/IPC 拖住的窗口卡顿）。每小时一次足以阻止无界增长。
const agentHomePruneIntervalMs = 60 * 60 * 1000
let lastAgentHomePruneAtMs = 0

const scheduleCodexAgentHomePrune = (rootDir: string, activeRuntimeKey: string) => {
  const nowMs = Date.now()
  if (nowMs - lastAgentHomePruneAtMs < agentHomePruneIntervalMs) {
    return
  }

  lastAgentHomePruneAtMs = nowMs
  // 后台回收：本轮启动绝不等待清理，清理失败也不影响这次运行。
  void pruneStaleCodexAgentHomes({
    rootDir,
    nowMs,
    protectedKeys: [activeRuntimeKey],
  }).catch(() => undefined)
}

export const prepareCodexSafetyRuntime = async (
  request: ChatRequest,
  baseArgs: string[],
  baseEnv: NodeJS.ProcessEnv,
): Promise<PreparedCodexSafetyRuntime> => {
  const env = { ...baseEnv }
  const appDataDir = getAppDataDir()
  const originalHome = resolveOriginalHome(baseEnv)
  const originalCodexHome = resolveOriginalCodexHome(baseEnv, originalHome)
  const runtimeKey = buildRuntimeKey(request)

  if (request.codexIsolatedHomeEnabled === true) {
    const agentHomesRoot = path.join(appDataDir, 'codex-agent-homes')
    const isolatedHome = path.join(agentHomesRoot, runtimeKey)
    await mkdir(isolatedHome, { recursive: true })
    scheduleCodexAgentHomePrune(agentHomesRoot, runtimeKey)
    env.USERPROFILE = isolatedHome
    env.CODEX_HOME = originalCodexHome

    if (process.platform === 'win32') {
      // PowerShell derives its automatic $HOME from USERPROFILE. Keep an
      // existing HOME value so Git and other Unix-compatible Windows tools can
      // still find the user's global config; the command guard protects that
      // real path if a Bash-like command tries to delete $HOME directly.
      env.HOME = baseEnv.HOME ?? originalHome
      const parsed = path.win32.parse(isolatedHome)
      env.HOMEDRIVE = parsed.root.replace(/[\\/]+$/, '')
      env.HOMEPATH = isolatedHome.slice(parsed.root.length - 1)
    } else {
      env.HOME = isolatedHome
    }
  }

  const guardRuntime = await prepareDestructiveCommandGuardRuntime(request, env, {
    originalHome,
    originalCodexHome,
  })

  return {
    args: guardRuntime.hookCommand
      ? [...baseArgs, ...buildSafetyHookConfig(guardRuntime.hookCommand)]
      : [...baseArgs],
    env: guardRuntime.env,
    hookCommand: guardRuntime.hookCommand,
  }
}

// Gemini CLI 只认钩子写在 settings.json 里（没有 -c 之类的命令行注入）。用户/工作区 settings
// 都可能被 agent 自己改，所以写进优先级最高的 system 层：把 GEMINI_CLI_SYSTEM_SETTINGS_PATH
// 指到应用数据目录里的副本，原 system 设置原样合并进来，system-defaults 路径钉回原位
// （CLI 默认按 system 设置所在目录找 system-defaults.json，不钉会悄悄丢掉它）。
const geminiSafetyHookMatcher = '^(?:run_shell_command|write_file|replace)$'
const geminiSafetyHookTimeoutMs = safetyHookTimeoutSec * 1000

export const resolveGeminiSystemSettingsPath = (env: NodeJS.ProcessEnv) => {
  const fromEnv = env.GEMINI_CLI_SYSTEM_SETTINGS_PATH?.trim()
  if (fromEnv) return fromEnv
  if (process.platform === 'darwin') return '/Library/Application Support/GeminiCli/settings.json'
  if (process.platform === 'win32') return path.win32.join(env.ProgramData?.trim() || env.ALLUSERSPROFILE?.trim() || '', 'gemini-cli', 'settings.json')
  return '/etc/gemini-cli/settings.json'
}

export type PreparedGeminiSafetyRuntime = PreparedDestructiveCommandGuardRuntime

export const prepareGeminiSafetyRuntime = async (
  request: ChatRequest,
  baseEnv: NodeJS.ProcessEnv,
): Promise<PreparedGeminiSafetyRuntime> => {
  const guardRuntime = await prepareDestructiveCommandGuardRuntime(request, baseEnv)
  if (!guardRuntime.hookCommand) {
    return guardRuntime
  }

  const env = guardRuntime.env
  const hookCommand = guardRuntime.hookCommand
  const originalSettingsPath = resolveGeminiSystemSettingsPath(baseEnv)
  const originalDefaultsPath =
    baseEnv.GEMINI_CLI_SYSTEM_DEFAULTS_PATH?.trim() ||
    path.join(path.dirname(originalSettingsPath), 'system-defaults.json')

  let original: Record<string, unknown> = {}
  const raw = await readFile(originalSettingsPath, 'utf8').catch(() => null)
  if (raw !== null) {
    try {
      const parsed = JSON.parse(raw) as unknown
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        original = parsed as Record<string, unknown>
      }
    } catch {
      // 原 system 设置坏了 CLI 自己也读不了；只放我们的钩子，防护优先。
    }
  }

  const originalHooks =
    original.hooks && typeof original.hooks === 'object' && !Array.isArray(original.hooks)
      ? (original.hooks as Record<string, unknown>)
      : {}
  const originalBeforeTool = Array.isArray(originalHooks.BeforeTool) ? originalHooks.BeforeTool : []
  const originalDisabled = Array.isArray(originalHooks.disabled) ? originalHooks.disabled : []

  const originalTools =
    original.tools && typeof original.tools === 'object' && !Array.isArray(original.tools)
      ? (original.tools as Record<string, unknown>)
      : {}

  const merged = {
    ...original,
    // CLI 判据是 tools.enableHooks && hooks.enabled，用户层关掉任一个都会让钩子整体失效。
    tools: { ...originalTools, enableHooks: true },
    hooks: {
      ...originalHooks,
      enabled: true,
      // disabled 列表按命令名禁用钩子，且与用户层 UNION 合并；system 层只能保证自己不禁用我们。
      disabled: originalDisabled.filter((entry) => entry !== hookCommand),
      BeforeTool: [
        ...originalBeforeTool,
        {
          matcher: geminiSafetyHookMatcher,
          hooks: [
            {
              type: 'command',
              command: hookCommand,
              timeout: geminiSafetyHookTimeoutMs,
            },
          ],
        },
      ],
    },
  }

  // 内容只取决于原 system 设置和统一的 launcher 命令，所有卡共用一份，不按卡分目录免得无界增长。
  const settingsDir = path.join(getAppDataDir(), 'gemini-safety')
  await mkdir(settingsDir, { recursive: true })
  const settingsPath = path.join(settingsDir, 'system-settings.json')
  await writeLauncherIfNeeded(settingsPath, `${JSON.stringify(merged, null, 2)}\n`)

  env.GEMINI_CLI_SYSTEM_SETTINGS_PATH = settingsPath
  env.GEMINI_CLI_SYSTEM_DEFAULTS_PATH = originalDefaultsPath

  return { env, hookCommand }
}

type HookMetadata = {
  key: string
  eventName: string
  command: string
  source: string
  enabled: boolean
  currentHash: string
  trustStatus: string
}

const readHookMetadata = (
  result: unknown,
  expectedCommand: string,
): HookMetadata | null => {
  if (!result || typeof result !== 'object') {
    return null
  }
  const data = (result as { data?: unknown }).data
  if (!Array.isArray(data)) {
    return null
  }

  for (const entry of data) {
    const hooks = entry && typeof entry === 'object'
      ? (entry as { hooks?: unknown }).hooks
      : null
    if (!Array.isArray(hooks)) {
      continue
    }

    for (const rawHook of hooks) {
      if (!rawHook || typeof rawHook !== 'object') {
        continue
      }
      const hook = rawHook as Record<string, unknown>
      const metadata: HookMetadata = {
        key: typeof hook.key === 'string' ? hook.key : '',
        eventName: typeof hook.eventName === 'string' ? hook.eventName : '',
        command: typeof hook.command === 'string' ? hook.command : '',
        source: typeof hook.source === 'string' ? hook.source : '',
        enabled: hook.enabled === true,
        currentHash: typeof hook.currentHash === 'string' ? hook.currentHash : '',
        trustStatus: typeof hook.trustStatus === 'string' ? hook.trustStatus : '',
      }
      if (
        metadata.eventName.replace(/[^a-z]/gi, '').toLowerCase() === 'pretooluse' &&
        metadata.source.replace(/[^a-z]/gi, '').toLowerCase() === 'sessionflags' &&
        normalizeHookCommand(metadata.command) === normalizeHookCommand(expectedCommand)
      ) {
        return metadata
      }
    }
  }
  return null
}

const formatSafetySetupError = (language: AppLanguage, detail: string) =>
  language === 'en'
    ? `Codex Agent safety protection could not start safely: ${detail}. Update the local Codex CLI or adjust Agent Safety in Settings only if you accept the risk.`
    : `Codex Agent 安全防护无法安全启动：${detail}。请更新本地 Codex CLI；只有在明确接受风险时，才调整设置中的 Agent 安全选项。`

export const ensureCodexSafetyHookTrusted = async ({
  sendRequest,
  workspacePath,
  hookCommand,
  language,
}: {
  sendRequest: (method: string, params: Record<string, unknown>) => Promise<unknown>
  workspacePath: string
  hookCommand: string
  language: AppLanguage
}) => {
  const listHooks = () => sendRequest('hooks/list', { cwds: [workspacePath] })
  let hook = readHookMetadata(await listHooks(), hookCommand)
  if (!hook) {
    throw new Error(formatSafetySetupError(language, 'the Chill Vibe PreToolUse hook was not discovered'))
  }

  if (!hook.enabled) {
    throw new Error(formatSafetySetupError(language, 'the Chill Vibe PreToolUse hook is disabled'))
  }

  if (!['trusted', 'managed'].includes(hook.trustStatus.toLowerCase())) {
    if (!hook.key || !hook.currentHash) {
      throw new Error(formatSafetySetupError(language, 'the hook did not expose a trust key and hash'))
    }
    await sendRequest('config/batchWrite', {
      edits: [
        {
          keyPath: 'hooks.state',
          value: {
            [hook.key]: {
              trusted_hash: hook.currentHash,
            },
          },
          mergeStrategy: 'upsert',
        },
      ],
      filePath: null,
      expectedVersion: null,
      reloadUserConfig: true,
    })
    hook = readHookMetadata(await listHooks(), hookCommand)
  }

  if (!hook || !hook.enabled || !['trusted', 'managed'].includes(hook.trustStatus.toLowerCase())) {
    throw new Error(formatSafetySetupError(language, 'the hook trust verification did not persist'))
  }
}

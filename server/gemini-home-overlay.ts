import crypto from 'node:crypto'
import { copyFile, link, lstat, mkdir, readFile, stat, symlink, unlink, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { compareCliVersions } from '../shared/cli-compat.js'
import { getAppDataDir } from './app-paths.js'
import { resolveGeminiSystemSettingsPath } from './codex-safety.js'

// 症状（2026-12-03，gemini-cli 0.72.0 实测）：
//   1) 0.72.0 对 GEMINI_CLI_SYSTEM_SETTINGS_PATH 及其祖先目录做 Windows ACL 校验（只允许
//      Administrators/SYSTEM 写入），AppData 下的派生 system settings 会被整份跳过，导致安全钩子、
//      思考档位、内部模型改道、CLAUDE.md 读取、MCP 注入全部失效。
//   2) 0.72.0 把 hooks.enabled / hooks.disabled 迁到了 hooksConfig.enabled / hooksConfig.disabled，
//      给 hooks.enabled 传 boolean 会触发配置 schema 报错。
// 做法：对 gemini-cli >= 0.25.0 改走 GEMINI_CLI_HOME 隔离 overlay（<dataDir>/gemini-home-overlay/<hash>）：
//   - 把派生设置合并到用户原 ~/.gemini/settings.json 之上写入 overlay/.gemini/settings.json；
//   - 把真实 ~/.gemini 的 tmp/history/skills 等目录用 junction/symlink 挂进来、凭据与 projects.json
//     用硬链接（跨卷回退复制）挂进来，共享登录态和会话历史，且绝不改用户原 ~/.gemini/settings.json；
//   - 清除 GEMINI_CLI_SYSTEM_SETTINGS_PATH 彻底消除 ACL 跳过警告。
// 0.24.x 不支持 GEMINI_CLI_HOME，保持原有 system settings 路径不变。

const GEMINI_HOME_OVERLAY_MIN_VERSION = '0.25.0'

const SHARED_GEMINI_DIRS = [
  'tmp',
  'history',
  'skills',
  'commands',
  'agents',
  'extensions',
  'policies',
  'acknowledgments',
  'bin',
] as const

const SHARED_GEMINI_FILES = [
  'projects.json',
  'oauth_creds.json',
  'google_accounts.json',
  'mcp-oauth-tokens.json',
  'a2a-oauth-tokens.json',
  'trustedFolders.json',
  'GEMINI.md',
  'installation_id',
  'policy_integrity.json',
  'keybindings.json',
] as const

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

export const shouldUseGeminiHomeOverlayForVersion = (version: string | null | undefined): boolean => {
  const trimmed = version?.trim()
  if (!trimmed || !/\d/.test(trimmed)) {
    return false
  }
  return compareCliVersions(trimmed, GEMINI_HOME_OVERLAY_MIN_VERSION) >= 0
}

const readJsonRecord = async (filePath: string): Promise<Record<string, unknown>> => {
  const raw = await readFile(filePath, 'utf8').catch(() => null)
  if (raw === null) return {}
  try {
    const parsed = JSON.parse(raw) as unknown
    return isRecord(parsed) ? parsed : {}
  } catch {
    return {}
  }
}

const mergeUniqueStrings = (...lists: unknown[]): string[] => {
  const result: string[] = []
  const push = (value: unknown) => {
    if (Array.isArray(value)) {
      for (const item of value) push(item)
      return
    }
    if (typeof value === 'string') {
      const trimmed = value.trim()
      if (trimmed && !result.includes(trimmed)) {
        result.push(trimmed)
      }
    }
  }
  for (const list of lists) push(list)
  return result
}

const mergeArrayConcat = (base: unknown, extra: unknown): unknown[] => {
  const left = Array.isArray(base) ? base : []
  const right = Array.isArray(extra) ? extra : []
  return [...left, ...right]
}

export const mergeGeminiOverlayIntoUserSettings = (
  userSettings: Record<string, unknown>,
  derivedSystem: Record<string, unknown>,
): Record<string, unknown> => {
  const merged: Record<string, unknown> = { ...userSettings }

  for (const [key, value] of Object.entries(derivedSystem)) {
    if (key === 'hooks' || key === 'hooksConfig' || key === 'context' || key === 'modelConfigs' || key === 'mcpServers' || key === 'tools' || key === 'experimental') {
      continue
    }
    merged[key] = value
  }

  // tools
  if (isRecord(derivedSystem.tools) || isRecord(userSettings.tools)) {
    const userTools = isRecord(userSettings.tools) ? userSettings.tools : {}
    const derivedTools = isRecord(derivedSystem.tools) ? derivedSystem.tools : {}
    const nextTools: Record<string, unknown> = {
      ...userTools,
      ...derivedTools,
    }
    if (userTools.exclude !== undefined || derivedTools.exclude !== undefined) {
      nextTools.exclude = mergeUniqueStrings(userTools.exclude, derivedTools.exclude)
    }
    merged.tools = nextTools
  }

  // experimental
  if (isRecord(derivedSystem.experimental) || isRecord(userSettings.experimental)) {
    const userExp = isRecord(userSettings.experimental) ? userSettings.experimental : {}
    const derivedExp = isRecord(derivedSystem.experimental) ? derivedSystem.experimental : {}
    merged.experimental = {
      ...userExp,
      ...derivedExp,
      ...(isRecord(userExp.codebaseInvestigatorSettings) || isRecord(derivedExp.codebaseInvestigatorSettings)
        ? {
            codebaseInvestigatorSettings: {
              ...(isRecord(userExp.codebaseInvestigatorSettings) ? userExp.codebaseInvestigatorSettings : {}),
              ...(isRecord(derivedExp.codebaseInvestigatorSettings) ? derivedExp.codebaseInvestigatorSettings : {}),
            },
          }
        : {}),
    }
  }

  // context.fileName
  if (isRecord(derivedSystem.context) || isRecord(userSettings.context)) {
    const userCtx = isRecord(userSettings.context) ? userSettings.context : {}
    const derivedCtx = isRecord(derivedSystem.context) ? derivedSystem.context : {}
    const nextCtx: Record<string, unknown> = { ...userCtx, ...derivedCtx }
    if (userCtx.fileName !== undefined || derivedCtx.fileName !== undefined) {
      nextCtx.fileName = mergeUniqueStrings(userCtx.fileName, derivedCtx.fileName)
    }
    merged.context = nextCtx
  }

  // modelConfigs.customOverrides
  if (isRecord(derivedSystem.modelConfigs) || isRecord(userSettings.modelConfigs)) {
    const userMc = isRecord(userSettings.modelConfigs) ? userSettings.modelConfigs : {}
    const derivedMc = isRecord(derivedSystem.modelConfigs) ? derivedSystem.modelConfigs : {}
    merged.modelConfigs = {
      ...userMc,
      ...derivedMc,
      ...(Array.isArray(userMc.customOverrides) || Array.isArray(derivedMc.customOverrides)
        ? { customOverrides: mergeArrayConcat(userMc.customOverrides, derivedMc.customOverrides) }
        : {}),
    }
  }

  // mcpServers
  if (isRecord(derivedSystem.mcpServers) || isRecord(userSettings.mcpServers)) {
    merged.mcpServers = {
      ...(isRecord(userSettings.mcpServers) ? userSettings.mcpServers : {}),
      ...(isRecord(derivedSystem.mcpServers) ? derivedSystem.mcpServers : {}),
    }
  }

  // hooks + hooksConfig: 0.72+ 把 enabled/disabled 从 hooks 迁到了 hooksConfig
  const userHooks = isRecord(userSettings.hooks) ? userSettings.hooks : {}
  const derivedHooks = isRecord(derivedSystem.hooks) ? derivedSystem.hooks : {}
  const userHooksConfig = isRecord(userSettings.hooksConfig) ? userSettings.hooksConfig : {}
  const derivedHooksConfig = isRecord(derivedSystem.hooksConfig) ? derivedSystem.hooksConfig : {}

  const hasHookData =
    Object.keys(userHooks).length > 0 ||
    Object.keys(derivedHooks).length > 0 ||
    Object.keys(userHooksConfig).length > 0 ||
    Object.keys(derivedHooksConfig).length > 0

  if (hasHookData) {
    const nextHooks: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(userHooks)) {
      if (k === 'enabled' || k === 'disabled') continue
      nextHooks[k] = v
    }
    for (const [k, v] of Object.entries(derivedHooks)) {
      if (k === 'enabled' || k === 'disabled') continue
      if (Array.isArray(v)) {
        nextHooks[k] = mergeArrayConcat(nextHooks[k], v)
      } else {
        nextHooks[k] = v
      }
    }
    if (Object.keys(nextHooks).length > 0) {
      merged.hooks = nextHooks
    } else {
      delete merged.hooks
    }

    const enabled =
      typeof derivedHooksConfig.enabled === 'boolean'
        ? derivedHooksConfig.enabled
        : typeof derivedHooks.enabled === 'boolean'
          ? derivedHooks.enabled
          : typeof userHooksConfig.enabled === 'boolean'
            ? userHooksConfig.enabled
            : typeof userHooks.enabled === 'boolean'
              ? userHooks.enabled
              : undefined

    const disabledSource = [
      userHooksConfig.disabled,
      userHooks.disabled,
      derivedHooksConfig.disabled,
      derivedHooks.disabled,
    ]
    const hasDisabled = disabledSource.some((entry) => Array.isArray(entry))
    const nextHooksConfig: Record<string, unknown> = {
      ...userHooksConfig,
      ...derivedHooksConfig,
    }
    if (enabled !== undefined) {
      nextHooksConfig.enabled = enabled
    }
    if (hasDisabled) {
      nextHooksConfig.disabled = mergeUniqueStrings(...disabledSource)
    }
    if (Object.keys(nextHooksConfig).length > 0) {
      merged.hooksConfig = nextHooksConfig
    }
  }

  return merged
}

const ensureDirLink = async (targetDir: string, linkPath: string) => {
  await mkdir(targetDir, { recursive: true })
  const existing = await lstat(linkPath).catch(() => null)
  if (existing) return
  try {
    await symlink(targetDir, linkPath, process.platform === 'win32' ? 'junction' : 'dir')
  } catch {
    // 若无法建链接（极端权限/文件系统场景），不阻断启动
  }
}

const ensureSharedFile = async (sourcePath: string, targetPath: string) => {
  const sourceInfo = await stat(sourcePath).catch(() => null)
  if (!sourceInfo?.isFile()) return
  const existing = await lstat(targetPath).catch(() => null)
  if (existing) {
    // 已是同一 inode（硬链接）就直接复用；否则按 mtime 更新副本
    if (existing.ino && sourceInfo.ino && existing.ino === sourceInfo.ino && existing.dev === sourceInfo.dev) {
      return
    }
    if (existing.mtimeMs >= sourceInfo.mtimeMs && existing.size === sourceInfo.size) {
      return
    }
    await unlink(targetPath).catch(() => {})
  }
  try {
    await link(sourcePath, targetPath)
  } catch {
    // 跨卷时硬链接会报 EXDEV，回退为复制
    await copyFile(sourcePath, targetPath).catch(() => {})
  }
}

export const applyGeminiModernUserSettingsOverlay = async (
  env: NodeJS.ProcessEnv,
  options: { realHomeDir?: string; isolatedAccount?: boolean } = {},
) => {
  const derivedSettingsPath = env.GEMINI_CLI_SYSTEM_SETTINGS_PATH?.trim()
  if (!derivedSettingsPath) {
    return
  }

  const realHomeDir =
    options.realHomeDir?.trim() ||
    env.GEMINI_CLI_HOME?.trim() ||
    os.homedir()
  const realGeminiDir = path.join(realHomeDir, '.gemini')
  const userSettingsPath = path.join(realGeminiDir, 'settings.json')

  const [userSettings, derivedSettings] = await Promise.all([
    readJsonRecord(userSettingsPath),
    readJsonRecord(derivedSettingsPath),
  ])

  const merged = mergeGeminiOverlayIntoUserSettings(userSettings, derivedSettings)
  const content = `${JSON.stringify(merged, null, 2)}\n`
  // An older CLI can refresh its old hard link after reauthorization. Size and mtime
  // cannot tell the two logins apart. Scope overlays to the auth file identity.
  const auth = await stat(path.join(realGeminiDir, 'oauth_creds.json'), { bigint: true }).catch(() => null)
  const identity = auth ? [auth.dev, auth.ino, auth.birthtimeNs].join(':') : ''
  const digest = crypto.createHash('sha256').update([realHomeDir, identity, content].join('\n')).digest('hex').slice(0, 16)

  const overlayHome = path.join(options.isolatedAccount ? realHomeDir : getAppDataDir(), 'gemini-home-overlay', digest)
  const overlayGeminiDir = path.join(overlayHome, '.gemini')
  await mkdir(overlayGeminiDir, { recursive: true })

  // 共享真实 ~/.gemini 里的运行目录与凭据/项目注册表
  await Promise.all([
    ...SHARED_GEMINI_DIRS.map((dirName) => {
      const targetDir = path.join(realGeminiDir, dirName)
      const linkPath = path.join(overlayGeminiDir, dirName)
      // tmp 与 history 始终保证存在，其余目录只在用户原本有的时候挂
      if (dirName === 'tmp' || dirName === 'history') {
        return ensureDirLink(targetDir, linkPath)
      }
      return stat(targetDir)
        .then((info) => (info.isDirectory() ? ensureDirLink(targetDir, linkPath) : undefined))
        .catch(() => undefined)
    }),
    ...SHARED_GEMINI_FILES.map((fileName) =>
      ensureSharedFile(path.join(realGeminiDir, fileName), path.join(overlayGeminiDir, fileName)),
    ),
  ])

  const overlaySettingsPath = path.join(overlayGeminiDir, 'settings.json')
  const existingContent = await readFile(overlaySettingsPath, 'utf8').catch(() => null)
  if (existingContent !== content) {
    await writeFile(overlaySettingsPath, content, 'utf8')
  }

  env.GEMINI_CLI_HOME = overlayHome
  // 清除由 Chill Vibe 派生的 system settings，避免 0.72+ 的 Windows ACL 警告；
  // 如果原始系统路径不是我们派生的（这里已确定是派生文件），不保留它。
  if (resolveGeminiSystemSettingsPath(env) === derivedSettingsPath) {
    delete env.GEMINI_CLI_SYSTEM_SETTINGS_PATH
    delete env.GEMINI_CLI_SYSTEM_DEFAULTS_PATH
  }
}

import crypto from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'

import { getAppDataDir } from './app-paths.js'
import type { WorkspaceAdminClaudeMcpConfig } from './automation-board-runtime.js'
import { resolveGeminiSystemSettingsPath } from './codex-safety.js'

// 把已开启的浏览器 / 桌面 / 超管 / JEV MCP 服务器叠进 Gemini CLI 的 system 设置层（mcpServers）。
// 为什么复用 system 设置层：Gemini CLI 没有 `--mcp-config` 命令行参数，而安全钩子、型号钉子、
// context.fileName 都已经用这套派生 system settings 机制，且不碰用户自己的 ~/.gemini/settings.json。
// 注入的条目带上 `trust: true`，避免无头模式下 MCP 工具被审批提示卡死。

type GeminiMcpServerEntry = {
  command: string
  args?: string[]
  env?: Record<string, string>
  trust?: boolean
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

export const mergeGeminiMcpServers = (
  settings: Record<string, unknown>,
  injectedServers: Record<string, GeminiMcpServerEntry>,
): Record<string, unknown> => {
  const entries = Object.entries(injectedServers)
  if (entries.length === 0) {
    return settings
  }

  const existingMcpServers = isRecord(settings.mcpServers) ? settings.mcpServers : {}
  const nextMcpServers: Record<string, unknown> = { ...existingMcpServers }

  for (const [name, server] of entries) {
    nextMcpServers[name] = {
      ...server,
      trust: true,
    }
  }

  return {
    ...settings,
    mcpServers: nextMcpServers,
  }
}

const readSettings = async (settingsPath: string): Promise<Record<string, unknown>> => {
  const raw = await readFile(settingsPath, 'utf8').catch(() => null)
  if (raw === null) return {}
  try {
    const parsed = JSON.parse(raw) as unknown
    return isRecord(parsed) ? parsed : {}
  } catch {
    return {}
  }
}

export const applyGeminiMcpServers = async (
  env: NodeJS.ProcessEnv,
  configs: ReadonlyArray<WorkspaceAdminClaudeMcpConfig | undefined>,
) => {
  const injectedServers: Record<string, GeminiMcpServerEntry> = {}
  for (const config of configs) {
    if (!config?.mcpServers) continue
    for (const [name, server] of Object.entries(config.mcpServers)) {
      injectedServers[name] = server
    }
  }

  if (Object.keys(injectedServers).length === 0) {
    return
  }

  const currentSettingsPath = resolveGeminiSystemSettingsPath(env)
  const defaultsPath =
    env.GEMINI_CLI_SYSTEM_DEFAULTS_PATH?.trim() ||
    path.join(path.dirname(currentSettingsPath), 'system-defaults.json')

  const current = await readSettings(currentSettingsPath)
  const content = `${JSON.stringify(mergeGeminiMcpServers(current, injectedServers), null, 2)}\n`
  const digest = crypto.createHash('sha256').update(content).digest('hex').slice(0, 16)
  const dir = path.join(getAppDataDir(), 'gemini-mcp-servers')
  await mkdir(dir, { recursive: true })
  const settingsPath = path.join(dir, `system-settings-${digest}.json`)
  const existing = await readFile(settingsPath, 'utf8').catch(() => null)
  if (existing !== content) {
    await writeFile(settingsPath, content, 'utf8')
  }

  env.GEMINI_CLI_SYSTEM_SETTINGS_PATH = settingsPath
  env.GEMINI_CLI_SYSTEM_DEFAULTS_PATH = defaultsPath
}

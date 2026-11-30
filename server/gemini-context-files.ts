import crypto from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { getAppDataDir } from './app-paths.js'
import { resolveGeminiSystemSettingsPath } from './codex-safety.js'

// 需求（2026-11-29）：同一个项目里 Claude 读 CLAUDE.md，Gemini 卡默认只认 GEMINI.md，项目规则它看不到。
// 做法：gemini-cli 0.24.5 的 context.fileName 接受数组（settingsSchema 的 StringOrStringArray），
//   写进我们已经在用的 system 设置层，CLI 就会沿用它自己的分层发现逻辑一并加载 CLAUDE.md。
// 被否决：把 CLAUDE.md 内容拼进 stdin 前导块 —— 续聊不重复注入、子目录里的规则文件也读不到；
//   改用户的 ~/.gemini/settings.json —— 会动用户自己的全局配置（同 pitfall #501 的取舍）。
// system 层优先级最高、会盖掉用户层和工作区层的 fileName，所以把那两层已配的名字并进来。
export const geminiContextFileNames = ['GEMINI.md', 'CLAUDE.md', 'AGENTS.md'] as const

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const collectNames = (value: unknown, into: string[]) => {
  if (Array.isArray(value)) {
    for (const entry of value) collectNames(entry, into)
    return
  }
  const name = typeof value === 'string' ? value.trim() : ''
  if (name && !into.includes(name)) {
    into.push(name)
  }
}

export const mergeGeminiContextFileNames = (settings: Record<string, unknown>, extraNames: unknown[] = []) => {
  const context = isRecord(settings.context) ? settings.context : {}
  const fileName: string[] = []
  collectNames(context.fileName, fileName)
  collectNames(extraNames, fileName)
  collectNames([...geminiContextFileNames], fileName)
  return { ...settings, context: { ...context, fileName } }
}

const readSettings = async (settingsPath: string): Promise<Record<string, unknown>> => {
  const raw = await readFile(settingsPath, 'utf8').catch(() => null)
  if (raw === null) return {}
  try {
    const parsed = JSON.parse(raw) as unknown
    return isRecord(parsed) ? parsed : {}
  } catch {
    // 坏掉的设置 CLI 自己也读不了；当作没配。
    return {}
  }
}

const readConfiguredNames = async (settingsPath: string) => {
  const settings = await readSettings(settingsPath)
  return isRecord(settings.context) ? settings.context.fileName : undefined
}

// 叠在当前生效的 system 设置之上（安全钩子层 / 型号钉子层 / 用户原有 system 设置），派生文件按内容
// 哈希命名：同样的底层设置复用同一个文件，数量不随回合增长。
export const applyGeminiContextFiles = async (env: NodeJS.ProcessEnv, workspacePath: string) => {
  const currentSettingsPath = resolveGeminiSystemSettingsPath(env)
  const defaultsPath =
    env.GEMINI_CLI_SYSTEM_DEFAULTS_PATH?.trim() ||
    path.join(path.dirname(currentSettingsPath), 'system-defaults.json')
  const homeDir = env.GEMINI_CLI_HOME?.trim() || os.homedir()

  const current = await readSettings(currentSettingsPath)
  const extraNames = [
    await readConfiguredNames(path.join(homeDir, '.gemini', 'settings.json')),
    workspacePath.trim()
      ? await readConfiguredNames(path.join(workspacePath, '.gemini', 'settings.json'))
      : undefined,
  ]

  const content = `${JSON.stringify(mergeGeminiContextFileNames(current, extraNames), null, 2)}\n`
  const digest = crypto.createHash('sha256').update(content).digest('hex').slice(0, 16)
  const dir = path.join(getAppDataDir(), 'gemini-context-files')
  await mkdir(dir, { recursive: true })
  const settingsPath = path.join(dir, `system-settings-${digest}.json`)
  const existing = await readFile(settingsPath, 'utf8').catch(() => null)
  if (existing !== content) {
    await writeFile(settingsPath, content, 'utf8')
  }

  env.GEMINI_CLI_SYSTEM_SETTINGS_PATH = settingsPath
  env.GEMINI_CLI_SYSTEM_DEFAULTS_PATH = defaultsPath
}

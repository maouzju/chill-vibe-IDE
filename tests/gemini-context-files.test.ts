import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { applyGeminiContextFiles, mergeGeminiContextFileNames } from '../server/gemini-context-files.ts'

// 需求（2026-11-29）：Claude 读 CLAUDE.md，Gemini 默认只读 GEMINI.md，同一个项目的规则 Gemini 卡看不到。
// gemini-cli 0.24.5 的 context.fileName 接受数组，写进 system 设置层即可让它一并读 CLAUDE.md。

type ContextSettings = { context: { fileName: string[]; discoveryMaxDirs?: number }; hooks?: { enabled: boolean } }

test('merge adds CLAUDE.md and AGENTS.md next to GEMINI.md and keeps names the user already configured', () => {
  const plain = mergeGeminiContextFileNames({ hooks: { enabled: true } }) as unknown as ContextSettings
  assert.deepEqual(plain.context.fileName, ['GEMINI.md', 'CLAUDE.md', 'AGENTS.md'])
  assert.equal(plain.hooks?.enabled, true)

  // system 层会盖掉用户层的 fileName，所以用户 / 工作区自己配的名字要并进来，不能被我们顶掉。
  const merged = mergeGeminiContextFileNames(
    { context: { fileName: 'RULES.md', discoveryMaxDirs: 50 } },
    ['AGENTS.md', ['CLAUDE.md', 'TEAM.md'], undefined, 42],
  ) as unknown as ContextSettings
  assert.deepEqual(merged.context.fileName, ['RULES.md', 'AGENTS.md', 'CLAUDE.md', 'TEAM.md', 'GEMINI.md'])
  assert.equal(merged.context.discoveryMaxDirs, 50)
})

test('apply writes a derived system settings layer and points the CLI at it', async () => {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), 'chill-vibe-gemini-context-'))
  const previousDataDir = process.env.CHILL_VIBE_DATA_DIR
  process.env.CHILL_VIBE_DATA_DIR = dataDir
  try {
    const home = path.join(dataDir, 'home')
    const workspace = path.join(dataDir, 'ws')
    const currentSettings = path.join(dataDir, 'gemini-safety', 'system-settings.json')
    await mkdir(path.dirname(currentSettings), { recursive: true })
    await mkdir(path.join(home, '.gemini'), { recursive: true })
    await mkdir(path.join(workspace, '.gemini'), { recursive: true })
    await writeFile(currentSettings, JSON.stringify({ hooks: { enabled: true } }))
    await writeFile(path.join(home, '.gemini', 'settings.json'), JSON.stringify({ context: { fileName: 'MINE.md' } }))
    await writeFile(
      path.join(workspace, '.gemini', 'settings.json'),
      JSON.stringify({ context: { fileName: ['TEAM.md'] } }),
    )
    const env: NodeJS.ProcessEnv = {
      GEMINI_CLI_SYSTEM_SETTINGS_PATH: currentSettings,
      GEMINI_CLI_SYSTEM_DEFAULTS_PATH: 'orig/system-defaults.json',
      GEMINI_CLI_HOME: home,
    }

    await applyGeminiContextFiles(env, workspace)

    assert.notEqual(path.resolve(env.GEMINI_CLI_SYSTEM_SETTINGS_PATH!), path.resolve(currentSettings))
    assert.equal(env.GEMINI_CLI_SYSTEM_DEFAULTS_PATH, 'orig/system-defaults.json')
    const written = JSON.parse(await readFile(env.GEMINI_CLI_SYSTEM_SETTINGS_PATH!, 'utf8')) as ContextSettings
    assert.equal(written.hooks?.enabled, true)
    assert.deepEqual(written.context.fileName, ['MINE.md', 'TEAM.md', 'GEMINI.md', 'CLAUDE.md', 'AGENTS.md'])

    // 同样的输入复用同一个派生文件，文件数不随回合增长。
    const first = env.GEMINI_CLI_SYSTEM_SETTINGS_PATH
    const again: NodeJS.ProcessEnv = {
      GEMINI_CLI_SYSTEM_SETTINGS_PATH: currentSettings,
      GEMINI_CLI_SYSTEM_DEFAULTS_PATH: 'orig/system-defaults.json',
      GEMINI_CLI_HOME: home,
    }
    await applyGeminiContextFiles(again, workspace)
    assert.equal(again.GEMINI_CLI_SYSTEM_SETTINGS_PATH, first)
  } finally {
    if (previousDataDir === undefined) delete process.env.CHILL_VIBE_DATA_DIR
    else process.env.CHILL_VIBE_DATA_DIR = previousDataDir
    await rm(dataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
  }
})

test('apply still works when no settings file exists anywhere', async () => {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), 'chill-vibe-gemini-context-'))
  const previousDataDir = process.env.CHILL_VIBE_DATA_DIR
  process.env.CHILL_VIBE_DATA_DIR = dataDir
  try {
    const env: NodeJS.ProcessEnv = {
      GEMINI_CLI_SYSTEM_SETTINGS_PATH: path.join(dataDir, 'missing', 'settings.json'),
      GEMINI_CLI_HOME: path.join(dataDir, 'no-home'),
    }
    await applyGeminiContextFiles(env, path.join(dataDir, 'no-ws'))
    const written = JSON.parse(await readFile(env.GEMINI_CLI_SYSTEM_SETTINGS_PATH!, 'utf8')) as ContextSettings
    assert.deepEqual(written.context.fileName, ['GEMINI.md', 'CLAUDE.md', 'AGENTS.md'])
    assert.equal(
      path.resolve(env.GEMINI_CLI_SYSTEM_DEFAULTS_PATH!),
      path.resolve(dataDir, 'missing', 'system-defaults.json'),
    )
  } finally {
    if (previousDataDir === undefined) delete process.env.CHILL_VIBE_DATA_DIR
    else process.env.CHILL_VIBE_DATA_DIR = previousDataDir
    await rm(dataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
  }
})

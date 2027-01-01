import assert from 'node:assert/strict'
import { lstat, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, it } from 'node:test'

import {
  applyGeminiModernUserSettingsOverlay,
  mergeGeminiOverlayIntoUserSettings,
  shouldUseGeminiHomeOverlayForVersion,
} from '../server/gemini-home-overlay.ts'

describe('gemini home overlay for modern gemini-cli (0.25+ / 0.72+)', () => {
  let tmpDir: string

  beforeEach(async () => {
    tmpDir = await mkdtemp(path.join(os.tmpdir(), 'chill-vibe-gemini-overlay-'))
    process.env.CHILL_VIBE_DATA_DIR = tmpDir
  })

  afterEach(async () => {
    delete process.env.CHILL_VIBE_DATA_DIR
    await rm(tmpDir, { recursive: true, force: true })
  })

  it('keeps separate Gemini logins isolated across simultaneous launches and reauthorization', async () => {
    const settings = path.join(tmpDir, 'settings.json')
    await writeFile(settings, '{}')
    const prepare = async (id: string) => {
      const env: NodeJS.ProcessEnv = {GEMINI_CLI_HOME:path.join(tmpDir,id),GEMINI_CLI_SYSTEM_SETTINGS_PATH:settings}
      await applyGeminiModernUserSettingsOverlay(env)
      return path.join(env.GEMINI_CLI_HOME!,'.gemini','oauth_creds.json')
    }
    const file = (id:string) => path.join(tmpDir,id,'.gemini','oauth_creds.json')
    for (const id of ['a','b']) {
      await mkdir(path.dirname(file(id)),{recursive:true})
      await writeFile(file(id),id)
    }
    const [a,b] = await Promise.all([prepare('a'),prepare('b')])
    assert.notEqual(a,b)
    await rm(file('a'))
    await writeFile(file('a'),'c')
    // An update in a still-running old CLI can be newer and exactly the same size.
    await writeFile(a,'a')
    assert.equal(await readFile(await prepare('a'),'utf8'),'c')
    assert.equal(await readFile(b,'utf8'),'b')
  })

  it('activates home overlay only for gemini-cli >= 0.25.0 and keeps 0.24.x on system settings', () => {
    assert.equal(shouldUseGeminiHomeOverlayForVersion('0.24.5'), false)
    assert.equal(shouldUseGeminiHomeOverlayForVersion('0.24.0'), false)
    assert.equal(shouldUseGeminiHomeOverlayForVersion(null), false)
    assert.equal(shouldUseGeminiHomeOverlayForVersion(''), false)
    assert.equal(shouldUseGeminiHomeOverlayForVersion('0.25.0'), true)
    assert.equal(shouldUseGeminiHomeOverlayForVersion('0.72.0'), true)
    assert.equal(shouldUseGeminiHomeOverlayForVersion('1.0.0'), true)
  })

  it('merges derived system settings into user settings and migrates hooks.enabled/disabled to hooksConfig', () => {
    const userSettings = {
      theme: 'dark',
      context: { fileName: ['CUSTOM.md'] },
      hooks: {
        BeforeTool: [{ matcher: 'user_matcher', hooks: [{ type: 'command', command: 'echo user' }] }],
      },
      mcpServers: {
        userServer: { command: 'node', args: ['user.js'] },
      },
    }
    const derivedSystem = {
      tools: { enableHooks: true },
      hooks: {
        enabled: true,
        disabled: ['other-hook'],
        BeforeTool: [{ matcher: '^(?:run_shell_command|write_file|replace)$', hooks: [{ type: 'command', command: 'guard.cmd' }] }],
      },
      context: { fileName: ['CUSTOM.md', 'GEMINI.md', 'CLAUDE.md', 'AGENTS.md'] },
      modelConfigs: {
        customOverrides: [{ match: { model: 'gemini-2.5-pro' }, modelConfig: { model: 'gemini-4-neon' } }],
      },
      mcpServers: {
        chill_vibe_browser: { command: 'node', args: ['mcp.js'], trust: true },
      },
    }

    const merged = mergeGeminiOverlayIntoUserSettings(userSettings, derivedSystem)

    assert.equal(merged.theme, 'dark')
    assert.deepEqual(merged.hooksConfig, { enabled: true, disabled: ['other-hook'] })
    const hooks = merged.hooks as Record<string, unknown>
    assert.equal('enabled' in hooks, false, 'hooks.enabled must be stripped for gemini-cli 0.72+ schema')
    assert.equal('disabled' in hooks, false, 'hooks.disabled must be stripped for gemini-cli 0.72+ schema')
    assert.equal(Array.isArray(hooks.BeforeTool) && hooks.BeforeTool.length, 2)
    assert.deepEqual((merged.context as { fileName: string[] }).fileName, [
      'CUSTOM.md',
      'GEMINI.md',
      'CLAUDE.md',
      'AGENTS.md',
    ])
    const mcpServers = merged.mcpServers as Record<string, unknown>
    assert.ok(mcpServers.userServer)
    assert.ok(mcpServers.chill_vibe_browser)
  })

  it('creates an isolated GEMINI_CLI_HOME that links real runtime dirs, clears system settings env, and leaves real user settings untouched', async () => {
    const fakeRealHome = path.join(tmpDir, 'real-home')
    const realGeminiDir = path.join(fakeRealHome, '.gemini')
    await mkdir(path.join(realGeminiDir, 'tmp', 'my-proj', 'chats'), { recursive: true })
    await mkdir(path.join(realGeminiDir, 'history'), { recursive: true })
    const realUserSettingsPath = path.join(realGeminiDir, 'settings.json')
    const realUserSettingsText = JSON.stringify({ theme: 'solarized' }, null, 2)
    await writeFile(realUserSettingsPath, realUserSettingsText, 'utf8')
    await writeFile(path.join(realGeminiDir, 'oauth_creds.json'), '{"token":"secret"}', 'utf8')
    await writeFile(path.join(realGeminiDir, 'projects.json'), '{"projects":{"d:\\\\proj":"my-proj"}}', 'utf8')

    const derivedPath = path.join(tmpDir, 'derived-system-settings.json')
    await writeFile(
      derivedPath,
      JSON.stringify({
        tools: { enableHooks: true },
        hooks: {
          enabled: true,
          disabled: [],
          BeforeTool: [{ matcher: '^(?:run_shell_command)$', hooks: [{ type: 'command', command: 'guard.cmd' }] }],
        },
        context: { fileName: ['GEMINI.md', 'CLAUDE.md', 'AGENTS.md'] },
      }),
      'utf8',
    )

    const env: NodeJS.ProcessEnv = {
      GEMINI_CLI_SYSTEM_SETTINGS_PATH: derivedPath,
      GEMINI_CLI_SYSTEM_DEFAULTS_PATH: path.join(tmpDir, 'system-defaults.json'),
    }

    await applyGeminiModernUserSettingsOverlay(env, { realHomeDir: fakeRealHome })

    assert.equal(env.GEMINI_CLI_SYSTEM_SETTINGS_PATH, undefined)
    assert.equal(env.GEMINI_CLI_SYSTEM_DEFAULTS_PATH, undefined)
    assert.ok(env.GEMINI_CLI_HOME && env.GEMINI_CLI_HOME.startsWith(tmpDir))

    const overlayGeminiDir = path.join(env.GEMINI_CLI_HOME!, '.gemini')
    const written = JSON.parse(await readFile(path.join(overlayGeminiDir, 'settings.json'), 'utf8')) as Record<string, unknown>
    assert.equal(written.theme, 'solarized')
    assert.deepEqual(written.hooksConfig, { enabled: true, disabled: [] })
    assert.equal('enabled' in (written.hooks as Record<string, unknown>), false)

    // Real user settings.json must not be modified
    assert.equal(await readFile(realUserSettingsPath, 'utf8'), realUserSettingsText)

    // tmp/ and history/ are linked so sessions & history stay shared
    const tmpStat = await lstat(path.join(overlayGeminiDir, 'tmp'))
    assert.ok(tmpStat.isSymbolicLink())
    assert.equal(await readFile(path.join(overlayGeminiDir, 'oauth_creds.json'), 'utf8'), '{"token":"secret"}')
    assert.equal(
      await readFile(path.join(overlayGeminiDir, 'projects.json'), 'utf8'),
      '{"projects":{"d:\\\\proj":"my-proj"}}',
    )
  })
})

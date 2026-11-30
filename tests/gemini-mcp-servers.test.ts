import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { applyGeminiMcpServers, mergeGeminiMcpServers } from '../server/gemini-mcp-servers.ts'

type GeminiMcpSettings = {
  hooks?: { enabled: boolean }
  mcpServers?: Record<string, { command: string; args?: string[]; env?: Record<string, string>; trust?: boolean }>
}

test('mergeGeminiMcpServers merges injected MCP servers without clobbering existing settings or user servers', () => {
  const merged = mergeGeminiMcpServers(
    {
      hooks: { enabled: true },
      mcpServers: {
        user_custom: { command: 'node', args: ['custom.js'] },
      },
    },
    {
      chill_vibe_browser: {
        command: 'node',
        args: ['playwright-cli.js'],
        env: { PLAYWRIGHT_MCP: '1' },
      },
      chill_vibe_workspace: {
        command: 'node',
        args: ['automation-board-mcp.js'],
        env: { CHILL_VIBE_ADMIN_MCP_TOKEN: 'tok' },
      },
    },
  ) as GeminiMcpSettings

  assert.equal(merged.hooks?.enabled, true)
  assert.deepEqual(merged.mcpServers?.user_custom, { command: 'node', args: ['custom.js'] })
  assert.deepEqual(merged.mcpServers?.chill_vibe_browser, {
    command: 'node',
    args: ['playwright-cli.js'],
    env: { PLAYWRIGHT_MCP: '1' },
    trust: true,
  })
  assert.deepEqual(merged.mcpServers?.chill_vibe_workspace, {
    command: 'node',
    args: ['automation-board-mcp.js'],
    env: { CHILL_VIBE_ADMIN_MCP_TOKEN: 'tok' },
    trust: true,
  })
})

test('applyGeminiMcpServers layers mcpServers onto the derived Gemini system settings file', async () => {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), 'chill-vibe-gemini-mcp-'))
  const previousDataDir = process.env.CHILL_VIBE_DATA_DIR
  process.env.CHILL_VIBE_DATA_DIR = dataDir

  try {
    const baseSettings = path.join(dataDir, 'gemini-context-files', 'system-settings.json')
    await mkdir(path.dirname(baseSettings), { recursive: true })
    await writeFile(baseSettings, JSON.stringify({ context: { fileName: ['GEMINI.md', 'CLAUDE.md', 'AGENTS.md'] } }))

    const env: NodeJS.ProcessEnv = {
      GEMINI_CLI_SYSTEM_SETTINGS_PATH: baseSettings,
      GEMINI_CLI_SYSTEM_DEFAULTS_PATH: 'orig/system-defaults.json',
    }

    await applyGeminiMcpServers(env, [
      {
        mcpServers: {
          chill_vibe_desktop: {
            command: 'uvx',
            args: ['windows-mcp', 'serve', '--transport', 'stdio'],
            env: { ANONYMIZED_TELEMETRY: 'false' },
          },
        },
      },
    ])

    assert.notEqual(path.resolve(env.GEMINI_CLI_SYSTEM_SETTINGS_PATH!), path.resolve(baseSettings))
    assert.equal(env.GEMINI_CLI_SYSTEM_DEFAULTS_PATH, 'orig/system-defaults.json')
    const written = JSON.parse(await readFile(env.GEMINI_CLI_SYSTEM_SETTINGS_PATH!, 'utf8')) as GeminiMcpSettings & {
      context?: { fileName: string[] }
    }
    assert.deepEqual(written.context?.fileName, ['GEMINI.md', 'CLAUDE.md', 'AGENTS.md'])
    assert.equal(written.mcpServers?.chill_vibe_desktop?.command, 'uvx')
    assert.equal(written.mcpServers?.chill_vibe_desktop?.trust, true)
  } finally {
    if (previousDataDir === undefined) delete process.env.CHILL_VIBE_DATA_DIR
    else process.env.CHILL_VIBE_DATA_DIR = previousDataDir
    await rm(dataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
  }
})

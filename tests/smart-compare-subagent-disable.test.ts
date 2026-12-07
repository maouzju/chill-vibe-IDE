import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { chatRequestSchema, type ChatRequest } from '../shared/schema.js'
import { ChatManager } from '../server/chat-manager.js'
import { mergeGeminiOverlayIntoUserSettings } from '../server/gemini-home-overlay.js'
import { applyGeminiModelSettings } from '../server/gemini-model-pins.js'
import {
  buildClaudeArgs,
  buildCodexAppServerArgs,
  buildCodexAppServerBaseInstructions,
  buildCodexArgs,
  buildGeminiSystemPrompt,
} from '../server/providers.js'

const createBaseRequest = (overrides: Partial<ChatRequest> = {}): ChatRequest => ({
  provider: 'claude',
  workspacePath: process.cwd(),
  model: 'claude-opus-5',
  reasoningEffort: 'high',
  thinkingEnabled: true,
  planMode: false,
  language: 'zh-CN',
  systemPrompt: 'Default prompt',
  modelPromptRules: [],
  crossProviderSkillReuseEnabled: false,
  prompt: 'Draw a card.',
  attachments: [],
  ...overrides,
})

const readClaudeSettingsFromArgs = (args: readonly string[]) => {
  const index = args.indexOf('--settings')
  assert.notEqual(index, -1, 'expected --settings flag in Claude args')
  return JSON.parse(args[index + 1]!) as {
    ultracode?: boolean
    permissions?: {
      defaultMode?: string
      deny?: string[]
    }
  }
}

const readClaudeSystemPromptFromArgs = (args: readonly string[]) => {
  const index = args.indexOf('--append-system-prompt')
  assert.notEqual(index, -1, 'expected --append-system-prompt flag in Claude args')
  return args[index + 1]!
}

test('chatRequestSchema accepts optional disableSubagents flag', () => {
  const parsed = chatRequestSchema.parse({
    provider: 'claude',
    workspacePath: '/tmp/workspace',
    prompt: 'hello',
    disableSubagents: true,
  })
  assert.equal((parsed as { disableSubagents?: boolean }).disableSubagents, true)
})

test('Claude disables subagent tools, ultracode, and subagent prompt instructions when disableSubagents is true', () => {
  const request = createBaseRequest({
    provider: 'claude',
    model: 'claude-opus-5',
    ultracode: true,
    readOnly: true,
    disableSubagents: true,
  })
  const args = buildClaudeArgs(request)
  const settings = readClaudeSettingsFromArgs(args)
  const systemPrompt = readClaudeSystemPromptFromArgs(args)

  assert.equal(settings.ultracode, false)
  assert.equal(settings.permissions?.defaultMode, 'dontAsk')
  for (const deniedTool of ['Agent', 'Task', 'Workflow', 'SendMessage', 'Write', 'Bash']) {
    assert.ok(
      settings.permissions?.deny?.includes(deniedTool),
      `expected Claude permissions.deny to include ${deniedTool}`,
    )
  }
  assert.doesNotMatch(systemPrompt, /统一回收|Agent tool.*model/)
  assert.match(systemPrompt, /禁止.*子\s*Agent|Do not spawn.*subagent/i)
})

test('Codex disables multi_agent features and omits subagent model instructions when disableSubagents is true', () => {
  const request = createBaseRequest({
    provider: 'codex',
    model: 'gpt-6.1-sol',
    readOnly: true,
    sandboxMode: 'read-only',
    disableSubagents: true,
  })

  const appServerArgs = buildCodexAppServerArgs([], { disableSubagents: true })
  const execArgs = buildCodexArgs(request, [])
  const baseInstructions = buildCodexAppServerBaseInstructions(request)

  assert.ok(appServerArgs.includes('features.multi_agent=false'))
  assert.ok(appServerArgs.includes('features.multi_agent_v2=false'))
  assert.ok(execArgs.includes('features.multi_agent=false'))
  assert.ok(execArgs.includes('features.multi_agent_v2=false'))
  assert.doesNotMatch(baseInstructions, /spawn_agent/)
  assert.match(baseInstructions, /禁止.*子\s*Agent|Do not spawn.*subagent/i)
})

test('Gemini excludes subagent tools in settings and overlay merge and instructs no subagents', async () => {
  const tempRoot = await mkdtemp(path.join(os.tmpdir(), 'chill-vibe-gemini-no-subagent-'))
  const originalDataDir = process.env.CHILL_VIBE_DATA_DIR
  process.env.CHILL_VIBE_DATA_DIR = tempRoot

  try {
    const env: NodeJS.ProcessEnv = {}
    await applyGeminiModelSettings(env, 'gemini-4-neon', {
      pinInternalModels: false,
      excludeTools: ['delegate_to_agent', 'invoke_agent', 'codebase_investigator', 'generalist'],
    })

    assert.ok(env.GEMINI_CLI_SYSTEM_SETTINGS_PATH, 'expected derived Gemini settings file path')
    const written = JSON.parse(await readFile(env.GEMINI_CLI_SYSTEM_SETTINGS_PATH!, 'utf8')) as {
      tools?: { exclude?: string[] }
    }
    assert.deepEqual(written.tools?.exclude, [
      'delegate_to_agent',
      'invoke_agent',
      'codebase_investigator',
      'generalist',
    ])

    const merged = mergeGeminiOverlayIntoUserSettings(
      { tools: { exclude: ['custom_tool'] } },
      written,
    ) as { tools?: { exclude?: string[] } }
    assert.deepEqual(merged.tools?.exclude, [
      'custom_tool',
      'delegate_to_agent',
      'invoke_agent',
      'codebase_investigator',
      'generalist',
    ])

    const prompt = buildGeminiSystemPrompt({
      systemPrompt: 'Base prompt',
      language: 'zh-CN',
      disableSubagents: true,
    })
    assert.match(prompt, /禁止.*子\s*Agent|Do not spawn.*subagent/i)
  } finally {
    if (originalDataDir === undefined) {
      delete process.env.CHILL_VIBE_DATA_DIR
    } else {
      process.env.CHILL_VIBE_DATA_DIR = originalDataDir
    }
    await rm(tempRoot, { recursive: true, force: true })
  }
})

test('ChatManager skips workspace snapshot and diff for readOnly + disableSubagents runs', async () => {
  let snapshotCalls = 0
  let diffCalls = 0

  const manager = new ChatManager({
    workspaceSnapshotter: async () => {
      snapshotCalls += 1
      return null
    },
    workspaceDiffer: async () => {
      diffCalls += 1
      return { files: [], omittedFiles: [] }
    },
    providerLauncher: async (_request, sink) => {
      queueMicrotask(() => {
        sink.onDelta('{"ok":true}')
        sink.onDone({ completion: 'terminal' })
      })
      return { kill: () => true } as never
    },
  })

  try {
    const streamId = manager.createStream(
      createBaseRequest({
        readOnly: true,
        disableSubagents: true,
      }),
    )

    await new Promise<void>((resolve, reject) => {
      const unsubscribe = manager.subscribe(streamId, (envelope) => {
        if (envelope.event === 'done') {
          unsubscribe?.()
          resolve()
        } else if (envelope.event === 'error') {
          unsubscribe?.()
          const msg =
            typeof envelope.data === 'object' && envelope.data && 'message' in envelope.data
              ? String((envelope.data as { message: unknown }).message)
              : 'stream error'
          reject(new Error(msg))
        }
      })
    })

    assert.equal(snapshotCalls, 0)
    assert.equal(diffCalls, 0)
  } finally {
    manager.closeAll()
  }
})

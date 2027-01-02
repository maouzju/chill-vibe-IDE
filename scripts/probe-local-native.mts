// node --import tsx scripts/probe-local-native.mts http://127.0.0.1:PORT/v1 MODEL [--pi] [--pool]
// Use PATH to select the CLI copies. The loopback server must support the selected protocols.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import type { ChildProcess } from 'node:child_process'
import type { AgentEngine, LocalModelEntry } from '../shared/schema.ts'

const [, , baseUrl, model, ...flags] = process.argv
assert.ok(baseUrl && model, 'Supply a loopback URL and model id.')
const url = new URL(baseUrl)
assert.ok(['http:', 'https:'].includes(url.protocol) && ['127.0.0.1', '[::1]', 'localhost'].includes(url.hostname))
assert.ok(!url.username && !url.password && !url.search && !url.hash)
for (const key of Object.keys(process.env)) {
  if (/^(ANTHROPIC_|CLAUDE|CODEX_|OPENAI_|GOOGLE_|GEMINI_|PI_|CHILL_VIBE_)/i.test(key)) delete process.env[key]
}
const home = await mkdtemp(path.join(tmpdir(), 'cv-local-cli-'))
const workspacePath = path.join(home, '中文 workspace')
Object.assign(process.env, {
  HOME: home, USERPROFILE: home, CODEX_HOME: path.join(home, '.codex'),
  CLAUDE_CONFIG_DIR: path.join(home, '.claude'), CHILL_VIBE_DATA_DIR: path.join(home, 'data'),
  CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
})
const { launchProviderRun, resolveCommand, setProviderRuntimeSettingsOverride } = await import('../server/providers.ts')
const { ClaudeSessionPool } = await import('../server/claude-session-pool.ts')
const { chatRequestSchema } = await import('../shared/schema.ts')
const { createDefaultSettings, createLocalModelEntry } = await import('../shared/default-state.ts')
let spawned = 0
const pool = flags.includes('--pool') ? new ClaudeSessionPool({
  onProcessAcquired() { spawned++ }, onUnsolicited() {},
}) : null

async function check(harness: LocalModelEntry['harness'], agentEngine?: AgentEngine) {
  const cardId = randomUUID()
  const provider = harness === 'light' ? 'codex' : harness
  const entry = createLocalModelEntry({ id: 'test', model, harness, baseUrl })
  setProviderRuntimeSettingsOverride({ ...createDefaultSettings(), cliRoutingEnabled: false, localModelEntries: [entry] })
  const driver = agentEngine ? 'pi' : harness
  console.log(driver, harness, await resolveCommand(driver))
  const localHistory: { role: string; content: string }[] = []
  let sessionId: string | undefined
  const memory = '海星' + randomUUID().slice(0, 4)
  const tag = 'TEST-' + randomUUID().slice(0, 6)
  await writeFile(path.join(workspacePath, 'note.txt'), tag)
  const turns = [
    ['请记住完整代号「' + memory + '」，只回复“收到”，不用工具。', '收到'],
    ['上一条消息里「」中的完整代号是什么？原样回答，保留开头的汉字。', memory],
  ]
  // Codex shell commands can require approval on Windows even for a read.
  if (harness !== 'codex' || agentEngine) {
    turns.push(['请用工具读取工作区 note.txt，原样回复文件中的完整一行，保留前缀和连字符。', tag])
  }
  for (const [prompt, expected] of turns) {
    const request = chatRequestSchema.parse({
      provider, cardId, workspacePath, sessionId, prompt, model: '__local__:test', agentEngine,
      readOnly: true, disableSubagents: true, agentOutsideWorkspaceWriteEnabled: false,
      thinkingEnabled: false, language: 'zh-CN', crossProviderSkillReuseEnabled: false,
      systemPrompt: '请用简体中文回复。', localHistory: harness === 'light' ? localHistory : undefined,
    })
    const previous = sessionId
    let delta = '', final = '', tools = 0, size: number | undefined
    let child: ChildProcess | null = null
    let deadline: NodeJS.Timeout | undefined
    try {
      await new Promise<void>((done, fail) => {
        deadline = setTimeout(() => { child?.kill(); fail(new Error('Local turn timeout')) }, 180000)
        void launchProviderRun(request, {
          onSession(id) { sessionId = id },
          onLog() {},
          onDelta(s) { delta += s },
          onAssistantMessage(message) { final = message.content },
          onActivity(event) { if (event.kind === 'tool' || event.kind === 'command') tools++ },
          onContextUsage(usage) { if (usage.size) size = usage.size },
          onError(message) { fail(new Error(message)) },
          onDone() { done() },
        }, { claudeSessionPool: pool }).then(value => { child = value }, fail)
      })
    } finally {
      clearTimeout(deadline)
    }
    const content = final || delta
    console.log({ harness, agentEngine, content: content.slice(-100), tools, size, resumed: !!previous })
    assert.ok(content.includes(expected), 'Expected ' + expected + ', received ' + content.slice(-100))
    if (expected === tag) assert.ok(tools, 'Missing actual read activity')
    if (previous) assert.equal(sessionId, previous)
    if (harness !== 'light') assert.ok(sessionId)
    localHistory.push({ role: 'user', content: prompt }, { role: 'assistant', content })
  }
}
try {
  for (const dir of [workspacePath, process.env.CODEX_HOME!, process.env.CLAUDE_CONFIG_DIR!]) await mkdir(dir)
  await check('codex')
  await check('claude')
  if (pool) assert.equal(spawned, 1, 'Claude should reuse the process across turns')
  await check('light')
  if (flags.includes('--pi')) {
    await check('codex', 'pi')
    await check('codex', 'pi-chat')
    await check('claude', 'pi')
  }
} finally {
  pool?.dispose()
  setProviderRuntimeSettingsOverride(null)
  await rm(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
}

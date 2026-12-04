import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, existsSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

// 必须在加载 chat-manager / crash-logger 之前隔离数据目录，否则会写进真实 server.log。
const dataDir = mkdtempSync(path.join(os.tmpdir(), 'cv-empty-continue-'))
process.env.CHILL_VIBE_DATA_DIR = dataDir

const { ChatManager } = await import('../server/chat-manager.ts')
const { chatRequestSchema } = await import('../shared/schema.ts')
import type { ChatRequest } from '../shared/schema.ts'

const logPath = path.join(dataDir, 'logs', 'server.log')
const readLog = () => (existsSync(logPath) ? readFileSync(logPath, 'utf8') : '')

const waitFor = async (predicate: () => boolean, message: string, timeoutMs = 2_000) => {
  const deadline = Date.now() + timeoutMs
  while (!predicate() && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
  assert.equal(predicate(), true, message)
}

const buildChatRequest = (overrides: Partial<ChatRequest>): ChatRequest => ({
  provider: 'claude',
  workspacePath: os.tmpdir(),
  attachments: [],
  model: '',
  reasoningEffort: 'max',
  thinkingEnabled: true,
  planMode: false,
  language: 'zh-CN',
  systemPrompt: '',
  modelPromptRules: [],
  crossProviderSkillReuseEnabled: true,
  prompt: '',
  ...overrides,
})

test('schema keeps sendSource so the server can log it', () => {
  const parsed = chatRequestSchema.parse(buildChatRequest({ sessionId: 'sess-x', sendSource: 'stream-recovery' }))
  assert.equal(parsed.sendSource, 'stream-recovery')
})

test('blank resumed send logs which entry point produced the "Please continue." turn', async (t) => {
  const manager = new ChatManager({
    workspaceSnapshotter: async () => null,
    workspaceDiffer: async () => ({ files: [] }),
    providerLauncher: async () => null,
  })
  t.after(() => manager.closeAll())

  manager.createStream(
    buildChatRequest({ streamId: 's-blank', cardId: 'card-a', sessionId: 'sess-a', sendSource: 'auto-urge-settled:global' }),
  )
  manager.createStream(
    buildChatRequest({ streamId: 's-unknown', cardId: 'card-b', sessionId: 'sess-b' }),
  )
  // 有内容 / 没会话的发送不该记（不会变成 Please continue.）。
  manager.createStream(
    buildChatRequest({ streamId: 's-text', cardId: 'card-c', sessionId: 'sess-c', prompt: '修一下', sendSource: 'user' }),
  )
  manager.createStream(
    buildChatRequest({ streamId: 's-fresh', cardId: 'card-d', sendSource: 'user' }),
  )

  await waitFor(() => readLog().split('[chat-empty-continue]').length - 1 >= 2, 'empty-continue lines never written')
  await new Promise((resolve) => setTimeout(resolve, 100))

  const lines = readLog().split('\n').filter((line) => line.includes('[chat-empty-continue]'))
  assert.equal(lines.length, 2)
  assert.match(lines.find((line) => line.includes('s-blank')) ?? '', /"source":"auto-urge-settled:global"/)
  assert.match(lines.find((line) => line.includes('s-unknown')) ?? '', /"source":"unknown"/)
})

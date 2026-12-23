// node --import tsx scripts/probe-claude-signed-resume.mts <claude.exe>
// 真实 CLI + 隔离存档 + 回环上游：检查换档恢复时请求是否仍携带原签名，不验证上游计费。
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdtemp, readdir, rm } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { repairClaudeSessionForResume } from '../server/claude-session-repair.ts'
import { createClaudeTurnParser } from '../server/providers.ts'
import type { ChatRequest } from '../shared/schema.ts'

const exe = process.argv[2]
assert.ok(exe, 'provide Claude executable path')
const cwd = await mkdtemp(path.join(tmpdir(), 'signed-resume-'))
process.env.CHILL_VIBE_DATA_DIR = path.join(cwd, 'logs-home')
const id = randomUUID()
const signature = 'probe-' + randomUUID()
let rejection = ''
const turns: Array<{ effort: string; signed: boolean; answer: boolean }> = []
const server = createServer(async (req, res) => {
  if (!req.url?.match(/^\/v1\/messages(?:\?|$)/)) return void res.writeHead(404).end()
  let payload = ''
  for await (const chunk of req) payload += chunk
  const body = JSON.parse(payload)
  const main = JSON.stringify(body.messages).includes(id)
  if (main) {
    if (rejection) {
      res.writeHead(400, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ type: 'error', error: { type: 'invalid_request_error', message: rejection } }))
      return
    }
    const blocks = body.messages.flatMap((m: { role: string; content: unknown }) =>
      m.role === 'assistant' ? m.content : [])
    turns.push({
      effort: body.output_config?.effort,
      signed: blocks.some((b: { signature?: string }) => b.signature === signature),
      answer: blocks.some((b: { text?: string }) => b.text === 'probe-answer'),
    })
  }
  res.writeHead(200, { 'Content-Type': 'text/event-stream' })
  const emit = (type: string, fields = {}) =>
    res.write('event: ' + type + '\ndata: ' + JSON.stringify({ type, ...fields }) + '\n\n')
  emit('message_start', { message: {
    id: 'msg_' + randomUUID(), type: 'message', role: 'assistant', model: body.model,
    content: [], stop_reason: null, usage: { input_tokens: 10, output_tokens: 0 },
  } })
  emit('content_block_start', { index: 0, content_block: { type: 'thinking', thinking: '', signature: '' } })
  emit('content_block_delta', { index: 0, delta: { type: 'signature_delta', signature } })
  emit('content_block_stop', { index: 0 })
  emit('content_block_start', { index: 1, content_block: { type: 'text', text: '' } })
  emit('content_block_delta', { index: 1, delta: { type: 'text_delta', text: 'probe-answer' } })
  emit('content_block_stop', { index: 1 })
  emit('message_delta', { delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 4 } })
  emit('message_stop')
  res.end()
})
try {
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  assert.ok(address && typeof address !== 'string')
  const config = path.join(cwd, 'config')
  const env = {
    ANTHROPIC_BASE_URL: 'http://127.0.0.1:' + address.port,
    ANTHROPIC_API_KEY: 'sk-test', ANTHROPIC_AUTH_TOKEN: 'sk-test',
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1', CLAUDE_CONFIG_DIR: config,
  }
  const run = (resume: boolean) => promisify(execFile)(exe, [
    '-p', id + (resume ? ' continue' : ' start'), '--verbose', '--output-format', 'stream-json',
    '--model', 'claude-opus-5-6', '--effort', resume ? 'xhigh' : 'high',
    '--settings', JSON.stringify({ env }), '--setting-sources', '', '--tools', '',
    resume ? '--resume' : '--session-id', id,
  ], { cwd, timeout: 30000, windowsHide: true, env: { ...process.env, ...env, HOME: cwd, USERPROFILE: cwd } })
  await run(false)
  const name = (await readdir(config, { recursive: true })).find(n => path.basename(n) === id + '.jsonl')
  assert.ok(name)
  const repaired = await repairClaudeSessionForResume(id, () => path.join(config, name))
  await run(true)
  console.log({ repaired, turns })
  assert.deepEqual(turns, [
    { effort: 'high', signed: false, answer: false },
    { effort: 'xhigh', signed: true, answer: true },
  ])
  const reason = 'messages.1.content.0.thinking: each thinking block must contain thinking'
  for (const message of ['invalid metadata; previous API Error: 400 ' + reason, reason]) {
    rejection = message
    const failed = await run(true).catch((error: { stdout: string }) => error)
    const result = failed.stdout.split('\n').filter(Boolean).map(line => JSON.parse(line))
      .find(event => event.type === 'result')
    assert.ok(result?.is_error)
    console.log({ status: result.api_error_status, result: result.result, errors: result.errors })
    const parser = createClaudeTurnParser({
      request: { sessionId: id, provider: 'claude' } as ChatRequest,
      language: 'zh-CN', killChild: () => {},
      sink: {
        onSession: () => {}, onDelta: () => {}, onLog: () => {}, onAssistantMessage: () => {},
        onActivity: () => {}, onDone: () => {}, onError: () => {},
      },
    })
    parser.handleLine(JSON.stringify(result))
    const changed = await repairClaudeSessionForResume(id, () => path.join(config, name))
    assert.equal(changed, message === reason ? 2 : 0)
  }
  rejection = ''
  await run(true)
  assert.deepEqual(turns.at(-1), { effort: 'xhigh', signed: false, answer: true })
} finally {
  server.close()
  server.closeAllConnections()
  await rm(cwd, { recursive: true, force: true, maxRetries: 3 })
}

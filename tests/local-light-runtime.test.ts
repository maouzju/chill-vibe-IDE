import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import { createServer, type ServerResponse } from 'node:http'
import { once } from 'node:events'
import { createLocalModelEntry, createMessage } from '../shared/default-state.ts'
import { chatRequestSchema, type ChatRequest } from '../shared/schema.ts'
import { launchLightCli } from '../server/local-light.ts'
import { lightChatHistory } from '../src/chat-request-seeding.ts'
import type { StreamSink } from '../server/providers.ts'

type Body = {
  messages: { role: string; content: string; tool_call_id?: string; tool_calls?: unknown[] }[]
  tools?: { function: { name: string } }[]
  stream?: boolean
  reasoning_effort?: string
  chat_template_kwargs?: unknown
  max_tokens: number
}
const reply = (res: ServerResponse, content: string, finish_reason = 'stop') =>
  res.end(JSON.stringify({ choices: [{ message: { content }, finish_reason }] }))
const event = (delta: object, finish_reason: string | null = null) =>
  'data: ' + JSON.stringify({ choices: [{ index: 0, delta, finish_reason }] }) + '\r\n\r\n'
const call = (name: string, arg: string, id = 'abc') =>
  ({ id, type: 'function', function: { name, arguments: JSON.stringify({ arg }) } })

async function start(t: TestContext, respond: (res: ServerResponse, body: Body, index: number) => void,
  overrides: Partial<ChatRequest> = {}, window = 8192) {
  const bodies: Body[] = []
  const logs: string[] = []
  const deltas: string[] = []
  const readings: unknown[] = []
  const server = createServer(async (req, res) => {
    let data = ''
    for await (const part of req) data += part
    const body = JSON.parse(data)
    bodies.push(body)
    if (bodies.length > 8) return res.writeHead(500).end()
    respond(res, body, bodies.length - 1)
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  assert.ok(address && typeof address === 'object')
  const entry = createLocalModelEntry({ harness: 'light', model: 'small', contextSize: window, apiKey: 'own',
    baseUrl: 'http://127.0.0.1:' + address.port + '/v1' })
  const request = chatRequestSchema.parse({ provider: 'codex', workspacePath: process.cwd(),
    prompt: 'CURRENT', systemPrompt: 'PINNED', model: '__local__:light', ...overrides })
  type Result = { error?: string; reason?: string }
  let resolve!: (result: Result) => void
  const done = new Promise<Result>(finish => { resolve = finish })
  const sink: StreamSink = { onLog: s => logs.push(s), onSession() {}, onActivity() {}, onAssistantMessage() {},
    onDelta: s => deltas.push(s), onContextUsage: e => readings.push(e),
    onError: error => resolve({ error }), onDone: value => resolve({ reason: value?.turnStopReason }) }
  const child = launchLightCli(process.execPath, entry, request, sink)
  t.after(() => { if (child.exitCode === null) child.kill(); server.closeAllConnections(); server.close() })
  return { child, bodies, logs, deltas, readings, done }
}

test('keeps chat roles and presents example JSON without executing it', async t => {
  const example = '{"tool":"read","arg":"package.json"}'
  const stream = await start(t, (res, _, index) => reply(res, index ? 'unexpected' : example), {
    localHistory: [{ role: 'user', content: 'task' }, { role: 'assistant', content: 'prior' }],
  })
  assert.equal((await stream.done).error, undefined)
  assert.equal(stream.bodies.length, 1)
  assert.equal(stream.deltas.join(''), example)
  const body = stream.bodies[0]!
  assert.deepEqual(body.messages.map(row => row.role), ['system','user','assistant','user'])
  assert.ok(body.tools?.some(tool => tool.function.name === 'read'))
  assert.ok(!body.tools?.some(tool => tool.function.name.startsWith('web')))
})

test('SSE fragments assemble native calls, hide reasoning and preserve tool IDs and usage', async t => {
  const stream = await start(t, (res, _, i) => {
    res.writeHead(200, { 'Content-Type': 'text/event-stream' })
    if (!i) {
      res.write(event({ tool_calls: [{ index: 0, id: 'abc', type: 'function', function: { name: 'read', arguments: '{"arg":"pack' } }] }))
      res.end(event({ tool_calls: [{ index: 0, function: { arguments: 'age.json"}' } }] }, 'tool_calls') + 'data: [DONE]\n\n')
    } else {
      const bytes = Buffer.from(event({ reasoning_content: 'private' }) + event({ content: '你好' }) +
        event({ content: '世界' }, 'stop') + 'data: {"choices":[],"usage":{"prompt_tokens":81,"completion_tokens":9,"total_tokens":90}}\n\ndata: [DONE]\n\n')
      const cut = bytes.indexOf('你') + 1
      res.write(bytes.subarray(0, cut))
      res.end(bytes.subarray(cut))
    }
  })
  assert.equal((await stream.done).error, undefined)
  assert.equal(stream.bodies[0]?.stream, true)
  const messages = stream.bodies[1]!.messages
  assert.equal(messages.at(-2)?.role, 'assistant')
  assert.equal(messages.at(-1)?.tool_call_id, 'abc')
  assert.match(messages.at(-1)!.content, /chill-vibe-ide/)
  assert.deepEqual(stream.deltas, ['你好', '世界'])
  assert.deepEqual(stream.readings.at(-1), { used: 90, size: 8192 })
})

test('supports parallel calls without exposing a disabled network tool', async t => {
  const stream = await start(t, (res, _, i) => {
    if (i) return reply(res,'done')
    res.end(JSON.stringify({ choices: [{ message: { tool_calls: [
      call('list','.'), call('web_read','https://example.org','b'),
    ] }, finish_reason: 'tool_calls' }] }))
  })
  assert.equal((await stream.done).error, undefined)
  const messages = stream.bodies[1]!.messages
  assert.deepEqual(messages.slice(-2).map(m => m.tool_call_id), ['abc','b'])
  assert.match(messages.at(-2)!.content, /package.json/)
  assert.match(messages.at(-1)!.content, /denied/)
})

test('retries only explicitly rejected options and keeps disabled thinking when possible', async t => {
  const stream = await start(t, (res, body) => {
    if (body.tools) return res.writeHead(400).end('tools are not supported')
    if (body.chat_template_kwargs) return res.writeHead(422).end('unknown parameter chat_template_kwargs')
    if (body.stream) return res.writeHead(400).end('stream is not supported')
    return reply(res, 'ok')
  }, { thinkingEnabled: false })
  assert.equal((await stream.done).error, undefined)
  assert.equal(stream.bodies.length, 4)
  assert.equal(stream.bodies.at(-1)?.reasoning_effort, 'none')
  assert.equal(stream.deltas.join(''), 'ok')
})

test('truncated output is identified, broken streams never report success', async t => {
  const partial = await start(t, res => reply(res, 'part', 'length'))
  assert.equal((await partial.done).reason, 'max_tokens')
  const broken = await start(t, res => {
    res.writeHead(200, { 'Content-Type': 'text/event-stream' })
    res.end(event({ content: 'partial' }))
  })
  assert.ok((await broken.done).error)
  assert.equal(broken.bodies.length, 1)
})

test('preserves the start of long instructions when rebuilding history', () => {
  const content = 'ORIGINAL TASK ' + 'a'.repeat(20000) + ' END'
  assert.equal(lightChatHistory([createMessage('user', content)])[0]?.content, content)
})

test('stopping while streaming closes the active HTTP request without another inference', { timeout: 5000 }, async t => {
  let closed = false
  const stream = await start(t, res => {
    res.on('close', () => { closed = true })
    res.writeHead(200, { 'Content-Type': 'text/event-stream' })
    res.write(event({ content: 'first' }))
  })
  const waitFor = async (condition: () => boolean) => {
    for (let i = 0; i < 100 && !condition(); i++) await new Promise(resolve => setTimeout(resolve, 20))
    assert.ok(condition())
  }
  await waitFor(() => stream.deltas.length > 0)
  stream.child.kill()
  await waitFor(() => closed)
  assert.equal(stream.bodies.length, 1)
  assert.ok((await stream.done).error)
})

test('truncated or unconfirmed tool calls never execute', async t => {
  const stream = await start(t, (res, _, i) => {
    if (i) return reply(res, 'unexpected')
    res.writeHead(200, { 'Content-Type': 'text/event-stream' })
    res.end(event({ tool_calls: [call('read', 'package.json')] }) + 'data: [DONE]\n\n')
  })
  assert.ok((await stream.done).error)
  assert.equal(stream.bodies.length, 1)
})

test('long tool results include a byte cursor fit for the next read', async t => {
  const stream = await start(t, (res, _, i) => {
    if (i) return reply(res, 'done')
    res.end(JSON.stringify({ choices: [{ message: { tool_calls: [call('read', 'package.json')] }, finish_reason: 'tool_calls' }] }))
  }, {}, 2048)
  assert.equal((await stream.done).error, undefined)
  const text = stream.bodies.at(-1)!.messages.at(-1)!.content
  const match = /([\s\S]*)\n\[offset=(\d+)\]$/.exec(text)
  assert.ok(match)
  assert.equal(Number(match[2]), Buffer.byteLength(match[1]!))
})

test('text fallback only invokes explicitly prefixed tools, without leaking calls into the answer', async t => {
  const stream = await start(t, (res, _, i) => {
    if (i === 0) return res.writeHead(400).end('model does not support tools')
    if (i === 1) return reply(res, 'CV_TOOL {"tool":"read","arg":"package.json"}')
    return reply(res,'ok')
  })
  assert.equal((await stream.done).error, undefined)
  assert.match(stream.bodies.at(-1)!.messages.at(-1)!.content, /chill-vibe-ide/)
  assert.equal(stream.deltas.join(''), 'ok')
})

test('does not leak inline thinking, even when the markers straddle frames', async t => {
  const stream = await start(t, res => {
    res.writeHead(200, { 'Content-Type': 'text/event-stream' })
    res.end(event({ content: '<thi' }) + event({ content: 'nk>private</th' }) +
      event({ content: 'ink>\nanswer' }, 'stop') + 'data: [DONE]\n\n')
  })
  assert.equal((await stream.done).error, undefined)
  assert.equal(stream.deltas.join('').trim(), 'answer')
})

test('transport cap still preserves the opening task across hundreds of messages', () => {
  const history = lightChatHistory([createMessage('user', 'ORIGINAL TASK'),
    ...Array.from({ length: 300 }, (_, i) => createMessage('assistant', 'reply ' + i))])
  assert.equal(history[0]?.content, 'ORIGINAL TASK')
  assert.equal(history.at(-1)?.content, 'reply 299')
  assert.ok(history.length <= 200)
})

test('keeps calls even when whitespace and tool data share one frame', async t => {
  const stream = await start(t, (res, _, i) => {
    if (i) return reply(res, 'done')
    res.writeHead(200, { 'Content-Type': 'text/event-stream' })
    res.end(event({ content: ' ', tool_calls: [call('list','.')] }, 'tool_calls') + 'data: [DONE]\n\n')
  })
  assert.equal((await stream.done).error, undefined)
  assert.equal(stream.bodies.at(-1)?.messages.at(-1)?.role, 'tool')
  assert.equal(stream.deltas.join(''), 'done')
})

test('authentication and missing model failures explain the next step without retrying or leaking the body', async t => {
  for (const code of [401, 404]) {
    const stream = await start(t, res => res.writeHead(code).end('private diagnostic'), { language: 'zh-CN' })
    const result = await stream.done
    assert.equal(stream.bodies.length, 1)
    assert.match(result.error!, code === 401 ? /密钥/ : /模型名/)
    assert.doesNotMatch(result.error!, /private diagnostic/)
  }
})

test('transport budget counts separators and never truncates a single fitting message', () => {
  const task = '中'.repeat(260000)
  assert.equal(lightChatHistory([createMessage('user', task)])[0]?.content.length, task.length)
  const rows = lightChatHistory([createMessage('user', task), createMessage('assistant', 'a'.repeat(500000))])
  assert.ok(rows.reduce((sum, row) => sum + row.content.length, 0) <= 262144)
})

for (const finish of [null, 'length', 'stop']) {
  test('fallback tool requires completion: ' + finish, async t => {
    const stream = await start(t, (res, body, i) => {
      if (body.tools) return res.writeHead(400).end('tools are not supported')
      if (i > 1) return reply(res, 'done')
      res.writeHead(200, { 'Content-Type': 'text/event-stream' })
      res.end(event({ content: 'CV_TOOL {"tool":"list","arg":"."}' }, finish) + 'data: [DONE]\n\n')
    })
    assert.equal(Boolean((await stream.done).error), finish !== 'stop')
    assert.equal(stream.bodies.length, finish === 'stop' ? 3 : 2)
    assert.doesNotMatch(stream.deltas.join(''), /CV_TOOL/)
  })
}

test('server overflow retry keeps the opening goal', async t => {
  const stream = await start(t, (res, _, i) => i ? reply(res, 'done') : res.writeHead(400).end('context too long'), {
    localHistory: [{ role: 'user', content: 'Opening goal' }, { role: 'assistant', content: 'next?' }],
  })
  assert.equal((await stream.done).error, undefined)
  assert.match(JSON.stringify(stream.bodies[1]?.messages), /Opening goal/)
})

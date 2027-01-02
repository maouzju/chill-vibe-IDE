import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import { createServer, type ServerResponse } from 'node:http'
import { once } from 'node:events'
import { createLocalModelEntry, createMessage } from '../shared/default-state.ts'
import { chatRequestSchema, type ChatRequest, type StreamActivity } from '../shared/schema.ts'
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
  overrides: Partial<ChatRequest> = {}, window: number | 'auto' = 8192) {
  const bodies: Body[] = []
  const logs: string[] = []
  const activities: StreamActivity[] = []
  const deltas: string[] = []
  const readings: unknown[] = []
  const server = createServer(async (req, res) => {
    let data = ''
    for await (const part of req) data += part
    if (window === 'auto' && req.url !== '/v1/chat/completions') {
      return res.end(JSON.stringify(req.url === '/v1/models' ? { data: [{ id: 'small', max_context_length: 65536 }] } : {}))
    }
    const body = JSON.parse(data)
    bodies.push(body)
    if (bodies.length > 24) return res.writeHead(500).end()
    respond(res, body, bodies.length - 1)
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  assert.ok(address && typeof address === 'object')
  const entry = createLocalModelEntry({ harness: 'light', model: 'small', contextSize: window === 'auto' ? undefined : window, apiKey: 'own',
    baseUrl: 'http://127.0.0.1:' + address.port + '/v1' })
  const request = chatRequestSchema.parse({ provider: 'codex', workspacePath: process.cwd(),
    prompt: 'CURRENT', systemPrompt: 'PINNED', model: '__local__:light', ...overrides })
  type Result = { error?: string; reason?: string }
  let resolve!: (result: Result) => void
  const done = new Promise<Result>(finish => { resolve = finish })
  const sink: StreamSink = { onLog: s => logs.push(s), onSession() {}, onActivity: e => activities.push(e), onAssistantMessage() {},
    onDelta: s => deltas.push(s), onContextUsage: e => readings.push(e),
    onError: error => resolve({ error }), onDone: value => resolve({ reason: value?.turnStopReason }) }
  const child = launchLightCli(process.execPath, entry, request, sink)
  t.after(() => { if (child.exitCode === null) child.kill(); server.closeAllConnections(); server.close() })
  return { child, bodies, activities, logs, deltas, readings, done }
}

const askList = (res: ServerResponse) => res.end(JSON.stringify({ choices: [
  { message: { tool_calls: [call('list', '.')] }, finish_reason: 'tool_calls' },
] }))

test('auto sends capacity only to usage and emits native Read with a path, never a byte offset as a line', async t => {
  const stream = await start(t, (res, _, i) => {
    if (i) return reply(res, 'done')
    const read = call('read', 'package.json')
    read.function.arguments = JSON.stringify({ arg: 'package.json', offset: 128 })
    res.end(JSON.stringify({ choices: [{ message: { tool_calls: [read] }, finish_reason: 'tool_calls' }] }))
  }, { language: 'zh-CN' }, 'auto')
  assert.equal((await stream.done).reason, 'end_turn')
  assert.deepEqual(stream.logs, [])
  assert.deepEqual(stream.readings[0], { size: 65536 })
  const tool = stream.activities[0]
  assert.ok(tool?.kind === 'tool')
  assert.equal(tool.toolName, 'Read')
  assert.equal(tool.inline, true)
  assert.match(tool.summary, /读取 package.json/)
  assert.deepEqual(tool.toolInput, { file_path: 'package.json' })
  assert.doesNotMatch(JSON.stringify(tool), /chill-vibe-ide|第 129 行/)
})

test('failed reads and compaction never publish file contents or summaries as tool arguments', async t => {
  const stream = await start(t, (res, _, i) => {
    if (i > 1) return reply(res, 'ok')
    const tool = i ? call('compact', 'private text') : call('read', '../forbidden')
    res.end(JSON.stringify({ choices: [{ message: { tool_calls: [tool] }, finish_reason: 'tool_calls' }] }))
  }, { language: 'zh-CN' })
  assert.equal((await stream.done).reason, 'end_turn')
  assert.match(JSON.stringify(stream.activities[0] ?? {}), /失败/)
  assert.equal(stream.activities[0]?.status, 'failed')
  assert.equal(new Set(stream.activities.map(a => a.itemId)).size, 2)
  assert.doesNotMatch(JSON.stringify(stream.activities), /private text|forbidden/)
})

test('a repeated call finishes with the existing evidence and cannot run again', async t => {
  const stream = await start(t, (res, body) => body.tools ? askList(res) : reply(res, 'done'))
  assert.equal((await stream.done).reason, 'end_turn')
  assert.equal(stream.bodies.length, 3)
  assert.match(JSON.stringify(stream.bodies.at(-1)?.messages), /package.json/)
  assert.equal(stream.activities.filter(a => a.kind === 'tool' && a.toolName === 'List').length, 1)
  const stubborn = await start(t, askList)
  assert.ok((await stubborn.done).error)
  assert.equal(stubborn.bodies.length, 3)
  assert.equal(stubborn.activities.filter(a => a.kind === 'tool' && a.toolName === 'List').length, 1)
})

test('a stream window rejection shrinks the request without consuming a tool round', async t => {
  const stream = await start(t, (res, body, i) => {
    if (!i) {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' })
      return res.end('data: {"error":{"code":"context_length_exceeded"}}\n\n')
    }
    if (!body.tools) return reply(res, 'finished')
    res.end(JSON.stringify({ choices: [{ message: { tool_calls: [call('find', 'absent' + i, 'id' + i)] }, finish_reason: 'tool_calls' }] }))
  })
  assert.equal((await stream.done).reason, 'end_turn')
  assert.equal(stream.bodies.length, 18)
  assert.ok(stream.bodies[1]!.max_tokens < stream.bodies[0]!.max_tokens)
  assert.match(JSON.stringify(stream.bodies.at(-1)?.messages), /absent16/)
  assert.equal(stream.deltas.join(''), 'finished')
})

test('context rejection after visible output is never retried', async t => {
  const stream = await start(t, res => {
    res.writeHead(200, { 'Content-Type': 'text/event-stream' })
    res.end(event({ content: 'partial' }) + 'data: {"error":{"code":"context_length_exceeded"}}\n\n')
  })
  assert.ok((await stream.done).error)
  assert.equal(stream.bodies.length, 1)
})

test('a smaller server can still accept a shortened last tool result', async t => {
  const stream = await start(t, (res, _, i) => {
    if (!i) return askList(res)
    if (i === 1) return res.writeHead(400).end('request (56756 tokens) exceeds the available context size (8192 tokens), try increasing it')
    return reply(res, 'done')
  })
  assert.equal((await stream.done).reason, 'end_turn')
  assert.ok(stream.bodies[2]!.messages.at(-1)!.content.length < stream.bodies[1]!.messages.at(-1)!.content.length)
  assert.equal(stream.bodies[2]!.messages.at(-1)!.tool_call_id, 'abc')
})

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
  assert.deepEqual(stream.activities, [], 'compatibility notices must not count as tool calls')
  assert.ok(stream.logs.length)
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

test('history contains clean chat text instead of synthetic answer numbers', async t => {
  const stream = await start(t, res => reply(res, 'ok'), {
    localHistory: [{ role: 'user', content: 'question' }, { role: 'assistant', content: 'answer' }],
  })
  assert.equal((await stream.done).reason, 'end_turn')
  assert.deepEqual(stream.bodies[0]!.messages.slice(1).map(m => m.content), ['question', 'answer', 'CURRENT'])
})

test('a long question can fit a small window without the optional tools', async t => {
  const prompt = 'Question '.repeat(310)
  const stream = await start(t, res => reply(res, 'answer'), { prompt }, 2048)
  assert.equal((await stream.done).reason, 'end_turn')
  assert.equal(stream.bodies[0]!.tools, undefined)
  assert.equal(stream.bodies[0]!.messages.at(-1)?.content, prompt)
})

test('small window keeps usable paired evidence when parallel tools would overflow', async t => {
  const stream = await start(t, (res, _, i) => {
    if (i) return reply(res, 'answer')
    res.end(JSON.stringify({ choices: [{ message: { tool_calls: Array.from({ length: 8 }, (_, index) =>
      call('read', 'package.json', 'call-' + index)) }, finish_reason: 'tool_calls' }] }))
  }, { systemPrompt: 'Use files. '.repeat(45) }, 2048)
  assert.equal((await stream.done).reason, 'end_turn')
  const messages = stream.bodies[1]!.messages
  assert.match(JSON.stringify(messages), /chill-vibe/)
  const ids = messages.flatMap(m => m.tool_calls ?? []).map(c => (c as { id: string }).id)
  assert.ok(ids.length)
  assert.deepEqual(messages.filter(m => m.role === 'tool').map(m => m.tool_call_id), ids)
})

test('a first streamed rejection of native tools switches to text without leaking the error', async t => {
  const stream = await start(t, (res, body) => {
    if (!body.tools) return reply(res, 'answer')
    res.writeHead(200, { 'Content-Type': 'text/event-stream' })
    res.end('data: {"error":{"code":"invalid_request_error","message":"model does not support tools"}}\n\n')
  })
  assert.equal((await stream.done).reason, 'end_turn')
  assert.deepEqual(stream.deltas, ['answer'])
  assert.equal(stream.bodies.length, 2)
})

test('streamed errors cannot replay partial text even when tools are unsupported', async t => {
  const stream = await start(t, res => {
    res.writeHead(200, { 'Content-Type': 'text/event-stream' })
    res.end(event({ content: 'partial' }) + 'data: {"error":{"message":"model does not support tools"}}\n\n')
  })
  assert.ok((await stream.done).error)
  assert.equal(stream.bodies.length, 1)
})

test('auto corrects a reported window after a numeric service rejection', async t => {
  const stream = await start(t, (res, _, i) => {
    if (!i) return res.writeHead(400).end('request (11340 tokens) exceeds the available context size (4096 tokens), try increasing it')
    res.end(JSON.stringify({ usage: { total_tokens: 512 }, choices: [{ message: { content: 'done' }, finish_reason: 'stop' }] }))
  }, {}, 'auto')
  assert.equal((await stream.done).reason, 'end_turn')
  assert.ok(stream.bodies[1]!.max_tokens <= 1024)
  assert.deepEqual(stream.readings.at(-1), { used: 512, size: 4096 })
})

test('legacy light budget notices stay out of the transcript and only marked tool logs change', async () => {
  const { buildRenderableMessages } = await import('../src/components/chat-card-parsing.ts')
  const log = (s: string) => createMessage('system', s, { kind: 'log', driver: 'light' })
  const user = createMessage('user', '上下文预算：131,072 token (/v1/models)')
  const items = buildRenderableMessages([user, log(user.content), log('工具 · read'), log('Context budget: 8,192 token')])
  assert.equal(items.length, 2)
  assert.equal(items[0]?.type, 'message')
  assert.equal(items[1]?.type, 'tool-group')
})

import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { lightChatHistory } from '../src/chat-request-seeding.ts'
import { createDefaultSettings, createLocalModelEntry, createMessage } from '../shared/default-state.ts'
import { chatRequestSchema, localModelEntrySchema } from '../shared/schema.ts'
import { buildLocalModelOptions } from '../shared/models.ts'
import { launchProviderRun, resolveProviderRuntime, setProviderRuntimeSettingsOverride } from '../server/providers.ts'

const entry = { id: 'light', model: 'small', harness: 'light' as const, contextSize: 2048,
  contextMode: 'summary' as const, webEnabled: true, baseUrl: '', apiKey: 'own', label: '' }

test('light settings survive schema, restore and picker', () => {
  assert.deepEqual(createLocalModelEntry(localModelEntrySchema.parse(entry)), entry)
  assert.equal(buildLocalModelOptions([entry])[0]?.provider, 'codex')
})

async function runLight(t: TestContext, replies: (string | number | { tool: string; arg: string })[], mode: 'summary' | 'trim' = 'summary',
  metadata?: Record<string, unknown>) {
  const requests: string[] = []
  const server = createServer(async (req, res) => {
    let body = ''
    for await (const part of req) body += part
    if (req.url !== '/v1/chat/completions') {
      assert.ok(metadata, 'manual selection should not probe')
      assert.equal(req.headers.authorization, 'Bearer own')
      res.end(JSON.stringify(metadata[req.url!] ?? {}))
      return
    }
    requests.push([req.url, req.headers.authorization, body].join(' '))
    const reply = replies.shift()
    if (typeof reply === 'number') res.writeHead(reply).end('context too long')
    else if (typeof reply === 'object') res.end(JSON.stringify({ choices: [{ finish_reason: 'tool_calls',
      message: { tool_calls: [{ id: 'call-' + requests.length, type: 'function', function: {
        name: reply.tool, arguments: JSON.stringify({ arg: reply.arg }),
      } }] } }] }))
    else res.end(JSON.stringify({ choices: [{ message: { content: reply } }] }))
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => { server.close(); setProviderRuntimeSettingsOverride(null) })
  const address = server.address()
  assert.ok(address && typeof address === 'object')
  const local = createLocalModelEntry({ ...entry, contextSize: metadata ? undefined : entry.contextSize, contextMode: mode, baseUrl: 'http://127.0.0.1:' + address.port })
  assert.equal(local.harness, 'light')
  setProviderRuntimeSettingsOverride({ ...createDefaultSettings(), localModelEntries: [local] })
  const request = chatRequestSchema.parse({ provider: 'codex', workspacePath: process.cwd(),
    model: '__local__:light', prompt: 'CURRENT', systemPrompt: 'PINNED', networkAccessEnabled: false,
    localHistory: [{ role: 'user', content: '旧'.repeat(9000) }, { role: 'assistant', content: 'recent' }] })
  let output = ''
  await new Promise<void>((resolve, reject) => {
    void launchProviderRun(request, {
      onDelta: s => { output += s }, onDone: () => resolve(), onError: s => reject(new Error(s)),
      onLog() {}, onSession() {}, onActivity() {}, onAssistantMessage() {},
    }).catch(reject)
  })
  assert.equal(output, 'finished')

  for (const body of requests) {
    assert.match(body, /^\/v1\/chat\/completions Bearer own .*"model":"small"/)
    if (!metadata) assert.doesNotMatch(body, /web_search|旧{2000}/)
  }
  return requests
}

test('light CLI summarizes, reads, prunes selected context and continues on the same endpoint', async t => {
  const requests = await runLight(t, ['old decision', { tool: 'read', arg: 'package.json' },
    { tool: 'prune', arg: '1' }, 'finished'])
  assert.equal(requests.length, 4)
  assert.match(requests[1]!, /old decision/)
  assert.match(requests[2]!, /chill-vibe/)
  assert.doesNotMatch(requests[3]!, /old decision/)
  assert.match(requests[3]!, /PINNED.*CURRENT/)
})

test('trim avoids summary requests and compact replaces only the working memory', async t => {
  const requests = await runLight(t, [{ tool: 'compact', arg: 'carry forward' }, 'finished'], 'trim')
  assert.equal(requests.length, 2)
  assert.match(requests[0]!, /recent/)
  assert.match(requests[0]!, /Original task: 旧/)
  assert.doesNotMatch(requests[0]!, /旧{2000}/)
  assert.match(requests[1]!, /PINNED.*carry forward.*CURRENT/)
  assert.doesNotMatch(requests[1]!, /recent/)
})

test('failed summary and a smaller actual server window leave the question intact', async t => {
  const requests = await runLight(t, [503, 400, 'finished'])
  assert.equal(requests.length, 3)
  assert.match(requests[1]!, /recent/)
  assert.doesNotMatch(requests[2]!, /recent/)
  assert.match(requests[2]!, /PINNED.*CURRENT/)
})

test('tools reject traversal, hidden files and web actions when network is disabled', async t => {
  const requests = await runLight(t, [
    { tool: 'read', arg: '../package.json' }, { tool: 'read', arg: '.git/config' },
    { tool: 'web_read', arg: 'https://example.org/' }, 'finished',
  ], 'trim')
  assert.equal(requests[3]!.match(/Tool failed or denied/g)?.length, 3)
})

test('light history keeps the latest dialogue in order, excluding hidden reasoning and logs', () => {
  const history = lightChatHistory([
    createMessage('user', 'task'),
    createMessage('assistant', 'reason', { kind: 'reasoning' }),
    createMessage('system', 'status'),
    createMessage('assistant', 'answer'),
  ])
  assert.deepEqual(history, [{ role: 'user', content: 'task' }, { role: 'assistant', content: 'answer' }])
})

test('automatic budget uses the loaded Ollama model, including the implicit latest tag', async t => {
  const requests = await runLight(t, ['finished'], 'trim', {
    '/api/ps': { models: [{ name: 'other', context_length: 2048 }, { name: 'small:latest', context_length: 65536 }] },
  })
  assert.match(requests[0]!, /旧{9000}/)
})

test('automatic budget respects an actual window smaller than the model maximum', async t => {
  const requests = await runLight(t, ['finished'], 'trim', {
    '/api/v1/models': { models: [{ key: 'small', max_context_length: 131072,
      loaded_instances: [{ id: 'small', config: { context_length: 4096 } }] }] },
  })
  assert.match(requests[0]!, /"max_tokens":1024/)
})

test('unloaded Ollama model respects its configured num_ctx', async t => {
  const requests = await runLight(t, ['finished'], 'trim', {
    '/api/ps': { models: [] },
    '/api/show': { parameters: 'num_ctx 12288', model_info: { 'test.context_length': 131072 } },
  })
  assert.match(requests[0]!, /"max_tokens":3072/)
})

test('compatible endpoint uses only the selected model metadata', async t => {
  const requests = await runLight(t, ['finished'], 'trim', {
    '/v1/models': { data: [{ id: 'other', max_model_len: 4096 }, { id: 'small', max_model_len: 32768 }] },
  })
  assert.match(requests[0]!, /旧{9000}/)
})

test('unreported window adapts to the request and reduces history on overflow', async t => {
  const requests = await runLight(t, [400, 'finished'], 'trim', {})
  assert.match(requests[0]!, /旧{9000}/)
  assert.match(requests[1]!, /Original task: 旧{1,171}…/)
  assert.doesNotMatch(requests[1]!, /旧{172}/)
  assert.match(requests[1]!, /recent.*CURRENT/)
})

test('local Ollama setting is bounded by the selected model capacity', async t => {
  const previous = process.env.OLLAMA_CONTEXT_LENGTH
  t.after(() => {
    if (previous === undefined) delete process.env.OLLAMA_CONTEXT_LENGTH
    else process.env.OLLAMA_CONTEXT_LENGTH = previous
  })
  process.env.OLLAMA_CONTEXT_LENGTH = '65536'
  const requests = await runLight(t, ['finished'], 'trim', {
    '/api/ps': { models: [] },
    '/api/show': { model_info: { 'test.context_length': 8192 } },
  })
  assert.match(requests[0]!, /"max_tokens":2048/)
  assert.match(requests[0]!, /Original task: 旧/)
  assert.doesNotMatch(requests[0]!, /旧{2000}/)
})

test('missing local model stops before handing off to a native account', async t => {
  setProviderRuntimeSettingsOverride(createDefaultSettings())
  t.after(() => setProviderRuntimeSettingsOverride(null))
  let failure = ''
  const request = chatRequestSchema.parse({ provider: 'codex', workspacePath: process.cwd(), language: 'en',
    model: '__local__:removed', prompt: 'local only', disableSubagents: true, crossProviderSkillReuseEnabled: false,
    attachments: [{ id: 'fixture.wav', fileName: 'fixture.wav', mimeType: 'audio/wav', sizeBytes: 1 }] })
  const child = await launchProviderRun(request, {
    onError: s => { failure = s }, onDone() {}, onDelta() {}, onLog() {}, onSession() {}, onActivity() {}, onAssistantMessage() {},
  })
  assert.equal(child, null)
  assert.match(failure, /local model unavailable/i)
})

test('local runtime cannot switch endpoints after a turn has selected its route', async t => {
  const selected = createLocalModelEntry({ ...entry, harness: 'codex', baseUrl: 'http://127.0.0.1:8000/v1' })
  const options = { localModelId: selected.id, model: selected.model, expectedEntry: selected }
  t.after(() => setProviderRuntimeSettingsOverride(null))
  for (const localModelEntries of [[], [{ ...selected, baseUrl: 'http://127.0.0.1:8080/v1' }]]) {
    setProviderRuntimeSettingsOverride({ ...createDefaultSettings(), localModelEntries })
    await assert.rejects(resolveProviderRuntime('codex', options), /Local model unavailable/)
  }
})

test('single model server prefers its runtime n_ctx over advertised training capacity', async t => {
  const requests = await runLight(t, ['finished'], 'trim', {
    '/v1/models': { data: [{ id: 'small', context_length: 131072 }] },
    '/props': { default_generation_settings: { n_ctx: 4096 } },
  })
  assert.match(requests[0]!, /"max_tokens":1024/)
})

test('a copied Chat Completions URL is not doubled by the lightweight route', async t => {
  const selected = createLocalModelEntry({ ...entry, baseUrl: 'http://127.0.0.1:8000/v1/chat/completions/' })
  setProviderRuntimeSettingsOverride({ ...createDefaultSettings(), localModelEntries: [selected] })
  t.after(() => setProviderRuntimeSettingsOverride(null))
  const route = await resolveProviderRuntime('codex', { localModelId: selected.id, expectedEntry: selected })
  assert.equal(route.lightRoute?.baseUrl, 'http://127.0.0.1:8000/v1')
})

test('changing a local driver updates live and archived cards in both directions', async () => {
  const { createDefaultState, createSessionHistoryEntry, getFirstPane } = await import('../shared/default-state.ts')
  const { ideReducer } = await import('../src/state.ts')
  let state = createDefaultState(process.cwd())
  const column = state.columns[0]!
  const cardId = getFirstPane(column.layout).activeTabId
  const card = () => state.columns[0]!.cards[cardId]!
  state.settings.localModelEntries = [{ ...entry, harness: 'claude' }]
  const model = buildLocalModelOptions([entry])[0]!.model
  state = ideReducer(state, { type: 'selectCardModel', columnId: column.id, cardId, provider: 'claude', model })
  card().messages = [createMessage('user', 'keep')]
  card().sessionId = 'old'
  state.sessionHistory = [createSessionHistoryEntry(card(), column.workspacePath)!]
  for (const harness of ['light', 'claude'] as const) {
    state = ideReducer(state, { type: 'upsertLocalModelEntry', entry: { ...entry, harness } })
    for (const row of [card(), state.sessionHistory[0]!]) {
      assert.equal(row.provider, harness === 'light' ? 'codex' : 'claude')
      assert.equal(row.sessionId, undefined)
      assert.equal(row.messages[0]?.content, 'keep')
    }
  }
})

test('automatic budget prefers the smaller runtime context over a catalog maximum', async t => {
  const requests = await runLight(t, ['finished'], 'trim', {
    '/v1/models': { data: [{ id: 'small', max_model_len: 131072, context_length: 8192 }] },
  })
  assert.match(requests[0]!, /"max_tokens":2048/)
  assert.doesNotMatch(requests[0]!, /旧{9000}/)
})

test('a cold Ollama training maximum is not a loaded window', async t => {
  const previous = process.env.OLLAMA_CONTEXT_LENGTH
  delete process.env.OLLAMA_CONTEXT_LENGTH
  t.after(() => { if (previous !== undefined) process.env.OLLAMA_CONTEXT_LENGTH = previous })
  const requests = await runLight(t, ['finished'], 'trim', {
    '/api/ps': { models: [] }, '/api/show': { model_info: { 'test.context_length': 131072 } },
  })
  assert.ok(requests[0]!.includes('"max_tokens":2048'))
  assert.ok(!requests[0]!.includes('旧'.repeat(9000)))
})

import assert from 'node:assert/strict'
import test from 'node:test'
import { chatRequestSchema, type ChatRequest, type StreamAgentsActivity } from '../shared/schema.ts'
import { createCrossProviderRuntime, crossProviderTokenEnv, registerClaudeAgentPanel } from '../server/cross-provider-mcp.ts'
import type { StreamSink } from '../server/providers.ts'

const parent = (overrides: Partial<ChatRequest> = {}) => chatRequestSchema.parse({
  provider: 'claude', workspacePath: 'D:/work', model: 'claude-fable-5-2', prompt: '用 6.3astra 分组',
  cardId: 'card', sessionId: 'parent', profileId: 'parent-profile', streamId: 'stream', reasoningEffort: 'max',
  computerUseEnabled: true, desktopControlEnabled: true, confidentCloseEnabled: true,
  attackPatternProtectionEnabled: true, memoryBudget: { minFreeGb: 8, minCommitGb: 2 }, ...overrides,
})
const sink = (updates: StreamAgentsActivity[] = []): StreamSink => ({
  onActivity: a => { if (a.kind === 'agents') updates.push(a) },
  onDelta() { assert.fail('child text leaked') }, onSession() { assert.fail('child session leaked') },
  onAssistantMessage() { assert.fail('child answer leaked') }, onDone() {}, onError() {}, onLog() {},
})
type Runtime = NonNullable<Awaited<ReturnType<typeof createCrossProviderRuntime>>>
const rpc = (r: Runtime, method: string, params: object = {}, token = r.env[crossProviderTokenEnv], headers = {}) =>
  fetch(r.url, { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + token, ...headers },
    body: JSON.stringify({ jsonrpc: '2.0', id: 42, method, params }) })
const call = async (r: Runtime, name: string, args: object, error = false) => {
  const response = await rpc(r, 'tools/call', { name, arguments: args })
  assert.equal(response.status, 200)
  const { result } = await response.json()
  const text = result.content[0].text
  assert.equal(Boolean(result.isError), error, text)
  return error ? text : JSON.parse(text)
}
const astra = { model: '6.3astra', prompt: '检查关卡一', reasoning_effort: 'high' }

test('Claude delegation keeps each block of the final message, except retracted blocks', async t => {
  const r = await createCrossProviderRuntime(parent({ provider: 'codex' }), sink(), async (_, child) => {
    child.onDelta('progress', 'msg_old:text:0')
    child.onDelta('A', 'msg_final:text:0')
    child.onDelta('B', 'msg_final:text:0')
    child.onDelta('C', 'msg_final:text:2')
    child.onDelta('discard', 'msg_final:text:3')
    child.onAssistantMessage({ itemId: 'msg_final:text:3', content: '' })
    child.onDone({ turnStopReason: 'end_turn' })
    return { kill: () => true }
  })
  assert.ok(r)
  t.after(r.dispose)
  const result = await call(r, 'delegate', { tasks: [{ model: 'haiku', prompt: 'Review.' }] })
  assert.equal(result.results[0].answer, 'AB\nC')
})

test('Claude → Astra + Gemini: validate the whole batch, isolate child context, join concurrent answers once', async t => {
  const updates: StreamAgentsActivity[] = []
  const requests: ChatRequest[] = []
  const children: StreamSink[] = []
  const r = await createCrossProviderRuntime(parent(), sink(updates), async (request, child) => {
    requests.push(request)
    children.push(child)
    if (children.length === 2) {
      children[0].onSession('child')
      children[0].onDelta('旧', 'a')
      children[0].onAssistantMessage({ itemId: 'a', content: '新结果' })
      children[0].onDone()
      child.onError('CLI offline')
    }
    return { kill: () => true }
  })
  assert.ok(r)
  t.after(r.dispose)
  assert.match(r.instruction, /chill_vibe_agents/)
  assert.match(r.instruction, /gpt-6\.3-astra/)
  const listing = await (await rpc(r, 'tools/list')).json()
  assert.deepEqual(listing.result.tools.map((x: { name: string }) => x.name), ['delegate', 'wait'])
  for (const invalid of [{ model: 'fake' }, { model: 'opus' }, { model: '__git_tool__' }, { model: 'gpt-6.2-astra' },
    { prompt: '   ' }, { workspacePath: 'D:/' }, { provider: 'claude' }, { reasoning_effort: 'bogus' }]) {
    await call(r, 'delegate', { tasks: [astra, { ...astra, ...invalid }] }, true)
  }
  assert.equal(requests.length, 0)
  const result = await call(r, 'delegate', { tasks: [astra, { model: 'flash', prompt: '检查二' }] })
  assert.deepEqual(requests.map(c => [c.provider, c.model]), [['codex', 'gpt-6.3-astra'], ['gemini', 'gemini-3.8-flash']])
  assert.equal(requests[0].reasoningEffort, 'high')
  for (const c of requests) {
    assert.equal(c.workspacePath, parent().workspacePath)
    assert.equal(c.attackPatternProtectionEnabled, true)
    assert.deepEqual(c.memoryBudget, parent().memoryBudget)
    assert.equal(c.disableSubagents, true)
    for (const key of ['cardId', 'sessionId', 'profileId', 'streamId', 'adminAccess',
      'computerUseEnabled', 'desktopControlEnabled', 'confidentCloseEnabled'] as const) {
      assert.ok(!c[key], key)
    }
    assert.deepEqual(c.attachments, [])
    assert.doesNotMatch(c.systemPrompt, /chill_vibe_agents/)
  }
  assert.equal(result.results[0].answer, '新结果')
  assert.match(result.results[1].error, /CLI offline/)
  assert.ok(updates.some(a => a.agents.filter(x => x.status === 'running').length === 2))
  assert.deepEqual(updates.at(-1)?.agents.map(x => [x.status, x.model]), [['completed', 'gpt-6.3-astra'], ['errored', 'gemini-3.8-flash']])
})

test('Codex and Gemini can call Claude; bounded waits reuse jobs and reject foreign batches or tokens', async t => {
  const children: StreamSink[] = []
  const start = async (provider: 'codex' | 'gemini') => {
    const r = await createCrossProviderRuntime(parent({ provider, language: 'en' }), sink(), async (req, child) => {
      assert.equal(req.provider, 'claude')
      assert.equal(req.model, 'claude-haiku-5-5')
      children.push(child)
      return { kill: () => true }
    }, { waitMs: 10 })
    assert.ok(r)
    t.after(r.dispose)
    assert.match(r.instruction, /claude-haiku-5-5/)
    return r
  }
  const a = await start('codex')
  const b = await start('gemini')
  assert.equal((await rpc(a, 'tools/list', {}, 'wrong')).status, 403)
  assert.equal((await rpc(a, 'tools/list', {}, undefined, { origin: 'https://example.org' })).status, 403)
  for (const r of [a, b]) {
    const running = await call(r, 'delegate', { tasks: [{ model: 'haiku', prompt: 'Review.' }] })
    assert.equal(running.status, 'running')
    await call(r === a ? b : a, 'wait', { batchId: running.batchId }, true)
    const child = children.at(-1)!
    if (r === a) child.onDelta('checked')
    child.onDone()
    const result = await call(r, 'wait', { batchId: running.batchId })
    if (r === a) assert.equal(result.results[0].answer, 'checked')
    else assert.ok(result.results[0].error, 'empty answer not successful')
  }
  assert.equal(children.length, 2)
  a.dispose()
  assert.equal((await rpc(a, 'tools/list')).status, 403)
})

test('restricted or non-card requests do not expose delegation', async () => {
  for (const patch of [{ cardId: undefined }, { planMode: true }, { readOnly: true }, { disableSubagents: true },
    { sandboxMode: 'read-only' }, { sandboxMode: 'workspace-write' }, { approvalPolicy: 'on-request' },
    { networkAccessEnabled: false }, { origin: 'auto-compact' } ] as const) {
    assert.equal(await createCrossProviderRuntime(parent(patch), sink(), async () => assert.fail()), null)
  }
})

test('pooled turns keep the native panel, use a fresh task scope and do not forward tool bodies or CLI secrets', async t => {
  const child = {}
  const panels: StreamAgentsActivity[] = []
  const native = registerClaudeAgentPanel(child, a => panels.push(a))
  const activity: StreamAgentsActivity = {
    kind: 'agents', itemId: 'agent-status:claude', status: 'completed', view: 'status',
    agents: [{ threadId: 'native', status: 'running' }],
  }
  const secret = 'sk-private-test-0123456789'
  const launch = async (_: ChatRequest, cb: StreamSink) => {
    native(activity)
    cb.onActivity({ kind: 'tool', itemId: 't', status: 'completed', toolName: 'Read', summary: secret })
    cb.onError('401 Authorization: Bearer ' + secret)
    return null
  }
  const a = await createCrossProviderRuntime(parent(), sink(), launch)
  assert.ok(a)
  a.bindClaudeProcess(child)
  a.dispose()
  assert.equal((await rpc(a, 'tools/list')).status, 403)
  const b = await createCrossProviderRuntime(parent(), sink(), launch)
  assert.ok(b)
  t.after(b.dispose)
  b.bindClaudeProcess(child)
  a.dispose()
  const result = await call(a, 'delegate', { tasks: [astra] })
  assert.match(result.results[0].error, /401/)
  assert.doesNotMatch(JSON.stringify([panels, result]), new RegExp(secret))
  assert.equal(panels.at(-1)?.agents[0].threadId, 'native')
  assert.equal(panels.at(-1)?.agents[1].usage?.toolUses, 1)
  b.dispose()
  assert.equal((await rpc(a, 'tools/list')).status, 403)
})

test('batch admission is atomic; spawn failure, refusal, and pending work cannot masquerade as success', async t => {
  let calls = 0
  const r = await createCrossProviderRuntime(parent(), sink(), async (_, cb) => {
    calls++
    if (calls === 1) throw new Error('missing CLI')
    cb.onDelta('partial')
    cb.onDone(calls === 2 ? { turnStopReason: 'refusal' } : { completion: 'background-pending' })
    return { kill: () => true }
  }, { concurrency: 1 })
  assert.ok(r)
  t.after(r.dispose)
  await call(r, 'delegate', { tasks: [astra, astra] }, true)
  assert.equal(calls, 0)
  for (const expected of [/missing CLI/, /refusal/, /Non-terminal/]) {
    const result = await call(r, 'delegate', { tasks: [astra] })
    assert.match(result.results[0].error, expected)
    assert.equal(result.results[0].answer, undefined)
  }
})

test('stop cancels running and late-starting children once and ignores stale results', async () => {
  const updates: StreamAgentsActivity[] = []
  let killed = 0
  let release!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  let count = 0
  let late!: StreamSink
  const r = await createCrossProviderRuntime(parent(), sink(updates), async (_, child) => {
    if (++count === 2) { late = child; await gate }
    return { kill: () => { killed++; return true } }
  }, { waitMs: 10 })
  assert.ok(r)
  const running = await call(r, 'delegate', { tasks: [astra, astra] })
  assert.equal(running.status, 'running')
  r.dispose()
  r.dispose()
  assert.equal(killed, 1)
  release()
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(killed, 2)
  late.onDelta('too late')
  late.onDone()
  assert.deepEqual(updates.at(-1)?.agents.map(x => x.status), ['interrupted', 'interrupted'])
})

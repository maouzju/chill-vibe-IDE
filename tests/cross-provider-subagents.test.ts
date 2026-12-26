import assert from 'node:assert/strict'
import test from 'node:test'
import { spawnSync } from 'node:child_process'
import { buildClaudeBatchHoldHookCommand } from '../server/claude-batch-hold.ts'
import { mkdtemp, readdir, rm, readFile, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { createCard, createDefaultState, createSessionHistoryEntry } from '../shared/default-state.ts'
import { archiveHistoryEntry, prepareIdleArchive, publishIdleArchives, saveDockArchive, saveState } from '../server/state-store.ts'
import { hideInternalSessionHistoryEntries } from '../server/session-history-catalog.ts'
import { chatRequestSchema, type ChatRequest, type StreamAgentsActivity } from '../shared/schema.ts'
import { toClaudeEffortFlagValue } from '../shared/reasoning.ts'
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

test('uncollected batches never become a successful or background-pending turn', async t => {
  for (const provider of ['claude', 'gemini', 'codex'] as const) {
    const updates: StreamAgentsActivity[] = []
    const events: string[] = []
    let cb!: StreamSink
    const r = (await createCrossProviderRuntime(parent({ provider, language: 'en' }), {
      ...sink(updates), onDone: () => events.push('done'),
      onError: (message, _, recovery) => {
        assert.equal(recovery?.recoverable, false)
        events.push(message)
      },
    }, async (_, child) => {
      cb = child
      return { kill: () => true }
    }, { waitMs: 5 }))!
    t.after(r.dispose)
    const task = provider === 'codex' ? { model: 'haiku', prompt: 'test' } : astra
    assert.equal((await call(r, 'delegate', { tasks: [task] })).status, 'running')
    if (provider === 'gemini') { cb.onDelta('done'); cb.onDone() }
    r.sink.onDone({ completion: 'background-pending' })
    assert.equal(events.length, 1)
    assert.match(events[0]!, /before collecting/)
    assert.equal(updates.at(-1)?.agents[0]?.status, provider === 'gemini' ? 'completed' : 'interrupted')
  }
})

test('late cancellation cannot replace the next pooled panel; ending before first reply is not success', async t => {
  const child = {}
  const panels: StreamAgentsActivity[] = []
  registerClaudeAgentPanel(child, a => panels.push(a))
  const events: string[] = []
  const start = async (name: string, processRuntime?: Runtime) => {
    const r = (await createCrossProviderRuntime(parent(), {
      ...sink(), onDone: () => events.push('done'), onError: () => events.push('error'),
    }, async () => ({ kill: () => true }), { waitMs: 5 }))!
    t.after(r.dispose)
    r.bindClaudeProcess(child)
    await call(processRuntime ?? r, 'delegate', { tasks: [{ ...astra, name }] })
    return r
  }
  const old = await start('old')
  const next = await start('new', old)
  old.dispose()
  assert.equal(panels.at(-1)?.agents[0]?.nickname, 'new')
  next.dispose()

  let started!: () => void
  const gate = new Promise<void>(resolve => { started = resolve })
  const r = (await createCrossProviderRuntime(parent(), {
    ...sink(), onDone: () => events.push('done'), onError: () => events.push('error'),
  }, async () => { started(); return { kill: () => true } }))!
  t.after(r.dispose)
  const reply = rpc(r, 'tools/call', { name: 'delegate', arguments: { tasks: [astra] } })
  await gate
  r.sink.onDone()
  assert.equal((await reply).status, 403)
  assert.deepEqual(events, ['error'])
})

test('native settlement preserves delegated results until the next pooled turn', async t => {
  const child = {}
  const panels: StreamAgentsActivity[] = []
  const native = registerClaudeAgentPanel(child, a => panels.push(a))
  const start = async () => {
    const r = (await createCrossProviderRuntime(parent(), sink(), async (_, cb) => {
      cb.onDelta('result')
      cb.onDone()
      return { kill: () => true }
    }))!
    t.after(r.dispose)
    r.bindClaudeProcess(child)
    return r
  }
  const a = await start()
  const empty = { kind: 'agents', itemId: 'agent-status:claude', status: 'completed', view: 'status', agents: [] } as const
  native({ ...empty, agents: [{ threadId: 'native', status: 'running' }] })
  await call(a, 'delegate', { tasks: [astra] })
  a.sink.onDone()
  native({ ...empty, agents: [] })
  assert.deepEqual(panels.at(-1)?.agents.map(x => x.status), ['completed'])
  await start()
  native({ ...empty, agents: [] })
  assert.deepEqual(panels.at(-1)?.agents, [])
})

test('Claude Stop returns outstanding batches to the same turn once, even after child completion', async t => {
  const children: StreamSink[] = []
  const start = async () => {
    const r = await createCrossProviderRuntime(parent(), sink(), async (_, cb) => {
      children.push(cb)
      return { kill: () => true }
    }, { waitMs: 5 })
    assert.ok(r)
    t.after(r.dispose)
    return r
  }
  const child = {}
  const a = await start()
  const dir = await mkdtemp(path.join(os.tmpdir(), 'cv-stop-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const hold = path.join(dir, 'test.hold')
  a.bindClaudeProcess(child, hold)
  const hook = buildClaudeBatchHoldHookCommand(hold)
  const stop = () => spawnSync(hook.command, hook.args, { env: { ...process.env, ...a.env }, encoding: 'utf8', timeout: 5000, windowsHide: true })
  a.dispose()
  const b = await start()
  b.bindClaudeProcess(child, hold)
  const send = () => call(a, 'delegate', { tasks: [astra] })
  const x = await send()
  const y = await send()
  children[0]!.onDelta('ok')
  children[0]!.onDone()
  a.dispose()
  const blocked = stop()
  assert.equal(blocked.status, 2, blocked.stderr)
  assert.ok(blocked.stderr.includes(x.batchId) && blocked.stderr.includes(y.batchId))
  assert.equal(stop().status, 0)
  assert.equal((await call(a, 'wait', { batchId: y.batchId })).status, 'running')
  assert.equal((await call(a, 'wait', { batchId: x.batchId })).status, 'done')
  const remaining = stop()
  assert.ok(remaining.stderr.includes(y.batchId) && !remaining.stderr.includes(x.batchId))
  await send()
  b.dispose()
  assert.equal(stop().status, 0)
})

test('delegated Claude defaults to medium through CLI conversion and preserves explicit tiers', async t => {
  const updates: StreamAgentsActivity[] = []
  const flags: Array<string | null> = []
  const r = (await createCrossProviderRuntime(parent({ provider: 'gemini', model: 'gemini-3.8-flash' }), sink(updates), async (req, child) => {
    flags.push(toClaudeEffortFlagValue(req.model, req.reasoningEffort, req.thinkingEnabled === false))
    child.onDelta('ok')
    child.onDone()
    return { kill: () => true }
  }))!
  t.after(() => r.dispose())
  await call(r, 'delegate', { tasks: [
    ...['fable', 'opus', 'sonnet', 'claude-haiku-5-5'].map(model => ({ model, prompt: '检查' })),
    { model: 'fable', prompt: '检查', reasoning_effort: 'high' },
    { model: 'opus', prompt: '检查', reasoning_effort: 'max' },
  ] })
  const expected = ['medium', 'medium', 'medium', 'medium', 'high', 'max']
  assert.deepEqual(flags, expected)
  assert.deepEqual(updates.at(-1)?.agents.map(agent => agent.reasoningEffort), expected)
})

test('delegated Codex defaults to medium in child requests and activity, respecting explicit effort', async t => {
  const updates: StreamAgentsActivity[] = []
  const requests: ChatRequest[] = []
  const r = (await createCrossProviderRuntime(parent(), sink(updates), async (req, child) => {
    requests.push(req)
    child.onDone()
    return { kill: () => true }
  }))!
  t.after(() => r.dispose())
  await call(r, 'delegate', { tasks: [
    ...['6.3astra', 'gpt-6.2-sol', 'gpt-6-luna', 'gemini-3.8-flash'].map(model => ({ model, prompt: '检查' })),
    { ...astra, reasoning_effort: 'low' }, astra,
  ] })
  const expected = ['medium', 'medium', 'medium', 'auto', 'low', 'high']
  assert.deepEqual(requests.map(req => req.reasoningEffort), expected)
  assert.deepEqual(updates.at(-1)?.agents.map(agent => agent.reasoningEffort), expected)
})

test('explicit child profiles: scoped discovery, same-provider twins and atomic batch rejection', async t => {
  const settings = createDefaultState('').settings
  const profile = { name: '同名', apiKey: 'secret', baseUrl: 'https://private.invalid' }
  settings.providerProfiles.claude.profiles = [
    { ...profile, id: 'a' }, { ...profile, id: 'b' }, { ...profile, id: 'empty', apiKey: ' ' },
  ]
  settings.providerProfiles.codex.profiles = [{ ...profile, id: 'login', apiKey: '', authMode: 'cli-login' }]
  const requests: ChatRequest[] = []
  const r = (await createCrossProviderRuntime(parent(), sink(), async (req, s) => {
    requests.push(req)
    s.onDelta('ok')
    s.onDone()
    return { kill: () => true }
  }, { getSettings: () => settings }))!
  t.after(() => r.dispose())
  const twins = ['a', 'b'].map(profileId => ({ model: 'opus', prompt: '检查', profileId }))
  const login = { ...astra, profileId: 'login' }
  for (const profileId of ['missing', 'empty', 'login', ' ']) {
    await call(r, 'delegate', { tasks: [login, { ...twins[0], profileId }] }, true)
  }
  assert.equal(requests.length, 0)
  assert.deepEqual(await call(r, 'list_profiles', { provider: 'claude' }),
    twins.map(({ profileId }) => ({ profileId, name: '同名' })))
  const results = (await call(r, 'delegate', { tasks: [...twins, login] })).results
  assert.deepEqual(requests.map(req => req.profileId), ['a', 'b', 'login'])
  assert.deepEqual(results.map((row: { profileId: string }) => row.profileId), ['a', 'b', 'login'])
  settings.providerProfiles.claude.profiles.push({ ...profile, id: 'a', name: '另一账户' })
  assert.deepEqual(await call(r, 'list_profiles', { provider: 'claude' }), [{ profileId: 'b', name: '同名' }])
  await call(r, 'delegate', { tasks: twins }, true)
  settings.providerProfiles.claude.profiles = [{ ...profile, id: 'a' }]
  await call(r, 'delegate', { tasks: twins }, true)
  assert.equal(requests.length, 3)
})

test('project archive tools: lazy, scoped, paged, read-only and revoked after a turn', async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'project-archive-'))
  const before = process.env.CHILL_VIBE_DATA_DIR
  process.env.CHILL_VIBE_DATA_DIR = dir
  t.after(async () => {
    if (before === undefined) delete process.env.CHILL_VIBE_DATA_DIR
    else process.env.CHILL_VIBE_DATA_DIR = before
    await rm(dir, { recursive:true, force:true })
  })
  const workspacePath = path.join(dir,'project')
  const otherProject = path.join(workspacePath,'sub')
  const start = async (provider: ChatRequest['provider']) => {
    const turn = await createCrossProviderRuntime(parent({provider, workspacePath}), sink(), async () => assert.fail('not a delegation'))
    assert.ok(turn)
    t.after(turn.dispose)
    return turn
  }
  const a = await start('codex')
  const listing = await (await rpc(a, 'tools/list')).json()
  assert.ok(listing.result.tools.some((tool: {name:string}) => tool.name === 'search_archived_chats'))
  assert.deepEqual(await readdir(dir), [])
  const state = createDefaultState(workspacePath)
  const card = createCard('archived example')
  card.draft = 'PRIVATE-DRAFT'
  card.messages = Array.from({length:520}, (_, i) => ({id:'m'+i, role:'user' as const, createdAt:new Date().toISOString(),
    content:i === 2 ? '蓝莓调整' + 'x'.repeat(20000) + 'end-of-message' : 'sent '+i}))
  const manual = createSessionHistoryEntry(card, workspacePath)!
  card.messages[3]!.meta = {kind:'command',structuredData:JSON.stringify({
    kind:'command', output:'y'.repeat(3000)+'ORIGINAL-COMMAND-OUTPUT'+'z'.repeat(3000),
  })}
  state.sessionHistory = [manual]
  const dock = createDefaultState(workspacePath).columns[0]!
  dock.docked = true
  dock.cards = {[card.id]:card}
  state.archivedDocks = [await saveDockArchive(dock, dir)]
  await saveState(state)
  await archiveHistoryEntry(manual.id,dir)
  const auto = await prepareIdleArchive({card,workspacePath,language:'en'},dir)
  assert.ok(auto)
  const otherArchive = await prepareIdleArchive({card:{...card,title:'OTHER-PROJECT'},workspacePath:otherProject,language:'en'},dir)
  await publishIdleArchives([auto,otherArchive!],dir)
  const file = path.join(dir, 'state.json')
  const saved = await readFile(file, 'utf8')
  const reg = path.join(dir, 'history-archive-index.json')
  const registry = await readFile(reg, 'utf8')
  await call(a,'search_archived_chats',{query:'蓝莓', workspacePath:otherProject},true)
  await call(a,'read_archived_chat',{ref:manual.id},true)
  const search = await call(a,'search_archived_chats',{query:'蓝莓调整'})
  assert.deepEqual(search.matches.map((m:{kind:string})=>m.kind).sort(), ['dock','idle','manual'])
  assert.doesNotMatch(JSON.stringify(search),/PRIVATE-DRAFT|OTHER-PROJECT|end-of-message/)
  assert.deepEqual((await call(a,'search_archived_chats',{query:'PRIVATE-DRAFT'})).matches,[])
  const other = await start('claude')
  for (const match of search.matches) {
    const result = await call(a,'read_archived_chat',{ref:match.ref})
    assert.match(result.messages[0].content,/蓝莓调整/)
    assert.ok(JSON.stringify(result).length < 16000)
    assert.doesNotMatch(JSON.stringify(result),/PRIVATE-DRAFT/)
    assert.ok(result.next)
    const continuation = await call(a,'read_archived_chat',{ref:match.ref,...result.next})
    assert.equal(continuation.messages[0].content,'x'.repeat(10000))
    const tool = await call(a,'read_archived_chat',{ref:match.ref,start:3,part:'tool'})
    assert.match(tool.messages[0].content,/ORIGINAL-COMMAND-OUTPUT/)
    const tail = await call(a,'read_archived_chat',{ref:match.ref, start:519})
    assert.equal(tail.messages[0].content,'sent 519')
    await call(other,'read_archived_chat',{ref:match.ref},true)
  }
  assert.equal(await readFile(file, 'utf8'),saved)
  assert.equal(await readFile(reg, 'utf8'),registry)
  assert.equal((await readdir(path.join(dir,'auto-archive-backups'))).length,2)
  await hideInternalSessionHistoryEntries({entryId:auto.id,provider:auto.provider,dataDir:dir})
  await call(a,'read_archived_chat',{ref:search.matches.find((m:{kind:string})=>m.kind==='idle').ref},true)
  const gemini = await start('gemini')
  assert.doesNotMatch(gemini.instruction, /PRIVATE-DRAFT|archived example|蓝莓调整/)
  assert.equal((await call(gemini,'search_archived_chats',{query:'蓝莓调整'})).matches.length,2)
  await writeFile(reg, '[]')
  await call(a,'read_archived_chat',{ref:search.matches.find((m:{kind:string})=>m.kind==='manual').ref},true)
  a.dispose()
  assert.equal((await rpc(a,'tools/list')).status,403)
})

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
  const listing = await (await rpc(r, 'tools/list')).json()
  assert.match(listing.result.tools.find((tool: {name:string}) => tool.name === 'delegate').description, /gpt-6\.3-astra/)
  assert.doesNotMatch(r.instruction, /gpt-6\.3-astra/)
  assert.match(r.instruction, /ToolSearch/)
  assert.deepEqual(listing.result.tools.map((x: { name: string }) => x.name),
    ['delegate', 'wait', 'list_profiles', 'search_archived_chats', 'read_archived_chat'])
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
    const list = await (await rpc(r, 'tools/list')).json()
    assert.match(list.result.tools.find((tool:{name:string}) => tool.name === 'delegate').description,/claude-haiku-5-5/)
    assert.doesNotMatch(r.instruction, /claude-haiku-5-5/)
    if (provider === 'codex') assert.match(r.instruction,/tool_search/)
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
  assert.ok((panels.at(-1)?.agents[1].usage?.durationMs ?? -1) >= 0)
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

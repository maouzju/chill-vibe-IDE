// node --import tsx scripts/probe-cross-provider-subagents.mjs
// Real CLI processes; only synthetic turns, local mock model endpoints and isolated homes.
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { randomUUID } from 'node:crypto'

const root = await mkdtemp(path.join(tmpdir(), 'cv-delegate-'))
const workspacePath = path.join(root, 'workspace')
Object.assign(process.env, {
  HOME: root, USERPROFILE: root, CHILL_VIBE_DATA_DIR: path.join(root, 'data'),
  CLAUDE_CONFIG_DIR: path.join(root, '.claude'), CODEX_HOME: path.join(root, '.codex'),
  GEMINI_CLI_HOME: root, CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
})
for (const key of ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'OPENAI_API_KEY', 'GEMINI_API_KEY',
  'GEMINI_CLI_SYSTEM_SETTINGS_PATH', 'GEMINI_CLI_SYSTEM_DEFAULTS_PATH', 'CLAUDECODE']) delete process.env[key]
await Promise.all([workspacePath, process.env.CLAUDE_CONFIG_DIR, process.env.CODEX_HOME].map(p => mkdir(p)))
const { createDefaultSettings } = await import('../shared/default-state.ts')
const { resolveClaudeAgentAliasModels } = await import('../shared/models.ts')
const { chatRequestSchema } = await import('../shared/schema.ts')
const { launchProviderRun, setProviderRuntimeSettingsOverride } = await import('../server/providers.ts')
const { ClaudeSessionPool } = await import('../server/claude-session-pool.ts')
const { geminiSseProxyPool } = await import('../server/gemini-sse-proxy.ts')
let spawns = 0
const pool = new ClaudeSessionPool({ onProcessAcquired: () => spawns++, onUnsolicited() {} })
const name = 'mcp__chill_vibe_agents__delegate'
const ignoreStop = process.argv.includes('--ignore-stop')
const earlyStop = ignoreStop || process.argv.includes('--early-stop')
const waitName = 'mcp__chill_vibe_agents__wait'
const geminiName = 'mcp_chill_vibe_agents_delegate'
let turn
const sse = (res, type, data) => res.write('event: ' + type + '\ndata: ' + JSON.stringify({ type, ...data }) + '\n\n')
const server = createServer(async (req, res) => {
  let raw = ''
  for await (const chunk of req) raw += chunk
  const codex = req.url.endsWith('/responses')
  const gemini = req.url.includes('streamGenerateContent')
  const claude = req.url.startsWith('/v1/messages') && !req.url.includes('count_tokens')
  if (!claude && !codex && !gemini) return res.writeHead(404).end()
  const body = JSON.parse(raw)
  const parent = raw.includes(turn.marker)
  const task = !parent && turn.tasks.find(t => raw.includes(t.prompt))
  // The model must be able to read the directory on demand, not just
  // successfully call an ID injected by this fixture.
  if (parent && (claude || gemini)) {
    const delegate = body.tools?.flatMap(t => t.functionDeclarations ?? t)
      .find(t => t.name === (gemini ? geminiName : name))
    if (delegate) turn.catalogued = turn.tasks.every(task => delegate.description?.includes(task.model))
  }
  const model = gemini ? req.url.split('/models/')[1].split(':')[0] : body.model
  const args = { tasks: turn.tasks }
  const dispatch = parent && !turn.sent
  if (dispatch && !claude) turn.sent = true
  if (dispatch && claude) {
    console.log('Agent:', body.tools?.find(t => t.name === 'Agent')?.input_schema.properties.model?.enum)
    turn.listed = body.tools?.some(t => t.name === name)
  }
  if (dispatch && gemini) turn.listed = body.tools?.some(t => t.functionDeclarations?.some(f => f.name === geminiName))
  if (parent && !dispatch) {
    turn.received = [...turn.answers.values()].every(answer => raw.includes(answer))
    if (!turn.received) console.log('Tool output:', JSON.stringify((body.input ?? body.messages ?? body.contents).at(-1)).slice(-550))
  }
  if (task) {
    if (earlyStop) await new Promise(resolve => setTimeout(resolve, 43000))
    turn.models.push(model)
    if (task.profileId) {
      turn.routes.set(task.profileId, req.url === '/' + task.profileId + '/v1/responses'
        && req.headers.authorization === 'Bearer mock-' + task.profileId)
    }
    if (raw.includes('chill_vibe_agents')) turn.recursive = true
  }
  const text = task ? turn.answers.get(task.prompt) : 'ok'
  res.writeHead(200, { 'content-type': 'text/event-stream' })
  if (gemini) {
    const part = dispatch && turn.listed ? { functionCall: { name: geminiName, args } } : { text }
    const frame = { candidates: [{ content: { role: 'model', parts: [part] }, finishReason: 'STOP' }],
      usageMetadata: { promptTokenCount: 5, candidatesTokenCount: 2, totalTokenCount: 7 } }
    return res.end('data: ' + JSON.stringify(frame) + '\n\n')
  }
  if (codex) {
    const message = dispatch ? {
      type: 'custom_tool_call', namespace: 'functions', name: 'exec', call_id: 'call_123', id: 'ctc_123',
      input: '// @exec: {"yield_time_ms": 60000}\n' +
        'const catalog = ALL_TOOLS.find(t => t.name === "' + name + '")?.description;\n' +
        'const request = ' + JSON.stringify(args) + ';\n' +
        'if (!request.tasks.every(task => catalog?.includes(task.model))) throw Error("Missing delegate catalog");\n' +
        'text(await tools.' + name + '(request))',
    } : { type: 'message', role: 'assistant', id: 'msg_123', status: 'completed', content: [{ type: 'output_text', text }] }
    sse(res, 'response.created', { response: { id: 'resp_1', status: 'in_progress', output: [] } })
    sse(res, 'response.output_item.added', { output_index: 0, item: { ...message, content: [] } })
    if (!dispatch) sse(res, 'response.output_text.delta', { output_index: 0, content_index: 0, item_id: message.id, delta: text })
    sse(res, 'response.output_item.done', { output_index: 0, item: message })
    sse(res, 'response.completed', { response: { id: 'resp_1', status: 'completed', output: [message] } })
    return res.end()
  }
  const search = dispatch && !turn.searched && !turn.listed && body.tools?.some(t => t.name === 'ToolSearch')
  const reminder = earlyStop && parent && !turn.received && raw.match(/Do not resubmit or defer: ([a-f0-9-]{36})/)?.[1]
  const batchId = !ignoreStop && reminder
  const useTool = batchId || (dispatch && (turn.listed || search || turn.searched))
  const content = useTool ? { type: 'tool_use', id: 'toolu_' + randomUUID(), name: search ? 'ToolSearch' : batchId ? waitName : name, input: {} } : { type: 'text', text: '' }
  const toolArgs = search ? { query: 'select:' + name + (earlyStop ? ',' + waitName : '') } : batchId ? { batchId } : args
  if (reminder) turn.blocked = true
  if (search) turn.searched = true
  else if (dispatch) turn.sent = true
  const delta = useTool ? { type: 'input_json_delta', partial_json: JSON.stringify(toolArgs) } : { type: 'text_delta', text }
  sse(res, 'message_start', { message: { id: 'msg_' + randomUUID(), role: 'assistant', type: 'message', model,
    content: [], usage: { input_tokens: 10, output_tokens: 0 } } })
  sse(res, 'content_block_start', { index: 0, content_block: content })
  sse(res, 'content_block_delta', { index: 0, delta })
  sse(res, 'content_block_stop', { index: 0 })
  sse(res, 'message_delta', { delta: { stop_reason: useTool ? 'tool_use' : 'end_turn', stop_sequence: null }, usage: { output_tokens: 10 } })
  sse(res, 'message_stop', {})
  res.end()
})
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
const url = 'http://127.0.0.1:' + server.address().port
const settings = createDefaultSettings()
for (const provider of ['claude', 'codex', 'gemini']) settings.providerProfiles[provider] = {
  activeProfileId: provider, profiles: [{ id: provider, name: provider, apiKey: 'mock', baseUrl: provider === 'codex' ? url + '/v1' : url }],
}
const profiles = ['route-a', 'route-b']
for (const id of profiles) settings.providerProfiles.codex.profiles.push({
  id, name: id, apiKey: 'mock-' + id, baseUrl: url + '/' + id + '/v1',
})
setProviderRuntimeSettingsOverride(settings)
const run = async (provider, model, targets, options = {}) => {
  const tasks = targets.map((model, i) => ({ model, profileId: options.profiles?.[i], prompt: '仅回复探针结果 ' + randomUUID() }))
  turn = { tasks, marker: randomUUID(), models: [], routes: new Map(), answers: new Map(tasks.map(t => [t.prompt, randomUUID()])) }
  const request = chatRequestSchema.parse({ provider, model, workspacePath, cardId: 'test-parent',
    sessionId: options.sessionId, prompt: '跨模型派发 ' + turn.marker, systemPrompt: 'Probe.', crossProviderSkillReuseEnabled: false })
  let child, sessionId
  const updates = []
  let timeout
  try {
    await new Promise((resolve, reject) => {
      timeout = setTimeout(() => { child?.kill(); reject(new Error('CLI timeout')) }, 60000)
      launchProviderRun(request, {
        onSession(id) { sessionId = id }, onDelta() {}, onAssistantMessage() {}, onLog: m => console.log(m.slice(0, 220)),
        onActivity: a => { if (a.kind === 'agents') updates.push(a) },
        onDone: resolve, onError: m => reject(new Error(m)),
      }, { claudeSessionPool: options.pool }).then(handle => { child = handle }, reject)
    })
    console.log(provider, '→', turn.models, 'answers returned:', turn.received)
    assert.deepEqual(turn.models.sort(), [...targets].sort())
    for (const id of options.profiles ?? []) assert.equal(turn.routes.get(id), true, id + ' endpoint and credential')
    assert.ok(!turn.recursive)
    assert.ok(turn.received)
    if (provider !== 'codex') assert.ok(turn.catalogued, 'target models missing from delegate description')
    if (earlyStop) assert.ok(turn.blocked)
    assert.ok(updates.some(a => a.agents.filter(x => x.status === 'running').length === targets.length))
    assert.deepEqual(updates.at(-1).agents.filter(x => x.status === 'completed').map(x => x.model), targets)
    return sessionId
  } finally {
    clearTimeout(timeout)
  }
}
try {
  const astra = 'gpt-6.3-astra'
  const flash = 'gemini-3.8-flash'
  const sonnet = resolveClaudeAgentAliasModels().find(entry => entry.alias === 'sonnet').option.model
  if (ignoreStop) {
    await assert.rejects(run('claude', sonnet, [astra], { pool }), /before collecting|没能取回全部子任务结果/)
    assert.ok(turn.blocked && !turn.received)
    console.log('Ignored Stop: reported missing results instead of success')
  } else if (earlyStop) {
    await run('claude', sonnet, [astra], { pool })
  } else {
    await run('claude', sonnet, [astra])
    const sessionId = await run('claude', sonnet, [astra, astra], { pool, profiles })
    assert.ok(sessionId)
    assert.equal(await run('claude', sonnet, [flash], { sessionId, pool }), sessionId)
    assert.equal(spawns, 1, 'pooled Claude CLI should be reused')
    await run('codex', astra, [astra, astra], { profiles })
    await run('codex', astra, [sonnet, flash])
    await run('gemini', flash, [astra, sonnet])
  }
} finally {
  pool.dispose()
  server.close()
  server.closeAllConnections()
  await geminiSseProxyPool.dispose()
  setProviderRuntimeSettingsOverride(null)
  await rm(root, { recursive: true, force: true, maxRetries: 8, retryDelay: 300 })
}

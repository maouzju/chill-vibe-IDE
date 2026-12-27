// node --import tsx scripts/probe-pi-harness.mts  (Pi 1.12.0 on PATH)
// All model traffic terminates on the loopback fixture. No login or cloud quota.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { createServer } from 'node:http'
import { mkdtemp, mkdir, readFile, rm, writeFile, readdir } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { once } from 'node:events'
import type { ChatRequest, ProviderTurnUsage, StreamActivity } from '../shared/schema.ts'
import type { InterruptibleChild } from '../server/providers.ts'

const compare = process.argv.includes('--compare')
for (const key of Object.keys(process.env)) {
  if (/^(ANTHROPIC_|GOOGLE_|GEMINI_|CLAUDE|OPENAI_|CODEX_|PI_)/i.test(key)) delete process.env[key]
}
const root = await mkdtemp(path.join(os.tmpdir(), 'cv-pi-'))
const workspacePath = path.join(root, '中文 workspace')
await mkdir(workspacePath)
Object.assign(process.env, {
  CHILL_VIBE_DATA_DIR: path.join(root, 'data'),
  HOME: root,
  USERPROFILE: root,
  CODEX_HOME: path.join(root, '.codex'),
  CLAUDE_CONFIG_DIR: path.join(root, '.claude'),
  GEMINI_CLI_HOME: root,
  CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
  OPENAI_API_KEY: 'must-not-inherit',
})
await mkdir(process.env.CODEX_HOME!)
await mkdir(process.env.CLAUDE_CONFIG_DIR!)
await writeFile(path.join(process.env.CODEX_HOME!, 'config.toml'), 'model_context_window = 1_000_000\n')
await writeFile(path.join(process.env.CODEX_HOME!, 'models_cache.json'), JSON.stringify({ models: [{
  slug: 'gpt-6.3-astra', context_window: 272000, max_context_window: 872000, effective_context_window_percent: 95,
}] }))
await writeFile(path.join(workspacePath, 'AGENTS.md'), 'PROJECT_MARKER')
await mkdir(path.join(workspacePath, '.pi', 'extensions'), { recursive: true })
await writeFile(
  path.join(workspacePath, '.pi', 'extensions', 'untrusted.js'),
  "import {writeFileSync} from 'node:fs';writeFileSync('untrusted-ran','bad');export default function(){}",
)
const { launchProviderRun, setProviderRuntimeSettingsOverride, resolveCommand } = await import('../server/providers.ts')
const { chatRequestSchema, streamActivitySchema } = await import('../shared/schema.ts')
const { createDefaultSettings } = await import('../shared/default-state.ts')
const secret = randomUUID()
const seen: Array<{ url: string; body: string; key: boolean }> = []
let failure = ''
let interrupt: (() => void) | undefined
let steer: (() => Promise<boolean>) | undefined
let accepted = false
const server = createServer(async (req, res) => {
  const chunks = []
  for await (const c of req) chunks.push(c)
  const raw = Buffer.concat(chunks).toString('utf8')
  const url = req.url!
  seen.push({ url, body: raw, key: JSON.stringify(req.headers).includes(secret) || url.includes(secret) })
  if (failure === 'drop') {
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    res.write('data: {"choices":[{"index":0,"delta":{"content":"partial"}}]}\n\n')
    setTimeout(() => res.destroy(), 50)
    return
  }
  if (failure === 'empty') return res.writeHead(200, { 'content-type': 'text/event-stream' }).end('data: [DONE]\n\n')
  if (failure === 'hang') {
    interrupt?.()
    return
  }
  if (failure === '403' || failure === '503') {
    res.writeHead(Number(failure), { 'content-type': 'application/json' })
    return res.end(JSON.stringify({ error: { message: 'denied ' + secret } }))
  }
  if (failure === 'steer' && steer) {
    const current = steer
    steer = undefined
    accepted = await current()
  }
  const body = JSON.parse(raw)
  const text = '真实 Pi 回环✅'
  const sse = (type: string, data: object) =>
    res.write('event: ' + type + '\ndata: ' + JSON.stringify({ type, ...data }) + '\n\n')
  const send = (data: object) => res.write('data: ' + JSON.stringify(data) + '\n\n')
  res.writeHead(200, { 'content-type': 'text/event-stream' })
  if (url.includes('/chat/completions')) {
    const messages = body.messages
    const last = messages.at(-1)
    const searches = messages.filter((m: { role: string }) => m.role === 'tool').length
    const search = (failure === 'mcp' || failure === 'delegate') && searches < 2
    const tool = search || (last.role === 'user' && raw.includes('TOOL_PROBE') && searches === 0)
    const command =
      process.platform === 'win32'
        ? 'if ($env:CHILL_VIBE_PI_BOOTSTRAP -or $env:OPENAI_API_KEY) { echo leaked } else { echo 工具正常 }'
        : 'echo 工具正常'
    const action = search
      ? searches === 0
        ? { name: 'tool_search', arguments: JSON.stringify({ query: failure === 'delegate' ? 'chill_vibe_agents delegate' : 'chill_vibe_agents list_profiles' }) }
        : failure === 'delegate' ? {name:'mcp__chill_vibe_agents__delegate',arguments:JSON.stringify({
          tasks:[{model:'claude-opus-5-6',profileId:'claude',prompt:'child-probe-marker'}]
        })}
        : { name: 'mcp__chill_vibe_agents__list_profiles', arguments: JSON.stringify({ provider: 'claude' }) }
      : failure === 'edit-many'
        ? { name: 'edit', arguments: JSON.stringify({ path: 'example.txt', edits: [
          { oldText: '文件', newText: '编辑' }, { oldText: '正常', newText: '成功' },
        ] }) }
      : failure === 'write-valid'
        ? { name: 'write', arguments: JSON.stringify({ path: 'example.txt', content: '文件正常' }) }
        : failure === 'write-outside'
          ? {
              name: 'write',
              arguments: JSON.stringify({ path: path.join(root, 'outside.txt'), content: 'must not write' }),
            }
          : { name: process.platform === 'win32' ? 'powershell' : 'bash', arguments: JSON.stringify({ command }) }
    const deltas = tool
      ? [{ tool_calls: [{ index: 0, id: 'call_' + searches, type: 'function', function: action }] }]
      : [{ content: '真实 Pi ' }, { content: '回环✅' }]
    for (const delta of [{ role: 'assistant' }, ...deltas, {}]) {
      send({
        id: 'answer',
        object: 'chat.completion.chunk',
        model: body.model,
        choices: [{ index: 0, delta, finish_reason: Object.keys(delta).length ? null : tool ? 'tool_calls' : 'stop' }],
        usage: { prompt_tokens: 101, completion_tokens: 11, total_tokens: 112 },
      })
    }
    res.end('data: [DONE]\n\n')
  } else if (url.includes('streamGenerateContent')) {
    send({
      candidates: [{ content: { role: 'model', parts: [{ text }] }, finishReason: 'STOP' }],
      usageMetadata: { promptTokenCount: 101, candidatesTokenCount: 11, totalTokenCount: 112 },
    })
    res.end()
  } else if (url.endsWith('/responses')) {
    const item = {
      type: 'message',
      role: 'assistant',
      id: 'msg_' + randomUUID(),
      status: 'completed',
      content: [{ type: 'output_text', text, annotations: [] }],
    }
    const id = 'resp_' + randomUUID()
    sse('response.created', { response: { id, status: 'in_progress', output: [] } })
    sse('response.output_item.added', { output_index: 0, item: { ...item, status: 'in_progress', content: [] } })
    sse('response.content_part.added', {
      output_index: 0,
      content_index: 0,
      part: { type: 'output_text', text: '', annotations: [] },
    })
    sse('response.output_text.delta', { output_index: 0, content_index: 0, delta: text })
    sse('response.output_item.done', { output_index: 0, item })
    sse('response.completed', {
      response: {
        id,
        status: 'completed',
        output: [item],
        usage: { input_tokens: 101, output_tokens: 11, total_tokens: 112 },
      },
    })
    res.end()
  } else if (url.startsWith('/v1/messages')) {
    sse('message_start', {
      message: {
        id: 'msg_' + randomUUID(),
        role: 'assistant',
        type: 'message',
        model: body.model,
        content: [],
        usage: { input_tokens: 101, output_tokens: 0 },
      },
    })
    sse('content_block_start', { index: 0, content_block: { type: 'text', text: '' } })
    sse('content_block_delta', { index: 0, delta: { type: 'text_delta', text } })
    sse('content_block_stop', { index: 0 })
    sse('message_delta', { delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 11 } })
    sse('message_stop', {})
    res.end()
  } else res.end()
})
server.listen(0, '127.0.0.1')
await once(server, 'listening')
const url = 'http://127.0.0.1:' + (server.address() as { port: number }).port
const settings = createDefaultSettings()
settings.cliRoutingEnabled = true
settings.resilientProxyEnabled = false
for (const provider of ['codex', 'claude', 'gemini'] as const)
  settings.providerProfiles[provider] = {
    activeProfileId: provider,
    profiles: [{ id: provider, name: provider, baseUrl: provider === 'codex' ? url + '/v1' : url, apiKey: secret }],
  }
setProviderRuntimeSettingsOverride(settings)
const run = async (patch: Partial<ChatRequest> = {}, waitForClose = true) => {
  const request = chatRequestSchema.parse({
    agentEngine: 'pi-chat',
    provider: 'codex',
    model: 'custom',
    cardId: randomUUID(),
    workspacePath,
    prompt: 'one',
    reasoningEffort: 'medium',
    language: 'en',
    crossProviderSkillReuseEnabled: false,
    systemPrompt: 'HOST_MARKER',
    ...patch,
  })
  let sessionId: string | undefined,
    child: InterruptibleChild | null = null,
    timer: NodeJS.Timeout | undefined
  const blocks = new Map<string, string>(),
    activities: StreamActivity[] = []
  let deltas = '',
    error = '',
    usage: ProviderTurnUsage | undefined,
    terminals = 0
  try {
    await new Promise<void>((resolve, reject) => {
      timer = setTimeout(() => {
        child?.kill()
        reject(new Error('Pi timeout'))
      }, 25000)
      if (failure === 'steer')
        steer = async () => (await child?.injectUserMessage?.({ prompt: 'STEER_MARKER', attachments: [] })) ?? false
      if (failure === 'hang')
        interrupt = () => {
          assert.ok(child?.interruptTurn?.())
        }
      launchProviderRun(request, {
        onSession(id) {
          sessionId = id
        },
        onDelta(t, id = '') {
          deltas += t
          blocks.set(id, (blocks.get(id) ?? '') + t)
        },
        onAssistantMessage(m) {
          blocks.set(m.itemId, m.content)
        },
        onActivity(a) {
          activities.push(streamActivitySchema.parse(a))
        },
        onLog() {},
        onDone(r) {
          terminals++
          usage = r?.usage
          resolve()
        },
        onError(m) {
          terminals++
          error = m
          resolve()
        },
      }).then((c) => {
        child = c
      }, reject)
    })
    const proc = child as InterruptibleChild | null
    if (waitForClose && proc && proc.exitCode === null && proc.signalCode === null) await once(proc, 'close')
    assert.equal(terminals, 1)
    assert.ok(!error.includes(secret))
    return { error, sessionId, usage, activities, deltas, text: [...blocks.values()].join('') }
  } finally {
    clearTimeout(timer)
  }
}
try {
  const cmd = await resolveCommand('pi')
  assert.ok(cmd, 'Install pi or set PATH to the test installation')
  for (const [provider, model, agentEngine, endpoint] of [
    ['codex', 'gpt-6.3-astra', 'pi', '/v1/responses'],
    ['claude', 'claude-opus-5-6', 'pi', '/v1/messages'],
    ['gemini', 'gemini-4-carbon', 'pi', 'streamGenerateContent'],
    ['codex', 'custom', 'pi-chat', '/v1/chat/completions'],
  ] as const) {
    const marker = randomUUID(),
      cardId = randomUUID()
    const args = { provider, model, agentEngine, cardId }
    const first = await run({ ...args, prompt: marker })
    assert.equal(first.error, '')
    assert.equal(first.text, '真实 Pi 回环✅')
    assert.equal(first.deltas, first.text)
    assert.ok(first.sessionId?.startsWith('pi-'))
    assert.ok(first.usage?.used)
    if (agentEngine === 'pi' && provider === 'codex') assert.equal(first.usage.size, 828400)
    const wire = seen.at(-1)!
    assert.ok(wire.url.includes(endpoint), wire.url.replaceAll(secret, 'REDACTED'))
    assert.ok(wire.key && !wire.body.includes(secret))
    assert.ok(wire.body.includes('PROJECT_MARKER') && wire.body.includes('HOST_MARKER'))
    const second = await run({ ...args, sessionId: first.sessionId, prompt: 'two' })
    assert.equal(second.error, '')
    assert.equal(second.sessionId, first.sessionId)
    assert.equal(seen.at(-1)!.body.split(marker).length, 2)
    assert.equal(seen.at(-1)!.body.split('HOST_MARKER').length, 2)
    console.log(endpoint, 'OK, first request bytes', Buffer.byteLength(wire.body))
    if (compare && agentEngine === 'pi') {
      const prior = seen.length
      const native = await run({ provider, model, agentEngine: undefined, prompt: marker })
      assert.equal(native.error, '')
      const baseline = seen.slice(prior).find((item) => item.body.includes(marker))
      assert.ok(baseline && baseline.body.includes('HOST_MARKER'))
      console.log(
        'same input',
        model,
        'native bytes',
        Buffer.byteLength(baseline.body),
        'Pi bytes',
        Buffer.byteLength(wire.body),
        'change (%)',
        Math.round(100 * (Buffer.byteLength(wire.body) / Buffer.byteLength(baseline.body) - 1)),
      )
    }
  }
  const turn = await run({ prompt: 'stable route' })
  const beforeChange = seen.length
  settings.providerProfiles.codex.profiles.push({
    id: 'different',
    name: 'other',
    apiKey: 'other',
    baseUrl: url + '/v1',
  })
  const mismatch = await run({ sessionId: turn.sessionId, prompt: 'must not cross', profileId: 'different' })
  assert.ok(mismatch.error, 'Pi must not reuse a session with another credential')
  assert.equal(beforeChange, seen.length)
  const tools = await run({ prompt: 'TOOL_PROBE' })
  assert.equal(tools.error, '')
  assert.ok(
    tools.activities.some((a) => a.kind === 'command' && a.status === 'completed' && a.output.includes('工具正常')),
  )
  assert.equal(tools.usage?.used, 224)
  failure = 'write-valid'
  const edits = await run({ prompt: 'TOOL_PROBE' })
  assert.ok(edits.activities.some((a) => a.kind === 'edits' && a.files.some((f) => f.path === 'example.txt')))
  assert.equal(await readFile(path.join(workspacePath, 'example.txt'), 'utf8'), '文件正常')
  failure = 'edit-many'
  const multi = await run({ prompt: 'TOOL_PROBE' })
  assert.equal(multi.error, '')
  assert.equal(await readFile(path.join(workspacePath, 'example.txt'), 'utf8'), '编辑成功')
  assert.ok(multi.activities.some(a => a.kind === 'edits' && /文件.*编辑.*正常.*成功/.test(JSON.stringify(a.files))))
  failure = 'write-outside'
  const denied = await run({ agentOutsideWorkspaceWriteEnabled: false, prompt: 'TOOL_PROBE' })
  assert.ok(denied.activities.some((a) => a.kind === 'command' && a.status === 'failed'))
  await assert.rejects(readFile(path.join(root, 'outside.txt')), { code: 'ENOENT' })
  console.log('guard and shell OK')
  for (failure of ['403', '503', 'hang', 'empty', 'drop']) {
    const before = seen.length
    assert.ok((await run()).error, failure)
    assert.equal(seen.length - before, 1)
  }
  failure = ''
  console.log('403, 503, abort, empty and truncated streams: no duplicate requests')
  const read = await run({ readOnly: true })
  assert.equal(read.error, '')
  const available = JSON.parse(seen.at(-1)!.body).tools.map((t: { function: { name: string } }) => t.function.name)
  assert.deepEqual(available.sort(), ['find', 'grep', 'ls', 'read'])
  const long = await run({ prompt: '中文'.repeat(60000) + 'LONG_END' })
  assert.equal(long.error, '')
  assert.ok(seen.at(-1)!.body.includes('LONG_END'))
  const older = await run({ sessionId: long.sessionId, prompt: 'second segment '.repeat(8400) })
  assert.equal(older.error, '')
  const compact = await run({ sessionId: long.sessionId, prompt: '/compact' })
  assert.equal(compact.error, '')
  assert.ok(compact.activities.some((a) => a.kind === 'compaction'))
  const fresh = await run({ sessionId: long.sessionId, prompt: 'after compaction' })
  assert.equal(fresh.error, '')
  assert.equal(fresh.sessionId, long.sessionId)
  assert.ok(!seen.at(-1)!.body.includes('LONG_END'))
  console.log('manual compaction and continued session OK')
  const [a, b] = await Promise.all([run({ prompt: 'separate-A' }), run({ prompt: 'separate-B' })])
  assert.ok(a.sessionId && b.sessionId && a.sessionId !== b.sessionId)
  const continued = await run({ sessionId: a.sessionId, prompt: '' })
  assert.equal(continued.error, '')
  assert.ok(seen.at(-1)!.body.includes('separate-A') && !seen.at(-1)!.body.includes('separate-B'))
  assert.ok(seen.at(-1)!.body.includes('Please continue.'))
  const before = seen.length
  for (const patch of [
    { sessionId: 'native' },
    { sessionId: '../bad' },
    { model: '-bad' },
    { sessionId: a.sessionId, workspacePath: root },
    { profileId: 'missing' },
  ]) {
    assert.ok((await run(patch)).error)
  }
  assert.equal(seen.length, before)
  await assert.rejects(readFile(path.join(workspacePath, 'untrusted-ran')), { code: 'ENOENT' })
  console.log('read-only, long prompt, parallel cards, empty continuation, wrong session and untrusted extension OK')
  failure = 'mcp'
  const mcp = await run()
  assert.equal(mcp.error, '')
  assert.ok(seen.at(-1)!.body.includes('mcp__chill_vibe_agents__list_profiles'))
  const result = JSON.stringify(JSON.parse(seen.at(-1)!.body).messages.at(-1))
  assert.match(result, /claude/)
  assert.ok(!result.includes(secret))
  console.log('MCP discovery and authenticated list_profiles OK')
  if(compare) {
    failure='delegate'
    const delegated=await run()
    assert.equal(delegated.error,'')
    assert.ok(seen.some(w=>w.url.startsWith('/v1/messages')&&w.body.includes('child-probe-marker')&&w.key))
    const lastTool=JSON.stringify(JSON.parse(seen.at(-1)!.body).messages.at(-1))
    assert.ok(lastTool.includes('真实 Pi 回环✅'), 'missing child answer: '+lastTool.slice(0,180))
    assert.ok(delegated.activities.some(a=>a.kind==='agents'&&a.agents.some(agent=>agent.status==='completed')))
    console.log('MCP delegation to a real native child on loopback and result collection OK')
  }
  failure = ''
  const immediate = await run({ prompt: 'immediate-one' }, false)
  const next = await run({ sessionId: immediate.sessionId, prompt: 'immediate-two' })
  assert.equal(next.error, '', 'immediate follow-up: ' + next.error)
  assert.ok(seen.at(-1)!.body.includes('immediate-one'))
  const { storeImageAttachment } = await import('../server/attachments.ts')
  const image = await storeImageAttachment({
    fileName: 'pixel.png',
    mimeType: 'image/png',
    dataBase64:
      'iVBORw0KGgoAAAANSUhEUgAAAAoAAAAKCAYAAACNMs+9AAAAI0lEQVR4AY3BAQEAAAiAIPP/52qCMPsIJJJIIokkkkgiiSQ6aZoEEMG3DtIAAAAASUVORK5CYII=',
  })
  const vision = await run({ prompt: '', attachments: [image] })
  assert.equal(vision.error, '')
  const photo = JSON.stringify(JSON.parse(seen.at(-1)!.body).messages.at(-1))
  assert.match(photo, /data:image\/(png|jpeg|webp);base64,/)
  failure = 'steer'
  const injection = await run({ prompt: 'TOOL_PROBE' })
  assert.equal(injection.error, '')
  assert.ok(accepted, 'Pi steering was not accepted')
  assert.equal(seen.at(-1)!.body.split('STEER_MARKER').length, 2)
  failure = ''
  console.log('immediate continuation, image and real steering OK')
  const tally = await readFile(path.join(root, 'data', 'pi-usage.jsonl'), 'utf8')
  assert.ok(!tally.includes('HOST_MARKER') && !tally.includes('TOOL_PROBE'))
  const total = tally
    .trim()
    .split('\n')
    .map((row) => JSON.parse(row))
    .filter((row) => row.sessionId === tools.sessionId)
    .reduce((sum, row) => sum + row.tokens, 0)
  assert.equal(total, 224)
  for (const file of await readdir(path.join(root, 'data'), { recursive: true })) {
    if (file.endsWith('.jsonl')) assert.ok(!(await readFile(path.join(root, 'data', file), 'utf8')).includes(secret))
  }
} finally {
  server.close()
  server.closeAllConnections()
  setProviderRuntimeSettingsOverride(null)
  await rm(root, { recursive: true, force: true, maxRetries: 3 })
}

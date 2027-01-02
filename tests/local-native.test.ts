import assert from 'node:assert/strict'
import { ChildProcess } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createServer, type RequestListener } from 'node:http'
import { test, type TestContext } from 'node:test'
import { createDefaultSettings, createLocalModelEntry } from '../shared/default-state.ts'
import { resolveProviderRuntime, setProviderRuntimeSettingsOverride } from '../server/providers.ts'
import type { LocalModelEntry } from '../shared/schema.ts'

async function serve(t: TestContext, handle: RequestListener) {
  const server = createServer(handle)
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => { server.close(); server.closeAllConnections() })
  const addr = server.address()
  assert.ok(addr && typeof addr === 'object')
  return 'http://127.0.0.1:' + addr.port
}

function select(t: TestContext, baseUrl: string, harness: LocalModelEntry['harness']) {
  const entry = createLocalModelEntry({ id: 'local', harness, model: 'tiny', baseUrl, apiKey: 'test-token', contextSize: 2048 })
  setProviderRuntimeSettingsOverride({
    ...createDefaultSettings(), localModelEntries: [entry], cliRoutingEnabled: false, resilientProxyEnabled: false,
  })
  t.after(() => setProviderRuntimeSettingsOverride(null))
  return { localModelId: entry.id, model: entry.model, expectedEntry: entry }
}

test('one prefixed local endpoint works after switching native, lightweight and Pi drivers', async t => {
  const root = 'http://[::1]:8080/prefix'
  for (const suffix of ['/', '/v1/', '/v1/messages?beta=true', '/v1/responses', '/v1/chat/completions/']) {
    const { localModelId, model } = select(t, root + suffix, 'claude')
    const opts = { localModelId, model }
    const claude = await resolveProviderRuntime('claude', opts)
    assert.equal(claude.env.ANTHROPIC_BASE_URL, root, suffix)
    assert.equal(claude.claudeSettingsEnv?.ANTHROPIC_BASE_URL, root)
    assert.equal((await resolveProviderRuntime('claude', { ...opts, agentEngine: 'pi' })).piRoute?.baseUrl, root)
    select(t, root + suffix, 'codex')
    const codex = await resolveProviderRuntime('codex', opts)
    assert.equal(codex.env.OPENAI_BASE_URL, root + '/v1', suffix)
    assert.ok(codex.args.some(arg => arg.includes('base_url = "' + root + '/v1"')))
    assert.equal((await resolveProviderRuntime('codex', { ...opts, agentEngine: 'pi-chat' })).piRoute?.baseUrl, root + '/v1')
    select(t, root + suffix, 'light')
    assert.equal((await resolveProviderRuntime('codex', opts)).lightRoute?.baseUrl, root + '/v1')
  }
})

test('local operation suffixes never eat a host, namespace or custom unversioned Chat route', async t => {
  for (const base of ['http://messages', 'http://v1', 'http://localhost:8888/v1/tenant']) {
    const { localModelId } = select(t, base, 'claude')
    assert.equal((await resolveProviderRuntime('claude', { localModelId })).env.ANTHROPIC_BASE_URL, base)
  }
  const { localModelId } = select(t, 'http://localhost:8888/prefix/chat/completions', 'light')
  assert.equal((await resolveProviderRuntime('codex', { localModelId })).lightRoute?.baseUrl, 'http://localhost:8888/prefix')
  select(t, 'https://models.example/custom/v1', 'claude')
  assert.equal((await resolveProviderRuntime('claude', { localModelId })).env.ANTHROPIC_BASE_URL, 'https://models.example/custom/v1')
  select(t, 'https://127.models.example/custom/v1', 'claude')
  assert.equal((await resolveProviderRuntime('claude', { localModelId })).env.ANTHROPIC_BASE_URL, 'https://127.models.example/custom/v1')
  select(t, 'http://localhost:8080/tenant/messages/v1', 'claude')
  assert.equal((await resolveProviderRuntime('claude', { localModelId })).env.ANTHROPIC_BASE_URL, 'http://localhost:8080/tenant/messages')
})

test('Claude local transport handles strict paths, errors and two keepalive requests without replay', async t => {
  const seen: string[] = []
  const base = await serve(t, async (req, res) => {
    if (req.method !== 'POST') return res.writeHead(404).end()
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    seen.push([req.url, req.headers['x-api-key'], Buffer.concat(chunks).toString()].join('|'))
    if (req.url === '/prefix/v1/messages/count_tokens?keep=1') return res.end('count')
    if (req.url !== '/prefix/v1/messages') return res.writeHead(404).end()
    if (seen.length === 2) return res.writeHead(503).end('busy')
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    res.write(': waiting\n\n')
    res.end('data: 中文\n\n')
  })
  const runtime = await resolveProviderRuntime('claude', select(t, base + '/prefix', 'claude'))
  const { withLocalClaudeEndpoint } = await import('../server/local-claude.ts')
  const child = new ChildProcess()
  t.after(() => { child.emit('close', 0) })
  let url = ''
  await withLocalClaudeEndpoint(runtime, async launch => {
    assert.equal(launch.claudeSettingsEnv?.ANTHROPIC_BASE_URL, launch.env.ANTHROPIC_BASE_URL)
    url = launch.env.ANTHROPIC_BASE_URL + '/v1/messages?beta=true'
    return child
  })
  assert.equal(runtime.env.ANTHROPIC_BASE_URL, base + '/prefix')
  const post = (body: string) => fetch(url, { method: 'POST', headers: { 'x-api-key': 'test-token' }, body })
  const response = await post('{"message":"汉字"}')
  assert.equal(response.status, 200)
  assert.equal(await response.text(), ': waiting\n\ndata: 中文\n\n')
  const busy = await post('followup')
  assert.equal(busy.status, 503)
  assert.equal(await busy.text(), 'busy')
  assert.deepEqual(seen, ['/prefix/v1/messages|test-token|{"message":"汉字"}', '/prefix/v1/messages|test-token|followup'])
  const count = await fetch(url.replace('?beta=true', '/count_tokens?beta=true&keep=1'), { method: 'POST', body: '{}' })
  assert.equal(await count.text(), 'count')
  child.emit('close', 0)
  await assert.rejects(post('ended'))
})

test('Claude local transport stops an open stream on cancel and isolates its target', { timeout: 5000 }, async t => {
  let closed!: () => void
  const aborted = new Promise<void>(resolve => { closed = resolve })
  let posts = 0
  const base = await serve(t, (req, res) => {
    if (req.method !== 'POST') return res.writeHead(404).end()
    posts++
    res.on('close', closed)
    res.write('partial')
  })
  const runtime = await resolveProviderRuntime('claude', select(t, base, 'claude'))
  const { withLocalClaudeEndpoint } = await import('../server/local-claude.ts')
  const child = new ChildProcess()
  t.after(() => { child.emit('close', 0) })
  await withLocalClaudeEndpoint(runtime, async launch => {
    const origin = launch.env.ANTHROPIC_BASE_URL!
    const request = { method: 'POST', body: '{}' }
    assert.equal((await fetch(new URL('/v1/messages', origin), request)).status, 404)
    assert.equal((await fetch(origin + '/anything', request)).status, 404)
    const partial = await fetch(origin + '/v1/messages?beta=true', request)
    await partial.body!.cancel()
    await aborted
    assert.equal(posts, 1)
    return child
  })
})



test('native and Pi launches follow the selected model window, not a cloud default or stale light budget', async t => {
  let size = 131072
  const seen: string[] = []
  const base = await serve(t, (req, res) => {
    seen.push(req.url!)
    if (req.url !== '/m/v1/models') return res.writeHead(404).end()
    res.end(JSON.stringify({ data: [{ id: 'foreign', max_context_length: 1000000 }, { id: 'tiny', max_context_length: size }] }))
  })
  const url = base + '/m/v1'
  const home = await mkdtemp(path.join(tmpdir(), 'cv-native-'))
  const prior = { ...process.env }
  t.after(async () => {
    for (const key of ['CODEX_HOME', 'CLAUDE_CODE_MAX_CONTEXT_TOKENS', 'CLAUDE_CONFIG_DIR', 'CLAUDE_CODE_AUTO_COMPACT_WINDOW']) {
      if (prior[key] === undefined) delete process.env[key]
      else process.env[key] = prior[key]
    }
    await rm(home, { recursive: true, force: true })
  })
  process.env.CODEX_HOME = process.env.CLAUDE_CONFIG_DIR = home
  delete process.env.CLAUDE_CODE_MAX_CONTEXT_TOKENS
  delete process.env.CLAUDE_CODE_AUTO_COMPACT_WINDOW
  const native = await resolveProviderRuntime('codex', select(t, url, 'codex'))
  assert.ok(native.args.includes('model_context_window=131072'), JSON.stringify(native.args))
  assert.equal(native.localWindow, size)
  assert.ok(seen.every(path => path.startsWith('/m/')))
  await writeFile(path.join(home, 'config.toml'), 'model_context_window = 16_384\n')
  const smaller = await resolveProviderRuntime('codex', select(t, url, 'codex'))
  assert.ok(smaller.args.includes('model_context_window=16384'))
  assert.equal(smaller.localWindow, 16384)
  const claude = await resolveProviderRuntime('claude', select(t, url, 'claude'))
  assert.equal(claude.env.CLAUDE_CODE_MAX_CONTEXT_TOKENS, String(size))
  assert.equal(claude.claudeSettingsEnv?.CLAUDE_CODE_MAX_CONTEXT_TOKENS, String(size))
  assert.equal(claude.claudeSettingsEnv?.CLAUDE_CODE_AUTO_COMPACT_WINDOW, String(size))
  size = 65536
  process.env.CLAUDE_CODE_MAX_CONTEXT_TOKENS = '1000000'
  const changed = await resolveProviderRuntime('claude', select(t, url, 'claude'))
  assert.equal(changed.env.CLAUDE_CODE_MAX_CONTEXT_TOKENS, '65536')
  assert.equal(changed.env.CLAUDE_CODE_AUTO_COMPACT_WINDOW, undefined)
  process.env.CLAUDE_CODE_MAX_CONTEXT_TOKENS = '32768'
  const limited = await resolveProviderRuntime('claude', select(t, url, 'claude'))
  assert.equal(limited.env.CLAUDE_CODE_MAX_CONTEXT_TOKENS, '32768')
  const pi = await resolveProviderRuntime('codex', { ...select(t, url, 'codex'), agentEngine: 'pi-chat' })
  assert.equal(pi.localWindow, size)
})

test('local metadata is optional, scoped to the exact model and never follows redirects', async t => {
  let crossed = false
  const elsewhere = await serve(t, (_, res) => { crossed = true; res.end('{}') })
  const base = await serve(t, (req, res) => {
    if (req.url === '/v1/models') return res.end(JSON.stringify({ data: [{ id: 'tiny-extra', max_context_length: 131072 }] }))
    res.writeHead(302, { location: elsewhere }).end()
  })
  const route = await resolveProviderRuntime('codex', select(t, base, 'codex'))
  assert.equal(crossed, false)
  assert.equal(route.localWindow, undefined)
  assert.equal(route.env.OPENAI_BASE_URL, base + '/v1')
  assert.equal(route.args.some(arg => arg.startsWith('model_context_window=')), false)
})

test('changing the local entry while querying its window cancels launch before sending any history', async t => {
  const base = await serve(t, (req, res) => {
    if (req.url !== '/v1/models') return res.writeHead(404).end()
    select(t, 'https://models.example/another', 'codex')
    res.end(JSON.stringify({ data: [{ id: 'tiny', max_context_length: 131072 }] }))
  })
  await assert.rejects(resolveProviderRuntime('codex', select(t, base, 'codex')), /Local model unavailable/)
})

test('the real upstream stays private and a cloud entry never uses the local Messages transport', async t => {
  const { withLocalClaudeEndpoint } = await import('../server/local-claude.ts')
  const remote = await resolveProviderRuntime('claude', select(t, 'https://models.example/custom', 'claude'))
  await withLocalClaudeEndpoint(remote, async launch => {
    assert.equal(launch.env.ANTHROPIC_BASE_URL, 'https://models.example/custom')
    return null
  })
  const base = await serve(t, (_, res) => res.writeHead(404).end())
  const local = await resolveProviderRuntime('claude', select(t, base, 'claude'))
  let transient = ''
  await withLocalClaudeEndpoint(local, async launch => {
    transient = launch.env.ANTHROPIC_BASE_URL!
    return null
  })
  assert.notEqual(transient, base)
  await assert.rejects(fetch(transient + '/v1/messages', { method: 'POST' }))
})

test('Pi Messages shares the strict local transport without changing session binding across processes', async t => {
  const base = await serve(t, (req, res) => {
    if (req.url === '/v1/messages') return res.end('ok')
    res.writeHead(404).end()
  })
  const { withLocalClaudeEndpoint } = await import('../server/local-claude.ts')
  const selected = await resolveProviderRuntime('claude', { ...select(t, base + '/v1', 'claude'), agentEngine: 'pi' })
  const original = selected.piRoute?.baseUrl
  assert.equal(original, base)
  for (let attempt = 0; attempt < 2; attempt++) {
    await withLocalClaudeEndpoint(selected, async launch => {
      const response = await fetch(launch.piMessagesEndpoint + '/v1/messages?beta=true', { method: 'POST', body: '{}' })
      assert.equal(response.status, 200)
      assert.equal(await response.text(), 'ok')
      assert.equal(launch.piRoute!.baseUrl, original)
      return null
    })
    assert.equal(selected.piRoute?.baseUrl, original)
  }
})

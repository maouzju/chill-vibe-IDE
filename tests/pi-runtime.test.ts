import assert from 'node:assert/strict'
import path from 'node:path'
import test from 'node:test'

import { evaluateToolUse } from '../server/codex-destructive-command-guard.js'
import { resolveProviderRuntime, setProviderRuntimeSettingsOverride } from '../server/providers.ts'
import { createDefaultSettings } from '../shared/default-state.ts'
import { chatRequestSchema, streamActivitySchema } from '../shared/schema.ts'

test('Pi follows the selected Codex membership without using a stale URL, key or a different account', async () => {
  const settings = createDefaultSettings()
  const member = { id: 'member', name: 'member', authMode: 'cli-login' as const, apiKey: 'stale', baseUrl: 'https://invalid.test' }
  const api = { id: 'api', name: 'api', apiKey: 'unrelated', baseUrl: 'http://localhost:3333' }
  settings.cliRoutingEnabled = true
  settings.providerProfiles.codex = { activeProfileId: member.id, profiles: [member, api] }
  const options = { agentEngine: 'pi' as const, model: 'gpt-6.3-astra' }
  const expected = { api: 'openai-codex-responses', baseUrl: 'https://chatgpt.com/backend-api' }
  setProviderRuntimeSettingsOverride(settings)
  try {
    assert.deepEqual((await resolveProviderRuntime('codex', options)).piRoute, expected)
    await assert.rejects(resolveProviderRuntime('codex', { ...options, profileId: 'missing' }), /Pi/)
    await assert.rejects(resolveProviderRuntime('codex', { ...options, agentEngine: 'pi-chat' }), /Pi/)
    assert.equal((await resolveProviderRuntime('codex', { ...options, profileId: api.id })).piRoute?.apiKey, 'unrelated')
    settings.cliRoutingEnabled = false
    await assert.rejects(resolveProviderRuntime('codex', options), /Pi/)
    settings.providerProfiles.codex.activeProfileId = api.id
    member.apiKey = ''
    const pin = { ...options, profileId: member.id }
    assert.deepEqual((await resolveProviderRuntime('codex', pin)).piRoute, expected)
    settings.providerProfiles.claude = settings.providerProfiles.codex
    await assert.rejects(resolveProviderRuntime('claude', pin), /Pi/)
    settings.modelPickerCustomModels = [{ id: 'a', provider: 'codex', model: options.model, profileId: member.id, label: 'test' }]
    assert.deepEqual((await resolveProviderRuntime('codex', options)).piRoute, expected)
    settings.providerProfiles.codex.profiles.push({ ...member })
    await assert.rejects(resolveProviderRuntime('codex', pin), /Pi/)
  } finally {
    setProviderRuntimeSettingsOverride(null)
  }
})

test('Pi membership binds to the account and user, refreshes once and rejects non-member credentials', async () => {
  const { resolvePiCodexLogin } = await import('../server/pi-codex-login.ts')
  const status = (user = 'user', account = 'account', seconds = 3600) => {
    const claims = { sub: user, exp: Math.floor(Date.now() / 1000) + seconds,
      'https://api.openai.com/auth': { chatgpt_account_id: account } }
    return { authMethod: 'chatgpt', authToken: 'test.' + Buffer.from(JSON.stringify(claims)).toString('base64url') + '.fixture' }
  }
  const first = await resolvePiCodexLogin(async () => status())
  assert.ok(first)
  const refreshes: boolean[] = []
  const next = await resolvePiCodexLogin(async refresh => {
    refreshes.push(refresh)
    return refresh ? status('user', 'account', 7200) : status('user', 'account', -60)
  })
  assert.deepEqual(refreshes, [false, true])
  assert.equal(next?.identity, first.identity)
  assert.notEqual(next?.apiKey, first.apiKey)
  for (const other of [status('other'), status('user', 'other')]) {
    assert.notEqual((await resolvePiCodexLogin(async () => other))?.identity, first.identity)
    assert.equal(await resolvePiCodexLogin(async refresh => refresh ? other : status('user', 'account', 1)), null)
  }
  for (const invalid of [null, status('', ''), status('user', 'account', 0),
    { ...status(), authMethod: 'apikey' }, { ...status(), authToken: 'not.a.token' }]) {
    assert.equal(await resolvePiCodexLogin(async () => invalid), null)
  }
})

test('Pi uses only the explicitly resolved key and matching protocol, never host credentials or a fallback route', async () => {
  const settings = createDefaultSettings()
  settings.cliRoutingEnabled = true
  settings.providerProfiles.codex = {
    activeProfileId: 'ordinary',
    profiles: [
      { id: 'ordinary', name: 'ordinary', apiKey: 'other', baseUrl: 'http://127.0.0.1:9' },
      { id: 'selected', name: 'selected', apiKey: 'chosen', baseUrl: 'http://localhost:3333/v1' },
      { id: 'member', name: 'member', authMode: 'cli-login', apiKey: '', baseUrl: '' },
    ],
  }
  setProviderRuntimeSettingsOverride(settings)
  try {
    const route = { agentEngine: 'pi-chat' as const, profileId: 'selected', model: 'custom' }
    const runtime = await resolveProviderRuntime('codex', route)
    assert.deepEqual(runtime.piRoute, {
      baseUrl: 'http://localhost:3333/v1',
      apiKey: 'chosen',
      api: 'openai-completions',
    })
    await assert.rejects(resolveProviderRuntime('codex', { ...route, profileId: ' selected ' }), /Pi/)
    settings.providerProfiles.codex.profiles.push({ id: ' selected ', name: 'collision', apiKey: 'different', baseUrl: 'http://localhost:4444/v1' })
    for (const profileId of ['stale', 'member', ' selected ', '   ']) {
      await assert.rejects(resolveProviderRuntime('codex', { ...route, profileId }), /Pi/)
    }
    await assert.rejects(resolveProviderRuntime('codex', { ...route, localModelId: 'missing' }), /Pi/)
    settings.cliRoutingEnabled = false
    await assert.rejects(resolveProviderRuntime('codex', { agentEngine: 'pi' }), /Pi/)
    settings.localModelEntries = [
      { id: 'local', model: 'lm', harness: 'codex', apiKey: '', baseUrl: 'http://localhost:1234', label: '' },
    ]
    const local = await resolveProviderRuntime('codex', { agentEngine: 'pi-chat', localModelId: 'local', model: 'lm' })
    assert.equal(local.piRoute?.baseUrl, 'http://localhost:1234/v1')
    assert.notEqual(local.piRoute?.apiKey, 'other')
    await assert.rejects(
      resolveProviderRuntime('claude', { agentEngine: 'pi', localModelId: 'local', model: 'lm' }),
      /Pi/,
    )
  } finally {
    setProviderRuntimeSettingsOverride(null)
  }
})

test('in-process Pi tool guards respect the per-run protected roots, not the server working directory', async () => {
  const workspace = path.resolve('fake-workspace')
  const input = { cwd: process.cwd(), tool_name: 'Write', tool_input: { file_path: path.resolve('outside.txt') } }
  const env = { CHILL_VIBE_PROTECTED_WORKSPACE: workspace, CHILL_VIBE_OUTSIDE_WORKSPACE_WRITE_ENABLED: '0' }
  assert.ok(await evaluateToolUse(input, { env }))
  assert.equal(
    await evaluateToolUse({ ...input, tool_input: { file_path: path.join(workspace, 'inside.txt') } }, { env }),
    null,
  )
})

test('Pi RPC uses message blocks, preserves failed tools, reports current context separately from totals and waits for settlement', async () => {
  const { createPiStream } = await import('../server/pi-stream.ts')
  const request = chatRequestSchema.parse({
    agentEngine: 'pi',
    provider: 'codex',
    workspacePath: process.cwd(),
    prompt: 'GO',
  })
  const blocks = new Map<string, string>()
  const calls: string[] = []
  const stream = createPiStream(
    request,
    {
      onAssistantMessage: (m) => blocks.set(m.itemId, m.content),
      onDelta: (t, k = '') => blocks.set(k, (blocks.get(k) ?? '') + t),
      onSession() {},
      onLog() {},
      onActivity(a) {
        streamActivitySchema.parse(a)
        calls.push(a.kind + ':' + a.status)
      },
      onContextUsage(u) {
        calls.push('usage:' + u.used)
      },
      onDone(r) {
        calls.push('done:' + r?.usage?.used + ':' + r?.usage?.inputTokens)
      },
      onError(m) {
        calls.push('error:' + m)
      },
    },
    128000,
  )
  for (const body of ['好', '好']) {
    stream({ type: 'message_start', message: { role: 'assistant' } })
    stream({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', contentIndex: 0, delta: body } })
    stream({
      type: 'message_end',
      message: {
        role: 'assistant',
        content: [{ type: 'text', text: body }],
        stopReason: 'stop',
        usage: { input: 10, output: 4, cacheRead: 5, cacheWrite: 1, totalTokens: 20 },
      },
    })
  }
  stream({ type: 'tool_execution_start', toolCallId: 't', toolName: 'write', args: { path: 'bad.txt' } })
  stream({
    type: 'tool_execution_end',
    toolCallId: 't',
    isError: true,
    result: { content: [{ type: 'text', text: 'denied' }] },
  })
  stream({ type: 'agent_end' })
  assert.deepEqual([...blocks.values()], ['好', '好'])
  assert.deepEqual(calls, ['usage:20', 'usage:20', 'command:failed'])
  stream({ type: 'agent_settled', aborted: false })
  stream({ type: 'agent_settled', aborted: false })
  assert.equal(calls.at(-1), 'done:40:32')
  assert.equal(calls.length, 4)
})

test('Pi failed, aborted and empty turns are not green', async () => {
  const { createPiStream } = await import('../server/pi-stream.ts')
  for (const reason of ['error', 'aborted', 'stop']) {
    const calls: string[] = []
    const stream = createPiStream(
      chatRequestSchema.parse({ provider: 'claude', agentEngine: 'pi', workspacePath: process.cwd(), prompt: 'x' }),
      {
        onAssistantMessage() {},
        onDelta() {},
        onSession() {},
        onActivity() {},
        onLog() {},
        onDone() {
          calls.push('done')
        },
        onError() {
          calls.push('error')
        },
      },
      128000,
    )
    stream({
      type: 'message_end',
      message: {
        role: 'assistant',
        stopReason: reason,
        content: [],
        errorMessage: reason === 'error' ? 'API rejected' : undefined,
      },
    })
    stream({ type: 'agent_settled', aborted: reason === 'aborted' })
    assert.deepEqual(calls, ['error'])
  }
})

test('Pi delegation does not claim native tools that are absent or send an unsandboxed child through a restricted card', async () => {
  const { canDelegate, delegationInstruction } = await import('../server/cross-provider-subagents.ts')
  const req = chatRequestSchema.parse({
    provider: 'claude',
    model: 'claude-opus-5-6',
    agentEngine: 'pi',
    cardId: 'a',
    workspacePath: process.cwd(),
    prompt: 'go',
    language: 'en',
  })
  assert.doesNotMatch(delegationInstruction(req), /use native agents|ToolSearch/i)
  assert.match(delegationInstruction(req), /tool_search/)
  assert.equal(canDelegate({ ...req, agentOutsideWorkspaceWriteEnabled: false }), false)
})

test('only a missing API Pi file requests replay, never damaged or unverified membership history', async () => {
  const { launchPiRun } = await import('../server/pi-runtime.ts')
  const { piSessionFile } = await import('../server/pi-sessions.ts')
  const { mkdir, mkdtemp, writeFile, rm } = await import('node:fs/promises')
  const { tmpdir } = await import('node:os')
  const root = await mkdtemp(path.join(tmpdir(), 'pi-absent-'))
  const original = process.env.CHILL_VIBE_DATA_DIR
  process.env.CHILL_VIBE_DATA_DIR = root
  try {
    const request = chatRequestSchema.parse({
      provider: 'gemini',
      model: 'gemini-4-carbon',
      workspacePath: root,
      sessionId: 'pi-gemini-' + crypto.randomUUID(),
      agentEngine: 'pi',
      prompt: 'continue',
    })
    const route = { baseUrl: 'http://127.0.0.1:9', apiKey: 'test', api: 'google-generative-ai' as const }
    const file = piSessionFile(request.sessionId!, 'gemini')!
    const command = path.join(root, 'pi-fixture')
    await writeFile(command, '')
    const { readCachedCliVersion } = await import('../server/cli-compat-manager.ts')
    const { compatibleCliVersions } = await import('../shared/cli-compat.ts')
    await readCachedCliVersion(command, async () => compatibleCliVersions.pi.version)
    const results: unknown[] = []
    const run = () =>
      launchPiRun(
        request,
        {
          onSession() {},
          onLog() {},
          onActivity() {},
          onDelta() {},
          onAssistantMessage() {},
          onDone() {},
          onError(_msg, _hint, recovery) {
            results.push(recovery)
          },
        },
        {
          runtime: { args: [], env: {}, piRoute: route },
          command,
          attachmentPaths: [],
          mcpConfigs: [],
          instructions: '',
        },
      )
    await run()
    await mkdir(path.dirname(file), { recursive: true })
    await writeFile(file, '{"broken"')
    await run()
    assert.deepEqual([...results], [{ recoverable: true, recoveryMode: 'replay-history' }, { recoverable: false }])
    // A missing membership file also loses the only proof of which user owns the history.
    const errors: string[] = []
    await launchPiRun(
      { ...request, provider: 'codex', model: 'gpt-6.3-astra', sessionId: 'pi-codex-' + crypto.randomUUID() },
      {
        onSession() {}, onLog() {}, onActivity() {}, onDelta() {}, onAssistantMessage() {}, onDone() {},
        onError(message, _hint, recovery) { errors.push(message); results.push(recovery) },
      },
      {
        runtime: { args: [], env: {}, piRoute: { api: 'openai-codex-responses', baseUrl: 'https://chatgpt.com/backend-api' } },
        command, attachmentPaths: [], mcpConfigs: [], instructions: '',
      },
    )
    assert.equal(errors.length, 1)
    assert.deepEqual(results.at(-1), { recoverable: false })
  } finally {
    if (original === undefined) delete process.env.CHILL_VIBE_DATA_DIR
    else process.env.CHILL_VIBE_DATA_DIR = original
    await rm(root, { recursive: true, force: true })
  }
})

test('Pi drops oversized duplicate tool and image frames before buffering, but fails closed for malformed or oversized live RPC', async () => {
  const { createPiLineReader } = await import('../server/pi-stream.ts')
  const seen: unknown[] = []
  const feed = createPiLineReader(
    (event) => seen.push(event),
    () => seen.push('invalid'),
    96,
  )
  for (const duplicate of [
    { type: 'agent_end', messages: ['image'.repeat(5000)] },
    { type: 'turn_end', toolResults: ['text'.repeat(5000)] },
    { type: 'tool_execution_update', partialResult: { content: 'x'.repeat(5000) } },
    { type: 'message_end', message: { role: 'user', content: 'x'.repeat(5000) } },
  ]) {
    const line = JSON.stringify(duplicate) + '\n'
    for (let i = 0; i < line.length; i += 7) feed(line.slice(i, i + 7))
  }
  feed('{"type":"agent_settled","aborted":false}\r\n')
  assert.deepEqual([...seen], [{ type: 'agent_settled', aborted: false }])
  feed('{"type":"message_update","text":"' + 'x'.repeat(200) + '"}\n')
  assert.equal(seen.at(-1), 'invalid')
  const invalid = createPiLineReader(
    (event) => seen.push(event),
    () => seen.push('bad'),
  )
  invalid('{malformed}\n')
  assert.equal(seen.at(-1), 'bad')
})

test('Pi multi-edit keeps every replacement and compaction summaries never become live context', async () => {
  const { createPiStream } = await import('../server/pi-stream.ts')
  const activities: unknown[] = []
  const readings: unknown[] = []
  const ledger: number[] = []
  const stream = createPiStream(
    chatRequestSchema.parse({ provider: 'codex', agentEngine: 'pi', workspacePath: process.cwd(), prompt: 'x' }),
    {
      onAssistantMessage() {}, onDelta() {}, onSession() {}, onLog() {}, onDone() {}, onError() {},
      onContextUsage: u => readings.push(u),
      onActivity: a => activities.push(streamActivitySchema.parse(a)),
    }, 828400, u => ledger.push(u.used),
  )
  const edit = { toolCallId: 'one', toolName: 'edit' }
  stream({ ...edit, type: 'tool_execution_start', args: { path: 'demo.txt', edits: [
    { oldText: 'before1', newText: 'after1' }, { oldText: 'before2', newText: 'after2' },
  ] } })
  stream({ ...edit, type: 'tool_execution_end', result: {} })
  stream({ type: 'compaction_end', reason: 'manual', result: { usage: { input: 97, output: 3 } } })
  assert.deepEqual(ledger, [100])
  assert.deepEqual(readings, [{ reset: true, compaction: 'manual' }])
  assert.match(JSON.stringify(activities), /"kind":"edits".*before1.*after1.*before2.*after2/)
})

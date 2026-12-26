import assert from 'node:assert/strict'
import os from 'node:os'
import path from 'node:path'
import { createInterface } from 'node:readline'
import { createRequire } from 'node:module'
import { createServer } from 'node:http'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { once } from 'node:events'
import { randomUUID } from 'node:crypto'
import { spawn } from 'node:child_process'

// node --import tsx scripts/probe-chat-context.mjs codex [--skills] [--controls] [--instructions] [--custom-base]
// Run one family per process: Codex itself installs built-in skills on first use.
// The default unit is UTF-8 bytes. For a common token estimate point
// CV_CONTEXT_TOKENIZER_DIR at a temporary npm prefix containing js-tiktoken.
const prefix = process.env.CV_CONTEXT_TOKENIZER_DIR
const tok = prefix ? createRequire(path.resolve(prefix, 'audit.cjs'))('js-tiktoken').getEncoding('o200k_base') : null
const size = (x) => {
  if (x === undefined) return 0
  const value = typeof x === 'string' ? x : JSON.stringify(x)
  return tok ? tok.encode(value, [], []).length : Buffer.byteLength(value)
}
const provider = process.argv[2] ?? 'codex'
const map = { codex: 'gpt-6.3-astra', claude: 'claude-opus-5-6', gemini: 'gemini-4-carbon', pi: 'gpt-6.3-astra' }
if (!Object.hasOwn(map, provider)) throw Error('Use codex, claude, gemini or pi.')
const { resolveProviderCommandLaunch } = await import('../server/provider-command-launch.ts')
for (const k of Object.keys(process.env)) if (k.startsWith('CHILL_VIBE_')) delete process.env[k]

for (const key of Object.keys(process.env)) {
  if (/^(ANTHROPIC_|GOOGLE_|GEMINI_|CLAUDE|OPENAI_|CODEX_|PI_)/i.test(key)) delete process.env[key]
}
const root = await mkdtemp(path.join(os.tmpdir(), 'cv-context-'))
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
await mkdir(process.env.CODEX_HOME)
await mkdir(process.env.CLAUDE_CONFIG_DIR)
const customBase = provider === 'codex' && process.argv.includes('--custom-base')
const checkCodex = provider === 'codex' && (customBase || process.argv.includes('--instructions'))
let legacyWarnings = 0
if (checkCodex) {
  if (customBase) await writeFile(path.join(process.env.CODEX_HOME, 'base.md'), 'CV_CUSTOM_BASE')
  const baseConfig = customBase ? 'model_instructions_file = "base.md"\n' : ''
  await writeFile(path.join(process.env.CODEX_HOME, 'config.toml'), baseConfig + 'developer_instructions = "CV_PERSONAL_SENTINEL"\n')
  await writeFile(path.join(workspacePath, 'AGENTS.md'), 'CV_PROJECT_SENTINEL')
}
if (process.argv.includes('--skills')) {
  for (const provider of ['codex', 'claude', 'gemini']) {
    for (let i = 0; i < 6; i++) {
      const name = 'sample-' + provider + '-' + i
      const dir = path.join(workspacePath, '.' + provider, 'skills', name)
      await mkdir(dir, { recursive: true })
      await writeFile(
        path.join(dir, 'SKILL.md'),
        '---\nname: ' +
          name +
          '\ndescription: Sample ' +
          provider +
          ' ' +
          i +
          ' helper for formatting change logs. Only when specifically requested.\n---\nBody never included.',
      )
    }
  }
}

const { launchProviderRun, setProviderRuntimeSettingsOverride, resolveCommand } = await import('../server/providers.ts')
const { chatRequestSchema } = await import('../shared/schema.ts')
const { createDefaultSettings } = await import('../shared/default-state.ts')
const secret = randomUUID()
const seen = []
const server = createServer(async (req, res) => {
  const chunks = []
  for await (const c of req) chunks.push(c)
  const raw = Buffer.concat(chunks).toString('utf8')
  const url = req.url ?? ''
  if (!/responses$|^\/v1\/messages|streamGenerateContent/.test(url) || url.includes('count_tokens'))
    return res.writeHead(404).end()
  const body = JSON.parse(raw)
  seen.push(body)
  const text = '收到 CV_REPLY'
  const sse = (type, data) => res.write('event: ' + type + '\ndata: ' + JSON.stringify({ type, ...data }) + '\n\n')
  const send = (data) => res.write('data: ' + JSON.stringify(data) + '\n\n')
  res.writeHead(200, { 'content-type': 'text/event-stream' })
  if (url.includes('streamGenerateContent')) {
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
const url = 'http://127.0.0.1:' + server.address().port
const settings = createDefaultSettings()
settings.cliRoutingEnabled = true
settings.resilientProxyEnabled = false
for (const provider of ['codex', 'claude', 'gemini'])
  settings.providerProfiles[provider] = {
    activeProfileId: provider,
    profiles: [{ id: provider, name: provider, baseUrl: provider === 'codex' ? url + '/v1' : url, apiKey: secret }],
  }
setProviderRuntimeSettingsOverride(settings)
const { resolveProviderRuntime } = await import('../server/providers.ts')
const { geminiSseProxyPool } = await import('../server/gemini-sse-proxy.ts')
async function direct(provider, model, prompt, session, legacy = false) {
  const runtime = await resolveProviderRuntime(provider === 'pi' ? 'codex' : provider, { model })
  const cmd = await resolveCommand(provider)
  const env = { ...runtime.env }
  const args =
    provider === 'codex'
      ? [...runtime.args, '-c', 'features.step_model_switching=true', 'app-server']
      : provider === 'claude'
        ? [
            '-p',
            '--verbose',
            '--output-format',
            'stream-json',
            '--permission-mode',
            'bypassPermissions',
            '--model',
            model,
            ...(session ? ['--resume', session] : []),
          ]
        : provider === 'pi'
          ? [
              '--offline',
              '--mode',
              'json',
              '-p',
              '--provider',
              'openai',
              '--model',
              model,
              '--session',
              path.join(root, 'baseline.jsonl'),
              '--tools',
              process.platform === 'win32' ? 'read,powershell,edit,write' : 'read,bash,edit,write',
              '--thinking',
              'medium',
            ]
          : [
              '--output-format',
              'stream-json',
              '--approval-mode',
              'yolo',
              '--model',
              model,
              ...(session ? ['--resume', session] : []),
            ]
  if (provider === 'pi') {
    const dir = path.join(root, 'agent')
    await mkdir(dir, { recursive: true })
    env.PI_CODING_AGENT_DIR = dir
    await writeFile(
      path.join(dir, 'models.json'),
      JSON.stringify({ providers: { openai: { baseUrl: url + '/v1', apiKey: secret } } }),
    )
  }
  const launch = await resolveProviderCommandLaunch({ command: cmd, args })
  const child = spawn(launch.command, launch.args, { cwd: workspacePath, env, windowsHide: true, stdio: 'pipe' })
  const timeout = setTimeout(() => child.kill(), 35000)
  let errors = '',
    done = false
  child.stderr.on('data', (data) => (errors = (errors + data).slice(-500)))
  child.stdin.on('error', () => {})
  const send = (id, method, params = {}) => child.stdin.write(JSON.stringify({ id, method, params }) + '\n')
  const params = {
    model,
    cwd: workspacePath,
    approvalPolicy: 'never',
    sandbox: 'danger-full-access',
    ...(legacy ? { baseInstructions: 'CV_OLD <ask-user-question> <chill-vibe-pending minutes="1">' } : {}),
    ...(session ? { threadId: session } : {}),
  }
  createInterface({ input: child.stdout }).on('line', (line) => {
    if (!line.startsWith('{')) return
    const m = JSON.parse(line)
    if (provider === 'codex') {
      if (m.error) {
        errors = JSON.stringify(m.error)
        child.kill()
        return
      }
      if (m.id === 1) {
        send(undefined, 'initialized')
        send(2, session ? 'thread/resume' : 'thread/start', params)
      }
      if (m.id === 2) {
        session = m.result.thread.id
        send(3, 'turn/start', {
          threadId: session,
          input: [{ type: 'text', text: prompt, text_elements: [] }],
          cwd: workspacePath,
          approvalPolicy: 'never',
          sandboxPolicy: { type: 'dangerFullAccess' },
          model,
          effort: 'medium',
        })
      }
      if (m.method === 'turn/completed') {
        done = m.params.turn.status === 'completed'
        child.kill()
      }
    } else {
      if (m.session_id) session = m.session_id
      if (m.type === 'session') session = m.id
      if (m.type === 'result' || m.type === 'agent_end') done = true
    }
  })
  if (provider === 'codex')
    send(1, 'initialize', {
      clientInfo: { name: 'chill-vibe', version: '0.1.0' },
      capabilities: { experimentalApi: true },
    })
  else child.stdin.end(prompt + '\n')
  await once(child, 'close')
  clearTimeout(timeout)
  if (!session || !done) throw Error(provider + ' baseline: ' + errors.replaceAll(secret, '[redacted]'))
  return session
}
async function host(provider, model, prompt, sessionId, mode, cardId) {
  const request = chatRequestSchema.parse({
    agentEngine: provider === 'pi' ? 'pi' : undefined,
    provider: provider === 'pi' ? 'codex' : provider,
    model,
    cardId,
    workspacePath,
    prompt,
    sessionId,
    reasoningEffort: 'medium',
    language: 'zh-CN',
    computerUseEnabled: mode === 'extras',
    desktopControlEnabled: mode === 'extras',
    confidentCloseEnabled: mode === 'extras' || (mode === 'changed' && !!sessionId),
    crossProviderSkillReuseEnabled: mode !== 'off',
  })
  let child, timer
  try {
    await new Promise((resolve, reject) => {
      timer = setTimeout(() => {
        child?.kill()
        reject(new Error('timeout ' + provider))
      }, 40000)
      launchProviderRun(request, {
        onSession(s) {
          sessionId = s
        },
        onDelta() {},
        onLog(msg) {
          if (checkCodex && msg.includes('这条旧会话无法核实原生指令')) legacyWarnings++
        },
        onAssistantMessage() {},
        onActivity() {},
        onDone: resolve,
        onError: (t) => reject(new Error(t.slice(0, 200))),
      }).then((c) => {
        child = c
      }, reject)
    })
  } finally {
    clearTimeout(timer)
  }
  return sessionId
}
let nativeBase
const modes = [
  'native',
  ...(process.argv.includes('--skills') ? ['off'] : []),
  'cv',
  ...(checkCodex ? ['legacy', 'changed'] : []),
  ...(process.argv.includes('--controls') ? ['extras'] : []),
]
try {
  const { readCliVersion } = await import('../server/cli-compat-manager.ts')
  const command = await resolveCommand(provider)
  assert.ok(command, provider + ' not installed')
  console.log({ provider, version: await readCliVersion(command), unit: tok ? 'o200k_base (estimate)' : 'UTF-8 bytes' })
  const model = map[provider]
  for (const mode of modes) {
    const cardId = randomUUID()
    let session
    for (let i = 1; i <= (checkCodex ? 3 : 2); i++) {
      const prompt = i === 1 ? '你好 CV_SAMPLE_A' : '继续 CV_SAMPLE_B'
      const prev = seen.length
      const priorThread = session
      session =
        mode === 'native' || (mode === 'legacy' && i === 1)
          ? await direct(provider, model, prompt, session, mode === 'legacy')
          : await host(provider, model, prompt, session, mode, cardId)
      const hit = seen.slice(prev).filter((b) => JSON.stringify(b).includes('CV_SAMPLE_' + (i === 1 ? 'A' : 'B')))
      assert.equal(hit.length, 1, provider + '/' + mode + '/' + i + ': expected one request')
      const body = hit[0]
      if (checkCodex) {
        if (priorThread) assert.equal(session, priorThread, 'unexpected Codex thread replacement')
        const parts = body.input.flatMap((item) => item.content?.map((part) => part.text) ?? [])
        if (!nativeBase) nativeBase = body.input.find((item) => item.role === 'developer' && item.content)?.content[0].text
        if (customBase) assert.equal(nativeBase, 'CV_CUSTOM_BASE')
        assert.equal(legacyWarnings, 0, 'unexpected legacy base warning')
        if (mode !== 'legacy' || i > 1) {
          const bases = parts.filter((part) => part?.includes(nativeBase))
          assert.ok(nativeBase && bases.length === 1, mode + ': missing or duplicated native model instructions')
          if (mode === 'legacy') {
            const lastUpdate = parts.filter((part) => part?.startsWith('<model_instructions>')).at(-1)
            assert.ok(lastUpdate?.includes(nativeBase), 'legacy host base returned after migration')
          }
        }
        if (mode === 'changed') assert.equal(parts.join('\n').includes('<chill-vibe-confident-close>'), i >= 2)
        for (const sentinel of ['CV_PROJECT_SENTINEL', 'CV_PERSONAL_SENTINEL']) {
          assert.equal(parts.join('\n').split(sentinel).length - 1, 1, sentinel)
        }
      }
      if (i >= 2) assert.ok(JSON.stringify(body).includes('CV_REPLY'), 'missing prior assistant answer')
      const { instructions, input, messages, system, systemInstruction, contents, tools } = body
      const sys = instructions ?? system ?? systemInstruction,
        data = input ?? messages ?? contents
      const sum = [sys, data, tools].reduce((n, v) => n + size(v), 0)
      const copies = JSON.stringify(body).split('<chill-vibe-pending').length - 1
      const updated = (mode === 'legacy' || mode === 'changed') && i >= 2
      assert.equal(copies, mode === 'native' ? 0 : updated ? 2 : 1, 'unexpected host prompt count')
      console.log(mode, i, { system: size(sys), conversation: size(data), tools: size(tools), sum, copies })
    }
  }
} finally {
  setProviderRuntimeSettingsOverride(null)
  server.close()
  server.closeAllConnections()
  await geminiSseProxyPool.dispose()
  await rm(root, { recursive: true, force: true, maxRetries: 5 })
}

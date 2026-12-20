// node --import tsx scripts/probe-codex-stale-resume.mts
// Real app-server, temporary homes, synthetic card and loopback-only Responses.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createDefaultState } from '../shared/default-state.ts'
import { chatRequestSchema, type ImageAttachment, type StreamErrorEvent } from '../shared/schema.ts'
import { attachImagesToMessageMeta } from '../shared/chat-attachments.ts'
import { launchProviderRun, setProviderRuntimeSettingsOverride } from '../server/providers.ts'
import { resolveMissingSessionReplay } from '../src/chat-request-seeding.ts'

const root = await mkdtemp(path.join(tmpdir(), 'cv-codex-replay-'))
const data = path.join(root, 'data')
const home = path.join(root, '.codex')
const bodies: string[] = []
const routes: string[] = []
const endpoint = createServer(async (req, res) => {
  if (!req.url?.endsWith('/responses')) return res.writeHead(404).end()
  let raw = ''
  for await (const chunk of req) raw += chunk
  routes.push(req.url)
  bodies.push(raw)
  res.writeHead(200, { 'content-type': 'text/event-stream' })
  const event = (type: string, fields: object) =>
    res.write('event: ' + type + '\ndata: ' + JSON.stringify({ type, ...fields }) + '\n\n')
  const text = 'fixture complete'
  const item = { type: 'message', role: 'assistant', id: 'msg_1', status: 'completed', content: [{ type: 'output_text', text }] }
  event('response.created', { response: { id: 'resp_1', status: 'in_progress', output: [] } })
  event('response.output_item.added', { output_index: 0, item: { ...item, content: [] } })
  event('response.output_text.delta', { output_index: 0, content_index: 0, item_id: item.id, delta: text })
  event('response.output_item.done', { output_index: 0, item })
  event('response.completed', { response: { id: 'resp_1', status: 'completed', output: [item] } })
  res.end()
})

const run = (sessionId?: string, prompt = '', attachments: ImageAttachment[] = []) =>
  new Promise<{ id?: string; error?: StreamErrorEvent }>((resolve, reject) => {
    let id: string | undefined
    let child: Awaited<ReturnType<typeof launchProviderRun>>
    const timer = setTimeout(() => { child?.kill(); reject(new Error('CLI timed out')) }, 20000)
    const finish = (error?: StreamErrorEvent) => { clearTimeout(timer); resolve({ id, error }) }
    void launchProviderRun(chatRequestSchema.parse({
      provider: 'codex', model: 'gpt-6.3-astra', workspacePath: root, cardId: 'probe',
      prompt, sessionId, attachments, sandboxMode: 'read-only', approvalPolicy: 'never',
      codexDestructiveCommandProtectionEnabled: false, crossProviderSkillReuseEnabled: false,
    }), {
      onSession: value => { id = value }, onDelta() {}, onAssistantMessage() {}, onActivity() {}, onLog() {},
      onError: (message, _hint, recovery) => finish({ message, ...recovery }),
      onDone: () => finish(),
    }).then(process => { child = process }, error => { clearTimeout(timer); reject(error) })
  })

try {
  await new Promise<void>(resolve => endpoint.listen(0, '127.0.0.1', resolve))
  const address = endpoint.address()
  assert.ok(address && typeof address === 'object')
  const url = 'http://127.0.0.1:' + address.port + '/v1'
  Object.assign(process.env, {
    HOME: root, USERPROFILE: root, CODEX_HOME: home, CHILL_VIBE_DATA_DIR: data,
    CHILL_VIBE_EXTERNAL_HISTORY_HOME: root, OPENAI_BASE_URL: url, OPENAI_API_KEY: 'probe',
  })
  const state = createDefaultState(root, 'en')
  state.settings.cliRoutingEnabled = false
  setProviderRuntimeSettingsOverride(state.settings)
  await mkdir(path.join(data, 'attachments'), { recursive: true })
  await writeFile(path.join(data, 'state.json'), JSON.stringify(state))
  const now = new Date()
  const day = path.join(home, 'sessions', ...now.toISOString().slice(0, 10).split('-'))
  await mkdir(day, { recursive: true })
  await writeFile(path.join(home, 'config.toml'), [
    'model_provider="chill_vibe_switch"', '[model_providers.chill_vibe_switch]', 'name="probe"',
    'base_url="' + url + '"', 'wire_api="responses"', 'requires_openai_auth=false',
  ].join('\n'))
  const stamp = now.toISOString().slice(0, 19).replaceAll(':', '-')
  const emptyId = randomUUID()
  await writeFile(path.join(day, 'rollout-' + stamp + '-' + emptyId + '.jsonl'), '')
  const failures = [await run(emptyId), await run(randomUUID())]
  console.log('empty, missing:', failures, 'model requests:', bodies.length)
  for (const failure of failures) {
    assert.equal(failure.error?.recoveryMode, 'replay-history')
    assert.equal(failure.id, undefined)
  }
  assert.equal(bodies.length, 0)
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64')
  const image: ImageAttachment = { id: randomUUID() + '.png', fileName: 'test.png', sizeBytes: png.length, mimeType: 'image/png' }
  await writeFile(path.join(data, 'attachments', image.id), png)
  const replay = resolveMissingSessionReplay({
    provider: 'codex', model: 'gpt-6.3-astra', status: 'error', providerSessions: {}, messages: [
      { id: 'u', role: 'user', content: '回环验证原任务', createdAt: now.toISOString(), meta: attachImagesToMessageMeta([image]) },
      { id: 'a', role: 'assistant', content: '进度记录', createdAt: now.toISOString() },
    ],
  }, 'zh-CN')
  assert.ok(replay)
  const fresh = await run(undefined, replay.prompt, replay.attachments)
  assert.ok(fresh.id && !fresh.error, JSON.stringify(fresh))
  assert.equal(bodies.length, 1)
  assert.ok(['回环验证原任务', '进度记录', '请继续', 'input_image'].every(text => bodies[0].includes(text)))
  const followUp = await run(fresh.id)
  assert.ok(!followUp.error && (!followUp.id || followUp.id === fresh.id), JSON.stringify(followUp))
  assert.equal(bodies.length, 2)
  assert.ok(bodies[1].includes('回环验证原任务') && bodies[1].includes('Please continue.'))
  console.log('OK: one seeded turn with image, then native resume after process restart')
  // The temporary routing provider used by the saved thread is no longer installed.
  await writeFile(path.join(home, 'config.toml'), [
    'model_provider="current"', '[model_providers.current]', 'name="current"',
    'base_url="' + url + '/current"', 'wire_api="responses"', 'requires_openai_auth=false',
  ].join('\n'))
  const migrated = await run(fresh.id)
  assert.ok(migrated.id && migrated.id !== fresh.id && !migrated.error, JSON.stringify(migrated))
  assert.equal(bodies.length, 3)
  assert.ok(['回环验证原任务', 'input_image', 'fixture complete', 'Please continue.'].every(text => bodies[2].includes(text)))
  const next = await run(migrated.id, 'after migration')
  assert.ok(!next.error && (!next.id || next.id === migrated.id), JSON.stringify(next))
  assert.equal(bodies.length, 4)
  assert.deepEqual(routes, ['/v1/responses', '/v1/responses', '/v1/current/responses', '/v1/current/responses'])
  assert.ok(bodies[3].includes('after migration') && bodies[3].includes('回环验证原任务'))
  console.log('OK: missing provider fork preserves history and resumes on the next turn')
} finally {
  endpoint.close()
  endpoint.closeAllConnections()
  await rm(root, { recursive: true, force: true, maxRetries: 5 })
}

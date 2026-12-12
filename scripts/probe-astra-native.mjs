// Run with node scripts/probe-astra-native.mjs. Only synthetic fixtures go to loopback.
// Verify the installed app-server, not just the TS declarations or a fake CLI.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createInterface } from 'node:readline'

const model = 'gpt-6.3-astra'
const cwd = await mkdtemp(path.join(tmpdir(), 'cv-astra-'))
const audio = path.join(cwd, 'sample.wav')
const image = path.join(cwd, 'sample.png')
const wav = Buffer.alloc(32044)
wav.write('RIFF')
wav.writeUInt32LE(wav.length - 8, 4)
wav.write('WAVEfmt ', 8)
wav.writeUInt32LE(16, 16)
wav.writeUInt16LE(1, 20)
wav.writeUInt16LE(1, 22)
wav.writeUInt32LE(16000, 24)
wav.writeUInt32LE(32000, 28)
wav.writeUInt16LE(2, 32)
wav.writeUInt16LE(16, 34)
wav.write('data', 36)
wav.writeUInt32LE(wav.length - 44, 40)
await writeFile(audio, wav)
await writeFile(image, Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64'))

let capture
const wire = new Promise(resolve => { capture = resolve })
const server = createServer(async (req, res) => {
  if (!req.url.endsWith('/responses')) return res.writeHead(404).end()
  let body = ''
  for await (const chunk of req) body += chunk
  // Keep the step open so the update targets a live turn; never print prompt contents.
  capture(JSON.parse(body))
})
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
const args = [
  'app-server', '-c', 'features.step_model_switching=true', '-c', 'model_provider="probe"',
  '-c', `model_providers.probe={name="probe",base_url="http://127.0.0.1:${server.address().port}/v1",wire_api="responses",requires_openai_auth=false}`,
]
const child = process.platform === 'win32'
  ? spawn(process.execPath, [path.join(process.env.APPDATA, 'npm/node_modules/@openai/codex/bin/codex.js'), ...args], { cwd })
  : spawn('codex', args, { cwd })
child.stderr.resume()
const pending = new Map()
let serial = 0
const send = (method, params) => new Promise((resolve, reject) => {
  const id = ++serial
  pending.set(id, { resolve, reject })
  child.stdin.write(JSON.stringify({ method, params, id }) + '\n')
})
createInterface({ input: child.stdout }).on('line', line => {
  const { id, result, error } = JSON.parse(line)
  const handler = pending.get(id)
  if (!handler) return
  pending.delete(id)
  if (error) handler.reject(new Error(error.message))
  else handler.resolve(result)
})

async function probe() {
  await send('initialize', { clientInfo: { name: 'cv-probe', version: '1' }, capabilities: { experimentalApi: true } })
  child.stdin.write('{"method":"initialized"}\n')
  const catalog = await send('model/list', { includeHidden: true })
  const entry = catalog.data.find(item => item.model === model)
  assert.ok(entry?.supportedReasoningEfforts.some(tier => tier.reasoningEffort === 'persistent'))
  assert.ok(entry.inputModalities.includes('audio'))
  const { thread } = await send('thread/start', { model, cwd, ephemeral: true, approvalPolicy: 'never', sandbox: 'read-only' })
  const input = [
    { type: 'text', text: 'test', text_elements: [] },
    { type: 'localImage', path: image, detail: 'original' },
    { type: 'localAudio', path: audio },
  ]
  const { turn } = await send('turn/start', { threadId: thread.id, input, model, effort: 'persistent' })
  const body = await wire
  assert.equal(body.model, model)
  assert.ok(JSON.stringify(body.input).includes('<persistent_mode>'))
  const items = body.input.flatMap(item => Array.isArray(item.content) ? item.content : [])
  for (const type of ['input_image', 'input_audio']) assert.ok(items.some(item => item.type === type), type)
  const tools = [...(body.tools ?? []), ...body.input.flatMap(item => item.tools ?? [])]
    .flatMap(tool => tool.tools ?? [tool]).map(tool => tool.name)
  for (const name of ['followup_task', 'interrupt_agent', 'send_message', 'wait_agent', 'request_user_input_async']) {
    assert.ok(tools.includes(name), name)
  }
  const target = { threadId: thread.id, turnId: turn.id }
  assert.equal((await send('turn/settings/update', { ...target, effort: 'high' })).status, 'applied')
  await send('turn/interrupt', target)
  console.log('Astra: catalog, persistent, image, audio, v2, async, live effort and interrupt OK')
}

let timeout
try {
  await Promise.race([probe(), new Promise((_, reject) => {
    timeout = setTimeout(() => reject(new Error('Astra probe timed out')), 30000)
  })])
} finally {
  clearTimeout(timeout)
  child.stdin.end()
  server.close()
  server.closeAllConnections()
  await rm(cwd, { recursive: true, force: true, maxRetries: 3 })
}

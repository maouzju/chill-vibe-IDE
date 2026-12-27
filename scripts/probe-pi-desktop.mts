// pnpm build; node --import tsx scripts/probe-pi-desktop.mts
// Hidden Electron, private state and a real Pi on PATH. No user's card or endpoint.
import assert from 'node:assert/strict'
import { pathToFileURL } from 'node:url'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { _electron as electron } from '@playwright/test'
import { engineText } from '../shared/i18n.ts'
import { createDefaultState } from '../shared/default-state.ts'
import { createHeadlessElectronRuntimeEnv } from '../tests/electron-test-env.ts'
import { getElectronTestRendererUrl } from '../tests/ensure-electron-runtime-build.ts'

const root = await mkdtemp(path.join(os.tmpdir(), 'cv-pi-desktop-'))
const workspace = path.join(root, 'sample')
const dataDir = path.join(root, 'data')
const capture = process.env.CV_PI_SCREENSHOTS
// Pass the real Pi CLI JS entry as CV_PI_MEMBER_CLI to exercise Codex membership.
const memberCli = process.env.CV_PI_MEMBER_CLI
const replies = ['收到第一条。', '第二条也收到了。']
const requests: string[] = []
let attempts = 0
let key = randomUUID()
const server = createServer(async (req, res) => {
  attempts++
  const data = []
  for await (const c of req) data.push(c)
  if (req.headers.authorization !== 'Bearer ' + key || req.url !== (memberCli ? '/backend-api/codex/responses' : '/v1/responses') ||
      (memberCli && req.headers['chatgpt-account-id'] !== 'fixture-account')) return res.writeHead(404).end()
  const body = Buffer.concat(data).toString('utf8')
  requests.push(body)
  const text = replies[requests.length - 1] ?? 'Unexpected extra turn'
  res.writeHead(200, { 'content-type': 'text/event-stream' })
  const emit = (type: string, payload: object) =>
    res.write('event: ' + type + '\ndata: ' + JSON.stringify({ type, ...payload }) + '\n\n')
  const item = {
    type: 'message',
    role: 'assistant',
    id: 'msg_' + randomUUID(),
    status: 'completed',
    content: [{ type: 'output_text', text, annotations: [] }],
  }
  const id = 'resp_' + randomUUID()
  emit('response.created', { response: { id, status: 'in_progress', output: [] } })
  emit('response.output_item.added', { output_index: 0, item: { ...item, status: 'in_progress', content: [] } })
  emit('response.content_part.added', {
    output_index: 0,
    content_index: 0,
    part: { type: 'output_text', text: '', annotations: [] },
  })
  emit('response.output_text.delta', { output_index: 0, content_index: 0, delta: text })
  emit('response.output_item.done', { output_index: 0, item })
  emit('response.completed', {
    response: {
      id,
      status: 'completed',
      output: [item],
      usage: { input_tokens: 108857, output_tokens: 6, total_tokens: 108863 },
    },
  })
  res.end()
})
server.listen(0, '127.0.0.1')
await once(server, 'listening')
try {
  await Promise.all([mkdir(workspace), mkdir(dataDir), capture && mkdir(capture, { recursive: true })])
  const state = createDefaultState(workspace, 'zh-CN')
  state.columns = state.columns.slice(0, 1)
  const column = state.columns[0]!
  column.title = '本地测试'
  const card = Object.values(column.cards)[0]!
  const model = 'gpt-6.3-astra'
  const home = path.join(root, '.codex')
  await mkdir(home)
  await writeFile(path.join(home, 'models_cache.json'), JSON.stringify({ models: [{
    slug: model, context_window: 272000, max_context_window: 872000, effective_context_window_percent: 95,
  }] }))
  await writeFile(path.join(home, 'config.toml'), 'model_context_window = 1000000\n')
  card.provider = 'codex'
  card.model = model
  card.title = 'Pi 连通测试'
  column.model = model
  state.settings.requestModels.codex = model
  Object.assign(state.settings, {
    theme: 'dark',
    cliRoutingEnabled: true,
    cliRoutingDisabledProviders: [],
    computerUseEnabled: false,
    desktopControlEnabled: false,
    resilientProxyEnabled: false,
    confidentCloseEnabled: false,
  })
  state.settings.providerProfiles.codex = {
    activeProfileId: 'loop',
    profiles: [
      {
        id: 'loop',
        name: '本地回环',
        apiKey: key,
        baseUrl: 'http://127.0.0.1:' + (server.address() as { port: number }).port + '/v1',
      },
    ],
  }
  if (memberCli) {
    // Redirect only inside the disposable Pi process. Production cannot override
    // the membership host. Disable web sockets so the fixture always observes SSE.
    const loop = 'http://127.0.0.1:' + (server.address() as { port: number }).port
    const wrapper = [
      '#!/usr/bin/env node',
      "import { zstdDecompressSync } from 'node:zlib'",
      "import { Socket } from 'node:net'",
      "const connect = Socket.prototype.connect",
      "Socket.prototype.connect = function (...args) {",
      "  const opts = Array.isArray(args[0]) ? args[0][0] : args[0]",
      "  if (opts?.host !== '127.0.0.1') throw Error('Only loopback allowed: ' + opts?.host)",
      "  return connect.apply(this, args)",
      "}",
      "Object.defineProperty(globalThis, 'WebSocket', { get: () => undefined, set() {} })",
      'const original = globalThis.fetch',
      'const loopFetch = (url, init) => {',
      "  if (String(url) !== 'https://chatgpt.com/backend-api/codex/responses') throw Error('Unexpected URL')",
      '  const headers = new Headers(init.headers)',
      "  const body = headers.get('content-encoding') === 'zstd' ? zstdDecompressSync(init.body) : init.body",
      "  headers.delete('content-encoding')",
      '  return original(' + JSON.stringify(loop) + ' + new URL(url).pathname, { ...init, headers, body })',
      '}',
      "Object.defineProperty(globalThis, 'fetch', { get: () => loopFetch, set() {} })",
      'await import(' + JSON.stringify(pathToFileURL(memberCli).href) + ')',
    ].join('\n')
    await writeFile(path.join(root, 'pi.mjs'), wrapper, { mode: 0o755 })
    if (process.platform === 'win32') await writeFile(path.join(root, 'pi.cmd'), '@node "%dp0%\\pi.mjs" %*')
    else await writeFile(path.join(root, 'pi'), wrapper, { mode: 0o755 })
    // Windows inherits Path, and a second PATH entry can silently lose precedence.
    const { resolveSystemCommand } = await import('../server/providers.ts')
    const codex = await resolveSystemCommand('codex')
    assert.ok(codex)
    process.env.PATH = [root, path.dirname(codex), path.dirname(process.execPath),
      ...(process.platform === 'win32' ? [path.join(process.env.SystemRoot!, 'System32')] : ['/usr/bin', '/bin']),
    ].join(path.delimiter)
    assert.equal(await resolveSystemCommand('pi'), path.join(root, process.platform === 'win32' ? 'pi.cmd' : 'pi'))
    state.settings.providerProfiles.codex = {
      activeProfileId: 'member',
      profiles: [{ id: 'member', name: '官方会员登录', authMode: 'cli-login', baseUrl: '', apiKey: '' }],
    }
  }
  const file = path.join(dataDir, 'state.json')
  await writeFile(file, JSON.stringify(state))
  const executablePath = process.env.CV_PI_EXE
  let originalId = ''
  for (let round = 0; round < (memberCli ? 4 : 2); round++) {
    if (round === 3) {
      await writeFile(path.join(root, '.codex', 'auth.json'), JSON.stringify({ auth_mode: 'apikey', OPENAI_API_KEY: 'unrelated' }))
    } else if (memberCli) {
      const enc = (v: object) => Buffer.from(JSON.stringify(v)).toString('base64url')
      const claims = { sub: 'fixture', exp: Math.floor(Date.now() / 1000) + 3600, jti: randomUUID(),
        'https://api.openai.com/auth': { chatgpt_account_id: 'fixture-account', chatgpt_user_id: round === 2 ? 'different-user' : 'fixture', chatgpt_plan_type: 'plus' } }
      key = enc({ alg: 'none' }) + '.' + enc(claims) + '.fixture'
      await writeFile(path.join(root, '.codex', 'auth.json'), JSON.stringify({
        auth_mode: 'chatgpt', last_refresh: new Date().toISOString(),
        tokens: { access_token: key, id_token: key, account_id: 'fixture-account', refresh_token: 'fixture-refresh' },
      }))
    }
    const app = await electron.launch({
      executablePath,
      args: [...(executablePath ? [] : ['.']), '--user-data-dir=' + path.join(root, 'user')],
      cwd: process.cwd(),
      env: createHeadlessElectronRuntimeEnv({
        VITE_DEV_SERVER_URL: executablePath ? undefined : getElectronTestRendererUrl(),
        CHILL_VIBE_OFFSCREEN_RUNTIME_TESTS: '1',
        CHILL_VIBE_DISABLE_SINGLE_INSTANCE_LOCK: '1',
        CHILL_VIBE_ALLOW_SHARED_DATA_DIR: '1',
        CHILL_VIBE_DATA_DIR: dataDir,
        CHILL_VIBE_DEFAULT_WORKSPACE: workspace,
        HOME: root,
        USERPROFILE: root,
        CLAUDE_CONFIG_DIR: path.join(root, '.claude'),
        CODEX_HOME: path.join(root, '.codex'),
        GEMINI_CLI_HOME: root,
      }),
    })
    const errors: string[] = []
    const page = await app.firstWindow()
    page.on('pageerror', (e) => errors.push(e.message))
    page.setDefaultTimeout(20000)
    const shot = async (name: string) => {
      if (!capture) return
      await page.mouse.move(10, 10)
      await page.waitForTimeout(350)
      const png = await app.evaluate(async ({ BrowserWindow }) => {
        const win = BrowserWindow.getAllWindows()[0]!
        return (await win.webContents.capturePage()).toPNG().toString('base64')
      })
      await writeFile(path.join(capture, name + '.png'), Buffer.from(png, 'base64'))
    }
    try {
      assert.equal(
        await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().some((w) => w.isVisible())),
        false,
      )
      await page.setViewportSize({ width: 680, height: 720 })
      const trigger = page.locator('.composer-settings-trigger').first()
      const textarea = page.locator('.composer textarea').first()
      await trigger.waitFor()
      const reminder = page.locator('.cli-reminder').getByText('明天再提醒')
      if (await reminder.isVisible()) await reminder.click()
      if (!round) {
        await shot('0-native')
        await trigger.click()
        const engine = page.locator('.composer-engine-select')
        assert.equal(await engine.inputValue(), 'native')
        await shot('1-menu')
        await engine.selectOption('pi')
        await engine.blur()
        await shot('2-pi')
        await trigger.click()
      }
      assert.match(await page.locator('.model-select-label').first().innerText(), /Pi/)
      const prompt = round ? '第二条：继续本地回环测试。' : '第一条：本地回环测试。'
      await textarea.fill(prompt)
      if (!round) await shot('3-send')
      await textarea.press('Enter')
      if (round >= 2) {
        const expected = round === 2 ? engineText(false).binding : engineText(false).memberLogin
        await page.getByText(expected, { exact: true }).first().waitFor()
        await page.waitForFunction(() => !document.querySelector('.card-shell.is-streaming'))
        assert.equal(attempts, 2, 'changed account or non-member login must never reach the model')
        await shot(round === 2 ? '6-account' : '7-login')
        console.log('blocked before network:', round === 2 ? 'account changed' : 'API key instead of membership')
        continue
      }
      await page.getByText(replies[round]!, { exact: true }).first().waitFor({ timeout: 30000 })
      await page.waitForFunction(() => !document.querySelector('.card-shell.is-streaming'))
      const meter = page.locator('.composer-context-usage').first()
      await meter.waitFor()
      assert.match(await meter.getAttribute('aria-label') ?? '', /108.9k.*828.4k.*13%/)
      if (capture) {
        await meter.hover()
        await page.waitForTimeout(750)
        await page.screenshot({ path: path.join(capture, 'pi-context.png') })
      }
      await shot(round ? '5-restored' : '4-reply')
      assert.equal(requests.length, round + 1)
      assert.equal(JSON.parse(requests.at(-1)!).model, model)
      assert.equal(requests.at(-1)!.split('第一条：本地回环测试。').length, 2)
      if (round) assert.ok(requests.at(-1)!.includes(replies[0]!))
      assert.deepEqual(errors, [])
    } catch (error) {
      await shot('error')
      console.log('page errors', errors, 'request count', requests.length)
      throw error
    } finally {
      await app.close()
    }
    const snapshot = JSON.parse(await readFile(file, 'utf8'))
    const saved = snapshot.columns[0].cards[card.id]
    const reading = saved.messages.findLast((m: { meta?: Record<string, string> }) => m.meta?.contextUsageSize)?.meta
    assert.equal(reading?.contextUsagePiWindowSource, 'runtime')
    if (!round && !memberCli) {
      // Upgrade a real parked session above the old threshold. No extra /compact may precede the next request.
      delete reading.contextUsagePiWindowSource
      reading.contextUsageUsed = '230000'
      reading.contextUsageSize = '272000'
      await writeFile(file, JSON.stringify(snapshot))
    }
    if (memberCli) {
      assert.ok(!JSON.stringify(saved).includes(key))
      const history = await readFile(path.join(dataDir, 'pi-sessions', saved.sessionId + '.jsonl'), 'utf8')
      assert.ok(!history.includes(key) && !history.includes('fixture-refresh'))
    }
    assert.equal(saved.agentEngine, 'pi')
    assert.ok(saved.sessionId.startsWith('pi-codex-'))
    if (round) assert.equal(saved.sessionId, originalId)
    originalId = saved.sessionId
    console.log('hidden Electron round', round + 1, 'OK')
  }
} finally {
  server.close()
  server.closeAllConnections()
  await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 150 })
}

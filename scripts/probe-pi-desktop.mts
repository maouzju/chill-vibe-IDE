// pnpm build; node --import tsx scripts/probe-pi-desktop.mts
// Hidden Electron, private state and a real Pi on PATH. No user's card or endpoint.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { _electron as electron } from '@playwright/test'
import { createDefaultState } from '../shared/default-state.ts'
import { createHeadlessElectronRuntimeEnv } from '../tests/electron-test-env.ts'
import { getElectronTestRendererUrl } from '../tests/ensure-electron-runtime-build.ts'

const root = await mkdtemp(path.join(os.tmpdir(), 'cv-pi-desktop-'))
const workspace = path.join(root, 'sample')
const dataDir = path.join(root, 'data')
const capture = process.env.CV_PI_SCREENSHOTS
const replies = ['收到第一条。', '第二条也收到了。']
const requests: string[] = []
const key = randomUUID()
const server = createServer(async (req, res) => {
  const data = []
  for await (const c of req) data.push(c)
  if (req.headers.authorization !== 'Bearer ' + key || req.url !== '/v1/responses') return res.writeHead(404).end()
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
      usage: { input_tokens: 500, output_tokens: 6, total_tokens: 506 },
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
  const file = path.join(dataDir, 'state.json')
  await writeFile(file, JSON.stringify(state))
  const executablePath = process.env.CV_PI_EXE
  let originalId = ''
  for (let round = 0; round < 2; round++) {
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
      await page.getByText(replies[round]!, { exact: true }).first().waitFor({ timeout: 30000 })
      await page.waitForFunction(() => !document.querySelector('.card-shell.is-streaming'))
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
    const saved = JSON.parse(await readFile(file, 'utf8')).columns[0].cards[card.id]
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

// 局域网远程派发的真机端到端（docs/specs/lan-remote-dispatch）：真 Electron（隐藏窗口、隔离数据目录）
// + 真 provider CLI + 无头浏览器扮演对方。会真的调用一次模型（很短的一问一答），所以不进自动测试，
// 改了派发 / 远程页面 / 渲染端执行器之后手动跑：
//
//   node scripts/run-vite.mjs build && node scripts/build-electron.mjs
//   node --import tsx scripts/e2e-remote-dispatch-electron.mjs [截图输出目录]
//
// 守的是用户 2026-12-01 报的两个现场：对方发完消息页面上什么都没有、刷新后也看不到历史对话；
// 主机把对方开的会话当成自己的关掉，对方那边毫无表示。
import assert from 'node:assert/strict'
import { mkdirSync } from 'node:fs'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

import { _electron as electron, chromium } from '@playwright/test'

import { createDefaultState } from '../shared/default-state.ts'

const shotDir = process.argv[2]
if (shotDir) {
  mkdirSync(shotDir, { recursive: true })
}

const provider = process.env.E2E_PROVIDER ?? 'claude'
const model = process.env.E2E_MODEL ?? 'claude-haiku-5-5'

const workspacePath = await mkdtemp(path.join(tmpdir(), 'cv-dispatch-ws-'))
const dataDir = await mkdtemp(path.join(tmpdir(), 'cv-dispatch-data-'))

const state = createDefaultState(workspacePath, 'zh-CN')
state.settings.language = 'zh-CN'
state.columns = [{ ...state.columns[0], provider, model, workspacePath }]
for (const card of Object.values(state.columns[0].cards)) {
  card.provider = provider
  card.model = model
}
state.updatedAt = new Date().toISOString()
await mkdir(dataDir, { recursive: true })
await writeFile(path.join(dataDir, 'state.json'), `${JSON.stringify(state, null, 2)}\n`, 'utf8')

const env = Object.fromEntries(
  Object.entries({
    ...process.env,
    CHILL_VIBE_HEADLESS_RUNTIME_TESTS: '1',
    CHILL_VIBE_DISABLE_MODEL_DISCOVERY: '1',
    VITE_DEV_SERVER_URL: pathToFileURL(path.join(process.cwd(), 'dist', 'client', 'index.html')).toString(),
    CHILL_VIBE_DISABLE_SINGLE_INSTANCE_LOCK: '1',
    CHILL_VIBE_ALLOW_SHARED_DATA_DIR: '1',
    CHILL_VIBE_DATA_DIR: dataDir,
    CHILL_VIBE_RUNTIME_PROFILE_ROOT: path.join(dataDir, 'runtime-profile'),
    CHILL_VIBE_DEFAULT_WORKSPACE: workspacePath,
    CHILL_VIBE_REMOTE_MONITOR_PORT: '0',
  }).filter((entry) => typeof entry[1] === 'string'),
)
delete env.ELECTRON_RUN_AS_NODE

const app = await electron.launch({ args: ['.'], cwd: process.cwd(), env })
const browser = await chromium.launch({ headless: true })
let failed = false

const step = (label) => console.log(`[e2e] ${label}`)

try {
  const desktop = await app.firstWindow()
  await desktop.waitForSelector('.pane-tab-panel.is-active .composer textarea', { timeout: 60000 })
  const hostTabs = desktop.locator('.workspace-column').first().locator('.pane-tab')
  const hostTabCount = await hostTabs.count()

  const columnId = state.columns[0].id
  const link = await desktop.evaluate(
    (id) => window.electronAPI.createRemoteDispatchLink({ columnId: id }),
    columnId,
  )
  step(`link created: ${link.url.replace(/token=.*/, 'token=…')}`)
  const remoteUrl = link.url.replace(/\/\/[^:/]+:/, '//127.0.0.1:')

  const remote = await browser.newPage({ viewport: { width: 1280, height: 800 } })
  const remoteErrors = []
  remote.on('pageerror', (error) => remoteErrors.push(String(error)))
  await remote.goto(remoteUrl)
  await remote.getByText('还没有会话，点「＋ 新会话」开始').waitFor({ timeout: 15000 })

  // 对方新建会话 → 主机这边多出一个 tab。
  await remote.getByRole('button', { name: '＋ 新会话' }).click()
  await remote.locator('.pane.is-focused .pane-composer').waitFor({ state: 'visible', timeout: 20000 })
  await desktop.waitForFunction(
    (expected) => document.querySelectorAll('.workspace-column .pane-tab').length >= expected,
    hostTabCount + 1,
    { timeout: 15000 },
  )
  step('session created on the host')

  // 用户 2026-12-01：对方一开会话，主机正在打字的 tab 就被顶走。对方开的只加在后台，
  // 主机想看的时候自己点过去。
  const remoteTab = desktop.locator('.pane-tab.is-remote-dispatched')
  assert.equal(await remoteTab.count(), 1, '对方开的会话在主机这边要有区别标识')
  assert.equal(
    await desktop.locator('.pane-tab.is-active.is-remote-dispatched').count(),
    0,
    '对方开的会话不能抢走主机正在用的 tab',
  )
  step('remote session stays in the background on the host')
  await remoteTab.click()

  // 对方发需求 → 对方页面上必须看得到自己发的话和 agent 的回复。
  const prompt = '只回复两个字：收到'
  await remote.locator('.pane.is-focused .prompt-input').fill(prompt)
  await remote.locator('.pane.is-focused .send-btn').click()
  await remote.locator('.pane.is-focused .pane-body .msg.user', { hasText: prompt }).waitFor({ timeout: 30000 })
  step('own prompt visible on the remote page')
  await remote.locator('.pane.is-focused .pane-body .msg:not(.user):not(.sys)', { hasText: '收到' }).first().waitFor({ timeout: 180000 })
  step('reply visible on the remote page')
  if (shotDir) {
    await remote.waitForTimeout(4500)
    await remote.screenshot({ path: path.join(shotDir, 'e2e-1-after-send.png') })
  }

  // 主机这边同步看到同一段对话。
  await desktop.locator('.pane-tab-panel.is-active', { hasText: prompt }).first().waitFor({ timeout: 15000 })
  step('host sees the remote prompt')

  // 贴图：往输入框粘贴一张纯红的图，让模型说出颜色 —— 图真的到了模型手里才答得出来。
  await remote.evaluate(async () => {
    const canvas = document.createElement('canvas')
    canvas.width = 320
    canvas.height = 200
    const context = canvas.getContext('2d')
    context.fillStyle = '#e02020'
    context.fillRect(0, 0, 320, 200)
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'))
    const transfer = new DataTransfer()
    transfer.items.add(new File([blob], 'image.png', { type: 'image/png' }))
    document
      .querySelector('.pane.is-focused .prompt-input')
      .dispatchEvent(new ClipboardEvent('paste', { clipboardData: transfer, bubbles: true, cancelable: true }))
  })
  await remote.locator('.pane.is-focused .composer-attachments .attach-chip:not(.is-uploading)').waitFor({ timeout: 20000 })
  step('pasted image uploaded')
  if (shotDir) {
    await remote.locator('.pane.is-focused .prompt-input').fill('这张图主要是什么颜色？只回答一个字')
    await remote.screenshot({ path: path.join(shotDir, 'e2e-2-image-in-composer.png') })
  }
  await remote.locator('.pane.is-focused .prompt-input').fill('这张图主要是什么颜色？只回答一个字')
  await remote.locator('.pane.is-focused .prompt-input').press('Enter') // 回车发送
  await remote.locator('.pane.is-focused .pane-body .msg.user .msg-images img').first().waitFor({ timeout: 15000 })
  await remote.locator('.pane.is-focused .pane-body .msg:not(.user):not(.sys)', { hasText: '红' }).first().waitFor({ timeout: 180000 })
  step('model saw the pasted image')
  await desktop.locator('.pane-tab-panel.is-active img').first().waitFor({ timeout: 15000 })
  step('host sees the pasted image')

  // 用户 2026-12-01 报的现场：回合还在跑的时候再发一条。发出去的话必须立刻出现，之后也不能丢。
  await remote.locator('.pane.is-focused .prompt-input').fill('从 1 数到 300，每行一个数字，不要省略')
  await remote.locator('.pane.is-focused .send-btn').click()
  await remote.locator('.pane.is-focused .stop-btn').waitFor({ state: 'visible', timeout: 60000 })
  // 等这一轮真的开始往外数了再发：停止按钮在回合创建的那一刻就出现，而此后约 0.1 秒内 CLI 进程
  // 还没起来、插不进话，主机会退回「排队 + 打断」并整段重放上下文 —— 那是另一条路径，
  // 不是这里要守的「正在跑时再发一条」（2026-12-01 实测：不等的话 3 次里挂 1~3 次）。
  await remote.waitForFunction(
    () => /(^|\D)9\s+10\s+11(\D|$)/.test(document.querySelector('.pane.is-focused .pane-body')?.innerText ?? ''),
    undefined,
    { timeout: 120000 },
  )
  const midTurn = '数完以后最后再加一行：芝麻开门'
  await remote.locator('.pane.is-focused .prompt-input').fill(midTurn)
  await remote.locator('.pane.is-focused .send-btn').click()
  await remote.locator('.pane.is-focused .pane-body .msg.user', { hasText: midTurn }).waitFor({ timeout: 5000 })
  step('mid-turn message echoed immediately')
  await remote.locator('.pane.is-focused .stop-btn').waitFor({ state: 'hidden', timeout: 240000 })
  // 主机落盘后由历史接手：不再是「待确认」的灰色回显，也只出现一次。
  await remote.locator('.pane.is-focused .pane-body .msg.user:not(.pending)', { hasText: midTurn }).waitFor({ timeout: 60000 })
  assert.equal(await remote.locator('.pane.is-focused .pane-body .msg.user', { hasText: midTurn }).count(), 1)
  step('mid-turn message kept after the turn')
  if (shotDir) {
    await remote.waitForTimeout(4500)
    await remote.screenshot({ path: path.join(shotDir, 'e2e-3-after-mid-turn.png') })
  }

  // 刷新页面（= 关掉再打开链接）：历史对话必须都在，图也在。
  await remote.waitForTimeout(3000)
  await remote.reload()
  await remote.locator('.tab').first().click({ timeout: 15000 })
  await remote.locator('.pane.is-focused .pane-body .msg.user', { hasText: prompt }).waitFor({ timeout: 20000 })
  await remote.locator('.pane.is-focused .pane-body .msg.user', { hasText: midTurn }).waitFor({ timeout: 20000 })
  await remote.locator('.pane.is-focused .pane-body .msg:not(.user):not(.sys)', { hasText: '收到' }).first().waitFor({ timeout: 20000 })
  // 图在视野外时浏览器懒加载不取；在页面里自己滚过去再看，不攥着可能被重画换掉的元素句柄。
  await remote.waitForFunction(
    () => {
      const image = document.querySelector('.pane.is-focused .pane-body .msg.user .msg-images img')
      image?.scrollIntoView({ block: 'center' })
      return Boolean(image && image.complete && image.naturalWidth > 0)
    },
    undefined,
    { timeout: 20000 },
  )
  step('history (with the image) survives a reload')
  if (shotDir) {
    await remote.screenshot({ path: path.join(shotDir, 'e2e-4-after-reload.png') })
  }

  // 用户 2026-12-01 现场：主机把对方开的会话当成自己的关了，对方接着发消息，两边都没反应。
  // 主机这边：tab 有区别标识，关之前先问。对方那边：tab 当场没了，并说明是被主机关的。
  await remoteTab.hover()
  await remoteTab.locator('.pane-tab-close').click()
  const closeConfirm = desktop.locator('.close-remote-session-dialog')
  await closeConfirm.waitFor({ timeout: 5000 })
  await closeConfirm.locator('.settings-actions').getByRole('button', { name: '取消' }).click()
  assert.equal(await remoteTab.count(), 1, '取消 = 什么都没动')
  step('host is asked before closing the remote session')

  await remoteTab.hover()
  await remoteTab.locator('.pane-tab-close').click()
  await closeConfirm.getByRole('button', { name: '关闭会话' }).click()
  await remote.locator('#notice.show', { hasText: '这个会话已被主机关闭' }).waitFor({ timeout: 15000 })
  await remote.locator('.tab').first().waitFor({ state: 'detached', timeout: 5000 })
  assert.equal(await remote.locator('.tab').count(), 0)
  step('remote page is told the host closed the session')
  if (shotDir) {
    await remote.waitForTimeout(600) // 等提示条淡入完
    await remote.screenshot({ path: path.join(shotDir, 'e2e-5-closed-by-host.png') })
  }

  // 反过来：对方自己关掉会话，主机这边对应的 tab 跟着关，不用主机再点一遍。
  await remote.getByRole('button', { name: '＋ 新会话' }).click()
  await remote.locator('.pane.is-focused .pane-composer').waitFor({ state: 'visible', timeout: 20000 })
  await remoteTab.waitFor({ timeout: 15000 })
  remote.once('dialog', (dialog) => void dialog.accept())
  await remote.locator('.tab.is-active .tab-close').click()
  await remote.locator('#notice.show', { hasText: '会话已关闭' }).waitFor({ timeout: 15000 })
  assert.equal(await remote.locator('.tab').count(), 0)
  await desktop.waitForFunction(
    () => document.querySelectorAll('.pane-tab.is-remote-dispatched').length === 0,
    undefined,
    { timeout: 15000 },
  )
  assert.equal(await closeConfirm.count(), 0, '对方本人要关的，主机这边不再问一遍')
  step('closing a session on the remote page closes it on the host')

  // 2026-12-02 用户：远程网页 tab 带 ×。手机监工是主机本人，点 × 能关掉主机自己的会话。
  const ownerInfo = await desktop.evaluate(() => window.electronAPI.startRemoteMonitor())
  const ownerPage = await browser.newPage({ viewport: { width: 390, height: 780 } })
  ownerPage.on('pageerror', (error) => remoteErrors.push(String(error)))
  await ownerPage.goto(ownerInfo.url.replace(/\/\/[^:/]+:/, '//127.0.0.1:'))
  const ownerTab = ownerPage.locator('.tab.is-active')
  await ownerTab.waitFor({ timeout: 15000 })
  const ownedCardId = await ownerTab.getAttribute('data-card-id')
  assert.ok(ownedCardId)
  assert.equal(await desktop.locator(`[data-pane-tab-id="${ownedCardId}"]`).count(), 1, '前提：主机这边有这个 tab')
  ownerPage.once('dialog', (dialog) => void dialog.accept())
  await ownerTab.locator('.tab-close').click()
  await ownerPage.locator('#notice.show', { hasText: '会话已关闭' }).waitFor({ timeout: 15000 })
  await desktop.locator(`[data-pane-tab-id="${ownedCardId}"]`).waitFor({ state: 'detached', timeout: 15000 })
  step('owner monitor closes a host session with the tab ×')
  if (shotDir) {
    await ownerPage.screenshot({ path: path.join(shotDir, 'e2e-6-owner-phone.png') })
  }

  assert.deepEqual(remoteErrors, [])
  console.log('remote dispatch electron e2e: OK')
} catch (error) {
  failed = true
  console.error(error)
  if (shotDir) {
    for (const [name, page] of [['remote', browser.contexts()[0]?.pages()[0]], ['desktop', app.windows()[0]]]) {
      await page?.screenshot({ path: path.join(shotDir, `e2e-fail-${name}.png`) }).catch(() => undefined)
    }
  }
} finally {
  await browser.close().catch(() => undefined)
  await app.close().catch(() => undefined)
  await rm(workspacePath, { recursive: true, force: true }).catch(() => undefined)
  if (failed) {
    console.error(`[e2e] data dir kept for inspection: ${dataDir}`)
  } else {
    await rm(dataDir, { recursive: true, force: true }).catch(() => undefined)
  }
}

process.exit(failed ? 1 : 0)

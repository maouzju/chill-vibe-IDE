// node --import tsx scripts/probe-packaged-chat-paint.mjs "<exe>" dark 40 [none|notice] [full|inset|workarea|wide|fractional]
// Sample presented frames. A DOM assertion or a settled screenshot misses a dropped tile.
// Use light and dark 36 none workarea (or wide) --typing-only to isolate stationary transcripts.
// Append --durations to check completed turns, the first key and paint bounds.
// Append --retune to change font and line spacing on the mounted board, then clear and retype.
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { _electron as electron } from '@playwright/test'
import { createChatStreamStressState } from '../tests/chat-stream-performance-fixture.ts'
import { createHeadlessElectronRuntimeEnv, handleCliReminderDuringActions } from '../tests/electron-test-env.ts'

const [exe, theme = 'dark', budget = '40', overlay = 'none', size = 'full'] = process.argv.slice(2)
assert.ok(['full', 'inset', 'workarea', 'wide', 'fractional'].includes(size))
const fractional = size === 'fractional'
const typingPane = fractional ? 2 : 1
const workarea = size === 'workarea' || size === 'wide' || fractional
const typingOnly = process.argv.includes('--typing-only')
const durations = process.argv.includes('--durations')
assert.ok(!durations || typingOnly, '--durations needs --typing-only')
const retune = process.argv.includes('--retune')
assert.ok(!retune || (typingOnly && workarea), '--retune needs a four-pane --typing-only run')
assert.ok(['none', 'notice'].includes(overlay))
assert.ok(exe && ['dark', 'light'].includes(theme) && /^(default|[1-9]\d*)$/.test(budget))
const root = await mkdtemp(path.join(tmpdir(), 'cv-paint-'))
const profile = path.join(root, 'profile')
const state = createChatStreamStressState(root)
state.settings.theme = theme
if (durations) state.settings.language = 'zh-CN'
if (fractional) state.settings.fontScale = 1.15
if (workarea) state.columns.length = 4
const lastPane = state.columns.length - 1
const icon = (await readFile('build/icon.png')).toString('base64')
for (const [i, column] of state.columns.entries()) {
  column.workspacePath = path.join(root, 'workspace-' + i)
  await mkdir(column.workspacePath)
  if (workarea) column.width = (size === 'wide' ? [350, 890, 690, 320] : [517, 610, 610, 660])[i]
  column.layout.tabs = column.layout.tabs.slice(0, workarea ? [4, 6, 5, 4][i] : 3)
  column.cards = Object.fromEntries(column.layout.tabs.map((id, index) => {
    const card = column.cards[id]
    card.title = 'Chat ' + index
    card.draft = '保留这行草稿'
    card.messages = Array.from({ length: 80 }, (_, n) => ({
      id: id + '-' + n, createdAt: state.updatedAt, role: n % 2 ? 'assistant' : 'user',
      content: n % 2 === 0 ? '检查消息列表的显示效果。' : n === 79
        ? '正文继续显示。\n\n'.repeat(40) + '![icon](data:image/png;base64,' + icon + ')\n\nEnd of reply'
        : 'Previous reply\n\nMore text',
    }))
    if (workarea && i !== lastPane) {
      const [prompt, reply] = card.messages
      card.messages = Array.from({ length: 30 }, (_, n) => [
        { ...prompt, id: id + '-prompt-' + n },
        // A typography change can leave the previous prompt fully on screen.
        // Keep the final turn taller than the viewport for the pin control.
        { ...reply, id: id + '-reply-' + n, content: (retune || durations) && n === 29 ? '执行检查中。\n\n'.repeat(durations ? 64 : 26) : '执行检查中。' },
        ...Array.from({ length: 4 }, (_, j) => {
          const itemId = id + '-cmd-' + n + '-' + j
          return {
            ...reply, id: itemId, content: '',
            meta: {
              kind: 'command', provider: 'codex', itemId,
              structuredData: JSON.stringify({
                itemId, status: 'completed', command: 'node --test tests/long-filename-for-testing-something.test.ts ' + 'x'.repeat(160), output: 'ok', exitCode: 0,
              }),
            },
          }
        }),
      ]).flat()
    }
    if (durations) {
      card.messages.push({ id: id + '-duration', role: 'system', createdAt: state.updatedAt, content: '',
        meta: { kind: 'run-duration', durationMs: '204000' } })
    }
    return [id, card]
  }))
}
await writeFile(path.join(root, 'state.json'), JSON.stringify(state))
const env = createHeadlessElectronRuntimeEnv({
  CHILL_VIBE_DISABLE_SINGLE_INSTANCE_LOCK: '1', CHILL_VIBE_DISABLE_CRASH_RECOVERY: '1',
  CHILL_VIBE_OFFSCREEN_RUNTIME_TESTS: '0', CHILL_VIBE_ALLOW_SHARED_DATA_DIR: '1',
  CHILL_VIBE_DATA_DIR: root, CHILL_VIBE_RUNTIME_PROFILE_ROOT: profile, CHILL_VIBE_DEFAULT_WORKSPACE: root,
})
delete env.VITE_DEV_SERVER_URL
const app = await electron.launch({
  executablePath: path.resolve(exe), env,
  args: ['--user-data-dir=' + profile, '--force-device-scale-factor=' + (fractional ? 1.5 : 2),
    ...(budget === 'default' ? [] : ['--force-gpu-mem-available-mb=' + budget])],
})
try {
  const page = await app.firstWindow()
  await handleCliReminderDuringActions(page)
  await app.evaluate(({ BrowserWindow }, mode) => {
    const win = BrowserWindow.getAllWindows()[0]
    if (mode === 'fractional') win.setSize(1706, 933)
    else if (mode === 'wide') win.setSize(1880, 1012)
    else if (mode === 'workarea') win.setSize(1920, 1032)
    else if (mode === 'inset') win.setSize(1910, 1061)
    else win.setSize(1920, 1075)
  }, size)
  const panes = page.locator('.pane-view')
  const input = panes.nth(typingPane).locator('textarea.control.textarea')
  // In a wide pane the last question may still be visible at the original
  // font size. Require every pin at the measured size, after retuning below.
  const readySelector = retune ? '.pane-view .message-list' : '.message-sticky-overlay'
  await page.waitForFunction(({ selector, count }) => document.querySelectorAll(selector).length === count,
    { selector: readySelector, count: state.columns.length })
  if (durations) assert.equal(await panes.nth(typingPane).locator('.message-run-duration').innerText(), '已运行 3分钟24秒')
  if (workarea) await panes.nth(2).locator('.structured-command-group').last().waitFor()
  // A real update check completing during capture changes two panes. Use a
  // stable notice in the isolated profile to exercise the extra surface.
  await page.addStyleTag({ content: '.cli-reminder,.app-update-notice:not([data-probe]){display:none!important}' })
  if (overlay === 'notice') {
    await page.evaluate(() => {
      const notice = document.createElement('aside')
      notice.className = 'app-update-notice'
      notice.dataset.probe = 'true'
      notice.style.height = '140px'
      notice.textContent = 'Update available'
      document.querySelector('.app-shell').append(notice)
    })
  }
  await page.evaluate(() => document.querySelectorAll('.card-shell').forEach((el, i) =>
    el.classList.add(['is-streaming', 'is-subagents-running', 'is-complete-unread'][i % 3])))
  await input.click()
  await page.waitForTimeout(1200)
  if (retune) {
    await page.locator('#app-tab-settings').click()
    await page.locator('#settings-nav-appearance').click()
    await page.locator('#font-scale-range').fill('1.35')
    await page.locator('#line-height-range').fill('1.35')
    await page.waitForFunction(() => document.documentElement.style.getPropertyValue('--ui-line-height-scale') === '1.35')
    await page.locator('#app-tab-ambience').click()
    await input.click()
    await page.waitForTimeout(900)
    await page.locator('.message-list').evaluateAll(lists => {
      for (const list of lists) list.scrollTop = list.scrollHeight
    })
    await page.waitForFunction(count => document.querySelectorAll('.message-sticky-overlay').length === count, state.columns.length)
    await page.waitForTimeout(700)
  }
  await input.click()
  await page.keyboard.press('Control+End')
  await page.waitForTimeout(400)
  // Enabling LayerTree itself triggers a full-window paint. Do that before
  // warming the reference so it cannot be counted as an input frame.
  const paint = durations ? await page.context().newCDPSession(page) : null
  await paint?.send('LayerTree.enable')
  const boxes = await panes.evaluateAll((nodes, { active, durations }) => nodes.flatMap((pane, i) => {
    const pin = pane.querySelector('.message-sticky-overlay').getBoundingClientRect()
    const list = pane.querySelector('.message-list').getBoundingClientRect()
    // Switching is excluded only for the pane that changes its content.
    const field = pane.querySelector('textarea.control.textarea')
    const draft = field.getBoundingClientRect()
    const model = pane.querySelector('.composer-model-select').getBoundingClientRect()
    const rects = {
      pin: [list.left + 12, pin.top + 6, list.right - 12, pin.bottom - 2],
      draft: [draft.left + 8, draft.top + 1, draft.left + 68, draft.bottom - 1],
      model: [model.left + 4, model.top + 3, model.right - 4, model.bottom - 3],
    }
    if (durations) {
      const time = pane.querySelector('.message-run-duration').getBoundingClientRect()
      rects.time = [time.left, time.top, time.right, time.bottom]
      if (i === active) {
        // The growing editor can cover the bottom of its own transcript.
        const growth = parseFloat(getComputedStyle(field).maxHeight) - draft.height
        rects.body = [list.left + 12, pin.bottom + 10, list.right - 12, time.top - growth]
      }
    }
    if (i !== active) rects.body = [list.left + 6, pin.bottom + 20, list.right - 6, list.bottom - 8]
    return Object.entries(rects).map(([part, rect]) => ({
      name: i + '-' + part,
      rect: rect.map(x => Math.round(x * devicePixelRatio)),
    }))
  }), { active: typingPane, durations })
  const viewport = await page.evaluate(() => [innerWidth, innerHeight].map(n => Math.floor(n * devicePixelRatio)))
  assert.ok(viewport[0] >= (fractional ? 2550 : 3750) && viewport[1] >= (fractional ? 1398 : 2024))
  await app.evaluate(({ BrowserWindow }, { regions, dark, viewport, draft }) => {
    const wc = BrowserWindow.getAllWindows()[0].webContents
    const probe = globalThis.paintProbe = { phase: 'warm', rows: [] }
    wc.beginFrameSubscription(false, image => {
      const pixels = image.getBitmap()
      const { width, height } = image.getSize()
      if (probe.phase === 'warm') probe.reference = pixels
      if (!probe.reference || width < viewport[0] - 1 || height < viewport[1] - 1) return
      const row = { phase: probe.phase }
      for (const { name, rect: [left, top, right, bottom] } of regions) {
        let changed = 0
        let ink = 0
        const step = name.endsWith('-body') ? 4 : 2
        for (let y = top; y < bottom; y += step) {
          for (let x = left; x < right; x += step) {
            const k = (y * width + x) * 4 + 1
            if (Math.abs(pixels[k] - probe.reference[k]) > 5) changed++
            if (name === draft && (dark ? pixels[k] > 135 : pixels[k] < 120)) ink++
          }
        }
        row[name] = changed
        if (name === draft) row.ink = ink
      }
      probe.rows.push(row)
    })
    wc.invalidate()
  }, { regions: boxes, dark: theme === 'dark', viewport, draft: typingPane + '-draft' })
  const phase = name => app.evaluate((_, value) => { globalThis.paintProbe.phase = value }, name)
  await page.waitForTimeout(500)
  const measure = () => panes.nth(typingPane).evaluate(pane => {
    const list = pane.querySelector('.message-list')
    const field = pane.querySelector('textarea.control.textarea')
    return {
      viewport: list.getBoundingClientRect().height,
      range: list.scrollHeight - list.clientHeight,
      field: field.getBoundingClientRect().height,
      first: list.firstElementChild.getBoundingClientRect().top,
    }
  })
  const single = await measure()
  if (paint) {
    await phase('empty')
    for (let j = 0; j < 3; j++) {
      await input.fill('')
      await page.waitForTimeout(130)
      await page.keyboard.type('a')
      await page.waitForTimeout(120)
    }
    await input.fill('保留这行草稿')
    await page.waitForTimeout(400)
    assert.deepEqual(await measure(), single)
    // A height query can remove and reattach the pin during layout, with
    // identical DOM and final pixels. Check repeated invalidations as well.
    const clips = []
    paint.on('LayerTree.layerPainted', ({ clip }) => clips.push(clip))
    await page.keyboard.type('abcd', { delay: 120 })
    await page.waitForTimeout(200)
    paint.removeAllListeners('LayerTree.layerPainted')
    assert.ok(clips.length >= 2, 'Missing key paint samples')
    const pin = boxes.find(b => b.name === typingPane + '-pin').rect
    const time = boxes.find(b => b.name === typingPane + '-time').rect
    const tall = clips.filter(c => c.height >= time[1] - pin[3])
    console.log({ keyPaints: clips.length, tallPaints: tall.length })
    assert.deepEqual(tall, [], 'Typing repeatedly invalidated the pin and duration')
    await input.fill('保留这行草稿')
    await page.waitForTimeout(300)
  }
  if (retune) {
    await phase('retype')
    await input.fill('')
    await page.waitForTimeout(250)
    const empty = await measure()
    await page.keyboard.insertText('保留这行草稿')
    await page.waitForTimeout(350)
    assert.equal(empty.viewport, single.viewport, 'first input resized the transcript after retuning')
    assert.equal(empty.first, single.first, 'first input moved stationary messages after retuning')
    assert.equal(empty.field, single.field, 'first input moved the composer after retuning')
    assert.deepEqual(await measure(), single, 'retyping failed to restore the draft layout')
  }
  await phase('single')
  await page.keyboard.type('typing test', { delay: 45 })
  const client = await page.context().newCDPSession(page)
  for (const text of ['pin', 'pin yin', '拼音']) {
    await client.send('Input.imeSetComposition', { text, selectionStart: text.length, selectionEnd: text.length })
    await page.waitForTimeout(120)
  }
  await client.send('Input.insertText', { text: '拼音' })
  await client.detach()
  assert.ok((await input.inputValue()).includes('拼音'))
  await phase('typing')
  for (let i = 0; i < (size === 'wide' ? 28 : 18); i++) {
    await page.keyboard.insertText('长句输入测试自动换行看看其他会话')
    await page.waitForTimeout(70)
  }
  assert.ok(await input.evaluate(el => el.scrollHeight > el.clientHeight))
  await page.waitForTimeout(1400)
  const multi = await measure()
  if (typingOnly) {
    assert.ok(multi.field > single.field + 50, 'composer must still grow')
    assert.equal(multi.viewport, single.viewport, 'wrapping resized the transcript scrollport')
    assert.equal(multi.first, single.first, 'wrapping moved stationary messages')
    assert.ok(Math.abs(multi.range - single.range - (multi.field - single.field)) <= 2, 'lost scroll range')
    for (let n = 0; n < 5; n++) {
      await page.keyboard.press('Shift+Home')
      await page.keyboard.press('Backspace')
    }
  }
  await input.fill('保留这行草稿')
  await page.waitForTimeout(500)
  if (typingOnly) assert.deepEqual(await measure(), single, 'shrinking failed to restore transcript geometry')
  if (durations) {
    await phase('restored')
    await page.keyboard.type('xyz', { delay: 150 })
    await page.waitForTimeout(300)
  }
  const switches = typingOnly ? [] : [0, lastPane]
  for (const i of switches) {
    await phase('switch-' + i)
    for (const index of [2, 1, 2, 0]) {
      await panes.nth(i).locator('.pane-tab').nth(index).click()
      await page.waitForTimeout(350)
      await input.click()
      await page.waitForTimeout(350)
    }
  }
  await phase('control')
  await page.addStyleTag({ content: '.message-sticky-overlay,.message-list,.composer-input-row{visibility:hidden!important}' })
  await page.waitForTimeout(500)
  const rows = await app.evaluate(({ BrowserWindow }) => {
    BrowserWindow.getAllWindows()[0].webContents.endFrameSubscription()
    return globalThis.paintProbe.rows
  })
  await paint?.detach()
  for (const { name } of boxes) {
    assert.ok(rows.some(r => r.phase === 'control' && r[name] > 50), 'Invalid control: ' + name)
  }
  assert.ok(rows.some(row => row.phase === 'control' && row.ink === 0), 'Hidden draft was not detected')
  const failures = []
  const stages = ['single', 'typing', ...switches.map(i => 'switch-' + i)]
  if (retune) stages.unshift('retype')
  if (durations) stages.push('empty', 'restored')
  for (const stage of stages) {
    const samples = rows.filter(r => r.phase === stage)
    assert.ok(samples.length >= (stage === 'typing' ? 15 : 2), 'Insufficient frames: ' + stage)
    for (const { name } of boxes) {
      if (stage === 'switch-' + name.split('-')[0]) continue
      if (stage === 'typing' && name === typingPane + '-time') continue
      if (['empty', 'retype'].includes(stage) && name === typingPane + '-draft') continue
      // Wide panes place the model beside the growing field, vertically centered.
      if (workarea && stage === 'typing' && name === typingPane + '-model') continue
      // A wrapping draft legitimately changes its glyphs. Check for actual
      // text in its last line, excluding the caret and focus border.
      const missing = samples.filter(row =>
        stage === 'typing' && name === typingPane + '-draft' ? row.ink < 24 : row[name] > 10,
      ).length
      if (missing) failures.push({ stage, name, missing })
    }
    console.log({ theme, budget, overlay, size, stage, frames: samples.length })
  }
  assert.deepEqual(failures, [])
} finally {
  await app.close()
  await rm(root, { recursive: true, force: true, maxRetries: 3 })
}

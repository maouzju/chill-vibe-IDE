// 局域网远程派发的端到端烟测（docs/specs/lan-remote-dispatch）：真 HTTP 服务 + 真（无头）浏览器。
// 电脑端用内存假数据扮演：add-tab 就把卡加进列里，send-message 就吐一段流式输出。
//
//   node --import tsx scripts/smoke-remote-dispatch.mjs [截图输出目录]
//
// 走一遍对方会做的事：打开链接 → 新建会话 → 发需求 → 看到流式输出；再走主机会做的事：
// 放开权限 → 对方看到主机的会话；收回 → 消失；作废 → 页面变成「链接已失效」。
import assert from 'node:assert/strict'
import { mkdirSync } from 'node:fs'
import path from 'node:path'

import { chromium } from '@playwright/test'

import { createRemoteMonitorManager } from '../server/remote-monitor.ts'

const shotDir = process.argv[2]
if (shotDir) {
  mkdirSync(shotDir, { recursive: true })
}

const makeCard = (id, title, extra = {}) => ({
  id,
  title,
  provider: 'claude',
  model: 'claude-fable-5-2',
  status: 'idle',
  modelOptions: [{ provider: 'claude', model: 'claude-fable-5-2', label: 'Fable 5.2' }],
  reasoningOptions: [{ value: 'high', label: '高' }],
  reasoningEffort: 'high',
  ...extra,
})

const snapshot = {
  generatedAt: Date.now(),
  columns: [
    {
      id: 'col-shop',
      title: 'shop-web',
      provider: 'claude',
      cards: [makeCard('host-1', '主机自己的会话：重构支付', { lastMessagePreview: '支付模块拆完了，正在补测试。' })],
    },
    { id: 'col-other', title: 'secret-project', provider: 'claude', cards: [makeCard('host-x', '别的项目')] },
  ],
}

const listeners = new Set()
const emit = (cardId, streamId, event, data) => {
  for (const listener of listeners) {
    listener({ streamId, cardId, envelope: { event, data } })
  }
}

let turn = 0
const manager = createRemoteMonitorManager({
  loadSnapshot: async () => snapshot,
  loadCardHistory: async (cardId) =>
    snapshot.columns.some((column) => column.cards.some((card) => card.id === cardId)) ? [] : null,
  tapStreams: (listener) => {
    listeners.add(listener)
    return () => listeners.delete(listener)
  },
  listActiveStreams: () => [],
  dispatchCommand: (command) => {
    if (command.type === 'add-tab') {
      const column = snapshot.columns.find((entry) => entry.id === command.columnId)
      // 模拟落盘比命令晚一拍：页面必须靠轮询等到新卡出现。
      setTimeout(() => column.cards.push(makeCard(command.cardId, '新会话')), 700)
    }
    if (command.type === 'send-message') {
      turn += 1
      const streamId = `stream-${turn}`
      const { cardId, prompt } = command
      setTimeout(() => emit(cardId, streamId, 'user_message', { content: prompt }), 50)
      setTimeout(
        () =>
          emit(cardId, streamId, 'activity', {
            itemId: `cmd-${turn}`,
            kind: 'command',
            command: 'pnpm test -- cart',
            status: 'completed',
          }),
        150,
      )
      setTimeout(
        () =>
          emit(cardId, streamId, 'assistant_message', {
            itemId: `msg-${turn}`,
            content: '购物车的空状态已经加上了：没有商品时显示「去逛逛」按钮，3 个相关测试都通过。',
          }),
        300,
      )
      setTimeout(() => emit(cardId, streamId, 'done', {}), 450)
    }
    return true
  },
})

const browser = await chromium.launch({ headless: true })
let failed = false

try {
  const link = await manager.createDispatchLink({ columnId: 'col-shop' }, { host: '127.0.0.1', port: 0 })
  assert.match(decodeURIComponent(new URL(link.url).pathname), /^\/p\/shop-web$/)

  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } })
  const pageErrors = []
  page.on('pageerror', (error) => pageErrors.push(String(error)))
  await page.goto(link.url)

  // 1. 默认只看得到自己的会话：主机的那张不在。
  await page.getByText('还没有会话，点「＋ 新会话」开始').waitFor()
  assert.equal(await page.locator('#headerTitle').textContent(), 'shop-web · 远程派发')
  assert.equal(await page.locator('.tab').count(), 0)
  assert.equal(await page.getByText('重构支付').count(), 0)

  // 2. 新建会话 → 自动打开 → 发需求 → 流式输出。
  await page.getByRole('button', { name: '＋ 新会话' }).click()
  await page.locator('.pane.is-focused .pane-composer').waitFor({ state: 'visible' })
  await page.locator('.pane.is-focused .prompt-input').fill('给购物车页加一个空状态')
  await page.locator('.pane.is-focused .send-btn').click()
  await page.getByText('3 个相关测试都通过').waitFor()
  await page.getByText('✅ 本轮已完成').waitFor()
  assert.equal(manager.listDispatchLinks()[0].cardCount, 1)
  assert.equal(await page.locator('.tab').count(), 1, '新会话以 tab 的形式出现')
  if (shotDir) {
    await page.waitForTimeout(4200) // 等「已发送」提示条自己收起
    await page.screenshot({ path: path.join(shotDir, 'dispatch-1-own-session.png') })
  }

  // 3. 主机放开权限 → 主机的会话出现；别的项目始终不出现。
  manager.setDispatchLinkAccess(link.id, 'project')
  await page.locator('.tab', { hasText: '重构支付' }).waitFor()
  assert.equal(await page.getByText('别的项目').count(), 0)
  emit('host-1', 'host-stream', 'assistant_message', { itemId: 'h1', content: '主机这边的输出' })
  await page.locator('.tab', { hasText: '重构支付' }).click()
  await page.getByText('主机这边的输出').waitFor()
  // 和电脑端一样能切分：把主机的会话拖到对话区右边缘，切出第二个分栏，两边各显示各的。
  const mainBox = await page.locator('.pane-main').first().boundingBox()
  await page.locator('.tab', { hasText: '重构支付' }).dragTo(page.locator('.pane-main').first(), {
    targetPosition: { x: mainBox.width - 16, y: mainBox.height / 2 },
  })
  await page.waitForFunction(() => document.querySelectorAll('.pane').length === 2)
  assert.equal(await page.locator('.pane').nth(1).locator('.tab', { hasText: '重构支付' }).count(), 1)
  await page.getByText('主机这边的输出').waitFor()
  if (shotDir) {
    await page.screenshot({ path: path.join(shotDir, 'dispatch-2-project-access.png') })
  }

  // 4. 收回权限 → 正开着的主机会话被关掉，退回只剩自己的。
  manager.setDispatchLinkAccess(link.id, 'own')
  await page.locator('.tab', { hasText: '重构支付' }).waitFor({ state: 'detached' })
  assert.equal(await page.locator('.tab').count(), 1)
  assert.equal(await page.locator('.pane').count(), 1, '拖出去的分栏空了要收掉')

  // 5. 作废 → 整页「链接已失效」，令牌 401。
  await manager.revokeDispatchLink(link.id)
  await page.locator('#revokedView').waitFor({ state: 'visible' })
  if (shotDir) {
    await page.screenshot({ path: path.join(shotDir, 'dispatch-3-revoked.png') })
  }
  await assert.rejects(fetch(link.url), '最后一条链接作废后服务应整个关掉')

  // 6. 手机窄屏：只有一个分栏，tab 栏里是全部会话。
  const second = await manager.createDispatchLink({ columnId: 'col-shop', access: 'project' }, { host: '127.0.0.1', port: 0 })
  const phone = await browser.newPage({ viewport: { width: 390, height: 780 } })
  await phone.goto(second.url)
  await phone.locator('.tab', { hasText: '重构支付' }).click()
  await phone.locator('.pane.is-focused .pane-composer').waitFor({ state: 'visible' })
  assert.equal(await phone.locator('.pane').count(), 1)
  if (shotDir) {
    await phone.screenshot({ path: path.join(shotDir, 'dispatch-4-phone.png') })
  }

  assert.deepEqual(pageErrors, [])
  console.log('remote dispatch smoke: OK')
} catch (error) {
  failed = true
  console.error(error)
} finally {
  await browser.close()
  await manager.stop()
}

process.exit(failed ? 1 : 0)

import { expect, test, type Page } from '@playwright/test'

import { installMockElectronBridge } from './electron-bridge.ts'
import { createPlaywrightState } from './playwright-state.ts'
import { appUrl } from './playwright-app-url.ts'

type ThemeName = 'dark' | 'light'

const installMockApis = async (page: Page, theme: ThemeName, archivedCount = 0) => {
  await installMockElectronBridge(page)

  let snapshotRequests = 0
  let state = createPlaywrightState({
    version: 1 as const,
    settings: {
      language: 'zh-CN' as const,
      theme,
      activeTopTab: archivedCount ? 'settings' : 'ambience',
      fontScale: 1,
      lineHeightScale: 1,
      resilientProxyEnabled: true,
      requestModels: {
        codex: 'gpt-5.5',
        claude: 'claude-opus-4-7',
      },
      modelReasoningEfforts: {
        codex: {},
        claude: {},
      },
      providerProfiles: {
        codex: {
          activeProfileId: '',
          profiles: [],
        },
        claude: {
          activeProfileId: '',
          profiles: [],
        },
      },
    },
    updatedAt: new Date().toISOString(),
    columns: [
      {
        id: 'col-1',
        title: 'Panel Persistence Test',
        provider: 'codex' as const,
        workspacePath: 'd:\\Git\\chill-vibe',
        model: 'gpt-5.5',
        cards: [
          {
            id: 'card-1',
            title: 'Feature Chat',
            status: 'idle' as const,
            size: 560,
            provider: 'codex' as const,
            model: 'gpt-5.5',
            reasoningEffort: 'medium',
            draft: '',
            messageCount: archivedCount ? archivedCount + 3 : 0,
            messages: archivedCount
              ? [
                  { id: 'before', role: 'assistant', content: 'Before compact', createdAt: new Date().toISOString() },
                  { id: 'boundary', role: 'user', content: '/compact', createdAt: new Date().toISOString(),
                    meta: { compactBoundary: 'true', compactTrigger: 'auto', compactHidden: 'true' } },
                  { id: 'tail', role: 'user', content: 'Live tail', createdAt: new Date().toISOString() },
                ]
              : [],
          },
        ],
      },
    ],
  })

  await page.addInitScript(() => {
    Object.defineProperty(window.navigator, 'sendBeacon', {
      configurable: true,
      value: () => false,
    })
  })

  await page.route('**/api/state', async (route) => {
    const request = route.request()

    if (request.method() === 'GET') {
      await route.fulfill({ json: state })
      return
    }

    if (request.method() === 'PUT') {
      state = JSON.parse(request.postData() ?? '{}')
      await route.fulfill({ json: state })
      return
    }

    await route.fallback()
  })

  await page.route('**/api/state/snapshot', async (route) => {
    snapshotRequests += 1
    state = JSON.parse(route.request().postData() ?? '{}')
    await route.fulfill({ status: 204 })
  })

  if (archivedCount) {
    const messages = Array.from({ length: archivedCount }, (_, index) => ({
      id: 'older-' + index, role: 'assistant', content: 'Archived line ' + index, createdAt: new Date().toISOString(),
    }))
    await page.route('**/api/compacted-card-history/card-1', route => route.fulfill({
      json: { snapshot: { hiddenReason: 'compact', hiddenMessageCount: archivedCount, messages } },
    }))
  }

  await page.route('**/api/providers', async (route) => {
    await route.fulfill({
      json: [
        { provider: 'codex', available: true, command: 'codex' },
        { provider: 'claude', available: true, command: 'claude' },
      ],
    })
  })

  await page.route('**/api/setup/status', async (route) => {
    await route.fulfill({
      json: {
        state: 'idle',
        logs: [],
      },
    })
  })

  await page.route('**/api/slash-commands', async (route) => {
    await route.fulfill({ json: [] })
  })

  return {
    seedIdleChats: () => {
      const col = state.columns[0]!
      const example = col.cards['card-1']!
      col.cards = Object.fromEntries(Array.from({length: 21}, (_, i) => {
        const id = 'old-' + i
        return [id, {...example, id, title: 'Idle ' + i, messageCount: 1,
          messages: [{id,role:'user' as const,content:'text ' + i,createdAt:new Date(Date.now() - i * 86400000).toISOString()}]}]
      }))
      col.layout = {type:'pane',id:'pane',tabs:Object.keys(col.cards),activeTabId:'old-0'}
    },
    readState: () => state,
    readActiveTopTab: () => state.settings.activeTopTab,
    readSnapshotRequests: () => snapshotRequests,
  }
}

test('auto archive: explicitly select a dock, review closed history and restore the entire dock', async ({page}) => {
  const controls = await installMockApis(page, 'dark')
  controls.seedIdleChats()
  const state = controls.readState()
  state.settings.idleArchiveEnabled = true
  const col = state.columns[0]!
  const card = { ...col.cards['old-20']!, id: 'hidden', title: 'Dock chat', draft: 'keep me' }
  state.columns.push({ ...col, id: 'dock', workspacePath: 'D:/Dormant', docked: true,
    cards: {hidden: card}, layout: {type:'pane', id:'dockpane',tabs:['hidden'],activeTabId:'hidden'} })
  col.cards['old-20']!.tabPinned = true
  await page.goto(appUrl)
  await page.locator('#app-tab-settings').click()
  await page.getByTestId('settings-search').fill('自动归档')
  await page.evaluate(() => {
    const api = window.electronAPI!
    api.saveDockArchive = async column => {
      api.loadDockArchive = async () => column
      return { key: 'a'.repeat(64), columnId:column.id, workspacePath:column.workspacePath, cardCount:1,
        lastUsedAt: Date.now(), archivedAt: new Date().toISOString(), position:1 }
    }
    api.listInternalSessionHistory = async req => ({
      entries: req.idleOnly ? [] : [{ id:'closed',title:'Closed yesterday',provider:'codex',model:'test',
        workspacePath:'D:/Other',archivedAt:new Date().toISOString(),messages:[] }],
      total:1,maintenance:{phase:'idle',processed:1,skipped:0}
    })
  })
  await page.getByRole('button',{name:'立即归档',exact:true}).click()
  const preview = page.getByTestId('idle-archive-preview')
  await expect(preview).toContainText('D:/Dormant',{timeout:2500})
  const choice = preview.getByRole('checkbox',{name:/Dormant/})
  await expect(choice).not.toBeChecked()
  await choice.check()
  await page.evaluate(() => {
    const api = window.electronAPI!
    const save = api.saveState
    api.saveState = async state => {
      if (state.archivedDocks?.length) throw new Error('failed to save archive registration')
      return save(state)
    }
    document.addEventListener('retry-save', () => { api.saveState = save }, {once:true})
  })
  await preview.getByRole('button',{name:'确认并立即归档'}).click()
  await expect(preview).toContainText('备份失败', { timeout: 3000 })
  await preview.getByRole('button',{name:'完成',exact:true}).click()
  await page.evaluate(() => { document.dispatchEvent(new Event('retry-save')) })
  await page.getByRole('button',{name:'立即归档',exact:true}).click()
  await choice.check()
  await preview.getByRole('button',{name:'确认并立即归档'}).click()
  await expect(preview).toContainText('已归档 1 个分区')
  await preview.getByRole('button',{name:'查看已归档'}).click()
  const history = page.getByTestId('idle-archive-history')
  await expect(history).toContainText('Closed yesterday')
  await history.getByRole('button',{name:/Dormant/}).click()
  await history.getByRole('button',{name:/Dock chat/}).click()
  await expect(history).toContainText('text 20')
  await history.getByRole('button',{name:'返回列表'}).click()
  await history.getByRole('button',{name:'恢复到顶栏'}).click()
  await expect.poll(() => controls.readState().columns.find(c => c.id === 'dock')?.cards.hidden?.draft).toBe('keep me')
  await expect(history).toContainText('已恢复到顶栏')
  await history.getByRole('button',{name:/整理顶栏/}).click({timeout:2500})
  await preview.getByRole('checkbox',{name:/全选/}).check()
  await expect(preview).toContainText('已选 1 个分区')
  await page.evaluate(() => {
    window.electronAPI!.saveDockArchive = async () => { throw new Error('disk full') }
  })
  await preview.getByRole('button',{name:'确认并立即归档'}).click()
  await expect(preview).toContainText('备份失败')
  await expect.poll(() => controls.readState().columns.find(c => c.id === 'dock')?.cards.hidden?.draft).toBe('keep me')
})

test('auto archive already enabled: manual confirmation runs immediately and a failed backup keeps the tab', async ({ page }) => {
  const controls = await installMockApis(page, 'dark')
  controls.seedIdleChats()
  controls.readState().settings.idleArchiveEnabled = true
  await page.goto(appUrl)
  await page.locator('#app-tab-settings').click()
  await page.getByTestId('settings-search').fill('自动归档')
  await page.evaluate(() => {
    window.electronAPI!.prepareIdleArchive = async () => { throw new Error('Backup failed') }
  })
  const preview = page.getByTestId('idle-archive-preview')
  const now = page.getByRole('button', { name: '立即归档', exact: true })
  await now.click()
  await expect(preview).toContainText('上次使用')
  await preview.getByRole('button', { name: '确认并立即归档' }).click()
  await expect(preview).toContainText('备份失败', { timeout: 2500 })
  expect(controls.readState().columns[0]!.cards['old-20']).toBeTruthy()
  await preview.getByRole('button', { name: '完成' }).click()
  await page.evaluate(() => {
    window.electronAPI!.prepareIdleArchive = async ({card,workspacePath}) => ({
      id: 'idle-manual', workspacePath, title: card.title, provider: card.provider, model: card.model,
      messagesPreview: true, messages: card.messages, lastUsedAt: Date.parse(card.messages[0]!.createdAt),
      archivedAt: new Date().toISOString(),
    })
  })
  await now.click()
  await preview.getByRole('button', { name: '确认并立即归档' }).click()
  await expect(preview).toContainText('已归档 1 个', { timeout: 2500 })
  await preview.getByRole('button', { name: '查看已归档' }).click()
  await expect(page.getByTestId('idle-archive-history')).toContainText('上次使用')
})

for (const theme of ['dark', 'light'] as const) {
  test(`auto archive opt-in preserves recent chats and survives reload in ${theme}`, async ({page}) => {
    const controls = await installMockApis(page,theme)
    controls.seedIdleChats()
    await page.goto(appUrl)
    await page.locator('#app-tab-settings').click()
    await page.getByTestId('settings-search').fill('自动归档')
    const toggle = page.locator('#settings-idle-archive')
    await expect(toggle).not.toBeChecked()
    const preview = page.getByTestId('idle-archive-preview')
    await toggle.click()
    await expect(preview).toBeVisible({ timeout: 1500 })
    await expect(preview).toContainText('Idle 20')
    await expect(preview).not.toContainText('Idle 19')
    await expect(preview).toContainText('chill-vibe')
    await expect(toggle).not.toBeChecked()
    expect(controls.readState().sessionHistory).toHaveLength(0)
    expect(Object.keys(controls.readState().columns[0]!.cards)).toHaveLength(21)
    await preview.getByRole('button', { name: '取消' }).click()
    await expect(toggle).not.toBeChecked()
    await page.evaluate(() => {
      window.electronAPI!.prepareIdleArchive = async ({card,workspacePath}) => ({
        id:'idle-test-history', workspacePath,title:card.title,provider:card.provider,model:card.model,
        messagesPreview:true,messages:card.messages,archivedAt:new Date().toISOString(),
      })
    })
    await toggle.click()
    await preview.getByRole('button', { name: '开启并立即归档' }).click()
    await expect(preview).toContainText('已归档 1 个', { timeout: 2500 })
    await preview.getByRole('button', { name: '完成' }).click()
    await expect(toggle).toBeChecked()
    await page.getByRole('button', { name: '已归档', exact: true }).click()
    const history = page.getByTestId('idle-archive-history')
    await expect(history).toContainText('最后消息')
    await expect(history).toContainText('归档时间')
    await history.getByRole('button', { name: /Idle 20/ }).click()
    await expect(history).toContainText('text 20')
    await history.getByRole('button', { name: '关闭' }).click()
    await expect.poll(() => controls.readState().sessionHistory[0]?.title,{timeout:15000}).toBe('Idle 20')
    expect(Object.keys(controls.readState().columns[0]!.cards)).toHaveLength(20)
    await page.reload()
    await page.getByTestId('settings-search').fill('自动归档')
    await expect(toggle).toBeChecked()
    await page.getByRole('button', { name: '立即归档', exact: true }).click()
    await expect(preview).toContainText('暂无可归档会话')
    await expect(preview).toContainText('Idle 20')
    await page.keyboard.press('Escape')
    await page.locator('#settings-idle-archive-drafts').click()
    await preview.getByRole('button', { name: '确认开启' }).click()
    await expect(page.locator('#settings-idle-archive-drafts')).toBeChecked()
    await toggle.uncheck()
    await expect.poll(() => controls.readState().settings.idleArchiveIncludeDrafts).toBe(false)
  })

  test(`hidden chat waits to reveal long history until the board is visible in ${theme} theme`, async ({ page }) => {
    // More than 50 batches of 32: a synchronous layout loop hits React #185.
    await installMockApis(page, theme, 1792)
    await page.goto(appUrl)
    const board = page.locator('#app-panel-ambience')
    const banner = board.locator('.message-system p').first()
    await expect(banner.or(page.locator('.fatal-error-summary'))).toContainText('1793', { timeout: 15000 })
    await expect(board).toBeHidden()
    await page.locator('#app-tab-ambience').click()
    await expect(board.getByText('Archived line 1791', { exact: true })).toBeVisible()
    await expect(banner).not.toContainText('1793')
    await expect(board.getByText('Archived line 0', { exact: true })).toHaveCount(0)
    await expect(page.locator('.fatal-error-shell')).toHaveCount(0)
  })

  test(`active top panel persists across reloads in ${theme} theme`, async ({ page }) => {
    const controls = await installMockApis(page, theme)
    await page.goto(appUrl)

    const ambiencePanel = page.locator('#app-panel-ambience')
    const routingTab = page.locator('#app-tab-routing')
    const routingPanel = page.locator('#app-panel-routing')
    const settingsTab = page.locator('#app-tab-settings')
    const settingsPanel = page.locator('#app-panel-settings')

    await expect(ambiencePanel).toBeVisible()

    await settingsTab.click()
    await expect(settingsPanel).toBeVisible()
    await expect(ambiencePanel).toBeHidden()
    await expect.poll(() => controls.readActiveTopTab()).toBe('settings')
    await expect.poll(() => controls.readSnapshotRequests()).toBeGreaterThan(0)

    await page.reload()
    await expect(settingsPanel).toBeVisible()
    await expect(ambiencePanel).toBeHidden()

    const snapshotRequestsBeforeRouting = controls.readSnapshotRequests()

    await routingTab.click()
    await expect(routingPanel).toBeVisible()
    await expect(ambiencePanel).toBeHidden()
    await expect.poll(() => controls.readActiveTopTab()).toBe('routing')
    await expect.poll(() => controls.readSnapshotRequests()).toBeGreaterThan(snapshotRequestsBeforeRouting)

    await page.reload()
    await expect(routingPanel).toBeVisible()
    await expect(ambiencePanel).toBeHidden()
  })
}

import { expect, test, type Page } from '@playwright/test'

import { installMockElectronBridge } from './electron-bridge.ts'
import { createPlaywrightState } from './playwright-state.ts'
import { appUrl } from './playwright-app-url.ts'
import { GIT_TOOL_MODEL, STICKYNOTE_TOOL_MODEL } from '../shared/models.ts'

/**
 * tab 右键「固定到标签栏」：固定后只剩图标、没有关闭按钮，批量关闭也跳过它；
 * 再点一次「取消固定」恢复原样。
 */
const chatCard = (id: string, title: string) => ({
  id,
  title,
  status: 'idle' as const,
  size: 560,
  provider: 'codex' as const,
  model: 'gpt-5.5',
  reasoningEffort: 'medium',
  draft: '',
  messages: [],
})

const mockAppApis = async (page: Page) => {
  await installMockElectronBridge(page)

  let state = createPlaywrightState({
    version: 1 as const,
    settings: {
      language: 'en' as const,
      theme: 'dark' as const,
      requestModels: {
        codex: 'gpt-5.5',
        claude: 'claude-opus-4-7',
      },
    },
    updatedAt: new Date().toISOString(),
    columns: [
      {
        id: 'col-1',
        title: 'Workspace',
        provider: 'codex' as const,
        workspacePath: 'd:\\Git\\chill-vibe',
        model: 'gpt-5.5',
        cards: [chatCard('chat-1', 'First'), chatCard('chat-2', 'Second'), chatCard('chat-3', 'Third'), { ...chatCard('note-1', 'Note'), model: STICKYNOTE_TOOL_MODEL, stickyNote: 'hi' }, { ...chatCard('git-1', 'Git'), model: GIT_TOOL_MODEL }],
        layout: {
          type: 'pane' as const,
          id: 'col-1-pane',
          tabs: ['chat-1', 'chat-2', 'chat-3', 'note-1', 'git-1'],
          activeTabId: 'chat-2',
          tabHistory: ['chat-1', 'chat-3', 'chat-2'],
        },
      },
    ],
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
    state = JSON.parse(route.request().postData() ?? '{}')
    await route.fulfill({ status: 204 })
  })

  await page.route('**/api/providers', async (route) => {
    await route.fulfill({
      json: [
        { provider: 'codex', available: true, command: 'codex' },
        { provider: 'claude', available: true, command: 'claude' },
      ],
    })
  })

  await page.route('**/api/setup/status', async (route) => {
    await route.fulfill({ json: { state: 'idle', logs: [] } })
  })

  await page.route('**/api/slash-commands', async (route) => {
    await route.fulfill({ json: [] })
  })

  return {
    readTabs: () => state.columns[0]?.layout?.tabs ?? [],
    readCard: (id: string) => (state.columns[0]?.cards as Record<string, { tabPinned?: boolean }> | undefined)?.[id],
  }
}


test('pinning a tab collapses it to an icon without a close button and protects it from closing', async ({ page }) => {
  const mock = await mockAppApis(page)
  await page.setViewportSize({ width: 1440, height: 960 })
  await page.goto(appUrl)

  const firstTab = page.locator('.pane-tab[data-pane-tab-id="chat-1"]')
  await expect(firstTab.locator('.pane-tab-label')).toHaveCount(1)

  await firstTab.click({ button: 'right' })
  await page.locator('.pane-tab-context-menu button', { hasText: 'Pin Tab' }).click()

  await expect(firstTab).toHaveClass(/is-pinned/)
  await expect(firstTab.locator('.pane-tab-label')).toHaveCount(0)
  await expect(firstTab.locator('.pane-tab-close')).toHaveCount(0)
  await expect.poll(() => mock.readCard('chat-1')?.tabPinned).toBe(true)
  if (process.env.PIN_SHOT) await page.locator('.pane-tab-bar').first().screenshot({ path: process.env.PIN_SHOT })

  await firstTab.click({ button: 'right' })
  await expect(page.locator('.pane-tab-context-menu button', { hasText: /^Close$/ })).toBeDisabled()
  await page.keyboard.press('Escape')

  await page.locator('.pane-tab[data-pane-tab-id="chat-3"]').click({ button: 'right' })
  await page.locator('.pane-tab-context-menu button', { hasText: 'Close Others' }).click()
  await expect.poll(() => mock.readTabs()).toEqual(['chat-1', 'chat-3'])

  await firstTab.click({ button: 'right' })
  await page.locator('.pane-tab-context-menu button', { hasText: 'Unpin' }).click()
  await expect(firstTab.locator('.pane-tab-label')).toHaveCount(1)
  await expect(firstTab.locator('.pane-tab-close')).toHaveCount(1)
})

test('sticky-note and Git tabs can be pinned too, and stay pinned after a reload', async ({ page }) => {
  const mock = await mockAppApis(page)
  await page.setViewportSize({ width: 1440, height: 960 })
  await page.goto(appUrl)

  for (const id of ['note-1', 'git-1']) {
    const tab = page.locator(`.pane-tab[data-pane-tab-id="${id}"]`)
    await tab.click({ button: 'right' })
    await page.locator('.pane-tab-context-menu button', { hasText: 'Pin Tab' }).click()
    await expect(tab).toHaveClass(/is-pinned/)
    await expect.poll(() => mock.readCard(id)?.tabPinned).toBe(true)
  }

  await page.reload()
  for (const id of ['note-1', 'git-1']) {
    const tab = page.locator(`.pane-tab[data-pane-tab-id="${id}"]`)
    await expect(tab).toHaveClass(/is-pinned/)
    await expect(tab.locator('.pane-tab-close')).toHaveCount(0)
  }
  if (process.env.PIN_SHOT) await page.locator('.pane-tab-bar').first().screenshot({ path: process.env.PIN_SHOT })
})

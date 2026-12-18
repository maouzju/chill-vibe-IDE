import { expect, test, type Page } from '@playwright/test'

import { installMockElectronBridge } from './electron-bridge.ts'
import { createPlaywrightState } from './playwright-state.ts'
import { appUrl } from './playwright-app-url.ts'
import { GIT_TOOL_MODEL, STICKYNOTE_TOOL_MODEL } from '../shared/models.ts'

/**
 * tab 右键「固定到标签栏」：固定后只剩图标、没有关闭按钮，只能右键「关闭」，
 * 批量关闭跳过它；再点一次「取消固定」恢复原样。
 * 非会话窗口（Git、便签……）默认就是固定的；同窗格多开的便签带标题。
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
        cards: [chatCard('chat-1', 'First'), chatCard('chat-2', 'Second'), chatCard('chat-3', 'Third'), { ...chatCard('note-1', 'Note'), model: STICKYNOTE_TOOL_MODEL, stickyNote: 'hi' }, { ...chatCard('git-1', 'Git'), model: GIT_TOOL_MODEL }, { ...chatCard('note-2', 'Note 2'), model: STICKYNOTE_TOOL_MODEL, stickyNote: 'second' }],
        layout: {
          type: 'pane' as const,
          id: 'col-1-pane',
          tabs: ['chat-1', 'chat-2', 'chat-3', 'note-1', 'git-1', 'note-2'],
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
    readCard: (id: string) => (state.columns[0]?.cards as Record<string, {
      tabPinned?: boolean; title: string; toolTabTitle?: string; stickyNote?: string
    }> | undefined)?.[id],
  }
}


test('rename a background tab, cancel, confirm with IME, and reload without switching chats', async ({ page }) => {
  const mock = await mockAppApis(page)
  await page.goto(appUrl)
  const first = page.locator('.pane-tab[data-pane-tab-id="chat-1"]')
  const active = page.locator('.pane-tab[data-pane-tab-id="chat-2"]')
  const rename = page.getByRole('button', { name: 'Rename Tab', exact: true })
  const input = page.getByRole('textbox', { name: 'Rename Tab' })
  await first.click({ button: 'right' })
  await expect(rename).toBeVisible()
  await rename.click()
  await expect(input).toBeFocused()
  await expect(input).toHaveValue('First')
  expect(await input.evaluate((el: HTMLInputElement) => [el.selectionStart, el.selectionEnd])).toEqual([0, 5])
  await input.fill('Discard')
  await input.press('Escape')
  await expect(input).toBeHidden()
  await expect(first).toContainText('First')
  await first.click({ button: 'right' })
  await rename.click()
  await input.fill('  发布计划  ')
  await input.dispatchEvent('keydown', { key: 'Enter', isComposing: true })
  await expect(input).toBeFocused()
  await input.press('Enter')
  await expect(first).toHaveAttribute('title', '发布计划')
  await expect(active).toHaveClass(/is-active/)
  await expect.poll(() => mock.readCard('chat-1')?.title).toBe('发布计划')
  await page.reload()
  await expect(first.locator('.pane-tab-label')).toHaveText('发布计划')
  await expect(active).toHaveClass(/is-active/)
})

test('rename pinned tools and clear a note alias without editing the note', async ({ page }) => {
  const mock = await mockAppApis(page)
  await page.setViewportSize({ width: 640, height: 520 })
  await page.goto(appUrl)
  const tab = page.locator('.pane-tab[data-pane-tab-id="note-1"]')
  const rename = page.getByRole('button', { name: 'Rename Tab', exact: true })
  const input = page.getByRole('textbox', { name: 'Rename Tab' })
  await tab.click({ button: 'right' })
  await rename.click()
  await expect(input).toHaveValue('hi')
  await input.fill('备忘录')
  await page.locator('.pane-tab[data-pane-tab-id="chat-2"]').click()
  await expect(tab).toHaveAttribute('title', '备忘录')
  await expect(tab).toHaveClass(/is-pinned/)
  await expect.poll(() => mock.readCard('note-1')?.toolTabTitle).toBe('备忘录')
  expect(mock.readCard('note-1')).toMatchObject({ title: 'Note', stickyNote: 'hi' })
  await page.reload()
  await tab.click({ button: 'right' })
  await page.getByRole('button', { name: 'Unpin', exact: true }).click()
  await expect(tab.locator('.pane-tab-label')).toHaveText('备忘录')
  await tab.click({ button: 'right' })
  await rename.click()
  await input.fill('   ')
  await input.press('Enter')
  await expect(tab.locator('.pane-tab-label')).toHaveText('hi')
  await expect.poll(() => mock.readCard('note-1')?.toolTabTitle).toBeUndefined()
})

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
  await expect(page.locator('.pane-tab-context-menu button', { hasText: /^Close$/ })).toBeEnabled()
  await page.keyboard.press('Escape')

  await page.locator('.pane-tab[data-pane-tab-id="chat-3"]').click({ button: 'right' })
  await page.locator('.pane-tab-context-menu button', { hasText: 'Close Others' }).click()
  // note-1、git-1 默认固定，批量关闭跳过；note-2 是多开的便签，不固定，被关掉。
  await expect.poll(() => mock.readTabs()).toEqual(['chat-1', 'chat-3', 'note-1', 'git-1'])

  await firstTab.click({ button: 'right' })
  await page.locator('.pane-tab-context-menu button', { hasText: 'Unpin' }).click()
  await expect(firstTab.locator('.pane-tab-label')).toHaveCount(1)
  await expect(firstTab.locator('.pane-tab-close')).toHaveCount(1)
})

test('tool tabs are pinned by default, extra sticky notes keep a title, and right-click close still works', async ({ page }) => {
  const mock = await mockAppApis(page)
  await page.setViewportSize({ width: 1440, height: 960 })
  await page.goto(appUrl)

  for (const id of ['note-1', 'git-1']) {
    const tab = page.locator(`.pane-tab[data-pane-tab-id="${id}"]`)
    await expect(tab).toHaveClass(/is-pinned/)
    await expect(tab.locator('.pane-tab-label')).toHaveCount(0)
    await expect(tab.locator('.pane-tab-close')).toHaveCount(0)
  }
  const secondNote = page.locator('.pane-tab[data-pane-tab-id="note-2"]')
  await expect(secondNote).not.toHaveClass(/is-pinned/)
  await expect(secondNote.locator('.pane-tab-label')).toHaveCount(1)
  if (process.env.PIN_SHOT) await page.locator('.pane-tab-bar').first().screenshot({ path: process.env.PIN_SHOT })

  // 显式取消固定存成 false，重载后仍不固定。
  const gitTab = page.locator('.pane-tab[data-pane-tab-id="git-1"]')
  await gitTab.click({ button: 'right' })
  await page.locator('.pane-tab-context-menu button', { hasText: 'Unpin' }).click()
  await expect(gitTab.locator('.pane-tab-label')).toHaveCount(1)
  await expect.poll(() => mock.readCard('git-1')?.tabPinned).toBe(false)
  await page.reload()
  await expect(page.locator('.pane-tab[data-pane-tab-id="git-1"]')).not.toHaveClass(/is-pinned/)

  // 固定的便签靠右键「关闭」关掉。
  await page.locator('.pane-tab[data-pane-tab-id="note-1"]').click({ button: 'right' })
  await page.locator('.pane-tab-context-menu button', { hasText: /^Close$/ }).click()
  await expect.poll(() => mock.readTabs()).not.toContain('note-1')
})

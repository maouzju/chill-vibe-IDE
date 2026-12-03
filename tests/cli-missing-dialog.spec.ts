import { expect, test, type Page } from '@playwright/test'

import type { AppState } from '../shared/schema.ts'
import { installMockElectronBridge } from './electron-bridge.ts'
import { createPlaywrightState } from './playwright-state.ts'
import { appUrl } from './playwright-app-url.ts'

const createState = (theme: 'dark' | 'light'): AppState =>
  createPlaywrightState({
    version: 1,
    settings: { language: 'zh-CN', theme, activeTopTab: 'ambience', fontScale: 1, lineHeightScale: 1 },
    updatedAt: new Date('2026-12-03T12:00:00.000Z').toISOString(),
    columns: [
      {
        id: 'col-1',
        title: 'Workspace 1',
        provider: 'claude',
        workspacePath: 'd:/Git/demo',
        model: 'claude-opus-4-7',
        cards: [
          {
            id: 'card-1',
            title: 'Card 1',
            status: 'idle',
            size: 560,
            provider: 'claude',
            model: 'claude-opus-4-7',
            reasoningEffort: 'medium',
            draft: '',
            messages: [],
          },
        ],
      },
    ],
  } as never)

const installMockApis = async (page: Page, theme: 'dark' | 'light') => {
  await installMockElectronBridge(page)
  const state = createState(theme)
  await page.route('**/api/state', (route) =>
    route.request().method() === 'GET' ? route.fulfill({ json: state }) : route.fulfill({ json: state }),
  )
  await page.route('**/api/state/snapshot', (route) => route.fulfill({ status: 204 }))
  await page.route('**/api/providers', (route) =>
    route.fulfill({
      json: [
        { provider: 'codex', available: true, command: 'codex' },
        { provider: 'claude', available: false },
      ],
    }),
  )
  await page.route('**/api/setup/status', (route) => route.fulfill({ json: { state: 'idle', logs: [] } }))
  await page.route('**/api/slash-commands', (route) => route.fulfill({ json: [] }))
}

for (const theme of ['dark', 'light'] as const) {
  test(`missing CLI shows an install guide when the composer is focused (${theme})`, async ({ page }) => {
    await installMockApis(page, theme)
    await page.setViewportSize({ width: 1280, height: 900 })
    await page.goto(appUrl)
    const textarea = page.locator('.workspace-column textarea').first()
    await textarea.waitFor()
    await expect(textarea).toHaveAttribute('placeholder', /还没安装 Claude CLI/)
    await textarea.focus()
    const dialog = page.locator('.cli-missing-dialog')
    await expect(dialog).toBeVisible()
    await expect(dialog).toContainText('需要先安装 Claude 命令行工具')
    await expect(dialog).toContainText('npm install -g @anthropic-ai/claude-code')
    await expect(page).toHaveScreenshot(`cli-missing-dialog-${theme}.png`)

    await dialog.getByRole('button', { name: '稍后再说' }).click()
    await expect(dialog).toBeHidden()
    // 聚焦只提醒一次，不反复打断
    await page.locator('body').click({ position: { x: 5, y: 5 } })
    await textarea.focus()
    await expect(page.locator('.cli-missing-dialog')).toBeHidden()
  })
}

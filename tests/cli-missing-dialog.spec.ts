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
  await page.route('**/api/onboarding/status', (route) =>
    route.fulfill({
      json: {
        environment: {
          ready: false,
          checks: [
            { id: 'git', label: 'Git', available: true },
            { id: 'node', label: 'Node.js', available: true },
            { id: 'claude', label: 'Claude CLI', available: false },
            { id: 'codex', label: 'Codex CLI', available: true },
          ],
        },
        ccSwitch: { available: false },
      },
    }),
  )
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

test('tracks background setup in the composer and checks the requested tool before claiming success', async ({ page }) => {
  await installMockApis(page, 'light')
  let state = 'running'
  let available = false
  let request: unknown
  await page.route('**/api/setup/run', route => {
    request = route.request().postDataJSON()
    return route.fulfill({ json: { state: 'running', logs: [] } })
  })
  await page.route('**/api/setup/status', route => route.fulfill({ json: { state, logs: [] } }))
  await page.route('**/api/providers', route => route.fulfill({ json: [{ provider: 'claude', available }] }))
  await page.goto(appUrl)
  const input = page.locator('.workspace-column textarea').first()
  await expect(input).toHaveAttribute('placeholder', /还没安装 Claude CLI/)
  await input.focus()
  const dialog = page.locator('.cli-missing-dialog')
  await dialog.getByRole('button', { name: '一键安装' }).click()
  await expect(dialog.getByRole('button', { name: '正在安装…' })).toBeDisabled({ timeout: 2500 })
  await expect.poll(() => request).toMatchObject({ mode: 'install-missing', cli: 'claude' })
  state = 'success'
  await expect(dialog.getByRole('alert')).toContainText('仍未检测到 Claude')
  const recheck = dialog.getByRole('button', { name: '重新检测' })
  const box = await recheck.boundingBox()
  if (!box) throw new Error('Missing recheck button')
  await page.mouse.move(box.x + box.width / 2, box.y + box.height - 0.5)
  await expect(recheck).toHaveCSS('transform', 'none')
  available = true
  await recheck.click()
  await expect(dialog.getByRole('status')).toContainText('安装好了')
  await expect(dialog).not.toContainText('需要先安装')
})

test('slow tool detection after setup must not flash a failure or enable a duplicate install', async ({ page }) => {
  await installMockApis(page, 'dark')
  let started = false
  let verified = false
  let release!: () => void
  const probe = new Promise<void>(resolve => { release = resolve })
  await page.route('**/api/providers', async route => {
    if (started) {
      verified = true
      await probe
    }
    await route.fulfill({ json: [{ provider: 'claude', available: started }] })
  })
  await page.route('**/api/setup/run', route => {
    started = true
    return route.fulfill({ json: { state: 'success', logs: [] } })
  })
  await page.goto(appUrl)
  const input = page.locator('.workspace-column textarea').first()
  await expect(input).toHaveAttribute('placeholder', /还没安装 Claude CLI/)
  await input.focus()
  const dialog = page.locator('.cli-missing-dialog')
  await dialog.getByRole('button', { name: '一键安装' }).click()
  await expect.poll(() => verified).toBe(true)
  try {
    await expect(dialog.getByRole('alert')).toHaveCount(0, { timeout: 1000 })
    await expect(dialog.getByRole('button', { name: '正在安装…' })).toBeDisabled()
  } finally {
    release()
  }
  await expect(dialog.getByRole('status')).toContainText('安装好了')
  await expect(dialog).not.toContainText('需要先安装')
})

test('a targeted CLI install from the dialog is not reported as missing tools', async ({ page }) => {
  await installMockApis(page, 'light')
  let claudeAvailable = false
  let request: unknown
  await page.route('**/api/providers', route => route.fulfill({ json: [
    { provider: 'claude', available: claudeAvailable },
    { provider: 'codex', available: false },
  ] }))
  await page.route('**/api/onboarding/status', route => route.fulfill({ json: {
    environment: {
      ready: false,
      checks: [
        { id: 'git', label: 'Git', available: true },
        { id: 'node', label: 'Node.js', available: true },
        { id: 'claude', label: 'Claude CLI', available: claudeAvailable },
        { id: 'codex', label: 'Codex CLI', available: false },
      ],
    },
    ccSwitch: { available: false },
  } }))
  await page.route('**/api/setup/run', route => {
    request = route.request().postDataJSON()
    claudeAvailable = true
    return route.fulfill({ json: { state: 'success', logs: [] } })
  })
  await page.route('**/api/setup/status', route => route.fulfill({ json: { state: 'success', logs: [] } }))
  await page.goto(appUrl)
  const input = page.locator('.workspace-column textarea').first()
  await input.focus()
  const dialog = page.locator('.cli-missing-dialog')
  await dialog.getByRole('button', { name: '一键安装' }).click()
  await expect(dialog.getByRole('status')).toContainText('安装好了')
  expect(request).toMatchObject({ mode: 'install-missing', cli: 'claude' })
  await dialog.getByRole('button', { name: '去设置查看' }).click()
  const environment = page.locator('#settings-item-environment')
  await expect(environment).toBeVisible()
  await expect(environment).toContainText('安装完成')
  await expect(environment).not.toContainText('安装已结束，但还有工具没检测到')
})

test('an unreadable setup status after install shows the read-failure message, not missing tools', async ({ page }) => {
  await installMockApis(page, 'light')
  let onboardingFails = false
  await page.route('**/api/providers', route => route.fulfill({ json: [
    { provider: 'claude', available: false },
    { provider: 'codex', available: true },
  ] }))
  await page.route('**/api/onboarding/status', route => {
    if (onboardingFails) return route.fulfill({ status: 500, json: {} })
    return route.fulfill({ json: {
      environment: { ready: false, checks: [
        { id: 'git', label: 'Git', available: true },
        { id: 'node', label: 'Node.js', available: true },
        { id: 'claude', label: 'Claude CLI', available: false },
        { id: 'codex', label: 'Codex CLI', available: true },
      ] },
      ccSwitch: { available: false },
    } })
  })
  await page.route('**/api/setup/run', route => {
    onboardingFails = true
    return route.fulfill({ json: { state: 'success', logs: [] } })
  })
  await page.route('**/api/setup/status', route => route.fulfill({ json: { state: 'success', logs: [] } }))
  await page.goto(appUrl)
  const input = page.locator('.workspace-column textarea').first()
  await input.focus()
  const dialog = page.locator('.cli-missing-dialog')
  await dialog.getByRole('button', { name: '一键安装' }).click()
  await expect(dialog.getByRole('alert')).toContainText('暂时读不到安装状态')
})

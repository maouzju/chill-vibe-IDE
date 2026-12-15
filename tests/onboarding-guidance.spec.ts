import { expect, test, type Page } from '@playwright/test'

import { createDefaultState } from '../shared/default-state.ts'
import type { AppState } from '../shared/schema.ts'
import { installMockElectronBridge } from './electron-bridge.ts'
import { createPlaywrightState } from './playwright-state.ts'
import { appUrl } from './playwright-app-url.ts'

const onboardingStorageKey = 'chill-vibe:onboarding:v1'

const mockCommonRoutes = async (page: Page, state: AppState) => {
  let current = state
  await page.route('**/api/state', async (route) => {
    if (route.request().method() === 'PUT') {
      current = JSON.parse(route.request().postData() ?? '{}')
    }
    await route.fulfill({ json: current })
  })
  await page.route('**/api/state/snapshot', (route) => route.fulfill({ status: 204 }))
  await page.route('**/api/providers', (route) =>
    route.fulfill({
      json: [
        { provider: 'codex', available: true, command: 'codex' },
        { provider: 'claude', available: true, command: 'claude' },
        { provider: 'gemini', available: true, command: 'gemini' },
      ],
    }),
  )
  await page.route('**/api/setup/status', (route) =>
    route.fulfill({ json: { state: 'idle', message: '', logs: [] } }),
  )
  await page.route('**/api/onboarding/status', (route) =>
    route.fulfill({
      json: {
        environment: {
          ready: true,
          checks: [
            { id: 'git', label: 'Git', available: true },
            { id: 'node', label: 'Node.js', available: true },
            { id: 'claude', label: 'Claude CLI', available: true },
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
  test(`Git card shows install guidance instead of git-init when Git is missing (${theme})`, async ({ page }) => {
    await installMockElectronBridge(page)
    const state = createPlaywrightState({
      version: 1,
      settings: { language: 'zh-CN', theme, activeTopTab: 'ambience', fontScale: 1, lineHeightScale: 1 },
      updatedAt: new Date('2026-12-03T12:00:00.000Z').toISOString(),
      columns: [
        {
          id: 'col-1',
          title: 'Demo',
          provider: 'claude',
          workspacePath: '/demo/workspace',
          model: 'claude-opus-5',
          cards: [
            {
              id: 'git-card',
              title: 'Git',
              status: 'idle',
              size: 560,
              provider: 'claude',
              model: '__git_tool__',
              reasoningEffort: 'medium',
              draft: '',
              messages: [],
            },
          ],
        },
      ],
    } as never)
    await mockCommonRoutes(page, state)
    const gitMissingPayload = {
      workspacePath: '/demo/workspace',
      isRepository: false,
      gitMissing: true,
      repoRoot: '',
      branch: '',
      ahead: 0,
      behind: 0,
      hasConflicts: false,
      clean: true,
      summary: { staged: 0, unstaged: 0, untracked: 0, conflicted: 0 },
      changes: [],
      lastCommit: null,
      description: '',
      note: 'Git is not installed on this computer.',
    }
    await page.route('**/api/git/status**', (route) => route.fulfill({ json: gitMissingPayload }))

    await page.setViewportSize({ width: 1280, height: 900 })
    await page.goto(appUrl)

    const empty = page.locator('.git-missing-empty')
    await expect(empty).toBeVisible()
    await expect(empty).toContainText('还没有安装 Git')
    await expect(empty).not.toContainText('当前工作区不是 Git 仓库')
    await expect(empty).toHaveScreenshot(`git-missing-card-${theme}.png`, { maxDiffPixels: 200 })

    await empty.getByRole('button', { name: '去环境设置安装' }).click()
    await expect(page.locator('#app-panel-settings')).toBeVisible()
  })

  test(`model-unavailable system error shows clickable settings and routing buttons (${theme})`, async ({ page }) => {
    await installMockElectronBridge(page)
    const state = createPlaywrightState({
      version: 1,
      settings: { language: 'zh-CN', theme, activeTopTab: 'ambience', fontScale: 1, lineHeightScale: 1 },
      updatedAt: new Date('2026-12-03T12:00:00.000Z').toISOString(),
      columns: [
        {
          id: 'col-1',
          title: 'Demo',
          provider: 'codex',
          workspacePath: '/demo/workspace',
          model: 'gpt-5.6-sol',
          cards: [
            {
              id: 'chat-card',
              title: 'Chat',
              status: 'error',
              size: 560,
              provider: 'codex',
              model: 'gpt-5.6-sol',
              reasoningEffort: 'medium',
              draft: '',
              messages: [
                {
                  id: 'm-user',
                  role: 'user',
                  content: '帮我看一下这个报错',
                  createdAt: '2026-12-03T12:00:00.000Z',
                },
                {
                  id: 'm-err',
                  role: 'system',
                  content:
                    '服务商没有「gpt-5.6-sol」的可用渠道。先到 设置 → 模型 把 Codex 模型改成服务商实际提供的名称。',
                  meta: { errorHint: 'switch-config' },
                  createdAt: '2026-12-03T12:00:05.000Z',
                },
              ],
            },
          ],
        },
      ],
    } as never)
    await mockCommonRoutes(page, state)

    await page.setViewportSize({ width: 1280, height: 900 })
    await page.goto(appUrl)

    const bubble = page.locator('.message-entry-system').first()
    await expect(bubble).toBeVisible()
    await expect(bubble.getByRole('button', { name: '去改模型' })).toBeVisible()
    await expect(bubble.getByRole('button', { name: '检查接口配置' })).toBeVisible()
    await expect(bubble).toHaveScreenshot(`system-error-actions-${theme}.png`, { maxDiffPixels: 200 })

    await bubble.getByRole('button', { name: '去改模型' }).click()
    await expect(page.locator('#app-panel-settings')).toBeVisible()

    await page.getByRole('tab', { name: 'Chill Vibe' }).click()
    await bubble.getByRole('button', { name: '检查接口配置' }).click()
    await expect(page.locator('#app-panel-routing')).toBeVisible()
  })

  test(`onboarding account step explains why Save & continue is disabled until an API key is entered (${theme})`, async ({
    page,
  }) => {
    await installMockElectronBridge(page)
    await page.addInitScript((storageKey) => {
      window.localStorage.removeItem(storageKey)
    }, onboardingStorageKey)
    const state = createDefaultState('/demo/workspace', 'zh-CN')
    state.settings.theme = theme
    await mockCommonRoutes(page, state)

    await page.setViewportSize({ width: 1280, height: 900 })
    await page.goto(appUrl)

    const dialog = page.locator('.onboarding-dialog')
    await expect(dialog).toBeVisible()
    const hint = dialog.getByTestId('onboarding-account-hint')
    await expect(hint).toBeVisible()
    const saveButton = dialog.getByRole('button', { name: '保存并继续' })
    await expect(saveButton).toBeDisabled()
    await expect(saveButton).toHaveAttribute('title', '请先填写 API key')
    await expect(dialog).toHaveScreenshot(`onboarding-account-hint-${theme}.png`, { maxDiffPixels: 200 })

    await dialog.locator('#onboarding-account-api-key').fill('sk-test-key')
    await expect(hint).toBeHidden()
    await expect(saveButton).toBeEnabled()
    await dialog.locator('#onboarding-account-api-key').clear()
    await dialog.locator('#onboarding-account-provider').selectOption('gemini')
    await page.evaluate(() => {
      const api = window.electronAPI!
      api.startProviderLogin = async provider => {
        api.providerLoginStatus = async () => ({
          login: { provider, supported: true, loggedIn: true, mode: 'oauth', message: '', checkedAt: '' },
          run: { state: 'success', startedAt: 'google' },
        })
        return { state: 'running', startedAt: 'google' }
      }
    })
    await dialog.getByRole('button', { name: '用 Google 登录' }).click()
    await expect(dialog.getByTestId('onboarding-model-form')).toBeVisible()
  })
}

test('cancelled login cannot activate after a failed cancel request and late success', async ({ page }) => {
  await installMockElectronBridge(page)
  await page.addInitScript(key => window.localStorage.removeItem(key), onboardingStorageKey)
  await mockCommonRoutes(page, createDefaultState('/demo/workspace', 'zh-CN'))
  await page.goto(appUrl)
  const dialog = page.locator('.onboarding-dialog')
  await dialog.locator('#onboarding-account-provider').selectOption('gemini')
  await page.evaluate(() => {
    const api = window.electronAPI!
    let polls = -1
    api.cancelProviderLogin = async () => {
      polls = 0
      throw new Error('offline')
    }
    api.startProviderLogin = async provider => {
      api.providerLoginStatus = async () => {
        const done = polls >= 0 && ++polls > 1
        return {
          login: { provider, supported: true, loggedIn: done, mode: 'oauth', message: '', checkedAt: '' },
          run: { state: done ? 'success' : 'running', startedAt: 'cancelled' },
        }
      }
      return { state: 'running', startedAt: 'cancelled' }
    }
  })
  await dialog.getByRole('button', { name: '用 Google 登录' }).click()
  await dialog.locator('.provider-account').getByRole('button', { name: '取消' }).click()
  await expect(dialog.getByRole('button', { name: '启用账号' })).toBeVisible()
  await expect(dialog.getByTestId('onboarding-model-form')).toBeHidden()
})

test('empty-workspace Git and Brainstorm cards offer a clickable choose-folder button', async ({ page }) => {
  await installMockElectronBridge(page)
  const state = createPlaywrightState({
    version: 1,
    settings: { language: 'zh-CN', theme: 'dark', activeTopTab: 'ambience', fontScale: 1, lineHeightScale: 1 },
    updatedAt: new Date('2026-12-03T12:00:00.000Z').toISOString(),
    columns: [
      {
        id: 'col-empty',
        title: 'Empty',
        provider: 'claude',
        workspacePath: '',
        model: 'claude-opus-5',
        cards: [
          {
            id: 'git-card',
            title: 'Git',
            status: 'idle',
            size: 560,
            provider: 'claude',
            model: '__git_tool__',
            reasoningEffort: 'medium',
            draft: '',
            messages: [],
          },
          {
            id: 'brainstorm-card',
            title: '头脑风暴',
            status: 'idle',
            size: 560,
            provider: 'claude',
            model: '__brainstorm_tool__',
            reasoningEffort: 'medium',
            draft: '',
            messages: [],
          },
        ],
      },
    ],
  } as never)
  await mockCommonRoutes(page, state)

  await page.setViewportSize({ width: 1280, height: 900 })
  await page.goto(appUrl)

  const gitChooseBtn = page.locator('.git-tool-empty-state').getByRole('button', { name: '选择项目文件夹' })
  await expect(gitChooseBtn).toBeVisible()
  await gitChooseBtn.click()
  await expect(page.locator('.workspace-column[data-column-id="col-empty"] .workspace-path-input')).toBeFocused()

  await page.locator('.pane-tab[title*="头脑风暴"]').click()
  const brainstormChooseBtn = page.locator('.brainstorm-status-row').getByRole('button', { name: '选择项目文件夹' })
  await expect(brainstormChooseBtn).toBeVisible()
  await brainstormChooseBtn.click()
  await expect(page.locator('.workspace-column[data-column-id="col-empty"] .workspace-path-input')).toBeFocused()
})

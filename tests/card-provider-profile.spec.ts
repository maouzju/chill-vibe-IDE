import { expect, test, type Page } from '@playwright/test'
import { installMockElectronBridge } from './electron-bridge.ts'
import { createPlaywrightState } from './playwright-state.ts'
import { appUrl } from './playwright-app-url.ts'
import type { AppSettings, AppState } from '../shared/schema.ts'

// docs/specs/per-card-provider-profile：卡片模型下拉里单独给这个会话切接口。

const createSeededState = (settings: Partial<AppSettings> = {}) =>
  createPlaywrightState({
    version: 1 as const,
    settings: { language: 'zh-CN', theme: 'dark', ...settings },
    updatedAt: new Date().toISOString(),
    columns: [
      {
        id: 'col-1',
        title: 'Wheel',
        provider: 'codex' as const,
        workspacePath: 'd:\\Git\\chill-vibe',
        model: 'gpt-6-luna',
        cards: [
          {
            id: 'card-1',
            title: '滚轮卡',
            status: 'idle' as const,
            size: 560,
            provider: 'codex' as const,
            model: 'gpt-6-luna',
            reasoningEffort: 'medium',
            draft: '',
            messages: [],
          },
        ],
      },
    ],
  })

const mockApis = async (page: Page, initial: AppState) => {
  await installMockElectronBridge(page)

  const saved: AppState[] = []
  let state = initial
  const remember = (body: string | null) => {
    state = createPlaywrightState(JSON.parse(body ?? '{}'))
    saved.push(state)
  }

  await page.route('**/api/state', async (route) => {
    if (route.request().method() === 'GET') {
      await route.fulfill({ json: state })
      return
    }
    if (route.request().method() === 'PUT') {
      remember(route.request().postData())
      await route.fulfill({ json: state })
      return
    }
    await route.fallback()
  })
  await page.route('**/api/state/snapshot', async (route) => {
    remember(route.request().postData())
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
  await page.route('**/api/ollama/**', async (route) => {
    await route.fulfill({ status: 500, json: { error: 'ollama not installed' } })
  })

  return { saved, current: () => state }
}


const profiles = {
  activeProfileId: 'p-duck',
  profiles: [
    { id: 'p-duck', name: 'Duck', apiKey: 'sk-duck', baseUrl: 'https://duck.example.com' },
    { id: 'p-yun', name: 'Yun', apiKey: 'sk-yun', baseUrl: 'https://yun.example.com' },
  ],
}

const seed = () =>
  createSeededState({
    providerProfiles: {
      codex: profiles,
      claude: { activeProfileId: '', profiles: [] },
      gemini: { activeProfileId: '', profiles: [] },
    } as unknown as AppSettings['providerProfiles'],
  })

const savedCard = (state: AppState) => state.columns[0]?.cards['card-1']

test('a single card can pin another provider profile from the model menu', async ({ page }) => {
  const api = await mockApis(page, seed())
  await page.setViewportSize({ width: 1280, height: 800 })
  await page.goto(appUrl)

  const modelSelect = page.locator('.model-select').first()
  await expect(modelSelect).toContainText('GPT-6 Luna')
  await modelSelect.click()
  const menu = page.locator('.model-dropdown-menu')
  const section = menu.getByRole('group', { name: '这个会话的接口' })
  await expect(section).toBeVisible()
  await expect(section.getByRole('option', { name: /跟随全局/ })).toHaveAttribute('aria-selected', 'true')
  await section.scrollIntoViewIfNeeded()
  await expect(menu).toHaveScreenshot('card-profile-menu-dark.png')

  await section.getByRole('option', { name: 'Yun', exact: true }).click()
  await expect(menu).toHaveCount(0)
  await expect(modelSelect).toContainText('Yun')
  await expect.poll(() => savedCard(api.current())?.profileId).toBe('p-yun')
  // 全局启用项没动。
  expect(api.current().settings.providerProfiles.codex.activeProfileId).toBe('p-duck')
  await expect(page.locator('.card-shell, .chat-card').first()).toBeVisible()

  // 切回跟随全局：清掉钉住。
  await modelSelect.click()
  await page.locator('.model-dropdown-menu').getByRole('option', { name: /跟随全局/ }).click()
  await expect.poll(() => savedCard(api.current())?.profileId).toBeUndefined()
  await expect(modelSelect).not.toContainText('Yun')
})

test('no profile section when the provider has only one usable profile', async ({ page }) => {
  await mockApis(
    page,
    createSeededState({
      providerProfiles: {
        codex: { ...profiles, profiles: [profiles.profiles[0], { ...profiles.profiles[1], apiKey: '' }] },
        claude: { activeProfileId: '', profiles: [] },
        gemini: { activeProfileId: '', profiles: [] },
      } as unknown as AppSettings['providerProfiles'],
    }),
  )
  await page.goto(appUrl)
  await page.locator('.model-select').first().click()
  await expect(page.locator('.model-dropdown-menu')).toBeVisible()
  await expect(page.locator('.model-dropdown-section')).toHaveCount(0)
})

// docs/specs/provider-profile-failover：非启用项可勾「备用」，路由页顶部可改自动切换等待分钟数。
test('routing settings mark a backup profile and set the failover wait', async ({ page }) => {
  const api = await mockApis(page, seed())
  await page.setViewportSize({ width: 1280, height: 1800 })
  await page.goto(appUrl)
  await page.getByRole('tab', { name: /路由|接口|Routing/ }).click()

  const minutes = page.locator('#provider-failover-minutes')
  await expect(minutes).toHaveValue('30')
  await expect(page.locator('[data-provider-profile-failover="p-duck"]')).toHaveCount(0)
  const backup = page.locator('[data-provider-profile-failover="p-yun"]')
  await expect(backup).not.toBeChecked()
  await backup.check()
  await expect
    .poll(() => api.current().settings.providerProfiles.codex.profiles.find((p) => p.id === 'p-yun')?.failover)
    .toBe(true)
  // 勾备用不动全局启用项。
  expect(api.current().settings.providerProfiles.codex.activeProfileId).toBe('p-duck')

  await minutes.fill('45')
  await expect.poll(() => api.current().settings.providerFailoverMinutes).toBe(45)
  await minutes.blur()

  // 总开关：关掉后等待分钟数隐藏，开回来恢复。
  const toggle = page.locator('#provider-failover-toggle')
  await expect(toggle).toBeChecked()
  const toggleSwitch = page.locator('label.toggle-switch:has(#provider-failover-toggle)')
  await toggleSwitch.click()
  await expect.poll(() => api.current().settings.providerFailoverEnabled).toBe(false)
  await expect(minutes).toHaveCount(0)
  await toggleSwitch.click()
  await expect.poll(() => api.current().settings.providerFailoverEnabled).toBe(true)
  await expect(minutes).toHaveValue('45')

  await expect(page.locator('#app-panel-routing .switch-panel')).toHaveScreenshot('routing-failover-dark.png', {
    animations: 'disabled',
  })
})

test('backup profiles show placement-order priority ranks and update when dragged to reorder', async ({ page }) => {
  const api = await mockApis(
    page,
    createSeededState({
      providerProfiles: {
        codex: {
          activeProfileId: 'p-duck',
          profiles: [
            { id: 'p-duck', name: 'Duck', apiKey: 'sk-duck', baseUrl: 'https://duck.example.com' },
            { id: 'p-yun', name: 'Yun', apiKey: 'sk-yun', baseUrl: 'https://yun.example.com', failover: true },
            { id: 'p-star', name: 'Star', apiKey: 'sk-star', baseUrl: 'https://star.example.com', failover: true },
          ],
        },
        claude: { activeProfileId: '', profiles: [] },
        gemini: { activeProfileId: '', profiles: [] },
      } as unknown as AppSettings['providerProfiles'],
    }),
  )
  await page.setViewportSize({ width: 1280, height: 1800 })
  await page.goto(appUrl)
  await page.getByRole('tab', { name: /路由|接口|Routing/ }).click()

  const routingPanel = page.locator('#app-panel-routing')
  const yunCard = routingPanel.locator('[data-provider-profile-card="p-yun"]')
  const starCard = routingPanel.locator('[data-provider-profile-card="p-star"]')

  await expect(yunCard.locator('.provider-profile-failover')).toContainText('备用 #1')
  await expect(starCard.locator('.provider-profile-failover')).toContainText('备用 #2')

  const starHandle = starCard.locator('.provider-profile-drag-handle')
  const yunBox = await yunCard.boundingBox()
  expect(yunBox).not.toBeNull()
  await starHandle.dragTo(yunCard, {
    targetPosition: { x: Math.round(yunBox!.width / 2), y: Math.max(4, Math.round(yunBox!.height * 0.2)) },
  })

  await expect
    .poll(() => api.current().settings.providerProfiles.codex.profiles.map((p) => p.id))
    .toEqual(['p-duck', 'p-star', 'p-yun'])
  await expect(starCard.locator('.provider-profile-failover')).toContainText('备用 #1')
  await expect(yunCard.locator('.provider-profile-failover')).toContainText('备用 #2')
})

// 接口切换后、下一条消息发出前，卡片输入区提示用户即将换接口（docs/specs/per-card-provider-profile #8）。
for (const theme of ['dark', 'light'] as const) {
  test(`switching the active interface shows a pre-send notice on old sessions (${theme})`, async ({ page }) => {
    const api = await mockApis(
      page,
      createPlaywrightState({
        version: 1 as const,
        settings: {
          language: 'zh-CN',
          theme,
          providerProfiles: {
            codex: profiles,
            claude: { activeProfileId: '', profiles: [] },
            gemini: { activeProfileId: '', profiles: [] },
          } as unknown as AppSettings['providerProfiles'],
        },
        updatedAt: new Date().toISOString(),
        columns: [
          {
            id: 'col-1',
            title: 'Wheel',
            provider: 'codex' as const,
            workspacePath: 'D:\\Git\\chill-vibe',
            model: 'gpt-6-luna',
            cards: [
              {
                id: 'card-1',
                title: '旧会话',
                status: 'idle' as const,
                size: 560,
                provider: 'codex' as const,
                model: 'gpt-6-luna',
                reasoningEffort: 'medium',
                draft: '',
                sessionId: 'sess-duck',
                sessionModel: 'gpt-6-luna',
                messages: [
                  { id: 'm1', role: 'user', content: '你好', createdAt: '2026-12-22T00:00:00.000Z' },
                  { id: 'm2', role: 'assistant', content: '你好！', createdAt: '2026-12-22T00:00:01.000Z' },
                ],
              },
            ],
          },
        ],
      }),
    )
    await page.setViewportSize({ width: 1280, height: 900 })
    await page.goto(appUrl)

    const notice = page.locator('.composer-route-switch-notice')
    await expect(notice).toHaveCount(0)

    await page.getByRole('tab', { name: /路由|接口|Routing/ }).click()
    await page
      .locator('[data-provider-profile-card="p-yun"]')
      .getByRole('button', { name: /^(启用|Use profile)$/ })
      .click()
    await expect.poll(() => api.current().settings.providerProfiles.codex.activeProfileId).toBe('p-yun')

    await page.getByRole('tab', { name: /Chill Vibe/ }).click()
    await expect(notice).toBeVisible()
    await expect(notice).toContainText('Yun')
    await expect(notice).toContainText('开启新会话')
    await expect(page.locator('.card-footer')).toHaveScreenshot(`route-switch-notice-${theme}.png`, {
      animations: 'disabled',
    })
  })
}

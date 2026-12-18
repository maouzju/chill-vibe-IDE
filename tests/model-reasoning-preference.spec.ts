import { expect, test, type Page, type Locator } from '@playwright/test'
import { installMockElectronBridge } from './electron-bridge.ts'
import { createPlaywrightState } from './playwright-state.ts'
import { appUrl } from './playwright-app-url.ts'

type ThemeName = 'dark' | 'light'

const selectModel = async (page: Page, trigger: Locator, label: string) => {
  await trigger.click()
  await page.locator('.model-dropdown-option').filter({ hasText: label }).click()
}

const createCardState = (overrides: Record<string, unknown> = {}) => ({
  id: 'card-1',
  title: 'Feature Chat',
  status: 'idle' as const,
  size: 560,
  provider: 'codex' as const,
  model: 'gpt-6-luna',
  reasoningEffort: 'medium',
  draft: '',
  messages: [],
  ...overrides,
})

const createState = (theme: ThemeName, cardOverrides: Record<string, unknown> = {}) =>
  createPlaywrightState({
    version: 1 as const,
    settings: {
      language: 'zh-CN',
      theme,
      fontScale: 1,
      lineHeightScale: 1,
      resilientProxyEnabled: true,
      requestModels: {
        codex: 'gpt-6-luna',
        claude: 'claude-opus-5-5',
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
        title: 'Preference Test',
        provider: 'codex' as const,
        workspacePath: 'd:\\Git\\chill-vibe',
        model: 'gpt-6-luna',
        cards: [createCardState(cardOverrides)],
      },
    ],
  })

const installMockApis = async (
  page: Page,
  theme: ThemeName,
  options?: {
    cardOverrides?: Record<string, unknown>
  },
) => {
  await installMockElectronBridge(page)

  let state = createState(theme, options?.cardOverrides)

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
      state = createPlaywrightState(JSON.parse(request.postData() ?? '{}'))
      await route.fulfill({ json: state })
      return
    }

    await route.fallback()
  })

  await page.route('**/api/state/snapshot', async (route) => {
    state = createPlaywrightState(JSON.parse(route.request().postData() ?? '{}'))
    await route.fulfill({ status: 204 })
  })

  await page.route('**/api/providers', async (route) => {
    await route.fulfill({
      json: [
        { provider: 'codex', available: true, command: 'codex' },
        { provider: 'claude', available: true, command: 'claude' },
        { provider: 'gemini', available: true, command: 'gemini' },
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
}

const routes = [
  {provider:'claude',model:'claude-sonnet-5-5',label:'Sonnet 5.5'},
  {provider:'codex',model:'gpt-6.3-astra',label:'GPT-6.3 Astra'},
  {provider:'gemini',model:'gemini-3.8-flash',label:'Gemini 3.8 Flash'},
]
for (const theme of ['dark', 'light'] as const) {
  for (const from of routes) for (const to of routes) {
    if (from.provider === to.provider) continue
    test(`switching a long ${from.provider} chat to ${to.provider} sends the original tool record in ${theme}`, async ({ page }) => {
    const createdAt = new Date().toISOString()
    const sourceSessionId = '11111111-1234-4234-8234-123456789012'
    const output = 'a'.repeat(34_000) + 'evidence in the middle' + 'b'.repeat(34_000)
    await installMockApis(page, theme, { cardOverrides: {
      provider: from.provider, model: from.model, sessionModel: from.model, sessionId: sourceSessionId,
      draft: 'continue from this result',
      messages: [
        { id: 'start', role: 'user', content: 'check the output', createdAt },
        { id: 'result', role: 'assistant', content: '', createdAt, meta: {
          provider: from.provider, itemId: 'tool-a', kind: 'command', structuredData: JSON.stringify({
            itemId: 'tool-a', kind: 'command', status: 'completed', command: 'inspect', output, exitCode: 0,
          }),
        } },
      ],
    } })
    await page.route('**/api/chat/message', route => route.fulfill({ json: { streamId: 'transfer-test' } }))
    await page.route('**/api/chat/stream/*', route => route.fulfill({ status: 204 }))
    await page.goto(appUrl)
    const panel = page.locator('.pane-tab-panel.is-active').first()
    await selectModel(page, panel.locator('.model-select').first(), to.label)
    const sending = page.waitForRequest('**/api/chat/message')
    await panel.getByRole('button', { name: '发送消息', exact: true }).click()
    const sent = (await sending).postDataJSON()
    expect(sent.provider).toBe(to.provider)
    expect(sent.sessionId).toBeUndefined()
    expect(sent.modelTransfer.source).toMatchObject({sourceProvider:from.provider,sourceSessionId})
    expect(sent.modelTransfer.latestTurn).toBe('continue from this result')
    expect(JSON.parse(sent.modelTransfer.messages[1].meta.structuredData).output.includes('evidence in the middle')).toBe(true)
    })
  }

  test(`rapid reasoning steps followed immediately by Send use the final effort in ${theme}`, async ({ page }) => {
    await installMockApis(page, theme, { cardOverrides: { draft: 'check effort', thinkingEnabled: false } })
    const sent: { reasoningEffort: string; thinkingEnabled: boolean }[] = []
    await page.route('**/api/chat/message', async (route) => {
      const { reasoningEffort, thinkingEnabled } = route.request().postDataJSON()
      sent.push({ reasoningEffort, thinkingEnabled })
      await route.fulfill({ json: { streamId: 'effort-test' } })
    })
    await page.route('**/api/chat/stream/*', (route) => route.fulfill({ status: 204 }))
    await page.goto(appUrl)
    const panel = page.locator('.pane-tab-panel.is-active').first()
    const knob = panel.locator('.composer-settings-trigger.is-reasoning-knob')
    const send = panel.getByRole('button', { name: '发送消息', exact: true })
    await expect(knob).toHaveAttribute('data-reasoning-effort', 'medium')
    await expect(send).toBeEnabled()
    // Both wheel events arrive before React paints the first step.
    const immediateSaves = await send.evaluate((button) => {
      const api = window.electronAPI!
      const save = api.saveState!
      let writes = 0
      api.saveState = (state) => {
        writes++
        return save(state)
      }
      const dial = button.closest('.pane-tab-panel')!.querySelector('.is-reasoning-knob')!
      for (const deltaY of [-100, -100]) {
        dial.dispatchEvent(new WheelEvent('wheel', { deltaY, bubbles: true, cancelable: true }))
      }
      button.click()
      api.saveState = save
      return writes
    })
    await expect.poll(() => sent.length).toBe(1)
    expect({ sent, immediateSaves }).toEqual({
      sent: [{ reasoningEffort: 'xhigh', thinkingEnabled: true }],
      immediateSaves: 0,
    })
    await expect(knob).toHaveAttribute('data-reasoning-effort', 'xhigh')
  })

  test(`model-specific reasoning preferences persist across reloads in ${theme} theme`, async ({ page }) => {
    await installMockApis(page, theme)
    await page.goto(appUrl)

    const activePanePanel = page.locator('.pane-tab-panel.is-active')
    const modelSelect = activePanePanel.locator('.model-select').first()
    const settingsTrigger = activePanePanel.locator('.composer-settings-trigger').first()
    const reasoningSelect = page.locator('.composer-settings-menu .reasoning-select').first()
    const activeTab = page.locator('.pane-tab.is-active').first()

    await modelSelect.waitFor()
    await expect(activeTab).toHaveAttribute('draggable', 'true')
    await expect(page.locator('.card-drag-handle')).toHaveCount(0)

    await settingsTrigger.click()
    await expect(reasoningSelect).toHaveValue('medium')

    await reasoningSelect.selectOption('high')
    await expect(reasoningSelect).toHaveValue('high')

    await page.waitForTimeout(550)

    await selectModel(page, modelSelect, 'Opus 5.5')
    await settingsTrigger.click()
    await expect(reasoningSelect).toHaveValue('max')

    await reasoningSelect.selectOption('low')
    await expect(reasoningSelect).toHaveValue('low')

    await page.waitForTimeout(550)

    await selectModel(page, modelSelect, 'GPT-6 Luna')
    await settingsTrigger.click()
    await expect(reasoningSelect).toHaveValue('high')

    await selectModel(page, modelSelect, 'Opus 5.5')
    await settingsTrigger.click()
    await expect(reasoningSelect).toHaveValue('low')

    await page.reload()

    await expect(modelSelect).toHaveText('Opus 5.5')
    await settingsTrigger.click()
    await expect(reasoningSelect).toHaveValue('low')

    await selectModel(page, modelSelect, 'GPT-6 Luna')
    await settingsTrigger.click()
    await expect(reasoningSelect).toHaveValue('high')
  })

  test(`composer settings trigger becomes a reasoning knob adjustable by wheel in ${theme} theme`, async ({ page }) => {
    await installMockApis(page, theme)
    await page.goto(appUrl)

    const knob = page.locator('.pane-tab-panel.is-active .composer-settings-trigger.is-reasoning-knob').first()
    const flash = page.locator('.pane-tab-panel.is-active .composer-reasoning-flash')
    await expect(knob).toHaveAttribute('data-reasoning-effort', 'medium')
    // 档位直接写成圈内缩写（中 = M），不再靠数细刻度也不用心算序号；第几档留在 title / 气泡里。
    await expect(knob.locator('.knob-level')).toHaveText('M')
    await expect(knob.locator('.knob-fill')).toHaveCount(1)
    await expect(knob).toHaveAttribute('title', /中（第 2\/5 档）/)

    await knob.hover()
    await page.mouse.wheel(0, -100)
    await expect(knob).toHaveAttribute('data-reasoning-effort', 'high')
    await expect(knob.locator('.knob-level')).toHaveText('H')
    // 滚一格就在旋钮上方报出档位名，数字和名字当场对上。
    await expect(flash).toHaveText('高 · 3/5')
    await page.mouse.wheel(0, -100)
    await page.mouse.wheel(0, -100)
    await page.mouse.wheel(0, -100)
    // 到顶停住不回绕，气泡照样报「已在最高」。
    await expect(knob).toHaveAttribute('data-reasoning-effort', 'max')
    await expect(knob.locator('.knob-level')).toHaveText('MX')
    await expect(flash).toHaveText('最高 · 5/5')
    await page.mouse.wheel(0, 100)
    await expect(knob).toHaveAttribute('data-reasoning-effort', 'xhigh')
    await expect(knob.locator('.knob-level')).toHaveText('XH')
    // 气泡是一次性的，过一会自己消失，不常驻占地方。
    await expect(flash).toHaveCount(0, { timeout: 3_000 })

    await knob.click()
    await expect(page.locator('.composer-settings-menu .reasoning-select').first()).toHaveValue('xhigh')
    await page.keyboard.press('Escape')
    // 关菜单不会补播旧气泡。
    await expect(flash).toHaveCount(0)
    await expect(knob).toHaveScreenshot(`reasoning-knob-${theme}.png`)
  })

  test(`reasoning knob keeps auto off the dial in ${theme} theme`, async ({ page }) => {
    await installMockApis(page, theme, {
      cardOverrides: { provider: 'claude', model: 'claude-opus-5-5', reasoningEffort: 'auto' },
    })
    await page.goto(appUrl)

    const knob = page.locator('.pane-tab-panel.is-active .composer-settings-trigger.is-reasoning-knob').first()
    await expect(knob).toHaveAttribute('data-reasoning-effort', 'auto')
    // 自动 = 跟随 CLI 默认，不占刻度：弧全空，圈内显示 A 而不是数字。
    await expect(knob.locator('.knob-fill')).toHaveCount(0)
    await expect(knob.locator('.knob-auto')).toHaveText('A')
    await expect(knob).toHaveScreenshot(`reasoning-knob-auto-${theme}.png`)

    await knob.hover()
    await page.mouse.wheel(0, 100)
    await expect(knob).toHaveAttribute('data-reasoning-effort', 'medium')
    // Claude 与 Codex 同一档同一缩写：中 = M。
    await expect(knob.locator('.knob-level')).toHaveText('M')
    await page.mouse.wheel(0, 100)
    await expect(knob).toHaveAttribute('data-reasoning-effort', 'low')
    // 从「低」继续往下滚停在「低」，不会滚进「自动」（那反而想得更多）。
    await page.mouse.wheel(0, 100)
    await expect(knob).toHaveAttribute('data-reasoning-effort', 'low')
    await expect(knob.locator('.knob-auto')).toHaveCount(0)
    await expect(knob.locator('.knob-level')).toHaveText('L')
    // 2026-11-11 起 Ultracode 改为独立勾选项，不再占刻度：Claude 刻度 = low…max 共 5 档。
    await expect(page.locator('.pane-tab-panel.is-active .composer-reasoning-flash')).toHaveText('低 · 1/5')
  })

  test(`composer secondary settings stay openable while streaming in ${theme} theme`, async ({ page }) => {
    await installMockApis(page, theme, {
      cardOverrides: {
        status: 'streaming',
        messages: [
          {
            id: 'msg-1',
            role: 'assistant',
            content: 'Still answering',
            createdAt: new Date().toISOString(),
          },
        ],
      },
    })
    await page.goto(appUrl)

    const settingsTrigger = page.locator('.pane-tab-panel.is-active .composer-settings-trigger').first()
    const settingsMenu = page.locator('.composer-settings-menu').first()

    await expect(settingsTrigger).toBeEnabled()
    await settingsTrigger.click()
    await expect(settingsMenu).toBeVisible()
  })
}

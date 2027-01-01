import { expect, test, type Page } from '@playwright/test'
import { installMockElectronBridge } from './electron-bridge.ts'
import { revealSettingsItem } from './settings-panel-helpers.ts'
import { appUrl } from './playwright-app-url.ts'

const routingTabPattern = /\u8def\u7531|\u63a5\u53e3|Routing/
const settingsTabPattern = /\u8bbe\u7f6e|Settings/
const routingProvidersTabPattern = /\u670d\u52a1\u5546|\u63a5\u53e3\u914d\u7f6e|Providers/
const routingProxyTabPattern = /\u81ea\u52a8\u7eed\u4f20|\u65ad\u7ebf\u7eed\u4f20|Auto-retry/
const importDefaultPattern = /\u5bfc\u5165\u9ed8\u8ba4\u6570\u636e\u5e93|Import default db/
const importTooLargePattern =
  /\u6240\u9009 cc-switch \u5bfc\u51fa\u6587\u4ef6\u592a\u5927|That cc-switch export is too large to upload\./
const lightThemePattern = /\u6d45\u8272|Light/
const installMissingToolsPattern = /\u4e00\u952e\u5b89\u88c5\u7f3a\u5931\u73af\u5883|\u5b89\u88c5\u7f3a\u5931\u5de5\u5177|Install missing tools/

const createOnboardingStatus = (
  availability: Partial<Record<'git' | 'node' | 'claude' | 'codex', boolean>> = {},
) => {
  const checks = [
    { id: 'git' as const, label: 'Git', available: availability.git ?? true },
    { id: 'node' as const, label: 'Node.js', available: availability.node ?? true },
    { id: 'claude' as const, label: 'Claude CLI', available: availability.claude ?? true },
    { id: 'codex' as const, label: 'Codex CLI', available: availability.codex ?? true },
  ]

  return {
    environment: {
      ready: checks.every((check) => check.available),
      checks,
    },
    ccSwitch: {
      available: false,
    },
  }
}

const createState = () => ({
  version: 1 as const,
  settings: {
    language: 'zh-CN' as const,
    theme: 'dark' as const,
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
  columns: [],
})

const mockBaseApis = async (page: Page, initialState = createState()) => {
  await installMockElectronBridge(page)

  let state = initialState

  await page.route('**/api/state', async (route) => {
    if (route.request().method() === 'GET') {
      await route.fulfill({ json: state })
      return
    }

    if (route.request().method() === 'PUT') {
      state = JSON.parse(route.request().postData() ?? '{}')
      await route.fulfill({ json: state })
      return
    }

    await route.fallback()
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
    await route.fulfill({
      json: {
        state: 'idle',
        logs: [],
      },
    })
  })
}

const openRoutingPanel = async (page: Page) => {
  await page.goto(appUrl)
  await page.getByRole('tab', { name: routingTabPattern }).click()
  await expect(page.locator('#app-panel-routing')).toBeVisible()
}

const readProviderSectionRect = async (page: Page, index: number) => {
  const rect = await page.locator('#app-panel-routing .switch-provider-section').nth(index).boundingBox()

  if (!rect) {
    throw new Error(`Provider section ${index} is not visible`)
  }

  return rect
}

const readRgb = (value: string) => {
  const match = value.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)/)
  const srgbMatch = value.match(/color\(srgb\s+([0-9.]+)\s+([0-9.]+)\s+([0-9.]+)/)

  if (match) {
    return match.slice(1, 4).map(Number)
  }

  if (srgbMatch) {
    return srgbMatch.slice(1, 4).map((channel) => Math.round(Number(channel) * 255))
  }

  throw new Error(`Could not parse RGB value: ${value}`)
}

const readComputedValue = async (page: Page, selector: string, property: string) =>
  page.locator(selector).first().evaluate((node, cssProperty) => getComputedStyle(node).getPropertyValue(cssProperty), property)

const readComputedRgb = async (page: Page, selector: string, property: string) =>
  readRgb(await readComputedValue(page, selector, property))

const maxChannel = (value: number[]) => Math.max(...value)
const isBlueTint = ([red, green, blue]: number[]) => blue > red && blue > green

const createStateWithProfiles = () => {
  const state = createState()

  state.settings.providerProfiles.claude = {
    activeProfileId: 'claude-profile-1',
    profiles: [
      {
        id: 'claude-profile-1',
        name: 'Claude Proxy',
        apiKey: 'sk-claude',
        baseUrl: 'https://api.anthropic.example',
      },
    ],
  }

  state.settings.providerProfiles.codex = {
    activeProfileId: 'codex-profile-1',
    profiles: [
      {
        id: 'codex-profile-1',
        name: 'Codex Proxy',
        apiKey: 'sk-codex',
        baseUrl: 'https://api.openai.example/v1',
      },
    ],
  }

  return state
}

test('keeps Claude, Codex and Gemini in three columns on desktop and one column on narrow screens', async ({
  page,
}) => {
  await mockBaseApis(page)

  await page.setViewportSize({ width: 1280, height: 900 })
  await openRoutingPanel(page)

  // 设置页「连接账号」也复用这些 provider 卡（隐藏着），所以要圈在接口页里数。
  // 2026-12-05 起三家并排三列（用户：三种接口就排三列）。
  await expect(page.locator('#app-panel-routing .switch-provider-section')).toHaveCount(3)

  const desktopClaudeRect = await readProviderSectionRect(page, 0)
  const desktopCodexRect = await readProviderSectionRect(page, 1)
  const desktopGeminiRect = await readProviderSectionRect(page, 2)

  expect(Math.abs(desktopClaudeRect.y - desktopCodexRect.y)).toBeLessThan(12)
  expect(Math.abs(desktopGeminiRect.y - desktopClaudeRect.y)).toBeLessThan(12)
  expect(desktopCodexRect.x).toBeGreaterThan(desktopClaudeRect.x + 160)
  expect(desktopGeminiRect.x).toBeGreaterThan(desktopCodexRect.x + 160)

  await page.setViewportSize({ width: 640, height: 900 })

  const mobileClaudeRect = await readProviderSectionRect(page, 0)
  const mobileCodexRect = await readProviderSectionRect(page, 1)

  expect(Math.abs(mobileClaudeRect.x - mobileCodexRect.x)).toBeLessThan(12)
  expect(mobileCodexRect.y).toBeGreaterThan(mobileClaudeRect.y + mobileClaudeRect.height + 8)
})

test('keeps routing surfaces readable in dark and light themes', async ({ page }) => {
  await mockBaseApis(page)
  await page.setViewportSize({ width: 1280, height: 900 })

  await openRoutingPanel(page)
  const routingSubTabs = page.locator('#app-panel-routing .routing-sub-tab')
  const providersSubTab = routingSubTabs.first()
  const proxySubTab = routingSubTabs.nth(1)

  const darkEmptyBackground = await readComputedRgb(page, '.provider-profile-empty', 'background-color')
  const draftAddButtons = page.locator('#app-panel-routing .provider-profile-card.is-draft .btn-primary')

  await expect(draftAddButtons).toHaveCount(3)
  await expect(draftAddButtons.first()).toBeDisabled()
  await expect(draftAddButtons.nth(1)).toBeDisabled()
  await expect(draftAddButtons.nth(2)).toBeDisabled()

  await proxySubTab.click()
  // 「失败后自动重试」默认开启；关掉后应当只影响这张卡的兜底续传，不回弹。
  const fallbackRetryRow = page.locator('#app-panel-routing .settings-toggle-row').filter({
    has: page.getByText('失败后自动重试'),
  })
  const fallbackRetryToggle = fallbackRetryRow.locator('input[type="checkbox"]')
  await expect(fallbackRetryToggle).toBeChecked()
  await fallbackRetryRow.locator('label.toggle-switch').click()
  await expect(fallbackRetryToggle).not.toBeChecked()

  const darkActiveToggleBackground = await readComputedRgb(
    page,
    '.proxy-stats-filter .theme-chip.is-active',
    'background-color',
  )

  expect(maxChannel(darkEmptyBackground)).toBeLessThan(80)
  expect(isBlueTint(darkActiveToggleBackground)).toBeTruthy()

  await page.getByRole('tab', { name: settingsTabPattern }).click()
  await page.getByRole('button', { name: lightThemePattern }).click()
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light')

  await page.getByRole('tab', { name: routingTabPattern }).click()
  await expect(page.locator('#app-panel-routing')).toBeVisible()
  await expect(routingSubTabs).toHaveCount(3) // 3 = Providers / Auto-retry / Smart compare
  await providersSubTab.click()

  const lightEmptyBackground = await readComputedRgb(page, '.provider-profile-empty', 'background-color')

  await proxySubTab.click()
  const lightActiveToggleBackground = await readComputedRgb(
    page,
    '.proxy-stats-filter .theme-chip.is-active',
    'background-color',
  )

  expect(maxChannel(lightEmptyBackground)).toBeGreaterThan(180)
  expect(isBlueTint(lightActiveToggleBackground)).toBeTruthy()

  await providersSubTab.click()
  await expect(draftAddButtons.first()).toBeDisabled()
  await expect(draftAddButtons.nth(1)).toBeDisabled()
  await expect(draftAddButtons.nth(2)).toBeDisabled()
})

test('keeps provider profile name fields inline on desktop and stacked on narrow screens in both themes', async ({
  page,
}) => {
  await mockBaseApis(page, createStateWithProfiles())
  await page.setViewportSize({ width: 1280, height: 900 })

  await openRoutingPanel(page)

  const nameField = page.locator('.switch-provider-section').first().locator('.provider-profile-card').first().locator('.settings-field').first()
  const nameLabel = nameField.locator('span').first()
  const nameInput = nameField.locator('input')

  const expectInline = async () => {
    const [labelBox, inputBox] = await Promise.all([nameLabel.boundingBox(), nameInput.boundingBox()])

    if (!labelBox || !inputBox) {
      throw new Error('Expected the profile name field to be visible')
    }

    // 三列紧凑布局里标签和输入框间距收到 0.5rem。
    expect(inputBox.x).toBeGreaterThan(labelBox.x + labelBox.width + 4)
    expect(Math.abs(inputBox.y + inputBox.height / 2 - (labelBox.y + labelBox.height / 2))).toBeLessThan(18)
    expect(inputBox.width).toBeGreaterThan(labelBox.width * 2)
  }

  const expectStacked = async () => {
    const [labelBox, inputBox] = await Promise.all([nameLabel.boundingBox(), nameInput.boundingBox()])

    if (!labelBox || !inputBox) {
      throw new Error('Expected the profile name field to be visible')
    }

    expect(inputBox.y).toBeGreaterThan(labelBox.y + labelBox.height + 8)
    expect(Math.abs(inputBox.x - labelBox.x)).toBeLessThan(8)
  }

  await expectInline()

  await page.getByRole('tab', { name: settingsTabPattern }).click()
  await page.getByRole('button', { name: lightThemePattern }).click()
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light')

  await page.getByRole('tab', { name: routingTabPattern }).click()
  await expect(page.locator('#app-panel-routing')).toBeVisible()
  await expectInline()

  await page.setViewportSize({ width: 640, height: 900 })
  await expectStacked()
})

test('official accounts connect only after consent, survive retry and reuse local logins', async ({ page }) => {
  await mockBaseApis(page)
  await page.setViewportSize({ width: 1280, height: 900 })
  await openRoutingPanel(page)
  await page.evaluate(() => {
    const api = window.electronAPI!
    let state: 'idle' | 'running' | 'success' = 'idle'
    api.providerLoginStatus = async provider => {
      const signed = provider === 'gemini' || state === 'success'
      return {
        login: { provider, loggedIn: signed, supported: true, mode: signed ? 'oauth' : 'none', message: '', checkedAt: '' },
        run: { state: provider === 'claude' ? state : 'idle', startedAt: 'current' },
      }
    }
    api.startProviderLogin = async () => {
      state = 'running'
      return { state, startedAt: 'current' }
    }
    api.cancelProviderLogin = async () => {
      state = 'idle'
      return { state }
    }
    window.addEventListener('authorize', () => { state = 'success' })
  })
  await page.locator('#app-tab-settings').click()
  await page.locator('#app-tab-routing').click()
  const claude = page.locator('#app-panel-routing [data-login-provider="claude"]')
  const card = page.locator('.switch-provider-section').first().locator('.provider-profile-card.is-active')
  await claude.getByRole('button', { name: '用 Claude 登录' }).click({ timeout: 5000 })
  await claude.getByRole('button', { name: '取消' }).click()
  await expect(card).toHaveCount(0)
  await claude.getByRole('button', { name: '用 Claude 登录' }).click()
  await expect(claude).toContainText('浏览器')
  await expect(card).toHaveCount(0)
  await page.evaluate(() => window.dispatchEvent(new Event('authorize')))
  await expect(card).toHaveCount(1)
  await expect(card.locator('input[type="password"]')).toHaveCount(0)
  await page.locator('[data-login-provider="gemini"]').getByRole('button', { name: '启用账号' }).click()
  await expect(page.locator('.switch-provider-section').last().locator('.provider-profile-card.is-active')).toHaveCount(1)
})

test('a clean CLI exit with no account must not switch routing', async ({ page }) => {
  await mockBaseApis(page)
  await openRoutingPanel(page)
  await page.evaluate(() => {
    const api = window.electronAPI!
    let started = false
    api.providerLoginStatus = async provider => ({
      login: { provider, loggedIn: false, supported: true, mode: 'none', message: '', checkedAt: '' },
      run: { state: started ? 'success' : 'idle', startedAt: 'empty' },
    })
    api.startProviderLogin = async () => {
      started = true
      return { state: 'running', startedAt: 'empty' }
    }
  })
  const codex = page.locator('#app-panel-routing [data-login-provider="codex"]')
  await codex.getByRole('button', { name: '用 ChatGPT 登录' }).click()
  await expect(codex.getByRole('alert')).toBeVisible()
  await expect(page.locator('.switch-provider-section .provider-profile-card.is-active')).toHaveCount(0)
})

test('a missing CLI links directly to environment setup without changing profiles', async ({ page }) => {
  await mockBaseApis(page, createStateWithProfiles())
  await page.route('**/api/onboarding/status', route =>
    route.fulfill({ json: createOnboardingStatus({ claude: false }) }))
  await openRoutingPanel(page)
  await page.evaluate(() => {
    const api = window.electronAPI!
    api.startProviderLogin = async provider => {
      const run = { state: 'error', reason: 'missing' } as const
      api.providerLoginStatus = async () => ({
        login: { provider, loggedIn: false, mode: 'none', supported: true, message: '', checkedAt: '' }, run,
      })
      return run
    }
  })
  const claude = page.locator('#app-panel-routing [data-login-provider="claude"]')
  await claude.getByRole('button', { name: '用 Claude 登录' }).click()
  await expect(claude.getByRole('alert')).toContainText('安装')
  await expect(page.locator('[data-provider-profile-card="claude-profile-1"]')).toHaveClass(/is-active/)
  await claude.getByRole('button', { name: '去设置' }).click({ timeout: 4000 })
  await expect(page.locator('#settings-item-environment').getByRole('button', { name: installMissingToolsPattern })).toBeVisible()
})

test('adding a profile keeps the current active profile when one is already in use', async ({ page }) => {
  await mockBaseApis(page, createStateWithProfiles())
  await openRoutingPanel(page)
  const section = page.locator('#app-panel-routing .switch-provider-section').first()
  await section.locator('.is-draft input[type=password]').fill('sk-new-test')
  await section.locator('.is-draft .btn-primary').click()
  await expect(section.locator('[data-provider-profile-card="claude-profile-1"]')).toHaveClass(/is-active/)
  await expect(section.locator('.provider-profile-card.is-active input[type=password]')).toHaveValue('sk-claude')
  await expect(section.locator('.provider-profile-card.is-active')).toHaveCount(1)
})

test('adding the first profile activates it when no profile is in use', async ({ page }) => {
  await mockBaseApis(page)
  await openRoutingPanel(page)
  const section = page.locator('#app-panel-routing .switch-provider-section').first()
  await section.locator('.is-draft input[type=password]').fill('sk-first-test')
  await section.locator('.is-draft .btn-primary').click()
  await expect(section.locator('.provider-profile-card.is-active input[type=password]')).toHaveValue('sk-first-test')
})

test('changing profile during browser consent takes precedence over auto activation', async ({ page }) => {
  await mockBaseApis(page, createStateWithProfiles())
  await openRoutingPanel(page)
  await page.evaluate(() => {
    const api = window.electronAPI!
    let done = false
    api.startProviderLogin = async provider => {
      api.providerLoginStatus = async other => ({
        login: { provider: other, loggedIn: done, mode: done ? 'oauth' : 'none', supported: true, message: '', checkedAt: '' },
        run: { state: other !== provider ? 'idle' : done ? 'success' : 'running', startedAt: 'test' },
      })
      return { state: 'running', startedAt: 'test' }
    }
    window.addEventListener('authorize', () => { done = true })
  })
  const claude = page.locator('#app-panel-routing [data-login-provider="claude"]')
  await claude.getByRole('button', { name: '用 Claude 登录' }).click()
  await expect(claude.getByRole('button', { name: '取消' })).toBeVisible()
  const section = page.locator('.switch-provider-section').first()
  await section.locator('.is-draft input[type=password]').fill('sk-new-test')
  await section.locator('.is-draft .btn-primary').click()
  // 新加接口不会自动启用（见上一条），这里显式切到新接口，模拟用户在授权期间改选。
  await section.getByRole('button', { name: '启用', exact: true }).click()
  await expect(section.locator('.provider-profile-card.is-active input[type=password]')).toHaveValue('sk-new-test')
  await page.evaluate(() => window.dispatchEvent(new Event('authorize')))
  await expect(claude.getByRole('button', { name: '启用账号' })).toBeVisible()
  await expect(section.locator('.provider-profile-card.is-active input[type=password]')).toHaveValue('sk-new-test')
})

test('shows localized routing copy when the app language is zh-CN', async ({ page }) => {
  await mockBaseApis(page)

  await openRoutingPanel(page)

  const routingPanel = page.locator('#app-panel-routing')

  await expect(routingPanel).toContainText(/\u670d\u52a1\u5546|\u63a5\u53e3\u914d\u7f6e/)
  await expect(routingPanel).toContainText(/\u4ece cc-switch \u5bfc\u5165/)
  await expect(routingPanel).toContainText(/\u81ea\u52a8\u7eed\u4f20|\u65ad\u7ebf\u7eed\u4f20/)
  await expect(routingPanel).toContainText(/\u542f\u7528|\u0043\u004c\u0049 \u8def\u7531/)
})

test('hides the missing install action but keeps CLI updates available when the environment is ready', async ({ page }) => {
  await mockBaseApis(page)

  let onboardingStatusRequests = 0

  await page.route('**/api/onboarding/status', async (route) => {
    onboardingStatusRequests += 1
    await route.fulfill({
      json: createOnboardingStatus(),
    })
  })

  await page.goto(appUrl)
  await page.getByRole('tab', { name: settingsTabPattern }).click()
  await expect(page.locator('#app-panel-settings')).toBeVisible()
  await expect.poll(() => onboardingStatusRequests).toBeGreaterThan(0)
  await revealSettingsItem(page, 'environment')
  await expect(page.locator('.setup-missing-list')).toHaveCount(0)
  await expect(page.locator('#app-panel-settings').getByRole('button', { name: installMissingToolsPattern })).toHaveCount(0)
  await expect(page.locator('#app-panel-settings').getByRole('button', { name: /更新 CLI|Update CLI/ })).toBeVisible()
})

test('waits for onboarding detection before showing the setup panel', async ({ page }) => {
  await mockBaseApis(page)

  let releaseOnboardingStatus: (() => void) | null = null
  const onboardingStatusReady = new Promise<void>((resolve) => {
    releaseOnboardingStatus = resolve
  })

  await page.route('**/api/onboarding/status', async (route) => {
    await onboardingStatusReady
    await route.fulfill({
      json: createOnboardingStatus({
        git: false,
        codex: false,
      }),
    })
  })

  await page.goto(appUrl)
  await page.getByRole('tab', { name: settingsTabPattern }).click()
  await expect(page.locator('#app-panel-settings')).toBeVisible()
  // 「环境设置」项要等检测结果才出现；先把它所在的「账号与连接 → 高级设置」展开着等。
  await revealSettingsItem(page, 'cli-compat')
  await expect(page.locator('.setup-missing-list')).toHaveCount(0)

  releaseOnboardingStatus?.()

  await expect(page.locator('.setup-missing-list')).toHaveCount(1)
})

test('lists only missing tools in the setup panel and keeps a single install button', async ({ page }) => {
  await mockBaseApis(page)

  await page.route('**/api/onboarding/status', async (route) => {
    await route.fulfill({
      json: createOnboardingStatus({
        git: false,
        codex: false,
      }),
    })
  })

  await page.goto(appUrl)
  await page.getByRole('tab', { name: settingsTabPattern }).click()

  const settingsPanel = page.locator('#app-panel-settings')
  const missingList = settingsPanel.locator('.setup-missing-list')

  await revealSettingsItem(page, 'environment')
  await expect(missingList).toHaveCount(1)
  await expect(missingList).toContainText('Git')
  await expect(missingList).toContainText('Codex CLI')
  await expect(missingList).not.toContainText('Node.js')
  await expect(missingList).not.toContainText('Claude CLI')
  await expect(settingsPanel.getByRole('button', { name: installMissingToolsPattern })).toHaveCount(1)
})

test('CLI update form defaults to latest and can target a specific CLI version', async ({ page }) => {
  await mockBaseApis(page)

  let setupRequest: unknown = null

  await page.route('**/api/onboarding/status', async (route) => {
    await route.fulfill({
      json: createOnboardingStatus(),
    })
  })

  await page.route('**/api/cli-compat/status', async (route) => {
    await route.fulfill({
      json: {
        entries: [
          {
            provider: 'claude',
            compatibleVersion: '2.1.322',
            minCompatibleVersion: '2.1.290',
            installed: false,
            active: false,
            activeVersion: null,
            systemVersion: '2.1.322',
            task: null,
          },
          {
            provider: 'codex',
            compatibleVersion: '0.158.0',
            minCompatibleVersion: '0.156.1',
            installed: false,
            active: false,
            activeVersion: null,
            systemVersion: '0.158.0',
            task: null,
          },
          {
            provider: 'gemini',
            compatibleVersion: '0.72.0',
            minCompatibleVersion: '0.24.0',
            installed: false,
            active: false,
            activeVersion: null,
            systemVersion: '0.24.5',
            task: null,
          },
        ],
      },
    })
  })

  await page.route('**/api/setup/run', async (route) => {
    setupRequest = JSON.parse(route.request().postData() || '{}')
    await route.fulfill({
      status: 202,
      json: {
        state: 'success',
        logs: [],
      },
    })
  })

  await page.goto(appUrl)
  await page.getByRole('tab', { name: settingsTabPattern }).click()

  const settingsPanel = page.locator('#app-panel-settings')
  await revealSettingsItem(page, 'environment')
  await settingsPanel.locator('#cli-update-target').selectOption('codex')
  await settingsPanel.locator('#cli-update-version').fill('0.23.4')
  await settingsPanel.getByRole('button', { name: /更新 CLI|Update CLI/ }).click()

  await expect.poll(() => setupRequest).toEqual({
    mode: 'update-cli',
    cli: 'codex',
    version: '0.23.4',
  })

  setupRequest = null
  await settingsPanel.locator('#cli-update-target').selectOption('all')
  await settingsPanel.locator('#cli-update-version').fill('')
  await expect(settingsPanel.getByRole('button', { name: /更新 CLI|Update CLI/ })).toBeEnabled()
  await settingsPanel.getByRole('button', { name: /更新 CLI|Update CLI/ }).click()

  await expect.poll(() => setupRequest).toEqual({
    mode: 'update-cli',
    cli: 'all',
    version: 'latest',
  })

  setupRequest = null
  await settingsPanel.locator('#cli-update-target').selectOption('gemini')
  await settingsPanel.getByRole('button', { name: /更新到兼容版本|Install compatible/ }).click()

  await expect.poll(() => setupRequest).toEqual({
    mode: 'update-cli',
    cli: 'gemini',
    version: 'compatible',
  })

  setupRequest = null
  await settingsPanel.locator('#cli-update-target').selectOption('all')
  await settingsPanel.getByRole('button', { name: /更新到兼容版本|Install compatible/ }).click()

  await expect.poll(() => setupRequest).toEqual({
    mode: 'update-cli',
    cli: 'all',
    version: 'compatible',
  })

  await revealSettingsItem(page, 'cli-compat')
  await expect(settingsPanel.locator('.cli-compat-row[data-provider="gemini"]')).toBeVisible()
  await expect(settingsPanel.locator('.cli-compat-row[data-provider="gemini"]')).toContainText('Gemini CLI')
})

test('imports cc-switch profiles and shows a summary notice', async ({ page }) => {
  await mockBaseApis(page)
  await page.route('**/api/routing/import/cc-switch', async (route) => {
    await route.fulfill({
      json: {
        source: '~/.cc-switch/cc-switch.db',
        importedProfiles: [
          {
            sourceId: 'claude-default',
            provider: 'claude',
            name: 'Claude Proxy',
            apiKey: 'sk-claude',
            baseUrl: 'https://claude.example',
            active: true,
          },
          {
            sourceId: 'codex-default',
            provider: 'codex',
            name: 'Codex Proxy',
            apiKey: 'sk-codex',
            baseUrl: 'https://codex.example/v1',
            active: true,
          },
        ],
      },
    })
  })

  await openRoutingPanel(page)
  await page.getByRole('button', { name: importDefaultPattern }).click()

  await expect(page.locator('#app-panel-routing .panel-alert')).toContainText('~/.cc-switch/cc-switch.db')
  await expect(page.locator('#app-panel-routing input[value="Claude Proxy"]')).toBeVisible()
  await expect(page.locator('#app-panel-routing input[value="Codex Proxy"]')).toBeVisible()
})

test('shows a readable message when an uploaded cc-switch export is too large', async ({ page }) => {
  await mockBaseApis(page)
  await page.route('**/api/routing/import/cc-switch', async (route) => {
    await route.fulfill({
      status: 413,
      contentType: 'text/plain',
      body: 'request entity too large',
    })
  })

  await openRoutingPanel(page)
  await page.locator('input[type="file"]').setInputFiles({
    name: 'cc-switch.db',
    mimeType: 'application/octet-stream',
    buffer: Buffer.from('not-a-real-db'),
  })

  await expect(page.locator('#app-panel-routing .panel-alert')).toContainText(importTooLargePattern)
})

test('shows the auto-retry controls on routing instead of settings', async ({ page }) => {
  await mockBaseApis(page)

  await page.goto(appUrl)

  await page.getByRole('tab', { name: settingsTabPattern }).click()
  await expect(page.locator('#app-panel-settings')).toBeVisible()
  await expect(page.locator('#app-panel-settings').getByRole('button', { name: routingProxyTabPattern })).toHaveCount(0)

  await page.getByRole('tab', { name: routingTabPattern }).click()
  await expect(page.locator('#app-panel-routing')).toBeVisible()
  await expect(page.locator('#app-panel-routing').getByRole('button', { name: routingProvidersTabPattern })).toBeVisible()
  await expect(page.locator('#app-panel-routing').getByRole('button', { name: routingProxyTabPattern })).toBeVisible()
  await page.getByRole('button', { name: routingProxyTabPattern }).click()
  await expect(page.locator('#app-panel-routing')).toContainText(/\u542f\u7528|Status/)
  await expect(page.locator('#app-panel-routing')).toContainText(/\u672c\u6b21\u542f\u52a8|This launch/)
})

test('downloads the compatible CLI build and switches to it from the routing panel', async ({ page }) => {
  await mockBaseApis(page)

  const entry = (provider: 'claude' | 'codex', compatibleVersion: string, active: boolean) => ({
    provider,
    compatibleVersion,
    installed: active,
    active,
    activeVersion: active ? compatibleVersion : null,
    systemVersion: '2.1.200',
    task: active ? { status: 'succeeded', message: compatibleVersion } : null,
  })
  let claudeActive = false
  const status = () => ({ entries: [entry('claude', '2.1.280', claudeActive), entry('codex', '0.156.1', false)] })

  await page.route('**/api/cli-compat/status', (route) => route.fulfill({ json: status() }))
  await page.route('**/api/cli-compat/install', async (route) => {
    expect(JSON.parse(route.request().postData() ?? '{}')).toEqual({ provider: 'claude' })
    claudeActive = true
    await route.fulfill({ json: status() })
  })

  await page.setViewportSize({ width: 1280, height: 900 })
  // CLI 兼容版本只在设置「账号与连接」里（09-23 起不再在接口页重复摆一份）。
  await page.goto(appUrl)
  await page.getByRole('tab', { name: settingsTabPattern }).click()
  await revealSettingsItem(page, 'cli-compat')

  const claudeRow = page.locator('.cli-compat-row[data-provider="claude"]')
  await expect(claudeRow).toContainText('v2.1.280')
  await claudeRow.getByRole('button', { name: /下载兼容版并切换/ }).click()
  await expect(claudeRow.getByRole('button', { name: /改用系统 CLI/ })).toBeVisible()
  await expect(claudeRow).toContainText('兼容版 v2.1.280')
  await page.locator('.cli-compat-settings').screenshot({ path: 'test-results/cli-compat-settings.png' })
})

// 2026-12-24：区间内仍可用，但低于推荐版本时要建议对齐推荐版（不再宣称「无需更新」）。
test('shows the verified CLI range and recommends aligning when the system CLI is inside it but older', async ({ page }) => {
  await mockBaseApis(page)
  await page.route('**/api/cli-compat/status', (route) =>
    route.fulfill({
      json: {
        entries: [
          {
            provider: 'claude',
            compatibleVersion: '2.1.284',
            minCompatibleVersion: '2.1.280',
            installed: false,
            active: false,
            activeVersion: null,
            systemVersion: '2.1.280',
            task: null,
          },
          {
            provider: 'codex',
            compatibleVersion: '0.158.0',
            minCompatibleVersion: '0.156.1',
            installed: false,
            active: false,
            activeVersion: null,
            systemVersion: '0.155.0',
            task: null,
          },
        ],
      },
    }),
  )

  await page.setViewportSize({ width: 1280, height: 900 })
  await page.goto(appUrl)
  await page.getByRole('tab', { name: settingsTabPattern }).click()
  await revealSettingsItem(page, 'cli-compat')

  const claudeRow = page.locator('.cli-compat-row[data-provider="claude"]')
  await expect(claudeRow).toContainText('v2.1.280 ~ v2.1.284')
  await expect(claudeRow).toContainText('低于推荐版本')
  await expect(claudeRow.getByRole('button', { name: /下载兼容版并切换/ })).toBeVisible()

  const codexRow = page.locator('.cli-compat-row[data-provider="codex"]')
  await expect(codexRow.getByRole('button', { name: /下载兼容版并切换/ })).toBeVisible()
})

test('each provider section has its own routing toggle', async ({ page }) => {
  await mockBaseApis(page)
  await openRoutingPanel(page)
  const toggles = page.locator('#app-panel-routing .routing-provider-toggle-row .toggle-switch')
  await expect(toggles.first()).toBeVisible()
  expect(await toggles.count()).toBeGreaterThanOrEqual(2)
})

import { expect, test, type Locator, type Page } from '@playwright/test'

import { attachImagesToMessageMeta } from '../shared/chat-attachments.ts'
import {
  createDefaultState,
  createPane,
  createSplit,
  minLineHeightScale,
} from '../shared/default-state.ts'
import {
  BRAINSTORM_TOOL_MODEL,
  FILETREE_TOOL_MODEL,
  GIT_TOOL_MODEL,
  MUSIC_TOOL_MODEL,
  STICKYNOTE_TOOL_MODEL,
  WEATHER_TOOL_MODEL,
} from '../shared/models.ts'
import type { AppState, SetupStatus, SlashCommand } from '../shared/schema.ts'
import { installMockElectronBridge } from './electron-bridge.ts'
import { createPlaywrightState } from './playwright-state.ts'
import { revealSettingsItem, switchSettingsTheme } from './settings-panel-helpers.ts'
import { appUrl } from './playwright-app-url.ts'

// Each case owns its page and mocks. Share the longest file across the explicitly bounded worker pool.
if (process.env.PW_WORKERS) test.describe.configure({ mode: 'parallel' })

for (const theme of ['dark', 'light'] as const) {
  test(`official account connections in ${theme}`, async ({ page }) => {
    const state = createMockState()
    state.settings.theme = theme
    state.settings.language = 'zh-CN'
    await mockAppApis(page, { state })
    await page.setViewportSize({ width: 1280, height: 900 })
    await page.goto(appUrl)
    await page.evaluate(() => {
      window.electronAPI!.providerLoginStatus = async (provider, id) => ({
        login: { provider, supported: true, accountHint: 'me***@example.com', loggedIn: provider === 'codex', mode: provider === 'codex' ? 'chatgpt' : 'none', checkedAt: '', message: '' },
        run: provider === 'gemini' && !id ? { state: 'running', startedAt: 'mock' } : { state: 'idle' },
      })
    })
    await page.locator('#app-tab-routing').click()
    const group = page.locator('.provider-account-group')
    await expect(group).toContainText('已登录 1 个账号')
    await expect(group.getByRole('button', { name: '启用账号' })).toBeVisible()
    await expect(group.getByRole('button', { name: '取消' })).toBeVisible()
    await expect(group.getByRole('button', {name:'添加 Gemini 账号'})).toBeDisabled()
    await expect(group).toHaveScreenshot(`official-accounts-${theme}.png`)
    await page.setViewportSize({ width: 560, height: 840 })
    await expect(group).toHaveScreenshot(`official-accounts-narrow-${theme}.png`)
    await page.locator('#app-tab-ambience').click()
    await page.evaluate(() => {
      window.electronAPI!.providerLoginStatus = async () => { throw Error('offline') }
    })
    await page.locator('#app-tab-routing').click()
    await expect(group.locator('[data-account-group=codex] .account-count')).toHaveText('无法读取登录状态')
    await expect(group.locator('[data-account-group=codex] .account-count')).not.toContainText('已登录')
  })

  test(`Pi optional installation in ${theme}`, async ({page}) => {
    const state = createMockState()
    state.settings.theme = theme
    await mockAppApis(page, {state})
    const entry = {provider:'pi', compatibleVersion:'1.12.0', installed:false, active:false,
      activeVersion:null, systemVersion:null, task:null}
    await page.route('**/api/cli-compat/status',route => route.fulfill({json:{entries:[entry]}}))
    let installs=0
    await page.route('**/api/cli-compat/install',async route => {
      expect(route.request().postDataJSON()).toEqual({provider:'pi'})
      installs++
      await route.fulfill({json:{entries:[{...entry,installed:true,active:true,activeVersion:entry.compatibleVersion}]}})
    })
    await page.setViewportSize({width: theme === 'dark' ? 1280 : 600, height:850})
    await page.goto(appUrl)
    await page.locator('.composer-settings-trigger').first().click()
    const engine = page.locator('.composer-engine-select')
    await expect(engine.locator('option[value="setup"]')).toHaveCount(1)
    await engine.selectOption('setup')
    await expect(page.locator('#settings-item-cli-compat')).toBeInViewport()
    const row = page.locator('.cli-compat-row[data-provider="pi"]')
    await expect(row).toContainText('可选')
    await expect(row).not.toContainText('当前使用')
    await page.mouse.move(1,1)
    await expect(row).toHaveScreenshot(`pi-install-${theme}.png`,{maxDiffPixelRatio:0.002})
    await row.getByRole('button',{name:'安装 Pi'}).click()
    await expect(row).toContainText('兼容版 v1.12.0')
    expect(installs).toBe(1)
  })

  test(`Pi card engine in ${theme}`, async ({ page }) => {
    const state = createMockState()
    state.settings.theme = theme
    await mockAppApis(page, { state })
    await page.route('**/api/cli-compat/status',route => route.fulfill({json:{entries:[{
      provider:'pi', compatibleVersion:'1.12.0', installed:true, active:true, activeVersion:'1.12.0', systemVersion:null, task:null,
    }]}}))
    await page.route('**/api/providers',route => route.fulfill({json:[{provider:'codex', available:false}]}))
    const requests: Record<string, unknown>[] = []
    await page.route('**/api/chat/message', async route => {
      const request = route.request().postDataJSON()
      requests.push(request)
      await route.fulfill({json:{streamId:request.streamId}})
    })
    await page.setViewportSize({width: theme === 'dark' ? 1280 : 560, height: 820})
    await page.goto(appUrl)
    const trigger = page.locator('.composer-settings-trigger').first()
    const menu = page.locator('.composer-settings-menu')
    const engine = menu.getByRole('combobox',{name:'执行引擎'})
    await trigger.click()
    await expect(engine).toHaveValue('native')
    await engine.selectOption('pi-chat')
    await expect(page.locator('.model-select-label').first()).toContainText('Pi')
    await expect(menu.locator('.session-fast-select, .session-reply-select')).toHaveCount(0)
    await engine.selectOption('native')
    await expect(menu.locator('.session-fast-select')).toBeVisible()
    await engine.selectOption('pi')
    await page.mouse.move(1,1)
    await engine.blur()
    await expect(menu).toHaveScreenshot(`pi-engine-${theme}.png`)
    await trigger.click()
    const composer = page.locator('.composer textarea').first()
    await composer.fill('test with Pi')
    await composer.press('Enter')
    await expect.poll(()=>requests.length).toBe(1)
    expect(requests[0]).not.toHaveProperty('replySuggestions')
    expect(requests[0]).toMatchObject({agentEngine:'pi',provider:'codex',prompt:'test with Pi'})
    await trigger.click()
    await expect(engine).toBeDisabled()
  })

  test(`Pi keeps the model identifier visible in a narrow card in ${theme}`, async ({page}) => {
    const state=createMockState()
    state.settings.theme=theme
    const card=Object.values(state.columns[0]!.cards)[0]!
    card.agentEngine='pi-chat'
    card.model='gpt-6.3-astra'
    card.title='Test'
    await mockAppApis(page,{state})
    await page.setViewportSize({width:390,height:800})
    await page.goto(appUrl)
    const label=page.locator('.composer .model-select-label').first()
    await expect(label).toContainText('Astra')
    expect(await label.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
    await page.mouse.move(1,1)
    await expect(page.locator('.composer-input-row').first()).toHaveScreenshot(`pi-composer-${theme}.png`)
  })

  test(`inline chat media in ${theme}`, async ({ page }) => {
    const state = createMockState()
    state.settings.theme = theme
    state.columns[0]!.cards[0]!.messages = [{
      id: 'media', role: 'assistant', createdAt: new Date().toISOString(),
      content: '[提示音](https://media.example/test.wav)\n\n[环境音](sounds/rain.mp3)',
    }]
    let requests = 0
    await page.route('https://media.example/**', route => {
      requests++
      return route.abort()
    })
    await mockAppApis(page, { state })
    await page.setViewportSize({ width: theme === 'dark' ? 390 : 1280, height: 800 })
    await page.goto(appUrl)
    const players = page.locator('audio.message-media')
    await expect(players).toHaveCount(2)
    await page.mouse.move(1, 1)
    await expect(players.first().locator('..')).toHaveScreenshot(`chat-media-${theme}.png`)
    expect(requests).toBe(0)
    await players.first().hover()
    await players.first().focus()
    expect(await players.first().evaluate(el => el.clientWidth <= el.parentElement!.clientWidth)).toBe(true)
  })

  test(`long reply suggestion stays on one line in ${theme}`, async ({ page }) => {
    const state = createMockState()
    state.settings.theme = theme
    state.columns[0]!.cards[0]!.model = 'gpt-6.3-astra'
    const suggestion = '还有哪些船的设计也不够关键，值得一起重做？请列出具体原因。'
    state.columns[0]!.cards[0]!.messages = [{
      id: 'long-reply', role: 'assistant', createdAt: new Date().toISOString(),
      content: `已完成检查。\n<chill-vibe-reply>${suggestion}</chill-vibe-reply>`,
    }]
    await mockAppApis(page, { state })
    await page.setViewportSize({ width: 490, height: 800 })
    await page.goto(appUrl)
    const input = page.locator('textarea[data-composer-card-id]').first()
    await expect(input).toHaveAttribute('placeholder', `Tab · ${suggestion}`)
    await input.focus()
    const emptyHeight = await input.evaluate(el => el.clientHeight)
    await expect(page.locator('.composer-input-row').first()).toHaveScreenshot(`reply-long-${theme}.png`)
    await input.press('Tab')
    await expect(input).toHaveValue(suggestion)
    await expect.poll(() => input.evaluate(el => el.clientHeight)).toBeGreaterThan(emptyHeight)
  })

  test(`reply suggestion in ${theme}`, async ({ page }) => {
    const state = createMockState()
    state.settings.theme = theme
    const card = state.columns[0]!.cards[0]!
    card.messages = [{
      id: 'reply-1', role: 'assistant', createdAt: new Date().toISOString(),
      content: '已完成检查。\n<chill-vibe-reply>再检查一下窄窗口。</chill-vibe-reply>',
    }, { id: 'duration', role: 'system', createdAt: new Date().toISOString(), content: '', meta: { kind: 'run-duration' } }]
    await mockAppApis(page, { state })
    await page.setViewportSize({ width: theme === 'dark' ? 1280 : 600, height: 800 })
    await page.goto(appUrl)
    const input = page.locator('textarea[data-composer-card-id]').first()
    await expect(input).toHaveAttribute('placeholder', /Tab · 再检查/)
    await expect(page.getByText(/chill-vibe-reply/)).toHaveCount(0)
    const trigger = page.locator('.composer-settings-trigger').first()
    await trigger.click()
    const toggle = page.getByRole('combobox', { name: /自动补全|Reply suggestions/ })
    await expect(toggle).toHaveValue('global')
    await expect(toggle.locator('option:checked')).toHaveText(/跟随全局（开）|Global: On/)
    await toggle.selectOption('false')
    await expect(input).toHaveAttribute('placeholder', '')
    await toggle.selectOption('true')
    await expect(input).toHaveAttribute('placeholder', /Tab · 再检查/)
    await toggle.selectOption('global')
    await page.mouse.move(1, 1)
    await expect(page.locator('.composer-settings-menu')).toHaveScreenshot(`reply-menu-${theme}.png`)
    await trigger.click()
    await expect(input).toHaveAttribute('placeholder', /Tab · 再检查/)
    await expect(input).toHaveValue('')
    await input.focus()
    await expect(page.locator('.composer-input-row').first()).toHaveScreenshot(`reply-input-${theme}.png`)
    await input.dispatchEvent('keydown', { key: 'Tab', isComposing: true })
    await expect(input).toHaveValue('')
    await input.press('Tab')
    await expect(input).toHaveValue('再检查一下窄窗口。')
    await input.fill('')
    await expect(input).toHaveAttribute('placeholder', '')
  })

  test(`reply suggestion follows live global changes and sends the effective value in ${theme}`, async ({ page }) => {
    const state = createMockState()
    state.settings.theme = theme
    state.settings.language = 'zh-CN'
    await mockAppApis(page, { state })
    await page.route('**/api/chat/message', route => route.fulfill({ json: { streamId: route.request().postDataJSON().streamId } }))
    await page.goto(appUrl)
    const input = page.locator('textarea[data-composer-card-id]').first()
    await input.focus()
    await page.locator('#app-tab-settings').click()
    await page.getByTestId('settings-search').fill('自动补全')
    const results = page.locator('.settings-search-results')
    const global = results.getByRole('checkbox', { name: '自动补全' })
    await expect(global).toBeChecked()
    await global.uncheck()
    const jump = results.locator('[data-session-setting="reply"]')
    await expect(jump).toContainText('跟随全局（关）')
    await jump.click()
    const select = page.locator('.session-reply-select')
    await expect(select).toBeFocused()
    await expect(select.locator('option:checked')).toHaveText('跟随全局（关）')
    await select.selectOption('true')
    if (theme === 'light') await select.selectOption('global')
    await page.keyboard.press('Escape')
    await input.fill('test')
    const sent = page.waitForRequest('**/api/chat/message')
    await input.press('Enter')
    expect((await sent).postDataJSON().replySuggestions).toBe(theme === 'dark' ? true : undefined)
  })

  test(`session Fast mode in ${theme}`, async ({ page }) => {
    const state = createMockState()
    state.settings.theme = theme
    await mockAppApis(page, { state })
    await page.setViewportSize({ width: theme === 'dark' ? 1280 : 600, height: 800 })
    await page.goto(appUrl)
    await page.locator('.composer-settings-trigger').first().click()
    const fast = page.locator('.session-fast-select')
    await expect(fast).toHaveValue('global')
    await expect(page.locator('.composer-settings-menu')).toHaveScreenshot(`session-fast-${theme}.png`)
    page.once('dialog', dialog => dialog.dismiss())
    await fast.selectOption('true')
    await expect(fast).toHaveValue('global')
    page.once('dialog', dialog => dialog.accept())
    await fast.selectOption('true')
    await expect(fast).toHaveValue('true')
    await fast.selectOption('false')
    await expect(fast).toHaveValue('false')
    await fast.selectOption('global')
    await expect(fast).toHaveValue('global')
  })

  test(`default admin setting in ${theme}`, async ({ page }) => {
    test.slow()
    const state = createMockState()
    state.settings.theme = theme
    state.settings.language = 'zh-CN'
    await mockAppApis(page, { state })
    await page.setViewportSize({ width: 1280, height: 900 })
    await page.goto(appUrl)
    await page.locator('#app-tab-settings').click()
    await revealSettingsItem(page, 'codex-safety')
    const toggle = page.getByRole('checkbox', { name: '默认开启超管模式', exact: true })
    const row = page.locator('.settings-hover-detail').filter({ has: toggle })
    await expect(toggle).not.toBeChecked()
    const hint = row.locator('[role="tooltip"]')
    await expect(hint).toBeHidden()
    await expect(row).toHaveScreenshot(`default-admin-${theme}-off.png`)
    await toggle.check()
    await expect(toggle).toBeChecked()
    await toggle.focus()
    await row.hover()
    await expect(hint).toBeVisible()
    await expect(row).toHaveScreenshot(`default-admin-${theme}-on.png`)
    await page.reload()
    await page.locator('#app-tab-settings').click()
    await revealSettingsItem(page, 'codex-safety')
    await expect(toggle).toBeChecked()
    await page.setViewportSize({ width: 640, height: 720 })
    await expect(toggle).toBeVisible()
    await toggle.uncheck()
    await expect(toggle).not.toBeChecked()
  })
}

const attachmentPreviewSvg = `
  <svg xmlns="http://www.w3.org/2000/svg" width="960" height="640" viewBox="0 0 960 640">
    <rect width="960" height="640" fill="#0f1726" />
    <rect x="72" y="72" width="816" height="496" rx="28" fill="#5ca6ff" opacity="0.22" />
    <rect x="128" y="132" width="704" height="376" rx="24" fill="#f4f8ff" />
    <circle cx="214" cy="220" r="54" fill="#0f1726" opacity="0.18" />
    <rect x="300" y="188" width="378" height="44" rx="12" fill="#0f1726" opacity="0.74" />
    <rect x="300" y="262" width="280" height="28" rx="12" fill="#0f1726" opacity="0.42" />
    <rect x="128" y="544" width="262" height="22" rx="11" fill="#f4f8ff" opacity="0.72" />
  </svg>
`.trim()

const tinyGifBase64 = 'R0lGODlhAQABAPAAAP///wAAACH5BAAAAAAALAAAAAABAAEAAAICRAEAOw=='

const readRgb = (value: string) => {
  const match = value.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)/)
  const srgbMatch = value.match(/color\(srgb\s+([0-9.]+)\s+([0-9.]+)\s+([0-9.]+)/)

  if (match) {
    return match.slice(1, 4).map(Number)
  }

  if (srgbMatch) {
    return srgbMatch.slice(1, 4).map((channel) => Math.round(Number(channel) * 255))
  }

  if (value.includes('oklab(')) {
    const body = value.slice(value.indexOf('oklab(') + 'oklab('.length, value.lastIndexOf(')'))
    const parts = body
      .split('/')[0]
      .trim()
      .split(/\s+/)
      .slice(0, 3)
      .map(Number)

    if (parts.length === 3 && parts.every((part) => Number.isFinite(part))) {
      const [lightness, a, b] = parts
      const lComponent = lightness + 0.3963377774 * a + 0.2158037573 * b
      const mComponent = lightness - 0.1055613458 * a - 0.0638541728 * b
      const sComponent = lightness - 0.0894841775 * a - 1.291485548 * b

      const linearRed =
        4.0767416621 * lComponent ** 3 - 3.3077115913 * mComponent ** 3 + 0.2309699292 * sComponent ** 3
      const linearGreen =
        -1.2684380046 * lComponent ** 3 + 2.6097574011 * mComponent ** 3 - 0.3413193965 * sComponent ** 3
      const linearBlue =
        -0.0041960863 * lComponent ** 3 - 0.7034186147 * mComponent ** 3 + 1.707614701 * sComponent ** 3

      const toSrgb = (channel: number) => {
        const clamped = Math.min(Math.max(channel, 0), 1)

        if (clamped <= 0.0031308) {
          return Math.round(clamped * 12.92 * 255)
        }

        return Math.round((1.055 * clamped ** (1 / 2.4) - 0.055) * 255)
      }

      return [toSrgb(linearRed), toSrgb(linearGreen), toSrgb(linearBlue)]
    }
  }

  throw new Error(`Could not parse RGB value: ${value}`)
}

const maxChannel = (value: number[]) => Math.max(...value)

const isBlueTint = ([red, green, blue]: number[]) => blue > red && blue > green
const lacksGreenCast = ([, green, blue]: number[]) => blue >= green
const isTransparentColor = (value: string) => {
  const trimmed = value.trim()

  if (trimmed === 'transparent') {
    return true
  }

  if (/rgba?\(\s*\d+(?:\.\d+)?(?:\s*,\s*\d+(?:\.\d+)?){2}\s*,\s*0(?:\.0+)?\s*\)/.test(trimmed)) {
    return true
  }

  const slashAlphaMatch = trimmed.match(/\/\s*([0-9.]+)\s*\)$/)
  return slashAlphaMatch ? Number(slashAlphaMatch[1]) === 0 : false
}

const readComputedValue = async (locator: Locator, property: string) =>
  locator.evaluate((node, cssProperty) => getComputedStyle(node).getPropertyValue(cssProperty), property)

const readComputedRgb = async (locator: Locator, property: string) =>
  readRgb(await readComputedValue(locator, property))

const readRect = async (locator: Locator) =>
  locator.evaluate((node) => {
    const rect = node.getBoundingClientRect()

    return {
      left: rect.left,
      right: rect.right,
      top: rect.top,
      bottom: rect.bottom,
      width: rect.width,
      height: rect.height,
    }
  })

const pasteImageIntoTextarea = async (textarea: Locator) => {
  await textarea.evaluate((node, base64) => {
    const binary = window.atob(base64)
    const bytes = Uint8Array.from(binary, (char) => char.charCodeAt(0))
    const file = new File([bytes], 'pasted-image.gif', { type: 'image/gif' })
    const dataTransfer = new DataTransfer()
    const event = new Event('paste', { bubbles: true, cancelable: true })

    dataTransfer.items.add(file)
    Object.defineProperty(event, 'clipboardData', {
      configurable: true,
      value: dataTransfer,
    })

    node.dispatchEvent(event)
  }, tinyGifBase64)
}

const pasteLargeImageIntoTextarea = async (textarea: Locator) => {
  await textarea.evaluate(async (node) => {
    const canvas = document.createElement('canvas')
    canvas.width = 640
    canvas.height = 360
    const context = canvas.getContext('2d')
    if (!context) throw new Error('Canvas is unavailable')

    const gradient = context.createLinearGradient(0, 0, canvas.width, canvas.height)
    gradient.addColorStop(0, '#7cc7ff')
    gradient.addColorStop(1, '#1d4ed8')
    context.fillStyle = gradient
    context.fillRect(0, 0, canvas.width, canvas.height)
    context.fillStyle = 'rgba(255, 255, 255, 0.92)'
    context.fillRect(54, 52, 252, 72)
    context.fillRect(54, 148, 492, 34)
    context.fillRect(54, 206, 390, 34)

    const blob = await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob((result) => {
        if (result) {
          resolve(result)
        } else {
          reject(new Error('Unable to create image blob'))
        }
      }, 'image/png')
    })
    const file = new File([blob], 'wide-preview.png', { type: 'image/png' })
    const dataTransfer = new DataTransfer()
    const event = new Event('paste', { bubbles: true, cancelable: true })

    dataTransfer.items.add(file)
    Object.defineProperty(event, 'clipboardData', {
      configurable: true,
      value: dataTransfer,
    })

    node.dispatchEvent(event)
  })
}

const expectChildToFitWithinParent = async (parent: Locator, child: Locator, label: string) => {
  const [parentRect, childRect] = await Promise.all([readRect(parent), readRect(child)])

  expect(
    childRect.top >= parentRect.top - 1,
    `${label} overflowed above its parent. parent=${JSON.stringify(parentRect)} child=${JSON.stringify(childRect)}`,
  ).toBeTruthy()
  expect(
    childRect.bottom <= parentRect.bottom + 1,
    `${label} overflowed below its parent. parent=${JSON.stringify(parentRect)} child=${JSON.stringify(childRect)}`,
  ).toBeTruthy()
}

const expectTextBlockNotClipped = async (locator: Locator, label: string) => {
  await expect
    .poll(
      async () =>
        locator.evaluate((node) => ({
          display: getComputedStyle(node).display,
          verticallyClipped: node.scrollHeight > node.clientHeight + 1,
          horizontallyClipped: node.scrollWidth > node.clientWidth + 1,
        })),
      { message: `${label} should stay fully visible without clipping.` },
    )
    .toEqual({
      display: 'block',
      verticallyClipped: false,
      horizontallyClipped: false,
    })
}

const readContentWidth = async (locator: Locator) =>
  locator.evaluate((node) => {
    const styles = getComputedStyle(node)
    const paddingLeft = Number.parseFloat(styles.paddingLeft) || 0
    const paddingRight = Number.parseFloat(styles.paddingRight) || 0

    return node.clientWidth - paddingLeft - paddingRight
  })

const expectAddLaneIconToMatchBorder = async (locator: Locator) => {
  await expect
    .poll(async () => {
      const [iconColor, borderColor] = await Promise.all([
        readComputedRgb(locator, 'color'),
        readComputedRgb(locator, 'border-top-color'),
      ])

      return JSON.stringify(iconColor) === JSON.stringify(borderColor)
    })
    .toBeTruthy()
}

const readHitTarget = async (page: Page, x: number, y: number) =>
  page.evaluate(
    ({ pointX, pointY }) => {
      const element = document.elementFromPoint(pointX, pointY)
      const htmlElement = element instanceof HTMLElement ? element : null

      return {
        className: htmlElement?.className ?? '',
        text: htmlElement?.innerText?.slice(0, 120) ?? '',
        insideDialog: Boolean(element?.closest('.structured-preview-card')),
        insideCard: Boolean(element?.closest('.card-shell')),
      }
    },
    { pointX: x, pointY: y },
  )

const createMockState = (): AppState => ({
    version: 1 as const,
    settings: {
      language: 'zh-CN',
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
          activeProfileId: 'codex-profile-1',
          profiles: [
            {
              id: 'codex-profile-1',
              name: 'Codex Proxy',
              apiKey: 'sk-codex',
              baseUrl: 'https://api.openai.example/v1',
            },
          ],
        },
        claude: {
          activeProfileId: 'claude-profile-1',
          profiles: [
            {
              id: 'claude-profile-1',
              name: 'Claude Proxy',
              apiKey: 'sk-claude',
              baseUrl: 'https://api.anthropic.example',
            },
          ],
        },
      },
    },
    updatedAt: new Date().toISOString(),
    columns: [
      {
        id: 'col-1',
        title: 'Development Channel',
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
            messages: [],
          },
        ],
      },
    ],
  })

const createRunDurationSummaryState = (theme: 'dark' | 'light'): AppState => {
  const state = createMockState()
  state.settings.theme = theme
  state.columns[0]!.cards[0]!.messages = [
    {
      id: 'run-user-1',
      role: 'user',
      content: '请检查并完成这项工作。',
      createdAt: '2026-07-19T12:00:00.000Z',
    },
    {
      id: 'run-assistant-1',
      role: 'assistant',
      content: '已经完成检查并处理好相关问题。',
      createdAt: '2026-07-19T12:00:04.000Z',
    },
    {
      id: 'run-duration-1',
      role: 'system',
      content: '',
      createdAt: '2026-07-19T12:03:24.000Z',
      meta: {
        kind: 'run-duration',
        durationMs: '204000',
      },
    },
  ]

  return state
}

test.describe('agent run duration summary', () => {
  for (const theme of ['dark', 'light'] as const) {
    test(`stays quiet and legible in ${theme} theme`, async ({ page }) => {
      await mockAppApis(page, { state: createRunDurationSummaryState(theme) })
      await page.setViewportSize({ width: 900, height: 720 })
      await page.goto(appUrl)

      const duration = page.locator('.message-run-duration')
      await expect(duration).toHaveText('已运行 3分钟24秒')
      await expect(duration).toHaveScreenshot(`agent-run-duration-${theme}.png`, {
        animations: 'disabled',
        caret: 'hide',
      })
    })
  }
})

// docs/specs/token-waste-indicator「耗时行」：这一轮有额外消耗时，耗时后面追加一小段；悬停看完整说明。
const createRunDurationWasteState = (theme: 'dark' | 'light'): AppState => {
  const state = createRunDurationSummaryState(theme)
  const card = state.columns[0]!.cards[0]!
  const last = card.messages[card.messages.length - 1]!
  card.messages[card.messages.length - 1] = {
    ...last,
    meta: {
      ...last.meta,
      wasteDisconnects: '3',
      wasteCacheRewriteCount: '1',
      wasteCacheRewriteTokens: '300000',
    },
  }
  return state
}

test.describe('agent run duration waste tail', () => {
  for (const theme of ['dark', 'light'] as const) {
    test(`appends the extra spend after the duration in ${theme} theme`, async ({ page }) => {
      await mockAppApis(page, { state: createRunDurationWasteState(theme) })
      await page.setViewportSize({ width: 900, height: 720 })
      await page.goto(appUrl)

      const duration = page.locator('.message-run-duration')
      await expect(duration).toHaveText('已运行 3分钟24秒 · 重试 3 次 · 缓存重写约 30 万')
      await expect(duration).toHaveAttribute('title', /额外消耗\n503\/断线自动重试 3 次/)
      // 一行放得下，不换行。
      const box = await duration.boundingBox()
      expect(box?.height ?? 0).toBeLessThan(24)
      await expect(duration).toHaveScreenshot(`agent-run-duration-waste-${theme}.png`, {
        animations: 'disabled',
        caret: 'hide',
      })
    })
  }
})

// docs/specs/agent-declared-pending：agent 用 <chill-vibe-pending> 声明「未完成」后，
// 输入框上方出状态条、tab 保持运行态、正文里的标记不外露。
const createAgentPendingState = (theme: 'dark' | 'light'): AppState => {
  const state = createRunDurationSummaryState(theme)
  const card = state.columns[0]!.cards[0]!
  card.messages = [
    card.messages[0]!,
    {
      id: 'pending-assistant-1',
      role: 'assistant',
      content: '打包已经在后台跑起来了，大约 20 分钟。\n\n<chill-vibe-pending minutes="20">等 Windows 打包产出 zip</chill-vibe-pending>',
      createdAt: '2026-07-19T12:00:04.000Z',
    },
  ]
  card.backgroundWorkPending = true
  card.agentPendingReason = '等 Windows 打包产出 zip'
  card.agentPendingUntil = '2099-07-19T04:20:00.000Z'
  return state
}

test.describe('agent declared pending strip', () => {
  test.use({ timezoneId: 'Asia/Shanghai' })
  for (const theme of ['dark', 'light'] as const) {
    test(`shows the waiting reason in ${theme} theme`, async ({ page }) => {
      await mockAppApis(page, { state: createAgentPendingState(theme) })
      await page.setViewportSize({ width: 900, height: 720 })
      await page.goto(appUrl)

      const strip = page.locator('.composer-agent-pending')
      await expect(strip).toContainText('后台未完成：等 Windows 打包产出 zip · 12:20 自查')
      await expect(strip.getByRole('button', { name: '立即自查' })).toBeVisible()
      await expect(strip.getByRole('button', { name: '标为已完成' })).toBeVisible()
      await expect(page.locator('.message-bubble, .message').filter({ hasText: '打包已经在后台跑起来了' }).first()).not.toContainText('chill-vibe-pending')
      await expect(page.getByText('<chill-vibe-pending', { exact: false })).toHaveCount(0)
      await expect(page.locator('.pane-tab.is-streaming')).toHaveCount(1)
      await expect(strip).toHaveScreenshot(`agent-pending-strip-${theme}.png`, {
        animations: 'disabled',
        caret: 'hide',
      })
    })
  }
})

// docs/specs/context-usage-auto-compact：输入框旁的上下文占用圆环。回合之间读的是记在对话里的数字，
// 三档颜色跟着自动压缩阈值走（默认 80%：到它的 7/8 即 70% 开始提醒，到 80% 换危险色）。
const createContextUsageState = (theme: 'dark' | 'light', used: number): AppState => {
  const state = createRunDurationSummaryState(theme)
  const card = state.columns[0]!.cards[0]!
  // 没连着 CLI 会话的卡不显示占用：数字是那个会话的，会话没了它就不代表什么。
  card.sessionId = 'context-usage-session'
  card.messages = card.messages.map((message) =>
    message.meta?.kind === 'run-duration'
      ? {
          ...message,
          meta: {
            ...message.meta,
            contextUsageUsed: String(used),
            contextUsageSize: '200000',
            contextUsageProvider: 'codex',
          },
        }
      : message,
  )

  return state
}

test.describe('composer context usage indicator', () => {
  test('carries the live drop through the end of the turn and not into a new session', async ({ page }) => {
    const state = createContextUsageState('dark', 168000)
    state.settings.autoCompactEnabled = false
    const card = state.columns[0]!.cards[0]!
    card.sessionModel = card.model
    await mockAppApis(page, { state })
    await page.route('**/api/provider-session/exists?**', (route) => route.fulfill({ json: { exists: true } }))
    await page.route('**/api/chat/message', (route) => route.fulfill({ json: { streamId: route.request().postDataJSON().streamId } }))
    await page.goto(appUrl)

    type WithUsageStream = Window & { contextUsageSubscriptions?: string[] }
    await page.evaluate(() => {
      const subscriptions = (window as WithUsageStream).contextUsageSubscriptions = []
      window.electronAPI!.subscribeChatStream = async (_streamId, subscriptionId) => { subscriptions.push(subscriptionId) }
    })

    const send = async (text: string, expectedSubscriptions: number) => {
      const composer = page.locator('.pane-tab-panel.is-active .composer textarea')
      await composer.fill(text)
      await composer.press('Enter')
      await expect.poll(() => page.evaluate(() => (window as WithUsageStream).contextUsageSubscriptions?.length)).toBe(expectedSubscriptions)
    }
    const emit = (event: string, data: Record<string, unknown>) =>
      page.evaluate(({ event, data }) => {
        const subscriptionId = (window as WithUsageStream).contextUsageSubscriptions!.at(-1)
        window.dispatchEvent(new CustomEvent('chill-vibe:chat-stream', { detail: { subscriptionId, event, data } }))
      }, { event, data })

    const indicator = page.locator('.composer-context-usage')
    const tooltip = page.locator('.composer-actions .git-hover-tooltip')
    await expect(indicator).toHaveText('84%')
    await send('继续处理', 1)
    await emit('session', { sessionId: card.sessionId })
    await emit('context_usage', { reset: true, compaction: 'cli-auto' })
    await expect(indicator).toHaveText('—')
    await indicator.hover()
    await expect(tooltip).toContainText('CLI 自动压缩：84% → 等待新读数')
    await expect(tooltip).not.toContainText('0%')

    await emit('context_usage', { used: 26000, size: 200000 })
    await expect(indicator).toHaveText('13%')
    await expect(tooltip).toContainText('CLI 自动压缩：84% → 13%')
    await emit('delta', { content: '处理完了。' })
    await emit('done', { stopped: false })
    await expect(indicator).toHaveText('13%')
    await indicator.hover()
    await expect(tooltip).toContainText('CLI 自动压缩：84% → 13%')

    await send('下一项', 2)
    await emit('session', { sessionId: 'replacement-session' })
    await expect(indicator).toBeHidden()
    await emit('context_usage', { used: 10000, size: 200000 })
    await expect(indicator).toHaveText('5%')
    await indicator.hover()
    await expect(tooltip).toContainText('上下文已用 10k / 200k（5%）')
    await expect(tooltip.locator('.composer-context-usage-comparison')).toHaveCount(0)
  })

  const levels = [
    { level: 'normal', used: 80_000, label: '40%' },
    { level: 'warning', used: 144_000, label: '72%' },
    { level: 'danger', used: 172_000, label: '86%' },
  ] as const

  for (const theme of ['dark', 'light'] as const) {
    for (const { level, used, label } of levels) {
      test(`${level} level stays legible in ${theme} theme`, async ({ page }) => {
        await mockAppApis(page, { state: createContextUsageState(theme, used) })
        await page.setViewportSize({ width: 900, height: 720 })
        await page.goto(appUrl)

        const indicator = page.locator('.composer-context-usage')
        await expect(indicator).toHaveAttribute('data-level', level)
        await expect(indicator).toHaveText(label)
        await expect(indicator).toHaveScreenshot(`composer-context-usage-${level}-${theme}.png`, {
          animations: 'disabled',
          caret: 'hide',
        })
      })
    }

    test(`shows the latest confirmed context drop in ${theme} theme`, async ({ page }, testInfo) => {
      const state = createContextUsageState(theme, 26000)
      const card = state.columns[0]!.cards[0]!
      const message = card.messages.find((item) => item.meta?.kind === 'run-duration')!
      Object.assign(message.meta!, {
        contextUsageSessionId: card.sessionId,
        contextUsageBefore: '168000',
        contextUsageBeforeSize: '200000',
        contextUsageAfter: '26000',
        contextUsageAfterSize: '200000',
        contextUsageCompactionReason: 'before-send',
      })
      await mockAppApis(page, { state })
      await page.setViewportSize({ width: 900, height: 720 })
      await page.goto(appUrl)

      const indicator = page.locator('.composer-context-usage')
      const tooltip = page.locator('.composer-actions .git-hover-tooltip')
      const comparison = tooltip.locator('.composer-context-usage-comparison')
      await expect(indicator).toHaveText('13%')
      await expect(tooltip).toBeHidden()
      await indicator.hover()
      await expect(comparison).toHaveText('发送前自动压缩：84% → 13%')
      await expect(tooltip).toContainText('上下文已用 26k / 200k（13%）')
      await expect(tooltip).toHaveScreenshot(`composer-context-usage-drop-${theme}.png`, { animations: 'disabled' })

      // 键盘查看窄卡；原有圆环位置不动，提示不出卡片。
      await page.mouse.move(0, 0)
      await expect(tooltip).toBeHidden()
      await page.setViewportSize({ width: 360, height: 720 })
      await indicator.focus()
      await expect(comparison).toBeVisible()
      const [hintRect, cardRect] = await Promise.all([readRect(tooltip), readRect(page.locator('.card-shell').first())])
      expect(hintRect.left).toBeGreaterThanOrEqual(cardRect.left)
      expect(hintRect.right).toBeLessThanOrEqual(cardRect.right)
      const actionsRect = await readRect(page.locator('.composer-actions').first())
      await page.screenshot({
        path: testInfo.outputPath(`context-drop-${theme}.png`), animations: 'disabled',
        clip: { x: Math.floor(cardRect.left), y: Math.floor(hintRect.top) - 6, width: Math.floor(cardRect.right - cardRect.left), height: Math.ceil(actionsRect.bottom - hintRect.top) + 12 },
      })
    })

    test(`sits with the composer actions and explains itself on hover in ${theme} theme`, async ({ page }) => {
      await mockAppApis(page, { state: createContextUsageState(theme, 144_000) })
      await page.setViewportSize({ width: 900, height: 720 })
      await page.goto(appUrl)

      const cardShell = page.locator('.card-shell').first()
      const actions = page.locator('.composer-actions').first()
      const indicator = actions.locator('.composer-context-usage')
      await expect(indicator).toHaveAttribute(
        'aria-label',
        '上下文已用 144k / 200k（72%）',
      )

      // 圆环排在按钮区最前面，和按钮同一行，不把输入框那一行撑高。
      const [actionsRect, indicatorRect, settingsRect] = await Promise.all([
        readRect(actions),
        readRect(indicator),
        readRect(actions.locator('.composer-settings-trigger')),
      ])
      expect(indicatorRect.right).toBeLessThanOrEqual(settingsRect.left + 1)
      expect(indicatorRect.top).toBeGreaterThanOrEqual(actionsRect.top - 1)
      expect(indicatorRect.bottom).toBeLessThanOrEqual(actionsRect.bottom + 1)

      await expect(actions).toHaveScreenshot(`composer-context-usage-actions-${theme}.png`, {
        animations: 'disabled',
        caret: 'hide',
      })

      await indicator.hover()
      const tooltip = actions.locator('.git-hover-tooltip')
      await expect(tooltip).toHaveText(
        '上下文已用 144k / 200k（72%）。到 80% 时，下一条消息发出前会先自动压缩。',
      )

      // 气泡贴着卡片右下角弹出：不能伸出卡片，也不能被哪一层 overflow 裁掉。
      const [cardRect, tooltipRect] = await Promise.all([readRect(cardShell), readRect(tooltip)])
      expect(tooltipRect.left).toBeGreaterThanOrEqual(cardRect.left)
      expect(tooltipRect.right).toBeLessThanOrEqual(cardRect.right)
      expect(tooltipRect.top).toBeGreaterThanOrEqual(cardRect.top)
      const clippedBy = await tooltip.evaluate((node) => {
        const rect = node.getBoundingClientRect()

        for (let parent = node.parentElement; parent; parent = parent.parentElement) {
          const style = getComputedStyle(parent)

          if (!/hidden|clip|auto|scroll/.test(`${style.overflowX} ${style.overflowY}`)) {
            continue
          }

          const box = parent.getBoundingClientRect()

          if (
            rect.left < box.left - 0.5 ||
            rect.right > box.right + 0.5 ||
            rect.top < box.top - 0.5 ||
            rect.bottom > box.bottom + 0.5
          ) {
            return parent.className || parent.tagName
          }
        }

        return ''
      })
      expect(clippedBy, 'the hint must not be clipped by a scrolling or clipping ancestor').toBe('')

      await expect(tooltip).toHaveScreenshot(`composer-context-usage-hint-${theme}.png`, {
        animations: 'disabled',
        caret: 'hide',
      })

      // 窄卡：气泡跟着输入区收窄、折行，仍然整个留在卡片里。
      await page.mouse.move(0, 0)
      await expect(tooltip).toHaveCount(0)
      await page.setViewportSize({ width: 360, height: 720 })
      await indicator.hover()
      await expect(tooltip).toBeVisible()

      const [narrowCardRect, narrowTooltipRect] = await Promise.all([
        readRect(cardShell),
        readRect(tooltip),
      ])
      expect(narrowTooltipRect.left).toBeGreaterThanOrEqual(narrowCardRect.left)
      expect(narrowTooltipRect.right).toBeLessThanOrEqual(narrowCardRect.right)
      expect(narrowTooltipRect.top).toBeGreaterThanOrEqual(narrowCardRect.top)
    })
  }
})

// docs/specs/token-waste-indicator：这段对话里有额外消耗时，圆环右上角多一个「!」角标，悬停说明末尾列出各项。
// 取警示档（圆环本身也是 --warn）：角标要和同色圆环分得开。
const createContextUsageWasteState = (theme: 'dark' | 'light'): AppState => {
  const state = createContextUsageState(theme, 144_000)
  const card = state.columns[0]!.cards[0]!
  card.messages = card.messages.map((message) =>
    message.meta?.kind === 'run-duration'
      ? {
          ...message,
          meta: {
            ...message.meta,
            wasteDisconnects: '12',
            wasteTurnResends: '3',
            wasteSessionRestarts: '1',
            wasteCacheRewriteCount: '2',
            wasteCacheRewriteTokens: '300000',
          },
        }
      : message,
  )

  return state
}

test.describe('composer context usage waste badge', () => {
  for (const theme of ['dark', 'light'] as const) {
    test(`marks the ring without shifting the composer actions in ${theme} theme`, async ({ page }) => {
      await mockAppApis(page, { state: createContextUsageWasteState(theme) })
      await page.setViewportSize({ width: 900, height: 720 })
      await page.goto(appUrl)

      const actions = page.locator('.composer-actions').first()
      const indicator = actions.locator('.composer-context-usage')
      const badge = indicator.locator('.composer-context-usage-waste')
      await expect(badge).toBeVisible()
      await expect(indicator).toHaveText('72%')
      await expect(indicator).toHaveAttribute(
        'aria-label',
        '上下文已用 144k / 200k（72%）。额外消耗：503/断线自动重试 12 次（一般不计费）；整轮重发 3 次；' +
          '会话清空后带摘要重开 1 次；缓存整段重写 2 次，约 30 万 tokens',
      )

      // 角标绝对定位：拿掉它，圆环和后面的按钮一个像素都不动。
      const settings = actions.locator('.composer-settings-trigger')
      const [withBadge, settingsWithBadge, ringRect, badgeRect] = await Promise.all([
        readRect(indicator),
        readRect(settings),
        readRect(indicator.locator('.composer-context-usage-ring')),
        readRect(badge),
      ])
      await badge.evaluate((node) => {
        ;(node as HTMLElement).style.display = 'none'
      })
      const [withoutBadge, settingsWithoutBadge] = await Promise.all([readRect(indicator), readRect(settings)])
      expect(withBadge).toEqual(withoutBadge)
      expect(settingsWithBadge).toEqual(settingsWithoutBadge)
      await badge.evaluate((node) => {
        ;(node as HTMLElement).style.removeProperty('display')
      })

      // 压在圆环右上角：中心落在圆环的右上四分之一里，整个角标仍在按钮区那一行之内。
      const badgeCenterX = badgeRect.left + badgeRect.width / 2
      const badgeCenterY = badgeRect.top + badgeRect.height / 2
      expect(badgeCenterX).toBeGreaterThanOrEqual(ringRect.left + ringRect.width / 2)
      expect(badgeCenterX).toBeLessThanOrEqual(ringRect.right + 1)
      expect(badgeCenterY).toBeLessThanOrEqual(ringRect.top + ringRect.height / 2)
      const actionsRect = await readRect(actions)
      expect(badgeRect.top).toBeGreaterThanOrEqual(actionsRect.top)

      await expect(actions).toHaveScreenshot(`composer-context-usage-waste-${theme}.png`, {
        animations: 'disabled',
        caret: 'hide',
      })
    })

    test(`lists the extra spend in the ring hint in ${theme} theme`, async ({ page }) => {
      await mockAppApis(page, { state: createContextUsageWasteState(theme) })
      await page.setViewportSize({ width: 900, height: 720 })
      await page.goto(appUrl)

      const cardShell = page.locator('.card-shell').first()
      const actions = page.locator('.composer-actions').first()
      await actions.locator('.composer-context-usage').hover()
      const tooltip = actions.locator('.git-hover-tooltip')
      await expect(tooltip).toBeVisible()
      expect(await tooltip.evaluate((node) => node.textContent?.split('\n'))).toEqual([
        '上下文已用 144k / 200k（72%）。到 80% 时，下一条消息发出前会先自动压缩。',
        '额外消耗',
        '503/断线自动重试 12 次（一般不计费）',
        '整轮重发 3 次',
        '会话清空后带摘要重开 1 次',
        '缓存整段重写 2 次，约 30 万 tokens',
      ])

      const [cardRect, tooltipRect] = await Promise.all([readRect(cardShell), readRect(tooltip)])
      expect(tooltipRect.left).toBeGreaterThanOrEqual(cardRect.left)
      expect(tooltipRect.right).toBeLessThanOrEqual(cardRect.right)
      expect(tooltipRect.top).toBeGreaterThanOrEqual(cardRect.top)

      await expect(tooltip).toHaveScreenshot(`composer-context-usage-waste-hint-${theme}.png`, {
        animations: 'disabled',
        caret: 'hide',
      })
    })
  }
})

const createColumnHeaderDropState = (): AppState => {
  const state = createMockState()
  state.settings.language = 'en'
  state.columns = [
    {
      ...state.columns[0]!,
      id: 'col-1',
      title: 'Source Workspace',
      provider: 'codex',
      workspacePath: 'd:\\Git\\source-workspace',
      model: 'gpt-5.5',
      cards: [
        {
          ...state.columns[0]!.cards[0]!,
          id: 'card-1',
          title: 'Source Chat',
          provider: 'codex',
          model: 'gpt-5.5',
        },
      ],
    },
    {
      id: 'col-2',
      title: 'Target Workspace',
      provider: 'claude',
      workspacePath: 'd:\\Git\\target-workspace',
      model: 'claude-opus-4-7',
      cards: [
        {
          ...state.columns[0]!.cards[0]!,
          id: 'card-2',
          title: 'Target Chat',
          provider: 'claude',
          model: 'claude-opus-4-7',
        },
      ],
    },
  ]

  return state
}

const createWeatherMenuState = (theme: 'dark' | 'light'): AppState => {
  const state = createMockState()
  state.settings.theme = theme
  state.settings.experimentalWeatherEnabled = true
  state.columns[0]!.title = 'Layering Test'
  state.columns[0]!.cards[0] = {
    ...state.columns[0]!.cards[0]!,
    title: '问题2',
    provider: 'codex',
    model: WEATHER_TOOL_MODEL,
    reasoningEffort: 'medium',
  }

  return state
}

const createSlashMenuState = (theme: 'dark' | 'light'): AppState => {
  const state = createMockState()
  state.settings.theme = theme
  state.columns[0]!.width = 380
  state.columns[0]!.title = 'Skill Menu'
  state.columns[0]!.cards[0] = {
    ...state.columns[0]!.cards[0]!,
    title: 'Slash Menu',
    provider: 'codex',
    model: 'gpt-5.5',
    reasoningEffort: 'medium',
    draft: '',
    messages: [],
  }

  return state
}

const createSkillHeavySlashCommands = (): SlashCommand[] => [
  {
    name: 'compact',
    source: 'native',
    description: '压缩当前会话上下文',
  },
  {
    name: 'check-all',
    source: 'skill',
    skillProvider: 'codex',
    description:
      "Run Chill Vibe's exhaustive repo-local verification flow, collect screenshot and log evidence, analyze failing tests and UI regressions, and delegate bounded fixes.",
  },
  {
    name: 'agent-reach',
    source: 'skill',
    skillProvider: 'claude',
    description: 'Search the web and supported platforms without leaving the current workspace flow.',
  },
]

const configureColumnCardsAndLayout = (
  state: AppState,
  cards: Array<Record<string, unknown> & { id: string }>,
  layout: ReturnType<typeof createPane> | ReturnType<typeof createSplit>,
  columnIndex = 0,
) => {
  const column = state.columns[columnIndex] as AppState['columns'][number] & {
    cards: Record<string, unknown>
    layout: ReturnType<typeof createPane> | ReturnType<typeof createSplit>
  }

  column.cards = Object.fromEntries(cards.map((card) => [card.id, card]))
  column.layout = layout

  return state
}

const createPaneTabsState = (theme: 'dark' | 'light'): AppState => {
  const state = createMockState()
  state.settings.language = 'en'
  state.settings.theme = theme

  const firstCard = state.columns[0]!.cards[0]!
  const firstCardId = firstCard.id
  const secondCardId = 'card-pane-review'
  const thirdCardId = 'card-pane-notes'

  state.columns[0] = {
    ...state.columns[0]!,
    cards: {
      [firstCardId]: {
        ...firstCard,
        id: firstCardId,
        title: 'Feature chat',
        draft: 'Refine tab drag targets',
      },
      [secondCardId]: {
        ...firstCard,
        id: secondCardId,
        title: 'Review',
        status: 'streaming',
        draft: '',
        messages: [],
      },
      [thirdCardId]: {
        ...firstCard,
        id: thirdCardId,
        title: 'Notes',
        status: 'idle',
        draft: 'Track follow-up polish',
        messages: [],
      },
    },
    layout: createSplit(
      'horizontal',
      [
        createPane([firstCardId, secondCardId], firstCardId, 'pane-left'),
        createPane([thirdCardId], thirdCardId, 'pane-right'),
      ],
      [0.62, 0.38],
      'split-root',
    ),
  }
  state.columns = [state.columns[0]!]

  return state
}

const createActiveStreamingPaneTabsState = (theme: 'dark' | 'light'): AppState => {
  const state = createPaneTabsState(theme)
  const layout = state.columns[0]!.layout

  if (layout.type === 'split' && layout.children[0]?.type === 'pane') {
    layout.children[0] = createPane(layout.children[0].tabs, 'card-pane-review', layout.children[0].id)
  }

  return state
}

const createMultiTabGitPaneState = (theme: 'dark' | 'light'): AppState => {
  const state = createMockState()
  state.settings.language = 'zh-CN'
  state.settings.theme = theme

  const baseCard = state.columns[0]!.cards[0]!
  const gitCardId = 'card-pane-git'
  const notesCardId = 'card-pane-notes'

  configureColumnCardsAndLayout(
    state,
    [
      {
        ...baseCard,
        id: gitCardId,
        title: '新会话',
        provider: 'codex',
        model: GIT_TOOL_MODEL,
        reasoningEffort: 'medium',
        size: 640,
        messages: [],
      },
      {
        ...baseCard,
        id: notesCardId,
        title: '123123',
        draft: 'Keep this tab mounted while Git stays active.',
        messages: [],
      },
    ],
    createPane([gitCardId, notesCardId], gitCardId, 'pane-git'),
  )

  return state
}

const createTrailingActivePaneTabsState = (theme: 'dark' | 'light'): AppState => {
  const state = createPaneTabsState(theme)
  const layout = state.columns[0]!.layout

  if (layout.type === 'split' && layout.children[0]?.type === 'pane') {
    layout.children[0] = createPane(layout.children[0].tabs, 'card-pane-review', layout.children[0].id)
  }

  return state
}

const createTopbarToolLauncherState = (
  theme: 'dark' | 'light',
  openAmbienceModel?: string,
): AppState => {
  const state = createMockState()
  state.settings.theme = theme
  state.settings.experimentalMusicEnabled = true
  state.settings.experimentalWhiteNoiseEnabled = true
  state.settings.experimentalWeatherEnabled = true
  // 看板自 v0.20.2 起默认关闭（实验性）。这些用例盯的是"工具入口全开时的排版"，
  // 所以显式打开它，而不是把断言数字调小 —— 少一个入口就测不到原来的最坏排版。
  state.settings.automationBoardCardEnabled = true

  if (openAmbienceModel) {
    const chatCard = state.columns[0]!.cards[0]!
    const ambienceCard = {
      ...chatCard,
      id: `open-${openAmbienceModel}`,
      title: openAmbienceModel === WEATHER_TOOL_MODEL ? 'Weather' : 'Ambience',
      provider: 'codex' as const,
      model: openAmbienceModel,
      reasoningEffort: 'medium',
      messages: [],
    }

    state.columns[0] = {
      ...state.columns[0]!,
      cards: {
        [chatCard.id]: chatCard,
        [ambienceCard.id]: ambienceCard,
      },
      layout: createPane([chatCard.id, ambienceCard.id], chatCard.id, 'pane-topbar-tool-launchers'),
    }
  }

  return state
}

const createSplitQuickToolLauncherState = (theme: 'dark' | 'light'): AppState => {
  const state = createTopbarToolLauncherState(theme)
  state.settings.language = 'zh-CN'
  state.columns[0]!.width = 520

  const baseCard = state.columns[0]!.cards[0]!
  const leftCard = {
    ...baseCard,
    id: 'left-empty-chat',
    title: '新会话',
    draft: '',
    messages: [],
  }
  const rightCard = {
    ...baseCard,
    id: 'right-empty-chat',
    title: '新会话',
    draft: '',
    messages: [],
  }

  configureColumnCardsAndLayout(
    state,
    [leftCard, rightCard],
    createSplit(
      'horizontal',
      [
        createPane([leftCard.id], leftCard.id, 'left-empty-pane'),
        createPane([rightCard.id], rightCard.id, 'right-empty-pane'),
      ],
      [0.48, 0.52],
      'split-empty-tools',
    ),
  )

  return state
}

const createBrainstormToolState = (theme: 'dark' | 'light'): AppState => {
  const state = createMockState()
  state.settings.language = 'en'
  state.settings.theme = theme
  state.columns = [
    {
      ...state.columns[0]!,
      title: 'Brainstorm Workspace',
      cards: [
        {
          ...state.columns[0]!.cards[0]!,
          id: 'brainstorm-card',
          title: 'Brainstorm',
          provider: 'codex',
          model: BRAINSTORM_TOOL_MODEL,
          reasoningEffort: 'medium',
          size: 660,
          draft: 'How can we make onboarding feel more playful for new users?',
          brainstorm: {
            prompt: 'How can we make onboarding feel more playful for new users?',
            provider: 'codex',
            model: 'gpt-5.5',
            answerCount: 6,
            failedAnswers: [],
            answers: [
              {
                id: 'idea-1',
                content: 'Starter streak\n- Reward the first three setup steps\n- Show a visible momentum meter',
                status: 'done',
                error: '',
              },
              {
                id: 'idea-2',
                content: 'Choose-your-own setup path\n- Let users pick ship fast or learn deeply\n- Tailor the checklist tone',
                status: 'done',
                error: '',
              },
              {
                id: 'idea-3',
                content: 'First-win remix\n- Turn the first success into a shareable mini card\n- Encourage team bragging rights',
                status: 'done',
                error: '',
              },
              {
                id: 'idea-4',
                content: 'Workspace side quest\n- Hide one optional surprise action after the basics',
                status: 'done',
                error: '',
              },
              {
                id: 'idea-5',
                content: '',
                status: 'error',
                error: 'Route was unavailable for this answer.',
              },
              {
                id: 'idea-6',
                content: 'Buddy unlock\n- Let an invited teammate unlock an extra onboarding shortcut',
                status: 'done',
                error: '',
              },
            ],
          },
          messages: [],
        },
      ],
    },
  ]

  return state
}

const createMusicToolState = (theme: 'dark' | 'light'): AppState => {
  const state = createMockState()
  state.settings.language = 'en'
  state.settings.theme = theme
  state.settings.experimentalMusicEnabled = true
  state.settings.musicAlbumCoverEnabled = true
  state.columns = [
    {
      ...state.columns[0]!,
      title: 'Music Workspace',
      cards: [
        {
          ...state.columns[0]!.cards[0]!,
          id: 'music-card',
          title: 'Music',
          provider: 'codex',
          model: MUSIC_TOOL_MODEL,
          reasoningEffort: 'medium',
          size: 620,
          messages: [],
        },
      ],
    },
  ]

  return state
}

const createFileTreeToolState = (theme: 'dark' | 'light'): AppState => {
  const state = createMockState()
  state.settings.language = 'zh-CN'
  state.settings.theme = theme
  state.columns = [
    {
      ...state.columns[0]!,
      title: 'Files Workspace',
      cards: [
        {
          ...state.columns[0]!.cards[0]!,
          id: 'file-tree-card',
          title: 'Files',
          provider: 'codex',
          model: FILETREE_TOOL_MODEL,
          reasoningEffort: 'medium',
          size: 560,
          messages: [],
        },
      ],
    },
  ]

  return state
}

const installMockFileTreeApis = async (page: Page) => {
  await page.addInitScript(() => {
    const renameRequests: Array<{ relativePath: string; nextName: string }> = []

    ;(window as typeof window & {
      __fileTreeRenameRequests?: Array<{ relativePath: string; nextName: string }>
    }).__fileTreeRenameRequests = renameRequests

    window.electronAPI = {
      ...window.electronAPI,
      listFiles: async () => ({
        entries: [
          { name: 'src', isDirectory: true },
          { name: 'README.md', isDirectory: false },
        ],
      }),
      renameEntry: async (request) => {
        renameRequests.push({
          relativePath: request.relativePath,
          nextName: request.nextName,
        })
      },
    }
  })
}

const createMusicSplitDropState = (theme: 'dark' | 'light'): AppState => {
  const state = createColumnHeaderDropState()
  state.settings.theme = theme
  state.settings.experimentalMusicEnabled = true
  state.settings.musicAlbumCoverEnabled = true
  state.columns[1] = {
    ...state.columns[1]!,
    title: 'Music Workspace',
    provider: 'codex',
    model: 'gpt-5.5',
    cards: [
      {
        ...state.columns[1]!.cards[0]!,
        id: 'music-card',
        title: 'Music',
        provider: 'codex',
        model: MUSIC_TOOL_MODEL,
        reasoningEffort: 'medium',
        size: 620,
        messages: [],
      },
    ],
  }

  return state
}

const createCrossWorkspaceWeatherDragState = (): AppState => {
  const state = createMockState()
  state.settings.language = 'en'
  state.settings.experimentalWeatherEnabled = true
  state.columns = [
    {
      ...state.columns[0]!,
      id: 'col-1',
      title: 'Weather Workspace',
      provider: 'codex',
      workspacePath: 'd:\\Git\\weather-workspace',
      model: 'gpt-5.5',
      cards: [
        {
          ...state.columns[0]!.cards[0]!,
          id: 'weather-card',
          title: 'Weather',
          provider: 'codex',
          model: WEATHER_TOOL_MODEL,
          reasoningEffort: 'medium',
          messages: [],
        },
      ],
    },
    {
      id: 'col-2',
      title: 'Target Workspace',
      provider: 'claude',
      workspacePath: 'd:\\Git\\target-workspace',
      model: 'claude-opus-4-7',
      cards: [
        {
          ...state.columns[0]!.cards[0]!,
          id: 'target-chat',
          title: 'Target Chat',
          provider: 'claude',
          model: 'claude-opus-4-7',
          reasoningEffort: 'medium',
          messages: [],
        },
      ],
    },
  ]

  return state
}

const createShrinkingPaneTabsState = (theme: 'dark' | 'light'): AppState => {
  const state = createMockState()
  state.settings.language = 'en'
  state.settings.theme = theme
  state.columns[0]!.width = 440

  const baseCard = state.columns[0]!.cards[0]!
  const cards = [
    {
      ...baseCard,
      id: 'card-shrink-1',
      title: 'Feature Chat',
      draft: 'Keep tabs compact',
      messages: [],
    },
    {
      ...baseCard,
      id: 'card-shrink-2',
      title: 'Review and polish',
      draft: '',
      messages: [],
    },
    {
      ...baseCard,
      id: 'card-shrink-3',
      title: 'Release notes',
      draft: '',
      messages: [],
    },
    {
      ...baseCard,
      id: 'card-shrink-4',
      title: 'Follow-up fixes',
      draft: '',
      messages: [],
    },
  ]

  configureColumnCardsAndLayout(
    state,
    cards,
    createPane(cards.map((card) => card.id), 'card-shrink-2', 'pane-shrink'),
  )

  return state
}

const createSinglePaneChromeState = (theme: 'dark' | 'light'): AppState => {
  const state = createDefaultState('d:\\Git\\chill-vibe', 'zh-CN')
  state.settings.theme = theme
  state.columns = [state.columns[0]!]

  return state
}

const createStructuredChatState = (): AppState => {
  const state = createMockState()
  state.settings.language = 'en'
  state.columns[0]!.cards[0]!.status = 'streaming'
  state.columns[0]!.cards[0]!.messages = [
    {
      id: 'assistant-1',
      role: 'assistant',
      content: 'I inspected the workspace entrypoints first.',
      createdAt: '2026-04-05T12:00:00.000Z',
      meta: {
        provider: 'codex',
      },
    },
    {
      id: 'command-1',
      role: 'assistant',
      content: '',
      createdAt: '2026-04-05T12:00:02.000Z',
      meta: {
        provider: 'codex',
        kind: 'command',
        structuredData: JSON.stringify({
          itemId: 'item_1',
          status: 'completed',
          command: 'git status --short',
          output: 'M src/App.tsx\nM src/index.css',
          exitCode: 0,
        }),
      },
    },
    {
      id: 'command-2',
      role: 'assistant',
      content: '',
      createdAt: '2026-04-05T12:00:03.000Z',
      meta: {
        provider: 'codex',
        kind: 'command',
        structuredData: JSON.stringify({
          itemId: 'item_2',
          status: 'completed',
          command: 'Get-Content C:\\Users\\demo\\.codex\\skills\\chill-vibe-full-regression\\SKILL.md',
          output: '---\nname: chill-vibe-full-regression\ndescription: Run Chill Vibe regressions',
          exitCode: 0,
        }),
      },
    },
    {
      id: 'reasoning-1',
      role: 'assistant',
      content: '',
      createdAt: '2026-04-05T12:00:04.000Z',
      meta: {
        provider: 'codex',
        kind: 'reasoning',
        structuredData: JSON.stringify({
          itemId: 'item_3',
          status: 'completed',
          text: '**Planning**\n\nCheck the renderer bridge next.',
        }),
      },
    },
  ]

  return state
}

const createStructuredChatStateZh = (): AppState => {
  const state = createMockState()
  state.settings.language = 'zh-CN'
  state.columns[0]!.cards[0]!.status = 'streaming'
  state.columns[0]!.cards[0]!.messages = [
    {
      id: 'command-zh-1',
      role: 'assistant',
      content: '',
      createdAt: '2026-04-05T12:10:00.000Z',
      meta: {
        provider: 'codex',
        kind: 'command',
        structuredData: JSON.stringify({
          itemId: 'zh_item_1',
          status: 'completed',
          command: '$content = Get-Content -Path src\\components\\ChatCard.tsx; $content[1638..1698]',
          output: 'test body...',
          exitCode: 0,
        }),
      },
    },
    {
      id: 'command-zh-2',
      role: 'assistant',
      content: '',
      createdAt: '2026-04-05T12:10:01.000Z',
      meta: {
        provider: 'codex',
        kind: 'command',
        structuredData: JSON.stringify({
          itemId: 'zh_item_2',
          status: 'completed',
          command: '$content = Get-Content -Path src\\index.css; $content[3478..3855]',
          output: 'more test body...',
          exitCode: 0,
        }),
      },
    },
    {
      id: 'command-zh-3',
      role: 'assistant',
      content: '',
      createdAt: '2026-04-05T12:10:02.000Z',
      meta: {
        provider: 'codex',
        kind: 'command',
        structuredData: JSON.stringify({
          itemId: 'zh_item_3',
          status: 'completed',
          command: 'git status --short',
          output: 'M src/components/MessageBubble.tsx\nM src/index.css',
          exitCode: 0,
        }),
      },
    },
    {
      id: 'reasoning-zh-1',
      role: 'assistant',
      content: '',
      createdAt: '2026-04-05T12:10:03.000Z',
      meta: {
        provider: 'codex',
        kind: 'reasoning',
        structuredData: JSON.stringify({
          itemId: 'zh_item_4',
          status: 'completed',
          text: '**Inspecting image support** I might need to inspect the current status and view the image if necessary.',
        }),
      },
    },
  ]

  return state
}

const createQuietMarkdownState = (): AppState => {
  const state = createMockState()
  state.settings.language = 'zh-CN'
  state.columns[0]!.cards[0]!.messages = [
    {
      id: 'assistant-inline-markdown-1',
      role: 'assistant',
      content: [
        '我把真正还在发蓝的部分缩到这三个：',
        '',
        '- `codex exec` / `codex exec resume` 这种 inline code pill',
        '- [`shared/i18n.ts`](shared/i18n.ts) 这种本地文件链接',
        '- [`server/providers.ts`](server/providers.ts) 和 `/compact` 这种正文里的强调片段',
      ].join('\n'),
      createdAt: '2026-04-12T03:30:00.000Z',
    },
  ]

  return state
}

const createMalformedMarkdownRecoveryState = (): AppState => {
  const state = createMockState()
  state.settings.language = 'zh-CN'
  state.columns[0]!.cards[0]!.messages = [
    {
      id: 'assistant-malformed-markdown-recovery-1',
      role: 'assistant',
      content: [
        '- **根因**',
        '  - 卧`',
        '',
        '室同时塞入床、衣柜、书架、书桌，最后落到 PowerHandset.gd`，现有床尺寸与双通道冲突。',
        '',
        '- 之前只解决了全部中文提示。',
      ].join('\n'),
      createdAt: '2026-07-13T13:30:00.000Z',
    },
  ]

  return state
}

const createStreamingPlainTranscriptState = (): AppState => {
  const state = createMockState()
  state.settings.language = 'zh-CN'
  state.columns[0]!.cards[0]!.status = 'streaming'
  state.columns[0]!.cards[0]!.messages = [
    {
      id: 'assistant-streaming-plain-1',
      role: 'assistant',
      content: [
        '尚未解决：已定位为桌面聊天链路没有把可续传状态正确传到前端重试分支。',
        '',
        '我先把可恢复会话和 UI 残留一起核对。',
      ].join('\n'),
      createdAt: '2026-04-12T03:35:00.000Z',
    },
  ]

  return state
}

const createStreamingStructuredCommandGroupState = (): AppState => {
  const state = createMockState()
  state.settings.language = 'en'
  state.columns[0]!.cards[0]!.status = 'streaming'
  state.columns[0]!.cards[0]!.messages = [
    {
      id: 'command-streaming-1',
      role: 'assistant',
      content: '',
      createdAt: '2026-04-05T12:00:02.000Z',
      meta: {
        provider: 'codex',
        kind: 'command',
        structuredData: JSON.stringify({
          itemId: 'streaming_item_1',
          status: 'completed',
          command: 'Get-ChildItem src/components | Select-Object Name',
          output: 'Name\n----\nChatCard.tsx\nStructuredBlocks.tsx',
          exitCode: 0,
        }),
      },
    },
    {
      id: 'command-streaming-2',
      role: 'assistant',
      content: '',
      createdAt: '2026-04-05T12:00:03.000Z',
      meta: {
        provider: 'codex',
        kind: 'command',
        structuredData: JSON.stringify({
          itemId: 'streaming_item_2',
          status: 'completed',
          command: 'Get-ChildItem server | Select-Object Name',
          output: 'Name\n----\nchat-manager.ts\nproviders.ts',
          exitCode: 0,
        }),
      },
    },
    {
      id: 'command-streaming-3',
      role: 'assistant',
      content: '',
      createdAt: '2026-04-05T12:00:04.000Z',
      meta: {
        provider: 'codex',
        kind: 'command',
        structuredData: JSON.stringify({
          itemId: 'streaming_item_3',
          status: 'completed',
          command: 'Get-Content package.json | Select-Object -First 220',
          output: '{\n  "name": "chill-vibe"\n}',
          exitCode: 0,
        }),
      },
    },
  ]

  return state
}

const createWindowedStreamingStructuredCommandGroupState = (): AppState => {
  const state = createMockState()
  state.settings.language = 'en'
  state.columns[0]!.cards[0]!.status = 'streaming'
  state.columns[0]!.cards[0]!.messages = Array.from({ length: 65 }, (_, index) => ({
    id: `command-windowed-${index}`,
    role: 'assistant' as const,
    content: '',
    createdAt: new Date(index + 1).toISOString(),
    meta: {
      provider: 'codex' as const,
      kind: 'command' as const,
      structuredData: JSON.stringify({
        itemId: `command-windowed-${index}`,
        status: index === 64 ? 'in_progress' : 'completed',
        command: `echo command-${index}`,
        output: '',
        exitCode: index === 64 ? null : 0,
      }),
    },
  }))

  return state
}

const createClaudeStructuredChatState = (): AppState => {
  const state = createMockState()
  state.columns[0]!.provider = 'claude'
  state.columns[0]!.model = 'claude-opus-4-7'
  state.columns[0]!.cards[0] = {
    ...state.columns[0]!.cards[0]!,
    provider: 'claude',
    model: 'claude-opus-4-7',
    messages: [
      {
        id: 'tool-1',
        role: 'assistant',
        content: '',
        createdAt: '2026-04-05T12:05:00.000Z',
        meta: {
          provider: 'claude',
          kind: 'tool',
          structuredData: JSON.stringify({
            itemId: 'toolu_grep',
            status: 'completed',
            toolName: 'Grep',
            summary: '搜索文本：游戏|玩法|设计|机制|循环',
            toolInput: {
              pattern: '游戏|玩法|设计|机制|循环',
              path: 'sample-wiki',
            },
          }),
        },
      },
      {
        id: 'tool-2',
        role: 'assistant',
        content: '',
        createdAt: '2026-04-05T12:05:01.000Z',
        meta: {
          provider: 'claude',
          kind: 'tool',
          structuredData: JSON.stringify({
            itemId: 'toolu_glob',
            status: 'completed',
            toolName: 'Glob',
            summary: '搜索文件：sample-wiki/*MOC*',
            toolInput: {
              pattern: 'sample-wiki/*MOC*',
              path: '.',
            },
          }),
        },
      },
      {
        id: 'tool-3',
        role: 'assistant',
        content: '',
        createdAt: '2026-04-05T12:05:02.000Z',
        meta: {
          provider: 'claude',
          kind: 'tool',
          structuredData: JSON.stringify({
            itemId: 'toolu_read',
            status: 'completed',
            toolName: 'Read',
            summary: '读取 游戏设计 MOC.md',
            toolInput: {
              file_path: '游戏设计 MOC.md',
            },
          }),
        },
      },
    ],
  }

  return state
}

const createStructuredTodoState = (): AppState => {
  const state = createMockState()
  state.settings.language = 'en'
  state.columns[0]!.provider = 'claude'
  state.columns[0]!.model = 'claude-opus-4-7'
  state.columns[0]!.cards[0] = {
    ...state.columns[0]!.cards[0]!,
    provider: 'claude',
    model: 'claude-opus-4-7',
    status: 'streaming',
    messages: [
      {
        id: 'todo-1',
        role: 'assistant',
        content: '',
        createdAt: '2026-04-10T12:05:00.000Z',
        meta: {
          provider: 'claude',
          kind: 'todo',
          structuredData: JSON.stringify({
            itemId: 'todo_update',
            status: 'completed',
            items: [
              {
                id: 'task-1',
                content: 'Inspect the current agent activity pipeline',
                status: 'completed',
              },
              {
                id: 'task-2',
                content: 'Render the VS Code-like task panel',
                activeForm: 'Rendering the VS Code-like task panel',
                status: 'in_progress',
                priority: 'high',
              },
              {
                id: 'task-3',
                content: 'Verify the new task surface in both themes',
                status: 'pending',
              },
            ],
          }),
        },
      },
    ],
  }

  return state
}

const createCodexSubAgentStatusState = (theme: 'dark' | 'light', empty = false): AppState => {
  const state = createMockState()
  state.settings.language = 'en'
  state.settings.theme = theme
  state.columns[0]!.provider = 'codex'
  state.columns[0]!.model = 'gpt-5.4'
  state.columns[0]!.cards[0] = {
    ...state.columns[0]!.cards[0]!,
    provider: 'codex',
    model: 'gpt-5.4',
    status: 'streaming',
    messages: [
      {
        id: 'codex-agent-status-1',
        role: 'assistant',
        content: '',
        createdAt: '2026-07-23T08:00:00.000Z',
        meta: {
          provider: 'codex',
          kind: 'agents',
          structuredData: JSON.stringify({
            itemId: 'agent-status:root',
            kind: 'agents',
            status: 'completed',
            view: 'status',
            agents: empty
              ? []
              : [
                  {
                    threadId: 'thread-reviewer',
                    path: '/root/reviewer_with_a_deliberately_long_canonical_path',
                    status: 'running',
                    model: 'gpt-5.6-luna',
                    reasoningEffort: 'medium',
                    activity: [
                      'Inspecting the provider stream and isolating child-thread output.',
                      '$ pnpm test --filter codex-agent-status',
                      'Focused verification passed; reviewing the final integration edge cases.',
                    ],
                  },
                  {
                    threadId: 'thread-tester',
                    path: '/root/tester',
                    status: 'running',
                    model: 'gpt-5.4',
                    activity: ['Running the focused renderer verification.'],
                  },
                ],
          }),
        },
      },
    ],
  }

  return state
}

const createChangesSummaryState = (extraFiles = 0): AppState => {
  const state = createMockState()
  state.settings.language = 'zh-CN'
  state.columns[0]!.cards[0]!.messages = [
    {
      id: 'changes-summary-1',
      role: 'assistant',
      content: '',
      createdAt: '2026-04-09T12:06:00.000Z',
      meta: {
        provider: 'codex',
        kind: 'changes-summary',
        structuredData: JSON.stringify([
          {
            path: 'D:\\Git\\chill-vibe\\src\\index.css',
            addedLines: 20,
            removedLines: 17,
          },
          {
            path: 'D:\\Git\\chill-vibe\\src\\components\\MessageBubble.tsx',
            addedLines: 38,
            removedLines: 38,
          },
          {
            path: 'D:\\Git\\chill-vibe\\src\\components\\StructuredBlocks.tsx',
            addedLines: 5,
            removedLines: 6,
          },
          ...Array.from({ length: extraFiles }, (_, i) => ({
            path: 'D:\\Git\\chill-vibe\\tests\\case-' + (i + 4) + '.ts',
            addedLines: 1,
            removedLines: 0,
          })),
        ]),
      },
    },
  ]

  return state
}

const createEditedFilesStructuredState = (): AppState => {
  const state = createMockState()
  state.settings.language = 'en'
  state.columns[0]!.cards[0]!.messages = [
    {
      id: 'edits-1',
      role: 'assistant',
      content: '',
      createdAt: '2026-04-05T12:06:00.000Z',
      meta: {
        provider: 'codex',
        kind: 'edits',
        structuredData: JSON.stringify({
          itemId: 'workspace_edits',
          status: 'completed',
          files: [
            {
              path: 'D:\\Git\\chill-vibe\\src\\components\\GitFullDialog.tsx',
              kind: 'modified',
              addedLines: 1,
              removedLines: 1,
              patch:
                'diff --git a/src/components/GitFullDialog.tsx b/src/components/GitFullDialog.tsx\nindex abc1234..def5678 100644\n--- a/src/components/GitFullDialog.tsx\n+++ b/src/components/GitFullDialog.tsx\n@@ -198,2 +198,2 @@\n-          autoStagePaths.length > 0\n+          mode === \'incremental\' && autoStagePaths.length > 0\n           ? await setGitStage({',
            },
          ],
        }),
      },
    },
  ]

  return state
}

const createFilenameOnlyEditedFilesState = (): AppState => {
  const state = createMockState()
  state.settings.language = 'en'
  state.columns[0]!.cards[0]!.messages = [
    {
      id: 'edits-omitted-1',
      role: 'assistant',
      content: '',
      createdAt: '2026-04-05T12:06:10.000Z',
      meta: {
        provider: 'codex',
        kind: 'edits',
        structuredData: JSON.stringify({
          itemId: 'workspace_edits_omitted',
          status: 'completed',
          files: [
            {
              path: 'D:\\Git\\chill-vibe\\artifacts\\large-output.bin',
              kind: 'untracked',
              addedLines: 0,
              removedLines: 0,
              patch: '',
              patchOmittedReason: 'file-too-large',
            },
          ],
        }),
      },
    },
    {
      id: 'changes-summary-omitted-1',
      role: 'assistant',
      content: '',
      createdAt: '2026-04-05T12:06:11.000Z',
      meta: {
        provider: 'codex',
        kind: 'changes-summary',
        structuredData: JSON.stringify([
          {
            path: 'D:\\Git\\chill-vibe\\artifacts\\large-output.bin',
            addedLines: 0,
            removedLines: 0,
            patchOmittedReason: 'file-too-large',
          },
        ]),
      },
    },
  ]

  return state
}

const createOverflowEditedFilesStructuredState = (): AppState => {
  const state = createMockState()
  state.settings.language = 'zh-CN'
  state.columns[0]!.width = 420
  state.columns[0]!.cards[0]!.messages = [
    {
      id: 'edits-overflow-1',
      role: 'assistant',
      content: '',
      createdAt: '2026-04-05T12:06:30.000Z',
      meta: {
        provider: 'codex',
        kind: 'edits',
        structuredData: JSON.stringify({
          itemId: 'workspace_edits_overflow',
          status: 'completed',
          files: [
            {
              path: 'D:\\Git\\example-game\\client\\Assets\\Scripts\\Game\\Backpack\\System\\BazEffects\\EconomyShop\\sample-effect.meta',
              kind: 'added',
              addedLines: 11,
              removedLines: 0,
              patch: [
                'diff --git a/Assets/Scripts/Game/Backpack/System/BazEffects/EconomyShop/sample-effect.meta b/Assets/Scripts/Game/Backpack/System/BazEffects/EconomyShop/sample-effect.meta',
                'new file mode 100644',
                'index 0000000..abc1234',
                '--- /dev/null',
                '+++ b/Assets/Scripts/Game/Backpack/System/BazEffects/EconomyShop/sample-effect.meta',
                '@@ -0,0 +1,11 @@',
                '+fileFormatVersion: 2',
                '+guid: 701e2295416e4ba7bc943e7bf9fbfec3',
                '+MonoImporter:',
                '+  externalObjects: {}',
                '+  serializedVersion: 2',
                '+  defaultReferences: []',
                '+  executionOrder: 0',
                '+  icon: {fileID: 0}',
                '+  userData: ',
                '+  assetBundleName: ',
                '+  assetBundleVariant: ',
              ].join('\n'),
            },
          ],
        }),
      },
    },
  ]

  return state
}

const createOverflowStructuredState = (): AppState => {
  const state = createMockState()
  state.settings.language = 'en'
  state.columns[0]!.width = 420
  state.columns[0]!.cards[0]!.messages = [
    {
      id: 'command-1',
      role: 'assistant',
      content: '',
      createdAt: '2026-04-05T12:07:00.000Z',
      meta: {
        provider: 'codex',
        kind: 'command',
        structuredData: JSON.stringify({
          itemId: 'item_1',
          status: 'completed',
          command: 'pnpm test -- --runInBand',
          output:
            'line 1\nline 2\nline 3\nline 4\nline 5\nline 6\nline 7\nline 8\nline 9\nline 10\nline 11\nline 12',
          exitCode: 0,
        }),
      },
    },
    {
      id: 'reasoning-1',
      role: 'assistant',
      content: '',
      createdAt: '2026-04-05T12:07:01.000Z',
      meta: {
        provider: 'codex',
        kind: 'reasoning',
        structuredData: JSON.stringify({
          itemId: 'item_2',
          status: 'completed',
          text:
            'Step 1 keeps the board shell quiet.\nStep 2 removes redundant borders.\nStep 3 aligns the column header actions.\nStep 4 verifies the compact preview state.\nStep 5 checks the expanded dialog content.\nStep 6 confirms the light theme surface.\nStep 7 confirms the dark theme surface.\nStep 8 reruns the visual regression.',
        }),
      },
    },
    {
      id: 'tool-1',
      role: 'assistant',
      content: '',
      createdAt: '2026-04-05T12:07:02.000Z',
      meta: {
        provider: 'claude',
        kind: 'tool',
        structuredData: JSON.stringify({
          itemId: 'toolu_read',
          status: 'completed',
          toolName: 'Read',
          summary:
            'Inspected ChatCard.tsx, App.tsx, index.css, the shared schema, provider parsing, renderer state hydration, board layout constraints, theme tokens, card sizing behavior, and message rendering flow to trace how structured activity renders inside the board and why long summaries need compact truncation before the detail dialog opens without blowing up the current card height.',
        }),
      },
    },
    {
      id: 'edits-1',
      role: 'assistant',
      content: '',
      createdAt: '2026-04-05T12:07:03.000Z',
      meta: {
        provider: 'codex',
        kind: 'edits',
        structuredData: JSON.stringify({
          itemId: 'workspace_edits',
          status: 'completed',
          files: [
            {
              path: 'src/components/ChatCard.tsx',
              kind: 'modified',
              addedLines: 18,
              removedLines: 2,
              patch:
                '@@ -1,4 +1,14 @@\n-const oldValue = true\n+const newValue = true\n+const secondValue = true\n+const thirdValue = true\n+const fourthValue = true\n+const fifthValue = true\n+const sixthValue = true\n+const seventhValue = true\n+const eighthValue = true\n+const ninthValue = true\n+const tenthValue = true\n+const eleventhValue = true',
            },
          ],
        }),
      },
    },
  ]

  state.columns.push({
    id: 'col-2',
    title: 'Review Workspace',
    provider: 'claude',
    workspacePath: 'd:\\Git\\review-workspace',
    model: 'claude-opus-4-7',
    width: 420,
    cards: [
      {
        id: 'card-2',
        title: 'Draft chat',
        status: 'idle',
        size: 540,
        provider: 'claude',
        model: 'claude-opus-4-7',
        reasoningEffort: 'medium',
        draft: '',
        messages: [],
      },
    ],
  })

  return state
}

const createAttachmentPreviewState = (): AppState => {
  const state = createMockState()
  state.settings.language = 'en'
  state.columns[0]!.cards[0]!.messages = [
    {
      id: 'user-image-1',
      role: 'user',
      content: '',
      createdAt: '2026-04-05T12:08:00.000Z',
      meta: attachImagesToMessageMeta([
        {
          id: 'attachment-preview-1',
          fileName: 'design-reference.png',
          mimeType: 'image/png',
          sizeBytes: 24_576,
        },
      ]),
    },
  ]

  return state
}

const mockAppApis = async (
  page: Page,
  options?: {
    state?: AppState
    setupStatus?: SetupStatus
    slashCommands?: SlashCommand[]
  },
) => {
  await installMockElectronBridge(page)
  await page.addInitScript(() => {
    if (!window.electronAPI) {
      return
    }

    window.electronAPI.subscribeChatStream = async () => undefined
    window.electronAPI.unsubscribeChatStream = async () => undefined
  })

  let state = options?.state ?? createMockState()
  const setupStatus: SetupStatus = options?.setupStatus ?? {
    state: 'idle',
    logs: [],
  }
  const slashCommands = options?.slashCommands ?? []

  await page.route('**/api/state', async (route) => {
    const request = route.request()

    if (request.method() === 'GET') {
      await route.fulfill({ json: createPlaywrightState(state) })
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
    await route.fulfill({ json: setupStatus })
  })

  await page.route('**/api/slash-commands', async (route) => {
    await route.fulfill({ json: slashCommands })
  })
}

const mockMissingEnvironmentStatus = async (page: Page) => {
  await page.route('**/api/onboarding/status', async (route) => {
    await route.fulfill({
      json: {
        environment: {
          ready: false,
          checks: [
            { id: 'git', label: 'Git', available: false },
            { id: 'node', label: 'Node.js', available: true },
            { id: 'claude', label: 'Claude CLI', available: true },
            { id: 'codex', label: 'Codex CLI', available: false },
          ],
        },
        ccSwitch: {
          available: false,
        },
      },
    })
  })
}

const installMockMusicApis = async (page: Page) => {
  await page.addInitScript((coverBase64) => {
    const coverUrl = `data:image/gif;base64,${coverBase64}`
    const tracks = Array.from({ length: 5 }, (_, index) => ({
      id: 1000 + index,
      name: `Track ${index + 1}`,
      artists: [`Artist ${index + 1}`],
      artistEntries: [{ id: 2000 + index, name: `Artist ${index + 1}` }],
      album: 'Regression Album',
      albumId: 3000,
      albumCoverUrl: coverUrl,
      durationMs: 180000 + index * 1000,
      position: index + 1,
    }))

    window.electronAPI = {
      ...window.electronAPI,
      fetchMusicLoginStatus: async () => ({
        authenticated: true,
        userId: 7,
        nickname: 'Regression DJ',
        avatarUrl: '',
      }),
      fetchMusicPlaylists: async () => ([
        {
          id: 11,
          sourcePlaylistId: 11,
          name: 'Late Night Shipping',
          trackCount: tracks.length,
          coverUrl,
          specialType: 0,
          subscribed: false,
          creatorId: 7,
          creatorName: 'Regression DJ',
          description: '',
          playCount: 0,
          copywriter: '',
          exploreSourceLabel: '',
          isExplore: false,
        },
      ]),
      fetchMusicPlaylistTracks: async () => tracks,
      fetchMusicExplorePlaylists: async () => [],
      musicLogout: async () => undefined,
      getMusicSongUrl: async () => ({
        url: null,
        level: 'standard',
        streamDurationMs: 0,
        previewStartMs: 0,
        previewEndMs: 0,
        fee: 0,
        code: 200,
        freeTrialInfo: null,
      }),
      recordMusicPlay: async () => 1,
    }
  }, tinyGifBase64)
}

const mountThemeFixtures = async (page: Page) => {
  await page.evaluate(() => {
    document.getElementById('theme-fixtures')?.remove()

    const root = document.createElement('div')
    root.id = 'theme-fixtures'
    root.setAttribute('aria-hidden', 'true')
    root.style.cssText = [
      'position: fixed',
      'left: -9999px',
      'top: 0',
      'width: 260px',
      'display: grid',
      'gap: 12px',
      'pointer-events: none',
      'z-index: -1',
    ].join(';')
    root.innerHTML = `
      <div class="empty-card" id="fixture-empty-card">
        <div class="eyebrow">Empty</div>
        <h3 id="fixture-empty-title">Drop a card here</h3>
        <p id="fixture-empty-copy">Drag a card into this lane to keep working.</p>
      </div>
      <div class="empty-card is-drop-target" id="fixture-empty-card-active">
        <div class="eyebrow">Empty</div>
        <h3>Drop a card here</h3>
        <p>Drag a card into this lane to keep working.</p>
      </div>
      <div class="lane-drop-zone is-active" id="fixture-lane-drop-zone"></div>
      <input class="control control-title" id="fixture-control-title" value="Theme-safe title" />
      <div class="slash-command-menu" id="fixture-slash-menu">
        <button type="button" class="slash-command-item is-selected" id="fixture-slash-item">
          <span class="slash-command-header">
            <span class="slash-command-name">/status</span>
            <span class="slash-command-badges">
              <span class="slash-command-badge is-native">Native</span>
            </span>
          </span>
          <span class="slash-command-description">Show workspace status</span>
        </button>
        <button type="button" class="slash-command-item" id="fixture-slash-skill-item">
          <span class="slash-command-header">
            <span class="slash-command-name">/check-all</span>
            <span class="slash-command-badges">
              <span class="slash-command-badge is-skill">Skill</span>
              <span class="slash-command-badge is-provider-codex">Codex</span>
            </span>
          </span>
          <span class="slash-command-description">
            Run Chill Vibe&apos;s exhaustive repo-local verification flow without exploding the menu layout.
          </span>
        </button>
      </div>
      <div class="message-content" id="fixture-message-content">
        <div class="message-attachment-list">
          <a class="message-attachment-frame" id="fixture-message-attachment" href="#">
            <img
              class="message-attachment-image"
              alt="Pasted image 1"
              src="data:image/gif;base64,R0lGODlhAQABAPAAAP///wAAACH5BAAAAAAALAAAAAABAAEAAAICRAEAOw=="
            />
          </a>
        </div>
      </div>
      <div class="composer-attachment-list">
        <div class="composer-attachment-item" id="fixture-composer-attachment">
          <img
            class="composer-attachment-image"
            alt="Pasted image 1"
            src="data:image/gif;base64,R0lGODlhAQABAPAAAP///wAAACH5BAAAAAAALAAAAAABAAEAAAICRAEAOw=="
          />
          <button type="button" class="composer-attachment-remove" id="fixture-composer-remove">x</button>
        </div>
      </div>
      <div class="composer-attachment-note" id="fixture-composer-note">
        1 pasted image ready to send with the next message.
      </div>
    `

    document.body.appendChild(root)
  })
}

test('theme toggle applies dark and light surfaces consistently', async ({ page }) => {
  await mockAppApis(page, { state: createOverflowStructuredState() })
  await page.goto(appUrl)
  await page.locator('.card-shell').first().waitFor()
  await mountThemeFixtures(page)

  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
  const cardShell = page.locator('.card-shell').first()
  const cardHeader = page.locator('.composer-input-row').first()

  const readCardBackgroundValue = async () =>
    readComputedValue(cardShell, 'background-color')

  const readCardBackgroundImage = async () =>
    readComputedValue(cardShell, 'background-image')

  const readCardHeaderBackground = async () =>
    readComputedRgb(cardHeader, 'background-color')

  const readCardHeaderBackgroundValue = async () =>
    readComputedValue(cardHeader, 'background-color')

  const readPageBackground = async () =>
    readComputedRgb(page.locator('body'), 'background-color')

  const readPageBackgroundImage = async () =>
    readComputedValue(page.locator('body'), 'background-image')

  const readPrimaryButtonBackgroundImage = async () =>
    readComputedValue(page.locator('.icon-button.is-primary').first(), 'background-image')

  const readSelectBackground = async () =>
    readComputedRgb(page.locator('.model-select').first(), 'background-color')

  const readReasoningBackground = async () => {
    await page.locator('.composer-settings-trigger').first().click()
    await page.locator('.composer-settings-menu').first().waitFor()
    const result = await readComputedRgb(page.locator('.reasoning-select').first(), 'background-color')
    await page.keyboard.press('Escape')
    return result
  }

  const readAddWorkspaceButtonBackground = async () =>
    readComputedValue(page.locator('.app-topbar-add-column'), 'background-color')

  const readAddWorkspaceButtonRect = async () =>
    readRect(page.locator('.app-topbar-add-column'))

  const ambienceTab = page.getByRole('tab', { name: /Chill Vibe/ })
  const routingTab = page.getByRole('tab', { name: /路由|接口|Routing/ })
  const settingsTab = page.getByRole('tab', { name: /设置|Settings/ })

  const appTopbar = page.locator('.app-topbar-frame')
  const appTopbarShell = page.locator('.app-topbar')

  const expectTopbarToStayPinned = async (themeLabel: string) => {
    const viewportSize = page.viewportSize()
    if (!viewportSize) {
      throw new Error('Expected Playwright to provide a viewport size')
    }

    const compactHeight = Math.min(viewportSize.height, 560)
    if (compactHeight !== viewportSize.height) {
      await page.setViewportSize({ width: viewportSize.width, height: compactHeight })
    }

    const initialRect = await readRect(appTopbarShell)

    const readScrollHostMetrics = () => page.evaluate(() => {
      const overflowScrollablePattern = /(auto|scroll|overlay)/
      const appShell = document.querySelector('.app-shell')
      const messageList = document.querySelector('.message-list')
      let host: HTMLElement =
        document.scrollingElement instanceof HTMLElement ? document.scrollingElement : document.documentElement
      let hostLabel = 'document'

      if (appShell instanceof HTMLElement) {
        const style = getComputedStyle(appShell)
        if (overflowScrollablePattern.test(style.overflowY) && appShell.scrollHeight > appShell.clientHeight + 1) {
          host = appShell
          hostLabel = 'app-shell'
        }
      }

      if (hostLabel === 'document' && messageList instanceof HTMLElement && messageList.scrollHeight > messageList.clientHeight + 1) {
        host = messageList
        hostLabel = 'message-list'
      }

      return {
        hostLabel,
        maxScrollTop: Math.max(host.scrollHeight - host.clientHeight, 0),
        scrollTop: host.scrollTop,
      }
    })

    const { hostLabel, maxScrollTop } = await readScrollHostMetrics()
    if (maxScrollTop <= 0) {
      const pinnedRect = await readRect(appTopbarShell)
      expect(Math.abs(pinnedRect.top), `Expected the topbar to stay pinned in ${themeLabel} theme (found ${hostLabel})`).toBeLessThanOrEqual(1)
      expect(Math.abs(pinnedRect.top - initialRect.top)).toBeLessThanOrEqual(1)

      if (compactHeight !== viewportSize.height) {
        await page.setViewportSize(viewportSize)
      }

      return
    }

    await page.evaluate(() => {
      const overflowScrollablePattern = /(auto|scroll|overlay)/
      const appShell = document.querySelector('.app-shell')
      const messageList = document.querySelector('.message-list')
      let host: HTMLElement =
        document.scrollingElement instanceof HTMLElement ? document.scrollingElement : document.documentElement

      if (appShell instanceof HTMLElement) {
        const style = getComputedStyle(appShell)
        if (overflowScrollablePattern.test(style.overflowY) && appShell.scrollHeight > appShell.clientHeight + 1) {
          host = appShell
        }
      }

      if (messageList instanceof HTMLElement && messageList.scrollHeight > messageList.clientHeight + 1 && host === document.documentElement) {
        host = messageList
      }

      host.scrollTop = Math.min(Math.max(host.scrollHeight - host.clientHeight, 0), 320)
    })

    await expect.poll(async () => (await readScrollHostMetrics()).scrollTop).toBeGreaterThan(0)

    const pinnedRect = await readRect(appTopbarShell)
    expect(Math.abs(pinnedRect.top)).toBeLessThanOrEqual(1)
    expect(Math.abs(pinnedRect.top - initialRect.top)).toBeLessThanOrEqual(1)

    await page.evaluate(() => {
      const overflowScrollablePattern = /(auto|scroll|overlay)/
      const appShell = document.querySelector('.app-shell')
      const messageList = document.querySelector('.message-list')
      let host: HTMLElement =
        document.scrollingElement instanceof HTMLElement ? document.scrollingElement : document.documentElement

      if (appShell instanceof HTMLElement) {
        const style = getComputedStyle(appShell)
        if (overflowScrollablePattern.test(style.overflowY) && appShell.scrollHeight > appShell.clientHeight + 1) {
          host = appShell
        }
      }

      if (messageList instanceof HTMLElement && messageList.scrollHeight > messageList.clientHeight + 1 && host === document.documentElement) {
        host = messageList
      }

      host.scrollTop = 0
    })
    await expect.poll(async () => (await readScrollHostMetrics()).scrollTop).toBe(0)

    if (compactHeight !== viewportSize.height) {
      await page.setViewportSize(viewportSize)
    }
  }

  await expect(page.locator('.model-select-shell .model-option-icon').first()).toBeVisible()
  await expect(ambienceTab).toHaveAttribute('aria-selected', 'true')
  await expect(page.locator('#app-panel-ambience')).toBeVisible()
  await expect(page.locator('#app-panel-routing')).toBeHidden()
  await expect(page.locator('#app-panel-settings')).toBeHidden()

  const darkEmptyBackground = await readComputedRgb(page.locator('#fixture-empty-card'), 'background-color')
  const darkEmptyActiveBackground = await readComputedRgb(page.locator('#fixture-empty-card-active'), 'background-color')
  const darkEmptyTitle = await readComputedRgb(page.locator('#fixture-empty-title'), 'color')
  const darkEmptyCopy = await readComputedRgb(page.locator('#fixture-empty-copy'), 'color')
  const darkLaneDropBackground = await readComputedRgb(page.locator('#fixture-lane-drop-zone'), 'background-color')
  const darkLaneDropBorder = await readComputedRgb(page.locator('#fixture-lane-drop-zone'), 'border-top-color')
  const darkSlashMenuBackground = await readComputedRgb(page.locator('#fixture-slash-menu'), 'background-color')
  const darkControlTitleBackground = await readComputedRgb(page.locator('#fixture-control-title'), 'background-color')
  const darkMessageAttachmentBackgroundImage = await readComputedValue(
    page.locator('#fixture-message-attachment'),
    'background-image',
  )
  const darkComposerAttachmentBackground = await readComputedRgb(
    page.locator('#fixture-composer-attachment'),
    'background-color',
  )
  const darkComposerNoteBackground = await readComputedRgb(page.locator('#fixture-composer-note'), 'background-color')
  const darkAddWorkspaceButtonBackground = await readAddWorkspaceButtonBackground()
  const darkAddWorkspaceButtonRect = await readAddWorkspaceButtonRect()

  const darkCardBackgroundValue = await readCardBackgroundValue()
  const darkCardBackgroundImage = await readCardBackgroundImage()
  const darkCardHeaderBackground = await readCardHeaderBackground()
  await cardHeader.hover()
  await expect.poll(() => cardHeader.evaluate((node) => node.matches(':hover'))).toBeTruthy()
  await expect.poll(async () => isTransparentColor(await readCardHeaderBackgroundValue())).toBeFalsy()
  const darkCardHeaderHoverBackground = await readCardHeaderBackground()
  await page.locator('body').hover()
  const darkPageBackground = await readPageBackground()
  const darkPageBackgroundImage = await readPageBackgroundImage()
  const darkPrimaryButtonBackgroundImage = await readPrimaryButtonBackgroundImage()
  const darkSelectBackground = await readSelectBackground()
  const darkReasoningBackground = await readReasoningBackground()
  const darkModelIconColor = await readComputedRgb(
    page.locator('.model-select-shell .model-option-icon').first(),
    'color',
  )
  const darkTopbarBackground = await readComputedRgb(appTopbar, 'background-color')
  const darkInactiveTabBackground = await readComputedRgb(routingTab, 'background-color')
  const darkActiveTabBackground = await readComputedRgb(ambienceTab, 'background-color')
  const darkTopbarRect = await readRect(appTopbar)

  expect(isTransparentColor(darkCardBackgroundValue)).toBeTruthy()
  expect(darkCardBackgroundImage).toBe('none')
  expect(maxChannel(darkCardHeaderBackground)).toBeLessThan(90)
  expect(maxChannel(darkPageBackground)).toBeLessThan(80)
  expect(darkPageBackgroundImage).toBe('none')
  expect(darkPrimaryButtonBackgroundImage).toBe('none')
  expect(maxChannel(darkSelectBackground)).toBeLessThan(80)
  expect(maxChannel(darkReasoningBackground)).toBeLessThan(80)
  expect(maxChannel(darkEmptyBackground)).toBeLessThan(80)
  expect(isTransparentColor(darkAddWorkspaceButtonBackground)).toBeTruthy()
  expect(maxChannel(darkSlashMenuBackground)).toBeLessThan(80)
  expect(maxChannel(darkControlTitleBackground)).toBeLessThan(80)
  expect(darkMessageAttachmentBackgroundImage).not.toBe('none')
  expect(maxChannel(darkComposerAttachmentBackground)).toBeLessThan(80)
  expect(maxChannel(darkComposerNoteBackground)).toBeLessThan(80)
  expect(maxChannel(darkTopbarBackground)).toBeLessThan(80)
  expect(maxChannel(darkInactiveTabBackground)).toBeLessThan(80)
  expect(darkAddWorkspaceButtonRect.height).toBeLessThan(80)
  expect(Math.abs(darkAddWorkspaceButtonRect.width - darkAddWorkspaceButtonRect.height)).toBeLessThan(6)
  expect(lacksGreenCast(darkPageBackground)).toBeTruthy()
  expect(lacksGreenCast(darkSelectBackground)).toBeTruthy()
  expect(lacksGreenCast(darkReasoningBackground)).toBeTruthy()
  expect(lacksGreenCast(darkEmptyBackground)).toBeTruthy()
  expect(lacksGreenCast(darkSlashMenuBackground)).toBeTruthy()
  expect(lacksGreenCast(darkControlTitleBackground)).toBeTruthy()
  expect(lacksGreenCast(darkComposerAttachmentBackground)).toBeTruthy()
  expect(lacksGreenCast(darkComposerNoteBackground)).toBeTruthy()
  expect(lacksGreenCast(darkModelIconColor)).toBeTruthy()
  expect(lacksGreenCast(darkTopbarBackground)).toBeTruthy()
  expect(lacksGreenCast(darkInactiveTabBackground)).toBeTruthy()
  expect(isTransparentColor(await readCardHeaderBackgroundValue())).toBeFalsy()
  expect(maxChannel(darkCardHeaderBackground)).toBeLessThan(90)
  expect(darkCardHeaderHoverBackground).toEqual(darkCardHeaderBackground)
  expect(maxChannel(darkEmptyTitle)).toBeGreaterThan(maxChannel(darkEmptyCopy))
  expect(isBlueTint(darkEmptyActiveBackground)).toBeTruthy()
  expect(isBlueTint(darkLaneDropBackground)).toBeTruthy()
  expect(darkActiveTabBackground).toEqual(darkTopbarBackground)
  expect(maxChannel(darkLaneDropBorder)).toBeGreaterThan(150)
  expect(darkTopbarRect.height).toBeGreaterThanOrEqual(34)
  expect(darkTopbarRect.height).toBeLessThanOrEqual(42)
  expect(await readComputedValue(appTopbarShell, 'position')).toBe('sticky')
  await expectTopbarToStayPinned('dark')
  await expect(appTopbar).toHaveScreenshot('app-titlebar-dark.png', {
    animations: 'disabled',
  })

  const slashMenuOverflowY = await readComputedValue(page.locator('#fixture-slash-menu'), 'overflow-y')
  expect(slashMenuOverflowY).toBe('auto')

  await settingsTab.click()
  await expect(settingsTab).toHaveAttribute('aria-selected', 'true')
  await expect(page.locator('#app-panel-ambience')).toBeHidden()
  await expect(page.locator('#app-panel-routing')).toBeHidden()
  await expect(page.locator('#app-panel-settings')).toBeVisible()
  await revealSettingsItem(page, 'typography')
  await expect(page.locator('#line-height-range')).toHaveAttribute('min', `${minLineHeightScale}`)
  const scopedDarkThemeButton = page.locator('#app-panel-settings').getByRole('button', {
    name: /\u6df1\u8272|Dark/,
  })
  const scopedLightThemeButton = page.locator('#app-panel-settings').getByRole('button', {
    name: /\u6d45\u8272|Light/,
  })
  const scopedDarkProxyToggleTrack = page.locator('#app-panel-routing .toggle-switch-track').first()
  const darkActiveThemeChipBackgroundImage = await readComputedValue(
    scopedDarkThemeButton,
    'background-image',
  )
  let darkProxyEnabledBackgroundImage = 'none'
  const darkLanguageSelectBackground = await readComputedRgb(
    page.locator('#language-select'),
    'background-color',
  )
  await revealSettingsItem(page, 'model-behavior')
  await expect(page.locator('.settings-field-icon')).toHaveCount(4)
  const darkSettingsModelIconColor = await readComputedRgb(page.locator('.settings-field-icon').first(), 'color')
  expect(darkActiveThemeChipBackgroundImage).toBe('none')
  expect(darkProxyEnabledBackgroundImage).toBe('none')
  expect(maxChannel(darkLanguageSelectBackground)).toBeLessThan(80)
  expect(lacksGreenCast(darkLanguageSelectBackground)).toBeTruthy()
  expect(lacksGreenCast(darkSettingsModelIconColor)).toBeTruthy()
  await routingTab.click()
  await expect(routingTab).toHaveAttribute('aria-selected', 'true')
  await expect(page.locator('#app-panel-ambience')).toBeHidden()
  await expect(page.locator('#app-panel-routing')).toBeVisible()
  await expect(page.locator('#app-panel-settings')).toBeHidden()
  await expect(scopedDarkProxyToggleTrack).toBeVisible()
  darkProxyEnabledBackgroundImage = await readComputedValue(
    scopedDarkProxyToggleTrack,
    'background-image',
  )
  expect(darkProxyEnabledBackgroundImage).toBe('none')
  const darkSwitchPanelBackground = await readComputedRgb(page.locator('.switch-panel'), 'background-color')
  const darkSwitchProfileBackground = await readComputedRgb(
    page.locator('.provider-profile-card').first(),
    'background-color',
  )
  expect(maxChannel(darkSwitchPanelBackground)).toBeLessThan(80)
  expect(maxChannel(darkSwitchProfileBackground)).toBeLessThan(80)
  expect(lacksGreenCast(darkSwitchPanelBackground)).toBeTruthy()
  expect(lacksGreenCast(darkSwitchProfileBackground)).toBeTruthy()
  await settingsTab.click()
  await revealSettingsItem(page, 'language-theme')
  await scopedLightThemeButton.click()
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light')
  await expect.poll(async () => isTransparentColor(await readCardHeaderBackgroundValue())).toBeFalsy()
  const lightActiveThemeChipBackgroundImage = await readComputedValue(
    scopedLightThemeButton,
    'background-image',
  )
  let lightProxyEnabledBackgroundImage = 'none'
  await expect
    .poll(async () => maxChannel(await readComputedRgb(page.locator('#language-select'), 'background-color')))
    .toBeGreaterThan(180)
  const lightLanguageSelectBackground = await readComputedRgb(
    page.locator('#language-select'),
    'background-color',
  )
  await ambienceTab.click()
  await expect(ambienceTab).toHaveAttribute('aria-selected', 'true')
  await expect(page.locator('#app-panel-ambience')).toBeVisible()
  await expect(page.locator('#app-panel-routing')).toBeHidden()
  await expect(page.locator('#app-panel-settings')).toBeHidden()

  const lightCardBackgroundValue = await readCardBackgroundValue()
  const lightCardBackgroundImage = await readCardBackgroundImage()
  const lightCardHeaderBackground = await readCardHeaderBackground()
  await cardHeader.hover()
  await expect.poll(() => cardHeader.evaluate((node) => node.matches(':hover'))).toBeTruthy()
  await expect.poll(async () => isTransparentColor(await readCardHeaderBackgroundValue())).toBeFalsy()
  const lightCardHeaderHoverBackground = await readCardHeaderBackground()
  await page.locator('body').hover()
  const lightPageBackground = await readPageBackground()
  const lightPageBackgroundImage = await readPageBackgroundImage()
  const lightPrimaryButtonBackgroundImage = await readPrimaryButtonBackgroundImage()
  const lightSelectBackground = await readSelectBackground()
  const lightReasoningBackground = await readReasoningBackground()
  const lightEmptyBackground = await readComputedRgb(page.locator('#fixture-empty-card'), 'background-color')
  const lightEmptyActiveBackground = await readComputedRgb(page.locator('#fixture-empty-card-active'), 'background-color')
  const lightSlashMenuBackground = await readComputedRgb(page.locator('#fixture-slash-menu'), 'background-color')
  const lightControlTitleBackground = await readComputedRgb(page.locator('#fixture-control-title'), 'background-color')
  const lightMessageAttachmentBackgroundImage = await readComputedValue(
    page.locator('#fixture-message-attachment'),
    'background-image',
  )
  const lightComposerAttachmentBackground = await readComputedRgb(
    page.locator('#fixture-composer-attachment'),
    'background-color',
  )
  const lightComposerNoteBackground = await readComputedRgb(page.locator('#fixture-composer-note'), 'background-color')
  const lightAddWorkspaceButtonBackground = await readAddWorkspaceButtonBackground()
  const lightAddWorkspaceButtonRect = await readAddWorkspaceButtonRect()
  const lightTopbarBackground = await readComputedRgb(appTopbar, 'background-color')
  const lightInactiveTabBackground = await readComputedRgb(routingTab, 'background-color')
  const lightActiveTabBackground = await readComputedRgb(ambienceTab, 'background-color')
  const lightTopbarRect = await readRect(appTopbar)
  await ambienceTab.click()
  await expect(ambienceTab).toHaveAttribute('aria-selected', 'true')
  await expect(page.locator('#app-panel-ambience')).toBeVisible()
  await expect(page.locator('#app-panel-routing')).toBeHidden()
  await expect(page.locator('#app-panel-settings')).toBeHidden()

  expect(isTransparentColor(lightCardBackgroundValue)).toBeTruthy()
  expect(lightCardBackgroundImage).toBe('none')
  expect(maxChannel(lightCardHeaderBackground)).toBeGreaterThan(180)
  expect(maxChannel(lightPageBackground)).toBeGreaterThan(200)
  expect(lightPageBackgroundImage).toBe('none')
  expect(lightPrimaryButtonBackgroundImage).toBe('none')
  expect(lightActiveThemeChipBackgroundImage).toBe('none')
  expect(lightProxyEnabledBackgroundImage).toBe('none')
  expect(maxChannel(lightSelectBackground)).toBeGreaterThan(200)
  expect(maxChannel(lightReasoningBackground)).toBeGreaterThan(200)
  expect(maxChannel(lightLanguageSelectBackground)).toBeGreaterThan(180)
  expect(maxChannel(lightEmptyBackground)).toBeGreaterThan(200)
  expect(isTransparentColor(lightAddWorkspaceButtonBackground)).toBeTruthy()
  expect(maxChannel(lightSlashMenuBackground)).toBeGreaterThan(200)
  expect(maxChannel(lightControlTitleBackground)).toBeGreaterThan(180)
  expect(lightMessageAttachmentBackgroundImage).not.toBe('none')
  expect(maxChannel(lightComposerAttachmentBackground)).toBeGreaterThan(180)
  expect(maxChannel(lightComposerNoteBackground)).toBeGreaterThan(180)
  expect(maxChannel(lightTopbarBackground)).toBeGreaterThan(180)
  expect(maxChannel(lightInactiveTabBackground)).toBeGreaterThan(180)
  expect(lightTopbarRect.height).toBeGreaterThanOrEqual(34)
  expect(lightTopbarRect.height).toBeLessThanOrEqual(42)
  expect(await readComputedValue(appTopbarShell, 'position')).toBe('sticky')
  await expectTopbarToStayPinned('light')
  expect(lightAddWorkspaceButtonRect.height).toBeLessThan(80)
  expect(Math.abs(lightAddWorkspaceButtonRect.width - lightAddWorkspaceButtonRect.height)).toBeLessThan(6)
  expect(isTransparentColor(await readCardHeaderBackgroundValue())).toBeFalsy()
  expect(maxChannel(lightCardHeaderBackground)).toBeGreaterThan(180)
  expect(lightCardHeaderHoverBackground).toEqual(lightCardHeaderBackground)
  expect(isBlueTint(lightEmptyActiveBackground)).toBeTruthy()
  expect(lightActiveTabBackground).toEqual(lightTopbarBackground)
  await expect(appTopbar).toHaveScreenshot('app-titlebar-light.png', {
    animations: 'disabled',
  })

  await routingTab.click()
  await expect(page.locator('#app-panel-ambience')).toBeHidden()
  await expect(page.locator('#app-panel-routing')).toBeVisible()
  await expect(page.locator('#app-panel-settings')).toBeHidden()
  await expect(scopedDarkProxyToggleTrack).toBeVisible()
  lightProxyEnabledBackgroundImage = await readComputedValue(
    scopedDarkProxyToggleTrack,
    'background-image',
  )
  expect(lightProxyEnabledBackgroundImage).toBe('none')
  const lightSwitchPanelBackground = await readComputedRgb(page.locator('.switch-panel'), 'background-color')
  const lightSwitchProfileBackground = await readComputedRgb(
    page.locator('.provider-profile-card').first(),
    'background-color',
  )
  expect(maxChannel(lightSwitchPanelBackground)).toBeLessThan(10)
  expect(maxChannel(lightSwitchProfileBackground)).toBeGreaterThan(180)
  await settingsTab.click()

  await scopedDarkThemeButton.click()
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
  await expect.poll(async () => maxChannel(await readCardHeaderBackground())).toBeLessThan(90)
  await ambienceTab.click()
  await expect(ambienceTab).toHaveAttribute('aria-selected', 'true')
  await expect(page.locator('#app-panel-ambience')).toBeVisible()
  await expect(page.locator('#app-panel-routing')).toBeHidden()
  await expect(page.locator('#app-panel-settings')).toBeHidden()

  const restoredCardBackgroundValue = await readCardBackgroundValue()
  const restoredCardBackgroundImage = await readCardBackgroundImage()
  const restoredCardHeaderBackground = await readCardHeaderBackground()
  const restoredPageBackground = await readPageBackground()
  const restoredPageBackgroundImage = await readPageBackgroundImage()
  const restoredPrimaryButtonBackgroundImage = await readPrimaryButtonBackgroundImage()
  const restoredSelectBackground = await readSelectBackground()
  const restoredReasoningBackground = await readReasoningBackground()
  const restoredLanguageSelectBackground = await readComputedRgb(
    page.locator('#language-select'),
    'background-color',
  )
  const restoredModelIconColor = await readComputedRgb(
    page.locator('.model-select-shell .model-option-icon').first(),
    'color',
  )
  const restoredEmptyBackground = await readComputedRgb(page.locator('#fixture-empty-card'), 'background-color')
  const restoredSlashMenuBackground = await readComputedRgb(page.locator('#fixture-slash-menu'), 'background-color')
  const restoredMessageAttachmentBackgroundImage = await readComputedValue(
    page.locator('#fixture-message-attachment'),
    'background-image',
  )
  const restoredComposerAttachmentBackground = await readComputedRgb(
    page.locator('#fixture-composer-attachment'),
    'background-color',
  )
  const restoredComposerNoteBackground = await readComputedRgb(
    page.locator('#fixture-composer-note'),
    'background-color',
  )
  const restoredAddWorkspaceButtonBackground = await readAddWorkspaceButtonBackground()
  const restoredAddWorkspaceButtonRect = await readAddWorkspaceButtonRect()
  const restoredTopbarBackground = await readComputedRgb(appTopbar, 'background-color')
  const restoredInactiveTabBackground = await readComputedRgb(routingTab, 'background-color')
  const restoredActiveTabBackground = await readComputedRgb(ambienceTab, 'background-color')

  expect(isTransparentColor(restoredCardBackgroundValue)).toBeTruthy()
  expect(restoredCardBackgroundImage).toBe('none')
  expect(maxChannel(restoredCardHeaderBackground)).toBeLessThan(90)
  expect(maxChannel(restoredPageBackground)).toBeLessThan(80)
  expect(restoredPageBackgroundImage).toBe('none')
  expect(restoredPrimaryButtonBackgroundImage).toBe('none')
  expect(maxChannel(restoredSelectBackground)).toBeLessThan(80)
  expect(maxChannel(restoredReasoningBackground)).toBeLessThan(80)
  expect(maxChannel(restoredLanguageSelectBackground)).toBeLessThan(80)
  expect(maxChannel(restoredEmptyBackground)).toBeLessThan(80)
  expect(isTransparentColor(restoredAddWorkspaceButtonBackground)).toBeTruthy()
  expect(maxChannel(restoredSlashMenuBackground)).toBeLessThan(80)
  expect(restoredMessageAttachmentBackgroundImage).not.toBe('none')
  expect(maxChannel(restoredComposerAttachmentBackground)).toBeLessThan(80)
  expect(maxChannel(restoredComposerNoteBackground)).toBeLessThan(80)
  expect(maxChannel(restoredTopbarBackground)).toBeLessThan(80)
  expect(maxChannel(restoredInactiveTabBackground)).toBeLessThan(80)
  expect(restoredAddWorkspaceButtonRect.height).toBeLessThan(80)
  expect(Math.abs(restoredAddWorkspaceButtonRect.width - restoredAddWorkspaceButtonRect.height)).toBeLessThan(6)
  expect(lacksGreenCast(restoredPageBackground)).toBeTruthy()
  expect(lacksGreenCast(restoredSelectBackground)).toBeTruthy()
  expect(lacksGreenCast(restoredReasoningBackground)).toBeTruthy()
  expect(lacksGreenCast(restoredLanguageSelectBackground)).toBeTruthy()
  expect(lacksGreenCast(restoredEmptyBackground)).toBeTruthy()
  expect(lacksGreenCast(restoredSlashMenuBackground)).toBeTruthy()
  expect(lacksGreenCast(restoredComposerAttachmentBackground)).toBeTruthy()
  expect(lacksGreenCast(restoredComposerNoteBackground)).toBeTruthy()
  expect(lacksGreenCast(restoredModelIconColor)).toBeTruthy()
  expect(lacksGreenCast(restoredTopbarBackground)).toBeTruthy()
  expect(lacksGreenCast(restoredInactiveTabBackground)).toBeTruthy()
  expect(isTransparentColor(await readCardHeaderBackgroundValue())).toBeFalsy()
  expect(maxChannel(restoredCardHeaderBackground)).toBeLessThan(90)
  expect(restoredActiveTabBackground).toEqual(restoredTopbarBackground)

  await routingTab.click()
  await expect(page.locator('#app-panel-ambience')).toBeHidden()
  await expect(page.locator('#app-panel-routing')).toBeVisible()
  await expect(page.locator('#app-panel-settings')).toBeHidden()
  const restoredSwitchPanelBackground = await readComputedRgb(
    page.locator('.switch-panel'),
    'background-color',
  )
  const restoredSwitchProfileBackground = await readComputedRgb(
    page.locator('.provider-profile-card').first(),
    'background-color',
  )
  expect(maxChannel(restoredSwitchPanelBackground)).toBeLessThan(80)
  expect(maxChannel(restoredSwitchProfileBackground)).toBeLessThan(80)
  expect(lacksGreenCast(restoredSwitchPanelBackground)).toBeTruthy()
  expect(lacksGreenCast(restoredSwitchProfileBackground)).toBeTruthy()

  await page.waitForTimeout(200)
})

for (const theme of ['dark', 'light'] as const) {
  test(`slash command menu keeps skill rows tidy in ${theme} theme`, async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 820 })

    await mockAppApis(page, {
      state: createSlashMenuState(theme),
      slashCommands: createSkillHeavySlashCommands(),
    })
    await page.goto(appUrl)

    const textarea = page.locator('.pane-tab-panel.is-active .composer textarea').first()
    await expect(textarea).toBeVisible()
    await textarea.fill('/')

    const slashMenu = page.locator('.slash-command-menu').first()
    await expect(slashMenu).toBeVisible()
    await expect.poll(async () => slashMenu.locator('.slash-command-item').count()).toBe(3)
    await expect(slashMenu).toHaveScreenshot(`slash-command-skill-list-${theme}.png`, {
      animations: 'disabled',
      caret: 'hide',
    })
  })
}

test('add workspace button keeps its icon aligned with the chrome tone in both themes', async ({ page }) => {
  await mockAppApis(page)
  await page.goto(appUrl)

  const addWorkspaceButton = page.locator('.app-topbar-add-column')
  await addWorkspaceButton.waitFor()

  for (const theme of ['dark', 'light'] as const) {
    await page.evaluate((nextTheme) => {
      document.documentElement.setAttribute('data-theme', nextTheme)
    }, theme)

    await expect(page.locator('html')).toHaveAttribute('data-theme', theme)
    await expectAddLaneIconToMatchBorder(addWorkspaceButton)
    await expect(addWorkspaceButton).toHaveScreenshot(`app-topbar-add-column-${theme}.png`, {
      animations: 'disabled',
    })

    await addWorkspaceButton.hover()
    await expect.poll(() => addWorkspaceButton.evaluate((node) => node.matches(':hover'))).toBeTruthy()
    await expectAddLaneIconToMatchBorder(addWorkspaceButton)
    await page.locator('body').hover()
  }
})

test('proxy stats panel keeps the filter row readable in both themes', async ({ page }) => {
  await mockAppApis(page)
  await page.setViewportSize({ width: 1280, height: 900 })
  await page.goto(appUrl)

  const routingTab = page.getByRole('tab', { name: /\u8def\u7531|\u63a5\u53e3|Routing/ })
  const settingsTab = page.getByRole('tab', { name: /\u8bbe\u7f6e|Settings/ })
  const proxyTab = page.getByRole('button', { name: /\u81ea\u52a8\u7eed\u4f20|\u65ad\u7ebf\u7eed\u4f20|Auto-retry/ })
  const lightThemeButton = page.getByRole('button', { name: /\u6d45\u8272|Light/ })
  const proxyStatsSection = page.locator('#app-panel-routing .settings-section').filter({
    has: page.locator('.proxy-stats-filter'),
  }).first()

  await routingTab.click()
  await proxyTab.click()
  await expect(proxyStatsSection).toHaveScreenshot('proxy-stats-panel-dark.png', {
    animations: 'disabled',
  })

  await settingsTab.click()
  await lightThemeButton.click()
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light')

  await routingTab.click()
  await proxyTab.click()
  await expect(proxyStatsSection).toHaveScreenshot('proxy-stats-panel-light.png', {
    animations: 'disabled',
  })
})

test('routing providers panel keeps the same card rhythm in both themes', async ({ page }) => {
  await mockAppApis(page)
  // 中转站条目下的近 1 小时健康度（docs/specs/relay-health-and-waste B2）：Claude 那家喂 3 个请求（一次 503 重试），
  // Codex 那家没有记录——两种状态都入镜，每家同样一行、同样灰度。
  await page.addInitScript(() => {
    const now = Date.now()
    const upstream = 'https://api.anthropic.example'
    if (!window.electronAPI) {
      return
    }
    window.electronAPI.fetchProxyStats = async () => ({
        history: { requests: 3, disconnects: 1, recoverySuccesses: 1, recoveryFailures: 0 },
        currentSession: { requests: 3, disconnects: 1, recoverySuccesses: 1, recoveryFailures: 0 },
        startedAt: now - 600_000,
        entries: [
          { timestamp: now - 300_000, provider: 'claude', event: 'request', endpoint: '/v1/messages', upstream, firstTokenMs: 2_400 },
          { timestamp: now - 200_000, provider: 'claude', event: 'request', endpoint: '/v1/messages', upstream, firstTokenMs: 3_100 },
          { timestamp: now - 100_000, provider: 'claude', event: 'request', endpoint: '/v1/messages', upstream, firstTokenMs: 9_800 },
          { timestamp: now - 99_000, provider: 'claude', event: 'disconnect', endpoint: '/v1/messages', upstream },
          { timestamp: now - 98_000, provider: 'claude', event: 'recovery_success', endpoint: '/v1/messages', upstream },
        ],
    })
  })
  // \u52a0\u4e86 Gemini \u5361\u540e\u9762\u677f\u7ea6 1.36k \u9ad8\uff0c1400 \u7684\u89c6\u53e3\u4f1a\u88ab\u5916\u5c42\u6eda\u52a8\u533a\u88c1\u6389 Gemini \u5361\u5e95\u90e8\uff1b\u653e\u9ad8\u5230\u6574\u5757\u5165\u955c\u3002
  await page.setViewportSize({ width: 1280, height: 1800 })
  await page.goto(appUrl)

  const routingTab = page.getByRole('tab', { name: /\u8def\u7531|\u63a5\u53e3|Routing/ })
  const settingsTab = page.getByRole('tab', { name: /\u8bbe\u7f6e|Settings/ })
  const lightThemeButton = page.getByRole('button', { name: /\u6d45\u8272|Light/ })
  const routingPanel = page.locator('#app-panel-routing .switch-panel')

  await routingTab.click()
  await expect(routingPanel.locator('.provider-profile-health').first()).toHaveText(
    '近 1 小时 3 次请求 · 失败 25% · 首字平均 5.1 秒',
  )
  await expect(routingPanel).toHaveScreenshot('routing-panel-providers-dark.png', {
    animations: 'disabled',
  })

  await settingsTab.click()
  await lightThemeButton.click()
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light')

  await routingTab.click()
  await expect(routingPanel).toHaveScreenshot('routing-panel-providers-light.png', {
    animations: 'disabled',
  })
})

for (const theme of ['dark', 'light'] as const) {
  test(`Codex silence timeout works with both retries off in ${theme}`, async ({ page }) => {
    const state = createMockState()
    state.settings.theme = theme
    state.settings.resilientProxyEnabled = false
    state.settings.fallbackRetryEnabled = false
    await mockAppApis(page, { state })
    await page.setViewportSize({ width: 480, height: 900 })
    await page.goto(appUrl)
    await page.locator('#app-tab-routing').click()
    await page.getByRole('button', { name: '断线续传', exact: true }).click()
    const slider = page.getByRole('slider', { name: 'Codex 静默超时' })
    const row = page.locator('.settings-row').filter({ has: slider })
    await expect(slider).toBeEnabled()
    await expect(slider).toHaveValue('10')
    const presets = row.getByRole('button')
    await expect(presets).toHaveText(['3 分钟', '5 分钟', '10 分钟', '15 分钟', '30 分钟'])
    await expect(presets.nth(2)).toHaveAttribute('aria-pressed', 'true')
    const hint = row.getByRole('tooltip', { includeHidden: true })
    await expect(hint).toBeHidden()
    await expect(row).toHaveScreenshot(`codex-silence-settings-${theme}.png`, { animations: 'disabled' })
    await slider.hover()
    await expect(hint).toBeVisible()
    await expect(hint).toContainText('CLI')
    await expect(hint).toContainText('代理')
    await expect(hint).toContainText('至少多等 1 分钟')
    await page.evaluate(() => {
      if (!window.electronAPI) throw new Error('Missing desktop bridge')
      window.electronAPI.syncRuntimeSettings = async (settings) => {
        document.documentElement.dataset.syncedMinutes = String(settings.codexSilenceTimeoutMinutes)
      }
    })
    await presets.nth(1).click()
    await expect(slider).toHaveValue('5')
    await expect(presets.nth(1)).toHaveAttribute('aria-pressed', 'true')
    await slider.press('End')
    await expect(slider).toHaveValue('30')
    await slider.press('Home')
    await expect(slider).toHaveValue('1')
    const saved = page.waitForResponse((response) =>
      /\/api\/state(?:\/snapshot)?$/.test(response.url()) &&
      response.request().method() !== 'GET' &&
      response.request().postDataJSON()?.settings?.codexSilenceTimeoutMinutes === 2,
    )
    await slider.press('ArrowRight')
    await expect(slider).toHaveValue('2')
    await expect(row.locator('[aria-pressed="true"]')).toHaveCount(0)
    await expect(page.locator('html')).toHaveAttribute('data-synced-minutes', '2')
    expect((await saved).ok()).toBe(true)
    await page.reload()
    await page.locator('#app-tab-routing').click()
    await page.getByRole('button', { name: '断线续传', exact: true }).click()
    await expect(slider).toHaveValue('2')
  })
}

test('routing proxy panel keeps the same card rhythm in both themes', async ({ page }) => {
  await mockAppApis(page)
  await page.setViewportSize({ width: 1280, height: 1350 })
  await page.goto(appUrl)

  const routingTab = page.getByRole('tab', { name: /\u8def\u7531|\u63a5\u53e3|Routing/ })
  const settingsTab = page.getByRole('tab', { name: /\u8bbe\u7f6e|Settings/ })
  const proxyTab = page.getByRole('button', { name: /\u81ea\u52a8\u7eed\u4f20|\u65ad\u7ebf\u7eed\u4f20|Auto-retry/ })
  const lightThemeButton = page.getByRole('button', { name: /\u6d45\u8272|Light/ })
  const routingPanel = page.locator('#app-panel-routing .switch-panel')

  await routingTab.click()
  await proxyTab.click()
  await expect(routingPanel).toHaveScreenshot('routing-panel-proxy-dark.png', {
    animations: 'disabled',
  })

  await settingsTab.click()
  await lightThemeButton.click()
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light')

  await routingTab.click()
  await proxyTab.click()
  await expect(routingPanel).toHaveScreenshot('routing-panel-proxy-light.png', {
    animations: 'disabled',
  })
})

test('custom theme unlocks accent color with its own base appearance', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 })
  await mockAppApis(page)
  await page.goto(appUrl)
  await page.locator('.card-shell').first().waitFor()

  const settingsPanel = page.locator('#app-panel-settings')
  const themeSettings = settingsPanel.locator('.theme-settings:visible').first()
  const customThemeButton = themeSettings
    .locator(':scope > .theme-toggle .theme-chip')
    .filter({ hasText: /\u81ea\u5b9a\u4e49|Custom/ })
  const darkThemeButton = themeSettings
    .locator(':scope > .theme-toggle .theme-chip')
    .filter({ hasText: /\u6df1\u8272|Dark/ })
  const customSettings = themeSettings.locator('.theme-custom-settings')
  const lightBaseButton = customSettings
    .locator('.theme-custom-base .theme-chip')
    .filter({ hasText: /\u6d45\u8272|Light/ })
  const colorControl = customSettings.locator('.theme-color-control')
  const colorInput = colorControl.locator('input[type="color"]')
  const resetButton = colorControl.locator('.theme-color-reset')

  await page.locator('#app-tab-settings').click()
  await expect(settingsPanel).toBeVisible()

  // The built-in themes expose no accent color control.
  await expect(customSettings).toHaveCount(0)

  await customThemeButton.click()
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
  await expect(colorControl).toBeVisible()
  await expect(colorInput).toHaveValue('#2f81f7')
  await expect(resetButton).toBeDisabled()

  await colorInput.fill('#c2410c')

  await expect(colorControl).toHaveClass(/is-custom/)
  await expect(resetButton).toBeEnabled()
  await expect
    .poll(() => page.locator('html').evaluate((node) => node.style.getPropertyValue('--accent')))
    .toBe('#c2410c')
  await expect(customSettings.locator('.theme-base-picker')).toBeVisible()
  await expect(customSettings).toHaveScreenshot('custom-accent-control-dark.png', {
    animations: 'disabled',
    caret: 'hide',
  })

  await lightBaseButton.click()
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light')
  await expect
    .poll(() => page.locator('html').evaluate((node) => node.style.getPropertyValue('--accent')))
    .toBe('#c2410c')
  await expect(customSettings).toHaveScreenshot('custom-accent-control-light.png', {
    animations: 'disabled',
    caret: 'hide',
  })

  await page.setViewportSize({ width: 520, height: 820 })
  const controlBox = await colorControl.boundingBox()
  const panelBox = await settingsPanel.locator('.settings-panel:visible').first().boundingBox()
  expect(controlBox).not.toBeNull()
  expect(panelBox).not.toBeNull()
  expect(controlBox!.x).toBeGreaterThanOrEqual(panelBox!.x)
  expect(controlBox!.x + controlBox!.width).toBeLessThanOrEqual(panelBox!.x + panelBox!.width + 1)
  await expect(customSettings).toHaveScreenshot('custom-accent-control-light-narrow.png', {
    animations: 'disabled',
    caret: 'hide',
  })

  await expect
    .poll(() =>
      page.evaluate(async () => {
        const response = await fetch('/api/state')
        const saved = await response.json()
        return [
          saved.settings?.theme ?? null,
          saved.settings?.customThemeBase ?? null,
          saved.settings?.accentColor ?? null,
        ].join('|')
      }),
    )
    .toBe('custom|light|#c2410c')

  await page.reload()
  await page.locator('.card-shell').first().waitFor({ state: 'attached' })
  await page.locator('#app-tab-settings').click()
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light')
  await expect(colorInput).toHaveValue('#c2410c')
  await expect
    .poll(() => page.locator('html').evaluate((node) => node.style.getPropertyValue('--accent')))
    .toBe('#c2410c')

  await resetButton.click()
  await expect(colorControl).not.toHaveClass(/is-custom/)
  await expect(resetButton).toBeDisabled()
  await expect(colorInput).toHaveValue('#0969da')
  await expect
    .poll(() => page.locator('html').evaluate((node) => node.style.getPropertyValue('--accent')))
    .toBe('')

  // The base row exposes its own color picker: any color works as the page
  // surface and the ink template follows the picked color's brightness.
  const basePicker = customSettings.locator('.theme-base-picker input[type="color"]')
  const darkBaseButton = customSettings
    .locator('.theme-custom-base .theme-chip')
    .filter({ hasText: /深色|Dark/ })

  await basePicker.fill('#1a2b1e')
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
  await expect
    .poll(() => page.locator('html').evaluate((node) => node.style.getPropertyValue('--page-bg')))
    .toBe('#1a2b1e')
  await expect(customSettings.locator('.theme-base-color-value')).toContainText('#1a2b1e')
  await expect
    .poll(() => page.locator('#app-tab-settings').evaluate((node) => getComputedStyle(node).backgroundColor))
    .toBe('rgb(26, 43, 30)')
  await expect
    .poll(() => page.locator('html').evaluate((node) => node.style.getPropertyValue('--git-desktop-panel-bg')))
    .toBe('var(--panel-strong)')

  await basePicker.fill('#f0e8d8')
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light')
  await expect
    .poll(() => page.locator('html').evaluate((node) => node.style.getPropertyValue('--page-bg')))
    .toBe('#f0e8d8')
  await expect
    .poll(() => page.locator('#app-tab-settings').evaluate((node) => getComputedStyle(node).backgroundColor))
    .toBe('rgb(240, 232, 216)')

  await darkBaseButton.click()
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
  await expect
    .poll(() => page.locator('html').evaluate((node) => node.style.getPropertyValue('--page-bg')))
    .toBe('')
  await expect(customSettings.locator('.theme-base-color-value')).toHaveCount(0)

  // Leaving the custom theme hides the accent controls and drops the override.
  await colorInput.fill('#c2410c')
  await expect
    .poll(() => page.locator('html').evaluate((node) => node.style.getPropertyValue('--accent')))
    .toBe('#c2410c')
  await darkThemeButton.click()
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
  await expect(customSettings).toHaveCount(0)
  await expect
    .poll(() => page.locator('html').evaluate((node) => node.style.getPropertyValue('--accent')))
    .toBe('')
})

test('language setting updates the interface copy in both themes', async ({ page }) => {
  await mockAppApis(page)
  await page.goto(appUrl)
  await page.locator('.card-shell').first().waitFor()
  const settingsPanel = page.locator('#app-panel-settings')
  const languageSelect = settingsPanel.locator('#language-select')

  await page.locator('#app-tab-settings').click()
  await expect(settingsPanel).toBeVisible()
  await expect(page.locator('html')).toHaveAttribute('lang', 'zh-CN')
  await expect
    .poll(async () =>
      languageSelect.evaluate((node) =>
        Array.from((node as HTMLSelectElement).options).map((option) => option.text.trim()),
      ),
    )
    .toEqual(['\u{1F1E8}\u{1F1F3} \u4E2D\u6587', '\u{1F1FA}\u{1F1F8} English'])
  await expect.poll(() => languageSelect.inputValue()).toBe('zh-CN')
  await expect(page.getByRole('heading', { name: '\u754C\u9762\u548C\u8BF7\u6C42\u8BBE\u7F6E' })).toBeVisible()

  await languageSelect.selectOption('en')
  await expect(page.locator('html')).toHaveAttribute('lang', 'en')
  await expect(page.locator('#app-tab-settings')).toHaveAttribute('aria-selected', 'true')
  await expect(page.getByRole('heading', { name: 'Interface and request settings' })).toBeVisible()
  await expect(settingsPanel).toContainText('Connect account')
  await page
    .locator('#app-panel-settings .theme-chip')
    .first()
    .evaluate((node) => (node as HTMLButtonElement).click())
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light')

  await page.locator('#app-tab-settings').click()
  await expect(settingsPanel).toBeVisible()
  await languageSelect.selectOption('zh-CN')
  await expect(page.locator('html')).toHaveAttribute('lang', 'zh-CN')
  await page.locator('#app-tab-settings').click()
  await expect(settingsPanel).toBeVisible()
  await expect(settingsPanel).toContainText('\u754C\u9762\u548C\u8BF7\u6C42\u8BBE\u7F6E')
  await expect(settingsPanel).toContainText('\u6D45\u8272')
  await expect(settingsPanel).toContainText('\u6DF1\u8272')
  await expect(settingsPanel).toContainText('连接账号')
})

for (const scenario of [
  {
    language: 'zh-CN' as const,
    theme: 'dark' as const,
    label: '跨 CLI Skill 互相复用',
    note: '启用后，斜杠菜单和实际 AI 运行都可以复用当前工作区或用户目录里的 .codex/skills、.claude/skills 和 .gemini/skills，不用复制多份。',
    snapshot: 'interface-request-settings-group-dark.png',
  },
  {
    language: 'en' as const,
    theme: 'light' as const,
    label: 'Reuse skills across CLIs',
    note: 'When enabled, slash menus and provider runs can reuse .codex/skills, .claude/skills, and .gemini/skills from the current workspace or user home without copying them.',
    snapshot: 'interface-request-settings-group-light.png',
  },
]) {
  test(`interface settings expose cross-provider skill reuse in ${scenario.theme} theme`, async ({
    page,
  }) => {
    const state = createMockState()
    state.settings.language = scenario.language
    state.settings.theme = scenario.theme

    await mockAppApis(page, { state })
    await page.goto(appUrl)
    await page.locator('.card-shell').first().waitFor()

    const settingsTab = page.getByRole('tab', { name: /设置|Settings/ })
    const settingsPanel = page.locator('#app-panel-settings')
    const crossProviderSkillToggle = settingsPanel.locator('#cross-provider-skill-reuse-toggle:visible').first()
    const interfaceSettingsGroup = settingsPanel
      .locator('.settings-group:visible')
      .filter({ hasText: scenario.label })
      .first()

    await settingsTab.click()
    await expect(settingsPanel).toBeVisible()
    await revealSettingsItem(page, 'model-behavior')
    await expect(page.locator('html')).toHaveAttribute('lang', scenario.language)
    await expect(page.locator('html')).toHaveAttribute('data-theme', scenario.theme)
    await expect(crossProviderSkillToggle).toBeChecked()
    await expect(interfaceSettingsGroup).toContainText(scenario.label)
    await expect(interfaceSettingsGroup).toContainText(scenario.note)
    await expect(interfaceSettingsGroup).toHaveScreenshot(scenario.snapshot, {
      animations: 'disabled',
      caret: 'hide',
    })
  })
}

for (const theme of ['dark', 'light'] as const) {
  // 2026-10-17 用户填 claude-sonnet-5-5 仍被写死发给 Codex：标签与 Git 卡真实路由同一个判据。
  test(`Git card AI model shows the CLI detected from the model name in ${theme} theme`, async ({ page }) => {
    const state = createMockState()
    state.settings.language = theme === 'dark' ? 'zh-CN' : 'en'
    state.settings.theme = theme
    state.settings.gitAgentModel = 'claude-sonnet-5-5 high'

    await mockAppApis(page, { state })
    await page.goto(appUrl)
    await page.locator('.card-shell').first().waitFor()

    await page.locator('#app-tab-settings').click()
    await revealSettingsItem(page, 'model-behavior')
    const input = page.locator('#app-panel-settings #git-agent-model-input:visible').first()
    const field = page.locator('#app-panel-settings label.settings-field[for="git-agent-model-input"]:visible').first()
    const tag = field.locator('.git-agent-model-provider-tag')

    await expect(tag).toHaveText('Claude CLI')
    await expect(field).toHaveScreenshot(`git-agent-model-provider-tag-${theme}.png`, {
      animations: 'disabled',
      caret: 'hide',
    })

    await input.fill('gemini-3.8-flash')
    await expect(tag).toHaveText('Gemini CLI')
    await input.fill('deepseek-v3 low')
    await expect(tag).toHaveText('Codex CLI')
  })
}

for (const theme of ['dark', 'light'] as const) {
  // docs/specs/model-picker-customization：按 provider 分组的勾选网格、下架标签、自定义项行与草稿行。
  test(`model picker settings group renders in ${theme} theme`, async ({ page }) => {
    const state = createMockState()
    state.settings.language = theme === 'dark' ? 'zh-CN' : 'en'
    state.settings.theme = theme
    state.settings.modelPickerVisibility = { 'codex:gpt-6-astra': false, 'claude:claude-sonnet-5': true }
    state.settings.modelPickerCustomModels = [
      { id: 'c1', provider: 'codex', model: 'deepseek-v4', label: 'DeepSeek V4' },
    ]

    await page.setViewportSize({ width: 1280, height: 1200 })
    await mockAppApis(page, { state })
    await page.goto(appUrl)
    await page.locator('.card-shell').first().waitFor()

    await page.locator('#app-tab-settings').click()
    const item = await revealSettingsItem(page, 'model-picker')
    const section = item.getByTestId('model-picker-settings')
    await expect(section.locator('[data-model-picker-key="codex:gpt-6-astra"]')).not.toBeChecked()
    await expect(section.locator('.model-picker-custom-row')).toContainText('deepseek-v4')
    await section.locator('.model-picker-custom-draft').getByRole('textbox').first().fill('bad name')
    await expect(section.locator('.model-picker-draft-error')).toBeVisible()
    await page.mouse.move(0, 0)
    await expect(item).toHaveScreenshot(`model-picker-settings-${theme}.png`, {
      animations: 'disabled',
      caret: 'hide',
    })
  })
}

for (const theme of ['dark', 'light'] as const) {
  // docs/specs/pin-new-session-defaults：「只管这一张」开关 + 按 provider 分组的「模型 | 档位」表，默认模型带标签。
  test(`reasoning defaults settings group renders in ${theme} theme`, async ({ page }) => {
    const state = createMockState()
    state.settings.language = theme === 'dark' ? 'zh-CN' : 'en'
    state.settings.theme = theme
    state.settings.pinNewSessionDefaults = true
    state.settings.modelReasoningEfforts = {
      ...state.settings.modelReasoningEfforts,
      claude: { ...state.settings.modelReasoningEfforts.claude, 'claude-fable-5-2': 'max' },
    }

    await page.setViewportSize({ width: 1280, height: 1200 })
    await mockAppApis(page, { state })
    await page.goto(appUrl)
    await page.locator('.card-shell').first().waitFor()

    await page.locator('#app-tab-settings').click()
    const item = await revealSettingsItem(page, 'reasoning-defaults')
    const section = item.getByTestId('reasoning-defaults-settings')
    await expect(section.locator('#pin-new-session-defaults')).toBeChecked()
    await expect(section.locator('[data-reasoning-default-model="claude-fable-5-2"]')).toHaveValue('max')
    await page.mouse.move(0, 0)
    await expect(item).toHaveScreenshot(`reasoning-defaults-settings-${theme}.png`, {
      animations: 'disabled',
      caret: 'hide',
    })

    // 关掉开关表就收起：10-10 用户删过「卡上一调就被覆盖」的全局档位下拉，关着时它没有说了算的份。
    await section.locator('#pin-new-session-defaults').uncheck()
    await expect(section.locator('.reasoning-defaults-grid')).toHaveCount(0)
    // 刚点过的开关还持有焦点，会把悬停说明弹出来；截的是收起后的常态。
    await section.locator('#pin-new-session-defaults').blur()
    await page.mouse.move(0, 0)
    await expect(item).toHaveScreenshot(`reasoning-defaults-settings-off-${theme}.png`, {
      animations: 'disabled',
      caret: 'hide',
    })
  })
}

for (const theme of ['dark', 'light'] as const) {
  // docs/specs/context-usage-auto-compact：默认开、默认 80%；阈值滑块只在开着时出现。
  test(`auto compact settings group renders in ${theme} theme`, async ({ page }) => {
    const state = createMockState()
    state.settings.language = theme === 'dark' ? 'zh-CN' : 'en'
    state.settings.theme = theme

    await page.setViewportSize({ width: 1280, height: 1200 })
    await mockAppApis(page, { state })
    await page.goto(appUrl)
    await page.locator('.card-shell').first().waitFor()

    await page.locator('#app-tab-settings').click()
    const item = await revealSettingsItem(page, 'auto-compact')
    const section = item.getByTestId('auto-compact-settings')
    const toggle = section.locator('#auto-compact-toggle')
    const threshold = section.locator('#auto-compact-threshold')
    await expect(toggle).toBeChecked()
    await expect(threshold).toHaveValue('80')
    await page.mouse.move(0, 0)
    await expect(item).toHaveScreenshot(`auto-compact-settings-${theme}.png`, {
      animations: 'disabled',
      caret: 'hide',
    })

    // 滑块一格 5%，旁边的数字跟着走。
    await threshold.press('ArrowLeft')
    await expect(threshold).toHaveValue('75')
    await expect(section.locator('.settings-row-copy span')).toHaveText('75%')

    // 关掉开关滑块就收起：关着时这个比例不管事。
    await toggle.uncheck()
    await expect(threshold).toHaveCount(0)
    // 刚点过的开关还持有焦点，会把悬停说明弹出来；截的是收起后的常态。
    await toggle.blur()
    await page.mouse.move(0, 0)
    await expect(item).toHaveScreenshot(`auto-compact-settings-off-${theme}.png`, {
      animations: 'disabled',
      caret: 'hide',
    })
  })
}

for (const theme of ['dark', 'light'] as const) {
  // docs/specs/jev-mcp-toggle：默认关、key 是密码框、MCP/JEV 两句人话解释常显。
  test(`JEV quick-judgment settings explain MCP and JEV in ${theme} theme`, async ({ page }) => {
    const state = createMockState()
    state.settings.language = theme === 'dark' ? 'zh-CN' : 'en'
    state.settings.theme = theme

    await page.setViewportSize({ width: 1280, height: 960 })
    await mockAppApis(page, { state })
    await page.goto(appUrl)
    await page.locator('.card-shell').first().waitFor()

    await page.locator('#app-tab-settings').click()
    const item = await revealSettingsItem(page, 'jev')
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme)
    const section = item.getByTestId('jev-settings')
    await expect(section).toContainText(theme === 'dark' ? 'MCP 是什么' : 'What is MCP')
    await expect(section).toContainText(theme === 'dark' ? 'JEV 是什么' : 'What is JEV')
    const toggle = section.locator('#settings-jev-enabled')
    await expect(toggle).not.toBeChecked()
    await expect(section.locator('#settings-jev-api-key')).toHaveAttribute('type', 'password')
    await expect(section.locator('#settings-jev-api-url')).toBeVisible()
    await expect(section.locator('.settings-hover-note')).toBeHidden()
    await expect(section).toHaveScreenshot(`jev-settings-${theme}.png`, {
      animations: 'disabled',
      caret: 'hide',
    })

    // 打开但没填 key：给一句「不会生效」的提示。
    await toggle.check()
    await expect(section).toContainText(
      theme === 'dark' ? '还没填 key' : 'No key yet',
    )
  })

  test(`Agent destructive-command protection settings stay clear in ${theme} theme`, async ({ page }) => {
    const state = createMockState()
    state.settings.language = theme === 'dark' ? 'zh-CN' : 'en'
    state.settings.theme = theme

    await page.setViewportSize({ width: 1280, height: 960 })
    await mockAppApis(page, { state })
    await page.addInitScript(() => {
      if (window.electronAPI) {
        window.electronAPI.fetchCodexManagementPolicy = async () => ({
          supported: true,
          allowedSandboxModes: ['workspace-write'],
          allowedApprovalPolicies: ['never'],
          effectiveSandboxMode: 'workspace-write',
        })
      }
    })
    await page.goto(appUrl)
    await page.locator('.card-shell').first().waitFor()

    const settingsPanel = page.locator('#app-panel-settings')
    const safetyGroupTitle = theme === 'dark' ? 'Agent 安全防护' : 'Agent Safety'
    const safetyGroup = settingsPanel
      .locator('.settings-group:visible')
      .filter({ has: page.getByRole('heading', { name: safetyGroupTitle, exact: true }) })
      .first()
    const safetySettings = safetyGroup.locator('.codex-safety-settings:visible').first()

    await page.locator('#app-tab-settings').click()
    await expect(settingsPanel).toBeVisible()
    await revealSettingsItem(page, 'codex-safety')
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme)
    await expect(safetyGroup).toBeVisible()
    // 计数原为 3，但 main（eda37cf）上实测就有 4 个 checkbox —— 那笔 3 是历史遗留的
    // 陈旧计数（超管开关后加时没同步），不是本次新增开关引入的。攻形检测开关让它变 5。
    // 索引断言换成按 id 定位：新开关插在中间，.last() 这类索引依赖是静默红的温床。
    // 浏览器控制（computer use）开关让它变 6，桌面操控开关让它变 7，AI 内存预算让它变 8，自信关闭让它变 9；
    // 784b0b6 把自信关闭搬去独立一节，回到 8（这里的计数当时没跟着改）。
    await expect(safetySettings.locator('input[type="checkbox"]')).toHaveCount(8)
    // AI 内存预算默认关闭、阈值收起；打开后只有两条内存线，默认 8 GB / 8 GB
    // （2026-11-29 去掉「大进程上限」，docs/specs/agent-memory-budget）。
    const memoryBudgetToggle = safetySettings.locator('input[id$="-memory-budget"]')
    await expect(memoryBudgetToggle).not.toBeChecked()
    await expect(safetySettings.locator('.memory-budget-fields')).toHaveCount(0)
    await memoryBudgetToggle.check()
    await expect(safetySettings.locator('input[id$="-memory-budget-min-free"]')).toHaveValue('8')
    await expect(safetySettings.locator('input[id$="-memory-budget-min-commit"]')).toHaveValue('8')
    // 2026-12-04 加整机 CPU 上限，默认 90%。
    await expect(safetySettings.locator('input[id$="-memory-budget-max-cpu"]')).toHaveValue('90')
    await expect(safetySettings.locator('.memory-budget-fields input')).toHaveCount(3)
    await expect(safetySettings.locator('input[id$="-memory-budget-max-heavy"]')).toHaveCount(0)
    await memoryBudgetToggle.uncheck()
    // 勾选后焦点留在开关上，悬停说明会一直盖住其它行；截图前把焦点拿走。
    await memoryBudgetToggle.blur()
    await expect(safetySettings).toContainText(
      theme === 'dark'
        ? 'AI 资源预算：内存或 CPU 紧张时暂缓 Agent 的重任务'
        : 'AI resource budget: hold heavy Agent commands when memory or CPU is tight',
    )
    // 超管默认关闭、隔离主目录默认开启 —— 原断言写的是 .first()/.last() 索引，
    // 两条都对不上实际默认值（同属上面那笔陈旧计数的遗留债）。
    await expect(safetySettings.locator('input[id$="-default-admin-access"]')).not.toBeChecked()
    await expect(
      safetySettings.locator('input[id$="-agent-outside-workspace-write"]'),
    ).toBeChecked()
    await expect(safetySettings.locator('input[id$="-codex-isolated-home"]')).toBeChecked()
    // 攻形检测默认关闭，这条锁住默认值，防止以后被无声翻开。
    await expect(
      safetySettings.locator('input[id$="-attack-pattern-protection"]'),
    ).not.toBeChecked()
    // 浏览器控制默认关闭：会以用户身份操作已登录网站，必须显式打开。
    await expect(safetySettings.locator('input[id$="-computer-use"]')).not.toBeChecked()
    await expect(safetySettings).toContainText(
      theme === 'dark'
        ? '允许 Agent 使用浏览器（Computer Use）'
        : 'Allow Agent to use the browser (Computer Use)',
    )
    // 桌面操控默认关闭：会动用户真实的鼠标键盘，必须显式打开。
    await expect(safetySettings.locator('input[id$="-desktop-control"]')).not.toBeChecked()
    await expect(safetySettings).toContainText(
      theme === 'dark' ? '允许 Agent 操控电脑桌面（Windows）' : 'Allow Agent to control the desktop (Windows)',
    )
    // 自信关闭已搬去独立一节（784b0b6），不在这里。
    await expect(safetySettings.locator('input[id$="-confident-close"]')).toHaveCount(0)
    await expect(safetySettings).toContainText(
      theme === 'dark'
        ? '允许 Agent 修改项目文件夹外的文件'
        : 'Allow Agent writes outside the project folder',
    )
    await expect(safetySettings).toContainText(
      theme === 'dark' ? 'Codex 管理策略' : 'Codex managed policy',
    )
    await expect(safetySettings).toContainText(
      theme === 'dark' ? '阻止 Agent 高风险删除命令' : 'Block high-risk Agent deletion commands',
    )
    await expect(safetySettings).toContainText(
      theme === 'dark' ? '使用隔离的 Codex Agent 主目录' : 'Use an isolated Codex Agent home',
    )
    await expect(safetySettings).toContainText(
      theme === 'dark'
        ? '检测到疑似攻击形状时立即中断会话'
        : 'Stop the session when an attack shape is detected',
    )
    // Claude 子 agent 同时运行上限：数字输入框，默认 50（pitfall #518）。它让悬停说明从 8 变 9。
    await expect(safetySettings.locator('input[id$="-claude-max-subagents"]')).toHaveValue('50')
    await expect(safetySettings).toContainText(
      theme === 'dark' ? 'Claude 子 agent 同时运行上限' : 'Max concurrent Claude sub-agents',
    )
    const safetyDetails = safetySettings.locator('.settings-hover-note')
    await expect(safetyDetails).toHaveCount(9)
    await expect(safetyDetails.first()).toBeHidden()
    await safetySettings.locator('.settings-hover-detail').first().hover()
    await expect(safetyDetails.first()).toBeVisible()
    const policyRow = safetySettings.locator('.codex-management-policy-row')
    await policyRow.hover()
    await expect(safetyDetails.first()).toBeHidden()
    const [policyCopyBox, refreshButtonBox] = await Promise.all([
      policyRow.locator(':scope > span').boundingBox(),
      policyRow.getByRole('button').boundingBox(),
    ])
    expect(policyCopyBox?.width ?? 0).toBeGreaterThan(refreshButtonBox?.width ?? 0)
    await expect(safetySettings).toHaveScreenshot(`codex-safety-settings-${theme}.png`, {
      animations: 'disabled',
      caret: 'hide',
    })
  })

  test(`unsupported Codex management policy stays hidden in ${theme} theme`, async ({ page }) => {
    const state = createMockState()
    state.settings.language = theme === 'dark' ? 'zh-CN' : 'en'
    state.settings.theme = theme

    await page.setViewportSize({ width: 1280, height: 960 })
    await mockAppApis(page, { state })
    await page.addInitScript(() => {
      if (window.electronAPI) {
        window.electronAPI.fetchCodexManagementPolicy = async () => ({
          supported: false,
          allowedSandboxModes: [],
          allowedApprovalPolicies: [],
          effectiveSandboxMode: 'workspace-write',
          message: 'This Codex CLI does not expose managed requirements.',
        })
      }
    })
    await page.goto(appUrl)
    await page.locator('.card-shell').first().waitFor()
    await page.locator('#app-tab-settings').click()
    await revealSettingsItem(page, 'codex-safety')

    await expect(page.locator('.codex-management-policy-row:visible')).toHaveCount(0)
  })

  // 09-29：提示词被未知路径冲回默认后，启动时带回的 prompt-vault 存档要能在设置里一键找回。
  test(`prompt vault offer restores the custom prompt in ${theme} theme`, async ({ page }) => {
    const state = createMockState()
    state.settings.language = theme === 'dark' ? 'zh-CN' : 'en'
    state.settings.theme = theme

    await page.setViewportSize({ width: 1280, height: 960 })
    await mockAppApis(page, { state })
    await page.route('**/api/state', async (route) => {
      if (route.request().method() !== 'GET') {
        await route.fallback()
        return
      }
      await route.fulfill({
        json: {
          state: createPlaywrightState(state),
          recovery: {
            startup: null,
            recentCrash: null,
            interruptedSessions: null,
            promptVault: {
              systemPrompt: '1.说人话\n2.干就是了',
              modelPromptRules: [{ id: 'rule-1', modelMatch: 'gpt', prompt: '确认问题后直接修复' }],
              savedAt: '2026-09-20T08:00:00.000Z',
            },
          },
        },
      })
    })
    await page.goto(appUrl)
    await page.locator('.card-shell').first().waitFor()

    await page.locator('#app-tab-settings').click()
    await revealSettingsItem(page, 'system-prompt')
    const offer = page.locator('#app-panel-settings .prompt-vault-offer:visible')
    await expect(offer).toBeVisible()
    await expect(offer).toHaveScreenshot(`prompt-vault-offer-${theme}.png`, {
      animations: 'disabled',
      caret: 'hide',
    })

    await offer.getByRole('button', { name: /找回自定义提示词|Restore custom prompt/ }).click()
    await expect(page.locator('#system-prompt-input:visible')).toHaveValue('1.说人话\n2.干就是了')
    await expect(page.locator('#app-panel-settings .prompt-vault-offer')).toHaveCount(0)
  })

  test(`model prompt rules editor stays legible in ${theme} theme`, async ({ page }) => {
    const state = createMockState()
    state.settings.language = theme === 'dark' ? 'zh-CN' : 'en'
    state.settings.theme = theme
    state.settings.modelPromptRules = [
      {
        id: 'rule-claude',
        modelMatch: 'claude',
        prompt: 'Use concise review bullets for this model.',
      },
    ]

    await page.setViewportSize({ width: 1280, height: 960 })
    await mockAppApis(page, { state })
    await page.goto(appUrl)
    await page.locator('.card-shell').first().waitFor()

    const settingsPanel = page.locator('#app-panel-settings')
    const modelSettingsGroup = settingsPanel
      .locator('.settings-group:visible')
      .filter({ hasText: /基于模型的提示词|Model prompt rules/ })
      .first()

    await page.locator('#app-tab-settings').click()
    await expect(settingsPanel).toBeVisible()
    await revealSettingsItem(page, 'system-prompt')
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme)
    await expect(modelSettingsGroup).toContainText(/已配置 1 条规则|1 rule configured/)
    await expect(modelSettingsGroup.locator('.model-prompt-rules-summary')).toHaveScreenshot(
      `model-prompt-rules-summary-${theme}.png`,
      {
        animations: 'disabled',
        caret: 'hide',
      },
    )

    await modelSettingsGroup.getByRole('button', { name: /编辑规则|Edit rules/ }).click()
    const dialog = page.getByRole('dialog', { name: /基于模型的提示词|Model prompt rules/ })
    await expect(dialog).toBeVisible()
    await expect(dialog.locator('.model-prompt-rules-card')).toHaveScreenshot(
      `model-prompt-rules-dialog-${theme}.png`,
      {
        animations: 'disabled',
        caret: 'hide',
      },
    )
  })
}

// 「卡片类型」只剩工具卡；音乐/天气/白噪音/统计搬进了「系统 → 实验功能」并带「实验」标签。
test('card type and experimental settings groups keep tool toggles readable in both themes', async ({ page }) => {
  await mockAppApis(page)
  await page.goto(appUrl)
  await page.locator('.card-shell').first().waitFor()

  const settingsTab = page.getByRole('tab', { name: /设置|Settings/ })

  await settingsTab.click()
  await expect(page.locator('#app-panel-settings')).toBeVisible()
  const cardTypeSettingsGroup = await revealSettingsItem(page, 'tool-cards')
  await expect(cardTypeSettingsGroup).toContainText(/Git/)
  await expect(cardTypeSettingsGroup).toContainText(/Files|\u6587\u4ef6/)
  await expect(cardTypeSettingsGroup).toContainText(/Sticky Note|\u4fbf\u7b7e/)
  await expect(cardTypeSettingsGroup).not.toContainText(/网易云音乐|NetEase Music/)
  await expect(cardTypeSettingsGroup).toHaveScreenshot('tool-cards-settings-group-dark.png', {
    animations: 'disabled',
  })

  const experimentalGroup = await revealSettingsItem(page, 'experimental')
  await expect(experimentalGroup).toContainText(/网易云音乐|NetEase Music/)
  await expect(experimentalGroup).toContainText(/Weather|\u5929\u6c14/)
  await expect(experimentalGroup).toContainText(/White Noise|\u767d\u566a\u97f3/)
  // 统计卡 2026-11 转正为常驻卡，实验区不再有它的开关。
  await expect(experimentalGroup).not.toContainText(/Stats|统计/)
  await expect(experimentalGroup.locator('.settings-tag-experimental')).toBeVisible()
  await expect(page.getByTestId('settings-leave-alone')).toContainText(/一般不用动|Usually leave as is/)
  await expect(experimentalGroup).toHaveScreenshot('experimental-settings-group-dark.png', {
    animations: 'disabled',
  })

  await switchSettingsTheme(page, 'light')
  await expect(experimentalGroup).toContainText(/网易云音乐|NetEase Music/)
  await expect(experimentalGroup).toHaveScreenshot('experimental-settings-group-light.png', {
    animations: 'disabled',
  })
  await revealSettingsItem(page, 'tool-cards')
  await expect(cardTypeSettingsGroup).toContainText(/Git/)
  await expect(cardTypeSettingsGroup).toHaveScreenshot('tool-cards-settings-group-light.png', {
    animations: 'disabled',
  })
})

test('weather city input stays directly under the weather toggle in both themes', async ({ page }) => {
  await mockAppApis(page)
  await page.goto(appUrl)
  await page.locator('.card-shell').first().waitFor()

  const settingsTab = page.getByRole('tab', { name: /设置|Settings/ })
  const cardTypeSettingsGroup = page.locator('#settings-item-experimental')
  const weatherToggle = cardTypeSettingsGroup.locator('label.settings-toggle').filter({
    hasText: /Weather|\u5929\u6c14/,
  })
  const musicToggle = cardTypeSettingsGroup.locator('label.settings-toggle').filter({
    hasText: /\u7f51\u6613\u4e91\u97f3\u4e50|NetEase Music/,
  })
  const weatherInput = cardTypeSettingsGroup.locator('#weather-city-input')

  await settingsTab.click()
  await expect(page.locator('#app-panel-settings')).toBeVisible()
  await revealSettingsItem(page, 'experimental')
  await weatherToggle.click()
  await expect(weatherInput).toBeVisible()

  const assertWeatherInputPlacement = async () => {
    const weatherBox = await weatherToggle.boundingBox()
    const inputBox = await weatherInput.boundingBox()
    const musicBox = await musicToggle.boundingBox()

    expect(weatherBox).not.toBeNull()
    expect(inputBox).not.toBeNull()
    expect(musicBox).not.toBeNull()

    expect(inputBox!.y).toBeGreaterThan(weatherBox!.y + weatherBox!.height - 1)
    expect(inputBox!.y + inputBox!.height).toBeLessThan(musicBox!.y + 1)
  }

  await assertWeatherInputPlacement()
  await expect(cardTypeSettingsGroup).toHaveScreenshot('experimental-settings-group-weather-input-dark.png', {
    animations: 'disabled',
  })

  await switchSettingsTheme(page, 'light')
  await assertWeatherInputPlacement()
  await expect(cardTypeSettingsGroup).toHaveScreenshot('experimental-settings-group-weather-input-light.png', {
    animations: 'disabled',
  })
})

test('environment setup group highlights only missing tools in both themes', async ({ page }) => {
  await mockAppApis(page)
  await mockMissingEnvironmentStatus(page)

  await page.goto(appUrl)
  await page.locator('.card-shell').first().waitFor()

  const settingsTab = page.locator('#app-tab-settings')
  const environmentSettingsGroup = page
    .locator('#app-panel-settings .settings-group')
    .filter({ has: page.locator('.setup-missing-list') })
    .first()

  await settingsTab.click()
  await expect(page.locator('#app-panel-settings')).toBeVisible()
  await revealSettingsItem(page, 'environment')
  await expect(environmentSettingsGroup).toContainText(/Git/)
  await expect(environmentSettingsGroup).toContainText(/Codex CLI/)
  await expect(environmentSettingsGroup.getByRole('button', { name: /Install missing tools|\u4e00\u952e\u5b89\u88c5\u7f3a\u5931\u73af\u5883/ })).toBeVisible()
  await expect(environmentSettingsGroup.getByRole('button', { name: /Update CLI|\u66f4\u65b0 CLI/ })).toBeVisible()
  await expect(environmentSettingsGroup).toHaveScreenshot('environment-settings-group-dark.png', {
    animations: 'disabled',
  })

  await switchSettingsTheme(page, 'light')
  await expect(environmentSettingsGroup).toContainText(/Git/)
  await expect(environmentSettingsGroup).toContainText(/Codex CLI/)
  await expect(environmentSettingsGroup).toHaveScreenshot('environment-settings-group-light.png', {
    animations: 'disabled',
  })
})

// 2026-09-23：全绿时健康卡只占一行，不再把「基础」设置挤到屏幕下半截。
test('all-green environment health collapses into a single summary row in both themes', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 })
  await mockAppApis(page)
  await page.route('**/api/providers', async (route) => {
    await route.fulfill({
      json: [
        { provider: 'codex', available: true, command: 'codex' },
        { provider: 'claude', available: true, command: 'claude' },
      ],
    })
  })
  await page.route('**/api/cli-compat/status', async (route) => {
    const entry = (provider: string, version: string) => ({
      provider, compatibleVersion: version, installed: true, active: true,
      activeVersion: version, systemVersion: version, task: null,
    })
    await route.fulfill({ json: { entries: [entry('claude', '2.1.280'), entry('codex', '0.156.1')] } })
  })
  await page.goto(appUrl)
  await page.locator('.card-shell').first().waitFor()
  await page.locator('#app-tab-settings').click()

  const healthCard = page.getByTestId('settings-health-card')
  await expect(healthCard).toHaveClass(/is-compact/)
  await expect(healthCard.locator('.settings-health-list')).toHaveCount(0)
  const box = await healthCard.boundingBox()
  expect(box!.height).toBeLessThan(80)

  await switchSettingsTheme(page, 'dark')
  await expect(healthCard).toHaveScreenshot('settings-health-compact-dark.png', { animations: 'disabled' })
  await switchSettingsTheme(page, 'light')
  await expect(healthCard).toHaveScreenshot('settings-health-compact-light.png', { animations: 'disabled' })
})

for (const theme of ['dark', 'light'] as const) {
  test('agent settings navigation in ' + theme, async ({ page }) => {
    const state = createMockState()
    state.settings.theme = theme
    await mockAppApis(page, { state })
    await page.goto(appUrl)
    await page.locator('#app-tab-settings').click()
    await page.locator('#settings-nav-agent').click()
    const links = page.locator('.settings-section-links')
    await page.mouse.move(0, 0)
    await expect(links).toHaveScreenshot('agent-settings-links-' + theme + '.png')
    await page.setViewportSize({ width: 390, height: 844 })
    await expect(page.locator('.settings-category + .settings-health-card')).toHaveCount(1)
    await expect(links).toHaveScreenshot('agent-settings-links-narrow-' + theme + '.png')
    await links.getByText('常用消息').click()
    const title = page.locator('#settings-item-quick-messages .settings-group-title')
    await expect(title).toBeFocused()
    await expect(title).toBeInViewport()
  })
}

test('settings panel lands on the basics view with a left nav and a single column in both themes', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 1400 })
  await mockAppApis(page)
  await mockMissingEnvironmentStatus(page)
  // 健康灯同时看环境检测和 provider 状态，两边都得说 Codex 不可用它才会亮黄。
  await page.route('**/api/providers', async (route) => {
    await route.fulfill({
      json: [
        { provider: 'codex', available: false },
        { provider: 'claude', available: true, command: 'claude' },
      ],
    })
  })
  await page.goto(appUrl)
  await page.locator('.card-shell').first().waitFor()

  const settingsTab = page.locator('#app-tab-settings')
  const settingsPanel = page.locator('#app-panel-settings .settings-panel')
  const visibleGroups = settingsPanel.locator('.settings-item:visible')

  await settingsTab.click()
  await expect(settingsPanel).toBeVisible()

  // 左导航：基础 + 六个分类；落地页是「基础」，只露五项，系统提示词置顶。
  await expect(settingsPanel.locator('.settings-nav-item')).toHaveCount(7)
  await expect(settingsPanel.locator('#settings-nav-basics')).toHaveAttribute('aria-selected', 'true')
  await expect(visibleGroups).toHaveCount(5)
  await expect(visibleGroups.first().getByRole('heading', { name: /系统提示词|System prompt/ })).toBeVisible()
  await expect(visibleGroups.first().locator('#system-prompt-input')).toBeVisible()
  await expect(visibleGroups.getByRole('heading', { name: /语言与主题|Language & theme/ })).toBeVisible()
  await expect(visibleGroups.getByRole('heading', { name: /连接账号|Connect account/ })).toBeVisible()
  await expect(visibleGroups.getByRole('heading', { name: /默认模型|Default model/ })).toBeVisible()
  await expect(visibleGroups.getByRole('heading', { name: /应用更新|App Update/ })).toBeVisible()

  const updates = settingsPanel.locator('#settings-item-update')
  await expect(updates.getByRole('checkbox')).toHaveCount(0)
  await expect(updates.getByRole('button')).toBeDisabled()
  await expect(updates.getByRole('status')).toContainText(/桌面端|desktop app/i)

  // 健康卡在最上面：缺 Codex CLI → CLI 灯黄 + 一键安装。
  const healthCard = page.getByTestId('settings-health-card')
  await expect(healthCard.locator('[data-health="cli"]')).toHaveAttribute('data-state', 'warn')
  await expect(healthCard.locator('[data-health="cli"]').getByRole('button')).toBeVisible()

  const groupRects = await visibleGroups.evaluateAll((nodes) =>
    nodes.map((node) => {
      const rect = node.getBoundingClientRect()
      return { left: rect.left, top: rect.top, width: rect.width }
    }),
  )
  const lefts = new Set(groupRects.map((rect) => Math.round(rect.left)))
  expect(lefts.size).toBe(1)
  expect(groupRects.every((rect) => rect.width > 600)).toBe(true)
  expect(groupRects.every((rect, index) => index === 0 || rect.top > groupRects[index - 1]!.top + 1)).toBe(true)

  // Capture the scrollport. The inner panel extends below the viewport and captures blank pixels there.
  await expect(page.locator('#app-panel-settings')).toHaveScreenshot('settings-panel-basics-dark.png', {
    animations: 'disabled',
  })

  // 切换分类会滚动粘性导航，回到顶部后选中边缘有时偏移一个像素。
  // 两个主题都在初始基础页截取，分类往返另验。
  await switchSettingsTheme(page, 'light')
  await expect(page.locator('#app-panel-settings')).toHaveScreenshot('settings-panel-basics-light.png', {
    animations: 'disabled',
  })
  await switchSettingsTheme(page, 'dark')

  await expect(settingsPanel.locator('.settings-nav-item')).toHaveText([
    '基础', '账号与连接', '模型', 'Agent 行为', '自动化', '工作区与外观', '系统维护',
  ])
  await settingsPanel.locator('#settings-nav-models').click()
  await expect(visibleGroups).toHaveCount(3)
  await expect(visibleGroups.getByRole('heading', { name: '模型下拉菜单', exact: true })).toBeVisible()
  await expect(settingsPanel.locator('details.settings-advanced')).not.toHaveAttribute('open', '')
  await revealSettingsItem(page, 'local-models')
  await expect(visibleGroups.getByRole('heading', { name: '本地模型', exact: true })).toBeVisible()
  const draft = settingsPanel.locator('#settings-item-local-models .is-draft')
  await draft.getByLabel('驱动方式').selectOption('light')
  for (const theme of ['dark', 'light'] as const) {
    await switchSettingsTheme(page, theme)
    await revealSettingsItem(page, 'local-models')
    await expect(draft).toHaveScreenshot('local-light-' + theme + '.png', { animations: 'disabled' })
  }
  await switchSettingsTheme(page, 'dark')
  await settingsPanel.locator('#settings-nav-agent').click()
  await expect(visibleGroups.getByRole('heading', { name: '上下文自动压缩', exact: true })).toBeVisible()
  await settingsPanel.locator('.settings-section-links').getByText('Agent 安全防护').click()
  await expect(settingsPanel.locator('#settings-item-codex-safety .settings-group-title')).toBeInViewport()
  await expect(
    settingsPanel.getByLabel(/Codex Agent 人格|Codex Agent personality/).first(),
  ).toHaveValue('default')
  await revealSettingsItem(page, 'wake-timer')
  await expect(settingsPanel.getByLabel('计划唤醒')).toBeChecked()

  await switchSettingsTheme(page, 'light')
  await settingsPanel.locator('#settings-nav-basics').click()
  await expect(visibleGroups).toHaveCount(5)
  await expect(settingsPanel.locator('#settings-nav-basics')).toHaveAttribute('aria-selected', 'true')
})

for (const theme of ['light', 'dark'] as const) {
  test(`idle archive safety settings in ${theme}`, async ({ page }) => {
    const state = createMockState()
    const example = createPlaywrightState(state).columns[0]!
    state.columns.push({ ...example, id: 'dock-1', workspacePath: 'D:/FixtureOld', docked: true,
      cards: { saved: {...example.cards['card-1']!, id: 'saved', lastViewedAt: Date.parse('2026-10-05T03:30:00Z')} },
      layout: createPane(['saved'], 'saved', 'saved-pane') })
    state.archivedDocks = [{ key: 'a'.repeat(64), columnId: 'previous', workspacePath: 'D:/FixtureSandbox',
      cardCount: 208, lastUsedAt: Date.parse('2026-11-08T03:30:00Z'), archivedAt:'2026-12-16T02:30:00Z', position: 1 }]
    state.settings.theme = theme
    state.settings.language = theme === 'light' ? 'zh-CN' : 'en'
    await mockAppApis(page, { state })
    await page.setViewportSize({ width: 980, height: 800 })
    await page.goto(appUrl)
    await page.locator('#app-tab-settings').click()
    await page.getByTestId('settings-search').fill('自动归档')
    const result = page.locator('.settings-search-results')
    await result.locator('#settings-idle-archive').click()
    const dialog = page.getByTestId('idle-archive-preview')
    await expect(dialog).toHaveScreenshot(`idle-confirm-${theme}.png`, { animations: 'disabled' })
    await dialog.getByRole('button', { name: theme === 'light' ? '确认开启' : 'Enable' }).click()
    await expect(result.locator('#settings-idle-archive-drafts')).not.toBeChecked()
    await page.mouse.move(0, 0)
    await expect(result).toHaveScreenshot(`idle-archive-${theme}.png`, { animations: 'disabled' })
    await page.evaluate(() => {
      const entry = {
        id: 'idle-1', title: 'Review project setup', provider: 'codex' as const,
        model: 'gpt-5.5', workspacePath: 'D:/FixtureDemo', messageCount: 2,
        lastUsedAt: Date.parse('2026-11-23T03:30:00Z'), archivedAt: '2026-12-16T02:30:00Z',
        messages: [], messagesPreview: true,
      }
      window.electronAPI!.listInternalSessionHistory = async req => ({
        entries: req.idleOnly ? [entry] : [{...entry, id:'closed', title:'Design notes'}],
        total: 1, maintenance: {phase: 'idle', processed: 1, skipped: 0},
      })
      window.electronAPI!.loadSessionHistoryEntry = async ({ entryId }) => entryId === 'closed' ? ({
        entry: { ...entry, id: entryId, messagesPreview: false, messages: [
          { id: 'auto', role: 'user', content: 'Private reflection instructions', meta: { sendOrigin: 'reflection' }, createdAt: entry.archivedAt },
          { id: 'result', role: 'assistant', content: 'Review complete.', createdAt: entry.archivedAt },
        ] },
      }) : ({
        entry: { ...entry, messagesPreview: false, messages: [
          { id: 'question', role: 'user', content: 'What changed?', createdAt: '2026-11-22T10:00:00Z' },
          { id: 'reply', role: 'assistant', content: 'Updated project settings.', createdAt: '2026-11-22T10:01:00Z' },
        ] },
      })
    })
    await result.getByRole('button', { name: theme === 'light' ? '已归档' : 'Archived', exact: true }).click()
    const history = page.getByTestId('idle-archive-history')
    await expect(history).toContainText(theme === 'light' ? '上次使用' : 'Last used')
    await expect(history).toHaveScreenshot(`idle-history-${theme}.png`, { animations: 'disabled' })
    await history.getByRole('button', { name: /Review project/ }).click()
    await expect(history).toContainText('Updated project settings.')
    await expect(history).toHaveScreenshot(`idle-content-${theme}.png`, { animations: 'disabled' })
    await history.getByRole('button', { name: theme === 'light' ? '返回列表' : 'Back to list' }).click()
    await history.getByRole('button', { name: /Design notes/ }).click()
    await expect(history).toContainText('Review complete.')
    await expect(history).not.toContainText('Private reflection instructions', { timeout: 1000 })
    const notice = history.getByText(theme === 'light' ? '已发送反思消息' : 'Reflection prompt sent')
    await expect(notice).toHaveScreenshot(`archive-reflection-${theme}.png`)
  })

  test(`settings control lookup and session focus in ${theme}`, async ({ page }) => {
    test.slow()
    const state = createMockState()
    state.settings.theme = theme
    const en = theme === 'dark'
    state.settings.language = en ? 'en' : 'zh-CN'
    const second = structuredClone(state.columns[0]!)
    second.id = 'col-2'
    second.title = 'Preview'
    second.workspacePath = 'd:\\Git\\preview'
    const card = second.cards[0]!
    card.id = 'card-2'
    card.title = en ? 'Mobile layout' : '手机适配'
    card.codexFastMode = false
    state.columns.push(second)
    await mockAppApis(page, { state })
    await page.setViewportSize({ width: en ? 1280 : 980, height: 800 })
    await page.goto(appUrl)
    await page.locator('[data-composer-card-id="card-2"]').focus()
    const settings = page.locator('#app-tab-settings')
    await settings.click()
    const search = page.getByTestId('settings-search')
    const results = page.locator('.settings-search-results')
    const jump = results.locator('[data-session-setting]')
    await search.fill(en ? '快速模式' : 'Fast mode')
    await expect(results.locator('[aria-describedby="codex-fast-mode-note"]')).toBeVisible()
    await expect(results.locator('[aria-describedby="codex-personality-note"]')).toHaveCount(0)
    await expect(jump).toContainText(card.title)
    await expect(page.locator('.settings-search-results + .settings-health-card')).toHaveCount(1)
    await search.fill(en ? 'Fast mode' : '快速模式')
    await expect(results).toHaveScreenshot(`settings-control-lookup-${theme}.png`, { animations: 'disabled' })
    await jump.click()
    await expect(page.locator('.session-fast-select')).toBeFocused()
    await expect(page.locator('.session-fast-select')).toHaveValue('false')
    await page.keyboard.press('Escape')
    await settings.click()
    await search.fill(en ? 'Auto retry' : '自动重试')
    const retry = results.getByRole('checkbox', { name: /失败后自动重试|Auto-retry after failure/ })
    await expect(retry).toBeChecked()
    await retry.uncheck()
    await expect(jump).toHaveCount(0)
    await search.fill('思考度')
    await expect(results.locator('#pin-new-session-defaults')).toBeVisible()
    await jump.click()
    await expect(page.locator('[data-setting="reasoning-defaults"]')).toBeFocused()
    await page.keyboard.press('Escape')
    await settings.click()
    await search.fill('失败后自动重试')
    await expect(retry).not.toBeChecked()
    await page.setViewportSize({ width: 390, height: 780 })
    await search.fill('思考深度')
    await expect(jump).toBeVisible()
    expect(await results.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
    await search.clear()
    await expect(page.locator('.settings-health-card + .settings-category')).toBeVisible()
  })
}

test('settings control lookup hides incompatible session targets', async ({ page }) => {
  const state = createMockState()
  const card = state.columns[0]!.cards[0]!
  card.provider = 'claude'
  card.model = 'claude-opus-4-7'
  await mockAppApis(page, { state })
  await page.goto(appUrl)
  await page.locator('#app-tab-settings').click()
  await page.getByTestId('settings-search').fill('Codex Fast 加速')
  await expect(page.locator('.settings-search-results [aria-describedby="codex-fast-mode-note"]')).toBeVisible()
  await expect(page.locator('[data-session-setting]')).toHaveCount(0)
})

test('settings control lookup focuses the requested control without toggling it', async ({ page }) => {
  const state = createMockState()
  state.settings.wakeTimerEnabled = true
  state.settings.repeatLoopEnabled = true
  await mockAppApis(page, { state })
  await page.goto(appUrl)
  for (const [query, selector] of [
    ['计划唤醒', '.composer-wake-timer-module input[type="checkbox"]'],
    ['循环执行', '.repeat-loop-settings-row input'],
    ['自动鞭策', '[data-setting="auto-urge"]'],
    ['超管权限', '.composer-admin-access-row input'],
  ] as const) {
    await page.locator('#app-tab-settings').click()
    await page.getByTestId('settings-search').fill(query)
    await page.locator('[data-session-setting]').click()
    const target = page.locator('.composer-settings-menu').locator(selector)
    await expect(target).toBeFocused()
    await expect(target).not.toBeChecked()
    await page.keyboard.press('Escape')
  }
})

test('settings panel search flattens matches across categories with plain-language hints', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 1200 })
  await mockAppApis(page)
  await page.goto(appUrl)
  await page.locator('.card-shell').first().waitFor()

  await page.locator('#app-tab-settings').click()
  const settingsPanel = page.locator('#app-panel-settings .settings-panel')
  const search = page.getByTestId('settings-search')

  // 中文界面搜英文词也要命中；命中项带分类 chip 与「拿不准就保持默认」的人话提示。
  await search.fill('proxy')
  const results = settingsPanel.locator('.settings-search-results .settings-group')
  // 代理本体在「接口」选项卡，搜索落到「连接账号」跳转卡上。
  await expect(results.getByRole('heading', { name: /连接账号|Connect account/ })).toBeVisible()
  await expect(results.first().locator('.settings-item-category-chip')).toContainText(/账号与连接|Accounts & connections/)
  await expect(results.first().locator('.settings-item-hint')).toContainText(/拿不准就保持默认|keep the default/)

  await search.fill('Harness')
  for (const id of ['quick-messages', 'auto-urge', 'system-prompt', 'codex-safety']) {
    await expect(settingsPanel.locator('#settings-item-' + id)).toBeVisible()
  }
  await settingsPanel.locator('#settings-item-auto-compact .settings-item-category-chip').click()
  await expect(page.locator('#settings-item-auto-compact .settings-group-title')).toBeInViewport()
  await search.fill('自动反思')
  await expect(results).toHaveCount(1)
  await expect(settingsPanel.locator('#settings-item-quick-messages')).toBeVisible()
  await search.fill('zzz-no-such-setting')
  await expect(settingsPanel.locator('.settings-search-results .settings-empty')).toBeVisible()

  // 点分类 chip 会退出搜索并落到对应分类（高级项自动展开）。
  await search.fill('安全')
  await results.filter({ hasText: /Agent 安全防护/ }).first().locator('.settings-item-category-chip').click()
  await expect(search).toHaveValue('')
  await expect(settingsPanel.locator('#settings-nav-agent')).toHaveAttribute('aria-selected', 'true')
  await expect(page.locator('#settings-item-codex-safety')).toBeVisible()
})

test('settings panel stacks nav chips above a single column on a narrow viewport', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await mockAppApis(page)
  await mockMissingEnvironmentStatus(page)
  await page.goto(appUrl)
  await page.locator('.card-shell').first().waitFor()

  const settingsTab = page.locator('#app-tab-settings')
  const settingsPanel = page.locator('#app-panel-settings .settings-panel')
  const visibleGroups = settingsPanel.locator('.settings-item:visible')

  await settingsTab.click()
  await expect(settingsPanel).toBeVisible()
  await expect(visibleGroups).toHaveCount(5)

  const [navRect, firstGroupRect, secondGroupRect] = await Promise.all([
    readRect(settingsPanel.locator('.settings-nav')),
    readRect(visibleGroups.nth(0)),
    readRect(visibleGroups.nth(1)),
  ])

  expect(firstGroupRect.top).toBeGreaterThan(navRect.bottom - 1)
  expect(Math.abs(firstGroupRect.left - secondGroupRect.left)).toBeLessThan(2)
  expect(secondGroupRect.top).toBeGreaterThan(firstGroupRect.bottom - 1)

  await expect(page.locator('#app-panel-settings')).toHaveScreenshot('settings-panel-narrow-dark.png', {
    animations: 'disabled',
  })

  await switchSettingsTheme(page, 'light')
  await settingsPanel.locator('#settings-nav-basics').click()
  await expect(page.locator('#app-panel-settings')).toHaveScreenshot('settings-panel-narrow-light.png', {
    animations: 'disabled',
  })
})

for (const theme of ['dark', 'light'] as const) {
  for (const width of [1440, 390]) {
    test(`model settings omit default recommendation in ${theme} theme at ${width}px`, async ({ page }) => {
      const state = createMockState()
      state.settings.theme = theme
      state.settings.language = theme === 'dark' ? 'zh-CN' : 'en'
      await page.setViewportSize({ width, height: 960 })
      await mockAppApis(page, { state })
      await page.goto(appUrl)
      await page.locator('.card-shell').first().waitFor()
      await page.locator('#app-tab-settings').click()

      const settingsPanel = page.locator('#app-panel-settings')
      const modelGroup = settingsPanel.locator('.settings-group:visible').filter({
        has: page.locator('#codex-model-input'),
      })
      const modelSection = modelGroup.locator('.settings-section').first()
      await expect(modelSection.locator(':scope > :first-child')).toHaveAttribute('for', 'codex-model-input')
      await expect(settingsPanel).not.toContainText(/Codex 推荐默认使用|Codex recommends GPT/)
      await expect(modelSection.locator('#codex-model-input')).toHaveValue(state.settings.requestModels.codex)
      await expect(modelSection.locator('#claude-model-input')).toHaveValue(state.settings.requestModels.claude)
      await expect(modelSection.locator('#gemini-model-input')).toBeVisible()
      await page.mouse.move(0, 0)
      await expect(modelSection).toHaveScreenshot(`model-settings-no-recommendation-${theme}-${width}.png`, {
        animations: 'disabled',
        caret: 'hide',
      })
    })
  }
}

test('Codex Fast mode requires a visible cost confirmation across themes', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 960 })
  await mockAppApis(page)
  await mockMissingEnvironmentStatus(page)
  await page.goto(appUrl)
  await page.locator('.card-shell').first().waitFor()

  const settingsTab = page.locator('#app-tab-settings')
  const settingsPanel = page.locator('#app-panel-settings .settings-panel')
  const fastToggle = settingsPanel.getByLabel(/Codex Fast 加速|Codex Fast mode/).first()

  await settingsTab.click()
  await expect(settingsPanel).toBeVisible()
  await revealSettingsItem(page, 'model-behavior')
  await expect(fastToggle).not.toBeChecked()

  await fastToggle.click()
  const darkDialog = page.getByRole('dialog', { name: /开启 Codex Fast 加速？|Enable Codex Fast mode\?/ })
  await expect(darkDialog).toBeVisible()
  await expect(fastToggle).not.toBeChecked()
  await expect(darkDialog).toContainText(/显著增加用量和费用|significantly increase usage and cost/)
  await expect(darkDialog).toContainText(/Git Agent/)
  await expect(darkDialog.locator('.settings-danger-card')).toHaveScreenshot('codex-fast-mode-warning-dark.png', {
    animations: 'disabled',
    caret: 'hide',
  })

  await darkDialog.locator('.settings-danger-actions').getByRole('button', { name: /保持关闭|Keep off/ }).click()
  await expect(darkDialog).toBeHidden()
  await expect(fastToggle).not.toBeChecked()

  await fastToggle.click()
  await page.getByRole('dialog', { name: /开启 Codex Fast 加速？|Enable Codex Fast mode\?/ })
    .getByRole('button', { name: /了解费用并开启|I understand the cost/ })
    .click()
  await expect(fastToggle).toBeChecked()

  await fastToggle.click()
  await expect(fastToggle).not.toBeChecked()
  await expect(darkDialog).toBeHidden()

  await switchSettingsTheme(page, 'light')
  await fastToggle.click()

  const lightDialog = page.getByRole('dialog', { name: /开启 Codex Fast 加速？|Enable Codex Fast mode\?/ })
  await expect(lightDialog).toBeVisible()
  await expect(lightDialog.locator('.settings-danger-card')).toHaveScreenshot('codex-fast-mode-warning-light.png', {
    animations: 'disabled',
    caret: 'hide',
  })

  await lightDialog.locator('.settings-danger-actions').getByRole('button', { name: /保持关闭|Keep off/ }).click()
  await page.setViewportSize({ width: 390, height: 844 })
  await fastToggle.click()
  await expect(lightDialog).toBeVisible()
  await expect(lightDialog.locator('.settings-danger-card')).toHaveScreenshot('codex-fast-mode-warning-light-narrow.png', {
    animations: 'disabled',
    caret: 'hide',
  })
})

test('clear user data dialog stays legible across themes', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 960 })
  await mockAppApis(page)
  await mockMissingEnvironmentStatus(page)
  await page.goto(appUrl)
  await page.locator('.card-shell').first().waitFor()

  const settingsTab = page.locator('#app-tab-settings')
  const settingsPanel = page.locator('#app-panel-settings .settings-panel')
  const dangerButton = page.getByRole('button', { name: /清理用户数据|Clear User Data/ })

  await settingsTab.click()
  await expect(settingsPanel).toBeVisible()
  await revealSettingsItem(page, 'data')

  await dangerButton.click()
  const darkDialog = page.getByRole('dialog', { name: /清理用户数据？|Clear User Data\?/ })
  await expect(darkDialog).toBeVisible()
  await expect(darkDialog.locator('.settings-danger-card')).toHaveScreenshot('clear-user-data-dialog-dark.png', {
    animations: 'disabled',
    caret: 'hide',
  })

  await darkDialog.locator('.settings-danger-actions').getByRole('button', { name: /取消|Cancel/ }).click()
  await expect(darkDialog).toBeHidden()

  await switchSettingsTheme(page, 'light')
  await dangerButton.click()

  const lightDialog = page.getByRole('dialog', { name: /清理用户数据？|Clear User Data\?/ })
  await expect(lightDialog).toBeVisible()
  await expect(lightDialog.locator('.settings-danger-card')).toHaveScreenshot('clear-user-data-dialog-light.png', {
    animations: 'disabled',
    caret: 'hide',
  })
})

for (const theme of ['dark', 'light'] as const) {
  test(`history body snippets in ${theme}`, async ({ page }) => {
    const state = createMockState()
    state.settings.theme = theme
    const archivedAt = '2026-12-14T10:28:00.000Z'
    state.sessionHistory = [
      ['整理本周的反馈', '发行说明里的“窄屏”指的是多宽的窗口？'],
      ['检查导航栏布局', '窄屏时把「导出」放进更多菜单，搜索留在外面。'],
      ['对比两套颜色', '暗色主题的窄屏截图也给我一份。'],
    ].map(([title, content], index) => ({
      id: 'history-' + index, title: title!, provider: 'codex' as const, model: 'gpt-5.5',
      workspacePath: state.columns[0]!.workspacePath, archivedAt,
      messages: [{ id: 'msg-' + index, role: 'user' as const, content: content!, createdAt: archivedAt }],
    }))
    await page.setViewportSize({ width: 590, height: 800 })
    await mockAppApis(page, { state })
    await page.goto(appUrl)
    await page.evaluate(() => {
      window.electronAPI!.listInternalSessionHistory = async () => ({
        entries: [], total: 0, maintenance: { phase: 'complete', processed: 0, skipped: 0 },
      })
      window.electronAPI!.hideInternalSessionHistory = async () => {}
    })
    await page.locator('.column-actions-main .icon-button').last().click()
    const menu = page.locator('.session-history-menu')
    await expect(menu.locator('.session-history-hit')).toHaveCount(0)
    await menu.getByRole('searchbox').fill('窄屏')
    await expect(menu.getByRole('checkbox', { name: '包含归档对话' })).not.toBeChecked()
    await expect(menu.locator('.session-history-hit mark')).toHaveText(['窄屏', '窄屏', '窄屏'])
    await page.mouse.move(0, 0)
    await expect(menu).toHaveScreenshot(`history-body-snippets-${theme}.png`, { animations: 'disabled', caret: 'hide' })
    await page.setViewportSize({ width: 390, height: 720 })
    const snippet = menu.locator('.session-history-hit').nth(1)
    await snippet.click({ button: 'right' })
    const actions = page.locator('.session-history-context-menu')
    await actions.getByRole('menuitem', { name: '永久删除' }).hover()
    await expect(actions).toBeInViewport({ ratio: 1 })
    await expect(actions).toHaveScreenshot(`history-actions-${theme}.png`)
    await page.keyboard.press('Escape')
    await snippet.hover()
    await expect(snippet.locator('mark')).toBeInViewport()
    await snippet.focus()
    await expect(snippet).toBeFocused()
    await snippet.press('Enter')
    await expect(page.locator('.pane-tab-panel.is-active [data-renderable-id="msg-1"]')).toBeInViewport()
  })
}

test('close workspace confirmation explains preserved history across themes', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 960 })
  await mockAppApis(page)
  await page.goto(appUrl)
  await page.locator('.workspace-column').first().waitFor()

  const settingsTab = page.locator('#app-tab-settings')
  const lightThemeButton = page.locator('#app-panel-settings .theme-toggle').first().locator('.theme-chip').first()

  await page.locator('.column-actions .column-close-button').click()
  const darkDialog = page.locator('.close-workspace-dialog')
  await expect(darkDialog).toBeVisible()
  await expect(darkDialog.locator('.settings-danger-list li')).toHaveCount(2)
  await expect(darkDialog.locator('.close-workspace-card')).toHaveScreenshot('close-workspace-dialog-dark.png', {
    animations: 'disabled',
    caret: 'hide',
  })

  await darkDialog.locator('.structured-preview-close').click()
  await expect(darkDialog).toBeHidden()

  await settingsTab.click()
  await lightThemeButton.click()
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light')
  await page.locator('#app-tab-ambience').click()
  await page.locator('.workspace-column').first().waitFor()
  await page.locator('.column-actions .column-close-button').click()

  const lightDialog = page.locator('.close-workspace-dialog')
  await expect(lightDialog).toBeVisible()
  await expect(lightDialog.locator('.settings-danger-list li')).toHaveCount(2)
  await expect(lightDialog.locator('.close-workspace-card')).toHaveScreenshot('close-workspace-dialog-light.png', {
    animations: 'disabled',
    caret: 'hide',
  })
})

test('column header actions stay minimal while pane chat chrome keeps destructive controls in tabs', async ({ page }) => {
  await page.setViewportSize({ width: 640, height: 900 })
  await mockAppApis(page)
  await page.goto(appUrl)
  await page.locator('.workspace-column').first().waitFor()

  const columnActionButtons = page.locator('.column-actions .icon-button')
  await expect(columnActionButtons).toHaveCount(3)
  // Project settings (scheduled tasks) sits left of history; keep asserting it
  // renders so a dropped button cannot pass as "one fewer control".
  await expect(columnActionButtons.first()).toHaveAttribute('aria-label', /计划任务|Scheduled tasks/)

  const historyButton = page.locator('.column-actions-main .icon-button').last()
  const deleteColumnButton = page.locator('.column-actions .column-close-button')
  const copyColumnButton = page.locator('.column-actions [aria-label="Copy column"]')
  const addChatButton = page.locator('.column-actions [aria-label="Add chat"]')
  const paneView = page.locator('.pane-view').first()
  const composerModelSelect = paneView.locator('.composer-input-row .model-select-shell').first()
  const deleteCardButtons = page.locator('.card-close-button')
  const paneTabCloseButton = page.locator('.pane-tab-close').first()
  const columnActions = page.locator('.column-actions').first()
  const columnTitleRow = page.locator('.column-title-row').first()
  const ambienceTab = page.locator('.app-tab').nth(0)
  const settingsTab = page.locator('.app-tab').nth(2)
  const lightThemeButton = page.locator('#app-panel-settings .theme-toggle').first().locator('.theme-chip').first()
  const darkThemeButton = page.locator('#app-panel-settings .theme-toggle').first().locator('.theme-chip').nth(1)

  const expectMinimalColumnActionChrome = async () => {
    await page.mouse.move(4, 4)

    await expect
      .poll(async () => ({
        historyBackground: await readComputedValue(historyButton, 'background-color'),
        historyBorder: await readComputedValue(historyButton, 'border-top-color'),
        historyShadow: await readComputedValue(historyButton, 'box-shadow'),
        columnColor: await readComputedValue(deleteColumnButton, 'color'),
        columnBackground: await readComputedValue(deleteColumnButton, 'background-color'),
        columnBorder: await readComputedValue(deleteColumnButton, 'border-top-color'),
        columnShadow: await readComputedValue(deleteColumnButton, 'box-shadow'),
        columnOpacity: Number(await readComputedValue(deleteColumnButton, 'opacity')),
      }))
      .toMatchObject({
        historyBackground: 'rgba(0, 0, 0, 0)',
        historyBorder: 'rgba(0, 0, 0, 0)',
        historyShadow: 'none',
        columnBackground: 'rgba(0, 0, 0, 0)',
        columnBorder: 'rgba(0, 0, 0, 0)',
        columnShadow: 'none',
      })

    await expect(columnActionButtons).toHaveCount(3)
    await expect(copyColumnButton).toHaveCount(0)
    await expect(addChatButton).toHaveCount(0)
    await expect.poll(async () => Number(await readComputedValue(historyButton, 'opacity'))).toBeGreaterThan(0.95)
    await expect.poll(async () => Number(await readComputedValue(deleteColumnButton, 'opacity'))).toBeGreaterThan(0.95)
  }

  const expectQuietColumnActionHover = async (button: Locator) => {
    await button.hover()

    await expect
      .poll(async () => ({
        background: await readComputedValue(button, 'background-color'),
        border: await readComputedValue(button, 'border-top-color'),
        boxShadow: await readComputedValue(button, 'box-shadow'),
        transform: await readComputedValue(button, 'transform'),
      }))
      .toMatchObject({
        background: 'rgba(0, 0, 0, 0)',
        border: 'rgba(0, 0, 0, 0)',
        boxShadow: 'none',
        transform: 'none',
      })

    await page.mouse.move(4, 4)
  }

  const expectColumnCloseOnRight = async () => {
    // The left anchor is the first action (project settings when present), not
    // history: the row can gain a leading button while close stays rightmost.
    const [columnTitleRowBox, actionsBox, firstActionBox, historyBox, deleteColumnBox] = await Promise.all([
      readRect(columnTitleRow),
      readRect(columnActions),
      readRect(columnActionButtons.first()),
      readRect(historyButton),
      readRect(deleteColumnButton),
    ])

    expect(actionsBox.width).toBeLessThan(120)
    expect(firstActionBox.left - actionsBox.left).toBeLessThan(2)
    expect(columnTitleRowBox.right - actionsBox.right).toBeCloseTo(20, 0)
    expect(actionsBox.right - deleteColumnBox.right).toBeLessThan(2)
    expect(deleteColumnBox.left - historyBox.right).toBeGreaterThan(10)
  }

  const expectColumnActionsOutsideDragSurface = async () => {
    const [columnActionsDragAncestor, columnHeadlineDraggable, historyActionCursor, deleteActionCursor] = await Promise.all([
      columnActions.evaluate((node) => node.closest('[draggable="true"]')?.className ?? null),
      page.locator('.column-headline').first().getAttribute('draggable'),
      readComputedValue(historyButton, 'cursor'),
      readComputedValue(deleteColumnButton, 'cursor'),
    ])

    expect(columnActionsDragAncestor).toBeNull()
    expect(columnHeadlineDraggable).toBe('true')
    expect(historyActionCursor).not.toBe('grab')
    expect(deleteActionCursor).not.toBe('grab')
  }

  const expectUnifiedColumnActionChrome = async () => {
    const [historyBox, deleteColumnBox, historyRadius, deleteRadius, historyShadow, deleteShadow] =
      await Promise.all([
        readRect(historyButton),
        readRect(deleteColumnButton),
        readComputedValue(historyButton, 'border-radius'),
        readComputedValue(deleteColumnButton, 'border-radius'),
        readComputedValue(historyButton, 'box-shadow'),
        readComputedValue(deleteColumnButton, 'box-shadow'),
      ])

    expect(deleteColumnBox.top).toBeCloseTo(historyBox.top, 0)
    expect(deleteColumnBox.bottom).toBeCloseTo(historyBox.bottom, 0)
    expect(deleteRadius).toBe(historyRadius)
    expect(historyShadow).toBe('none')
    expect(deleteShadow).toBe('none')
  }

  const expectCardQuietRestState = async () => {
    await page.mouse.move(4, 4)

    await expect(composerModelSelect).toBeVisible()
    await expect.poll(async () => Number(await readComputedValue(composerModelSelect, 'opacity'))).toBeGreaterThan(0.95)
    await expect(deleteCardButtons).toHaveCount(0)
    await expect(paneTabCloseButton).toBeVisible()
  }

  const expectCardHoverReveal = async () => {
    await paneView.hover()
    await expect.poll(async () => Number(await readComputedValue(composerModelSelect, 'opacity'))).toBeGreaterThan(0.95)
    await expect(deleteCardButtons).toHaveCount(0)
    await expect(paneTabCloseButton).toBeVisible()
  }

  const expectColumnActionFocusVisible = async () => {
    await historyButton.evaluate((node) => node.blur())

    let focusedButton: Locator | null = null

    for (let index = 0; index < 16; index += 1) {
      await page.keyboard.press('Tab')

      if (await historyButton.evaluate((node) => document.activeElement === node)) {
        focusedButton = historyButton
        break
      }
      if (await deleteColumnButton.evaluate((node) => document.activeElement === node)) {
        focusedButton = deleteColumnButton
        break
      }
    }

    expect(focusedButton).not.toBeNull()

    const focusState = await focusedButton!.evaluate((node) => {
      const style = getComputedStyle(node)

      return {
        outlineStyle: style.outlineStyle,
        outlineWidth: style.outlineWidth,
      }
    })

    expect(focusState.outlineStyle).toBe('solid')
    expect(focusState.outlineWidth).toBe('2px')
  }

  const expectColumnHeaderActionsSnapshot = async (name: string) => {
    await historyButton.evaluate((node) => node.blur())
    await page.mouse.move(4, 4)
    await expect(columnTitleRow).toHaveScreenshot(name, {
      animations: 'disabled',
      caret: 'hide',
    })
  }

  await expectMinimalColumnActionChrome()
  await expectQuietColumnActionHover(historyButton)
  await expectQuietColumnActionHover(deleteColumnButton)
  await expectColumnCloseOnRight()
  await expectColumnActionsOutsideDragSurface()
  await expectUnifiedColumnActionChrome()
  await expectColumnActionFocusVisible()
  await expectCardQuietRestState()
  await expectCardHoverReveal()
  await expectColumnHeaderActionsSnapshot('column-header-actions-dark-desktop.png')

  await settingsTab.click()
  await lightThemeButton.click()
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light')
  await ambienceTab.click()

  await expectMinimalColumnActionChrome()
  await expectQuietColumnActionHover(historyButton)
  await expectQuietColumnActionHover(deleteColumnButton)
  await expectColumnCloseOnRight()
  await expectColumnActionsOutsideDragSurface()
  await expectUnifiedColumnActionChrome()
  await expectColumnActionFocusVisible()
  await expectCardQuietRestState()
  await expectCardHoverReveal()
  await expectColumnHeaderActionsSnapshot('column-header-actions-light-desktop.png')

  await page.setViewportSize({ width: 346, height: 900 })
  await expectColumnHeaderActionsSnapshot('column-header-actions-light-narrow.png')

  await settingsTab.click()
  await darkThemeButton.click()
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
  await ambienceTab.click()
  await expectColumnHeaderActionsSnapshot('column-header-actions-dark-narrow.png')
})

test('dragging a tab over a pane edge reveals a split drop target in both themes', async ({ page }) => {
  await mockAppApis(page, { state: createColumnHeaderDropState() })
  await page.setViewportSize({ width: 1440, height: 960 })
  await page.goto(appUrl)
  await page.locator('.workspace-column').nth(1).waitFor()

  const sourceTab = page.locator('.workspace-column').first().locator('.pane-tab').first()
  const targetColumn = page.locator('.workspace-column').nth(1)
  const targetPaneContent = targetColumn.locator('.pane-content').first()
  const settingsTab = page.locator('#app-tab-settings')
  const ambienceTab = page.locator('#app-tab-ambience')
  const lightThemeButton = page.locator('#app-panel-settings .theme-toggle').first().locator('.theme-chip').first()

  const activateSplitDrop = async () => {
    const dataTransfer = await page.evaluateHandle(() => new DataTransfer())
    await expect(sourceTab).toBeVisible()
    await expect(targetPaneContent).toBeVisible()
    await targetPaneContent.scrollIntoViewIfNeeded()
    const paneBox = await targetPaneContent.boundingBox()

    if (!paneBox) {
      throw new Error('Expected the target pane content to be visible')
    }

    const pointer = {
      clientX: paneBox.x + paneBox.width / 2,
      clientY: paneBox.y + Math.min(paneBox.height * 0.08, 24),
      bubbles: true,
      cancelable: true,
    }

    await dataTransfer.evaluate((dt) => {
      const payload = JSON.stringify({ type: 'tab', columnId: 'col-1', paneId: 'col-1-pane', tabId: 'card-1' })
      dt.setData('application/x-chill-vibe', payload)
      dt.setData('text/plain', payload)
    })

    await sourceTab.dispatchEvent('dragstart', { dataTransfer, ...pointer })
    await targetPaneContent.dispatchEvent('dragenter', { dataTransfer, ...pointer })
    await targetPaneContent.dispatchEvent('dragover', { dataTransfer, ...pointer })

    return dataTransfer
  }

  const clearSplitDrop = async (dataTransfer: Awaited<ReturnType<typeof activateSplitDrop>>) => {
    await targetPaneContent.dispatchEvent('dragleave', {
      dataTransfer,
      bubbles: true,
      cancelable: true,
    })
    await sourceTab.dispatchEvent('dragend', {
      dataTransfer,
      bubbles: true,
      cancelable: true,
    })
  }

  const expectSplitDropTarget = async () => {
    await expect(targetPaneContent).toHaveClass(/is-drop-top/)
    await expect
      .poll(async () =>
        targetPaneContent.evaluate((node) => Number(getComputedStyle(node, '::before').opacity)),
      )
      .toBeGreaterThan(0.95)
  }

  const darkDataTransfer = await activateSplitDrop()
  await expectSplitDropTarget()
  await clearSplitDrop(darkDataTransfer)

  await settingsTab.click()
  await lightThemeButton.click()
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light')
  await ambienceTab.click()

  const lightDataTransfer = await activateSplitDrop()
  await expectSplitDropTarget()
  await clearSplitDrop(lightDataTransfer)
})

test('idle composers keep only the send action and empty setup logs stay hidden', async ({ page }) => {
  await mockAppApis(page)
  await page.goto(appUrl)
  await page.locator('.card-shell').first().waitFor()

  const composerButtons = page.locator('.composer-actions').first().locator('.icon-button')
  const settingsTab = page.locator('.app-tab').nth(2)
  const ambienceTab = page.locator('.app-tab').nth(0)
  const lightThemeButton = page.locator('#app-panel-settings .theme-toggle').first().locator('.theme-chip').first()

  await expect(composerButtons).toHaveCount(2)

  await settingsTab.click()
  await expect(page.locator('.setup-log-shell')).toHaveCount(0)

  await lightThemeButton.click()
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light')
  await expect(page.locator('.setup-log-shell')).toHaveCount(0)

  await ambienceTab.click()
  await expect(composerButtons).toHaveCount(2)
})

test('message bubbles hide redundant role labels in both themes', async ({ page }) => {
  const state = createMockState()
  const now = new Date().toISOString()

  state.columns[0].cards[0].messages = [
    {
      id: 'message-user-1',
      role: 'user',
      content: 'Need a calmer board layout.',
      createdAt: now,
    },
    {
      id: 'message-assistant-1',
      role: 'assistant',
      content: 'Start by removing idle chrome and repeated labels.',
      createdAt: now,
    },
  ]

  await mockAppApis(page, { state })
  await page.goto(appUrl)
  await page.locator('.message').first().waitFor()

  const userRole = page.locator('.message-user .message-role').first()
  const assistantRole = page.locator('.message-assistant .message-role').first()
  const userTimestamp = page.locator('.message-user time').first()
  const assistantTimestamp = page.locator('.message-assistant time').first()
  const settingsTab = page.locator('.app-tab').nth(2)
  const ambienceTab = page.locator('.app-tab').nth(0)
  const lightThemeButton = page.locator('#app-panel-settings .theme-toggle').first().locator('.theme-chip').first()

  await expect.poll(async () => await readComputedValue(userRole, 'display')).toBe('none')
  await expect.poll(async () => await readComputedValue(assistantRole, 'display')).toBe('none')
  await expect.poll(async () => await readComputedValue(userTimestamp, 'display')).toBe('none')
  await expect.poll(async () => await readComputedValue(assistantTimestamp, 'display')).toBe('none')

  await settingsTab.click()
  await lightThemeButton.click()
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light')
  await ambienceTab.click()

  await expect.poll(async () => await readComputedValue(userRole, 'display')).toBe('none')
  await expect.poll(async () => await readComputedValue(assistantRole, 'display')).toBe('none')
  await expect.poll(async () => await readComputedValue(userTimestamp, 'display')).toBe('none')
  await expect.poll(async () => await readComputedValue(assistantTimestamp, 'display')).toBe('none')
})

test('system stop messages stay on one line in both themes', async ({ page }) => {
  const state = createMockState()
  const now = new Date().toISOString()

  state.columns[0].cards[0].messages = [
    {
      id: 'message-system-stop-1',
      role: 'system',
      content: '这次运行已停止。',
      createdAt: now,
      meta: {
        kind: 'run-stopped',
      },
    },
  ]

  await mockAppApis(page, { state })
  await page.goto(appUrl)

  const systemMessage = page.locator('[data-renderable-id="message-system-stop-1"] .message-system').first()
  const systemParagraph = systemMessage.locator('.message-content p').first()
  const settingsTab = page.locator('#app-tab-settings')
  const ambienceTab = page.locator('#app-tab-ambience')
  const lightThemeButton = page.locator('#app-panel-settings .theme-toggle').first().locator('.theme-chip').first()

  const expectSingleLineStopMessage = async (theme: 'dark' | 'light') => {
    await expect(systemMessage).toBeVisible()
    await expect(systemParagraph).toContainText('这次运行已停止。')
    await expect.poll(async () => {
      const metrics = await systemParagraph.evaluate((node) => {
        const style = window.getComputedStyle(node)
        const lineHeight = Number.parseFloat(style.lineHeight)
        const height = node.getBoundingClientRect().height
        return { height, lineHeight }
      })

      return metrics.height / metrics.lineHeight
    }).toBeLessThan(1.3)
    await expect(systemMessage).toHaveScreenshot(`message-system-stop-single-line-${theme}.png`, {
      animations: 'disabled',
      caret: 'hide',
    })
  }

  await expectSingleLineStopMessage('dark')

  await settingsTab.click()
  await lightThemeButton.click()
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light')
  await ambienceTab.click()

  await expectSingleLineStopMessage('light')
})

test('long system stop messages wrap inside the message list instead of overflowing', async ({ page }) => {
  const state = createMockState()
  const now = new Date().toISOString()
  const longStopText = '检测到疑似攻击形状，本次运行已中断，被拦的命令没有执行。请核对上方命令卡里的说明：确认是你本人意图，就重新发送继续；如果不是你发起的，不要继续，先查这个会话是从哪里来的。'

  state.columns[0].cards[0].messages = [
    {
      id: 'message-system-stop-long-1',
      role: 'system',
      content: longStopText,
      createdAt: now,
      meta: {
        kind: 'run-stopped',
      },
    },
  ]

  await mockAppApis(page, { state })
  await page.setViewportSize({ width: 640, height: 720 })
  await page.goto(appUrl)

  const systemMessage = page.locator('[data-renderable-id="message-system-stop-long-1"] .message-system').first()
  const messageList = page.locator('.message-list').first()

  await expect(systemMessage).toBeVisible()
  await expect(systemMessage).toContainText('被拦的命令没有执行')
  await expect.poll(async () => {
    const box = await systemMessage.boundingBox()
    const listBox = await messageList.boundingBox()
    if (!box || !listBox) return { overflowsLeft: true, overflowsRight: true }
    return {
      overflowsLeft: box.x < listBox.x - 1,
      overflowsRight:
        box.x + box.width > listBox.x + listBox.width + 1 ||
        (await systemMessage.evaluate((el) => el.scrollWidth > el.clientWidth + 1)),
    }
  }).toEqual({ overflowsLeft: false, overflowsRight: false })
  await expect(systemMessage).toHaveScreenshot('message-system-stop-long-wrapped-dark.png', {
    animations: 'disabled',
    caret: 'hide',
  })
})

test('short user messages stay on one line without forced wrapping', async ({ page }) => {
  const state = createMockState()
  const now = new Date().toISOString()

  state.columns[0].cards[0].messages = [
    {
      id: 'message-user-short-1',
      role: 'user',
      content: '你是什么模型',
      createdAt: now,
    },
  ]

  await mockAppApis(page, { state })
  await page.goto(appUrl)

  const userBubble = page.locator('[data-renderable-id="message-user-short-1"] .message-user').first()
  const userParagraph = userBubble.locator('.message-content p').first()

  await expect(userBubble).toBeVisible()
  await expect(userParagraph).toContainText('你是什么模型')
  await expect.poll(async () => {
    const metrics = await userParagraph.evaluate((node) => {
      const style = window.getComputedStyle(node)
      const lineHeight = Number.parseFloat(style.lineHeight)
      const height = node.getBoundingClientRect().height
      return { height, lineHeight }
    })

    return metrics.height / metrics.lineHeight
  }).toBeLessThan(1.3)
})

test('user fork actions stay light and icon-only in both themes', async ({ page }) => {
  const state = createMockState()
  const now = new Date().toISOString()

  state.columns[0].cards[0].messages = [
    {
      id: 'message-user-fork-1',
      role: 'user',
      content: 'Branch from this suggestion and keep the calmer spacing.',
      createdAt: now,
    },
    {
      id: 'message-assistant-fork-1',
      role: 'assistant',
      content: 'I would remove the idle dividers first, then tighten the pane chrome.',
      createdAt: now,
    },
  ]

  await mockAppApis(page, { state })
  await page.goto(appUrl)
  const userEntry = page
    .locator('.message-list .message-entry-user')
    .filter({ has: page.locator('.message-fork-btn') })
    .first()
  const userForkButton = userEntry.locator('.message-fork-btn')
  const assistantForkButton = page.locator('.message-list .message-entry-assistant .message-fork-btn')
  const settingsTab = page.locator('#app-tab-settings')
  const ambienceTab = page.locator('#app-tab-ambience')
  const lightThemeButton = page.locator('#app-panel-settings .theme-toggle').first().locator('.theme-chip').first()

  const expectForkAction = async (theme: 'dark' | 'light') => {
    await expect(userEntry).toBeVisible()
    await expect(userForkButton).toBeVisible()
    await expect(assistantForkButton).toHaveCount(0)
    await expect(userForkButton).toHaveAttribute('title', '从此处分叉')
    await expect.poll(async () => Number(await readComputedValue(userForkButton, 'opacity'))).toBeGreaterThan(0.6)
    await expect(userEntry).toHaveScreenshot(`message-fork-action-${theme}.png`, {
      animations: 'disabled',
      caret: 'hide',
    })
  }

  await expectForkAction('dark')

  await settingsTab.click()
  await lightThemeButton.click()
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light')
  await ambienceTab.click()

  await expectForkAction('light')
})

test('structured tool groups stay quiet without fork actions in both themes', async ({ page }) => {
  const state = createMockState()
  const now = new Date().toISOString()

  state.columns[0].cards[0].messages = [
    {
      id: 'message-user-structured-fork-1',
      role: 'user',
      content: 'Inspect the board layout and branch from the latest tool state.',
      createdAt: now,
    },
    {
      id: 'message-tool-structured-fork-1',
      role: 'assistant',
      content: '',
      createdAt: now,
      meta: {
        kind: 'tool',
        provider: 'codex',
        structuredData: JSON.stringify({
          itemId: 'tool-structured-fork-1',
          status: 'completed',
          toolName: 'Read',
          summary: 'Read src/components/ChatCard.tsx',
          toolInput: {
            file_path: 'src/components/ChatCard.tsx',
            offset: '470',
            limit: '40',
          },
        }),
      },
    },
  ]

  await mockAppApis(page, { state })
  await page.goto(appUrl)

  const structuredGroup = page.locator('.structured-command-group').first()
  const structuredForkButton = structuredGroup.locator('.message-fork-btn')
  const settingsTab = page.locator('#app-tab-settings')
  const ambienceTab = page.locator('#app-tab-ambience')
  const lightThemeButton = page.locator('#app-panel-settings .theme-toggle').first().locator('.theme-chip').first()

  const expectStructuredForkAction = async (theme: 'dark' | 'light') => {
    await expect(structuredForkButton).toHaveCount(0)
    await expect(structuredGroup).toHaveScreenshot(`message-fork-action-structured-${theme}.png`, {
      animations: 'disabled',
      caret: 'hide',
    })
  }

  await expectStructuredForkAction('dark')

  await settingsTab.click()
  await lightThemeButton.click()
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light')
  await ambienceTab.click()

  await expectStructuredForkAction('light')
})

test('the first message starts close to the top edge in both themes', async ({ page }) => {
  const state = createMockState()
  const now = new Date().toISOString()

  state.settings.language = 'en'
  state.columns[0].cards[0].messages = [
    {
      id: 'message-user-1',
      role: 'user',
      content: 'Trim the extra top gap.',
      createdAt: now,
    },
  ]

  await mockAppApis(page, { state })
  await page.goto(appUrl)
  await page.locator('.message-user').first().waitFor()

  const messageList = page.locator('.message-list').first()
  const firstMessage = page.locator('.message-user').first()
  const settingsTab = page.locator('#app-tab-settings')
  const ambienceTab = page.locator('#app-tab-ambience')
  const lightThemeButton = page.locator('#app-panel-settings .theme-toggle').first().locator('.theme-chip').first()

  const readTopGap = async () => {
    const [listRect, messageRect] = await Promise.all([readRect(messageList), readRect(firstMessage)])
    return messageRect.top - listRect.top
  }

  await expect.poll(readTopGap).toBeLessThan(6)

  await settingsTab.click()
  await lightThemeButton.click()
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light')
  await ambienceTab.click()

  await expect.poll(readTopGap).toBeLessThan(6)
})

for (const theme of ['dark', 'light'] as const) {
  test(`scrolling and pinned prompts leave the pane status edge visible in ${theme}`, async ({ page }) => {
    const state = createMockState()
    state.settings.theme = theme
    const column = state.columns[0]!
    const card = column.cards[0]!
    card.status = 'streaming'
    card.title = '回归结果'
    column.cards.push({ ...card, id: 'other', title: '其他会话', status: 'idle' })
    card.messages = [
      {
        id: 'question', role: 'user', createdAt: state.updatedAt,
        content: '请核对完整规则回归结果，排查新增异常。检查进度时，请说明已经完成的项目、当前正在运行的测试，以及需要进一步确认的问题。',
      },
      {
        id: 'reply', role: 'assistant', createdAt: state.updatedAt,
        content: '正在检查各个面板的显示情况，确认文字和操作按钮都能正常显示。\n\n'.repeat(45),
      },
    ]
    state.columns.push({
      ...column, id: 'next', cards: [{ ...card, id: 'neighbor', status: 'idle', messages: [] }],
    })
    await mockAppApis(page, { state })
    await page.setViewportSize({ width: 900, height: 740 })
    await page.goto(appUrl)
    const shell = page.locator('.card-shell.is-streaming').first()
    const list = shell.locator('.message-list')
    const pinned = shell.locator('.message-sticky-overlay')
    await expect(pinned).toBeVisible()
    for (const width of [900, 1440]) {
      await page.setViewportSize({ width, height: 740 })
      // Sample the painted edge away from scrollbars, with the prompt first
      // clear of it, then crossing it, then replaced by its pinned preview.
      await list.evaluate(node => { node.scrollTop = 0 })
      await expect(pinned).toBeHidden()
      const { left, top, width: paneWidth } = await readRect(shell)
      const clip = { x: Math.round(left + paneWidth / 3), y: Math.round(top), width: 120, height: 1 }
      const readEdge = () => page.screenshot({ clip, animations: 'disabled' })
      const edge = await readEdge()
      await list.evaluate(node => { node.scrollTop = 16 })
      await expect(pinned).toBeHidden()
      await expect(list.locator('.message-user')).toBeInViewport()
      expect((await readRect(list.locator('.message-user'))).top).toBeLessThan((await readRect(shell)).top)
      await list.locator('.message-fork-btn').first().click({ trial: true })
      expect(await readEdge()).toEqual(edge)

      await list.evaluate(node => { node.scrollTop = node.scrollHeight })
      await expect(pinned).toBeVisible()
      expect(await readEdge()).toEqual(edge)
    }
  })
}

test('the latest user prompt stays pinned to the top once its reply takes over and only the sticky prompt keeps a shadow in both themes', async ({ page }) => {
  const state = createMockState()
  const now = Date.UTC(2026, 3, 11, 9, 30, 0)

  state.settings.language = 'en'
  state.columns[0].cards[0].messages = [
    {
      id: 'message-assistant-context',
      role: 'assistant',
      content: 'Earlier context before the latest prompt.',
      createdAt: new Date(now - 2_000).toISOString(),
    },
    {
      id: 'message-user-sticky-first',
      role: 'user',
      content: 'Keep this first tracked prompt visible while I read the first answer below.',
      createdAt: new Date(now - 1_000).toISOString(),
    },
    {
      id: 'message-assistant-reply-1',
      role: 'assistant',
      content: Array.from(
        { length: 24 },
        (_, index) => `Reply section ${index + 1}: ${'detail '.repeat(48)}`,
      ).join('\n\n'),
      createdAt: new Date(now).toISOString(),
    },
    {
      id: 'message-user-sticky-second',
      role: 'user',
      content: 'Keep this latest prompt visible while I read the answer below.',
      createdAt: new Date(now + 1_000).toISOString(),
    },
    {
      id: 'message-assistant-reply-2',
      role: 'assistant',
      content: Array.from(
        { length: 30 },
        (_, index) => `Second reply section ${index + 1}: ${'detail '.repeat(48)}`,
      ).join('\n\n'),
      createdAt: new Date(now + 2_000).toISOString(),
    },
  ]

  await mockAppApis(page, { state })
  await page.goto(appUrl)

  const messageList = page.locator('.message-list').first()
  const stickyShell = page.locator('.message-sticky-shell').first()
  const stickyBubble = stickyShell.locator('.message-user').first()
  const firstUserBubble = page.locator('[data-renderable-id="message-user-sticky-first"] .message-user').first()
  const secondUserMessage = page.locator('[data-renderable-id="message-user-sticky-second"]').first()
  const firstReply = page.locator('[data-renderable-id="message-assistant-reply-1"]').first()
  const secondReply = page.locator('[data-renderable-id="message-assistant-reply-2"]').first()
  const settingsTab = page.locator('#app-tab-settings')
  const ambienceTab = page.locator('#app-tab-ambience')
  const lightThemeButton = page.locator('#app-panel-settings .theme-toggle').first().locator('.theme-chip').first()

  const scrollEntryPastTop = async (entryLocator: Locator, offsetPastTop: number) => {
    await entryLocator.evaluate((node, nextOffsetPastTop) => {
      const container = node.closest('.message-list') as HTMLElement | null
      if (!container) {
        return
      }

      const targetTop =
        node.getBoundingClientRect().top - container.getBoundingClientRect().top + container.scrollTop
      container.scrollTop = Math.max(targetTop + nextOffsetPastTop, 0)
    }, offsetPastTop)
  }

  const expectStickyPrompt = async (theme: 'dark' | 'light') => {
    await scrollEntryPastTop(firstReply, 140)
    await expect(stickyShell).toContainText('Keep this first tracked prompt visible while I read the first answer below.')

    await scrollEntryPastTop(secondUserMessage, 12)
    await page.waitForTimeout(100)
    await expect(stickyShell).toHaveCount(0)

    await scrollEntryPastTop(secondReply, 140)
    await page.waitForTimeout(100)
    await expect(stickyShell).toHaveCount(1)
    await expect(stickyShell).toContainText('Keep this latest prompt visible while I read the answer below.')
    await expect.poll(async () => {
      const [listRect, stickyRect] = await Promise.all([readRect(messageList), readRect(stickyShell)])
      return Math.round(stickyRect.top - listRect.top)
    }).toBe(10)
    await expect.poll(async () => await readComputedValue(firstUserBubble, 'box-shadow')).toBe('none')
    await expect.poll(async () => await readComputedValue(stickyBubble, 'box-shadow')).not.toBe('none')

    await expect(stickyBubble).toHaveScreenshot(`message-last-user-sticky-${theme}.png`, {
      animations: 'disabled',
      caret: 'hide',
    })
  }

  await expectStickyPrompt('dark')

  await settingsTab.click()
  await lightThemeButton.click()
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light')
  await ambienceTab.click()

  await expectStickyPrompt('light')
})

for (const theme of ['dark', 'light'] as const) {
  test(`pinned image and caption leave the final reply readable in a short ${theme} pane`, async ({ page }) => {
    const state = createAttachmentPreviewState()
    state.settings.theme = theme
    state.settings.fontScale = theme === 'dark' ? 1 : 1.35
    const messages = state.columns[0]!.cards[0]!.messages
    messages[0]!.content = '帮我检查一下截图里的布局，窄窗口也要能看清楚。'
    messages.push({
      id: 'long-reply',
      role: 'assistant',
      content: '检查了项目名、会话标签和输入框。\n\n'.repeat(30) + '模型名不再遮住发送按钮。\n\n最后一行也能完整显示。',
      createdAt: '2026-04-05T12:09:00.000Z',
    })
    await mockAppApis(page, { state })
    await page.route('**/api/attachments/*', route => route.fulfill({ contentType: 'image/svg+xml', body: attachmentPreviewSvg }))
    await page.goto(appUrl)
    const list = page.locator('.message-list').first()
    const pinned = page.locator('.message-sticky-overlay')
    await expect(list).toBeVisible()
    await page.setViewportSize(theme === 'dark' ? { width: 390, height: 320 } : { width: 440, height: 380 })
    await list.evaluate(node => { node.scrollTop = node.scrollHeight })
    await expect(pinned.locator('.message-attachment-frame')).toBeVisible()
    await expect(pinned.locator('.message-sticky-preview-text')).toBeVisible()
    const last = list.locator('[data-renderable-id="long-reply"] p').last()
    await expect(last).toBeInViewport({ ratio: 1 })
    const fade = await pinned.evaluate(node => parseFloat(getComputedStyle(node, '::before').height))
    expect((await readRect(last)).top).toBeGreaterThanOrEqual((await readRect(pinned)).bottom + fade)
    await expect(page.locator('.message-transcript-shell')).toHaveScreenshot(`pinned-caption-short-${theme}.png`)
    // Exercise the desktop scroller with both an expanded and a cleared draft.
    await page.setViewportSize({ width: theme === 'dark' ? 390 : 980, height: 820 })
    await page.evaluate(() => { document.documentElement.dataset.sharedScrollPaint = 'true' })
    const input = page.locator('.composer-input-row textarea').first()
    const footer = page.locator('.card-footer').first()
    await input.focus()
    await expect(list).toHaveCSS('overflow-anchor', 'none')
    const start = await list.evaluate(node => node.clientHeight)
    const initial = await readRect(input)
    await input.fill('连续换行\n'.repeat(10))
    await expect.poll(async () => (await readRect(input)).height).toBeGreaterThan(initial.height + 80)
    expect(Math.abs(await list.evaluate(node => node.clientHeight) - start)).toBeLessThanOrEqual(1)
    await list.evaluate(node => { node.scrollTop = node.scrollHeight })
    await expect.poll(async () => (await readRect(last)).bottom).toBeLessThanOrEqual((await readRect(footer)).top)
    await expect(last).toBeInViewport({ ratio: 1 })
    await last.click({ trial: true })
    await input.click()
    await expect(input).toBeFocused()
    await input.fill('')
    await expect.poll(async () => (await readRect(input)).height).toBe(initial.height)
    expect(Math.abs(await list.evaluate(node => node.clientHeight) - start)).toBeLessThanOrEqual(1)
    await pinned.locator('.message-sticky-jump-target').click()
    await expect(pinned).toBeHidden()
  })
}

test('typing keeps the pinned prompt and run duration in layout', async ({ page }) => {
  const state = createRunDurationSummaryState('dark')
  state.columns[0]!.cards[0]!.messages[1]!.content += '\n\n正文。'.repeat(50)
  await mockAppApis(page, { state })
  await page.setViewportSize({ width: 900, height: 720 })
  await page.goto(appUrl)
  await page.evaluate(() => { document.documentElement.dataset.sharedScrollPaint = 'true' })
  const pin = page.locator('.message-sticky-overlay')
  const duration = page.locator('.message-run-duration')
  const composer = page.locator('textarea.control.textarea').first()
  await composer.click()
  await expect(pin).toBeVisible()
  await expect(duration).toBeInViewport()

  // A settled screenshot misses display:none during an intermediate flex layout.
  // The same trace must catch deliberate removal in a genuinely short pane.
  const client = await page.context().newCDPSession(page)
  const removed: string[] = []
  client.on('Tracing.dataCollected', ({ value }) => {
    for (const event of value) {
      const data = event.args?.data
      if (event.name === 'LayoutInvalidationTracking' && data?.reason === 'Removed from layout'
        && /message-sticky-overlay|message-run-duration/.test(data.nodeName)) {
        removed.push(data.nodeName)
      }
    }
  })
  const trace = async (action: () => Promise<void>) => {
    removed.length = 0
    await client.send('Tracing.start', {
      categories: 'disabled-by-default-devtools.timeline.invalidationTracking',
      transferMode: 'ReportEvents',
    })
    await action()
    const done = new Promise<void>(resolve => client.once('Tracing.tracingComplete', () => resolve()))
    await client.send('Tracing.end')
    await done
    return [...removed]
  }
  const typing = await trace(async () => {
    await composer.pressSequentially('abc', { delay: 60 })
    await page.keyboard.insertText('中文')
    await expect(composer).toHaveValue('abc中文')
  })
  const collapsed = await trace(async () => {
    await page.locator('.message-transcript-shell').evaluate(el => { el.style.flex = '0 0 5rem' })
    await expect(pin).toBeHidden()
  })
  await client.detach()
  expect(collapsed.some(name => name.includes('message-sticky-overlay'))).toBe(true)
  expect(typing).toEqual([])
})

test('desktop composer follows live font and line spacing changes without shifting the transcript', async ({ page }) => {
  const state = createMockState()
  state.columns[0]!.cards[0]!.messages = [{
    id: 'long-reply', role: 'assistant', content: '在这个窗口里调整字体和行距。\n\n'.repeat(45),
    createdAt: '2026-04-05T12:09:00.000Z',
  }]
  await mockAppApis(page, { state })
  await page.setViewportSize({ width: 1280, height: 960 })
  await page.goto(appUrl)
  await page.evaluate(() => { document.documentElement.dataset.sharedScrollPaint = 'true' })
  const input = page.locator('.composer-input-row textarea').first()
  const list = page.locator('.message-list').first()
  const draft = '保留草稿\n'.repeat(10)
  await input.fill(draft)
  await expect.poll(async () => (await readRect(input)).height).toBeGreaterThan(120)
  for (const [scale, spacing] of [[1, 1.35], [1.35, 1.35], [1, 1]] as const) {
    await page.locator('#app-tab-settings').click()
    await revealSettingsItem(page, 'typography')
    await page.locator('#font-scale-range').fill(String(scale))
    await page.locator('#line-height-range').fill(String(spacing))
    const firstHeight = await input.evaluate(node => new Promise<number>((resolve, reject) => {
      const deadline = performance.now() + 4000
      const sample = () => {
        if (node.clientWidth) resolve(node.getBoundingClientRect().height)
        else if (performance.now() >= deadline) reject(new Error('Board did not become visible'))
        else requestAnimationFrame(sample)
      }
      document.querySelector<HTMLElement>('#app-tab-ambience')!.click()
      requestAnimationFrame(sample)
    }))
    await expect(input).toHaveValue(draft)
    const heightError = (lines: number) => input.evaluate((node, count) => {
      const css = getComputedStyle(node)
      const target = Math.max(parseFloat(css.minHeight),
        count * parseFloat(css.lineHeight) + parseFloat(css.paddingTop) + parseFloat(css.paddingBottom))
      return Math.abs(node.getBoundingClientRect().height - target)
    }, lines)
    await expect.poll(() => heightError(8)).toBeLessThanOrEqual(1)
    expect(firstHeight).toBe((await readRect(input)).height)
    await input.fill('')
    await expect.poll(() => heightError(1)).toBeLessThanOrEqual(1)
    const start = (await readRect(list)).height
    const oneLine = (await readRect(input)).height
    await input.fill('字')
    await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
    expect((await readRect(input)).height).toBe(oneLine)
    expect((await readRect(list)).height).toBe(start)
    await input.fill(draft)
    await expect.poll(() => heightError(8)).toBeLessThanOrEqual(1)
    expect((await readRect(list)).height).toBe(start)
  }
})

test('sticky user prompts keep image attachments compact while reading the reply in both themes', async ({ page }) => {
  const state = createAttachmentPreviewState()
  state.settings.language = 'en'
  state.columns[0].cards[0].messages.push({
    id: 'assistant-image-sticky-reply',
    role: 'assistant',
    content: Array.from(
      { length: 30 },
      (_, index) => `Reply block ${index + 1}: ${'detail '.repeat(40)}`,
    ).join('\n\n'),
    createdAt: '2026-04-05T12:09:00.000Z',
  })

  await mockAppApis(page, { state })
  await page.route('**/api/attachments/*', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'image/svg+xml',
      body: attachmentPreviewSvg,
    })
  })
  await page.goto(appUrl)

  const messageList = page.locator('.message-list').first()
  const reply = page.locator('[data-renderable-id="assistant-image-sticky-reply"]').first()
  const stickyShell = page.locator('.message-sticky-shell').first()
  const stickyBubble = stickyShell.locator('.message-user').first()
  const stickyAttachmentFrame = stickyShell.locator('.message-attachment-frame').first()
  const settingsTab = page.locator('#app-tab-settings')
  const ambienceTab = page.locator('#app-tab-ambience')
  const lightThemeButton = page.locator('#app-panel-settings .theme-toggle').first().locator('.theme-chip').first()

  const scrollReplyPastTop = async () => {
    await reply.evaluate((node) => {
      const container = node.closest('.message-list') as HTMLElement | null
      if (!container) {
        return
      }

      const targetTop =
        node.getBoundingClientRect().top - container.getBoundingClientRect().top + container.scrollTop
      container.scrollTop = Math.max(targetTop + 160, 0)
    })
  }

  const expectStickyAttachment = async (theme: 'dark' | 'light') => {
    await scrollReplyPastTop()
    await expect(stickyShell).toBeVisible()
    await expect.poll(async () => {
      const [listRect, stickyRect] = await Promise.all([readRect(messageList), readRect(stickyShell)])
      return Math.round(stickyRect.top - listRect.top)
    }).toBe(10)
    await expect.poll(async () => (await readRect(stickyShell)).height).toBeLessThan(190)
    await expect
      .poll(async () => {
        const rect = await readRect(stickyAttachmentFrame)
        return Math.abs(rect.width - rect.height)
      })
      .toBeLessThan(3)
    await expect(stickyBubble).toHaveScreenshot(`message-sticky-attachment-${theme}.png`, {
      animations: 'disabled',
      caret: 'hide',
    })
  }

  await expectStickyAttachment('dark')

  await settingsTab.click()
  await lightThemeButton.click()
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light')
  await ambienceTab.click()

  await expectStickyAttachment('light')
})

test('sticky user prompts clamp long prompt previews in both themes', async ({ page }) => {
  const state = createMockState()
  const now = Date.UTC(2026, 3, 11, 10, 15, 0)

  state.settings.language = 'en'
  state.columns[0].cards[0].messages = [
    {
      id: 'message-assistant-long-sticky-context',
      role: 'assistant',
      content: 'Earlier context before the long prompt.',
      createdAt: new Date(now - 2_000).toISOString(),
    },
    {
      id: 'message-user-long-sticky',
      role: 'user',
      content: Array.from(
        { length: 10 },
        (_, index) => `Long sticky prompt line ${index + 1}: ${'detail '.repeat(18)}`,
      ).join('\n'),
      createdAt: new Date(now - 1_000).toISOString(),
    },
    {
      id: 'message-assistant-long-sticky-reply',
      role: 'assistant',
      content: Array.from(
        { length: 30 },
        (_, index) => `Reply section ${index + 1}: ${'detail '.repeat(48)}`,
      ).join('\n\n'),
      createdAt: new Date(now).toISOString(),
    },
  ]

  await mockAppApis(page, { state })
  await page.goto(appUrl)

  const messageList = page.locator('.message-list').first()
  const reply = page.locator('[data-renderable-id="message-assistant-long-sticky-reply"]').first()
  const stickyShell = page.locator('.message-sticky-shell').first()
  const stickyBubble = stickyShell.locator('.message-user').first()
  const settingsTab = page.locator('#app-tab-settings')
  const ambienceTab = page.locator('#app-tab-ambience')
  const lightThemeButton = page.locator('#app-panel-settings .theme-toggle').first().locator('.theme-chip').first()

  const scrollReplyPastTop = async () => {
    await reply.evaluate((node) => {
      const container = node.closest('.message-list') as HTMLElement | null
      if (!container) {
        return
      }

      const targetTop =
        node.getBoundingClientRect().top - container.getBoundingClientRect().top + container.scrollTop
      container.scrollTop = Math.max(targetTop + 180, 0)
    })
  }

  const expectClampedStickyPrompt = async (theme: 'dark' | 'light') => {
    await scrollReplyPastTop()
    await expect(stickyShell).toBeVisible()
    await expect(stickyShell).toContainText('Long sticky prompt line 1')
    await expect.poll(async () => {
      const [listRect, stickyRect] = await Promise.all([readRect(messageList), readRect(stickyShell)])
      return Math.round(stickyRect.top - listRect.top)
    }).toBe(10)
    await expect.poll(async () => (await readRect(stickyBubble)).height).toBeLessThan(180)

    await expect(stickyBubble).toHaveScreenshot(`message-sticky-long-prompt-${theme}.png`, {
      animations: 'disabled',
      caret: 'hide',
    })
  }

  await expectClampedStickyPrompt('dark')

  await settingsTab.click()
  await lightThemeButton.click()
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light')
  await ambienceTab.click()

  await expectClampedStickyPrompt('light')
})

test('sticky user prompts keep mixed CJK/Latin long text within the message list bounds', async ({ page }) => {
  const state = createMockState()
  const now = Date.UTC(2026, 3, 17, 10, 0, 0)

  state.settings.language = 'en'
  state.columns[0].cards[0].messages = [
    {
      id: 'message-assistant-mixed-context',
      role: 'assistant',
      content: 'Earlier reply so the mixed prompt can scroll into sticky mode.',
      createdAt: new Date(now - 2_000).toISOString(),
    },
    {
      id: 'message-user-mixed-overflow',
      role: 'user',
      content:
        '复用对方的skill省的要复制一遍这个复用功能做成设置项里的开关默认开启add就会把这些转义字符当字面路径传进去git当然找不到文件',
      createdAt: new Date(now - 1_000).toISOString(),
    },
    {
      id: 'message-assistant-mixed-reply',
      role: 'assistant',
      content: Array.from(
        { length: 14 },
        (_, index) => `Reply block ${index + 1}: ${'detail '.repeat(48)}`,
      ).join('\n\n'),
      createdAt: new Date(now).toISOString(),
    },
  ]

  await mockAppApis(page, { state })
  await page.setViewportSize({ width: 520, height: 720 })
  await page.goto(appUrl)

  const messageList = page.locator('.message-list').first()
  const reply = page.locator('[data-renderable-id="message-assistant-mixed-reply"]').first()
  const stickyShell = page.locator('.message-sticky-shell').first()
  const stickyBubble = stickyShell.locator('.message-user').first()

  await reply.evaluate((node) => {
    const container = node.closest('.message-list') as HTMLElement | null
    if (!container) {
      return
    }
    const targetTop =
      node.getBoundingClientRect().top - container.getBoundingClientRect().top + container.scrollTop
    container.scrollTop = Math.max(targetTop + 180, 0)
  })

  await expect(stickyShell).toBeVisible()
  await expect(stickyShell).toContainText('复用对方的skill')

  const readContentBox = async (locator: Locator) =>
    locator.evaluate((node) => {
      const rect = node.getBoundingClientRect()
      const style = window.getComputedStyle(node)
      return {
        left: rect.left + parseFloat(style.paddingLeft || '0'),
        right: rect.right - parseFloat(style.paddingRight || '0'),
      }
    })

  await expect.poll(async () => {
    const cardShell = stickyBubble.locator('xpath=ancestor::*[contains(concat(" ",normalize-space(@class)," "), " card-shell ")][1]')
    const [cardBox, bubbleRect, listBox] = await Promise.all([
      readContentBox(cardShell),
      readRect(stickyBubble),
      readContentBox(messageList),
    ])
    return {
      overflowsCardRight: bubbleRect.right > cardBox.right + 0.5,
      overflowsCardLeft: bubbleRect.left < cardBox.left - 0.5,
      overflowsListRight: bubbleRect.right > listBox.right + 0.5,
      overflowsListLeft: bubbleRect.left < listBox.left - 0.5,
    }
  }).toEqual({ overflowsCardRight: false, overflowsCardLeft: false, overflowsListRight: false, overflowsListLeft: false })
})

test('sticky prompt waits until the latest image prompt has fully cleared the top edge in both themes', async ({ page }) => {
  const state = createMockState()
  const now = Date.UTC(2026, 3, 11, 11, 0, 0)
  state.settings.language = 'en'
  state.columns[0].cards[0].messages = [
    {
      id: 'assistant-image-boundary-context',
      role: 'assistant',
      content: 'Earlier context before the tracked prompt.',
      createdAt: new Date(now - 2_000).toISOString(),
    },
    {
      id: 'user-image-boundary-first',
      role: 'user',
      content: 'Keep this first prompt pinned until the image prompt has fully passed the top edge.',
      createdAt: new Date(now - 1_000).toISOString(),
    },
    {
      id: 'assistant-image-boundary-reply-1',
      role: 'assistant',
      content: Array.from(
        { length: 24 },
        (_, index) => `First reply block ${index + 1}: ${'detail '.repeat(44)}`,
      ).join('\n\n'),
      createdAt: new Date(now).toISOString(),
    },
    {
      id: 'user-image-boundary-second',
      role: 'user',
      content: 'Only pin this image prompt after its reply actually takes over the reading area.',
      createdAt: new Date(now + 1_000).toISOString(),
      meta: attachImagesToMessageMeta([
        {
          id: 'attachment-boundary-1',
          fileName: 'boundary-reference.png',
          mimeType: 'image/png',
          sizeBytes: 38_400,
        },
      ]),
    },
    {
      id: 'assistant-image-boundary-reply-2',
      role: 'assistant',
      content: Array.from(
        { length: 30 },
        (_, index) => `Second reply block ${index + 1}: ${'detail '.repeat(40)}`,
      ).join('\n\n'),
      createdAt: new Date(now + 2_000).toISOString(),
    },
  ]

  await mockAppApis(page, { state })
  await page.route('**/api/attachments/*', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'image/svg+xml',
      body: attachmentPreviewSvg,
    })
  })
  await page.goto(appUrl)

  const messageList = page.locator('.message-list').first()
  const imagePrompt = messageList.locator('[data-renderable-id="user-image-boundary-second"]').first()
  const secondReply = messageList.locator('[data-renderable-id="assistant-image-boundary-reply-2"]').first()
  const stickyShell = page.locator('.message-sticky-shell').first()
  const settingsTab = page.locator('#app-tab-settings')
  const ambienceTab = page.locator('#app-tab-ambience')
  const lightThemeButton = page.locator('#app-panel-settings .theme-toggle').first().locator('.theme-chip').first()

  const scrollEntryPastTop = async (entryLocator: Locator, offsetPastTop: number) => {
    await entryLocator.evaluate((node, nextOffsetPastTop) => {
      const container = node.closest('.message-list') as HTMLElement | null
      if (!container) {
        return
      }

      const targetTop =
        node.getBoundingClientRect().top - container.getBoundingClientRect().top + container.scrollTop
      container.scrollTop = Math.max(targetTop + nextOffsetPastTop, 0)
    }, offsetPastTop)
  }

  const expectStickyBoundary = async () => {
    await scrollEntryPastTop(imagePrompt, 16)
    await page.waitForTimeout(100)
    await expect(stickyShell).toHaveCount(0)

    await scrollEntryPastTop(secondReply, 140)
    await page.waitForTimeout(100)
    await expect(stickyShell).toHaveCount(1)
    await expect(stickyShell).toContainText(
      'Only pin this image prompt after its reply actually takes over the reading area.',
    )
  }

  await expectStickyBoundary()

  await settingsTab.click()
  await lightThemeButton.click()
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light')
  await ambienceTab.click()

  await expectStickyBoundary()
})

test('assistant replies use the full message lane in both themes and narrow layouts', async ({ page }) => {
  const state = createMockState()
  const now = new Date().toISOString()

  state.columns[0].cards[0].messages = [
    {
      id: 'message-assistant-wide-1',
      role: 'assistant',
      content: [
        '可以，下面直接给你一组“结构化输出”示例，覆盖常见形式。',
        '',
        '1. 列表',
        '',
        '- 状态：成功',
        '- 模式：演示',
        '- 数量：多种格式',
        '',
        '2. 说明',
        '',
        'This intentionally long assistant reply should stretch across the full available lane instead of stopping early and leaving an empty gutter on the right. '.repeat(
          6,
        ),
      ].join('\n'),
      createdAt: now,
    },
  ]

  await mockAppApis(page, { state })
  await page.setViewportSize({ width: 1440, height: 960 })
  await page.goto(appUrl)

  const messageList = page.locator('.message-list').first()
  const assistantMessage = page.locator('.message-assistant').first()
  const settingsTab = page.locator('#app-tab-settings')
  const ambienceTab = page.locator('#app-tab-ambience')
  const lightThemeButton = page.locator('#app-panel-settings .theme-toggle').first().locator('.theme-chip').first()
  const darkThemeButton = page.locator('#app-panel-settings .theme-toggle').first().locator('.theme-chip').nth(1)

  const expectAssistantToFillLane = async () => {
    await assistantMessage.scrollIntoViewIfNeeded()
    await expect.poll(async () => {
      const [laneWidth, bubbleWidth] = await Promise.all([
        readContentWidth(messageList),
        assistantMessage.evaluate((node) => node.getBoundingClientRect().width),
      ])

      return laneWidth - bubbleWidth
    }).toBeLessThan(8)
  }

  await expect(assistantMessage).toBeVisible()
  await expectAssistantToFillLane()

  await settingsTab.click()
  await lightThemeButton.click()
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light')
  await ambienceTab.click()
  await expectAssistantToFillLane()

  await page.setViewportSize({ width: 390, height: 844 })
  await expectAssistantToFillLane()

  await settingsTab.click()
  await darkThemeButton.click()
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
  await ambienceTab.click()
  await expectAssistantToFillLane()
})

test('message section headings stay quiet while nested bullets remain readable in both themes', async ({ page }) => {
  const state = createMockState()
  const now = new Date().toISOString()

  state.columns[0].cards[0].messages = [
    {
      id: 'message-assistant-section-list-1',
      role: 'assistant',
      content: [
        '下面是这次 IDE 优化的处理情况：',
        '',
        '- 已经做过的部分:',
        '  - ChatCard、PaneView、WorkspaceColumn 先做了渲染减负',
        '  - 流式输出改成 requestAnimationFrame 节流，避免每个 token 都直接刷一次 React',
        '',
        '- 还没兜住的地方:',
        '  - App render 仍会重算部分会话摘要',
        '  - 草稿同步路径还有多余写入',
      ].join('\n'),
      createdAt: now,
    },
  ]

  await mockAppApis(page, { state })
  await page.goto(appUrl)

  const assistantMessage = page.locator('.message-assistant').first()
  const topLevelSection = assistantMessage.locator('.message-content > ul > li').first()
  const nestedBullet = topLevelSection.locator('ul > li').first()
  const settingsTab = page.locator('#app-tab-settings')
  const ambienceTab = page.locator('#app-tab-ambience')
  const lightThemeButton = page.locator('#app-panel-settings .theme-toggle').first().locator('.theme-chip').first()

  const expectSectionGrouping = async (theme: 'dark' | 'light') => {
    await expect(assistantMessage).toBeVisible()
    await expect.poll(async () => await readComputedValue(topLevelSection, 'list-style-type')).toBe('none')
    await expect.poll(async () => (await readComputedValue(nestedBullet, 'list-style-type')) !== 'none').toBeTruthy()
    await expect(assistantMessage).toHaveScreenshot(`message-section-list-${theme}.png`, {
      animations: 'disabled',
      caret: 'hide',
    })
  }

  await expectSectionGrouping('dark')

  await settingsTab.click()
  await lightThemeButton.click()
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light')
  await ambienceTab.click()

  await expectSectionGrouping('light')
})

test('typing leaves idle fenced code in the transcript and preserves horizontal access', async ({ page }) => {
  test.slow()
  const state = createQuietMarkdownState()
  const line = 'const values = [' + '1234, '.repeat(50) + ']'
  state.columns[0]!.cards[0]!.messages[0]!.content = ['```ts', line, '  return values', '```'].join('\n')
  await mockAppApis(page, { state })
  await page.goto(appUrl)
  const block = page.locator('[data-renderable-id="assistant-inline-markdown-1"] pre').first()
  const composer = page.locator('textarea.control.textarea').first()
  for (const theme of ['dark', 'light'] as const) {
    await page.evaluate(value => document.documentElement.dataset.theme = value, theme)
    await composer.click()
    await composer.pressSequentially('abc')
    await expect(block).toHaveCSS('overflow-x', 'hidden')
    const height = await block.evaluate(el => el.offsetHeight)
    const code = block.locator('code')
    const original = await code.textContent()
    await code.evaluate(el => { el.textContent = 'return 1' })
    await expect(block).not.toHaveAttribute('tabindex', '0')
    await block.hover()
    await expect(block).toHaveCSS('overflow-x', 'hidden')
    await block.evaluate(el => { el.style.width = '36px' })
    await expect(block).toHaveAttribute('tabindex', '0')
    await block.evaluate(el => { el.style.removeProperty('width') })
    await expect(block).not.toHaveAttribute('tabindex', '0')
    await code.evaluate((el, value) => { el.textContent = value }, original)
    await expect(block).toHaveAttribute('tabindex', '0')
    await block.hover()
    await expect(block).toHaveCSS('overflow-x', 'auto')
    expect(await block.evaluate(el => el.offsetHeight)).toBe(height)
    await block.evaluate(el => { el.scrollLeft = 80 })
    await composer.click()
    expect(await block.evaluate(el => el.scrollLeft)).toBe(80)
    await block.click()
    await page.mouse.move(0, 0)
    await expect(block).toBeFocused()
    await block.press('ArrowRight')
    await expect.poll(() => block.evaluate(el => el.scrollLeft)).toBeGreaterThan(80)
    await composer.click()
    await block.evaluate(el => { el.scrollLeft = 0 })
    await expect(block).toHaveScreenshot('fenced-code-' + theme + '.png', { animations: 'disabled' })
  }
})

test('assistant markdown inline code and file links stay quiet in both themes', async ({ page }) => {
  await mockAppApis(page, { state: createQuietMarkdownState() })
  await page.goto(appUrl)

  const assistantMessage = page.locator('[data-renderable-id="assistant-inline-markdown-1"]').first()
  const inlineCode = assistantMessage.locator('code').first()
  const firstLink = assistantMessage.locator('a').first()
  const settingsTab = page.locator('#app-tab-settings')
  const ambienceTab = page.locator('#app-tab-ambience')
  const lightThemeButton = page.locator('#app-panel-settings .theme-toggle').first().locator('.theme-chip').first()

  const expectQuietMarkdown = async (theme: 'dark' | 'light') => {
    await expect(assistantMessage).toBeVisible()
    await expect(inlineCode).toContainText('codex exec')
    await expect(firstLink).toContainText('shared/i18n.ts')

    await expect(assistantMessage).toHaveScreenshot(`message-inline-markdown-quiet-${theme}.png`, {
      animations: 'disabled',
      caret: 'hide',
    })
  }

  await expectQuietMarkdown('dark')

  await settingsTab.click()
  await lightThemeButton.click()
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light')
  await ambienceTab.click()

  await expectQuietMarkdown('light')
})

test('malformed assistant markdown does not expose backticks or inflate blank space in both themes', async ({ page }) => {
  await page.setViewportSize({ width: 520, height: 720 })
  await mockAppApis(page, { state: createMalformedMarkdownRecoveryState() })
  await page.goto(appUrl)

  const assistantMessage = page.locator('[data-renderable-id="assistant-malformed-markdown-recovery-1"]').first()

  const expectRecoveredMarkdown = async (theme: 'dark' | 'light') => {
    await expect(assistantMessage).toBeVisible()
    await expect(assistantMessage).toContainText('卧室同时塞入床')
    await expect(assistantMessage).not.toContainText('`')
    expect((await readRect(assistantMessage)).height).toBeLessThan(150)

    await expect(assistantMessage).toHaveScreenshot(`message-malformed-markdown-recovery-${theme}.png`, {
      animations: 'disabled',
      caret: 'hide',
    })
  }

  await expectRecoveredMarkdown('dark')

  await page.evaluate(() => {
    document.documentElement.setAttribute('data-theme', 'light')
  })
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light')

  await expectRecoveredMarkdown('light')
})

test('structured command and reasoning blocks stay quiet across themes', async ({ page }) => {
  await mockAppApis(page, { state: createStructuredChatState() })
  await page.goto(appUrl)
  await page.locator('.structured-group-summary-row').first().waitFor()

  const commandGroup = page.locator('.structured-command-group').first()
  const groupSummaryRow = page.locator('.structured-group-summary-row').first()
  const groupSummaryText = groupSummaryRow.locator('.structured-group-summary-text')
  const commandInline = commandGroup.locator('.structured-command-inline').first()
  const secondCommandInline = commandGroup.locator('.structured-command-inline').nth(1)
  const commandRow = commandInline.locator('.structured-command-inline-row')
  const commandLabel = commandInline.locator('.structured-command-label')
  const commandText = commandInline.locator('.structured-command-text')
  const reasoningCard = page.locator('.structured-reasoning-card').first()
  const reasoningText = reasoningCard.locator('.structured-preview-text')
  const settingsTab = page.locator('#app-tab-settings')
  const ambienceTab = page.locator('#app-tab-ambience')
  const lightThemeButton = page.locator('#app-panel-settings .theme-toggle').first().locator('.theme-chip').first()

  await expect(commandGroup.locator('.structured-command-inline-row')).toHaveCount(0)
  await expect(commandGroup.locator('.structured-group-summary-text')).toContainText('Ran 2 commands')
  await expect(reasoningCard).toContainText('Check the renderer bridge next')
  await expect(reasoningCard.locator('.structured-reasoning-label')).toContainText('Thinking')
  expect((await readRect(groupSummaryRow)).height).toBeLessThan(32)
  expect((await readRect(reasoningCard)).height).toBeLessThan(36)
  expect(isTransparentColor(await readComputedValue(groupSummaryRow, 'background-color'))).toBeTruthy()
  expect(isTransparentColor(await readComputedValue(reasoningCard, 'background-color'))).toBeTruthy()
  await expect(commandGroup).toHaveScreenshot('structured-command-group-dark.png', {
    animations: 'disabled',
    caret: 'hide',
  })

  const darkReasoningBackground = await readComputedRgb(reasoningCard, 'background-color')
  expect(maxChannel(darkReasoningBackground)).toBeLessThan(90)
  expect(lacksGreenCast(darkReasoningBackground)).toBeTruthy()

  await groupSummaryRow.click()
  await expect(commandGroup.locator('.structured-command-inline-row')).toHaveCount(2)
  await expect(commandLabel).toContainText('Git command')
  await expect(secondCommandInline).toContainText('Read file')
  await expect(commandInline.locator('.structured-command-dot')).toHaveCount(0)
  expect(await readComputedValue(commandLabel, 'font-size')).toBe(await readComputedValue(commandText, 'font-size'))
  expect(await readComputedValue(commandLabel, 'font-family')).toBe(await readComputedValue(commandText, 'font-family'))
  expect(await readComputedValue(commandLabel, 'text-transform')).toBe('none')
  expect(Number.parseFloat(await readComputedValue(groupSummaryText, 'font-size'))).toBeLessThanOrEqual(10.25)
  expect(Number.parseFloat(await readComputedValue(commandText, 'font-size'))).toBeLessThanOrEqual(10.75)
  expect(Number.parseFloat(await readComputedValue(reasoningText, 'font-size'))).toBeLessThanOrEqual(10.25)
  await commandRow.click()
  const dialog = page.getByRole('dialog')
  const dialogCard = dialog.locator('.structured-preview-card')
  await expect(dialog.getByRole('button', { name: 'Close details' })).toBeFocused()
  await expect(dialog).toContainText('git status --short')
  await expect(dialog).toContainText('M src/App.tsx')
  const darkDialogBackground = await readComputedRgb(dialogCard, 'background-color')
  expect(maxChannel(darkDialogBackground)).toBeLessThan(90)
  expect(lacksGreenCast(darkDialogBackground)).toBeTruthy()
  await dialog.getByRole('button', { name: 'Close details' }).click()
  await expect(dialog).toBeHidden()
  await groupSummaryRow.click()

  await settingsTab.click()
  await lightThemeButton.click()
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light')
  await ambienceTab.click()

  await expect(commandGroup.locator('.structured-command-inline-row')).toHaveCount(0)
  expect((await readRect(groupSummaryRow)).height).toBeLessThan(32)
  expect((await readRect(reasoningCard)).height).toBeLessThan(36)
  await expect(commandGroup).toHaveScreenshot('structured-command-group-light.png', {
    animations: 'disabled',
    caret: 'hide',
  })

  await groupSummaryRow.click()
  await expect(commandGroup.locator('.structured-command-inline-row')).toHaveCount(2)
  await expect(commandInline).toBeVisible()
  await commandRow.click()
  await expect(dialog).toContainText('git status --short')
  const lightDialogBackground = await readComputedRgb(dialogCard, 'background-color')
  expect(maxChannel(lightDialogBackground)).toBeGreaterThan(180)
})

test('structured zh-CN activity rows keep compact typography across themes', async ({ page }) => {
  await mockAppApis(page, { state: createStructuredChatStateZh() })
  await page.goto(appUrl)
  await page.locator('.structured-group-summary-row').first().waitFor()

  const commandGroup = page.locator('.structured-command-group').first()
  const groupSummaryRow = page.locator('.structured-group-summary-row').first()
  const groupSummaryText = groupSummaryRow.locator('.structured-group-summary-text')
  const groupSummaryChevron = groupSummaryRow.locator('.structured-group-chevron')
  const reasoningCard = page.locator('.structured-reasoning-card').first()
  const reasoningText = reasoningCard.locator('.structured-preview-text')
  const settingsTab = page.locator('#app-tab-settings')
  const ambienceTab = page.locator('#app-tab-ambience')
  const lightThemeButton = page.locator('#app-panel-settings .theme-toggle').first().locator('.theme-chip').first()

  const expectCompactTypography = async () => {
    await expect(commandGroup.locator('.structured-command-inline-row')).toHaveCount(0)
    await expect(groupSummaryText).toContainText('\u6267\u884C\u4E86 3 \u6761\u547D\u4EE4')
    await expect(reasoningCard).toContainText('Inspecting image support')
    await expect(reasoningCard.locator('.structured-reasoning-label')).toContainText('\u601D\u8003\u4E2D')

    const [summaryTextRect, summaryChevronRect] = await Promise.all([
      readRect(groupSummaryText),
      readRect(groupSummaryChevron),
    ])
    expect(summaryChevronRect.left).toBeGreaterThanOrEqual(summaryTextRect.right - 1)

    await groupSummaryRow.click()

    const commandRows = commandGroup.locator('.structured-command-inline-row')
    await expect(commandRows).toHaveCount(3)

    const firstLabel = commandRows.nth(0).locator('.structured-command-label')
    const firstText = commandRows.nth(0).locator('.structured-command-text')
    const thirdLabel = commandRows.nth(2).locator('.structured-command-label')
    const summaryFontSize = await readComputedValue(groupSummaryText, 'font-size')

    await expect(firstLabel).toContainText('\u8BFB\u53D6\u6587\u4EF6')
    await expect(commandRows.nth(0)).toContainText('ChatCard.tsx')
    await expect(commandRows.nth(1)).toContainText('index.css')
    await expect(thirdLabel).toContainText('Git \u547D\u4EE4')
    expect(summaryFontSize).toBe(await readComputedValue(firstLabel, 'font-size'))
    expect(summaryFontSize).toBe(await readComputedValue(firstText, 'font-size'))
    expect(summaryFontSize).toBe(await readComputedValue(thirdLabel, 'font-size'))
    expect(summaryFontSize).toBe(await readComputedValue(reasoningText, 'font-size'))
    expect(await readComputedValue(firstLabel, 'text-transform')).toBe('none')
    expect(Number.parseFloat(summaryFontSize)).toBeLessThanOrEqual(10.25)
    expect(isTransparentColor(await readComputedValue(reasoningCard, 'background-color'))).toBeTruthy()

    await groupSummaryRow.click()
    await expect(commandRows).toHaveCount(0)
  }

  await expectCompactTypography()

  await settingsTab.click()
  await lightThemeButton.click()
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light')
  await ambienceTab.click()

  await expectCompactTypography()
})

test('structured activity rows wrap cleanly on narrow viewports in both themes', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await mockAppApis(page, { state: createStructuredChatStateZh() })
  await page.goto(appUrl)
  await page.locator('.structured-group-summary-row').first().waitFor()

  const commandGroup = page.locator('.structured-command-group').first()
  const groupSummaryRow = page.locator('.structured-group-summary-row').first()
  const reasoningCard = page.locator('.structured-reasoning-card').first()
  const settingsTab = page.locator('#app-tab-settings')
  const ambienceTab = page.locator('#app-tab-ambience')
  const lightThemeButton = page.locator('#app-panel-settings .theme-toggle').first().locator('.theme-chip').first()

  const expectNarrowLayout = async (theme: 'dark' | 'light') => {
    await expect(commandGroup.locator('.structured-command-inline-row')).toHaveCount(0)
    await groupSummaryRow.click()

    const commandRows = commandGroup.locator('.structured-command-inline-row')
    await expect(commandRows).toHaveCount(3)

    const groupRect = await readRect(commandGroup)
    for (let index = 0; index < 3; index += 1) {
      const rowRect = await readRect(commandRows.nth(index))
      expect(rowRect.left).toBeGreaterThanOrEqual(groupRect.left - 1)
      expect(rowRect.right).toBeLessThanOrEqual(groupRect.right + 1)
    }

    const reasoningRect = await readRect(reasoningCard)
    expect(reasoningRect.left).toBeGreaterThanOrEqual(groupRect.left - 1)
    expect(reasoningRect.right).toBeLessThanOrEqual(groupRect.right + 1)

    await expect(commandGroup).toHaveScreenshot(`structured-command-group-zh-narrow-${theme}.png`, {
      animations: 'disabled',
      caret: 'hide',
    })

    await groupSummaryRow.click()
    await expect(commandRows).toHaveCount(0)
  }

  await expectNarrowLayout('dark')

  await settingsTab.click()
  await lightThemeButton.click()
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light')
  await ambienceTab.click()

  await expectNarrowLayout('light')
})

test('structured activity stays quiet inside the full chat card across themes', async ({ page }) => {
  await mockAppApis(page, { state: createStructuredChatStateZh() })
  await page.goto(appUrl)
  await page.locator('.card-shell').first().waitFor()

  const cardShell = page.locator('.card-shell').first()
  const settingsTab = page.locator('#app-tab-settings')
  const ambienceTab = page.locator('#app-tab-ambience')
  const lightThemeButton = page.locator('#app-panel-settings .theme-toggle').first().locator('.theme-chip').first()

  await expect(cardShell).toHaveScreenshot('structured-command-card-full-dark.png', {
    animations: 'disabled',
    caret: 'hide',
  })

  await settingsTab.click()
  await lightThemeButton.click()
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light')
  await ambienceTab.click()

  await expect(cardShell).toHaveScreenshot('structured-command-card-full-light.png', {
    animations: 'disabled',
    caret: 'hide',
  })
})

test('streaming structured command groups avoid duplicate inline cursors across themes', async ({ page }) => {
  await mockAppApis(page, { state: createStreamingStructuredCommandGroupState() })
  await page.goto(appUrl)
  await page.locator('.structured-command-group').first().waitFor()

  const commandGroup = page.locator('.structured-command-group').first()
  const streamingIndicator = page.locator('.streaming-indicator')
  const settingsTab = page.locator('#app-tab-settings')
  const ambienceTab = page.locator('#app-tab-ambience')
  const lightThemeButton = page.locator('#app-panel-settings .theme-toggle').first().locator('.theme-chip').first()

  const countInlineGroupCursors = async () =>
    commandGroup.evaluate((node) =>
      Array.from(node.children).filter((child) => {
        const pseudoContent = getComputedStyle(child, '::after').content
        return pseudoContent !== 'none' && pseudoContent !== 'normal' && pseudoContent !== '""'
      }).length,
    )

  await expect(commandGroup.locator('.structured-command-inline-row')).toHaveCount(3)
  await expect(commandGroup.locator('.structured-group-summary-text')).toContainText('Ran 3 commands')
  await expect(streamingIndicator).toContainText('Writing')
  expect(await countInlineGroupCursors()).toBe(0)
  await expect(commandGroup).toHaveScreenshot('structured-command-group-streaming-dark.png', {
    animations: 'disabled',
    caret: 'hide',
  })

  await settingsTab.click()
  await lightThemeButton.click()
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light')
  await ambienceTab.click()

  await expect(commandGroup.locator('.structured-command-inline-row')).toHaveCount(3)
  await expect(streamingIndicator).toContainText('Writing')
  expect(await countInlineGroupCursors()).toBe(0)
  await expect(commandGroup).toHaveScreenshot('structured-command-group-streaming-light.png', {
    animations: 'disabled',
    caret: 'hide',
  })
})

test('windowed structured tool groups reveal older activity quietly across themes', async ({ page }) => {
  await page.setViewportSize({ width: 560, height: 800 })
  await mockAppApis(page, { state: createWindowedStreamingStructuredCommandGroupState() })
  await page.goto(appUrl)

  const commandGroup = page.locator('.structured-command-group').first()
  const commandRows = commandGroup.locator('.structured-command-inline-row')
  const windowNote = commandGroup.locator('.structured-group-window-note')
  const revealButton = windowNote.locator('.structured-group-reveal-button')
  const settingsTab = page.locator('#app-tab-settings')
  const ambienceTab = page.locator('#app-tab-ambience')
  const lightThemeButton = page.locator('#app-panel-settings .theme-toggle').first().locator('.theme-chip').first()

  await expect(commandRows).toHaveCount(20)
  await expect(windowNote).toContainText('45 earlier activities hidden')
  await expect(revealButton).toHaveText('Show 45 earlier')
  await expect(windowNote).toHaveScreenshot('structured-group-window-note-dark.png', {
    animations: 'disabled',
    caret: 'hide',
  })

  await settingsTab.click()
  await lightThemeButton.click()
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light')
  await ambienceTab.click()

  await expect(windowNote).toHaveScreenshot('structured-group-window-note-light.png', {
    animations: 'disabled',
    caret: 'hide',
  })

  await revealButton.click()
  await expect(commandRows).toHaveCount(65)
  await expect(windowNote).toHaveCount(0)
})

test('streaming plain replies keep inline cursor blocks out of the transcript across themes', async ({ page }) => {
  await mockAppApis(page, { state: createStreamingPlainTranscriptState() })
  await page.goto(appUrl)

  const assistantArticle = page
    .locator('[data-renderable-id="assistant-streaming-plain-1"] article.message-assistant')
    .first()
  const streamingIndicator = page.locator('.streaming-indicator')
  const settingsTab = page.locator('#app-tab-settings')
  const ambienceTab = page.locator('#app-tab-ambience')
  const lightThemeButton = page.locator('#app-panel-settings .theme-toggle').first().locator('.theme-chip').first()

  const countInlineCursors = async () =>
    assistantArticle.evaluate((node) =>
      Array.from(node.children).filter((child) => {
        const pseudoContent = getComputedStyle(child, '::after').content
        return pseudoContent !== 'none' && pseudoContent !== 'normal' && pseudoContent !== '""' && pseudoContent !== "''"
      }).length,
    )

  const expectQuietStreamingReply = async (theme: 'dark' | 'light') => {
    await expect(assistantArticle).toBeVisible()
    await expect(assistantArticle).toContainText('尚未解决')
    await expect(streamingIndicator).toContainText('生成中')
    expect(await countInlineCursors()).toBe(0)
    await expect(assistantArticle).toHaveScreenshot(`message-streaming-no-inline-cursor-${theme}.png`, {
      animations: 'disabled',
      caret: 'hide',
    })
  }

  await expectQuietStreamingReply('dark')

  await settingsTab.click()
  await lightThemeButton.click()
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light')
  await ambienceTab.click()

  await expectQuietStreamingReply('light')
})

test('message attachment previews open a zoomable lightbox across themes', async ({ page }) => {
  await mockAppApis(page, { state: createAttachmentPreviewState() })
  await page.route('**/api/attachments/*', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'image/svg+xml',
      body: attachmentPreviewSvg,
    })
  })
  await page.goto(appUrl)
  await page.locator('.message-attachment-frame').first().waitFor()

  const attachmentFrame = page.locator('.message-attachment-frame').first()
  const attachmentImage = attachmentFrame.locator('.message-attachment-image')
  const settingsTab = page.locator('#app-tab-settings')
  const ambienceTab = page.locator('#app-tab-ambience')
  const lightThemeButton = page.locator('#app-panel-settings .theme-toggle').first().locator('.theme-chip').first()
  await expect(attachmentImage).toBeVisible()
  await expect
    .poll(() => attachmentImage.evaluate((node) => (node as HTMLImageElement).complete))
    .toBeTruthy()
  const inlineFrameRect = await readRect(attachmentFrame)
  expect(inlineFrameRect.width).toBeLessThan(160)
  expect(inlineFrameRect.height).toBeLessThan(160)
  expect(Math.abs(inlineFrameRect.width - inlineFrameRect.height)).toBeLessThan(3)
  await expect(attachmentFrame).toHaveScreenshot('message-attachment-inline-dark.png', {
    animations: 'disabled',
    caret: 'hide',
  })

  await attachmentFrame.click()

  const dialog = page.getByRole('dialog')
  const dialogImage = dialog.locator('.image-lightbox-image')
  const percent = dialog.locator('.image-lightbox-percent')
  const minimumPreviewWidth = inlineFrameRect.width * 1.6

  await expect(dialog).toBeVisible()
  await expect(dialogImage).toBeVisible()
  await expect.poll(async () => (await readRect(dialogImage)).width).toBeGreaterThan(minimumPreviewWidth)
  await expect(dialog).toHaveScreenshot('message-attachment-preview-dark.png', {
    animations: 'disabled',
    caret: 'hide',
  })

  // 滚轮以光标为锚放大，双击回到适应窗口
  const fitPercent = await percent.textContent()
  const imageBox = (await dialogImage.boundingBox())!
  await page.mouse.move(imageBox.x + imageBox.width / 2, imageBox.y + imageBox.height / 2)
  await page.mouse.wheel(0, -400)
  await expect.poll(async () => (await readRect(dialogImage)).width).toBeGreaterThan(imageBox.width * 1.5)
  await expect(percent).not.toHaveText(fitPercent ?? '')
  await dialogImage.dblclick()
  await expect(percent).toHaveText(fitPercent ?? '')

  await dialog.locator('.image-lightbox-close').click()
  await expect(dialog).toBeHidden()

  await settingsTab.click()
  await lightThemeButton.click()
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light')
  await ambienceTab.click()
  await expect(attachmentFrame).toHaveScreenshot('message-attachment-inline-light.png', {
    animations: 'disabled',
    caret: 'hide',
  })
  await attachmentFrame.click()

  await expect(dialog).toBeVisible()
  await expect.poll(async () => (await readRect(dialogImage)).width).toBeGreaterThan(minimumPreviewWidth)
  await page.keyboard.press('Escape')
  await expect(dialog).toBeHidden()
  await attachmentFrame.click()
  await expect(dialog).toBeVisible()
  await expect(dialog).toHaveScreenshot('message-attachment-preview-light.png', {
    animations: 'disabled',
    caret: 'hide',
  })
})

test('assistant markdown images open the lightbox and arrow keys switch between them', async ({ page }) => {
  const state = createMockState()
  state.settings.language = 'zh-CN'
  const svgA = `data:image/svg+xml;utf8,${encodeURIComponent(attachmentPreviewSvg)}`
  const svgB = `data:image/svg+xml;utf8,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="400" height="300"><rect width="400" height="300" fill="#e0703a"/></svg>')}`
  state.columns[0]!.cards[0]!.messages = [
    {
      id: 'assistant-images-1',
      role: 'assistant',
      content: `效果图如下：

![首页截图](${svgA})

![设置页截图](${svgB})`,
      createdAt: '2026-04-05T12:08:00.000Z',
    },
  ]
  await mockAppApis(page, { state })
  await page.goto(appUrl)

  const inlineImage = page.locator('.message-content img.message-zoomable-image').first()
  await inlineImage.waitFor()
  await inlineImage.click()

  const dialog = page.getByRole('dialog')
  await expect(dialog).toBeVisible()
  await expect(dialog.locator('.image-lightbox-counter')).toHaveText('1 / 2')
  await expect(dialog.locator('.image-lightbox-name')).toHaveText('首页截图')
  await expect.poll(async () => (await readRect(dialog.locator('.image-lightbox-image'))).width).toBeGreaterThan(300)
  await expect(dialog).toHaveScreenshot('assistant-markdown-image-lightbox.png', {
    animations: 'disabled',
    caret: 'hide',
  })

  await page.keyboard.press('ArrowRight')
  await expect(dialog.locator('.image-lightbox-counter')).toHaveText('2 / 2')
  await expect(dialog.locator('.image-lightbox-name')).toHaveText('设置页截图')

  // 点空白处关闭
  await page.mouse.click(8, 300)
  await expect(dialog).toBeHidden()
})

for (const theme of ['dark', 'light'] as const) {
  test(`compact reflection notice in ${theme} theme`, async ({ page }) => {
    const state = createMockState()
    state.settings.language = 'zh-CN'
    state.settings.theme = theme
    const createdAt = '2026-12-23T02:00:00.000Z'
    const content = '再检查一下边界情况。'
    state.columns[0].cards[0].messages = [
      { id: 'manual', role: 'user', createdAt, content },
      { id: 'answer', role: 'assistant', createdAt, content: [
        '检查范围包括输入校验、网络延迟和请求取消。'.repeat(8),
        '我分别测了空输入、重复点击和取消提交。',
        '空输入时，提交按钮保持禁用。',
        '连续点击两次，只发出一次请求。',
        '取消后，输入框里的内容还在。',
      ].join('\n\n') },
      { id: 'auto', role: 'user', createdAt, content, meta: { sendOrigin: 'reflection' } },
      { id: 'review', role: 'assistant', createdAt, content: '空输入和重复提交也都测过了。' },
      { id: 'details', role: 'assistant', createdAt, content: Array.from({ length: 32 }, (_, i) =>
        `第 ${i + 1} 轮：取消后重新提交，收到一次回复。`).join('\n\n') },
    ]
    await mockAppApis(page, { state })
    await page.goto(appUrl)
    const list = page.locator('.message-list').first()
    const notice = list.locator('[data-renderable-id="auto"]')
    await expect(notice).toHaveText('已发送反思消息')
    await expect(list.getByText(content, { exact: true })).toHaveCount(1)
    await expect(list.getByText('空输入和重复提交也都测过了。')).toBeVisible()
    await page.setViewportSize({ width: 420, height: 740 })
    const sticky = page.locator('.message-sticky-overlay').first()
    const scrollToNotice = () => notice.evaluate(el => {
      const panel = el.closest('.message-list')!
      panel.scrollTop += el.getBoundingClientRect().top - panel.getBoundingClientRect().top - 112
    })
    await scrollToNotice()
    await expect(sticky.locator('[data-sticky-message-id="manual"]')).toBeInViewport()
    await expect(sticky).toContainText(content)
    await expect(sticky.locator('[data-renderable-id="auto"]')).toHaveCount(0)
    await expect(notice).toBeInViewport()
    const tag = sticky.getByText('已发送反思消息', { exact: true })
    await expect(tag).toBeVisible()
    await expect(notice.getByRole('note')).toBeInViewport()
    const question = await readRect(sticky.locator('.message-user'))
    const badge = await readRect(tag)
    expect(badge.top).toBeGreaterThan(question.bottom)
    expect(Math.abs(badge.right - question.right)).toBeLessThan(2)
    expect(badge.height).toBeLessThan(24)
    await expect(tag).toHaveScreenshot(`reflection-pinned-${theme}.png`)
    await list.evaluate(el => { el.scrollTop = el.scrollHeight })
    await expect(notice).not.toBeInViewport()
    await expect(sticky.locator('[data-sticky-message-id="manual"]')).toBeInViewport()
    await expect(sticky).toContainText(content)
    await expect(tag).toBeInViewport()
    await scrollToNotice()
    await expect(notice.getByRole('note')).toBeInViewport()
    await expect(tag).toBeInViewport()
    await sticky.getByRole('button').click()
    await expect(list.locator('[data-renderable-id="manual"]')).toBeInViewport()
    await expect(sticky).toBeHidden()
    await expect(notice.getByRole('note')).toBeVisible()
    await expect(notice).toHaveScreenshot(`reflection-notice-${theme}.png`)
  })

  test(`sticky reflection follows its own turn in ${theme} theme`, async ({ page }) => {
    const state = createMockState()
    state.settings.theme = theme
    state.settings.language = 'en'
    const createdAt = new Date().toISOString()
    const content = 'Check again.'
    const reply = 'Review complete.\n\n'.repeat(50)
    state.columns[0].cards[0].messages = [
      { id: 'one', role: 'user', createdAt, content },
      { id: 'auto', role: 'user', createdAt, content, meta: { sendOrigin: 'reflection' } },
      { id: 'a', role: 'assistant', createdAt, content: reply },
      { id: 'two', role: 'user', createdAt, content },
      { id: 'b', role: 'assistant', createdAt, content: reply },
    ]
    await mockAppApis(page, { state })
    await page.goto(appUrl)
    const list = page.locator('.message-list').first()
    const sticky = page.locator('.message-sticky-overlay').first()
    for (const [answer, prompt] of [['b', 'two'], ['a', 'one'], ['b', 'two']] as const) {
      await list.locator(`[data-renderable-id="${answer}"]`).evaluate(el => {
        const panel = el.closest('.message-list')!
        panel.scrollTop += el.getBoundingClientRect().top - panel.getBoundingClientRect().top + 80
      })
      await expect(sticky.locator(`[data-sticky-message-id="${prompt}"]`)).toBeInViewport()
      await expect(sticky.getByText('Reflection prompt sent')).toHaveCount(prompt === 'one' ? 1 : 0)
    }
  })

  test(`manual reflection action in ${theme} theme`, async ({ page }) => {
    const state = createMockState()
    state.settings.language = 'zh-CN'
    state.settings.theme = theme
    state.settings.reflectionEnabled = 'manual'
    state.settings.reflectionRules = [
      { id: 'review', modelMatch: 'gpt', prompt: '检查一下。' },
      { id: 'gap', name: '找遗漏', modelMatch: 'gpt', prompt: '检查一下遗漏。' },
      { id: 'summary', name: '总结交接', modelMatch: 'gpt', prompt: '总结当前进度。' },
    ]
    const card = state.columns[0].cards[0]
    card.manualReflectionModel = card.model
    const createdAt = '2026-12-23T02:00:00.000Z'
    card.messages = [
      { id: 'question', role: 'user', createdAt, content: '保存时连续点两次会怎样？' },
      { id: 'answer', role: 'assistant', createdAt, content: '只会提交一次。保存完成前，按钮会暂时禁用。' },
    ]
    await mockAppApis(page, { state })
    await page.setViewportSize({ width: 420, height: 740 })
    await page.goto(appUrl)
    const action = page.getByRole('button', { name: '反思', exact: true })
    await expect(action).toBeInViewport()
    await expect(action).toHaveScreenshot(`reflection-action-${theme}.png`)
    await action.hover()
    await action.focus()
    await expect(action).toBeFocused()
    await page.mouse.move(0, 0)
    await action.blur()
    const actions = page.locator('.message-quick-actions')
    await expect(actions.locator('button')).toHaveCount(3)
    await expect(actions).toHaveScreenshot('quick-messages-' + theme + '.png')
  })

  test(`GPT reflection rules in ${theme} theme`, async ({ page }) => {
    const state = createMockState()
    state.settings.language = 'zh-CN'
    state.settings.theme = theme
    await mockAppApis(page, { state })
    await page.goto(appUrl)
    await page.locator('#app-tab-settings').click()
    const group = await revealSettingsItem(page, 'quick-messages')
    const modes = group.getByRole('group', { name: '常用消息', exact: true })
    await expect(modes.getByText('关闭')).toHaveAttribute('aria-pressed', 'true')
    await modes.getByText('自动').click()
    await expect(modes.getByText('自动')).toHaveAttribute('aria-pressed', 'true')
    await modes.getByText('手动').click()
    await expect(modes.getByText('手动')).toHaveAttribute('aria-pressed', 'true')
    await page.mouse.move(0, 0)
    await expect(group.locator('[data-reflection-settings]')).toHaveScreenshot(`reflection-toggle-${theme}.png`)
    await group.getByText('管理常用消息').click()
    const editor = page.locator('.model-prompt-rules-dialog')
    await expect(editor.getByLabel('模型关键字')).toHaveValue('gpt')
    await expect(editor).toHaveScreenshot(`reflection-editor-${theme}.png`)
    await page.setViewportSize({ width: 420, height: 700 })
    await expect(editor.getByText('保存')).toBeInViewport()
    await editor.locator('textarea').fill(' ')
    await expect(editor.getByText('保存')).toBeDisabled()
    await editor.locator('textarea').fill('换个角度检查。')
    await editor.getByText('保存').click()
    await group.getByText('管理常用消息').click()
    await expect(editor.locator('textarea')).toHaveValue('换个角度检查。')
    await editor.locator('.model-prompt-rule-actions button').click()
    await editor.getByText('保存').click()
    await expect(modes.getByText('关闭')).toHaveAttribute('aria-pressed', 'true')
    await expect(modes.getByText('手动')).toBeDisabled()
    await expect(modes.getByText('自动')).toBeDisabled()
  })

  test(`settings panel shows named auto urge profiles in ${theme} theme`, async ({ page }) => {
    const state = createMockState()
    state.settings.language = 'en'
    state.settings.theme = theme
    state.settings.autoUrgeEnabled = true
    state.settings.autoUrgeProfiles = [
      {
        id: 'profile-release',
        name: 'Release Guard',
        message: 'Keep checking until release evidence is attached.',
        successKeyword: 'SHIP',
      },
      {
        id: 'profile-review',
        name: 'Code Review',
        message: 'Keep reviewing until every risk is grounded in evidence.',
        successKeyword: 'APPROVED',
      },
    ]
    state.settings.autoUrgeActiveProfileId = 'profile-review'
    state.settings.autoUrgeMessage = 'Keep reviewing until every risk is grounded in evidence.'
    state.settings.autoUrgeSuccessKeyword = 'APPROVED'

    await page.setViewportSize({ width: 1280, height: 1200 })
    await mockAppApis(page, { state })
    await page.goto(appUrl)

    const settingsTab = page.locator('#app-tab-settings')

    await settingsTab.click()
    const utilityGroup = await revealSettingsItem(page, 'auto-urge')
    await expect(utilityGroup).toBeVisible()
    await expect(utilityGroup.locator('.auto-urge-profile-card')).toHaveCount(2)
    await expect(utilityGroup.getByRole('button', { name: 'Use This Type' })).toHaveCount(0)
    await expect(utilityGroup.getByRole('button', { name: 'Current Type' })).toHaveCount(0)

    // The helper scrolls the form beneath the navigation click; don't snapshot an incidental hover hint.
    await page.mouse.move(0, 0)
    await expect(utilityGroup).toHaveScreenshot(`settings-auto-urge-profiles-${theme}.png`, {
      animations: 'disabled',
      caret: 'hide',
    })
  })

  test(`chat composer nests auto urge inside the settings menu in ${theme} theme`, async ({ page }) => {
    const state = createMockState()
    state.settings.theme = theme
    state.settings.autoUrgeEnabled = true
    state.settings.autoUrgeProfiles = [
      {
        id: 'profile-release',
        name: 'Release Guard',
        message: 'Please keep verifying until you have evidence.',
        successKeyword: 'YES',
      },
      {
        id: 'profile-review',
        name: 'Code Review',
        message: 'List the risks before you stop.',
        successKeyword: 'APPROVED',
      },
    ]
    const firstCard = Object.values(state.columns[0]?.cards ?? {})[0]
    if (firstCard) {
      firstCard.autoUrgeProfileId = 'profile-review'
    }

    await mockAppApis(page, { state })
    await page.goto(appUrl)

    const cardShell = page.locator('.card-shell').first()
    const settingsTrigger = page.locator('.composer-settings-trigger').first()
    const settingsMenu = page.locator('.composer-settings-menu').first()
    const autoUrgeStatus = page.locator('.composer-auto-urge-status').first()

    await expect(page.locator('.composer-auto-pua-toggle')).toHaveCount(0)
    await expect(settingsTrigger).not.toHaveClass(/has-auto-urge/)
    await expect(autoUrgeStatus).toHaveCount(0)

    await settingsTrigger.click()
    await expect(settingsMenu).toBeVisible()
    await expect(settingsMenu).toContainText(/Auto Urge|自动鞭策/)
    await expect(settingsMenu.getByLabel(/Auto Urge|自动鞭策/)).not.toBeChecked()
    await expect(settingsMenu.locator('.composer-auto-urge-profile-select')).toHaveValue('profile-review')

    const [cardRect, menuRect] = await Promise.all([readRect(cardShell), readRect(settingsMenu)])
    expect(menuRect.top).toBeGreaterThanOrEqual(cardRect.top + 6)
    expect(menuRect.right).toBeLessThanOrEqual(cardRect.right - 6)
    expect(menuRect.bottom).toBeLessThanOrEqual(cardRect.bottom - 6)

    await expect(settingsMenu).toHaveScreenshot(`composer-settings-menu-${theme}.png`, {
      animations: 'disabled',
      caret: 'hide',
    })

    await expect(cardShell).toHaveScreenshot(`composer-auto-urge-settings-${theme}.png`, {
      animations: 'disabled',
      caret: 'hide',
    })
  })

  test(`composer setting hints stay readable on hover in ${theme} theme`, async ({ page }) => {
    const state = createMockState()
    state.settings.theme = theme

    await mockAppApis(page, { state })
    await page.goto(appUrl)

    const settingsTrigger = page.locator('.composer-settings-trigger').first()
    const settingsMenu = page.locator('.composer-settings-menu').first()
    const hint = page.locator('.composer-settings-hint')

    await settingsTrigger.click()
    await expect(settingsMenu).toBeVisible()
    await settingsMenu.locator('.composer-admin-access-row').hover()
    await expect(hint).toBeVisible()
    await expect(hint).toBeInViewport({ ratio: 1 })
    // The desktop tooltip follows the menu's fractional intrinsic width. An extra
    // option can shift its text rasterization even though the hint itself is unchanged.
    // Also check the narrow-window path, where the right viewport inset fixes its origin.
    await page.mouse.move(0, 0)
    await expect(hint).toBeHidden()
    await page.setViewportSize({width:420, height:720})
    await settingsMenu.locator('.composer-admin-access-row').hover()
    await expect(hint).toBeInViewport({ ratio: 1 })
    await expect(hint).toHaveScreenshot(`composer-settings-hint-${theme}.png`, {
      animations: 'disabled',
      caret: 'hide',
    })
  })

  test(`sticky prompt leaves the repeat loop panel intact in ${theme} theme`, async ({ page }) => {
    const state = createMockState()
    state.settings.theme = theme
    state.settings.repeatLoopEnabled = true
    state.columns[0]!.cards[0] = {
      ...state.columns[0]!.cards[0]!,
      title: '检查关卡设计',
      repeatLoopActive: true,
      repeatLoopRemaining: 7,
      repeatLoopBatch: {
        historyKey: 'fourth', completed: 3, finished: false,
        results: ['检查了路线。', '调整了金币位置。', '验证了传送门。'].map(reply => ({ reply })),
      },
      messages: [
        { id: 'ask', role: 'user', content: '接着按前面说的思路迭代关卡，多试几轮。', createdAt: '2026-12-15T12:00:00.000Z' },
        { id: 'reply', role: 'assistant', content: '沿着河岸走到桥头，检查能否拿到对岸的金币。\n\n'.repeat(60), createdAt: '2026-12-15T12:01:00.000Z' },
      ],
    }
    await page.setViewportSize({ width: 640, height: 720 })
    await mockAppApis(page, { state })
    await page.goto(appUrl)
    const panel = page.locator('.repeat-loop-report')
    const list = page.locator('.message-list').first()
    const pinned = page.locator('.message-sticky-jump-target')
    await expect(panel).toBeVisible()
    await list.evaluate(node => { node.scrollTop = 0 })
    await expect(pinned).toHaveCount(0)
    // Only compare whole pixels inside the panel. Rounding outwards includes the scrolling text below.
    const box = (await panel.boundingBox())!
    const panelClip = { ...box, height: Math.floor(box.y + box.height) - box.y }
    const before = await page.screenshot({ clip: panelClip, animations: 'disabled' })
    await list.evaluate(node => { node.scrollTop = 240 })
    await expect(pinned).toBeVisible()
    const after = await page.screenshot({ clip: panelClip, animations: 'disabled' })
    expect(after.equals(before)).toBe(true)
    const clip = { ...box, height: box.height + 70 }
    await expect(page).toHaveScreenshot(`repeat-loop-pinned-${theme}.png`, { clip })
    await panel.locator('.repeat-loop-heading').click()
    await expect(panel.locator('.repeat-loop-row')).toHaveCount(3)
    await pinned.click()
    await expect(pinned).toHaveCount(0)
  })

  test(`repeat loop results stay in one panel in ${theme} theme`, async ({ page }) => {
    const state = createMockState()
    state.settings.theme = theme
    state.settings.repeatLoopEnabled = true
    const results = [
      { reply: '复现了登录超时。刷新令牌后，第二个请求还在用旧令牌。' },
      { reply: '**修复了并发刷新。** 现在两个请求共用新令牌，登录测试 12 项全部通过。\n\n还需要验证断网后重试。' },
      ...[3, 4, 5].map(run => ({
        reply: '断网重试通过，恢复连接后只登录了一次。',
        messageId: run === 5 ? 'reply' : 'answer-' + run,
        archiveEntryId: run === 5 ? undefined : 'history-' + run,
      })),
    ]
    state.columns[0]!.cards[0] = {
      ...state.columns[0]!.cards[0]!,
      title: '登录流程回归',
      repeatLoopBatch: { historyKey: 'fifth', completed: 5, finished: true, results },
      messages: [
        { id: 'ask', role: 'user', content: '检查登录流程，修复问题后跑回归。', createdAt: '2026-12-15T12:00:00.000Z' },
        { id: 'reply', role: 'assistant', content: results[2]!.reply, createdAt: '2026-12-15T12:01:00.000Z' },
      ],
    }
    await mockAppApis(page, { state })
    await page.goto(appUrl)
    const panel = page.locator('.repeat-loop-report')
    const toggle = panel.locator('.repeat-loop-heading')
    await expect(toggle).toHaveAttribute('aria-expanded', 'true')
    await expect(panel.locator('.repeat-loop-row')).toHaveCount(3)
    await expect(panel).toHaveScreenshot(`repeat-loop-results-${theme}.png`)
    await panel.locator('.repeat-loop-row').nth(1).click()
    await expect(panel.locator('.repeat-loop-reply')).toContainText('还需要验证断网后重试')
    await page.mouse.move(0, 0)
    await expect(panel.locator('.repeat-loop-expanded')).toHaveScreenshot(`repeat-loop-answer-${theme}.png`)
    await toggle.click()
    await expect(panel.locator('.repeat-loop-results')).toBeHidden()
    await toggle.press('Enter')
    await page.mouse.move(0, 0)
    await toggle.blur()
    const grouped = panel.locator('.repeat-loop-row').first()
    await grouped.press('Enter')
    const select = panel.getByRole('combobox', { name: '选择轮次' })
    const action = panel.getByRole('button', { name: '接着这轮聊' })
    await expect(action).toBeDisabled()
    await select.selectOption('3')
    await expect(action).toBeEnabled()
    await action.hover()
    await action.focus()
    await expect(action).toBeFocused()
    await page.mouse.move(0, 0)
    await action.blur()
    await expect(panel).toHaveScreenshot(`repeat-loop-continue-${theme}.png`)
    await page.setViewportSize({ width: 420, height: 720 })
    await expect(panel).toHaveScreenshot(`repeat-loop-results-${theme}-narrow.png`)
    await page.setViewportSize({ width: 1440, height: 900 })
    await panel.evaluate(node => { node.parentElement!.style.width = '210px' })
    await expect.poll(() => panel.evaluate(node => node.scrollWidth <= node.clientWidth &&
      [...node.querySelectorAll('.repeat-loop-row, .repeat-loop-actions, .repeat-loop-actions button')].every(row =>
        row.scrollWidth <= row.clientWidth))).toBe(true)
  })

  test(`repeat loop status and composer setting stay clear in ${theme} theme`, async ({ page }) => {
    const state = createMockState()
    state.settings.theme = theme
    state.settings.language = 'en'
    state.settings.repeatLoopEnabled = true
    state.columns[0]!.cards[0] = {
      ...state.columns[0]!.cards[0]!,
      status: 'streaming',
      streamId: 'repeat-loop-stream',
      repeatLoopActive: true,
    }

    await mockAppApis(page, { state })
    await page.goto(appUrl)

    const repeatStatus = page.locator('.repeat-loop-status').first()
    const settingsTrigger = page.locator('.composer-settings-trigger').first()
    const settingsMenu = page.locator('.composer-settings-menu').first()

    await expect(repeatStatus).toBeVisible()
    await expect(repeatStatus).toContainText('Repeat loop is on')
    await expect(repeatStatus).toContainText(
      'Each run starts fresh with the first prompt. Results appear here.',
    )
    await expect(settingsTrigger).toHaveClass(/has-repeat-loop/)
    await expect(repeatStatus).toHaveScreenshot(`repeat-loop-status-${theme}.png`, {
      animations: 'disabled',
      caret: 'hide',
    })

    await page.setViewportSize({ width: 420, height: 720 })
    await expect(repeatStatus).toHaveScreenshot(`repeat-loop-status-${theme}-narrow.png`, {
      animations: 'disabled',
      caret: 'hide',
    })

    await page.setViewportSize({ width: 1280, height: 720 })
    await settingsTrigger.click()
    await expect(settingsMenu).toBeVisible()
    const repeatToggle = settingsMenu.getByLabel('Repeat loop')
    await expect(repeatToggle).toBeChecked()
    await expect(repeatToggle).toBeEnabled()
    // 说明不再常驻在菜单里，改挂在行上等悬停（见 .composer-settings-hint）。
    await expect(settingsMenu.locator('.repeat-loop-settings-row')).toHaveAttribute(
      'data-hint',
      'Rerun the first prompt in a fresh session each time. Results stay in this tab.',
    )
    await expect(settingsMenu).toHaveScreenshot(`repeat-loop-settings-menu-${theme}.png`, {
      animations: 'disabled',
      caret: 'hide',
    })
    await repeatToggle.uncheck()
    await expect(repeatStatus).toBeHidden()
    await expect(settingsTrigger).not.toHaveClass(/has-repeat-loop/)
    await repeatToggle.check()
    await expect(repeatStatus).toBeVisible()
    await expect(settingsTrigger).toHaveClass(/has-repeat-loop/)
    await page.locator('#app-tab-settings').click()
    await revealSettingsItem(page, 'repeat-loop')
    await expect(page.locator('#repeat-loop-feature-toggle')).toBeChecked()
    await expect(page.locator('#app-panel-settings')).toContainText(
      'Results stay together in the same tab.',
    )
  })

  test(`wake timer missing neighbour stays actionable in ${theme} theme`, async ({ page }) => {
    const state = createMockState()
    state.settings.theme = theme
    state.settings.language = 'zh-CN'
    state.settings.wakeTimerEnabled = true
    Object.assign(state.columns[0]!.cards[0]!, { wakeTimerActive: true, wakeTimerMode: 'left-tab' })
    await mockAppApis(page, { state })
    await page.goto(appUrl)
    const notice = page.locator('.composer-wake-notice')
    await expect(notice).toBeVisible()
    await page.setViewportSize({ width: 460, height: 560 })
    await expect(notice).toHaveScreenshot(`composer-wake-notice-${theme}.png`)
    const turnOff = notice.getByRole('button', { name: '关闭计划唤醒' })
    await page.locator('.composer textarea').first().fill('继续检查这次的改动')
    await turnOff.hover()
    await turnOff.focus()
    await expect(turnOff).toBeInViewport({ ratio: 1 })
    await turnOff.press('Enter')
    await expect(page.locator('.composer textarea').first()).toHaveValue('继续检查这次的改动')
    await expect(notice).toHaveCount(0)
  })

  test(`wake timer module and pending batch stay readable in ${theme} theme`, async ({ page }) => {
    const state = createMockState()
    state.settings.theme = theme
    state.settings.language = 'en'
    state.settings.wakeTimerEnabled = true
    state.columns[0]!.cards[0] = {
      ...state.columns[0]!.cards[0]!,
      wakeTimerActive: true,
      wakeTimerMode: 'workspace-agents',
      wakeTimerDurationMinutes: 30,
      wakeTimerArmedAt: '2026-07-25T00:00:00.000Z',
      wakeTimerPendingTargetIds: ['card-2'],
      wakeTimerQueuedSends: [
        { id: 'wake-1', prompt: 'Review the finished agents and continue.', attachments: [] },
        { id: 'wake-2', prompt: 'Run the final verification.', attachments: [] },
      ],
    }
    state.columns[0]!.cards.push({
      ...state.columns[0]!.cards[0]!,
      id: 'card-2',
      title: 'Running peer agent',
      status: 'streaming',
      wakeTimerActive: false,
      wakeTimerQueuedSends: [],
      wakeTimerPendingTargetIds: [],
    })

    await mockAppApis(page, { state })
    await page.goto(appUrl)

    const timerStatus = page.locator('.message-list .composer-wake-timer-status').first()
    const settingsTrigger = page.locator('.composer-settings-trigger').first()
    const settingsMenu = page.locator('.composer-settings-menu').first()

    await expect(timerStatus).toContainText('2 messages')
    await expect(page.locator('.chat-empty-tool-grid')).toHaveCount(0)
    await expect(page.locator('.card-footer > .composer-wake-timer-status')).toHaveCount(0)
    await expect(timerStatus.getByRole('button', { name: 'Wake now' })).toBeVisible()
    await settingsTrigger.click()
    await expect(settingsMenu).toBeVisible()
    await expect(settingsMenu.getByLabel('Wake timer')).toBeChecked()
    await expect(settingsMenu.getByLabel('Wake condition')).toHaveValue('workspace-agents')
    await expect(settingsMenu.getByLabel('Wake condition')).toBeEnabled()

    await expect(settingsMenu).toHaveScreenshot(`composer-wake-timer-menu-${theme}.png`, {
      animations: 'disabled',
      caret: 'hide',
    })
    await page.setViewportSize({ width: 520, height: 720 })
    await expect.poll(async () => (await settingsMenu.boundingBox())?.x ?? -1).toBeGreaterThanOrEqual(0)
    await expect.poll(async () => {
      const box = await settingsMenu.boundingBox()
      return box ? box.x + box.width : Number.POSITIVE_INFINITY
    }).toBeLessThanOrEqual(520)
    await expect.poll(async () => (await timerStatus.boundingBox())?.x ?? -1).toBeGreaterThanOrEqual(0)
    await expect.poll(async () => {
      const box = await timerStatus.boundingBox()
      return box ? box.x + box.width : Number.POSITIVE_INFINITY
    }).toBeLessThanOrEqual(520)

    await page.setViewportSize({ width: 1280, height: 720 })
    await page.keyboard.press('Escape')
    await expect(settingsMenu).toBeHidden()
    await expect(timerStatus).toHaveScreenshot(`composer-wake-timer-status-${theme}.png`, {
      animations: 'disabled',
      caret: 'hide',
    })
  })

  test(`wake timer settings menu stays inside the card after activation in ${theme} theme`, async ({ page }) => {
    const state = createMockState()
    state.settings.theme = theme
    state.settings.language = 'zh-CN'
    state.settings.wakeTimerEnabled = true
    state.columns[0]!.cards[0] = {
      ...state.columns[0]!.cards[0]!,
      wakeTimerActive: false,
      wakeTimerMode: 'workspace-agents',
      wakeTimerQueuedSends: [],
      wakeTimerPendingTargetIds: [],
    }
    state.columns[0]!.cards.unshift({
      ...state.columns[0]!.cards[0]!,
      id: 'card-left',
      title: '你就用目前这个游戏里面已有的比较好看的UI素材。进行生图或者裁剪的方式来重新排布界面',
      status: 'streaming' as const,
    })
    state.columns[0]!.layout = createPane(['card-left', 'card-1'], 'card-1', 'pane-wake-left-tab')

    await page.setViewportSize({ width: 720, height: 560 })
    await mockAppApis(page, { state })
    await page.goto(appUrl)

    const cardShell = page.locator('.card-shell').first()
    const settingsTrigger = page.locator('.composer-settings-trigger').first()
    const settingsMenu = page.locator('.composer-settings-menu').first()
    const timerToggle = settingsMenu.getByLabel('计划唤醒')

    await settingsTrigger.click()
    await expect(settingsMenu).toBeVisible()
    await expect(timerToggle).not.toBeChecked()
    await timerToggle.check()
    await expect(timerToggle).toBeChecked()
    await expect(settingsMenu.getByLabel('唤醒条件')).toBeVisible()

    // 唤醒条件下方只保留"左侧没有可等待的 Tab"警告；左邻有效时不回显它的标题
    // （会话标题就是首条消息全文，回显会在菜单里占一整行且被截断）。
    await settingsMenu.getByLabel('唤醒条件').selectOption('left-tab')
    await expect(settingsMenu.getByLabel('唤醒条件')).toHaveValue('left-tab')
    await expect(settingsMenu.getByText('等待：')).toHaveCount(0)
    await expect(settingsMenu.locator('.composer-wake-timer-module .composer-settings-note')).toHaveCount(0)

    await expect.poll(async () => {
      const [cardBox, menuBox] = await Promise.all([cardShell.boundingBox(), settingsMenu.boundingBox()])
      if (!cardBox || !menuBox) return Number.POSITIVE_INFINITY
      return menuBox.y + menuBox.height - Math.min(cardBox.y + cardBox.height, 552)
    }).toBeLessThanOrEqual(1)
  })

  test(`pasted image composer stays compact without ready notice in ${theme} theme`, async ({ page }) => {
    const state = createMockState()
    state.settings.theme = theme

    await mockAppApis(page, { state })
    await page.goto(appUrl)

    const composer = page.locator('.composer').first()
    const textarea = composer.locator('textarea').first()
    const attachmentImage = composer.locator('.composer-attachment-image').first()

    await expect(textarea).toBeVisible()
    await pasteImageIntoTextarea(textarea)
    await expect(attachmentImage).toBeVisible()
    await expect
      .poll(() => attachmentImage.evaluate((node) => (node as HTMLImageElement).complete))
      .toBeTruthy()
    await expect(composer.locator('.composer-attachment-note')).toHaveCount(0)

    await expect(composer).toHaveScreenshot(`composer-pasted-image-no-ready-note-${theme}.png`, {
      animations: 'disabled',
      caret: 'hide',
    })
  })


  test(`pasted image composer previews open larger dialogs in ${theme} theme`, async ({ page }) => {
    const state = createMockState()
    state.settings.theme = theme

    await mockAppApis(page, { state })
    await page.goto(appUrl)

    const composer = page.locator('.composer').first()
    const textarea = composer.locator('textarea').first()
    const attachmentFrame = composer.locator('.composer-attachment-item').first()
    const attachmentTrigger = composer.locator('.composer-attachment-preview-trigger').first()
    const attachmentImage = composer.locator('.composer-attachment-image').first()

    await expect(textarea).toBeVisible()
    await pasteLargeImageIntoTextarea(textarea)
    await expect(attachmentImage).toBeVisible()
    await expect
      .poll(() => attachmentImage.evaluate((node) => (node as HTMLImageElement).complete))
      .toBeTruthy()

    const inlineFrameRect = await readRect(attachmentFrame)
    await attachmentTrigger.click()

    const dialog = page.getByRole('dialog')
    const dialogCard = dialog.locator('.composer-attachment-preview-card')
    const dialogImage = dialog.locator('.composer-attachment-preview-image')

    await expect(dialog).toBeVisible()
    await expect(dialogImage).toBeVisible()
    await expect.poll(async () => (await readRect(dialogImage)).width).toBeGreaterThan(inlineFrameRect.width * 1.6)

    if (theme === 'dark') {
      expect(maxChannel(await readComputedRgb(dialogCard, 'background-color'))).toBeLessThan(90)
      expect(lacksGreenCast(await readComputedRgb(dialogCard, 'background-color'))).toBeTruthy()
    } else {
      expect(maxChannel(await readComputedRgb(dialogCard, 'background-color'))).toBeGreaterThan(180)
    }

    await expect(dialogCard).toHaveScreenshot(`composer-attachment-preview-${theme}.png`, {
      animations: 'disabled',
      caret: 'hide',
    })
  })

  test(`chat composer grows taller for multiline drafts in ${theme} theme`, async ({ page }) => {
    const state = createMockState()
    state.settings.theme = theme

    await mockAppApis(page, { state })
    await page.goto(appUrl)

    const composer = page.locator('.composer').first()
    const textarea = composer.locator('textarea').first()
    const multilineDraft = ['line 1', 'line 2', 'line 3', 'line 4', 'line 5', 'line 6'].join('\n')

    await expect(textarea).toBeVisible()

    const initialBox = await textarea.boundingBox()
    if (!initialBox) {
      throw new Error('Expected the composer textarea to have measurable geometry before typing')
    }

    await textarea.fill(multilineDraft)
    await expect(textarea).toHaveValue(multilineDraft)

    await expect
      .poll(async () => {
        const box = await textarea.boundingBox()
        return box?.height ?? 0
      })
      .toBeGreaterThan(initialBox.height + 24)

    const finalBox = await textarea.boundingBox()
    if (!finalBox) {
      throw new Error('Expected the composer textarea to have measurable geometry after typing')
    }

    expect(finalBox.height).toBeGreaterThan(initialBox.height + 24)

    const overflowMetrics = await textarea.evaluate((node) => {
      const textareaNode = node as HTMLTextAreaElement
      const computed = window.getComputedStyle(textareaNode)
      textareaNode.scrollTop = 0
      textareaNode.selectionStart = 0
      textareaNode.selectionEnd = 0

      return {
        clientHeight: textareaNode.clientHeight,
        scrollHeight: textareaNode.scrollHeight,
        overflowY: computed.overflowY,
      }
    })

    expect(Math.abs(overflowMetrics.scrollHeight - overflowMetrics.clientHeight)).toBeLessThanOrEqual(4)
    expect(['hidden', 'clip']).toContain(overflowMetrics.overflowY)

    await expect(composer).toHaveScreenshot(`composer-multiline-auto-height-${theme}.png`, {
      animations: 'disabled',
      caret: 'hide',
    })
  })

  test(`narrow composer gives text its own row and edits queued messages in ${theme} theme`, async ({ page }) => {
    const state = createMockState()
    state.settings.theme = theme
    const column = state.columns[0]!
    const card = column.cards[0]!
    card.draft = '左边保留现在的布局，右边只展示最近一次修改的文件。两个主题都给我看一下。'
    card.queuedSends = ['把第一版的图也放进去。', '再截一张小窗口下的效果。', '深色主题也要一份。'].map(
      (prompt, index) => ({ id: `request-${index}`, prompt, attachments: [] }),
    )
    for (const id of ['2', '3']) {
      state.columns.push({
        ...column,
        id: `col-${id}`,
        cards: [{ ...card, id: `card-${id}`, draft: '', queuedSends: [] }],
      })
    }
    await page.setViewportSize({ width: 1040, height: 820 })
    await mockAppApis(page, { state })
    await page.goto(appUrl)
    const footer = page.locator('.card-footer').first()
    const row = footer.locator('.composer-input-row')
    const input = row.locator('textarea')
    const model = row.locator('.composer-model-select')
    const actions = row.locator('.composer-actions')
    await expect(input).toHaveValue(card.draft)
    await input.focus()
    const narrow = await readRect(input)
    expect(narrow.width).toBeGreaterThan((await readRect(row)).width - 16)
    expect(narrow.bottom).toBeLessThanOrEqual((await readRect(model)).top)
    expect(narrow.bottom).toBeLessThanOrEqual((await readRect(actions)).top)
    await expect(row).toHaveScreenshot(`composer-narrow-prompt-${theme}.png`, { caret: 'hide', animations: 'disabled' })
    const queue = footer.locator('.composer-queue')
    await queue.getByRole('button', { name: '已延后 3 条' }).press('Enter')
    await queue.getByRole('listitem').nth(1).hover()
    await expect(footer).toHaveScreenshot(`composer-queue-expanded-${theme}.png`, { caret: 'hide', animations: 'disabled' })
    await queue.getByRole('button', { name: '编辑' }).nth(1).click()
    const editor = queue.getByRole('textbox')
    await expect(editor).toBeFocused()
    // Click again to place the cursor. The ordinary draft must not reclaim focus on the next frame.
    await editor.click()
    await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
    await expect(editor).toBeFocused({ timeout: 1000 })
    await editor.fill('')
    await expect(queue.getByRole('button', { name: '保存' })).toBeDisabled()
    await editor.fill('再截一张窄栏下的效果。')
    await editor.hover()
    await expect(queue).toHaveScreenshot(`composer-queue-edit-${theme}.png`, { caret: 'hide', animations: 'disabled' })
    await queue.getByRole('button', { name: '保存' }).click()
    await expect(queue).toContainText('再截一张窄栏下的效果。')
    await expect(input).toHaveValue(card.draft)
    await page.setViewportSize({ width: 1920, height: 820 })
    await input.fill('短句')
    await expect.poll(async () => (await readRect(input)).top === (await readRect(model)).top).toBe(true)
    expect((await readRect(input)).right).toBeLessThanOrEqual((await readRect(actions)).left)
    await page.setViewportSize({ width: 390, height: 720 })
    await expect.poll(async () => (await readRect(input)).bottom <= (await readRect(model)).top).toBe(true)
    const controls = await readRect(actions)
    const picker = await readRect(model)
    expect(controls.right).toBeLessThanOrEqual((await readRect(row)).right + 1)
    expect(picker.right <= controls.left + 1 || picker.bottom <= controls.top + 1).toBe(true)
  })

  test(`compact workspace controls stay reachable at large type in ${theme}`, async ({ page }) => {
    const state = createContextUsageState(theme, 168000)
    state.settings.fontScale = 1.35
    const column = state.columns[0]!
    const card = column.cards[0]!
    state.columns = [135, 165, 260, 540].map((width, index) => ({
      ...column,
      id: 'column-' + index,
      width,
      cards: [{
        ...card,
        id: 'chat-' + index,
        title: '检查长会话标题下的编辑与关闭操作',
        ...(index === 0 ? { messages: [], sessionId: undefined } : {}),
      }],
    }))
    await page.setViewportSize({ width: 1150, height: 520 })
    await mockAppApis(page, { state })
    await page.goto(appUrl)
    const columns = page.locator('.workspace-column')
    await expect(columns).toHaveCount(4)
    const grid = columns.first().locator('.chat-empty-tool-grid')
    await expect(grid).toBeVisible()
    const tools = grid.locator('button')
    await expect.soft(tools.first()).toBeInViewport({ ratio: 1, timeout: 800 })
    await tools.last().focus()
    await expect.soft(tools.last()).toBeInViewport({ ratio: 1, timeout: 800 })
    await tools.first().focus()
    await tools.first().blur()
    for (const col of await columns.all()) {
      const strip = await readRect(col.locator('.pane-tab-strip'))
      const close = await readRect(col.locator('.pane-tab-close'))
      expect.soft(close.right).toBeLessThanOrEqual(strip.right + 1)
      expect.soft((await readRect(col.locator('.column-title-btn'))).width).toBeGreaterThan(24)
      const row = col.locator('.composer-input-row')
      const model = await readRect(row.locator('.model-select'))
      const actions = await readRect(row.locator('.composer-actions'))
      expect.soft(model.right <= actions.left + 1 || model.bottom <= actions.top + 1).toBe(true)
      expect.soft(actions.right).toBeLessThanOrEqual((await readRect(row)).right + 1)
    }
    await expect(columns.first()).toHaveScreenshot(`compact-workspace-${theme}.png`, { caret: 'hide' })
  })

  test(`composer menu fits the rightmost narrow column in ${theme}`, async ({ page }) => {
    const state = createMockState()
    state.settings.theme = theme
    state.settings.fontScale = 1.35
    const column = state.columns[0]!
    state.columns = [820, 140].map((width, index) => ({
      ...column, id: 'col-' + index, width,
      cards: [{ ...column.cards[0]!, id: 'card-' + index, agentEngine: 'pi-chat', model: 'gpt-6.3-astra' }],
    }))
    await page.setViewportSize({ width: 1000, height: 545 })
    await mockAppApis(page, { state })
    await page.goto(appUrl)
    const trigger = page.locator('.composer-settings-trigger').last()
    await trigger.click()
    const menu = page.locator('.composer-settings-menu')
    await expect(menu).toBeVisible()
    await expect.soft(menu).toBeInViewport({ ratio: 1, timeout: 800 })
    expect.soft((await readRect(menu)).bottom).toBeLessThanOrEqual((await readRect(trigger)).top)
    await trigger.click({ timeout: 1200 })
    await expect(menu).toBeHidden()
    const picker = page.locator('.composer .model-select').last()
    const label = picker.locator('.model-select-label')
    await expect(label).toContainText('Astra')
    expect.soft(await label.evaluate(node => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(1)
    expect.soft(await label.evaluate(node => node.scrollHeight - node.clientHeight)).toBeLessThanOrEqual(1)
    await picker.click()
    const models = page.locator('.model-dropdown-menu')
    await expect(models).toBeVisible()
    const options = models.locator('.model-dropdown-option:not(.is-profile) span')
    expect(await options.evaluateAll(labels =>
      labels.filter(label => label.scrollWidth > label.clientWidth + 1).map(label => label.textContent),
    )).toEqual([])
  })

  test(`navigation fits a short zoomed window in ${theme}`, async ({ page }) => {
    const state = createMockState()
    state.settings.theme = theme
    state.settings.fontScale = 1.35
    await page.setViewportSize({ width: 320, height: 455 })
    await mockAppApis(page, { state })
    await page.goto(appUrl)
    const routing = page.locator('#app-tab-routing')
    await expect(routing).toBeVisible()
    expect.soft((await readRect(page.locator('.app-topbar-add-column'))).top).toBeLessThan((await readRect(routing)).bottom)
    await expect.soft(routing).toHaveCSS('border-bottom-color', 'rgba(0, 0, 0, 0)', { timeout: 500 })
    await routing.focus()
    await page.keyboard.press('Enter')
    const panel = page.locator('#app-panel-routing')
    await expect(panel).toBeVisible()
    expect.soft(await panel.evaluate(node => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(1)
    await expect.soft(panel.locator('.routing-sub-tab').last()).toBeInViewport({ ratio: 1, timeout: 500 })
    await expect(page.locator('.app-topbar')).toHaveScreenshot(`compact-navigation-${theme}.png`)
    await page.locator('#app-tab-settings').click()
    const settings = page.locator('#app-panel-settings')
    await expect(settings).toBeVisible()
    expect((await readRect(settings)).bottom).toBeGreaterThan(430)
  })

  test(`narrow composer controls do not overlap the context meter in ${theme}`, async ({page}) => {
    const state = createContextUsageState(theme, 144_000)
    const column = state.columns[0]!
    const chat = column.cards[0]!
    chat.model = 'gpt-6.3-astra'
    for (const id of ['2','3']) {
      state.columns.push({ ...column, id: 'col-' + id, cards: [{ ...chat, id: 'card-' + id }] })
    }
    await page.setViewportSize({ width: 450, height: 760 })
    await mockAppApis(page, {state})
    await page.goto(appUrl)
    const row = page.locator('.composer-input-row').first()
    await expect(row.locator('.composer-context-usage')).toBeVisible()
    const controls = await readRect(row.locator('.composer-actions'))
    const picker = await readRect(row.locator('.composer-model-select'))
    expect(controls.right).toBeLessThanOrEqual((await readRect(row)).right + 1)
    expect(picker.right <= controls.left + 1 || picker.bottom <= controls.top + 1).toBe(true)
  })

  test(`queued send notice stays readable in ${theme} theme`, async ({ page }) => {
    const state = createMockState()
    state.settings.theme = theme
    state.settings.language = 'en'
    state.columns[0]!.cards[0] = {
      ...state.columns[0]!.cards[0]!,
      status: 'streaming',
      draft: 'Queue from theme check',
      messages: [
        {
          id: 'assistant-1',
          role: 'assistant',
          content: 'Still writing',
          createdAt: new Date().toISOString(),
        },
      ],
    }

    await mockAppApis(page, { state })
    await page.goto(appUrl)

    const textarea = page.locator('.composer textarea').first()
    const sendButton = page.getByRole('button', { name: 'Send message' }).first()
    await expect(textarea).toBeVisible()
    await expect(sendButton).toHaveAttribute('title', /Right-click sends later/)

    await sendButton.hover()
    await expect(page.getByRole('tooltip')).toContainText('Right-click sends later')

    await sendButton.click({ button: 'right' })

    const queueNotice = page.locator('.composer-queued-send').first()
    await expect(queueNotice).toContainText('1 queued')
    await expect(queueNotice).toContainText('Queue from theme check')
    const [queueBox, inputBox] = await Promise.all([
      queueNotice.boundingBox(),
      page.locator('.composer-input-row').first().boundingBox(),
    ])
    expect(queueBox).not.toBeNull()
    expect(inputBox).not.toBeNull()
    expect(queueBox!.y + queueBox!.height).toBeLessThanOrEqual(inputBox!.y)
    await expect(queueNotice).toHaveScreenshot(`composer-queued-send-${theme}.png`, {
      animations: 'disabled',
      caret: 'hide',
    })
  })
}

test('structured Claude tool blocks stay compact across themes', async ({ page }) => {
  await mockAppApis(page, { state: createClaudeStructuredChatState() })
  await page.goto(appUrl)
  await page.locator('.structured-tool-card').first().waitFor()

  const toolGroup = page.locator('.structured-command-group').first()
  const summaryRow = toolGroup.locator('.structured-group-summary-row')
  const summaryText = summaryRow.locator('.structured-group-summary-text')
  const toolStack = toolGroup.locator('.structured-command-stack')
  const toolCard = toolGroup.locator('.structured-tool-card').first()
  const toolRow = toolCard.locator('.structured-command-inline-row')
  const toolLabel = toolCard.locator('.structured-command-label')
  const toolSummary = toolCard.locator('.structured-command-text')
  const settingsTab = page.locator('#app-tab-settings')
  const ambienceTab = page.locator('#app-tab-ambience')
  const lightThemeButton = page.locator('#app-panel-settings .theme-toggle').first().locator('.theme-chip').first()

  await expect(toolGroup.locator('.structured-tool-card')).toHaveCount(3)
  await expect(toolGroup).toContainText('使用了 3 个工具')
  await expect(toolGroup).toContainText('搜索文本：游戏|玩法|设计|机制|循环')
  await expect(toolGroup).toContainText('读取 游戏设计 MOC.md')

  expect(await readComputedValue(summaryRow, 'padding-top')).toBe('0px')
  expect(await readComputedValue(summaryRow, 'padding-left')).toBe('0px')
  expect(await readComputedValue(toolStack, 'padding-left')).toBe('0px')
  expect(await readComputedValue(toolCard, 'border-top-width')).toBe('0px')
  expect(await readComputedValue(toolCard, 'padding-top')).toBe('0px')
  expect(Number.parseFloat(await readComputedValue(toolRow, 'padding-top'))).toBeLessThanOrEqual(3)
  expect(Number.parseFloat(await readComputedValue(toolRow, 'padding-left'))).toBeLessThanOrEqual(5)
  await expect(toolRow.locator('.structured-command-dot')).toHaveCount(0)
  expect(await readComputedValue(toolLabel, 'font-size')).toBe(await readComputedValue(toolSummary, 'font-size'))
  expect(await readComputedValue(toolLabel, 'font-family')).toBe(await readComputedValue(toolSummary, 'font-family'))
  expect(await readComputedValue(toolLabel, 'text-transform')).toBe('none')
  expect(Number.parseFloat(await readComputedValue(summaryText, 'font-size'))).toBeLessThanOrEqual(10.25)
  expect(Number.parseFloat(await readComputedValue(toolSummary, 'font-size'))).toBeLessThanOrEqual(10.75)
  expect(isTransparentColor(await readComputedValue(toolRow, 'background-color'))).toBeTruthy()

  await expect(toolGroup).toHaveScreenshot('structured-claude-tool-group-dark.png', {
    animations: 'disabled',
    caret: 'hide',
  })

  await settingsTab.click()
  await lightThemeButton.click()
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light')
  await ambienceTab.click()

  await expect(toolGroup).toBeVisible()

  await expect(toolGroup).toHaveScreenshot('structured-claude-tool-group-light.png', {
    animations: 'disabled',
    caret: 'hide',
  })
})

// 2026-11-30：任务清单不再进转录，改为卡片底部可收起的紧凑沉底面板（selectDockedTodo）。
test('docked todo panel stays compact, collapsible and readable across themes', async ({ page }) => {
  await mockAppApis(page, { state: createStructuredTodoState() })
  await page.goto(appUrl)
  const dock = page.locator('[data-testid="todo-dock"]').first()
  await dock.waitFor()

  const toggle = dock.locator('.structured-todo-dock-toggle')
  const items = dock.locator('.structured-todo-dock-item')
  const completedTitle = dock.locator('.structured-todo-dock-item.is-completed .structured-todo-dock-title').first()
  const settingsTab = page.locator('#app-tab-settings')
  const ambienceTab = page.locator('#app-tab-ambience')
  const lightThemeButton = page.locator('#app-panel-settings .theme-toggle').first().locator('.theme-chip').first()

  await expect(page.locator('.message-list .structured-todo-card')).toHaveCount(0)
  await expect(items).toHaveCount(3)
  await expect(dock).toContainText('Tasks')
  await expect(dock).toContainText('1/3')
  await expect(toggle).toHaveAttribute('aria-expanded', 'true')
  expect(await readComputedValue(completedTitle, 'text-decoration-line')).toBe('line-through')
  const expandedBox = await dock.boundingBox()
  expect(expandedBox?.height ?? 999).toBeLessThan(110)

  await expect(dock).toHaveScreenshot('todo-dock-expanded-dark.png', { animations: 'disabled', caret: 'hide' })

  await toggle.click()
  await expect(toggle).toHaveAttribute('aria-expanded', 'false')
  await expect(items).toHaveCount(0)
  await expect(dock).toContainText('Rendering the VS Code-like task panel')
  const collapsedBox = await dock.boundingBox()
  expect(collapsedBox?.height ?? 999).toBeLessThan(32)
  await expect(dock).toHaveScreenshot('todo-dock-collapsed-dark.png', { animations: 'disabled', caret: 'hide' })

  await settingsTab.click()
  await lightThemeButton.click()
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light')
  await ambienceTab.click()

  await expect(dock).toBeVisible()
  await expect(dock).toHaveScreenshot('todo-dock-collapsed-light.png', { animations: 'disabled', caret: 'hide' })
  await toggle.click()
  await expect(items).toHaveCount(3)
  await expect(dock).toHaveScreenshot('todo-dock-expanded-light.png', { animations: 'disabled', caret: 'hide' })
})

for (const theme of ['dark', 'light'] as const) {
  test(`Codex native retry feedback stays quiet in ${theme} theme`, async ({ page }) => {
    const state = createCodexSubAgentStatusState(theme, true)
    state.settings.language = 'zh-CN'
    state.settings.resilientProxyMaxRetries = 0
    const card = state.columns[0]!.cards[0]!
    card.streamId = 'native-retry-stream'
    card.sessionId = 'native-retry-session'
    card.messages = [{
      id: 'native-retry-assistant',
      role: 'assistant',
      content: '',
      createdAt: new Date().toISOString(),
      meta: { provider: 'codex', streamId: 'native-retry-stream' },
    }]
    await mockAppApis(page, { state })
    await page.addInitScript(() => {
      const bridge = window as typeof window & { __retrySubscriptionId?: string }
      window.electronAPI!.subscribeChatStream = async (_streamId, subscriptionId) => {
        bridge.__retrySubscriptionId = subscriptionId
      }
    })
    await page.setViewportSize({ width: 440, height: 800 })
    await page.goto(appUrl)
    await expect.poll(() => page.evaluate(() =>
      (window as typeof window & { __retrySubscriptionId?: string }).__retrySubscriptionId,
    )).toBeTruthy()
    await page.evaluate(() => {
      const bridge = window as typeof window & { __retrySubscriptionId?: string }
      window.dispatchEvent(new CustomEvent('chill-vibe:chat-stream', {
        detail: {
          subscriptionId: bridge.__retrySubscriptionId,
          event: 'stats',
          data: {
            event: 'disconnect',
            endpoint: '/cli/local-stream',
            errorType: 'native-reconnect-placeholder',
            alreadyRecorded: true,
          },
        },
      }))
    })
    const cardShell = page.locator('.pane-tab-panel.is-active .card-shell').first()
    const indicator = cardShell.locator('.streaming-recovery')
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme)
    await expect(indicator.locator('.streaming-label')).toHaveText('正在重连…')
    await expect(cardShell.locator('.message-entry-system')).toHaveCount(0)
    await expectChildToFitWithinParent(cardShell, indicator, 'native retry indicator')
    await expect(indicator).toHaveScreenshot(`codex-native-retry-${theme}.png`, {
      animations: 'disabled',
      caret: 'hide',
    })
  })

  for (const width of [1280, 440]) {
    test(`Codex agent messages share one line while streaming in ${theme} at ${width}px`, async ({ page }) => {
      const state = createCodexSubAgentStatusState(theme, true)
      state.settings.language = 'zh-CN'
      const card = state.columns[0]!.cards[0]!
      card.streamId = 'agent-summary-stream'
      card.sessionId = 'agent-summary-session'
      const template = card.messages[0]!
      card.messages = Array.from({ length: 4 }, (_, index) => ({
        ...template,
        id: `send-${index}`,
        meta: {
          ...template.meta,
          structuredData: JSON.stringify({
            itemId: `send-${index}`, kind: 'agents', status: 'completed',
            tool: 'sendInput', callStatus: 'completed',
            prompt: '请核对改过的木板能否接回旧存档。',
            agents: [{ threadId: `01a2c53c-c5aa-7090-bc81-43558110ab0${index}`, status: 'running' }],
          }),
        },
      }))
      await mockAppApis(page, { state })
      await page.addInitScript(() => {
        window.electronAPI!.subscribeChatStream = async (_, subscriptionId) => {
          document.documentElement.dataset.agentSubscription = subscriptionId
        }
      })
      await page.setViewportSize({ width, height: 800 })
      await page.goto(appUrl)
      const list = page.locator('.pane-tab-panel.is-active .message-list').first()
      const toggle = list.getByRole('button', { name: '向 4 个子智能体发送了 4 条消息' })
      await expect(toggle).toHaveAttribute('aria-expanded', 'false')
      await expect(list.locator('.structured-command-group')).toHaveCount(1)
      await expect(list.locator('.structured-agents-card')).toHaveCount(0)
      await expectChildToFitWithinParent(list, toggle, 'agent summary')
      await toggle.click()
      await expect(list.locator('.structured-agents-title')).toHaveText('消息已发给 4 个子智能体')
      await expect(list.locator('.structured-agents-call-status')).toHaveCount(0)
      const names = list.locator('.structured-agent-name')
      await expect(names).toHaveCount(4)
      expect(new Set(await names.allTextContents()).size).toBe(4)
      await expect(list.locator('.structured-agents-prompt')).toHaveCount(1)
      await expect(list.locator('.structured-agent-status')).toHaveCount(4)
      // 重发给同一收件人需要单独保留，且不能把正在阅读的详情关掉。
      await expect(page.locator('html')).toHaveAttribute('data-agent-subscription', /.+/)
      await page.evaluate((data) => {
        window.dispatchEvent(new CustomEvent('chill-vibe:chat-stream', {
          detail: { subscriptionId: document.documentElement.dataset.agentSubscription, event: 'activity', data },
        }))
      }, { ...JSON.parse(card.messages[0]!.meta!.structuredData!), itemId: 'retry' })
      const updated = list.getByRole('button', { name: '向 4 个子智能体发送了 5 条消息' })
      await expect(updated).toHaveAttribute('aria-expanded', 'true')
      await expect(list.locator('.structured-agents-prompt')).toHaveCount(2)
      await updated.press('Space')
      await expect(updated).toHaveAttribute('aria-expanded', 'false')
    })

    test(`Codex empty wait history stays hidden in ${theme} at ${width}px`, async ({ page }) => {
      const state = createCodexSubAgentStatusState(theme, true)
      state.settings.language = 'zh-CN'
      const card = state.columns[0]!.cards[0]!
      card.status = 'idle'
      const template = card.messages[0]!
      card.messages = [
        ...[1, 2, 3].map((index) => ({
          ...template,
          id: `empty-wait-${index}`,
          meta: {
            ...template.meta,
            structuredData: JSON.stringify({
              itemId: `empty-wait-${index}`,
              kind: 'agents',
              status: 'completed',
              tool: 'wait',
              callStatus: 'completed',
              agents: [],
            }),
          },
        })),
        {
          ...template,
          id: 'valid-wait',
          meta: {
            ...template.meta,
            structuredData: JSON.stringify({
              itemId: 'valid-wait',
              kind: 'agents',
              status: 'completed',
              tool: 'wait',
              callStatus: 'completed',
              agents: [{ threadId: 'reviewer', nickname: 'Reviewer', status: 'completed' }],
            }),
          },
        },
        {
          ...template,
          id: 'failed-wait',
          meta: {
            ...template.meta,
            structuredData: JSON.stringify({
              itemId: 'failed-wait',
              kind: 'agents',
              status: 'completed',
              tool: 'wait',
              callStatus: 'failed',
              agents: [],
            }),
          },
        },
      ]
      await mockAppApis(page, { state })
      await page.setViewportSize({ width, height: 800 })
      await page.goto(appUrl)

      const list = page.locator('.pane-tab-panel.is-active .message-list').first()
      const agents = list.locator('.structured-agents-card')
      await expect(page.locator('html')).toHaveAttribute('data-theme', theme)
      const toggle = list.getByRole('button', { name: '子智能体 · 2 次操作，1 次失败' })
      await expect(toggle).toHaveAttribute('aria-expanded', 'false')
      await expect(agents).toHaveCount(0)
      await expect(list).toHaveScreenshot(`codex-empty-wait-filtered-${theme}-${width}.png`, {
        animations: 'disabled',
        caret: 'hide',
      })
      await toggle.click()
      await expect(agents).toHaveCount(2)
      await expect(list).not.toContainText('0 个后台智能体')
      await expect(agents.first()).toContainText('Reviewer')
      await expect(agents.last().locator('.structured-agents-call-status')).toHaveClass(/is-failed/)
      await expectChildToFitWithinParent(list, agents.first(), 'valid agent wait')
      await toggle.press('Enter')
      await expect(agents).toHaveCount(0)
    })
  }

  test(`Codex sub-agent status panel stays readable in ${theme} theme`, async ({ page }) => {
    await mockAppApis(page, { state: createCodexSubAgentStatusState(theme) })
    await page.setViewportSize({ width: 760, height: 720 })
    await page.goto(appUrl)

    const panel = page.locator('.subagent-dock .structured-agents-card.is-status').first()
    const toggle = panel.locator('.structured-agents-header-toggle')
    const longPath = panel.locator('.structured-agent-path').first()

    await expect(page.locator('html')).toHaveAttribute('data-theme', theme)
    await expect(panel).toBeVisible()
    await expect(panel).toContainText('Sub-agents running')
    await expect(toggle).toHaveAttribute('aria-expanded', 'true')
    await expect(panel.locator('.structured-agents-count')).toHaveText('2')
    await expect(panel.locator('.structured-agent-status-entry')).toHaveCount(2)
    await expect(panel.locator('.structured-agent-activity-line')).toHaveCount(4)
    await expect(longPath).toContainText('/root/reviewer_with_a_deliberately_long_canonical_path')
    await expectChildToFitWithinParent(panel, longPath, 'Codex sub-agent canonical path')

    await expect(panel).toHaveScreenshot(`codex-sub-agent-status-${theme}.png`, {
      animations: 'disabled',
      caret: 'hide',
    })

    await toggle.click()
    await expect(toggle).toHaveAttribute('aria-expanded', 'false')
    await expect(panel).toHaveClass(/is-collapsed/)
    await expect(panel.locator('.structured-agent-status-entry')).toHaveCount(0)
    await expect(panel).toContainText('/root/reviewer_with_a_deliberately_long_canonical_path')
    const collapsedBox = await panel.boundingBox()
    expect(collapsedBox?.height ?? 999).toBeLessThan(36)

    await expect(panel).toHaveScreenshot(`codex-sub-agent-status-collapsed-${theme}.png`, {
      animations: 'disabled',
      caret: 'hide',
    })

    await toggle.click()
    await expect(toggle).toHaveAttribute('aria-expanded', 'true')
    await expect(panel.locator('.structured-agent-status-entry')).toHaveCount(2)
  })

  // 2026-12-04 用户截图：整条 shell 命令当标题折 5 行，「运行中」被挤成一字一行。
  test(`a long sub-agent title stays on one line with an unsqueezed status in ${theme} theme`, async ({ page }) => {
    const state = createCodexSubAgentStatusState(theme)
    const message = state.columns[0]!.cards[0]!.messages[0]!
    const data = JSON.parse(message.meta!.structuredData!)
    data.agents = [{
      threadId: 'claude-shell:toolu_loop',
      nickname: 'cd /d/Git/demo/tmp/astra-art; for m in "gpt-6.2-astra" "gpt-6.2" "astra"; do echo "== $m"; timeout 60 codex exec -m $m --skip-git-repo-check -s read-only "ok" 2>&1 | tail -4; done',
      role: 'Codex',
      status: 'running',
      activity: ['⏳ running 30s'],
    }]
    message.meta!.structuredData = JSON.stringify(data)
    await mockAppApis(page, { state })
    await page.setViewportSize({ width: 760, height: 720 })
    await page.goto(appUrl)

    const panel = page.locator('.subagent-dock .structured-agents-card.is-status').first()
    const title = panel.locator('.structured-agent-path').first()
    const status = panel.locator('.structured-agent-status').first()
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme)
    await expect(title).toBeVisible()
    const [titleBox, statusBox] = await Promise.all([title.boundingBox(), status.boundingBox()])
    expect(titleBox?.height ?? 999).toBeLessThan(24)
    expect(statusBox?.height ?? 999).toBeLessThan(24)
    await expect(title).toHaveAttribute('title', /for m in/)

    await expect(panel).toHaveScreenshot(`sub-agent-long-title-${theme}.png`, {
      animations: 'disabled',
      caret: 'hide',
    })
  })

  test(`delegated agent results remain visible in ${theme} theme`, async ({ page }) => {
    const state = createCodexSubAgentStatusState(theme)
    state.settings.language = 'zh-CN'
    const card = state.columns[0]!.cards[0]!
    Object.assign(card, {
      provider: 'claude', model: 'claude-opus-5-6', status: 'idle', backgroundWorkPending: true,
      agentPendingUntil: new Date(Date.now() + 600000).toISOString(), agentPendingReason: '等待造关',
    })
    const message = card.messages[0]!
    message.meta!.provider = 'claude'
    const data = JSON.parse(message.meta!.structuredData!)
    data.itemId = 'agent-status:claude'
    data.agents = ['completed', 'interrupted'].map((status, i) => ({
      threadId: 'delegate:' + i, nickname: i ? '独立造关 B' : '独立造关 A', role: 'codex',
      model: 'gpt-6.3-astra', reasoningEffort: i ? 'high' : 'low', status, usage: { toolUses: i ? 15 : 26 },
    }))
    message.meta!.structuredData = JSON.stringify(data)
    await mockAppApis(page, { state })
    await page.setViewportSize({ width: 760, height: 720 })
    await page.goto(appUrl)
    const panel = page.getByTestId('subagent-dock').first()
    await expect(page.locator('.composer-agent-pending').first()).toBeVisible()
    await expect(panel).toContainText('已中断')
    await expect(panel).toContainText('已完成')
    await expect(panel).toHaveScreenshot(`delegated-results-${theme}.png`, { animations: 'disabled' })
    await panel.getByRole('button').first().click()
    await expect(panel.locator('.structured-agent-status-entry')).toHaveCount(0)
    await page.setViewportSize({ width: 460, height: 720 })
    await panel.getByRole('button').first().click()
    await expect(panel.locator('.structured-agent-status-entry')).toHaveCount(2)
  })

  test(`Codex sub-agent empty status stays quiet in ${theme} theme`, async ({ page }) => {
    await mockAppApis(page, { state: createCodexSubAgentStatusState(theme, true) })
    await page.setViewportSize({ width: 760, height: 720 })
    await page.goto(appUrl)

    // 2026-09-10：没有运行中的子代理时沉底面板整个不渲染，也不再往转录里放空态卡。
    await expect(page.locator('.pane-tab-panel.is-active .card-shell').first()).toBeVisible()
    await expect(page.locator('.subagent-dock')).toHaveCount(0)
    await expect(page.locator('.structured-agents-card.is-status')).toHaveCount(0)
  })

  test(`running sub-agents dock to the card bottom in ${theme} theme`, async ({ page }) => {
    const state = createCodexSubAgentStatusState(theme)
    const card = state.columns[0]!.cards[0]!
    // Root is idle while children remain active: exercise the dedicated yellow running-state border.
    card.status = 'idle'
    card.messages = [
      { id: 'dock-user-1', role: 'user', content: 'Review the docs.', createdAt: '2026-07-23T07:59:00.000Z' },
      ...card.messages,
      {
        id: 'dock-assistant-1',
        role: 'assistant',
        content: 'Dispatching two reviewers; results will follow.',
        createdAt: '2026-07-23T08:01:00.000Z',
      },
    ]
    await mockAppApis(page, { state })
    await page.setViewportSize({ width: 760, height: 720 })
    await page.goto(appUrl)

    const cardShell = page.locator('.pane-tab-panel.is-active .card-shell').first()
    const dock = cardShell.locator('.subagent-dock')
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme)
    await expect(dock).toHaveCount(1)
    await expect(cardShell).toHaveClass(/is-subagents-running/)
    await expect(dock.locator('.structured-agent-status-entry')).toHaveCount(2)
    await expect(cardShell.locator('.message-list .structured-agents-card')).toHaveCount(0)
    const dockBox = await dock.boundingBox()
    const listBox = await cardShell.locator('.message-list').boundingBox()
    const composerBox = await cardShell.locator('.composer').boundingBox()
    expect(dockBox!.y).toBeGreaterThanOrEqual(listBox!.y + listBox!.height - 1)
    expect(dockBox!.y + dockBox!.height).toBeLessThanOrEqual(composerBox!.y + 1)
    await expect(cardShell).toHaveScreenshot(`subagent-dock-card-${theme}.png`, {
      animations: 'disabled',
      caret: 'hide',
    })
  })

  test(`sub-agent dock shows reconnecting status with warning emphasis in ${theme} theme`, async ({ page }) => {
    const state = createCodexSubAgentStatusState(theme)
    state.settings.language = 'zh-CN'
    const card = state.columns[0]!.cards[0]!
    card.messages = [
      {
        id: 'agents-reconnecting-1',
        role: 'assistant',
        content: '',
        createdAt: '2026-12-03T08:00:00.000Z',
        meta: {
          provider: 'claude',
          kind: 'agents',
          itemId: 'agent-status:claude',
          structuredData: JSON.stringify({
            itemId: 'agent-status:claude',
            kind: 'agents',
            status: 'completed',
            view: 'status',
            agents: [
              {
                threadId: 'a-running',
                nickname: '检查构建脚本',
                role: 'Explore',
                model: 'claude-haiku-4-5',
                status: 'running',
                activity: ['Reading package.json · Read', '⏳ 已运行 42秒'],
              },
              {
                threadId: 'a-reconnecting',
                nickname: '排查接口超时',
                role: 'Explore',
                model: 'claude-sonnet-5-5',
                status: 'reconnecting',
                activity: ['Searching server/ · Grep', '断线续传 2/10 · 429 限流 · 4.0s 后重试', '⏳ 已运行 1分15秒'],
              },
            ],
          }),
        },
      },
    ]
    await mockAppApis(page, { state })
    await page.setViewportSize({ width: 760, height: 720 })
    await page.goto(appUrl)

    const panel = page.locator('.subagent-dock .structured-agents-card.is-status').first()
    await expect(panel).toBeVisible()
    const runningBadge = panel.locator('.structured-agent-status.is-running')
    const reconnectingBadge = panel.locator('.structured-agent-status.is-reconnecting')
    await expect(runningBadge).toHaveText('运行中')
    await expect(reconnectingBadge).toHaveText('断线续传')
    await expect(panel).toContainText('断线续传 2/10 · 429 限流 · 4.0s 后重试')

    const colors = await page.evaluate(() => {
      const running = document.querySelector('.subagent-dock .structured-agent-status.is-running')
      const reconnecting = document.querySelector('.subagent-dock .structured-agent-status.is-reconnecting')
      return {
        runningColor: running ? getComputedStyle(running).color : null,
        reconnectingColor: reconnecting ? getComputedStyle(reconnecting).color : null,
      }
    })
    expect(colors.reconnectingColor).toBeTruthy()
    expect(colors.reconnectingColor).not.toBe(colors.runningColor)

    await expect(panel).toHaveScreenshot(`subagent-dock-reconnecting-${theme}.png`, {
      animations: 'disabled',
      caret: 'hide',
      maxDiffPixels: 200,
    })
  })

  // SPEC subagent-dock-details：统一回收批次在标题处显示「已回来 N/M」，转后台时一行说明；
  //   每个子 agent 的 token / 工具 / 耗时 / 续传 / 型号只在悬停气泡里，行里不加字。
  test(`sub-agent dock shows batch return progress and hover details in ${theme} theme`, async ({ page }) => {
    const state = createCodexSubAgentStatusState(theme)
    state.settings.language = 'zh-CN'
    const card = state.columns[0]!.cards[0]!
    const startedAt = Date.now() - 192_000
    card.messages = [
      {
        id: 'agents-batch-1',
        role: 'assistant',
        content: '',
        createdAt: '2026-12-03T08:00:00.000Z',
        meta: {
          provider: 'claude',
          kind: 'agents',
          itemId: 'agent-status:claude',
          structuredData: JSON.stringify({
            itemId: 'agent-status:claude',
            kind: 'agents',
            status: 'completed',
            view: 'status',
            batch: { total: 5, returned: 3, detached: true },
            agents: [
              {
                threadId: 'a-batch-1',
                nickname: '检查构建脚本',
                role: 'Explore',
                model: 'claude-haiku-4-5',
                status: 'running',
                startedAt,
                usage: { totalTokens: 48_210, toolUses: 14, durationMs: 180_000 },
                activity: ['Reading package.json · Read · 14 tools · 3m0s', '⏳ 已运行 3分12秒'],
              },
              {
                threadId: 'a-batch-2',
                nickname: '排查接口超时',
                role: 'Explore',
                model: 'claude-sonnet-5-5',
                status: 'reconnecting',
                startedAt,
                usage: { totalTokens: 123_456, toolUses: 31 },
                retryCount: 2,
                activity: ['Searching server/ · Grep', '断线续传 2/10 · 429 限流 · 4.0s 后重试', '⏳ 已运行 3分12秒'],
              },
            ],
          }),
        },
      },
    ]
    await mockAppApis(page, { state })
    await page.setViewportSize({ width: 760, height: 720 })
    await page.goto(appUrl)

    const panel = page.locator('.subagent-dock .structured-agents-card.is-status').first()
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme)
    await expect(panel.locator('.structured-agents-batch')).toHaveText('已回来 3/5')
    await expect(panel.locator('.structured-agents-batch-note')).toHaveText('这批已转后台，全部结束后一次交回')
    await expect(panel.locator('.structured-agent-status-entry')).toHaveCount(2)
    await expect(panel).not.toContainText('123.5k')
    await expect(panel).toHaveScreenshot(`subagent-dock-batch-${theme}.png`, {
      animations: 'disabled',
      caret: 'hide',
      maxDiffPixels: 200,
    })

    await panel.locator('.structured-agent-status-entry').nth(1).hover()
    const tooltip = page.getByTestId('subagent-detail-tooltip')
    await expect(tooltip).toBeVisible()
    await expect(tooltip).toContainText('已用 token')
    await expect(tooltip).toContainText('123.5k')
    await expect(tooltip).toContainText('31 次')
    await expect(tooltip).toContainText('断线续传')
    await expect(tooltip).toContainText('2 次')
    // 气泡挂在 body 上，必须完整落在视口里，不能被面板滚动区裁掉。
    const box = (await tooltip.boundingBox())!
    expect(box.y).toBeGreaterThanOrEqual(0)
    expect(box.x + box.width).toBeLessThanOrEqual(760)
    const cardShell = page.locator('.pane-tab-panel.is-active .card-shell').first()
    await expect(cardShell).toHaveScreenshot(`subagent-dock-hover-${theme}.png`, {
      animations: 'disabled',
      caret: 'hide',
      maxDiffPixels: 300,
      mask: [tooltip.locator('.subagent-detail-tooltip-row').nth(2).locator('b')],
    })
  })
}

test('Codex sub-agent status preserves its hierarchy without horizontal overflow on a narrow viewport', async ({ page }) => {
  await mockAppApis(page, { state: createCodexSubAgentStatusState('dark') })
  await page.setViewportSize({ width: 420, height: 900 })
  await page.goto(appUrl)

  const activePane = page.locator('.pane-tab-panel.is-active').first()
  const panel = activePane.locator('.subagent-dock .structured-agents-card.is-status').first()
  const longPath = panel.locator('.structured-agent-path').first()

  await expect(panel).toBeVisible()
  await expect(panel).toContainText('Sub-agents running')
  await expect(panel.locator('.structured-agent-status-entry')).toHaveCount(2)
  await expect(longPath).toContainText('/root/reviewer_with_a_deliberately_long_canonical_path')
  await expectChildToFitWithinParent(panel, longPath, 'narrow Codex sub-agent canonical path')
  await expectChildToFitWithinParent(activePane, panel, 'narrow Codex sub-agent status panel')
})

test('Codex /agent snapshots the live panel locally without launching another model turn', async ({ page }) => {
  const chatRequests: string[] = []
  page.on('request', (request) => {
    if (request.url().includes('/api/chat')) chatRequests.push(request.url())
  })

  await mockAppApis(page, { state: createCodexSubAgentStatusState('dark') })
  await page.goto(appUrl)

  const activePane = page.locator('.pane-tab-panel.is-active').first()
  const textarea = activePane.locator('.composer textarea')
  await textarea.fill('/agent')
  await activePane.getByRole('button', { name: 'Send message' }).click()

  // 2026-09-10：状态卡不再作为转录条目渲染，`/agent` 只刷新卡片底部那一个沉底面板。
  // 这里改断言沉底面板本身，而不是把原来的 2 放宽成 1 —— 光看数量分不清"面板还在"
  // 和"整页没渲染出来"。
  const dock = activePane.locator('.subagent-dock .structured-agents-card.is-status')
  await expect(dock).toHaveCount(1)
  await expect(dock.first()).toContainText('/root/reviewer_with_a_deliberately_long_canonical_path')
  await expect(activePane.locator('.message-list .structured-agents-card.is-status')).toHaveCount(0)
  expect(chatRequests).toEqual([])
})

for (const theme of ['dark', 'light'] as const) {
  test(`changes summary folds long lists in ${theme}`, async ({ page }) => {
    const state = createChangesSummaryState(81)
    state.settings.theme = theme
    await mockAppApis(page, { state })
    await page.setViewportSize({ width: theme === 'dark' ? 760 : 420, height: 900 })
    await page.goto(appUrl)
    const card = page.locator('.changes-summary-card').first()
    const rows = card.locator('.changes-summary-file')
    const toggle = card.getByRole('button', { name: /展开其余|收起/ })
    await expect(card).toContainText('共变更 84 个文件，144 行插入')
    await expect(rows).toHaveCount(5)
    await expect(toggle).toHaveText('展开其余 79 个文件')
    await expect(card).toHaveScreenshot(`changes-summary-folded-${theme}.png`)
    await toggle.click()
    await expect(toggle).toHaveAttribute('aria-expanded', 'true')
    await expect(rows).toHaveCount(84)
    await rows.last().scrollIntoViewIfNeeded()
    await expect(rows.last()).toBeInViewport()
    await expect(toggle).toBeInViewport()
    await toggle.press('Enter')
    await expect(rows).toHaveCount(5)
    await expect(rows.first()).toBeInViewport()
    await expect(toggle).toHaveAttribute('aria-expanded', 'false')
    await toggle.press('Space')
    await expect(rows.nth(5)).toBeInViewport()
    await expect(rows.first()).toBeInViewport()
  })
}

test('changes summary cards keep file hierarchy readable across themes', async ({ page }) => {
  await mockAppApis(page, { state: createChangesSummaryState() })
  await page.goto(appUrl)
  await page.locator('.changes-summary-card').first().waitFor()

  const summaryCard = page.locator('.changes-summary-card').first()
  const firstFile = summaryCard.locator('.changes-summary-file').first()
  const firstFileName = firstFile.locator('.changes-summary-name')
  const firstDirectory = firstFile.locator('.changes-summary-path')
  const settingsTab = page.locator('#app-tab-settings')
  const ambienceTab = page.locator('#app-tab-ambience')
  const lightThemeButton = page.locator('#app-panel-settings .theme-toggle').first().locator('.theme-chip').first()

  await expect(summaryCard).toContainText('共变更 3 个文件')
  await expect(firstFileName).toContainText('index.css')
  await expect(firstDirectory).toContainText('D:\\Git\\chill-vibe\\src')
  expect(await readComputedValue(firstFileName, 'font-family')).not.toBe(await readComputedValue(firstDirectory, 'font-family'))
  expect((await firstFile.boundingBox())?.height).toBeLessThanOrEqual(32)

  await expect(summaryCard).toHaveScreenshot('changes-summary-card-dark.png', {
    animations: 'disabled',
    caret: 'hide',
  })

  await page.setViewportSize({ width: 440, height: 900 })
  await expect(summaryCard).toHaveScreenshot('changes-summary-card-dark-narrow.png', {
    animations: 'disabled',
    caret: 'hide',
  })
  await page.setViewportSize({ width: 1280, height: 720 })

  await settingsTab.click()
  await lightThemeButton.click()
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light')
  await ambienceTab.click()

  await expect(summaryCard).toBeVisible()
  await expect(summaryCard).toHaveScreenshot('changes-summary-card-light.png', {
    animations: 'disabled',
    caret: 'hide',
  })
})

test('structured edited-file blocks stay legible across themes', async ({ page }) => {
  await mockAppApis(page, { state: createEditedFilesStructuredState() })
  await page.goto(appUrl)
  await page.locator('.structured-edits-card').first().waitFor()

  const editsCard = page.locator('.structured-edits-card').first()
  const diffBlock = editsCard.locator('.structured-preview-text').first()
  const settingsTab = page.locator('#app-tab-settings')
  const ambienceTab = page.locator('#app-tab-ambience')
  const lightThemeButton = page.locator('#app-panel-settings .theme-toggle').first().locator('.theme-chip').first()

  await expect(editsCard).toContainText('GitFullDialog.tsx')
  await expect(editsCard).toContainText('+1')
  await expect(editsCard).toContainText('-1')
  await expect(diffBlock.locator('.structured-inline-diff-row.is-added')).toHaveCount(1)
  await expect(diffBlock.locator('.structured-inline-diff-row.is-removed')).toHaveCount(1)
  await expect(diffBlock.locator('.structured-inline-diff-code').first()).toHaveCSS('white-space', 'pre')
  await expect(diffBlock.locator('.structured-inline-diff-code').first()).toHaveCSS('text-overflow', 'ellipsis')

  const darkEditsBackground = await readComputedRgb(editsCard, 'background-color')
  const darkDiffBackground = await readComputedRgb(diffBlock, 'background-color')
  expect(maxChannel(darkEditsBackground)).toBeLessThan(90)
  expect(maxChannel(darkDiffBackground)).toBeLessThan(90)
  expect(lacksGreenCast(darkEditsBackground)).toBeTruthy()
  expect(lacksGreenCast(darkDiffBackground)).toBeTruthy()

  await expect(editsCard).toHaveScreenshot('structured-edits-card-dark.png', {
    animations: 'disabled',
    caret: 'hide',
  })

  await page.setViewportSize({ width: 440, height: 900 })
  await expect(editsCard).toHaveScreenshot('structured-edits-card-dark-narrow.png', {
    animations: 'disabled',
    caret: 'hide',
  })
  await page.setViewportSize({ width: 1280, height: 720 })

  await settingsTab.click()
  await lightThemeButton.click()
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light')
  await ambienceTab.click()

  await expect(editsCard).toBeVisible()

  const lightEditsBackground = await readComputedRgb(editsCard, 'background-color')
  const lightDiffBackground = await readComputedRgb(diffBlock, 'background-color')
  expect(maxChannel(lightEditsBackground)).toBeGreaterThan(180)
  expect(maxChannel(lightDiffBackground)).toBeGreaterThan(180)

  await expect(editsCard).toHaveScreenshot('structured-edits-card-light.png', {
    animations: 'disabled',
    caret: 'hide',
  })
})

test('filename-only edited files stay visible across themes', async ({ page }) => {
  await mockAppApis(page, { state: createFilenameOnlyEditedFilesState() })
  await page.goto(appUrl)

  const messageList = page.locator('.message-list').first()
  const editsCard = messageList.locator('.structured-edits-card').first()
  const summaryCard = messageList.locator('.changes-summary-card').first()
  const settingsTab = page.locator('#app-tab-settings')
  const ambienceTab = page.locator('#app-tab-ambience')
  const lightThemeButton = page.locator('#app-panel-settings .theme-toggle').first().locator('.theme-chip').first()

  await messageList.locator('.structured-group-summary-row').first().click()
  await expect(editsCard).toContainText('large-output.bin')
  await expect(editsCard.locator('.structured-edits-omitted')).toContainText('Diff omitted')
  await expect(editsCard.locator('.structured-preview-shell')).toHaveCount(0)
  await expect(summaryCard).toContainText('1 file changed · 1 without diff details')
  await expect(summaryCard).toContainText('Diff omitted')

  await expect(messageList).toHaveScreenshot('filename-only-edits-dark.png', {
    animations: 'disabled',
    caret: 'hide',
  })

  await settingsTab.click()
  await lightThemeButton.click()
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light')
  await ambienceTab.click()

  await expect(messageList).toHaveScreenshot('filename-only-edits-light.png', {
    animations: 'disabled',
    caret: 'hide',
  })
})

test('structured edited-file overflow previews stay compact across themes', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 })
  await mockAppApis(page, { state: createOverflowEditedFilesStructuredState() })
  await page.goto(appUrl)
  await page.locator('.structured-edits-card').first().waitFor()

  const editsCard = page.locator('.structured-edits-card').first()
  const preview = editsCard.locator('.structured-preview-text').first()
  const previewShell = editsCard.locator('.structured-preview-shell').first()
  const settingsTab = page.locator('#app-tab-settings')
  const ambienceTab = page.locator('#app-tab-ambience')
  const lightThemeButton = page.locator('#app-panel-settings .theme-toggle').first().locator('.theme-chip').first()

  await expect(editsCard).toContainText('sample-effect.meta')
  await expect(editsCard).toContainText('+11')
  await expect(preview).not.toContainText('new file mode')
  await expect(previewShell).toHaveAttribute('role', 'button')
  await expect(previewShell).toHaveAttribute('tabindex', '0')
  await expect(editsCard.locator('.structured-preview-trigger')).toHaveCount(0)

  await expect(editsCard).toHaveScreenshot('structured-edits-card-overflow-dark.png', {
    animations: 'disabled',
    caret: 'hide',
  })

  await settingsTab.click()
  await lightThemeButton.click()
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light')
  await ambienceTab.click()

  await expect(editsCard).toHaveScreenshot('structured-edits-card-overflow-light.png', {
    animations: 'disabled',
    caret: 'hide',
  })
})

test('edited-file preview shows only changed lines, not diff headers', async ({ page }) => {
  await mockAppApis(page, { state: createEditedFilesStructuredState() })
  await page.goto(appUrl)
  await page.locator('.structured-edits-card').first().waitFor()

  const preview = page
    .locator('.structured-edits-card')
    .first()
    .locator('.structured-preview-text')
    .first()

  await expect(preview).not.toContainText('diff --git')
  await expect(preview).not.toContainText('index ')
  await expect(preview).not.toContainText('--- a/')
  await expect(preview).not.toContainText('+++ b/')
  await expect(preview).not.toContainText('@@')
  await expect(preview).toContainText('autoStagePaths.length > 0')
  await expect(preview).toContainText("mode === 'incremental'")
})

test('structured overflow previews stay compact and open detail dialogs across themes', async ({ page }) => {
  await page.setViewportSize({ width: 1360, height: 900 })
  await mockAppApis(page, { state: createOverflowStructuredState() })
  await page.goto(appUrl)
  await page.locator('.structured-preview-shell').first().waitFor()

  const previewShells = page.locator('.structured-preview-shell')
  const firstPreview = page.locator('.structured-reasoning-card').first().locator('.structured-preview-text')
  const settingsTab = page.locator('#app-tab-settings')
  const ambienceTab = page.locator('#app-tab-ambience')
  const lightThemeButton = page.locator('#app-panel-settings .theme-toggle').first().locator('.theme-chip').first()
  const siblingCard = page.locator('.workspace-column').nth(1).locator('.card-shell').first()

  const expectDialogToCoverSiblingCards = async () => {
    const dialogBounds = await readRect(dialogCard)
    const siblingBounds = await readRect(siblingCard)
    const overlapLeft = Math.max(dialogBounds.left, siblingBounds.left)
    const overlapRight = Math.min(dialogBounds.right, siblingBounds.right)
    const overlapTop = Math.max(dialogBounds.top, siblingBounds.top)
    const overlapBottom = Math.min(dialogBounds.bottom, siblingBounds.bottom)
    const overlapWidth = overlapRight - overlapLeft
    const overlapHeight = overlapBottom - overlapTop

    expect(overlapWidth).toBeGreaterThan(40)
    expect(overlapHeight).toBeGreaterThan(40)

    const hit = await readHitTarget(
      page,
      overlapLeft + overlapWidth / 2,
      overlapTop + overlapHeight / 2,
    )

    expect(
      hit.insideDialog,
      `Expected dialog to own the overlap point, but hit "${hit.className}" with text "${hit.text}".`,
    ).toBeTruthy()
  }

  await expect(previewShells).toHaveCount(2)
  const darkPreviewHeight = await firstPreview.evaluate((node) => node.getBoundingClientRect().height)
  expect(darkPreviewHeight).toBeLessThan(110)

  const darkPreviewBackground = await readComputedRgb(firstPreview, 'background-color')
  expect(maxChannel(darkPreviewBackground)).toBeLessThan(90)
  expect(lacksGreenCast(darkPreviewBackground)).toBeTruthy()

  await previewShells.first().click()

  const dialog = page.getByRole('dialog')
  const dialogCard = dialog.locator('.structured-preview-card')

  await expect(dialog).toContainText('Step 6 confirms the light theme surface.')
  const darkDialogBackground = await readComputedRgb(dialogCard, 'background-color')
  expect(maxChannel(darkDialogBackground)).toBeLessThan(90)
  expect(lacksGreenCast(darkDialogBackground)).toBeTruthy()
  await expectDialogToCoverSiblingCards()

  await dialog.getByRole('button', { name: 'Close details' }).click()
  await expect(dialog).toBeHidden()

  await settingsTab.click()
  await lightThemeButton.click()
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light')
  await ambienceTab.click()

  await expect(previewShells.first()).toBeVisible()

  await previewShells.first().click()
  await expect(dialog).toContainText('Step 6 confirms the light theme surface.')
  const lightDialogBackground = await readComputedRgb(dialogCard, 'background-color')
  expect(maxChannel(lightDialogBackground)).toBeGreaterThan(180)
  await expectDialogToCoverSiblingCards()

  await page.setViewportSize({ width: 390, height: 844 })
  const dialogRect = await readRect(dialogCard)
  expect(dialogRect.width).toBeLessThan(370)
})

for (const theme of ['dark', 'light'] as const) {
  test(`pane-mounted chat tabs keep the composer docked to the bottom in ${theme} theme`, async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 820 })

    const state = createPaneTabsState(theme)
    await mockAppApis(page, { state })
    await page.goto(appUrl)

    const paneView = page.locator('.pane-view').first()
    const paneContent = paneView.locator('.pane-content')
    const activePanePanel = paneView.locator('.pane-content > .pane-tab-panel.is-active')
    const cardShell = activePanePanel.locator('.card-shell').first()
    const messageList = activePanePanel.locator('.message-list').first()
    const composer = activePanePanel.locator('.composer').first()
    const composerTextarea = composer.locator('textarea')

    await expect(activePanePanel).toBeVisible()
    await expect(composerTextarea).toBeVisible()

    const [paneRect, panelRect, cardRect, messageRect, composerRect] = await Promise.all([
      readRect(paneContent),
      readRect(activePanePanel),
      readRect(cardShell),
      readRect(messageList),
      readRect(composer),
    ])

    expect(Math.abs(paneRect.height - panelRect.height)).toBeLessThanOrEqual(2)
    expect(Math.abs(panelRect.height - cardRect.height)).toBeLessThanOrEqual(2)
    expect(messageRect.height).toBeGreaterThan(cardRect.height * 0.4)
    expect(messageRect.bottom).toBeLessThanOrEqual(composerRect.top + 1)
    expect(cardRect.bottom - composerRect.bottom).toBeLessThanOrEqual(16)
  })

  test(`pane tabs keep split surfaces legible in ${theme} theme`, async ({ page }) => {
    const state = createPaneTabsState(theme)

    await installMockElectronBridge(page)
    await page.addInitScript(({ mockState, providers }) => {
      let currentState = mockState

      if (!window.electronAPI) {
        return
      }

      window.electronAPI.fetchState = async () => currentState
      window.electronAPI.saveState = async (nextState) => {
        currentState = nextState
        return nextState
      }
      window.electronAPI.queueStateSave = () => undefined
      window.electronAPI.fetchProviders = async () => providers
    }, {
      mockState: state,
      providers: [
        { provider: 'codex', available: true, command: 'codex' },
        { provider: 'claude', available: true, command: 'claude' },
      ],
    })

    await page.setViewportSize({ width: 1280, height: 820 })
    await page.goto(appUrl)

    const splitContainer = page.locator('.split-container').first()
    const tabBar = page.locator('.pane-tab-bar').first()
    const tabStrip = tabBar.locator('.pane-tab-strip')
    const activeTab = page.locator('.pane-tab.is-active').first()
    const inactiveTab = page.locator('.pane-tab').nth(1)
    const inactiveStreamingTab = tabBar.locator('.pane-tab.is-streaming:not(.is-active)')
    const activeTabClose = activeTab.locator('.pane-tab-close')
    const inactiveTabClose = inactiveTab.locator('.pane-tab-close')
    const resizeHandle = page.locator('.split-resize-handle').first()
    const embeddedComposerSelects = page.locator('.split-container .card-shell.is-pane-embedded .composer-input-row .model-select-shell')
    const embeddedTitles = page.locator('.split-container .card-shell.is-pane-embedded .card-title')
    const embeddedCloseButtons = page.locator('.split-container .card-shell.is-pane-embedded .card-close-button')

    await expect(splitContainer).toBeVisible()
    await expect(page.locator('.pane-view')).toHaveCount(2)
    await expect(tabBar).toContainText('Feature chat')
    await expect(tabBar).toContainText('Review')
    await expect(inactiveStreamingTab).toHaveCount(1)
    await expect(page.locator('.pane-tab-status.is-streaming')).toHaveCount(0)
    await expect(resizeHandle).toBeVisible()
    await expect(activeTab).toBeVisible()
    await expect(inactiveTab).toBeVisible()
    await expect(activeTabClose).toBeVisible()
    await expect(embeddedComposerSelects).toHaveCount(2)
    await expect(embeddedTitles).toHaveCount(0)
    await expect(embeddedCloseButtons).toHaveCount(0)

    expect(await readComputedValue(resizeHandle, 'width')).toBe('4px')
    expect(await readComputedValue(tabBar, 'overflow-x')).toBe('hidden')
    expect(await readComputedValue(tabStrip, 'overflow-x')).toBe('hidden')
    expect(await readComputedValue(inactiveStreamingTab, 'animation-name')).toBe('none')
    expect(Number(await readComputedValue(activeTabClose, 'opacity'))).toBeGreaterThan(0.9)
    expect(Number(await readComputedValue(inactiveTabClose, 'opacity'))).toBeLessThan(0.1)
    expect(
      isTransparentColor(await readComputedValue(tabBar, 'background-color')),
      `pane tab bar should remain visible in ${theme} theme`,
    ).toBeFalsy()

    await expect(splitContainer).toHaveScreenshot(`pane-split-layout-${theme}.png`, {
      animations: 'disabled',
      caret: 'hide',
    })
  })

  test(`hovered pane group owns the active tab accent in ${theme} theme`, async ({ page }) => {
    const state = createPaneTabsState(theme)

    await installMockElectronBridge(page)
    await page.addInitScript(({ mockState, providers }) => {
      let currentState = mockState

      if (!window.electronAPI) {
        return
      }

      window.electronAPI.fetchState = async () => currentState
      window.electronAPI.saveState = async (nextState) => {
        currentState = nextState
        return nextState
      }
      window.electronAPI.queueStateSave = () => undefined
      window.electronAPI.fetchProviders = async () => providers
    }, {
      mockState: state,
      providers: [
        { provider: 'codex', available: true, command: 'codex' },
        { provider: 'claude', available: true, command: 'claude' },
      ],
    })

    await page.setViewportSize({ width: 1280, height: 820 })
    await page.goto(appUrl)

    const leftPane = page.locator('.pane-view').first()
    const rightPane = page.locator('.pane-view').nth(1)
    const leftActiveTab = leftPane.locator('.pane-tab.is-active')
    const rightActiveTab = rightPane.locator('.pane-tab.is-active')

    await expect(leftActiveTab).toContainText('Feature chat')
    await expect(rightActiveTab).toContainText('Notes')

    await leftPane.hover()

    const leftHovered = {
      left: await readComputedValue(leftActiveTab, 'box-shadow'),
      right: await readComputedValue(rightActiveTab, 'box-shadow'),
    }

    expect(leftHovered.left).not.toBe(leftHovered.right)

    await rightPane.hover()

    const rightHovered = {
      left: await readComputedValue(leftActiveTab, 'box-shadow'),
      right: await readComputedValue(rightActiveTab, 'box-shadow'),
    }

    expect(rightHovered.left).not.toBe(rightHovered.right)
    expect(leftHovered.left).toBe(rightHovered.right)
    expect(leftHovered.right).toBe(rightHovered.left)

    await leftPane.hover()
    await expect(page.locator('.split-container').first()).toHaveScreenshot(`pane-tab-hovered-group-${theme}.png`, {
      animations: 'disabled',
      caret: 'hide',
    })
  })

  test(`active streaming pane tab keeps the warm running emphasis in ${theme} theme`, async ({ page }) => {
    const state = createActiveStreamingPaneTabsState(theme)

    await mockAppApis(page, { state })
    await page.setViewportSize({ width: 1280, height: 820 })
    await page.goto(appUrl)

    const tabBar = page.locator('.pane-tab-bar').first()
    const activeStreamingTab = tabBar.locator('.pane-tab.is-active.is-streaming')
    const activeStreamingDot = page.locator('.pane-tab-panel.is-active:not([hidden]) .streaming-dots span').first()

    await expect(activeStreamingTab).toContainText('Review')
    await expect(activeStreamingTab.locator('.pane-tab-status.is-streaming')).toHaveCount(0)
    await expect(activeStreamingDot).toBeVisible()
    expect(await readComputedValue(activeStreamingDot, 'animation-name')).toBe('bounce-dot')
    await expect(tabBar).toHaveScreenshot(`pane-tab-active-streaming-${theme}.png`, {
      animations: 'disabled',
      caret: 'hide',
    })
  })

  test(`active trailing pane tab suppresses adjacent dividers in ${theme} theme`, async ({ page }) => {
    const state = createTrailingActivePaneTabsState(theme)

    await installMockElectronBridge(page)
    await page.addInitScript(({ mockState, providers }) => {
      let currentState = mockState

      if (!window.electronAPI) {
        return
      }

      window.electronAPI.fetchState = async () => currentState
      window.electronAPI.saveState = async (nextState) => {
        currentState = nextState
        return nextState
      }
      window.electronAPI.queueStateSave = () => undefined
      window.electronAPI.fetchProviders = async () => providers
    }, {
      mockState: state,
      providers: [
        { provider: 'codex', available: true, command: 'codex' },
        { provider: 'claude', available: true, command: 'claude' },
      ],
    })

    await page.setViewportSize({ width: 1280, height: 820 })
    await page.goto(appUrl)

    const tabBar = page.locator('.pane-tab-bar').first()
    const tabStrip = tabBar.locator('.pane-tab-strip')
    const activeTab = tabBar.locator('.pane-tab.is-active')
    const tabs = tabBar.locator('.pane-tab')

    await expect(activeTab).toContainText('Review')

    const [stripRect, tabWidths] = await Promise.all([
      readRect(tabStrip),
      tabs.evaluateAll((nodes) =>
        nodes.map((node) => ({
          width: node.getBoundingClientRect().width,
        })),
      ),
    ])

    const totalTabWidth = tabWidths.reduce((sum, tab) => sum + tab.width, 0)
    expect(totalTabWidth).toBeLessThan(stripRect.width - 8)

    await expect(tabBar).toHaveScreenshot(`pane-tab-bar-trailing-active-${theme}.png`, {
      animations: 'disabled',
      caret: 'hide',
    })
  })

  test(`single-pane chat keeps the title in tab chrome only in ${theme} theme`, async ({ page }) => {
    const state = createSinglePaneChromeState(theme)

    await installMockElectronBridge(page)
    await page.addInitScript(({ mockState, providers }) => {
      let currentState = mockState

      if (!window.electronAPI) {
        return
      }

      window.electronAPI.fetchState = async () => currentState
      window.electronAPI.saveState = async (nextState) => {
        currentState = nextState
        return nextState
      }
      window.electronAPI.queueStateSave = () => undefined
      window.electronAPI.fetchProviders = async () => providers
    }, {
      mockState: state,
      providers: [
        { provider: 'codex', available: true, command: 'codex' },
        { provider: 'claude', available: true, command: 'claude' },
      ],
    })

    await page.setViewportSize({ width: 1280, height: 820 })
    await page.goto(appUrl)

    const paneView = page.locator('.pane-view').first()
    const tabBar = paneView.locator('.pane-tab-bar')
    const contentHeader = paneView.locator('.pane-content .card-header')
    const composerModelSelect = paneView.locator('.pane-content .composer-input-row .model-select-shell').first()
    const duplicatedTitle = paneView.locator('.pane-content .card-title')

    await expect(tabBar).toContainText('新会话')
    await expect(contentHeader).toHaveCount(0)
    await expect(composerModelSelect).toContainText(/GPT-6 Sol/i)
    await expect(duplicatedTitle).toHaveCount(0)
    await expect(paneView).toHaveScreenshot(`pane-single-tab-chrome-${theme}.png`, {
      animations: 'disabled',
      caret: 'hide',
    })
  })

  test(`pane tabs shrink before requiring horizontal panning in ${theme} theme`, async ({ page }) => {
    const state = createShrinkingPaneTabsState(theme)

    await installMockElectronBridge(page)
    await page.addInitScript(({ mockState, providers }) => {
      let currentState = mockState

      if (!window.electronAPI) {
        return
      }

      window.electronAPI.fetchState = async () => currentState
      window.electronAPI.saveState = async (nextState) => {
        currentState = nextState
        return nextState
      }
      window.electronAPI.queueStateSave = () => undefined
      window.electronAPI.fetchProviders = async () => providers
    }, {
      mockState: state,
      providers: [
        { provider: 'codex', available: true, command: 'codex' },
        { provider: 'claude', available: true, command: 'claude' },
      ],
    })

    await page.setViewportSize({ width: 1280, height: 820 })
    await page.goto(appUrl)

    const tabBar = page.locator('.pane-tab-bar').first()
    const tabStrip = tabBar.locator('.pane-tab-strip')
    await expect(tabStrip.locator('.pane-tab')).toHaveCount(4)

    const dimensions = await tabStrip.evaluate((node) => ({
      clientWidth: node.clientWidth,
      scrollWidth: node.scrollWidth,
    }))

    expect(dimensions.scrollWidth - dimensions.clientWidth).toBeLessThanOrEqual(1)

    await expect(tabBar).toHaveScreenshot(`pane-tab-bar-shrink-${theme}.png`, {
      animations: 'disabled',
      caret: 'hide',
    })
  })
}

test('chat panes keep the composer visible and editable after pane chrome compaction', async ({ page }) => {
  const state = createPaneTabsState('dark')

  await installMockElectronBridge(page)
  await page.addInitScript(({ mockState, providers }) => {
    let currentState = mockState

    if (!window.electronAPI) {
      return
    }

    window.electronAPI.fetchState = async () => currentState
    window.electronAPI.saveState = async (nextState) => {
      currentState = nextState
      return nextState
    }
    window.electronAPI.queueStateSave = () => undefined
    window.electronAPI.fetchProviders = async () => providers
  }, {
    mockState: state,
    providers: [
      { provider: 'codex', available: true, command: 'codex' },
      { provider: 'claude', available: true, command: 'claude' },
    ],
  })

  await page.setViewportSize({ width: 1280, height: 820 })
  await page.goto(appUrl)

  const activePane = page.locator('.pane-view').first()
  const composerTextarea = activePane.locator('.pane-content > .pane-tab-panel.is-active .composer textarea')

  await expect(composerTextarea).toBeVisible()
  await expect(composerTextarea).toBeEnabled()

  await composerTextarea.click()
  await expect(composerTextarea).toBeFocused()
  await composerTextarea.fill('hello from pane composer')
  await expect(composerTextarea).toHaveValue('hello from pane composer')
})

test('middle-clicking a pane tab closes it and promotes the next tab', async ({ page }) => {
  const state = createPaneTabsState('dark')

  await installMockElectronBridge(page)
  await page.addInitScript(({ mockState, providers }) => {
    let currentState = mockState

    if (!window.electronAPI) {
      return
    }

    window.electronAPI.fetchState = async () => currentState
    window.electronAPI.saveState = async (nextState) => {
      currentState = nextState
      return nextState
    }
    window.electronAPI.queueStateSave = () => undefined
    window.electronAPI.fetchProviders = async () => providers
  }, {
    mockState: state,
    providers: [
      { provider: 'codex', available: true, command: 'codex' },
      { provider: 'claude', available: true, command: 'claude' },
    ],
  })

  await page.setViewportSize({ width: 1280, height: 820 })
  await page.goto(appUrl)

  const leftPane = page.locator('.pane-view').first()
  const featureTab = leftPane.locator('.pane-tab', { hasText: 'Feature chat' })
  const reviewTab = leftPane.locator('.pane-tab', { hasText: 'Review' })

  await expect(featureTab).toHaveClass(/is-active/)
  await expect(reviewTab).toBeVisible()

  await featureTab.click({ button: 'middle' })

  await expect(featureTab).toHaveCount(0)
  await expect(reviewTab).toHaveClass(/is-active/)
  await expect(page.locator('.pane-tab')).toHaveCount(2)
})

for (const theme of ['dark', 'light'] as const) {
  test(`first-open guide stays legible in ${theme} theme`, async ({ page }) => {
    await installMockElectronBridge(page)

    const state = createDefaultState('d:\\Git\\chill-vibe', 'zh-CN')
    state.settings.theme = theme

    await page.addInitScript(() => {
      window.localStorage.removeItem('chill-vibe:onboarding:v1')
    })

    await page.route('**/api/state', async (route) => {
      const request = route.request()

      if (request.method() === 'GET') {
        await route.fulfill({ json: state })
        return
      }

      if (request.method() === 'PUT') {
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
          state: 'success',
          message: 'Environment setup completed.',
          logs: [],
        },
      })
    })

    await page.route('**/api/onboarding/status', async (route) => {
      await route.fulfill({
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
          ccSwitch: {
            available: true,
            source: '~/.cc-switch/cc-switch.db',
          },
        },
      })
    })

    await page.goto(appUrl)

    const guide = page.getByRole('dialog')
    const card = page.locator('.onboarding-card')
    const zhChip = page.locator('#wizard-language-zh')
    const enChip = page.locator('#wizard-language-en')

    await expect(guide).toBeVisible()

    const cardBackground = await readComputedRgb(card, 'background-color')
    const zhBackground = await readComputedRgb(zhChip, 'background-color')
    const enBackground = await readComputedRgb(enChip, 'background-color')

    expect(isBlueTint(zhBackground)).toBeTruthy()
    expect(zhBackground).not.toEqual(enBackground)

    if (theme === 'dark') {
      expect(maxChannel(cardBackground)).toBeLessThan(90)
      expect(maxChannel(enBackground)).toBeLessThan(100)
    } else {
      expect(maxChannel(cardBackground)).toBeGreaterThan(185)
      expect(maxChannel(enBackground)).toBeGreaterThan(160)
    }
  })
}

test('git tool card stays legible across themes and exposes local changes', async ({ page }) => {
  const state = createMockState()
  state.settings.language = 'en'
  state.columns[0]!.cards[0] = {
    ...state.columns[0]!.cards[0]!,
    title: 'Git changes',
    provider: 'codex',
    model: '__git_tool__',
    reasoningEffort: 'medium',
  }

  await mockAppApis(page, { state })
  await page.route('**/api/git/status?workspacePath=*', async (route) => {
    await route.fulfill({
      json: {
        workspacePath: 'd:\\Git\\chill-vibe',
        isRepository: true,
        repoRoot: 'd:\\Git\\chill-vibe',
        branch: 'feature/git-tool-card',
        upstream: 'origin/main',
        ahead: 2,
        behind: 1,
        hasConflicts: false,
        clean: false,
        summary: {
          staged: 1,
          unstaged: 1,
          untracked: 1,
          conflicted: 0,
        },
        changes: [
          {
            path: 'src/App.tsx',
            kind: 'modified',
            stagedStatus: 'M',
            workingTreeStatus: ' ',
            staged: true,
            conflicted: false,
            addedLines: 1,
            removedLines: 1,
            patch: '@@ -1,1 +1,1 @@\n-const oldValue = true\n+const nextValue = true',
          },
          {
            path: 'src/index.css',
            kind: 'modified',
            stagedStatus: ' ',
            workingTreeStatus: 'M',
            staged: false,
            conflicted: false,
            addedLines: 2,
            removedLines: 0,
            patch: '@@ -40,0 +41,2 @@\n+.git-card { display: grid; }\n+.git-card { gap: 8px; }',
          },
          {
            path: 'notes/todo.md',
            kind: 'untracked',
            stagedStatus: '?',
            workingTreeStatus: '?',
            staged: false,
            conflicted: false,
            addedLines: 1,
            removedLines: 0,
            patch: '@@ -0,0 +1,1 @@\n+Ship the GitHub Desktop-style review pane',
          },
        ],
        lastCommit: {
          hash: 'abc1234def5678',
          shortHash: 'abc1234',
          summary: 'Refine board chrome',
          description: '',
          authorName: 'Alex',
          authoredAt: '2026-04-05T03:00:00.000Z',
        },
      },
    })
  })

  await page.goto(appUrl)

  const gitToolCard = page.locator('.git-tool-card').first()
  const gitHeaderInfo = page.locator('.git-header-info').first()
  const gitActionsBar = page.locator('.git-dashboard-actions-bar').first()
  const fullGitButton = page.getByRole('button', { name: 'Full Git' })

  await expect(gitToolCard).toBeVisible()
  await expect(gitHeaderInfo).toBeVisible()
  await expect(page.getByText('feature/git-tool-card')).toBeVisible()
  await expect(gitActionsBar).toBeVisible()
  await expect(page.locator('.git-dashboard-summary-count')).toContainText('3')
  await expect(page.getByRole('button', { name: 'Analyze changes' })).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Commit new' })).toBeVisible()
  await expect(fullGitButton).toBeVisible()
  await expect(page.locator('.reasoning-select')).toHaveCount(0)

  const darkCardBackground = await readComputedRgb(gitToolCard, 'background-color')

  expect(maxChannel(darkCardBackground)).toBeLessThan(90)
  expect(lacksGreenCast(darkCardBackground)).toBeTruthy()

  await fullGitButton.click()
  const fullDialog = page.locator('.structured-preview-dialog.is-git-full')
  const fullDialogCard = page.locator('.structured-preview-card').first()
  await expect(fullDialog).toBeVisible()
  await expect(page.locator('.git-change-row')).toHaveCount(3)

  const darkDialogBackground = await readComputedRgb(fullDialogCard, 'background-color')
  expect(maxChannel(darkDialogBackground)).toBeLessThan(90)
  expect(lacksGreenCast(darkDialogBackground)).toBeTruthy()

  await page.getByRole('button', { name: 'Close', exact: true }).click()
  await expect(fullDialog).toBeHidden()

  await page.locator('#app-tab-settings').click()
  await page.locator('#app-panel-settings .theme-toggle').first().locator('.theme-chip').first().click()
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light')
  await page.locator('#app-tab-ambience').click()

  await expect(gitToolCard).toBeVisible()

  const lightCardBackground = await readComputedRgb(gitToolCard, 'background-color')

  expect(maxChannel(lightCardBackground)).toBeGreaterThan(190)

  await fullGitButton.click()
  await expect(fullDialog).toBeVisible()
  await expect(page.locator('.git-change-row')).toHaveCount(3)

  const lightDialogBackground = await readComputedRgb(fullDialogCard, 'background-color')
  expect(maxChannel(lightDialogBackground)).toBeGreaterThan(180)
})

for (const theme of ['dark', 'light'] as const) {
  test(`git sync blocked-files confirmation keeps a visible panel surface in ${theme} theme`, async ({ page }) => {
    const state = createMockState()
    state.settings.language = 'en'
    state.settings.theme = theme
    state.columns[0]!.cards[0] = {
      ...state.columns[0]!.cards[0]!,
      title: 'Git changes',
      provider: 'codex',
      model: '__git_tool__',
      reasoningEffort: 'medium',
    }

    const gitStatus = {
      workspacePath: 'd:\\Git\\chill-vibe',
      isRepository: true,
      repoRoot: 'd:\\Git\\chill-vibe',
      branch: 'feature/git-sync-surface',
      upstream: 'origin/main',
      ahead: 1,
      behind: 2,
      hasConflicts: false,
      clean: false,
      summary: {
        staged: 1,
        unstaged: 1,
        untracked: 0,
        conflicted: 0,
      },
      changes: [
        {
          path: 'src/components/GitToolCard.tsx',
          kind: 'modified',
          stagedStatus: 'M',
          workingTreeStatus: ' ',
          staged: true,
          conflicted: false,
          addedLines: 3,
          removedLines: 1,
          patch: '@@ -490,3 +490,5 @@\n-<div className="git-agent-panel-shell">\n+<div className="git-agent-panel-shell">',
        },
        {
          path: 'src/index.css',
          kind: 'modified',
          stagedStatus: ' ',
          workingTreeStatus: 'M',
          staged: false,
          conflicted: false,
          addedLines: 1,
          removedLines: 0,
          patch: '@@ -7278,0 +7279,1 @@\n+.git-agent-panel { background: var(--panel); }',
        },
      ],
      lastCommit: {
        hash: 'def5678abc1234',
        shortHash: 'def5678',
        summary: 'Polish sync confirmation bubble',
        description: '',
        authorName: 'Alex',
        authoredAt: '2026-04-05T03:00:00.000Z',
      },
    }

    await mockAppApis(page, { state })
    await page.route('**/api/git/status?workspacePath=*', async (route) => {
      await route.fulfill({ json: gitStatus })
    })
    await page.route('**/api/git/pull', async (route) => {
      await route.fulfill({
        json: {
          status: gitStatus,
          blockedFiles: ['src/components/GitToolCard.tsx', 'src/index.css'],
        },
      })
    })

    await page.goto(appUrl)

    const gitToolCard = page.locator('.git-tool-card').first()
    await expect(gitToolCard).toBeVisible()

    await page.getByRole('button', { name: 'Sync' }).click()

    const blockedPanel = page.locator('.git-agent-panel-shell .git-agent-panel')
    await expect(blockedPanel).toBeVisible()
    await expect(blockedPanel).toContainText('2 local file(s) conflict with incoming remote changes')
    await expect(blockedPanel).toContainText('src/components/GitToolCard.tsx')
    await expect(blockedPanel).toContainText('src/index.css')

    const blockedPanelBackground = await readComputedRgb(blockedPanel, 'background-color')

    if (theme === 'dark') {
      expect(maxChannel(blockedPanelBackground)).toBeLessThan(90)
      expect(lacksGreenCast(blockedPanelBackground)).toBeTruthy()
    } else {
      expect(maxChannel(blockedPanelBackground)).toBeGreaterThan(180)
    }

    await expect(blockedPanel).toHaveScreenshot(`git-sync-blocked-confirm-${theme}.png`, {
      animations: 'disabled',
      caret: 'hide',
    })
  })
}

for (const theme of ['dark', 'light'] as const) {
  test(`git tool dashboard keeps its summary readable while actions stay top-aligned in ${theme} theme`, async ({ page }) => {
    await page.setViewportSize({ width: 1120, height: 980 })

    const state = createMockState()
    state.settings.language = 'en'
    state.settings.theme = theme
    let gitStatusRequests = 0

    await mockAppApis(page, { state })
    await page.route('**/api/git/status?workspacePath=*', async (route) => {
      gitStatusRequests += 1
      await route.fulfill({
        json: {
          workspacePath: 'd:\\Git\\chill-vibe',
          isRepository: true,
          repoRoot: 'd:\\Git\\chill-vibe',
          branch: 'feature/git-half-height',
          upstream: 'origin/main',
          ahead: 1,
          behind: 0,
          hasConflicts: false,
          clean: false,
          summary: {
            staged: 1,
            unstaged: 1,
            untracked: 0,
            conflicted: 0,
          },
          changes: [
            {
              path: 'src/components/GitToolCard.tsx',
              kind: 'modified',
              stagedStatus: 'M',
              workingTreeStatus: ' ',
              staged: true,
              conflicted: false,
              addedLines: 5,
              removedLines: 2,
              patch: '@@ -30,3 +30,6 @@\n-const compactHeight = 133\n+const compactHeight = 80',
            },
            {
              path: 'src/index.css',
              kind: 'modified',
              stagedStatus: ' ',
              workingTreeStatus: 'M',
              staged: false,
              conflicted: false,
              addedLines: 1,
              removedLines: 1,
              patch: '@@ -5154,1 +5154,1 @@\n-min-height: 133px;\n+min-height: 80px;',
            },
          ],
          lastCommit: {
            hash: 'abc1234def5678',
            shortHash: 'abc1234',
            summary: 'Compact the Git card',
            description: '',
            authorName: 'Alex',
            authoredAt: '2026-04-07T03:00:00.000Z',
          },
        },
      })
    })

    await page.goto(appUrl)

    const gitToolCard = page.locator('.git-tool-card').first()
    const gitCardShell = page.locator('.card-shell').first()
    const paneContent = page.locator('.pane-content').first()
    const summaryTop = page.locator('.git-dashboard-summary-top').first()
    const fileList = page.locator('.git-dashboard-file-list').first()
    const actionBar = page.locator('.git-dashboard-actions-bar').first()
    const gitQuickTool = page.getByRole('list', { name: 'Quick tool cards' }).getByRole('button', { name: /Git/ }).first()

    await gitQuickTool.click()
    await expect(gitToolCard).toBeVisible()
    await expect.poll(() => gitStatusRequests).toBeGreaterThan(0)
    await expect(gitCardShell).toBeVisible()
    await expect(summaryTop).toBeVisible()
    await expect(fileList).toBeVisible()
    await expect(actionBar).toBeVisible()
    await expect(actionBar.getByRole('button', { name: 'Analyze changes' })).toHaveCount(0)
    await expect(actionBar.getByRole('button', { name: 'Sync' })).toBeVisible()
    await expect(actionBar.getByRole('button', { name: 'Full Git' })).toBeVisible()

    const [paneRect, cardRect, summaryRect, fileListRect, actionBarRect] = await Promise.all([
      readRect(paneContent),
      readRect(gitCardShell),
      readRect(summaryTop),
      readRect(fileList),
      readRect(actionBar),
    ])

    expect(Math.abs(cardRect.height - paneRect.height)).toBeLessThanOrEqual(2)
    expect(actionBarRect.height).toBeLessThan(76)
    expect(Math.abs(actionBarRect.top - summaryRect.top)).toBeLessThanOrEqual(20)
    expect(actionBarRect.right).toBeLessThanOrEqual(cardRect.right + 2)
    expect(fileListRect.top).toBeGreaterThanOrEqual(summaryRect.bottom - 1)
    expect(fileListRect.bottom).toBeLessThanOrEqual(cardRect.bottom + 2)

    await expect(gitCardShell).toHaveScreenshot(`git-tool-card-compact-default-${theme}.png`, {
      animations: 'disabled',
      caret: 'hide',
    })
  })
}

for (const theme of ['dark', 'light'] as const) {
  test(`git tool non-repo onboarding empty state is calm and themed in ${theme} theme`, async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 960 })

    const state = createMockState()
    state.settings.language = 'zh-CN'
    state.settings.theme = theme
    state.columns[0]!.width = 520
    state.columns[0]!.workspacePath = 'C:\\workspace\\brand-new-app'
    state.columns[0]!.cards[0] = {
      ...state.columns[0]!.cards[0]!,
      title: 'Git setup',
      provider: 'codex',
      model: GIT_TOOL_MODEL,
      reasoningEffort: 'medium',
      size: 360,
    }

    await mockAppApis(page, { state })
    await page.route('**/api/git/status?workspacePath=*', async (route) => {
      await route.fulfill({
        json: {
          workspacePath: 'C:\\workspace\\brand-new-app',
          isRepository: false,
          repoRoot: '',
          branch: '',
          upstream: undefined,
          ahead: 0,
          behind: 0,
          hasConflicts: false,
          clean: true,
          summary: {
            staged: 0,
            unstaged: 0,
            untracked: 0,
            conflicted: 0,
          },
          changes: [],
          lastCommit: null,
          description: '',
          note: 'This workspace is not a Git repository yet.',
        },
      })
    })

    await page.goto(appUrl)

    const gitCardShell = page.locator('.card-shell').first()
    const onboarding = page.locator('.git-onboarding-empty').first()
    const pathRow = onboarding.locator('.git-onboarding-path')
    const actions = onboarding.locator('.git-onboarding-actions')

    await expect(onboarding).toBeVisible()
    await expect(onboarding).toContainText('\u8fd8\u6ca1\u5f00\u59cb\u7248\u672c\u7ba1\u7406')
    await expect(onboarding).toContainText('\u8bf7\u5728\u8fd9\u91cc\u8fd0\u884c git init')
    await expect(onboarding).toContainText('\u521d\u59cb\u5316 .git')
    await expect(page.getByRole('button', { name: '\u521b\u5efa Git \u4ed3\u5e93' })).toBeVisible()

    const [cardRect, pathRect, actionsRect] = await Promise.all([
      readRect(onboarding),
      readRect(pathRow),
      readRect(actions),
    ])

    expect(pathRect.right).toBeLessThanOrEqual(cardRect.right + 1)
    expect(actionsRect.bottom).toBeLessThanOrEqual(cardRect.bottom + 1)

    await expect(gitCardShell).toHaveScreenshot(`git-tool-not-repo-onboarding-${theme}.png`, {
      animations: 'disabled',
      caret: 'hide',
    })
  })
}

for (const theme of ['dark', 'light'] as const) {
  test(`git tool keeps a tall clean-state card pinned to the top in ${theme} theme`, async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 1320 })

    const state = createMockState()
    state.settings.language = 'zh-CN'
    state.settings.theme = theme
    state.columns[0]!.width = 560
    state.columns[0]!.cards[0] = {
      ...state.columns[0]!.cards[0]!,
      title: 'Git clean state',
      provider: 'codex',
      model: GIT_TOOL_MODEL,
      reasoningEffort: 'medium',
      size: 920,
    }

    await mockAppApis(page, { state })
    await page.route('**/api/git/status?workspacePath=*', async (route) => {
      await route.fulfill({
        json: {
          workspacePath: 'd:\\Git\\chill-vibe',
          isRepository: true,
          repoRoot: 'd:\\Git\\chill-vibe',
          branch: 'main',
          upstream: 'origin/main',
          ahead: 0,
          behind: 0,
          hasConflicts: false,
          clean: true,
          summary: {
            staged: 0,
            unstaged: 0,
            untracked: 0,
            conflicted: 0,
          },
          changes: [],
          lastCommit: {
            hash: '18f0f7a1e04f50',
            shortHash: '18f0f7a',
            summary: 'Keep clean states pinned to the top',
            description: '',
            authorName: 'Alex',
            authoredAt: '2026-04-08T10:00:00.000Z',
          },
        },
      })
    })

    await page.goto(appUrl)

    const gitCardShell = page.locator('.card-shell').first()
    const gitToolCard = page.locator('.git-tool-card').first()
    const emptyState = page.locator('.git-dashboard-empty').first()
    const cleanLabel = emptyState.locator('span').first()

    await expect(gitCardShell).toBeVisible()
    await expect(emptyState).toContainText('工作区已干净')

    const [cardRect, labelRect] = await Promise.all([readRect(gitToolCard), readRect(cleanLabel)])

    expect(labelRect.top - cardRect.top).toBeLessThan(40)
    expect(cardRect.bottom - labelRect.bottom).toBeGreaterThan(240)

    await expect(gitCardShell).toHaveScreenshot(`git-tool-clean-state-top-${theme}.png`, {
      animations: 'disabled',
      caret: 'hide',
    })
  })
}

for (const theme of ['dark', 'light'] as const) {
  test(`git tool keeps changed files at a readable line height and scrolls overflow in ${theme} theme`, async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 960 })

    const state = createMockState()
    state.settings.language = 'zh-CN'
    state.settings.theme = theme
    state.columns[0]!.width = 520
    const gitCard = {
      ...state.columns[0]!.cards[0]!,
      id: 'git-overflow-card',
      title: 'Git overflow',
      provider: 'codex',
      model: GIT_TOOL_MODEL,
      reasoningEffort: 'medium',
      size: 320,
    }
    const chatCard = {
      ...state.columns[0]!.cards[0]!,
      id: 'chat-below-card',
      title: 'Below chat',
      provider: 'claude',
      model: 'claude-opus-4-7',
      reasoningEffort: 'medium',
      size: 300,
      draft: 'Keep the lower pane mounted while the Git card overflows.',
      messages: [],
    }

    configureColumnCardsAndLayout(
      state,
      [gitCard, chatCard],
      createSplit(
        'vertical',
        [
          createPane(['git-overflow-card'], 'git-overflow-card', 'pane-git-overflow'),
          createPane(['chat-below-card'], 'chat-below-card', 'pane-chat-below'),
        ],
        [0.44, 0.56],
        'git-overflow-split',
      ),
    )

    const overflowPaths = [
      'src/components/ChatCard.tsx',
      'src/index.css',
      'tests/auto-urge.spec.ts',
      'tests/git-tool-switch.spec.ts',
      'tests/git-workspace.test.ts',
      'tests/theme-check.spec.ts',
      'tests/theme-check.spec.ts-snapshots/git-tool-clean-state-top-dark-win32.png',
      'tests/theme-check.spec.ts-snapshots/git-tool-clean-state-top-light-win32.png',
      'docs/ui-principles.md',
      'notes/git-card-followup.md',
      'notes/review/2026-04-09-git-overflow.md',
      'shared/schema.ts',
      'src/components/GitToolCard.tsx',
      'src/components/GitAgentPanel.tsx',
      'src/components/GitFullDialog.tsx',
      'src/components/GitDiffPreview.tsx',
      'server/git-workspace.ts',
      'build/icon.png',
    ]

    await mockAppApis(page, { state })
    await page.route('**/api/git/status?workspacePath=*', async (route) => {
      await route.fulfill({
        json: {
          workspacePath: 'd:\\Git\\chill-vibe',
          isRepository: true,
          repoRoot: 'd:\\Git\\chill-vibe',
          branch: 'main',
          upstream: 'origin/main',
          ahead: 0,
          behind: 0,
          hasConflicts: false,
          clean: false,
          summary: {
            staged: 3,
            unstaged: 13,
            untracked: 2,
            conflicted: 0,
          },
          changes: overflowPaths.map((path, index) => ({
            path,
            kind: index >= 16 ? 'untracked' : 'modified',
            stagedStatus: index < 3 ? 'M' : index >= 16 ? '?' : ' ',
            workingTreeStatus: index < 3 ? ' ' : index >= 16 ? '?' : 'M',
            staged: index < 3,
            conflicted: false,
            addedLines: index + 1,
            removedLines: index % 3,
            patch: `@@ -0,0 +1,1 @@\n+Track overflow row ${index + 1}`,
          })),
          lastCommit: {
            hash: '18f0f7a1e04f50',
            shortHash: '18f0f7a',
            summary: 'Prefer scrolling long Git file lists',
            description: '',
            authorName: 'Alex',
            authoredAt: '2026-04-08T10:00:00.000Z',
          },
        },
      })
    })

    await page.goto(appUrl)

    const gitCardShell = page.locator('.card-shell').first()
    const fileList = page.locator('.git-dashboard-file-list').first()
    const firstItem = fileList.locator('.git-dashboard-file-item').first()
    const actionBar = page.locator('.git-dashboard-actions-bar').first()

    await expect(gitCardShell).toBeVisible()
    await expect(fileList).toBeVisible()
    await expect(actionBar).toBeVisible()

    const listMetrics = await fileList.evaluate((node) => ({
      clientHeight: node.clientHeight,
      scrollHeight: node.scrollHeight,
      scrollTop: node.scrollTop,
      overflowY: getComputedStyle(node).overflowY,
    }))

    expect(listMetrics.overflowY).toBe('auto')
    expect(listMetrics.scrollHeight).toBeGreaterThan(listMetrics.clientHeight + 24)

    const [listRect, firstItemFontSize, firstItemLineHeight] = await Promise.all([
      readRect(fileList),
      readComputedValue(firstItem, 'font-size'),
      readComputedValue(firstItem, 'line-height'),
    ])

    expect(Number.parseFloat(firstItemLineHeight)).toBeGreaterThanOrEqual(Number.parseFloat(firstItemFontSize) * 1.45)

    // Chromium can capture a partially repainted wheel frame even after scrollTop settles.
    // Snapshot a deterministic scroll position first, then exercise real wheel input in reverse.
    const snapshotScrollTop = await fileList.evaluate((node) => {
      const target = Math.min(320, node.scrollHeight - node.clientHeight)
      node.scrollTop = target
      return target
    })
    expect(snapshotScrollTop).toBeGreaterThan(listMetrics.scrollTop)
    await page.mouse.move(listRect.left + listRect.width / 2, listRect.top + Math.min(40, listRect.height / 2))
    await expect.poll(async () => await fileList.evaluate((node) => node.scrollTop)).toBe(snapshotScrollTop)
    await page.evaluate(() => new Promise<void>((resolve) => {
      requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
    }))

    await expect(gitCardShell).toHaveScreenshot(`git-tool-overflow-scroll-${theme}.png`, {
      animations: 'disabled',
      caret: 'hide',
    })
    await page.mouse.wheel(0, -320)
    await expect.poll(() => fileList.evaluate(node => node.scrollTop)).toBeLessThan(snapshotScrollTop)
  })
}

for (const theme of ['dark', 'light'] as const) {
  test(`git tool keeps a full pane layout when multiple tabs stay mounted in ${theme} theme`, async ({ page }) => {
    await page.setViewportSize({ width: 1120, height: 900 })

    const state = createMultiTabGitPaneState(theme)

    await mockAppApis(page, { state })
    await page.route('**/api/git/status?workspacePath=*', async (route) => {
      await route.fulfill({
        json: {
          workspacePath: 'd:\\Git\\chill-vibe',
          isRepository: true,
          repoRoot: 'd:\\Git\\chill-vibe',
          branch: 'main',
          upstream: 'origin/main',
          ahead: 0,
          behind: 0,
          hasConflicts: false,
          clean: false,
          summary: {
            staged: 2,
            unstaged: 2,
            untracked: 0,
            conflicted: 0,
          },
          changes: [
            {
              path: 'src/components/PaneView.tsx',
              kind: 'modified',
              stagedStatus: 'M',
              workingTreeStatus: ' ',
              staged: true,
              conflicted: false,
              addedLines: 7,
              removedLines: 1,
              patch: '@@ -680,6 +680,12 @@\n-<div style={{ display: contents }}>\n+<div className="pane-tab-panel is-active">',
            },
            {
              path: 'src/index.css',
              kind: 'modified',
              stagedStatus: ' ',
              workingTreeStatus: 'M',
              staged: false,
              conflicted: false,
              addedLines: 12,
              removedLines: 4,
              patch: '@@ -8235,6 +8235,18 @@\n+.pane-content > .pane-tab-panel { display: flex; }',
            },
            {
              path: 'tests/theme-check.spec.ts',
              kind: 'modified',
              stagedStatus: 'M',
              workingTreeStatus: ' ',
              staged: true,
              conflicted: false,
              addedLines: 18,
              removedLines: 0,
              patch: '@@ -3140,0 +3141,18 @@\n+test(\'git tool keeps a full pane layout when multiple tabs stay mounted\')',
            },
            {
              path: 'tests/pane-tab-preservation.test.ts',
              kind: 'modified',
              stagedStatus: ' ',
              workingTreeStatus: 'M',
              staged: false,
              conflicted: false,
              addedLines: 9,
              removedLines: 2,
              patch: '@@ -95,6 +95,13 @@\n+assert.match(markup, /class="pane-tab-panel is-active"/)',
            },
          ],
          lastCommit: {
            hash: 'abc1234def5678',
            shortHash: 'abc1234',
            summary: 'Keep pane-mounted tabs from breaking Git card layout',
            description: '',
            authorName: 'Alex',
            authoredAt: '2026-04-09T03:00:00.000Z',
          },
        },
      })
    })

    await page.goto(appUrl)

    const paneView = page.locator('.pane-view').first()
    const activePanePanel = paneView.locator('.pane-content > .pane-tab-panel.is-active')
    const hiddenPanePanel = paneView.locator('.pane-content > .pane-tab-panel[hidden]')
    const gitCardShell = activePanePanel.locator('.card-shell').first()
    const gitToolCard = activePanePanel.locator('.git-tool-card').first()
    const summaryTop = activePanePanel.locator('.git-dashboard-summary-top').first()
    const fileList = activePanePanel.locator('.git-dashboard-file-list').first()
    const actionBar = activePanePanel.locator('.git-dashboard-actions-bar').first()

    // 工具窗口默认固定，Git tab 只剩图标，标题在 title 属性上。
    await expect(paneView.locator('.pane-tab-bar .pane-tab[title="Git"]')).toHaveCount(1)
    await expect(paneView.locator('.pane-tab-bar')).toContainText('123123')
    await expect(hiddenPanePanel).toHaveCount(1)
    await expect(gitToolCard).toBeVisible()
    await expect(summaryTop).toBeVisible()
    await expect(fileList).toBeVisible()
    await expect(activePanePanel.locator('.git-dashboard-summary-count')).toContainText('4')
    await expect(actionBar).toBeVisible()

    const [panelRect, cardRect, summaryRect, fileListRect, actionBarRect] = await Promise.all([
      readRect(activePanePanel),
      readRect(gitCardShell),
      readRect(summaryTop),
      readRect(fileList),
      readRect(actionBar),
    ])

    expect(Math.abs(panelRect.height - cardRect.height)).toBeLessThanOrEqual(2)
    expect(Math.abs(actionBarRect.top - summaryRect.top)).toBeLessThanOrEqual(20)
    expect(fileListRect.top).toBeGreaterThanOrEqual(summaryRect.bottom - 1)
    expect(actionBarRect.bottom).toBeLessThanOrEqual(cardRect.bottom + 2)

    await expect(paneView).toHaveScreenshot(`git-tool-pane-multitab-${theme}.png`, {
      animations: 'disabled',
      caret: 'hide',
    })
  })
}

test('git full dialog header stays compact on a wide light-theme card', async ({ page }) => {
  await page.setViewportSize({ width: 1100, height: 1420 })

  const state = createMockState()
  state.settings.language = 'zh-CN'
  state.settings.theme = 'light'
  state.columns[0]!.width = 980
  state.columns[0]!.cards[0] = {
    ...state.columns[0]!.cards[0]!,
    title: 'Feature Chat',
    provider: 'codex',
    model: '__git_tool__',
    reasoningEffort: 'medium',
    size: 1180,
  }

  await mockAppApis(page, { state })
  await page.route('**/api/git/status?workspacePath=*', async (route) => {
    await route.fulfill({
      json: {
        workspacePath: 'd:\\Git\\chill-vibe',
        isRepository: true,
        repoRoot: 'd:\\Git\\chill-vibe',
        branch: 'main',
        ahead: 0,
        behind: 0,
        hasConflicts: false,
        clean: false,
        summary: {
          staged: 0,
          unstaged: 2,
          untracked: 2,
          conflicted: 0,
        },
        changes: [
          {
            path: 'src/index.css',
            kind: 'modified',
            stagedStatus: ' ',
            workingTreeStatus: 'M',
            staged: false,
            conflicted: false,
            addedLines: 8,
            removedLines: 1,
            patch: '@@ -3563,6 +3563,7 @@ body,\n+.git-desktop-topbar { display: flex; }',
          },
          {
            path: 'tests/theme-check.spec.ts',
            kind: 'modified',
            stagedStatus: ' ',
            workingTreeStatus: 'M',
            staged: false,
            conflicted: false,
            addedLines: 9,
            removedLines: 0,
            patch: '@@ -1900,0 +1901,9 @@\n+test(\'git tool topbar stays compact on a wide light-theme card\')',
          },
          {
            path: 'notes/ui-audit.md',
            kind: 'untracked',
            stagedStatus: '?',
            workingTreeStatus: '?',
            staged: false,
            conflicted: false,
            addedLines: 1,
            removedLines: 0,
            patch: '@@ -0,0 +1,1 @@\n+Match GitHub Desktop more closely',
          },
          {
            path: 'notes/git-card-followup.md',
            kind: 'untracked',
            stagedStatus: '?',
            workingTreeStatus: '?',
            staged: false,
            conflicted: false,
            addedLines: 1,
            removedLines: 0,
            patch: '@@ -0,0 +1,1 @@\n+Keep the toolbar compact',
          },
        ],
        lastCommit: {
          hash: '18f0f7a1e04f50',
          shortHash: '18f0f7a',
          summary: 'Tighten Git card chrome',
          description: '',
          authorName: 'Alex',
          authoredAt: '2026-04-05T10:00:00.000Z',
        },
      },
    })
  })

  await page.goto(appUrl)

  await page.getByRole('button', { name: '古法 Git' }).click()

  const topbar = page.locator('.structured-preview-header').first()
  const titleEl = topbar.locator('.structured-preview-title').first()
  const actionsEl = topbar.locator('.structured-preview-actions').first()

  await expect(topbar).toBeVisible()

  const [topbarRect, titleRect, actionsRect] = await Promise.all([
    readRect(topbar),
    readRect(titleEl),
    readRect(actionsEl),
  ])

  expect(topbarRect.height, `Expected a compact toolbar, got ${JSON.stringify(topbarRect)}`).toBeLessThan(80)
  expect(Math.abs(titleRect.top - actionsRect.top)).toBeLessThan(16)
  await expectChildToFitWithinParent(topbar, titleEl, 'git full dialog title row')
  await expectChildToFitWithinParent(topbar, actionsEl, 'git full dialog actions')
  await expect(topbar).toHaveScreenshot('git-tool-topbar-wide-light.png', {
    animations: 'disabled',
    caret: 'hide',
  })
})

for (const theme of ['dark', 'light'] as const) {
  test(`git commit failure highlights the failed check - ${theme}`, async ({ page }) => {
    await page.setViewportSize({ width: theme === 'dark' ? 500 : 900, height: 820 })
    const state = createMockState()
    state.settings.theme = theme
    state.settings.language = 'zh-CN'
    const column = state.columns[0]!
    column.width = theme === 'dark' ? 460 : 720
    column.cards = [{ ...column.cards[0]!, messages: [], draft: '', size: 720 }]
    await mockAppApis(page, { state })
    const status = {
      workspacePath: column.workspacePath, isRepository: true, repoRoot: column.workspacePath,
      branch: 'main', ahead: 0, behind: 0, hasConflicts: false, clean: false,
      summary: { staged: 1, unstaged: 0, untracked: 0, conflicted: 0 },
      changes: [{ path: 'engine.js', kind: 'modified', stagedStatus: 'M', workingTreeStatus: ' ', staged: true, conflicted: false }],
    }
    await page.route('**/api/git/status**', route => route.fulfill({ json: status }))
    await page.route('**/api/git/stage', route => route.fulfill({ json: status }))
    const reason = '支面带货也能跟进当拍让出的格子，堵住才抽底 5/10'
    const message = "Error invoking remote method 'desktop:commit-git-changes': Error: "
      + '检查通过 8/8\n'.repeat(50) + reason + '\n反例：左侧有障碍\n移动检查 4/4'
    await page.route('**/api/git/commit', route => route.fulfill({ status: 500, json: { message } }))
    await page.goto(appUrl)
    await page.locator('.chat-empty-tool-button').filter({ hasText: 'Git' }).first().click()
    await page.getByRole('button', { name: '提交新增', exact: true }).click()
    const notice = page.locator('.git-tool-notice.is-error')
    await expect(notice).toBeVisible()
    await expect(notice).not.toContainText('desktop:commit-git-changes', { timeout: 2000 })
    await expect(notice).toContainText('提交失败')
    await page.mouse.move(1, 1)
    await expect(notice).toHaveScreenshot(`git-commit-failure-${theme}.png`)
    expect(await notice.innerText()).toContain(reason)
    expect(await notice.innerText()).not.toContain('检查通过')
    const toggle = notice.locator('summary')
    await toggle.hover()
    await expect(toggle).toHaveCSS('text-decoration-line', 'underline')
    await toggle.focus()
    await toggle.press('Enter')
    expect(await notice.innerText()).toContain('反例：左侧有障碍')
    expect((await notice.boundingBox())!.height).toBeLessThan(350)
    await toggle.click()
    expect(await notice.innerText()).not.toContain('反例')
  })

  test(`git deleted file rows - ${theme}`, async ({ page }) => {
    await page.setViewportSize({ width: 850, height: 850 })
    const state = createMockState()
    state.settings.language = 'zh-CN'
    state.settings.theme = theme
    state.columns[0]!.width = 490
    state.columns[0]!.cards = [{ ...state.columns[0]!.cards[0]!, model: '__git_tool__', size: 720 }]
    await mockAppApis(page, { state })
    const workspacePath = state.columns[0]!.workspacePath
    await page.route('**/api/git/status?workspacePath=*', (route) => route.fulfill({
      json: {
        workspacePath, isRepository: true, repoRoot: workspacePath, branch: 'main',
        ahead: 0, behind: 0, hasConflicts: false, clean: false,
        summary: { staged: 0, unstaged: 3, untracked: 0, conflicted: 0 },
        changes: ['shots/trailer/assets/kenney-ui/Audio/switch_004.ogg', 'shots/trailer/assets/kenney-ui/Audio/switch_005.ogg', 'shots/trailer/README.md'].map((path, i) => ({
          path, kind: i === 2 ? 'modified' : 'deleted', stagedStatus: ' ',
          workingTreeStatus: i === 2 ? 'M' : 'D', staged: false, conflicted: false,
        })),
      },
    }))
    await page.goto(appUrl)
    const list = page.locator('.git-dashboard-file-list')
    await expect(list.locator('del')).toHaveCount(2)
    await expect(list).toHaveScreenshot(`git-deleted-files-${theme}.png`)
  })
}

test('git tool card keeps long zh-CN metadata rows fully visible instead of clipping them', async ({ page }) => {
  await page.setViewportSize({ width: 1100, height: 1065 })

  const state = createMockState()
  state.settings.language = 'zh-CN'
  state.settings.theme = 'dark'
  state.settings.fontScale = 1.35
  state.settings.lineHeightScale = minLineHeightScale
  state.columns[0]!.width = 980
  state.columns[0]!.cards = [
    {
      ...state.columns[0]!.cards[0]!,
      title: '问题2',
      provider: 'codex',
      model: '__git_tool__',
      reasoningEffort: 'medium',
      size: 860,
    },
    {
      ...state.columns[0]!.cards[0]!,
      id: 'card-2',
      title: '问题3',
      provider: 'claude',
      model: 'claude-opus-4-7',
      reasoningEffort: 'medium',
      size: 340,
    },
  ]

  await mockAppApis(page, { state })
  await page.route('**/api/git/status?workspacePath=*', async (route) => {
    await route.fulfill({
      json: {
        workspacePath: 'd:\\Git\\chill-vibe',
        isRepository: true,
        repoRoot: 'd:\\Git\\chill-vibe',
        branch: 'feature/git-tool-card',
        upstream: 'origin/main',
        ahead: 0,
        behind: 0,
        hasConflicts: false,
        clean: false,
        summary: {
          staged: 0,
          unstaged: 20,
          untracked: 5,
          conflicted: 0,
        },
        changes: Array.from({ length: 25 }, (_, index) => ({
          path:
            index === 0
              ? '.codex/skills/chill-vibe-full-regression/agents/openai.yaml'
              : `src/feature/really/long/path/changed-file-${index}.tsx`,
          kind: index < 20 ? 'modified' : 'untracked',
          stagedStatus: index < 20 ? ' ' : '?',
          workingTreeStatus: index < 20 ? 'M' : '?',
          staged: false,
          conflicted: false,
          addedLines: index === 0 ? 3 : index + 1,
          removedLines: index === 0 ? 0 : Math.max(index - 1, 0),
          patch:
            index === 0
              ? '@@ -1,0 +1,3 @@\n+display_name: Chill Vibe Regression\n+short_description: Run the repo workflow.\n+default_prompt: Run the workflow.'
              : `@@ -${index},1 +${index},2 @@\n-export const oldValue${index} = false\n+export const nextValue${index} = true`,
        })),
        lastCommit: {
          hash: 'abc1234def5678',
          shortHash: 'abc1234',
          summary: '优化看板外框',
          description: '',
          authorName: 'Alex',
          authoredAt: '2026-04-05T03:00:00.000Z',
        },
      },
    })
  })

  await page.goto(appUrl)

  await page.getByRole('button', { name: '古法 Git' }).click()

  const fullDialog = page.locator('.structured-preview-dialog.is-git-full')
  const topbar = page.locator('.structured-preview-header').first()
  const titleRow = topbar.locator('.structured-preview-title').first()
  const actionsEl = topbar.locator('.structured-preview-actions').first()
  const listHeader = page.locator('.git-change-list-header').first()
  const listHeaderMeta = listHeader.locator('span').first()
  const fullDialogCard = page.locator('.structured-preview-card').first()

  await expect(fullDialog).toBeVisible()
  await expect(page.locator('.git-change-row')).toHaveCount(25)
  await expect(listHeader).toContainText('25')

  await expectChildToFitWithinParent(topbar, titleRow, 'git full dialog title row')
  await expectChildToFitWithinParent(topbar, actionsEl, 'git actions')
  await expectChildToFitWithinParent(listHeader, listHeaderMeta, 'git change summary row')
  // zh-CN glyph antialiasing differs slightly between local and CI Windows
  // machines (~41px on CI), so allow a small pixel budget for this CJK-heavy card.
  await expect(fullDialogCard).toHaveScreenshot('git-tool-card-long-path-dark.png', {
    animations: 'disabled',
    caret: 'hide',
    maxDiffPixels: 200,
  })

  await page.locator('.git-change-row').first().click({ button: 'right' })
  await page.getByRole('menuitem', { name: '回退改动', exact: true }).click()
  const discardConfirmMenu = page.locator('.git-context-menu')
  await expect(discardConfirmMenu).toHaveScreenshot('git-discard-confirm-dark.png', {
    animations: 'disabled',
    caret: 'hide',
  })
  await discardConfirmMenu.getByRole('button', { name: '取消', exact: true }).click()

  await page.getByRole('button', { name: '关闭', exact: true }).click()
  await page.locator('#app-tab-settings').click()
  await page.locator('#app-panel-settings .theme-toggle').first().locator('.theme-chip').first().click()
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light')
  await page.locator('#app-tab-ambience').click()

  await page.getByRole('button', { name: '古法 Git' }).click()
  await expect(fullDialog).toBeVisible()
  await expect(fullDialogCard).toHaveScreenshot('git-tool-card-long-path-light.png', {
    animations: 'disabled',
    caret: 'hide',
    maxDiffPixels: 200,
  })

  await page.locator('.git-change-row').first().click({ button: 'right' })
  await page.getByRole('menuitem', { name: '回退改动', exact: true }).click()
  await expect(discardConfirmMenu).toHaveScreenshot('git-discard-confirm-light.png', {
    animations: 'disabled',
    caret: 'hide',
  })
})

test('git tool card stacks its commit panel in a narrow column at max font scale', async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 1280 })

  const state = createMockState()
  state.settings.language = 'zh-CN'
  state.settings.theme = 'light'
  state.settings.fontScale = 1.35
  state.columns[0]!.width = 460
  state.columns[0]!.cards[0] = {
    ...state.columns[0]!.cards[0]!,
    title: 'Git 閺€鐟板З',
    provider: 'codex',
    model: '__git_tool__',
    reasoningEffort: 'medium',
  }

  await mockAppApis(page, { state })
  await page.route('**/api/git/status?workspacePath=*', async (route) => {
    await route.fulfill({
      json: {
        workspacePath: 'd:\\Git\\chill-vibe',
        isRepository: true,
        repoRoot: 'd:\\Git\\chill-vibe',
        branch: 'main',
        upstream: 'origin/main',
        ahead: 0,
        behind: 0,
        hasConflicts: false,
        clean: false,
        summary: {
          staged: 0,
          unstaged: 8,
          untracked: 1,
          conflicted: 0,
        },
        changes: [
          {
            path: 'AGENTS.md',
            kind: 'modified',
            stagedStatus: ' ',
            workingTreeStatus: 'M',
            staged: false,
            conflicted: false,
          },
          {
            path: 'package.json',
            kind: 'modified',
            stagedStatus: ' ',
            workingTreeStatus: 'M',
            staged: false,
            conflicted: false,
          },
          {
            path: 'README.md',
            kind: 'modified',
            stagedStatus: ' ',
            workingTreeStatus: 'M',
            staged: false,
            conflicted: false,
          },
        ],
        lastCommit: {
          hash: '4f571b2abcdef0',
          shortHash: '4f571b2',
          summary: '123',
          description: '',
          authorName: 'contributor',
          authoredAt: '2026-04-05T08:35:00+08:00',
        },
      },
    })
  })

  await page.goto(appUrl)

  await page.getByRole('button', { name: '古法 Git' }).click()

  const gitChangeList = page.locator('.git-change-list').first()
  const gitCommitPanel = page.locator('.git-commit-panel').first()

  await expect(page.locator('.git-change-path')).toHaveCount(3)
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light')

  const changeListRect = await readRect(gitChangeList)
  const commitPanelRect = await readRect(gitCommitPanel)

  expect(commitPanelRect.top).toBeGreaterThan(changeListRect.bottom - 1)
})

test('git tool card localizes controls and section labels in zh-CN', async ({ page }) => {
  const state = createMockState()
  state.settings.language = 'zh-CN'
  state.columns[0]!.cards[0] = {
    ...state.columns[0]!.cards[0]!,
    title: 'Git 改动',
    provider: 'codex',
    model: '__git_tool__',
    reasoningEffort: 'medium',
  }

  await mockAppApis(page, { state })
  await page.route('**/api/git/status?workspacePath=*', async (route) => {
    await route.fulfill({
      json: {
        workspacePath: 'd:\\Git\\chill-vibe',
        isRepository: true,
        repoRoot: 'd:\\Git\\chill-vibe',
        branch: 'feature/git-tool-card',
        upstream: 'origin/main',
        ahead: 2,
        behind: 1,
        hasConflicts: false,
        clean: false,
        summary: {
          staged: 1,
          unstaged: 1,
          untracked: 1,
          conflicted: 0,
        },
        changes: [
          {
            path: 'src/App.tsx',
            kind: 'modified',
            stagedStatus: 'M',
            workingTreeStatus: ' ',
            staged: true,
            conflicted: false,
          },
          {
            path: 'src/index.css',
            kind: 'modified',
            stagedStatus: ' ',
            workingTreeStatus: 'M',
            staged: false,
            conflicted: false,
          },
          {
            path: 'notes/todo.md',
            kind: 'untracked',
            stagedStatus: '?',
            workingTreeStatus: '?',
            staged: false,
            conflicted: false,
          },
        ],
        lastCommit: {
          hash: 'abc1234def5678',
          shortHash: 'abc1234',
          summary: '优化看板外框',
          description: '',
          authorName: 'Alex',
          authoredAt: '2026-04-05T03:00:00.000Z',
        },
      },
    })
  })

  await page.goto(appUrl)

  const gitToolCard = page.locator('.git-tool-card').first()

  await expect(gitToolCard).toBeVisible()
  await expect(page.getByRole('button', { name: '分析改动' })).toHaveCount(0)
  await expect(page.getByRole('button', { name: '提交新增' })).toBeVisible()
  await expect(page.getByRole('button', { name: '同步' })).toBeVisible()
  await expect(page.getByRole('button', { name: '古法 Git' })).toBeVisible()

  await page.getByRole('button', { name: '古法 Git' }).click()

  await expect(page.getByRole('button', { name: '刷新' })).toBeVisible()
  await expect(page.getByRole('button', { name: '拉取' })).toBeVisible()
  await expect(page.getByRole('button', { name: '推送' })).toBeVisible()
  await expect(page.getByRole('button', { name: '提交已暂存内容' })).toBeVisible()
  await expect(page.locator('.git-change-list-header')).toContainText('已暂存')
  await expect(page.locator('.git-change-list-header')).toContainText('未暂存')
  await expect(page.locator('.git-change-list-header')).toContainText('未跟踪')
  await expect(page.locator('.git-commit-footer')).toContainText('最近一次提交')
})

test('dragging a tab over another tab shows a drop indicator in both themes', async ({ page }) => {
  const state = createMockState()
  state.columns[0]!.cards = [
    { ...state.columns[0]!.cards[0]!, id: 'card-a', title: 'Card A', size: 280 },
    { ...state.columns[0]!.cards[0]!, id: 'card-b', title: 'Card B', size: 280 },
    { ...state.columns[0]!.cards[0]!, id: 'card-c', title: 'Card C', size: 280 },
  ]
  await mockAppApis(page, { state })
  await page.setViewportSize({ width: 1280, height: 960 })
  await page.goto(appUrl)
  await page.locator('.pane-tab').nth(2).waitFor()

  const sourceTab = page.locator('.pane-tab').first()
  const targetTab = page.locator('.pane-tab').nth(1)

  const settingsTab = page.locator('#app-tab-settings')
  const ambienceTab = page.locator('#app-tab-ambience')
  const lightThemeButton = page.locator('#app-panel-settings .theme-toggle').first().locator('.theme-chip').first()

  const activateTabDrop = async () => {
    const dataTransfer = await page.evaluateHandle(() => {
      const dt = new DataTransfer()
      const payload = JSON.stringify({ type: 'tab', columnId: 'col-1', paneId: 'col-1-pane', tabId: 'card-a' })
      dt.setData('application/x-chill-vibe', payload)
      dt.setData('text/plain', payload)
      return dt
    })

    // 切回主面板后第一帧标签宽度会从 240px 跳到 120px；等宽度连续两次读数一致再取点，否则落在右半边变成 drop-after。
    let lastWidth = -1
    await expect
      .poll(async () => {
        const width = (await targetTab.boundingBox())?.width ?? -2
        const stable = width === lastWidth
        lastWidth = width
        return stable
      }, { intervals: [100, 100, 150] })
      .toBe(true)

    const targetBox = await targetTab.boundingBox()
    if (!targetBox) throw new Error('Expected target tab to be visible')

    const pointer = {
      clientX: targetBox.x + targetBox.width * 0.25,
      clientY: targetBox.y + targetBox.height * 0.25,
      bubbles: true,
      cancelable: true,
    }

    await sourceTab.dispatchEvent('dragstart', { dataTransfer, ...pointer })
    await targetTab.dispatchEvent('dragenter', { dataTransfer, ...pointer })
    await targetTab.dispatchEvent('dragover', { dataTransfer, ...pointer })

    return dataTransfer
  }

  const clearTabDrop = async (dataTransfer: Awaited<ReturnType<typeof activateTabDrop>>) => {
    await targetTab.dispatchEvent('dragleave', { dataTransfer, bubbles: true, cancelable: true })
    await sourceTab.dispatchEvent('dragend', { dataTransfer, bubbles: true, cancelable: true })
  }

  const expectDropIndicator = async () => {
    await expect(targetTab).toHaveClass(/drop-before/)
    await expect
      .poll(async () =>
        targetTab.evaluate((node) => Number(getComputedStyle(node, '::before').opacity)),
      )
      .toBeGreaterThan(0.95)
  }

  // Dark theme (default)
  const darkDt = await activateTabDrop()
  await expectDropIndicator()
  await clearTabDrop(darkDt)

  // Switch to light theme
  await settingsTab.click()
  await lightThemeButton.click()
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light')
  await ambienceTab.click()

  const lightDt = await activateTabDrop()
  await expectDropIndicator()
  await clearTabDrop(lightDt)
})

test('weather tool tabs move across workspaces and inherit the target workspace provider', async ({ page }) => {
  await mockAppApis(page, { state: createCrossWorkspaceWeatherDragState() })
  await page.setViewportSize({ width: 1440, height: 960 })
  await page.goto(appUrl)
  await page.locator('.workspace-column').nth(1).waitFor()

  const sourceColumn = page.locator('.workspace-column').first()
  const targetColumn = page.locator('.workspace-column').nth(1)
  const sourceTab = sourceColumn.locator('.pane-tab[title*="Weather"]')
  const targetTabBar = targetColumn.locator('.pane-tab-bar').first()

  await expect(sourceTab).toBeVisible()
  await expect(targetTabBar).toBeVisible()

  const dataTransfer = await page.evaluateHandle(() => new DataTransfer())
  const tabBox = await sourceTab.boundingBox()
  const targetBox = await targetTabBar.boundingBox()

  if (!tabBox || !targetBox) {
    throw new Error('Expected both source and target tab surfaces to be visible')
  }

  await dataTransfer.evaluate((dt) => {
    const payload = JSON.stringify({ type: 'tab', columnId: 'col-1', paneId: 'col-1-pane', tabId: 'weather-card' })
    dt.setData('application/x-chill-vibe', payload)
    dt.setData('text/plain', payload)
  })

  const sourcePointer = {
    clientX: tabBox.x + tabBox.width / 2,
    clientY: tabBox.y + tabBox.height / 2,
    bubbles: true,
    cancelable: true,
  }
  const targetPointer = {
    clientX: targetBox.x + Math.min(targetBox.width * 0.25, 48),
    clientY: targetBox.y + targetBox.height / 2,
    bubbles: true,
    cancelable: true,
  }

  await sourceTab.dispatchEvent('dragstart', { dataTransfer, ...sourcePointer })
  await targetTabBar.dispatchEvent('dragenter', { dataTransfer, ...targetPointer })
  await targetTabBar.dispatchEvent('dragover', { dataTransfer, ...targetPointer })
  await targetTabBar.dispatchEvent('drop', { dataTransfer, ...targetPointer })

  await expect(sourceColumn.locator('.pane-tab[title*="Weather"]')).toHaveCount(0)
  await expect(targetColumn.locator('.pane-tab[title*="Weather"]')).toHaveCount(1)

  await targetColumn.locator('.pane-tab[title*="Weather"]').click()
  await expect(targetColumn.locator('[data-weather-card]')).toBeVisible()

  await expect
    .poll(async () => {
      const snapshot = await page.evaluate(async () => {
        const response = await fetch('/api/state')
        return response.json()
      })
      const typedState = createPlaywrightState(snapshot as AppState)
      return typedState.columns[1]?.cards?.['weather-card'] ?? null
    })
    .toMatchObject({
      provider: 'claude',
      model: WEATHER_TOOL_MODEL,
    })
})

test('pane-embedded chats keep the title in tab chrome instead of the content header', async ({ page }) => {
  await mockAppApis(page)
  await page.setViewportSize({ width: 1280, height: 800 })
  await page.goto(appUrl)
  await page.locator('.card-shell').first().waitFor()

  const paneTab = page.locator('.pane-tab').first()
  const contentHeader = page.locator('.pane-content .card-header')
  const composerModelSelect = page.locator('.pane-content .composer-input-row .model-select-shell').first()
  const duplicatedTitles = page.locator('.pane-content .card-title')

  await expect(paneTab).toContainText(/Feature Chat|新会话|New Chat/)
  await expect(contentHeader).toHaveCount(0)
  await expect(composerModelSelect).toBeVisible()
  await expect(duplicatedTitles).toHaveCount(0)
})

for (const theme of ['dark', 'light'] as const) {
  test(`composer model picker yields width to the textarea in a narrow card in ${theme} theme`, async ({ page }) => {
    const state = createMockState()
    state.settings.theme = theme

    await mockAppApis(page, { state })
    await page.setViewportSize({ width: 360, height: 800 })
    await page.goto(appUrl)

    const composerRow = page.locator('.pane-tab-panel.is-active .composer-input-row').first()
    const modelShell = composerRow.locator('.composer-model-select')
    const modelButton = modelShell.locator('.model-select')
    const modelLabel = modelButton.locator('.model-select-label')
    const textarea = composerRow.locator('.textarea')

    await expect(composerRow).toBeVisible()
    await expect(modelLabel).toHaveCSS('text-overflow', 'ellipsis')
    await expect
      .poll(async () => {
        const [rowBox, modelBox, textareaBox] = await Promise.all([
          composerRow.boundingBox(),
          modelShell.boundingBox(),
          textarea.boundingBox(),
        ])
        return {
          modelFits: Boolean(rowBox && modelBox && modelBox.width < rowBox.width / 2),
          textareaRemainsUsable: Boolean(textareaBox && textareaBox.width >= 32),
        }
      })
      .toEqual({ modelFits: true, textareaRemainsUsable: true })
  })
}

for (const theme of ['dark', 'light'] as const) {
  test(`long pane tab titles keep the close affordance clear in ${theme} theme`, async ({ page }) => {
    const state = createMockState()
    state.settings.language = 'zh-CN'
    state.settings.theme = theme
    state.columns[0]!.width = 520
    state.columns[0]!.cards[0] = {
      ...state.columns[0]!.cards[0]!,
      title: 'This is an intentionally very long card title used to verify the header still preserves a safe drag zone.',
    }

    await mockAppApis(page, { state })
    await page.setViewportSize({ width: 1280, height: 800 })
    await page.goto(appUrl)

    const paneTab = page.locator('.pane-tab').first()
    const tabLabel = paneTab.locator('.pane-tab-label')
    const tabClose = paneTab.locator('.pane-tab-close')

    await expect(paneTab).toBeVisible()
    await expect(tabLabel).toBeVisible()
    await expect(tabClose).toBeVisible()

    const [tabRect, labelRect, closeRect] = await Promise.all([
      readRect(paneTab),
      readRect(tabLabel),
      readRect(tabClose),
    ])

    expect(labelRect.right).toBeLessThan(closeRect.left + 2)
    expect(closeRect.right).toBeLessThanOrEqual(tabRect.right + 1)

    const safeZoneHit = await page.evaluate(({ x, y }) => {
      const target = document.elementFromPoint(x, y)
      const closeButton = target instanceof Element ? target.closest('.pane-tab-close') : null
      const tab = target instanceof Element ? target.closest('.pane-tab') : null

      return {
        insideTab: Boolean(tab),
        closeClassName: closeButton instanceof HTMLElement ? closeButton.className : '',
      }
    }, {
      x: closeRect.left + closeRect.width / 2,
      y: closeRect.top + closeRect.height / 2,
    })

    expect(safeZoneHit.insideTab).toBeTruthy()
    expect(safeZoneHit.closeClassName).toContain('pane-tab-close')

    await expect(paneTab).toHaveScreenshot(`pane-tab-title-safe-zone-${theme}.png`, {
      animations: 'disabled',
      caret: 'hide',
    })
  })
}

for (const theme of ['dark', 'light'] as const) {
  test(`sticky note panes respect split ratios in ${theme} theme`, async ({ page }) => {
    const state = createMockState()
    state.settings.language = 'en'
    state.settings.theme = theme
    const defaultStickyCard = {
      ...state.columns[0]!.cards[0]!,
      id: 'sticky-default',
      model: STICKYNOTE_TOOL_MODEL,
      stickyNote: 'Line 1\nLine 2\nLine 3\nLine 4',
      messages: [],
    }
    const minimumStickyCard = {
      ...state.columns[0]!.cards[0]!,
      id: 'sticky-minimum',
      model: STICKYNOTE_TOOL_MODEL,
      stickyNote: 'Line 1',
      messages: [],
    }

    configureColumnCardsAndLayout(
      state,
      [defaultStickyCard, minimumStickyCard],
      createSplit(
        'vertical',
        [
          createPane(['sticky-default'], 'sticky-default', 'sticky-pane-top'),
          createPane(['sticky-minimum'], 'sticky-minimum', 'sticky-pane-bottom'),
        ],
        [0.64, 0.36],
        'sticky-split',
      ),
    )

    await mockAppApis(page, { state })
    await page.setViewportSize({ width: 1280, height: 860 })
    await page.goto(appUrl)

    const defaultCard = page.locator('.card-shell').nth(0)
    const minimumCard = page.locator('.card-shell').nth(1)
    const defaultTextarea = page.locator('.sticky-note-textarea').nth(0)
    const minimumTextarea = page.locator('.sticky-note-textarea').nth(1)
    const searchInput = defaultCard.locator('.sticky-note-search-input')
    const historyButton = defaultCard.locator('.sticky-note-history-button')
    const locationButton = defaultCard.locator('.sticky-note-location-button')

    await expect(defaultTextarea).toBeVisible()
    await expect(minimumTextarea).toBeVisible()
    await expect(searchInput).toBeVisible()
    await expect(historyButton).toBeVisible()
    await expect(locationButton).toBeVisible()
    await expect(defaultCard.locator('.sticky-note-discard-button')).toHaveCount(0)
    await expect(page.locator('.composer textarea')).toHaveCount(0)

    const [
      defaultCardRect,
      minimumCardRect,
      defaultTextareaRect,
      minimumTextareaRect,
      defaultLineHeight,
      minimumLineHeight,
    ] = await Promise.all([
      readRect(defaultCard),
      readRect(minimumCard),
      readRect(defaultTextarea),
      readRect(minimumTextarea),
      readComputedValue(defaultTextarea, 'line-height'),
      readComputedValue(minimumTextarea, 'line-height'),
    ])

    const defaultLineHeightPx = Number.parseFloat(defaultLineHeight)
    const minimumLineHeightPx = Number.parseFloat(minimumLineHeight)

    expect(defaultCardRect.height - minimumCardRect.height).toBeGreaterThan(120)
    expect(defaultTextareaRect.height - minimumTextareaRect.height).toBeGreaterThan(120)
    expect(defaultTextareaRect.height / defaultLineHeightPx).toBeGreaterThan(4)
    expect(minimumTextareaRect.height / minimumLineHeightPx).toBeGreaterThan(3)

    await expect(defaultCard).toHaveScreenshot(`sticky-note-pane-top-${theme}.png`, {
      animations: 'disabled',
      caret: 'hide',
    })
    await expect(minimumCard).toHaveScreenshot(`sticky-note-pane-bottom-${theme}.png`, {
      animations: 'disabled',
      caret: 'hide',
    })

    await searchInput.fill('Line 4')
    await expect(defaultCard.locator('.sticky-note-existing-title')).toHaveText('Search results')
    await expect(defaultCard.locator('.sticky-note-existing-entry')).toHaveCount(1)
    await expect(defaultCard.locator('.sticky-note-existing-entry')).toContainText('Line 1')
    await searchInput.fill('')
    await expect(defaultCard.locator('.sticky-note-existing-panel')).toHaveCount(0)

    await historyButton.click()
    await expect(defaultCard.locator('.sticky-note-history-panel')).toContainText('Restore this version')
    await defaultCard.locator('.sticky-note-history-entry strong').evaluateAll((nodes) => {
      for (const node of nodes) node.textContent = '7/27/2026, 10:00:00 AM'
    })
    await expect(defaultCard).toHaveScreenshot(`sticky-note-history-${theme}.png`, {
      animations: 'disabled',
      caret: 'hide',
    })

    await page.setViewportSize({ width: 560, height: 860 })
    await expect(searchInput).toBeVisible()
    await expect(historyButton).toBeVisible()
    await expect(locationButton).toBeVisible()
  })
}

for (const theme of ['dark', 'light'] as const) {
  test(`sticky note images stay lossless and preview cleanly in ${theme} theme`, async ({ page }) => {
    const state = createMockState()
    state.settings.language = 'en'
    state.settings.theme = theme
    const baseCard = state.columns[0]!.cards[0]!
    const stickyCard = {
      ...baseCard,
      id: `sticky-images-${theme}`,
      title: 'Visual references',
      model: STICKYNOTE_TOOL_MODEL,
      stickyNote: 'Keep the original image available for the agent.',
      messages: [],
    }
    const agentCard = {
      ...baseCard,
      id: `sticky-image-agent-${theme}`,
      title: 'Agent handoff',
      draft: '',
      messages: [],
    }
    configureColumnCardsAndLayout(
      state,
      [stickyCard, agentCard],
      createSplit(
        'horizontal',
        [
          createPane([stickyCard.id], stickyCard.id, `sticky-image-pane-${theme}`),
          createPane([agentCard.id], agentCard.id, `sticky-image-agent-pane-${theme}`),
        ],
        [0.5, 0.5],
        `sticky-image-split-${theme}`,
      ),
    )

    await mockAppApis(page, { state })
    let uploadRequests = 0
    await page.route('**/api/attachments', async (route) => {
      if (route.request().method() !== 'POST') {
        await route.fallback()
        return
      }
      uploadRequests += 1
      await route.fulfill({
        status: 201,
        json: {
          id: 'sticky-note-original.gif',
          fileName: 'pasted-image.gif',
          mimeType: 'image/gif',
          sizeBytes: 43,
        },
      })
    })
    await page.route('**/api/attachments/*', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'image/svg+xml',
        body: attachmentPreviewSvg,
      })
    })
    await page.context().grantPermissions(['clipboard-read', 'clipboard-write'], {
      origin: new URL(appUrl).origin,
    })
    await page.setViewportSize({ width: 1280, height: 860 })
    await page.goto(appUrl)

    const stickyShell = page.locator('.card-shell').filter({ has: page.locator('.sticky-note-card') })
    const agentShell = page.locator('.card-shell').filter({ has: page.locator('.composer') })
    const noteTextarea = stickyShell.locator('.sticky-note-textarea')
    await pasteImageIntoTextarea(noteTextarea)

    const imageItem = stickyShell.locator('.sticky-note-image-item')
    const thumbnail = imageItem.locator('.sticky-note-image-thumbnail')
    await expect(imageItem).toHaveCount(1)
    await expect(thumbnail).toBeVisible()
    await expect.poll(() => thumbnail.evaluate((node) => (node as HTMLImageElement).complete)).toBeTruthy()
    const thumbnailRect = await readRect(thumbnail)
    expect(thumbnailRect.width).toBeLessThanOrEqual(98)
    expect(thumbnailRect.height).toBeLessThanOrEqual(74)
    expect(uploadRequests).toBe(1)

    await imageItem.hover()
    await expect(imageItem.locator('.sticky-note-image-copy')).toBeVisible()
    await expect(imageItem.locator('.sticky-note-image-remove')).toBeVisible()
    await expect(stickyShell).toHaveScreenshot(`sticky-note-images-${theme}.png`, {
      animations: 'disabled',
      caret: 'hide',
    })
    await imageItem.locator('.sticky-note-image-copy').click()
    await expect(imageItem.locator('.sticky-note-image-copied')).toHaveText('Copied')

    const clipboardPayload = await imageItem.locator('.sticky-note-image-preview-trigger').evaluate((node) => {
      const dataTransfer = new DataTransfer()
      const event = new Event('copy', { bubbles: true, cancelable: true })
      Object.defineProperty(event, 'clipboardData', {
        configurable: true,
        value: dataTransfer,
      })
      node.dispatchEvent(event)
      return {
        html: dataTransfer.getData('text/html'),
        text: dataTransfer.getData('text/plain'),
      }
    })
    const agentTextarea = agentShell.locator('.composer textarea')
    await agentTextarea.evaluate((node, payload) => {
      const dataTransfer = new DataTransfer()
      dataTransfer.setData('text/html', payload.html)
      dataTransfer.setData('text/plain', payload.text)
      const event = new Event('paste', { bubbles: true, cancelable: true })
      Object.defineProperty(event, 'clipboardData', {
        configurable: true,
        value: dataTransfer,
      })
      node.dispatchEvent(event)
    }, clipboardPayload)
    await expect(agentShell.locator('.composer-attachment-item')).toHaveCount(1)
    await expect(agentShell.locator('.composer-attachment-image')).toHaveAttribute(
      'src',
      '/api/attachments/sticky-note-original.gif',
    )
    expect(uploadRequests).toBe(1)
    await expect(imageItem.locator('.sticky-note-image-copied')).toHaveCount(0, { timeout: 3_000 })

    await imageItem.locator('.sticky-note-image-preview-trigger').click()
    const dialog = page.locator('.sticky-note-image-preview-dialog')
    const dialogImage = dialog.locator('.sticky-note-image-preview-image')
    await expect(dialog).toBeVisible()
    await expect.poll(() => dialogImage.evaluate((node) => (node as HTMLImageElement).complete)).toBeTruthy()
    await expect(dialog.locator('.sticky-note-image-preview-card')).toHaveScreenshot(
      `sticky-note-image-preview-${theme}.png`,
      { animations: 'disabled', caret: 'hide' },
    )
    await page.keyboard.press('Escape')
    await expect(dialog).toHaveCount(0)

    await page.setViewportSize({ width: 560, height: 860 })
    await expect(stickyShell.locator('.sticky-note-image-strip')).toBeVisible()
    await expect(noteTextarea).toBeVisible()
  })
}

for (const theme of ['dark', 'light'] as const) {
  test(`brainstorm card keeps answer controls legible in ${theme} theme`, async ({ page }) => {
    const state = createBrainstormToolState(theme)

    await mockAppApis(page, { state })
    await page.setViewportSize({ width: 1280, height: 920 })
    await page.goto(appUrl)

    const brainstormCard = page.locator('[data-brainstorm-card]').first()

    await expect(brainstormCard).toBeVisible()
    await expect(brainstormCard).toContainText('Brainstorm')
    await expect(brainstormCard).toContainText('Answer count')
    await expect(brainstormCard).toContainText('Delete all')

    await expect(brainstormCard).toHaveScreenshot(`brainstorm-card-${theme}.png`, {
      animations: 'disabled',
      caret: 'hide',
    })
  })

  test(`brainstorm card stays compact in ${theme} narrow layout`, async ({ page }) => {
    const state = createBrainstormToolState(theme)

    await mockAppApis(page, { state })
    await page.setViewportSize({ width: 680, height: 920 })
    await page.goto(appUrl)

    const brainstormCard = page.locator('[data-brainstorm-card]').first()

    await expect(brainstormCard).toBeVisible()
    await expect(brainstormCard).toHaveScreenshot(`brainstorm-card-narrow-${theme}.png`, {
      animations: 'disabled',
      caret: 'hide',
    })
  })

  test(`white noise cards launch without extra content header chrome in ${theme} theme`, async ({ page }) => {
    const state = createTopbarToolLauncherState(theme)
    state.settings.language = 'zh-CN'

    await mockAppApis(page, { state })
    await page.setViewportSize({ width: 1280, height: 800 })
    await page.goto(appUrl)

    await page.getByRole('button', { name: /White Noise|白噪音/ }).click()

    const paneView = page.locator('.pane-view').first()
    const whiteNoiseCard = paneView.locator('.whitenoise-card').first()

    await expect(whiteNoiseCard).toBeVisible()
    await expect(paneView.locator('.card-header')).toHaveCount(0)
    await expect(paneView.locator('.model-select-shell')).toHaveCount(0)

    await expect(paneView).toHaveScreenshot(`whitenoise-card-header-no-title-${theme}.png`, {
      animations: 'disabled',
      caret: 'hide',
    })
  })
}

for (const theme of ['dark', 'light'] as const) {
  test(`file tree rename dialog stays native-free and theme-safe in ${theme} theme`, async ({ page }) => {
    await mockAppApis(page, { state: createFileTreeToolState(theme) })
    await installMockFileTreeApis(page)
    await page.setViewportSize({ width: 1280, height: 800 })
    await page.goto(appUrl)

    const fileTreeCard = page.locator('.file-tree-card').first()
    await expect(fileTreeCard).toBeVisible()

    await fileTreeCard.getByRole('button', { name: /README\.md/ }).click({ button: 'right' })
    await page.getByRole('button', { name: '重命名…' }).click()

    const dialog = page.locator('.file-tree-name-dialog')
    await expect(dialog).toBeVisible()
    await expect(dialog.locator('.file-tree-name-input')).toHaveValue('README.md')
    await expect(dialog).toContainText('只输入名称')

    const renameRequest = page.waitForFunction(() => {
      const calls = (window as typeof window & {
        __fileTreeRenameRequests?: Array<{ relativePath: string; nextName: string }>
      }).__fileTreeRenameRequests

      return calls?.[0] ?? null
    })

    await dialog.locator('.file-tree-name-input').fill('README-renamed.md')

    await expect(dialog).toHaveScreenshot(`file-tree-rename-dialog-${theme}.png`, {
      animations: 'disabled',
      caret: 'hide',
    })

    await dialog.getByRole('button', { name: '重命名' }).click()
    const renameRequestPayload = await (await renameRequest).jsonValue()

    expect(renameRequestPayload).toMatchObject({
      relativePath: 'README.md',
      nextName: 'README-renamed.md',
    })
    await expect(dialog).toHaveCount(0)
  })

  test(`music card matches tool chrome in ${theme} theme`, async ({ page }) => {
    const state = createMusicToolState(theme)

    await mockAppApis(page, { state })
    await installMockMusicApis(page)
    await page.setViewportSize({ width: 1280, height: 900 })
    await page.goto(appUrl)

    const cardShell = page.locator('.card-shell').first()
    const playlistHeader = page.locator('.music-playlist-header').first()

    await expect(cardShell).toBeVisible()
    await expect(playlistHeader).toBeVisible()

    await playlistHeader.click()
    await expect(page.locator('.music-playlist-card.is-expanded')).toBeVisible()

    const trackRow = page.locator('.music-track-row').first()
    await expect(trackRow).toBeVisible()
    await trackRow.click()

    await expect(cardShell.locator('.music-player-bar')).toBeVisible()
    await expect(cardShell).toHaveScreenshot(`music-card-shell-${theme}.png`, {
      animations: 'disabled',
      caret: 'hide',
    })
  })

  test(`split drop target stays above music playlist content in ${theme} theme`, async ({ page }) => {
    const state = createMusicSplitDropState(theme)

    await mockAppApis(page, { state })
    await installMockMusicApis(page)
    await page.setViewportSize({ width: 1440, height: 960 })
    await page.goto(appUrl)

    const sourceTab = page.locator('.workspace-column').first().locator('.pane-tab').first()
    const targetColumn = page.locator('.workspace-column').nth(1)
    const targetPaneContent = targetColumn.locator('.pane-content').first()
    const playlistHeader = targetColumn.locator('.music-playlist-header').first()

    await expect(sourceTab).toBeVisible()
    await expect(targetPaneContent).toBeVisible()
    await expect(playlistHeader).toBeVisible()

    await playlistHeader.click()
    await expect(targetColumn.locator('.music-playlist-card.is-expanded')).toBeVisible()
    await expect(targetColumn.locator('.music-track-row').first()).toBeVisible()

    const dataTransfer = await page.evaluateHandle(() => new DataTransfer())
    const paneBox = await targetPaneContent.boundingBox()

    if (!paneBox) {
      throw new Error('Expected the music pane content to be visible')
    }

    const pointer = {
      clientX: paneBox.x + paneBox.width / 2,
      clientY: paneBox.y + paneBox.height * 0.72,
      bubbles: true,
      cancelable: true,
    }

    await dataTransfer.evaluate((dt) => {
      const payload = JSON.stringify({ type: 'tab', columnId: 'col-1', paneId: 'col-1-pane', tabId: 'card-1' })
      dt.setData('application/x-chill-vibe', payload)
      dt.setData('text/plain', payload)
    })

    await sourceTab.dispatchEvent('dragstart', { dataTransfer, ...pointer })
    await targetPaneContent.dispatchEvent('dragenter', { dataTransfer, ...pointer })
    await targetPaneContent.dispatchEvent('dragover', { dataTransfer, ...pointer })

    await expect(targetPaneContent).toHaveClass(/is-drop-bottom/)
    await expect
      .poll(async () => Number(await targetPaneContent.evaluate((node) => getComputedStyle(node, '::before').opacity)))
      .toBeGreaterThan(0.95)
    await expect
      .poll(() => targetPaneContent.evaluate((node) => getComputedStyle(node, '::before').zIndex))
      .toBe('200')

    await expect(targetPaneContent).toHaveScreenshot(`music-pane-drop-target-${theme}.png`, {
      animations: 'disabled',
      caret: 'hide',
    })

    await targetPaneContent.dispatchEvent('dragleave', { dataTransfer, bubbles: true, cancelable: true })
    await sourceTab.dispatchEvent('dragend', { dataTransfer, bubbles: true, cancelable: true })
  })

  test(`sunny weather card glow stays soft in ${theme} theme`, async ({ page }) => {
    const state = createWeatherMenuState(theme)

    await mockAppApis(page, { state })
    await page.addInitScript(() => {
      const fixedNow = new Date('2026-04-05T12:00:00').valueOf()
      const RealDate = Date

      class FixedDate extends RealDate {
        constructor(...args: ConstructorParameters<DateConstructor>) {
          if (args.length === 0) {
            super(fixedNow)
            return
          }

          super(...args)
        }

        static now() {
          return fixedNow
        }
      }

      window.Date = FixedDate as DateConstructor
      window.electronAPI = {
        ...window.electronAPI,
        fetchWeather: async () => ({
          condition: 'sunny',
          city: 'Shanghai',
          temperature: 24,
          isDay: true,
          fetchedAt: '2026-04-05T04:00:00.000Z',
        }),
      }
    })

    await page.setViewportSize({ width: 1280, height: 800 })
    await page.goto(appUrl)

    const weatherCard = page.locator('[data-weather-card]').first()

    await expect(weatherCard).toBeVisible()
    await expect(weatherCard.locator('.weather-sun-glow')).toBeVisible()
    await weatherCard.evaluate((node) => {
      node.classList.remove('is-morning', 'is-evening', 'is-night')
      node.classList.add('is-noon')
    })
    expect(
      isTransparentColor(await readComputedValue(weatherCard, 'background-color')),
      `weather card background should stay opaque in ${theme} theme`,
    ).toBeFalsy()

    await expect(weatherCard).toHaveScreenshot(`weather-card-sunny-${theme}.png`, {
      animations: 'disabled',
      caret: 'hide',
    })
  })

  test(`empty chat quick tool entries stay centered in ${theme} theme`, async ({ page }) => {
    const state = createTopbarToolLauncherState(theme)
    state.settings.language = 'en'

    await mockAppApis(page, { state })
    await page.setViewportSize({ width: 1280, height: 800 })
    await page.goto(appUrl)

    const paneView = page.locator('.pane-view').first()
    const toolButtons = paneView.locator('.chat-empty-tool-button')

    await expect(page.locator('.app-topbar-tool-button')).toHaveCount(0)
    await expect(toolButtons).toHaveCount(8)
    await expect(toolButtons.nth(0)).toContainText(/Git/)
    await expect(toolButtons.nth(1)).toContainText(/Files/)
    await expect(toolButtons.nth(2)).toContainText(/Sticky Note/)
    // 自动化看板、统计排在便签之后、环境类（天气/音乐/白噪音）之前 —— 顺序本身是断言的一部分，
    // 环境类那三个可以被"已开一个就隐藏其余"整组摘掉，工作类不会。
    await expect(toolButtons.nth(3)).toContainText(/Automation Board/)
    await expect(toolButtons.nth(4)).toContainText(/Stats/)
    await expect(toolButtons.nth(5)).toContainText(/Weather/)
    await expect(toolButtons.nth(6)).toContainText(/Music/)
    await expect(toolButtons.nth(7)).toContainText(/White Noise/)
    await expect(paneView).toHaveScreenshot(`empty-chat-tool-entries-${theme}.png`, {
      animations: 'disabled',
      caret: 'hide',
    })
  })

  test(`empty chat quick tool entries show full zh-CN descriptions in ${theme} theme`, async ({ page }) => {
    const state = createMockState()
    state.settings.theme = theme
    // 看板默认关闭后仍显式打开：它那条中文描述是本用例盯的最长文本。
    state.settings.automationBoardCardEnabled = true

    await mockAppApis(page, { state })
    await page.setViewportSize({ width: 1280, height: 800 })
    await page.goto(appUrl)

    const paneView = page.locator('.pane-view').first()
    const toolButtons = paneView.locator('.chat-empty-tool-button')
    const descriptions = paneView.locator('.chat-empty-tool-description')
    const expectedDescriptions = [
      '查看仓库状态，分析改动并继续同步。',
      '快速浏览和跳转工作区内容。',
      '随手记下想法和待办。',
      // 这条明显比前三条长，正是"中文描述会不会被裁掉/撑破卡片"这条用例要盯的最坏情况。
      '把一批需求排成看板，执行中的自动开跑，跑完让监工接手。',
      // 统计卡 2026-11 转正为常驻卡，排在看板之后。
      '会话与消息的每日热力图，外加上下文用量概览。',
    ]

    await expect(toolButtons).toHaveCount(expectedDescriptions.length)

    for (const [index, expectedDescription] of expectedDescriptions.entries()) {
      const button = toolButtons.nth(index)
      const description = descriptions.nth(index)

      await expect(description).toHaveText(expectedDescription)
      await expectChildToFitWithinParent(button, description, `quick tool description ${index + 1}`)
      await expectTextBlockNotClipped(description, expectedDescription)
    }

    await expect(paneView).toHaveScreenshot(`empty-chat-tool-entries-zh-${theme}.png`, {
      animations: 'disabled',
      caret: 'hide',
    })
  })

  test(`empty chat quick tool entries wrap zh-CN descriptions in a narrow ${theme} theme pane`, async ({
    page,
  }) => {
    const state = createMockState()
    state.settings.theme = theme
    // 同上：窄屏折行的最坏情况就是看板那条最长描述。
    state.settings.automationBoardCardEnabled = true

    await mockAppApis(page, { state })
    await page.setViewportSize({ width: 390, height: 800 })
    await page.goto(appUrl)

    const paneView = page.locator('.pane-view').first()
    const toolButtons = paneView.locator('.chat-empty-tool-button')
    const descriptions = paneView.locator('.chat-empty-tool-description')

    // 工作类五个：Git / 文件 / 便签 / 看板 / 统计（常驻）
    await expect(toolButtons).toHaveCount(5)

    for (const index of [0, 1, 2, 3, 4]) {
      const button = toolButtons.nth(index)
      const description = descriptions.nth(index)

      await expect(description).toBeVisible()
      await expectChildToFitWithinParent(button, description, `narrow quick tool description ${index + 1}`)
      await expectTextBlockNotClipped(description, `narrow quick tool description ${index + 1}`)
    }

    await expect(paneView).toHaveScreenshot(`empty-chat-tool-entries-zh-narrow-${theme}.png`, {
      animations: 'disabled',
      caret: 'hide',
    })
  })

  test(`empty chat quick tool entries stay inside horizontally split panes in ${theme} theme`, async ({ page }) => {
    const state = createSplitQuickToolLauncherState(theme)

    await mockAppApis(page, { state })
    await page.setViewportSize({ width: 940, height: 720 })
    await page.goto(appUrl)

    const panes = page.locator('.pane-view')
    const leftPane = panes.nth(0)
    const rightPane = panes.nth(1)
    const leftGrid = leftPane.locator('.chat-empty-tool-grid')
    const rightGrid = rightPane.locator('.chat-empty-tool-grid')

    await expect(panes).toHaveCount(2)
    await expect(leftGrid).toBeVisible()
    await expect(rightGrid).toBeVisible()

    const [leftPaneRect, rightPaneRect, leftGridRect, rightGridRect] = await Promise.all([
      readRect(leftPane),
      readRect(rightPane),
      readRect(leftGrid),
      readRect(rightGrid),
    ])

    expect(leftGridRect.left).toBeGreaterThanOrEqual(leftPaneRect.left - 1)
    expect(leftGridRect.right).toBeLessThanOrEqual(leftPaneRect.right + 1)
    expect(rightGridRect.left).toBeGreaterThanOrEqual(rightPaneRect.left - 1)
    expect(rightGridRect.right).toBeLessThanOrEqual(rightPaneRect.right + 1)
    expect(leftGridRect.right).toBeLessThanOrEqual(rightPaneRect.left + 1)
  })

  test(`pane split drop hint clears itself when drag termination is missed in ${theme} theme`, async ({ page }) => {
    const state = createSplitQuickToolLauncherState(theme)

    await mockAppApis(page, { state })
    await page.setViewportSize({ width: 940, height: 720 })
    await page.goto(appUrl)

    const targetPaneContent = page.locator('.pane-view').nth(1).locator('.pane-content')
    await expect(targetPaneContent).toBeVisible()

    await targetPaneContent.evaluate((node) => {
      const rect = node.getBoundingClientRect()
      const dataTransfer = new DataTransfer()
      dataTransfer.setData(
        'application/x-chill-vibe',
        JSON.stringify({
          type: 'tab',
          columnId: 'col-1',
          paneId: 'left-empty-pane',
          tabId: 'left-empty-chat',
        }),
      )
      node.dispatchEvent(
        new DragEvent('dragover', {
          bubbles: true,
          cancelable: true,
          clientX: rect.left + rect.width * 0.82,
          clientY: rect.top + rect.height * 0.5,
          dataTransfer,
        }),
      )
    })

    await expect(targetPaneContent).toHaveClass(/is-drop-right/)
    await page.waitForTimeout(1600)
    await expect(targetPaneContent).not.toHaveClass(/is-drop-/)
  })

  test(`empty chat quick tool entries hide ambience launchers when one is already open in ${theme} theme`, async ({ page }) => {
    const state = createTopbarToolLauncherState(theme, WEATHER_TOOL_MODEL)
    state.settings.language = 'en'

    await mockAppApis(page, { state })
    await page.setViewportSize({ width: 1280, height: 800 })
    await page.goto(appUrl)

    const paneView = page.locator('.pane-view').first()
    const toolButtons = paneView.locator('.chat-empty-tool-button')

    await expect(toolButtons).toHaveCount(5)
    await expect(toolButtons.nth(0)).toContainText(/Git/)
    await expect(toolButtons.nth(1)).toContainText(/Files/)
    await expect(toolButtons.nth(2)).toContainText(/Sticky Note/)
    // 这条用例盯的是"开了一个环境类就把环境类整组藏掉"。自动化看板、统计是工作类，必须留着 ——
    // 它们出现在这里恰好证明隐藏规则认的是类别而不是"除前三个以外全砍"。
    await expect(toolButtons.nth(3)).toContainText(/Automation Board/)
    await expect(toolButtons.nth(4)).toContainText(/Stats/)
    await expect(toolButtons.filter({ hasText: /Weather/ })).toHaveCount(0)
    await expect(toolButtons.filter({ hasText: /Music/ })).toHaveCount(0)
    await expect(toolButtons.filter({ hasText: /White Noise/ })).toHaveCount(0)
  })
}

// 顶栏上收起的项目 chip 也要能报状态：橙色呼吸=在跑，蓝点=有新结果。
// 见 docs/specs/workspace-column-dock。
const createDockedColumnStatusState = (theme: 'dark' | 'light'): AppState => {
  const state = createMockState()
  state.settings.theme = theme

  const dockedColumn = (id: string, name: string, cardPatch: Record<string, unknown>) => ({
    id,
    title: name,
    provider: 'codex' as const,
    workspacePath: `d:\\Git\\${name}`,
    model: 'gpt-5.5',
    docked: true as const,
    cards: [
      {
        id: `${id}-card`,
        title: `${name} chat`,
        status: 'idle' as const,
        size: 560,
        provider: 'codex' as const,
        model: 'gpt-5.5',
        reasoningEffort: 'medium',
        draft: '',
        messages: [],
        ...cardPatch,
      },
    ],
  })

  state.columns = [
    state.columns[0]!,
    dockedColumn('col-running', 'AniBazaar', { status: 'streaming' }),
    dockedColumn('col-new', 'client', { unread: true }),
    dockedColumn('col-quiet', 'quiet', {}),
  ] as AppState['columns']

  return state
}

for (const theme of ['dark', 'light'] as const) {
  test(`docked unread preview keeps the project closed until a result is chosen (${theme})`, async ({ page }) => {
    const state = createDockedColumnStatusState(theme)
    const column = state.columns[2]!
    const base = column.cards[0]!
    const result = (id: string, title: string, content: string) => ({
      ...base, id, title,
      messages: [{ id: `msg-${id}`, role: 'assistant' as const, content, createdAt: new Date().toISOString() }],
    })
    const cards = [
      { ...base, id: 'original', title: '原标签', unread: false },
      result('contrast', '检查侧栏配色', '已检查。\n浅色通过，深色有 2 处对比度不足。\n\n已解决'),
      { ...result('hidden', '隐藏的远程会话', '不应出现在预览'), remoteDispatched: true },
      result('icons', '核对图标尺寸', '已检查 24 个图标，尺寸一致。'),
    ]
    column.cards = Object.fromEntries(cards.map(card => [card.id, card]))
    column.layout = createPane(cards.map(card => card.id), 'original', 'result-pane')
    await page.addInitScript(() => localStorage.setItem('chill-vibe:hidden-remote-tab-columns', '["col-new"]'))
    await mockAppApis(page, { state })
    await page.setViewportSize({ width: 960, height: 720 })
    await page.goto(appUrl)
    const chip = page.locator('.app-topbar-docked-column[data-column-id="col-new"]')
    const preview = page.locator('.docked-result-menu')
    const items = preview.getByRole('menuitem')
    await chip.hover()
    await expect(preview).toBeVisible({ timeout: 3000 })
    await expect(items).toHaveCount(2)
    await expect(items.first()).toHaveText('检查侧栏配色浅色通过，深色有 2 处对比度不足。')
    await expect(page.locator('.workspace-column')).toHaveCount(1)
    await items.first().hover()
    await expect(preview).toHaveScreenshot(`docked-result-preview-${theme}.png`, { animations: 'disabled' })
    await page.keyboard.press('Escape')
    await expect(preview).toHaveCount(0)
    await expect(chip.locator('.app-topbar-docked-column-dot')).toBeVisible()
    if (theme === 'light') await page.locator('#app-tab-settings').click()
    await chip.focus()
    await expect(items).toHaveCount(2)
    await chip.press('ArrowDown')
    await expect(items.first()).toBeFocused()
    await page.keyboard.press('ArrowDown')
    await expect(items.last()).toBeFocused()
    if (theme === 'dark') await page.keyboard.press('Enter')
    else await items.last().click()
    await expect(preview).toHaveCount(0)
    await expect(chip).toHaveCount(0)
    await expect(page.locator('#app-tab-ambience')).toHaveAttribute('aria-selected', 'true')
    await expect(page.locator('.pane-tab-panel.is-active[data-pane-tab-panel-id="icons"]')).toBeVisible()
    await expect(page.locator('[data-pane-tab-id="contrast"] .is-unread')).toBeVisible()
  })

  test(`docked column chips show running and new-result state (${theme})`, async ({ page }) => {
    await mockAppApis(page, { state: createDockedColumnStatusState(theme) })
    await page.goto(appUrl)

    const chips = page.locator('.app-topbar-docked-column')
    await expect(chips).toHaveCount(3)

    // 呼吸动画在快照里必须冻结，否则每次采样的边框亮度都不同 —— 这正是
    // `animations: 'disabled'` 的用途；有限次数的动画会直接跳到结束状态。
    await expect(chips.first()).toHaveClass(/is-running/)
    await expect(page.locator('.app-topbar-docked-column-dot')).toHaveCount(1)

    const strip = page.locator('.app-tab-list')
    await expect(strip).toHaveScreenshot(`docked-column-status-${theme}.png`, {
      animations: 'disabled',
    })
  })
}

test('composer shows a file drop target frame and inserts dropped paths in both themes', async ({ page }) => {
  await mockAppApis(page, { state: createOverflowStructuredState() })
  await page.goto(appUrl)
  await page.locator('.card-shell').first().waitFor()
  // The row animates border-color over 140ms; a computed read in the same frame
  // as the class flip still returns the transition's start value.
  await page.addStyleTag({ content: '.composer-input-row { transition: none !important; }' })

  const inputRow = page.locator('.composer-input-row').first()
  const textarea = inputRow.locator('textarea.textarea').first()

  for (const theme of ['dark', 'light'] as const) {
    await page.evaluate((nextTheme) => {
      document.documentElement.setAttribute('data-theme', nextTheme)
    }, theme)
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme)

    const restBorder = await readComputedValue(inputRow, 'border-top-color')
    const restStyle = await readComputedValue(inputRow, 'border-top-style')
    expect(restStyle).toBe('solid')

    await inputRow.evaluate((node) => {
      const transfer = new DataTransfer()
      transfer.items.add(new File(['x'], 'notes.txt', { type: 'text/plain' }))
      node.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: transfer }))
    })
    await expect(inputRow).toHaveClass(/is-file-drop-target/)
    expect(await readComputedValue(inputRow, 'border-top-style')).toBe('dashed')
    expect(await readComputedValue(inputRow, 'border-top-color')).not.toBe(restBorder)
    await expect(inputRow).toHaveScreenshot(`composer-file-drop-target-${theme}.png`, {
      animations: 'disabled',
    })

    await inputRow.evaluate((node) => {
      const transfer = new DataTransfer()
      transfer.items.add(new File(['x'], 'notes.txt', { type: 'text/plain' }))
      node.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: transfer }))
    })
    await expect(inputRow).not.toHaveClass(/is-file-drop-target/)
    expect(await readComputedValue(inputRow, 'border-top-style')).toBe('solid')
    // Browser mode has no preload path bridge, so the drop is swallowed without
    // navigating away and without inserting text.
    await expect(page.locator('.card-shell').first()).toBeVisible()
    await expect(textarea).toHaveValue('')
  }
})


for (const theme of ['dark', 'light'] as const) {
  for (const width of [1280, 390]) {
    test(`current model picker excludes retired Codex models in ${theme} at ${width}px`, async ({ page }) => {
      const state = createMockState()
      state.settings.theme = theme
      state.settings.requestModels.codex = 'gpt-6.2-sol'
      state.columns[0]!.model = 'gpt-6.2-sol'
      state.columns[0]!.cards[0]!.model = 'gpt-6.2-sol'
      await mockAppApis(page, { state })
      await page.setViewportSize({ width, height: 920 })
      await page.goto(appUrl)

      const modelSelect = page.locator('.pane-tab-panel.is-active .composer-input-row .model-select').first()
      await expect(modelSelect).toHaveText('GPT-6.2 Sol')
      await modelSelect.click()
      const menu = page.locator('.model-dropdown-menu').first()
      await expect(menu).toBeVisible()
      for (const label of ['GPT-6 Sol', 'GPT-5.6 Sol', 'GPT-5.6 Terra', 'GPT-5.6 Luna', 'GPT-5.5', 'GPT-6.2 Astra', 'Opus 5.5', 'Sonnet 5.5']) {
        await expect(menu.getByRole('option', { name: label, exact: true })).toHaveCount(0)
      }
      for (const label of ['GPT-6.2 Sol', 'GPT-6.3 Astra', 'GPT-6 Luna', 'Fable 5.2', 'Opus 5.6', 'Sonnet 5.6', 'Haiku 5.5', 'Gemini 4 Carbon', 'Gemini 4 Hydrogen', 'Gemini 4 Argon', 'Gemini 4 Neon', 'Gemini 3 Flash', 'Gemini 3.8 Flash', 'Gemini 3.1 Flash Lite']) {
        await expect(menu.getByRole('option', { name: label, exact: true })).toHaveCount(1)
      }
      await expect(menu.getByRole('option', { name: 'Haiku 4.5', exact: true })).toHaveCount(0)
      await expect(menu.getByRole('option', { name: 'GPT-6.2 Sol', exact: true })).toHaveAttribute('aria-selected', 'true')
      await expect(menu).toHaveScreenshot(`current-model-picker-${theme}-${width}.png`, {
        animations: 'disabled',
        caret: 'hide',
      })
      await menu.getByRole('option', { name: 'GPT-6 Luna', exact: true }).click()
      await expect(modelSelect).toHaveText('GPT-6 Luna')
    })
  }
}

// 对方经派发链接开的会话：tab 上的人像徽章 + 关闭前确认。
// 2026-12-01 用户把对方开的会话当成自己的关掉了，对方那边就此用不了。
for (const theme of ['dark', 'light'] as const) {
  test(`remote dispatched session tab and close confirm in ${theme}`, async ({ page }) => {
    const state = createMockState()
    state.settings.theme = theme
    state.settings.language = 'zh-CN'
    const own = state.columns[0]!.cards[0]!
    own.title = '我自己开的会话'
    state.columns[0]!.cards.push({
      ...own,
      id: 'card-remote',
      title: '首页轮播图改成三张',
      remoteDispatched: true,
    })
    await mockAppApis(page, { state })
    await page.setViewportSize({ width: 900, height: 720 })
    await page.goto(appUrl)

    const remoteTab = page.locator('.pane-tab.is-remote-dispatched')
    await expect(remoteTab).toHaveCount(1)
    await expect(remoteTab).toHaveAttribute('title', '首页轮播图改成三张 · 对方通过派发链接开的会话')
    await expect(remoteTab.locator('.pane-tab-icon--remote')).toBeVisible()
    await expect(page.locator('.pane-tab .pane-tab-icon--remote')).toHaveCount(1)
    await expect(page.locator('.pane-tab-strip').first()).toHaveScreenshot(`remote-dispatched-tab-${theme}.png`, {
      animations: 'disabled',
    })

    // 关它要先问；取消 = 什么都没动。
    await remoteTab.hover()
    await remoteTab.locator('.pane-tab-close').click()
    const dialog = page.locator('.close-remote-session-dialog')
    await expect(dialog.getByRole('heading', { name: '关闭对方开的会话？' })).toBeVisible()
    await expect(dialog).toHaveScreenshot(`close-remote-session-dialog-${theme}.png`, { animations: 'disabled' })
    await dialog.locator('.settings-actions').getByRole('button', { name: '取消' }).click()
    await expect(dialog).toHaveCount(0)
    await expect(remoteTab).toHaveCount(1)

    await remoteTab.hover()
    await remoteTab.locator('.pane-tab-close').click()
    await dialog.getByRole('button', { name: '关闭会话' }).click()
    await expect(dialog).toHaveCount(0)
    await expect(remoteTab).toHaveCount(0)

    // 自己开的会话照旧直接关，不多问一句。
    const ownTab = page.locator('.pane-tab', { hasText: '我自己开的会话' })
    await ownTab.hover()
    await ownTab.locator('.pane-tab-close').click()
    await expect(dialog).toHaveCount(0)
    await expect(ownTab).toHaveCount(0)
  })
}

for (const theme of ['dark', 'light'] as const) {
  test(`rename tab from its context menu in ${theme}`, async ({ page }) => {
    const state = createMockState()
    state.settings.theme = theme
    state.columns[0]!.cards[0]!.title = '首页改版'
    await mockAppApis(page, { state })
    await page.setViewportSize({ width: 1280, height: 720 })
    await page.goto(appUrl)
    const tab = page.locator('.pane-tab').first()
    await tab.click({ button: 'right' })
    const menu = page.locator('.pane-tab-context-menu')
    const rename = menu.getByRole('button', { name: '重命名标签页' })
    await rename.hover()
    await expect(menu).toHaveScreenshot(`tab-rename-menu-${theme}.png`)
    if (process.env.TAB_RENAME_SHOTS) {
      const box = (await tab.boundingBox())!
      await page.screenshot({
        path: `${process.env.TAB_RENAME_SHOTS}/rename-${theme}.png`,
        clip: { x: 0, y: box.y - 44, width: 380, height: 360 },
      })
    }
    await rename.click()
    const input = menu.getByRole('textbox', { name: '重命名标签页' })
    await expect(input).toBeFocused()
    await expect(menu).toHaveScreenshot(`tab-rename-input-${theme}.png`)
    await input.fill('首页交互验收')
    await input.press('Enter')
    await expect(tab).toContainText('首页交互验收')

    await page.setViewportSize({ width: 420, height: 480 })
    await tab.evaluate((node) => node.dispatchEvent(new MouseEvent('contextmenu', {
      bubbles: true, cancelable: true, clientX: window.innerWidth - 1, button: 2,
    })))
    await expect(menu).toBeInViewport({ ratio: 1 })
    await rename.click()
    await expect(input).toBeInViewport({ ratio: 1 })
    await input.press('Escape')
    await expect(tab).toContainText('首页交互验收')
  })
}

// 项目栏头「收起/展开对方开的会话」：收起隐藏远程 tab 与全远程分栏，再点释放，双主题截图。
for (const theme of ['dark', 'light'] as const) {
  test(`remote tabs collapse toggle in column header in ${theme}`, async ({ page }) => {
    const state = createMockState()
    state.settings.theme = theme
    state.settings.language = 'zh-CN'
    const own = state.columns[0]!.cards[0]!
    const ownCard = {
      ...own,
      id: own.id,
      title: '我自己开的会话',
      messages: [],
    }
    const remote1 = {
      ...own,
      id: 'card-remote-1',
      title: '首页轮播图改成三张',
      remoteDispatched: true,
      messages: [],
    }
    const remote2 = {
      ...own,
      id: 'card-remote-2',
      title: '修复支付回调',
      remoteDispatched: true,
      messages: [],
    }
    state.columns[0] = {
      ...state.columns[0]!,
      cards: {
        [ownCard.id]: ownCard,
        [remote1.id]: remote1,
        [remote2.id]: remote2,
      },
      layout: createSplit(
        'horizontal',
        [
          createPane([ownCard.id, remote1.id], remote1.id, 'pane-mixed'),
          createPane([remote2.id], remote2.id, 'pane-remote-only'),
        ],
        [0.58, 0.42],
        'split-remote-collapse',
      ),
    } as AppState['columns'][number]
    state.columns = [state.columns[0]!]

    await mockAppApis(page, { state })
    await page.setViewportSize({ width: 960, height: 680 })
    await page.goto(appUrl)

    const column = page.locator('.workspace-column').first()
    const toggle = column.locator('.column-remote-tabs-toggle')
    await expect(toggle).toBeVisible()
    await expect(toggle).toHaveAttribute('aria-pressed', 'false')
    await expect(toggle.locator('.column-remote-tabs-count')).toHaveCount(0)
    await expect(column.locator('.pane-tab.is-remote-dispatched')).toHaveCount(2)
    await expect(column.locator('[data-remote-collapsed="true"]')).toHaveCount(0)

    await expect(column).toHaveScreenshot(`remote-tabs-header-expanded-${theme}.png`, {
      animations: 'disabled',
      maxDiffPixels: 200,
    })

    // 点收起：选中的远程 tab 自动退回同分栏自己的卡，远程 tab 隐藏，全远程分栏整块收起。
    await toggle.click()
    await expect(toggle).toHaveAttribute('aria-pressed', 'true')
    await expect(toggle.locator('.column-remote-tabs-count')).toHaveText('2')
    await expect(column.locator('[data-remote-collapsed="true"]')).toHaveCount(1)
    await expect(column.locator('[data-remote-collapsed="true"]')).toBeHidden()
    const visibleTabs = column.locator('.split-child:not([data-remote-collapsed="true"]) .pane-tab')
    await expect(visibleTabs).toHaveCount(1)
    await expect(visibleTabs.first()).toContainText('我自己开的会话')
    await expect(visibleTabs.first()).toHaveClass(/is-active/)

    // 藏掉右侧全远程分栏后，左侧可见分栏必须铺满整列，不能残留空槽（flex-grow < 1 坑）。
    const [columnBox, remainingPaneBox] = await Promise.all([
      column.boundingBox(),
      column.locator('.split-child:not([data-remote-collapsed="true"])').first().boundingBox(),
    ])
    expect(columnBox).not.toBeNull()
    expect(remainingPaneBox).not.toBeNull()
    expect(remainingPaneBox!.width).toBeGreaterThan(columnBox!.width - 12)

    // 右键自己的唯一可见 tab：不应把已收起的对方会话算进「关闭其他/右侧」。
    await visibleTabs.first().click({ button: 'right' })
    const tabMenu = page.locator('.pane-tab-context-menu')
    await expect(tabMenu).toBeVisible()
    await expect(tabMenu.getByRole('button', { name: '关闭其他', exact: true })).toBeDisabled()
    await expect(tabMenu.getByRole('button', { name: '关闭右侧', exact: true })).toBeDisabled()
    await page.keyboard.press('Escape')

    await expect(column).toHaveScreenshot(`remote-tabs-header-collapsed-${theme}.png`, {
      animations: 'disabled',
      maxDiffPixels: 200,
    })

    // 刷新后仍记住本列已收起。
    await page.reload()
    await expect(toggle).toHaveAttribute('aria-pressed', 'true')
    await expect(toggle.locator('.column-remote-tabs-count')).toHaveText('2')
    await expect(column.locator('[data-remote-collapsed="true"]')).toBeHidden()

    // 再点一下：全部释放回来。
    await toggle.click()
    await expect(toggle).toHaveAttribute('aria-pressed', 'false')
    await expect(toggle.locator('.column-remote-tabs-count')).toHaveCount(0)
    await expect(column.locator('[data-remote-collapsed="true"]')).toHaveCount(0)
    await expect(column.locator('.pane-tab.is-remote-dispatched')).toHaveCount(2)
  })
}

// 局域网远程派发（docs/specs/lan-remote-dispatch）：监工弹窗右侧的派发区，两套主题各一张。
for (const theme of ['dark', 'light'] as const) {
  test(`remote dispatch section in ${theme}`, async ({ page }) => {
    const state = createMockState()
    state.settings.theme = theme
    state.settings.language = 'zh-CN'
    await mockAppApis(page, { state })
    await page.addInitScript(() => {
      const qrDataUrl =
        'data:image/svg+xml;utf8,' +
        encodeURIComponent(
          '<svg xmlns="http://www.w3.org/2000/svg" width="220" height="220"><rect width="220" height="220" fill="#fff"/><rect x="20" y="20" width="60" height="60"/><rect x="140" y="20" width="60" height="60"/><rect x="20" y="140" width="60" height="60"/></svg>',
        )
      type Link = {
        id: string
        columnId: string
        projectName: string
        url: string
        access: 'own' | 'project'
        createdAt: number
        cardCount: number
        clientCount: number
        usageTokens: number
        lastActiveAt: number | null
        lanFallback: boolean
      }
      const links: Link[] = []

      window.electronAPI = {
        ...window.electronAPI,
        startRemoteMonitor: async () => ({
          url: 'http://192.168.1.20:8791/?token=0123456789abcdef0123456789abcdef',
          port: 8791,
          token: '0123456789abcdef0123456789abcdef',
          lanFallback: false,
          qrDataUrl,
        }),
        stopRemoteMonitor: async () => undefined,
        fetchRemoteMonitorStatus: async () => ({ running: true, port: 8791, clientCount: 0 }),
        createRemoteDispatchLink: async (request: unknown) => {
          const { columnId } = request as { columnId: string }
          const link: Link = {
            id: `link-${links.length + 1}`,
            columnId,
            projectName: 'shop-web',
            url: 'http://192.168.1.20:8791/p/shop-web?token=fedcba9876543210fedcba9876543210',
            access: 'own',
            createdAt: 1,
            cardCount: 2,
            clientCount: 1,
            // 对方用量（A5）：3 分半之前还在用，累计 12345 token。
            usageTokens: 12345,
            lastActiveAt: Date.now() - 210_000,
            lanFallback: false,
          }
          links.push(link)
          return link
        },
        revokeRemoteDispatchLink: async (id: string) => {
          const index = links.findIndex((link) => link.id === id)
          if (index >= 0) {
            links.splice(index, 1)
          }
          return index >= 0
        },
        setRemoteDispatchLinkAccess: async (request: unknown) => {
          const { id, access } = request as { id: string; access: 'own' | 'project' }
          const link = links.find((entry) => entry.id === id)
          if (link) {
            link.access = access
          }
          return link ?? null
        },
        listRemoteDispatchLinks: async () => links.map((link) => ({ ...link })),
      }
    })
    await page.setViewportSize({ width: 1280, height: 900 })
    await page.goto(appUrl)

    await page.locator('.app-topbar-remote-monitor').click()
    const dialog = page.locator('.remote-monitor-dialog')
    const section = dialog.locator('.remote-dispatch-section')
    await expect(section.getByText('还没有派发链接。')).toBeVisible()

    await section.getByRole('button', { name: '生成链接' }).click()
    const allowProject = section.getByRole('checkbox', { name: '允许对方查看和操作我在这个项目里的会话' })
    await expect(allowProject).not.toBeChecked()
    await allowProject.check()
    await expect(allowProject).toBeChecked()
    await expect(page.locator('.app-topbar-remote-monitor')).toHaveClass(/is-active/)
    await expect(section.locator('.remote-dispatch-link-usage')).toHaveText('累计用量 12.3k token · 3 分钟前活跃')

    // 整个弹窗一屏放得下，不需要滚动才能看全。
    const body = dialog.locator('.remote-monitor-body')
    expect(await body.evaluate((element) => element.scrollHeight <= element.clientHeight + 1)).toBe(true)
    await expect(dialog).toHaveScreenshot(`remote-dispatch-dialog-${theme}.png`, { animations: 'disabled' })

    await section.getByRole('button', { name: '作废链接' }).click()
    await expect(section.getByText('还没有派发链接。')).toBeVisible()
  })
}

// 派发链接建会话：卡 id 是服务端先生成并登记归属的，渲染端必须原样用它建卡并立刻落盘
//（远程页面的快照读的是落盘态）。id 对不上 = 对方建的会话自己看不见。
test('remote add-tab command creates the session under the server-assigned card id', async ({ page }) => {
  const state = createMockState()
  await mockAppApis(page, { state })
  const savedCardIds: string[][] = []
  await page.route('**/api/state', async (route) => {
    if (route.request().method() === 'PUT' || route.request().method() === 'POST') {
      const body = route.request().postDataJSON() as AppState | { state?: AppState }
      const saved = 'columns' in body ? body : body.state
      savedCardIds.push((saved?.columns ?? []).flatMap((column) => Object.keys(column.cards)))
    }
    await route.fallback()
  })
  await page.goto(appUrl)
  const columnId = state.columns[0]!.id
  const tabs = page.locator('.workspace-column').first().locator('.pane-tab')
  await expect(tabs.first()).toBeVisible()
  const before = await tabs.count()

  await page.evaluate(
    (detail) => window.dispatchEvent(new CustomEvent('chill-vibe:remote-command', { detail })),
    { type: 'add-tab', columnId, cardId: 'dispatch-card-1' },
  )

  await expect(tabs).toHaveCount(before + 1)
  await expect.poll(() => savedCardIds.some((ids) => ids.includes('dispatch-card-1'))).toBe(true)
})

// 窄卡片里的 markdown 表格：长路径列会把「按最小内容宽度分配」的短中文列挤成单字竖排。
// 断言每列至少约 4 个汉字宽（4em 下的 56px 门槛），防止一列被压成一条竖线。
test('markdown table keeps every column wide enough to read in narrow cards', async ({ page }) => {
  const state = createMockState()
  state.settings.fontScale = 1
  const now = '2026-12-07T10:00:00.000Z'
  const tableMarkdown = [
    '| 位置 | 原文 | 判断 |',
    '| --- | --- | --- |',
    '| D:\\Git\\other-repo\\.claude\\skills\\level-ideas\\SKILL.md:30 | 整机并发不超过 8 路 | 需要改 |',
    '| D:\\Git\\other-repo\\.claude\\skills\\balance-audit\\references\\guide.md:54 | 一次最多 8 路，一路 1.5 G，开 24 路把 64 G 吃光过 | 数值不同 |',
    '| D:\\Git\\other-repo\\.claude\\skills\\level-ideas\\SKILL.md 等多份 | 整机并发不超过 8 路 | 待定 |',
  ].join('\n')

  state.columns[0]!.cards[0]!.messages = [
    {
      id: 'table-probe-1',
      role: 'assistant',
      content:
        '要不要也改：项目级技能文件里还有几处写着 8 路，都是各自的并发上限，属于要单独判断的数值，不擅自推广：\n\n' +
        tableMarkdown,
      createdAt: now,
    },
  ]

  await mockAppApis(page, { state })
  await page.setViewportSize({ width: 440, height: 900 })
  await page.goto(appUrl)

  const table = page.locator('.message-content table').first()
  await expect(table).toBeVisible()
  const columnWidths = await table.evaluate((element) => {
    const firstRow = element.querySelector('tr')
    return firstRow
      ? [...firstRow.children].map((cell) => cell.getBoundingClientRect().width)
      : []
  })
  expect(columnWidths.length).toBe(3)
  for (const width of columnWidths) {
    expect(width).toBeGreaterThanOrEqual(56)
  }
  await expect(table).toHaveScreenshot('chat-markdown-table-columns.png', { animations: 'disabled' })
})

for (const theme of ['light', 'dark'] as const) {
  test(`Astra WAV attachment in ${theme}`, async ({ page }) => {
    const state = createRunDurationSummaryState(theme)
    const card = state.columns[0]!.cards[0]!
    card.provider = 'codex'
    card.model = 'gpt-6.3-astra'
    card.draftAttachments = [{ id: 'sample.wav', fileName: 'studio-take.wav', mimeType: 'audio/wav', sizeBytes: 32044 }]
    card.messages = [{ ...card.messages[0]!, content: '听一下这段录音。', meta: attachImagesToMessageMeta(card.draftAttachments) }]
    await mockAppApis(page, { state })
    await page.setViewportSize({ width: 900, height: 720 })
    await page.goto(appUrl)
    const chip = page.locator('.composer-attachment-item.is-audio').first()
    await expect(chip).toContainText('studio-take.wav')
    await expect(page.locator('.message-attachment-list .wav-attachment').first()).toBeVisible()
    await expect(chip).toHaveScreenshot(`astra-wav-${theme}.png`, { animations: 'disabled' })
    await page.setViewportSize({ width: 480, height: 720 })
    await expect(chip).toBeVisible()
    await chip.locator('.composer-attachment-remove').click()
    await expect(chip).toHaveCount(0)
  })
}

test('project schedules reject Windows launch overflow on resume and save but allow shared times', async ({ page }) => {
  const state = createMockState()
  const task = {
    path: state.columns[0]!.workspacePath, enabled: true, idle: true, launch: true,
    time: '08:00', days: [1], next: Date.now() + 86400000,
  }
  state.settings.projectSchedules = [
    { ...task, id: 'full', prompt: 'Existing', extraTimes: Array.from({ length: 47 }, (_, i) => '08:' + String(i + 1).padStart(2, '0')) },
    { ...task, id: 'paused', prompt: 'Paused task', enabled: false, time: '09:00' },
  ]
  await mockAppApis(page, { state })
  await page.addInitScript(() => {
    if (window.electronAPI) window.electronAPI.syncProjectLaunch = async () => {}
  })
  await page.goto(appUrl)
  await page.getByRole('button', { name: '项目设置 · 计划任务' }).first().click()
  await page.getByRole('tab',{name:'计划任务', exact:true}).click()
  const panel = page.locator('.project-schedules')
  const warning = panel.getByRole('alert').filter({ hasText: '48' })
  const resume = panel.getByRole('button', { name: '恢复' })
  await resume.click()
  await expect(warning).toBeVisible()
  await expect(resume).toBeVisible()
  await panel.getByText('添加任务').click()
  await expect(warning).toHaveCount(0)
  await panel.locator('textarea').fill('Keep this draft')
  await panel.locator('summary').click()
  await panel.getByLabel('到点自动打开 Chill Vibe').check()
  await panel.getByText('保存任务').click()
  await expect(warning).toBeVisible()
  await expect(panel.locator('textarea')).toHaveValue('Keep this draft')
  await panel.locator('input[type=time]').fill('08:00')
  await panel.getByLabel('持续天数').fill('2')
  await panel.getByText('保存任务').click()
  await expect(warning).toBeVisible()
  await panel.getByLabel('持续天数').fill('')
  await panel.getByText('添加时间').click()
  await panel.getByText('保存任务').click()
  await expect(warning).toBeVisible()
  await panel.getByRole('button', { name: '移除 09:00' }).click()
  await expect(warning).toHaveCount(0)
  await panel.getByText('保存任务').click()
  await expect(panel.locator('article')).toHaveCount(3)
  await expect(warning).toHaveCount(0)
})

test('project schedules show English run counts and disable launch without desktop support', async ({ page }) => {
  const state = createMockState()
  state.settings.language = 'en'
  await mockAppApis(page, { state })
  await page.addInitScript(() => {
    if (window.electronAPI) delete window.electronAPI.syncProjectLaunch
  })
  await page.goto(appUrl)
  await page.getByRole('button', { name: 'Project settings · Scheduled tasks' }).first().click()
  await page.getByRole('tab',{name:'Scheduled tasks', exact:true}).click()
  const panel = page.locator('.project-schedules')
  const count = panel.locator('footer small')
  await expect(count).toHaveText('1 run/day')
  await panel.getByRole('button', { name: 'Add time' }).click()
  await expect(count).toHaveText('2 runs/day')
  await panel.getByRole('button', { name: 'Weekends' }).click()
  await expect(count).toHaveText('4 runs/week')
  await panel.getByRole('button', { name: 'Su', exact: true }).click()
  await panel.getByRole('button', { name: 'Remove 10:00' }).click()
  await expect(count).toHaveText('1 run/week')
  await panel.getByRole('button', { name: 'Sa', exact: true }).click()
  await expect(count).toHaveText('Select days')
  await panel.locator('summary').click()
  await expect(panel.getByLabel('Launch Chill Vibe at the scheduled time')).toBeDisabled()
})

for (const theme of ['dark', 'light'] as const) {
  test('project schedules ' + theme, async ({ page }) => {
    const state = createMockState()
    state.settings.theme = theme
    await mockAppApis(page, {state})
    await page.addInitScript(() => {
      if (window.electronAPI) window.electronAPI.syncProjectLaunch = async () => {}
    })
    await page.goto(appUrl)
    const open = page.getByRole('button',{ name:'项目设置 · 计划任务' }).first()
    await open.click()
    await page.getByRole('tab',{name:'计划任务', exact:true}).click()
    const panel = page.locator('.project-schedules')
    await expect(panel.getByText('保存任务')).toBeDisabled()
    await panel.locator('textarea').fill('检查昨天的提交，列出可能影响发布的问题。')
    const slots = panel.locator('input[type=time]')
    await slots.first().fill('03:00')
    for (let i = 0; i < 4; i++) await panel.getByText('添加时间').click()
    await page.mouse.move(0,0)
    await expect(slots.last()).toHaveValue('07:00')
    await expect(panel).toHaveScreenshot('project-times-' + theme + '.png')
    await slots.last().fill('03:00')
    await expect(panel.getByText('保存任务')).toBeDisabled()
    await panel.getByRole('button',{name:'移除 03:00'}).last().click()
    await panel.getByText('添加时间').click()
    await panel.getByText('工作日').click()
    await panel.locator('summary').click()
    await panel.getByLabel('执行模型').selectOption('claude:claude-opus-5-6')
    await panel.getByLabel('推理强度').selectOption('high')
    await panel.getByLabel('计划模式').check()
    await panel.getByLabel('持续天数').fill('7')
    await panel.getByLabel('到点自动打开 Chill Vibe').check()
    await page.mouse.move(0,0)
    await expect(panel).toHaveScreenshot('project-schedules-' + theme + '.png')
    await panel.getByText('保存任务').click()
    await panel.getByText('暂停').click()
    await expect(panel.getByText(/已暂停/)).toBeVisible()
    await page.reload()
    await open.click()
    await page.getByRole('tab',{name:'计划任务', exact:true}).click()
    await panel.getByText('恢复').click()
    await panel.getByText('编辑').click()
    await expect(slots).toHaveCount(5)
    await expect(slots.last()).toHaveValue('07:00')
    await panel.locator('summary').click()
    await expect(panel.getByLabel('执行模型')).toHaveValue('claude:claude-opus-5-6')
    await expect(panel.getByLabel('推理强度')).toHaveValue('high')
    await expect(panel.getByLabel('计划模式')).toBeChecked()
    await expect(panel.getByLabel('持续天数')).toHaveValue('7')
    await page.setViewportSize({width:360,height:650})
    await panel.getByRole('button', {name:'移除 03:00'}).click()
    await expect(slots.first()).toHaveValue('04:00')
    await slots.last().fill('23:45')
    await panel.getByText('添加时间').click()
    await expect(slots.last()).toHaveValue('00:45')
    await expect(panel.getByText('保存任务')).toBeInViewport()
    expect(await panel.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true)
    await panel.getByText('取消').click()
    await panel.getByText('删除').click()
    await panel.getByText('确认删除').click()
    await expect(panel.getByText('添加任务')).toBeVisible()
    // A wrapping workspace path must not drag the close control below the title.
    await panel.locator('header small').evaluate(el => { el.textContent = 'workspace/'.repeat(12) })
    const close = panel.getByRole('button', { name: '关闭', exact: true })
    const titleBox = (await panel.locator('h2').boundingBox())!
    const closeBox = (await close.boundingBox())!
    expect(Math.abs(closeBox.y + closeBox.height / 2 - titleBox.y - titleBox.height / 2)).toBeLessThan(1)
    await close.hover()
    await expect(close).toHaveCSS('border-top-width', '0px')
    await expect(close).toHaveCSS('box-shadow', 'none')
    await panel.getByText('添加任务').focus()
    await page.keyboard.press('Shift+Tab')
    await expect(panel.getByRole('tab',{name:'计划任务'})).toBeFocused()
    await page.keyboard.press('Shift+Tab')
    await expect(close).toBeFocused()
    await expect(close).toHaveCSS('outline-style', 'solid')
    await page.keyboard.press('Enter')
    await expect(panel).toHaveCount(0)
  })
}

for (const theme of ['light', 'dark'] as const) {
  test(`schedule result links use the exact session in ${theme}`, async ({ page }) => {
    const state = createMockState()
    state.settings.theme = theme
    const column = state.columns[0]!
    const first = Object.values(column.cards)[0]!
    const now = new Date(2026, 11, 14, 9)
    const tomorrow = new Date(2026, 11, 15, 9)
    const prompt = '检查昨天的提交，标出会影响发布的问题。'
    const reply = '查了 8 次提交，有 1 项需要你确认。'
    const card = { ...first, id: 'last-run', title: prompt, messages: [
      { id:'last-reply', role:'assistant' as const, content:reply, createdAt:now.toISOString() },
    ] }
    column.cards = { [first.id]: { ...first, title: prompt }, [card.id]: card }
    state.settings.projectSchedules = [{
      id: 'daily', path:column.workspacePath, enabled:true, idle:true, launch:false, prompt,
      time:'09:00', days:[1,2,3,4,5,6,0], next:+tomorrow, last:+now,
      lastRun: { cardId:card.id, outcome:'completed', summary:reply },
    }]
    await page.clock.setFixedTime(new Date(2026, 11, 14, 12))
    await mockAppApis(page,{state})
    await page.addInitScript(() => {
      if (window.electronAPI) window.electronAPI.hideInternalSessionHistory = async () => undefined
    })
    await page.setViewportSize({ width: theme === 'light' ? 420 : 1100, height: 710 })
    await page.goto(appUrl)
    const open = page.getByRole('button',{name:/项目设置 · 计划任务/}).first()
    await open.click()
    await page.getByRole('tab',{name:'计划任务', exact:true}).click()
    const panel = page.locator('.project-schedules')
    const link = panel.getByRole('button', {name:/查看会话/})
    await expect(link).toHaveCount(1, {timeout:2500})
    await expect(panel).toContainText(reply)
    await expect(panel).toHaveScreenshot(`project-last-result-${theme}.png`)
    await link.focus()
    await link.press('Enter')
    await expect(panel).toHaveCount(0)
    await expect(page.locator('.pane-tab-panel.is-active')).toContainText(reply)
    await page.locator('[data-pane-tab-id="last-run"] .pane-tab-close').click()
    await open.click()
    await page.getByRole('tab',{name:'计划任务', exact:true}).click()
    await expect(link).toBeEnabled()
    await link.click()
    await expect(page.locator('.pane-tab-panel.is-active')).toContainText(reply)
    await open.click()
    await page.getByRole('tab',{name:'计划任务', exact:true}).click()
    await link.click()
    await expect(page.locator('.pane-tab')).toHaveCount(2)
  })
}

test('project schedule result follows real dispatch, stream completion, and reload', async ({page}) => {
  const state = createMockState()
  state.settings.projectSchedules = [{
    id:'daily', path:state.columns[0]!.workspacePath, enabled:true, idle:true,
    launch:false, time:'09:00', days:[1,2,3,4,5,6,0], prompt:'核对发布说明', next:1,
  }]
  await mockAppApis(page,{state})
  await page.addInitScript(() => {
    if (window.electronAPI) window.electronAPI.subscribeChatStream = async (_, subscriptionId) => {
      document.body.dataset.scheduleSubscription = subscriptionId
    }
  })
  await page.route('**/api/chat/message', route => route.fulfill({json:{streamId:route.request().postDataJSON().streamId}}))
  await page.goto(appUrl)
  await expect(page.locator('body')).toHaveAttribute('data-schedule-subscription', /.+/, {timeout:18000})
  const open = page.getByRole('button',{name:/项目设置 · 计划任务/}).first()
  await open.click()
  await page.getByRole('tab',{name:'计划任务', exact:true}).click()
  const result = page.locator('.schedule-last-run')
  await expect(result).toContainText('运行中')
  await page.evaluate(() => {
    for (const [event, data] of [['delta', {content:'已检查全部记录。'}], ['done', {}]]) {
      window.dispatchEvent(new CustomEvent('chill-vibe:chat-stream', {
        detail:{subscriptionId:document.body.dataset.scheduleSubscription,event,data},
      }))
    }
  })
  await expect(result).toContainText('已检查全部记录。')
  await expect(result).toContainText('已结束')
  await expect.poll(() => page.evaluate(async () => {
    const saved = await (await fetch('/api/state')).json()
    return saved.settings.projectSchedules?.[0]?.lastRun?.summary
  })).toBe('已检查全部记录。')
  await page.reload()
  await open.click()
  await page.getByRole('tab',{name:'计划任务', exact:true}).click()
  await expect(result).toContainText('已检查全部记录。')
})

test('project schedules distinguish the last run from an expired task', async ({page}) => {
  const state = createMockState()
  const base = { path:state.columns[0].workspacePath, enabled:true, idle:true, launch:false, time:'09:00', days:[1] }
  state.settings.projectSchedules = [
    {...base,id:'done',prompt:'Finished',next:+new Date(2099,0,5),duration:{days:1,until:'2099-01-01'}},
    {...base,id:'old',prompt:'Expired task',next:1,duration:{days:1,until:'2020-01-01'}},
  ]
  await mockAppApis(page,{state})
  await page.goto(appUrl)
  await page.getByRole('button',{ name:'项目设置 · 计划任务' }).first().click()
  await page.getByRole('tab',{name:'计划任务', exact:true}).click()
  const panel = page.locator('.project-schedules')
  await expect(panel.getByText(/已到期/)).toBeVisible()
  await expect(panel.getByText(/已结束/)).toBeVisible()
  await expect(panel.getByText(/下次|等待执行/)).toHaveCount(0)
})

test('project schedules dispatch one overdue occurrence without stealing focus', async ({page}) => {
  const state = createMockState()
  state.settings.projectProfiles = [{path:state.columns[0].workspacePath,provider:'claude',profileId:'claude-profile-1'}]
  state.settings.projectSchedules = [{
    id:'morning', path:state.columns[0].workspacePath, enabled:true, idle:true,
    launch:false, time:'09:00', days:[1,2,3,4,5,6,0], prompt:'Review yesterday', next:1,
    agent:{provider:'claude',model:'claude-opus-5-5',reasoningEffort:'high'},planMode:true,
  }]
  await mockAppApis(page,{state})
  const requests: string[] = []
  await page.route('**/api/chat/message', async route => {
    requests.push(route.request().postData() ?? '')
    await route.fulfill({json:{streamId:route.request().postDataJSON().streamId}})
  })
  await page.goto(appUrl)
  await expect.poll(() => requests.length,{timeout:18000}).toBe(1)
  expect(requests[0]).toContain('Review yesterday')
  expect(JSON.parse(requests[0]).profileId).toBe('claude-profile-1')
  expect(JSON.parse(requests[0])).toMatchObject({provider:'claude',model:'claude-opus-5-5',reasoningEffort:'high',planMode:true})
  expect(requests[0]).toContain('chill-vibe')
  await expect(page.locator('.pane-tab-panel.is-active').first()).not.toContainText('Review yesterday')
  await page.reload()
  await page.getByRole('button',{name:'项目设置 · 计划任务'}).first().click()
  await page.getByRole('tab',{name:'计划任务', exact:true}).click()
  await expect(page.locator('.project-schedules').getByText(/下次/)).toBeVisible()
  expect(requests).toHaveLength(1)
})

test('project schedules wait for the other agent to finish', async ({page}) => {
  test.slow()
  const state = createMockState()
  state.settings.projectSchedules = ['First task','Second task'].map(prompt => ({
    id:prompt, path:state.columns[0].workspacePath, enabled:true, idle:true,
    launch:false, time:'09:00', days:[1,2,3,4,5,6,0], prompt, next:1,
  }))
  await mockAppApis(page,{state})
  await page.addInitScript(() => {
    if (window.electronAPI) window.electronAPI.subscribeChatStream = async (_, subscriptionId) => {
      document.body.dataset.scheduleSubscription = subscriptionId
    }
  })
  const requests: string[] = []
  await page.route('**/api/chat/message', async route => {
    requests.push(route.request().postData() ?? '')
    await route.fulfill({json:{streamId:route.request().postDataJSON().streamId}})
  })
  await page.goto(appUrl)
  await expect.poll(() => requests.length,{timeout:18000}).toBe(1)
  await expect(page.locator('body')).toHaveAttribute('data-schedule-subscription', /.+/)
  // Hold the first stream open through at least one full scheduler scan.
  await page.waitForTimeout(5500)
  expect(requests).toHaveLength(1)
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('chill-vibe:chat-stream',{
    detail:{subscriptionId:document.body.dataset.scheduleSubscription,event:'done',data:{stopped:true}},
  })))
  await expect.poll(() => requests.length,{timeout:12000}).toBe(2)
  expect(requests[1]).toContain('Second task')
})

test('project schedules send a task that starts with a slash as agent work, not a local command', async ({page}) => {
  const state = createMockState()
  state.settings.projectSchedules = [{
    id:'slash', path:state.columns[0].workspacePath, enabled:true, idle:true,
    launch:false, time:'09:00', days:[1,2,3,4,5,6,0], prompt:'/status check release notes', next:1,
  }]
  await mockAppApis(page,{state})
  const requests: string[] = []
  await page.route('**/api/chat/message', async route => {
    requests.push(route.request().postData() ?? '')
    await route.fulfill({json:{streamId:route.request().postDataJSON().streamId}})
  })
  await page.goto(appUrl)
  // Without the scheduler bypass this prompt is eaten by the local /status command
  // and no agent turn (and therefore no request) is ever started.
  await expect.poll(() => requests.length,{timeout:18000}).toBe(1)
  expect(requests[0]).toContain('/status check release notes')
})

for (const theme of ['dark', 'light'] as const) {
  test('CLI reminder confirmation ' + theme, async ({ page }) => {
    const state = createMockState()
    state.settings.theme = theme
    state.settings.language = 'zh-CN'
    await mockAppApis(page, { state })
    await page.route('**/api/cli-compat/status', route => route.fulfill({ json: { entries: [{
      provider: 'codex', compatibleVersion: '0.177.3', installed: false, active: false,
      activeVersion: null, systemVersion: '0.176.1', task: null,
    }] } }))
    await page.goto(appUrl)
    const notice = page.getByTestId('cli-reminder')
    await expect(notice).toHaveScreenshot('cli-reminder-' + theme + '.png')
    await notice.getByText('查看兼容版').click()
    await expect(page.locator('#settings-item-cli-compat')).toBeInViewport()
    await page.locator('#app-tab-ambience').click()
    await notice.getByText('明天再提醒').click()
    await expect(notice).toHaveCount(0)
    await page.reload()
    await page.locator('.card-shell').first().waitFor()
    await expect(notice).toHaveCount(0)
    await page.clock.setFixedTime(new Date(Date.now() + 25 * 3600_000))
    await page.reload()
    await notice.getByText('不再提醒').click()
    await notice.getByText('取消').click()
    await page.setViewportSize({ width: 375, height: 700 })
    await notice.getByText('不再提醒').click()
    await expect(notice).toHaveScreenshot('cli-confirm-' + theme + '.png')
    await notice.getByText('我了解风险，关闭提醒').click()
    await expect(notice).toHaveCount(0)
    await page.reload()
    await page.locator('.card-shell').first().waitFor()
    await expect(notice).toHaveCount(0)
  })
}

for (const theme of ['light', 'dark'] as const) {
  for (const layout of ['columns', 'split'] as const) {
    test(`composer focus owns the accent across ${layout} in ${theme}`, async ({ page }) => {
      const state = layout === 'split' ? createPaneTabsState(theme) : createColumnHeaderDropState()
      state.settings.theme = theme
      if (layout === 'columns') {
        state.settings.language = 'zh-CN'
        for (const [index, column] of state.columns.entries()) {
          const card = column.cards[0]!
          column.title = index ? 'website' : 'sound-lab'
          column.workspacePath = `D:\\Git\\${column.title}`
          column.provider = card.provider = 'codex'
          column.model = card.model = 'gpt-6.3-astra'
          card.title = index ? '首页动画' : '切换音轨'
          card.messages = [
            { id: `request-${index}`, role: 'user', content: '帮我看看这里。', createdAt: '2026-12-15T02:00:00Z' },
            { id: `result-${index}`, role: 'assistant', content: index ? '已缩短首页淡入的时间。' : '已修复切歌时的进度跳动。', createdAt: '2026-12-15T02:01:00Z' },
          ]
        }
      }
      await mockAppApis(page, { state })
      await page.setViewportSize({ width: layout === 'columns' ? 780 : 1280, height: 360 })
      await page.goto(appUrl)

      const panes = page.locator('.pane-view')
      const inputs = panes.locator('.pane-tab-panel.is-active .composer-input-row > textarea')
      const tabs = panes.locator('.pane-tab.is-active')
      const send = panes.locator('.pane-tab-panel.is-active .composer-actions .icon-button.is-primary')
      await expect(inputs).toHaveCount(2)
      await inputs.first().fill('再试一下暂停后切歌。')
      const focused = await readComputedValue(tabs.first(), 'box-shadow')
      const resting = await readComputedValue(tabs.last(), 'box-shadow')
      expect(focused).not.toBe(resting)
      await panes.last().hover()
      await expect(inputs.first()).toBeFocused()
      await expect(tabs.last()).toHaveCSS('box-shadow', resting)
      await expect(tabs.first()).toHaveCSS('box-shadow', focused)
      await expect(send.last()).toBeEnabled()
      if (layout === 'columns') {
        await expect(page.locator('.board')).toHaveScreenshot(`composer-focus-${theme}.png`, {
          animations: 'disabled', caret: 'hide',
        })
      }
      // The dark send button transitions from its resting skin to the accent.
      await expect.poll(() => send.first().evaluate((button) => button.getAnimations().length)).toBe(0)
      const primary = await readComputedValue(send.first(), 'background-color')
      await expect(tabs.first()).toHaveCSS('color', primary)
      await expect(send.last()).not.toHaveCSS('background-color', primary)
      await inputs.last().click()
      await panes.first().hover()
      await expect(inputs.last()).toBeFocused()
      await expect(tabs.first()).toHaveCSS('box-shadow', resting)
      await expect(tabs.last()).toHaveCSS('box-shadow', focused)
      await expect(tabs.last()).toHaveCSS('color', primary)
      await expect(send.last()).toHaveCSS('background-color', primary)
      await expect(send.first()).not.toHaveCSS('background-color', primary)
    })
  }
}

for (const theme of ['dark', 'light'] as const) {
  test(`Codex wait shows a quiet status and an optional reconnect in ${theme}`, async ({ page }) => {
    const state = createCodexSubAgentStatusState(theme, true)
    state.settings.language = 'zh-CN'
    const card = state.columns[0]!.cards[0]!
    card.streamId = 'codex-wait-stream'
    card.sessionId = 'codex-wait-session'
    card.messages = [{ id: 'question', role: 'user', content: '继续检查', createdAt: new Date().toISOString() }]
    await mockAppApis(page, { state })
    await page.addInitScript(() => {
      window.electronAPI!.subscribeChatStream = async (_, subscriptionId) => {
        document.body.dataset.waitSubscription = subscriptionId
      }
    })
    await page.goto(appUrl)
    await expect(page.locator('body')).toHaveAttribute('data-wait-subscription', /.+/, { timeout: 20_000 })
    const emit = (stage: string) => page.evaluate((stage) => {
      const data = stage === 'tool-input' ? { stage, fragments: 495, elapsedSeconds: 16 } : { stage }
      window.dispatchEvent(new CustomEvent('chill-vibe:chat-stream', {
        detail: { subscriptionId: document.body.dataset.waitSubscription, event: 'codex_wait', data },
      }))
    }, stage)
    const shell = page.locator('.pane-tab-panel.is-active .card-shell').first()
    const indicator = shell.locator('.streaming-indicator')
    await emit('tool-input')
    await expect(indicator).toContainText('正在生成工具参数 · 已接收 495 个片段 · 16 秒')
    await expect(indicator.getByRole('button')).toHaveCount(0)
    await expectChildToFitWithinParent(shell, indicator.locator('.streaming-label'), 'Codex tool progress')
    await emit('slow')
    await expect(indicator).toContainText('Codex 响应较慢')
    await expect(indicator.getByRole('button')).toHaveCount(0)
    await expect(indicator).toHaveScreenshot(`codex-wait-slow-${theme}.png`, { animations: 'disabled' })
    await emit('retry')
    const button = indicator.getByRole('button', { name: '手动重连' })
    await expect(button).toBeVisible()
    await page.setViewportSize({ width: 375, height: 740 })
    await expectChildToFitWithinParent(shell, button, 'Codex reconnect')
    await expect(indicator).toHaveScreenshot(`codex-wait-retry-${theme}.png`, { animations: 'disabled' })
    await button.hover()
    await button.focus()
    await expect(button).toBeFocused()
    await emit('tool-input')
    await expect(button).toHaveCount(0)
    await expectChildToFitWithinParent(shell, indicator.locator('.streaming-label'), 'Narrow Codex tool progress')
    await expect(indicator).toHaveScreenshot(`codex-tool-input-${theme}.png`, { animations: 'disabled' })
    await emit('clear')
    await expect(indicator).not.toContainText('正在生成工具参数')
    await expect(button).toHaveCount(0)
    await expect(indicator).not.toContainText('已恢复')
    await expect(shell.locator('.message-entry-system')).toHaveCount(0)
  })
}

test.describe('desktop application updates', () => {
  for (const theme of ['dark', 'light'] as const) {
    test(`app update reminder in ${theme}`, async ({ page }) => {
      const state = createMockState()
      state.settings.theme = theme
      state.settings.language = 'zh-CN'
      await mockAppApis(page, { state })
      await page.clock.install()
      await page.addInitScript(() => {
        const api = window.electronAPI!
        api.getAppVersion = async () => '0.22.45'
        api.checkForUpdate = async () => {
          const latestVersion = localStorage.getItem('mock-release') ?? '0.22.46'
          return { hasUpdate: true, latestVersion, assetUrl: latestVersion,
            releaseNotes: 'v' + latestVersion + '\n\n- 会话中可直接试听音频、播放视频，支持本地流拖动与暂停切换\n- 上翻聊天后保留阅读位置，内容收起时不再误恢复跟随\n- 修正聊天刚打开时向上滚动即停止延迟吸底的问题，兼容缩放取整' }
        }
        api.downloadUpdate = async url => {
          sessionStorage.setItem('downloads', String(Number(sessionStorage.getItem('downloads')) + 1))
          return url
        }
        api.onUpdateDownloadProgress = () => () => {}
      })
      await page.setViewportSize({ width: theme === 'light' ? 1280 : 390, height: 800 })
      await page.goto(appUrl)
      const notice = page.locator('.app-update-notice')
      await expect(notice).toContainText('0.22.46', { timeout: 10000 })
      await expect(notice).toContainText('会话中可直接试听音频')
      await expect(notice).toHaveScreenshot(`app-update-notice-${theme}.png`)
      await notice.getByRole('button', { name: '下次空闲时自动更新' }).click()
      await expect(notice).toContainText('自动更新并重启')
      await page.mouse.move(0, 0)
      await expect(notice).toHaveScreenshot(`app-update-scheduled-${theme}.png`)
      await notice.getByRole('button', { name: '取消预约' }).click()
      await notice.getByRole('button', { name: '不再提醒此版本' }).click()
      await expect(notice).toHaveCount(0)
      await page.reload()
      await expect.poll(() => page.evaluate(() => sessionStorage.getItem('downloads'))).toBe('2')
      await page.clock.fastForward('04:00:01')
      await expect(notice).toHaveCount(0)
      await expect(page.evaluate(() => sessionStorage.getItem('downloads'))).resolves.toBe('2')
      await page.evaluate(() => localStorage.setItem('mock-release', '0.22.47'))
      await page.clock.fastForward('04:00:01')
      await expect(notice).toContainText('0.22.47')
      await notice.getByRole('button', { name: '查看更新' }).click()
      const toggle = page.getByRole('checkbox', { name: '有新版本时提醒我' })
      await expect(toggle).toBeVisible()
      await expect(page.locator('#settings-item-update')).toHaveScreenshot(`app-update-settings-${theme}.png`)
      await expect(page.locator('#settings-item-update')).toContainText('兼容缩放取整')
      const settings = page.locator('#settings-item-update')
      await settings.getByRole('button', { name: '下次空闲时自动更新' }).click()
      await settings.getByRole('button', { name: '取消预约' }).click()
      await toggle.uncheck()
      await page.evaluate(() => localStorage.setItem('mock-release', '0.22.48'))
      await page.reload()
      await expect.poll(() => page.evaluate(() => sessionStorage.getItem('downloads'))).toBe('4')
      await expect(notice).toHaveCount(0)
    })
  }

  test('app update waits for inactivity, allows cancellation and installs once', async ({ page }) => {
    await mockAppApis(page, { state: createAgentPendingState('dark') })
    await page.clock.install()
    await page.addInitScript(() => {
      const api = window.electronAPI!
      api.getAppVersion = async () => '1.0.0'
      api.onUpdateDownloadProgress = () => () => {}
      api.checkForUpdate = async () => ({
        hasUpdate: true, latestVersion: '1.1.0', assetUrl: 'next.zip', downloadedPath: 'verified.zip',
      })
      api.installUpdate = async path => { sessionStorage.setItem('installs', (sessionStorage.getItem('installs') ?? '') + path) }
    })
    await page.goto(appUrl)
    const notice = page.locator('.app-update-notice')
    const schedule = notice.getByRole('button', { name: '下次空闲时自动更新' })
    const installed = () => page.evaluate(() => sessionStorage.getItem('installs'))
    await schedule.click({ timeout: 10000 })
    await notice.getByRole('button', { name: '取消预约' }).click()
    await page.clock.fastForward(70000)
    expect(await installed()).toBeNull()
    await schedule.click()
    await page.clock.fastForward(90000)
    expect(await installed()).toBeNull()
    await page.getByRole('button', { name: '标为已完成' }).click()
    await page.clock.fastForward(50000)
    await page.keyboard.press('Shift')
    await page.clock.fastForward(20000)
    expect(await installed()).toBeNull()
    await page.evaluate(() => {
      const api = window.electronAPI!
      const save = api.saveState!
      api.saveState = async state => {
        api.saveState = save
        await save(state)
        window.dispatchEvent(new Event('input'))
        sessionStorage.setItem('resumed', 'true')
      }
    })
    await page.clock.fastForward(45000)
    await expect.poll(() => page.evaluate(() => sessionStorage.getItem('resumed'))).toBe('true')
    expect(await installed()).toBeNull()
    await page.evaluate(() => {
      const api = window.electronAPI!
      const save = api.saveState!
      api.saveState = async () => {
        api.saveState = save
        sessionStorage.setItem('saveFailed', 'true')
        throw new Error('disk full')
      }
    })
    await page.clock.fastForward(65000)
    await expect.poll(() => page.evaluate(() => sessionStorage.getItem('saveFailed'))).toBe('true')
    expect(await installed()).toBeNull()
    await page.clock.fastForward(65000)
    await expect.poll(installed).toBe('verified.zip')
    await page.clock.fastForward(70000)
    expect(await installed()).toBe('verified.zip')
  })

  test('late download and save callbacks cannot restart over cancellation or a new chat', async ({ page }) => {
    await mockAppApis(page)
    await page.clock.install()
    await page.route('**/api/chat/message', route =>
      route.fulfill({ json: { streamId: route.request().postDataJSON().streamId } }))
    await page.addInitScript(() => {
      const api = window.electronAPI!
      api.getAppVersion = async () => '1.0.0'
      api.onUpdateDownloadProgress = () => () => {}
      api.checkForUpdate = async () => ({ hasUpdate: true, latestVersion: '1.1.0', assetUrl: 'next.zip' })
      api.downloadUpdate = () => new Promise<string>(resolve => {
        window.addEventListener('finish-download', () => resolve('verified.zip'), { once: true })
      })
      api.installUpdate = async path => { sessionStorage.setItem('installed', path) }
    })
    await page.goto(appUrl)
    const notice = page.locator('.app-update-notice')
    const schedule = notice.getByRole('button', { name: '下次空闲时自动更新' })
    await schedule.click()
    await page.clock.fastForward(90000)
    await notice.getByRole('button', { name: '取消预约' }).click()
    await page.evaluate(() => window.dispatchEvent(new Event('finish-download')))
    await expect(page.locator('#settings-item-update .is-ready')).toBeAttached()
    await page.clock.fastForward(90000)
    expect(await page.evaluate(() => sessionStorage.getItem('installed'))).toBeNull()

    await schedule.click()
    await page.evaluate(() => {
      const api = window.electronAPI!
      const save = api.saveState!
      api.saveState = async () => {
        api.saveState = save
        sessionStorage.setItem('saving', 'true')
        await new Promise<void>(resolve => window.addEventListener('finish-save', () => resolve(), { once: true }))
      }
    })
    await page.clock.fastForward(65000)
    await expect.poll(() => page.evaluate(() => sessionStorage.getItem('saving'))).toBe('true')
    const input = page.locator('.composer textarea').first()
    await input.fill('test')
    await input.press('Enter')
    await expect(page.locator('.pane-tab.is-streaming')).toHaveCount(1)
    await page.evaluate(() => window.dispatchEvent(new Event('finish-save')))
    await page.clock.fastForward(90000)
    await expect(page.locator('.pane-tab.is-streaming')).toHaveCount(1)
    expect(await page.evaluate(() => sessionStorage.getItem('installed'))).toBeNull()
  })

  test('idle install waits for background work and never transfers to another version', async ({ page }) => {
    await mockAppApis(page, { state: createAgentPendingState('dark') })
    await page.clock.install()
    await page.addInitScript(() => {
      const api = window.electronAPI!
      api.getAppVersion = async () => '1.0.0'
      api.onUpdateDownloadProgress = () => () => {}
      api.checkForUpdate = async () => {
        const latestVersion = sessionStorage.getItem('version') ?? '1.1.0'
        return { hasUpdate: true, latestVersion, assetUrl: latestVersion, downloadedPath: latestVersion }
      }
      api.installUpdate = async path => { sessionStorage.setItem('install', path) }
    })
    await page.goto(appUrl)
    const notice = page.locator('.app-update-notice')
    await expect(notice).toContainText('暂无更新说明')
    await notice.getByRole('button', { name: '下次空闲时自动更新' }).click()
    await page.clock.fastForward(90000)
    expect(await page.evaluate(() => sessionStorage.getItem('install'))).toBeNull()
    await notice.getByRole('button', { name: '查看更新' }).click()
    const settings = page.locator('#settings-item-update')
    await expect(settings.getByRole('button', { name: '取消预约' })).toBeVisible()
    await page.evaluate(() => sessionStorage.setItem('version', '1.2.0'))
    await settings.getByRole('button', { name: '检查更新' }).click()
    await expect(settings).toContainText('1.2.0')
    await expect(settings.getByRole('button', { name: '下次空闲时自动更新' })).toBeVisible()
    await page.clock.fastForward(90000)
    expect(await page.evaluate(() => sessionStorage.getItem('install'))).toBeNull()
  })

  test('app update ignores same and older versions and reuses a verified newer package', async ({ page }) => {
    await mockAppApis(page)
    await page.clock.install()
    await page.addInitScript(() => {
      const api = window.electronAPI!
      api.getAppVersion = async () => '1.2.3'
      api.onUpdateDownloadProgress = () => () => {}
      api.checkForUpdate = async () => {
        const latestVersion = localStorage.getItem('mock-release') ?? '1.2.3'
        sessionStorage.setItem('checked', latestVersion)
        return { currentVersion: '1.2.3', hasUpdate: true, latestVersion, assetUrl: latestVersion,
          assetDigest: 'sha256:' + 'a'.repeat(64),
          downloadedPath: latestVersion === '1.2.4' && !localStorage.getItem('missing') ? 'cached.zip' : undefined }
      }
      api.downloadUpdate = async url => {
        sessionStorage.setItem('download', url)
        return 'refetched.zip'
      }
      api.installUpdate = async path => { sessionStorage.setItem('installed', path) }
    })
    await page.goto(appUrl)
    const notice = page.locator('.app-update-notice')
    await expect.poll(() => page.evaluate(() => sessionStorage.getItem('checked'))).toBe('1.2.3')
    for (const version of ['1.2.2', '1.2.4']) {
      expect(await page.evaluate(() => sessionStorage.getItem('download'))).toBeNull()
      await expect(notice).toHaveCount(0)
      await page.evaluate(v => localStorage.setItem('mock-release', v), version)
      await page.clock.fastForward('04:00:02')
      await expect.poll(() => page.evaluate(() => sessionStorage.getItem('checked'))).toBe(version)
    }
    await expect(notice).toContainText('1.2.4')
    expect(await page.evaluate(() => sessionStorage.getItem('download'))).toBeNull()
    await notice.getByRole('button', { name: /查看更新|View update/i }).click()
    const settings = page.locator('#settings-item-update')
    await page.evaluate(() => localStorage.setItem('missing', '1'))
    await settings.getByRole('button', { name: /检查更新|Check for Updates/i }).click()
    await expect.poll(() => page.evaluate(() => sessionStorage.getItem('download'))).toBe('1.2.4')
    await settings.locator('.is-ready button').click()
    await expect.poll(() => page.evaluate(() => sessionStorage.getItem('installed'))).toBe('refetched.zip')
  })

  test('app update after sleep keeps the ready installer usable during a slow recheck', async ({ page }) => {
    await mockAppApis(page)
    await page.clock.install()
    await page.addInitScript(() => {
      const api = window.electronAPI!
      api.getAppVersion = async () => '0.22.45'
      api.onUpdateDownloadProgress = () => () => {}
      api.downloadUpdate = async url => {
        sessionStorage.setItem('download', url)
        return 'ready.zip'
      }
      api.installUpdate = async path => { sessionStorage.setItem('installed', path) }
      let checks = 0
      api.checkForUpdate = async () => {
        sessionStorage.setItem('checks', String(++checks))
        if (checks === 1) return { hasUpdate: false }
        if (checks === 2) return { hasUpdate: true, latestVersion: '0.22.46', assetUrl: 'release.zip' }
        if (checks === 3) throw new Error('offline')
        return new Promise(resolve => window.addEventListener('finish-probe', () => {
          resolve({ hasUpdate: true, latestVersion: '0.22.47', assetUrl: 'next.zip' })
        }, { once: true }))
      }
    })
    await page.goto(appUrl)
    await expect.poll(() => page.evaluate(() => sessionStorage.getItem('checks'))).toBe('1')
    const notice = page.locator('.app-update-notice')
    await expect(notice).toHaveCount(0)
    await page.clock.setSystemTime(new Date(Date.now() + 5 * 3600000))
    await page.evaluate(() => window.dispatchEvent(new Event('focus')))
    await notice.getByRole('button', { name: /查看更新|View update/i }).click()
    const install = page.locator('#settings-item-update .is-ready button')
    await expect(install).toBeVisible()
    for (const count of ['3', '4']) {
      await page.clock.fastForward('04:00:02')
      await page.evaluate(() => window.dispatchEvent(new Event('focus')))
      await expect.poll(() => page.evaluate(() => sessionStorage.getItem('checks'))).toBe(count)
      await expect(install).toBeVisible()
    }
    await install.click()
    await expect.poll(() => page.evaluate(() => sessionStorage.getItem('installed'))).toBe('ready.zip')
    await page.evaluate(() => window.dispatchEvent(new Event('finish-probe')))
    expect(await page.evaluate(() => sessionStorage.getItem('download'))).toBe('release.zip')
  })
})

for (const theme of ['light', 'dark'] as const) {
  test(`setup recovery guide in ${theme} theme`, async ({ page }) => {
    test.setTimeout(120_000)
    await installMockElectronBridge(page)
    await page.setViewportSize({ width: theme === 'dark' ? 410 : 1100, height: 850 })
    const state = createDefaultState('d:\\Git\\chill-vibe', 'zh-CN')
    state.settings.theme = theme
    await page.addInitScript(() => window.localStorage.removeItem('chill-vibe:onboarding:v1'))
    await page.route('**/api/state', route => route.fulfill({ json: state }))
    await page.route('**/api/providers', route => route.fulfill({ json: [] }))
    let ready = false
    let checks = 0
    let runs = 0
    await page.route('**/api/onboarding/status', route => {
      if (++checks === 1) return route.fulfill({ status: 500, json: {} })
      return route.fulfill({ json: {
        environment: { ready, checks: [{ id: 'git', label: 'Git', available: ready }] },
        ccSwitch: { available: false },
      } })
    })
    const failure = { state: 'error', message: 'Environment setup failed with exit code 1.', logs: [
      { createdAt: new Date().toISOString(), level: 'error', message: 'winget is required to install Git automatically.' },
    ] }
    await page.route('**/api/setup/status', route => route.fulfill({ json: runs ? failure : { state: 'idle', logs: [] } }))
    await page.route('**/api/setup/run', route => {
      runs++
      ready = runs === 2
      return route.fulfill({ json: ready ? { state: 'success', logs: [] } : failure })
    })
    await page.goto(appUrl)
    const card = page.locator('.onboarding-card')
    await card.getByRole('button', { name: '重新检测' }).click()
    await expect(card.getByRole('button', { name: '下载 Git' })).toBeVisible()
    await expect(card.getByText(/exit code/)).toBeHidden()
    await expect(card).toHaveScreenshot(`setup-recovery-${theme}.png`)
    await card.getByRole('button', { name: '下载 Git' }).click()
    await expect(card.getByText(/git-scm.com/)).toBeVisible()
    await page.evaluate(() => Object.defineProperty(navigator, 'clipboard', { value: {
      writeText: (value: string) => sessionStorage.setItem('summary', value),
    } }))
    await card.getByRole('button', { name: '复制问题摘要' }).click()
    expect(await page.evaluate(() => sessionStorage.getItem('summary'))).toMatch(/^Chill Vibe · Git/)
    await card.locator('summary').click()
    await expect(card.getByText(/winget is required/)).toBeVisible()
    await card.getByRole('button', { name: '重试安装' }).click()
    await expect(card.locator('#onboarding-account-provider')).toBeVisible()
    expect(runs).toBe(2)
  })
}

for (const action of ['暂停','删除']) test('project schedules cancel during reservation ' + action, async ({page}) => {
  // 冷启动可能占满默认 30 秒，仍须观察保存回执和下一次五秒扫描。
  test.setTimeout(90_000)
  const state = createMockState()
  state.settings.projectSchedules = [{
    id:'pending', path:state.columns[0].workspacePath, enabled:true, idle:true,
    launch:false, time:'09:00', days:[1,2,3,4,5,6,0], prompt:'Pending task', next:1,
  }]
  await mockAppApis(page,{state})
  let release!: () => void
  const wait = new Promise<void>(resolve => { release = resolve })
  let held = false
  let completed = false
  let requests = 0
  await page.route('**/api/state', async route => {
    if (route.request().method() !== 'PUT' || held) return route.fallback()
    const data = route.request().postDataJSON()
    if (!(data.settings.projectSchedules?.[0]?.next > 1)) return route.fallback()
    held = true
    await wait
    await route.fulfill({json:data})
    completed = true
  })
  await page.route('**/api/chat/message', async route => {
    requests++
    await route.fulfill({json:{streamId:route.request().postDataJSON().streamId}})
  })
  await page.goto(appUrl)
  await page.getByRole('button',{name:'项目设置 · 计划任务'}).first().click()
  await page.getByRole('tab',{name:'计划任务', exact:true}).click()
  const panel = page.locator('.project-schedules')
  try {
    await expect.poll(()=>held,{timeout:15000}).toBe(true)
    await panel.getByRole('button',{name:action,exact:true}).click()
    if (action === '删除') await panel.getByRole('button',{name:'确认删除'}).click()
  } finally {
    release()
  }
  await expect.poll(()=>completed).toBe(true)
  await page.waitForTimeout(5500)
  expect(requests).toBe(0)
})

for (const theme of ['dark', 'light'] as const) {
  test(`official quota in model menu ${theme}`, async ({ page }) => {
    const state = createMockState()
    state.settings.theme = theme
    state.settings.language = 'zh-CN'
    await mockAppApis(page, { state })
    await page.setViewportSize({ width: theme === 'dark' ? 390 : 1280, height: 900 })
    await page.goto(appUrl)
    const select = page.locator('.pane-tab-panel.is-active .composer-input-row .model-select').first()
    await expect(select).toBeVisible()
    await page.evaluate(() => {
      window.electronAPI!.providerLoginStatus = async provider => ({
        login: { provider, supported: true, loggedIn: provider === 'codex', mode: provider === 'codex' ? 'chatgpt' : 'none', checkedAt: '', message: '' },
        run: { state: 'idle' },
      })
      window.electronAPI!.readAccountQuota = async () => [
        { minutes: 300, remaining: 82, resetAt: new Date(2030, 0, 2, 18, 30).getTime() },
        { minutes: 10080, remaining: 36, resetAt: new Date(2030, 0, 5, 9, 0).getTime() },
      ]
    })
    await select.click()
    const quota = page.locator('.model-quota')
    await expect(quota).toContainText('82%')
    await expect(quota).toContainText('36%')
    await expect(quota).toBeInViewport({ ratio: 1 })
    await expect(quota).toHaveScreenshot(`model-quota-${theme}.png`)
    await page.keyboard.press('Escape')
    await expect(quota).toHaveCount(0)
    await page.evaluate(() => { window.electronAPI!.readAccountQuota = async () => { throw Error('offline') } })
    await select.click()
    await expect(quota).toContainText('暂时查不到额度')
    await page.evaluate(() => {
      window.electronAPI!.readAccountQuota = async () => [{ minutes: 300, remaining: 61, resetAt: null }]
    })
    await quota.getByRole('button', { name: '重试' }).click()
    await expect(quota).toContainText('61%')
    await page.evaluate(() => {
      window.electronAPI!.openExternalLink = async url => { document.title = url }
    })
    await quota.getByRole('button', { name: 'Codex 用量详情' }).click()
    await expect(page).toHaveTitle('https://chatgpt.com/codex/settings/usage')
    await expect(quota).toBeVisible()
    await page.keyboard.press('Escape')
    await page.evaluate(() => {
      window.electronAPI!.providerLoginStatus = async provider => ({
        login: { provider, supported: true, loggedIn: provider !== 'codex', mode: provider === 'codex' ? 'api-key' : 'oauth', checkedAt: '', message: '' },
        run: { state: 'idle' },
      })
    })
    await select.click()
    await expect(quota).toContainText('Claude 剩余额度')
    await expect(quota).toContainText('61%')
    await expect(quota).toContainText('/stats model')
    await expect(quota).not.toContainText('Codex')
    await page.locator('.model-dropdown-option').first().click()
    await expect(quota).toHaveCount(0)
  })
}


for (const theme of ['dark', 'light'] as const) {
  test('remote assistant displays local images, gallery and sandboxed HTML in ' + theme, async ({ page }, testInfo) => {
    const { createRemoteMonitorManager } = await import('../server/remote-monitor.ts')
    const { mkdir, writeFile } = await import('node:fs/promises')
    const workspacePath = testInfo.outputPath('remote')
    await mkdir(workspacePath, { recursive: true })
    await writeFile(testInfo.outputPath('remote', 'diagram.svg'),
      '<svg xmlns="http://www.w3.org/2000/svg" width="540" height="120" viewBox="0 0 540 120">' +
      '<rect width="540" height="120" fill="#253347"/><path d="M0 94 85 40 165 83 260 20 400 85 540 45" fill="none" stroke="#92dfba" stroke-width="4"/></svg>')
    await writeFile(testInfo.outputPath('remote', 'review.html'),
      '<button onclick="this.textContent=document.baseURI;localStorage.setItem(&quot;choice&quot;,&quot;已保存&quot;)">打开</button>' +
      '<script>document.querySelector("button").textContent=localStorage.getItem("choice")||"打开"</script>')
    const messages = [{ id: 'answer', role: 'assistant',
      content: '### 趋势图\n\n![趋势图](diagram.svg)\n\n[打开预览](review.html)\n\n`![示例](missing.png)`' }]
    const manager = createRemoteMonitorManager({
      loadSnapshot: async () => ({
        generatedAt: 1, appearance: { theme, fontFamily: 'default', fontScale: 1, lineHeightScale: 1 },
        columns: [{ id: 'column', title: '工作区', cards: [
          { id: 'card', provider: 'codex', model: 'codex', title: '图表', status: 'idle' },
        ] }],
      }),
      loadCardHistory: async () => messages,
      loadResourceCard: async () => ({ messages, workspacePath, columnId: 'column' }),
      listActiveStreams: () => [],
      tapStreams: () => () => {},
      dispatchCommand: () => false,
    })
    try {
      const { port, token } = await manager.start({ host: '127.0.0.1', port: 0 })
      await page.setViewportSize({ width: 390, height: 720 })
      await page.goto('http://127.0.0.1:' + port + '/?token=' + token)
      const message = page.locator('.msg.message-assistant')
      const image = message.locator('img')
      await expect(image).toHaveCount(1)
      await expect(image).toHaveJSProperty('naturalWidth', 540)
      await expect(page.locator('html')).toHaveAttribute('data-theme', theme)
      await expect(message).toHaveScreenshot('monitor-markdown-' + theme + '.png')
      await image.focus()
      await image.press('Enter')
      await expect(page.getByRole('dialog')).toBeVisible()
      await page.keyboard.press('Escape')
      await expect(page.getByRole('dialog')).toBeHidden()
      const [popup] = await Promise.all([page.waitForEvent('popup'), message.getByText('打开预览').click()])
      const button = popup.frameLocator('iframe').getByRole('button')
      await button.click()
      await expect(button).toHaveText(/preview/)
      await expect(button).not.toContainText(token)
      await popup.reload()
      await expect(button).toHaveText('已保存', { timeout: 2500 })
      expect(await popup.evaluate(() => localStorage.getItem('choice'))).toBeNull()
      await popup.close()
      await page.setViewportSize({ width: 1100, height: 800 })
      await page.reload()
      await expect(image).toHaveJSProperty('naturalWidth', 540)
      await expect(image).toHaveCSS('width', '540px')
      // A GIF swaps posters on scroll. Its load can arrive before the scroll event in the same frame.
      expect(await image.evaluate(img => {
        const pane = img.closest<HTMLElement>('.pane-body')!
        pane.style.height = '70px'
        pane.scrollTop = pane.scrollHeight
        pane.dispatchEvent(new Event('scroll'))
        pane.scrollTop = 0
        img.dispatchEvent(new Event('load'))
        return pane.scrollTop
      })).toBe(0)
    } finally {
      await manager.stop()
    }
  })
}

for (const theme of ['light','dark'] as const) {
  test('project account selection and preferences ' + theme, async ({page}) => {
    const state = createMockState()
    state.settings.theme = theme
    state.settings.codexFastMode = true
    await mockAppApis(page,{state})
    await page.setViewportSize({width:1360,height:960})
    await page.goto(appUrl)
    await page.evaluate(() => {
      const api = window.electronAPI!
      const signed: string[] = []
      api.startProviderLogin = async (_,id) => {
        if (!id) throw Error('Expected a separate login')
        signed.push(id)
        return {state:'running', startedAt:id}
      }
      api.providerLoginStatus = async (provider,id) => {
        const loggedIn = !!id && signed.includes(id)
        return {
          login:{provider,loggedIn,supported:true,accountHint: signed[0] === id ? 'al***@example.com' : 'bo***@example.com',mode:loggedIn?'chatgpt':'none',message:'',checkedAt:''},
          run:loggedIn ? {state:'success',startedAt:id} : {state:'idle'},
        }
      }
      api.readAccountQuota = async (_,id) => [{minutes:300,remaining:signed[0] === id ? 83 : 42,resetAt:null}]
    })
    await page.locator('#app-tab-routing').click()
    const add = page.getByRole('button',{name:'添加 Codex 账号'})
    const linked = page.locator('[data-provider-profile-card^="codex-account-"]')
    const summary = page.locator('[data-account-group=codex]')
    await expect(summary).toContainText('已登录 0 个账号')
    await add.click()
    await expect(summary).toContainText('已登录 1 个账号')
    await expect(linked).toHaveCount(1)
    await expect(linked.first()).toContainText('83%')
    await add.click()
    await expect(linked).toHaveCount(2)
    await expect(linked.nth(1)).toContainText('42%')
    await expect(summary).toContainText('已登录 2 个账号')
    await expect(summary).toHaveScreenshot('codex-accounts-'+theme+'.png')
    await summary.getByRole('button', {name:'管理'}).nth(1).click()
    await expect(linked.nth(1).locator('input').first()).toBeFocused()
    const selected = await linked.nth(1).getAttribute('data-provider-profile-card')
    expect(selected).not.toBe(await linked.first().getAttribute('data-provider-profile-card'))
    await linked.first().scrollIntoViewIfNeeded()
    await page.mouse.move(0,0)
    const clear = linked.first().getByRole('button',{name:'退出登录'})
    await expect(clear).toBeEnabled()
    await expect(linked.first()).toHaveScreenshot('linked-account-'+theme+'.png')
    await page.evaluate(() => {
      window.electronAPI!.signOutProviderAccount = async (provider,id) => {
        if (provider !== 'codex' || document.querySelector('[data-provider-profile-card^="codex-account-"]')?.getAttribute('data-provider-profile-card') !== id) throw Error('wrong account')
        return 'busy'
      }
    })
    await clear.click()
    await linked.first().getByRole('button',{name:'取消'}).click()
    await expect(linked).toHaveCount(2)
    await page.setViewportSize({width:390,height:740})
    await clear.click()
    const confirm = linked.first().getByRole('button',{name:'确认退出'})
    await confirm.scrollIntoViewIfNeeded()
    await expect(linked.first()).toContainText('al***@example.com')
    await expect(linked.first()).toHaveScreenshot('clear-account-'+theme+'.png')
    await confirm.click()
    await expect(linked.first().getByRole('alert')).toContainText('正在使用')
    await page.evaluate(() => { window.electronAPI!.signOutProviderAccount = async () => 'cleared' })
    await confirm.click()
    await expect(linked).toHaveCount(2)
    await expect(linked.first()).not.toContainText('al***@example.com')
    await expect(linked.first()).not.toContainText('83%')
    await expect(clear).toHaveCount(0)
    await expect(linked.nth(1)).toHaveAttribute('data-provider-profile-card',selected!)
    await expect(summary).toContainText('已登录 1 个账号')
    await page.setViewportSize({width:1360,height:960})
    await page.locator('#app-tab-ambience').click()
    const open = page.getByRole('button',{name:/项目设置 · 计划任务/}).first()
    await open.click()
    const panel = page.locator('.project-schedules')
    const choice = panel.getByLabel('Codex 默认接口')
    await expect(choice).toHaveValue('')
    await choice.selectOption(selected!)
    await panel.getByLabel('快速模式').selectOption('false')
    await panel.getByLabel('自动补全').selectOption('true')
    await panel.getByRole('tab',{name:'计划任务'}).click()
    await panel.locator('textarea').fill('检查最近一次构建')
    await panel.getByRole('tab',{name:'常规'}).click()
    await expect(choice).toHaveValue(selected!)
    await page.mouse.move(0,0)
    await expect(panel).toHaveScreenshot('project-general-'+theme+'.png')
    await page.setViewportSize({width:390,height:740})
    await expect(panel).toHaveScreenshot('project-general-narrow-'+theme+'.png')
    await panel.getByRole('tab',{name:'计划任务'}).click()
    await expect(panel.locator('textarea')).toHaveValue('检查最近一次构建')
    await page.setViewportSize({width:1360,height:960})
    await page.keyboard.press('Escape')
    await page.reload()
    await open.click()
    await expect(choice).toHaveValue(selected!)
    await expect(panel.getByLabel('快速模式')).toHaveValue('false')
    await page.keyboard.press('Escape')
    const input = page.locator('.composer-input-row textarea').first()
    await input.fill('check')
    const request = page.waitForRequest('**/api/chat/message')
    await input.press('Enter')
    const body = (await request).postDataJSON()
    expect(body.profileId).toBe(selected)
    expect(body.serviceTier).toBeUndefined()
  })
}

for (const theme of ['dark','light'] as const) {
  test('interface picker shows what each official account has left ' + theme, async ({page}) => {
    const state = createMockState()
    state.settings.theme = theme
    state.settings.language = 'zh-CN'
    const second = 'codex-account-11111111-1111-4111-8111-111111111111'
    state.settings.providerProfiles.codex = { activeProfileId:'main', profiles:[
      {id:'main',name:'官方账号',apiKey:'',baseUrl:'',authMode:'cli-login'},
      {id:second,name:'备用号',apiKey:'',baseUrl:'',authMode:'cli-login'},
      {id:'relay',name:'中转站',apiKey:'test-key',baseUrl:'https://relay.example.com/v1'},
    ]}
    await mockAppApis(page,{state})
    await page.setViewportSize({width:theme === 'dark' ? 390 : 1280,height:900})
    await page.goto(appUrl)
    await page.evaluate(() => {
      const api = window.electronAPI!
      api.providerLoginStatus = async provider => ({
        login:{provider,supported:true,loggedIn:provider !== 'gemini',mode:provider === 'gemini' ? 'none' : 'oauth',checkedAt:'',message:''},
        run:{state:'idle'},
      })
      const at = (day: number, hour: number) => new Date(2030, 0, day, hour).getTime()
      api.readAccountQuota = async (provider,id) => provider === 'claude'
        ? [{minutes:300,remaining:26.6,resetAt:at(2,18)},{minutes:10080,remaining:15.7,resetAt:at(5,9)}]
        : [{minutes:10080,remaining:id ? 98 : 50,resetAt:at(5,9)}]
    })
    await page.locator('.pane-tab-panel.is-active .composer-input-row .model-select').first().click()
    const menu = page.locator('.model-dropdown-menu')
    await expect(menu.getByRole('option',{name:/^官方账号/})).toContainText('每周剩 50%')
    await expect(menu.getByRole('option',{name:/^备用号/})).toContainText('每周剩 98%')
    await expect(menu.getByRole('option',{name:'中转站',exact:true})).toBeVisible()
    await expect(menu.locator('.model-quota-row strong')).toHaveText(['Codex 剩余额度','Claude 剩余额度'])
    await expect(menu).toBeInViewport({ratio:1})
    await expect(menu).toHaveScreenshot('model-menu-accounts-'+theme+'.png')
    const select = page.locator('.pane-tab-panel.is-active .composer-input-row .model-select').first()
    await menu.getByRole('option',{name:/^备用号/}).click()
    await select.click()
    await expect(menu.locator('.model-quota-window b').first()).toHaveText('98%')
    await menu.getByRole('option',{name:/^官方账号/}).click()
    // A fresh login reuses the same local slot. Hold the new read open.
    await page.evaluate(() => {
      window.electronAPI!.readAccountQuota = async () => new Promise<[]>(() => {})
    })
    await select.click()
    await expect(menu.locator('.model-quota-row strong').first()).toHaveText('Codex 剩余额度')
    await expect(menu).not.toContainText('50%', {timeout:1000})
    await expect(menu).not.toContainText('98%')
    await page.evaluate(() => {
      window.electronAPI!.readAccountQuota = async () => [{minutes:300,remaining:0.8,resetAt:null}]
      window.dispatchEvent(new Event('focus'))
    })
    await expect(menu.locator('.model-quota-window b').first()).toHaveText('0.8%')
    await expect(menu.getByRole('option',{name:/^官方账号/})).toContainText('剩 0.8%')
  })
}

for (const theme of ['dark','light'] as const) {
  test('multiple official accounts by provider ' + theme, async ({page}) => {
    const state = createMockState()
    state.settings.theme = theme
    state.settings.language = 'zh-CN'
    await mockAppApis(page,{state})
    await page.setViewportSize({width:1360,height:940})
    await page.goto(appUrl)
    await page.evaluate(() => {
      const api = window.electronAPI!
      const signed = new Map<string,string>()
      api.startProviderLogin = async (provider,id) => {
        if (!id?.startsWith(provider + '-account-')) throw Error('Mismatched provider')
        signed.set(id,provider)
        return {state:'running', startedAt:id}
      }
      api.providerLoginStatus = async (provider,id) => {
        const loggedIn = id ? signed.get(id) === provider : provider !== 'gemini'
        const name = id ? ['wo','pe','te','st'][Array.from(signed.keys()).indexOf(id)] : 'me'
        return {
          login:{provider,loggedIn,supported:true,accountHint:name+'***@example.com',mode:loggedIn?'oauth':'none',message:'',checkedAt:''},
          run:loggedIn && id ? {state:'success',startedAt:id} : {state:'idle'},
        }
      }
      const at = (day: number, hour: number) => new Date(2030, 0, day, hour).getTime()
      api.readAccountQuota = async (provider,id) => {
        if (id && !id.startsWith(provider + '-account-')) throw Error('Wrong provider')
        if (provider === 'codex') return [{ minutes:10080, remaining:50, resetAt:at(5,9) }]
        return [{ minutes:300, remaining:id ? 91 : 26.6, resetAt:at(2,18) }, { minutes:10080, remaining:id ? 64 : 15.7, resetAt:at(5,9) }]
      }
    })
    await page.locator('#app-tab-routing').click()
    const group = page.locator('.provider-account-group')
    const ids: string[] = []
    await expect(group.locator('.account-count')).toHaveText(['已登录 1 个账号','已登录 1 个账号','已登录 0 个账号'])
    // 主号没有接口 ID，曾经只有独立账号才显示额度。
    await expect(group.locator('[data-account-group=claude]')).toContainText('26.6%')
    await expect(group.locator('[data-account-group=codex]')).toContainText('50%')
    for (const [provider,label,local] of [['claude','Claude',1],['gemini','Gemini',0]] as const) {
      const panel = group.locator('[data-account-group='+provider+']')
      const add = panel.getByRole('button',{name:'添加 '+label+' 账号'})
      await expect(panel).toContainText('已登录 '+local+' 个账号')
      for (const n of [1,2]) {
        await add.click()
        await expect(panel).toContainText('已登录 '+(n+local)+' 个账号')
        await page.mouse.move(0,0)
      }
      const cards = page.locator('[data-provider-profile-card^="'+provider+'-account-"]')
      await expect(cards).toHaveCount(2)
      await expect(cards.locator('.model-quota-track')).toHaveCount(provider === 'claude' ? 4 : 0)
      ids.push((await cards.nth(1).getAttribute('data-provider-profile-card'))!)
      await panel.getByRole('button',{name:'管理'}).nth(1).click()
      await expect(cards.nth(1).locator('input').first()).toBeFocused()
      await cards.nth(1).getByRole('button',{name:'设为全局'}).click()
      await expect(panel).toContainText('全局默认')
    }
    await page.mouse.move(0,0)
    await expect(group).toHaveScreenshot('multi-accounts-'+theme+'.png')
    await page.setViewportSize({width:520,height:1050})
    await expect(group).toHaveScreenshot('multi-accounts-narrow-'+theme+'.png')
    await page.setViewportSize({width:1360,height:940})
    const first = page.locator('[data-provider-profile-card^="claude-account-"]').first()
    await first.locator('input').first().fill('工作账号')
    const claude = group.locator('[data-account-group=claude]')
    await expect(claude).toContainText('工作账号')
    await first.getByRole('button',{name:'移除'}).click()
    await expect(claude).not.toContainText('工作账号')
    await expect(claude).toContainText('已登录 2 个账号')
    await expect(group.locator('[data-account-group=gemini]')).toContainText('已登录 2 个账号')
    await page.locator('#app-tab-ambience').click()
    await page.getByRole('button',{name:/项目设置 · 计划任务/}).first().click()
    for (const [i,name] of ['Claude','Gemini'].entries()) {
      const choice = page.locator('.project-schedules').getByLabel(name+' 默认接口')
      await choice.selectOption(ids[i]!)
      await expect(choice).toHaveValue(ids[i]!)
    }
    await page.keyboard.press('Escape')
    await page.evaluate(expected => {
      window.electronAPI!.signOutProviderAccount = async (provider,id) =>
        expected.includes(id) && id.startsWith(provider + '-account-') ? 'cleared' : 'failed'
    },ids)
    await page.locator('#app-tab-routing').click()
    for (const id of ids) {
      const card = page.locator('[data-provider-profile-card="'+id+'"]')
      await card.getByRole('button',{name:'退出登录'}).click()
      await card.getByRole('button',{name:'确认退出'}).click()
      await expect(card.getByRole('button',{name:'确认退出'})).toHaveCount(0)
      await expect(card).toHaveCount(1)
    }
    await expect(page.locator('[data-provider-profile-card^="gemini-account-"]')).toHaveCount(2)
    await page.locator('#app-tab-ambience').click()
    await page.reload()
    await page.getByRole('button',{name:/项目设置 · 计划任务/}).first().click()
    for (const [i,name] of ['Claude','Gemini'].entries()) {
      await expect(page.locator('.project-schedules').getByLabel(name+' 默认接口')).toHaveValue(ids[i]!)
    }
  })
}

for (const theme of ['dark', 'light'] as const) {
  test('standalone lightweight Read stays one line before its file details open in ' + theme, async ({ page }) => {
    const state = createMockState()
    state.settings.theme = theme
    const createdAt = new Date().toISOString()
    const filename = 'very-long-file-name-'.repeat(6) + 'example.txt'
    state.columns[0].cards[0].messages = [
      { id: 'inline-read', role: 'assistant', content: '', createdAt, meta: {
        kind: 'tool', provider: 'codex', structuredData: JSON.stringify({
          itemId: 'inline-read', inline: true, toolName: 'Read', status: 'completed',
          summary: '读取 ' + filename, toolInput: { file_path: 'docs/' + filename },
        }),
      } },
      { id: 'inline-answer', role: 'assistant', content: 'Done', createdAt },
    ]
    await mockAppApis(page, { state })
    await page.setViewportSize({ width: 480, height: 600 })
    await page.goto(appUrl)
    const group = page.locator('.structured-command-group').first()
    const row = group.locator('.structured-command-inline-row')
    await expect(row).toHaveAttribute('aria-expanded', 'false')
    await expect(group.locator('.structured-group-header')).toHaveCount(0)
    for (const part of ['.structured-command-label', '.structured-command-text']) {
      const lines = await row.locator(part).evaluate(node => node.clientHeight / parseFloat(getComputedStyle(node).lineHeight))
      expect(lines).toBeLessThan(1.1)
    }
    await expect(group).toHaveScreenshot('lightweight-single-read-' + theme + '.png', { animations: 'disabled' })
    await row.press('Space')
    await expect(row).toHaveAttribute('aria-expanded', 'true')
    await expect(group.locator('.structured-tool-details')).toContainText(filename)
  })
}

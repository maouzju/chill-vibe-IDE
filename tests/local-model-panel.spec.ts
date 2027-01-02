import { expect, test, type Page } from '@playwright/test'
import { installMockElectronBridge } from './electron-bridge.ts'
import { createDefaultState } from '../shared/default-state.ts'
import { createPlaywrightState } from './playwright-state.ts'
import { revealSettingsItem } from './settings-panel-helpers.ts'
import { appUrl } from './playwright-app-url.ts'

const settingsTabPattern = /设置|Settings/
const localModelsPattern = /本地模型|Local models/
const harnessFieldPattern = /驱动方式|Driven by/
const modelFieldPattern = /模型名|Model name/

const mockBaseApis = async (page: Page) => {
  await installMockElectronBridge(page)
  // 本用例只验证设置面板：跳过首次启动引导，避免读不到引导状态时弹出引导层。
  await page.addInitScript(() => window.localStorage.setItem('chill-vibe:onboarding:v1', 'done'))

  let state = createDefaultState('D:/workspace')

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
    await route.fulfill({ json: { state: 'idle', logs: [] } })
  })

  // 没装 Ollama 的机器：探测失败。本地模型区必须照常出现，模型名照样能手输。
  await page.route('**/api/ollama/**', async (route) => {
    await route.fulfill({ status: 500, json: { error: 'ollama not installed' } })
  })
}

// 这块 UI 最初放在「接口」页（跟 provider profile 做邻居），但用户连着三次都在
// 「设置」里找它 —— 位置对不对不由代码结构说了算，由用户的直觉说了算。这条测试把
// 它钉在设置页，防止以后有人又按"它跟 API 配置是一类"的理由挪回去。
test('local model section lives in the settings panel, even without Ollama', async ({ page }) => {
  await mockBaseApis(page)
  await page.goto(appUrl)

  await page.getByRole('tab', { name: settingsTabPattern }).click()
  const panel = page.locator('#app-panel-settings')
  await expect(panel).toBeVisible()
  await revealSettingsItem(page, 'local-models')

  // 收窄到「本地模型」那个分组内再断言字段，否则 /模型名/ 会先撞上设置页其它分组里
  // 同名的隐藏文案（.first() 抓到的不一定是这块）。
  const group = panel.locator('.settings-group', { hasText: localModelsPattern }).first()
  await expect(group).toBeVisible()
  await group.scrollIntoViewIfNeeded()

  // 两个必填项都在
  await expect(group.getByText(harnessFieldPattern).first()).toBeVisible()
  await expect(group.getByText(modelFieldPattern).first()).toBeVisible()

  // 地址与密钥收在折叠区里，默认不占版面
  await expect(group.getByText(/高级|Advanced/).first()).toBeVisible()

  const draft = group.locator('.is-draft')
  await draft.getByLabel(harnessFieldPattern).selectOption('light')
  await expect(draft.getByLabel(/上下文预算|Context budget/)).toHaveValue('auto')
  await draft.getByLabel(/上下文预算|Context budget/).selectOption('4096')
  await draft.getByLabel(/上下文快满时|When context fills up/).selectOption('trim')
  await draft.getByRole('checkbox').check()
  await draft.getByLabel(modelFieldPattern).fill('small-test')
  await draft.getByRole('button', { name: /添加本地模型|Add local model/ }).click()
  const saved = group.locator('.provider-profile-card:not(.is-draft)').first()
  await expect(saved.getByLabel(harnessFieldPattern)).toHaveValue('light')
  await expect(saved.getByLabel(/上下文预算|Context budget/)).toHaveValue('4096')
  await expect(saved.getByLabel(/上下文快满时|When context fills up/)).toHaveValue('trim')
  await expect(saved.getByRole('checkbox')).toBeChecked()
  await saved.getByLabel(/上下文预算|Context budget/).selectOption('auto')
  await expect(saved.getByLabel(/上下文预算|Context budget/)).toHaveValue('auto')
  await page.setViewportSize({ width: 660, height: 760 })
  await expect(saved.getByLabel(harnessFieldPattern)).toBeVisible()
  expect(await saved.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
  // 「接口」页不该再有一份
  await expect(page.locator('#app-panel-routing')).toBeHidden()
})

const localModelLabel = 'qwen3-coder-65k:latest'

const localModelEntry = {
  id: 'local-qwen',
  label: localModelLabel,
  harness: 'claude' as const,
  // 地址与密钥留空是本功能的正常用法，后端会补齐 —— 选择器里能不能看见它与这两项无关。
  baseUrl: '',
  apiKey: '',
  model: localModelLabel,
}

const createSeededState = () =>
  createPlaywrightState({
    version: 1 as const,
    settings: {
      language: 'zh-CN',
      theme: 'dark',
      localModelEntries: [localModelEntry],
    },
    updatedAt: new Date().toISOString(),
    columns: [
      {
        id: 'col-1',
        title: 'Local model',
        provider: 'claude' as const,
        workspacePath: 'd:\\Git\\chill-vibe',
        model: 'claude-opus-4-7',
        cards: [
          {
            id: 'card-1',
            title: '本地模型卡',
            status: 'idle' as const,
            size: 560,
            provider: 'claude' as const,
            model: 'claude-opus-4-7',
            reasoningEffort: 'medium',
            draft: '',
            messages: [],
          },
        ],
      },
    ],
  })

const mockSeededApis = async (page: Page, light = false, theme: 'light' | 'dark' = 'dark') => {
  await installMockElectronBridge(page)

  let state = createSeededState()
  if (light) {
    state.settings.theme = theme
    state.settings.localModelEntries[0]!.harness = 'light'
    await page.addInitScript(() => window.localStorage.setItem('chill-vibe:onboarding:v1', 'done'))
  }

  await page.route('**/api/state', async (route) => {
    if (route.request().method() === 'GET') {
      await route.fulfill({ json: state })
      return
    }
    if (route.request().method() === 'PUT') {
      state = createPlaywrightState(JSON.parse(route.request().postData() ?? '{}'))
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
      ],
    })
  })

  await page.route('**/api/setup/status', async (route) => {
    await route.fulfill({ json: { state: 'idle', logs: [] } })
  })

  if (light) await page.route('**/api/providers', route => route.fulfill({
    json: [{ provider: 'codex', available: false }, { provider: 'claude', available: true }],
  }))

  await page.route('**/api/slash-commands', async (route) => {
    await route.fulfill({ json: [] })
  })

  await page.route('**/api/ollama/**', async (route) => {
    await route.fulfill({ status: 500, json: { error: 'ollama not installed' } })
  })
  return () => state
}

// 存进设置只是第一步 —— 条目要真能用，必须一路走到卡片的模型选择器里。这条测试钉住
// App → WorkspaceColumn → LayoutRenderer → PaneView → ChatCard 这条转发链：ChatCard 的
// localModelEntries 是**可选** prop 且带 `= []` 默认值，链上任何一层漏传都不会有类型
// 错误，只会让选择器里静默少掉这一项（2026-08-29 实测 PaneView 就漏了这一层，用户在
// 设置里明明存住了，卡上却永远选不到）。
test('a saved local model entry reaches the card model picker', async ({ page }) => {
  await mockSeededApis(page)
  await page.goto(appUrl)

  const modelSelect = page.locator('.model-select').first()
  await expect(modelSelect).toBeVisible()
  await modelSelect.click()

  const menu = page.locator('.model-dropdown-menu')
  await expect(menu).toBeVisible()
  await expect(menu.getByRole('option', { name: localModelLabel })).toBeVisible()
})

for (const theme of ['light', 'dark'] as const) test('lightweight card sends without Codex installed in ' + theme, async ({ page }) => {
  await mockSeededApis(page, true, theme)
  let counter = 0
  await page.route('**/api/chat/message', route => route.fulfill({ json: { streamId: 'light-' + ++counter } }))
  await page.route('**/api/chat/stream/*', route => route.fulfill({
    contentType: 'text/event-stream',
    body: 'event: context_usage\ndata: {"size":8192,"used":2048}\n\nevent: activity\ndata: {"kind":"tool","inline":true,"itemId":"a1","status":"completed","toolName":"Read","summary":"读取 note.txt","toolInput":{"file_path":"docs/note.txt"}}\n\nevent: delta\ndata: {"content":"got it"}\n\nevent: done\ndata: {"completion":"terminal"}\n\n',
  }))
  await page.goto(appUrl)
  await page.locator('.model-select').first().click()
  await page.getByRole('option', { name: localModelLabel }).click()
  const input = page.locator('.composer textarea').first()
  await input.focus()
  await expect(page.locator('#cli-missing-title')).toHaveCount(0)
  await expect(input).not.toHaveAttribute('placeholder', /Codex/)
  await input.fill('hello')
  const pending = page.waitForRequest('**/api/chat/message', { timeout: 7000 })
  await input.press('Enter')
  expect((await pending).postDataJSON()).toMatchObject({
    model: '__local__:local-qwen', prompt: 'hello', localHistory: [],
  })
  await expect(page.locator('.message-assistant').last()).toContainText('got it')
  const usage = page.locator('.composer-context-usage')
  await expect(usage).toHaveText('25%')
  await expect(page.locator('.message-log-text')).toHaveCount(0)
  const row = page.locator('.structured-tool-card .structured-command-inline-row').first()
  await expect(page.locator('.structured-group-summary-row')).toHaveCount(0)
  await expect(row).toBeVisible()
  await expect(row).toContainText('读取 note.txt')
  await row.press('Enter')
  await expect(page.locator('[data-open-file-path="docs/note.txt"]').first()).toBeVisible()
  await expect(usage).toHaveText('25%')
  await input.fill('follow-up')
  const next = page.waitForRequest('**/api/chat/message', { timeout: 7000 })
  await input.press('Enter')
  expect((await next).postDataJSON().localHistory).toEqual([
    { role: 'user', content: 'hello' }, { role: 'assistant', content: 'got it' },
  ])
  await expect(page.locator('#cli-missing-title')).toHaveCount(0)
})

test('an edited local route cannot inherit the previous usage after reload', async ({ page }) => {
  const state = await mockSeededApis(page, true)
  await page.route('**/api/chat/message', route => route.fulfill({ json: { streamId: 'usage' } }))
  await page.route('**/api/chat/stream/*', route => route.fulfill({
    contentType: 'text/event-stream',
    body: 'event: context_usage\ndata: {"size":8192,"used":2048}\n\nevent: delta\ndata: {"content":"saved"}\n\nevent: done\ndata: {"completion":"terminal"}\n\n',
  }))
  await page.goto(appUrl)
  await page.locator('.model-select').first().click()
  await page.getByRole('option', { name: localModelLabel }).click()
  const input = page.locator('.composer textarea').first()
  await input.fill('hello')
  await input.press('Enter')
  const usage = page.locator('.composer-context-usage')
  await expect.poll(() => JSON.stringify(state()).includes('contextUsageLightModel')).toBe(true)
  await page.reload()
  await expect(usage).toHaveText('25%')
  state().settings.localModelEntries[0]!.model = 'replacement'
  await page.reload()
  await expect(page.locator('.message-assistant').last()).toContainText('saved')
  await expect(usage).toHaveCount(0)
})

test('light diagnostics are quiet notes and a failed tool is visible before expanding the group', async ({ page }) => {
  await mockSeededApis(page, true)
  await page.route('**/api/chat/message', route => route.fulfill({ json: { streamId: 'failure' } }))
  const data = [
    ['log', { message: '服务端窗口已满，缩减请求后重试。' }],
    ['activity', { kind: 'tool', itemId: 'a1', inline: true, status: 'completed', toolName: 'List', summary: '列出目录 .' }],
    ['activity', { kind: 'tool', itemId: 'a2', inline: true, status: 'failed', toolName: 'Read', summary: '读取失败' }],
    ['delta', { content: 'finished' }], ['done', { completion: 'terminal' }],
  ]
  await page.route('**/api/chat/stream/*', route => route.fulfill({
    contentType: 'text/event-stream',
    body: data.map(([event, payload]) => 'event: ' + event + '\ndata: ' + JSON.stringify(payload) + '\n\n').join(''),
  }))
  await page.goto(appUrl)
  await page.locator('.model-select').first().click()
  await page.getByRole('option', { name: localModelLabel }).click()
  const input = page.locator('.composer textarea').first()
  await input.fill('hello')
  await input.press('Enter')
  await expect(page.locator('.message-assistant').last()).toContainText('finished')
  await expect(page.locator('.structured-group-summary-row')).toContainText('1 次失败')
  await expect(page.locator('.message-log-text')).toHaveCount(0)
  await expect(page.getByRole('note').filter({ hasText: '缩减请求' })).toBeVisible()
})

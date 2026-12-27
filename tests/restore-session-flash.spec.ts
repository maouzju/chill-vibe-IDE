import { expect, test, type Page } from '@playwright/test'
import { createPane } from '../shared/default-state.ts'
import { installMockElectronBridge } from './electron-bridge.ts'
import { createPlaywrightState } from './playwright-state.ts'
import { appUrl } from './playwright-app-url.ts'

const createRestoredMessage = (index: number, createdAt: string) => ({
  id: `restored-msg-${index + 1}`,
  role: index % 2 === 0 ? ('assistant' as const) : ('user' as const),
  content: `${index % 2 === 0 ? 'Assistant' : 'User'} restored message ${index + 1}: ${'detail '.repeat(36)}`,
  createdAt,
})

const readMessageListMetrics = async (page: Page) =>
  page.locator('.pane-tab-panel.is-active .message-list').evaluate((node) => ({
    scrollTop: node.scrollTop,
    maxScrollTop: Math.max(node.scrollHeight - node.clientHeight, 0),
    distanceToBottom: Math.max(node.scrollHeight - node.clientHeight - node.scrollTop, 0),
  }))

const installExternalHistoryBridge = async (page: Page) => {
  await page.addInitScript(() => {
    const parseJson = async (response: Response) => {
      const raw = await response.text().catch(() => '')
      const payload = raw.trim().length > 0 ? JSON.parse(raw) : null

      if (!response.ok) {
        const message =
          payload && typeof payload === 'object' && typeof payload.message === 'string'
            ? payload.message
            : `Request failed (${response.status}).`
        throw new Error(message)
      }

      return payload
    }

    const electronApi = window.electronAPI as
      | (Window['electronAPI'] & {
          listExternalHistory?: (request: { workspacePath: string }) => Promise<unknown>
        })
      | undefined

    if (!electronApi) {
      return
    }

    electronApi.listExternalHistory = async (request) =>
      parseJson(await fetch(`/api/external-history?workspacePath=${encodeURIComponent(request.workspacePath)}`))
  })
}

const installStateApis = async (
  page: Page,
  initialState: ReturnType<typeof createPlaywrightState>,
) => {
  let state = initialState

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

  await page.route('**/api/session-history/*', async (route) => {
    const url = new URL(route.request().url())
    const entryId = decodeURIComponent(url.pathname.split('/').pop() ?? '')
    const entry = state.sessionHistory.find((item) => item.id === entryId)

    if (!entry) {
      await route.fulfill({
        status: 404,
        json: { message: 'Session history entry not found.' },
      })
      return
    }

    await route.fulfill({ json: { entry } })
  })

  await page.route('**/api/providers', async (route) => {
    await route.fulfill({
      json: [
        { provider: 'codex', available: true, command: 'codex' },
        { provider: 'claude', available: true, command: 'claude' },
      ],
    })
  })

  await page.route('**/api/state/snapshot', async (route) => {
    await route.fulfill({ status: 204 })
  })

  await page.route('**/api/slash-commands', async (route) => {
    await route.fulfill({ json: [] })
  })

  await page.route('**/api/setup/status', async (route) => {
    await route.fulfill({ json: { state: 'idle', logs: [] } })
  })
}

const mockAppApis = async (
  page: Page,
  options: {
    restoredMessages?: ReturnType<typeof createRestoredMessage>[]
  } = {},
) => {
  await installMockElectronBridge(page)

  const now = new Date().toISOString()
  const restoredMessages = options.restoredMessages ?? [
    {
      id: 'msg-1',
      role: 'assistant' as const,
      content: 'Restored message',
      createdAt: now,
    },
  ]

  const state = createPlaywrightState({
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
      modelReasoningEfforts: { codex: {}, claude: {} },
      providerProfiles: {
        codex: {
          activeProfileId: 'codex-profile-1',
          profiles: [
            { id: 'codex-profile-1', name: 'Codex', apiKey: 'sk-codex', baseUrl: 'https://api.openai.example/v1' },
          ],
        },
        claude: {
          activeProfileId: 'claude-profile-1',
          profiles: [
            { id: 'claude-profile-1', name: 'Claude', apiKey: 'sk-claude', baseUrl: 'https://api.anthropic.example' },
          ],
        },
      },
    },
    updatedAt: now,
    columns: [
      {
        id: 'col-1',
        title: 'Workspace 1',
        provider: 'codex' as const,
        workspacePath: 'd:\\Git\\chill-vibe',
        model: 'gpt-5.5',
        cards: [
          {
            id: 'card-1',
            title: 'Existing Chat',
            status: 'idle' as const,
            size: 440,
            provider: 'codex' as const,
            model: 'gpt-5.5',
            reasoningEffort: 'medium',
            draft: '',
            messages: [],
          },
        ],
      },
    ],
    sessionHistory: [
      {
        id: 'hist-1',
        title: 'Old Session',
        sessionId: 'old-session-1',
        provider: 'codex' as const,
        model: 'gpt-5.5',
        workspacePath: 'd:\\Git\\chill-vibe',
        messages: restoredMessages,
        archivedAt: now,
      },
    ],
  })

  await installStateApis(page, state)
}

const mockBackgroundTabApis = async (page: Page) => {
  await installMockElectronBridge(page)

  const now = new Date().toISOString()
  await installStateApis(page, createPlaywrightState({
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
      modelReasoningEfforts: { codex: {}, claude: {} },
      providerProfiles: {
        codex: {
          activeProfileId: 'codex-profile-1',
          profiles: [
            { id: 'codex-profile-1', name: 'Codex', apiKey: 'sk-codex', baseUrl: 'https://api.openai.example/v1' },
          ],
        },
        claude: {
          activeProfileId: 'claude-profile-1',
          profiles: [
            { id: 'claude-profile-1', name: 'Claude', apiKey: 'sk-claude', baseUrl: 'https://api.anthropic.example' },
          ],
        },
      },
    },
    updatedAt: now,
    columns: [
      {
        id: 'col-1',
        title: 'Workspace 1',
        provider: 'codex' as const,
        workspacePath: 'd:\\Git\\chill-vibe',
        model: 'gpt-5.5',
        cards: [
          {
            id: 'card-1',
            title: 'Existing Chat',
            status: 'idle' as const,
            size: 440,
            provider: 'codex' as const,
            model: 'gpt-5.5',
            reasoningEffort: 'medium',
            draft: '',
            messages: [],
          },
          {
            id: 'card-2',
            title: 'Background Chat',
            status: 'idle' as const,
            size: 440,
            provider: 'codex' as const,
            model: 'gpt-5.5',
            reasoningEffort: 'medium',
            draft: '',
            messages: Array.from({ length: 28 }, (_, index) =>
              createRestoredMessage(index, new Date(Date.UTC(2026, 3, 5, 13, 0, index)).toISOString()),
            ),
          },
        ],
      },
    ],
    sessionHistory: [],
  }))
}


const mockMultiTabHistoryApis = async (page: Page) => {
  await installMockElectronBridge(page)

  const now = new Date().toISOString()
  await installStateApis(page, createPlaywrightState({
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
      modelReasoningEfforts: { codex: {}, claude: {} },
      providerProfiles: {
        codex: {
          activeProfileId: 'codex-profile-1',
          profiles: [
            { id: 'codex-profile-1', name: 'Codex', apiKey: 'sk-codex', baseUrl: 'https://api.openai.example/v1' },
          ],
        },
        claude: {
          activeProfileId: 'claude-profile-1',
          profiles: [
            { id: 'claude-profile-1', name: 'Claude', apiKey: 'sk-claude', baseUrl: 'https://api.anthropic.example' },
          ],
        },
      },
    },
    updatedAt: now,
    columns: [
      {
        id: 'col-1',
        title: 'Workspace 1',
        provider: 'codex' as const,
        workspacePath: String.raw`d:\Git\chill-vibe`,
        model: 'gpt-5.5',
        layout: createPane(['card-1', 'card-2'], 'card-2', 'pane-1'),
        cards: [
          {
            id: 'card-1',
            title: 'Already Open 1',
            status: 'idle' as const,
            size: 440,
            provider: 'codex' as const,
            model: 'gpt-5.5',
            reasoningEffort: 'medium',
            draft: '',
            messages: [],
          },
          {
            id: 'card-2',
            title: 'Already Open 2',
            status: 'idle' as const,
            size: 440,
            provider: 'codex' as const,
            model: 'gpt-5.5',
            reasoningEffort: 'medium',
            draft: '',
            messages: [],
          },
        ],
      },
    ],
    sessionHistory: [
      {
        id: 'hist-new-tab',
        title: 'History Should Open New Tab',
        sessionId: 'hist-new-tab-session',
        provider: 'codex' as const,
        model: 'gpt-5.5',
        workspacePath: String.raw`d:\Git\chill-vibe`,
        messages: [
          {
            id: 'hist-new-tab-message',
            role: 'assistant' as const,
            content: 'This restored history should be visible immediately.',
            createdAt: now,
          },
        ],
        archivedAt: now,
      },
    ],
  }))
}

const mockHistorySearchApis = async (page: Page) => {
  await installMockElectronBridge(page)
  await installExternalHistoryBridge(page)

  const now = new Date().toISOString()
  await installStateApis(page, createPlaywrightState({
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
      modelReasoningEfforts: { codex: {}, claude: {} },
      providerProfiles: {
        codex: {
          activeProfileId: 'codex-profile-1',
          profiles: [
            { id: 'codex-profile-1', name: 'Codex', apiKey: 'sk-codex', baseUrl: 'https://api.openai.example/v1' },
          ],
        },
        claude: {
          activeProfileId: 'claude-profile-1',
          profiles: [
            { id: 'claude-profile-1', name: 'Claude', apiKey: 'sk-claude', baseUrl: 'https://api.anthropic.example' },
          ],
        },
      },
    },
    updatedAt: now,
    columns: [
      {
        id: 'col-1',
        title: 'Workspace 1',
        provider: 'codex' as const,
        workspacePath: 'd:\\Git\\chill-vibe',
        model: 'gpt-5.5',
        cards: [
          {
            id: 'card-1',
            title: 'Existing Chat',
            status: 'idle' as const,
            size: 440,
            provider: 'codex' as const,
            model: 'gpt-5.5',
            reasoningEffort: 'medium',
            draft: '',
            messages: [],
          },
        ],
      },
    ],
    sessionHistory: [
      {
        id: 'hist-search-1',
        title: 'Release checklist',
        sessionId: 'release-checklist',
        provider: 'codex' as const,
        model: 'gpt-5.5',
        workspacePath: 'd:\\Git\\chill-vibe',
        messages: [
          {
            id: 'message-search-1',
            role: 'assistant' as const,
            content: 'Search the regression details before packaging the build.',
            createdAt: now,
          },
        ],
        archivedAt: now,
      },
      {
        id: 'hist-search-2',
        title: 'Planning sync',
        sessionId: 'planning-sync',
        provider: 'claude' as const,
        model: 'claude-opus-4-7',
        workspacePath: 'd:\\Git\\docs-site',
        messages: [
          {
            id: 'message-search-2',
            role: 'assistant' as const,
            content: 'Review the docs wording after the feature lands.',
            createdAt: now,
          },
        ],
        archivedAt: now,
      },
    ],
  }))

  await page.route('**/api/external-history*', async (route) => {
    await route.fulfill({
      json: {
        sessions: [
          {
            id: 'external-search-1',
            title: 'Imported release prep',
            provider: 'codex',
            model: 'gpt-5.5',
            workspacePath: 'd:\\Git\\chill-vibe',
            messageCount: 12,
            startedAt: '2026-04-08T03:00:00.000Z',
            updatedAt: '2026-04-08T05:00:00.000Z',
          },
          {
            id: 'external-search-2',
            title: 'Claude research thread',
            provider: 'claude',
            model: 'claude-opus-4-1',
            workspacePath: 'd:\\Git\\docs-site',
            messageCount: 8,
            startedAt: '2026-04-07T03:00:00.000Z',
            updatedAt: '2026-04-07T05:00:00.000Z',
          },
        ],
      },
    })
  })
}

const openSessionHistoryMenu = async (page: Page) => {
  // History is the last icon in the actions row; a project-settings button may sit before it.
  await page.locator('.column-actions-main .icon-button').last().click()
  await page.locator('.session-history-menu').waitFor()
}

test('opening session history does not push the pane tabs under the pointer', async ({ page }) => {
  await mockMultiTabHistoryApis(page)
  await page.goto(appUrl)

  const tabBar = page.locator('.pane-tab-bar').first()
  await expect(tabBar).toBeVisible()
  const before = await tabBar.boundingBox()
  if (!before) {
    throw new Error('Expected pane tab bar before opening history')
  }

  await openSessionHistoryMenu(page)

  const after = await tabBar.boundingBox()
  if (!after) {
    throw new Error('Expected pane tab bar after opening history')
  }

  expect(after.y).toBeCloseTo(before.y, 1)
})

test('clicking session history opens the restored chat instead of reactivating an already-open tab', async ({ page }) => {
  await mockMultiTabHistoryApis(page)
  await page.goto(appUrl)

  await expect(page.locator('.pane-tab.is-active')).toContainText('Already Open 2')

  await openSessionHistoryMenu(page)
  await page.locator('.session-history-item', { hasText: 'History Should Open New Tab' }).dblclick()

  await expect(page.locator('.pane-tab.is-active')).toContainText('History Should Open New Tab')
  await expect(page.locator('.pane-tab.is-active')).not.toContainText('Already Open')
  await expect(page.locator('.pane-tab-panel.is-active')).toContainText(
    'This restored history should be visible immediately.',
  )
})

test('restored session card does not use a border flash animation', async ({ page }) => {
  await mockAppApis(page)
  await page.goto(appUrl)
  await page.locator('.card-shell').first().waitFor()

  await openSessionHistoryMenu(page)
  await page.locator('.session-history-item').first().click()

  const firstCard = page.locator('.card-shell').first()
  await expect(firstCard).not.toHaveClass(/is-restored-flash/)
})

test('restored card avoids border flash in light theme', async ({ page }) => {
  await mockAppApis(page)
  await page.goto(appUrl)
  await page.locator('.card-shell').first().waitFor()

  await page.evaluate(() => {
    document.documentElement.setAttribute('data-theme', 'light')
  })

  await openSessionHistoryMenu(page)
  await page.locator('.session-history-item').first().click()

  const firstCard = page.locator('.card-shell').first()
  await expect(firstCard).not.toHaveClass(/is-restored-flash/)
})

test('restored card stays free of border flash after restore settles', async ({ page }) => {
  await mockAppApis(page)
  await page.goto(appUrl)
  await page.locator('.card-shell').first().waitFor()

  await openSessionHistoryMenu(page)
  await page.locator('.session-history-item').first().click()

  const firstCard = page.locator('.card-shell').first()
  await page.waitForTimeout(1500)
  await expect(firstCard).not.toHaveClass(/is-restored-flash/)
})

test('restored session with a short latest reply keeps the latest user prompt visible without forcing a sticky overlay', async ({ page }) => {
  const restoredMessages = [
    ...Array.from({ length: 7 }, (_, index) =>
      createRestoredMessage(index, new Date(Date.UTC(2026, 3, 5, 12, 0, index)).toISOString()),
    ),
    {
      id: 'restored-user-last',
      role: 'user' as const,
      content: 'Keep this prompt visible after restore.',
      createdAt: new Date(Date.UTC(2026, 3, 5, 12, 1, 0)).toISOString(),
    },
    {
      id: 'restored-assistant-last',
      role: 'assistant' as const,
      content: 'Short latest reply so the user prompt should stay sticky instead of dropping to the very bottom.',
      createdAt: new Date(Date.UTC(2026, 3, 5, 12, 1, 1)).toISOString(),
    },
  ]

  await mockAppApis(page, { restoredMessages })
  await page.goto(appUrl)
  await page.locator('.card-shell').first().waitFor()

  await openSessionHistoryMenu(page)
  await page.locator('.session-history-item').first().click()
  await page.locator('[data-renderable-id="restored-user-last"]').waitFor()
  await page.locator('[data-renderable-id="restored-assistant-last"]').waitFor()

  await expect(page.locator('[data-renderable-id="restored-user-last"]')).toContainText(
    'Keep this prompt visible after restore.',
  )
  await expect(page.locator('[data-renderable-id="restored-assistant-last"]')).toBeVisible()
  await expect(page.locator('.message-sticky-overlay')).toHaveCount(0)
})

test('restored session with a very long latest reply still lands on the latest output', async ({ page }) => {
  const restoredMessages = [
    ...Array.from({ length: 7 }, (_, index) =>
      createRestoredMessage(index, new Date(Date.UTC(2026, 3, 5, 12, 0, index)).toISOString()),
    ),
    {
      id: 'restored-user-long-tail',
      role: 'user' as const,
      content: 'This one should still open at the newest output because the final answer is long.',
      createdAt: new Date(Date.UTC(2026, 3, 5, 12, 1, 0)).toISOString(),
    },
    {
      id: 'restored-assistant-long-tail',
      role: 'assistant' as const,
      content: Array.from(
        { length: 72 },
        (_, index) => `Long restored reply line ${index + 1}: ${'detail '.repeat(16)}`,
      ).join('\n\n'),
      createdAt: new Date(Date.UTC(2026, 3, 5, 12, 1, 1)).toISOString(),
    },
  ]

  await mockAppApis(page, { restoredMessages })
  await page.goto(appUrl)
  await page.locator('.card-shell').first().waitFor()

  await openSessionHistoryMenu(page)
  await page.locator('.session-history-item').first().click()
  await page.locator('[data-renderable-id="restored-assistant-long-tail"]').waitFor()

  await expect(page.locator('[data-renderable-id="restored-assistant-long-tail"]')).toBeVisible()

  await expect
    .poll(async () => (await readMessageListMetrics(page)).distanceToBottom)
    .toBeLessThanOrEqual(1)
})

test('bringing a background tab to the front scrolls its message list to the latest message', async ({ page }) => {
  await mockBackgroundTabApis(page)
  await page.goto(appUrl)
  await page.locator('.card-shell').first().waitFor()

  await page.locator('.pane-tab', { hasText: 'Background Chat' }).click()

  await expect
    .poll(async () => (await readMessageListMetrics(page)).distanceToBottom)
    .toBeLessThanOrEqual(1)
})



test('restoring session history queues persistence instead of immediate full-state save', async ({ page }) => {
  await mockAppApis(page, {
    restoredMessages: Array.from({ length: 80 }, (_, index) => ({
      id: `restored-save-path-${index + 1}`,
      role: index % 2 === 0 ? ('user' as const) : ('assistant' as const),
      content: `Restored save path message ${index + 1}`,
      createdAt: new Date(Date.UTC(2026, 3, 5, 15, 0, index)).toISOString(),
    })),
  })
  await page.addInitScript(() => {
    window.addEventListener('DOMContentLoaded', () => {
      const api = window.electronAPI
      if (!api) return
      const originalSaveState = api.saveState
      const originalQueueStateSave = api.queueStateSave
      let saveCount = 0
      let queueCount = 0
      api.saveState = async (state) => {
        saveCount += 1
        return originalSaveState?.(state)
      }
      api.queueStateSave = (state) => {
        queueCount += 1
        return originalQueueStateSave?.(state)
      }
      Object.defineProperty(window, '__historyRestorePersistenceCalls', {
        configurable: true,
        value: {
          read: () => ({ saveCount, queueCount }),
        },
      })
    })
  })

  await page.goto(appUrl)
  await page.locator('.card-shell').first().waitFor()

  await openSessionHistoryMenu(page)
  await page.locator('.session-history-item').first().click()
  await expect(page.locator('.pane-tab.is-active')).toContainText('Old Session')

  await expect
    .poll(() =>
      page.evaluate(() =>
        (window as typeof window & {
          __historyRestorePersistenceCalls?: { read: () => { saveCount: number; queueCount: number } }
        }).__historyRestorePersistenceCalls?.read() ?? { saveCount: -1, queueCount: -1 },
      ),
    )
    .toEqual({ saveCount: 0, queueCount: 1 })
})

test('opening a large session history keeps the pane responsive', async ({ page }) => {
  const restoredMessages = Array.from({ length: 900 }, (_, index) => ({
    id: `restored-large-${index + 1}`,
    role: index % 2 === 0 ? ('user' as const) : ('assistant' as const),
    content: `Large restored message ${index + 1}: ${'detail '.repeat(80)}`,
    createdAt: new Date(Date.UTC(2026, 3, 5, 14, Math.floor(index / 60), index % 60)).toISOString(),
    meta: index % 5 === 0
      ? {
          provider: 'codex',
          kind: 'command',
          itemId: `large-command-${index + 1}`,
          structuredData: JSON.stringify({
            itemId: `large-command-${index + 1}`,
            status: 'completed',
            command: 'pnpm test',
            output: 'x'.repeat(20_000),
            exitCode: 0,
          }),
        }
      : undefined,
  }))

  await mockAppApis(page, { restoredMessages })
  await page.goto(appUrl)
  await page.locator('.card-shell').first().waitFor()

  await openSessionHistoryMenu(page)
  await page.locator('.session-history-item').first().click()

  await expect(page.locator('.pane-tab.is-active')).toContainText('Old Session')
  await expect(page.locator('.pane-add-tab')).toBeEnabled()
  await page.locator('.pane-add-tab').click({ timeout: 1000 })
  await expect(page.locator('.pane-tab.is-active')).not.toContainText('Old Session')

  const composer = page.locator('.pane-tab-panel.is-active .composer textarea')
  await expect(composer).toBeFocused({ timeout: 1000 })
  await page.keyboard.type('responsive after large history restore')
  await expect(composer).toHaveValue('responsive after large history restore')
})

for (const mode of ['folded', 'outside-tail', 'title'] as const) {
  test(`history body hit restores ${mode} without losing the latest turns`, async ({ page }) => {
    await mockAppApis(page)
    await page.goto(appUrl)
    await page.locator('.card-shell').first().waitFor()
    await page.evaluate((mode) => {
      const api = window.electronAPI!
      const createdAt = '2026-12-14T10:00:00.000Z'
      const entry = {
        id: 'deep-hit', title: '导出位置', provider: 'codex' as const,
        model: 'gpt-5.5', workspacePath: 'd:/Git/chill-vibe', archivedAt: createdAt,
        messageCount: 180, messages: [], messagesPreview: true,
      }
      const target = {
        id: 'rebuilt', role: 'assistant' as const, createdAt, content: '窄屏时，把导出放进更多菜单。',
      }
      api.listInternalSessionHistory = async ({ query }) => ({
        entries: query ? [{ ...entry, hit: { messageId: 'original', createdAt, before: '', match: '窄屏', after: '时，把导出放进更多菜单。' } }] : [],
        total: query ? 1 : 0, maintenance: { phase: 'complete', processed: 1, skipped: 0 },
      })
      api.hideInternalSessionHistory = async () => {}
      api.loadSessionHistoryEntry = async ({ hit, restoreCardId }) => {
        document.body.dataset.restoreCard = restoreCardId ?? ''
        return ({
        entry: {
          ...entry, messagesPreview: false,
          messages: Array.from({ length: 180 }, (_, index) => {
            if (index === 55 && mode !== 'outside-tail') return target
            if (index === 115) return { id: 'boundary', role: 'user' as const, createdAt, content: '/compact', meta: { compactBoundary: 'true' } }
            return { id: 'turn-' + index, role: 'assistant' as const, createdAt, content: '第 ' + index + ' 条记录' }
          }),
        },
        ...(mode === 'outside-tail' && hit ? { focusMessage: target } : {}),
      })
      }
    }, mode)
    await openSessionHistoryMenu(page)
    await page.locator('.session-history-search').fill('窄屏')
    await expect(page.locator('.session-history-hit mark')).toHaveText('窄屏')
    if (mode === 'title') await page.locator('.session-history-title').click()
    else await page.locator('.session-history-hit').click()
    const chat = page.locator('.pane-tab-panel.is-active .message-list')
    const message = chat.locator('[data-renderable-id="rebuilt"]')
    await expect(chat.locator('[data-renderable-id="turn-179"]')).toHaveCount(1)
    await expect(page.locator('body')).toHaveAttribute('data-restore-card', /.+/, {timeout:1500})
    if (mode === 'title') {
      await expect(message).toHaveCount(0)
    } else {
      await expect(message).toBeInViewport()
      await expect(message).toContainText('窄屏时，把导出放进更多菜单。')
      await page.waitForTimeout(800) // PaneView normally pins the new tab again through 720 ms.
      await expect(message).toBeInViewport()
      await expect.poll(async () => (await readMessageListMetrics(page)).distanceToBottom).toBeGreaterThan(200)
      await chat.evaluate(node => { node.scrollTop = node.scrollHeight })
      await expect(chat.locator('[data-renderable-id="turn-179"]')).toBeInViewport()
    }
  })
}

test('session history search filters internal entries by message content and shows a no-match empty state', async ({
  page,
}) => {
  await mockHistorySearchApis(page)
  await page.goto(appUrl)
  await page.evaluate(() => {
    window.electronAPI!.listInternalSessionHistory = async () => ({
      entries:[], total:0, maintenance:{phase:'complete',processed:0,skipped:0},
    })
  })
  await page.locator('.card-shell').first().waitFor()

  await openSessionHistoryMenu(page)

  const searchInput = page.getByLabel('搜索会话历史')
  await searchInput.fill('regression details')

  const historyItems = page.locator('.session-history-item')
  await expect(historyItems).toHaveCount(1)
  await expect(historyItems.first()).toContainText('Release checklist')

  await searchInput.fill('missing-history-term')
  await expect(historyItems).toHaveCount(0)
  await expect(page.locator('.session-history-empty')).toContainText('没有匹配的历史会话')
})

test('session history search filters external entries by summary metadata and shows a no-match empty state', async ({
  page,
}) => {
  await mockHistorySearchApis(page)
  await page.goto(appUrl)
  await page.locator('.card-shell').first().waitFor()

  await openSessionHistoryMenu(page)
  await page.getByRole('button', { name: '外部历史' }).click()

  const historyItems = page.locator('.session-history-item')
  await expect(historyItems).toHaveCount(2)

  const searchInput = page.getByLabel('搜索会话历史')
  await searchInput.fill('docs-site')

  await expect(historyItems).toHaveCount(1)
  await expect(historyItems.first()).toContainText('Claude research thread')

  await searchInput.fill('missing-external-history')
  await expect(historyItems).toHaveCount(0)
  await expect(page.locator('.session-history-empty')).toContainText('没有匹配的外部会话')
})

test('permanent deletion supports cancel, retry and archived rows', async ({ page }) => {
  await mockMultiTabHistoryApis(page)
  await page.goto(appUrl)
  await page.evaluate(() => {
    const api = window.electronAPI!
    const deleted = new Set<string>()
    let failed = false
    api.deleteInternalSessionHistory = async ({ entryId }) => {
      if (!failed) {
        failed = true
        throw new Error('busy')
      }
      deleted.add(entryId)
      document.body.dataset.deleted = [...deleted].join(',')
    }
    api.listInternalSessionHistory = async req => ({
      maintenance: { phase: 'complete', processed: 2, skipped: 0 }, total: 2,
      entries: req.includeArchived ? ['manual-chat', 'idle-old'].filter(id => !deleted.has(id)).map(id => ({
        id, title: id, provider: 'codex' as const, model: 'gpt-5.5', workspacePath: req.workspacePath,
        ...(id === 'manual-chat' ? { archiveKind: 'manual' as const } : {}),
        messages: [], messagesPreview: true, archivedAt: new Date().toISOString(),
      })) : [],
    })
  })
  await openSessionHistoryMenu(page)
  const remove = async (title: string, accept = true, archived = false) => {
    const row = page.locator('.session-history-item', { hasText: title })
    await row.click({ button: 'right' })
    const menu = page.locator('.session-history-context-menu')
    await expect(menu.getByRole('menuitem')).toHaveCount(archived ? 1 : 2)
    const dialog = page.waitForEvent('dialog')
    const click = menu.getByRole('menuitem', { name: '永久删除' }).click()
    const prompt = await dialog
    const message = prompt.message()
    await (accept ? prompt.accept() : prompt.dismiss())
    await click
    expect(message).toContain(title)
    return row
  }
  const title = 'History Should Open New Tab'
  await expect(await remove(title, false)).toBeVisible()
  await expect(await remove(title)).toBeVisible()
  await expect(page.locator('.session-history-menu')).toContainText('删除失败')
  await expect(await remove(title)).toHaveCount(0)
  await page.getByRole('checkbox', { name: '包含归档对话' }).check()
  for (const id of ['manual-chat', 'idle-old']) {
    await expect(await remove(id, true, true)).toHaveCount(0)
  }
  await expect(page.locator('body')).toHaveAttribute('data-deleted', 'hist-new-tab,manual-chat,idle-old')
})

test('right-click archives without deleting, opt-in search finds it and restores it', async ({ page }) => {
  await mockMultiTabHistoryApis(page)
  await page.goto(appUrl)
  await page.evaluate(() => {
    const api = window.electronAPI!
    let archived = false
    api.archiveHistoryEntry = async id => { archived = id === 'hist-new-tab' }
    api.listInternalSessionHistory = async req => ({
      maintenance:{phase:'idle',processed:1,skipped:0},total:1,
      entries: archived && req.includeArchived ? [{id:'hist-new-tab',title:'History Should Open New Tab',
        provider:'codex', model:'gpt-5.5', workspacePath:req.workspacePath,archiveKind:'manual',
        messages:[],messagesPreview:true,archivedAt:new Date().toISOString()}] : [],
    })
    api.loadSessionHistoryEntry = async () => ({ entry: {id:'hist-new-tab',title:'History Should Open New Tab',
      provider:'codex',model:'gpt-5.5',workspacePath:'d:/Git/chill-vibe',messages:[{id:'one',role:'user',
        content:'restored archive',createdAt:new Date().toISOString()}],archivedAt:new Date().toISOString()} })
    api.finishArchiveRestore = async receipt => {
      if (receipt.kind === 'chat') document.body.dataset.finished = receipt.entryId
    }
  })
  await openSessionHistoryMenu(page)

  const doomed = page.locator('.session-history-item', { hasText: 'History Should Open New Tab' })
  await expect(doomed).toHaveCount(1)

  await doomed.click({ button: 'right' })

  // The right-click must not fall through to the restore handler.
  await expect(page.locator('.session-history-menu')).toBeVisible()
  const contextMenu = page.locator('.session-history-context-menu')
  await expect(contextMenu).toBeVisible()

  page.once('dialog', (dialog) => {
    void dialog.accept()
  })
  await contextMenu.getByRole('menuitem',{name:'归档此条会话'}).click({timeout:2500})

  await expect(doomed).toHaveCount(0)
  await expect(contextMenu).toHaveCount(0)
  const checkbox = page.getByRole('checkbox',{name:'包含归档对话'})
  await expect(checkbox).not.toBeChecked()
  await page.getByLabel('搜索会话历史').fill('history')
  await checkbox.check()
  await expect(doomed).toContainText('已归档')
  await checkbox.uncheck()
  await expect(doomed).toHaveCount(0)
  await checkbox.check()
  await doomed.click()
  await expect(page.locator('body')).toHaveAttribute('data-finished','hist-new-tab')
})

for (const stage of ['load', 'save', 'cleanup'] as const) {
  test('archive restore reports failure at ' + stage, async ({ page }) => {
    await mockMultiTabHistoryApis(page)
    await page.goto(appUrl)
    await page.evaluate(stage => {
      const api = window.electronAPI!
      const time = new Date().toISOString()
      const base = {id:'idle-review',title:'Archive preview',provider:'codex' as const, model:'gpt-5.5',
        workspacePath:'d:/Git/chill-vibe', archivedAt:time}
      api.listInternalSessionHistory = async req => ({
        maintenance:{phase:'complete',processed:1,skipped:0},total:1,
        entries:req.includeArchived ? [{...base,messages:[],messagesPreview:true}] : [],
      })
      api.loadSessionHistoryEntry = async () => {
        if (stage === 'load') throw new Error('simulated read failure')
        return {entry:{...base,messages:[{id:'test',role:'user',content:'restored test',createdAt:time}]}}
      }
      if (stage === 'save') api.saveState = async () => { throw new Error('simulated save failure') }
      api.finishArchiveRestore = async () => {
        document.body.dataset.cleanup = 'yes'
        throw new Error('simulated cleanup failure')
      }
    }, stage)
    await openSessionHistoryMenu(page)
    await page.getByRole('checkbox',{name:'包含归档对话'}).check()
    await page.locator('.session-history-item',{hasText:'Archive preview'}).click()
    const notice = page.getByRole('alert')
    await expect(notice).toContainText({load:'会话恢复失败',save:'会话已打开，但保存失败',cleanup:'会话已保存，但归档清理未完成'}[stage])
    expect(await page.locator('body').getAttribute('data-cleanup')).toBe(stage === 'cleanup' ? 'yes' : null)
    await notice.getByRole('button').click()
    await expect(notice).toHaveCount(0)
  })
}

test('archive search automatically continues past false candidates, then offers older matches', async ({page}) => {
  await mockMultiTabHistoryApis(page)
  await page.goto(appUrl)
  await page.evaluate(() => {
    window.electronAPI!.listInternalSessionHistory = async req => {
      const offset = req.candidateOffset ?? 0
      const count = !req.includeArchived || req.query !== 'abcd' || !offset ? 0 : offset === 100 ? 100 : 1
      return {
        entries:Array.from({length:count}, (_,i)=>({id:'idle-'+(offset+i),title:'found '+(offset+i),
          provider:'codex' as const,model:'gpt-5.5',workspacePath:req.workspacePath,messages:[],
          messagesPreview:true,archivedAt:new Date().toISOString()})),
        nextCandidateOffset:req.includeArchived && req.query === 'abcd' && offset < 200 ? offset+100 : undefined,
        total:count,maintenance:{phase:'complete',processed:1,skipped:0},
      }
    }
  })
  await openSessionHistoryMenu(page)
  await page.getByRole('checkbox',{name:'包含归档对话'}).check()
  await page.getByLabel('搜索会话历史').fill('abcd')
  await expect(page.locator('.session-history-item',{hasText:'found 100'})).toHaveCount(1)
  await page.getByRole('button',{name:'查找更早的会话'}).click()
  await expect(page.locator('.session-history-item',{hasText:'found 200'})).toHaveCount(1)
  await page.getByRole('checkbox',{name:'包含归档对话'}).uncheck()
  await expect(page.locator('.session-history-item',{hasText:'found 200'})).toHaveCount(0)
})

test('archive search distinguishes an unavailable catalog from no matches and allows retry', async ({page}) => {
  await mockHistorySearchApis(page)
  await page.goto(appUrl)
  await page.evaluate(() => {
    let failed = false
    window.electronAPI!.listInternalSessionHistory = async req => {
      if (req.query && !failed) {
        failed = true
        throw new Error('simulated read error')
      }
      return { entries:[], total:0, maintenance:{phase:'complete',processed:0,skipped:0} }
    }
  })
  await openSessionHistoryMenu(page)
  await page.getByLabel('搜索会话历史').fill('absent-keyword')
  const retry = page.getByRole('button',{name:'历史加载失败，点击重试'})
  await expect(retry).toBeVisible({timeout:2500})
  await expect(page.getByText('没有匹配的历史会话')).toHaveCount(0)
  await retry.click()
  await expect(page.locator('.session-history-empty')).toContainText('没有匹配的历史会话')
})

test('archive search pauses after two empty candidate batches, without reporting a false negative', async ({page}) => {
  await mockMultiTabHistoryApis(page)
  await page.goto(appUrl)
  await page.evaluate(() => {
    window.electronAPI!.listInternalSessionHistory = async req => {
      const offset = req.candidateOffset ?? 0
      if (req.query) document.body.dataset.offset = String(offset)
      return {
        entries:offset !== 200 ? [] : [{id:'idle-last',title:'Earlier chat',provider:'codex' as const,
          model:'gpt-5.5',workspacePath:req.workspacePath,messages:[],messagesPreview:true,archivedAt:new Date().toISOString()}],
        nextCandidateOffset:req.query && offset < 200 ? offset + 100 : undefined, total:offset === 200 ? 1 : 0,
        maintenance:{phase:'complete',processed:1,skipped:0},
      }
    }
  })
  await openSessionHistoryMenu(page)
  await page.getByRole('checkbox',{name:'包含归档对话'}).check()
  await page.getByLabel('搜索会话历史').fill('long-query')
  const more = page.getByRole('button',{name:'查找更早的会话'})
  await expect(more).toBeVisible({ timeout:2500 })
  await expect(page.locator('body')).toHaveAttribute('data-offset','100')
  await expect(page.getByText('没有匹配的历史会话')).toHaveCount(0)
  await more.click()
  await expect(page.locator('.session-history-item',{hasText:'Earlier chat'})).toBeVisible()
})

test('cancelling the archive confirmation keeps the history session', async ({ page }) => {
  await mockMultiTabHistoryApis(page)
  await page.goto(appUrl)

  await openSessionHistoryMenu(page)

  const entry = page.locator('.session-history-item', { hasText: 'History Should Open New Tab' })
  await entry.click({ button: 'right' })

  page.once('dialog', (dialog) => {
    void dialog.dismiss()
  })
  const menu = page.locator('.session-history-context-menu')
  await expect(menu.getByRole('menuitem', { name: '永久删除', exact: true })).toBeVisible()
  await menu.getByRole('menuitem', { name: '归档此条会话', exact: true }).click()

  await expect(entry).toHaveCount(1)
})

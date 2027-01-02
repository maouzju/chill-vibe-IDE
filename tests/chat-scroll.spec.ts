import { expect, test, type Page } from '@playwright/test'

import type { AppState, ChatMessage } from '../shared/schema.ts'
import { installMockElectronBridge } from './electron-bridge.ts'
import { createPlaywrightState } from './playwright-state.ts'
import { appUrl } from './playwright-app-url.ts'

type ThemeName = 'dark' | 'light'

const getActivePaneMessageList = (page: Page) =>
  page.locator('.pane-tab-panel.is-active .message-list').first()

const getActiveComposerTextarea = (page: Page) =>
  page.locator('.pane-tab-panel.is-active .composer textarea')

const createHistoryMessage = (index: number): ChatMessage => ({
  id: `message-${index + 1}`,
  role: index % 2 === 0 ? 'assistant' : 'user',
  content: `${index % 2 === 0 ? 'Assistant' : 'User'} message ${index + 1}: ${'detail '.repeat(36)}`,
  createdAt: new Date(Date.UTC(2026, 3, 5, 12, 0, index)).toISOString(),
  meta: index % 2 === 0 ? { provider: 'codex' } : undefined,
})

const createState = (theme: ThemeName, historySize = 28): AppState => createPlaywrightState({
  version: 1,
  settings: {
    language: 'en',
    theme,
    activeTopTab: 'ambience',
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
  updatedAt: new Date('2026-04-05T12:10:00.000Z').toISOString(),
  columns: [
    {
      id: 'col-1',
      title: 'Workspace 1',
      provider: 'codex',
      workspacePath: 'd:\\Git\\chill-vibe',
      model: 'gpt-5.5',
      cards: [
        {
          id: 'card-1',
          title: 'Feature Chat',
          status: 'idle',
          size: 560,
          provider: 'codex',
          model: 'gpt-5.5',
          reasoningEffort: 'medium',
          draft: '',
          messages: Array.from({ length: historySize }, (_, index) => createHistoryMessage(index)),
        },
      ],
    },
  ],
})

const installMockApis = async (page: Page, theme: ThemeName) => {
  await installMockElectronBridge(page)

  let state = createState(theme)
  let chatRequestCount = 0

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

  await page.route('**/api/chat/message', async (route) => {
    chatRequestCount += 1
    await route.fulfill({
      status: 500,
      json: { message: 'blocked by scroll regression test' },
    })
  })

  return {
    readChatRequestCount: () => chatRequestCount,
  }
}

const installMockStreamingApis = async (page: Page, theme: ThemeName, historySize = 28) => {
  await page.addInitScript(() => {
    class MockEventSource {
      static instances = []
      url
      withCredentials = false
      listeners = new Map()
      onerror = null

      constructor(url) {
        this.url = url
        MockEventSource.instances.push(this)
      }

      addEventListener(eventName, listener) {
        const existing = this.listeners.get(eventName) ?? []
        existing.push(listener)
        this.listeners.set(eventName, existing)
      }

      removeEventListener(eventName, listener) {
        const existing = this.listeners.get(eventName)
        if (!existing) {
          return
        }

        this.listeners.set(
          eventName,
          existing.filter((candidate) => candidate !== listener),
        )
      }

      close() {}

      emit(eventName, data) {
        const event = new MessageEvent(eventName, {
          data: JSON.stringify(data),
        })
        for (const listener of this.listeners.get(eventName) ?? []) {
          listener(event)
        }
      }
    }

    Object.defineProperty(window, 'EventSource', {
      configurable: true,
      writable: true,
      value: MockEventSource,
    })

    window.__chatScrollTest = {
      emit(eventName, data, index = 0) {
        const source = MockEventSource.instances[index]
        if (!source) {
          throw new Error(`No mock chat stream at index ${index}`)
        }
        source.emit(eventName, data)
      },
      sourceCount() {
        return MockEventSource.instances.length
      },
    }
  })

  await installMockElectronBridge(page)

  let state = createState(theme, historySize)
  let chatRequestCount = 0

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

  await page.route('**/api/chat/message', async (route) => {
    chatRequestCount += 1
    await route.fulfill({
      json: { streamId: `stream-${chatRequestCount}` },
    })
  })

  return {
    readChatRequestCount: () => chatRequestCount,
  }
}

const readScrollMetrics = async (page: Page) =>
  getActivePaneMessageList(page).evaluate((node) => ({
    scrollTop: node.scrollTop,
    maxScrollTop: Math.max(node.scrollHeight - node.clientHeight, 0),
    distanceToBottom: Math.max(node.scrollHeight - node.clientHeight - node.scrollTop, 0),
  }))

const createEditFiles = (count: number) =>
  Array.from({ length: count }, (_, index) => ({
    path: `src/generated/file-${index + 1}.ts`,
    kind: 'modified' as const,
    addedLines: 20 + index,
    removedLines: 4,
    patch: [
      `diff --git a/src/generated/file-${index + 1}.ts b/src/generated/file-${index + 1}.ts`,
      `--- a/src/generated/file-${index + 1}.ts`,
      `+++ b/src/generated/file-${index + 1}.ts`,
      '@@ -1,2 +1,22 @@',
      '-export const before = true',
      `+export const after${index + 1} = true`,
      ...Array.from({ length: 18 }, (_entry, lineIndex) => `+const line${lineIndex + 1} = ${index + lineIndex + 1}`),
    ].join('\n'),
  }))

const readMockStreamSourceCount = async (page: Page) =>
  page.evaluate(
    () =>
      (
        window as typeof window & {
          __chatScrollTest?: {
            sourceCount: () => number
          }
        }
      ).__chatScrollTest?.sourceCount() ?? 0,
  )

const emitMockStreamEvent = async (
  page: Page,
  eventName: string,
  data: unknown,
  index = 0,
) => {
  await page.evaluate(
    ([nextEventName, nextData, nextIndex]) => {
      ;(
        window as typeof window & {
          __chatScrollTest?: {
            emit: (eventName: string, data: unknown, index?: number) => void
          }
        }
      ).__chatScrollTest?.emit(nextEventName, nextData, nextIndex)
    },
    [eventName, data, index] as const,
  )
}

for (const theme of ['dark', 'light'] as const) {
  test(`streaming preserves the row under the wheel in a windowed chat in ${theme} theme`, async ({ page }) => {
    await installMockStreamingApis(page, theme, 1204)
    await page.goto(appUrl)
    const list = getActivePaneMessageList(page)
    const composer = getActiveComposerTextarea(page)
    await composer.fill('Continue this conversation')
    await page.getByRole('button', { name: /send/i }).click()
    await expect.poll(() => readMockStreamSourceCount(page)).toBe(1)
    await emitMockStreamEvent(page, 'assistant_message', { itemId: 'first', content: 'Starting work' })
    await expect(list).toContainText('Starting work')
    await page.evaluate(() => document.documentElement.setAttribute('data-shared-scroll-paint', ''))
    await composer.focus()
    await list.hover()
    const before = await readScrollMetrics(page)
    await page.mouse.wheel(0, -400)
    await expect.poll(async () => (await readScrollMetrics(page)).scrollTop).toBeCloseTo(before.scrollTop - 400, 0)
    const id = await list.evaluate(node => {
      const middle = node.getBoundingClientRect().top + node.clientHeight / 2
      return Array.from(node.querySelectorAll<HTMLElement>('[data-renderable-id]'))
        .find(entry => entry.getBoundingClientRect().bottom > middle)?.dataset.renderableId
    })
    const row = list.locator(`[data-renderable-id="${id}"]`)
    await expect(row).toBeInViewport()
    const top = await row.evaluate(el => el.getBoundingClientRect().top)
    await emitMockStreamEvent(page, 'activity', {
      itemId: 'check', kind: 'command', status: 'completed', command: 'git status', output: 'clean', exitCode: 0,
    })
    await expect(list).toContainText('git status')
    expect(await row.evaluate(el => el.getBoundingClientRect().top)).toBeCloseTo(top, 0)
    await page.mouse.wheel(0, -100)
    await expect.poll(() => row.evaluate(el => el.getBoundingClientRect().top)).toBeCloseTo(top + 100, 0)
    await emitMockStreamEvent(page, 'assistant_message', { itemId: 'next', content: 'Still working' })
    await expect(list).toContainText('Still working')
    expect(await row.evaluate(el => el.getBoundingClientRect().top)).toBeCloseTo(top + 100, 0)
    await page.mouse.wheel(0, 5000)
    await expect.poll(async () => (await readScrollMetrics(page)).distanceToBottom).toBeLessThanOrEqual(1)
    await emitMockStreamEvent(page, 'delta', { content: 'Following again '.repeat(250) })
    await expect(list).toContainText('Following again')
    await expect.poll(async () => (await readScrollMetrics(page)).distanceToBottom).toBeLessThanOrEqual(1)
  })

  test(`streaming leaves tools open while reading them in ${theme} theme`, async ({ page }) => {
    await installMockStreamingApis(page, theme)
    await page.goto(appUrl)
    const list = getActivePaneMessageList(page)
    await getActiveComposerTextarea(page).fill('Check files')
    await page.getByRole('button', { name: /send/i }).click()
    await expect.poll(() => readMockStreamSourceCount(page)).toBe(1)
    for (let i = 0; i < 20; i++) {
      await emitMockStreamEvent(page, 'activity', {
        itemId: `check-${i}`, kind: 'command', status: 'completed', command: `git show file-${i}`, output: 'clean', exitCode: 0,
      })
    }
    const stack = list.locator('.structured-command-stack')
    await expect(stack).toContainText('file-19')
    await list.hover()
    await page.mouse.wheel(0, -100)
    await expect.poll(async () => (await readScrollMetrics(page)).distanceToBottom).toBeGreaterThan(90)
    await expect(stack).toBeInViewport()
    const first = stack.locator('.structured-command-inline-row').first()
    const firstText = await first.textContent()
    await emitMockStreamEvent(page, 'activity', {
      itemId: 'more', kind: 'command', status: 'completed', command: 'git show extra', output: 'clean', exitCode: 0,
    })
    await expect(stack).toContainText('git show extra')
    expect(await first.textContent()).toBe(firstText)
    await emitMockStreamEvent(page, 'assistant_message', { itemId: 'reply', content: 'Finished checking' })
    await expect(list).toContainText('Finished checking')
    await emitMockStreamEvent(page, 'done', {})
    await expect(page.locator('.card-shell.is-streaming')).toHaveCount(0)
    await expect(stack).toBeInViewport()
    await page.mouse.wheel(0, 3000)
    await expect(stack).toHaveCount(0)
    await expect.poll(async () => (await readScrollMetrics(page)).distanceToBottom).toBeLessThanOrEqual(1)
  })

  test(`wheel and final command in one frame defer folding until bottom in ${theme} theme`, async ({ page }) => {
    await installMockStreamingApis(page, theme)
    await page.goto(appUrl)
    const list = getActivePaneMessageList(page)
    await getActiveComposerTextarea(page).fill('Run checks')
    await page.getByRole('button', { name: /send/i }).click()
    await expect.poll(() => readMockStreamSourceCount(page)).toBe(1)
    await emitMockStreamEvent(page, 'activity', {
      itemId: 'first', kind: 'command', status: 'completed', command: 'git status', exitCode: 0,
    })
    const stack = list.locator('.structured-command-stack')
    await expect(stack).toContainText('git status')
    await list.hover()
    const before = await readScrollMetrics(page)
    await list.evaluate(node => {
      node.addEventListener('wheel', () => {
        const stream = (window as typeof window & { __chatScrollTest: { emit: (name: string, data: unknown) => void } }).__chatScrollTest
        stream.emit('activity', { itemId: 'last', kind: 'command', status: 'completed', command: 'git diff', exitCode: 0 })
        stream.emit('done', {})
      }, { once: true })
    })
    await page.mouse.wheel(0, -60)
    await expect(page.locator('.card-shell.is-streaming')).toHaveCount(0)
    await expect(stack).toContainText('git diff')
    await expect.poll(async () => (await readScrollMetrics(page)).scrollTop).toBeCloseTo(before.scrollTop - 60, 0)
    await page.mouse.wheel(0, 3000)
    await expect.poll(async () => (await readScrollMetrics(page)).distanceToBottom).toBeLessThanOrEqual(1)
    await expect(stack).toHaveCount(0)
    await list.locator('.structured-group-summary-row').click()
    await expect(stack).toContainText('git diff')
  })

  test(`wheel up takes priority before native scroll lands during output in ${theme} theme`, async ({ page }) => {
    await installMockStreamingApis(page, theme)
    await page.goto(appUrl)
    const list = getActivePaneMessageList(page)
    await getActiveComposerTextarea(page).fill('Start a reply')
    await page.getByRole('button', { name: /send/i }).click()
    await expect.poll(() => readMockStreamSourceCount(page)).toBe(1)
    await expect.poll(async () => (await readScrollMetrics(page)).distanceToBottom).toBeLessThanOrEqual(1)
    const before = await readScrollMetrics(page)
    // Hold back the native displacement so a stream commit wins the race with scroll.
    await list.evaluate(node => node.dispatchEvent(new WheelEvent('wheel', { bubbles: true, deltaY: -100 })))
    await emitMockStreamEvent(page, 'delta', { content: 'Concurrent output '.repeat(300) })
    await expect.poll(async () => (await readScrollMetrics(page)).maxScrollTop).toBeGreaterThan(before.maxScrollTop + 100)
    expect((await readScrollMetrics(page)).scrollTop).toBeCloseTo(before.scrollTop, 0)
    await list.hover()
    await page.mouse.wheel(0, -100)
    await expect.poll(async () => (await readScrollMetrics(page)).scrollTop).toBeCloseTo(before.scrollTop - 100, 0)
  })

  test(`zoom, horizontal and nested scrolling leave output following in ${theme} theme`, async ({ page }) => {
    await installMockStreamingApis(page, theme)
    await page.goto(appUrl)
    const list = getActivePaneMessageList(page)
    await getActiveComposerTextarea(page).fill('Start a reply')
    await page.getByRole('button', { name: /send/i }).click()
    await expect.poll(() => readMockStreamSourceCount(page)).toBe(1)
    await expect.poll(async () => (await readScrollMetrics(page)).distanceToBottom).toBeLessThanOrEqual(1)
    await list.evaluate(node => {
      node.dispatchEvent(new WheelEvent('wheel', { bubbles: true, ctrlKey: true, deltaY: -100 }))
      node.dispatchEvent(new WheelEvent('wheel', { bubbles: true, deltaX: 100, deltaY: -2 }))
      const nested = document.createElement('div')
      nested.style.cssText = 'position:absolute;width:80px;height:40px;overflow:auto'
      nested.innerHTML = '<div style="height:300px"></div>'
      node.append(nested)
      nested.scrollTop = 100
      if (nested.scrollTop !== 100) throw new Error('Nested fixture must be able to scroll up')
      nested.dispatchEvent(new WheelEvent('wheel', { bubbles: true, deltaY: -50 }))
      nested.remove()
    })
    const before = await readScrollMetrics(page)
    await emitMockStreamEvent(page, 'delta', { content: 'Still following '.repeat(300) })
    await expect.poll(async () => (await readScrollMetrics(page)).maxScrollTop).toBeGreaterThan(before.maxScrollTop + 100)
    await expect.poll(async () => (await readScrollMetrics(page)).distanceToBottom).toBeLessThanOrEqual(1)
  })

  test(`opening a pane respects an immediate small scroll up in ${theme} theme`, async ({ page }) => {
    await installMockApis(page, theme)
    // Move after the initial pin but before the pane's delayed layout retries.
    await page.addInitScript(() => {
      const observer = new MutationObserver(() => {
        const list = document.querySelector<HTMLElement>('.pane-tab-panel.is-active .message-list')
        if (!list || list.scrollTop < 100) return
        observer.disconnect()
        window.setTimeout(() => {
          list.dispatchEvent(new WheelEvent('wheel', { deltaY: -1, bubbles: true }))
          list.scrollTop -= 1
          list.dataset.readerTop = String(list.scrollTop)
          list.style.paddingBottom = '300px'
          window.setTimeout(() => { list.dataset.settled = 'true' }, 800)
        }, 100)
      })
      observer.observe(document, { subtree: true, childList: true })
    })
    await page.goto(appUrl)
    const list = getActivePaneMessageList(page)
    await expect(list).toHaveAttribute('data-settled', 'true')
    expect(await list.evaluate(node => node.scrollTop - Number(node.dataset.readerTop))).toBe(0)
  })

  test(`layout shrink cannot resume following after scrolling up in ${theme} theme`, async ({ page }) => {
    await installMockStreamingApis(page, theme)
    await page.goto(appUrl)
    const list = getActivePaneMessageList(page)
    await getActiveComposerTextarea(page).fill('Start a reply')
    await page.getByRole('button', { name: /send/i }).click()
    await expect.poll(() => readMockStreamSourceCount(page)).toBe(1)
    await expect.poll(async () => (await readScrollMetrics(page)).distanceToBottom).toBeLessThanOrEqual(1)
    // Model a temporary block at the end of a reply collapsing during reading.
    await list.evaluate(node => {
      node.style.paddingBottom = '300px'
      node.scrollTop = node.scrollHeight
    })
    await list.hover()
    await page.mouse.wheel(0, -100)
    await expect.poll(async () => (await readScrollMetrics(page)).distanceToBottom).toBe(100)
    await list.evaluate(node => { node.style.paddingBottom = '' })
    await expect.poll(async () => (await readScrollMetrics(page)).distanceToBottom).toBeLessThanOrEqual(1)
    const before = await readScrollMetrics(page)
    await emitMockStreamEvent(page, 'delta', { content: 'More output '.repeat(300) })
    await expect.poll(async () => (await readScrollMetrics(page)).maxScrollTop).toBeGreaterThan(before.maxScrollTop + 100)
    expect((await readScrollMetrics(page)).scrollTop).toBeCloseTo(before.scrollTop, 0)

    await page.mouse.wheel(0, 2000)
    await expect.poll(async () => (await readScrollMetrics(page)).distanceToBottom).toBe(0)
    await page.mouse.wheel(0, -1)
    await expect.poll(async () => (await readScrollMetrics(page)).distanceToBottom).toBe(1)
    const justAbove = await readScrollMetrics(page)
    await emitMockStreamEvent(page, 'delta', { content: 'Another update '.repeat(300) })
    await expect.poll(async () => (await readScrollMetrics(page)).maxScrollTop).toBeGreaterThan(justAbove.maxScrollTop + 100)
    expect((await readScrollMetrics(page)).scrollTop).toBeCloseTo(justAbove.scrollTop, 0)
  })

  test(`streaming respects a reader who stopped just short of the bottom in ${theme} theme`, async ({ page }) => {
    await installMockStreamingApis(page, theme)
    await page.goto(appUrl)
    const list = getActivePaneMessageList(page)
    await getActiveComposerTextarea(page).fill('Start a reply')
    await page.getByRole('button', { name: /send/i }).click()
    await expect.poll(() => readMockStreamSourceCount(page)).toBe(1)
    await expect.poll(async () => (await readScrollMetrics(page)).distanceToBottom).toBeLessThanOrEqual(1)
    await list.hover()
    await page.mouse.wheel(0, -100)
    await expect.poll(async () => (await readScrollMetrics(page)).distanceToBottom).toBe(100)
    await page.mouse.wheel(0, 88)
    await expect.poll(async () => (await readScrollMetrics(page)).distanceToBottom).toBe(12)
    const before = await readScrollMetrics(page)
    await emitMockStreamEvent(page, 'delta', { content: 'More output '.repeat(300) })
    await expect.poll(async () => (await readScrollMetrics(page)).maxScrollTop).toBeGreaterThan(before.maxScrollTop + 100)
    expect((await readScrollMetrics(page)).scrollTop).toBeCloseTo(before.scrollTop, 0)

    await page.mouse.wheel(0, 2000)
    await expect.poll(async () => (await readScrollMetrics(page)).distanceToBottom).toBeLessThanOrEqual(1)
    const bottom = await readScrollMetrics(page)
    await emitMockStreamEvent(page, 'delta', { content: 'Following again '.repeat(300) })
    await expect.poll(async () => (await readScrollMetrics(page)).maxScrollTop).toBeGreaterThan(bottom.maxScrollTop + 100)
    await expect.poll(async () => (await readScrollMetrics(page)).distanceToBottom).toBeLessThanOrEqual(1)
  })

  test(`one downward wheel step moves the transcript once in ${theme} theme`, async ({ page }) => {
    await installMockApis(page, theme)
    await page.goto(appUrl)
    const list = getActivePaneMessageList(page)
    await expect(page.locator('.message').last()).toBeVisible()
    await list.evaluate(node => { node.scrollTop = 180 })
    await list.hover()
    const before = await readScrollMetrics(page)
    expect(before.distanceToBottom).toBeGreaterThan(300)
    await page.mouse.wheel(0, 100)
    await expect.poll(async () => (await readScrollMetrics(page)).scrollTop).toBeGreaterThan(before.scrollTop)
    await list.evaluate(node => new Promise<void>(resolve => {
      let last = node.scrollTop
      let stable = 0
      const tick = () => {
        stable = node.scrollTop === last ? stable + 1 : 0
        last = node.scrollTop
        if (stable >= 6) resolve()
        else requestAnimationFrame(tick)
      }
      requestAnimationFrame(tick)
    }))
    expect((await readScrollMetrics(page)).scrollTop - before.scrollTop).toBeCloseTo(100, 0)
  })

  test(`failed sends still snap the list back to the bottom in ${theme} theme`, async ({
    page,
  }) => {
    const mockApis = await installMockApis(page, theme)

    await page.goto(appUrl)
    await expect(page.locator('.message').last()).toBeVisible()

    const messageList = getActivePaneMessageList(page)

    await messageList.evaluate((node) => {
      node.scrollTop = Math.max(node.scrollHeight - node.clientHeight - 320, 0)
    })

    const before = await readScrollMetrics(page)
    expect(before.maxScrollTop).toBeGreaterThan(320)
    expect(before.distanceToBottom).toBeGreaterThan(200)

    const textarea = getActiveComposerTextarea(page)
    await textarea.fill('Keep my place while new output arrives')
    await page.getByRole('button', { name: /send/i }).click()

    await expect.poll(() => mockApis.readChatRequestCount()).toBe(1)
    await page.waitForTimeout(400)

    const after = await readScrollMetrics(page)
    expect(after.distanceToBottom).toBeLessThanOrEqual(1)
  })

  test(`sending a new message snaps the list back to the bottom in ${theme} theme`, async ({ page }) => {
    const mockApis = await installMockStreamingApis(page, theme)

    await page.goto(appUrl)
    await expect(page.locator('.message').last()).toBeVisible()

    const messageList = getActivePaneMessageList(page)
    await messageList.evaluate((node) => {
      node.scrollTop = Math.max(node.scrollHeight - node.clientHeight - 320, 0)
    })

    const before = await readScrollMetrics(page)
    expect(before.maxScrollTop).toBeGreaterThan(320)
    expect(before.distanceToBottom).toBeGreaterThan(200)

    const textarea = getActiveComposerTextarea(page)
    await textarea.fill('Scroll me back down after send')
    await page.getByRole('button', { name: /send/i }).click()

    await expect.poll(() => mockApis.readChatRequestCount()).toBe(1)
    await expect.poll(async () => (await readScrollMetrics(page)).distanceToBottom).toBeLessThanOrEqual(1)
  })

  test(`streamed agent output stays pinned to the bottom after a user sends a new message in ${theme} theme`, async ({
    page,
  }) => {
    const mockApis = await installMockStreamingApis(page, theme)

    await page.goto(appUrl)
    await expect(page.locator('.message').last()).toBeVisible()

    const messageList = getActivePaneMessageList(page)
    await messageList.evaluate((node) => {
      node.scrollTop = Math.max(node.scrollHeight - node.clientHeight - 320, 0)
    })

    const textarea = getActiveComposerTextarea(page)
    await textarea.fill('Send and keep following the reply')
    await page.getByRole('button', { name: /send/i }).click()

    await expect.poll(() => mockApis.readChatRequestCount()).toBe(1)
    await expect.poll(async () => readMockStreamSourceCount(page)).toBe(1)

    await emitMockStreamEvent(page, 'delta', {
      content: `${'Agent reply detail '.repeat(180)}\n${'More output '.repeat(220)}`,
    })

    await expect.poll(async () => (await readScrollMetrics(page)).distanceToBottom).toBeLessThanOrEqual(1)
  })

  test(`completion keeps tool-heavy chat output pinned to the bottom in ${theme} theme`, async ({ page }) => {
    const mockApis = await installMockStreamingApis(page, theme)

    await page.goto(appUrl)
    const textarea = getActiveComposerTextarea(page)
    await expect(textarea).toBeVisible({ timeout: 15000 })
    await textarea.fill('Finish the run without jumping upward')
    await page.getByRole('button', { name: /send/i }).click()

    await expect.poll(() => mockApis.readChatRequestCount()).toBe(1)
    await expect.poll(async () => readMockStreamSourceCount(page)).toBe(1)

    await emitMockStreamEvent(page, 'activity', {
      itemId: 'edit-pass-1',
      kind: 'edits',
      status: 'completed',
      files: createEditFiles(14),
    })

    await emitMockStreamEvent(page, 'assistant_message', {
      itemId: 'final-answer',
      content: `${'Wrapped up the edits and verified the result. '.repeat(120)}`,
    })

    await expect.poll(async () => (await readScrollMetrics(page)).distanceToBottom).toBeLessThanOrEqual(1)

    await emitMockStreamEvent(page, 'done', {})

    await expect.poll(async () => (await readScrollMetrics(page)).distanceToBottom).toBeLessThanOrEqual(1)
  })
}

import { expect, test, type Page } from '@playwright/test'

import { createPane } from '../shared/default-state.ts'
import type { AppState, ChatMessage } from '../shared/schema.ts'
import { installMockElectronBridge } from './electron-bridge.ts'
import { createPlaywrightState } from './playwright-state.ts'
import { appUrl } from './playwright-app-url.ts'

const createHistoryMessage = (cardId: string, index: number): ChatMessage => ({
  id: `${cardId}-message-${index + 1}`,
  role: index % 2 === 0 ? 'user' : 'assistant',
  content: `${cardId} message ${index + 1}: ${'detail '.repeat(48)}`,
  createdAt: new Date(Date.UTC(2026, 3, 12, 1, Math.floor(index / 60), index % 60)).toISOString(),
  meta: index % 2 === 0 ? undefined : { provider: 'codex' },
})

const createChatCard = (
  id: string,
  title: string,
  options: {
    messageCount?: number
    status?: 'idle' | 'streaming'
    streamId?: string
    sessionId?: string
  } = {},
) => ({
  id,
  title,
  status: options.status ?? 'idle',
  size: 560,
  provider: 'codex' as const,
  model: 'gpt-5.5',
  reasoningEffort: 'medium',
  draft: '',
  streamId: options.streamId,
  sessionId: options.sessionId,
  messages: Array.from({ length: options.messageCount ?? 0 }, (_, index) => createHistoryMessage(id, index)),
})

const createState = (): AppState => {
  const cards = [
    createChatCard('card-1', 'History 1', { messageCount: 180 }),
    createChatCard('card-2', 'Live Crash Repro', {
      messageCount: 220,
      status: 'streaming',
      streamId: 'hidden-stream-1',
      sessionId: 'hidden-session-1',
    }),
    createChatCard('card-3', 'History 2', { messageCount: 180 }),
    createChatCard('card-4', 'History 3', { messageCount: 180 }),
    createChatCard('card-5', 'History 4', { messageCount: 180 }),
    createChatCard('card-6', 'Fresh Chat', { messageCount: 0 }),
  ]

  return createPlaywrightState({
    version: 1 as const,
    settings: {
      language: 'en',
      theme: 'dark',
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
    updatedAt: new Date('2026-04-12T01:30:00.000Z').toISOString(),
    columns: [
      {
        id: 'col-1',
        title: 'Crash Repro',
        provider: 'codex' as const,
        workspacePath: 'd:\\Git\\chill-vibe',
        model: 'gpt-5.5',
        cards,
        layout: createPane(cards.map((card) => card.id), 'card-1', 'pane-1'),
      },
    ],
  })
}

const emitStreamEvent = async (
  page: Page,
  streamId: string,
  eventName: string,
  payload: unknown,
) => {
  await page.evaluate(
    ({ targetStreamId, targetEventName, nextPayload }) => {
      ;(
        window as typeof window & {
          __paneTabRuntimeTest?: {
            emit: (streamId: string, eventName: string, payload: unknown) => void
          }
        }
      ).__paneTabRuntimeTest?.emit(targetStreamId, targetEventName, nextPayload)
    },
    {
      targetStreamId: streamId,
      targetEventName: eventName,
      nextPayload: payload,
    },
  )
}

const installMockApis = async (page: Page) => {
  await page.addInitScript(() => {
    const sourcesByUrl = new Map<string, Set<MockEventSource>>()

    class MockEventSource {
      url: string
      withCredentials = false
      private listeners = new Map<string, Set<(event: MessageEvent) => void>>()

      constructor(url: string) {
        this.url = url
        const existing = sourcesByUrl.get(url)
        if (existing) {
          existing.add(this)
        } else {
          sourcesByUrl.set(url, new Set([this]))
        }
      }

      addEventListener(type: string, listener: (event: MessageEvent) => void) {
        const listeners = this.listeners.get(type)
        if (listeners) {
          listeners.add(listener)
          return
        }

        this.listeners.set(type, new Set([listener]))
      }

      removeEventListener(type: string, listener: (event: MessageEvent) => void) {
        const listeners = this.listeners.get(type)
        if (!listeners) {
          return
        }

        listeners.delete(listener)
        if (listeners.size === 0) {
          this.listeners.delete(type)
        }
      }

      emit(type: string, data: unknown) {
        const listeners = this.listeners.get(type)
        if (!listeners || listeners.size === 0) {
          return
        }

        const event = new MessageEvent(type, { data: JSON.stringify(data) })
        for (const listener of listeners) {
          listener(event)
        }
      }

      close() {
        const sources = sourcesByUrl.get(this.url)
        if (!sources) {
          return
        }

        sources.delete(this)
        if (sources.size === 0) {
          sourcesByUrl.delete(this.url)
        }
      }
    }

    Object.defineProperty(window, 'EventSource', {
      configurable: true,
      writable: true,
      value: MockEventSource,
    })

    Object.defineProperty(window, '__paneTabRuntimeTest', {
      configurable: true,
      writable: true,
      value: {
        emit(streamId: string, eventName: string, payload: unknown) {
          const url = `/api/chat/stream/${encodeURIComponent(streamId)}`
          const sources = sourcesByUrl.get(url)
          if (!sources) {
            return 0
          }

          for (const source of sources) {
            source.emit(eventName, payload)
          }

          return sources.size
        },
      },
    })
  })

  let state = createState()
  let requestCount = 0
  const prompts: string[] = []
  const streamIds: string[] = []

  await installMockElectronBridge(page)
  await page.addInitScript(() => {
    const originalRequestChat = window.electronAPI.requestChat
    window.electronAPI.requestChat = async (request) => {
      const response = await originalRequestChat(request)

      if (response && typeof response === 'object' && 'streamId' in response && typeof response.streamId === 'string') {
        return response
      }

      return { streamId: request.streamId }
    }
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
    requestCount += 1
    const request = JSON.parse(route.request().postData() ?? '{}')
    prompts.push(request.prompt ?? '')
    const streamId = `request-stream-${requestCount}`
    streamIds.push(streamId)
    await route.fulfill({
      json: { streamId },
    })
    state = createPlaywrightState({
      ...state,
      columns: state.columns.map((column) => {
        if (column.id !== 'col-1') {
          return column
        }

        const card = column.cards['card-6']!
        const prompt = typeof request.prompt === 'string' ? request.prompt : ''
        const nextMessages =
          prompt.trim().length > 0 &&
          card.messages.findLast((message) => message.role === 'user')?.content !== prompt
            ? [
                ...card.messages,
                {
                  id: `user-${streamId}`,
                  role: 'user' as const,
                  content: prompt,
                  createdAt: new Date().toISOString(),
                },
              ]
            : card.messages

        return {
          ...column,
          cards: {
            ...column.cards,
            'card-6': {
              ...card,
              status: 'streaming',
              streamId,
              messages: nextMessages,
            },
          },
        }
      }),
    })
  })

  await page.route('**/api/chat/stop/*', async (route) => {
    await route.fulfill({ json: { stopped: true } })
  })

  return {
    readState: () => state,
    setState: (updater: (current: AppState) => AppState) => {
      state = updater(state)
    },
    readRequestCount: () => requestCount,
    readPrompts: () => prompts.slice(),
    readStreamIds: () => streamIds.slice(),
  }
}


test('bulk close flushes the last delta without waiting for stop and confirms remote tabs together', async ({ page }) => {
  const mock = await installMockApis(page)
  mock.setState(state => {
    state.settings.theme = 'light'
    const cards = state.columns[0].cards
    for (const card of Object.values(cards)) card.messages = card.messages.slice(0, 2)
    for (const id of ['card-3', 'card-4']) {
      cards[id].remoteDispatched = true
      cards[id].queuedSends = [{ id: `queue-${id}`, prompt: 'do not discard', attachments: [] }]
    }
    return state
  })
  const stops: string[] = []
  let release!: () => void
  const delayed = new Promise<void>(resolve => { release = resolve })
  await page.route('**/api/chat/stop/*', async route => {
    stops.push(new URL(route.request().url()).pathname)
    await delayed
    await route.fulfill({ json: { stopped: true } })
  })
  await page.goto(appUrl)
  const first = page.locator('.pane-tab[data-pane-tab-id="card-1"]')
  const closeOthers = page.locator('.pane-tab-context-menu button', { hasText: 'Close Others' })
  const dialog = page.locator('.close-remote-session-dialog')
  await first.click({ button: 'right' })
  await emitStreamEvent(page, 'hidden-stream-1', 'delta', { content: 'last buffered reply' })
  await closeOthers.click()
  try {
    await expect.poll(() => stops).toEqual(['/api/chat/stop/hidden-stream-1'])
    await expect(page.locator('.pane-tab')).toHaveCount(3)
    await expect(dialog.getByRole('heading')).toHaveText('Close 2 sessions someone else opened?')
    await dialog.locator('.settings-actions').getByText('Cancel').click()
    await expect.poll(() => mock.readState().sessionHistory.find(entry => entry.sessionId === 'hidden-session-1')
      ?.messages.at(-1)?.content).toContain('last buffered reply')
    for (const id of ['card-3', 'card-4']) {
      expect(mock.readState().columns[0].cards[id].queuedSends[0].prompt).toBe('do not discard')
    }
    await first.click({ button: 'right' })
    await closeOthers.click()
    await expect(dialog.getByRole('heading')).toHaveText('Close 2 sessions someone else opened?')
    await page.evaluate(() => window.dispatchEvent(new CustomEvent('chill-vibe:remote-command', {
      detail: { type: 'close-tab', cardId: 'card-3' },
    })))
    await expect(page.locator('.pane-tab')).toHaveCount(2)
    await expect(dialog.getByRole('heading')).toHaveText('Close a session someone else opened?')
    await dialog.getByRole('button', { name: 'Close session', exact: true }).click()
    await expect(page.locator('.pane-tab')).toHaveCount(1)
    await expect(first).toBeVisible()
  } finally {
    release()
  }
})

test('pane tab click still switches when pointer-up activation is missed', async ({ page }) => {
  await installMockApis(page)
  await page.goto(appUrl)

  await expect(page.locator('.pane-tab.is-active .pane-tab-label')).toHaveText('History 1')

  const targetTab = page.locator('.pane-tab').filter({ hasText: 'History 2' }).first()
  const box = await targetTab.boundingBox()
  if (!box) {
    throw new Error('Expected History 2 tab to be visible.')
  }

  await targetTab.dispatchEvent('pointerdown', {
    bubbles: true,
    cancelable: true,
    button: 0,
    buttons: 1,
    pointerId: 23,
    clientX: box.x + box.width / 2,
    clientY: box.y + box.height / 2,
  })

  await expect(page.locator('.pane-tab.is-active .pane-tab-label')).toHaveText('History 2')
})


test('pane tab click still switches after a canceled drag gesture', async ({ page }) => {
  await installMockApis(page)
  await page.goto(appUrl)

  await expect(page.locator('.pane-tab.is-active .pane-tab-label')).toHaveText('History 1')

  const targetTab = page.locator('.pane-tab').filter({ hasText: 'History 2' }).first()
  const box = await targetTab.boundingBox()
  if (!box) {
    throw new Error('Expected History 2 tab to be visible.')
  }

  await targetTab.dispatchEvent('pointerdown', {
    bubbles: true,
    cancelable: true,
    button: 0,
    pointerId: 17,
    clientX: box.x + box.width / 2,
    clientY: box.y + box.height / 2,
  })
  await targetTab.dispatchEvent('pointermove', {
    bubbles: true,
    cancelable: true,
    button: 0,
    pointerId: 17,
    clientX: box.x + box.width / 2 + 24,
    clientY: box.y + box.height / 2,
  })
  await targetTab.dispatchEvent('pointercancel', {
    bubbles: true,
    cancelable: true,
    pointerId: 17,
  })
  await targetTab.dispatchEvent('dragend', {
    bubbles: true,
    cancelable: true,
  })

  await targetTab.click()
  await expect(page.locator('.pane-tab.is-active .pane-tab-label')).toHaveText('History 2')
})

test('long pane tab switching stays interactive while hidden streams and fresh runs continue', async ({ page }) => {
  const pageErrors: string[] = []
  page.on('pageerror', (error) => {
    pageErrors.push(error.message)
  })

  const mock = await installMockApis(page)

  await page.setViewportSize({ width: 1440, height: 940 })
  await page.goto(appUrl)

  await expect(page.locator('.pane-tab')).toHaveCount(6)
  await expect(page.locator('.pane-tab.is-streaming:not(.is-active)')).toHaveCount(1)
  await expect(page.locator('.pane-tab.is-active .pane-tab-label')).toHaveText('History 1')

  for (const title of ['History 2', 'History 3', 'History 4', 'Fresh Chat']) {
    await page.locator('.pane-tab').filter({ hasText: title }).first().click()
    await expect(page.locator('.pane-tab.is-active .pane-tab-label')).toHaveText(title)
  }

  await emitStreamEvent(page, 'hidden-stream-1', 'delta', {
    content: 'background stream delta after repeated tab switches',
  })
  await emitStreamEvent(page, 'hidden-stream-1', 'done', { stopped: false })

  mock.setState((current) =>
    createPlaywrightState({
      ...current,
      columns: current.columns.map((column) =>
        column.id === 'col-1'
          ? {
              ...column,
              cards: {
                ...column.cards,
                'card-2': {
                  ...column.cards['card-2']!,
                  status: 'idle',
                  streamId: undefined,
                },
              },
            }
          : column,
      ),
    }),
  )

  await expect.poll(() => mock.readState().columns[0]?.cards['card-2']?.status).toBe('idle')

  const activePane = page.locator('.pane-tab-panel.is-active')
  const textarea = activePane.locator('.composer textarea')
  const sendButton = activePane.getByRole('button', { name: 'Send message' })

  await expect(textarea).toBeVisible()

  for (const prompt of ['first runtime check', 'second runtime check']) {
    await textarea.fill(prompt)
    await sendButton.click()

    await expect.poll(() => mock.readState().columns[0]?.cards['card-6']?.status).toBe('streaming')

    const streamId = mock.readStreamIds().at(-1)
    expect(streamId).toBeTruthy()

    await emitStreamEvent(page, streamId!, 'session', {
      sessionId: `${streamId}-session`,
    })
    await emitStreamEvent(page, streamId!, 'delta', {
      content: `${prompt} response`,
    })
    await emitStreamEvent(page, streamId!, 'done', { stopped: false })

    mock.setState((current) =>
      createPlaywrightState({
        ...current,
        columns: current.columns.map((column) =>
          column.id === 'col-1'
            ? {
                ...column,
                cards: {
                  ...column.cards,
                  'card-6': {
                    ...column.cards['card-6']!,
                    status: 'idle',
                    streamId: undefined,
                  },
                },
              }
            : column,
        ),
      }),
    )

    await expect.poll(() => mock.readState().columns[0]?.cards['card-6']?.status).toBe('idle')
    await page.locator('.pane-tab').filter({ hasText: 'History 3' }).first().click()
    await expect(page.locator('.pane-tab.is-active .pane-tab-label')).toHaveText('History 3')
    await page.locator('.pane-tab').filter({ hasText: 'Fresh Chat' }).first().click()
    await expect(page.locator('.pane-tab.is-active .pane-tab-label')).toHaveText('Fresh Chat')
  }

  expect(mock.readRequestCount()).toBe(2)
  const prompts = mock.readPrompts()
  expect(prompts[0]).toBe('first runtime check')
  expect(prompts[1]).toContain('second runtime check')
  expect(pageErrors).toEqual([])

  await expect(page.locator('.pane-view')).toBeVisible()
  await expect(activePane.locator('.message-list')).toBeVisible()
})

test('a restored tab paints its pinned question on the first scrolled frame', async ({ page }) => {
  test.setTimeout(90_000)
  const mock = await installMockApis(page)
  mock.setState(state => {
    const card = state.columns[0]!.cards['card-3']!
    card.messages = [createHistoryMessage('question', 0), {
      ...createHistoryMessage('answer', 1), content: 'A long reply.\n\n'.repeat(80),
    }]
    return state
  })
  await page.goto(appUrl)
  const tab = page.locator('.pane-tab').filter({ hasText: 'History 2' })
  await expect(tab).toBeVisible()
  const firstFrame = await tab.evaluate(button => new Promise<string | null>((resolve, reject) => {
    const deadline = performance.now() + 5000
    const sample = () => {
      const panel = document.querySelector('.pane-tab-panel.is-active')
      const list = panel?.querySelector('.message-list')
      if (button.classList.contains('is-active') && list && list.scrollTop > list.clientHeight) {
        resolve(panel?.querySelector('[data-sticky-message-id]')?.getAttribute('data-sticky-message-id') ?? null)
      } else if (performance.now() > deadline) {
        reject(new Error('The history tab did not restore its scroll position'))
      } else {
        requestAnimationFrame(sample)
      }
    }
    requestAnimationFrame(sample)
    if (button instanceof HTMLElement) button.click()
  }))
  expect(firstFrame).toBe('question-message-1')
})

test('switching a tab and focusing a composer keep paint damage local on a multi-pane board', async ({ page }) => {
  const mock = await installMockApis(page)
  mock.setState((state) => {
    state.columns = Array.from({ length: 6 }, (_, index) => {
      const streaming = index >= 2 && index <= 4
      const cards = [
        createChatCard(`history-${index}`, 'History', {
          messageCount: index === 1 ? 0 : 32,
          ...(streaming ? { status: 'streaming', streamId: `stream-${index}` } : {}),
        }),
        createChatCard(`empty-${index}`, 'Empty'),
        createChatCard(`other-${index}`, 'Other'),
      ]
      return {
        ...state.columns[0],
        id: `col-${index}`,
        layout: createPane(cards.map(card => card.id), cards[0].id, `pane-${index}`),
        cards: Object.fromEntries(cards.map(card => [card.id, card])),
      }
    })
    return state
  })
  await page.setViewportSize({ width: 1920, height: 1080 })
  await page.goto(appUrl)
  const panes = page.locator('.pane-view')
  await expect(panes).toHaveCount(6)
  await expect(page.locator('.card-shell.is-streaming')).toHaveCount(3)
  const running = page.locator('.card-shell.is-streaming').first()
  await expect(running).toHaveCSS('box-shadow', /inset/)
  expect(await running.evaluate(node => getComputedStyle(node, '::after').content)).toBe('none')
  const idleCard = panes.first().locator('.card-shell')
  await expect.poll(() => idleCard.evaluate(node => getComputedStyle(node, '::after').content)).toBe('none')
  const board = await page.locator('.board').boundingBox()
  if (!board) throw new Error('Expected a visible board')
  const tabs = panes.first().locator('.pane-tab')
  await tabs.nth(1).hover()
  // A settled screenshot misses transient repaints. Count actual damage during
  // the interaction, excluding the initial layer tree and hover transition.
  const session = await page.context().newCDPSession(page)
  const paints: Array<{ width: number; height: number }> = []
  let surfaces: Array<{ width: number; height: number }> = []
  session.on('LayerTree.layerTreeDidChange', ({ layers }) => {
    surfaces = layers?.filter(layer => layer.drawsContent) ?? []
  })
  session.on('LayerTree.layerPainted', ({ clip }) => paints.push(clip))
  await session.send('LayerTree.enable')
  await page.waitForTimeout(500)
  paints.length = 0
  await tabs.nth(1).click()
  await expect(tabs.nth(1)).toHaveClass(/is-active/)
  await tabs.first().click()
  await expect(tabs.first()).toHaveClass(/is-active/)
  const input = panes.nth(1).locator('textarea.control.textarea')
  await input.click()
  await expect(input).toBeFocused()
  await panes.first().locator('.pane-add-tab').click()
  await expect(tabs).toHaveCount(4)
  await expect(panes.first().locator('textarea.control.textarea')).toBeFocused()
  await tabs.first().click()
  await expect(tabs.first()).toHaveClass(/is-active/)
  await page.waitForTimeout(250)
  await session.detach()
  expect(paints.length).toBeGreaterThan(0)
  expect(paints.filter(({ width, height }) => width > board.width / 2 && height > board.height / 2)).toEqual([])
  // A second texture spanning each entire pane competes with the scrolling
  // transcripts for the same GPU budget. Allow the root and taller scroll layers.
  const pane = await panes.first().boundingBox()
  if (!pane) throw new Error('Expected a visible pane')
  expect(surfaces.length).toBeGreaterThan(0)
  // A pinned prompt and bottom controls can be merged into a texture
  // shorter than the pane by exactly the tab bar height.
  const card = await running.boundingBox()
  if (!card) throw new Error('Expected a running card')
  await expect(page.locator('.message-sticky-overlay').first()).toHaveCSS('will-change', 'opacity')
  expect(surfaces.filter(({ width, height }) =>
    Math.abs(width - card.width) <= 1 && Math.abs(height - card.height) <= 1,
  )).toHaveLength(0)
  expect(surfaces.filter(({ width, height }) =>
    Math.abs(width - pane.width) <= 1 && Math.abs(height - pane.height) <= 1,
  )).toHaveLength(0)
  expect(surfaces.filter(({ width, height }) =>
    width > pane.width * 1.5 && width < board.width && height > pane.height / 2,
  )).toHaveLength(0)
})

test('appending to one reply keeps style recalculation local on the desktop board', async ({ page }) => {
  const mock = await installMockApis(page)
  mock.setState(state => {
    state.columns = Array.from({ length: 4 }, (_, index) => {
      const card = createChatCard('chat-' + index, 'History', { messageCount: 48 })
      return {
        ...state.columns[0],
        id: 'col-' + index,
        layout: createPane([card.id], card.id, 'pane-' + index),
        cards: { [card.id]: card },
      }
    })
    return state
  })
  await page.goto(appUrl)
  await page.evaluate(() => { document.documentElement.dataset.sharedScrollPaint = 'true' })
  const inputs = page.locator('.composer-input-row > textarea')
  await expect(inputs).toHaveCount(4)
  await inputs.last().focus()
  const reply = page.locator('.message-list .message-assistant .message-content p').first()
  await expect(reply).toBeAttached()

  const session = await page.context().newCDPSession(page)
  const counts: number[] = []
  session.on('Tracing.dataCollected', ({ value }) => {
    for (const event of value) {
      if (event.name === 'UpdateLayoutTree' && event.args?.elementCount > 0) {
        counts.push(event.args.elementCount)
      }
    }
  })
  await session.send('Tracing.start', { categories: 'devtools.timeline', transferMode: 'ReportEvents' })
  const boardSize = await reply.evaluate(node => {
    const board = node.closest('.board')!
    // Force separate style updates without waiting on stream timers or frame rate.
    for (let i = 0; i < 8; i++) {
      const span = document.createElement('span')
      span.textContent = ' more'
      node.append(span)
      void span.offsetWidth
    }
    return board.querySelectorAll('*').length
  })
  const done = new Promise<void>(resolve => session.once('Tracing.tracingComplete', () => resolve()))
  await session.send('Tracing.end')
  await done
  await session.detach()
  expect(counts.length).toBeGreaterThanOrEqual(8)
  expect(counts.filter(count => count > boardSize / 2)).toHaveLength(0)
  await expect(inputs.last()).toBeFocused()
})

import { expect, test, type Page } from '@playwright/test'

import { createPlaywrightState } from './playwright-state.ts'
import { appUrl } from './playwright-app-url.ts'
import type { QueuedSendRequest } from '../shared/schema.ts'
import { streamingQueuedStateSaveDelayMs } from '../src/hooks/persistence-queue.ts'

type MockCardState = {
  status: 'idle' | 'streaming'
  streamId?: string
  sessionId?: string
  sessionModel?: string
  provider?: 'codex' | 'claude'
  model?: string
  wakeTimerActive?: boolean
  persistentMode?: boolean
  wakeTimerMode?: 'workspace-agents' | 'left-tab' | 'duration'
  wakeTimerDurationMinutes?: number
  wakeTimerArmedAt?: string
  wakeTimerWakeAt?: string
  wakeTimerTargetCardIds?: string[]
  wakeTimerPendingTargetIds?: string[]
  queuedSends?: QueuedSendRequest[]
  wakeTimerQueuedSends?: Array<{
    id: string
    prompt: string
    attachments: Array<Record<string, unknown>>
    isContinuation?: true
  }>
  messages: Array<{
    id: string
    role: 'assistant' | 'user' | 'system'
    content: string
    createdAt: string
    meta?: Record<string, string>
  }>
}

const getActiveComposerTextarea = (page: Page) =>
  page.locator('.pane-tab-panel.is-active .composer textarea')

const emitStreamEvent = async (
  page: Page,
  streamId: string,
  eventName: string,
  data: unknown,
  options: { waitForSubscriber?: boolean } = {},
) => {
  if (options.waitForSubscriber ?? true) {
    await expect
      .poll(async () =>
        page.evaluate((targetStreamId) => {
          const bridge = window as typeof window & {
            __getMockChatStreamSubscriberCount: (streamId: string) => number
          }

          return bridge.__getMockChatStreamSubscriberCount(targetStreamId)
        }, streamId),
      )
      .toBeGreaterThan(0)
  }

  await page.evaluate(
    ({ targetStreamId, targetEventName, payload }) => {
      const bridge = window as typeof window & {
        __emitMockChatStreamEvent: (streamId: string, eventName: string, data: unknown) => number
      }

      bridge.__emitMockChatStreamEvent(targetStreamId, targetEventName, payload)
    },
    {
      targetStreamId: streamId,
      targetEventName: eventName,
      payload: data,
    },
  )
}

const askUserActivity = {
  itemId: 'ask-user-item-1',
  kind: 'ask-user',
  status: 'completed',
  header: 'Need a choice',
  question: 'Which path should I take?',
  multiSelect: false,
  options: [
    { label: 'Fast', description: 'Ship the smallest safe fix' },
    { label: 'Deep', description: 'Investigate the whole area first' },
  ],
} as const

const followUpAskUserActivity = {
  itemId: 'ask-user-item-2',
  kind: 'ask-user',
  status: 'completed',
  header: 'Need another choice',
  question: 'How should I handle the popup question tool?',
  multiSelect: false,
  options: [
    { label: 'Continue', description: 'Keep testing the current flow' },
    { label: 'Stop', description: 'End the popup feature test' },
  ],
} as const

const createAskUserMessage = (createdAt: string) => ({
  id: 'codex:stream-1:item:ask-user:question',
  role: 'assistant' as const,
  content: '',
  createdAt,
  meta: {
    provider: 'codex',
    kind: 'ask-user',
    itemId: askUserActivity.itemId,
    structuredData: JSON.stringify(askUserActivity),
  },
})

const createFollowUpAskUserMessage = (createdAt: string) => ({
  id: 'codex:stream-1:item:ask-user:question-2',
  role: 'assistant' as const,
  content: '',
  createdAt,
  meta: {
    provider: 'codex',
    kind: 'ask-user',
    itemId: followUpAskUserActivity.itemId,
    structuredData: JSON.stringify(followUpAskUserActivity),
  },
})

const installMockApis = async (
  page: Page,
  options: {
    initialCard?: MockCardState
    autoEmitDoneOnStop?: boolean
    holdChatMessageResponse?: boolean
    stopResponse?: 'ok' | 'not-found'
    // 真实服务端 stop 回的是 `{ ok, settlingWithinMs, interrupted }`；缺省 204 模拟旧桥。
    stopAck?: 'no-content' | 'server-result'
    // stop 回执到达前的延迟：现场 IPC 到服务端要 ~437ms，长于 250ms 的本地兜底。
    stopDelayMs?: number
    nativeTurnCompletion?: 'completed' | 'incomplete' | 'unknown'
    wakeTimerEnabled?: boolean
    confidentCloseEnabled?: boolean
    theme?: 'dark' | 'light'
    peerCard?: MockCardState & { id: string; title: string }
    // 服务端能否把消息插进正在跑的回合（真实只有 Claude keepalive 能）。缺省 false = 旧路径。
    injectAccepted?: boolean
  } = {},
) => {
  await page.addInitScript(() => {
    const sourcesByUrl = new Map<string, Set<MockEventSource>>()
    const streamSources = new Map<string, MockEventSource>()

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

    Object.defineProperty(window, '__emitMockChatStreamEvent', {
      configurable: true,
      writable: true,
      value: (streamId: string, eventName: string, data: unknown) => {
        const url = `/api/chat/stream/${encodeURIComponent(streamId)}`
        const sources = sourcesByUrl.get(url)
        if (!sources) {
          return 0
        }

        for (const source of sources) {
          source.emit(eventName, data)
        }

        return sources.size
      },
    })

    Object.defineProperty(window, '__getMockChatStreamSubscriberCount', {
      configurable: true,
      writable: true,
      value: (streamId: string) => {
        const url = `/api/chat/stream/${encodeURIComponent(streamId)}`
        return sourcesByUrl.get(url)?.size ?? 0
      },
    })

    const parseJson = async (response: Response) => {
      const raw = await response.text().catch(() => '')
      let payload: unknown = null

      if (raw.trim().length > 0) {
        try {
          payload = JSON.parse(raw)
        } catch {
          payload = raw
        }
      }

      if (!response.ok) {
        const message =
          payload && typeof payload === 'object' && 'message' in payload && typeof payload.message === 'string'
            ? payload.message
            : typeof payload === 'string' && payload.trim().length > 0
              ? payload
              : `Request failed (${response.status}).`

        throw new Error(message)
      }

      return payload
    }

    const jsonRequest = async (url: string, init?: RequestInit) => parseJson(await fetch(url, init))

    const dispatchStreamEvent = (subscriptionId: string, eventName: string, data: unknown) => {
      window.dispatchEvent(
        new CustomEvent('chill-vibe:chat-stream', {
          detail: {
            subscriptionId,
            event: eventName,
            data,
          },
        }),
      )
    }

    window.electronAPI = {
      minimizeWindow: async () => undefined,
      toggleMaximizeWindow: async () => false,
      closeWindow: async () => undefined,
      isWindowMaximized: async () => false,
      onWindowMaximizedChanged: () => () => undefined,
      openFolderDialog: async () => null,
      fetchState: async () => jsonRequest('/api/state'),
      saveState: async (state) =>
        jsonRequest('/api/state', {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(state),
        }),
      queueStateSave: (state) => {
        void fetch('/api/state/snapshot', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(state),
          keepalive: true,
        })
      },
      resetState: async () =>
        jsonRequest('/api/state/reset', {
          method: 'POST',
        }),
      clearUserData: async () => undefined,
      fetchProviders: async () => jsonRequest('/api/providers'),
      importCcSwitchRouting: async (request) =>
        jsonRequest('/api/routing/import/cc-switch', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(request),
        }),
      fetchSetupStatus: async () => jsonRequest('/api/setup/status'),
      runEnvironmentSetup: async (request) =>
        jsonRequest('/api/setup/run', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(request ?? {}),
        }),
      fetchOnboardingStatus: async () => jsonRequest('/api/onboarding/status'),
      fetchGitStatus: async (workspacePath) =>
        jsonRequest(`/api/git/status?workspacePath=${encodeURIComponent(workspacePath)}`),
      setGitStage: async (request) =>
        jsonRequest('/api/git/stage', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(request),
        }),
      commitGitChanges: async (request) =>
        jsonRequest('/api/git/commit', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(request),
        }),
      pullGitChanges: async (request) =>
        jsonRequest('/api/git/pull', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(request),
        }),
      fetchSlashCommands: async (request) =>
        jsonRequest('/api/slash-commands', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(request),
        }),
      requestChat: async (request) => {
        const response = await jsonRequest('/api/chat/message', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(request),
        })

        if (response && typeof response === 'object' && 'streamId' in response && typeof response.streamId === 'string') {
          return response
        }

        return { streamId: request.streamId }
      },
      uploadImageAttachment: async (request) =>
        jsonRequest('/api/attachments', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(request),
        }),
      injectChatMessage: async (streamId, request) =>
        jsonRequest(`/api/chat/inject/${encodeURIComponent(streamId)}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(request),
        }),
      stopChat: async (streamId) =>
        jsonRequest(`/api/chat/stop/${encodeURIComponent(streamId)}`, {
          method: 'POST',
        }),
      subscribeChatStream: async (streamId, subscriptionId) => {
        const source = new EventSource(`/api/chat/stream/${encodeURIComponent(streamId)}`)
        const eventNames = ['session', 'delta', 'log', 'assistant_message', 'activity', 'done', 'error']

        for (const eventName of eventNames) {
          source.addEventListener(eventName, (event) => {
            if (!(event instanceof MessageEvent)) {
              return
            }

            dispatchStreamEvent(subscriptionId, eventName, JSON.parse(event.data))
          })
        }

        source.onerror = () => {
          dispatchStreamEvent(subscriptionId, 'error', {
            message: 'The desktop stream could not be opened.',
          })
        }

        streamSources.set(subscriptionId, source)
      },
      unsubscribeChatStream: async (subscriptionId) => {
        streamSources.get(subscriptionId)?.close()
        streamSources.delete(subscriptionId)
      },
      getAttachmentUrl: (attachmentId) => `/api/attachments/${encodeURIComponent(attachmentId)}`,
    }
  })

  const now = new Date().toISOString()
  const requests: string[] = []
  const {
    initialCard = {
      status: 'streaming',
      streamId: 'stream-1',
      sessionId: 'session-1',
      sessionModel: 'gpt-5.5',
      provider: 'codex' as const,
      model: 'gpt-5.5',
      messages: [
        {
          id: 'assistant-1',
          role: 'assistant',
          content: 'Still answering',
          createdAt: now,
        },
      ],
    },
    autoEmitDoneOnStop = true,
    holdChatMessageResponse: initialHoldChatMessageResponse = false,
    stopResponse = 'ok',
    stopAck = 'no-content',
    stopDelayMs = 0,
    nativeTurnCompletion = 'unknown',
    wakeTimerEnabled = false,
    confidentCloseEnabled = false,
    theme = 'dark',
    peerCard,
  } = options
  const initialProvider = initialCard.provider ?? 'codex'
  const initialModel = initialCard.model ?? (initialProvider === 'claude' ? 'claude-opus-4-7' : 'gpt-5.5')
  const chatRequests: Array<{
    prompt: string
    sessionId?: string
    provider?: string
    streamId: string
    confidentCloseEnabled?: boolean
    persistentMode?: boolean
  }> = []
  let holdChatMessageResponse = initialHoldChatMessageResponse
  const heldChatMessageResponseResolvers: Array<() => void> = []
  const waitForHeldChatMessageResponse = () => {
    if (!holdChatMessageResponse) {
      return Promise.resolve()
    }

    return new Promise<void>((resolve) => {
      heldChatMessageResponseResolvers.push(resolve)
    })
  }
  const releaseHeldChatMessageResponses = () => {
    holdChatMessageResponse = false
    while (heldChatMessageResponseResolvers.length > 0) {
      heldChatMessageResponseResolvers.shift()?.()
    }
  }

  let state = createPlaywrightState({
    version: 1 as const,
    settings: {
      language: 'en' as const,
      theme,
      fontScale: 1,
      lineHeightScale: 1,
      resilientProxyEnabled: true,
      wakeTimerEnabled,
      confidentCloseEnabled,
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
    updatedAt: now,
    columns: [
      {
        id: 'col-1',
        title: 'Interrupt Test',
        provider: 'codex' as const,
        workspacePath: 'd:\\Git\\chill-vibe',
        model: 'gpt-5.5',
        cards: [
          {
            id: 'card-1',
            title: 'Feature Chat',
            status: initialCard.status,
            size: 560,
            provider: initialProvider,
            model: initialModel,
            reasoningEffort: 'medium',
            draft: '',
            streamId: initialCard.streamId,
            sessionId: initialCard.sessionId,
            sessionModel: initialCard.sessionModel ?? (initialCard.sessionId ? initialModel : undefined),
            wakeTimerActive: initialCard.wakeTimerActive,
            wakeTimerTargetCardIds: initialCard.wakeTimerTargetCardIds,
            persistentMode: initialCard.persistentMode,
            wakeTimerMode: initialCard.wakeTimerMode,
            wakeTimerDurationMinutes: initialCard.wakeTimerDurationMinutes,
            wakeTimerArmedAt: initialCard.wakeTimerArmedAt,
            wakeTimerWakeAt: initialCard.wakeTimerWakeAt,
            wakeTimerPendingTargetIds: initialCard.wakeTimerPendingTargetIds,
            wakeTimerQueuedSends: initialCard.wakeTimerQueuedSends,
            queuedSends: initialCard.queuedSends,
            messages: initialCard.messages,
          },
          ...(peerCard
            ? [{
                id: peerCard.id,
                title: peerCard.title,
                status: peerCard.status,
                size: 560,
                provider: peerCard.provider ?? 'codex',
                model: peerCard.model ?? 'gpt-5.5',
                reasoningEffort: 'medium',
                draft: '',
                streamId: peerCard.streamId,
                sessionId: peerCard.sessionId,
                sessionModel: peerCard.sessionModel,
                wakeTimerActive: peerCard.wakeTimerActive,
                wakeTimerMode: peerCard.wakeTimerMode,
                wakeTimerDurationMinutes: peerCard.wakeTimerDurationMinutes,
                wakeTimerArmedAt: peerCard.wakeTimerArmedAt,
                wakeTimerWakeAt: peerCard.wakeTimerWakeAt,
                wakeTimerPendingTargetIds: peerCard.wakeTimerPendingTargetIds,
                wakeTimerQueuedSends: peerCard.wakeTimerQueuedSends,
                messages: peerCard.messages,
              }]
            : []),
        ],
      },
    ],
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

  await page.route('**/api/chat/inject/*', async (route) => {
    const streamId = decodeURIComponent(route.request().url().split('/').at(-1) ?? '')
    const body = JSON.parse(route.request().postData() ?? '{}')
    if (options.injectAccepted === true) {
      requests.push(body.liveEffort ? `effort:${streamId}:${body.liveEffort}` : `inject:${streamId}:${body.prompt}`)
    }
    await route.fulfill({ json: { injected: options.injectAccepted === true } })
  })

  await page.route('**/api/chat/stop/*', async (route) => {
    const streamId = decodeURIComponent(route.request().url().split('/').at(-1) ?? '')
    requests.push(`stop:${streamId}`)
    if (stopDelayMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, stopDelayMs))
    }
    if (stopResponse === 'not-found') {
      await route.fulfill({
        status: 404,
        json: { message: 'Stream not found or already finished.' },
      })
      return
    }

    if (stopAck === 'server-result') {
      await route.fulfill({
        json: { ok: true, settlingWithinMs: 0, interrupted: initialCard.provider === 'claude' },
      })
    } else {
      await route.fulfill({ status: 204 })
    }
    if (autoEmitDoneOnStop) {
      // 真实服务端只有 Claude keepalive 路径能软中断（interrupted=true）；Codex 停止
      // 仍是硬 kill。mock 按 provider 如实模拟，让两条分支的断言各自成立。
      await emitStreamEvent(
        page,
        streamId,
        'done',
        { stopped: true, interrupted: initialCard.provider === 'claude' },
        { waitForSubscriber: false },
      )
    }
  })

  await page.route('**/api/chat/native-turn-completion', async (route) => {
    await route.fulfill({ json: { completion: nativeTurnCompletion } })
  })

  await page.route('**/api/chat/message', async (route) => {
    const body = JSON.parse(route.request().postData() ?? '{}')
    // ChatManager accepts the renderer-generated id. Inventing a second one here raced
    // the renderer's persisted snapshot, and writing state here hid missing saves.
    const streamId = body.streamId
    expect(streamId).toEqual(expect.any(String))
    expect(streamId).not.toBe('')
    expect(streamId).not.toBe(initialCard.streamId)
    expect(chatRequests.some(request => request.streamId === streamId)).toBe(false)
    requests.push(`message:${body.prompt}`)
    chatRequests.push({
      prompt: body.prompt,
      sessionId: body.sessionId,
      provider: body.provider,
      streamId,
      confidentCloseEnabled: body.confidentCloseEnabled,
      persistentMode: body.persistentMode,
    })
    await waitForHeldChatMessageResponse()
    await route.fulfill({ status: 201, json: { streamId } })
  })

  const requestStreamId = (index: number) => {
    const request = chatRequests[index]
    if (!request) throw new Error(`Chat request ${index + 1} has not been sent`)
    return request.streamId
  }

  return {
    requestStreamId,
    expectPersistedStream: async (index: number) => {
      const streamId = requestStreamId(index)
      await expect.poll(() => state.columns[0]?.cards['card-1'], {
        timeout: streamingQueuedStateSaveDelayMs + 3000,
      }).toMatchObject({ status: 'streaming', streamId })
    },
    readRequests: () => requests.slice(),
    readChatRequests: () => chatRequests.slice(),
    readState: () => state,
    releaseHeldChatMessageResponses,
  }
}

type StreamTestWindow = typeof window & {
  __emitMockChatStreamEvent: (id: string, name: string, data: unknown) => number
}

test('an accepted mid-turn send cannot overtake an earlier buffered command', async ({ page }) => {
  const mock = await installMockApis(page, {
    initialCard: { provider: 'claude', status: 'streaming', streamId: 'stream-1', messages: [] },
  })
  await page.goto(appUrl)
  await emitStreamEvent(page, 'stream-1', 'session', { sessionId: 'session-1' })
  await page.evaluate(() => {
    const bridge = window as StreamTestWindow
    window.electronAPI!.injectChatMessage = async id => {
      bridge.__emitMockChatStreamEvent(id, 'activity', {
        kind: 'command', status: 'completed', itemId: 'cmd', command: 'echo hi',
      })
      return { injected: true }
    }
  })
  await getActiveComposerTextarea(page).fill('Mid-turn reply')
  await page.getByRole('button', { name: 'Send message' }).click()
  await expect(page.locator('.message-user')).toContainText('Mid-turn reply')
  await page.evaluate(() => window.dispatchEvent(new Event('pagehide')))
  const messages = () => mock.readState().columns[0]!.cards['card-1']!.messages
  await expect.poll(() => messages().length).toBe(2)
  expect(messages().map(m => m.meta?.kind ?? m.content)).toEqual(['command', 'Mid-turn reply'])
})

const addMoveDestination = (state: ReturnType<typeof createPlaywrightState>) => {
  const source = state.columns[0]!
  const card = { ...source.cards['card-1']!, id: 'card-2', title: 'Other', messages: [] }
  state.columns.push({
    ...source, id: 'col-2', title: 'Second', workspacePath: 'd:\\Git\\elsewhere',
    layout: { type: 'pane', id: 'col-2-pane', tabs: [card.id], activeTabId: card.id, tabHistory: [] },
    cards: { [card.id]: { ...card, status: 'idle', streamId: undefined } },
  })
}

for (const kind of ['delta', 'activity']) {
  test(`moving a running tab keeps the last buffered ${kind} and its unsynced draft`, async ({ page }) => {
    const mock = await installMockApis(page, { autoEmitDoneOnStop: false })
    addMoveDestination(mock.readState())
    await page.goto(appUrl)
    await emitStreamEvent(page, 'stream-1', 'session', { sessionId: 'session-1' })
    await getActiveComposerTextarea(page).first().fill('还没保存')
    await page.locator('.pane-tab').filter({ hasText: 'Other' }).first().evaluate((tab, event) => {
      const bridge = window as StreamTestWindow
      const dataTransfer = new DataTransfer()
      dataTransfer.setData('application/x-chill-vibe', JSON.stringify({
        type: 'tab', columnId: 'col-1', paneId: 'col-1-pane', tabId: 'card-1',
      }))
      bridge.__emitMockChatStreamEvent('stream-1', event, event === 'delta'
        ? { itemId: 'last', content: 'final chunk' }
        : { kind: 'command', status: 'completed', itemId: 'last', command: 'echo hi' })
      tab.dispatchEvent(new DragEvent('drop', { dataTransfer, bubbles: true, cancelable: true }))
    }, kind)
    const moved = () => mock.readState().columns[1]?.cards['card-1']
    await expect.poll(() => moved()?.status).toBe('idle')
    expect.soft(moved()?.messages.map(m => m.meta?.kind ?? m.content))
      .toEqual(['Still answering', kind === 'delta' ? 'final chunk' : 'command'])
    expect(moved()?.draft).toBe('还没保存')
    expect(moved()?.streamId).toBeUndefined()
  })
}

for (const firstKeyed of [true, false]) {
  for (const final of ['complete', '']) {
    const kind = firstKeyed ? 'keyed' : 'late-keyed'
    test(`a late ${final ? 'final answer' : 'retraction'} for a ${kind} item cannot consume a different unkeyed reply`, async ({ page }) => {
      const mock = await installMockApis(page)
      await page.goto(appUrl)
      await emitStreamEvent(page, 'stream-1', 'session', { sessionId: 'session-1' })
      await page.evaluate(({ content, firstKeyed }) => {
        const bridge = window as StreamTestWindow
        const send = (name: string, payload: unknown) => bridge.__emitMockChatStreamEvent('stream-1', name, payload)
        send('delta', { itemId: firstKeyed ? 'a' : undefined, content: 'partial' })
        if (!firstKeyed) send('assistant_message', { itemId: 'a', content: 'initial' })
        send('delta', { content: 'following' })
        send('assistant_message', { itemId: 'a', content })
        // Reconnect can replay the terminal event after the first retraction already removed A.
        send('assistant_message', { itemId: 'a', content })
        send('delta', { content: ' reply' })
      }, { content: final, firstKeyed })
      await expect(page.getByText('following reply', { exact: true }).first()).toBeVisible()
      await page.evaluate(() => window.dispatchEvent(new Event('pagehide')))
      await expect.poll(() => mock.readState().columns[0]!.cards['card-1']!.messages.map(m => m.content))
        .toEqual(['Still answering', ...(final ? [final] : []), 'following reply'])
    })
  }
}

test('replayed deltas for earlier items cannot split or steal the active unkeyed reply', async ({ page }) => {
  const mock = await installMockApis(page)
  await page.goto(appUrl)
  await emitStreamEvent(page, 'stream-1', 'session', { sessionId: 'session-1' })
  const snapshots = await page.evaluate(() => {
    const bridge = window as StreamTestWindow
    const send = (name: string, payload: unknown) => bridge.__emitMockChatStreamEvent('stream-1', name, payload)
    const api = window.electronAPI!
    const original = api.queueStateSave
    const history: string[][] = []
    api.queueStateSave = state => {
      history.push(state.columns[0]!.cards['card-1']!.messages.map(m => m.content))
      return original(state)
    }
    try {
      send('delta', { itemId: 'a', content: 'A' })
      send('delta', { content: 'B' })
      send('delta', { itemId: 'a', content: '1' })
      send('delta', { content: '2' })
      window.dispatchEvent(new Event('chill-vibe:flush-state-before-quit'))
      send('assistant_message', { itemId: 'b', content: 'B2' })
      send('delta', { content: 'C' })
      send('delta', { itemId: 'b', content: '3' })
      send('assistant_message', { itemId: 'b', content: 'B3' })
      send('delta', { content: '4' })
      window.dispatchEvent(new Event('chill-vibe:flush-state-before-quit'))
    } finally {
      api.queueStateSave = original
    }
    return history
  })
  expect.soft(snapshots).toEqual([['Still answering', 'A1', 'B2'], ['Still answering', 'A1', 'B3', 'C4']])
  await expect(page.getByText('C4', { exact: true }).first()).toBeVisible()
  await page.evaluate(() => window.dispatchEvent(new Event('pagehide')))
  await expect.poll(() => mock.readState().columns[0]!.cards['card-1']!.messages.map(m => m.content))
    .toEqual(['Still answering', 'A1', 'B3', 'C4'])
})

test('a quit snapshot drains pending tools and text together with the focused draft, without a second write', async ({ page }) => {
  await installMockApis(page)
  await page.goto(appUrl)
  await emitStreamEvent(page, 'stream-1', 'session', { sessionId: 'session-1' })
  const input = getActiveComposerTextarea(page)
  await input.fill('正在打字')
  const snapshots = await page.evaluate(async () => {
    const bridge = window as typeof window & {
      __emitMockChatStreamEvent: (streamId: string, eventName: string, data: unknown) => number
    }
    const api = window.electronAPI!
    const original = api.queueStateSave
    const saved: Array<{ draft: string; entries: string[] }> = []
    api.queueStateSave = state => {
      const card = state.columns[0]!.cards['card-1']!
      saved.push({ draft: card.draft ?? '', entries: card.messages.map(m => m.meta?.kind ?? m.content) })
    }
    try {
      const send = (event: string, data: unknown) => bridge.__emitMockChatStreamEvent('stream-1', event, data)
      send('activity', { kind: 'command', itemId: 'cmd', status: 'completed', command: 'echo hi' })
      send('delta', { itemId: 'reply', content: '最后一段' })
      window.dispatchEvent(new Event('chill-vibe:flush-state-before-quit'))
      await new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done())))
      window.dispatchEvent(new Event('beforeunload'))
      return saved
    } finally {
      api.queueStateSave = original
    }
  })
  expect(snapshots).toEqual([{ draft: '正在打字', entries: ['Still answering', 'command', '最后一段'] }])
  await expect(input).toBeFocused()
})

test('a burst of tool events keeps arrival order across log, compaction and new text boundaries', async ({ page }) => {
  const mock = await installMockApis(page)
  await page.goto(appUrl)
  await emitStreamEvent(page, 'stream-1', 'session', { sessionId: 'session-1' })
  await page.evaluate(() => {
    const bridge = window as typeof window & {
      __emitMockChatStreamEvent: (streamId: string, eventName: string, data: unknown) => number
    }
    const send = (event: string, data: unknown) => bridge.__emitMockChatStreamEvent('stream-1', event, data)
    const command = (itemId: string) => send('activity', { kind: 'command', itemId, status: 'completed', command: 'echo hi' })
    command('before-log')
    send('log', { message: 'log' })
    command('before-compact')
    send('activity', { kind: 'compaction', itemId: 'boundary', trigger: 'manual' })
    command('before-reply')
    send('delta', { itemId: 'reply', content: 'a' })
    send('assistant_message', { itemId: 'reply', content: 'answer' })
  })
  await expect(page.getByText('answer', { exact: true }).first()).toBeVisible()
  await page.evaluate(() => window.dispatchEvent(new Event('pagehide')))
  const history = () => mock.readState().columns[0]!.cards['card-1']!.messages
  await expect.poll(() => history().some(m => m.content === 'answer')).toBe(true)
  const keys = history().map(m => m.meta?.itemId ?? m.content)
  expect(keys.filter(key => ['before-log', 'log', 'before-compact', '/compact', 'before-reply', 'reply'].includes(key)))
    .toEqual(['before-log', 'log', 'before-compact', '/compact', 'before-reply', 'reply'])
})

test('idle Claude send clears and refocuses the composer before slow request startup finishes', async ({
  page,
}) => {
  const mock = await installMockApis(page, {
    holdChatMessageResponse: true,
    initialCard: {
      status: 'idle',
      sessionId: 'session-claude-1',
      provider: 'claude',
      model: 'claude-opus-4-7',
      messages: [],
    },
  })
  await page.goto(appUrl)

  const textarea = getActiveComposerTextarea(page)
  const sendButton = page.getByRole('button', { name: 'Send message' })

  try {
    await expect(textarea).toBeVisible()
    await textarea.fill('Ask Claude and keep composing')
    await expect(sendButton).toBeEnabled()

    await sendButton.click()

    await expect.poll(() => mock.readRequests()).toEqual(['message:Ask Claude and keep composing'])
    await expect(textarea).toHaveValue('')
    await expect
      .poll(() => textarea.evaluate((node) => document.activeElement === node))
      .toBe(true)

    await textarea.type('Next prompt starts immediately')
    await expect(textarea).toHaveValue('Next prompt starts immediately')
  } finally {
    mock.releaseHeldChatMessageResponses()
  }
})

test('a completed agent run appends one persisted duration summary', async ({ page }) => {
  const mock = await installMockApis(page, {
    initialCard: {
      status: 'idle',
      provider: 'codex',
      model: 'gpt-5.5',
      messages: [],
    },
  })
  await page.goto(appUrl)

  const textarea = getActiveComposerTextarea(page)
  await textarea.fill('Finish this task')
  await page.getByRole('button', { name: 'Send message' }).click()

  await expect.poll(() => mock.readRequests()).toEqual(['message:Finish this task'])
  await emitStreamEvent(page, mock.requestStreamId(0), 'delta', { content: 'Done.' })
  await expect(page.locator('.message-assistant')).toContainText('Done.')
  await emitStreamEvent(page, mock.requestStreamId(0), 'done', {})

  const duration = page.locator('.message-run-duration')
  await expect(duration).toHaveCount(1)
  await expect(duration).toHaveText(/Ran for \d+s/)
  await expect.poll(() => {
    const messages = mock.readState().columns[0]?.cards['card-1']?.messages ?? []
    const marker = messages.find((message) => message.meta?.kind === 'run-duration')
    return marker
      ? {
          role: marker.role,
          count: messages.filter((message) => message.meta?.kind === 'run-duration').length,
          hasFiniteDuration: Number.isFinite(Number(marker.meta?.durationMs)),
        }
      : null
  }).toEqual({ role: 'system', count: 1, hasFiniteDuration: true })
})

test('wake timer exposes a missing left agent and lets the user resume sending without losing the draft', async ({ page }) => {
  const mock = await installMockApis(page, {
    wakeTimerEnabled: true,
    initialCard: { status: 'idle', model: '__git_tool__', messages: [] },
    peerCard: {
      id: 'card-2', title: 'Follow-up', status: 'idle', messages: [],
      wakeTimerActive: true, wakeTimerMode: 'left-tab',
    },
  })
  await page.goto(appUrl)
  await page.locator('.pane-tab', { hasText: 'Follow-up' }).click()
  const textarea = getActiveComposerTextarea(page)
  await textarea.fill('Keep this draft')
  const send = page.getByRole('button', { name: 'Send message' })
  await expect(send).toBeDisabled()
  const notice = page.locator('.composer-wake-notice')
  await expect(notice).toContainText('No agent')
  await notice.getByRole('button').click()
  await expect(notice).toHaveCount(0)
  await expect(textarea).toBeFocused()
  await expect(textarea).toHaveValue('Keep this draft')
  expect(mock.readChatRequests()).toEqual([])
  await expect(send).toBeEnabled()
  await textarea.press('Enter')
  await expect.poll(() => mock.readChatRequests()).toHaveLength(1)
})

test('wake timer rechecks the left neighbour while a draft is open', async ({ page }) => {
  await installMockApis(page, {
    wakeTimerEnabled: true,
    initialCard: { status: 'idle', messages: [] },
    peerCard: {
      id: 'card-2', title: 'Follow-up', status: 'idle', messages: [],
      wakeTimerActive: true, wakeTimerMode: 'left-tab',
    },
  })
  await page.goto(appUrl)
  await page.locator('.pane-tab', { hasText: 'Follow-up' }).click()
  const textarea = getActiveComposerTextarea(page)
  await textarea.fill('Still editing')
  const send = page.getByRole('button', { name: 'Send message' })
  await expect(send).toBeEnabled()
  const left = page.locator('.pane-tab', { hasText: 'Feature Chat' })
  await left.hover()
  await left.locator('.pane-tab-close').click()
  await expect(page.locator('.composer-wake-notice')).toContainText('No agent')
  await expect(send).toBeDisabled()
  await expect(textarea).toHaveValue('Still editing')
})

test('wake timer chosen sessions override a missing left tab in the composer', async ({ page }) => {
  const mock = await installMockApis(page, {
    wakeTimerEnabled: true,
    initialCard: {
      status: 'idle', messages: [], wakeTimerActive: true, wakeTimerMode: 'left-tab',
      wakeTimerTargetCardIds: ['card-2'],
    },
    peerCard: { id: 'card-2', title: 'Watch me', status: 'idle', messages: [] },
  })
  await page.goto(appUrl)
  await getActiveComposerTextarea(page).fill('Wait for the chosen session')
  const send = page.getByRole('button', { name: 'Send message' })
  await expect(send).toBeEnabled()
  await send.click()
  await expect.poll(() => mock.readState().columns[0]?.cards['card-1']?.wakeTimerPendingTargetIds).toEqual(['card-2'])
  expect(mock.readChatRequests()).toEqual([])
})

test('wake timer holds multiple messages and releases them as one batch when requested', async ({ page }) => {
  const mock = await installMockApis(page, {
    wakeTimerEnabled: true,
    initialCard: {
      status: 'idle',
      provider: 'codex',
      model: 'gpt-5.5',
      wakeTimerActive: true,
      wakeTimerMode: 'duration',
      wakeTimerDurationMinutes: 60,
      messages: [],
    },
  })
  await page.goto(appUrl)

  const textarea = getActiveComposerTextarea(page)
  const sendButton = page.getByRole('button', { name: 'Send message' })
  await textarea.fill('First scheduled instruction')
  await sendButton.click()
  await textarea.fill('Second scheduled instruction')
  await sendButton.click()

  const timerStatus = page.locator('.message-list .composer-wake-timer-status')
  await expect(timerStatus).toContainText('2 messages')
  // 待唤醒卡必须回显攒着的正文，否则用户只看到"2 条消息"想不起排的是哪件事。
  await expect(timerStatus.locator('.composer-wake-timer-preview')).toHaveText(
    'First scheduled instruction Second scheduled instruction',
  )
  await expect(page.locator('.chat-empty-tool-grid')).toHaveCount(0)
  await expect(page.locator('.card-footer > .composer-wake-timer-status')).toHaveCount(0)
  await expect.poll(() => mock.readRequests()).toEqual([])
  await expect.poll(
    () => mock.readState().columns[0]?.cards['card-1']?.wakeTimerQueuedSends?.length,
  ).toBe(2)

  await timerStatus.getByRole('button', { name: 'Wake now' }).click()

  await expect.poll(() => mock.readChatRequests()).toHaveLength(1)
  await expect.poll(() => mock.readChatRequests()[0]?.prompt).toBe(
    'First scheduled instruction\n\nSecond scheduled instruction',
  )
  await expect(timerStatus).toHaveCount(0)
})

test('duration wake timer automatically releases a queued batch at its scheduled time', async ({ page }) => {
  const wakeAt = new Date(Date.now() + 800).toISOString()
  const mock = await installMockApis(page, {
    wakeTimerEnabled: true,
    initialCard: {
      status: 'idle',
      provider: 'codex',
      model: 'gpt-5.5',
      wakeTimerActive: true,
      wakeTimerMode: 'duration',
      wakeTimerDurationMinutes: 1,
      wakeTimerArmedAt: new Date(Date.now() - 200).toISOString(),
      wakeTimerWakeAt: wakeAt,
      wakeTimerPendingTargetIds: [],
      wakeTimerQueuedSends: [{
        id: 'queued-duration-1',
        prompt: 'Automatically wake this scheduled batch',
        attachments: [],
      }],
      messages: [],
    },
  })
  await page.goto(appUrl)

  await expect.poll(() => mock.readChatRequests(), { timeout: 5000 }).toHaveLength(1)
  await expect.poll(() => mock.readChatRequests()[0]?.prompt).toBe(
    'Automatically wake this scheduled batch',
  )
})

test('duration wake timer restored after a renderer reload still releases automatically', async ({ page }) => {
  const wakeAt = new Date(Date.now() + 1200).toISOString()
  const mock = await installMockApis(page, {
    wakeTimerEnabled: true,
    initialCard: {
      status: 'idle',
      provider: 'codex',
      model: 'gpt-5.5',
      wakeTimerActive: true,
      wakeTimerMode: 'duration',
      wakeTimerDurationMinutes: 1,
      wakeTimerArmedAt: new Date(Date.now() - 100).toISOString(),
      wakeTimerWakeAt: wakeAt,
      wakeTimerPendingTargetIds: [],
      wakeTimerQueuedSends: [{
        id: 'queued-duration-reload-1',
        prompt: 'Wake after reload',
        attachments: [],
      }],
      messages: [],
    },
  })
  await page.goto(appUrl)
  await page.reload()

  await expect.poll(() => mock.readChatRequests(), { timeout: 5000 }).toHaveLength(1)
  await expect.poll(() => mock.readChatRequests()[0]?.prompt).toBe('Wake after reload')
})

test('right-clicking send on an idle chat schedules the message instead of sending it now', async ({ page }) => {
  const mock = await installMockApis(page, {
    wakeTimerEnabled: true,
    initialCard: {
      status: 'idle',
      provider: 'codex',
      model: 'gpt-5.5',
      // The per-card timer is still off; the remembered condition is the one the
      // user picked last time.
      wakeTimerActive: false,
      wakeTimerMode: 'duration',
      wakeTimerDurationMinutes: 60,
      messages: [],
    },
  })
  await page.goto(appUrl)

  const textarea = getActiveComposerTextarea(page)
  const sendButton = page.getByRole('button', { name: 'Send message' })
  await textarea.fill('Schedule this first instruction')
  await sendButton.click({ button: 'right' })

  const timerStatus = page.locator('.message-list .composer-wake-timer-status')
  await expect(timerStatus).toContainText('1 message')
  await expect.poll(() => mock.readChatRequests()).toEqual([])
  await expect.poll(
    () => mock.readState().columns[0]?.cards['card-1']?.wakeTimerActive,
  ).toBe(true)
  await expect.poll(
    () => mock.readState().columns[0]?.cards['card-1']?.wakeTimerQueuedSends?.length,
  ).toBe(1)

  await timerStatus.getByRole('button', { name: 'Wake now' }).click()

  await expect.poll(() => mock.readChatRequests()).toHaveLength(1)
  await expect.poll(() => mock.readChatRequests()[0]?.prompt).toBe('Schedule this first instruction')
})

test('picking a wake condition remembers it as the default for later chats', async ({ page }) => {
  const mock = await installMockApis(page, {
    wakeTimerEnabled: true,
    initialCard: {
      status: 'idle',
      provider: 'codex',
      model: 'gpt-5.5',
      wakeTimerActive: true,
      wakeTimerMode: 'workspace-agents',
      messages: [],
    },
  })
  await page.goto(appUrl)

  const settingsTrigger = page.locator('.pane-tab-panel.is-active .composer-settings-trigger').first()
  await settingsTrigger.click()

  const modeSelect = page.locator('.composer-wake-timer-module select').first()
  await expect(modeSelect).toBeVisible()
  await modeSelect.selectOption('duration')

  await expect.poll(() => mock.readState().settings?.wakeTimerDefaultMode).toBe('duration')

  const durationInput = page.locator('.composer-wake-timer-duration-input')
  await durationInput.fill('90')

  await expect.poll(() => mock.readState().settings?.wakeTimerDefaultDurationMinutes).toBe(90)
})

test('switching the wake condition on a pending card re-schedules that batch', async ({ page }) => {
  const mock = await installMockApis(page, {
    wakeTimerEnabled: true,
    initialCard: {
      status: 'idle',
      provider: 'codex',
      model: 'gpt-5.5',
      wakeTimerActive: true,
      wakeTimerMode: 'duration',
      wakeTimerDurationMinutes: 60,
      messages: [],
    },
    peerCard: {
      id: 'card-peer',
      title: 'Busy peer',
      status: 'streaming',
      provider: 'codex',
      model: 'gpt-5.5',
      messages: [],
    },
  })
  await page.goto(appUrl)

  const textarea = getActiveComposerTextarea(page)
  await textarea.fill('Hold this until the peer finishes')
  await page.getByRole('button', { name: 'Send message' }).click()

  const timerStatus = page.locator('.message-list .composer-wake-timer-status')
  await expect(timerStatus).toContainText('Wakes in')

  // 待唤醒卡上直接换条件：批次不动，等待目标按新条件重算。
  await timerStatus.locator('.composer-wake-timer-mode-select').selectOption('workspace-agents')

  await expect(timerStatus).toContainText('Waiting for 1 other agent: Busy peer')
  await expect.poll(
    () => mock.readState().columns[0]?.cards['card-1']?.wakeTimerMode,
  ).toBe('workspace-agents')
  await expect.poll(
    () => mock.readState().columns[0]?.cards['card-1']?.wakeTimerPendingTargetIds,
  ).toEqual(['card-peer'])
  await expect.poll(
    () => mock.readState().columns[0]?.cards['card-1']?.wakeTimerQueuedSends?.length,
  ).toBe(1)
  await expect.poll(() => mock.readChatRequests()).toEqual([])
})

test('an empty draft can still be sent to a card whose last turn already finished', async ({ page }) => {
  const mock = await installMockApis(page, {
    initialCard: {
      status: 'idle',
      sessionId: 'session-finished',
      sessionModel: 'gpt-5.5',
      provider: 'codex',
      model: 'gpt-5.5',
      messages: [
        { id: 'u-1', role: 'user', content: 'Build it', createdAt: new Date().toISOString() },
        { id: 'a-1', role: 'assistant', content: 'Done. Want another one? Just say so.', createdAt: new Date().toISOString() },
        {
          id: 'd-1',
          role: 'system',
          content: '',
          createdAt: new Date().toISOString(),
          meta: { kind: 'run-duration', durationMs: '1200' },
        },
      ],
    },
  })
  await page.goto(appUrl)

  const sendButton = page.getByRole('button', { name: 'Send message' })
  await expect(getActiveComposerTextarea(page)).toHaveValue('')
  await expect(sendButton).toBeEnabled()
  await getActiveComposerTextarea(page).press('Enter')
  await expect.poll(() => mock.readChatRequests().length).toBe(1)
  expect(mock.readChatRequests()[0]?.prompt).toBe('')
})

test('wake timer holds an empty continue-session action until wake', async ({ page }) => {
  const mock = await installMockApis(page, {
    wakeTimerEnabled: true,
    initialCard: {
      status: 'idle',
      sessionId: 'session-continue-later',
      sessionModel: 'gpt-5.5',
      provider: 'codex',
      model: 'gpt-5.5',
      wakeTimerActive: true,
      wakeTimerMode: 'duration',
      wakeTimerDurationMinutes: 60,
      messages: [{
        id: 'assistant-before-continue',
        role: 'assistant',
        content: 'I can continue from here.',
        createdAt: new Date().toISOString(),
      }],
    },
  })
  await page.goto(appUrl)

  const sendButton = page.getByRole('button', { name: 'Send message' })
  await expect(getActiveComposerTextarea(page)).toHaveValue('')
  await expect(sendButton).toBeEnabled()
  await sendButton.click()

  const timerStatus = page.locator('.pane-tab-panel.is-active .composer-wake-timer-status')
  await expect(timerStatus).toContainText('1 message')
  await expect.poll(() => mock.readChatRequests()).toEqual([])
  await expect.poll(() => {
    const queued = mock.readState().columns[0]?.cards['card-1']?.wakeTimerQueuedSends
    return queued?.map((entry) => ({
      prompt: entry.prompt,
      attachments: entry.attachments,
      isContinuation: entry.isContinuation,
    }))
  }).toEqual([{ prompt: '', attachments: [], isContinuation: true }])

  await timerStatus.getByRole('button', { name: 'Wake now' }).click()

  await expect.poll(() => mock.readChatRequests()).toHaveLength(1)
  await expect.poll(() => mock.readChatRequests()[0]).toMatchObject({
    prompt: '',
    sessionId: 'session-continue-later',
  })
  await expect(page.locator('.message-user')).toHaveCount(0)
})

test('canceling a wake timer restores the queued messages before the current draft', async ({ page }) => {
  const mock = await installMockApis(page, {
    wakeTimerEnabled: true,
    initialCard: {
      status: 'idle',
      provider: 'codex',
      model: 'gpt-5.5',
      wakeTimerActive: true,
      wakeTimerMode: 'duration',
      wakeTimerDurationMinutes: 60,
      wakeTimerArmedAt: '2026-07-27T00:00:00.000Z',
      wakeTimerQueuedSends: [
        { id: 'queued-one', prompt: 'First scheduled instruction', attachments: [] },
        { id: 'queued-two', prompt: 'Second scheduled instruction', attachments: [] },
      ],
      messages: [],
    },
  })
  await page.goto(appUrl)

  const textarea = getActiveComposerTextarea(page)
  await textarea.fill('Draft written while waiting')
  const timerStatus = page.locator('.composer-wake-timer-status')
  await timerStatus.getByRole('button', { name: 'Cancel' }).click()

  await expect(timerStatus).toHaveCount(0)
  await expect(textarea).toHaveValue(
    'First scheduled instruction\n\nSecond scheduled instruction\n\nDraft written while waiting',
  )
  await expect.poll(() => {
    const card = mock.readState().columns[0]?.cards['card-1']
    return {
      draft: card?.draft,
      queuedCount: card?.wakeTimerQueuedSends?.length,
    }
  }).toEqual({
    draft: 'First scheduled instruction\n\nSecond scheduled instruction\n\nDraft written while waiting',
    queuedCount: 0,
  })
  await expect.poll(() => mock.readRequests()).toEqual([])
})

// docs/specs/agent-declared-pending：回复末尾带 <chill-vibe-pending> = 整件事还没做完。
test('a reply ending with the unfinished marker keeps the card pending instead of completing', async ({ page }) => {
  const mock = await installMockApis(page, {
    initialCard: {
      status: 'idle',
      provider: 'codex',
      model: 'gpt-5.5',
      messages: [],
    },
  })
  await page.goto(appUrl)

  const textarea = getActiveComposerTextarea(page)
  await textarea.fill('Kick off the release build')
  await page.getByRole('button', { name: 'Send message' }).click()

  await expect.poll(() => mock.readRequests()).toEqual(['message:Kick off the release build'])
  await emitStreamEvent(page, mock.requestStreamId(0), 'delta', {
    content: 'Build started in the background.\n\n<chill-vibe-pending minutes="20">waiting for CI</chill-vibe-pending>',
  })
  await emitStreamEvent(page, mock.requestStreamId(0), 'done', {})

  const strip = page.locator('.composer-agent-pending')
  await expect(strip).toContainText('Still running in background: waiting for CI')
  await expect(page.locator('.message-assistant')).toContainText('Build started in the background.')
  await expect(page.locator('.message-assistant')).not.toContainText('chill-vibe-pending')
  await expect(page.locator('.message-run-duration')).toHaveCount(0)
  await expect.poll(() => mock.readState().columns[0]?.cards['card-1']?.backgroundWorkPending).toBe(true)

  await strip.getByRole('button', { name: 'Check now' }).click()
  await expect.poll(() => mock.readChatRequests().at(-1)?.prompt ?? '').toContain('[Chill Vibe check-in]')
  await expect.poll(() => mock.readChatRequests().at(-1)?.prompt ?? '').toContain('waiting for CI')
})

// docs/specs/confident-close：设置打开 + 最终回复里独占一行的标记 = 自动关闭，留一条可恢复的通知。
for (const theme of ['dark', 'light'] as const) {
  test(`confident close closes the session and leaves a restorable notice (${theme})`, async ({ page }) => {
    const mock = await installMockApis(page, {
      confidentCloseEnabled: true,
      theme,
      initialCard: { status: 'idle', provider: 'codex', model: 'gpt-5.5', messages: [] },
    })
    await page.goto(appUrl)

    await getActiveComposerTextarea(page).fill('Fix the export button')
    await page.getByRole('button', { name: 'Send message' }).click()
    await expect.poll(() => mock.readRequests()).toEqual(['message:Fix the export button'])
    await expect.poll(() => mock.readChatRequests().at(-1)?.confidentCloseEnabled).toBe(true)

    await emitStreamEvent(page, mock.requestStreamId(0), 'delta', {
      content:
        'Fixed and verified.\n\n<chill-vibe-confident-close>Export button now works on the first click; regression test passes and is committed.</chill-vibe-confident-close>\n\nResolved',
    })
    await expect(page.locator('.message-assistant')).not.toContainText('chill-vibe-confident-close')
    await emitStreamEvent(page, mock.requestStreamId(0), 'done', {})

    const notice = page.locator('.confident-close-notice')
    await expect(notice).toBeVisible({ timeout: 10_000 })
    // 通知 4 秒自动消失；鼠标停在上面时暂停计时，先停上去再截图和断言。
    await notice.locator('.confident-close-notice-label').hover()
    await expect(notice).toContainText('Closed automatically')
    await expect(notice).toContainText('Export button now works on the first click')
    await expect.poll(() => mock.readState().columns[0]?.cards['card-1']).toBeUndefined()
    await expect.poll(() => mock.readState().sessionHistory?.length ?? 0).toBe(1)
    await expect(notice).toHaveScreenshot(`confident-close-notice-${theme}.png`, { animations: 'disabled' })

    await notice.getByRole('button', { name: 'Restore' }).click()
    await expect(notice).toHaveCount(0)
    await expect(page.locator('.message-assistant')).toContainText('Fixed and verified.')
    await expect.poll(() => mock.readState().sessionHistory?.length ?? 0).toBe(0)
  })
}

// 2026-12-05 用户：自信关闭不能「突兀地没掉」——先播退场（内容淡出、tab 收窄），播完才真正关。
const finishConfidentCloseTurn = async (page: Page, mock: Awaited<ReturnType<typeof installMockApis>>) => {
  await page.clock.install()
  await page.goto(appUrl)
  await getActiveComposerTextarea(page).fill('Fix the export button')
  await page.getByRole('button', { name: 'Send message' }).click()
  await expect.poll(() => mock.readRequests()).toEqual(['message:Fix the export button'])
  await emitStreamEvent(page, mock.requestStreamId(0), 'delta', {
    content: 'Fixed and verified.\n\n<chill-vibe-confident-close>Export button works.</chill-vibe-confident-close>',
  })
  await emitStreamEvent(page, mock.requestStreamId(0), 'done', {})
  // Pause at exit start: even when a busy worker needs more than 520ms for a
  // Playwright round trip, the real fill must happen in the original card.
  await page.clock.pauseAt(new Date(Date.now() + 10_000))
}

test('confident close plays an exit animation on the panel and tab before closing', async ({ page }) => {
  const mock = await installMockApis(page, {
    confidentCloseEnabled: true,
    initialCard: { status: 'idle', provider: 'codex', model: 'gpt-5.5', messages: [] },
  })
  await finishConfidentCloseTurn(page, mock)

  const panel = page.locator('[data-pane-tab-panel-id="card-1"][data-confident-closing]')
  const tab = page.locator('[data-pane-tab-id="card-1"][data-confident-closing]')
  await expect(panel).toHaveCount(1, { timeout: 10_000 })
  await expect(tab).toHaveCount(1)
  // 退场期间卡还在，没被提前关掉。
  expect(mock.readState().columns[0]?.cards['card-1']).toBeTruthy()
  await page.clock.resume()
  await expect.poll(() => mock.readState().columns[0]?.cards['card-1']).toBeUndefined()
  await expect(page.locator('.confident-close-notice')).toBeVisible()
})

test('confident close exit is cancelled when the user starts typing mid-animation', async ({ page }) => {
  const mock = await installMockApis(page, {
    confidentCloseEnabled: true,
    initialCard: { status: 'idle', provider: 'codex', model: 'gpt-5.5', messages: [] },
  })
  await finishConfidentCloseTurn(page, mock)

  const closingPanel = page.locator('[data-pane-tab-panel-id="card-1"][data-confident-closing]')
  await expect(closingPanel).toHaveCount(1, { timeout: 10_000 })
  const composer = page.locator('textarea[data-composer-card-id="card-1"]')
  await composer.fill('one more thing', { force: true })
  await expect(closingPanel).toHaveCount(1)
  await page.clock.resume()
  await expect(closingPanel).toHaveCount(0)
  await expect(composer).toHaveValue('one more thing')
  await expect.poll(() => mock.readState().columns[0]?.cards['card-1']?.draft).toBe('one more thing')
  await expect(page.locator('.confident-close-notice')).toHaveCount(0)
})

// 2026-12-02：通知停留 4 秒自动消失，随后收进顶栏数字徽标；点开能查看、恢复、清空。
for (const theme of ['dark', 'light'] as const) {
  test(`confident close notice fades after 4s into a top-bar badge that lists, restores and clears (${theme})`, async ({ page }) => {
    // A cold renderer can take most of the default test budget before the notice even appears.
    test.setTimeout(60_000)
    // Masking the clock still leaves the AM/PM width in the layout. Let timers run from a stable local time.
    await page.clock.install({ time: new Date(2026, 5, 15, 9, 30) })
    const mock = await installMockApis(page, {
      confidentCloseEnabled: true,
      theme,
      initialCard: { status: 'idle', provider: 'codex', model: 'gpt-5.5', messages: [] },
    })
    await page.goto(appUrl)

    const badge = page.locator('.app-topbar-confident-close')
    await expect(badge).toHaveCount(0)

    await getActiveComposerTextarea(page).fill('Fix the export button')
    await page.getByRole('button', { name: 'Send message' }).click()
    await expect.poll(() => mock.readRequests()).toEqual(['message:Fix the export button'])
    await emitStreamEvent(page, mock.requestStreamId(0), 'delta', {
      content:
        'Fixed and verified.\n\n<chill-vibe-confident-close>Export button now works on the first click.</chill-vibe-confident-close>',
    })
    await emitStreamEvent(page, mock.requestStreamId(0), 'done', {})

    const notice = page.locator('.confident-close-notice')
    await expect(notice).toBeVisible({ timeout: 10_000 })
    const shownAt = Date.now()
    await page.mouse.move(5, 5)
    await expect(notice).toHaveCount(0, { timeout: 8_000 })
    expect(Date.now() - shownAt).toBeGreaterThan(3_000)
    await expect.poll(() => mock.readState().sessionHistory?.length ?? 0).toBe(1)

    // 收进顶栏：平时只有一个数字。
    await expect(badge).toHaveText('1')
    await expect(page.locator('.app-topbar')).toHaveScreenshot(`confident-close-badge-${theme}.png`, {
      animations: 'disabled',
    })

    await badge.click()
    const tray = page.locator('.confident-close-tray')
    await expect(tray).toBeVisible()
    await expect(tray).toContainText('Recently closed automatically')
    const row = tray.locator('.confident-close-log-item')
    await expect(row).toHaveCount(1)
    await expect(row).toContainText('Export button now works on the first click.')
    await expect(tray).toHaveScreenshot(`confident-close-tray-${theme}.png`, {
      animations: 'disabled',
      mask: [tray.locator('time')],
    })

    await row.getByRole('button', { name: 'Restore' }).click()
    await expect.poll(() => mock.readState().sessionHistory?.length ?? 0).toBe(0)
    await expect(row).toContainText('Restored')
    await expect(row.getByRole('button', { name: 'Restore' })).toHaveCount(0)

    await tray.getByRole('button', { name: 'Clear' }).click()
    await expect(tray).toHaveCount(0)
    await expect(badge).toHaveCount(0)
    expect(await page.evaluate(() => window.localStorage.getItem('chill-vibe:confident-close-log'))).toBeNull()
  })
}

test('confident close keeps the session open when the reply only says resolved', async ({ page }) => {
  const mock = await installMockApis(page, {
    confidentCloseEnabled: true,
    initialCard: { status: 'idle', provider: 'codex', model: 'gpt-5.5', messages: [] },
  })
  await page.goto(appUrl)

  await getActiveComposerTextarea(page).fill('Fix the export button')
  await page.getByRole('button', { name: 'Send message' }).click()
  await expect.poll(() => mock.readRequests()).toEqual(['message:Fix the export button'])
  await emitStreamEvent(page, mock.requestStreamId(0), 'delta', { content: 'Fixed.\n\nResolved' })
  await emitStreamEvent(page, mock.requestStreamId(0), 'done', {})

  await expect(page.locator('.message-run-duration')).toHaveCount(1)
  await page.waitForTimeout(2500)
  await expect(page.locator('.confident-close-notice')).toHaveCount(0)
  expect(mock.readState().columns[0]?.cards['card-1']).toBeTruthy()
})

test('confident close does nothing while the setting is off', async ({ page }) => {
  const mock = await installMockApis(page, {
    initialCard: { status: 'idle', provider: 'codex', model: 'gpt-5.5', messages: [] },
  })
  await page.goto(appUrl)

  const reply = 'Fixed.\n\n<chill-vibe-confident-close>Fixed the export button.</chill-vibe-confident-close>'
  await getActiveComposerTextarea(page).fill('Fix the export button')
  await page.getByRole('button', { name: 'Send message' }).click()
  await expect.poll(() => mock.readRequests()).toEqual(['message:Fix the export button'])
  expect(mock.readChatRequests().at(-1)?.confidentCloseEnabled).toBeUndefined()
  await emitStreamEvent(page, mock.requestStreamId(0), 'delta', { content: reply })
  await emitStreamEvent(page, mock.requestStreamId(0), 'done', {})
  await expect(page.locator('.message-run-duration')).toHaveCount(1)
  await page.waitForTimeout(2500)
  await expect(page.locator('.confident-close-notice')).toHaveCount(0)
  expect(mock.readState().columns[0]?.cards['card-1']).toBeTruthy()
})

test('confident close backs off when the user starts typing before it fires', async ({ page }) => {
  const mock = await installMockApis(page, {
    confidentCloseEnabled: true,
    initialCard: { status: 'idle', provider: 'codex', model: 'gpt-5.5', messages: [] },
  })
  await page.goto(appUrl)

  await getActiveComposerTextarea(page).fill('Fix the export button')
  await page.getByRole('button', { name: 'Send message' }).click()
  await expect.poll(() => mock.readRequests()).toEqual(['message:Fix the export button'])
  await emitStreamEvent(page, mock.requestStreamId(0), 'delta', {
    content: 'Fixed.\n\n<chill-vibe-confident-close>Fixed the export button.</chill-vibe-confident-close>',
  })
  await emitStreamEvent(page, mock.requestStreamId(0), 'done', {})
  await getActiveComposerTextarea(page).fill('wait, one more thing')

  await page.waitForTimeout(2500)
  await expect(page.locator('.confident-close-notice')).toHaveCount(0)
  expect(mock.readState().columns[0]?.cards['card-1']).toBeTruthy()
})

test('workspace wake timer keeps waiting while a peer declared its work unfinished', async ({ page }) => {
  const mock = await installMockApis(page, {
    wakeTimerEnabled: true,
    initialCard: {
      status: 'idle',
      provider: 'codex',
      model: 'gpt-5.5',
      wakeTimerActive: true,
      wakeTimerMode: 'workspace-agents',
      messages: [],
    },
    peerCard: {
      id: 'card-2',
      title: 'Running peer',
      status: 'streaming',
      streamId: 'peer-stream-1',
      sessionId: 'peer-session-1',
      sessionModel: 'gpt-5.5',
      provider: 'codex',
      model: 'gpt-5.5',
      messages: [{
        id: 'peer-user-1',
        role: 'user',
        content: 'Package the app',
        createdAt: new Date().toISOString(),
      }],
    },
  })
  await page.goto(appUrl)

  const textarea = getActiveComposerTextarea(page)
  await textarea.fill('Wake after the peer is really done')
  await page.getByRole('button', { name: 'Send message' }).click()
  await expect(page.locator('.composer-wake-timer-status')).toContainText('Waiting for 1 other agent')

  await emitStreamEvent(page, 'peer-stream-1', 'delta', {
    content: 'Packaging is running.\n\n<chill-vibe-pending minutes="30">waiting for the zip</chill-vibe-pending>',
  })
  await emitStreamEvent(page, 'peer-stream-1', 'done', {})
  await page.waitForTimeout(1800)
  await expect(page.locator('.composer-wake-timer-status')).toContainText('Waiting for 1 other agent')
  expect(mock.readChatRequests()).toHaveLength(0)
})

test('a supervisor registering after the peer completion broadcast wakes exactly once', async ({ page }) => {
  const mock = await installMockApis(page, {
    wakeTimerEnabled: true,
    initialCard: { status: 'streaming', streamId: 'owner-stream', messages: [] },
    peerCard: {
      id: 'card-2', title: 'Fast peer', status: 'streaming', streamId: 'fast-stream',
      messages: [{ id: 'reply', role: 'assistant', content: 'Done', createdAt: new Date().toISOString() }],
    },
  })
  await page.goto(appUrl)
  await emitStreamEvent(page, 'fast-stream', 'done', {})
  // Register strictly after the stable-completion broadcast, not during the grace period.
  await expect.poll(() => mock.readState().columns[0]?.cards['card-2']?.wakeTimerCompleted, {
    timeout: streamingQueuedStateSaveDelayMs + 3000,
  }).toBe(true)
  await page.evaluate(() => {
    window.dispatchEvent(new CustomEvent('chill-vibe:workspace-admin-command', {
      detail: {
        type: 'admin-await-sessions', columnId: 'col-1', cardId: 'card-1',
        targetCardIds: ['card-2'], note: 'Review the fast peer', timeoutMinutes: 60,
      },
    }))
  })
  await expect(page.locator('.pane-tab-panel.is-active .composer-wake-timer-status')).toBeVisible()
  expect(mock.readChatRequests()).toEqual([])
  await emitStreamEvent(page, 'owner-stream', 'done', {})
  await expect.poll(() => mock.readChatRequests().map(request => request.prompt)).toEqual(['Review the fast peer'])
  await expect(page.locator('.pane-tab-panel.is-active .composer-wake-timer-status')).toBeHidden()
})

const holdNextNativeProbe = async (page: Page) => {
  const url = '**/api/provider-session/exists?*'
  await page.route(url, route => route.fulfill({ json: { exists: true } }))
  let release!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  await page.route(url, async route => {
    await gate
    await route.fulfill({ json: { exists: true } })
  }, { times: 1 })
  const started = page.waitForRequest(url)
  return { started, release }
}

const sendToPeer = (page: Page, message: string) => page.evaluate(text => {
  window.dispatchEvent(new CustomEvent('chill-vibe:workspace-admin-command', {
    detail: { type: 'admin-send-session-message', columnId: 'col-1', cardId: 'card-2', message: text },
  }))
}, message)

test('registration during a native probe cannot use the previous turn completion', async ({ page }) => {
  const mock = await installMockApis(page, {
    wakeTimerEnabled: true,
    initialCard: { status: 'idle', messages: [] },
    peerCard: {
      id: 'card-2', title: 'Resuming', status: 'idle', sessionId: 'pi-worker', sessionModel: 'gpt-5.5',
      messages: [{ id: 'reply', role: 'assistant', content: 'Done', createdAt: new Date().toISOString() }],
    },
  })
  mock.readState().columns[0]!.cards['card-2']!.wakeTimerCompleted = true
  await page.goto(appUrl)
  await expect(getActiveComposerTextarea(page)).toBeVisible()
  const probe = await holdNextNativeProbe(page)
  await sendToPeer(page, 'Next task')
  await probe.started
  await page.evaluate(() => {
    window.dispatchEvent(new CustomEvent('chill-vibe:workspace-admin-command', {
      detail: {
        type: 'admin-await-sessions', columnId: 'col-1', cardId: 'card-1',
        targetCardIds: ['card-2'], note: 'Check next task', timeoutMinutes: 60,
      },
    }))
  })
  const prompts = () => mock.readChatRequests().map(request => request.prompt)
  try {
    await expect.poll(() => prompts().length || mock.readState().columns[0]?.cards['card-1']?.wakeTimerPendingTargetIds)
      .toEqual(['card-2'])
  } finally {
    probe.release()
  }
  await expect.poll(prompts).toEqual(['Next task'])
  await emitStreamEvent(page, mock.requestStreamId(0), 'done', {})
  await expect.poll(prompts).toEqual(['Next task', 'Check next task'])
})

test('superseded auto-urge probe cannot block a late wait after manual completion', async ({ page }) => {
  const mock = await installMockApis(page, {
    wakeTimerEnabled: true,
    initialCard: { status: 'idle', messages: [] },
    peerCard: {
      id: 'card-2', title: 'Working peer', status: 'streaming', streamId: 'first-turn',
      sessionId: 'pi-worker', sessionModel: 'gpt-5.5',
      messages: [{ id: 'reply', role: 'assistant', content: 'Not ready', createdAt: new Date().toISOString() }],
    },
  })
  const state = mock.readState()
  state.columns[0]!.cards['card-2']!.autoUrgeActive = true
  state.settings.autoUrgeEnabled = true
  state.settings.autoUrgeProfiles[0]!.message = 'Stale urge'
  state.settings.autoUrgeProfiles[0]!.successKeyword = 'FINISHED'
  await page.goto(appUrl)
  const probe = await holdNextNativeProbe(page)
  await emitStreamEvent(page, 'first-turn', 'done', {})
  const request = await probe.started
  try {
    await sendToPeer(page, 'Take over')
    await expect.poll(() => mock.readChatRequests().length).toBe(1)
    await emitStreamEvent(page, mock.requestStreamId(0), 'delta', { content: 'FINISHED' })
    await emitStreamEvent(page, mock.requestStreamId(0), 'done', {})
    await expect.poll(() => mock.readState().columns[0]?.cards['card-2']?.wakeTimerCompleted, {
      timeout: streamingQueuedStateSaveDelayMs + 3000,
    }).toBe(true)
    await page.evaluate(() => {
      window.dispatchEvent(new CustomEvent('chill-vibe:workspace-admin-command', {
        detail: {
          type: 'admin-await-sessions', columnId: 'col-1', cardId: 'card-1',
          targetCardIds: ['card-2'], note: 'Check next task', timeoutMinutes: 60,
        },
      }))
    })
    const prompts = () => mock.readChatRequests().map(request => request.prompt)
    await expect.poll(prompts).toEqual(['Take over', 'Check next task'])
  } finally {
    probe.release()
  }
  await (await request.response())?.finished()
  expect(mock.readChatRequests().map(entry => entry.prompt)).toEqual(['Take over', 'Check next task'])
})

test('reset during a native probe cancels the pending auto-urge', async ({ page }) => {
  const mock = await installMockApis(page, {
    wakeTimerEnabled: true,
    initialCard: { status: 'idle', messages: [] },
    peerCard: {
      id: 'card-2', title: 'Working peer', status: 'streaming', streamId: 'first-turn',
      sessionId: 'pi-worker', sessionModel: 'gpt-5.5',
      messages: [{ id: 'reply', role: 'assistant', content: 'Not ready', createdAt: new Date().toISOString() }],
    },
  })
  const state = mock.readState()
  state.columns[0]!.cards['card-2']!.autoUrgeActive = true
  state.settings.autoUrgeEnabled = true
  state.settings.autoUrgeProfiles[0]!.message = 'Stale urge'
  state.settings.autoUrgeProfiles[0]!.successKeyword = 'FINISHED'
  await page.goto(appUrl)
  const probe = await holdNextNativeProbe(page)
  await emitStreamEvent(page, 'first-turn', 'done', {})
  const request = await probe.started
  await sendToPeer(page, '/clear')
  try {
    await expect.poll(() => mock.readState().columns[0]?.cards['card-2']?.messages).toEqual([])
  } finally {
    probe.release()
  }
  await (await request.response())?.finished()
  await sendToPeer(page, 'Fresh start')
  await expect.poll(() => mock.readChatRequests().map(entry => entry.prompt)).toEqual(['Fresh start'])
})

test('an explicit wait follows an asynchronously started auto-urge through its final turn', async ({ page }) => {
  const mock = await installMockApis(page, {
    wakeTimerEnabled: true,
    initialCard: { status: 'idle', wakeTimerActive: true, wakeTimerTargetCardIds: ['card-2'], messages: [] },
    peerCard: {
      id: 'card-2', title: 'Working peer', status: 'streaming', streamId: 'first-turn',
      sessionId: 'pi-worker', sessionModel: 'gpt-5.5',
      messages: [{ id: 'reply', role: 'assistant', content: 'Not ready', createdAt: new Date().toISOString() }],
    },
  })
  const state = mock.readState()
  state.columns[0]!.cards['card-2']!.autoUrgeActive = true
  state.settings.autoUrgeEnabled = true
  state.settings.autoUrgeProfiles[0]!.message = 'Continue the work'
  state.settings.autoUrgeProfiles[0]!.successKeyword = 'FINISHED'
  await page.route('**/api/provider-session/exists?*', route => route.fulfill({ json: { exists: true } }))
  await page.goto(appUrl)
  await getActiveComposerTextarea(page).fill('Review after completion')
  await page.getByRole('button', { name: 'Send message' }).click()
  const status = page.locator('.pane-tab-panel.is-active .composer-wake-timer-status')
  await expect(status).toBeVisible()
  await emitStreamEvent(page, 'first-turn', 'done', {})
  const prompts = () => mock.readChatRequests().map(request => request.prompt)
  await expect.poll(prompts).toEqual(['Continue the work'])
  await expect(status).toBeVisible()
  await emitStreamEvent(page, mock.requestStreamId(0), 'delta', { content: 'FINISHED' })
  await emitStreamEvent(page, mock.requestStreamId(0), 'done', {})
  await expect.poll(prompts).toEqual(['Continue the work', 'Review after completion'])
})

test('workspace wake timer releases only after a running peer stays normally completed', async ({ page }) => {
  const mock = await installMockApis(page, {
    wakeTimerEnabled: true,
    initialCard: {
      status: 'idle',
      provider: 'codex',
      model: 'gpt-5.5',
      wakeTimerActive: true,
      wakeTimerMode: 'workspace-agents',
      messages: [],
    },
    peerCard: {
      id: 'card-2',
      title: 'Running peer',
      status: 'streaming',
      streamId: 'peer-stream-1',
      sessionId: 'peer-session-1',
      sessionModel: 'gpt-5.5',
      provider: 'codex',
      model: 'gpt-5.5',
      messages: [{
        id: 'peer-assistant-1',
        role: 'assistant',
        content: 'Still working',
        createdAt: new Date().toISOString(),
      }],
    },
  })
  await page.goto(appUrl)

  const textarea = getActiveComposerTextarea(page)
  await textarea.fill('Wake after the peer is really done')
  await page.getByRole('button', { name: 'Send message' }).click()

  await expect(page.locator('.composer-wake-timer-status')).toContainText('Waiting for 1 other agent')
  await expect.poll(() => mock.readRequests()).toEqual([])

  await emitStreamEvent(page, 'peer-stream-1', 'done', {})
  await page.waitForTimeout(900)
  await expect.poll(() => mock.readRequests()).toEqual([])
  await expect.poll(() => mock.readChatRequests(), { timeout: 3000 }).toHaveLength(1)
  await expect.poll(() => mock.readChatRequests()[0]?.prompt).toContain('Wake after the peer is really done')
})

test('workspace wake timer never releases a restored batch while another agent is still running', async ({ page }) => {
  const mock = await installMockApis(page, {
    wakeTimerEnabled: true,
    initialCard: {
      status: 'idle',
      provider: 'codex',
      model: 'gpt-5.5',
      wakeTimerActive: true,
      wakeTimerMode: 'workspace-agents',
      wakeTimerArmedAt: '2026-07-25T00:00:00.000Z',
      wakeTimerPendingTargetIds: [],
      wakeTimerQueuedSends: [{
        id: 'wake-restored-1',
        prompt: '/commit-pull-merge-push',
        attachments: [],
      }],
      messages: [],
    },
    peerCard: {
      id: 'card-2',
      title: 'Still running peer',
      status: 'streaming',
      streamId: 'peer-stream-restored',
      sessionId: 'peer-session-restored',
      sessionModel: 'gpt-5.5',
      provider: 'codex',
      model: 'gpt-5.5',
      messages: [{
        id: 'peer-assistant-restored',
        role: 'assistant',
        content: 'Still working',
        createdAt: new Date().toISOString(),
      }],
    },
  })
  await page.goto(appUrl)

  await expect(page.locator('.composer-wake-timer-status')).toContainText('1 message')
  await page.waitForTimeout(1500)
  await expect.poll(() => mock.readRequests()).toEqual([])
  await expect.poll(
    () => mock.readState().columns[0]?.cards['card-1']?.wakeTimerQueuedSends?.length,
  ).toBe(1)
})

test('left-tab wake timer chains onto a left neighbour that is itself waiting to wake', async ({ page }) => {
  const mock = await installMockApis(page, {
    wakeTimerEnabled: true,
    initialCard: {
      status: 'idle',
      provider: 'codex',
      model: 'gpt-5.5',
      wakeTimerActive: true,
      wakeTimerMode: 'duration',
      wakeTimerDurationMinutes: 600,
      wakeTimerArmedAt: '2026-07-28T00:00:00.000Z',
      wakeTimerWakeAt: '2099-01-01T00:00:00.000Z',
      wakeTimerPendingTargetIds: [],
      wakeTimerQueuedSends: [{
        id: 'wake-left-1',
        prompt: 'Left tab runs first',
        attachments: [],
      }],
      messages: [],
    },
    peerCard: {
      id: 'card-2',
      title: 'Chained follow-up',
      status: 'idle',
      provider: 'codex',
      model: 'gpt-5.5',
      wakeTimerActive: true,
      wakeTimerMode: 'left-tab',
      messages: [],
    },
  })
  await page.goto(appUrl)

  await page.locator('.pane-tab', { hasText: 'Chained follow-up' }).click()
  await expect(page.locator('.pane-tab.is-active .pane-tab-label')).toHaveText('Chained follow-up')
  const textarea = getActiveComposerTextarea(page)
  await textarea.fill('Run only after the left tab really finishes')
  await page.getByRole('button', { name: 'Send message' }).click()

  // 左邻自己还压着批次（idle 但未完成），链式模式必须继续等，不能立刻发车。
  await expect(page.locator('.pane-tab-panel.is-active .composer-wake-timer-status'))
    .toContainText('Waiting for the left tab')
  await page.waitForTimeout(1500)
  await expect.poll(() => mock.readChatRequests()).toEqual([])
  await expect.poll(
    () => mock.readState().columns[0]?.cards['card-2']?.wakeTimerPendingTargetIds,
  ).toEqual(['card-1'])

  // 左邻的批次被取消后它永远不会自己开跑，下游必须解锁而不是永久卡死。
  await page.locator('.pane-tab', { hasText: 'Feature Chat' }).click()
  await expect(page.locator('.pane-tab.is-active .pane-tab-label')).toHaveText('Feature Chat')
  await page.locator('.pane-tab-panel.is-active .composer-wake-timer-status button', {
    hasText: 'Cancel',
  }).click()

  await expect.poll(() => mock.readChatRequests(), { timeout: 5000 }).toHaveLength(1)
  await expect.poll(() => mock.readChatRequests()[0]?.prompt)
    .toContain('Run only after the left tab really finishes')
})

test('left-clicking send while a card is running interrupts and sends immediately', async ({ page }) => {
  const mock = await installMockApis(page)
  await page.goto(appUrl)

  const textarea = getActiveComposerTextarea(page)
  const sendButton = page.getByRole('button', { name: 'Send message' })

  await expect(textarea).toBeVisible()
  await textarea.fill('Send this follow-up now')
  await expect(sendButton).toBeEnabled()
  await expect(sendButton).toHaveAttribute('title', /Right-click sends later/)

  await sendButton.click()

  await expect(textarea).toHaveValue('')
  await expect(page.locator('.composer-queued-send')).toHaveCount(0)
  await expect.poll(() => mock.readRequests()).toHaveLength(2)
  await expect.poll(() => mock.readRequests()[0]).toBe('stop:stream-1')
  await expect.poll(() => mock.readRequests()[1]).toContain('Latest user message:\nSend this follow-up now')
  await mock.expectPersistedStream(0)
  await expect.poll(() => mock.readState().columns[0]?.cards['card-1']?.messages[1]?.meta?.stopReason).toBe('user-interrupt')
})

// 症状（2026-11-20 用户）：流式中发消息会杀掉会话里在跑的子 agent。要的是「消息立马发、子 agent 别死」：
// 能插进正在跑的回合就只插话，不 stop、不开新回合，卡片继续 streaming。
test('left-click send on a running Claude card injects into the live turn instead of interrupting', async ({ page }) => {
  const mock = await installMockApis(page, {
    injectAccepted: true,
    initialCard: {
      status: 'streaming',
      streamId: 'stream-1',
      sessionId: 'claude-session-1',
      sessionModel: 'claude-opus-5-5',
      provider: 'claude' as const,
      model: 'claude-opus-5-5',
      messages: [{ id: 'assistant-1', role: 'assistant', content: 'Still answering', createdAt: new Date().toISOString() }],
    },
  })
  await page.goto(appUrl)

  const textarea = getActiveComposerTextarea(page)
  await expect(textarea).toBeVisible()
  await textarea.fill('Mid-turn follow-up')
  await page.getByRole('button', { name: 'Send message' }).click()

  await expect(textarea).toHaveValue('')
  await expect.poll(() => mock.readRequests()).toEqual(['inject:stream-1:Mid-turn follow-up'])
  await expect(page.locator('.composer-queued-send')).toHaveCount(0)
  await expect(page.locator('.message-user')).toContainText('Mid-turn follow-up')
  // The live message is immediate, but the first streaming snapshot can take 5s (the default assertion timeout).
  await expect.poll(() => {
    const card = mock.readState().columns[0]?.cards['card-1']
    return card?.messages.map((message) => `${message.role}:${message.content}`)
  }, { timeout: streamingQueuedStateSaveDelayMs + 3000 }).toEqual(['assistant:Still answering', 'user:Mid-turn follow-up'])
  const card = mock.readState().columns[0]?.cards['card-1']
  expect(card?.status).toBe('streaming')
  expect(card?.streamId).toBe('stream-1')
  expect(card?.sessionId).toBe('claude-session-1')
})

test('left-click send still dispatches when the stale stream never emits done after stop', async ({ page }) => {
  const mock = await installMockApis(page, {
    autoEmitDoneOnStop: false,
  })
  await page.goto(appUrl)

  const textarea = getActiveComposerTextarea(page)
  const sendButton = page.getByRole('button', { name: 'Send message' })

  await textarea.fill('Recover this stale running card')
  await sendButton.click()

  await expect.poll(() => mock.readRequests()[0]).toBe('stop:stream-1')
  await expect.poll(() => mock.readRequests()[1]).toContain(
    'Latest user message:\nRecover this stale running card',
  )
  await mock.expectPersistedStream(0)
  await expect.poll(() => mock.readState().columns[0]?.cards['card-1']?.messages[1]?.meta?.stopReason).toBe('user-interrupt')
})

test('a completed native Codex turn finalizes locally instead of ghost-continuing after stream loss', async ({ page }) => {
  const mock = await installMockApis(page, {
    nativeTurnCompletion: 'completed',
  })
  let probes = 0
  page.on('request', request => {
    if (request.url().endsWith('/api/chat/native-turn-completion')) probes++
  })
  await page.goto(appUrl)

  await emitStreamEvent(page, 'stream-1', 'error', {
    message: 'Stream not found.',
    recoverable: true,
    recoveryMode: 'resume-session',
    sessionId: 'session-1',
  })

  await expect.poll(() => mock.readState().columns[0]?.cards['card-1']?.status).toBe('idle')
  await expect.poll(() => mock.readState().columns[0]?.cards['card-1']?.streamId).toBeUndefined()
  expect(probes).toBe(1)
  await expect.poll(() => mock.readRequests()).toEqual([])
})

test('right-clicking send while a card is running queues the composer message', async ({ page }) => {
  const mock = await installMockApis(page)
  await page.goto(appUrl)

  const textarea = getActiveComposerTextarea(page)
  const sendButton = page.getByRole('button', { name: 'Send message' })

  await expect(textarea).toBeVisible()
  await textarea.fill('Right-click queue item')
  await sendButton.click({ button: 'right' })

  await expect(textarea).toHaveValue('')
  await expect(page.locator('.composer-queued-send')).toContainText('Right-click queue item')
  await expect.poll(() => mock.readRequests()).toEqual([])
})

test('editing a later queued message lets earlier items run but holds its turn and keeps the draft', async ({ page }) => {
  const mock = await installMockApis(page)
  await page.goto(appUrl)
  const draft = getActiveComposerTextarea(page)
  for (const message of ['First', 'Second', 'Third', 'Fourth']) {
    await draft.fill(message)
    await page.getByRole('button', { name: 'Send message' }).click({ button: 'right' })
  }
  await draft.fill('Only a draft')
  const queue = page.locator('.composer-queued-send')
  await queue.getByRole('button', { name: '4 queued' }).click({ timeout: 3000 })
  await queue.getByRole('button', { name: 'Withdraw' }).nth(2).click()
  await queue.getByRole('button', { name: 'Edit' }).nth(1).click()
  const editor = queue.getByRole('textbox')
  await expect(editor).toHaveValue('Second')
  await editor.fill('Updated')
  expect(mock.readRequests()).toEqual([])
  await emitStreamEvent(page, 'stream-1', 'done', {})
  await expect.poll(() => mock.readRequests()).toEqual(['message:First'])
  await emitStreamEvent(page, mock.requestStreamId(0), 'done', {})
  await expect.poll(() => mock.readState().columns[0]?.cards['card-1']?.status).toBe('idle')
  await expect(queue.getByRole('button', { name: 'Send first now' })).toBeDisabled()
  expect(mock.readRequests()).toEqual(['message:First'])
  await queue.getByRole('button', { name: 'Save' }).click()
  await expect.poll(() => mock.readRequests()).toEqual(['message:First', 'message:Updated'])
  await emitStreamEvent(page, mock.requestStreamId(1), 'done', {})
  await expect.poll(() => mock.readRequests()).toEqual(['message:First', 'message:Updated', 'message:Fourth'])
  await expect(draft).toHaveValue('Only a draft')
})

test('discarding a due queue edit with Escape sends the original only once', async ({ page }) => {
  const mock = await installMockApis(page)
  await page.goto(appUrl)
  await getActiveComposerTextarea(page).fill('Original')
  await page.getByRole('button', { name: 'Send message' }).click({ button: 'right' })
  const queue = page.locator('.composer-queued-send')
  await queue.getByRole('button', { name: '1 queued' }).click({ timeout: 3000 })
  await queue.getByRole('button', { name: 'Edit' }).click()
  const editor = queue.getByRole('textbox')
  await editor.fill('Changed')
  await emitStreamEvent(page, 'stream-1', 'done', {})
  await expect.poll(() => mock.readState().columns[0]?.cards['card-1']?.status).toBe('idle')
  expect(mock.readRequests()).toEqual([])
  await editor.press('Escape')
  await expect.poll(() => mock.readRequests()).toEqual(['message:Original'])
  await expect(queue).toHaveCount(0)
})

test('a saved queue edit survives reload with its original attachment and never sends on idle', async ({ page }) => {
  const attachment = { id: 'image-1', fileName: 'screen.png', mimeType: 'image/png' as const, sizeBytes: 128 }
  const mock = await installMockApis(page, {
    initialCard: {
      status: 'idle', messages: [],
      queuedSends: [{ id: 'with-image', prompt: 'Before', attachments: [attachment] }],
    },
  })
  await page.goto(appUrl)
  const queue = page.locator('.composer-queue')
  await queue.getByRole('button', { name: '1 queued' }).click()
  await queue.getByRole('button', { name: 'Edit' }).click()
  await expect(queue).toContainText('screen.png')
  await queue.getByRole('textbox').fill('After')
  await queue.getByRole('textbox').press('Control+Enter')
  await expect.poll(() => mock.readState().columns[0]?.cards['card-1']?.queuedSends)
    .toEqual([{ id: 'with-image', prompt: 'After', attachments: [attachment] }])
  await page.reload()
  await expect(queue).toContainText('After')
  await queue.getByRole('button', { name: '1 queued' }).click()
  await expect(queue).toContainText('screen.png')
  expect(mock.readRequests()).toEqual([])
})

test('leaving the tab releases a blocked queue and cancelling all does not send the edited item', async ({ page }) => {
  const mock = await installMockApis(page, {
    peerCard: { id: 'peer', title: 'Another chat', status: 'idle', messages: [] },
  })
  await page.goto(appUrl)
  const draft = getActiveComposerTextarea(page)
  const queue = page.locator('.composer-queue')
  const enqueueAndEdit = async (prompt: string) => {
    await draft.fill(prompt)
    await page.locator('.pane-tab-panel.is-active').getByRole('button', { name: 'Send message' }).click({ button: 'right' })
    await queue.getByRole('button', { name: '1 queued' }).click()
    await queue.getByRole('button', { name: 'Edit' }).click()
    await queue.getByRole('textbox').fill('Unsaved change')
  }
  await enqueueAndEdit('First version')
  await emitStreamEvent(page, 'stream-1', 'done', {})
  await expect.poll(() => mock.readState().columns[0]?.cards['card-1']?.status).toBe('idle')
  await page.locator('button[data-pane-tab-id="peer"]').click()
  await expect.poll(() => mock.readRequests()).toEqual(['message:First version'])
  await page.locator('button[data-pane-tab-id="card-1"]').click()
  await enqueueAndEdit('Back to draft')
  await emitStreamEvent(page, mock.requestStreamId(0), 'done', {})
  await expect.poll(() => mock.readState().columns[0]?.cards['card-1']?.status).toBe('idle')
  await queue.getByRole('button', { name: 'Cancel all' }).click()
  await expect(queue).toHaveCount(0)
  await expect(draft).toHaveValue('Back to draft')
  expect(mock.readRequests()).toEqual(['message:First version'])
})

test('Send now dispatches the first queued item before an edited second item', async ({ page }) => {
  const mock = await installMockApis(page)
  await page.goto(appUrl)
  for (const prompt of ['Priority', 'Later']) {
    await getActiveComposerTextarea(page).fill(prompt)
    await page.getByRole('button', { name: 'Send message' }).click({ button: 'right' })
  }
  const queue = page.locator('.composer-queue')
  await queue.getByRole('button', { name: '2 queued' }).click()
  await queue.getByRole('button', { name: 'Edit' }).nth(1).click()
  await queue.getByRole('button', { name: 'Send first now' }).click()
  await expect.poll(() => mock.readRequests()[1]).toContain('Priority')
  await expect(queue.getByRole('textbox')).toHaveValue('Later')
  await expect.poll(() => mock.readState().columns[0]?.cards['card-1']?.queuedSends?.map((item) => item.prompt))
    .toEqual(['Later'])
})

test('queued messages survive a renderer reload without dispatching on startup', async ({ page }) => {
  const mock = await installMockApis(page)
  await page.goto(appUrl)

  const textarea = getActiveComposerTextarea(page)
  const sendButton = page.getByRole('button', { name: 'Send message' })
  await textarea.fill('Keep this queued across reload')
  await sendButton.click({ button: 'right' })

  await expect.poll(
    () => mock.readState().columns[0]?.cards['card-1']?.queuedSends?.[0]?.prompt,
  ).toBe('Keep this queued across reload')
  await page.reload()

  await expect(page.locator('.composer-queued-send')).toContainText('Keep this queued across reload')
  await expect.poll(() => mock.readRequests()).toEqual([])
})

test('queued messages can be cancelled before they are sent', async ({ page }) => {
  const mock = await installMockApis(page)
  await page.goto(appUrl)

  const textarea = getActiveComposerTextarea(page)
  const sendButton = page.getByRole('button', { name: 'Send message' })

  await textarea.fill('Cancel this queued prompt')
  await sendButton.click({ button: 'right' })
  await expect(page.locator('.composer-queued-send')).toBeVisible()

  await page.getByRole('button', { name: 'Cancel' }).click()

  await expect(page.locator('.composer-queued-send')).toHaveCount(0)
  await emitStreamEvent(page, 'stream-1', 'done', {})
  await expect.poll(() => mock.readRequests()).toEqual([])
})

test('queued messages can be sent now by intentionally interrupting the running card', async ({ page }) => {
  const mock = await installMockApis(page)
  await page.goto(appUrl)

  const textarea = getActiveComposerTextarea(page)
  const sendButton = page.getByRole('button', { name: 'Send message' })

  await textarea.fill('Send this queued prompt now')
  await sendButton.click({ button: 'right' })
  await expect(page.locator('.composer-queued-send')).toBeVisible()

  await page.getByRole('button', { name: 'Send now' }).click()

  await expect.poll(() => mock.readRequests()).toHaveLength(2)
  await expect.poll(() => mock.readRequests()[0]).toBe('stop:stream-1')
  await expect.poll(() => mock.readRequests()[1]).toContain('Latest user message:\nSend this queued prompt now')
  await expect(page.locator('.composer-queued-send')).toHaveCount(0)
  await expect.poll(() => mock.readState().columns[0]?.cards['card-1']?.messages[1]?.meta?.stopReason).toBe('user-interrupt')
})

// 2026-09-11 之前这里断言 sessionId 必须为 undefined（pitfall #118 的硬杀年代前提）。
// 软中断后进程与原生会话都活着，follow-up 必须带原 sessionId、发原文而不是 seeded 摘要。
test('sending a queued running Claude chat now keeps the softly interrupted session id for the follow-up', async ({ page }) => {
  const mock = await installMockApis(page, {
    initialCard: {
      status: 'streaming',
      streamId: 'stream-1',
      sessionId: 'claude-session-1',
      provider: 'claude',
      model: 'claude-opus-4-7',
      messages: [
        {
          id: 'assistant-1',
          role: 'assistant',
          content: 'Still answering from Claude',
          createdAt: new Date().toISOString(),
        },
      ],
    },
  })
  await page.goto(appUrl)

  const textarea = getActiveComposerTextarea(page)
  const sendButton = page.getByRole('button', { name: 'Send message' })

  await expect(textarea).toBeVisible()
  await textarea.fill('Use this replacement instruction')
  await sendButton.click({ button: 'right' })
  await page.getByRole('button', { name: 'Send now' }).click()

  await expect.poll(() => mock.readRequests()[0]).toBe('stop:stream-1')
  await expect.poll(() => mock.readChatRequests()[0]?.prompt).toContain('Use this replacement instruction')
  await expect.poll(() => mock.readChatRequests()[0]?.sessionId).toBe('claude-session-1')
  expect(mock.readChatRequests()[0]?.prompt).not.toContain('Latest user message:')
  await expect(page.locator('.message-entry-user').filter({ hasText: 'Use this replacement instruction' })).toBeVisible()
  await expect.poll(() => mock.readState().columns[0]?.cards['card-1']?.messages[1]?.meta?.stopReason).toBe('user-interrupt')
  await expect(page.locator('.streaming-indicator')).toContainText('Writing')
})

// 2026-10-12 现场：左键打断 Claude 卡，stop IPC 437ms 才到服务端，250ms 本地兜底先按
// 「没回执」收尾并清了 sessionId；服务端其实软中断成功，follow-up 却 seeded 冷启动，
// 把历史截图重新附上让模型再读一遍。回执未到时兜底必须等，回执说软中断就保会话。
const slowAckClaudeCard = {
  status: 'streaming' as const,
  streamId: 'stream-1',
  sessionId: 'claude-session-1',
  provider: 'claude' as const,
  model: 'claude-opus-4-7',
  messages: [
    {
      id: 'assistant-1',
      role: 'assistant' as const,
      content: 'Still answering from Claude',
      createdAt: new Date().toISOString(),
    },
  ],
}

test('left-click interrupt keeps the Claude session when the soft-stop ack is slower than the local fallback', async ({ page }) => {
  const mock = await installMockApis(page, {
    initialCard: slowAckClaudeCard,
    stopAck: 'server-result',
    stopDelayMs: 700,
    autoEmitDoneOnStop: true,
  })
  await page.goto(appUrl)

  const textarea = getActiveComposerTextarea(page)
  await expect(textarea).toBeVisible()
  await textarea.fill('Follow up on the screenshot you already read')
  await page.getByRole('button', { name: 'Send message' }).click()

  await expect.poll(() => mock.readRequests()[0]).toBe('stop:stream-1')
  await expect.poll(() => mock.readChatRequests()[0]?.prompt, { timeout: 5000 })
    .toContain('Follow up on the screenshot you already read')
  expect(mock.readChatRequests()[0]?.sessionId).toBe('claude-session-1')
  expect(mock.readChatRequests()[0]?.prompt).not.toContain('Latest user message:')
  await expect.poll(() => mock.readState().columns[0]?.cards['card-1']?.messages[1]?.meta?.stopReason).toBe('user-interrupt')
})

test('left-click interrupt keeps the Claude session when a slow soft-stop ack arrives but done never does', async ({ page }) => {
  const mock = await installMockApis(page, {
    initialCard: slowAckClaudeCard,
    stopAck: 'server-result',
    stopDelayMs: 700,
    autoEmitDoneOnStop: false,
  })
  await page.goto(appUrl)

  const textarea = getActiveComposerTextarea(page)
  await expect(textarea).toBeVisible()
  await textarea.fill('Continue without losing the session')
  await page.getByRole('button', { name: 'Send message' }).click()

  await expect.poll(() => mock.readRequests()[0]).toBe('stop:stream-1')
  await expect.poll(() => mock.readChatRequests()[0]?.prompt, { timeout: 5000 })
    .toContain('Continue without losing the session')
  expect(mock.readChatRequests()[0]?.sessionId).toBe('claude-session-1')
  expect(mock.readChatRequests()[0]?.prompt).not.toContain('Latest user message:')
  await mock.expectPersistedStream(0)
})

test('left-click interrupt still clears the session when the slow stop ack reports a hard kill', async ({ page }) => {
  const mock = await installMockApis(page, {
    initialCard: slowAckClaudeCard,
    stopAck: 'no-content',
    stopDelayMs: 700,
    autoEmitDoneOnStop: false,
  })
  await page.goto(appUrl)

  const textarea = getActiveComposerTextarea(page)
  await expect(textarea).toBeVisible()
  await textarea.fill('Hard-killed turn falls back to replay')
  await page.getByRole('button', { name: 'Send message' }).click()

  await expect.poll(() => mock.readChatRequests()[0]?.prompt, { timeout: 5000 })
    .toContain('Hard-killed turn falls back to replay')
  expect(mock.readChatRequests()[0]?.sessionId).toBeUndefined()
  expect(mock.readRequests()[0]).toBe('stop:stream-1')
})

test('sending during /compact still waits for the compaction stream to finish', async ({ page }) => {
  const mock = await installMockApis(page, {
    initialCard: {
      status: 'idle',
      messages: [],
    },
    autoEmitDoneOnStop: true,
  })
  await page.goto(appUrl)

  const textarea = getActiveComposerTextarea(page)
  const sendButton = page.getByRole('button', { name: 'Send message' })

  await expect(textarea).toBeVisible()

  await textarea.fill('/compact')
  await sendButton.click()

  await expect.poll(() => mock.readRequests()).toEqual(['message:/compact'])
  await mock.expectPersistedStream(0)

  await textarea.fill('Follow-up after compact')
  const runningSendButton = page.getByRole('button', { name: 'Send message' })
  await expect(runningSendButton).toBeVisible()
  await runningSendButton.click()

  await expect(textarea).toHaveValue('')
  await expect.poll(() => mock.readRequests()).toEqual(['message:/compact'])

  await emitStreamEvent(page, mock.requestStreamId(0), 'done', {})

  await expect.poll(() => {
    const requests = mock.readRequests()
    return (
      requests.length === 2 &&
      requests[0] === 'message:/compact' &&
      requests[1]?.includes('Follow-up after compact')
    )
  }).toBe(true)
  await mock.expectPersistedStream(1)
})

test('an auto-compaction boundary mid-stream does not turn later sends into queued ones', async ({ page }) => {
  // 症状：长会话 streaming 久了以后，用户输入的消息全部自动变成「已延后」。
  // 根因：自动压缩往流里塞了一条隐藏的 `/compact` user 消息，它此后一直是 latest
  // user message，旧判据不分手动/自动，于是整轮 streaming 的普通发送都只排队不打断。
  // 直接预置自动压缩留下的隐藏边界消息 —— 它就是 App 在流中途 upsert 的那一条，
  // 也是此后整轮 streaming 里的 latest user message。
  const mock = await installMockApis(page, {
    autoEmitDoneOnStop: true,
    initialCard: {
      status: 'streaming',
      streamId: 'stream-1',
      messages: [
        {
          id: 'assistant-1',
          role: 'assistant',
          content: 'Still answering',
          createdAt: '2026-08-16T00:00:00.000Z',
        },
        {
          id: 'codex:stream-1:compact-boundary:compaction-item-1',
          role: 'user',
          content: '/compact',
          createdAt: '2026-08-16T00:00:01.000Z',
          meta: {
            compactBoundary: 'true',
            compactTrigger: 'auto',
            compactHidden: 'true',
          },
        },
      ],
    },
  })
  await page.goto(appUrl)

  const textarea = getActiveComposerTextarea(page)
  await expect(textarea).toBeVisible()

  await textarea.fill('Keep going after the auto compaction')
  await page.getByRole('button', { name: 'Send message' }).click()

  // 左键 = 立即发送：必须打断当前流并把消息发出去，而不是静静躺进 FIFO 队列。
  await expect
    .poll(() => {
      const requests = mock.readRequests()
      return (
        requests[0] === 'stop:stream-1' &&
        requests[1]?.includes('Keep going after the auto compaction')
      )
    })
    .toBe(true)
})

test('Send now escapes a stale compact boundary instead of requeueing forever', async ({ page }) => {
  const mock = await installMockApis(page, {
    initialCard: {
      status: 'idle',
      messages: [],
    },
    autoEmitDoneOnStop: false,
  })
  await page.goto(appUrl)

  const textarea = getActiveComposerTextarea(page)
  const sendButton = page.getByRole('button', { name: 'Send message' })

  await textarea.fill('/compact')
  await sendButton.click()
  await expect.poll(() => mock.readRequests()).toEqual(['message:/compact'])

  await textarea.fill('Interrupt the stale compact run')
  await sendButton.click()
  await expect(page.locator('.composer-queued-send')).toContainText('Interrupt the stale compact run')

  await page.getByRole('button', { name: 'Send now' }).click()

  await expect.poll(() => mock.readRequests()[1]).toBe(`stop:${mock.requestStreamId(0)}`)
  await expect.poll(() => mock.readRequests()[2]).toContain(
    'Latest user message:\nInterrupt the stale compact run',
  )
  await expect(page.locator('.composer-queued-send')).toHaveCount(0)
  await mock.expectPersistedStream(1)
})

test('send now locally settles an impossible streaming card with no stream id', async ({ page }) => {
  const mock = await installMockApis(page, {
    initialCard: {
      status: 'streaming',
      streamId: undefined,
      sessionId: 'stale-session-without-stream',
      messages: [{
        id: 'assistant-before-stale-state',
        role: 'assistant',
        content: 'The old run lost its stream ownership.',
        createdAt: new Date().toISOString(),
      }],
    },
  })
  await page.goto(appUrl)

  const textarea = getActiveComposerTextarea(page)
  await textarea.fill('Recover a card with no stream id')
  await page.getByRole('button', { name: 'Send message' }).click()

  await expect.poll(() => mock.readRequests()[0]).toContain(
    'Latest user message:\nRecover a card with no stream id',
  )
  await mock.expectPersistedStream(0)
  await expect(page.locator('.composer-queued-send')).toHaveCount(0)
})

test('answering a live ask-user activity preserves the prior prose and then sends the answer', async ({ page }) => {
  const mock = await installMockApis(page, { autoEmitDoneOnStop: true })
  await page.goto(appUrl)

  await expect(getActiveComposerTextarea(page)).toBeVisible()

  await emitStreamEvent(page, 'stream-1', 'assistant_message', {
    itemId: 'assistant-item-1',
    content: 'I reviewed the previous work and found the risky path.',
  })
  await emitStreamEvent(page, 'stream-1', 'activity', askUserActivity)

  await expect(page.locator('article.message.message-assistant').filter({ hasText: 'I reviewed the previous work and found the risky path.' })).toBeVisible()
  await expect(page.locator('.ask-user-card')).toBeVisible()
  await page.locator('.ask-user-option').filter({ hasText: 'Fast' }).click()
  await page.locator('.ask-user-submit').click()

  await expect.poll(() => mock.readRequests()).toEqual([
    'stop:stream-1',
    'message:Fast',
  ])
  await mock.expectPersistedStream(0)
  expect(mock.readState().columns[0]?.cards['card-1']?.messages.map((message) => message.role))
    .toEqual(['assistant', 'assistant', 'assistant', 'system', 'user'])
})

test('answering a live ask-user activity stops the waiting stream and immediately sends the answer', async ({ page }) => {
  const mock = await installMockApis(page, {
    autoEmitDoneOnStop: true,
    wakeTimerEnabled: true,
    initialCard: {
      status: 'streaming', streamId: 'stream-1', sessionId: 'session-1',
      messages: [{ id: 'assistant-1', role: 'assistant', content: 'Still answering', createdAt: new Date().toISOString() }],
      wakeTimerActive: true, wakeTimerMode: 'duration', wakeTimerDurationMinutes: 30,
    },
  })
  await page.goto(appUrl)

  await expect(getActiveComposerTextarea(page)).toBeVisible()

  const send = page.getByRole('button', { name: 'Send message' })
  await expect(send).toHaveAttribute('title', /Send after 30 min/)
  await emitStreamEvent(page, 'stream-1', 'activity', askUserActivity)

  await expect(page.locator('.ask-user-card')).toBeVisible()
  await expect(send).toHaveAttribute('title', 'Send message')
  await expect(page.locator('.composer-wake-notice')).toHaveCount(0)
  await page.locator('.ask-user-option').filter({ hasText: 'Fast' }).click()
  await page.locator('.ask-user-submit').click()

  await expect.poll(() => mock.readRequests()).toEqual([
    'stop:stream-1',
    'message:Fast',
  ])
  await mock.expectPersistedStream(0)
  expect(mock.readState().columns[0]?.cards['card-1']?.messages.map((message) => message.role))
    .toEqual(['assistant', 'assistant', 'system', 'user'])
})

test('answering a restored ask-user card stops the recovered stream and immediately sends the answer', async ({ page }) => {
  const now = new Date().toISOString()
  const mock = await installMockApis(page, {
    initialCard: {
      status: 'streaming',
      streamId: 'stream-1',
      sessionId: 'session-1',
      messages: [createAskUserMessage(now)],
    },
    autoEmitDoneOnStop: true,
  })
  await page.goto(appUrl)

  await expect(getActiveComposerTextarea(page)).toBeVisible()
  await expect(page.locator('.ask-user-card')).toBeVisible()

  await page.locator('.ask-user-option').filter({ hasText: 'Fast' }).click()
  await page.locator('.ask-user-submit').click()

  await expect.poll(() => mock.readRequests()).toEqual([
    'stop:stream-1',
    'message:Fast',
  ])
  await mock.expectPersistedStream(0)
  expect(mock.readState().columns[0]?.cards['card-1']?.messages.map((message) => message.role))
    .toEqual(['assistant', 'system', 'user'])
})

test('answering a restored ask-user card still sends if stop does not emit done', async ({ page }) => {
  const now = new Date().toISOString()
  const mock = await installMockApis(page, {
    initialCard: {
      status: 'streaming',
      streamId: 'stream-1',
      sessionId: 'session-1',
      messages: [createAskUserMessage(now)],
    },
    autoEmitDoneOnStop: false,
  })
  await page.goto(appUrl)

  await expect(getActiveComposerTextarea(page)).toBeVisible()
  await expect(page.locator('.ask-user-card')).toBeVisible()

  await page.locator('.ask-user-option').filter({ hasText: 'Fast' }).click()
  await page.locator('.ask-user-submit').click()

  await expect.poll(() => mock.readRequests()[0]).toBe('stop:stream-1')
  await expect.poll(() => mock.readRequests().filter((entry) => entry === 'stop:stream-1').length).toBe(1)
  await expect.poll(() => mock.readRequests()).toContain('message:Fast')
  await mock.expectPersistedStream(0)
})

test('answering a restored ask-user card still sends if stop says the old stream is gone', async ({ page }) => {
  const now = new Date().toISOString()
  const mock = await installMockApis(page, {
    initialCard: {
      status: 'streaming',
      streamId: 'stream-1',
      sessionId: 'session-1',
      messages: [createAskUserMessage(now)],
    },
    stopResponse: 'not-found',
  })
  await page.goto(appUrl)

  await expect(getActiveComposerTextarea(page)).toBeVisible()
  await expect(page.locator('.ask-user-card')).toBeVisible()

  await page.locator('.ask-user-option').filter({ hasText: 'Fast' }).click()
  await page.locator('.ask-user-submit').click()

  await expect.poll(() => mock.readRequests()[0]).toBe('stop:stream-1')
  await expect.poll(() => mock.readRequests().filter((entry) => entry === 'stop:stream-1').length).toBe(1)
  await expect.poll(() => mock.readRequests()).toContain('message:Fast')
  await mock.expectPersistedStream(0)
})

test('restored answered ask-user cards stay locked and keep the composer at the pane bottom', async ({
  page,
}) => {
  const now = new Date().toISOString()
  await installMockApis(page, {
    initialCard: {
      status: 'idle',
      sessionId: 'session-1',
      messages: [
        createAskUserMessage(now),
        {
          id: 'user-answer-1',
          role: 'user',
          content: 'Fast',
          createdAt: now,
        },
        {
          id: 'assistant-after-answer-1',
          role: 'assistant',
          content: 'Continuing after your answer.',
          createdAt: now,
        },
      ],
    },
  })
  await page.goto(appUrl)

  const askUserCard = page.locator('.ask-user-card').first()
  await expect(askUserCard).toBeVisible()
  await expect(askUserCard).toHaveClass(/is-answered/)
  await expect(askUserCard.locator('.ask-user-submit')).toBeDisabled()
  await expect(askUserCard.locator('.ask-user-submit')).toContainText('Submitted')

  const paneContent = page.locator('.pane-content').first()
  const cardFooter = page.locator('.pane-tab-panel.is-active .card-footer').first()
  const [paneBox, footerBox] = await Promise.all([
    paneContent.boundingBox(),
    cardFooter.boundingBox(),
  ])

  expect(paneBox).not.toBeNull()
  expect(footerBox).not.toBeNull()
  expect(Math.abs((paneBox!.y + paneBox!.height) - (footerBox!.y + footerBox!.height))).toBeLessThanOrEqual(2)
})

test('restored answered merged ask-user cards stay locked after consecutive questions', async ({ page }) => {
  const now = new Date().toISOString()
  const mock = await installMockApis(page, {
    initialCard: {
      status: 'idle',
      sessionId: 'session-1',
      messages: [
        createAskUserMessage(now),
        createFollowUpAskUserMessage(now),
        {
          id: 'user-answer-1',
          role: 'user',
          content: '[1] Which path should I take? -> Fast\n[2] How should I handle the popup question tool? -> Continue',
          createdAt: now,
        },
        {
          id: 'assistant-after-answer-1',
          role: 'assistant',
          content: 'Continuing after your answers.',
          createdAt: now,
        },
      ],
    },
  })
  await page.goto(appUrl)

  const askUserCard = page.locator('.ask-user-card').first()
  await expect(askUserCard).toBeVisible()
  await expect(askUserCard).toHaveClass(/is-answered/)
  await expect(askUserCard.locator('.ask-user-counter')).toContainText('1 / 2')
  await expect(askUserCard.locator('.ask-user-submit')).toBeDisabled()
  await expect(askUserCard.locator('.ask-user-submit')).toContainText('Submitted')
  await expect.poll(() => mock.readRequests()).toEqual([])
})

test('answered merged ask-user cards stay locked after an actual page reload', async ({ page }) => {
  const now = new Date().toISOString()
  const mock = await installMockApis(page, {
    initialCard: {
      status: 'idle',
      sessionId: 'session-1',
      messages: [
        createAskUserMessage(now),
        createFollowUpAskUserMessage(now),
      ],
    },
  })
  await page.goto(appUrl)

  const askUserCard = page.locator('.ask-user-card').first()
  await expect(askUserCard).toBeVisible()
  await expect(askUserCard.locator('.ask-user-counter')).toContainText('1 / 2')

  await askUserCard.locator('.ask-user-option').filter({ hasText: 'Fast' }).click()
  await askUserCard.getByRole('button', { name: 'Next' }).click()
  await askUserCard.locator('.ask-user-option').filter({ hasText: 'Continue' }).click()
  await expect(askUserCard.locator('.ask-user-submit')).toBeEnabled()
  await askUserCard.locator('.ask-user-submit').click()

  await expect.poll(() => mock.readRequests().length).toBe(1)
  await mock.expectPersistedStream(0)
  expect(mock.readState().columns[0]?.cards['card-1']?.messages.map((message) => message.role))
    .toEqual(['assistant', 'assistant', 'user'])

  await page.reload()

  const reloadedAskUserCard = page.locator('.ask-user-card').first()
  await expect(reloadedAskUserCard).toBeVisible()
  await expect(reloadedAskUserCard).toHaveClass(/is-answered/)
  await expect(reloadedAskUserCard.locator('.ask-user-counter')).toContainText('1 / 2')
  await expect(reloadedAskUserCard.locator('.ask-user-submit')).toBeDisabled()
  await expect(reloadedAskUserCard.locator('.ask-user-submit')).toContainText('Submitted')
  await expect.poll(() => mock.readRequests().length).toBe(1)
})

test('choosing ask-user Other keeps the composer anchored to the pane bottom before submit', async ({
  page,
}) => {
  const now = new Date().toISOString()
  await installMockApis(page, {
    initialCard: {
      status: 'idle',
      sessionId: 'session-1',
      messages: [createAskUserMessage(now)],
    },
  })
  await page.goto(appUrl)

  const askUserCard = page.locator('.ask-user-card').first()
  await expect(askUserCard).toBeVisible()
  await askUserCard.locator('.ask-user-option').filter({ hasText: 'Other' }).click()
  await expect(askUserCard.locator('.ask-user-other-input')).toBeVisible()

  const paneContent = page.locator('.pane-content').first()
  const cardFooter = page.locator('.pane-tab-panel.is-active .card-footer').first()
  const [paneBox, footerBox] = await Promise.all([
    paneContent.boundingBox(),
    cardFooter.boundingBox(),
  ])

  expect(paneBox).not.toBeNull()
  expect(footerBox).not.toBeNull()
  expect(Math.abs((paneBox!.y + paneBox!.height) - (footerBox!.y + footerBox!.height))).toBeLessThanOrEqual(2)
})

test('answering a live ask-user activity still sends if stop does not emit done', async ({ page }) => {
  const mock = await installMockApis(page, { autoEmitDoneOnStop: false })
  await page.goto(appUrl)

  await expect(getActiveComposerTextarea(page)).toBeVisible()
  await emitStreamEvent(page, 'stream-1', 'activity', askUserActivity)

  await expect(page.locator('.ask-user-card')).toBeVisible()
  await page.locator('.ask-user-option').filter({ hasText: 'Fast' }).click()
  await page.locator('.ask-user-submit').click()

  await expect.poll(() => mock.readRequests()[0]).toBe('stop:stream-1')
  await expect.poll(() => mock.readRequests().filter((entry) => entry === 'stop:stream-1').length).toBe(1)
  await expect.poll(() => mock.readRequests()).toContain('message:Fast')
  await mock.expectPersistedStream(0)
})

test('old answered ask-user cards allow ordinary queued send-now interrupts', async ({ page }) => {
  const now = new Date().toISOString()
  const mock = await installMockApis(page, {
    initialCard: {
      status: 'streaming',
      streamId: 'stream-1',
      sessionId: 'session-1',
      messages: [
        createAskUserMessage(now),
        {
          id: 'user-answer-1',
          role: 'user',
          content: 'Fast',
          createdAt: now,
        },
        {
          id: 'assistant-2',
          role: 'assistant',
          content: 'Working after your answer',
          createdAt: now,
        },
      ],
    },
    autoEmitDoneOnStop: true,
  })
  await page.goto(appUrl)

  const textarea = getActiveComposerTextarea(page)
  const sendButton = page.getByRole('button', { name: 'Send message' })

  await expect(textarea).toBeVisible()
  await textarea.fill('Interrupt the new work')
  await sendButton.click({ button: 'right' })
  await page.getByRole('button', { name: 'Send now' }).click()

  await expect.poll(() => mock.readRequests()).toHaveLength(2)
  await expect.poll(() => mock.readRequests()[0]).toBe('stop:stream-1')
  await expect.poll(() => mock.readRequests()[1]).toContain('Latest user message:\nInterrupt the new work')
  await mock.expectPersistedStream(0)
})

test('reused ask-user itemId does not inherit an earlier answered state', async ({ page }) => {
  const now = new Date().toISOString()
  const mock = await installMockApis(page, {
    initialCard: {
      status: 'idle',
      sessionId: 'session-1',
      messages: [createAskUserMessage(now)],
    },
    autoEmitDoneOnStop: true,
  })
  await page.goto(appUrl)

  const firstCard = page.locator('.ask-user-card').first()
  await expect(firstCard).toBeVisible()

  await firstCard.locator('.ask-user-option').filter({ hasText: 'Fast' }).click()
  await firstCard.locator('.ask-user-submit').click()

  await expect.poll(() => mock.readRequests()).toEqual(['message:Fast'])
  await mock.expectPersistedStream(0)

  await emitStreamEvent(page, mock.requestStreamId(0), 'activity', askUserActivity)

  const latestCard = page.locator('.ask-user-card').last()
  await expect(latestCard).toBeVisible()
  await expect(latestCard).not.toHaveClass(/is-answered/)
  await expect(latestCard.locator('.ask-user-option.is-selected')).toHaveCount(0)
  await expect(latestCard.locator('.ask-user-submit')).toBeDisabled()
  await expect.poll(() => mock.readRequests()).toEqual(['message:Fast'])

  await latestCard.locator('.ask-user-option').filter({ hasText: 'Deep' }).click()
  await expect(latestCard.locator('.ask-user-submit')).toBeEnabled()
  await latestCard.locator('.ask-user-submit').click()

  await expect.poll(() => mock.readRequests()).toEqual([
    'message:Fast',
    `stop:${mock.requestStreamId(0)}`,
    'message:Deep',
  ])
  // The stop route emits done after its HTTP response; let that callback finish before teardown.
  await page.unrouteAll({ behavior: 'wait' })
})

test('reused ask-user itemId does not inherit an unsubmitted draft selection', async ({ page }) => {
  const now = new Date().toISOString()
  const mock = await installMockApis(page, {
    initialCard: {
      status: 'idle',
      sessionId: 'session-1',
      messages: [createAskUserMessage(now)],
    },
    autoEmitDoneOnStop: true,
  })
  await page.goto(appUrl)

  const firstCard = page.locator('.ask-user-card').first()
  const textarea = getActiveComposerTextarea(page)
  const sendButton = page.getByRole('button', { name: 'Send message' })

  await expect(firstCard).toBeVisible()
  await firstCard.locator('.ask-user-option').filter({ hasText: 'Fast' }).click()
  await expect(firstCard.locator('.ask-user-submit')).toBeEnabled()

  await textarea.fill('Start a new run')
  await sendButton.click()

  await expect.poll(() => mock.readRequests()).toEqual(['message:Start a new run'])
  await mock.expectPersistedStream(0)

  await emitStreamEvent(page, mock.requestStreamId(0), 'activity', askUserActivity)

  const latestCard = page.locator('.ask-user-card').last()
  await expect(latestCard).toBeVisible()
  await expect(latestCard).not.toHaveClass(/is-answered/)
  await expect(latestCard.locator('.ask-user-option.is-selected')).toHaveCount(0)
  await expect(latestCard.locator('.ask-user-submit')).toBeDisabled()
  await expect.poll(() => mock.readRequests()).toEqual(['message:Start a new run'])
})

test('updating an existing ask-user card to a later question resets stale local selection state', async ({ page }) => {
  const mock = await installMockApis(page, { autoEmitDoneOnStop: true })
  await page.goto(appUrl)

  await expect(getActiveComposerTextarea(page)).toBeVisible()
  await emitStreamEvent(page, 'stream-1', 'activity', askUserActivity)

  const card = page.locator('.ask-user-card').last()
  await expect(card).toBeVisible()
  await expect(card.locator('.ask-user-question')).toHaveText('Which path should I take?')
  await card.locator('.ask-user-option').filter({ hasText: 'Fast' }).click()
  await expect(card.locator('.ask-user-option.is-selected')).toContainText('Fast')
  await expect(card.locator('.ask-user-submit')).toBeEnabled()

  await emitStreamEvent(page, 'stream-1', 'activity', followUpAskUserActivity)

  const updatedCard = page.locator('.ask-user-card').last()
  await expect(updatedCard).toBeVisible()
  await expect(updatedCard.locator('.ask-user-question')).toHaveText('How should I handle the popup question tool?')
  await expect(updatedCard).not.toHaveClass(/is-answered/)
  await expect(updatedCard.locator('.ask-user-option.is-selected')).toHaveCount(0)
  await expect(updatedCard.locator('.ask-user-submit')).toBeDisabled()
  await expect.poll(() => mock.readRequests()).toEqual([])
})

test('merged consecutive ask-user questions require answering the later question before submit', async ({ page }) => {
  const now = new Date().toISOString()
  const mock = await installMockApis(page, {
    initialCard: {
      status: 'idle',
      sessionId: 'session-1',
      messages: [
        createAskUserMessage(now),
        createFollowUpAskUserMessage(now),
      ],
    },
    autoEmitDoneOnStop: true,
  })
  await page.goto(appUrl)

  const card = page.locator('.ask-user-card').last()
  await expect(card).toBeVisible()
  await expect(card.locator('.ask-user-counter')).toContainText('1 / 2')
  await card.locator('.ask-user-option').filter({ hasText: 'Fast' }).click()
  await expect(card.locator('.ask-user-submit')).toBeDisabled()

  await card.getByRole('button', { name: 'Next' }).click()
  await expect(card.locator('.ask-user-counter')).toContainText('2 / 2')
  await expect(card.locator('.ask-user-question')).toHaveText('How should I handle the popup question tool?')
  await expect(card.locator('.ask-user-option.is-selected')).toHaveCount(0)
  await expect(card.locator('.ask-user-submit')).toBeDisabled()
  await expect.poll(() => mock.readRequests()).toEqual([])

  await card.locator('.ask-user-option').filter({ hasText: 'Continue' }).click()
  await expect(card.locator('.ask-user-submit')).toBeEnabled()
  await card.locator('.ask-user-submit').click()

  await expect.poll(() => mock.readRequests()).toContain(
    'message:[1] Which path should I take? → Fast\n[2] How should I handle the popup question tool? → Continue',
  )
})

test('Astra live effort and asynchronous choices do not stop the turn', async ({ page }) => {
  const mock = await installMockApis(page, {
    injectAccepted: true,
    initialCard: {
      status: 'streaming', streamId: 'stream-1', sessionId: 'session-1', provider: 'codex',
      model: 'gpt-6.3-astra', sessionModel: 'gpt-6.3-astra', messages: [],
    },
  })
  await page.goto(appUrl)
  await expect(getActiveComposerTextarea(page)).toBeVisible()
  await page.locator('.composer-settings-trigger').first().click()
  await page.locator('select.reasoning-select').first().selectOption('high')
  await expect.poll(() => mock.readRequests()).toContain('effort:stream-1:high')
  await page.keyboard.press('Escape')
  await emitStreamEvent(page, 'stream-1', 'activity', { ...askUserActivity, asyncDelivery: true })
  await page.locator('.ask-user-option').filter({ hasText: 'Fast' }).click()
  await page.locator('.ask-user-submit').click()
  await expect.poll(() => mock.readRequests()).toContain('inject:stream-1:Fast')
  expect(mock.readRequests()).not.toContain('stop:stream-1')
})

test('Astra sends a dropped WAV and a single explicit persistent task', async ({ page }) => {
  await installMockApis(page, { initialCard: { status: 'idle', provider: 'codex', model: 'gpt-6.3-astra', messages: [] } })
  await page.route('**/api/attachments', async route => {
    const file = route.request().postDataJSON()
    await route.fulfill({ json: { ...file, id: 'sample.wav', sizeBytes: 32044 } })
  })
  await page.goto(appUrl)
  const textarea = getActiveComposerTextarea(page)
  await textarea.fill('/persis')
  await expect(page.getByText('/persistent', { exact: true }).first()).toBeVisible()
  await textarea.fill('/persistent review this clip')
  await textarea.evaluate(node => {
    const dataTransfer = new DataTransfer()
    dataTransfer.items.add(new File(['RIFF0000WAVE'], 'take.WAV', { type: 'audio/x-wav' }))
    node.dispatchEvent(new DragEvent('drop', { dataTransfer, bubbles: true, cancelable: true }))
  })
  await expect(page.locator('.composer-attachment-item.is-audio')).toContainText('take.WAV')
  const sent = page.waitForRequest('**/api/chat/message')
  await textarea.press('Enter')
  const body = (await sent).postDataJSON()
  expect(body.prompt).toBe('/persistent review this clip')
  expect(body.attachments).toEqual([{ id: 'sample.wav', fileName: 'take.WAV', mimeType: 'audio/wav', sizeBytes: 32044 }])
})

// 2026-12-24：Codex persistent 应是长期勾选项（persistentMode），勾一次后每轮都
// 带 persistent effort，事件保存后重载仍保持勾选。
test('Astra persistent mode is a long-lived card checkbox', async ({ page }) => {
  const mock = await installMockApis(page, {
    initialCard: { status: 'idle', provider: 'codex', model: 'gpt-6.3-astra', messages: [] },
  })
  await page.goto(appUrl)
  const openPersistentRow = async () => {
    await page.locator('.pane-tab-panel.is-active .composer-settings-trigger').first().click()
    const menu = page.locator('.composer-settings-menu').first()
    await expect(menu).toBeVisible()
    return menu.locator('.composer-settings-row', { hasText: 'Persistent' })
  }

  let row = await openPersistentRow()
  const checkbox = row.locator('input[type="checkbox"]')
  await expect(checkbox).not.toBeChecked()
  await checkbox.click()
  await expect(checkbox).toBeChecked()
  await expect.poll(() => mock.readState().columns[0]?.cards['card-1']?.persistentMode).toBe(true)

  await page.reload()
  row = await openPersistentRow()
  await expect(row.locator('input[type="checkbox"]')).toBeChecked()
  await page.keyboard.press('Escape')

  const textarea = getActiveComposerTextarea(page)
  await textarea.fill('review this repo')
  const sent = page.waitForRequest('**/api/chat/message')
  await textarea.press('Enter')
  const body = (await sent).postDataJSON()
  expect(body.prompt).toBe('review this repo')
  expect(body.persistentMode).toBe(true)
})

test('a late stop failure cannot take over a new stream on the same card', async ({ page }) => {
  const mock = await installMockApis(page)
  await page.goto(appUrl)
  await emitStreamEvent(page, 'stream-1', 'session', { sessionId: 'session-1' })
  await page.evaluate(() => {
    window.electronAPI!.stopChat = () => new Promise((_, reject) => {
      window.addEventListener('test:late-stop-failure', () => reject(new Error('late-stop-error')), { once: true })
    })
  })
  await page.locator('.pane-tab-panel.is-active .composer').getByRole('button', { name: /Stop/ }).first().click()
  await emitStreamEvent(page, 'stream-1', 'done', { stopped: true })
  await getActiveComposerTextarea(page).fill('Start a new reply')
  await page.getByRole('button', { name: 'Send message' }).click()
  await expect.poll(() => mock.readChatRequests().length).toBe(1)
  const next = mock.requestStreamId(0)
  await emitStreamEvent(page, next, 'delta', { itemId: 'next', content: 'new' })
  await page.evaluate(() => window.dispatchEvent(new Event('test:late-stop-failure')))
  await emitStreamEvent(page, next, 'delta', { itemId: 'next', content: ' answer' })
  await page.evaluate(() => window.dispatchEvent(new Event('pagehide')))
  await expect.poll(() => mock.readState().columns[0]?.cards['card-1']?.messages.at(-1)?.content).toBe('new answer')
  expect(mock.readState().columns[0]?.cards['card-1']).toMatchObject({ status: 'streaming', streamId: next })
})

test('two reconnects after missing the start of a long reply never append its retained suffix twice', async ({ page }) => {
  const mock = await installMockApis(page, { initialCard: {
    status: 'streaming', streamId: 'stream-1', sessionId: 'session-1', messages: [],
  } })
  for (let attempt = 0; attempt < 2; attempt++) {
    if (attempt) await page.reload()
    else await page.goto(appUrl)
    await emitStreamEvent(page, 'stream-1', 'session', { sessionId: 'session-1' })
    await page.evaluate((again) => {
      const send = (data: unknown) => (window as StreamTestWindow).__emitMockChatStreamEvent('stream-1', 'delta', data)
      send({ itemId: 'a', content: '尾巴', replayOffset: 50 })
      send({ segmentId: 'anon', content: '哈', replayOffset: 70 })
      if (again) {
        send({ itemId: 'a', content: '！', replayOffset: 52 })
        send({ segmentId: 'anon', content: '哈' })
      }
      window.dispatchEvent(new Event('pagehide'))
    }, attempt)
    await expect.poll(() => mock.readState().columns[0]!.cards['card-1']!.messages.map(m => m.content))
      .toEqual(attempt ? ['尾巴！', '哈哈'] : ['尾巴', '哈'])
  }
})

test('a terminal for an evicted item cannot adopt a server-identified anonymous reply', async ({ page }) => {
  const mock = await installMockApis(page, { initialCard: {
    status: 'streaming', streamId: 'stream-1', sessionId: 'session-1', messages: [],
  } })
  await page.goto(appUrl)
  await emitStreamEvent(page, 'stream-1', 'session', { sessionId: 'session-1' })
  await page.evaluate(() => {
    const send = (name: string, data: unknown) =>
      (window as StreamTestWindow).__emitMockChatStreamEvent('stream-1', name, data)
    send('delta', { segmentId: 'new', content: '这一', replayOffset: 0 })
    send('assistant_message', { itemId: 'evicted', content: '早先的答复' })
    send('delta', { segmentId: 'new', content: '句' })
    window.dispatchEvent(new Event('pagehide'))
  })
  await expect.poll(() => mock.readState().columns[0]!.cards['card-1']!.messages.map(m => [m.id, m.content]))
    .toEqual([['new', '这一句'], ['codex:stream-1:item:evicted', '早先的答复']])
})

test('a reattached stream appends only the unseen replay suffix and retains real repeated words', async ({ page }) => {
  const mock = await installMockApis(page, { initialCard: {
    status: 'streaming', streamId: 'stream-1', sessionId: 'session-1',
    messages: ['哈哈', '这是正文', '已有文字'].map((content, i) => ({
      id: i === 2 ? 'anon' : 'codex:stream-1:item:' + i,
      role: 'assistant' as const, content, createdAt: new Date().toISOString(),
      meta: i === 2 ? { provider: 'codex' } : { provider: 'codex', itemId: String(i) },
    })),
  } })
  await page.goto(appUrl)
  await emitStreamEvent(page, 'stream-1', 'session', { sessionId: 'session-1' })
  const saved = await page.evaluate(() => {
    const bridge = window as StreamTestWindow
    const delta = (payload: unknown) => bridge.__emitMockChatStreamEvent('stream-1', 'delta', payload)
    const api = window.electronAPI!
    const snapshots: string[][] = []
    const original = api.queueStateSave
    api.queueStateSave = state => {
      snapshots.push(state.columns[0]!.cards['card-1']!.messages.map(m => m.content))
      return original(state)
    }
    try {
      delta({ itemId: '0', content: '哈', replayOffset: 0 })
      delta({ itemId: '1', content: '正文。', replayOffset: 2 })
      delta({ itemId: '0', content: '哈', replayOffset: 1 })
      delta({ segmentId: 'anon', content: '已有文字', replayOffset: 0 })
      delta({ itemId: '0', content: '哈' })
      delta({ segmentId: 'anon', content: '继续' })
      window.dispatchEvent(new Event('chill-vibe:flush-state-before-quit'))
    } finally { api.queueStateSave = original }
    return snapshots
  })
  expect(saved).toEqual([['哈哈哈', '这是正文。', '已有文字继续']])
  await expect.poll(() => mock.readState().columns[0]?.cards['card-1']?.messages.map(m => m.content))
    .toEqual(saved[0])
})

test('a replayed replacement resets only its own saved prefix before later deltas', async ({ page }) => {
  await installMockApis(page, { initialCard: {
    status: 'streaming', streamId: 'stream-1', sessionId: 'session-1',
    messages: ['A22', 'B3', 'C4'].map(content => ({
      id: 'codex:stream-1:item:' + content[0], role: 'assistant' as const, content,
      createdAt: new Date().toISOString(), meta: { provider: 'codex', itemId: content[0]! },
    })),
  } })
  await page.goto(appUrl)
  await emitStreamEvent(page, 'stream-1', 'session', { sessionId: 'session-1' })
  const saved = await page.evaluate(() => {
    const send = (event: string, data: unknown) =>
      (window as StreamTestWindow).__emitMockChatStreamEvent('stream-1', event, data)
    const snapshots: string[][] = []
    const api = window.electronAPI!
    const original = api.queueStateSave
    api.queueStateSave = state => {
      snapshots.push(state.columns[0]!.cards['card-1']!.messages.map(m => m.content))
      return original(state)
    }
    try {
      // First replay event is already a full frame (the previous delta rolled off).
      send('assistant_message', { itemId: 'A', content: 'A' })
      send('delta', { itemId: 'A', content: '2', replayOffset: 1 })
      send('delta', { itemId: 'B', content: 'B', replayOffset: 0 })
      send('assistant_message', { itemId: 'B', content: 'B' })
      send('delta', { itemId: 'B', content: '3', replayOffset: 1 })
      send('delta', { itemId: 'C', content: '4!', replayOffset: 1 })
      send('delta', { itemId: 'A', content: '2', replayOffset: 2 })
      send('delta', { itemId: 'A', content: '2' })
      window.dispatchEvent(new Event('chill-vibe:flush-state-before-quit'))
    } finally { api.queueStateSave = original }
    return snapshots
  })
  expect(saved).toEqual([['A222', 'B3', 'C4!']])
})

test('a late-keyed reply survives a rolled-off start and its retraction leaves the next reply alone', async ({ page }) => {
  const mock = await installMockApis(page, { initialCard: {
    status: 'streaming', streamId: 'stream-1', sessionId: 'session-1',
    messages: [{ id: 'original', role: 'assistant', content: '旧答', createdAt: new Date().toISOString(),
      meta: { provider: 'codex', itemId: 'late' } }],
  } })
  await page.goto(appUrl)
  await emitStreamEvent(page, 'stream-1', 'session', { sessionId: 'session-1' })
  await page.evaluate(() => {
    const send = (event: string, data: unknown) =>
      (window as StreamTestWindow).__emitMockChatStreamEvent('stream-1', event, data)
    send('delta', { itemId: 'late', segmentId: 'original', content: '答复', replayOffset: 1 })
    send('delta', { segmentId: 'next', content: '下一', replayOffset: 0 })
    window.dispatchEvent(new Event('pagehide'))
  })
  await expect.poll(() => mock.readState().columns[0]!.cards['card-1']!.messages.map(m => m.content))
    .toEqual(['旧答复', '下一'])
  await page.evaluate(() => {
    const send = (event: string, data: unknown) =>
      (window as StreamTestWindow).__emitMockChatStreamEvent('stream-1', event, data)
    send('assistant_message', { itemId: 'late', segmentId: 'original', content: '' })
    send('delta', { segmentId: 'next', content: '条' })
    window.dispatchEvent(new Event('pagehide'))
  })
  await expect.poll(() => mock.readState().columns[0]!.cards['card-1']!.messages.map(m => m.content))
    .toEqual(['下一条'])
})

test('stream log replay reuses its saved message but accepts a new identical line', async ({ page }) => {
  const mock = await installMockApis(page, { initialCard: {
    status: 'streaming', streamId: 'stream-1', sessionId: 'session-1',
    messages: [{ id: 'log-1', role: 'system', content: 'status', createdAt: new Date().toISOString(),
      meta: { provider: 'codex', kind: 'log' } }],
  } })
  await page.goto(appUrl)
  await emitStreamEvent(page, 'stream-1', 'log', { messageId: 'log-1', message: 'status' })
  await emitStreamEvent(page, 'stream-1', 'log', { messageId: 'log-2', message: 'status' })
  await page.evaluate(() => window.dispatchEvent(new Event('pagehide')))
  await expect.poll(() => mock.readState().columns[0]!.cards['card-1']!.messages.map(m => m.id))
    .toEqual(['log-1', 'log-2'])
})

test('a retraction without a visible matching item cannot delete the current unkeyed answer', async ({ page }) => {
  const mock = await installMockApis(page)
  await page.goto(appUrl)
  await emitStreamEvent(page, 'stream-1', 'session', { sessionId: 'session-1' })
  await page.evaluate(() => {
    const send = (event: string, data: unknown) =>
      (window as StreamTestWindow).__emitMockChatStreamEvent('stream-1', event, data)
    send('delta', { content: '保留' })
    send('assistant_message', { itemId: 'never-shown', content: '' })
    send('delta', { content: '这句话' })
    send('assistant_message', { itemId: 'never-shown', content: '' })
    window.dispatchEvent(new Event('pagehide'))
  })
  await expect.poll(() => mock.readState().columns[0]!.cards['card-1']!.messages.map(m => m.content))
    .toEqual(['Still answering', '保留这句话'])
})

test('replay offsets survive leading whitespace trimmed by Claude persistence across separate chunks', async ({ page }) => {
  const mock = await installMockApis(page, { initialCard: {
    status: 'streaming', streamId: 'stream-1', sessionId: 'session-1', provider: 'claude',
    messages: [{ id: 'claude:stream-1:item:a', role: 'assistant', content: '第一行', createdAt: new Date().toISOString(),
      meta: { provider: 'claude', itemId: 'a' } }],
  } })
  await page.goto(appUrl)
  await emitStreamEvent(page, 'stream-1', 'session', { sessionId: 'session-1' })
  await page.evaluate(() => {
    const send = (content: string, replayOffset?: number, replayLeading?: number) => (window as StreamTestWindow)
      .__emitMockChatStreamEvent('stream-1', 'delta', { itemId: 'a', content, replayOffset, replayLeading })
    send('\r\n', 0)
    send('  第一', 2, 2)
    send('行\n第二行', 6, 4)
    send('。')
    window.dispatchEvent(new Event('pagehide'))
  })
  await expect.poll(() => mock.readState().columns[0]!.cards['card-1']!.messages.map(m => m.content))
    .toEqual(['第一行\n第二行。'])
})

for (const kind of ['pending', 'confident-close'] as const) {
  test('a replay gap before a ' + kind + ' example cannot control the session', async ({ page }) => {
    const mock = await installMockApis(page, {
      confidentCloseEnabled: true,
      initialCard: { status: 'streaming', streamId: 'stream-1', sessionId: 'session-1', messages: [] },
    })
    await page.goto(appUrl)
    const missing = 'Example:\n~~~xml\n'
    const content = '<chill-vibe-' + kind + '>not a command</chill-vibe-' + kind + '>\n~~~\nEnd.'
    await emitStreamEvent(page, 'stream-1', 'delta', { itemId: 'a', content, replayOffset: missing.length })
    await page.evaluate(() => window.dispatchEvent(new Event('pagehide')))
    const current = () => mock.readState().columns[0]?.cards['card-1']
    await expect.poll(() => current()?.messages[0]?.meta?.streamGap).toBe(String(missing.length))
    await emitStreamEvent(page, 'stream-1', 'done', {})
    await expect.poll(() => current()?.status).toBe('idle')
    await page.waitForTimeout(2500)
    expect(current()).toBeTruthy()
    expect(current()?.backgroundWorkPending).not.toBe(true)
    await expect(page.locator('.message-assistant').first()).toContainText('not a command')
  })

  test('a long fenced ' + kind + ' example cannot take over the completed session', async ({ page }) => {
    const mock = await installMockApis(page, {
      confidentCloseEnabled: true,
      initialCard: { status: 'streaming', streamId: 'stream-1', sessionId: 'session-1', messages: [] },
    })
    await page.goto(appUrl)
    const content = 'Example:\n~~~xml\n' + 'sample line\n'.repeat(390) +
      '<chill-vibe-' + kind + '>not a command</chill-vibe-' + kind + '>\n~~~\nEnd.'
    await emitStreamEvent(page, 'stream-1', 'delta', { content })
    await emitStreamEvent(page, 'stream-1', 'done', {})
    await expect.poll(() => mock.readState().columns[0]?.cards['card-1']?.status).toBe('idle')
    await page.waitForTimeout(2500)
    await expect(page.locator('.confident-close-notice')).toHaveCount(0)
    const card = mock.readState().columns[0]?.cards['card-1']
    expect(card).toBeTruthy()
    expect(card?.backgroundWorkPending).not.toBe(true)
  })
}

import { expect, test, type Page } from '@playwright/test'

import { createPlaywrightState } from './playwright-state.ts'
import { appUrl } from './playwright-app-url.ts'

const emitDesktopStreamEvent = async (page: Page, streamId: string, eventName: string, data: unknown) => {
  await page.evaluate(
    ({ targetStreamId, targetEventName, payload }) => {
      const bridge = window as typeof window & {
        __emitMockDesktopStreamEvent: (streamId: string, eventName: string, data: unknown) => void
      }

      bridge.__emitMockDesktopStreamEvent(targetStreamId, targetEventName, payload)
    },
    {
      targetStreamId: streamId,
      targetEventName: eventName,
      payload: data,
    },
  )
}

const hasDesktopStreamSubscription = async (page: Page, streamId: string) =>
  page.evaluate((targetStreamId) => {
    const bridge = window as typeof window & {
      __hasMockDesktopStreamSubscription: (streamId: string) => boolean
    }

    return bridge.__hasMockDesktopStreamSubscription(targetStreamId)
  }, streamId)

const installMockDesktopBridge = async (
  page: Page,
  options: {
    maxRetries?: number
    nativeFork?: boolean
    deferNativeFork?: boolean
    claude?: boolean
    theme?: 'light' | 'dark'
    stopUnknownStream?: boolean
    stoppedWithHistory?: boolean
  } = {},
) => {
  await page.addInitScript(() => {
    const subscriptionsByStream = new Map<string, Set<string>>()
    const streamBySubscription = new Map<string, string>()

    Object.defineProperty(window, '__emitMockDesktopStreamEvent', {
      configurable: true,
      writable: true,
      value: (streamId: string, eventName: string, data: unknown) => {
        const subscriptions = subscriptionsByStream.get(streamId)
        if (!subscriptions) {
          return
        }

        for (const subscriptionId of subscriptions) {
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
      },
    })

    Object.defineProperty(window, '__hasMockDesktopStreamSubscription', {
      configurable: true,
      writable: true,
      value: (streamId: string) => {
        const subscriptions = subscriptionsByStream.get(streamId)
        return Boolean(subscriptions && subscriptions.size > 0)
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
      importCcSwitchRouting: async () => ({ source: 'cc-switch', importedProfiles: [] }),
      fetchSetupStatus: async () => ({ state: 'idle', logs: [] }),
      runEnvironmentSetup: async () => ({ state: 'idle', logs: [] }),
      recordProxyStatsEvent: async (request) => {
        await jsonRequest('/api/test/proxy-stats-record', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(request),
        })
      },
      fetchOnboardingStatus: async () => ({ complete: true }),
      fetchGitStatus: async () => ({ files: [], branch: null }),
      setGitStage: async () => ({ files: [], branch: null }),
      commitGitChanges: async () => ({ ok: true }),
      pullGitChanges: async () => ({ ok: true }),
      fetchSlashCommands: async () => [],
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
      forkProviderSession: async (request) => {
        try {
          return await jsonRequest('/api/chat/fork-session', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(request),
          })
        } finally {
          window.dispatchEvent(new Event('chill-vibe:test-native-fork-resolved'))
        }
      },
      uploadImageAttachment: async () => ({ id: 'image-1', mimeType: 'image/png', size: 1 }),
      stopChat: async (streamId, origin) =>
        jsonRequest(`/api/chat/stop/${encodeURIComponent(streamId)}`, {
          method: 'POST',
          headers: { 'x-test-stop-origin': origin ?? '' },
        }),
      subscribeChatStream: async (streamId, subscriptionId) => {
        const existing = subscriptionsByStream.get(streamId)
        if (existing) {
          existing.add(subscriptionId)
        } else {
          subscriptionsByStream.set(streamId, new Set([subscriptionId]))
        }
        streamBySubscription.set(subscriptionId, streamId)
      },
      unsubscribeChatStream: async (subscriptionId) => {
        const streamId = streamBySubscription.get(subscriptionId)
        if (!streamId) {
          return
        }

        const subscriptions = subscriptionsByStream.get(streamId)
        subscriptions?.delete(subscriptionId)
        if (subscriptions && subscriptions.size === 0) {
          subscriptionsByStream.delete(streamId)
        }
        streamBySubscription.delete(subscriptionId)
      },
      getAttachmentUrl: (attachmentId) => `/api/attachments/${encodeURIComponent(attachmentId)}`,
    }
  })

  const now = new Date().toISOString()
  const requests: Array<{ prompt: string; sessionId?: string; streamId: string; recoverClaudeFailedTip?: boolean }> = []
  const attachmentIds: string[][] = []
  const forkRequests: Array<{
    provider: string
    workspacePath: string
    sessionId: string
    forkPoint: { content: string; createdAt?: string }
  }> = []
  let releasePendingNativeFork: (() => void) | null = null
  let nextStreamNumber = 2

  let state = createPlaywrightState({
    version: 1 as const,
    settings: {
      activeTopTab: 'ambience',
      language: 'en' as const,
      theme: options.theme ?? 'dark',
      fontScale: 1,
      lineHeightScale: 1,
      resilientProxyEnabled: true,
      resilientProxyMaxRetries: options.maxRetries ?? -1,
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
        title: 'Recovery Test',
        provider: 'codex' as const,
        workspacePath: 'd:\\Git\\chill-vibe',
        model: 'gpt-5.5',
        cards: [
          {
            id: 'card-1',
            title: 'Recoverable Chat',
            status: options.stoppedWithHistory ? 'idle' : 'streaming',
            size: 560,
            provider: options.claude ? 'claude' as const : 'codex' as const,
            model: 'gpt-5.5',
            reasoningEffort: 'medium',
            draft: '',
            streamId: options.stoppedWithHistory ? undefined : 'stream-1',
            sessionId: 'session-1',
            sessionModel: 'gpt-5.5',
            messages: options.stoppedWithHistory ? [
              {
                id: 'task', role: 'user', content: 'Keep the original grid rule', createdAt: now,
                meta: { imageAttachments: JSON.stringify([
                  { id: 'rule.png', fileName: 'rule.png', mimeType: 'image/png', sizeBytes: 16 },
                ]) },
              },
              { id: 'prior', role: 'assistant', content: 'Checked the boundary', createdAt: now },
              { id: 'stop', role: 'system', content: 'Stopped', createdAt: now },
            ] : [
              {
                id: 'user-current',
                role: 'user',
                content: 'Finish the current repair',
                createdAt: now,
              },
              {
                id: 'assistant-1',
                role: 'assistant',
                content: 'Reconnecting... 1/5',
                createdAt: now,
                meta: {
                  provider: 'codex',
                  streamId: 'stream-1',
                },
              },
            ],
          },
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

  await page.route('**/api/chat/message', async (route) => {
    const body = JSON.parse(route.request().postData() ?? '{}')
    const streamId = `stream-${nextStreamNumber++}`
    attachmentIds.push(body.attachments.map((image: { id: string }) => image.id))
    requests.push({
      prompt: body.prompt,
      sessionId: body.sessionId,
      ...(body.recoverClaudeFailedTip && { recoverClaudeFailedTip: true }),
      streamId,
    })
    await route.fulfill({
      json: { streamId },
    })
    state = createPlaywrightState({
      ...state,
      columns: state.columns.map((column) =>
        column.id === 'col-1'
          ? {
              ...column,
              cards: {
                ...column.cards,
                'card-1': {
                  ...column.cards['card-1']!,
                  status: 'streaming',
                  streamId,
                },
              },
            }
          : column,
      ),
    })
  })

  await page.route('**/api/chat/fork-session', async (route) => {
    const body = JSON.parse(route.request().postData() ?? '{}')
    forkRequests.push(body)
    if (options.deferNativeFork) {
      await new Promise<void>((resolve) => {
        releasePendingNativeFork = resolve
      })
      releasePendingNativeFork = null
    }
    await route.fulfill({
      json: {
        sessionId: options.nativeFork === false ? null : `forked-session-${forkRequests.length}`,
      },
    })
  })

  await page.route('**/api/chat/stop/*', async (route) => {
    if (options.stopUnknownStream) {
      // 真实服务端对「不认识 / 已终态」的流就是这个回执（server/index.ts）。
      await route.fulfill({ status: 404, json: { message: 'Stream not found or already finished.' } })
      return
    }
    await route.fulfill({ status: 204 })
  })

  await page.route('**/api/test/proxy-stats-record', async (route) => {
    await route.fulfill({ json: {} })
  })

  await page.route('**/api/chat/native-turn-completion', async (route) => {
    await route.fulfill({ json: { completion: 'unknown' } })
  })

  return {
    readRequests: () => requests.slice(),
    attachmentIds,
    readForkRequests: () => forkRequests.slice(),
    readState: () => state,
    releaseNativeFork: () => {
      if (!releasePendingNativeFork) {
        throw new Error('No native session fork is waiting for release.')
      }
      releasePendingNativeFork()
    },
  }
}

test('empty continue after a stopped Codex launch replays the card once and resumes the recovered id', async ({ page }) => {
  const mock = await installMockDesktopBridge(page, { stoppedWithHistory: true })
  await page.goto(appUrl)
  const composer = page.locator('.pane-tab-panel.is-active .composer textarea').first()
  await composer.press('Enter')
  await expect.poll(() => hasDesktopStreamSubscription(page, 'stream-2')).toBe(true)
  expect(mock.readRequests()[0]).toMatchObject({ sessionId: 'session-1', prompt: '' })
  await emitDesktopStreamEvent(page, 'stream-2', 'error', {
    message: 'No session file', recoverable: true, recoveryMode: 'replay-history', sessionId: 'session-1',
  })
  await expect.poll(() => hasDesktopStreamSubscription(page, 'stream-3')).toBe(true)
  const replay = mock.readRequests()[1]!
  expect(replay.sessionId).toBeUndefined()
  expect(replay.prompt).toContain('Keep the original grid rule')
  expect(replay.prompt).toContain('Checked the boundary')
  expect(replay.prompt).toContain('Please continue.')
  expect(mock.attachmentIds).toEqual([[], ['rule.png']])
  expect(mock.readForkRequests()).toHaveLength(0)
  await emitDesktopStreamEvent(page, 'stream-3', 'session', { sessionId: 'recovered' })
  await emitDesktopStreamEvent(page, 'stream-3', 'done', {})
  await expect.poll(() => mock.readState().columns[0]?.cards['card-1']?.status).toBe('idle')
  await composer.fill('Check the next case')
  await composer.press('Enter')
  await expect.poll(() => mock.readRequests()[2]).toMatchObject({ sessionId: 'recovered', prompt: 'Check the next case' })
  expect(mock.attachmentIds[2]).toEqual([])
})

test('manual reconnect to a missing Codex rollout does not loop on another missing id', async ({ page }) => {
  const mock = await installMockDesktopBridge(page, { nativeFork: false })
  await page.goto(appUrl)
  await page.locator('.manual-stream-recovery-composer-button').first().click()
  await expect.poll(() => hasDesktopStreamSubscription(page, 'stream-2')).toBe(true)
  const missing = { message: 'No session file', recoverable: true, recoveryMode: 'replay-history' }
  await emitDesktopStreamEvent(page, 'stream-2', 'error', { ...missing, sessionId: 'session-1' })
  await expect.poll(() => hasDesktopStreamSubscription(page, 'stream-3')).toBe(true)
  expect(mock.readRequests()[1]?.sessionId).toBeUndefined()
  expect(mock.readRequests()[1]?.prompt.split('Finish the current repair')).toHaveLength(2)
  await emitDesktopStreamEvent(page, 'stream-3', 'session', { sessionId: 'also-empty' })
  await emitDesktopStreamEvent(page, 'stream-3', 'error', { ...missing, sessionId: 'also-empty' })
  await expect.poll(() => mock.readState().columns[0]?.cards['card-1']?.status).toBe('error')
  const failed = page.locator('.pane-tab-panel.is-active .streaming-recovery.is-failed')
  await expect(failed).toBeVisible()
  await expect(failed).not.toContainText(/auto-retry at|自动重试/)
  expect(mock.readRequests()).toHaveLength(2)
})

test('automatic reconnect with a lost session replays once even after the transport budget is exhausted', async ({ page }) => {
  const mock = await installMockDesktopBridge(page, { maxRetries: 1, theme: 'light' })
  await page.goto(appUrl)
  await expect.poll(() => hasDesktopStreamSubscription(page, 'stream-1')).toBe(true)
  await emitDesktopStreamEvent(page, 'stream-1', 'error', {
    message: '503', recoverable: true, recoveryMode: 'resume-session', sessionId: 'session-1',
  })
  await expect.poll(() => hasDesktopStreamSubscription(page, 'stream-2')).toBe(true)
  await emitDesktopStreamEvent(page, 'stream-2', 'error', {
    message: 'No session file', recoverable: true, recoveryMode: 'replay-history', sessionId: 'session-1',
  })
  await expect.poll(() => hasDesktopStreamSubscription(page, 'stream-3')).toBe(true)
  expect(mock.readRequests()[1]?.sessionId).toBeUndefined()
  expect(mock.readRequests()[1]?.prompt).toContain('Finish the current repair')
  expect(mock.readRequests()[1]?.prompt).not.toContain('Reconnecting...')
  await emitDesktopStreamEvent(page, 'stream-3', 'done', {})
  await expect.poll(() => mock.readState().columns[0]?.cards['card-1']?.status).toBe('idle')
})

test('recoverable streaming errors resume the session instead of stopping immediately', async ({ page }) => {
  const mock = await installMockDesktopBridge(page)
  await page.goto(appUrl)

  await expect(page.locator('.pane-tab-panel.is-active .composer textarea').first()).toBeVisible()
  await expect.poll(() => hasDesktopStreamSubscription(page, 'stream-1')).toBe(true)

  await emitDesktopStreamEvent(page, 'stream-1', 'error', {
    message: 'Codex ended without emitting a terminal completion event.',
    recoverable: true,
    recoveryMode: 'resume-session',
  })

  await expect
    .poll(() => mock.readRequests())
    .toEqual([
      {
        prompt: '',
        sessionId: 'session-1',
        streamId: 'stream-2',
      },
    ])

  await expect.poll(() => mock.readState().columns[0]?.cards['card-1']?.status).toBe('streaming')
  await expect.poll(() => mock.readState().columns[0]?.cards['card-1']?.streamId).toBe('stream-2')

  // The mock exposes the ID before requestChat returns and has no replay buffer.
  // A done event sent before subscription is silently lost (reproduced with a delayed reply).
  await expect.poll(() => hasDesktopStreamSubscription(page, 'stream-2')).toBe(true)
  await emitDesktopStreamEvent(page, 'stream-2', 'done', {})

  await expect.poll(() => mock.readState().columns[0]?.cards['card-1']?.status).toBe('idle')
})

test('native retry stats show recovery feedback without extra requests or duplicate recording', async ({ page }) => {
  const mock = await installMockDesktopBridge(page)
  const recordedStats: Array<{ event: string }> = []
  await page.route('**/api/test/proxy-stats-record', async (route) => {
    recordedStats.push(route.request().postDataJSON())
    await route.fulfill({ json: {} })
  })
  await page.goto(appUrl)
  await expect.poll(() => hasDesktopStreamSubscription(page, 'stream-1')).toBe(true)

  const statsEvent = {
    event: 'disconnect',
    endpoint: '/cli/local-stream',
    errorType: 'native-reconnect-placeholder',
    alreadyRecorded: true,
  }
  const recoveryStatus = page.locator('.pane-tab-panel.is-active .streaming-recovery .streaming-label')
  await emitDesktopStreamEvent(page, 'stream-1', 'stats', statsEvent)
  await expect(recoveryStatus).toHaveText('Reconnecting\u2026')
  await emitDesktopStreamEvent(page, 'stream-1', 'stats', statsEvent)
  await expect(recoveryStatus).toHaveText('Reconnecting\u2026')
  expect(recordedStats.filter((event) => event.event === 'disconnect')).toHaveLength(0)
  expect(mock.readRequests()).toHaveLength(0)
  expect(mock.readState().columns[0]?.cards['card-1']?.status).toBe('streaming')

  await emitDesktopStreamEvent(page, 'stream-1', 'delta', { itemId: 'answer-1', content: 'Recovered answer.' })
  await expect(recoveryStatus).toHaveText('Resumed')
  await expect(page.getByText('Recovered answer.', { exact: true })).toBeVisible()
  await emitDesktopStreamEvent(page, 'stream-1', 'stats', statsEvent)
  await expect(recoveryStatus).toHaveText('Reconnecting\u2026')
  await emitDesktopStreamEvent(page, 'stream-1', 'delta', { itemId: 'answer-2', content: 'Recovered again.' })
  await expect(recoveryStatus).toHaveText('Resumed')
  await emitDesktopStreamEvent(page, 'stream-1', 'done', {})
  await expect.poll(() => mock.readState().columns[0]?.cards['card-1']?.status).toBe('idle')
  await expect.poll(() => recordedStats.filter((event) => event.event === 'recovery_success').length).toBe(1)
  expect(mock.readRequests()).toHaveLength(0)
})

test('ordinary stalled resume loops roll back to a native checkpoint after reasoning-only progress', async ({ page }) => {
  const mock = await installMockDesktopBridge(page)
  await page.goto(appUrl)

  await expect(page.locator('.pane-tab-panel.is-active .composer textarea').first()).toBeVisible()
  await expect.poll(() => hasDesktopStreamSubscription(page, 'stream-1')).toBe(true)

  await emitDesktopStreamEvent(page, 'stream-1', 'error', {
    message: 'Codex stalled after emitting stream output.',
    recoverable: true,
    recoveryMode: 'resume-session',
  })

  await expect.poll(() => hasDesktopStreamSubscription(page, 'stream-2')).toBe(true)
  await expect.poll(() => mock.readRequests()[0]?.sessionId).toBe('session-1')

  await emitDesktopStreamEvent(page, 'stream-2', 'activity', {
    itemId: 'reasoning-1',
    kind: 'reasoning',
    status: 'completed',
    text: 'Internal reasoning without user-visible completion.',
  })
  await emitDesktopStreamEvent(page, 'stream-2', 'error', {
    message: 'Codex stalled after emitting stream output.',
    recoverable: true,
    recoveryMode: 'resume-session',
  })

  await expect.poll(() => mock.readRequests().length).toBe(2)
  await expect.poll(() => mock.readForkRequests()).toEqual([
    {
      provider: 'codex',
      workspacePath: 'd:\\Git\\chill-vibe',
      sessionId: 'session-1',
      forkPoint: {
        content: 'Finish the current repair',
        createdAt: expect.any(String),
      },
    },
  ])
  const checkpointRequest = mock.readRequests()[1]
  expect(checkpointRequest?.sessionId).toBe('forked-session-1')
  expect(checkpointRequest?.prompt).toBe('Finish the current repair')
  await expect.poll(() => hasDesktopStreamSubscription(page, 'stream-3')).toBe(true)

  await emitDesktopStreamEvent(page, 'stream-3', 'done', {})
  await expect.poll(() => mock.readState().columns[0]?.cards['card-1']?.status).toBe('idle')
})

test('Claude repeated recoverable 400 checks the native tip once without replaying the task or resetting the budget', async ({ page }) => {
  const mock = await installMockDesktopBridge(page, { claude: true, maxRetries: 3 })
  await page.goto(appUrl)
  for (let i = 1; i <= 4; i++) {
    await expect.poll(() => hasDesktopStreamSubscription(page, 'stream-' + i)).toBe(true)
    if (i === 3) await emitDesktopStreamEvent(page, 'stream-3', 'session', { sessionId: 'native-copy' })
    await emitDesktopStreamEvent(page, 'stream-' + i, 'error', {
      message: 'API Error: 400 No accounts are currently available. (request id: ' + i + ')',
      recoverable: true, recoveryMode: 'resume-session',
    })
  }
  await expect.poll(() => mock.readState().columns[0]?.cards['card-1']?.status).toBe('error')
  expect(mock.readRequests().map(r => [r.sessionId, r.prompt, Boolean(r.recoverClaudeFailedTip)])).toEqual([
    ['session-1', '', false], ['session-1', '', true], ['native-copy', '', false],
  ])
  expect(mock.readForkRequests()).toHaveLength(0)
})

test('upstream hiccups separated by real tool progress keep resuming the same session instead of rolling back the turn', async ({ page }) => {
  const mock = await installMockDesktopBridge(page, { claude: true })
  await page.goto(appUrl)

  await expect.poll(() => hasDesktopStreamSubscription(page, 'stream-1')).toBe(true)
  const malformed200 = {
    message:
      'API Error: API returned an empty or malformed response (HTTP 200) — check for a proxy or gateway intercepting the request.',
    recoverable: true,
    recoveryMode: 'resume-session',
  }

  await emitDesktopStreamEvent(page, 'stream-1', 'error', malformed200)
  await expect.poll(() => hasDesktopStreamSubscription(page, 'stream-2')).toBe(true)

  await emitDesktopStreamEvent(page, 'stream-2', 'activity', {
    itemId: 'cmd-1',
    kind: 'command',
    status: 'completed',
    command: 'git status',
    output: 'clean',
    exitCode: 0,
  })
  await emitDesktopStreamEvent(page, 'stream-2', 'error', malformed200)
  await expect.poll(() => hasDesktopStreamSubscription(page, 'stream-3')).toBe(true)

  expect(mock.readForkRequests()).toHaveLength(0)
  expect(mock.readRequests().map((request) => request.sessionId)).toEqual(['session-1', 'session-1'])
  expect(mock.readRequests()[1]?.prompt).toBe('')

  await emitDesktopStreamEvent(page, 'stream-3', 'done', {})
  await expect.poll(() => mock.readState().columns[0]?.cards['card-1']?.status).toBe('idle')
})

test('native checkpoint failure keeps the original session instead of clearing it to a seeded transcript', async ({ page }) => {
  const mock = await installMockDesktopBridge(page, { nativeFork: false })
  await page.goto(appUrl)

  await expect.poll(() => hasDesktopStreamSubscription(page, 'stream-1')).toBe(true)
  for (const streamId of ['stream-1', 'stream-2']) {
    await emitDesktopStreamEvent(page, streamId, 'error', {
      message: 'Codex stalled after emitting stream output.',
      recoverable: true,
      recoveryMode: 'resume-session',
    })
    if (streamId === 'stream-1') {
      await expect.poll(() => hasDesktopStreamSubscription(page, 'stream-2')).toBe(true)
    }
  }

  await expect.poll(() => mock.readRequests().length).toBe(2)
  expect(mock.readForkRequests()).toHaveLength(1)
  // 原生分叉失败时绝不清空原会话、不退回截断摘要重开：继续保留原 sessionId 原地续传。
  expect(mock.readRequests()[1]?.sessionId).toBe('session-1')
  expect(mock.readRequests()[1]?.prompt).toBe('')
  expect(mock.readState().columns[0]?.cards['card-1']?.sessionId).toBe('session-1')
})

test('repeated pre-first-byte stalls keep resuming the original session without forking or clearing it', async ({ page }) => {
  const mock = await installMockDesktopBridge(page, { claude: true, nativeFork: false })
  await page.goto(appUrl)

  await expect.poll(() => hasDesktopStreamSubscription(page, 'stream-1')).toBe(true)
  for (const streamId of ['stream-1', 'stream-2', 'stream-3']) {
    await emitDesktopStreamEvent(page, streamId, 'error', {
      message: 'Claude stalled without emitting stream output.',
      recoverable: true,
      recoveryMode: 'resume-session',
    })
    const nextStreamId = `stream-${Number(streamId.split('-')[1]) + 1}`
    await expect.poll(() => hasDesktopStreamSubscription(page, nextStreamId)).toBe(true)
  }

  expect(mock.readForkRequests()).toHaveLength(0)
  expect(mock.readRequests().map((request) => request.sessionId)).toEqual(['session-1', 'session-1', 'session-1'])
  expect(mock.readRequests().map((request) => request.prompt)).toEqual(['', '', ''])
  expect(mock.readState().columns[0]?.cards['card-1']?.sessionId).toBe('session-1')

  await emitDesktopStreamEvent(page, 'stream-4', 'done', {})
  await expect.poll(() => mock.readState().columns[0]?.cards['card-1']?.status).toBe('idle')
})

test('startup recovery cannot start the same restored card twice or take over a live card', async ({ page }) => {
  const mock = await installMockDesktopBridge(page, { stoppedWithHistory: true })
  const entry = {
    columnId: 'col-1', cardId: 'card-1', title: 'Interrupted', provider: 'codex',
    sessionId: 'session-1', sessionModel: 'gpt-5.5', recoverable: true,
  }
  await page.route('**/api/state', async route => {
    if (route.request().method() !== 'GET') return route.fallback()
    await route.fulfill({ json: {
      state: mock.readState(), recovery: { interruptedSessions: { entries: [entry, entry] } },
    } })
  })
  await page.goto(appUrl)
  await page.getByRole('button', { name: 'Continue sessions' }).evaluate((button: HTMLButtonElement) => {
    button.click()
    button.click()
  })
  await expect.poll(() => hasDesktopStreamSubscription(page, 'stream-2')).toBe(true)
  await expect(page.locator('.state-recovery-banner')).toHaveCount(0)
  expect(mock.readRequests().map(r => r.sessionId)).toEqual(['session-1'])
  await emitDesktopStreamEvent(page, 'stream-2', 'context_usage', { used: 12000, size: 100000 })
  await emitDesktopStreamEvent(page, 'stream-2', 'done', {})
  await expect.poll(() => mock.readState().columns[0]?.cards['card-1']?.messages.at(-1)?.meta?.contextUsageSessionId)
    .toBe('session-1')
  await expect(page.locator('.composer-context-usage-value').first()).toHaveText('12%')
})

test('checkpoint recovery accepts usage without a repeated session announcement and keeps it after reload', async ({ page }) => {
  const mock = await installMockDesktopBridge(page)
  await page.goto(appUrl)
  await expect.poll(() => hasDesktopStreamSubscription(page, 'stream-1')).toBe(true)
  const meter = page.locator('.composer-context-usage-value').first()
  await emitDesktopStreamEvent(page, 'stream-1', 'session', { sessionId: 'session-1' })
  await emitDesktopStreamEvent(page, 'stream-1', 'context_usage', { used: 91000, size: 100000 })
  await expect(meter).toHaveText('91%')
  await page.locator('.manual-stream-recovery-composer-button').first().click()
  await expect.poll(() => hasDesktopStreamSubscription(page, 'stream-2')).toBe(true)
  expect(mock.readRequests()[0]?.sessionId).toBe('forked-session-1')
  await expect(meter).toHaveCount(0)
  await emitDesktopStreamEvent(page, 'stream-2', 'context_usage', { used: 42000, size: 200000 })
  await expect(meter).toHaveText('21%')
  await emitDesktopStreamEvent(page, 'stream-2', 'done', {})
  await expect.poll(() => mock.readState().columns[0]?.cards['card-1']?.status).toBe('idle')
  await expect(meter).toHaveText('21%')
  await page.reload()
  await expect(meter).toHaveText('21%')
})

test('manual recovery double click sends only one stop and one recovery', async ({ page }) => {
  const mock = await installMockDesktopBridge(page)
  let stops = 0
  await page.route('**/api/chat/stop/*', async route => {
    stops++
    await route.fulfill({ status: 204 })
  })
  await page.goto(appUrl)
  await expect.poll(() => hasDesktopStreamSubscription(page, 'stream-1')).toBe(true)
  await page.locator('.manual-stream-recovery-composer-button').first().evaluate((button: HTMLButtonElement) => {
    button.click()
    button.click()
  })
  await expect.poll(() => hasDesktopStreamSubscription(page, 'stream-2')).toBe(true)
  expect(stops).toBe(1)
  expect(mock.readForkRequests()).toHaveLength(1)
  expect(mock.readRequests()).toHaveLength(1)
})

test('repeated gateway EOF keeps the live reading and the same Codex session', async ({ page }) => {
  const mock = await installMockDesktopBridge(page)
  await page.goto(appUrl)
  await expect.poll(() => hasDesktopStreamSubscription(page, 'stream-1')).toBe(true)
  await emitDesktopStreamEvent(page, 'stream-1', 'session', { sessionId: 'session-1' })
  await emitDesktopStreamEvent(page, 'stream-1', 'context_usage', { used: 45000, size: 100000 })
  for (const i of [1, 2]) {
    await emitDesktopStreamEvent(page, 'stream-' + i, 'error', {
      message: 'stream disconnected before completion: Post "https://example.com/responses": EOF (502: you can retry your request)',
      recoverable: true, recoveryMode: 'resume-session',
    })
    await expect.poll(() => hasDesktopStreamSubscription(page, 'stream-' + (i + 1))).toBe(true)
    expect(mock.readRequests()[i - 1]?.sessionId).toBe('session-1')
    await expect(page.locator('.composer-context-usage-value').first()).toHaveText('45%')
  }
  expect(mock.readForkRequests()).toHaveLength(0)
})

const openWaitingCard = async (page: Page) => {
  await page.goto(appUrl)
  await expect.poll(() => hasDesktopStreamSubscription(page, 'stream-1'), { timeout: 20_000 }).toBe(true)
}

test('Codex tool input updates in place and hands off to actual output without a retry', async ({ page }) => {
  const mock = await installMockDesktopBridge(page)
  await openWaitingCard(page)
  const indicator = page.locator('.pane-tab-panel.is-active .streaming-indicator')
  await emitDesktopStreamEvent(page, 'stream-1', 'codex_wait', { stage: 'retry' })
  await expect(indicator.getByRole('button')).toBeVisible()
  for (const [fragments, elapsedSeconds] of [[1, 0], [495, 16]]) {
    await emitDesktopStreamEvent(page, 'stream-1', 'codex_wait', { stage: 'tool-input', fragments, elapsedSeconds })
    await expect(indicator).toContainText(`Generating tool arguments · ${fragments} chunk${fragments === 1 ? '' : 's'} · ${elapsedSeconds}s`)
    await expect(indicator.getByRole('button')).toHaveCount(0)
  }
  await emitDesktopStreamEvent(page, 'stream-1', 'delta', { content: 'Done with the tool' })
  await expect(indicator).not.toContainText('Generating tool arguments')
  await emitDesktopStreamEvent(page, 'stream-1', 'done', {})
  await expect.poll(() => mock.readState().columns[0]?.cards['card-1']?.status).toBe('idle')
  expect(mock.readRequests()).toEqual([])
  expect(JSON.stringify(mock.readState())).not.toMatch(/tool-input|Generating tool arguments/)
})

test('Codex wait stays transient and retries a live stream once in its original session', async ({ page }) => {
  const mock = await installMockDesktopBridge(page)
  const stops: string[] = []
  await page.route('**/api/chat/stop/*', async (route) => {
    stops.push(`${route.request().url().split('/').at(-1)}:${route.request().headers()['x-test-stop-origin']}`)
    await emitDesktopStreamEvent(page, 'stream-1', 'codex_wait', { stage: 'clear' })
    await emitDesktopStreamEvent(page, 'stream-1', 'done', { stopped: true, interrupted: false })
    await route.fulfill({ json: { stopped: true } })
  })
  await openWaitingCard(page)
  const indicator = page.locator('.pane-tab-panel.is-active .streaming-indicator')
  const retry = indicator.getByRole('button', { name: 'Reconnect' })
  await emitDesktopStreamEvent(page, 'stream-1', 'codex_wait', { stage: 'slow' })
  await expect(indicator).toContainText('Codex is taking longer than usual')
  await expect(indicator.getByRole('button')).toHaveCount(0)
  await emitDesktopStreamEvent(page, 'stream-1', 'codex_wait', { stage: 'retry' })
  await expect(retry).toBeVisible()
  await emitDesktopStreamEvent(page, 'stream-1', 'codex_wait', { stage: 'clear' })
  await expect(retry).toHaveCount(0)
  await expect(indicator).not.toContainText('Resumed')
  await emitDesktopStreamEvent(page, 'stream-1', 'codex_wait', { stage: 'retry' })
  await retry.evaluate((button: HTMLButtonElement) => { button.click(); button.click() })
  await expect.poll(() => hasDesktopStreamSubscription(page, 'stream-2')).toBe(true)
  expect(stops).toEqual(['stream-1:codex-wait-retry'])
  expect(mock.readForkRequests()).toEqual([])
  expect(mock.readRequests()).toEqual([{ streamId: 'stream-2', sessionId: 'session-1', prompt: '' }])
  await emitDesktopStreamEvent(page, 'stream-1', 'codex_wait', { stage: 'retry' })
  await expect(retry).toHaveCount(0)
  await emitDesktopStreamEvent(page, 'stream-2', 'codex_wait', { stage: 'retry' })
  await expect(retry).toBeVisible()
  await emitDesktopStreamEvent(page, 'stream-2', 'delta', { content: 'New output' })
  await expect(retry).toHaveCount(0)
  await emitDesktopStreamEvent(page, 'stream-2', 'done', {})
  await expect.poll(() => mock.readState().columns[0]?.cards['card-1']?.status).toBe('idle')
  expect(JSON.stringify(mock.readState())).not.toMatch(/codex_wait|taking longer than usual|Still waiting for Codex/)
})

test('Codex wait cannot restart a stream after the user stops it', async ({ page }) => {
  const mock = await installMockDesktopBridge(page)
  await openWaitingCard(page)
  await emitDesktopStreamEvent(page, 'stream-1', 'codex_wait', { stage: 'retry' })
  const retry = page.locator('.streaming-indicator').getByRole('button', { name: 'Reconnect' })
  await expect(retry).toBeVisible()
  await page.locator('.pane-tab-panel.is-active .composer').getByRole('button', { name: /Stop/ }).first().click()
  await expect(retry).toHaveCount(0)
  await emitDesktopStreamEvent(page, 'stream-1', 'codex_wait', { stage: 'retry' })
  await expect(retry).toHaveCount(0)
  await emitDesktopStreamEvent(page, 'stream-1', 'done', { stopped: true, interrupted: true })
  await expect.poll(() => mock.readState().columns[0]?.cards['card-1']?.status).toBe('idle')
  expect(mock.readRequests()).toEqual([])
})

test('Codex wait keeps the subscription until a stop is positively acknowledged', async ({ page }) => {
  const mock = await installMockDesktopBridge(page)
  await openWaitingCard(page)
  await emitDesktopStreamEvent(page, 'stream-1', 'codex_wait', { stage: 'retry' })
  const retry = page.locator('.streaming-indicator').getByRole('button', { name: 'Reconnect' })
  // 旧桥的空回执并不能证明这个条件停止成功。原流随后恢复输出，用户仍应看得到。
  const settled = page.waitForResponse('**/api/chat/stop/stream-1')
  await retry.click()
  await settled
  await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
  await emitDesktopStreamEvent(page, 'stream-1', 'delta', { content: 'Still working on the original stream' })
  await expect(page.locator('.message-list')).toContainText('Still working on the original stream')
  expect(mock.readRequests()).toEqual([])
})

test('Codex wait stop during the native completion check cancels recovery and keeps the session', async ({ page }) => {
  const mock = await installMockDesktopBridge(page)
  const stops: string[] = []
  await page.route('**/api/chat/stop/*', async (route) => {
    const origin = route.request().headers()['x-test-stop-origin']!
    stops.push(origin)
    const retry = origin === 'codex-wait-retry'
    await route.fulfill({ json: { stopped: retry, interrupted: retry } })
  })
  let release!: () => void
  const pending = new Promise<void>((resolve) => { release = resolve })
  await page.route('**/api/chat/native-turn-completion', async (route) => {
    await pending
    await route.fulfill({ json: { completion: 'unknown' } })
  })
  await openWaitingCard(page)
  await emitDesktopStreamEvent(page, 'stream-1', 'codex_wait', { stage: 'retry' })
  const checking = page.waitForRequest('**/api/chat/native-turn-completion')
  await page.locator('.streaming-indicator').getByRole('button', { name: 'Reconnect' }).click()
  await checking
  // 原流已确认停止。这时不应再有第二条可走分叉重发的入口，也不应再等旧流的 stop 回执。
  await expect(page.locator('.manual-stream-recovery-composer-button')).toHaveCount(0)
  await page.locator('.pane-tab-panel.is-active .composer').getByRole('button', { name: /Stop/ }).first().click()
  const checked = page.waitForResponse('**/api/chat/native-turn-completion')
  release()
  await checked
  await expect.poll(() => mock.readState().columns[0]?.cards['card-1']?.status).toBe('idle')
  expect(mock.readState().columns[0]?.cards['card-1']?.sessionId).toBe('session-1')
  expect(stops).toEqual(['codex-wait-retry'])
  expect(mock.readRequests()).toEqual([])
})

const startPendingWaitRecovery = async (page: Page) => {
  const mock = await installMockDesktopBridge(page, { stopUnknownStream: true })
  await page.route('**/api/chat/stop/stream-1', (route) => route.fulfill({ json: { stopped: true } }))
  let release!: (status: number) => void
  const pending = new Promise<number>((resolve) => { release = resolve })
  await page.route('**/api/chat/message', async (route) => {
    const status = await pending
    await route.fulfill({ status, json: status === 200 ? { streamId: 'late-stream' } : { message: 'Late failure' } })
  }, { times: 1 })
  await openWaitingCard(page)
  await emitDesktopStreamEvent(page, 'stream-1', 'codex_wait', { stage: 'retry' })
  const starting = page.waitForRequest('**/api/chat/message')
  await page.locator('.streaming-indicator').getByRole('button', { name: 'Reconnect' }).click()
  await starting
  return { release, mock }
}

const stopPendingWaitRecovery = async (page: Page) => {
  const { release, mock } = await startPendingWaitRecovery(page)
  await page.locator('.pane-tab-panel.is-active .composer').getByRole('button', { name: /Stop/ }).first().click()
  await expect.poll(() => mock.readState().columns[0]?.cards['card-1']?.status).toBe('idle')
  return { release, mock }
}

test('Codex wait keeps the original session when a user sends during recovery startup', async ({ page }) => {
  const { release, mock } = await startPendingWaitRecovery(page)
  const composer = page.locator('.pane-tab-panel.is-active .composer textarea').first()
  await composer.fill('Use my updated instructions')
  await composer.press('Enter')
  await expect.poll(() => hasDesktopStreamSubscription(page, 'stream-2')).toBe(true)
  const discarded = page.waitForRequest('**/api/chat/stop/late-stream')
  release(200)
  await discarded
  expect(mock.readRequests()).toEqual([{
    streamId: 'stream-2', sessionId: 'session-1', prompt: 'Use my updated instructions',
  }])
})

test('Codex wait ignores a late recovery response after the user has stopped the new request', async ({ page }) => {
  const { release } = await stopPendingWaitRecovery(page)
  const discarded = page.waitForRequest('**/api/chat/stop/late-stream', { timeout: 5000 })
  release(200)
  expect((await discarded).headers()['x-test-stop-origin']).toBe('stale-response-guard')
  expect(await hasDesktopStreamSubscription(page, 'late-stream')).toBe(false)
})

test('Codex wait ignores a late recovery failure after the user has stopped the new request', async ({ page }) => {
  const { release, mock } = await stopPendingWaitRecovery(page)
  const failed = page.waitForResponse('**/api/chat/message')
  release(500)
  await (await failed).finished()
  await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
  await expect(page.locator('.message-list')).not.toContainText('Late failure')
  await expect(page.locator('.manual-stream-recovery-composer-button')).toHaveCount(0)
  expect(mock.readState().columns[0]?.cards['card-1']?.status).toBe('idle')
})

test('Codex wait does not cover a new user turn while the old request is unresolved', async ({ page }) => {
  const { release, mock } = await stopPendingWaitRecovery(page)
  await page.locator('.pane-tab-panel.is-active .composer textarea').first().fill('Continue with my changes')
  await page.getByRole('button', { name: 'Send message' }).click()
  await expect.poll(() => hasDesktopStreamSubscription(page, 'stream-2')).toBe(true)
  await emitDesktopStreamEvent(page, 'stream-2', 'delta', { content: 'The new turn is responding' })
  await expect(page.locator('.message-list')).toContainText('The new turn is responding')
  await expect(page.locator('.streaming-indicator')).not.toContainText('Reconnecting')
  const discarded = page.waitForRequest('**/api/chat/stop/late-stream')
  release(200)
  await discarded
  await emitDesktopStreamEvent(page, 'stream-2', 'done', {})
  await expect.poll(() => mock.readState().columns[0]?.cards['card-1']?.status).toBe('idle')
  expect(mock.readState().columns[0]?.cards['card-1']?.sessionId).toBe('session-1')
})

test('manual stream recovery also prefers the native checkpoint path', async ({ page }) => {
  const mock = await installMockDesktopBridge(page)
  await page.goto(appUrl)

  const manualRecover = page.locator('.manual-stream-recovery-composer-button').first()
  await expect(manualRecover).toBeVisible()
  await manualRecover.click()

  await expect.poll(() => mock.readForkRequests().length).toBe(1)
  await expect.poll(() => mock.readRequests().length).toBe(1)
  expect(mock.readRequests()[0]?.sessionId).toBe('forked-session-1')
  expect(mock.readRequests()[0]?.prompt).toBe('Finish the current repair')
})

// Streaming saves are throttled to the same 5s as expect.poll. Assert the actual
// subscription first, then flush the production queue before inspecting the saved IDs.
const flushStreamState = (page: Page) => page.evaluate(() => {
  window.dispatchEvent(new Event('chill-vibe:flush-state-before-quit'))
})

test('a late native checkpoint fork cannot overwrite a newer user-owned stream', async ({ page }) => {
  const mock = await installMockDesktopBridge(page, { deferNativeFork: true })
  await page.goto(appUrl)

  const composer = page.locator('.pane-tab-panel.is-active .composer textarea').first()
  const sendButton = page.getByRole('button', { name: 'Send message' })
  await expect(composer).toBeVisible()
  await expect.poll(() => hasDesktopStreamSubscription(page, 'stream-1')).toBe(true)

  await emitDesktopStreamEvent(page, 'stream-1', 'error', {
    message: 'Codex stalled after emitting stream output.',
    recoverable: true,
    recoveryMode: 'resume-session',
  })
  await expect.poll(() => hasDesktopStreamSubscription(page, 'stream-2')).toBe(true)

  await emitDesktopStreamEvent(page, 'stream-2', 'error', {
    message: 'Codex stalled after emitting stream output.',
    recoverable: true,
    recoveryMode: 'resume-session',
  })
  await expect.poll(() => mock.readForkRequests().length).toBe(1)

  await composer.fill('/new')
  await sendButton.click()
  await expect.poll(() => mock.readState().columns[0]?.cards['card-1']?.status).toBe('idle')
  await expect.poll(() => mock.readState().columns[0]?.cards['card-1']?.sessionId).toBeUndefined()

  await composer.fill('Start a newer task')
  await sendButton.click()
  await expect.poll(() => mock.readRequests().length).toBe(2)
  expect(mock.readRequests()[1]).toEqual({
    prompt: 'Start a newer task',
    sessionId: undefined,
    streamId: 'stream-3',
  })
  await expect.poll(() => hasDesktopStreamSubscription(page, 'stream-3')).toBe(true)

  await emitDesktopStreamEvent(page, 'stream-3', 'session', { sessionId: 'session-new' })
  await flushStreamState(page)
  await expect.poll(() => mock.readState().columns[0]?.cards['card-1']?.sessionId).toBe('session-new')

  const forkResolved = page.evaluate(
    () => new Promise<void>((resolve) => {
      window.addEventListener('chill-vibe:test-native-fork-resolved', () => resolve(), { once: true })
    }),
  )
  mock.releaseNativeFork()
  await forkResolved
  await page.evaluate(() => new Promise<void>((resolve) => window.setTimeout(resolve, 0)))

  expect(mock.readRequests()).toHaveLength(2)
  await flushStreamState(page)
  await expect.poll(() => mock.readState().columns[0]?.cards['card-1']?.streamId).toBe('stream-3')
  await expect.poll(() => mock.readState().columns[0]?.cards['card-1']?.sessionId).toBe('session-new')

  await emitDesktopStreamEvent(page, 'stream-3', 'done', {})
  await expect.poll(() => mock.readState().columns[0]?.cards['card-1']?.status).toBe('idle')
})

test('reasoning-only progress does not bypass a finite recovery budget', async ({ page }) => {
  const mock = await installMockDesktopBridge(page, { maxRetries: 1 })
  await page.goto(appUrl)

  await expect(page.locator('.pane-tab-panel.is-active .composer textarea').first()).toBeVisible()
  await expect.poll(() => hasDesktopStreamSubscription(page, 'stream-1')).toBe(true)

  await emitDesktopStreamEvent(page, 'stream-1', 'error', {
    message: 'Codex stalled after emitting stream output.',
    recoverable: true,
    recoveryMode: 'resume-session',
  })
  await expect.poll(() => hasDesktopStreamSubscription(page, 'stream-2')).toBe(true)

  const indicator = page.locator('.pane-tab-panel.is-active .streaming-indicator')
  await emitDesktopStreamEvent(page, 'stream-2', 'codex_wait', { stage: 'retry' })
  await expect(indicator).toContainText('Still waiting for Codex')
  await emitDesktopStreamEvent(page, 'stream-2', 'activity', {
    itemId: 'reasoning-budget-1',
    kind: 'reasoning',
    status: 'completed',
    text: 'Internal reasoning only.',
  })
  await expect(indicator).toContainText('Reconnecting')
  await emitDesktopStreamEvent(page, 'stream-2', 'error', {
    message: 'Codex stalled after emitting stream output.',
    recoverable: true,
    recoveryMode: 'resume-session',
  })

  await expect.poll(() => mock.readState().columns[0]?.cards['card-1']?.status).toBe('error')
  expect(mock.readRequests()).toHaveLength(1)
})

// 2026-11-18 用户反馈「手动停止的会话过一会又自己开了」：续传等待期里服务端那条流已终态，
// 停止打过去是空操作；等待从 1.5 秒抬到最长 5 分钟后用户才按得中这个窗口。
test('stopping during the wait for the next recovery retry cancels it instead of resuming later', async ({ page }) => {
  test.setTimeout(60_000)
  const mock = await installMockDesktopBridge(page, { maxRetries: -1 })
  await page.goto(appUrl)

  await expect(page.locator('.pane-tab-panel.is-active .composer textarea').first()).toBeVisible()

  // 连续 7 次可恢复断线：前 6 次秒接，第 7 次进入退避（等 3 秒才续传）。
  for (let streamNumber = 1; streamNumber <= 7; streamNumber += 1) {
    await expect.poll(() => hasDesktopStreamSubscription(page, `stream-${streamNumber}`)).toBe(true)
    await emitDesktopStreamEvent(page, `stream-${streamNumber}`, 'error', {
      message: 'Codex ended without emitting a terminal completion event.',
      recoverable: true,
      recoveryMode: 'resume-session',
    })
  }

  const requestsBeforeStop = mock.readRequests().length
  expect(requestsBeforeStop).toBe(6)
  await page.locator('.pane-tab-panel.is-active .composer').getByRole('button', { name: /停止|Stop/ }).first().click()

  await expect.poll(() => mock.readState().columns[0]?.cards['card-1']?.status).toBe('idle')
  // 等过那 3 秒：不许再发起续传，卡片保持停止。
  await page.waitForTimeout(4_500)
  expect(mock.readRequests()).toHaveLength(requestsBeforeStop)
  expect(mock.readState().columns[0]?.cards['card-1']?.status).toBe('idle')
  expect(mock.readState().columns[0]?.cards['card-1']?.streamId).toBeUndefined()
})

test('stopping a card whose stream the server no longer knows finishes it locally instead of staying stuck', async ({ page }) => {
  // 2026-11-20 现场：卡片挂着一个服务端早已没有的 streamId，停止键连点 19 次全是
  // unknown-stream 空操作，卡在「生成中」近 9 小时。
  const mock = await installMockDesktopBridge(page, { stopUnknownStream: true })
  await page.goto(appUrl)

  await expect.poll(() => hasDesktopStreamSubscription(page, 'stream-1')).toBe(true)
  await page.locator('.pane-tab-panel.is-active .composer').getByRole('button', { name: /停止|Stop/ }).first().click()

  await expect.poll(() => mock.readState().columns[0]?.cards['card-1']?.status).toBe('idle')
  expect(mock.readState().columns[0]?.cards['card-1']?.streamId).toBeUndefined()
  expect(mock.readRequests()).toHaveLength(0)
})

test('manual recovery keeps its new stream when the bridge answers between two renders', async ({ page }) => {
  // 2026-11-20 现场：点「重连」后 7ms 新流就被 stale-response-guard 停掉，卡片却一直认着它。
  // 桥的回执落在「上一帧的 effect 把 appStateRef 写回旧状态」之后、下一帧提交之前才会触发，
  // 所以这里让 fork 和 requestChat 都在页面内用 MessageChannel 回执，不走网络；
  // 2 跳 / 1 跳 / 5ms 是探针扫 32 种时序后修复前稳定变红的那一组。
  await installMockDesktopBridge(page)
  await page.addInitScript(() => {
    const oneTask = () =>
      new Promise<void>((resolve) => {
        const channel = new MessageChannel()
        channel.port1.onmessage = () => resolve()
        channel.port2.postMessage(null)
      })
    const nextTask = async (hops: number) => {
      for (let index = 0; index < hops; index += 1) await oneTask()
    }
    const stoppedStreams: string[] = []
    Object.defineProperty(window, '__mockStoppedStreams', { configurable: true, value: stoppedStreams })
    const api = window.electronAPI as unknown as Record<string, unknown>
    api.forkProviderSession = async () => {
      await nextTask(2)
      return { sessionId: 'forked-session-1' }
    }
    api.requestChat = async (request: { streamId: string }) => {
      await nextTask(1)
      return { streamId: request.streamId }
    }
    api.stopChat = async (streamId: string) => {
      stoppedStreams.push(streamId)
      await new Promise((resolve) => setTimeout(resolve, 5))
      return { stopped: true, settlingWithinMs: 0 }
    }
  })
  await page.goto(appUrl)

  const manualRecover = page.locator('.manual-stream-recovery-composer-button').first()
  await expect(manualRecover).toBeVisible()
  await manualRecover.click()

  await expect
    .poll(() =>
      page.evaluate(() => (window as typeof window & { __mockStoppedStreams: string[] }).__mockStoppedStreams.length),
    )
    .toBeGreaterThan(0)
  await page.waitForTimeout(500)
  // 只许停掉被替换的旧流；新流一旦被自己的防呆误停，卡片就永远挂在「生成中」。
  expect(
    await page.evaluate(() => (window as typeof window & { __mockStoppedStreams: string[] }).__mockStoppedStreams),
  ).toEqual(['stream-1'])
})

test('transient-only reconnect errors do not exhaust the recovery budget', async ({ page }) => {
  const mock = await installMockDesktopBridge(page)
  await page.goto(appUrl)

  await expect(page.locator('.pane-tab-panel.is-active .composer textarea').first()).toBeVisible()

  for (let attempt = 1; attempt <= 8; attempt += 1) {
    const streamId = `stream-${attempt}`
    await expect.poll(() => hasDesktopStreamSubscription(page, streamId)).toBe(true)
    await emitDesktopStreamEvent(page, streamId, 'error', {
      message: 'Codex ended without emitting a terminal completion event.',
      recoverable: true,
      recoveryMode: 'resume-session',
      transientOnly: true,
    })

    // pitfall #511：连续第 7、8 次占位符重试分别退避 3s、6s，poll 需覆盖 6s 退避窗口。
    await expect
      .poll(() => mock.readRequests().length, { timeout: 10_000 })
      .toBe(attempt)
    await expect.poll(() => hasDesktopStreamSubscription(page, `stream-${attempt + 1}`)).toBe(true)
    await flushStreamState(page)
    await expect
      .poll(() => mock.readState().columns[0]?.cards['card-1']?.streamId)
      .toBe(`stream-${attempt + 1}`)
    await expect.poll(() => mock.readState().columns[0]?.cards['card-1']?.status).toBe('streaming')
  }

  await emitDesktopStreamEvent(page, 'stream-9', 'done', {})

  await expect.poll(() => mock.readState().columns[0]?.cards['card-1']?.status).toBe('idle')
})

// The Claude keepalive pool does not kill the CLI on a failed turn, so the pooled
// process can finish its background work and push an *unsolicited* turn that puts
// the card back to work. That path never goes through sendMessage / manual resume,
// so before this was wired the sticky "重连失败" banner stayed on screen over a
// card that was visibly running again (2026-07-31 实测：判失败后又跑了 15 分钟).
for (const theme of ['light', 'dark'] as const) {
  test(`后台 Workflow 推送更新耗时但不新开聊天流 ${theme}`, async ({ page }) => {
    const mock = await installMockDesktopBridge(page, { claude: true, theme })
    await page.goto(appUrl)
    await expect(page.locator('.pane-tab-panel.is-active .composer textarea').first()).toBeVisible()
    await expect.poll(() => hasDesktopStreamSubscription(page, 'stream-1')).toBe(true)
    for (const seconds of [90, 210]) {
      await page.evaluate((value) => {
        window.dispatchEvent(new CustomEvent('chill-vibe:unsolicited-stream', { detail: {
          cardId: 'card-1', streamId: 'agent-runtime:test', sessionId: 'session-1',
          agentStatus: { itemId: 'agent-status:claude', kind: 'agents', status: 'completed', view: 'status',
            agents: [{ threadId: 'workflow:test', nickname: 'Workflow', status: 'running', activity: [`running ${value}s`] }] },
        } }))
      }, seconds)
      await expect(page.locator('.subagent-dock .structured-agent-activity-line')).toHaveText(`running ${seconds}s`)
    }
    expect(await hasDesktopStreamSubscription(page, 'agent-runtime:test')).toBe(false)
    expect(mock.readState().columns[0]?.cards['card-1']?.streamId).toBe('stream-1')
    await page.evaluate(() => window.dispatchEvent(new CustomEvent('chill-vibe:unsolicited-stream', { detail: {
      cardId: 'card-1', streamId: 'agent-runtime:test', sessionId: 'session-1',
      agentStatus: { itemId: 'agent-status:claude', kind: 'agents', status: 'completed', view: 'status', agents: [] },
    } })))
    // 2026-09-10：运行中子代理只在沉底单窗口显示，收敛为空后面板整个卸载，转录里也不留空卡。
    await expect(page.locator('.structured-agent-status-entry')).toHaveCount(0)
    await expect(page.locator('.subagent-dock')).toHaveCount(0)
    await expect(page.locator('.structured-agents-card')).toHaveCount(0)
  })
}

// 2026-10-16：后台 Workflow 子 agent 灾难性失败时父卡收到一次提醒；父卡正在答别的就排到这轮之后，不打断。
// 2026-10-22 起只数 429 / 过载 / 超时这类基础设施失败（catastrophic），累计到 2 个才叫。
test('a background Workflow whose sub-agents keep dying of infrastructure errors queues one wake-up notice for the parent card', async ({ page }) => {
  const mock = await installMockDesktopBridge(page, { claude: true })
  await page.goto(appUrl)
  await expect(page.locator('.pane-tab-panel.is-active .composer textarea').first()).toBeVisible()
  await expect.poll(() => hasDesktopStreamSubscription(page, 'stream-1')).toBe(true)
  for (const failed of [2, 3, 4]) {
    await page.evaluate((value) => {
      window.dispatchEvent(new CustomEvent('chill-vibe:unsolicited-stream', { detail: {
        cardId: 'card-1', streamId: 'agent-runtime:test', sessionId: 'session-1',
        agentStatus: { itemId: 'agent-status:claude', kind: 'agents', status: 'completed', view: 'status',
          agents: [{ threadId: 'wf_test', nickname: 'Design Workflow', role: 'Workflow', status: 'running', activity: [`failed ${value}`],
            workflowCounts: { done: 1, running: 5 - value, failed: value, queued: 0, total: 6, catastrophic: value - 1 } }] },
      } }))
    }, failed)
    await expect(page.locator('.subagent-dock .structured-agent-activity-line').first()).toHaveText(`failed ${failed}`)
  }
  expect(mock.readRequests()).toHaveLength(0)
  await emitDesktopStreamEvent(page, 'stream-1', 'done', {})
  await expect.poll(() => mock.readRequests().length).toBe(1)
  expect(JSON.stringify(mock.readRequests()[0])).toContain('Design Workflow')
  expect(JSON.stringify(mock.readRequests()[0])).toContain('3/6')
})

test('an unsolicited keepalive wake-up retires the stale failed banner', async ({ page }) => {
  const mock = await installMockDesktopBridge(page)
  await page.goto(appUrl)

  await expect(page.locator('.pane-tab-panel.is-active .composer textarea').first()).toBeVisible()
  await expect.poll(() => hasDesktopStreamSubscription(page, 'stream-1')).toBe(true)

  await emitDesktopStreamEvent(page, 'stream-1', 'error', {
    message: 'Fatal upstream failure.',
    recoverable: false,
  })

  const failedBanner = page.locator('.pane-tab-panel.is-active .streaming-recovery.is-failed')
  await expect(failedBanner).toBeVisible()
  await expect.poll(() => mock.readState().columns[0]?.cards['card-1']?.status).toBe('error')

  // The pooled CLI woke itself up and the server wrapped it in a brand-new stream.
  await page.evaluate(() => {
    window.dispatchEvent(
      new CustomEvent('chill-vibe:unsolicited-stream', {
        detail: { cardId: 'card-1', streamId: 'unsolicited-stream-1' },
      }),
    )
  })

  await expect.poll(() => hasDesktopStreamSubscription(page, 'unsolicited-stream-1')).toBe(true)
  await expect.poll(() => mock.readState().columns[0]?.cards['card-1']?.status).toBe('streaming')
  // The card is working again, so the failure banner must be gone rather than
  // sitting on top of live output.
  await expect(failedBanner).toHaveCount(0)
})

// The other half of the contract: a late event from the stream that actually died
// must NOT retire the banner, or the original reason `failed` was made sticky
// (a dead stream's trailing signal erasing a real failure) comes straight back.
test('a late event from the dead stream does not retire the failed banner', async ({ page }) => {
  const mock = await installMockDesktopBridge(page)
  await page.goto(appUrl)

  await expect(page.locator('.pane-tab-panel.is-active .composer textarea').first()).toBeVisible()
  await expect.poll(() => hasDesktopStreamSubscription(page, 'stream-1')).toBe(true)

  await emitDesktopStreamEvent(page, 'stream-1', 'error', {
    message: 'Fatal upstream failure.',
    recoverable: false,
  })

  const failedBanner = page.locator('.pane-tab-panel.is-active .streaming-recovery.is-failed')
  await expect(failedBanner).toBeVisible()

  await emitDesktopStreamEvent(page, 'stream-1', 'delta', { content: 'trailing output' })

  await expect(failedBanner).toBeVisible()
  await expect.poll(() => mock.readState().columns[0]?.cards['card-1']?.status).toBe('error')
})

// 2026-10-16：终态报错不再停在死的「错误中断」，而是排期 5 分钟后兜底续传；
// 带 switch-config / env-setup hint 的报错也不能把用户拽去路由/设置页。
test('a fatal error schedules a fallback auto-retry and never pops the settings page', async ({ page }) => {
  const mock = await installMockDesktopBridge(page)
  await page.goto(appUrl)

  await expect(page.locator('.pane-tab-panel.is-active .composer textarea').first()).toBeVisible()
  await expect.poll(() => hasDesktopStreamSubscription(page, 'stream-1')).toBe(true)

  await emitDesktopStreamEvent(page, 'stream-1', 'error', {
    message: 'Fatal upstream failure.',
    recoverable: false,
    hint: 'env-setup',
  })

  const failedBanner = page.locator('.pane-tab-panel.is-active .streaming-recovery.is-failed')
  await expect(failedBanner).toBeVisible()
  await expect(failedBanner).toContainText(/auto-retry at|自动重试/)
  await expect.poll(() => mock.readState().columns[0]?.cards['card-1']?.status).toBe('error')
  await expect(page.locator('#app-panel-settings')).toBeHidden()
  await expect(page.locator('#app-panel-routing')).toBeHidden()
})

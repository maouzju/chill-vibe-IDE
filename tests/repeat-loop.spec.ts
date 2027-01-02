import { expect, test, type Page } from '@playwright/test'

import { installMockElectronBridge } from './electron-bridge.ts'
import { createPlaywrightState } from './playwright-state.ts'
import { revealSettingsItem } from './settings-panel-helpers.ts'
import { appUrl } from './playwright-app-url.ts'

const installMockApis = async (
  page: Page,
  options: { card?: Record<string, unknown>; archivedMessages?: unknown[]; globalUrge?: boolean; reflect?: boolean | 'manual' } = {},
) => {
  await installMockElectronBridge(page)

  let state = createPlaywrightState({
    version: 1 as const,
    settings: {
      language: 'en',
      theme: 'dark' as const,
      repeatLoopEnabled: true,
      agentDoneSoundEnabled: !!options.reflect,
      reflectionEnabled: options.reflect ?? false,
      reflectionRules: [
        { id: 'one', modelMatch: 'GPT', prompt: 'Reflect now' },
        { id: 'two', name: 'Improve', modelMatch: 'gpt-', prompt: 'Improve it' },
        { id: 'other', name: 'Other', modelMatch: 'claude', prompt: 'Wrong model' },
      ],
      autoUrgeEnabled: !!options.globalUrge,
      autoUrgeGlobalControlEnabled: !!options.globalUrge,
      autoUrgeGlobalActive: !!options.globalUrge,
      requestModels: {
        codex: 'gpt-5.5',
        claude: 'claude-opus-4-7',
      },
      modelReasoningEfforts: {
        codex: {},
        claude: {},
      },
      providerProfiles: {
        codex: { activeProfileId: '', profiles: [] },
        claude: { activeProfileId: '', profiles: [] },
      },
    },
    updatedAt: new Date().toISOString(),
    columns: [
      {
        id: 'col-repeat',
        title: 'Repeat Loop',
        provider: 'codex' as const,
        workspacePath: 'D:/Git/chill-vibe',
        model: 'gpt-5.5',
        cards: [
          {
            id: 'card-repeat-1',
            title: '',
            status: 'idle' as const,
            size: 560,
            provider: 'codex' as const,
            model: 'gpt-5.5',
            reasoningEffort: 'medium',
            draft: '',
            messages: [],
            ...options.card,
          },
        ],
      },
    ],
  })

  await page.route('**/api/state', async (route) => {
    if (route.request().method() === 'GET') {
      await route.fulfill({ json: state })
      return
    }

    state = createPlaywrightState(JSON.parse(route.request().postData() ?? '{}'))
    await route.fulfill({ json: state })
  })

  await page.route('**/api/state/snapshot', async (route) => {
    state = createPlaywrightState(JSON.parse(route.request().postData() ?? '{}'))
    await route.fulfill({ status: 204 })
  })

  await page.route('**/api/provider-session/exists**', route => route.fulfill({ json: { exists: true } }))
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
  await page.route('**/api/compacted-card-history/**', async (route) => {
    await route.fulfill({
      json: {
        snapshot: options.archivedMessages
          ? {
              hiddenReason: 'compact',
              hiddenMessageCount: options.archivedMessages.length,
              messages: options.archivedMessages,
            }
          : null,
      },
    })
  })
}

const installMockChatBridge = async (page: Page, loseFirstDone = false) => {
  await page.evaluate(loseDone => {
    const win = window as Window & {
      electronAPI: NonNullable<typeof window.electronAPI>
      __repeatLoopRequests?: unknown[]
      __repeatLoopPrompts?: string[]
      __repeatLoopPendingCompletions?: Array<() => void>
    }

    const dispatchStreamEvent = (subscriptionId: string, eventName: string, data: unknown) => {
      window.dispatchEvent(
        new CustomEvent('chill-vibe:chat-stream', {
          detail: { subscriptionId, event: eventName, data },
        }),
      )
    }

    win.__repeatLoopPrompts = []
    win.__repeatLoopPendingCompletions = []
    win.electronAPI.requestChat = async (request) => {
      win.__repeatLoopRequests = [...(win.__repeatLoopRequests ?? []), request]
      const prompts = [
        ...(win.__repeatLoopPrompts ?? []),
        typeof request.prompt === 'string' ? request.prompt : '',
      ]
      win.__repeatLoopPrompts = prompts
      return { streamId: `repeat-stream-${prompts.length}` }
    }
    win.electronAPI.stopChat = async () => undefined
    win.electronAPI.subscribeChatStream = async (streamId, subscriptionId) => {
      const iteration = Number(streamId.split('-').at(-1) ?? '1')
      dispatchStreamEvent(subscriptionId, 'session', { sessionId: `native-${iteration}` })
      const complete = (stopped = false) => {
        dispatchStreamEvent(subscriptionId, 'delta', {
          content: `Completed repeat iteration ${iteration}.`,
        })
        if (loseDone && iteration === 1) {
          dispatchStreamEvent(subscriptionId, 'error', {
            message: 'Stream not found.',
            recoverable: true,
            recoveryMode: 'resume-session',
            sessionId: 'native-1',
          })
        } else {
          dispatchStreamEvent(subscriptionId, 'done', { stopped })
        }
      }
      // 自动结束第二轮容易和取消操作竞争，后续轮由测试显式放行。
      if (iteration === 1) {
        window.setTimeout(complete, 60)
      } else {
        win.__repeatLoopPendingCompletions = [...(win.__repeatLoopPendingCompletions ?? []), complete]
      }
    }
    win.electronAPI.unsubscribeChatStream = async () => undefined
  }, loseFirstDone)
}

const finishPendingRun = async (page: Page, stopped = false) => {
  await page.waitForFunction(() => (window as Window & { __repeatLoopPendingCompletions?: unknown[] }).__repeatLoopPendingCompletions?.length)
  await page.evaluate(stop => {
    const win = window as Window & { __repeatLoopPendingCompletions?: Array<(stopped: boolean) => void> }
    win.__repeatLoopPendingCompletions!.shift()!(stop)
  }, stopped)
}

const readLoopRounds = (page: Page) =>
  page.evaluate(() => (window as Window & {
    __repeatLoopRequests: { repeatLoopRound?: { run: number; total?: number } }[]
  }).__repeatLoopRequests.map(request => request.repeatLoopRound))

const readPrompts = (page: Page) =>
  page.evaluate(() => {
    const win = window as Window & { __repeatLoopPrompts?: string[] }
    return win.__repeatLoopPrompts ?? []
  })

const selectReflectionMode = async (page: Page, mode: 'Off' | 'Manual') => {
  await page.locator('#app-tab-settings').click()
  const group = await revealSettingsItem(page, 'quick-messages')
  await group.locator('[data-reflection-settings]').getByRole('button', { name: mode, exact: true }).click()
  await page.locator('#app-tab-ambience').click()
}

test('automatic quick message uses the chosen entry after editing and stops if it is deleted', async ({ page }) => {
  await installMockApis(page)
  await page.goto(appUrl)
  await installMockChatBridge(page)
  await page.locator('#app-tab-settings').click()
  const group = await revealSettingsItem(page, 'quick-messages')
  const manage = group.getByText('Manage quick messages')
  await manage.click()
  const editor = page.locator('.model-prompt-rules-dialog')
  await editor.getByText('Add message').click()
  const last = editor.locator('.model-prompt-rule-card').last()
  await last.getByLabel('Message name').fill('Improve')
  await last.getByLabel('Model keyword').fill('GPT')
  await last.locator('textarea').fill('Summarize this')
  const save = editor.getByRole('button', { name: 'Save', exact: true })
  await expect(save).toBeDisabled()
  await last.getByLabel('Message name').fill('Summary')
  await save.click()
  await group.locator('select').selectOption({ label: 'Summary · GPT' })
  await group.getByRole('button', { name: 'Auto', exact: true }).click()
  await page.locator('#app-tab-ambience').click()
  await page.locator('.composer textarea').fill('Work')
  await page.getByRole('button', { name: 'Send message' }).click()
  await expect.poll(() => readPrompts(page)).toEqual(['Work', 'Summarize this'])
  await finishPendingRun(page)
  await expect(page.locator('.message-reflection-notice').last()).toContainText('Summary')
  await page.locator('#app-tab-settings').click()
  await manage.click()
  await last.getByText('Delete').click()
  await save.click()
  await expect(group.getByRole('button', { name: 'Off', exact: true })).toHaveAttribute('aria-pressed', 'true')
})

test('named quick messages send only the clicked option and keep the automatic choice separate', async ({ page }) => {
  await installMockApis(page, { reflect: 'manual' })
  await page.goto(appUrl)
  await installMockChatBridge(page)
  await page.locator('.composer textarea').fill('Review')
  await page.getByRole('button', { name: 'Send message' }).click()
  await expect(page.locator('.message-reflect')).toHaveCount(2)
  await expect(page.getByRole('button', { name: 'Improve', exact: true })).toBeVisible()
  await page.locator('.message-reflect').evaluateAll(buttons => {
    // A second, different choice in the same tick must not turn into a queued follow-up.
    buttons[1].click()
    buttons[0].click()
  })
  await finishPendingRun(page)
  expect(await readPrompts(page)).toEqual(['Review', 'Improve it'])
  await expect(page.locator('.message-reflection-notice').last()).toContainText('Improve')
  await expect(page.locator('.message-reflect')).toHaveCount(2)
  await page.getByRole('button', { name: 'Improve', exact: true }).click()
  await expect(page.locator('.message-reflect')).toHaveCount(0)
  await finishPendingRun(page)
  await page.getByRole('button', { name: 'Reflect', exact: true }).click()
  await finishPendingRun(page, true)
  await expect(page.getByRole('button', { name: 'Send message' })).toBeVisible()
  await expect(page.locator('.message-reflect')).toHaveCount(0)
  expect(await readPrompts(page)).toEqual(['Review', 'Improve it', 'Improve it', 'Reflect now'])
})

test('manual reflection waits for a click and preserves the draft', async ({ page }) => {
  await installMockApis(page, { reflect: 'manual' })
  await page.goto(appUrl)
  await installMockChatBridge(page)
  const panel = page.locator('.pane-tab-panel.is-active')
  const input = panel.locator('.composer textarea')
  const reflect = panel.getByRole('button', { name: 'Reflect', exact: true })
  await input.fill('Check the release')
  await panel.getByRole('button', { name: 'Send message' }).click()
  await expect(reflect).toBeInViewport()
  expect(await readPrompts(page)).toEqual(['Check the release'])
  await input.fill('Unsent draft')
  await reflect.evaluate(button => { button.click(); button.click() })
  await finishPendingRun(page)
  await expect(panel.getByText('Completed repeat iteration 2.')).toBeVisible()
  await expect(reflect).toBeVisible()
  await expect(input).toHaveValue('Unsent draft')
  expect(await readPrompts(page)).toEqual(['Check the release', 'Reflect now'])
  await panel.getByRole('button', { name: 'Send message' }).click()
  await expect(reflect).toHaveCount(0)
  await finishPendingRun(page, true)
  await expect(panel.getByRole('button', { name: 'Send message' })).toBeVisible()
  await expect(reflect).toHaveCount(0)
})

test('manual reflection follows live settings after a lost completion event', async ({ page }) => {
  await installMockApis(page)
  await page.route('**/api/chat/native-turn-completion', route =>
    route.fulfill({ json: { completion: 'completed' } }))
  await page.goto(appUrl)
  await installMockChatBridge(page, true)
  await selectReflectionMode(page, 'Manual')
  await page.locator('.composer textarea').fill('Check once')
  await page.getByRole('button', { name: 'Send message' }).click()
  const reflect = page.getByRole('button', { name: 'Reflect', exact: true })
  await expect(reflect).toBeVisible({ timeout: 12000 })
  await selectReflectionMode(page, 'Off')
  await expect(reflect).toHaveCount(0)
  await selectReflectionMode(page, 'Manual')
  expect(await readPrompts(page)).toEqual(['Check once'])
  await reflect.click()
  await finishPendingRun(page)
  await expect(reflect).toBeVisible()
  expect(await readPrompts(page)).toEqual(['Check once', 'Reflect now'])
})

test('GPT reflects exactly once per user turn in the original session without eating drafts', async ({ page }) => {
  await installMockApis(page, { reflect: true })
  await page.goto(appUrl)
  await installMockChatBridge(page)
  const panel = page.locator('.pane-tab-panel.is-active')
  const input = panel.locator('.composer textarea')
  await page.evaluate(() => {
    HTMLMediaElement.prototype.play = async function () {
      if (this.src.endsWith('/agent-done.wav')) {
        document.body.dataset.notifications = String(Number(document.body.dataset.notifications ?? 0) + 1)
      }
    }
  })
  const notifications = () => page.evaluate(() => Number(document.body.dataset.notifications ?? 0))
  for (const i of [1, 3]) {
    await input.fill('Task ' + i)
    await panel.getByRole('button', { name: 'Send message' }).click()
    if (i === 3) {
      await input.fill('Unsent draft')
      await finishPendingRun(page)
    }
    await expect.poll(async () => (await readPrompts(page))[i]).toBe('Reflect now')
    const request = await page.evaluate(index => (window as Window & {
      __repeatLoopRequests: { sessionId?: string }[]
    }).__repeatLoopRequests[index], i)
    const list = panel.locator('.message-list')
    await expect(list).not.toContainText('Reflect now', { timeout: 1500 })
    await expect(list.getByText('Reflection prompt sent', { exact: true })).toHaveCount((i + 1) / 2)
    expect(request.sessionId).toBe('native-' + i)
    expect(await notifications()).toBe((i - 1) / 2)
    await finishPendingRun(page)
    await expect(panel.getByRole('button', { name: 'Send message' })).toBeVisible()
    if (i === 3) await expect(input).toHaveValue('Unsent draft')
    expect(await readPrompts(page)).toHaveLength(i + 1)
    expect(await notifications()).toBe((i + 1) / 2)
  }
})

test('an agent-created standalone tab never starts a reflection', async ({ page }) => {
  await installMockApis(page, { reflect: true, card: { spawnedByAgent: true } })
  await page.goto(appUrl)
  await installMockChatBridge(page)
  await page.locator('.composer textarea').fill('Reflect now')
  const send = page.getByRole('button', { name: 'Send message' })
  await send.click()
  await expect(page.locator('.message-list')).toContainText('Completed repeat iteration 1.')
  await expect(send).toBeVisible()
  expect(await readPrompts(page)).toEqual(['Reflect now'])
})

test('a checked repeat loop uses one tab, reruns the earliest prompt, and stops after unchecking', async ({ page }) => {
  await installMockApis(page)
  await page.goto(appUrl)
  await installMockChatBridge(page)

  const activePanel = page.locator('.pane-tab-panel.is-active')
  const settingsTrigger = activePanel.locator('.composer-settings-trigger').first()
  const settingsMenu = page.locator('.composer-settings-menu').first()
  const activeTextarea = activePanel.locator('.composer textarea')

  await settingsTrigger.click()
  await expect(settingsMenu).toBeVisible()
  const activeRepeatToggle = settingsMenu.getByLabel('Repeat loop')
  await expect(activeRepeatToggle).toBeVisible()
  await activeRepeatToggle.check()
  await settingsTrigger.click()
  await activeTextarea.fill('Run the same verification from scratch.')
  await activePanel.getByRole('button', { name: 'Send message' }).click()

  await expect.poll(() => readPrompts(page)).toEqual([
    'Run the same verification from scratch.',
    'Run the same verification from scratch.',
  ])
  await expect(page.locator('.pane-tab')).toHaveCount(1)
  await expect(activePanel.locator('.repeat-loop-status')).toBeVisible()

  await expect(activePanel.locator('.repeat-loop-status')).toContainText('Run 2')
  expect(await readLoopRounds(page)).toEqual([{ run: 1 }, { run: 2 }])
  await settingsTrigger.click()
  await expect(settingsMenu).toBeVisible()
  await expect(activeRepeatToggle).toBeChecked()
  await expect(activePanel.locator('.composer textarea')).toHaveValue('')

  await activeRepeatToggle.uncheck()
  await expect(activeRepeatToggle).not.toBeChecked()
  await expect(activePanel.locator('.repeat-loop-status')).toContainText('Last run')
  await settingsTrigger.click()
  await finishPendingRun(page)
  const report = activePanel.locator('.repeat-loop-results')
  await expect(report).toContainText('Completed repeat iteration 1.')
  await expect(report).toContainText('Completed repeat iteration 2.')

  await expect(page.locator('.pane-tab')).toHaveCount(1)
  await expect.poll(() => readPrompts(page)).toEqual([
    'Run the same verification from scratch.',
    'Run the same verification from scratch.',
  ])
})

// 2026-11-27 用户截图：343 条的长会话重启后首条提示被裁进归档，循环重复跑完一轮什么都没发生。
test('a long repeat-loop card whose first prompt was archived still reruns the true first prompt', async ({ page }) => {
  const createdAt = new Date().toISOString()
  await installMockApis(page, {
    card: {
      repeatLoopActive: true,
      repeatLoopRemaining: 6,
      messageCount: 343,
      sessionId: 'long-session',
      sessionModel: 'gpt-5.5',
      messages: [
        { id: 'tail-assistant', role: 'assistant', content: 'Previous round finished.', createdAt },
      ],
    },
    archivedMessages: [
      { id: 'first-user', role: 'user', content: 'Original first prompt', createdAt },
      { id: 'first-assistant', role: 'assistant', content: 'ok', createdAt },
    ],
  })
  await page.goto(appUrl)
  await installMockChatBridge(page)

  const activePanel = page.locator('.pane-tab-panel.is-active')
  await activePanel.locator('.composer textarea').fill('Later follow-up')
  await activePanel.getByRole('button', { name: 'Send message' }).click()

  await expect.poll(() => readPrompts(page)).toEqual(['Later follow-up', 'Original first prompt'])
  await expect(page.locator('.pane-tab')).toHaveCount(1)
})

test('finite runs preserve the focused composer, stop at the limit and keep a stable report after a follow-up', async ({ page }) => {
  await installMockApis(page, { card: { repeatLoopActive: true, repeatLoopRemaining: 2 } })
  await page.goto(appUrl)
  await installMockChatBridge(page)
  const input = page.locator('.composer textarea')
  await input.fill('Check the login flow')
  await page.getByRole('button', { name: 'Send message' }).click()
  const heading = page.locator('.repeat-loop-heading')
  await expect(heading).toContainText('Run 2 of 3')
  await input.fill('Draft for later')
  await finishPendingRun(page)
  await expect(heading).toContainText('Run 3 of 3')
  await expect(input).toBeFocused()
  await expect(input).toHaveValue('Draft for later')
  await finishPendingRun(page)
  await expect(heading).toContainText('3 runs completed')
  await expect(page.locator('.pane-tab')).toHaveCount(1)
  await expect(page.locator('.repeat-loop-row')).toHaveCount(3)
  await expect(input).toHaveValue('Draft for later')
  const requests = await page.evaluate(() =>
    (window as Window & { __repeatLoopRequests: { sessionId?: string; archiveRecallCardId?: string; cardId: string; prompt: string }[] }).__repeatLoopRequests)
  expect(requests.map(r => r.sessionId)).toEqual([undefined, undefined, undefined])
  expect(new Set(requests.map(r => r.archiveRecallCardId ?? r.cardId)).size).toBe(3)
  expect(requests.map(r => r.prompt)).toEqual(Array(3).fill('Check the login flow'))
  await page.getByRole('button', { name: 'Send message' }).click()
  await finishPendingRun(page)
  await expect(page.locator('.message-list')).toContainText('Completed repeat iteration 4.')
  await expect(page.locator('.repeat-loop-results')).not.toContainText('iteration 4.')
  expect(await readPrompts(page)).toHaveLength(4)
  expect(await readLoopRounds(page)).toEqual([
    { run: 1, total: 3 }, { run: 2, total: 3 }, { run: 3, total: 3 }, undefined,
  ])
})

test('manual stop shows prior results without counting the interrupted run', async ({ page }) => {
  await installMockApis(page, { card: { repeatLoopActive: true } })
  await page.goto(appUrl)
  await installMockChatBridge(page)
  await page.locator('.composer textarea').fill('Verify')
  await page.getByRole('button', { name: 'Send message' }).click()
  await finishPendingRun(page, true)
  await expect(page.locator('.repeat-loop-heading')).toContainText('Run stopped')
  await expect(page.locator('.repeat-loop-row')).toHaveCount(1)
  expect(await readPrompts(page)).toHaveLength(2)
})

test('finishing the batch does not activate an already enabled global urge', async ({ page }) => {
  await installMockApis(page, { globalUrge: true, card: { repeatLoopActive: true, repeatLoopRemaining: 1 } })
  await page.goto(appUrl)
  await installMockChatBridge(page)
  await page.locator('.composer textarea').fill('Verify')
  await page.getByRole('button', { name: 'Send message' }).click()
  await finishPendingRun(page)
  await expect(page.locator('.repeat-loop-heading')).toContainText('2 runs completed')
  // 跨过稳定完成定时器，既不能把恢复全局勾选当作手动激活，也不能自动追发。
  await page.waitForTimeout(1600)
  expect(await readPrompts(page)).toEqual(['Verify', 'Verify'])
})

test('the report groups identical answers and loads a long reply inline without opening its archive as a tab', async ({ page }) => {
  await page.setViewportSize({ width: 420, height: 720 })
  const reply = '网络恢复后重试成功，登录测试全部通过。'
  const long = '已修复并发登录。' + '检查缓存和令牌。'.repeat(90) + '原始答复结尾'
  await installMockApis(page, { card: {
    title: '登录回归',
    repeatLoopBatch: {
      historyKey: 'round-4', completed: 4, finished: true,
      results: [
        { reply: long.slice(0, 600), truncated: true, archiveEntryId: 'first-run', messageId: 'full-answer' },
        { reply }, { reply }, { reply },
      ],
    },
  } })
  await page.route('**/api/session-history/first-run', route => route.fulfill({ json: { entry: {
    id: 'first-run', title: 'Login', provider: 'codex', model: 'gpt-5.5', workspacePath: 'D:/Git/chill-vibe',
    archivedAt: new Date().toISOString(),
    messages: [{ id: 'full-answer', role: 'assistant', content: long, createdAt: new Date().toISOString() }],
  } } }))
  await page.goto(appUrl)
  const panel = page.locator('.repeat-loop-report')
  await expect(panel.locator('.repeat-loop-row')).toHaveCount(2)
  await expect(panel).toContainText('Runs 2–4')
  await panel.locator('button.repeat-loop-row').filter({ hasText: 'Run 1' }).click()
  await expect(panel.locator('.repeat-loop-reply')).toContainText('原始答复结尾')
  await expect(panel.getByRole('button', { name: 'Continue this run' })).toBeInViewport({ ratio: 1 })
  await expect(page.locator('.pane-tab')).toHaveCount(1)
})

test('continue a short grouped reply only from the chosen run, recover from a missing archive and send nothing', async ({ page }) => {
  const createdAt = new Date().toISOString()
  const messages = (run: number) => [
    { id: 'ask-' + run, role: 'user', content: 'Context for run ' + run, createdAt },
    { id: 'reply-' + run, role: 'assistant', content: 'OK', createdAt },
  ]
  await installMockApis(page, { card: {
    title: 'Login', messages: [...messages(5), ...messages(6)], sessionId: 'current',
    repeatLoopBatch: { completed: 5, finished: true, historyKey: 'last',
      results: [3, 4, 5].map(n => ({ reply: 'OK', messageId: 'reply-' + n, archiveEntryId: n < 5 ? 'history-' + n : undefined })) },
  } })
  await page.route('**/api/session-history/history-4', route => route.fulfill({ status: 404, json: {} }))
  await page.route('**/api/session-history/history-3', route => route.fulfill({ json: { entry: {
    id: 'history-3', title: 'Login', provider: 'codex', model: 'gpt-5.5', workspacePath: 'D:/Git/chill-vibe',
    sessionId: 'native-3', sessionModel: 'gpt-5.5', archivedAt: createdAt, messages: messages(3),
  } } }))
  await page.goto(appUrl)
  await installMockChatBridge(page)
  await page.evaluate(() => {
    window.electronAPI!.forkProviderSession = async request => {
      Object.assign(window, { __loopFork: request })
      return { sessionId: 'branch-session' }
    }
  })
  const active = page.locator('.pane-tab-panel.is-active')
  await active.getByRole('button', { name: /Runs 3–5/ }).click()
  const choose = active.getByRole('combobox', { name: 'Choose a run' })
  const action = active.getByRole('button', { name: 'Continue this run' })
  await expect(action).toBeDisabled()
  await choose.selectOption('4')
  await action.click()
  await expect(active.locator('.repeat-loop-report [role=alert]')).toBeVisible()
  await expect(page.locator('.pane-tab')).toHaveCount(1)
  await choose.selectOption('3')
  await action.click()
  await expect(page.locator('.pane-tab')).toHaveCount(2)
  await expect(active.locator('.message-list')).toContainText('Context for run 3')
  await expect(active.locator('.message-list')).toContainText('OK')
  await expect(active.locator('.message-list')).not.toContainText('Context for run 5')
  await expect(active.locator('.composer textarea')).toHaveValue('')
  await expect(active.locator('.repeat-loop-status')).toHaveCount(0)
  expect(await page.evaluate(() => Reflect.get(window, '__loopFork'))).toMatchObject({
    sessionId: 'native-3', forkPoint: { content: 'OK', afterAssistant: true },
  })
  expect(await readPrompts(page)).toEqual([])
  await active.locator('.composer textarea').fill('Change the approach')
  await active.getByRole('button', { name: 'Send message' }).click()
  await expect.poll(() => readPrompts(page)).toEqual(['Change the approach'])
  expect(await page.evaluate(() => Reflect.get(window, '__repeatLoopRequests')[0].sessionId)).toBe('branch-session')
  await page.locator('.pane-tab').first().click()
  await active.getByRole('button', { name: /Runs 3–5/ }).click()
  await choose.selectOption('5')
  await action.click()
  await expect(page.locator('.pane-tab')).toHaveCount(3)
  await expect(active.locator('.message-list')).toContainText('Context for run 5')
  await expect(active.locator('.message-list')).not.toContainText('Context for run 6')
  expect(await readPrompts(page)).toEqual(['Change the approach'])
})

test('continue an archived run while the loop keeps running in the original tab', async ({ page }) => {
  await installMockApis(page, { card: { repeatLoopActive: true, repeatLoopRemaining: 2 } })
  await page.goto(appUrl)
  await installMockChatBridge(page)
  const active = page.locator('.pane-tab-panel.is-active')
  await active.locator('.composer textarea').fill('Check login')
  await active.getByRole('button', { name: 'Send message' }).click()
  await expect(active.locator('.repeat-loop-heading')).toContainText('Run 2 of 3')
  await active.locator('.composer textarea').fill('Keep my draft')
  await active.locator('.repeat-loop-heading').click()
  await active.locator('.repeat-loop-row').click()
  await active.getByRole('button', { name: 'Continue this run' }).click()
  await expect(page.locator('.pane-tab')).toHaveCount(2)
  await expect(active.locator('.message-list')).toContainText('Completed repeat iteration 1.')
  await expect(active.locator('.composer textarea')).toHaveValue('')
  expect(await readPrompts(page)).toEqual(['Check login', 'Check login'])
  await finishPendingRun(page)
  await expect.poll(() => readPrompts(page)).toEqual(Array(3).fill('Check login'))
  await finishPendingRun(page)
  await expect(active.locator('.message-list')).not.toContainText('iteration 3')
  await page.locator('.pane-tab').first().click()
  await expect(active.locator('.repeat-loop-heading')).toContainText('3 runs completed')
  await expect(active.locator('.composer textarea')).toHaveValue('Keep my draft')
})

test('native completion after losing done advances the same loop exactly once', async ({ page }) => {
  await installMockApis(page, { card: { repeatLoopActive: true, repeatLoopRemaining: 1 } })
  let probes = 0
  await page.route('**/api/chat/native-turn-completion', route => {
    probes++
    return route.fulfill({ json: { completion: 'completed' } })
  })
  await page.goto(appUrl)
  await installMockChatBridge(page, true)
  await page.locator('.composer textarea').fill('Verify after reconnect')
  await page.getByRole('button', { name: 'Send message' }).click()
  await expect(page.locator('.repeat-loop-heading')).toContainText('Run 2 of 2', { timeout: 12000 })
  await finishPendingRun(page)
  await expect(page.locator('.repeat-loop-row')).toHaveCount(2)
  await expect(page.locator('.pane-tab')).toHaveCount(1)
  expect(probes).toBe(1)
  expect(await readPrompts(page)).toEqual(['Verify after reconnect', 'Verify after reconnect'])
})

test('recovering a child tab with only parent linkage does not trigger reflection', async ({ page }) => {
  await installMockApis(page, { reflect: true, card: { parentCardId: 'parent' } })
  let probes = 0
  await page.route('**/api/chat/native-turn-completion', route => {
    probes++
    return route.fulfill({ json: { completion: 'completed' } })
  })
  await page.goto(appUrl)
  await installMockChatBridge(page, true)
  const send = page.getByRole('button', { name: 'Send message' })
  await page.locator('.composer textarea').fill('Child task')
  await send.click()
  await expect.poll(() => probes, { timeout: 12000 }).toBe(1)
  await expect(send).toBeVisible()
  expect(await readPrompts(page)).toEqual(['Child task'])
})

test('GPT reflects after confirmed native completion but not after a stopped turn', async ({ page }) => {
  await installMockApis(page, { reflect: true })
  let probes = 0
  await page.route('**/api/chat/native-turn-completion', route => {
    probes++
    return route.fulfill({ json: { completion: 'completed' } })
  })
  await page.goto(appUrl)
  await installMockChatBridge(page, true)
  const send = page.getByRole('button', { name: 'Send message' })
  const input = page.locator('.composer textarea')
  await input.fill('Work')
  await send.click()
  await expect.poll(() => readPrompts(page), { timeout: 12000 }).toEqual(['Work', 'Reflect now'])
  expect(probes).toBe(1)
  await finishPendingRun(page)
  await expect(send).toBeVisible()
  await input.fill('Stop this')
  await send.click()
  await finishPendingRun(page, true)
  await expect(send).toBeVisible()
  expect(await readPrompts(page)).toHaveLength(3)
})

test('manual reflection can be enabled after a successful answer without resending it', async ({ page }) => {
  await installMockApis(page)
  await page.goto(appUrl)
  await installMockChatBridge(page)
  const reflect = page.getByRole('button', { name: 'Reflect', exact: true })
  await page.locator('.composer textarea').fill('Check once')
  const send = page.getByRole('button', { name: 'Send message' })
  await send.click()
  await expect(page.getByText('Completed repeat iteration 1.')).toBeVisible()
  await expect(send).toBeVisible()
  await expect(reflect).toHaveCount(0)
  await selectReflectionMode(page, 'Manual')
  await expect(reflect).toBeInViewport()
  expect(await readPrompts(page)).toEqual(['Check once'])
  await reflect.click()
  await finishPendingRun(page)
  await expect(send).toBeVisible()
  await selectReflectionMode(page, 'Off')
  await selectReflectionMode(page, 'Manual')
  await expect(reflect).toBeVisible()
  expect(await readPrompts(page)).toEqual(['Check once', 'Reflect now'])
})

import { expect, test, type Page } from '@playwright/test'

import type { AppState } from '../shared/schema.ts'
import { installMockElectronBridge } from './electron-bridge.ts'
import { createPlaywrightState } from './playwright-state.ts'
import { appUrl } from './playwright-app-url.ts'

// 症状（2026-11-29 用户截图）：Gemini 卡改文件只显示一串「终端 Write_File 命令」，看不到改动卡片；
//   输入框旁没有思考档位旋钮，也没有上下文占用圈。
// 服务端把 write_file / replace 翻成 edits、读档会话文件发 context_usage（tests/gemini-provider.test.ts）；
// 这里钉渲染端：Gemini 卡收到这些事件时三样 UI 都要出来。

const createState = (): AppState =>
  createPlaywrightState({
    version: 1,
    settings: {
      language: 'zh-CN',
      theme: 'dark',
      activeTopTab: 'ambience',
      fontScale: 1,
      lineHeightScale: 1,
      resilientProxyEnabled: true,
      requestModels: { codex: 'gpt-6-luna', claude: 'claude-opus-5-5', gemini: 'gemini-4-neon' },
      modelReasoningEfforts: { codex: {}, claude: {}, gemini: {} },
      providerProfiles: {
        codex: { activeProfileId: '', profiles: [] },
        claude: { activeProfileId: '', profiles: [] },
        gemini: { activeProfileId: '', profiles: [] },
      },
    },
    updatedAt: new Date('2026-11-29T12:00:00.000Z').toISOString(),
    columns: [
      {
        id: 'col-1',
        title: 'Gemini',
        provider: 'gemini',
        workspacePath: 'd:\\Git\\chill-vibe',
        model: 'gemini-4-neon',
        cards: [
          {
            id: 'card-1',
            title: 'Gemini Chat',
            status: 'idle',
            size: 560,
            provider: 'gemini',
            model: 'gemini-4-neon',
            reasoningEffort: 'medium',
            draft: '',
            messages: [],
          },
        ],
      },
    ],
  } as unknown as AppState)

const installMockApis = async (page: Page) => {
  await page.addInitScript(() => {
    class MockEventSource {
      static instances: MockEventSource[] = []
      url: string
      withCredentials = false
      listeners = new Map<string, Array<(event: MessageEvent) => void>>()
      onerror = null
      constructor(url: string) {
        this.url = url
        MockEventSource.instances.push(this)
      }
      addEventListener(eventName: string, listener: (event: MessageEvent) => void) {
        this.listeners.set(eventName, [...(this.listeners.get(eventName) ?? []), listener])
      }
      removeEventListener(eventName: string, listener: (event: MessageEvent) => void) {
        this.listeners.set(eventName, (this.listeners.get(eventName) ?? []).filter((entry) => entry !== listener))
      }
      close() {}
      emit(eventName: string, data: unknown) {
        const event = new MessageEvent(eventName, { data: JSON.stringify(data) })
        for (const listener of this.listeners.get(eventName) ?? []) listener(event)
      }
    }
    Object.defineProperty(window, 'EventSource', { configurable: true, writable: true, value: MockEventSource })
    ;(window as unknown as { __geminiUiTest: unknown }).__geminiUiTest = {
      emit: (eventName: string, data: unknown) => MockEventSource.instances[0]?.emit(eventName, data),
      sourceCount: () => MockEventSource.instances.length,
    }
  })

  await installMockElectronBridge(page)
  let state = createState()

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
  await page.route('**/api/state/snapshot', (route) => route.fulfill({ status: 204 }))
  await page.route('**/api/providers', (route) =>
    route.fulfill({
      json: [
        { provider: 'codex', available: true, command: 'codex' },
        { provider: 'claude', available: true, command: 'claude' },
        { provider: 'gemini', available: true, command: 'gemini' },
      ],
    }),
  )
  await page.route('**/api/setup/status', (route) => route.fulfill({ json: { state: 'idle', logs: [] } }))
  await page.route('**/api/slash-commands', (route) => route.fulfill({ json: [] }))
  await page.route('**/api/chat/message', (route) => route.fulfill({ json: { streamId: 'stream-1' } }))
}

const emit = (page: Page, eventName: string, data: unknown) =>
  page.evaluate(
    ([name, payload]) =>
      (window as unknown as { __geminiUiTest: { emit: (n: string, d: unknown) => void } }).__geminiUiTest.emit(
        name as string,
        payload,
      ),
    [eventName, data] as const,
  )

test('gemini card shows the reasoning knob, edits card and context usage ring', async ({ page }) => {
  await installMockApis(page)
  await page.goto(appUrl)

  const panel = page.locator('.pane-tab-panel.is-active')
  const knob = panel.locator('.composer-settings-trigger.is-reasoning-knob').first()
  await expect(knob).toHaveAttribute('data-reasoning-effort', 'medium')
  await expect(knob.locator('.knob-level')).toHaveText('M')

  await panel.locator('.composer textarea').fill('创建 hello.txt 再改一行')
  await panel.locator('.composer textarea').press('Enter')
  await expect
    .poll(() => page.evaluate(() => (window as unknown as { __geminiUiTest: { sourceCount: () => number } }).__geminiUiTest.sourceCount()))
    .toBe(1)

  await emit(page, 'session', { sessionId: 'gemini-session-1' })
  await emit(page, 'activity', {
    itemId: 'read-1',
    kind: 'tool',
    status: 'completed',
    toolName: 'Read',
    summary: '读取 app.ts',
    toolInput: { file_path: 'D:/Git/chill-vibe/src/app.ts' },
  })
  await emit(page, 'activity', {
    itemId: 'w1',
    kind: 'edits',
    status: 'completed',
    files: [
      {
        path: 'D:/Git/chill-vibe/hello.txt',
        kind: 'added',
        addedLines: 2,
        removedLines: 0,
        patch: '@@ -0,0 +1,2 @@\n+hi\n+there',
      },
    ],
  })
  await emit(page, 'activity', {
    itemId: 'r1',
    kind: 'edits',
    status: 'completed',
    files: [
      {
        path: 'D:/Git/chill-vibe/hello.txt',
        kind: 'modified',
        addedLines: 1,
        removedLines: 1,
        patch: '@@ -1,1 +1,1 @@\n-hi\n+hello',
      },
    ],
  })
  await emit(page, 'assistant_message', { itemId: 'final', content: '已创建 hello.txt，并把 hi 改成了 hello。' })
  await emit(page, 'context_usage', { used: 91720, size: 1048576 })
  await emit(page, 'done', {})

  await expect(panel.locator('.composer-context-usage')).toBeVisible()
  await expect(panel.locator('.composer-context-usage-value')).toContainText('8%')
  await expect(panel.getByText('hello.txt').first()).toBeVisible()
  await expect(panel.getByText('Write_File')).toHaveCount(0)

  await page.screenshot({ path: test.info().outputPath('gemini-composer-ui.png') })
})

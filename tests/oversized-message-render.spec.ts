import { expect, test, type Page } from '@playwright/test'

import type { AppState, ChatMessage } from '../shared/schema.ts'
import { installMockElectronBridge } from './electron-bridge.ts'
import { createPlaywrightState } from './playwright-state.ts'
import { appUrl } from './playwright-app-url.ts'

// 2026-12-04 现场（Known Pitfall #536）：中转站把整页 Cloudflare 拦截网页当报错返回，
// 1.3MB、单行最长 47.8 万字符的压缩 JS 进了卡片消息，窗口反复卡死。这里在真实页面里验证：
// 旧存档里已经躺着这种消息时，页面照样秒开、正文不撑破卡片。
const at = (index: number) => new Date(Date.UTC(2026, 11, 4, 8, 20, index)).toISOString()

const minifiedChunk =
  'function r(o){var n=t[o];if(void 0!==n)return n.exports;var a=t[o]={id:o,loaded:!1,exports:{}};'
  + 'return e[o].call(a.exports,a,a.exports,r),a.loaded=!0,a.exports}r.m=e,r.c=t,www.example.com,'

const challengePage = [
  '<!DOCTYPE html><html lang="en"><head>',
  '    <meta name="ray-id" content="a649664d1ef6043d">',
  '  <meta charset="utf-8"><title>请稍候... - Cloudflare</title>',
  `</script><script defer="">(()=>{"use strict";var e=[{},t={};${minifiedChunk.repeat(1_600)}`,
  '</script></body></html>',
].join('\n')

const createMessages = (): ChatMessage[] => [
  { id: 'm-user', role: 'user', content: '给我几个能在概念上提升这个游戏的视觉效果的参考图', createdAt: at(0) },
  { id: 'm-huge', role: 'system', content: challengePage, createdAt: at(1) },
  {
    id: 'm-summary',
    role: 'system',
    content:
      '上游返回的是一个网页，不是 API 响应（页面标题：请稍候... - Cloudflare）。'
      + '通常是中转站或它的防护页拦截了这次请求。这个 1,306,758 字符的网页没有保留。',
    createdAt: at(2),
  },
]

const createState = (theme: 'dark' | 'light'): AppState => createPlaywrightState({
  version: 1,
  settings: {
    language: 'zh-CN',
    theme,
    activeTopTab: 'ambience',
    fontScale: 1,
    lineHeightScale: 1,
  },
  updatedAt: new Date('2026-12-04T08:30:00.000Z').toISOString(),
  columns: [
    {
      id: 'col-1',
      title: 'bobing',
      provider: 'gemini',
      workspacePath: 'oversized-fixture-workspace',
      model: 'gemini-4-neon',
      cards: [
        {
          id: 'card-1',
          title: '视觉参考图',
          status: 'idle',
          size: 560,
          provider: 'gemini',
          model: 'gemini-4-neon',
          reasoningEffort: 'medium',
          draft: '',
          messages: createMessages(),
        },
      ],
    },
  ],
})

const installMockApis = async (page: Page, theme: 'dark' | 'light') => {
  await installMockElectronBridge(page)
  const state = createState(theme)
  await page.route('**/api/state', (route) => route.fulfill({ json: state }))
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
}

for (const theme of ['dark', 'light'] as const) {
  test(`a card holding a megabyte-scale error page still opens instantly in ${theme} theme`, async ({ page }, testInfo) => {
    await installMockApis(page, theme)
    await page.goto(appUrl)

    const list = page.locator('.pane-tab-panel.is-active .message-list').first()
    // 修复前这一步等不到：渲染那条消息要一百多秒，页面整个不响应。
    await expect(list.getByText(/此行过长，已省略 [\d,]+ 个字符/)).toBeVisible({ timeout: 15_000 })
    await expect(list.getByText('这个 1,306,758 字符的网页没有保留')).toBeVisible()

    // 压缩 JS 没有空格：截断后的 2000 字符必须在卡片里折行，不能把正文撑出横向滚动条。
    const overflow = await list.evaluate((node) => node.scrollWidth - node.clientWidth)
    expect(overflow).toBeLessThanOrEqual(1)

    await list.evaluate((node) => {
      node.scrollTop = 0
    })
    await page.screenshot({ path: testInfo.outputPath(`oversized-message-${theme}.png`) })
  })
}

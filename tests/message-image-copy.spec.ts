import { expect, test, type Page } from '@playwright/test'

import { DEFAULT_CODEX_MODEL } from '../shared/models.ts'
import { installMockElectronBridge } from './electron-bridge.ts'
import { createPlaywrightState } from './playwright-state.ts'
import { appUrl } from './playwright-app-url.ts'

// 1x1 红色 PNG
const redPixel =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg=='

const installChatWithImage = async (
  page: Page,
  content = `截图如下：\n\n![红点](${redPixel})\n\n以上。`,
) => {
  await installMockElectronBridge(page)

  const state = createPlaywrightState({
    version: 1 as const,
    settings: {
      language: 'zh-CN',
      theme: 'dark',
      fontScale: 1,
      lineHeightScale: 1,
      resilientProxyEnabled: true,
      requestModels: { codex: DEFAULT_CODEX_MODEL, claude: 'claude-opus-4-7' },
      modelReasoningEfforts: { codex: {}, claude: {} },
      providerProfiles: {
        codex: { activeProfileId: '', profiles: [] },
        claude: { activeProfileId: '', profiles: [] },
      },
    },
    updatedAt: new Date().toISOString(),
    columns: [
      {
        id: 'column-chat',
        title: 'Chat Workspace',
        provider: 'codex',
        workspacePath: 'd:\\Git\\demo-workspace',
        model: DEFAULT_CODEX_MODEL,
        cards: [
          {
            id: 'chat-card',
            title: 'Chat',
            provider: 'codex',
            model: DEFAULT_CODEX_MODEL,
            status: 'idle',
            messages: [
              {
                id: 'assistant-1',
                role: 'assistant',
                content,
                createdAt: new Date().toISOString(),
              },
            ],
            draft: '',
            size: 440,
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
    await route.fulfill({ json: state })
  })
  await page.route('**/api/state/snapshot', (route) => route.fulfill({ status: 204 }))
  await page.route('**/api/providers', (route) =>
    route.fulfill({
      json: [
        { provider: 'codex', available: true, command: 'codex' },
        { provider: 'claude', available: true, command: 'claude' },
      ],
    }),
  )
  await page.route('**/api/setup/status', (route) =>
    route.fulfill({ json: { state: 'idle', logs: [] } }),
  )
  await page.route('**/api/slash-commands', (route) => route.fulfill({ json: [] }))
}

test('right-clicking an image in an assistant reply copies it to the clipboard as PNG', async ({
  page,
  context,
}) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write'])
  await page.setViewportSize({ width: 1280, height: 820 })
  await installChatWithImage(page)
  await page.goto(appUrl)

  const image = page.locator('.message-list img').first()
  await expect(image).toBeVisible()
  await image.click({ button: 'right' })

  const menu = page.locator('.file-path-context-menu')
  await expect(menu.getByRole('menuitem')).toHaveText(['复制图片'])
  await page.screenshot({ path: 'test-results/message-image-copy-menu.png' })

  await menu.getByRole('menuitem', { name: '复制图片' }).click()
  await expect(menu).toHaveCount(0)

  await expect
    .poll(() =>
      page.evaluate(async () => {
        const items = await navigator.clipboard.read()
        return items[0]?.types ?? []
      }),
    )
    .toContain('image/png')
})

// 灯箱挂在 body 上，但 React 合成事件沿组件树冒泡：图被包在链接里时，
// 灯箱里每次点击（关闭/缩放/空白处）都会冒到外层 <a> 的 onClick，再弹一次外部浏览器。
test('clicks inside the lightbox of a linked image do not trigger the outer link', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 820 })
  await installChatWithImage(page, `看图：\n\n[![红点](${redPixel})](https://example.com/target)\n`)
  await page.addInitScript(() => {
    const opened: string[] = []
    ;(window as unknown as { __openedLinks: string[] }).__openedLinks = opened
    const api = (window as unknown as { electronAPI?: Record<string, unknown> }).electronAPI
    if (api) api.openExternalLink = async (href: string) => { opened.push(href) }
  })
  await page.goto(appUrl)

  const image = page.locator('.message-list img.message-zoomable-image').first()
  await expect(image).toBeVisible()
  await image.click()

  const dialog = page.locator('.image-lightbox')
  await expect(dialog).toBeVisible()
  await dialog.locator('.image-lightbox-percent').click()
  await dialog.locator('.image-lightbox-close').click()
  await expect(dialog).toHaveCount(0)

  const opened = await page.evaluate(() => (window as unknown as { __openedLinks: string[] }).__openedLinks)
  expect(opened).toEqual([])
})

// 2026-12-01：GIF 在屏幕上就播放原图；滚出视口换首帧定格（blob: 海报），滚回来接着播。
const twoFrameGif = 'data:image/gif;base64,R0lGODlhoABaAIEAANw8PAAAAAAAAAAAACH/C05FVFNDQVBFMi4wAwEAAAAh+QQAFAAAACwAAAAAoABaAAAIwgABCBxIsKDBgwgTKlzIsKHDhxAjSpxIsaLFixgzatzIsaPHjyBDihxJsqTJkyhTqlzJsqXLlzBjypxJs6bNmzhz6tzJs6fPn0CDCh1KtKjRo0iTKl3KtKnTp1CjSp1KtarVq1izat3KtavXr2DDih1LtqzZs2jTql3Ltq3bt3Djyp1Lt67du3jz6t3Lt6/fv4ADCx5MuLDhw4gTK17MuLHjx5AjS55MubLly5gza97MubPnz6BDix5NurTp06hTjwwIACH5BAEUAAEALAAAAACgAFoAgTyg3AAAAAAAAAAAAAjCAAEIHEiwoMGDCBMqXMiwocOHECNKnEixosWLGDNq3Mixo8ePIEOKHEmypMmTKFOqXMmypcuXMGPKnEmzps2bOHPq3Mmzp8+fQIMKHUq0qNGjSJMqXcq0qdOnUKNKnUq1qtWrWLNq3cq1q9evYMOKHUu2rNmzaNOqXcu2rdu3cOPKnUu3rt27ePPq3cu3r9+/gAMLHky4sOHDiBMrXsy4sePHkCNLnky5suXLmDNr3sy5s+fPoEOLHk26tOnTqFOPDAgAOw=='

for (const [mime, data, expected] of [
  ['application/octet-stream', twoFrameGif, 'text/html'],
  ['image/gif', redPixel, 'image/png'],
] as const) {
  test(`browser copies by image signature despite Content-Type ${mime}`, async ({ page, context }) => {
    await context.grantPermissions(['clipboard-read', 'clipboard-write'])
    await installChatWithImage(page, `![image](${appUrl}/copy-source.gif)`)
    await page.route('**/copy-source.gif', route => route.fulfill({
      contentType: mime,
      body: Buffer.from(data.split(',')[1], 'base64'),
    }))
    await page.goto(appUrl)
    await page.evaluate(() => navigator.clipboard.writeText('reset'))
    await page.locator('.message-list img.message-zoomable-image').first().click({ button: 'right' })
    await page.locator('.file-path-context-menu [role="menuitem"]').click()
    await expect.poll(() => page.evaluate(async () => {
      const [item] = await navigator.clipboard.read()
      return item?.types.includes('text/html') ? (await item.getType('text/html')).text() : item?.types.join()
    })).toContain(expected === 'text/html' ? twoFrameGif : expected)
  })
}

test('GIF copy retains both frames in rich text and both desktop actions request the original', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write'])
  await installChatWithImage(page, `![动画](${twoFrameGif})`)
  await page.goto(appUrl)
  const image = page.locator('.message-list img.message-zoomable-image').first()
  const copyFromMenu = async () => {
    await image.click({ button: 'right' })
    await page.locator('.file-path-context-menu [role="menuitem"]').click()
  }
  await copyFromMenu()
  await expect.poll(() => page.evaluate(async () => {
    const [item] = await navigator.clipboard.read()
    return item?.types.includes('text/html') ? (await item.getType('text/html')).text() : item?.types
  })).toContain(twoFrameGif)

  await page.evaluate(() => {
    Object.assign(window.electronAPI!, {
      prepareImageCopy: async ({ src }: { src: string }) => {
        document.body.dataset.copied = src
        return { copied: true }
      },
    })
  })
  await copyFromMenu()
  await expect(page.locator('body')).toHaveAttribute('data-copied', twoFrameGif)
  await page.evaluate(() => { delete document.body.dataset.copied })
  await image.click()
  await page.locator('.image-lightbox-copy').click()
  await expect(page.locator('body')).toHaveAttribute('data-copied', twoFrameGif)
  await expect(page.locator('.image-lightbox-copy')).toContainText('已复制')
})

test('chat gifs animate while on screen and freeze to a still poster once scrolled away', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 820 })
  const filler = Array.from({ length: 80 }, (_, i) => `第 ${i + 1} 行说明文字。`).join('\n\n')
  await installChatWithImage(page, `动图一：\n\n![一](${twoFrameGif})\n\n${filler}\n\n动图二：\n\n![二](${twoFrameGif})\n`)
  await page.goto(appUrl)

  const images = page.locator('.message-list img.message-zoomable-image')
  await expect(images).toHaveCount(2)
  const first = images.first()
  const last = images.last()

  await last.scrollIntoViewIfNeeded()
  await expect(last).toHaveAttribute('src', /^data:image\/gif/)
  await expect(first).toHaveAttribute('src', /^blob:/)
  await page.screenshot({ path: 'test-results/gif-playback-visible.png' })

  await first.scrollIntoViewIfNeeded()
  await expect(first).toHaveAttribute('src', /^data:image\/gif/)
  await expect(last).toHaveAttribute('src', /^blob:/)
  // 看图器仍拿原图
  await expect(last).toHaveAttribute('data-lightbox-src', /^data:image\/gif/)
})

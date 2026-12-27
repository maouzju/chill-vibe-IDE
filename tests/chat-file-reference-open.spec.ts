import { expect, test, type Page } from '@playwright/test'

import { DEFAULT_CODEX_MODEL } from '../shared/models.ts'
import { installMockElectronBridge } from './electron-bridge.ts'
import { createPlaywrightState } from './playwright-state.ts'
import { appUrl } from './playwright-app-url.ts'

const fileContent = Array.from({ length: 40 }, (_, index) => `const line${index + 1} = ${index + 1}`).join('\n')

const installChatWithFileReference = async (
  page: Page,
  theme: 'dark' | 'light' = 'dark',
  options: { fileMissing?: boolean; toolFilePath?: string; generatedImages?: boolean } = {},
) => {
  await installMockElectronBridge(page)

  let state = createPlaywrightState({
    version: 1 as const,
    settings: {
      language: options.generatedImages ? 'zh-CN' : 'en',
      theme,
      fontScale: 1,
      lineHeightScale: 1,
      resilientProxyEnabled: true,
      requestModels: {
        codex: DEFAULT_CODEX_MODEL,
        claude: 'claude-opus-4-7',
      },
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
                id: 'tool-1',
                role: 'assistant',
                content: '',
                createdAt: new Date().toISOString(),
                meta: {
                  kind: 'tool',
                  structuredData: JSON.stringify({
                    itemId: 'tool-item-1',
                    toolName: 'Read',
                    summary: `Read ${options.toolFilePath ?? 'src/sample.ts'}`,
                    toolInput: { file_path: options.toolFilePath ?? 'src/sample.ts', offset: '20', limit: '10' },
                  }),
                },
              },
              {
                id: 'assistant-1',
                role: 'assistant',
                content: options.generatedImages
                  ? '[已生成图片](<C:/Users/Test User/.codex/generated_images/s/draft (1).png>)'
                  : '真正的耗时在 `src/sample.ts:12` 里，另见 `writeFileSync` 的调用。',
                createdAt: new Date().toISOString(),
              },
              {
                id: 'assistant-2',
                role: 'assistant',
                content: options.generatedImages
                  ? '[已生成图片](C:/Users/demo/attachments/codex-image-final.png)'
                  : '网页查阅器已生成：[trash/card-viewer.html](trash/card-viewer.html#icons)，产物都在 [导出目录](trash/feishu-card-export) 下。',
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

  await page.route('**/api/files/read', async (route) => {
    if (options.fileMissing) {
      await route.fulfill({
        status: 400,
        json: { message: "ENOENT: no such file or directory, open 'd:\\Git\\demo-workspace\\src\\sample.ts'" },
      })
      return
    }

    await route.fulfill({
      json: { content: fileContent, language: 'typescript', revision: 'rev-1', size: fileContent.length },
    })
  })

  await page.route('**/api/files/write', async (route) => {
    await route.fulfill({ json: { revision: 'rev-2' } })
  })

  await page.route('**/api/git/file-line-diff', async (route) => {
    await route.fulfill({
      json: { isRepository: false, tracked: false, added: [], modified: [], removed: [] },
    })
  })

  await page.route('**/api/git/head-file', async (route) => {
    await route.fulfill({ json: { isRepository: false, headContent: null } })
  })

  await page.route('**/api/files/nearest-tsconfig', async (route) => {
    await route.fulfill({ json: { compilerOptions: null } })
  })
}

for (const theme of ['dark', 'light'] as const) {
  test(`generated image messages only open the requested preview in ${theme}`, async ({ page }) => {
    await page.setViewportSize({ width: theme === 'dark' ? 640 : 1280, height: 780 })
    await installChatWithFileReference(page, theme, { generatedImages: true })
    await page.goto(appUrl)
    const links = page.getByRole('link', { name: '已生成图片' })
    await expect(links).toHaveCount(2)
    await expect(page.locator('.message-content img')).toHaveCount(0)
    const dialog = page.locator('.image-lightbox')
    for (const [index, filename] of ['draft (1).png', 'codex-image-final.png'].entries()) {
      if (index === 0) {
        await links.first().focus()
        await page.keyboard.press('Enter')
      } else {
        await links.nth(index).click()
      }
      await expect(dialog).toBeVisible()
      const src = await dialog.locator('img').getAttribute('src')
      expect(new URL(src!).searchParams.get('src')).toContain(filename)
      await dialog.locator('.image-lightbox-close').click()
      await expect(dialog).toBeHidden()
    }
    await expect(page.locator('.pane-tab')).toHaveCount(1)
  })
}

test('right-clicking a file path in an assistant reply opens the built-in editor at that line', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 820 })
  await installChatWithFileReference(page)
  await page.goto(appUrl)

  // 2026-12-08 ADE 口径：正文文件引用左键不直接开编辑器 tab；
  // 2026-12-09 起左键 / 右键都弹同一个菜单，要打开得在菜单里点「打开文件」。
  const reference = page.locator('.message-content code[data-open-file-path="src/sample.ts"]')
  await expect(reference).toHaveCount(1)
  await expect(reference).toHaveAttribute('data-open-file-line', '12')
  await expect(reference).toHaveCSS('cursor', 'pointer')

  const menu = page.locator('.file-path-context-menu')
  await reference.click()
  await expect(menu).toBeVisible()
  await expect(page.locator('.text-editor-card')).toHaveCount(0)
  await page.keyboard.press('Escape')
  await expect(menu).toHaveCount(0)

  await reference.click({ button: 'right' })
  await expect(menu).toBeVisible()
  await menu.locator('button', { hasText: 'Open File' }).click()

  const editorCard = page.locator('.text-editor-card').first()
  await expect(editorCard).toBeVisible()
  // Full-suite browser pressure can leave Monaco visible before its cursor position arrives.
  // Wait for the real line signal instead of treating the transient empty status item as failure.
  await expect(editorCard.locator('.text-editor-statusbar-item').first()).toHaveText('12:1', {
    timeout: 15_000,
  })
})

test('clicking an image path or image link in an assistant reply opens the lightbox instead of a new tab', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 820 })
  await installMockElectronBridge(page)

  let state = createPlaywrightState({
    version: 1 as const,
    settings: {
      language: 'zh-CN',
      theme: 'dark',
      fontScale: 1,
      lineHeightScale: 1,
      resilientProxyEnabled: true,
      requestModels: {
        codex: DEFAULT_CODEX_MODEL,
        claude: 'claude-opus-4-7',
      },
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
                id: 'assistant-image-refs',
                role: 'assistant',
                content:
                  '- 横版设置：`tools/out/settings.png`\n- 竖版设置：[tools/out/settings-pt.png](tools/out/settings-pt.png)\n- 竖版图鉴：`tools/out/codex-pt.png`',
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
    state = createPlaywrightState(JSON.parse(route.request().postData() ?? '{}'))
    await route.fulfill({ json: state })
  })
  await page.route('**/api/state/snapshot', async (route) => {
    state = createPlaywrightState(JSON.parse(route.request().postData() ?? '{}'))
    await route.fulfill({ status: 204 })
  })
  await page.route('**/api/providers', async (route) => {
    await route.fulfill({ json: [{ provider: 'codex', available: true, command: 'codex' }] })
  })
  await page.route('**/api/setup/status', async (route) => {
    await route.fulfill({ json: { state: 'idle', logs: [] } })
  })
  await page.route('**/api/slash-commands', async (route) => {
    await route.fulfill({ json: [] })
  })

  await page.goto(appUrl)

  const inlineImageRef = page.locator('.message-file-reference button', {
    hasText: 'tools/out/settings.png',
  })
  await expect(inlineImageRef).toBeVisible()
  await inlineImageRef.click()

  const dialog = page.locator('.image-lightbox')
  await expect(dialog).toBeVisible()
  await expect(dialog.locator('.image-lightbox-counter')).toHaveText('1 / 3')
  await expect(dialog.locator('.image-lightbox-name')).toHaveText('tools/out/settings.png')
  // Must NOT have opened a new ImageEditor tab in the pane.
  await expect(page.locator('.pane-tab')).toHaveCount(1)
  await expect(page.locator('.image-editor-card')).toHaveCount(0)

  // ArrowRight switches to the markdown link image in the same message.
  await page.keyboard.press('ArrowRight')
  await expect(dialog.locator('.image-lightbox-counter')).toHaveText('2 / 3')
  await expect(dialog.locator('.image-lightbox-name')).toHaveText('tools/out/settings-pt.png')

  await dialog.locator('.image-lightbox-close').click()
  await expect(dialog).toBeHidden()

  // Clicking the markdown link directly opens at index 2 / 3 without creating a new tab.
  const markdownImageLink = page.locator('.message-content a', {
    hasText: 'tools/out/settings-pt.png',
  })
  await markdownImageLink.click()
  await expect(dialog).toBeVisible()
  await expect(dialog.locator('.image-lightbox-counter')).toHaveText('2 / 3')
  await expect(page.locator('.pane-tab')).toHaveCount(1)
  await expect(page.locator('.image-editor-card')).toHaveCount(0)
})

// Tool activities are folded into a collapsed StructuredToolGroupCard, so the
// real path is: expand the group -> expand the tool card -> right-click the row.
test('the file path a tool card reports is openable at the line the agent read', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 820 })
  await installChatWithFileReference(page)
  await page.goto(appUrl)

  const group = page.locator('.message-list .structured-command-group').first()
  await group.locator('.structured-group-summary-row').click()

  const toolCard = group.locator('.structured-tool-card').first()
  await toolCard.locator('.structured-command-inline-row').click()

  const toolFileRow = toolCard.locator('.structured-tool-detail-value[data-open-file-path="src/sample.ts"]')
  await expect(toolFileRow).toHaveAttribute('data-open-file-line', '20')

  await toolFileRow.click({ button: 'right' })
  const menu = page.locator('.file-path-context-menu')
  await expect(menu).toBeVisible()
  await menu.locator('button', { hasText: 'Open File' }).click()

  const editorCard = page.locator('.text-editor-card').first()
  await expect(editorCard).toBeVisible()
  await expect(editorCard.locator('.text-editor-statusbar-item').first()).toHaveText('20:1')
})

// 症状（2026-12-01）：Markdown 里的 PNG 链接点开是灯箱，工具卡里同一张 PNG 却新开看图 tab。
test('an image path a tool card reports opens the lightbox instead of a new tab', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 820 })
  await installChatWithFileReference(page, 'dark', { toolFilePath: 'tools/out/settings.png' })
  await page.goto(appUrl)

  const group = page.locator('.message-list .structured-command-group').first()
  await group.locator('.structured-group-summary-row').click()
  const toolCard = group.locator('.structured-tool-card').first()
  await toolCard.locator('.structured-command-inline-row').click()

  await toolCard.locator('.structured-tool-detail-value button').click()

  const dialog = page.locator('.image-lightbox')
  await expect(dialog).toBeVisible()
  await expect(dialog.locator('.image-lightbox-name')).toHaveText('tools/out/settings.png')
  await expect(page.locator('.pane-tab')).toHaveCount(1)
  await expect(page.locator('.image-editor-card')).toHaveCount(0)
})

test('alt-click no longer has an inline file reference to act on', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 820 })
  await installChatWithFileReference(page)
  await page.goto(appUrl)

  // 文本文件引用是普通行内代码，没有按钮可点；Alt 键不会开编辑器 tab，也不弹菜单。
  await expect(page.locator('.message-content code[data-open-file-path="src/sample.ts"]')).toHaveCount(1)
  await page.locator('.message-content code[data-open-file-path="src/sample.ts"]').click({ modifiers: ['Alt'] })
  await expect(page.locator('.text-editor-card')).toHaveCount(0)
  await expect(page.locator('.file-path-context-menu')).toHaveCount(0)
})

test('right-clicking a markdown file link offers showing its location', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 820 })
  await installChatWithFileReference(page)
  await page.goto(appUrl)

  const link = page.locator('.message-content a', { hasText: 'trash/card-viewer.html' })
  await expect(link).toHaveAttribute('data-open-file-path', 'trash/card-viewer.html')
  await link.click({ button: 'right' })

  const menu = page.locator('.file-path-context-menu')
  await expect(menu).toBeVisible()
  await expect(menu.locator('button')).toHaveText([
    'Open with Default App',
    'Open File',
    'Show File Location',
    'Copy Path',
  ])
  await expect(menu).toHaveScreenshot('file-path-menu-default-app.png', {
    animations: 'disabled',
    maxDiffPixels: 100,
  })
})

for (const theme of ['light', 'dark'] as const) {
  test(`activates a local HTML link with its anchor in ${theme} theme`, async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 820 })
    await installChatWithFileReference(page, theme)
    await page.goto(appUrl)
    const opened: unknown[][] = []
    await page.exposeFunction('recordLocalLink', (...args: unknown[]) => { opened.push(args) })
    await page.evaluate(() => {
      const recorder = window as Window & {
        recordLocalLink?: (...args: unknown[]) => Promise<void>
      }
      window.electronAPI!.openMessageLocalLink = async (...args) => recorder.recordLocalLink?.(...args)
    })

    const link = page.getByRole('link', { name: 'trash/card-viewer.html' })
    const href = 'trash/card-viewer.html#icons'
    const workspace = 'd:\\Git\\demo-workspace'
    await link.click()
    await link.focus()
    await page.keyboard.press('Enter')
    await link.click({ button: 'middle' })
    await link.click({ modifiers: ['Alt'] })
    await expect.poll(() => opened).toEqual([
      [href, workspace, true],
      [href, workspace, true],
      [href, workspace, true],
      ['trash/card-viewer.html', workspace, undefined],
    ])
    await expect(page.locator('.text-editor-card, .file-path-context-menu')).toHaveCount(0)

    await page.evaluate(() => {
      window.electronAPI!.openMessageLocalLink = async () => { throw new Error('ENOENT') }
    })
    const [message] = await Promise.all([
      page.waitForEvent('dialog').then(async (dialog) => {
        const message = dialog.message()
        await dialog.accept()
        return message
      }),
      link.click(),
    ])
    expect(message).toContain('The file or folder no longer exists')
  })
}

// A link pointing at a directory has no editor route, and it used to fall out of
// the menu entirely — which removed the only action it could ever support.
test('right-clicking a directory link still offers showing its location', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 820 })
  await installChatWithFileReference(page)
  await page.goto(appUrl)

  const link = page.locator('.message-content a', { hasText: '导出目录' })
  await expect(link).toHaveAttribute('data-open-file-reveal-only', 'true')
  await link.click({ button: 'right' })

  const menu = page.locator('.file-path-context-menu')
  await expect(menu).toBeVisible()
  await expect(menu.locator('button')).toHaveText(['Show File Location', 'Copy Path'])
})

test('a path the model invented says so instead of dumping a raw ENOENT', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 820 })
  await installChatWithFileReference(page, 'dark', { fileMissing: true })
  await page.goto(appUrl)

  const reference = page.locator('.message-content code[data-open-file-path="src/sample.ts"]')
  await expect(reference).toHaveCount(1)
  await reference.click({ button: 'right' })
  await page.locator('.file-path-context-menu').locator('button', { hasText: 'Open File' }).click()

  const editorCard = page.locator('.text-editor-card').first()
  await expect(editorCard).toContainText('This file does not exist in the workspace.')
  await expect(editorCard).not.toContainText('ENOENT')
})

test('inline code that is not a path stays unclickable', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 820 })
  await installChatWithFileReference(page)
  await page.goto(appUrl)

  // 文件引用现在是普通行内代码，本身没有按钮；非路径的行内代码更不能变成点击目标。
  await expect(page.locator('.message-content code[data-open-file-path="src/sample.ts"]')).toHaveCount(1)
  await expect(page.locator('.message-content code button')).toHaveCount(0)
  await expect(page.locator('.message-content code', { hasText: 'writeFileSync' })).toHaveCount(1)
})

// Tool cards inside a collapsed group render outside .message-content. File rows
// are plain detail text now (2026-12-08 ADE 口径), so only the rest state is
// snapshotted — there is no clickable/hover affordance left to capture.
for (const theme of ['dark', 'light'] as const) {
  test(`a tool card file row matches the surrounding detail text in ${theme} theme`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 820 })
    await installChatWithFileReference(page, theme)
    await page.goto(appUrl)

    const group = page.locator('.message-list .structured-command-group').first()
    await group.locator('.structured-group-summary-row').click()

    const toolCard = group.locator('.structured-tool-card').first()
    await toolCard.locator('.structured-command-inline-row').click()

    const details = toolCard.locator('.structured-tool-details')
    await expect(details).toBeVisible()
    await expect(details).toHaveScreenshot(`tool-card-file-rest-${theme}.png`, {
      animations: 'disabled',
      caret: 'hide',
      maxDiffPixels: 200,
    })
  })
}

for (const theme of ['dark', 'light'] as const) {
  test(`file references stay plain text instead of clickable chrome in ${theme} theme`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 820 })
    await installChatWithFileReference(page, theme)
    await page.goto(appUrl)

    const bubble = page
      .locator('.message-list .message-content')
      .filter({ hasText: '真正的耗时' })
      .first()
    await expect(bubble).toBeVisible()
    await expect(bubble).toHaveScreenshot(`chat-file-reference-rest-${theme}.png`, {
      animations: 'disabled',
      caret: 'hide',
      maxDiffPixels: 200,
    })
  })
}

import { expect, test, type Page } from '@playwright/test'

import { installMockElectronBridge } from './electron-bridge.ts'
import { createPlaywrightState } from './playwright-state.ts'
import { appUrl } from './playwright-app-url.ts'

type ThemeName = 'dark' | 'light'

const createCardState = (id: string, title: string) => ({
  id,
  title,
  status: 'idle' as const,
  size: 560,
  provider: 'codex' as const,
  model: 'gpt-5.5',
  reasoningEffort: 'medium',
  draft: '',
  messages: [],
})

const createState = (theme: ThemeName) =>
  createPlaywrightState({
    version: 1 as const,
    settings: {
      language: 'zh-CN',
      theme,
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
    updatedAt: new Date().toISOString(),
    columns: [
      {
        id: 'col-1',
        title: 'Header Hit Targets',
        provider: 'codex' as const,
        workspacePath: 'd:\\Git\\chill-vibe',
        model: 'gpt-5.5',
        cards: [
          createCardState('card-1', 'Feature Chat'),
          createCardState('card-2', 'Review'),
        ],
      },
    ],
  })

const createOverflowingTabState = (theme: ThemeName) =>
  createPlaywrightState({
    version: 1 as const,
    settings: {
      language: 'zh-CN',
      theme,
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
    updatedAt: new Date().toISOString(),
    columns: [
      {
        id: 'col-1',
        title: 'Overflow Tabs',
        provider: 'codex' as const,
        workspacePath: 'd:\\Git\\chill-vibe',
        model: 'gpt-5.5',
        width: 260,
        cards: [
          createCardState('card-1', 'Feature Chat'),
          createCardState('card-2', 'Review and polish'),
          createCardState('card-3', 'Release notes'),
          createCardState('card-4', 'Follow-up fixes'),
          createCardState('card-5', 'Regression sweep'),
          createCardState('card-6', 'Regression evidence checklist'),
          createCardState('card-7', 'Release verification follow-up'),
        ],
      },
    ],
  })

const createToolLauncherState = (theme: ThemeName) => {
  const state = createState(theme)
  state.settings.experimentalMusicEnabled = true
  state.settings.experimentalWhiteNoiseEnabled = true
  state.settings.experimentalWeatherEnabled = true
  // 看板自 v0.20.2 起默认关闭（实验性）。这个 helper 的意图是"所有工具入口全开时的
  // 最坏排版"，所以显式打开它，而不是把断言从 7 改成 6 —— 少一个入口就测不到原来
  // 的换行/溢出边界。
  state.settings.automationBoardCardEnabled = true
  return state
}

const installMockApis = async (
  page: Page,
  theme: ThemeName,
  options?: { state?: ReturnType<typeof createPlaywrightState> },
) => {
  await installMockElectronBridge(page)

  let state = options?.state ?? createState(theme)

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
    await route.fulfill({
      json: {
        state: 'idle',
        logs: [],
      },
    })
  })

  await page.route('**/api/git/status**', async (route) => {
    const workspacePath =
      new URL(route.request().url()).searchParams.get('workspacePath') ?? 'd:\\Git\\chill-vibe'
    await route.fulfill({
      json: {
        workspacePath,
        isRepository: true,
        repoRoot: workspacePath,
        branch: 'main',
        ahead: 0,
        behind: 0,
        hasConflicts: false,
        clean: true,
        summary: {
          staged: 0,
          unstaged: 0,
          untracked: 0,
          conflicted: 0,
        },
        changes: [],
        description: '',
      },
    })
  })

  await page.route('**/api/slash-commands', async (route) => {
    await route.fulfill({ json: [] })
  })

}

for (const theme of ['dark', 'light'] as const) {
  test(`clicking a pane tab activates it while the content header stays title-free in ${theme} theme`, async ({ page }) => {
    await installMockApis(page, theme)
    await page.goto(appUrl)

    const featureTab = page.locator('.pane-tab', { hasText: 'Feature Chat' })
    const reviewTab = page.locator('.pane-tab', { hasText: 'Review' })
    const duplicatedTitles = page.locator('.pane-content .card-title')
    const activePanePanel = page.locator('.pane-view').first().locator('.pane-content > .pane-tab-panel.is-active')

    await expect(featureTab).toHaveClass(/is-active/)
    await expect(reviewTab).not.toHaveClass(/is-active/)
    await expect(duplicatedTitles).toHaveCount(0)

    await reviewTab.click()

    await expect(reviewTab).toHaveClass(/is-active/)
    await expect(featureTab).not.toHaveClass(/is-active/)
    await expect(duplicatedTitles).toHaveCount(0)
    await expect(page.locator('.pane-content .card-header .model-select-shell')).toHaveCount(0)
    await expect(activePanePanel.locator('.composer-input-row .model-select-shell')).toBeVisible()
  })

  test(`clicking a pane tab close button closes only that tab in ${theme} theme`, async ({ page }) => {
    await installMockApis(page, theme)
    await page.goto(appUrl)

    const featureTab = page.locator('.pane-tab', { hasText: 'Feature Chat' })
    const reviewTab = page.locator('.pane-tab', { hasText: 'Review' })
    const featureClose = featureTab.locator('.pane-tab-close')

    await expect(page.locator('.pane-tab')).toHaveCount(2)
    await expect(featureTab).toHaveClass(/is-active/)
    await expect(featureClose).toBeVisible()

    await featureClose.click()

    await expect(featureTab).toHaveCount(0)
    await expect(page.locator('.pane-tab')).toHaveCount(1)
    await expect(reviewTab).toHaveClass(/is-active/)
    await expect(page.locator('.pane-content .card-title')).toHaveCount(0)
  })

  test(`clicking a pane tab lets the user type immediately in ${theme} theme`, async ({ page }) => {
    await installMockApis(page, theme)
    await page.goto(appUrl)

    const reviewTab = page.locator('.pane-tab', { hasText: 'Review' })
    const composer = page
      .locator('.pane-view')
      .first()
      .locator('.pane-content > .pane-tab-panel.is-active .composer textarea')
    await expect(composer).not.toBeFocused()

    await reviewTab.click()

    await expect(reviewTab).toHaveClass(/is-active/)
    await expect(composer).toBeFocused()

    await page.keyboard.type('hello after tab switch')
    await expect(composer).toHaveValue('hello after tab switch')
  })

  test(`composer clicks recover focus when a stray non-modal layer sits above it in ${theme} theme`, async ({ page }) => {
    await installMockApis(page, theme)
    await page.goto(appUrl)

    const composer = page
      .locator('.pane-view')
      .first()
      .locator('.pane-content > .pane-tab-panel.is-active .composer textarea')

    await expect(composer).toBeVisible()

    const composerBox = await composer.boundingBox()
    if (!composerBox) {
      throw new Error('Expected the composer textarea to have measurable geometry')
    }

    await page.evaluate((box) => {
      const blocker = document.createElement('div')
      blocker.className = 'focus-rescue-fixture-layer'
      blocker.style.position = 'fixed'
      blocker.style.left = `${box.x - 4}px`
      blocker.style.top = `${box.y - 4}px`
      blocker.style.width = `${box.width + 8}px`
      blocker.style.height = `${box.height + 8}px`
      blocker.style.zIndex = '999'
      blocker.style.background = 'transparent'
      document.body.appendChild(blocker)
    }, composerBox)

    await page.mouse.click(composerBox.x + composerBox.width / 2, composerBox.y + composerBox.height / 2)

    await expect(composer).toBeFocused()
    await page.keyboard.type('focus rescue works')
    await expect(composer).toHaveValue('focus rescue works')
  })

  test(`composer clicks recover focus when a stale invisible button sits above it in ${theme} theme`, async ({ page }) => {
    await installMockApis(page, theme)
    await page.goto(appUrl)

    const composer = page
      .locator('.pane-view')
      .first()
      .locator('.pane-content > .pane-tab-panel.is-active .composer textarea')

    await expect(composer).toBeVisible()

    const composerBox = await composer.boundingBox()
    if (!composerBox) {
      throw new Error('Expected the composer textarea to have measurable geometry')
    }

    await page.evaluate((box) => {
      const blocker = document.createElement('button')
      blocker.type = 'button'
      blocker.className = 'focus-rescue-fixture-stale-button'
      blocker.textContent = 'stale invisible control'
      blocker.style.position = 'fixed'
      blocker.style.left = `${box.x - 4}px`
      blocker.style.top = `${box.y - 4}px`
      blocker.style.width = `${box.width + 8}px`
      blocker.style.height = `${box.height + 8}px`
      blocker.style.zIndex = '999'
      blocker.style.opacity = '0'
      blocker.style.border = '0'
      blocker.style.padding = '0'
      document.body.appendChild(blocker)
    }, composerBox)

    await page.mouse.click(composerBox.x + composerBox.width / 2, composerBox.y + composerBox.height / 2)

    await expect(composer).toBeFocused()
    await page.keyboard.type('focus wins over stale button')
    await expect(composer).toHaveValue('focus wins over stale button')
  })

  test(`composer hover recovers when a stale transparent layer sits above it in ${theme} theme`, async ({ page }) => {
    await installMockApis(page, theme)
    await page.goto(appUrl)

    const composer = page
      .locator('.pane-view')
      .first()
      .locator('.pane-content > .pane-tab-panel.is-active .composer textarea')

    await expect(composer).toBeVisible()

    const composerBox = await composer.boundingBox()
    if (!composerBox) {
      throw new Error('Expected the composer textarea to have measurable geometry')
    }

    await page.evaluate((box) => {
      const blocker = document.createElement('div')
      blocker.className = 'focus-rescue-fixture-hover-layer'
      blocker.style.position = 'fixed'
      blocker.style.left = `${box.x - 4}px`
      blocker.style.top = `${box.y - 4}px`
      blocker.style.width = `${box.width + 8}px`
      blocker.style.height = `${box.height + 8}px`
      blocker.style.zIndex = '999'
      blocker.style.background = 'transparent'
      document.body.appendChild(blocker)
    }, composerBox)

    await page.mouse.move(composerBox.x + composerBox.width / 2, composerBox.y + composerBox.height / 2)

    await expect
      .poll(() => composer.evaluate((node) => node.matches(':hover')))
      .toBeTruthy()
  })

  test(`clicks on a native modal backdrop above the composer do not trigger window repair in ${theme} theme`, async ({ page }) => {
    await installMockApis(page, theme)
    await page.goto(appUrl)
    const composer = page.locator('.pane-tab-panel.is-active .composer textarea').first()
    await expect(composer).toBeVisible()
    const point = await composer.evaluate((node) => {
      const rect = node.getBoundingClientRect()
      const dialog = document.body.appendChild(document.createElement('dialog'))
      dialog.textContent = 'Project settings'
      dialog.showModal()
      const x = rect.left + rect.width / 2
      const y = rect.top + rect.height / 2
      if (document.elementFromPoint(x, y) !== dialog) throw new Error('Expected native backdrop')
      return { x, y }
    })
    await page.mouse.click(point.x, point.y)
    await page.mouse.click(point.x, point.y)
    await expect(page.locator('dialog')).toBeFocused()
    expect(await composer.evaluate((node) =>
      node.closest<HTMLElement>('.card-shell')?.dataset.hitTestRepairCount ?? '0')).toBe('0')
    await page.keyboard.press('Escape')
    await composer.click()
    await expect(composer).toBeFocused()
  })

  test(`composer focus rescue does not steal focus from a visible control above it in ${theme} theme`, async ({ page }) => {
    await installMockApis(page, theme)
    await page.goto(appUrl)

    const composer = page
      .locator('.pane-view')
      .first()
      .locator('.pane-content > .pane-tab-panel.is-active .composer textarea')

    await expect(composer).toBeVisible()

    const composerBox = await composer.boundingBox()
    if (!composerBox) {
      throw new Error('Expected the composer textarea to have measurable geometry')
    }

    await page.evaluate((box) => {
      const blocker = document.createElement('button')
      blocker.type = 'button'
      blocker.className = 'focus-rescue-fixture-stale-visible-button'
      blocker.textContent = 'stale visible control'
      blocker.style.position = 'fixed'
      blocker.style.left = `${box.x - 4}px`
      blocker.style.top = `${box.y - 4}px`
      blocker.style.width = `${box.width + 8}px`
      blocker.style.height = `${box.height + 8}px`
      blocker.style.zIndex = '999'
      blocker.style.opacity = '1'
      blocker.style.border = '0'
      blocker.style.padding = '0'
      blocker.style.background = 'transparent'
      document.body.appendChild(blocker)
    }, composerBox)

    const blocker = page.locator('.focus-rescue-fixture-stale-visible-button')
    await page.mouse.click(composerBox.x + composerBox.width / 2, composerBox.y + composerBox.height / 2)

    await expect(blocker).toBeFocused()
    await expect(composer).not.toBeFocused()
  })

  test(`composer repairs stale hit-test routing when hover events land on an unrelated opaque element in ${theme} theme`, async ({
    page,
  }) => {
    await installMockApis(page, theme)
    await page.goto(appUrl)

    const composer = page
      .locator('.pane-view')
      .first()
      .locator('.pane-content > .pane-tab-panel.is-active .composer textarea')

    await expect(composer).toBeVisible()

    const composerBox = await composer.boundingBox()
    if (!composerBox) {
      throw new Error('Expected the composer textarea to have measurable geometry')
    }

    // Simulate Chromium stale compositor hit-testing: the pointer is physically
    // over the textarea, but the event is routed to an unrelated opaque element
    // (here: the pane tab). Layout-wise nothing covers the textarea, so
    // elementFromPoint still reports the textarea as the truth.
    await page.evaluate((box) => {
      const staleTarget = document.querySelector('.pane-tab')
      if (!staleTarget) {
        throw new Error('Expected a pane tab to exist as the stale routing target')
      }
      staleTarget.dispatchEvent(
        new PointerEvent('pointermove', {
          bubbles: true,
          cancelable: true,
          clientX: box.x + box.width / 2,
          clientY: box.y + box.height / 2,
          buttons: 0,
        }),
      )
    }, composerBox)

    const cardShell = page
      .locator('.pane-view')
      .first()
      .locator('.pane-content > .pane-tab-panel.is-active .card-shell')

    await expect
      .poll(async () => cardShell.getAttribute('data-hit-test-repair-count'))
      .not.toBeNull()
  })

  test(`repeated misrouting after a panel-level rebuild escalates to a window-level hit-test rebuild in ${theme} theme`, async ({
    page,
  }) => {
    // 2026-09-08：所有输入框无法悬停聚焦、缩小窗口后自愈。卡级/面板级重建对
    // 窗口级陈旧 hit-test 无效；连续误路由必须①每次都留取证事件②在面板重建
    // 后仍误路由时请求主进程抖动窗口。这里断言的是渲染层发出的两类事件。
    await installMockApis(page, theme)
    await page.goto(appUrl)

    const composer = page
      .locator('.pane-view')
      .first()
      .locator('.pane-content > .pane-tab-panel.is-active .composer textarea')

    await expect(composer).toBeVisible()

    const composerBox = await composer.boundingBox()
    if (!composerBox) {
      throw new Error('Expected the composer textarea to have measurable geometry')
    }

    await page.evaluate(() => {
      const kinds: string[] = []
      ;(window as unknown as { __forensicsRescueKinds: string[] }).__forensicsRescueKinds = kinds
      window.addEventListener('chill-vibe:forensics-rescue-event', (event) => {
        kinds.push(String((event as CustomEvent<{ kind?: string }>).detail?.kind))
      })
    })

    const dispatchStaleHover = () =>
      page.evaluate((box) => {
        const staleTarget = document.querySelector('.pane-tab')
        if (!staleTarget) {
          throw new Error('Expected a pane tab to exist as the stale routing target')
        }
        staleTarget.dispatchEvent(
          new PointerEvent('pointermove', {
            bubbles: true,
            cancelable: true,
            clientX: box.x + box.width / 2,
            clientY: box.y + box.height / 2,
            buttons: 0,
          }),
        )
      }, composerBox)

    const readKinds = () =>
      page.evaluate(
        () => (window as unknown as { __forensicsRescueKinds: string[] }).__forensicsRescueKinds,
      )

    // First misroute: card-level repair, no window request yet.
    await dispatchStaleHover()
    await expect.poll(readKinds).toContain('hit-test-repair:card')
    expect(await readKinds()).not.toContain('window-hit-test-rebuild')

    // Past the 1.5s repair throttle but inside the 5s escalation window: the
    // card rebuild demonstrably did not clear it, so the pane panel is rebuilt.
    await page.waitForTimeout(1700)
    await dispatchStaleHover()
    await expect.poll(readKinds).toContain('hit-test-repair:card-and-panel')
    expect(await readKinds()).not.toContain('window-hit-test-rebuild')

    // Still misrouting after the panel rebuild: the stale surface sits above
    // everything the renderer can rebuild, so ask the window to change geometry.
    await page.waitForTimeout(1700)
    await dispatchStaleHover()
    await expect.poll(readKinds).toContain('window-hit-test-rebuild')
  })

  test(`a card remounted by a tab round-trip still counts as one card for the window-level hit-test rebuild in ${theme} theme`, async ({
    page,
  }) => {
    // 2026-09-08：tracker 按 card.id 记卡，不按 DOM 元素。切走再切回的 tab 会卸载并
    // 重挂 ChatCard（新的 .card-shell）；同一张卡前后两次孤立的误路由绝不能被算成
    // "两张卡都误路由"，否则一次 tab 往返就把窗口抖动的门槛降到两次孤立误路由。
    await installMockApis(page, theme)
    await page.goto(appUrl)

    const pane = page.locator('.pane-view').first()
    const activeComposer = pane.locator('.pane-content > .pane-tab-panel.is-active .composer textarea')
    const activeShell = pane.locator('.pane-content > .pane-tab-panel.is-active .card-shell')
    await expect(activeComposer).toBeVisible()

    await page.evaluate(() => {
      const kinds: string[] = []
      ;(window as unknown as { __forensicsRescueKinds: string[] }).__forensicsRescueKinds = kinds
      window.addEventListener('chill-vibe:forensics-rescue-event', (event) => {
        kinds.push(String((event as CustomEvent<{ kind?: string }>).detail?.kind))
      })
    })

    const readKinds = () =>
      page.evaluate(
        () => (window as unknown as { __forensicsRescueKinds: string[] }).__forensicsRescueKinds,
      )
    const countCardRepairs = async () =>
      (await readKinds()).filter((kind) => kind === 'hit-test-repair:card').length

    const dispatchStaleHover = async () => {
      const box = await activeComposer.boundingBox()
      if (!box) {
        throw new Error('Expected the composer textarea to have measurable geometry')
      }
      await page.evaluate((box) => {
        const staleTarget = document.querySelector('.pane-tab')
        if (!staleTarget) {
          throw new Error('Expected a pane tab to exist as the stale routing target')
        }
        staleTarget.dispatchEvent(
          new PointerEvent('pointermove', {
            bubbles: true,
            cancelable: true,
            clientX: box.x + box.width / 2,
            clientY: box.y + box.height / 2,
            buttons: 0,
          }),
        )
      }, box)
    }

    await dispatchStaleHover()
    await expect.poll(countCardRepairs).toBe(1)

    // Mark the live shell, round-trip through the other tab, and prove the card
    // really was remounted: the active shell no longer carries the marker.
    await activeShell.evaluate((shell) => {
      ;(shell as HTMLElement).dataset.remountProbe = 'before'
    })
    const tabs = pane.locator('.pane-tab')
    await expect(tabs).toHaveCount(2)
    await tabs.nth(1).click()
    await expect(activeShell).not.toHaveAttribute('data-remount-probe', 'before')
    await tabs.nth(0).click()
    await expect(activeComposer).toBeVisible()
    await expect(activeShell).not.toHaveAttribute('data-remount-probe', 'before')

    await dispatchStaleHover()
    await expect.poll(countCardRepairs).toBe(2)
    expect(await readKinds()).not.toContain('window-hit-test-rebuild')
  })

  test(`composer clicks recover focus when stale hit-testing routes the click to the page body in ${theme} theme`, async ({
    page,
  }) => {
    await installMockApis(page, theme)
    await page.goto(appUrl)

    const composer = page
      .locator('.pane-view')
      .first()
      .locator('.pane-content > .pane-tab-panel.is-active .composer textarea')

    await expect(composer).toBeVisible()
    await expect(composer).not.toBeFocused()

    const composerBox = await composer.boundingBox()
    if (!composerBox) {
      throw new Error('Expected the composer textarea to have measurable geometry')
    }

    // Simulate a stale-routed click: pointer coordinates sit on the textarea,
    // but the event target is the opaque page body, so neither the native focus
    // nor the transparent-blocker rescue path fires.
    await page.evaluate((box) => {
      document.body.dispatchEvent(
        new PointerEvent('pointerdown', {
          bubbles: true,
          cancelable: true,
          clientX: box.x + box.width / 2,
          clientY: box.y + box.height / 2,
          button: 0,
          buttons: 1,
        }),
      )
    }, composerBox)

    await expect(composer).toBeFocused()
  })

  test(`a real visible control covering the textarea never steals composer focus in ${theme} theme`, async ({
    page,
  }) => {
    await installMockApis(page, theme)
    await page.goto(appUrl)

    const composer = page
      .locator('.pane-view')
      .first()
      .locator('.pane-content > .pane-tab-panel.is-active .composer textarea')

    await expect(composer).toBeVisible()

    const composerBox = await composer.boundingBox()
    if (!composerBox) {
      throw new Error('Expected the composer textarea to have measurable geometry')
    }

    // A genuinely visible control above the textarea is real UI: target and
    // elementFromPoint agree on it, so the click lands on the F9 dead-end path.
    // A stale frozen frame is indistinguishable from this in the DOM, so the
    // harmless panel-level repair is allowed to fire — but the composer must
    // never steal focus from real UI, and the dead end must leave its
    // diagnostic trace (investigation §3.6 / F9).
    await page.evaluate((box) => {
      const cover = document.createElement('button')
      cover.type = 'button'
      cover.className = 'focus-rescue-fixture-visible-cover'
      cover.textContent = 'visible cover control'
      cover.style.position = 'fixed'
      cover.style.left = `${box.x - 4}px`
      cover.style.top = `${box.y - 4}px`
      cover.style.width = `${box.width + 8}px`
      cover.style.height = `${box.height + 8}px`
      cover.style.zIndex = '999'
      document.body.appendChild(cover)
    }, composerBox)

    await page.mouse.move(composerBox.x + composerBox.width / 2, composerBox.y + composerBox.height / 2)
    await page.mouse.down()
    await page.mouse.up()

    const cardShell = page
      .locator('.pane-view')
      .first()
      .locator('.pane-content > .pane-tab-panel.is-active .card-shell')

    await expect(cardShell).toHaveAttribute('data-composer-rescue-unhandled-count', /.+/)
    await expect(composer).not.toBeFocused()
  })

  test(`hover rescue never disables another card's transparent surfaces on stale-routed events in ${theme} theme`, async ({
    page,
  }) => {
    const baseState = createState(theme)
    baseState.columns.push({
      id: 'col-2',
      title: 'Second Column',
      provider: 'codex' as const,
      workspacePath: 'd:\\Git\\chill-vibe',
      model: 'gpt-5.5',
      cards: [createCardState('card-b1', 'Neighbor Chat')],
    } as (typeof baseState.columns)[number])
    // Re-normalize so the appended column gains the same derived fields
    // (layout, timestamps) as the factory-built first column.
    const state = createPlaywrightState(baseState)

    await installMockApis(page, theme, { state })
    await page.goto(appUrl)

    const firstComposer = page
      .locator('.pane-view')
      .first()
      .locator('.pane-content > .pane-tab-panel.is-active .composer textarea')
    const neighborShell = page
      .locator('.pane-view')
      .nth(1)
      .locator('.pane-content > .pane-tab-panel.is-active .card-shell')
    const neighborComposer = neighborShell.locator('.composer textarea')

    await expect(firstComposer).toBeVisible()
    await expect(neighborComposer).toBeVisible()

    const composerBox = await firstComposer.boundingBox()
    if (!composerBox) {
      throw new Error('Expected the first composer textarea to have measurable geometry')
    }

    // Stale compositor routing can hand card A's rescue listener an event whose
    // target is card B's transparent shell even though the pointer is over
    // card A's textarea. The rescue must never retire that real surface: doing
    // so would kill all interaction on the neighbor card. Read the inline
    // style synchronously right after dispatch so a delayed auto-restore
    // cannot mask a wrongful retire.
    const inlinePointerEventsAfterDispatch = await page.evaluate((box) => {
      const shells = document.querySelectorAll('.pane-view')
      const neighbor = shells[1]?.querySelector<HTMLElement>('.pane-tab-panel.is-active .card-shell')
      if (!neighbor) {
        throw new Error('Expected the neighbor card shell to exist')
      }
      neighbor.dispatchEvent(
        new PointerEvent('pointermove', {
          bubbles: true,
          cancelable: true,
          clientX: box.x + box.width / 2,
          clientY: box.y + box.height / 2,
          buttons: 0,
        }),
      )
      return neighbor.style.pointerEvents
    }, composerBox)

    expect(inlinePointerEventsAfterDispatch).toBe('')

    // The neighbor card must stay fully interactive.
    await expect(neighborShell).not.toHaveCSS('pointer-events', 'none')
    await neighborComposer.click()
    await expect(neighborComposer).toBeFocused()
  })

  test(`composer clicks self-heal a card whose ancestors were wrongly made non-interactive in ${theme} theme`, async ({
    page,
  }) => {
    await installMockApis(page, theme)
    await page.goto(appUrl)

    const composer = page
      .locator('.pane-view')
      .first()
      .locator('.pane-content > .pane-tab-panel.is-active .composer textarea')

    await expect(composer).toBeVisible()

    const composerBox = await composer.boundingBox()
    if (!composerBox) {
      throw new Error('Expected the composer textarea to have measurable geometry')
    }

    // Reproduce the killed-card state: an earlier mis-retire left a stray
    // inline pointer-events: none on the card's tab panel, so clicks fall
    // through to the opaque pane background, event target and elementFromPoint
    // agree on the wrong element, and the textarea blurs right after focusing.
    await page.evaluate(() => {
      const panel = document.querySelector<HTMLElement>('.pane-content > .pane-tab-panel.is-active')
      if (!panel) {
        throw new Error('Expected the active pane tab panel to exist')
      }
      panel.style.pointerEvents = 'none'
    })

    await page.mouse.click(composerBox.x + composerBox.width / 2, composerBox.y + composerBox.height / 2)

    await expect(composer).toBeFocused()
    await expect(
      page.locator('.pane-content > .pane-tab-panel.is-active'),
    ).not.toHaveCSS('pointer-events', 'none')

    await page.keyboard.type('healed after pointer-events damage')
    await expect(composer).toHaveValue('healed after pointer-events damage')
  })

  test(`composer clicks recover focus after focus already left the same card in ${theme} theme`, async ({ page }) => {
    await installMockApis(page, theme)
    await page.goto(appUrl)

    const composer = page
      .locator('.pane-view')
      .first()
      .locator('.pane-content > .pane-tab-panel.is-active .composer textarea')

    await expect(composer).toBeVisible()

    const composerBox = await composer.boundingBox()
    if (!composerBox) {
      throw new Error('Expected the composer textarea to have measurable geometry')
    }

    const centerX = composerBox.x + composerBox.width / 2
    const centerY = composerBox.y + composerBox.height / 2

    // 1) Focus the composer normally so the card becomes the last-focused card.
    await page.mouse.click(centerX, centerY)
    await expect(composer).toBeFocused()

    // 2) Focus leaves the textarea (e.g. user clicked a header control), but the
    //    card is still the last-focused card. Then simulate the real-world stuck
    //    condition: the next pointerdown is defaultPrevented, so neither the
    //    native focus nor the pointerdown-based rescue fires. The click-capture
    //    fallback is the only thing that can recover focus.
    await page.evaluate(() => {
      const textarea = document.querySelector<HTMLTextAreaElement>(
        '.pane-view .pane-content > .pane-tab-panel.is-active .composer textarea',
      )
      if (!textarea) {
        throw new Error('Expected the active composer textarea to exist')
      }
      const originalFocus = textarea.focus.bind(textarea)
      Object.defineProperty(textarea, 'focus', {
        configurable: true,
        value: (...args: Parameters<HTMLTextAreaElement['focus']>) => {
          if (textarea.dataset.testBlockFocus === 'true') return
          originalFocus(...args)
        },
      })
      textarea.dataset.testBlockFocus = 'true'
      textarea.blur()
      const swallowPointerDown = (event: Event) => {
        event.preventDefault()
        window.removeEventListener('pointerdown', swallowPointerDown, true)
      }
      window.addEventListener('pointerdown', swallowPointerDown, true)
    })

    await expect(composer).not.toBeFocused()

    // 3) Click back into the composer. Focus must come back.
    await page.evaluate(() => {
      const textarea = document.querySelector<HTMLTextAreaElement>(
        '.pane-view .pane-content > .pane-tab-panel.is-active .composer textarea',
      )
      if (textarea) textarea.dataset.testBlockFocus = 'false'
    })
    await page.mouse.click(centerX, centerY)

    await expect(composer).toBeFocused()
    await page.keyboard.type('focus recovers on the same card')
    await expect(composer).toHaveValue('focus recovers on the same card')
  })

  test(`composer clicks recover focus when a stale transparent layer also swallows pointerdown in ${theme} theme`, async ({
    page,
  }) => {
    await installMockApis(page, theme)
    await page.goto(appUrl)

    const composer = page
      .locator('.pane-view')
      .first()
      .locator('.pane-content > .pane-tab-panel.is-active .composer textarea')

    await expect(composer).toBeVisible()

    const composerBox = await composer.boundingBox()
    if (!composerBox) {
      throw new Error('Expected the composer textarea to have measurable geometry')
    }

    const centerX = composerBox.x + composerBox.width / 2
    const centerY = composerBox.y + composerBox.height / 2

    await page.mouse.move(centerX, centerY)

    await page.evaluate((box) => {
      const blocker = document.createElement('div')
      blocker.className = 'focus-rescue-fixture-swallowing-layer'
      blocker.style.position = 'fixed'
      blocker.style.left = `${box.x - 4}px`
      blocker.style.top = `${box.y - 4}px`
      blocker.style.width = `${box.width + 8}px`
      blocker.style.height = `${box.height + 8}px`
      blocker.style.zIndex = '999'
      blocker.style.background = 'transparent'
      document.body.appendChild(blocker)

      const swallowPointerDown = (event: Event) => {
        event.preventDefault()
        window.removeEventListener('pointerdown', swallowPointerDown, true)
      }
      window.addEventListener('pointerdown', swallowPointerDown, true)
    }, composerBox)

    await page.mouse.down()
    await page.mouse.up()

    await expect(composer).toBeFocused()
    await page.keyboard.type('focus survives swallowed pointerdown')
    await expect(composer).toHaveValue('focus survives swallowed pointerdown')
  })

  test(`dragging a pane tab does not switch focus to its composer in ${theme} theme`, async ({ page }) => {
    await installMockApis(page, theme)
    await page.goto(appUrl)

    const featureTab = page.locator('.pane-tab', { hasText: 'Feature Chat' })
    const reviewTab = page.locator('.pane-tab', { hasText: 'Review' })
    const reviewBox = await reviewTab.boundingBox()

    if (!reviewBox) {
      throw new Error('Expected the Review tab to be visible')
    }

    await expect(featureTab).toHaveClass(/is-active/)

    await page.mouse.move(reviewBox.x + reviewBox.width / 2, reviewBox.y + reviewBox.height / 2)
    await page.mouse.down()
    await page.mouse.move(reviewBox.x + reviewBox.width / 2 + 48, reviewBox.y + reviewBox.height / 2 + 2)

    await expect(featureTab).toHaveClass(/is-active/)
    await expect(reviewTab).not.toHaveClass(/is-active/)

    await page.mouse.up()
  })

  test(`double-clicking empty pane tab bar space opens a new tab in ${theme} theme`, async ({ page }) => {
    await installMockApis(page, theme)
    await page.goto(appUrl)

    const tabStrip = page.locator('.pane-tab-strip').first()
    const existingTabs = page.locator('.pane-tab')
    const activeTab = page.locator('.pane-tab.is-active')
    const composer = page
      .locator('.pane-view')
      .first()
      .locator('.pane-content > .pane-tab-panel.is-active .composer textarea')
    const tabStripBox = await tabStrip.boundingBox()

    if (!tabStripBox) {
      throw new Error('Expected the pane tab strip to be visible')
    }

    await expect(existingTabs).toHaveCount(2)

    await tabStrip.dblclick({
      position: {
        x: tabStripBox.width - 16,
        y: tabStripBox.height / 2,
      },
    })

    await expect(existingTabs).toHaveCount(3)
    await expect(activeTab).toContainText(/新会话|New Chat/)
    await expect(composer).toBeFocused()
  })

  test(`slight pointer movement while pressing a pane tab still activates it in ${theme} theme`, async ({ page }) => {
    await installMockApis(page, theme)
    await page.goto(appUrl)

    const featureTab = page.locator('.pane-tab', { hasText: 'Feature Chat' })
    const reviewTab = page.locator('.pane-tab', { hasText: 'Review' })
    const reviewComposer = page
      .locator('.pane-view')
      .first()
      .locator('.pane-content > .pane-tab-panel.is-active .composer textarea')
    await reviewTab.click({
      position: {
        x: 20,
        y: 12,
      },
    })

    await expect(reviewTab).toHaveClass(/is-active/)
    await expect(featureTab).not.toHaveClass(/is-active/)
    await expect(reviewComposer).toBeFocused()
  })

  test(`pane tabs stay reachable without horizontal wheel panning in ${theme} theme`, async ({ page }) => {
    await installMockApis(page, theme, { state: createOverflowingTabState(theme) })
    await page.setViewportSize({ width: 900, height: 700 })
    await page.goto(appUrl)

    const tabStrip = page.locator('.pane-tab-strip').first()
    const lastTab = page.locator('.pane-tab', { hasText: 'Release verification follow-up' })
    const tabStripBox = await tabStrip.boundingBox()

    if (!tabStripBox) {
      throw new Error('Expected the pane tab strip to be visible')
    }

    const initialMetrics = await tabStrip.evaluate((node) => ({
      scrollLeft: node.scrollLeft,
      scrollWidth: node.scrollWidth,
      clientWidth: node.clientWidth,
    }))

    expect(initialMetrics.scrollWidth).toBeLessThanOrEqual(initialMetrics.clientWidth + 1)
    await expect(lastTab).toBeVisible()

    await page.mouse.move(tabStripBox.x + tabStripBox.width / 2, tabStripBox.y + tabStripBox.height / 2)
    await page.mouse.wheel(0, 280)

    await expect
      .poll(async () => tabStrip.evaluate((node) => node.scrollLeft))
      .toBeLessThanOrEqual(initialMetrics.scrollLeft + 1)

    await expect(lastTab).toBeVisible()
  })

  test(`model picker docks beside the composer while quick tool entries live in the empty chat canvas in ${theme} theme`, async ({ page }) => {
    await installMockApis(page, theme, { state: createToolLauncherState(theme) })
    await page.goto(appUrl)

    const paneView = page.locator('.pane-view').first()
    const composerRow = paneView.locator('.composer-input-row')
    const composerModelSelect = composerRow.locator('.model-select-shell').first()
    const headerModelSelect = paneView.locator('.card-header .model-select-shell')
    const emptyToolButtons = paneView.locator('.chat-empty-tool-button')

    await expect(composerModelSelect).toBeVisible()
    await expect(headerModelSelect).toHaveCount(0)
    await expect(page.locator('.app-topbar-tool-button')).toHaveCount(0)
    // 8 = Git / Files / Sticky Note / Automation Board / Stats / Weather / Music / White Noise
    // （统计卡 2026-11 转正为常驻卡，排在看板之后、环境类之前。）
    await expect(emptyToolButtons).toHaveCount(8)
    await expect(emptyToolButtons.nth(4)).toContainText(/Stats|统计/)

    const [rowBox, selectBox, textareaBox] = await Promise.all([
      composerRow.boundingBox(),
      composerModelSelect.boundingBox(),
      paneView.locator('.composer textarea').boundingBox(),
    ])

    if (!rowBox || !selectBox || !textareaBox) {
      throw new Error('Expected the composer row geometry to be measurable')
    }

    expect(selectBox.x).toBeLessThan(textareaBox.x)
    expect(Math.abs(selectBox.y - textareaBox.y)).toBeLessThan(12)

    await composerModelSelect.locator('.model-select').click()
    const dropdown = page.locator('.model-dropdown-menu').first()
    await expect(dropdown).toBeVisible()
    await expect(dropdown).not.toContainText('Git')
    await expect(dropdown).not.toContainText('Files')
    await expect(dropdown).not.toContainText('Sticky Note')
    // 工具卡的伪模型泄进模型列表是有前科的（看板曾把 __automationboard_tool__ 写进
    // settings.requestModels/lastModel/column.model，之后新建的卡全是空壳且跨重启）。
    await expect(dropdown).not.toContainText('Automation Board')
    await expect(dropdown).not.toContainText('Stats')
    await expect(dropdown).not.toContainText('SPEC')
    await expect(dropdown).not.toContainText('PM')
    await expect(dropdown).not.toContainText('Weather')
    await expect(dropdown).not.toContainText('Music')
    await expect(dropdown).not.toContainText('White Noise')
    await expect(dropdown).not.toContainText('Sonnet 4.6')

    await page.getByRole('button', { name: /Weather|天气/ }).click()
    await expect(page.locator('[data-weather-card]')).toBeVisible()
    // 工具窗口默认固定：tab 只剩图标，标题在 title 属性上。
    await expect(page.locator('.pane-tab.is-active.is-pinned')).toHaveAttribute('title', /Weather|天气/)
  })

  test(`quick tool entries collapse to a single column in a narrow pane in ${theme} theme`, async ({ page }) => {
    const state = createToolLauncherState(theme)

    await installMockApis(page, theme, { state })
    await page.setViewportSize({ width: 430, height: 820 })
    await page.goto(appUrl)

    const toolButtons = page.locator('.pane-view').first().locator('.chat-empty-tool-button')
    // 8 = 工作类五个（含常驻的统计）+ 环境类三个
    await expect(toolButtons).toHaveCount(8)

    const [firstBox, secondBox] = await Promise.all([
      toolButtons.nth(0).boundingBox(),
      toolButtons.nth(1).boundingBox(),
    ])

    if (!firstBox || !secondBox) {
      throw new Error('Expected narrow-pane tool button geometry to be measurable')
    }

    expect(Math.abs(firstBox.x - secondBox.x)).toBeLessThan(4)
    expect(secondBox.y).toBeGreaterThan(firstBox.y + firstBox.height - 4)
  })
}

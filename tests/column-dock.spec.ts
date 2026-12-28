import { expect, test, type Page } from '@playwright/test'

import { installMockElectronBridge } from './electron-bridge.ts'
import { createPlaywrightState } from './playwright-state.ts'
import { appUrl } from './playwright-app-url.ts'

const createColumnFixture = (
  id: string,
  workspacePath: string,
  docked?: true,
  cardPatch: Record<string, unknown> = {},
) => ({
  id,
  title: `Workspace ${id}`,
  provider: 'codex' as const,
  workspacePath,
  model: 'gpt-5.5',
  ...(docked ? { docked } : {}),
  cards: [
    {
      id: `${id}-card`,
      title: `${id} chat`,
      status: 'idle' as const,
      size: 560,
      provider: 'codex' as const,
      model: 'gpt-5.5',
      reasoningEffort: 'medium',
      draft: '',
      messages: [],
      ...cardPatch,
    },
  ],
})

const mockAppApis = async (
  page: Page,
  theme: 'light' | 'dark',
  columns?: ReturnType<typeof createColumnFixture>[],
) => {
  await installMockElectronBridge(page)

  let state = createPlaywrightState({
    version: 1 as const,
    settings: {
      language: 'en' as const,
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
        codex: { activeProfileId: '', profiles: [] },
        claude: { activeProfileId: '', profiles: [] },
      },
    },
    updatedAt: new Date().toISOString(),
    columns: columns ?? [
      createColumnFixture('col-1', 'd:\\Git\\alpha'),
      createColumnFixture('col-2', 'd:\\Git\\beta', true),
      createColumnFixture('col-3', 'd:\\Git\\gamma'),
    ],
  })

  await page.route('**/api/state', async (route) => {
    const request = route.request()

    if (request.method() === 'GET') {
      await route.fulfill({ json: state })
      return
    }

    if (request.method() === 'PUT') {
      state = JSON.parse(request.postData() ?? '{}')
      await route.fulfill({ json: state })
      return
    }

    await route.fallback()
  })

  await page.route('**/api/state/snapshot', async (route) => {
    state = JSON.parse(route.request().postData() ?? '{}')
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

  return {
    readState: () => state,
  }
}

const readColumnTitles = (page: Page) =>
  page.locator('.workspace-column .column-title-btn').allTextContents()

for (const theme of ['light', 'dark'] as const) {
  test(`a docked column lives in the topbar and clicking it restores the column in place (${theme})`, async ({
    page,
  }) => {
    const mock = await mockAppApis(page, theme)
    await page.setViewportSize({ width: 1440, height: 960 })
    await page.goto(appUrl)

    const chip = page.locator('.app-topbar-docked-column')
    await expect(chip).toHaveCount(1)
    await expect(chip).toHaveText('beta')
    await expect(chip).toHaveAttribute('title', 'd:\\Git\\beta')
    await expect(page.locator('.workspace-column')).toHaveCount(2)
    expect(await readColumnTitles(page)).toEqual(['alpha', 'gamma'])

    // No drop zone while nothing is being dragged (idle chrome must recede).
    await expect(page.locator('.app-topbar-dock-zone')).toHaveCount(0)

    // The chip must be legible in this theme: it renders real text color and a visible border.
    const chipStyle = await chip.evaluate((element) => {
      const style = getComputedStyle(element)
      return { color: style.color, borderStyle: style.borderTopStyle, borderWidth: style.borderTopWidth }
    })
    expect(chipStyle.color).not.toBe('rgba(0, 0, 0, 0)')
    expect(chipStyle.borderStyle).toBe('solid')
    expect(chipStyle.borderWidth).not.toBe('0px')

    await chip.click()

    await expect(chip).toHaveCount(0)
    await expect(page.locator('.workspace-column')).toHaveCount(3)
    expect(await readColumnTitles(page)).toEqual(['alpha', 'beta', 'gamma'])

    await expect.poll(() => mock.readState().columns[1]?.docked).toBeUndefined()
    await expect.poll(() => mock.readState().columns.map((column) => column.id)).toEqual([
      'col-1',
      'col-2',
      'col-3',
    ])
  })
}

// The 220–420 ms flight can finish before Playwright gets its first post-click
// sample on a busy host. Observe insertion in the page, without pausing the animation.
const observeDockFlight = async (page: Page) => {
  const flights = await page.evaluateHandle(() => {
    const seen: { top: number; animated: boolean }[] = []
    const observer = new MutationObserver(records => {
      for (const record of records) {
        for (const node of record.addedNodes) {
          if (node instanceof HTMLElement && node.matches('.column-dock-ghost')) {
            seen.push({ top: node.getBoundingClientRect().top, animated: node.getAnimations().length > 0 })
          }
        }
      }
      if (seen.length) observer.disconnect()
    })
    observer.observe(document.body, { childList: true })
    return seen
  })
  return async () => {
    await expect.poll(() => flights.jsonValue()).toEqual([{ top: expect.any(Number), animated: true }])
    await expect(page.locator('.column-dock-ghost')).toHaveCount(0)
    const [flight] = await flights.jsonValue()
    return flight!.top
  }
}

test('right-clicking a column title tucks it straight into the top bar with a flight animation', async ({
  page,
}) => {
  const mock = await mockAppApis(page, 'dark')
  await page.setViewportSize({ width: 1440, height: 960 })
  await page.goto(appUrl)

  const checkFlight = await observeDockFlight(page)
  await page.locator('.workspace-column .column-title-btn', { hasText: 'alpha' }).click({ button: 'right' })

  // 右键直接收起，不弹菜单，不进入路径编辑。
  await expect(page.locator('.column-title-context-menu')).toHaveCount(0)
  await expect(page.locator('.workspace-path-input')).toHaveCount(0)
  await checkFlight()

  await expect(page.locator('.workspace-column')).toHaveCount(1)
  expect(await readColumnTitles(page)).toEqual(['gamma'])
  await expect(page.locator('.app-topbar-docked-column')).toHaveText(['beta', 'alpha'])
  await expect.poll(() => mock.readState().columns[0]?.docked).toBe(true)
})

test('dragging a column headline onto the topbar dock zone tucks the column away', async ({ page }) => {
  const mock = await mockAppApis(page, 'dark')
  await page.setViewportSize({ width: 1440, height: 960 })
  await page.goto(appUrl)

  const sourceHeadline = page.locator('.workspace-column').first().locator('.column-headline')
  await expect(sourceHeadline).toBeVisible()

  const dataTransfer = await page.evaluateHandle(() => new DataTransfer())
  const headlineBox = await sourceHeadline.boundingBox()
  if (!headlineBox) {
    throw new Error('Expected the column headline to be visible')
  }

  await sourceHeadline.dispatchEvent('dragstart', {
    dataTransfer,
    clientX: headlineBox.x + 10,
    clientY: headlineBox.y + 10,
    bubbles: true,
    cancelable: true,
  })

  const dockZone = page.locator('.app-topbar-dock-zone')
  await expect(dockZone).toBeVisible()

  const zoneBox = await dockZone.boundingBox()
  if (!zoneBox) {
    throw new Error('Expected the dock zone to be visible')
  }

  const pointer = {
    dataTransfer,
    clientX: zoneBox.x + zoneBox.width / 2,
    clientY: zoneBox.y + zoneBox.height / 2,
    bubbles: true,
    cancelable: true,
  }

  await dockZone.dispatchEvent('dragenter', pointer)
  await dockZone.dispatchEvent('dragover', pointer)
  await expect(dockZone).toHaveClass(/is-over/)

  const checkFlight = await observeDockFlight(page)
  await dockZone.dispatchEvent('drop', pointer)

  // 松手后幽灵块从松手点起飞，而不是回到列原位从头重播。
  const ghostTop = await checkFlight()
  expect(ghostTop).toBeLessThan(zoneBox.y + zoneBox.height + 40)

  await expect(dockZone).toHaveCount(0)
  await expect(page.locator('.workspace-column')).toHaveCount(1)
  expect(await readColumnTitles(page)).toEqual(['gamma'])

  const chips = page.locator('.app-topbar-docked-column')
  await expect(chips).toHaveCount(2)
  await expect(chips).toHaveText(['beta', 'alpha'])

  await expect.poll(() => mock.readState().columns[0]?.docked).toBe(true)
  await expect.poll(() => mock.readState().columns.map((column) => column.id)).toEqual([
    'col-1',
    'col-2',
    'col-3',
  ])
})

// 收起的列在顶栏上必须能报告"在跑"和"有新结果"——它已经不在看板里，
// chip 是它唯一的可见代表。见 docs/specs/workspace-column-dock。
test('a docked chip reports running and new-result state', async ({ page }) => {
  await mockAppApis(page, 'dark', [
    createColumnFixture('col-1', 'd:\\Git\\alpha', true, { status: 'streaming' }),
    createColumnFixture('col-2', 'd:\\Git\\beta', true, { status: 'idle', unread: true }),
    createColumnFixture('col-3', 'd:\\Git\\gamma', true),
  ])
  await page.setViewportSize({ width: 1440, height: 960 })
  await page.goto(appUrl)

  const running = page.locator('.app-topbar-docked-column', { hasText: 'alpha' })
  const finished = page.locator('.app-topbar-docked-column', { hasText: 'beta' })
  const quiet = page.locator('.app-topbar-docked-column', { hasText: 'gamma' })

  // 在跑：橙色呼吸边框，没有蓝点。
  await expect(running).toHaveClass(/is-running/)
  await expect(running.locator('.app-topbar-docked-column-dot')).toHaveCount(0)
  await expect(running).toHaveAttribute('title', /Running/)

  // 跑完没看：蓝点在，不呼吸。
  await expect(finished).not.toHaveClass(/is-running/)
  await expect(finished.locator('.app-topbar-docked-column-dot')).toHaveCount(1)
  await expect(finished).toHaveAttribute('title', /New result/)

  // 静默列：两样都没有，闲置时不加任何 chrome。
  await expect(quiet).not.toHaveClass(/is-running/)
  await expect(quiet.locator('.app-topbar-docked-column-dot')).toHaveCount(0)

  // 呼吸动画必须真的挂上（而不是只加了个 class）。
  const animation = await running.evaluate((element) => getComputedStyle(element).animationName)
  expect(animation).toBe('docked-column-running-breathe')
  await expect(running).toHaveCSS('animation-iteration-count', '2')
  await running.evaluate(node => node.getAnimations().forEach(animation => animation.finish()))
  const border = (node: Element) => getComputedStyle(node).borderColor
  expect(await running.evaluate(border)).not.toBe(await quiet.evaluate(border))
})

// 症状（2026-10-14 用户报）: 主回合答完、子 agent 还在后台跑，收起后 chip 不呼吸，
//   反而亮"有新结果"蓝点。chip 必须与 pane tab 同判据：idle 但子 agent 在跑也算在跑。
test('a docked chip keeps running while a finished turn still has subagents running', async ({ page }) => {
  const agentsStatus = (status: 'running' | 'completed') => ({
    id: `agents-${status}`,
    role: 'assistant',
    content: '',
    createdAt: '2026-10-14T00:00:00.000Z',
    meta: {
      provider: 'claude',
      kind: 'agents',
      itemId: 'agent-status:claude',
      structuredData: JSON.stringify({
        itemId: 'agent-status:claude',
        kind: 'agents',
        status: 'completed',
        view: 'status',
        agents: [{ threadId: 'task-1', role: 'Explore', status, activity: [] }],
      }),
    },
  })
  await mockAppApis(page, 'dark', [
    createColumnFixture('col-1', 'd:\\Git\\alpha', true, {
      status: 'idle',
      unread: true,
      messages: [agentsStatus('running')],
    }),
    createColumnFixture('col-2', 'd:\\Git\\beta', true, {
      status: 'idle',
      unread: true,
      messages: [agentsStatus('completed')],
    }),
    createColumnFixture('col-3', 'd:\\Git\\gamma'),
  ])
  await page.setViewportSize({ width: 1440, height: 960 })
  await page.goto(appUrl)

  const subagentsRunning = page.locator('.app-topbar-docked-column', { hasText: 'alpha' })
  const settled = page.locator('.app-topbar-docked-column', { hasText: 'beta' })

  // 子 agent 还在跑：呼吸、不亮蓝点（跑完才算新结果）。
  await expect(subagentsRunning).toHaveClass(/is-running/)
  await expect(subagentsRunning.locator('.app-topbar-docked-column-dot')).toHaveCount(0)
  await expect(subagentsRunning).toHaveAttribute('title', /Running/)

  // 子 agent 都结束：回到"有新结果"。
  await expect(settled).not.toHaveClass(/is-running/)
  await expect(settled.locator('.app-topbar-docked-column-dot')).toHaveCount(1)

  await page.locator('.app-topbar').screenshot({
    path: 'test-results/column-dock-subagents-running.png',
    animations: 'disabled',
  })
})

const dockedFixture = (names: string[], boardNames: string[] = []) => [
  ...names.map((name, index) => ({
    ...createColumnFixture(`dock-${index}`, `d:\\Git\\${name}`, true),
    dockedOrder: index + 1,
  })),
  ...boardNames.map((name, index) => createColumnFixture(`board-${index}`, `d:\\Git\\${name}`)),
]

test('a long docked preview fits a narrow window and stays out of chip drag and restore', async ({ page }) => {
  const column = createColumnFixture('dock-2', 'd:/Git/long-project-name', true, { unread: true })
  column.cards = Array.from({ length: 18 }, (_, index) => ({
    ...column.cards[0]!, id: `item-${index}`, title: `Result ${index + 1}`,
  }))
  const mock = await mockAppApis(page, 'light', [
    createColumnFixture('dock-1', 'd:/Git/left', true, { unread: true }),
    column,
    createColumnFixture('visible', 'd:/Git/visible'),
  ])
  await page.setViewportSize({ width: 390, height: 450 })
  await page.goto(appUrl)
  const chip = page.locator('.app-topbar-docked-column[data-column-id="dock-2"]')
  const list = page.locator('.app-tab-list')
  const menu = page.locator('.docked-result-menu')
  const items = menu.getByRole('menuitem')
  await expect(chip).toBeVisible()
  await expect(list).toHaveAttribute('data-density', /[0-2]/)
  const count = await list.locator(':scope > *').count()
  await page.locator('.app-topbar-docked-column[data-column-id="dock-1"]').focus()
  await expect(items).toHaveCount(1)
  await chip.hover()
  await expect(menu).toHaveCount(1)
  await expect(items).toHaveCount(18)
  await chip.focus()
  await expect(items).toHaveCount(18)
  await expect(list.locator(':scope > *')).toHaveCount(count)
  await chip.press('ArrowUp')
  await expect(items.last()).toBeFocused()
  expect(await menu.evaluate(node => {
    const rect = node.getBoundingClientRect()
    return rect.left >= 0 && rect.right <= innerWidth && rect.bottom <= innerHeight && node.scrollTop > 0
  })).toBe(true)
  await page.keyboard.press('Home')
  await expect(items.first()).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(chip).toBeFocused()
  await expect(menu).toHaveCount(0)
  await page.locator('.workspace-column').first().hover()
  await chip.hover()
  await expect(menu).toBeVisible()
  const dataTransfer = await page.evaluateHandle(() => new DataTransfer())
  await chip.dispatchEvent('dragstart', { dataTransfer })
  await expect(chip).toHaveClass(/is-dragging/)
  await expect(menu).toHaveCount(0)
  await chip.dispatchEvent('dragend', { dataTransfer })
  await expect(chip).not.toHaveClass(/is-dragging/)
  await chip.click()
  await expect(chip).toHaveCount(0)
  await expect.poll(() => mock.readState().columns[1]?.docked).toBeUndefined()
  await expect(page.locator('[data-pane-tab-panel-id="item-0"].is-active')).toBeVisible()
})

test('dropping a column between docked chips inserts it exactly there', async ({ page }) => {
  const mock = await mockAppApis(page, 'dark', dockedFixture(['alpha', 'beta', 'gamma'], ['delta', 'omega']))
  await page.setViewportSize({ width: 1440, height: 960 })
  await page.goto(appUrl)

  const headline = page.locator('.workspace-column').first().locator('.column-headline')
  const dataTransfer = await page.evaluateHandle(() => new DataTransfer())
  const headlineBox = await headline.boundingBox()
  if (!headlineBox) {
    throw new Error('Expected the column headline to be visible')
  }
  await headline.dispatchEvent('dragstart', {
    dataTransfer,
    clientX: headlineBox.x + 10,
    clientY: headlineBox.y + 10,
    bubbles: true,
    cancelable: true,
  })

  const beta = page.locator('.app-topbar-docked-column', { hasText: 'beta' })
  const betaBox = await beta.boundingBox()
  if (!betaBox) {
    throw new Error('Expected the beta chip to be visible')
  }
  const pointer = {
    dataTransfer,
    clientX: betaBox.x + 3,
    clientY: betaBox.y + betaBox.height / 2,
    bubbles: true,
    cancelable: true,
  }
  await beta.dispatchEvent('dragover', pointer)
  await expect(beta).toHaveClass(/is-drop-before/)
  await beta.dispatchEvent('drop', pointer)

  await expect(page.locator('.app-topbar-docked-column')).toHaveText(['alpha', 'delta', 'beta', 'gamma'])
  await expect.poll(() => mock.readState().columns.filter((column) => column.docked).length).toBe(4)
})

test('many docked chips compact first, then wrap onto extra rows without scrolling', async ({ page }) => {
  const names = ['alpha-workspace', 'bravo-workspace', 'charlie-workspace', 'delta-workspace', 'echo-workspace',
    'foxtrot-workspace', 'golf-workspace', 'hotel-workspace', 'india-workspace', 'juliet-workspace',
    'kilo-workspace', 'lima-workspace']
  await mockAppApis(page, 'dark', dockedFixture(names, ['board']))
  await page.setViewportSize({ width: 760, height: 700 })
  await page.goto(appUrl)

  const list = page.locator('.app-tab-list')
  const chips = page.locator('.app-topbar-docked-column')
  await expect(chips).toHaveCount(12)
  await expect(list).toHaveAttribute('data-rows', 'multi')
  await expect(list).toHaveAttribute('data-density', '2')
  const rowTops = await chips.evaluateAll((elements) => [...new Set(elements.map((el) => Math.round(el.getBoundingClientRect().top)))])
  expect(rowTops.length).toBeGreaterThan(1)

  // A roomy window keeps one row at the most relaxed density.
  await page.setViewportSize({ width: 2200, height: 700 })
  await expect(list).toHaveAttribute('data-rows', 'single')
  await expect(list).toHaveAttribute('data-density', '0')

  await page.setViewportSize({ width: 760, height: 700 })
  await page.screenshot({ path: 'test-results/column-dock-multirow.png', clip: { x: 0, y: 0, width: 760, height: 140 } })
})

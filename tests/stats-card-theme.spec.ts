import { expect, test, type Locator, type Page } from '@playwright/test'

import { installMockElectronBridge } from './electron-bridge.ts'
import { createPlaywrightState } from './playwright-state.ts'
import { appUrl } from './playwright-app-url.ts'

const STATS_MODEL = '__stats_tool__'

/**
 * Seeded so the heatmap has a spread of levels, an active streak, and one turn
 * carrying usage telemetry — a blank card would make every snapshot identical
 * and prove nothing about the ramp or the peak bar.
 */
const seedMessages = () => {
  const messages: Array<{
    id: string
    role: 'user' | 'assistant'
    content: string
    createdAt: string
    meta?: Record<string, string>
  }> = []

  const day = (offset: number, count: number) => {
    const date = new Date(2026, 7, 16 - offset, 12, 0, 0, 0)
    for (let index = 0; index < count; index += 1) {
      messages.push({
        id: `m-${offset}-${index}`,
        role: index % 2 === 0 ? 'user' : 'assistant',
        content: `line ${index}`,
        createdAt: new Date(date.getTime() + index * 60_000).toISOString(),
      })
    }
  }

  day(0, 24)
  day(1, 14)
  day(2, 6)
  day(3, 2)
  day(5, 18)
  day(6, 9)
  day(9, 3)
  day(14, 11)
  day(21, 5)
  day(35, 20)

  messages.push({
    id: 'm-usage',
    role: 'assistant',
    content: 'done',
    createdAt: new Date(2026, 7, 16, 13, 0, 0, 0).toISOString(),
    meta: {
      turnUsageUsed: '86000',
      turnUsageSize: '200000',
      turnUsageInput: '72000',
      turnUsageOutput: '14000',
      turnUsageCacheRead: '5200',
      turnUsageCacheCreation: '1800',
      turnUsageCostUsd: '0.4231',
    },
  })

  return messages
}

const createState = (theme: 'dark' | 'light') =>
  createPlaywrightState({
    version: 1 as const,
    settings: {
      language: 'en',
      theme,
      experimentalStatsEnabled: true,
      requestModels: { codex: 'gpt-5.5', claude: 'claude-opus-5' },
    },
    updatedAt: new Date().toISOString(),
    sessionHistory: [
      {
        id: 'hist-1',
        title: 'Archived one',
        provider: 'claude' as const,
        model: 'claude-opus-5',
        workspacePath: 'd:\\Git\\chill-vibe',
        messages: [],
        messageCount: 31,
        // 归档时汇总下来的用量：统计卡必须把它算进总数，历史会话不再是用量黑洞。
        usageTotals: {
          input: 120_000,
          output: 24_000,
          cacheRead: 8_000,
          cacheCreation: 2_400,
          turns: 9,
          peakUsed: 88_000,
          peakSize: 200_000,
          costUsd: 1.42,
        },
        archivedAt: new Date(2026, 7, 12, 18, 0, 0, 0).toISOString(),
      },
      {
        id: 'hist-2',
        title: 'Archived two',
        provider: 'codex' as const,
        model: 'gpt-5.5',
        workspacePath: 'd:\\Git\\chill-vibe',
        messages: [],
        messageCount: 8,
        archivedAt: new Date(2026, 7, 4, 9, 0, 0, 0).toISOString(),
      },
    ],
    columns: [
      {
        id: 'col-1',
        title: 'Stats',
        provider: 'codex' as const,
        workspacePath: 'd:\\Git\\chill-vibe',
        model: 'gpt-5.5',
        cards: [
          {
            id: 'card-stats',
            title: '',
            status: 'idle' as const,
            size: 640,
            provider: 'codex' as const,
            model: STATS_MODEL,
            reasoningEffort: 'medium',
            draft: '',
            messages: [],
          },
          {
            id: 'card-chat',
            title: 'Working chat',
            status: 'idle' as const,
            size: 420,
            provider: 'codex' as const,
            model: 'gpt-5.5',
            reasoningEffort: 'medium',
            draft: '',
            messages: seedMessages(),
          },
        ],
      },
    ],
  })

const installMockApis = async (page: Page, theme: 'dark' | 'light') => {
  await installMockElectronBridge(page)

  let state = createState(theme)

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

  // 「额外消耗」账本（docs/specs/relay-health-and-waste B1）：mock 桥上没有 fetchTurnWasteLedger，api 回落到 fetch。
  // 只用今天、昨天两天：日期列显示「Today / Yesterday」，截图不随日历日期漂移。
  await page.route('**/api/turn-waste**', async (route) => {
    await route.fulfill({ json: createWasteFixture() })
  })

  // 「全部 Claude 用量」视图：mock 桥上没有 getClaudeUsage，api 回落到 fetch，这里喂固定数据。
  // 区间固定，不跟请求里由「今天」算出的 from/to 走，否则每过一天截图的横轴就漂一格。
  await page.route('**/api/claude-usage**', async (route) => {
    const providers = new URL(route.request().url()).searchParams.getAll('provider')
    await route.fulfill({ json: createUsageFixture('2026-09-29', '2026-10-28', providers) })
  })
}

const localDayKey = (offset: number) => {
  const now = new Date()
  const date = new Date(now.getFullYear(), now.getMonth(), now.getDate() - offset)
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
}

const createWasteFixture = () => {
  const bucket = (offset: number, relayKey: string, relayLabel: string, provider: 'claude' | 'codex', patch: Record<string, number>) => ({
    day: localDayKey(offset),
    provider,
    relayKey,
    relayLabel,
    turns: 1,
    disconnects: 0,
    turnResends: 0,
    sessionRestarts: 0,
    cacheRewriteCount: 0,
    cacheRewriteTokens: 0,
    ...patch,
  })
  return [
    bucket(1, 'claude|https://duck.example', 'duck', 'claude', { disconnects: 4, cacheRewriteCount: 1, cacheRewriteTokens: 42_000 }),
    bucket(0, 'claude|https://duck.example', 'duck', 'claude', { disconnects: 2 }),
    bucket(0, 'claude|https://relay-b.example', 'RELAY-B', 'claude', { disconnects: 17, turnResends: 2, sessionRestarts: 1, cacheRewriteCount: 3, cacheRewriteTokens: 156_000 }),
    bucket(1, 'codex|cli-default', '', 'codex', { turnResends: 1 }),
  ]
}

/**
 * 与 shared/schema.ts 的 claudeUsageResponseSchema 同形。四个项目 + 其他，足够画出堆叠、
 * 图例折叠与表格的次要列；日期写死，截图不随"今天"漂移。
 */
const createUsageFixture = (from: string, to: string, requested: string[] = []) => {
  // 没带 provider = 全部来源；只选 Codex / Gemini 时不带 Claude（没有费用）
  const onlyOthers = requested.length > 0 && !requested.includes('claude')
  const projects = ['kubi', 'score-card-game', 'TaleCity', '(temp)']
  const daily: Record<string, Record<string, number>> = {}
  const tokens: Record<string, Record<string, number>> = {}
  const prompts: Record<string, Record<string, number>> = {}
  const chars: Record<string, Record<string, number>> = {}
  for (let offset = 0; offset < 14; offset += 1) {
    const day = `2026-10-${String(14 + offset).padStart(2, '0')}`
    daily[day] = { kubi: 420 + offset * 37, 'score-card-game': 180 + (offset % 4) * 60, TaleCity: offset % 3 === 0 ? 90 : 0, '(temp)': 12 }
    tokens[day] = { kubi: 300_000_000, 'score-card-game': 120_000_000, TaleCity: 40_000_000, '(temp)': 2_000_000 }
    prompts[day] = { kubi: 80 + offset, 'score-card-game': 55, TaleCity: 12 }
    chars[day] = { kubi: 24_000, 'score-card-game': 15_000, TaleCity: 3_000 }
  }
  const claudeRows = [
    { id: 'kubi', path: 'D:\\Git\\demo-alpha', costUsd: 11_790, tokens: 8_670_000_000, outputTokens: 120_000_000, costByFamily: { opus: 9_500, fable: 1_900, sonnet: 390 }, sessions: 976, prompts: 3_243, promptChars: 8_400_000, lastUsedAt: '2026-10-27T11:26:00.000Z' },
    { id: 'score-card-game', path: 'D:\\Git\\demo-beta', costUsd: 7_405, tokens: 5_150_000_000, outputTokens: 60_000_000, costByFamily: { opus: 4_900, fable: 1_400, sonnet: 960, haiku: 145 }, sessions: 777, prompts: 2_479, promptChars: 6_500_000, lastUsedAt: '2026-10-27T10:52:00.000Z' },
    { id: 'TaleCity', path: 'D:\\Git\\demo-gamma', costUsd: 1_210, tokens: 913_100_000, outputTokens: 9_000_000, costByFamily: { opus: 1_210 }, sessions: 41, prompts: 209, promptChars: 1_600_000, lastUsedAt: '2026-10-16T08:44:00.000Z' },
    { id: '(temp)', path: null, costUsd: 168, tokens: 28_000_000, outputTokens: 400_000, costByFamily: { sonnet: 168 }, sessions: 9, prompts: 0, promptChars: 0, lastUsedAt: '2026-10-20T01:00:00.000Z' },
  ]
  // Codex / Gemini 在各项目上的 token（没有费用字段：它们没有价格表）
  const otherTokens: Record<string, { codex: number; gemini: number }> = {
    kubi: { codex: 2_900_000_000, gemini: 410_000_000 },
    'score-card-game': { codex: 1_100_000_000, gemini: 0 },
    TaleCity: { codex: 0, gemini: 90_000_000 },
    '(temp)': { codex: 0, gemini: 0 },
  }
  const rows = claudeRows
    .map((row) => {
      const other = otherTokens[row.id]!
      const claudeTokens = onlyOthers ? 0 : row.tokens
      const split = { claude: claudeTokens, codex: other.codex, gemini: other.gemini }
      const picked = requested.length === 0 ? split : Object.fromEntries(Object.entries(split).filter(([key]) => requested.includes(key)))
      const tokensByProvider = Object.fromEntries(Object.entries(picked).filter(([, value]) => value > 0))
      const tokens = Object.values(tokensByProvider).reduce((sum, value) => sum + value, 0)
      return {
        ...row,
        costUsd: onlyOthers ? 0 : row.costUsd,
        costByFamily: onlyOthers ? {} : row.costByFamily,
        tokens,
        tokensByProvider,
      }
    })
    .filter((row) => row.tokens > 0)
    .sort((left, right) => right.tokens - left.tokens)
  const total = rows.reduce((sum, row) => sum + row.costUsd, 0)
  const totalTokens = rows.reduce((sum, row) => sum + row.tokens, 0)
  const byProvider = Object.fromEntries(
    (['claude', 'codex', 'gemini'] as const)
      .filter((key) => requested.length === 0 || requested.includes(key))
      .map((key) => [
        key,
        {
          tokens: rows.reduce((sum, row) => sum + ((row.tokensByProvider as Record<string, number>)[key] ?? 0), 0),
          outputTokens: 1_000_000,
          costUsd: key === 'claude' ? total : 0,
          sessions: key === 'claude' ? 1_803 : key === 'codex' ? 312 : 44,
        },
      ])
      .filter(([, value]) => (value as { tokens: number }).tokens > 0),
  )
  return {
    from,
    to,
    kpi: {
      totalCostUsd: total,
      activeDays: 14,
      dailyAverageCostUsd: total / 14,
      totalTokens,
      outputTokens: rows.reduce((sum, row) => sum + row.outputTokens, 0),
      sessions: rows.reduce((sum, row) => sum + row.sessions, 0),
      projects: rows.length,
      topProject: rows[0]?.id ?? null,
      topProjectShare: rows[0] ? rows[0].tokens / totalTokens : 0,
    },
    daily: { cost: daily, tokens, prompts, promptChars: chars },
    projects: rows.map((row) => ({ ...row, share: row.tokens / totalTokens })),
    shareBasis: 'tokens',
    byProvider,
    colorOrder: projects,
    span: { from: '2026-09-01', to: '2026-10-28' },
    scan: { scanning: false, done: 120, total: 120, lastScanAt: '2026-10-28T11:27:20.000Z', error: null },
  }
}

const openClaudeUsageView = async (page: Page) => {
  const shell = page.locator('[data-stats-card-shell]').first()
  await expect(shell).toBeVisible()
  await shell.locator('[data-picker="view"] .stats-range-button', { hasText: 'All usage' }).click()
  const view = shell.locator('[data-claude-usage]')
  await expect(view).toBeVisible()
  await expect(view.locator('.usage-kpis .stats-tile')).toHaveCount(5)
  await expect(view.locator('.usage-chart rect.usage-bar-segment').first()).toBeVisible()
  return { shell, view }
}

/**
 * 数**真实的日子**而不是周列数。列数取决于范围首日是周几，会随"今天"漂移：90 天既可能
 * 排成 13 列也可能排成 14 列，钉死一个值的断言过几天就自己红了（2026-08-21 实测：写死
 * 的 14 变成了 13）。非空格子数恒等于所选天数。
 */
// 只有真实的日子带 title（tooltip）：补位格是 aria-hidden 的空格，图例格也没有 title。
const realDayCells = (card: Locator) => card.locator('.stats-heatmap-cell[title]')

const openStatsCard = async (page: Page) => {
  const card = page.locator('[data-stats-card]').first()
  await expect(card).toBeVisible()
  // The first metrics pass runs in an idle callback, so wait for real content
  // rather than the loading placeholder before snapshotting.
  await expect(card).not.toHaveClass(/is-loading/)
  await expect(card.locator('.stats-heatmap-cell').first()).toBeVisible()
  return card
}

for (const theme of ['light', 'dark'] as const) {
  test(`stats card renders its heatmap and usage block in the ${theme} theme`, async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 })
    await installMockApis(page, theme)
    await page.goto(appUrl)

    const card = await openStatsCard(page)

    // The card opens on the one-year range: 365 days padded to whole weeks.
    await expect(realDayCells(card)).toHaveCount(365)
    await expect(card.locator('.stats-heatmap-cell[data-level="4"]').first()).toBeVisible()
    await expect(card.locator('.stats-tile')).toHaveCount(4)
    await expect(card.locator('.stats-peak-fill')).toBeVisible()
    await expect(card.locator('.stats-provider-chip')).toHaveCount(2)

    // 用量口径改过一次（SPEC Slice 5）：以前这行是「仅统计当前打开的会话」的免责声明。
    // 只靠截图比对守不住它——这行是小灰字，改动落在 maxDiffPixelRatio 的容差里。
    await expect(card.locator('.stats-tokens-hint')).toHaveText(
      'Includes archived sessions (latest 50 per workspace) · 1 of them has no usage record',
    )

    await expect(card).toHaveScreenshot(`stats-card-${theme}.png`, { maxDiffPixelRatio: 0.01 })
  })
}

// docs/specs/relay-health-and-waste B1：按中转站合计（坑的排前面）+ 按天拆开。
for (const theme of ['light', 'dark'] as const) {
  test(`stats card lists extra spend by relay and by day in the ${theme} theme`, async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 })
    await installMockApis(page, theme)
    await page.goto(appUrl)

    const card = await openStatsCard(page)
    const waste = card.locator('[data-stats-waste]')
    await waste.scrollIntoViewIfNeeded()

    await expect(waste.locator('.stats-waste-summary')).toHaveText(
      '23 503/disconnect retries · 3 full-turn resends · 1 session restart · cache rewritten 4× (~198k tokens)',
    )
    // 合计 3 行（RELAY-B 最坑排第一）+ 今天 2 行 + 昨天 2 行。
    await expect(waste.locator('tbody tr')).toHaveCount(7)
    await expect(waste.locator('tbody tr').first().locator('.stats-waste-relay-name')).toHaveText('RELAY-B')
    await expect(waste.locator('tbody tr.is-total').nth(2).locator('.stats-waste-relay-name')).toHaveText(
      'CLI built-in config',
    )
    await expect(waste.locator('tbody tr').nth(3).locator('.stats-waste-day')).toHaveText('Today')

    await expect(waste).toHaveScreenshot(`stats-waste-${theme}.png`, { maxDiffPixelRatio: 0.01 })

    await waste.locator('[data-picker="waste-range"] .stats-range-button', { hasText: '30d' }).click()
    await expect(waste.locator('[data-picker="waste-range"] .stats-range-button.is-active')).toHaveText('30d')
    await expect(waste.locator('tbody tr')).toHaveCount(7)
  })
}

test('switching the range redraws the calendar without losing the card', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 })
  await installMockApis(page, 'dark')
  await page.goto(appUrl)

  const card = await openStatsCard(page)
  await expect(realDayCells(card)).toHaveCount(365)

  await card.locator('.stats-range-button', { hasText: 'Last 3 months' }).click()

  await expect(realDayCells(card)).toHaveCount(90)
  // 范围组里才有"当前选中"这个概念；口径切换器复用同一套按钮皮肤，不限定组会命中两个。
  await expect(card.locator('[data-picker="range"] .stats-range-button.is-active')).toHaveText(
    'Last 3 months',
  )
  await expect(card).not.toHaveClass(/is-loading/)
})

test('the calendar can be repainted by session count', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 })
  await installMockApis(page, 'dark')
  await page.goto(appUrl)

  const card = await openStatsCard(page)
  const metricPicker = card.locator('[data-picker="metric"]')

  await expect(metricPicker.locator('.stats-range-button.is-active')).toHaveText('Messages')

  await metricPicker.locator('.stats-range-button', { hasText: 'Sessions' }).click()

  await expect(metricPicker.locator('.stats-range-button.is-active')).toHaveText('Sessions')
  // 切口径不重算，只换读哪个等级字段 —— 日历必须原地还在，且仍有着色的格子。
  await expect(realDayCells(card)).toHaveCount(365)
  await expect(card.locator('.stats-heatmap-cell[data-level="4"]').first()).toBeVisible()
  await expect(card).not.toHaveClass(/is-loading/)
})

test('a narrow card keeps the calendar inside its bounds', async ({ page }) => {
  await page.setViewportSize({ width: 560, height: 900 })
  await installMockApis(page, 'light')
  await page.goto(appUrl)

  const card = await openStatsCard(page)

  const overflow = await card.evaluate((node) => {
    const scroller = node.querySelector('.stats-heatmap-scroll')
    return {
      cardRight: Math.round(node.getBoundingClientRect().right),
      scrollerRight: Math.round(scroller?.getBoundingClientRect().right ?? 0),
      clipsOverflow: scroller ? getComputedStyle(scroller).overflowX !== 'visible' : false,
      cellWidth: Math.round(
        node.querySelector('.stats-heatmap-cell')?.getBoundingClientRect().width ?? 0,
      ),
    }
  })

  // The calendar must stay inside the card. It gets there by shrinking the cells
  // (pure CSS, no ResizeObserver), and only falls back to scrolling below the floor.
  expect(overflow.scrollerRight).toBeLessThanOrEqual(overflow.cardRight)
  expect(overflow.clipsOverflow).toBe(true)
  expect(overflow.cellWidth).toBeGreaterThanOrEqual(8)
  expect(overflow.cellWidth).toBeLessThan(20)

  await expect(card).toHaveScreenshot('stats-card-narrow-light.png', { maxDiffPixelRatio: 0.01 })
})

for (const theme of ['light', 'dark'] as const) {
  test(`the all-usage view renders KPIs, chart, provider filter and table in the ${theme} theme`, async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 1000 })
    await installMockApis(page, theme)
    await page.goto(appUrl)

    const { view } = await openClaudeUsageView(page)

    await expect(view.locator('[data-picker="usage-preset"] .stats-range-button.is-active')).toHaveText('Last 30 days')
    await expect(view.locator('.usage-kpis .stats-tile-value').first()).toHaveText('$20,573')
    // 四个项目各一色，图例里没有「其他」（colorOrder 覆盖了全部）
    await expect(view.locator('.usage-legend-item')).toHaveCount(4)
    await expect(view.locator('.usage-table tbody tr')).toHaveCount(4)
    await expect(view.locator('.usage-table tbody tr').nth(3).locator('.usage-project-name')).toHaveText('Temp folders')
    await expect(view.locator('.usage-status')).toHaveText(/Updated \d{2}:\d{2}:\d{2}/)

    // 来源筛选条：默认「全部」，每个来源带自己的 token 数；表里有「来源」占比列
    const providerPicker = view.locator('[data-picker="usage-provider"]')
    await expect(providerPicker.locator('.stats-range-button.is-active')).toHaveText('All')
    await expect(providerPicker.locator('.stats-range-button', { hasText: 'Codex' })).toContainText('4.00B')
    await expect(view.locator('.usage-table tbody tr').first().locator('.usage-models').first()).toContainText('Codex')

    // 悬停柱子弹出当天明细（提示框绝对定位在图表容器内，不用 fixed）
    await view.locator('.usage-hit').nth(3).hover()
    await expect(view.locator('.usage-tooltip')).toBeVisible()
    await expect(view.locator('.usage-tooltip')).toContainText('2026-10-17')

    // 切口径不换色、不重拉：图例顺序不变
    await view.locator('[data-picker="usage-metric"] .stats-range-button', { hasText: 'Prompts' }).click()
    await expect(view.locator('.usage-legend-item').first()).toHaveText('kubi')
    await view.locator('[data-picker="usage-metric"] .stats-range-button', { hasText: 'Cost' }).click()
    await page.mouse.move(5, 5)
    await expect(view.locator('.usage-tooltip')).toHaveCount(0)

    await expect(view).toHaveScreenshot(`stats-card-usage-${theme}.png`, { maxDiffPixelRatio: 0.01 })
  })
}

test('the all-usage view folds columns on a narrow card instead of overflowing', async ({ page }) => {
  await page.setViewportSize({ width: 560, height: 1000 })
  await installMockApis(page, 'light')
  await page.goto(appUrl)

  const { shell, view } = await openClaudeUsageView(page)

  const layout = await view.evaluate((node) => {
    const scroller = node.querySelector('.usage-table-scroll') as HTMLElement | null
    const modelsHeader = node.querySelector('th.usage-col-models') as HTMLElement | null
    const chart = node.querySelector('.usage-chart') as SVGElement | null
    return {
      viewRight: Math.round(node.getBoundingClientRect().right),
      chartRight: Math.round(chart?.getBoundingClientRect().right ?? 0),
      kpiColumns: getComputedStyle(node.querySelector('.usage-kpis') as HTMLElement).gridTemplateColumns.split(' ').length,
      modelsHidden: modelsHeader ? getComputedStyle(modelsHeader).display === 'none' : false,
      tableClips: scroller ? getComputedStyle(scroller).overflowX !== 'visible' : false,
    }
  })

  expect(layout.chartRight).toBeLessThanOrEqual(layout.viewRight)
  expect(layout.kpiColumns).toBeLessThanOrEqual(3)
  expect(layout.modelsHidden).toBe(true)
  expect(layout.tableClips).toBe(true)
  await expect(shell).toHaveScreenshot('stats-card-usage-narrow-light.png', { maxDiffPixelRatio: 0.01 })
})

test('picking Codex only drops cost and prompt metrics instead of showing fake zeros', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 1000 })
  await installMockApis(page, 'light')
  await page.goto(appUrl)

  const { view } = await openClaudeUsageView(page)
  const requested = page.waitForRequest((request) => request.url().includes('/api/claude-usage') && request.url().includes('provider=codex'))
  await view.locator('[data-picker="usage-provider"] .stats-range-button', { hasText: 'Codex' }).click()
  const url = new URL((await requested).url())
  expect(url.searchParams.getAll('provider')).toEqual(['codex'])

  // 没有 Claude：费用格是破折号并说明原因，口径选择器收起，表里的费用列也是破折号
  await expect(view.locator('.usage-kpis .stats-tile-value').first()).toHaveText('—')
  await expect(view.locator('.usage-kpis .stats-tile-sub').first()).toHaveText('Only Claude is priced')
  await expect(view.locator('[data-picker="usage-metric"]')).toBeHidden()
  await expect(view.locator('.usage-table tbody tr').first().locator('td.usage-num').nth(1)).toHaveText('—')
  await expect(view.locator('.usage-table thead')).toContainText('Share (tokens)')
})

for (const theme of ['dark','light'] as const) {
  test(`usage exposes Pi only when it has run, with a token-only filter in ${theme}`,async ({page})=>{
    await page.setViewportSize({width: theme==='dark' ? 1280 : 560,height:1000})
    await installMockApis(page,theme)
    await page.route('**/api/claude-usage**',async route=>{
      const providers = new URL(route.request().url()).searchParams.getAll('provider')
      const data = createUsageFixture('2026-09-29','2026-10-28', providers)
      await route.fulfill({json:{...data,hasPiUsage:true,byProvider:{...data.byProvider,
        pi:{tokens:31000,outputTokens:1000,costUsd:0,sessions:2}}}})
    })
    await page.goto(appUrl)
    const { view } = await openClaudeUsageView(page)
    const picker = view.locator('[data-picker="usage-provider"]')
    const pi = picker.locator('button',{hasText:'Pi'})
    await expect(pi).toBeVisible()
    const requested = page.waitForRequest(r=>r.url().includes('/api/claude-usage')&&new URL(r.url()).searchParams.getAll('provider').join(',')==='pi')
    await pi.click()
    await requested
    await expect(view.locator('[data-picker="usage-metric"]')).toBeHidden()
    await expect(pi).toHaveClass(/is-active/)
    await page.mouse.move(1,1)
    await expect(picker).toHaveScreenshot(`pi-usage-${theme}.png`)
  })
}

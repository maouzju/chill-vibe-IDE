import { expect, test, type Page } from '@playwright/test'
import { installMockElectronBridge } from './electron-bridge.ts'
import { createPlaywrightState } from './playwright-state.ts'
import { appUrl } from './playwright-app-url.ts'
import type { AppState, ChatRequest } from '../shared/schema.ts'

const createSeededState = (theme: 'dark' | 'light' = 'dark'): AppState =>
  createPlaywrightState({
    version: 1 as const,
    settings: {
      language: 'zh-CN',
      theme,
      providerProfiles: {
        claude: {
          activeProfileId: 'p-alpha',
          profiles: [
            {
              id: 'p-alpha',
              name: 'Endpoint Alpha',
              apiKey: 'sk-alpha',
              baseUrl: 'https://alpha.example.com',
            },
            {
              id: 'p-beta',
              name: 'Endpoint Beta',
              apiKey: 'sk-beta',
              baseUrl: 'https://beta.example.com',
            },
          ],
        },
        codex: {
          activeProfileId: 'p-codex-1',
          profiles: [
            {
              id: 'p-codex-1',
              name: 'Codex Primary',
              apiKey: 'sk-codex-1',
              baseUrl: 'https://codex-a.example.com',
            },
          ],
        },
        gemini: {
          activeProfileId: '',
          profiles: [],
        },
      },
    },
    updatedAt: new Date().toISOString(),
    columns: [
      {
        id: 'col-1',
        title: 'Demo',
        provider: 'claude' as const,
        workspacePath: 'C:/demo-workspace',
        model: 'claude-opus-5',
        cards: [
          {
            id: 'card-1',
            title: 'Chat',
            status: 'idle' as const,
            size: 560,
            provider: 'claude' as const,
            model: 'claude-opus-5',
            reasoningEffort: 'high',
            draft: '',
            messages: [],
          },
        ],
      },
    ],
  })

// Procedural 64x64 pixel art: Pelican riding a vintage bicycle
const buildPelicanBicycle64 = (): string[] => {
  const grid = Array.from({ length: 64 }, () => Array.from({ length: 64 }, () => '.'))
  const set = (x: number, y: number, ch: string) => {
    const ix = Math.round(x)
    const iy = Math.round(y)
    if (ix >= 0 && ix < 64 && iy >= 0 && iy < 64) grid[iy]![ix] = ch
  }
  const circle = (cx: number, cy: number, r: number, ch: string, fill = true) => {
    for (let y = Math.floor(cy - r); y <= Math.ceil(cy + r); y += 1) {
      for (let x = Math.floor(cx - r); x <= Math.ceil(cx + r); x += 1) {
        const d = Math.hypot(x - cx, y - cy)
        if (fill ? d <= r : Math.abs(d - r) <= 1.1) set(x, y, ch)
      }
    }
  }
  const line = (x0: number, y0: number, x1: number, y1: number, ch: string, thick = 1) => {
    const steps = Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0)) * 2 + 1
    for (let i = 0; i <= steps; i += 1) {
      const t = i / steps
      const px = x0 + (x1 - x0) * t
      const py = y0 + (y1 - y0) * t
      for (let dy = -Math.floor(thick / 2); dy <= Math.floor(thick / 2); dy += 1) {
        for (let dx = -Math.floor(thick / 2); dx <= Math.floor(thick / 2); dx += 1) {
          set(px + dx, py + dy, ch)
        }
      }
    }
  }

  // Sky clouds & road
  circle(14, 12, 4, 'C', true)
  circle(19, 11, 5, 'C', true)
  circle(24, 13, 3.5, 'C', true)
  for (let x = 2; x < 62; x += 1) {
    set(x, 58, 'G')
    set(x, 59, 'G')
  }

  // Bicycle wheels (coral vintage bike)
  circle(18, 48, 9, 'D', false)
  circle(18, 48, 7.5, 'S', false)
  circle(18, 48, 2, 'S', true)
  circle(46, 48, 9, 'D', false)
  circle(46, 48, 7.5, 'S', false)
  circle(46, 48, 2, 'S', true)
  // Spokes
  for (const cx of [18, 46]) {
    line(cx - 7, 48, cx + 7, 48, 'S', 1)
    line(cx, 41, cx, 55, 'S', 1)
  }
  // Bike frame
  line(18, 48, 31, 47, 'R', 2)
  line(31, 47, 42, 34, 'R', 2)
  line(18, 48, 26, 35, 'R', 2)
  line(26, 35, 42, 34, 'R', 2)
  line(46, 48, 40, 29, 'R', 2)
  line(38, 29, 44, 28, 'D', 2) // handlebars
  line(23, 34, 29, 34, 'D', 2) // saddle

  // Pelican body & wing
  circle(27, 29, 8.5, 'W', true)
  circle(25, 31, 6.5, 'H', true)
  circle(28, 28, 5, 'W', true)
  // Neck & head
  line(32, 26, 36, 17, 'W', 5)
  circle(36, 15, 5, 'W', true)
  // Iconic big yellow-orange pelican beak & pouch
  for (let y = 14; y <= 23; y += 1) {
    const span = y <= 17 ? 14 : Math.max(4, 15 - (y - 17) * 2)
    for (let x = 39; x < 39 + span; x += 1) {
      set(x, y, y <= 16 ? 'O' : 'Y')
    }
  }
  // Eye + scarf fluttering
  set(36, 14, 'D')
  set(37, 14, 'D')
  line(22, 23, 10, 21, 'B', 2)
  line(22, 25, 13, 25, 'B', 2)
  // Leg on pedal
  line(29, 36, 31, 46, 'O', 2)

  return grid.map((row) => row.join(''))
}

// Procedural 32x32 pixel art: Slytherin wizard-robe penguin
const buildSlytherinPenguin32 = (): string[] => {
  const grid = Array.from({ length: 32 }, () => Array.from({ length: 32 }, () => '.'))
  const set = (x: number, y: number, ch: string) => {
    const ix = Math.round(x)
    const iy = Math.round(y)
    if (ix >= 0 && ix < 32 && iy >= 0 && iy < 32) grid[iy]![ix] = ch
  }
  const fillEllipse = (cx: number, cy: number, rx: number, ry: number, ch: string) => {
    for (let y = Math.floor(cy - ry); y <= Math.ceil(cy + ry); y += 1) {
      for (let x = Math.floor(cx - rx); x <= Math.ceil(cx + rx); x += 1) {
        if (((x - cx) / rx) ** 2 + ((y - cy) / ry) ** 2 <= 1) set(x, y, ch)
      }
    }
  }

  // Wizard robe cloak (emerald & dark forest green)
  fillEllipse(16, 22, 8.5, 8.5, 'E')
  fillEllipse(16, 23, 6.5, 7, 'G')
  // White penguin belly peek
  fillEllipse(16, 22, 3.8, 5.2, 'W')
  // Slytherin emerald + silver striped scarf
  for (let x = 10; x <= 22; x += 1) {
    set(x, 15, x % 3 === 0 ? 'S' : 'L')
    set(x, 16, x % 3 === 0 ? 'S' : 'E')
  }
  for (let y = 17; y <= 23; y += 1) {
    set(19, y, y % 2 === 0 ? 'S' : 'L')
    set(20, y, y % 2 === 0 ? 'S' : 'E')
  }
  // Penguin head
  fillEllipse(16, 11, 5.8, 5, 'K')
  fillEllipse(14, 11, 2.2, 2.2, 'W')
  fillEllipse(18, 11, 2.2, 2.2, 'W')
  set(14, 11, 'K')
  set(18, 11, 'K')
  set(13, 10, 'W')
  set(17, 10, 'W')
  // Cute orange beak
  set(15, 13, 'O')
  set(16, 13, 'O')
  set(17, 13, 'O')
  set(16, 14, 'O')
  // Pointed wizard hat with Slytherin silver band
  for (let x = 8; x <= 24; x += 1) set(x, 7, 'K')
  for (let y = 2; y <= 6; y += 1) {
    const half = Math.max(1, y - 1)
    for (let x = 16 - half; x <= 16 + half; x += 1) {
      set(x, y, y === 6 ? 'L' : 'K')
    }
  }
  // Little magic wand with glowing spark
  for (let i = 0; i < 6; i += 1) set(23 + i, 21 - i, 'B')
  set(29, 15, 'Y')
  set(28, 14, 'S')
  set(30, 14, 'S')
  // Orange webbed feet
  set(12, 29, 'O')
  set(13, 29, 'O')
  set(14, 29, 'O')
  set(18, 29, 'O')
  set(19, 29, 'O')
  set(20, 29, 'O')

  return grid.map((row) => row.join(''))
}

// Cozy Animal Crossing diorama scene with cottage, fruit tree, and TWO cute animal villagers!
const TRIO_GOOD_JSON = JSON.stringify({
  scene3d: {
    title: '动森海岛茶摊与小动物',
    parts: [
      // Island lawn base + sandy rim + stone path
      { kind: 'cylinder', pos: [0, -1.1, 0], rot: [0, 0, 0], scale: [4.8, 0.42, 4.4], color: '#86efac' },
      { kind: 'torus', pos: [0, -1.25, 0], rot: [1.57, 0, 0], scale: [4.7, 4.3, 0.42], color: '#fde68a' },
      { kind: 'cylinder', pos: [0.1, -0.88, 1.35], rot: [0, 0, 0], scale: [0.55, 0.08, 0.42], color: '#e2e8f0' },
      { kind: 'cylinder', pos: [0.55, -0.88, 1.75], rot: [0, 0, 0], scale: [0.46, 0.08, 0.36], color: '#e2e8f0' },
      // Cozy pastel cottage (cream walls, coral pitched roof, chimney + smoke puffs)
      { kind: 'box', pos: [-0.45, -0.32, -0.45], rot: [0, 0.15, 0], scale: [1.95, 1.25, 1.65], color: '#fef9c3' },
      { kind: 'cone', pos: [-0.45, 0.78, -0.45], rot: [0, 0.93, 0], scale: [2.75, 1.15, 2.35], color: '#fb7185' },
      { kind: 'cylinder', pos: [0.18, 1.08, -0.85], rot: [0, 0, 0], scale: [0.36, 0.72, 0.36], color: '#fdba74' },
      { kind: 'sphere', pos: [0.22, 1.65, -0.85], rot: [0, 0, 0], scale: [0.34, 0.32, 0.34], color: '#ffffff' },
      { kind: 'sphere', pos: [0.4, 1.98, -0.92], rot: [0, 0, 0], scale: [0.46, 0.4, 0.46], color: '#f8fafc' },
      // Cottage arched door, glowing porch lamp, sky-blue windows, awning
      { kind: 'box', pos: [-0.35, -0.48, 0.42], rot: [0, 0.15, 0], scale: [0.48, 0.78, 0.14], color: '#d97706' },
      { kind: 'sphere', pos: [0.02, -0.08, 0.5], rot: [0, 0, 0], scale: [0.2, 0.2, 0.2], color: '#fef08a', emissive: '#fde047' },
      { kind: 'box', pos: [-0.98, -0.22, 0.32], rot: [0, 0.15, 0], scale: [0.44, 0.44, 0.14], color: '#7dd3fc' },
      { kind: 'box', pos: [0.22, -0.22, 0.46], rot: [0, 0.15, 0], scale: [0.44, 0.44, 0.14], color: '#7dd3fc' },
      { kind: 'box', pos: [-0.35, 0.04, 0.56], rot: [0.35, 0.15, 0], scale: [0.85, 0.12, 0.45], color: '#60a5fa' },
      // Plump fruit tree with red apples
      { kind: 'cylinder', pos: [-1.75, -0.48, 0.55], rot: [0, 0, 0], scale: [0.28, 0.92, 0.28], color: '#b45309' },
      { kind: 'sphere', pos: [-1.75, 0.28, 0.55], rot: [0, 0, 0], scale: [1.3, 1.15, 1.3], color: '#4ade80' },
      { kind: 'sphere', pos: [-1.42, 0.55, 0.32], rot: [0, 0, 0], scale: [0.82, 0.74, 0.82], color: '#86efac' },
      { kind: 'sphere', pos: [-1.42, 0.18, 1.12], rot: [0, 0, 0], scale: [0.22, 0.22, 0.22], color: '#ef4444' },
      { kind: 'sphere', pos: [-2.1, 0.35, 0.95], rot: [0, 0, 0], scale: [0.22, 0.22, 0.22], color: '#ef4444' },
      // Tea stall table + pastel umbrella on the right
      { kind: 'cylinder', pos: [1.35, -0.68, -0.15], rot: [0, 0, 0], scale: [0.85, 0.12, 0.85], color: '#fed7aa' },
      { kind: 'cylinder', pos: [1.35, -0.84, -0.15], rot: [0, 0, 0], scale: [0.16, 0.36, 0.16], color: '#b45309' },
      { kind: 'cylinder', pos: [1.35, -0.12, -0.15], rot: [0, 0, 0], scale: [0.08, 1.15, 0.08], color: '#f59e0b' },
      { kind: 'cone', pos: [1.35, 0.52, -0.15], rot: [0, 0, 0], scale: [1.45, 0.42, 1.45], color: '#f9a8d4' },
      // Cute Animal Villager #1: Cream chibi cat wearing mint sweater
      { kind: 'cylinder', pos: [0.78, -0.64, 0.72], rot: [0, 0, 0], scale: [0.38, 0.46, 0.36], color: '#6ee7b7' },
      { kind: 'sphere', pos: [0.78, -0.22, 0.72], rot: [0, 0, 0], scale: [0.54, 0.5, 0.52], color: '#fef3c7' },
      { kind: 'cone', pos: [0.62, 0.06, 0.72], rot: [0, 0, 0.22], scale: [0.18, 0.24, 0.16], color: '#fde68a' },
      { kind: 'cone', pos: [0.94, 0.06, 0.72], rot: [0, 0, -0.22], scale: [0.18, 0.24, 0.16], color: '#fde68a' },
      // Cute Animal Villager #2: Chibi brown teddy bear in sky-blue vest
      { kind: 'cylinder', pos: [1.48, -0.64, 0.85], rot: [0, 0, 0], scale: [0.4, 0.46, 0.38], color: '#7dd3fc' },
      { kind: 'sphere', pos: [1.48, -0.22, 0.85], rot: [0, 0, 0], scale: [0.56, 0.52, 0.52], color: '#d97706' },
      { kind: 'sphere', pos: [1.28, 0.04, 0.85], rot: [0, 0, 0], scale: [0.18, 0.18, 0.18], color: '#b45309' },
      { kind: 'sphere', pos: [1.68, 0.04, 0.85], rot: [0, 0, 0], scale: [0.18, 0.18, 0.18], color: '#b45309' },
      // Flower bed blossoms & red mailbox
      { kind: 'sphere', pos: [-0.95, -0.8, 1.2], rot: [0, 0, 0], scale: [0.24, 0.24, 0.24], color: '#f9a8d4' },
      { kind: 'sphere', pos: [-0.68, -0.8, 1.38], rot: [0, 0, 0], scale: [0.22, 0.22, 0.22], color: '#fde047' },
      { kind: 'sphere', pos: [-1.2, -0.8, 1.35], rot: [0, 0, 0], scale: [0.22, 0.22, 0.22], color: '#c4b5fd' },
      { kind: 'cylinder', pos: [0.42, -0.68, 0.96], rot: [0, 0, 0], scale: [0.1, 0.5, 0.1], color: '#b45309' },
      { kind: 'box', pos: [0.42, -0.4, 0.96], rot: [0, 0.25, 0], scale: [0.28, 0.22, 0.36], color: '#ef4444' },
    ],
  },
  sprites: [
    {
      title: '骑自行车的鹈鹕',
      width: 64,
      height: 64,
      palette: {
        '.': 'transparent',
        C: '#e0f2fe',
        G: '#86efac',
        D: '#1e293b',
        S: '#cbd5e1',
        R: '#fb7185',
        W: '#f8fafc',
        H: '#e2e8f0',
        O: '#f97316',
        Y: '#facc15',
        B: '#38bdf8',
      },
      rows: buildPelicanBicycle64(),
    },
    {
      title: '蛇院魔法袍企鹅',
      width: 32,
      height: 32,
      palette: {
        '.': 'transparent',
        E: '#14532d',
        G: '#166534',
        L: '#22c55e',
        S: '#cbd5e1',
        K: '#1e293b',
        W: '#f8fafc',
        O: '#f97316',
        B: '#92400e',
        Y: '#fde047',
      },
      rows: buildSlytherinPenguin32(),
    },
  ],
})

const TRIO_WATERED_JSON = JSON.stringify({
  scene3d: {
    title: '简易房子',
    parts: [
      { kind: 'box', pos: [0, -0.5, 0], rot: [0, 0, 0], scale: [2.2, 0.2, 2.2], color: '#64748b' },
      { kind: 'box', pos: [0, 0.2, 0], rot: [0, 0, 0], scale: [1.2, 1.2, 1.2], color: '#94a3b8' },
    ],
  },
  sprites: [
    {
      title: '骑自行车的鹈鹕',
      width: 64,
      height: 64,
      palette: { '.': 'transparent', A: '#94a3b8' },
      rows: Array.from({ length: 48 }, () => '....' + 'A'.repeat(40) + '....'),
    },
    {
      title: '蛇院魔法袍企鹅',
      width: 32,
      height: 32,
      palette: { '.': 'transparent', G: '#166534' },
      rows: Array.from({ length: 32 }, (_, y) =>
        y > 6 && y < 26 ? '........GGGGGGGGGGGGGGGG........' : '.'.repeat(32),
      ),
    },
  ],
})

const buildSseBody = (content: string, usageTokens: number, reasoning = '') =>
  [
    ...(reasoning
      ? [`event: activity
data: ${JSON.stringify({ itemId: 'r-1', kind: 'reasoning', status: 'completed', text: reasoning })}

`]
      : []),
    `event: delta
data: ${JSON.stringify({ content })}

`,
    `event: done
data: ${JSON.stringify({ completion: 'terminal', usage: { used: usageTokens, costUsd: 0.018 } })}

`,
  ].join('')

const setupRoutes = async (
  page: Page,
  initialState: AppState,
  resolveResponseByProfile: (profileId: string) => { content: string; tokens: number; reasoning?: string },
) => {
  await installMockElectronBridge(page)
  const sentRequests: ChatRequest[] = []
  const streamBodies = new Map<string, string>()
  let streamSeq = 0

  await page.route('**/api/state', async (route) => {
    await route.fulfill({ json: initialState })
  })
  await page.route('**/api/state/snapshot', async (route) => {
    await route.fulfill({ status: 204 })
  })
  await page.route('**/api/providers', async (route) => {
    await route.fulfill({
      json: [
        { provider: 'claude', available: true, command: 'claude' },
        { provider: 'codex', available: true, command: 'codex' },
        { provider: 'gemini', available: true, command: 'gemini' },
      ],
    })
  })
  await page.route('**/api/setup/status', async (route) => {
    await route.fulfill({ json: { state: 'idle', logs: [] } })
  })
  await page.route('**/api/slash-commands', async (route) => {
    await route.fulfill({ json: [] })
  })
  await page.route('**/api/ollama/**', async (route) => {
    await route.fulfill({ status: 500, json: { error: 'ollama not installed' } })
  })
  await page.route('**/api/chat/message', async (route) => {
    const req = JSON.parse(route.request().postData() ?? '{}') as ChatRequest
    sentRequests.push(req)
    streamSeq += 1
    const streamId = `smart-compare-stream-${streamSeq}`
    const mock = resolveResponseByProfile(req.profileId ?? '')
    streamBodies.set(streamId, buildSseBody(mock.content, mock.tokens, mock.reasoning))
    await route.fulfill({ json: { streamId } })
  })
  await page.route('**/api/chat/stream/*', async (route) => {
    const url = route.request().url()
    const streamId = url.split('/').pop() ?? ''
    const body = streamBodies.get(streamId) ?? buildSseBody('{}', 0)
    await route.fulfill({
      status: 200,
      headers: {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache',
      },
      body,
    })
  })

  return { sentRequests }
}

test('Smart Compare renders clean 3-artwork gallery rows (Animal Crossing scene + 64x64 pelican + 32x32 penguin) and secondary detail modal', async ({
  page,
}, testInfo) => {
  await page.setViewportSize({ width: 1440, height: 960 })

  const { sentRequests } = await setupRoutes(page, createSeededState('dark'), (profileId) =>
    profileId === 'p-alpha'
      ? {
          content: TRIO_GOOD_JSON,
          tokens: 3420,
          reasoning: '先搭建柔和的动森微缩草坪与海岛茶摊，再补两只圆润小动物居民，接着精确绘制 64×64 鹈鹕与 32×32 蛇院企鹅。',
        }
      : {
          content: TRIO_WATERED_JSON,
          tokens: 1120,
          reasoning: '快速输出简易模型与色块。',
        },
  )

  await page.goto(appUrl)
  await page.getByRole('tab', { name: /接口|Providers|Routing/ }).click()
  await page.locator('#app-panel-routing .routing-sub-tab', { hasText: '智能对比' }).click()

  const shell = page.locator('.sc-shell')
  await expect(shell).toBeVisible()

  await shell.getByRole('button', { name: /开始对比 \(2\)/ }).click()
  await expect(shell.locator('.sc-row')).toHaveCount(2)
  await expect(shell.locator('.sc-3d-canvas')).toHaveCount(2)
  await expect(shell.locator('.sc-pixel-canvas')).toHaveCount(4)
  await expect(shell.getByText('3.4k tok')).toBeVisible()
  await expect(shell.getByText('1.1k tok')).toBeVisible()

  // Verify exact identical parameters + no-subagents across both endpoints
  expect(sentRequests).toHaveLength(2)
  const [reqA, reqB] = sentRequests
  expect(reqA!.profileId).toBe('p-alpha')
  expect(reqB!.profileId).toBe('p-beta')
  expect(reqA!.disableSubagents).toBe(true)
  expect(reqB!.disableSubagents).toBe(true)
  expect(reqA!.readOnly).toBe(true)
  expect(reqB!.readOnly).toBe(true)
  expect({ ...reqA, profileId: 'same' }).toEqual({ ...reqB, profileId: 'same' })

  await page.screenshot({ path: testInfo.outputPath('gallery-dark.png') })

  // Verify Blind mode hides endpoint names cleanly
  await shell.getByLabel('盲测').check()
  await expect(shell.locator('.sc-row-name').nth(0)).toHaveText('接口 A')
  await expect(shell.locator('.sc-row-name').nth(1)).toHaveText('接口 B')
  await shell.getByRole('button', { name: '揭晓名称' }).click()
  await expect(shell.locator('.sc-row-name').nth(0)).toHaveText('Endpoint Alpha')

  // Verify secondary detail modal shows thinking / raw output cleanly
  await shell.locator('.sc-row').first().getByRole('button', { name: '详情' }).click()
  const dialog = page.getByRole('dialog')
  await expect(dialog).toBeVisible()
  await dialog.getByRole('button', { name: '过程与思考' }).click()
  await expect(dialog).toContainText('动森微缩草坪')
  await page.screenshot({ path: testInfo.outputPath('detail-modal-dark.png') })
  await dialog.getByRole('button', { name: '关闭' }).click()
  await expect(dialog).toBeHidden()

  // Switch to light theme and capture gallery
  await page.getByRole('tab', { name: /设置|Settings/ }).click()
  await page.getByRole('button', { name: /浅色|Light/ }).click()
  await page.getByRole('tab', { name: /接口|Providers|Routing/ }).click()
  await expect(shell).toBeVisible()
  await page.screenshot({ path: testInfo.outputPath('gallery-light.png') })
})

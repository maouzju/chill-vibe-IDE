import { expect, test, type Locator, type Page } from '@playwright/test'

import { DEFAULT_CODEX_MODEL, GIT_TOOL_MODEL, TEXTEDITOR_TOOL_MODEL } from '../shared/models.ts'
import type { AppLanguage, GitChange, GitStatus } from '../shared/schema.ts'
import { installMockElectronBridge } from './electron-bridge.ts'
import { createPlaywrightState } from './playwright-state.ts'
import { appUrl } from './playwright-app-url.ts'

type ThemeName = 'dark' | 'light'

const selectModel = async (page: Page, trigger: Locator, label: string) => {
  if (label === 'Git') {
    const launcher = page.locator('.chat-empty-tool-button').filter({ hasText: label }).first()
    await expect(launcher).toBeVisible()
    await launcher.click()
    return
  }

  await trigger.click({ force: true })
  const option = page.locator('.model-dropdown-option').filter({ hasText: label }).first()
  await expect(option).toBeVisible()
  await option.click()
}

const createBaseGitStatus = (overrides: Record<string, unknown> = {}) => ({
  workspacePath: 'd:\\Git\\chill-vibe',
  isRepository: true,
  repoRoot: 'd:\\Git\\chill-vibe',
  branch: 'feature/git-tool-switch',
  upstream: 'origin/main',
  ahead: 0,
  behind: 1,
  hasConflicts: false,
  clean: false,
  summary: {
    staged: 0,
    unstaged: 1,
    untracked: 0,
    conflicted: 0,
  },
  changes: [
    {
      path: 'src/components/GitToolCard.tsx',
      kind: 'modified',
      stagedStatus: ' ',
      workingTreeStatus: 'M',
      staged: false,
      conflicted: false,
    },
  ],
  lastCommit: {
    hash: 'abc1234def5678',
    shortHash: 'abc1234',
    summary: 'Add git tool switch regression coverage',
    description: '',
    authorName: 'Alex',
    authoredAt: '2026-04-05T03:00:00.000Z',
  },
  ...overrides,
})

const createGitChange = (path: string, overrides: Partial<GitChange> = {}): GitChange => ({
  path,
  kind: 'modified',
  stagedStatus: ' ',
  workingTreeStatus: 'M',
  staged: false,
  conflicted: false,
  addedLines: 1,
  removedLines: 1,
  patch: `diff --git a/${path} b/${path}\n@@ -1 +1 @@\n-old line\n+new line`,
  ...overrides,
})

const summarizeChanges = (changes: GitChange[]) =>
  changes.reduce(
    (summary, change) => {
      if (change.conflicted) {
        summary.conflicted += 1
      }

      if (change.kind === 'untracked') {
        summary.untracked += 1
      } else if (change.workingTreeStatus !== ' ' && !change.conflicted) {
        summary.unstaged += 1
      }

      if (change.staged) {
        summary.staged += 1
      }

      return summary
    },
    {
      staged: 0,
      unstaged: 0,
      untracked: 0,
      conflicted: 0,
    },
  )

const createGitStatus = (changes: GitChange[], overrides: Partial<GitStatus> = {}): GitStatus =>
  createBaseGitStatus({
    changes,
    clean: changes.length === 0,
    summary: summarizeChanges(changes),
    ...overrides,
  }) as GitStatus

const applyStageState = (change: GitChange, staged: boolean): GitChange => {
  if (!staged) {
    return {
      ...change,
      staged: false,
      stagedStatus: ' ',
      workingTreeStatus: change.kind === 'untracked' ? '?' : 'M',
    }
  }

  return {
    ...change,
    staged: true,
    stagedStatus: change.kind === 'untracked' || change.kind === 'added' ? 'A' : 'M',
    workingTreeStatus: ' ',
  }
}

test('non-repo Git cards offer a create-repository action and recover into repo mode', async ({ page }) => {
  await installMockApis(page, 'light')

  let currentStatus = createBaseGitStatus({
    isRepository: false,
    repoRoot: '',
    branch: '',
    upstream: undefined,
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
    lastCommit: null,
    description: '',
    note: 'This workspace is not a Git repository yet.',
  }) as GitStatus
  const initRequests: string[] = []

  await page.route('**/api/git/status?workspacePath=*', async (route) => {
    await route.fulfill({ json: currentStatus })
  })

  await page.route('**/api/git/init', async (route) => {
    const request = JSON.parse(route.request().postData() ?? '{}') as { workspacePath?: string }
    initRequests.push(request.workspacePath ?? '')
    currentStatus = createGitStatus([
      createGitChange('README.md', {
        kind: 'untracked',
        stagedStatus: '?',
        workingTreeStatus: '?',
        addedLines: 1,
        removedLines: 0,
        patch: '@@ -0,0 +1 @@\n+# Hello',
      }),
    ], {
      branch: 'main',
      upstream: undefined,
      lastCommit: null,
      note: undefined,
    })

    await route.fulfill({
      json: {
        status: currentStatus,
        message: 'Created a new Git repository.',
      },
    })
  })

  await page.goto(appUrl)

  const modelSelect = page.locator('.model-select').first()
  await modelSelect.waitFor()
  await selectModel(page, modelSelect, 'Git')

  const createButton = page.getByRole('button', { name: 'Create Git Repository' })
  await expect(page.locator('.git-onboarding-empty')).toBeVisible()
  await expect(page.locator('.git-onboarding-empty')).toContainText('Version control is not started')
  await expect(page.locator('.git-onboarding-hint')).toHaveCount(3)
  await expect(page.getByRole('button', { name: 'Refresh' })).toBeVisible()
  await expect(createButton).toBeVisible()
  await createButton.click()

  await expect.poll(() => initRequests).toEqual(['d:\\Git\\chill-vibe'])
  await expect(createButton).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Analyze changes' })).toHaveCount(0)
  await expect(page.getByText('README.md')).toBeVisible()
})

test('git card shows preview actions before the full status request finishes', async ({ page }) => {
  await installMockApis(page, 'dark')

  const previewStatus = createGitStatus([
    createGitChange('src/components/GitToolCard.tsx', {
      addedLines: undefined,
      removedLines: undefined,
      patch: undefined,
    }),
    createGitChange('tests/git-tool-switch.spec.ts', {
      kind: 'untracked',
      stagedStatus: '?',
      workingTreeStatus: '?',
      addedLines: undefined,
      removedLines: undefined,
      patch: undefined,
    }),
  ], {
    branch: 'feature/git-fast-preview',
    summary: {
      staged: 0,
      unstaged: 1,
      untracked: 1,
      conflicted: 0,
    },
  })

  await page.route('**/api/git/status/preview?workspacePath=*', async (route) => {
    await route.fulfill({ json: previewStatus })
  })

  await page.route('**/api/git/status?workspacePath=*', async () => {
    await new Promise(() => undefined)
  })

  await page.goto(appUrl)

  const modelSelect = page.locator('.model-select').first()
  await modelSelect.waitFor()
  await selectModel(page, modelSelect, 'Git')

  await expect(page.getByText('2 changed files')).toBeVisible()
  await expect(page.getByText('+? / -?')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Commit new' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Analyze changes' })).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Full Git' })).toBeVisible()
  await expect(page.getByText('src/components/GitToolCard.tsx')).toBeVisible()
})

test('commit new ignores an older background status refresh after the commit finishes', async ({ page }) => {
  await installMockApis(page, 'dark')

  const previewChange = createGitChange('src/components/GitFullDialog.tsx', {
    addedLines: undefined,
    removedLines: undefined,
    patch: undefined,
  })
  const change = createGitChange('src/components/GitFullDialog.tsx', {
    patch: '@@ -1 +1 @@\n-old line\n+later change',
  })
  const previewStatus = createGitStatus([previewChange], {
    branch: 'feature/commit-new-error-notice',
    lastCommit: null,
  })
  const status = createGitStatus([change], previewStatus)
  const cleanStatus = createGitStatus([], {
    branch: status.branch,
    lastCommit: {
      hash: 'abc9999def0000',
      shortHash: 'abc9999',
      summary: 'Update GitFullDialog.tsx',
      description: '',
      authorName: 'Alex',
      authoredAt: '2026-04-06T04:00:00.000Z',
    },
  })
  const commitCalls: Array<{ summary: string; description?: string; paths?: string[] }> = []
  let statusRequestCount = 0
  let releaseInitialStatus!: () => void
  const initialStatusReleased = new Promise<void>((resolve) => {
    releaseInitialStatus = resolve
  })

  await page.route('**/api/git/status/preview?workspacePath=*', async (route) => {
    await route.fulfill({ json: previewStatus })
  })

  await page.route('**/api/git/status?workspacePath=*', async (route) => {
    statusRequestCount += 1

    if (statusRequestCount === 1) {
      await initialStatusReleased
      await route.fulfill({ json: status })
      return
    }

    await route.fulfill({ json: status })
  })

  await page.route('**/api/git/stage', async (route) => {
    await route.fulfill({
      json: createGitStatus([applyStageState(change, true)], {
        branch: status.branch,
        lastCommit: null,
      }),
    })
  })

  await page.route('**/api/git/commit', async (route) => {
    commitCalls.push(JSON.parse(route.request().postData() ?? '{}'))
    await route.fulfill({
      json: {
        status: cleanStatus,
        commit: cleanStatus.lastCommit,
      },
    })
  })

  await page.goto(appUrl)

  const modelSelect = page.locator('.model-select').first()
  await modelSelect.waitFor()
  await selectModel(page, modelSelect, 'Git')

  await expect(page.getByRole('button', { name: 'Commit new' })).toBeVisible()
  await page.getByRole('button', { name: 'Commit new' }).click()

  await expect.poll(() => commitCalls.length).toBe(1)
  await expect(page.getByText('Created abc9999: Update GitFullDialog.tsx')).toBeVisible()

  releaseInitialStatus()

  await expect(page.getByText('Created abc9999: Update GitFullDialog.tsx')).toBeVisible()
  await expect(page.getByText('Working tree clean')).toBeVisible()
  await expect(page.getByText('src/components/GitFullDialog.tsx')).toHaveCount(0)
})

for (const theme of ['dark', 'light'] as const) {
  test(`index lock failure recovers after an external commit in ${theme} theme`, async ({ page }, testInfo) => {
    await installMockApis(page, theme, 'zh-CN')
    const change = createGitChange('src/main.ts')
    let status = createGitStatus([change])
    let attempts = 0
    let readsAfterFailure = 0
    for (const endpoint of ['status', 'status/preview']) {
      await page.route(`**/api/git/${endpoint}?workspacePath=*`, async (route) => {
        if (attempts) readsAfterFailure++
        await route.fulfill({ json: status })
      })
    }
    await page.route('**/api/git/stage', async (route) => {
      await route.fulfill({ json: createGitStatus([applyStageState(change, true)]) })
    })
    await page.route('**/api/git/commit', async (route) => {
      attempts++
      await route.fulfill({ status: 409, json: { message: "fatal: Unable to create '.git/index.lock': File exists." } })
    })
    await page.goto(appUrl)
    await selectModel(page, page.locator('.model-select').first(), 'Git')
    const card = page.locator('.git-tool-card').first()
    await card.getByRole('button', { name: '提交新增' }).click()
    await expect(card).toContainText('index.lock')
    await expect.poll(() => readsAfterFailure, { timeout: 6500 }).toBeGreaterThan(0)
    await expect(card).toContainText('index.lock')
    await card.screenshot({ path: testInfo.outputPath('locked.png') })
    status = createGitStatus([], { ahead: 1 })
    await expect(card.locator('.git-dashboard-empty')).toBeVisible({ timeout: 10000 })
    await expect(card).not.toContainText('index.lock')
    await expect(card).not.toContainText(change.path)
    await card.screenshot({ path: testInfo.outputPath('clean.png') })
    expect(attempts).toBe(1)
  })
}

test('a partial external commit and a later rejection supersede a delayed lock refresh', async ({ page }) => {
  await installMockApis(page, 'dark')
  const first = createGitChange('first.ts')
  const second = createGitChange('second.ts')
  let changes = [first, second]
  let attempts = 0
  let release!: () => void
  const held = new Promise<void>((resolve) => { release = resolve })
  let previewPending = false
  await page.route('**/api/git/status/preview?workspacePath=*', async (route) => {
    const snapshot = createGitStatus(changes)
    if (attempts === 1) {
      previewPending = true
      await held
    }
    await route.fulfill({ json: snapshot })
  })
  await page.route('**/api/git/status?workspacePath=*', async (route) => {
    await route.fulfill({ json: createGitStatus(changes) })
  })
  await page.route('**/api/git/stage', async (route) => {
    await route.fulfill({ json: createGitStatus(changes.map((change) => applyStageState(change, true))) })
  })
  await page.route('**/api/git/commit', async (route) => {
    attempts++
    if (attempts === 2) changes.push(createGitChange('hook-output.ts'))
    const message = attempts === 1 ? 'fatal: .git/index.lock: File exists' : 'hook declined'
    await route.fulfill({ status: 409, json: { message } })
  })
  await page.goto(appUrl)
  await selectModel(page, page.locator('.model-select').first(), 'Git')
  const card = page.locator('.git-tool-card').first()
  const commit = card.getByRole('button', { name: 'Commit new' })
  await commit.click()
  await expect(card).toContainText('index.lock')
  await expect.poll(() => previewPending, { timeout: 7000 }).toBe(true)
  changes = [second]
  await commit.click()
  await expect(card).toContainText('hook declined')
  const response = page.waitForResponse('**/api/git/status/preview?workspacePath=*')
  release()
  await (await response).finished()
  await expect(card).not.toContainText(first.path, { timeout: 6500 })
  await expect(card).toContainText(second.path)
  await expect(card).toContainText('hook-output.ts', { timeout: 7000 })
  await expect(card).toContainText('hook declined')
  expect(attempts).toBe(2)
})

const installMockApis = async (page: Page, theme: ThemeName, language: AppLanguage = 'en') => {
  await installMockElectronBridge(page)

  let state = createPlaywrightState({
    version: 1 as const,
    settings: {
      language,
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
        title: 'Git Flow Test',
        provider: 'codex' as const,
        workspacePath: 'd:\\Git\\chill-vibe',
        model: 'gpt-5.5',
        cards: [
          {
            id: 'card-1',
            title: 'Feature Chat',
            status: 'idle' as const,
            size: 560,
            provider: 'codex' as const,
            model: 'gpt-5.5',
            reasoningEffort: 'medium',
            draft: '',
            messages: [],
          },
        ],
      },
    ],
  })
  await page.addInitScript(() => {
    Object.defineProperty(window.navigator, 'sendBeacon', {
      configurable: true,
      value: () => false,
    })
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
    await route.fulfill({
      json: {
        state: 'idle',
        logs: [],
      },
    })
  })

  await page.route('**/api/slash-commands', async (route) => {
    await route.fulfill({ json: [] })
  })

}

const installEditorEmptyStateApis = async (page: Page, theme: ThemeName) => {
  await installMockElectronBridge(page)

  let state = createPlaywrightState({
    version: 1 as const,
    settings: {
      language: 'en',
      theme,
      fontScale: 1,
      lineHeightScale: 1,
      resilientProxyEnabled: true,
      requestModels: {
        codex: DEFAULT_CODEX_MODEL,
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
        id: 'column-editor-empty',
        title: 'Editor Workspace',
        provider: 'codex',
        workspacePath: 'd:\\Git\\chill-vibe',
        model: DEFAULT_CODEX_MODEL,
        cards: [
          {
            id: 'editor-empty',
            title: 'Editor',
            provider: 'codex',
            model: TEXTEDITOR_TOOL_MODEL,
            status: 'idle',
            messages: [],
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
    await route.fulfill({
      json: {
        state: 'idle',
        logs: [],
      },
    })
  })
}

test('full git opens without auto-staging and still seeds a default commit summary', async ({ page }) => {
  await installMockApis(page, 'dark', 'zh-CN')

  const initialChange = createGitChange('src/components/GitToolCard.tsx', {
    patch: '@@ -1 +1 @@\n-old line\n+initial change',
  })
  const laterChange = createGitChange('src/components/GitFullDialog.tsx', {
    patch: '@@ -1 +1 @@\n-old line\n+later change',
  })

  let status = createGitStatus([initialChange], {
    branch: 'feature/full-git-open-defaults',
    lastCommit: {
      hash: 'def1234abc5678',
      shortHash: 'def1234',
      summary: 'Keep Full Git defaults predictable',
      description: '',
      authorName: 'Alex',
      authoredAt: '2026-04-06T03:00:00.000Z',
    },
  })
  const stageCalls: string[][] = []

  await page.route('**/api/git/status?workspacePath=*', async (route) => {
    await route.fulfill({ json: status })
  })

  await page.route('**/api/git/stage', async (route) => {
    const request = JSON.parse(route.request().postData() ?? '{}') as {
      paths: string[]
      staged: boolean
    }
    const targetedPaths = new Set(request.paths)

    stageCalls.push([...request.paths])
    status = createGitStatus(
      status.changes.map((change) =>
        targetedPaths.has(change.path) ? applyStageState(change, request.staged) : change,
      ),
      {
        branch: status.branch,
        lastCommit: status.lastCommit ?? null,
      },
    )

    await route.fulfill({ json: status })
  })

  await page.goto(appUrl)

  const modelSelect = page.locator('.model-select').first()
  await modelSelect.waitFor()
  await selectModel(page, modelSelect, 'Git')

  await page.getByRole('button', { name: '古法 Git' }).click()

  await expect.poll(() => stageCalls.length).toBe(0)
  await expect(page.locator('.git-commit-summary')).toHaveValue('提交信息')
  await page.getByRole('button', { name: '关闭', exact: true }).click()

  status = createGitStatus([applyStageState(initialChange, true), laterChange], {
    branch: 'feature/full-git-open-defaults',
    lastCommit: status.lastCommit ?? null,
  })

  await page.getByRole('button', { name: '古法 Git' }).click()

  await expect.poll(() => stageCalls.length).toBe(0)
  await expect(page.locator('.git-commit-summary')).toHaveValue('提交信息')
})

// SPEC docs/specs/git-sync-conflict-session：冲突不再在后台静默跑 Codex 后自动 push，
// 而是在 Git 卡所在 pane 新开一个可见会话接手，push 交给会话里的 Agent。
test('git sync hands merge conflicts to a new visible chat session instead of a hidden run', async ({ page }) => {
  await installMockApis(page, 'dark')
  await page.goto(appUrl)

  await page.evaluate(() => {
    const win = window as typeof window & {
      __gitSyncTestState: {
        requestCalls: number
        pushCalls: number
        prompt: string
      }
      electronAPI: NonNullable<typeof window.electronAPI>
    }

    const dispatchStreamEvent = (subscriptionId: string, eventName: string, data: unknown) => {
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

    const createStatus = (overrides = {}) => ({
      workspacePath: 'd:\\Git\\chill-vibe',
      isRepository: true,
      repoRoot: 'd:\\Git\\chill-vibe',
      branch: 'feature/git-tool-switch',
      upstream: 'origin/main',
      ahead: 0,
      behind: 1,
      hasConflicts: false,
      clean: false,
      summary: {
        staged: 0,
        unstaged: 1,
        untracked: 0,
        conflicted: 0,
      },
      changes: [
        {
          path: 'src/components/GitToolCard.tsx',
          kind: 'modified',
          stagedStatus: ' ',
          workingTreeStatus: 'M',
          staged: false,
          conflicted: false,
        },
      ],
      lastCommit: {
        hash: 'abc1234def5678',
        shortHash: 'abc1234',
        summary: 'Add git tool switch regression coverage',
        description: '',
        authorName: 'Alex',
        authoredAt: '2026-04-05T03:00:00.000Z',
      },
      ...overrides,
    })

    const conflictStatus = createStatus({
      behind: 0,
      hasConflicts: true,
      summary: {
        staged: 0,
        unstaged: 0,
        untracked: 0,
        conflicted: 1,
      },
      changes: [
        {
          path: 'src/components/GitToolCard.tsx',
          kind: 'modified',
          stagedStatus: 'U',
          workingTreeStatus: 'U',
          staged: false,
          conflicted: true,
        },
      ],
    })
    const resolvedStatus = {
      ...conflictStatus,
      ahead: 1,
      hasConflicts: false,
      clean: true,
      summary: {
        staged: 0,
        unstaged: 0,
        untracked: 0,
        conflicted: 0,
      },
      changes: [],
    }
    const pushedStatus = {
      ...resolvedStatus,
      ahead: 0,
      behind: 0,
    }
    let currentStatus = createStatus()

    win.__gitSyncTestState = {
      requestCalls: 0,
      pushCalls: 0,
      prompt: '',
    }

    win.electronAPI.fetchGitStatus = async () => JSON.parse(JSON.stringify(currentStatus))
    win.electronAPI.pullGitChanges = async () => {
      currentStatus = conflictStatus
      throw new Error('Automatic merge failed; fix conflicts and then commit the result.')
    }
    win.electronAPI.requestChat = async (request) => {
      win.__gitSyncTestState.requestCalls += 1
      win.__gitSyncTestState.prompt = request.prompt
      return { streamId: 'git-sync-stream' }
    }
    win.electronAPI.stopChat = async () => undefined
    win.electronAPI.subscribeChatStream = async (_streamId, subscriptionId) => {
      window.setTimeout(() => {
        currentStatus = resolvedStatus
        dispatchStreamEvent(subscriptionId, 'done', {})
      }, 30)
    }
    win.electronAPI.unsubscribeChatStream = async () => undefined
    win.electronAPI.pushGitChanges = async () => {
      win.__gitSyncTestState.pushCalls += 1
      currentStatus = pushedStatus
      return {
        status: pushedStatus,
        message: 'Everything up-to-date.',
      }
    }
  })

  const modelSelect = page.locator('.model-select').first()
  await modelSelect.waitFor()
  await selectModel(page, modelSelect, 'Git')

  await expect(page.locator('.git-tool-card')).toBeVisible()
  await page.getByRole('button', { name: 'Sync' }).click()

  await expect.poll(() =>
    page.evaluate(() => (window as typeof window & {
      __gitSyncTestState: { requestCalls: number }
    }).__gitSyncTestState.requestCalls),
  ).toBe(1)
  const prompt = await page.evaluate(() => (window as typeof window & {
    __gitSyncTestState: { prompt: string }
  }).__gitSyncTestState.prompt)
  expect(prompt).toContain('src/components/GitToolCard.tsx')
  expect(prompt).toContain('complete the merge commit')
  expect(prompt).toContain('git push')

  // 新会话显式成为活动 tab，Git 卡自己不再 push，同步面板也已收起
  await expect(page.locator('.pane-tab.is-active .pane-tab-label')).toHaveText('Resolve merge conflicts')
  await expect(page.locator('.pane-tab-panel.is-active .composer textarea')).toBeVisible()
  expect(await page.evaluate(() => (window as typeof window & {
    __gitSyncTestState: { pushCalls: number }
  }).__gitSyncTestState.pushCalls)).toBe(0)
  await expect(page.locator('.git-agent-panel')).toHaveCount(0)
})

test('git sync disables analysis while the sync panel is open', async ({ page }) => {
  await installMockApis(page, 'dark')
  await page.goto(appUrl)

  await page.evaluate(() => {
    const win = window as typeof window & {
      electronAPI: NonNullable<typeof window.electronAPI>
    }
    const gitStatus = {
      workspacePath: 'd:\\Git\\chill-vibe',
      isRepository: true,
      repoRoot: 'd:\\Git\\chill-vibe',
      branch: 'feature/git-tool-switch',
      upstream: 'origin/main',
      ahead: 0,
      behind: 1,
      hasConflicts: false,
      clean: false,
      summary: {
        staged: 0,
        unstaged: 1,
        untracked: 0,
        conflicted: 0,
      },
      changes: [
        {
          path: 'src/components/GitToolCard.tsx',
          kind: 'modified',
          stagedStatus: ' ',
          workingTreeStatus: 'M',
          staged: false,
          conflicted: false,
        },
      ],
      lastCommit: {
        hash: 'abc1234def5678',
        shortHash: 'abc1234',
        summary: 'Add git tool switch regression coverage',
        description: '',
        authorName: 'Alex',
        authoredAt: '2026-04-05T03:00:00.000Z',
      },
    }

    win.electronAPI.fetchGitStatus = async () => JSON.parse(JSON.stringify(gitStatus))
    win.electronAPI.pullGitChanges = async () => new Promise(() => undefined)
  })

  const modelSelect = page.locator('.model-select').first()
  await modelSelect.waitFor()
  await selectModel(page, modelSelect, 'Git')

  await expect(page.locator('.git-tool-card')).toBeVisible()
  await page.getByRole('button', { name: 'Sync' }).click()

  await expect(page.locator('.git-agent-loading')).toBeVisible()
})

test('commit new one-click commits only changes since the last git snapshot', async ({ page }) => {
  await installMockApis(page, 'dark')

  const oldChange = createGitChange('src/components/GitToolCard.tsx', {
    patch: '@@ -1 +1 @@\n-old line\n+old change',
  })
  const newChange = createGitChange('src/components/GitFullDialog.tsx', {
    patch: '@@ -1 +1 @@\n-old line\n+new change',
  })

  let status = createGitStatus([oldChange], {
    branch: 'feature/commit-new-scope',
    lastCommit: {
      hash: '4567abcde89012',
      shortHash: '4567abc',
      summary: 'Record the previous Git snapshot',
      description: '',
      authorName: 'Alex',
      authoredAt: '2026-04-07T03:00:00.000Z',
    },
  })
  const stageCalls: Array<{ paths: string[]; staged: boolean }> = []
  const commitCalls: Array<{ summary: string; description?: string; paths?: string[] }> = []

  await page.route('**/api/git/status?workspacePath=*', async (route) => {
    await route.fulfill({ json: status })
  })

  await page.route('**/api/git/stage', async (route) => {
    const request = JSON.parse(route.request().postData() ?? '{}') as {
      paths: string[]
      staged: boolean
    }
    const targetedPaths = new Set(request.paths)

    stageCalls.push({ paths: [...request.paths], staged: request.staged })
    status = createGitStatus(
      status.changes.map((change) =>
        targetedPaths.has(change.path) ? applyStageState(change, request.staged) : change,
      ),
      {
        branch: status.branch,
        lastCommit: status.lastCommit ?? null,
      },
    )

    await route.fulfill({ json: status })
  })

  await page.route('**/api/git/commit', async (route) => {
    const request = JSON.parse(route.request().postData() ?? '{}') as {
      summary: string
      description?: string
      paths?: string[]
    }

    commitCalls.push(request)

    status = createGitStatus(
      [applyStageState(oldChange, true)],
      {
        branch: status.branch,
        lastCommit: {
          hash: '9999aaaabbbbcccc',
          shortHash: '9999aaa',
          summary: request.summary,
          description: request.description ?? '',
          authorName: 'Alex',
          authoredAt: '2026-04-08T03:00:00.000Z',
        },
      },
    )

    await route.fulfill({
      json: {
        status,
        commit: status.lastCommit,
      },
    })
  })

  await page.goto(appUrl)

  const modelSelect = page.locator('.model-select').first()
  await modelSelect.waitFor()
  await selectModel(page, modelSelect, 'Git')

  await page.getByRole('button', { name: 'Full Git' }).click()
  await expect.poll(() => stageCalls.length).toBe(0)
  await page.locator('.git-full-close-button').click()

  status = createGitStatus([applyStageState(oldChange, true), newChange], {
    branch: 'feature/commit-new-scope',
    lastCommit: status.lastCommit ?? null,
  })

  await page.getByRole('button', { name: 'Commit new' }).click()

  await expect.poll(() => stageCalls.length).toBe(1)
  await expect.poll(() => stageCalls.at(-1)?.paths.join(',') ?? '').toBe(newChange.path)
  await expect.poll(() => commitCalls.length).toBe(1)
  await expect.poll(() => commitCalls.at(0)?.paths?.join(',') ?? '').toBe(newChange.path)
  await expect.poll(() => commitCalls.at(0)?.summary ?? '').toBe('Update GitFullDialog.tsx')
  await expect(page.locator('.structured-preview-dialog.is-git-full')).toHaveCount(0)
  await expect(page.locator('.git-dashboard-file-item')).toHaveText([oldChange.path])
})

test('git dashboard buttons show delayed tooltips and keep commit new as a one-click action', async ({ page }) => {
  await installMockApis(page, 'dark')

  const oldChange = createGitChange('src/components/GitToolCard.tsx', {
    patch: '@@ -1 +1 @@\n-old line\n+old change',
  })
  const newChange = createGitChange('src/components/GitFullDialog.tsx', {
    patch: '@@ -1 +1 @@\n-old line\n+new change',
  })

  let status = createGitStatus([oldChange], {
    branch: 'feature/commit-new-tooltips',
    lastCommit: {
      hash: 'abcd1234ef567890',
      shortHash: 'abcd123',
      summary: 'Record the previous Git snapshot',
      description: '',
      authorName: 'Alex',
      authoredAt: '2026-04-07T03:00:00.000Z',
    },
  })
  const commitCalls: Array<{ summary: string; description?: string; paths?: string[] }> = []

  await page.route('**/api/git/status?workspacePath=*', async (route) => {
    await route.fulfill({ json: status })
  })

  await page.route('**/api/git/stage', async (route) => {
    const request = JSON.parse(route.request().postData() ?? '{}') as {
      paths: string[]
      staged: boolean
    }
    const targetedPaths = new Set(request.paths)

    status = createGitStatus(
      status.changes.map((change) =>
        targetedPaths.has(change.path) ? applyStageState(change, request.staged) : change,
      ),
      {
        branch: status.branch,
        lastCommit: status.lastCommit ?? null,
      },
    )

    await route.fulfill({ json: status })
  })

  await page.route('**/api/git/commit', async (route) => {
    const request = JSON.parse(route.request().postData() ?? '{}') as {
      summary: string
      description?: string
      paths?: string[]
    }

    commitCalls.push(request)
    status = createGitStatus([applyStageState(oldChange, true)], {
      branch: status.branch,
      lastCommit: {
        hash: 'bbbb1111cccc2222',
        shortHash: 'bbbb111',
        summary: request.summary,
        description: request.description ?? '',
        authorName: 'Alex',
        authoredAt: '2026-04-08T05:00:00.000Z',
      },
    })

    await route.fulfill({
      json: {
        status,
        commit: status.lastCommit,
      },
    })
  })

  await page.goto(appUrl)

  const modelSelect = page.locator('.model-select').first()
  await modelSelect.waitFor()
  await selectModel(page, modelSelect, 'Git')

  for (const [label, snippet] of [
    ['Commit new', 'One-click commit files changed since the last Git snapshot'],
    ['Sync', 'Pull remote changes'],
    ['Full Git', 'full Git view'],
  ] as const) {
    const button = page.getByRole('button', { name: label })
    await button.hover()
    await expect(page.getByRole('tooltip')).toHaveCount(0)
    await page.waitForTimeout(520)
    await expect(page.getByRole('tooltip')).toContainText(snippet)
  }

  await page.getByRole('button', { name: 'Full Git' }).click()
  await page.locator('.git-full-close-button').click()

  status = createGitStatus([applyStageState(oldChange, true), newChange], {
    branch: 'feature/commit-new-tooltips',
    lastCommit: status.lastCommit ?? null,
  })

  await page.getByRole('button', { name: 'Commit new' }).click()
  await expect.poll(() => commitCalls.length).toBe(1)
  await expect.poll(() => commitCalls.at(0)?.summary ?? '').toBe('Update GitFullDialog.tsx')
  await expect(page.locator('.structured-preview-dialog.is-git-full')).toHaveCount(0)
})

test('inactive pane-mounted Git tabs defer status fetch until activated', async ({ page }) => {
  await installMockElectronBridge(page)

  let state = createPlaywrightState({
    version: 1 as const,
    settings: {
      language: 'en',
      theme: 'dark',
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
        title: 'Git Pane Test',
        provider: 'codex' as const,
        workspacePath: 'd:\\Git\\chill-vibe',
        model: 'gpt-5.5',
        cards: [
          {
            id: 'card-1',
            title: 'Git 1',
            status: 'idle' as const,
            size: 560,
            provider: 'codex' as const,
            model: GIT_TOOL_MODEL,
            reasoningEffort: 'medium',
            draft: '',
            messages: [],
          },
          {
            id: 'card-2',
            title: 'Git 2',
            status: 'idle' as const,
            size: 560,
            provider: 'codex' as const,
            model: GIT_TOOL_MODEL,
            reasoningEffort: 'medium',
            draft: '',
            messages: [],
          },
        ],
      },
    ],
  })

  let gitStatusRequests = 0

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
    await route.fulfill({
      json: {
        state: 'idle',
        logs: [],
      },
    })
  })

  await page.route('**/api/slash-commands', async (route) => {
    await route.fulfill({ json: [] })
  })

  await page.route('**/api/git/status?workspacePath=*', async (route) => {
    gitStatusRequests += 1
    await route.fulfill({ json: createBaseGitStatus() })
  })

  await page.goto(appUrl)

  await page.locator('.pane-tab.is-active[title="Git"]').waitFor()
  await page.locator('.git-tool-card').first().waitFor()
  await expect.poll(() => gitStatusRequests).toBe(1)

  await page.locator('.pane-tab').nth(1).click()
  await page.locator('.pane-tab.is-active').nth(0).waitFor()
  await expect.poll(() => gitStatusRequests).toBe(2)
})

test('pane-mounted Git tab keeps its loaded state after being backgrounded and restored', async ({ page }) => {
  await installMockElectronBridge(page)

  let state = createPlaywrightState({
    version: 1 as const,
    settings: {
      language: 'en',
      theme: 'dark',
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
        title: 'Git Pane Restore Test',
        provider: 'codex' as const,
        workspacePath: 'd:\\Git\\chill-vibe',
        model: 'gpt-5.5',
        cards: [
          {
            id: 'git-card',
            title: 'Git',
            status: 'idle' as const,
            size: 560,
            provider: 'codex' as const,
            model: GIT_TOOL_MODEL,
            reasoningEffort: 'medium',
            draft: '',
            messages: [],
          },
          {
            id: 'chat-card',
            title: 'Chat',
            status: 'idle' as const,
            size: 560,
            provider: 'codex' as const,
            model: 'gpt-5.5',
            reasoningEffort: 'medium',
            draft: '',
            messages: [],
          },
        ],
      },
    ],
  })
  const status = createGitStatus([
    createGitChange('src/components/GitToolCard.tsx', {
      addedLines: 4,
      removedLines: 2,
    }),
  ], {
    branch: 'feature/git-background-restore',
  })
  let gitStatusRequests = 0
  let holdRefreshRequests = false
  let releasePreview!: () => void
  const previewReleased = new Promise<void>((resolve) => { releasePreview = resolve })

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

  await page.route('**/api/git/status?workspacePath=*', async (route) => {
    gitStatusRequests += 1
    if (holdRefreshRequests) {
      await new Promise(() => undefined)
      return
    }

    await route.fulfill({ json: status })
  })

  await page.route('**/api/git/status/preview?workspacePath=*', async (route) => {
    if (holdRefreshRequests) await previewReleased
    await route.fulfill({ json: holdRefreshRequests ? createGitStatus([]) : status })
  })
  await page.goto(appUrl)

  await expect(page.getByText('1 changed file')).toBeVisible()
  await expect(page.getByText('src/components/GitToolCard.tsx')).toBeVisible()
  await expect.poll(() => gitStatusRequests).toBe(1)

  await page.locator('.pane-tab').filter({ hasText: 'Chat' }).click()
  await expect(page.locator('.pane-tab.is-active .pane-tab-label')).toHaveText('Chat')

  holdRefreshRequests = true
  await page.locator('.pane-tab[title="Git"]').click()
  await expect(page.locator('.pane-tab.is-active')).toHaveAttribute('title', 'Git')

  await expect(page.getByText('1 changed file')).toBeVisible()
  await expect(page.getByText('src/components/GitToolCard.tsx')).toBeVisible()
  releasePreview()
  await expect(page.getByText('Working tree clean')).toBeVisible({ timeout: 7000 })
  expect(gitStatusRequests).toBe(1)
})

for (const theme of ['dark', 'light'] as const) {
  test(`switching to Git can sync a missing upstream branch in ${theme} theme`, async ({ page }, testInfo) => {
    await installMockApis(page, theme)
    const calls: string[] = []
    let status = createGitStatus([], {
      branch: 'main',
      upstream: 'origin/main',
      upstreamGone: true,
      ahead: 2,
      behind: 0,
    })

    for (const endpoint of ['status', 'status/preview']) {
      await page.route(`**/api/git/${endpoint}?workspacePath=*`, async (route) => {
        await route.fulfill({ json: status })
      })
    }
    await page.route('**/api/git/pull', async (route) => {
      calls.push('pull')
      await route.fulfill({ json: { status, message: 'Remote branch origin/main does not exist yet; nothing to pull.' } })
    })
    await page.route('**/api/git/push', async (route) => {
      calls.push('push')
      status = { ...status, upstreamGone: false, ahead: 0 }
      await route.fulfill({ json: { status } })
    })

    await page.goto(appUrl)
    await page.evaluate(() => {
      window.electronAPI!.pushGitChanges = async (request) => {
        const response = await fetch('/api/git/push', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(request),
        })
        return response.json()
      }
    })
    const modelSelect = page.locator('.pane-tab-panel.is-active .model-select').first()
    await modelSelect.waitFor()
    await selectModel(page, modelSelect, 'Git')

    const card = page.locator('.pane-tab-panel.is-active .git-tool-card')
    await expect(card).toBeVisible()
    await expect(card.locator('.git-sync-counts')).toHaveText('↑2')
    await page.screenshot({ path: testInfo.outputPath(`missing-upstream-${theme}-before.png`) })
    await card.getByRole('button', { name: /Sync/ }).click()

    await expect(card.getByRole('status')).toBeVisible()
    await expect(card.getByRole('status')).toContainText('Sync complete.')
    expect(calls).toEqual(['pull', 'push'])
    await expect(card.locator('.git-sync-counts')).toHaveCount(0)
    await page.screenshot({ path: testInfo.outputPath(`missing-upstream-${theme}-after.png`) })
  })

  test(`switching a card to Git reveals git controls in ${theme} theme`, async ({ page }) => {
    await installMockApis(page, theme)

    let gitStatusRequests = 0

    await page.route('**/api/git/status?workspacePath=*', async (route) => {
      gitStatusRequests += 1
      await route.fulfill({
        json: createBaseGitStatus({
          ahead: 1,
          behind: 0,
          summary: {
            staged: 1,
            unstaged: 0,
            untracked: 1,
            conflicted: 0,
          },
          changes: [
            {
              path: 'src/components/GitToolCard.tsx',
              kind: 'modified',
              stagedStatus: 'M',
              workingTreeStatus: ' ',
              staged: true,
              conflicted: false,
            },
            {
              path: 'tests/git-tool-switch.spec.ts',
              kind: 'untracked',
              stagedStatus: '?',
              workingTreeStatus: '?',
              staged: false,
              conflicted: false,
            },
          ],
        }),
      })
    })

    await page.goto(appUrl)

    const modelSelect = page.locator('.model-select').first()
    const syncButton = page.locator('.git-dashboard-actions-inline .git-tool-button').filter({ hasText: 'Sync' })

    await modelSelect.waitFor()
    await expect(page.locator('.git-tool-card')).toHaveCount(0)
    await expect(page.locator('.composer textarea')).toHaveCount(1)

    await selectModel(page, modelSelect, 'Git')

    await expect(page.locator('.git-tool-card')).toBeVisible()
    await expect(page.locator('.pane-tab.is-active')).toHaveAttribute('title', 'Git')
    await expect.poll(() => gitStatusRequests).toBeGreaterThan(0)

    await page.reload()

    await expect(page.locator('.git-tool-card')).toBeVisible()
    await expect(page.locator('.pane-tab.is-active')).toHaveAttribute('title', 'Git')
    await expect(page.getByText('feature/git-tool-switch')).toBeVisible({ timeout: 15000 })
    await expect(page.getByRole('button', { name: 'Analyze changes' })).toHaveCount(0)
    await expect(syncButton).toBeVisible()
    await expect(page.locator('.git-sync-counts')).toContainText('1')
    await expect(page.getByRole('button', { name: 'Full Git' })).toBeVisible()
    await expect(page.locator('.composer textarea')).toHaveCount(0)
  })

  test(`switching a card to Git hides sync controls when no upstream exists in ${theme} theme`, async ({ page }) => {
    await installMockApis(page, theme)

    await page.route('**/api/git/status?workspacePath=*', async (route) => {
      await route.fulfill({
        json: createBaseGitStatus({
          upstream: undefined,
          behind: 0,
        }),
      })
    })

    await page.goto(appUrl)

    const modelSelect = page.locator('.model-select').first()
    const syncButton = page.locator('.git-dashboard-actions-inline .git-tool-button').filter({ hasText: 'Sync' })

    await modelSelect.waitFor()
    await selectModel(page, modelSelect, 'Git')

    await expect(page.locator('.git-tool-card')).toBeVisible()
    await expect(page.locator('.pane-tab.is-active')).toHaveAttribute('title', 'Git')
    await expect(syncButton).toHaveCount(0)
    await expect(page.locator('.git-sync-counts')).toHaveCount(0)
    await expect(page.getByRole('button', { name: 'Analyze changes' })).toHaveCount(0)
    await expect(page.getByRole('button', { name: 'Full Git' })).toBeVisible()
  })

  test(`clean Git cards keep the sync action visible in ${theme} theme`, async ({ page }) => {
    await page.setViewportSize({ width: 520, height: 720 })
    await installMockApis(page, theme)

    await page.route('**/api/git/status?workspacePath=*', async (route) => {
      await route.fulfill({
        json: createBaseGitStatus({
          clean: true,
          ahead: 0,
          behind: 0,
          summary: {
            staged: 0,
            unstaged: 0,
            untracked: 0,
            conflicted: 0,
          },
          changes: [],
        }),
      })
    })

    await page.goto(appUrl)

    const modelSelect = page.locator('.model-select').first()
    await modelSelect.waitFor()
    await selectModel(page, modelSelect, 'Git')

    await expect(page.getByText('Working tree clean')).toBeVisible()
    await expect(page.getByRole('button', { name: 'Sync' })).toBeVisible()
    await expect(page.getByRole('button', { name: 'Full Git' })).toBeVisible()
  })

  test(`switching a card to Editor without a file keeps a visible empty state in ${theme} theme`, async ({ page }) => {
    await installEditorEmptyStateApis(page, theme)

    await page.goto(appUrl)
    await expect(page.locator('.text-editor-card')).toBeVisible()
    await expect(page.locator('.text-editor-empty')).toBeVisible()
    await expect(page.locator('.text-editor-empty-title')).toBeVisible()
    await expect(page.locator('.text-editor-empty-description')).toBeVisible()
    await expect(page.locator('.composer textarea')).toHaveCount(0)
  })
}

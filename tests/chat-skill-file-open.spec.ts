import { expect, test, type Page } from '@playwright/test'

import { DEFAULT_CODEX_MODEL } from '../shared/models.ts'
import { installMockElectronBridge } from './electron-bridge.ts'
import { createPlaywrightState } from './playwright-state.ts'
import { appUrl } from './playwright-app-url.ts'

const skillPath = 'C:/Users/demo/.claude/skills/predict-needs/SKILL.md'
const skillContent = '---\nname: predict-needs\n---\n\n# 预判需求\n'

const installChatWithSkillInvocation = async (
  page: Page,
  theme: 'dark' | 'light' = 'dark',
) => {
  await installMockElectronBridge(page)

  let state = createPlaywrightState({
    version: 1 as const,
    settings: {
      language: 'zh-CN',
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
        provider: 'claude',
        workspacePath: 'd:\\Git\\demo-workspace',
        model: 'claude-opus-4-7',
        cards: [
          {
            id: 'chat-card',
            title: 'Chat',
            provider: 'claude',
            model: 'claude-opus-4-7',
            status: 'idle',
            messages: [
              {
                id: 'tool-skill-1',
                role: 'assistant',
                content: '',
                createdAt: new Date().toISOString(),
                meta: {
                  kind: 'tool',
                  provider: 'claude',
                  structuredData: JSON.stringify({
                    itemId: 'tool-item-skill-1',
                    status: 'completed',
                    toolName: 'Skill',
                    summary: '调用技能: predict-needs',
                    toolInput: { skill: 'predict-needs' },
                  }),
                },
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

    state = createPlaywrightState(JSON.parse(request.postData() ?? '{}'))
    await route.fulfill({ json: state })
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
    await route.fulfill({
      json: [
        {
          name: 'predict-needs',
          description: '预判需求',
          source: 'skill',
          skillProvider: 'claude',
          skillPath,
        },
      ],
    })
  })

  await page.route('**/api/files/read', async (route) => {
    await route.fulfill({
      json: { content: skillContent, language: 'markdown', revision: 'rev-1', size: skillContent.length },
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

test('a skill invocation row expands to expose its SKILL.md file and opens it in the editor', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 820 })
  await installChatWithSkillInvocation(page)
  await page.goto(appUrl)

  const groupRow = page.locator('.message-list .structured-group-summary-row').first()
  await expect(groupRow).toBeVisible()

  const skillRow = page.locator('.structured-command-inline-row', { hasText: '调用技能: predict-needs' })
  if (await skillRow.count() === 0) {
    await groupRow.click()
  }
  await expect(skillRow).toBeVisible()
  await skillRow.click()

  const skillFileRow = page.locator(`code[data-open-file-path="${skillPath}"]`)
  await expect(skillFileRow).toBeVisible()
  await expect(skillFileRow).toHaveText(skillPath)
  await page.screenshot({ path: 'test-results/skill-card-expanded.png' })

  await skillFileRow.click()
  const menu = page.locator('.file-path-context-menu')
  await expect(menu).toBeVisible()
  await menu.getByRole('menuitem', { name: '打开文件', exact: true }).click()

  await expect(page.locator('.text-editor-card').first()).toBeVisible()
  await page.screenshot({ path: 'test-results/skill-file-open.png' })
})

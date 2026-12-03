import assert from 'node:assert/strict'
import path from 'node:path'
import test from 'node:test'

import { gitStatusSchema } from '../shared/schema.ts'
import { inspectGitWorkspace, isGitExecutableMissingError } from '../server/git-workspace.ts'
import {
  getGitMissingCopy,
  getSelectWorkspaceButtonLabel,
  resolveSystemErrorActions,
} from '../src/onboarding-guidance.ts'

test('isGitExecutableMissingError matches missing git executable and rejects unrelated errors', () => {
  const spawnGitEnoent = Object.assign(new Error('spawn git ENOENT'), {
    code: 'ENOENT',
    syscall: 'spawn git',
    path: 'git',
  })
  assert.equal(isGitExecutableMissingError(spawnGitEnoent), true)

  const spawnGitExeEnoent = Object.assign(new Error('spawn git.exe ENOENT'), {
    code: 'ENOENT',
    syscall: 'spawn',
    path: 'git.exe',
  })
  assert.equal(isGitExecutableMissingError(spawnGitExeEnoent), true)

  const otherBinary = Object.assign(new Error('spawn node ENOENT'), {
    code: 'ENOENT',
    syscall: 'spawn node',
    path: 'node',
  })
  assert.equal(isGitExecutableMissingError(otherBinary), false)

  const permError = Object.assign(new Error('spawn git EACCES'), {
    code: 'EACCES',
    syscall: 'spawn git',
    path: 'git',
  })
  assert.equal(isGitExecutableMissingError(permError), false)

  assert.equal(isGitExecutableMissingError(null), false)
})

test('gitStatusSchema accepts gitMissing flag and inspectGitWorkspace does not mask missing workspace folder as gitMissing', async () => {
  const parsed = gitStatusSchema.parse({
    workspacePath: '/demo/workspace',
    isRepository: false,
    gitMissing: true,
    repoRoot: '',
    branch: '',
    ahead: 0,
    behind: 0,
    hasConflicts: false,
    clean: true,
    summary: { staged: 0, unstaged: 0, untracked: 0, conflicted: 0 },
    changes: [],
    lastCommit: null,
    description: '',
    note: 'Git is not installed on this computer.',
  })
  assert.equal(parsed.gitMissing, true)

  const missingDir = path.join(process.cwd(), '__nonexistent_git_missing_check_dir__')
  await assert.rejects(() => inspectGitWorkspace(missingDir))
})

test('resolveSystemErrorActions offers actionable buttons only for relevant system errors', () => {
  // Non-system roles and structured logs never get action buttons.
  assert.deepEqual(
    resolveSystemErrorActions(
      { role: 'assistant', content: 'unknown provider for model gpt-5.6-sol', meta: { errorHint: 'switch-config' } },
      'zh-CN',
    ),
    [],
  )
  assert.deepEqual(
    resolveSystemErrorActions(
      { role: 'system', content: '用户已打断', meta: { kind: 'log' } },
      'zh-CN',
    ),
    [],
  )
  assert.deepEqual(
    resolveSystemErrorActions(
      { role: 'system', content: 'User interrupted' },
      'en',
    ),
    [],
  )

  // env-setup hint -> Environment settings
  const envActions = resolveSystemErrorActions(
    { role: 'system', content: '这台电脑上还没装 Claude CLI', meta: { errorHint: 'env-setup' } },
    'zh-CN',
  )
  assert.equal(envActions.length, 1)
  assert.deepEqual(envActions[0]?.target, { tab: 'settings', itemId: 'environment' })

  // switch-config + model unavailable -> Model settings + API routing
  const modelActionsZh = resolveSystemErrorActions(
    {
      role: 'system',
      content: '服务商没有「gpt-5.6-sol」的可用渠道。先到 设置 → 模型 把 Codex 模型改成服务商实际提供的名称。',
      meta: { errorHint: 'switch-config' },
    },
    'zh-CN',
  )
  assert.deepEqual(
    modelActionsZh.map((action) => action.target),
    [
      { tab: 'settings', itemId: 'models' },
      { tab: 'routing' },
    ],
  )

  // Legacy/no-meta model unavailable message (e.g. Gemini or old persisted error) still gets buttons
  const legacyModelActionsEn = resolveSystemErrorActions(
    {
      role: 'system',
      content: 'API Error: resolve groups failed: model unsupported by selected groups',
    },
    'en',
  )
  assert.deepEqual(
    legacyModelActionsEn.map((action) => action.target),
    [
      { tab: 'settings', itemId: 'models' },
      { tab: 'routing' },
    ],
  )

  // switch-config without model-unavailable wording -> API routing only
  const authActions = resolveSystemErrorActions(
    {
      role: 'system',
      content: '401 Unauthorized: Invalid API key',
      meta: { errorHint: 'switch-config' },
    },
    'en',
  )
  assert.deepEqual(
    authActions.map((action) => action.target),
    [{ tab: 'routing' }],
  )
})

test('git-missing and workspace-picker guidance copy exists in both locales', () => {
  for (const language of ['zh-CN', 'en'] as const) {
    const gitCopy = getGitMissingCopy(language)
    assert.ok(gitCopy.kicker.length > 0)
    assert.ok(gitCopy.title.length > 0)
    assert.ok(gitCopy.description.length > 0)
    assert.ok(gitCopy.openEnvironment.length > 0)
    assert.ok(getSelectWorkspaceButtonLabel(language).length > 0)
  }
})

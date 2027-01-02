import { execFile } from 'node:child_process'
import { createRequire } from 'node:module'
import { promisify } from 'node:util'
import assert from 'node:assert/strict'
import test from 'node:test'

import { _electron as electron } from '@playwright/test'
import {
  ensureElectronRuntimeBuild,
  getElectronTestRendererUrl,
} from './ensure-electron-runtime-build.ts'
import { createHeadlessElectronRuntimeEnv } from './electron-test-env.ts'

test('Electron runtime injects the desktop bridge into the renderer window', async () => {
  await ensureElectronRuntimeBuild()

  const env = createHeadlessElectronRuntimeEnv({
    VITE_DEV_SERVER_URL: getElectronTestRendererUrl(),
    CHILL_VIBE_DISABLE_SINGLE_INSTANCE_LOCK: '1',
  })

  const app = await electron.launch({
    args: ['.'],
    cwd: process.cwd(),
    env,
  })

  try {
    const page = await app.firstWindow()
    await page.waitForFunction(() => {
      const root = document.getElementById('root')
      return typeof window.electronAPI !== 'undefined' && (root?.childElementCount ?? 0) > 0
    }, undefined, {
      timeout: 30000,
    })

    const runtime = await page.evaluate(() => ({
      hasElectronApi: typeof window.electronAPI !== 'undefined',
      keys: typeof window.electronAPI !== 'undefined' ? Object.keys(window.electronAPI) : [],
      appShellPresent: Boolean(document.querySelector('.app-shell')),
      rootChildCount: document.getElementById('root')?.childElementCount ?? 0,
    }))

    assert.equal(runtime.hasElectronApi, true)
    assert.ok(runtime.rootChildCount > 0)
    assert.ok(runtime.keys.includes('fetchState'))
    assert.ok(runtime.keys.includes('getAttachmentUrl'))
  } finally {
    await app.close()
  }
})

test('Electron runtime can close after renderer startup without main-process shutdown errors', async () => {
  await ensureElectronRuntimeBuild()

  const env = createHeadlessElectronRuntimeEnv({
    VITE_DEV_SERVER_URL: getElectronTestRendererUrl(),
    CHILL_VIBE_DISABLE_SINGLE_INSTANCE_LOCK: '1',
  })

  const app = await electron.launch({
    args: ['.'],
    cwd: process.cwd(),
    env,
  })

  const mainErrors: string[] = []
  app.process().stderr?.on('data', (chunk: Buffer) => {
    mainErrors.push(chunk.toString())
  })

  try {
    const page = await app.firstWindow()
    await page.waitForFunction(() => {
      const root = document.getElementById('root')
      return typeof window.electronAPI !== 'undefined' && (root?.childElementCount ?? 0) > 0
    }, undefined, {
      timeout: 30000,
    })
  } finally {
    await app.close()
  }

  assert.equal(
    mainErrors.some((message) => message.includes('Object has been destroyed')),
    false,
    mainErrors.join(''),
  )
})

test('Electron runtime can close while a chat stream subscription is active', async () => {
  await ensureElectronRuntimeBuild()

  const env = createHeadlessElectronRuntimeEnv({
    VITE_DEV_SERVER_URL: getElectronTestRendererUrl(),
    CHILL_VIBE_DISABLE_SINGLE_INSTANCE_LOCK: '1',
  })

  const app = await electron.launch({
    args: ['.'],
    cwd: process.cwd(),
    env,
  })

  const mainErrors: string[] = []
  app.process().stderr?.on('data', (chunk: Buffer) => {
    mainErrors.push(chunk.toString())
  })

  try {
    const page = await app.firstWindow()
    await page.waitForFunction(() => {
      const root = document.getElementById('root')
      return typeof window.electronAPI !== 'undefined' && (root?.childElementCount ?? 0) > 0
    }, undefined, {
      timeout: 30000,
    })

    const result = await page.evaluate(async () => {
      const api = window.electronAPI
      if (!api?.requestChat || !api.subscribeChatStream) {
        throw new Error('Electron chat bridge is unavailable.')
      }
      const response = await api.requestChat({
        provider: 'codex',
        model: 'codex-gpt-5.1',
        reasoningEffort: 'medium',
        thinkingEnabled: true,
        planMode: false,
        prompt: 'runtime close subscription smoke',
        workspacePath: '.',
        language: 'zh-CN',
        systemPrompt: '',
        modelPromptRules: [],
        crossProviderSkillReuseEnabled: true,
        attachments: [],
      })
      const subscriptionId = crypto.randomUUID()
      await api.subscribeChatStream(response.streamId, subscriptionId)
      return { streamId: response.streamId, subscriptionId }
    })

    assert.ok(result.streamId)
    assert.ok(result.subscriptionId)
  } finally {
    await app.close()
  }

  assert.equal(
    mainErrors.some((message) => message.includes('Object has been destroyed')),
    false,
    mainErrors.join(''),
  )
})

for (const surface of ['textarea', 'row'] as const) {
  test(`Electron restores composer keyboard focus only for a foreground window after a real ${surface} press`, async () => {
    await ensureElectronRuntimeBuild()
    // Playwright emulates page focus even for hidden windows, masking this fault.
    const executable = createRequire(import.meta.url)('electron') as string
    const result = await promisify(execFile)(executable, ['tests/fixtures/composer-focus.mjs', surface], {
      timeout: 20000,
      env: createHeadlessElectronRuntimeEnv({
        VITE_DEV_SERVER_URL: 'data:text/html,<div class="composer"><div class="composer-input-row"><textarea autofocus></textarea><button>Settings</button></div></div>',
        CHILL_VIBE_DISABLE_SINGLE_INSTANCE_LOCK: '1',
      }),
    })
    assert.match(result.stdout, /composer keyboard focus restored/)
  })
}

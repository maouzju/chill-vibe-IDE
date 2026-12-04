import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { describe, it } from 'node:test'

import { applyGeminiUtf8ConsoleCodePage } from '../server/gemini-console-codepage.ts'

describe('applyGeminiUtf8ConsoleCodePage', () => {
  it('appends a --require preload to NODE_OPTIONS and keeps existing options (win32)', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'cv-gemini-cp-'))
    try {
      const env: NodeJS.ProcessEnv = { NODE_OPTIONS: '--max-old-space-size=3000' }
      await applyGeminiUtf8ConsoleCodePage(env, { platform: 'win32', preloadDir: dir })
      assert.match(env.NODE_OPTIONS ?? '', /^--max-old-space-size=3000 --require "[^"]+gemini-utf8-console\.cjs"$/)
      const preloadPath = /--require "([^"]+)"/.exec(env.NODE_OPTIONS ?? '')?.[1] ?? ''
      assert.match(await readFile(preloadPath, 'utf8'), /Active code page: 65001/)

      // 幂等：重复调用不叠加第二个 --require。
      await applyGeminiUtf8ConsoleCodePage(env, { platform: 'win32', preloadDir: dir })
      assert.equal((env.NODE_OPTIONS ?? '').match(/--require/g)?.length, 1)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('is a no-op off Windows', async () => {
    const env: NodeJS.ProcessEnv = {}
    await applyGeminiUtf8ConsoleCodePage(env, { platform: 'linux', preloadDir: os.tmpdir() })
    assert.equal(env.NODE_OPTIONS, undefined)
  })

  it('makes `chcp` inside the Gemini node process report 65001, so gemini-cli decodes shell output as UTF-8', {
    skip: process.platform !== 'win32',
  }, async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'cv-gemini-cp-'))
    try {
      const env: NodeJS.ProcessEnv = { ...process.env }
      delete env.NODE_OPTIONS
      await applyGeminiUtf8ConsoleCodePage(env, { platform: 'win32', preloadDir: dir })
      // 复刻 gemini-cli systemEncoding.js 的检测：execSync('chcp') 再取冒号后的数字。
      const out = execFileSync(
        process.execPath,
        [
          '--input-type=module',
          '-e',
          "import { execSync } from 'node:child_process'; process.stdout.write(execSync('chcp', { encoding: 'utf8' }) + '|' + execSync('echo ok').toString().trim())",
        ],
        { env, windowsHide: true, encoding: 'utf8' },
      )
      assert.equal(/:\s*(\d+)/.exec(out)?.[1], '65001')
      assert.match(out, /\|ok$/)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
})

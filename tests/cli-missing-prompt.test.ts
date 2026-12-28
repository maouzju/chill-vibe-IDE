import assert from 'node:assert/strict'
import test from 'node:test'

import { setupAdvice } from '../src/setup-advice.ts'
import { getCliMissingCopy, shouldPromptCliMissing } from '../src/cli-missing-prompt.ts'

const missing = { provider: 'claude', available: false } as never
const ok = { provider: 'claude', available: true, command: 'claude' } as never

test('prompts only when the CLI is explicitly missing', () => {
  assert.equal(shouldPromptCliMissing({ status: missing, trigger: 'focus', alreadyPrompted: false }), true)
  assert.equal(shouldPromptCliMissing({ status: ok, trigger: 'send', alreadyPrompted: false }), false)
  assert.equal(shouldPromptCliMissing({ status: undefined, trigger: 'send', alreadyPrompted: false }), false)
})

test('focus prompts once per provider, send always prompts', () => {
  assert.equal(shouldPromptCliMissing({ status: missing, trigger: 'focus', alreadyPrompted: true }), false)
  assert.equal(shouldPromptCliMissing({ status: missing, trigger: 'send', alreadyPrompted: true }), true)
})

test('copy names the provider and gives a manual install command', () => {
  for (const provider of ['claude', 'codex', 'gemini'] as const) {
    for (const language of ['zh-CN', 'en']) {
      const copy = getCliMissingCopy(language, provider)
      assert.match(copy.manualHint, /npm install -g @/)
      assert.match(copy.systemMessage, /npm install -g @/)
      assert.ok(copy.title.length > 0 && copy.placeholder.length > 0)
    }
  }
  assert.match(getCliMissingCopy('zh-CN', 'codex').title, /Codex/)
})

test('uses only the failed step for local advice, never includes raw paths or secrets', () => {
  const advice = (...lines: string[]) => setupAdvice({
    state: 'error', message: 'Environment setup failed with exit code 1.',
    logs: lines.map(message => ({ message, level: 'info', createdAt: new Date().toISOString() })),
  }, 'zh-CN')
  const result = advice('npm warn cleanup EPERM', '[12:30:00] Installing Codex CLI with npm (latest)...', 'npm error code ETIMEDOUT privateToken')
  assert.match(result.title, /Codex.*下载/)
  assert.doesNotMatch(JSON.stringify(result), /privateToken/)
  assert.match(advice('winget is required to install Git automatically.').url ?? '', /git-scm/)
  assert.match(advice('npm is not available. Install Node.js first.').url ?? '', /nodejs/)
  assert.match(advice('npm error code ENOSPC').title, /空间/)
  assert.match(advice('npm error code EACCES').title, /权限/)
  assert.match(advice('npm warn cleanup EPERM', 'npm error code EACCES').title, /权限/)
  assert.match(advice('Starting one-click setup for Git, Node.js, Claude CLI, Codex CLI, and Gemini CLI.',
    'winget is required to install Node.js LTS automatically.').url ?? '', /nodejs/)
  assert.match(advice('Installing Claude CLI with npm (latest)...', 'npm error code ECONNRESET',
    'Retrying Claude CLI after a network interruption...', 'npm error code EACCES').title, /权限/)
  assert.match(advice('npm error code ETARGET').title, /版本/)
  assert.match(advice('npm error code EBUSY').title, /占用/)
  assert.match(advice('still not on PATH').step, /重启|重新打开/)
  assert.doesNotMatch(JSON.stringify(advice('unknown privateToken')), /privateToken/)
  assert.doesNotMatch(JSON.stringify(advice('npm error code EPrivateToken')), /PrivateToken/)
})

test('a later successful install does not change which tool needs help', () => {
  const advice = setupAdvice({ state: 'error', logs: [
    'Installing Claude CLI with npm (latest)...', 'npm error code EACCES',
    'Installing Codex CLI with npm (latest)...', 'npm error code ECONNRESET',
    'Retrying Codex CLI after a network interruption...', 'Codex CLI installed: 1.0',
    '[10:00:00] Setup blocked: Claude CLI',
  ].map(message => ({ message, level: 'info', createdAt: new Date().toISOString() })) }, 'zh-CN')
  assert.match(advice.title, /Claude CLI.*权限/)
})

import assert from 'node:assert/strict'
import test from 'node:test'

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

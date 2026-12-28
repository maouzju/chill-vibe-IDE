import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { resolveReplySuggestions, buildCodexChatRequestOverrides, defaultCodexChatSettings } from '../shared/codex-chat-settings.ts'
import { createCard, createDefaultSettings, normalizeAppSettings } from '../shared/default-state.ts'
import { appSettingsSchema, chatCardSchema, chatRequestSchema } from '../shared/schema.ts'

describe('Agent chat request settings', () => {
  it('defaults parsed Codex safety request fields on for older callers', () => {
    const request = chatRequestSchema.parse({
      provider: 'codex',
      workspacePath: 'D:/repo',
      prompt: 'Inspect this workspace.',
    })

    assert.equal(request.agentOutsideWorkspaceWriteEnabled, true)
    assert.equal(request.codexDestructiveCommandProtectionEnabled, true)
    assert.equal(request.codexIsolatedHomeEnabled, true)
  })

  it('defaults computer use off on parsed requests from older callers', () => {
    const request = chatRequestSchema.parse({
      provider: 'claude',
      workspacePath: 'D:/repo',
      prompt: 'Open the site.',
    })
    assert.notEqual(request.computerUseEnabled, true, '省略 = 关闭')
  })

  it('forwards computerUseEnabled to both Claude and Codex requests', () => {
    const settings = {
      codexPersonality: 'default' as const,
      codexFastMode: false,
      agentOutsideWorkspaceWriteEnabled: true,
      codexDestructiveCommandProtectionEnabled: true,
      attackPatternProtectionEnabled: false,
      codexIsolatedHomeEnabled: true,
      computerUseEnabled: true,
    }
    assert.equal(buildCodexChatRequestOverrides('claude', settings).computerUseEnabled, true)
    assert.equal(buildCodexChatRequestOverrides('codex', settings).computerUseEnabled, true)
    assert.equal(
      'computerUseEnabled' in buildCodexChatRequestOverrides('codex', { ...settings, computerUseEnabled: false }),
      false,
      '关闭时省略字段，请求 schema 默认 false',
    )
  })

  it('forwards the desktop control toggle to both providers only when it is on', () => {
    const settings = {
      codexPersonality: 'default' as const,
      codexFastMode: false,
      agentOutsideWorkspaceWriteEnabled: true,
      codexDestructiveCommandProtectionEnabled: true,
      attackPatternProtectionEnabled: false,
      codexIsolatedHomeEnabled: true,
      computerUseEnabled: false,
      desktopControlEnabled: true,
    }
    assert.equal(buildCodexChatRequestOverrides('claude', settings).desktopControlEnabled, true)
    assert.equal(buildCodexChatRequestOverrides('codex', settings).desktopControlEnabled, true)
    for (const provider of ['claude', 'codex'] as const) {
      assert.equal(
        'desktopControlEnabled' in buildCodexChatRequestOverrides(provider, { ...settings, desktopControlEnabled: false }),
        false,
        '关闭时省略字段',
      )
    }
  })

  it('forwards the JEV toggle to both providers only when it is on', () => {
    const settings = {
      codexPersonality: 'default' as const,
      codexFastMode: false,
      agentOutsideWorkspaceWriteEnabled: true,
      codexDestructiveCommandProtectionEnabled: true,
      attackPatternProtectionEnabled: false,
      codexIsolatedHomeEnabled: true,
      computerUseEnabled: false,
      jevEnabled: true,
    }
    assert.equal(buildCodexChatRequestOverrides('claude', settings).jevEnabled, true)
    assert.equal(buildCodexChatRequestOverrides('codex', settings).jevEnabled, true)
    const withUrl = { ...settings, jevApiUrl: 'https://jev.example.test/v1/systemone' }
    assert.equal(buildCodexChatRequestOverrides('claude', withUrl).jevApiUrl, 'https://jev.example.test/v1/systemone')
    assert.equal('jevEnabled' in buildCodexChatRequestOverrides('claude', { ...settings, jevEnabled: false }), false)
  })

  it('omits optional overrides when settings follow Codex defaults', () => {
    assert.deepEqual(
      buildCodexChatRequestOverrides('codex', {
        codexPersonality: 'default',
        codexFastMode: false,
        agentOutsideWorkspaceWriteEnabled: true,
        codexDestructiveCommandProtectionEnabled: true,
        attackPatternProtectionEnabled: false,
        codexIsolatedHomeEnabled: true,
        computerUseEnabled: false,
      }),
      {
        agentOutsideWorkspaceWriteEnabled: true,
        codexDestructiveCommandProtectionEnabled: true,
        attackPatternProtectionEnabled: false,
        codexIsolatedHomeEnabled: true,
      },
    )
  })

  it('maps personality and Fast mode to current app-server turn fields', () => {
    assert.deepEqual(
      buildCodexChatRequestOverrides('codex', {
        codexPersonality: 'pragmatic',
        codexFastMode: true,
        agentOutsideWorkspaceWriteEnabled: false,
        codexDestructiveCommandProtectionEnabled: false,
        attackPatternProtectionEnabled: true,
        codexIsolatedHomeEnabled: false,
        computerUseEnabled: false,
      }),
      {
        personality: 'pragmatic',
        serviceTier: 'priority',
        agentOutsideWorkspaceWriteEnabled: false,
        codexDestructiveCommandProtectionEnabled: false,
        attackPatternProtectionEnabled: true,
        codexIsolatedHomeEnabled: false,
      },
    )
  })

  it('sends the shared destructive-command protection setting to Claude without Codex-only overrides', () => {
    assert.deepEqual(
      buildCodexChatRequestOverrides('claude', {
        codexPersonality: 'friendly',
        codexFastMode: true,
        agentOutsideWorkspaceWriteEnabled: false,
        codexDestructiveCommandProtectionEnabled: true,
        attackPatternProtectionEnabled: false,
        codexIsolatedHomeEnabled: true,
        computerUseEnabled: false,
      }),
      {
        agentOutsideWorkspaceWriteEnabled: false,
        codexDestructiveCommandProtectionEnabled: true,
        attackPatternProtectionEnabled: false,
      },
    )

    assert.deepEqual(
      buildCodexChatRequestOverrides('claude', {
        codexPersonality: 'default',
        codexFastMode: false,
        agentOutsideWorkspaceWriteEnabled: true,
        codexDestructiveCommandProtectionEnabled: false,
        attackPatternProtectionEnabled: false,
        codexIsolatedHomeEnabled: true,
        computerUseEnabled: false,
      }),
      {
        agentOutsideWorkspaceWriteEnabled: true,
        codexDestructiveCommandProtectionEnabled: false,
        attackPatternProtectionEnabled: false,
      },
    )
  })
})

it('session Fast overrides either global value without leaking to Claude', () => {
  for (const global of [true, false]) {
    const settings = { ...defaultCodexChatSettings, codexFastMode: global }
    for (const local of [undefined, false, true]) {
      const saved = JSON.stringify({ ...createCard(), codexFastMode: local })
      const restored = chatCardSchema.parse(JSON.parse(saved))
      assert.equal(restored.codexFastMode, local)
      assert.equal(buildCodexChatRequestOverrides('codex', settings, restored.codexFastMode).serviceTier,
        (local ?? global) ? 'priority' : undefined)
      assert.equal(buildCodexChatRequestOverrides('claude', settings, local).serviceTier, undefined)
    }
  }
})

it('inherits reply suggestions by default and preserves explicit overrides for native Codex only', () => {
  const defaults = createDefaultSettings()
  assert.equal(defaults.replySuggestions, true)
  assert.equal(normalizeAppSettings({}).replySuggestions, true)
  assert.equal(appSettingsSchema.parse({ ...defaults, replySuggestions: undefined }).replySuggestions, true)
  for (const global of [false, true]) {
    const settings = normalizeAppSettings({ replySuggestions: global })
    assert.equal(settings.replySuggestions, global)
    for (const local of [undefined, true, false]) {
      const card = chatCardSchema.parse(JSON.parse(JSON.stringify({ ...createCard(), provider: 'codex', replySuggestions: local })))
      assert.equal(resolveReplySuggestions(card, settings), local ?? global)
      assert.equal(resolveReplySuggestions({ ...card, provider: 'claude' }, settings), false)
      assert.equal(resolveReplySuggestions({ ...card, agentEngine: 'pi-chat' }, settings), false)
    }
  }
})

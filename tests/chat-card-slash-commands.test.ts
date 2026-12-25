import assert from 'node:assert/strict'
import { test } from 'node:test'

import type { SlashCommand } from '../shared/schema.ts'
import {
  areSlashCommandListsEqual,
  getSlashCommandsLoadKey,
  resolveSlashMenuDismissedAfterQueryChange,
  resolveRemoteSlashCommands,
  resolveSlashCommandsLoadKeyAfterCancel,
  resolveSlashCommandsStatusAfterLoadStart,
  shouldLoadRemoteSlashCommands,
  shouldStartSlashCommandsLoad,
} from '../src/components/chat-card-slash-commands.ts'

const createRequest = (overrides: Partial<Parameters<typeof getSlashCommandsLoadKey>[0]> = {}) => ({
  provider: 'codex' as const,
  workspacePath: 'D:/workspace',
  language: 'en' as const,
  crossProviderSkillReuseEnabled: true,
  ...overrides,
})

test('slash command load key is stable for the same effective request', () => {
  assert.equal(
    getSlashCommandsLoadKey(createRequest({ workspacePath: '  D:/workspace  ' })),
    getSlashCommandsLoadKey(createRequest({ workspacePath: 'D:/workspace' })),
  )
})

test('slash command loader only starts again when the effective request changes', () => {
  const currentKey = getSlashCommandsLoadKey(createRequest())

  assert.equal(shouldStartSlashCommandsLoad(null, currentKey), true)
  assert.equal(shouldStartSlashCommandsLoad(currentKey, currentKey), false)
  assert.equal(
    shouldStartSlashCommandsLoad(
      currentKey,
      getSlashCommandsLoadKey(createRequest({ language: 'zh-CN' })),
    ),
    true,
  )
})

test('remote slash command discovery prewarms for the active chat card before slash typing', () => {
  assert.equal(
    shouldLoadRemoteSlashCommands({
      isToolCard: false,
      hasWorkspacePath: true,
      slashCommandsEnabled: true,
    }),
    true,
  )
  assert.equal(
    shouldLoadRemoteSlashCommands({
      isToolCard: false,
      hasWorkspacePath: true,
      slashCommandsEnabled: true,
    }),
    true,
  )
  assert.equal(
    shouldLoadRemoteSlashCommands({
      isToolCard: true,
      hasWorkspacePath: true,
      slashCommandsEnabled: true,
    }),
    false,
  )
})

test('slash command loading status update is idempotent for repeated effect scheduling', () => {
  assert.equal(resolveSlashCommandsStatusAfterLoadStart('idle'), 'loading')
  assert.equal(resolveSlashCommandsStatusAfterLoadStart('ready'), 'loading')
  assert.equal(resolveSlashCommandsStatusAfterLoadStart('error'), 'loading')
  assert.equal(resolveSlashCommandsStatusAfterLoadStart('loading'), 'loading')
})

test('cancelling an in-flight slash command load allows the same request to restart', () => {
  const currentKey = getSlashCommandsLoadKey(createRequest())
  const newerKey = getSlashCommandsLoadKey(createRequest({ language: 'zh-CN' }))

  assert.equal(resolveSlashCommandsLoadKeyAfterCancel(currentKey, currentKey), null)
  assert.equal(resolveSlashCommandsLoadKeyAfterCancel(newerKey, currentKey), newerKey)
})

test('slash menu query reset is idempotent when the menu is already open', () => {
  assert.equal(resolveSlashMenuDismissedAfterQueryChange(false), false)
  assert.equal(resolveSlashMenuDismissedAfterQueryChange(true), false)
})

test('slash command list equality keeps identical results idempotent', () => {
  const previous: SlashCommand[] = [
    { name: 'help', description: 'Help', source: 'app' },
    { name: 'plan', description: 'Plan', source: 'skill' },
  ]
  const next: SlashCommand[] = [
    { name: 'help', description: 'Help', source: 'app' },
    { name: 'plan', description: 'Plan', source: 'skill' },
  ]

  assert.equal(areSlashCommandListsEqual(previous, next), true)
  assert.equal(
    areSlashCommandListsEqual(previous, [
      { name: 'help', description: 'Help', source: 'app' },
      { name: 'plan', description: 'Plan this', source: 'skill' },
    ]),
    false,
  )
})

test('slash command list equality notices a same-named skill pointing at a different SKILL.md', () => {
  const previous: SlashCommand[] = [
    {
      name: 'plan',
      description: 'Plan',
      source: 'skill',
      skillProvider: 'claude',
      skillPath: 'C:/Users/demo/.claude/skills/plan/SKILL.md',
    },
  ]
  const next: SlashCommand[] = [
    {
      name: 'plan',
      description: 'Plan',
      source: 'skill',
      skillProvider: 'codex',
      skillPath: 'C:/Users/demo/.codex/skills/plan/SKILL.md',
    },
  ]

  assert.equal(areSlashCommandListsEqual(previous, next), false)
})

test('empty native slash command results fall back to local app commands', () => {
  const localCommands: SlashCommand[] = [
    { name: 'help', description: 'Help', source: 'app' },
  ]

  assert.equal(resolveRemoteSlashCommands([], localCommands), localCommands)
  assert.deepEqual(resolveRemoteSlashCommands([
    { name: 'compact', description: 'Compact', source: 'native' },
  ], localCommands), [
    { name: 'compact', description: 'Compact', source: 'native' },
  ])
})

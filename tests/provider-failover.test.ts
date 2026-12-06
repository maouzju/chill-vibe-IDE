import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { createDefaultState, normalizeAppSettings } from '../shared/default-state.ts'
import type { AppSettings } from '../shared/schema.ts'
import {
  getProviderFailoverBackupRank,
  getProviderFailoverChain,
  isProviderFailoverDue,
  resolveCardFailoverTarget,
} from '../shared/provider-failover.ts'
import { ideReducer } from '../src/state.ts'
import { shouldSyncRuntimeSettings } from '../src/hooks/persistence-queue.ts'

const baseSettings = (): AppSettings => {
  const settings = createDefaultState().settings
  return {
    ...settings,
    cliRoutingEnabled: true,
    cliRoutingDisabledProviders: [],
    providerProfiles: {
      ...settings.providerProfiles,
      claude: {
        activeProfileId: 'a',
        profiles: [
          { id: 'a', name: 'A', apiKey: 'k1', baseUrl: 'https://a.example' },
          { id: 'b', name: 'B', apiKey: 'k2', baseUrl: 'https://b.example', failover: true },
          { id: 'nokey', name: 'NoKey', apiKey: '', baseUrl: 'https://n.example', failover: true },
          { id: 'c', name: 'C', apiKey: 'k3', baseUrl: 'https://c.example' },
          { id: 'official', name: '官方', apiKey: '', baseUrl: '', authMode: 'cli-login', failover: true },
        ],
      },
    },
  }
}

const card = (patch: { model?: string; profileId?: string } = {}) => ({
  provider: 'claude' as const,
  model: patch.model ?? 'claude-opus-5-5',
  ...(patch.profileId ? { profileId: patch.profileId } : {}),
})

describe('provider failover chain', () => {
  it('is the active profile followed by usable backups in list order', () => {
    assert.deepEqual(
      getProviderFailoverChain(baseSettings(), 'claude').map((profile) => profile.id),
      ['a', 'b', 'official'],
    )
  })

  it('keeps the failover flag through settings normalization', () => {
    const normalized = normalizeAppSettings(baseSettings())
    assert.equal(normalized.providerProfiles.claude.profiles.find((p) => p.id === 'b')?.failover, true)
    assert.equal(normalized.providerProfiles.claude.profiles.find((p) => p.id === 'c')?.failover, undefined)
    assert.equal(normalized.providerFailoverMinutes, 30)
    assert.equal(normalizeAppSettings({ ...baseSettings(), providerFailoverMinutes: 1 }).providerFailoverMinutes, 5)
    assert.equal(normalizeAppSettings({ ...baseSettings(), providerFailoverMinutes: 45 }).providerFailoverMinutes, 45)
  })

  it('numbers usable backups by their placement order and updates priority when reordered', () => {
    const state = {
      ...createDefaultState(),
      settings: baseSettings(),
    }

    assert.equal(getProviderFailoverBackupRank(state.settings, 'claude', 'a'), null)
    assert.equal(getProviderFailoverBackupRank(state.settings, 'claude', 'b'), 1)
    assert.equal(getProviderFailoverBackupRank(state.settings, 'claude', 'nokey'), null)
    assert.equal(getProviderFailoverBackupRank(state.settings, 'claude', 'c'), null)
    assert.equal(getProviderFailoverBackupRank(state.settings, 'claude', 'official'), 2)

    const reorderAction = {
      type: 'reorderProviderProfile' as const,
      provider: 'claude' as const,
      profileId: 'official',
      targetProfileId: 'b',
      placement: 'before' as const,
    }
    assert.equal(shouldSyncRuntimeSettings(reorderAction), true)

    const reordered = ideReducer(state, reorderAction)
    assert.deepEqual(
      getProviderFailoverChain(reordered.settings, 'claude').map((profile) => profile.id),
      ['a', 'official', 'b'],
    )
    assert.equal(getProviderFailoverBackupRank(reordered.settings, 'claude', 'official'), 1)
    assert.equal(getProviderFailoverBackupRank(reordered.settings, 'claude', 'b'), 2)
    assert.deepEqual(resolveCardFailoverTarget(reordered.settings, card()), {
      profileId: 'official',
      fromLabel: 'A',
      toLabel: '官方',
    })
  })
})

describe('resolveCardFailoverTarget', () => {
  it('moves a card following the global profile to the next backup only', () => {
    assert.deepEqual(resolveCardFailoverTarget(baseSettings(), card()), {
      profileId: 'b',
      fromLabel: 'A',
      toLabel: 'B',
    })
  })

  it('does nothing when auto-switch is turned off', () => {
    assert.equal(resolveCardFailoverTarget({ ...baseSettings(), providerFailoverEnabled: false }, card()), null)
    assert.equal(normalizeAppSettings(baseSettings()).providerFailoverEnabled, true)
    assert.equal(
      normalizeAppSettings({ ...baseSettings(), providerFailoverEnabled: false }).providerFailoverEnabled,
      false,
    )
  })

  it('walks the chain from the pinned profile and wraps back to follow-global', () => {
    assert.equal(resolveCardFailoverTarget(baseSettings(), card({ profileId: 'b' }))?.profileId, 'official')
    assert.deepEqual(resolveCardFailoverTarget(baseSettings(), card({ profileId: 'official' })), {
      profileId: '',
      fromLabel: '官方',
      toLabel: 'A',
    })
  })

  it('starts from the chain head when the card is pinned outside the chain', () => {
    assert.equal(resolveCardFailoverTarget(baseSettings(), card({ profileId: 'c' }))?.profileId, '')
  })

  it('does nothing without at least two usable profiles', () => {
    const settings = baseSettings()
    settings.providerProfiles.claude.profiles = settings.providerProfiles.claude.profiles.map((profile) => ({
      ...profile,
      failover: false,
    }))
    assert.equal(resolveCardFailoverTarget(settings, card()), null)
  })

  it('leaves local-model and model-bound cards alone, and unpinned cards when routing is off', () => {
    const settings = baseSettings()
    assert.equal(resolveCardFailoverTarget(settings, card({ model: '__local__:abc' })), null)

    const bound = {
      ...settings,
      modelPickerCustomModels: [
        { provider: 'claude' as const, model: 'my-model', label: 'mine', profileId: 'c' },
      ],
    } as AppSettings
    assert.equal(resolveCardFailoverTarget(bound, card({ model: 'my-model' })), null)

    const routingOff = { ...settings, cliRoutingDisabledProviders: ['claude'] } as AppSettings
    assert.equal(resolveCardFailoverTarget(routingOff, card()), null)
    assert.equal(resolveCardFailoverTarget(routingOff, card({ profileId: 'b' }))?.profileId, 'official')
  })
})

describe('isProviderFailoverDue', () => {
  it('fires once the failure streak reaches the configured minutes', () => {
    assert.equal(isProviderFailoverDue(1_000, 1_000 + 29 * 60_000, 30), false)
    assert.equal(isProviderFailoverDue(1_000, 1_000 + 30 * 60_000, 30), true)
    assert.equal(isProviderFailoverDue(undefined, Date.now(), 30), false)
  })
})

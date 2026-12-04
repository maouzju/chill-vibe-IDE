import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { createDefaultState } from '../shared/default-state.ts'
import type { AppSettings } from '../shared/schema.ts'
import {
  describeProfileRelayHealth,
  formatRelayHealthLine,
  isFirstTokenSseBlock,
  relayKeyForBaseUrl,
  relayKeyForProfile,
  resolveTurnRelay,
  summarizeRelayHealth,
  type RelayHealthEntry,
} from '../shared/relay-health.ts'

const baseSettings = (): AppSettings => {
  const settings = createDefaultState().settings
  return {
    ...settings,
    cliRoutingEnabled: true,
    providerProfiles: {
      ...settings.providerProfiles,
      claude: {
        activeProfileId: 'duck',
        profiles: [
          { id: 'duck', name: 'duck', apiKey: 'k1', baseUrl: 'https://api.duck.example/ ' },
          { id: 'relay-b', name: 'RELAY-B', apiKey: 'k2', baseUrl: 'https://RELAY-B.example' },
          { id: 'official', name: '官方', apiKey: '', baseUrl: '', authMode: 'cli-login' },
          { id: 'empty-url', name: '默认地址', apiKey: 'k3', baseUrl: '' },
        ],
      },
    },
  }
}

describe('relay identity', () => {
  it('keys a relay by provider and normalized upstream address, so proxy entries and profiles meet', () => {
    assert.equal(relayKeyForBaseUrl('claude', 'https://api.duck.example/'), 'claude|https://api.duck.example')
    assert.equal(relayKeyForBaseUrl('claude', ' HTTPS://Api.Duck.Example// '), 'claude|https://api.duck.example')
    const settings = baseSettings()
    assert.equal(
      relayKeyForProfile('claude', settings.providerProfiles.claude.profiles[0]),
      'claude|https://api.duck.example',
    )
    // 没填地址的条目走 CLI 官方默认地址，与 server/providers.ts 选路一致。
    assert.equal(
      relayKeyForProfile('claude', settings.providerProfiles.claude.profiles[3]),
      'claude|https://api.anthropic.com',
    )
    assert.equal(relayKeyForProfile('claude', settings.providerProfiles.claude.profiles[2]), 'claude|cli-login')
  })

  it('resolves the relay a turn ran on the same way the server picks the runtime', () => {
    const settings = baseSettings()
    assert.deepEqual(resolveTurnRelay(settings, 'claude', 'claude-opus-5'), {
      key: 'claude|https://api.duck.example',
      label: 'duck',
    })

    // 模型绑定的 profile 优先于当前启用的。
    const bound: AppSettings = {
      ...settings,
      modelPickerCustomModels: [
        { id: 'm1', provider: 'claude', model: 'relay-b-model', label: '', profileId: 'relay-b' },
      ] as AppSettings['modelPickerCustomModels'],
    }
    assert.deepEqual(resolveTurnRelay(bound, 'claude', 'relay-b-model'), {
      key: 'claude|https://relay-b.example',
      label: 'RELAY-B',
    })

    // 卡片单独钉住的接口优先于模型绑定，路由开关关着也照样生效（2026-12-05）。
    assert.deepEqual(resolveTurnRelay({ ...bound, cliRoutingEnabled: false }, 'claude', 'relay-b-model', 'empty-url'), {
      key: 'claude|https://api.anthropic.com',
      label: '默认地址',
    })
    assert.deepEqual(resolveTurnRelay(settings, 'claude', 'claude-opus-5', 'official'), {
      key: 'claude|cli-login',
      label: '官方',
    })
    // 钉住的接口被删了：按跟随全局记账。
    assert.equal(resolveTurnRelay(settings, 'claude', 'claude-opus-5', 'gone').key, 'claude|https://api.duck.example')

    // 路由关着：走 CLI 自带配置。
    assert.equal(
      resolveTurnRelay({ ...settings, cliRoutingEnabled: false }, 'claude', 'claude-opus-5').key,
      'claude|cli-default',
    )

    // 官方会员登录。
    const official: AppSettings = {
      ...settings,
      providerProfiles: {
        ...settings.providerProfiles,
        claude: { ...settings.providerProfiles.claude, activeProfileId: 'official' },
      },
    }
    assert.deepEqual(resolveTurnRelay(official, 'claude', 'claude-opus-5'), {
      key: 'claude|cli-login',
      label: '官方',
    })
  })

  it('resolves local model entries to their own endpoint, not the active profile', () => {
    const settings: AppSettings = {
      ...baseSettings(),
      localModelEntries: [
        { id: 'local-1', label: 'Qwen 本地', harness: 'claude', baseUrl: 'http://127.0.0.1:11434', apiKey: '', model: 'qwen' },
      ],
    }
    assert.deepEqual(resolveTurnRelay(settings, 'claude', '__local__:local-1'), {
      key: 'claude|local:local-1',
      label: 'Qwen 本地',
    })
  })
})

describe('relay health summary', () => {
  const now = 10_000_000
  const upstream = 'https://api.duck.example'
  const entry = (patch: Partial<RelayHealthEntry>): RelayHealthEntry => ({
    timestamp: now - 60_000,
    provider: 'claude',
    event: 'request',
    upstream,
    ...patch,
  })

  it('counts requests, failure rate over upstream attempts, and average first-token wait for one relay', () => {
    const entries: RelayHealthEntry[] = [
      entry({ firstTokenMs: 2_000 }),
      entry({ firstTokenMs: 4_000 }),
      // 第三个请求先 503 一次、重试成功：发出的上游请求 = 3 + 1。
      entry({ firstTokenMs: 9_000 }),
      entry({ event: 'disconnect' }),
      entry({ event: 'recovery_success' }),
      // 别家的、超出 1 小时的、没有上游地址的（渲染端补记）都不算。
      entry({ upstream: 'https://relay-b.example', firstTokenMs: 100 }),
      entry({ timestamp: now - 3_700_000, firstTokenMs: 100 }),
      entry({ upstream: undefined, event: 'disconnect' }),
      entry({ provider: 'codex' }),
    ]

    const summary = summarizeRelayHealth(entries, relayKeyForBaseUrl('claude', 'https://API.duck.example/'), now)
    assert.equal(summary.requests, 3)
    assert.equal(summary.attempts, 4)
    assert.equal(summary.failedAttempts, 1)
    assert.equal(summary.failRate, 0.25)
    assert.equal(summary.avgFirstTokenMs, 5_000)
  })

  it('does not count the final give-up as another attempt', () => {
    const entries: RelayHealthEntry[] = [
      entry({}),
      entry({ event: 'disconnect' }),
      entry({ event: 'disconnect' }),
      entry({ event: 'recovery_fail' }),
    ]
    const summary = summarizeRelayHealth(entries, relayKeyForBaseUrl('claude', upstream), now)
    // 1 个请求：第一次失败 → 重试一次又失败 → 放弃。发出 2 次，失败 2 次。
    assert.equal(summary.attempts, 2)
    assert.equal(summary.failedAttempts, 2)
    assert.equal(summary.failRate, 1)
    assert.equal(summary.avgFirstTokenMs, null)
  })

  it('reports no requests as such instead of a 0% failure rate', () => {
    const summary = summarizeRelayHealth([], relayKeyForBaseUrl('claude', upstream), now)
    assert.equal(summary.requests, 0)
    assert.equal(summary.failRate, null)
    assert.equal(formatRelayHealthLine(summary, 'zh-CN'), '近 1 小时没有请求')
  })

  it('formats the same three numbers for every relay', () => {
    const line = formatRelayHealthLine(
      { requests: 120, attempts: 124, failedAttempts: 4, failRate: 4 / 124, avgFirstTokenMs: 4_230 },
      'zh-CN',
    )
    assert.equal(line, '近 1 小时 120 次请求 · 失败 3.2% · 首字平均 4.2 秒')
    assert.equal(
      formatRelayHealthLine({ requests: 2, attempts: 2, failedAttempts: 0, failRate: 0, avgFirstTokenMs: null }, 'en'),
      'Last hour: 2 requests · 0% failed · first token —',
    )
  })
})

describe('relay health line per profile', () => {
  const profile = { id: 'p', name: 'duck', apiKey: 'k', baseUrl: 'https://api.duck.example' }
  const entries: RelayHealthEntry[] = [
    { timestamp: 9_000_000, provider: 'claude', event: 'request', upstream: 'https://api.duck.example/', firstTokenMs: 3_000 },
  ]

  it('says plainly when a relay is not tracked instead of showing zero requests', () => {
    const base = { entries, now: 9_100_000, language: 'zh-CN' as const }
    assert.equal(
      describeProfileRelayHealth({ ...base, settings: { resilientProxyEnabled: true }, provider: 'claude', profile }),
      '近 1 小时 1 次请求 · 失败 0% · 首字平均 3 秒',
    )
    assert.equal(
      describeProfileRelayHealth({ ...base, settings: { resilientProxyEnabled: false }, provider: 'claude', profile }),
      '断线续传关着，不统计',
    )
    assert.equal(
      describeProfileRelayHealth({
        ...base,
        settings: { resilientProxyEnabled: true },
        provider: 'claude',
        profile: { ...profile, authMode: 'cli-login' as const },
      }),
      '官方登录直连，不经过本地代理，不统计',
    )
    // Gemini 的清洗代理与断线续传开关无关，只看有没有自定义地址。
    assert.equal(
      describeProfileRelayHealth({ ...base, settings: { resilientProxyEnabled: false }, provider: 'gemini', profile: { ...profile, baseUrl: '' } }),
      '官方地址直连，不经过本地代理，不统计',
    )
    assert.equal(
      describeProfileRelayHealth({ ...base, settings: { resilientProxyEnabled: false }, provider: 'gemini', profile }),
      '近 1 小时没有请求',
    )
  })
})

describe('first-token SSE detection', () => {
  it('skips heartbeats and stream openers, counts the first real output block', () => {
    assert.equal(isFirstTokenSseBlock(': ping'), false)
    assert.equal(isFirstTokenSseBlock('event: ping\ndata: {"type":"ping"}'), false)
    assert.equal(isFirstTokenSseBlock('event: message_start\ndata: {"type":"message_start"}'), false)
    assert.equal(isFirstTokenSseBlock('event: response.created\ndata: {"type":"response.created"}'), false)
    assert.equal(isFirstTokenSseBlock('event: error\ndata: {"type":"error"}'), false)
    assert.equal(isFirstTokenSseBlock('data: [DONE]'), false)
    assert.equal(
      isFirstTokenSseBlock('event: content_block_start\ndata: {"type":"content_block_start","index":0}'),
      true,
    )
    assert.equal(isFirstTokenSseBlock('event: response.output_text.delta\ndata: {"delta":"hi"}'), true)
    // chat completions / Gemini：没有 event 行，data 本身就是输出。
    assert.equal(isFirstTokenSseBlock('data: {"choices":[{"delta":{"content":"hi"}}]}'), true)
  })
})

import assert from 'node:assert/strict'
import { afterEach, beforeEach, describe, it } from 'node:test'
import { mkdir, readFile, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { createDefaultState } from '../shared/default-state.ts'
import { mergeImportedProviderProfiles } from '../shared/provider-profile-import.ts'
import type { AppSettings } from '../shared/schema.ts'

type RestorableEnvVar =
  | 'CLAUDE_CODE_AUTO_COMPACT_WINDOW'
  | 'CLAUDE_CONFIG_DIR'
  | 'CLAUDE_CODE_MAX_CONTEXT_TOKENS'
  | 'CLAUDE_CODE_DISABLE_1M_CONTEXT'
  | 'ANTHROPIC_DEFAULT_OPUS_MODEL'
  | 'ANTHROPIC_DEFAULT_SONNET_MODEL'
  | 'OPENAI_API_KEY'
  | 'OPENAI_BASE_URL'
  | 'ANTHROPIC_API_KEY'
  | 'ANTHROPIC_AUTH_TOKEN'
  | 'ANTHROPIC_BASE_URL'

const restoreEnvVar = (name: RestorableEnvVar, value: string | undefined) => {
  if (typeof value === 'string') {
    process.env[name] = value
    return
  }

  delete process.env[name]
}

describe('provider runtime routing', () => {
  it('strict Gemini default endpoint cannot inherit a host relay or its Google key', async () => {
    const { resolveProviderRuntime, setProviderRuntimeSettingsOverride } = await import('../server/providers.ts')
    const settings = createDefaultState('').settings
    settings.providerProfiles.gemini.profiles = [{ id: 'direct', apiKey: 'direct-key', baseUrl: '', name: 'direct' }]
    const host = { GOOGLE_GEMINI_BASE_URL: 'https://host.invalid', GOOGLE_API_KEY: 'host-key' }
    const saved = Object.keys(host).map(key => [key, process.env[key]] as const)
    Object.assign(process.env, host)
    setProviderRuntimeSettingsOverride(settings)
    try {
      const { env } = await resolveProviderRuntime('gemini', { profileId: 'direct', requireProfile: true })
      assert.equal(env.GOOGLE_GEMINI_BASE_URL, undefined)
      assert.equal(env.GOOGLE_API_KEY, undefined)
      assert.equal(env.GEMINI_API_KEY, 'direct-key')
      assert.equal(process.env.GOOGLE_API_KEY, 'host-key')
    } finally {
      setProviderRuntimeSettingsOverride(null)
      for (const [key, value] of saved) {
        if (value === undefined) delete process.env[key]
        else process.env[key] = value
      }
    }
  })

  it('strict child profile never falls back to the active account after deletion', async () => {
    const { resolveProviderRuntime, setProviderRuntimeSettingsOverride } = await import('../server/providers.ts')
    const settings = createDefaultState('').settings
    settings.cliRoutingEnabled = true
    settings.resilientProxyEnabled = false
    settings.providerProfiles.codex = { activeProfileId: 'global', profiles: [
      { id: 'global', name: 'Global', apiKey: 'global-key', baseUrl: 'http://localhost:2345/v1' },
    ] }
    setProviderRuntimeSettingsOverride(settings)
    try {
      const profileId = 'deleted'
      await assert.rejects(resolveProviderRuntime('codex', { profileId, requireProfile: true }), /profile/i)
      assert.equal((await resolveProviderRuntime('codex', { profileId })).env.OPENAI_API_KEY, 'global-key')
      settings.providerProfiles.codex.profiles.push({ id: 'global', name: 'Other', apiKey: 'other-key', baseUrl: '' })
      await assert.rejects(resolveProviderRuntime('codex', { profileId: 'global', requireProfile: true }), /profile/i)
    } finally {
      setProviderRuntimeSettingsOverride(null)
    }
  })
  let tmpDir: string

  beforeEach(async () => {
    tmpDir = path.join(
      os.tmpdir(),
      `chill-vibe-provider-runtime-${Date.now()}-${Math.random().toString(36).slice(2)}`,
    )
    await mkdir(tmpDir, { recursive: true })
    process.env.CHILL_VIBE_DATA_DIR = tmpDir
  })

  afterEach(async () => {
    delete process.env.CHILL_VIBE_DATA_DIR
    await rm(tmpDir, { recursive: true, force: true }).catch(() => {})
  })

  it('does not inject provider profile settings when both CLI routing and resilient proxy are disabled', async () => {
    const { saveState } = await import('../server/state-store.ts')
    const { resolveProviderRuntime } = await import('../server/providers.ts')
    const state = createDefaultState('')
    const originalOpenAiApiKey = process.env.OPENAI_API_KEY
    const originalOpenAiBaseUrl = process.env.OPENAI_BASE_URL

    delete process.env.OPENAI_API_KEY
    delete process.env.OPENAI_BASE_URL

    state.settings.cliRoutingEnabled = false
    state.settings.resilientProxyEnabled = false
    state.settings.providerProfiles.codex = {
      activeProfileId: 'codex-profile-1',
      profiles: [
        {
          id: 'codex-profile-1',
          name: 'Codex Proxy',
          apiKey: 'sk-codex',
          baseUrl: 'https://codex.example/v1',
        },
      ],
    }

    await saveState(state)

    try {
      const runtime = await resolveProviderRuntime('codex')

      assert.deepEqual(runtime.args, [])
      assert.equal(runtime.env.OPENAI_API_KEY, undefined)
      assert.equal(runtime.env.OPENAI_BASE_URL, undefined)
      assert.notEqual(runtime.env.OPENAI_API_KEY, 'sk-codex')
      assert.notEqual(runtime.env.OPENAI_BASE_URL, 'https://codex.example/v1')
    } finally {
      restoreEnvVar('OPENAI_API_KEY', originalOpenAiApiKey)
      restoreEnvVar('OPENAI_BASE_URL', originalOpenAiBaseUrl)
    }
  })

  it('skips injection only for the provider whose routing is individually disabled', async () => {
    const { saveState } = await import('../server/state-store.ts')
    const { resolveProviderRuntime } = await import('../server/providers.ts')
    const state = createDefaultState('')
    const originalOpenAiApiKey = process.env.OPENAI_API_KEY
    const originalOpenAiBaseUrl = process.env.OPENAI_BASE_URL
    delete process.env.OPENAI_API_KEY
    delete process.env.OPENAI_BASE_URL

    state.settings.cliRoutingEnabled = true
    state.settings.cliRoutingDisabledProviders = ['codex']
    state.settings.resilientProxyEnabled = false
    state.settings.providerProfiles.codex = {
      activeProfileId: 'codex-profile-1',
      profiles: [{ id: 'codex-profile-1', name: 'Codex Proxy', apiKey: 'sk-codex', baseUrl: 'https://codex.example/v1' }],
    }
    state.settings.providerProfiles.claude = {
      activeProfileId: 'claude-profile-1',
      profiles: [{ id: 'claude-profile-1', name: 'Claude Proxy', apiKey: 'sk-claude', baseUrl: 'https://claude.example' }],
    }
    await saveState(state)

    try {
      const codex = await resolveProviderRuntime('codex')
      assert.deepEqual(codex.args, [])
      assert.equal(codex.env.OPENAI_API_KEY, undefined)
      const claude = await resolveProviderRuntime('claude')
      assert.equal(claude.env.ANTHROPIC_BASE_URL, 'https://claude.example')
    } finally {
      restoreEnvVar('OPENAI_API_KEY', originalOpenAiApiKey)
      restoreEnvVar('OPENAI_BASE_URL', originalOpenAiBaseUrl)
    }
  })

  it('does not inject provider profile settings when only resilient proxy is enabled (CLI routing controls injection)', async () => {
    const { saveState } = await import('../server/state-store.ts')
    const { resolveProviderRuntime } = await import('../server/providers.ts')
    const state = createDefaultState('')
    const originalOpenAiApiKey = process.env.OPENAI_API_KEY
    const originalOpenAiBaseUrl = process.env.OPENAI_BASE_URL

    delete process.env.OPENAI_API_KEY
    delete process.env.OPENAI_BASE_URL

    state.settings.cliRoutingEnabled = false
    state.settings.resilientProxyEnabled = true
    state.settings.providerProfiles.codex = {
      activeProfileId: 'codex-profile-1',
      profiles: [
        {
          id: 'codex-profile-1',
          name: 'Codex Proxy',
          apiKey: 'sk-codex',
          baseUrl: 'https://codex.example/v1',
        },
      ],
    }

    await saveState(state)

    try {
      const runtime = await resolveProviderRuntime('codex')

      assert.deepEqual(runtime.args, [])
      assert.equal(runtime.env.OPENAI_API_KEY, undefined)
      assert.equal(runtime.env.OPENAI_BASE_URL, undefined)
    } finally {
      restoreEnvVar('OPENAI_API_KEY', originalOpenAiApiKey)
      restoreEnvVar('OPENAI_BASE_URL', originalOpenAiBaseUrl)
    }
  })

  it('prefers staged runtime settings over stale persisted routing settings before the next save flushes', async () => {
    const { saveState } = await import('../server/state-store.ts')
    const { resolveProviderRuntime, setProviderRuntimeSettingsOverride } = await import('../server/providers.ts')
    const persistedState = createDefaultState('')
    const stagedState = createDefaultState('')
    const originalOpenAiApiKey = process.env.OPENAI_API_KEY
    const originalOpenAiBaseUrl = process.env.OPENAI_BASE_URL

    delete process.env.OPENAI_API_KEY
    delete process.env.OPENAI_BASE_URL

    persistedState.settings.cliRoutingEnabled = false
    await saveState(persistedState)

    stagedState.settings.cliRoutingEnabled = true
    stagedState.settings.resilientProxyEnabled = false
    stagedState.settings.providerProfiles.codex = {
      activeProfileId: 'codex-profile-1',
      profiles: [
        {
          id: 'codex-profile-1',
          name: 'Codex Proxy',
          apiKey: 'sk-codex',
          baseUrl: 'https://codex.example/v1',
        },
      ],
    }

    setProviderRuntimeSettingsOverride(stagedState.settings)

    try {
      const runtime = await resolveProviderRuntime('codex')

      assert.equal(runtime.env.OPENAI_API_KEY, 'sk-codex')
      assert.equal(runtime.env.OPENAI_BASE_URL, 'https://codex.example/v1')
      assert.notDeepEqual(runtime.args, [])
    } finally {
      setProviderRuntimeSettingsOverride(null)
      restoreEnvVar('OPENAI_API_KEY', originalOpenAiApiKey)
      restoreEnvVar('OPENAI_BASE_URL', originalOpenAiBaseUrl)
    }
  })

  it('passes resilient proxy timeout and retry settings into the runtime proxy', async () => {
    const { saveState } = await import('../server/state-store.ts')
    const { resolveProviderRuntime, setProviderRuntimeSettingsOverride } = await import('../server/providers.ts')
    const { resilientProxyPool } = await import('../server/resilient-proxy.ts')
    const state = createDefaultState('')
    const originalResolveBaseUrl = resilientProxyPool.resolveBaseUrl.bind(resilientProxyPool)
    const captured: Array<{ provider: string; baseUrl: string; config: unknown }> = []

    state.settings.cliRoutingEnabled = true
    state.settings.resilientProxyEnabled = true
    state.settings.resilientProxyStallTimeoutSec = 123
    state.settings.resilientProxyFirstByteTimeoutSec = 234
    state.settings.resilientProxyMaxRetries = -1
    state.settings.providerProfiles.codex = {
      activeProfileId: 'codex-profile-1',
      profiles: [
        {
          id: 'codex-profile-1',
          name: 'Codex Proxy',
          apiKey: 'sk-codex',
          baseUrl: 'https://codex.example/v1',
        },
      ],
    }

    await saveState(state)
    setProviderRuntimeSettingsOverride(state.settings)

    resilientProxyPool.resolveBaseUrl = (async (provider, baseUrl, config) => {
      captured.push({ provider, baseUrl, config })
      return 'http://127.0.0.1:43210/v1'
    }) as typeof resilientProxyPool.resolveBaseUrl

    try {
      const runtime = await resolveProviderRuntime('codex')

      assert.equal(runtime.env.OPENAI_BASE_URL, 'http://127.0.0.1:43210/v1')
      assert.deepEqual(captured, [
        {
          provider: 'codex',
          baseUrl: 'https://codex.example/v1',
          config: {
            firstByteTimeoutMs: 660_000,
            stallTimeoutMs: 660_000,
            maxRecoveryRetries: -1,
          },
        },
      ])
      assert.equal(runtime.codexTimeouts?.reconnectFirstByteMs, 234_000)
      assert.equal(runtime.codexTimeouts?.reconnectStallMs, 123_000)
      assert.match(runtime.args.join(' '), /stream_idle_timeout_ms = 660000/)
      setProviderRuntimeSettingsOverride({ ...state.settings, codexSilenceTimeoutMinutes: 1 })
      const short = await resolveProviderRuntime('codex')
      assert.match(short.args.join(' '), /stream_idle_timeout_ms = 120000/)
      assert.deepEqual(captured[1].config, {
        firstByteTimeoutMs: 234_000, stallTimeoutMs: 123_000, maxRecoveryRetries: -1,
      })
    } finally {
      resilientProxyPool.resolveBaseUrl = originalResolveBaseUrl
      setProviderRuntimeSettingsOverride(null)
    }
  })

})

describe('cc-switch provider profile import merge', () => {
  it('preserves existing secrets when a re-import omits the api key and keeps the current usable profile active', () => {
    const result = mergeImportedProviderProfiles(
      {
        activeProfileId: 'cc-switch:codex:default',
        profiles: [
          {
            id: 'cc-switch:codex:default',
            name: 'Codex Proxy',
            apiKey: 'sk-existing',
            baseUrl: 'https://codex.example/v1',
          },
        ],
      },
      'codex',
      [
        {
          sourceId: 'default',
          provider: 'codex',
          name: 'Codex Proxy',
          apiKey: '',
          baseUrl: '',
          active: true,
        },
      ],
    )

    assert.equal(result.collection.activeProfileId, 'cc-switch:codex:default')
    assert.deepEqual(result.collection.profiles, [
      {
        id: 'cc-switch:codex:default',
        name: 'Codex Proxy',
        apiKey: 'sk-existing',
        baseUrl: 'https://codex.example/v1',
      },
    ])
  })

  it('does not switch the active profile to a newly imported entry that lacks an api key', () => {
    const result = mergeImportedProviderProfiles(
      {
        activeProfileId: 'manual-codex',
        profiles: [
          {
            id: 'manual-codex',
            name: 'Manual Codex',
            apiKey: 'sk-manual',
            baseUrl: 'https://manual.example/v1',
          },
        ],
      },
      'codex',
      [
        {
          sourceId: 'default',
          provider: 'codex',
          name: 'Codex Import',
          apiKey: '',
          baseUrl: 'https://codex.example/v1',
          active: true,
        },
      ],
    )

    assert.equal(result.collection.activeProfileId, 'manual-codex')
    assert.deepEqual(result.collection.profiles, [
      {
        id: 'manual-codex',
        name: 'Manual Codex',
        apiKey: 'sk-manual',
        baseUrl: 'https://manual.example/v1',
      },
      {
        id: 'cc-switch:codex:default',
        name: 'Codex Import',
        apiKey: '',
        baseUrl: 'https://codex.example/v1',
      },
    ])
  })

  // 这三条一律走 setProviderRuntimeSettingsOverride 注入，不落盘。
  // 2026-08-23 实测：走 saveState 时 CHILL_VIBE_DATA_DIR 对已被 import 的 state-store 不再生效，
  // 测试会读到开发机 .chill-vibe/state.json 里的真实中转站配置（断言里冒出 relay-a.example）。
  const stageSettings = (localModelEntries: AppSettings['localModelEntries']) => {
    const state = createDefaultState('')
    state.settings.cliRoutingEnabled = true
    state.settings.resilientProxyEnabled = false
    state.settings.providerProfiles.claude = {
      activeProfileId: 'claude-cloud',
      profiles: [
        { id: 'claude-cloud', name: 'Cloud', apiKey: 'sk-cloud', baseUrl: 'https://cloud.example' },
      ],
    }
    state.settings.localModelEntries = localModelEntries
    return state.settings
  }

  const localEntry = {
    id: 'local-1',
    label: '本机 Qwen',
    harness: 'claude' as const,
    baseUrl: 'http://127.0.0.1:11434',
    apiKey: 'local',
    model: 'qwen3-coder:30b',
  }

  // 本地模型条目要逐卡生效：传了条目就必须用条目的端点，而不是全局 active profile。
  // 否则「这张卡用本地模型、那张卡用云端」根本无法成立（需求 #4）。
  it('routes a local model entry to its own endpoint instead of the active profile', async () => {
    const { resolveProviderRuntime, setProviderRuntimeSettingsOverride } = await import(
      '../server/providers.ts'
    )
    setProviderRuntimeSettingsOverride(stageSettings([localEntry]))

    try {
      const runtime = await resolveProviderRuntime('claude', { localModelId: 'local-1' })

      assert.equal(runtime.env.ANTHROPIC_BASE_URL, 'http://127.0.0.1:11434')
      assert.equal(runtime.env.ANTHROPIC_AUTH_TOKEN, 'local')
      assert.equal(runtime.env.ANTHROPIC_API_KEY, 'local')
    } finally {
      setProviderRuntimeSettingsOverride(null)
    }
  })

  // 用户只该被要求填「驱动方式」和「模型名」两项。地址与密钥留空时后端自己补：
  // 本机 Ollama 的默认地址，且 codex 要带 /v1 而 claude 填到主机根 —— 让用户去记这个差异
  // 是纯粹的负担（填错的表现是 404 /responses，根本看不出是少了 /v1）。
  it('fills in the local Ollama endpoint when the entry leaves base url blank', async () => {
    const { resolveProviderRuntime, setProviderRuntimeSettingsOverride } = await import(
      '../server/providers.ts'
    )
    setProviderRuntimeSettingsOverride(
      stageSettings([
        { ...localEntry, id: 'claude-blank', harness: 'claude', baseUrl: '', apiKey: '' },
      ]),
    )

    try {
      const runtime = await resolveProviderRuntime('claude', { localModelId: 'claude-blank' })
      assert.equal(runtime.env.ANTHROPIC_BASE_URL, 'http://127.0.0.1:11434')
      // 空 apiKey 不能让整段注入被 `if (!apiKey)` 短路吃掉 —— 本地服务本来就不校验密钥。
      assert.ok(runtime.env.ANTHROPIC_AUTH_TOKEN)
    } finally {
      setProviderRuntimeSettingsOverride(null)
    }
  })

  it('adds the /v1 suffix for blank codex local entries', async () => {
    const { resolveProviderRuntime, setProviderRuntimeSettingsOverride } = await import(
      '../server/providers.ts'
    )
    setProviderRuntimeSettingsOverride(
      stageSettings([
        { ...localEntry, id: 'codex-blank', harness: 'codex', baseUrl: '', apiKey: '' },
      ]),
    )

    try {
      const runtime = await resolveProviderRuntime('codex', { localModelId: 'codex-blank' })
      assert.equal(runtime.env.OPENAI_BASE_URL, 'http://127.0.0.1:11434/v1')
      assert.ok(runtime.env.OPENAI_API_KEY)
    } finally {
      setProviderRuntimeSettingsOverride(null)
    }
  })

  // 症状：把条目的 harness 从 claude 切到 codex 后，卡片一发消息就
  //   `404 page not found, url: /responses`。
  // 根因：补 /v1 只在 baseUrl **留空**时生效（上一条 blank 测试覆盖的那条路径）。用户手填
  //   `http://127.0.0.1:11434`（Ollama 官方文档里到处都是这个不带 /v1 的地址），或者先按
  //   claude 填好主机根、之后再改 harness，都会掉进「填了、但缺 /v1」这道夹缝。
  // 被否决的替代方案：在 UI 切 harness 时顺手改写用户填的地址 —— 那是在用户眼皮底下动他的
  //   输入框，且绕不开手填这条路径。端点形状是 CLI 协议的硬要求，就该在拼 env 的地方兜住。
  it('adds the /v1 suffix when a codex local entry supplies a host root', async () => {
    const { resolveProviderRuntime, setProviderRuntimeSettingsOverride } = await import(
      '../server/providers.ts'
    )
    setProviderRuntimeSettingsOverride(
      stageSettings([
        { ...localEntry, id: 'codex-root', harness: 'codex', baseUrl: 'http://127.0.0.1:11434' },
        { ...localEntry, id: 'codex-slash', harness: 'codex', baseUrl: 'http://127.0.0.1:11434/' },
        { ...localEntry, id: 'codex-v1', harness: 'codex', baseUrl: 'http://127.0.0.1:11434/v1' },
      ]),
    )

    try {
      const root = await resolveProviderRuntime('codex', { localModelId: 'codex-root' })
      assert.equal(root.env.OPENAI_BASE_URL, 'http://127.0.0.1:11434/v1')

      const slash = await resolveProviderRuntime('codex', { localModelId: 'codex-slash' })
      assert.equal(slash.env.OPENAI_BASE_URL, 'http://127.0.0.1:11434/v1')

      // 幂等：已经带 /v1 的地址不能被补成 /v1/v1。
      const already = await resolveProviderRuntime('codex', { localModelId: 'codex-v1' })
      assert.equal(already.env.OPENAI_BASE_URL, 'http://127.0.0.1:11434/v1')
    } finally {
      setProviderRuntimeSettingsOverride(null)
    }
  })

  // 反向守卫：claude harness 填到主机根才是对的（CLI 自己补 /v1/messages）。
  // 若上面那条补丁写成不分 harness 一律加 /v1，这里会立刻红。
  it('never appends /v1 for a claude local entry', async () => {
    const { resolveProviderRuntime, setProviderRuntimeSettingsOverride } = await import(
      '../server/providers.ts'
    )
    setProviderRuntimeSettingsOverride(
      stageSettings([
        { ...localEntry, id: 'claude-root', harness: 'claude', baseUrl: 'http://127.0.0.1:11434' },
      ]),
    )

    try {
      const runtime = await resolveProviderRuntime('claude', { localModelId: 'claude-root' })
      assert.equal(runtime.env.ANTHROPIC_BASE_URL, 'http://127.0.0.1:11434')
    } finally {
      setProviderRuntimeSettingsOverride(null)
    }
  })

  it('still honours an explicitly configured base url', async () => {
    const { resolveProviderRuntime, setProviderRuntimeSettingsOverride } = await import(
      '../server/providers.ts'
    )
    setProviderRuntimeSettingsOverride(
      stageSettings([{ ...localEntry, baseUrl: 'http://192.168.1.9:1234' }]),
    )

    try {
      const runtime = await resolveProviderRuntime('claude', { localModelId: 'local-1' })
      assert.equal(runtime.env.ANTHROPIC_BASE_URL, 'http://192.168.1.9:1234')
    } finally {
      setProviderRuntimeSettingsOverride(null)
    }
  })

  // 症状：用户加好本地模型后被一条橙色警告告知"CLI 路由当前是关闭的，本地模型同样不会生效"，
  //   要用本机模型就得先去开一个跟它无关的全局开关。
  // 根因：`if (!settings.cliRoutingEnabled) return baseEnv` 这个早退排在本地条目解析**之前**，
  //   顺手把本地模型一起短路了。但两者管的根本不是一回事——cliRoutingEnabled 决定"要不要用
  //   应用内接口配置去覆盖 CLI 自带的全局配置"，而选中一个本地模型条目本身就是逐卡的显式
  //   指定，用户已经表达完意图了，不该再要求他打开一个全局开关。
  // 为什么不能换写法：不能把早退挪到后面了事——非本地模型的路径必须保持"路由关了就完全不注入"，
  //   否则会拿应用内的云端 key 去覆盖用户 ~/.codex/config.toml 里自己配的东西。
  it('routes local model entries even when cli routing is switched off', async () => {
    const { resolveProviderRuntime, setProviderRuntimeSettingsOverride } = await import(
      '../server/providers.ts'
    )
    const settings = stageSettings([localEntry])
    settings.cliRoutingEnabled = false
    setProviderRuntimeSettingsOverride(settings)

    try {
      const runtime = await resolveProviderRuntime('claude', { localModelId: 'local-1' })

      assert.equal(runtime.env.ANTHROPIC_BASE_URL, 'http://127.0.0.1:11434')
      assert.equal(runtime.env.ANTHROPIC_AUTH_TOKEN, 'local')
    } finally {
      setProviderRuntimeSettingsOverride(null)
    }
  })

  // 反向守卫：放开本地模型不等于放开一切。没选本地模型时，路由关闭仍然必须一个字节都不注入。
  it('still injects nothing for non-local models when cli routing is off', async () => {
    const { resolveProviderRuntime, setProviderRuntimeSettingsOverride } = await import(
      '../server/providers.ts'
    )
    const settings = stageSettings([localEntry])
    settings.cliRoutingEnabled = false
    setProviderRuntimeSettingsOverride(settings)

    try {
      const runtime = await resolveProviderRuntime('claude')
      // 不能断言 undefined：跑测试的进程自己可能带着 ANTHROPIC_BASE_URL（开发机就有），
      // 而"路由关闭"的语义恰恰是**保留** CLI/环境自带的配置。要守的是"没注入应用内那份"。
      assert.notEqual(runtime.env.ANTHROPIC_BASE_URL, 'https://cloud.example')
      assert.notEqual(runtime.env.ANTHROPIC_AUTH_TOKEN, 'sk-cloud')
    } finally {
      setProviderRuntimeSettingsOverride(null)
    }
  })

  // 条目查不到时**不能**回落到 active profile：那等于拿用户的云端 key 去跑他以为在本地跑的东西。
  // 路由关闭这条新路径同样要守住这个性质。
  it('never falls back to the cloud profile when a local entry id is missing', async () => {
    const { resolveProviderRuntime, setProviderRuntimeSettingsOverride } = await import(
      '../server/providers.ts'
    )
    const settings = stageSettings([localEntry])
    settings.cliRoutingEnabled = false
    setProviderRuntimeSettingsOverride(settings)

    try {
      const runtime = await resolveProviderRuntime('claude', { localModelId: 'no-such-entry' })
      assert.notEqual(runtime.env.ANTHROPIC_BASE_URL, 'https://cloud.example')
      assert.notEqual(runtime.env.ANTHROPIC_AUTH_TOKEN, 'sk-cloud')
      // 也不能悄悄用上另一个本地条目的地址
      assert.notEqual(runtime.env.ANTHROPIC_BASE_URL, 'http://127.0.0.1:11434')
    } finally {
      setProviderRuntimeSettingsOverride(null)
    }
  })

  // 守住一条被实测推翻的"优化"：不要给本地条目注入 wire_api。
  // 2026-08-23 实测（codex CLI 当日版本）：`wire_api = "chat"` 已被移除，注入后 CLI 直接死在
  // 配置解析上，连启动都做不到。看到本地服务报 404 /responses 时的正确反应是改用 Claude
  // harness，而不是回头来这里加 wire_api。
  it('never injects a wire api override for codex local model entries', async () => {
    const { resolveProviderRuntime, setProviderRuntimeSettingsOverride } = await import(
      '../server/providers.ts'
    )
    setProviderRuntimeSettingsOverride(
      stageSettings([{ ...localEntry, harness: 'codex', baseUrl: 'http://127.0.0.1:11434/v1' }]),
    )

    try {
      const runtime = await resolveProviderRuntime('codex', { localModelId: 'local-1' })
      const providerConfig = runtime.args.find((arg) => arg.includes('model_providers.'))

      assert.ok(providerConfig, 'codex runtime should declare a model provider override')
      assert.doesNotMatch(providerConfig, /wire_api/)
      assert.equal(runtime.env.OPENAI_BASE_URL, 'http://127.0.0.1:11434/v1')
    } finally {
      setProviderRuntimeSettingsOverride(null)
    }
  })

  it('keeps using the active profile when no local model entry is requested', async () => {
    const { resolveProviderRuntime, setProviderRuntimeSettingsOverride } = await import(
      '../server/providers.ts'
    )
    setProviderRuntimeSettingsOverride(stageSettings([localEntry]))

    try {
      const runtime = await resolveProviderRuntime('claude')

      assert.equal(runtime.env.ANTHROPIC_BASE_URL, 'https://cloud.example')
      assert.equal(runtime.env.ANTHROPIC_AUTH_TOKEN, 'sk-cloud')
    } finally {
      setProviderRuntimeSettingsOverride(null)
    }
  })

  // 2026-11-29：CLI 流式失败后会降级成非流式请求，走中转站时这条请求约 3 分钟必被掐断，
  // 一轮白耗近半小时（pitfall #498）。所有 Claude 运行都要关掉这个降级，路由开不开都一样。
  it('disables the Claude CLI non-streaming fallback on every Claude runtime', async () => {
    const { resolveProviderRuntime, setProviderRuntimeSettingsOverride } = await import(
      '../server/providers.ts'
    )
    const original = process.env.CLAUDE_CODE_DISABLE_NONSTREAMING_FALLBACK
    delete process.env.CLAUDE_CODE_DISABLE_NONSTREAMING_FALLBACK

    try {
      setProviderRuntimeSettingsOverride(stageSettings([localEntry]))
      const routed = await resolveProviderRuntime('claude')
      assert.equal(routed.env.ANTHROPIC_BASE_URL, 'https://cloud.example')
      assert.equal(routed.env.CLAUDE_CODE_DISABLE_NONSTREAMING_FALLBACK, '1')

      const unrouted = stageSettings([])
      unrouted.cliRoutingEnabled = false
      setProviderRuntimeSettingsOverride(unrouted)
      const plain = await resolveProviderRuntime('claude')
      assert.equal(plain.env.CLAUDE_CODE_DISABLE_NONSTREAMING_FALLBACK, '1')

      const codex = await resolveProviderRuntime('codex')
      assert.equal(codex.env.CLAUDE_CODE_DISABLE_NONSTREAMING_FALLBACK, undefined)

      // 用户自己在环境里显式配过就听用户的。
      process.env.CLAUDE_CODE_DISABLE_NONSTREAMING_FALLBACK = '0'
      const overridden = await resolveProviderRuntime('claude')
      assert.equal(overridden.env.CLAUDE_CODE_DISABLE_NONSTREAMING_FALLBACK, '0')
    } finally {
      setProviderRuntimeSettingsOverride(null)
      if (typeof original === 'string') {
        process.env.CLAUDE_CODE_DISABLE_NONSTREAMING_FALLBACK = original
      } else {
        delete process.env.CLAUDE_CODE_DISABLE_NONSTREAMING_FALLBACK
      }
    }
  })

  // 2026-12-03：CLI 的「沉默提醒」对 Fable / Opus 走计时模式，沉默 60 秒就塞一句
  // 「The user hasn't heard from you」，没有每段 3 次上限，卡上满屏「正在核对…」（pitfall #523）。
  it('turns off the Claude CLI silent-turn reminder on every Claude runtime', async () => {
    const { resolveProviderRuntime, setProviderRuntimeSettingsOverride } = await import(
      '../server/providers.ts'
    )
    const key = 'CLAUDE_CODE_SILENT_TURN_REMINDER'
    const original = process.env[key]
    delete process.env[key]

    try {
      setProviderRuntimeSettingsOverride(stageSettings([localEntry]))
      const routed = await resolveProviderRuntime('claude')
      assert.equal(routed.env[key], '0')

      const codex = await resolveProviderRuntime('codex')
      assert.equal(codex.env[key], undefined)

      process.env[key] = '1'
      const overridden = await resolveProviderRuntime('claude')
      assert.equal(overridden.env[key], '1')
    } finally {
      setProviderRuntimeSettingsOverride(null)
      if (typeof original === 'string') process.env[key] = original
      else delete process.env[key]
    }
  })

  // 2026-11-30：钉住的 CLI 2.1.322 对 Opus 5.5 等新模型默认不给任何任务清单工具，卡上的
  // 任务视图永远不出现；默认打开时给的又是新版 TaskCreate/TaskUpdate，前端只认 TodoWrite。
  // 所以要同时开 todo 工具、关新版 Tasks，让模型拿到 TodoWrite（pitfall #505）。
  it('gives every Claude runtime the TodoWrite task-list tool', async () => {
    const { resolveProviderRuntime, setProviderRuntimeSettingsOverride } = await import(
      '../server/providers.ts'
    )
    const keys = ['CLAUDE_CODE_ENABLE_TODO_TOOLS', 'CLAUDE_CODE_ENABLE_TASKS'] as const
    const originals = keys.map((key) => process.env[key])
    for (const key of keys) delete process.env[key]

    try {
      setProviderRuntimeSettingsOverride(stageSettings([localEntry]))
      const routed = await resolveProviderRuntime('claude')
      assert.equal(routed.env.CLAUDE_CODE_ENABLE_TODO_TOOLS, '1')
      assert.equal(routed.env.CLAUDE_CODE_ENABLE_TASKS, '0')

      const codex = await resolveProviderRuntime('codex')
      assert.equal(codex.env.CLAUDE_CODE_ENABLE_TODO_TOOLS, undefined)

      process.env.CLAUDE_CODE_ENABLE_TODO_TOOLS = '0'
      const overridden = await resolveProviderRuntime('claude')
      assert.equal(overridden.env.CLAUDE_CODE_ENABLE_TODO_TOOLS, '0')
    } finally {
      setProviderRuntimeSettingsOverride(null)
      keys.forEach((key, index) => {
        const original = originals[index]
        if (typeof original === 'string') process.env[key] = original
        else delete process.env[key]
      })
    }
  })

  // 2026-12-02：钉住的 CLI 2.1.322 默认最多同时跑 20 个子 agent（CLAUDE_CODE_MAX_CONCURRENT_SUBAGENTS，
  // 只收 ≥1 的整数，没有「0=不限」）。用户要求改成设置项、默认 50（pitfall #518）。
  it('drives the Claude CLI concurrent subagent cap from settings', async () => {
    const { resolveProviderRuntime, setProviderRuntimeSettingsOverride } = await import(
      '../server/providers.ts'
    )
    const key = 'CLAUDE_CODE_MAX_CONCURRENT_SUBAGENTS'
    const original = process.env[key]
    delete process.env[key]

    try {
      const routedSettings = stageSettings([localEntry])
      assert.equal(routedSettings.claudeMaxConcurrentSubagents, 50)
      setProviderRuntimeSettingsOverride(routedSettings)
      const routed = await resolveProviderRuntime('claude')
      assert.equal(routed.env[key], '50')

      const unrouted = stageSettings([])
      unrouted.cliRoutingEnabled = false
      unrouted.claudeMaxConcurrentSubagents = 120
      setProviderRuntimeSettingsOverride(unrouted)
      const plain = await resolveProviderRuntime('claude')
      assert.equal(plain.env[key], '120')

      const codex = await resolveProviderRuntime('codex')
      assert.equal(codex.env[key], undefined)

      // 设置界面是用户明确的选择，压过进程环境里残留的旧值。
      process.env[key] = '8'
      const overridden = await resolveProviderRuntime('claude')
      assert.equal(overridden.env[key], '120')
    } finally {
      setProviderRuntimeSettingsOverride(null)
      if (typeof original === 'string') process.env[key] = original
      else delete process.env[key]
    }
  })

  it('normalizes the subagent cap setting', async () => {
    const { normalizeAppSettings } = await import('../shared/default-state.ts')
    assert.equal(normalizeAppSettings({}).claudeMaxConcurrentSubagents, 50)
    assert.equal(normalizeAppSettings({ claudeMaxConcurrentSubagents: 0 }).claudeMaxConcurrentSubagents, 1)
    assert.equal(normalizeAppSettings({ claudeMaxConcurrentSubagents: 77.6 }).claudeMaxConcurrentSubagents, 78)
    assert.equal(normalizeAppSettings({ claudeMaxConcurrentSubagents: 'x' as never }).claudeMaxConcurrentSubagents, 50)
  })

  // 条目被删掉后仍有卡片指向它：不能注入端点，更不能静默回落到云端 profile
  // ——那等于拿用户的云端 key 去跑他以为在本地跑的东西。
  // 注意必须先清掉宿主的 ANTHROPIC_*：baseEnv 继承 process.env，而开发机上这几个变量
  // 常常本来就指着某个中转站（2026-08-23 实测断言里冒出 relay-a.example）。
  it('injects nothing when the requested local model entry is gone', async () => {
    const { resolveProviderRuntime, setProviderRuntimeSettingsOverride } = await import(
      '../server/providers.ts'
    )
    const originalBaseUrl = process.env.ANTHROPIC_BASE_URL
    const originalAuthToken = process.env.ANTHROPIC_AUTH_TOKEN
    const originalApiKey = process.env.ANTHROPIC_API_KEY
    delete process.env.ANTHROPIC_BASE_URL
    delete process.env.ANTHROPIC_AUTH_TOKEN
    delete process.env.ANTHROPIC_API_KEY
    setProviderRuntimeSettingsOverride(stageSettings([]))

    try {
      const runtime = await resolveProviderRuntime('claude', { localModelId: 'missing' })

      assert.equal(runtime.env.ANTHROPIC_BASE_URL, undefined)
      assert.equal(runtime.env.ANTHROPIC_AUTH_TOKEN, undefined)
    } finally {
      setProviderRuntimeSettingsOverride(null)
      restoreEnvVar('ANTHROPIC_BASE_URL', originalBaseUrl)
      restoreEnvVar('ANTHROPIC_AUTH_TOKEN', originalAuthToken)
      restoreEnvVar('ANTHROPIC_API_KEY', originalApiKey)
    }
  })

  // 捕获断线续传代理是否被调用；返回一个显眼的哨兵地址，漏网时断言能一眼看出来。
  const stageProxySpy = async () => {
    const { resilientProxyPool } = await import('../server/resilient-proxy.ts')
    const original = resilientProxyPool.resolveBaseUrl.bind(resilientProxyPool)
    const captured: string[] = []

    resilientProxyPool.resolveBaseUrl = (async (_provider, baseUrl) => {
      captured.push(baseUrl)
      return 'http://127.0.0.1:43210'
    }) as typeof resilientProxyPool.resolveBaseUrl

    return {
      captured,
      restore: () => {
        resilientProxyPool.resolveBaseUrl = original
      },
    }
  }

  // 症状：本地模型卡片发一条消息后，机箱满载轰鸣几十分钟停不下来，界面早已关闭仍在烧 GPU。
  // 根因（2026-08-29 实测坐实）：断线续传代理默认开启（首字节 90s / 最多重试 6 次），而本机
  //   27B 模型啃 4 万 token 的 prompt 远超 90 秒。每次首字节超时代理就换一条连接重试，
  //   Ollama 侧收不到取消信号仍在算 —— 6 次重试堆出 6 个算不完的僵尸任务，实测 27 条并发
  //   连接、单请求恒定 5m5s 后 500、GPU 400W 空转两小时。堆积在推理侧，关界面停不掉。
  // 被否决的替代方案：把首字节超时调到上限 600s —— 治标，且重试对本地推理本就无意义：
  //   云端超时多半是网络抖动，重发有用；本地超时只是"还没算完"，重发只会让同一个模型
  //   从头再算一遍，越重试越慢，雪崩照旧。
  it('never routes a local model entry through the resilient proxy', async () => {
    const { resolveProviderRuntime, setProviderRuntimeSettingsOverride } = await import(
      '../server/providers.ts'
    )
    const spy = await stageProxySpy()
    const settings = stageSettings([localEntry])
    settings.resilientProxyEnabled = true
    setProviderRuntimeSettingsOverride(settings)

    try {
      const runtime = await resolveProviderRuntime('claude', { localModelId: 'local-1' })

      assert.deepEqual(spy.captured, [], '本地模型条目不该经过断线续传代理')
      assert.equal(runtime.env.ANTHROPIC_BASE_URL, 'http://127.0.0.1:11434')
    } finally {
      spy.restore()
      setProviderRuntimeSettingsOverride(null)
    }
  })

  // 本地推理不等于 loopback：局域网另一台机器上的 LM Studio 同样是本地模型条目，
  // 同样慢、同样收不到取消信号，重试同样只会雪上加霜。判定必须认"是不是本地条目"，
  // 不能只认地址是不是 127.0.0.1。
  it('skips the resilient proxy for a LAN-hosted local model entry too', async () => {
    const { resolveProviderRuntime, setProviderRuntimeSettingsOverride } = await import(
      '../server/providers.ts'
    )
    const spy = await stageProxySpy()
    const settings = stageSettings([{ ...localEntry, baseUrl: 'http://192.168.1.9:1234' }])
    settings.resilientProxyEnabled = true
    setProviderRuntimeSettingsOverride(settings)

    try {
      const runtime = await resolveProviderRuntime('claude', { localModelId: 'local-1' })

      assert.deepEqual(spy.captured, [], '局域网本地模型条目同样不该经过代理')
      assert.equal(runtime.env.ANTHROPIC_BASE_URL, 'http://192.168.1.9:1234')
    } finally {
      spy.restore()
      setProviderRuntimeSettingsOverride(null)
    }
  })

  // 症状：把 DeepSeek 这类云端 Anthropic 兼容端点配成自定义端点条目后，断线续传完全不工作。
  // 根因：绕开代理的判据是「是不是条目」，而不是「端点是不是本机/局域网」，远程条目被一并短路。
  // 为什么不能换写法：重试有害的前提是推理在本地算不完；云端端点超时多半是网络抖动，重发有用。
  it('keeps the resilient proxy for a remote custom endpoint entry', async () => {
    const { resolveProviderRuntime, setProviderRuntimeSettingsOverride } = await import(
      '../server/providers.ts'
    )
    const spy = await stageProxySpy()
    const settings = stageSettings([
      {
        ...localEntry,
        id: 'remote-1',
        baseUrl: 'https://api.deepseek.com/anthropic',
        apiKey: 'sk-remote',
        model: 'deepseek-v4-pro',
      },
    ])
    settings.resilientProxyEnabled = true
    setProviderRuntimeSettingsOverride(settings)

    try {
      const runtime = await resolveProviderRuntime('claude', { localModelId: 'remote-1' })

      assert.deepEqual(spy.captured, ['https://api.deepseek.com/anthropic'])
      assert.equal(runtime.env.ANTHROPIC_BASE_URL, 'http://127.0.0.1:43210')
      assert.equal(runtime.env.ANTHROPIC_API_KEY, 'sk-remote')
    } finally {
      spy.restore()
      setProviderRuntimeSettingsOverride(null)
    }
  })

  // 需求：在模型下拉的自定义模型上绑一个「额外的供应商配置」，这个模型就走那个配置的接口，
  // 其它模型继续跟随全局 active profile。任何模型都能这样配，不是某个厂商专属。
  describe('model bound to a provider profile', () => {
    const stageBound = (profileId: string) => {
      const settings = stageSettings([])
      settings.providerProfiles.claude.profiles.push({
        id: 'claude-extra',
        name: 'Extra',
        apiKey: 'sk-extra',
        baseUrl: 'https://extra.example/anthropic',
      })
      settings.modelPickerCustomModels = [
        { id: 'm1', provider: 'claude', model: 'bound-model', label: '', ...(profileId ? { profileId } : {}) },
      ]
      return settings
    }

    it('routes the bound model through its own profile and pins aliases to it', async () => {
      const { resolveProviderRuntime, setProviderRuntimeSettingsOverride } = await import(
        '../server/providers.ts'
      )
      setProviderRuntimeSettingsOverride(stageBound('claude-extra'))
      try {
        const runtime = await resolveProviderRuntime('claude', { model: 'bound-model' })
        assert.equal(runtime.env.ANTHROPIC_BASE_URL, 'https://extra.example/anthropic')
        assert.equal(runtime.env.ANTHROPIC_API_KEY, 'sk-extra')
        assert.equal(runtime.claudeSettingsEnv?.ANTHROPIC_BASE_URL, 'https://extra.example/anthropic')
        assert.equal(runtime.env.ANTHROPIC_DEFAULT_HAIKU_MODEL, 'bound-model')
        assert.equal(runtime.claudeSettingsEnv?.ANTHROPIC_SMALL_FAST_MODEL, 'bound-model')
      } finally {
        setProviderRuntimeSettingsOverride(null)
      }
    })

    it('leaves other models, unbound entries and dangling bindings on the active profile', async () => {
      const { resolveProviderRuntime, setProviderRuntimeSettingsOverride } = await import(
        '../server/providers.ts'
      )
      try {
        for (const [settings, model] of [
          [stageBound('claude-extra'), 'some-other-model'],
          [stageBound(''), 'bound-model'],
          [stageBound('deleted-profile'), 'bound-model'],
        ] as const) {
          setProviderRuntimeSettingsOverride(settings)
          const runtime = await resolveProviderRuntime('claude', { model })
          assert.equal(runtime.env.ANTHROPIC_BASE_URL, 'https://cloud.example', model)
          assert.equal(runtime.env.ANTHROPIC_API_KEY, 'sk-cloud', model)
        }
      } finally {
        setProviderRuntimeSettingsOverride(null)
      }
    })
  })

  // 2026-12-05 需求：个别会话钉到另一个 profile，优先于模型绑定与全局 active，且不受路由总开关短路。
  describe('card pinned to a provider profile', () => {
    const stagePinned = () => {
      const settings = stageSettings([])
      settings.providerProfiles.claude.profiles.push(
        { id: 'claude-extra', name: 'Extra', apiKey: 'sk-extra', baseUrl: 'https://extra.example/anthropic' },
        { id: 'claude-bound', name: 'Bound', apiKey: 'sk-bound', baseUrl: 'https://bound.example/anthropic' },
        { id: 'claude-empty', name: 'Empty', apiKey: '', baseUrl: 'https://empty.example/anthropic' },
      )
      settings.modelPickerCustomModels = [
        { id: 'm1', provider: 'claude', model: 'bound-model', label: '', profileId: 'claude-bound' },
      ]
      return settings
    }

    it('routes the card through its pinned profile ahead of model binding and the routing switch', async () => {
      const { resolveProviderRuntime, setProviderRuntimeSettingsOverride } = await import(
        '../server/providers.ts'
      )
      const settings = stagePinned()
      settings.cliRoutingEnabled = false
      setProviderRuntimeSettingsOverride(settings)
      try {
        const runtime = await resolveProviderRuntime('claude', { model: 'bound-model', profileId: 'claude-extra' })
        assert.equal(runtime.env.ANTHROPIC_BASE_URL, 'https://extra.example/anthropic')
        assert.equal(runtime.env.ANTHROPIC_API_KEY, 'sk-extra')
      } finally {
        setProviderRuntimeSettingsOverride(null)
      }
    })

    it('falls back to the normal routing when the pinned profile is gone or has no key', async () => {
      const { resolveProviderRuntime, setProviderRuntimeSettingsOverride } = await import(
        '../server/providers.ts'
      )
      setProviderRuntimeSettingsOverride(stagePinned())
      try {
        for (const profileId of ['deleted-profile', 'claude-empty']) {
          const runtime = await resolveProviderRuntime('claude', { model: 'claude-opus-4-7', profileId })
          assert.equal(runtime.env.ANTHROPIC_BASE_URL, 'https://cloud.example', profileId)
          assert.equal(runtime.env.ANTHROPIC_API_KEY, 'sk-cloud', profileId)
        }
      } finally {
        setProviderRuntimeSettingsOverride(null)
      }
    })
  })

  // 症状：自定义端点（DeepSeek 等）的卡里，子 agent / 标题生成等后台调用向端点请求 claude-haiku-*
  //   这类 Anthropic 型号名，端点不认而失败。
  // 根因：CLI 的 haiku/sonnet/opus/fable 别名落点被钉成 Anthropic 官方型号（shared/models.ts），
  //   而条目的端点只认自己的模型名。
  // 做法：claude 驱动的条目把四个别名与 SMALL_FAST 都钉到条目模型名，且写进 claudeSettingsEnv
  //   压过用户 ~/.claude/settings.json（同 claude-settings-env-override 的优先级根因）。
  it('pins every claude model alias to the entry model for a claude-driven entry', async () => {
    const { resolveProviderRuntime, setProviderRuntimeSettingsOverride } = await import(
      '../server/providers.ts'
    )
    setProviderRuntimeSettingsOverride(
      stageSettings([
        {
          ...localEntry,
          id: 'remote-2',
          baseUrl: 'https://api.deepseek.com/anthropic',
          apiKey: 'sk-remote',
          model: 'deepseek-v4-pro',
        },
      ]),
    )

    try {
      const runtime = await resolveProviderRuntime('claude', { localModelId: 'remote-2' })

      for (const key of [
        'ANTHROPIC_DEFAULT_HAIKU_MODEL',
        'ANTHROPIC_DEFAULT_SONNET_MODEL',
        'ANTHROPIC_DEFAULT_OPUS_MODEL',
        'ANTHROPIC_DEFAULT_FABLE_MODEL',
        'ANTHROPIC_SMALL_FAST_MODEL',
      ]) {
        assert.equal(runtime.env[key], 'deepseek-v4-pro', `env.${key}`)
        assert.equal(runtime.claudeSettingsEnv?.[key], 'deepseek-v4-pro', `settings.${key}`)
      }
    } finally {
      setProviderRuntimeSettingsOverride(null)
    }
  })

  // 另一条进入本地推理的路径：用户不建本地模型条目，直接在「接口配置」里手填一个
  // 指向本机的 profile。端点是本机推理服务这个事实不变，同样必须绕开代理。
  it('skips the resilient proxy for a hand-configured loopback profile', async () => {
    const { resolveProviderRuntime, setProviderRuntimeSettingsOverride } = await import(
      '../server/providers.ts'
    )
    const spy = await stageProxySpy()
    const settings = stageSettings([])
    settings.resilientProxyEnabled = true
    settings.providerProfiles.claude = {
      activeProfileId: 'claude-local',
      profiles: [
        {
          id: 'claude-local',
          name: 'Local Ollama',
          apiKey: 'local',
          baseUrl: 'http://localhost:11434',
        },
      ],
    }
    setProviderRuntimeSettingsOverride(settings)

    try {
      const runtime = await resolveProviderRuntime('claude')

      assert.deepEqual(spy.captured, [], '手填的本机端点同样不该经过代理')
      assert.equal(runtime.env.ANTHROPIC_BASE_URL, 'http://localhost:11434')
    } finally {
      spy.restore()
      setProviderRuntimeSettingsOverride(null)
    }
  })

  it('skips the resilient proxy for an IPv6 loopback profile', async () => {
    const { resolveProviderRuntime, setProviderRuntimeSettingsOverride } = await import(
      '../server/providers.ts'
    )
    const spy = await stageProxySpy()
    const settings = stageSettings([])
    settings.resilientProxyEnabled = true
    settings.providerProfiles.claude = {
      activeProfileId: 'claude-ipv6-local',
      profiles: [
        {
          id: 'claude-ipv6-local',
          name: 'IPv6 Local Ollama',
          apiKey: 'local',
          baseUrl: 'http://[::1]:11434',
        },
      ],
    }
    setProviderRuntimeSettingsOverride(settings)

    try {
      const runtime = await resolveProviderRuntime('claude')

      assert.deepEqual(spy.captured, [], 'IPv6 回环本机端点不应经过代理')
      assert.equal(runtime.env.ANTHROPIC_BASE_URL, 'http://[::1]:11434')
    } finally {
      spy.restore()
      setProviderRuntimeSettingsOverride(null)
    }
  })

  // 反向守卫：绕开代理只针对本地推理。云端中转仍然要保留断线续传 —— 那里的超时
  // 确实多半是网络抖动，重试正是它存在的理由。
  it('still routes cloud profiles through the resilient proxy', async () => {
    const { resolveProviderRuntime, setProviderRuntimeSettingsOverride } = await import(
      '../server/providers.ts'
    )
    const spy = await stageProxySpy()
    const settings = stageSettings([localEntry])
    settings.resilientProxyEnabled = true
    setProviderRuntimeSettingsOverride(settings)

    try {
      const runtime = await resolveProviderRuntime('claude')

      assert.deepEqual(spy.captured, ['https://cloud.example'], '云端 profile 必须保留代理')
      assert.equal(runtime.env.ANTHROPIC_BASE_URL, 'http://127.0.0.1:43210')
    } finally {
      spy.restore()
      setProviderRuntimeSettingsOverride(null)
    }
  })

  it('applies the inferred context on Claude runs without leaking it into the next model', async t => {
    const { resolveProviderRuntime, setProviderRuntimeSettingsOverride } = await import('../server/providers.ts')
    for (const key of ['CLAUDE_CONFIG_DIR','CLAUDE_CODE_AUTO_COMPACT_WINDOW','CLAUDE_CODE_MAX_CONTEXT_TOKENS','CLAUDE_CODE_DISABLE_1M_CONTEXT','ANTHROPIC_DEFAULT_OPUS_MODEL','ANTHROPIC_DEFAULT_SONNET_MODEL'] as const) {
      const old = process.env[key]
      t.after(() => restoreEnvVar(key, old))
      delete process.env[key]
    }
    process.env.CLAUDE_CONFIG_DIR = path.join(os.tmpdir(), crypto.randomUUID())
    setProviderRuntimeSettingsOverride(createDefaultState('').settings)
    t.after(() => setProviderRuntimeSettingsOverride(null))
    const first = await resolveProviderRuntime('claude', { model: 'custom-512k' })
    assert.equal(first.env.CLAUDE_CODE_MAX_CONTEXT_TOKENS, '512000')
    assert.equal(first.env.ANTHROPIC_DEFAULT_OPUS_MODEL, 'claude-opus-5-6[1m]')
    assert.equal(first.env.ANTHROPIC_DEFAULT_SONNET_MODEL, 'claude-sonnet-5-6[1m]')
    const second = await resolveProviderRuntime('claude', { model: 'opaque' })
    assert.equal(second.env.CLAUDE_CODE_MAX_CONTEXT_TOKENS, undefined)
    assert.equal(second.env.CLAUDE_CODE_AUTO_COMPACT_WINDOW, undefined)
    assert.equal(first.env.CLAUDE_CODE_AUTO_COMPACT_WINDOW, '512000')
    const windowFor = async (model: string) =>
      (await resolveProviderRuntime('claude', { model })).env.CLAUDE_CODE_AUTO_COMPACT_WINDOW
    for (const cliRoutingEnabled of [false, true]) {
      setProviderRuntimeSettingsOverride({ ...createDefaultState('').settings, cliRoutingEnabled })
      assert.equal(await windowFor('claude-opus-5-6'), '1000000')
      assert.equal(await windowFor('claude-sonnet-5-6[1m]'), '1000000')
      assert.equal(await windowFor('custom-64k'), undefined)
    }
    process.env.CLAUDE_CODE_DISABLE_1M_CONTEXT = '1'
    assert.equal(await windowFor('opus'), '200000')
    delete process.env.CLAUDE_CODE_DISABLE_1M_CONTEXT
    process.env.CLAUDE_CODE_AUTO_COMPACT_WINDOW = '300000'
    assert.equal(await windowFor('opus'), '300000')
  })

  // 子 agent 只能填别名；CLI 2.1.280 的 `sonnet` 仍指向 claude-sonnet-5（2026-09-29 实测），
  // 不钉住的话提示词宣称的 sonnet = Sonnet 5.5 就是假话。用户自己在环境里配了就不覆盖。
  it('pins Claude Agent-tool aliases to the catalog without overriding the user', async () => {
    const { resolveProviderRuntime, setProviderRuntimeSettingsOverride } = await import('../server/providers.ts')
    // 单独跑这一例也不能加载开发者的真实路由、拉起常驻代理。
    setProviderRuntimeSettingsOverride(createDefaultState('').settings)
    const original = process.env.ANTHROPIC_DEFAULT_OPUS_MODEL
    const sonnet = process.env.ANTHROPIC_DEFAULT_SONNET_MODEL
    delete process.env.ANTHROPIC_DEFAULT_SONNET_MODEL
    process.env.ANTHROPIC_DEFAULT_OPUS_MODEL = 'user-pinned-opus'

    try {
      const runtime = await resolveProviderRuntime('claude')
      assert.equal(runtime.env.ANTHROPIC_DEFAULT_SONNET_MODEL, 'claude-sonnet-5-6')
      assert.equal(runtime.env.ANTHROPIC_DEFAULT_OPUS_MODEL, 'user-pinned-opus')

      const codexRuntime = await resolveProviderRuntime('codex')
      assert.equal(codexRuntime.env.ANTHROPIC_DEFAULT_SONNET_MODEL, undefined)
    } finally {
      setProviderRuntimeSettingsOverride(null)
      restoreEnvVar('ANTHROPIC_DEFAULT_OPUS_MODEL', original)
      restoreEnvVar('ANTHROPIC_DEFAULT_SONNET_MODEL', sonnet)
    }
  })
})

// 官方会员登录（docs/specs/cli-official-login-profile）：用户全局配置常写死中转站
// （~/.claude/settings.json env、~/.codex/config.toml model_provider），不主动压掉的话
// `claude /login` / `codex login` 登了会员也用不上。
describe('official cli-login profile', () => {
  const stageCliLogin = () => {
    const state = createDefaultState('')
    state.settings.cliRoutingEnabled = true
    state.settings.resilientProxyEnabled = true
    for (const provider of ['claude', 'codex', 'gemini'] as const) {
      state.settings.providerProfiles[provider] = {
        activeProfileId: `${provider}-login`,
        profiles: [
          { id: `${provider}-login`, name: '官方会员登录', apiKey: '', baseUrl: '', authMode: 'cli-login' },
        ],
      }
    }
    return state.settings
  }

  const hostKeys = [
    'ANTHROPIC_API_KEY',
    'ANTHROPIC_AUTH_TOKEN',
    'ANTHROPIC_BASE_URL',
    'OPENAI_API_KEY',
    'OPENAI_BASE_URL',
    'GEMINI_API_KEY',
    'GOOGLE_GEMINI_BASE_URL',
  ] as const
  let saved: Record<string, string | undefined> = {}

  beforeEach(() => {
    saved = Object.fromEntries(hostKeys.map((key) => [key, process.env[key]]))
    for (const key of hostKeys) process.env[key] = `relay-${key}`
  })

  afterEach(() => {
    for (const key of hostKeys) {
      if (typeof saved[key] === 'string') process.env[key] = saved[key]
      else delete process.env[key]
    }
  })

  // 2026-10-25 实测：--settings 里三个键给空串，CLI 回落 OAuth（未登录报 Not logged in）。
  it('neutralizes relay credentials for claude so the OAuth login wins', async () => {
    const { resolveProviderRuntime, setProviderRuntimeSettingsOverride } = await import('../server/providers.ts')
    setProviderRuntimeSettingsOverride(stageCliLogin())

    try {
      const runtime = await resolveProviderRuntime('claude')
      assert.deepEqual(runtime.claudeSettingsEnv, {
        ANTHROPIC_API_KEY: '',
        ANTHROPIC_AUTH_TOKEN: '',
        ANTHROPIC_BASE_URL: '',
      })
      assert.equal(runtime.env.ANTHROPIC_API_KEY, undefined)
      assert.equal(runtime.env.ANTHROPIC_AUTH_TOKEN, undefined)
      assert.equal(runtime.env.ANTHROPIC_BASE_URL, undefined)
    } finally {
      setProviderRuntimeSettingsOverride(null)
    }
  })

  // 绝不能带 forced_login_method="chatgpt"：2026-10-25 实测 auth.json 是 API key 时
  // codex 会 “Logging out” 删掉 auth.json，把用户的中转站配置一起毁了。
  it('forces the built-in openai provider for codex without forcing a login method', async () => {
    const { resolveProviderRuntime, setProviderRuntimeSettingsOverride } = await import('../server/providers.ts')
    setProviderRuntimeSettingsOverride(stageCliLogin())

    try {
      const runtime = await resolveProviderRuntime('codex')
      assert.deepEqual(runtime.args, ['-c', 'model_provider="openai"'])
      assert.equal(runtime.args.some((arg) => arg.includes('forced_login_method')), false)
      assert.equal(runtime.env.OPENAI_API_KEY, undefined)
      assert.equal(runtime.env.OPENAI_BASE_URL, undefined)
    } finally {
      setProviderRuntimeSettingsOverride(null)
    }
  })

  it('drops api-key env for gemini so the Google login is used', async () => {
    const { resolveProviderRuntime, setProviderRuntimeSettingsOverride } = await import('../server/providers.ts')
    setProviderRuntimeSettingsOverride(stageCliLogin())

    try {
      const runtime = await resolveProviderRuntime('gemini')
      assert.deepEqual(runtime.args, [])
      assert.equal(runtime.env.GEMINI_API_KEY, undefined)
      assert.equal(runtime.env.GOOGLE_GEMINI_BASE_URL, undefined)
      assert.equal(runtime.env.GEMINI_CLI_AUTH_OVERRIDE, 'oauth-personal')
    } finally {
      setProviderRuntimeSettingsOverride(null)
    }
  })

  it('leaves the host env untouched when cli routing is off', async () => {
    const { resolveProviderRuntime, setProviderRuntimeSettingsOverride } = await import('../server/providers.ts')
    const settings = stageCliLogin()
    settings.cliRoutingEnabled = false
    setProviderRuntimeSettingsOverride(settings)

    try {
      const runtime = await resolveProviderRuntime('codex')
      assert.deepEqual(runtime.args, [])
      assert.equal(runtime.env.OPENAI_API_KEY, 'relay-OPENAI_API_KEY')
    } finally {
      setProviderRuntimeSettingsOverride(null)
    }
  })
})

// 症状：Gemini 卡读文件顺、一到写文件 / 长回答必报 `Incomplete JSON segment at the end`（pitfall #492）。
// 2026-11-26 抓包：中转站首字慢时先发 `: ping` 心跳，gemini-cli 0.24.5 的流解析器不认 SSE 注释。
// 自定义端点一律经本地清洗代理；官方端点不发这种心跳，且端点由 CLI 自己决定，不套。
describe('gemini relay endpoint goes through the sse cleaning proxy', () => {
  const stageGemini = (baseUrl: string) => {
    const state = createDefaultState('')
    state.settings.cliRoutingEnabled = true
    // 清洗是协议兼容，不是断线续传：续传代理关着也必须生效。
    state.settings.resilientProxyEnabled = false
    state.settings.providerProfiles.gemini = {
      activeProfileId: 'gemini-relay',
      profiles: [{ id: 'gemini-relay', name: 'relay', apiKey: 'relay-key', baseUrl }],
    }
    return state.settings
  }

  it('points the CLI at a loopback proxy instead of the relay itself', async () => {
    const { resolveProviderRuntime, setProviderRuntimeSettingsOverride } = await import('../server/providers.ts')
    const { geminiSseProxyPool } = await import('../server/gemini-sse-proxy.ts')
    setProviderRuntimeSettingsOverride(stageGemini('https://relay.example.test/'))

    try {
      const runtime = await resolveProviderRuntime('gemini')
      assert.equal(runtime.env.GEMINI_API_KEY, 'relay-key')
      assert.match(runtime.env.GOOGLE_GEMINI_BASE_URL ?? '', /^http:\/\/127\.0\.0\.1:\d+$/)
      assert.equal(runtime.env.GEMINI_CLI_AUTH_OVERRIDE, 'gemini-api-key')
      assert.equal(runtime.env.GEMINI_CLI_TRUST_WORKSPACE, 'true')

      const again = await resolveProviderRuntime('gemini')
      assert.equal(again.env.GOOGLE_GEMINI_BASE_URL, runtime.env.GOOGLE_GEMINI_BASE_URL)
    } finally {
      setProviderRuntimeSettingsOverride(null)
      await geminiSseProxyPool.dispose()
    }
  })

  it('leaves the official endpoint to the CLI when no base url is configured', async () => {
    const { resolveProviderRuntime, setProviderRuntimeSettingsOverride } = await import('../server/providers.ts')
    const original = process.env.GOOGLE_GEMINI_BASE_URL
    delete process.env.GOOGLE_GEMINI_BASE_URL
    setProviderRuntimeSettingsOverride(stageGemini(''))

    try {
      const runtime = await resolveProviderRuntime('gemini')
      assert.equal(runtime.env.GEMINI_API_KEY, 'relay-key')
      assert.equal(runtime.env.GOOGLE_GEMINI_BASE_URL, undefined)
      assert.equal(runtime.env.GEMINI_CLI_AUTH_OVERRIDE, 'gemini-api-key')
      assert.equal(runtime.env.GEMINI_CLI_TRUST_WORKSPACE, 'true')
    } finally {
      setProviderRuntimeSettingsOverride(null)
      if (typeof original === 'string') process.env.GOOGLE_GEMINI_BASE_URL = original
    }
  })
})

// 症状：Claude / Codex 会话里让 agent 调 `gemini`，报「Gemini 命令行没有登录凭据」，而同一台机器上
//   Gemini 卡片正常（2026-11-29 用户截图）。根因：应用内 Gemini 配置只注入给 Gemini 卡自己的进程，
//   别的 provider 会话的 shell 里拿不到；Codex / Claude 互调能通只是因为它们各有全局配置文件。
describe('claude and codex sessions inherit the app-configured gemini credentials', () => {
  let tmpDir: string
  const hostKeys = [
    'GEMINI_API_KEY',
    'GOOGLE_GEMINI_BASE_URL',
    'GEMINI_CLI_AUTH_OVERRIDE',
    'GEMINI_CLI_TRUST_WORKSPACE',
    'GEMINI_CLI_SYSTEM_SETTINGS_PATH',
    'GEMINI_CLI_SYSTEM_DEFAULTS_PATH',
  ] as const
  let saved: Record<string, string | undefined> = {}

  const stageGemini = (baseUrl = 'https://relay.example.test') => {
    const state = createDefaultState('')
    state.settings.cliRoutingEnabled = true
    state.settings.resilientProxyEnabled = false
    state.settings.requestModels.gemini = 'gemini-4-neon'
    state.settings.providerProfiles.gemini = {
      activeProfileId: 'gemini-relay',
      profiles: [{ id: 'gemini-relay', name: 'relay', apiKey: 'relay-key', baseUrl }],
    }
    return state.settings
  }

  beforeEach(async () => {
    tmpDir = path.join(
      os.tmpdir(),
      `chill-vibe-sibling-gemini-${Date.now()}-${Math.random().toString(36).slice(2)}`,
    )
    await mkdir(tmpDir, { recursive: true })
    process.env.CHILL_VIBE_DATA_DIR = tmpDir
    saved = Object.fromEntries(hostKeys.map((key) => [key, process.env[key]]))
    for (const key of hostKeys) delete process.env[key]
  })

  afterEach(async () => {
    const { setProviderRuntimeSettingsOverride } = await import('../server/providers.ts')
    const { geminiSseProxyPool } = await import('../server/gemini-sse-proxy.ts')
    setProviderRuntimeSettingsOverride(null)
    await geminiSseProxyPool.dispose()
    for (const key of hostKeys) {
      if (typeof saved[key] === 'string') process.env[key] = saved[key]
      else delete process.env[key]
    }
    delete process.env.CHILL_VIBE_DATA_DIR
    await rm(tmpDir, { recursive: true, force: true })
  })

  for (const provider of ['claude', 'codex'] as const) {
    it(`gives a ${provider} session the same key and cleaned endpoint a gemini card gets`, async () => {
      const { resolveProviderRuntime, setProviderRuntimeSettingsOverride } = await import('../server/providers.ts')
      setProviderRuntimeSettingsOverride(stageGemini())

      const geminiCard = await resolveProviderRuntime('gemini')
      const runtime = await resolveProviderRuntime(provider)

      assert.equal(runtime.env.GEMINI_API_KEY, 'relay-key')
      assert.match(runtime.env.GOOGLE_GEMINI_BASE_URL ?? '', /^http:\/\/127\.0\.0\.1:\d+$/)
      assert.equal(runtime.env.GOOGLE_GEMINI_BASE_URL, geminiCard.env.GOOGLE_GEMINI_BASE_URL)
      assert.equal(runtime.env.GEMINI_CLI_AUTH_OVERRIDE, 'gemini-api-key')
      assert.equal(runtime.env.GEMINI_CLI_TRUST_WORKSPACE, 'true')
    })
  }

  // pitfall #497：中转站只开了选中的型号，CLI 内部调用写死的 2.5 型号要钉到默认 Gemini 型号。
  it('pins the gemini cli internal models to the default gemini model on a relay', async () => {
    const { resolveProviderRuntime, setProviderRuntimeSettingsOverride } = await import('../server/providers.ts')
    setProviderRuntimeSettingsOverride(stageGemini())

    const runtime = await resolveProviderRuntime('claude')
    const settingsPath = runtime.env.GEMINI_CLI_SYSTEM_SETTINGS_PATH ?? ''
    assert.ok(settingsPath.startsWith(tmpDir), `expected pins under the app data dir, got "${settingsPath}"`)
    const pinned = JSON.parse(await readFile(settingsPath, 'utf8')) as {
      modelConfigs: { customOverrides: Array<{ match: { model: string }; modelConfig: { model: string } }> }
    }
    assert.ok(pinned.modelConfigs.customOverrides.length > 0)
    for (const override of pinned.modelConfigs.customOverrides) {
      assert.equal(override.modelConfig.model, 'gemini-4-neon')
    }
  })

  it('injects only the key when the gemini profile uses the official endpoint', async () => {
    const { resolveProviderRuntime, setProviderRuntimeSettingsOverride } = await import('../server/providers.ts')
    setProviderRuntimeSettingsOverride(stageGemini(''))

    const runtime = await resolveProviderRuntime('codex')
    assert.equal(runtime.env.GEMINI_API_KEY, 'relay-key')
    assert.equal(runtime.env.GOOGLE_GEMINI_BASE_URL, undefined)
    assert.equal(runtime.env.GEMINI_CLI_SYSTEM_SETTINGS_PATH, undefined)
  })

  it('leaves the host gemini env alone when the app has nothing to offer', async () => {
    const { resolveProviderRuntime, setProviderRuntimeSettingsOverride } = await import('../server/providers.ts')
    process.env.GEMINI_API_KEY = 'host-key'

    const noKey = stageGemini()
    noKey.providerProfiles.gemini.profiles[0].apiKey = ''
    const routingOff = stageGemini()
    routingOff.cliRoutingDisabledProviders = ['gemini']
    const cliLogin = stageGemini()
    cliLogin.providerProfiles.gemini.profiles[0] = {
      id: 'gemini-relay',
      name: '官方会员登录',
      apiKey: '',
      baseUrl: '',
      authMode: 'cli-login',
    }

    for (const settings of [noKey, routingOff, cliLogin]) {
      setProviderRuntimeSettingsOverride(settings)
      const runtime = await resolveProviderRuntime('claude')
      assert.equal(runtime.env.GEMINI_API_KEY, 'host-key')
      assert.equal(runtime.env.GOOGLE_GEMINI_BASE_URL, undefined)
      assert.equal(runtime.env.GEMINI_CLI_SYSTEM_SETTINGS_PATH, undefined)
    }
  })

  it('gives a gemini session the configured claude and codex env vars so it can invoke sibling CLIs', async () => {
    const { resolveProviderRuntime, setProviderRuntimeSettingsOverride } = await import('../server/providers.ts')
    const savedExtra = {
      ANTHROPIC_API_KEY: process.env.ANTHROPIC_API_KEY,
      ANTHROPIC_AUTH_TOKEN: process.env.ANTHROPIC_AUTH_TOKEN,
      ANTHROPIC_BASE_URL: process.env.ANTHROPIC_BASE_URL,
      OPENAI_API_KEY: process.env.OPENAI_API_KEY,
      OPENAI_BASE_URL: process.env.OPENAI_BASE_URL,
    }
    for (const key of Object.keys(savedExtra) as Array<keyof typeof savedExtra>) {
      delete process.env[key]
    }

    const settings = stageGemini()
    settings.providerProfiles.claude = {
      activeProfileId: 'claude-relay',
      profiles: [{ id: 'claude-relay', name: 'Claude Relay', apiKey: 'sk-claude-sibling', baseUrl: 'https://claude.sibling.example' }],
    }
    settings.providerProfiles.codex = {
      activeProfileId: 'codex-relay',
      profiles: [{ id: 'codex-relay', name: 'Codex Relay', apiKey: 'sk-codex-sibling', baseUrl: 'https://codex.sibling.example/v1' }],
    }
    setProviderRuntimeSettingsOverride(settings)

    try {
      const runtime = await resolveProviderRuntime('gemini')
      assert.equal(runtime.env.ANTHROPIC_API_KEY, 'sk-claude-sibling')
      assert.equal(runtime.env.ANTHROPIC_AUTH_TOKEN, 'sk-claude-sibling')
      assert.equal(runtime.env.ANTHROPIC_BASE_URL, 'https://claude.sibling.example')
      assert.equal(runtime.env.OPENAI_API_KEY, 'sk-codex-sibling')
      assert.equal(runtime.env.OPENAI_BASE_URL, 'https://codex.sibling.example/v1')
    } finally {
      for (const [key, value] of Object.entries(savedExtra)) {
        if (typeof value === 'string') process.env[key] = value
        else delete process.env[key]
      }
    }
  })
})

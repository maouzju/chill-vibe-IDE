import assert from 'node:assert/strict'
import { afterEach, beforeEach, describe, it } from 'node:test'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { parseCodexQuota, readCodexQuota } from '../server/codex-quota.ts'
import {
  inspectProviderLogin,
  isStaleLoginRun,
  parseProviderLoginUrl,
  ProviderLoginManager,
} from '../server/provider-login.ts'

describe('parseProviderLoginUrl', () => {
  it('extracts the OAuth url printed by codex login', () => {
    const line =
      'https://auth.openai.com/oauth/authorize?response_type=code&client_id=app_x&redirect_uri=http%3A%2F%2F127.0.0.1%3A1455%2Fauth%2Fcallback&code_challenge=abc&state=xyz'
    assert.equal(parseProviderLoginUrl(`If your browser did not open, navigate to this URL:\n${line}`), line)
  })

  it('extracts url when it is the whole line', () => {
    const line = 'https://auth.openai.com/oauth/authorize?response_type=code&client_id=app_x'
    assert.equal(parseProviderLoginUrl(line), line)
  })

  it('ignores unrelated lines and localhost server notice', () => {
    assert.equal(parseProviderLoginUrl('Starting local login server on http://localhost:1455.'), null)
    assert.equal(parseProviderLoginUrl('Successfully logged in'), null)
    assert.equal(parseProviderLoginUrl(''), null)
  })

  it('ignores auth.openai.com endpoints that are not the authorize page', () => {
    assert.equal(parseProviderLoginUrl('GET https://auth.openai.com/api/accounts failed'), null)
    assert.equal(
      parseProviderLoginUrl('https://auth.openai.com/authorize?response_type=code&client_id=app_x'),
      'https://auth.openai.com/authorize?response_type=code&client_id=app_x',
    )
  })
})

describe('isStaleLoginRun', () => {
  const startedAt = '2026-12-12T00:00:00.000Z'

  it('keeps a running attempt alive inside the ttl and expires it after', () => {
    const inFlight = { state: 'running' as const, startedAt }
    assert.equal(isStaleLoginRun(inFlight, Date.parse('2026-12-12T00:02:00.000Z')), false)
    assert.equal(isStaleLoginRun(inFlight, Date.parse('2026-12-12T00:03:30.000Z')), true)
  })

  it('never marks a settled run as stale', () => {
    assert.equal(isStaleLoginRun({ state: 'success', startedAt }, Date.now()), false)
    assert.equal(isStaleLoginRun({ state: 'error', startedAt }, Date.now()), false)
    assert.equal(isStaleLoginRun({ state: 'idle' }, Date.now()), false)
  })
})

describe('inspectProviderLogin', () => {
  let codexHome: string
  let originalCodexHome: string | undefined
  let originalApiKey: string | undefined

  beforeEach(async () => {
    codexHome = path.join(
      os.tmpdir(),
      `chill-vibe-provider-login-${Date.now()}-${Math.random().toString(36).slice(2)}`,
    )
    await mkdir(codexHome, { recursive: true })
    originalCodexHome = process.env.CODEX_HOME
    originalApiKey = process.env.OPENAI_API_KEY
    process.env.CODEX_HOME = codexHome
    delete process.env.OPENAI_API_KEY
  })

  afterEach(async () => {
    if (originalCodexHome === undefined) delete process.env.CODEX_HOME
    else process.env.CODEX_HOME = originalCodexHome
    if (originalApiKey === undefined) delete process.env.OPENAI_API_KEY
    else process.env.OPENAI_API_KEY = originalApiKey
    await rm(codexHome, { recursive: true, force: true })
  })

  it('reports chatgpt login when auth.json holds chatgpt tokens', async () => {
    await writeFile(
      path.join(codexHome, 'auth.json'),
      JSON.stringify({ auth_mode: 'chatgpt', tokens: { id_token: 'x' }, last_refresh: 'now' }),
    )
    const state = await inspectProviderLogin('codex')
    assert.equal(state.loggedIn, true)
    assert.equal(state.mode, 'chatgpt')
    assert.equal(state.provider, 'codex')
  })

  it('reports api-key mode when auth.json holds an API key', async () => {
    await writeFile(
      path.join(codexHome, 'auth.json'),
      JSON.stringify({ auth_mode: 'apikey', OPENAI_API_KEY: 'sk-test' }),
    )
    const state = await inspectProviderLogin('codex')
    assert.equal(state.loggedIn, false)
    assert.equal(state.mode, 'api-key')
  })

  it('trusts an explicit apikey auth_mode over leftover chatgpt tokens', async () => {
    // 2026-12-12：真实 auth.json 在切回 API key 后仍留着 tokens 残留，
    // 只看 tokens 会把「正在用 API key」误报成「已登录会员账号」。
    await writeFile(
      path.join(codexHome, 'auth.json'),
      JSON.stringify({ auth_mode: 'apikey', OPENAI_API_KEY: 'sk-test', tokens: { id_token: 'stale' } }),
    )
    const state = await inspectProviderLogin('codex')
    assert.equal(state.loggedIn, false)
    assert.equal(state.mode, 'api-key')
  })

  it('reports none when auth.json is missing', async () => {
    const state = await inspectProviderLogin('codex')
    assert.equal(state.loggedIn, false)
    assert.equal(state.mode, 'none')
  })

  it('reports unknown when auth.json is malformed', async () => {
    await writeFile(path.join(codexHome, 'auth.json'), '{not json')
    const state = await inspectProviderLogin('codex')
    assert.equal(state.loggedIn, false)
    assert.equal(state.mode, 'unknown')
  })

  it('recognizes local Claude and Google credentials without returning secrets', async () => {
    const opts = { claudeHome: codexHome, geminiHome: codexHome }
    for (const provider of ['claude', 'gemini'] as const) {
      const file = path.join(codexHome, provider === 'claude' ? '.credentials.json' : 'oauth_creds.json')
      assert.equal((await inspectProviderLogin(provider, opts)).mode, 'none')
      await writeFile(file, '{"api_key":"not-an-account"}')
      assert.equal((await inspectProviderLogin(provider, opts)).loggedIn, false)
      const auth = provider === 'claude' ? { claudeAiOauth: { accessToken: 'secret' } } : { refresh_token: 'secret' }
      await writeFile(file, JSON.stringify(auth))
      const state = await inspectProviderLogin(provider, opts)
      assert.ok(state.supported && state.loggedIn)
      assert.ok(!JSON.stringify(state).includes('secret'))
    }
  })

  it('does not enable an empty Codex auth record', async () => {
    await writeFile(path.join(codexHome, 'auth.json'), '{"auth_mode":"chatgpt","tokens":{}}')
    assert.equal((await inspectProviderLogin('codex')).loggedIn, false)
  })
})

describe('ProviderLoginManager', () => {
  it('accepts only the requested platform authorization page', () => {
    const url = 'https://claude.ai/oauth/authorize?state=test'
    assert.equal(parseProviderLoginUrl(url, 'claude'), url)
    assert.equal(parseProviderLoginUrl(url, 'gemini'), null)
    assert.equal(parseProviderLoginUrl('https://claude.ai.evil.example/oauth/authorize', 'claude'), null)
    assert.equal(parseProviderLoginUrl('https://accounts.google.com/o/oauth2/v2/auth?state=x', 'gemini'),
      'https://accounts.google.com/o/oauth2/v2/auth?state=x')
  })

  it('isolates simultaneous providers, cancellation, late exits and retries', async () => {
    const manager = new ProviderLoginManager(async () => ({
      command: process.execPath, args: ['-e', 'setInterval(()=>{}, 1000)'],
    }))
    try {
      const first = await manager.start('claude')
      assert.equal(first.state, 'running')
      assert.equal((await manager.start('claude')).startedAt, first.startedAt)
      const second = await manager.start('gemini')
      assert.equal(second.state, 'running')
      manager.cancel('claude', first.startedAt!)
      assert.equal(manager.getRun('claude').state, 'idle')
      const retry = await manager.start('claude')
      manager.cancel('claude', first.startedAt!)
      await new Promise(resolve => setTimeout(resolve, 150))
      assert.equal(manager.getRun('claude').startedAt, retry.startedAt)
      assert.equal(manager.getRun('gemini').state, 'running')
    } finally {
      manager.dispose()
    }
  })

  for (const ok of [true, false]) {
    it('requires a matching Google ACP reply, not a clean process exit: ' + ok, async () => {
      const script = `
        require('readline').createInterface({input:process.stdin}).on('line', line => {
          const req=JSON.parse(line)
          if(req.method==='initialize') {
            console.log(JSON.stringify({jsonrpc:'2.0',id:req.id,result:{authMethods:[{id:'oauth-personal'}]}}))
          } else if(req.method==='authenticate' && req.params.methodId==='oauth-personal') {
            if(${ok}) console.log(JSON.stringify({jsonrpc:'2.0',id:req.id,result:{}}))
            else process.exit(0)
          }
        })`
      const manager = new ProviderLoginManager(async () => ({ command: process.execPath, args: ['-e', script] }))
      try {
        await manager.start('gemini')
        for (let i = 0; i < 100 && manager.getRun('gemini').state === 'running'; i++) {
          await new Promise(resolve => setTimeout(resolve, 40))
        }
        assert.equal(manager.getRun('gemini').state, ok ? 'success' : 'error')
      } finally {
        manager.dispose()
      }
    })
  }

  it('does not disclose CLI stderr or a stale authorization link after an error', async () => {
    const manager = new ProviderLoginManager(async () => ({
      command: process.execPath,
      args: ['-e', 'console.error("https://claude.ai/oauth/authorize?state=secret"); process.exitCode = 1'],
    }))
    try {
      await manager.start('claude')
      for (let i = 0; i < 100 && manager.getRun('claude').state === 'running'; i++) {
        await new Promise(resolve => setTimeout(resolve, 40))
      }
      assert.equal(manager.getRun('claude').state, 'error')
      assert.ok(!JSON.stringify(manager.getRun('claude')).includes('secret'))
    } finally {
      manager.dispose()
    }
  })

  it('reports idle before any run', () => {
    const manager = new ProviderLoginManager()
    assert.equal(manager.getRun('codex').state, 'idle')
    manager.dispose()
  })
})

describe('official model picker quota', () => {
  it('shows exhausted and full windows without inventing missing values', () => {
    assert.deepEqual(parseCodexQuota({ rateLimits: {
      primary: { usedPercent: 100, windowDurationMins: 300, resetsAt: 1900000000 },
      secondary: { usedPercent: 0, windowDurationMins: 10080, resetsAt: null },
    } }), [
      { minutes: 300, remaining: 0, resetAt: 1900000000000 },
      { minutes: 10080, remaining: 100, resetAt: null },
    ])
    assert.deepEqual(parseCodexQuota({ rateLimits: { primary: { usedPercent: null, windowDurationMins: 300 } } }), [])
    assert.deepEqual(parseCodexQuota(null), [])
  })

  it('discards an in-flight result when a different account logs in', async () => {
    const home = await mkdtemp(path.join(os.tmpdir(), 'quota-'))
    try {
      const auth = path.join(home, 'auth.json')
      await writeFile(auth, JSON.stringify({ tokens: { id_token: 'one' } }))
      const result = await readCodexQuota(home, async () => {
        await writeFile(auth, JSON.stringify({ tokens: { id_token: 'another' } }))
        return { rateLimits: { primary: { usedPercent: 99, windowDurationMins: 300 } } }
      })
      assert.deepEqual(result, [])
    } finally {
      await rm(home, { recursive: true, force: true })
    }
  })

  it('coalesces reads and hides cached quota after switching to an API key', async () => {
    const home = await mkdtemp(path.join(os.tmpdir(), 'quota-'))
    let calls = 0
    const read = () => readCodexQuota(home, async () => {
      calls++
      return { rateLimits: { primary: { usedPercent: 21, windowDurationMins: 300 } } }
    })
    try {
      const auth = path.join(home, 'auth.json')
      await writeFile(auth, JSON.stringify({ tokens: { id_token: 'mock' } }))
      await Promise.all([read(), read()])
      assert.equal((await read())[0]?.remaining, 79)
      await writeFile(auth, JSON.stringify({ auth_mode: 'apikey' }))
      assert.deepEqual(await read(), [])
      assert.equal(calls, 1)
    } finally {
      await rm(home, { recursive: true, force: true })
    }
  })
})

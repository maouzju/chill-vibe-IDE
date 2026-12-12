import assert from 'node:assert/strict'
import { afterEach, beforeEach, describe, it } from 'node:test'
import { mkdir, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import {
  inspectProviderLogin,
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

  it('marks claude and gemini as not one-click supported', async () => {
    const claude = await inspectProviderLogin('claude')
    const gemini = await inspectProviderLogin('gemini')
    assert.equal(claude.supported, false)
    assert.equal(gemini.supported, false)
  })
})

describe('ProviderLoginManager', () => {
  it('refuses providers without a non-interactive login command', async () => {
    const manager = new ProviderLoginManager()
    const run = await manager.start('gemini')
    assert.equal(run.state, 'unsupported')
    manager.dispose()
  })

  it('reports idle before any run', () => {
    const manager = new ProviderLoginManager()
    const run = manager.getRun('codex')
    assert.equal(run.state, 'idle')
    manager.dispose()
  })
})

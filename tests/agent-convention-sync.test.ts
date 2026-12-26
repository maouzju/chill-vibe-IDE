import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { after, describe, it } from 'node:test'

import { buildAgentPendingInstruction } from '../shared/agent-pending-marker.ts'
import { buildConfidentCloseInstruction } from '../shared/confident-close-marker.ts'
import { DEFAULT_CODEX_MODEL } from '../shared/models.ts'
import type { ChatRequest } from '../shared/schema.ts'
import {
  buildAgentConventionState,
  buildAgentConventionSupplement,
  createAgentConventionSessionStore,
  planAgentConventionSync,
} from '../server/agent-convention-sync.ts'
import { buildGeminiPrompt } from '../server/gemini-runtime.ts'
import { buildCodexArgs } from '../server/providers.ts'

// docs/specs/confident-close「已有会话」：Gemini 续聊不再带系统提示，开关一变就在下一条消息里补一次约定，
// 之后不再重复；Codex 0.177.3 app-server 另按完整宿主指令指纹补发。

const CONFIDENT_TAG = /chill-vibe-confident-close/
const PENDING_TAG = /chill-vibe-pending/

const conventionRequest = (confidentCloseEnabled?: boolean, language: 'zh-CN' | 'en' = 'zh-CN') => ({
  language,
  ...(confidentCloseEnabled === undefined ? {} : { confidentCloseEnabled }),
})

const tempDirs: string[] = []
const tempStorePath = async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'cv-convention-sync-'))
  tempDirs.push(dir)
  return path.join(dir, 'agent-convention-sessions.json')
}
after(async () => {
  await Promise.all(tempDirs.map((dir) => rm(dir, { recursive: true, force: true })))
})

describe('buildAgentConventionSupplement', () => {
  it('sends nothing when the session already has the current conventions', () => {
    const state = buildAgentConventionState(conventionRequest(true))
    assert.equal(buildAgentConventionSupplement(state, conventionRequest(true)), null)
    const off = buildAgentConventionState(conventionRequest(false))
    assert.equal(buildAgentConventionSupplement(off, conventionRequest(false)), null)
    assert.equal(buildAgentConventionSupplement(off, conventionRequest()), null)
  })

  it('treats an unknown (pre-existing) session as "confident close was off"', () => {
    assert.equal(buildAgentConventionSupplement(undefined, conventionRequest(false)), null)
    const text = buildAgentConventionSupplement(undefined, conventionRequest(true))
    assert.ok(text)
    assert.match(text, CONFIDENT_TAG)
    assert.match(text, PENDING_TAG)
  })

  it('turning it on resends both conventions in full', () => {
    const before = buildAgentConventionState(conventionRequest(false))
    const text = buildAgentConventionSupplement(before, conventionRequest(true))
    assert.ok(text)
    assert.ok(text.includes(buildConfidentCloseInstruction('zh-CN')))
    assert.ok(text.includes(buildAgentPendingInstruction('zh-CN')))
  })

  it('turning it off sends a short "disabled" note instead of the full convention', () => {
    const before = buildAgentConventionState(conventionRequest(true))
    const text = buildAgentConventionSupplement(before, conventionRequest(false))
    assert.ok(text)
    assert.match(text, /已停用/)
    assert.match(text, CONFIDENT_TAG)
    assert.ok(!text.includes(buildConfidentCloseInstruction('zh-CN')))
    assert.ok(!text.includes(buildAgentPendingInstruction('zh-CN')))
    assert.match(buildAgentConventionSupplement(before, conventionRequest(false, 'en'))!, /no longer|disabled/i)
  })

  it('a changed pending convention (e.g. language switch) is resent even with confident close off', () => {
    const before = buildAgentConventionState(conventionRequest(false, 'zh-CN'))
    const text = buildAgentConventionSupplement(before, conventionRequest(false, 'en'))
    assert.ok(text)
    assert.ok(text.includes(buildAgentPendingInstruction('en')))
    assert.doesNotMatch(text, CONFIDENT_TAG)
  })
})

describe('createAgentConventionSessionStore', () => {
  it('remembers per session and survives a restart (new store on the same file)', async () => {
    const filePath = await tempStorePath()
    const store = createAgentConventionSessionStore(() => filePath)
    assert.equal(await store.get('s1'), undefined)
    const state = buildAgentConventionState(conventionRequest(true))
    await store.remember('s1', state)
    assert.deepEqual(await store.get('s1'), state)
    const reopened = createAgentConventionSessionStore(() => filePath)
    assert.deepEqual(await reopened.get('s1'), state)
  })

  it('persists Codex-only updates even when both marker flags stay the same', async () => {
    const file = await tempStorePath()
    const store = createAgentConventionSessionStore(() => file)
    const state = buildAgentConventionState(conventionRequest(false))
    await store.remember('codex:c', { ...state, codexInstructions: 'old' })
    await store.remember('codex:c', { ...state, codexInstructions: 'new', codexLegacyBase: true })
    const reopened = createAgentConventionSessionStore(() => file)
    assert.deepEqual(await reopened.get('codex:c'), { ...state, codexInstructions: 'new', codexLegacyBase: true })
  })

  it('keeps only the most recent sessions', async () => {
    const filePath = await tempStorePath()
    const store = createAgentConventionSessionStore(() => filePath, { limit: 2 })
    const state = buildAgentConventionState(conventionRequest(false))
    await store.remember('a', state)
    await store.remember('b', state)
    await store.remember('c', state)
    const reopened = createAgentConventionSessionStore(() => filePath, { limit: 2 })
    assert.equal(await reopened.get('a'), undefined)
    assert.deepEqual(await reopened.get('c'), state)
  })

  it('a missing or corrupt file just means "unknown"', async () => {
    const store = createAgentConventionSessionStore(() => path.join(os.tmpdir(), 'cv-no-such-dir', 'x', 'missing.json'))
    assert.equal(await store.get('s1'), undefined)
  })
})

describe('planAgentConventionSync (Gemini turn sequence)', () => {
  it('supplements exactly once per change, never on ordinary follow-ups', async () => {
    const filePath = await tempStorePath()
    const store = createAgentConventionSessionStore(() => filePath)
    const turn = async (sessionId: string | undefined, enabled: boolean) => {
      const plan = await planAgentConventionSync({ ...conventionRequest(enabled), sessionId }, store)
      await plan.remember('g1')
      return plan.supplement
    }

    assert.equal(await turn(undefined, false), null) // 新会话：系统提示里已带
    assert.equal(await turn('g1', false), null)
    const on = await turn('g1', true)
    assert.ok(on)
    assert.match(on, CONFIDENT_TAG)
    assert.equal(await turn('g1', true), null) // 补过一次就不再带
    const off = await turn('g1', false)
    assert.ok(off)
    assert.match(off, /已停用/)
    assert.equal(await turn('g1', false), null)
  })

  it('a failed turn (never remembered) retries the supplement next time', async () => {
    const filePath = await tempStorePath()
    const store = createAgentConventionSessionStore(() => filePath)
    await (await planAgentConventionSync({ ...conventionRequest(false), sessionId: undefined }, store)).remember('g2')
    const first = await planAgentConventionSync({ ...conventionRequest(true), sessionId: 'g2' }, store)
    assert.ok(first.supplement)
    const retry = await planAgentConventionSync({ ...conventionRequest(true), sessionId: 'g2' }, store)
    assert.equal(retry.supplement, first.supplement)
  })
})

describe('buildGeminiPrompt resume instructions', () => {
  const base = { prompt: 'hello', systemPrompt: 'SYS', language: 'zh-CN' as const }

  it('puts the supplement in a <system_instructions> block ahead of a resumed prompt', () => {
    const text = buildGeminiPrompt({ ...base, sessionId: 'g1', resumeInstructions: 'UPDATE' })
    assert.equal(text, '<system_instructions>\nUPDATE\n</system_instructions>\n\nhello')
  })

  it('is unchanged without a supplement, and a new session only carries the full system prompt', () => {
    assert.equal(buildGeminiPrompt({ ...base, sessionId: 'g1' }), 'hello')
    assert.equal(buildGeminiPrompt({ ...base, sessionId: 'g1', resumeInstructions: '  ' }), 'hello')
    assert.equal(
      buildGeminiPrompt({ ...base, sessionId: undefined, resumeInstructions: 'UPDATE' }),
      '<system_instructions>\nSYS\n</system_instructions>\n\nhello',
    )
  })
})

describe('Codex resume already follows the toggle', () => {
  it('exec resume still passes the current conventions as instructions', () => {
    const request = {
      provider: 'codex',
      workspacePath: 'repo/one',
      model: DEFAULT_CODEX_MODEL,
      reasoningEffort: 'medium',
      thinkingEnabled: true,
      planMode: false,
      language: 'zh-CN',
      systemPrompt: '',
      modelPromptRules: [],
      prompt: 'hi',
      attachments: [],
      sessionId: 'thread-1',
    } as unknown as ChatRequest
    assert.match(buildCodexArgs({ ...request, confidentCloseEnabled: true }, []).join(' '), CONFIDENT_TAG)
    assert.doesNotMatch(buildCodexArgs(request, []).join(' '), CONFIDENT_TAG)
  })
})

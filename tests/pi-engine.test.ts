import { buildLocalModelToken } from '../shared/models.ts'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { CliCompatManager, getCompatBinPath, resolveCompatCommand } from '../server/cli-compat-manager.ts'
import { cliCompatRequestSchema, compatibleCliVersions } from '../shared/cli-compat.ts'
import { createDefaultState, createSessionHistoryEntry, getFirstPane } from '../shared/default-state.ts'
import { chatRequestSchema, providerSchema } from '../shared/schema.ts'
import { shouldRemind } from '../src/cli-compat-reminder.ts'
import { ideReducer } from '../src/state.ts'

test('Pi is an optional install, never a model provider, global prompt or activation for other CLIs', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'pi-cli-'))
  try {
    assert.equal(providerSchema.safeParse('pi').success, false)
    assert.equal(cliCompatRequestSchema.parse({ provider: 'pi' }).provider, 'pi')
    const manager = new CliCompatManager(
      async () => null,
      async () => null,
      { root, probe: async () => true },
    )
    const pi = (await manager.getStatus()).entries.find((e) => e.provider === 'pi')!
    assert.equal(pi.installed, false)
    assert.equal(shouldRemind({ ...pi, systemVersion: '0.1.0' }, null, Date.now()), false)
    const bin = getCompatBinPath('pi', compatibleCliVersions.pi.version, root)
    await mkdir(path.dirname(bin), { recursive: true })
    await writeFile(bin, '')
    const entries = (await manager.setActive('pi', true)).entries
    assert.deepEqual(
      entries.filter((e) => e.active).map((e) => e.provider),
      ['pi'],
    )
    assert.equal(await resolveCompatCommand('pi', root, async () => true), bin)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('Pi survives IPC validation; a typo never silently selects a billable fallback', () => {
  const base = { provider: 'codex', workspacePath: process.cwd(), prompt: 'Hi' }
  assert.equal(chatRequestSchema.parse(base).agentEngine, undefined)
  for (const agentEngine of ['pi', 'pi-chat']) {
    assert.equal(chatRequestSchema.parse({ ...base, agentEngine }).agentEngine, agentEngine)
  }
  assert.equal(chatRequestSchema.safeParse({ ...base, agentEngine: 'p1' }).success, false)
})

const fixture = () => {
  const state = createDefaultState(process.cwd())
  const column = state.columns[0]!
  const cardId = getFirstPane(column.layout).activeTabId
  const card = column.cards[cardId]!
  card.sessionId = 'native-id'
  card.sessionModel = card.model
  card.messages = [{ id: 'one', role: 'user', content: '起点', createdAt: new Date().toISOString() }]
  const cardOf = (s: typeof state) => s.columns[0]!.cards[cardId]!
  const select = (s: typeof state, agentEngine?: 'pi' | 'pi-chat') =>
    ideReducer(s, {
      type: 'setCardAgentEngine',
      columnId: column.id,
      cardId,
      agentEngine,
    })
  return { state, column, card, cardOf, select }
}

test('native → Pi → native → Pi parks session IDs, retains the original catch-up boundary and ignores busy switches', () => {
  const { state, card, cardOf, select } = fixture()
  const pi = select(state, 'pi')
  assert.equal(cardOf(pi).agentEngine, 'pi')
  assert.equal(cardOf(pi).sessionId, undefined)
  assert.equal(card.sessionId, 'native-id')
  assert.equal(cardOf(pi).messages, card.messages)
  cardOf(pi).sessionId = 'pi-codex-test'
  cardOf(pi).sessionModel = card.model
  cardOf(pi).messages = [...card.messages, { ...card.messages[0]!, id: 'two', content: 'Pi answer' }]
  const native = select(pi)
  assert.equal(cardOf(native).sessionId, 'native-id')
  assert.equal(cardOf(native).providerSessions['codex@sync-after'], 'one')
  const other = select(native, 'pi-chat')
  assert.equal(cardOf(other).sessionId, undefined)
  const back = select(other, 'pi')
  assert.equal(cardOf(back).sessionId, 'pi-codex-test')
  assert.equal(cardOf(back).providerSessions['codex@sync-after'], undefined)
  cardOf(back).status = 'streaming'
  assert.equal(select(back), back)
})

test('active Pi card and archived card retain the engine through disk, preview and restore', async () => {
  const previous = process.env.CHILL_VIBE_DATA_DIR
  const root = await mkdtemp(path.join(os.tmpdir(), 'pi-restore-'))
  process.env.CHILL_VIBE_DATA_DIR = root
  try {
    const { saveState, loadState, loadStateForRenderer } = await import('../server/state-store.ts')
    const { state, card, column, cardOf } = fixture()
    card.agentEngine = 'pi-chat'
    card.sessionId = 'pi-codex-test'
    state.sessionHistory = [createSessionHistoryEntry(card, column.workspacePath)!]
    await saveState(state)
    for (const loaded of [await loadState(), (await loadStateForRenderer()).state]) {
      assert.equal(cardOf(loaded).agentEngine, 'pi-chat')
      assert.equal(loaded.sessionHistory[0]?.agentEngine, 'pi-chat')
      const reopened = ideReducer(loaded, {
        type: 'restoreSession',
        columnId: column.id,
        entryId: loaded.sessionHistory[0]!.id,
      })
      const c = reopened.columns[0]!
      assert.equal(c.cards[getFirstPane(c.layout).activeTabId]?.agentEngine, 'pi-chat')
    }
  } finally {
    if (previous === undefined) delete process.env.CHILL_VIBE_DATA_DIR
    else process.env.CHILL_VIBE_DATA_DIR = previous
    await rm(root, { recursive: true, force: true })
  }
})

test('Pi checks the managed file even on Codex cards, never confuses a Claude Pi session with a missing Claude Code log', async () => {
  const { checkNativeSessionExists } = await import('../server/native-session-exists.ts')
  const { shouldProbeNativeSessionExists } = await import('../src/chat-request-seeding.ts')
  const previous = process.env.CHILL_VIBE_DATA_DIR
  const root = await mkdtemp(path.join(os.tmpdir(), 'cv-pi-session-'))
  process.env.CHILL_VIBE_DATA_DIR = root
  try {
    await mkdir(path.join(root, 'pi-sessions'))
    for (const provider of ['codex', 'claude', 'gemini'] as const) {
      const sessionId = 'pi-' + provider + '-' + crypto.randomUUID()
      assert.equal(
        shouldProbeNativeSessionExists({ provider, resumeSessionId: sessionId, messageCount: 2, streaming: false }),
        true,
      )
      assert.equal(await checkNativeSessionExists({ provider, sessionId }), false)
      await writeFile(path.join(root, 'pi-sessions', sessionId + '.jsonl'), 'data')
      assert.equal(await checkNativeSessionExists({ provider, sessionId }), true)
      assert.equal(
        shouldProbeNativeSessionExists({ provider, resumeSessionId: sessionId, messageCount: 2, streaming: true }),
        false,
      )
    }
  } finally {
    if (previous === undefined) delete process.env.CHILL_VIBE_DATA_DIR
    else process.env.CHILL_VIBE_DATA_DIR = previous
    await rm(root, { recursive: true, force: true })
  }
})

test('a completed Pi session must not auto-continue after a lost final event', async () => {
  const { getNativeTurnCompletion } = await import('../server/native-turn-completion.ts')
  const previous = process.env.CHILL_VIBE_DATA_DIR
  const root = await mkdtemp(path.join(os.tmpdir(), 'cv-pi-tail-'))
  process.env.CHILL_VIBE_DATA_DIR = root
  try {
    const dir = path.join(root, 'pi-sessions')
    await mkdir(dir)
    const id = 'pi-gemini-' + crypto.randomUUID()
    const file = path.join(dir, id + '.jsonl')
    const end = JSON.stringify({
      type: 'message',
      message: { role: 'assistant', stopReason: 'stop', content: [{ type: 'text', text: 'ok' }] },
    })
    await writeFile(file, end + '\n' + JSON.stringify({ type: 'model_change' }))
    assert.equal(await getNativeTurnCompletion('gemini', id), 'completed')
    await writeFile(file, end.replace('"stop"', '"length"'))
    assert.equal(await getNativeTurnCompletion('gemini', id), 'completed')
    await writeFile(file, end + '\n' + JSON.stringify({ type: 'message', message: { role: 'user', content: [] } }))
    assert.equal(await getNativeTurnCompletion('gemini', id), 'incomplete')
    await writeFile(file, end + '\n{"type":"mes')
    assert.equal(await getNativeTurnCompletion('gemini', id), 'unknown')
  } finally {
    if (previous === undefined) delete process.env.CHILL_VIBE_DATA_DIR
    else process.env.CHILL_VIBE_DATA_DIR = previous
    await rm(root, { recursive: true, force: true })
  }
})

test('engine changes use the full handoff path and never hand another engine an incompatible anchor', async () => {
  const { resolveChatRequestPayloadForCard } = await import('../src/chat-request-seeding.ts')
  const { card, cardOf, state, column, select } = fixture()
  const pi = select(state, 'pi')
  const payload = resolveChatRequestPayloadForCard({
    card: cardOf(pi),
    model: card.model,
    prompt: 'follow-up',
    language: 'en',
    attachments: [],
    resumeSessionId: undefined,
  })
  assert.equal(payload.modelTransfer?.source.sourceSessionId, 'native-id')
  const switched = ideReducer(pi, {
    type: 'selectCardModel',
    columnId: column.id,
    cardId: card.id,
    provider: 'claude',
    model: 'claude-opus-5-6',
  })
  const back = ideReducer(switched, {
    type: 'selectCardModel',
    columnId: column.id,
    cardId: card.id,
    provider: 'codex',
    model: card.model,
  })
  assert.notEqual(cardOf(back).sessionId, 'native-id')
  assert.equal(cardOf(select(back)).sessionId, 'native-id')
})

test('switching a Pi card to a custom model bound to another endpoint must start a new session', () => {
  const { state, column, card, cardOf } = fixture()
  card.agentEngine = 'pi'
  card.sessionId = 'pi-codex-test'
  state.settings.providerProfiles.codex = {
    activeProfileId: 'default',
    profiles: [
      { id: 'default', apiKey: 'one', baseUrl: 'https://one.invalid', name: 'one' },
      { id: 'other', apiKey: 'two', baseUrl: 'https://two.invalid', name: 'two' },
    ],
  }
  state.settings.modelPickerCustomModels = [
    { id: 'another', provider: 'codex', model: 'another-model', label: '', profileId: 'other' },
  ]
  const changed = ideReducer(state, {
    type: 'selectCardModel',
    columnId: column.id,
    cardId: card.id,
    provider: 'codex',
    model: 'another-model',
  })
  assert.equal(cardOf(changed).sessionId, undefined)
  assert.equal(cardOf(changed).messages[0]?.content, '起点')
})

test('a non-recoverable Pi error cannot become a new billable request through the delayed retry queue', async () => {
  const { shouldScheduleFallbackRetryAfterStreamFailure: retry } = await import('../src/stream-recovery.ts')
  const refusal = {
    message: '503 from upstream',
    previouslyRejectedUpstream: false,
    lostStreamStopReason: false,
    sensitiveWordRejection: false,
    recoverable: false,
  }
  assert.equal(retry({ ...refusal, agentEngine: 'pi' }), false)
  assert.equal(retry(refusal), true)
})

test('parked Pi sessions follow local routing, independent of the display label', () => {
  for (const changed of [false, true]) {
    let state = createDefaultState(process.cwd())
    const column = state.columns[0]!
    const cardId = getFirstPane(column.layout).activeTabId
    const card = () => state.columns[0]!.cards[cardId]!
    const entry = { id: 'loc', model: 'lm', harness: 'codex' as const, apiKey: '', baseUrl: 'http://localhost:1234', label: '' }
    state.settings.localModelEntries = [entry]
    const cloud = card().model
    const local = buildLocalModelToken(entry.id)
    Object.assign(card(), { agentEngine: 'pi', model: local, sessionModel: local, sessionId: 'pi-codex-old' })
    const select = (model: string) => {
      state = ideReducer(state, { type: 'selectCardModel', columnId: column.id, cardId, provider: 'codex', model })
    }
    select(cloud)
    state = ideReducer(state, { type: 'upsertLocalModelEntry', entry: {
      ...entry, label: 'renamed', baseUrl: changed ? 'http://localhost:5678' : entry.baseUrl,
    } })
    select(local)
    assert.equal(card().sessionId === 'pi-codex-old', !changed)
  }
})

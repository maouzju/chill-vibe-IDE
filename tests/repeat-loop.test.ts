import assert from 'node:assert/strict'
import { mkdir, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, it } from 'node:test'

import {
  createCard,
  createDefaultSettings,
  createDefaultState,
  getFirstPane,
  normalizeAppSettings,
} from '../shared/default-state.ts'
import { appSettingsSchema, type ChatCard } from '../shared/schema.ts'
import { WEATHER_TOOL_MODEL } from '../shared/models.ts'
import {
  getEarliestRepeatLoopPrompt,
  getRepeatLoopReply,
  getRepeatLoopRequestContext,
  groupRepeatLoopResults,
  needsArchivedRepeatLoopPrompt,
  planRepeatLoopRound,
  recordRepeatLoopRound,
  resolveRepeatLoopForkSource,
  resolveRepeatLoopCompletion,
} from '../src/components/repeat-loop.ts'
import { ideReducer, type IdeAction } from '../src/state.ts'

const timestamp = '2026-08-06T00:00:00.000Z'

it('a reflection cannot replace a loop result or cross a manual follow-up', () => {
  const answer = { id: 'a', role: 'assistant' as const, content: 'deliverable', createdAt: timestamp }
  const prompt = { ...answer, id: 'u', role: 'user' as const, content: 'review' }
  const review = { ...answer, id: 'b', content: 'no changes' }
  assert.equal(getRepeatLoopReply([prompt, answer, { ...prompt, meta: { sendOrigin: 'reflection' } }, review]).messageId, 'a')
  assert.equal(getRepeatLoopReply([prompt, answer, prompt, review]).messageId, 'b')
})

it('a loop keeps possible code samples after a replay gap, but strips confirmed instructions', () => {
  const content = 'result\n<chill-vibe-confident-close>sample</chill-vibe-confident-close>'
  const message = { id: 'a', role: 'assistant' as const, content, createdAt: timestamp }
  assert.equal(getRepeatLoopReply([{ ...message, meta: { streamGap: '20' } }]).reply, content)
  assert.equal(getRepeatLoopReply([message]).reply, 'result')
})

describe('continue a completed loop run', () => {
  const messages = (run: number) => [
    { id: 'u' + run, role: 'user' as const, content: 'check', createdAt: timestamp },
    { id: 'a' + run, role: 'assistant' as const, content: 'same', createdAt: timestamp },
  ]
  const entry = (run: number) => ({
    id: 'archive-' + run, messages: messages(run), archivedAt: timestamp, title: 'test',
    workspacePath: 'D:/loop', provider: 'claude' as const, model: 'claude-opus-4-7',
    sessionId: 'old-' + run, sessionModel: 'claude-opus-4-7', profileId: 'original',
  })
  const setup = () => {
    const state = createDefaultState('D:/loop')
    const column = state.columns[0]!
    const card = column.cards[getFirstPane(column.layout).activeTabId]!
    card.repeatLoopBatch = {
      completed: 65, historyKey: 'archive-65', finished: false,
      results: [63, 64, 65].map(run => ({ reply: 'same', messageId: 'a' + run, archiveEntryId: 'archive-' + run })),
    }
    Object.assign(card, { status: 'streaming', streamId: 'running', repeatLoopActive: true,
      sessionId: 'live', messages: messages(66), draft: 'keep this', repeatLoopRemaining: 4 })
    state.sessionHistory = [entry(64)]
    return { state, column, card }
  }

  it('uses the absolute run inside a grouped, windowed batch and leaves the running source untouched', () => {
    const { state, column, card } = setup()
    const source = resolveRepeatLoopForkSource(card, 64, entry(64))
    assert.ok(source)
    assert.equal(source.sessionId, 'old-64')
    const action: IdeAction = { type: 'forkRepeatLoopRun', columnId: column.id, cardId: card.id,
      run: 64, branchCardId: 'new-card', source, forkedSessionId: 'independent' }
    const before = structuredClone(card)
    const next = ideReducer(state, action)
    const target = next.columns[0]!
    const fork = target.cards['new-card']!
    assert.equal(getFirstPane(target.layout).activeTabId, fork.id)
    assert.match(fork.title, /64/)
    assert.deepEqual(fork.messages, messages(64))
    assert.equal(fork.sessionId, 'independent')
    assert.equal(fork.provider, 'claude')
    assert.equal(fork.profileId, 'original')
    assert.equal(fork.sessionModel, entry(64).sessionModel)
    assert.deepEqual(fork.providerSessions, {})
    assert.equal(fork.status, 'idle')
    assert.equal(fork.draft, '')
    assert.deepEqual(fork.draftAttachments, [])
    assert.deepEqual(fork.queuedSends, [])
    assert.equal(fork.repeatLoopActive, false)
    assert.equal(fork.repeatLoopBatch, undefined)
    assert.equal(fork.repeatLoopRemaining, undefined)
    assert.equal(fork.autoUrgeActive, false)
    assert.equal(fork.wakeTimerActive, false)
    assert.deepEqual(target.cards[card.id], before)
    assert.deepEqual(next.sessionHistory, state.sessionHistory)
    const fallback = ideReducer(state, { ...action, forkedSessionId: 'old-64' })
    assert.equal(fallback.columns[0]!.cards['new-card']!.sessionId, undefined)
    card.repeatLoopBatch!.results[1]!.archiveEntryId = 'different-batch'
    assert.equal(ideReducer(state, action), state)
  })

  it('never substitutes the last run or an archive preview for an unavailable run', () => {
    const { card } = setup()
    assert.equal(resolveRepeatLoopForkSource(card, 62, entry(62)), null)
    assert.equal(resolveRepeatLoopForkSource(card, 64), null)
    assert.equal(resolveRepeatLoopForkSource(card, 64, entry(65)), null)
    assert.equal(resolveRepeatLoopForkSource(card, 64, { ...entry(64), messages: messages(65) }), null)
    assert.equal(resolveRepeatLoopForkSource(card, 64, { ...entry(64), messagesPreview: true }), null)
    assert.equal(resolveRepeatLoopForkSource(card, 64, { ...entry(64), messages: [
      ...messages(64).slice(0, 1), { ...messages(64)[1]!, content: 'changed' },
    ] }), null)
  })

  it('cuts at the frozen final answer, even after follow-ups and window trimming', () => {
    const { card } = setup()
    card.repeatLoopBatch = recordRepeatLoopRound(card)
    card.messages = [...messages(66).slice(1), ...messages(67)]
    card.messageWindowTrimmed = true
    assert.equal(resolveRepeatLoopForkSource(card, 66), null)
    const source = resolveRepeatLoopForkSource(card, 66, undefined, messages(66))
    assert.deepEqual(source?.messages, messages(66))
    assert.equal(resolveRepeatLoopForkSource(card, 65), null)
  })
})

describe('agent repeat loop state', () => {
  let tmpDir = ''

  beforeEach(async () => {
    tmpDir = path.join(
      os.tmpdir(),
      `chill-vibe-repeat-loop-${Date.now()}-${Math.random().toString(36).slice(2)}`,
    )
    await mkdir(tmpDir, { recursive: true })
    process.env.CHILL_VIBE_DATA_DIR = tmpDir
  })

  afterEach(async () => {
    delete process.env.CHILL_VIBE_DATA_DIR
    await rm(tmpDir, { recursive: true, force: true })
  })

  it('repeat loop round uses the absolute count, resets on re-enable and stays out of ordinary requests', () => {
    const card = { ...createCard(), repeatLoopActive: true, repeatLoopRemaining: 0,
      repeatLoopBatch: { historyKey: 'h', completed: 51, results: [], finished: false } }
    assert.deepEqual(getRepeatLoopRequestContext(card, true).repeatLoopRound, { run: 52, total: 52 })
    assert.equal(getRepeatLoopRequestContext(card, false).repeatLoopRound, undefined)
    assert.equal(getRepeatLoopRequestContext({ ...card, repeatLoopActive: false }, true).repeatLoopRound, undefined)
    assert.equal(getRepeatLoopRequestContext({ ...card, model: WEATHER_TOOL_MODEL }, true).repeatLoopRound, undefined)
    card.repeatLoopBatch.finished = true
    card.repeatLoopRemaining = 2
    assert.deepEqual(getRepeatLoopRequestContext(card, true).repeatLoopRound, { run: 1, total: 3 })
    assert.equal(getRepeatLoopRequestContext(card, false).archiveRecallCardId, 'h')
  })

  it('defaults the global and per-card repeat switches off while preserving explicit settings', () => {
    assert.equal((appSettingsSchema.parse({}) as { repeatLoopEnabled?: boolean }).repeatLoopEnabled, false)
    assert.equal((createDefaultSettings() as { repeatLoopEnabled?: boolean }).repeatLoopEnabled, false)
    assert.equal(
      (normalizeAppSettings({ repeatLoopEnabled: true } as never) as { repeatLoopEnabled?: boolean })
        .repeatLoopEnabled,
      true,
    )
    assert.equal((createCard() as ChatCard & { repeatLoopActive?: boolean }).repeatLoopActive, false)
  })

  it('round-trips repeat switches through persisted state normalization', async () => {
    const { loadState, saveState } = await import('../server/state-store.ts')
    const state = createDefaultState('D:/repeat-loop')
    const column = state.columns[0]!
    const pane = getFirstPane(column.layout)
    const card = column.cards[pane.activeTabId]!

    Object.assign(state.settings, { repeatLoopEnabled: true })
    Object.assign(card, { repeatLoopActive: true })

    await saveState(state)
    const restored = await loadState()
    const restoredColumn = restored.columns[0]!
    const restoredCard = restoredColumn.cards[getFirstPane(restoredColumn.layout).activeTabId]!

    assert.equal((restored.settings as { repeatLoopEnabled?: boolean }).repeatLoopEnabled, true)
    assert.equal((restoredCard as ChatCard & { repeatLoopActive?: boolean }).repeatLoopActive, true)
  })

  // 审计发现（2026-11-27）：标记若不过持久化白名单，重启后长会话又会退回「计数推断」，首条丢失。
  it('keeps the trimmed-window marker across persisted saves', async () => {
    const { loadState, saveState } = await import('../server/state-store.ts')
    const state = createDefaultState('D:/repeat-loop-trim')
    const column = state.columns[0]!
    const card = column.cards[getFirstPane(column.layout).activeTabId]!
    Object.assign(card, {
      messageWindowTrimmed: true,
      messageCount: 343,
      messages: [{ id: 'assistant-late', role: 'assistant', content: 'late reply', createdAt: timestamp }],
    })

    await saveState(state)
    const restored = await loadState()
    const restoredColumn = restored.columns[0]!
    const restoredCard = restoredColumn.cards[getFirstPane(restoredColumn.layout).activeTabId]!

    assert.equal((restoredCard as ChatCard & { messageWindowTrimmed?: boolean }).messageWindowTrimmed, true)
  })

  it('starts a fresh session in place, keeps the draft, archives each round once and restores the report', async () => {
    const state = createDefaultState('D:/repeat-loop')
    const column = state.columns[0]!
    const pane = getFirstPane(column.layout)
    const sourceCard = column.cards[pane.activeTabId]!
    state.settings.repeatLoopEnabled = true
    Object.assign(sourceCard, {
      title: 'Verification',
      tabPinned: true,
      draft: 'Still typing',
      providerSessions: { claude: 'older-provider-session' },
      messageCount: 343,
      messageWindowTrimmed: true,
      repeatLoopActive: true,
      repeatLoopRemaining: 2,
      sessionId: 'source-session',
      sessionModel: sourceCard.model,
      thinkingEnabled: false,
      planMode: true,
      messages: [
        { id: 'user-1', role: 'user', content: 'repeat this task', createdAt: timestamp },
        { id: 'assistant-1', role: 'assistant', content: 'done\n<chill-vibe-confident-close>done</chill-vibe-confident-close>', createdAt: timestamp },
        { id: 'tool', role: 'assistant', content: 'not a result', meta: { kind: 'command' }, createdAt: timestamp },
      ],
    })

    const advance: IdeAction = {
      type: 'completeRepeatLoopRound',
      columnId: column.id,
      cardId: sourceCard.id,
      expectedHistoryKey: sourceCard.id,
      archiveEntryId: 'archive-1',
    }
    const next = ideReducer(state, advance)
    const nextColumn = next.columns[0]!
    assert.equal(nextColumn.layout, column.layout)
    assert.deepEqual(Object.keys(nextColumn.cards), [sourceCard.id])
    const repeatedCard = nextColumn.cards[sourceCard.id]!
    assert.equal(repeatedCard.title, 'Verification')
    assert.equal(repeatedCard.draft, 'Still typing')
    assert.equal(repeatedCard.tabPinned, true)
    assert.equal(repeatedCard.messageWindowTrimmed, undefined)
    assert.deepEqual(repeatedCard.providerSessions, {})
    assert.equal(next.sessionHistory[0]?.sessionId, 'source-session')
    assert.equal(next.sessionHistory[0]?.id, 'archive-1')
    assert.equal(repeatedCard.repeatLoopBatch?.completed, 1)
    assert.equal(repeatedCard.repeatLoopBatch?.results[0]?.reply, 'done')
    assert.equal(repeatedCard.provider, sourceCard.provider)
    assert.equal(repeatedCard.model, sourceCard.model)
    assert.equal(repeatedCard.reasoningEffort, sourceCard.reasoningEffort)
    assert.equal(repeatedCard.thinkingEnabled, false)
    assert.equal(repeatedCard.planMode, true)
    assert.equal(repeatedCard.repeatLoopActive, true)
    assert.equal(repeatedCard.repeatLoopRemaining, 1)
    assert.equal(repeatedCard.sessionId, undefined)
    assert.equal(repeatedCard.streamId, undefined)
    assert.deepEqual(repeatedCard.messages, [])
    assert.deepEqual(repeatedCard.queuedSends, [])
    assert.deepEqual(repeatedCard.wakeTimerQueuedSends, [])
    assert.equal(ideReducer(next, advance), next)

    repeatedCard.messages = [
      { id: 'user-2', role: 'user', content: 'repeat this task', createdAt: timestamp },
      { id: 'assistant-2', role: 'assistant', content: 'second', createdAt: timestamp },
    ]
    const last = ideReducer(next, { ...advance, expectedHistoryKey: 'archive-1', archiveEntryId: 'archive-2' })
    const lastCard = last.columns[0]!.cards[sourceCard.id]!
    assert.equal(lastCard.repeatLoopRemaining, 0)
    assert.equal(last.sessionHistory[0]?.repeatLoopBatch, undefined)
    lastCard.messages = [
      { id: 'user-3', role: 'user', content: 'repeat this task', createdAt: timestamp },
      { id: 'assistant-3', role: 'assistant', content: 'third', createdAt: timestamp },
    ]
    const finish = { ...advance, expectedHistoryKey: 'archive-2', archiveEntryId: undefined }
    const finished = ideReducer(last, finish)
    assert.equal(ideReducer(finished, finish), finished)
    const result = finished.columns[0]!.cards[sourceCard.id]!
    assert.equal(result.repeatLoopActive, false)
    assert.equal(result.repeatLoopBatch?.finished, true)
    assert.deepEqual(result.repeatLoopBatch?.results.map(row => row.reply), ['done', 'second', 'third'])
    assert.deepEqual(result.messages, lastCard.messages)
    const { loadState, saveState } = await import('../server/state-store.ts')
    await saveState(finished)
    const restored = await loadState()
    assert.deepEqual(restored.columns[0]!.cards[sourceCard.id]!.repeatLoopBatch, result.repeatLoopBatch)
    const closed = ideReducer(finished, { type: 'closeTab', columnId: column.id, paneId: pane.id, tabId: sourceCard.id })
    await saveState(closed)
    const afterClose = await loadState()
    assert.deepEqual(afterClose.sessionHistory[0]?.repeatLoopBatch, result.repeatLoopBatch)
    const reopened = ideReducer(afterClose, {
      type: 'importExternalSession', columnId: column.id, entry: afterClose.sessionHistory[0]!,
    })
    const openColumn = reopened.columns[0]!
    const openCard = openColumn.cards[getFirstPane(openColumn.layout).activeTabId]!
    assert.deepEqual(openCard.repeatLoopBatch, result.repeatLoopBatch)
    assert.equal(openCard.repeatLoopActive, false)
    const reset = ideReducer(finished, { type: 'resetCardConversation', columnId: column.id, cardId: sourceCard.id })
    assert.equal(reset.columns[0]!.cards[sourceCard.id]!.repeatLoopBatch, undefined)
  })

  it('keeps the previous compacted prefix out of new rounds and their Codex recall', async () => {
    const { persistCompactedCardHistories, loadCompactedCardHistorySnapshot } = await import('../server/compacted-card-history.ts')
    const { createArchiveRecallRuntimeOverrides } = await import('../server/archive-recall.ts')
    const state = createDefaultState('D:/repeat-loop')
    const column = state.columns[0]!
    const card = column.cards[getFirstPane(column.layout).activeTabId]!
    card.messages = [{ id: 'old', role: 'user', content: 'old', createdAt: timestamp }]
    await persistCompactedCardHistories(state, tmpDir, 0)
    card.repeatLoopBatch = { completed: 1, finished: false, historyKey: 'round-2', results: [{ reply: 'ok' }] }
    card.messages = [{ id: 'new', role: 'user', content: 'new', createdAt: timestamp }]
    await persistCompactedCardHistories(state, tmpDir, 0)
    assert.deepEqual((await loadCompactedCardHistorySnapshot(tmpDir, card.id))?.messages.map(m => m.id), ['old'])
    assert.deepEqual((await loadCompactedCardHistorySnapshot(tmpDir, 'round-2'))?.messages.map(m => m.id), ['new'])
    const runtime = await createArchiveRecallRuntimeOverrides({
      provider: 'codex', cardId: card.id, archiveRecallCardId: 'round-3', workspacePath: column.workspacePath,
      model: card.model, reasoningEffort: 'high', thinkingEnabled: true, planMode: false, language: 'zh-CN',
      systemPrompt: '', modelPromptRules: [], crossProviderSkillReuseEnabled: false, prompt: 'retry', attachments: [],
    })
    assert.equal(runtime, null)
  })

  it('transfers the archived prefix to the branch after restart without consuming the original run', async () => {
    const { loadState, saveState, loadSessionHistoryEntry } = await import('../server/state-store.ts')
    const { loadCompactedCardHistorySnapshot } = await import('../server/compacted-card-history.ts')
    const state = createDefaultState('D:/loop')
    const column = state.columns[0]!
    const card = column.cards[getFirstPane(column.layout).activeTabId]!
    state.settings.repeatLoopEnabled = true
    card.repeatLoopActive = true
    card.messages = [
      { id: 'first-prompt', role: 'user', content: 'original request', createdAt: timestamp },
      ...Array.from({ length: 499 }, (_, i) => ({
        id: 'detail-' + i, role: 'assistant' as const, content: 'detail ' + i, createdAt: timestamp,
      })),
      { id: 'answer', role: 'assistant', content: 'done'.repeat(180), createdAt: timestamp },
    ]
    const next = ideReducer(state, { type: 'completeRepeatLoopRound', columnId: column.id, cardId: card.id,
      expectedHistoryKey: card.id, archiveEntryId: 'long-run' })
    await saveState(next)
    const restored = await loadState()
    const branchCardId = crypto.randomUUID()
    const { entry } = await loadSessionHistoryEntry({ entryId: 'long-run', restoreCardId: branchCardId })
    const source = resolveRepeatLoopForkSource(restored.columns[0]!.cards[card.id]!, 1, entry)
    assert.ok(source)
    const forked = ideReducer(restored, { type: 'forkRepeatLoopRun', columnId: column.id,
      cardId: card.id, run: 1, branchCardId, source })
    const branch = forked.columns[0]!.cards[branchCardId]!
    assert.equal(branch.messageCount, 501)
    assert.equal(branch.messages.length, 500)
    assert.equal(branch.messages.at(-1)?.content, 'done'.repeat(180))
    assert.equal(branch.messageWindowTrimmed, true)
    await saveState(forked)
    const fresh = await loadState()
    assert.ok(fresh.sessionHistory.some(item => item.id === 'long-run'))
    assert.equal(fresh.columns[0]!.cards[branchCardId]!.messages.at(-1)?.id, 'answer')
    assert.equal((await loadCompactedCardHistorySnapshot(tmpDir, branchCardId))?.messages[0]?.id, 'first-prompt')
  })

  it('groups only consecutive equal replies, never similar excerpts that may differ at the end', () => {
    const groups = groupRepeatLoopResults({
      historyKey: 'current',
      completed: 56,
      finished: true,
      results: [
        { reply: 'ok' }, { reply: 'ok' }, { reply: 'changed' }, { reply: 'ok' },
        { reply: 'same prefix', truncated: true }, { reply: 'same prefix', truncated: true },
      ],
    })
    assert.deepEqual(groups.map(group => [group.first, group.last]), [[56, 56], [55, 55], [54, 54], [53, 53], [51, 52]])
  })

  it('bounds long-running summaries without changing the total or including tool output', () => {
    const card = createCard()
    for (let run = 1; run <= 65; run++) {
      card.messages = [
        { id: 'q', role: 'user', content: 'check', createdAt: timestamp },
        { id: 'a', role: 'assistant', content: 'result ' + run + ': ' + 'x'.repeat(4000), createdAt: timestamp },
        { id: 't', role: 'assistant', content: 'tool output', meta: { kind: 'tool' }, createdAt: timestamp },
      ]
      card.repeatLoopBatch = recordRepeatLoopRound(card, 'entry-' + run)
    }
    assert.equal(card.repeatLoopBatch?.completed, 65)
    assert.equal(card.repeatLoopBatch?.results.length, 50)
    assert.equal(card.repeatLoopBatch?.results[0]?.archiveEntryId, 'entry-16')
    assert.equal(card.repeatLoopBatch?.results[0]?.reply.length, 600)
    assert.equal(card.repeatLoopBatch?.results[0]?.truncated, true)
    card.messages.push({ id: 'new', role: 'user', content: 'again', createdAt: timestamp })
    assert.equal(recordRepeatLoopRound(card).results.at(-1)?.reply, '')
  })

  it('finishes only at a clean terminal boundary after cancelling or reaching the limit', () => {
    const card = createCard()
    card.repeatLoopActive = true
    card.repeatLoopRemaining = 0
    card.repeatLoopBatch = { completed: 1, finished: false, historyKey: 'round-2', results: [{ reply: 'ok' }] }
    const plan = () => planRepeatLoopRound({ card, featureEnabled: true, completionKind: 'terminal' })
    assert.deepEqual(plan(), { kind: 'finish' })
    assert.equal(planRepeatLoopRound({ card, featureEnabled: true, completionKind: 'background-pending' }), null)
    assert.equal(planRepeatLoopRound({ card, featureEnabled: true, completionKind: 'stopped' }), null)
    card.repeatLoopRemaining = 3
    card.repeatLoopActive = false
    card.queuedSends = [{ id: 'queued', prompt: 'check again', attachments: [] }]
    assert.equal(plan(), null)
    card.queuedSends = []
    assert.deepEqual(plan(), { kind: 'finish' })
    card.repeatLoopBatch.finished = true
    assert.equal(plan(), null)
  })

  it('reuses the earliest non-empty user-authored text exactly', () => {
    const messages: ChatCard['messages'] = [
      { id: 'system-1', role: 'system', content: 'internal', createdAt: timestamp },
      { id: 'user-empty', role: 'user', content: '   ', createdAt: timestamp },
      { id: 'assistant-1', role: 'assistant', content: 'ready', createdAt: timestamp },
      { id: 'user-first', role: 'user', content: '  first prompt\nwith details  ', createdAt: timestamp },
      { id: 'user-second', role: 'user', content: 'second prompt', createdAt: timestamp },
    ]

    assert.equal(getEarliestRepeatLoopPrompt(messages), '  first prompt\nwith details  ')
  })

  // 审计发现（2026-11-27）：读档裁剪后 messageCount 不随追加更新，窗口涨过它之后「被裁过」的判据失效，
  // 窗口里最早的追问会被当成首条重跑。裁剪标记必须是持久的，不能靠计数推断。
  it('keeps the archive path after a trimmed window grows past its stored count', () => {
    const card = createCard('Grown trimmed card')
    card.repeatLoopActive = true
    card.repeatLoopRemaining = 6
    card.messageCount = 343
    card.messageWindowTrimmed = true
    card.messages = Array.from({ length: 350 }, (_, index) => ({
      id: `message-${index}`,
      role: index === 0 ? 'user' : 'assistant',
      content: index === 0 ? 'later follow-up' : `reply ${index}`,
      createdAt: timestamp,
    }))

    assert.equal(
      resolveRepeatLoopCompletion({ featureEnabled: true, completionKind: 'terminal', card }),
      null,
    )
    assert.equal(
      needsArchivedRepeatLoopPrompt({ featureEnabled: true, completionKind: 'terminal', card }),
      true,
    )
  })

  // 2026-11-27 用户截图：343 条的长会话重启后只留最后 300 条，首条提示进了归档 sidecar，
  // 循环重复在窗口里找不到首条提示就静默不跑。
  it('asks for the archived first prompt when the long card window lost it', () => {
    const card = createCard('Long repeat source')
    card.repeatLoopActive = true
    card.repeatLoopRemaining = 6
    card.messageCount = 343
    card.messages = [
      { id: 'assistant-1', role: 'assistant', content: 'done', createdAt: timestamp },
    ]

    assert.equal(
      resolveRepeatLoopCompletion({ featureEnabled: true, completionKind: 'terminal', card }),
      null,
    )
    assert.equal(
      needsArchivedRepeatLoopPrompt({ featureEnabled: true, completionKind: 'terminal', card }),
      true,
    )
    // 同样遵守其它门槛。
    card.messageCount = 343
    assert.equal(
      needsArchivedRepeatLoopPrompt({ featureEnabled: true, completionKind: 'background-pending', card }),
      false,
    )
    card.repeatLoopRemaining = 0
    assert.equal(
      needsArchivedRepeatLoopPrompt({ featureEnabled: true, completionKind: 'terminal', card }),
      false,
    )
    // 裁过之后用户又发了一条：窗口最早的 user 不是首条，不能直接拿来重跑。
    card.repeatLoopRemaining = 6
    card.messages = [{ id: 'user-later', role: 'user', content: 'later follow-up', createdAt: timestamp }]
    assert.equal(
      resolveRepeatLoopCompletion({ featureEnabled: true, completionKind: 'terminal', card }),
      null,
    )
    assert.equal(
      needsArchivedRepeatLoopPrompt({ featureEnabled: true, completionKind: 'terminal', card }),
      true,
    )
    const input = { card, featureEnabled: true, completionKind: 'terminal' as const }
    assert.deepEqual(planRepeatLoopRound(input, null), { kind: 'finish' })
    assert.deepEqual(planRepeatLoopRound(input, []), { kind: 'finish' })
    assert.deepEqual(planRepeatLoopRound(input, [{ ...card.messages[0]!, content: 'original' }]),
      { kind: 'repeat', prompt: 'original' })
    // 没被裁过、窗口里就有首条：同步路径直接用，不翻归档。
    card.messageCount = 1
    assert.equal(
      needsArchivedRepeatLoopPrompt({ featureEnabled: true, completionKind: 'terminal', card }),
      false,
    )
    assert.deepEqual(
      resolveRepeatLoopCompletion({ featureEnabled: true, completionKind: 'terminal', card }),
      { prompt: 'later follow-up', remainingRepeats: 6 },
    )
  })

  it('only schedules a clean terminal repeat after other queued continuations are exhausted', () => {
    const card = createCard('Repeat source')
    card.repeatLoopActive = true
    card.messages = [
      { id: 'user-1', role: 'user', content: 'repeat this task', createdAt: timestamp },
    ]

    assert.deepEqual(
      resolveRepeatLoopCompletion({ featureEnabled: true, completionKind: 'terminal', card }),
      { prompt: 'repeat this task' },
    )
    card.repeatLoopRemaining = 2
    assert.deepEqual(
      resolveRepeatLoopCompletion({ featureEnabled: true, completionKind: 'terminal', card }),
      { prompt: 'repeat this task', remainingRepeats: 2 },
    )
    card.repeatLoopRemaining = 0
    assert.equal(
      resolveRepeatLoopCompletion({ featureEnabled: true, completionKind: 'terminal', card }),
      null,
    )
    card.repeatLoopRemaining = undefined
    assert.equal(
      resolveRepeatLoopCompletion({ featureEnabled: false, completionKind: 'terminal', card }),
      null,
    )
    assert.equal(
      resolveRepeatLoopCompletion({ featureEnabled: true, completionKind: 'background-pending', card }),
      null,
    )
    assert.equal(
      resolveRepeatLoopCompletion({ featureEnabled: true, completionKind: 'stopped', card }),
      null,
    )

    card.queuedSends = [{ id: 'queued-1', prompt: 'follow-up first', attachments: [] }]
    assert.equal(
      resolveRepeatLoopCompletion({ featureEnabled: true, completionKind: 'terminal', card }),
      null,
    )

    card.queuedSends = []
    card.wakeTimerQueuedSends = [{ id: 'wake-1', prompt: 'wake later', attachments: [] }]
    assert.equal(
      resolveRepeatLoopCompletion({ featureEnabled: true, completionKind: 'terminal', card }),
      null,
    )

    card.wakeTimerQueuedSends = []
    card.model = WEATHER_TOOL_MODEL
    assert.equal(
      resolveRepeatLoopCompletion({ featureEnabled: true, completionKind: 'terminal', card }),
      null,
    )
  })
})

import assert from 'node:assert/strict'
import { describe, it, beforeEach, afterEach } from 'node:test'
import { mkdir, utimes, rmdir, writeFile, rm, readdir, readFile } from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'

import { attachImagesToMessageMeta } from '../shared/chat-attachments.ts'
import { createCard, createDefaultState, createPane, getFirstPane } from '../shared/default-state.ts'
import {
  BRAINSTORM_TOOL_MODEL,
  DEFAULT_CLAUDE_MODEL,
  DEFAULT_CODEX_MODEL,
  PM_TOOL_MODEL,
  STICKYNOTE_TOOL_MODEL,
} from '../shared/models.ts'
import { appStateLoadResponseSchema } from '../shared/schema.ts'

// We test the module-level functions by setting the env var before importing.
// Each test gets a fresh temp directory.

describe('state-store persistence', () => {
  let tmpDir: string

  const getFirstCard = (state: ReturnType<typeof createDefaultState>, columnIndex = 0) => {
    const column = state.columns[columnIndex]
    const firstTabId = column ? getFirstPane(column.layout).tabs[0] : ''
    return firstTabId ? column?.cards[firstTabId] : undefined
  }

  beforeEach(async () => {
    tmpDir = path.join(os.tmpdir(), `chill-vibe-test-${Date.now()}-${Math.random().toString(36).slice(2)}`)
    await mkdir(tmpDir, { recursive: true })
    process.env.CHILL_VIBE_DATA_DIR = tmpDir
  })

  afterEach(async () => {
    delete process.env.CHILL_VIBE_DATA_DIR
    await rm(tmpDir, { recursive: true, force: true }).catch(() => {})
  })

  it('saveState produces a valid JSON file', async () => {
    const { saveState, loadState } = await import('../server/state-store.ts')
    const state = createDefaultState('')
    await saveState(state)

    const loaded = await loadState()
    assert.equal(loaded.version, 1)
    assert.ok(loaded.columns.length > 0)
  })

  it('trimming an already truncated Claude replay prefix preserves its absolute position on disk', async () => {
    const { saveState, loadState } = await import('../server/state-store.ts')
    const state = createDefaultState('D:/truncated')
    const card = getFirstCard(state)!
    card.provider = 'claude'
    card.messages = [{
      id: 'tail', role: 'assistant', createdAt: new Date().toISOString(), content: '\r\n  甲乙',
      meta: { provider: 'claude', itemId: 'a', streamGap: '50' },
    }, {
      id: 'code', role: 'assistant', createdAt: new Date().toISOString(), content: '    <chill-vibe-pending>example</chill-vibe-pending>  ',
      meta: { provider: 'claude', itemId: 'b', streamGap: '50' },
    }]
    await saveState(state)
    const restored = await loadState()
    const tail = getFirstCard(restored)!.messages[0]!
    assert.equal(tail.content, '甲乙')
    assert.equal(tail.meta?.streamGap, '54')
    const code = getFirstCard(restored)!.messages[1]!
    assert.equal(code.content, '    <chill-vibe-pending>example</chill-vibe-pending>')
    assert.equal(code.meta?.streamGap, '50')
    await saveState(restored)
    assert.equal(getFirstCard(await loadState())!.messages[0]?.meta?.streamGap, '54')
  })

  it('persists a custom Codex silence timeout with both retry switches off', async () => {
    const { saveState, loadStateForRenderer } = await import('../server/state-store.ts')
    const { ideReducer } = await import('../src/state.ts')
    const state = ideReducer(createDefaultState(''), {
      type: 'updateSettings',
      patch: { resilientProxyEnabled: false, fallbackRetryEnabled: false, codexSilenceTimeoutMinutes: 7 },
    })
    await saveState(state)
    const saved = JSON.parse(await readFile(path.join(tmpDir, 'state.json'), 'utf8'))
    assert.equal(saved.settings.codexSilenceTimeoutMinutes, 7)
    const { settings } = (await loadStateForRenderer()).state
    assert.equal(settings.codexSilenceTimeoutMinutes, 7)
    assert.equal(settings.resilientProxyEnabled, false)
    assert.equal(settings.fallbackRetryEnabled, false)
  })

  it('renderer startup retires stale Claude agent panels even when the old card was idle', async () => {
    const { saveState, loadStateForRenderer } = await import('../server/state-store.ts')
    const state = createDefaultState('D:/stale-workflow')
    const card = getFirstCard(state)!
    card.provider = 'claude'
    card.status = 'idle'
    card.messages = [{ id: 'stale', role: 'assistant', content: '', createdAt: new Date().toISOString(), meta: { provider: 'claude', kind: 'agents', structuredData: JSON.stringify({ view: 'status', agents: [{ threadId: 'workflow:old', status: 'running', activity: ['⏳ 已运行 1分34秒'] }] }) } }]
    await saveState(state)
    const loaded = await loadStateForRenderer()
    const agent = JSON.parse(getFirstCard(loaded.state)!.messages[0].meta!.structuredData!).agents[0]
    assert.equal(agent.status, 'interrupted')
    assert.deepEqual(agent.activity, ['⏳ 已运行 1分34秒'])
  })

  it('keeps the full live-card message count when state.json trims the transcript tail', async () => {
    const { saveState, loadState } = await import('../server/state-store.ts')
    const state = createDefaultState('D:/trimmed-live-card-count')
    const card = getFirstCard(state)
    assert.ok(card)
    card.messages = Array.from({ length: 620 }, (_, index) => ({
      id: `live-count-${index}`,
      role: index % 2 === 0 ? 'user' as const : 'assistant' as const,
      content: `Message ${index}`,
      createdAt: new Date(Date.UTC(2026, 7, 6, 0, 0, index)).toISOString(),
    }))

    await saveState(state)

    const raw = JSON.parse(await readFile(path.join(tmpDir, 'state.json'), 'utf8')) as {
      columns: Array<{ cards: Record<string, { messages: unknown[]; messageCount?: number }> }>
    }
    const persistedCard = raw.columns[0]?.cards[card.id]
    assert.equal(persistedCard?.messages.length, 500)
    assert.equal(persistedCard?.messageCount, 620)

    const loadedCard = getFirstCard(await loadState())
    assert.equal(loadedCard?.messages.length, 500)
    assert.equal(loadedCard?.messageCount, 620)
  })

  it('does not persist runtime-only native background waiting state', async () => {
    const { saveState, loadState } = await import('../server/state-store.ts')
    const state = createDefaultState('D:/runtime-background-state')
    const card = getFirstCard(state)
    assert.ok(card)
    card.backgroundWorkPending = true

    await saveState(state)

    const raw = JSON.parse(await readFile(path.join(tmpDir, 'state.json'), 'utf8')) as {
      columns: Array<{ cards: Record<string, Record<string, unknown>> }>
    }
    assert.equal(raw.columns[0]?.cards[card.id]?.backgroundWorkPending, undefined)
    assert.equal(getFirstCard(await loadState())?.backgroundWorkPending, undefined)
  })

  it('keeps case-sensitive snapshots separate and verifies legacy lowercase keys', async () => {
    const {saveClosedWorkspaceSnapshot,loadClosedWorkspaceSnapshot} = await import('../server/state-store.ts')
    const {createHash} = await import('node:crypto')
    const upper = '/work/Repo'
    const lower = '/work/repo'
    const snapshot = (workspacePath:string) => ({
      column:createDefaultState(workspacePath).columns[0]!,closeId:workspacePath,closedAt:new Date().toISOString(),
    })
    const read = async (workspacePath:string) => (await loadClosedWorkspaceSnapshot({workspacePath})).snapshot?.closeId
    const old = path.join(tmpDir,'closed-workspaces')
    await mkdir(old)
    await writeFile(path.join(old,createHash('sha256').update(lower).digest('hex')+'.json'),JSON.stringify(snapshot(upper)))
    assert.equal(await read(upper),upper)
    assert.equal(await read(lower),undefined)
    await saveClosedWorkspaceSnapshot(snapshot(lower))
    assert.equal(await read(upper),upper)
    await saveClosedWorkspaceSnapshot(snapshot(upper))
    assert.equal(await read(lower),lower)
    assert.equal(await read(upper+'/'),upper)
  })

  for (const sent of [false,true]) it('round trips unsent chat text, queue and images, sent=' + sent, async () => {
    const {saveState,loadStateForRenderer,loadSessionHistoryEntry} = await import('../server/state-store.ts')
    const {ideReducer} = await import('../src/state.ts')
    const state = createDefaultState('D:/unsent')
    const col = state.columns[0]!
    const pane = getFirstPane(col.layout)
    const card = getFirstCard(state)!
    const image = {id:'draft.png',fileName:'a.png',sizeBytes:10,mimeType:'image/png' as const}
    card.draft = 'private draft'
    card.draftAttachments = [image]
    card.queuedSends = [{id:'queued',prompt:'private deferred',attachments:[{...image,id:'q.png'}]}]
    if (sent) card.messages = [{id:'1',role:'user',content:'sent',createdAt:new Date().toISOString()}]
    const closed = ideReducer(state,{type:'closeTabs',columnId:col.id,paneId:pane.id,tabs:[{tabId:card.id,archiveEntryId:'draft-entry'}]})
    await saveState(closed)
    const preview = (await loadStateForRenderer()).state
    assert.equal(preview.sessionHistory[0]?.id,'draft-entry')
    assert.ok(!JSON.stringify(preview.sessionHistory).includes('private'))
    await saveState(preview)
    const {entry} = await loadSessionHistoryEntry({entryId:'draft-entry'})
    const opened = ideReducer(preview,{type:'importExternalSession',columnId:col.id,paneId:pane.id,entry,cardId:'back'})
    const back = opened.columns[0]!.cards.back!
    assert.equal(back.draft,'private draft\n\nprivate deferred')
    assert.deepEqual(back.draftAttachments.map(a=>a.id),['draft.png','q.png'])
    assert.deepEqual(back.queuedSends,[])
    assert.equal(back.messages.length,Number(sent))
  })

  it('round-trips the last closed workspace tab and pane snapshot through a sidecar', async () => {
    const { saveClosedWorkspaceSnapshot, loadClosedWorkspaceSnapshot } = await import('../server/state-store.ts')
    const state = createDefaultState('D:/closed-workspace')
    const column = state.columns[0]!
    const firstCard = Object.values(column.cards)[0]!
    const secondCard = createCard('Second restored tab', 420, 'codex', DEFAULT_CODEX_MODEL)
    secondCard.draft = 'keep this draft'
    column.cards[secondCard.id] = secondCard
    const leftPane = createPane([firstCard.id], firstCard.id, 'closed-left-pane')
    const rightPane = createPane([secondCard.id], secondCard.id, 'closed-right-pane')
    column.layout = {
      type: 'split',
      id: 'closed-root-split',
      direction: 'horizontal',
      children: [leftPane, rightPane],
      ratios: [0.35, 0.65],
    }

    await saveClosedWorkspaceSnapshot({
      closeId: 'closed-batch-1',
      closedAt: '2026-07-25T10:00:00.000Z',
      column,
    })

    const loaded = await loadClosedWorkspaceSnapshot({ workspacePath: 'd:/CLOSED-workspace' })
    assert.equal(loaded.snapshot?.closeId, 'closed-batch-1')
    assert.equal(loaded.snapshot?.column.workspacePath, 'D:/closed-workspace')
    assert.equal(loaded.snapshot?.column.cards[secondCard.id]?.draft, 'keep this draft')
    assert.deepEqual(loaded.snapshot?.column.layout, column.layout)
    assert.deepEqual(loaded.legacyEntryIds, [])
  })

  it('falls back to the newest tightly grouped legacy history entries when no closed snapshot exists', async () => {
    const { saveState, loadClosedWorkspaceSnapshot } = await import('../server/state-store.ts')
    const state = createDefaultState('D:/legacy-closed-workspace')
    state.sessionHistory = [
      {
        id: 'legacy-close-2',
        title: 'Second closed tab',
        provider: 'codex',
        model: DEFAULT_CODEX_MODEL,
        workspacePath: 'D:/legacy-closed-workspace',
        archivedAt: '2026-07-25T10:00:00.100Z',
        messages: [{ id: 'm2', role: 'assistant', content: 'two', createdAt: '2026-07-25T09:00:00.000Z' }],
      },
      {
        id: 'legacy-close-1',
        title: 'First closed tab',
        provider: 'codex',
        model: DEFAULT_CODEX_MODEL,
        workspacePath: 'D:/legacy-closed-workspace',
        archivedAt: '2026-07-25T10:00:00.000Z',
        messages: [{ id: 'm1', role: 'assistant', content: 'one', createdAt: '2026-07-25T09:00:00.000Z' }],
      },
      {
        id: 'old-manual-history',
        title: 'Older manual close',
        provider: 'codex',
        model: DEFAULT_CODEX_MODEL,
        workspacePath: 'D:/legacy-closed-workspace',
        archivedAt: '2026-07-25T08:00:00.000Z',
        messages: [{ id: 'old', role: 'assistant', content: 'old', createdAt: '2026-07-25T07:00:00.000Z' }],
      },
    ]
    await saveState(state)

    const loaded = await loadClosedWorkspaceSnapshot({ workspacePath: 'D:/legacy-closed-workspace' })
    assert.equal(loaded.snapshot, null)
    assert.deepEqual(loaded.legacyEntryIds, ['legacy-close-2', 'legacy-close-1'])
  })

  it('loadState restores deferred sends with attachment metadata after an IDE restart', async () => {
    const state = createDefaultState('D:/queued-send-restart')
    const card = getFirstCard(state)
    assert.ok(card)

    const rawState = structuredClone(state) as unknown as Record<string, unknown>
    const rawColumns = rawState.columns as Array<Record<string, unknown>>
    const rawCards = rawColumns[0]?.cards as Record<string, Record<string, unknown>>
    rawCards[card.id]!.queuedSends = [
      {
        id: 'queued-request-1',
        prompt: '重启后继续发送这条消息',
        attachments: [
          {
            id: 'queued-image-1',
            fileName: 'evidence.png',
            mimeType: 'image/png',
            sizeBytes: 256,
          },
        ],
      },
    ]
    await writeFile(path.join(tmpDir, 'state.json'), JSON.stringify(rawState, null, 2), 'utf8')

    const { loadState } = await import('../server/state-store.ts')
    const loaded = await loadState()
    const restoredCard = loaded.columns[0]?.cards[card.id] as
      | (typeof card & { queuedSends?: unknown[] })
      | undefined

    assert.deepEqual(restoredCard?.queuedSends, rawCards[card.id]!.queuedSends)
  })

  it('loadState drops malformed deferred sends and defaults legacy cards to an empty queue', async () => {
    const state = createDefaultState('D:/queued-send-normalization')
    const cards = Object.values(state.columns[0]!.cards)
    const malformedCard = cards[0]
    const legacyCard = cards[1] ?? createCard('Legacy queue card')
    if (!cards[1]) {
      state.columns[0]!.cards[legacyCard.id] = legacyCard
    }

    const rawState = structuredClone(state) as unknown as Record<string, unknown>
    const rawColumns = rawState.columns as Array<Record<string, unknown>>
    const rawCards = rawColumns[0]?.cards as Record<string, Record<string, unknown>>
    rawCards[malformedCard!.id]!.queuedSends = [
      { id: '', prompt: 'missing id', attachments: [] },
      { id: 'empty-request', prompt: '   ', attachments: [] },
      {
        id: 'valid-request',
        prompt: 'keep the prompt',
        attachments: [{ id: 'bad-image', fileName: '', mimeType: 'image/png', sizeBytes: 0 }],
      },
    ]
    delete rawCards[legacyCard.id]!.queuedSends
    await writeFile(path.join(tmpDir, 'state.json'), JSON.stringify(rawState, null, 2), 'utf8')

    const { loadState } = await import('../server/state-store.ts')
    const loaded = await loadState()
    const loadedCards = loaded.columns[0]!.cards

    assert.deepEqual(loadedCards[malformedCard!.id]!.queuedSends, [{
      id: 'valid-request',
      prompt: 'keep the prompt',
      attachments: [],
    }])
    assert.deepEqual(loadedCards[legacyCard.id]!.queuedSends, [])
  })

  it('loadState restores and normalizes persisted wake timer batches', async () => {
    const state = createDefaultState('D:/wake-timer-normalization')
    const card = getFirstCard(state)
    assert.ok(card)

    const rawState = structuredClone(state) as unknown as Record<string, unknown>
    const rawColumns = rawState.columns as Array<Record<string, unknown>>
    const rawCards = rawColumns[0]?.cards as Record<string, Record<string, unknown>>
    const rawCard = rawCards[card.id]!
    rawCard.wakeTimerActive = true
    rawCard.wakeTimerMode = 'duration'
    rawCard.wakeTimerDurationMinutes = 99999
    rawCard.wakeTimerArmedAt = '2026-07-25T00:00:00.000Z'
    rawCard.wakeTimerWakeAt = '2026-07-25T00:30:00.000Z'
    rawCard.wakeTimerPendingTargetIds = ['agent-1', '', 'agent-1', 'agent-2']
    rawCard.wakeTimerTargetCardIds = ['agent-2', '', 'agent-2', 'agent-3']
    rawCard.wakeTimerQueuedSends = [
      { id: '', prompt: 'drop missing id', attachments: [] },
      { id: 'wake-1', prompt: 'restore me', attachments: [] },
    ]
    await writeFile(path.join(tmpDir, 'state.json'), JSON.stringify(rawState, null, 2), 'utf8')

    const { loadState } = await import('../server/state-store.ts')
    const loaded = await loadState()
    const restored = loaded.columns[0]?.cards[card.id]

    assert.equal(restored?.wakeTimerActive, true)
    assert.equal(restored?.wakeTimerMode, 'duration')
    assert.equal(restored?.wakeTimerDurationMinutes, 10080)
    assert.equal(restored?.wakeTimerArmedAt, '2026-07-25T00:00:00.000Z')
    assert.equal(restored?.wakeTimerWakeAt, '2026-07-25T00:30:00.000Z')
    assert.deepEqual(restored?.wakeTimerPendingTargetIds, ['agent-1', 'agent-2'])
    assert.deepEqual(restored?.wakeTimerTargetCardIds, ['agent-2', 'agent-3'])
    assert.deepEqual(restored?.wakeTimerQueuedSends, [
      { id: 'wake-1', prompt: 'restore me', attachments: [] },
    ])
  })

  it('keeps the stable wake completion receipt across a restart', async () => {
    const state = createDefaultState(process.cwd())
    const card = getFirstCard(state)
    assert.ok(card)
    card.messages = [{ id: 'reply', role: 'assistant', content: 'Done', createdAt: new Date().toISOString() }]
    card.wakeTimerCompleted = true
    await writeFile(path.join(tmpDir, 'state.json'), JSON.stringify(state), 'utf8')
    const { loadState } = await import('../server/state-store.ts')
    assert.equal((await loadState()).columns[0]?.cards[card.id]?.wakeTimerCompleted, true)
  })

  // 2026-09-20：normalizePersistedCard 是手抄白名单，没列到的字段落盘即丢。
  // spawnedByAgent 决定 tab 上显示机器人还是 provider 图标，漏掉它等于重启后
  // 「哪些 tab 是 agent 替我开的」这一信息永久消失。
  it('loadState keeps the agent-spawned marker so the bot tab icon survives a restart', async () => {
    const state = createDefaultState('D:/spawned-by-agent')
    const card = getFirstCard(state)
    assert.ok(card)

    const rawState = structuredClone(state) as unknown as Record<string, unknown>
    const rawColumns = rawState.columns as Array<Record<string, unknown>>
    const rawCards = rawColumns[0]?.cards as Record<string, Record<string, unknown>>
    rawCards[card.id]!.spawnedByAgent = true
    await writeFile(path.join(tmpDir, 'state.json'), JSON.stringify(rawState, null, 2), 'utf8')

    const { loadState } = await import('../server/state-store.ts')
    const loaded = await loadState()
    assert.equal(loaded.columns[0]?.cards[card.id]?.spawnedByAgent, true)
  })
  // 2026-12-01：对方经派发链接开的会话靠这个标记和主机自己的区分开（tab 标识 + 关闭前确认）。
  // 白名单漏掉它，重启后就又分不清了。
  it('loadState keeps the remote-dispatch marker so those tabs stay distinguishable after a restart', async () => {
    const state = createDefaultState('D:/remote-dispatched')
    const card = getFirstCard(state)
    assert.ok(card)

    const rawState = structuredClone(state) as unknown as Record<string, unknown>
    const rawColumns = rawState.columns as Array<Record<string, unknown>>
    const rawCards = rawColumns[0]?.cards as Record<string, Record<string, unknown>>
    rawCards[card.id]!.remoteDispatched = true
    await writeFile(path.join(tmpDir, 'state.json'), JSON.stringify(rawState, null, 2), 'utf8')

    const { loadState } = await import('../server/state-store.ts')
    const loaded = await loadState()
    assert.equal(loaded.columns[0]?.cards[card.id]?.remoteDispatched, true)
  })
  it('loadState keeps reply overrides independent of the global setting', async () => {
    const { loadState } = await import('../server/state-store.ts')
    for (const enabled of [true, false, undefined]) {
      const state = createDefaultState(process.cwd())
      const card = getFirstCard(state)!
      state.settings.replySuggestions = !enabled
      card.replySuggestions = enabled
      await writeFile(path.join(tmpDir, 'state.json'), JSON.stringify(state), 'utf8')
      const loaded = await loadState()
      assert.equal(loaded.settings.replySuggestions, !enabled)
      assert.equal(loaded.columns[0]?.cards[card.id]?.replySuggestions, enabled)
    }
  })
  it('loadState preserves session Fast overrides independently of the global mode', async () => {
    const { loadState } = await import('../server/state-store.ts')
    for (const override of [false, true, undefined]) {
      const state = createDefaultState(process.cwd())
      state.settings.codexFastMode = !override
      const card = getFirstCard(state)
      assert.ok(card)
      card.codexFastMode = override
      await writeFile(path.join(tmpDir, 'state.json'), JSON.stringify(state), 'utf8')
      const loaded = await loadState()
      assert.equal(loaded.columns[0]?.cards[card.id]?.codexFastMode, override)
    }
  })
  // 2026-12-04：tab 右键「固定」后只显示图标、没有关闭按钮。白名单漏掉它，重启即取消固定。
  it('loadState keeps the pinned-tab marker', async () => {
    const state = createDefaultState('D:/pinned-tab')
    const card = getFirstCard(state)
    assert.ok(card)

    const rawState = structuredClone(state) as unknown as Record<string, unknown>
    const rawColumns = rawState.columns as Array<Record<string, unknown>>
    const rawCards = rawColumns[0]?.cards as Record<string, Record<string, unknown>>
    rawCards[card.id]!.tabPinned = true
    await writeFile(path.join(tmpDir, 'state.json'), JSON.stringify(rawState, null, 2), 'utf8')

    const { loadState } = await import('../server/state-store.ts')
    const loaded = await loadState()
    assert.equal(loaded.columns[0]?.cards[card.id]?.tabPinned, true)
  })
  // 便签、Git、文件这些非会话 tab 也能固定，重启后同样要保留。
  it('loadState keeps the pinned-tab marker on non-chat tool tabs', async () => {
    const { GIT_TOOL_MODEL, STICKYNOTE_TOOL_MODEL, FILETREE_TOOL_MODEL } = await import('../shared/models.ts')
    const state = createDefaultState('D:/pinned-tool-tabs')
    const column = state.columns[0]!
    const pane = getFirstPane(column.layout)!
    const tools = [GIT_TOOL_MODEL, STICKYNOTE_TOOL_MODEL, FILETREE_TOOL_MODEL].map((model) =>
      createCard('tool', undefined, 'codex', model),
    )
    for (const tool of tools) {
      column.cards[tool.id] = tool
      pane.tabs.push(tool.id)
    }

    const rawState = structuredClone(state) as unknown as Record<string, unknown>
    const rawColumns = rawState.columns as Array<Record<string, unknown>>
    const rawCards = rawColumns[0]?.cards as Record<string, Record<string, unknown>>
    for (const tool of tools) rawCards[tool.id]!.tabPinned = true
    await writeFile(path.join(tmpDir, 'state.json'), JSON.stringify(rawState, null, 2), 'utf8')

    const { loadState } = await import('../server/state-store.ts')
    const loaded = await loadState()
    for (const tool of tools) {
      assert.equal(loaded.columns[0]?.cards[tool.id]?.model, tool.model)
      assert.equal(loaded.columns[0]?.cards[tool.id]?.tabPinned, true)
    }
  })
  // 2026-12-05：工具卡默认固定，用户显式「取消固定」存的是 false。剥成 undefined
  // 重启就又被固定回去。
  it('loadState keeps an explicit unpin (false) and custom tool tab title on tool tabs', async () => {
    const { GIT_TOOL_MODEL } = await import('../shared/models.ts')
    const state = createDefaultState('D:/unpinned-tool-tab')
    const column = state.columns[0]!
    const pane = getFirstPane(column.layout)!
    const tool = createCard('tool', undefined, 'codex', GIT_TOOL_MODEL)
    column.cards[tool.id] = { ...tool, tabPinned: false, toolTabTitle: '发布分支' }
    pane.tabs.push(tool.id)
    await writeFile(path.join(tmpDir, 'state.json'), JSON.stringify(state, null, 2), 'utf8')

    const { loadState, saveState, loadStateForRenderer } = await import('../server/state-store.ts')
    const loaded = await loadState()
    assert.equal(loaded.columns[0]?.cards[tool.id]?.tabPinned, false)
    assert.equal(loaded.columns[0]?.cards[tool.id]?.toolTabTitle, '发布分支')
    await saveState(loaded)
    const restored = (await loadStateForRenderer()).state.columns[0]?.cards[tool.id]
    assert.equal(restored?.toolTabTitle, '发布分支')
    assert.equal(restored?.title, 'tool')
  })
  // 2026-11-11：Claude CLI 2.1.322 起 ultracode 是与档位正交的会话勾选项，卡片上
  // 存独立布尔。normalizePersistedCard 是手抄白名单，漏掉它重启即丢勾选。
  it('loadState keeps the per-card ultracode toggle', async () => {
    const state = createDefaultState('D:/ultracode-toggle')
    const card = getFirstCard(state)
    assert.ok(card)

    const rawState = structuredClone(state) as unknown as Record<string, unknown>
    const rawColumns = rawState.columns as Array<Record<string, unknown>>
    const rawCards = rawColumns[0]?.cards as Record<string, Record<string, unknown>>
    rawCards[card.id]!.ultracode = true
    await writeFile(path.join(tmpDir, 'state.json'), JSON.stringify(rawState, null, 2), 'utf8')

    const { loadState } = await import('../server/state-store.ts')
    const loaded = await loadState()
    assert.equal(loaded.columns[0]?.cards[card.id]?.ultracode, true)
  })
  // 2026-12-24：Codex persistent 改成长驻勾选项 persistentMode。卡片字段同样走手抄
  // 白名单，漏掉即重启后勾选消失。
  it('loadState keeps the per-card persistentMode toggle', async () => {
    const state = createDefaultState('D:/persistent-mode-toggle')
    const card = getFirstCard(state)
    assert.ok(card)

    const rawState = structuredClone(state) as unknown as Record<string, unknown>
    const rawColumns = rawState.columns as Array<Record<string, unknown>>
    const rawCards = rawColumns[0]?.cards as Record<string, Record<string, unknown>>
    rawCards[card.id]!.persistentMode = true
    await writeFile(path.join(tmpDir, 'state.json'), JSON.stringify(rawState, null, 2), 'utf8')

    const { loadState } = await import('../server/state-store.ts')
    const loaded = await loadState()
    assert.equal(loaded.columns[0]?.cards[card.id]?.persistentMode, true)
  })
  it('loadState returns defaults when file is missing', async () => {
    const { loadState } = await import('../server/state-store.ts')
    const loaded = await loadState()
    assert.equal(loaded.version, 1)
    assert.ok(loaded.columns.length > 0)
  })

  it('loadState recovers from corrupted JSON', async () => {
    const stateFile = path.join(tmpDir, 'state.json')
    await writeFile(stateFile, '{ broken json!!!', 'utf8')

    const { loadState } = await import('../server/state-store.ts')
    const loaded = await loadState()
    assert.equal(loaded.version, 1, 'should fall back to defaults')
  })

  it('loadState reuses the in-process snapshot after a successful load when the file later becomes unreadable', async () => {
    const { saveState, loadState } = await import('../server/state-store.ts')
    const state = createDefaultState('')
    state.columns[0].title = 'Cached workspace'

    await saveState(state)

    const initial = await loadState()
    assert.equal(initial.columns[0].title, 'Cached workspace')

    await writeFile(path.join(tmpDir, 'state.json'), '{ broken after cache warmup', 'utf8')

    const loaded = await loadState()
    assert.equal(
      loaded.columns[0].title,
      'Cached workspace',
      'hot-path reads should prefer the last good in-process snapshot over a transient unreadable file',
    )
  })

  it('loadState refreshes from disk when the on-disk state changes after cache warmup', async () => {
    const { saveState, loadState } = await import('../server/state-store.ts')
    const initial = createDefaultState('')
    initial.columns[0].title = 'Before external edit'
    await saveState(initial)

    const warmed = await loadState()
    assert.equal(warmed.columns[0].title, 'Before external edit')

    const nextState = createDefaultState('')
    nextState.columns[0].title = 'After external edit'
    await writeFile(path.join(tmpDir, 'state.json'), JSON.stringify(nextState, null, 2), 'utf8')

    const loaded = await loadState()
    assert.equal(loaded.columns[0].title, 'After external edit')
  })

  it('resets board columns when it encounters legacy array-backed cards', async () => {
    const stateFile = path.join(tmpDir, 'state.json')
    const baseState = createDefaultState('D:/legacy')
    const legacyState = structuredClone(baseState) as Record<string, unknown>
    const legacySettings = legacyState.settings as Record<string, unknown>
    const legacyColumns = legacyState.columns as Array<Record<string, unknown>>

    legacySettings.language = 'en'
    legacySettings.theme = 'light'
    legacyColumns[0] = {
      ...legacyColumns[0],
      title: 'Legacy workspace',
      cards: Object.values(baseState.columns[0].cards),
    }
    delete legacyColumns[0].layout

    await writeFile(stateFile, JSON.stringify(legacyState, null, 2), 'utf8')

    const { loadState } = await import('../server/state-store.ts')
    const loaded = await loadState()
    const firstColumn = loaded.columns[0]
    const firstPane = getFirstPane(firstColumn.layout)

    assert.equal(loaded.settings.theme, 'light', 'non-board settings should still survive the reset')
    assert.notEqual(firstColumn.title, 'Legacy workspace', 'legacy board content should be reset instead of half-migrated')
    assert.ok(firstPane.tabs.length > 0, 'reset board should still provide a usable starter tab')
    assert.ok(
      firstPane.tabs.every((tabId) => firstColumn.cards[tabId]?.id === tabId),
      'restored pane tabs should map directly to persisted card ids',
    )
  })

  it('loadState fills stickyNoteArchive for legacy state files and keeps existing entries', async () => {
    const stateFile = path.join(tmpDir, 'state.json')
    const legacyState = JSON.parse(JSON.stringify(createDefaultState('D:/legacy-archive'))) as Record<string, unknown>
    delete legacyState.stickyNoteArchive
    await writeFile(stateFile, JSON.stringify(legacyState), 'utf8')

    const { loadState, saveState } = await import('../server/state-store.ts')
    const loaded = await loadState()
    assert.deepEqual(loaded.stickyNoteArchive, {}, 'legacy state should hydrate with an empty archive')

    const withArchive = {
      ...loaded,
      stickyNoteArchive: {
        'D:/legacy-archive': {
          content: '记住我',
          updatedAt: '2026-04-04T12:00:00.000Z',
          viewState: { scrollTop: 96, selectionStart: 2, selectionEnd: 3 },
        },
      },
    }
    await saveState(withArchive)
    const reloaded = await loadState()
    assert.equal(
      reloaded.stickyNoteArchive['D:/legacy-archive']?.content,
      '记住我',
      'saved archive entries should survive a save/load round trip',
    )
    assert.deepEqual(
      reloaded.stickyNoteArchive['D:/legacy-archive']?.viewState,
      { scrollTop: 96, selectionStart: 2, selectionEnd: 3 },
      'saved sticky note position should survive a save/load round trip',
    )
  })

  it('normalizes legacy sticky note cards to a stable note id and card-local view state', async () => {
    const state = createDefaultState('D:/sticky-note-migration')
    const card = getFirstCard(state)
    assert.ok(card)
    const raw = structuredClone(state) as unknown as Record<string, unknown>
    const columns = raw.columns as Array<Record<string, unknown>>
    const cards = columns[0]?.cards as Record<string, Record<string, unknown>>
    const rawCard = cards[card.id]!
    rawCard.model = STICKYNOTE_TOOL_MODEL
    rawCard.stickyNote = 'legacy local note'
    delete rawCard.stickyNoteId
    rawCard.stickyNoteViewState = {
      scrollTop: -10,
      selectionStart: 4.9,
      selectionEnd: 8.2,
    }
    await writeFile(path.join(tmpDir, 'state.json'), JSON.stringify(raw, null, 2), 'utf8')

    const { loadState } = await import('../server/state-store.ts')
    const loaded = await loadState()
    const restored = loaded.columns[0]?.cards[card.id]

    assert.equal(restored?.stickyNoteId, card.id)
    assert.deepEqual(restored?.stickyNoteViewState, {
      scrollTop: 0,
      selectionStart: 4,
      selectionEnd: 8,
    })
  })

  it('loadState strips archived brainstorm cards from persisted panes', async () => {
    const stateFile = path.join(tmpDir, 'state.json')
    const state = createDefaultState('D:/brainstorm-archive')
    const firstColumn = state.columns[0]
    const firstPane = getFirstPane(firstColumn.layout)
    const brainstormCard = createCard('Brainstorm', 440, 'codex', BRAINSTORM_TOOL_MODEL, undefined, 'en')

    firstColumn.cards[brainstormCard.id] = brainstormCard
    firstColumn.layout = {
      ...firstPane,
      tabs: [...firstPane.tabs, brainstormCard.id],
      activeTabId: brainstormCard.id,
    }

    await writeFile(stateFile, JSON.stringify(state, null, 2), 'utf8')

    const { loadState } = await import('../server/state-store.ts')
    const loaded = await loadState()
    const restoredFirstColumn = loaded.columns[0]
    const restoredFirstPane = getFirstPane(restoredFirstColumn.layout)

    assert.ok(
      Object.values(restoredFirstColumn.cards).every((card) => card.model !== BRAINSTORM_TOOL_MODEL),
      'archived brainstorm cards should not be restored into the live board',
    )
    assert.equal(
      restoredFirstPane.tabs.includes(brainstormCard.id),
      false,
      'archived brainstorm tabs should be removed from the restored layout',
    )
  })

  it('loadState demotes legacy Dream cards into normal Codex chats', async () => {
    const stateFile = path.join(tmpDir, 'state.json')
    const state = createDefaultState('D:/legacy-dream')
    const firstColumn = state.columns[0]
    const firstPane = getFirstPane(firstColumn.layout)
    const legacyDreamCardId = firstPane.tabs[0]!
    const persistedState = structuredClone(state) as Record<string, unknown>
    const persistedColumns = persistedState.columns as Array<Record<string, unknown>>
    const persistedCards = persistedColumns[0]?.cards as Record<string, Record<string, unknown>>
    const persistedLegacyDreamCard = persistedCards[legacyDreamCardId]

    assert.ok(persistedLegacyDreamCard, 'expected the starter card to exist before injecting legacy Dream data')

    persistedLegacyDreamCard.title = 'Dream'
    persistedLegacyDreamCard.model = '__dream_tool__'
    persistedLegacyDreamCard.dream = {
      prompt: 'Reflect on the repo while idle.',
      enabled: true,
      idleMinutes: 12,
      lastDreamAt: '2026-04-11T09:40:00.000Z',
      entries: [],
    }

    await writeFile(stateFile, JSON.stringify(persistedState, null, 2), 'utf8')

    const { loadState } = await import('../server/state-store.ts')
    const loaded = await loadState()
    const restoredCard = loaded.columns[0]?.cards[legacyDreamCardId]

    assert.equal(restoredCard?.model, DEFAULT_CODEX_MODEL)
    assert.equal((restoredCard as { dream?: unknown } | undefined)?.dream, undefined)
  })

  it('loadState demotes persisted SPEC cards into normal Codex chats', async () => {
    const stateFile = path.join(tmpDir, 'state.json')
    const state = createDefaultState('D:/legacy-spec')
    const firstColumn = state.columns[0]
    const firstPane = getFirstPane(firstColumn.layout)
    const specCardId = firstPane.tabs[0]!
    const persistedState = structuredClone(state) as Record<string, unknown>
    const persistedColumns = persistedState.columns as Array<Record<string, unknown>>
    const persistedCards = persistedColumns[0]?.cards as Record<string, Record<string, unknown>>
    const persistedSpecCard = persistedCards[specCardId]

    assert.ok(persistedSpecCard, 'expected the starter card to exist before injecting legacy SPEC data')

    persistedSpecCard.title = 'SPEC'
    persistedSpecCard.model = '__spec_tool__'

    await writeFile(stateFile, JSON.stringify(persistedState, null, 2), 'utf8')

    const { loadState } = await import('../server/state-store.ts')
    const loaded = await loadState()
    const restoredCard = loaded.columns[0]?.cards[specCardId]

    assert.equal(restoredCard?.model, DEFAULT_CODEX_MODEL)
  })

  it('loadState migrates untouched empty chats to the configured provider model', async () => {
    const stateFile = path.join(tmpDir, 'state.json')
    const state = createDefaultState('D:/remembered-model')
    state.settings.requestModels.claude = 'claude-sonnet-4-6'

    const reviewColumn = state.columns[1]
    const reviewPane = getFirstPane(reviewColumn.layout)
    const untouchedCardId = reviewPane.tabs[1]!
    const pinnedCardId = reviewPane.tabs[0]!

    reviewColumn.cards[pinnedCardId]!.title = 'Pinned Opus Chat'
    reviewColumn.cards[pinnedCardId]!.messages = [
      {
        id: 'msg-keep-opus',
        role: 'assistant',
        content: 'Keep using Opus for this thread.',
        createdAt: new Date().toISOString(),
      },
    ]

    reviewColumn.cards[untouchedCardId]!.title = ''
    reviewColumn.cards[untouchedCardId]!.messages = []

    await writeFile(stateFile, JSON.stringify(state, null, 2), 'utf8')

    const { loadState } = await import('../server/state-store.ts')
    const loaded = await loadState()
    const loadedReviewColumn = loaded.columns[1]

    assert.equal(loadedReviewColumn.model, 'claude-sonnet-4-6')
    assert.equal(loadedReviewColumn.cards[untouchedCardId]?.model, 'claude-sonnet-4-6')
    assert.equal(loadedReviewColumn.cards[pinnedCardId]?.model, DEFAULT_CLAUDE_MODEL)
  })

  it('skips explicitly hidden models when seeding untouched starter chats on startup', async () => {
    const state = createDefaultState('D:/hidden-starter')
    state.settings.lastModel = { provider: 'claude', model: 'claude-sonnet-5-5' }
    state.settings.modelPickerVisibility = { 'claude:claude-sonnet-5-5': false }
    const column = state.columns[1]!
    const card = getFirstCard(state, 1)!
    column.model = DEFAULT_CLAUDE_MODEL
    Object.assign(card, { model: DEFAULT_CLAUDE_MODEL, title: '', messages: [] })
    await writeFile(path.join(tmpDir, 'state.json'), JSON.stringify(state), 'utf8')
    const { loadState } = await import('../server/state-store.ts')
    const loaded = await loadState()
    assert.equal(getFirstCard(loaded, 1)?.model, DEFAULT_CLAUDE_MODEL)
    assert.equal(loaded.columns[1]?.model, DEFAULT_CLAUDE_MODEL)
  })

  it('loadState prefers lastModel over provider defaults for untouched starter chats on startup', async () => {
    const stateFile = path.join(tmpDir, 'state.json')
    const state = createDefaultState('D:/remembered-last-model')
    state.settings.requestModels.claude = 'claude-opus-4-7'
    state.settings.lastModel = { provider: 'claude', model: 'claude-sonnet-4-6' }

    const reviewColumn = state.columns[1]
    const reviewPane = getFirstPane(reviewColumn.layout)
    const untouchedCardId = reviewPane.tabs[1]!
    const pinnedCardId = reviewPane.tabs[0]!

    reviewColumn.cards[pinnedCardId]!.title = 'Keep using Opus here'
    reviewColumn.cards[pinnedCardId]!.messages = [
      {
        id: 'msg-keep-opus',
        role: 'assistant',
        content: 'This thread should keep its existing model.',
        createdAt: new Date().toISOString(),
      },
    ]
    reviewColumn.cards[pinnedCardId]!.model = 'claude-opus-4-7'
    reviewColumn.cards[untouchedCardId]!.title = ''
    reviewColumn.cards[untouchedCardId]!.messages = []
    reviewColumn.cards[untouchedCardId]!.model = 'claude-opus-4-7'
    reviewColumn.model = 'claude-opus-4-7'

    await writeFile(stateFile, JSON.stringify(state, null, 2), 'utf8')

    const { loadState } = await import('../server/state-store.ts')
    const loaded = await loadState()
    const loadedReviewColumn = loaded.columns[1]

    assert.equal(loadedReviewColumn.model, 'claude-sonnet-4-6')
    assert.equal(loadedReviewColumn.cards[untouchedCardId]?.model, 'claude-sonnet-4-6')
    assert.equal(loadedReviewColumn.cards[pinnedCardId]?.model, 'claude-opus-4-7')
  })

  it('loadState preserves persisted session ids for idle chats with historical image attachments', async () => {
    const stateFile = path.join(tmpDir, 'state.json')
    const state = createDefaultState('D:/image-session-replay')
    const firstCard = getFirstCard(state)
    assert.ok(firstCard, 'expected a default card to exist in the first column')

    firstCard.sessionId = 'resume-image-session'
    firstCard.sessionModel = firstCard.model
    firstCard.providerSessions = {
      codex: 'resume-image-session',
      claude: 'resume-image-session-claude',
    }
    firstCard.messages = [
      {
        id: 'msg-user-image',
        role: 'user',
        content: 'Compare this attached sketch with the current UI.',
        createdAt: new Date('2026-04-11T07:00:00.000Z').toISOString(),
        meta: attachImagesToMessageMeta([
          {
            id: 'image-1',
            fileName: 'sketch.png',
            mimeType: 'image/png',
            sizeBytes: 1024,
          },
        ]),
      },
      {
        id: 'msg-assistant-image',
        role: 'assistant',
        content: 'The attached sketch has a tighter header.',
        createdAt: new Date('2026-04-11T07:00:01.000Z').toISOString(),
      },
    ]

    await writeFile(stateFile, JSON.stringify(state, null, 2), 'utf8')

    const { loadState } = await import('../server/state-store.ts')
    const loaded = await loadState()
    const loadedFirstCard = getFirstCard(loaded)

    assert.equal(
      loadedFirstCard?.sessionId,
      'resume-image-session',
      'image-bearing chats should keep their CLI session id so restart resumes natively instead of re-stat-ing historical attachments',
    )
    assert.equal(
      loadedFirstCard?.sessionModel,
      firstCard.model,
      'the recorded session model gates resume and must survive restart for image-bearing chats',
    )
    assert.deepEqual(
      loadedFirstCard?.providerSessions,
      {
        codex: 'resume-image-session',
        claude: 'resume-image-session-claude',
      },
      'provider-specific resume sessions should also be preserved for image-bearing chats',
    )
    assert.equal(
      loadedFirstCard?.messages[0]?.meta?.imageAttachments,
      firstCard.messages[0]?.meta?.imageAttachments,
      'resumable chats should keep their persisted image attachment metadata',
    )
  })

  it('loadState preserves session ids for idle codex chats with historical image attachments', async () => {
    const stateFile = path.join(tmpDir, 'state.json')
    const state = createDefaultState('D:/image-session-replay-codex')
    const card = getFirstCard(state, 1)
    assert.ok(card, 'expected a default card to exist in the second column')

    card.provider = 'codex'
    card.model = DEFAULT_CODEX_MODEL
    card.sessionId = 'resume-image-session-codex'
    card.sessionModel = DEFAULT_CODEX_MODEL
    card.providerSessions = {
      codex: 'resume-image-session-codex',
    }
    card.messages = [
      {
        id: 'msg-user-image-codex',
        role: 'user',
        content: 'Look at this attached screenshot.',
        createdAt: new Date('2026-04-11T07:05:00.000Z').toISOString(),
        meta: attachImagesToMessageMeta([
          {
            id: 'image-codex-1',
            fileName: 'screenshot.png',
            mimeType: 'image/png',
            sizeBytes: 4096,
          },
        ]),
      },
    ]

    await writeFile(stateFile, JSON.stringify(state, null, 2), 'utf8')

    const { loadState } = await import('../server/state-store.ts')
    const loaded = await loadState()
    const loadedCard = getFirstCard(loaded, 1)

    assert.equal(
      loadedCard?.sessionId,
      'resume-image-session-codex',
      'codex image-bearing chats should keep their session id so restart resumes natively',
    )
    assert.deepEqual(
      loadedCard?.providerSessions,
      { codex: 'resume-image-session-codex' },
      'codex provider-specific resume sessions should also be preserved for image-bearing chats',
    )
  })

  it('loadState preserves the recorded session model for ordinary resumable chats', async () => {
    const stateFile = path.join(tmpDir, 'state.json')
    const state = createDefaultState('D:/session-model')
    const card = getFirstCard(state, 1)
    assert.ok(card)
    card.sessionId = 'claude-session-opus-47'
    card.sessionModel = 'claude-opus-4-7'
    card.model = 'claude-opus-4-7'
    card.messages = [
      {
        id: 'assistant-with-model-session',
        role: 'assistant',
        content: '我是 Claude Opus 4.7。',
        createdAt: new Date().toISOString(),
      },
    ]

    await writeFile(stateFile, JSON.stringify(state, null, 2), 'utf8')

    const { loadState } = await import('../server/state-store.ts')
    const loaded = await loadState()
    const loadedCard = getFirstCard(loaded, 1)

    assert.equal(loadedCard?.sessionId, 'claude-session-opus-47')
    assert.equal(loadedCard?.sessionModel, 'claude-opus-4-7')
  })

  it('loadState preserves valid context-transfer anchors and drops malformed ones', async () => {
    const stateFile = path.join(tmpDir, 'state.json')
    const state = createDefaultState('D:/context-transfer-normalization')
    const validCard = getFirstCard(state, 0)
    const malformedCard = getFirstCard(state, 1)
    assert.ok(validCard)
    assert.ok(malformedCard)

    validCard.contextTransfer = {
      sourceProvider: 'claude',
      sourceModel: 'claude-fable-5',
      sourceSessionId: 'fable-session-anchor',
    }
    ;(malformedCard as unknown as Record<string, unknown>).contextTransfer = {
      sourceProvider: 'unknown-provider',
      sourceModel: '',
      sourceSessionId: 123,
    }

    await writeFile(stateFile, JSON.stringify(state, null, 2), 'utf8')

    const { loadState } = await import('../server/state-store.ts')
    const loaded = await loadState()

    assert.deepEqual(getFirstCard(loaded, 0)?.contextTransfer, validCard.contextTransfer)
    assert.equal(getFirstCard(loaded, 1)?.contextTransfer, undefined)
  })

  it('round trips quick message names and selection on disk', async () => {
    const state = createDefaultState('D:/messages')
    state.settings.reflectionRules = [
      { id: 'a', modelMatch: 'gpt', prompt: 'review', name: 'Review' },
      { id: 'b', modelMatch: 'gpt', prompt: 'sum', name: 'Summary' },
    ]
    state.settings.autoReflectionId = 'b'
    const { saveState, loadState } = await import('../server/state-store.ts')
    await saveState(state)
    const loaded = await loadState()
    assert.deepEqual(loaded.settings.reflectionRules, state.settings.reflectionRules)
    assert.equal(loaded.settings.autoReflectionId, 'b')
  })

  it('loadState keeps recoverable streaming session ids even when the chat includes image attachments', async () => {
    const stateFile = path.join(tmpDir, 'state.json')
    const state = createDefaultState('D:/image-session-stream')
    const firstCard = getFirstCard(state)
    assert.ok(firstCard, 'expected a default card to exist in the first column')

    firstCard.status = 'streaming'
    firstCard.streamId = 'stream-image-session'
    firstCard.reflectionModel = firstCard.model
    firstCard.sessionId = 'resume-image-session'
    firstCard.messages = [
      {
        id: 'msg-user-image',
        role: 'user',
        content: 'Inspect this attached sketch while the reply streams.',
        createdAt: new Date('2026-04-11T07:10:00.000Z').toISOString(),
        meta: attachImagesToMessageMeta([
          {
            id: 'image-2',
            fileName: 'wireframe.png',
            mimeType: 'image/png',
            sizeBytes: 2048,
          },
        ]),
      },
    ]

    await writeFile(stateFile, JSON.stringify(state, null, 2), 'utf8')

    const { loadState } = await import('../server/state-store.ts')
    const loaded = await loadState()
    const loadedFirstCard = getFirstCard(loaded)

    assert.equal(
      loadedFirstCard?.sessionId,
      'resume-image-session',
      'recoverable in-flight streams should keep their session id for interrupted-session recovery',
    )
    assert.equal(loadedFirstCard?.streamId, 'stream-image-session')
    assert.equal(loadedFirstCard?.reflectionModel, firstCard.model)
    assert.equal(loadedFirstCard?.status, 'streaming')
  })

  it('loadState demotes persisted PM cards into normal chats and clears PM ownership links', async () => {
    const stateFile = path.join(tmpDir, 'state.json')
    const state = createDefaultState('D:/pm-removal')
    const firstColumn = state.columns[0]
    const firstPane = getFirstPane(firstColumn.layout)
    const originalChatId = firstPane.tabs[0]!
    const pmCard = createCard('PM', 560, 'codex', PM_TOOL_MODEL, undefined, 'en')
    const taskCard = createCard('Task', 560, 'codex', 'gpt-5.5', undefined, 'en')

    pmCard.id = 'pm-card'
    pmCard.pmTaskCardId = 'task-card'
    pmCard.messages = [
      {
        id: 'pm-user-1',
        role: 'user',
        content: 'Track this task for me.',
        createdAt: new Date('2026-04-11T08:00:00.000Z').toISOString(),
      },
    ]
    taskCard.id = 'task-card'
    taskCard.pmOwnerCardId = 'pm-card'

    firstColumn.cards[pmCard.id] = pmCard
    firstColumn.cards[taskCard.id] = taskCard
    firstColumn.layout = createPane([originalChatId, pmCard.id, taskCard.id], pmCard.id, firstPane.id)

    await writeFile(stateFile, JSON.stringify(state, null, 2), 'utf8')

    const { loadState } = await import('../server/state-store.ts')
    const loaded = await loadState()
    const loadedFirstColumn = loaded.columns[0]
    const loadedPmCard = loadedFirstColumn.cards['pm-card']
    const loadedTaskCard = loadedFirstColumn.cards['task-card']

    assert.ok(loadedPmCard, 'expected the persisted PM card to stay visible as a normal chat')
    assert.equal(loadedPmCard?.model, DEFAULT_CODEX_MODEL)
    assert.equal(loadedPmCard?.pmTaskCardId, '')
    assert.equal(loadedTaskCard?.pmOwnerCardId, '')
  })

  it('loadState compacts oversized persisted command output metadata for release safety', async () => {
    const stateFile = path.join(tmpDir, 'state.json')
    const state = createDefaultState('D:/release-white-screen')
    const firstCard = getFirstCard(state)
    assert.ok(firstCard, 'expected a default card to exist in the first column')

    const hugeOutput = `${'A'.repeat(120_000)}${'Z'.repeat(120_000)}`
    firstCard.messages = [
      {
        id: 'assistant-command',
        role: 'assistant',
        content: '',
        createdAt: new Date('2026-04-11T05:00:00.000Z').toISOString(),
        meta: {
          provider: 'codex',
          kind: 'command',
          itemId: 'item-command',
          structuredData: JSON.stringify({
            type: 'activity',
            itemId: 'item-command',
            kind: 'command',
            status: 'completed',
            command: 'pnpm test',
            output: hugeOutput,
            exitCode: 0,
          }),
        },
      },
    ]

    const originalContent = JSON.stringify(state, null, 2)
    await writeFile(stateFile, originalContent, 'utf8')

    const { loadState } = await import('../server/state-store.ts')
    const loaded = await loadState()
    const loadedFirstCard = getFirstCard(loaded)
    assert.ok(loadedFirstCard, 'expected the saved card to load back')

    const structuredData = loadedFirstCard.messages[0]?.meta?.structuredData
    assert.ok(structuredData, 'expected structured command metadata to survive load')

    const payload = JSON.parse(structuredData) as {
      command: string
      exitCode: number | null
      output: string
      status: string
    }

    assert.equal(payload.command, 'pnpm test')
    assert.equal(payload.exitCode, 0)
    assert.equal(payload.status, 'completed')
    assert.match(payload.output, /Output truncated in saved state/i)
    assert.ok(payload.output.startsWith('AAAA'), 'the compacted output should preserve the head')
    assert.ok(payload.output.endsWith('ZZZZ'), 'the compacted output should preserve the tail')
    assert.ok(payload.output.length < hugeOutput.length, 'the compacted output should be smaller than the original')

    const compactedContent = await readFile(stateFile, 'utf8')
    assert.ok(
      Buffer.byteLength(compactedContent, 'utf8') < Buffer.byteLength(originalContent, 'utf8'),
      'loading should rewrite the persisted state with compacted command output metadata',
    )
  })

  it('loadState compacts oversized session history command output metadata for release safety', async () => {
    const stateFile = path.join(tmpDir, 'state.json')
    const state = createDefaultState('D:/release-white-screen')
    const hugeOutput = `${'A'.repeat(120_000)}${'Z'.repeat(120_000)}`

    state.sessionHistory = [
      {
        id: 'history-command',
        title: 'Archived release debug session',
        sessionId: 'session-command',
        provider: 'codex',
        model: 'gpt-5.5',
        workspacePath: 'D:/release-white-screen',
        archivedAt: new Date('2026-04-11T05:10:00.000Z').toISOString(),
        messages: [
          {
            id: 'assistant-command',
            role: 'assistant',
            content: '',
            createdAt: new Date('2026-04-11T05:09:00.000Z').toISOString(),
            meta: {
              provider: 'codex',
              kind: 'command',
              itemId: 'item-command',
              structuredData: JSON.stringify({
                type: 'activity',
                itemId: 'item-command',
                kind: 'command',
                status: 'completed',
                command: 'pnpm test',
                output: hugeOutput,
                exitCode: 0,
              }),
            },
          },
        ],
      },
    ]

    const originalContent = JSON.stringify(state, null, 2)
    await writeFile(stateFile, originalContent, 'utf8')

    const { loadState, loadSessionHistoryEntry } = await import('../server/state-store.ts')
    const loaded = await loadState()
    assert.equal(
      loaded.sessionHistory[0]?.messages[0]?.meta,
      undefined,
      'main state should keep only lightweight archived-session previews',
    )
    const restored = await loadSessionHistoryEntry({ entryId: 'history-command' })
    const structuredData = restored.entry.messages[0]?.meta?.structuredData
    assert.ok(structuredData, 'expected structured command metadata to survive on-demand session history load')

    const payload = JSON.parse(structuredData) as {
      command: string
      exitCode: number | null
      output: string
      status: string
    }

    assert.equal(payload.command, 'pnpm test')
    assert.equal(payload.exitCode, 0)
    assert.equal(payload.status, 'completed')
    assert.match(payload.output, /Output truncated in saved state/i)
    assert.ok(payload.output.startsWith('AAAA'), 'the compacted output should preserve the head')
    assert.ok(payload.output.endsWith('ZZZZ'), 'the compacted output should preserve the tail')
    assert.ok(payload.output.length < hugeOutput.length, 'the compacted output should be smaller than the original')

    const compactedContent = await readFile(stateFile, 'utf8')
    assert.ok(
      Buffer.byteLength(compactedContent, 'utf8') < Buffer.byteLength(originalContent, 'utf8'),
      'loading should rewrite the persisted state with compacted session history command metadata',
    )
  })

  it('saveState re-compacts legacy 32KB command output chunks to the current release-safe budget', async () => {
    const stateFile = path.join(tmpDir, 'state.json')
    const { saveState, loadState, loadSessionHistoryEntry } = await import('../server/state-store.ts')
    const state = createDefaultState('D:/release-white-screen')
    const firstCard = getFirstCard(state)
    assert.ok(firstCard, 'expected a default card to exist in the first column')

    const legacyCompactedOutput = [
      'A'.repeat(24 * 1024),
      '',
      '[Output truncated in saved state. 180224 characters omitted.]',
      '',
      'Z'.repeat(8 * 1024),
    ].join('\n')
    const buildMessage = (id: string, createdAt: string) => ({
      id,
      role: 'assistant' as const,
      content: '',
      createdAt,
      meta: {
        provider: 'codex',
        kind: 'command',
        itemId: `item-${id}`,
        structuredData: JSON.stringify({
          type: 'activity',
          itemId: `item-${id}`,
          kind: 'command',
          status: 'completed',
          command: 'rg -n release-safety',
          output: legacyCompactedOutput,
          exitCode: 0,
        }),
      },
    })

    firstCard.messages = Array.from({ length: 18 }, (_, index) =>
      buildMessage(`live-${index}`, new Date(`2026-04-11T05:${String(index).padStart(2, '0')}:00.000Z`).toISOString()),
    )
    state.sessionHistory = [
      {
        id: 'history-command',
        title: 'Archived release debug session',
        sessionId: 'session-command',
        provider: 'codex',
        model: 'gpt-5.5',
        workspacePath: 'D:/release-white-screen',
        archivedAt: new Date('2026-04-11T06:00:00.000Z').toISOString(),
        messages: Array.from({ length: 18 }, (_, index) =>
          buildMessage(
            `history-${index}`,
            new Date(`2026-04-11T06:${String(index).padStart(2, '0')}:00.000Z`).toISOString(),
          ),
        ),
      },
    ]

    const originalContent = `${JSON.stringify(state, null, 2)}\n`
    assert.ok(
      Buffer.byteLength(originalContent, 'utf8') > 1_000_000,
      'the fixture should be large enough to catch release-safety regressions',
    )

    await saveState(state)

    const persisted = await readFile(stateFile, 'utf8')
    assert.ok(
      Buffer.byteLength(persisted, 'utf8') < Buffer.byteLength(originalContent, 'utf8') / 3,
      'saving should aggressively shrink legacy medium-size command payloads before they bloat release state',
    )

    const loaded = await loadState()
    const loadedFirstCard = getFirstCard(loaded)
    assert.ok(loadedFirstCard, 'expected the saved card to load back')

    const liveOutput = JSON.parse(loadedFirstCard.messages[0]?.meta?.structuredData ?? '{}').output as string
    const restoredHistory = await loadSessionHistoryEntry({ entryId: 'history-command' })
    const historyOutput = JSON.parse(restoredHistory.entry.messages[0]?.meta?.structuredData ?? '{}').output as string

    for (const output of [liveOutput, historyOutput]) {
      assert.match(output, /Output truncated in saved state/i)
      assert.ok(output.startsWith('AAAA'), 'the compacted output should preserve the head')
      assert.ok(output.endsWith('ZZZZ'), 'the compacted output should preserve the tail')
      assert.ok(
        output.length < legacyCompactedOutput.length / 4,
        'legacy medium-size command payloads should be re-compacted to the current budget',
      )
    }
  })

  it('compactPersistedCommandOutput leaves its own output alone on the next pass', async () => {
    const { compactPersistedCommandOutput } = await import('../server/session-history-compaction.ts')
    const original = `${'A'.repeat(5_000)}${'Z'.repeat(5_000)}`

    const first = compactPersistedCommandOutput(original)
    assert.equal(first.didCompact, true)
    assert.match(first.output, /\[Output truncated in saved state\. 9488 characters omitted\.\]/)

    const second = compactPersistedCommandOutput(first.output)
    assert.equal(second.didCompact, false, 'an already-compacted output must not be reported as needing compaction')
    assert.equal(second.output, first.output, 'the real omitted-character count must survive a second pass')

    // 只有「头 256 + 标记 + 尾 256」这一种形状算已压缩；别的超长输出照常压。
    const lookalike = `${'A'.repeat(300)}\n\n[Output truncated in saved state. 12 characters omitted.]\n\n${'Z'.repeat(256)}`
    assert.equal(compactPersistedCommandOutput(lookalike).didCompact, true)
  })

  it('compactSessionHistoryMessagesForTransfer leaves an already-trimmed payload alone on the next restore', async () => {
    const { compactSessionHistoryMessagesForTransfer } = await import('../server/session-history-compaction.ts')
    const message = {
      id: 'assistant-edits',
      role: 'assistant' as const,
      content: '',
      createdAt: new Date('2026-11-20T05:00:00.000Z').toISOString(),
      meta: {
        provider: 'claude',
        kind: 'edits',
        structuredData: JSON.stringify({ kind: 'edits', patch: `${'P'.repeat(30_000)}${'Q'.repeat(30_000)}` }),
      },
    }

    const first = compactSessionHistoryMessagesForTransfer([message])
    assert.match(first[0]?.meta?.structuredData ?? '', /56000 characters omitted/)

    const second = compactSessionHistoryMessagesForTransfer(first)
    assert.equal(
      second[0]?.meta?.structuredData,
      first[0]?.meta?.structuredData,
      'restoring an already-trimmed transcript again must not rewrite the omitted-character count',
    )
  })

  it('loadState does not rewrite state.json when command output was already compacted by a previous save', async () => {
    const stateFile = path.join(tmpDir, 'state.json')
    const { saveState, loadState } = await import('../server/state-store.ts')
    const state = createDefaultState('D:/compaction-idempotent')
    const firstCard = getFirstCard(state)
    assert.ok(firstCard, 'expected a default card to exist in the first column')
    firstCard.messages = [
      {
        id: 'assistant-command',
        role: 'assistant',
        content: '',
        createdAt: new Date('2026-11-20T05:00:00.000Z').toISOString(),
        meta: {
          provider: 'codex',
          kind: 'command',
          itemId: 'item-command',
          structuredData: JSON.stringify({
            type: 'activity',
            itemId: 'item-command',
            kind: 'command',
            status: 'completed',
            command: 'pnpm test',
            output: `${'A'.repeat(5_000)}${'Z'.repeat(5_000)}`,
            exitCode: 0,
          }),
        },
      },
    ]

    await saveState(state)
    const persisted = await readFile(stateFile, 'utf8')
    assert.match(persisted, /9488 characters omitted/)

    // Same bytes, new mtime: forces the next loadState past the in-process cache.
    await new Promise((resolve) => setTimeout(resolve, 20))
    await writeFile(stateFile, persisted, 'utf8')

    const loaded = await loadState()
    const output = JSON.parse(getFirstCard(loaded)?.messages[0]?.meta?.structuredData ?? '{}').output as string
    assert.match(output, /9488 characters omitted/, 'the omitted-character count must not be rewritten on load')
    assert.equal(
      await readFile(stateFile, 'utf8'),
      persisted,
      'a read of already-compacted state must stay read-only instead of running a full save',
    )
  })

  it('loadState compaction write-back never overwrites a newer save that landed while it was loading', async () => {
    const stateFile = path.join(tmpDir, 'state.json')
    const { saveState, loadState } = await import('../server/state-store.ts')

    // 盘上是一份旧的大存档，里面有一条没压缩过的命令输出 → loadState 会走压缩回写。
    const staleState = createDefaultState('D:/compaction-writeback-race')
    const staleCard = getFirstCard(staleState)
    assert.ok(staleCard, 'expected a default card to exist in the first column')
    staleCard.messages = [
      ...Array.from({ length: 300 }, (_, index) => ({
        id: `stale-${index}`,
        role: index % 2 === 0 ? ('user' as const) : ('assistant' as const),
        content: `stale message ${index} ${'s'.repeat(20_000)}`,
        createdAt: new Date(Date.UTC(2026, 10, 20, 0, 0, index)).toISOString(),
      })),
      {
        id: 'stale-command',
        role: 'assistant' as const,
        content: '',
        createdAt: new Date(Date.UTC(2026, 10, 20, 1, 0, 0)).toISOString(),
        meta: {
          provider: 'codex',
          kind: 'command',
          itemId: 'item-stale-command',
          structuredData: JSON.stringify({
            type: 'activity',
            itemId: 'item-stale-command',
            kind: 'command',
            status: 'completed',
            command: 'pnpm test',
            output: `${'A'.repeat(5_000)}${'Z'.repeat(5_000)}`,
            exitCode: 0,
          }),
        },
      },
    ]
    await writeFile(stateFile, JSON.stringify(staleState, null, 2), 'utf8')

    // 渲染端此刻保存的新状态：同一张卡多了一条刚发出去的消息。
    const freshState = createDefaultState('D:/compaction-writeback-race')
    const freshCard = getFirstCard(freshState)
    assert.ok(freshCard, 'expected a default card to exist in the first column')
    freshCard.messages = [
      {
        id: 'fresh-user-message',
        role: 'user',
        content: 'sent while loadState was compacting',
        createdAt: new Date(Date.UTC(2026, 10, 20, 2, 0, 0)).toISOString(),
      },
    ]

    const loading = loadState()
    const saving = saveState(freshState)
    const [loaded] = await Promise.all([loading, saving])

    assert.match(
      await readFile(stateFile, 'utf8'),
      /sent while loadState was compacting/,
      'the compaction write-back put the stale disk image back over the newer save',
    )
    assert.equal(
      getFirstCard(loaded)?.messages.at(-1)?.content,
      'sent while loadState was compacting',
      'loadState must hand back the newer state instead of the image it read before the save landed',
    )
    assert.equal(
      getFirstCard(await loadState())?.messages.at(-1)?.content,
      'sent while loadState was compacting',
      'the in-process cache must not be left pointing at the stale image',
    )

    const leftovers = (await readdir(tmpDir)).filter(
      (fileName) => fileName.startsWith('state.tmp.') || fileName === 'state.wal',
    )
    assert.deepEqual(leftovers, [], 'no temp or WAL file may be left behind by the two writers')
  })

  it('retains a failed queued draft until flush without overwriting a newer save', async () => {
    const { saveState, queueSaveState, waitForPendingStateWrites } = await import('../server/state-store.ts')
    const state = createDefaultState('D:/draft')
    await saveState(state)
    const wall = path.join(tmpDir, 'state.wal')
    for (const newer of [false,true]) {
      const next = structuredClone(state)
      getFirstCard(next)!.draft = 'changed'
      await mkdir(wall)
      await assert.rejects(queueSaveState(next))
      await rmdir(wall)
      if (newer) await saveState(state)
      await waitForPendingStateWrites()
      assert.equal(getFirstCard(JSON.parse(await readFile(path.join(tmpDir,'state.json'),'utf8')))?.draft, newer ? '' : 'changed')
    }
  })

  for (const choice of ['current-state', 'temp-state', 'crash'] as const) {
    it('does not replay a failed save after recovery ' + choice, async () => {
      const {saveState,queueSaveState,waitForPendingStateWrites,loadStateForRenderer,
        resolveStateRecoveryOption,captureRendererCrash} = await import('../server/state-store.ts')
      const state = createDefaultState('D:/recovery')
      state.columns[0]!.title = 'current-state'
      await saveState(state)
      const stale = structuredClone(state)
      stale.columns[0]!.title = 'failed save'
      const wal = path.join(tmpDir,'state.wal')
      await mkdir(wal)
      await assert.rejects(queueSaveState(stale))
      await rmdir(wal)
      const recovered = structuredClone(state)
      if (choice === 'crash') {
        recovered.columns[0]!.title = 'crash'
        getFirstCard(recovered)!.messages = [{role:'user',id:'u',content:'work',createdAt:new Date().toISOString()}]
        assert.ok(await captureRendererCrash({source:'react-boundary',message:'failure',stack:'',state:recovered}))
      } else {
        recovered.columns[0]!.title = 'temp-state'
        await writeFile(path.join(tmpDir,'state.tmp.' + Date.now()),JSON.stringify(recovered))
        const prompt = (await loadStateForRenderer()).recovery.startup
        const candidate = prompt?.options.find(option => option.source === choice)
        assert.ok(candidate)
        await resolveStateRecoveryOption(candidate.id)
      }
      await waitForPendingStateWrites()
      const disk = () => readFile(path.join(tmpDir,'state.json'),'utf8').then(data => JSON.parse(data).columns[0].title)
      assert.equal(await disk(),choice)
      const newer = (await loadStateForRenderer()).state
      newer.columns[0]!.title = 'after recovery'
      await queueSaveState(newer)
      assert.equal(await disk(),'after recovery')
    })
  }

  it('preserves an edit queued while crash recovery reads the history index', async () => {
    const {saveState,queueSaveState,captureRendererCrash} = await import('../server/state-store.ts')
    const state = createDefaultState('D:/restore')
    getFirstCard(state)!.messages = [{role:'user',id:'u',content:'work',createdAt:new Date().toISOString()}]
    await saveState(state)
    const latest = structuredClone(state)
    latest.columns[0]!.title = 'later update'
    const capture = captureRendererCrash({source:'react-boundary',message:'failure',stack:'',state})
    await Promise.all([capture, queueSaveState(latest)])
    const disk = JSON.parse(await readFile(path.join(tmpDir,'state.json'),'utf8'))
    assert.equal(disk.columns[0].title, 'later update')
  })

  it('preserves an edit queued while manual recovery holds the write lock', async () => {
    const {saveState,queueSaveState,loadStateForRenderer,resolveStateRecoveryOption} = await import('../server/state-store.ts')
    const state = createDefaultState('D:/restore')
    await saveState(state)
    const temp = path.join(tmpDir,'state.tmp.' + Date.now())
    await writeFile(temp,JSON.stringify(state))
    const future = new Date(Date.now()+10000)
    await utimes(temp,future,future)
    const choice = (await loadStateForRenderer()).recovery.startup?.options.find(o => o.source === 'temp-state')
    assert.ok(choice)
    const restoring = resolveStateRecoveryOption(choice.id)
    const latest = structuredClone(state)
    getFirstCard(latest)!.draft = 'typed during restore'
    await Promise.all([restoring, queueSaveState(latest)])
    const disk = JSON.parse(await readFile(path.join(tmpDir,'state.json'),'utf8'))
    assert.equal(getFirstCard(disk)?.draft, 'typed during restore')
  })

  it('retries a transient queued failure even without another edit or quit', async () => {
    const {queueSaveState} = await import('../server/state-store.ts')
    const wall = path.join(tmpDir,'state.wal')
    await mkdir(wall)
    const state = createDefaultState('D:/recover')
    getFirstCard(state)!.draft = 'recover me'
    await assert.rejects(queueSaveState(state))
    await rmdir(wall)
    const file = path.join(tmpDir,'state.json')
    for (let i = 0; i < 50; i++) {
      const data = await readFile(file,'utf8').catch(() => '')
      if (data.includes('recover me')) return
      await new Promise(resolve => setTimeout(resolve,100))
    }
    assert.fail('draft still missing after disk recovery')
  })

  it('allows shrinking a draft after restarting with a draft-only history preview', async () => {
    const { rename } = await import('node:fs/promises')
    const { saveState, loadStateForRenderer, loadSessionHistoryEntry } = await import('../server/state-store.ts')
    const { ideReducer } = await import('../src/state.ts')
    const original = path.join(tmpDir, 'original')
    const restarted = path.join(tmpDir, 'restarted')
    process.env.CHILL_VIBE_DATA_DIR = original
    const state = createDefaultState('D:/draft')
    const column = state.columns[0]!
    const pane = getFirstPane(column.layout)
    const archived = getFirstCard(state)!
    archived.draft = 'archived draft'
    const live = createCard('Live', 420, 'codex', DEFAULT_CODEX_MODEL)
    live.draft = '文'.repeat(60_000)
    column.cards[live.id] = live
    pane.tabs.push(live.id)
    await saveState(ideReducer(state, {
      type: 'closeTabs', columnId: column.id, paneId: pane.id,
      tabs: [{ tabId: archived.id, archiveEntryId: 'draft-only' }],
    }))

    // Move the complete profile to force a cold read without the in-process state cache.
    await rename(original, restarted)
    process.env.CHILL_VIBE_DATA_DIR = restarted
    const { state: loaded } = await loadStateForRenderer()
    const preview = loaded.sessionHistory[0]!
    assert.equal(preview.messagesPreview, true)
    assert.equal(preview.messageCount, 0)
    assert.equal(preview.archivedDraft, undefined)
    const active = loaded.columns[0]!.cards[live.id]!
    assert.equal(active.messages.length, 0)
    assert.equal(active.draft.length, 60_000)
    active.draft = 'short'
    for (const sessionHistory of [
      [],
      [{ ...preview, id: 'different-archive' }],
      [{ ...preview, workspacePath: 'D:/other' }],
    ]) {
      await assert.rejects(saveState({ ...loaded, sessionHistory }), /Refusing to overwrite/)
    }
    const originalDisk = JSON.parse(await readFile(path.join(restarted, 'state.json'), 'utf8'))
    assert.equal(originalDisk.columns[0].cards[live.id].draft.length, 60_000)
    await saveState(loaded)
    const disk = JSON.parse(await readFile(path.join(restarted, 'state.json'), 'utf8'))
    assert.equal(disk.columns[0].cards[live.id].draft, 'short')
    assert.equal(disk.sessionHistory[0].id, preview.id)
    assert.equal((await loadSessionHistoryEntry({ entryId: preview.id })).entry.archivedDraft?.prompt, 'archived draft')
  })

  it('allows shrinking draft and clearing queue on the same empty board', async () => {
    const {saveState,queueSaveState} = await import('../server/state-store.ts')
    const state = createDefaultState('D:/draft')
    const card = getFirstCard(state)!
    card.draft = 'a'.repeat(40000)
    card.queuedSends = [{id:'q',prompt:'later',attachments:[]}]
    await saveState(structuredClone(state))
    card.draft = 'short'
    card.queuedSends = []
    await queueSaveState(state)
    const saved = getFirstCard(JSON.parse(await readFile(path.join(tmpDir,'state.json'),'utf8')))!
    assert.deepEqual([saved.draft,saved.queuedSends],['short',[]])
  })

  it('still recovers an older valid WAL when the newer main is damaged', async () => {
    const {loadStateForRenderer} = await import('../server/state-store.ts')
    const wal = path.join(tmpDir,'state.wal')
    await writeFile(wal, JSON.stringify(createDefaultState('D:/survived')))
    await utimes(wal,1,1)
    await writeFile(path.join(tmpDir,'state.json'),Buffer.alloc(1000))
    assert.equal((await loadStateForRenderer()).state.columns[0]?.workspacePath,'D:/survived')
  })

  it('keeps newer valid main file and preserves a stale WAL separately', async () => {
    const {loadStateForRenderer} = await import('../server/state-store.ts')
    const wal = path.join(tmpDir,'state.wal')
    await writeFile(wal, JSON.stringify(createDefaultState('D:/old')))
    await utimes(wal,1,1)
    await writeFile(path.join(tmpDir,'state.json'),JSON.stringify(createDefaultState('D:/new')))
    assert.equal((await loadStateForRenderer()).state.columns[0]?.workspacePath,'D:/new')
    assert.ok((await readdir(tmpDir)).some(name => name.startsWith('state.wal.stale-')))
  })

  it('saveState creates backup when overwriting real content with empty state', async () => {
    const { saveState } = await import('../server/state-store.ts')

    // Write a state file with lots of messages so it's significantly larger than empty
    const realState = createDefaultState('')
    const messages = Array.from({ length: 50 }, (_, i) => ({
      id: `msg-${i}`,
      role: (i % 2 === 0 ? 'user' : 'assistant') as 'user' | 'assistant',
      content: `Message content number ${i} with enough text to make the file large`,
      createdAt: new Date().toISOString(),
    }))
    const firstCard = getFirstCard(realState)
    assert.ok(firstCard, 'expected a default card to exist in the first column')
    firstCard.messages = messages
    const realContent = JSON.stringify(realState, null, 2)
    await writeFile(path.join(tmpDir, 'state.json'), realContent, 'utf8')

    // Now save an empty state (no messages) through saveState
    const emptyState = createDefaultState('')
    await assert.rejects(saveState(emptyState), /Refusing to overwrite/)
    await assert.rejects(saveState(emptyState), /Refusing to overwrite/)
    assert.equal(await readFile(path.join(tmpDir, 'state.json'), 'utf8'), realContent)

    // Check that a backup was created
    const files = await readdir(tmpDir)
    const backups = files.filter(f => f.startsWith('state.backup-'))
    assert.equal(backups.length, 1, 'repeated refusals should keep one backup of the same file')
  })

  it('saveState keeps recent successful snapshots and prunes older ones', async () => {
    const { saveState } = await import('../server/state-store.ts')

    for (let index = 0; index < 12; index += 1) {
      const state = createDefaultState('')
      state.columns[0].title = `Snapshot-${index}`
      await saveState(state)
      await new Promise((resolve) => setTimeout(resolve, 2))
    }

    const files = await readdir(tmpDir)
    const snapshots = files
      .filter((fileName) => fileName.startsWith('state.snapshot-') && fileName.endsWith('.json'))
      .sort()

    assert.ok(snapshots.length > 0, 'successful saves should leave routine snapshots behind')
    assert.ok(snapshots.length <= 8, 'older routine snapshots should be pruned automatically')

    const latestSnapshot = snapshots.at(-1)
    assert.ok(latestSnapshot, 'expected the newest snapshot file to exist')
    const latestSnapshotContent = await readFile(path.join(tmpDir, latestSnapshot!), 'utf8')

    assert.match(latestSnapshotContent, /Snapshot-11/, 'the newest snapshot should track the latest successful save')
  })

  it('atomic write does not leave partial files on disk', async () => {
    const { saveState } = await import('../server/state-store.ts')
    const state = createDefaultState('')
    await saveState(state)

    // After save, there should be state.json but no .tmp files
    const files = await readdir(tmpDir)
    const tmpFiles = files.filter(f => f.endsWith('.tmp'))
    assert.equal(tmpFiles.length, 0, 'no temp files should remain after successful save')
  })

  it('WAL file is cleaned up after successful save', async () => {
    const { saveState } = await import('../server/state-store.ts')
    const state = createDefaultState('')
    await saveState(state)

    const files = await readdir(tmpDir)
    const walFiles = files.filter(f => f.endsWith('.wal'))
    assert.equal(walFiles.length, 0, 'WAL file should be cleaned up after successful save')
  })

  it('loadStateForRenderer surfaces a corrupted WAL instead of silently deleting it', async () => {
    const { saveState, loadStateForRenderer } = await import('../server/state-store.ts')
    const state = createDefaultState('')
    state.columns[0].title = 'Current state'
    await saveState(state)
    await writeFile(path.join(tmpDir, 'state.wal'), '{ broken wal', 'utf8')

    const loaded = await loadStateForRenderer()

    assert.equal(loaded.state.columns[0].title, 'Current state')
    assert.equal(
      loaded.recovery.startup?.issues.some((issue) => issue.kind === 'corrupted-wal'),
      true,
      'startup recovery metadata should point out a corrupted WAL file',
    )

    const files = await readdir(tmpDir)
    assert.ok(files.includes('state.wal'), 'the corrupted WAL should remain until the user makes a recovery choice')
  })

  it('loadStateForRenderer promotes a valid WAL before returning the startup preview state', async () => {
    const { saveState, loadStateForRenderer } = await import('../server/state-store.ts')
    const currentState = createDefaultState('')
    currentState.columns[0].title = 'Current state'
    await saveState(currentState)

    const walState = createDefaultState('')
    walState.columns[0].title = 'Recovered from WAL'
    await writeFile(path.join(tmpDir, 'state.wal'), `${JSON.stringify(walState, null, 2)}\n`, 'utf8')

    const loaded = await loadStateForRenderer()

    assert.equal(loaded.state.columns[0].title, 'Recovered from WAL')
    const files = await readdir(tmpDir)
    assert.ok(!files.includes('state.wal'), 'a valid WAL should be promoted and cleared before renderer startup returns')
    const persisted = await readFile(path.join(tmpDir, 'state.json'), 'utf8')
    assert.match(persisted, /Recovered from WAL/)
  })

  it('loadStateForRenderer upgrades legacy messages without createdAt so desktop startup still hydrates', async () => {
    const { loadStateForRenderer } = await import('../server/state-store.ts')
    const state = createDefaultState('D:/legacy-message-state')
    const firstCard = getFirstCard(state)
    assert.ok(firstCard, 'expected a default card to exist in the first column')

    firstCard.messages = [
      {
        id: 'legacy-active-message',
        role: 'assistant',
        content: 'Old active card message without a timestamp',
      } as typeof firstCard.messages[number],
    ]
    state.sessionHistory = [
      {
        id: 'legacy-history-entry',
        title: 'Legacy history',
        sessionId: 'legacy-session',
        provider: 'codex',
        model: 'gpt-5.5',
        workspacePath: 'D:/legacy-message-state',
        messageCount: 1,
        messages: [
          {
            id: 'legacy-history-message',
            role: 'user',
            content: 'Old archived message without a timestamp',
          } as typeof firstCard.messages[number],
        ],
        archivedAt: new Date('2026-04-12T08:20:00.000Z').toISOString(),
      },
    ]

    await writeFile(path.join(tmpDir, 'state.json'), `${JSON.stringify(state, null, 2)}\n`, 'utf8')

    const loaded = await loadStateForRenderer()

    assert.doesNotThrow(() => appStateLoadResponseSchema.parse(loaded))
    assert.match(getFirstCard(loaded.state)?.messages[0]?.createdAt ?? '', /^\d{4}-\d{2}-\d{2}T/)
    assert.match(loaded.state.sessionHistory[0]?.messages[0]?.createdAt ?? '', /^\d{4}-\d{2}-\d{2}T/)
  })

  it('loadStateForRenderer drops legacy Claude count residue messages during startup repair', async () => {
    const { loadStateForRenderer } = await import('../server/state-store.ts')
    const state = createDefaultState('D:/legacy-claude-count-residue')
    const firstCard = getFirstCard(state)
    assert.ok(firstCard, 'expected a default card to exist in the first column')

    firstCard.provider = 'claude'
    firstCard.messages = [
      {
        id: 'assistant-before-count',
        role: 'assistant',
        content: '逻辑严密。现在读取 sidecar 文件本体确认 JSON 结构正确，并生成进度报告。',
        createdAt: new Date('2026-06-21T12:00:00.000Z').toISOString(),
        meta: { provider: 'claude' },
      },
      {
        id: 'legacy-count-residue',
        role: 'assistant',
        content: 'count',
        createdAt: new Date('2026-06-21T12:00:01.000Z').toISOString(),
        meta: { provider: 'claude' },
      },
      {
        id: 'user-after-count',
        role: 'user',
        content: '我',
        createdAt: new Date('2026-06-21T12:00:02.000Z').toISOString(),
      },
    ]

    await writeFile(path.join(tmpDir, 'state.json'), `${JSON.stringify(state, null, 2)}\n`, 'utf8')

    const loaded = await loadStateForRenderer()
    const loadedMessages = getFirstCard(loaded.state)?.messages ?? []

    assert.deepEqual(
      loadedMessages.map((message) => message.id),
      ['assistant-before-count', 'user-after-count'],
    )
  })

  it('loadSessionHistoryEntry upgrades legacy sidecar messages without createdAt before bridge validation', async () => {
    const { loadSessionHistoryEntry } = await import('../server/state-store.ts')
    const sidecarDir = path.join(tmpDir, 'session-history')
    await mkdir(sidecarDir, { recursive: true })
    await writeFile(
      path.join(sidecarDir, `${Buffer.from('legacy-sidecar-entry', 'utf8').toString('base64url')}.json`),
      `${JSON.stringify({
        id: 'legacy-sidecar-entry',
        title: 'Legacy sidecar',
        sessionId: 'legacy-sidecar-session',
        provider: 'codex',
        model: 'gpt-5.5',
        workspacePath: 'D:/legacy-sidecar-state',
        messageCount: 1,
        messages: [
          {
            id: 'legacy-sidecar-message',
            role: 'assistant',
            content: 'Old sidecar message without a timestamp',
          },
        ],
        archivedAt: new Date('2026-04-13T09:20:00.000Z').toISOString(),
      }, null, 2)}\n`,
      'utf8',
    )

    const loaded = await loadSessionHistoryEntry({ entryId: 'legacy-sidecar-entry' })

    assert.match(loaded.entry.messages[0]?.createdAt ?? '', /^\d{4}-\d{2}-\d{2}T/)
  })

  it('loadStateForRenderer repairs dirty legacy startup fields before desktop bridge validation', async () => {
    const { loadStateForRenderer } = await import('../server/state-store.ts')
    const state = createDefaultState('D:/dirty-startup-state')
    const firstColumn = state.columns[0]
    const firstCard = getFirstCard(state)
    assert.ok(firstColumn, 'expected a default column to exist')
    assert.ok(firstCard, 'expected a default card to exist in the first column')

    const rawState = structuredClone(state) as Record<string, unknown>
    rawState.version = 0
    rawState.updatedAt = 'not-a-date'
    rawState.settings = {
      ...(rawState.settings as Record<string, unknown>),
      recentWorkspaces: [
        { path: 'D:/dirty-startup-state', openedAt: 'not-a-date' },
        { path: '', openedAt: 'also-not-a-date' },
      ],
    }

    const rawColumns = rawState.columns as Array<Record<string, unknown>>
    const rawColumn = rawColumns[0]!
    rawColumn.title = ''
    rawColumn.provider = 'mystery-provider'
    rawColumn.model = 123
    rawColumn.width = 'wide'
    rawColumn.layout = {
      type: 'split',
      id: 'dirty-split',
      direction: 'diagonal',
      children: [
        {
          type: 'pane',
          id: 'dirty-pane',
          tabs: [firstCard.id, 'missing-card', ''],
          activeTabId: 'missing-card',
          tabHistory: [firstCard.id, 'missing-card'],
        },
        {
          type: 'pane',
          id: 'empty-pane',
          tabs: ['missing-card'],
          activeTabId: 'missing-card',
        },
      ],
      ratios: ['bad', 0],
    }

    const rawCards = rawColumn.cards as Record<string, Record<string, unknown>>
    const rawCard = rawCards[firstCard.id]!
    delete rawCard.status
    delete rawCard.title
    rawCard.size = -10
    rawCard.provider = 'mystery-provider'
    rawCard.model = 123
    rawCard.reasoningEffort = 123
    rawCard.thinkingEnabled = 'yes'
    rawCard.planMode = 'no'
    rawCard.autoUrgeActive = 'yes'
    rawCard.autoUrgeProfileId = 42
    rawCard.collapsed = 'no'
    rawCard.unread = 'yes'
    rawCard.draft = 99
    rawCard.draftAttachments = [
      { id: '', fileName: 'bad.bmp', mimeType: 'image/bmp', sizeBytes: -1 },
      { id: 'valid-attachment', fileName: 'ok.png', mimeType: 'image/png', sizeBytes: 12 },
    ]
    rawCard.stickyNote = 12
    rawCard.brainstorm = {
      prompt: 123,
      provider: 'mystery-provider',
      model: 42,
      answerCount: 99,
      answers: [
        { id: '', content: 7, status: 'bad-status', streamId: '', error: 5 },
      ],
      failedAnswers: [1, 'recoverable-failure'],
    }
    rawCard.pm = { provider: 'mystery-provider', model: 7 }
    rawCard.providerSessions = ['bad-session-map']
    rawCard.messages = [
      {
        id: '',
        role: 'bad-role',
        content: 'keep active message',
        createdAt: 'not-a-date',
        meta: {
          kind: 'command',
          structuredData: JSON.stringify({ kind: 'command', output: 'kept output' }),
          badValue: 123,
        },
      },
    ]

    rawState.sessionHistory = [
      {
        id: '',
        title: '',
        provider: 'mystery-provider',
        model: 123,
        workspacePath: '',
        messages: [
          {
            id: 'dirty-history-message',
            role: 'user',
            content: 'keep archived message',
            createdAt: 'not-a-date',
          },
        ],
        messageCount: -1,
        messagesPreview: 'yes',
        archivedAt: 'not-a-date',
      },
    ]

    await writeFile(path.join(tmpDir, 'state.json'), `${JSON.stringify(rawState, null, 2)}\n`, 'utf8')

    const loaded = await loadStateForRenderer()

    assert.doesNotThrow(() => appStateLoadResponseSchema.parse(loaded))
    const loadedCard = getFirstCard(loaded.state)
    assert.equal(loaded.state.version, 1)
    assert.equal(loaded.state.settings.recentWorkspaces[0]?.path, 'D:/dirty-startup-state')
    assert.match(loaded.state.settings.recentWorkspaces[0]?.openedAt ?? '', /^\d{4}-\d{2}-\d{2}T/)
    assert.equal(loadedCard?.messages[0]?.content, 'keep active message')
    assert.match(loadedCard?.messages[0]?.createdAt ?? '', /^\d{4}-\d{2}-\d{2}T/)
    assert.deepEqual(loadedCard?.draftAttachments.map((attachment) => attachment.id), ['valid-attachment'])
    assert.equal(loaded.state.sessionHistory[0]?.messages[0]?.content, 'keep archived message')
    assert.match(loaded.state.sessionHistory[0]?.archivedAt ?? '', /^\d{4}-\d{2}-\d{2}T/)
  })

  it('loadStateForRenderer avoids main-process response revalidation', async () => {
    const source = await readFile(path.join(process.cwd(), 'server', 'state-store.ts'), 'utf8')
    const loadStateForRendererBlock =
      source.match(
        /export const loadStateForRenderer = async[\s\S]*?(?=\nexport const loadSessionHistoryEntry = async)/,
      )?.[0] ?? ''

    assert.ok(loadStateForRendererBlock.includes('export const loadStateForRenderer = async'))
    assert.equal(
      loadStateForRendererBlock.includes('appStateLoadResponseSchema.parse'),
      false,
      'startup response validation should happen in the renderer bridge, not by re-parsing the full payload in the main process',
    )
  })

  it('loadStateForRenderer avoids hydrating archived history through loadState', async () => {
    const source = await readFile(path.join(process.cwd(), 'server', 'state-store.ts'), 'utf8')
    const loadStateForRendererBlock =
      source.match(
        /export const loadStateForRenderer = async[\s\S]*?(?=\nexport const loadSessionHistoryEntry = async)/,
      )?.[0] ?? ''

    assert.equal(
      loadStateForRendererBlock.includes('await loadState()'),
      false,
      'startup renderer hydration should not route through the full loadState() path because archived history can blow up packaged startup memory',
    )
  })

  it('renderer preview saves avoid rehydrating the full app state just to merge archived history', async () => {
    const source = await readFile(path.join(process.cwd(), 'server', 'state-store.ts'), 'utf8')
    const mergePersistedSessionHistoryBlock =
      source.match(
        /const mergePersistedSessionHistory = async[\s\S]*?(?=\nconst saveStateToDataDir = async)/,
      )?.[0] ?? ''

    assert.ok(mergePersistedSessionHistoryBlock.includes('const mergePersistedSessionHistory = async'))
    assert.equal(
      mergePersistedSessionHistoryBlock.includes('await loadState()'),
      false,
      'saving a renderer preview should not route through loadState() because the first post-startup tab switch would hydrate full archived history and can OOM the packaged main process',
    )
    assert.equal(
      mergePersistedSessionHistoryBlock.includes('await loadPersistedSessionHistory(dataDir)'),
      false,
      'renderer preview saves should keep existing archived transcripts in sidecars instead of hydrating every sidecar during routine saves',
    )
  })

  it('loadSessionHistoryEntry reads archived history without hydrating the full app state', async () => {
    const source = await readFile(path.join(process.cwd(), 'server', 'state-store.ts'), 'utf8')
    const loadSessionHistoryEntryBlock =
      source.match(
        /export const loadSessionHistoryEntry = async[\s\S]*?(?=\nexport const resolveStateRecoveryOption = async)/,
      )?.[0] ?? ''

    assert.ok(loadSessionHistoryEntryBlock.includes('export const loadSessionHistoryEntry = async'))
    assert.equal(
      loadSessionHistoryEntryBlock.includes('await loadState()'),
      false,
      'loading one archived session should not pay the cost of hydrating the entire persisted app state',
    )
  })

  it('loadSessionHistoryEntry promotes a valid WAL before reading archived sessions', async () => {
    const { saveState, loadSessionHistoryEntry } = await import('../server/state-store.ts')
    const currentState = createDefaultState('D:/wal-history')
    await saveState(currentState)

    const walState = createDefaultState('D:/wal-history')
    walState.sessionHistory = [
      {
        id: 'wal-history-entry',
        title: 'Recovered archived session',
        sessionId: 'wal-history-session',
        provider: 'codex',
        model: 'gpt-5.5',
        workspacePath: 'D:/wal-history',
        archivedAt: new Date('2026-04-12T01:00:00.000Z').toISOString(),
        messages: [
          {
            id: 'wal-history-message',
            role: 'user',
            content: 'Recover me from WAL',
            createdAt: new Date('2026-04-12T01:00:00.000Z').toISOString(),
          },
        ],
      },
    ]
    await writeFile(path.join(tmpDir, 'state.wal'), `${JSON.stringify(walState, null, 2)}\n`, 'utf8')

    const loaded = await loadSessionHistoryEntry({ entryId: 'wal-history-entry' })

    assert.equal(loaded.entry.title, 'Recovered archived session')
    const files = await readdir(tmpDir)
    assert.ok(!files.includes('state.wal'), 'a valid WAL should be cleared after archived-session recovery promotes it')
    const persisted = await readFile(path.join(tmpDir, 'state.json'), 'utf8')
    assert.match(persisted, /Recovered archived session/)
  })

  it('server /api/state reuses the renderer startup loader instead of calling loadState directly', async () => {
    const source = await readFile(path.join(process.cwd(), 'server', 'index.ts'), 'utf8')
    const stateRouteBlock =
      source.match(
        /app\.get\('\/api\/state', async \(_request, response\) => \{[\s\S]*?\n\}\)/,
      )?.[0] ?? ''

    assert.ok(stateRouteBlock.includes("app.get('/api/state'"))
    assert.equal(
      stateRouteBlock.includes('await loadState()'),
      false,
      'the HTTP state route should not rehydrate the full app state just to build a lightweight startup payload',
    )
    assert.ok(
      stateRouteBlock.includes('await loadStateForRenderer(') && stateRouteBlock.includes('chatManager.canReattach('),
      'the HTTP state route should share the same lightweight startup loader as the Electron bridge',
    )
  })

  it('loadStateForRenderer offers a newer temp state and resolveStateRecoveryOption restores it', async () => {
    const { saveState, loadStateForRenderer, resolveStateRecoveryOption } = await import('../server/state-store.ts')
    const currentState = createDefaultState('')
    currentState.columns[0].title = 'Current state'
    await saveState(currentState)
    await new Promise((resolve) => setTimeout(resolve, 5))

    const tempState = createDefaultState('')
    tempState.columns[0].title = 'Recovered from temp file'
    const tempFile = path.join(tmpDir, `state.tmp.${Date.now()}`)
    await writeFile(tempFile, `${JSON.stringify(tempState, null, 2)}\n`, 'utf8')

    const loaded = await loadStateForRenderer()
    const tempOption = loaded.recovery.startup?.options.find((option) => option.source === 'temp-state')
    assert.ok(tempOption, 'the newer temp state should be offered as a recovery choice')

    const resolved = await resolveStateRecoveryOption(tempOption!.id)
    assert.equal(resolved.recovery.startup, null, 'the prompt should disappear after resolving recovery')
    assert.equal(resolved.state.columns[0].title, 'Recovered from temp file')

    const persisted = await readFile(path.join(tmpDir, 'state.json'), 'utf8')
    assert.match(persisted, /Recovered from temp file/)
  })

  it('queueSaveState batches rapid saves without data loss', async () => {
    const { queueSaveState, loadState } = await import('../server/state-store.ts')

    // Fire many rapid saves
    let queued: Promise<void> | undefined
    for (let i = 0; i < 10; i++) {
      const state = createDefaultState('')
      state.columns[0].title = `Workspace-${i}`
      queued = queueSaveState(state)
    }

    // Wait for queue to flush
    await queued

    const loaded = await loadState()
    // The last queued state should win
    assert.equal(loaded.columns[0].title, 'Workspace-9', 'last queued state should be persisted')
  })


  it('opens a cooldown instead of writing every queued snapshot during a save storm', async () => {
    const { queueSaveState, waitForPendingStateWrites, loadState } = await import('../server/state-store.ts')
    const originalDateNow = Date.now
    const originalSetTimeout = globalThis.setTimeout
    const originalClearTimeout = globalThis.clearTimeout
    const originalWarn = console.warn
    let now = 2_000_000
    const delays: number[] = []
    const circuitWarnings: string[] = []

    Date.now = () => now
    globalThis.setTimeout = ((callback: (...args: unknown[]) => void, delay?: number, ...args: unknown[]) => {
      const delayMs = delay ?? 0
      delays.push(delayMs)
      return originalSetTimeout(() => {
        now += delayMs
        callback(...args)
      }, 0)
    }) as typeof setTimeout
    globalThis.clearTimeout = ((handle: ReturnType<typeof setTimeout>) => {
      originalClearTimeout(handle)
    }) as typeof clearTimeout
    console.warn = (...args: unknown[]) => {
      const message = args.map((arg) => String(arg)).join(' ')
      if (message.includes('[state-store] State save circuit opened')) {
        circuitWarnings.push(message)
      }
      originalWarn(...args)
    }

    try {
      let queued: Promise<void> | undefined
      for (let i = 0; i < 36; i++) {
        now += 100
        const state = createDefaultState('')
        state.updatedAt = new Date(now).toISOString()
        state.columns[0].title = `Circuit-${i}`
        queued = queueSaveState(state)
      }

      await queued

      assert.ok(
        circuitWarnings.length > 0,
        'a rapid save storm should open the circuit instead of immediately draining every state',
      )
      assert.ok(
        delays.some((delay) => delay >= 1_000),
        'cooldown should defer at least one queued write instead of spinning synchronously',
      )

      await waitForPendingStateWrites()
      const loaded = await loadState()
      assert.equal(loaded.columns[0].title, 'Circuit-35', 'the newest state must still be persisted after cooldown')
    } finally {
      Date.now = originalDateNow
      globalThis.setTimeout = originalSetTimeout
      globalThis.clearTimeout = originalClearTimeout
      console.warn = originalWarn
    }
  })

  it('throttles routine snapshots while the queued save circuit is open', async () => {
    const { queueSaveState, waitForPendingStateWrites } = await import('../server/state-store.ts')
    const originalDateNow = Date.now
    const originalSetTimeout = globalThis.setTimeout
    const originalClearTimeout = globalThis.clearTimeout
    let now = 3_000_000

    Date.now = () => now
    globalThis.setTimeout = ((callback: (...args: unknown[]) => void, delay?: number, ...args: unknown[]) => {
      const delayMs = delay ?? 0
      return originalSetTimeout(() => {
        now += delayMs
        callback(...args)
      }, 0)
    }) as typeof setTimeout
    globalThis.clearTimeout = ((handle: ReturnType<typeof setTimeout>) => {
      originalClearTimeout(handle)
    }) as typeof clearTimeout

    try {
      for (let i = 0; i < 60; i++) {
        now += 100
        const state = createDefaultState('')
        state.updatedAt = new Date(now).toISOString()
        state.columns[0].title = `Circuit snapshot throttle ${i}`
        void queueSaveState(state)
      }

      await waitForPendingStateWrites()

      const files = await readdir(tmpDir)
      const snapshots = files.filter((fileName) =>
        fileName.startsWith('state.snapshot-') && fileName.endsWith('.json'),
      )

      assert.ok(
        snapshots.length <= 1,
        `circuit-open queued writes should not create one snapshot per save; got ${snapshots.length}`,
      )
    } finally {
      Date.now = originalDateNow
      globalThis.setTimeout = originalSetTimeout
      globalThis.clearTimeout = originalClearTimeout
    }
  })

  it('waitForPendingStateWrites drains queued saves before quit-sensitive flows continue', async () => {
    const { queueSaveState, waitForPendingStateWrites, loadState } = await import('../server/state-store.ts')
    const state = createDefaultState('')
    state.columns[0].title = 'Queued before update quit'

    void queueSaveState(state)
    await waitForPendingStateWrites()

    const loaded = await loadState()
    assert.equal(
      loaded.columns[0].title,
      'Queued before update quit',
      'quit-sensitive flows should be able to wait for the queued state write to reach disk',
    )

    const files = await readdir(tmpDir)
    assert.equal(files.filter((fileName) => fileName.endsWith('.wal')).length, 0)
  })

  it('concurrent queueSaveState calls do not corrupt the file', async () => {
    const { queueSaveState, loadState } = await import('../server/state-store.ts')

    // Simulate concurrent saves from different "events"
    let queued: Promise<void> | undefined
    for (let i = 0; i < 20; i++) {
      const state = createDefaultState('')
      state.columns[0].title = `Concurrent-${i}`
      queued = queueSaveState(state)
    }

    await queued

    const loaded = await loadState()
    // File should be valid JSON and parseable
    assert.equal(loaded.version, 1)
    assert.ok(loaded.columns[0].title.startsWith('Concurrent-'))
  })

  it('keeps queued writes in the data directory active when they were queued', async () => {
    const { queueSaveState } = await import('../server/state-store.ts')
    const queuedDir = tmpDir
    const laterDir = path.join(os.tmpdir(), `chill-vibe-later-${Date.now()}-${Math.random().toString(36).slice(2)}`)
    await mkdir(laterDir, { recursive: true })

    try {
      const state = createDefaultState('')
      state.columns[0].title = 'Queued temp only'

      const queued = queueSaveState(state)
      process.env.CHILL_VIBE_DATA_DIR = laterDir

      await queued

      const queuedRaw = await readFile(path.join(queuedDir, 'state.json'), 'utf8')
      assert.ok(queuedRaw.includes('Queued temp only'), 'queued write should stay in the original temp dir')

      await assert.rejects(
        readFile(path.join(laterDir, 'state.json'), 'utf8'),
        /ENOENT/,
        'queued write should not follow later CHILL_VIBE_DATA_DIR changes',
      )
    } finally {
      process.env.CHILL_VIBE_DATA_DIR = queuedDir
      await rm(laterDir, { recursive: true, force: true }).catch(() => {})
    }
  })

  it('serializes concurrent immediate saves so same-tick writes do not collide on temp files', async () => {
    const { saveState, loadState } = await import('../server/state-store.ts')
    const originalDateNow = Date.now
    const originalWarn = console.warn
    const writeRetryWarnings: string[] = []

    Date.now = () => 1777000000000
    console.warn = (...args: unknown[]) => {
      const message = args.map((arg) => String(arg)).join(' ')
      if (message.includes('[state-store] Write attempt')) {
        writeRetryWarnings.push(message)
      }
      originalWarn(...args)
    }
    try {
      const states = Array.from({ length: 12 }, (_, index) => {
        const state = createDefaultState('')
        state.updatedAt = `2026-05-03T08:57:${String(index).padStart(2, '0')}.000Z`
        state.columns[0]!.title = `Concurrent immediate save ${index}`
        return state
      })

      await Promise.all(states.map((state) => saveState(state)))

      const files = await readdir(tmpDir)
      assert.equal(
        files.filter((fileName) => fileName.startsWith('state.tmp.')).length,
        0,
        'successful concurrent immediate saves should not leave temp files behind',
      )
      assert.equal(files.includes('state.wal'), false, 'successful saves should clear the WAL')
      assert.deepEqual(
        writeRetryWarnings,
        [],
        'immediate saves should use the shared write lock instead of colliding and retrying',
      )

      const loaded = await loadState()
      assert.match(loaded.columns[0]?.title ?? '', /^Concurrent immediate save \d+$/)
    } finally {
      Date.now = originalDateNow
      console.warn = originalWarn
    }
  })

  it('survives sustained queued writes with large payloads and keeps only the newest snapshot', async () => {
    const { queueSaveState, loadState } = await import('../server/state-store.ts')

    const burstCount = 12
    const writesPerBurst = 15
    const messageCount = 40
    let expectedTitle = ''
    let expectedLastMessageId = ''
    let queued: Promise<void> | undefined

    for (let burstIndex = 0; burstIndex < burstCount; burstIndex++) {
      for (let writeIndex = 0; writeIndex < writesPerBurst; writeIndex++) {
        const iteration = burstIndex * writesPerBurst + writeIndex
        const title = `Stress-${iteration}`
        const state = createDefaultState('')

        state.updatedAt = `2026-04-07T10:${String(Math.floor(iteration / 60)).padStart(2, '0')}:${String(
          iteration % 60,
        ).padStart(2, '0')}.000Z`
        state.columns[0].title = title
        const firstCard = getFirstCard(state)
        assert.ok(firstCard, 'expected a default card to exist in the first column')
        firstCard.messages = Array.from({ length: messageCount }, (_, messageIndex) => ({
          id: `${title}-message-${messageIndex}`,
          role: messageIndex % 2 === 0 ? 'user' : 'assistant',
          content: `${title} payload ${messageIndex} ${'x'.repeat(256)}`,
          createdAt: new Date(Date.UTC(2026, 3, 7, 10, 0, 0, iteration * messageCount + messageIndex)).toISOString(),
        }))

        expectedTitle = title
        expectedLastMessageId = `${title}-message-${messageCount - 1}`
        queued = queueSaveState(state)
      }

      await new Promise(resolve => setTimeout(resolve, 0))
    }

    await queued

    const loaded = await loadState()

    assert.equal(loaded.columns[0].title, expectedTitle, 'latest queued state should win even under sustained pressure')
    const loadedFirstCard = getFirstCard(loaded)
    assert.ok(loadedFirstCard, 'expected a persisted card to exist in the first column')
    assert.equal(loadedFirstCard.messages.at(-1)?.id, expectedLastMessageId, 'latest queued payload should be persisted without truncation')
    assert.equal(loadedFirstCard.messages.length, messageCount)

    const files = await readdir(tmpDir)
    assert.equal(files.filter(f => f.endsWith('.tmp')).length, 0, 'stress writes should not leak temp files')
    assert.equal(files.filter(f => f.endsWith('.wal')).length, 0, 'stress writes should not leave WAL files behind')
  })

  it('captureRendererCrash archives recent chats into session history and exposes a one-click recovery hint', async () => {
    const { saveState, captureRendererCrash, loadStateForRenderer } = await import('../server/state-store.ts')
    const state = createDefaultState('D:/crash-recovery')
    const firstCard = getFirstCard(state)
    assert.ok(firstCard, 'expected a default card to exist in the first column')
    firstCard.title = 'Morning incident thread'
    firstCard.messages = [
      {
        id: 'msg-user',
        role: 'user',
        content: 'We need the latest release build restored.',
        createdAt: new Date('2026-04-11T05:20:00.000Z').toISOString(),
      },
      {
        id: 'msg-assistant',
        role: 'assistant',
        content: 'Checking the persistence layer now.',
        createdAt: new Date('2026-04-11T05:21:00.000Z').toISOString(),
      },
    ]
    await saveState(state)

    const recentCrash = await captureRendererCrash({
      source: 'react-boundary',
      message: 'ReferenceError: renderBoard is not defined',
      stack: 'ReferenceError: renderBoard is not defined',
      state,
    })

    assert.ok(recentCrash, 'renderer crash capture should persist recent-session recovery metadata')
    assert.equal(recentCrash?.sessionHistoryEntryIds.length, 1)

    const loaded = await loadStateForRenderer()
    assert.equal(loaded.state.sessionHistory.length, 1, 'captured crash sessions should be copied into session history')
    assert.deepEqual(loaded.recovery.recentCrash, recentCrash)
    assert.match(loaded.recovery.recentCrash?.errorSummary ?? '', /renderBoard is not defined/i)
  })

  it('captureRendererCrash merges archived history entries missing from the truncated crash state back from disk', async () => {
    const { saveState, captureRendererCrash, loadStateForRenderer } = await import('../server/state-store.ts')
    const workspacePath = 'D:/crash-history-merge'
    const makeHistoryEntry = (index: number) => ({
      id: `crash-merge-history-${index}`,
      title: `Archived session ${index}`,
      sessionId: `crash-merge-session-${index}`,
      provider: 'codex' as const,
      model: 'gpt-5.5',
      workspacePath,
      messageCount: 1,
      messages: [
        {
          id: `crash-merge-history-message-${index}`,
          role: 'assistant' as const,
          content: `archived answer ${index}`,
          createdAt: new Date(Date.UTC(2026, 6, 1, 10, index)).toISOString(),
        },
      ],
      archivedAt: new Date(Date.UTC(2026, 6, 1, 10, index)).toISOString(),
    })

    const state = createDefaultState(workspacePath)
    state.sessionHistory = [makeHistoryEntry(3), makeHistoryEntry(2), makeHistoryEntry(1)]
    await saveState(state)

    // Simulate the renderer crash payload: live chat content survives, but the
    // history index arrives truncated to its most recent entry only.
    const crashState = createDefaultState(workspacePath)
    const crashCard = getFirstCard(crashState)
    assert.ok(crashCard, 'expected a default card to exist in the first column')
    crashCard.messages = [
      {
        id: 'crash-merge-live-message',
        role: 'user',
        content: 'The board just went blank.',
        createdAt: new Date('2026-07-04T06:30:00.000Z').toISOString(),
      },
    ]
    crashState.sessionHistory = [makeHistoryEntry(3)]

    const recentCrash = await captureRendererCrash({
      source: 'react-boundary',
      message: 'RangeError: invalid array length',
      stack: 'RangeError: invalid array length',
      state: crashState,
    })
    assert.ok(recentCrash, 'renderer crash capture should persist recovery metadata')

    const loaded = await loadStateForRenderer()
    const persistedIds = loaded.state.sessionHistory.map((entry) => entry.id)
    assert.ok(persistedIds.includes('crash-merge-history-3'), 'entry present in the crash state should survive')
    assert.ok(persistedIds.includes('crash-merge-history-2'), 'entry missing from the crash state must be merged back from disk')
    assert.ok(persistedIds.includes('crash-merge-history-1'), 'entry missing from the crash state must be merged back from disk')
    assert.ok(
      persistedIds.indexOf('crash-merge-history-3') < persistedIds.indexOf('crash-merge-history-2'),
      'entries from the crash state should stay ahead of merged-back older entries',
    )
  })

  it('captureRendererCrash keeps the merged history bounded by the per-workspace cap', async () => {
    const { saveState, captureRendererCrash, loadStateForRenderer } = await import('../server/state-store.ts')
    const { maxSessionHistoryPerWorkspace } = await import('../shared/default-state.ts')
    const workspacePath = 'D:/crash-history-cap'
    const makeHistoryEntry = (index: number) => ({
      id: `crash-cap-history-${index}`,
      title: `Archived session ${index}`,
      provider: 'codex' as const,
      model: 'gpt-5.5',
      workspacePath,
      messageCount: 1,
      messages: [
        {
          id: `crash-cap-history-message-${index}`,
          role: 'assistant' as const,
          content: `archived answer ${index}`,
          createdAt: new Date(Date.UTC(2026, 5, 1, 8, 0, index)).toISOString(),
        },
      ],
      archivedAt: new Date(Date.UTC(2026, 5, 1, 8, 0, index)).toISOString(),
    })

    const overCap = maxSessionHistoryPerWorkspace + 5
    const state = createDefaultState(workspacePath)
    state.sessionHistory = Array.from({ length: overCap }, (_, index) => makeHistoryEntry(overCap - index))
    await saveState(state)

    const crashState = createDefaultState(workspacePath)
    const crashCard = getFirstCard(crashState)
    assert.ok(crashCard, 'expected a default card to exist in the first column')
    crashCard.messages = [
      {
        id: 'crash-cap-live-message',
        role: 'user',
        content: 'Crash while archiving.',
        createdAt: new Date('2026-07-04T06:31:00.000Z').toISOString(),
      },
    ]
    crashState.sessionHistory = [makeHistoryEntry(overCap)]

    await captureRendererCrash({
      source: 'react-boundary',
      message: 'RangeError: invalid array length',
      stack: 'RangeError: invalid array length',
      state: crashState,
    })

    const loaded = await loadStateForRenderer()
    const workspaceEntries = loaded.state.sessionHistory.filter(
      (entry) => entry.workspacePath.toLowerCase() === workspacePath.toLowerCase(),
    )
    assert.ok(
      workspaceEntries.length <= maxSessionHistoryPerWorkspace,
      `merged history should stay within ${maxSessionHistoryPerWorkspace} entries per workspace, got ${workspaceEntries.length}`,
    )
    const capHistoryIds = workspaceEntries
      .map((entry) => entry.id)
      .filter((id) => id.startsWith('crash-cap-history-'))
    assert.equal(
      capHistoryIds[0],
      `crash-cap-history-${overCap}`,
      'the newest entry from the crash state should stay ahead of merged-back entries',
    )
  })

  it('recent crash recovery stays isolated to the current desktop runtime kind', async () => {
    process.env.CHILL_VIBE_RUNTIME_KIND = 'dev'

    const { saveState, captureRendererCrash, loadStateForRenderer } = await import('../server/state-store.ts')
    const state = createDefaultState('D:/crash-runtime-isolation')
    const firstCard = getFirstCard(state)
    assert.ok(firstCard, 'expected a default card to exist in the first column')
    firstCard.messages = [
      {
        id: 'msg-user-runtime',
        role: 'user',
        content: 'Keep this crash recovery inside the dev runtime only.',
        createdAt: new Date('2026-04-13T00:15:00.000Z').toISOString(),
      },
    ]

    await saveState(state)

    const recentCrash = await captureRendererCrash({
      source: 'react-boundary',
      message: 'ReferenceError: sessionHistory is not defined',
      stack: 'ReferenceError: sessionHistory is not defined',
      state,
    })

    assert.equal(recentCrash?.runtimeKind, 'dev')

    process.env.CHILL_VIBE_RUNTIME_KIND = 'release'
    const releaseLoaded = await loadStateForRenderer()
    assert.equal(
      releaseLoaded.recovery.recentCrash,
      null,
      'release runtime should ignore dev crash recovery markers even when the data dir is shared',
    )

    process.env.CHILL_VIBE_RUNTIME_KIND = 'dev'
    const devLoaded = await loadStateForRenderer()
    assert.equal(devLoaded.recovery.recentCrash?.runtimeKind, 'dev')
    assert.equal(devLoaded.recovery.recentCrash?.sessionHistoryEntryIds.length, 1)
  })

  it('preserves a live child with only parent linkage across restart for reflection eligibility', async () => {
    const { saveState, loadStateForRenderer } = await import('../server/state-store.ts')
    const state = createDefaultState('D:/reflection')
    const card = createCard()
    card.parentCardId = 'parent'
    card.messages = [{ id: 'q', role: 'user', content: 'Child task', createdAt: new Date().toISOString() }]
    const column = state.columns[0]!
    column.cards = { [card.id]: card }
    column.layout = createPane([card.id], card.id)
    await saveState(state)
    const restored = (await loadStateForRenderer()).state.columns[0]!.cards[card.id]
    assert.equal(restored?.parentCardId, 'parent')
  })

  it('preserves child identity and reflection markers through disk and lightweight previews', async () => {
    const { saveState, loadStateForRenderer, loadSessionHistoryEntry } = await import('../server/state-store.ts')
    const state = createDefaultState('D:/reflection')
    const createdAt = new Date().toISOString()
    state.sessionHistory = [{
      id: 'child', title: 'Task', provider: 'codex', model: 'gpt-5.5',
      workspacePath: 'D:/reflection', archivedAt: createdAt, spawnedByAgent: true,
      messages: [{ id: 'r', role: 'user', createdAt, content: 'Check again',
        meta: { sendOrigin: 'reflection', extra: 'not for preview' } }],
    }]
    await saveState(state)
    const preview = (await loadStateForRenderer()).state.sessionHistory[0]!
    const { entry } = await loadSessionHistoryEntry({ entryId: 'child' })
    assert.equal(entry.spawnedByAgent, true)
    assert.equal(preview.spawnedByAgent, true)
    assert.deepEqual(preview.messages[0]?.meta, { sendOrigin: 'reflection' })
    assert.equal(entry.messages[0]?.meta?.sendOrigin, 'reflection')
    assert.equal(entry.messages[0]?.content, 'Check again')
  })

  it('loadStateForRenderer keeps only a lightweight archived-session payload while full restore data stays available on demand', async () => {
    const { saveState, loadStateForRenderer, loadSessionHistoryEntry } = await import('../server/state-store.ts')
    const state = createDefaultState('D:/history-renderer-trim')

    state.sessionHistory = [
      {
        id: 'history-trim-1',
        title: 'Archived release investigation',
        sessionId: 'history-trim-session-1',
        provider: 'codex',
        model: 'gpt-5.5',
        workspacePath: 'D:/history-renderer-trim',
        messageCount: 12,
        messages: Array.from({ length: 12 }, (_, index) => ({
          id: `history-trim-message-${index + 1}`,
          role: index % 2 === 0 ? ('user' as const) : ('assistant' as const),
          content: `Archived renderer trim message ${index + 1}`,
          createdAt: new Date(Date.UTC(2026, 3, 11, 6, 0, index)).toISOString(),
          meta: index === 11
            ? {
                provider: 'codex',
                kind: 'command',
                itemId: 'history-trim-command',
                structuredData: JSON.stringify({
                  type: 'activity',
                  itemId: 'history-trim-command',
                  kind: 'command',
                  status: 'completed',
                  command: 'pnpm test',
                  output: 'trim me',
                  exitCode: 0,
                }),
              }
            : undefined,
        })),
        archivedAt: new Date('2026-04-11T06:20:00.000Z').toISOString(),
      },
    ]

    await saveState(state)

    const loaded = await loadStateForRenderer()
    const archivedEntry = loaded.state.sessionHistory[0]

    assert.ok(archivedEntry, 'expected archived session history to be returned to the renderer')
    assert.equal(archivedEntry?.messageCount, 12)
    assert.ok(
      (archivedEntry?.messages.length ?? 12) < 12,
      'renderer startup payload should not hydrate the full archived transcript',
    )
    assert.ok(
      archivedEntry?.messages.every((message) => message.meta === undefined),
      'renderer preview payload should drop structured archived message metadata',
    )

    const restored = await loadSessionHistoryEntry({ entryId: 'history-trim-1' })
    assert.equal(restored.entry.messageCount, 12)
    assert.equal(restored.entry.messages.length, 12)
    assert.match(restored.entry.messages[11]?.meta?.structuredData ?? '', /"command":"pnpm test"/)
  })

  it('folds archived turn usage into usageTotals before stripping message meta for the renderer', async () => {
    const { saveState, loadStateForRenderer } = await import('../server/state-store.ts')
    const state = createDefaultState('D:/history-usage-backfill')

    state.sessionHistory = [
      {
        id: 'history-usage-1',
        title: 'Archived before usage totals existed',
        provider: 'codex',
        model: 'gpt-5.5',
        workspacePath: 'D:/history-usage-backfill',
        messageCount: 3,
        messages: [
          {
            id: 'history-usage-message-1',
            role: 'user' as const,
            content: 'question',
            createdAt: new Date(Date.UTC(2026, 3, 11, 6, 0, 0)).toISOString(),
          },
          {
            id: 'history-usage-message-2',
            role: 'assistant' as const,
            content: 'answer',
            createdAt: new Date(Date.UTC(2026, 3, 11, 6, 0, 1)).toISOString(),
            meta: {
              turnUsageUsed: '12000',
              turnUsageSize: '200000',
              turnUsageInput: '9000',
              turnUsageOutput: '3000',
              turnUsageCostUsd: '0.2',
            },
          },
          {
            id: 'history-usage-message-3',
            role: 'assistant' as const,
            content: 'answer 2',
            createdAt: new Date(Date.UTC(2026, 3, 11, 6, 0, 2)).toISOString(),
            meta: {
              turnUsageUsed: '30000',
              turnUsageSize: '200000',
              turnUsageInput: '25000',
              turnUsageOutput: '4000',
            },
          },
        ],
        archivedAt: new Date('2026-04-11T06:20:00.000Z').toISOString(),
      },
    ]

    await saveState(state)

    const loaded = await loadStateForRenderer()
    const totals = loaded.state.sessionHistory[0]?.usageTotals

    assert.ok(totals, 'legacy archived entries should get usage totals backfilled from their full transcript')
    assert.equal(totals?.turns, 2)
    assert.equal(totals?.input, 34000)
    assert.equal(totals?.output, 7000)
    assert.equal(totals?.peakUsed, 30000)
    assert.equal(totals?.peakSize, 200000)
    assert.ok(Math.abs((totals?.costUsd ?? 0) - 0.2) < 1e-9)
  })

  // 症状：归档会话的 token / 花费只在归档发生的那次运行里看得到，重启后从统计卡上消失，
  //   并被计进「其中 N 段无用量记录」——正是 usageTotals 这个字段要根除的状态。
  // 根因：normalizePersistedSessionHistoryEntry 是逐字段重建的，漏掉 usageTotals 就等于删掉。
  //   它在读盘路径上会跑两次，而此时消息已被裁成预览、meta 已剥离，补算路径救不回来。
  // 为什么上面那条测试挡不住：它喂的是「没有 usageTotals 但转录完整」的老条目，走的是补算分支。
  it('keeps usageTotals across a save/load round trip even after the transcript is trimmed to a preview', async () => {
    const { saveState, loadStateForRenderer } = await import('../server/state-store.ts')
    const state = createDefaultState('D:/history-usage-roundtrip')

    state.sessionHistory = [
      {
        id: 'history-usage-roundtrip-1',
        title: 'Archived with usage already folded in',
        provider: 'claude',
        model: 'claude-sonnet-5',
        workspacePath: 'D:/history-usage-roundtrip',
        messageCount: 30,
        // 30 条足以触发 sidecar 裁剪：state.json 里只留预览，meta 被剥掉，
        // 于是 renderSessionHistoryForRenderer 的补算分支不成立，只能靠字段本身活下来。
        messages: Array.from({ length: 30 }, (_, index) => ({
          id: `history-usage-roundtrip-message-${index + 1}`,
          role: index % 2 === 0 ? ('user' as const) : ('assistant' as const),
          content: `Archived roundtrip message ${index + 1}`,
          createdAt: new Date(Date.UTC(2026, 3, 13, 9, 0, index)).toISOString(),
        })),
        usageTotals: {
          input: 10,
          output: 20,
          cacheRead: 44970,
          cacheCreation: 0,
          turns: 1,
          peakUsed: 45000,
          peakSize: 200000,
          costUsd: 1.25,
        },
        archivedAt: new Date('2026-04-13T09:20:00.000Z').toISOString(),
      },
    ]

    await saveState(state)

    const loaded = await loadStateForRenderer()
    const entry = loaded.state.sessionHistory[0]

    assert.equal(entry?.messagesPreview, true, 'expected the transcript to be trimmed to a preview')
    assert.ok(entry?.usageTotals, 'usageTotals must survive persistence once the transcript is gone')
    assert.equal(entry?.usageTotals?.input, 10)
    assert.equal(entry?.usageTotals?.output, 20)
    assert.equal(entry?.usageTotals?.cacheRead, 44970)
    assert.equal(entry?.usageTotals?.turns, 1)
    assert.equal(entry?.usageTotals?.peakUsed, 45000)
    assert.equal(entry?.usageTotals?.peakSize, 200000)
    assert.ok(Math.abs((entry?.usageTotals?.costUsd ?? 0) - 1.25) < 1e-9)
  })

  it('saveState writes archived session bodies to sidecar files and keeps state.json lightweight', async () => {
    const { saveState, loadStateForRenderer, loadSessionHistoryEntry } = await import('../server/state-store.ts')
    const state = createDefaultState('D:/history-sidecar')
    const largeStructuredOutput = 'x'.repeat(100_000)

    state.sessionHistory = [
      {
        id: 'history-sidecar-1',
        title: 'Archived sidecar target',
        sessionId: 'history-sidecar-session-1',
        provider: 'codex',
        model: 'gpt-5.5',
        workspacePath: 'D:/history-sidecar',
        messageCount: 30,
        messages: Array.from({ length: 30 }, (_, index) => ({
          id: `history-sidecar-message-${index + 1}`,
          role: index % 2 === 0 ? ('user' as const) : ('assistant' as const),
          content: `Archived sidecar message ${index + 1}`,
          createdAt: new Date(Date.UTC(2026, 3, 12, 8, 0, index)).toISOString(),
          meta: index === 29
            ? {
                provider: 'codex',
                kind: 'command',
                structuredData: JSON.stringify({
                  itemId: 'history-sidecar-command',
                  status: 'completed',
                  command: 'node big-output.js',
                  output: largeStructuredOutput,
                  exitCode: 0,
                }),
              }
            : undefined,
        })),
        archivedAt: new Date('2026-04-12T08:20:00.000Z').toISOString(),
      },
    ]

    await saveState(state)

    const stateContent = await readFile(path.join(tmpDir, 'state.json'), 'utf8')
    assert.equal(
      stateContent.includes(largeStructuredOutput),
      false,
      'main state.json should not keep full archived message bodies or large structured output',
    )

    const sidecarDir = path.join(tmpDir, 'session-history')
    const sidecarFiles = await readdir(sidecarDir)
    assert.equal(sidecarFiles.length, 1, 'expected one archived session sidecar file')

    const sidecarContent = await readFile(path.join(sidecarDir, sidecarFiles[0]!), 'utf8')
    assert.ok(
      sidecarContent.includes('Archived sidecar message 30'),
      'sidecar should keep the full archived transcript',
    )

    const rendererLoaded = await loadStateForRenderer()
    assert.equal(rendererLoaded.state.sessionHistory[0]?.messageCount, 30)
    assert.ok(
      (rendererLoaded.state.sessionHistory[0]?.messages.length ?? 30) < 30,
      'renderer state should receive only the lightweight archived-session preview',
    )

    const restored = await loadSessionHistoryEntry({ entryId: 'history-sidecar-1' })
    assert.equal(restored.entry.messages.length, 30)
    assert.equal(restored.entry.messages[29]?.content, 'Archived sidecar message 30')
  })

  it('loadSessionHistoryEntry compacts oversized legacy sidecar transcripts before returning them to the renderer', async () => {
    const { loadSessionHistoryEntry } = await import('../server/state-store.ts')
    const totalMessages = 1200
    const giantCommandOutput = 'command-output-'.repeat(20_000)
    const giantToolSummary = 'tool-summary-'.repeat(20_000)

    // Simulate a sidecar archived by an older build: full transcript, giant
    // structured payloads, written straight to disk without today's compaction.
    const legacyEntry = {
      id: 'history-oversized-1',
      title: 'Legacy oversized archive',
      sessionId: 'history-oversized-session-1',
      provider: 'codex',
      model: 'gpt-5.5',
      workspacePath: 'D:/history-oversized',
      messageCount: totalMessages,
      messages: Array.from({ length: totalMessages }, (_, index) => ({
        id: `history-oversized-message-${index + 1}`,
        role: index % 2 === 0 ? 'user' : 'assistant',
        content: `Legacy oversized message ${index + 1}`,
        createdAt: new Date(Date.UTC(2026, 3, 13, 8, 0, 0, index)).toISOString(),
        meta:
          index === totalMessages - 2
            ? {
                provider: 'codex',
                kind: 'command',
                structuredData: JSON.stringify({
                  itemId: 'history-oversized-command',
                  kind: 'command',
                  status: 'completed',
                  command: 'node big-output.js',
                  output: giantCommandOutput,
                  exitCode: 0,
                }),
              }
            : index === totalMessages - 1
              ? {
                  provider: 'codex',
                  kind: 'tool',
                  structuredData: JSON.stringify({
                    itemId: 'history-oversized-tool',
                    kind: 'tool',
                    status: 'completed',
                    summary: giantToolSummary,
                  }),
                }
              : undefined,
      })),
      archivedAt: new Date('2026-04-13T08:20:00.000Z').toISOString(),
    }

    const sidecarDir = path.join(tmpDir, 'session-history')
    await mkdir(sidecarDir, { recursive: true })
    const sidecarPath = path.join(sidecarDir, 'history-oversized-1.json')
    await writeFile(sidecarPath, `${JSON.stringify(legacyEntry, null, 2)}\n`, 'utf8')

    const restored = await loadSessionHistoryEntry({ entryId: 'history-oversized-1' })

    assert.equal(
      restored.entry.messages.length,
      500,
      'restore payload should be capped like live cards instead of shipping the full transcript across IPC',
    )
    assert.equal(
      restored.entry.messages[restored.entry.messages.length - 1]?.id,
      `history-oversized-message-${totalMessages}`,
      'capping should keep the newest messages',
    )
    assert.equal(restored.entry.messageCount, totalMessages, 'messageCount should still report the archived total')

    const commandMeta = restored.entry.messages[restored.entry.messages.length - 2]?.meta
    assert.ok(commandMeta?.structuredData, 'command message should keep structured data')
    assert.ok(
      (commandMeta?.structuredData?.length ?? 0) < 10_000,
      'giant command output should be truncated in the restore payload',
    )
    const commandPayload = JSON.parse(commandMeta?.structuredData ?? '{}') as { command?: string; output?: string }
    assert.equal(commandPayload.command, 'node big-output.js')
    assert.match(commandPayload.output ?? '', /omitted/)

    const toolMeta = restored.entry.messages[restored.entry.messages.length - 1]?.meta
    assert.ok(toolMeta?.structuredData, 'tool message should keep structured data')
    assert.ok(
      (toolMeta?.structuredData?.length ?? 0) < 10_000,
      'giant tool payloads without a top-level output/content string must also be truncated',
    )
    assert.doesNotThrow(
      () => JSON.parse(toolMeta?.structuredData ?? ''),
      'truncated tool payload must stay valid JSON',
    )

    const sidecarAfter = await readFile(sidecarPath, 'utf8')
    assert.ok(
      sidecarAfter.includes(giantCommandOutput),
      'the on-disk sidecar archive must keep the full transcript untouched',
    )
  })

  it('saveState does not hydrate or rewrite unchanged archived sidecars for lightweight preview saves', async () => {
    const { saveState, loadState } = await import('../server/state-store.ts')
    const { stat } = await import('node:fs/promises')
    const state = createDefaultState('D:/history-preview-save')

    state.sessionHistory = [
      {
        id: 'history-preview-unchanged-1',
        title: 'Archived unchanged sidecar',
        sessionId: 'history-preview-session-1',
        provider: 'codex',
        model: 'gpt-5.5',
        workspacePath: 'D:/history-preview-save',
        messageCount: 12,
        messages: Array.from({ length: 12 }, (_, index) => ({
          id: `history-preview-message-${index + 1}`,
          role: index % 2 === 0 ? ('user' as const) : ('assistant' as const),
          content: `Archived preview save message ${index + 1}`,
          createdAt: new Date(Date.UTC(2026, 3, 12, 9, 0, index)).toISOString(),
        })),
        archivedAt: new Date('2026-04-12T09:20:00.000Z').toISOString(),
      },
    ]

    await saveState(state)

    const sidecarDir = path.join(tmpDir, 'session-history')
    const [sidecarFile] = await readdir(sidecarDir)
    assert.ok(sidecarFile, 'expected an archived session sidecar file')
    const sidecarPath = path.join(sidecarDir, sidecarFile)
    const before = await stat(sidecarPath)

    await new Promise((resolve) => setTimeout(resolve, 50))

    const rendererPreview = structuredClone(state)
    rendererPreview.columns[0]!.title = 'Updated after unchanged preview save'
    rendererPreview.sessionHistory = [
      {
        ...rendererPreview.sessionHistory[0]!,
        messageCount: 12,
        messagesPreview: true,
        messages: rendererPreview.sessionHistory[0]!.messages.slice(0, 2),
      },
    ]

    await saveState(rendererPreview)

    const after = await stat(sidecarPath)
    assert.equal(
      after.mtimeMs,
      before.mtimeMs,
      'routine renderer preview saves should not rewrite unchanged full session-history sidecars',
    )

    const loaded = await loadState()
    assert.equal(loaded.columns[0]?.title, 'Updated after unchanged preview save')
    assert.equal(loaded.sessionHistory[0]?.messages.length, 12)
    assert.equal(loaded.sessionHistory[0]?.messages[11]?.content, 'Archived preview save message 12')
  })

  it('loadState keeps renderer-updated history metadata while hydrating preview messages from sidecar', async () => {
    const { saveState, loadState } = await import('../server/state-store.ts')
    const state = createDefaultState('D:/history-preview-metadata')

    state.sessionHistory = [
      {
        id: 'history-preview-metadata-1',
        title: 'Original archived title',
        sessionId: 'history-preview-metadata-session-1',
        provider: 'codex',
        model: 'gpt-5.5',
        workspacePath: 'D:/history-preview-metadata',
        messageCount: 12,
        messages: Array.from({ length: 12 }, (_, index) => ({
          id: `history-preview-metadata-message-${index + 1}`,
          role: index % 2 === 0 ? ('user' as const) : ('assistant' as const),
          content: `Archived preview metadata message ${index + 1}`,
          createdAt: new Date(Date.UTC(2026, 3, 12, 10, 0, index)).toISOString(),
        })),
        archivedAt: new Date('2026-04-12T10:20:00.000Z').toISOString(),
      },
    ]

    await saveState(state)

    const rendererPreview = structuredClone(state)
    rendererPreview.sessionHistory = [
      {
        ...rendererPreview.sessionHistory[0]!,
        title: 'Renderer renamed archived title',
        messageCount: 12,
        messagesPreview: true,
        messages: rendererPreview.sessionHistory[0]!.messages.slice(0, 2),
      },
    ]

    await saveState(rendererPreview)

    const loaded = await loadState()
    assert.equal(loaded.sessionHistory[0]?.title, 'Renderer renamed archived title')
    assert.equal(loaded.sessionHistory[0]?.messagesPreview, undefined)
    assert.equal(loaded.sessionHistory[0]?.messages.length, 12)
    assert.equal(loaded.sessionHistory[0]?.messages[11]?.content, 'Archived preview metadata message 12')
  })

  it('saveState preserves full archived session transcripts when the renderer only sends lightweight history previews', async () => {
    const { saveState, loadState } = await import('../server/state-store.ts')
    const state = createDefaultState('D:/history-save-merge')

    state.sessionHistory = [
      {
        id: 'history-merge-1',
        title: 'Archived merge target',
        sessionId: 'history-merge-session-1',
        provider: 'codex',
        model: 'gpt-5.5',
        workspacePath: 'D:/history-save-merge',
        messageCount: 10,
        messages: Array.from({ length: 10 }, (_, index) => ({
          id: `history-merge-message-${index + 1}`,
          role: index % 2 === 0 ? ('assistant' as const) : ('user' as const),
          content: `Archived save merge message ${index + 1}`,
          createdAt: new Date(Date.UTC(2026, 3, 11, 7, 0, index)).toISOString(),
        })),
        archivedAt: new Date('2026-04-11T07:20:00.000Z').toISOString(),
      },
    ]

    await saveState(state)

    const rendererPreview = structuredClone(state)
    rendererPreview.columns[0].title = 'Updated after lightweight save'
    rendererPreview.sessionHistory = [
      {
        ...rendererPreview.sessionHistory[0]!,
        messageCount: 10,
        messages: rendererPreview.sessionHistory[0]!.messages.slice(0, 2).map((message) => ({
          id: message.id,
          role: message.role,
          content: message.content,
          createdAt: message.createdAt,
        })),
      },
    ]

    await saveState(rendererPreview)

    const loaded = await loadState()
    assert.equal(loaded.columns[0].title, 'Updated after lightweight save')
    assert.equal(loaded.sessionHistory[0]?.messageCount, 10)
    assert.equal(
      loaded.sessionHistory[0]?.messages.length,
      10,
      'saving renderer previews should preserve the full archived transcript on disk',
    )
    assert.equal(loaded.sessionHistory[0]?.messages[9]?.content, 'Archived save merge message 10')
  })

  it('reconnects only a matching background stream after renderer reload', async () => {
    const { saveState, loadStateForRenderer } = await import('../server/state-store.ts')
    const state = createDefaultState('D:/reload')
    const card = getFirstCard(state)!
    Object.assign(card, { status: 'streaming', streamId: 'live', sessionId: 'session' })
    await saveState(state)
    const loaded = await loadStateForRenderer((owner, id) => owner === card.id && id === 'live')
    assert.equal(getFirstCard(loaded.state)?.streamId, 'live')
    assert.equal(getFirstCard(loaded.state)?.status, 'streaming')
    assert.equal(loaded.recovery.interruptedSessions, null)
    assert.equal(getFirstCard((await loadStateForRenderer(() => false)).state)?.status, 'idle')
  })

  it('loadStateForRenderer exposes interrupted running sessions for startup recovery', async () => {
    const { saveState, loadStateForRenderer } = await import('../server/state-store.ts')
    const state = createDefaultState('D:/resume-recovery')
    const firstCard = getFirstCard(state)
    assert.ok(firstCard, 'expected a default card to exist in the first column')

    firstCard.status = 'streaming'
    firstCard.streamId = 'stream-interrupted-1'
    firstCard.sessionId = 'session-interrupted-1'
    firstCard.title = 'Resume me'
    firstCard.messages = [
      {
        id: 'msg-command',
        role: 'assistant',
        content: '',
        meta: {
          kind: 'command',
          provider: firstCard.provider,
          structuredData: JSON.stringify({
            itemId: 'cmd-1',
            status: 'in_progress',
            command: 'rg -n "resume"',
            output: '',
            exitCode: null,
          }),
        },
        createdAt: new Date('2026-04-11T05:59:30.000Z').toISOString(),
      },
      {
        id: 'msg-user',
        role: 'user',
        content: 'Keep going.',
        meta: attachImagesToMessageMeta([
          {
            id: 'image-1',
            fileName: 'repro.png',
            mimeType: 'image/png',
            sizeBytes: 2048,
          },
        ]),
        createdAt: new Date('2026-04-11T06:00:00.000Z').toISOString(),
      },
    ]

    await saveState(state)

    const loaded = await loadStateForRenderer()
    const loadedFirstCard = getFirstCard(loaded.state)

    assert.ok(loadedFirstCard, 'expected the recovered state to keep the original card')
    assert.equal(
      loadedFirstCard.status,
      'idle',
      'interrupted cards should render as idle until the user explicitly resumes them',
    )
    assert.equal(
      loadedFirstCard.streamId,
      undefined,
      'interrupted cards should not keep an active stream id before the user resumes them',
    )
    assert.match(
      loadedFirstCard.messages[0]?.meta?.structuredData ?? '',
      /"status":"declined"/,
      'interrupted in-progress command blocks should stop rendering as actively running on startup',
    )

    assert.equal(loaded.recovery.interruptedSessions?.entries.length, 1)
    assert.deepEqual(loaded.recovery.interruptedSessions?.entries[0], {
      columnId: state.columns[0]?.id,
      cardId: firstCard.id,
      title: 'Resume me',
      provider: firstCard.provider,
      sessionId: 'session-interrupted-1',
      recoverable: true,
      resumeMode: 'resume',
      resumePrompt: '',
      resumeAttachments: [],
      interruptedAgents: [],
    })
  })

  it('loadStateForRenderer records sub-agents that were running at shutdown and settles their panel', async () => {
    const { saveState, loadStateForRenderer } = await import('../server/state-store.ts')
    const state = createDefaultState('D:/resume-recovery-agents')
    const firstCard = getFirstCard(state)
    assert.ok(firstCard)
    firstCard.provider = 'claude'
    firstCard.status = 'streaming'
    firstCard.streamId = 'stream-agents-1'
    firstCard.sessionId = 'session-agents-1'
    firstCard.messages = [
      {
        id: 'msg-agents',
        role: 'assistant',
        content: '',
        meta: {
          kind: 'agents',
          provider: 'claude',
          structuredData: JSON.stringify({
            itemId: 'agents-1',
            kind: 'agents',
            status: 'completed',
            view: 'status',
            agents: [
              { threadId: 'agent-a', nickname: 'scout', status: 'running', message: 'reading files' },
              { threadId: 'agent-b', nickname: 'done', status: 'completed' },
            ],
          }),
        },
        createdAt: new Date('2026-10-25T05:59:30.000Z').toISOString(),
      },
    ]

    await saveState(state)
    const loaded = await loadStateForRenderer()

    assert.deepEqual(loaded.recovery.interruptedSessions?.entries[0]?.interruptedAgents, [
      { threadId: 'agent-a', nickname: 'scout', message: 'reading files' },
    ])
    const snapshot = JSON.parse(getFirstCard(loaded.state)?.messages[0]?.meta?.structuredData ?? '{}')
    assert.deepEqual(snapshot.agents.map((agent: { status: string }) => agent.status), ['interrupted', 'completed'])
  })

  // 2026-11-30 用户报「重开后继续派了很多子 agent 的任务，子 agent 接不上」：主回合早已答完（卡 idle），
  // 只剩后台子 agent 在跑，关 IDE 把它们一起杀了。旧口径只看 streaming 卡，这类卡进不了恢复名单，
  // 模型拿不到 agent id，只能靠 CLI 自产的 stopped 通知瞎猜。
  it('loadStateForRenderer offers to reattach background sub-agents of an idle Claude card', async () => {
    const { saveState, loadStateForRenderer } = await import('../server/state-store.ts')
    const buildState = (mutate: (card: NonNullable<ReturnType<typeof getFirstCard>>) => void) => {
      const state = createDefaultState('D:/resume-recovery-idle-agents')
      const card = getFirstCard(state)
      assert.ok(card)
      card.provider = 'claude'
      card.status = 'idle'
      card.sessionId = 'session-idle-agents-1'
      card.messages = [
        {
          id: 'msg-agents',
          role: 'assistant',
          content: '',
          meta: {
            kind: 'agents',
            provider: 'claude',
            structuredData: JSON.stringify({
              itemId: 'agents-1',
              kind: 'agents',
              status: 'completed',
              view: 'status',
              agents: [{ threadId: 'agent-a', nickname: 'scout', status: 'running', message: 'reading files' }],
            }),
          },
          createdAt: new Date('2026-11-30T05:59:30.000Z').toISOString(),
        },
      ]
      mutate(card)
      return state
    }

    await saveState(buildState(() => {}))
    const loaded = await loadStateForRenderer()
    const entry = loaded.recovery.interruptedSessions?.entries[0]
    assert.deepEqual(entry?.interruptedAgents, [{ threadId: 'agent-a', nickname: 'scout', message: 'reading files' }])
    assert.equal(entry?.recoverable, true)
    assert.equal(entry?.resumeMode, 'resume')
    const snapshot = JSON.parse(getFirstCard(loaded.state)?.messages[0]?.meta?.structuredData ?? '{}')
    assert.deepEqual(snapshot.agents.map((agent: { status: string }) => agent.status), ['interrupted'])

    // 子 agent 都已结束（快照里没有 running）：不拉起，免得凭空多跑一轮。
    await saveState(buildState((card) => {
      card.messages = card.messages.map((message) => ({
        ...message,
        meta: { ...message.meta!, structuredData: (message.meta!.structuredData ?? '').replace('"running"', '"completed"') },
      }))
    }))
    assert.equal((await loadStateForRenderer()).recovery.interruptedSessions, null)

    // Codex 卡不在这次范围内。
    await saveState(buildState((card) => { card.provider = 'codex' }))
    assert.equal((await loadStateForRenderer()).recovery.interruptedSessions, null)
  })

  it('loadStateForRenderer keeps resumable interrupted sessions recoverable after configured default model changes', async () => {
    const { saveState, loadStateForRenderer } = await import('../server/state-store.ts')
    const state = createDefaultState('D:/resume-recovery-model-default')
    const firstCard = getFirstCard(state)
    assert.ok(firstCard, 'expected a default card to exist in the first column')

    firstCard.provider = 'claude'
    firstCard.model = 'claude-opus-4-7'
    firstCard.status = 'streaming'
    firstCard.streamId = 'stream-interrupted-model-default-1'
    firstCard.sessionId = 'session-interrupted-model-default-1'
    firstCard.sessionModel = 'claude-opus-4-7'
    firstCard.title = 'Resume old configured default'
    firstCard.messages = [
      {
        id: 'msg-user',
        role: 'user',
        content: 'Keep working after reopen.',
        createdAt: new Date('2026-04-11T06:10:00.000Z').toISOString(),
      },
    ]
    state.settings.requestModels.claude = 'claude-opus-4-8'

    await saveState(state)

    const loaded = await loadStateForRenderer()

    assert.equal(loaded.recovery.interruptedSessions?.entries.length, 1)
    assert.equal(
      loaded.recovery.interruptedSessions?.entries[0]?.recoverable,
      true,
      'a recorded session that matched the card model at save time should remain directly resumable after the global default changes',
    )
    assert.equal(loaded.recovery.interruptedSessions?.entries[0]?.sessionModel, 'claude-opus-4-7')
    const loadedFirstCard = getFirstCard(loaded.state)
    assert.equal(loadedFirstCard?.model, 'claude-opus-4-7')
    assert.equal(loadedFirstCard?.sessionModel, 'claude-opus-4-7')
  })

  it('loadStateForRenderer keeps retryable pre-session interruptions resumable', async () => {
    const { saveState, loadStateForRenderer } = await import('../server/state-store.ts')
    const state = createDefaultState('D:/resume-recovery-no-session')
    const firstCard = getFirstCard(state)
    assert.ok(firstCard, 'expected a default card to exist in the first column')

    firstCard.status = 'streaming'
    firstCard.streamId = 'stream-interrupted-pre-session-1'
    firstCard.sessionId = undefined
    firstCard.title = 'Retry last message'
    firstCard.messages = [
      {
        id: 'msg-user',
        role: 'user',
        content: 'Retry the last repair step',
        meta: attachImagesToMessageMeta([
          {
            id: 'image-2',
            fileName: 'retry.png',
            mimeType: 'image/png',
            sizeBytes: 4096,
          },
        ]),
        createdAt: new Date('2026-04-11T06:05:00.000Z').toISOString(),
      },
    ]

    await saveState(state)

    const loaded = await loadStateForRenderer()

    assert.equal(loaded.recovery.interruptedSessions?.entries.length, 1)
    assert.deepEqual(loaded.recovery.interruptedSessions?.entries[0], {
      columnId: state.columns[0]?.id,
      cardId: firstCard.id,
      title: 'Retry last message',
      provider: firstCard.provider,
      sessionId: undefined,
      recoverable: true,
      resumeMode: 'retry-last-user-message',
      resumePrompt: 'Retry the last repair step',
      resumeAttachments: [
        {
          id: 'image-2',
          fileName: 'retry.png',
          mimeType: 'image/png',
          sizeBytes: 4096,
        },
      ],
      interruptedAgents: [],
    })
  })

  it('archives all 600 messages on the first sidecar save without truncation', async () => {
    const { saveState } = await import('../server/state-store.ts')
    const state = createDefaultState('D:/history-600')
    state.sessionHistory = [{
      id: 'history-600', title: 'Long archive', sessionId: 'session-600', provider: 'codex',
      model: 'gpt-5', workspacePath: 'D:/history-600', archivedAt: '2026-07-18T00:00:00.000Z',
      messages: Array.from({ length: 600 }, (_, index) => ({
        id: `msg-${index}`, role: index % 2 === 0 ? 'user' as const : 'assistant' as const,
        content: `message-${index}`, createdAt: new Date(1_700_000_000_000 + index).toISOString(),
      })),
    }]

    await saveState(state)
    const sidecarPath = path.join(tmpDir, 'session-history', `${Buffer.from('history-600').toString('base64url')}.json`)
    const archived = JSON.parse(await readFile(sidecarPath, 'utf8'))
    assert.equal(archived.messages.length, 600)
    assert.equal(archived.messages[0]?.content, 'message-0')
    assert.equal(archived.messages[599]?.content, 'message-599')
  })

  it('migrates legacy history without messageCount into a lossless sidecar', async () => {
    const { loadState, saveState, loadSessionHistoryEntry } = await import('../server/state-store.ts')
    const state = createDefaultState('D:/legacy-history')
    const legacyEntry = {
      id: 'legacy-30', title: 'Legacy archive', sessionId: 'legacy-session', provider: 'codex',
      model: 'gpt-5', workspacePath: 'D:/legacy-history', archivedAt: '2026-07-18T00:00:00.000Z',
      messages: Array.from({ length: 30 }, (_, index) => ({
        id: `legacy-msg-${index}`, role: 'user', content: `legacy-${index}`,
        createdAt: new Date(1_700_000_000_000 + index).toISOString(),
      })),
    }
    await writeFile(path.join(tmpDir, 'state.json'), JSON.stringify({ ...state, sessionHistory: [legacyEntry] }), 'utf8')

    const loaded = await loadState()
    await saveState(loaded)
    const restored = await loadSessionHistoryEntry({ entryId: 'legacy-30' })
    assert.equal(restored.entry.messages.length, 30)
    assert.equal(restored.entry.messages[0]?.content, 'legacy-0')
  })

  it('does not let an older queued save overwrite a newer immediate save', async () => {
    const { queueSaveState, saveState, waitForPendingStateWrites, loadState } = await import('../server/state-store.ts')
    const queued = createDefaultState('D:/queued-old')
    queued.settings.language = 'en'
    const immediate = createDefaultState('D:/immediate-new')
    immediate.settings.language = 'zh-CN'

    for (let index = 0; index < 30; index += 1) {
      const stale = structuredClone(queued)
      stale.settings.language = 'en'
      void queueSaveState(stale)
    }
    await saveState(immediate)
    await waitForPendingStateWrites()
    assert.equal((await loadState()).settings.language, 'zh-CN')
  })

  it('explicit reset persists even when replacing a content-rich state', async () => {
    const {
      saveState,
      resetState,
      loadState,
      saveClosedWorkspaceSnapshot,
      loadClosedWorkspaceSnapshot,
    } = await import('../server/state-store.ts')
    const rich = createDefaultState('D:/rich')
    const card = getFirstCard(rich)
    assert.ok(card)
    card.messages = [{ id: 'important', role: 'user', content: 'important content'.repeat(2_000), createdAt: new Date().toISOString() }]
    await saveState(rich)
    await saveClosedWorkspaceSnapshot({
      closeId: 'reset-close-id',
      closedAt: '2026-07-25T10:00:00.000Z',
      column: rich.columns[0]!,
    })

    await resetState()
    const persisted = JSON.parse(
      await readFile(path.join(tmpDir, 'state.json'), 'utf8'),
    ) as ReturnType<typeof createDefaultState>
    assert.equal(persisted.columns.flatMap((column) => Object.values(column.cards)).flatMap((card) => card.messages).length, 0)
    assert.equal((await loadState()).columns.flatMap((column) => Object.values(column.cards)).flatMap((item) => item.messages).length, 0)
    assert.deepEqual(
      await loadClosedWorkspaceSnapshot({ workspacePath: 'D:/rich' }),
      { snapshot: null, legacyEntryIds: [] },
    )
  })

  it('keeps the previous sidecar intact when an atomic replacement fails', async () => {
    const { saveState } = await import('../server/state-store.ts')
    const makeState = (content: string) => {
      const state = createDefaultState('D:/atomic-sidecar')
      state.sessionHistory = [{
        id: 'atomic-entry', title: 'Atomic', sessionId: 'atomic-session', provider: 'codex',
        model: 'gpt-5', workspacePath: 'D:/atomic-sidecar', archivedAt: '2026-07-18T00:00:00.000Z',
        messages: [{ id: content, role: 'user', content, createdAt: '2026-07-18T00:00:00.000Z' }],
      }]
      return state
    }
    await saveState(makeState('old-content'))
    const sidecarPath = path.join(tmpDir, 'session-history', `${Buffer.from('atomic-entry').toString('base64url')}.json`)
    await mkdir(`${sidecarPath}.tmp`)

    await assert.rejects(saveState(makeState('new-content')))
    const content = await readFile(sidecarPath, 'utf8')
    assert.match(content, /old-content/)
    assert.doesNotMatch(content, /new-content/)
  })

  it('preserves per-card and archived sessionHistory profileId across save and reload', async () => {
    const { saveState, loadState, loadStateForRenderer, loadSessionHistoryEntry } = await import('../server/state-store.ts')
    const state = createDefaultState('D:/profile-persist')
    const card = getFirstCard(state)
    assert.ok(card)
    card.profileId = 'relay-alt'
    state.sessionHistory = [
      {
        id: 'pinned-history-entry',
        title: 'Pinned Route Chat',
        sessionId: 'sess-pinned',
        provider: 'claude',
        model: 'claude-sonnet-5-5',
        profileId: 'relay-alt',
        workspacePath: 'D:/profile-persist',
        archivedAt: '2026-12-05T00:00:00.000Z',
        messages: [
          {
            id: 'msg-1',
            role: 'user',
            content: 'Keep my pinned route after restart.',
            createdAt: '2026-12-05T00:00:00.000Z',
          },
        ],
      },
    ]

    await saveState(state)

    const startup = await loadStateForRenderer()
    const startupCard = getFirstCard(startup.state)
    assert.equal(startupCard?.profileId, 'relay-alt')
    assert.equal(startup.state.sessionHistory[0]?.profileId, 'relay-alt')

    const restoredEntry = await loadSessionHistoryEntry({ entryId: 'pinned-history-entry' })
    assert.equal(restoredEntry.entry.profileId, 'relay-alt')

    const full = await loadState()
    const fullCard = getFirstCard(full)
    assert.equal(fullCard?.profileId, 'relay-alt')
    assert.equal(full.sessionHistory[0]?.profileId, 'relay-alt')
  })

  it('does not reset an empty card model when it has a pinned profileId', async () => {
    const { saveState, loadStateForRenderer } = await import('../server/state-store.ts')
    const state = createDefaultState('D:/profile-empty-card')
    state.settings.requestModels.claude = 'claude-sonnet-5-5'
    state.settings.lastModel = { provider: 'claude', model: 'claude-sonnet-5-5' }
    const card = getFirstCard(state)
    assert.ok(card)
    card.provider = 'claude'
    card.model = 'claude-opus-5-5'
    card.profileId = 'relay-alt'
    card.title = ''
    card.draft = ''
    card.messages = []

    await saveState(state)

    const startup = await loadStateForRenderer()
    const startupCard = getFirstCard(startup.state)
    assert.equal(startupCard?.model, 'claude-opus-5-5')
    assert.equal(startupCard?.profileId, 'relay-alt')
  })

})

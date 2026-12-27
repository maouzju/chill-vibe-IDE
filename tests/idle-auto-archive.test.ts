import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { mkdtemp, readFile, readdir, rm, utimes, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { createCard, createDefaultState, createPane, createSessionHistoryEntry } from '../shared/default-state.ts'
import { appStateSchema, type AppState, type ChatCard } from '../shared/schema.ts'
import { getIdleCandidates, runIdleArchiveBatch } from '../src/idle-auto-archive.ts'
import { ideReducer } from '../src/state.ts'
import { saveState, loadStateForRenderer, loadSessionHistoryEntry } from '../server/state-store.ts'
import { persistCompactedCardHistories, loadCompactedCardHistorySnapshot } from '../server/compacted-card-history.ts'
import { hideInternalSessionHistoryEntries, listInternalSessionHistory } from '../server/session-history-catalog.ts'
import * as store from '../server/state-store.ts'
import * as idle from '../src/idle-auto-archive.ts'

// Fixture for a completed archive, not just its private preparation.
const prepareIdleArchive: typeof store.prepareIdleArchive = async (request, dir) => {
  const row = await store.prepareIdleArchive(request, dir)
  if (row && dir) await store.publishIdleArchives([row],dir)
  return row
}
const day = 86_400_000
const now = Date.now()
const fixture = (count = 22) => {
  const state = createDefaultState('D:/Project')
  state.settings.idleArchiveEnabled = true
  const column = state.columns[0]!
  const cards = Array.from({ length: count }, (_, index) => ({
    ...createCard('Chat ' + index), id: 'c' + index,
    messages: [{ id: 'msg' + index, role: 'user' as const, content: 'question ' + index,
      createdAt: new Date(now - index * day).toISOString() }],
  }))
  column.cards = Object.fromEntries(cards.map(card => [card.id, card]))
  column.layout = createPane(cards.map(card => card.id), 'c0')
  return state
}
const ids = (state: AppState) => getIdleCandidates(state, now).map(item => item.card.id).sort()

const temporaryRestore = async (t: TestContext) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'cv-restore-'))
  const before = process.env.CHILL_VIBE_DATA_DIR
  process.env.CHILL_VIBE_DATA_DIR = dir
  t.after(async () => {
    if (before === undefined) delete process.env.CHILL_VIBE_DATA_DIR
    else process.env.CHILL_VIBE_DATA_DIR = before
    await rm(dir, { recursive: true, force: true })
  })
  const state = fixture(1)
  const column = state.columns[0]!
  const workspacePath = column.workspacePath
  const card = structuredClone(column.cards.c0!)
  const cardId = crypto.randomUUID()
  const restore = async (entryId: string) => {
    const { entry } = await loadSessionHistoryEntry({ entryId, restoreCardId: cardId })
    const next = ideReducer(state, {type:'importExternalSession', columnId:column.id, cardId, entry})
    const restored = ideReducer(next, {type:'removeSessionHistory', entryIds:[entryId]})
    const finish = () => store.finishArchiveRestore({kind:'chat',entryId,cardId},dir)
    return { restored, live:restored.columns[0]!.cards[cardId]!, finish }
  }
  return { dir, state, column, card, cardId, workspacePath, restore }
}

for (const kind of ['edits', 'command']) {
  test('lossless restore: ' + kind + ' original survives cleanup, restart, close and re-archive', async t => {
    const {dir, card, cardId, column, workspacePath, restore} = await temporaryRestore(t)
    const data = 'x'.repeat(12_000) + 'hidden-middle' + 'z'.repeat(12_000)
    const structuredData = JSON.stringify({kind, [kind === 'command' ? 'output' : 'patch']: data})
    card.messages[0]!.meta = {kind, structuredData}
    const archived = (await prepareIdleArchive({card, workspacePath, language:'en'}, dir))!
    const {restored, live, finish} = await restore(archived.id)
    assert.ok(!live.messages[0]?.meta?.structuredData?.includes('hidden-middle'))
    await saveState(restored)
    await finish()
    await assert.rejects(loadSessionHistoryEntry({entryId:archived.id}))
    assert.deepEqual(await readdir(path.join(dir,'auto-archive-backups')), [])
    const restarted = (await loadStateForRenderer()).state
    const again = restarted.columns[0]!.cards[cardId]!
    assert.ok(!JSON.stringify(again).includes('hidden-middle'))
    const repeat = (await prepareIdleArchive({card:again,workspacePath,language:'en'}, dir))!
    const backup = JSON.parse(await readFile(path.join(dir,'auto-archive-backups',repeat.id+'.json'),'utf8'))
    assert.ok(backup.messages[0].meta.structuredData === structuredData, 're-archive lost original tool data')
    await saveState(ideReducer(restarted,{type:'closeTab',columnId:column.id,paneId:column.layout.id,
      tabId:cardId, archiveEntryId:'second-close'}))
    const file = path.join(dir,'session-history',Buffer.from('second-close').toString('base64url')+'.json')
    assert.ok(JSON.parse(await readFile(file,'utf8')).messages[0].meta.structuredData === structuredData)
  })
}

test('repeat archive: only the current round transfers to the new tab and survives cleanup', async t => {
  const {dir, card, cardId, workspacePath, restore} = await temporaryRestore(t)
  const message = card.messages[0]!
  const tail = Array.from({length:500}, (_, i) => ({...message, id:'tail-'+i}))
  const prefix = (id:string) => [{...message,id,content:id}, ...tail]
  const batch = {historyKey:'current-round', completed:2, finished:true, results:[{reply:'finished'}]}
  await persistCompactedCardHistories({columns:[{cards:{
    [card.id]:{...card, messages:prefix('stale')},
    [batch.historyKey]:{...card, messages:prefix('current')},
  }}]},dir)
  Object.assign(card, {messages:tail,messageCount:501,messageWindowTrimmed:true,repeatLoopBatch:batch})
  const archived = (await prepareIdleArchive({card,workspacePath,language:'en'}, dir))!
  const {restored, live, finish} = await restore(archived.id)
  await saveState(restored)
  await finish()
  assert.equal(live.repeatLoopBatch?.historyKey, cardId)
  assert.equal((await loadCompactedCardHistorySnapshot(dir,cardId))?.messages[0]?.id, 'current')
  assert.equal((await loadCompactedCardHistorySnapshot(dir,card.id))?.messages[0]?.id, 'stale')
  assert.equal((await loadCompactedCardHistorySnapshot(dir,batch.historyKey))?.messages.length, 1)
})

test('repeat archive: a closed tab references its round, but an already assembled round needs no prefix', () => {
  const state = fixture(1)
  const column = state.columns[0]!
  const card = column.cards.c0!
  state.settings.repeatLoopEnabled = true
  card.repeatLoopActive = true
  card.repeatLoopRemaining = 2
  card.repeatLoopBatch = {historyKey:'second', completed:1, finished:false, results:[{reply:'first'}]}
  card.messageWindowTrimmed = true
  const next = ideReducer(state, {type:'completeRepeatLoopRound', columnId:column.id, cardId:card.id,
    expectedHistoryKey:'second', archiveEntryId:'third', archivedPrefix:[{...card.messages[0]!,id:'earlier'}]})
  assert.equal(next.sessionHistory[0]?.messages[0]?.id, 'earlier')
  assert.equal(next.sessionHistory[0]?.compactedFromCardId, undefined)
  assert.equal(createSessionHistoryEntry(card,column.workspacePath)?.compactedFromCardId, 'second')
})

test('lossless restore: first manual close preserves a command before state compaction', async t => {
  const {dir, card, workspacePath, state, restore} = await temporaryRestore(t)
  const structuredData = JSON.stringify({kind:'command',output:'z'.repeat(12000)+'protected-middle'+'x'.repeat(12000)})
  card.messages[0]!.meta = {kind:'command',structuredData}
  const source = createSessionHistoryEntry(card, workspacePath)!
  state.sessionHistory = [source]
  await saveState(state)
  await store.archiveHistoryEntry(source.id,dir)
  const {restored,live,finish} = await restore(source.id)
  await saveState(restored)
  await finish()
  assert.ok(!(await readFile(path.join(dir,'state.json'),'utf8')).includes('protected-middle'))
  const again = (await prepareIdleArchive({card:live,workspacePath,language:'en'},dir))!
  const text = await readFile(path.join(dir,'auto-archive-backups',again.id+'.json'),'utf8')
  assert.ok(JSON.parse(text).messages[0].meta.structuredData === structuredData)
})

test('explicit deletion clears the idle backup, body and archive registration', async t => {
  const { dir, card, workspacePath } = await temporaryRestore(t)
  const row = (await prepareIdleArchive({ card, workspacePath, language: 'en' }, dir))!
  await store.deleteSessionHistoryEntry({ entryId: row.id, provider: row.provider }, dir)
  assert.deepEqual(await readdir(path.join(dir, 'auto-archive-backups')), [])
  assert.equal(await store.readSessionHistorySidecarEntry(row.id, dir), null)
  assert.ok(!(await readFile(path.join(dir, 'history-archive-index.json'), 'utf8')).includes(row.id))
  const result = await listInternalSessionHistory({ workspacePath, query: '', includeArchived: true, dataDir: dir })
  assert.deepEqual(result.entries, [])
})

test('lossless restore: mismatched data with the right message ID cannot consume either copy', async t => {
  const {dir,card,workspacePath,restore} = await temporaryRestore(t)
  const row = (await prepareIdleArchive({card,workspacePath,language:'en'},dir))!
  const {restored,live,finish} = await restore(row.id)
  live.messages[0]!.content = 'wrong content'
  await saveState(restored)
  await assert.rejects(finish)
  assert.equal((await loadSessionHistoryEntry({entryId:row.id})).entry.messages[0]?.content, 'question 0')
  assert.equal((await readdir(path.join(dir,'auto-archive-backups'))).length, 1)
})

test('lossless restore: missing tool original prevents cleanup even if the preview is saved', async t => {
  const {dir,card,workspacePath,restore} = await temporaryRestore(t)
  card.messages[0]!.meta = {kind:'edits',structuredData:JSON.stringify({patch:'A'.repeat(4200)})}
  const row = (await prepareIdleArchive({card,workspacePath,language:'en'},dir))!
  const {restored,live,finish} = await restore(row.id)
  await saveState(restored)
  const key = live.messages[0]!.meta?.toolOriginalHash
  if (key && /^[a-f0-9]{64}$/.test(key)) await rm(path.join(dir,'message-payloads',key+'.json'))
  await assert.rejects(finish)
  assert.equal((await readdir(path.join(dir,'auto-archive-backups'))).length,1)
})

for (const wakeOnly of [true, false]) {
  test('lossless restore: project history returns pending wake and attachments as unsent drafts, wakeOnly=' + wakeOnly, async t => {
    const {dir,card,workspacePath,state,restore} = await temporaryRestore(t)
    const image = {id:'img', fileName:'pic.png', mimeType:'image/png' as const, sizeBytes:50}
    if (wakeOnly) card.messages = []
    const entry = createSessionHistoryEntry(card, workspacePath) ?? createSessionHistoryEntry(state.columns[0]!.cards.c0!, workspacePath)!
    entry.pendingWake = {prompt:'review later', attachments:[image]}
    entry.messages = card.messages
    entry.messageCount = card.messages.length
    state.sessionHistory = [entry]
    await saveState(state)
    await store.archiveHistoryEntry(entry.id, dir)
    const {restored, live, finish} = await restore(entry.id)
    assert.equal(live.draft, 'review later')
    assert.deepEqual(live.draftAttachments, [image])
    assert.equal(live.wakeTimerActive, false)
    assert.deepEqual(live.queuedSends, [])
    const partial = structuredClone(restored)
    partial.columns[0]!.cards[live.id]!.draftAttachments = []
    await saveState(partial)
    await assert.rejects(finish)
    await saveState(restored)
    await finish()
    assert.equal((await loadStateForRenderer()).state.columns[0]!.cards[live.id]?.draft, 'review later')
    await assert.rejects(loadSessionHistoryEntry({entryId:entry.id}))
  })
}

test('archive browser shows activity, not backup time, handles old entries and excludes hidden sessions', async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'cv-idle-list-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const state = fixture(22)
  const card = state.columns[0]!.cards.c20!
  card.lastViewedAt = now - 9 * day
  const fresh = await prepareIdleArchive({ card, workspacePath: 'D:/First', language: 'en' }, dir)
  assert.equal(fresh?.lastUsedAt, card.lastViewedAt)
  const legacy = { ...fresh, id: 'idle-legacy', workspacePath: 'D:/Other', messages: card.messages, lastUsedAt: undefined }
  const persist = (id: string) => writeFile(path.join(dir, 'session-history', Buffer.from(id).toString('base64url') + '.json'),
    JSON.stringify({ ...legacy, id }))
  await persist(legacy.id)
  await persist('not-automatic')
  const closed = async (archiveOffset = 0) => (await listInternalSessionHistory({
    workspacePath: '*', query: '', archiveOffset, dataDir: dir,
  })).entries
  assert.deepEqual((await closed()).map(e => e.id), ['not-automatic'])
  assert.equal((await closed())[0]?.messages.at(-1)?.createdAt, card.messages[0]!.createdAt)
  assert.ok(!(await closed())[0]?.messages[0]?.content)
  await hideInternalSessionHistoryEntries({ entryId: 'not-automatic', provider: 'codex', dataDir: dir })
  for (let i = 0; i < 55; i++) await persist('closed-' + i)
  const pages = [...await closed(), ...await closed(50)]
  assert.equal(pages.length, 55)
  assert.equal(new Set(pages.map(e => e.id)).size, 55)
  assert.ok(pages.every(e => e.id.startsWith('closed-')))
  const list = async () => (await listInternalSessionHistory({ workspacePath: '*', query: '', idleOnly: true, dataDir: dir })).entries
  const entries = await list()
  assert.equal(entries.length, 2)
  assert.equal(entries.find(e => e.id === fresh!.id)?.lastUsedAt, card.lastViewedAt)
  assert.equal(entries.find(e => e.id === legacy.id)?.messages.at(-1)?.createdAt, card.messages[0]!.createdAt)
  assert.ok(entries.every(e => !e.messages.some(m => m.content)))
  await hideInternalSessionHistoryEntries({ entryId: legacy.id, provider: 'codex', dataDir: dir })
  assert.deepEqual((await list()).map(e => e.id), [fresh!.id])
})

test('docked archive keeps the entire column off the hot path, survives restart and restores hidden cards', async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'cv-docks-'))
  const before = process.env.CHILL_VIBE_DATA_DIR
  process.env.CHILL_VIBE_DATA_DIR = dir
  t.after(async () => {
    if (before === undefined) delete process.env.CHILL_VIBE_DATA_DIR
    else process.env.CHILL_VIBE_DATA_DIR = before
    await rm(dir, { recursive: true, force: true })
  })
  const state = fixture(22)
  const col = state.columns[0]!
  col.docked = true
  col.layout = createPane(['c0'], 'c0')
  col.cards.c1!.draft = 'saved offline draft'
  col.cards.c1!.messages.unshift({ ...col.cards.c1!.messages[0]!, id: 'first-turn' })
  const tool = JSON.stringify({kind:'command',output:'B'.repeat(8_000)})
  col.cards.c1!.messages[0]!.meta = {kind:'command',structuredData:tool}
  col.cards.c1!.unread = true
  col.cards.c0!.automationBoard = { items: [{ cardId: 'c1', lane: 'done', templateId: '', requirement: 'test' }] }
  state.columns = [col, createDefaultState('D:/Live').columns[0]!]
  assert.ok(idle.canArchiveDock(state, col))
  assert.equal(idle.canArchiveDock(state, col, id => id === 'c1'), false)
  col.cards.c1!.backgroundWorkPending = true
  assert.equal(idle.canArchiveDock(state, col), false)
  delete col.cards.c1!.backgroundWorkPending
  const entry = await store.saveDockArchive(col, dir)
  const action = { type: 'archiveDock' as const, entry, column: col }
  const changed = { ...state, columns: [{ ...col, docked: false }, state.columns[1]!] }
  assert.equal(ideReducer(changed, action), changed)
  const archived = ideReducer(state, action)
  assert.equal(archived.columns.length, 1)
  assert.equal(archived.sessionHistory.length, 0)
  await saveState(archived)
  assert.ok(!(await readFile(path.join(dir,'state.json'),'utf8')).includes('saved offline draft'))
  const loaded = (await loadStateForRenderer()).state
  assert.equal(loaded.archivedDocks?.[0]?.key, entry.key)
  const column = await store.loadDockArchive(entry.key, dir)
  const restore = { type: 'restoreDock' as const, key: entry.key, column }
  const restored = ideReducer(loaded, restore)
  assert.equal(restored.archivedDocks?.length, 0)
  const dock = restored.columns.find(c => c.id === col.id)!
  assert.equal(dock.docked, true)
  assert.deepEqual(dock.layout, col.layout)
  assert.equal(dock.cards.c1?.draft, 'saved offline draft')
  assert.equal(dock.cards.c1?.unread, true)
  assert.equal(dock.cards.c0?.automationBoard?.items[0]?.cardId, 'c1')
  assert.equal(ideReducer(restored, restore), restored)
  await assert.rejects(store.finishArchiveRestore({kind:'dock', key:entry.key}, dir))
  const partial = structuredClone(restored)
  partial.columns.find(c => c.id === col.id)!.cards.c1!.messages.shift()
  await saveState(partial)
  await assert.rejects(store.finishArchiveRestore({kind:'dock', key:entry.key}, dir))
  await saveState(restored)
  await store.finishArchiveRestore({kind:'dock', key:entry.key}, dir)
  const savedCard = (await loadStateForRenderer()).state.columns.find(c => c.id === col.id)!.cards.c1!
  assert.ok(savedCard.messages[0]!.meta?.toolOriginalHash)
  const rearchived = (await prepareIdleArchive({card:savedCard,workspacePath:col.workspacePath,language:'en'},dir))!
  const backup = JSON.parse(await readFile(path.join(dir,'auto-archive-backups',rearchived.id+'.json'),'utf8'))
  assert.ok(backup.messages[0].meta.structuredData === tool)
  await assert.rejects(store.loadDockArchive(entry.key,dir))
  await assert.rejects(store.loadDockArchive('../state',dir))
  await writeFile(path.join(dir,'docked-archives',entry.key+'.json'), '{}')
  await assert.rejects(store.loadDockArchive(entry.key,dir))
})

test('restart recovers valid unregistered dock snapshots without reviving restored or corrupt columns', async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'cv-orphan-docks-'))
  const before = process.env.CHILL_VIBE_DATA_DIR
  process.env.CHILL_VIBE_DATA_DIR = dir
  t.after(async () => {
    if (before === undefined) delete process.env.CHILL_VIBE_DATA_DIR
    else process.env.CHILL_VIBE_DATA_DIR = before
    await rm(dir, { recursive: true, force: true })
  })

  const state = fixture(1)
  const archived = structuredClone(state.columns[0]!)
  archived.docked = true
  archived.id = 'orphan-column'
  archived.cards = { orphan: { ...archived.cards.c0!, id: 'orphan' } }
  archived.cards.orphan2 = { ...archived.cards.orphan!, id: 'orphan2' }
  archived.layout = createPane(['orphan', 'orphan2'], 'orphan')
  const entry = await store.saveDockArchive(archived, dir)
  const active = await store.saveDockArchive({ ...state.columns[0]!, docked: true }, dir)
  const cardConflict = await store.saveDockArchive({ ...state.columns[0]!, id: 'other', docked: true }, dir)
  const older = await store.saveDockArchive({ ...archived, title: 'older' }, dir)
  const archiveCardConflict = await store.saveDockArchive({ ...archived, id: 'archive-conflict', title: 'same card' }, dir)
  const cancelled = await store.saveDockArchive({ ...createDefaultState('D:/Cancelled').columns[0]!, docked: true }, dir)
  const folder = path.join(dir, 'docked-archives')
  const corrupt = 'a'.repeat(64)
  await writeFile(path.join(folder, corrupt + '.json'), '{}')
  await store.saveState({ ...state, archivedDocks: [] })
  assert.deepEqual((await loadStateForRenderer()).state.archivedDocks, [])
  const request = path.join(folder, 'recover.json')
  await writeFile(request, JSON.stringify([active.key, cardConflict.key, corrupt, entry.key, older.key, archiveCardConflict.key, entry.key]))

  const recovered = (await loadStateForRenderer()).state
  assert.equal(recovered.archivedDocks?.length, 1)
  assert.equal(recovered.archivedDocks?.[0]?.key, entry.key)
  assert.equal(recovered.archivedDocks?.[0]?.workspacePath, archived.workspacePath)
  const recoveredBody = await store.loadDockArchive(entry.key, dir)
  assert.deepEqual(JSON.parse(JSON.stringify(recoveredBody)), JSON.parse(JSON.stringify(archived)),
    'recovery must expose the exact original chats, not rebuild them from previews')
  assert.equal(Object.values(recoveredBody.cards).reduce((sum, card) => sum + card.messages.length, 0),
    Object.values(archived.cards).reduce((sum, card) => sum + card.messages.length, 0))
  assert.deepEqual((await store.readDockRegistrations(dir)).map(r => r.key), [entry.key])
  assert.equal((await readdir(folder)).includes('recover.json'), false)
  assert.ok((await readdir(folder)).includes(cancelled.key + '.json'))
  assert.equal((await loadStateForRenderer()).state.archivedDocks?.length, 1)

  const partial = { ...archived, cards: { orphan: archived.cards.orphan }, layout: createPane(['orphan'], 'orphan') }
  await store.saveState({ ...recovered, columns: [...recovered.columns, partial], archivedDocks: [] })
  assert.equal((await loadStateForRenderer()).state.archivedDocks?.length, 1)
  await store.saveState({ ...recovered, columns: [...recovered.columns, archived], archivedDocks: [], restoredDockKeys: [entry.key] })
  assert.equal((await loadStateForRenderer()).state.archivedDocks?.length, 0)

  const missingKey = 'b'.repeat(64)
  await writeFile(request, JSON.stringify([missingKey]))
  await loadStateForRenderer()
  await assert.rejects(readFile(request, 'utf8'), { code: 'ENOENT' },
    'a permanently missing archive must not leave an endlessly retried request')
})

test('startup recovery takes priority over an explicit dock repair request', async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'cv-dock-recovery-order-'))
  const before = process.env.CHILL_VIBE_DATA_DIR
  process.env.CHILL_VIBE_DATA_DIR = dir
  t.after(async () => {
    if (before === undefined) delete process.env.CHILL_VIBE_DATA_DIR
    else process.env.CHILL_VIBE_DATA_DIR = before
    await rm(dir, { recursive: true, force: true })
  })

  const state = fixture(1)
  await saveState(state)
  const tempPath = path.join(dir, 'state.tmp.recovery-order')
  await writeFile(tempPath, JSON.stringify(state))
  const now = Date.now()
  await utimes(tempPath, now / 1000 + 2, now / 1000 + 2)
  const archive = structuredClone(state.columns[0]!)
  archive.docked = true
  const entry = await store.saveDockArchive(archive, dir)
  await writeFile(path.join(dir, 'docked-archives', 'recover.json'), JSON.stringify([entry.key]))

  const loaded = await loadStateForRenderer()
  assert.ok(loaded.recovery.startup?.issues.length)
  assert.equal(loaded.state.archivedDocks?.length ?? 0, 0)
  assert.equal(await readFile(path.join(dir, 'docked-archives', 'recover.json'), 'utf8'), JSON.stringify([entry.key]))
})

test('stale saves keep committed dock registrations, but a restore and reset can retire them', async t => {
  const { dir, state } = await temporaryRestore(t)
  const dock = { ...createDefaultState('D:/Archived').columns[0]!, docked: true }
  const entry = await store.saveDockArchive(dock, dir)
  const other = await store.saveDockArchive({ ...createDefaultState('D:/Second').columns[0]!, docked: true }, dir)
  await saveState({ ...state, archivedDocks: [entry] })
  await store.queueSaveState({ ...state, archivedDocks: [other] })
  const keys = async () => (await store.readDockRegistrations(dir)).map(row => row.key)
  assert.deepEqual(await keys(), [other.key, entry.key])
  await saveState(state)
  assert.deepEqual(await keys(), [other.key, entry.key])
  await saveState({ ...state, columns: [...state.columns, dock], archivedDocks: [other], restoredDockKeys: [entry.key] })
  assert.deepEqual(await keys(), [other.key])
  await store.finishArchiveRestore({ kind: 'dock', key: entry.key }, dir)
  await store.saveState({ ...state, archivedDocks: [entry, other] })
  assert.deepEqual(await keys(), [other.key], 'stale save must not re-register a cleaned-up snapshot')
  await store.resetState()
  assert.deepEqual(await keys(), [])
  assert.equal((await loadStateForRenderer()).state.archivedDocks?.length ?? 0, 0)
})

test('manual and idle archives: explicit opt in, indexed body hits, verified long restore and backup cleanup', async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'cv-archive-index-'))
  const before = process.env.CHILL_VIBE_DATA_DIR
  process.env.CHILL_VIBE_DATA_DIR = dir
  t.after(async () => {
    if (before === undefined) delete process.env.CHILL_VIBE_DATA_DIR
    else process.env.CHILL_VIBE_DATA_DIR = before
    await rm(dir, { recursive: true, force: true })
  })
  const state = fixture(1)
  const col = state.columns[0]!
  const card = col.cards.c0!
  const workspacePath = col.workspacePath
  card.messages = Array.from({ length: 550 }, (_,i) => ({...card.messages[0]!,id:'m'+i,
    content:i === 23 ? '蓝莓导出 Export[4]' : 'content '+i}))
  const idleEntry = (await prepareIdleArchive({card,workspacePath,language:'en'},dir))!
  const other = {...idleEntry, sessionId:'manual-id', id:'ordinary', title:'Closed manually',messages:card.messages,messagesPreview:false}
  state.sessionHistory = [other]
  await saveState(state)
  await store.archiveHistoryEntry(other.id,dir)
  assert.equal((await loadStateForRenderer()).state.sessionHistory.some(e => e.id === other.id), false)
  const find = async (includeArchived:boolean, query:string) => listInternalSessionHistory({
    workspacePath, query, includeArchived, dataDir:dir,
  })
  assert.equal((await find(false,'')).entries.length,0)
  assert.equal((await find(false,'蓝莓')).entries.length,0)
  assert.ok((await find(false,'蓝莓')).archivedSessionKeys?.includes(card.provider + ':manual-id'))
  const found = await find(true,'蓝莓')
  assert.equal(found.entries.length,2)
  assert.ok(found.entries.every(e => e.hit?.messageId === 'm23'))
  assert.equal((await find(true,'export[4]')).entries.length,2)
  assert.equal((await find(true,'Closed manually')).entries[0]?.archiveKind,'manual')
  assert.equal((await listInternalSessionHistory({workspacePath:'D:/Elsewhere',query:'蓝莓',includeArchived:true,dataDir:dir})).total,0)
  const receipt = {kind:'chat' as const, entryId:idleEntry.id, cardId:crypto.randomUUID()}
  await assert.rejects(store.finishArchiveRestore(receipt,dir))
  const {entry} = await loadSessionHistoryEntry({entryId:idleEntry.id,restoreCardId:receipt.cardId})
  assert.equal((await loadCompactedCardHistorySnapshot(dir,receipt.cardId))?.messages[23]?.id,'m23')
  assert.equal(entry.messages.length,500)
  const next = ideReducer(state,{type:'importExternalSession',columnId:col.id,entry,cardId:receipt.cardId})
  const saved = ideReducer(next,{type:'removeSessionHistory',entryIds:[idleEntry.id,other.id]})
  saved.columns[0]!.workspacePath = 'd:\\project\\'
  await saveState(saved)
  await store.finishArchiveRestore(receipt,dir)
  const prefix = await loadCompactedCardHistorySnapshot(dir,receipt.cardId)
  assert.equal(prefix?.messages[23]?.id,'m23')
  assert.deepEqual(await readdir(path.join(dir,'auto-archive-backups')),[])
  await assert.rejects(loadSessionHistoryEntry({entryId:idleEntry.id}))
  assert.deepEqual((await find(true,'蓝莓')).entries.map(e=>e.id),[other.id])
  const manual = await loadSessionHistoryEntry({entryId:other.id})
  const again = ideReducer(saved,{type:'importExternalSession',columnId:col.id,entry:manual.entry,cardId:'second'})
  await saveState(ideReducer(again,{type:'removeSessionHistory',entryIds:[other.id]}))
  await store.finishArchiveRestore({kind:'chat',entryId:other.id,cardId:'second'},dir)
  await assert.rejects(loadSessionHistoryEntry({entryId:other.id}))
  assert.equal((await find(true,'蓝莓')).total,0)
  const restoredCol = again.columns[0]!
  assert.ok(restoredCol.layout.type === 'pane')
  const reclosed = ideReducer(saved,{type:'closeTab',columnId:col.id,paneId:restoredCol.layout.id,
    tabId:receipt.cardId,archiveEntryId:'reclosed'})
  await saveState(reclosed)
  const file = path.join(dir,'session-history',Buffer.from('reclosed').toString('base64url')+'.json')
  assert.equal(JSON.parse(await readFile(file,'utf8')).messages.length,550)
})

test('switching tabs preserves live card identity but records idle visits', () => {
  for (const running of [{ status: 'streaming' as const }, { streamId: 'live' }]) {
    const state = fixture(2)
    const col = state.columns[0]!
    const source = Object.assign(col.cards.c0!, running)
    const view = (current: AppState, tabId: string) => ideReducer(current, {
      type: 'setActiveTab', columnId: col.id, paneId: col.layout.id, tabId,
    })
    const away = view(state, 'c1')
    assert.equal(away.columns[0]!.cards.c0, source)
    assert.equal(source.lastViewedAt, undefined)
    const back = view(away, 'c0')
    assert.equal(back.columns[0]!.cards.c1!.lastViewedAt, Date.parse(back.updatedAt))
  }
})

test('opt in, strict age, 20 most recent across columns, active and revisited chats', () => {
  assert.equal(createDefaultState().settings.idleArchiveEnabled, false)
  const state = fixture()
  assert.deepEqual(ids(state), ['c20','c21'])
  const col = state.columns[0]!
  const old = col.cards.c21!
  const split = { ...col, id: 'second', workspacePath: 'd:\\project\\', cards: { c21: old, c1: col.cards.c1! },
    layout: createPane(['c1','c21'], 'c1') }
  delete col.cards.c21
  delete col.cards.c1
  col.layout = createPane(Object.keys(col.cards), 'c0')
  state.columns.push(split)
  assert.deepEqual(ids(state), ['c20','c21'])
  split.workspacePath = 'D:/Other'
  assert.deepEqual(ids(state), [])
  const recent = fixture()
  for (const c of Object.values(recent.columns[0]!.cards)) c.lastViewedAt = now - 7 * day
  assert.deepEqual(ids(recent), [])
  const view = (s: AppState, tabId: string) => ideReducer(s, { type: 'setActiveTab', columnId: col.id,
    paneId: col.layout.id, tabId })
  split.workspacePath = 'D:/Project'
  const visited = view(view(state, 'c20'), 'c0')
  assert.ok(!ids(visited).includes('c20'))
  visited.settings.idleArchiveEnabled = false
  assert.deepEqual(ids(visited), [])
})

test('a confirmed run only closes the original unchanged candidates, all batches without waiting', async () => {
  let state = fixture(32)
  const column = state.columns[0]!
  column.cards.c31!.tabPinned = true
  const approved = getIdleCandidates(state, now)
  column.cards.c31!.tabPinned = false
  column.cards.c30 = { ...column.cards.c30!, title: 'renamed' }
  const attempted = new Set<string>()
  const batches: number[] = []
  const batch = () => runIdleArchiveBatch({
    read: () => state, blocked: () => false, attempted, approved,
    prepare: async ({ card, workspacePath }) => ({
      id: 'idle-' + card.id, workspacePath, provider: card.provider, model: card.model, title: card.title,
      messages: [], messagesPreview: true, archivedAt: new Date().toISOString(),
    }),
    commit: items => {
      batches.push(items.length)
      state = ideReducer(state, { type: 'archiveIdleTabs', items })
    },
  })
  assert.equal(await batch(), true)
  assert.equal(await batch(), false)
  assert.deepEqual(batches, [8, 2])
  assert.ok(state.columns[0]!.cards.c30 && state.columns[0]!.cards.c31)
})

test('skip protected chats, referenced tasks and missing activity times', () => {
  const patches: Partial<ChatCard>[] = [
    { tabPinned: true }, { draft: 'typing' }, { status: 'streaming' }, { status: 'error' },
    { wakeTimerActive: true }, { backgroundWorkPending: true }, { unread: true }, { autoUrgeActive: true },
    { repeatLoopActive: true }, { automationBoardTemplateId: 'task' }, { parentCardId: 'c0' },
    { messages: [] }, { streamId: 's' }, { agentPendingReason: 'pending' },
  ]
  for (const patch of patches) {
    const s = fixture(21)
    Object.assign(s.columns[0]!.cards.c20!, patch)
    assert.deepEqual(ids(s), [], JSON.stringify(patch))
  }
  const s = fixture(23)
  s.columns[0]!.cards.c0!.wakeTimerTargetCardIds = ['c20']
  s.columns[0]!.cards.c1!.parentCardId = 'c21'
  s.columns[0]!.cards.c2!.automationBoard = {items:[{cardId:'c22',lane:'running',requirement:'',templateId:''}]}
  assert.deepEqual(ids(s), [])
})

test('backup + complete history precede closure; restart, restore and no immediate re-archive', async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'cv-idle-test-'))
  const before = process.env.CHILL_VIBE_DATA_DIR
  process.env.CHILL_VIBE_DATA_DIR = dir
  t.after(async () => {
    if (before === undefined) delete process.env.CHILL_VIBE_DATA_DIR
    else process.env.CHILL_VIBE_DATA_DIR = before
    await rm(dir, { recursive: true, force: true })
  })
  let state = fixture(21)
  const column = state.columns[0]!
  const card = column.cards.c20!
  card.draft = 'never send automatically'
  card.draftAttachments = [{id:'attachment',fileName:'a.png',mimeType:'image/png',sizeBytes:16}]
  card.unread = true
  assert.deepEqual(ids(state), [])
  state.settings.idleArchiveIncludeDrafts = true
  assert.deepEqual(ids(state), ['c20'])
  const original = card.messages[0]!
  card.messages = [{ ...original, id: 'prefix', content: 'earlier' }, original]
  await persistCompactedCardHistories(state, dir, 1)
  card.messages = [original]
  card.messageCount = 2
  const run = () => runIdleArchiveBatch({
    read: () => state, blocked: () => false, prepare: prepareIdleArchive,
    commit: items => { state = ideReducer(state, {type:'archiveIdleTabs', items}) },
    attempted: new Set(),
  })
  await writeFile(path.join(dir,'auto-archive-backups'), 'blocked')
  await assert.rejects(run)
  assert.ok(state.columns[0]!.cards.c20)
  await rm(path.join(dir,'auto-archive-backups'))
  await run()
  assert.equal(state.columns[0]!.cards.c20, undefined)
  assert.equal(state.sessionHistory[0]?.messagesPreview, true)
  assert.deepEqual(state.sessionHistory[0]?.messages, [], 'idle preview must not preload archived messages')
  const [file] = await readdir(path.join(dir,'auto-archive-backups'))
  const saved = JSON.parse(await readFile(path.join(dir, 'auto-archive-backups',file!), 'utf8'))
  assert.equal(saved.messages.length, 2)
  await saveState(appStateSchema.parse(state))
  const loaded = (await loadStateForRenderer()).state
  assert.equal(loaded.sessionHistory[0]?.lastUsedAt, Date.parse(original.createdAt))
  assert.deepEqual(loaded.sessionHistory[0]?.messages, [])
  assert.equal(loaded.settings.idleArchiveEnabled, true)
  assert.equal(loaded.settings.idleArchiveIncludeDrafts, true)
  assert.equal(loaded.columns[0]!.cards.c20, undefined)
  const {entry} = await loadSessionHistoryEntry({entryId: loaded.sessionHistory[0]!.id})
  assert.deepEqual(entry.messages.map(m => m.content), ['earlier','question 20'])
  await rm(path.join(dir, 'session-history', Buffer.from(entry.id).toString('base64url') + '.json'))
  assert.deepEqual((await loadSessionHistoryEntry({entryId:entry.id})).entry, entry)
  const restored = ideReducer(loaded,{type:'importExternalSession',columnId:column.id,entry})
  const reopened = Object.values(restored.columns[0]!.cards).find(c => c.title === card.title)!
  assert.equal(reopened.draft,card.draft)
  assert.deepEqual(reopened.draftAttachments,card.draftAttachments)
  assert.equal(reopened.status,'idle')
  assert.deepEqual(reopened.queuedSends,[])
  const back = ideReducer(restored,{type:'setActiveTab',columnId:column.id,paneId:column.layout.id,tabId:'c0'})
  assert.ok(!getIdleCandidates(back, Date.now()).some(x => x.card.title === 'Chat 20'))
})

test('draft added while backing up or missing prefix never closes a tab', async () => {
  const state = fixture(21)
  await runIdleArchiveBatch({read:()=>state, blocked:()=>false, attempted:new Set(),
    prepare: async ({card,workspacePath}) => {
      state.columns[0]!.cards.c20 = {...card, draft:'keep'}
      return {id:'entry',workspacePath,provider:card.provider,model:card.model,title:card.title,
        messages:[],messagesPreview:true,archivedAt:new Date().toISOString()}
    }, commit:()=>assert.fail('stale plan committed')})
  const card = {...state.columns[0]!.cards.c20!, draft:'',messageCount:100}
  const dir = await mkdtemp(path.join(os.tmpdir(),'cv-missing-test-'))
  try {
    assert.equal(await prepareIdleArchive({card,workspacePath:'D:/Project',language:'en'},dir),null)
  } finally { await rm(dir,{recursive:true,force:true}) }
})

test('bulk archive retains every body beyond the recent history limit and keeps active pane intact', async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'cv-bulk-test-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  let state = fixture(73)
  const attempted = new Set<string>()
  for (let pass = 0; pass < 8; pass++) {
    const more = await runIdleArchiveBatch({
      read: () => state, blocked: id => id === 'c70', attempted,
      prepare: request => prepareIdleArchive(request, dir),
      commit: items => {
        assert.ok(items.length <= 8)
        state = ideReducer(state, { type: 'archiveIdleTabs', items })
      },
    })
    if (!more) break
  }
  assert.equal(state.sessionHistory.length, 52)
  assert.ok(state.columns[0]!.cards.c70)
  const layout = state.columns[0]!.layout
  assert.ok(layout.type === 'pane' && layout.tabs.length === 21 && layout.activeTabId === 'c0')
  for (const entry of state.sessionHistory) {
    const file = Buffer.from(entry.id).toString('base64url') + '.json'
    const archived = await readFile(path.join(dir, 'session-history', file), 'utf8')
    assert.equal(archived, await readFile(path.join(dir, 'auto-archive-backups', entry.id + '.json'), 'utf8'))
    assert.equal(JSON.parse(archived).title, entry.title)
  }
})

test('turning off during backup, scheduled tasks and even completed board cards stay open', async () => {
  const state = fixture(23)
  state.settings.projectSchedules = [{
    id: 'schedule', path: 'D:/Project', prompt: 'scheduled job', time: '12:00', days: [1],
    next: now, enabled: true, launch: false, idle: false, lastRun: { cardId: 'c20' },
  }]
  state.automationBoards.project = {
    templates: [], board: {items: [{cardId: 'c21', lane: 'done', requirement: '', templateId: ''}]},
  }
  assert.deepEqual(ids(state), ['c22'])
  await runIdleArchiveBatch({
    read: () => state, blocked: () => false, attempted: new Set(),
    prepare: async ({ card, workspacePath }) => {
      state.settings.idleArchiveEnabled = false
      return { id: 'entry', workspacePath, provider: card.provider, model: card.model, title: card.title,
        messages: [], messagesPreview: true, archivedAt: new Date().toISOString() }
    },
    commit: () => assert.fail('disabled during backup'),
  })
})

test('an uncommitted automatic backup is not a searchable archive', async t => {
  const {dir, card, workspacePath, state} = await temporaryRestore(t)
  const row = await store.prepareIdleArchive({card,workspacePath,language:'en'},dir)
  assert.ok(row)
  const list = () => listInternalSessionHistory({workspacePath,query:'',idleOnly:true,dataDir:dir})
  assert.equal((await list()).entries.length,0)
  await saveState(state)
  assert.equal((await list()).entries.length,0)
  await saveState({...state,sessionHistory:[row]})
  assert.equal((await list()).entries[0]?.id,row.id)
})

test('appending after a 501-message restore does not discard the archived prefix', async t => {
  const {dir, card, workspacePath, restore} = await temporaryRestore(t)
  card.messages = Array.from({length:501},(_,i) => ({...card.messages[0]!,id:'test-'+i}))
  const row = (await prepareIdleArchive({card,workspacePath,language:'en'},dir))!
  const {live} = await restore(row.id)
  live.messages.push({...live.messages[0]!,id:'reply'})
  const next = await prepareIdleArchive({card:live,workspacePath,language:'en'},dir)
  assert.equal(next?.messageCount,502)
})

test('an unavailable archive register leaves the previous active state on disk', async t => {
  const {dir, state, card, workspacePath} = await temporaryRestore(t)
  await saveState(state)
  const row = await store.prepareIdleArchive({card,workspacePath,language:'en'},dir)
  assert.ok(row)
  const file = path.join(dir,'state.json')
  const old = await readFile(file,'utf8')
  await writeFile(path.join(dir,'history-archive-index.json'),'invalid')
  await assert.rejects(saveState({...state,sessionHistory:[row]}))
  assert.equal(await readFile(file,'utf8') === old,true)
  assert.equal(await store.readSessionHistorySidecarEntry(row.id,dir), null)
})

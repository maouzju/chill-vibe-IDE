import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, it } from 'node:test'

import { createDefaultState } from '../shared/default-state.ts'
import type { SessionHistoryEntry } from '../shared/schema.ts'
import { deleteSessionHistoryEntry, loadSessionHistoryEntry, loadStateForRenderer, saveState } from '../server/state-store.ts'
import { internalSessionHistoryListResponseSchema, sessionHistoryEntrySchema } from '../shared/schema.ts'
import {
  hideInternalSessionHistoryEntries,
  listInternalSessionHistory,
  revealInternalSessionHistorySession,
  resetSessionHistoryCatalogCacheForTests,
  runSessionHistoryCatalogMaintenanceSlice,
  searchInternalSessionHistory,
} from '../server/session-history-catalog.ts'
import { filterCatalogSessionHistoryForWorkspace, filterSessionHistoryEntries, mergeSessionHistorySearchResults } from '../src/components/workspace-column-history.ts'

const currentWorkspace = 'D:\\Git\\chill-vibe'
const otherWorkspace = 'D:\\Git\\other-project'

const createHistoryEntry = (
  overrides: Partial<SessionHistoryEntry> & Pick<SessionHistoryEntry, 'id' | 'archivedAt'>,
): SessionHistoryEntry => ({
  title: overrides.title ?? 'Archived session',
  sessionId: overrides.sessionId,
  provider: overrides.provider ?? 'codex',
  model: overrides.model ?? 'gpt-5.5',
  workspacePath: overrides.workspacePath ?? currentWorkspace,
  messages: overrides.messages ?? [],
  ...overrides,
})

describe('internal session history catalog search', () => {
  let dataDir = ''
  let sidecarDir = ''

  const writeSidecar = async (entry: SessionHistoryEntry) => {
    const fileName = `${Buffer.from(entry.id, 'utf8').toString('base64url')}.json`
    await writeFile(path.join(sidecarDir, fileName), `${JSON.stringify(entry, null, 2)}\n`, 'utf8')
  }

  it('does not restore a deleted row if shutdown interrupts the renderer save', async () => {
    const state = createDefaultState()
    const archivedAt = new Date().toISOString()
    state.sessionHistory = ['keep', 'remove'].map(id => createHistoryEntry({
      id, archivedAt, messages: [{ id, role: 'user', content: id, createdAt: archivedAt }],
    }))
    await saveState(state)
    await deleteSessionHistoryEntry({ entryId: 'remove', provider: 'codex' })
    // Force a cold disk read instead of the process cache updated by delete.
    const file = path.join(dataDir, 'state.json')
    await writeFile(file, (await readFile(file, 'utf8')) + ' ')
    resetSessionHistoryCatalogCacheForTests()
    assert.deepEqual((await loadStateForRenderer()).state.sessionHistory.map(row => row.id), ['keep'])
    await assert.rejects(loadSessionHistoryEntry({ entryId: 'remove' }), /not found/)
    await saveState(state)
    const deletedFile = Buffer.from('remove').toString('base64url') + '.json'
    assert.ok(!(await readdir(sidecarDir)).includes(deletedFile),
      'a delayed save of the full transcript must not recreate the deleted file')
  })

  it('cannot open the last deleted chat from a stale index before the next save', async () => {
    const state = createDefaultState()
    const archivedAt = new Date().toISOString()
    state.sessionHistory = [createHistoryEntry({
      id: 'last', archivedAt, messages: [{ id: 'msg', role: 'user', content: 'last', createdAt: archivedAt }],
    })]
    await saveState(state)
    await deleteSessionHistoryEntry({ entryId: 'last', provider: 'codex', sessionId: 'same-thread' })
    await assert.rejects(loadSessionHistoryEntry({ entryId: 'last' }), /not found/)
    state.sessionHistory = [{ ...state.sessionHistory[0]!, id: 'new-record', sessionId: 'same-thread' }]
    await saveState(state)
    assert.equal((await loadSessionHistoryEntry({ entryId: 'new-record' })).entry.id, 'new-record')
    await assert.rejects(loadSessionHistoryEntry({ entryId: 'last' }), /not found/)
  })

  it('does not delete a neighbour whose encoded filename matches the legacy basename', async () => {
    const archivedAt = new Date().toISOString()
    const neighbour = createHistoryEntry({ id: 'chat', archivedAt })
    const id = Buffer.from(neighbour.id).toString('base64url')
    await writeSidecar(neighbour)
    await assert.rejects(loadSessionHistoryEntry({ entryId: id }), /not found/)
    await writeSidecar(createHistoryEntry({ id, archivedAt }))
    assert.equal((await loadSessionHistoryEntry({ entryId: id })).entry.id, id)
    await deleteSessionHistoryEntry({ entryId: id, provider: 'codex' })
    assert.ok((await readdir(sidecarDir)).includes(id + '.json'))
    await assert.rejects(loadSessionHistoryEntry({ entryId: id }), /not found/)
    assert.equal((await loadSessionHistoryEntry({ entryId: neighbour.id })).entry.id, neighbour.id)
  })

  it('removes the stale preview of a history entry with an unreadable sidecar', async () => {
    const state = createDefaultState()
    const archivedAt = new Date().toISOString()
    state.sessionHistory = [createHistoryEntry({ id: 'broken', archivedAt })]
    await saveState(state)
    const file = path.join(sidecarDir, Buffer.from('broken').toString('base64url') + '.json')
    await writeFile(file, '{')

    await deleteSessionHistoryEntry({ entryId: 'broken', provider: 'codex' })
    assert.equal((await loadStateForRenderer()).state.sessionHistory.length, 0)
    await assert.rejects(loadSessionHistoryEntry({ entryId: 'broken' }), /not found/)
    assert.equal(await readFile(file, 'utf8'), '{', 'corrupt data cannot prove file ownership')
  })

  it('keeps the original transcript if the deletion record cannot be saved', async () => {
    const entry = createHistoryEntry({ id: 'keep-transcript', archivedAt: new Date().toISOString() })
    await writeSidecar(entry)
    await mkdir(path.join(sidecarDir, 'catalog-hidden.json'))

    await assert.rejects(deleteSessionHistoryEntry({ entryId: entry.id, provider: entry.provider }))
    assert.equal((await loadSessionHistoryEntry({ entryId: entry.id })).entry.id, entry.id)
  })

  it('keeps every deletion record when history visibility changes overlap', async () => {
    const ids = ['first-change', 'second-change', 'third-change']
    await Promise.all(ids.map(entryId => hideInternalSessionHistoryEntries({ entryId, provider: 'codex', dataDir })))
    const content = await readFile(path.join(sidecarDir, 'catalog-hidden.json'), 'utf8')
    assert.deepEqual(new Set(JSON.parse(content).entryIds), new Set(ids))
  })

  it('keeps catalog entries whose Windows workspace path only differs by slash style or a trailing separator', () => {
    const entry = createHistoryEntry({
      id: 'normalized-workspace-entry',
      archivedAt: '2026-07-19T00:00:00.000Z',
      workspacePath: 'D:\\Git\\chill-vibe',
    })

    assert.deepEqual(
      filterCatalogSessionHistoryForWorkspace([entry], 'd:/git/chill-vibe/').map((item) => item.id),
      ['normalized-workspace-entry'],
    )
  })

  beforeEach(async () => {
    dataDir = await mkdtemp(path.join(os.tmpdir(), 'chill-vibe-history-search-'))
    sidecarDir = path.join(dataDir, 'session-history')
    await mkdir(sidecarDir, { recursive: true })
    process.env.CHILL_VIBE_DATA_DIR = dataDir
    resetSessionHistoryCatalogCacheForTests()
  })

  afterEach(async () => {
    resetSessionHistoryCatalogCacheForTests()
    delete process.env.CHILL_VIBE_DATA_DIR
    await rm(dataDir, { recursive: true, force: true })
  })

  it('skips automatic reflection in both history searches without hiding an identical manual question', async () => {
    const createdAt = '2026-12-23T02:00:00.000Z'
    const content = 'unique-reflection-phrase'
    const manual = { id: 'manual', role: 'user' as const, content, createdAt }
    const auto = { ...manual, id: 'auto', meta: { sendOrigin: 'reflection' } }
    const entries = [
      createHistoryEntry({ id: 'hidden', archivedAt: createdAt, messages: [auto] }),
      createHistoryEntry({ id: 'shown', archivedAt: createdAt, messages: [auto, manual] }),
    ]
    await Promise.all(entries.map(writeSidecar))
    await runSessionHistoryCatalogMaintenanceSlice()
    const disk = internalSessionHistoryListResponseSchema.parse(
      await listInternalSessionHistory({ dataDir, workspacePath: currentWorkspace, query: content }),
    )
    for (const results of [filterSessionHistoryEntries(entries, content), disk.entries]) {
      assert.deepEqual(results.map(e => e.hit?.messageId), ['manual'])
    }
  })

  it('finds middle-message text in an old sidecar outside the recent state index and only returns the current workspace', async () => {
    const recentIndexedEntry = createHistoryEntry({
      id: 'recent-indexed-entry',
      title: 'Recent indexed session',
      archivedAt: '2026-07-15T10:00:00.000Z',
      messages: [
        {
          id: 'recent-message',
          role: 'user',
          content: 'This recent preview does not contain the old search phrase.',
          createdAt: '2026-07-15T09:59:00.000Z',
        },
      ],
    })
    const state = createDefaultState(currentWorkspace)
    state.sessionHistory = [recentIndexedEntry]
    await writeFile(path.join(dataDir, 'state.json'), `${JSON.stringify(state, null, 2)}\n`, 'utf8')

    const oldMessages = Array.from({ length: 11 }, (_, index) => ({
      id: `old-message-${index}`,
      role: index % 2 === 0 ? ('user' as const) : ('assistant' as const),
      content: index === 5 ? 'The forgotten migration checksum is violet-otter-731.' : `Archived filler ${index}`,
      createdAt: `2025-12-01T08:${String(index).padStart(2, '0')}:00.000Z`,
    }))
    const oldCurrentWorkspaceEntry = createHistoryEntry({
      id: 'old-current-workspace-entry',
      title: 'Old archive beyond the recent index',
      sessionId: 'old-current-session',
      archivedAt: '2025-12-01T09:00:00.000Z',
      messages: oldMessages,
    })
    const otherWorkspaceEntry = createHistoryEntry({
      id: 'other-workspace-entry',
      title: 'Other workspace archive',
      sessionId: 'other-workspace-session',
      workspacePath: otherWorkspace,
      archivedAt: '2026-01-01T09:00:00.000Z',
      messages: [
        {
          id: 'other-message',
          role: 'assistant',
          content: 'The forgotten migration checksum is violet-otter-731.',
          createdAt: '2026-01-01T08:59:00.000Z',
        },
      ],
    })
    await Promise.all([writeSidecar(oldCurrentWorkspaceEntry), writeSidecar(otherWorkspaceEntry)])

    const result = await searchInternalSessionHistory({
      workspacePath: currentWorkspace,
      query: 'violet-otter-731',
    })

    assert.equal(
      state.sessionHistory.some((entry) => entry.id === oldCurrentWorkspaceEntry.id),
      false,
      'the proving fixture must not already exist in the recent state.json index',
    )
    assert.deepEqual(result.entries.map((entry) => entry.id), ['old-current-workspace-entry'])
    assert.equal(result.total, 1)
    assert.equal(result.entries[0]?.messageCount, oldMessages.length)
    assert.deepEqual(
      result.entries[0]?.messages,
      [],
      'deep search should return a lightweight summary instead of the full transcript',
    )
  })

  it('uses persisted content signatures to skip unrelated transcripts after a restart', async () => {
    for (let i=0;i<24;i++) await writeSidecar(createHistoryEntry({id:'index-'+i,
      archivedAt:'2026-02-01T00:00:00Z',messages:[{id:'one',role:'user',createdAt:'2026-02-01T00:00:00Z',
      content:i===13?'蓝莓尺寸调整':'working on other unrelated data'}]}))
    await runSessionHistoryCatalogMaintenanceSlice({ dataDir,limits:{maxElapsedMs:60000} })
    resetSessionHistoryCatalogCacheForTests()
    let opened = 0
    const result = await listInternalSessionHistory({dataDir, workspacePath:currentWorkspace,query:'蓝莓',
      includeArchived:true, onReadBody:()=>{opened++}})
    assert.deepEqual(result.entries.map(e=>e.id),['index-13'])
    assert.equal(opened,1)
  })

  it('continues indexed search past 100 false candidates without reading unrelated bodies', async () => {
    const archivedAt = '2026-05-01T00:00:00Z'
    for (let i = 0; i < 110; i++) {
      // 两段合起来有所有三字组合，但只有较早的那条完整命中。
      const text = i < 100 ? 'abc bcd' : i === 100 ? 'abcd' : 'unrelated'
      await writeSidecar(createHistoryEntry({
        id:'idle-test-' + i, archivedAt:new Date(Date.parse(archivedAt) - i*1000).toISOString(),
        messages:[{id:'m',role:'user',createdAt:archivedAt,content:text}],
      }))
    }
    await runSessionHistoryCatalogMaintenanceSlice({dataDir,limits:{maxElapsedMs:60000,maxFilesPerSlice:150}})
    let opened = 0
    const search = (candidateOffset = 0) => listInternalSessionHistory({dataDir,workspacePath:currentWorkspace,
      query:'abcd',includeArchived:true,candidateOffset,onReadBody:()=>{opened++}})
    const page = await search()
    assert.equal(opened, 100)
    assert.equal(page.nextCandidateOffset, 100)
    assert.equal(page.total, 0)
    const later = await search(page.nextCandidateOffset)
    assert.deepEqual(later.entries.map(e=>e.id), ['idle-test-100'])
    assert.equal(later.nextCandidateOffset, undefined)
    assert.equal(opened, 101)
  })

  it('searches the history list before deduplication, including capacity-skipped archives', async () => {
    const entry = createHistoryEntry({
      id: 'middle', sessionId: 'same', archivedAt: '2026-12-12T03:47:00.000Z',
      messages: Array.from({ length: 184 }, (_, i) => ({
        id: String(i), role: 'user', content: i === 95 ? '打包' : '普通消息',
        createdAt: '2026-12-12T03:40:00.000Z',
      })),
    })
    await writeSidecar(entry)
    await writeSidecar({ ...entry, id: 'later', archivedAt: '2026-12-13T00:00:00.000Z', messages: [] })
    await runSessionHistoryCatalogMaintenanceSlice({ dataDir })
    const search = () => listInternalSessionHistory({ dataDir, workspacePath: currentWorkspace, query: ' 打包 ' })
    const hit = await search()
    assert.deepEqual(hit.entries.map(e => [e.id, e.messageCount, e.messages.length]), [['middle', 184, 0]])
    assert.equal(hit.entries[0]?.hit?.messageId, '95')
    const file = path.join(sidecarDir, 'catalog.json')
    const manifest = JSON.parse(await readFile(file, 'utf8'))
    const name = Buffer.from(entry.id).toString('base64url') + '.json'
    const { size, mtimeMs } = await stat(path.join(sidecarDir, name))
    manifest.segments = []
    manifest.skippedFileNames = [name]
    manifest.skippedFileStamps = [{ name, size, mtimeMs, reason: 'capacity' }]
    await writeFile(file, JSON.stringify(manifest))
    assert.deepEqual((await search()).entries.map(e => e.hit?.messageId), ['95'])
    await hideInternalSessionHistoryEntries({ entryId: entry.id, provider: entry.provider })
    assert.equal((await search()).total, 0)
  })

  it('keeps the source characters when Unicode case folding changes the length before a hit', () => {
    const archivedAt = '2026-12-14T08:00:00.000Z'
    const entry = createHistoryEntry({
      id: 'unicode', archivedAt,
      messages: [{ id: '1', role: 'user', createdAt: archivedAt, content: 'İstanbul\nExport' }],
    })
    const hit = filterSessionHistoryEntries([entry], 'export')[0]?.hit
    assert.equal(hit?.match, 'Export')
    assert.equal(hit?.before, 'İstanbul\n')
  })

  it('combines a local preview with a bounded deep body hit even when the title matched first', async () => {
    const archivedAt = '2026-12-14T08:00:00.000Z'
    const body = '前'.repeat(1000) + 'Export[0] 放进菜单。' + '后'.repeat(2000)
    const entry = createHistoryEntry({
      id: 'both', sessionId: 'same', title: 'export[0]', archivedAt,
      messages: Array.from({ length: 620 }, (_, i) => ({
        id: String(i), role: 'assistant', createdAt: archivedAt,
        content: i === 60 ? body : i === 618 ? '另一次 Export[0]' : '普通消息',
      })),
    })
    const preview = { ...entry, messagesPreview: true, messages: entry.messages.slice(-4) }
    const query = ' export[0] '
    const local = filterSessionHistoryEntries([preview], query)
    assert.equal(local[0]?.hit?.messageId, '618')
    assert.equal(local[0]?.hit?.match, 'Export[0]')
    assert.equal('hit' in preview, false)
    await writeSidecar(entry)
    await runSessionHistoryCatalogMaintenanceSlice({ dataDir })
    const list = async (q: string) => internalSessionHistoryListResponseSchema.parse(
      await listInternalSessionHistory({ dataDir, workspacePath: currentWorkspace, query: q }),
    ).entries
    const deep = await list(query)
    assert.equal(deep[0]?.messages.length, 0)
    assert.equal(deep[0]?.hit?.messageId, '60')
    assert.equal(deep[0]?.hit?.match, 'Export[0]')
    assert.match(deep[0]!.hit!.after, /放进菜单/)
    assert.ok(JSON.stringify(deep[0]!.hit).length < 300)
    assert.equal('hit' in sessionHistoryEntrySchema.parse(deep[0]), false)
    const merged = mergeSessionHistorySearchResults(local, deep)
    assert.equal(merged.length, 1)
    assert.equal(merged[0]?.hit?.messageId, '60')
    assert.equal(merged[0]?.messages, preview.messages)
    assert.equal((await list(''))[0]?.hit, undefined)
    assert.equal((await list('gpt-5.5'))[0]?.hit, undefined)
    const ordinary = await loadSessionHistoryEntry({ entryId: entry.id })
    assert.equal(ordinary.entry.messages.length, 500)
    assert.equal(ordinary.focusMessage, undefined)
    const focused = await loadSessionHistoryEntry({ entryId: entry.id, hit: deep[0]!.hit })
    assert.deepEqual(focused.entry, ordinary.entry)
    assert.equal(focused.focusMessage?.id, '60', 'load one out-of-window hit without replacing the live tail')
  })

  it('revalidates cached capacity summaries when a skipped archive changes', async () => {
    const entry = createHistoryEntry({
      id: 'capacity-refresh', sessionId: 'capacity-refresh',
      archivedAt: '2026-12-12T03:47:00.000Z',
      messages: [{ id: '1', role: 'user', content: '打包', createdAt: '2026-12-12T03:40:00.000Z' }],
    })
    await writeSidecar(entry)
    await runSessionHistoryCatalogMaintenanceSlice({ dataDir })
    const file = path.join(sidecarDir, 'catalog.json')
    const manifest = JSON.parse(await readFile(file, 'utf8'))
    const name = Buffer.from(entry.id).toString('base64url') + '.json'
    manifest.segments = []
    manifest.skippedFileNames = [name]
    manifest.skippedFileStamps = []
    await writeFile(file, JSON.stringify(manifest))
    const stamp = async () => {
      const { size, mtimeMs } = await stat(path.join(sidecarDir, name))
      return { name, size, mtimeMs, reason: 'capacity' as const }
    }
    manifest.skippedFileStamps = [await stamp()]
    await writeFile(file, JSON.stringify(manifest))
    const search = () => listInternalSessionHistory({ dataDir, workspacePath: currentWorkspace, query: '打包' })
    assert.deepEqual((await search()).entries.map(e => e.title), [entry.title])

    await writeSidecar({ ...entry, title: 'renamed archive' })
    manifest.skippedFileStamps = [await stamp()]
    await writeFile(file, JSON.stringify(manifest))
    assert.deepEqual((await search()).entries.map(e => e.title), ['renamed archive'])
  })

  it('keeps only the newest archive for one provider session and persistently hides the logical session after restore', async () => {
    const olderDuplicate = createHistoryEntry({
      id: 'duplicate-session-older',
      title: 'Needle archive older copy',
      sessionId: 'provider-session-shared',
      archivedAt: '2026-02-01T09:00:00.000Z',
      messages: [
        {
          id: 'duplicate-older-message',
          role: 'user',
          content: 'Find the durable-history-needle.',
          createdAt: '2026-02-01T08:59:00.000Z',
        },
      ],
    })
    const newerDuplicate = createHistoryEntry({
      id: 'duplicate-session-newer',
      title: 'Needle archive newest copy',
      sessionId: 'provider-session-shared',
      archivedAt: '2026-03-01T09:00:00.000Z',
      messages: [
        {
          id: 'duplicate-newer-message',
          role: 'assistant',
          content: 'The durable-history-needle is in this newer archive too.',
          createdAt: '2026-03-01T08:59:00.000Z',
        },
      ],
    })
    await Promise.all([writeSidecar(olderDuplicate), writeSidecar(newerDuplicate)])

    const beforeHide = await searchInternalSessionHistory({
      workspacePath: currentWorkspace,
      query: 'durable-history-needle',
    })

    assert.deepEqual(beforeHide.entries.map((entry) => entry.id), ['duplicate-session-newer'])
    assert.equal(beforeHide.total, 1)

    await hideInternalSessionHistoryEntries({
      entryId: newerDuplicate.id,
      provider: newerDuplicate.provider,
      sessionId: newerDuplicate.sessionId,
    })
    resetSessionHistoryCatalogCacheForTests()

    const afterHide = await searchInternalSessionHistory({
      workspacePath: currentWorkspace,
      query: 'durable-history-needle',
    })

    assert.deepEqual(afterHide.entries, [])
    assert.equal(afterHide.total, 0)

    const rearchived = createHistoryEntry({
      ...newerDuplicate,
      id: 'duplicate-session-rearchived',
      title: 'Needle archive after a new close',
      archivedAt: '2026-04-01T09:00:00.000Z',
    })
    await writeSidecar(rearchived)
    await revealInternalSessionHistorySession({
      provider: rearchived.provider,
      sessionId: rearchived.sessionId,
      dataDir,
    })
    const afterNewArchive = await searchInternalSessionHistory({
      workspacePath: currentWorkspace,
      query: 'durable-history-needle',
    })
    assert.deepEqual(afterNewArchive.entries.map((entry) => entry.id), ['duplicate-session-rearchived'])
  })

  it('deletes one archived session sidecar and keeps it out of catalog search without touching its neighbours', async () => {
    const doomed = createHistoryEntry({
      id: 'doomed-entry',
      title: 'Archive the user deleted',
      sessionId: 'doomed-session',
      archivedAt: '2026-05-01T09:00:00.000Z',
      messages: [
        {
          id: 'doomed-message',
          role: 'user',
          content: 'Contains the delete-me-needle phrase.',
          createdAt: '2026-05-01T08:59:00.000Z',
        },
      ],
    })
    const survivor = createHistoryEntry({
      id: 'survivor-entry',
      title: 'Archive that must survive',
      sessionId: 'survivor-session',
      archivedAt: '2026-05-02T09:00:00.000Z',
      messages: [
        {
          id: 'survivor-message',
          role: 'assistant',
          content: 'Also contains the delete-me-needle phrase.',
          createdAt: '2026-05-02T08:59:00.000Z',
        },
      ],
    })
    await Promise.all([writeSidecar(doomed), writeSidecar(survivor)])

    const before = await searchInternalSessionHistory({
      workspacePath: currentWorkspace,
      query: 'delete-me-needle',
    })
    assert.deepEqual(
      before.entries.map((entry) => entry.id).sort(),
      ['doomed-entry', 'survivor-entry'],
    )

    await deleteSessionHistoryEntry({
      entryId: doomed.id,
      provider: doomed.provider,
      sessionId: doomed.sessionId,
    })

    const doomedPath = path.join(
      sidecarDir,
      `${Buffer.from(doomed.id, 'utf8').toString('base64url')}.json`,
    )
    const survivorPath = path.join(
      sidecarDir,
      `${Buffer.from(survivor.id, 'utf8').toString('base64url')}.json`,
    )
    assert.equal(
      await stat(doomedPath).then(() => true).catch(() => false),
      false,
      'deleting an archived session must reclaim its sidecar file, not only hide it',
    )
    assert.equal(
      await stat(survivorPath).then(() => true).catch(() => false),
      true,
      'deleting one archive must not touch the neighbouring sidecar',
    )

    // No cache reset here on purpose: deletion must invalidate the in-process
    // catalog cache itself, otherwise the same session keeps listing the entry
    // until the app restarts.
    const after = await searchInternalSessionHistory({
      workspacePath: currentWorkspace,
      query: 'delete-me-needle',
    })
    assert.deepEqual(after.entries.map((entry) => entry.id), ['survivor-entry'])

    const search = await listInternalSessionHistory({ workspacePath: currentWorkspace, query: 'delete-me-needle' })
    assert.ok(search.archivedSessionKeys?.includes('codex:doomed-session'),
      'external fallback must not reinsert a deleted chat into internal search')
    const hiddenRaw = await readFile(path.join(sidecarDir, 'catalog-hidden.json'), 'utf8')
    assert.match(
      hiddenRaw,
      /doomed-entry/,
      'a deleted entry must stay on the hidden list so catalog rebuilds cannot resurrect it',
    )
  })

  it('rebuilds orphaned sidecars through resumable one-file slices and lists the newest logical sessions without state.json entries', async () => {
    const olderDuplicate = createHistoryEntry({
      id: 'orphan-older',
      title: 'Older orphan archive',
      sessionId: 'orphan-shared-session',
      archivedAt: '2026-04-01T09:00:00.000Z',
      messages: [{
        id: 'orphan-older-message',
        role: 'user',
        content: 'Older body',
        createdAt: '2026-04-01T08:59:00.000Z',
      }],
    })
    const newerDuplicate = createHistoryEntry({
      id: 'orphan-newer',
      title: 'Newest orphan archive',
      sessionId: 'orphan-shared-session',
      archivedAt: '2026-05-01T09:00:00.000Z',
      messages: Array.from({ length: 12 }, (_, index) => ({
        id: `orphan-newer-message-${index}`,
        role: index % 2 === 0 ? ('user' as const) : ('assistant' as const),
        content: `Newer body ${index}`,
        createdAt: `2026-05-01T08:${String(index).padStart(2, '0')}:00.000Z`,
      })),
    })
    const otherWorkspaceEntry = createHistoryEntry({
      id: 'orphan-other-workspace',
      title: 'Other workspace orphan',
      workspacePath: otherWorkspace,
      archivedAt: '2026-06-01T09:00:00.000Z',
    })
    await Promise.all([
      writeSidecar(olderDuplicate),
      writeSidecar(newerDuplicate),
      writeSidecar(otherWorkspaceEntry),
    ])

    let status = await runSessionHistoryCatalogMaintenanceSlice({
      dataDir,
      limits: { maxFilesPerSlice: 1 },
    })
    assert.equal(status.lastSliceProcessed, 1)
    assert.equal(status.phase, 'running')

    for (let index = 0; index < 5 && status.phase === 'running'; index += 1) {
      status = await runSessionHistoryCatalogMaintenanceSlice({
        dataDir,
        limits: { maxFilesPerSlice: 1 },
      })
    }

    assert.equal(status.phase, 'complete')
    assert.equal(status.processed, 3)
    const listed = await listInternalSessionHistory({
      dataDir,
      workspacePath: currentWorkspace,
      query: '',
    })
    assert.deepEqual(listed.entries.map((entry) => entry.id), ['orphan-newer'])
    assert.equal(listed.entries[0]?.messageCount, 12)
    assert.deepEqual(listed.entries[0]?.messages, [])
    assert.equal(listed.maintenance.phase, 'complete')
    assert.equal(
      (await readdir(sidecarDir)).some((name) => name.startsWith('catalog-segment-')),
      false,
      'derived catalog segments must stay outside session-history so older versions never parse them as transcripts',
    )
    assert.ok(
      (await readdir(path.join(dataDir, 'maintenance', 'session-history-catalog')))
        .some((name) => name.startsWith('catalog-segment-')),
    )

    const laterEntry = createHistoryEntry({
      id: 'orphan-later-entry',
      title: 'One later archive',
      archivedAt: '2026-07-01T09:00:00.000Z',
    })
    await writeSidecar(laterEntry)
    const incremental = await runSessionHistoryCatalogMaintenanceSlice({ dataDir })
    assert.equal(incremental.lastSliceProcessed, 1)
    assert.equal(incremental.total, 1, 'a new archive should not trigger a full rescan of known sidecars')
    const afterIncremental = await listInternalSessionHistory({
      dataDir,
      workspacePath: currentWorkspace,
      query: '',
    })
    assert.deepEqual(afterIncremental.entries.map((entry) => entry.id), [
      'orphan-later-entry',
      'orphan-newer',
    ])
  })

  it('skips malformed and oversized sidecars within hard limits instead of failing or parsing them', async () => {
    const validEntry = createHistoryEntry({
      id: 'safe-valid-entry',
      title: 'Safe valid archive',
      archivedAt: '2026-06-02T09:00:00.000Z',
    })
    await writeSidecar(validEntry)
    await writeFile(path.join(sidecarDir, 'malformed.json'), '{ definitely not json', 'utf8')
    await writeFile(path.join(sidecarDir, 'oversized.json'), 'x'.repeat(2048), 'utf8')

    const status = await runSessionHistoryCatalogMaintenanceSlice({
      dataDir,
      limits: {
        maxFilesPerSlice: 10,
        maxFileBytes: 1024,
        maxBytesPerSlice: 4096,
      },
    })

    assert.equal(status.phase, 'degraded')
    assert.equal(status.processed, 3)
    assert.equal(status.skipped, 2)
    const listed = await listInternalSessionHistory({
      dataDir,
      workspacePath: currentWorkspace,
      query: '',
    })
    assert.deepEqual(listed.entries.map((entry) => entry.id), ['safe-valid-entry'])
  })

  it('keeps maintenance degraded while a previously skipped sidecar still exists', async () => {
    const malformedPath = path.join(sidecarDir, 'still-malformed.json')
    await writeFile(malformedPath, '{ still invalid json', 'utf8')

    const initial = await runSessionHistoryCatalogMaintenanceSlice({ dataDir })
    assert.equal(initial.phase, 'degraded')
    assert.equal(initial.skipped, 1)

    await writeSidecar(createHistoryEntry({
      id: 'valid-after-malformed',
      title: 'Valid archive added later',
      archivedAt: '2026-06-02T10:00:00.000Z',
    }))
    const afterValidArchive = await runSessionHistoryCatalogMaintenanceSlice({ dataDir })

    assert.equal(afterValidArchive.phase, 'degraded')
    assert.equal(afterValidArchive.skipped, 1)

    await rm(malformedPath)
    const afterBadArchiveRemoval = await runSessionHistoryCatalogMaintenanceSlice({ dataDir })
    assert.equal(afterBadArchiveRemoval.phase, 'complete')
    assert.equal(afterBadArchiveRemoval.skipped, 0)
  })

  it('re-indexes a previously skipped sidecar once its content is repaired under the same file name', async () => {
    const brokenPath = path.join(sidecarDir, 'repairable.json')
    await writeFile(brokenPath, '{ broken on the first index', 'utf8')

    const initial = await runSessionHistoryCatalogMaintenanceSlice({ dataDir })
    assert.equal(initial.phase, 'degraded')
    assert.equal(initial.skipped, 1)

    const repaired = createHistoryEntry({
      id: 'repaired-sidecar-entry',
      title: 'Repaired archive',
      archivedAt: '2026-06-05T09:00:00.000Z',
    })
    await writeFile(brokenPath, `${JSON.stringify(repaired, null, 2)}\n`, 'utf8')
    resetSessionHistoryCatalogCacheForTests()

    const afterRepair = await runSessionHistoryCatalogMaintenanceSlice({ dataDir })

    assert.equal(afterRepair.phase, 'complete', 'a repaired sidecar must leave the degraded phase without deleting the file')
    assert.equal(afterRepair.skipped, 0)
    const listed = await listInternalSessionHistory({
      dataDir,
      workspacePath: currentWorkspace,
      query: '',
    })
    assert.deepEqual(listed.entries.map((entry) => entry.id), ['repaired-sidecar-entry'])
  })

  it('retries a repaired sidecar recorded by a legacy catalog manifest that has no skip stamps', async () => {
    const brokenPath = path.join(sidecarDir, 'legacy-broken.json')
    await writeFile(brokenPath, '{ legacy broken sidecar', 'utf8')
    await writeSidecar(createHistoryEntry({
      id: 'legacy-valid-entry',
      title: 'Valid archive indexed before the repair',
      archivedAt: '2026-06-06T09:00:00.000Z',
    }))

    const initial = await runSessionHistoryCatalogMaintenanceSlice({ dataDir })
    assert.equal(initial.phase, 'degraded')

    const catalogPath = path.join(sidecarDir, 'catalog.json')
    const legacyManifest = JSON.parse(await readFile(catalogPath, 'utf8')) as Record<string, unknown>
    delete legacyManifest.skippedFileStamps
    assert.deepEqual(
      legacyManifest.skippedFileNames,
      ['legacy-broken.json'],
      'legacy manifests must keep storing skipped sidecars as plain file names',
    )
    await writeFile(catalogPath, `${JSON.stringify(legacyManifest, null, 2)}\n`, 'utf8')

    const repaired = createHistoryEntry({
      id: 'legacy-repaired-entry',
      title: 'Repaired legacy archive',
      archivedAt: '2026-06-07T09:00:00.000Z',
    })
    await writeFile(brokenPath, `${JSON.stringify(repaired, null, 2)}\n`, 'utf8')
    resetSessionHistoryCatalogCacheForTests()

    const afterRepair = await runSessionHistoryCatalogMaintenanceSlice({ dataDir })

    assert.equal(afterRepair.phase, 'complete')
    assert.equal(
      afterRepair.total,
      1,
      'a legacy manifest must stay readable so already indexed sidecars are not rescanned',
    )
    const listed = await listInternalSessionHistory({
      dataDir,
      workspacePath: currentWorkspace,
      query: '',
    })
    assert.deepEqual(
      listed.entries.map((entry) => entry.id).sort(),
      ['legacy-repaired-entry', 'legacy-valid-entry'],
    )
  })

  it('stops re-running the catalog slice when an oversized sidecar is rewritten, and re-indexes it once it shrinks', async () => {
    await writeSidecar(createHistoryEntry({
      id: 'oversize-neighbour-entry',
      title: 'Healthy neighbour archive',
      archivedAt: '2026-06-08T09:00:00.000Z',
    }))
    const oversizedPath = path.join(sidecarDir, 'oversized-rewritten.json')
    await writeFile(oversizedPath, 'x'.repeat(4096), 'utf8')
    const limits = { maxFilesPerSlice: 10, maxFileBytes: 1024, maxBytesPerSlice: 8192, maxElapsedMs: 60_000 }

    const initial = await runSessionHistoryCatalogMaintenanceSlice({ dataDir, limits })
    assert.equal(initial.phase, 'degraded')
    assert.equal(initial.skipped, 1)

    const catalogPath = path.join(sidecarDir, 'catalog.json')
    const catalogAfterInitial = await readFile(catalogPath, 'utf8')

    // state-store rewrites every existing sidecar on each save, so both mtimeMs and size move even
    // though the file is still far too large to index.
    await writeFile(oversizedPath, 'y'.repeat(5000), 'utf8')

    const afterRewrite = await runSessionHistoryCatalogMaintenanceSlice({ dataDir, limits })

    assert.equal(afterRewrite.phase, 'degraded')
    assert.equal(
      afterRewrite.lastSliceProcessed,
      0,
      'rewriting an oversized sidecar must not schedule another catalog slice',
    )
    assert.equal(
      await readFile(catalogPath, 'utf8'),
      catalogAfterInitial,
      'shouldRun must stay false for an oversized sidecar, so the manifest is never rewritten',
    )

    const shrunk = createHistoryEntry({
      id: 'oversize-shrunk-entry',
      title: 'Archive that finally fits the size budget',
      archivedAt: '2026-06-09T09:00:00.000Z',
    })
    await writeFile(oversizedPath, `${JSON.stringify(shrunk, null, 2)}\n`, 'utf8')
    resetSessionHistoryCatalogCacheForTests()

    const afterShrink = await runSessionHistoryCatalogMaintenanceSlice({ dataDir, limits })

    assert.equal(afterShrink.phase, 'complete')
    assert.equal(afterShrink.skipped, 0)
    const listed = await listInternalSessionHistory({
      dataDir,
      workspacePath: currentWorkspace,
      query: '',
    })
    assert.deepEqual(
      listed.entries.map((entry) => entry.id).sort(),
      ['oversize-neighbour-entry', 'oversize-shrunk-entry'],
    )
  })

  it('rotates the skipped-sidecar recheck window so a repaired file past the first 64 names is retried', async () => {
    const brokenNames = Array.from({ length: 70 }, (_, index) => `broken-${String(index).padStart(2, '0')}.json`)
    for (const name of brokenNames) {
      await writeFile(path.join(sidecarDir, name), `{ broken ${name}`, 'utf8')
    }
    const limits = { maxElapsedMs: 60_000 }

    let status = await runSessionHistoryCatalogMaintenanceSlice({ dataDir, limits })
    for (let index = 0; index < 4 && status.phase === 'running'; index += 1) {
      status = await runSessionHistoryCatalogMaintenanceSlice({ dataDir, limits })
    }
    assert.equal(status.phase, 'degraded')
    assert.equal(status.skipped, brokenNames.length)

    // The last name sorts past the 64-entry recheck window, so a fixed prefix window would never retry it.
    const lateName = brokenNames.at(-1) ?? ''
    const repaired = createHistoryEntry({
      id: 'late-repaired-entry',
      title: 'Repaired archive outside the first recheck window',
      archivedAt: '2026-06-10T09:00:00.000Z',
    })
    await writeFile(path.join(sidecarDir, lateName), `${JSON.stringify(repaired, null, 2)}\n`, 'utf8')

    let listedIds: string[] = []
    for (let index = 0; index < 6 && !listedIds.includes('late-repaired-entry'); index += 1) {
      await runSessionHistoryCatalogMaintenanceSlice({ dataDir, limits })
      resetSessionHistoryCatalogCacheForTests()
      listedIds = (await listInternalSessionHistory({
        dataDir,
        workspacePath: currentWorkspace,
        query: '',
      })).entries.map((entry) => entry.id)
    }

    assert.deepEqual(
      listedIds,
      ['late-repaired-entry'],
      'consecutive slices must rotate through the whole skip set instead of rechecking the same prefix',
    )
  })

  it('keeps the previous validated catalog when atomic replacement fails', async () => {
    const firstEntry = createHistoryEntry({
      id: 'catalog-stable-entry',
      title: 'Stable catalog entry',
      archivedAt: '2026-06-03T09:00:00.000Z',
    })
    await writeSidecar(firstEntry)
    await runSessionHistoryCatalogMaintenanceSlice({ dataDir })
    const catalogPath = path.join(sidecarDir, 'catalog.json')
    const before = await readFile(catalogPath, 'utf8')

    const secondEntry = createHistoryEntry({
      id: 'catalog-new-entry',
      title: 'New entry whose catalog write fails',
      archivedAt: '2026-06-04T09:00:00.000Z',
    })
    await writeSidecar(secondEntry)
    const failed = await runSessionHistoryCatalogMaintenanceSlice({
      dataDir,
      fileOps: {
        async rename() {
          throw new Error('injected catalog rename failure')
        },
      },
    })

    assert.equal(failed.phase, 'degraded')
    assert.match(failed.lastError ?? '', /injected catalog rename failure/)
    assert.equal(await readFile(catalogPath, 'utf8'), before)
    assert.ok((await stat(catalogPath)).size > 0)
    const listed = await listInternalSessionHistory({
      dataDir,
      workspacePath: currentWorkspace,
      query: '',
    })
    assert.deepEqual(listed.entries.map((entry) => entry.id), ['catalog-stable-entry'])
  })
})

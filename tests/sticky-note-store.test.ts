import assert from 'node:assert/strict'
import { mkdir, readFile, readdir, rm, unlink, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, it } from 'node:test'

import {
  stickyNoteDocumentSchema,
  stickyNoteSaveRequestSchema,
  stickyNoteSearchRequestSchema,
  stickyNoteVersionRequestSchema,
} from '../shared/schema.ts'
import {
  getStickyNoteWorkspaceDirectory,
  listStickyNotes,
  loadStickyNote,
  loadStickyNoteVersion,
  restoreStickyNoteVersion,
  saveStickyNote,
  searchStickyNotes,
  writeStickyNoteFileAtomically,
} from '../server/sticky-note-store.ts'

describe('sticky note local store', () => {
  let dataDir = ''
  let clock = Date.parse('2026-07-27T08:00:00.000Z')
  let sequence = 0

  const options = () => ({
    dataDir,
    now: () => new Date(clock),
    createId: () => `version-${++sequence}`,
  })

  const screenshotAttachment = {
    id: 'sticky-screenshot.png',
    fileName: '需求截图.png',
    mimeType: 'image/png' as const,
    sizeBytes: 4_096,
  }

  const animationAttachment = {
    id: 'sticky-animation.gif',
    fileName: '交互演示.gif',
    mimeType: 'image/gif' as const,
    sizeBytes: 8_192,
  }

  beforeEach(async () => {
    dataDir = path.join(
      os.tmpdir(),
      `chill-vibe-sticky-note-${Date.now()}-${Math.random().toString(36).slice(2)}`,
    )
    await mkdir(dataDir, { recursive: true })
    clock = Date.parse('2026-07-27T08:00:00.000Z')
    sequence = 0
  })

  afterEach(async () => {
    await rm(dataDir, { recursive: true, force: true })
  })

  it('keeps long notes and versions intact including externally edited markdown', async () => {
    const req = {workspacePath:'D:/long',noteId:'long',title:'note',content:'中文'.repeat(40000)+'END',checkpoint:true}
    assert.ok(stickyNoteSaveRequestSchema.safeParse(req).success)
    const doc = await saveStickyNote(req,options())
    assert.equal(doc.content.length,req.content.length)
    const file = path.join(getStickyNoteWorkspaceDirectory(req.workspacePath,dataDir),doc.fileName)
    await writeFile(file,req.content+'external')
    assert.ok((await loadStickyNote(req,options())).content.endsWith('ENDexternal'))
    assert.ok((await loadStickyNoteVersion({...req,versionId:doc.versions[0]!.id},options())).content.endsWith('END'))
  })

  it('recovers a damaged index with original attachments and preserves the damaged file', async () => {
    const req = {workspacePath:'D:/repair',noteId:'a',title:'note',content:'alpha',attachments:[screenshotAttachment]}
    await saveStickyNote(req,options())
    const dir = getStickyNoteWorkspaceDirectory(req.workspacePath,dataDir)
    await writeFile(path.join(dir,'workspace.json'),'{broken')
    await saveStickyNote({...req,noteId:'b',content:'beta'},options())
    assert.equal((await listStickyNotes(req,options())).notes.length,2)
    assert.deepEqual((await loadStickyNote(req,options())).attachments,[screenshotAttachment])
    assert.ok((await readdir(dir)).some(n=>n.startsWith('workspace.corrupt-')))
  })

  it('rebuilds legacy markdown when no index copy survives', async () => {
    const req = {workspacePath:'D:/legacy',noteId:'a'}
    const dir = getStickyNoteWorkspaceDirectory(req.workspacePath,dataDir)
    await mkdir(dir,{recursive:true})
    await writeFile(path.join(dir,'my--note--a.md'),'original')
    await writeFile(path.join(dir,'workspace.json'),'not json')
    assert.equal((await loadStickyNote(req,options())).content,'original')
  })

  it('finds orphaned markdown even after the old app wrote a valid but partial index', async () => {
    const req = {workspacePath:'D:/orphan',noteId:'lost',title:'lost',content:'old'}
    await saveStickyNote({...req,attachments:[screenshotAttachment],checkpoint:true},options())
    await saveStickyNote({...req,noteId:'other',title:'other',content:'new'},options())
    const dir = getStickyNoteWorkspaceDirectory(req.workspacePath,dataDir)
    const index = JSON.parse(await readFile(path.join(dir,'workspace.json'),'utf8'))
    delete index.notes.lost
    for (const file of ['workspace.json','workspace.backup.json']) await writeFile(path.join(dir,file),JSON.stringify(index))
    assert.equal((await listStickyNotes(req,options())).notes.length,2)
    assert.deepEqual((await loadStickyNote(req,options())).attachments,[screenshotAttachment])
    assert.equal((await searchStickyNotes({...req,query:'old'},options())).notes.length,1)
  })

  it('merges early edits, stale checkpoints and title-only edits with disk data', async () => {
    const req = {workspacePath:'D:/merge',noteId:'a',title:'note',content:'original'}
    const initial = await saveStickyNote({...req,attachments:[screenshotAttachment]},options())
    const edit = stickyNoteSaveRequestSchema.parse({...req,content:'edited',changes:{content:true}})
    const saved = await saveStickyNote(edit,options())
    assert.deepEqual(saved.attachments,[screenshotAttachment])
    const stale = stickyNoteSaveRequestSchema.parse({...req,checkpoint:true,changes:{}})
    assert.equal((await saveStickyNote(stale,options())).content,'edited')
    const renamed = await saveStickyNote({...stale,title:'renamed',changes:{title:true}},options())
    assert.equal(renamed.content,'edited')
    assert.equal(renamed.title,'renamed')
    assert.deepEqual(renamed.attachments,initial.attachments)
  })

  it('waits for all submitted sticky writes before desktop quit', async () => {
    const store = await import('../server/sticky-note-store.ts')
    const req = {workspacePath:'D:/drain',noteId:'a',title:'note',content:'first'}
    const saves = [saveStickyNote(req,options()),saveStickyNote({...req,content:'last'},options())]
    await store.waitForStickyNoteWrites()
    assert.equal((await loadStickyNote(req,options())).content,'last')
    await Promise.all(saves)
  })

  it('protects the first of two active edits even in the same millisecond', async () => {
    const req = {workspacePath:'D:/simultaneous',noteId:'one',title:'one',content:'base'}
    const base = await saveStickyNote(req,options())
    const changes = {content:true,baseUpdatedAt:base.updatedAt}
    await saveStickyNote({...req,content:'first',changes},options())
    const second = await saveStickyNote({...req,content:'second',changes},options())
    assert.equal(second.content,'second')
    assert.equal(second.versions[0]?.preview,'first')
  })

  it('uses the matching version after a restore when both indexes are damaged', async () => {
    const req = {workspacePath:'D:/restore',noteId:'one',title:'one',checkpoint:true}
    const prefix = 'x'.repeat(64000)
    const first = await saveStickyNote({...req,content:prefix+'A',attachments:[screenshotAttachment]},options())
    clock += 100
    await saveStickyNote({...req,content:prefix+'B',attachments:[]},options())
    await restoreStickyNoteVersion({...req,versionId:first.versions[0]!.id},options())
    const dir = getStickyNoteWorkspaceDirectory(req.workspacePath,dataDir)
    for (const file of ['workspace.json','workspace.backup.json']) await writeFile(path.join(dir,file),'broken')
    const restored = await loadStickyNote(req,options())
    assert.ok(restored.content.endsWith('A'))
    assert.deepEqual(restored.attachments,[screenshotAttachment])
  })

  it('validates save, version, and document payloads at the process boundary', () => {
    const request = stickyNoteSaveRequestSchema.parse({
      workspacePath: 'D:/repo/schema',
      noteId: 'note-schema',
      title: 'Schema note',
      content: 'safe payload',
      attachments: [screenshotAttachment],
      checkpoint: true,
    })
    assert.equal(request.noteId, 'note-schema')
    assert.equal(
      stickyNoteVersionRequestSchema.parse({ ...request, versionId: 'version-1' }).versionId,
      'version-1',
    )
    assert.deepEqual(
      stickyNoteDocumentSchema.parse({
        noteId: 'note-schema',
        title: 'Schema note',
        fileName: 'Schema note--note-schema.md',
        createdAt: '2026-07-27T08:00:00.000Z',
        updatedAt: '2026-07-27T08:00:00.000Z',
        preview: 'safe payload',
        content: 'safe payload',
        attachments: [screenshotAttachment],
        versions: [],
      }).attachments,
      [screenshotAttachment],
    )
    assert.equal(
      stickyNoteSearchRequestSchema.parse({ workspacePath: 'D:/repo/schema', query: 'release' }).query,
      'release',
    )
  })

  it('persists original image attachment metadata with the current note and legacy indexes default to none', async () => {
    const saved = await saveStickyNote({
      workspacePath: 'D:/repo/images',
      noteId: 'note-images',
      title: '图片便签',
      content: '原图不要转码',
      attachments: [screenshotAttachment],
      checkpoint: true,
    }, options())

    assert.deepEqual(saved.attachments, [screenshotAttachment])
    assert.deepEqual(
      (await loadStickyNote({ workspacePath: 'D:/repo/images', noteId: 'note-images' }, options())).attachments,
      [screenshotAttachment],
    )

    const directory = getStickyNoteWorkspaceDirectory('D:/repo/images', dataDir)
    const indexPath = path.join(directory, 'workspace.json')
    const legacyIndex = JSON.parse(await readFile(indexPath, 'utf8')) as {
      notes: Record<string, Record<string, unknown>>
    }
    delete legacyIndex.notes['note-images']!.attachments
    await writeFile(indexPath, `${JSON.stringify(legacyIndex, null, 2)}\n`, 'utf8')

    assert.deepEqual(
      (await loadStickyNote({ workspacePath: 'D:/repo/images', noteId: 'note-images' }, options())).attachments,
      [],
    )

    const versionId = saved.versions[0]!.id
    const versionPath = path.join(directory, '.history', 'note-images', `${versionId}.json`)
    const legacyVersion = JSON.parse(await readFile(versionPath, 'utf8')) as Record<string, unknown>
    delete legacyVersion.attachments
    await writeFile(versionPath, `${JSON.stringify(legacyVersion, null, 2)}\n`, 'utf8')
    assert.deepEqual(
      (await loadStickyNoteVersion({
        workspacePath: 'D:/repo/images',
        noteId: 'note-images',
        versionId,
      }, options())).attachments,
      [],
    )
  })

  it('checkpoints attachment-only changes and restores image lists together with note text', async () => {
    const first = await saveStickyNote({
      workspacePath: 'D:/repo/image-history',
      noteId: 'note-image-history',
      title: '图片历史',
      content: '正文不变',
      attachments: [screenshotAttachment],
      checkpoint: true,
    }, options())
    clock += 1_000

    const second = await saveStickyNote({
      workspacePath: 'D:/repo/image-history',
      noteId: 'note-image-history',
      title: '图片历史',
      content: '正文不变',
      attachments: [animationAttachment],
      checkpoint: true,
    }, options())

    assert.equal(second.versions.length, 2)

    const restored = await restoreStickyNoteVersion({
      workspacePath: 'D:/repo/image-history',
      noteId: 'note-image-history',
      versionId: first.versions[0]!.id,
    }, options())

    assert.deepEqual(restored.attachments, [screenshotAttachment])
    assert.ok(restored.versions.some((version) => version.preview === '正文不变'))
    const currentSnapshot = await loadStickyNoteVersion({
      workspacePath: 'D:/repo/image-history',
      noteId: 'note-image-history',
      versionId: restored.versions[0]!.id,
    }, options())
    assert.deepEqual(currentSnapshot.attachments, [animationAttachment])
  })

  it('falls back to a direct overwrite when Windows blocks replacement rename', async () => {
    const target = path.join(dataDir, 'windows-locked-note.md')
    await mkdir(path.dirname(target), { recursive: true })
    await import('node:fs/promises').then(({ writeFile }) => writeFile(target, 'old', 'utf8'))

    await writeStickyNoteFileAtomically(target, 'new', {
      renameFile: async () => {
        const error = new Error('operation not permitted') as NodeJS.ErrnoException
        error.code = 'EPERM'
        throw error
      },
    })

    assert.equal(await readFile(target, 'utf8'), 'new')
    assert.deepEqual(
      (await readdir(dataDir)).filter((name) => name.endsWith('.tmp')),
      [],
    )
  })

  it('keeps multiple notes and workspaces independent', async () => {
    await saveStickyNote(
      {
        workspacePath: 'D:/repo/one',
        noteId: 'note-a',
        title: '发布清单',
        content: '先跑测试',
        checkpoint: true,
      },
      options(),
    )
    clock += 1_000
    await saveStickyNote(
      {
        workspacePath: 'D:/repo/one',
        noteId: 'note-b',
        title: '灵感',
        content: '第二份内容',
        checkpoint: true,
      },
      options(),
    )
    await saveStickyNote(
      {
        workspacePath: 'D:/repo/two',
        noteId: 'note-a',
        title: '另一个工作区',
        content: '不能串过来',
        checkpoint: true,
      },
      options(),
    )

    const workspaceOne = await listStickyNotes({ workspacePath: 'D:/repo/one' }, options())
    const workspaceTwo = await listStickyNotes({ workspacePath: 'D:/repo/two' }, options())

    assert.deepEqual(workspaceOne.notes.map((note) => note.noteId), ['note-b', 'note-a'])
    assert.deepEqual(workspaceOne.notes.map((note) => note.title), ['灵感', '发布清单'])
    assert.deepEqual(workspaceTwo.notes.map((note) => note.noteId), ['note-a'])
    assert.equal(
      (await loadStickyNote({ workspacePath: 'D:/repo/one', noteId: 'note-a' }, options())).content,
      '先跑测试',
    )
    assert.equal(
      (await loadStickyNote({ workspacePath: 'D:/repo/two', noteId: 'note-a' }, options())).content,
      '不能串过来',
    )
  })

  it('searches the current workspace by title or full content with CJK and case-insensitive matching', async () => {
    await saveStickyNote({
      workspacePath: 'D:/repo/search',
      noteId: 'release-note',
      title: 'Release Checklist',
      content: 'Run quality checks before shipping.',
      checkpoint: true,
    }, options())
    clock += 1_000
    await saveStickyNote({
      workspacePath: 'D:/repo/search',
      noteId: 'cjk-note',
      title: '灵感记录',
      content: '需要补充便签全文搜索能力。',
      checkpoint: true,
    }, options())
    await saveStickyNote({
      workspacePath: 'D:/repo/other',
      noteId: 'other-note',
      title: 'Release Checklist Other',
      content: 'must stay isolated',
      checkpoint: true,
    }, options())

    assert.deepEqual(
      (await searchStickyNotes({ workspacePath: 'D:/repo/search', query: 'release' }, options())).notes.map((note) => note.noteId),
      ['release-note'],
    )
    assert.deepEqual(
      (await searchStickyNotes({ workspacePath: 'D:/repo/search', query: 'QUALITY CHECKS' }, options())).notes.map((note) => note.noteId),
      ['release-note'],
    )
    assert.deepEqual(
      (await searchStickyNotes({ workspacePath: 'D:/repo/search', query: '全文搜索' }, options())).notes.map((note) => note.noteId),
      ['cjk-note'],
    )
    assert.deepEqual(
      (await searchStickyNotes({ workspacePath: 'D:/repo/search', query: '   ' }, options())).notes.map((note) => note.noteId),
      ['cjk-note', 'release-note'],
    )
  })

  it('renames the readable markdown file without changing note identity', async () => {
    const first = await saveStickyNote(
      {
        workspacePath: 'D:/repo/rename',
        noteId: 'note-rename',
        title: '旧名字',
        content: '内容不变',
        checkpoint: true,
      },
      options(),
    )
    clock += 1_000
    const renamed = await saveStickyNote(
      {
        workspacePath: 'D:/repo/rename',
        noteId: 'note-rename',
        title: '新名字',
        content: '内容不变',
        checkpoint: false,
      },
      options(),
    )

    assert.equal(renamed.noteId, 'note-rename')
    assert.notEqual(renamed.fileName, first.fileName)
    assert.match(renamed.fileName, /^新名字--note-rename\.md$/)

    const directory = getStickyNoteWorkspaceDirectory('D:/repo/rename', dataDir)
    const files = await readdir(directory)
    assert.ok(files.includes(renamed.fileName))
    assert.ok(!files.includes(first.fileName))
    assert.equal(await readFile(path.join(directory, renamed.fileName), 'utf8'), '内容不变')
  })

  it('deduplicates checkpoints and retains only the newest 50 versions', async () => {
    for (let index = 0; index < 55; index += 1) {
      await saveStickyNote(
        {
          workspacePath: 'D:/repo/history-cap',
          noteId: 'note-history',
          title: '历史便签',
          content: `版本 ${index}`,
          checkpoint: true,
        },
        options(),
      )
      clock += 1_000
    }

    const beforeDuplicate = await loadStickyNote(
      { workspacePath: 'D:/repo/history-cap', noteId: 'note-history' },
      options(),
    )
    await saveStickyNote(
      {
        workspacePath: 'D:/repo/history-cap',
        noteId: 'note-history',
        title: '历史便签',
        content: '版本 54',
        checkpoint: true,
      },
      options(),
    )
    const afterDuplicate = await loadStickyNote(
      { workspacePath: 'D:/repo/history-cap', noteId: 'note-history' },
      options(),
    )

    assert.equal(beforeDuplicate.versions.length, 50)
    assert.equal(afterDuplicate.versions.length, 50)
    assert.equal(afterDuplicate.versions[0]?.preview, '版本 54')
    assert.equal(afterDuplicate.versions.at(-1)?.preview, '版本 5')
  })

  it('snapshots the current content before restoring an older version', async () => {
    const first = await saveStickyNote(
      {
        workspacePath: 'D:/repo/restore',
        noteId: 'note-restore',
        title: '可恢复',
        content: '第一版',
        checkpoint: true,
      },
      options(),
    )
    clock += 1_000
    await saveStickyNote(
      {
        workspacePath: 'D:/repo/restore',
        noteId: 'note-restore',
        title: '可恢复',
        content: '第二版',
        checkpoint: false,
      },
      options(),
    )

    const restored = await restoreStickyNoteVersion(
      {
        workspacePath: 'D:/repo/restore',
        noteId: 'note-restore',
        versionId: first.versions[0]!.id,
      },
      options(),
    )

    assert.equal(restored.content, '第一版')
    assert.equal(restored.versions[0]?.preview, '第二版')
    assert.ok(restored.versions.some((version) => version.preview === '第一版'))
  })

  it('treats a markdown file deleted in the system as a deleted note', async () => {
    const note = await saveStickyNote(
      {
        workspacePath: 'D:/repo/manual-delete',
        noteId: 'note-delete',
        title: '用户自己删',
        content: '本地文件',
        checkpoint: true,
      },
      options(),
    )
    const directory = getStickyNoteWorkspaceDirectory('D:/repo/manual-delete', dataDir)
    await unlink(path.join(directory, note.fileName))

    const listed = await listStickyNotes({ workspacePath: 'D:/repo/manual-delete' }, options())
    assert.deepEqual(listed.notes, [])
    await assert.rejects(
      loadStickyNote({ workspacePath: 'D:/repo/manual-delete', noteId: 'note-delete' }, options()),
      /not found/i,
    )
  })
})

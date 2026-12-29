import { createHash, randomUUID } from 'node:crypto'
import { mkdir, readFile, readdir, rename, rm, stat, unlink, writeFile } from 'node:fs/promises'
import path from 'node:path'

import { imageAttachmentSchema, type ImageAttachment, type StickyNoteSaveRequest as SavePayload } from '../shared/schema.js'
import { getAppDataDir } from './app-paths.js'

export const stickyNoteVersionLimit = 50
export const stickyNoteContentLimit = 64_000
export const stickyNoteAttachmentLimit = 50

type StickyNoteStoreOptions = {
  dataDir?: string
  now?: () => Date
  createId?: () => string
}

export type StickyNoteStoreRequest = {
  workspacePath: string
  noteId: string
}

export type StickyNoteSaveRequest = StickyNoteStoreRequest & {
  title: string
  content: string
  attachments?: ImageAttachment[]
  changes?: SavePayload['changes']
  checkpoint?: boolean
}

export type StickyNoteVersionRequest = StickyNoteStoreRequest & {
  versionId: string
}

export type StickyNoteVersionSummary = {
  id: string
  createdAt: string
  title: string
  preview: string
}

export type StickyNoteSummary = {
  noteId: string
  title: string
  fileName: string
  createdAt: string
  updatedAt: string
  preview: string
}

export type StickyNoteDocument = StickyNoteSummary & {
  content: string
  attachments: ImageAttachment[]
  versions: StickyNoteVersionSummary[]
}

type StickyNoteIndexEntry = Omit<StickyNoteSummary, 'noteId' | 'preview'> & {
  attachments: ImageAttachment[]
}

type StickyNoteIndex = {
  version: 1
  workspacePath: string
  notes: Record<string, StickyNoteIndexEntry>
}

type StickyNoteVersionFile = {
  version: 1
  id: string
  createdAt: string
  title: string
  content: string
  attachments: ImageAttachment[]
}

const workspaceQueues = new Map<string, Promise<unknown>>()

const resolveOptions = (options: StickyNoteStoreOptions = {}) => ({
  dataDir: options.dataDir ?? getAppDataDir(),
  now: options.now ?? (() => new Date()),
  createId: options.createId ?? randomUUID,
})

const normalizeWorkspacePath = (workspacePath: string) => {
  const resolved = path.resolve(workspacePath.trim())
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved
}

const getWorkspaceKey = (workspacePath: string) =>
  createHash('sha256').update(normalizeWorkspacePath(workspacePath), 'utf8').digest('hex')

export const getStickyNoteWorkspaceDirectory = (
  workspacePath: string,
  dataDir = getAppDataDir(),
) => path.join(dataDir, 'sticky-notes', getWorkspaceKey(workspacePath))

const getIndexPath = (directory: string) => path.join(directory, 'workspace.json')
const getHistoryDirectory = (directory: string, noteId: string) =>
  path.join(directory, '.history', normalizeNoteId(noteId))

const normalizeNoteId = (noteId: string) => {
  const trimmed = noteId.trim()
  if (!trimmed) {
    throw new Error('Sticky note id is required.')
  }

  const safe = trimmed.replace(/[^a-zA-Z0-9._-]+/g, '-')
  return safe === trimmed
    ? safe
    : `${safe}-${createHash('sha1').update(trimmed, 'utf8').digest('hex').slice(0, 10)}`
}

const normalizeTitle = (title: string) => title.trim() || 'Sticky Note'

// updatedAt 同时是多卡编辑的基线。同一毫秒内排队的两次保存也必须能区分。
const nextUpdate = (now: Date, previous?: string) => {
  const time = previous ? Date.parse(previous) : NaN
  return new Date(time >= +now ? time + 1 : +now).toISOString()
}

const sanitizeFileStem = (title: string) => {
  const forbidden = '<>:"/\\|?*'
  const normalized = Array.from(normalizeTitle(title), (character) =>
    character.charCodeAt(0) < 32 || forbidden.includes(character) ? ' ' : character,
  ).join('')
    .replace(/[. ]+$/g, '')
    .replace(/\s+/g, ' ')
    .trim()
  return (normalized || 'Sticky Note').slice(0, 80)
}

const buildFileName = (title: string, noteId: string) =>
  `${sanitizeFileStem(title)}--${normalizeNoteId(noteId)}.md`

const previewContent = (content: string) =>
  content.trim().split(/\r?\n/, 1)[0]?.slice(0, 120) ?? ''

const isRecord = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === 'object' && !Array.isArray(value)

const normalizeAttachments = (value: unknown): ImageAttachment[] => {
  if (!Array.isArray(value)) return []

  return value
    .flatMap((attachment) => {
      const parsed = imageAttachmentSchema.safeParse(attachment)
      return parsed.success ? [parsed.data] : []
    })
    .slice(0, stickyNoteAttachmentLimit)
}

const sameAttachments = (left: ImageAttachment[], right: ImageAttachment[]) =>
  left.length === right.length && left.every((attachment, index) => {
    const match = right[index]
    return Boolean(match) &&
      attachment.id === match.id &&
      attachment.fileName === match.fileName &&
      attachment.mimeType === match.mimeType &&
      attachment.sizeBytes === match.sizeBytes
  })

const emptyIndex = (workspacePath: string): StickyNoteIndex => ({
  version: 1,
  workspacePath,
  notes: {},
})

const normalizeIndexEntry = (value: unknown): StickyNoteIndexEntry | null => {
  if (!isRecord(value)) return null
  if (
    typeof value.title !== 'string' ||
    typeof value.fileName !== 'string' ||
    typeof value.createdAt !== 'string' ||
    typeof value.updatedAt !== 'string'
  ) {
    return null
  }
  return {
    title: value.title,
    fileName: value.fileName,
    createdAt: value.createdAt,
    updatedAt: value.updatedAt,
    attachments: normalizeAttachments(value.attachments),
  }
}

const mirrorPath = (directory: string) => path.join(directory, 'workspace.backup.json')
const readOptional = (file: string) => readFile(file, 'utf8').catch(error => {
  if (error.code === 'ENOENT') return null
  throw error
})

function parseIndex(raw: string | null, workspacePath: string): StickyNoteIndex | null {
  if (!raw) return null
  try {
    const parsed: unknown = JSON.parse(raw)
    if (!isRecord(parsed) || parsed.version !== 1 || !isRecord(parsed.notes)) return null
    const index = emptyIndex(workspacePath)
    for (const [id, value] of Object.entries(parsed.notes)) {
      const entry = normalizeIndexEntry(value)
      if (!entry) return null
      index.notes[id] = entry
    }
    return index
  } catch {
    return null
  }
}

// 索引损坏时不能按空工作区继续写。先用镜像保留图片关系，再从旧版可读文件补齐；
// 读取权限或设备故障向上传递，不能误当作首次启动。
const readIndex = async (directory: string, workspacePath: string, onlyNote?: string): Promise<StickyNoteIndex> => {
  const raw = await readOptional(getIndexPath(directory))
  const primary = parseIndex(raw, workspacePath)
  if (onlyNote && primary?.notes[onlyNote]) return primary
  const files = await readdir(directory).catch(error => {
    if (error.code === 'ENOENT') return [] as string[]
    throw error
  })
  // 旧版在读档失败后保存新便签会生成格式合法、条目缺失的索引。
  const known = new Set(Object.values(primary?.notes ?? {}).map(note => note.fileName))
  if (primary && files.every(name => !name.endsWith('.md') || known.has(name))) return primary
  const mirror = parseIndex(await readOptional(mirrorPath(directory)), workspacePath)
  const index = primary ?? emptyIndex(workspacePath)
  const present = new Set(files)
  for (const [id, entry] of Object.entries(mirror?.notes ?? {})) {
    if (!present.has(entry.fileName) || present.has(index.notes[id]?.fileName)) continue
    index.notes[id] = entry
    known.add(entry.fileName)
  }
  for (const fileName of files) {
    if (known.has(fileName) || !fileName.endsWith('.md')) continue
    const split = fileName.lastIndexOf('--')
    if (split < 1) continue
    const id = fileName.slice(split + 2, -3)
    if (!id || present.has(index.notes[id]?.fileName) || normalizeNoteId(id) !== id) continue
    const info = await stat(path.join(directory, fileName))
    if (!info.isFile()) continue
    // 刚恢复到旧版时，最新检查点是恢复前的内容。不能把它的图片接到另一版正文。
    const content = await readOptional(path.join(directory, fileName))
    if (content === null) continue
    const versions = await listVersionFiles(directory, id)
    let attachments: ImageAttachment[] = []
    for (const version of versions) {
      if (version.content !== content.slice(0, stickyNoteContentLimit)) continue
      const full = await readVersionFile(path.join(getHistoryDirectory(directory, id), normalizeNoteId(version.id) + '.json'))
      if (full?.content !== content) continue
      attachments = full.attachments
      break
    }
    index.notes[id] = {
      fileName, title: fileName.slice(0,split), attachments,
      createdAt: info.birthtime.toISOString(), updatedAt: info.mtime.toISOString(),
    }
  }
  return index
}

export const writeStickyNoteFileAtomically = async (
  target: string,
  content: string,
  fileOps: { renameFile?: typeof rename } = {},
) => {
  await mkdir(path.dirname(target), { recursive: true })
  const temporary = `${target}.${process.pid}.${randomUUID()}.tmp`
  const renameFile = fileOps.renameFile ?? rename
  try {
    await writeFile(temporary, content, 'utf8')
    try {
      await renameFile(temporary, target)
    } catch (error) {
      const code = (error as NodeJS.ErrnoException)?.code
      if (code !== 'EPERM' && code !== 'EACCES') throw error

      // 症状：Windows 实机保存便签时偶发 EPERM，界面内容无法落盘。
      // 根因（2026-07-27 实测）：扫描器/文件管理器可短暂拒绝 replace-rename，但普通覆盖写仍可用。
      // 否决“先删目标再 rename”：中途崩溃会丢当前文件；这里保留旧文件直到覆盖写成功。
      await writeFile(target, content, 'utf8')
      await unlink(temporary).catch(() => undefined)
    }
  } catch (error) {
    await unlink(temporary).catch(() => undefined)
    throw error
  }
}

const atomicWrite = writeStickyNoteFileAtomically

const writeIndex = async (directory: string, index: StickyNoteIndex) => {
  const file = getIndexPath(directory)
  const previous = await readOptional(file)
  if (previous !== null && !parseIndex(previous, index.workspacePath)) {
    await atomicWrite(path.join(directory, 'workspace.corrupt-' + randomUUID() + '.json'), previous)
  }
  const content = JSON.stringify(index, null, 2) + '\n'
  await atomicWrite(file, content)
  await atomicWrite(mirrorPath(directory), content)
}

const readVersionFile = async (filePath: string, summaryOnly = false): Promise<StickyNoteVersionFile | null> => {
  try {
    const parsed = JSON.parse(await readFile(filePath, 'utf8')) as unknown
    if (
      !isRecord(parsed) ||
      parsed.version !== 1 ||
      typeof parsed.id !== 'string' ||
      typeof parsed.createdAt !== 'string' ||
      typeof parsed.title !== 'string' ||
      typeof parsed.content !== 'string'
    ) {
      return null
    }
    return {
      version: 1,
      id: parsed.id,
      createdAt: parsed.createdAt,
      title: parsed.title,
      content: parsed.fullText === true && !summaryOnly
        ? await readFile(filePath + '.txt', 'utf8')
        : parsed.content,
      attachments: normalizeAttachments(parsed.attachments),
    }
  } catch {
    return null
  }
}

const listVersionFiles = async (directory: string, noteId: string) => {
  const historyDirectory = getHistoryDirectory(directory, noteId)
  const names = await readdir(historyDirectory).catch(() => [] as string[])
  const versions = (
    await Promise.all(
      names
        .filter((name) => name.endsWith('.json'))
        .map((name) => readVersionFile(path.join(historyDirectory, name), true)),
    )
  ).filter((version): version is StickyNoteVersionFile => version !== null)
  versions.sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id))
  return versions
}

const toVersionSummary = (version: StickyNoteVersionFile): StickyNoteVersionSummary => ({
  id: version.id,
  createdAt: version.createdAt,
  title: version.title,
  preview: previewContent(version.content),
})

const addCheckpoint = async (
  directory: string,
  noteId: string,
  title: string,
  content: string,
  attachments: ImageAttachment[],
  options: ReturnType<typeof resolveOptions>,
) => {
  const versions = await listVersionFiles(directory, noteId)
  const latest = versions[0] && await readVersionFile(path.join(getHistoryDirectory(directory, noteId), normalizeNoteId(versions[0].id) + '.json'))
  if (
    latest?.title === title &&
    latest.content === content &&
    sameAttachments(latest.attachments, attachments)
  ) {
    return versions
  }

  const version: StickyNoteVersionFile = {
    version: 1,
    id: options.createId(),
    createdAt: nextUpdate(options.now(), versions[0]?.createdAt),
    title,
    content: content.slice(0, stickyNoteContentLimit),
    attachments: normalizeAttachments(attachments),
  }
  const historyDirectory = getHistoryDirectory(directory, noteId)
  // 版本列表仍只读有界的 JSON，恢复超长版本时再按同名文件读取完整正文。
  const file = path.join(historyDirectory, normalizeNoteId(version.id) + '.json')
  const fullText = content.length > stickyNoteContentLimit
  if (fullText) await atomicWrite(file + '.txt', content)
  await atomicWrite(file, JSON.stringify(fullText ? { ...version, fullText } : version, null, 2) + '\n')

  const nextVersions = [version, ...versions]
  for (const stale of nextVersions.slice(stickyNoteVersionLimit)) {
    const staleFile = path.join(historyDirectory, normalizeNoteId(stale.id) + '.json')
    await rm(staleFile, { force: true })
    await rm(staleFile + '.txt', { force: true })
  }
  return nextVersions.slice(0, stickyNoteVersionLimit)
}

const withWorkspaceQueue = async <T>(workspacePath: string, task: () => Promise<T>): Promise<T> => {
  const key = normalizeWorkspacePath(workspacePath)
  const previous = workspaceQueues.get(key) ?? Promise.resolve()
  const current = previous.catch(() => undefined).then(task)
  workspaceQueues.set(key, current)
  try {
    return await current
  } finally {
    if (workspaceQueues.get(key) === current) {
      workspaceQueues.delete(key)
    }
  }
}

export const waitForStickyNoteWrites = async () => {
  while (workspaceQueues.size) await Promise.all([...workspaceQueues.values()])
}

const loadStickyNoteInternal = async (
  workspacePath: string,
  noteId: string,
  options: ReturnType<typeof resolveOptions>,
): Promise<StickyNoteDocument> => {
  const directory = getStickyNoteWorkspaceDirectory(workspacePath, options.dataDir)
  const index = await readIndex(directory, workspacePath, noteId)
  const entry = index.notes[noteId]
  if (!entry) {
    throw new Error(`Sticky note not found: ${noteId}`)
  }
  const filePath = path.join(directory, entry.fileName)
  const fileStats = await stat(filePath).catch(() => null)
  if (!fileStats?.isFile()) {
    throw new Error(`Sticky note not found: ${noteId}`)
  }
  const content = await readFile(filePath, 'utf8')
  const versions = await listVersionFiles(directory, noteId)
  return {
    noteId,
    title: entry.title,
    fileName: entry.fileName,
    createdAt: entry.createdAt,
    updatedAt: entry.updatedAt,
    content,
    attachments: entry.attachments,
    preview: previewContent(content),
    versions: versions.map(toVersionSummary),
  }
}

export const ensureStickyNoteWorkspaceDirectory = async (
  workspacePath: string,
  options: StickyNoteStoreOptions = {},
) => withWorkspaceQueue(workspacePath, async () => {
  const resolved = resolveOptions(options)
  const directory = getStickyNoteWorkspaceDirectory(workspacePath, resolved.dataDir)
  await mkdir(directory, { recursive: true })
  const index = await readIndex(directory, workspacePath)
  if (!(await stat(getIndexPath(directory)).catch(() => null))) {
    await writeIndex(directory, index)
  }
  return directory
})

export const listStickyNotes = async (
  request: Pick<StickyNoteStoreRequest, 'workspacePath'>,
  options: StickyNoteStoreOptions = {},
) => {
  const resolved = resolveOptions(options)
  const directory = getStickyNoteWorkspaceDirectory(request.workspacePath, resolved.dataDir)
  const index = await readIndex(directory, request.workspacePath)
  const notes = (
    await Promise.all(
      Object.entries(index.notes).map(async ([noteId, entry]) => {
        const filePath = path.join(directory, entry.fileName)
        const fileStats = await stat(filePath).catch(() => null)
        if (!fileStats?.isFile()) return null
        const content = await readFile(filePath, 'utf8')
        return {
          noteId,
          title: entry.title,
          fileName: entry.fileName,
          createdAt: entry.createdAt,
          updatedAt: entry.updatedAt,
          preview: previewContent(content),
        } satisfies StickyNoteSummary
      }),
    )
  ).filter((note): note is StickyNoteSummary => note !== null)
  notes.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || a.noteId.localeCompare(b.noteId))
  return { notes }
}

export const searchStickyNotes = async (
  request: { workspacePath: string; query: string },
  options: StickyNoteStoreOptions = {},
) => {
  const query = request.query.trim().toLocaleLowerCase()
  if (!query) return listStickyNotes({ workspacePath: request.workspacePath }, options)

  const resolved = resolveOptions(options)
  const directory = getStickyNoteWorkspaceDirectory(request.workspacePath, resolved.dataDir)
  const index = await readIndex(directory, request.workspacePath)
  const matches = (
    await Promise.all(
      Object.entries(index.notes).map(async ([noteId, entry]) => {
        const filePath = path.join(directory, entry.fileName)
        const fileStats = await stat(filePath).catch(() => null)
        if (!fileStats?.isFile()) return null
        const content = await readFile(filePath, 'utf8')
        const normalizedTitle = entry.title.toLocaleLowerCase()
        const normalizedContent = content.toLocaleLowerCase()
        const titleIndex = normalizedTitle.indexOf(query)
        const contentIndex = normalizedContent.indexOf(query)
        if (titleIndex < 0 && contentIndex < 0) return null

        return {
          note: {
            noteId,
            title: entry.title,
            fileName: entry.fileName,
            createdAt: entry.createdAt,
            updatedAt: entry.updatedAt,
            preview: previewContent(content),
          } satisfies StickyNoteSummary,
          score: titleIndex === 0 ? 0 : titleIndex > 0 ? 1 : 2,
        }
      }),
    )
  ).filter((match): match is { note: StickyNoteSummary; score: number } => match !== null)

  matches.sort((left, right) =>
    left.score - right.score ||
    right.note.updatedAt.localeCompare(left.note.updatedAt) ||
    left.note.noteId.localeCompare(right.note.noteId),
  )
  return { notes: matches.map((match) => match.note) }
}

export const loadStickyNote = async (
  request: StickyNoteStoreRequest,
  options: StickyNoteStoreOptions = {},
) => loadStickyNoteInternal(request.workspacePath, request.noteId, resolveOptions(options))

export const saveStickyNote = async (
  request: StickyNoteSaveRequest,
  options: StickyNoteStoreOptions = {},
) => withWorkspaceQueue(request.workspacePath, async () => {
  const resolved = resolveOptions(options)
  const directory = getStickyNoteWorkspaceDirectory(request.workspacePath, resolved.dataDir)
  await mkdir(directory, { recursive: true })
  const index = await readIndex(directory, request.workspacePath)
  const existing = index.notes[request.noteId]
  const changes = request.changes
  const previous = existing && changes ? await readOptional(path.join(directory, existing.fileName)) : null
  const title = existing && changes && !changes.title ? existing.title : normalizeTitle(request.title)
  const content = changes && !changes.content && previous !== null ? previous : request.content
  const incoming = normalizeAttachments(request.attachments)
  const attachments = existing && changes && !changes.attachments ? existing.attachments
    : existing && changes?.appendImages ? [
      ...existing.attachments, ...incoming.filter(item => !existing.attachments.some(old => old.id === item.id)),
    ].slice(0, stickyNoteAttachmentLimit) : incoming
  if (existing && previous !== null && changes) {
    if (previous === content && title === existing.title && sameAttachments(existing.attachments, attachments)) {
      if (request.checkpoint) await addCheckpoint(directory, request.noteId, title, content, attachments, resolved)
      return loadStickyNoteInternal(request.workspacePath, request.noteId, resolved)
    }
    // 两卡都主动编辑时，先保留另一卡的实际版本，再接受后一次编辑。
    if (changes.baseUpdatedAt !== existing.updatedAt) {
      await addCheckpoint(directory, request.noteId, existing.title, previous, existing.attachments, resolved)
    }
  }
  const now = nextUpdate(resolved.now(), existing?.updatedAt)
  const fileName = buildFileName(title, request.noteId)
  const targetPath = path.join(directory, fileName)

  if (existing?.fileName && existing.fileName !== fileName) {
    const previousPath = path.join(directory, existing.fileName)
    const previousStats = await stat(previousPath).catch(() => null)
    if (previousStats?.isFile()) {
      await rename(previousPath, targetPath)
    }
  }

  await atomicWrite(targetPath, content)
  index.notes[request.noteId] = {
    title,
    fileName,
    createdAt: existing?.createdAt ?? now,
    updatedAt: now,
    attachments,
  }
  await writeIndex(directory, index)

  if (request.checkpoint) {
    await addCheckpoint(directory, request.noteId, title, content, attachments, resolved)
  }

  return loadStickyNoteInternal(request.workspacePath, request.noteId, resolved)
})

export const loadStickyNoteVersion = async (
  request: StickyNoteVersionRequest,
  options: StickyNoteStoreOptions = {},
) => {
  const resolved = resolveOptions(options)
  const directory = getStickyNoteWorkspaceDirectory(request.workspacePath, resolved.dataDir)
  const version = await readVersionFile(
    path.join(getHistoryDirectory(directory, request.noteId), `${normalizeNoteId(request.versionId)}.json`),
  )
  if (!version) {
    throw new Error(`Sticky note version not found: ${request.versionId}`)
  }
  return version
}

export const restoreStickyNoteVersion = async (
  request: StickyNoteVersionRequest,
  options: StickyNoteStoreOptions = {},
) => withWorkspaceQueue(request.workspacePath, async () => {
  const resolved = resolveOptions(options)
  const directory = getStickyNoteWorkspaceDirectory(request.workspacePath, resolved.dataDir)
  const current = await loadStickyNoteInternal(request.workspacePath, request.noteId, resolved)
  const target = await readVersionFile(
    path.join(getHistoryDirectory(directory, request.noteId), `${normalizeNoteId(request.versionId)}.json`),
  )
  if (!target) {
    throw new Error(`Sticky note version not found: ${request.versionId}`)
  }

  await addCheckpoint(
    directory,
    request.noteId,
    current.title,
    current.content,
    current.attachments,
    resolved,
  )
  const index = await readIndex(directory, request.workspacePath)
  const entry = index.notes[request.noteId]
  if (!entry) {
    throw new Error(`Sticky note not found: ${request.noteId}`)
  }
  const nextTitle = target.title
  const nextFileName = buildFileName(nextTitle, request.noteId)
  const currentPath = path.join(directory, entry.fileName)
  const nextPath = path.join(directory, nextFileName)
  if (currentPath !== nextPath) {
    await rename(currentPath, nextPath)
  }
  await atomicWrite(nextPath, target.content)
  index.notes[request.noteId] = {
    ...entry,
    title: nextTitle,
    fileName: nextFileName,
    updatedAt: nextUpdate(resolved.now(), entry.updatedAt),
    attachments: target.attachments,
  }
  await writeIndex(directory, index)
  return loadStickyNoteInternal(request.workspacePath, request.noteId, resolved)
})

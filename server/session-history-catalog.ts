import { createHash } from 'node:crypto'
import { mkdir, readFile, readdir, rename, stat, unlink, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { z } from 'zod'

import {
  chatMessageSchema,
  contextTransferSchema,
  sessionHistoryEntrySchema,
  type Provider,
  type SessionHistoryEntry,
  type SessionHistoryResult,
} from '../shared/schema.js'
import { findSessionHistoryHit } from '../shared/session-history-hit.js'
import { getAppDataDir } from './app-paths.js'
import {
  readDataMaintenanceLedger,
  runDataMaintenanceSlice,
  type DataMaintenancePhase,
  type DataMaintenanceTask,
} from './data-maintenance.js'

import { buildContentIndex, possibleHit, queryHashes } from './history-content-index.js'

const historyDirectoryName = 'session-history'
const catalogFileName = 'catalog.json'
const catalogSegmentPrefix = 'catalog-segment-'
const hiddenFileName = 'catalog-hidden.json'
const catalogTaskId = 'session-history-catalog'
const catalogTaskVersion = 3
const maxResults = 100
const maxCatalogEntries = 20_000
const maxSkippedRecheckPerSlice = 64

export const historyCatalogMaxFileBytes = 4 * 1024 * 1024
const defaultLimits = {
  maxFilesPerSlice: 64,
  maxFileBytes: historyCatalogMaxFileBytes,
  maxBytesPerSlice: 8 * 1024 * 1024,
  maxElapsedMs: 35,
}

export type SessionHistoryCatalogMaintenanceStatus = {
  phase: 'idle' | DataMaintenancePhase
  processed: number
  skipped: number
  total?: number
  lastSliceProcessed: number
  lastError?: string
}

type CatalogLimits = Partial<typeof defaultLimits>
type CatalogFileOps = {
  rename?: typeof rename
}

type HiddenCatalog = { entryIds: string[]; sessionKeys: string[] }

const catalogSummarySchema = z.object({
  signature: z.string().optional(),
  sourceFileName: z.string().min(1),
  entry: sessionHistoryEntrySchema,
})

// 症状：一个既超限又被频繁重写的 sidecar 让 catalog 切片在每一次 /api/session-history 前都空转重跑
//   （2 次 readdir + 最多 128 次 stat + 2 次原子 JSON 重写），phase 永远出不了 degraded。
// 根因：把可变的 size/mtime 当「已修好」信号，使「文件被重写」与「文件真被修好」不可区分；而
//   server/state-store.ts 每次保存都无条件重写已存在的 sidecar，legacy archive 又可达几十 MB
//   （2026-08-02 复现：4 MiB 上限外的 sidecar 每 tick 都重新进 pendingNames 再被 skip）。
// 为什么不改成「同一 stamp 只重试 N 次」：那还是拿字节指纹当信号，只是把死循环换成慢泄漏；
//   按跳过原因分流才能让「体积」这种单调条件用体积本身判定，同时保住 parse-error 的重试语义。
const catalogSkipReasonSchema = z.enum(['oversize', 'unreadable', 'parse-error', 'capacity'])

const catalogSkipStampSchema = z.object({
  name: z.string().min(1),
  size: z.number(),
  mtimeMs: z.number(),
  // 沿用 skippedFileStamps 自己的向后兼容思路：新增可缺省字段而不是换形状。旧 catalog.json（无
  // reason、甚至无 skippedFileStamps）照常解析，不触发整表重建；缺省成 parse-error 保留旧的
  // 「戳变了就重试一次」语义，超限文件最多多跑一轮就会带上 oversize 落定。
  reason: catalogSkipReasonSchema.default('parse-error'),
})

// 症状：一个 sidecar 首次索引失败后即使内容被修好也永不重试，phase 永远卡 degraded。
// 根因：全量指纹只含文件名集合，坏文件又被写进 knownFileNames 排除出待办队列（2026-08-02 实测：修好文件后 shouldRun 恒 false）。
// 为什么不把 size/mtime 塞进 sourceFingerprint：那条路径每次 GET /api/session-history 都跑，会给全部 N 个 sidecar 新增 N 次 stat；
// 改为只给「已跳过」这份小集合存字节指纹（stat 在切片里本来就做了，零额外 syscall），下一轮只重新 stat 它。
const catalogManifestSchema = z.object({
  contentIndex: z.literal(1).optional(),
  version: z.literal(3),
  sourceFingerprint: z.string(),
  knownFileNames: z.array(z.string().min(1)),
  skippedFileNames: z.array(z.string().min(1)).default([]),
  // 新增字段而不是把 skippedFileNames 改成对象数组：旧版 catalog.json 照常解析（不触发整表重建），
  // 且旧版代码读到新 manifest 时 zod 只会剥掉这个未知键，降级安装同样不会重建。
  skippedFileStamps: z.array(catalogSkipStampSchema).default([]),
  segments: z.array(z.string().min(1)),
})

const catalogSegmentSchema = z.object({
  version: z.literal(1),
  entries: z.array(catalogSummarySchema),
})

type SessionHistoryCatalogManifest = z.infer<typeof catalogManifestSchema>
type SessionHistoryCatalogSegment = z.infer<typeof catalogSegmentSchema>
type CatalogSkipStamp = z.infer<typeof catalogSkipStampSchema>
type CatalogSkipReason = z.infer<typeof catalogSkipReasonSchema>
type ResolvedCatalogLimits = typeof defaultLimits

const emptyCatalogManifest = (): SessionHistoryCatalogManifest => ({
  contentIndex: 1,
  version: 3,
  sourceFingerprint: '',
  knownFileNames: [],
  skippedFileNames: [],
  skippedFileStamps: [],
  segments: [],
})

type CatalogCacheEntry = {
  segments: string[]
  entriesById: Map<string, z.infer<typeof catalogSummarySchema>>
}

const catalogCache = new Map<string, CatalogCacheEntry>()

const normalizePath = (value: string) => path.resolve(value).toLocaleLowerCase()
const sessionKey = (provider: Provider, sessionId: string | undefined) =>
  sessionId?.trim() ? `${provider}:${sessionId.trim()}` : ''

const getHistoryDirectory = (dataDir = getAppDataDir()) => path.join(dataDir, historyDirectoryName)
const getCatalogPath = (dataDir = getAppDataDir()) => path.join(getHistoryDirectory(dataDir), catalogFileName)
const getCatalogSegmentDirectory = (dataDir = getAppDataDir()) =>
  path.join(dataDir, 'maintenance', 'session-history-catalog')

const listSidecarNames = async (dataDir: string) => {
  try {
    return (await readdir(getHistoryDirectory(dataDir)))
      .filter((name) =>
        name.endsWith('.json') &&
        ![catalogFileName, hiddenFileName].includes(name) &&
        !name.startsWith(catalogSegmentPrefix),
      )
      .sort((left, right) => left.localeCompare(right))
  } catch {
    return []
  }
}

const fingerprintNames = (names: string[]) => createHash('sha256').update(names.join('\0')).digest('hex')

// A sidecar that cannot be stat'ed still needs a stable stamp, otherwise it would look "changed"
// on every slice and turn each history request into a manifest rewrite.
const unreadableSkipStamp = { size: -1, mtimeMs: -1 }

const readSkipStamp = async (directory: string, name: string) => {
  try {
    const stats = await stat(path.join(directory, name))
    return { size: stats.size, mtimeMs: stats.mtimeMs }
  } catch {
    return unreadableSkipStamp
  }
}

// 每个 skip 原因用它自己的「消失条件」判定，而不是统一看字节指纹是否变化。
const isSkipRepaired = (
  previous: CatalogSkipStamp | undefined,
  current: { size: number; mtimeMs: number },
  limits: ResolvedCatalogLimits,
) => {
  // A legacy manifest has no stamps at all, so the first new run retries those names once and
  // records their stamp; a still-broken file then settles back into "unchanged" instead of looping.
  if (!previous) return true
  // 体积超限只由体积决定：重写/继续增长都不算修好，只有真的降到预算以内才重试。stat 失败
  // （size 为 -1）刻意不算修好，否则一个间歇性锁住的文件会在 oversize/unreadable 之间来回抖。
  if (previous.reason === 'oversize') {
    return current.size >= 0 && current.size <= limits.maxFileBytes && current.size <= limits.maxBytesPerSlice
  }
  // 目录已经装满 maxCatalogEntries，重写单个文件不会腾出位置；knownFileNames 只增不减，所以这
  // 条只能靠 catalogTaskVersion 提升后的整表重建来解，不该每 tick 重试。
  if (previous.reason === 'capacity') return false
  return previous.size !== current.size || previous.mtimeMs !== current.mtimeMs
}

// 轮转游标刻意只存在内存里：写进 manifest 就意味着每个维护 tick 都要重写 catalog.json，而这一轮
// 修的就是这种写放大。进程内连续几次 tick 就能扫完整个 skip 集合，重启后从头开始也无损。
const skippedRecheckCursors = new Map<string, string>()

// Only previously skipped sidecars are re-stat'ed, never the full directory. The window is capped so a
// pathological catalog (e.g. everything past `maxCatalogEntries`) cannot turn one list request into
// thousands of syscalls; a skip set larger than the cap is swept in rotating windows across
// consecutive slices instead of rechecking the same fixed prefix forever.
const findRepairedSkippedNames = async (
  dataDir: string,
  manifest: SessionHistoryCatalogManifest,
  currentNames: Set<string>,
  limits: ResolvedCatalogLimits,
) => {
  const candidates = manifest.skippedFileNames
    .filter((name) => currentNames.has(name))
    .sort((left, right) => left.localeCompare(right))
  if (candidates.length === 0) return []

  const stamps = new Map(manifest.skippedFileStamps.map((stamp) => [stamp.name, stamp]))
  const cursorKey = normalizePath(dataDir)
  const cursor = skippedRecheckCursors.get(cursorKey) ?? ''
  const startIndex = Math.max(0, candidates.findIndex((name) => name.localeCompare(cursor) > 0))
  const windowSize = Math.min(candidates.length, maxSkippedRecheckPerSlice)
  const directory = getHistoryDirectory(dataDir)
  const repaired: string[] = []
  let lastChecked = ''

  for (let offset = 0; offset < windowSize; offset += 1) {
    const name = candidates[(startIndex + offset) % candidates.length]
    if (!name) continue
    lastChecked = name
    if (isSkipRepaired(stamps.get(name), await readSkipStamp(directory, name), limits)) {
      repaired.push(name)
    }
  }

  // A window that already covered every candidate restarts from the beginning, so the common
  // small-skip-set case keeps a stable, cursor-independent order.
  skippedRecheckCursors.set(cursorKey, windowSize < candidates.length ? lastChecked : '')
  return repaired
}

const readHiddenCatalog = async (directory: string, strict = false): Promise<HiddenCatalog> => {
  try {
    const parsed = JSON.parse(await readFile(path.join(directory, hiddenFileName), 'utf8')) as Partial<HiddenCatalog>
    if (strict && (!Array.isArray(parsed.entryIds) || !Array.isArray(parsed.sessionKeys))) throw new Error('Invalid visibility data')
    return {
      entryIds: Array.isArray(parsed.entryIds) ? parsed.entryIds.filter((value): value is string => typeof value === 'string') : [],
      sessionKeys: Array.isArray(parsed.sessionKeys) ? parsed.sessionKeys.filter((value): value is string => typeof value === 'string') : [],
    }
  } catch (error) {
    if (strict && (error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    return { entryIds: [], sessionKeys: [] }
  }
}

// Provider 读取设置也会走启动路径。沿用归档登记的文件戳，避免每次调用都解析隐藏名单。
let hiddenIdCache: { file: string; stamp: string; ids: ReadonlySet<string> } | undefined
export const readHiddenHistoryIds = async (dataDir: string): Promise<ReadonlySet<string>> => {
  const directory = getHistoryDirectory(dataDir)
  const file = path.join(directory, hiddenFileName)
  const info = await stat(file).catch(error => {
    if (error.code !== 'ENOENT') throw error
    return null
  })
  if (!info) return new Set()
  const stamp = info.size + ':' + info.mtimeMs + ':' + info.ino
  if (hiddenIdCache?.file === file && hiddenIdCache.stamp === stamp) return hiddenIdCache.ids
  const ids = new Set((await readHiddenCatalog(directory)).entryIds)
  hiddenIdCache = { file, stamp, ids }
  return ids
}

const writeHiddenCatalog = async (directory: string, catalog: HiddenCatalog) => {
  await mkdir(directory, { recursive: true })
  const target = path.join(directory, hiddenFileName)
  const temporary = `${target}.tmp`
  try {
    await writeFile(temporary, `${JSON.stringify(catalog, null, 2)}\n`, 'utf8')
    JSON.parse(await readFile(temporary, 'utf8'))
    await rename(temporary, target)
    hiddenIdCache = undefined
  } catch (error) {
    await unlink(temporary).catch(() => undefined)
    throw error
  }
}

const readCatalogManifest = async (dataDir: string): Promise<SessionHistoryCatalogManifest> => {
  try {
    return catalogManifestSchema.parse(JSON.parse(await readFile(getCatalogPath(dataDir), 'utf8')))
  } catch {
    return emptyCatalogManifest()
  }
}

const writeValidatedJson = async <T>(
  target: string,
  value: T,
  schema: { parse: (input: unknown) => T },
  fileOps: CatalogFileOps = {},
) => {
  await mkdir(path.dirname(target), { recursive: true })
  const temporary = `${target}.tmp`
  const renameFile = fileOps.rename ?? rename
  try {
    const validated = schema.parse(value)
    await writeFile(temporary, `${JSON.stringify(validated, null, 2)}\n`, 'utf8')
    schema.parse(JSON.parse(await readFile(temporary, 'utf8')))
    await renameFile(temporary, target)
  } catch (error) {
    await unlink(temporary).catch(() => undefined)
    throw error
  }
}

const writeCatalogManifest = async (
  dataDir: string,
  manifest: SessionHistoryCatalogManifest,
  fileOps: CatalogFileOps = {},
) => writeValidatedJson(getCatalogPath(dataDir), manifest, catalogManifestSchema, fileOps)

const writeCatalogSegment = async (
  dataDir: string,
  fileName: string,
  segment: SessionHistoryCatalogSegment,
  fileOps: CatalogFileOps = {},
) => writeValidatedJson(
  path.join(getCatalogSegmentDirectory(dataDir), fileName),
  segment,
  catalogSegmentSchema,
  fileOps,
)

const readCatalogEntries = async (
  dataDir: string,
  manifest: SessionHistoryCatalogManifest,
) => {
  const key = path.resolve(dataDir).toLocaleLowerCase()
  let cached = catalogCache.get(key)
  const cacheIsPrefix = cached && cached.segments.every((segment, index) => manifest.segments[index] === segment)
  if (!cached || !cacheIsPrefix) {
    cached = { segments: [], entriesById: new Map() }
  }

  for (const segmentName of manifest.segments.slice(cached.segments.length)) {
    try {
      const segment = catalogSegmentSchema.parse(JSON.parse(
        await readFile(path.join(getCatalogSegmentDirectory(dataDir), segmentName), 'utf8'),
      ))
      for (const summary of segment.entries) {
        cached.entriesById.set(summary.entry.id, summary)
      }
      cached.segments.push(segmentName)
    } catch {
      // A missing/damaged derived segment is ignored. Source sidecars stay safe,
      // and a future task version can rebuild the derived catalog.
    }
  }

  catalogCache.set(key, cached)
  return [...cached.entriesById.values()]
}

const parseCatalogSource = (content: string, sourceFileName: string) =>
  indexedSummary(JSON.parse(content), sourceFileName)

const indexedSummary = (raw: Record<string, unknown>, name: string) => ({
  ...summarizeArchive(raw, name),
  signature: buildContentIndex(Array.isArray(raw.messages) ? raw.messages : []),
})

// 手动归档标记独立于可重建目录，新归档不必等旧记录排完队才能检索。
const archiveRegister = (dataDir: string) => path.join(dataDir, 'history-archive-index.json')
const archiveRows = catalogSummarySchema.array()
let registerCache: { path: string; stamp: string; rows: z.infer<typeof archiveRows> } | undefined
export const readArchiveRegister = async (dataDir: string) => {
  const file = archiveRegister(dataDir)
  try {
    const info = await stat(file)
    const stamp = info.size + ':' + info.mtimeMs + ':' + info.ino
    if (registerCache?.path === file && registerCache.stamp === stamp) return registerCache.rows
    const rows = archiveRows.parse(JSON.parse(await readFile(file, 'utf8')))
    registerCache = {path:file, stamp, rows}
    return rows
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
    throw error
  }
}

// 调用者持有状态写锁。只保存摘要和哈希，不复制聊天正文。
export const registerArchive = async (entry: SessionHistoryEntry, dataDir: string, name: string) => {
  const rows = await readArchiveRegister(dataDir)
  const row = indexedSummary(entry, name)
  row.entry.archiveKind = entry.id.startsWith('idle-') ? 'idle' : 'manual'
  row.entry.contextTransfer = undefined
  if (row.entry.archiveKind === 'manual') row.entry.archivedAt = new Date().toISOString()
  const last = entry.messages.at(-1)
  row.entry.messages = last ? [{id:last.id,role:last.role,content:'',createdAt:last.createdAt}] : []
  await writeValidatedJson(archiveRegister(dataDir), [row, ...rows.filter(r => r.entry.id !== entry.id)], archiveRows)
  registerCache = undefined
}

export const unregisterArchive = async (id: string, dataDir: string) => {
  const rows = await readArchiveRegister(dataDir)
  const next = rows.filter(row => row.entry.id !== id)
  if (next.length !== rows.length) await writeValidatedJson(archiveRegister(dataDir), next, archiveRows)
  registerCache = undefined
}

const summarizeArchive = (raw: Record<string, unknown>, sourceFileName: string) => {
  const messages = Array.isArray(raw.messages) ? raw.messages : null
  if (
    typeof raw.id !== 'string' || !raw.id.trim() ||
    typeof raw.title !== 'string' || !raw.title.trim() ||
    !['codex', 'claude', 'gemini'].includes(String(raw.provider)) ||
    typeof raw.workspacePath !== 'string' || !raw.workspacePath.trim() ||
    typeof raw.archivedAt !== 'string' || Number.isNaN(Date.parse(raw.archivedAt)) ||
    !messages
  ) {
    throw new Error('Invalid session history sidecar metadata')
  }

  const lastMessageResult = chatMessageSchema.safeParse(messages.at(-1))
  const lastMessage = lastMessageResult.success ? lastMessageResult.data : undefined
  const lifecycleMessages =
    lastMessage?.meta?.kind === 'run-stopped' && ['manual', 'user-interrupt'].includes(lastMessage.meta.stopReason ?? '')
      ? [{ ...lastMessage, content: '' }]
      : []
  const contextTransferResult = contextTransferSchema.safeParse(raw.contextTransfer)
  const storedMessageCount = typeof raw.messageCount === 'number' && Number.isFinite(raw.messageCount)
    ? Math.max(0, Math.trunc(raw.messageCount))
    : 0

  return catalogSummarySchema.parse({
    sourceFileName,
    entry: {
      id: raw.id,
      title: raw.title,
      sessionId: typeof raw.sessionId === 'string' ? raw.sessionId : undefined,
      sessionModel: typeof raw.sessionModel === 'string' ? raw.sessionModel : undefined,
      contextTransfer: contextTransferResult.success ? contextTransferResult.data : undefined,
      provider: raw.provider,
      model: typeof raw.model === 'string' ? raw.model : '',
      workspacePath: raw.workspacePath,
      archivedAt: raw.archivedAt,
      lastUsedAt: typeof raw.lastUsedAt === 'number' && Number.isSafeInteger(raw.lastUsedAt) && raw.lastUsedAt > 0
        ? raw.lastUsedAt : undefined,
      messageCount: Math.max(storedMessageCount, messages.length),
      messages: lifecycleMessages,
      messagesPreview: true,
    },
  })
}

const resolveLimits = (limits: CatalogLimits | undefined) => ({
  maxFilesPerSlice: Math.max(1, Math.trunc(limits?.maxFilesPerSlice ?? defaultLimits.maxFilesPerSlice)),
  maxFileBytes: Math.max(1, Math.trunc(limits?.maxFileBytes ?? defaultLimits.maxFileBytes)),
  maxBytesPerSlice: Math.max(1, Math.trunc(limits?.maxBytesPerSlice ?? defaultLimits.maxBytesPerSlice)),
  maxElapsedMs: Math.max(1, Math.trunc(limits?.maxElapsedMs ?? defaultLimits.maxElapsedMs)),
})

const createSessionHistoryCatalogTask = ({
  dataDir,
  limits,
  fileOps,
  onSlice,
}: {
  dataDir: string
  limits?: CatalogLimits
  fileOps?: CatalogFileOps
  onSlice: (processed: number) => void
}): DataMaintenanceTask => {
  const safeLimits = resolveLimits(limits)
  // `shouldRun` 和 `runSlice` 在同一个切片里各读一次 manifest，原来会把同一批文件 stat 两遍
  // （最多 128 次串行 syscall）。memo 挂在这个任务实例的闭包上，实例只服务一次切片，跨 tick 不会
  // 复用，所以不存在缓存过期问题；键不匹配就照常重算。
  let repairedMemo: { key: string; names: string[] } | undefined
  const repairedSkippedNames = async (
    manifest: SessionHistoryCatalogManifest,
    currentNames: Set<string>,
    sourceFingerprint: string,
  ) => {
    const key = [
      sourceFingerprint,
      String(manifest.skippedFileStamps.length),
      ...manifest.skippedFileNames,
    ].join('\0')
    if (repairedMemo?.key === key) return repairedMemo.names
    const names = await findRepairedSkippedNames(dataDir, manifest, currentNames, safeLimits)
    repairedMemo = { key, names }
    return names
  }

  return {
    id: catalogTaskId,
    version: catalogTaskVersion,
    async shouldRun({ previous }) {
      const names = await listSidecarNames(dataDir)
      const manifest = await readCatalogManifest(dataDir)
      const sourceFingerprint = fingerprintNames(names)
      const changed = manifest.sourceFingerprint !== sourceFingerprint
      if (!previous || previous.phase === 'running' || changed || !manifest.contentIndex) return true
      // Healthy catalogs have no skipped names, so the common path still ends here without extra IO.
      return (await repairedSkippedNames(manifest, new Set(names), sourceFingerprint)).length > 0
    },
    async runSlice({ previous }) {
      const names = await listSidecarNames(dataDir)
      const currentNames = new Set(names)
      const sourceFingerprint = fingerprintNames(names)
      const manifest = await readCatalogManifest(dataDir)
      // 迁移期间保留原摘要供标题搜索，按原维护预算分片补建正文指纹。
      if (!manifest.contentIndex) manifest.knownFileNames = []
      const knownFileNames = new Set(manifest.knownFileNames)
      const repairedNames = new Set(await repairedSkippedNames(manifest, currentNames, sourceFingerprint))
      const pendingNames = names.filter((name) => !knownFileNames.has(name) || repairedNames.has(name))
      // 旧版自动归档没有独立登记表，迁移时优先让这些条目可检索。
      const priority = (name: string) => Number(name.startsWith('aWRsZS') || name.startsWith('idle-'))
      pendingNames.sort((a,b) => priority(b) - priority(a))
      const newPass = previous?.phase !== 'running'
      const summaries: Array<z.infer<typeof catalogSummarySchema>> = []
      const processedNames: string[] = []
      const skippedNames: string[] = []
      const skipStamps = new Map<string, CatalogSkipStamp>()
      const recordSkip = (name: string, stamp: { size: number; mtimeMs: number }, reason: CatalogSkipReason) => {
        skippedNames.push(name)
        skipStamps.set(name, { name, size: stamp.size, mtimeMs: stamp.mtimeMs, reason })
      }
      let processed = 0
      let skipped = 0
      let bytes = 0
      let cursor = previous?.cursor
      let index = 0
      const startedAt = Date.now()

      for (; index < pendingNames.length; index += 1) {
        if (processed >= safeLimits.maxFilesPerSlice || Date.now() - startedAt >= safeLimits.maxElapsedMs) {
          break
        }
        const name = pendingNames[index]
        if (!name) continue
        const filePath = path.join(getHistoryDirectory(dataDir), name)
        let size = 0
        let stamp = unreadableSkipStamp
        try {
          const stats = await stat(filePath)
          size = stats.size
          stamp = { size: stats.size, mtimeMs: stats.mtimeMs }
        } catch {
          processed += 1
          skipped += 1
          cursor = name
          processedNames.push(name)
          recordSkip(name, unreadableSkipStamp, 'unreadable')
          continue
        }

        if (
          size > safeLimits.maxFileBytes ||
          size > safeLimits.maxBytesPerSlice ||
          (processed > 0 && bytes + size > safeLimits.maxBytesPerSlice)
        ) {
          if (processed > 0 && size <= safeLimits.maxFileBytes && size <= safeLimits.maxBytesPerSlice) {
            break
          }
          processed += 1
          skipped += 1
          cursor = name
          processedNames.push(name)
          recordSkip(name, stamp, 'oversize')
          continue
        }

        try {
          const summary = parseCatalogSource(await readFile(filePath, 'utf8'), name)
          if (manifest.knownFileNames.length + processed >= maxCatalogEntries) {
            skipped += 1
            recordSkip(name, stamp, 'capacity')
          } else {
            summaries.push(summary)
          }
        } catch {
          skipped += 1
          recordSkip(name, stamp, 'parse-error')
        }
        bytes += size
        processed += 1
        cursor = name
        processedNames.push(name)
      }

      onSlice(processed)
      const reachedEnd = index >= pendingNames.length
      const skippedThisSlice = new Set(skippedNames)
      // A retried sidecar that finally parses has to leave the skip list, or the catalog would stay
      // degraded forever even though its entry is already back in the index.
      const reindexedNames = new Set(processedNames.filter((name) => !skippedThisSlice.has(name)))
      const persistentSkippedNames = [...new Set([
        ...manifest.skippedFileNames.filter((name) => currentNames.has(name) && !reindexedNames.has(name)),
        ...skippedNames,
      ])]
      const previousSkipStamps = new Map(manifest.skippedFileStamps.map((entry) => [entry.name, entry]))
      const persistentSkippedStamps = persistentSkippedNames.flatMap((name) => {
        const stamp = skipStamps.get(name) ?? previousSkipStamps.get(name)
        return stamp ? [stamp] : []
      })
      const phase: DataMaintenancePhase = reachedEnd
        ? persistentSkippedNames.length > 0 ? 'degraded' : 'complete'
        : 'running'

      let segmentName: string | undefined
      if (summaries.length > 0) {
        segmentName = `${catalogSegmentPrefix}${createHash('sha256')
          .update(processedNames.join('\0'))
          .digest('hex')
          .slice(0, 24)}.json`
        await writeCatalogSegment(dataDir, segmentName, {
          version: 1,
          entries: summaries,
        }, fileOps)
      }

      await writeCatalogManifest(dataDir, {
        version: 3,
        contentIndex: 1,
        sourceFingerprint,
        // Retried names are already known, so the union keeps the list from growing on every repair.
        knownFileNames: [...new Set([...manifest.knownFileNames, ...processedNames])],
        skippedFileNames: persistentSkippedNames,
        skippedFileStamps: persistentSkippedStamps,
        segments: segmentName ? [...manifest.segments, segmentName] : manifest.segments,
      }, fileOps)

      return {
        phase,
        cursor,
        processedDelta: processed,
        skippedDelta: newPass ? persistentSkippedNames.length : skipped,
        total: newPass ? pendingNames.length : previous?.total ?? pendingNames.length,
        replaceProgress: newPass,
      }
    },
  }
}

// 删除一条归档必须同时丢掉这份进程内派生缓存，否则同一次运行里紧接着的历史搜索
// 仍会从旧 segment 里把它读回来，用户看到「删了又出现」。按 dataDir 定点清，避免
// 打包版多数据目录场景互相清空对方的缓存。
export const invalidateSessionHistoryCatalogCache = (dataDir = getAppDataDir()) => {
  catalogCache.delete(path.resolve(dataDir).toLocaleLowerCase())
  overflowSummaries.clear()
}

export const resetSessionHistoryCatalogCacheForTests = () => {
  registerCache = undefined
  // 刻意不清 `skippedRecheckCursors`：它按 dataDir 分键，测试各自用独立临时目录不会串味，而清掉
  // 会让「连续切片轮转扫完整个 skip 集合」这条覆盖在测试里退化成永远重扫同一个前缀。
  catalogCache.clear()
  overflowSummaries.clear()
}

export const runSessionHistoryCatalogMaintenanceSlice = async ({
  dataDir = getAppDataDir(),
  limits,
  fileOps,
}: {
  dataDir?: string
  limits?: CatalogLimits
  fileOps?: CatalogFileOps
} = {}): Promise<SessionHistoryCatalogMaintenanceStatus> => {
  const before = (await readDataMaintenanceLedger(dataDir)).tasks[catalogTaskId]
  let lastSliceProcessed = 0
  const ledger = await runDataMaintenanceSlice({
    dataDir,
    tasks: [createSessionHistoryCatalogTask({
      dataDir,
      limits,
      fileOps,
      onSlice: (processed) => {
        lastSliceProcessed = processed
      },
    })],
  })
  const state = ledger.tasks[catalogTaskId]
  if (!state) {
    return { phase: 'idle', processed: 0, skipped: 0, lastSliceProcessed: 0 }
  }
  if (lastSliceProcessed === 0 && before && state.processed > before.processed) {
    lastSliceProcessed = state.processed - before.processed
  }
  return {
    phase: state.phase,
    processed: state.processed,
    skipped: state.skipped,
    total: state.total,
    lastSliceProcessed,
    lastError: state.lastError,
  }
}

const getMaintenanceStatus = async (dataDir: string): Promise<SessionHistoryCatalogMaintenanceStatus> => {
  const state = (await readDataMaintenanceLedger(dataDir)).tasks[catalogTaskId]
  return state
    ? {
        phase: state.phase,
        processed: state.processed,
        skipped: state.skipped,
        total: state.total,
        lastSliceProcessed: 0,
        lastError: state.lastError,
      }
    : { phase: 'idle', processed: 0, skipped: 0, lastSliceProcessed: 0 }
}

const overflowSummaries = new Map<string, { size: number; mtimeMs: number; entry: SessionHistoryEntry; signature: string }>()

const metadataSearchText = (entry: SessionHistoryEntry) => [
  entry.title,
  entry.sessionId ?? '',
  entry.provider,
  entry.model,
  entry.workspacePath,
].join('\n').toLocaleLowerCase()

// AI 回查只允许本项目已归档的会话。每次读取都重查登记、隐藏状态；
// 不能把已恢复后遗留的旧目录摘要当成读取授权。
export const projectArchiveRows = async (workspacePath: string, dataDir: string) => {
  const hidden = await readHiddenCatalog(getHistoryDirectory(dataDir), true)
  const ids = new Set(hidden.entryIds)
  const sessions = new Set(hidden.sessionKeys)
  const rows = new Map((await readArchiveRegister(dataDir)).map(row => [row.entry.id, row]))
  for (const row of await readCatalogEntries(dataDir, await readCatalogManifest(dataDir))) {
    if (row.entry.id.startsWith('idle-') && !rows.has(row.entry.id)) rows.set(row.entry.id, row)
  }
  return [...rows.values()].filter(({entry}) => sameArchiveProject(entry.workspacePath, workspacePath) &&
    !ids.has(entry.id) && !sessions.has(sessionKey(entry.provider, entry.sessionId)))
}

export const sameArchiveProject = (a: string, b: string) =>
  !!a.trim() && !!b.trim() && (process.platform === 'win32'
    ? normalizePath(a) === normalizePath(b) : path.resolve(a) === path.resolve(b))

export const listInternalSessionHistory = async ({
  workspacePath,
  query,
  idleOnly,
  includeArchived = false,
  candidateOffset = 0,
  onReadBody,
  archiveOffset,
  dataDir = getAppDataDir(),
}: {
  workspacePath: string
  query: string
  includeArchived?: boolean
  candidateOffset?: number
  onReadBody?: () => void
  idleOnly?: boolean
  archiveOffset?: number
  dataDir?: string
}): Promise<{
  entries: SessionHistoryResult[]
  archivedSessionKeys?: string[]
  nextCandidateOffset?: number
  total: number
  maintenance: SessionHistoryCatalogMaintenanceStatus
}> => {
  const manifest = await readCatalogManifest(dataDir)
  const archived = await readArchiveRegister(dataDir)
  const explicitIds = new Set(archived.map(row => row.entry.id))
  const catalogEntries = [...archived, ...(await readCatalogEntries(dataDir, manifest)).filter(row => !explicitIds.has(row.entry.id))]
  const hidden = await readHiddenCatalog(getHistoryDirectory(dataDir))
  const hiddenIds = new Set(hidden.entryIds)
  const hiddenSessions = new Set(hidden.sessionKeys)
  if (idleOnly || archiveOffset !== undefined) {
    // 首次打开时目录维护可能还没追上新归档。按类型和页码补读，
    // 不能把首页的 50 条当全集，也不能拿备份把已删除或已恢复的会话重新列出。
    const byName = new Map(catalogEntries.map(row => [row.sourceFileName, row.entry]))
    const entries: SessionHistoryResult[] = []
    const files: { name: string; id: string; time: number }[] = []
    const seen = new Set<string>()
    for (const name of await listSidecarNames(dataDir)) {
      if (!/^[\w-]+\.json$/.test(name)) continue
      const rawName = name.slice(0, -5)
      const indexed = byName.get(name)
      const decoded = Buffer.from(rawName, 'base64url').toString()
      const id = indexed?.id ?? (/^[\w-]+$/.test(decoded) ? decoded : rawName)
      if (id.startsWith('idle-') !== !!idleOnly || hiddenIds.has(id) || seen.has(id) ||
          (indexed && hiddenSessions.has(sessionKey(indexed.provider, indexed.sessionId)))) continue
      seen.add(id)
      files.push({ name, id, time: indexed ? Date.parse(indexed.archivedAt) : 0 })
    }
    // 历史目录可能有近千 MB 正文。索引还未追上时用文件时间辅助排序，绝不整库读入。
    if (!idleOnly) {
      const missing = files.filter(f => !f.time)
      for (let i = 0; i < missing.length; i += 32) {
        await Promise.all(missing.slice(i, i + 32).map(async f => {
          f.time = await stat(path.join(getHistoryDirectory(dataDir), f.name)).then(s => s.mtimeMs, () => 0)
        }))
      }
      files.sort((a, b) => b.time - a.time || a.id.localeCompare(b.id))
    }
    const page = idleOnly ? files : files.slice(archiveOffset, (archiveOffset ?? 0) + 50)
    for (const { name, id } of page) {
      try {
        let entry = byName.get(name)
        if (!entry?.lastUsedAt && !entry?.archiveKind) {
          const file = path.join(getHistoryDirectory(dataDir), name)
          if ((await stat(file)).size > historyCatalogMaxFileBytes) continue
          const raw = JSON.parse(await readFile(file, 'utf8'))
          entry = summarizeArchive(raw, name).entry
          const last = chatMessageSchema.safeParse(raw.messages.at(-1))
          if (!entry.lastUsedAt && last.success) {
            entry.messages = [{ id: last.data.id, role: last.data.role, content: '', createdAt: last.data.createdAt }]
          }
        }
        const key = sessionKey(entry.provider, entry.sessionId)
        if (entry.id === id && !(key && hiddenSessions.has(key))) {
          entries.push({ ...entry, contextTransfer: undefined, archivedDraft: undefined })
        }
      } catch { /* 单个坏档不能挡住其他会话。 */ }
    }
    entries.sort((a, b) => b.archivedAt.localeCompare(a.archivedAt))
    return { entries, total: idleOnly ? entries.length : files.length, maintenance: await getMaintenanceStatus(dataDir) }
  }
  const normalizedWorkspace = normalizePath(workspacePath)
  const normalizedQuery = query.trim().toLocaleLowerCase()
  const hashes = queryHashes(normalizedQuery)
  const visible = (entry: SessionHistoryEntry) => {
    const key = sessionKey(entry.provider, entry.sessionId)
    return (includeArchived || (!entry.id.startsWith('idle-') && !explicitIds.has(entry.id))) &&
      normalizePath(entry.workspacePath) === normalizedWorkspace &&
      !hiddenIds.has(entry.id) && !(key && hiddenSessions.has(key))
  }
  const candidates: SessionHistoryResult[] = []
  // 预算限制的是每一批的开销，不是总共能搜到的条数。字符组合可能分散在
  // 不同消息中，前 100 个候选即使全都误中，仍必须能继续核验更早的结果。
  type Candidate = { name: string; entry?: SessionHistoryResult; metadata?: boolean; readBody?: boolean }
  const pending: Candidate[] = []
  for (const { entry: original, sourceFileName, signature } of catalogEntries) {
    const entry = original.id.startsWith('idle-') ? { ...original, archiveKind: 'idle' as const } : original
    if (!visible(entry)) continue
    if (!normalizedQuery) {
      candidates.push(entry)
      continue
    }
    const metadata = metadataSearchText(entry).includes(normalizedQuery)
    const readBody = possibleHit(signature, hashes)
    if (metadata || readBody) pending.push({ name:sourceFileName, entry, metadata, readBody })
  }

  pending.sort((a,b) => (b.entry?.archivedAt ?? '').localeCompare(a.entry?.archivedAt ?? '') ||
    a.name.localeCompare(b.name))
  const directory = getHistoryDirectory(dataDir)
  if (normalizedQuery) {
    // 固定超出目录容量的记录的位置。命中缓存也不移除占位，否则翻页会错位。
    const registered = new Set(archived.map(row => row.sourceFileName))
    for (const stamp of manifest.skippedFileStamps) {
      if (stamp.reason !== 'capacity' || registered.has(stamp.name)) continue
      const cached = overflowSummaries.get(path.join(directory, stamp.name))
      if (cached && cached.size === stamp.size && cached.mtimeMs === stamp.mtimeMs) {
        const {entry, signature} = cached
        const metadata = visible(entry) && metadataSearchText(entry).includes(normalizedQuery)
        pending.push({name: stamp.name, entry, metadata, readBody:visible(entry) && possibleHit(signature, hashes)})
      } else pending.push({ name:stamp.name, readBody:true })
    }
  }
  const page = pending.slice(candidateOffset, candidateOffset + maxResults)
  const end = candidateOffset + page.length
  let cursor = 0
  const scan = async () => {
    while (cursor < page.length) {
      const { name, entry, metadata, readBody } = page[cursor++]
      const result = metadata && entry ? { ...entry } : undefined
      if (result) candidates.push(result)
      if (!readBody || !/^[a-zA-Z0-9_-]+\.json$/.test(name)) continue
      try {
        const file = path.join(directory, name)
        const fileStat = await stat(file)
        if (fileStat.size > defaultLimits.maxFileBytes) continue
        onReadBody?.()
        const raw = JSON.parse(await readFile(file, 'utf8')) as Record<string, unknown>
        const summary = entry ?? summarizeArchive(raw, name).entry
        if (!entry && overflowSummaries.size < 10_000) {
          overflowSummaries.set(file, {
            size:fileStat.size, mtimeMs:fileStat.mtimeMs, entry:summary,
            signature:buildContentIndex(Array.isArray(raw.messages) ? raw.messages : []),
          })
        }
        if (!visible(summary) || raw.id !== summary.id || typeof raw.workspacePath !== 'string' ||
          normalizePath(raw.workspacePath) !== normalizedWorkspace) continue
        const hit = Array.isArray(raw.messages) ? findSessionHistoryHit(raw.messages, normalizedQuery) : undefined
        if (result) {
          if (hit) result.hit = hit
        } else if (hit || metadataSearchText(summary).includes(normalizedQuery)) {
          candidates.push(hit ? { ...summary, hit } : summary)
        }
      } catch {
        // One damaged archive must not discard other matches.
      }
    }
  }
  await Promise.all(Array.from({length:Math.min(4, page.length)}, scan))
  candidates.sort((left, right) => right.archivedAt.localeCompare(left.archivedAt))

  const seenSessions = new Set<string>()
  const unique = candidates.filter((entry) => {
    const key = sessionKey(entry.provider, entry.sessionId)
    if (!key) return true
    if (seenSessions.has(key)) return false
    seenSessions.add(key)
    return true
  })

  return {
    ...(normalizedQuery && !candidateOffset ? {
      // 内部搜索会补充原生历史。目录清理后仍须排除已隐藏的会话，外部标签页不受影响。
      archivedSessionKeys: [...new Set([
        ...hiddenSessions,
        ...catalogEntries.flatMap(({entry}) =>
          (explicitIds.has(entry.id) || entry.id.startsWith('idle-')) && entry.sessionId &&
          sameArchiveProject(entry.workspacePath, workspacePath) ? [sessionKey(entry.provider,entry.sessionId)] : []),
      ])],
    } : {}),
    total: unique.length,
    entries: unique.slice(0, maxResults),
    ...(end < pending.length ? { nextCandidateOffset:end } : {}),
    maintenance: await getMaintenanceStatus(dataDir),
  }
}

// 旧入口同样走索引，不再遍历前 500 份正文。
export const searchInternalSessionHistory = async (options: {
  workspacePath: string
  query: string
  includeArchived?: boolean
}): Promise<{ entries: SessionHistoryEntry[]; total: number }> => {
  if (!options.query.trim()) return { entries: [], total: 0 }
  await runSessionHistoryCatalogMaintenanceSlice()
  const entries = new Map<string, SessionHistoryEntry>()
  let candidateOffset: number | undefined = 0
  do {
    const page = await listInternalSessionHistory({...options, candidateOffset})
    for (const entry of page.entries) {
      const key = sessionKey(entry.provider, entry.sessionId) || entry.id
      if (!entries.has(key)) entries.set(key, { ...entry, messages: [], messagesPreview: true })
    }
    candidateOffset = page.nextCandidateOffset
  } while (candidateOffset !== undefined && entries.size < maxResults)
  return {total:entries.size, entries:[...entries.values()].slice(0,maxResults)}
}

// Hide and reveal both read then replace the same file. Serialize the full
// update so a concurrent close cannot overwrite a committed deletion record.
let hiddenCatalogWrite = Promise.resolve()
const updateHiddenCatalog = (update: () => Promise<void>) => {
  const result = hiddenCatalogWrite.then(update)
  hiddenCatalogWrite = result.catch(() => undefined)
  return result
}

export const hideInternalSessionHistoryEntries = (options: {
  entryId: string
  provider: Provider
  sessionId?: string
  dataDir?: string
}) => updateHiddenCatalog(async () => {
  const directory = getHistoryDirectory(options.dataDir)
  const hidden = await readHiddenCatalog(directory, true)
  hidden.entryIds = [...new Set([...hidden.entryIds, options.entryId])]
  const key = sessionKey(options.provider, options.sessionId)
  if (key) hidden.sessionKeys = [...new Set([...hidden.sessionKeys, key])]
  await writeHiddenCatalog(directory, hidden)
})

export const revealInternalSessionHistorySession = (options: {
  provider: Provider
  sessionId?: string
  dataDir?: string
}) => updateHiddenCatalog(async () => {
  const key = sessionKey(options.provider, options.sessionId)
  if (!key) return
  const directory = getHistoryDirectory(options.dataDir)
  const hidden = await readHiddenCatalog(directory)
  if (!hidden.sessionKeys.includes(key)) return
  hidden.sessionKeys = hidden.sessionKeys.filter((current) => current !== key)
  await writeHiddenCatalog(directory, hidden)
})

import type { AppLanguage, ExternalSessionSummary, Provider, SessionHistoryEntry, SessionHistoryResult } from '../../shared/schema'
import { findSessionHistoryHit } from '../../shared/session-history-hit'
import { isInterruptedRunReason } from '../app-helpers'

const normalizeHistorySearchQuery = (value: string) => value.trim().toLocaleLowerCase()

const normalizeHistoryWorkspacePath = (value: string) =>
  value.trim().replace(/\\/g, '/').replace(/\/+$/, '').toLocaleLowerCase()

const providerSearchLabel = (provider: Provider) => provider

type SessionHistoryLifecycle = 'ended' | 'interrupted'

export const getSessionHistoryLifecycle = (entry: SessionHistoryEntry): SessionHistoryLifecycle => {
  const lastMessage = entry.messages.at(-1)
  if (
    lastMessage?.meta?.kind === 'run-stopped' &&
    isInterruptedRunReason(lastMessage.meta.stopReason)
  ) {
    return 'interrupted'
  }

  return 'ended'
}

export const getSessionHistoryLifecycleLabel = (
  entry: SessionHistoryEntry,
  language: AppLanguage,
) => {
  const lifecycle = getSessionHistoryLifecycle(entry)

  if (language === 'en') {
    return lifecycle === 'interrupted' ? 'Interrupted' : 'Ended'
  }

  return lifecycle === 'interrupted' ? '中断' : '已结束'
}

const createInternalHistorySearchText = (entry: SessionHistoryEntry) =>
  [
    entry.title,
    entry.sessionId ?? '',
    providerSearchLabel(entry.provider),
    entry.model,
    entry.workspacePath,
    getSessionHistoryLifecycleLabel(entry, 'en'),
    getSessionHistoryLifecycleLabel(entry, 'zh-CN'),
  ]
    .join('\n')
    .toLocaleLowerCase()

const createExternalHistorySearchText = (entry: ExternalSessionSummary) =>
  [entry.title, providerSearchLabel(entry.provider), entry.model, entry.workspacePath].join('\n').toLocaleLowerCase()

export const filterSessionHistoryEntries = (entries: SessionHistoryEntry[], query: string): SessionHistoryResult[] => {
  const normalizedQuery = normalizeHistorySearchQuery(query)
  if (!normalizedQuery) {
    return entries
  }

  return entries.flatMap((entry): SessionHistoryResult[] => {
    const hit = findSessionHistoryHit(entry.messages, normalizedQuery)
    if (hit) return [{ ...entry, hit }]
    return createInternalHistorySearchText(entry).includes(normalizedQuery) ? [entry] : []
  })
}

export const filterCatalogSessionHistoryForWorkspace = (
  entries: SessionHistoryResult[],
  workspacePath: string,
) => {
  const normalizedWorkspacePath = normalizeHistoryWorkspacePath(workspacePath)
  return entries.filter(
    (entry) => normalizeHistoryWorkspacePath(entry.workspacePath) === normalizedWorkspacePath,
  )
}

export const filterExternalSessionHistory = (entries: ExternalSessionSummary[], query: string) => {
  const normalizedQuery = normalizeHistorySearchQuery(query)
  if (!normalizedQuery) {
    return entries
  }

  return entries.filter((entry) => createExternalHistorySearchText(entry).includes(normalizedQuery))
}

export const hasSessionHistorySearch = (query: string) => normalizeHistorySearchQuery(query).length > 0

export const externalHistoryFallback = (
  sessions: ExternalSessionSummary[],
  matches: SessionHistoryEntry[],
  query: string,
  archivedSessionKeys: readonly string[] = [],
) => {
  if (!hasSessionHistorySearch(query)) return []
  const seen = new Set(matches.filter(entry => entry.sessionId).map(entry => `${entry.provider}:${entry.sessionId}`))
  for (const key of archivedSessionKeys) seen.add(key)
  return filterExternalSessionHistory(sessions, query).filter(session => {
    // Claude 外部历史用 `.jsonl` 文件名当 id，Codex 带 `codex:` 前缀且可能是 rollout 文件名；
    // 内部归档存的是裸 session id，所以每种形态都要试一遍再判重。
    const id = session.id.replace(/^codex:/, '')
    const base = id.replace(/\.jsonl$/i, '')
    const nativeId = base.match(/^rollout-.*-([0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12})$/i)?.[1] ?? base
    return ![session.id, id, base, nativeId].some(key => seen.has(`${session.provider}:${key}`))
  })
}

export const getSessionHistoryDisplayMessageCount = (entry: SessionHistoryEntry) =>
  entry.messageCount ?? entry.messages.length

export const removeSessionHistoryEntryById = <T extends { id: string }>(
  entries: T[],
  entryId: string,
): T[] => (entries.some((entry) => entry.id === entryId)
  ? entries.filter((entry) => entry.id !== entryId)
  : entries)

export const mergeSessionHistorySearchResults = (
  localEntries: SessionHistoryResult[],
  deepEntries: SessionHistoryResult[],
) => {
  const sorted = [...localEntries, ...deepEntries].sort((left, right) =>
    right.archivedAt.localeCompare(left.archivedAt),
  )
  const seenEntries = new Set<string>()
  const seenSessions = new Set<string>()
  const deepHits = new Map(deepEntries.filter(entry => entry.hit).map(entry => [entry.id, entry.hit]))
  return sorted.filter((entry) => {
    if (seenEntries.has(entry.id)) return false
    const key = entry.sessionId?.trim() ? `${entry.provider}:${entry.sessionId.trim()}` : ''
    if (key && seenSessions.has(key)) return false
    seenEntries.add(entry.id)
    if (key) seenSessions.add(key)
    return true
  }).map(entry => {
    const hit = deepHits.get(entry.id)
    return hit && hit !== entry.hit ? { ...entry, hit } : entry
  })
}

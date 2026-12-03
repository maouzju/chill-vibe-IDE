// 「最近自动关闭」记录（docs/specs/confident-close）：右下角通知 4 秒就走，事后在顶栏数字徽标里能翻到关过哪些会话。
// 为什么存 localStorage 不进 state.json：它只是给人看的流水账，丢了不影响任何会话；进 AppState 要动 schema、
// 归一化和存档迁移，换来的只是多一层「重启不丢」，localStorage 在 Electron 里本来就跨重启保留。

export type ConfidentCloseLogEntry = {
  id: string
  closedAt: string
  title: string
  summary: string
  workspacePath: string
  columnId: string
  entryId?: string
  sessionId?: string
  restoredAt?: string
}

export type ConfidentCloseHistoryCandidate = {
  id: string
  title: string
  workspacePath: string
  sessionId?: string
  archivedAt: string
}

export const CONFIDENT_CLOSE_LOG_STORAGE_KEY = 'chill-vibe:confident-close-log'
export const CONFIDENT_CLOSE_LOG_LIMIT = 20

const TITLE_FALLBACK_WINDOW_MS = 5 * 60 * 1000

const isString = (value: unknown): value is string => typeof value === 'string'

const normalizeWorkspaceKey = (value: string) => value.trim().replace(/[\\/]+/g, '/').replace(/\/+$/, '').toLowerCase()

const parseTimestampMs = (value: string | undefined) => {
  if (!value) {
    return Number.NaN
  }
  return Date.parse(value)
}

export const parseConfidentCloseLog = (raw: string | null | undefined): ConfidentCloseLogEntry[] => {
  if (!raw) {
    return []
  }

  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return []
  }

  if (!Array.isArray(parsed)) {
    return []
  }

  const entries: ConfidentCloseLogEntry[] = []
  for (const item of parsed) {
    if (!item || typeof item !== 'object') {
      continue
    }
    const record = item as Record<string, unknown>
    if (
      !isString(record.id) ||
      !isString(record.closedAt) ||
      !isString(record.title) ||
      !isString(record.workspacePath) ||
      !isString(record.columnId)
    ) {
      continue
    }
    entries.push({
      id: record.id,
      closedAt: record.closedAt,
      title: record.title,
      summary: isString(record.summary) ? record.summary : '',
      workspacePath: record.workspacePath,
      columnId: record.columnId,
      ...(isString(record.entryId) ? { entryId: record.entryId } : {}),
      ...(isString(record.sessionId) ? { sessionId: record.sessionId } : {}),
      ...(isString(record.restoredAt) ? { restoredAt: record.restoredAt } : {}),
    })
  }

  return entries.slice(0, CONFIDENT_CLOSE_LOG_LIMIT)
}

export const appendConfidentCloseLog = (
  log: readonly ConfidentCloseLogEntry[],
  entry: ConfidentCloseLogEntry,
): ConfidentCloseLogEntry[] => [entry, ...log.filter((item) => item.id !== entry.id)].slice(0, CONFIDENT_CLOSE_LOG_LIMIT)

export const markConfidentCloseLogRestored = (
  log: readonly ConfidentCloseLogEntry[],
  entryId: string,
  restoredAt: string,
  logId?: string,
): ConfidentCloseLogEntry[] =>
  log.map((item) => {
    const matched = item.entryId === entryId || (logId !== undefined && item.id === logId)
    if (!matched || item.restoredAt) {
      return item
    }
    return {
      ...item,
      entryId,
      restoredAt,
    }
  })

// 症状（2026-12-03 截图）：自动关闭记录里每条都显示「已不在会话历史」，但会话明明在历史里。
// 根因：之前 closeTab 在纯 reducer 内调用 createId()，applyActions 跑一次、React useReducer 重跑一次，
//   记录抄到的是第一次的临时 id，最终落盘的历史条目却是第二次的新 id。
// 现在新关闭已传确定性 archiveEntryId；这里同时给旧记录留兜底（按工作区 + sessionId，其次标题 + 关闭时间窗）。
export const resolveConfidentCloseHistoryEntryId = (
  history: readonly ConfidentCloseHistoryCandidate[],
  entry: Pick<ConfidentCloseLogEntry, 'entryId' | 'sessionId' | 'workspacePath' | 'title' | 'closedAt'>,
): string | undefined => {
  if (entry.entryId && history.some((candidate) => candidate.id === entry.entryId)) {
    return entry.entryId
  }

  const workspaceKey = normalizeWorkspaceKey(entry.workspacePath)
  if (!workspaceKey) {
    return undefined
  }

  const sameWorkspace = history.filter((candidate) => normalizeWorkspaceKey(candidate.workspacePath) === workspaceKey)
  if (sameWorkspace.length === 0) {
    return undefined
  }

  const closedAtMs = parseTimestampMs(entry.closedAt)

  if (entry.sessionId) {
    const bySession = sameWorkspace.filter((candidate) => candidate.sessionId === entry.sessionId)
    if (bySession.length > 0) {
      const sorted = [...bySession].sort((left, right) => {
        const leftMs = parseTimestampMs(left.archivedAt)
        const rightMs = parseTimestampMs(right.archivedAt)
        if (Number.isFinite(closedAtMs)) {
          const leftAfter = Number.isFinite(leftMs) && leftMs >= closedAtMs - 5_000
          const rightAfter = Number.isFinite(rightMs) && rightMs >= closedAtMs - 5_000
          if (leftAfter !== rightAfter) {
            return leftAfter ? -1 : 1
          }
        }
        return (Number.isFinite(rightMs) ? rightMs : 0) - (Number.isFinite(leftMs) ? leftMs : 0)
      })
      return sorted[0]?.id
    }
  }

  const normalizedTitle = entry.title.trim()
  if (!normalizedTitle || !Number.isFinite(closedAtMs)) {
    return undefined
  }

  let bestId: string | undefined
  let bestDelta = Number.POSITIVE_INFINITY
  for (const candidate of sameWorkspace) {
    if (candidate.title.trim() !== normalizedTitle) {
      continue
    }
    const archivedAtMs = parseTimestampMs(candidate.archivedAt)
    if (!Number.isFinite(archivedAtMs)) {
      continue
    }
    const delta = Math.abs(archivedAtMs - closedAtMs)
    if (delta <= TITLE_FALLBACK_WINDOW_MS && delta < bestDelta) {
      bestDelta = delta
      bestId = candidate.id
    }
  }

  return bestId
}

export const loadConfidentCloseLog = (): ConfidentCloseLogEntry[] => {
  try {
    return parseConfidentCloseLog(window.localStorage.getItem(CONFIDENT_CLOSE_LOG_STORAGE_KEY))
  } catch {
    return []
  }
}

export const saveConfidentCloseLog = (log: readonly ConfidentCloseLogEntry[]) => {
  try {
    if (log.length === 0) {
      window.localStorage.removeItem(CONFIDENT_CLOSE_LOG_STORAGE_KEY)
    } else {
      window.localStorage.setItem(CONFIDENT_CLOSE_LOG_STORAGE_KEY, JSON.stringify(log))
    }
  } catch {
    // 存不下（隐私模式 / 配额满）就只留在内存里，不影响关闭本身。
  }
}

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
  restoredAt?: string
}

export const CONFIDENT_CLOSE_LOG_STORAGE_KEY = 'chill-vibe:confident-close-log'
export const CONFIDENT_CLOSE_LOG_LIMIT = 20

const isString = (value: unknown): value is string => typeof value === 'string'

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
): ConfidentCloseLogEntry[] =>
  log.map((item) => (item.entryId === entryId && !item.restoredAt ? { ...item, restoredAt } : item))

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

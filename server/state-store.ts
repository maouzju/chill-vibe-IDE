import { normalizeWorkspaceRoot as normalizeWorkspacePathKey } from '../shared/workspace-path-key.js'
import { createHash } from 'node:crypto'
import { copyFile, mkdir, open, readdir, readFile, rename, rm, stat, unlink, writeFile } from 'node:fs/promises'
import path from 'node:path'

import { getChatMessageAttachments } from '../shared/chat-attachments.js'
import { stripClaudeProtocolTail } from '../shared/claude-protocol-markers.js'
import { buildContentIndex } from './history-content-index.js'
import { retireUntrackedClaudeAgents } from '../shared/claude-agent-push.js'
import {
  archiveOpenChatsForCrashRecovery,
  automationBoardSupervisorTemplateId,
  collectAutomationBoardOwnedCardIds,
  createCard,
  createSessionHistoryEntry,
  restoredHistoryDraft,
  createDefaultAutomationBoardSupervisorTemplate,
  createPane,
  createDefaultState,
  resolveRecoveredColumnLayout,
  getConfiguredModel,
  getNewSessionModel,
  getCardDefaultSize,
  getCardMinimumSize,
  getOrderedColumnCards,
  getPreferredReasoningEffort,
  normalizeLayoutNode,
  normalizeAppSettings,
  normalizeCardSize,
  normalizeColumnWidth,
  normalizeSessionHistory,
  maxRecentWorkspaces,
  maxSessionHistoryPerWorkspace,
} from '../shared/default-state.js'
import { normalizeBrainstormAnswerCount } from '../shared/brainstorm.js'
import { getWorkspaceTitle } from '../shared/i18n.js'
import { collectInterruptedAgents, isInterruptedSessionRecoverable } from '../shared/interrupted-session-recovery.js'
import {
  hideInternalSessionHistoryEntries,
  invalidateSessionHistoryCatalogCache,
  historyCatalogMaxFileBytes,
  registerArchive,
  unregisterArchive,
  readArchiveRegister,
  readHiddenHistoryIds,
  revealInternalSessionHistorySession,
} from './session-history-catalog.js'
import {
  AUTOMATIONBOARD_TOOL_MODEL,
  BRAINSTORM_TOOL_MODEL,
  STICKYNOTE_TOOL_MODEL,
  TOOL_CARD_MODELS,
  getDefaultModel,
  normalizeStoredModel,
  PM_TOOL_MODEL,
} from '../shared/models.js'
import { normalizeReasoningEffort } from '../shared/reasoning.js'
import { summarizeTurnUsage } from '../shared/turn-telemetry-summary.js'
import {
  appStateSchema,
  archiveRestoreReceiptSchema,
  type ArchiveRestoreReceipt,
  boardColumnSchema,
  chatCardSchema,
  dockArchiveSchema,
  automationBoardLanes,
  automationBoardRequirementMaxChars,
  automationBoardWorkspaceStateSchema,
  closedWorkspaceLoadRequestSchema,
  closedWorkspaceSnapshotSchema,
  desktopRuntimeKindSchema,
  internalSessionHistoryDeleteRequestSchema,
  internalSessionHistoryLoadResponseSchema,
  legacyAutomationBoardAutoTriggerSchema,
  recentCrashRecoverySchema,
  sessionUsageTotalsSchema,
  repeatLoopBatchSchema,
  sessionHistoryPendingWakeSchema,
  wakeTimerModes,
  providerSchema,
  agentEngineSchema,
  type AppState,
  type AppStateLoadResponse,
  type AutomationBoardItem,
  type AutomationBoardLane,
  type AutomationBoardComposeDefaults,
  type AutomationBoardLaneWidths,
  type BoardColumn,
  type ChatCard,
  type ClosedWorkspaceLoadRequest,
  type ClosedWorkspaceLoadResponse,
  type ClosedWorkspaceSnapshot,
  type ContextTransfer,
  type DesktopRuntimeKind,
  type ImageAttachment,
  type InterruptedSessionRecovery,
  type LayoutNode,
  type Provider,
  type RecentCrashRecovery,
  type InternalSessionHistoryDeleteRequest,
  type IdleArchiveRequest,
  idleArchiveRequestSchema,
  type InternalSessionHistoryLoadRequest,
  type RendererCrashCaptureRequest,
  type SessionHistoryEntry,
  type StartupStateRecovery,
  type StateRecoveryIssue,
  type StateRecoveryOption,
} from '../shared/schema.js'
import { getAppDataDir, getDefaultWorkspacePath } from './app-paths.js'
import { resolveSessionHistoryHit } from '../shared/session-history-hit.js'
import { isReflectionPrompt } from '../shared/reflection.js'
import { getPromptVaultOffer, recordPromptVault } from './prompt-vault.js'
import {
  compactPersistedMessages,
  compactSessionHistoryEntryForTransfer,
  compactSessionHistoryMessagesForTransfer,
  maxPersistedCardMessages,
} from './session-history-compaction.js'
import {
  persistCompactedCardHistories,
  loadCompactedCardHistorySnapshot,
  pruneResetCompactedCardHistories,
} from './compacted-card-history.js'

type PersistedChatMessage = ChatCard['messages'][number]

type SessionHistoryCacheMode = 'full' | 'preview'

type StateCacheEntry = {
  dataDir: string
  state: AppState
  diskStamp: string | null
  sessionHistoryMode: SessionHistoryCacheMode
}

type SanitizedStateResult = {
  state: AppState
  didCompactStructuredData: boolean
}

let cachedStateEntry: StateCacheEntry | null = null
const retainedStateSnapshotCount = 8
const maxSnapshotRecoveryOptions = 3
const stateSnapshotPrefix = 'state.snapshot-'
const stateSnapshotSuffix = '.json'
const sessionHistoryDirName = 'session-history'
const sessionHistoryFileSuffix = '.json'
const closedWorkspaceDirName = 'closed-workspaces'
const closedWorkspaceFileSuffix = '.json'
const legacyWorkspaceCloseBatchWindowMs = 2_000
const legacyRecentCrashRecoveryFileName = 'state.crash-recovery.json'
const rendererSessionHistoryPreviewMessageLimit = 8

const getCurrentDesktopRuntimeKind = (): DesktopRuntimeKind | null => {
  const parsed = desktopRuntimeKindSchema.safeParse(process.env.CHILL_VIBE_RUNTIME_KIND)
  return parsed.success ? parsed.data : null
}

const getRecentCrashRecoveryFileName = () => {
  const runtimeKind = getCurrentDesktopRuntimeKind()
  return runtimeKind
    ? `state.crash-recovery.${runtimeKind}.json`
    : legacyRecentCrashRecoveryFileName
}

const getCachedStateEntry = (dataDir = getAppDataDir()) =>
  cachedStateEntry?.dataDir === dataDir ? cachedStateEntry : null

const getSessionHistoryCacheMode = (state: AppState): SessionHistoryCacheMode =>
  state.sessionHistory.some(
    (entry) => entry.messagesPreview || getSessionHistoryMessageCount(entry) > entry.messages.length,
  )
    ? 'preview'
    : 'full'

const setCachedState = (state: AppState, dataDir = getAppDataDir(), diskStamp: string | null = null) => {
  cachedStateEntry = {
    dataDir,
    state,
    diskStamp,
    sessionHistoryMode: getSessionHistoryCacheMode(state),
  }
  return state
}

const isUntouchedEmptyChatCard = (
  card: Pick<ChatCard, 'status' | 'messages' | 'draft' | 'sessionId' | 'streamId' | 'profileId' | 'agentEngine'>,
) =>
  card.status === 'idle' &&
  card.messages.length === 0 &&
  !card.draft.trim() &&
  !card.sessionId &&
  !card.streamId &&
  !card.agentEngine && !card.profileId?.trim()

const getSessionHistoryMessageCount = (
  entry: Pick<SessionHistoryEntry, 'messages' | 'messageCount'>,
) => Math.max(typeof entry.messageCount === 'number' ? entry.messageCount : 0, entry.messages.length)

const toRendererSessionHistoryMessage = (
  message: SessionHistoryEntry['messages'][number],
): SessionHistoryEntry['messages'][number] => ({
  id: message.id,
  role: message.role,
  content: message.content,
  createdAt: message.createdAt,
  ...(isReflectionPrompt(message) ? { meta: {
    sendOrigin: 'reflection',
    ...(message.meta?.quickMessageName ? { quickMessageName: message.meta.quickMessageName } : {}),
  } } : {}),
})

const createRendererSessionHistoryMessages = (
  messages: SessionHistoryEntry['messages'],
): SessionHistoryEntry['messages'] => {
  if (messages.length <= rendererSessionHistoryPreviewMessageLimit) {
    return messages.map(toRendererSessionHistoryMessage)
  }

  const headCount = Math.ceil(rendererSessionHistoryPreviewMessageLimit / 2)
  const tailCount = rendererSessionHistoryPreviewMessageLimit - headCount
  return [
    ...messages.slice(0, headCount),
    ...messages.slice(-tailCount),
  ].map(toRendererSessionHistoryMessage)
}

const renderSessionHistoryForRenderer = (entries: SessionHistoryEntry[]): SessionHistoryEntry[] =>
  entries.map((entry) => {
    const messageCount = getSessionHistoryMessageCount(entry)
    const hasCompleteMessages = !entry.messagesPreview && entry.messages.length >= messageCount

    return {
      ...entry,
      messageCount,
      messagesPreview: true,
      archivedDraft: undefined,
      // 存量归档条目是在 usageTotals 存在之前落盘的，它们的用量只剩在这里的完整
      // 转录里。这是剥掉 meta 前的最后一站，顺手补一次，统计卡才看得到老会话的
      // token。刻意只在转录完整时补：预览态算出来的是残值，给个错数字比没数字更糟。
      usageTotals:
        entry.usageTotals ??
        (hasCompleteMessages ? (summarizeTurnUsage(entry.messages) ?? undefined) : undefined),
      messages: entry.id.startsWith('idle-') ? [] : hasCompleteMessages
        ? createRendererSessionHistoryMessages(entry.messages)
        : entry.messages.map(toRendererSessionHistoryMessage),
    }
  })

const isFullSessionHistoryEntry = (entry: SessionHistoryEntry) =>
  !entry.messagesPreview &&
  (entry.messages.length > 0 || !!entry.archivedDraft || !!entry.pendingWake?.prompt || !!entry.pendingWake?.attachments.length) &&
  getSessionHistoryMessageCount(entry) <= entry.messages.length

const writeSessionHistorySidecars = async (entries: SessionHistoryEntry[], dataDir = getAppDataDir()) => {
  if (entries.length === 0) {
    return
  }

  const sidecarDir = getSessionHistoryDirPath(dataDir)
  await mkdir(sidecarDir, { recursive: true })

  const newlyCreated = await Promise.all(
    entries.filter(isFullSessionHistoryEntry).map(async (entry) => {
      const filePath = getSessionHistoryEntryFilePath(entry.id, dataDir)
      const existed = await stat(filePath).then(() => true).catch(() => false)
      // 长会话恢复后，原归档会清理。再次关闭时接回已转交新卡的前缀，不能只保存最后 500 条。
      const previous = entry.compactedFromCardId
        ? await loadCompactedCardHistorySnapshot(dataDir,entry.compactedFromCardId) : undefined
      let body = entry
      if (previous) {
        const ids = new Set(entry.messages.map(m => m.id))
        const overlap = previous.messages.findIndex(m => ids.has(m.id))
        const prefix = overlap < 0 ? previous.messages : previous.messages.slice(0,overlap)
        const messages = [...prefix, ...entry.messages]
        body = { ...entry, messages, messageCount: messages.length, compactedFromCardId: undefined }
      }
      body = { ...body, messages: await withOriginalTools(body.messages, dataDir) }
      await writeSidecarFileDurably(filePath, `${JSON.stringify(body, null, 2)}\n`)
      return existed ? null : entry
    }),
  )

  for (const entry of newlyCreated) {
    if (!entry) continue
    await revealInternalSessionHistorySession({
      provider: entry.provider,
      sessionId: entry.sessionId,
      dataDir,
    }).catch(() => undefined)
  }
}

const sessionHistorySidecarCandidates = (entryId: string, dataDir: string) => {
  // Builds before the base64url sidecar naming scheme used `<entryId>.json`.
  // Try that exact legacy path directly (only for a single safe basename) so
  // compatibility does not fall back to reading the whole archive directory.
  const candidates = [getSessionHistoryEntryFilePath(entryId, dataDir)]
  if (path.basename(entryId) === entryId) {
    candidates.push(path.join(getSessionHistoryDirPath(dataDir), `${entryId}.json`))
  }
  return candidates
}

const parseOwnedSessionHistorySidecar = (content: string, entryId: string) => {
  try {
    const record: unknown = JSON.parse(content)
    return isRecord(record) && record.id === entryId ? record : null
  } catch (error) {
    if (error instanceof SyntaxError) return null
    throw error
  }
}

const findSessionHistorySidecar = async (
  entryId: string,
  dataDir: string,
) => {
  if ((await readHiddenHistoryIds(dataDir)).has(entryId)) return null

  for (const filePath of sessionHistorySidecarCandidates(entryId, dataDir)) {
    try {
      const content = await readFile(filePath, 'utf8')
      const entry = parseOwnedSessionHistorySidecar(content, entryId)
      if (!entry) continue
      // No Zod parse on the raw sidecar here: legacy archives can be tens of
      // megabytes and Zod's deep-clone amplification OOMs on large inputs (see
      // sanitizeStateResult). The normalizer plus the schema check that
      // loadSessionHistoryEntry runs on the compacted payload cover validation.
      const normalized = normalizePersistedSessionHistoryEntry(entry)
      if (normalized) return { entry: normalized, filePath }
    } catch {
      // Try the next naming convention, if any.
    }
  }

  return null
}

export const readSessionHistorySidecarEntry = async (
  entryId: string,
  dataDir = getAppDataDir(),
): Promise<SessionHistoryEntry | null> => (await findSessionHistorySidecar(entryId, dataDir))?.entry ?? null

const loadSessionHistorySidecars = async (dataDir = getAppDataDir()) => {
  try {
    const sidecarDir = getSessionHistoryDirPath(dataDir)
    const files = await readdir(sidecarDir)
    const entries = await Promise.all(
      files
        .filter((fileName) => fileName.endsWith(sessionHistoryFileSuffix))
        .map(async (fileName) => {
          try {
            const content = await readFile(path.join(sidecarDir, fileName), 'utf8')
            return internalSessionHistoryLoadResponseSchema.parse({
              entry: normalizePersistedSessionHistoryEntry(JSON.parse(content) as SessionHistoryEntry),
            }).entry
          } catch {
            return null
          }
        }),
    )

    return normalizeSessionHistory(entries.filter((entry): entry is SessionHistoryEntry => Boolean(entry)))
  } catch {
    return []
  }
}

const hydratePreviewSessionHistory = async (
  entries: SessionHistoryEntry[],
  dataDir = getAppDataDir(),
) => {
  if (entries.length === 0 || entries.every(isFullSessionHistoryEntry)) {
    return entries
  }

  const sidecarEntries = await loadSessionHistorySidecars(dataDir)
  if (sidecarEntries.length === 0) {
    return entries
  }

  const sidecarEntriesById = new Map(sidecarEntries.map((entry) => [entry.id, entry] as const))

  return entries.map((entry) => {
    const messageCount = getSessionHistoryMessageCount(entry)
    const sidecarEntry = sidecarEntriesById.get(entry.id)

    return sidecarEntry && getSessionHistoryMessageCount(sidecarEntry) >= messageCount
      ? {
          ...entry,
          messageCount,
          messagesPreview: undefined,
          messages: sidecarEntry.messages,
        }
      : entry
  })
}

// ── Helpers ──────────────────────────────────────────────────────────────────

/**
 * Keep all messages when recovering a streaming card. The last assistant
 * message may be incomplete, but if the stream can be re-attached the backlog
 * replay will overwrite it via upsertMessages. If the stream is gone (server
 * restart / expiry), preserving the partial answer is far better than deleting
 * it — the client-side "Stream not found." handler now gracefully returns the
 * card to idle, so the user keeps their conversation history.
 */
const trimStreamingMessages = (messages: ChatCard['messages']) => messages

const getStateFilePathForDir = (dataDir: string) => path.join(dataDir, 'state.json')
const getSessionHistoryDirPath = (dataDir = getAppDataDir()) => path.join(dataDir, sessionHistoryDirName)
const getClosedWorkspaceDirPath = (dataDir = getAppDataDir()) => path.join(dataDir, closedWorkspaceDirName)

// 旧快照统一转小写。POSIX 新键使用独立命名空间，否则先保存小写项目会覆盖旧的大写项目。
const getClosedWorkspaceFilePath = (workspacePath: string, dataDir: string, legacy = false) => {
  const key = normalizeWorkspacePathKey(workspacePath)
  const source = legacy ? workspacePath.trim().replaceAll('\\', '/').toLowerCase()
    : key.startsWith('/') && !key.startsWith('//') ? 'posix:' + key : key
  const name = createHash('sha256').update(source).digest('hex') + closedWorkspaceFileSuffix
  return path.join(getClosedWorkspaceDirPath(dataDir), name)
}

const encodeSessionHistoryFileName = (entryId: string) =>
  `${Buffer.from(entryId, 'utf8')
    .toString('base64url')
    .replace(/[^A-Za-z0-9_-]/g, '_')}${sessionHistoryFileSuffix}`

const getSessionHistoryEntryFilePath = (entryId: string, dataDir = getAppDataDir()) =>
  path.join(getSessionHistoryDirPath(dataDir), encodeSessionHistoryFileName(entryId))

const getStateDiskStamp = async (dataDir = getAppDataDir()) => {
  const stateInfo = await stat(getStateFilePathForDir(dataDir)).catch(() => null)
  const walInfo = await stat(getWalFilePath(dataDir)).catch(() => null)

  return [
    stateInfo ? `${stateInfo.size}:${stateInfo.mtimeMs}` : 'missing',
    walInfo ? `${walInfo.size}:${walInfo.mtimeMs}` : 'missing',
  ].join('|')
}
const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

// 曾手抄成 codex || claude，漏了 gemini：读档把 Gemini 卡/列/历史/看板模板全改回 Codex（2026-11-14）。
// 名单只认 shared/schema.ts 的 providerSchema 一份。
const isProvider = (value: unknown): value is Provider =>
  providerSchema.safeParse(value).success

// 曾经手抄一份，漏了自动化看板，读档时看板卡就不被当成工具卡。
// 名单只在 shared/models.ts 维护一份。
const persistedToolCardModels = TOOL_CARD_MODELS

const fallbackTimestamp = '1970-01-01T00:00:00.000Z'
const fallbackMessageCreatedAt = '1970-01-01T00:00:00.000Z'

const normalizePersistedTimestamp = (value: unknown, fallback = fallbackTimestamp) => {
  if (typeof value !== 'string' || !value.trim()) {
    return fallback
  }

  const parsed = Date.parse(value)
  return Number.isFinite(parsed) ? new Date(parsed).toISOString() : fallback
}

const normalizePersistedMessageTimestamp = (value: unknown) =>
  normalizePersistedTimestamp(value, fallbackMessageCreatedAt)

const normalizeOptionalString = (value: unknown) =>
  typeof value === 'string' ? value : undefined

const normalizeStringRecord = (value: unknown): Record<string, string> =>
  isRecord(value)
    ? Object.fromEntries(
        Object.entries(value).filter((entry): entry is [string, string] => typeof entry[1] === 'string'),
      )
    : {}

const normalizeContextTransfer = (value: unknown): ContextTransfer | undefined => {
  if (!isRecord(value) || !isProvider(value.sourceProvider)) {
    return undefined
  }

  const sourceModel = typeof value.sourceModel === 'string' ? value.sourceModel.trim() : ''
  if (!sourceModel) {
    return undefined
  }

  const sourceSessionId =
    typeof value.sourceSessionId === 'string' && value.sourceSessionId.trim()
      ? value.sourceSessionId.trim()
      : undefined

  return {
    sourceProvider: value.sourceProvider,
    sourceModel: normalizeStoredModel(value.sourceProvider, sourceModel),
    ...(sourceSessionId ? { sourceSessionId } : {}),
  }
}

const normalizePositiveInteger = (value: unknown, fallback: number) =>
  typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : fallback

const normalizePersistedRecentWorkspaces = (value: unknown): AppState['settings']['recentWorkspaces'] => {
  if (!Array.isArray(value)) {
    return []
  }

  const seen = new Set<string>()
  return value
    .flatMap((item) => {
      if (!isRecord(item) || typeof item.path !== 'string' || !item.path.trim()) {
        return []
      }

      const key = item.path.toLowerCase()
      if (seen.has(key)) {
        return []
      }
      seen.add(key)

      return [{
        path: item.path,
        openedAt: normalizePersistedTimestamp(item.openedAt),
      }]
    })
    .sort((a, b) => (b.openedAt > a.openedAt ? 1 : b.openedAt < a.openedAt ? -1 : 0))
    .slice(0, maxRecentWorkspaces)
}

const normalizePersistedImageAttachments = (value: unknown): ImageAttachment[] => {
  if (!Array.isArray(value)) {
    return []
  }

  return value.flatMap((attachment) => {
    if (!isRecord(attachment)) {
      return []
    }

    if (
      typeof attachment.id !== 'string' ||
      !attachment.id.trim() ||
      typeof attachment.fileName !== 'string' ||
      !attachment.fileName.trim() ||
      (
        attachment.mimeType !== 'image/png' &&
        attachment.mimeType !== 'image/jpeg' &&
        attachment.mimeType !== 'image/webp' &&
        attachment.mimeType !== 'image/gif'
      ) ||
      typeof attachment.sizeBytes !== 'number' ||
      !Number.isInteger(attachment.sizeBytes) ||
      attachment.sizeBytes <= 0
    ) {
      return []
    }

    return [{
      id: attachment.id,
      fileName: attachment.fileName,
      mimeType: attachment.mimeType,
      sizeBytes: attachment.sizeBytes,
    }]
  })
}

const normalizePersistedQueuedSends = (value: unknown): ChatCard['queuedSends'] => {
  if (!Array.isArray(value)) {
    return []
  }

  return value.flatMap((request) => {
    if (
      !isRecord(request) ||
      typeof request.id !== 'string' ||
      !request.id.trim()
    ) {
      return []
    }

    const prompt = typeof request.prompt === 'string' ? request.prompt : ''
    const attachments = normalizePersistedImageAttachments(request.attachments)
    if (!prompt.trim() && attachments.length === 0) {
      return []
    }

    return [{
      id: request.id,
      prompt,
      attachments,
    }]
  })
}

// 症状：2026-08-17 加 `sessions` 模式时发现这里原本是硬编码的
// `'left-tab' | 'duration'` 白名单 —— 任何新模式一读盘就被静默改写成
// `workspace-agents`，超管卡恢复后带着一串显式目标和一个再也不会被读取的 wakeAt，
// 兜底超时凭空消失，而且全程零日志。
// 根因：`wakeTimerModes` 这个联合在仓库里被手抄了多份，`unknown` 归一化这份
// TypeScript 一个字都管不到。
// 为什么不能继续列字面量：只要枚举再长一个值，这里就必然漏改，而症状是
// "配置写进去了但产物不同步"这一类最难查的 bug。
const normalizeWakeTimerMode = (value: unknown): NonNullable<ChatCard['wakeTimerMode']> =>
  typeof value === 'string' && (wakeTimerModes as readonly string[]).includes(value)
    ? (value as NonNullable<ChatCard['wakeTimerMode']>)
    : 'workspace-agents'

const normalizeWakeTimerDurationMinutes = (value: unknown) =>
  typeof value === 'number' && Number.isFinite(value)
    ? Math.min(Math.max(value, 1), 7 * 24 * 60)
    : 30

const normalizeWakeTimerDate = (value: unknown) => {
  if (typeof value !== 'string' || !value.trim()) {
    return undefined
  }

  const timestamp = Date.parse(value)
  return Number.isFinite(timestamp) ? new Date(timestamp).toISOString() : undefined
}

const normalizeWakeTimerTargetIds = (value: unknown) =>
  Array.isArray(value)
    ? [...new Set(value.filter((entry): entry is string => typeof entry === 'string' && Boolean(entry.trim())))]
    : []

const canContainClaudeProtocolResidue = (message: PersistedChatMessage) => {
  if (message.role !== 'assistant') return false
  if (message.meta?.kind) return false
  if (message.meta?.imageAttachments) return false

  return true
}

// Exported for tests.
export const stripPersistedClaudeProtocolResidueLines = (content: string) =>
  stripClaudeProtocolTail(content, 'ambiguous')

const sanitizePersistedClaudeProtocolResidue = (
  message: PersistedChatMessage,
): PersistedChatMessage | null => {
  if (!canContainClaudeProtocolResidue(message)) {
    return message
  }

  const content = message.meta?.provider === 'claude'
    ? stripPersistedClaudeProtocolResidueLines(message.content)
    : message.content

  if (!content) {
    return null
  }

  if (content === message.content) return message
  // 缺口后的首片也可能从空白开始。读档去掉它时，同步平移回放起点，不能再扣原文的首空白。
  const gap = Number(message.meta?.streamGap)
  if (Number.isSafeInteger(gap) && gap > 0) {
    const leading = (message.content.length - message.content.trimStart().length) - (content.length - content.trimStart().length)
    if (leading) return { ...message, content, meta: { ...message.meta, streamGap: String(gap + leading) } }
  }
  return { ...message, content }
}

const normalizePersistedMessage = (
  message: unknown,
  index: number,
): PersistedChatMessage => {
  const record = isRecord(message) ? message : {}
  const id = typeof record.id === 'string' && record.id.trim()
    ? record.id
    : `recovered-message-${index + 1}`
  const role =
    record.role === 'user' || record.role === 'assistant' || record.role === 'system'
      ? record.role
      : 'assistant'
  const content = typeof record.content === 'string' ? record.content : ''
  const createdAt = normalizePersistedMessageTimestamp(record.createdAt)
  const meta = normalizeStringRecord(record.meta)

  const normalized = {
    id,
    role,
    content,
    createdAt,
    meta: Object.keys(meta).length > 0 ? meta : undefined,
  }

  return normalized as PersistedChatMessage
}

const normalizePersistedMessages = (messages: unknown): ChatCard['messages'] =>
  Array.isArray(messages)
    ? messages.flatMap((message, index) => {
        const normalized = sanitizePersistedClaudeProtocolResidue(
          normalizePersistedMessage(message, index),
        )
        return normalized ? [normalized] : []
      })
    : []

const normalizePersistedBrainstorm = (
  value: unknown,
  fallback: ChatCard['brainstorm'],
): ChatCard['brainstorm'] => {
  const record = isRecord(value) ? value : {}
  const answers = Array.isArray(record.answers)
    ? record.answers.flatMap((answer, index) => {
        if (!isRecord(answer)) {
          return []
        }

        const id = typeof answer.id === 'string' && answer.id.trim()
          ? answer.id
          : `recovered-answer-${index + 1}`
        const status: ChatCard['brainstorm']['answers'][number]['status'] =
          answer.status === 'streaming' || answer.status === 'done' || answer.status === 'error'
            ? answer.status
            : 'error'
        const streamId = typeof answer.streamId === 'string' && answer.streamId.trim()
          ? answer.streamId
          : undefined

        return [{
          id,
          content: typeof answer.content === 'string' ? answer.content : '',
          status,
          streamId,
          error: typeof answer.error === 'string' ? answer.error : '',
        }]
      })
    : []

  return {
    prompt: typeof record.prompt === 'string' ? record.prompt : fallback.prompt,
    provider: isProvider(record.provider) ? record.provider : fallback.provider,
    model: typeof record.model === 'string' ? record.model : fallback.model,
    answerCount: normalizeBrainstormAnswerCount(record.answerCount, fallback.answerCount),
    answers,
    failedAnswers: Array.isArray(record.failedAnswers)
      ? record.failedAnswers.filter((item): item is string => typeof item === 'string')
      : [],
  }
}

const normalizePersistedPm = (value: unknown, fallback: ChatCard['pm']): ChatCard['pm'] => {
  if (!isRecord(value) && !fallback) {
    return undefined
  }

  const record = isRecord(value) ? value : {}
  const provider = isProvider(record.provider) ? record.provider : (fallback?.provider ?? 'codex')

  return {
    provider,
    model: typeof record.model === 'string' && record.model.trim()
      ? normalizeStoredModel(provider, record.model)
      : (fallback?.model ?? getDefaultModel(provider)),
  }
}

const normalizePersistedAutomationBoardLane = (value: unknown): AutomationBoardLane =>
  value === 'running' || value === 'done' ? value : 'standby'

/**
 * 泳道宽度是三个权重，只有相对大小有意义。任何一条不可用（0 / 负 / NaN / 手改坏
 * 的存档）就整组丢弃回默认均分：一条 0 宽的泳道彻底不可见，而且没有任何 UI 能把
 * 它拖回来。判定与渲染侧 `resolveAutomationBoardLaneWidths` 必须一致。
 */
const normalizePersistedAutomationBoardLaneWidths = (
  value: unknown,
): AutomationBoardLaneWidths | undefined => {
  if (!isRecord(value)) {
    return undefined
  }

  const widths = automationBoardLanes.map((lane) => value[lane])

  if (widths.some((width) => typeof width !== 'number' || !Number.isFinite(width) || width <= 0)) {
    return undefined
  }

  return {
    standby: widths[0] as number,
    running: widths[1] as number,
    done: widths[2] as number,
  }
}

/**
 * 「加入待命」输入区记住的执行参数。这里刻意**不**校验 model / reasoningEffort
 * 的具体取值：档位随 provider 与 model 变（见 shared/reasoning.ts），渲染侧本来
 * 就要做一次 model 感知归一化，在存储层再判一次只会两处规则漂移。存不下来的只有
 * 类型不对的值。
 */
const normalizePersistedAutomationBoardComposeDefaults = (
  value: unknown,
): AutomationBoardComposeDefaults | undefined => {
  if (!isRecord(value)) {
    return undefined
  }

  return {
    // 曾写成 claude ? claude : codex，看板模板选了 Gemini 重启就被改回 Codex（2026-11-14）。
    provider: isProvider(value.provider) ? value.provider : 'codex',
    model: typeof value.model === 'string' ? value.model : '',
    reasoningEffort: typeof value.reasoningEffort === 'string' ? value.reasoningEffort : '',
    thinkingEnabled: value.thinkingEnabled !== false,
    planMode: value.planMode === true,
    adminAccess: value.adminAccess === true,
  }
}

const normalizePersistedAutomationBoard = (value: unknown): ChatCard['automationBoard'] => {
  const record = isRecord(value) ? value : {}
  const rawItems = Array.isArray(record.items) ? record.items : []
  const seen = new Set<string>()
  const items: AutomationBoardItem[] = []

  for (const entry of rawItems) {
    if (!isRecord(entry)) {
      continue
    }

    const cardId = typeof entry.cardId === 'string' ? entry.cardId.trim() : ''
    if (!cardId || seen.has(cardId)) {
      continue
    }

    seen.add(cardId)
    items.push({
      cardId,
      lane: normalizePersistedAutomationBoardLane(entry.lane),
      requirement:
        typeof entry.requirement === 'string'
          ? entry.requirement.slice(0, automationBoardRequirementMaxChars)
          : '',
      templateId: typeof entry.templateId === 'string' ? entry.templateId : '',
      createdAt: normalizeWakeTimerDate(entry.createdAt),
      startedAt: normalizeWakeTimerDate(entry.startedAt),
      completedAt: normalizeWakeTimerDate(entry.completedAt),
    })
  }

  // v2 起看板 blob 只剩 items 与 laneWidths：v1 的 supervisorCardId /
  // supervisorExpanded 在这里被静默丢弃（"监工"已经是一个普通模板 + 普通看板项，
  // 没有专属指针）。
  //
  // 这个函数是**手抄字段**的，所以每加一个看板 blob 字段都必须在这里显式带上，
  // 否则存一次盘就被剥掉 —— 症状是"拖完宽度，重启又变回均分"（pitfall 5）。
  const laneWidths = normalizePersistedAutomationBoardLaneWidths(record.laneWidths)
  const composeDefaults = normalizePersistedAutomationBoardComposeDefaults(record.composeDefaults)
  // 与需求项同一个上限：这里存的就是还没变成项的那段文本。
  const draft =
    typeof record.draft === 'string' ? record.draft.slice(0, automationBoardRequirementMaxChars) : ''

  return {
    items,
    ...(laneWidths ? { laneWidths } : {}),
    ...(composeDefaults ? { composeDefaults } : {}),
    ...(draft ? { draft } : {}),
  }
}

/**
 * 同 id 的模板只留一条。
 *
 * 上面的补种判据修好之后新存档不会再产生重复，但已经被写进磁盘的那些重复
 * 不会自己消失 —— 而模板的每一个写操作（删除/改名/改配置）都按 id 匹配，
 * 重复 id 意味着用户点一次删除会一次删掉两条。所以加载时就地收敛。
 *
 * 保留**后出现**的那条：重复只可能由"补种 unshift 到开头"造成，排在后面的
 * 才是用户自己调过的原件；位置则保持第一次出现处，免得模板栏顺序无故跳动。
 */
const dedupeTemplatesById = (templates: unknown[]): unknown[] => {
  const slotById = new Map<string, number>()
  const result: unknown[] = []

  for (const template of templates) {
    const id = isRecord(template) && typeof template.id === 'string' ? template.id : ''
    const slot = id ? slotById.get(id) : undefined

    if (slot === undefined) {
      if (id) {
        slotById.set(id, result.length)
      }
      result.push(template)
      continue
    }

    result[slot] = template
  }

  return result
}

/**
 * v1 的工作区级 `autoTrigger` 一次性折进内置监工模板。
 *
 * 症状：v1 存档里"自动触发监工"的配置挂在工作区上，v2 读不到就等于用户悄悄
 * 丢了一份已经开着的自动化。
 * 根因：v2 把触发器搬成了模板的字段（每个模板各自一套），两边形状不兼容。
 * 被否决的替代：给 state 加一个 `automationBoardsMigratedV2` 持久标记来精确
 * 判断"用户是不是自己删了内置模板"。一个只用一次的全局标记要污染 schema、
 * 要在每条写路径上维护，不划算；这里改用"结构性证据"做同等判断 ——
 * **只有**该工作区 entry 没有 `templates` 字段（= 首次出现的旧存档）或还带着
 * 待迁移的 `autoTrigger` 时才补种内置模板。已经有 `templates` 数组（哪怕是空
 * 数组，意味着用户把内置模板删干净了）且没有 autoTrigger 的，一律不种。
 */
const migratePersistedAutomationBoardWorkspace = (
  record: Record<string, unknown>,
  language: AppState['settings']['language'],
): unknown => {
  // `autoTrigger` 绝不再写回：从这里起它就不在返回值里了。
  const rest = { ...record }
  delete rest.autoTrigger

  if ('templates' in record && !Array.isArray(record.templates)) {
    // 写坏了的条目照旧交给 safeParse 拒掉（调用方跳过它），补种默认模板等于
    // 把一条损坏记录洗成一条看着正常的记录，反而掩盖问题。
    return rest
  }

  const legacyAutoTrigger = legacyAutomationBoardAutoTriggerSchema.safeParse(record.autoTrigger)
  const hasLegacyAutoTrigger = isRecord(record.autoTrigger) && legacyAutoTrigger.success
  const hasTemplatesField = Array.isArray(record.templates)
  const templates = hasTemplatesField ? [...(record.templates as unknown[])] : []

  // 症状：模板栏里出现两条同名「看板监工」，删掉一条另一条也跟着消失（08-12）。
  // 根因：判据只认 `builtIn === true`，而旧存档写下的那条监工**没有** builtIn
  // 字段（schema 的 `.default(false)` 在 parse 时才补，这次迁移跑在 parse
  // **之前**），于是又 unshift 了一条 **id 完全相同**的默认监工；删除按 id
  // filter，一次自然删两条。
  // 为什么不能换写法：内置监工的身份是那个硬编码 id，不是 `builtIn` 标志位 ——
  // 只要 id 已经在，就绝不能再种一条。builtIn 仍参与判断，是为了兜住"用户把
  // 内置模板改名换 id"这种理论上的旧数据。
  const hasBuiltIn = templates.some(
    (template) =>
      isRecord(template) &&
      (template.builtIn === true || template.id === automationBoardSupervisorTemplateId),
  )
  const shouldSeed = !hasBuiltIn && (!hasTemplatesField || hasLegacyAutoTrigger)

  if (shouldSeed) {
    // 补种放数组开头：内置监工是这一列的"总管"，用户自己的模板保序跟在后面。
    templates.unshift(createDefaultAutomationBoardSupervisorTemplate(language))
  }

  if (hasLegacyAutoTrigger) {
    const legacy = legacyAutoTrigger.data
    const index = templates.findIndex(
      (template) => isRecord(template) && template.id === automationBoardSupervisorTemplateId,
    )

    if (index >= 0) {
      const target = templates[index] as Record<string, unknown>
      const trigger = isRecord(target.trigger) ? target.trigger : {}

      templates[index] = {
        ...target,
        ...(legacy.requirement !== undefined ? { requirement: legacy.requirement } : {}),
        ...(legacy.provider !== undefined ? { provider: legacy.provider } : {}),
        ...(legacy.model !== undefined ? { model: legacy.model } : {}),
        ...(legacy.reasoningEffort !== undefined ? { reasoningEffort: legacy.reasoningEffort } : {}),
        trigger: {
          ...trigger,
          ...(legacy.enabled !== undefined ? { enabled: legacy.enabled } : {}),
          ...(legacy.minIntervalMinutes !== undefined
            ? { minIntervalMinutes: legacy.minIntervalMinutes }
            : {}),
        },
      }
    }
  }

  // 症状（2026-10-29 用户反馈）：看板一打开，默认监工就是 Codex「超高」/ Opus「最高」。
  // 根因：旧版内置监工模板写死 reasoningEffort 'max'，不跟设置里记住的默认档位走。
  // 为什么要打标记：只看 'max' 分不清"旧默认"和"用户后来自己选的最高"；不打标记
  //   每次加载都会把后者洗回跟随默认。迁过一次（或新种的）就不再碰。
  const migratedTemplates = templates.map((template) => {
    if (
      !isRecord(template) ||
      template.id !== automationBoardSupervisorTemplateId ||
      template.reasoningEffortFollowsDefaultMigrated === true
    ) {
      return template
    }
    return {
      ...template,
      ...(template.reasoningEffort === 'max' ? { reasoningEffort: '' } : {}),
      reasoningEffortFollowsDefaultMigrated: true,
    }
  })

  return { ...rest, templates: dedupeTemplatesById(migratedTemplates) }
}

const normalizePersistedAutomationBoardWorkspaces = (
  raw: unknown,
  language: AppState['settings']['language'],
): AppState['automationBoards'] => {
  if (!isRecord(raw)) {
    return {}
  }

  const result: AppState['automationBoards'] = {}

  for (const [workspacePath, value] of Object.entries(raw)) {
    if (!workspacePath.trim()) {
      continue
    }

    // 坏条目跳过而不是让整次加载失败（pitfall 5）：一个工作区的模板写坏了
    // 不该拖垮其它工作区。
    const parsed = automationBoardWorkspaceStateSchema.safeParse(
      isRecord(value) ? migratePersistedAutomationBoardWorkspace(value, language) : value,
    )
    if (parsed.success) {
      result[workspacePath] = parsed.data
    }
  }

  return result
}

const normalizePersistedCard = (
  card: unknown,
  options: {
    cardId: string
    columnProvider: Provider
    columnModel: string
    settings: AppState['settings']
    language: AppState['settings']['language']
  },
): ChatCard | null => {
  if (!isRecord(card)) {
    return null
  }

  const candidateProvider = isProvider(card.provider) ? card.provider : options.columnProvider
  const rawModel = typeof card.model === 'string' ? card.model : options.columnModel
  const isToolCard = persistedToolCardModels.has(rawModel)
  const provider = isToolCard ? options.columnProvider : candidateProvider
  const normalizedModel = normalizeStoredModel(provider, rawModel)
  const fallback = createCard(
    undefined,
    typeof card.size === 'number' && Number.isFinite(card.size) && card.size > 0 ? card.size : undefined,
    provider,
    normalizedModel || getConfiguredModel(options.settings, provider),
    typeof card.reasoningEffort === 'string' ? card.reasoningEffort : undefined,
    options.language,
  )
  const id = typeof card.id === 'string' && card.id.trim() ? card.id : options.cardId
  const rawStatus = card.status
  const hasRecoverableStream = rawStatus === 'streaming' && typeof card.streamId === 'string' && card.streamId.trim()
  const status: ChatCard['status'] =
    rawStatus === 'streaming'
      ? (hasRecoverableStream ? 'streaming' : 'idle')
      : rawStatus === 'error'
        ? 'error'
        : 'idle'
  const rawMessages = normalizePersistedMessages(
    hasRecoverableStream ? trimStreamingMessages(card.messages as ChatCard['messages']) : card.messages,
  )
  // Image-bearing chats keep their session so restart resumes natively rather
  // than forcing a fresh-session replay that re-stat-s every historical
  // attachment (collectSeededChatAttachments → resolveImageAttachmentPath, which
  // can throw "Attachment not found."). Native resume (`claude -r` / codex exec
  // resume) replays from the provider's own transcript and only carries the
  // current turn's attachmentPaths. getResumeSessionIdForModel still gates resume
  // on a matching sessionModel, and provider-stream-recovery's stale → fresh
  // fallback still covers a genuinely broken resume (AGENTS.md pitfalls 47/105/118).
  const providerSessions = normalizeStringRecord(card.providerSessions)
  const sessionId = normalizeOptionalString(card.sessionId)
  const sessionModel = normalizeOptionalString(card.sessionModel)
  const contextTransfer = normalizeContextTransfer(card.contextTransfer)
  const streamId = hasRecoverableStream ? normalizeOptionalString(card.streamId) : undefined

  return {
    ...fallback,
    id,
    title: typeof card.title === 'string' ? card.title : fallback.title,
    sessionId,
    sessionModel,
    providerSessions,
    contextTransfer,
    streamId,
    reflectionModel: streamId && card.reflectionModel === normalizedModel ? normalizedModel : undefined,
    status,
    size: normalizeCardSize(
      typeof card.size === 'number' ? card.size : fallback.size,
      getCardMinimumSize(normalizedModel),
      getCardDefaultSize(normalizedModel),
    ),
    provider,
    model: normalizedModel,
    // 卡片单独钉住的供应商配置：手抄白名单，漏掉即重启后退回全局接口。
    profileId: normalizeOptionalString(card.profileId),
    agentEngine: agentEngineSchema.safeParse(card.agentEngine).data,
    reasoningEffort: normalizeReasoningEffort(provider, typeof card.reasoningEffort === 'string' ? card.reasoningEffort : undefined),
    thinkingEnabled: typeof card.thinkingEnabled === 'boolean' ? card.thinkingEnabled : fallback.thinkingEnabled,
    planMode: typeof card.planMode === 'boolean' ? card.planMode : fallback.planMode,
    autoUrgeActive: typeof card.autoUrgeActive === 'boolean' ? card.autoUrgeActive : fallback.autoUrgeActive,
    autoUrgeProfileId: typeof card.autoUrgeProfileId === 'string' ? card.autoUrgeProfileId : fallback.autoUrgeProfileId,
    repeatLoopBatch: card.repeatLoopBatch ? repeatLoopBatchSchema.safeParse(card.repeatLoopBatch).data : undefined,
    repeatLoopActive: typeof card.repeatLoopActive === 'boolean' ? card.repeatLoopActive : false,
    repeatLoopRemaining:
      typeof card.repeatLoopRemaining === 'number' && Number.isInteger(card.repeatLoopRemaining) && card.repeatLoopRemaining >= 0
        ? card.repeatLoopRemaining
        : undefined,
    collapsed: typeof card.collapsed === 'boolean' ? card.collapsed : fallback.collapsed,
    unread: typeof card.unread === 'boolean' ? card.unread : fallback.unread,
    draft: typeof card.draft === 'string' ? card.draft : fallback.draft,
    draftAttachments: normalizePersistedImageAttachments(card.draftAttachments),
    queuedSends: normalizePersistedQueuedSends(card.queuedSends),
    wakeTimerActive: typeof card.wakeTimerActive === 'boolean' ? card.wakeTimerActive : false,
    // 旧存档缺这个字段 → false → 当作用户显式开启，绝不自动关（宁可少关一次也不能
    // 把用户手动开的计时器悄悄关掉）。
    wakeTimerAutoActivated:
      typeof card.wakeTimerAutoActivated === 'boolean' ? card.wakeTimerAutoActivated : false,
    wakeTimerMode: normalizeWakeTimerMode(card.wakeTimerMode),
    wakeTimerDurationMinutes: normalizeWakeTimerDurationMinutes(card.wakeTimerDurationMinutes),
    wakeTimerQueuedSends: normalizePersistedQueuedSends(card.wakeTimerQueuedSends),
    wakeTimerArmedAt: normalizeWakeTimerDate(card.wakeTimerArmedAt),
    wakeTimerWakeAt: normalizeWakeTimerDate(card.wakeTimerWakeAt),
    wakeTimerPendingTargetIds: normalizeWakeTimerTargetIds(card.wakeTimerPendingTargetIds),
    wakeTimerCompleted: card.wakeTimerCompleted === true ? true : undefined,
    // 这份归一化是**白名单**：它按字段重建整张卡，没列到的一律落盘即丢。
    // 2026-08-17 真实 Electron 跑一次就抓到了 —— 超管注册的等待写进内存、UI 也
    // 显示了，重启后 `wakeTimerExplicitTargets` 消失，那批显式名单退化成"等全列
    // 没人在跑"、兜底上界也不再被读取。加持久化字段必须同时加这里。
    wakeTimerExplicitTargets: card.wakeTimerExplicitTargets === true ? true : undefined,
    wakeTimerTargetCardIds: (() => {
      const targetCardIds = normalizeWakeTimerTargetIds(card.wakeTimerTargetCardIds)
      return targetCardIds.length > 0 ? targetCardIds : undefined
    })(),
    stickyNote: typeof card.stickyNote === 'string' ? card.stickyNote : fallback.stickyNote,
    stickyNoteId:
      normalizedModel === STICKYNOTE_TOOL_MODEL
        ? normalizeOptionalString(card.stickyNoteId) ?? id
        : normalizeOptionalString(card.stickyNoteId),
    stickyNoteViewState: isRecord(card.stickyNoteViewState)
      ? {
          scrollTop: Math.max(
            0,
            typeof card.stickyNoteViewState.scrollTop === 'number' && Number.isFinite(card.stickyNoteViewState.scrollTop)
              ? card.stickyNoteViewState.scrollTop
              : 0,
          ),
          selectionStart: Math.max(
            0,
            Math.trunc(
              typeof card.stickyNoteViewState.selectionStart === 'number' && Number.isFinite(card.stickyNoteViewState.selectionStart)
                ? card.stickyNoteViewState.selectionStart
                : 0,
            ),
          ),
          selectionEnd: Math.max(
            0,
            Math.trunc(
              typeof card.stickyNoteViewState.selectionEnd === 'number' && Number.isFinite(card.stickyNoteViewState.selectionEnd)
                ? card.stickyNoteViewState.selectionEnd
                : 0,
            ),
          ),
        }
      : undefined,
    brainstorm: normalizePersistedBrainstorm(card.brainstorm, fallback.brainstorm),
    pm: normalizePersistedPm(card.pm, fallback.pm),
    pmTaskCardId: '',
    pmOwnerCardId: '',
    // A board blob only means anything on a board card. Repairing it here (as
    // opposed to letting Zod reject the card) keeps a partially-written board
    // from taking the whole workspace column down on load.
    automationBoard:
      normalizedModel === AUTOMATIONBOARD_TOOL_MODEL
        ? normalizePersistedAutomationBoard(card.automationBoard)
        : undefined,
    // 卡片级超管权限（v2 取代了看板上的 supervisorCardId 指针）。optional 而非
    // default：绝大多数卡片没有它，不给每张卡在 state.json 里加一个 false。
    adminAccess: card.adminAccess === true ? true : undefined,
    // 手抄白名单：漏掉即重启丢 Ultracode 勾选。optional 同 adminAccess，不给每卡写 false。
    ultracode: card.ultracode === true ? true : undefined,
    // 手抄白名单：漏掉即重启丢 Codex Persistent 勾选。
    persistentMode: card.persistentMode === true ? true : undefined,
    // agent 派发的会话标记：tab 图标据此显示机器人而不是 provider 图标。这个
    // return 是手抄白名单，漏掉它重启后就分不清哪些 tab 是 agent 替用户开的。
    spawnedByAgent: card.spawnedByAgent === true ? true : undefined,
    parentCardId: normalizeOptionalString(card.parentCardId) || undefined,
    // 派发链接开的会话标记：同样是手抄白名单，漏掉它重启后主机又分不清哪些 tab 是对方开的。
    remoteDispatched: card.remoteDispatched === true ? true : undefined,
    // tab 固定标记：手抄白名单，漏掉即重启取消固定。三态：undefined 走默认
    // （工具卡默认固定，见 src/components/pane-tab-pin.ts），false 是用户对工具卡
    // 显式取消固定，剥成 undefined 就会重启后又被固定回去。
    tabPinned: typeof card.tabPinned === 'boolean' ? card.tabPinned : undefined,
    toolTabTitle: typeof card.toolTabTitle === 'string' ? card.toolTabTitle.trim() || undefined : undefined,
    lastViewedAt: typeof card.lastViewedAt === 'number' && Number.isSafeInteger(card.lastViewedAt) && card.lastViewedAt >= 0
      ? card.lastViewedAt : undefined,
    replySuggestions: typeof card.replySuggestions === 'boolean' ? card.replySuggestions : undefined,
    // 显式关闭不能当作未设置，否则重启后会继承全局的付费加速。
    codexFastMode: typeof card.codexFastMode === 'boolean' ? card.codexFastMode : undefined,
    // 模板血缘：项被拖出看板时盖在卡片上，拖回来时读回去还原 item.templateId。
    // 这个 return 是**手抄白名单**，漏掉它就等于每存一次盘剥一次血缘 —— 症状是
    // 重启后拖回看板的监工实例 templateId 变空串，触发器的防自触发守卫
    // （automation-board-auto-trigger.ts 里 `settledItem.templateId === template.id`）
    // 随之短路，监工每次结算都自己触发自己（2026-08-13 审计发现）。
    automationBoardTemplateId: normalizeOptionalString(card.automationBoardTemplateId),
    messages: rawMessages,
    messageCount: normalizePositiveInteger(card.messageCount, rawMessages.length),
    // 这个标记必须跨每次保存保留：窗口之后会涨过 messageCount，靠计数推断会丢失裁剪事实。
    // 旧数据没有标记时，计数已超过窗口就说明读档前被裁过，补记一次。
    ...(card.messageWindowTrimmed === true ||
    normalizePositiveInteger(card.messageCount, rawMessages.length) > rawMessages.length
      ? { messageWindowTrimmed: true }
      : {}),
  }
}

const normalizePersistedLayoutNode = (layout: unknown): LayoutNode | undefined => {
  if (!isRecord(layout)) {
    return undefined
  }

  const id = typeof layout.id === 'string' && layout.id.trim() ? layout.id : 'recovered-layout'
  if (layout.type === 'pane') {
    return {
      type: 'pane',
      id,
      tabs: Array.isArray(layout.tabs) ? layout.tabs.filter((item): item is string => typeof item === 'string' && Boolean(item)) : [],
      activeTabId: typeof layout.activeTabId === 'string' ? layout.activeTabId : '',
      tabHistory: Array.isArray(layout.tabHistory)
        ? layout.tabHistory.filter((item): item is string => typeof item === 'string' && Boolean(item))
        : [],
    }
  }

  if (layout.type === 'split') {
    const children = Array.isArray(layout.children)
      ? layout.children.flatMap((child) => {
          const normalized = normalizePersistedLayoutNode(child)
          return normalized ? [normalized] : []
        })
      : []

    if (children.length < 2) {
      return children[0]
    }

    return {
      type: 'split',
      id,
      direction: layout.direction === 'vertical' ? 'vertical' : 'horizontal',
      children,
      ratios: Array.isArray(layout.ratios)
        ? layout.ratios.filter((ratio): ratio is number => typeof ratio === 'number' && Number.isFinite(ratio) && ratio > 0)
        : [],
    }
  }

  return undefined
}

const normalizePersistedSessionHistoryEntry = (
  entry: unknown,
  index = 0,
): SessionHistoryEntry | null => {
  if (!isRecord(entry)) {
    return null
  }

  const messages = normalizePersistedMessages(entry.messages)
  const id = typeof entry.id === 'string' && entry.id.trim()
    ? entry.id
    : `recovered-history-${index + 1}`
  const workspacePath = typeof entry.workspacePath === 'string' && entry.workspacePath.trim()
    ? entry.workspacePath
    : getDefaultWorkspacePath() || 'Recovered workspace'
  const provider = isProvider(entry.provider) ? entry.provider : 'codex'
  const messageCount = Math.max(normalizePositiveInteger(entry.messageCount, messages.length), messages.length)

  return {
    id,
    title: typeof entry.title === 'string' && entry.title.trim() ? entry.title : 'Recovered history',
    sessionId: normalizeOptionalString(entry.sessionId),
    sessionModel: normalizeOptionalString(entry.sessionModel),
    contextTransfer: normalizeContextTransfer(entry.contextTransfer),
    ...(entry.providerSessions ? { providerSessions: normalizeStringRecord(entry.providerSessions) } : {}),
    provider,
    model: typeof entry.model === 'string' ? normalizeStoredModel(provider, entry.model) : getDefaultModel(provider),
    profileId: normalizeOptionalString(entry.profileId),
    agentEngine: agentEngineSchema.safeParse(entry.agentEngine).data,
    spawnedByAgent: entry.spawnedByAgent === true ? true : undefined,
    workspacePath,
    messages,
    messageCount,
    messagesPreview: typeof entry.messagesPreview === 'boolean' ? entry.messagesPreview : undefined,
    // 症状：归档会话的 token / 花费重启后从统计卡上消失，被计进「其中 N 段无用量记录」。
    // 根因：这个 normalizer 是逐字段重建的，漏一个 optional 字段就等于把它删掉，而它在读盘
    //   路径上会跑两次（loadRendererStartupState → sanitizeStateResult）；跑到第二次时消息
    //   已被裁成预览、meta 已剥离，renderSessionHistoryForRenderer 的补算分支再也救不回来。
    // 为什么不能省掉校验直接透传：这份数据来自磁盘，坏值会一路流进统计卡的除法。
    usageTotals: sessionUsageTotalsSchema.safeParse(entry.usageTotals).data,
    repeatLoopBatch: entry.repeatLoopBatch ? repeatLoopBatchSchema.safeParse(entry.repeatLoopBatch).data : undefined,
    pendingWake: sessionHistoryPendingWakeSchema.safeParse(entry.pendingWake).data,
    archivedDraft: sessionHistoryPendingWakeSchema.safeParse(entry.archivedDraft).data,
    compactedFromCardId: normalizeOptionalString(entry.compactedFromCardId),
    lastUsedAt: typeof entry.lastUsedAt === 'number' && Number.isSafeInteger(entry.lastUsedAt) && entry.lastUsedAt > 0
      ? entry.lastUsedAt : undefined,
    workspaceCloseId: normalizeOptionalString(entry.workspaceCloseId),
    archivedAt: normalizePersistedTimestamp(entry.archivedAt),
  }
}

const normalizePersistedSessionHistory = (items: unknown): SessionHistoryEntry[] =>
  Array.isArray(items)
    ? normalizeSessionHistory(
        items.flatMap((entry, index) => {
          const normalized = normalizePersistedSessionHistoryEntry(entry, index)
          return normalized ? [normalized] : []
        }),
      )
    : []

const normalizePersistedStartupSettings = (settings: unknown): AppState['settings'] => {
  const normalized = normalizeAppSettings(
    isRecord(settings)
      ? (settings as Parameters<typeof normalizeAppSettings>[0])
      : undefined,
  )

  return {
    ...normalized,
    recentWorkspaces: isRecord(settings)
      ? normalizePersistedRecentWorkspaces(settings.recentWorkspaces)
      : [],
  }
}

const resetLegacyBoardState = (raw: unknown): AppState | null => {
  if (!isRecord(raw) || !Array.isArray(raw.columns)) {
    return null
  }

  const hasLegacyBoardColumn = raw.columns.some((column) => {
    if (!isRecord(column)) {
      return false
    }

    return Array.isArray(column.cards) || column.layout === undefined
  })

  if (!hasLegacyBoardColumn) {
    return null
  }

  const safeSettings = normalizePersistedStartupSettings(raw.settings)
  const defaultState = createDefaultState(getDefaultWorkspacePath(), safeSettings.language)

  return {
    ...defaultState,
    settings: safeSettings,
    updatedAt: new Date().toISOString(),
  }
}

function sanitizeRecoveredWalState(raw: unknown): AppState | null {
  const legacyReset = resetLegacyBoardState(raw)
  if (legacyReset) {
    return legacyReset
  }

  if (!isPlausibleRawState(raw)) {
    return null
  }

  return sanitizeStateResult(raw).state
}

// 症状：2026-08-25 掉电后，应用把 4,704,124 字节全 NUL 的 state.json 备份成 7 份
// state.backup-*，每一份都是同一堆零，没有一份能用来恢复。
// 根因：备份前从不校验内容，坏文件因此冒充成「可恢复备份」进入 recoverFromBackups 的
// 候选池，还因为文件名更新而排在真正可用的 snapshot 前面。
// 否决「只判空文件」：全 NUL 文件长度 4.7 MB，非空，NUL 也不是 JS 的空白字符，任何基于
// 大小或 trim 的判空都判不出来——必须真的 JSON.parse 一次。
const looksParseable = (content: string) => {
  const trimmed = content.trim()
  if (trimmed.length === 0 || !trimmed.startsWith('{')) {
    return false
  }

  try {
    JSON.parse(trimmed)
    return true
  } catch {
    return false
  }
}

/**
 * Preserve the current state file before it is replaced.
 *
 * Parseable content is filed as `state.backup-*` and stays eligible for
 * recovery; anything unparseable is quarantined as `state.corrupt-*` so it is
 * kept for forensics without ever being offered as a recovery candidate.
 */
const backupStateFile = async (dataDir = getAppDataDir()) => {
  try {
    const stateFile = getStateFilePathForDir(dataDir)
    const timestamp = new Date().toISOString().replace(/[:.]/g, '-')
    const content = await readFile(stateFile, 'utf8').catch(() => null)
    const salvageable = content !== null && looksParseable(content)
    const targetFile = path.join(
      dataDir,
      `state.${salvageable ? 'backup' : 'corrupt'}-${timestamp}.json`,
    )

    await copyFile(stateFile, targetFile)

    if (salvageable) {
      console.warn(`[state-store] State replaced — backed up to ${targetFile}`)
    } else {
      console.warn(`[state-store] State file is unparseable — quarantined to ${targetFile}`)
    }
    return true
  } catch {
    return false
  }
}

// ── WAL (Write-Ahead Log) ────────────────────────────────────────────────────
// Before writing the main state file, we write the full content to a .wal file.
// If the app crashes mid-write, the next loadState() can recover from the WAL.

const getWalFilePath = (dataDir = getAppDataDir()) => path.join(dataDir, 'state.wal')
const getTmpFilePath = (dataDir = getAppDataDir()) => path.join(dataDir, `state.tmp.${Date.now()}`)
const getRecentCrashRecoveryFilePath = (dataDir = getAppDataDir()) =>
  path.join(dataDir, getRecentCrashRecoveryFileName())
const getStateSnapshotFilePath = (
  dataDir = getAppDataDir(),
  timestamp = new Date().toISOString().replace(/[:.]/g, '-'),
) => path.join(dataDir, `${stateSnapshotPrefix}${timestamp}${stateSnapshotSuffix}`)

const toIsoTimestamp = (mtimeMs: number) => new Date(mtimeMs).toISOString()
const buildRecoveryOptionId = (source: StateRecoveryOption['source'], fileName: string) => {
  const prefix =
    source === 'current-state'
      ? 'current'
      : source === 'temp-state'
        ? 'temp'
        : 'snapshot'

  return `${prefix}:${fileName}`
}

const readValidatedStateFile = async (filePath: string) => {
  try {
    const content = await readFile(filePath, 'utf8')
    const raw = JSON.parse(content) as Record<string, unknown>
    const parsed = appStateSchema.safeParse(raw)

    if (!parsed.success) {
      return null
    }

    return sanitizeState(raw)
  } catch {
    return null
  }
}

const listStateSnapshotFiles = async (dataDir = getAppDataDir()) => {
  const files = await readdir(dataDir).catch(() => [] as string[])
  return files
    .filter((fileName) => fileName.startsWith(stateSnapshotPrefix) && fileName.endsWith(stateSnapshotSuffix))
    .sort()
    .reverse()
}

// 症状：2026-08-25 事故中，重启后落回空看板的实例在约 2 分钟内写了 8 份空快照，把崩溃前
// 仅存的、装着完整 4,704,124 字节数据的快照全部挤掉——本仓库测试实测「降级启动后一次保存
// 即删 5 份」。一次本可完整恢复的事故就此变成永久损失。
// 根因：快照轮转不区分「这次启动到底有没有读到有效状态」，降级运行照常按 8 份上限裁剪。
// 否决「直接调大 retainedStateSnapshotCount」：治标。保存频率一高再大的窗口也会被挤穿，
// 而且它丝毫不改变「拿空数据覆盖好数据」这个方向性错误。
const degradedStartupDirs = new Set<string>()

const markDegradedStartup = (dataDir: string) => {
  degradedStartupDirs.add(dataDir)
}

const clearDegradedStartup = (dataDir: string) => {
  degradedStartupDirs.delete(dataDir)
}

const pruneStateSnapshots = async (dataDir = getAppDataDir()) => {
  // 降级期间只写不删：短暂超出 8 份上限的代价，远小于丢掉唯一一份可恢复数据。
  if (degradedStartupDirs.has(dataDir)) {
    return
  }

  const snapshots = await listStateSnapshotFiles(dataDir)
  const staleSnapshots = snapshots.slice(retainedStateSnapshotCount)

  await Promise.all(
    staleSnapshots.map(async (fileName) => {
      try {
        await unlink(path.join(dataDir, fileName))
      } catch {
        // Best-effort pruning.
      }
    }),
  )
}

// 症状：数据目录 2026-08-11 实测积压 100 个临时文件共 556.8 MB，最早可追到 2026-04-13，
// 体积全部卡在 512KB 的整数倍上——写到一半被强杀留下的孤儿。
// 根因：atomicWriteFile 只在 catch 分支 unlink，进程被外部强杀时根本执行不到，
// 而全仓库此前没有任何一处回收它们。
// 24 小时的下限不能调小：一次正常保存以毫秒计，任何还"年轻"的 .tmp 都可能是
// 另一个进程正在写的中间态，删掉它等于打断一次真实保存。
const orphanedTempFileMaxAgeMs = 24 * 60 * 60 * 1000

const isOrphanedTempFileName = (fileName: string) =>
  fileName.startsWith('state.tmp.') || fileName.endsWith('.tmp')

export const pruneOrphanedTempFiles = async (
  dataDir = getAppDataDir(),
  maxAgeMs = orphanedTempFileMaxAgeMs,
) => {
  const cutoffMs = Date.now() - maxAgeMs
  let removed = 0

  for (const dir of [dataDir, getSessionHistoryDirPath(dataDir), getClosedWorkspaceDirPath(dataDir)]) {
    const fileNames = await readdir(dir).catch(() => [] as string[])

    for (const fileName of fileNames) {
      if (!isOrphanedTempFileName(fileName)) {
        continue
      }

      const filePath = path.join(dir, fileName)
      const info = await stat(filePath).catch(() => null)
      if (!info?.isFile() || info.mtimeMs > cutoffMs) {
        continue
      }

      try {
        await unlink(filePath)
        removed += 1
      } catch {
        // Best-effort reclamation: a locked orphan is retried next launch.
      }
    }
  }

  return removed
}

// 按 dataDir 记而不是用一个全局开关：测试各自建临时目录，全局开关会让第二个用例
// 静默跳过回收，从而把一个真实回归伪装成通过。
const startedOrphanedTempCleanupDirs = new Set<string>()

const startOrphanedTempCleanupOnce = (dataDir: string) => {
  if (startedOrphanedTempCleanupDirs.has(dataDir)) {
    return
  }

  startedOrphanedTempCleanupDirs.add(dataDir)
  // 不 await：回收要扫 session-history（真实档案 9,203 个文件），
  // 挂在启动路径上会白白拖慢冷启动，而这些孤儿多留一会儿没有任何害处。
  void pruneOrphanedTempFiles(dataDir)
    .then((removed) => {
      if (removed > 0) {
        console.info(`[state-store] Reclaimed ${removed} orphaned temp file(s).`)
      }
    })
    .catch(() => {
      // Best-effort reclamation: retried on the next launch.
    })
}

const writeStateSnapshot = async (content: string, dataDir = getAppDataDir()) => {
  try {
    await writeFile(getStateSnapshotFilePath(dataDir), content, 'utf8')
    await pruneStateSnapshots(dataDir)
  } catch (error) {
    console.warn('[state-store] Failed to write a routine snapshot.', error)
  }
}

const readRecentCrashRecovery = async (dataDir = getAppDataDir()): Promise<RecentCrashRecovery | null> => {
  try {
    const content = await readFile(getRecentCrashRecoveryFilePath(dataDir), 'utf8')
    const recovery = recentCrashRecoverySchema.parse(JSON.parse(content))
    const runtimeKind = getCurrentDesktopRuntimeKind()

    if (runtimeKind && recovery.runtimeKind && recovery.runtimeKind !== runtimeKind) {
      return null
    }

    return recovery
  } catch {
    return null
  }
}

const dismissRecentCrashRecoveryForDataDir = async (dataDir = getAppDataDir()) => {
  try {
    await unlink(getRecentCrashRecoveryFilePath(dataDir))
  } catch {
    // Already cleared or never existed.
  }
}

const getInterruptedSessionResumePayload = (card: ChatCard) => {
  if (typeof card.sessionId === 'string' && card.sessionId.trim().length > 0) {
    return {
      resumeMode: 'resume' as const,
      resumePrompt: '',
      resumeAttachments: [],
    }
  }

  const lastMessage = card.messages.at(-1)

  if (!lastMessage || lastMessage.role !== 'user') {
    return {
      resumeMode: 'resume' as const,
      resumePrompt: '',
      resumeAttachments: [],
    }
  }

  const resumeAttachments = getChatMessageAttachments(lastMessage)
  if (!lastMessage.content.trim() && resumeAttachments.length === 0) {
    return {
      resumeMode: 'resume' as const,
      resumePrompt: '',
      resumeAttachments: [],
    }
  }

  return {
    resumeMode: 'retry-last-user-message' as const,
    resumePrompt: lastMessage.content,
    resumeAttachments,
  }
}

// 症状：重开 IDE 后继续「派了一堆后台子 agent」的任务，子 agent 接不上（2026-11-30 用户报，以为修过）。
// 根因：旧口径只把 streaming 卡当「被打断」。派完子 agent 后主回合通常早已答完，卡是 idle，
//   关 IDE 杀掉整棵进程树后它进不了恢复名单，模型拿不到 agent id，只能看 CLI 自产的 stopped 通知自己猜（#493）。
// 为什么不加 backgroundWorkPending 当门槛：归一化是字段白名单，它不落盘（2026-11-30 实测读回恒为 undefined）。
//   残留幽灵 running 只可能来自 v0.20.18 前的旧快照，最多弹一次——收尾会把它们写成 interrupted。
// 为什么只管 Claude：Codex 的 idle 快照曾残留 running（#370），没单独验证前不扩。
const isIdleClaudeCardWithBackgroundAgents = (card: ChatCard) =>
  card.provider === 'claude' &&
  card.status !== 'streaming' &&
  typeof card.sessionId === 'string' &&
  card.sessionId.trim().length > 0 &&
  collectInterruptedAgents(card.messages).length > 0

const inspectInterruptedSessionRecovery = (state: AppState, attached: Set<ChatCard>): InterruptedSessionRecovery | null => {
  const entries = state.columns.flatMap((column) =>
    getOrderedColumnCards(column)
      .filter((card) => !attached.has(card) && (card.status === 'streaming' || isIdleClaudeCardWithBackgroundAgents(card)))
      .map((card) => {
        const resumePayload = getInterruptedSessionResumePayload(card)

        return {
          columnId: column.id,
          cardId: card.id,
          title: card.title,
          provider: card.provider,
          sessionId: card.sessionId,
          ...(card.sessionModel?.trim() ? { sessionModel: card.sessionModel.trim() } : {}),
          interruptedAgents: collectInterruptedAgents(card.messages),
          recoverable: isInterruptedSessionRecoverable({
            sessionId: card.sessionId,
            sessionModel: card.sessionModel,
            ...resumePayload,
          }),
          ...resumePayload,
        }
      }),
  )

  if (entries.length === 0) {
    return null
  }

  return { entries }
}

const renderInterruptedSessionsAsIdle = (
  state: AppState,
  recovery: InterruptedSessionRecovery | null,
): AppState => {
  if (!recovery) {
    return state
  }

  const interruptedCardIdsByColumn = new Map<string, Set<string>>()
  for (const entry of recovery.entries) {
    const existing = interruptedCardIdsByColumn.get(entry.columnId)
    if (existing) {
      existing.add(entry.cardId)
      continue
    }

    interruptedCardIdsByColumn.set(entry.columnId, new Set([entry.cardId]))
  }

  let didChange = false
  const normalizeInterruptedMessages = (messages: ChatCard['messages']) => {
    let didNormalize = false

    const nextMessages = messages.map((message) => {
      const structuredData = message.meta?.structuredData
      if (!structuredData || !message.meta?.kind) {
        return message
      }

      try {
        const payload = JSON.parse(structuredData) as Record<string, unknown>

        if (message.meta.kind === 'command' && payload.status === 'in_progress') {
          didNormalize = true
          return {
            ...message,
            meta: {
              ...message.meta,
              structuredData: JSON.stringify({
                ...payload,
                status: 'declined',
              }),
            },
          }
        }

        // 子 agent 随进程树一起死了：快照里的 running/pendingInit/reconnecting 落成 interrupted，免得面板永远挂「运行中」；
        //   续跑时 entry.interruptedAgents 已带上名单，模型重新接回后会推新快照。
        if (message.meta.kind === 'agents' && payload.view === 'status' && Array.isArray(payload.agents)) {
          let changedAgents = false
          const agents = payload.agents.map((agent) => {
            if (!agent || typeof agent !== 'object' || Array.isArray(agent)) return agent
            const status = (agent as { status?: unknown }).status
            if (status !== 'running' && status !== 'pendingInit' && status !== 'reconnecting') return agent
            changedAgents = true
            return { ...(agent as Record<string, unknown>), status: 'interrupted' }
          })
          if (changedAgents) {
            didNormalize = true
            return {
              ...message,
              meta: { ...message.meta, structuredData: JSON.stringify({ ...payload, agents }) },
            }
          }
        }

        if (message.meta.kind === 'todo' && Array.isArray(payload.items)) {
          let changedTodo = false
          const items = payload.items.map((item) => {
            if (!item || typeof item !== 'object' || Array.isArray(item)) {
              return item
            }

            if ((item as { status?: unknown }).status !== 'in_progress') {
              return item
            }

            changedTodo = true
            return {
              ...(item as Record<string, unknown>),
              status: 'pending',
            }
          })

          if (changedTodo) {
            didNormalize = true
            return {
              ...message,
              meta: {
                ...message.meta,
                structuredData: JSON.stringify({
                  ...payload,
                  items,
                }),
              },
            }
          }
        }
      } catch {
        return message
      }

      return message
    })

    return {
      messages: didNormalize ? nextMessages : messages,
      didNormalize,
    }
  }

  const columns = state.columns.map((column) => {
    const interruptedCardIds = interruptedCardIdsByColumn.get(column.id)
    if (!interruptedCardIds || interruptedCardIds.size === 0) {
      return column
    }

    let columnChanged = false
    const cards = Object.fromEntries(
      Object.entries(column.cards).map(([cardId, card]) => {
        if (!interruptedCardIds.has(cardId)) {
          return [cardId, card]
        }

        const normalizedMessages = normalizeInterruptedMessages(card.messages)
        if (card.status === 'idle' && !card.streamId && !normalizedMessages.didNormalize) {
          return [cardId, card]
        }

        didChange = true
        columnChanged = true
        return [
          cardId,
          {
            ...card,
            status: 'idle' as const,
            streamId: undefined,
            messages: normalizedMessages.messages,
          },
        ]
      }),
    )

    return columnChanged ? { ...column, cards } : column
  })

  return didChange ? { ...state, columns } : state
}

const inspectCorruptedWal = async (dataDir = getAppDataDir()): Promise<StateRecoveryIssue | null> => {
  const walPath = getWalFilePath(dataDir)
  const walInfo = await stat(walPath).catch(() => null)
  if (!walInfo) {
    return null
  }

  try {
    const walContent = await readFile(walPath, 'utf8')
    const raw = JSON.parse(walContent) as Record<string, unknown>
    if (appStateSchema.safeParse(raw).success) {
      return null
    }
  } catch {
    // Fall through to a recovery issue.
  }

  return {
    kind: 'corrupted-wal',
    fileName: path.basename(walPath),
    updatedAt: toIsoTimestamp(walInfo.mtimeMs),
    details: 'The pending write-ahead log could not be parsed.',
  }
}

const inspectNewerTempStates = async (dataDir = getAppDataDir()): Promise<{
  issues: StateRecoveryIssue[]
  options: StateRecoveryOption[]
}> => {
  const stateInfo = await stat(getStateFilePathForDir(dataDir)).catch(() => null)
  const files = await readdir(dataDir).catch(() => [] as string[])
  const discoveredTempFiles = await Promise.all(
    files
      .filter((fileName) => fileName.startsWith('state.tmp.'))
      .map(async (fileName) => {
        const filePath = path.join(dataDir, fileName)
        const fileInfo = await stat(filePath).catch(() => null)
        if (!fileInfo) {
          return null
        }

        if (stateInfo && fileInfo.mtimeMs <= stateInfo.mtimeMs + 1) {
          return null
        }

        return { fileName, filePath, fileInfo }
      }),
  )

  const tempFiles = discoveredTempFiles
    .filter((entry): entry is NonNullable<typeof entry> => Boolean(entry))
    .sort((left, right) => right.fileInfo.mtimeMs - left.fileInfo.mtimeMs)

  const issues = tempFiles.map<StateRecoveryIssue>(({ fileName, fileInfo }) => ({
    kind: 'newer-temp-state',
    fileName,
    updatedAt: toIsoTimestamp(fileInfo.mtimeMs),
    details: 'A newer temporary state file was left behind by an interrupted save.',
  }))

  const options: StateRecoveryOption[] = []

  for (const [index, entry] of tempFiles.entries()) {
    const validState = await readValidatedStateFile(entry.filePath)
    if (!validState) {
      continue
    }

    options.push({
      id: buildRecoveryOptionId('temp-state', entry.fileName),
      source: 'temp-state',
      fileName: entry.fileName,
      updatedAt: toIsoTimestamp(entry.fileInfo.mtimeMs),
      recommended: index === 0,
    })
  }

  return {
    issues,
    options,
  }
}

const getSnapshotRecoveryOptions = async (dataDir = getAppDataDir()) => {
  const snapshotFiles = await listStateSnapshotFiles(dataDir)
  const options: StateRecoveryOption[] = []

  for (const fileName of snapshotFiles) {
    if (options.length >= maxSnapshotRecoveryOptions) {
      break
    }

    const filePath = path.join(dataDir, fileName)
    const fileInfo = await stat(filePath).catch(() => null)
    if (!fileInfo) {
      continue
    }

    const validState = await readValidatedStateFile(filePath)
    if (!validState) {
      continue
    }

    options.push({
      id: buildRecoveryOptionId('snapshot', fileName),
      source: 'snapshot',
      fileName,
      updatedAt: toIsoTimestamp(fileInfo.mtimeMs),
      recommended: false,
    })
  }

  return options
}

const inspectStartupRecovery = async (dataDir = getAppDataDir()): Promise<StartupStateRecovery | null> => {
  const issues: StateRecoveryIssue[] = []
  const stateInfo = await stat(getStateFilePathForDir(dataDir)).catch(() => null)
  const currentOption: StateRecoveryOption = {
    id: buildRecoveryOptionId('current-state', 'state.json'),
    source: 'current-state',
    fileName: 'state.json',
    updatedAt: stateInfo ? toIsoTimestamp(stateInfo.mtimeMs) : undefined,
    recommended: false,
  }

  const walIssue = await inspectCorruptedWal(dataDir)
  if (walIssue) {
    issues.push(walIssue)
  }

  const tempStates = await inspectNewerTempStates(dataDir)
  issues.push(...tempStates.issues)

  if (issues.length === 0) {
    return null
  }

  return {
    issues,
    options: [
      currentOption,
      ...tempStates.options,
      ...(await getSnapshotRecoveryOptions(dataDir)),
    ],
    currentOptionId: currentOption.id,
  }
}

const resolveRecoveryOptionFilePath = (dataDir: string, option: StateRecoveryOption) =>
  option.source === 'current-state'
    ? getStateFilePathForDir(dataDir)
    : path.join(dataDir, option.fileName)

const archiveRecoveryArtifact = async (filePath: string, nextFileName: string) => {
  const fileInfo = await stat(filePath).catch(() => null)
  if (!fileInfo) {
    return
  }

  try {
    await rename(filePath, path.join(path.dirname(filePath), nextFileName))
  } catch {
    try {
      await unlink(filePath)
    } catch {
      // Best-effort cleanup.
    }
  }
}

const cleanupStartupRecoveryArtifacts = async (
  prompt: StartupStateRecovery,
  dataDir = getAppDataDir(),
) => {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-')

  await Promise.all(
    prompt.issues.map(async (issue, index) => {
      const filePath = path.join(dataDir, issue.fileName)
      const nextFileName =
        issue.kind === 'corrupted-wal'
          ? `state.wal.corrupt-${stamp}-${index}`
          : `state.tmp.archived-${stamp}-${index}-${issue.fileName.replace(/[^\w.-]/g, '_')}`

      await archiveRecoveryArtifact(filePath, nextFileName)
    }),
  )
}

const recoverFromWal = async (dataDir = getAppDataDir()): Promise<AppState | null> => {
  try {
    const walContent = await readFile(getWalFilePath(dataDir), 'utf8')
    const raw = JSON.parse(walContent) as Record<string, unknown>
    const recoveredState = sanitizeRecoveredWalState(raw)

    if (recoveredState) {
      // 还原主档后可能残留旧 WAL。只在主档严格更新且完整可读时隔离它；
      // 同时刻或主档损坏仍优先恢复日志，避免掉电后误丢最后一次提交。
      const main = getStateFilePathForDir(dataDir)
      const wal = getWalFilePath(dataDir)
      const mainInfo = await stat(main).catch(() => null)
      if (mainInfo && mainInfo.mtimeMs > (await stat(wal)).mtimeMs && await readValidatedStateFile(main)) {
        await rename(wal, path.join(dataDir, 'state.wal.stale-' + Date.now()))
        return null
      }

      // WAL is valid — promote it to the main file atomically. Same ordering rule as
      // atomicWriteFile below: the promoted data must be flushed before the WAL goes away,
      // or a second power loss leaves an all-NUL state.json and no WAL to roll back to.
      const tmpFile = getTmpFilePath(dataDir)
      const stateFile = getStateFilePathForDir(dataDir)
      await writeFileSynced(tmpFile, walContent, defaultStateWriteFsDeps)
      await rename(tmpFile, stateFile)
      await syncExistingFile(stateFile, defaultStateWriteFsDeps)
      await removeWal(dataDir)
      console.warn('[state-store] Recovered state from WAL after crash.')
      return setCachedState(recoveredState, dataDir, await getStateDiskStamp(dataDir))
    }

  } catch {
    // No WAL or unreadable — normal case
  }

  return null
}

const removeWal = async (dataDir = getAppDataDir()) => {
  try {
    await unlink(getWalFilePath(dataDir))
  } catch {
    // Already removed or never existed
  }
}

// ── Atomic write with retry ──────────────────────────────────────────────────

const maxRetries = 3
const retryDelayMs = 100

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

export type StateWriteFsDeps = { open: typeof open }

const defaultStateWriteFsDeps: StateWriteFsDeps = { open }

/** Write a file and flush it to the platter before returning. */
const writeFileSynced = async (target: string, content: string, deps: StateWriteFsDeps) => {
  const handle = await deps.open(target, 'w')
  try {
    await handle.writeFile(content, 'utf8')
    await handle.sync()
  } finally {
    await handle.close()
  }
}

/** Flush an already-written file (used after rename) to the platter. */
const syncExistingFile = async (target: string, deps: StateWriteFsDeps) => {
  const handle = await deps.open(target, 'r+')
  try {
    await handle.sync()
  } finally {
    await handle.close()
  }
}

// 症状：关掉工作区后掉电，归档会话只剩 state.json 里的 8 条预览，sidecar 是等长的全 NUL。
// 根因：2026-11-20 审查。sidecar 是归档正文唯一的完整落点，却只做 writeFile + rename、从不 fsync；
//   紧接着写的 state.json 有 fsync，于是「索引已落盘、正文还在 page cache」。
// 不能只 fsync 改名后的文件：改名先落盘、数据页没落盘正是全 NUL 的成因（见下方 atomicWriteFile 的 ADR）。
// 这里没有 WAL：sidecar 写坏了还能从上一份完整文件读，只要 tmp 先刷盘再改名即可。
const writeSidecarFileDurably = async (
  filePath: string,
  content: string,
  deps: StateWriteFsDeps = defaultStateWriteFsDeps,
) => {
  const tmpFilePath = `${filePath}.tmp`
  try {
    await writeFileSynced(tmpFilePath, content, deps)
    await rename(tmpFilePath, filePath)
    await syncExistingFile(filePath, deps)
  } catch (error) {
    await unlink(tmpFilePath).catch(() => undefined)
    throw error
  }
}

// 症状：2026-08-25 掉电后 state.json 变成 4,704,124 字节全 NUL——长度对得上，内容全是零。
// 根因：这里此前从头到尾没有一次 fsync。writeFile 只把数据交给 page cache 就返回，而
// removeWal 是元数据操作、会先落盘。掉电瞬间的状态是「WAL 已删除 + 数据页还没写下去」，
// 于是既没有完整的 state.json，也没有可回滚的 WAL，两头落空。
// 否决「只在最后 fsync 一次目标文件」：那样仍然盖不住「WAL 已删、tmp 数据未落盘」这个窗口，
// 而本次事故正是死在这个窗口里。WAL 的生命周期必须严格长于数据落盘。
// Windows 上不能 fsync 目录（open 目录会失败），因此第 4 步同步的是目标文件本身；
// NTFS 的元数据日志负责目录项的持久化。
/** Write content to file atomically and durably: WAL → tmp → rename → sync → drop WAL. */
export const atomicWriteFile = async (
  filePath: string,
  content: string,
  dataDir = getAppDataDir(),
  deps: StateWriteFsDeps = defaultStateWriteFsDeps,
) => {
  const tmpFile = getTmpFilePath(dataDir)

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      // 2026-12-17 打包实测：恢复会话后退出，重启被 0 字节 state.wal 拦住。
      // 直接以 'w' 打开会先截断上一份有效日志；写完并同步后再原子替换。
      // 不能在启动时忽略空日志，那会掩盖已发布日志的真实损坏。
      await writeSidecarFileDurably(getWalFilePath(dataDir), content, deps)

      // Step 2: Write to temp file and flush it
      await writeFileSynced(tmpFile, content, deps)

      // Step 3: Atomic rename (replaces target)
      await rename(tmpFile, filePath)

      // Step 4: Flush the renamed target before the WAL is allowed to disappear
      await syncExistingFile(filePath, deps)

      // Step 5: Remove WAL (save is now durable)
      await removeWal(dataDir)
      return
    } catch (error) {
      // Clean up temp file on failure
      try {
        await unlink(tmpFile)
      } catch {
        // Ignore cleanup errors
      }

      if (attempt < maxRetries) {
        const delay = retryDelayMs * 2 ** attempt
        console.warn(`[state-store] Write attempt ${attempt + 1} failed, retrying in ${delay}ms...`)
        await sleep(delay)
      } else {
        throw error
      }
    }
  }
}

// ── Async mutex ──────────────────────────────────────────────────────────────
// Prevents concurrent writes from interleaving.

let mutexPromise: Promise<void> = Promise.resolve()

const withWriteLock = async <T>(fn: () => Promise<T>): Promise<T> => {
  let release: () => void
  const nextLock = new Promise<void>((resolve) => {
    release = resolve
  })

  const previousLock = mutexPromise
  mutexPromise = nextLock

  await previousLock

  try {
    return await fn()
  } finally {
    release!()
  }
}

// ── Sanitize ─────────────────────────────────────────────────────────────────

const isPlausibleRawState = (raw: unknown): raw is AppState =>
  typeof raw === 'object' &&
  raw !== null &&
  'columns' in raw &&
  Array.isArray((raw as Record<string, unknown>).columns) &&
  'settings' in raw &&
  typeof (raw as Record<string, unknown>).settings === 'object'

const normalizePersistedColumn = (
  column: unknown,
  columnIndex: number,
  options: {
    settings: AppState['settings']
    language: AppState['settings']['language']
    fallbackColumn: BoardColumn
  },
): BoardColumn | null => {
  if (!isRecord(column)) {
    return null
  }

  const provider = isProvider(column.provider)
    ? column.provider
    : isProvider(options.fallbackColumn.provider)
      ? options.fallbackColumn.provider
      : 'codex'
  const configuredModel = getConfiguredModel(options.settings, provider)
  const rawColumnModel = typeof column.model === 'string' ? column.model : configuredModel
  // `column.model` 是"这一列下一张新卡用哪个模型"的种子，工具卡模型放进去非法。
  // 已有存档被写脏过（看板漏出白名单，见 shared/models.ts TOOL_CARD_MODELS），
  // 而 normalizeStoredModel 会原样保留它 —— 不在这里拦，读档就把脏值带回来，
  // 还会经 columnModel 兜底传给缺 model 字段的卡，把它们也变成看板空壳。
  const normalizedColumnModel = TOOL_CARD_MODELS.has(rawColumnModel.trim())
    ? configuredModel
    : normalizeStoredModel(provider, rawColumnModel) || configuredModel
  const rawCards = isRecord(column.cards) ? column.cards : {}
  const cards = Object.fromEntries(
    Object.entries(rawCards).flatMap(([cardId, card]) => {
      const normalizedCard = normalizePersistedCard(card, {
        cardId,
        columnProvider: provider,
        columnModel: normalizedColumnModel,
        settings: options.settings,
        language: options.language,
      })

      if (!normalizedCard) {
        return []
      }

      return [[normalizedCard.id, normalizedCard] satisfies [string, ChatCard]]
    }),
  )
  const normalizedLayoutInput = normalizePersistedLayoutNode(column.layout)
  const layout = normalizeLayoutNode(normalizedLayoutInput, cards)
  // 症状：自动化看板的需求卡会突然全部变成 tab。
  // 根因：一张看板项卡片是刻意"存在于 column.cards 但不在任何 pane.tabs 里"的
  //   （见 docs/specs/automation-board/design.md）。下面那条空 layout 兜底会把
  //   Object.keys(cards) 整个塞进一个 pane，把它们全部曝光成 tab。
  // 被否决：让看板项存在 cards 之外的容器里——那会让它们错过消息裁剪、
  //   structuredData 压缩、sidecar 归档和 attachStreamsForState 重连这一整套。
  const boardOwnedCardIds = collectAutomationBoardOwnedCardIds(cards)

  return {
    id: typeof column.id === 'string' && column.id.trim()
      ? column.id
      : options.fallbackColumn.id,
    title: typeof column.title === 'string' && column.title.trim()
      ? column.title
      : getWorkspaceTitle(options.language, columnIndex + 1),
    provider,
    workspacePath: typeof column.workspacePath === 'string' ? column.workspacePath : options.fallbackColumn.workspacePath,
    model: normalizedColumnModel,
    width: normalizeColumnWidth(column.width as number | undefined),
    // 症状: 收进顶栏的列重启后又回到看板。根因: 这里逐字段重建 BoardColumn，
    // 新字段不显式抄一遍就会被静默丢掉（同族: usageTotals）。写法与
    // shared/default-state.ts 的 createColumn 对齐——只在 true 时写键，
    // 未停靠的列形状与旧存档保持一致。
    ...(column.docked === true ? { docked: true } : {}),
    ...(column.docked === true && typeof column.dockedOrder === 'number' && Number.isFinite(column.dockedOrder)
      ? { dockedOrder: column.dockedOrder }
      : {}),
    layout: resolveRecoveredColumnLayout(layout, cards, boardOwnedCardIds),
    cards,
  }
}

const normalizePersistedStickyNoteArchive = (raw: unknown): AppState['stickyNoteArchive'] => {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return {}
  }

  const result: AppState['stickyNoteArchive'] = {}
  for (const [workspacePath, entry] of Object.entries(raw as Record<string, unknown>)) {
    if (!workspacePath || !entry || typeof entry !== 'object') {
      continue
    }
    const content = (entry as { content?: unknown }).content
    if (typeof content !== 'string' || !content) {
      continue
    }
    const updatedAt = (entry as { updatedAt?: unknown }).updatedAt
    const rawViewState = (entry as { viewState?: unknown }).viewState
    const viewState =
      rawViewState && typeof rawViewState === 'object' && !Array.isArray(rawViewState)
        ? {
            scrollTop: Math.max(0, Number((rawViewState as { scrollTop?: unknown }).scrollTop) || 0),
            selectionStart: Math.max(
              0,
              Math.round(Number((rawViewState as { selectionStart?: unknown }).selectionStart) || 0),
            ),
            selectionEnd: Math.max(
              0,
              Math.round(Number((rawViewState as { selectionEnd?: unknown }).selectionEnd) || 0),
            ),
          }
        : undefined
    result[workspacePath] = {
      content,
      updatedAt: typeof updatedAt === 'string' ? updatedAt : new Date().toISOString(),
      viewState,
    }
  }

  return result
}

const sanitizeStateResult = (raw: unknown, options?: { writingHistoryFiles?: boolean }): SanitizedStateResult => {
  const defaultState = createDefaultState(getDefaultWorkspacePath())

  if (!isPlausibleRawState(raw)) {
    return {
      state: defaultState,
      didCompactStructuredData: false,
    }
  }

  // Cast directly — Zod safeParse is too slow on large states (>30s for 2MB,
  // OOM for >5MB due to deep-clone amplification).  The data was written by
  // this app, so a structural plausibility check is sufficient.
  const data = raw as AppState

  const safeSettings = normalizePersistedStartupSettings(data.settings)
  const startupModels = new Map<ChatCard['provider'], string>()
  const startupModelFor = (provider: ChatCard['provider']) => {
    const cached = startupModels.get(provider)
    if (cached) return cached
    const model = getNewSessionModel(safeSettings, provider, {
      remembered: safeSettings.lastModel?.provider === provider ? safeSettings.lastModel.model : undefined,
    })
    startupModels.set(provider, model)
    return model
  }
  const safeColumns = (data.columns.length > 0 ? data.columns : defaultState.columns)
    .flatMap((column: unknown, columnIndex: number) => {
      const normalizedColumn = normalizePersistedColumn(column, columnIndex, {
        settings: safeSettings,
        language: safeSettings.language,
        fallbackColumn: defaultState.columns[columnIndex] ?? defaultState.columns[0]!,
      })

      return normalizedColumn ? [normalizedColumn] : []
    })
  const safeSessionHistory = normalizePersistedSessionHistory(data.sessionHistory ?? [])
  const language = safeSettings.language
  let didCompactStructuredData = false

  const state: AppState = {
    ...data,
    version: 1,
    settings: safeSettings,
    ...(data.archivedDocks ? { archivedDocks: Array.isArray(data.archivedDocks)
      ? data.archivedDocks.filter(row => dockArchiveSchema.safeParse(row).success) : [] } : {}),
    stickyNoteArchive: normalizePersistedStickyNoteArchive(data.stickyNoteArchive),
    automationBoards: normalizePersistedAutomationBoardWorkspaces(
      data.automationBoards,
      safeSettings.language,
    ),
    updatedAt: new Date().toISOString(),
    columns: safeColumns.map((column: BoardColumn, columnIndex: number) => ({
      ...(() => {
        const cardEntries: [string, ChatCard][] = []

        for (const [cardId, card] of Object.entries(column.cards) as [string, ChatCard][]) {
          if (card.model === BRAINSTORM_TOOL_MODEL) {
            continue
          }

          const hasRecoverableStream = card.status === 'streaming' && Boolean(card.streamId)
          const status: ChatCard['status'] =
            card.status === 'streaming' ? (hasRecoverableStream ? 'streaming' : 'idle') : card.status
          const rawMessages = normalizePersistedMessages(
            hasRecoverableStream ? trimStreamingMessages(card.messages) : card.messages,
          )
          const compactedMessages = compactPersistedMessages(rawMessages)
          if (compactedMessages.didCompact) {
            didCompactStructuredData = true
          }

          const messages = compactedMessages.messages.length > maxPersistedCardMessages
            ? compactedMessages.messages.slice(-maxPersistedCardMessages)
            : compactedMessages.messages
          const normalizedModel = normalizeStoredModel(card.provider, card.model)
          const configuredModel = getConfiguredModel(safeSettings, card.provider)
          const startupPreferredModel = startupModelFor(card.provider)
          const isLegacyPmCard = normalizedModel === PM_TOOL_MODEL
          const cardWithoutLegacyDream = {
            ...(card as ChatCard & { dream?: unknown }),
          }
          delete cardWithoutLegacyDream.dream
          const migratedModel =
            isLegacyPmCard
              ? configuredModel
              : isUntouchedEmptyChatCard({
                    status,
                    messages,
                    draft: card.draft,
                    sessionId: card.sessionId,
                    streamId: hasRecoverableStream ? card.streamId : undefined,
                    profileId: card.profileId,
                    agentEngine: card.agentEngine,
                  }) &&
                  startupPreferredModel !== normalizedModel &&
                  (normalizedModel === getDefaultModel(card.provider) ||
                    normalizedModel === configuredModel) &&
                  !card.title.trim()
                ? startupPreferredModel
                : normalizedModel

          cardEntries.push([
            cardId,
            {
              ...cardWithoutLegacyDream,
              model: migratedModel,
              reasoningEffort:
                !isLegacyPmCard && migratedModel === normalizedModel
                  ? normalizeReasoningEffort(card.provider, card.reasoningEffort)
                  : getPreferredReasoningEffort(safeSettings, card.provider, migratedModel),
              title: card.title || '',
              draft: card.draft,
              // Image-bearing chats keep their session so restart resumes natively
              // (see normalizePersistedCard above) — no longer dropped here.
              sessionId: card.sessionId,
              sessionModel: card.sessionModel,
              providerSessions: card.providerSessions,
              streamId: hasRecoverableStream ? card.streamId : undefined,
              status,
              pmTaskCardId: '',
              pmOwnerCardId: '',
              messages,
            },
          ])
        }

        const cards: Record<string, ChatCard> = Object.fromEntries(cardEntries)

        const layout = normalizeLayoutNode(column.layout, cards)

        return {
          ...column,
          title: column.title || getWorkspaceTitle(language, columnIndex + 1),
          model: (() => {
            const normalizedColumnModel = normalizeStoredModel(column.provider, column.model)
            const configuredColumnModel = getConfiguredModel(safeSettings, column.provider)
            const startupPreferredColumnModel = startupModelFor(column.provider)

            return (normalizedColumnModel === getDefaultModel(column.provider) ||
              normalizedColumnModel === configuredColumnModel) &&
              startupPreferredColumnModel !== normalizedColumnModel
              ? startupPreferredColumnModel
              : normalizedColumnModel
          })(),
          width: normalizeColumnWidth(column.width),
          layout:
            layout.type === 'pane' && layout.tabs.length === 0 && Object.keys(cards).length > 0
              ? createPane(Object.keys(cards))
              : layout,
          cards,
        }
      })(),
    })),
    sessionHistory: safeSessionHistory.map((entry) => {
      // 首次关闭也必须保留原始工具输出。这里只在写独立正文文件时跳过压缩，
      // 主状态仍由 renderSessionHistoryForRenderer 剥离元数据，恢复传输仍有上限。
      if (options?.writingHistoryFiles && isFullSessionHistoryEntry(entry)) return entry
      const compactedMessages = compactPersistedMessages(normalizePersistedMessages(entry.messages))
      if (compactedMessages.didCompact) {
        didCompactStructuredData = true
      }

      return {
        ...entry,
        // Archived session bodies are the durable source of truth. Unlike live
        // cards, they must never be tail-trimmed before their first sidecar is
        // written, or the discarded prefix cannot be recovered later.
        messages: compactedMessages.messages,
      }
    }),
  }

  return {
    state,
    didCompactStructuredData,
  }
}

const sanitizeState = (raw: unknown): AppState => sanitizeStateResult(raw).state

const normalizeClosedWorkspaceColumn = (column: BoardColumn) => {
  const fallbackState = createDefaultState(column.workspacePath)
  const normalized = sanitizeStateResult({
    ...fallbackState,
    columns: [column],
    sessionHistory: [],
  }).state.columns[0]

  if (!normalized) {
    throw new Error('Closed workspace snapshot does not contain a valid column.')
  }

  return {
    ...normalized,
    cards: Object.fromEntries(
      Object.entries(normalized.cards).map(([cardId, card]) => [
        cardId,
        {
          ...card,
          status: card.status === 'streaming' ? 'idle' : card.status,
          streamId: undefined,
        },
      ]),
    ),
  }
}

const getLegacyClosedWorkspaceEntryIds = (
  entries: SessionHistoryEntry[],
  workspacePath: string,
) => {
  const workspaceKey = normalizeWorkspacePathKey(workspacePath)
  const candidates = entries
    .filter((entry) => normalizeWorkspacePathKey(entry.workspacePath) === workspaceKey)
    .slice()
    .sort((left, right) => right.archivedAt.localeCompare(left.archivedAt))

  const newest = candidates[0]
  if (!newest) {
    return []
  }

  if (newest.workspaceCloseId) {
    return candidates
      .filter((entry) => entry.workspaceCloseId === newest.workspaceCloseId)
      .map((entry) => entry.id)
  }

  const newestTimestamp = Date.parse(newest.archivedAt)
  if (!Number.isFinite(newestTimestamp)) {
    return [newest.id]
  }

  return candidates
    .filter((entry) => {
      const timestamp = Date.parse(entry.archivedAt)
      return Number.isFinite(timestamp) && newestTimestamp - timestamp <= legacyWorkspaceCloseBatchWindowMs
    })
    .map((entry) => entry.id)
}

export const saveClosedWorkspaceSnapshot = async (
  snapshot: ClosedWorkspaceSnapshot,
): Promise<ClosedWorkspaceSnapshot> => {
  const parsed = closedWorkspaceSnapshotSchema.parse(snapshot)
  const normalizedSnapshot = closedWorkspaceSnapshotSchema.parse({
    ...parsed,
    column: normalizeClosedWorkspaceColumn(parsed.column),
  })
  const dataDir = getAppDataDir()
  const sidecarDir = getClosedWorkspaceDirPath(dataDir)
  const filePath = getClosedWorkspaceFilePath(normalizedSnapshot.column.workspacePath, dataDir)

  await mkdir(sidecarDir, { recursive: true })
  await writeSidecarFileDurably(filePath, `${JSON.stringify(normalizedSnapshot, null, 2)}\n`)

  return normalizedSnapshot
}

export const loadClosedWorkspaceSnapshot = async (
  request: ClosedWorkspaceLoadRequest,
): Promise<ClosedWorkspaceLoadResponse> => {
  const parsed = closedWorkspaceLoadRequestSchema.parse(request)
  const dataDir = getAppDataDir()
  const candidates = new Set([
    getClosedWorkspaceFilePath(parsed.workspacePath, dataDir),
    getClosedWorkspaceFilePath(parsed.workspacePath, dataDir, true),
  ])
  for (const filePath of candidates) {
    try {
      const snapshot = closedWorkspaceSnapshotSchema.parse(JSON.parse(await readFile(filePath, 'utf8')))
      if (normalizeWorkspacePathKey(snapshot.column.workspacePath) === normalizeWorkspacePathKey(parsed.workspacePath)) {
        return {
          snapshot: { ...snapshot, column: normalizeClosedWorkspaceColumn(snapshot.column) },
          legacyEntryIds: [],
        }
      }
    } catch {
      // 旧版无快照或快照不可读，继续尝试兼容路径与历史。
    }
  }

  // 症状：旧版没有 closed-workspace sidecar 时，普通“关闭/重开工作区”会
  //   直接走 loadState()，把整个 session-history 目录重新水合进主进程。
  // 根因：2026-08-06 现场已有 8,863 个 sidecar、约 974MB；一次兼容性回退就足以
  //   让 Electron 主进程瞬时暴涨并无日志闪退。
  // 被否决：限制并发或删历史——前者掩盖根因，后者会损害用户数据；这里只读轻量索引。
  const sessionHistory = await loadPersistedSessionHistoryIndex(dataDir)
  return {
    snapshot: null,
    legacyEntryIds: getLegacyClosedWorkspaceEntryIds(sessionHistory, parsed.workspacePath),
  }
}

/** Try to recover from the most recent valid backup file. */
/** `state.backup-<ts>.json` / `state.snapshot-<ts>.json` → epoch ms (0 when unparseable). */
const stateRecoveryCandidateTimestamp = (fileName: string) => {
  const match = /-(\d{4}-\d{2}-\d{2})T(\d{2})-(\d{2})-(\d{2})-(\d{3})Z\.json$/.exec(fileName)
  if (!match) {
    return 0
  }

  const [, date, hours, minutes, seconds, millis] = match
  return Date.parse(`${date}T${hours}:${minutes}:${seconds}.${millis}Z`) || 0
}

// 症状：2026-08-25 掉电把 state.json 写成 4,704,124 字节全 NUL，重启后落回空看板，
// 用户 21 个工作区的看板布局全部消失。
// 根因：恢复候选此前只匹配 state.backup-*，而事故当时唯一完好的数据是同目录下 8 份
// state.snapshot-*（每次保存都写、保留 8 份），它们从未被读取一眼；机器历史上从没
// 触发过 parse 失败，因此 state.backup-* 一份都不存在。
// 不能只把 snapshot 追加进原来的 files.sort().reverse()：两种前缀的字典序会先按前缀
// 分堆，本仓库测试实测会让 2026-08-24 的 backup 胜过 2026-08-25 的 snapshot，
// 恢复出更旧的数据。必须解析文件名里的时间戳后统一排序。
const listStateRecoveryCandidates = async (dataDir: string) =>
  (await readdir(dataDir))
    .filter(
      (fileName) =>
        (fileName.startsWith('state.backup-') || fileName.startsWith(stateSnapshotPrefix)) &&
        fileName.endsWith(stateSnapshotSuffix),
    )
    .map((fileName) => ({ fileName, at: stateRecoveryCandidateTimestamp(fileName) }))
    // 时间戳解析失败的排到末尾，但仍然参与尝试——聊胜于无。
    .sort((a, b) => b.at - a.at || b.fileName.localeCompare(a.fileName))

// 症状：2026-09-29 用户报「每次更新系统提示词都被冲掉」；实测 codex rollout 注入的指令
//   08-24 还是自定义三条、08-27 起变内置默认，同期 autoUrge/路由/推理档位也全回默认。
// 根因：看板候选全救不回时直接 createDefaultState，设置随空看板一起写回盘。提示词在界面上
//   不显眼，别的设置用户手动改回了，唯独它三周后才被发现。
// 为什么只救 settings：看板结构坏了不代表设置坏了，settings 只要是个对象就走启动归一化。
const salvageSettingsFromCandidates = async (dataDir: string): Promise<AppState['settings'] | null> => {
  try {
    for (const { fileName } of await listStateRecoveryCandidates(dataDir)) {
      try {
        const raw = JSON.parse(await readFile(path.join(dataDir, fileName), 'utf8')) as unknown
        if (isRecord(raw) && isRecord(raw.settings)) {
          console.warn(`[state-store] Salvaged settings from ${fileName}`)
          return normalizePersistedStartupSettings(raw.settings)
        }
      } catch {
        // 这个候选读不了，试下一个。
      }
    }
  } catch {
    // 数据目录读不了：没有可救的。
  }
  return null
}

const createDefaultStateWithSalvagedSettings = async (dataDir: string): Promise<AppState> => {
  const settings = await salvageSettingsFromCandidates(dataDir)
  const defaultState = createDefaultState(getDefaultWorkspacePath(), settings?.language)
  return settings ? { ...defaultState, settings } : defaultState
}

const recoverFromBackups = async (dataDir = getAppDataDir()): Promise<AppState | null> => {
  try {
    const candidates = await listStateRecoveryCandidates(dataDir)

    for (const { fileName } of candidates) {
      try {
        const content = await readFile(path.join(dataDir, fileName), 'utf8')
        const raw = JSON.parse(content) as Record<string, unknown>
        const parsed = appStateSchema.safeParse(raw)
        if (parsed.success) {
          console.warn(`[state-store] Recovered state from ${fileName}`)
          markDegradedStartup(dataDir)
          return setCachedState(sanitizeState(raw), dataDir, await getStateDiskStamp(dataDir))
        }

        console.warn(`[state-store] Recovery candidate rejected by schema: ${fileName}`)
      } catch {
        console.warn(`[state-store] Recovery candidate unreadable: ${fileName}`)
      }
    }
  } catch {
    // Cannot read data directory — nothing to recover
  }

  return null
}

// Pre-trim oversized message arrays in-place before Zod validation.
// Zod safeParse deep-clones the entire input; for a 17MB state with thousands
// of messages, this amplifies heap usage ~200x and triggers V8 OOM.  Trimming
// first keeps the Zod input small enough to validate safely.
// The full archived messages stay in sidecar files and are loaded on demand.
const preTrimMaxCardMessages = 300

// 症状：单轮超 300 条的会话重启后开头消失、往上翻到某处就断，且没有"显示更早消息"。
// 根因：2026-10-12 实测，预裁剪只留最后 300 条，而归档只处理超过 500 条的溢出，
//   301-500 之间被砍掉的前缀既没归档又让 messageCount 偏小，界面判成"没缺"。
// 为什么不能直接取消上限：Zod 深拷贝会放大内存 ~200x（见上）；所以保留窗口、但砍之前必先归档。
const archiveThenPreTrim = async (raw: unknown, dataDir: string) => {
  await persistCompactedCardHistories(raw, dataDir, preTrimMaxCardMessages).catch((error) => {
    console.warn('[state-store] Failed to archive pre-trimmed card history:', error)
  })
  preTrimOversizedMessages(raw)
}

const preTrimOversizedMessages = (raw: unknown) => {
  if (!raw || typeof raw !== 'object') return
  const state = raw as Record<string, unknown>

  if (Array.isArray(state.columns)) {
    for (const col of state.columns) {
      if (!col || typeof col !== 'object') continue
      const cards = (col as Record<string, unknown>).cards
      if (!cards || typeof cards !== 'object') continue
      for (const card of Object.values(cards as Record<string, unknown>)) {
        if (!card || typeof card !== 'object') continue
        const c = card as Record<string, unknown>
        if (Array.isArray(c.messages) && c.messages.length > preTrimMaxCardMessages) {
          const previousCount = typeof c.messageCount === 'number' ? c.messageCount : 0
          c.messageCount = Math.max(previousCount, c.messages.length)
          c.messageWindowTrimmed = true
          c.messages = c.messages.slice(-preTrimMaxCardMessages)
        }
      }
    }
  }

  // Do not pre-trim legacy sessionHistory. Its first successful save is the
  // only opportunity to migrate the complete transcript into a sidecar.
}

// ── Public API ────────────────────────────────────────────────────────────────

export const loadState = async (): Promise<AppState> => {
  const dataDir = getAppDataDir()
  startOrphanedTempCleanupOnce(dataDir)
  const cachedStateEntry = getCachedStateEntry(dataDir)
  if (cachedStateEntry) {
    if (cachedStateEntry.diskStamp === null) {
      return cachedStateEntry.state
    }

    const currentDiskStamp = await getStateDiskStamp(dataDir)
    if (
      currentDiskStamp === cachedStateEntry.diskStamp &&
      cachedStateEntry.sessionHistoryMode === 'full'
    ) {
      return cachedStateEntry.state
    }
  }

  try {
    // Try WAL recovery first (crash happened mid-write)
    const walRecovered = await recoverFromWal(dataDir)
    if (walRecovered) {
      return walRecovered
    }

    const file = await readFile(getStateFilePathForDir(dataDir), 'utf8')
    const raw = JSON.parse(file) as Record<string, unknown>

    // Pre-trim oversized message arrays BEFORE Zod validation to prevent OOM.
    // Zod's deep-clone behavior amplifies memory usage ~200x on large arrays.
    await archiveThenPreTrim(raw, dataDir)

    const legacyReset = resetLegacyBoardState(raw)
    if (legacyReset) {
      await backupStateFile(dataDir)
      return setCachedState(legacyReset, dataDir, await getStateDiskStamp(dataDir))
    }

    // sanitizeStateResult does its own safeParse internally — skip the
    // redundant first parse that doubled Zod's memory footprint on large states.
    const sanitized = sanitizeStateResult(raw)

    if (sanitized.state.columns.length > 0 || !Array.isArray((raw as Record<string, unknown>).columns)) {
      if (sanitized.didCompactStructuredData) {
        return (await saveCompactedStateIfDiskUnchanged(sanitized.state, dataDir, file)) ?? loadState()
      }

      return setCachedState(
        {
          ...sanitized.state,
          sessionHistory: await hydratePreviewSessionHistory(sanitized.state.sessionHistory, dataDir),
        },
        dataDir,
        await getStateDiskStamp(dataDir),
      )
    }

    // Schema changed or file has unexpected shape — backup before fallback
    await backupStateFile(dataDir)

    // Lenient recovery: force-cast known top-level keys so columns/messages survive
    // even when a new field was added without a default.
    if (raw && typeof raw === 'object' && Array.isArray(raw.columns)) {
      const patched = { ...raw }
      const retrySanitized = sanitizeStateResult(patched)

      if (retrySanitized.state.columns.length > 0) {
        if (retrySanitized.didCompactStructuredData) {
          return (await saveCompactedStateIfDiskUnchanged(retrySanitized.state, dataDir, file)) ?? loadState()
        }

        return setCachedState(
          {
            ...retrySanitized.state,
            sessionHistory: await hydratePreviewSessionHistory(retrySanitized.state.sessionHistory, dataDir),
          },
          dataDir,
          await getStateDiskStamp(dataDir),
        )
      }
    }

    console.warn('[state-store] Could not recover state from main file. Trying backups...')
    const backupRecovered = await recoverFromBackups(dataDir)
    if (backupRecovered) {
      return backupRecovered
    }

    if (cachedStateEntry) {
      return cachedStateEntry.state
    }

    console.warn('[state-store] No valid recovery candidate found, using defaults.')
    markDegradedStartup(dataDir)
    return setCachedState(sanitizeState(raw), dataDir, await getStateDiskStamp(dataDir))
  } catch {
    // Main file unreadable — try backups and snapshots before falling back to defaults
    const backupRecovered = await recoverFromBackups(dataDir)
    if (backupRecovered) {
      return backupRecovered
    }

    if (cachedStateEntry) {
      return cachedStateEntry.state
    }

    // 到这一步说明 state.json 读不出来、所有 backup/snapshot 候选也全废。既有快照必须
    // 冻结：它们是仅剩的历史，绝不能被接下来的空看板保存挤掉。
    console.warn('[state-store] State file unreadable and no candidate recovered — using defaults.')
    markDegradedStartup(dataDir)
    return setCachedState(await createDefaultStateWithSalvagedSettings(dataDir), dataDir, await getStateDiskStamp(dataDir))
  }
}

const loadRendererStartupState = async (dataDir = getAppDataDir()): Promise<AppState> => {
  const cachedStateEntry = getCachedStateEntry(dataDir)
  if (cachedStateEntry) {
    if (cachedStateEntry.diskStamp === null) {
      return cachedStateEntry.state
    }

    const currentDiskStamp = await getStateDiskStamp(dataDir)
    if (currentDiskStamp === cachedStateEntry.diskStamp) {
      return cachedStateEntry.state
    }
  }

  try {
    const walRecovered = await recoverFromWal(dataDir)
    if (walRecovered) {
      return walRecovered
    }

    const file = await readFile(getStateFilePathForDir(dataDir), 'utf8')
    const raw = JSON.parse(file) as Record<string, unknown>

    await archiveThenPreTrim(raw, dataDir)

    if (Array.isArray(raw.sessionHistory)) {
      raw.sessionHistory = renderSessionHistoryForRenderer(
        normalizePersistedSessionHistory(raw.sessionHistory),
      )
    }

    const legacyReset = resetLegacyBoardState(raw)
    if (legacyReset) {
      return legacyReset
    }

    const sanitized = sanitizeStateResult(raw)

    if (sanitized.state.columns.length > 0 || !Array.isArray((raw as Record<string, unknown>).columns)) {
      return sanitized.state
    }

    if (raw && typeof raw === 'object' && Array.isArray(raw.columns)) {
      const patched = { ...raw }
      const retrySanitized = sanitizeStateResult(patched)

      if (retrySanitized.state.columns.length > 0) {
        return retrySanitized.state
      }
    }

    const backupRecovered = await recoverFromBackups(dataDir)
    if (backupRecovered) {
      return {
        ...backupRecovered,
        sessionHistory: renderSessionHistoryForRenderer(backupRecovered.sessionHistory),
      }
    }

    return sanitizeState(raw)
  } catch {
    const backupRecovered = await recoverFromBackups(dataDir)
    if (backupRecovered) {
      return {
        ...backupRecovered,
        sessionHistory: renderSessionHistoryForRenderer(backupRecovered.sessionHistory),
      }
    }

    return createDefaultStateWithSalvagedSettings(dataDir)
  }
}

// 症状：启动几秒后的模型自动发现（JEV 开启时每轮对话）只要 settings，却走全量 loadState()：
//   整个 session-history 目录并发读进主进程（现场 8,863 个 / 约 974MB，无日志闪退）。
// 根因：2026-11-20 审查。磁盘上的索引恒为 preview，loadState 每次都未命中缓存并全量水合；
//   水合后缓存是 full，下一次保存 mergePersistedSessionHistory 又把每个 sidecar 重写一遍。
// 不能换回 loadState，也别顺手删掉下面这行回收：它此前只挂在 loadState 上，而模型发现和 JEV
//   是生产里仅有的 loadState 调用方（2026-08-11 积压 556.8MB 孤儿 .tmp 的修复靠它们触发）。
export const loadPersistedSettings = async (): Promise<AppState['settings']> => {
  const dataDir = getAppDataDir()
  startOrphanedTempCleanupOnce(dataDir)
  return (await loadRendererStartupState(dataDir)).settings
}

/**
 * Lightweight index read for merge decisions: cached lightweight state first,
 * then the raw state.json history array. Never hydrates session-history
 * sidecars — crash capture must stay cheap even on multi-thousand-entry
 * archives (see loadSessionHistorySidecars memory pitfalls).
 */
const loadPersistedSessionHistoryIndex = async (dataDir = getAppDataDir()): Promise<SessionHistoryEntry[]> => {
  const cachedSessionHistory = getCachedStateEntry(dataDir)?.state.sessionHistory
  if (Array.isArray(cachedSessionHistory) && cachedSessionHistory.length > 0) {
    return cachedSessionHistory
  }

  try {
    // Keep the lightweight fallback WAL-aware without hydrating sidecars. A
    // valid WAL is already a complete state payload; promoting it here keeps
    // crash recovery semantics while avoiding the all-sidecar scan below.
    const walRecovered = await recoverFromWal(dataDir)
    if (walRecovered) {
      return walRecovered.sessionHistory
    }

    const file = await readFile(getStateFilePathForDir(dataDir), 'utf8')
    const raw = JSON.parse(file) as Record<string, unknown>
    return normalizePersistedSessionHistory(raw.sessionHistory)
  } catch {
    return []
  }
}

const capSessionHistoryPerWorkspace = (entries: SessionHistoryEntry[]): SessionHistoryEntry[] => {
  const counts = new Map<string, number>()
  return entries.filter((entry) => {
    const key = normalizeWorkspacePathKey(entry.workspacePath)
    const count = (counts.get(key) ?? 0) + 1
    counts.set(key, count)
    return count <= maxSessionHistoryPerWorkspace
  })
}

/**
 * The renderer crash payload deliberately trims heavy state before crossing
 * IPC, and historically it also sliced the session-history index — persisting
 * that truncated index verbatim permanently dropped older archived sessions
 * from state.json (real data loss on 2026-07-04). Union the incoming index
 * with what is already on disk so a crash save can only add entries, never
 * silently forget them. Incoming entries keep their order (newest first);
 * disk-only entries are appended behind them, then the per-workspace cap is
 * re-applied.
 */
const mergeMissingPersistedHistoryEntries = (
  incoming: SessionHistoryEntry[],
  persisted: SessionHistoryEntry[],
): SessionHistoryEntry[] => {
  const seen = new Set(incoming.map((entry) => entry.id))
  const missing = persisted.filter((entry) => !seen.has(entry.id))
  if (missing.length === 0) {
    return incoming
  }

  return capSessionHistoryPerWorkspace([...incoming, ...missing])
}

const mergePersistedSessionHistory = async (state: AppState, dataDir: string): Promise<AppState> => {
  // Renderer startup intentionally receives lightweight history previews while
  // the full archived transcripts live in session-history sidecar files. Saving
  // that renderer state must not hydrate every sidecar back into the main
  // process: large real profiles can carry tens of megabytes of archives, and a
  // routine send/save would otherwise spike packaged Electron memory and exit.
  //
  // Full entries in the incoming state are still written below by
  // writeSessionHistorySidecars(). Preview entries are merged only against the
  // in-process full cache when available; otherwise they stay lightweight in
  // state.json and continue to resolve through their existing sidecar on demand.
  const cachedStateEntry = getCachedStateEntry(dataDir)
  if (
    !cachedStateEntry ||
    cachedStateEntry.sessionHistoryMode !== 'full' ||
    cachedStateEntry.state.sessionHistory.length === 0 ||
    state.sessionHistory.every(isFullSessionHistoryEntry)
  ) {
    return state
  }

  const cachedEntriesById = new Map(
    cachedStateEntry.state.sessionHistory
      .filter(isFullSessionHistoryEntry)
      .map((entry) => [entry.id, entry] as const),
  )

  if (cachedEntriesById.size === 0) {
    return state
  }

  return {
    ...state,
    sessionHistory: state.sessionHistory.map((entry) => {
      if (isFullSessionHistoryEntry(entry)) {
        return entry
      }

      const cachedEntry = cachedEntriesById.get(entry.id)
      const messageCount = getSessionHistoryMessageCount(entry)
      if (!cachedEntry || getSessionHistoryMessageCount(cachedEntry) < messageCount) {
        return entry
      }

      return {
        ...entry,
        messageCount,
        messagesPreview: undefined,
        archivedDraft: cachedEntry.archivedDraft,
        messages: cachedEntry.messages,
      }
    }),
  }
}

// 2026-12-29：缩短 18k 草稿会连续拒写并复制旧档。仅扣除原卡可编辑的草稿和队列，
// 不能把任意新草稿视作非空，否则空白看板加一个字就会绕开删档保护。
function isComposerShrink(existing: string, next: AppState, size: number) {
  try {
    const old = appStateSchema.parse(JSON.parse(existing))
    if (old.archivedDocks?.length) return false
    // 纯草稿归档重启后只剩零消息预览。缩稿可保留这些索引，但不能借机丢失历史。
    const retained = new Map(next.sessionHistory.map(entry => [entry.id, entry.workspacePath]))
    if (old.sessionHistory.some(entry =>
      !entry.messagesPreview || entry.archivedDraft || getSessionHistoryMessageCount(entry) > 0 ||
      retained.get(entry.id) !== entry.workspacePath
    )) return false
    let changed = false
    for (const column of old.columns) {
      const current = next.columns.find(c => c.id === column.id && c.workspacePath === column.workspacePath)
      if (!current) return false
      for (const card of Object.values(column.cards)) {
        if (card.messages.length || !current.cards[card.id]) return false
        if (card.draft || card.queuedSends.length || card.draftAttachments?.length) {
          changed = true
          card.draft = ''
          card.queuedSends = []
          card.draftAttachments = []
        }
      }
    }
    return changed && JSON.stringify(old, null, 2).length <= size * 2
  } catch {
    return false
  }
}

const saveStateToDataDir = async (
  state: AppState,
  dataDir: string,
  options: { allowEmptyOverwrite?: boolean } = {},
) => {
  await mkdir(dataDir, { recursive: true })
  // 症状：多轮 /compact 后，最早历史会被活动卡片 500 条上限永久裁掉。
  // 根因：2026-07-27 实测保存前仍有完整前缀，但 sanitize 先 slice 再落盘。
  // 不能取消上限，否则巨型隐藏历史会重新进入 state.json/IPC；详见 archive-recall-mcp SPEC。
  await persistCompactedCardHistories(state, dataDir).catch((error) => {
    console.warn('[state-store] Failed to persist compacted card history:', error)
  })
  const sanitizedState = sanitizeStateResult(state, { writingHistoryFiles: true }).state
  // 删除前排队的完整快照也可能迟到。必须在写正文前过滤，否则会重建文件并解除搜索隐藏。
  if (sanitizedState.sessionHistory.length) {
    const hidden = await readHiddenHistoryIds(dataDir)
    sanitizedState.sessionHistory = sanitizedState.sessionHistory.filter(row => !hidden.has(row.id))
  }
  // 旧窗口保存的整份状态可能缺少刚登记的分区。漏项不代表取消归档；
  // 只有显式恢复、重置或快照失效时才移除，不能仅凭活动列 ID 推断恢复成功。
  if (!options.allowEmptyOverwrite) {
    const committed = await readDockRegistrations(dataDir)
    const restoredDockKeys = new Set(state.restoredDockKeys ?? [])
    // This is a renderer intent, not a durable setting. It must be consumed by
    // this save and never become a replayable cleanup command after restart.
    sanitizedState.restoredDockKeys = []
    // 已经完成恢复并清理的快照，不能被迟到的旧状态重新登记并顶掉活动列。
    // 传入登记没有匹配哈希的正文时直接丢弃；否则一份旧 snapshot 会让每次保存都失败。
    const incoming = (await Promise.all((sanitizedState.archivedDocks ?? []).map(async (row) =>
      await readDockArchive(row.key, dataDir).then(() => row, () => null),
    ))).filter((row): row is NonNullable<typeof row> => row !== null)
    sanitizedState.archivedDocks = incoming
    const retained = (await Promise.all(committed.map(async (row) => {
      if (incoming.some(next => next.key === row.key)) return null
      if (restoredDockKeys.has(row.key)) return null
      const archive = await readDockArchive(row.key, dataDir).catch(() => null)
      if (!archive) return null
      return row
    }))).filter((row): row is NonNullable<typeof row> => row !== null)
    if (retained.length) sanitizedState.archivedDocks = [...sanitizedState.archivedDocks ?? [], ...retained]
  }
  const safeState = await mergePersistedSessionHistory(sanitizedState, dataDir)
  await writeSessionHistorySidecars(safeState.sessionHistory, dataDir)
  const lightweightState: AppState = {
    ...safeState,
    sessionHistory: renderSessionHistoryForRenderer(safeState.sessionHistory),
  }
  const content = `${JSON.stringify(lightweightState, null, 2)}\n`

  // 放在空状态保护之前：被拒写的保存也要把自定义提示词记进存档，见 server/prompt-vault.ts。
  await recordPromptVault(dataDir, safeState.settings).catch((error) => {
    console.warn('[state-store] Failed to record prompt vault:', error)
  })

  // Preserve the old state and report refusal to the caller.
  const hasRealContent =
    safeState.columns.some((col) =>
      Object.values(col.cards).some((card) => card.messages.length > 0),
    ) || safeState.sessionHistory.some((entry) => !!entry.archivedDraft || getSessionHistoryMessageCount(entry) > 0) ||
    !!safeState.archivedDocks?.length
  if (!hasRealContent && !options.allowEmptyOverwrite) {
    const existing = await readFile(getStateFilePathForDir(dataDir), 'utf8').catch(error => {
      if (error.code === 'ENOENT') return ''
      throw error
    })
    if (existing.length > content.length * 2 && !isComposerShrink(existing, lightweightState, content.length)) {
      // 计划任务依赖写入回执。拒写若返回成功，重启后同一指令仍会再次派发。
      const fingerprint = createHash('sha256').update(existing).digest('hex')
      if (lastRefusal?.dir !== dataDir || lastRefusal.fingerprint !== fingerprint) {
        if (await backupStateFile(dataDir)) lastRefusal = { dir: dataDir, fingerprint }
      }
      throw new RefusedStateWrite('Refusing to overwrite content-rich state with empty state.')
    }
  }

  await publishIdleArchives(safeState.sessionHistory, dataDir, () =>
    atomicWriteFile(getStateFilePathForDir(dataDir), content, dataDir))
  // 症状：重置同一卡片后再次 /compact，会把旧会话 sidecar 拼进新会话。
  // 根因：cardId 会复用，而累计归档此前从不随显式空会话落盘清理。
  // 不能在空状态保护前删除，否则一次损坏的空保存会先删归档；详见 compacted-history-scroll-recovery SPEC。
  await pruneResetCompactedCardHistories(state, dataDir).catch((error) => {
    console.warn('[state-store] Failed to prune reset compacted card history:', error)
  })
  if (!shouldSkipRoutineStateSnapshot()) {
    await writeStateSnapshot(content, dataDir)
  }
  // 解除必须排在本次快照写完之后：降级启动后的第一次有效保存要先把新快照落盘，才轮到
  // 裁剪恢复正常，否则这一次保存立刻就会删掉崩溃前仅存的旧快照——正是要防的那件事。
  if (hasRealContent) {
    clearDegradedStartup(dataDir)
  }
  lastRefusal = undefined
  return setCachedState(lightweightState, dataDir, await getStateDiskStamp(dataDir))
}

const saveStateToDataDirWithLock = async (state: AppState, dataDir: string) =>
  withWriteLock(() => saveStateToDataDir(state, dataDir))

// 症状：读档压缩回写把渲染端刚存的新状态盖回旧盘面（刚发的消息、草稿、设置改动丢失），缓存也跟着变旧。
// 根因：2026-11-20 审查。回写不拿写锁，写的又是 loadState 开头读到的内容；与加锁保存并发时
//   后落盘的是旧内容，两边还共用 state.wal 和按毫秒命名的 tmp。
// 光加锁不够：排到锁时盘面可能已经被更新的保存换掉，所以拿到锁后要重读比对，变了就不写（返回 null，
//   调用方重新读档）。不直接删掉回写：旧版超大命令输出要靠它瘦身一次。
const saveCompactedStateIfDiskUnchanged = (state: AppState, dataDir: string, loadedContent: string) =>
  withWriteLock(async () => {
    const currentContent = await readFile(getStateFilePathForDir(dataDir), 'utf8').catch(() => null)
    return currentContent === loadedContent ? saveStateToDataDir(state, dataDir) : null
  })

export const saveState = async (state: AppState) => {
  const dataDir = getAppDataDir()
  failedState = null
  const revision = ++stateSaveRevision
  latestImmediateSaveRevision = revision
  try {
    return await saveStateToDataDirWithLock(state, dataDir)
  } catch (error) {
    retainFailedWrite({ state, dataDir, revision }, error, true)
    throw error
  }
}
export const dismissRecentCrashRecovery = async () => dismissRecentCrashRecoveryForDataDir(getAppDataDir())

export const captureRendererCrash = async (
  request: RendererCrashCaptureRequest,
): Promise<RecentCrashRecovery | null> => {
  const dataDir = getAppDataDir()
  const { state, recovery } = archiveOpenChatsForCrashRecovery(
    sanitizeState(request.state),
    request.message,
  )

  if (!recovery) {
    return null
  }

  const previousRevision = stateSaveRevision
  const taggedRecovery = (() => {
    const runtimeKind = getCurrentDesktopRuntimeKind()
    return runtimeKind
      ? {
          ...recovery,
          runtimeKind,
        }
      : recovery
  })()

  await withWriteLock(async () => {
    // 崩溃请求会裁掉旧会话。先占写入顺序再补全索引，避免读盘期间的新编辑先写完又被覆盖。
    state.sessionHistory = mergeMissingPersistedHistoryEntries(
      state.sessionHistory,
      await loadPersistedSessionHistoryIndex(dataDir),
    )
    await saveStateToDataDir(state, dataDir)
    retirePreRecoveryWrites(dataDir, previousRevision)
  })
  await writeFile(
    getRecentCrashRecoveryFilePath(dataDir),
    `${JSON.stringify(taggedRecovery, null, 2)}\n`,
    'utf8',
  )

  return taggedRecovery
}

export const loadStateForRenderer = async (
  canReattach?: (cardId: string, streamId: string) => boolean,
): Promise<AppStateLoadResponse> => {
  const dataDir = getAppDataDir()
  // State recovery must win over dock-repair.  Repair writes state.json; doing it
  // before the recovery prompt can make a newer temp state look stale and hide it.
  const startupBeforeDockRepair = await inspectStartupRecovery(dataDir)
  let state = await loadRendererStartupState(dataDir)
  if (!startupBeforeDockRepair && await recoverRequestedDocks(dataDir)) {
    state = await loadRendererStartupState(dataDir)
  }
  const recentCrash = await readRecentCrashRecovery(dataDir)
  // 2026-12-30: renderer-only recovery kept the backend alive. Treating
  // every streaming card as interrupted started a second Codex writer.
  const attached = new Set<ChatCard>()
  if (canReattach) {
    for (const column of state.columns) {
      for (const card of Object.values(column.cards)) {
        if (card.status === 'streaming' && card.streamId && canReattach(card.id, card.streamId)) attached.add(card)
      }
    }
  }
  const interruptedSessions = recentCrash ? null : inspectInterruptedSessionRecovery(state, attached)
  const recoveredState = renderInterruptedSessionsAsIdle(state, interruptedSessions)
  // 启动快照不拥有上一进程的时钟。旧版 idle 卡也可能残留 running，不能只修 streaming 卡。
  // 保留历史耗时并标中断；新进程的状态推送会另行恢复真实追踪，见 claude-subagent-progress。
  const rendererState = {
    ...recoveredState,
    columns: recoveredState.columns.map((column) => ({
      ...column,
      cards: Object.fromEntries(Object.entries(column.cards).map(([id, card]) => [id, attached.has(card) ? card : {
        ...card, messages: retireUntrackedClaudeAgents(card.messages),
      }])),
    })),
  }

  // Reuse the sanitized startup state, then trim archived session history before
  // sending it to the renderer so packaged startup does not clone extra data.
  const manual = new Set((await readArchiveRegister(dataDir).catch(() => []))
    .filter(row => row.entry.archiveKind === 'manual').map(row => row.entry.id))
  // 2026-12 冷启动复现：删除正文后若最后一次保存中断，旧 state.json 仍有预览。
  // 只按记录 ID 过滤，不能连同一原生会话之后新关闭的记录一起隐藏。
  const hidden = await readHiddenHistoryIds(dataDir)
  const trimmedRendererState = {
    ...rendererState,
    sessionHistory: renderSessionHistoryForRenderer(
      rendererState.sessionHistory.filter(row => !manual.has(row.id) && !hidden.has(row.id)),
    ),
  }

  return {
    state: trimmedRendererState,
    recovery: {
      startup: startupBeforeDockRepair ?? await inspectStartupRecovery(dataDir),
      recentCrash,
      interruptedSessions,
      promptVault: await getPromptVaultOffer(dataDir, state.settings).catch(() => null),
    },
  }
}

const idleBackupDir = (dataDir: string) => path.join(dataDir, 'auto-archive-backups')

// 恢复时工具输出只把有界预览传给界面。2026-12-16 的回归用例里，消息 ID
// 不变但补丁中段已消失；直接清理会删掉唯一原文。只移交有差异的字段，
// 用内容摘要复用原件，不把巨大输出塞回 state.json 或 IPC。
const toolHash = (value: string) => createHash('sha256').update(value).digest('hex')
const toolFile = (dataDir: string, hash: string) => {
  if (!/^[a-f0-9]{64}$/.test(hash)) throw new Error('Invalid tool reference')
  return path.join(dataDir, 'message-payloads', hash + '.json')
}

const toolWrites = new Map<string, Promise<void>>()
const storeOriginalTool = async (dataDir: string, original: string) => {
  const content = JSON.stringify(original)
  const hash = toolHash(content)
  const file = toolFile(dataDir, hash)
  let writing = toolWrites.get(file)
  if (!writing) {
    writing = (async () => {
      await mkdir(path.dirname(file), {recursive:true})
      if (await readFile(file, 'utf8').catch(() => null) !== content) {
        await writeSidecarFileDurably(file, content)
      }
    })().finally(() => toolWrites.delete(file))
    toolWrites.set(file, writing)
  }
  await writing
  return hash
}

const linkOriginalTools = async (
  originals: PersistedChatMessage[], previews: PersistedChatMessage[], dataDir: string,
) => {
  const offset = originals.length - previews.length
  for (const [i, preview] of previews.entries()) {
    const raw = originals[i + offset]?.meta?.structuredData
    if (!raw || raw === preview.meta?.structuredData || preview.meta?.toolOriginalHash) continue
    const toolOriginalHash = await storeOriginalTool(dataDir, raw)
    previews[i] = { ...preview, meta: { ...preview.meta, toolOriginalHash } }
  }
}

const withOriginalTools = async (messages: PersistedChatMessage[], dataDir: string) => {
  if (!messages.some(m => m.meta?.toolOriginalHash)) return messages
  const full = messages.slice()
  for (const [i, message] of messages.entries()) {
    if (!message.meta?.toolOriginalHash) continue
    const {toolOriginalHash, ...meta} = message.meta
    const raw = await readFile(toolFile(dataDir, toolOriginalHash), 'utf8')
    if (toolHash(raw) !== toolOriginalHash) throw new Error('Damaged tool original')
    const structuredData: unknown = JSON.parse(raw)
    if (typeof structuredData !== 'string') throw new Error('Invalid tool original')
    full[i] = { ...message, meta: { ...meta, structuredData } }
  }
  return full
}

export const readArchivedToolText = async (message: PersistedChatMessage, dataDir: string) =>
  (await withOriginalTools([message], dataDir))[0]?.meta?.structuredData ?? ''

const verifyRestoredMessages = async (
  originals: PersistedChatMessage[], restored: PersistedChatMessage[], dataDir: string,
) => {
  const source = await withOriginalTools(originals, dataDir)
  const saved = await withOriginalTools(restored.slice(0, originals.length), dataDir)
  const settled = retireUntrackedClaudeAgents(source)
  for (const [i, original] of source.entries()) {
    const message = saved[i]
    if (!message || original.id !== message.id || original.role !== message.role ||
        original.content !== message.content || original.createdAt !== message.createdAt ||
        (original.meta?.structuredData !== message.meta?.structuredData &&
         settled[i]?.meta?.structuredData !== message.meta?.structuredData)) {
      throw new Error('Incomplete message restore')
    }
  }
}

export const archiveHistoryEntry = (entryId: string, dataDir = getAppDataDir()) =>
  withWriteLock(async () => {
    if (typeof entryId !== 'string' || !entryId || entryId.startsWith('idle-')) throw new Error('Invalid archive ID')
    const source = await findSessionHistorySidecar(entryId, dataDir)
    if (!source || !isFullSessionHistoryEntry(source.entry)) throw new Error('Incomplete session')
    await registerArchive(source.entry, dataDir, path.basename(source.filePath))
  })

// 与前端工作区匹配规则一致，不修改旧版关闭工作区文件的哈希规则。
const restoreWorkspaceKey = (value: string) => normalizeWorkspacePathKey(value).replace(/\/+$/, '')

// 恢复不是“点开”就算成功。必须有写盘成功且仍对应当前磁盘的状态，且新卡已接住原消息。
export const finishArchiveRestore = (receipt: ArchiveRestoreReceipt, dataDir = getAppDataDir()) =>
  withWriteLock(async () => {
    const request = archiveRestoreReceiptSchema.parse(receipt)
    const cached = getCachedStateEntry(dataDir)
    if (!cached?.diskStamp || cached.diskStamp !== await getStateDiskStamp(dataDir)) throw new Error('Restore not persisted')
    const state = cached.state
    if (request.kind === 'dock') {
      if (state.archivedDocks?.some(row => row.key === request.key)) throw new Error('Workspace still archived')
      const source = await readDockArchive(request.key, dataDir)
      const live = state.columns.find(c => c.id === source.id &&
        restoreWorkspaceKey(c.workspacePath) === restoreWorkspaceKey(source.workspacePath))
      if (!live) throw new Error('Missing workspace')
      for (const card of Object.values(source.cards)) {
        const saved = live.cards[card.id]
        const tail = card.messages.slice(-maxPersistedCardMessages)
        if (!saved || saved.draft !== card.draft ||
            saved.draftAttachments.length !== card.draftAttachments.length ||
            card.draftAttachments.some((a, i) => a.id !== saved.draftAttachments[i]?.id)) throw new Error('Incomplete workspace restore')
        await verifyRestoredMessages(tail, saved.messages, dataDir)
        if (card.messages.length > tail.length) {
          // 常规保存允许压缩历史写入失败；清理唯一的分区快照前必须确认长会话前缀也在。
          const snapshot = await loadCompactedCardHistorySnapshot(dataDir, card.repeatLoopBatch?.historyKey ?? card.id)
          const prefix = card.messages.slice(0, -tail.length)
          const byId = new Map(snapshot?.messages.map(m => [m.id, m]))
          await verifyRestoredMessages(prefix, prefix.flatMap(m => byId.get(m.id) ?? []), dataDir)
        }
      }
      await rm(path.join(dataDir, 'docked-archives', request.key + '.idx'), {force:true})
      await rm(path.join(dataDir, 'docked-archives', request.key + '.json'), {force:true})
      return
    }
    const { entryId, cardId } = request
    if (!entryId.startsWith('idle-') && !(await readArchiveRegister(dataDir)).some(r => r.entry.id === entryId)) {
      throw new Error('Not an archive')
    }
    const source = await readSessionHistorySidecarEntry(entryId, dataDir)
    const column = state.columns.find(c => c.cards[cardId])
    const card = column?.cards[cardId]
    if (!source || source.id !== entryId || !isFullSessionHistoryEntry(source) || !card ||
        state.sessionHistory.some(row => row.id === entryId) || !column ||
        restoreWorkspaceKey(column.workspacePath) !== restoreWorkspaceKey(source.workspacePath) ||
        (source.repeatLoopBatch && card.repeatLoopBatch?.historyKey !== cardId) ||
        source.provider !== card.provider || source.sessionId !== card.sessionId) throw new Error('Unverified restore')
    const expected = restoredHistoryDraft(source)
    if (expected.draft !== card.draft || expected.draftAttachments.length !== card.draftAttachments.length ||
        expected.draftAttachments.some((a, i) => a.id !== card.draftAttachments[i]?.id)) {
      throw new Error('Incomplete draft restore')
    }
    const tail = source.messages.slice(-maxPersistedCardMessages)
    await verifyRestoredMessages(tail, card.messages, dataDir)
    if (source.messages.length > tail.length) {
      const full = { ...card, messages: source.messages }
      await persistCompactedCardHistories({columns:[{cards:{[cardId]:full}}]}, dataDir)
      const prefix = await loadCompactedCardHistorySnapshot(dataDir, cardId)
      await verifyRestoredMessages(source.messages.slice(0,-tail.length), prefix?.messages ?? [], dataDir)
    }
    await deleteHistoryUnderLock({ entryId, provider:source.provider, sessionId:source.sessionId },dataDir)
  })

const dockHash = (text: string) => createHash('sha256').update(text).digest('hex')

export const readDockArchive = async (key: string, dataDir: string): Promise<BoardColumn> => {
  dockArchiveSchema.shape.key.parse(key)
  const text = await readFile(path.join(dataDir, 'docked-archives', key + '.json'), 'utf8')
  if (dockHash(text) !== key) throw new Error('Invalid dock archive checksum')
  return JSON.parse(text)
}

// 工具只在显式检索时读取已落盘的分区登记，不调用可能触发恢复或回写的启动流程。
export const readDockRegistrations = async (dataDir: string) => {
  const cached = getCachedStateEntry(dataDir)
  if (cached?.diskStamp && cached.diskStamp === await getStateDiskStamp(dataDir)) return cached.state.archivedDocks ?? []
  try {
    const raw = JSON.parse(await readFile(getStateFilePathForDir(dataDir), 'utf8')) as AppState
    return Array.isArray(raw.archivedDocks)
      ? raw.archivedDocks.filter(row => dockArchiveSchema.safeParse(row).success) : []
  } catch {
    return []
  }
}

export const loadDockArchive = async (key: string, dataDir = getAppDataDir()) => {
  const column = await readDockArchive(key, dataDir)
  for (const card of Object.values(column.cards)) {
    const previews = compactPersistedMessages(card.messages)
    if (!previews.didCompact) continue
    await linkOriginalTools(card.messages, previews.messages, dataDir)
    card.messages = previews.messages
  }
  return column
}

const validateDockColumn = (column: BoardColumn) => {
  // 一个分区可能有数百张卡片，逐卡校验而不整体深拷贝。保留原 ID 和压缩历史引用。
  boardColumnSchema.omit({ cards: true }).parse(column)
  if (!column.docked || !column.workspacePath.trim()) throw new Error('Not a docked workspace')
  let lastUsedAt = 0
  for (const [id, card] of Object.entries(column.cards)) {
    if (id !== card.id || card.status !== 'idle' || card.streamId) throw new Error('Invalid or busy card')
    chatCardSchema.parse(card)
    lastUsedAt = card.messages.reduce((time, m) => Math.max(time, Date.parse(m.createdAt) || 0),
      Math.max(lastUsedAt, card.lastViewedAt ?? 0))
  }
  return lastUsedAt
}

// 旧档正文可能仍在，但备份先于确认写入，扫目录会公开取消或失败的归档。
// 仅消费用户指定的键；拿写锁后重读主状态，不用启动预览回写，避免丢掉并发修改或完整历史。
const recoverRequestedDocks = async (dataDir: string) => {
  const folder = path.join(dataDir, 'docked-archives')
  const request = path.join(folder, 'recover.json')
  if (!await stat(request).catch(() => null)) return false
  return withWriteLock(async () => {
    const keys = dockArchiveSchema.shape.key.array().parse(JSON.parse(await readFile(request, 'utf8')))
    const file = getStateFilePathForDir(dataDir)
    const original = await readFile(file, 'utf8')
    const raw: unknown = JSON.parse(original)
    if (!isPlausibleRawState(raw) || await stat(getWalFilePath(dataDir)).catch(() => null)) return false
    const rows = dockArchiveSchema.array().parse(raw.archivedDocks ?? [])
    const columns = new Set([...raw.columns.map(c => c.id), ...rows.map(row => row.columnId)])
    const cards = new Set(raw.columns.flatMap(c => Object.keys(c.cards)))
    const known = new Set(rows.map(row => row.key))
    // 两个旧快照可能来自同一列的不同时间点。先把已登记快照里的卡片 ID
    // 纳入冲突集，避免恢复后才在 reducer 里静默拒绝第二份。
    for (const row of rows) {
      try {
        for (const id of Object.keys((await readDockArchive(row.key, dataDir)).cards)) cards.add(id)
      } catch (error) {
        console.warn('[state-store] Could not inspect an existing dock archive:', row.key, error)
      }
    }
    const retryKeys: string[] = []
    for (const key of new Set(keys)) {
      if (known.has(key)) continue
      try {
        const column = await readDockArchive(key, dataDir)
        const lastUsedAt = validateDockColumn(column)
        const ids = Object.keys(column.cards)
        if (columns.has(column.id) || ids.some(id => cards.has(id))) continue
        const info = await stat(path.join(folder, key + '.json'))
        rows.push(dockArchiveSchema.parse({ key, columnId: column.id, workspacePath: column.workspacePath,
          cardCount: ids.length, lastUsedAt, archivedAt: info.mtime.toISOString(),
          position: column.dockedOrder ?? raw.columns.length }))
        columns.add(column.id)
        for (const id of ids) cards.add(id)
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code
        // ENOENT is terminal: restore cleanup deliberately removes the snapshot, so keeping
        // its stale request would retry forever. Permission/lock errors can clear later.
        if (code === 'EACCES' || code === 'EBUSY' || code === 'EPERM') {
          retryKeys.push(key)
          console.warn('[state-store] Will retry unavailable requested dock archive:', key, error)
        } else {
          console.warn('[state-store] Skipping invalid requested dock archive:', key, error)
        }
      }
    }
    if (rows.length > (raw.archivedDocks?.length ?? 0)) {
      const content = JSON.stringify({ ...raw, archivedDocks: rows }, null, 2) + '\n'
      await writeSidecarFileDurably(path.join(folder, 'before-recovery.bak'), original)
      if (await readFile(file, 'utf8') !== original) throw new Error('State changed during dock recovery')
      await atomicWriteFile(file, content, dataDir)
    }
    if (retryKeys.length > 0) {
      await writeSidecarFileDurably(request, JSON.stringify(retryKeys))
    } else {
      await unlink(request)
    }
    return true
  }).catch(error => {
    console.warn('[state-store] Could not complete requested dock recovery:', error)
    return false
  })
}

export const saveDockArchive = async (column: BoardColumn, dataDir = getAppDataDir()) =>
  withWriteLock(async () => {
    const lastUsedAt = validateDockColumn(column)
    const text = JSON.stringify(column)
    const key = dockHash(text)
    const folder = path.join(dataDir, 'docked-archives')
    const file = path.join(folder, key + '.json')
    await mkdir(folder, { recursive: true })
    await writeSidecarFileDurably(file, text)
    if (dockHash(await readFile(file, 'utf8')) !== key) throw new Error('Dock backup verification failed')
    // 索引不含正文。压缩卡另有历史前缀，不能仅凭尾部指纹排除它。
    const index = Object.values(column.cards).map(card => ({
      id: card.id,
      signature: card.messageWindowTrimmed || (card.messageCount ?? 0) > card.messages.length
        ? undefined : buildContentIndex([{content:card.title}, ...card.messages]),
    }))
    await writeSidecarFileDurably(path.join(folder, key + '.idx'), JSON.stringify(index))
    return dockArchiveSchema.parse({ key, columnId: column.id, workspacePath: column.workspacePath,
      cardCount: Object.keys(column.cards).length, lastUsedAt, archivedAt: new Date().toISOString(), position: 0 })
  })

// 备份期间可能切换标签或输入草稿。只有主状态实际接纳的记录才能出现在历史和 AI 检索中。
// 仅跟踪本进程准备的 ID，绝不从备份目录重建已删除的归档。
const pendingIdleBackups = new Set<string>()
export const publishIdleArchives = async (
  entries: SessionHistoryEntry[],
  dataDir: string,
  commit?: () => Promise<void>,
) => {
  const added: string[] = []
  try {
    // 登记失败时不能让 state.json 先丢掉活动卡。主状态提交失败也只撤销本批新文件，保留备份。
    if (pendingIdleBackups.size) for (const {id} of entries) {
      if (!/^idle-[a-zA-Z0-9-]+$/.test(id) || !pendingIdleBackups.has(path.join(dataDir,id))) continue
      const content = await readFile(path.join(idleBackupDir(dataDir), id + '.json'), 'utf8')
      const entry: SessionHistoryEntry = JSON.parse(content)
      if (!entry || entry.id !== id || !isFullSessionHistoryEntry(entry)) throw new Error('Incomplete idle archive')
      await readArchiveRegister(dataDir)
      await writeSessionHistorySidecars([entry], dataDir)
      added.push(id)
      await registerArchive(entry, dataDir, encodeSessionHistoryFileName(id))
    }
    await commit?.()
    for (const id of added) pendingIdleBackups.delete(path.join(dataDir,id))
  } catch (error) {
    for (const id of added) {
      await rm(getSessionHistoryEntryFilePath(id, dataDir), { force: true })
      await unregisterArchive(id, dataDir)
    }
    throw error
  } finally {
    if (added.length) invalidateSessionHistoryCatalogCache(dataDir)
  }
}

// 直接连续 closeTab 会让同项目第 51 条在首次写盘前就被挤出索引。
// 先逐条写独立备份和正式正文，成功后才允许 renderer 收起标签。
export const prepareIdleArchive = async (request: IdleArchiveRequest, dataDir = getAppDataDir()) =>
  withWriteLock(async () => {
    const { card, workspacePath, language } = idleArchiveRequestSchema.parse(request)
    if (card.status !== 'idle' || card.tabPinned || card.streamId || !card.messages.length) return null
    const count = card.messageCount ?? card.messages.length
    if (count > card.messages.length || card.messageWindowTrimmed) {
      const archived = await loadCompactedCardHistorySnapshot(dataDir, card.repeatLoopBatch?.historyKey ?? card.id)
      if (!archived) return null
      const liveIds = new Set(card.messages.map(m => m.id))
      const overlap = archived.messages.findIndex(m => liveIds.has(m.id))
      const prefix = overlap < 0 ? archived.messages : archived.messages.slice(0, overlap)
      // 续聊会增加尾部长度，但读档时的 messageCount 不随追加变化。
      // 只有明确标记被截断的卡片才允许超出旧计数，缺少前缀仍拒绝。
      if (overlap < 0 && !card.messageWindowTrimmed && prefix.length + card.messages.length !== count) return null
      card.messages = [...prefix, ...card.messages]
      if (card.messages.length < count) return null
    }
    const entry = createSessionHistoryEntry(card, workspacePath, undefined, undefined, language)
    if (!entry) return null
    entry.messages = await withOriginalTools(entry.messages, dataDir)
    entry.id = 'idle-' + entry.id
    delete entry.compactedFromCardId
    entry.lastUsedAt = card.messages.reduce((latest, m) => Math.max(latest, Date.parse(m.createdAt)), card.lastViewedAt ?? 0)
    if (!Number.isFinite(entry.lastUsedAt)) return null
    if (card.draft || card.draftAttachments.length) {
      entry.archivedDraft = { prompt: card.draft, attachments: card.draftAttachments }
    }
    const content = JSON.stringify(entry, null, 2) + '\n'
    if (Buffer.byteLength(content) > historyCatalogMaxFileBytes) return null
    await mkdir(idleBackupDir(dataDir), { recursive: true })
    await writeSidecarFileDurably(path.join(idleBackupDir(dataDir), entry.id + '.json'), content)
    pendingIdleBackups.add(path.join(dataDir, entry.id))
    return renderSessionHistoryForRenderer([entry])[0]!
  })

export const loadSessionHistoryEntry = async (request: InternalSessionHistoryLoadRequest) => {
  const dataDir = getAppDataDir()
  const sidecarEntry = await readSessionHistorySidecarEntry(request.entryId, dataDir)
  // 最后一条删掉后内存索引为空，旧盘面可能还留着它的预览。禁止用预览恢复已删记录。
  if (!sidecarEntry && (await readHiddenHistoryIds(dataDir)).has(request.entryId)) {
    throw new Error(`Session history entry not found: ${request.entryId}`)
  }
  // A missing sidecar is a legacy/corruption case, not permission to read all
  // archived transcripts. The state index still carries the entry metadata and
  // preview; returning that bounded fallback keeps recovery usable without
  // repeating the 974MB sidecar fan-out described above.
  let entry = sidecarEntry ?? (await loadPersistedSessionHistoryIndex(dataDir)).find((item) => item.id === request.entryId)
  if (!sidecarEntry && entry && /^idle-[a-zA-Z0-9-]+$/.test(request.entryId)) {
    const content = await readFile(path.join(idleBackupDir(dataDir), request.entryId + '.json'), 'utf8')
    const backup = normalizePersistedSessionHistoryEntry(JSON.parse(content))
    if (backup?.id !== request.entryId || !isFullSessionHistoryEntry(backup)) throw new Error('Incomplete idle archive')
    entry = backup
  }

  if (!entry) {
    throw new Error(`Session history entry not found: ${request.entryId}`)
  }

  // Cap the restore payload like live cards before it crosses the IPC bridge —
  // the on-disk sidecar keeps the full archive, but shipping a legacy oversized
  // transcript to the renderer can freeze or OOM the app on open.
  const compacted = compactSessionHistoryEntryForTransfer(entry)
  if (request.restoreCardId) {
    // 单独恢复到新标签后，不能继续向原循环那一轮的压缩历史写入。
    if (entry.repeatLoopBatch) {
      compacted.repeatLoopBatch = { ...entry.repeatLoopBatch, historyKey: request.restoreCardId }
    }
    await linkOriginalTools(entry.messages, compacted.messages, dataDir)
  }
  if (request.restoreCardId && entry.messages.length > compacted.messages.length && isFullSessionHistoryEntry(entry)) {
    // 首次挂载会立即请求旧消息，因此要在返回尾部之前完成长历史移交；此时绝不清理原件。
    const cardId = request.restoreCardId
    if (getCachedStateEntry(dataDir)?.state.columns.some(c => c.cards[cardId]) ||
        await loadCompactedCardHistorySnapshot(dataDir, cardId)) throw new Error('Restore card already exists')
    const transferred = { ...entry, repeatLoopBatch: compacted.repeatLoopBatch }
    await persistCompactedCardHistories({ columns: [{ cards: { [cardId]: transferred } }] }, dataDir)
  }
  // Never shift the live tail to an old hit: that would drop the newest turns on the next save.
  const focus = request.hit && entry.messages.length > compacted.messages.length
    ? resolveSessionHistoryHit(entry.messages, request.hit)
    : undefined
  return internalSessionHistoryLoadResponseSchema.parse({
    entry: compacted,
    ...(focus && !compacted.messages.some(message => message.id === focus.id)
      ? { focusMessage: compactSessionHistoryMessagesForTransfer([focus])[0] }
      : {}),
  })
}

// 症状：用户删掉一条历史会话后磁盘不释放，重启后它还可能从 catalog 索引里回到列表。
// 根因：一条归档的可见性由三份数据共同决定——state.json 轻量索引、session-history sidecar 正文、
//   catalog 索引与分段摘要（2026-08-06 现场 8,863 个 sidecar 约 974MB）。只改 renderer 索引等于只藏不删。
// 为什么不重写 catalog.json：隐藏名单是既有的幂等机制（恢复会话时已在用），重写整表要么全量扫描
//   974MB 目录，要么和维护切片抢同一份文件；维护切片本来就会在后续轮次收敛掉失效条目。
export const deleteSessionHistoryEntry = async (
  request: InternalSessionHistoryDeleteRequest,
  dataDir = getAppDataDir(),
) => withWriteLock(() => deleteHistoryUnderLock(request, dataDir))

const deleteHistoryUnderLock = async (
  request: InternalSessionHistoryDeleteRequest,
  dataDir: string,
) => {
  const parsed = internalSessionHistoryDeleteRequestSchema.parse(request)
  const ownedFiles: string[] = []
  // 旧版裸 ID 可能与另一条记录的编码文件名重合。只清理可确认归属的文件。
  for (const filePath of sessionHistorySidecarCandidates(parsed.entryId, dataDir)) {
    const content = await readFile(filePath, 'utf8').catch(error => {
      if (error.code !== 'ENOENT') throw error
      return null
    })
    if (content !== null && parseOwnedSessionHistorySidecar(content, parsed.entryId)) ownedFiles.push(filePath)
  }

  // 先持久化删除标记。写入失败时正文仍可打开，后续清理失败也不能恢复旧预览。
  await hideInternalSessionHistoryEntries({
    entryId: parsed.entryId,
    provider: parsed.provider,
    sessionId: parsed.sessionId,
    dataDir,
  })
  invalidateSessionHistoryCatalogCache(dataDir)
  for (const filePath of ownedFiles) await rm(filePath, { force: true })
  if (/^idle-[a-zA-Z0-9-]+$/.test(parsed.entryId)) {
    await rm(path.join(idleBackupDir(dataDir), parsed.entryId + '.json'), {force:true})
  }
  await unregisterArchive(parsed.entryId, dataDir)

  // 缓存里留着已删条目，会让崩溃保存路径 (mergeMissingPersistedHistoryEntries) 把它
  // 并回 state.json 索引，变成一条打得开菜单却读不到正文的坏历史。
  const cached = getCachedStateEntry(dataDir)
  if (cached?.state.sessionHistory.some((entry) => entry.id === parsed.entryId)) {
    setCachedState(
      {
        ...cached.state,
        sessionHistory: cached.state.sessionHistory.filter((entry) => entry.id !== parsed.entryId),
      },
      dataDir,
      cached.diskStamp,
    )
  }
}

export const resolveStateRecoveryOption = async (optionId: string): Promise<AppStateLoadResponse> => {
  const dataDir = getAppDataDir()
  const previousRevision = stateSaveRevision
  await withWriteLock(async () => {
    const prompt = await inspectStartupRecovery(dataDir)
    if (!prompt) return

    const selectedOption = prompt.options.find(option => option.id === optionId)
    if (!selectedOption) {
      throw new Error(`Unknown state recovery option: ${optionId}`)
    }
    if (selectedOption.source !== 'current-state') {
      const selectedState = await readValidatedStateFile(resolveRecoveryOptionFilePath(dataDir, selectedOption))
      if (!selectedState) {
        throw new Error(`The selected recovery file is no longer valid: ${selectedOption.fileName}`)
      }
      await saveStateToDataDir(selectedState, dataDir)
    }

    retirePreRecoveryWrites(dataDir, previousRevision)
    await cleanupStartupRecoveryArtifacts(prompt, dataDir)
  })
  return loadStateForRenderer()
}

// ── Queue with async mutex and dynamic circuit breaker ───────────────────────

type PendingStateWrite = { state: AppState; dataDir: string; revision: number }
type PendingStateDrainOptions = {
  force?: boolean
}
type ScheduledStateDrain = {
  dueAtMs: number
  timer: ReturnType<typeof setTimeout>
  promise: Promise<void>
  resolve: () => void
  reject: (error: unknown) => void
}

const stateSaveCircuitRequestWindowMs = 10_000
const maxStateSaveRequestsPerWindow = 24
const stateSaveCircuitCooldownMs = 10_000
const slowStateSaveDurationMs = 1_500
const maxConsecutiveSlowStateSaves = 2
const maxPendingStateReplacements = 10
const circuitStateSaveSnapshotMinIntervalMs = 60_000

let pendingState: PendingStateWrite | null = null
// 写失败后不能马上塞回 pending，否则持续故障会让 finally 无限重启写入。
// 仅延时补写一次，仍失败则保留到退出刷新或下一份更新。
let failedState: PendingStateWrite | null = null
let retryTimer: ReturnType<typeof setTimeout> | undefined
class RefusedStateWrite extends Error {}
let lastRefusal: { dir: string; fingerprint: string } | undefined

// 2026-12-29：恢复刚选好的档案被两秒前失败的旧稿覆盖。仅停定时器挡不住已转入队列的补写。
// 在写锁内、恢复成功后处理两种状态，保留恢复期间后来提交的编辑和其他目录的写入。
function retirePreRecoveryWrites(dataDir: string, previousRevision: number) {
  if (failedState?.dataDir === dataDir && failedState.revision <= previousRevision) {
    clearTimeout(retryTimer)
    failedState = null
  }
  if (pendingState?.dataDir === dataDir && pendingState.revision <= previousRevision) {
    pendingState = null
    pendingStateReplacementCount = 0
  }
}

function retainFailedWrite(write: PendingStateWrite, error: unknown, retry: boolean) {
  if (write.revision !== stateSaveRevision || error instanceof RefusedStateWrite) return
  failedState = write
  if (!retry) return
  clearTimeout(retryTimer)
  retryTimer = setTimeout(() => {
    if (failedState === write && write.dataDir === getAppDataDir()) {
      void waitForPendingStateWrites().catch(() => undefined)
    }
  }, 2000)
  retryTimer.unref()
}

let latestQueuedStateWrite: Promise<void> = Promise.resolve()
let activePendingStateDrain: Promise<void> | null = null
let scheduledStateDrain: ScheduledStateDrain | null = null
let stateSaveCircuitOpenUntilMs = 0
let stateSaveRequestTimes: number[] = []
let lastStateSaveRequestAtMs = 0
let consecutiveSlowStateSaves = 0
let pendingStateReplacementCount = 0
let lastCircuitStateSaveSnapshotAtMs = 0
let stateSaveRevision = 0
let latestImmediateSaveRevision = 0

const getStateSaveCircuitDelayMs = (now = Date.now()) =>
  Math.max(0, stateSaveCircuitOpenUntilMs - now)

const shouldSkipRoutineStateSnapshot = (now = Date.now()) => {
  if (getStateSaveCircuitDelayMs(now) <= 0) {
    return false
  }

  if (
    lastCircuitStateSaveSnapshotAtMs > 0 &&
    now - lastCircuitStateSaveSnapshotAtMs < circuitStateSaveSnapshotMinIntervalMs
  ) {
    return true
  }

  lastCircuitStateSaveSnapshotAtMs = now
  return false
}

const openStateSaveCircuit = (reason: string, now = Date.now()) => {
  const openUntilMs = now + stateSaveCircuitCooldownMs
  const wasClosed = getStateSaveCircuitDelayMs(now) === 0
  stateSaveCircuitOpenUntilMs = Math.max(stateSaveCircuitOpenUntilMs, openUntilMs)

  if (wasClosed) {
    console.warn('[state-store] State save circuit opened.', {
      reason,
      cooldownMs: stateSaveCircuitCooldownMs,
    })
  }
}

const recordStateSaveRequest = () => {
  const now = Date.now()
  if (now < lastStateSaveRequestAtMs) {
    stateSaveRequestTimes = []
  }
  lastStateSaveRequestAtMs = now

  stateSaveRequestTimes = stateSaveRequestTimes.filter(
    (requestedAt) => requestedAt <= now && now - requestedAt <= stateSaveCircuitRequestWindowMs,
  )
  stateSaveRequestTimes.push(now)

  if (stateSaveRequestTimes.length > maxStateSaveRequestsPerWindow) {
    openStateSaveCircuit('too-many-save-requests', now)
  }
}

const recordPendingStateReplacement = () => {
  pendingStateReplacementCount += 1

  if (pendingStateReplacementCount > maxPendingStateReplacements) {
    openStateSaveCircuit('pending-state-replaced-too-often')
  }
}

const recordStateSaveFinished = (durationMs: number) => {
  if (durationMs >= slowStateSaveDurationMs) {
    consecutiveSlowStateSaves += 1
    if (consecutiveSlowStateSaves >= maxConsecutiveSlowStateSaves) {
      openStateSaveCircuit('state-save-too-slow')
    }
    return
  }

  consecutiveSlowStateSaves = 0
}

const clearScheduledStateDrain = () => {
  if (!scheduledStateDrain) {
    return null
  }

  const scheduled = scheduledStateDrain
  clearTimeout(scheduled.timer)
  scheduledStateDrain = null
  return scheduled
}

const startPendingStateDrain = (options: PendingStateDrainOptions = {}): Promise<void> => {
  if (activePendingStateDrain) {
    return activePendingStateDrain
  }

  const drain = drainPendingStateWrites(options)
  activePendingStateDrain = drain
  latestQueuedStateWrite = drain.catch(() => undefined)
  void drain.finally(() => {
    if (activePendingStateDrain === drain) {
      activePendingStateDrain = null
    }

    if (pendingState && !options.force) {
      schedulePendingStateDrain()
    }
  }).catch(() => undefined)

  return drain
}

const runScheduledStateDrain = (scheduled: ScheduledStateDrain) => {
  if (scheduledStateDrain !== scheduled) {
    return
  }

  scheduledStateDrain = null
  void startPendingStateDrain()
    .then(scheduled.resolve, scheduled.reject)
}

const scheduleDelayedStateDrain = (delayMs: number) => {
  const dueAtMs = Date.now() + delayMs

  if (!scheduledStateDrain) {
    let resolveScheduled!: () => void
    let rejectScheduled!: (error: unknown) => void
    const promise = new Promise<void>((resolve, reject) => {
      resolveScheduled = resolve
      rejectScheduled = reject
    })
    const scheduled: ScheduledStateDrain = {
      dueAtMs,
      timer: setTimeout(() => runScheduledStateDrain(scheduled), delayMs),
      promise,
      resolve: resolveScheduled,
      reject: rejectScheduled,
    }

    scheduledStateDrain = scheduled
    latestQueuedStateWrite = promise.catch(() => undefined)
    return promise
  }

  if (dueAtMs > scheduledStateDrain.dueAtMs + 10) {
    const scheduled = scheduledStateDrain
    clearTimeout(scheduled.timer)
    scheduled.dueAtMs = dueAtMs
    scheduled.timer = setTimeout(() => runScheduledStateDrain(scheduled), delayMs)
  }

  latestQueuedStateWrite = scheduledStateDrain.promise.catch(() => undefined)
  return scheduledStateDrain.promise
}

const schedulePendingStateDrain = (options: PendingStateDrainOptions = {}) => {
  if (!pendingState) {
    return latestQueuedStateWrite
  }

  if (!options.force) {
    const delayMs = getStateSaveCircuitDelayMs()
    if (delayMs > 0) {
      return scheduleDelayedStateDrain(delayMs)
    }
  }

  return startPendingStateDrain(options)
}

const waitForQueuedStateWrite = async () => {
  while (true) {
    const scheduled = scheduledStateDrain
    if (scheduled) {
      await scheduled.promise
      continue
    }

    const active = activePendingStateDrain
    if (active) {
      await active
      continue
    }

    if (pendingState) {
      await schedulePendingStateDrain()
      continue
    }

    const latestWrite = latestQueuedStateWrite
    await latestWrite

    if (
      latestWrite === latestQueuedStateWrite &&
      !pendingState &&
      !activePendingStateDrain &&
      !scheduledStateDrain
    ) {
      return
    }
  }
}

const drainPendingStateWrites = (options: PendingStateDrainOptions = {}) => withWriteLock(async () => {
  while (pendingState) {
    if (!options.force) {
      const delayMs = getStateSaveCircuitDelayMs()
      if (delayMs > 0) {
        scheduleDelayedStateDrain(delayMs)
        return
      }
    }

    const toWrite = pendingState
    pendingState = null
    pendingStateReplacementCount = 0
    if (toWrite.revision < latestImmediateSaveRevision) {
      continue
    }
    const startedAtMs = Date.now()
    try {
      await saveStateToDataDir(toWrite.state, toWrite.dataDir)
    } catch (error) {
      retainFailedWrite(toWrite, error, !options.force)
      throw error
    }
    recordStateSaveFinished(Date.now() - startedAtMs)
  }
})

export const queueSaveState = (state: AppState) => {
  const dataDir = getAppDataDir()
  recordStateSaveRequest()

  if (pendingState) {
    recordPendingStateReplacement()
  }

  failedState = null
  pendingState = {
    state,
    dataDir,
    revision: ++stateSaveRevision,
  }

  schedulePendingStateDrain()
  const queuedWrite = waitForQueuedStateWrite()
  void queuedWrite.catch(() => undefined)
  return queuedWrite
}

export const waitForPendingStateWrites = async () => {
  const scheduled = clearScheduledStateDrain()
  if (failedState && failedState.revision === stateSaveRevision && failedState.dataDir === getAppDataDir()) {
    clearTimeout(retryTimer)
    pendingState = failedState
    failedState = null
  }

  try {
    while (activePendingStateDrain || pendingState) {
      if (activePendingStateDrain) {
        await activePendingStateDrain
        continue
      }

      if (pendingState) {
        await startPendingStateDrain({ force: true })
      }
    }

    scheduled?.resolve()
  } catch (error) {
    scheduled?.reject(error)
    throw error
  }

  while (true) {
    const activeWrite = latestQueuedStateWrite
    await activeWrite

    if (activeWrite === latestQueuedStateWrite && !pendingState && !activePendingStateDrain) {
      return
    }
  }
}

export const resetState = async () => {
  await dismissRecentCrashRecoveryForDataDir(getAppDataDir())
  const dataDir = getAppDataDir()
  failedState = null
  latestImmediateSaveRevision = ++stateSaveRevision
  return withWriteLock(async () => {
    await rm(getClosedWorkspaceDirPath(dataDir), { recursive: true, force: true })
    return saveStateToDataDir(
      createDefaultState(getDefaultWorkspacePath()),
      dataDir,
      { allowEmptyOverwrite: true },
    )
  })
}

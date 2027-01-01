import path from 'node:path'
import { fileURLToPath } from 'node:url'

import express from 'express'

import { createDefaultState } from '../shared/default-state.js'
import {
  attachmentUploadRequestSchema,
  appStateSchema,
  ccSwitchImportRequestSchema,
  closedWorkspaceLoadRequestSchema,
  closedWorkspaceSnapshotSchema,
  compactedCardHistoryLoadRequestSchema,
  externalHistoryListRequestSchema,
  claudeUsageRequestSchema,
  externalSessionLoadRequestSchema,
  internalSessionHistoryDeleteRequestSchema,
  internalSessionHistoryHideRequestSchema,
  internalSessionHistoryListRequestSchema,
  internalSessionHistoryLoadRequestSchema,
  chatRequestSchema,
  injectChatMessageRequestSchema,
  forkSessionRequestSchema,
  nativeTurnCompletionRequestSchema,
  gitCommitRequestSchema,
  gitDiscardRequestSchema,
  gitPullRequestSchema,
  gitStageRequestSchema,
  fileCreateRequestSchema,
  fileDeleteRequestSchema,
  fileListRequestSchema,
  fileMoveRequestSchema,
  fileReadRequestSchema,
  fileRenameRequestSchema,
  fileSearchRequestSchema,
  fileWriteRequestSchema,
  gitFilePathRequestSchema,
  setupRunRequestSchema,
  ollamaJudgeRequestSchema,
  ollamaPullRequestSchema,
  slashCommandRequestSchema,
  stickyNoteListRequestSchema,
  stickyNoteRequestSchema,
  stickyNoteSaveRequestSchema,
  stickyNoteSearchRequestSchema,
  stickyNoteVersionRequestSchema,
  workspaceValidationRequestSchema,
} from '../shared/schema.js'
import { resolveImageAttachmentPath, storeImageAttachment } from './attachments.js'
import { getAppDataDir, getDefaultWorkspacePath } from './app-paths.js'
import { importCcSwitchProfiles } from './cc-switch-import.js'
import { listExternalSessions, loadExternalSession } from './external-history.js'
import { getAllUsage } from './all-usage.js'
import { forkProviderSession } from './session-fork.js'
import { checkNativeSessionExists } from './native-session-exists.js'
import {
  getNativeTurnCompletion,
} from './native-turn-completion.js'
import {
  hideInternalSessionHistoryEntries,
  listInternalSessionHistory,
  runSessionHistoryCatalogMaintenanceSlice,
} from './session-history-catalog.js'
import {
  copyWorkspaceFileToClipboard,
  createWorkspaceDirectory,
  createWorkspaceFile,
  deleteWorkspaceEntry,
  FileRevisionConflictError,
  listFiles,
  moveWorkspaceEntry,
  readWorkspaceFile,
  renameWorkspaceEntry,
  searchWorkspaceFiles,
  writeWorkspaceFile,
} from './file-system.js'
import { ChatManager } from './chat-manager.js'
import {
  commitGitWorkspace,
  discardGitWorkspaceChanges,
  initGitWorkspace,
  inspectGitWorkspace,
  pullGitWorkspace,
  readGitFileLineDiff,
  readGitHeadFileState,
  setGitWorkspaceStage,
} from './git-workspace.js'
import { inspectOnboardingStatus } from './onboarding-status.js'
import { getProviderSlashCommands, getProviderStatuses, resolveSystemCommand, validateWorkspacePath } from './providers.js'
import { geminiSseProxyPool } from './gemini-sse-proxy.js'
import { resilientProxyPool } from './resilient-proxy.js'
import { turnWasteLedger } from './turn-waste-ledger.js'
import { SetupManager } from './setup-manager.js'
import { loginAccountSchema } from '../shared/schema.js'
import { inspectProviderLogin, ProviderLoginManager } from './provider-login.js'
import { OllamaManager } from './ollama-manager.js'
import { CliCompatManager } from './cli-compat-manager.js'
import { cliCompatRequestSchema } from '../shared/cli-compat.js'
import { discoverProviderModels } from './model-discovery.js'
import {
  deleteSessionHistoryEntry,
  loadPersistedSettings,
  loadClosedWorkspaceSnapshot,
  loadSessionHistoryEntry,
  loadStateForRenderer,
  queueSaveState,
  resetState,
  saveClosedWorkspaceSnapshot,
  saveState,
} from './state-store.js'
import { loadCompactedCardHistoryForDisplay } from './compacted-card-history.js'
import { readNearestTsconfig } from './tsconfig-discovery.js'
import { initServerCrashLogger, writeServerLog } from './crash-logger.js'
import {
  listStickyNotes,
  loadStickyNote,
  loadStickyNoteVersion,
  restoreStickyNoteVersion,
  saveStickyNote,
  searchStickyNotes,
} from './sticky-note-store.js'

initServerCrashLogger()

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const clientDist = path.resolve(__dirname, '../client')
const port = Number(process.env.PORT ?? 8787)
const host = process.env.HOST?.trim() || '127.0.0.1'
const isBuiltServer = __dirname.includes(`${path.sep}dist${path.sep}server`)
const defaultJsonParser = express.json({ limit: '25mb' })
const ccSwitchImportJsonParser = express.json({ limit: '100mb' })

const formatHttpUrl = (listenHost: string, listenPort: number) =>
  `http://${listenHost.includes(':') ? `[${listenHost}]` : listenHost}:${listenPort}`

const app = express()
const chatManager = new ChatManager()
const setupManager = new SetupManager()
const ollamaManager = new OllamaManager()
const cliCompatManager = new CliCompatManager(resolveSystemCommand)
const providerLoginManager = new ProviderLoginManager()

app.disable('x-powered-by')
app.use((request, response, next) => {
  if (request.path === '/api/routing/import/cc-switch') {
    next()
    return
  }

  defaultJsonParser(request, response, next)
})

app.get('/api/state', async (_request, response) => {
  const { state } = await loadStateForRenderer((cardId, streamId) => chatManager.canReattach(cardId, streamId))
  response.json(state)
})

// 发消息前的原生会话存活探测（见 server/native-session-exists.ts）。
// 症状：卡上挂的会话号在 CLI 那边根本没有文件（上一轮 2 秒就被停掉、还没落盘），
// 续传必然落到「自动开新会话」兜底，只把空 prompt 换成「请继续。」发过去，上下文整段丢失。
// 这里只回答「扫得到 / 扫不到 / 判断不了」，由渲染端决定要不要放弃续传改走全量重放。
app.get('/api/provider-session/exists', async (request, response) => {
  const { provider, sessionId } = request.query
  if (typeof sessionId !== 'string' || sessionId.trim().length === 0) {
    response.status(400).json({ message: 'sessionId is required.' })
    return
  }
  if (provider !== 'claude' && provider !== 'codex' && provider !== 'gemini') {
    response.status(400).json({ message: 'provider must be claude, codex or gemini.' })
    return
  }

  try {
    const exists = await checkNativeSessionExists({ provider, sessionId })
    response.json({ exists: exists ?? null })
  } catch {
    // 探测本身失败不阻塞发送：宁可照原样续传，也不要把一条还能用的会话强行重放。
    response.json({ exists: null })
  }
})

app.get('/api/session-history/:entryId', async (request, response) => {
  const parsed = internalSessionHistoryLoadRequestSchema.safeParse({
    entryId: request.params.entryId,
  })

  if (!parsed.success) {
    response.status(400).json({ message: 'Invalid internal session history load request.' })
    return
  }

  try {
    response.json(await loadSessionHistoryEntry(parsed.data))
  } catch (error) {
    response.status(404).json({
      message: error instanceof Error ? error.message : 'Session history entry not found.',
    })
  }
})

app.get('/api/compacted-card-history/:cardId', async (request, response) => {
  const parsed = compactedCardHistoryLoadRequestSchema.safeParse({
    cardId: request.params.cardId,
  })

  if (!parsed.success) {
    response.status(400).json({ message: 'Invalid compacted card history request.' })
    return
  }

  response.json(await loadCompactedCardHistoryForDisplay(getAppDataDir(), parsed.data.cardId))
})

app.put('/api/closed-workspace', async (request, response) => {
  const parsed = closedWorkspaceSnapshotSchema.safeParse(request.body)
  if (!parsed.success) {
    response.status(400).json({ message: 'Invalid closed workspace snapshot.' })
    return
  }

  response.json(await saveClosedWorkspaceSnapshot(parsed.data))
})

app.get('/api/closed-workspace', async (request, response) => {
  const parsed = closedWorkspaceLoadRequestSchema.safeParse({
    workspacePath: request.query.workspacePath,
  })
  if (!parsed.success) {
    response.status(400).json({ message: 'Invalid closed workspace load request.' })
    return
  }

  response.json(await loadClosedWorkspaceSnapshot(parsed.data))
})

app.get('/api/session-history', async (request, response) => {
  const parsed = internalSessionHistoryListRequestSchema.safeParse({
    candidateOffset: typeof request.query.candidateOffset === 'string' ? Number(request.query.candidateOffset) : undefined,
    includeArchived: request.query.includeArchived === 'true',
    workspacePath: request.query.workspacePath,
    query: request.query.query ?? '',
  })
  if (!parsed.success) {
    response.status(400).json({ message: 'Invalid internal session history list request.' })
    return
  }

  if (!parsed.data.query.trim()) await runSessionHistoryCatalogMaintenanceSlice().catch(() => undefined)
  response.json(await listInternalSessionHistory(parsed.data))
})

app.post('/api/session-history/hide', async (request, response) => {
  const parsed = internalSessionHistoryHideRequestSchema.safeParse(request.body)
  if (!parsed.success) {
    response.status(400).json({ message: 'Invalid internal session history hide request.' })
    return
  }
  await hideInternalSessionHistoryEntries(parsed.data)
  response.status(204).end()
})

app.post('/api/session-history/delete', async (request, response) => {
  const parsed = internalSessionHistoryDeleteRequestSchema.safeParse(request.body)
  if (!parsed.success) {
    response.status(400).json({ message: 'Invalid internal session history delete request.' })
    return
  }
  await deleteSessionHistoryEntry(parsed.data)
  response.status(204).end()
})

app.put('/api/state', async (request, response) => {
  const parsed = appStateSchema.safeParse(request.body)

  if (!parsed.success) {
    response.status(400).json({ message: 'Invalid IDE state payload.' })
    return
  }

  const state = await saveState(parsed.data)
  response.json(state)
})

app.post('/api/state/snapshot', async (request, response) => {
  const parsed = appStateSchema.safeParse(request.body)

  if (!parsed.success) {
    response.status(400).json({ message: 'Invalid IDE state payload.' })
    return
  }

  void queueSaveState(parsed.data)
  response.status(204).end()
})

app.post('/api/state/reset', async (_request, response) => {
  const state = await resetState()
  response.json(state)
})

app.get('/api/providers', async (_request, response) => {
  response.json(await getProviderStatuses())
})

app.get('/api/provider-login/status', async (request, response) => {
  const parsed = loginAccountSchema.safeParse(request.query)
  if (!parsed.success) {
    response.status(400).json({ message: 'Invalid login account.' })
    return
  }
  const { provider, accountId } = parsed.data
  response.json({
    login: await inspectProviderLogin(provider, { accountId }),
    run: providerLoginManager.getRun(provider, accountId),
  })
})

app.post('/api/provider-login/start', async (request, response) => {
  const parsed = loginAccountSchema.safeParse(request.body)
  if (!parsed.success) {
    response.status(400).json({ message: 'Invalid login account.' })
    return
  }
  const { provider, accountId } = parsed.data
  response.status(202).json({ run: await providerLoginManager.start(provider, accountId) })
})

app.post('/api/provider-login/cancel', (request, response) => {
  const parsed = loginAccountSchema.safeParse(request.body)
  const startedAt = request.body?.startedAt
  if (!parsed.success || typeof startedAt !== 'string') {
    response.status(400).json({ message: 'Invalid login attempt.' })
    return
  }
  response.json({ run: providerLoginManager.cancel(parsed.data.provider, startedAt, parsed.data.accountId) })
})

app.get('/api/setup/status', (_request, response) => {
  response.json(setupManager.getStatus())
})

app.get('/api/onboarding/status', async (_request, response) => {
  response.json(await inspectOnboardingStatus())
})

app.post('/api/setup/run', (request, response) => {
  const parsed = setupRunRequestSchema.safeParse(request.body ?? {})

  if (!parsed.success) {
    response.status(400).json({ message: 'Invalid setup request.' })
    return
  }

  response.status(202).json(setupManager.start(parsed.data))
})

app.get('/api/models/discover', async (_request, response) => {
  response.json(await discoverProviderModels(await loadPersistedSettings()))
})

app.get('/api/cli-compat/status', async (_request, response) => {
  response.json(await cliCompatManager.getStatus())
})

app.post('/api/cli-compat/install', async (request, response) => {
  const parsed = cliCompatRequestSchema.safeParse(request.body ?? {})
  if (!parsed.success) {
    response.status(400).json({ message: 'Invalid CLI compat request.' })
    return
  }
  response.status(202).json(await cliCompatManager.install(parsed.data.provider))
})

app.post('/api/cli-compat/active', async (request, response) => {
  const parsed = cliCompatRequestSchema.safeParse(request.body ?? {})
  if (!parsed.success) {
    response.status(400).json({ message: 'Invalid CLI compat request.' })
    return
  }
  try {
    response.json(await cliCompatManager.setActive(parsed.data.provider, parsed.data.active ?? false))
  } catch (error) {
    response.status(409).json({ message: error instanceof Error ? error.message : String(error) })
  }
})

app.get('/api/ollama/status', async (_request, response) => {
  response.json(await ollamaManager.getStatus())
})

app.post('/api/ollama/install', (_request, response) => {
  response.status(202).json(ollamaManager.startInstall())
})

app.post('/api/ollama/pull', (request, response) => {
  const parsed = ollamaPullRequestSchema.safeParse(request.body ?? {})

  if (!parsed.success) {
    response.status(400).json({ message: 'Invalid Ollama pull request.' })
    return
  }

  response.status(202).json(ollamaManager.startPull(parsed.data.model))
})

app.post('/api/ollama/judge', async (request, response) => {
  const parsed = ollamaJudgeRequestSchema.safeParse(request.body ?? {})

  if (!parsed.success) {
    response.status(400).json({ message: 'Invalid Ollama judge request.' })
    return
  }

  response.json(await ollamaManager.judge(parsed.data))
})

app.post('/api/slash-commands', async (request, response) => {
  const parsed = slashCommandRequestSchema.safeParse(request.body)

  if (!parsed.success) {
    response.status(400).json({ message: 'Invalid slash command request.' })
    return
  }

  response.json(await getProviderSlashCommands(parsed.data))
})

app.post('/api/workspace/validate', async (request, response) => {
  const parsed = workspaceValidationRequestSchema.safeParse(request.body)

  if (!parsed.success) {
    response.status(400).json({ valid: false, reason: 'A path is required.' })
    return
  }

  response.json(await validateWorkspacePath(parsed.data.path))
})

app.get('/api/git/status', async (request, response) => {
  const parsed = gitPullRequestSchema.safeParse({
    workspacePath: request.query.workspacePath,
  })

  if (!parsed.success) {
    response.status(400).json({ message: 'A workspace path is required.' })
    return
  }

  try {
    response.json(await inspectGitWorkspace(parsed.data.workspacePath))
  } catch (error) {
    response.status(400).json({
      message: error instanceof Error ? error.message : 'Unable to inspect the Git workspace.',
    })
  }
})

app.get('/api/git/status/preview', async (request, response) => {
  const parsed = gitPullRequestSchema.safeParse({
    workspacePath: request.query.workspacePath,
  })

  if (!parsed.success) {
    response.status(400).json({ message: 'A workspace path is required.' })
    return
  }

  try {
    response.json(await inspectGitWorkspace(parsed.data.workspacePath, {
      includeChangePreviews: false,
      includeRepositoryDetails: false,
    }))
  } catch (error) {
    response.status(400).json({
      message: error instanceof Error ? error.message : 'Unable to inspect the Git workspace.',
    })
  }
})

app.post('/api/git/stage', async (request, response) => {
  const parsed = gitStageRequestSchema.safeParse(request.body)

  if (!parsed.success) {
    response.status(400).json({ message: 'Invalid Git staging request.' })
    return
  }

  try {
    response.json(await setGitWorkspaceStage(parsed.data))
  } catch (error) {
    response.status(400).json({
      message: error instanceof Error ? error.message : 'Unable to update the staged files.',
    })
  }
})

app.post('/api/git/discard', async (request, response) => {
  const parsed = gitDiscardRequestSchema.safeParse(request.body)

  if (!parsed.success) {
    response.status(400).json({ message: 'Invalid Git discard request.' })
    return
  }

  try {
    response.json(await discardGitWorkspaceChanges(parsed.data))
  } catch (error) {
    response.status(400).json({
      message: error instanceof Error ? error.message : 'Unable to discard the selected changes.',
    })
  }
})

app.post('/api/git/init', async (request, response) => {
  const parsed = gitPullRequestSchema.safeParse(request.body)

  if (!parsed.success) {
    response.status(400).json({ message: 'Invalid Git init request.' })
    return
  }

  try {
    response.json(await initGitWorkspace(parsed.data.workspacePath))
  } catch (error) {
    response.status(400).json({
      message: error instanceof Error ? error.message : 'Unable to create the Git repository.',
    })
  }
})

app.post('/api/git/commit', async (request, response) => {
  const parsed = gitCommitRequestSchema.safeParse(request.body)

  if (!parsed.success) {
    response.status(400).json({ message: 'Invalid Git commit request.' })
    return
  }

  try {
    response.json(await commitGitWorkspace(parsed.data))
  } catch (error) {
    response.status(400).json({
      message: error instanceof Error ? error.message : 'Unable to create the commit.',
    })
  }
})

app.post('/api/git/pull', async (request, response) => {
  const parsed = gitPullRequestSchema.safeParse(request.body)

  if (!parsed.success) {
    response.status(400).json({ message: 'Invalid Git pull request.' })
    return
  }

  try {
    response.json(await pullGitWorkspace(parsed.data.workspacePath))
  } catch (error) {
    response.status(400).json({
      message: error instanceof Error ? error.message : 'Unable to pull the latest changes.',
    })
  }
})

app.post('/api/files/list', async (request, response) => {
  const parsed = fileListRequestSchema.safeParse(request.body)

  if (!parsed.success) {
    response.status(400).json({ message: 'Invalid file list request.' })
    return
  }

  try {
    response.json(await listFiles(parsed.data))
  } catch (error) {
    response.status(400).json({
      message: error instanceof Error ? error.message : 'Unable to list files.',
    })
  }
})

app.post('/api/files/search', async (request, response) => {
  const parsed = fileSearchRequestSchema.safeParse(request.body)

  if (!parsed.success) {
    response.status(400).json({ message: 'Invalid file search request.' })
    return
  }

  try {
    response.json(await searchWorkspaceFiles(parsed.data))
  } catch (error) {
    response.status(400).json({
      message: error instanceof Error ? error.message : 'Unable to search files.',
    })
  }
})

app.post('/api/files/create', async (request, response) => {
  const parsed = fileCreateRequestSchema.safeParse(request.body)

  if (!parsed.success) {
    response.status(400).json({ message: 'Invalid file create request.' })
    return
  }

  try {
    await createWorkspaceFile(parsed.data)
    response.status(204).end()
  } catch (error) {
    response.status(400).json({
      message: error instanceof Error ? error.message : 'Unable to create file.',
    })
  }
})

app.post('/api/files/create-directory', async (request, response) => {
  const parsed = fileCreateRequestSchema.safeParse(request.body)

  if (!parsed.success) {
    response.status(400).json({ message: 'Invalid directory create request.' })
    return
  }

  try {
    await createWorkspaceDirectory(parsed.data)
    response.status(204).end()
  } catch (error) {
    response.status(400).json({
      message: error instanceof Error ? error.message : 'Unable to create directory.',
    })
  }
})

app.post('/api/files/rename', async (request, response) => {
  const parsed = fileRenameRequestSchema.safeParse(request.body)

  if (!parsed.success) {
    response.status(400).json({ message: 'Invalid file rename request.' })
    return
  }

  try {
    await renameWorkspaceEntry(parsed.data)
    response.status(204).end()
  } catch (error) {
    response.status(400).json({
      message: error instanceof Error ? error.message : 'Unable to rename entry.',
    })
  }
})

app.post('/api/files/move', async (request, response) => {
  const parsed = fileMoveRequestSchema.safeParse(request.body)

  if (!parsed.success) {
    response.status(400).json({ message: 'Invalid file move request.' })
    return
  }

  try {
    await moveWorkspaceEntry(parsed.data)
    response.status(204).end()
  } catch (error) {
    response.status(400).json({
      message: error instanceof Error ? error.message : 'Unable to move entry.',
    })
  }
})

app.post('/api/files/delete', async (request, response) => {
  const parsed = fileDeleteRequestSchema.safeParse(request.body)

  if (!parsed.success) {
    response.status(400).json({ message: 'Invalid file delete request.' })
    return
  }

  try {
    await deleteWorkspaceEntry(parsed.data)
    response.status(204).end()
  } catch (error) {
    response.status(400).json({
      message: error instanceof Error ? error.message : 'Unable to delete entry.',
    })
  }
})

app.post('/api/files/read', async (request, response) => {
  const parsed = fileReadRequestSchema.safeParse(request.body)

  if (!parsed.success) {
    response.status(400).json({ message: 'Invalid file read request.' })
    return
  }

  try {
    response.json(await readWorkspaceFile(parsed.data))
  } catch (error) {
    response.status(400).json({
      message: error instanceof Error ? error.message : 'Unable to read file.',
    })
  }
})

app.post('/api/files/write', async (request, response) => {
  const parsed = fileWriteRequestSchema.safeParse(request.body)

  if (!parsed.success) {
    response.status(400).json({ message: 'Invalid file write request.' })
    return
  }

  try {
    response.json(await writeWorkspaceFile(parsed.data))
  } catch (error) {
    if (error instanceof FileRevisionConflictError) {
      response.status(409).json({ conflict: true, message: error.message })
      return
    }

    response.status(400).json({
      message: error instanceof Error ? error.message : 'Unable to write file.',
    })
  }
})


app.post('/api/files/copy-to-clipboard', async (request, response) => {
  const parsed = fileReadRequestSchema.safeParse(request.body)

  if (!parsed.success) {
    response.status(400).json({ message: 'Invalid file clipboard request.' })
    return
  }

  try {
    await copyWorkspaceFileToClipboard(parsed.data)
    response.status(204).end()
  } catch (error) {
    response.status(400).json({
      message: error instanceof Error ? error.message : 'Unable to copy file to clipboard.',
    })
  }
})

app.post('/api/sticky-notes/list', async (request, response) => {
  const parsed = stickyNoteListRequestSchema.safeParse(request.body)
  if (!parsed.success) {
    response.status(400).json({ message: 'Invalid sticky note list request.' })
    return
  }
  try {
    response.json(await listStickyNotes(parsed.data))
  } catch (error) {
    response.status(500).json({
      message: error instanceof Error ? error.message : 'Unable to list sticky notes.',
    })
  }
})

app.post('/api/sticky-notes/load', async (request, response) => {
  const parsed = stickyNoteRequestSchema.safeParse(request.body)
  if (!parsed.success) {
    response.status(400).json({ message: 'Invalid sticky note load request.' })
    return
  }
  try {
    response.json(await loadStickyNote(parsed.data))
  } catch (error) {
    response.status(404).json({
      message: error instanceof Error ? error.message : 'Sticky note not found.',
    })
  }
})

app.post('/api/sticky-notes/save', async (request, response) => {
  const parsed = stickyNoteSaveRequestSchema.safeParse(request.body)
  if (!parsed.success) {
    response.status(400).json({ message: 'Invalid sticky note save request.' })
    return
  }
  try {
    response.json(await saveStickyNote(parsed.data))
  } catch (error) {
    response.status(500).json({
      message: error instanceof Error ? error.message : 'Unable to save sticky note.',
    })
  }
})

app.post('/api/sticky-notes/search', async (request, response) => {
  const parsed = stickyNoteSearchRequestSchema.safeParse(request.body)
  if (!parsed.success) {
    response.status(400).json({ message: 'Invalid sticky note search request.' })
    return
  }
  try {
    response.json(await searchStickyNotes(parsed.data))
  } catch (error) {
    response.status(500).json({
      message: error instanceof Error ? error.message : 'Unable to search sticky notes.',
    })
  }
})

app.post('/api/sticky-notes/version', async (request, response) => {
  const parsed = stickyNoteVersionRequestSchema.safeParse(request.body)
  if (!parsed.success) {
    response.status(400).json({ message: 'Invalid sticky note version request.' })
    return
  }
  try {
    response.json(await loadStickyNoteVersion(parsed.data))
  } catch (error) {
    response.status(404).json({
      message: error instanceof Error ? error.message : 'Sticky note version not found.',
    })
  }
})

app.post('/api/sticky-notes/restore', async (request, response) => {
  const parsed = stickyNoteVersionRequestSchema.safeParse(request.body)
  if (!parsed.success) {
    response.status(400).json({ message: 'Invalid sticky note restore request.' })
    return
  }
  try {
    response.json(await restoreStickyNoteVersion(parsed.data))
  } catch (error) {
    response.status(404).json({
      message: error instanceof Error ? error.message : 'Sticky note version not found.',
    })
  }
})

app.post('/api/files/nearest-tsconfig', async (request, response) => {
  const parsed = fileReadRequestSchema.safeParse(request.body)

  if (!parsed.success) {
    response.status(400).json({ message: 'Invalid tsconfig discovery request.' })
    return
  }

  try {
    response.json(await readNearestTsconfig(parsed.data))
  } catch (error) {
    response.status(400).json({
      message: error instanceof Error ? error.message : 'Unable to locate tsconfig.',
    })
  }
})

app.post('/api/git/head-file', async (request, response) => {
  const parsed = gitFilePathRequestSchema.safeParse(request.body)

  if (!parsed.success) {
    response.status(400).json({ message: 'Invalid git head file request.' })
    return
  }

  try {
    response.json(await readGitHeadFileState(parsed.data))
  } catch (error) {
    response.status(400).json({
      message: error instanceof Error ? error.message : 'Unable to read HEAD file.',
    })
  }
})

app.post('/api/git/file-line-diff', async (request, response) => {
  const parsed = gitFilePathRequestSchema.safeParse(request.body)

  if (!parsed.success) {
    response.status(400).json({ message: 'Invalid git line diff request.' })
    return
  }

  try {
    response.json(await readGitFileLineDiff(parsed.data))
  } catch (error) {
    response.status(400).json({
      message: error instanceof Error ? error.message : 'Unable to diff file.',
    })
  }
})

app.post('/api/attachments', async (request, response) => {
  const parsed = attachmentUploadRequestSchema.safeParse(request.body)

  if (!parsed.success) {
    response.status(400).json({ message: 'Invalid image attachment payload.' })
    return
  }

  try {
    response.status(201).json(await storeImageAttachment(parsed.data))
  } catch (error) {
    response.status(400).json({
      message: error instanceof Error ? error.message : 'Unable to store the pasted image.',
    })
  }
})

app.post('/api/routing/import/cc-switch', ccSwitchImportJsonParser, async (request, response) => {
  const parsed = ccSwitchImportRequestSchema.safeParse(request.body)

  if (!parsed.success) {
    response.status(400).json({ message: 'Invalid cc-switch import request.' })
    return
  }

  try {
    response.json(await importCcSwitchProfiles(parsed.data))
  } catch (error) {
    response.status(400).json({
      message: error instanceof Error ? error.message : 'Unable to import cc-switch routing settings.',
    })
  }
})

app.get('/api/external-history', async (request, response) => {
  const parsed = externalHistoryListRequestSchema.safeParse({
    workspacePath: request.query.workspacePath,
  })

  if (!parsed.success) {
    response.status(400).json({ message: 'A valid workspacePath query parameter is required.' })
    return
  }

  try {
    response.json(await listExternalSessions(parsed.data))
  } catch (error) {
    response.status(500).json({
      message: error instanceof Error ? error.message : 'Unable to list external history.',
    })
  }
})

// 额外消耗账本（docs/specs/relay-health-and-waste B1）：桌面版走 IPC，纯 web 走这两条。
app.get('/api/turn-waste', (request, response) => {
  response.json(turnWasteLedger.getBuckets(request.query.since))
})

app.post('/api/turn-waste', (request, response) => {
  try {
    turnWasteLedger.record(request.body)
    response.status(204).end()
  } catch (error) {
    response.status(400).json({ message: error instanceof Error ? error.message : 'Invalid turn waste record.' })
  }
})

// docs/specs/claude-usage-ledger FR-6：请求不等扫描，先用已有聚合作答。
app.get('/api/claude-usage', async (request, response) => {
  const asList = (value: unknown) =>
    Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : typeof value === 'string' ? [value] : []
  const parsed = claudeUsageRequestSchema.safeParse({
    from: request.query.from,
    to: request.query.to,
    workspaces: asList(request.query.workspace),
    urgeMessages: asList(request.query.urge),
    // 没带 provider 参数 = 全部来源（schema 默认值）
    providers: asList(request.query.provider).length > 0 ? asList(request.query.provider) : undefined,
    refresh: request.query.refresh === '1' || request.query.refresh === 'true',
  })

  if (!parsed.success) {
    response.status(400).json({ message: 'from/to must be YYYY-MM-DD and provider must be claude, codex or gemini.' })
    return
  }

  try {
    response.json(await getAllUsage(parsed.data))
  } catch (error) {
    response.status(500).json({
      message: error instanceof Error ? error.message : 'Unable to read Claude usage.',
    })
  }
})

app.get('/api/external-history/:sessionId', async (request, response) => {
  const parsed = externalSessionLoadRequestSchema.safeParse({
    provider: request.query.provider,
    sessionId: request.params.sessionId,
    workspacePath: request.query.workspacePath,
  })

  if (!parsed.success) {
    response.status(400).json({ message: 'Invalid external session load request.' })
    return
  }

  try {
    response.json(await loadExternalSession(parsed.data))
  } catch (error) {
    response.status(404).json({
      message: error instanceof Error ? error.message : 'External session not found.',
    })
  }
})

app.get('/api/attachments/:attachmentId', async (request, response) => {
  try {
    response.sendFile(await resolveImageAttachmentPath(request.params.attachmentId))
  } catch {
    response.status(404).json({ message: 'Attachment not found.' })
  }
})

app.post('/api/chat/message', async (request, response) => {
  const parsed = chatRequestSchema.safeParse(request.body)

  if (!parsed.success) {
    response.status(400).json({ message: 'Invalid chat request.' })
    return
  }

  const workspaceCheck = await validateWorkspacePath(parsed.data.workspacePath, parsed.data.language)
  if (!workspaceCheck.valid) {
    response.status(400).json({ message: workspaceCheck.reason })
    return
  }

  try {
    const streamId = chatManager.createStream(parsed.data)
    response.status(201).json({ streamId })
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unable to create chat stream.'
    response.status(409).json({ message })
  }
})

app.post('/api/chat/fork-session', async (request, response) => {
  const parsed = forkSessionRequestSchema.safeParse(request.body)

  if (!parsed.success) {
    response.status(400).json({ message: 'Invalid fork session request.' })
    return
  }

  // Fork is best-effort by contract: any failure means "no native fork" and the
  // renderer falls back to the seeded replay, so this never returns an error.
  const sessionId = await forkProviderSession(parsed.data)
  response.json({ sessionId })
})

app.post('/api/chat/native-turn-completion', async (request, response) => {
  const parsed = nativeTurnCompletionRequestSchema.safeParse(request.body)

  if (!parsed.success) {
    response.status(400).json({ message: 'Invalid native turn completion request.' })
    return
  }

  // Fail-open by contract: 'unknown' keeps the caller on the existing resume
  // path, so this endpoint never returns an error for lookup failures.
  const completion = await getNativeTurnCompletion(parsed.data.provider, parsed.data.sessionId, parsed.data.accountId)
  response.json({ completion })
})

app.get('/api/chat/stream/:streamId', (request, response) => {
  chatManager.attach(request.params.streamId, request, response)
})

app.post('/api/chat/inject/:streamId', async (request, response) => {
  const parsed = injectChatMessageRequestSchema.safeParse(request.body)
  if (!parsed.success) {
    response.json({ injected: false })
    return
  }
  response.json(await chatManager.injectMessage(request.params.streamId, parsed.data))
})

app.post('/api/chat/stop/:streamId', (request, response) => {
  const origin = typeof request.query.origin === 'string' ? request.query.origin : undefined
  const result = chatManager.stop(request.params.streamId, origin)

  if (!result.stopped) {
    response.status(404).json({ message: 'Stream not found or already finished.' })
    return
  }

  // settlingWithinMs 必须透传：渲染端要据此放宽本地兜底，否则它会抢在被推迟的
  // 终态之前 close 掉 EventSource，让这次推迟白做。
  response.json({ ok: true, settlingWithinMs: result.settlingWithinMs, interrupted: result.interrupted })
})

app.use(
  (
    error: Error & { status?: number; type?: string },
    request: express.Request,
    response: express.Response,
    _next: express.NextFunction,
  ) => {
    void _next

    void writeServerLog('ERROR', `Express error: ${error.message}`, {
      path: request.path,
      method: request.method,
      stack: error.stack,
    })

    const status =
      typeof error.status === 'number' ? error.status : error.type === 'entity.too.large' ? 413 : 500
    const message =
      error.type === 'entity.too.large' && request.path === '/api/routing/import/cc-switch'
        ? 'The selected cc-switch export is too large. Use the default database import button or choose a smaller .sql export.'
        : error.type === 'entity.too.large'
          ? 'The submitted payload is too large.'
          : error.message || 'Unexpected server error.'

    response.status(status).json({
      message,
    })
  },
)

const startServer = async () => {
  const shouldServeClient = process.env.NODE_ENV === 'production' || isBuiltServer

  if (shouldServeClient) {
    app.use(express.static(clientDist))

    app.get('*', (_request, response) => {
      response.sendFile(path.join(clientDist, 'index.html'))
    })
  }

  app.listen(port, host, async () => {
    // The HTTP server can start against the same large archive as Electron.
    // Use the bounded renderer preview here too; saveState preserves existing
    // sidecars without hydrating all of them into the startup process.
    const state = await loadStateForRenderer()
      .then((response) => response.state)
      .catch(() => createDefaultState(getDefaultWorkspacePath()))
    await saveState(state).catch(() => undefined)
    console.log(`Chill Vibe IDE server listening on ${formatHttpUrl(host, port)}`)
  })
}

void startServer()

const shutdown = () => {
  chatManager.closeAll()
  setupManager.dispose()
  // 一键登录的 codex login 子进程不能留着：它会占住 1455 回调端口并让下次登录失败。
  providerLoginManager.dispose()
  void Promise.allSettled([resilientProxyPool.dispose(), geminiSseProxyPool.dispose()]).finally(() => {
    process.exit(0)
  })
}

process.on('SIGINT', shutdown)
process.on('SIGTERM', shutdown)

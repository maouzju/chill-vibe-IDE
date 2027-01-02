import { contextBridge, ipcRenderer, webUtils } from 'electron'
import type { IpcRendererEvent } from 'electron'

import { getAttachmentProtocolUrl } from '../shared/attachment-protocol.js'

if (process.argv.includes('--shared-scroll-paint')) {
  document.addEventListener('DOMContentLoaded', () => {
    document.documentElement.dataset.sharedScrollPaint = 'true'
  }, { once: true })
}

// #129D：Electron 可以选中 textarea 却不给网页键盘焦点。2027-01-02 本机
// Qwen 输出后，点输入行留白由 ChatCard 在下一帧转交焦点，单查按下目标会漏掉。
// 只核对已获得 DOM 焦点的同一个输入框，不替用户选框，下一次按下取消旧检查。
let composerFocusCheck: number | undefined
const verifyComposerFocus = (textarea: HTMLTextAreaElement) => {
  window.clearTimeout(composerFocusCheck)
  const check = (retry: boolean) => {
    if (!textarea.isConnected || document.hasFocus()) return
    if (document.activeElement === textarea) {
      ipcRenderer.send('window:restore-composer-focus')
    } else if (retry && document.activeElement === document.body) {
      composerFocusCheck = window.setTimeout(() => check(false), 140)
    }
  }
  composerFocusCheck = window.setTimeout(() => check(true), 60)
}

document.addEventListener('pointerdown', (event) => {
  if (!event.isTrusted) return
  window.clearTimeout(composerFocusCheck)
  const target = event.target
  if (event.button !== 0 || !(target instanceof HTMLTextAreaElement) ||
      !target.closest('.composer')) return
  verifyComposerFocus(target)
}, true)

document.addEventListener('click', (event) => {
  const target = event.target
  if (!event.isTrusted || event.button !== 0 || !(target instanceof Element) ||
      !target.matches('.composer .composer-input-row')) return
  const textarea = target.querySelector(':scope > textarea')
  if (textarea instanceof HTMLTextAreaElement) verifyComposerFocus(textarea)
}, true)

ipcRenderer.on('chat:stream-event', (_event, payload) => {
  // 主进程按 16ms 窗口把流式事件合并成数组投递（见 electron/chat-stream-batcher.ts）。
  // 仍接受单条对象：任何未经批处理的直发路径都不能被静默丢掉。
  const items = Array.isArray(payload) ? payload : [payload]

  for (const item of items) {
    window.dispatchEvent(
      new CustomEvent('chill-vibe:chat-stream', {
        detail: item as {
          subscriptionId: string
          event: string
          data: unknown
        },
      }),
    )
  }
})

ipcRenderer.on('file:changed', (_event, payload) => {
  window.dispatchEvent(
    new CustomEvent('chill-vibe:file-changed', {
      detail: payload as { subscriptionId: string },
    }),
  )
})

ipcRenderer.on('chat:unsolicited-stream', (_event, payload) => {
  window.dispatchEvent(
    new CustomEvent('chill-vibe:unsolicited-stream', {
      detail: payload as {
        cardId: string
        streamId: string
      },
    }),
  )
})

ipcRenderer.on('remote:command', (_event, payload) => {
  window.dispatchEvent(
    new CustomEvent('chill-vibe:remote-command', {
      detail: payload as unknown,
    }),
  )
})

ipcRenderer.on('workspace-admin:command', (_event, payload) => {
  window.dispatchEvent(
    new CustomEvent('chill-vibe:workspace-admin-command', {
      detail: payload as unknown,
    }),
  )
})

ipcRenderer.on('app:flush-state-before-quit', (_event, requestId?: number) => {
  window.dispatchEvent(new Event('chill-vibe:flush-state-before-quit'))
  if (requestId !== undefined) ipcRenderer.send('app:state-collected', requestId)
})

contextBridge.exposeInMainWorld('electronAPI', {
  publishWorkspaceSessionMirror: (mirror: unknown) =>
    ipcRenderer.invoke('workspace-admin:publish-mirror', mirror),
  forgetWorkspaceSessionMirror: (columnId: string) =>
    ipcRenderer.invoke('workspace-admin:forget-mirror', columnId),
  minimizeWindow: () => ipcRenderer.invoke('window:minimize'),
  toggleMaximizeWindow: () => ipcRenderer.invoke('window:toggle-maximize') as Promise<boolean>,
  closeWindow: () => ipcRenderer.invoke('window:close'),
  flashWindowOnce: () => ipcRenderer.invoke('window:flash-once') as Promise<boolean>,
  setUiZoomFactor: (zoomFactor: number) => ipcRenderer.invoke('window:set-zoom-factor', zoomFactor),
  isWindowMaximized: () => ipcRenderer.invoke('window:is-maximized') as Promise<boolean>,
  beginWindowPointerDrag: () =>
    ipcRenderer.invoke('window:pointer-drag-begin') as Promise<boolean>,
  moveWindowPointerDrag: () => {
    ipcRenderer.send('window:pointer-drag-move')
  },
  endWindowPointerDrag: () => {
    ipcRenderer.send('window:pointer-drag-end')
  },
  writeForensicsDump: (json: string) =>
    ipcRenderer.invoke('diagnostics:write-forensics', json) as Promise<string | null>,
  requestWindowHitTestRebuild: (reason: string) =>
    ipcRenderer.invoke('diagnostics:rebuild-window-hit-test', reason) as Promise<string>,
  onWindowMaximizedChanged: (listener: (maximized: boolean) => void) => {
    const handler = (_event: IpcRendererEvent, maximized: boolean) => {
      listener(maximized)
    }

    ipcRenderer.on('window:maximized-changed', handler)

    return () => {
      ipcRenderer.removeListener('window:maximized-changed', handler)
    }
  },
  openFolderDialog: (): Promise<string | null> =>
    ipcRenderer.invoke('dialog:openFolder') as Promise<string | null>,
  openMessageLocalLink: (href: string, workspacePath?: string, openInBrowser?: boolean) =>
    ipcRenderer.invoke('desktop:open-message-local-link', { href, workspacePath, openInBrowser }) as Promise<void>,
  runLocalFile: (href: string, workspacePath?: string) =>
    ipcRenderer.invoke('desktop:run-local-file', { href, workspacePath }) as Promise<void>,
  openExternalLink: (href: string) =>
    ipcRenderer.invoke('desktop:open-external-link', href) as Promise<void>,
  fetchState: () => ipcRenderer.invoke('desktop:fetch-state'),
  loadSessionHistoryEntry: (request: unknown) =>
    ipcRenderer.invoke('desktop:load-session-history-entry', request),
  prepareIdleArchive: (request: unknown) => ipcRenderer.invoke('desktop:prepare-idle-archive', request),
  archiveHistoryEntry: (id: string) => ipcRenderer.invoke('desktop:archive-history-entry', id),
  finishArchiveRestore: (request: unknown) => ipcRenderer.invoke('desktop:finish-archive-restore', request),
  saveDockArchive: (column: unknown) => ipcRenderer.invoke('desktop:save-dock-archive', column),
  loadDockArchive: (key: string) => ipcRenderer.invoke('desktop:load-dock-archive', key),
  loadCompactedCardHistory: (request: unknown) =>
    ipcRenderer.invoke('desktop:load-compacted-card-history', request),
  saveClosedWorkspaceSnapshot: (snapshot: unknown) =>
    ipcRenderer.invoke('desktop:save-closed-workspace-snapshot', snapshot),
  loadClosedWorkspaceSnapshot: (request: unknown) =>
    ipcRenderer.invoke('desktop:load-closed-workspace-snapshot', request),
  listInternalSessionHistory: (request: unknown) =>
    ipcRenderer.invoke('desktop:list-internal-session-history', request),
  hideInternalSessionHistory: (request: unknown) =>
    ipcRenderer.invoke('desktop:hide-internal-session-history', request),
  deleteInternalSessionHistory: (request: unknown) =>
    ipcRenderer.invoke('desktop:delete-internal-session-history', request),
  saveState: (state: unknown) => ipcRenderer.invoke('desktop:save-state', state),
  syncRuntimeSettings: (settings: unknown) =>
    ipcRenderer.invoke('desktop:sync-runtime-settings', settings),
  setAccessibilitySupport: (enabled: boolean) =>
    ipcRenderer.invoke('desktop:set-accessibility-support', enabled),
  queueStateSave: (state: unknown) => {
    ipcRenderer.send('desktop:queue-state-save', state)
  },
  resetState: () => ipcRenderer.invoke('desktop:reset-state'),
  resolveStateRecoveryOption: (request: unknown) =>
    ipcRenderer.invoke('desktop:resolve-state-recovery-option', request),
  captureRendererCrash: (request: unknown) =>
    ipcRenderer.invoke('desktop:capture-renderer-crash', request),
  dismissRecentCrashRecovery: () =>
    ipcRenderer.invoke('desktop:dismiss-recent-crash-recovery'),
  fetchProviders: () => ipcRenderer.invoke('desktop:fetch-providers'),
  readAccountQuota: (provider: 'claude' | 'codex', accountId?: string) => ipcRenderer.invoke('desktop:account-quota', provider, accountId),
  providerLoginStatus: (provider: 'claude' | 'codex' | 'gemini', accountId?: string) =>
    ipcRenderer.invoke('desktop:provider-login-status', provider, accountId),
  startProviderLogin: (provider: 'claude' | 'codex' | 'gemini', accountId?: string) =>
    ipcRenderer.invoke('desktop:start-provider-login', provider, accountId),
  signOutProviderAccount: (provider: 'claude' | 'codex' | 'gemini', accountId: string) =>
    ipcRenderer.invoke('desktop:sign-out-provider-account', provider, accountId),
  cancelProviderLogin: (provider: 'claude' | 'codex' | 'gemini', startedAt: string, accountId?: string) =>
    ipcRenderer.invoke('desktop:cancel-provider-login', provider, startedAt, accountId),
  fetchCodexManagementPolicy: () => ipcRenderer.invoke('desktop:fetch-codex-management-policy'),
  importCcSwitchRouting: (request: unknown) =>
    ipcRenderer.invoke('desktop:import-cc-switch-routing', request),
  fetchSetupStatus: () => ipcRenderer.invoke('desktop:fetch-setup-status'),
  runEnvironmentSetup: (request: unknown) =>
    ipcRenderer.invoke('desktop:run-environment-setup', request),
  discoverModels: () => ipcRenderer.invoke('desktop:discover-models'),
  fetchCliCompatStatus: () => ipcRenderer.invoke('desktop:fetch-cli-compat-status'),
  installCliCompat: (request: unknown) => ipcRenderer.invoke('desktop:install-cli-compat', request),
  setCliCompatActive: (request: unknown) => ipcRenderer.invoke('desktop:set-cli-compat-active', request),
  fetchOllamaStatus: () => ipcRenderer.invoke('desktop:fetch-ollama-status'),
  runOllamaInstall: () => ipcRenderer.invoke('desktop:run-ollama-install'),
  runOllamaPull: (request: unknown) => ipcRenderer.invoke('desktop:run-ollama-pull', request),
  judgeUrgeWithOllama: (request: unknown) =>
    ipcRenderer.invoke('desktop:judge-urge-with-ollama', request),
  fetchOnboardingStatus: () => ipcRenderer.invoke('desktop:fetch-onboarding-status'),
  fetchGitStatus: (workspacePath: string) => ipcRenderer.invoke('desktop:fetch-git-status', workspacePath),
  fetchGitStatusPreview: (workspacePath: string) =>
    ipcRenderer.invoke('desktop:fetch-git-status-preview', workspacePath),
  setGitStage: (request: unknown) => ipcRenderer.invoke('desktop:set-git-stage', request),
  discardGitChanges: (request: unknown) => ipcRenderer.invoke('desktop:discard-git-changes', request),
  initGitWorkspace: (request: unknown) => ipcRenderer.invoke('desktop:init-git-workspace', request),
  commitGitChanges: (request: unknown) => ipcRenderer.invoke('desktop:commit-git-changes', request),
  pullGitChanges: (request: unknown) => ipcRenderer.invoke('desktop:pull-git-changes', request),
  pushGitChanges: (request: unknown) => ipcRenderer.invoke('desktop:push-git-changes', request),
  commitAllGitChanges: (request: unknown) => ipcRenderer.invoke('desktop:commit-all-git-changes', request),
  fetchGitLog: (request: unknown) => ipcRenderer.invoke('desktop:fetch-git-log', request),
  fetchCommitDiff: (request: unknown) => ipcRenderer.invoke('desktop:fetch-commit-diff', request),
  fetchSlashCommands: (request: unknown) => ipcRenderer.invoke('desktop:fetch-slash-commands', request),
  requestChat: (request: unknown) => ipcRenderer.invoke('desktop:request-chat', request),
  forkProviderSession: (request: unknown) =>
    ipcRenderer.invoke('desktop:fork-provider-session', request),
  getNativeTurnCompletion: (request: unknown) =>
    ipcRenderer.invoke('desktop:get-native-turn-completion', request),
  uploadImageAttachment: (request: unknown) =>
    ipcRenderer.invoke('desktop:upload-image-attachment', request),
  injectChatMessage: (streamId: string, request: unknown) =>
    ipcRenderer.invoke('desktop:inject-chat-message', streamId, request),
  stopChat: (streamId: string, origin?: string) =>
    ipcRenderer.invoke('desktop:stop-chat', streamId, origin),
  listExternalHistory: (request: unknown) =>
    ipcRenderer.invoke('desktop:list-external-history', request),
  getClaudeUsage: (request: unknown) => ipcRenderer.invoke('desktop:claude-usage', request),
  loadExternalSession: (request: unknown) =>
    ipcRenderer.invoke('desktop:load-external-session', request),
  subscribeChatStream: (streamId: string, subscriptionId: string) =>
    ipcRenderer.invoke('desktop:subscribe-chat-stream', streamId, subscriptionId),
  unsubscribeChatStream: (subscriptionId: string) =>
    ipcRenderer.invoke('desktop:unsubscribe-chat-stream', subscriptionId),
  getAttachmentUrl: getAttachmentProtocolUrl,
  getPathForFile: (file: File) => webUtils.getPathForFile(file),

  // ── Remote Monitor ─────────────────────────────────────────────────────────
  startRemoteMonitor: () => ipcRenderer.invoke('desktop:remote-monitor-start'),
  stopRemoteMonitor: () => ipcRenderer.invoke('desktop:remote-monitor-stop'),
  fetchRemoteMonitorStatus: () => ipcRenderer.invoke('desktop:remote-monitor-status'),
  createRemoteDispatchLink: (request: unknown) => ipcRenderer.invoke('desktop:remote-dispatch-create', request),
  revokeRemoteDispatchLink: (id: string) => ipcRenderer.invoke('desktop:remote-dispatch-revoke', id),
  setRemoteDispatchLinkAccess: (request: unknown) =>
    ipcRenderer.invoke('desktop:remote-dispatch-set-access', request),
  listRemoteDispatchLinks: () => ipcRenderer.invoke('desktop:remote-dispatch-list'),

  // ── Music ──────────────────────────────────────────────────────────────────
  fetchMusicLoginStatus: () => ipcRenderer.invoke('desktop:music-login-status'),
  createMusicQrLogin: () => ipcRenderer.invoke('desktop:music-qr-create'),
  checkMusicQrLogin: (key: string) => ipcRenderer.invoke('desktop:music-qr-check', key),
  musicLogout: () => ipcRenderer.invoke('desktop:music-logout'),
  fetchMusicPlaylists: () => ipcRenderer.invoke('desktop:music-playlists'),
  fetchMusicPlaylistTracks: (playlistId: number) =>
    ipcRenderer.invoke('desktop:music-playlist-tracks', playlistId),
  getMusicSongUrl: (songId: number, quality?: string) =>
    ipcRenderer.invoke('desktop:music-song-url', songId, quality),
  recordMusicPlay: (trackId: number) =>
    ipcRenderer.invoke('desktop:music-record-play', trackId),
  fetchMusicExplorePlaylists: (query?: string) =>
    ipcRenderer.invoke('desktop:music-explore', query),

  // ── White Noise ────────────────────────────────────────────────────────────
  fetchWhiteNoiseScenes: () => ipcRenderer.invoke('desktop:whitenoise-scenes'),
  generateWhiteNoiseScene: (prompt: string | null) =>
    ipcRenderer.invoke('desktop:whitenoise-generate', prompt),
  deleteWhiteNoiseScene: (sceneId: string) =>
    ipcRenderer.invoke('desktop:whitenoise-delete', sceneId),
  ensureAmbientAudio: (generator: string, url?: string) =>
    ipcRenderer.invoke('desktop:whitenoise-ensure-audio', generator, url),
  readAmbientAudioBuffer: (generator: string, url?: string) =>
    ipcRenderer.invoke('desktop:whitenoise-read-audio', generator, url) as Promise<ArrayBuffer>,

  // ── File System ───────────────────────────────────────────────────────────
  listStickyNotes: (request: unknown) =>
    ipcRenderer.invoke('desktop:list-sticky-notes', request),
  loadStickyNote: (request: unknown) =>
    ipcRenderer.invoke('desktop:load-sticky-note', request),
  saveStickyNote: (request: unknown) =>
    ipcRenderer.invoke('desktop:save-sticky-note', request),
  searchStickyNotes: (request: unknown) =>
    ipcRenderer.invoke('desktop:search-sticky-notes', request),
  loadStickyNoteVersion: (request: unknown) =>
    ipcRenderer.invoke('desktop:load-sticky-note-version', request),
  restoreStickyNoteVersion: (request: unknown) =>
    ipcRenderer.invoke('desktop:restore-sticky-note-version', request),
  revealStickyNoteLocation: (workspacePath: string) =>
    ipcRenderer.invoke('desktop:reveal-sticky-note-location', workspacePath) as Promise<void>,

  listFiles: (request: unknown) =>
    ipcRenderer.invoke('desktop:list-files', request),
  searchFiles: (request: unknown) =>
    ipcRenderer.invoke('desktop:search-files', request),
  createFile: (request: unknown) =>
    ipcRenderer.invoke('desktop:create-file', request),
  createDirectory: (request: unknown) =>
    ipcRenderer.invoke('desktop:create-directory', request),
  renameEntry: (request: unknown) =>
    ipcRenderer.invoke('desktop:rename-entry', request),
  moveEntry: (request: unknown) =>
    ipcRenderer.invoke('desktop:move-entry', request),
  deleteEntry: (request: unknown) =>
    ipcRenderer.invoke('desktop:delete-entry', request),
  readFile: (request: unknown) =>
    ipcRenderer.invoke('desktop:read-file', request),
  copyFileToClipboard: (request: unknown) =>
    ipcRenderer.invoke('desktop:copy-file-to-clipboard', request),
  prepareImageCopy: (request: unknown) =>
    ipcRenderer.invoke('desktop:prepare-image-copy', request),
  writeFile: (request: unknown) =>
    ipcRenderer.invoke('desktop:write-file', request),
  readNearestTsconfig: (request: unknown) =>
    ipcRenderer.invoke('desktop:read-nearest-tsconfig', request),
  readGitHeadFile: (request: unknown) =>
    ipcRenderer.invoke('desktop:read-git-head-file', request),
  readGitFileLineDiff: (request: unknown) =>
    ipcRenderer.invoke('desktop:read-git-file-line-diff', request),
  watchFile: (request: unknown) =>
    ipcRenderer.invoke('desktop:watch-file', request) as Promise<{
      subscribed: boolean
      reason?: string
    }>,
  unwatchFile: (subscriptionId: string) =>
    ipcRenderer.invoke('desktop:unwatch-file', subscriptionId) as Promise<void>,

  // ── Proxy Stats ───────────────────────────────────────────────────────────
  fetchProxyStats: (since?: number) =>
    ipcRenderer.invoke('desktop:fetch-proxy-stats', since),
  resetProxyStats: () => ipcRenderer.invoke('desktop:reset-proxy-stats'),
  recordProxyStatsEvent: (request: unknown) =>
    ipcRenderer.invoke('desktop:record-proxy-stats-event', request),
  fetchTurnWasteLedger: (sinceDay?: string) => ipcRenderer.invoke('desktop:turn-waste-ledger', sinceDay),
  recordTurnWaste: (request: unknown) => ipcRenderer.invoke('desktop:record-turn-waste', request),

  // ── Weather ──────────────────────────────────────────────────────────────
  fetchWeather: (city?: string) =>
    ipcRenderer.invoke('desktop:fetch-weather', city),
  searchCities: (query: string) =>
    ipcRenderer.invoke('desktop:search-cities', query),

  // ── Crash Logging ─────────────────────────────────────────────────────────
  logError: (level: string, message: string, meta?: unknown) =>
    ipcRenderer.invoke('crash-log:write', level, message, meta),

  // ── App Update ──────────────────────────────────────────────────────────
  ...(process.argv.includes('--can-schedule-launch') ? {
    syncProjectLaunch: (times: string[]) => ipcRenderer.invoke('desktop:project-launch', times) as Promise<void>,
  } : {}),
  getAppVersion: () => ipcRenderer.invoke('desktop:get-app-version') as Promise<string>,
  checkForUpdate: () => ipcRenderer.invoke('desktop:check-for-update'),
  downloadUpdate: (assetUrl: string) =>
    ipcRenderer.invoke('desktop:download-update', assetUrl) as Promise<string>,
  installUpdate: (assetPath: string) =>
    ipcRenderer.invoke('desktop:install-update', assetPath) as Promise<void>,
  clearUserData: () =>
    ipcRenderer.invoke('desktop:clear-user-data') as Promise<void>,
  onUpdateDownloadProgress: (listener: (progress: number) => void) => {
    const handler = (_event: IpcRendererEvent, progress: number) => {
      listener(progress)
    }
    ipcRenderer.on('update:download-progress', handler)
    return () => {
      ipcRenderer.removeListener('update:download-progress', handler)
    }
  },
})

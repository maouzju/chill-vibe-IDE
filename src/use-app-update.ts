import { isNewerVersion } from '../shared/update-version'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  checkForUpdate, downloadUpdate, getAppVersion, installUpdate, onUpdateDownloadProgress,
  type UpdateCheckResult,
} from './api'

// The update banner used to show one generic sentence for every failure, so a stalled
// download and a missing release asset looked identical and there was nothing to act on.
// IPC wraps the real message in "Error invoking remote method '…': Error: …" — strip that
// scaffolding so the user sees the actual reason.
const describeUpdateDownloadError = (error: unknown) => {
  const raw = error instanceof Error ? error.message : String(error)
  const unwrapped = raw.replace(/^Error invoking remote method '[^']*':\s*/, '')
  return unwrapped.replace(/^(?:Error|Uncaught \w*Error):\s*/, '').trim() || raw
}

const checkInterval = 4 * 60 * 60 * 1000
const enabledKey = 'chill-vibe.update.reminders'
const dismissedKey = 'chill-vibe.update.dismissed'

function readPreference(key: string) {
  try { return localStorage.getItem(key) } catch { return null }
}

function savePreference(key: string, value: string) {
  try { localStorage.setItem(key, value) } catch { /* Keep the in-memory choice. */ }
}

type Status = 'idle' | 'checking' | 'downloading' | 'ready' | 'installing' | 'no-update' | 'error'

function updateHighlights(notes?: string) {
  return (notes ?? '').slice(0, 32000).split(/\r?\n/)
    .map(line => line.trim().replace(/^(?:#{1,6}|[-*+]|\d+[.)])\s+/, '')
      .replace(/\*\*|`/g, '').replace(/!?\[([^\]]*)\]\([^)]+\)/g, '$1').trim())
    .filter(line => line && !/^(?:v?\d+\.\d+\.\d+|更新内容|更新说明|What's Changed|Full Changelog:.*)$/i.test(line))
}

export function useAppUpdate() {
  const [appVersion, setAppVersion] = useState('')
  const [updateStatus, setUpdateStatus] = useState<Status>('idle')
  const [updateResult, setUpdateResult] = useState<UpdateCheckResult | null>(null)
  const [downloadProgress, setDownloadProgress] = useState(0)
  const [updateDownloadError, setUpdateDownloadError] = useState<string | null>(null)
  const [remindersEnabled, setEnabled] = useState(() => readPreference(enabledKey) !== 'off')
  const [dismissed, setDismissed] = useState(() => readPreference(dismissedKey))
  const ready = useRef<{ url: string; path: string } | null>(null)
  const operation = useRef<symbol | null>(null)
  const nextCheck = useRef(0)
  const installedVersion = useRef<Promise<string> | null>(null)

  const check = useCallback(async (automatic: boolean) => {
    if (operation.current || (automatic && Date.now() < nextCheck.current)) return
    const token = Symbol('check')
    operation.current = token
    nextCheck.current = Date.now() + checkInterval
    if (!automatic || !ready.current) setUpdateStatus('checking')
    setUpdateDownloadError(null)
    try {
      const [result, installed] = await Promise.all([
        checkForUpdate(), installedVersion.current,
      ])
      if (operation.current !== token) return
      // A failed background probe must not discard an already downloaded installer.
      if (automatic && ready.current && result.error) return
      const current = installed || result.currentVersion
      const newer = result.latestVersion && current && isNewerVersion(result.latestVersion, current)
      setUpdateResult(newer ? result : { ...result, hasUpdate: false })
      if (result.error || !newer || !result.hasUpdate || !result.assetUrl) {
        ready.current = null
        setUpdateStatus(result.error ? 'error' : 'no-update')
        return
      }
      if (result.downloadedPath) {
        ready.current = { url: result.assetUrl, path: result.downloadedPath }
      } else if (result.assetDigest || ready.current?.url !== result.assetUrl) {
        // A digest without a verified path invalidates a stale in-memory ready entry.
        ready.current = null
        setDownloadProgress(0)
        setUpdateStatus('downloading')
        const path = await downloadUpdate(result.assetUrl)
        ready.current = { url: result.assetUrl, path }
      }
      setUpdateStatus('ready')
    } catch (error) {
      if (operation.current !== token || (automatic && ready.current)) return
      setUpdateDownloadError(describeUpdateDownloadError(error))
      setUpdateStatus('error')
    } finally {
      if (operation.current === token) operation.current = null
    }
  }, [])

  const canCheckForUpdates = typeof window !== 'undefined' && typeof window.electronAPI?.checkForUpdate === 'function'
  useEffect(() => {
    if (!canCheckForUpdates) return
    installedVersion.current ??= getAppVersion().catch(() => '')
    void installedVersion.current.then(setAppVersion)
    const unsubscribe = onUpdateDownloadProgress(setDownloadProgress)
    let timer: number
    const refresh = () => {
      void check(true)
      window.clearTimeout(timer)
      const remaining = nextCheck.current - Date.now()
      timer = window.setTimeout(refresh, remaining > 0 ? Math.min(remaining, checkInterval) : checkInterval)
    }
    refresh()
    window.addEventListener('focus', refresh)
    document.addEventListener('visibilitychange', refresh)
    return () => {
      unsubscribe()
      window.clearTimeout(timer)
      window.removeEventListener('focus', refresh)
      document.removeEventListener('visibilitychange', refresh)
    }
  }, [canCheckForUpdates, check])

  const version = updateResult?.hasUpdate && updateResult.assetUrl && !updateResult.error
    ? updateResult.latestVersion : undefined
  return {
    highlights: useMemo(() => updateHighlights(updateResult?.releaseNotes), [updateResult?.releaseNotes]),
    canCheckForUpdates, appVersion, updateStatus, updateResult, downloadProgress, updateDownloadError, remindersEnabled,
    reminderVersion: remindersEnabled && version !== dismissed && updateStatus !== 'installing' ? version : undefined,
    dismissReminder() {
      if (!version) return
      setDismissed(version)
      savePreference(dismissedKey, version)
    },
    setRemindersEnabled(enabled: boolean) {
      setEnabled(enabled)
      savePreference(enabledKey, enabled ? 'on' : 'off')
    },
    handleCheckForUpdate: () => { void check(false) },
    handleInstallUpdate() {
      // A slow background check must not swallow clicks on the ready installer.
      // Taking its token also prevents a late result from starting another download.
      if (!ready.current) return
      const { path } = ready.current
      ready.current = null
      operation.current = Symbol('install')
      setUpdateStatus('installing')
      void installUpdate(path).catch(() => {
        operation.current = null
        setUpdateStatus('error')
      })
    },
  }
}

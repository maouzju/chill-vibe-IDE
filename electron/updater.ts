import fs from 'fs'
import { writeFile } from 'node:fs/promises'
import path from 'path'
import { app, BrowserWindow, net, shell } from 'electron'

import {
  checkForUpdateWithFallback,
  buildWindowsZipReplaceScript,
  encodePowerShellScriptUtf8Bom,
  downloadWithResume,
  resolveDownloadedAssetStrategy,
  runUpdateExitSequence,
  isAllowedUpdateDownloadUrl,
  matchesReleaseDigest,
  isDownloadedAssetPathAllowed,
  createUpdateInstallGate,
  type UpdateCheckResult,
} from './updater-core.js'
import { launchDetachedPowerShellScriptFile } from './updater-launch.js'

export type { UpdateCheckResult } from './updater-core.js'
export {
  parseVersionTag,
  isNewerVersion,
  selectPlatformAsset,
  parseReleaseResponse,
  classifyDownloadedAsset,
  resolveDownloadedAssetStrategy,
  buildWindowsZipReplaceScript,
  encodePowerShellScriptUtf8Bom,
  createUpdateInstallGate,
} from './updater-core.js'

const UPDATE_WAIT_TIMEOUT_SECONDS = 30

const launchWindowsZipUpdateJob = async (assetPath: string) => {
  if (!app.isPackaged) {
    throw new Error('Automatic zip updates are only supported in packaged builds.')
  }

  const targetDir = path.dirname(process.execPath)
  const executablePath = process.execPath
  const jobRoot = path.join(app.getPath('temp'), `chill-vibe-update-${Date.now()}`)
  const stagingDir = path.join(jobRoot, 'extract')
  const scriptPath = path.join(jobRoot, 'apply-update.ps1')
  const logPath = path.join(jobRoot, 'apply-update.log')
  const spawnErrorPath = path.join(jobRoot, 'launcher-error.log')

  await fs.promises.mkdir(jobRoot, { recursive: true })
  await writeFile(logPath, '')
  await writeFile(
    scriptPath,
    encodePowerShellScriptUtf8Bom(
      buildWindowsZipReplaceScript({
        processId: process.pid,
        assetPath,
        targetDir,
        executablePath,
        stagingDir,
        logPath,
        waitTimeoutSeconds: UPDATE_WAIT_TIMEOUT_SECONDS,
      }),
    ),
  )

  // stdio is 'ignore' inside the launcher — we rely on the PowerShell script's
  // own Write-Log calls into apply-update.log for diagnostics. Any failure to
  // even spawn PS is surfaced as an exception we log to launcher-error.log.
  try {
    await launchDetachedPowerShellScriptFile({ scriptPath })
  } catch (error) {
    const message = error instanceof Error ? `${error.name}: ${error.message}` : String(error)
    fs.appendFileSync(spawnErrorPath, `[launcher] Failed to spawn update PowerShell job: ${message}\n`)
    throw error
  }
}

const openDownloadedAsset = async (assetPath: string) => {
  const openError = await shell.openPath(assetPath)

  if (openError) {
    throw new Error(openError)
  }
}

export async function checkForUpdate(): Promise<UpdateCheckResult> {
  const result = await checkForUpdateWithFallback({
    currentVersion: app.getVersion(),
    platform: process.platform,
    fetch: (url, options) => net.fetch(url, options),
  })
  if (result.assetUrl && result.assetDigest) {
    const file = updateFilePath(result.assetUrl)
    if (await matchesReleaseDigest(file, result.assetDigest)) {
      downloadedAssetPaths.add(file)
      return { ...result, downloadedPath: file }
    }
    downloadedAssetPaths.delete(file)
  }
  return result
}

// One in-flight download per asset URL. Re-checking for updates while a download is
// still running used to start a second stream writing the same temp path, which could
// interleave two payloads into one corrupt archive.
//
// 症状: 更新卡住后，重开设置页、再点「检查更新」都毫无反应 —— 进度条停在同一个数字。
// 根因: 去重表存的是裸 promise，而下载当时没有超时，所以一个挂死的 promise 会被无限期
//       复用；后来的调用者拿到的是同一个永不 settle 的对象，连自己的 onProgress 都没接上。
// 被否决的替代: 「点检查更新就丢弃旧下载」—— 那会让每次点击都从 0 重下 160MB。
//       正确做法是让下载本身一定会 settle（见 downloadWithResume 的停滞检测），
//       去重表只负责把进度广播给所有订阅者。
type InFlightDownload = {
  promise: Promise<string>
  listeners: Set<(percent: number) => void>
}

const inFlightDownloads = new Map<string, InFlightDownload>()
// Only paths produced by this process's verified downloader may be installed.
// Renderer-provided arbitrary paths must never reach shell.openPath or the replace job.
const downloadedAssetPaths = new Set<string>()
const updateInstallGate = createUpdateInstallGate()

const iterateResponseBody = (body: ReadableStream<Uint8Array>) => {
  const reader = body.getReader()

  return (async function* () {
    for (;;) {
      const { done, value } = await reader.read()

      if (done) {
        return
      }

      if (value) {
        yield value
      }
    }
  })()
}

const updateFilePath = (assetUrl: string) =>
  path.join(app.getPath('temp'), path.basename(new URL(assetUrl).pathname))

const runDownload = async (assetUrl: string, onProgress: (percent: number) => void) => {
  const destPath = updateFilePath(assetUrl)

  return downloadWithResume({
    destPath,
    onProgress,
    fetchRange: async (rangeStart, signal) => {
      const headers: Record<string, string> = { 'User-Agent': 'chill-vibe-ide' }

      if (rangeStart > 0) {
        headers.Range = `bytes=${rangeStart}-`
      }

      const response = await net.fetch(assetUrl, { headers, signal })

      // 416 and other non-2xx replies are never read by the caller. Handing back a
      // reader-locked stream nobody drains leaks one connection per attempt, so
      // release it here instead — `getReader()` below locks the body for good.
      if (!response.ok) {
        await response.body?.cancel().catch(() => undefined)

        return {
          ok: false,
          status: response.status,
          headers: response.headers,
          body: null,
        }
      }

      return {
        ok: true,
        status: response.status,
        headers: response.headers,
        body: response.body ? iterateResponseBody(response.body) : null,
      }
    },
  })
}

export async function downloadUpdate(
  assetUrl: string,
  onProgress: (percent: number) => void,
): Promise<string> {
  // 下载出来的路径会进 installUpdate 的白名单，所以来源必须在这里卡死。
  if (!isAllowedUpdateDownloadUrl(assetUrl, app.getVersion())) {
    throw new Error('Expected an official asset for a newer release.')
  }

  const existing = inFlightDownloads.get(assetUrl)

  if (existing) {
    existing.listeners.add(onProgress)

    try {
      const result = await existing.promise
      downloadedAssetPaths.add(path.resolve(result))
      return result
    } finally {
      existing.listeners.delete(onProgress)
    }
  }

  const listeners = new Set<(percent: number) => void>([onProgress])
  const entry: InFlightDownload = {
    listeners,
    promise: runDownload(assetUrl, (percent) => {
      for (const listener of listeners) {
        listener(percent)
      }
    }).finally(() => {
      inFlightDownloads.delete(assetUrl)
    }),
  }

  inFlightDownloads.set(assetUrl, entry)

  const result = await entry.promise
  downloadedAssetPaths.add(path.resolve(result))
  return result
}

// Force-shutdown helper that bypasses the `before-quit` preventDefault guard in
// main.ts — that guard is necessary for normal quit (state flush), but during an
// update the PowerShell job is actively polling our PID and must see us exit.
// We briefly notify the renderer to flush state, then call `app.exit(0)`
// (which does NOT fire `before-quit`/`will-quit`) as a hard fallback.
//
// Because `will-quit` never runs, the run sentinel would stay at cleanExit=false and
// the crash guard would resurrect the *old* build mid-update — see the decision
// comment on `runUpdateExitSequence` in updater-core.ts. `markCleanExit` is what
// closes that hole, and the sequencing (mark strictly before exit) is pinned by
// tests/updater.test.ts.
const forceExitForUpdate = (markCleanExit: () => void) => {
  runUpdateExitSequence(
    {
      // Best-effort: let renderers flush before we hard-exit. We intentionally do
      // not await an ACK — the PowerShell job is waiting on our PID and we cannot
      // risk blocking on a renderer that never replies.
      flushRenderers: () => {
        for (const win of BrowserWindow.getAllWindows()) {
          if (!win.isDestroyed()) {
            win.webContents.send('app:flush-state-before-quit')
          }
        }
      },
      markCleanExit,
      exit: () => app.exit(0),
      // If exit somehow throws, fall back to process.exit so the PID releases.
      hardExit: () => process.exit(0),
    },
    (callback, delayMs) => {
      setTimeout(callback, delayMs)
    },
  )
}

export type InstallUpdateHooks = {
  /** Records this shutdown as intentional so the crash relaunch guard stands down. */
  markCleanExit?: () => void
}

export async function installUpdate(
  assetPath: string,
  { markCleanExit = () => {} }: InstallUpdateHooks = {},
): Promise<void> {
  const normalizedAssetPath = path.resolve(assetPath)
  const allowExternalTestAsset = process.env.CHILL_VIBE_ALLOW_EXTERNAL_UPDATE_PATH === '1'
  if (!allowExternalTestAsset && !isDownloadedAssetPathAllowed(normalizedAssetPath, downloadedAssetPaths)) {
    throw new Error('Update package was not downloaded by this application session.')
  }

  // Fail while the app is still alive and can show the error, rather than exiting
  // and letting the detached job discover the missing package with nobody watching.
  const stats = await fs.promises.stat(normalizedAssetPath).catch(() => null)

  if (!stats || stats.size <= 0) {
    throw new Error(`Update package is missing or empty: ${normalizedAssetPath}`)
  }

  if (!updateInstallGate.tryAcquire()) {
    throw new Error('An update installation is already in progress.')
  }

  let keepGate = false

  try {
    const strategy = resolveDownloadedAssetStrategy(process.platform, normalizedAssetPath)

    if (strategy === 'replace-app-folder') {
      await launchWindowsZipUpdateJob(normalizedAssetPath)
      keepGate = true
      forceExitForUpdate(markCleanExit)
      return
    }

    await openDownloadedAsset(normalizedAssetPath)
    keepGate = true
    forceExitForUpdate(markCleanExit)
  } finally {
    if (!keepGate) {
      updateInstallGate.release()
    }
  }
}

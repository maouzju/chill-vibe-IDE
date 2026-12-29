// Pure updater logic — no Electron dependencies so this module is importable from tests.

import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { lstat, open, rename, rm, stat } from 'node:fs/promises'
import { isNewerVersion, parseVersionTag } from '../shared/update-version.ts'

export { isNewerVersion, parseVersionTag }

export type UpdateCheckResult = {
  hasUpdate: boolean
  currentVersion: string
  latestVersion?: string
  assetUrl?: string
  assetDigest?: string
  downloadedPath?: string
  releaseNotes?: string
  htmlUrl?: string
  error?: string
}

export type GitHubAsset = {
  name: string
  browser_download_url: string
  digest?: string | null
}

export type GitHubRelease = {
  tag_name: string
  body?: string
  html_url?: string
  assets: GitHubAsset[]
}

const isOfficialReleaseUrl = (url: URL) =>
  url.origin === 'https://github.com' && !url.username && !url.password && !url.search && !url.hash

/** 版本只取可信响应最终 URL，HTML 中的其它发布链接不是版本依据。 */
export function parseReleasePageHtml(html: string, pageUrl: string): GitHubRelease | null {
  // Electron 36 实测 net.fetch 的 Response.url 为空；仅此时使用官方页面 canonical。
  if (!pageUrl) {
    const canonical = html.match(/<link\b[^>]*\brel=["']canonical["'][^>]*>/i)?.[0]
    const ogUrl = html.match(/<meta\b[^>]*\bproperty=["']og:url["'][^>]*>/i)?.[0]
    const declaredUrl = canonical?.match(/\bhref=["']([^"']+)["']/i)?.[1] ?? ogUrl?.match(/\bcontent=["']([^"']+)["']/i)?.[1]
    try {
      pageUrl = declaredUrl ? new URL(declaredUrl, 'https://github.com').toString() : ''
    } catch {
      return null
    }
  }
  let page: URL
  try {
    page = new URL(pageUrl)
  } catch {
    return null
  }
  const tagPrefix = `/${GITHUB_REPO}/releases/tag/`
  if (!isOfficialReleaseUrl(page) || !page.pathname.startsWith(tagPrefix)) return null
  const tag = page.pathname.slice(tagPrefix.length)
  if (!parseVersionTag(tag)) return null
  const assets: GitHubAsset[] = []
  const seen = new Set<string>()
  const pattern = /\bhref\s*=\s*["']([^"']+)["']/gi
  for (const match of html.matchAll(pattern)) {
    try {
      const url = new URL(match[1], 'https://github.com')
      if (!isOfficialReleaseUrl(url)) continue
      const prefix = `/${GITHUB_REPO}/releases/download/${tag}/`
      if (!url.pathname.startsWith(prefix)) continue
      const href = url.toString()
      const name = decodeURIComponent(url.pathname.slice(prefix.length))
      // eslint-disable-next-line no-control-regex -- reject control characters in archive names
      if (!name || /[\\/\x00-\x1f]/.test(name) || seen.has(href)) continue
      seen.add(href)
      assets.push({ name, browser_download_url: href })
    } catch {
      // 不跟随格式异常的附件链接。
    }
  }
  // Only the release body is user-facing. Never render the page or follow links from it.
  const notes = extractMarkdownBody(html)
  const body = notes?.replace(/<\/(?:li|p|h[1-6])>|<br\s*\/?>/gi, '\n')
    .replace(/<[^>]*>/g, '')
    .replace(/&(#x[0-9a-f]+|#\d+|quot|#39|apos|lt|gt|amp|nbsp);/gi, (entity, code: string) => {
      switch (code.toLowerCase()) {
        case 'quot': return '"'
        case 'lt': return '<'
        case 'gt': return '>'
        case 'amp': return '&'
        case 'nbsp': return ' '
        case 'apos': case '#39': return "'"
      }
      const numeric = code.toLowerCase().startsWith('#x') ? Number.parseInt(code.slice(2), 16) : Number.parseInt(code.slice(1), 10)
      return Number.isFinite(numeric) && numeric >= 0 && numeric <= 0x10ffff ? String.fromCodePoint(numeric) : entity
    })
    .trim()
  return { tag_name: tag, html_url: page.toString(), assets, ...(body ? { body } : {}) }
}

// 2026-12-29：GitHub 渲染的说明里可能含嵌套 div（markdown-alert / 原始 HTML），
// 非贪婪正则会在第一个 </div> 截断后续说明；按 div 深度配平取完整的 markdown-body。
const extractMarkdownBody = (html: string): string | undefined => {
  const open = /<div\b[^>]*\bclass="[^"]*\bmarkdown-body\b[^"]*"[^>]*>/i.exec(html)
  if (!open) return undefined
  const start = open.index + open[0].length
  const tags = /<(\/?)div\b[^>]*>/gi
  tags.lastIndex = start
  let depth = 1
  let match: RegExpExecArray | null
  while ((match = tags.exec(html))) {
    depth += match[1] ? -1 : 1
    if (depth === 0) return html.slice(start, match.index)
  }
  return undefined
}

export type DownloadedAssetKind = 'zip' | 'installer' | 'disk-image' | 'unknown'
export type DownloadedAssetStrategy = 'replace-app-folder' | 'shell-open'

export const GITHUB_REPO = 'maouzju/chill-vibe-IDE'
export const GITHUB_API_URL = `https://api.github.com/repos/${GITHUB_REPO}/releases/latest`
export const GITHUB_RELEASE_PAGE_URL = `https://github.com/${GITHUB_REPO}/releases/latest`
export const CHECK_TIMEOUT_MS = 15_000

type UpdateCheckFetch = (
  url: string,
  options: { headers: Record<string, string>; signal: AbortSignal },
) => Promise<Pick<Response, 'ok' | 'status' | 'url' | 'text'>>

const isGitHubRelease = (value: unknown): value is GitHubRelease => {
  if (!value || typeof value !== 'object') return false
  const release = value as Partial<GitHubRelease>
  return typeof release.tag_name === 'string' && parseVersionTag(release.tag_name) !== null &&
    (release.body === undefined || typeof release.body === 'string') &&
    (release.html_url === undefined || typeof release.html_url === 'string') &&
    Array.isArray(release.assets) && release.assets.every((asset) =>
      asset && typeof asset.name === 'string' && typeof asset.browser_download_url === 'string',
    )
}

// 症状：检查更新失败，即使官方网页与 ZIP 仍可访问。
// 根因：2026-09-09 实测共享出口 API 403 限流；网页的附件又由 expanded_assets 懒加载。
// 不加用户 token 或第三方镜像：固定官方页面回退即可，见 automatic-updater-reliability。
export async function checkForUpdateWithFallback({
  currentVersion,
  platform,
  fetch: fetchRelease,
  timeoutMs = CHECK_TIMEOUT_MS,
}: {
  currentVersion: string
  platform: string
  fetch: UpdateCheckFetch
  timeoutMs?: number
}): Promise<UpdateCheckResult> {
  const request = async (url: string, accept: string) => {
    const controller = new AbortController()
    let timer: ReturnType<typeof setTimeout> | undefined
    const timeout = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => {
        reject(new Error(`Update check timed out after ${timeoutMs}ms.`))
        controller.abort()
      }, timeoutMs)
    })
    try {
      return await Promise.race([
        (async () => {
          const response = await fetchRelease(url, {
            headers: { 'User-Agent': 'chill-vibe-ide', Accept: accept },
            signal: controller.signal,
          })
          if (!response.ok) throw new Error(`GitHub responded with ${response.status} (${url}).`)
          return { url: response.url, text: await response.text() }
        })(),
        timeout,
      ])
    } finally {
      clearTimeout(timer)
      controller.abort()
    }
  }
  const describeError = (error: unknown) => error instanceof Error ? error.message : String(error)

  try {
    const response = await request(GITHUB_API_URL, 'application/vnd.github.v3+json')
    const release: unknown = JSON.parse(response.text)
    if (!isGitHubRelease(release)) throw new Error('Invalid GitHub release response.')
    return parseReleaseResponse(release, currentVersion, platform)
  } catch (apiError) {
    try {
      const response = await request(GITHUB_RELEASE_PAGE_URL, 'text/html')
      const release = parseReleasePageHtml(response.text, response.url)
      if (!release) throw new Error('Could not identify the latest stable GitHub release.')
      const parsed = parseReleaseResponse(release, currentVersion, platform)
      if (!parsed.hasUpdate || parsed.assetUrl) return parsed

      const assetsUrl = `https://github.com/${GITHUB_REPO}/releases/expanded_assets/${release.tag_name}`
      const assets = await request(assetsUrl, 'text/html')
      if (assets.url && assets.url !== assetsUrl) throw new Error('Unexpected GitHub release assets redirect.')
      release.assets = parseReleasePageHtml(assets.text, release.html_url!)!.assets
      return parseReleaseResponse(release, currentVersion, platform)
    } catch (fallbackError) {
      return {
        hasUpdate: false,
        currentVersion,
        error: `${describeError(apiError)}; fallback: ${describeError(fallbackError)}`,
      }
    }
  }
}

export function classifyDownloadedAsset(assetPath: string): DownloadedAssetKind {
  const normalized = assetPath.trim().toLowerCase()

  if (normalized.endsWith('.zip')) {
    return 'zip'
  }

  if (normalized.endsWith('.exe') || normalized.endsWith('.msi')) {
    return 'installer'
  }

  if (normalized.endsWith('.dmg') || normalized.endsWith('.pkg')) {
    return 'disk-image'
  }

  return 'unknown'
}

export function resolveDownloadedAssetStrategy(
  platform: string,
  assetPath: string,
): DownloadedAssetStrategy {
  const kind = classifyDownloadedAsset(assetPath)

  if (platform === 'win32' && kind === 'zip') {
    return 'replace-app-folder'
  }

  return 'shell-open'
}

// 症状：downloadUpdate 接受渲染端给的任意 URL，下载完即进 installUpdate 的路径白名单，
//       「先下载后安装」就能用任意包替换安装目录（2026-11-20 审查）。
// 只校验入口 URL：官方仓库 /releases/download/<tag>/<file>。不校验 302 之后的最终地址 ——
// 跳转由 github.com 自己发（objects./release-assets.githubusercontent.com，域名 GitHub 改过），
// 卡死 CDN 域名只会让将来的更新失效；Electron 36 的 Response.url 实测也常为空。
// owner/repo 大小写不敏感：GitHub 路径本身如此，API 返回的大小写不由我们决定。
const normalizeVersionDigits = (version: string) => version.split('.').map(Number).join('.')

export function isAllowedUpdateDownloadUrl(assetUrl: string, currentVersion: string, expectedVersion?: string): boolean {
  let url: URL
  try {
    url = new URL(assetUrl)
  } catch {
    return false
  }

  if (!isOfficialReleaseUrl(url)) return false

  const segments = url.pathname.split('/')
  // ['', owner, repo, 'releases', 'download', tag, file]
  if (segments.length !== 7 || segments[0] !== '') return false
  const [, owner, repo, releases, download, tag, file] = segments
  let filename: string
  try {
    filename = decodeURIComponent(file)
  } catch {
    return false
  }
  // A newer release can accidentally carry a previous build. Unversioned names rely on the tag.
  // 整段点分数字（含四段）都算版本标记；按数值比较，避免前导零把同一版本判成不一致。
  const versions = filename.match(/\d+(?:\.\d+){2,}/g) ?? []
  const tagVersion = parseVersionTag(tag)
  const normalizedTag = tagVersion === null ? null : normalizeVersionDigits(tagVersion)
  return (
    `${owner}/${repo}`.toLowerCase() === GITHUB_REPO.toLowerCase() &&
    releases === 'releases' &&
    download === 'download' &&
    isNewerVersion(tag, currentVersion) &&
    normalizedTag !== null &&
    (!expectedVersion || normalizedTag === normalizeVersionDigits(expectedVersion)) &&
    Boolean(filename) && !/[\\/]/.test(filename) &&
    versions.every(version => normalizeVersionDigits(version) === normalizedTag)
  )
}

const isReleaseDigest = (value: unknown): value is string =>
  typeof value === 'string' && /^sha256:[a-f0-9]{64}$/.test(value)

// 重启后不能凭临时文件名恢复安装权限。只复用与官方发布摘要匹配的包。
export async function matchesReleaseDigest(file: string, digest?: string): Promise<boolean> {
  if (!isReleaseDigest(digest)) return false
  try {
    if (!(await lstat(file)).isFile()) return false
    const hash = createHash('sha256')
    for await (const chunk of createReadStream(file)) hash.update(chunk)
    return digest === 'sha256:' + hash.digest('hex')
  } catch {
    return false
  }
}

export function isDownloadedAssetPathAllowed(
  assetPath: string,
  allowedPaths: ReadonlySet<string>,
): boolean {
  return allowedPaths.has(assetPath)
}

/**
 * 进程级更新安装闸门：同一时间只允许一个 PowerShell 替换作业。
 * 两次点击若并发启动两个作业，较快的作业会先拉起 IDE，而另一个仍在解包，
 * 用户就会看到“还没解包完就重启”。
 */
export type UpdateInstallGate = {
  tryAcquire: () => boolean
  release: () => void
  isAcquired: () => boolean
}

export const createUpdateInstallGate = (): UpdateInstallGate => {
  let acquired = false
  return {
    tryAcquire: () => {
      if (acquired) return false
      acquired = true
      return true
    },
    release: () => {
      acquired = false
    },
    isAcquired: () => acquired,
  }
}

export type DownloadResponseLike = {
  ok: boolean
  status: number
  headers: { get(name: string): string | null }
  body: AsyncIterable<Uint8Array> | null
}

export type ResumableDownloadParams = {
  destPath: string
  fetchRange: (rangeStart: number, signal: AbortSignal) => Promise<DownloadResponseLike>
  onProgress?: (percent: number) => void
  maxAttempts?: number
  stallTimeoutMs?: number
  retryDelayMs?: (attempt: number) => number
  sleep?: (ms: number) => Promise<void>
}

export const DEFAULT_DOWNLOAD_MAX_ATTEMPTS = 6
export const DEFAULT_DOWNLOAD_STALL_TIMEOUT_MS = 45_000

const HTTP_PARTIAL_CONTENT = 206
const HTTP_RANGE_NOT_SATISFIABLE = 416
const CONSUMER_UNWIND_TIMEOUT_MS = 2_000
const MAX_RESUME_RESETS = 2

class NonRetryableDownloadError extends Error {}

const defaultRetryDelayMs = (attempt: number) => Math.min(20_000, 1_000 * 2 ** (attempt - 1))
const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

const statSizeOrZero = async (filePath: string) => {
  const stats = await stat(filePath).catch(() => null)
  return stats?.isFile() ? stats.size : 0
}

// `bytes 6-10/11` -> { start: 6, total: 11 }
const parseContentRange = (value: string | null) => {
  const match = /^bytes\s+(\d+)-(\d+)\/(\d+|\*)$/i.exec((value ?? '').trim())

  if (!match) {
    return null
  }

  return {
    start: Number(match[1]),
    total: match[3] === '*' ? 0 : Number(match[3]),
  }
}

// 症状: 「更新完全更不了」—— 进度条停在 14% 再也不动，不报错、不重试，重开设置页
//       仍是同一个死进度；用户连着多个版本都更不上去。
// 根因 (2026-08-22): 下载走 net.fetch 且没有任何超时。GitHub 的资产实际托管在
//       objects.githubusercontent.com，弱网下 TCP 会静默断掉而不发 FIN —— 此时
//       reader.read() 永远不 resolve，整条 promise 挂死，UI 的 downloading 状态没有
//       任何出口。160MB 的包在这种链路上几乎必然中途断，一次全量重下也救不回来。
// 被否决的替代:
//   - 「只加一个总超时」: 大包在慢网下本来就要几分钟，总超时不是把慢网误杀就是形同虚设；
//     真正的判据是「多久没有新字节进来」。
//   - 「失败就整包重下」: 每次都从 0 开始，弱网下永远追不完 —— 必须用 Range 续传，
//     并把 .part 留到下一次运行继续啃。
export async function downloadWithResume({
  destPath,
  fetchRange,
  onProgress,
  maxAttempts = DEFAULT_DOWNLOAD_MAX_ATTEMPTS,
  stallTimeoutMs = DEFAULT_DOWNLOAD_STALL_TIMEOUT_MS,
  retryDelayMs = defaultRetryDelayMs,
  sleep = defaultSleep,
}: ResumableDownloadParams): Promise<string> {
  const partPath = `${destPath}.part`
  let lastError: unknown = new Error('Update download did not run.')
  let resumeResets = 0

  // Discarding a stale/unusable .part is bookkeeping, not a failed download, so it
  // refunds the attempt it happened on. Bounded, because a server that rejects every
  // offset we send would otherwise spin here forever.
  const consumeResumeReset = (attempt: number) => {
    resumeResets += 1
    return resumeResets <= MAX_RESUME_RESETS ? attempt - 1 : attempt
  }

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    const alreadyOnDisk = await statSizeOrZero(partPath)
    const controller = new AbortController()
    let stallTimer: ReturnType<typeof setTimeout> | undefined
    let rejectStalled: ((error: Error) => void) | undefined
    const stalled = new Promise<never>((_resolve, reject) => {
      rejectStalled = reject
    })
    let consumePromise: Promise<void> | null = null

    const armStallTimer = () => {
      if (stallTimer) {
        clearTimeout(stallTimer)
      }

      stallTimer = setTimeout(() => {
        // Reject before aborting so the stall diagnosis wins the race against the
        // generic "aborted" error the abort itself raises inside the body stream.
        rejectStalled?.(
          new Error(`Update download stalled: no data received for ${stallTimeoutMs}ms.`),
        )
        try {
          controller.abort()
        } catch {
          // The socket is already gone; nothing left to cancel.
        }
      }, stallTimeoutMs)
      stallTimer.unref?.()
    }

    try {
      // The watchdog has to cover the connect/response-header phase too, not just the
      // body: on a blocked route the fetch() itself never settles, and a timer that
      // only starts once the body arrives would never fire at all.
      armStallTimer()

      const response = await Promise.race([fetchRange(alreadyOnDisk, controller.signal), stalled])

      if (response.status === HTTP_RANGE_NOT_SATISFIABLE) {
        // Our leftover .part no longer lines up with the asset on the server.
        // Clearing it is bookkeeping, not a failed download — don't spend an attempt.
        attempt = consumeResumeReset(attempt)
        await rm(partPath, { force: true })
        lastError = new Error('Resume offset rejected by the server; restarting from zero.')
        continue
      }

      if (!response.ok) {
        // 4xx/5xx here means the release asset itself is wrong or gone — retrying
        // the exact same URL cannot fix it, and burning six attempts only delays
        // the error the user needs to see.
        throw new NonRetryableDownloadError(`Download failed: HTTP ${response.status}`)
      }

      if (!response.body) {
        throw new Error('Download failed: no response body')
      }

      const isPartial = response.status === HTTP_PARTIAL_CONTENT
      const contentRange = isPartial ? parseContentRange(response.headers.get('content-range')) : null
      const resumeAligned = contentRange !== null && contentRange.start === alreadyOnDisk

      // 症状: 更新后应用打不开，而下载这一侧报告「校验通过」。
      // 根因: 206 说「这是文件的一部分」，Content-Length 只描述这一段。若 Content-Range
      //       缺失或对不上我们的偏移（代理改写/丢头），旧代码会退化成「当 200 处理」:
      //       截断重写 .part，却拿这一段的长度当整包长度 —— received === totalBytes
      //       恰好成立，一个只含尾段的档案就被 rename 成正式包交给安装脚本。
      // 被否决的替代: 「按 200 处理但保留 .part」—— 那是把两份不同偏移的字节拼在一起，
      //       比截断更隐蔽。对不齐时唯一安全的动作是丢掉本地残片重新开始。
      if (isPartial && !resumeAligned) {
        attempt = consumeResumeReset(attempt)
        await rm(partPath, { force: true })
        lastError = new Error(
          'Server returned a partial body that does not line up with the local resume offset; restarting from zero.',
        )
        continue
      }

      // Only append when the server actually honoured our offset. A proxy that
      // ignores Range replies 200 with the whole file, and appending that would
      // splice two copies together into a corrupt archive.
      const appending = resumeAligned && alreadyOnDisk > 0
      const totalBytes = resumeAligned
        ? contentRange.total
        : Number(response.headers.get('content-length') ?? 0)

      let received = appending ? alreadyOnDisk : 0

      // Every chunk is awaited straight into the file handle instead of going through
      // a write stream. A stream buffers, and pipeline() *destroys* that buffer on
      // error — which silently threw away everything downloaded so far and left a
      // 0-byte .part, so the next attempt always restarted from offset 0.
      const consume = async () => {
        const handle = await open(partPath, appending ? 'a' : 'w')

        try {
          armStallTimer()

          for await (const chunk of response.body as AsyncIterable<Uint8Array>) {
            armStallTimer()
            await handle.write(chunk)
            received += chunk.byteLength

            if (totalBytes > 0) {
              onProgress?.(Math.min(100, Math.round((received / totalBytes) * 100)))
            }
          }
        } finally {
          await handle.close()
        }
      }

      consumePromise = consume()
      await Promise.race([consumePromise, stalled])

      if (totalBytes > 0 && received !== totalBytes) {
        throw new Error(
          `Update download is incomplete: received ${received} of ${totalBytes} bytes.`,
        )
      }

      // 根因: `received` 是内存计数器，看不见磁盘。停滞时我们最多只等 2s 让上一轮的
      //       reader 收尾 —— 而这整套修复的前提就是「reader 可能不理会 abort」。一个
      //       事后苏醒的 reader 会继续以 'a' 模式往同一个 .part 追加，与新一轮的句柄
      //       交错，磁盘上多出来的字节内存计数器永远看不见。落盘字节数才是最终判据。
      const bytesOnDisk = await statSizeOrZero(partPath)

      if (totalBytes > 0 && bytesOnDisk !== totalBytes) {
        throw new Error(
          `Update download is incomplete on disk: ${bytesOnDisk} of ${totalBytes} bytes in ${partPath}.`,
        )
      }

      // Publish under the real name only after the payload is proven whole.
      await rm(destPath, { force: true })
      await rename(partPath, destPath)

      return destPath
    } catch (error) {
      if (error instanceof NonRetryableDownloadError) {
        throw error
      }

      lastError = error

      if (attempt < maxAttempts) {
        await sleep(retryDelayMs(attempt))
      }
    } finally {
      if (stallTimer) {
        clearTimeout(stallTimer)
      }

      // On a stall we won the race against a reader that is still running. Give it a
      // moment to unwind and close its file handle so the next attempt sees the real
      // byte count on disk — but never block the retry loop on a reader that ignores
      // the abort, which is the exact failure mode we are here to escape.
      if (consumePromise) {
        await Promise.race([
          consumePromise.catch(() => {}),
          new Promise<void>((resolve) => {
            const timer = setTimeout(resolve, CONSUMER_UNWIND_TIMEOUT_MS)
            timer.unref?.()
          }),
        ])
      }
    }
  }

  // The .part file is deliberately left behind: the next check-for-update resumes
  // from it instead of re-downloading 160MB over the same flaky link.
  throw lastError
}

export const UPDATE_EXIT_FLUSH_DELAY_MS = 1_500

export type UpdateExitSteps = {
  /** Best-effort nudge so renderers can flush state; never awaited. */
  flushRenderers: () => void
  /** Writes the run sentinel as a clean exit so the crash guard stands down. */
  markCleanExit: () => void
  /** `app.exit(0)` — deliberately skips before-quit/will-quit. */
  exit: () => void
  /** `process.exit(0)` fallback, so the PID always releases for the update job. */
  hardExit: () => void
}

const callIgnoringErrors = (step: () => void) => {
  try {
    step()
  } catch {
    // On the way out there is no second chance: one failing step must not stop the rest.
  }
}

// 症状: 更新装完、应用自动重启，起来的还是旧版本；再手动重启一次才变成新版 (2026-08-29 用户实证)。
// 根因: 更新退出走 `app.exit(0)`，它按设计跳过 `before-quit`/`will-quit`，而
//       `run-sentinel.json` 的 cleanExit 只在 `will-quit` 里被写成 true。崩溃守卫
//       (electron/crash-relaunch-guard.ts) 于是把这次退出读成「被外部杀掉」，在
//       PowerShell 作业还没替换安装目录时就把**旧版**拉了起来；它抢到 single-instance
//       lock 之后，作业末尾 Start-Process 起的新版进程会立刻自杀并把旧窗口拉到前台。
// 被否决的替代:
//   - 「更新时改走正常 quit」: main.ts 的 before-quit 守卫会把退出拖到 flush 完成之后，
//     而作业正盯着我们的 PID 轮询，拖不起。
//   - 「更新前把守卫进程杀掉」: 守卫刻意脱离了进程树，按 exe 路径搜杀会误伤同机其它实例，
//     而且真崩在退出路上时就没人兜底了。标记 clean exit 才是守卫设计里的正解。
export function runUpdateExitSequence(
  steps: UpdateExitSteps,
  schedule: (callback: () => void, delayMs: number) => void,
  delayMs: number = UPDATE_EXIT_FLUSH_DELAY_MS,
): void {
  callIgnoringErrors(steps.flushRenderers)

  schedule(() => {
    // Must land before exit: once the process is gone there is no way to write the
    // sentinel, and the guard reads its absence as a kill.
    callIgnoringErrors(steps.markCleanExit)

    try {
      steps.exit()
    } catch {
      steps.hardExit()
    }
  }, delayMs)
}

export type WindowsZipReplaceScriptParams = {
  processId: number
  assetPath: string
  targetDir: string
  executablePath: string
  stagingDir: string
  logPath: string
  waitTimeoutSeconds: number
}

// 症状：路径里带弯引号（如 Bob’s）时 PowerShell 字符串提前截断。
// 根因：PowerShell 把 U+2018~U+201B 也当单引号定界符（2026-11-20 审查）；每个单引号类字符都要加倍。
const escapePowerShellSingleQuoted = (value: string) => value.replace(/['‘’‚‛]/g, '$&$&')
const utf8Bom = Buffer.from([0xef, 0xbb, 0xbf])

export function encodePowerShellScriptUtf8Bom(script: string): Buffer {
  return Buffer.concat([utf8Bom, Buffer.from(script, 'utf8')])
}

// 症状: ①更新失败后安装目录只剩一半文件、应用彻底打不开，日志里没有任何回滚记录；
//       ②一次更新失败后，之后每一次更新都在动到安装目录之前就报错，用户只看到一句关于
//       备份目录的报错，不知道要删什么；③回滚自身失败时日志只有 "Rollback failed"。
// 根因 (2026-08-16 实测, tests/updater.test.ts 三条端到端 PowerShell 用例):
//   ① `$backupCreated = $true` 曾写在 Move-Item 管道之后。管道跑在
//      $ErrorActionPreference='Stop' 下，中途一个被占用的文件就终止整条管道 —— 实测
//      backupCreated=False / targetRemaining=1 / backupHolds=3，catch 里的回滚分支被整个跳过。
//   ② 成功路径用 -ErrorAction SilentlyContinue 删备份目录，被占用时会永久留下
//      <install>.chill-vibe-backup；下一次更新开头无保护的 Remove-Item 把后续更新全部锁死。
//   ③ 回滚失败时应用已经退出，日志是唯一信号，没有路径就没法指导用户手工恢复。
// 被否决的替代:
//   - 「把 Move-Item 加 -ErrorAction SilentlyContinue 让它别中断」: 那会让部分文件留在
//     安装目录里被新版本覆盖，损坏比中止更隐蔽。
//   - 「陈旧备份目录删不掉就直接 throw」: 这正是 ② 的当前行为 —— 用户永远卡在旧版本。
//     换用带时间戳的新备份目录名，把「清不掉的垃圾」降级成一条日志。
// 注意: 若阻塞交换的句柄在回滚时仍未释放，回滚的清空步骤同样会失败 —— 那条路径只保证
//       日志里留下备份目录绝对路径（见 ③），不保证自动恢复。
export function buildWindowsZipReplaceScript(params: WindowsZipReplaceScriptParams): string {
  const pidLiteral = `${params.processId}`
  const waitTimeoutLiteral = `${params.waitTimeoutSeconds}`
  const assetLiteral = escapePowerShellSingleQuoted(params.assetPath)
  const targetLiteral = escapePowerShellSingleQuoted(params.targetDir)
  const executableLiteral = escapePowerShellSingleQuoted(params.executablePath)
  const stagingLiteral = escapePowerShellSingleQuoted(params.stagingDir)
  const logLiteral = escapePowerShellSingleQuoted(params.logPath)

  return `
$ErrorActionPreference = 'Stop'
$OutputEncoding = [System.Text.UTF8Encoding]::new()
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new()

$pidToWait = ${pidLiteral}
$waitTimeoutSeconds = ${waitTimeoutLiteral}
$assetPath = '${assetLiteral}'
$targetDir = '${targetLiteral}'
$executablePath = '${executableLiteral}'
$stagingDir = '${stagingLiteral}'
$logPath = '${logLiteral}'

function Write-Log {
  param([string]$Message)
  $stamp = Get-Date -Format 'yyyy-MM-dd HH:mm:ss.fff'
  "[$stamp] $Message" | Out-File -FilePath $logPath -Append -Encoding utf8
}

function Get-InstanceIdsUnderPaths {
  param([string[]]$CandidatePaths)

  $normalizedPaths = @()
  foreach ($candidate in $CandidatePaths) {
    if (-not $candidate) {
      continue
    }

    try {
      $normalizedPaths += [System.IO.Path]::GetFullPath($candidate)
    } catch {
      continue
    }
  }

  $processIds = New-Object 'System.Collections.Generic.HashSet[int]'

  foreach ($proc in @(Get-CimInstance Win32_Process -ErrorAction SilentlyContinue)) {
    if (-not $proc.ExecutablePath) {
      continue
    }

    try {
      $candidatePath = [System.IO.Path]::GetFullPath($proc.ExecutablePath)
    } catch {
      continue
    }

    foreach ($normalizedPath in $normalizedPaths) {
      if ([System.StringComparer]::OrdinalIgnoreCase.Equals($candidatePath, $normalizedPath)) {
        [void]$processIds.Add([int]$proc.ProcessId)
        break
      }
    }
  }

  return @($processIds)
}

function Get-MatchingAppProcessIds {
  param([int]$ProcessId, [string]$ExecutablePath)

  $processIds = New-Object 'System.Collections.Generic.HashSet[int]'

  if (Get-Process -Id $ProcessId -ErrorAction SilentlyContinue) {
    [void]$processIds.Add($ProcessId)
  }

  foreach ($matchedId in @(Get-InstanceIdsUnderPaths -CandidatePaths @($ExecutablePath))) {
    [void]$processIds.Add([int]$matchedId)
  }

  return @($processIds)
}

function Wait-ForProcessExit {
  param([int]$ProcessId, [string]$ExecutablePath, [int]$TimeoutSeconds)

  $elapsedMilliseconds = 0
  while ($true) {
    $matchingProcessIds = @(Get-MatchingAppProcessIds -ProcessId $ProcessId -ExecutablePath $ExecutablePath)
    if ($matchingProcessIds.Count -eq 0) {
      break
    }

    if ($elapsedMilliseconds -ge ($TimeoutSeconds * 1000)) {
      Write-Log "App processes still running after $TimeoutSeconds seconds: $($matchingProcessIds -join ', '). Force-killing."
      foreach ($remainingId in $matchingProcessIds) {
        try {
          Stop-Process -Id $remainingId -Force -ErrorAction Stop
        } catch {
          Write-Log "Stop-Process $remainingId failed: $($_.Exception.Message)"
        }
      }
      Start-Sleep -Milliseconds 500
      break
    }

    Start-Sleep -Milliseconds 500
    $elapsedMilliseconds += 500
  }
}

function Test-AppPayloadComplete {
  param([string]$Root, [string]$ExeName)

  $required = @(
    (Join-Path $Root $ExeName),
    (Join-Path $Root 'resources'),
    (Join-Path $Root 'resources\\app.asar')
  )

  foreach ($requiredPath in $required) {
    if (-not (Test-Path -LiteralPath $requiredPath)) {
      return $false
    }
  }

  return $true
}

function Get-MissingPayloadPaths {
  param([string]$Root, [string]$ExeName)

  $required = @($ExeName, 'resources', 'resources\\app.asar')
  $missing = @()

  foreach ($relativePath in $required) {
    if (-not (Test-Path -LiteralPath (Join-Path $Root $relativePath))) {
      $missing += $relativePath
    }
  }

  return @($missing)
}

function Find-AppRoot {
  param(
    [string]$Root,
    [string]$ExeName
  )

  # 症状: 更新后应用打不开 / 版本没变，日志却写着 'Update job done.'。
  # 根因: 旧的 fallback 分支接受任何含有 exe 的目录当作 app 根。当解压未完成或
  #       归档损坏时，一个只有 exe、没有 resources\\app.asar 的残缺目录就会被采纳，
  #       随后清空用户安装目录并启动一个打不开的应用（2026-08-16 实测可复现）。
  # 被否决的替代: 只在复制后检查 —— 那时安装目录已经被清空，损坏已经发生。
  foreach ($candidate in @(Get-ChildItem -LiteralPath $Root -Recurse -File -Filter $ExeName)) {
    if (Test-AppPayloadComplete -Root $candidate.DirectoryName -ExeName $ExeName) {
      return $candidate.DirectoryName
    }
  }

  return $null
}

$exeName = [System.IO.Path]::GetFileName($executablePath)
$backupDir = "$targetDir.chill-vibe-backup"
# 上一轮更新留下的、当时删不掉的备份目录。删不掉的最常见原因就是里面还跑着旧映像，
# 所以 Start-Process 前的清场必须把它也算进候选路径，否则那个进程会抢走
# single-instance lock，用户第一次重启看到的还是旧版本。
$staleBackupDir = $null
$backupCreated = $false

try {
  Write-Log "Update job started. pid=$pidToWait target=$targetDir asset=$assetPath"

  if (-not (Test-Path -LiteralPath $assetPath)) {
    throw "Downloaded update package is missing: $assetPath"
  }

  $assetBytes = (Get-Item -LiteralPath $assetPath).Length
  if ($assetBytes -le 0) {
    throw "Downloaded update package is empty: $assetPath"
  }
  Write-Log "Asset verified: $assetBytes bytes."

  Wait-ForProcessExit -ProcessId $pidToWait -ExecutablePath $executablePath -TimeoutSeconds $waitTimeoutSeconds
  Write-Log 'App processes exited (or were force-killed); proceeding.'

  if (Test-Path -LiteralPath $stagingDir) {
    Remove-Item -LiteralPath $stagingDir -Recurse -Force
  }

  New-Item -ItemType Directory -Path $stagingDir -Force | Out-Null
  Write-Log "Begin expand archive -> $stagingDir"
  Expand-Archive -LiteralPath $assetPath -DestinationPath $stagingDir -Force
  Write-Log 'Expand archive finished.'

  # Integrity gate: nothing below this line may run against a half-extracted payload,
  # because the next phase is destructive to the user's installed app.
  $sourceRoot = Find-AppRoot -Root $stagingDir -ExeName $exeName
  if (-not $sourceRoot) {
    $strandedExe = @(Get-ChildItem -LiteralPath $stagingDir -Recurse -File -Filter $exeName | Select-Object -First 1)
    if ($strandedExe.Count -gt 0) {
      $missing = (Get-MissingPayloadPaths -Root $strandedExe[0].DirectoryName -ExeName $exeName) -join ', '
      throw "Extracted payload is incomplete (missing: $missing). Keeping the current install untouched."
    }
    throw "Extracted payload is incomplete: no '$exeName' found under $stagingDir. Keeping the current install untouched."
  }

  $sourceFileCount = @(Get-ChildItem -LiteralPath $sourceRoot -Recurse -File).Count
  Write-Log "Resolved source root: $sourceRoot ($sourceFileCount files)"

  New-Item -ItemType Directory -Path $targetDir -Force | Out-Null

  # Move the old install aside instead of deleting it, so a failed copy can roll back
  # rather than leaving the user with no app at all.
  if (Test-Path -LiteralPath $backupDir) {
    try {
      Remove-Item -LiteralPath $backupDir -Recurse -Force
    } catch {
      $staleBackupDir = $backupDir
      $backupDir = "$targetDir.chill-vibe-backup-" + (Get-Date -Format 'yyyyMMdd-HHmmss-fff')
      Write-Log "Stale backup folder could not be deleted: $staleBackupDir ($($_.Exception.Message))."
      Write-Log "Using $backupDir for this run. Delete $staleBackupDir manually once nothing is using it."
    }
  }
  New-Item -ItemType Directory -Path $backupDir -Force | Out-Null

  # $backupCreated must be armed BEFORE the move, not after: the pipeline below runs under
  # $ErrorActionPreference = 'Stop', so one locked file aborts it with part of the install
  # already parked in $backupDir. Arming afterwards left the flag $false in exactly that
  # case and skipped the rollback below, stranding a half-empty install directory.
  $backupCreated = $true
  Write-Log "Begin swap: moving current install aside -> $backupDir"
  Get-ChildItem -LiteralPath $targetDir -Force | Move-Item -Destination $backupDir -Force
  Write-Log 'Previous install parked. Copying new files...'

  Get-ChildItem -LiteralPath $sourceRoot -Force | ForEach-Object {
    Copy-Item -LiteralPath $_.FullName -Destination $targetDir -Recurse -Force
  }
  Write-Log 'Copy finished.'

  $missingAfterCopy = (Get-MissingPayloadPaths -Root $targetDir -ExeName $exeName) -join ', '
  if ($missingAfterCopy) {
    throw "Copied install is incomplete (missing: $missingAfterCopy)."
  }

  $targetFileCount = @(Get-ChildItem -LiteralPath $targetDir -Recurse -File).Count
  if ($targetFileCount -lt $sourceFileCount) {
    throw "Copied install is incomplete: $targetFileCount of $sourceFileCount files landed in $targetDir."
  }
  Write-Log "Copy verified: $targetFileCount files."

  # 症状: 更新装完、应用自动重启，起来的还是旧版本；再手动重启一次才是新版。
  # 根因: 等待窗口关闭之后仍可能有实例从这个安装目录被拉起来 —— 崩溃守卫把更新退出误读成
  #       崩溃（那一侧由 runUpdateExitSequence 根治），或者用户在替换期间自己点了图标。
  #       它抢到 single-instance lock 之后，下面那句 Start-Process 起的新版进程会立刻自杀、
  #       只把旧窗口拉到前台。顺带它还锁着备份目录里的旧映像，让备份永远删不掉。
  # 被否决的替代: 「把 Wait-ForProcessExit 再跑一遍」—— 换出去之后旧映像已经躺在备份目录里，
  #       它的 ExecutablePath 不再等于安装路径，那个循环根本匹配不到它。
  # $staleBackupDir 是上一轮没能删掉的备份目录：它删不掉，往往正是因为里面这个进程还活着。
  # 只列脚本自己造出来的这两个备份路径，不用通配扫 $targetDir 的兄弟目录 —— 那会误杀
  # 用户自己手动留的副本。
  $sweepPaths = @($executablePath, (Join-Path $backupDir $exeName))
  if ($staleBackupDir) {
    $sweepPaths += (Join-Path $staleBackupDir $exeName)
  }

  $strayIds = @(Get-InstanceIdsUnderPaths -CandidatePaths $sweepPaths)
  if ($strayIds.Count -gt 0) {
    Write-Log "Instances of this install reappeared during the swap: $($strayIds -join ', '). Stopping them before launch."
    foreach ($strayId in $strayIds) {
      try {
        Stop-Process -Id $strayId -Force -ErrorAction Stop
      } catch {
        Write-Log "Stop-Process $strayId failed: $($_.Exception.Message)"
      }
    }
    Start-Sleep -Milliseconds 500
  }

  $backupCreated = $false
  # 2026-12-15: Windows can hold the old image past process exit. Retry only
  # this swap's backup; a cleanup failure must not roll back a verified copy.
  try {
    for ($attempt = 0; $attempt -lt 11; $attempt++) {
      if ($attempt -gt 0) { Start-Sleep -Milliseconds 100 }
      Remove-Item -LiteralPath $backupDir -Recurse -Force -ErrorAction SilentlyContinue
      if (!(Test-Path -LiteralPath $backupDir)) { break }
    }
  } catch {
    Write-Log "Backup cleanup skipped: $($_.Exception.Message)"
  }

  Start-Sleep -Milliseconds 250
  Write-Log "Launch new app: $executablePath"
  Start-Process -FilePath $executablePath -WorkingDirectory $targetDir | Out-Null
  Write-Log 'Launch issued. Update job done.'
} catch {
  Write-Log "Update job failed: $($_.Exception.Message)"
  Write-Log $_.ScriptStackTrace

  if ($backupCreated -and (Test-Path -LiteralPath $backupDir)) {
    try {
      Write-Log 'Rolling back to the previous install...'
      if (Test-Path -LiteralPath $targetDir) {
        Get-ChildItem -LiteralPath $targetDir -Force | Remove-Item -Recurse -Force
      } else {
        New-Item -ItemType Directory -Path $targetDir -Force | Out-Null
      }
      Get-ChildItem -LiteralPath $backupDir -Force | Move-Item -Destination $targetDir -Force
      Remove-Item -LiteralPath $backupDir -Recurse -Force -ErrorAction SilentlyContinue
      Write-Log 'Rollback finished; relaunching the previous install.'
      Start-Process -FilePath $executablePath -WorkingDirectory $targetDir | Out-Null
    } catch {
      Write-Log "Rollback failed: $($_.Exception.Message)"
      Write-Log "Manual recovery: restore files from $backupDir into $targetDir, then relaunch $executablePath"
    }
  }

  throw
}
`
}

const getPlatformDisplayName = (platform: string) => {
  if (platform === 'win32') {
    return 'Windows'
  }

  if (platform === 'darwin') {
    return 'macOS'
  }

  if (platform === 'linux') {
    return 'Linux'
  }

  return platform
}

const buildMissingAssetError = (assets: GitHubAsset[], platform: string) => {
  if (assets.length === 0) {
    return 'Latest release does not have any downloadable assets yet.'
  }

  return `No downloadable ${getPlatformDisplayName(platform)} asset found in the latest release.`
}

const findAssetByExtension = (assets: GitHubAsset[], extensions: string[]) => {
  const normalizedExtensions = extensions.map((value) => value.toLowerCase())

  return (
    assets.find((asset) => {
      const name = asset.name.trim().toLowerCase()
      return normalizedExtensions.some((extension) => name.endsWith(extension))
    }) ?? null
  )
}

export function selectPlatformAsset(
  assets: GitHubAsset[],
  platform: string,
): GitHubAsset | null {
  if (platform === 'win32') {
    return findAssetByExtension(assets, ['.zip', '.exe'])
  }
  if (platform === 'darwin') {
    return findAssetByExtension(assets, ['.dmg'])
  }
  return null
}

export function parseReleaseResponse(
  release: GitHubRelease,
  currentVersion: string,
  platform: string,
): UpdateCheckResult {
  const latestVersion = parseVersionTag(release.tag_name)

  if (!latestVersion) {
    return { hasUpdate: false, currentVersion, error: `Invalid release tag: ${release.tag_name}` }
  }

  if (!isNewerVersion(latestVersion, currentVersion)) {
    return { hasUpdate: false, currentVersion, latestVersion }
  }

  const asset = selectPlatformAsset(release.assets.filter(item =>
    isAllowedUpdateDownloadUrl(item.browser_download_url, currentVersion, latestVersion),
  ), platform)

  if (!asset) {
    return {
      hasUpdate: true,
      currentVersion,
      latestVersion,
      htmlUrl: release.html_url,
      releaseNotes: release.body,
      error: buildMissingAssetError(release.assets, platform),
    }
  }

  return {
    hasUpdate: true,
    currentVersion,
    latestVersion,
    assetUrl: asset.browser_download_url,
    assetDigest: isReleaseDigest(asset.digest) ? asset.digest : undefined,
    htmlUrl: release.html_url,
    releaseNotes: release.body,
  }
}

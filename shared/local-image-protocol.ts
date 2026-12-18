import { attachmentProtocolScheme } from './attachment-protocol.js'

export const localImageProtocolScheme = 'chill-vibe-local-image'

const explicitSchemePattern = /^[a-z][a-z\d+.-]*:/i
const fileUrlPattern = /^file:\/\//i
const windowsDrivePathPattern = /^[a-z]:[\\/]/i
// Claude Code 的模型贴本地图时写 `sandbox:/D:/.../shot.png`（2026-12-19 实证），
// 前端把它当未知 scheme 原样放行、又被 react-markdown 的 urlTransform 清空，
// 图整张消失。剥掉前缀按本地路径走特权协议；只认带盘符的路径，不猜别的。
const sandboxSchemePattern = /^sandbox:/i
const slashPrefixedWindowsDrivePathPattern = /^\/[a-z]:[\\/]/i

const normalizeSandboxImageSrc = (value: string) => {
  const stripped = value.trim().replace(sandboxSchemePattern, '')
  const normalized = slashPrefixedWindowsDrivePathPattern.test(stripped) ? stripped.slice(1) : stripped
  if (windowsDrivePathPattern.test(normalized)) {
    // 常规路径保持编码态：主进程 resolveLocalImageRequestTarget 会解一次，
    // 这里再解会把文件名里字面的 %20 解错（双重解码）。
    return normalized
  }
  try {
    const decoded = decodeURIComponent(normalized)
    return slashPrefixedWindowsDrivePathPattern.test(decoded) ? decoded.slice(1) : decoded
  } catch {
    return normalized
  }
}

const imageFileExtensionPattern = /\.(png|jpe?g|gif|webp|svg|bmp|ico|avif)$/i

export const hasImageFileExtension = (value: string) =>
  imageFileExtensionPattern.test(value.trim())

// 远端可能把动图标成通用二进制，或把普通图片误标成 GIF。复制格式以实际字节为准。
export const hasGifSignature = (bytes: Uint8Array) => {
  const signature = String.fromCharCode(...bytes.subarray(0, 6))
  return signature === 'GIF89a' || signature === 'GIF87a'
}

export const getLocalImageProtocolUrl = (
  src: string,
  workspacePath?: string,
  snapshotKey?: string,
) => {
  const params = new URLSearchParams({ src })
  const workspace = workspacePath?.trim()

  if (workspace) {
    params.set('workspace', workspace)
  }

  if (snapshotKey) {
    params.set('snapshot', snapshotKey)
  }

  return `${localImageProtocolScheme}://local/?${params.toString()}`
}

// The main process fetches image bytes on the renderer's behalf (custom schemes
// are not CORS-readable from the renderer), so the allowlist must exclude file:
// and bare paths — otherwise "copy image" becomes an arbitrary local file read.
const copyableImageSrcPattern = new RegExp(
  `^(?:${localImageProtocolScheme}|${attachmentProtocolScheme}|https?|data):`,
  'i',
)

export const isCopyableImageSrc = (src: string | null | undefined) =>
  copyableImageSrcPattern.test(src?.trim() ?? '')

// Markdown image sources written by the model are usually plain local paths
// (workspace-relative or absolute). The renderer cannot load those directly, so
// anything that points at the local filesystem is routed through the privileged
// local-image protocol; genuine web/data/attachment sources pass through.
export const resolveMarkdownImageSrc = (
  src: string | null | undefined,
  workspacePath?: string,
  snapshotKey?: string,
): string | undefined => {
  const value = src?.trim()

  if (!value || value.startsWith('#') || value.startsWith('?')) {
    return undefined
  }

  if (
    value.toLowerCase().startsWith(`${localImageProtocolScheme}:`)
    || value.toLowerCase().startsWith(`${attachmentProtocolScheme}:`)
  ) {
    return value
  }

  if (sandboxSchemePattern.test(value)) {
    const normalized = normalizeSandboxImageSrc(value)
    return windowsDrivePathPattern.test(normalized)
      ? getLocalImageProtocolUrl(normalized, workspacePath, snapshotKey)
      : value
  }

  if (fileUrlPattern.test(value) || windowsDrivePathPattern.test(value)) {
    return getLocalImageProtocolUrl(value, workspacePath, snapshotKey)
  }

  if (explicitSchemePattern.test(value)) {
    return value
  }

  return getLocalImageProtocolUrl(value, workspacePath, snapshotKey)
}

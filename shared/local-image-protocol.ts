import { attachmentProtocolScheme } from './attachment-protocol.js'

export const localImageProtocolScheme = 'chill-vibe-local-image'

const explicitSchemePattern = /^[a-z][a-z\d+.-]*:/i
const fileUrlPattern = /^file:\/\//i
const windowsDrivePathPattern = /^[a-z]:[\\/]/i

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

  if (fileUrlPattern.test(value) || windowsDrivePathPattern.test(value)) {
    return getLocalImageProtocolUrl(value, workspacePath, snapshotKey)
  }

  if (explicitSchemePattern.test(value)) {
    return value
  }

  return getLocalImageProtocolUrl(value, workspacePath, snapshotKey)
}

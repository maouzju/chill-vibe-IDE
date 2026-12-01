// GIF 缩略图定格：聊天里的 GIF 缩略图只显示第一帧，点开进看图器才播放。
// 判断函数是纯的，方便 node --test 守住「各种 src 形态都认得出 GIF」。

import { localImageProtocolScheme } from '../../shared/local-image-protocol'

const gifExtensionPattern = /\.gif$/i

export const isGifImageSrc = (src: string | null | undefined, mimeType?: string): boolean => {
  if (mimeType) return mimeType.toLowerCase() === 'image/gif'
  const value = src?.trim()
  if (!value) return false
  if (/^data:image\/gif[;,]/i.test(value)) return true
  if (value.toLowerCase().startsWith(`${localImageProtocolScheme}:`)) {
    // 本地路径走自定义协议，真正的文件名在 src 查询参数里
    try {
      return gifExtensionPattern.test(new URL(value).searchParams.get('src')?.trim() ?? '')
    } catch {
      return false
    }
  }
  const withoutQuery = value.split(/[?#]/u)[0] ?? ''
  return gifExtensionPattern.test(withoutQuery)
}

const MAX_POSTER_EDGE = 1280
const posterCache = new Map<string, Promise<string>>()

// 取第一帧。走 fetch→blob→createImageBitmap 而不是直接画 <img>：自定义协议图直接画会污染画布，导不出来。
export const loadGifPoster = (src: string): Promise<string> => {
  const cached = posterCache.get(src)
  if (cached) return cached
  const task = (async () => {
    const blob = await (await fetch(src)).blob()
    const bitmap = await createImageBitmap(blob)
    const ratio = Math.min(1, MAX_POSTER_EDGE / Math.max(bitmap.width, bitmap.height))
    const canvas = document.createElement('canvas')
    canvas.width = Math.max(1, Math.round(bitmap.width * ratio))
    canvas.height = Math.max(1, Math.round(bitmap.height * ratio))
    canvas.getContext('2d')?.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
    bitmap.close?.()
    const poster = await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob((value) => (value ? resolve(value) : reject(new Error('poster encode failed'))), 'image/png')
    })
    return URL.createObjectURL(poster)
  })()
  posterCache.set(src, task)
  task.catch(() => posterCache.delete(src))
  return task
}

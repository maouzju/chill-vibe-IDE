// 聊天里的 GIF：在屏幕上就正常播放，滚出视口或窗口隐藏时换成首帧定格，省掉看不见的解码开销。
// 判断函数是纯的，方便 node --test 守住「各种 src 形态都认得出 GIF」和播放策略。

import { localImageProtocolScheme } from '../../shared/local-image-protocol'

const gifExtensionPattern = /\.gif$/i

export const isGifImageSrc = (src: string | null | undefined, mimeType?: string): boolean => {
  if (mimeType) return mimeType.toLowerCase() === 'image/gif'
  const value = src?.trim()
  if (!value) return false
  if (/^data:image\/gif[;,]/i.test(value)) return true
  if (value.toLowerCase().startsWith(`${localImageProtocolScheme}:`) || value.includes('/api/chat-resource?')) {
    // 本地路径走自定义协议，真正的文件名在 src 查询参数里
    try {
      const url = new URL(value, 'http://localhost')
      if (url.protocol !== localImageProtocolScheme + ':' && url.pathname !== '/api/chat-resource') return false
      return gifExtensionPattern.test(url.searchParams.get('src')?.trim().split(/[?#]/u, 1)[0] ?? '')
    } catch {
      return false
    }
  }
  const withoutQuery = value.split(/[?#]/u)[0] ?? ''
  return gifExtensionPattern.test(withoutQuery)
}

// 只有「在屏幕上 + 页面可见」才播原图；否则有首帧就定格。首帧没好时退回原图（宁可动也不裂图）。
export const resolveGifDisplay = ({
  src,
  inView,
  pageVisible,
  posterUrl,
}: {
  src: string
  inView: boolean
  pageVisible: boolean
  posterUrl: string | null
}): { src: string; frozen: boolean } =>
  inView && pageVisible ? { src, frozen: false } : posterUrl ? { src: posterUrl, frozen: true } : { src, frozen: false }

// 首帧按原尺寸导出：缩小了会改变 <img> 固有尺寸，播放/定格来回切时版面会跳。超大图才封顶。
const MAX_POSTER_EDGE = 4096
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

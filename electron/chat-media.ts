import { realpath, stat } from 'node:fs/promises'
import { createReadStream } from 'node:fs'
import { Readable } from 'node:stream'
import { chatMediaScheme, mediaType } from '../shared/chat-media.js'
import { resolveMessageLocalLinkTarget } from './message-local-link.js'

const isLocalMedia = (target: string) =>
  !/^[\\/]{2}/.test(target) && !target.replace(/^[a-z]:/i, '').includes(':') && mediaType(target)

export async function serveChatMedia(request: Request) {
  const missing = () => new Response(null, { status: 404 })
  try {
    const url = new URL(request.url)
    const src = url.searchParams.get('src')
    if (url.protocol !== chatMediaScheme + ':' || url.host !== 'local' || !src) return missing()
    const target = resolveMessageLocalLinkTarget(src, url.searchParams.get('workspace') || undefined)
    if (!target || !isLocalMedia(target)) return missing()
    const file = await realpath(target)
    const type = isLocalMedia(file)
    if (!type) return missing()
    const info = await stat(file)
    if (!info.isFile() || !info.size) return missing()

    // Electron net.fetch(file:) returned 200 even for Range, leaving WAV duration
    // infinite and WebM seeks stuck at zero. Stream only the requested bytes.
    const size = info.size
    const range = request.headers.get('range')
    let start = 0
    let end = size - 1
    if (range) {
      const match = /^bytes=(\d*)-(\d*)$/i.exec(range)
      const invalid = () => new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${size}` } })
      if (!match) return invalid()
      if (!match[1]) start = Math.max(0, size - Number(match[2]))
      else {
        start = Number(match[1])
        if (match[2]) end = Math.min(end, Number(match[2]))
      }
      if (start > end) return invalid()
    }
    const headers = new Headers({
      'Content-Type': type,
      'Accept-Ranges': 'bytes',
      'Content-Length': String(end - start + 1),
      'Cache-Control': 'no-store',
    })
    if (range) headers.set('Content-Range', `bytes ${start}-${end}/${size}`)
    const stream = createReadStream(file, { start, end })
    return new Response(Readable.toWeb(stream) as ReadableStream<Uint8Array>, { headers, status: range ? 206 : 200 })
  } catch {
    return missing()
  }
}

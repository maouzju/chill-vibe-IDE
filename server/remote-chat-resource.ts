import { createReadStream } from 'node:fs'
import { readFile, realpath, stat } from 'node:fs/promises'
import type { IncomingMessage, ServerResponse } from 'node:http'
import path from 'node:path'
import { resolveSnapshotImagePath } from '../electron/local-image-snapshot.js'
import { resolveMessageLocalLinkTarget } from '../electron/message-local-link.js'
import { hasImageFileExtension, localImageProtocolScheme, resolveMarkdownImageSrc } from '../shared/local-image-protocol.js'
import { mediaType } from '../shared/chat-media.js'
import { splitLocalHtmlLink } from '../shared/local-html-link.js'
import { needsLiteralMarkdownLine, normalizeWindowsLinkPaths } from '../shared/markdown-destinations.js'
import { renderRemoteHtmlPreview } from './remote-html-preview.js'
import type { ActiveStreamView } from './chat-stream-tap.js'
import type { RemoteMonitorHistoryEntry } from './remote-monitor.js'

export type ResourceCard = {
  columnId: string
  workspacePath: string
  provider?: string
  messages: RemoteMonitorHistoryEntry[]
}

// Resolve an active bubble from the host's actual replay, never from client-supplied prose.
function liveMessage(stream: ActiveStreamView, key: string, card: ResourceCard) {
  const id = key.startsWith('segment:') ? key.slice(8)
    : key.startsWith('item:') ? card.provider + ':' + stream.streamId + ':' + key : ''
  const saved = card.messages.find(m => m.role === 'assistant' && m.id === id)
  let content: string | undefined
  for (const { event, data } of stream.backlog) {
    if (event !== 'delta' && event !== 'assistant_message') continue
    const part = data as { segmentId?: string; itemId?: string; content: string; replayOffset?: number }
    const partKey = part.segmentId ? 'segment:' + part.segmentId : part.itemId ? 'item:' + part.itemId : ''
    if (partKey !== key) continue
    if (event === 'assistant_message') {
      content = part.content
    } else {
      const start = part.replayOffset ?? content?.length ?? 0
      content ??= saved?.content.slice(0, Math.max(0, start - (saved.streamGap ?? 0))) ?? ''
      content += part.content
    }
  }
  return content === undefined ? saved : { id, content }
}

// Use the same CommonMark destinations as the viewer. A path in a prompt, tool output,
// code example or prefix of a longer filename grants no read access.
async function hasReference(content: string, src: string) {
  if (!src || content.length > 200_000) return false
  const [{ default: markdown }, { messageMarkdownPlugins }] = await Promise.all([
    import('react-markdown'), import('../shared/markdown-plugins.js'),
  ])
  const text = normalizeWindowsLinkPaths(content.split(/\r?\n/).map(line => needsLiteralMarkdownLine(line) ? '' : line).join('\n'))
  let found = false
  markdown({
    children: text,
    remarkPlugins: messageMarkdownPlugins(text),
    urlTransform(value, key, node) {
      if ((node.tagName === 'img' && key === 'src' || node.tagName === 'a' && key === 'href') && value === src) found = true
      return ''
    },
  })
  return found
}

const inside = (root: string, file: string) => {
  const rel = path.relative(root, file)
  return rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel)
}

const imageTypes: Record<string, string> = {
  '.png': 'image/png', '.gif': 'image/gif', '.webp': 'image/webp', '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg', '.bmp': 'image/bmp', '.avif': 'image/avif', '.ico': 'image/x-icon', '.svg': 'image/svg+xml',
}

export async function serveChatResource(
  request: IncomingMessage,
  response: ServerResponse,
  params: URLSearchParams,
  card: ResourceCard,
  stream: ActiveStreamView | undefined,
  snapshotDir: string | undefined,
  dispatched: boolean,
  allowed: () => boolean,
) {
  const src = params.get('src') ?? ''
  const message = stream ? liveMessage(stream, params.get('key') ?? '', card)
    : card.messages.find(row => row.role === 'assistant' && !row.activity && row.id === params.get('messageId'))
  if (!message || !(await hasReference(message.content, src))) return false

  const workspace = card.workspacePath.trim()
  const html = splitLocalHtmlLink(src)
  const source = html?.fileHref ?? src.split(/[?#]/, 1)[0]!
  const local = resolveMarkdownImageSrc(source)
  if (!local?.startsWith(localImageProtocolScheme + ':') || src.startsWith(localImageProtocolScheme + ':')) return false
  const href = new URL(local).searchParams.get('src')
  if (!href || (/^file:/i.test(href) && new URL(href).host)) return false
  const absolute = /^(?:file:|[a-z]:[\\/]|[\\/])/i.test(href)
  if (!workspace && (!absolute || dispatched)) return false
  const target = resolveMessageLocalLinkTarget(href, workspace)
  if (!target || /^[\\/]{2}/.test(target) || target.slice(2).includes(':')) return false
  const restricted = dispatched || !absolute
  if (restricted && !inside(workspace, target)) return false
  const ext = path.extname(target).toLowerCase()
  const image = hasImageFileExtension(target)
  const type = html ? 'text/html; charset=utf-8' : image ? imageTypes[ext] : mediaType(target)
  if (!type) return false

  const resolved = await realpath(target).catch(() => null)
  if (resolved && (/^[\\/]{2}/.test(resolved) || path.extname(resolved).toLowerCase() !== ext ||
      (restricted && !inside(await realpath(workspace), resolved)))) return false
  let file = resolved
  if (image && snapshotDir && message.id) {
    file = await resolveSnapshotImagePath({ snapshotDir, snapshotKey: message.id, target })
  }
  if (!file) return false
  const info = await stat(file)
  if (!info.isFile() || !allowed()) return false
  const headers = {
    'Content-Type': type, 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
  }
  if (html) {
    const body = renderRemoteHtmlPreview(await readFile(file, 'utf8'), file, params.get('token')!)
    if (!allowed()) return false
    response.writeHead(200, {
      ...headers,
      'Content-Security-Policy': "default-src 'none'; frame-src 'self' about:; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; media-src data: blob:; base-uri 'self'; form-action 'none'",
    })
    response.end(body)
    return true
  }
  const range = !image && request.headers.range?.match(/^bytes=(\d+)-(\d*)$/)
  const start = range ? Number(range[1]) : 0
  const end = range && range[2] ? Math.min(Number(range[2]), info.size - 1) : info.size - 1
  if (start > end) {
    response.writeHead(416, { 'Content-Range': 'bytes */' + info.size })
    response.end()
    return true
  }
  const input = createReadStream(file, { start, end })
  response.writeHead(range ? 206 : 200, {
    ...headers, 'Content-Length': end - start + 1,
    'Content-Security-Policy': "sandbox; default-src 'none'; style-src 'unsafe-inline'",
    ...(!image && { 'Accept-Ranges': 'bytes' }),
    ...(range && { 'Content-Range': 'bytes ' + start + '-' + end + '/' + info.size }),
  })
  input.on('error', () => response.destroy())
  response.on('close', () => input.destroy())
  input.pipe(response)
  return true
}

import { createContext, useContext, useState } from 'react'
import type { Components } from 'react-markdown'
import { hasImageFileExtension } from '../shared/local-image-protocol'
import { mediaType } from '../shared/chat-media'
import { splitLocalHtmlLink } from '../shared/local-html-link'
import { clampOversizedMarkdownLines, renderMarkdown } from './components/chat-card-rendering'
import { ImageLightbox, MarkdownZoomableImage } from './components/ImageLightbox'

type ResourceAddress = { token: string; cardId: string; messageId: string; streamId: string; key: string }
const Address = createContext<ResourceAddress | null>(null)

function resource(raw: string | undefined, address: ResourceAddress, image: boolean) {
  if (!raw) return
  if (/^https?:\/\//i.test(raw) || (image && /^data:image\//i.test(raw))) return raw
  if (/^chill-vibe-attachment:\/\//i.test(raw)) {
    let id: string
    try {
      id = new URL(raw).pathname.slice(1)
    } catch {
      return
    }
    if (!id) return
    return '/api/attachment?' + new URLSearchParams({ token: address.token, id })
  }
  const file = raw.split(/[?#]/, 1)[0]!
  const html = splitLocalHtmlLink(raw)
  if (!hasImageFileExtension(file) && !html && !mediaType(file)) return
  const hash = html && raw.includes('#') ? raw.slice(raw.indexOf('#')) : ''
  return '/api/chat-resource?' + new URLSearchParams({ ...address, src: raw }) + hash
}

function player(raw: string, url: string, label?: string) {
  const type = mediaType(raw.split(/[?#]/, 1)[0]!)
  if (!type) return null
  const Player = type.startsWith('audio/') ? 'audio' : 'video'
  return <Player className="message-media" controls playsInline preload="none" aria-label={label} src={url} />
}

// Stable components keep an open lightbox and the running GIF alive across deltas.
const components: Components = {
  img: function MonitorImage({ src, alt, title }) {
    const raw = typeof src === 'string' ? src : ''
    const url = resource(raw, useContext(Address)!, true)
    if (!url) return <>{alt}</>
    return player(raw, url, alt) ?? <MarkdownZoomableImage src={url} alt={alt ?? ''} title={title}
      referrerPolicy="no-referrer" tabIndex={0} onKeyDown={event => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault()
          event.currentTarget.click()
        }
      }} />
  },
  a: function MonitorLink({ href, title, children }) {
    const url = resource(href, useContext(Address)!, false)
    const [open, setOpen] = useState(false)
    if (!href || !url) return <>{children}</>
    const image = hasImageFileExtension(href.split(/[?#]/, 1)[0]!)
    return <>
      <a href={url} title={title} target="_blank" rel="noopener noreferrer" onClick={event => {
        if (image && !event.ctrlKey && !event.metaKey) {
          event.preventDefault()
          setOpen(true)
        }
      }}>{children}</a>
      {player(href, url, title)}
      {open && <ImageLightbox images={[{ src: url, alt: typeof children === 'string' ? children : '' }]}
        initialIndex={0} onClose={() => setOpen(false)} />}
    </>
  },
}

export function monitorMarkdown(text: string, address: ResourceAddress, interpretMarkers: boolean) {
  // A phone may be the only available copy of a long log. Keep its tail visible without parsing pathological lines.
  if (clampOversizedMarkdownLines(text) !== text) return <pre className="message-streaming-plain">{text}</pre>
  return <Address.Provider value={address}>
    {renderMarkdown(text, undefined, 'zh-CN', interpretMarkers, components)}
  </Address.Provider>
}

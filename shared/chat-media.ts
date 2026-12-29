export const chatMediaScheme = 'chill-vibe-media'

const mediaTypes = new Map(Object.entries({
  mp3: 'audio/mpeg', wav: 'audio/wav', ogg: 'audio/ogg', oga: 'audio/ogg',
  opus: 'audio/ogg', aac: 'audio/aac', m4a: 'audio/mp4', flac: 'audio/flac', weba: 'audio/webm',
  mp4: 'video/mp4', webm: 'video/webm', mov: 'video/quicktime', m4v: 'video/mp4', ogv: 'video/ogg',
}))

export const mediaType = (path: string) =>
  mediaTypes.get(/\.([a-z0-9]+)$/i.exec(path)?.[1]?.toLowerCase() ?? '')

export const chatMediaSource = (raw?: string, workspace?: string) => {
  if (!raw) return null
  const src = raw.trim().replace(/^sandbox:\/*(?=[a-z]:[\\/])/i, '')
  const remote = /^https?:\/\//i.test(src)
  if (!remote && (/^[\\/]{2}/.test(src) || (/^[a-z][\w+.-]*:/i.test(src) && !/^(?:[a-z]:[\\/]|file:\/\/)/i.test(src)))) return null
  const path = src.split(/[?#]/, 1)[0]!
  const type = mediaType(path)
  if (!type) return null
  const kind: 'audio' | 'video' = type.startsWith('audio/') ? 'audio' : 'video'
  const params = new URLSearchParams({ src: path })
  if (workspace) params.set('workspace', workspace)
  return { kind, src: remote ? src : `${chatMediaScheme}://local/?${params}` }
}

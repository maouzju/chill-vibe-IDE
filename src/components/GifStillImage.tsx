import { useEffect, useState } from 'react'
import type { ComponentProps } from 'react'

import { isGifImageSrc, loadGifPoster } from './gif-still'

// GIF 缩略图：只显示第一帧（带 data-lightbox-src 让看图器仍拿原图播放）。
// 取帧失败时退回原图——宁可在缩略图里动，也不要裂图。
export const GifStillImage = ({
  mimeType,
  className,
  src,
  ...rest
}: ComponentProps<'img'> & { mimeType?: string }) => {
  const gif = isGifImageSrc(typeof src === 'string' ? src : undefined, mimeType)
  const [poster, setPoster] = useState<{ src: string; url: string | null } | null>(null)

  useEffect(() => {
    if (!gif || typeof src !== 'string') return
    let cancelled = false
    loadGifPoster(src).then(
      (url) => { if (!cancelled) setPoster({ src, url }) },
      () => { if (!cancelled) setPoster({ src, url: null }) },
    )
    return () => { cancelled = true }
  }, [gif, src])

  if (!gif) return <img {...rest} className={className} src={src} />

  const settled = poster && poster.src === src ? poster : null
  const state = !settled ? 'pending' : settled.url ? 'still' : 'fallback'
  const classes = [className, 'gif-still-image', state === 'pending' ? 'is-gif-pending' : '', state === 'still' ? 'is-gif-still' : '']
    .filter(Boolean)
    .join(' ')

  return (
    <span className={`gif-still-wrap${state === 'still' ? ' has-badge' : ''}`}>
      <img
        {...rest}
        className={classes}
        src={state === 'still' ? settled!.url! : src}
        data-lightbox-src={src as string}
      />
    </span>
  )
}

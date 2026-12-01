import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import type { ComponentProps } from 'react'

import { isGifImageSrc, loadGifPoster, resolveGifDisplay } from './gif-still'

// 聊天里的 GIF：在视口里就播放；滚出视口 / 窗口隐藏时换成首帧定格，浏览器就不再解码看不见的动图。
// 2026-12-01 用户反馈 v0.22.10 的「缩略图永远只显示首帧」太死板，改成按可见性播放。
// 首帧懒生成：第一次离开视口才去取，从没滚出去过的 GIF 不付这笔开销。带 data-lightbox-src 让看图器拿原图。

const subscribeVisibility = (onChange: () => void) => {
  document.addEventListener('visibilitychange', onChange)
  return () => document.removeEventListener('visibilitychange', onChange)
}
const getPageVisible = () => document.visibilityState !== 'hidden'
const getServerPageVisible = () => true

export const GifStillImage = ({
  mimeType,
  className,
  src,
  ...rest
}: ComponentProps<'img'> & { mimeType?: string }) => {
  const gif = isGifImageSrc(typeof src === 'string' ? src : undefined, mimeType)
  const wrapRef = useRef<HTMLSpanElement>(null)
  const [inView, setInView] = useState(true)
  const [poster, setPoster] = useState<{ src: string; url: string | null } | null>(null)
  const pageVisible = useSyncExternalStore(subscribeVisibility, getPageVisible, getServerPageVisible)

  useEffect(() => {
    const node = wrapRef.current
    if (!gif || !node || typeof IntersectionObserver === 'undefined') return
    const observer = new IntersectionObserver(
      (entries) => {
        const entry = entries[entries.length - 1]
        if (entry) setInView(entry.isIntersecting)
      },
      // 提前一点开播，滚进来时已经在动
      { rootMargin: '200px 0px' },
    )
    observer.observe(node)
    return () => observer.disconnect()
  }, [gif])

  const playing = inView && pageVisible
  const posterReady = poster && poster.src === src
  useEffect(() => {
    if (!gif || playing || posterReady || typeof src !== 'string') return
    let cancelled = false
    loadGifPoster(src).then(
      (url) => { if (!cancelled) setPoster({ src, url }) },
      () => { if (!cancelled) setPoster({ src, url: null }) },
    )
    return () => { cancelled = true }
  }, [gif, playing, posterReady, src])

  if (!gif || typeof src !== 'string') return <img {...rest} className={className} src={src} />

  const display = resolveGifDisplay({ src, inView, pageVisible, posterUrl: posterReady ? poster.url : null })
  const classes = [className, 'gif-still-image', display.frozen ? 'is-gif-still' : ''].filter(Boolean).join(' ')

  return (
    <span ref={wrapRef} className="gif-still-wrap">
      <img {...rest} className={classes} src={display.src} data-lightbox-src={src} />
    </span>
  )
}

import assert from 'node:assert/strict'
import test from 'node:test'

import { isGifImageSrc } from '../src/components/gif-still.ts'
import { collectSiblingLightboxImages } from '../src/components/image-lightbox-math.ts'

test('isGifImageSrc recognises gif sources across every src shape the chat uses', () => {
  // 本地路径走自定义协议，真正的文件名在 src 查询参数里
  assert.equal(isGifImageSrc('chill-vibe-local-image://local/?src=D%3A%5Cdemo%5Cflow.GIF&workspace=D%3A%5Cdemo'), true)
  assert.equal(isGifImageSrc('chill-vibe-local-image://local/?src=shots%2Fflow.png'), false)
  assert.equal(isGifImageSrc('https://example.com/a/loop.gif?x=1'), true)
  assert.equal(isGifImageSrc('data:image/gif;base64,R0lGODlh'), true)
  assert.equal(isGifImageSrc('data:image/png;base64,iVBOR'), false)
  assert.equal(isGifImageSrc('/api/attachments/abc123', 'image/gif'), true)
  assert.equal(isGifImageSrc('/api/attachments/abc123', 'image/png'), false)
  assert.equal(isGifImageSrc('/api/chat-resource?cardId=chat&src=focus.gif'), true)
  assert.equal(isGifImageSrc('http://localhost:8791/api/chat-resource?src=focus.gif'), true)
  assert.equal(isGifImageSrc('https://example.org/?src=focus.gif'), false)
  assert.equal(isGifImageSrc(undefined), false)
})

test('lightbox collection prefers the original src over a frozen poster', () => {
  const poster = { currentSrc: 'blob:poster', src: 'blob:poster', alt: 'x', dataset: { lightboxSrc: 'https://e.com/a.gif' } }
  const target = poster as unknown as HTMLImageElement
  const scope = { querySelectorAll: () => [target] }
  ;(target as unknown as { closest: () => unknown }).closest = () => scope
  const result = collectSiblingLightboxImages(target)
  assert.equal(result.images[0]?.src, 'https://e.com/a.gif')
})

test('gif plays only while on screen and the page is visible; otherwise it shows the still poster', async () => {
  const { resolveGifDisplay } = await import('../src/components/gif-still.ts')
  const original = 'https://e.com/a.gif'
  // 在视口里、页面可见：播原图（不用等首帧生成）
  assert.deepEqual(resolveGifDisplay({ src: original, inView: true, pageVisible: true, posterUrl: null }), { src: original, frozen: false })
  assert.deepEqual(resolveGifDisplay({ src: original, inView: true, pageVisible: true, posterUrl: 'blob:p' }), { src: original, frozen: false })
  // 滚出视口或窗口隐藏：换成首帧，停掉解码
  assert.deepEqual(resolveGifDisplay({ src: original, inView: false, pageVisible: true, posterUrl: 'blob:p' }), { src: 'blob:p', frozen: true })
  assert.deepEqual(resolveGifDisplay({ src: original, inView: true, pageVisible: false, posterUrl: 'blob:p' }), { src: 'blob:p', frozen: true })
  // 首帧还没好：退回原图，宁可动也不裂图
  assert.deepEqual(resolveGifDisplay({ src: original, inView: false, pageVisible: true, posterUrl: null }), { src: original, frozen: false })
})

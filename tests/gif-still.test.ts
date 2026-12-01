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

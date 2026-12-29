import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtemp, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { serveChatMedia } from '../electron/chat-media.ts'
import { chatMediaSource } from '../shared/chat-media.ts'
import * as React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

import { resolveLocalImageRequestTarget } from '../electron/local-image-protocol.ts'
import { getLocalImageProtocolUrl, localImageProtocolScheme, resolveMarkdownImageSrc } from '../shared/local-image-protocol.ts'
import { renderMarkdown } from '../src/components/chat-card-rendering.tsx'

;(globalThis as typeof globalThis & { React: typeof React }).React = React

const localImageScheme = localImageProtocolScheme

const renderMarkdownHtml = (content: string, workspacePath?: string) =>
  renderToStaticMarkup(<div>{renderMarkdown(content, workspacePath)}</div>)

const extractImgSrc = (html: string) => {
  const match = html.match(/<img[^>]*\bsrc="([^"]*)"/)
  return match?.[1]?.replace(/&amp;/g, '&')
}

test('renderMarkdown rewrites a workspace-relative image path to the local image protocol', () => {
  const html = renderMarkdownHtml('![预览](screenshots/preview.png)', 'D:\\proj')
  const src = extractImgSrc(html)

  assert.ok(src, `expected an <img> in: ${html}`)
  assert.ok(
    src.startsWith(`${localImageScheme}://`),
    `expected local image protocol src, got: ${src}`,
  )

  const parsed = new URL(src)
  assert.equal(parsed.searchParams.get('src'), 'screenshots/preview.png')
  assert.equal(parsed.searchParams.get('workspace'), 'D:\\proj')
})

test('renderMarkdown rewrites an absolute Windows image path to the local image protocol', () => {
  // CommonMark would eat single backslashes in the destination, so the
  // renderer normalizes them to forward slashes before parsing.
  const html = renderMarkdownHtml('![预览](D:\\proj\\shot.png)')
  const src = extractImgSrc(html)

  assert.ok(src, `expected an <img> in: ${html}`)
  assert.ok(src.startsWith(`${localImageScheme}://`), `expected local image protocol src, got: ${src}`)
  assert.equal(new URL(src).searchParams.get('src'), 'D:/proj/shot.png')
})

test('renderMarkdown keeps balanced parentheses inside a Windows image path', () => {
  const html = renderMarkdownHtml('![预览](D:\\proj\\shot(1).png)')
  const src = extractImgSrc(html)

  assert.ok(src, `expected an <img> in: ${html}`)
  assert.equal(new URL(src).searchParams.get('src'), 'D:/proj/shot(1).png')
})

test('renderMarkdown normalizes a Windows image reference destination', () => {
  const html = renderMarkdownHtml('![预览][shot]\n\n[shot]: D:\\proj\\shot.png')
  const src = extractImgSrc(html)

  assert.ok(src, `expected an <img> in: ${html}`)
  assert.equal(new URL(src).searchParams.get('src'), 'D:/proj/shot.png')
})

test('resolveLocalImageRequestTarget resolves a forward-slash Windows image path', () => {
  const requestUrl = getLocalImageProtocolUrl('D:/proj/shot.png')
  assert.equal(resolveLocalImageRequestTarget(requestUrl), 'D:\\proj\\shot.png')
})

test('renderMarkdown rewrites a file:// image URL to the local image protocol', () => {
  const html = renderMarkdownHtml('![shot](file:///D:/proj/shot.png)')
  const src = extractImgSrc(html)

  assert.ok(src, `expected an <img> in: ${html}`)
  assert.ok(src.startsWith(`${localImageScheme}://`), `expected local image protocol src, got: ${src}`)
  assert.equal(new URL(src).searchParams.get('src'), 'file:///D:/proj/shot.png')
})

test('renderMarkdown rewrites a Claude sandbox: image URL to the local image protocol', () => {
  const html = renderMarkdownHtml('![对照](sandbox:/D:/Git/example-wiki/shots/daily-all.jpg)')
  const src = extractImgSrc(html)

  assert.ok(src, `expected an <img> in: ${html}`)
  assert.ok(src.startsWith(`${localImageScheme}://`), `expected local image protocol src, got: ${src}`)
  assert.equal(new URL(src).searchParams.get('src'), 'D:/Git/example-wiki/shots/daily-all.jpg')
})

test('renderMarkdown routes a percent-encoded Claude sandbox: image URL without double-decoding', () => {
  const html = renderMarkdownHtml('![图](sandbox:/D:/Git/example-wiki/my%20proj/shots/a%20b.png)')
  const src = extractImgSrc(html)

  assert.ok(src, `expected an <img> in: ${html}`)
  assert.ok(src.startsWith(`${localImageScheme}://`), `expected local image protocol src, got: ${src}`)
  // 渲染端不解码，编码态交给主进程解一次。
  assert.equal(new URL(src).searchParams.get('src'), 'D:/Git/example-wiki/my%20proj/shots/a%20b.png')
  assert.equal(
    resolveLocalImageRequestTarget(src),
    'D:\\Git\\example-wiki\\my proj\\shots\\a b.png',
  )
})

test('renderMarkdown routes sandbox: paths without a leading slash or with a lowercase drive', () => {
  for (const [url, expected] of [
    ['sandbox:D:/Git/example-wiki/shots/daily-all.jpg', 'D:\\Git\\example-wiki\\shots\\daily-all.jpg'],
    ['sandbox:/d:/Git/example-wiki/shots/daily-all.jpg', 'd:\\Git\\example-wiki\\shots\\daily-all.jpg'],
  ] as const) {
    const html = renderMarkdownHtml(`![对照](${url})`)
    const src = extractImgSrc(html)
    assert.ok(src, `expected an <img> in: ${html}`)
    assert.ok(src.startsWith(`${localImageScheme}://`), `expected local image protocol src, got: ${src}`)
    assert.equal(resolveLocalImageRequestTarget(src), expected)
  }
})

test('resolveLocalImageRequestTarget resolves a sandbox: path that reached the protocol', () => {
  const resolved = resolveMarkdownImageSrc('sandbox:/D:/Git/example-wiki/shots/daily-all.jpg')
  assert.ok(resolved)
  assert.equal(resolveLocalImageRequestTarget(resolved), 'D:\\Git\\example-wiki\\shots\\daily-all.jpg')
})

test('renderMarkdown keeps sandbox: links out of the anchor href', () => {
  const html = renderMarkdownHtml('[文件](sandbox:/D:/Git/example-wiki/shots/daily-all.jpg)')
  assert.doesNotMatch(html, /href="sandbox:/i)
})

test('renderMarkdown keeps http(s), data and attachment image sources untouched', () => {
  for (const passthrough of [
    'https://example.com/a.png',
    'data:image/png;base64,AAAA',
    'chill-vibe-attachment://local/att-1',
  ]) {
    const html = renderMarkdownHtml(`![x](${passthrough})`)
    const src = extractImgSrc(html)
    assert.equal(src, passthrough, `expected passthrough for ${passthrough}, got: ${src}`)
  }
})

test('renderMarkdown keeps the image alt text', () => {
  const html = renderMarkdownHtml('![预览](screenshots/preview.png)', 'D:\\proj')
  assert.ok(html.includes('alt="预览"'), `expected alt to survive: ${html}`)
})

test('resolveLocalImageRequestTarget resolves a workspace-relative image path', () => {
  const requestUrl = getLocalImageProtocolUrl('screenshots/preview.png', 'D:\\proj')
  assert.equal(resolveLocalImageRequestTarget(requestUrl), 'D:\\proj\\screenshots\\preview.png')
})

test('resolveLocalImageRequestTarget resolves an absolute Windows image path', () => {
  const requestUrl = getLocalImageProtocolUrl('D:\\proj\\shot.png')
  assert.equal(resolveLocalImageRequestTarget(requestUrl), 'D:\\proj\\shot.png')
})

test('resolveLocalImageRequestTarget resolves a file:// image URL', () => {
  const requestUrl = getLocalImageProtocolUrl('file:///D:/proj/shot.png')
  assert.equal(resolveLocalImageRequestTarget(requestUrl), 'D:\\proj\\shot.png')
})

test('resolveLocalImageRequestTarget rejects non-image extensions', () => {
  const requestUrl = getLocalImageProtocolUrl('D:\\proj\\notes.txt')
  assert.equal(resolveLocalImageRequestTarget(requestUrl), null)
})

test('resolveLocalImageRequestTarget rejects malformed or empty requests', () => {
  assert.equal(resolveLocalImageRequestTarget('not a url'), null)
  assert.equal(resolveLocalImageRequestTarget(`${localImageScheme}://local/?src=`), null)
  assert.equal(resolveLocalImageRequestTarget(`${localImageScheme}://local/`), null)
})

test('chat plays linked and embedded media inline without loading history or changing code samples', () => {
  const html = renderMarkdownHtml('[试听](C:/Users/demo/音效/提示.WAV) ![片段](clip.webm) [网络](https://example.org/a.mp3?v=1) `out/test.ogg`', 'D:/work')
  assert.doesNotMatch(renderMarkdownHtml('`ffmpeg -i voice.wav output.mp3`'), /<audio /)
  assert.equal(renderMarkdownHtml('[`take.mp3`](take.mp3)').match(/<audio /g)?.length, 1)
  assert.match(renderMarkdownHtml('C:/Users/demo/clips/试听 1.wav'), /<audio /)
  assert.equal(html.match(/<audio /g)?.length, 3, html)
  assert.match(html, /<video /)
  assert.match(html, /src="https:\/\/example.org\/a.mp3\?v=1"/)
  assert.equal(html.match(/preload="none"/g)?.length, 4)
  assert.doesNotMatch(html, /autoPlay|<img/i)
  assert.doesNotMatch(renderMarkdownHtml('```\nclip.mp3\n```\n[文档](a.mp3.txt) [网页](https://example.org/?q=x.wav)'), /<(audio|video) /)
})

test('desktop chat media returns bounded seekable streams and rejects non-media files', async t => {
  const dir = await mkdtemp(path.join(tmpdir(), 'chat-media-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  await writeFile(path.join(dir, '试听 1.wav'), '0123456789')
  const src = chatMediaSource(encodeURIComponent('试听 1.wav'), dir)!.src
  const read = (range: string) => serveChatMedia(new Request(src, { headers: { range } }))
  const partial = await read('bytes=3-5')
  assert.equal(partial.status, 206)
  assert.equal(partial.headers.get('Content-Range'), 'bytes 3-5/10')
  assert.equal(partial.headers.get('Content-Type'), 'audio/wav')
  assert.equal(await partial.text(), '345')
  assert.equal(await (await read('bytes=-2')).text(), '89')
  assert.equal((await read('bytes=12-')).status, 416)
  await writeFile(path.join(dir, 'private.txt'), 'private')
  const url = new URL(src)
  url.searchParams.set('src', 'private.txt')
  assert.equal((await serveChatMedia(new Request(url))).status, 404)
})

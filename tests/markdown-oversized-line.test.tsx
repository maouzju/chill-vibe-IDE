import assert from 'node:assert/strict'
import test from 'node:test'
import * as React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

import { clampOversizedMarkdownLines, renderMarkdown } from '../src/components/chat-card-rendering.tsx'

;(globalThis as typeof globalThis & { React: typeof React }).React = React

// 2026-12-04 现场：中转站把整页 Cloudflare 拦截网页当报错返回，1.3MB、单行最长 47.8 万字符的压缩 JS。
// 这里按那一行的长相造样本：行首一个没闭合的 `[`，后面跟一长串压缩 JS。
const minifiedChunk =
  'function r(o){var n=t[o];if(void 0!==n)return n.exports;var a=t[o]={id:o,loaded:!1,exports:{}};'
  + 'return e[o].call(a.exports,a,a.exports,r),a.loaded=!0,a.exports}r.m=e,r.c=t,www.example.com,'
const buildMinifiedLine = (length: number) =>
  `(()=>{"use strict";var e=[{},t={};${minifiedChunk.repeat(Math.ceil(length / minifiedChunk.length))}`.slice(0, length)

test('a single oversized line renders within a frame budget instead of freezing the window', () => {
  const content = `上游返回了一个网页：\n${buildMinifiedLine(200_000)}\n结尾还有一行正文。`

  const startedAt = performance.now()
  const html = renderToStaticMarkup(renderMarkdown(content))
  const elapsedMs = performance.now() - startedAt

  assert.ok(elapsedMs < 3_000, `rendering took ${elapsedMs.toFixed(0)}ms`)
  assert.match(html, /上游返回了一个网页/)
  assert.match(html, /结尾还有一行正文/)
  assert.match(html, /此行过长，已省略 198,000 个字符/)
})

test('clampOversizedMarkdownLines keeps ordinary content byte-for-byte', () => {
  const content = `# 标题\n\n**加粗** 和 \`code\`\n\n${'普通的一长行。'.repeat(2_000)}`
  assert.equal(clampOversizedMarkdownLines(content), content)
})

test('clampOversizedMarkdownLines cuts only the oversized line and says how much was dropped', () => {
  const oversized = buildMinifiedLine(50_000)
  const clamped = clampOversizedMarkdownLines(`before\n${oversized}\nafter`, 'en')
  const lines = clamped.split('\n')

  assert.equal(lines.length, 3)
  assert.equal(lines[0], 'before')
  assert.equal(lines[2], 'after')
  assert.ok(lines[1]!.startsWith(oversized.slice(0, 2_000)))
  assert.match(lines[1]!, /line too long, 48,000 characters omitted/)
  assert.ok(lines[1]!.length < 2_200)
})

test('clampOversizedMarkdownLines leaves fenced code and inline image payloads alone', () => {
  const longCodeLine = 'x'.repeat(60_000)
  const fenced = `\`\`\`json\n${longCodeLine}\n\`\`\`\n`
  assert.equal(clampOversizedMarkdownLines(fenced), fenced)

  const image = `![shot](data:image/png;base64,${'A'.repeat(60_000)})`
  assert.equal(clampOversizedMarkdownLines(image), image)
})

test('an oversized line after a closed fence is still clamped', () => {
  const content = `\`\`\`\nshort\n\`\`\`\n${buildMinifiedLine(30_000)}`
  const clamped = clampOversizedMarkdownLines(content)
  assert.ok(clamped.length < 3_000)
  assert.match(clamped, /此行过长，已省略 28,000 个字符/)
})

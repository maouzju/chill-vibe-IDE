import assert from 'node:assert/strict'
import test from 'node:test'

import { buildStreamErrorPayload } from '../server/chat-manager.ts'
import { compactStreamErrorMessage, maxStreamErrorMessageChars } from '../shared/stream-error-text.ts'

// 2026-12-04 现场：Gemini 中转站被 Cloudflare 拦截，CLI 把整页拦截网页（1,306,758 字符）当报错交上来。
const buildChallengePage = (length: number) => {
  const head =
    '<!DOCTYPE html><html lang="en"><head>\n    <meta name="ray-id" content="a649664d1ef6043d">\n'
    + '  <meta charset="utf-8" data-next-head=""><title data-next-head="">请稍候... - Cloudflare</title>'
    + '<style>*,:after,:before{box-sizing:border-box}</style></head><body><script defer="">'
  const tail = '</script></body></html>'
  return head + 'var e=[t[o],n.exports];'.repeat(Math.ceil(length / 23)).slice(0, length - head.length - tail.length) + tail
}

test('ordinary provider errors pass through untouched', () => {
  const message = 'Selected model is at capacity. Please try a different model.'
  assert.equal(compactStreamErrorMessage(message), message)

  const nearLimit = 'x'.repeat(maxStreamErrorMessageChars)
  assert.equal(compactStreamErrorMessage(nearLimit), nearLimit)
})

test('a web page returned as the error collapses to one sentence that names the page title', () => {
  const compacted = compactStreamErrorMessage(buildChallengePage(1_306_758))

  assert.ok(compacted.length < 400, `still ${compacted.length} chars`)
  assert.match(compacted, /请稍候\.\.\. - Cloudflare/)
  assert.match(compacted, /1,306,758/)
  assert.doesNotMatch(compacted, /<html|<script|box-sizing/)
})

test('the web-page summary follows the request language', () => {
  const compacted = compactStreamErrorMessage(buildChallengePage(50_000), 'en')
  assert.match(compacted, /web page instead of an API response/)
  assert.match(compacted, /请稍候\.\.\. - Cloudflare/)
})

test('a web page without a title still collapses', () => {
  const page = `<html><body>${'<div>blocked</div>'.repeat(2_000)}</body></html>`
  const compacted = compactStreamErrorMessage(page)
  assert.ok(compacted.length < 400)
  assert.doesNotMatch(compacted, /<div>/)
})

test('an oversized non-HTML error keeps its head and says how much was dropped', () => {
  const message = `API Error: 500 upstream exploded. ${'stack frame; '.repeat(5_000)}`
  const compacted = compactStreamErrorMessage(message)

  assert.ok(compacted.startsWith('API Error: 500 upstream exploded.'))
  assert.ok(compacted.length < maxStreamErrorMessageChars + 200)
  assert.match(compacted, /报错过长，已省略 [\d,]+ 个字符/)
})

test('stream error payloads never carry a megabyte of error text to the renderer', () => {
  const payload = buildStreamErrorPayload(buildChallengePage(1_306_758), undefined, {
    recoverable: true,
    recoveryMode: 'resume-session',
  }, 'session-1')

  assert.ok(payload.message.length < 400)
  assert.equal(payload.recoverable, true)
  assert.equal(payload.sessionId, 'session-1')
})

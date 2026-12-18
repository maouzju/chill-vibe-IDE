import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { channel } from 'node:diagnostics_channel'
import http from 'node:http'
import { once } from 'node:events'
import { describe, it } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import zlib from 'node:zlib'

import { classifyProviderStreamErrorRecovery } from '../server/provider-stream-recovery.ts'
import { observeCodexTurn } from '../server/codex-silence.ts'
import { startResilientProxyServer, subscribeResilientProxyRetries } from '../server/resilient-proxy.ts'

const readJsonBody = async (request: http.IncomingMessage) => {
  const chunks: Buffer[] = []
  for await (const chunk of request) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
  }

  return JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>
}

const parseSseDeltaText = (payload: string) => {
  const deltas: string[] = []
  for (const block of payload.split(/\r?\n\r?\n/)) {
    const dataLine = block
      .split(/\r?\n/)
      .find((line) => line.startsWith('data: '))
    if (!dataLine) {
      continue
    }

    const data = dataLine.slice(6)
    if (!data || data === '[DONE]') {
      continue
    }

    try {
      const parsed = JSON.parse(data) as Record<string, unknown>
      if (
        parsed.type === 'content_block_delta' &&
        typeof parsed.delta === 'object' &&
        parsed.delta !== null &&
        'text' in parsed.delta &&
        typeof parsed.delta.text === 'string'
      ) {
        deltas.push(parsed.delta.text)
      }
    } catch {
      // Ignore unrelated SSE blocks.
    }
  }

  return deltas.join('')
}

const parseResponsesSseDeltaText = (payload: string) => {
  const deltas: string[] = []
  for (const block of payload.split(/\r?\n\r?\n/)) {
    const dataLine = block
      .split(/\r?\n/)
      .find((line) => line.startsWith('data: '))
    if (!dataLine) {
      continue
    }

    const data = dataLine.slice(6)
    if (!data || data === '[DONE]') {
      continue
    }

    try {
      const parsed = JSON.parse(data) as Record<string, unknown>
      if (parsed.type === 'response.output_text.delta' && typeof parsed.delta === 'string') {
        deltas.push(parsed.delta)
      }
    } catch {
      // Ignore unrelated SSE blocks.
    }
  }

  return deltas.join('')
}

const hasResponsesCompletedEvent = (payload: string) => {
  for (const block of payload.split(/\r?\n\r?\n/)) {
    const dataLine = block
      .split(/\r?\n/)
      .find((line) => line.startsWith('data: '))
    if (!dataLine) {
      continue
    }

    const data = dataLine.slice(6)
    if (!data || data === '[DONE]') {
      continue
    }

    try {
      const parsed = JSON.parse(data) as Record<string, unknown>
      if (parsed.type === 'response.completed') {
        return true
      }
    } catch {
      // Ignore unrelated SSE blocks.
    }
  }

  return false
}

const parseSseEvents = (payload: string) => {
  const events: Array<Record<string, unknown>> = []
  for (const block of payload.split(/\r?\n\r?\n/)) {
    const dataLine = block.split(/\r?\n/).find((line) => line.startsWith('data: '))
    const data = dataLine?.slice(6)
    if (!data || data === '[DONE]') {
      continue
    }

    events.push(JSON.parse(data) as Record<string, unknown>)
  }

  return events
}

const writeSseEvents = (response: http.ServerResponse, events: Array<Record<string, unknown>>) => {
  for (const event of events) {
    response.write(`event: ${String(event.type)}\ndata: ${JSON.stringify(event)}\n\n`)
  }
}

const waitFor = async (predicate: () => boolean, timeoutMs = 5_000) => {
  const deadline = Date.now() + timeoutMs
  while (!predicate()) {
    if (Date.now() > deadline) {
      throw new Error('Timed out waiting for the test condition.')
    }

    await delay(5)
  }
}

const drainRequest = async (request: http.IncomingMessage) => {
  for await (const chunk of request) {
    void chunk
  }
}

const listenOnLoopback = async (server: http.Server) => {
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  if (!address || typeof address === 'string') {
    throw new Error('Failed to bind upstream test server.')
  }

  return `http://127.0.0.1:${address.port}`
}

const closeServer = async (server: http.Server) => {
  server.closeAllConnections()
  server.close()
  await once(server, 'close').catch(() => undefined)
}


const makeTempDataDir = async () => {
  const os = await import('node:os')
  const nodePath = await import('node:path')
  const fsp = await import('node:fs/promises')
  return fsp.mkdtemp(nodePath.join(os.tmpdir(), 'chill-vibe-relay-stats-'))
}

const removeTempDir = async (dir: string) => {
  const fsp = await import('node:fs/promises')
  await fsp.rm(dir, { recursive: true, force: true }).catch(() => undefined)
}

describe('internal resilient proxy', () => {
  it('forwards Responses media over 32 MiB intact on retry and compaction', async () => {
    const received: string[] = []
    const upstream = http.createServer(async (request, response) => {
      const hash = createHash('sha256')
      for await (const chunk of request) hash.update(chunk)
      received.push(hash.digest('hex'))
      if (received.length === 1) return response.writeHead(503).end()
      if (request.url === '/v1/responses/compact') return response.end('compact')
      response.setHeader('content-type', 'text/event-stream')
      writeSseEvents(response, [{ type: 'response.completed', response: { id: 'resp_media' } }])
      response.end()
    })
    const proxy = await startResilientProxyServer({
      provider: 'codex', upstreamBaseUrl: await listenOnLoopback(upstream), maxRecoveryRetries: 1, retryDelayBaseMs: 1,
    })
    try {
      const body = Buffer.from('{ "input": "data:audio/wav;base64,' + 'A'.repeat(32 * 1024 * 1024) + '", "stream": true }')
      const digest = createHash('sha256').update(body).digest('hex')
      const init = { method: 'POST', headers: { 'content-type': 'application/json' }, body }
      const reply = await fetch(proxy.origin + '/responses', init)
      assert.equal(reply.status, 200)
      assert.ok(hasResponsesCompletedEvent(await reply.text()))
      assert.equal(await (await fetch(proxy.origin + '/v1/responses/compact', init)).text(), 'compact')
      assert.deepEqual(received, [digest, digest, digest])
    } finally {
      await proxy.stop()
      await closeServer(upstream)
    }
  })

  it('preserves HTTP 413 in the SSE error when an interrupted Responses stream is retried', async () => {
    let attempts = 0
    const upstream = http.createServer((request, response) => {
      request.resume()
      if (++attempts === 1) {
        response.writeHead(200, { 'content-type': 'text/event-stream' }).end(': keepalive\n\n')
        return
      }
      response.writeHead(413).end('limit exceeded')
    })
    const proxy = await startResilientProxyServer({
      provider: 'codex', upstreamBaseUrl: await listenOnLoopback(upstream), maxRecoveryRetries: 2, retryDelayBaseMs: 1,
    })
    try {
      const reply = await fetch(proxy.origin + '/responses', {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"stream":true}',
      })
      assert.equal(reply.status, 200)
      assert.match(await reply.text(), /HTTP 413: limit exceeded/)
      assert.equal(attempts, 2)
    } finally {
      await proxy.stop()
      await closeServer(upstream)
    }
  })

  it('routes tool generation events through the shared Responses proxy to just the matching turn', async () => {
    const upstream = http.createServer(async (request, response) => {
      await drainRequest(request)
      response.writeHead(200, { 'Content-Type': 'text/event-stream', Connection: 'close' })
      writeSseEvents(response, [
        { type: 'response.custom_tool_call_input.delta', delta: 'argument' },
        { type: 'response.function_call_arguments.delta', delta: ' ' },
        { type: 'response.completed', response: { status: 'completed', output: [] } },
      ])
      response.end()
    })
    const proxy = await startResilientProxyServer({
      provider: 'codex', upstreamBaseUrl: await listenOnLoopback(upstream), maxRecoveryRetries: 0,
    })
    const events: string[] = []
    const stop = observeCodexTurn('thread', 'live', kind => events.push(kind))
    const other = observeCodexTurn('thread', 'old', () => events.push('wrong turn'))
    try {
      const client = http.request(`${proxy.clientBaseUrl}/responses`, {
        agent: false,
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-codex-turn-metadata': JSON.stringify({ thread_id: 'thread', turn_id: 'live' }),
        },
      })
      client.end(JSON.stringify({ input: 'hello', stream: true, model: 'test' }))
      const [response] = await once(client, 'response')
      let body = ''
      for await (const chunk of response.setEncoding('utf8')) body += chunk
      assert.equal(hasResponsesCompletedEvent(body), true)
      assert.deepEqual(events, ['response.custom_tool_call_input.delta'])
    } finally {
      other()
      stop()
      await proxy.stop()
      await closeServer(upstream)
    }
  })

  it('still enforces an explicit Responses body limit before contacting the upstream', async () => {
    let attempts = 0
    const upstream = http.createServer((_request, response) => {
      attempts++
      response.end()
    })
    const proxy = await startResilientProxyServer({
      provider: 'codex', upstreamBaseUrl: await listenOnLoopback(upstream), maxRequestBodyBytes: 8,
    })
    try {
      const reply = await fetch(proxy.origin + '/v1/responses', { method: 'POST', body: '{"stream":true}' })
      assert.equal(reply.status, 413)
      await reply.text()
      assert.equal(attempts, 0)
    } finally {
      await proxy.stop()
      await closeServer(upstream)
    }
  })

  it('strips content-encoding from gzip upstream streams so clients never hit ZlibError', async () => {
    let upstreamAcceptEncoding: string | undefined

    const upstream = http.createServer(async (request, response) => {
      if (request.method !== 'POST' || request.url !== '/v1/messages') {
        response.statusCode = 404
        response.end('not found')
        return
      }

      upstreamAcceptEncoding = request.headers['accept-encoding'] as string | undefined
      await readJsonBody(request)

      const sse = [
        'event: message_start',
        'data: {"type":"message_start","message":{"id":"msg-1","model":"claude-opus-4-7"}}',
        '',
        'event: content_block_delta',
        'data: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"Hello gzip"}}',
        '',
        'event: message_stop',
        'data: {"type":"message_stop"}',
        '',
        '',
      ].join('\n')

      response.statusCode = 200
      response.setHeader('Content-Type', 'text/event-stream')
      response.setHeader('Content-Encoding', 'gzip')
      response.end(zlib.gzipSync(sse))
    })

    upstream.listen(0, '127.0.0.1')
    await once(upstream, 'listening')
    const address = upstream.address()
    if (!address || typeof address === 'string') {
      throw new Error('Failed to bind upstream test server.')
    }

    const proxy = await startResilientProxyServer({
      provider: 'claude',
      upstreamBaseUrl: `http://127.0.0.1:${address.port}`,
      maxRecoveryRetries: 0,
    })

    try {
      const response = await fetch(`${proxy.clientBaseUrl}/v1/messages`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Accept-Encoding': 'gzip, deflate, br',
          'x-api-key': 'sk-test',
        },
        body: JSON.stringify({
          model: 'claude-opus-4-7',
          stream: true,
          messages: [{ role: 'user', content: 'hi' }],
        }),
      })

      assert.equal(response.status, 200)
      assert.equal(response.headers.get('content-encoding'), null)
      assert.equal(parseSseDeltaText(await response.text()), 'Hello gzip')
      assert.equal(upstreamAcceptEncoding, 'identity')
    } finally {
      await proxy.stop()
      upstream.close()
      await once(upstream, 'close').catch(() => undefined)
    }
  })

  it('honors unlimited recovery retries for long-running streams', async () => {
    let requestCount = 0

    const upstream = http.createServer(async (request, response) => {
      if (request.method !== 'POST' || request.url !== '/v1/messages') {
        response.statusCode = 404
        response.end('not found')
        return
      }

      requestCount += 1
      await readJsonBody(request)

      response.statusCode = 200
      response.setHeader('Content-Type', 'text/event-stream')
      response.write('event: message_start\n')
      response.write('data: {"type":"message_start","message":{"id":"msg-1","model":"claude-opus-4-7"}}\n\n')

      if (requestCount < 4) {
        response.write('event: content_block_delta\n')
        response.write(`data: {"type":"content_block_delta","delta":{"type":"text_delta","text":"part-${requestCount} "}}\n\n`)
        response.end()
        return
      }

      response.write('event: content_block_delta\n')
      response.write('data: {"type":"content_block_delta","delta":{"type":"text_delta","text":"done"}}\n\n')
      response.write('event: message_delta\n')
      response.write('data: {"type":"message_delta","delta":{"stop_reason":"end_turn","stop_sequence":null},"usage":{"output_tokens":1}}\n\n')
      response.end()
    })

    upstream.listen(0, '127.0.0.1')
    await once(upstream, 'listening')
    const address = upstream.address()
    if (!address || typeof address === 'string') {
      throw new Error('Failed to bind upstream test server.')
    }

    const proxy = await startResilientProxyServer({
      provider: 'claude',
      upstreamBaseUrl: `http://127.0.0.1:${address.port}`,
      maxRecoveryRetries: -1,
    })

    try {
      const response = await fetch(`${proxy.clientBaseUrl}/v1/messages`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-api-key': 'sk-test',
        },
        body: JSON.stringify({
          model: 'claude-opus-4-7',
          stream: true,
          messages: [
            {
              role: 'user',
              content: 'Keep going until done',
            },
          ],
        }),
      })

      assert.equal(response.status, 200)
      assert.equal(parseSseDeltaText(await response.text()), 'part-1 part-2 part-3 done')
      assert.equal(requestCount, 4)
    } finally {
      await proxy.stop()
      upstream.close()
      await once(upstream, 'close').catch(() => undefined)
    }
  })

  it('retries interrupted Claude message streams without duplicating delivered text', async () => {
    const requests: Record<string, unknown>[] = []
    let requestCount = 0

    const upstream = http.createServer(async (request, response) => {
      if (request.method !== 'POST' || request.url !== '/v1/messages') {
        response.statusCode = 404
        response.end('not found')
        return
      }

      requestCount += 1
      const body = await readJsonBody(request)
      requests.push(body)

      response.statusCode = 200
      response.setHeader('Content-Type', 'text/event-stream')
      response.write('event: message_start\n')
      response.write('data: {"type":"message_start","message":{"id":"msg-1","model":"claude-opus-4-7"}}\n\n')
      response.write('event: content_block_start\n')
      response.write('data: {"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}\n\n')

      if (requestCount === 1) {
        response.write('event: content_block_delta\n')
        response.write('data: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"Hello "}}\n\n')
        response.end()
        return
      }

      response.write('event: content_block_delta\n')
      response.write('data: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"Hello world"}}\n\n')
      response.write('event: message_stop\n')
      response.write('data: {"type":"message_stop"}\n\n')
      response.end()
    })

    upstream.listen(0, '127.0.0.1')
    await once(upstream, 'listening')
    const address = upstream.address()
    if (!address || typeof address === 'string') {
      throw new Error('Failed to bind upstream test server.')
    }

    const proxy = await startResilientProxyServer({
      provider: 'claude',
      upstreamBaseUrl: `http://127.0.0.1:${address.port}`,
      maxRecoveryRetries: 2,
    })

    try {
      const response = await fetch(`${proxy.clientBaseUrl}/v1/messages`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-api-key': 'sk-test',
        },
        body: JSON.stringify({
          model: 'claude-opus-4-7',
          stream: true,
          messages: [
            {
              role: 'user',
              content: 'Say hello',
            },
          ],
        }),
      })

      assert.equal(response.status, 200)
      const payload = await response.text()

      assert.equal(parseSseDeltaText(payload), 'Hello world')
      assert.equal(requests.length, 2)
      assert.deepEqual((requests[0]?.messages as unknown[])?.length, 1)
      assert.deepEqual((requests[1]?.messages as unknown[])?.length, 2)
      assert.deepEqual((requests[1]?.messages as Array<Record<string, unknown>>)?.at(-1), {
        role: 'assistant',
        content: 'Hello ',
      })
    } finally {
      await proxy.stop()
      upstream.close()
      await once(upstream, 'close').catch(() => undefined)
    }
  })

  it('drops the assistant prefill and retries when thinking mode rejects a text-only final assistant message', async () => {
    const requests: Record<string, unknown>[] = []

    const upstream = http.createServer(async (request, response) => {
      const body = await readJsonBody(request)
      requests.push(body)
      const lastMessage = (body.messages as Array<Record<string, unknown>>).at(-1)

      if (lastMessage?.role === 'assistant') {
        response.statusCode = 400
        response.setHeader('Content-Type', 'application/json')
        response.end(
          JSON.stringify({
            type: 'error',
            error: {
              type: 'invalid_request_error',
              message:
                'messages.1.content.0.type: Expected `thinking` or `redacted_thinking`, but found `text`. When `thinking` is enabled, a final `assistant` message must start with a thinking block (preceeding the lastmost set of `tool_use` and `tool_result` blocks). We recommend you include thinking blocks from previous turns. To avoid this requirement, disable `thinking`.',
            },
          }),
        )
        return
      }

      response.statusCode = 200
      response.setHeader('Content-Type', 'text/event-stream')
      writeSseEvents(response, [
        { type: 'message_start', message: { id: 'msg-1', model: 'claude-opus-4-7' } },
        { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
      ])

      if (requests.length === 1) {
        writeSseEvents(response, [
          { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Hello ' } },
        ])
        response.end()
        return
      }

      writeSseEvents(response, [
        { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Hello world' } },
        { type: 'message_stop' },
      ])
      response.end()
    })

    const upstreamBaseUrl = await listenOnLoopback(upstream)
    const proxy = await startResilientProxyServer({
      provider: 'claude',
      upstreamBaseUrl,
      maxRecoveryRetries: 2,
    })

    try {
      const response = await fetch(`${proxy.clientBaseUrl}/v1/messages`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-api-key': 'sk-test' },
        body: JSON.stringify({
          model: 'claude-opus-4-7',
          stream: true,
          thinking: { type: 'enabled', budget_tokens: 2048 },
          messages: [{ role: 'user', content: 'Say hello' }],
        }),
      })

      assert.equal(response.status, 200)
      const payload = await response.text()

      assert.equal(parseSseDeltaText(payload), 'Hello world')
      assert.equal(
        parseSseEvents(payload).some((event) => event.type === 'error'),
        false,
        'the 400 about the prefill must not reach the client',
      )
      assert.equal(requests.length, 3)
      assert.equal((requests[1]?.messages as Array<Record<string, unknown>>).at(-1)?.role, 'assistant')
      assert.deepEqual(requests[2]?.messages, [{ role: 'user', content: 'Say hello' }])
    } finally {
      await proxy.stop()
      await closeServer(upstream)
    }
  })

  it('treats a terminal Claude message_delta as a completed stream even when message_stop is omitted', async () => {
    const requests: Record<string, unknown>[] = []

    const upstream = http.createServer(async (request, response) => {
      if (request.method !== 'POST' || request.url !== '/v1/messages') {
        response.statusCode = 404
        response.end('not found')
        return
      }

      const body = await readJsonBody(request)
      requests.push(body)

      response.statusCode = 200
      response.setHeader('Content-Type', 'text/event-stream')
      response.write('event: message_start\n')
      response.write('data: {"type":"message_start","message":{"id":"msg-terminal","model":"claude-opus-4-7"}}\n\n')
      response.write('event: content_block_start\n')
      response.write('data: {"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}\n\n')
      response.write('event: content_block_delta\n')
      response.write('data: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"Hello world"}}\n\n')
      response.write('event: message_delta\n')
      response.write('data: {"type":"message_delta","delta":{"stop_reason":"end_turn","stop_sequence":null},"usage":{"output_tokens":2}}\n\n')
      response.end()
    })

    upstream.listen(0, '127.0.0.1')
    await once(upstream, 'listening')
    const address = upstream.address()
    if (!address || typeof address === 'string') {
      throw new Error('Failed to bind upstream test server.')
    }

    const proxy = await startResilientProxyServer({
      provider: 'claude',
      upstreamBaseUrl: `http://127.0.0.1:${address.port}`,
      maxRecoveryRetries: 2,
    })

    try {
      const response = await fetch(`${proxy.clientBaseUrl}/v1/messages`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-api-key': 'sk-test',
        },
        body: JSON.stringify({
          model: 'claude-opus-4-7',
          stream: true,
          messages: [
            {
              role: 'user',
              content: 'Say hello',
            },
          ],
        }),
      })

      assert.equal(response.status, 200)
      const payload = await response.text()

      assert.equal(parseSseDeltaText(payload), 'Hello world')
      assert.equal(requests.length, 1)
      assert.deepEqual((requests[0]?.messages as unknown[])?.length, 1)
    } finally {
      await proxy.stop()
      upstream.close()
      await once(upstream, 'close').catch(() => undefined)
    }
  })

  it('recovers completed OpenAI responses when the stream closes before response.completed', async () => {
    const requests: Record<string, unknown>[] = []
    let getCount = 0

    const upstream = http.createServer(async (request, response) => {
      if (request.method === 'POST' && request.url === '/v1/responses') {
        const body = await readJsonBody(request)
        requests.push(body)

        response.statusCode = 200
        response.setHeader('Content-Type', 'text/event-stream')
        response.write('event: response.created\n')
        response.write(
          'data: {"type":"response.created","response":{"id":"resp-1","model":"gpt-5.5","status":"in_progress"}}\n\n',
        )
        response.write('event: response.output_item.added\n')
        response.write(
          'data: {"type":"response.output_item.added","response_id":"resp-1","output_index":0,"item":{"id":"msg-1","type":"message","status":"in_progress","role":"assistant","content":[]}}\n\n',
        )
        response.write('event: response.output_text.delta\n')
        response.write(
          'data: {"type":"response.output_text.delta","response_id":"resp-1","item_id":"msg-1","output_index":0,"content_index":0,"delta":"Hello "}\n\n',
        )
        response.end()
        return
      }

      if (request.method === 'GET' && request.url === '/v1/responses/resp-1') {
        getCount += 1
        response.statusCode = 200
        response.setHeader('Content-Type', 'application/json')
        response.end(
          JSON.stringify({
            id: 'resp-1',
            object: 'response',
            model: 'gpt-5.5',
            status: 'completed',
            output: [
              {
                id: 'msg-1',
                type: 'message',
                status: 'completed',
                role: 'assistant',
                content: [
                  {
                    type: 'output_text',
                    text: 'Hello world',
                  },
                ],
              },
            ],
          }),
        )
        return
      }

      response.statusCode = 404
      response.end('not found')
    })

    upstream.listen(0, '127.0.0.1')
    await once(upstream, 'listening')
    const address = upstream.address()
    if (!address || typeof address === 'string') {
      throw new Error('Failed to bind upstream test server.')
    }

    const proxy = await startResilientProxyServer({
      provider: 'codex',
      upstreamBaseUrl: `http://127.0.0.1:${address.port}`,
      maxRecoveryRetries: 2,
    })

    try {
      const response = await fetch(`${proxy.clientBaseUrl}/responses`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer sk-test',
        },
        body: JSON.stringify({
          model: 'gpt-5.5',
          stream: true,
          input: 'Say hello',
        }),
      })

      assert.equal(response.status, 200)
      const payload = await response.text()

      assert.equal(parseResponsesSseDeltaText(payload), 'Hello world')
      assert.equal(hasResponsesCompletedEvent(payload), true)
      assert.equal(requests.length, 1)
      assert.equal(getCount, 1)
    } finally {
      await proxy.stop()
      upstream.close()
      await once(upstream, 'close').catch(() => undefined)
    }
  })

  // 僵尸重试守卫（Known Pitfalls #430）：客户端已经走了，代理就不许再替它向上游发任何请求。
  const clientGoneScenarios = [
    {
      name: 'Claude messages',
      provider: 'claude' as const,
      path: '/v1/messages',
      body: { model: 'claude-fable-5-2', stream: true, messages: [{ role: 'user', content: 'hi' }] },
    },
    {
      name: 'OpenAI responses',
      provider: 'codex' as const,
      path: '/v1/responses',
      body: { model: 'gpt-6.2', stream: true, input: 'hi' },
    },
    {
      name: 'chat completions',
      provider: 'codex' as const,
      path: '/v1/chat/completions',
      body: { model: 'gpt-6.2', stream: true, messages: [{ role: 'user', content: 'hi' }] },
    },
  ]

  for (const scenario of clientGoneScenarios) {
    it(`stops retrying a failing upstream once the ${scenario.name} client has gone away`, async () => {
      let requestCount = 0

      const upstream = http.createServer(async (request, response) => {
        requestCount += 1
        await drainRequest(request)
        response.statusCode = 500
        response.setHeader('Content-Type', 'application/json')
        response.end('{"error":{"message":"Internal server error"}}')
      })

      const upstreamBaseUrl = await listenOnLoopback(upstream)
      const proxy = await startResilientProxyServer({
        provider: scenario.provider,
        upstreamBaseUrl,
        maxRecoveryRetries: -1,
        retryDelayBaseMs: 2,
      })

      try {
        const client = new AbortController()
        const pending = fetch(`${proxy.origin}${scenario.path}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-api-key': 'sk-test' },
          body: JSON.stringify(scenario.body),
          signal: client.signal,
        })
          .then((response) => response.text())
          .catch(() => undefined)

        // 代理已经在替这个请求重试了，此时客户端放弃（CLI 超时 / 用户点停止）。
        await waitFor(() => requestCount >= 2)
        client.abort()
        await pending
        await delay(100)

        const countWhenClientLeft = requestCount
        await delay(700)

        assert.equal(
          requestCount,
          countWhenClientLeft,
          'the proxy kept hammering the upstream for a client that already left',
        )
      } finally {
        await proxy.stop()
        await closeServer(upstream)
      }
    })
  }

  it('cancels the in-flight upstream generation once the client has gone away mid-stream', async () => {
    let requestCount = 0
    let upstreamCancelled = 0

    const upstream = http.createServer(async (request, response) => {
      requestCount += 1
      await drainRequest(request)
      response.on('close', () => {
        if (!response.writableEnded) {
          upstreamCancelled += 1
        }
      })

      response.statusCode = 200
      response.setHeader('Content-Type', 'text/event-stream')
      response.write('event: message_start\n')
      response.write('data: {"type":"message_start","message":{"id":"msg-1","model":"claude-fable-5-2"}}\n\n')
      response.write('event: content_block_delta\n')
      response.write('data: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"partial "}}\n\n')
      // 故意不结束：模拟一段还在生成中的长回复。
    })

    const upstreamBaseUrl = await listenOnLoopback(upstream)
    const proxy = await startResilientProxyServer({
      provider: 'claude',
      upstreamBaseUrl,
      maxRecoveryRetries: -1,
      retryDelayBaseMs: 2,
      stallTimeoutMs: 150,
    })

    try {
      const client = new AbortController()
      const response = await fetch(`${proxy.origin}/v1/messages`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-api-key': 'sk-test' },
        body: JSON.stringify({
          model: 'claude-fable-5-2',
          stream: true,
          messages: [{ role: 'user', content: 'write something long' }],
        }),
        signal: client.signal,
      })

      const reader = response.body!.getReader()
      await reader.read()
      client.abort()
      await reader.read().catch(() => undefined)

      await delay(700)

      assert.equal(requestCount, 1, 'the proxy re-sent the request for a client that already left')
      assert.equal(upstreamCancelled, 1, 'the abandoned upstream generation was left running')
    } finally {
      await proxy.stop()
      await closeServer(upstream)
    }
  })

  it('cancels a stalled upstream stream before retrying so two generations never run at once', async () => {
    let requestCount = 0
    let stalledStreamCancelled = false
    let stalledStreamStillOpenAtRetry: boolean | null = null

    const upstream = http.createServer(async (request, response) => {
      requestCount += 1
      await drainRequest(request)

      response.statusCode = 200
      response.setHeader('Content-Type', 'text/event-stream')
      response.write('event: message_start\n')
      response.write('data: {"type":"message_start","message":{"id":"msg-1","model":"claude-fable-5-2"}}\n\n')

      if (requestCount === 1) {
        response.on('close', () => {
          stalledStreamCancelled = true
        })
        // 第一次卡住不动：既不出字也不结束。
        return
      }

      stalledStreamStillOpenAtRetry = !stalledStreamCancelled
      response.write('event: content_block_delta\n')
      response.write('data: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"done"}}\n\n')
      response.write('event: message_stop\n')
      response.write('data: {"type":"message_stop"}\n\n')
      response.end()
    })

    const upstreamBaseUrl = await listenOnLoopback(upstream)
    const proxy = await startResilientProxyServer({
      provider: 'claude',
      upstreamBaseUrl,
      maxRecoveryRetries: 2,
      retryDelayBaseMs: 40,
      stallTimeoutMs: 120,
    })

    try {
      const response = await fetch(`${proxy.origin}/v1/messages`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-api-key': 'sk-test' },
        body: JSON.stringify({
          model: 'claude-fable-5-2',
          stream: true,
          messages: [{ role: 'user', content: 'hi' }],
        }),
      })

      assert.equal(parseSseDeltaText(await response.text()), 'done')
      assert.equal(requestCount, 2)
      assert.equal(
        stalledStreamStillOpenAtRetry,
        false,
        'the stalled generation was still running upstream when the retry was sent',
      )
    } finally {
      await proxy.stop()
      await closeServer(upstream)
    }
  })

  it('never regenerates a reply whose client left before the upstream finished it', async () => {
    let requestCount = 0

    const upstream = http.createServer(async (request, response) => {
      requestCount += 1
      await drainRequest(request)

      response.statusCode = 200
      response.setHeader('Content-Type', 'text/event-stream')
      response.write('event: message_start\n')
      response.write('data: {"type":"message_start","message":{"id":"msg-1","model":"claude-fable-5-2"}}\n\n')
      response.write('event: content_block_delta\n')
      response.write('data: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"first "}}\n\n')

      await delay(80)
      if (response.destroyed) {
        return
      }

      response.write('event: content_block_delta\n')
      response.write('data: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"second"}}\n\n')
      response.write('event: message_stop\n')
      response.write('data: {"type":"message_stop"}\n\n')
      response.end()
    })

    const upstreamBaseUrl = await listenOnLoopback(upstream)
    const proxy = await startResilientProxyServer({
      provider: 'claude',
      upstreamBaseUrl,
      maxRecoveryRetries: -1,
      retryDelayBaseMs: 2,
    })

    try {
      const client = new AbortController()
      const response = await fetch(`${proxy.origin}/v1/messages`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-api-key': 'sk-test' },
        body: JSON.stringify({
          model: 'claude-fable-5-2',
          stream: true,
          messages: [{ role: 'user', content: 'hi' }],
        }),
        signal: client.signal,
      })

      const reader = response.body!.getReader()
      await reader.read()
      client.abort()
      await reader.read().catch(() => undefined)

      await delay(700)

      assert.equal(requestCount, 1, 'the proxy paid for the same reply again with nobody listening')
    } finally {
      await proxy.stop()
      await closeServer(upstream)
    }
  })

  // ── 重试不许把两次生成拼在一起（2026-11-20 审查）────────────────────────────────

  const postStream = async (origin: string, path: string, body: Record<string, unknown>) => {
    const response = await fetch(`${origin}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-api-key': 'sk-test' },
      body: JSON.stringify(body),
    })

    return parseSseEvents(await response.text())
  }

  const messagesBody = {
    model: 'claude-fable-5-2',
    stream: true,
    messages: [{ role: 'user', content: 'hi' }],
  }

  const fullThinkingReply = [
    { type: 'message_start', message: { id: 'msg-2', model: 'claude-fable-5-2' } },
    { type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '' } },
    { type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: 'Second attempt thoughts.' } },
    { type: 'content_block_delta', index: 0, delta: { type: 'signature_delta', signature: 'sig-second' } },
    { type: 'content_block_stop', index: 0 },
    { type: 'content_block_start', index: 1, content_block: { type: 'tool_use', id: 'toolu-2', name: 'Bash', input: {} } },
    { type: 'content_block_delta', index: 1, delta: { type: 'input_json_delta', partial_json: '{"command":"ls"}' } },
    { type: 'content_block_stop', index: 1 },
    { type: 'message_delta', delta: { stop_reason: 'tool_use', stop_sequence: null } },
    { type: 'message_stop' },
  ]

  const unreplayableMessagesScenarios = [
    {
      name: 'a thinking block',
      firstAttempt: [
        { type: 'message_start', message: { id: 'msg-1', model: 'claude-fable-5-2' } },
        { type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '' } },
        { type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: 'First attempt th' } },
      ],
    },
    {
      name: 'tool_use input',
      firstAttempt: [
        { type: 'message_start', message: { id: 'msg-1', model: 'claude-fable-5-2' } },
        { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
        { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Running it.' } },
        { type: 'content_block_stop', index: 0 },
        { type: 'content_block_start', index: 1, content_block: { type: 'tool_use', id: 'toolu-1', name: 'Bash', input: {} } },
        { type: 'content_block_delta', index: 1, delta: { type: 'input_json_delta', partial_json: '{"comm' } },
      ],
    },
  ]

  for (const scenario of unreplayableMessagesScenarios) {
    it(`never splices a regenerated Claude reply onto ${scenario.name} the client already half-received`, async () => {
      let requestCount = 0

      const upstream = http.createServer(async (request, response) => {
        requestCount += 1
        await drainRequest(request)
        response.statusCode = 200
        response.setHeader('Content-Type', 'text/event-stream')
        writeSseEvents(response, requestCount === 1 ? scenario.firstAttempt : fullThinkingReply)
        response.end()
      })

      const upstreamBaseUrl = await listenOnLoopback(upstream)
      const proxy = await startResilientProxyServer({
        provider: 'claude',
        upstreamBaseUrl,
        maxRecoveryRetries: 2,
        retryDelayBaseMs: 2,
      })

      try {
        const events = await postStream(proxy.origin, '/v1/messages', messagesBody)
        const deltas = events
          .filter((event) => event.type === 'content_block_delta')
          .map((event) => event.delta as Record<string, unknown>)

        assert.equal(requestCount, 1, 'the proxy regenerated the reply on top of a half-delivered block')
        assert.equal(
          deltas.map((delta) => delta.thinking ?? '').join(''),
          scenario.name === 'a thinking block' ? 'First attempt th' : '',
        )
        assert.equal(
          deltas.map((delta) => delta.partial_json ?? '').join(''),
          scenario.name === 'tool_use input' ? '{"comm' : '',
        )
        assert.equal(deltas.some((delta) => delta.type === 'signature_delta'), false)
        assert.equal(events.at(-1)?.type, 'error', 'the client must be told the stream failed')
      } finally {
        await proxy.stop()
        await closeServer(upstream)
      }
    })
  }

  // 症状：断网恢复后某张卡仍「一直连不上」近半小时（2026-11-29 现场，pitfall #498）。
  // 代理放弃一条半截流时塞给 CLI 的报错原先是 undici 的裸词（terminated / fetch failed），
  // 上层认不出它是断线，不会自动续传。这里把两端绑在一起：代理给出的文案，按 CLI 的展示形式
  // （`API Error: <message>`，钉住的 2.1.322 实测）必须被判成可续传。
  const midStreamGiveUpScenarios = [
    { name: 'the upstream socket dies', endCleanly: false },
    { name: 'the upstream ends the stream early', endCleanly: true },
  ]

  for (const scenario of midStreamGiveUpScenarios) {
    it(`reports a resumable error when it gives up mid-stream because ${scenario.name}`, async () => {
      const upstream = http.createServer(async (request, response) => {
        await drainRequest(request)
        response.statusCode = 200
        response.setHeader('Content-Type', 'text/event-stream')
        writeSseEvents(response, unreplayableMessagesScenarios[0]!.firstAttempt)
        if (scenario.endCleanly) {
          response.end()
          return
        }
        setTimeout(() => response.socket?.destroy(), 20)
      })

      const upstreamBaseUrl = await listenOnLoopback(upstream)
      const proxy = await startResilientProxyServer({
        provider: 'claude',
        upstreamBaseUrl,
        maxRecoveryRetries: 2,
        retryDelayBaseMs: 2,
      })

      try {
        const events = await postStream(proxy.origin, '/v1/messages', messagesBody)
        const last = events.at(-1)
        assert.equal(last?.type, 'error', 'the client must be told the stream failed')

        const message = String((last?.error as Record<string, unknown> | undefined)?.message ?? '')
        assert.deepEqual(
          classifyProviderStreamErrorRecovery({ sessionId: 'session-1' }, `API Error: ${message}`),
          { recoverable: true, recoveryMode: 'resume-session' },
          `the give-up message is not recognised as a dropped connection: ${message}`,
        )
        assert.equal(
          message.toLowerCase().split('closed before').length - 1,
          1,
          `the give-up message should name the cause once: ${message}`,
        )
      } finally {
        await proxy.stop()
        await closeServer(upstream)
      }
    })
  }

  it('fails the stream when a retried Claude reply opens with thinking over a text block the client already holds', async () => {
    let requestCount = 0

    const upstream = http.createServer(async (request, response) => {
      requestCount += 1
      await drainRequest(request)
      response.statusCode = 200
      response.setHeader('Content-Type', 'text/event-stream')
      writeSseEvents(
        response,
        requestCount === 1
          ? [
              { type: 'message_start', message: { id: 'msg-1', model: 'claude-fable-5-2' } },
              { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
              { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Sure, ' } },
            ]
          : fullThinkingReply,
      )
      response.end()
    })

    const upstreamBaseUrl = await listenOnLoopback(upstream)
    const proxy = await startResilientProxyServer({
      provider: 'claude',
      upstreamBaseUrl,
      maxRecoveryRetries: 3,
      retryDelayBaseMs: 2,
    })

    try {
      const events = await postStream(proxy.origin, '/v1/messages', messagesBody)
      const deltaTypes = events
        .filter((event) => event.type === 'content_block_delta')
        .map((event) => (event.delta as Record<string, unknown>).type)

      assert.deepEqual(deltaTypes, ['text_delta'], 'thinking was appended to the open text block')
      assert.equal(requestCount, 2)
      assert.equal(events.at(-1)?.type, 'error', 'the client must be told the stream failed')
    } finally {
      await proxy.stop()
      await closeServer(upstream)
    }
  })

  it('still delivers message_start and the first block start when the first Claude attempt failed before streaming', async () => {
    let requestCount = 0

    const upstream = http.createServer(async (request, response) => {
      requestCount += 1
      await drainRequest(request)
      if (requestCount === 1) {
        response.statusCode = 500
        response.end('{"error":{"message":"Internal server error"}}')
        return
      }

      response.statusCode = 200
      response.setHeader('Content-Type', 'text/event-stream')
      writeSseEvents(response, fullThinkingReply)
      response.end()
    })

    const upstreamBaseUrl = await listenOnLoopback(upstream)
    const proxy = await startResilientProxyServer({
      provider: 'claude',
      upstreamBaseUrl,
      maxRecoveryRetries: 2,
      retryDelayBaseMs: 2,
    })

    try {
      const events = await postStream(proxy.origin, '/v1/messages', messagesBody)

      assert.equal(requestCount, 2)
      assert.deepEqual(
        events.map((event) => event.type),
        fullThinkingReply.map((event) => event.type),
        'a retry after a pre-stream failure must relay the reply untouched',
      )
    } finally {
      await proxy.stop()
      await closeServer(upstream)
    }
  })

  const responsesBody = { model: 'gpt-6.2', stream: true, input: 'hi' }

  const requestCodex = (origin: string, path = '/v1/responses') => {
    const request = http.request(`${origin}${path}`, {
      agent: false,
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      signal: AbortSignal.timeout(5_000),
    })
    const result = once(request, 'response').then(async ([response]: http.IncomingMessage[]) => {
      let text = ''
      response.setEncoding('utf8')
      for await (const chunk of response) text += chunk
      return text
    })
    request.end(JSON.stringify(responsesBody))
    return { request, result }
  }

  it('passes long Codex header and body budgets to the actual undici requests', async () => {
    const upstream = http.createServer(async (request, response) => {
      await drainRequest(request)
      response.setHeader('content-type', 'text/event-stream')
      writeSseEvents(response, [{ type: 'response.completed', response: { status: 'completed' } }])
      response.end()
    })
    const upstreamBaseUrl = await listenOnLoopback(upstream)
    const proxy = await startResilientProxyServer({
      provider: 'codex',
      upstreamBaseUrl,
      firstByteTimeoutMs: 660_000,
      stallTimeoutMs: 1_860_000,
    })
    // Observe the request after fetch has applied its options. Undefined here means undici defaults to 300s.
    const created = channel('undici:request:create')
    const limits: Array<[number | undefined, number | undefined]> = []
    const record = (event: unknown) => {
      const { request } = event as { request: { origin: string; headersTimeout?: number; bodyTimeout?: number } }
      if (String(request.origin) === upstreamBaseUrl) limits.push([request.headersTimeout, request.bodyTimeout])
    }
    created.subscribe(record)
    try {
      const text = await requestCodex(proxy.origin).result
      assert.ok(hasResponsesCompletedEvent(text))
      await requestCodex(proxy.origin, '/v1/responses/compact').result
      assert.deepEqual(limits, [[660_000, 1_860_000], [660_000, 1_860_000]])
    } finally {
      created.unsubscribe(record)
      await proxy.stop()
      await closeServer(upstream)
    }
  })

  for (const stage of ['headers', 'first body byte', 'mid-stream', 'tail fetch'] as const) {
    it(`cancels a Codex request stalled at ${stage} before retrying`, { timeout: 10_000 }, async () => {
      let attempts = 0
      let cancelled = false
      let cancelledAtRetry = false
      const upstream = http.createServer(async (request, response) => {
        await drainRequest(request)
        response.setHeader('content-type', 'text/event-stream')
        if (request.method === 'POST' && ++attempts > 1) {
          cancelledAtRetry = cancelled
          writeSseEvents(response, [{ type: 'response.completed', response: { status: 'completed' } }])
          response.end()
          return
        }
        if (stage === 'tail fetch' && request.method === 'POST') {
          writeSseEvents(response, [{ type: 'response.created', response: { id: 'resp-stalled' } }])
          response.end()
          return
        }
        response.once('close', () => { cancelled = !response.writableEnded })
        if (stage === 'first body byte') response.flushHeaders()
        if (stage === 'mid-stream') response.write(': started\n\n')
        // End the fixture even if the proxy never cancels. A natural EOF must not count as cancellation.
        const fallback = setTimeout(() => response.end(), 1_500)
        response.once('close', () => clearTimeout(fallback))
      })
      const upstreamBaseUrl = await listenOnLoopback(upstream)
      const proxy = await startResilientProxyServer({
        provider: 'codex',
        upstreamBaseUrl,
        maxRecoveryRetries: 1,
        retryDelayBaseMs: 40,
        firstByteTimeoutMs: stage === 'mid-stream' ? 660_000 : 250,
        stallTimeoutMs: stage === 'mid-stream' ? 150 : 660_000,
        responsesTailFetchTimeoutMs: 150,
      })
      try {
        const text = await requestCodex(proxy.origin).result
        assert.ok(hasResponsesCompletedEvent(text))
        assert.equal(attempts, 2)
        assert.equal(cancelledAtRetry, true, `upstream request at ${stage} was not cancelled`)
      } finally {
        await proxy.stop()
        await closeServer(upstream)
      }
    })
  }

  for (const stage of ['headers', 'body'] as const) {
    it(`cancels Codex immediately when the client leaves while waiting for ${stage}`, async () => {
      let attempts = 0
      let cancelled = false
      const upstream = http.createServer(async (request, response) => {
        await drainRequest(request)
        attempts += 1
        response.once('close', () => { cancelled = true })
        if (stage === 'body') response.write(': started\n\n')
      })
      const upstreamBaseUrl = await listenOnLoopback(upstream)
      const proxy = await startResilientProxyServer({
        provider: 'codex',
        upstreamBaseUrl,
        firstByteTimeoutMs: 1_860_000,
        stallTimeoutMs: 1_860_000,
        retryDelayBaseMs: 2,
      })
      try {
        const { request, result } = requestCodex(proxy.origin)
        const disconnected = assert.rejects(result)
        if (stage === 'body') await once(request, 'response')
        else await waitFor(() => attempts > 0)
        request.destroy()
        await disconnected
        await waitFor(() => cancelled, 2_000)
        await delay(100)
        assert.equal(attempts, 1)
      } finally {
        await closeServer(upstream)
        await proxy.stop()
      }
    })
  }

  const startResponsesUpstream = async (attempts: Array<Array<Record<string, unknown>> | number>, tail?: Record<string, unknown>) => {
    const counts = { post: 0, get: 0 }

    const upstream = http.createServer(async (request, response) => {
      await drainRequest(request)
      if (request.method === 'GET') {
        counts.get += 1
        response.statusCode = tail ? 200 : 404
        response.setHeader('Content-Type', 'application/json')
        response.end(JSON.stringify(tail ?? { error: { message: 'not found' } }))
        return
      }

      const attempt = attempts[Math.min(counts.post, attempts.length - 1)]
      counts.post += 1
      if (typeof attempt === 'number') {
        response.statusCode = attempt
        response.end('{"error":{"message":"Internal server error"}}')
        return
      }

      response.statusCode = 200
      response.setHeader('Content-Type', 'text/event-stream')
      writeSseEvents(response, attempt)
      response.end()
    })

    const upstreamBaseUrl = await listenOnLoopback(upstream)
    const proxy = await startResilientProxyServer({
      provider: 'codex',
      upstreamBaseUrl,
      maxRecoveryRetries: 2,
      retryDelayBaseMs: 2,
    })

    return {
      counts,
      proxy,
      stop: async () => {
        await proxy.stop()
        await closeServer(upstream)
      },
    }
  }

  const regeneratedResponse = [
    { type: 'response.created', response: { id: 'resp-2', model: 'gpt-6.2', status: 'in_progress' } },
    { type: 'response.output_item.added', output_index: 0, item: { id: 'msg-2', type: 'message', role: 'assistant', content: [] } },
    { type: 'response.output_text.delta', item_id: 'msg-2', output_index: 0, content_index: 0, delta: 'Hello world' },
    { type: 'response.output_text.done', item_id: 'msg-2', output_index: 0, content_index: 0, text: 'Hello world' },
    {
      type: 'response.output_item.done',
      output_index: 0,
      item: { id: 'msg-2', type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Hello world' }] },
    },
    { type: 'response.output_item.added', output_index: 1, item: { id: 'fc-2', type: 'function_call', name: 'shell', arguments: '' } },
    { type: 'response.function_call_arguments.delta', item_id: 'fc-2', output_index: 1, delta: '{"cmd":"ls"}' },
    { type: 'response.function_call_arguments.done', item_id: 'fc-2', output_index: 1, arguments: '{"cmd":"ls"}' },
    {
      type: 'response.output_item.done',
      output_index: 1,
      item: { id: 'fc-2', type: 'function_call', name: 'shell', arguments: '{"cmd":"ls"}', call_id: 'call-2' },
    },
    { type: 'response.completed', response: { id: 'resp-2', model: 'gpt-6.2', status: 'completed' } },
  ]

  const doneItemIds = (events: Array<Record<string, unknown>>) =>
    events
      .filter((event) => event.type === 'response.output_item.done')
      .map((event) => (event.item as Record<string, unknown>).id)

  it('delivers output_item.done and function call events from a retried Codex response', async () => {
    const harness = await startResponsesUpstream([
      [
        { type: 'response.created', response: { id: 'resp-1', model: 'gpt-6.2', status: 'in_progress' } },
        { type: 'response.output_item.added', output_index: 0, item: { id: 'msg-1', type: 'message', role: 'assistant', content: [] } },
        { type: 'response.output_text.delta', item_id: 'msg-1', output_index: 0, content_index: 0, delta: 'Hello ' },
      ],
      regeneratedResponse,
    ])

    try {
      const events = await postStream(harness.proxy.origin, '/v1/responses', responsesBody)
      const types = events.map((event) => event.type)

      assert.equal(harness.counts.post, 2)
      assert.deepEqual(doneItemIds(events), ['msg-2', 'fc-2'], 'the retried items never reached the client')
      assert.equal(
        events
          .filter((event) => event.type === 'response.output_text.delta')
          .map((event) => event.delta)
          .join(''),
        'Hello world',
      )
      assert.equal(types.filter((type) => type === 'response.created').length, 1)
      assert.deepEqual(
        events
          .filter((event) => event.type === 'response.output_item.added')
          .map((event) => (event.item as Record<string, unknown>).id),
        ['msg-1', 'fc-2'],
      )
      assert.equal(types.includes('response.function_call_arguments.delta'), true)
      assert.equal(types.includes('response.function_call_arguments.done'), true)
      assert.equal(types.at(-1), 'response.completed')
    } finally {
      await harness.stop()
    }
  })

  it('completes a half-streamed Codex function call from its done events instead of appending new argument deltas', async () => {
    const harness = await startResponsesUpstream([
      [
        { type: 'response.created', response: { id: 'resp-1', model: 'gpt-6.2', status: 'in_progress' } },
        { type: 'response.output_item.added', output_index: 0, item: { id: 'fc-1', type: 'function_call', name: 'shell', arguments: '' } },
        { type: 'response.function_call_arguments.delta', item_id: 'fc-1', output_index: 0, delta: '{"cmd":"l' },
      ],
      [
        { type: 'response.created', response: { id: 'resp-2', model: 'gpt-6.2', status: 'in_progress' } },
        { type: 'response.output_item.added', output_index: 0, item: { id: 'fc-2', type: 'function_call', name: 'shell', arguments: '' } },
        { type: 'response.function_call_arguments.delta', item_id: 'fc-2', output_index: 0, delta: '{"cmd":"ls"}' },
        { type: 'response.function_call_arguments.done', item_id: 'fc-2', output_index: 0, arguments: '{"cmd":"ls"}' },
        {
          type: 'response.output_item.done',
          output_index: 0,
          item: { id: 'fc-2', type: 'function_call', name: 'shell', arguments: '{"cmd":"ls"}', call_id: 'call-2' },
        },
        { type: 'response.completed', response: { id: 'resp-2', model: 'gpt-6.2', status: 'completed' } },
      ],
    ])

    try {
      const events = await postStream(harness.proxy.origin, '/v1/responses', responsesBody)

      assert.deepEqual(doneItemIds(events), ['fc-2'])
      assert.equal(
        events
          .filter((event) => event.type === 'response.function_call_arguments.delta')
          .map((event) => event.delta)
          .join(''),
        '{"cmd":"l',
        'regenerated argument deltas were appended to the half-delivered ones',
      )
      assert.equal(
        events.find((event) => event.type === 'response.function_call_arguments.done')?.arguments,
        '{"cmd":"ls"}',
      )
      assert.equal(events.filter((event) => event.type === 'response.output_item.added').length, 1)
    } finally {
      await harness.stop()
    }
  })

  const committedFirstAttempt = [
    { type: 'response.created', response: { id: 'resp-1', model: 'gpt-6.2', status: 'in_progress' } },
    { type: 'response.output_item.added', output_index: 0, item: { id: 'rs-1', type: 'reasoning', summary: [] } },
    { type: 'response.output_item.done', output_index: 0, item: { id: 'rs-1', type: 'reasoning', summary: [] } },
    { type: 'response.output_item.added', output_index: 1, item: { id: 'msg-1', type: 'message', role: 'assistant', content: [] } },
    { type: 'response.output_text.delta', item_id: 'msg-1', output_index: 1, content_index: 0, delta: 'Hello ' },
  ]

  it('does not regenerate a Codex response after the client already committed one of its items', async () => {
    const harness = await startResponsesUpstream([committedFirstAttempt, regeneratedResponse])

    try {
      const events = await postStream(harness.proxy.origin, '/v1/responses', responsesBody)

      assert.equal(harness.counts.post, 1, 'a second generation was mixed into items the client already recorded')
      assert.deepEqual(doneItemIds(events), ['rs-1'])
      assert.equal(events.at(-1)?.type, 'error', 'the client must be told the stream failed')
    } finally {
      await harness.stop()
    }
  })

  it('replays the missing output_item.done events when a Codex response is recovered from its tail', async () => {
    const harness = await startResponsesUpstream([committedFirstAttempt], {
      id: 'resp-1',
      object: 'response',
      model: 'gpt-6.2',
      status: 'completed',
      output: [
        { id: 'rs-1', type: 'reasoning', summary: [] },
        { id: 'msg-1', type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Hello world' }] },
        { id: 'fc-1', type: 'function_call', name: 'shell', arguments: '{"cmd":"ls"}', call_id: 'call-1' },
      ],
    })

    try {
      const events = await postStream(harness.proxy.origin, '/v1/responses', responsesBody)

      assert.equal(harness.counts.post, 1)
      assert.deepEqual(doneItemIds(events), ['rs-1', 'msg-1', 'fc-1'])
      assert.deepEqual(
        events.filter((event) => event.type === 'response.output_item.done').map((event) => event.output_index),
        [0, 1, 2],
      )
      assert.equal(events.at(-1)?.type, 'response.completed')
    } finally {
      await harness.stop()
    }
  })

  it('still delivers response.created and item starts when the first Codex attempt failed before streaming', async () => {
    const harness = await startResponsesUpstream([500, regeneratedResponse])

    try {
      const events = await postStream(harness.proxy.origin, '/v1/responses', responsesBody)

      assert.equal(harness.counts.post, 2)
      assert.deepEqual(
        events.map((event) => event.type),
        regeneratedResponse.map((event) => event.type),
        'a retry after a pre-stream failure must relay the response untouched',
      )
    } finally {
      await harness.stop()
    }
  })

  it('never splices regenerated chat completion tool call arguments onto half-delivered ones', async () => {
    let requestCount = 0
    const toolCallChunk = (args: string) => ({
      id: 'chatcmpl-1',
      model: 'gpt-6.2',
      choices: [
        {
          index: 0,
          delta: { tool_calls: [{ index: 0, id: 'call-1', type: 'function', function: { name: 'shell', arguments: args } }] },
          finish_reason: null,
        },
      ],
    })

    const upstream = http.createServer(async (request, response) => {
      requestCount += 1
      await drainRequest(request)
      response.statusCode = 200
      response.setHeader('Content-Type', 'text/event-stream')
      if (requestCount === 1) {
        response.end(`data: ${JSON.stringify(toolCallChunk('{"cmd":"l'))}\n\n`)
        return
      }

      response.write(`data: ${JSON.stringify(toolCallChunk('{"cmd":"ls"}'))}\n\n`)
      response.write(
        `data: ${JSON.stringify({ id: 'chatcmpl-1', model: 'gpt-6.2', choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] })}\n\n`,
      )
      response.end('data: [DONE]\n\n')
    })

    const upstreamBaseUrl = await listenOnLoopback(upstream)
    const proxy = await startResilientProxyServer({
      provider: 'codex',
      upstreamBaseUrl,
      maxRecoveryRetries: 2,
      retryDelayBaseMs: 2,
    })

    try {
      const events = await postStream(proxy.origin, '/v1/chat/completions', {
        model: 'gpt-6.2',
        stream: true,
        messages: [{ role: 'user', content: 'hi' }],
      })

      assert.equal(requestCount, 1, 'the proxy regenerated the reply on top of a half-delivered tool call')
      assert.equal(events.at(-1)?.type, 'error', 'the client must be told the stream failed')
    } finally {
      await proxy.stop()
      await closeServer(upstream)
    }
  })

  // docs/specs/relay-health-and-waste FR-8：每条统计带上游地址，request 记录带首字等待（含中间重试的时间）。
  it('tags proxy stats with the upstream relay and records the first-token wait across a retry', async () => {
    const previousDataDir = process.env.CHILL_VIBE_DATA_DIR
    const dataDir = await makeTempDataDir()
    process.env.CHILL_VIBE_DATA_DIR = dataDir
    const { proxyStats } = await import('../server/proxy-stats-store.ts')
    proxyStats.reset()

    let requestCount = 0
    const upstream = http.createServer(async (request, response) => {
      requestCount += 1
      await drainRequest(request)
      if (requestCount === 1) {
        response.statusCode = 503
        response.end('{"error":{"message":"busy"}}')
        return
      }

      response.statusCode = 200
      response.setHeader('Content-Type', 'text/event-stream')
      response.write(': ping\n\n')
      writeSseEvents(response, fullThinkingReply.slice(0, 1))
      await delay(40)
      writeSseEvents(response, fullThinkingReply.slice(1))
      response.end()
    })

    const upstreamBaseUrl = await listenOnLoopback(upstream)
    const proxy = await startResilientProxyServer({
      provider: 'claude',
      upstreamBaseUrl,
      maxRecoveryRetries: 2,
      retryDelayBaseMs: 2,
    })

    try {
      await postStream(proxy.origin, '/v1/messages', messagesBody)
      const entries = proxyStats.getStats().entries.filter((entry) => entry.upstream === upstreamBaseUrl)
      assert.deepEqual(entries.map((entry) => entry.event), ['request', 'disconnect', 'recovery_success'])
      const firstTokenMs = entries[0]?.firstTokenMs
      assert.equal(typeof firstTokenMs, 'number')
      // message_start 立刻到、正文 40ms 后才到：首字要等到正文，不能被开场块算早了。
      assert.ok((firstTokenMs ?? 0) >= 30, `first token waited ${firstTokenMs}ms`)
    } finally {
      await proxy.stop()
      await closeServer(upstream)
      await proxyStats.flush()
      if (previousDataDir === undefined) {
        delete process.env.CHILL_VIBE_DATA_DIR
      } else {
        process.env.CHILL_VIBE_DATA_DIR = previousDataDir
      }
      await removeTempDir(dataDir)
    }
  })
})

// docs/specs/token-waste-indicator：代理是按 provider 共用的，重试要能按请求头里的 Claude 会话号认回卡片。
describe('resilient proxy retry attribution', () => {
  it('reports each retried Claude request with the session id the CLI sent', async () => {
    let requestCount = 0
    const upstream = http.createServer(async (request, response) => {
      requestCount += 1
      await drainRequest(request)
      if (requestCount <= 2) {
        response.statusCode = 503
        response.setHeader('Content-Type', 'application/json')
        response.end('{"type":"error","error":{"type":"overloaded_error","message":"busy"}}')
        return
      }
      response.statusCode = 200
      response.setHeader('Content-Type', 'text/event-stream')
      response.end(
        [
          'event: message_start',
          'data: {"type":"message_start","message":{"id":"msg-1","model":"claude-opus-5"}}',
          '',
          'event: message_stop',
          'data: {"type":"message_stop"}',
          '',
          '',
        ].join('\n'),
      )
    })

    const upstreamBaseUrl = await listenOnLoopback(upstream)
    const proxy = await startResilientProxyServer({
      provider: 'claude',
      upstreamBaseUrl,
      maxRecoveryRetries: 6,
      retryDelayBaseMs: 2,
    })
    const reported: string[] = []
    const unsubscribe = subscribeResilientProxyRetries((sessionId) => reported.push(sessionId))

    try {
      const response = await fetch(`${proxy.origin}/v1/messages`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-api-key': 'sk-test',
          'X-Claude-Code-Session-Id': 'session-503',
        },
        body: JSON.stringify({ model: 'claude-opus-5', stream: true, messages: [{ role: 'user', content: 'hi' }] }),
      })
      await response.text()

      assert.equal(requestCount, 3)
      assert.deepEqual(reported, ['session-503', 'session-503'])
    } finally {
      unsubscribe()
      await proxy.stop()
      await closeServer(upstream)
    }
  })
})

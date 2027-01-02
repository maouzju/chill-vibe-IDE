import type { ChildProcess } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import http from 'node:http'
import https from 'node:https'

import type { ProviderRuntime } from './providers.js'

// Claude Code 2.1.358 (2027-01-02) always adds ?beta=true, even with experimental
// betas disabled. Strict local Messages servers return 404. Forward once per
// request, without the cloud proxy's timeouts, stream parsing or retries.
export async function withLocalClaudeEndpoint(
  runtime: ProviderRuntime,
  launch: (runtime: ProviderRuntime) => Promise<ChildProcess | null>,
) {
  const pi = runtime.piRoute?.api === 'anthropic-messages'
  const base = pi ? runtime.piRoute?.baseUrl : runtime.claudeSettingsEnv?.ANTHROPIC_BASE_URL
  if (!runtime.localInference || !base) return launch(runtime)
  const target = new URL(base)
  if (target.search || target.hash || target.username || target.password) return launch(runtime)
  const transport = target.protocol === 'https:' ? https : http
  const prefix = '/' + randomUUID()
  const server = http.createServer((request, response) => {
    const path = request.url ?? ''
    const route = path.slice(prefix.length)
    if (request.method !== 'POST' || request.headers.origin || !path.startsWith(prefix) ||
        !/^\/v1\/messages(?:\/count_tokens)?(?:\?[^#]*)?$/.test(route)) {
      response.writeHead(404).end()
      return
    }
    const query = route.indexOf('?')
    const pathname = query < 0 ? route : route.slice(0, query)
    const search = query < 0 ? '' : route.slice(query + 1).split('&').filter(pair => pair !== 'beta=true').join('&')
    const upstream = transport.request(target, {
      method: 'POST',
      path: target.pathname.replace(/\/+$/, '') + pathname + (search ? '?' + search : ''),
      headers: { ...request.headers, host: target.host },
    }, incoming => {
      response.writeHead(incoming.statusCode ?? 502, incoming.headers)
      incoming.on('error', () => response.destroy())
      incoming.pipe(response)
    })
    upstream.on('error', () => {
      if (response.headersSent) response.destroy()
      else response.writeHead(502).end()
    })
    response.on('close', () => upstream.destroy())
    request.on('error', () => upstream.destroy())
    request.pipe(upstream)
  })
  const close = () => {
    server.close()
    server.closeAllConnections()
  }
  let child: ChildProcess | null = null
  try {
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('Local Messages listener unavailable')
    const endpoint = { ANTHROPIC_BASE_URL: 'http://127.0.0.1:' + address.port + prefix }
    // The actual address stays in the pool signature. A reused process keeps
    // its own listener, including between turns when background agents wake up.
    child = await launch(pi ? { ...runtime, piMessagesEndpoint: endpoint.ANTHROPIC_BASE_URL } : {
      ...runtime,
      env: { ...runtime.env, ...endpoint },
      claudeSettingsEnv: { ...runtime.claudeSettingsEnv, ...endpoint },
    })
    child?.once('close', close)
    return child
  } finally {
    if (!child) close()
  }
}

// 探针：Claude CLI 流式中途失败后会不会降级成非流式请求（Known Pitfalls #498）。
//
// 链路：假上游（出一段 thinking 后掐断；非流式请求挂 6 秒后掐断，模拟中转站）
//       → 仓库里的断线续传代理 → 真实的 Claude CLI。不碰任何真实端点，密钥是占位串。
//
// 用法：node --import tsx scripts/probe-claude-nonstreaming-fallback.mts <claude 可执行文件> [fixed|legacy]
//   fixed  （默认）带上 claudeStreamingOnlyEnv：预期只有 1 个流式请求，不到 1 秒报出可续传的错误。
//   legacy 不带开关：预期出现 max_tokens=64000 的非流式请求并一直重试，45 秒后探针强制结束。
//
// 跟进新的 CLI 版本时跑一遍 fixed，确认开关还认、报错文案还在续传名单里。
import { spawn } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'

import { claudeStreamingOnlyEnv } from '../server/claude-runtime-environment.ts'
import { classifyProviderStreamErrorRecovery } from '../server/provider-stream-recovery.ts'
import { startResilientProxyServer } from '../server/resilient-proxy.ts'

const [exe, mode = 'fixed'] = process.argv.slice(2)
if (!exe) {
  console.error('usage: node --import tsx scripts/probe-claude-nonstreaming-fallback.mts <claude executable> [fixed|legacy]')
  process.exit(2)
}

const startedAt = Date.now()
const stamp = () => `${((Date.now() - startedAt) / 1000).toFixed(1)}s`
const log: string[] = []
const sse = (response: http.ServerResponse, event: string, data: unknown) =>
  response.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)

const upstream = http.createServer((request, response) => {
  const chunks: Buffer[] = []
  request.on('data', (chunk: Buffer) => chunks.push(chunk))
  request.on('end', () => {
    let body: Record<string, unknown> | null = null
    try {
      body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>
    } catch {
      // 非 JSON 请求按 404 处理。
    }

    const url = request.url ?? ''
    if (request.method !== 'POST' || !url.startsWith('/v1/messages') || url.includes('count_tokens') || !body) {
      response.writeHead(404, { 'content-type': 'application/json' })
      response.end('{"type":"error","error":{"type":"not_found_error","message":"probe"}}')
      return
    }

    const isMainTurn = Number(body.max_tokens) >= 32000
    log.push(
      `${stamp()} upstream got ${body.stream === true ? 'STREAM' : 'NONSTREAM'} main=${isMainTurn} max_tokens=${String(body.max_tokens)}`,
    )

    if (body.stream !== true) {
      setTimeout(() => response.socket?.destroy(), 6000)
      return
    }

    response.writeHead(200, { 'content-type': 'text/event-stream' })
    sse(response, 'message_start', {
      type: 'message_start',
      message: {
        id: 'msg_probe',
        type: 'message',
        role: 'assistant',
        model: body.model,
        content: [],
        stop_reason: null,
        stop_sequence: null,
        usage: { input_tokens: 10, output_tokens: 0 },
      },
    })

    if (!isMainTurn) {
      sse(response, 'content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } })
      sse(response, 'content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'ok' } })
      sse(response, 'content_block_stop', { type: 'content_block_stop', index: 0 })
      sse(response, 'message_delta', {
        type: 'message_delta',
        delta: { stop_reason: 'end_turn', stop_sequence: null },
        usage: { output_tokens: 1 },
      })
      sse(response, 'message_stop', { type: 'message_stop' })
      response.end()
      return
    }

    sse(response, 'content_block_start', {
      type: 'content_block_start',
      index: 0,
      content_block: { type: 'thinking', thinking: '', signature: '' },
    })
    sse(response, 'content_block_delta', {
      type: 'content_block_delta',
      index: 0,
      delta: { type: 'thinking_delta', thinking: 'pondering ' },
    })
    setTimeout(() => response.socket?.destroy(), 150)
  })
})

upstream.listen(0, '127.0.0.1')
await new Promise((resolve) => upstream.once('listening', resolve))
const upstreamAddress = upstream.address()
if (!upstreamAddress || typeof upstreamAddress === 'string') {
  throw new Error('Failed to bind the fake upstream.')
}

const proxy = await startResilientProxyServer({
  provider: 'claude',
  upstreamBaseUrl: `http://127.0.0.1:${upstreamAddress.port}`,
  maxRecoveryRetries: -1,
  logger: {
    info: () => undefined,
    warn: (message: string) => log.push(`${stamp()} proxy: ${message}`),
    error: () => undefined,
  },
})

// 端点和密钥必须走 --settings：用户 ~/.claude/settings.json 的 env 优先级高于进程环境变量。
const settingsEnv = {
  ANTHROPIC_BASE_URL: proxy.clientBaseUrl,
  ANTHROPIC_API_KEY: 'sk-probe-not-a-real-key',
  ANTHROPIC_AUTH_TOKEN: 'sk-probe-not-a-real-key',
  CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
}
const env: NodeJS.ProcessEnv = { ...process.env }
delete env.CLAUDE_CODE_DISABLE_NONSTREAMING_FALLBACK
if (mode === 'fixed') {
  Object.assign(env, claudeStreamingOnlyEnv)
}

const workdir = await mkdtemp(path.join(os.tmpdir(), 'probe-claude-nonstreaming-'))
const child = spawn(
  exe,
  [
    '-p',
    'say hi',
    '--output-format',
    'stream-json',
    '--verbose',
    '--model',
    'claude-fable-5-2',
    '--settings',
    JSON.stringify({ env: settingsEnv }),
  ],
  { cwd: workdir, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true },
)

let output = ''
child.stdout.on('data', (chunk: Buffer) => (output += chunk.toString('utf8')))
child.stderr.on('data', (chunk: Buffer) => (output += chunk.toString('utf8')))
const killer = setTimeout(() => {
  log.push(`${stamp()} still running after 45s -> probe killed the CLI (it is stuck retrying)`)
  child.kill()
}, 45_000)

child.on('close', (code) => {
  clearTimeout(killer)
  console.log(`=== mode=${mode} exit=${String(code)} elapsed=${stamp()}`)
  for (const line of log) {
    console.log(line)
  }

  for (const line of output.split('\n')) {
    if (!line.trim()) {
      continue
    }

    try {
      const event = JSON.parse(line) as Record<string, unknown>
      if (event.type === 'result') {
        const text = String(event.result)
        console.log(`RESULT is_error=${String(event.is_error)} text=${text.slice(0, 160)}`)
        console.log(
          `  -> recovery verdict: ${JSON.stringify(classifyProviderStreamErrorRecovery({ sessionId: 'session-1' }, text))}`,
        )
      } else if (event.type === 'system' && event.subtype === 'api_retry') {
        console.log(
          `CLI api_retry attempt=${String(event.attempt)}/${String(event.max_retries)} status=${String(event.error_status)}`,
        )
      }
    } catch {
      // 非 JSON 行忽略。
    }
  }

  void (async () => {
    await proxy.stop()
    upstream.closeAllConnections()
    upstream.close()
    await rm(workdir, { recursive: true, force: true }).catch(() => undefined)
    process.exit(0)
  })()
})

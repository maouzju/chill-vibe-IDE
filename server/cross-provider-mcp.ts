import { randomBytes } from 'node:crypto'
import { bindDelegationStop } from './claude-batch-hold.js'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import type { ChatRequest } from '../shared/schema.js'
import {
  canDelegate, createAgentPanel, createDelegations, delegationInstruction, type AgentPanel, type ChildLauncher, type DelegationOptions,
} from './cross-provider-subagents.js'
import type { StreamSink } from './providers.js'
import { createProjectArchiveTools } from './project-archive-recall.js'

const serverName = 'chill_vibe_agents'
export const crossProviderTokenEnv = 'CHILL_VIBE_AGENT_TOKEN'
const active = new Map<string, {tools: unknown[]; call(name: string, args: unknown): Promise<unknown>}>()
const pooledTokens = new WeakMap<object, string>()
const pooledPanels = new WeakMap<object, AgentPanel>()

export const registerClaudeAgentPanel = (child: object, publish: Parameters<typeof createAgentPanel>[0]) => {
  const panel = createAgentPanel(publish)
  pooledPanels.set(child, panel)
  return panel.native
}

// Stateless Streamable HTTP (JSON response mode). A local web page must not be
// able to launch a CLI. No credential, task or workspace is encoded in the URL.
const handle = async (req: IncomingMessage, res: ServerResponse) => {
  const auth = req.headers.authorization
  const token = auth?.startsWith('Bearer ') ? auth.slice(7) : ''
  const turn = active.get(token)
  if (!turn || req.headers.origin || req.headers.host !== '127.0.0.1:' + req.socket.localPort) {
    return res.writeHead(403).end()
  }
  if (req.url !== '/mcp' || req.method !== 'POST') return res.writeHead(405, { Allow: 'POST' }).end()
  if (!req.headers['content-type']?.startsWith('application/json')) return res.writeHead(415).end()
  const chunks: Buffer[] = []
  let bytes = 0
  for await (const chunk of req) {
    bytes += chunk.length
    if (bytes > 512 * 1024) return res.writeHead(413).end()
    chunks.push(chunk)
  }
  if (turn !== active.get(token)) return res.writeHead(403).end()
  const { id, method, params } = JSON.parse(Buffer.concat(chunks).toString('utf8'))
  if (id == null) return res.writeHead(202).end()
  let result
  let error
  switch (method) {
    case 'initialize':
      result = {
        protocolVersion: params?.protocolVersion ?? '2025-03-26',
        capabilities: { tools: {} }, serverInfo: { name: serverName, version: '1' },
      }
      break
    case 'ping': result = {}; break
    case 'tools/list': result = { tools: turn.tools }; break
    case 'tools/call':
      try {
        const reply = await turn.call(params?.name, params?.arguments)
        if (turn !== active.get(token)) return res.writeHead(403).end()
        result = { content: [{ type: 'text', text: JSON.stringify(reply) }] }
      } catch (err) {
        result = { isError: true, content: [{ type: 'text', text: String(err).slice(0, 1500) }] }
      }
      break
    default: error = { code: -32601, message: 'Method not found' }
  }
  res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ jsonrpc: '2.0', id, result, error }))
}

let listening: Promise<string> | undefined
const listen = () => listening ??= new Promise<string>((resolve, reject) => {
  const server = createServer((req, res) => {
    void handle(req, res).catch(() => res.writeHead(400).end())
  })
  server.on('error', err => { listening = undefined; reject(err) })
  server.listen(0, '127.0.0.1', () => {
    server.unref()
    const address = server.address()
    if (address && typeof address !== 'string') resolve('http://127.0.0.1:' + address.port + '/mcp')
  })
})

export const createCrossProviderRuntime = async (
  request: ChatRequest, sink: StreamSink, launch: ChildLauncher, options?: DelegationOptions,
) => {
  if (!canDelegate(request)) return null
  const url = await listen()
  const launchToken = randomBytes(32).toString('hex')
  let token = launchToken
  let session = request.sessionId
  let panel = createAgentPanel(sink.onActivity)
  let publishDelegated = panel.beginTurn()
  const agents = createDelegations(request, launch, entries => {
    const key = request.provider === 'codex' ? session ?? 'pending' : request.provider
    publishDelegated(entries, 'agent-status:' + key)
  }, options)
  const archive = createProjectArchiveTools(request.workspacePath)
  let notifyStop: ReturnType<typeof bindDelegationStop> | undefined
  const turn = {
    tools: [...agents.tools, ...archive.tools],
    async call(name: string, args: unknown) {
      if (!archive.tools.some(tool => tool.name === name)) {
        const reply = await agents.call(name, args)
        if (notifyStop && !Array.isArray(reply) && active.get(token) === turn) {
          notifyStop(agents.uncollected)
        }
        return reply
      }
      try {
        return await archive.call(name, args)
      } catch {
        // Never send local file paths, invalid request details or another project's data.
        throw new Error('Archive unavailable. Search again in the current project with a valid keyword.')
      }
    },
  }
  active.set(token, turn)
  const dispose = () => {
    notifyStop?.()
    notifyStop = undefined
    if (active.get(token) === turn) active.delete(token)
    agents.dispose()
  }
  const headers = { Authorization: 'Bearer ${' + crossProviderTokenEnv + '}' }
  return {
    url, env: { [crossProviderTokenEnv]: token }, instruction: delegationInstruction(request),
    codexArgs: ['-c', 'mcp_servers.' + serverName + '={url="' + url + '",bearer_token_env_var="' + crossProviderTokenEnv + '"}'],
    claudeConfig: { mcpServers: { [serverName]: { type: 'http' as const, url, headers } } },
    geminiConfig: { mcpServers: { [serverName]: { httpUrl: url, headers } } },
    // A pooled CLI reads its env once. Only rebind the capability of the actual
    // acquired child, not a card ID that a replaced process could still know.
    bindClaudeProcess(child: object, holdPath?: string) {
      if (active.get(token) !== turn) return
      if (holdPath) notifyStop = bindDelegationStop(holdPath)
      const processToken = pooledTokens.get(child) ?? launchToken
      if (processToken !== token) {
        if (active.get(token) !== turn) return
        active.delete(token)
        token = processToken
        active.set(token, turn)
      }
      pooledTokens.set(child, token)
      panel = pooledPanels.get(child) ?? panel
      publishDelegated = panel.beginTurn()
    },
    sink: {
      ...sink,
      onActivity(a) {
        if (a.kind === 'agents' && a.view === 'status') panel.native(a)
        else sink.onActivity(a)
      },
      onSession(id) { session = id; sink.onSession(id) },
      onDone(...args) {
        // Stop 提醒可能被忽略，甚至首次 delegate 还没返回就收尾。不能发 done，
        // 否则渲染端会按最后一句 pending 声明，给已被回收的任务再排一次自查。
        const missing = agents.uncollected.size > 0
        dispose()
        if (missing) {
          sink.onError(request.language === 'en'
            ? 'The parent ended before collecting all delegated results. Unfinished tasks were stopped.'
            : '主会话提前结束，没能取回全部子任务结果。未完成的子任务已停止。', undefined, { recoverable: false }, args[1])
          return
        }
        sink.onDone(...args)
      },
      onError(...args) { dispose(); sink.onError(...args) },
    } satisfies StreamSink,
    dispose,
  }
}

export type CrossProviderRuntime = NonNullable<Awaited<ReturnType<typeof createCrossProviderRuntime>>>

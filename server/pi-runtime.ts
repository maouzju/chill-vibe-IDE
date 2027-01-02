import { engineText } from '../shared/i18n.js'
import { spawn } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { copyFile, mkdir, mkdtemp, open, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { compatibleCliVersions } from '../shared/cli-compat.js'
import type { ChatRequest } from '../shared/schema.js'
import { resolveImageAttachmentPath } from './attachments.js'
import { monitorAgentCpu } from './agent-runtime-cpu.js'
import { piSessionFile, sessionRoot } from './pi-sessions.js'
import { readCachedCliVersion } from './cli-compat-manager.js'
import { evaluateToolUse } from './codex-destructive-command-guard.js'
import { prepareDestructiveCommandGuardRuntime } from './codex-safety.js'
import { resolveProviderCommandLaunch } from './provider-command-launch.js'
import { appendPiUsage } from './pi-usage.js'
import { createPiLineReader, createPiStream, piRecord } from './pi-stream.js'
import { resolvePiCodexLogin } from './pi-codex-login.js'
import { readCodexStartupValue, resolveCommand, type InterruptibleChild, type ProviderRuntime, type StreamSink } from './providers.js'

type PiOptions = {
  piWindow?: number
  command?: string | null
  runtime: ProviderRuntime
  instructions: string
  attachmentPaths: string[]
  mcpConfigs: Array<{ mcpServers: Record<string, unknown> } | undefined>
}
// Actual 1.12.0: agent_settled precedes Windows process exit. An immediate
// follow-up may wait for that writer, never queue behind an unrelated active turn.
const writers = new Map<string, Promise<void> | null>()
const catalog = { codex: 'openai', claude: 'anthropic', gemini: 'google' }

const readHeader = async (file: string) => {
  const handle = await open(file, 'r')
  try {
    const buffer = Buffer.alloc(32 * 1024)
    const { bytesRead } = await handle.read(buffer)
    const header = piRecord(JSON.parse(buffer.toString('utf8', 0, bytesRead).split('\n', 1)[0]!))
    if (header.type === 'session' && typeof header.id === 'string' && typeof header.cwd === 'string') {
      return { id: header.id, cwd: header.cwd }
    }
  } finally {
    await handle.close()
  }
}

const piEffort = (request: ChatRequest) => {
  if (!request.thinkingEnabled || request.reasoningEffort === 'none') return 'off'
  const effort = request.reasoningEffort
  if (effort === 'ultra' || effort === 'ultracode') return 'max'
  return ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'].includes(effort) ? effort : undefined
}

// Only this turn's providers are registered. Do not import other profiles, Pi
// packages or a project's executable configuration into a credentialed child.
const launchEnv = (env: NodeJS.ProcessEnv, bootstrap: unknown) => {
  const result: NodeJS.ProcessEnv = {}
  for (const [key, value] of Object.entries(env)) {
    if (
      /^(PI_|CHILL_VIBE_|CODEX_|CLAUDE|ANTHROPIC_|OPENAI_|GOOGLE_|GEMINI_|ELECTRON_|NODE_OPTIONS|NODE_PATH)/i.test(
        key,
      ) ||
      /(?:_KEY|_TOKEN|PASSWORD|SECRET|CREDENTIALS?)$/i.test(key)
    )
      continue
    result[key] = value
  }
  result.CHILL_VIBE_PI_BOOTSTRAP = JSON.stringify(bootstrap)
  return result
}

const checkTool = async (
  payload: unknown,
  request: ChatRequest,
  env: NodeJS.ProcessEnv,
  tools: string[],
  servers: string[],
) => {
  try {
    const { name, args } = piRecord(JSON.parse(String(payload)))
    if (typeof name !== 'string') return 'Invalid tool'
    if (!tools.includes(name) && !servers.some((s) => name.startsWith('mcp__' + s + '__'))) return 'Tool disabled'
    const input = piRecord(args)
    const verdict = await evaluateToolUse(
      {
        cwd: request.workspacePath,
        tool_name: name,
        tool_input: { ...input, ...(input.path ? { file_path: input.path } : {}) },
      },
      { env },
    )
    return verdict ? verdict.reason || 'Blocked' : 'allow'
  } catch {
    return 'Tool validation failed'
  }
}

export async function launchPiRun(request: ChatRequest, sink: StreamSink, options: PiOptions) {
  const { command, runtime, attachmentPaths, instructions, mcpConfigs } = options
  const en = request.language === 'en'
  const selectedRoute = runtime.piRoute
  const setupError = (message: string) => {
    sink.onError(message, 'env-setup', { recoverable: false })
    return null
  }
  const pinned = compatibleCliVersions.pi.version
  if (!command || (await readCachedCliVersion(command)) !== pinned) {
    return setupError(
      engineText(en).missing(pinned),
    )
  }
  const model = request.model.trim()
  if (!selectedRoute || !model || /^-|[\s*?\0]/.test(model)) {
    return setupError(engineText(en).select)
  }
  if (
    request.approvalPolicy === 'on-request' ||
    request.networkAccessEnabled === false ||
    request.sandboxMode === 'workspace-write'
  ) {
    return setupError(engineText(en).sandbox)
  }

  const member = selectedRoute.api === 'openai-codex-responses'
  const compact = request.origin === 'auto-compact' || (!attachmentPaths.length && request.prompt.trim() === '/compact')
  const prefix = 'pi-' + request.provider + '-' + (selectedRoute.api === 'openai-completions' ? 'chat-' : '')
  const id = request.sessionId || prefix + randomUUID()
  const file = piSessionFile(id, request.provider)
  if (
    !file ||
    !id.startsWith(prefix) ||
    id.includes('-chat-') !== (selectedRoute.api === 'openai-completions') ||
    (compact && !request.sessionId)
  ) {
    return setupError(engineText(en).match)
  }
  const draining = writers.get(file)
  if (draining) await draining
  if (writers.has(file))
    return setupError(engineText(en).busy)
  writers.set(file, null)
  let release: (() => void) | undefined
  const markDraining = () => {
    if (release) return
    writers.set(
      file,
      new Promise<void>((resolve) => {
        release = resolve
        setTimeout(resolve, 8000).unref()
      }),
    )
  }
  let dir: string | undefined
  let credential = selectedRoute.apiKey
  const redact = (message: string) => credential ? message.replaceAll(credential, '[redacted]') : message
  const cleanup = () => {
    writers.delete(file)
    release?.()
    if (dir) void rm(dir, { recursive: true, force: true, maxRetries: 3 }).catch(() => {})
  }
  try {
    await mkdir(sessionRoot(), { recursive: true })
    const header = request.sessionId
      ? await readHeader(file).catch((e: NodeJS.ErrnoException) => (e.code === 'ENOENT' ? null : undefined))
      : undefined
    // The session file is the sole account binding. After logout or account
    // change, replaying a missing file could send old messages to a different user.
    if (header === null && member) {
      cleanup()
      return setupError(engineText(en).memberHistory)
    }
    if (header === null && !compact) {
      // Nothing reached the provider. Ask the existing single-replay path for
      // the visible history, never replay after authentication/transport errors.
      cleanup()
      sink.onError(engineText(en).file, undefined, {
        recoverable: true,
        recoveryMode: 'replay-history',
      })
      return null
    }
    if (request.sessionId && (!header || path.resolve(header.cwd) !== path.resolve(request.workspacePath))) {
      cleanup()
      return setupError(engineText(en).history)
    }
    const images = await Promise.all(
      attachmentPaths.map(async (p, i) => ({
        type: 'image',
        mimeType: request.attachments[i]!.mimeType,
        data: (await readFile(p)).toString('base64'),
      })),
    )
    const readOnly = request.readOnly || request.planMode || request.sandboxMode === 'read-only'
    const servers: Record<string, unknown> = {}
    if (!readOnly) {
      for (const config of mcpConfigs) {
        for (const [name, server] of Object.entries(config?.mcpServers ?? {})) {
          servers[name] = { ...piRecord(server), exposure: 'deferred' }
        }
      }
    }
    const hasMcp = Object.keys(servers).length > 0
    const tools = readOnly
      ? ['read', 'grep', 'find', 'ls']
      : [
          'read',
          process.platform === 'win32' ? 'powershell' : 'bash',
          'edit',
          'write',
          ...(hasMcp ? ['tool_search'] : []),
        ]
    const safety = await prepareDestructiveCommandGuardRuntime(request, runtime.env)
    let identity = credential
    if (member) {
      const codex = await resolveCommand('codex').catch(() => null)
      const login = codex && await resolvePiCodexLogin(refreshToken =>
        readCodexStartupValue(codex, runtime, { method: 'getAuthStatus', params: { includeToken: true, refreshToken } }),
      ).catch(() => null)
      if (!login) {
        cleanup()
        return setupError(engineText(en).memberLogin)
      }
      credential = login.apiKey
      identity = login.identity
    }
    const route = { ...selectedRoute, apiKey: credential }
    const binding = createHash('sha256')
      .update(JSON.stringify([id, route.api, route.baseUrl, identity]))
      .digest('hex')
    // The local Messages listener changes on each launch. Bind the session to
    // the saved endpoint above, then use the listener only for this process.
    if (runtime.piMessagesEndpoint && route.api === 'anthropic-messages') route.baseUrl = runtime.piMessagesEndpoint
    const env = launchEnv(safety.env, {
      route,
      model,
      servers,
      contextWindow: options.piWindow,
      catalog: member ? 'openai-codex' : catalog[request.provider],
      binding,
      resume: Boolean(header),
    })
    dir = await mkdtemp(path.join(tmpdir(), 'cv-pi-turn-'))
    const bridge = path.join(dir, 'bridge.mjs')
    const append = path.join(dir, 'instructions.md')
    await Promise.all([
      copyFile(new URL('./pi-bridge.mjs', import.meta.url), bridge),
      writeFile(append, instructions, 'utf8'),
      writeFile(
        path.join(dir, 'settings.json'),
        JSON.stringify({ retry: { enabled: false, provider: { maxRetries: 0 } } }),
      ),
    ])
    const effort = piEffort(request)
    const launch = await resolveProviderCommandLaunch({
      command,
      args: [
        '--mode',
        'rpc',
        '--agent-dir',
        dir,
        '--session-dir',
        sessionRoot(),
        '--session',
        file,
        '--offline',
        '--no-approve',
        '--no-extensions',
        '--no-skills',
        '--no-prompt-templates',
        '--no-themes',
        '-e',
        bridge,
        ...(hasMcp ? ['-e', 'builtin:mcp', '-e', 'builtin:tool-search'] : ['--no-mcp']),
        '--tools',
        tools.join(','),
        '--append-system-prompt',
        append,
        '--provider',
        'chill-vibe',
        '--model',
        model,
        ...(effort ? ['--thinking', effort] : []),
      ],
    })
    const child = spawn(launch.command, launch.args, {
      env,
      cwd: request.workspacePath,
      windowsHide: true,
      stdio: 'pipe',
    })
    monitorAgentCpu(child, safety.env)
    let closed = false,
      finished = false,
      ready = false,
      sent = false,
      stopping = false
    let stream: ReturnType<typeof createPiStream> | undefined
    let stderr = ''
    let accepting = false
    const steering = new Map<string, (accepted: boolean) => void>()
    const send = (value: unknown) => {
      if (!finished && child.stdin.writable) child.stdin.write(JSON.stringify(value) + '\n')
    }
    const finish = () => {
      if (finished) return false
      finished = true
      for (const complete of steering.values()) complete(false)
      clearTimeout(deadline)
      if (!closed) {
        markDraining()
        child.stdin.end()
        setTimeout(() => {
          if (!closed) child.kill()
        }, 3000).unref()
      }
      return true
    }
    const fail = (why: string) => {
      if (finish())
        sink.onError(redact(why).slice(0, 2000), undefined, { recoverable: false })
    }
    // A command acknowledgement is not a completed turn. Bound the startup and
    // prompt handshake; Pi's own HTTP idle timeout covers long model calls.
    const deadline = setTimeout(
      () => fail(engineText(en).timeout),
      30000,
    )
    let writing = Promise.resolve()
    const done: StreamSink['onDone'] = (payload) => {
      if (finish()) sink.onDone(payload, writing)
    }
    const invalid = () =>
      fail(engineText(en).rpc)
    const handle = (event: Record<string, unknown>) => {
      if (finished) return
      if (event.type === 'extension_ui_request') {
        if (event.method === 'notify' && event.message === 'chill-vibe-wrong-route') {
          return fail(
            engineText(en).binding,
          )
        }
        if (event.method === 'notify' && event.message === 'chill-vibe-ready') ready = true
        else if (event.method === 'input' && event.title === 'chill-vibe-guard') {
          void checkTool(event.placeholder, request, safety.env, tools, Object.keys(servers)).then((value) => {
            send({ type: 'extension_ui_response', id: event.id, value: stopping ? 'Stopped' : value })
          })
        } else if (['input', 'confirm', 'select', 'editor'].includes(String(event.method))) {
          send({ type: 'extension_ui_response', id: event.id, cancelled: true })
        }
        return
      }
      if (event.type === 'response') {
        if (event.command === 'steer') {
          steering.get(String(event.id))?.(event.success === true && piRecord(event.data).disposition === 'queued')
          return
        }
        if (event.success !== true) return fail(String(event.error || 'Pi RPC error'))
        const data = piRecord(event.data)
        if (event.command === 'get_state' && !sent) {
          // --model accepts patterns and --session can create missing files. Validate
          // the guard, exact route and original session before even one model request.
          const selected = piRecord(data.model)
          if (
            !ready ||
            selected.provider !== 'chill-vibe' ||
            selected.id !== model ||
            selected.api !== route.api ||
            selected.baseUrl !== route.baseUrl ||
            data.sessionFile !== file ||
            !data.sessionId ||
            (header && (data.sessionId !== header.id || !data.messageCount))
          )
            return invalid()
          sent = true
          if (compact) clearTimeout(deadline)
          else deadline.refresh()
          stream = createPiStream(
            request,
            { ...sink, onDone: done, onError: fail },
            Number(selected.contextWindow) || undefined,
            (value) => {
              writing = writing
                .then(() => appendPiUsage(id, request.workspacePath, model, value))
                .catch(() => {
                  console.warn('[pi] Unable to record usage.')
                })
            },
          )
          if (stopping) return fail('Pi stopped.')
          if (effort && data.thinkingLevel !== effort) {
            sink.onLog((engineText(en).thinking) + data.thinkingLevel)
          }
          send(
            compact
              ? { type: 'compact' }
              : {
                  type: 'prompt',
                  message: request.prompt || (images.length ? ' ' : engineText(en).continuePrompt),
                  images,
                },
          )
        } else if (event.command === 'prompt') {
          if (data.disposition !== 'started') return invalid()
          clearTimeout(deadline)
          accepting = true
          sink.onSession(id)
        } else if (event.command === 'compact' && compact) {
          sink.onSession(id)
          done()
        }
      } else if (event.type === 'extension_error') {
        fail(String(event.error || 'Pi extension error'))
      } else if (!stopping || event.type === 'agent_settled') {
        stream?.(event)
      }
    }
    child.stdin.on('error', invalid)
    child.stderr.setEncoding('utf8').on('data', (chunk: string) => {
      stderr = (stderr + chunk).slice(-2048)
    })
    const read = createPiLineReader(handle, invalid)
    child.stdout.setEncoding('utf8').on('data', (chunk: string) => {
      if (!finished) read(chunk)
    })
    child.once('error', (error) => fail(error.message))
    child.once('close', (code) => {
      closed = true
      cleanup()
      if (!finished) fail((engineText(en).exited) + ' (' + code + '). ' + stderr)
    })
    const interruptible: InterruptibleChild = child
    interruptible.injectUserMessage = async ({ prompt, attachments }) => {
      if (
        !accepting ||
        finished ||
        stopping ||
        compact ||
        !child.stdin.writable ||
        attachments.some((a) => !a.mimeType.startsWith('image/'))
      )
        return false
      const images = await Promise.all(
        attachments.map(async (a) => ({
          type: 'image',
          mimeType: a.mimeType,
          data: (await readFile(await resolveImageAttachmentPath(a.id))).toString('base64'),
        })),
      )
      if (finished || stopping || !child.stdin.writable) return false
      // steer only queues. An idle 'prompt' would start a second, unobserved run.
      const ticket = randomUUID()
      return new Promise<boolean>((resolve) => {
        const timer = setTimeout(() => steering.get(ticket)?.(false), 8000)
        steering.set(ticket, (accepted) => {
          clearTimeout(timer)
          steering.delete(ticket)
          resolve(accepted)
        })
        send({ type: 'steer', id: ticket, message: prompt || ' ', images })
      })
    }
    interruptible.interruptTurn = () => {
      if (finished || !child.stdin.writable) return false
      stopping = true
      markDraining()
      send({ type: 'abort' })
      setTimeout(() => {
        if (!finished) fail('Pi stopped.')
      }, 4000).unref()
      return true
    }
    send({ type: 'get_state' })
    return interruptible
  } catch (error) {
    cleanup()
    return setupError(
      error instanceof Error ? redact(error.message) : 'Pi startup failed.',
    )
  }
}

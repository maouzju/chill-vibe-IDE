import { localLightText } from '../shared/i18n.js'
import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
import type { ChatRequest, LocalModelEntry } from '../shared/schema.js'
import type { StreamSink } from './providers.js'

export function launchLightCli(command: string, entry: LocalModelEntry, request: ChatRequest, sink: StreamSink) {
  const child = spawn(command, [fileURLToPath(new URL('./local-light-cli.mjs', import.meta.url))], {
    cwd: request.workspacePath, windowsHide: true,
    env: { ELECTRON_RUN_AS_NODE: '1', OLLAMA_CONTEXT_LENGTH: process.env.OLLAMA_CONTEXT_LENGTH,
      SystemRoot: process.env.SystemRoot, PATH: process.env.PATH },
  })
  const en = request.language === 'en'
  let settled = false
  function fail(reason: string) {
    if (settled) return
    settled = true
    sink.onError(reason, undefined, { recoverable: false })
  }
  const failed = localLightText[en ? 'en' : 'zh'].stopped
  child.on('error', () => fail(failed))
  child.stdin.on('error', () => fail(failed))
  child.stderr.resume()
  createInterface({ input: child.stdout }).on('line', line => {
    if (settled) return
    try {
      const event = JSON.parse(line)
      if (event.log) sink.onLog(event.log)
      if (event.error) fail(event.error)
      if (event.delta) sink.onDelta(event.delta)
      if (event.usage) sink.onContextUsage?.(event.usage)
      if (event.done) {
        settled = true
        sink.onDone({ turnStopReason: event.reason })
      }
    } catch {
      fail(failed)
      child.kill()
    }
  })
  child.once('close', () => fail(failed))
  child.stdin.end(JSON.stringify({
    entry: { ...entry, webEnabled: entry.webEnabled && request.networkAccessEnabled !== false },
    system: request.systemPrompt, prompt: request.prompt, history: request.localHistory ?? [],
    thinking: request.thinkingEnabled, copy: localLightText[en ? 'en' : 'zh'],
  }))
  return child
}

import { randomUUID } from 'node:crypto'
import { extractToolInput, summarizeClaudeToolUse } from './claude-structured-output.js'
import { localLightText } from '../shared/i18n.js'
import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
import type { AppLanguage, ChatRequest, LocalModelEntry, StreamToolActivity } from '../shared/schema.js'
import type { StreamSink } from './providers.js'

function toolActivity(language: AppLanguage, { name, arg, failed }: {
  name: string; arg: string; failed: boolean
}): StreamToolActivity {
  const en = language === 'en'
  const activity = { itemId: randomUUID(), kind: 'tool', status: 'completed' } as const
  const tools = new Map([
    ['read', ['Read', 'file_path']], ['find', ['Glob', 'pattern']],
    ['web_read', ['WebFetch', 'url']], ['web_search', ['WebSearch', 'query']],
  ])
  const [toolName, key] = tools.get(name) ?? []
  if (failed) return { ...activity, toolName: toolName ?? (name === 'list' ? 'List' : 'Tool'),
    summary: en ? 'Tool call failed' : '调用失败' }
  if (toolName && key) {
    const input = { [key]: arg }
    return { ...activity, toolName, summary: summarizeClaudeToolUse(language, toolName, input),
      toolInput: extractToolInput(toolName, input) }
  }
  if (name === 'list') return { ...activity, toolName: 'List', summary: (en ? 'List ' : '列出目录 ') + arg }
  return { ...activity, toolName: 'Context', summary: name === 'prune'
    ? (en ? 'Trimmed history' : '已裁剪旧消息') : (en ? 'Summarized history' : '已总结旧消息') }
}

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
      if (event.tool) sink.onActivity(toolActivity(request.language, event.tool))
      if (event.log) sink.onActivity({ itemId: randomUUID(), kind: 'tool', status: 'completed',
        toolName: en ? 'Lightweight' : '轻量驱动', summary: event.log })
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

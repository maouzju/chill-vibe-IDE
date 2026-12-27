import { piAnswerEnded } from './pi-sessions.js'
import { engineText } from '../shared/i18n.js'
import { randomUUID } from 'node:crypto'
import type { ChatRequest, ProviderTurnUsage } from '../shared/schema.js'
import { buildClaudeEditedFiles, extractToolInput, summarizeClaudeToolUse } from './claude-structured-output.js'
import type { StreamSink } from './providers.js'

type RecordValue = Record<string, unknown>
export const piRecord = (x: unknown): RecordValue =>
  x && typeof x === 'object' && !Array.isArray(x) ? (x as RecordValue) : {}
const str = (x: unknown) => (typeof x === 'string' ? x : '')
const count = (x: unknown) => (typeof x === 'number' && Number.isFinite(x) && x >= 0 ? x : 0)
const parts = (x: unknown): RecordValue[] => (Array.isArray(x) ? x.map(piRecord) : [])

// Pi repeats the whole turn (including base64 uploads) at turn_end and
// agent_end. Discard them by envelope before assembling multi-megabyte lines.
const duplicateFrame =
  /^\{"type":"(?:agent_end"|turn_end"|tool_execution_update"|message_(?:start|end)","message":\{"role":"(?:system|user|toolResult)")/
export const createPiLineReader = (
  handle: (event: RecordValue) => void,
  invalid: () => void,
  maxLength = 32 * 1024 * 1024,
) => {
  let fragments: string[] = []
  let header = '',
    size = 0,
    drop = false,
    failed = false
  return (chunk: string) => {
    let start = 0
    while (!failed && start < chunk.length) {
      const end = chunk.indexOf('\n', start)
      if (!drop) {
        const part = chunk.slice(start, end === -1 ? undefined : end)
        if (header.length < 96) {
          header += part.slice(0, 96 - header.length)
          drop = duplicateFrame.test(header)
        }
        if (!drop) {
          size += part.length
          if (size > maxLength) {
            failed = true
            invalid()
            return
          }
          fragments.push(part)
        }
      }
      if (end === -1) return
      if (!drop && size) {
        const line = fragments.join('')
        try {
          if (line.trim()) handle(piRecord(JSON.parse(line)))
        } catch {
          failed = true
          invalid()
        }
      }
      fragments = []
      header = ''
      size = 0
      drop = false
      start = end + 1
    }
  }
}

export const createPiStream = (
  request: ChatRequest,
  sink: StreamSink,
  size?: number,
  record?: (value: ProviderTurnUsage) => void,
) => {
  const prefix = 'pi:' + (request.streamId || randomUUID()) + ':'
  const en = request.language === 'en'
  const open = new Map<string, RecordValue>()
  let sequence = 0
  let textId = ''
  let finalText = ''
  let reason = ''
  let error = ''
  let finished = false
  let usage: ProviderTurnUsage | undefined

  const addUsage = (raw: RecordValue, source: 'assistant' | 'summary') => {
    const input = count(raw.input),
      output = count(raw.output)
    const read = count(raw.cacheRead),
      write = count(raw.cacheWrite)
    const used = count(raw.totalTokens) || input + output + read + write
    if (!used) return
    record?.({ used, outputTokens: output })
    // Pi separates both cache buckets. Native Codex and Gemini count them in input.
    usage = {
      used: (usage?.used ?? 0) + used,
      size,
      inputTokens: (usage?.inputTokens ?? 0) + input + (request.provider === 'claude' ? 0 : read + write),
      outputTokens: (usage?.outputTokens ?? 0) + output,
      cacheReadTokens: (usage?.cacheReadTokens ?? 0) + read,
      cacheCreationTokens: (usage?.cacheCreationTokens ?? 0) + write,
    }
    if (source === 'assistant') sink.onContextUsage?.({ used, size })
  }

  const tool = (event: RecordValue) => {
    const id = str(event.toolCallId)
    const name = str(event.toolName)
    const itemId = prefix + 'tool:' + id
    const shell = name === 'powershell' || name === 'bash'
    if (event.type === 'tool_execution_start') {
      const args = piRecord(event.args)
      open.set(id, args)
      if (shell)
        sink.onActivity({
          itemId,
          kind: 'command',
          status: 'in_progress',
          command: str(args.command),
          output: '',
          exitCode: null,
        })
      return
    }
    const args = open.get(id) ?? {}
    open.delete(id)
    const result = piRecord(event.result)
    const exit = piRecord(result.structuredContent).exit_code
    const failed = event.isError === true || (typeof exit === 'number' && exit !== 0)
    if (shell || failed) {
      const output = parts(result.content)
        .map((p) => str(p.text))
        .join('\n')
        .slice(0, 64 * 1024)
      sink.onActivity({
        itemId,
        kind: 'command',
        status: failed ? 'failed' : 'completed',
        command: shell ? str(args.command) : [name, str(args.path)].filter(Boolean).join(' '),
        output,
        exitCode: typeof exit === 'number' && Number.isInteger(exit) ? exit : failed ? null : 0,
      })
      return
    }
    const edits = name === 'edit' ? parts(args.edits).map(e => ({ old_string: e.oldText, new_string: e.newText })) : []
    const toolName = edits.length ? 'MultiEdit' : name === 'read' ? 'Read' : name === 'edit' ? 'Edit' : name === 'write' ? 'Write' : name || 'Pi'
    const input = { ...args, edits, file_path: args.path, old_string: args.oldText, new_string: args.newText }
    const files = buildClaudeEditedFiles(toolName, input)
    if (files.length) {
      sink.onActivity({ itemId, kind: 'edits', status: 'completed', files })
    } else {
      sink.onActivity({
        itemId,
        kind: 'tool',
        status: 'completed',
        toolName,
        summary: summarizeClaudeToolUse(request.language, toolName, input) || toolName,
        toolInput: extractToolInput(toolName, input),
      })
    }
  }

  return (event: RecordValue) => {
    if (finished) return
    switch (event.type) {
      case 'message_start':
        if (piRecord(event.message).role === 'assistant') textId = prefix + ++sequence
        break
      case 'message_update': {
        const part = piRecord(event.assistantMessageEvent)
        if (part.type === 'text_delta' && str(part.delta)) {
          textId ||= prefix + ++sequence
          sink.onDelta(str(part.delta), textId)
        }
        break
      }
      case 'message_end': {
        const message = piRecord(event.message)
        if (message.role !== 'assistant') break
        reason = str(message.stopReason)
        error = str(message.errorMessage)
        addUsage(piRecord(message.usage), 'assistant')
        finalText = parts(message.content)
          .filter((p) => p.type === 'text')
          .map((p) => str(p.text))
          .join('')
        if (finalText) sink.onAssistantMessage({ itemId: textId || prefix + ++sequence, content: finalText })
        textId = ''
        break
      }
      case 'tool_execution_start':
      case 'tool_execution_end':
        tool(event)
        break
      case 'compaction_end':
        if (event.result) {
          addUsage(piRecord(piRecord(event.result).usage), 'summary')
          sink.onActivity({
            itemId: prefix + 'compact:' + ++sequence,
            kind: 'compaction',
            status: 'completed',
            trigger: event.reason === 'manual' ? 'manual' : 'auto',
          })
          sink.onContextUsage?.({
            reset: true,
            compaction:
              request.origin === 'auto-compact' ? 'before-send' : event.reason === 'manual' ? 'manual' : 'cli-auto',
          })
        } else if (event.errorMessage) sink.onLog(str(event.errorMessage))
        break
      // agent_end is not terminal: overflow recovery can still replace an error.
      case 'agent_settled':
        finished = true
        if (event.aborted || reason === 'aborted') {
          sink.onError(engineText(en).interrupted)
        } else if (error || !piAnswerEnded(reason, finalText) || open.size) {
          sink.onError(error || (engineText(en).empty))
        } else {
          sink.onDone({ usage, turnStopReason: reason === 'length' ? 'max_tokens' : 'end_turn' })
        }
        break
    }
  }
}

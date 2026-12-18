import { basename } from 'node:path'
import {
  claudeProtocolBlocks, claudeQuestionBlocks, createClaudeTextContext, findClaudeClose,
  findTrailingOpenTagPrefix, isClaudeClosePrefix, nextClaudeTag, type StrippedTagPair,
} from '../shared/claude-text-context.js'

import type {
  AppLanguage,
  StreamActivity,
  StreamTodoItem,
  StreamTodoPriority,
  StreamTodoStatus,
} from '../shared/schema.js'
import { buildSyntheticPatch, finalizeStructuredEditedFile } from './structured-edits.js'
import { parseClaudeToolResults } from './claude-tool-result.js'

// thinking 增量推送的节流阈值：累积文本每多出这么多字符才推一次。
// 取 200 是因为它既让一段几十秒的长思考有十来次可见进展，又把 activity 数量
// 压在两位数——每个 thinking_delta 推一条会让渲染端为一次思考重渲染上百次。
const thinkingStreamChunkChars = 200

type ClaudeStructuredStreamEvent = ({ type: 'activity' } & StreamActivity)[]

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null

const readString = (record: Record<string, unknown>, key: string) =>
  typeof record[key] === 'string' ? record[key] : undefined

const readFirstString = (record: Record<string, unknown>, keys: string[]) => {
  for (const key of keys) {
    const value = readString(record, key)

    if (value !== undefined) {
      return value
    }
  }

  return undefined
}

const truncate = (value: string, max = 80) =>
  value.length > max ? `${value.slice(0, max)}...` : value

// 2026-12-17：2.4 万个残缺起点让命令回显冷测阻塞 4.2s。找不到闭合后
// 该通道的后缀无需再找，但不能直接退出，另一个通道仍可能有完整输出。
export const extractClaudeLocalCommandOutput = (content: string) => {
  const open = /<local-command-(stdout|stderr)>/g
  const output: string[] = []
  let truncated: string | undefined
  let match: RegExpExecArray | null
  while ((match = open.exec(content))) {
    const channel = match[1]!
    if (channel === truncated) continue
    const close = `</local-command-${channel}>`
    const end = content.indexOf(close, open.lastIndex)
    if (end < 0) {
      if (truncated) break
      truncated = channel
      continue
    }
    const line = content.slice(open.lastIndex, end).trim()
    if (line) output.push(line)
    open.lastIndex = end + close.length
  }
  return output.join('\n\n') || null
}

export const summarizeClaudeToolUse = (
  language: AppLanguage,
  toolName: string,
  input: Record<string, unknown>,
) => {
  switch (toolName) {
    case 'Read': {
      const filePath = readString(input, 'file_path')
      // 分段读同一个大文件时，只写文件名会让一串 Read 看起来像在反复读同一个东西（2026-12-11 用户截图），
      // 有 offset/limit 就把行段一起写出来。
      const offset = typeof input.offset === 'number' ? input.offset : undefined
      const limit = typeof input.limit === 'number' ? input.limit : undefined
      const range =
        offset !== undefined
          ? limit !== undefined && limit > 0
            ? `${offset + 1}-${offset + limit}`
            : `${offset + 1}`
          : undefined
      if (language === 'en') {
        if (!filePath) return 'Read file'
        return range ? `Read ${basename(filePath)}, lines ${range}` : `Read ${basename(filePath)}`
      }
      if (!filePath) return '读取文件'
      return range ? `读取 ${basename(filePath)} 第 ${range} 行` : `读取 ${basename(filePath)}`
    }
    case 'Glob': {
      const pattern = readString(input, 'pattern')
      return language === 'en'
        ? pattern
          ? `Search files: ${truncate(pattern)}`
          : 'Search files'
        : pattern
          ? `搜索文件: ${truncate(pattern)}`
          : '搜索文件'
    }
    case 'Grep': {
      const pattern = readString(input, 'pattern')
      return language === 'en'
        ? pattern
          ? `Search text: ${truncate(pattern)}`
          : 'Search text'
        : pattern
          ? `搜索文本: ${truncate(pattern)}`
          : '搜索文本'
    }
    case 'WebFetch': {
      const url = readString(input, 'url')
      return language === 'en'
        ? url
          ? `Read web page: ${truncate(url)}`
          : 'Read web page'
        : url
          ? `读取网页: ${truncate(url)}`
          : '读取网页'
    }
    case 'WebSearch': {
      const query = readString(input, 'query')
      return language === 'en'
        ? query
          ? `Web search: ${truncate(query)}`
          : 'Web search'
        : query
          ? `网页搜索: ${truncate(query)}`
          : '网页搜索'
    }
    case 'Write':
    case 'Edit':
    case 'NotebookEdit': {
      const filePath = readString(input, 'file_path')
      return language === 'en'
        ? filePath
          ? `Edit ${basename(filePath)}`
          : 'Edit file'
        : filePath
          ? `编辑 ${basename(filePath)}`
          : '编辑文件'
    }
    case 'TodoWrite':
      return language === 'en' ? 'Update todo list' : '更新任务列表'
    case 'EnterPlanMode':
      return language === 'en' ? 'Enter plan mode' : '进入计划模式'
    case 'ExitPlanMode':
      return language === 'en' ? 'Exit plan mode' : '退出计划模式'
    case 'Skill': {
      // 不点名的话工具组里只剩「使用工具: Skill」，用户看不出调了哪个 skill。
      const skill = readString(input, 'skill')
      return language === 'en'
        ? skill
          ? `Use skill: ${truncate(skill)}`
          : 'Use skill'
        : skill
          ? `调用技能: ${truncate(skill)}`
          : '调用技能'
    }
    default:
      return language === 'en' ? `Use tool: ${toolName}` : `使用工具: ${toolName}`
  }
}

export const extractToolInput = (
  toolName: string,
  input: Record<string, unknown>,
): Record<string, string> | undefined => {
  const result: Record<string, string> = {}

  const addString = (key: string) => {
    const value = readString(input, key)
    if (value) result[key] = value
  }

  const addNumber = (key: string) => {
    const value = input[key]
    if (typeof value === 'number') result[key] = String(value)
  }

  switch (toolName) {
    case 'Read':
      addString('file_path')
      addNumber('offset')
      addNumber('limit')
      break
    case 'Glob':
      addString('pattern')
      addString('path')
      break
    case 'Grep':
      addString('pattern')
      addString('glob')
      addString('path')
      break
    case 'Bash':
    case 'PowerShell':
      addString('command')
      addString('description')
      break
    case 'WebFetch':
      addString('url')
      break
    case 'WebSearch':
      addString('query')
      break
    case 'Skill':
      addString('skill')
      addString('args')
      break
    case 'Write':
    case 'Edit':
    case 'NotebookEdit':
    case 'MultiEdit':
      addString('file_path')
      // NotebookEdit reports its target as notebook_path, not file_path; without
      // this the renderer's notebook branch can never resolve a file to open.
      addString('notebook_path')
      break
    default:
      break
  }

  return Object.keys(result).length > 0 ? result : undefined
}

const isClaudeCommandTool = (toolName: string) =>
  toolName === 'Bash' || toolName === 'PowerShell' || toolName === 'BashOutput' || toolName === 'KillShell'

// Tools that spawn subagents / workflows. In headless `claude -p` mode the CLI
// SYNCHRONOUSLY waits for these to complete (their result is part of the turn's
// final output, capped by CLAUDE_CODE_PRINT_BG_WAIT_CEILING_MS, default 10 min)
// and emits no stdout for the whole run. The stall watchdog must treat them like
// a long-running command and stay patient, or it false-kills the CLI mid-run.
export const isClaudeBackgroundAwaitTool = (toolName: string) =>
  toolName === 'Workflow' || toolName === 'Task' || toolName === 'Agent'

const isClaudeEditTool = (toolName: string) =>
  toolName === 'Write' ||
  toolName === 'Edit' ||
  toolName === 'NotebookEdit' ||
  toolName === 'MultiEdit'

const normalizeTodoStatus = (value: string | undefined): StreamTodoStatus | null => {
  switch (value?.trim().toLowerCase()) {
    case 'pending':
    case 'todo':
    case 'open':
      return 'pending'
    case 'in_progress':
    case 'in-progress':
    case 'active':
    case 'doing':
    case 'running':
      return 'in_progress'
    case 'completed':
    case 'complete':
    case 'done':
      return 'completed'
    default:
      return null
  }
}

const normalizeTodoPriority = (value: string | undefined): StreamTodoPriority | undefined => {
  switch (value?.trim().toLowerCase()) {
    case 'low':
      return 'low'
    case 'medium':
    case 'med':
    case 'normal':
      return 'medium'
    case 'high':
    case 'urgent':
      return 'high'
    default:
      return undefined
  }
}

const parseClaudeTodoItems = (input: Record<string, unknown>): StreamTodoItem[] | null => {
  const rawItems = Array.isArray(input.todos)
    ? input.todos
    : Array.isArray(input.items)
      ? input.items
      : Array.isArray(input.task_list)
        ? input.task_list
        : Array.isArray(input.taskList)
          ? input.taskList
          : null

  if (!rawItems) {
    return null
  }

  const items: StreamTodoItem[] = []

  for (const [index, entry] of rawItems.entries()) {
    if (!isRecord(entry)) {
      continue
    }

    const content =
      readFirstString(entry, ['content', 'title', 'task', 'text']) ??
      readFirstString(entry, ['activeForm', 'active_form', 'description'])
    const status = normalizeTodoStatus(readFirstString(entry, ['status', 'state']))

    if (!content || !status) {
      continue
    }

    items.push({
      id:
        readFirstString(entry, ['id', 'todo_id', 'todoId', 'task_id', 'taskId']) ??
        `todo-${index + 1}`,
      content,
      status,
      ...(readFirstString(entry, ['activeForm', 'active_form'])
        ? { activeForm: readFirstString(entry, ['activeForm', 'active_form'])! }
        : {}),
      ...(normalizeTodoPriority(readFirstString(entry, ['priority']))
        ? { priority: normalizeTodoPriority(readFirstString(entry, ['priority']))! }
        : {}),
    })
  }

  return items
}

export const buildClaudeEditedFiles = (
  toolName: string,
  input: Record<string, unknown>,
): Extract<StreamActivity, { kind: 'edits' }>['files'] => {
  const path = readFirstString(input, ['file_path', 'path', 'notebook_path'])

  if (!path) {
    return []
  }

  if (toolName === 'Write') {
    const content = readFirstString(input, ['content', 'new_string', 'new_str'])

    if (content === undefined) {
      return []
    }

    const file = finalizeStructuredEditedFile({
      path,
      kind: 'added',
      patch: buildSyntheticPatch(null, content),
    })

    return file ? [file] : []
  }

  if (toolName === 'MultiEdit') {
    const edits = Array.isArray(input.edits) ? input.edits : []
    const patch = edits
      .map((entry) => {
        if (!isRecord(entry)) {
          return ''
        }

        return buildSyntheticPatch(
          readFirstString(entry, ['old_string', 'old_str']) ?? null,
          readFirstString(entry, ['new_string', 'new_str']) ?? null,
        )
      })
      .filter(Boolean)
      .join('\n')

    if (!patch) {
      return []
    }

    const file = finalizeStructuredEditedFile({
      path,
      kind: 'modified',
      patch,
    })

    return file ? [file] : []
  }

  const oldContent = readFirstString(input, ['old_string', 'old_str']) ?? null
  const newContent =
    readFirstString(input, ['new_string', 'new_str', 'content', 'new_content']) ?? null
  const patch = buildSyntheticPatch(oldContent, newContent)

  if (!patch) {
    return []
  }

  const file = finalizeStructuredEditedFile({
    path,
    kind: oldContent === null ? 'added' : newContent === null ? 'deleted' : 'modified',
    patch,
  })

  return file ? [file] : []
}

// 分片的起点不一定是行首。只暂存可能成为独立标记的一小行；确定是正文后立即放行。
const markerPrefix = /^[ \t]*(?:call:|[a-zA-Z]{0,12}|[一-鿿])[ \t]*\r?\n?$/iu
const markerLine = /^[ \t]*(?:call:|[a-zA-Z]{2,12}|[一-鿿])[ \t]*(?:\r?\n)?$/iu

// 非流式调用只删除完整块。流式调用另有截断时丢弃残块的约定。
export const stripClaudeAskUserXmlBlocks = (text: string) => {
  let cursor = 0
  let result = ''
  for (const block of claudeProtocolBlocks(text)) {
    if (block.bodyEnd === undefined) break
    result += text.slice(cursor, block.from)
    cursor = block.to
  }
  return result + text.slice(cursor)
}

// A cut can fall inside either tag, after the quoting backtick, or inside the
// disambiguating body prefix. Once a block is confirmed its payload can never
// be released, so retaining and searching it again on every delta is wasteful.
export const createClaudeAskUserDeltaStripper = () => {
  let carry = ''
  let context = createClaudeTextContext()
  let candidate: StrippedTagPair | undefined
  let opening = ''
  let possibleMarker = ''
  let lineStart = true
  let padding = ''
  let block: StrippedTagPair | undefined
  let realToolCallBlockCount = 0

  const prose = (part: string) => {
    if (!part) return ''
    context.read(part)
    const text = possibleMarker + part
    possibleMarker = ''
    const end = text.endsWith('\n') ? text.length - 1 : text.length
    const start = end ? text.lastIndexOf('\n', end - 1) + 1 : 0
    if ((start || lineStart) && text.length - start <= 64 && markerPrefix.test(text.slice(start))) {
      possibleMarker = text.slice(start)
      lineStart = true
      return text.slice(0, start)
    }
    lineStart = text.endsWith('\n')
    return text
  }

  const releaseMarker = (tool: boolean) => {
    const visible = tool && markerLine.test(possibleMarker) ? '' : possibleMarker
    possibleMarker = ''
    if (visible) lineStart = visible.endsWith('\n')
    return visible
  }

  return {
    push(text: string): string {
      if (!text) return ''
      const input = carry + text
      carry = ''
      let safe = ''
      let cursor = 0

      for (;;) {
        if (block) {
          const end = findClaudeClose(block, input, cursor)
          if (end < 0) {
            // Only a final partial close can matter on the next push.
            const last = input.lastIndexOf('<')
            if (last >= cursor && isClaudeClosePrefix(block, input.slice(last))) carry = input.slice(last)
            return safe
          }
          if (block.toolCall) realToolCallBlockCount++
          cursor = end + block.close.length
          block = undefined
        }

        if (candidate) {
          // The wrapper and the JSON question allow padding before their bodies.
          // Keep it for a possible prose mention, but never scan it twice.
          if (candidate.allowLeadingWhitespace) {
            const start = cursor
            while (cursor < input.length && /\s/.test(input[cursor]!)) cursor++
            padding += input.slice(start, cursor)
          }
          if (candidate.bodyStartsWith.some(prefix => input.startsWith(prefix, cursor))) {
            block = candidate
            safe += releaseMarker(candidate.toolCall)
          } else if (candidate.bodyStartsWith.some(prefix => prefix.startsWith(input.slice(cursor)))) {
            carry = input.slice(cursor)
            return safe
          } else {
            // A mere mention is not a tool call. Release even a word that
            // would have been a synthetic marker before a confirmed block.
            safe += prose(opening + padding)
          }
          padding = ''
          candidate = undefined
          continue
        }

        const match = nextClaudeTag(input, cursor)
        if (!match) {
          const rest = input.slice(cursor)
          const partial = findTrailingOpenTagPrefix(rest)
          const end = partial < 0 ? input.length : cursor + partial
          carry = input.slice(end)
          return safe + prose(input.slice(cursor, end))
        }

        safe += prose(input.slice(cursor, match.index))
        if (context.quotesTag(match.pair.toolCall)) {
          safe += prose(match.actual)
        } else {
          candidate = match.pair
          opening = match.actual
        }
        cursor = match.end
      }
    },

    flush(): string {
      // A partial opener is prose. A complete, still plausible opening or an
      // unterminated block is machine output, including its last partial close.
      const truncated = block ?? candidate
      if (truncated?.toolCall) realToolCallBlockCount++
      const result = releaseMarker(!!truncated?.toolCall) + (truncated ? '' : carry)
      block = candidate = undefined
      possibleMarker = padding = carry = ''
      context = createClaudeTextContext()
      lineStart = true
      return result
    },

    consumedToolCallBlockCount(): number {
      return realToolCallBlockCount
    },
  }
}


// Claude occasionally emits the ask-user JSON with cosmetic deviations from
// strict JSON: smart/curly quotes around keys and string values, trailing
// commas before a closing bracket or brace, or markdown-style fencing. These
// are trivially normalisable before JSON.parse so the ask-user card still
// renders instead of leaking raw XML to the user.
const normaliseAskUserJsonText = (raw: string): string => {
  let text = raw.trim()

  // Strip a leading/trailing markdown code fence if present, e.g. ```json ... ```
  if (text.startsWith('```')) {
    text = text.replace(/^```[a-zA-Z0-9]*\s*\n?/, '')
    if (text.endsWith('```')) text = text.slice(0, -3)
    text = text.trim()
  }

  // Replace curly double and single quotes with ASCII quotes. JSON only
  // tolerates ASCII double quotes; smart quotes come from copy/paste or from
  // models that pretty-print their output.
  text = text
    .replace(/[\u201c\u201d\u201e\u201f\u2033\u2036]/g, '"')
    .replace(/[\u2018\u2019\u201a\u201b\u2032\u2035]/g, "'")

  // Drop trailing commas inside arrays and objects: ",]" / ",}" (with optional
  // whitespace/newlines between the comma and the closer).
  text = text.replace(/,(\s*[\]}])/g, '$1')

  return text
}

const parseClaudeAskUserJson = (raw: string): unknown => {
  try {
    return JSON.parse(raw)
  } catch {
    // fall through to the normalised attempt
  }
  try {
    return JSON.parse(normaliseAskUserJsonText(raw))
  } catch {
    return null
  }
}

const parseClaudeAskUserXmlBlock = (
  messageId: string | undefined,
  text: string | undefined,
): Extract<StreamActivity, { kind: 'ask-user' }> | null => {
  if (!messageId || !text) {
    return null
  }

  // 提问可能嵌在正文内，也可能中途截断；先找边界再处理空白，避免共享空白反复回溯。
  const block = claudeQuestionBlocks(text).next().value
  if (!block || block.bodyEnd === undefined) return null

  try {
    const parsed = parseClaudeAskUserJson(text.slice(block.body, block.bodyEnd).trim()) as unknown

    if (parsed === null) {
      return null
    }

    if (!isRecord(parsed) || !Array.isArray(parsed.options)) {
      return null
    }

    const question = readString(parsed, 'question')?.trim()

    if (!question) {
      return null
    }

    const options = parsed.options
      .map((entry) => {
        if (!isRecord(entry)) {
          return null
        }
        const label = readString(entry, 'label')?.trim()
        if (!label) {
          return null
        }
        return {
          label,
          description: readString(entry, 'description')?.trim() ?? '',
        }
      })
      .filter(
        (
          entry,
        ): entry is Extract<StreamActivity, { kind: 'ask-user' }>['options'][number] =>
          entry !== null,
      )

    if (options.length === 0) {
      return null
    }

    return {
      itemId: messageId,
      kind: 'ask-user',
      status: 'completed',
      header: readString(parsed, 'header')?.trim() ?? '',
      question,
      multiSelect: parsed.multiSelect === true,
      options,
    }
  } catch {
    return null
  }
}

export const createClaudeStructuredOutputParser = (
  language: AppLanguage,
  options: { planMode?: boolean } = {},
) => {
  let lastCommand: { itemId: string; command: string } | null = null

  const settleLastCommand = (): Extract<StreamActivity, { kind: 'command' }> | null => {
    if (!lastCommand) {
      return null
    }

    const completedCommand = {
      itemId: lastCommand.itemId,
      kind: 'command' as const,
      status: 'completed' as const,
      command: lastCommand.command,
      output: '',
      exitCode: null,
    }

    lastCommand = null
    return completedCommand
  }
  let lastWrittenFile: string | null = null
  // Extended thinking arrives as partial-message stream events: a `thinking`
  // content block opens at index 0 (before the text answer), streams
  // `thinking_delta` chunks, then closes with `content_block_stop`. We
  // accumulate per block index and emit one completed `reasoning` activity on
  // close — the same shape Codex produces, so it renders through the identical
  // reasoning card. Empty thinking blocks (omitted display) emit nothing.
  let currentMessageId: string | null = null
  const thinkingBlocks = new Map<number, string>()
  // 已经推给渲染端的长度，按 block index 记。用它做**增量节流**：每个
  // thinking_delta 都发一条 activity 会把渲染主线程压垮（pitfall #187/#189 是
  // 同一族代价），所以只在累积文本比上次推送多出 thinkingStreamChunkChars 时
  // 才推一次。这里刻意用"字符增量"而不是时间窗：parser 是纯同步的，字符阈值
  // 可被测试确定性地钉住。
  const thinkingEmittedLength = new Map<number, number>()
  const resolveThinkingItemId = (index: number) =>
    `${currentMessageId ?? 'claude'}:thinking:${index}`

  const parseClaudeThinkingStreamEvent = (inner: unknown): ClaudeStructuredStreamEvent => {
    if (!isRecord(inner)) {
      return []
    }

    const innerType = readString(inner, 'type')

    if (innerType === 'message_start') {
      const message = isRecord(inner.message) ? inner.message : null
      const id = message ? readString(message, 'id') : undefined
      if (id) {
        currentMessageId = id
      }
      return []
    }

    if (innerType === 'content_block_start') {
      const block = isRecord(inner.content_block) ? inner.content_block : null
      if (block?.type === 'thinking' && typeof inner.index === 'number') {
        thinkingBlocks.set(inner.index, '')
      }
      return []
    }

    if (innerType === 'content_block_delta') {
      const delta = isRecord(inner.delta) ? inner.delta : null
      if (
        delta?.type === 'thinking_delta' &&
        typeof inner.index === 'number' &&
        thinkingBlocks.has(inner.index)
      ) {
        const chunk = typeof delta.thinking === 'string' ? delta.thinking : ''
        const nextText = (thinkingBlocks.get(inner.index) ?? '') + chunk
        thinkingBlocks.set(inner.index, nextText)

        const alreadyEmitted = thinkingEmittedLength.get(inner.index) ?? 0
        if (nextText.length - alreadyEmitted >= thinkingStreamChunkChars) {
          const text = nextText.trim()
          if (text) {
            thinkingEmittedLength.set(inner.index, nextText.length)
            // 发**累积全文**而不是这一小片：渲染层按 itemId 整条覆盖
            // （finalizeStructuredActivityMessage），推增量片段会让用户
            // 只看到思考的最后一段。
            return [
              {
                type: 'activity',
                itemId: resolveThinkingItemId(inner.index),
                kind: 'reasoning',
                status: 'in_progress',
                text,
              },
            ]
          }
        }
      }
      return []
    }

    if (innerType === 'content_block_stop') {
      const index = typeof inner.index === 'number' ? inner.index : null
      if (index === null || !thinkingBlocks.has(index)) {
        return []
      }

      const text = (thinkingBlocks.get(index) ?? '').trim()
      thinkingBlocks.delete(index)
      thinkingEmittedLength.delete(index)

      if (!text) {
        return []
      }

      return [
        {
          type: 'activity',
          itemId: resolveThinkingItemId(index),
          kind: 'reasoning',
          status: 'completed',
          text,
        },
      ]
    }

    return []
  }

  return (event: unknown): ClaudeStructuredStreamEvent => {
    if (!isRecord(event)) {
      return []
    }

    if (event.type === 'stream_event') {
      return parseClaudeThinkingStreamEvent(event.event)
    }

    if (event.type === 'assistant') {
      const message = isRecord(event.message) ? event.message : null
      const content = Array.isArray(message?.content) ? message.content : []
      const activities: ClaudeStructuredStreamEvent = []
      const messageId = readString(message ?? {}, 'id')

      for (const item of content) {
        if (isRecord(item) && item.type === 'text') {
          const askUser = parseClaudeAskUserXmlBlock(messageId, readString(item, 'text'))
          if (askUser) {
            activities.push({ type: 'activity', ...askUser })
          }
          continue
        }

        if (!isRecord(item) || item.type !== 'tool_use') {
          continue
        }

        const itemId = readString(item, 'id')
        const toolName = readString(item, 'name')
        const input = isRecord(item.input) ? item.input : {}

        if (!itemId || !toolName) {
          continue
        }

        if (isClaudeCommandTool(toolName)) {
          const command = readString(input, 'command') ?? ''
          const previousCommand = settleLastCommand()
          if (previousCommand) {
            activities.push({ type: 'activity', ...previousCommand })
          }
          lastCommand = { itemId, command }
          activities.push({
            type: 'activity',
            itemId,
            kind: 'command',
            status: 'in_progress',
            command,
            output: '',
            exitCode: null,
          })
          continue
        }

        if (isClaudeEditTool(toolName)) {
          const files = buildClaudeEditedFiles(toolName, input)

          if (files.length > 0) {
            lastWrittenFile = files[files.length - 1]!.path
            activities.push({
              type: 'activity',
              itemId,
              kind: 'edits',
              status: 'completed',
              files,
            })
            continue
          }
        }

        if (toolName === 'TodoWrite') {
          const items = parseClaudeTodoItems(input)

          if (items) {
            activities.push({
              type: 'activity',
              itemId,
              kind: 'todo',
              status: 'completed',
              items,
            })
            continue
          }
        }

        if (toolName === 'ExitPlanMode' && options.planMode === true) {
          const planFile = lastWrittenFile ?? undefined
          activities.push({
            type: 'activity',
            itemId,
            kind: 'ask-user',
            status: 'completed',
            question: language === 'en' ? 'Plan is ready for review' : '计划已准备好，请审阅',
            header: language === 'en' ? 'Plan approval' : '计划审批',
            multiSelect: false,
            options: [
              { label: language === 'en' ? 'Approve plan' : '批准计划', description: '' },
              { label: language === 'en' ? 'Reject plan' : '拒绝计划', description: '' },
            ],
            planFile,
            nativeTool: true,
            planApproval: true,
          })
          continue
        }

        if (toolName === 'AskUserQuestion') {
          const rawQuestions = Array.isArray(input.questions) ? input.questions : []
          const normalizedQuestions = rawQuestions
            .filter(isRecord)
            .map((raw) => {
              const question = typeof raw.question === 'string' ? raw.question.trim() : ''
              const options = Array.isArray(raw.options) ? raw.options : []
              const normalizedOptions = options
                .filter(isRecord)
                .map((opt) => ({
                  label: typeof opt.label === 'string' ? opt.label.trim() : '',
                  description: typeof opt.description === 'string' ? opt.description : '',
                }))
                .filter((opt) => opt.label)
              if (!question || normalizedOptions.length === 0) {
                return null
              }
              return {
                question,
                header: typeof raw.header === 'string' ? raw.header : '',
                multiSelect: raw.multiSelect === true,
                options: normalizedOptions,
              }
            })
            .filter(
              (
                entry,
              ): entry is {
                question: string
                header: string
                multiSelect: boolean
                options: { label: string; description: string }[]
              } => entry !== null,
            )

          if (normalizedQuestions.length > 0) {
            const first = normalizedQuestions[0]!
            activities.push({
              type: 'activity',
              itemId,
              kind: 'ask-user',
              status: 'completed',
              question: first.question,
              header: first.header,
              multiSelect: first.multiSelect,
              options: first.options,
              ...(normalizedQuestions.length > 1 ? { questions: normalizedQuestions } : {}),
              // The headless CLI auto-answers this native tool call, so the
              // renderer must stop the stream until the user really answers.
              nativeTool: true,
            })
            continue
          }
        }

        activities.push({
          type: 'activity',
          itemId,
          kind: 'tool',
          status: 'completed',
          toolName,
          summary: summarizeClaudeToolUse(language, toolName, input),
          toolInput: extractToolInput(toolName, input),
        })
      }

      return activities
    }

    if (event.type === 'user') {
      const message = isRecord(event.message) ? event.message : null
      const content = typeof message?.content === 'string' ? message.content : ''
      if (!lastCommand) {
        return []
      }

      // 症状 — 命令卡永远显示"成功"、退出码徽标永不出现、并行 Bash 输出互相顶掉。
      // 根因 — tool_result 住在 user 事件 content **数组**里，上面那行
      //   `typeof content === 'string'` 直接判假，于是 is_error / tool_use_id
      //   从上线起一次都没被读过（2026-08-16 实测原文见 claude-tool-result.ts）。
      // 为什么不顺手把 lastCommand 单槽也重构掉 — 那要改动 settle 的四个调用点，
      //   风险远大于收益；这里先用 tool_use_id 做**精确配对**，配不上时原样退回
      //   旧的标签解析，行为不变。
      const pendingItemId = lastCommand.itemId
      const matchedResult = parseClaudeToolResults(message).find(
        (result) => result.toolUseId === pendingItemId,
      )

      const completedCommand = settleLastCommand()
      if (!completedCommand) {
        return []
      }

      return [
        {
          type: 'activity' as const,
          ...completedCommand,
          ...(matchedResult
            ? {
                status: matchedResult.isError ? ('failed' as const) : ('completed' as const),
                output: matchedResult.text,
                exitCode: matchedResult.exitCode,
              }
            : { output: extractClaudeLocalCommandOutput(content) ?? '' }),
        },
      ]
    }

    if (event.type === 'result') {
      const completedCommand = settleLastCommand()
      return completedCommand ? [{ type: 'activity' as const, ...completedCommand }] : []
    }

    return []
  }
}

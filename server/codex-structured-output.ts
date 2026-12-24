import { basename } from 'node:path'
import type { StreamActivity, StreamAssistantMessage } from '../shared/schema.js'
import { finalizeStructuredEditedFile } from './structured-edits.js'

type CodexImageStreamEvent = {
  type: 'image'
  itemId: string
  /** Absolute path or file URL of an image that already exists on disk. */
  src?: string
  /** Raw base64 (or data URL) when the CLI did not save the image to a file. */
  dataBase64?: string
}

type CodexStructuredStreamEvent =
  | ({ type: 'activity' } & StreamActivity)
  | ({ type: 'assistant_message' } & StreamAssistantMessage)
  | CodexImageStreamEvent

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null

const readString = (record: Record<string, unknown>, key: string) =>
  typeof record[key] === 'string' ? record[key] : undefined

const readInteger = (record: Record<string, unknown>, key: string) =>
  typeof record[key] === 'number' && Number.isInteger(record[key]) ? record[key] : undefined

const readRecord = (record: Record<string, unknown>, key: string) =>
  isRecord(record[key]) ? (record[key] as Record<string, unknown>) : null

// 2026-12-17：截断的提问含 4000 个空格时旧版超过 8 秒。先定界再 trim，
// 不要让两侧的空白和正文匹配器共同回溯。Codex 要求整条消息就是提问。
const codexAskUserTagPattern = /^<ask-user-question>([\s\S]+)<\/ask-user-question>$/

const codexStructuredAgentMessagePrefixPattern = /^(?:<ask-user-question>|{)/

const readNullableExitCode = (record: Record<string, unknown>) => {
  if (record.exit_code === null || record.exitCode === null) {
    return null
  }

  return typeof record.exit_code === 'number' && Number.isInteger(record.exit_code)
    ? record.exit_code
    : typeof record.exitCode === 'number' && Number.isInteger(record.exitCode)
      ? record.exitCode
    : null
}

const normalizeCommandStatus = (
  value: unknown,
): Extract<StreamActivity, { kind: 'command' }>['status'] | null => {
  if (value === 'in_progress' || value === 'inProgress') {
    return 'in_progress'
  }

  if (value === 'completed') {
    return value
  }

  if (value === 'failed') {
    return value
  }

  if (value === 'declined') {
    return 'declined'
  }

  return null
}

const normalizeCodexItemType = (value: string) => {
  switch (value) {
    case 'commandExecution':
      return 'command_execution'
    case 'agentMessage':
      return 'agent_message'
    case 'fileChange':
      return 'file_change'
    case 'contextCompaction':
      return 'context_compaction'
    case 'collabAgentToolCall':
      return 'collab_agent_tool_call'
    case 'imageGeneration':
      return 'image_generation'
    case 'imageView':
      return 'image_view'
    default:
      return value
  }
}

const normalizeAgentTool = (value: unknown): Extract<StreamActivity, { kind: 'agents' }>['tool'] | null => {
  switch (value) {
    case 'spawnAgent':
    case 'spawn_agent':
      return 'spawnAgent'
    case 'sendInput':
    case 'send_input':
      return 'sendInput'
    case 'resumeAgent':
    case 'resume_agent':
      return 'resumeAgent'
    case 'followup_task':
    case 'followupTask':
      return 'followupTask'
    case 'send_message':
    case 'sendMessage':
      return 'sendMessage'
    case 'list_agents':
    case 'listAgents':
      return 'listAgents'
    case 'interrupt_agent':
    case 'interruptAgent':
      return 'interruptAgent'
    case 'wait_agent':
    case 'wait':
      return 'wait'
    case 'closeAgent':
    case 'close_agent':
      return 'closeAgent'
    default:
      return null
  }
}

const normalizeAgentCallStatus = (
  value: unknown,
): Extract<StreamActivity, { kind: 'agents' }>['callStatus'] | null => {
  switch (value) {
    case 'inProgress':
    case 'in_progress':
      return 'inProgress'
    case 'completed':
      return 'completed'
    case 'failed':
      return 'failed'
    default:
      return null
  }
}

const normalizeAgentStatus = (
  value: unknown,
): Extract<StreamActivity, { kind: 'agents' }>['agents'][number]['status'] => {
  switch (value) {
    case 'pendingInit':
    case 'pending_init':
      return 'pendingInit'
    case 'running':
      return 'running'
    case 'interrupted':
      return 'interrupted'
    case 'completed':
      return 'completed'
    case 'errored':
      return 'errored'
    case 'shutdown':
      return 'shutdown'
    case 'notFound':
    case 'not_found':
      return 'notFound'
    default:
      return 'pendingInit'
  }
}

const readAgentStatusMessage = (record: Record<string, unknown> | null) => {
  if (!record) {
    return null
  }

  const message = readString(record, 'message')

  if (message) {
    return message
  }

  const statusValue = record.status
  if (isRecord(statusValue)) {
    return (
      readString(statusValue, 'message') ??
      readString(statusValue, 'completed') ??
      readString(statusValue, 'errored') ??
      null
    )
  }

  return null
}

const parseCodexAgentMetadataEntry = (value: unknown) => {
  if (!isRecord(value)) {
    return null
  }

  const threadId =
    readString(value, 'threadId') ??
    readString(value, 'thread_id') ??
    readString(value, 'id')

  if (!threadId) {
    return null
  }

  return {
    threadId,
    nickname:
      readString(value, 'agentNickname') ??
      readString(value, 'agent_nickname') ??
      readString(value, 'nickname'),
    role:
      readString(value, 'agentRole') ??
      readString(value, 'agent_role') ??
      readString(value, 'agentType') ??
      readString(value, 'agent_type') ??
      readString(value, 'role'),
    status: value.status,
    message: readAgentStatusMessage(value),
  }
}

const readAgentState = (
  record: Record<string, unknown>,
  threadId: string,
  metadata?: ReturnType<typeof parseCodexAgentMetadataEntry>,
) => {
  const agentsStates = readRecord(record, 'agentsStates') ?? readRecord(record, 'agents_states')
  const state = agentsStates && isRecord(agentsStates[threadId])
    ? agentsStates[threadId] as Record<string, unknown>
    : null
  const statusSource = state ?? metadata ?? null

  return {
    status: normalizeAgentStatus(statusSource?.status),
    message: readAgentStatusMessage(statusSource),
  }
}

const parseCodexCollabAgentActivity = (
  item: Record<string, unknown>,
): Extract<StreamActivity, { kind: 'agents' }> | null => {
  const itemId = readString(item, 'id')
  const tool = normalizeAgentTool(item.tool)
  const callStatus = normalizeAgentCallStatus(item.status)

  if (!itemId || !tool || !callStatus) {
    return null
  }

  const receiverThreadIds = Array.isArray(item.receiverThreadIds)
    ? item.receiverThreadIds
    : Array.isArray(item.receiver_thread_ids)
      ? item.receiver_thread_ids
      : []
  const metadataEntries = [
    ...(Array.isArray(item.receiverAgents) ? item.receiverAgents : []),
    ...(Array.isArray(item.receiver_agents) ? item.receiver_agents : []),
    ...(Array.isArray(item.agentStatuses) ? item.agentStatuses : []),
    ...(Array.isArray(item.agent_statuses) ? item.agent_statuses : []),
  ]
    .map(parseCodexAgentMetadataEntry)
    .filter((entry): entry is NonNullable<ReturnType<typeof parseCodexAgentMetadataEntry>> => entry !== null)
  const metadataByThreadId = new Map(metadataEntries.map((entry) => [entry.threadId, entry]))
  const agentsStates = readRecord(item, 'agentsStates') ?? readRecord(item, 'agents_states')
  const normalizedReceiverThreadIds = receiverThreadIds
    .filter((entry): entry is string => typeof entry === 'string' && entry.trim().length > 0)
    .map((entry) => entry.trim())
  const threadIds = [
    ...new Set([
      ...normalizedReceiverThreadIds,
      ...metadataEntries.map((entry) => entry.threadId),
      ...(agentsStates ? Object.keys(agentsStates) : []),
    ]),
  ]

  return {
    itemId,
    kind: 'agents',
    status: 'completed',
    tool,
    callStatus,
    prompt: readString(item, 'prompt') ?? null,
    model: readString(item, 'model') ?? null,
    reasoningEffort: readString(item, 'reasoningEffort') ?? readString(item, 'reasoning_effort') ?? null,
    agents: threadIds.map((threadId) => {
      const metadata = metadataByThreadId.get(threadId)
      const state = readAgentState(item, threadId, metadata)
      return {
        threadId,
        ...(metadata?.nickname ? { nickname: metadata.nickname } : {}),
        ...(metadata?.role ? { role: metadata.role } : {}),
        status: state.status,
        message: state.message,
      }
    }),
  }
}

const normalizeCodexPatchKind = (value: unknown) => {
  if (typeof value === 'string') {
    return value
  }

  if (!isRecord(value)) {
    return undefined
  }

  const kindType = readString(value, 'type')
  if (!kindType) {
    return undefined
  }

  switch (kindType) {
    case 'add':
      return 'added'
    case 'delete':
      return 'deleted'
    case 'update':
      return 'modified'
    default:
      return undefined
  }
}

const readCodexChangeOriginalPath = (record: Record<string, unknown>) => {
  const patchKind = readRecord(record, 'kind')

  if (patchKind) {
    return readString(patchKind, 'move_path') ?? readString(patchKind, 'movePath')
  }

  return readString(record, 'original_path') ?? readString(record, 'old_path')
}

const parseCodexEditedFiles = (
  item: Record<string, unknown>,
): Extract<StreamActivity, { kind: 'edits' }>['files'] => {
  const rawFiles = Array.isArray(item.files)
    ? item.files
    : Array.isArray(item.edited_files)
      ? item.edited_files
      : Array.isArray(item.changes)
        ? item.changes
      : Array.isArray(item.diffs)
        ? item.diffs
        : [item]

  return rawFiles
    .map((entry) => {
      if (!isRecord(entry)) {
        return null
      }

      return finalizeStructuredEditedFile({
        path:
          readString(entry, 'path') ??
          readString(entry, 'file_path') ??
          readString(entry, 'new_path'),
        originalPath: readCodexChangeOriginalPath(entry),
        kind:
          normalizeCodexPatchKind(entry.kind) ??
          readString(entry, 'kind') ??
          readString(entry, 'change_type'),
        addedLines: readInteger(entry, 'addedLines') ?? readInteger(entry, 'added_lines'),
        removedLines: readInteger(entry, 'removedLines') ?? readInteger(entry, 'removed_lines'),
        patch:
          readString(entry, 'patch') ??
          readString(entry, 'diff') ??
          readString(entry, 'unified_diff'),
      })
    })
    .filter((entry): entry is Extract<StreamActivity, { kind: 'edits' }>['files'][number] => entry !== null)
}

const parseCodexAskUserActivity = (
  itemId: string,
  content: string,
): Extract<StreamActivity, { kind: 'ask-user' }> | null => {
  const match = content.trim().match(codexAskUserTagPattern)

  if (!match) {
    return null
  }

  try {
    const parsed = JSON.parse(match[1]!.trim()) as unknown

    if (!isRecord(parsed)) {
      return null
    }

    const parseQuestion = (value: unknown) => {
      if (!isRecord(value) || !Array.isArray(value.options)) {
        return null
      }

      const question = readString(value, 'question')?.trim()
      if (!question) {
        return null
      }

      const options = value.options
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
          ): entry is Extract<StreamActivity, { kind: 'ask-user' }>['options'][number] => entry !== null,
        )

      if (options.length === 0) {
        return null
      }

      return {
        header: readString(value, 'header')?.trim() ?? '',
        question,
        multiSelect: value.multiSelect === true,
        options,
      }
    }

    const questions = (Array.isArray(parsed.questions) ? parsed.questions : [parsed])
      .map(parseQuestion)
      .filter((question): question is NonNullable<ReturnType<typeof parseQuestion>> => question !== null)

    const first = questions[0]
    if (!first) {
      return null
    }

    return {
      itemId,
      kind: 'ask-user',
      status: 'completed',
      header: first.header,
      question: first.question,
      multiSelect: first.multiSelect,
      options: first.options,
      ...(questions.length > 1 ? { questions } : {}),
    }
  } catch {
    return null
  }
}

// 症状：Codex 卡上同一道选择题以普通文本气泡刷出 4 遍，用户无处作答，模型每回合重问。
// 根因：Codex CLI 0.153.x 新增 `request_user_input_async` 工具（CLI 自带提示词主动推荐
//   它），调用后 CLI 立刻回 {"accepted":true}、不结束回合，再把问题预渲染成一条
//   agentMessage（delivery: "async"，questions: [{title, options: string[]}]）。2026-09-20
//   实测 rollout：IDE 只读 item.text，把它当普通回复，选择卡从未出现。
// 为什么不能只改提示词：CLI 系统提示词会持续推荐该工具，模型偶尔仍会调用；
//   按 questions 字段生成问题卡；只有 delivery=async 走不打断的答复通道。
//   题目 schema 只有 title/options（rollout 里带 `question` 字段的调用被 CLI 以
//   "unknown field `question`" 拒绝），所以 question 直接复用 title。
const parseCodexAsyncUserInputActivity = (
  itemId: string,
  item: Record<string, unknown>,
): Extract<StreamActivity, { kind: 'ask-user' }> | null => {
  if (!Array.isArray(item.questions) || item.questions.length === 0) {
    return null
  }

  const questions = item.questions
    .map((entry) => {
      if (!isRecord(entry) || !Array.isArray(entry.options)) {
        return null
      }

      const title = readString(entry, 'title')?.trim()
      if (!title) {
        return null
      }

      const options = entry.options
        .map((option) => {
          const label = typeof option === 'string' ? option.trim() : readString(option as Record<string, unknown>, 'label')?.trim()
          return label ? { label, description: '' } : null
        })
        .filter(
          (option): option is Extract<StreamActivity, { kind: 'ask-user' }>['options'][number] => option !== null,
        )

      if (options.length === 0) {
        return null
      }

      return { header: title, question: title, multiSelect: false, options }
    })
    .filter((question): question is NonNullable<typeof question> => question !== null)

  const first = questions[0]
  if (!first) {
    return null
  }

  return {
    itemId,
    kind: 'ask-user',
    status: 'completed',
    ...(item.delivery === 'async' ? { asyncDelivery: true as const } : {}),
    header: first.header,
    question: first.question,
    multiSelect: false,
    options: first.options,
    ...(questions.length > 1 ? { questions } : {}),
  }
}

const getCodexAskUserSignature = (activity: Extract<StreamActivity, { kind: 'ask-user' }>) =>
  JSON.stringify(
    (activity.questions ?? [activity]).map((question) => [
      question.header,
      question.question,
      question.options.map((option) => option.label),
    ]),
  )

// 同一回合里模型会把 request_user_input_async 连调两次（2026-09-20 rollout：两条
// function_call 相隔 66ms、题面逐字相同），CLI 忠实吐出两条 agentMessage。按题面
// 签名去重；任何非 ask-user 事件都复位，所以模型之后真的再问一次不会被吞。
export const createCodexAskUserActivityDeduper = () => {
  let lastSignature: string | null = null

  return {
    shouldEmit(activity: Extract<StreamActivity, { kind: 'ask-user' }>) {
      const signature = getCodexAskUserSignature(activity)
      if (lastSignature === signature) {
        return false
      }
      lastSignature = signature
      return true
    },
    reset() {
      lastSignature = null
    },
  }
}

const readCodexCommentaryEntryText = (entry: unknown) => {
  if (typeof entry === 'string') {
    return entry.trim()
  }

  if (!isRecord(entry)) {
    return null
  }

  return readString(entry, 'text')?.trim() ?? readString(entry, 'content')?.trim() ?? null
}

const parseCodexCommentaryActivity = (
  itemId: string,
  content: string,
): Extract<StreamActivity, { kind: 'reasoning' }> | null => {
  const trimmed = content.trim()

  if (!trimmed.startsWith('{') || !trimmed.endsWith('}')) {
    return null
  }

  try {
    const parsed = JSON.parse(trimmed) as unknown

    if (!isRecord(parsed)) {
      return null
    }

    const commentary = Array.isArray(parsed.commentary) ? parsed.commentary : null
    if (!commentary || commentary.length === 0) {
      return null
    }

    const text = commentary
      .map((entry) => readCodexCommentaryEntryText(entry))
      .filter((entry): entry is string => Boolean(entry))
      .join('\n\n')
      .trim()

    if (!text) {
      return null
    }

    return {
      itemId,
      kind: 'reasoning',
      status: 'completed',
      text,
    }
  } catch {
    return null
  }
}

export const looksLikeCodexStructuredAgentMessage = (content: string) =>
  codexStructuredAgentMessagePrefixPattern.test(content.trimStart())

export const parseCodexAgentMessageContent = (
  itemId: string,
  content: string,
): CodexStructuredStreamEvent[] => {
  const askUserActivity = parseCodexAskUserActivity(itemId, content)

  if (askUserActivity) {
    return [
      {
        type: 'activity',
        ...askUserActivity,
      },
    ]
  }

  const commentaryActivity = parseCodexCommentaryActivity(itemId, content)

  if (commentaryActivity) {
    return [
      {
        type: 'activity',
        ...commentaryActivity,
      },
    ]
  }

  return [
    {
      type: 'assistant_message',
      itemId,
      content,
    },
  ]
}

const getCodexEventType = (event: Record<string, unknown>) => {
  const type = readString(event, 'type')
  if (type) {
    return type
  }

  const method = readString(event, 'method')
  if (method === 'item/started') {
    return 'item.started'
  }
  if (method === 'item/completed') {
    return 'item.completed'
  }

  return null
}

const getCodexEventParams = (event: Record<string, unknown>) =>
  readRecord(event, 'params') ?? event

const getCodexEventItem = (event: Record<string, unknown>) => {
  const directItem = readRecord(event, 'item')
  if (directItem) {
    return directItem
  }

  const params = readRecord(event, 'params')
  if (!params) {
    return null
  }

  return readRecord(params, 'item')
}

const readCodexReasoningText = (item: Record<string, unknown>) => {
  const text = readString(item, 'text')
  if (text) {
    return text
  }

  const summary = Array.isArray(item.summary)
    ? item.summary.filter((entry): entry is string => typeof entry === 'string')
    : []
  if (summary.length > 0) {
    return summary.join('\n')
  }

  const content = Array.isArray(item.content)
    ? item.content.filter((entry): entry is string => typeof entry === 'string')
    : []
  if (content.length > 0) {
    return content.join('\n')
  }

  return null
}

export const parseCodexResponseEvent = (event: unknown): CodexStructuredStreamEvent[] => {
  if (!isRecord(event)) {
    return []
  }

  const eventType = getCodexEventType(event)

  if (eventType !== 'item.started' && eventType !== 'item.completed') {
    if (readString(event, 'method') === 'thread/compacted') {
      const params = getCodexEventParams(event)
      const itemId = readString(params, 'turnId')

      if (!itemId) {
        return []
      }

      return [
        {
          type: 'activity',
          itemId,
          kind: 'compaction',
          status: 'completed',
          trigger: 'auto',
        },
      ]
    }

    return []
  }

  const item = getCodexEventItem(event)

  if (!item) {
    return []
  }

  const itemId = readString(item, 'id')
  const itemType = readString(item, 'type')

  if (!itemId || !itemType) {
    return []
  }

  const normalizedItemType = normalizeCodexItemType(itemType)

  if (normalizedItemType === 'command_execution') {
    const status = normalizeCommandStatus(item.status)

    if (!status) {
      return []
    }

    return [
      {
        type: 'activity',
        itemId,
        kind: 'command',
        status,
        command: readString(item, 'command') ?? '',
        output: readString(item, 'aggregated_output') ?? readString(item, 'aggregatedOutput') ?? '',
        exitCode: readNullableExitCode(item),
      },
    ]
  }

  if (
    eventType === 'item.completed' &&
    (normalizedItemType === 'edited_files' ||
      normalizedItemType === 'diff' ||
      normalizedItemType === 'file_change')
  ) {
    const files = parseCodexEditedFiles(item)

    if (files.length === 0) {
      return []
    }

    return [
      {
        type: 'activity',
        itemId,
        kind: 'edits',
        status: 'completed',
        files,
      },
    ]
  }

  if (eventType === 'item.completed' && normalizedItemType === 'reasoning') {
    const text = readCodexReasoningText(item)

    if (!text) {
      return []
    }

    return [
      {
        type: 'activity',
        itemId,
        kind: 'reasoning',
        status: 'completed',
        text,
      },
    ]
  }

  if (eventType === 'item.completed' && normalizedItemType === 'context_compaction') {
    return [
      {
        type: 'activity',
        itemId,
        kind: 'compaction',
        status: 'completed',
        trigger: 'auto',
      },
    ]
  }

  if (normalizedItemType === 'collab_agent_tool_call') {
    const activity = parseCodexCollabAgentActivity(item)

    if (!activity) {
      return []
    }

    return [
      {
        type: 'activity',
        ...activity,
      },
    ]
  }

  if (eventType === 'item.completed' && (normalizedItemType === 'image_generation' || normalizedItemType === 'image_view')) {
    const status = readString(item, 'status')?.trim().toLowerCase()
    if (status && status !== 'completed') {
      return []
    }

    // 2026-12-24：一次截图检查复用同一路径 33 次。按路径去重仍会误发第一张，
    // 且会吞掉同名的新版本。查看走可展开的文件读取记录，只有生成结果自动贴图。
    if (normalizedItemType === 'image_view') {
      const path = readString(item, 'path')?.trim()
      if (!path) return []
      return [{
        type: 'activity',
        itemId,
        kind: 'tool',
        status: 'completed',
        toolName: 'Read',
        summary: basename(path) || path,
        toolInput: { file_path: path },
      }]
    }

    const savedPath = readString(item, 'savedPath')?.trim()
    if (savedPath) {
      return [{ type: 'image', itemId, src: savedPath }]
    }

    const result = readString(item, 'result')?.trim()
    if (!result) {
      return []
    }

    const dataBase64 = result.replace(/^data:[^,]*;base64,/i, '').trim()
    return dataBase64 ? [{ type: 'image', itemId, dataBase64 }] : []
  }

  if (eventType === 'item.completed' && normalizedItemType === 'agent_message') {
    const asyncUserInput = parseCodexAsyncUserInputActivity(itemId, item)
    if (asyncUserInput) {
      return [{ type: 'activity', ...asyncUserInput }]
    }

    const content = readString(item, 'text')

    if (!content) {
      return []
    }

    return parseCodexAgentMessageContent(itemId, content)
  }

  return []
}

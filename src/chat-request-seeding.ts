import { getChatMessageAttachments } from '../shared/chat-attachments.ts'
import {
  buildSeededPromptBody,
  getLatestTurnAttachmentLine,
  getSeededPromptCopy,
} from '../shared/chat-request-seeding-copy'
import type {
  AppLanguage,
  CardStatus,
  ChatCard,
  ChatMessage,
  ChatRequest,
  ImageAttachment,
  Provider,
} from '../shared/schema.ts'
import { supportsArchiveRecall } from './archive-recall'
import { readRouteSessionSyncCursor, sessionModelKey, sliceMessagesAfterRouteSync, type RouteSessionSyncCursor } from './route-session-sync'
import { getCompactMessageWindow, isHiddenCompactBoundaryMessage } from './components/chat-card-compaction'
import {
  parseStructuredAskUserMessage,
  parseStructuredCommandMessage,
  parseStructuredEditsMessage,
  parseStructuredReasoningMessage,
  parseStructuredTodoMessage,
  parseStructuredToolMessage,
  readStructuredData,
} from './components/chat-card-parsing'
import { resolveStreamRecoveryCheckpointTurn, shouldResetStreamRecoveryAttemptsForText } from './stream-recovery'

const MIN_SEEDED_PROMPT_CHARS = 6_000
// 症状：Codex 长会话切到 Claude 后模型说「更早的 138 条消息被省略、中间上下文又被截断」，
//   看不到前面的改动与已通过的验证。2026-10-08 用户截图。
// 根因：model-transfer 只保护了有文字的消息，工具/命令/改动条目仍与 fallback 共用 6000 字符预算，
//   长会话里几百条全部整条丢成一个计数器，模型无从得知做过什么。
// 否决的替代：无脑把预算调到无限——转录无界；改成放宽预算 + 放不下的条目降级成一行摘要而非整条丢弃。
const MODEL_TRANSFER_SEEDED_PROMPT_CHARS = 60_000
const MAX_REPLAY_DIGEST_CHARS = 200
// 摘要行单独记账：预算被完整条目吃光后，摘要仍能给出「做过什么」的时间线，但总量封顶。
const MAX_REPLAY_DIGEST_TOTAL_CHARS = 24_000
const MAX_STRUCTURED_REPLAY_ENTRY_CHARS = 1_100
const MIN_REPLAY_ENTRY_CHARS = 260

export type ChatReplayMode = 'fallback' | 'model-transfer'

const indentBlock = (value: string, prefix = '  ') =>
  value
    .split('\n')
    .map((line) => `${prefix}${line}`)
    .join('\n')

const formatAttachmentSummary = (attachment: ImageAttachment) =>
  `${attachment.fileName} (${attachment.mimeType}, ${attachment.sizeBytes} bytes)`

const pushLabeledValue = (sections: string[], label: string, value: string) => {
  const trimmed = value.trim()
  if (!trimmed) {
    return
  }

  if (trimmed.includes('\n')) {
    sections.push(`${label}:\n${indentBlock(trimmed)}`)
    return
  }

  sections.push(`${label}: ${trimmed}`)
}

const pushLabeledList = (sections: string[], label: string, items: string[]) => {
  if (items.length === 0) {
    return
  }

  sections.push(`${label}:\n${items.map((item) => `  - ${item}`).join('\n')}`)
}

const getReplaySpeakerLabel = (language: AppLanguage, role: ChatMessage['role']) => {
  if (role === 'assistant') {
    return language === 'en' ? 'Assistant' : '助手'
  }

  return language === 'en' ? 'User' : '用户'
}

const getAttachmentLine = (
  language: AppLanguage,
  attachments: ImageAttachment[],
  prefix: 'transcript' | 'latest-turn',
) => {
  if (attachments.length === 0) {
    return ''
  }

  const names = attachments.map((attachment) => attachment.fileName).join(', ')
  const count = attachments.length
  if (attachments.some(file => file.mimeType === 'audio/wav')) {
    return language === 'en' ? `Media: ${names}` : `媒体附件：${names}`
  }

  if (prefix === 'latest-turn') {
    // 文案住在 shared：用量统计要在服务端认出这一行（docs/specs/claude-usage-ledger FR-5）。
    return getLatestTurnAttachmentLine(language, count, names)
  }

  if (language === 'en') {
    return `Attached image${count === 1 ? '' : 's'}: ${names}`
  }

  return `附图：${names}`
}

const truncateWithNotice = (
  value: string,
  maxChars: number,
  noticeBuilder: (omittedChars: number) => string,
) => {
  if (value.length <= maxChars) {
    return value
  }

  const safeMax = Math.max(maxChars, MIN_REPLAY_ENTRY_CHARS)
  const initialNotice = noticeBuilder(value.length)
  const initialBudget = Math.max(48, safeMax - initialNotice.length - 2)
  const initialHead = Math.max(28, Math.ceil(initialBudget * 0.62))
  const initialTail = Math.max(18, initialBudget - initialHead)
  const omittedChars = Math.max(value.length - initialHead - initialTail, 0)
  const notice = noticeBuilder(omittedChars)
  const contentBudget = Math.max(48, safeMax - notice.length - 2)
  const head = Math.max(28, Math.ceil(contentBudget * 0.62))
  const tail = Math.max(18, contentBudget - head)

  return `${value.slice(0, head)}\n${notice}\n${value.slice(value.length - tail)}`
}

const formatStructuredSections = (message: ChatMessage) => {
  const command = parseStructuredCommandMessage(message)
  if (command) {
    const sections: string[] = []
    pushLabeledValue(sections, 'Command', command.command)
    pushLabeledValue(sections, 'Exit code', command.exitCode === null ? 'null' : String(command.exitCode))
    pushLabeledValue(sections, 'Output', command.output)
    return sections
  }

  const tool = parseStructuredToolMessage(message)
  if (tool) {
    const sections: string[] = []
    pushLabeledValue(sections, 'Tool', tool.toolName)
    pushLabeledValue(sections, 'Summary', tool.summary)
    pushLabeledList(
      sections,
      'Tool input',
      Object.entries(tool.toolInput ?? {}).map(([key, value]) => `${key}: ${value}`),
    )
    return sections
  }

  const reasoning = parseStructuredReasoningMessage(message)
  if (reasoning) {
    const sections: string[] = []
    pushLabeledValue(sections, 'Reasoning', reasoning.text)
    return sections
  }

  const todo = parseStructuredTodoMessage(message)
  if (todo) {
    const sections: string[] = []
    pushLabeledList(
      sections,
      'Todo',
      todo.items.map((item) =>
        [
          `[${item.status}]`,
          item.content,
          item.priority ? `(priority: ${item.priority})` : '',
          item.activeForm ? `(active: ${item.activeForm})` : '',
        ]
          .filter(Boolean)
          .join(' '),
      ),
    )
    return sections
  }

  const edits = parseStructuredEditsMessage(message)
  if (edits) {
    const sections: string[] = []
    pushLabeledList(
      sections,
      'Edits',
      edits.files.map((file) => {
        const header = `${file.path} [${file.kind}] +${file.addedLines} -${file.removedLines}`
        const patch = file.patch.trim()
        return patch ? `${header}\n${indentBlock(`Patch:\n${indentBlock(patch)}`, '  ')}` : header
      }),
    )
    return sections
  }

  const askUser = parseStructuredAskUserMessage(message)
  if (askUser) {
    const sections: string[] = []
    askUser.questions.forEach((q, idx) => {
      const label = askUser.questions.length > 1 ? `Ask user [${idx + 1}/${askUser.questions.length}]` : 'Ask user'
      pushLabeledValue(sections, label, q.question)
      if (q.header.trim()) {
        pushLabeledValue(sections, 'Header', q.header)
      }
      pushLabeledValue(sections, 'Multi-select', q.multiSelect ? 'true' : 'false')
      pushLabeledList(
        sections,
        'Options',
        q.options.map((option) =>
          option.description.trim()
            ? `${option.label} - ${option.description}`
            : option.label,
        ),
      )
    })
    return sections
  }

  const rawStructuredData = message.meta?.structuredData?.trim()
  if (rawStructuredData) {
    const raw = readStructuredData(message)
    if (raw) {
      return [`Structured ${message.meta?.kind ?? 'activity'} data:\n${indentBlock(JSON.stringify(raw, null, 2))}`]
    }

    return [`Structured ${message.meta?.kind ?? 'activity'} data:\n${indentBlock(rawStructuredData)}`]
  }

  return []
}

// 只有 assistant 侧的 `API Error:` / Reconnecting 是 CLI 回显；用户自己粘贴报错求助是真实需求
const hasMeaningfulReplayText = (message: Pick<ChatMessage, 'role'>, content: string) =>
  message.role === 'assistant'
    ? shouldResetStreamRecoveryAttemptsForText(content)
    : content.trim().length > 0

const isReplayableMessage = (message: ChatMessage) => {
  if (message.role !== 'user' && message.role !== 'assistant') {
    return false
  }

  if (isHiddenCompactBoundaryMessage(message)) {
    return false
  }

  if (message.meta?.kind === 'log') {
    return false
  }

  return (
    hasMeaningfulReplayText(message, message.content) ||
    getChatMessageAttachments(message).length > 0 ||
    formatStructuredSections(message).length > 0
  )
}

// 带着历史另开新会话时，从哪条消息开始回放。
//
// 症状（2026-11-12 独立审查；pitfall #226 记过的缺口）：Claude 卡压缩过之后——自动压缩默认开着，
//   用户往往不知道压过——换 provider、硬打断后会话被清、或恢复流时清了会话，新会话只拿到压缩
//   之后的那几条，最初的需求和之前定下的事全没了。
// 根因：这里先按压缩边界把更早的消息整段丢掉，然后才轮到字数预算挑。CLI 的压缩摘要留在旧会话里，
//   带不到新会话；边界之前的原文只有 Codex 能靠归档回查再翻出来。
// 所以只有带归档回查的 provider 才按边界截断，其它的把整段对话交给字数预算——和没压缩过的会话
//   一样：开场需求必留，其余从新到旧挑。
// 否决的替代：给 Claude 也接归档回查——服务端只有 Codex 那条 `-c mcp_servers…` 通路，Claude 得
//   另做一套；只放过自动压缩的边界——手动 /compact 之后丢得一模一样；文字不截、图片照截——
//   回放里会出现提到了却没带上的图。
const getSeedingWindow = ({
  messages,
  provider,
  status,
}: {
  messages: ChatMessage[]
  provider?: Provider
  status?: CardStatus
}) => {
  if (!provider || !supportsArchiveRecall(provider)) {
    return messages
  }

  return getCompactMessageWindow(messages, provider, status ?? 'idle', {
    allowPerformanceWindowing: false,
  }).visibleMessages
}

type ReplayEntry = {
  text: string
  protected: boolean
  digest?: string
}

const clipDigest = (value: string) => {
  const oneLine = value.replace(/\s+/g, ' ').trim()
  return oneLine.length > MAX_REPLAY_DIGEST_CHARS
    ? `${oneLine.slice(0, MAX_REPLAY_DIGEST_CHARS - 1)}…`
    : oneLine
}

const buildReplayDigest = (message: ChatMessage): string | undefined => {
  const command = parseStructuredCommandMessage(message)
  if (command) {
    return clipDigest(`- Ran: ${command.command} (exit ${command.exitCode === null ? 'null' : command.exitCode})`)
  }
  const tool = parseStructuredToolMessage(message)
  if (tool) {
    return clipDigest(`- Tool ${tool.toolName}: ${tool.summary ?? ''}`)
  }
  const edits = parseStructuredEditsMessage(message)
  if (edits) {
    return clipDigest(`- Edited: ${edits.files.map((file) => file.path).join(', ')}`)
  }
  return undefined
}

const formatReplayMessage = (
  language: AppLanguage,
  message: ChatMessage,
  mode: ChatReplayMode,
  forceProtected = false,
): ReplayEntry | null => {
  if (!isReplayableMessage(message)) {
    return null
  }

  const copy = getSeededPromptCopy(language)
  const sections: string[] = []
  const messageAttachments = getChatMessageAttachments(message)
  if (messageAttachments.length > 0) {
    pushLabeledList(
      sections,
      copy.attachedImagesLabel,
      messageAttachments.map((attachment) => formatAttachmentSummary(attachment)),
    )
  } else {
    const attachmentLine = getAttachmentLine(language, messageAttachments, 'transcript')
    if (attachmentLine) {
      sections.push(attachmentLine)
    }
  }

  const structuredSections = formatStructuredSections(message).map((section) =>
    truncateWithNotice(
      section,
      MAX_STRUCTURED_REPLAY_ENTRY_CHARS,
      copy.truncatedBlock,
    ),
  )
  sections.push(...structuredSections)

  const content = message.content.trim()
  const includesMeaningfulContent = hasMeaningfulReplayText(message, content)
  if (includesMeaningfulContent) {
    sections.push(sections.length === 0 ? content : `Content:\n${indentBlock(content)}`)
  }

  const text = `${getReplaySpeakerLabel(language, message.role)}:\n${sections.join('\n')}`

  return {
    text,
    digest: buildReplayDigest(message),
    protected:
      (forceProtected && includesMeaningfulContent) ||
      (mode === 'model-transfer' && includesMeaningfulContent) ||
      (message.role === 'user' && content.length > MAX_STRUCTURED_REPLAY_ENTRY_CHARS),
  }
}

const buildBoundedTranscript = (
  language: AppLanguage,
  entries: ReplayEntry[],
  transcriptBudget: number,
) => {
  if (entries.length === 0 || transcriptBudget <= 0) {
    return ''
  }

  const copy = getSeededPromptCopy(language)
  const selected: ReplayEntry[] = []
  let usedChars = 0
  let omittedCount = 0
  let digestChars = 0

  const joinSelected = () => selected.map((entry) => entry.text).join('\n\n')
  const firstDisposableSelectedIndex = () => selected.findIndex((entry) => !entry.protected)

  for (let index = entries.length - 1; index >= 0; index -= 1) {
    const entry = entries[index]!
    const separatorLength = selected.length > 0 ? 2 : 0
    const remainingBudget = transcriptBudget - usedChars - separatorLength

    if (entry.protected) {
      selected.unshift(entry)
      usedChars += entry.text.length + separatorLength
      continue
    }

    // 放不下的工具/命令/改动条目降级成一行摘要，保留「做过什么」的线索。
    const digestText = entry.digest
    if (remainingBudget <= 0 || (entry.text.length > remainingBudget && selected.length > 0)) {
      if (
        digestText !== undefined &&
        digestChars + digestText.length + 2 <= MAX_REPLAY_DIGEST_TOTAL_CHARS
      ) {
        selected.unshift({ text: digestText, protected: false })
        digestChars += digestText.length + 2
      } else {
        omittedCount += 1
      }
      continue
    }

    if (entry.text.length <= remainingBudget) {
      selected.unshift(entry)
      usedChars += entry.text.length + separatorLength
      continue
    }

    // 症状：最新一条助手长回复独自超出预算时，转录只剩「更早 N 条被省略」，开场需求和这条回复都丢了。
    // 根因（2026-11-20 审查）：这里截断后直接 break，更早的 protected 条目没机会 unshift；截断又按满预算算，
    //   收尾循环加上省略提示后超限，把这条刚截断的回复也删掉。
    // 决策：截断上限先扣掉更早 protected 条目和省略提示的长度，再继续往旧走只收 protected；别改回 break。
    if (selected.length === 0) {
      const olderProtectedChars = entries
        .slice(0, index)
        .filter((older) => older.protected)
        .reduce((total, older) => total + older.text.length + 2, 0)
      const noticeReserve = copy.omittedTranscript(index).length + 2
      selected.unshift({
        text: truncateWithNotice(
          entry.text,
          Math.max(remainingBudget - olderProtectedChars - noticeReserve, MIN_REPLAY_ENTRY_CHARS),
          copy.truncatedBlock,
        ),
        protected: false,
      })
      usedChars += selected[0]!.text.length
      for (let olderIndex = index - 1; olderIndex >= 0; olderIndex -= 1) {
        const older = entries[olderIndex]!
        if (older.protected) {
          selected.unshift(older)
          usedChars += older.text.length + 2
        } else {
          omittedCount += 1
        }
      }
      break
    }

    omittedCount += 1
  }

  if (selected.length === 0) {
    return ''
  }

  let transcript = joinSelected()
  while (omittedCount > 0) {
    const notice = copy.omittedTranscript(omittedCount)
    const candidate = `${notice}\n\n${transcript}`
    // 症状：摘要总量一旦超过 MAX_REPLAY_DIGEST_TOTAL_CHARS（命令较长的 200+ 条会话），
    //   下面的收尾循环会从最旧的条目起把摘要行整批删光，只剩「N 条被省略」。
    // 根因（2026-10-09 发布审计实测）：摘要行不计入 usedChars，判超限时却按 transcriptBudget 比。
    // 决策：摘要有自己的额度（digestChars），判定上限要把它加回来。
    if (candidate.length <= transcriptBudget + digestChars) {
      return candidate
    }

    const disposableIndex = firstDisposableSelectedIndex()
    if (disposableIndex !== -1) {
      selected.splice(disposableIndex, 1)
      omittedCount += 1
      transcript = joinSelected()
      continue
    }

    if (selected.some((entry) => entry.protected)) {
      return candidate
    }

    selected[0] = {
      text: truncateWithNotice(
        selected[0]!.text,
        Math.max(transcriptBudget - notice.length - 2, MIN_REPLAY_ENTRY_CHARS),
        copy.truncatedBlock,
      ),
      protected: false,
    }
    transcript = joinSelected()
    return `${notice}\n\n${transcript}`
  }

  return transcript
}

const formatLatestTurn = (language: AppLanguage, prompt: string, attachments: ImageAttachment[]) =>
  [prompt.trim(), getAttachmentLine(language, attachments, 'latest-turn')].filter(Boolean).join('\n')

export const collectSeededChatAttachments = ({
  messages,
  attachments,
  provider,
  status,
}: {
  messages: ChatMessage[]
  attachments: ImageAttachment[]
  provider?: Provider
  status?: CardStatus
}) => {
  const seen = new Set<string>()
  const merged: ImageAttachment[] = []

  const push = (attachment: ImageAttachment) => {
    if (seen.has(attachment.id)) {
      return
    }

    seen.add(attachment.id)
    merged.push(attachment)
  }

  for (const message of getSeedingWindow({ messages, provider, status })) {
    for (const attachment of getChatMessageAttachments(message)) {
      // Only the current turn opts into audio. Replaying old WAVs breaks model switches.
      if (attachment.mimeType !== 'audio/wav') push(attachment)
    }
  }

  for (const attachment of attachments) {
    push(attachment)
  }

  return merged
}

export const lightChatHistory = (messages: ChatMessage[]) => {
  const history: NonNullable<ChatRequest['localHistory']> = []
  const first = messages.findIndex(message => message.role === 'user' && isReplayableMessage(message) && !!message.content.trim())
  const opening = first < 0 ? '' : messages[first]!.content
  const reserved = Math.min(8192, opening.length)
  let remaining = 262144 - reserved
  let i = messages.length - 1
  for (; i >= 0 && remaining > 8 && history.length < 199; i--) {
    const message = messages[i]!
    if (message.meta?.kind === 'reasoning' || !isReplayableMessage(message)) continue
    if (i === first) remaining += reserved
    const half = Math.floor((remaining - 3) / 2)
    const content = message.content.length <= remaining ? message.content
      : message.content.slice(0, half) + '\n…\n' + message.content.slice(-half)
    if (!content.trim()) continue
    history.push({ role: message.role === 'user' ? 'user' : 'assistant', content })
    remaining -= content.length
  }
  if (first >= 0 && i >= first) history.push({ role: 'user', content: opening.slice(0, reserved) })
  return history.reverse()
}

export const hasSeededChatTranscript = ({
  sessionId,
  messages,
}: {
  sessionId?: string
  messages: ChatMessage[]
}) => !sessionId && messages.some(isReplayableMessage)

export const buildSeededChatPrompt = ({
  language,
  prompt,
  attachments,
  messages,
  provider,
  status,
  mode = 'fallback',
}: {
  language: AppLanguage
  prompt: string
  attachments: ImageAttachment[]
  messages: ChatMessage[]
  provider?: Provider
  status?: CardStatus
  mode?: ChatReplayMode
}) => {
  const replayWindow = getSeedingWindow({ messages, provider, status })
  // 预算从最新一条往前挑，开头那句需求最短也最容易被挤掉；没有它模型只剩
  // "请继续"，会自己去工作目录里猜任务（2026-09-03 实证捡了别的会话的活）。
  const openingRequestIndex = replayWindow.findIndex(
    (message) => message.role === 'user' && isReplayableMessage(message),
  )
  const transcriptEntries = replayWindow
    .map((message, index) =>
      formatReplayMessage(language, message, mode, index === openingRequestIndex),
    )
    .filter((entry): entry is ReplayEntry => entry !== null && entry.text.length > 0)

  if (transcriptEntries.length === 0) {
    return prompt
  }

  const latestTurn = formatLatestTurn(language, prompt, attachments)
  const emptyTranscriptPrompt = buildSeededPromptBody(language, '', latestTurn)
  const protectedTranscriptChars = transcriptEntries
    .filter((entry) => entry.protected)
    .reduce((total, entry) => total + entry.text.length + 2, 0)
  const transcriptBudget = Math.max(
    (mode === 'model-transfer' ? MODEL_TRANSFER_SEEDED_PROMPT_CHARS : MIN_SEEDED_PROMPT_CHARS) -
      emptyTranscriptPrompt.length,
    protectedTranscriptChars,
    0,
  )
  const transcript = buildBoundedTranscript(language, transcriptEntries, transcriptBudget)

  return buildSeededPromptBody(language, transcript, latestTurn)
}

// 发请求前要不要探测「卡上挂的原生会话号在 CLI 那边真的有文件」。
// 流式期间（本回合还在输出）一律不探：那正是会话号已经认领、文件还没落盘的窗口，
// 探测必然扫不到，只会把一条仍然存活的会话号清掉（Gemini init 后 1-3 秒尤其明显）。
export const shouldProbeNativeSessionExists = ({
  provider,
  resumeSessionId,
  messageCount,
  streaming,
}: {
  provider?: Provider
  resumeSessionId: string | undefined
  messageCount: number
  streaming: boolean
}): boolean => (provider !== 'codex' || Boolean(resumeSessionId?.startsWith('pi-'))) &&
  Boolean(resumeSessionId?.trim()) && messageCount > 0 && !streaming

// 换模型之后、新会话的第一次重放用哪一档预算。
//
// 症状：长会话换模型后，模型像没看过开场需求，要求用户重述任务（Codex→Claude、
//   Claude↔Codex 两个方向都出现过）。
// 根因（2026-07-28）：`contextTransfer` 标记换模型后的首次无会话回合，但档位判断曾写死
//   `provider === 'codex'`，切进 Claude 的方向落回 6000 字符预算，从新到旧填，最早的需求
//   整条被挤掉。另有一段恢复/续传路径（清会话重放）手写 buildSeededChatPrompt 却没传
//   mode，同一份损失在那里第二次出现（2026-11-18 审查）。
// 所以档位判断住在 seeding 模块里，并由 buildSeededChatPromptForCard 统一推导；
// App 的调用点不再自己拼 mode，新加的恢复路径也不会再漏。
export const resolveChatReplayMode = (
  card: Pick<ChatCard, 'provider' | 'contextTransfer'>,
  resumeSessionId: string | undefined,
): ChatReplayMode =>
  card.contextTransfer && !resumeSessionId ? 'model-transfer' : 'fallback'

// 重放请求的唯一入口：档位跟着卡走，调用方只负责给出「这次有没有能续的原生会话」。
export const buildSeededChatPromptForCard = ({
  card,
  resumeSessionId,
  language,
  prompt,
  attachments,
}: {
  card: Pick<ChatCard, 'provider' | 'status' | 'messages' | 'contextTransfer'>
  resumeSessionId: string | undefined
  language: AppLanguage
  prompt: string
  attachments: ImageAttachment[]
}) =>
  buildSeededChatPrompt({
    language,
    prompt,
    attachments,
    messages: card.messages,
    provider: card.provider,
    status: card.status,
    mode: resolveChatReplayMode(card, resumeSessionId),
  })

const buildRouteCatchUpPromptBody = (language: AppLanguage, transcript: string, latestTurn: string) =>
  buildSeededPromptBody(language, transcript, latestTurn, true)

export const buildRouteCatchUpPrompt = ({
  language,
  prompt,
  attachments,
  messages,
}: {
  language: AppLanguage
  prompt: string
  attachments: ImageAttachment[]
  messages: ChatMessage[]
}) => {
  const openingRequestIndex = messages.findIndex(
    (message) => message.role === 'user' && isReplayableMessage(message),
  )
  const transcriptEntries = messages
    .map((message, index) =>
      formatReplayMessage(language, message, 'model-transfer', index === openingRequestIndex),
    )
    .filter((entry): entry is ReplayEntry => entry !== null && entry.text.length > 0)

  if (transcriptEntries.length === 0) {
    return prompt
  }

  const latestTurn = formatLatestTurn(language, prompt, attachments)
  const emptyTranscriptPrompt = buildRouteCatchUpPromptBody(language, '', latestTurn)
  const protectedTranscriptChars = transcriptEntries
    .filter((entry) => entry.protected)
    .reduce((total, entry) => total + entry.text.length + 2, 0)
  const transcriptBudget = Math.max(
    MODEL_TRANSFER_SEEDED_PROMPT_CHARS - emptyTranscriptPrompt.length,
    protectedTranscriptChars,
    0,
  )
  const transcript = buildBoundedTranscript(language, transcriptEntries, transcriptBudget)

  return buildRouteCatchUpPromptBody(language, transcript, latestTurn)
}

export const collectRouteCatchUpAttachments = ({
  messages,
  attachments,
}: {
  messages: ChatMessage[]
  attachments: ImageAttachment[]
}) => {
  const seen = new Set<string>()
  const merged: ImageAttachment[] = []

  const push = (attachment: ImageAttachment) => {
    if (seen.has(attachment.id)) {
      return
    }
    seen.add(attachment.id)
    merged.push(attachment)
  }

  for (const message of messages) {
    for (const attachment of getChatMessageAttachments(message)) {
      // Only the current turn opts into audio. Replaying old WAVs breaks model switches.
      if (attachment.mimeType !== 'audio/wav') push(attachment)
    }
  }

  for (const attachment of attachments) {
    push(attachment)
  }

  return merged
}

/**
 * 统一决定本次发给 CLI 的 prompt 与附件：
 * 1. 没有可续原生会话且卡上已有对话 → 全量 seeded 重放；
 * 2. 有可续原生会话，但卡刚从别的接口切回来且期间有新对话 → 保留原 sessionId 命中前缀缓存，
 *    只把期间新增轮次作为增量上下文附在当前用户消息前（`/compact` 等控制命令跳过）；
 * 3. 其余情况原样透传。
 */
export const resolveChatRequestPayloadForCard = ({
  card,
  model,
  resumeSessionId,
  language,
  prompt,
  attachments,
  skipCatchUp = false,
  lostNativeSession = false,
}: {
  model?: string
  card: Pick<ChatCard, 'provider' | 'status' | 'messages' | 'contextTransfer' | 'providerSessions'>
  resumeSessionId: string | undefined
  language: AppLanguage
  prompt: string
  attachments: ImageAttachment[]
  skipCatchUp?: boolean
  // 卡上的原生会话已经确定没了（探测到文件不存在）：这不是普通的「新会话」，而是要把
  // 整段历史补回来，所以按换模型那一档的大预算重放，而不是 fallback 的 6000 字符。
  lostNativeSession?: boolean
}): {
  prompt: string
  attachments: ImageAttachment[]
  seedsTranscript: boolean
  usedRouteCatchUp: boolean
  modelTransfer?: ChatRequest['modelTransfer']
} => {
  const task = card.provider === 'codex' && model === 'gpt-6.3-astra'
    ? /^\/persistent\s+([\s\S]+)$/i.exec(prompt.trim())?.[1] : undefined
  const wrap = (text: string) => task ? `/persistent ${text}` : text
  const handoff = (messages: ChatMessage[], after?: RouteSessionSyncCursor): ChatRequest['modelTransfer'] => {
    const source = card.contextTransfer
    if (!source || skipCatchUp) return
    const prior = after && resumeSessionId ? card.messages.findLast(message =>
      message.meta?.contextUsageProvider === card.provider &&
      message.meta?.contextUsageSessionId === resumeSessionId)?.meta : undefined
    const used = Number(prior?.contextUsageUsed)
    const size = Number(prior?.contextUsageSize)
    const otherSources = (['claude', 'codex', 'gemini'] as const).flatMap(sourceProvider => {
      const sourceAccountId = card.providerSessions[sourceProvider + '#account']
      const sourceSessionId = card.providerSessions[sourceProvider]
      const sourceModel = card.providerSessions[sessionModelKey(sourceProvider)]
      return sourceSessionId && sourceModel && sourceSessionId !== source.sourceSessionId
        ? [{ sourceProvider, sourceSessionId, sourceModel, ...(sourceAccountId ? { sourceAccountId } : {}) }] : []
    })
    return {
      source,
      ...(otherSources.length ? { otherSources } : {}),
      ...(after ? { after } : {}),
      ...(Number.isFinite(used) && used >= 0 && Number.isFinite(size) && size > 0 ? { priorUsage: { used, size } } : {}),
      latestTurn: formatLatestTurn(language, task ?? prompt, attachments),
      messages: messages.filter(message => message.meta?.kind !== 'reasoning' && isReplayableMessage(message)),
    }
  }
  if (hasSeededChatTranscript({ sessionId: resumeSessionId, messages: card.messages })) {
    const transfer = card.contextTransfer ? handoff(getSeedingWindow(card)) : undefined
    return {
      ...(transfer ? { modelTransfer: transfer } : {}),
      prompt: wrap(buildSeededChatPrompt({
        language,
        prompt: task ?? prompt,
        attachments,
        messages: transfer?.messages ?? card.messages,
        provider: card.provider,
        status: card.status,
        mode: lostNativeSession ? 'model-transfer' : resolveChatReplayMode(card, resumeSessionId),
      })),
      attachments: collectSeededChatAttachments({
        messages: card.messages,
        attachments,
        provider: card.provider,
        status: card.status,
      }),
      seedsTranscript: true,
      usedRouteCatchUp: false,
    }
  }

  if (resumeSessionId && !skipCatchUp) {
    const syncCursor = readRouteSessionSyncCursor(card.providerSessions, card.provider)
    if (syncCursor) {
      const deltaMessages = sliceMessagesAfterRouteSync(card.messages, syncCursor)
      if (deltaMessages.some(isReplayableMessage)) {
        const transfer = handoff(deltaMessages, syncCursor)
        return {
          ...(transfer ? { modelTransfer: transfer } : {}),
          prompt: wrap(buildRouteCatchUpPrompt({
            language,
            prompt: task ?? prompt,
            attachments,
            messages: transfer?.messages ?? deltaMessages,
          })),
          attachments: collectRouteCatchUpAttachments({
            messages: deltaMessages,
            attachments,
          }),
          seedsTranscript: false,
          usedRouteCatchUp: true,
        }
      }
    }
  }

  return {
    prompt,
    attachments,
    seedsTranscript: false,
    usedRouteCatchUp: false,
  }
}

// thread/resume 失败发生在提交输入之前。追问已经有气泡，只当作本次输入发一次；
// 空继续没有新气泡，不能把上一轮已处理的指令猜成新的追问。
export const resolveMissingSessionReplay = (
  card: Pick<ChatCard, 'provider' | 'model' | 'status' | 'messages' | 'streamId' | 'contextTransfer' | 'providerSessions'>,
  language: AppLanguage,
) => {
  const messages = getSeedingWindow(card)
  if (!messages.some(message => message.role === 'user' && isReplayableMessage(message))) return null
  const turn = resolveStreamRecoveryCheckpointTurn({ messages, streamId: card.streamId })
  const turnIndex = turn ? messages.lastIndexOf(turn.message) : -1
  const current = turn && !messages.slice(turnIndex + 1).some(isReplayableMessage) ? turn : null
  return resolveChatRequestPayloadForCard({
    card: current ? { ...card, messages: messages.slice(0, turnIndex) } : card,
    model: card.model,
    language,
    prompt: current?.prompt ?? '',
    attachments: current?.attachments ?? [],
    resumeSessionId: undefined,
    lostNativeSession: true,
  })
}

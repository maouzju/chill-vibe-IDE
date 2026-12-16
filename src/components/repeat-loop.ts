import { MODEL_PICKER_HIDDEN_TOOL_MODELS } from '../../shared/models'
import { stripAgentPendingMarkers } from '../../shared/agent-pending-marker'
import { parseConfidentCloseMarker, stripConfidentCloseMarkers } from '../../shared/confident-close-marker'
import { repeatLoopReplyLimit, repeatLoopResultLimit, type ChatCard, type RepeatLoopBatch } from '../../shared/schema'

export type RepeatLoopCompletionKind = 'terminal' | 'background-pending' | 'stopped'

export const getEarliestRepeatLoopPrompt = (
  messages: ChatCard['messages'],
): string | null => {
  const firstUserPrompt = messages.find(
    (message) => message.role === 'user' && message.content.trim().length > 0,
  )

  return firstUserPrompt?.content ?? null
}

// 持久标记优先：messageCount 读档后不随追加更新，单靠 messageCount > length 会在窗口涨过它之后失效。
const isRepeatLoopWindowTruncated = (card: Pick<ChatCard, 'messages' | 'messageCount' | 'messageWindowTrimmed'>) =>
  card.messageWindowTrimmed === true || (card.messageCount ?? 0) > card.messages.length

type RepeatLoopCompletionInput = {
  featureEnabled: boolean
  completionKind: RepeatLoopCompletionKind
  card: ChatCard
}

const isRoundBoundary = ({ completionKind, card }: RepeatLoopCompletionInput) =>
  completionKind === 'terminal' &&
  !MODEL_PICKER_HIDDEN_TOOL_MODELS.has(card.model) &&
  card.queuedSends.length === 0 &&
  (card.wakeTimerQueuedSends?.length ?? 0) === 0

export const isRepeatLoopRoundDue = (input: RepeatLoopCompletionInput) =>
  isRoundBoundary(input) &&
  input.featureEnabled &&
  input.card.repeatLoopActive === true &&
  input.card.repeatLoopRemaining !== 0

export const resolveRepeatLoopCompletion = (
  input: RepeatLoopCompletionInput,
): { prompt: string; remainingRepeats?: number } | null => {
  if (!isRepeatLoopRoundDue(input)) {
    return null
  }

  const { card } = input
  // 窗口被裁过：窗口里最早的 user 不是真正的首条（可能是后来补发的），交给归档路径。
  if (isRepeatLoopWindowTruncated(card)) {
    return null
  }
  const prompt = getEarliestRepeatLoopPrompt(card.messages)
  return prompt
    ? {
        prompt,
        ...(typeof card.repeatLoopRemaining === 'number'
          ? { remainingRepeats: card.repeatLoopRemaining }
          : {}),
      }
    : null
}

// 症状（2026-11-27 用户截图）：开着「循环重复」、剩 6 次的长会话跑完一轮，什么都没发生。
// 根因：卡里 343 条消息，读档预裁剪只留最后 300 条（state-store preTrimMaxCardMessages），
//   首条用户提示进了 compacted-card-history 归档；窗口里一条 user 都没有，循环静默跳过。
//   裁过之后用户再发的消息会被误当成「首条」——同一根因，同样走归档。
// 被否决：把首条提示另存一份到卡上——已经被裁掉的旧卡救不回来；归档本来就是完整前缀，按需去取。
//   窗口里没有 user 但 messageCount 没记上裁剪（回合内消息又涨过它）也去归档试一次，取不到就结束。
export const needsArchivedRepeatLoopPrompt = (input: RepeatLoopCompletionInput) =>
  isRepeatLoopRoundDue(input) &&
  (isRepeatLoopWindowTruncated(input.card) || getEarliestRepeatLoopPrompt(input.card.messages) === null)

export const planRepeatLoopRound = (input: RepeatLoopCompletionInput, archive?: ChatCard['messages'] | null) => {
  const { card } = input
  const next = resolveRepeatLoopCompletion(input)
  if (next) return { kind: 'repeat' as const, prompt: next.prompt }
  if (needsArchivedRepeatLoopPrompt(input)) {
    if (archive === undefined) return { kind: 'archive' as const }
    // 裁剪后的窗口可能只剩追问，不能在归档缺失时拿它代替原任务。
    const prompt = archive && getEarliestRepeatLoopPrompt(archive)
    return prompt ? { kind: 'repeat' as const, prompt } : { kind: 'finish' as const }
  }
  if (!isRoundBoundary(input)) return null
  // 取消勾选或次数到 0 只阻止下一轮；本轮仍要进汇总。普通追问不能改写已结算的批次。
  return card.repeatLoopBatch && !card.repeatLoopBatch.finished ? { kind: 'finish' as const } : null
}

export const getRepeatLoopReply = (messages: ChatCard['messages']) => {
  for (let index = messages.length - 1; index >= 0; index--) {
    const message = messages[index]!
    if (message.role === 'user') break
    if (message.role !== 'assistant' || message.meta?.kind || message.meta?.structuredData) continue
    const text = stripConfidentCloseMarkers(stripAgentPendingMarkers(message.content)).trim()
      || parseConfidentCloseMarker(message.content)?.summary
    if (text) return { reply: text, messageId: message.id }
  }
  return { reply: '' }
}

export const recordRepeatLoopRound = (card: ChatCard, archiveEntryId?: string): RepeatLoopBatch => {
  const batch = card.repeatLoopBatch?.finished ? undefined : card.repeatLoopBatch
  const result = getRepeatLoopReply(card.messages)
  const truncated = result.reply.length > repeatLoopReplyLimit
  return {
    historyKey: archiveEntryId ?? batch?.historyKey ?? card.id,
    finished: !archiveEntryId,
    completed: (batch?.completed ?? 0) + 1,
    results: [
      ...(batch?.results ?? []).slice(1 - repeatLoopResultLimit),
      {
        ...result,
        ...(truncated ? { reply: result.reply.slice(0, repeatLoopReplyLimit), truncated: true } : {}),
        ...(archiveEntryId ? { archiveEntryId } : {}),
      },
    ],
  }
}

export const groupRepeatLoopResults = (batch: RepeatLoopBatch) => {
  const groups: { first: number; last: number; result: RepeatLoopBatch['results'][number] }[] = []
  for (let index = batch.results.length - 1; index >= 0; index--) {
    const run = batch.completed - (batch.results.length - 1 - index)
    const result = batch.results[index]!
    const previous = groups.at(-1)
    // 相同开头不代表相同结论：截断的答复保留逐轮展开入口。
    if (previous && result.reply && !result.truncated && !previous.result.truncated && previous.result.reply === result.reply) {
      previous.first = run
    } else {
      groups.push({ first: run, last: run, result })
    }
  }
  return groups
}

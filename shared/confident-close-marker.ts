// 「自信关闭」约定。规格见 docs/specs/confident-close。
//
// 需求（2026-12-01 用户提）：简单、有把握的修复做完后还要逐个点开看一眼再关，多余；设置打开后
//   Agent 非常确定已解决时自己关会话。用户补充两条边界：写「已解决」不等于可以关（关闭是更高一档）；
//   只适用于不需要用户验收好坏、结果只有「解决 / 没解决」的需求。
// 被否决：从回复文本猜「够不够确定」（例如看到「已解决」就关）——Agent 的「已解决」经常高估；
//   这里只认 Agent 显式写下的独立标记，再叠一层 Chill Vibe 侧的硬条件（resolveConfidentClose）。

import { parseAgentPendingMarker } from './agent-pending-marker.js'
import { readAssistantMarkers } from './assistant-control-markers.js'
import type { AppLanguage, ChatCard } from './schema.js'

export const CONFIDENT_CLOSE_TAG = 'chill-vibe-confident-close'
const SUMMARY_MAX_LENGTH = 200

export type ConfidentCloseMarker = {
  summary: string
}

export const parseConfidentCloseMarker = (text: string | undefined | null): ConfidentCloseMarker | null => {
  if (!text || !text.includes(CONFIDENT_CLOSE_TAG)) {
    return null
  }

  const { last } = readAssistantMarkers(text, 'close')
  if (!last) {
    return null
  }

  return { summary: last.body.replace(/\s+/g, ' ').trim().slice(0, SUMMARY_MAX_LENGTH) }
}

export const stripConfidentCloseMarkers = (text: string) => {
  if (!text.includes('<chill-vibe-confident-close')) {
    return text
  }
  return readAssistantMarkers(text, 'close').visible
}

type ConfidentCloseCard = Pick<
  ChatCard,
  | 'status'
  | 'streamId'
  | 'backgroundWorkPending'
  | 'draft'
  | 'draftAttachments'
  | 'queuedSends'
  | 'wakeTimerQueuedSends'
  | 'autoUrgeActive'
  | 'repeatLoopActive'
  | 'pmTaskCardId'
  | 'pmOwnerCardId'
  | 'tabPinned'
  | 'remoteDispatched'
>

export type ConfidentCloseBlockReason =
  | 'disabled'
  | 'card-missing'
  | 'not-settled'
  | 'no-marker'
  | 'declared-pending'
  | 'user-input-pending'
  | 'awaited'
  | 'automation'
  | 'pinned'
  | 'remote-dispatched'

/**
 * Chill Vibe 侧的硬条件：Agent 的确信只是必要条件，任何一条不满足都不关。
 * 每一条挡的都是「关掉会让别的东西落空」：用户正在写的话、排着队的消息、等这张卡结果的会话。
 */
export const resolveConfidentClose = ({
  enabled,
  finalText,
  card,
  queuedSendCount,
  awaitedByOtherCards,
}: {
  enabled: boolean
  finalText: string
  card: ConfidentCloseCard | undefined
  /** 渲染进程内存里排队待发的消息数（不在卡片字段上）。 */
  queuedSendCount: number
  /** 有别的卡的计时唤醒正点名等这张卡。 */
  awaitedByOtherCards: boolean
}): { close: true; summary: string } | { close: false; reason: ConfidentCloseBlockReason } => {
  if (!enabled) {
    return { close: false, reason: 'disabled' }
  }
  if (!card) {
    return { close: false, reason: 'card-missing' }
  }
  if (card.status !== 'idle' || card.streamId !== undefined || card.backgroundWorkPending === true) {
    return { close: false, reason: 'not-settled' }
  }
  // 用户把它固定到标签栏是明确的「留着」意图，确认关闭不能替用户关掉。
  if (card.tabPinned === true) {
    return { close: false, reason: 'pinned' }
  }

  const marker = parseConfidentCloseMarker(finalText)
  if (!marker) {
    return { close: false, reason: 'no-marker' }
  }
  if (parseAgentPendingMarker(finalText)) {
    return { close: false, reason: 'declared-pending' }
  }
  if (
    card.draft.trim() !== '' ||
    card.draftAttachments.length > 0 ||
    queuedSendCount > 0 ||
    card.queuedSends.length > 0 ||
    (card.wakeTimerQueuedSends?.length ?? 0) > 0
  ) {
    return { close: false, reason: 'user-input-pending' }
  }
  if (awaitedByOtherCards) {
    return { close: false, reason: 'awaited' }
  }
  if (
    card.autoUrgeActive === true ||
    card.repeatLoopActive === true ||
    (card.pmTaskCardId ?? '') !== '' ||
    (card.pmOwnerCardId ?? '') !== ''
  ) {
    return { close: false, reason: 'automation' }
  }
  // 对方经派发链接开的会话：关闭要过确认框（pitfall #513），不替主机做这个决定。
  if (card.remoteDispatched === true) {
    return { close: false, reason: 'remote-dispatched' }
  }

  return { close: true, summary: marker.summary }
}

export const buildConfidentCloseInstruction = (language: AppLanguage) =>
  language === 'en'
    ? `Confident close (enabled) closes without user review; restorable from history. “Resolved” alone is NOT enough. Add one final line <${CONFIDENT_CLOSE_TAG}>one sentence for the close notice</${CONFIDENT_CLOSE_TAG}> ONLY for objective pass/fail tasks actually verified this turn, all requests complete, required commits made, nothing skipped, failed, deferred or worked around, no running work, questions, risks, caveats or user follow-up. Never for visuals, UI feel, copy, design, balance, plans, research, Q&A or any subjective review. If unsure, leave open.`
    : `自信关闭已开启。标记会直接关会话（可从历史恢复），用户不再查阅。「已解决」不等于可关。仅当结果客观、无需验收好坏，本轮实测通过，全部需求和必要提交已完成，无跳过、失败、绕过、遗留、后台任务、风险、保留意见或用户待办时，才在最终回复单独写一行 <${CONFIDENT_CLOSE_TAG}>一句话告知结果，显示于关闭通知</${CONFIDENT_CLOSE_TAG}>。视觉、界面手感、文案、设计、数值、方案、调研、问答一律不关。拿不准就不标。`

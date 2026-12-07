// 「自信关闭」约定。规格见 docs/specs/confident-close。
//
// 需求（2026-12-01 用户提）：简单、有把握的修复做完后还要逐个点开看一眼再关，多余；设置打开后
//   Agent 非常确定已解决时自己关会话。用户补充两条边界：写「已解决」不等于可以关（关闭是更高一档）；
//   只适用于不需要用户验收好坏、结果只有「解决 / 没解决」的需求。
// 被否决：从回复文本猜「够不够确定」（例如看到「已解决」就关）——Agent 的「已解决」经常高估；
//   这里只认 Agent 显式写下的独立标记，再叠一层 Chill Vibe 侧的硬条件（resolveConfidentClose）。

import { parseAgentPendingMarker } from './agent-pending-marker.js'
import type { AppLanguage, ChatCard } from './schema.js'

export const CONFIDENT_CLOSE_TAG = 'chill-vibe-confident-close'
const SUMMARY_MAX_LENGTH = 200

export type ConfidentCloseMarker = {
  summary: string
}

// 只认独占一行的闭合标记：行中间 / 行内代码里出现的是在「讲」约定，不是在「用」约定。
const ownLineMarkerPattern =
  /^[ \t]*<chill-vibe-confident-close\b[^>]*>([\s\S]*?)<\/chill-vibe-confident-close\s*>[ \t]*$/gim
// 流式中还没写完的标记：必须从最后一行行首开始。不能跨行吞、也不能吞行中间的提及（pitfall #509 同款教训）。
const unclosedTailPattern = /(^|\n)[ \t]*<chill-vibe-confident-close\b[^\n]*$/i
const fencedCodePattern = /```[\s\S]*?(?:```|$)/g

export const parseConfidentCloseMarker = (text: string | undefined | null): ConfidentCloseMarker | null => {
  if (!text || !text.includes(CONFIDENT_CLOSE_TAG)) {
    return null
  }

  const visible = text.replace(fencedCodePattern, '')
  let last: RegExpExecArray | null = null
  for (const match of visible.matchAll(ownLineMarkerPattern)) {
    last = match
  }
  if (!last) {
    return null
  }

  return { summary: (last[1] ?? '').replace(/\s+/g, ' ').trim().slice(0, SUMMARY_MAX_LENGTH) }
}

export const stripConfidentCloseMarkers = (text: string) => {
  if (!text.includes('<chill-vibe-confident-close')) {
    return text
  }
  return text
    .replace(ownLineMarkerPattern, '')
    .replace(unclosedTailPattern, '')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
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
    ? `Confident close: the user has turned on "confident close". When you finish a turn and are certain the request is fully resolved, add one marker on its own line in your final reply: <${CONFIDENT_CLOSE_TAG}>one sentence telling the user the result</${CONFIDENT_CLOSE_TAG}>. Chill Vibe then closes this session automatically, without the user reviewing it (it stays restorable from history, and the sentence is shown in the close notice). This is a much higher bar than saying "resolved" — writing "resolved" does not mean you may close. Write the marker only when ALL of these hold: (1) the request has an objective pass/fail outcome — it is either solved or not, such as a concrete bug fix or a deterministic small change — and needs no one to judge how good the result is; never for visuals, UI feel, copy, design, numbers/balance, plans, research, or answers to questions, which the user has to look at; (2) you verified it with real evidence in this turn — the reproducing case no longer fails, the tests pass, the thing actually ran — not "the code looks right"; (3) everything asked for is done, with nothing skipped, failed, worked around, or left for later, and anything the project expects to be committed is committed; (4) nothing needs the user's decision, confirmation, or follow-up, and you have no question, risk, or caveat they must read; (5) no background work is still running. If you have any doubt about any item, do not write the marker — leaving the session open costs the user one glance, closing a wrong one costs them the problem.`
    : `自信关闭：用户打开了「自信关闭」。当你结束本轮、并且确定需求已经彻底解决时，在最终回复里单独一行写一个标记：<${CONFIDENT_CLOSE_TAG}>一句话告诉用户结果</${CONFIDENT_CLOSE_TAG}>。Chill Vibe 会据此自动关闭这个会话，用户不再查阅（会话仍可从历史恢复，这句话会显示在关闭通知里）。这是比「已解决」高得多的门槛——写了「已解决」不等于可以关闭。必须同时满足以下全部条件才写：（1）需求的结果可以客观判定，只有「解决了 / 没解决」两种，例如明确的 bug 修复、确定性的小改动，不需要任何人验收好坏；视觉、界面手感、文案、设计、数值、方案、调研、问答这类要用户看了才知道好不好的，一律不写；（2）你在本轮用实际证据验证过——复现用例不再出错、测试通过、真的跑过——而不是「看代码应该没问题」；（3）用户要求的每一项都做完了，没有跳过、失败、绕过或留到以后的部分，项目要求提交的已经提交；（4）没有任何需要用户决定、确认或跟进的事，也没有必须让用户看到的疑问、风险或保留意见；（5）没有后台工作还在跑。任何一条拿不准就不要写——不关只是让用户多看一眼，关错了用户会以为问题已经没了。`

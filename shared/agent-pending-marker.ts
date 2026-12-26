// Agent 声明「会话未完成」约定。规格见 docs/specs/agent-declared-pending。
//
// 症状（2026-11-27 用户报）：agent 起了后台构建 / 等 CI / 等别的会话后先结束回复，Chill Vibe
//   当成整件事做完：响完成音、放行等它的计时唤醒、看板挪道、Auto-Urge 鞭策……链式误触发。
// 根因：原生边界只认 CLI 自己登记的后台任务（Claude Stop 钩子），agent 自己拉起的外部进程、
//   Codex / Gemini 全部没有信号。
// 被否决：从回复文本猜「还在等」——误判面太大；这里只认 agent 显式写下的标记，且必有上界（到点自查）。

import type { AppLanguage, CardStatus } from './schema.js'
import { readAssistantMarkers } from './assistant-control-markers.js'

export const AGENT_PENDING_TAG = 'chill-vibe-pending'
export const AGENT_PENDING_DEFAULT_MINUTES = 30
export const AGENT_PENDING_MIN_MINUTES = 1
export const AGENT_PENDING_MAX_MINUTES = 240
/** 连续自动自查的上限；超过就清标记，不再自动发。 */
export const AGENT_PENDING_MAX_CHECK_INS = 8

/**
 * 连续自查次数记在卡片上（`agentPendingCheckIns`），随存档走。
 * 2026-12-01 token 审计：原先只记在渲染进程内存里，重启应用就清零，上限形同虚设。
 */
export const resolveAgentPendingCheckIn = (
  previousCheckIns: number | undefined,
): { kind: 'check-in'; nextCount: number } | { kind: 'give-up' } => {
  const count = Number.isFinite(previousCheckIns) ? Math.max(0, Math.floor(previousCheckIns!)) : 0
  return count >= AGENT_PENDING_MAX_CHECK_INS ? { kind: 'give-up' } : { kind: 'check-in', nextCount: count + 1 }
}

export type AgentPendingMarker = {
  reason: string
  minutes: number
}

const minutesAttributePattern = /\bminutes\s*=\s*["']?([^"'\s>]*)/i

const clampMinutes = (raw: string | undefined) => {
  const value = Number.parseInt(raw ?? '', 10)
  if (!Number.isFinite(value)) {
    return AGENT_PENDING_DEFAULT_MINUTES
  }
  return Math.min(AGENT_PENDING_MAX_MINUTES, Math.max(AGENT_PENDING_MIN_MINUTES, value))
}

export const parseAgentPendingMarker = (text: string | undefined | null): AgentPendingMarker | null => {
  if (!text || !text.includes(AGENT_PENDING_TAG)) {
    return null
  }

  const { last } = readAssistantMarkers(text, 'pending')
  if (!last) {
    return null
  }

  const { attributes, body } = last
  const reason = body.replace(/\s+/g, ' ').trim().slice(0, 200)
  return {
    reason: reason || 'Background work',
    minutes: clampMinutes(minutesAttributePattern.exec(attributes)?.[1]),
  }
}

export const stripAgentPendingMarkers = (text: string) => {
  if (!text.includes('<chill-vibe-pending')) {
    return text
  }
  return readAssistantMarkers(text, 'pending').visible
}

type PendingCardShape = {
  status?: CardStatus
  backgroundWorkPending?: boolean
  agentPendingUntil?: string
}

export const isAgentDeclaredPending = (card: PendingCardShape) =>
  card.backgroundWorkPending === true &&
  typeof card.agentPendingUntil === 'string' &&
  card.agentPendingUntil.length > 0

export const planAgentPendingDeadlines = (
  cards: ReadonlyArray<PendingCardShape & { id: string }>,
  now: number,
) => {
  const due: string[] = []
  let nextAt: number | undefined

  for (const card of cards) {
    if (card.status === 'streaming' || !isAgentDeclaredPending(card)) {
      continue
    }
    const at = Date.parse(card.agentPendingUntil!)
    if (!Number.isFinite(at) || at <= now) {
      due.push(card.id)
      continue
    }
    nextAt = nextAt === undefined ? at : Math.min(nextAt, at)
  }

  return { due, nextAt }
}

export const buildAgentPendingInstruction = (language: AppLanguage) =>
  language === 'en'
    ? `Only if you end this turn with background work you started that still needs your check (build, test, server, CI, release or another session), end with exactly one line: <${AGENT_PENDING_TAG} minutes="N">what you await</${AGENT_PENDING_TAG}>. This pauses completion and dependents; check back in N minutes (1-240, default 30). On check-in verify progress; renew only if still pending, otherwise report normally. Never for user input or natively tracked Agents/Workflows.`
    : `仅当你发起的后台工作（构建、测试、服务、CI、发布或其他会话）仍需你回来检查时，回复末尾单独写一行：<${AGENT_PENDING_TAG} minutes="N">在等什么</${AGENT_PENDING_TAG}>。这会暂缓完成通知和后续任务，N 分钟后提醒自查（1-240，默认 30）。届时核实，未完再标，完成就正常汇报。等用户答复、决定或原生 Agent/Workflow 已跟踪时不标。`

export const buildAgentPendingCheckInPrompt = (reason: string, language: AppLanguage) =>
  language === 'en'
    ? `[Chill Vibe check-in] The background work you marked as unfinished is due: ${reason}. Check its progress now. If it is done, report the result normally without the marker; if it is still running, end your reply with a new <${AGENT_PENDING_TAG} minutes="N">…</${AGENT_PENDING_TAG}> marker.`
    : `【Chill Vibe 自查】你标记为未完成的后台工作到了查看时间：${reason}。现在检查进度：已完成就正常汇报结果、不要带标记；还在跑就在回复末尾重新带上 <${AGENT_PENDING_TAG} minutes="N">…</${AGENT_PENDING_TAG}> 标记。`

export const buildAgentPendingGiveUpNotice = (language: AppLanguage) =>
  language === 'en'
    ? `Chill Vibe stopped automatic check-ins after ${AGENT_PENDING_MAX_CHECK_INS} rounds and cleared the unfinished marker. Send a message if the background work still needs follow-up.`
    : `已连续自动自查 ${AGENT_PENDING_MAX_CHECK_INS} 次，后台仍未完成。Chill Vibe 已清除「未完成」标记、不再自动叫醒；如需继续跟进请手动发消息。`

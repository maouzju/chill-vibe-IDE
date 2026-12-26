import { readRouteSessionSyncCursor } from '../../shared/route-session-sync.js'
import type { AppLanguage, ChatCard, Provider } from '../../shared/schema.js'

export type PendingRouteSwitchMode = 'new-session' | 'resume-catchup'

type RouteSwitchCard = Pick<
  ChatCard,
  'provider' | 'sessionId' | 'sessionModel' | 'model' | 'providerSessions' | 'messages' | 'status'
>

const routeSessionStashPrefix = (provider: Provider) => `${provider}@route:`

// 切换接口后 `swapCardRouteSession` 会把旧接口的会话寄存到 `${provider}@route:<hash>`。
// 卡片还没在当前接口上跑出新会话（sessionId 为空）时，下一条消息会开新会话，值得提前提醒。
// 切回原接口且期间在别家聊过时，卡片带着 `@sync-after` 游标，下一次发送会增量补发到原会话。
export const detectPendingRouteSwitch = (card: RouteSwitchCard): PendingRouteSwitchMode | null => {
  if (card.status === 'streaming') {
    return null
  }
  const provider = card.provider
  const providerSessions = card.providerSessions ?? {}
  const sessionId = card.sessionId?.trim()
  if (!sessionId) {
    const hasStashedRoute = Object.keys(providerSessions).some((key) =>
      key.startsWith(routeSessionStashPrefix(provider)),
    )
    return hasStashedRoute && card.messages.length > 0 ? 'new-session' : null
  }
  if (!readRouteSessionSyncCursor(providerSessions, provider)) {
    return null
  }
  // 真正发送时由 getResumeSessionIdForModel 决定能否续传：会话模型缺失或与当前模型不一致都会开新会话，不能承诺接回原会话。
  const sessionModel = card.sessionModel?.trim()
  const requestedModel = card.model?.trim()
  if (!sessionModel || (requestedModel && requestedModel !== sessionModel)) {
    return null
  }
  return 'resume-catchup'
}

export const buildPendingRouteSwitchNotice = (
  mode: PendingRouteSwitchMode,
  profileLabel: string,
  language: AppLanguage,
  engine?: string,
): string => {
  if (engine) {
    const name = [engine, profileLabel.trim()].filter(Boolean).join(' · ')
    if (language === 'en') return mode === 'new-session'
      ? name + ': your next message starts a new session with chat history. Switch back to resume the original.'
      : name + ': your next message resumes the earlier session with updates since you left.'
    return name + (mode === 'new-session'
      ? '：下条消息会带上聊天记录开启新会话，切回可继续原会话。'
      : '：下条消息会接回原会话，并补上期间的新消息。')
  }
  const label = profileLabel.trim()
  if (language === 'en') {
    if (mode === 'new-session') {
      return label
        ? `Interface switched to "${label}". Your next message starts a new session on it; the previous session is kept and resumes if you switch back.`
        : 'Interface switched. Your next message starts a new session on the active interface; the previous session is kept and resumes if you switch back.'
    }
    return label
      ? `Interface switched back to "${label}". Your next message resumes the original session and adds the messages from the other interface.`
      : 'Interface switched back. Your next message resumes the original session and adds the messages from the other interface.'
  }
  if (mode === 'new-session') {
    return label
      ? `接口已切换为「${label}」，下一条消息会在新接口上开启新会话（原接口会话已保留，切回可恢复）。`
      : '接口已切换，下一条消息会在当前接口上开启新会话（原接口会话已保留，切回可恢复）。'
  }
  return label
    ? `接口已切回「${label}」，下一条消息会接回原会话并补上期间的新消息。`
    : '接口已切回，下一条消息会接回原会话并补上期间的新消息。'
}

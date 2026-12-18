import type { ChatMessage, Provider } from './schema.js'

/**
 * 离开原接口时卡片一条消息都没有（但已有 sessionId）的哨兵游标：
 * 切回原接口时，若期间新增了消息，则把新增的全部消息作为增量补发。
 */
export const ROUTE_SYNC_FROM_START = '__start__'

export const routeSessionSyncAfterKey = (provider: Provider) => `${provider}@sync-after`
export const routeSessionSyncAfterAtKey = (provider: Provider) => `${provider}@sync-after-at`
export const sessionModelKey = (key: string) => `${key}#model`

export interface RouteSessionSyncCursor {
  afterMessageId: string
  afterCreatedAt?: string
}

export const readRouteSessionSyncCursor = (
  providerSessions: Record<string, string> | undefined,
  provider: Provider,
): RouteSessionSyncCursor | null => {
  if (!providerSessions) {
    return null
  }
  const afterMessageId = providerSessions[routeSessionSyncAfterKey(provider)]?.trim()
  if (!afterMessageId) {
    return null
  }
  const afterCreatedAt = providerSessions[routeSessionSyncAfterAtKey(provider)]?.trim() || undefined
  return { afterMessageId, afterCreatedAt }
}

export const withoutRouteSessionSyncCursor = (
  providerSessions: Record<string, string>,
  provider: Provider,
): Record<string, string> => {
  const afterKey = routeSessionSyncAfterKey(provider)
  const afterAtKey = routeSessionSyncAfterAtKey(provider)
  if (!(afterKey in providerSessions) && !(afterAtKey in providerSessions)) {
    return providerSessions
  }
  const next = { ...providerSessions }
  delete next[afterKey]
  delete next[afterAtKey]
  return next
}

/**
 * 切出「原接口原生会话尚未见过」的新增消息。
 * - 若精确命中 `afterMessageId`，取其后的所有消息；
 * - 若因历史预裁剪导致 `afterMessageId` 已不在当前窗口，则退回到 `afterCreatedAt` 时间戳过滤；
 * - 若时间戳也无效，则保守返回整个窗口（宁可多给上下文，也不丢失中间轮次）。
 */
export const sliceMessagesAfterRouteSync = (
  messages: ChatMessage[],
  cursor: RouteSessionSyncCursor,
): ChatMessage[] => {
  if (messages.length === 0) {
    return []
  }
  if (cursor.afterMessageId === ROUTE_SYNC_FROM_START) {
    return messages
  }
  const index = messages.findIndex((message) => message.id === cursor.afterMessageId)
  if (index >= 0) {
    return messages.slice(index + 1)
  }
  if (cursor.afterCreatedAt) {
    const afterMs = Date.parse(cursor.afterCreatedAt)
    if (Number.isFinite(afterMs)) {
      return messages.filter((message) => {
        const messageMs = Date.parse(message.createdAt)
        return Number.isFinite(messageMs) && messageMs > afterMs
      })
    }
  }
  return messages
}

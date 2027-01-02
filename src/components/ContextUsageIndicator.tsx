import { memo, useCallback, useMemo, useSyncExternalStore } from 'react'

import type { AppLanguage, ChatMessage, Provider } from '../../shared/schema'
import {
  describeContextUsage,
  readPersistedContextUsage,
  readRecentCacheHitRate,
  supportsAutoCompact,
  supportsContextUsage,
} from './context-usage'
import { getContextUsageSnapshot, getPendingTurnWaste, subscribeContextUsage } from './context-usage-store'
import { HoverTooltip } from './HoverTooltip'
import { describeTurnWaste, summarizeConversationWaste } from './turn-waste'

export type ContextUsageIndicatorProps = {
  cardId: string
  messages: readonly ChatMessage[]
  provider: Provider
  /** 这张卡有回合在跑。 */
  streaming: boolean
  /** 这张卡还连着一个 CLI 会话。会话没了，记在对话里的旧数字就不再代表什么。 */
  sessionId?: string
  lightModel?: string
  language: AppLanguage
  autoCompactEnabled: boolean
  autoCompactThresholdPercent?: number
}

const ringRadius = 6
const ringCircumference = 2 * Math.PI * ringRadius

/**
 * 输入框旁的上下文占用：一个小圆环加百分比（docs/specs/context-usage-auto-compact）。
 *
 * 回合进行中订阅 context-usage-store 的实时值——只有这个小组件跟着重渲染，整张卡不动；
 * 回合之间读记在对话里的值。
 */
export const ContextUsageIndicator = memo(function ContextUsageIndicator({
  cardId,
  messages,
  provider,
  streaming,
  sessionId,
  lightModel,
  language,
  autoCompactEnabled,
  autoCompactThresholdPercent,
}: ContextUsageIndicatorProps) {
  const subscribe = useCallback(
    (listener: () => void) => subscribeContextUsage(cardId, listener),
    [cardId],
  )
  const getSnapshot = useCallback(() => getContextUsageSnapshot(cardId), [cardId])
  const live = useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
  // 额外消耗的待记账（docs/specs/token-waste-indicator）：回合进行中实时涨，出错等兜底重试时也还在。
  const getPendingWaste = useCallback(() => getPendingTurnWaste(cardId), [cardId])
  const pendingWaste = useSyncExternalStore(subscribe, getPendingWaste, getPendingWaste)
  const liveForTurn = streaming ? live : undefined
  const supported = supportsContextUsage(provider)

  const display = useMemo(() => {
    if (!supported || (!streaming && !sessionId && !lightModel) || (liveForTurn?.sessionId && liveForTurn.sessionId !== sessionId)) {
      return undefined
    }

    const snapshot = liveForTurn ?? readPersistedContextUsage(messages, provider, sessionId, lightModel)
    if (snapshot?.lightModel !== lightModel) return undefined
    return describeContextUsage({
      snapshot,
      language,
      autoCompactEnabled: !lightModel && autoCompactEnabled && supportsAutoCompact(provider),
      autoCompactThresholdPercent,
      cacheHit: readRecentCacheHitRate(messages, provider),
      waste: describeTurnWaste(summarizeConversationWaste(messages, pendingWaste), language),
    })
  }, [
    supported,
    streaming,
    sessionId,
    lightModel,
    liveForTurn,
    pendingWaste,
    messages,
    provider,
    language,
    autoCompactEnabled,
    autoCompactThresholdPercent,
  ])

  if (!display) {
    return null
  }

  return (
    <HoverTooltip
      content={display.tooltip}
      detail={display.comparison ? (
        <span className="composer-context-usage-comparison">{display.comparison}</span>
      ) : undefined}
    >
      <span
        className="composer-context-usage"
        data-level={display.level}
        role="img"
        aria-label={display.summary}
        tabIndex={0}
      >
        {display.percent === undefined ? null : (
          <svg className="composer-context-usage-ring" viewBox="0 0 16 16" aria-hidden="true">
            <circle className="composer-context-usage-track" cx="8" cy="8" r={ringRadius} />
            <circle
              className="composer-context-usage-fill"
              cx="8"
              cy="8"
              r={ringRadius}
              strokeDasharray={`${(display.percent / 100) * ringCircumference} ${ringCircumference}`}
              transform="rotate(-90 8 8)"
            />
          </svg>
        )}
        <span className="composer-context-usage-value">{display.valueLabel}</span>
        {display.hasWaste ? (
          // 「!」画成 SVG：8px 的圆里用字体画，1 倍缩放下糊成一团、也居不了中。
          <span className="composer-context-usage-waste" aria-hidden="true">
            <svg viewBox="0 0 8 8">
              <rect x="3.25" y="1.4" width="1.5" height="3.4" rx="0.5" />
              <rect x="3.25" y="5.4" width="1.5" height="1.4" rx="0.5" />
            </svg>
          </span>
        ) : null}
      </span>
    </HoverTooltip>
  )
})

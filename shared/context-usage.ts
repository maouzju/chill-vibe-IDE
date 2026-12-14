import type { ContextUsageReading, StreamContextUsageEvent } from './schema.js'

// 上下文占用事件的折叠（docs/specs/context-usage-auto-compact）。
//
// 服务端 backlog 只留一条 context_usage（长回合会报几百次，逐条留会把真正的消息挤出
// backlog），所以需要「把先后两条折成一条」且效果等同于依次应用。渲染端的 store 用同一套
// 语义：reset 先清掉旧占用，再应用这条事件自己带的 used / size。

export const contextUsageReading = (used?: number, size?: number): ContextUsageReading | undefined =>
  used !== undefined && Number.isFinite(used) && used >= 0
    ? { used, ...(size !== undefined && Number.isFinite(size) && size > 0 ? { size } : {}) }
    : undefined

export const contextUsageWholePercent = ({ used, size }: ContextUsageReading) =>
  size === undefined ? undefined : Math.min(100, Math.floor((used * 100) / size))

export const isContextUsageDrop = (before: ContextUsageReading, after: ContextUsageReading) => {
  if (before.size === undefined || after.size === undefined) {
    return after.used < before.used
  }

  return before.size === after.size && contextUsageWholePercent(after)! < contextUsageWholePercent(before)!
}

/**
 * 把 backlog 上已经折好的事件和刚直播的一条事件折成一条。
 *
 * - `next.reset`：压缩发生在 `previous` 之后，旧占用作废；窗口大小不受压缩影响，保留。
 * - 没带 `size` 的事件沿用之前的窗口（Claude 只有 result 才报窗口）。
 * - 额外消耗的三个累计值（docs/specs/token-waste-indicator）取后一条有的；压缩不清它们。
 */
export const mergeContextUsageEvents = (
  previous: StreamContextUsageEvent,
  next: StreamContextUsageEvent,
): StreamContextUsageEvent => {
  const reset = next.reset === true || previous.reset === true
  const used = next.used ?? (next.reset ? undefined : previous.used)
  const size = next.size ?? previous.size
  const retryCount = next.retryCount ?? previous.retryCount
  const cacheRewriteCount = next.cacheRewriteCount ?? previous.cacheRewriteCount
  const cacheRewriteTokens = next.cacheRewriteTokens ?? previous.cacheRewriteTokens
  const compaction = next.reset ? next.compaction : previous.compaction

  // 症状：重连后用「全轮最后值」冒充压缩后的第一笔，或者看不到回落。原因是 backlog 只缓存一条用量。
  // 保留有限的比较证据（D3），不积攒完整事件，也不改变既有事实值和 reset/基线的折叠规则。
  const last = contextUsageReading(previous.used, previous.size ?? size)
  const incoming = contextUsageReading(next.used, size)
  const first = previous.reset ? undefined : (previous.comparison?.first ?? last ?? incoming)
  let resetComparison = previous.comparison?.reset ?? (previous.reset ? { after: last, allowPrevious: true as const } : undefined)
  let drop = previous.comparison?.drop
  if (next.reset) {
    resetComparison = {
      ...(last ? { before: last } : {}),
      ...(incoming ? { after: incoming } : {}),
      ...(!previous.reset && !last ? { allowPrevious: true as const } : {}),
    }
    drop = undefined
  } else if (incoming && resetComparison && !resetComparison.after) {
    resetComparison = { ...resetComparison, after: incoming }
  } else if (last && incoming && isContextUsageDrop(last, incoming)) {
    drop = { before: last, after: incoming }
  }
  const comparison = {
    ...(first && !reset ? { first } : {}),
    ...(resetComparison ? { reset: resetComparison } : {}),
    ...(drop ? { drop } : {}),
  }

  return {
    ...(reset ? { reset: true as const } : {}),
    ...(used !== undefined ? { used } : {}),
    ...(size !== undefined ? { size } : {}),
    ...(compaction ? { compaction } : {}),
    ...(Object.keys(comparison).length > 0 ? { comparison } : {}),
    ...(retryCount !== undefined ? { retryCount } : {}),
    ...(cacheRewriteCount !== undefined ? { cacheRewriteCount } : {}),
    ...(cacheRewriteTokens !== undefined ? { cacheRewriteTokens } : {}),
  }
}

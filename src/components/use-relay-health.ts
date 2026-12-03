import { useEffect, useState } from 'react'

import { relayHealthWindowMs, type RelayHealthEntry } from '../../shared/relay-health'
import { fetchProxyStats } from '../api'

const pollIntervalMs = 15_000

/**
 * 设置 → 路由 → 中转站列表打开时，拉近 1 小时的代理记录给每个条目算健康度（docs/specs/relay-health-and-waste B2）。
 * 复用已有的 fetchProxyStats，不加新 IPC；面板关着时不拉。纯 web 没有桌面桥，拉不到就当没有记录。
 */
export const useRelayHealthEntries = (enabled: boolean) => {
  const [snapshot, setSnapshot] = useState<{ entries: RelayHealthEntry[]; fetchedAt: number }>({
    entries: [],
    fetchedAt: 0,
  })

  useEffect(() => {
    if (!enabled) {
      return
    }

    let cancelled = false
    const poll = () => {
      const now = Date.now()
      void fetchProxyStats(now - relayHealthWindowMs)
        .then((stats) => {
          if (!cancelled) {
            setSnapshot({ entries: stats.entries, fetchedAt: now })
          }
        })
        .catch(() => undefined)
    }

    poll()
    const handle = window.setInterval(poll, pollIntervalMs)
    return () => {
      cancelled = true
      window.clearInterval(handle)
    }
  }, [enabled])

  return snapshot
}

import { getActiveProviderProfile, getCardPinnedProviderProfile, getModelBoundProviderProfile } from './default-state.js'
import { parseLocalModelToken } from './models.js'
import {
  isProviderAccount,
  isCliLoginProfile,
  isCliRoutingEnabledFor,
  type AppLanguage,
  type AppSettings,
  type Provider,
  type ProviderProfile,
} from './schema.js'

// 中转站健康度与「额外消耗」按中转站拆分（docs/specs/relay-health-and-waste）。
//
// 中转站用「provider|规范化上游地址」作键，不用 profile id：断线续传代理按上游地址共用
// （server/resilient-proxy.ts 的 ResilientProxyPool），代理根本不知道是哪个 profile；按地址认还能让改名不拆历史。

/** CLI 不覆盖地址时各自的官方默认地址；server/providers.ts 选路用的也是这一份。 */
export const defaultProviderBaseUrls: Record<Provider, string> = {
  codex: 'https://api.openai.com/v1',
  claude: 'https://api.anthropic.com',
  gemini: 'https://generativelanguage.googleapis.com',
}

export const normalizeRelayBaseUrl = (baseUrl: string) => baseUrl.trim().replace(/\/+$/g, '').toLowerCase()

export const relayKeyForBaseUrl = (provider: Provider | string, baseUrl: string) =>
  `${provider}|${normalizeRelayBaseUrl(baseUrl)}`

const cliDefaultRelayKey = (provider: Provider) => `${provider}|cli-default`
const cliLoginRelayKey = (provider: Provider) => `${provider}|cli-login`

export const isCliDefaultRelayKey = (key: string) => key.endsWith('|cli-default')

export const relayKeyForProfile = (provider: Provider, profile: ProviderProfile) =>
  isCliLoginProfile(profile)
    ? isProviderAccount(profile.id) ? provider + '|' + profile.id : cliLoginRelayKey(provider)
    : relayKeyForBaseUrl(provider, profile.baseUrl.trim() || defaultProviderBaseUrls[provider])

export type TurnRelay = {
  key: string
  /** 记账时的显示名；显示时优先用当前设置里同键 profile 的名字（见 resolveRelayLabel）。 */
  label: string
}

const hostLabel = (baseUrl: string) => {
  try {
    return new URL(baseUrl.trim()).host || baseUrl.trim()
  } catch {
    return baseUrl.trim()
  }
}

const profileLabel = (provider: Provider, profile: ProviderProfile) =>
  profile.name.trim() || hostLabel(profile.baseUrl.trim() || defaultProviderBaseUrls[provider])

/**
 * 这一回合跑在哪个中转站上。顺序复刻 server/providers.ts 的 resolveProviderRuntimeCore：
 * 本地模型条目 → 卡片钉住的 profile → 模型绑定的 profile（有 key）→ 路由关着 = CLI 自带配置 → 官方会员登录 → 当前启用的 profile（有 key）。
 * 显示名为空串时由显示层套「CLI 自带配置」文案。
 */
export const resolveTurnRelay = (
  settings: AppSettings,
  provider: Provider,
  model?: string | null,
  cardProfileId?: string | null,
): TurnRelay => {
  const localModelId = parseLocalModelToken(model)
  if (localModelId) {
    const entry = settings.localModelEntries.find((candidate) => candidate.id === localModelId)
    return entry
      ? { key: `${provider}|local:${entry.id}`, label: entry.label.trim() || entry.model.trim() || hostLabel(entry.baseUrl) }
      : { key: cliDefaultRelayKey(provider), label: '' }
  }

  const pinned = getCardPinnedProviderProfile(settings, provider, cardProfileId)
  if (pinned) {
    return { key: relayKeyForProfile(provider, pinned), label: profileLabel(provider, pinned) }
  }

  const bound = getModelBoundProviderProfile(settings, provider, model)
  if (bound?.apiKey.trim()) {
    return { key: relayKeyForProfile(provider, bound), label: profileLabel(provider, bound) }
  }

  if (!isCliRoutingEnabledFor(settings, provider)) {
    return { key: cliDefaultRelayKey(provider), label: '' }
  }

  const active = getActiveProviderProfile(settings, provider)
  if (active && isCliLoginProfile(active)) {
    return { key: relayKeyForProfile(provider, active), label: profileLabel(provider, active) }
  }

  if (active?.apiKey.trim()) {
    return { key: relayKeyForProfile(provider, active), label: profileLabel(provider, active) }
  }

  return { key: cliDefaultRelayKey(provider), label: '' }
}

/** 显示名：当前设置里同键的 profile 名字优先（改过名就跟着新名字），其次是记账时的名字，再其次是主机名。 */
export const resolveRelayLabel = (
  settings: Pick<AppSettings, 'providerProfiles'> | undefined,
  provider: Provider,
  key: string,
  recordedLabel: string,
) => {
  const profiles = settings?.providerProfiles[provider]?.profiles ?? []
  const match = profiles.find((profile) => relayKeyForProfile(provider, profile) === key)
  if (match?.name.trim()) {
    return match.name.trim()
  }
  if (recordedLabel.trim()) {
    return recordedLabel.trim()
  }
  const address = key.slice(key.indexOf('|') + 1)
  return /^https?:/.test(address) ? hostLabel(address) : ''
}

// ---------------------------------------------------------------------------
// 近 1 小时健康度（B2）
// ---------------------------------------------------------------------------

export const relayHealthWindowMs = 3_600_000

/** proxy-stats 记录里健康度用得到的那几个字段。 */
export type RelayHealthEntry = {
  timestamp: number
  provider: string
  event: string
  upstream?: string
  firstTokenMs?: number
}

export type RelayHealthSummary = {
  /** CLI 发来的请求数（一次请求里代理的重试不重复算）。 */
  requests: number
  /** 代理实际向上游发出的请求数 = 请求 + 重试。 */
  attempts: number
  failedAttempts: number
  /** 失败的上游请求 / 发出的上游请求；没有请求时为 null，不显示成 0%。 */
  failRate: number | null
  avgFirstTokenMs: number | null
}

/**
 * 某个中转站近 1 小时的请求数、失败率、平均首字等待。只认带 `upstream` 的记录：渲染端补记的断线 / 续传
 * 没有上游地址，混进来会把别家的失败算到这家头上。
 *
 * 断线续传代理每次失败都记一条 disconnect；除了最后放弃那次（紧跟一条 recovery_fail），后面都跟着一次重试，
 * 所以发出的上游请求 = request + disconnect − recovery_fail。Gemini 清洗代理不重试，失败时两条一起记，等式同样成立。
 */
export const summarizeRelayHealth = (
  entries: readonly RelayHealthEntry[],
  relayKey: string,
  now: number,
  windowMs = relayHealthWindowMs,
): RelayHealthSummary => {
  const since = now - windowMs
  let requests = 0
  let disconnects = 0
  let giveUps = 0
  let firstTokenTotal = 0
  let firstTokenSamples = 0

  for (const entry of entries) {
    if (entry.timestamp < since || !entry.upstream || relayKeyForBaseUrl(entry.provider, entry.upstream) !== relayKey) {
      continue
    }

    switch (entry.event) {
      case 'request':
        requests += 1
        if (typeof entry.firstTokenMs === 'number' && Number.isFinite(entry.firstTokenMs) && entry.firstTokenMs >= 0) {
          firstTokenTotal += entry.firstTokenMs
          firstTokenSamples += 1
        }
        break
      case 'disconnect':
        disconnects += 1
        break
      case 'recovery_fail':
        giveUps += 1
        break
    }
  }

  const attempts = Math.max(requests, requests + disconnects - giveUps)
  const failedAttempts = Math.min(disconnects, attempts)

  return {
    requests,
    attempts,
    failedAttempts,
    failRate: attempts > 0 ? failedAttempts / attempts : null,
    avgFirstTokenMs: firstTokenSamples > 0 ? firstTokenTotal / firstTokenSamples : null,
  }
}

const formatPercent = (ratio: number) => {
  const percent = ratio * 100
  if (percent === 0 || percent >= 10) {
    return `${Math.round(percent)}%`
  }
  return `${Number(percent.toFixed(1))}%`
}

const formatSeconds = (ms: number) => Number((ms / 1000).toFixed(1))

/** 设置里中转站条目下那一行小字。每家同样三项、同样口径（FR-7）。 */
export const formatRelayHealthLine = (summary: RelayHealthSummary, language: AppLanguage) => {
  const zh = language !== 'en'
  if (summary.requests === 0) {
    return zh ? '近 1 小时没有请求' : 'Last hour: no requests'
  }

  const failure = summary.failRate === null ? '—' : formatPercent(summary.failRate)
  const firstToken =
    summary.avgFirstTokenMs === null
      ? '—'
      : zh
        ? `${formatSeconds(summary.avgFirstTokenMs)} 秒`
        : `${formatSeconds(summary.avgFirstTokenMs)}s`

  return zh
    ? `近 1 小时 ${summary.requests} 次请求 · 失败 ${failure} · 首字平均 ${firstToken}`
    : `Last hour: ${summary.requests} request${summary.requests === 1 ? '' : 's'} · ${failure} failed · first token ${firstToken}`
}

/**
 * 设置里某个中转站条目的那一行。不经过本地代理的条目没有数据，直说「不统计」，不显示成「没有请求」误导人。
 * 经过代理的条目一律同样三项（FR-7）。
 */
export const describeProfileRelayHealth = ({
  settings,
  provider,
  profile,
  entries,
  now,
  language,
}: {
  settings: Pick<AppSettings, 'resilientProxyEnabled'>
  provider: Provider
  profile: ProviderProfile
  entries: readonly RelayHealthEntry[]
  now: number
  language: AppLanguage
}) => {
  const zh = language !== 'en'
  if (isCliLoginProfile(profile)) {
    return zh ? '官方登录直连，不经过本地代理，不统计' : 'Official login connects directly; not tracked'
  }
  // Gemini 只有填了自定义地址才走本地清洗代理（server/providers.ts）；Claude / Codex 走断线续传代理。
  if (provider === 'gemini' ? !profile.baseUrl.trim() : !settings.resilientProxyEnabled) {
    return provider === 'gemini'
      ? zh
        ? '官方地址直连，不经过本地代理，不统计'
        : 'Official endpoint connects directly; not tracked'
      : zh
        ? '断线续传关着，不统计'
        : 'Auto-retry proxy is off; not tracked'
  }
  return formatRelayHealthLine(summarizeRelayHealth(entries, relayKeyForProfile(provider, profile), now), language)
}

// ---------------------------------------------------------------------------
// 首字判定（代理侧）
// ---------------------------------------------------------------------------

// 这些块到了不代表模型开始出字：心跳、开场、出错、结束标记。
const nonTokenSseEventTypes = new Set([
  'ping',
  'message_start',
  'response.created',
  'response.in_progress',
  'response.queued',
  'error',
])

/** 这个 SSE 块是不是「第一个字」：有 data、不是心跳 / 开场 / 错误 / [DONE]。 */
export const isFirstTokenSseBlock = (block: string) => {
  let eventType: string | undefined
  const data: string[] = []

  for (const line of block.split(/\r\n|\n|\r/)) {
    if (line.startsWith('event:')) {
      eventType = line.slice(6).trim()
    } else if (line.startsWith('data:')) {
      data.push(line.slice(5).trim())
    }
  }

  const payload = data.join('\n').trim()
  if (!payload || payload === '[DONE]') {
    return false
  }

  let type = eventType
  if (!type) {
    try {
      const parsed = JSON.parse(payload) as { type?: unknown }
      type = typeof parsed?.type === 'string' ? parsed.type : undefined
    } catch {
      type = undefined
    }
  }

  return !type || !nonTokenSseEventTypes.has(type)
}

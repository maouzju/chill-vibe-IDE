import { getCardPinnedProviderProfile, getModelBoundProviderProfile } from './default-state.js'
import { parseLocalModelToken } from './models.js'
import { isCliRoutingEnabledFor, type AppSettings, type Provider, type ProviderProfile } from './schema.js'

// 单个会话接口自动切换（docs/specs/provider-profile-failover）。
// 症状（2026-12-05 用户需求）：某家中转站长时间抽风时，卡片无限兜底续传一直打在同一个坏接口上；
// 但全局切换会把其它还能用的会话一起硬切，所以只切出问题的这一张卡（复用卡片钉住接口 profileId）。

const isUsableProfile = (profile: ProviderProfile) =>
  profile.authMode === 'cli-login' || Boolean(profile.apiKey.trim())

const profileLabel = (profile: ProviderProfile) => profile.name.trim() || profile.id

/** 自动切换名单：[启用项, ...按设置里顺序勾了「备用」的]，去重，过滤没密钥的 API key profile。 */
export const getProviderFailoverChain = (settings: AppSettings, provider: Provider): ProviderProfile[] => {
  const collection = settings.providerProfiles[provider]
  const active = collection.profiles.find((profile) => profile.id === collection.activeProfileId)
  const chain = [
    ...(active ? [active] : []),
    ...collection.profiles.filter((profile) => profile.failover === true && profile.id !== active?.id),
  ]
  return chain.filter(isUsableProfile)
}

export type CardFailoverTarget = {
  /** 写给卡片的 profileId；'' = 回到「跟随全局」（目标正好是全局启用项）。 */
  profileId: string
  fromLabel: string
  toLabel: string
}

export const resolveCardFailoverTarget = (
  settings: AppSettings,
  card: { provider: Provider; model?: string | null; profileId?: string | null },
): CardFailoverTarget | null => {
  const { provider } = card
  if (settings.providerFailoverEnabled === false || parseLocalModelToken(card.model)) {
    return null
  }

  const chain = getProviderFailoverChain(settings, provider)
  if (chain.length < 2) {
    return null
  }

  const pinned = getCardPinnedProviderProfile(settings, provider, card.profileId)
  if (!pinned) {
    // 没钉接口：模型绑定了 profile 或路由关着时，卡跑的不是全局启用项，切换无从谈起。
    if (getModelBoundProviderProfile(settings, provider, card.model)?.apiKey.trim()) {
      return null
    }
    if (!isCliRoutingEnabledFor(settings, provider)) {
      return null
    }
  }

  const activeProfileId = settings.providerProfiles[provider].activeProfileId
  const currentId = pinned?.id ?? activeProfileId
  const currentIndex = chain.findIndex((profile) => profile.id === currentId)
  const next = chain[(currentIndex + 1) % chain.length]
  if (!next || next.id === currentId) {
    return null
  }

  const current = currentIndex >= 0 ? chain[currentIndex] : pinned
  return {
    profileId: next.id === activeProfileId ? '' : next.id,
    fromLabel: current ? profileLabel(current) : '',
    toLabel: profileLabel(next),
  }
}

/** 从第一次兜底续传失败起算，连续失败达到设定分钟数就该切了。 */
export const isProviderFailoverDue = (firstFailedAt: number | undefined, now: number, minutes: number) =>
  typeof firstFailedAt === 'number' && now - firstFailedAt >= minutes * 60_000

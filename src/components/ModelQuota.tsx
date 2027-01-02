import { providerAccountCopy } from '../../shared/i18n'
import { useCallback, useEffect, useLayoutEffect, useState } from 'react'
import type { AccountQuota as Quota, Provider } from '../../shared/schema'
import { fetchAccountQuota, fetchProviderLoginStatus, openExternalLink } from '../api'

type QuotaProvider = Exclude<Provider, 'gemini'>
const usagePages = {
  claude: 'https://claude.ai/settings/usage',
  codex: 'https://chatgpt.com/codex/settings/usage',
}

function period(minutes: number, en: boolean) {
  if (minutes === 10080) return en ? 'Weekly' : '每周'
  if (minutes % 1440 === 0) return minutes / 1440 + (en ? 'd' : ' 天')
  if (minutes % 60 === 0) return minutes / 60 + (en ? 'h' : ' 小时')
  return minutes + (en ? 'min' : ' 分钟')
}

function resetTime(value: number) {
  const time = new Date(value)
  return `${time.getMonth() + 1}/${time.getDate()} ${String(time.getHours()).padStart(2, '0')}:${String(time.getMinutes()).padStart(2, '0')}`
}

// A read starts the official CLI and takes seconds. Show the last result while it runs,
// so reopening a menu or panel neither blinks nor changes height.
const last = new Map<string, Quota>()

function useAccountQuota(provider: QuotaProvider, accountId?: string, refreshKey?: string) {
  const key = provider + ':' + (accountId ?? '')
  const [result, setResult] = useState<{ key: string; quota: Quota }>()
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    let closed = false
    const load = () => void fetchAccountQuota(provider, accountId).catch(() => []).then(quota => {
      if (closed) return
      last.set(key, quota)
      setResult({ key, quota })
    })
    load()
    window.addEventListener('focus', load)
    return () => {
      closed = true
      window.removeEventListener('focus', load)
    }
  }, [accountId, attempt, key, provider, refreshKey])
  const retry = useCallback(() => {
    last.delete(key)
    setResult(undefined)
    setAttempt(value => value + 1)
  }, [key])
  return { quota: result?.key === key ? result.quota : last.get(key), retry }
}

export function ModelQuota({ english: en, onResize, accountIds, provider: current }: {
  english: boolean
  accountIds: Partial<Record<Provider, string | undefined>>
  onResize: () => void
  provider: Provider
}) {
  const { claude, codex, gemini } = accountIds
  const [accounts, setAccounts] = useState<Provider[]>([])
  useEffect(() => {
    let closed = false
    const load = async (provider: Provider) => {
      const status = await fetchProviderLoginStatus(provider, { claude, codex, gemini }[provider])
      if (!closed && status.login.loggedIn) setAccounts(current => [...current, provider])
    }
    void Promise.allSettled((['codex', 'claude', 'gemini'] as const).map(load))
    return () => { closed = true }
  }, [claude, codex, gemini])
  useLayoutEffect(onResize, [accounts, onResize])

  if (!accounts.length) return null
  const shown = (['codex', 'claude'] as const).filter(provider => accounts.includes(provider))
    .sort((a, b) => Number(b === current) - Number(a === current))
  return (
    <div className="model-quota" role="group" aria-label={en ? 'Account limits' : '官方账号额度'}>
      {shown.map(provider => <MenuQuota key={provider} provider={provider} en={en}
        accountId={accountIds[provider]} onResize={onResize} />)}
      {accounts.includes('gemini') && <div>Gemini CLI · {providerAccountCopy[en ? 'en' : 'zh-CN'].geminiCheckUsage} /stats model</div>}
    </div>
  )
}

function MenuQuota({ provider, en, accountId, onResize }: {
  provider: QuotaProvider; en: boolean; accountId?: string; onResize: () => void
}) {
  const { quota, retry } = useAccountQuota(provider, accountId)
  useLayoutEffect(onResize, [quota, onResize])
  const name = provider === 'claude' ? 'Claude' : 'Codex'
  return <>
    <div className="model-quota-row">
      <strong>{name + (en ? ' remaining' : ' 剩余额度')}</strong>
      <button type="button" aria-label={name + (en ? ' usage' : ' 用量详情')} onClick={event => {
        event.stopPropagation()
        void openExternalLink(usagePages[provider]).catch(() => window.open(usagePages[provider], '_blank', 'noopener'))
      }}>{en ? 'Usage' : '用量详情'} ↗</button>
    </div>
    <QuotaWindows en={en} quota={quota} retry={retry} />
  </>
}

function QuotaWindows({ en, quota, retry }: { en: boolean; quota?: Quota; retry: () => void }) {
  if (!quota) return <div>{en ? 'Checking…' : '查询中…'}</div>
  if (!quota.length) return <div className="model-quota-row">
    <span>{en ? 'Usage unavailable' : '暂时查不到额度'}</span>
    <button type="button" onClick={event => { event.stopPropagation(); retry() }}>{en ? 'Retry' : '重试'}</button>
  </div>
  return <>{quota.map(({ minutes, remaining, resetAt, label }) => (
    <div className="model-quota-window" key={minutes + (label ?? '')}>
      <span>{label ?? period(minutes, en)}</span>
      <span className="model-quota-track" aria-hidden="true"><span style={{ width: remaining + '%' }} /></span>
      <b>{Number(remaining.toFixed(1))}%</b>
      {resetAt && <span>{resetTime(resetAt)} {en ? 'reset' : '重置'}</span>}
    </div>
  ))}</>
}

export function AccountQuota({ provider, en, accountId, refreshKey }: {
  provider: Provider; en: boolean; accountId?: string; refreshKey?: string
}) {
  if (provider === 'gemini') return <div className="model-quota">
    <span>{providerAccountCopy[en ? 'en' : 'zh-CN'].geminiUsageHint}</span>
  </div>
  return <CliAccountQuota provider={provider} en={en} accountId={accountId} refreshKey={refreshKey} />
}

function CliAccountQuota({ provider, en, accountId, refreshKey }: {
  provider: QuotaProvider; en: boolean; accountId?: string; refreshKey?: string
}) {
  const { quota, retry } = useAccountQuota(provider, accountId, refreshKey)
  return <div className="model-quota" role="group" aria-label={providerAccountCopy[en ? 'en' : 'zh-CN'].remaining}>
    <QuotaWindows en={en} quota={quota} retry={retry} />
  </div>
}

// The tightest limit decides whether an account is still worth switching to.
export function ProfileQuotaHint({ provider, en, accountId, onResize }: {
  provider: QuotaProvider; en: boolean; accountId?: string; onResize: () => void
}) {
  const { quota } = useAccountQuota(provider, accountId)
  useLayoutEffect(onResize, [quota, onResize])
  if (!quota?.length) return null
  const { minutes, remaining, label } = quota.reduce((a, b) => b.remaining < a.remaining ? b : a)
  const name = label ?? period(minutes, en)
  return <span className="model-dropdown-option-detail">
    {en ? `${name} ${Math.floor(remaining)}% left` : `${name}剩 ${Math.floor(remaining)}%`}
  </span>
}

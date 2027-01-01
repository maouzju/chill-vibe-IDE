import { codexAccountCopy } from '../../shared/i18n'
import { useEffect, useLayoutEffect, useState } from 'react'
import type { CodexQuota, Provider } from '../../shared/schema'
import { fetchCodexQuota, fetchProviderLoginStatus, openExternalLink } from '../api'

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

export function ModelQuota({ english: en, onResize, accountId }: { english: boolean; accountId?: string; onResize: () => void }) {
  const [accounts, setAccounts] = useState<Provider[]>([])
  const [quota, setQuota] = useState<CodexQuota>()
  useEffect(() => {
    let closed = false
    const load = async (provider: Provider) => {
      const status = await fetchProviderLoginStatus(provider, provider === 'codex' ? accountId : undefined)
      if (closed || !status.login.loggedIn) return
      setAccounts(current => [...current, provider])
      if (provider === 'codex') {
        const windows = await fetchCodexQuota(accountId).catch(() => [])
        if (!closed) setQuota(windows)
      }
    }
    void Promise.allSettled((['codex', 'claude', 'gemini'] as const).map(load))
    return () => { closed = true }
  }, [accountId])
  useLayoutEffect(onResize, [accounts, quota, onResize])

  if (!accounts.length) return null
  const link = (name: string, url: string) => (
    <button type="button" onClick={event => {
      event.stopPropagation()
      void openExternalLink(url).catch(() => window.open(url, '_blank', 'noopener'))
    }}>{name} ↗</button>
  )
  return (
    <div className="model-quota" role="group" aria-label={en ? 'Account limits' : '官方账号额度'}>
      {accounts.includes('codex') && <>
        <div className="model-quota-row">
          <strong>{en ? 'Codex remaining' : 'Codex 剩余额度'}</strong>
          {link(en ? 'Usage' : '用量详情', 'https://chatgpt.com/codex/settings/usage')}
        </div>
        <QuotaWindows en={en} quota={quota} />
      </>}
      {accounts.includes('claude') && link(en ? 'Claude usage' : 'Claude 用量详情', 'https://claude.ai/settings/usage')}
      {accounts.includes('gemini') && <div>Gemini CLI · {en ? 'Check limits' : '查额度'} /stats model</div>}
    </div>
  )
}

function QuotaWindows({ en, quota }: { en: boolean; quota?: CodexQuota }) {
  return <>{quota === undefined ? (en ? 'Checking…' : '查询中…') : !quota.length
          ? (en ? 'Usage unavailable' : '暂时查不到额度')
          : quota.map(({ minutes, remaining, resetAt }) => (
            <div className="model-quota-window" key={minutes}>
              <span>{period(minutes, en)}</span>
              <span className="model-quota-track" aria-hidden="true"><span style={{ width: remaining + '%' }} /></span>
              <b>{Number(remaining.toFixed(1))}%</b>
              {resetAt && <span>{resetTime(resetAt)} {en ? 'reset' : '重置'}</span>}
            </div>
          ))}</>
}

export function AccountQuota({ en, accountId }: { en: boolean; accountId: string }) {
  const [quota, setQuota] = useState<CodexQuota>()
  useEffect(() => {
    let closed = false
    void fetchCodexQuota(accountId).catch(() => []).then(windows => { if (!closed) setQuota(windows) })
    return () => { closed = true }
  }, [accountId])
  return <div className="model-quota" aria-label={codexAccountCopy[en ? 'en' : 'zh-CN'].remaining}>
    <QuotaWindows en={en} quota={quota} />
  </div>
}

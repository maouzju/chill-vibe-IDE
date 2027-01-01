import { providerAccountCopy } from '../../shared/i18n'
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

export function ModelQuota({ english: en, onResize, accountIds }: { english: boolean; accountIds: Partial<Record<Provider, string | undefined>>; onResize: () => void }) {
  const { claude, codex, gemini } = accountIds
  const [accounts, setAccounts] = useState<Provider[]>([])
  const [quota, setQuota] = useState<CodexQuota>()
  useEffect(() => {
    let closed = false
    const load = async (provider: Provider) => {
      const accountId = { claude, codex, gemini }[provider]
      const status = await fetchProviderLoginStatus(provider, accountId)
      if (closed || !status.login.loggedIn) return
      setAccounts(current => [...current, provider])
      if (provider === 'codex') {
        const windows = await fetchCodexQuota(accountId).catch(() => [])
        if (!closed) setQuota(windows)
      }
    }
    void Promise.allSettled((['codex', 'claude', 'gemini'] as const).map(load))
    return () => { closed = true }
  }, [claude, codex, gemini])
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
      {accounts.includes('claude') && link(en ? 'Claude usage (browser account)' : 'Claude 用量（浏览器当前账号）', 'https://claude.ai/settings/usage')}
      {accounts.includes('gemini') && <div>Gemini CLI · {en ? 'In the matching account, run' : '在对应账号下查额度'} /stats model</div>}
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

export function AccountQuota({ provider, en, accountId }: { provider: Provider; en: boolean; accountId: string }) {
  if (provider === 'codex') return <CodexAccountQuota en={en} accountId={accountId} />
  return <div className="model-quota">
    {provider === 'claude' ? <button type="button" onClick={() => void openExternalLink('https://claude.ai/settings/usage')
      .catch(() => window.open('https://claude.ai/settings/usage', '_blank', 'noopener'))}>
      {en ? 'Usage for the browser account' : '查看浏览器当前账号用量'} ↗
    </button> : <span>{en ? 'Check limits in Gemini CLI with /stats model' : '在对应账号的 Gemini CLI 中输入 /stats model 查看额度'}</span>}
  </div>
}

function CodexAccountQuota({ en, accountId }: { en: boolean; accountId: string }) {
  const [quota, setQuota] = useState<CodexQuota>()
  useEffect(() => {
    let closed = false
    void fetchCodexQuota(accountId).catch(() => []).then(windows => { if (!closed) setQuota(windows) })
    return () => { closed = true }
  }, [accountId])
  return <div className="model-quota" aria-label={providerAccountCopy[en ? 'en' : 'zh-CN'].remaining}>
    <QuotaWindows en={en} quota={quota} />
  </div>
}

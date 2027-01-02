import { useEffect, useState, type Dispatch, type SetStateAction } from 'react'
import type { AppLanguage, AppSettings, Provider } from '../../shared/schema'
import { providerAccountCopy, getProviderLabel, getAccountText } from '../../shared/i18n'
import { isProviderAccount } from '../../shared/schema'
import { useProviderLogin, type AccountLogin } from '../use-provider-login'
import { AccountQuota } from './ModelQuota'
import { signOutProviderAccount, openExternalLink } from '../api'
import { AppButton } from './AppButton'

const accounts = { claude: 'Claude', codex: 'ChatGPT', gemini: 'Google' }

export const ProviderAccount = ({ account, language, disabled = false, openSetup, countLabel, linked, localLabel, children }: {
  account: AccountLogin
  children?: React.ReactNode
  countLabel?: string
  linked?: boolean
  localLabel?: string
  language: AppLanguage
  disabled?: boolean
  openSetup?: (section: string) => void
}) => {
  const { provider, login, run, busy, pending, unavailable, active } = account
  const label = getProviderLabel(language, provider)
  const name = accounts[provider]
  const signed = !countLabel && login?.loggedIn
  const accountText = providerAccountCopy[language]
  const [linkError, setLinkError] = useState(false)
  const error = account.transportError || run.state === 'error' || run.state === 'unsupported'
  const setup = run.reason === 'missing' && provider !== 'gemini' ? 'environment' : 'cli-compat'
  const { messages, text } = getAccountText(language, label, name)
  const status = () => {
    if (countLabel) return countLabel
    if (unavailable) return text.unavailable
    if (pending) return text.pending
    if (busy || !login) return text.checking
    if (signed) return active ? (localLabel || linked ? accountText.active : text.active) : text.signed
    if (login.mode === 'api-key') return text.apiKey
    if (login.mode === 'unknown') return text.unknown
    return text.unsigned
  }
  const start = () => {
    if (!countLabel && provider === 'codex' && (login?.mode === 'api-key' || login?.mode === 'unknown' || unavailable) &&
        !window.confirm(text.confirm)) return
    setLinkError(false)
    void account.start()
  }

  return (
    <div className="provider-account" data-login-provider={countLabel || linked ? undefined : provider}>
      <div className="provider-account-label">
        <strong>{linked ? name : localLabel ?? label}</strong>
        {!countLabel && signed && login?.accountHint && <span className="account-hint">{login.accountHint}</span>}
        <span role="status" className={countLabel ? 'account-count' : signed && active && !pending && !unavailable ? 'is-ok' : undefined}>
          {status()}
        </span>
        {countLabel && pending && <span>{text.pending}</span>}
      </div>
      <div className="provider-account-actions">
        {pending ? (
          <>
            {run.url && (
              <AppButton type="button" onClick={() => void openExternalLink(run.url!).catch(() => setLinkError(true))}>
                {text.open}
              </AppButton>
            )}
            <AppButton type="button" disabled={busy} onClick={() => void account.cancel()}>
              {text.cancel}
            </AppButton>
          </>
        ) : (
          <>
            {openSetup && (run.reason === 'missing' || run.reason === 'unsupported') && (
              <AppButton type="button" onClick={() => openSetup(setup)}>
                {text.settings}
              </AppButton>
            )}
            {signed && !active && !unavailable && (
              <AppButton type="button" disabled={disabled || busy} tone="primary" onClick={account.enable}>
                {linked ? accountText.setDefault : text.enable}
              </AppButton>
            )}
            <AppButton type="button" tone={signed || countLabel ? 'ghost' : 'primary'}
              disabled={disabled || busy || (!login && !unavailable)} onClick={start}>
              {countLabel ? accountText.add(label) : signed
                ? provider === 'gemini'
                  ? (text.verify)
                  : (text.again)
                : (text.signIn)}
            </AppButton>
          </>
        )}
      </div>
      {error && <span role="alert">{messages[run.reason ?? 'failed']}</span>}
      {children}
      {pending && linkError && <span role="alert">{text.linkError}</span>}
    </div>
  )
}

type Summary = Pick<AccountLogin, 'login' | 'pending' | 'busy' | 'unavailable' | 'active' | 'signedOut'>
export type LoginSummaries = Record<string, Summary | undefined>

function statusOf(account?: Summary) {
  if (account?.unavailable) return 'unknown'
  if (!account?.login) return 'checking'
  if (account.login.loggedIn) return account.active ? 'active' : 'signed'
  return account.login.mode === 'unknown' ? 'unknown' : 'unsigned'
}

export function ProviderAccounts({ settings, local, draft, summaries, openSetup }: {
  settings: AppSettings
  local: AccountLogin
  draft: AccountLogin
  summaries: LoginSummaries
  openSetup: (section: string) => void
}) {
  const { language } = settings
  const copy = providerAccountCopy[language]
  const { provider } = local
  const { text } = getAccountText(language, getProviderLabel(language, provider), accounts[provider])
  const profiles = settings.providerProfiles[provider].profiles.filter(p => isProviderAccount(p.id))
  const statuses = [statusOf(local), ...profiles.map(p => statusOf(summaries[p.id]))]
  const count = statuses.filter(value => value === 'active' || value === 'signed').length
  const title = statuses.includes('checking') ? text.checking
    : statuses.every(value => value === 'unknown') ? text.unknown
    : copy.count(count) + (statuses.includes('unknown') ? ' · ' + copy.unknown : '')
  return (
    <div className="provider-accounts" data-account-group={provider}>
      <ProviderAccount language={language} account={draft} countLabel={title} openSetup={openSetup} disabled={local.pending || profiles.some(p => summaries[p.id]?.pending)} />
      <ProviderAccount language={language} account={local} disabled={draft.pending} openSetup={openSetup} localLabel={copy.local}>
        {provider !== 'gemini' && local.login?.loggedIn && !local.pending &&
          <AccountQuota provider={provider} refreshKey={local.login.checkedAt} en={language === 'en'} />}
      </ProviderAccount>
      {profiles.map(profile => {
        const account = summaries[profile.id]
        const status = statusOf(account)
        const signed = status === 'active' || status === 'signed'
        return (
          <div key={profile.id} className="provider-account">
            <div className="provider-account-label">
              <strong>{profile.name || accounts[provider]}</strong>
              {signed && account?.login?.accountHint && <span className="account-hint">{account.login.accountHint}</span>}
              <span className={status === 'active' ? 'is-ok' : undefined}>
                {account?.pending ? text.pending : status === 'active' ? copy.active : text[status]}
              </span>
            </div>
            <AppButton type="button" onClick={() => {
              const card = document.querySelector('[data-provider-profile-card="' + CSS.escape(profile.id) + '"]')
              card?.scrollIntoView({ block: 'center' })
              card?.querySelector('input')?.focus({ preventScroll: true })
            }}>{copy.manage}</AppButton>
            {provider !== 'gemini' && signed && !account?.pending &&
              <AccountQuota provider={provider} accountId={profile.id} refreshKey={account?.login?.checkedAt} en={language === 'en'} />}
          </div>
        )
      })}
    </div>
  )
}

const keepSelection = () => {}
export function LinkedProviderAccount({provider, settings, accountId, onActivate, setSummaries}: {
  provider: Provider
  setSummaries: Dispatch<SetStateAction<LoginSummaries>>
  settings: AppSettings; accountId: string; onActivate: () => void
}) {
  const account = useProviderLogin(provider, true, settings, keepSelection, accountId)
  const { login, pending, busy, unavailable, active, signedOut } = account
  useEffect(() => {
    setSummaries(prev => ({ ...prev, [accountId]: { login, pending, busy, unavailable, active, signedOut } }))
    return () => setSummaries(prev => {
      const next = { ...prev }
      delete next[accountId]
      return next
    })
  }, [accountId, login, pending, busy, unavailable, active, signedOut, setSummaries])
  return <>
    <ProviderAccount account={{ ...account, enable: onActivate }} language={settings.language} linked />
    {account.login?.loggedIn && !account.pending &&
      <AccountQuota provider={provider} accountId={accountId} refreshKey={account.login.checkedAt} en={settings.language === 'en'} />}
  </>
}

export function ClearAccountAction({ provider, accountId, name, summary, en, children }: {
  provider: Provider
  accountId: string
  name: string
  summary?: Summary
  en: boolean
  children: React.ReactNode
}) {
  const [step, setStep] = useState<'idle' | 'confirm' | 'clearing' | 'busy' | 'failed'>('idle')
  const disabled = summary?.pending || summary?.busy || step === 'clearing'
  const target = [name.trim() || accounts[provider], summary?.login?.accountHint].filter(Boolean).join(' · ')
  const clear = async () => {
    setStep('clearing')
    const result = await signOutProviderAccount(provider, accountId).catch(() => 'failed' as const)
    if (result === 'cleared') {
      summary?.signedOut()
      setStep('idle')
    } else setStep(result)
  }
  if (step === 'idle' && summary?.login?.mode === 'none') return children
  if (step === 'idle') return <>
    <AppButton type="button" className="clear-account" disabled={disabled} onClick={() => setStep('confirm')}>
      {en ? 'Sign out' : '退出登录'}
    </AppButton>
    {children}
  </>
  return <div className="account-clear-confirm" role="group" aria-label={target}>
    <strong>{en ? 'Sign out of ' + target + '?' : '退出「' + target + '」？'}</strong>
    <p>{en
      ? 'Only this account’s local login and installation ID will be cleared. Conversations, settings and other accounts stay intact.'
      : '只清除此账号的本地登录凭据和安装标识。会话和配置会保留，其他账号不受影响。'}</p>
    {step === 'busy' && <p role="alert">{en ? 'Account in use. Finish signing in or stop active tasks first.' : '账号正在使用，请等登录或任务结束后再试。'}</p>}
    {step === 'failed' && <p role="alert">{en ? 'Cleanup incomplete. Close programs using the account and retry.' : '退出未完成，请关闭占用该账号的程序后重试。'}</p>}
    <div className="settings-actions">
      <AppButton type="button" disabled={step === 'clearing'} onClick={() => setStep('idle')}>{en ? 'Cancel' : '取消'}</AppButton>
      <AppButton type="button" disabled={disabled} className="clear-account" onClick={() => void clear()}>
        {step === 'clearing' ? (en ? 'Signing out…' : '退出中…') : (en ? 'Confirm sign out' : '确认退出')}
      </AppButton>
    </div>
  </div>
}

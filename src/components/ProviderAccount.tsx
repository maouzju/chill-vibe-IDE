import { useEffect, useState, type Dispatch, type SetStateAction } from 'react'
import type { AppLanguage, AppSettings } from '../../shared/schema'
import { codexAccountCopy, getProviderLabel, getAccountText } from '../../shared/i18n'
import { isCodexAccount } from '../../shared/schema'
import { useProviderLogin, type AccountLogin } from '../use-provider-login'
import { AccountQuota } from './ModelQuota'
import { openExternalLink } from '../api'
import { AppButton } from './AppButton'

const accounts = { claude: 'Claude', codex: 'ChatGPT', gemini: 'Google' }

export const ProviderAccount = ({ account, language, disabled = false, openSetup, addCodex, linked, localLabel }: {
  account: AccountLogin
  addCodex?: string
  linked?: boolean
  localLabel?: string
  language: AppLanguage
  disabled?: boolean
  openSetup?: (section: string) => void
}) => {
  const { provider, login, run, busy, pending, unavailable, active } = account
  const label = getProviderLabel(language, provider)
  const name = accounts[provider]
  const signed = !addCodex && login?.loggedIn
  const accountText = codexAccountCopy[language]
  const [linkError, setLinkError] = useState(false)
  const error = account.transportError || run.state === 'error' || run.state === 'unsupported'
  const setup = run.reason === 'missing' && provider !== 'gemini' ? 'environment' : 'cli-compat'
  const { messages, text } = getAccountText(language, label, name)
  const status = () => {
    if (addCodex && !pending) return accountText.hint
    if (unavailable) return text.unavailable
    if (pending) return text.pending
    if (busy || !login) return text.checking
    if (signed) return active ? (text.active) : (text.signed)
    if (login.mode === 'api-key') return text.apiKey
    if (login.mode === 'unknown') return text.unknown
    return text.unsigned
  }
  const start = () => {
    if (provider === 'codex' && (login?.mode === 'api-key' || login?.mode === 'unknown' || unavailable) &&
        !window.confirm(text.confirm)) return
    setLinkError(false)
    void account.start()
  }

  return (
    <div className="provider-account" data-login-provider={addCodex || linked ? undefined : provider}>
      <div className="provider-account-label">
        <strong>{addCodex ? <>Codex <span aria-live="polite" className="codex-count">{addCodex}</span></> : linked ? 'ChatGPT' : localLabel ?? label}</strong>
        {!addCodex && signed && login?.accountHint && <span>{login.accountHint}</span>}
        <span role="status" className={signed && !pending && !unavailable ? 'is-ok' : undefined}>
          {status()}
        </span>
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
            <AppButton type="button" tone={signed ? 'ghost' : 'primary'}
              disabled={disabled || busy || (!login && !unavailable)} onClick={start}>
              {addCodex ? accountText.add : signed
                ? provider === 'gemini'
                  ? (text.verify)
                  : (text.again)
                : (text.signIn)}
            </AppButton>
          </>
        )}
      </div>
      {error && <span role="alert">{messages[run.reason ?? 'failed']}</span>}
      {pending && linkError && <span role="alert">{text.linkError}</span>}
    </div>
  )
}

type Summary = Pick<AccountLogin, 'login' | 'pending' | 'busy' | 'unavailable' | 'active'>
export type LoginSummaries = Record<string, Summary | undefined>

function statusOf(account?: Summary) {
  if (account?.unavailable) return 'unknown'
  if (!account?.login || account.pending || account.busy) return 'checking'
  if (account.login.loggedIn) return account.active ? 'active' : 'signed'
  return account.login.mode === 'unknown' ? 'unknown' : 'unsigned'
}

export function CodexAccounts({ settings, local, draft, summaries, openSetup }: {
  settings: AppSettings
  local: AccountLogin
  draft: AccountLogin
  summaries: LoginSummaries
  openSetup: (section: string) => void
}) {
  const { language } = settings
  const copy = codexAccountCopy[language]
  const { text } = getAccountText(language, 'Codex', 'ChatGPT')
  const profiles = settings.providerProfiles.codex.profiles.filter(p => isCodexAccount(p.id))
  const statuses = [statusOf(local), ...profiles.map(p => statusOf(summaries[p.id]))]
  const count = statuses.filter(value => value === 'active' || value === 'signed').length
  const title = statuses.includes('checking') ? text.checking
    : statuses.every(value => value === 'unknown') ? text.unknown
    : copy.count(count) + (statuses.includes('unknown') ? ' · ' + copy.unknown : '')
  return (
    <div className="codex-accounts">
      <ProviderAccount language={language} account={draft} addCodex={title} />
      <ProviderAccount language={language} account={local} openSetup={openSetup} localLabel={copy.local} />
      {profiles.map(profile => {
        const account = summaries[profile.id]
        const status = statusOf(account)
        const signed = status === 'active' || status === 'signed'
        return (
          <div key={profile.id} className="provider-account">
            <div className="provider-account-label">
              <strong>{profile.name || 'ChatGPT'}</strong>
              {signed && account?.login?.accountHint && <span>{account.login.accountHint}</span>}
              <span className={signed ? 'is-ok' : undefined}>{text[status]}</span>
            </div>
            <AppButton type="button" onClick={() => {
              const card = document.querySelector('[data-provider-profile-card="' + CSS.escape(profile.id) + '"]')
              card?.scrollIntoView({ block: 'center' })
              card?.querySelector('input')?.focus({ preventScroll: true })
            }}>{copy.manage}</AppButton>
          </div>
        )
      })}
    </div>
  )
}

const keepSelection = () => {}
export function LinkedCodexAccount({settings, accountId, onActivate, setSummaries}: {
  setSummaries: Dispatch<SetStateAction<LoginSummaries>>
  settings: AppSettings; accountId: string; onActivate: () => void
}) {
  const account = useProviderLogin('codex', true, settings, keepSelection, accountId)
  const { login, pending, busy, unavailable, active } = account
  useEffect(() => {
    setSummaries(prev => ({ ...prev, [accountId]: { login, pending, busy, unavailable, active } }))
    return () => setSummaries(prev => {
      const next = { ...prev }
      delete next[accountId]
      return next
    })
  }, [accountId, login, pending, busy, unavailable, active, setSummaries])
  return <>
    <ProviderAccount account={{ ...account, enable: onActivate }} language={settings.language} linked />
    {account.login?.loggedIn && !account.pending &&
      <AccountQuota accountId={accountId} en={settings.language === 'en'} />}
  </>
}

import { useState } from 'react'
import type { AppLanguage, AppSettings } from '../../shared/schema'
import { getProviderLabel, getAccountText } from '../../shared/i18n'
import { useProviderLogin, type AccountLogin } from '../use-provider-login'
import { AccountQuota } from './ModelQuota'
import { openExternalLink } from '../api'
import { AppButton } from './AppButton'

const accounts = { claude: 'Claude', codex: 'ChatGPT', gemini: 'Google' }

export const ProviderAccount = ({ account, language, disabled = false, openSetup, addCodex, linked }: {
  account: AccountLogin
  addCodex?: boolean
  linked?: boolean
  language: AppLanguage
  disabled?: boolean
  openSetup?: (section: string) => void
}) => {
  const { provider, login, run, busy, pending, unavailable, active } = account
  const label = getProviderLabel(language, provider)
  const name = accounts[provider]
  const signed = !addCodex && login?.loggedIn
  const zh = language === 'zh-CN'
  const [linkError, setLinkError] = useState(false)
  const error = account.transportError || run.state === 'error' || run.state === 'unsupported'
  const setup = run.reason === 'missing' && provider !== 'gemini' ? 'environment' : 'cli-compat'
  const { messages, text } = getAccountText(language, label, name)
  const status = () => {
    if (addCodex && !pending) return zh ? '每个账号都是独立接口，可在项目设置中选择。' : 'Each account is a separate profile in project settings.'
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
        <strong>{addCodex ? (zh ? '多个 Codex 账号' : 'Multiple Codex accounts') : linked ? 'ChatGPT' : label}</strong>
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
                {linked ? (zh ? '设为全局' : 'Set as default') : text.enable}
              </AppButton>
            )}
            <AppButton type="button" tone={signed ? 'ghost' : 'primary'}
              disabled={disabled || busy || (!login && !unavailable)} onClick={start}>
              {addCodex ? (zh ? '添加 Codex 账号' : 'Add Codex account') : signed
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

const keepSelection = () => {}
export function LinkedCodexAccount({settings, accountId, onActivate}: {
  settings: AppSettings; accountId: string; onActivate: () => void
}) {
  const account = useProviderLogin('codex', true, settings, keepSelection, accountId)
  return <>
    <ProviderAccount account={{ ...account, enable: onActivate }} language={settings.language} linked />
    {account.login?.loggedIn && !account.pending &&
      <AccountQuota accountId={accountId} en={settings.language === 'en'} />}
  </>
}

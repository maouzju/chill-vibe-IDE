import { useState } from 'react'
import type { AppLanguage } from '../../shared/schema'
import { getProviderLabel } from '../../shared/i18n'
import type { AccountLogin } from '../use-provider-login'
import { openExternalLink } from '../api'
import { AppButton } from './AppButton'

const accounts = { claude: 'Claude', codex: 'ChatGPT', gemini: 'Google' }

export const ProviderAccount = ({ account, language, disabled = false, openSetup }: {
  account: AccountLogin
  language: AppLanguage
  disabled?: boolean
  openSetup?: (section: string) => void
}) => {
  const { provider, login, run, busy, pending, unavailable, active } = account
  const en = language === 'en'
  const label = getProviderLabel(language, provider)
  const name = accounts[provider]
  const signed = login?.loggedIn
  const [linkError, setLinkError] = useState(false)
  const error = account.transportError || run.state === 'error' || run.state === 'unsupported'
  const setup = run.reason === 'missing' && provider !== 'gemini' ? 'environment' : 'cli-compat'
  const messages = en ? {
    missing: 'Install ' + label + ' CLI in Settings first.',
    timeout: 'Sign-in timed out. Try again.',
    failed: 'Sign-in failed. Check your connection and retry.',
    unsupported: 'Update ' + label + ' CLI in Settings to sign in.',
  } : {
    missing: '请先在设置里安装 ' + label + ' CLI。',
    timeout: '登录超时，请重试。',
    failed: '登录没完成，请检查网络后重试。',
    unsupported: '请先在设置里更新 ' + label + ' CLI。',
  }
  const status = () => {
    if (unavailable) return en ? 'Could not check sign-in' : '无法确认登录状态'
    if (pending) return en ? 'Finish in your browser' : '请在浏览器中确认'
    if (busy || !login) return en ? 'Checking…' : '正在检查…'
    if (signed) return active ? (en ? 'In use' : '已启用') : (en ? 'Signed in' : '已登录')
    if (login.mode === 'api-key') return en ? 'CLI uses an API key' : '本机使用 API key'
    if (login.mode === 'unknown') return en ? 'Unknown status' : '无法读取登录状态'
    return en ? 'Not signed in' : '未登录'
  }
  const start = () => {
    if (provider === 'codex' && (login?.mode === 'api-key' || login?.mode === 'unknown' || unavailable) &&
        !window.confirm(en
          ? 'Signing in replaces the local Codex CLI credentials. API keys saved in Chill Vibe will not change. Continue?'
          : '登录会替换本机 Codex 的登录凭据（包括 API key）。Chill Vibe 里保存的接口密钥不会变。继续登录？')) return
    setLinkError(false)
    void account.start()
  }

  return (
    <div className="provider-account" data-login-provider={provider}>
      <div className="provider-account-label">
        <strong>{label}</strong>
        <span role="status" className={signed && !pending && !unavailable ? 'is-ok' : undefined}>
          {status()}
        </span>
      </div>
      <div className="provider-account-actions">
        {pending ? (
          <>
            {run.url && (
              <AppButton type="button" onClick={() => void openExternalLink(run.url!).catch(() => setLinkError(true))}>
                {en ? 'Open sign-in page' : '打开登录页'}
              </AppButton>
            )}
            <AppButton type="button" disabled={busy} onClick={() => void account.cancel()}>
              {en ? 'Cancel' : '取消'}
            </AppButton>
          </>
        ) : (
          <>
            {openSetup && (run.reason === 'missing' || run.reason === 'unsupported') && (
              <AppButton type="button" onClick={() => openSetup(setup)}>
                {en ? 'Open settings' : '去设置'}
              </AppButton>
            )}
            {signed && !active && !unavailable && (
              <AppButton type="button" disabled={disabled || busy} tone="primary" onClick={account.enable}>
                {en ? 'Use account' : '启用账号'}
              </AppButton>
            )}
            <AppButton type="button" tone={signed ? 'ghost' : 'primary'}
              disabled={disabled || busy || (!login && !unavailable)} onClick={start}>
              {signed
                ? provider === 'gemini'
                  ? (en ? 'Verify again' : '重新验证')
                  : (en ? 'Sign in again' : '重新登录')
                : (en ? 'Sign in with ' + name : '用 ' + name + ' 登录')}
            </AppButton>
          </>
        )}
      </div>
      {error && <span role="alert">{messages[run.reason ?? 'failed']}</span>}
      {pending && linkError && <span role="alert">{en ? 'Could not open browser' : '无法打开浏览器，请检查默认浏览器设置。'}</span>}
    </div>
  )
}

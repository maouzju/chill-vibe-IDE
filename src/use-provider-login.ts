import { useCallback, useEffect, useRef, useState } from 'react'
import { isProviderAccount, isCliLoginProfile, isCliRoutingEnabledFor, type AppSettings, type Provider, type ProviderLoginRun, type ProviderLoginState } from '../shared/schema'
import { cancelProviderLogin, fetchProviderLoginStatus, startProviderLogin } from './api'

export const useProviderLogin = (
  provider: Provider,
  visible: boolean,
  settings: AppSettings,
  activate: (provider: Provider) => void,
  accountId?: string,
) => {
  const collection = settings.providerProfiles[provider]
  const enabled = isCliRoutingEnabledFor(settings, provider)
  const active = enabled && collection.profiles.some(p => p.id === collection.activeProfileId && isCliLoginProfile(p) && (accountId ? p.id === accountId : !isProviderAccount(p.id)))
  const selection = String(enabled) + ':' + collection.activeProfileId
  const [login, setLogin] = useState<ProviderLoginState>()
  const [run, setRun] = useState<ProviderLoginRun>({ state: 'idle' })
  const [busy, setBusy] = useState(false)
  const [unavailable, setUnavailable] = useState(false)
  const generation = useRef(0)
  const intent = useRef<{ selection: string; startedAt: string } | null>(null)
  const pending = run.state === 'running'
  const [transportError, setTransportError] = useState(false)

  // 只跟踪当前授权。旧的 success 不能在下次打开接口页时把用户选好的 API key 切走。
  useEffect(() => {
    if (busy || (!visible && !pending)) return
    const token = generation.current
    let disposed = false
    let timer: number | undefined
    const stale = () => disposed || token !== generation.current
    let failures = 0
    const poll = async () => {
      try {
        const status = await fetchProviderLoginStatus(provider, accountId)
        if (stale()) return
        failures = 0
        const next = status.run.state === 'success' && !status.login.loggedIn
          ? { ...status.run, state: 'error' as const, reason: 'failed' as const }
          : status.run
        setLogin(status.login)
        setUnavailable(false)
        setRun(next)
        if (next.state === 'running') {
          // 轮询只更新状态。取消请求即使断线，也不能凭迟到的 running 恢复自动启用授权。
          timer = window.setTimeout(poll, 1200)
          return
        }
        const request = intent.current
        intent.current = null
        if (next.state === 'success' && request && request.startedAt === next.startedAt &&
            (accountId || request.selection === selection) && status.login.loggedIn) {
          activate(provider)
        }
      } catch {
        if (stale()) return
        setUnavailable(true)
        if (pending && ++failures < 4) {
          timer = window.setTimeout(poll, 2000)
        } else if (pending) {
          intent.current = null
          setRun({ state: 'error', reason: 'failed' })
        }
      }
    }
    void poll()
    return () => {
      disposed = true
      window.clearTimeout(timer)
    }
  }, [accountId, activate, busy, pending, provider, selection, visible])

  const signedOut = useCallback(() => {
    generation.current++
    intent.current = null
    setTransportError(false)
    setUnavailable(false)
    setRun({state:'idle'})
    setLogin({provider, supported:true, loggedIn:false, mode:'none', message:'', checkedAt:new Date().toISOString()})
  }, [provider])

  const start = async () => {
    if (busy || pending) return
    generation.current++
    setBusy(true)
    setTransportError(false)
    setUnavailable(false)
    try {
      const next = await startProviderLogin(provider, accountId)
      intent.current = { selection, startedAt: next.startedAt ?? '' }
      setRun(next)
    } catch {
      setTransportError(true)
      setRun({ state: 'error', reason: 'failed' })
    } finally {
      setBusy(false)
    }
  }

  const cancel = async () => {
    if (!run.startedAt || busy) return
    generation.current++
    intent.current = null
    setBusy(true)
    try {
      setRun(await cancelProviderLogin(provider, run.startedAt, accountId))
    } catch {
      setUnavailable(true)
    } finally {
      setBusy(false)
    }
  }

  return {
    provider, login, run, busy, pending, unavailable, active, start, cancel, signedOut, transportError,
    enable: () => activate(provider),
  }
}

export type AccountLogin = ReturnType<typeof useProviderLogin>

export function useNewProviderLogin(provider: Provider, visible: boolean, settings: AppSettings,
  onLinked: (provider: Provider, id: string) => void) {
  const [id, setId] = useState(() => provider + '-account-' + crypto.randomUUID())
  const save = useCallback(() => {
    onLinked(provider, id)
    setId(provider + '-account-' + crypto.randomUUID())
  }, [provider, id, onLinked])
  return useProviderLogin(provider, visible, settings, save, id)
}

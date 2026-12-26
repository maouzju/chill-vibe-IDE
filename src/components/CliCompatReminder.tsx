import { useEffect, useState } from 'react'
import { cliCompatNeedsAction, type CliCompatStatus } from '../../shared/cli-compat'
import type { AppLanguage } from '../../shared/schema'
import { reminderKey, shouldRemind } from '../cli-compat-reminder'
import { AppButton } from './AppButton'

const names = { pi: 'Pi', claude: 'Claude Code', codex: 'Codex', gemini: 'Gemini CLI' }

function readDecision(key: string) {
  try { return localStorage.getItem(key) } catch { return null }
}

export function CliCompatReminder({ status, language, onSettings }: {
  status: CliCompatStatus
  language: AppLanguage
  onSettings: () => void
}) {
  const [confirming, setConfirming] = useState('')
  const [now, setNow] = useState(Date.now)
  const [fallback, setFallback] = useState<Record<string, string>>({})
  const zh = language === 'zh-CN'
  const pending = status.entries.filter(entry => {
    const key = reminderKey(entry)
    return shouldRemind(entry, fallback[key] ?? readDecision(key), now)
  })
  const group = pending.map(reminderKey).join('|')
  const confirm = confirming === group

  useEffect(() => {
    const refresh = () => setNow(Date.now())
    const timer = window.setInterval(refresh, 60_000)
    window.addEventListener('storage', refresh)
    return () => {
      window.clearInterval(timer)
      window.removeEventListener('storage', refresh)
    }
  }, [])

  if (!group) return null
  const severe = pending.some(cliCompatNeedsAction)
  const dismiss = (permanent: boolean, timestamp: number) => {
    const decision = permanent ? 'confirmed' : String(timestamp + 86_400_000)
    for (const entry of pending) {
      const key = reminderKey(entry)
      try { localStorage.setItem(key, decision) } catch {
        setFallback(previous => ({ ...previous, [key]: decision }))
      }
    }
    setConfirming('')
    setNow(timestamp)
  }

  return (
    <aside className="cli-reminder" aria-live="polite" data-testid="cli-reminder">
      <strong>{confirm
        ? (zh ? '关闭这些版本的提醒？' : 'Stop reminders for these versions?')
        : severe
          ? (zh ? '当前 CLI 版本未经验证' : 'Unverified CLI versions')
          : (zh ? '建议把 CLI 更新到推荐版本' : 'Recommended CLI update available')}</strong>
      {pending.map(entry => (
        <div key={entry.provider}>
          {names[entry.provider]} {entry.activeVersion ?? entry.systemVersion}
          {zh ? ' · 推荐 ' : ' · Recommended: '}{entry.compatibleVersion}
        </div>
      ))}
      <div>{severe
        ? (zh ? '使用当前版本可能无法发送消息或恢复会话。' : 'Sending messages or resuming sessions may fail.')
        : (zh ? '当前版本仍可用，但新版 Chill Vibe 已对齐更新的 CLI，建议一键更新对齐推荐版本。' : 'Your CLI still works, but this Chill Vibe build targets a newer one. Updating to the recommended version is advised.')}</div>
      <div className="cli-reminder-actions">
        {confirm ? <>
          <AppButton onClick={() => setConfirming('')}>{zh ? '取消' : 'Cancel'}</AppButton>
          <AppButton onClick={() => dismiss(true, Date.now())}>{zh ? '我了解风险，关闭提醒' : 'I accept the risk. Stop reminders'}</AppButton>
        </> : <>
          <AppButton onClick={() => setConfirming(group)}>{zh ? '不再提醒' : 'Stop reminders'}</AppButton>
          <AppButton onClick={() => dismiss(false, Date.now())}>{zh ? '明天再提醒' : 'Remind me tomorrow'}</AppButton>
          <AppButton tone="primary" onClick={onSettings}>{zh ? '查看兼容版' : 'View versions'}</AppButton>
        </>}
      </div>
    </aside>
  )
}

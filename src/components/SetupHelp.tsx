import { useState } from 'react'
import type { SetupStatus } from '../../shared/schema'
import { openExternalLink } from '../api'
import { setupAdvice } from '../setup-advice'
import { AppButton } from './AppButton'

export function SetupHelp({ status, language }: { status: SetupStatus; language: string }) {
  const zh = language === 'zh-CN'
  const { title, step, url, download, code } = setupAdvice(status, language)
  const [failedUrl, setFailedUrl] = useState('')
  const [copied, setCopied] = useState<'ok' | 'failed'>()
  // Logs can contain local paths and registry credentials. Only copy curated fields.
  const summary = `Chill Vibe · ${title}${code ? ` (${code})` : ''}\n${step}`
  return (
    <div className="setup-status-card is-error setup-help">
      <div role="alert">
        <strong>{title}</strong>
        <p className="settings-note">{step}</p>
      </div>
      <div className="settings-actions">
        {url && <AppButton tone="primary" type="button" onClick={() => void openExternalLink(url).catch(() => setFailedUrl(url))}>
          {zh ? '下载' : 'Download'} {download}
        </AppButton>}
        <AppButton type="button" onClick={async () => {
          try {
            await navigator.clipboard.writeText(summary)
            setCopied('ok')
          } catch {
            setCopied('failed')
          }
        }}>
          {copied === 'ok' ? (zh ? '已复制' : 'Copied') : (zh ? '复制问题摘要' : 'Copy summary')}
        </AppButton>
      </div>
      {failedUrl === url && <p>{zh ? '请在浏览器中打开 ' : 'Open in your browser '}{url}</p>}
      {copied === 'failed' && <p>{zh ? '请手动复制 ' : 'Copy manually '}{summary}</p>}
      {(status.logs.length > 0 || status.message) && (
        <details>
          <summary>{zh ? '查看安装详情' : 'View setup details'}</summary>
          <div className="setup-log-list">
            {status.logs.map((entry, index) => (
              <div key={index} className={`setup-log-entry is-${entry.level}`}>{entry.message}</div>
            ))}
            {status.message && status.message !== status.logs.at(-1)?.message && <div>{status.message}</div>}
          </div>
        </details>
      )}
    </div>
  )
}

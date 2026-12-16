import { getGitLocaleText } from '../../shared/i18n'
import type { AppLanguage } from '../../shared/schema'
import { unwrapIpcErrorMessage } from './file-action-errors'
import type { GitOperationNotice } from './git-operation-hub'

// 钩子常在失败之后继续打印成功项。只用这些线索挑摘要，退出状态仍完全由 Git 决定。
const diagnosticLine = (lines: string[]) => {
  const reason = lines.find(line => /^(?:fatal|error|[\w.]+Error):|^FAIL\b/i.test(line))
    ?? lines.find(line => {
      const score = /\s(\d+)\/(\d+)$/.exec(line)
      return score && Number(score[1]) < Number(score[2])
    })
    ?? lines.find(line => /\bfailed\b|失败|[1-9]\d*\s*(?:类|个|项)?异常/i.test(line))
    ?? lines.at(-1) ?? ''
  return reason.length > 160 ? `${reason.slice(0, 159)}…` : reason
}

export const GitFailureText = ({ message, language }: { message: string; language: AppLanguage }) => {
  const output = unwrapIpcErrorMessage(message)
  const lines = output.split(/\r?\n/)
  if (output.length <= 320 && lines.length <= 4) return output

  return (
    <>
      {diagnosticLine(lines.map(line => line.trim()).filter(Boolean))}
      <details key={output} className="git-failure-details">
        <summary>{getGitLocaleText(language).failureDetails}</summary>
        <div tabIndex={0}>{output}</div>
      </details>
    </>
  )
}

export const GitNotice = ({ notice, language }: { notice: GitOperationNotice; language: AppLanguage }) => (
  <div className={`git-tool-notice is-${notice.tone}`} role={notice.tone === 'error' ? 'alert' : 'status'}>
    {notice.title && <strong>{notice.title}{notice.message && (language === 'zh-CN' ? '：' : ': ')}</strong>}
    {notice.tone === 'error' ? <GitFailureText message={notice.message} language={language} /> : notice.message}
  </div>
)

import { useEffect, useState } from 'react'

import type { getLocaleText } from '../../shared/i18n'
import type { RemoteDispatchAccess, RemoteDispatchLink } from '../../shared/schema'
import { AppButton } from './AppButton'
import { formatTokenCount } from './context-usage'

type RemoteDispatchColumn = { id: string; title: string; workspacePath?: string }

type RemoteDispatchSectionProps = {
  text: ReturnType<typeof getLocaleText>
  columns: RemoteDispatchColumn[]
  links: RemoteDispatchLink[]
  selectedColumnId: string
  error: string | null
  copiedLinkId: string | null
  onSelectColumn: (columnId: string) => void
  onCreate: (columnId: string) => void
  onCopy: (link: RemoteDispatchLink) => void
  onRevoke: (id: string) => void
  onSetAccess: (id: string, access: RemoteDispatchAccess) => void
}

// 与列头、远程页面同源：显示 workspacePath 的最后一段目录名，没设路径时退回列标题。
const projectLabel = (column: RemoteDispatchColumn) =>
  column.workspacePath?.split(/[/\\]/).filter(Boolean).at(-1) ?? column.title

// 局域网远程派发（docs/specs/lan-remote-dispatch）：住在手机监工弹窗里的第二个区块。
// 链接存在后端（remote-links.json 落盘），这里只负责展示和发起「生成 / 改权限 / 作废」。
export const RemoteDispatchSection = ({
  text,
  columns,
  links,
  selectedColumnId,
  error,
  copiedLinkId,
  onSelectColumn,
  onCreate,
  onCopy,
  onRevoke,
  onSetAccess,
}: RemoteDispatchSectionProps) => {
  // 选中的项目被关掉后退回第一个，免得「生成」按钮对着一个已经不存在的列。
  // 「N 分钟前活跃」的参照时间：每 20 秒走一格（渲染期不能直接取 Date.now()，React 纯度规则）。
  const [nowMs, setNowMs] = useState(() => Date.now())
  useEffect(() => {
    const timer = window.setInterval(() => setNowMs(Date.now()), 20_000)
    return () => window.clearInterval(timer)
  }, [])
  const activeColumnId = columns.some((column) => column.id === selectedColumnId)
    ? selectedColumnId
    : columns[0]?.id ?? ''

  return (
    <section className="remote-dispatch-section" aria-labelledby="remote-dispatch-title">
      <h4 id="remote-dispatch-title" className="remote-dispatch-title">
        {text.remoteDispatchTitle}
      </h4>
      <p className="settings-note">{text.remoteDispatchBody}</p>

      <div className="remote-dispatch-create">
        <select
          className="control settings-input remote-dispatch-select"
          aria-label={text.remoteDispatchProjectLabel}
          value={activeColumnId}
          onChange={(event) => onSelectColumn(event.target.value)}
        >
          {columns.map((column) => (
            <option key={column.id} value={column.id}>
              {projectLabel(column)}
            </option>
          ))}
        </select>
        <AppButton
          type="button"
          tone="primary"
          disabled={!activeColumnId}
          onClick={() => onCreate(activeColumnId)}
        >
          {text.remoteDispatchCreate}
        </AppButton>
      </div>

      {error ? (
        <p className="settings-danger-warning" role="alert">
          {text.remoteDispatchCreateFailed(error)}
        </p>
      ) : null}

      {links.length === 0 ? (
        <p className="settings-note remote-dispatch-empty">{text.remoteDispatchEmpty}</p>
      ) : (
        <ul className="remote-dispatch-links">
          {links.map((link) => (
            <li key={link.id} className="remote-dispatch-link">
              <div className="remote-dispatch-link-head">
                <strong className="remote-dispatch-link-name">{link.projectName}</strong>
                <span className="remote-dispatch-link-meta">
                  {copiedLinkId === link.id
                    ? text.remoteMonitorLinkCopied
                    : text.remoteDispatchLinkMeta(link.cardCount, link.clientCount)}
                </span>
              </div>

              {/* 对方用量（A5）：token 是主机出的，每条链接烧了多少、最近还在不在用，一眼看得到。
                  弹窗开着时 App 每 4 秒重拉一次列表，「N 分钟前」跟着走。 */}
              <span className="remote-dispatch-link-usage">
                {text.remoteDispatchLinkUsage(
                  formatTokenCount(link.usageTokens),
                  link.lastActiveAt === null
                    ? null
                    : Math.max(0, Math.floor((nowMs - link.lastActiveAt) / 60_000)),
                )}
              </span>

              <button
                type="button"
                className="remote-monitor-url remote-dispatch-url"
                title={text.remoteMonitorCopyLink}
                onClick={() => onCopy(link)}
              >
                {link.url}
              </button>

              {link.lanFallback ? (
                <p className="settings-danger-warning" role="alert">
                  {text.remoteMonitorLanFallbackWarning}
                </p>
              ) : null}

              <label className="remote-dispatch-access">
                <input
                  type="checkbox"
                  className="settings-checkbox"
                  checked={link.access === 'project'}
                  onChange={(event) => onSetAccess(link.id, event.target.checked ? 'project' : 'own')}
                />
                <span>{text.remoteDispatchAllowProject}</span>
              </label>

              <div className="remote-dispatch-link-actions">
                <AppButton type="button" onClick={() => onCopy(link)}>
                  {text.remoteMonitorCopyLink}
                </AppButton>
                <AppButton
                  type="button"
                  className="settings-danger-button settings-danger-button-confirm"
                  onClick={() => onRevoke(link.id)}
                >
                  {text.remoteDispatchRevoke}
                </AppButton>
              </div>
            </li>
          ))}
        </ul>
      )}

      <p className="settings-note">{text.remoteDispatchSecurityNote}</p>
    </section>
  )
}

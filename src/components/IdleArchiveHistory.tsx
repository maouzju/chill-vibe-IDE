import { useEffect, useRef, useState } from 'react'
import type { BoardColumn, DockArchive, SessionHistoryEntry } from '../../shared/schema'
import { listInternalSessionHistory, loadCompactedCardHistory, loadSessionHistoryEntry } from '../api'
import { AppButton } from './AppButton'
import { useDialogFocus } from './dialog-focus'
import { archiveTime } from '../idle-auto-archive'

export const IdleArchiveHistory = ({ zh, recent, docks, dockCount, organize, restore, onClose }: {
  zh: boolean
  recent: SessionHistoryEntry[]
  docks: DockArchive[]
  dockCount: number
  organize: () => void
  restore: (key: string, column: BoardColumn) => Promise<boolean>
  onClose: () => void
}) => {
  const [entries, setEntries] = useState(() => recent.filter(e => e.id.startsWith('idle-')))
  const [catalog, setCatalog] = useState<'loading' | 'ready' | 'failed'>('loading')
  const [selected, setSelected] = useState<SessionHistoryEntry | null>(null)
  const [loading, setLoading] = useState(false)
  const [limited, setLimited] = useState(false)
  const [limit, setLimit] = useState(50)
  const [messages, setMessages] = useState(40)
  const [closed, setClosed] = useState<SessionHistoryEntry[]>([])
  const [offset, setOffset] = useState(0)
  const [more, setMore] = useState(false)
  const [closedStatus, setClosedStatus] = useState<'loading' | 'ready' | 'failed'>('loading')
  const [dock, setDock] = useState<{ entry: DockArchive; column: BoardColumn } | null>(null)
  const [notice, setNotice] = useState('')
  const [filter, setFilter] = useState<'all' | 'closed' | 'auto' | 'docks'>('all')
  const serial = useRef(0)
  const back = () => {
    serial.current++
    if (!selected) setDock(null)
    setSelected(null)
    setLoading(false)
    setLimited(false)
    setMessages(40)
  }
  const ref = useDialogFocus({ isOpen: true, onClose: selected || dock ? back : onClose })

  useEffect(() => {
    let cancelled = false
    void listInternalSessionHistory({ workspacePath: '*', query: '', archiveOffset: offset }).then(result => {
      if (cancelled) return
      setClosed(prev => {
        const map = new Map(prev.map(e => [e.id, e]))
        for (const row of result.entries) if (!row.id.startsWith('idle-')) map.set(row.id, row)
        return [...map.values()]
      })
      setMore(offset + 50 < result.total)
      setClosedStatus('ready')
    }).catch(() => {
      if (cancelled) return
      if (!offset) setClosed(recent.filter(e => !e.id.startsWith('idle-')))
      setClosedStatus('failed')
    })
    return () => { cancelled = true }
  }, [offset, recent])

  useEffect(() => {
    let cancelled = false
    void listInternalSessionHistory({ workspacePath: '*', query: '', idleOnly: true }).then(({ entries: older }) => {
      if (cancelled) return
      setEntries(current => {
        const all = new Map(current.map(e => [e.id, e]))
        for (const entry of older) {
          if (entry.id.startsWith('idle-') && !all.has(entry.id)) all.set(entry.id, entry)
        }
        return [...all.values()].sort((a, b) => b.archivedAt.localeCompare(a.archivedAt))
      })
      setCatalog('ready')
    }).catch(() => { if (!cancelled) setCatalog('failed') })
    return () => { cancelled = true }
  }, [])

  const openDock = async (entry: DockArchive) => {
    const version = ++serial.current
    setNotice(zh ? '正在读取分区…' : 'Loading workspace…')
    try {
      const column = await window.electronAPI?.loadDockArchive?.(entry.key)
      if (!column || column.id !== entry.columnId || column.workspacePath !== entry.workspacePath) throw new Error('Invalid dock')
      if (serial.current !== version) return
      setDock({entry, column})
      setNotice('')
    } catch {
      if (serial.current === version) setNotice(zh ? '无法读取分区，归档仍保留。' : 'Cannot read workspace. Archive retained.')
    }
  }
  const open = async (row: SessionHistoryEntry) => {
    const version = ++serial.current
    setNotice('')
    setSelected(row)
    setLoading(true)
    try {
      if (dock) {
        const card = dock.column.cards[row.id]!
        if (card.messageWindowTrimmed || (card.messageCount ?? 0) > card.messages.length) {
          const { snapshot } = await loadCompactedCardHistory({ cardId: card.repeatLoopBatch?.historyKey ?? card.id })
          if (serial.current !== version) return
          if (!snapshot) return setLimited(true)
          const live = new Set(card.messages.map(m => m.id))
          setSelected({...row, messages: [...snapshot.messages.filter(m => !live.has(m.id)), ...card.messages]})
        }
        return
      }
      const { entry } = await loadSessionHistoryEntry({ entryId: row.id })
      if (entry.id !== row.id) throw new Error('Archive mismatch')
      if (serial.current === version) setSelected(entry)
    } catch {
      if (serial.current === version) setLimited(true)
    } finally {
      if (serial.current === version) setLoading(false)
    }
  }
  const describe = (row: SessionHistoryEntry) => {
    const label = row.lastUsedAt ? (zh ? '上次使用' : 'Last used') : (zh ? '最后消息' : 'Last message')
    return <span className="idle-archive-meta">
      {row.workspacePath} · {row.messageCount ?? row.messages.length} {zh ? '条消息' : 'messages'}<br />
      {label}：{archiveTime(row.lastUsedAt ?? row.messages.at(-1)?.createdAt, zh)} · {zh ? '归档时间' : 'Archived'}：{archiveTime(row.archivedAt, zh)}
    </span>
  }
  const transcript = selected?.messages.filter(m => m.content.trim()) ?? []
  const dockRows: SessionHistoryEntry[] = dock ? Object.values(dock.column.cards).map(card => ({
    id: card.id, title: card.title || card.messages.find(m => m.role === 'user')?.content.slice(0,80) ||
      (zh ? '未命名卡片' : 'Untitled card'),
    workspacePath: dock.column.workspacePath, model: card.model, provider: card.provider,
    archivedAt: dock.entry.archivedAt, messages: card.messages, messageCount: card.messageCount,
    lastUsedAt: card.lastViewedAt ? card.messages.reduce((time, m) =>
      Math.max(time, Date.parse(m.createdAt) || 0), card.lastViewedAt) : undefined,
  })) : []
  const rows = dock ? dockRows : filter === 'auto' ? entries : filter === 'closed' ? closed : filter === 'docks' ? []
    : [...entries, ...closed].sort((a,b) => b.archivedAt.localeCompare(a.archivedAt))
  const showClosed = !dock && (filter === 'all' || filter === 'closed')
  const showDocks = !dock && (filter === 'all' || filter === 'docks')
  const showAuto = !dock && (filter === 'all' || filter === 'auto')

  return <div className="structured-preview-layer">
    <div className="structured-preview-backdrop" onClick={onClose} />
    <section ref={ref} className="structured-preview-dialog idle-archive-dialog" data-testid="idle-archive-history"
      role="dialog" aria-modal="true" aria-labelledby="idle-archive-history-title" tabIndex={-1}>
      <div className="structured-preview-card">
        <div className="structured-preview-copy">
          <h3 id="idle-archive-history-title">{selected?.title ?? dock?.entry.workspacePath ?? (zh ? '已归档' : 'Archived')}</h3>
          {selected ? describe(selected) : <p className="settings-note">
            {dock ? (zh ? '点击卡片只读查看。恢复会将整个分区放回顶栏，不发送草稿。' : 'Read only. Restore returns the workspace to the top bar without sending drafts.')
              : zh ? '已关闭的会话已单独保存，不重复归档。点击只读查看，继续聊天请从项目的「会话历史」恢复。'
              : 'Closed chats are already stored separately. Read here, or resume from Session History.'}
          </p>}
          {!selected && !dock && <div className="settings-actions">
            {(['all','closed','auto','docks'] as const).map((key,i) => <AppButton key={key}
              aria-pressed={filter === key} tone={filter === key ? 'primary' : undefined} onClick={() => { setFilter(key); setLimit(50) }}>
              {(zh ? ['全部','已关闭及手动归档','自动归档','已归档分区'] : ['All','Closed & manual','Automatic','Workspaces'])[i]}
              {key === 'docks' && ' (' + docks.length + ')'}
            </AppButton>)}
            {!!dockCount && <AppButton onClick={organize}>{zh ? '整理顶栏挂起分区' : 'Organize docked workspaces'} ({dockCount})</AppButton>}
          </div>}
          {notice && <p className="settings-note" role="status">{notice}</p>}
        </div>
        <div className="structured-preview-body" key={selected?.id ?? dock?.entry.key ?? filter}>
          {selected ? <>
            {loading ? <p role="status">{zh ? '正在读取…' : 'Loading…'}</p> : <>
              {(limited || (selected.messageCount ?? 0) > selected.messages.length) &&
                <p role="status">{zh ? '仅显示可读取的部分消息。' : 'Only a partial transcript is available.'}</p>}
              {transcript.length > messages && <AppButton onClick={() => setMessages(n => n + 40)}>
                {zh ? '显示更早的消息' : 'Show earlier messages'}
              </AppButton>}
              {!transcript.length && <p>{zh ? '没有可显示的文字消息。' : 'No text messages available.'}</p>}
              {transcript.slice(-messages).map(m => <div key={m.id} className="idle-archive-row">
                <span className="idle-archive-meta">{m.role === 'user' ? (zh ? '我' : 'You') : m.role === 'assistant' ? 'AI' : (zh ? '系统' : 'System')} · {archiveTime(m.createdAt, zh)}</span>
                <div style={{ whiteSpace: 'pre-wrap' }}>{m.content}</div>
              </div>)}
            </>}
          </> : <>
            {showDocks && docks.map(entry => <button type="button" className="idle-archive-row" key={entry.key} onClick={() => void openDock(entry)}>
              <strong>{zh ? '挂起分区 · ' : 'Workspace · '}{entry.workspacePath}</strong>
              <span className="idle-archive-meta">{entry.cardCount} {zh ? '张卡片 · 上次使用' : 'cards · Last used'}：{archiveTime(entry.lastUsedAt,zh)}
                {' · '}{zh ? '归档时间' : 'Archived'}：{archiveTime(entry.archivedAt,zh)}</span>
            </button>)}
            {((showAuto && catalog === 'loading') || (showClosed && closedStatus === 'loading')) && <p role="status">{zh ? '正在读取归档…' : 'Loading archives…'}</p>}
            {((showAuto && catalog === 'failed') || (showClosed && closedStatus === 'failed')) && <p role="status">{zh ? '无法加载完整列表，仅显示可用记录。' : 'Could only load partial results.'}</p>}
            {catalog === 'ready' && closedStatus === 'ready' && !rows.length && !(showDocks && docks.length) && <p>{zh ? '暂无归档记录。' : 'No archives yet.'}</p>}
            {rows.slice(0, limit).map(row => <button type="button" className="idle-archive-row" key={row.id} onClick={() => void open(row)}>
              <strong>{!dock && (row.id.startsWith('idle-') ? zh ? '自动归档 · ' : 'Automatic · '
                : row.archiveKind === 'manual' ? zh ? '手动归档 · ' : 'Manual · ' : zh ? '已关闭 · ' : 'Closed · ')}{row.title}</strong>{describe(row)}
            </button>)}
            {(rows.length > limit || (showClosed && more)) && <AppButton disabled={closedStatus === 'loading'} onClick={() => {
              if (showClosed && more && rows.length <= limit + 50) {
                setClosedStatus('loading')
                setOffset(n => n + 50)
              }
              setLimit(n => n + 50)
            }}>{zh ? '查看更多' : 'Show more'}</AppButton>}
          </>}
        </div>
        <div className="settings-actions settings-danger-actions">
          {(selected || dock) && <AppButton onClick={back}>{zh ? '返回列表' : 'Back to list'}</AppButton>}
          {dock && !selected && <AppButton tone="primary" disabled={loading} onClick={async () => {
            setLoading(true)
            try {
              if (await restore(dock.entry.key, dock.column)) {
                setDock(null)
                setNotice(zh ? '已恢复到顶栏。' : 'Restored to the top bar.')
              } else setNotice(zh ? '分区或卡片已存在，未覆盖。' : 'Workspace or card already exists. Nothing overwritten.')
            } catch {
              setNotice(zh ? '保存或清理失败，请检查顶栏和归档。' : 'Saving or cleanup failed. Check the top bar and archive.')
            } finally { setLoading(false) }
          }}>{zh ? '恢复到顶栏' : 'Restore to top bar'}</AppButton>}
          <AppButton onClick={onClose}>{zh ? '关闭' : 'Close'}</AppButton>
        </div>
      </div>
    </section>
  </div>
}

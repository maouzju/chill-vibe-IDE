import { archiveCopy } from '../../shared/i18n'
import { isReflectionPrompt, reflectionNotice } from '../../shared/reflection'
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
  restore: (key: string, column: BoardColumn) => Promise<boolean | 'cleanup'>
  onClose: () => void
}) => {
  const archiveText = archiveCopy[zh ? 'zh-CN' : 'en']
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
    setNotice(archiveText.readingDock)
    try {
      const column = await window.electronAPI?.loadDockArchive?.(entry.key)
      if (!column || column.id !== entry.columnId || column.workspacePath !== entry.workspacePath) throw new Error('Invalid dock')
      if (serial.current !== version) return
      setDock({entry, column})
      setNotice('')
    } catch {
      if (serial.current === version) setNotice(archiveText.dockUnavailable)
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
    const label = row.lastUsedAt ? (archiveText.lastUsed) : (archiveText.lastMessage)
    return <span className="idle-archive-meta">
      {row.workspacePath} · {archiveText.messages(row.messageCount ?? row.messages.length)}<br />
      {label}{archiveText.colon}{archiveTime(row.lastUsedAt ?? row.messages.at(-1)?.createdAt, zh)} · {archiveText.archivedAt}{archiveText.colon}{archiveTime(row.archivedAt, zh)}
    </span>
  }
  const transcript = selected?.messages.filter(m => m.content.trim()) ?? []
  const dockRows: SessionHistoryEntry[] = dock ? Object.values(dock.column.cards).map(card => ({
    id: card.id, title: card.title || card.messages.find(m => m.role === 'user' && !isReflectionPrompt(m))?.content.slice(0,80) ||
      (archiveText.untitledCard),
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
          <h3 id="idle-archive-history-title">{selected?.title ?? dock?.entry.workspacePath ?? (archiveText.archived)}</h3>
          {selected ? describe(selected) : <p className="settings-note">
            {dock ? (archiveText.dockRead)
              : archiveText.closedRead}
          </p>}
          {!selected && !dock && <div className="settings-actions">
            {(['all','closed','auto','docks'] as const).map((key,i) => <AppButton key={key}
              aria-pressed={filter === key} tone={filter === key ? 'primary' : undefined} onClick={() => { setFilter(key); setLimit(50) }}>
              {archiveText.filters[i]}
              {key === 'docks' && ' (' + docks.length + ')'}
            </AppButton>)}
            {!!dockCount && <AppButton onClick={organize}>{archiveText.organize} ({dockCount})</AppButton>}
          </div>}
          {notice && <p className="settings-note" role="status">{notice}</p>}
        </div>
        <div className="structured-preview-body" key={selected?.id ?? dock?.entry.key ?? filter}>
          {selected ? <>
            {loading ? <p role="status">{archiveText.loading}</p> : <>
              {(limited || (selected.messageCount ?? 0) > selected.messages.length) &&
                <p role="status">{archiveText.partial}</p>}
              {transcript.length > messages && <AppButton onClick={() => setMessages(n => n + 40)}>
                {archiveText.earlier}
              </AppButton>}
              {!transcript.length && <p>{archiveText.noText}</p>}
              {transcript.slice(-messages).map(m => isReflectionPrompt(m) ? (
                <div key={m.id} className="message-reflection-notice" role="note">
                  {reflectionNotice(zh ? 'zh-CN' : 'en', m.meta?.quickMessageName)}
                </div>
              ) : <div key={m.id} className="idle-archive-row">
                <span className="idle-archive-meta">{m.role === 'user' ? (archiveText.you) : m.role === 'assistant' ? 'AI' : (archiveText.system)} · {archiveTime(m.createdAt, zh)}</span>
                <div style={{ whiteSpace: 'pre-wrap' }}>{m.content}</div>
              </div>)}
            </>}
          </> : <>
            {showDocks && docks.map(entry => <button type="button" className="idle-archive-row" key={entry.key} onClick={() => void openDock(entry)}>
              <strong>{archiveText.workspace}{entry.workspacePath}</strong>
              <span className="idle-archive-meta">{archiveText.cardsLastUsed(entry.cardCount)}{archiveText.colon}{archiveTime(entry.lastUsedAt,zh)}
                {' · '}{archiveText.archivedAt}{archiveText.colon}{archiveTime(entry.archivedAt,zh)}</span>
            </button>)}
            {((showAuto && catalog === 'loading') || (showClosed && closedStatus === 'loading')) && <p role="status">{archiveText.loadingArchives}</p>}
            {((showAuto && catalog === 'failed') || (showClosed && closedStatus === 'failed')) && <p role="status">{archiveText.partialList}</p>}
            {catalog === 'ready' && closedStatus === 'ready' && !rows.length && !(showDocks && docks.length) && <p>{archiveText.noArchives}</p>}
            {rows.slice(0, limit).map(row => <button type="button" className="idle-archive-row" key={row.id} onClick={() => void open(row)}>
              <strong>{!dock && (row.id.startsWith('idle-') ? archiveText.automatic
                : row.archiveKind === 'manual' ? archiveText.manual : archiveText.closed)}{row.title}</strong>{describe(row)}
            </button>)}
            {(rows.length > limit || (showClosed && more)) && <AppButton disabled={closedStatus === 'loading'} onClick={() => {
              if (showClosed && more && rows.length <= limit + 50) {
                setClosedStatus('loading')
                setOffset(n => n + 50)
              }
              setLimit(n => n + 50)
            }}>{archiveText.more}</AppButton>}
          </>}
        </div>
        <div className="settings-actions settings-danger-actions">
          {(selected || dock) && <AppButton onClick={back}>{archiveText.back}</AppButton>}
          {dock && !selected && <AppButton tone="primary" disabled={loading} onClick={async () => {
            setLoading(true)
            try {
              const result = await restore(dock.entry.key, dock.column)
              if (result) {
                setDock(null)
                setNotice(result === 'cleanup' ? (archiveText.cleanupFailed) : (archiveText.restored))
              } else setNotice(archiveText.conflict)
            } catch {
              setNotice(archiveText.saveFailed)
            } finally { setLoading(false) }
          }}>{archiveText.restore}</AppButton>}
          <AppButton onClick={onClose}>{archiveText.close}</AppButton>
        </div>
      </div>
    </section>
  </div>
}

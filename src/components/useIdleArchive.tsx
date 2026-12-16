import { archiveCopy } from '../../shared/i18n'
import { useCallback, useEffect, useRef, useState } from 'react'
import type { AppState, BoardColumn } from '../../shared/schema'
import { ideReducer, type IdeAction } from '../state'
import { archiveTime, canArchiveDock, dockLastUsed, getIdleCandidates, runIdleArchiveBatch, type Candidate } from '../idle-auto-archive'
import { AppButton } from './AppButton'
import { useDialogFocus } from './dialog-focus'
import { IdleArchiveHistory } from './IdleArchiveHistory'

type Options = {
  state: AppState
  ready: boolean
  read: () => AppState
  blocked: (id: string) => boolean
  apply: (action: IdeAction) => AppState
  persist: (state: AppState) => Promise<boolean>
}
type DockChoice = { column: BoardColumn; allowed: boolean; selected: boolean; activity: number }
type Plan = { mode: 'enable' | 'drafts' | 'now' | 'docks'; rows: Candidate[]; docks: DockChoice[] }
type Report = { keptOpen: number; closed: number; skipped: number; failed: boolean; docks: number }

export function useIdleArchive({ state, ready, read, blocked, apply, persist }: Options) {
  const { idleArchiveEnabled: enabled, idleArchiveIncludeDrafts: drafts, language } = state.settings
  const archiveText = archiveCopy[language]
  const zh = language === 'zh-CN'
  const [plan, setPlan] = useState<Plan | null>(null)
  const [history, setHistory] = useState(false)
  const [report, setReport] = useState<Report | null>(null)
  const [progress, setProgress] = useState<number | null>(null)
  const [done, setDone] = useState(false)
  const busy = progress !== null
  const running = useRef(false)
  const close = () => { if (!running.current) setPlan(null) }
  const ref = useDialogFocus({ isOpen: !!plan, onClose: close })
  const latest = state.sessionHistory.find(e => e.id.startsWith('idle-'))
  const dockCount = state.columns.filter(c => c.docked).length
  const selected = plan?.docks.filter(d => d.selected).map(d => d.column) ?? []
  const total = (plan?.rows.length ?? 0) + selected.length
  const cards = selected.reduce((sum, column) => sum + Object.keys(column.cards).length, 0)
  const manual = plan?.mode === 'now' || plan?.mode === 'docks'

  const change = (on: boolean, include: boolean) => {
    setReport(null)
    persist(apply({ type: 'updateSettings', patch: { idleArchiveEnabled: on, idleArchiveIncludeDrafts: include } }))
  }

  const preview = (mode: Plan['mode']) => {
    if (running.current) return
    const snapshot = read()
    const rows = mode === 'docks' ? [] : getIdleCandidates({
      ...snapshot, settings: { ...snapshot.settings, idleArchiveEnabled: true,
        idleArchiveIncludeDrafts: mode === 'drafts' || snapshot.settings.idleArchiveIncludeDrafts },
    }, Date.now()).filter(({ card }) => !blocked(card.id))
    setDone(false)
    const docks = mode === 'drafts' ? [] : snapshot.columns.filter(c => c.docked).map(column => ({
      column, allowed: canArchiveDock(snapshot, column, blocked), selected: false, activity: dockLastUsed(column),
    }))
    setPlan({ mode, rows, docks })
  }

  const run = useCallback(async (approved?: Candidate[], columns: BoardColumn[] = []) => {
    if (running.current) return
    running.current = true
    setProgress(0)
    const attempted = new Set<string>()
    let keptOpen = 0
    let closed = 0
    let docks = 0
    let failed = false
    try {
      for (const [index, column] of columns.entries()) {
        try {
          if (!canArchiveDock(read(), column, blocked)) continue
          const entry = await window.electronAPI?.saveDockArchive?.(column)
          if (!entry) throw new Error('Dock archive bridge unavailable')
          const current = read()
          if (!canArchiveDock(current, column, blocked)) continue
          const action = {type: 'archiveDock' as const, column, entry: {...entry, position: current.columns.indexOf(column)}}
          const next = ideReducer(current, action)
          if (next === current) continue
          if (!await persist(next)) throw new Error('Workspace save failed')
          if (!canArchiveDock(read(), column, blocked)) {
            await persist(read())
            continue
          }
          apply(action)
          docks++
        } catch {
          failed = true
        } finally {
          setProgress(index + 1)
        }
      }
      const prepare = window.electronAPI?.prepareIdleArchive
      let more = approved === undefined || approved.length > 0
      while (more) {
        if (!prepare) throw new Error('Archive bridge unavailable')
        more = await runIdleArchiveBatch({
          read, blocked, prepare, attempted, approved,
          commit: async items => {
            const current = read()
            const action = { type: 'archiveIdleTabs' as const, items }
            const next = ideReducer(current, action)
            if (next === current) return
            if (!await persist(next)) throw new Error('Archive save failed')
            // 保存等待期间也可能开始新任务。只移除仍与已备份对象完全相同的标签。
            const latest = read()
            const eligible = new Set(getIdleCandidates(latest, Date.now()).map(row => row.card))
            const unchanged = items.filter(({columnId, cardId}) => {
              const original = current.columns.find(c => c.id === columnId)?.cards[cardId]
              return original && eligible.has(original) && !blocked(cardId) &&
                latest.columns.find(c => c.id === columnId)?.cards[cardId] === original
            })
            if (unchanged.length) apply({...action, items: unchanged})
            if (unchanged.length !== items.length) await persist(read())
            // 已落盘的快照是提交点。之后被用户改动的标签继续打开，不能把已存档说成跳过。
            closed += items.length
            keptOpen += items.length - unchanged.length
          },
        })
        setProgress(columns.length + attempted.size)
        // 每批最多 8 个；让出一帧显示进度，不再等旧版的 10 秒定时器。
        if (more) await new Promise(resolve => window.setTimeout(resolve, 16))
      }
    } catch (error) {
      failed = true
      console.error('[idle-archive] Backup failed; leaving uncommitted tabs open.', error)
    } finally {
      setReport({ keptOpen, closed, docks, skipped: (approved?.length ?? attempted.size) + columns.length - docks - closed, failed })
      setProgress(null)
      if (approved) setDone(true)
      running.current = false
    }
  }, [read, blocked, apply, persist])

  useEffect(() => {
    if (!ready || !enabled || plan || history || busy) return
    const timer = window.setTimeout(() => void run(), 3_600_000)
    return () => window.clearTimeout(timer)
  }, [ready, enabled, plan, history, busy, run])

  const confirm = () => {
    if (!plan || running.current || !ready || done) return
    if (!manual) change(true, plan.mode === 'drafts')
    if (total) void run(plan.rows, selected)
    else setPlan(null)
  }

  const summary = report && archiveText.summary(report)
  const progressText = archiveText.progress(progress ?? 0)
  const latestText = latest && archiveText.latest(latest.title, archiveTime(latest.archivedAt, zh))
  const settings = <div className="settings-section">
    <label className="settings-toggle" htmlFor="settings-idle-archive">
      <span>{archiveText.enable}</span>
      <input id="settings-idle-archive" type="checkbox" checked={enabled} disabled={busy || !ready}
        onChange={() => enabled ? change(false, false) : preview('enable')} />
    </label>
    <p className="settings-note">{archiveText.policy}</p>
    {enabled && <label className="settings-toggle" htmlFor="settings-idle-archive-drafts">
      <span>{archiveText.drafts}</span>
      <input id="settings-idle-archive-drafts" type="checkbox" checked={drafts} disabled={busy || !ready}
        onChange={() => drafts ? change(true, false) : preview('drafts')} />
    </label>}
    <div className="settings-actions">
      <AppButton disabled={busy || !ready} onClick={() => preview(enabled ? 'now' : 'enable')}>
        {enabled ? archiveText.now : archiveText.preview}
      </AppButton>
      {!!dockCount && <AppButton disabled={busy || !ready} onClick={() => preview('docks')}>
        {archiveText.archiveDocks} ({dockCount})
      </AppButton>}
      <AppButton disabled={busy} onClick={() => setHistory(true)}>{archiveText.archived}</AppButton>
    </div>
    {enabled && <p className="settings-note" role="status">{busy ? progressText : summary ||
      (archiveText.hourly)}</p>}
    {latestText && <p className="settings-note" style={{ overflowWrap: 'anywhere' }}>{latestText}</p>}
  </div>
  const dialog = history
    ? <IdleArchiveHistory zh={zh} recent={state.sessionHistory} docks={state.archivedDocks ?? []}
        dockCount={ready ? dockCount : 0} organize={() => { setHistory(false); preview('docks') }}
        restore={async (key, column) => {
          const before = read()
          const next = apply({ type: 'restoreDock', key, column })
          if (before === next) return false
          if (!await persist(next)) throw new Error('Workspace save failed')
          try {
            await window.electronAPI?.finishArchiveRestore?.({kind:'dock',key})
          } catch {
            return 'cleanup'
          }
          return true
        }} onClose={() => setHistory(false)} />
    : plan && <div className="structured-preview-layer">
      <div className="structured-preview-backdrop" onClick={close} />
      <section ref={ref} className="structured-preview-dialog idle-archive-dialog" tabIndex={-1}
        data-testid="idle-archive-preview" role="dialog" aria-modal="true" aria-labelledby="idle-archive-title">
        <div className="structured-preview-card">
          <div className="structured-preview-copy">
            <h3 id="idle-archive-title" role="status">{done ? summary : busy ? `${progressText} / ${total}`
              : plan.docks.length ? archiveText.selection(selected.length, cards, plan.rows.length)
              : plan.rows.length ? archiveText.confirmChats(plan.rows.length)
              : archiveText.empty}</h3>
            <p className="settings-note">{done ? (archiveText.restoreHint)
              : plan.docks.length ? archiveText.dockHint
              : archiveText.safety}</p>
            {!done && !manual && <p className="settings-note">{plan.mode === 'drafts'
              ? archiveText.includeHint
              : archiveText.confirmHint}</p>}
          </div>
          <div className="structured-preview-body">
            {!done && !!plan.docks.length && <>
              <label className="settings-toggle">
                <span>{archiveText.selectAll}</span>
                <input type="checkbox" disabled={busy || !plan.docks.some(d => d.allowed)}
                  checked={!!selected.length && plan.docks.every(d => !d.allowed || d.selected)}
                  onChange={e => setPlan({...plan, docks: plan.docks.map(d => ({...d, selected:d.allowed && e.target.checked}))})}/>
              </label>
              {plan.docks.map(d => <label key={d.column.id} className="idle-archive-row">
                <strong><input type="checkbox" checked={d.selected} disabled={busy || !d.allowed}
                  onChange={() => setPlan({...plan, docks: plan.docks.map(row => row === d ? {...d, selected:!d.selected} : row)})}/>
                  {' '}{d.column.workspacePath}</strong>
                <span className="idle-archive-meta">{archiveText.cardsLastUsed(Object.keys(d.column.cards).length)}{archiveText.colon}{archiveTime(d.activity, zh)}
                  {!d.allowed && (archiveText.protectedItem)}</span>
              </label>)}
              {!!plan.rows.length && <strong>{archiveText.additional}</strong>}
            </>}
            {!done && plan.rows.map(({ card, activity, workspacePath }) => <div key={card.id} className="idle-archive-row">
              <strong>{card.title || (archiveText.untitled)}</strong>
              <span className="idle-archive-meta">{workspacePath} · {archiveText.lastUsed}{archiveText.colon}{archiveTime(activity, zh)}
                {card.unread && (archiveText.unread)}
                {(card.draft || card.draftAttachments.length > 0) && (archiveText.draft)}
              </span>
            </div>)}
            {!plan.docks.length && (done || !plan.rows.length) && latestText && <p className="settings-note">{latestText}</p>}
          </div>
          <div className="settings-actions settings-danger-actions">
            {done || (!plan.rows.length && !plan.docks.length && manual) ? <>
              <AppButton onClick={close}>{archiveText.done}</AppButton>
              <AppButton tone="primary" onClick={() => { close(); setHistory(true) }}>{archiveText.review}</AppButton>
            </> : <>
              <AppButton disabled={busy} onClick={close}>{archiveText.cancel}</AppButton>
              <AppButton tone="primary" disabled={busy || !ready || (manual && !total)} onClick={confirm}>
                {manual ? archiveText.confirm
                  : !total ? archiveText.enableOnly
                  : archiveText.enableNow}
              </AppButton>
            </>}
          </div>
        </div>
      </section>
    </div>
  return { settings, dialog }
}

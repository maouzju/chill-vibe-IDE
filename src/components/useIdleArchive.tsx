import { useCallback, useEffect, useRef, useState } from 'react'
import type { AppState, BoardColumn } from '../../shared/schema'
import type { IdeAction } from '../state'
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
type Report = { closed: number; skipped: number; failed: boolean; docks: number }

export function useIdleArchive({ state, ready, read, blocked, apply, persist }: Options) {
  const { idleArchiveEnabled: enabled, idleArchiveIncludeDrafts: drafts, language } = state.settings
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
          const next = apply({type: 'archiveDock', column, entry: {...entry, position: current.columns.indexOf(column)}})
          if (next !== current) docks++
        } catch {
          failed = true
        } finally {
          setProgress(index + 1)
        }
      }
      if (docks) persist(read())
      const prepare = window.electronAPI?.prepareIdleArchive
      let more = approved === undefined || approved.length > 0
      while (more) {
        if (!prepare) throw new Error('Archive bridge unavailable')
        more = await runIdleArchiveBatch({
          read, blocked, prepare, attempted, approved,
          commit: items => {
            const next = apply({ type: 'archiveIdleTabs', items })
            persist(next)
            closed += items.length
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
      setReport({ closed, docks, skipped: (approved?.length ?? attempted.size) + columns.length - docks - closed, failed })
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

  const summary = report && (zh
    ? `已归档 ${report.docks ? report.docks + ' 个分区、' : ''}${report.closed} 个会话，跳过 ${report.skipped} 个。${report.failed ? '备份失败，未完成的项目仍保留。' : report.skipped ? '已变动、过大或记录不完整的项目仍保留。' : ''}`
    : `Archived ${report.docks} workspaces, ${report.closed} chats, skipped ${report.skipped}. ${report.failed ? 'Backup failed. Remaining items stay open.' : ''}`)
  const progressText = zh ? `正在备份并归档… ${progress ?? 0}` : `Backing up and archiving… ${progress ?? 0}`
  const latestText = latest && (zh
    ? `最近归档：${latest.title} · ${archiveTime(latest.archivedAt, zh)}`
    : `Last archived: ${latest.title} · ${archiveTime(latest.archivedAt, zh)}`)
  const settings = <div className="settings-section">
    <label className="settings-toggle" htmlFor="settings-idle-archive">
      <span>{zh ? '自动归档闲置会话' : 'Auto-archive idle chats'}</span>
      <input id="settings-idle-archive" type="checkbox" checked={enabled} disabled={busy || !ready}
        onChange={() => enabled ? change(false, false) : preview('enable')} />
    </label>
    <p className="settings-note">{zh ? '自动检查保留当前标签、固定会话、运行中或定时任务、看板和挂起分区。已关闭会话已单独保存。'
      : 'Automatic checks skip active and pinned tabs, running or scheduled jobs, boards and docked workspaces. Closed chats are stored separately.'}</p>
    {enabled && <label className="settings-toggle" htmlFor="settings-idle-archive-drafts">
      <span>{zh ? '也归档未读或带草稿的会话（恢复草稿和附件，不自动发送）'
        : 'Include unread chats and drafts (restore drafts and attachments without sending)'}</span>
      <input id="settings-idle-archive-drafts" type="checkbox" checked={drafts} disabled={busy || !ready}
        onChange={() => drafts ? change(true, false) : preview('drafts')} />
    </label>}
    <div className="settings-actions">
      <AppButton disabled={busy || !ready} onClick={() => preview(enabled ? 'now' : 'enable')}>
        {enabled ? zh ? '立即归档' : 'Archive now' : zh ? '预览待归档会话' : 'Preview eligible chats'}
      </AppButton>
      {!!dockCount && <AppButton disabled={busy || !ready} onClick={() => preview('docks')}>
        {zh ? '归档挂起分区' : 'Archive docked workspaces'} ({dockCount})
      </AppButton>}
      <AppButton disabled={busy} onClick={() => setHistory(true)}>{zh ? '已归档' : 'Archived'}</AppButton>
    </div>
    {enabled && <p className="settings-note" role="status">{busy ? progressText : summary ||
      (zh ? '已开启，每小时自动检查一次。' : 'Enabled. Checks automatically every hour.')}</p>}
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
          await window.electronAPI?.finishArchiveRestore?.({kind:'dock',key})
          return true
        }} onClose={() => setHistory(false)} />
    : plan && <div className="structured-preview-layer">
      <div className="structured-preview-backdrop" onClick={close} />
      <section ref={ref} className="structured-preview-dialog idle-archive-dialog" tabIndex={-1}
        data-testid="idle-archive-preview" role="dialog" aria-modal="true" aria-labelledby="idle-archive-title">
        <div className="structured-preview-card">
          <div className="structured-preview-copy">
            <h3 id="idle-archive-title" role="status">{done ? summary : busy ? `${progressText} / ${total}`
              : plan.docks.length ? zh ? `已选 ${selected.length} 个分区（${cards} 张卡片）${plan.rows.length ? '，另有 ' + plan.rows.length + ' 个闲置会话' : ''}` : `${selected.length} workspaces (${cards} cards) + ${plan.rows.length} idle chats`
              : plan.rows.length ? zh ? `确认归档这 ${plan.rows.length} 个会话？` : `Archive these ${plan.rows.length} chats?`
              : zh ? '暂无可归档会话' : 'No eligible chats'}</h3>
            <p className="settings-note">{done ? (zh ? '在「已归档」查看内容或恢复分区。单个会话可从项目的「会话历史」恢复。' : 'Review or restore workspaces in Archived. Restore chats from Session History.')
              : plan.docks.length ? zh ? '勾选的分区将从顶栏移出，连同布局、看板、未读和草稿一起保存。只执行这一次，可整区恢复。' : 'Selected workspaces leave the top bar. Layouts, boards, unread chats and drafts are saved together. One time only.'
              : zh ? '每个项目保留最近 20 个会话，只归档闲置超过 7 天的会话。先备份再收起，不删除聊天内容。'
              : 'Keep the 20 most recent chats per project. Only chats idle for over 7 days are archived. Backups are saved first.'}</p>
            {!done && !manual && <p className="settings-note">{plan.mode === 'drafts'
              ? zh ? '确认后，也会归档未读和草稿。草稿不会发送。' : 'Also include unread chats and drafts. Drafts will not be sent.'
              : zh ? '确认后开启每小时自动归档，默认保留未读和草稿。' : 'Confirm to enable hourly auto-archive. Unread chats and drafts stay open by default.'}</p>}
          </div>
          <div className="structured-preview-body">
            {!done && !!plan.docks.length && <>
              <label className="settings-toggle">
                <span>{zh ? '全选可归档的挂起分区' : 'Select all eligible docked workspaces'}</span>
                <input type="checkbox" disabled={busy || !plan.docks.some(d => d.allowed)}
                  checked={!!selected.length && plan.docks.every(d => !d.allowed || d.selected)}
                  onChange={e => setPlan({...plan, docks: plan.docks.map(d => ({...d, selected:d.allowed && e.target.checked}))})}/>
              </label>
              {plan.docks.map(d => <label key={d.column.id} className="idle-archive-row">
                <strong><input type="checkbox" checked={d.selected} disabled={busy || !d.allowed}
                  onChange={() => setPlan({...plan, docks: plan.docks.map(row => row === d ? {...d, selected:!d.selected} : row)})}/>
                  {' '}{d.column.workspacePath}</strong>
                <span className="idle-archive-meta">{Object.keys(d.column.cards).length} {zh ? '张卡片 · 上次使用' : 'cards · Last used'}：{archiveTime(d.activity, zh)}
                  {!d.allowed && (zh ? ' · 运行中、有任务关联或需保留工作区' : ' · Active, linked or required workspace')}</span>
              </label>)}
              {!!plan.rows.length && <strong>{zh ? '此外将归档以下闲置会话' : 'Also archive these idle chats'}</strong>}
            </>}
            {!done && plan.rows.map(({ card, activity, workspacePath }) => <div key={card.id} className="idle-archive-row">
              <strong>{card.title || (zh ? '未命名会话' : 'Untitled chat')}</strong>
              <span className="idle-archive-meta">{workspacePath} · {zh ? '上次使用' : 'Last used'}：{archiveTime(activity, zh)}
                {card.unread && (zh ? ' · 未读' : ' · Unread')}
                {(card.draft || card.draftAttachments.length > 0) && (zh ? ' · 有草稿' : ' · Draft')}
              </span>
            </div>)}
            {!plan.docks.length && (done || !plan.rows.length) && latestText && <p className="settings-note">{latestText}</p>}
          </div>
          <div className="settings-actions settings-danger-actions">
            {done || (!plan.rows.length && !plan.docks.length && manual) ? <>
              <AppButton onClick={close}>{zh ? '完成' : 'Done'}</AppButton>
              <AppButton tone="primary" onClick={() => { close(); setHistory(true) }}>{zh ? '查看已归档' : 'View archived chats'}</AppButton>
            </> : <>
              <AppButton disabled={busy} onClick={close}>{zh ? '取消' : 'Cancel'}</AppButton>
              <AppButton tone="primary" disabled={busy || !ready || (manual && !total)} onClick={confirm}>
                {manual ? zh ? '确认并立即归档' : 'Confirm and archive'
                  : !total ? zh ? '确认开启' : 'Enable'
                  : zh ? '开启并立即归档' : 'Enable and archive now'}
              </AppButton>
            </>}
          </div>
        </div>
      </section>
    </div>
  return { settings, dialog }
}

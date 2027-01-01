import { useEffect, useRef, useState } from 'react'
import { projectPreferencesFor } from '../../shared/codex-chat-settings'
import { projectProfileId } from '../../shared/default-state'
import { MAX_PROJECT_LAUNCH_TRIGGERS, type AppSettings, type BoardColumn, type ProjectSchedule } from '../../shared/schema'
import { buildModelPickerOptions, getModelPickerOptionKey, getModelLabel, isToolCardModel, type ModelPickerCustomization } from '../../shared/models'
import { getLocaleText, scheduleFormCopy } from '../../shared/i18n'
import { getReasoningOptionsForModel } from '../../shared/reasoning'
import { exceedsLaunchLimit, expired, runTimes, nextRun, scheduleDuration, scheduleRunView } from '../project-schedules'
import { isSameWorkspacePath } from '../workspace-entry-remap'
import { CloseIcon, IconButton, PlusIcon } from './Icons'

const week = [1, 2, 3, 4, 5, 6, 0]
const workdays = week.slice(0, 5)
const fresh = (path: string): ProjectSchedule => ({
  id: crypto.randomUUID(), path, enabled: true, prompt: '', days: week, time: '09:00',
  launch: false, idle: true, next: 0,
})

export function ProjectSchedules({ path, settings, customization, tasks, columns, openRun, zh, launchFailed, change, setProfiles, setPreferences, close }: {
  path: string
  settings: AppSettings
  customization: ModelPickerCustomization
  tasks: ProjectSchedule[]
  columns: BoardColumn[]
  openRun: (taskId: string) => Promise<boolean>
  zh: boolean
  launchFailed: boolean
  setPreferences: (prefs: NonNullable<AppSettings['projectPreferences']>) => void
  setProfiles: (profiles: NonNullable<AppSettings['projectProfiles']>) => void
  change: (id: string, task?: ProjectSchedule) => void
  close: () => void
}) {
  const [scheduled, setScheduled] = useState(false)
  const prefs = projectPreferencesFor(settings, path)
  const dialog = useRef<HTMLDialogElement>(null)
  const items = tasks.filter(t => isSameWorkspacePath(path, t.path))
  const [blockedId, setBlockedId] = useState('')
  const [draft, updateDraft] = useState<ProjectSchedule | null>(() => items.length ? null : fresh(path))
  const setDraft = (next: ProjectSchedule | null) => {
    setBlockedId('')
    updateDraft(next)
  }
  const [limit, setLimit] = useState('')
  const agent = draft?.agent
  const models = buildModelPickerOptions({
    current: agent ?? {provider:'codex',model:''}, customization, localModelEntries: settings.localModelEntries,
  }).filter(m => !m.usesConfiguredDefault && !isToolCardModel(m.model))
  const efforts = agent ? getReasoningOptionsForModel(agent.provider, agent.model, settings.language)
    .filter(e => e.value !== 'ultracode') : []
  const [now, setNow] = useState(Date.now)
  const [removing, setRemoving] = useState('')
  const [opening, setOpening] = useState('')
  const [openFailed, setOpenFailed] = useState('')
  useEffect(() => {
    const node = dialog.current!
    node.showModal()
    const timer = window.setInterval(() => setNow(Date.now()), 5000)
    return () => { window.clearInterval(timer); node.close() }
  }, [])
  const language = zh ? 'zh-CN' : 'en'
  const text = getLocaleText(language)
  const form = scheduleFormCopy[language]
  const label = (cn: string, en: string) => zh ? cn : en
  const days = zh ? [...'日一二三四五六'] : ['Su','Mo','Tu','We','Th','Fr','Sa']
  const daily = label('每天','Daily')
  const weekdays = label('工作日','Weekdays')
  const canLaunch = Boolean(window.electronAPI?.syncProjectLaunch)
  const save = (candidate: ProjectSchedule) => {
    if (canLaunch && exceedsLaunchLimit(tasks, columns, candidate)) {
      setBlockedId(candidate.id)
      return
    }
    change(candidate.id, candidate)
    setDraft(null)
  }
  const launchWarning = <small role="alert">{form.launchLimit(MAX_PROJECT_LAUNCH_TRIGGERS)}</small>
  const follow = label('跟随新会话','New session defaults')
  const plan = label('计划模式','Plan mode')
  const describeAgent = (task: ProjectSchedule) => {
    const selected = task.agent
    if (!selected) return follow
    const key = getModelPickerOptionKey(selected)
    const model = models.find(m => getModelPickerOptionKey(m) === key)?.label
      ?? getModelLabel(selected.provider, selected.model)
    const effort = getReasoningOptionsForModel(selected.provider, selected.model, settings.language)
      .find(e => e.value === selected.reasoningEffort)
    return effort ? model + ' · ' + effort.label : model
  }
  const times = draft ? [draft.time, ...(draft.extraTimes ?? [])] : []
  const duplicate = new Set(times).size !== times.length
  const valid = draft?.prompt.trim() && draft.days.length && !times.includes('') && !duplicate
  const setTimes = ([time, ...extraTimes]: string[]) => {
    if (draft && time !== undefined) setDraft({ ...draft, time, extraTimes: extraTimes.length ? extraTimes : undefined })
  }
  const addTime = () => {
    const [hour, minute] = times.at(-1)!.split(':').map(Number)
    for (let offset = 0; offset < 1440; offset++) {
      const total = ((hour! + 1) * 60 + minute! + offset) % 1440
      const value = [Math.floor(total / 60), total % 60].map(n => String(n).padStart(2, '0')).join(':')
      if (!times.includes(value)) return setTimes([...times, value])
    }
  }
  const cancel = label('取消','Cancel')
  const lastRun = (task: ProjectSchedule) => {
    const view = scheduleRunView(task, columns)
    if (!view || !task.last) return null
    const status = text.scheduleRunStatus[view.status]
    const time = new Date(task.last).toLocaleString(zh ? 'zh-CN' : 'en', {
      month:'numeric', day:'numeric', hour:'2-digit', minute:'2-digit',
    })
    return (
      <div className="schedule-last-run" data-outcome={view.status}>
        <div>
          <small>{text.scheduleLastRun(time)} · <strong>{status}</strong></small>
          {view.summary && <span title={view.summary}>{view.summary}</span>}
          {openFailed === task.id && <small role="alert">{text.scheduleOpenFailed}</small>}
        </div>
        {view.columnId ? (
          <button type="button" disabled={!!opening} onClick={async () => {
            setOpening(task.id)
            setOpenFailed('')
            const opened = await openRun(task.id)
            if (opened) close()
            else {
              setOpenFailed(task.id)
              setOpening('')
            }
          }}>
            {opening === task.id ? text.scheduleOpening : text.scheduleViewChat}
          </button>
        ) : <small>{text.scheduleUnavailable}</small>}
      </div>
    )
  }
  return (
    <dialog className="project-schedules" ref={dialog} onCancel={close} aria-labelledby="schedule-title">
      <header>
        <div>
          <h2 id="schedule-title">{label('项目设置','Project settings')}</h2>
          <small>{path}</small>
        </div>
        <IconButton label={label('关闭','Close')} onClick={close}><CloseIcon /></IconButton>
      </header>
      <div className="project-tabs" role="tablist" aria-label={label('项目设置','Project settings')}>
        {[label('常规','General'),label('计划任务','Scheduled tasks')].map((title,index) =>
          <button key={title} type="button" role="tab" id={'project-tab-' + index}
            aria-controls="project-panel" aria-selected={scheduled === Boolean(index)}
            tabIndex={scheduled === Boolean(index) ? 0 : -1}
            onKeyDown={e => {
              if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return
              e.preventDefault()
              setScheduled(!scheduled)
              document.getElementById('project-tab-' + (1 - index))?.focus()
            }}
            onClick={() => setScheduled(Boolean(index))}>{title}</button>)}
      </div>
      <div role="tabpanel" id="project-panel" aria-labelledby={'project-tab-' + Number(scheduled)}>
      {!scheduled ? <>
      <section className="project-profiles">
        <h3>{label('默认接口','Default profiles')}</h3>
        {(['codex','claude','gemini'] as const).map(provider => {
          const collection = settings.providerProfiles[provider]
          const profiles = collection.profiles.filter(p => p.authMode === 'cli-login' || p.apiKey.trim())
          const selected = projectProfileId(settings, path, provider) ?? ''
          if (provider !== 'codex' && !profiles.length && !selected) return null
          const name = {codex:'Codex',claude:'Claude',gemini:'Gemini'}[provider]
          return <label key={provider}>
            <span>{name}</span>
            <select aria-label={name + label(' 默认接口',' default profile')} value={selected}
              disabled={!profiles.length && !selected}
              onChange={e => {
                const profileId = e.target.value
                const rest = (settings.projectProfiles ?? []).filter(p => p.provider !== provider || !isSameWorkspacePath(path,p.path))
                setProfiles(profileId ? [...rest, {path,provider,profileId}] : rest)
              }}>
              <option value="">{label('跟随全局','Follow global')}</option>
              {selected && !profiles.some(p => p.id === selected) &&
                <option value={selected} disabled>{label('接口已失效，请重新选择','Unavailable · choose again')}</option>}
              {profiles.map(p => <option key={p.id} value={p.id}>{p.name || p.baseUrl || name}</option>)}
            </select>
          </label>
        })}
        <small>{settings.providerProfiles.codex.profiles.some(p => p.authMode === 'cli-login' || p.apiKey.trim())
          ? label('新会话和计划任务使用所选接口。已有对话保留原接口。','Applies to new chats and scheduled runs. Existing chats keep their profiles.')
          : label('请先在「接口」页添加 Codex 账号或 API。','Add a Codex account or API profile under Routing first.')}</small>
      </section>
      <section className="project-profiles">
        <h3>{label('会话偏好','Chat preferences')}</h3>
        {(['codexFastMode','replySuggestions'] as const).map(field => {
          const fast = field === 'codexFastMode'
          const global = settings[field]
          return <label key={field}>
            <span>{fast ? text.sessionFastLabel : text.replyLabel}</span>
            <select value={String(prefs?.[field] ?? 'global')} onChange={event => {
              const value = event.target.value
              const next = value === 'global' ? undefined : value === 'true'
              if (fast && (next ?? global) && !(prefs?.[field] ?? global) &&
                  !window.confirm(label('为本项目开启快速模式？用量和费用可能大幅增加。','Enable fast mode for this project? Usage and costs may increase significantly.'))) return
              const list = (settings.projectPreferences ?? []).filter(p => !isSameWorkspacePath(path,p.path))
              const updated = { ...prefs, path, [field]: next }
              if (updated.codexFastMode !== undefined || updated.replySuggestions !== undefined) list.push(updated)
              setPreferences(list)
            }}>
              <option value="global">{text.sessionFastGlobal(global)}</option>
              <option value="true">{text.sessionFastOn}</option>
              <option value="false">{text.sessionFastOff}</option>
            </select>
          </label>
        })}
        <small>{label('单个会话另有设置时，以会话设置为准。','Individual chat settings take precedence.')}</small>
      </section>
      </> : <>
      {launchFailed && <p role="alert">{label('Windows 启动计划同步失败，请检查任务计划程序。','Could not sync Windows Task Scheduler.')}</p>}
      {!draft && items.map(t => (
        <article key={t.id}>
          <strong>{t.days.length === 7 ? daily : t.days.join() === workdays.join() ? weekdays :
            (zh ? '每周' : '') + t.days.map(d => days[d]).join('、')} · {runTimes(t).join('  ·  ')}</strong>
          <div>{t.prompt}</div>
          <small>{describeAgent(t)}
            {t.planMode && ' · ' + plan}
            {t.duration && label(' · 截至 ',' · Until ') + t.duration.until}
          </small>
          <small>{expired(t,now) ? label('已到期','Expired') : !t.enabled ? label('已暂停','Paused')
            : expired(t,t.next) ? label('已结束','Finished') : t.next <= now
            ? label('等待执行','Queued') : label('下次 ','Next ') + new Date(t.next).toLocaleString(zh ? 'zh-CN' : 'en', {month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit'})}
            {t.idle && label(' · 仅项目空闲时',' · When idle')}
            {t.launch && label(' · 自动启动',' · Auto-launch')}
          </small>
          {lastRun(t)}
          {blockedId === t.id && launchWarning}
          <footer>
            {removing === t.id ? <>
              <button onClick={() => setRemoving('')}>{cancel}</button>
              <button onClick={() => { change(t.id); setRemoving('') }}>{label('确认删除','Confirm delete')}</button>
            </> : <>
              <button onClick={() => setRemoving(t.id)}>{label('删除','Delete')}</button>
              {!expired(t,now) && <button onClick={() => save({ ...t, enabled: !t.enabled, next: nextRun(t,new Date()) })}>
                {t.enabled ? label('暂停','Pause') : label('恢复','Resume')}
              </button>}
              <button onClick={() => {
                setLimit(String(t.duration?.days ?? ''))
                setDraft(t)
                setRemoving('')
              }}>{expired(t,now) ? label('重新设置','Reschedule') : label('编辑','Edit')}</button>
            </>}
          </footer>
        </article>
      ))}
      {!draft ? <button className="schedule-primary" onClick={() => { setLimit(''); setDraft(fresh(path)) }}>{label('添加任务','Add task')}</button> :
        <form onSubmit={event => {
          event.preventDefault()
          if (!valid) return
          const [time, ...extraTimes] = runTimes(draft)
          const next = nextRun(draft,new Date())
          const duration = draft.duration?.days === Number(limit) && !expired(draft,Date.now())
            ? draft.duration : scheduleDuration(limit ? Number(limit) : undefined,next)
          save({ ...draft, time: time!, extraTimes: extraTimes.length ? extraTimes : undefined, prompt: draft.prompt.trim(), next, duration })
        }}>
          <label>{form.prompt}
            <textarea required maxLength={12000} rows={3} value={draft.prompt}
              placeholder={label('例如：检查昨天的提交，列出可能影响发布的问题。','Review yesterday’s commits for release risks.')}
              onChange={e => setDraft({...draft, prompt:e.target.value})} />
          </label>
          <section>
            <div className="schedule-row">
              <strong>{form.repeat}</strong>
              {[week, workdays, week.slice(5)].map((preset,i) =>
                <button type="button" key={i} aria-pressed={draft.days.join() === preset.join()}
                  onClick={() => setDraft({...draft,days:preset})}>{[daily, weekdays, form.weekends][i]}</button>)}
            </div>
            <div className="schedule-days">
              {week.map(d => <button key={d} type="button" aria-pressed={draft.days.includes(d)}
                onClick={() => setDraft({...draft,days:week.filter(day => draft.days.includes(day) !== (day === d))})}>
                {days[d]}
              </button>)}
            </div>
          </section>
          <section>
            <div className="schedule-row">
              <strong>{form.runTimes}</strong>
              <button type="button" onClick={addTime} disabled={times.includes('') || times.length >= 1440}>
                <PlusIcon />{form.addTime}
              </button>
            </div>
            <div className="schedule-times">
              {times.map((time,i) => <div key={i}>
                <input type="time" required aria-label={form.runAt(i + 1)} value={time}
                  onChange={e => setTimes(times.map((v,j) => i === j ? e.target.value : v))} />
                {times.length > 1 && <button type="button" aria-label={form.remove(time)}
                  onClick={() => setTimes(times.filter((_,j) => i !== j))}><CloseIcon /></button>}
              </div>)}
            </div>
            {duplicate && <small role="alert">{form.duplicate}</small>}
          </section>
          <details>
            <summary>{form.options}<small>{describeAgent(draft)}</small></summary>
            <div className="schedule-model">
              <label>{label('执行模型','Model')}
                <select value={agent ? getModelPickerOptionKey(agent) : ''} onChange={e => {
                  const choice = models.find(m => getModelPickerOptionKey(m) === e.target.value)
                  setDraft({...draft,agent:choice ? {provider:choice.provider,model:choice.model} : undefined})
                }}>
                  <option value="">{follow}</option>
                  {models.map(m => <option key={getModelPickerOptionKey(m)} value={getModelPickerOptionKey(m)}>{m.label}</option>)}
                </select>
              </label>
              <label>{label('推理强度','Reasoning')}
                <select disabled={!agent || !efforts.length} value={agent?.reasoningEffort ?? ''}
                  onChange={e => agent && setDraft({...draft,agent:{...agent,reasoningEffort:e.target.value || undefined}})}>
                  <option value="">{label('模型默认','Default')}</option>
                  {efforts.map(e => <option key={e.value} value={e.value}>{e.label}</option>)}
                </select>
              </label>
            </div>
            <div className="schedule-options">
              <label title={label('从首次计划执行当天起算，含周末','Calendar days from the first scheduled run')}>
                {label('持续天数','Duration (days)')}
                <input type="number" min={1} max={36500} placeholder={label('不限','No limit')}
                  value={limit} onChange={e => { setBlockedId(''); setLimit(e.target.value) }} />
              </label>
              <label><input type="checkbox" checked={draft.planMode ?? false}
                onChange={e => setDraft({...draft,planMode:e.target.checked})} />{plan}</label>
            </div>
            <label><input type="checkbox" checked={draft.idle} onChange={e => setDraft({...draft,idle:e.target.checked})} />
              {label('等本项目的其他 Agent 都结束后再运行','Wait for all other agents in this project')}</label>
            <label><input type="checkbox" disabled={!canLaunch && !draft.launch} checked={draft.launch}
              onChange={e => setDraft({...draft,launch:e.target.checked})} />
              {label('到点自动打开 Chill Vibe','Launch Chill Vibe at the scheduled time')}</label>
            <small>{canLaunch ? label('需要已登录 Windows。错过的任务在下次打开时补跑一次。','Requires Windows sign-in. Missed runs are combined into one on opening.')
              : label('自动打开仅支持 Windows 桌面正式版。','Auto-launch requires a packaged Windows app.')}</small>
          </details>
          <footer>
            {blockedId === draft.id ? launchWarning :
              <small aria-live="polite">{!draft.days.length ? form.selectDays :
                !duplicate && !times.includes('') && (draft.days.length === 7
                  ? form.runs(times.length, true)
                  : form.runs(draft.days.length * times.length, false))}</small>}
            <button type="button" onClick={() => items.length ? setDraft(null) : close()}>{cancel}</button>
            <button className="schedule-primary" disabled={!valid}>{label('保存任务','Save task')}</button>
          </footer>
        </form>}
      </>}
      </div>
    </dialog>
  )
}

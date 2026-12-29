import { isWakeTimerPeerBackgroundBusy } from './components/wake-timer'
import { MAX_PROJECT_LAUNCH_TRIGGERS, type AppState, type BoardColumn, type ChatCard, type ProjectSchedule } from '../shared/schema'
import { getLayoutTabIds } from '../shared/default-state'
import { latestResultSummary } from './session-result'
import { isSameWorkspacePath } from './workspace-entry-remap'

type LastRun = NonNullable<ProjectSchedule['lastRun']>

export const hasPendingScheduledRun = (state: AppState, cardId: string) =>
  state.settings.projectSchedules?.some(({ lastRun }) =>
    lastRun?.cardId === cardId && !lastRun.entryId && !lastRun.outcome) ?? false

export function updateScheduleList(tasks: ProjectSchedule[], id: string, update?: ProjectSchedule) {
  if (!update) return tasks.filter(task => task.id !== id)
  const current = tasks.find(task => task.id === id)
  if (!current) return [...tasks, update]
  // 编辑表单打开期间也可能派发或跑完，旧表单不拥有执行记录。
  return tasks.map(task => task !== current ? task : { ...update, last: current.last, lastRun: current.lastRun })
}

export function scheduleRunView(task: ProjectSchedule, columns: readonly BoardColumn[]) {
  const run = task.lastRun
  if (!run) return
  const owner = columns.find(c => isSameWorkspacePath(c.workspacePath, task.path) &&
    (run.entryId ? !c.docked : c.cards[run.cardId] && getLayoutTabIds(c.layout).includes(run.cardId)))
  const card = !run.entryId && owner?.cards[run.cardId]
  const status = run.outcome ?? (card && (card.status === 'streaming' || card.backgroundWorkPending) ? 'running'
    : card && card.status === 'error' ? 'failed' : 'dispatched')
  return { status, summary: run.summary, columnId: owner?.id } as const
}

export function mapScheduledRuns(state: AppState, update: (run: LastRun) => LastRun | undefined) {
  if (!state.settings.projectSchedules?.length) return state
  let changed = false
  const projectSchedules = state.settings.projectSchedules.map(task => {
    if (!task.lastRun) return task
    const lastRun = update(task.lastRun)
    if (lastRun === task.lastRun) return task
    changed = true
    return { ...task, lastRun }
  })
  return changed ? { ...state, settings: { ...state.settings, projectSchedules } } : state
}

export function settleScheduledRun(state: AppState, columnId: string, cardId: string, outcome: NonNullable<LastRun['outcome']>) {
  return mapScheduledRuns(state, run => {
    if (run.cardId !== cardId || run.entryId || run.outcome) return run
    const card = state.columns.find(c => c.id === columnId)?.cards[cardId]
    if (!card) return run
    const summary = outcome === 'completed' ? latestResultSummary(card.messages) : ''
    return { ...run, outcome, ...(summary ? { summary } : {}) }
  })
}

export function rebindScheduledRun(state: AppState, entryId: string, cardId: string) {
  return mapScheduledRuns(state, run => {
    if (run.entryId !== entryId) return run
    const rebound = { ...run, cardId }
    delete rebound.entryId
    return rebound
  })
}

type Project = {
  workspacePath: string
  cards: Record<string, { status: string; backgroundWorkPending?: boolean; messages?: ChatCard['messages']; agentPendingUntil?: string }>
}

type ScheduleTimes = Pick<ProjectSchedule, 'time' | 'extraTimes'>

export const runTimes = (task: ScheduleTimes) =>
  [...new Set([task.time, ...(task.extraTimes ?? [])])].sort()

export function nextRun(task: ScheduleTimes & Pick<ProjectSchedule, 'days'>, now: Date) {
  const times = runTimes(task)
  for (let offset = 0; offset <= 7; offset++) {
    let earliest = Infinity
    for (const time of times) {
      const [hour, minute] = time.split(':').map(Number)
      const date = new Date(now.getFullYear(), now.getMonth(), now.getDate() + offset, hour, minute)
      if (date > now && task.days.includes(date.getDay())) earliest = Math.min(earliest, +date)
    }
    if (Number.isFinite(earliest)) return earliest
  }
  throw new Error('Invalid schedule')
}

function localDay(date: Date) {
  return [date.getFullYear(), date.getMonth() + 1, date.getDate()].map(n => String(n).padStart(2, '0')).join('-')
}

export function scheduleDuration(days: number | undefined, first: number) {
  if (days === undefined) return
  const date = new Date(first)
  date.setDate(date.getDate() + days - 1)
  return { days, until: localDay(date) }
}

export function expired(task: ProjectSchedule, now: number) {
  return !!task.duration && localDay(new Date(now)) > task.duration.until
}

export function dueTask<T extends Project>(tasks: ProjectSchedule[], columns: T[], now: number) {
  for (const task of tasks) {
    if (!task.enabled || task.next > now || expired(task, now)) continue
    const projects = columns.filter(c => isSameWorkspacePath(c.workspacePath, task.path))
    if (!projects.length) continue
    if (task.idle && projects.some(c => Object.values(c.cards).some(card =>
      card.status === 'streaming' || (card.backgroundWorkPending && isWakeTimerPeerBackgroundBusy({
        messages: card.messages ?? [], backgroundWorkPending: true, agentPendingUntil: card.agentPendingUntil,
      }))))) continue
    return { task, column: projects[0] }
  }
}

export function exceedsLaunchLimit(tasks: ProjectSchedule[], columns: Project[], candidate: ProjectSchedule) {
  if (!candidate.enabled || !candidate.launch) return false
  const updated = updateScheduleList(tasks, candidate.id, candidate)
  return launchTimes(updated, columns).length > MAX_PROJECT_LAUNCH_TRIGGERS
}

export function launchTimes(tasks: ProjectSchedule[], columns: Project[], now = Date.now()) {
  const times = new Map<string, number>()
  for (const task of tasks) {
    if (!task.enabled || !task.launch || expired(task, now) || !columns.some(c => isSameWorkspacePath(c.workspacePath, task.path))) continue
    const mask = task.days.reduce((bits, day) => bits | (1 << day), 0)
    for (const time of runTimes(task)) {
      const key = time + (task.duration ? '/' + task.duration.until : '')
      times.set(key, (times.get(key) ?? 0) | mask)
    }
  }
  return Array.from(times, ([key, mask]) => key.slice(0,5) + '/' + mask + key.slice(5)).sort()
}

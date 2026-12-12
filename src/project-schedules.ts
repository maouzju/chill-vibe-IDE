import { isWakeTimerPeerBackgroundBusy } from './components/wake-timer'
import type { ChatCard, ProjectSchedule } from '../shared/schema'
import { isSameWorkspacePath } from './workspace-entry-remap'

type Project = {
  workspacePath: string
  cards: Record<string, { status: string; backgroundWorkPending?: boolean; messages?: ChatCard['messages']; agentPendingUntil?: string }>
}

export function nextRun(task: Pick<ProjectSchedule, 'days' | 'time'>, now: Date) {
  const [hour, minute] = task.time.split(':').map(Number)
  for (let offset = 0; offset <= 7; offset++) {
    const date = new Date(now.getFullYear(), now.getMonth(), now.getDate() + offset, hour, minute)
    if (date > now && task.days.includes(date.getDay())) return +date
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

export function launchTimes(tasks: ProjectSchedule[], columns: Project[], now = Date.now()) {
  const times = new Map<string, number>()
  for (const task of tasks) {
    if (!task.enabled || !task.launch || expired(task, now) || !columns.some(c => isSameWorkspacePath(c.workspacePath, task.path))) continue
    const mask = task.days.reduce((bits, day) => bits | (1 << day), 0)
    const key = task.time + (task.duration ? '/' + task.duration.until : '')
    times.set(key, (times.get(key) ?? 0) | mask)
  }
  return Array.from(times, ([key, mask]) => key.slice(0,5) + '/' + mask + key.slice(5)).sort()
}

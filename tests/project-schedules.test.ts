import test from 'node:test'
import assert from 'node:assert/strict'
import { appSettingsSchema } from '../shared/schema.ts'
import { createDefaultSettings, createDefaultState, getFirstPane, normalizeAppSettings } from '../shared/default-state.ts'
import { ideReducer } from '../src/state.ts'
import { scheduleRunView, updateScheduleList } from '../src/project-schedules.ts'
import { nextRun, dueTask, launchTimes, exceedsLaunchLimit } from '../src/project-schedules.ts'
import { launchScript } from '../electron/project-launch.ts'

const now = new Date(2026, 11, 11, 9)
const task = { id: '1', path: 'D:/Git/a', prompt: 'check', time: '09:00', days: [1,2,3,4,5], enabled: true, idle: true, launch: true, next: +now }

const dispatched = () => {
  const state = createDefaultState(task.path)
  const col = state.columns[0]!
  const pane = getFirstPane(col.layout)
  const cardId = pane.activeTabId!
  state.settings.projectSchedules = [{ ...task, last: +now, lastRun: { cardId } }]
  return { state, cardId, columnId: col.id, paneId: pane.id }
}

test('scheduled runs: dispatch and pending are not success, terminal result is bounded and survives a settings edit', () => {
  const { state, cardId, columnId } = dispatched()
  const read = (s: typeof state) => s.settings.projectSchedules![0]!
  assert.deepEqual(appSettingsSchema.parse(state.settings).projectSchedules, state.settings.projectSchedules)
  assert.equal(scheduleRunView(read(state), state.columns)?.status, 'dispatched')
  const pending = ideReducer(state, { type: 'updateCard', cardId, columnId, patch: { backgroundWorkPending: true } })
  assert.equal(scheduleRunView(read(pending), pending.columns)?.status, 'running')
  const replied = ideReducer(state, { type: 'appendMessages', columnId, cardId, messages: [
    { id:'reply', role:'assistant', content:'x'.repeat(900) + '\n**已检查 8 次提交。**', createdAt: now.toISOString() },
  ] })
  const done = ideReducer(replied, { type:'finishProjectScheduleRun', columnId, cardId })
  const result = read(done).lastRun
  assert.deepEqual(result, { cardId, outcome:'completed', summary:'已检查 8 次提交。' })
  assert.deepEqual(updateScheduleList([read(done)], task.id, { ...task, prompt:'改过的要求' })[0]?.lastRun, result)
  const later = ideReducer(done, { type:'updateCard', cardId, columnId, patch:{status:'error'} })
  assert.deepEqual(read(later).lastRun, result, 'a manual follow-up must not overwrite the scheduled result')
})

test('a failed or stopped scheduled run is not a success; a stale completion cannot settle a newer run', () => {
  const {state, cardId, columnId} = dispatched()
  const failed = ideReducer(state, {type:'updateCard',cardId,columnId,patch:{status:'error'}})
  assert.equal(failed.settings.projectSchedules?.[0]?.lastRun?.outcome,'failed')
  const stopped = ideReducer(state, {type:'finishStoppedStream',cardId,columnId,unread:false})
  assert.equal(stopped.settings.projectSchedules?.[0]?.lastRun?.outcome,'stopped')
  state.settings.projectSchedules![0]!.lastRun = {cardId:'newer'}
  assert.equal(ideReducer(state,{type:'finishProjectScheduleRun',columnId,cardId}),state)
})

test('only the scheduled turn’s automatic recovery can replace its failure with the recovered result', () => {
  const { state, cardId, columnId } = dispatched()
  const target = { columnId, cardId }
  const prompt = { id: 'first', role: 'user' as const, content: task.prompt, createdAt: now.toISOString() }
  const sent = ideReducer(state, { ...target, type: 'appendMessages', messages: [prompt] })
  const failed = ideReducer(sent, { ...target, type: 'updateCard', patch: { status: 'error' } })
  const retry = { ...target, type: 'retryProjectScheduleRun' as const, promptId: prompt.id }
  const read = (s: typeof state) => s.settings.projectSchedules![0]!.lastRun
  const followup = ideReducer(failed, { ...target, type: 'appendMessages', messages: [{ ...prompt, id: 'next' }] })
  assert.equal(read(ideReducer(followup, retry))?.outcome, 'failed')
  assert.equal(read(ideReducer(failed, { ...target, type: 'finishProjectScheduleRun' }))?.outcome, 'failed')
  const recovering = ideReducer(failed, retry)
  assert.equal(read(recovering)?.outcome, undefined)
  const replied = ideReducer(recovering, { ...target, type: 'appendMessages', messages: [
    { ...prompt, id: 'result', role: 'assistant', content: 'Recovered.' },
  ] })
  const done = ideReducer(replied, { ...target, type: 'finishProjectScheduleRun' })
  assert.deepEqual(read(done), { cardId, outcome: 'completed', summary: 'Recovered.' })
  assert.deepEqual(read(ideReducer(done, retry)), read(done))
})

test('schedule links follow exact archive and restored card ids, not titles; deleting the archive retires the link', () => {
  const {state, cardId, columnId, paneId} = dispatched()
  const withMessage=ideReducer(state,{type:'appendMessages',cardId,columnId,messages:[
    {id:'reply',role:'assistant',content:'done',createdAt:now.toISOString()},
  ]})
  const done=ideReducer(withMessage,{type:'finishProjectScheduleRun',columnId,cardId})
  const closed=ideReducer(done,{type:'closeTab',columnId,paneId,tabId:cardId,archiveEntryId:'scheduled-archive'})
  const entry=closed.sessionHistory[0]!
  const read=(s:typeof state)=>s.settings.projectSchedules![0]!.lastRun
  assert.equal(read(closed)?.entryId,entry.id)
  assert.equal(read(closed)?.summary,'done')
  const imported=ideReducer(closed,{type:'importExternalSession',columnId,paneId,entry})
  const reopened=ideReducer(imported,{type:'removeSessionHistory',entryIds:[entry.id]})
  const restoredId=getFirstPane(reopened.columns[0]!.layout).activeTabId!
  assert.notEqual(restoredId,cardId)
  assert.deepEqual(read(reopened),{cardId:restoredId,outcome:'completed',summary:'done'})
  const deleted=ideReducer(closed,{type:'removeSessionHistory',entryIds:[entry.id]})
  assert.equal(read(deleted),undefined)
})
const cols: Parameters<typeof launchTimes>[1] = [{ workspacePath: 'd:\\Git\\a', cards: {} }, { workspacePath: 'D:/Git/b', cards: { b: {status:'streaming'} } }]
test('local weekly boundaries and missed runs', () => {
  assert.equal(nextRun(task, now), +new Date(2026,11,14,9))
  assert.equal(nextRun({...task, days:[5]}, now), +new Date(2026,11,18,9))
  assert.equal(nextRun(task, new Date(+now-1)), +now)
  assert.equal(dueTask([task],cols,+now-1), undefined)
  assert.equal(dueTask([task],cols,+now)?.task.id,'1')
  assert.equal(dueTask([{...task,enabled:false}],cols,+now),undefined)
  assert.equal(dueTask([task],cols.slice(1),+now),undefined)
})
test('all columns of same project block dispatch until idle', () => {
  const monitor = {status:'idle',backgroundWorkPending:true,messages:[]}
  assert.equal(dueTask([task],[{workspacePath:task.path,cards:{monitor}}],+now)?.task.id,'1')
  for(const card of [{status:'streaming'}, {status:'idle',backgroundWorkPending:true,agentPendingUntil:'2027-01-01',messages:[]}]) {
    const busy = [...cols,{workspacePath:task.path,cards:{x:card}}]
    assert.equal(dueTask([task],busy,+now),undefined)
    assert.equal(dueTask([{...task,idle:false}],busy,+now)?.task.id,'1')
  }
})
test('settings survive normalization and invalid clocks rejected',()=>{
  const settings = normalizeAppSettings({...createDefaultSettings(), projectSchedules:[task]})
  assert.deepEqual(appSettingsSchema.parse(settings).projectSchedules,[task])
  assert.equal(appSettingsSchema.safeParse({...settings,projectSchedules:[{...task,time:'24:00'}]}).success,false)
})
test('only active open projects contribute unique Windows triggers, never prompt text',()=>{
  assert.deepEqual(launchTimes([task,task],cols),['09:00/62'])
  assert.deepEqual(launchTimes([task],[]),[])
  assert.deepEqual(launchTimes([{...task,launch:false}],cols),[])
  assert.throws(()=>launchScript(['09:00/62;echo'],'exe'))
  assert.match(launchScript([],'exe'),/DeleteTask/)
  assert.match(launchScript(['09:00/62'],'exe'),/RegisterTaskDefinition/)
  // A PC asleep at the trigger minute must catch up when it wakes, not skip the run.
  assert.match(launchScript(['09:00/62'],'exe'),/StartWhenAvailable=\$true/)
})

test('fixed model and duration survive reload; expiration stops catch-up and launch', () => {
  const limited = {...task, agent:{provider:'claude' as const,model:'claude-opus-5-5',reasoningEffort:'high'}, planMode:true,
    duration:{days:3,until:'2026-12-13'}}
  const settings = normalizeAppSettings({...createDefaultSettings(),projectSchedules:[limited]})
  assert.deepEqual(appSettingsSchema.parse(settings).projectSchedules,[limited])
  assert.ok(dueTask([limited],cols,+new Date(2026,11,13,23,59)))
  assert.equal(dueTask([limited],cols,+new Date(2026,11,14)),undefined)
  assert.deepEqual(launchTimes([task,limited],cols,+now),['09:00/62','09:00/62/2026-12-13'])
  assert.deepEqual(launchTimes([limited],cols,+new Date(2026,11,14)),[])
  assert.match(launchScript(['09:00/62/2026-12-13'],'exe'),/EndBoundary='2026-12-13T23:59:59'/)
  assert.throws(()=>launchScript(['09:00/62/2026-12-13;echo'],'exe'))
})
test('duration counts local dates inclusively across years', async () => {
  const { scheduleDuration } = await import('../src/project-schedules.ts')
  const first = +new Date(2026,11,31,9)
  assert.deepEqual(scheduleDuration(3,first),{days:3,until:'2027-01-02'})
  assert.deepEqual(scheduleDuration(1,first),{days:1,until:'2026-12-31'})
  assert.equal(scheduleDuration(undefined,first),undefined)
})

test('multiple local times survive reload, skip missed slots and merge Windows triggers', () => {
  const multi = { ...task, time:'03:00', extraTimes:['07:00','05:15','04:00','06:00','04:00'] }
  const settings = appSettingsSchema.parse({ ...createDefaultSettings(), projectSchedules:[multi] })
  const saved = normalizeAppSettings(settings).projectSchedules![0]!
  const friday = (hour:number, minute=0) => new Date(2026,11,11,hour,minute)
  assert.equal(nextRun(saved, friday(3)), +friday(4))
  assert.equal(nextRun(saved, friday(5,10)), +friday(5,15))
  assert.equal(nextRun(saved, friday(7)), +new Date(2026,11,14,3))
  assert.deepEqual(launchTimes([saved,{...task,time:'04:00',days:[0]}],[{workspacePath:task.path,cards:{}}]),
    ['03:00/62','04:00/63','05:15/62','06:00/62','07:00/62'])
  assert.equal(appSettingsSchema.safeParse({...settings, projectSchedules:[{...multi, extraTimes:['24:00']}]}).success,false)
})

test('schedules respect case-sensitive workspace roots and Windows paths', () => {
  const upper = {workspacePath:'/home/Repo',cards:{}}
  const lower = {workspacePath:'/home/repo',cards:{}}
  const job = {...task,path:upper.workspacePath}
  assert.equal(dueTask([job],[lower,upper],+now)?.column,upper)
  assert.deepEqual(launchTimes([job],[lower],+now),[])
  assert.equal(dueTask([task],cols,+now)?.column,cols[0])
})

test('checks Windows launch capacity after merging active projects and replacing edits', () => {
  const times = Array.from({length:49}, (_,i) => '00:' + String(i).padStart(2,'0'))
  const full = {...task,time:times[0]!,extraTimes:times.slice(1,48)}
  const more = {...task,id:'2',path:'D:/Git/b',time:times[48]!}
  assert.equal(exceedsLaunchLimit([full],cols,more),true)
  assert.equal(exceedsLaunchLimit([],cols,{...full,extraTimes:times.slice(1)}),true)
  assert.equal(exceedsLaunchLimit([full],cols,{...more,time:full.time}),false)
  assert.equal(exceedsLaunchLimit([full],cols,{...more,id:task.id}),false)
  assert.equal(exceedsLaunchLimit([full],cols,{...more,launch:false}),false)
  assert.equal(exceedsLaunchLimit([full],cols,{...more,enabled:false}),false)
  assert.equal(exceedsLaunchLimit([full],cols,{...more,time:full.time,duration:{days:2,until:'2099-01-02'}}),true)
  assert.doesNotThrow(() => launchScript(launchTimes([full],cols),'exe'))
  assert.throws(() => launchScript(launchTimes([full,more],cols),'exe'),/trigger count/)
})

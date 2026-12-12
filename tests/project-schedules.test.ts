import test from 'node:test'
import assert from 'node:assert/strict'
import { appSettingsSchema } from '../shared/schema.ts'
import { createDefaultSettings, normalizeAppSettings } from '../shared/default-state.ts'
import { nextRun, dueTask, launchTimes } from '../src/project-schedules.ts'
import { launchScript } from '../electron/project-launch.ts'

const now = new Date(2026, 11, 11, 9)
const task = { id: '1', path: 'D:/Git/a', prompt: 'check', time: '09:00', days: [1,2,3,4,5], enabled: true, idle: true, launch: true, next: +now }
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

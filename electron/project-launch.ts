import { MAX_PROJECT_LAUNCH_TRIGGERS } from '../shared/schema.js'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

// Only schedule boundaries cross IPC. Neither user instructions nor project paths belong in Windows tasks.
export function launchScript(times: string[], exe: string) {
  if (!Array.isArray(times) || times.length > MAX_PROJECT_LAUNCH_TRIGGERS) throw new Error(`Invalid trigger count (max ${MAX_PROJECT_LAUNCH_TRIGGERS})`)
  const triggers = times.map(value => {
    if (typeof value !== 'string' || !/^([01]\d|2[0-3]):[0-5]\d\/[1-9]\d{0,2}(?:\/\d{4}-\d{2}-\d{2})?$/.test(value) ||
      Number(value.split('/')[1]) > 127) throw new Error('Invalid trigger')
    const [time, mask, until] = value.split('/')
    if (until && (!Number.isFinite(Date.parse(until)) || new Date(until).toISOString().slice(0,10) !== until)) {
      throw new Error('Invalid end date')
    }
    return [
      '$t=$def.Triggers.Create(3)',
      "$t.StartBoundary='2020-01-05T" + time + ":00'",
      '$t.WeeksInterval=1',
      '$t.DaysOfWeek=' + mask,
      ...(until ? ["$t.EndBoundary='" + until + "T23:59:59'"] : []),
    ].join('\n')
  })
  return [
    "$ErrorActionPreference='Stop'",
    "$name='ChillVibe-Projects-'+[Security.Principal.WindowsIdentity]::GetCurrent().User.Value",
    "$service=New-Object -ComObject Schedule.Service",
    '$service.Connect()',
    "$root=$service.GetFolder('\\')",
    ...(times.length ? [
      '$def=$service.NewTask(0)',
      '$def.Settings.DisallowStartIfOnBatteries=$false',
      '$def.Settings.StopIfGoingOnBatteries=$false',
      // Catch up a run the PC slept through instead of silently skipping it.
      '$def.Settings.StartWhenAvailable=$true',
      "$def.Settings.ExecutionTimeLimit='PT0S'",
      '$def.Settings.MultipleInstances=2',
      ...triggers,
      '$action=$def.Actions.Create(0)',
      "$action.Path='" + exe.replaceAll("'", "''") + "'",
      "$action.Arguments='--project-schedule'",
      '$null=$root.RegisterTaskDefinition($name,$def,6,$null,$null,3)',
    ] : [
      'if ($root.GetTasks(0) | Where-Object Name -eq $name) { $root.DeleteTask($name,0) }',
    ]),
  ].join('\n')
}

let queue = Promise.resolve()
export function syncProjectLaunch(times: string[]) {
  const script = launchScript(times, process.execPath)
  const result = queue.then(async () => {
    await promisify(execFile)('powershell.exe', ['-NoProfile','-NonInteractive','-EncodedCommand',
      Buffer.from(script,'utf16le').toString('base64')], { windowsHide:true, timeout:20000 })
  })
  queue = result.catch(() => {})
  return result
}

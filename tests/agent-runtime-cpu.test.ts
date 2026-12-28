import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtempSync, rmdirSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import test from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'

import { cpuPressure, createCpuHelper, runtimeCpuLimit } from '../server/agent-runtime-cpu.ts'
import { windowsCpuWorker } from '../server/windows-cpu-worker.ts'

test('Windows: a PID reused after the ancestry snapshot cannot inherit the old parent', {
  skip: process.platform !== 'win32',
}, () => {
  // Exercise the real ancestry check without waiting for Windows to recycle a particular PID.
  const probe = `
    public static string Probe() {
        var self = Process.GetCurrentProcess();
        var roots = new Dictionary<int, Root> { { self.Id, new Root { registered = long.MaxValue, action = 1 } } };
        var child = new Entry { parent = self.Id };
        var tree = Snapshot();
        bool existing = FindRoot(child, self.StartTime.ToUniversalTime().Ticks, tree, roots) == self.Id;
        long replacement = DateTime.UtcNow.AddSeconds(1).Ticks;
        bool reused = FindRoot(child, replacement, tree, roots) == self.Id;
        return existing + ":" + reused;
    }`
  const script = windowsCpuWorker.split("\n'@")[0]!
    .replace('public static class AgentCpu {', 'public static class AgentCpu {' + probe) + "\n'@\n[AgentCpu]::Probe()"
  const command = Buffer.from(script.replace(/^[ \t]+/gm, ''), 'utf16le').toString('base64')
  const result = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', command],
    { windowsHide: true, encoding: 'utf8', stdio: 'pipe', timeout: 15_000 })
  assert.equal(result.trim(), 'True:False')
})

test('only opted-in Windows CLI processes participate; zero disables the CPU part', () => {
  const env = { CHILL_VIBE_MEMORY_BUDGET_ENABLED: '1' }
  assert.equal(runtimeCpuLimit({}, 'win32'), 0)
  assert.equal(runtimeCpuLimit(env, 'linux'), 0)
  assert.equal(runtimeCpuLimit(env, 'win32'), 90)
  assert.equal(runtimeCpuLimit({ ...env, CHILL_VIBE_MEMORY_BUDGET_MAX_CPU_PERCENT: '0' }, 'win32'), 0)
})

test('react before saturation, hold through brief dips and handle a sudden rebound', () => {
  assert.equal(cpuPressure([43, 89], 90), 0)
  assert.equal(cpuPressure([82, 87], 90), 1)
  assert.equal(cpuPressure([77.87, 93.08], 90), 1)
  assert.equal(cpuPressure([84, 87], 98), 0)
  assert.equal(cpuPressure([70, 70, 70, 70, 72], 90), 0)
  assert.equal(cpuPressure([70, 70, 70, 70, 70], 90), -1)
  assert.equal(cpuPressure([0, 0, 0, 0, 0], 1), -1)
  assert.equal(cpuPressure([100, 100], 0), 0)
})

function pressureProbe(pid: number | undefined) {
  assert.ok(pid)
  const helper = createCpuHelper()
  const responses = createInterface({ input: helper.stdout })[Symbol.asyncIterator]()
  const registered = Date.now()
  const send = async (action: number, time = registered) => {
    helper.stdin.write(pid + ':' + time + ':' + action + '\n')
    const line = await responses.next()
    assert.ok(!line.done, 'helper closed before responding')
    return line.value as string
  }
  return { send, close: () => helper.stdin.end() }
}

test('Windows: only hot descendants of a live registered root are capped, then released', {
  skip: process.platform !== 'win32', timeout: 30_000,
}, async (t) => {
  // One worker, not a machine-wide stress test. A sibling outside the registered tree must stay untouched.
  const worker = 'const end=Date.now()+20000; while(Date.now()<end){}'
  const parent = spawn(process.execPath, ['-e',
    "let w=require('child_process').spawn(process.execPath,['-e',process.argv[1]],{windowsHide:true});console.log(w.pid);process.stdin.on('end',()=>w.kill()).resume()", worker],
    { windowsHide: true })
  const sibling = spawn(process.execPath, ['-e', worker], { windowsHide: true })
  const { send, close } = pressureProbe(parent.pid)
  t.after(() => { close(); parent.stdin.end(); sibling.kill() })
  const [pid] = await once(createInterface({ input: parent.stdout }), 'line')
  assert.equal(await send(1, 1), '')
  await delay(650)
  assert.equal(await send(1, 1), '')
  assert.equal(await send(0), '')
  await delay(900)
  const capped = await send(1)
  assert.match(capped, new RegExp('^' + pid + ':[1-9][0-9]*$'))
  assert.equal(await send(0), capped)
  let result = capped
  for (let i = 0; result && i < 60; i++) result = await send(-1)
  assert.equal(result, '')
  assert.equal(parent.exitCode, null)
  assert.equal(sibling.exitCode, null)
})

test('Windows: concurrent workers share recovery and cannot both uncap in one tick', {
  skip: process.platform !== 'win32', timeout: 30_000,
}, async (t) => {
  const root = spawn(process.execPath, ['-e', `
    const ws = [0,1].map(() => require('child_process').spawn(process.execPath,
      ['-e','const end=Date.now()+20000; while(Date.now()<end){}'], {windowsHide:true}))
    console.log('ready')
    process.stdin.on('end', () => ws.forEach(w => w.kill())).resume()
  `], { windowsHide: true })
  const { send, close } = pressureProbe(root.pid)
  t.after(() => { close(); root.stdin.end() })
  await once(createInterface({ input: root.stdout }), 'line')
  await send(1)
  await delay(1100)
  const rates = (s: string) => new Map(s.split(' ').filter(Boolean).map(pair => {
    const [pid, rate] = pair.split(':')
    return [pid, Number(rate)] as const
  }))
  let prev = rates(await send(1))
  assert.equal(prev.size, 2)
  for (let i = 0; i < 60 && prev.size; i++) {
    const next = rates(await send(-1))
    assert.ok(prev.size - next.size <= 1, 'simultaneous release')
    let increase = 0
    for (const [pid, rate] of next) increase += rate - prev.get(pid)!
    assert.ok(increase <= 200, 'shared recovery exceeds two machine percentage points')
    prev = next
  }
  assert.equal(prev.size, 0)
})

for (const detached of [true, false]) {
  test('Windows: ' + (detached ? 'background worker survives its launcher' : 'Electron worker, not user Electron') + ' under pressure', {
    skip: process.platform !== 'win32', timeout: 30_000,
  }, async (t) => {
    const exe = detached ? process.execPath : createRequire(import.meta.url)('electron') as string
    const options = { windowsHide: true, env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' } }
    // The orphan cannot receive a stop command over its launcher's stdin.
    const flag = mkdtempSync(join(tmpdir(), 'cpu-worker-'))
    t.after(() => rmdirSync(flag))
    const work = `
      const end=Date.now()+15000, exists=require('fs').existsSync
      while (Date.now()<end && exists(${JSON.stringify(flag)})) {
        const until=Date.now()+80; while (Date.now()<until) {}
      }
    `
    const launch = `
      const w = require('child_process').spawn(process.argv[1], ['-e', process.argv[2]], {
        windowsHide: true, detached: ${detached}, stdio: ['ignore', 'ignore', 2]
      })
      console.log(w.pid)
      w.unref()
    `
    const server = `
      console.log('ready')
      process.stdin.once('data', () => {
        process.stdin.pause()
        if (${detached}) {
          const output = require('child_process').execFileSync(process.execPath,
            ['-e', process.argv[3], process.argv[1], process.argv[2]], { windowsHide: true, stdio: ['ignore', 'pipe', 2] })
          console.log(String(output).trim())
        } else { ${launch} }
      })
      setTimeout(() => process.exit(), 22000)
    `
    // The registered PID can be a Node CLI shim; its real server predates the helper.
    const root = spawn(process.execPath, ['-e', `
      require('child_process').spawn(process.execPath, ['-e', ...process.argv.slice(1)], {
        windowsHide: true, stdio: 'inherit'
      })
    `, server, exe, work, launch], options)
    root.stderr.pipe(process.stderr)
    const { send, close } = pressureProbe(root.pid)
    const lines = createInterface({ input: root.stdout })[Symbol.asyncIterator]()
    t.after(() => { close(); root.stdin.end(); root.kill() })
    assert.equal((await lines.next()).value, 'ready')
    assert.equal(await send(0), '')
    root.stdin.write('go')
    const pid = (await lines.next()).value
    assert.ok(pid, 'launcher exited without reporting a worker PID')
    assert.match(pid, /^\d+$/)
    await delay(400)
    process.kill(Number(pid), 0)
    const sibling = spawn(exe, ['-e', work], options)
    t.after(() => { sibling.kill() })
    assert.equal(await send(0), '')
    await delay(1100)
    const result = await send(1)
    process.kill(Number(pid), 0)
    assert.match(result, new RegExp('^' + pid + ':[1-9][0-9]*$'))
    assert.equal(await send(1, 1), '', 'unregistering the original root releases its workers')
    assert.equal(sibling.exitCode, null)
  })
}

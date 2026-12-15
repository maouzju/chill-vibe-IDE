import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { createInterface } from 'node:readline'
import test from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'

import { cpuPressure, createCpuHelper, runtimeCpuLimit } from '../server/agent-runtime-cpu.ts'

test('only opted-in Windows CLI processes participate; zero disables the CPU part', () => {
  const env = { CHILL_VIBE_MEMORY_BUDGET_ENABLED: '1' }
  assert.equal(runtimeCpuLimit({}, 'win32'), 0)
  assert.equal(runtimeCpuLimit(env, 'linux'), 0)
  assert.equal(runtimeCpuLimit(env, 'win32'), 90)
  assert.equal(runtimeCpuLimit({ ...env, CHILL_VIBE_MEMORY_BUDGET_MAX_CPU_PERCENT: '0' }, 'win32'), 0)
})

test('ignore one spike, react to sustained pressure, relax only after sustained headroom', () => {
  assert.equal(cpuPressure([43, 99], 90), 0)
  assert.equal(cpuPressure([90, 97], 90), 1)
  assert.equal(cpuPressure([90, 97], 98), 0)
  assert.equal(cpuPressure([97, 55, 55], 90), 0)
  assert.equal(cpuPressure([84, 84, 84], 90), 0)
  assert.equal(cpuPressure([79, 78, 74], 90), -1)
  assert.equal(cpuPressure([0, 0, 0], 1), -1)
  assert.equal(cpuPressure([100, 100], 0), 0)
})

test('Windows: only hot descendants of a live registered root are capped, then released', {
  skip: process.platform !== 'win32', timeout: 30_000,
}, async (t) => {
  // One worker, not a machine-wide stress test. A sibling outside the registered tree must stay untouched.
  const worker = 'const end=Date.now()+20000; while(Date.now()<end){}'
  const parent = spawn(process.execPath, ['-e',
    "let w=require('child_process').spawn(process.execPath,['-e',process.argv[1]],{windowsHide:true});console.log(w.pid);process.stdin.on('end',()=>w.kill()).resume()", worker],
    { windowsHide: true })
  const sibling = spawn(process.execPath, ['-e', worker], { windowsHide: true })
  const helper = createCpuHelper()
  t.after(() => { helper.stdin.end(); parent.stdin.end(); sibling.kill() })
  const [pid] = await once(createInterface({ input: parent.stdout }), 'line')
  const responses = createInterface({ input: helper.stdout })[Symbol.asyncIterator]()
  const registered = Date.now()
  const send = async (action: number, time = registered) => {
    helper.stdin.write(parent.pid + ':' + time + ':' + action + '\n')
    const line = await responses.next()
    assert.ok(!line.done, 'helper closed before responding')
    return line.value as string
  }
  assert.equal(await send(1, 1), '')
  await delay(650)
  assert.equal(await send(1, 1), '')
  assert.equal(await send(1), '')
  await delay(900)
  const capped = await send(1)
  assert.match(capped, new RegExp('^' + pid + ':[1-9][0-9]*$'))
  assert.equal(await send(0), capped)
  let result = capped
  for (let i = 0; result && i < 8; i++) result = await send(-1)
  assert.equal(result, '')
  assert.equal(parent.exitCode, null)
  assert.equal(sibling.exitCode, null)
})

import { spawn, type ChildProcess } from 'node:child_process'
import { createInterface } from 'node:readline'

import { writeServerLog } from './crash-logger.js'
import { computeCpuPercent, readCpuTimes, readMemoryBudgetFromEnv } from './memory-budget-guard.js'
import { windowsCpuWorker } from './windows-cpu-worker.js'

export const runtimeCpuLimit = (env: NodeJS.ProcessEnv, platform = process.platform) =>
  platform === 'win32' ? (readMemoryBudgetFromEnv(env)?.maxCpuPercent ?? 0) : 0

const recoverySamples = 5

export function cpuPressure(samples: number[], limit: number) {
  if (!limit) return 0
  // 2026-12-28: 77.9% → 93.1% within 3.3s after release. Leave room for the
  // next tick without changing the user's launch threshold (agent-memory-budget).
  const warning = limit - Math.min(8, limit / 5)
  if ((samples.at(-1) ?? 0) >= limit || (samples.length >= 2 && samples.slice(-2).every(n => n >= warning))) return 1
  const recovery = warning - Math.min(10, limit / 4)
  return samples.length >= recoverySamples && samples.slice(-recoverySamples).every(n => n < recovery) ? -1 : 0
}

export function createCpuHelper() {
  // Keep the UTF-16 base64 command below CreateProcessW's 32K command-line ceiling.
  const command = Buffer.from(windowsCpuWorker.replace(/^[ \t]+/gm, ''), 'utf16le').toString('base64')
  return spawn('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', command], {
    windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'],
  })
}

// 2026-12-15: 10 路检查启动后才升到 100%，PreToolUse 拦了后面的命令却管不到已有进程。
// 一台后端只采一次整机负载。不能给每个会话起一个轮询器，或把整个 CLI 限速拖慢消息和停止指令。
const roots = new Map<number, { registered: number; limit: number }>()
let timer: NodeJS.Timeout | undefined
let previous: ReturnType<typeof readCpuTimes> | undefined
let samples: number[] = []
let helper: ReturnType<typeof createCpuHelper> | undefined
let waiting = false
let retryAfter = 0

function startHelper() {
  const child = createCpuHelper()
  helper = child
  let limiting = false
  const disconnected = () => {
    if (helper !== child) return
    helper = undefined
    waiting = false
    retryAfter = Date.now() + 60_000
    child.stdin.end()
    void writeServerLog('WARN', '[agent-cpu] Windows helper unavailable; keeping pre-launch checks.')
  }
  child.on('error', disconnected)
  child.once('close', disconnected)
  child.stdin.on('error', disconnected)
  child.stdout.on('error', disconnected)
  createInterface({ input: child.stdout }).on('line', (line) => {
    if (helper !== child) return
    waiting = false
    if (limiting === Boolean(line)) return
    limiting = Boolean(line)
    void writeServerLog('INFO', limiting ? '[agent-cpu] throttled' : '[agent-cpu] restored',
      { cpu: samples.at(-1), workerPidAndRate: line })
  }).on('error', disconnected)
  child.unref()
  for (const stream of [child.stdin, child.stdout]) {
    if ('unref' in stream && typeof stream.unref === 'function') stream.unref()
  }
}

function tick() {
  try {
    const now = readCpuTimes()
    const cpu = previous && computeCpuPercent(previous, now)
    previous = now
    samples = cpu == null ? [] : [...samples.slice(1 - recoverySamples), cpu]
    if (waiting || Date.now() < retryAfter) return
    const requests = Array.from(roots, ([pid, root]) => ({
      pid, time: root.registered, action: cpuPressure(samples, root.limit),
    }))
    // A background launcher can exit long before CPU rises. Tag descendants while the CLI is live.
    if (!helper) startHelper()
    if (!helper) return
    waiting = true
    helper.stdin.write(requests.map(r => [r.pid, r.time, r.action].join(':')).join(' ') + '\n')
  } catch {
    // Sampling / helper startup is best-effort. Never fail the provider launch or accumulate commands.
    previous = undefined
    samples = []
    helper?.stdin.end()
    helper = undefined
    waiting = false
    retryAfter = Date.now() + 60_000
  }
}

export function monitorAgentCpu(child: ChildProcess, env: NodeJS.ProcessEnv) {
  const limit = runtimeCpuLimit(env)
  const pid = child.pid
  if (!pid || !limit || child.exitCode != null || child.signalCode != null) return
  const root = { registered: Date.now(), limit }
  roots.set(pid, root)
  if (!timer) {
    timer = setInterval(tick, 1000).unref()
    tick()
  }
  const remove = () => {
    if (roots.get(pid) !== root) return
    roots.delete(pid)
    if (roots.size) return
    clearInterval(timer)
    timer = undefined
    previous = undefined
    samples = []
    helper?.stdin.end()
    helper = undefined
    waiting = false
  }
  child.once('exit', remove)
  child.once('close', remove)
}

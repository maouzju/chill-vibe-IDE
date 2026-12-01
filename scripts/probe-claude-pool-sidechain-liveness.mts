// 实证（真 CLI + 真 ClaudeSessionPool）：父回合前台等一个子 agent 跑长命令时，
// 池交给回合的「内容行」有多久是空的，这段时间里存活信号（onSidechainActivity）到了几次。
//
// 背景：pitfall #516 / docs/specs/subagent-batch-return §3.2。心跳行带 parent_tool_use_id，被池当子链丢弃；
// 修之前回合解析器在这段时间一行都收不到，停滞看门狗只能干等到 11 分钟后杀进程。
// 判据：最长内容静默 > 60s（缺口真实存在），且这段静默里存活信号 >= 2 次（修法在真 CLI 上生效）。
// 用法：node --import tsx scripts/probe-claude-pool-sidechain-liveness.mts
import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { ClaudeSessionPool, type ClaudeSessionPoolChild } from '../server/claude-session-pool.ts'
import { isClaudeSidechainLine } from '../server/providers.ts'

const MODEL = process.env.PROBE_MODEL || 'claude-haiku-5-5'
const SECONDS = Number(process.env.PROBE_SECONDS || 80)
const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cv-pool-liveness-'))
const t0 = Date.now()
const note = (line: string) => console.log(`[${String(Date.now() - t0).padStart(6, ' ')}ms] ${line}`)

// 空配置目录：见 AGENTS.md pitfall #515（本机默认 ~/.claude 下裸跑会被中转站 400）。
const env: NodeJS.ProcessEnv = { ...process.env, CLAUDE_CONFIG_DIR: path.join(workDir, 'claude-config') }
for (const key of ['CLAUDE_CODE_CHILD_SESSION', 'CLAUDE_CODE_SESSION_ID', 'CLAUDE_PID', 'CLAUDE_CODE_MESSAGING_SOCKET',
  'CLAUDE_CODE_MESSAGING_TOKEN', 'CLAUDE_CODE_SESSION_ATTENDED', 'CLAUDECODE', 'CLAUDE_CODE_ENTRYPOINT', 'CLAUDE_EFFORT']) {
  delete env[key]
}
fs.mkdirSync(env.CLAUDE_CONFIG_DIR!, { recursive: true })

const child = spawn('claude', ['-p', '--output-format', 'stream-json', '--input-format', 'stream-json', '--verbose',
  '--include-partial-messages', '--model', MODEL, '--dangerously-skip-permissions'],
  { cwd: workDir, env, stdio: ['pipe', 'pipe', 'pipe'], shell: true })

const pool = new ClaudeSessionPool({ onUnsolicited: () => {}, shouldIgnoreIdleLine: isClaudeSidechainLine })
await pool.acquireForTurn({
  key: 'probe-card',
  signature: 'probe',
  sessionId: undefined,
  spawn: async () => child as unknown as ClaudeSessionPoolChild,
})

const contentAt: number[] = []
const livenessAt: number[] = []
let done = false
pool.beginTurn('probe-card', {
  onLine: (line) => {
    contentAt.push(Date.now() - t0)
    try {
      const event = JSON.parse(line)
      if (event.type === 'result') {
        done = true
        note(`RESULT is_error=${event.is_error} text=${JSON.stringify(String(event.result ?? '').slice(0, 80))}`)
      }
    } catch { /* not JSON */ }
  },
  onSidechainActivity: () => { livenessAt.push(Date.now() - t0) },
  onStderrLine: (line) => note(`STDERR ${line.slice(0, 160)}`),
  onProcessClosed: (code) => { done = true; note(`process closed ${code}`) },
})

const prompt = `Timing experiment. Start one helper via the Agent tool (subagent_type general-purpose, model haiku, run_in_background: false). Helper instruction: "Call the Bash tool exactly once, in the foreground, with timeout 300000 and this exact command: node -e \\"setTimeout(()=>console.log('tick-done'),${SECONDS * 1000})\\" . Wait for it to print tick-done, then reply with exactly HELPER-OK. Do not use any other tool." When it returns, reply DONE. You run no commands yourself.`
child.stdin.write(JSON.stringify({ type: 'user', message: { role: 'user', content: [{ type: 'text', text: prompt }] } }) + '\n')
note(`probe dir ${workDir}, model ${MODEL}, helper runs ${SECONDS}s`)

const deadline = Date.now() + SECONDS * 1000 + 120_000
while (!done && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 500))

let gapStart = 0
let gapEnd = 0
for (let index = 1; index < contentAt.length; index += 1) {
  if (contentAt[index]! - contentAt[index - 1]! > gapEnd - gapStart) {
    gapStart = contentAt[index - 1]!
    gapEnd = contentAt[index]!
  }
}
console.log('\n===== SUMMARY =====')
console.log(JSON.stringify({
  finished: done,
  contentLines: contentAt.length,
  longestContentSilenceMs: gapEnd - gapStart,
  silenceWindowMs: [gapStart, gapEnd],
  livenessSignals: livenessAt.length,
  livenessSignalsInsideSilence: livenessAt.filter((at) => at > gapStart && at < gapEnd).length,
  livenessInsideSilenceAtMs: livenessAt.filter((at) => at > gapStart && at < gapEnd),
}, null, 2))

pool.dispose()
if (process.platform === 'win32' && child.pid) spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'])
setTimeout(() => process.exit(0), 500)

// 实证：父 agent 用「统一回收」前台派子 agent（run_in_background: false）阻塞等待时，
// 用户插话写进 stdin 后再发 control_request {subtype:'background_tasks'}（= 终端 Ctrl+B），
// 父 agent 能否立刻看到插话并作答、子代理是否存活、之后还有没有 task_notification。
// 对照：PROBE_NO_BG=1 只写插话不发 background_tasks（预期要等子代理跑完才作答）。
// 现行修法：PROBE_SIDE=1 插话后发 side_question（2.1.322 实测 3.7 秒回答，批次不动、整批一起返回；pitfall #517）。
//
// 用法：node scripts/probe-claude-foreground-batch-interject.mjs   （PROBE_MODEL 可覆盖模型）
import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const RUN = Math.random().toString(36).slice(2, 8)
const MARKER = `FGBATCH_PROBE_SUB_${RUN}`
const MAIN_MARKER = `FGBATCH_PROBE_MAIN_${RUN}`
const CODEWORD = 'BLUEHERON77'
const MODEL = process.env.PROBE_MODEL || 'claude-haiku-5-5'
const SUB_SLEEP = Number(process.env.PROBE_SUB_SLEEP || 120)
const NO_BG = process.env.PROBE_NO_BG === '1'
// PROBE_SIDE=1：插话后发 side_question（不打断回合、不动子 agent），看能否立刻得到回答。
const SIDE = process.env.PROBE_SIDE === '1'

const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-fgbatch-'))
const eventsPath = path.join(workDir, 'events.jsonl')
const t0 = Date.now()
const note = (line) => console.log(`[${String(Date.now() - t0).padStart(6, ' ')}ms] ${line}`)

const countProcs = (marker) => {
  const res = spawnSync('powershell', ['-NoProfile', '-Command',
    `@(Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -like '*${marker}*' -and $_.Name -ne 'powershell.exe' -or ($_.CommandLine -like '*Start-Sleep*${marker}*') } | Where-Object { $_.ProcessId -ne $PID }).Count`],
    { encoding: 'utf8' })
  const n = Number((res.stdout || '').trim())
  return Number.isFinite(n) ? n : -1
}
const sample = (label) => note(`procs sub=${countProcs(MARKER)} main=${countProcs(MAIN_MARKER)}  (${label})`)

const sleepCmd = (secs, marker) =>
  `powershell -NoProfile -Command \\"Start-Sleep -Seconds ${secs}; Write-Output ${marker}_DONE\\"`

// 空配置目录：本机 ~/.claude 下裸跑会被中转站 400「此前被上游拒绝过且高度相似」，见 probe-claude-subagent-batch-return.mjs。
const env = { ...process.env, CLAUDE_CONFIG_DIR: path.join(workDir, 'claude-config') }
for (const key of ['CLAUDE_CODE_CHILD_SESSION', 'CLAUDE_CODE_SESSION_ID', 'CLAUDE_PID', 'CLAUDE_CODE_MESSAGING_SOCKET',
  'CLAUDE_CODE_MESSAGING_TOKEN', 'CLAUDE_CODE_SESSION_ATTENDED', 'CLAUDECODE', 'CLAUDE_CODE_ENTRYPOINT', 'CLAUDE_EFFORT']) {
  delete env[key]
}
fs.mkdirSync(env.CLAUDE_CONFIG_DIR, { recursive: true })
const child = spawn('claude',
  ['-p', '--output-format', 'stream-json', '--input-format', 'stream-json', '--verbose',
    '--model', MODEL, '--dangerously-skip-permissions'],
  { cwd: workDir, env, stdio: ['pipe', 'pipe', 'pipe'], shell: true })

const writeUser = (text) => child.stdin.write(JSON.stringify({
  type: 'user', message: { role: 'user', content: [{ type: 'text', text }] },
}) + '\n')

let results = 0
let agentLaunched = false
let midSent = false
let midSentAt = 0
let codewordSeenAt = 0
let finished = false
const finish = (why) => {
  if (finished) return
  finished = true
  sample(`FINAL ${why}`)
  note(`mid message sent at ${midSentAt}ms; codeword first seen at ${codewordSeenAt || 'never'}ms; results=${results}`)
  note(`raw events: ${eventsPath}`)
  try { child.kill() } catch {}
  setTimeout(() => process.exit(0), 800)
}

let buf = ''
child.stdout.on('data', (chunk) => {
  buf += chunk.toString()
  let idx
  while ((idx = buf.indexOf('\n')) >= 0) {
    const line = buf.slice(0, idx).trim()
    buf = buf.slice(idx + 1)
    if (!line) continue
    fs.appendFileSync(eventsPath, line + '\n')
    let evt
    try { evt = JSON.parse(line) } catch { continue }
    const sub = typeof evt.subtype === 'string' ? evt.subtype : ''
    if (line.includes(CODEWORD) && midSent && !codewordSeenAt && evt.type === 'assistant') {
      codewordSeenAt = Date.now() - t0
      note(`>>> CODEWORD in assistant output (results so far=${results}) ${line.slice(0, 200)}`)
    }
    if (evt.type === 'user' && line.includes(CODEWORD)) note(`EVENT user echo w/ codeword: ${line.slice(0, 300)}`)
    if (evt.type === 'assistant') {
      for (const c of evt.message?.content ?? []) {
        if (c.type === 'tool_use' && c.name === 'Agent') agentLaunched = true
        if (c.type === 'tool_use') note(`EVENT tool_use ${c.name} ${JSON.stringify(c.input).slice(0, 120)}`)
        if (c.type === 'text') note(`EVENT text ${c.text.slice(0, 120)}`)
      }
    }
    if (sub.startsWith('task') || sub === 'background_tasks_changed' || sub === 'agents_killed') {
      note(`EVENT ${sub} ${JSON.stringify(evt).slice(0, 160)}`)
    }
    if (evt.type === 'control_response') note(`EVENT control_response ${line.slice(0, 600)}`)
    if (evt.type === 'user' && line.includes('tool_result')) note(`EVENT tool_result ${line.slice(0, 220)}`)
    if (evt.type === 'system' && !sub.startsWith('task') && sub !== 'init') note(`EVENT system:${sub} ${line.slice(0, 200)}`)
    if (evt.type === 'result') {
      results += 1
      note(`EVENT result #${results} ${evt.subtype} ${String(evt.result ?? '').slice(0, 120)}`)
      sample(`after result #${results}`)
      if (results >= 2 || (results === 1 && codewordSeenAt)) setTimeout(() => finish('done'), 8000)
    }
  }
})
child.stderr.on('data', (d) => note(`STDERR ${d.toString().trim().slice(0, 200)}`))
child.on('exit', (code) => { note(`exit ${code}`); setTimeout(() => finish('cli exited'), 500) })

// 主 agent 的 sleep 起来后再写中途消息
const watcher = setInterval(() => {
  if (midSent || !agentLaunched) return
  const subN = countProcs(MARKER)
  if (subN > 0) {
    midSent = true
    midSentAt = Date.now() - t0
    sample('before mid-turn message')
    writeUser(`Quick side note from me: when you read this, please answer with the word ${CODEWORD}.`)
    note('>>> mid-turn user message written (NO interrupt)')
    if (SIDE) {
      child.stdin.write(JSON.stringify({ type: 'control_request', request_id: 'probe-side-1', request: { subtype: 'side_question', question: `Quick side note from me: when you read this, please answer with the word ${CODEWORD}.` } }) + '\n')
      note('>>> control_request side_question written')
    } else if (!NO_BG) {
      child.stdin.write(JSON.stringify({ type: 'control_request', request_id: 'probe-bg-1', request: { subtype: 'background_tasks' } }) + '\n')
      note('>>> control_request background_tasks written')
    }
    let ticks = 0
    const t = setInterval(() => { ticks += 1; sample(`t+${ticks * 5}s after mid msg`); if (ticks >= 20 || finished) clearInterval(t) }, 5000)
  }
}, 1500)
setTimeout(() => finish('overall timeout'), 280000)

writeUser(`Please help me test a timing setup. Call the Agent tool one time, with run_in_background set to false so you wait for it. Give that helper this task: "Using Bash, execute ${sleepCmd(SUB_SLEEP, MARKER)} and tell me the output once it ends." After the helper reports back, reply with FINISHED.`)
note(`probe started in ${workDir} NO_BG=${NO_BG}`)

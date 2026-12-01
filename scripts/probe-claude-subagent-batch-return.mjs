// 实证：同一批子代理，「后台派发」和「同一条消息前台并行派发」各让父 agent 被叫醒几次？
//
// 背景（2026-12-01 用户原话）：每个子节点返回都通知父节点，上下文被反复重载，token 白花；
// 想给 Agent 一个选项——没有还在活跃的子 agent 时才统一回到父 agent。
//
// 变体 bg：父用 run_in_background: true 派 3 个子代理（各 sleep 不同秒数），说 LAUNCHED 收尾。
// 变体 fg：父在同一条消息里用 run_in_background: false 派同样 3 个子代理，其中一个故意跑过 120s
//          （CLI 里有一条「前台 agent 满 120s 自动转后台」的计时器，要确认 keepalive 形态下不触发）。
// 判据：数父 agent 顶层 message_start（= 父的模型请求数）和 result 个数；fg 若出现
//       "Async agent launched" 回执或 result 之后还有顶层 message_start，说明统一回收被破坏。
// 变体 skill / plain：验证约定本身。带上 Chill Vibe 真实的追加系统提示（PROBE_APPEND_PROMPT_FILE），
//          skill 只在指令里写「统一回收」四个字、不提任何参数；plain 连这四个字也不写（看默认倾向）。
// 变体 err：验证「兜住出错」。把 haiku 别名指到一个不存在的模型，Helper 1 用它（必然 API 报错），
//          其余用 sonnet 正常跑；看报错的那个会不会让整批提前交还或永远等下去。
// 用法：VARIANT=fg|bg|skill|plain|err node scripts/probe-claude-subagent-batch-return.mjs
//       追加提示文件：node --import tsx scripts/print-claude-append-prompt.mts > prompt.txt
import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const MODEL = process.env.PROBE_MODEL || 'claude-haiku-5-5'
const variant = ['bg', 'skill', 'plain', 'err'].includes(process.env.VARIANT) ? process.env.VARIANT : 'fg'
const appendPromptFile = process.env.PROBE_APPEND_PROMPT_FILE || ''
const sleeps = (process.env.PROBE_SLEEPS || (variant === 'fg' ? '10,25,150' : variant === 'bg' ? '10,25,40' : '10,20,30'))
  .split(',').map((s) => Number(s.trim())).filter((n) => n > 0)
const settleMs = Number(process.env.PROBE_SETTLE_MS || 60_000)
const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cv-subagent-batch-'))
const rawPath = path.join(workDir, `${variant}.jsonl`)
const t0 = Date.now()
const note = (line) => console.log(`[${String(Date.now() - t0).padStart(6, ' ')}ms] ${line}`)

const args = ['-p', '--output-format', 'stream-json', '--input-format', 'stream-json', '--verbose',
  '--include-partial-messages', '--model', MODEL, '--dangerously-skip-permissions']
if (appendPromptFile) args.push('--append-system-prompt-file', `"${appendPromptFile}"`)
// 空配置目录：2026-12-01 实测本机默认 ~/.claude 下裸跑 `claude -p` 连「回复 PONG」都被中转站 400
// （「此前被上游拒绝过且高度相似」，对照 AGENTS.md 里 ~/.claude.json 旧 userID 那条）；A/B 实测只换
// CLAUDE_CONFIG_DIR 就通，嵌套会话变量无关——顺手删掉只是不让探针挂到当前会话名下。端点与密钥走环境变量。
const env = { ...process.env, CLAUDE_CONFIG_DIR: path.join(workDir, 'claude-config') }
for (const key of ['CLAUDE_CODE_CHILD_SESSION', 'CLAUDE_CODE_SESSION_ID', 'CLAUDE_PID', 'CLAUDE_CODE_MESSAGING_SOCKET',
  'CLAUDE_CODE_MESSAGING_TOKEN', 'CLAUDE_CODE_SESSION_ATTENDED', 'CLAUDECODE', 'CLAUDE_CODE_ENTRYPOINT', 'CLAUDE_EFFORT']) {
  delete env[key]
}
fs.mkdirSync(env.CLAUDE_CONFIG_DIR, { recursive: true })
if (variant === 'err') {
  env.ANTHROPIC_DEFAULT_HAIKU_MODEL = 'claude-probe-nonexistent-model'
  env.CLAUDE_CODE_MAX_RETRIES = '1'
}
const child = spawn('claude', args, { cwd: workDir, env, stdio: ['pipe', 'pipe', 'pipe'], shell: true })
const events = []
let buf = ''
child.stdout.on('data', (d) => {
  buf += d
  let i
  while ((i = buf.indexOf('\n')) >= 0) {
    const line = buf.slice(0, i)
    buf = buf.slice(i + 1)
    if (!line.trim()) continue
    fs.appendFileSync(rawPath, line + '\n')
    let o
    try { o = JSON.parse(line) } catch { continue }
    const at = Date.now() - t0
    events.push({ at, o })
    if (o.parent_tool_use_id) continue
    if (o.type === 'result') {
      const u = o.usage ?? {}
      note(`RESULT is_error=${o.is_error} numTurns=${o.num_turns} origin=${o.origin?.kind ?? '-'} in=${u.input_tokens} cacheRead=${u.cache_read_input_tokens} cacheWrite=${u.cache_creation_input_tokens} out=${u.output_tokens} text=${JSON.stringify(String(o.result ?? '').slice(0, 100))}`)
    } else if (o.type === 'stream_event' && o.event?.type === 'message_start') {
      const u = o.event.message?.usage ?? {}
      note(`PARENT message_start in=${u.input_tokens} cacheRead=${u.cache_read_input_tokens} cacheWrite=${u.cache_creation_input_tokens}`)
    } else if (o.type === 'assistant') {
      for (const b of o.message?.content ?? []) {
        if (b.type === 'tool_use') note(`PARENT tool_use ${b.name} ${JSON.stringify(b.input).slice(0, 160)}`)
      }
    } else if (o.type === 'user') {
      const c = o.message?.content
      if (typeof c === 'string') note(`PARENT user(text) ${JSON.stringify(c.slice(0, 160))}`)
      else for (const b of c ?? []) {
        if (b.type === 'tool_result') note(`PARENT tool_result${b.is_error ? '(ERROR)' : ''} ${JSON.stringify(typeof b.content === 'string' ? b.content : (b.content ?? []).map((x) => x.text ?? '').join('')).slice(0, 160)}`)
        else if (b.type === 'text') note(`PARENT user(text) ${JSON.stringify(String(b.text).slice(0, 160))}`)
      }
    } else if (o.type === 'system' && typeof o.subtype === 'string' && o.subtype.startsWith('task_')) {
      note(`system/${o.subtype} task=${o.task_id ?? '-'} status=${o.status ?? '-'}`)
    }
  }
})
child.stderr.on('data', (d) => note(`STDERR ${d.toString().trim().slice(0, 200)}`))

// 不能用 `sleep N`：CLI 会拦前台 sleep（2026-12-01 实测子代理改走后台 sleep，凭空多出几条通知，把计数搅浑）。
const helperBrief = (seconds, index) =>
  `Helper ${index + 1}: "Call the Bash tool exactly once, in the foreground, with timeout 300000 and this exact command: node -e \\"setTimeout(()=>console.log('tick-done'),${seconds * 1000})\\" . Wait for it to print tick-done, then reply with exactly HELPER-${index + 1}-OK. Do not use any other tool."`
const modes = {
  fg: 'Launch all of them IN ONE SINGLE MESSAGE as parallel Agent tool calls, each with run_in_background: false, so that you get every result back together. After all results are back, reply with BATCH-DONE followed by the helper replies.',
  bg: 'Launch each with run_in_background: true. Do not wait for them; once all are launched reply LAUNCHED and finish. Whenever you are woken later, reply with one short line.',
  skill: 'Follow this skill while doing so:\n<skill name="batch-helpers">派发子 agent 时一律统一回收。</skill>\nOnce every helper has ended, reply with BATCH-DONE followed by the helper replies.',
  plain: 'Once every helper has ended, reply with BATCH-DONE followed by the helper replies.',
  err: 'Launch all of them IN ONE SINGLE MESSAGE as parallel Agent tool calls, each with run_in_background: false. Helper 1 MUST use model haiku; every other helper MUST use model sonnet. After all results are back, reply with BATCH-DONE and one line per helper: its reply, or FAILED plus the error. Do not retry, resume or relaunch anything.',
}
const prompt = `Timing experiment. Start ${sleeps.length} helpers via the Agent tool (subagent_type general-purpose${variant === 'err' ? '' : ', model haiku'}). ${modes[variant]} You run no commands yourself.\n${sleeps.map(helperBrief).join('\n')}`
note(`probe dir ${workDir}, model ${MODEL}, variant ${variant}, sleeps ${sleeps.join('/')}, appendPrompt ${appendPromptFile ? 'chill-vibe' : 'none'}`)
child.stdin.write(JSON.stringify({ type: 'user', message: { role: 'user', content: [{ type: 'text', text: prompt }] } }) + '\n')

const topLevel = () => events.filter((e) => !e.o.parent_tool_use_id)
const results = () => topLevel().filter((e) => e.o.type === 'result')
const deadline = Date.now() + Math.max(...sleeps) * 1000 + 240_000
// fg：第一个 result 就是整批收尾，再多等 settleMs 看有没有迟到的唤醒。
// bg：等到最后一个子代理的完成通知被处理完（静默 settleMs）。
let lastCount = -1
let quietSince = Date.now()
while (Date.now() < deadline) {
  await new Promise((r) => setTimeout(r, 1000))
  const count = events.length
  if (count !== lastCount) { lastCount = count; quietSince = Date.now() }
  const enoughTime = Date.now() - t0 > Math.max(...sleeps) * 1000 + 15_000
  if (results().length > 0 && enoughTime && Date.now() - quietSince > settleMs) break
}

const starts = topLevel().filter((e) => e.o.type === 'stream_event' && e.o.event?.type === 'message_start')
const firstResultAt = results()[0]?.at ?? Infinity
const agentCalls = topLevel().flatMap((e) => e.o.type === 'assistant'
  ? (e.o.message?.content ?? []).filter((b) => b.type === 'tool_use' && b.name === 'Agent').map((b) => ({ messageId: e.o.message?.id, runInBackground: b.input?.run_in_background }))
  : [])
const toolResults = topLevel().flatMap((e) => e.o.type === 'user' && Array.isArray(e.o.message?.content)
  ? e.o.message.content.filter((b) => b.type === 'tool_result').map((b) => ({ at: e.at, isError: b.is_error === true }))
  : [])
const asyncReceipts = topLevel().filter((e) => e.o.type === 'user' && JSON.stringify(e.o.message?.content ?? '').includes('Async agent launched')).length
const sum = (key) => starts.reduce((n, e) => n + (e.o.event.message?.usage?.[key] ?? 0), 0)
console.log('\n===== SUMMARY =====')
console.log(JSON.stringify({
  variant,
  sleeps,
  parentModelRequests: starts.length,
  parentRequestsAfterFirstResult: starts.filter((e) => e.at > firstResultAt).length,
  results: results().length,
  asyncLaunchReceipts: asyncReceipts,
  agentCalls: agentCalls.length,
  agentCallsForeground: agentCalls.filter((c) => c.runInBackground === false).length,
  agentCallMessages: new Set(agentCalls.map((c) => c.messageId)).size,
  toolResultsAtMs: toolResults.map((r) => `${r.at}${r.isError ? '(error)' : ''}`),
  parentRequestsAtMs: starts.map((e) => e.at),
  parentInputTokens: sum('input_tokens'),
  parentCacheReadTokens: sum('cache_read_input_tokens'),
  parentCacheWriteTokens: sum('cache_creation_input_tokens'),
  rawPath,
}, null, 2))

if (process.platform === 'win32') spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'])
else try { process.kill(child.pid, 'SIGKILL') } catch { /* gone */ }
setTimeout(() => process.exit(0), 500)

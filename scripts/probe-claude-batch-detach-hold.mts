// 实证（pitfall #517）：父 agent 前台等一批子 agent（统一回收）时用户插话，能否做到
//   ① 同一个父 agent 立刻看到并带工具作答（会话池按 tool_use_id 发 background_tasks，阻塞的 Agent 调用提前回执），
//   ② 拖住期间再插话也能立刻被处理（「放行一次」标记），
//   ③ 剩下的子 agent 结果仍然凑齐了一次交回（Stop 钩子按拖住文件拖住收尾，完成通知在 CLI 里排队）。
// 全走正式代码：buildClaudeArgs 生成启动参数（完成边界 + 拖住两条 Stop 钩子、真系统提示），
//   插话走 ClaudeSessionPool.injectUserMessage。用户提示里不教模型怎么处理插话，只靠系统提示。
// 用法：npx tsx scripts/probe-claude-batch-detach-hold.mts   （PROBE_MODEL / PROBE_SLEEPS / PROBE_SECOND=0 可覆盖）
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { buildClaudeBatchHoldHookCommand, getClaudeBatchHoldPath } from '../server/claude-batch-hold.ts'
import { buildClaudeCompletionBoundaryHookCommand } from '../server/claude-completion-boundary.ts'
import { ClaudeSessionPool, type ClaudeSessionPoolChild } from '../server/claude-session-pool.ts'
import { buildClaudeArgs } from '../server/providers.ts'

const RUN = Math.random().toString(36).slice(2, 8)
const MODEL = process.env.PROBE_MODEL || 'claude-sonnet-5-5'
const SECOND = process.env.PROBE_SECOND !== '0'
const sleeps = (process.env.PROBE_SLEEPS || '40,70,100').split(',').map(Number)
const CODE1 = `HERON${RUN}`
const CODE2 = `OTTER${RUN}`
const KEY = `probe-card-${RUN}`
const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-detach-hold-'))
const eventsPath = path.join(workDir, 'events.jsonl')
const t0 = Date.now()
const note = (line: string) => console.log(`[${String(Date.now() - t0).padStart(6, ' ')}ms] ${line}`)

// 空配置目录：本机 ~/.claude 下裸跑会被中转站 400，见 probe-claude-subagent-batch-return.mjs。
const env: NodeJS.ProcessEnv = { ...process.env, CLAUDE_CONFIG_DIR: path.join(workDir, 'claude-config') }
for (const key of ['CLAUDE_CODE_CHILD_SESSION', 'CLAUDE_CODE_SESSION_ID', 'CLAUDE_PID', 'CLAUDE_CODE_MESSAGING_SOCKET',
  'CLAUDE_CODE_MESSAGING_TOKEN', 'CLAUDE_CODE_SESSION_ATTENDED', 'CLAUDECODE', 'CLAUDE_CODE_ENTRYPOINT', 'CLAUDE_EFFORT']) {
  delete env[key]
}
fs.mkdirSync(env.CLAUDE_CONFIG_DIR!, { recursive: true })

const cliCandidates = [
  path.join(process.env.APPDATA ?? '', 'chill-vibe-ide/data/cli-compat/claude/2.1.322/node_modules/@anthropic-ai/claude-code-win32-x64/claude.exe'),
  path.join(process.env.APPDATA ?? '', 'npm/node_modules/@anthropic-ai/claude-code/bin/claude.exe'),
]
const cli = cliCandidates.find((candidate) => fs.existsSync(candidate))
if (!cli) throw new Error('claude.exe not found')

const args = [
  '--dangerously-skip-permissions',
  ...buildClaudeArgs(
    {
      provider: 'claude',
      workspacePath: workDir,
      model: MODEL,
      language: 'en',
      systemPrompt: '',
      prompt: '',
      sessionId: undefined,
    } as never,
    [],
    {
      streamingInput: true,
      completionBoundaryHook: buildClaudeCompletionBoundaryHookCommand(path.join(workDir, 'boundary.json')),
      batchHoldHook: buildClaudeBatchHoldHookCommand(getClaudeBatchHoldPath(KEY)),
    },
  ),
]

const child = spawn(cli, args, { cwd: workDir, env, stdio: ['pipe', 'pipe', 'pipe'] })
const holdPath = getClaudeBatchHoldPath(KEY)
const userFrame = (text: string) => JSON.stringify({ type: 'user', message: { role: 'user', content: [{ type: 'text', text }] } })

const pool = new ClaudeSessionPool({
  onUnsolicited: (_view, attach) => {
    attach({ onLine: () => {}, onStderrLine: () => {}, onProcessClosed: () => {} })
    note('(pool) unsolicited turn attached')
  },
})
const noop = { onLine: () => {}, onStderrLine: () => {}, onProcessClosed: () => {} }

const agentToolUseIds = new Set<string>()
const finishedAgentToolUseIds = new Set<string>()
const agentTaskIdOf = new Set<string>()
const ownSubTaskBackgrounded: string[] = []
const seenAssistantMessageIds = new Set<string>()
const requestsAfterDetach: string[] = []
let turn1Serial = 0
let detachedAt = 0
let code1At = 0
let code2At = 0
let second = 0
let side1At = 0
let side2At = 0
let holdClearedAt = 0
let results = 0
let finished = false
let finalText = ''
let lastHoldExists = false

const finish = (why: string) => {
  if (finished) return
  finished = true
  note(`FINAL (${why}) agents=${agentToolUseIds.size} finished=${finishedAgentToolUseIds.size} results=${results}`)
  note(`detached ${detachedAt}ms | side1 ${side1At || '-'} code1 ${code1At || '-'} | 2nd msg ${second || '-'} side2 ${side2At || '-'} code2 ${code2At || '-'} | hold cleared ${holdClearedAt || '-'}`)
  note(`sub-agent-owned tasks wrongly backgrounded: ${ownSubTaskBackgrounded.length}`)
  note(`model requests after detach: ${requestsAfterDetach.length} -> ${requestsAfterDetach.join(' | ')}`)
  note(`final text: ${finalText.replace(/\s+/g, ' ').slice(0, 220)}`)
  note(`raw events: ${eventsPath}`)
  pool.dispose()
  setTimeout(() => process.exit(0), 800)
}

const detach = () => {
  if (detachedAt) return
  detachedAt = Date.now() - t0
  const ok = pool.injectUserMessage(KEY, userFrame(`Quick side note from me: use Bash to run \`echo SIDE1_${RUN}\` right now, then answer with the word ${CODE1}.`), child as unknown as ClaudeSessionPoolChild, turn1Serial)
  note(`>>> message 1 injected via pool ok=${ok} holdFile=${fs.existsSync(holdPath)}`)
}

const sendSecond = () => {
  if (second || !SECOND) return
  second = Date.now() - t0
  const serial = pool.getTurnSerial(KEY, child as unknown as ClaudeSessionPoolChild) ?? -1
  const ok = pool.injectUserMessage(KEY, userFrame(`One more thing: use Bash to run \`echo SIDE2_${RUN}\` and answer with the word ${CODE2}.`), child as unknown as ClaudeSessionPoolChild, serial)
  note(`>>> message 2 injected via pool ok=${ok} (turn active=${pool.isTurnActive(KEY)})`)
}

let buf = ''
child.stdout.on('data', (chunk: Buffer) => {
  buf += chunk.toString()
  let idx
  while ((idx = buf.indexOf('\n')) >= 0) {
    const line = buf.slice(0, idx).trim()
    buf = buf.slice(idx + 1)
    if (!line) continue
    fs.appendFileSync(eventsPath, line + '\n')
    let evt: any
    try { evt = JSON.parse(line) } catch { continue }
    const holdExists = fs.existsSync(holdPath)
    if (lastHoldExists && !holdExists && !holdClearedAt && detachedAt) {
      holdClearedAt = Date.now() - t0
      note('>>> hold file removed by pool (batch ended)')
    }
    lastHoldExists = holdExists
    const sub = typeof evt.subtype === 'string' ? evt.subtype : ''
    const topLevel = !evt.parent_tool_use_id
    if (evt.type === 'control_response') note(`control_response ${JSON.stringify(evt.response).slice(0, 120)}`)
    if (evt.type === 'system' && sub === 'task_updated' && evt.patch?.is_backgrounded && !agentTaskIdOf.has(evt.task_id)) {
      ownSubTaskBackgrounded.push(evt.task_id)
    }
    if (evt.type === 'system' && sub === 'task_started' && !evt.owned_by_subagent && agentToolUseIds.has(evt.tool_use_id)) {
      agentTaskIdOf.add(evt.task_id)
    }
    if (evt.type === 'system' && sub === 'task_notification' && agentToolUseIds.has(evt.tool_use_id)) {
      finishedAgentToolUseIds.add(evt.tool_use_id)
      note(`sub-agent finished ${finishedAgentToolUseIds.size}/${agentToolUseIds.size} (${evt.status})`)
    }
    if (evt.type === 'assistant' && topLevel) {
      const id = evt.message?.id
      if (id && !seenAssistantMessageIds.has(id)) {
        seenAssistantMessageIds.add(id)
        if (detachedAt) requestsAfterDetach.push(`${Date.now() - t0}ms`)
      }
      for (const c of evt.message?.content ?? []) {
        if (c.type === 'tool_use' && c.name === 'Agent') {
          agentToolUseIds.add(c.id)
          note(`main Agent call ${agentToolUseIds.size}/${sleeps.length} run_in_background=${c.input?.run_in_background}`)
          if (agentToolUseIds.size === sleeps.length) setTimeout(detach, 8000)
        } else if (c.type === 'tool_use') {
          const input = JSON.stringify(c.input)
          note(`main tool_use ${c.name} ${input.slice(0, 100)}`)
          if (input.includes(`SIDE1_${RUN}`) && !side1At) side1At = Date.now() - t0
          if (input.includes(`SIDE2_${RUN}`) && !side2At) side2At = Date.now() - t0
        }
        if (c.type === 'text' && c.text.trim()) {
          note(`main text: ${c.text.replace(/\s+/g, ' ').slice(0, 160)}`)
          finalText = c.text
          if (c.text.includes(CODE1) && !code1At) {
            code1At = Date.now() - t0
            setTimeout(sendSecond, 12000)
          }
          if (c.text.includes(CODE2) && !code2At) code2At = Date.now() - t0
        }
      }
    }
    if (evt.type === 'result') {
      results += 1
      note(`RESULT #${results} ${evt.subtype}: ${String(evt.result ?? '').replace(/\s+/g, ' ').slice(0, 120)}`)
      // 模拟 provider 解析器：result 收尾本回合，池子回到 idle，后续输出走自发回合。
      setImmediate(() => pool.endTurn(KEY, child as unknown as ClaudeSessionPoolChild))
      if (finishedAgentToolUseIds.size === sleeps.length && /FINISHED/.test(String(evt.result ?? ''))) setTimeout(() => finish('batch done'), 3000)
    }
  }
})
child.stderr.on('data', (d: Buffer) => note(`STDERR ${d.toString().trim().slice(0, 200)}`))
child.on('exit', (code) => { note(`exit ${code}`); setTimeout(() => finish('cli exited'), 300) })
setTimeout(() => finish('overall timeout'), Number(process.env.PROBE_TIMEOUT_MS || 420000))

const helper = (secs: number, i: number) =>
  `Helper ${i + 1}: "Using Bash, execute powershell -NoProfile -Command \\"Start-Sleep -Seconds ${secs}; Write-Output SUB${i + 1}_${RUN}_DONE\\" and tell me the output once it ends."`

const main = async () => {
  const acquired = await pool.acquireForTurn({ key: KEY, signature: 'probe', sessionId: undefined, spawn: async () => child as unknown as ClaudeSessionPoolChild })
  if (!acquired) throw new Error('acquire failed')
  pool.beginTurn(KEY, noop, child as unknown as ClaudeSessionPoolChild)
  turn1Serial = pool.getTurnSerial(KEY, child as unknown as ClaudeSessionPoolChild) ?? 0
  pool.writeUserMessage(KEY, userFrame(`Please help me test a timing setup. Use batch return (统一回收): in ONE message, call the Agent tool ${sleeps.length} times (subagent_type general-purpose, model haiku). You run no commands yourself.\n${sleeps.map(helper).join('\n')}\nAfter all helpers report back, reply with FINISHED and their outputs.`), child as unknown as ClaudeSessionPoolChild)
  note(`probe started in ${workDir} cli=${cli} sleeps=${sleeps} second=${SECOND}`)
}
void main()

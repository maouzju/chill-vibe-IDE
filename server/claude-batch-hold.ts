import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import type { ClaudeCompletionBoundaryHook } from './claude-completion-boundary.js'

// 统一回收等待中插话（pitfall #517）：父 agent 前台等一批子 agent 时，用户插话要等整批返回才轮到模型。
// 做法（2026-12-02 真 CLI 实测，scripts/probe-claude-batch-detach-hold.mts，2.1.322）：
//   ① control_request background_tasks 按 tool_use_id 只把这批还在跑的 Agent 调用转后台——阻塞的调用提前回执，
//      同一个父 agent 立刻看到插话、能用工具作答；子 agent 面板照旧（tracker 本来就认 is_backgrounded）。
//      不带 tool_use_id 的 Ctrl+B 会连子 agent 自己的前台命令一起转后台，子 agent 被打乱后重跑（同日实测）。
//   ② Stop 钩子在「拖住文件」存在时不返回：回合收不了尾，剩下的完成通知在 CLI 里排队；全部结束后删文件，
//      CLI 把排队的通知作为同一批一次交给模型（同日实测两条通知进了同一个请求）。
//   ③ 拖住期间用户又插话：写「放行一次」标记，当前（或下一次）Stop 钩子立即返回，让 CLI 处理这条消息；
//      之后的 Stop 照旧拖住。插话若在工具边界已被模型收下，标记作废（见 ClaudeBatchHold.handleEvent）。
// 被否决：side_question（/btw）不能用工具；--fork-session 副本不连贯；e737cd5 转后台后逐个通知——三者用户均已否决。

const holdDirectory = path.join(os.tmpdir(), 'chill-vibe-claude-batch-hold', String(process.pid))

export const getClaudeBatchHoldPath = (cardId: string) => {
  mkdirSync(holdDirectory, { recursive: true })
  const safeCardId = cardId.replaceAll(/[^a-zA-Z0-9._-]/g, '_') || 'unknown-card'
  return path.join(holdDirectory, `${safeCardId}.hold`)
}

export const getClaudeBatchHoldReleasePath = (holdPath: string) => `${holdPath}.release`

// 2026-12-23：Claude 声明后台等待后 result 回收了仍在执行的两路 Astra。
// Stop 只拦一次，交回原批号让模型取结果；不把 CLI 留在已结束的回合之外。
const delegationOwners = new Map<string, object>()
export const bindDelegationStop = (holdPath: string) => {
  const file = holdPath + '.delegates'
  const owner = {}
  delegationOwners.set(file, owner)
  removeQuietly(file)
  return (ids?: ReadonlySet<string>) => {
    if (delegationOwners.get(file) !== owner) return
    if (!ids) delegationOwners.delete(file)
    if (!ids?.size) return removeQuietly(file)
    try {
      writeFileSync(file, 'Call chill_vibe_agents.wait for each batchId until done before finishing. Do not resubmit or defer: ' + [...ids].join(', '))
    } catch { /* A hook failure must not lose the MCP result. */ }
  }
}

// 拖住最多一天：钩子超时 CLI 会直接收尾，只是退化成逐个通知，不会卡死。
export const CLAUDE_BATCH_HOLD_HOOK_TIMEOUT_SECONDS = 24 * 60 * 60

const quotePowerShellLiteral = (value: string) => `'${value.replaceAll("'", "''")}'`
const quotePosixLiteral = (value: string) => `'${value.replaceAll("'", `'"'"'`)}'`

export const buildClaudeBatchHoldHookCommand = (
  holdPath: string,
  platform: NodeJS.Platform = process.platform,
): ClaudeCompletionBoundaryHook => {
  const releasePath = getClaudeBatchHoldReleasePath(holdPath)
  if (platform === 'win32') {
    const h = quotePowerShellLiteral(holdPath)
    const r = quotePowerShellLiteral(releasePath)
    const d = quotePowerShellLiteral(holdPath + '.delegates')
    const script = [
      `if (Test-Path -LiteralPath ${d}) { $note = Get-Content -LiteralPath ${d} -Raw; Remove-Item -LiteralPath ${d} -Force -ErrorAction SilentlyContinue; if ($note) { [Console]::Error.WriteLine($note); exit 2 } }`,
      `if (Test-Path -LiteralPath ${r}) { Remove-Item -LiteralPath ${r} -Force -ErrorAction SilentlyContinue; exit 0 }`,
      `while ((Test-Path -LiteralPath ${h}) -and -not (Test-Path -LiteralPath ${r})) { Start-Sleep -Milliseconds 300 }`,
      `Remove-Item -LiteralPath ${r} -Force -ErrorAction SilentlyContinue`,
      'exit 0',
    ].join('; ')
    return {
      command: 'powershell.exe',
      args: ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script],
    }
  }
  const h = quotePosixLiteral(holdPath)
  const r = quotePosixLiteral(releasePath)
  const d = quotePosixLiteral(holdPath + '.delegates')
  return {
    command: '/bin/sh',
    args: [
      '-c',
      `if [ -s ${d} ]; then cat ${d} >&2; rm -f ${d}; exit 2; fi; if [ -e ${r} ]; then rm -f ${r}; exit 0; fi; while [ -e ${h} ] && [ ! -e ${r} ]; do sleep 0.3; done; rm -f ${r}; exit 0`,
    ],
  }
}

const removeQuietly = (filePath: string) => {
  try {
    rmSync(filePath, { force: true })
  } catch {
    // 删不掉最坏是钩子多拖一会儿（超时兜底），不能因此打断回合。
  }
}

const writeQuietly = (filePath: string) => {
  try {
    mkdirSync(path.dirname(filePath), { recursive: true })
    writeFileSync(filePath, '1')
    return true
  } catch {
    return false
  }
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

// 一个 CLI 进程一份，挂在会话池条目上：拖住状态要跨回合（拖住期间二次插话会让 CLI 先收尾再开新回合），
//   也要同时服务两条插话入口（Chill Vibe 发起的回合、后台唤醒的自发回合）。只吃主流输出，子链行不进来。
export class ClaudeBatchHold {
  // 主 agent 此刻阻塞着的前台 Agent 调用（run_in_background 不为 true、还没有 tool_result）。
  private readonly foreground = new Set<string>()
  // 已转后台、还没结束的那批（拖住就是在等它们）。
  private readonly pending = new Set<string>()
  private releaseArmed = false
  private sawToolBoundarySinceRelease = false

  readonly holdPath: string

  constructor(holdPath: string) {
    this.holdPath = holdPath
  }

  get active() {
    return this.pending.size > 0
  }

  blockingForegroundAgents() {
    return [...this.foreground]
  }

  // 插话入口在 user 帧写进 stdin 之后调用：父 agent 正阻塞在前台批次上时返回要转后台的 tool_use_id，
  //   并先落拖住文件（转后台后模型立刻作答，回合可能几秒内就走到 Stop）；否则拖住中就放行一次。
  onUserMessage(): string[] {
    const blocking = [...this.foreground]
    if (blocking.length > 0) {
      for (const id of blocking) {
        this.pending.add(id)
        this.foreground.delete(id)
      }
      writeQuietly(this.holdPath)
      return blocking
    }
    if (this.active) {
      this.releaseArmed = writeQuietly(getClaudeBatchHoldReleasePath(this.holdPath))
      this.sawToolBoundarySinceRelease = false
    }
    return []
  }

  handleLine(line: string) {
    // 大多数行（文本增量、进度）与此无关，先按子串粗筛再解析，免得每行都 JSON.parse。
    const relevant =
      line.includes('"tool_use"') ||
      line.includes('"tool_result"') ||
      line.includes('task_notification') ||
      line.includes('"type":"result"') ||
      (this.releaseArmed && (line.includes('message_start') || line.includes('"type":"assistant"')))
    if (!relevant) return
    let event: unknown
    try {
      event = JSON.parse(line)
    } catch {
      return
    }
    this.handleEvent(event)
  }

  handleEvent(event: unknown) {
    if (!isRecord(event) || (typeof event.parent_tool_use_id === 'string' && event.parent_tool_use_id)) return
    if (event.type === 'result') {
      this.foreground.clear()
      return
    }
    if (event.type === 'system' && event.subtype === 'task_notification' && !event.owned_by_subagent) {
      const toolUseId = typeof event.tool_use_id === 'string' ? event.tool_use_id : ''
      if (this.pending.delete(toolUseId) && this.pending.size === 0) this.clear()
      return
    }
    const message = isRecord(event.message) ? event.message : null
    const content = message && Array.isArray(message.content) ? message.content : []
    if (event.type === 'assistant') {
      for (const block of content) {
        if (
          isRecord(block) &&
          block.type === 'tool_use' &&
          (block.name === 'Agent' || block.name === 'Task') &&
          typeof block.id === 'string' &&
          !(isRecord(block.input) && block.input.run_in_background === true)
        ) {
          this.foreground.add(block.id)
        }
      }
    }
    if (event.type === 'user') {
      let sawToolResult = false
      for (const block of content) {
        if (isRecord(block) && block.type === 'tool_result') {
          sawToolResult = true
          if (typeof block.tool_use_id === 'string') this.foreground.delete(block.tool_use_id)
        }
      }
      if (sawToolResult && this.releaseArmed) this.sawToolBoundarySinceRelease = true
      return
    }
    // 插话在工具边界被收下：CLI 把排队的 user 帧拼进「工具结果之后的下一个请求」。看到主 agent 的工具结果、
    //   随后又开了新消息，说明那条插话已经交给模型，放行标记作废——否则这一轮收尾时会白白放掉拖住，
    //   剩下的子 agent 就会逐个把它叫醒。判不准时保留标记：多放行一次只是退化成逐个通知，不会吞消息。
    const startsMessage =
      (event.type === 'stream_event' && isRecord(event.event) && event.event.type === 'message_start') ||
      event.type === 'assistant'
    if (this.releaseArmed && startsMessage && this.sawToolBoundarySinceRelease) {
      this.releaseArmed = false
      this.sawToolBoundarySinceRelease = false
      removeQuietly(getClaudeBatchHoldReleasePath(this.holdPath))
    }
  }

  // 用户停止 / 进程结束：拖住必须立刻撤，否则 Stop 钩子会一直挂着。
  clear() {
    this.pending.clear()
    this.releaseArmed = false
    this.sawToolBoundarySinceRelease = false
    removeQuietly(this.holdPath)
    removeQuietly(getClaudeBatchHoldReleasePath(this.holdPath))
  }

  dispose() {
    this.foreground.clear()
    this.clear()
  }
}

import { randomUUID } from 'node:crypto'
import { createInterface, type Interface } from 'node:readline'
import type { Readable } from 'node:stream'

import { ClaudeBatchHold, getClaudeBatchHoldPath } from './claude-batch-hold.js'
import { writeServerLog } from './crash-logger.js'

// Long-lived Claude CLI process pool, keyed by card. The pool only understands
// process lifecycle and line routing; it never parses stream-json semantics.
// Turn parsing stays in providers.ts and is attached per turn. While a process
// is idle (between turns) any stdout means the CLI woke itself up — typically a
// background task finishing and re-invoking the agent — and is surfaced through
// the onUnsolicited callback so the host can attach a fresh stream to the card.

export type ClaudeSessionPoolChild = {
  stdout: Readable | null
  stderr: Readable | null
  stdin: {
    write: (chunk: string) => boolean
    end: () => void
    // 真实的 child.stdin 是 Socket，管道断裂时只会异步 emit 'error'。声明成可选，
    // 是因为测试替身可以是纯对象——但真实进程上这个监听必须挂上，见 wireChild。
    on?: (event: 'error', listener: (error: Error) => void) => unknown
  } | null
  kill: () => boolean
  on: (event: 'close', listener: (code: number | null) => void) => unknown
  once: (event: 'close', listener: (code: number | null) => void) => unknown
}

export type ClaudeTurnAttachment = {
  onLine: (line: string) => void
  // 回合进行中被丢弃的子链行（子 agent 输出 / 前台 Agent 心跳）：只当存活信号，不带内容。
  onSidechainActivity?: () => void
  onStderrLine: (line: string) => void
  onProcessClosed: (code: number | null) => void
}

export type ClaudeSessionPoolEntryView = {
  key: string
  sessionId: string | null
  meta: Record<string, unknown>
  child: ClaudeSessionPoolChild
}

type PoolEntry = {
  key: string
  child: ClaudeSessionPoolChild
  signature: string
  accountHome?: string
  sessionId: string | null
  meta: Record<string, unknown>
  state: 'idle' | 'turn-active'
  attachment: ClaudeTurnAttachment | null
  // 轮次序号：每次 beginTurn / 自发轮次挂载都 +1。interruptTurn 靠它认出「这条 stop 是
  // 冲着哪一轮来的」，进程是复用的，光看 state==='turn-active' 分不出上一轮还是下一轮。
  turnSerial: number
  // 本轮已发出 interrupt control_request。turn 依然 active：CLI 的收尾输出
  // （partial assistant → 合成 user 帧 → result）必须照常流给 provider 的 parser，
  // 由它正常收口并 endTurn。截断这条通道会让 parser 永远等不到 result。
  interruptRequested: boolean
  interruptDrainTimer: ReturnType<typeof setTimeout> | undefined
  interruptDrainWaiters: Set<() => void>
  // Idle output buffered between the unsolicited wake-up and the host attach.
  pendingUnsolicited: boolean
  bufferedStdout: string[]
  bufferedStderr: string[]
  closedCode: number | null
  closed: boolean
  idleTimer: ReturnType<typeof setTimeout> | undefined
  stdoutReader: Interface | null
  stderrReader: Interface | null
  observer?: {
    onLine: (line: string) => void
    onSidechainLine?: (line: string) => void
    dispose: () => void
    // 这个进程里是否还有在跑的子 agent / Workflow（主回合已结束，它们挂在后台）。
    hasLiveAgents?: () => boolean
  }
  // 统一回收等待中插话：转后台 + Stop 钩子拖住收尾（pitfall #517，见 claude-batch-hold.ts）。
  batchHold: ClaudeBatchHold
  batchHoldHeartbeat: ReturnType<typeof setInterval> | undefined
  // 已写进 stdin、模型还没开口回应的插话（pitfall #525）。CLI 可能先把当前回合收尾（result）
  //   再为这条插话起新回合；解析器靠它把那条 result 当回合边界而不是终态，卡片不会提前变 idle。
  injectedPending: boolean
  lastStdoutAt: number
}

// 签名是 JSON：只报变了哪几个键（不报值——里面有系统提示词和环境变量）。
const describeSignatureChange = (previous: string, next: string): string[] => {
  if (previous === next) return []
  try {
    const a = JSON.parse(previous) as Record<string, unknown>
    const b = JSON.parse(next) as Record<string, unknown>
    if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return ['*']
    return [...new Set([...Object.keys(a), ...Object.keys(b)])]
      .filter((key) => JSON.stringify(a[key]) !== JSON.stringify(b[key]))
  } catch {
    return ['*']
  }
}

const DEFAULT_IDLE_TIMEOUT_MS = 30 * 60_000

// Stop 钩子报出后台任务 / session_crons 时的空闲回收上限。
// 症状（2026-10-16）：父 agent 用 CronCreate 给后台 Workflow 定 3 小时自查闹钟，闹钟等待期间零 stdout，
//   30 分钟空闲回收先把进程杀了，闹钟永远不响。
// 为什么不是"有后台活就永不回收"：backgroundWorkPending 曾粘住不放（见 auto-urge 记录），必须有上界；
//   4 小时 = 3 小时闹钟 + 余量。
const DEFAULT_BACKGROUND_IDLE_TIMEOUT_MS = 4 * 60 * 60_000

// Ceiling on idle lines held for a not-yet-woken stream. A long-lived process
// can emit task bookkeeping for hours; keep the tail rather than growing without
// bound.
const MAX_BUFFERED_IDLE_LINES = 2_000

// 主模型是否真的开口（顶层 message_start 或 assistant 落盘行）。只服务「插话是否已被看到」这一个
// 标记，所以先按子串粗筛再解析，省掉每条热路径行的 JSON.parse。
const isClaudeOwnTurnOutputLine = (line: string) => {
  if (!line.includes('"message_start"') && !line.includes('"type":"assistant"')) {
    return false
  }
  try {
    const event = JSON.parse(line) as {
      type?: unknown
      parent_tool_use_id?: unknown
      event?: { type?: unknown }
    }
    if (typeof event?.parent_tool_use_id === 'string' && event.parent_tool_use_id.trim()) {
      return false
    }
    return (
      event?.type === 'assistant' ||
      (event?.type === 'stream_event' && event?.event?.type === 'message_start')
    )
  } catch {
    return false
  }
}

// 中断收尾的兜底上限。
// 症状：第一版取 2s，端到端实测（2026-08-09）直接误杀了一个健康进程——
//   CLI 正在刷输出时 control_response 花了 4.3s 才回，兜底先到，进程被 kill。
// 根因：2s 落在了正常耗时分布中间。空闲 CLI 回 1-2ms，繁忙 CLI 可到数秒，
//   这个阈值必须远离正常值域，否则它不是兜底而是竞速（同 Known Pitfall 243）。
// 为什么不能靠"收到 control_response 就解除"：pool 刻意不解析 stream-json 语义，
//   那是 providers.ts 的职责；这里只认 endTurn 这个明确的收口信号。
// 用户手感不受影响：UI 侧在 stop() 当刻就已收尾，这个定时器只决定进程能否被复用。
const DEFAULT_INTERRUPT_DRAIN_TIMEOUT_MS = 30_000


const resolveDefaultIdleTimeoutMs = () => {
  const parsed = Number.parseInt(process.env.CHILL_VIBE_CLAUDE_KEEPALIVE_IDLE_MS ?? '', 10)
  if (Number.isFinite(parsed) && parsed >= 50) {
    return parsed
  }
  return DEFAULT_IDLE_TIMEOUT_MS
}

export class ClaudeSessionPool {
  private readonly entries = new Map<string, PoolEntry>()
  private readonly acquireGenerations = new Map<string, number>()
  private readonly onUnsolicited: (
    entry: ClaudeSessionPoolEntryView,
    attach: (attachment: ClaudeTurnAttachment) => number,
  ) => void
  private readonly onIdleClose?: (
    entry: ClaudeSessionPoolEntryView,
    code: number | null,
  ) => void
  private readonly shouldWakeOnLine: (line: string) => boolean
  private readonly shouldIgnoreIdleLine: (line: string) => boolean
  private readonly interruptDrainTimeoutMs: number
  private readonly idleTimeoutMs: number
  private readonly backgroundIdleTimeoutMs: number
  private readonly respawnCloseWaitMs: number
  private readonly onProcessAcquired?: (entry: ClaudeSessionPoolEntryView) => void
  private readonly batchHoldHeartbeatMs: number
  private disposed = false

  constructor(options: {
    onProcessAcquired?: (entry: ClaudeSessionPoolEntryView) => void
    onUnsolicited: (
      entry: ClaudeSessionPoolEntryView,
      attach: (attachment: ClaudeTurnAttachment) => number,
    ) => void
    onIdleClose?: (entry: ClaudeSessionPoolEntryView, code: number | null) => void
    // Decides whether an idle stdout line actually starts a turn. The pool has
    // no stream-json knowledge of its own, so the host injects the predicate;
    // without one every line wakes a stream (the pre-gate behavior).
    shouldWakeOnLine?: (line: string) => boolean
    // Sidechain/progress lines that belong to a child Agent should neither wake
    // the owner card nor be replayed into a later genuine top-level turn.
    shouldIgnoreIdleLine?: (line: string) => boolean
    idleTimeoutMs?: number
    backgroundIdleTimeoutMs?: number
    respawnCloseWaitMs?: number
    // 软中断后等 CLI 吐完收尾输出的上限。实测原生响应 1-2ms，收尾行紧随其后；
    // 超时说明这个进程已经不听话了，必须退回硬 kill——用户点停止的心理预期是
    // 「点了就停」，不能因为协议路径卡住就把卡片挂在一个永不结束的中断态上。
    interruptDrainTimeoutMs?: number
    // 拖住期间给当前回合发存活信号的间隔（测试用；默认 30s，远小于 120s 停滞看门狗）。
    batchHoldHeartbeatMs?: number
  }) {
    this.batchHoldHeartbeatMs = options.batchHoldHeartbeatMs ?? 30_000
    this.onUnsolicited = options.onUnsolicited
    this.onProcessAcquired = options.onProcessAcquired
    this.onIdleClose = options.onIdleClose
    this.shouldWakeOnLine = options.shouldWakeOnLine ?? (() => true)
    this.shouldIgnoreIdleLine = options.shouldIgnoreIdleLine ?? (() => false)
    this.idleTimeoutMs = options.idleTimeoutMs ?? resolveDefaultIdleTimeoutMs()
    this.backgroundIdleTimeoutMs = Math.max(
      this.idleTimeoutMs,
      options.backgroundIdleTimeoutMs ?? DEFAULT_BACKGROUND_IDLE_TIMEOUT_MS,
    )
    this.respawnCloseWaitMs = options.respawnCloseWaitMs ?? 5_000
    this.interruptDrainTimeoutMs =
      options.interruptDrainTimeoutMs ?? DEFAULT_INTERRUPT_DRAIN_TIMEOUT_MS
  }

  hasEntry(key: string) {
    return this.entries.has(key)
  }

  getSessionId(key: string) {
    return this.entries.get(key)?.sessionId ?? null
  }

  isTurnActive(key: string) {
    return this.entries.get(key)?.state === 'turn-active'
  }

  canReplaceFailedSession(key: string, sessionId: string) {
    const entry = this.entries.get(key)
    return !entry || (entry.sessionId === sessionId && entry.state === 'idle' &&
      !entry.pendingUnsolicited && entry.meta.backgroundWorkPending !== true && !entry.observer?.hasLiveAgents?.())
  }

  observeProcess(key: string, child: ClaudeSessionPoolChild, observer: NonNullable<PoolEntry['observer']>) {
    const entry = this.entries.get(key)
    if (!entry || entry.child !== child || entry.observer) return false
    entry.observer = observer
    return true
  }

  isCurrentChild(key: string, child: ClaudeSessionPoolChild) {
    return this.entries.get(key)?.child === child
  }

  hasProcessObserver(key: string, child: ClaudeSessionPoolChild) {
    const entry = this.entries.get(key)
    return entry?.child === child && Boolean(entry.observer)
  }

  private disposeObserver(entry: PoolEntry) {
    const observer = entry.observer
    entry.observer = undefined
    observer?.dispose()
  }

  async acquireForTurn(options: {
    key: string
    signature: string
    accountHome?: string
    sessionId: string | undefined
    spawn: () => Promise<ClaudeSessionPoolChild | null>
    meta?: Record<string, unknown>
  }): Promise<{ child: ClaudeSessionPoolChild; reused: boolean; keptForLiveAgents?: boolean } | null> {
    const generation = (this.acquireGenerations.get(options.key) ?? 0) + 1
    this.acquireGenerations.set(options.key, generation)
    let existing = this.entries.get(options.key)
    const requestedSessionId = options.sessionId?.trim() || null

    // 2026-09-11：done 先到、CLI result 后到，紧随的追问会把健康收尾进程误杀（#369）。
    // 只等明确已中断且身份匹配的旧 turn；不能取消 idle 判据或把新输入直接写进旧 parser。
    // endTurn / exit / removeEntry 均释放等待；醒来后重新校验所有权，不能抢占新请求。
    // 2026-09-26：不再要求签名一致。停止后切思考深度再秒发，签名变了，旧实现当场 kill
    //   正在收尾中断的旧进程并立刻 --resume 同一 session，两个 CLI 并发写同一份转录，
    //   留下空 content 的消息，API 回 400「system content must contain at least one block」。
    //   同一 session 的中断收尾必须先走完，签名不符的换进程放到收尾之后。
    let drained: PoolEntry | undefined
    if (existing && !existing.closed && existing.state === 'turn-active' &&
      existing.interruptRequested &&
      requestedSessionId !== null && existing.sessionId === requestedSessionId) {
      drained = existing
      await new Promise<void>((resolve) => existing!.interruptDrainWaiters.add(resolve))
      existing = this.entries.get(options.key)
    }

    if (this.disposed || this.acquireGenerations.get(options.key) !== generation) {
      return null
    }

    // 症状：停止后 30s 内 CLI 没回收尾、用户已发下一条 → 转录被并发写坏（同上 400），或修档的 rename
    //   冲掉旧进程最后写入的行。
    // 根因（2026-11-20 审查）：等待也会被兜底计时器的 removeEntry(kill) 解除，那时 entry 已出池、
    //   进程只是收到了 kill 还没 close；下面的「等旧进程退出」只认仍在池里的 existing，被整段跳过。
    // 为什么不在 removeEntry 里等 close 再放行等待者：release / dispose / closeAll 也走它，必须同步返回。
    //   这里复用 waitForChildClose，上界仍是 respawnCloseWaitMs。
    if (drained && existing !== drained && !drained.closed) {
      await this.waitForChildClose(drained)
      if (this.disposed || this.acquireGenerations.get(options.key) !== generation) {
        return null
      }
      existing = this.entries.get(options.key)
    }

    if (existing) {
      // A live agent can defer new settings (#524), but it cannot run the next turn under another login.
      const sameAccount = existing.accountHome === options.accountHome
      const reusable = sameAccount &&
        !existing.closed &&
        existing.state === 'idle' &&
        !existing.pendingUnsolicited &&
        existing.signature === options.signature &&
        requestedSessionId !== null &&
        existing.sessionId === requestedSessionId

      if (reusable) {
        return { child: existing.child, reused: true }
      }

      // 症状：父 agent 派了 4 个后台子 agent、回合结束后用户在空闲卡上发下一条，子 agent 全被杀、面板清空
      //   （2026-12-03 卡 a4a93faa：07:25:00 修档 → 新进程续传，转录写「4 background agents didn't finish
      //   before the previous session ended」）。
      // 根因：签名不一致（这期间改过设置 / 切过中转站 / 换过档位都会变）就杀进程 --resume；CLI 杀进程即杀
      //   全部后台子 agent，而发消息本身并不需要换进程。pitfall #524。
      // 为什么只放过签名：会话不同是另一段对话、进程已坏 / 正忙不能写，那几种仍得换；签名差异只是「新设置
      //   晚点生效」，等这批子 agent 跑完、下一次发送再换进程。
      const keepForLiveAgents = sameAccount &&
        !existing.closed &&
        existing.state === 'idle' &&
        !existing.pendingUnsolicited &&
        existing.signature !== options.signature &&
        requestedSessionId !== null &&
        existing.sessionId === requestedSessionId &&
        existing.observer?.hasLiveAgents?.() === true
      if (keepForLiveAgents) {
        void writeServerLog('INFO', '[claude-pool] kept process with live background agents despite signature change', {
          key: options.key,
          changed: describeSignatureChange(existing.signature, options.signature),
        })
        return { child: existing.child, reused: true, keptForLiveAgents: true }
      }

      void writeServerLog('INFO', '[claude-pool] replacing pooled process', {
        key: options.key,
        closed: existing.closed,
        state: existing.state,
        pendingUnsolicited: existing.pendingUnsolicited,
        sessionMatches: requestedSessionId !== null && existing.sessionId === requestedSessionId,
        changed: describeSignatureChange(existing.signature, options.signature),
        liveAgents: existing.observer?.hasLiveAgents?.() === true,
      })

      const resumesSameSession =
        requestedSessionId !== null && existing.sessionId === requestedSessionId && !existing.closed
      const previous = existing
      this.removeEntry(existing, { kill: true })
      // 旧进程还没退出就 --resume 同一 session 会让两个 CLI 并发写转录（见上）。
      if (resumesSameSession) {
        await this.waitForChildClose(previous)
        if (this.disposed || this.acquireGenerations.get(options.key) !== generation) {
          return null
        }
      }
    }

    const child = await options.spawn()
    if (!child) {
      return null
    }

    if (this.disposed || this.acquireGenerations.get(options.key) !== generation) {
      child.kill()
      return null
    }

    const entry: PoolEntry = {
      key: options.key,
      child,
      signature: options.signature,
      accountHome: options.accountHome,
      sessionId: options.sessionId?.trim() || null,
      meta: options.meta ?? {},
      state: 'idle',
      turnSerial: 0,
      interruptRequested: false,
      interruptDrainTimer: undefined,
      interruptDrainWaiters: new Set(),
      attachment: null,
      pendingUnsolicited: false,
      bufferedStdout: [],
      bufferedStderr: [],
      closedCode: null,
      closed: false,
      idleTimer: undefined,
      stdoutReader: null,
      stderrReader: null,
      batchHold: new ClaudeBatchHold(getClaudeBatchHoldPath(options.key)),
      batchHoldHeartbeat: undefined,
      injectedPending: false,
      lastStdoutAt: Date.now(),
    }

    this.entries.set(options.key, entry)
    this.onProcessAcquired?.(this.toEntryView(entry))
    this.wireChild(entry)
    this.armIdleTimer(entry)
    return { child, reused: false }
  }

  beginTurn(key: string, attachment: ClaudeTurnAttachment, expectedChild?: ClaudeSessionPoolChild) {
    const entry = this.entries.get(key)
    if (!entry || (expectedChild && entry.child !== expectedChild)) {
      return false
    }

    entry.state = 'turn-active'
    entry.turnSerial += 1
    entry.attachment = attachment
    entry.pendingUnsolicited = false
    entry.bufferedStdout = []
    entry.bufferedStderr = []
    entry.interruptRequested = false
    entry.injectedPending = false
    this.clearInterruptDrainTimer(entry)
    this.clearIdleTimer(entry)
    return true
  }

  // 当前（最近一次开始的）轮次序号。调用方在 beginTurn 之后取一次，之后所有
  // interruptTurn 都带着它，这样「上一轮的迟到 stop」就打不到复用同一进程的下一轮。
  getTurnSerial(key: string, expectedChild?: ClaudeSessionPoolChild): number | null {
    const entry = this.entries.get(key)
    if (!entry || (expectedChild && entry.child !== expectedChild)) {
      return null
    }
    return entry.turnSerial
  }

  endTurn(key: string, expectedChild?: ClaudeSessionPoolChild) {
    const entry = this.entries.get(key)
    if (!entry || (expectedChild && entry.child !== expectedChild)) {
      return
    }

    entry.state = 'idle'
    entry.attachment = null
    entry.pendingUnsolicited = false
    entry.bufferedStdout = []
    entry.bufferedStderr = []
    entry.injectedPending = false
    // 中断的收尾已经走完正常通道到达这里，兜底 kill 必须随之解除，
    // 否则它会在几秒后杀掉一个已经健康回到 idle 的进程。
    entry.interruptRequested = false
    this.clearInterruptDrainTimer(entry)
    this.armIdleTimer(entry)
    this.resolveInterruptDrainWaiters(entry)
  }

  // 软中断：往 CLI 的 stdin 写一行 control_request，让它 abort 当前 turn，
  // 进程、session 与完整上下文全程存活（原生实测：三轮对话两次中断共用一个 session_id）。
  // 症状：旧实现点停止直接 child.kill()，把整个 CLI 连同进程内正在跑的 Workflow 子 agent
  //   一并砍掉，原生会话被留在半死状态，只能整个作废重来（Known Pitfall 118 的
  //   「打断后清 sessionId」补偿正是为了绕开这个脏状态）。
  // 根因：Chill Vibe 从来没接过 stream-json 的控制通道，停止只有 OS 信号一条路可走。
  // 为什么不能换写法：这条通道依赖 keepalive 的 `--input-format stream-json` 让 stdin 常驻可写。
  //   写不进去（无 stdin / 进程已关 / 根本没有活动 turn）必须如实返回 false 让调用方硬 kill 兜底，
  //   绝不能静默吞掉——那等于停止按钮失灵，比退化回 kill 更糟。
  //
  // 轮次校验（expectedTurnSerial，2026-09-30）：
  // 症状：点「继续」（空草稿 → "Please continue."）后 0.5~4.6 秒又被停下，得再点一次。
  //   16 天 48 例、每例都紧跟上一轮被停止（间隔 0.15~0.67s）；09-23 652caedc 的 P1 只跑了 4299ms，
  //   CLI 写下中断标记后 21ms 渲染层就收到 manual 停止；09-09 19885269 的 P1 只跑了 513ms。
  // 根因：进程是按卡复用的，这里过去只看「进程此刻是不是 turn-active」。上一轮 X 的迟到 stop
  //   （重复 stop、无 ack 兜底、竞态）赶在下一轮 P1 已经开始之后才到，进程恰好正忙，
  //   就把 interrupt 写进了 P1。真实 CLI 探针（09-30）证明 CLI 本身不会自杀 P1，
  //   所以中断必须是外面写进去的。
  // 为什么不能换写法：只在 ChatManager 里判 stream 终态挡不住——unsolicited 轮次的 stopHook
  //   是「进程作用域」，stream 早已 finalize 了它仍然能碰到进程。唯一稳的锚点是池里的轮次序号：
  //   stop 从 beginTurn 起就带着自己那一轮的序号，序号对不上就一个字节都不写，也不挂兜底 kill。
  interruptTurn(key: string, expectedChild?: ClaudeSessionPoolChild, expectedTurnSerial?: number) {
    const entry = this.entries.get(key)
    if (
      entry &&
      expectedTurnSerial !== undefined &&
      entry.turnSerial !== expectedTurnSerial &&
      (!expectedChild || entry.child === expectedChild)
    ) {
      // 自证探针：这一行一旦出现在 server.log，就说明「迟到的 stop 撞上同进程下一轮」
      // 这条竞态在真实环境里确实发生过，且已被挡下。
      void writeServerLog('WARN', '[claude-pool] stale interrupt blocked', {
        key,
        expectedTurnSerial,
        currentTurnSerial: entry.turnSerial,
        turnActive: entry.state === 'turn-active',
      })
    }
    if (
      !entry ||
      (expectedChild && entry.child !== expectedChild) ||
      (expectedTurnSerial !== undefined && entry.turnSerial !== expectedTurnSerial) ||
      entry.closed ||
      entry.state !== 'turn-active' ||
      !entry.child.stdin
    ) {
      return false
    }

    const line = JSON.stringify({
      type: 'control_request',
      request_id: `chill-vibe-interrupt-${randomUUID()}`,
      request: { subtype: 'interrupt' },
    })

    try {
      entry.child.stdin.write(`${line}\n`)
    } catch {
      return false
    }

    // 刻意不动 state / attachment：收尾输出继续走正常 turn 通道，provider 的
    // parser 看到 result 后自己 onSettled → endTurn，进程干净地回到 idle。
    // 迟到的 delta 由 host 侧的 terminal 守卫拦掉（stream 早已 finalize），
    // 这里再截一道只会让 parser 悬空。
    entry.interruptRequested = true
    // 停止之后不再等插话的新回合：这一轮马上收尾。
    entry.injectedPending = false
    // 停止要真能停：拖住中的 Stop 钩子不撤，回合永远收不了尾（pitfall #517）。
    entry.batchHold.clear()
    this.syncBatchHoldHeartbeat(entry)
    this.armInterruptDrainTimer(entry)
    return true
  }

  // 回合进行中「插话」：不打断，直接把 user 帧写进活动回合。
  // 症状：2026-11-20 用户——流式中发消息会杀掉会话里在跑的子 agent，想要「消息立马发、子 agent 别死」。
  // 根因：旧路径是「软中断 + 排队重发」，而 CLI 的 interrupt 会 kill 全部 running 子代理（pitfall #318）。
  //   真 CLI 探针（scripts/probe-claude-midturn-message.mjs，2.1.322）：回合中写 user 帧，CLI 在下一个
  //   工具边界交给模型、同一轮作答，子代理进程全程存活。
  // 为什么要求 turn-active + 序号匹配 + 未请求中断：空闲进程收到 user 帧会被 CLI 当新回合跑，
  //   渲染端已不在听；已中断的回合马上收尾，写进去的话会被当成下一轮，同样没人接。
  injectUserMessage(
    key: string,
    jsonLine: string,
    expectedChild: ClaudeSessionPoolChild,
    expectedTurnSerial: number,
  ) {
    const entry = this.entries.get(key)
    if (
      !entry ||
      entry.child !== expectedChild ||
      entry.turnSerial !== expectedTurnSerial ||
      entry.closed ||
      entry.state !== 'turn-active' ||
      entry.interruptRequested ||
      !entry.child.stdin
    ) {
      return false
    }
    try {
      entry.child.stdin.write(`${jsonLine}\n`)
    } catch {
      return false
    }
    // 插话已进 stdin，但模型可能还没看到它：CLI 会先把当前回合收尾（result）再为新回合处理它。
    // 解析器据此把那条 result 当回合边界，直到主模型真的开口（见 hasUnconsumedInject）。
    entry.injectedPending = true
    this.releaseForegroundBatch(entry)
    return true
  }

  // 这条插话是否还没被模型开口回应。正常 result 到达时用它决定「这是回合收尾还是回合边界」。
  hasUnconsumedInject(
    key: string,
    expectedChild?: ClaudeSessionPoolChild,
    expectedTurnSerial?: number,
  ) {
    const entry = this.entries.get(key)
    if (!entry || (expectedChild && entry.child !== expectedChild) || entry.closed) {
      return false
    }
    if (expectedTurnSerial !== undefined && entry.turnSerial !== expectedTurnSerial) {
      return false
    }
    return entry.injectedPending
  }

  // 统一回收等待中插话（pitfall #517）：父 agent 正前台等一批子 agent 时，user 帧要等整批返回才轮到模型。
  // 症状：2026-12-02 用户——卡 45dc07e0 的插话 1.5 小时+没反应。先写 user 帧再转后台：阻塞的 Agent 调用
  //   提前回执，CLI 把插话拼进同一个请求，同一个父 agent 马上带工具作答；剩下的完成通知由 Stop 钩子拖住凑齐
  //   一次交回（见 claude-batch-hold.ts）。只转这批的 tool_use_id——不带 id 的 Ctrl+B 会连子 agent 自己的
  //   前台命令一起转后台，子 agent 被打乱重跑（同日实测）。
  // 症状（隐患，2026-12-02 自查）：拖住期间 CLI 不发任何钩子事件；插话后的新回合没有 Agent 调用，provider 停滞看门狗按
  //   120s 算，剩下的子 agent 长时间不出声就会误杀进程、连带杀掉整批子 agent。拖住中按固定间隔给当前回合发存活信号；
  //   进程 30 分钟一行都没吐（真死了）就不再续命，交还给看门狗兜底——与前台等待时的 30 分钟硬上限同口径。
  private syncBatchHoldHeartbeat(entry: PoolEntry) {
    const want = entry.batchHold.active && !entry.closed && this.entries.get(entry.key) === entry
    if (!want) {
      if (entry.batchHoldHeartbeat) clearInterval(entry.batchHoldHeartbeat)
      entry.batchHoldHeartbeat = undefined
      return
    }
    if (entry.batchHoldHeartbeat) return
    entry.batchHoldHeartbeat = setInterval(() => {
      if (!entry.batchHold.active || entry.closed) {
        this.syncBatchHoldHeartbeat(entry)
        return
      }
      if (Date.now() - entry.lastStdoutAt > 30 * 60_000) return
      if (entry.state === 'turn-active') entry.attachment?.onSidechainActivity?.()
      else this.armIdleTimer(entry)
    }, this.batchHoldHeartbeatMs)
    entry.batchHoldHeartbeat.unref?.()
  }

  private releaseForegroundBatch(entry: PoolEntry) {
    const toolUseIds = entry.batchHold.onUserMessage()
    this.syncBatchHoldHeartbeat(entry)
    for (const toolUseId of toolUseIds) {
      try {
        entry.child.stdin?.write(
          `${JSON.stringify({
            type: 'control_request',
            request_id: `chill-vibe-batch-detach-${randomUUID()}`,
            request: { subtype: 'background_tasks', tool_use_id: toolUseId },
          })}\n`,
        )
      } catch {
        // 写不进去最坏退回旧行为（等整批返回才看到插话），不影响消息本身已送达。
      }
    }
    if (toolUseIds.length > 0) {
      void writeServerLog('INFO', '[chat-inject] foreground batch detached for user message', {
        cardId: entry.key,
        agents: toolUseIds.length,
      })
    }
  }

  updateSessionId(key: string, sessionId: string, expectedChild?: ClaudeSessionPoolChild) {
    const entry = this.entries.get(key)
    if (entry && (!expectedChild || entry.child === expectedChild) && sessionId.trim()) {
      entry.sessionId = sessionId.trim()
    }
  }

  updateMeta(
    key: string,
    patch: Record<string, unknown>,
    expectedChild?: ClaudeSessionPoolChild,
  ) {
    const entry = this.entries.get(key)
    if (entry && (!expectedChild || entry.child === expectedChild)) {
      const wasBackgroundPending = entry.meta.backgroundWorkPending === true
      entry.meta = { ...entry.meta, ...patch }
      // 回合收尾时空闲计时已按旧窗口开始；后台状态翻转要按新窗口重新计时。
      if (wasBackgroundPending !== (entry.meta.backgroundWorkPending === true) && entry.idleTimer) {
        this.armIdleTimer(entry)
      }
    }
  }

  writeUserMessage(key: string, jsonLine: string, expectedChild?: ClaudeSessionPoolChild) {
    const entry = this.entries.get(key)
    if (
      !entry ||
      (expectedChild && entry.child !== expectedChild) ||
      entry.closed ||
      !entry.child.stdin
    ) {
      return false
    }

    try {
      // stdin.write returning false only means backpressure — the chunk is
      // already queued and will drain. Long prompts routinely overflow the
      // pipe's high-water mark, so that return value must not be treated as a
      // failed write (it used to kill the CLI and error the card).
      entry.child.stdin.write(`${jsonLine}\n`)
      return true
    } catch {
      return false
    }
  }

  releaseEntry(key: string, expectedChild?: ClaudeSessionPoolChild) {
    const entry = this.entries.get(key)
    if (entry && (!expectedChild || entry.child === expectedChild)) {
      this.invalidatePendingAcquire(key)
      this.removeEntry(entry, { kill: true })
    } else if (!expectedChild) {
      this.invalidatePendingAcquire(key)
    }
  }

  async releaseAccount(home: string) {
    const entries = [...this.entries.values()].filter(entry => entry.accountHome === home)
    if (entries.some(entry => entry.state === 'turn-active' || entry.pendingUnsolicited ||
      entry.meta.backgroundWorkPending || entry.observer?.hasLiveAgents?.())) return false
    await Promise.all(entries.map(entry => {
      const closed = this.waitForChildClose(entry)
      this.releaseEntry(entry.key, entry.child)
      return closed
    }))
    return entries.every(entry => entry.closed)
  }

  closeAll() {
    for (const key of this.acquireGenerations.keys()) {
      this.invalidatePendingAcquire(key)
    }
    for (const entry of [...this.entries.values()]) {
      this.removeEntry(entry, { kill: true })
    }
  }

  dispose() {
    this.disposed = true
    this.closeAll()
  }

  private invalidatePendingAcquire(key: string) {
    this.acquireGenerations.set(key, (this.acquireGenerations.get(key) ?? 0) + 1)
  }

  private wireChild(entry: PoolEntry) {
    if (entry.child.stdout) {
      entry.stdoutReader = createInterface({ input: entry.child.stdout })
      entry.stdoutReader.on('line', (line) => this.handleStdoutLine(entry, line))
    }

    if (entry.child.stderr) {
      entry.stderrReader = createInterface({ input: entry.child.stderr })
      entry.stderrReader.on('line', (line) => this.handleStderrLine(entry, line))
    }

    // 症状：2026-08-10 全天 7 次整窗口闪退，内存充足（空闲 13-16GB、应用仅 470MB），
    //   无 crash dump、无 Windows 事件、无退出日志。按构建二分，故障只出现在
    //   8/9 23:28 及之后的包——第一个会主动往 stdin 写字节的版本；更早的包只在
    //   系统提交内存顶满（空闲 4-7GB）时才死，是完全另一类故障。
    // 根因：child.stdin 是 Socket，管道断裂的 EPIPE **只以异步 'error' 事件出现**，
    //   `stdin.write()` 外层的 try/catch 根本接不到；而这里过去只接了 stdout/stderr/close，
    //   stdin 上一个监听器都没有。Node 对无人监听的 stream 'error' 直接 throw，
    //   升级成 uncaughtException 把宿主进程整个带走，连写 dump 都来不及——正是"三缺"现场。
    // 为什么不能只在调用点补 try/catch：异步 error 不经过调用点的栈，补多少个都拦不住。
    //   唯一有效的位置就是这里：建进程时挂一次，interruptTurn / writeUserMessage 等
    //   所有写入路径一并受保护。
    entry.child.stdin?.on?.('error', () => {
      // 管道断裂本身不是需要处置的错误：进程真的退出时 'close' 会照常收尾并清理
      // entry。这里只负责吸收事件，阻止它冒泡成未捕获异常。
    })

    entry.child.once('close', (code) => this.handleChildClose(entry, code))
  }

  private armInterruptDrainTimer(entry: PoolEntry) {
    this.clearInterruptDrainTimer(entry)
    entry.interruptDrainTimer = setTimeout(() => {
      entry.interruptDrainTimer = undefined
      if (!entry.interruptRequested || entry.state !== 'turn-active') {
        return
      }
      // 收尾迟迟不来说明这个 CLI 已经不听协议了。软中断的前提就此不成立，
      // 退回硬 kill —— 宁可牺牲进程复用，也不能让卡片挂在永不结束的中断态上。
      this.removeEntry(entry, { kill: true })
    }, this.interruptDrainTimeoutMs)
    entry.interruptDrainTimer.unref?.()
  }

  private clearInterruptDrainTimer(entry: PoolEntry) {
    if (entry.interruptDrainTimer) {
      clearTimeout(entry.interruptDrainTimer)
      entry.interruptDrainTimer = undefined
    }
  }

  private resolveInterruptDrainWaiters(entry: PoolEntry) {
    for (const resolve of entry.interruptDrainWaiters) resolve()
    entry.interruptDrainWaiters.clear()
  }

  private handleStdoutLine(entry: PoolEntry, line: string) {
    if (this.entries.get(entry.key) !== entry) return
    entry.lastStdoutAt = Date.now()
    if (this.shouldIgnoreIdleLine(line)) {
      // Child-Agent sidechain output is never owner-card content: it must not reach the
      // observer, the active turn, or the buffer replayed into a later task-notification turn.
      // But it does prove the pooled process is working, so it still counts as liveness.
      // 症状：父回合前台等子 agent（统一回收）时，子 agent 单条命令跑过 11 分钟，整批被停滞看门狗连带杀掉；
      //   空闲期后台子 agent 只出子链行时，进程被当成安静回收。
      // 根因：2026-12-01 探针实测前台等待期间父流只有 CLI 每 30 秒一行带 parent_tool_use_id 的 tool_progress
      //   心跳；这里整行丢弃后看门狗和空闲计时器都看不到它（空闲那半是 9390a6b 把丢弃提到函数开头带出来的）。
      // 被否决：把子链行放给回合解析——会把子 agent 的文本和工具调用当成主卡内容。pitfall #516。
      if (entry.state === 'turn-active') entry.attachment?.onSidechainActivity?.()
      else this.armIdleTimer(entry)
      entry.observer?.onSidechainLine?.(line)
      return
    }
    entry.observer?.onLine(line)
    entry.batchHold.handleLine(line)
    this.syncBatchHoldHeartbeat(entry)
    // 插话已被模型看到：顶层 message_start / assistant 才是主模型开口（子链行已在上面截掉）。
    if (entry.injectedPending && isClaudeOwnTurnOutputLine(line)) {
      entry.injectedPending = false
    }
    if (entry.state === 'turn-active' && entry.attachment) {
      entry.attachment.onLine(line)
      return
    }

    this.armIdleTimer(entry)

    // Idle output: the CLI woke itself (e.g. a background task finished and the
    // agent resumed). Buffer eligible lines until the host attaches a stream.
    entry.bufferedStdout.push(line)
    if (entry.bufferedStdout.length > MAX_BUFFERED_IDLE_LINES) {
      entry.bufferedStdout.splice(0, entry.bufferedStdout.length - MAX_BUFFERED_IDLE_LINES)
    }
    // Background-task bookkeeping (`task_updated`, `background_tasks_changed`,
    // …) arrives while idle without the agent being re-invoked. Waking a stream
    // on those would park the card in `streaming` with nothing behind it until
    // the stall watchdog fires minutes later, so only a line that genuinely
    // starts a turn opens the stream. The bookkeeping stays buffered and is
    // replayed on attach.
    if (!this.shouldWakeOnLine(line)) {
      return
    }

    if (!entry.pendingUnsolicited) {
      entry.pendingUnsolicited = true
      this.onUnsolicited(
        this.toEntryView(entry),
        (attachment) => this.attachUnsolicited(entry, attachment),
      )
    }
  }

  private handleStderrLine(entry: PoolEntry, line: string) {
    if (entry.state === 'turn-active' && entry.attachment) {
      entry.attachment.onStderrLine(line)
      return
    }

    // Stray idle diagnostics alone must not fabricate an unsolicited turn.
    entry.bufferedStderr.push(line)
  }

  private attachUnsolicited(entry: PoolEntry, attachment: ClaudeTurnAttachment): number {
    entry.state = 'turn-active'
    entry.turnSerial += 1
    const turnSerial = entry.turnSerial
    entry.attachment = attachment
    entry.pendingUnsolicited = false
    this.clearIdleTimer(entry)

    const stdoutBacklog = entry.bufferedStdout
    const stderrBacklog = entry.bufferedStderr
    entry.bufferedStdout = []
    entry.bufferedStderr = []

    for (const line of stderrBacklog) {
      attachment.onStderrLine(line)
    }
    for (const line of stdoutBacklog) {
      attachment.onLine(line)
    }

    if (entry.closed) {
      attachment.onProcessClosed(entry.closedCode)
    }

    return turnSerial
  }

  private handleChildClose(entry: PoolEntry, code: number | null) {
    this.disposeObserver(entry)
    entry.batchHold.dispose()
    this.syncBatchHoldHeartbeat(entry)
    entry.closed = true
    entry.closedCode = code
    this.clearIdleTimer(entry)
    this.clearInterruptDrainTimer(entry)
    entry.stdoutReader?.close()
    entry.stderrReader?.close()

    const wasCurrentEntry = this.entries.get(entry.key) === entry
    if (wasCurrentEntry) {
      this.entries.delete(entry.key)
    }
    this.resolveInterruptDrainWaiters(entry)

    if (entry.state === 'turn-active' && entry.attachment) {
      entry.attachment.onProcessClosed(code)
      entry.attachment = null
      return
    }

    if (
      wasCurrentEntry &&
      !entry.pendingUnsolicited &&
      entry.meta.backgroundWorkPending === true
    ) {
      this.onIdleClose?.(this.toEntryView(entry), code)
    }

    // Idle exit with a pending unsolicited wake-up: keep the buffered lines so
    // the late attachment can replay them and then observe the closure. A plain
    // idle exit needs no notification — the next request just spawns fresh.
  }

  private armIdleTimer(entry: PoolEntry) {
    this.clearIdleTimer(entry)

    if (this.disposed || entry.closed || entry.state === 'turn-active') {
      return
    }

    // 进程里还有在跑的子 agent 也按长窗口算：杀进程 = 杀掉它们（pitfall #524 同根）。
    //   backgroundWorkPending 在回合开始时被清、只靠 Stop 钩子补回，子 agent 长时间不出声时靠不住。
    const longWindow =
      entry.meta.backgroundWorkPending === true || entry.observer?.hasLiveAgents?.() === true
    entry.idleTimer = setTimeout(() => {
      entry.idleTimer = undefined
      if (entry.closed || entry.state === 'turn-active') {
        return
      }
      // 计时开始时还没登记上的子 agent（回合收尾后才转后台），到点再看一眼，改按长窗口重新计时。
      if (!longWindow && entry.observer?.hasLiveAgents?.() === true) {
        this.armIdleTimer(entry)
        return
      }
      // Quiet for the whole idle window: no background task came back, recycle
      // the process. The next user message simply resumes via `-r <sessionId>`.
      this.removeEntry(entry, { kill: true, notifyPendingIdleClose: true })
    }, longWindow ? this.backgroundIdleTimeoutMs : this.idleTimeoutMs)
  }

  private clearIdleTimer(entry: PoolEntry) {
    if (entry.idleTimer) {
      clearTimeout(entry.idleTimer)
      entry.idleTimer = undefined
    }
  }

  private toEntryView(entry: PoolEntry): ClaudeSessionPoolEntryView {
    return {
      key: entry.key,
      sessionId: entry.sessionId,
      meta: entry.meta,
      child: entry.child,
    }
  }

  private waitForChildClose(entry: PoolEntry) {
    if (entry.closed) {
      return Promise.resolve()
    }
    return new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, this.respawnCloseWaitMs)
      entry.child.once('close', () => {
        clearTimeout(timer)
        resolve()
      })
    })
  }

  private removeEntry(
    entry: PoolEntry,
    options: { kill: boolean; notifyPendingIdleClose?: boolean },
  ) {
    this.disposeObserver(entry)
    this.clearIdleTimer(entry)
    this.clearInterruptDrainTimer(entry)
    entry.batchHold.dispose()
    this.syncBatchHoldHeartbeat(entry)

    if (
      options.notifyPendingIdleClose &&
      entry.state === 'idle' &&
      !entry.pendingUnsolicited &&
      entry.meta.backgroundWorkPending === true
    ) {
      this.onIdleClose?.(this.toEntryView(entry), null)
      entry.meta = { ...entry.meta, backgroundWorkPending: false }
    }

    if (this.entries.get(entry.key) === entry) {
      this.entries.delete(entry.key)
    }
    this.resolveInterruptDrainWaiters(entry)

    if (options.kill && !entry.closed) {
      try {
        entry.child.stdin?.end()
      } catch {
        // The pipe may already be gone; the kill below is the real teardown.
      }
      try {
        entry.child.kill()
      } catch {
        // Best-effort cleanup; the close handler clears remaining state.
      }
    }
  }
}

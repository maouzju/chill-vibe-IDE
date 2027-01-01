import type { ChildProcess } from 'node:child_process'

import type { Request, Response } from 'express'

import type {
  ClaudeAgentStatusPush,
  ChatRequest,
  ImageAttachment,
  StreamActivity,
  StreamAssistantMessage,
  StreamContextUsageEvent,
  StreamErrorEvent,
  StreamErrorHint,
  StreamEventMap,
} from '../shared/schema.js'
import { mergeContextUsageEvents } from '../shared/context-usage.js'
import { compactStreamErrorMessage } from '../shared/stream-error-text.js'
import { createClaudeAgentRuntime } from './claude-agent-runtime.js'
import { registerClaudeAgentPanel } from './cross-provider-mcp.js'
import { readClaudeCompletionBoundary } from './claude-completion-boundary.js'
import {
  ClaudeSessionPool,
  type ClaudeSessionPoolEntryView,
  type ClaudeTurnAttachment,
} from './claude-session-pool.js'
import {
  buildActiveStreamViews,
  createChatStreamTapRegistry,
  type ActiveStreamView,
  type ChatStreamTapEvent,
} from './chat-stream-tap.js'
import { writeServerLog } from './crash-logger.js'
import {
  captureWorkspaceSnapshot,
  captureWorkspaceSnapshotTimeoutMs,
  diffWorkspaceSnapshot,
} from './git-workspace.js'
import {
  createClaudeUnsolicitedTurnAttachment,
  isClaudeSidechainLine,
  isClaudeTurnStartLine,
  launchProviderRun,
  buildClaudeMidTurnUserFrame,
  tryInterruptProviderTurn,
  tryInjectProviderTurnMessage,
  type MidTurnMessage,
} from './providers.js'

type StreamName = keyof StreamEventMap

export type StreamEnvelope = {
  event: StreamName
  data: StreamEventMap[StreamName]
}

type StreamActivityEnvelope = {
  event: 'activity'
  data: StreamActivity
}

type StreamAssistantMessageEnvelope = {
  event: 'assistant_message'
  data: StreamAssistantMessage
}

type StreamSubscriber = (payload: StreamEnvelope) => void

type TextPosition = { length: number; leading: number; segmentId?: string; retracted?: boolean }

type StreamRecord = {
  accountIds?: Set<string>
  id: string
  cardId?: string
  // 请求体带来的回合来源（目前只有 App 自己发的自动 /compact）。不叫 origin：
  // ChatStopLogFields 的 origin 指停止来源。
  requestOrigin?: ChatRequest['origin']
  backlog: StreamEnvelope[]
  textOffsets?: Map<string, TextPosition>
  anonymousText?: TextPosition & { segmentId: string }
  codexWait?: StreamEventMap['codex_wait']
  listeners: Set<Response>
  subscribers: Set<StreamSubscriber>
  child?: ChildProcess
  // 自发 turn 没有 managed child；返回 true = 进程与会话原样保留（软中断成功，或这一轮
  // 早已结束无需中断），false = 已硬杀兜底、会话可能是脏的。
  stopHook?: () => boolean
  // 自发 turn 的回合中插话：同样没有 managed child，只能直接走池子（见 handleUnsolicitedClaudeTurn）。
  injectHook?: (message: MidTurnMessage) => Promise<boolean>
  // 流的创建时刻，只用来在 [chat-stop] 日志里给出「这一轮跑了多久就被停下」。
  startedAt: number
  latestSessionId?: string
  terminal: boolean
  stopRequested: boolean
  softInterrupted?: boolean
  cleanupTimer?: ReturnType<typeof setTimeout>
  // Set while finalizeWithWorkspaceEdits awaits the git diff. stop() uses it to
  // hand its terminal `done` to that in-flight settle instead of racing it.
  workspaceDiffInFlight?: boolean
}

export type UnsolicitedStreamNotification = {
  cardId: string
  streamId: string
  sessionId?: string | null
  agentStatus?: ClaudeAgentStatusPush['agentStatus']
}

export type ChatStreamStopResult = {
  stopped: boolean
  interrupted?: boolean
  // 0 表示终态已经同步发出；> 0 表示终态被刻意推迟（正在等收尾 workspace diff），
  // 且最长不超过这么久。渲染进程据此放宽它自己的"服务端没回应"本地兜底。
  settlingWithinMs: number
}

const cleanupDelayMs = 5 * 60 * 1000
// 症状 — 上一版让 stop() 挂一个 3s 宽限定时器等收尾 diff，超时就自己发 done；
//   于是 diff 慢于 3s 时 edits 改动卡被静默丢弃，结果与完全不修一模一样。
// 根因 — 宽限定时器与 diff 完成是**两个独立竞速**，中间存在"diff 明明完成了、
//   结果却被扔掉"的窗口：定时器回调先置 terminal，await 之后的 `!stream.terminal`
//   守卫随即挡掉 emit。而 3s 这个值本身就选错了 —— tests/chat-manager-stop-race
//   记着真实 workspace diff 实测 74ms~3.5s（2026-08-02），"兜底"落在正常耗时分布
//   中间，正常波动就会触发。
// 为什么不能只是把 3s 调大 — 那只是把窗口挪远，竞速结构还在。改成给 diff 自身设
//   硬超时后，"拿到结果"与"放弃"成为**同一个决策点**：要么 edits 在 done 之前发出，
//   要么根本没产生过 edits，不存在"完成了却被丢弃"的中间态。
const workspaceDiffHardTimeoutMs = 12_000
// 收尾窗口里最多等多久补充信息（Gemini 的上下文占用），超过就放弃这一轮的占用。
const pendingUsageWaitMs = 2_500
// 发消息前的工作区基线也必须有上界：它跑在主进程主线程上，2026-08-12 实测这台机器
// 单次 git spawn 最坏 6910ms，足以单独触发 Windows 的"窗口无响应"判定。取值与
// git-workspace 的 captureWorkspaceSnapshotTimeoutMs 同源：要的是"有上界"（此前是
// 无穷），阈值必须远离正常耗时分布，否则代价是这一轮丢掉兜底改动卡。
const workspaceSnapshotHardTimeoutMs = captureWorkspaceSnapshotTimeoutMs

// 症状 — 上一轮的收尾 diff 超时后，那一串 git 仍在跑，和下一轮的 diff 叠加成 spawn 风暴。
// 根因 — 2026-08-12：旧写法只是 Promise.race，超时只是**放弃等待**，既不 abort 也不 kill；
//   一次 workspace diff 最多派生 3×256 个 git 子进程，而在这台机器上 spawn() 本身就是
//   主线程同步阻塞（p90=1831ms、最坏单次 6910ms）。
// 为什么不能只把 12s 调小 — 那只改变放弃的时刻，不改变"放弃之后还在跑"这个结构。改成
//   传 AbortSignal 给 work 之后，超时既停止等待也真正取消底层工作（runGit 到点 kill 子
//   进程、取消后不再派生新的），这是同一个决策点。
// Promise.race 的 loser 超时后就没人再 await 了，它若之后 reject 就是一条
// unhandled rejection（在 Electron 主进程里会被当成崩溃级日志）。先用 catch 把
// rejection 中和成 null，race 才干净地只剩"拿到结果 / 超时放弃"两个出口——
// 这也正好保留了原来"diff 出错时照常收尾"的语义。
const withHardTimeout = async <T>(
  start: (signal: AbortSignal) => Promise<T>,
  timeoutMs: number,
): Promise<T | null> => {
  const controller = new AbortController()
  const guarded = start(controller.signal).catch(() => null)
  let timer: ReturnType<typeof setTimeout> | undefined

  try {
    return await Promise.race([
      guarded,
      new Promise<null>((resolve) => {
        timer = setTimeout(() => {
          controller.abort()
          resolve(null)
        }, timeoutMs)
      }),
    ])
  } finally {
    if (timer) {
      clearTimeout(timer)
    }
  }
}

type ChatStopLogFields = {
  streamId: string
  cardId?: string
  origin?: string
  outcome: 'stopping' | 'already-terminal' | 'unknown-stream'
  ageMs?: number
  kind?: 'unsolicited' | 'run' | 'launching'
  repeat?: boolean
  softInterrupted?: boolean
  diffInFlight?: boolean
}

// server.log 里的取证行。判读：某条流以 aborted_streaming 收尾却没有对应的 [chat-stop]，
// 说明是 CLI 自己中止的；有，则 origin + ageMs 直接点名是谁、在这一轮跑了多久时停的它。
const logChatStop = (fields: ChatStopLogFields) => {
  // origin 来自 IPC / HTTP 查询串，截断以免一行日志被撑爆。
  const origin = fields.origin?.trim().slice(0, 64) || 'unknown'
  void writeServerLog('INFO', '[chat-stop]', { ...fields, origin })
}

const maxBacklogSize = 2000

// 2026-12-17：在 22 个事件的每个间隙保存再重挂，旧的撤回会删除同编号的新回复，
// 使它重新排到后来的工具之后。晚编号沿用原气泡；撤回后首次再写才换身份。
// 只靠窗口端记绑定不够：回放队首滚出时，最初的无编号片段可能已不在队列中。
const getTextPosition = (stream: StreamRecord, key: string, action: 'delta' | 'replace' | 'retract') => {
  const offsets = stream.textOffsets ??= new Map<string, TextPosition>()
  const previous = offsets.get(key)
  if (previous && (!previous.retracted || action === 'retract')) return previous
  const position: TextPosition = { length: 0, leading: 0 }
  if (previous) {
    position.segmentId = crypto.randomUUID()
  } else if (action !== 'retract') {
    if (action === 'replace') position.segmentId = stream.anonymousText?.segmentId
    stream.anonymousText = undefined
  }
  offsets.set(key, position)
  return position
}

// 2026-12-17：已有「哈哈」的窗口重挂，重放两片再来一个「哈」会变成五个字。
// 只给回放副本记位置；按字面去重会吞掉真实的重复字，从队首计数则在 2000 项滚出后失准。
// 无编号段用独立身份而非冒充 itemId，仍允许终态补发真正的编号。
const recordStreamEvent = (stream: StreamRecord, payload: StreamEnvelope) => {
  // 重订阅只补最新等待阶段。把瞬时事件写入回放队列会挤掉正文，还会在恢复后重放过期的重连按钮。
  if (payload.event === 'codex_wait') return payload
  if (payload.event === 'delta') {
    const data = payload.data as StreamEventMap['delta']
    const key = data.itemId?.trim()
    let cursor: TextPosition
    if (key) {
      cursor = getTextPosition(stream, key, 'delta')
    } else {
      cursor = stream.anonymousText ??= { segmentId: crypto.randomUUID(), length: 0, leading: 0 }
    }
    if (cursor.segmentId) data.segmentId = cursor.segmentId
    const { length: replayOffset, leading } = cursor
    if (leading === replayOffset) cursor.leading += data.content.length - data.content.trimStart().length
    cursor.length += data.content.length
    appendStreamEnvelopeToBacklog(stream.backlog, {
      event: 'delta', data: { ...data, replayOffset, ...(leading ? { replayLeading: leading } : {}) },
    })
    return payload
  }
  if (payload.event === 'log') {
    // 同一条日志重挂时仍用原 ID；两次完全相同的真实输出却是两个事件。
    const data = payload.data as StreamEventMap['log']
    payload = { event: 'log', data: { ...data, messageId: crypto.randomUUID() } }
  }
  if (payload.event === 'activity') stream.anonymousText = undefined
  if (payload.event === 'assistant_message') {
    const message = payload.data as StreamAssistantMessage
    const key = message.itemId.trim()
    const { content } = message
    const position = getTextPosition(stream, key, content ? 'replace' : 'retract')
    position.length = content.length
    position.leading = content.length - content.trimStart().length
    position.retracted = !content
    if (position.segmentId) payload = { event: 'assistant_message', data: { ...message, segmentId: position.segmentId } }
  }
  return appendStreamEnvelopeToBacklog(stream.backlog, payload)
}
export const maxBacklogCommandOutputChars = 16 * 1024
const backlogCommandOutputHeadChars = 8 * 1024
const backlogCommandOutputTailChars = 8 * 1024

const compactBacklogCommandOutput = (output: string) => {
  if (output.length <= maxBacklogCommandOutputChars) {
    return output
  }

  const omittedChars = output.length - backlogCommandOutputHeadChars - backlogCommandOutputTailChars

  return [
    output.slice(0, backlogCommandOutputHeadChars),
    '',
    `[Output truncated in live stream backlog. ${omittedChars} characters omitted.]`,
    '',
    output.slice(-backlogCommandOutputTailChars),
  ].join('\n')
}

export const compactStreamEnvelopeForBacklog = (payload: StreamEnvelope): StreamEnvelope => {
  if (payload.event !== 'activity') {
    return payload
  }

  const activityPayload = payload as StreamActivityEnvelope
  if (activityPayload.data.kind !== 'command') {
    return payload
  }

  const output = compactBacklogCommandOutput(activityPayload.data.output)
  if (output === activityPayload.data.output) {
    return payload
  }

  return {
    event: payload.event,
    data: {
      ...activityPayload.data,
      output,
    },
  }
}

// 每轮的用户需求以 user_message 事件进 backlog 并镜像给手机监工；空 prompt
// （纯图片轮/续跑轮）不广播。App 自己发起的回合（自动 /compact）不是用户说的话，
// 电脑端也把它藏起来了，同样不广播。
export const buildUserMessageEnvelope = (
  prompt: string,
  origin?: ChatRequest['origin'],
): StreamEnvelope | null => {
  if (origin === 'auto-compact' || prompt.trim().length === 0) {
    return null
  }

  return { event: 'user_message', data: { content: prompt } }
}

const getBacklogCoalesceKey = (payload: StreamEnvelope) => {
  if (payload.event === 'activity') {
    const activityPayload = payload as StreamActivityEnvelope
    return `${payload.event}:${activityPayload.data.itemId}`
  }

  if (payload.event === 'assistant_message') {
    const assistantPayload = payload as StreamAssistantMessageEnvelope
    return `${payload.event}:${assistantPayload.data.itemId}`
  }

  // 一个长回合会报几百次占用（docs/specs/context-usage-auto-compact）；逐条留着会把
  // backlog 挤满、把真正的消息挤出去。全流只留一条，见 mergeBacklogEntry。
  if (payload.event === 'context_usage') {
    return payload.event
  }

  return null
}

// 同一个合并键的旧条目怎么被新条目取代。activity / assistant_message 是整条快照，直接换；
// context_usage 是增量（后来的事件可能只带 used、不带 size），要折叠才不丢信息。
const mergeBacklogEntry = (existing: StreamEnvelope, incoming: StreamEnvelope): StreamEnvelope => {
  if (existing.event === 'context_usage' && incoming.event === 'context_usage') {
    return {
      event: 'context_usage',
      data: mergeContextUsageEvents(
        existing.data as StreamContextUsageEvent,
        incoming.data as StreamContextUsageEvent,
      ),
    }
  }

  return incoming
}

// 2026-12-17：首条在第 2,000 项后改成完整答案，下一片就挤掉了它。
// 回放按首次出现排序，淘汰按最后更新排序；把更新移到队尾会打乱正文和工具。
// 仅首次原位合并后维护第二份引用顺序，随队列释放，不复制正文或增加回放容量。
const backlogState = new WeakMap<StreamEnvelope[], { recent?: StreamEnvelope[]; sessionId?: string }>()

export const appendStreamEnvelopeToBacklog = (
  backlog: StreamEnvelope[],
  payload: StreamEnvelope,
  maxSize = maxBacklogSize,
) => {
  const compactedPayload = compactStreamEnvelopeForBacklog(payload)
  const coalesceKey = getBacklogCoalesceKey(compactedPayload)
  let state = backlogState.get(backlog)
  if (!state || !backlog.length || (state.recent && state.recent.length !== backlog.length)) {
    state = {}
    backlogState.set(backlog, state)
  }
  let recent = state.recent
  let retainedUsageTotals: StreamEnvelope | undefined

  if (compactedPayload.event === 'session') {
    // session 本身可能比最后一次占用更新早 2,000 项。只保留归属，不跨会话继承窗口大小。
    const previous = state.sessionId ??
      (backlog.findLast(entry => entry.event === 'session')?.data as StreamEventMap['session'] | undefined)?.sessionId
    state.sessionId = (compactedPayload.data as StreamEventMap['session']).sessionId
    if (previous !== undefined && previous !== state.sessionId) {
      const usageIndex = backlog.findLastIndex((entry) => entry.event === 'context_usage')
      if (usageIndex >= 0) {
        // D3: in-stream native reconnection can change the session. The readings belong to the old one;
        // cumulative costs still belong to the whole stream and must survive the switch and replay.
        const { retryCount, cacheRewriteCount, cacheRewriteTokens } = backlog[usageIndex]!.data as StreamContextUsageEvent
        if (recent) recent.splice(recent.indexOf(backlog[usageIndex]!), 1)
        backlog.splice(usageIndex, 1)
        if (retryCount !== undefined || cacheRewriteCount !== undefined || cacheRewriteTokens !== undefined) {
          retainedUsageTotals = { event: 'context_usage', data: { retryCount, cacheRewriteCount, cacheRewriteTokens } }
        }
      }
    }
  }

  if (coalesceKey) {
    // 同条消息在两份终态之间仍可能补字。若把新终态挪回旧位置，重挂会
    // 把 A、补 2、终态 A2 放成 A2、补 2，甚至会在撤回之后重新显示残片。
    const assistantId = compactedPayload.event === 'assistant_message'
      ? (compactedPayload.data as StreamAssistantMessage).itemId
      : undefined
    const existingIndex = backlog.findLastIndex(entry =>
      getBacklogCoalesceKey(entry) === coalesceKey ||
      (assistantId !== undefined && entry.event === 'delta' && (entry.data as StreamEventMap['delta']).itemId === assistantId),
    )

    const previous = backlog[existingIndex]
    // 撤回是真正的删除；之后复用同一编号时，气泡应重新排在末尾。
    const crossesRetraction = previous?.event === 'assistant_message' &&
      Boolean((previous.data as StreamAssistantMessage).content) !== Boolean((compactedPayload.data as StreamAssistantMessage).content)
    if (previous && previous.event !== 'delta' && !crossesRetraction) {
      // 返回的是**这一条**事件（发给在线订阅者），backlog 里留的是折叠后的那条（给重放用）。
      if (!recent) {
        recent = backlog.slice()
        state.recent = recent
      }
      const merged = mergeBacklogEntry(previous, compactedPayload)
      recent.splice(recent.indexOf(previous), 1)
      recent.push(merged)
      backlog[existingIndex] = merged
      return compactedPayload
    }
  }

  backlog.push(compactedPayload)
  recent?.push(compactedPayload)
  if (retainedUsageTotals) {
    backlog.push(retainedUsageTotals)
    recent?.push(retainedUsageTotals)
  }
  while (backlog.length && backlog.length > maxSize) {
    const index = recent ? backlog.indexOf(recent.shift()!) : 0
    backlog.splice(index, 1)
  }

  return compactedPayload
}

const normalizeSessionId = (sessionId?: string | null) => {
  const trimmed = sessionId?.trim()
  return trimmed && trimmed.length > 0 ? trimmed : undefined
}

const formatProviderStartError = (language: ChatRequest['language'], error: unknown) => {
  const message = error instanceof Error ? error.message : String(error)
  return language === 'en'
    ? `Provider failed to start: ${message}`
    : `Provider 启动失败：${message}`
}

export const buildStreamErrorPayload = (
  message: string,
  hint?: StreamErrorHint,
  recovery?: Pick<StreamErrorEvent, 'recoverable' | 'recoveryMode' | 'transientOnly'>,
  latestSessionId?: string | null,
  language?: ChatRequest['language'],
): StreamErrorEvent => {
  // 续传分类在各 provider 的 sink 里已经按原文做完了，这里封顶只影响展示和落盘（Known Pitfall #536）。
  const payload: StreamErrorEvent = { message: compactStreamErrorMessage(message, language) }

  if (hint) {
    payload.hint = hint
  }

  if (recovery?.recoverable !== undefined) {
    payload.recoverable = recovery.recoverable
  }
  if (recovery?.recoveryMode !== undefined) {
    payload.recoveryMode = recovery.recoveryMode
  }
  if (recovery?.transientOnly !== undefined) {
    payload.transientOnly = recovery.transientOnly
  }

  const normalizedSessionId = normalizeSessionId(latestSessionId)
  if (
    normalizedSessionId &&
    payload.recoverable === true &&
    (payload.recoveryMode === 'resume-session' || payload.recoveryMode === 'replay-history')
  ) {
    payload.sessionId = normalizedSessionId
  }

  return payload
}

const writeEvent = <T extends StreamName>(
  response: Response,
  event: T,
  data: StreamEventMap[T],
) => {
  response.write(`event: ${event}\n`)
  response.write(`data: ${JSON.stringify(data)}\n\n`)
}

export class ChatManager {
  private readonly streams = new Map<string, StreamRecord>()
  private readonly tapRegistry = createChatStreamTapRegistry()
  private readonly claudePool: ClaudeSessionPool | null
  private readonly onUnsolicitedStream?: (notification: UnsolicitedStreamNotification) => void
  private readonly providerLauncher: typeof launchProviderRun
  private readonly workspaceSnapshotter: typeof captureWorkspaceSnapshot
  private readonly workspaceDiffer: typeof diffWorkspaceSnapshot
  private readonly workspaceDiffTimeoutMs: number
  private readonly workspaceSnapshotTimeoutMs: number
  private closed = false

  constructor(options?: {
    // Keepalive is host-opt-in: the Electron desktop backend enables it so
    // background tasks survive between turns; the plain web server keeps the
    // single-shot behavior (it has no push channel for unsolicited streams).
    enableClaudeKeepalive?: boolean
    onUnsolicitedStream?: (notification: UnsolicitedStreamNotification) => void
    providerLauncher?: typeof launchProviderRun
    workspaceSnapshotter?: typeof captureWorkspaceSnapshot
    workspaceDiffer?: typeof diffWorkspaceSnapshot
    // Injectable so a test can prove the give-up path without waiting out the
    // real bound.
    workspaceDiffTimeoutMs?: number
    workspaceSnapshotTimeoutMs?: number
  }) {
    this.onUnsolicitedStream = options?.onUnsolicitedStream
    this.providerLauncher = options?.providerLauncher ?? launchProviderRun
    this.workspaceSnapshotter = options?.workspaceSnapshotter ?? captureWorkspaceSnapshot
    this.workspaceDiffer = options?.workspaceDiffer ?? diffWorkspaceSnapshot
    this.workspaceDiffTimeoutMs = options?.workspaceDiffTimeoutMs ?? workspaceDiffHardTimeoutMs
    this.workspaceSnapshotTimeoutMs =
      options?.workspaceSnapshotTimeoutMs ?? workspaceSnapshotHardTimeoutMs
    this.claudePool = options?.enableClaudeKeepalive
      ? new ClaudeSessionPool({
          onProcessAcquired: (entry) => {
            const runtimeId = `agent-runtime:${crypto.randomUUID()}`
            entry.meta.externalAgentTracking = true
            const runtime = createClaudeAgentRuntime({
              language: entry.meta.language === 'en' ? 'en' : 'zh-CN',
              readCompletionBoundary: () => typeof entry.meta.completionBoundaryPath === 'string'
                ? readClaudeCompletionBoundary(entry.meta.completionBoundaryPath) : 'unknown',
              publish: registerClaudeAgentPanel(entry.child, (agentStatus) => {
                if (!this.claudePool?.isCurrentChild(entry.key, entry.child)) return
                this.onUnsolicitedStream?.({ cardId: entry.key, streamId: runtimeId,
                  sessionId: this.claudePool.getSessionId(entry.key), agentStatus })
              }),
            })
            this.claudePool?.observeProcess(entry.key, entry.child, runtime)
          },
          shouldWakeOnLine: isClaudeTurnStartLine,
          shouldIgnoreIdleLine: isClaudeSidechainLine,
          onUnsolicited: (entry, attach) => {
            void this.handleUnsolicitedClaudeTurn(entry, attach).catch(() => {
              // If the unsolicited stream could not be set up, the pool's idle
              // timer recycles the process; nothing else to clean up here.
            })
          },
          onIdleClose: (entry) => {
            void this.handleIdleClaudeBackgroundClose(entry)
          },
        })
      : null
  }

  async releaseAccount(id: string, home: string) {
    if ([...this.streams.values()].some(stream => !stream.terminal && stream.accountIds?.has(id))) return false
    return this.claudePool?.releaseAccount(home) ?? true
  }

  createStream(request: ChatRequest) {
    const id = request.streamId ?? crypto.randomUUID()
    if (this.streams.has(id)) {
      throw new Error('Stream already exists.')
    }

    const record: StreamRecord = {
      id,
      cardId: request.cardId,
      ...(request.origin ? { requestOrigin: request.origin } : {}),
      backlog: [],
      listeners: new Set(),
      subscribers: new Set(),
      startedAt: Date.now(),
      latestSessionId: normalizeSessionId(request.sessionId),
      terminal: false,
      stopRequested: false,
    }

    this.streams.set(id, record)

    // 空发送 + 续会话 = provider 层补一句「Please continue.」，模型会把它当成用户批准。
    // 记下是哪个入口发的，事后才能分清是续传、鞭策、看板、监工还是用户自己按的（见 schema.ts sendSource）。
    if (!request.prompt.trim() && request.attachments.length === 0 && request.sessionId) {
      void writeServerLog('INFO', '[chat-empty-continue]', {
        streamId: id,
        cardId: request.cardId,
        provider: request.provider,
        sessionId: request.sessionId,
        source: request.sendSource ?? 'unknown',
      })
    }

    // 用户需求先于一切 assistant 输出进 backlog：手机监工（含 late-joiner
    // 重放）才能看到"需求在前、回答在后"的正确时间线。
    const userEnvelope = buildUserMessageEnvelope(request.prompt, request.origin)
    if (userEnvelope) {
      this.emit(record, 'user_message', userEnvelope.data as StreamEventMap['user_message'])
    }

    this.startProviderDirectly(record, request)

    return id
  }

  attach(streamId: string, request: Request, response: Response) {
    const stream = this.streams.get(streamId)

    if (!stream) {
      response.status(404).json({ message: '未找到对应流。' })
      return
    }

    if (stream.cleanupTimer) {
      clearTimeout(stream.cleanupTimer)
      stream.cleanupTimer = undefined
    }

    response.setHeader('Content-Type', 'text/event-stream')
    response.setHeader('Cache-Control', 'no-cache, no-transform')
    response.setHeader('Connection', 'keep-alive')
    response.flushHeaders()

    stream.listeners.add(response)
    response.write('retry: 1500\n\n')

    for (const item of stream.backlog) {
      writeEvent(response, item.event, item.data)
    }
    if (stream.codexWait) writeEvent(response, 'codex_wait', stream.codexWait)

    if (stream.terminal) {
      response.end()
      stream.listeners.delete(response)
      this.scheduleCleanupIfIdle(stream)
      return
    }

    request.on('close', () => {
      stream.listeners.delete(response)
      this.scheduleCleanupIfIdle(stream)
    })
  }

  // A renderer can disappear between the last delta and done. A retained
  // terminal backlog is still subscribable and must not trigger a new turn.
  canReattach(cardId: string, streamId: string) {
    return this.streams.get(streamId)?.cardId === cardId
  }

  subscribe(streamId: string, subscriber: StreamSubscriber) {
    const stream = this.streams.get(streamId)

    if (!stream) {
      return null
    }

    if (stream.cleanupTimer) {
      clearTimeout(stream.cleanupTimer)
      stream.cleanupTimer = undefined
    }

    stream.subscribers.add(subscriber)

    for (const item of stream.backlog) {
      subscriber(item)
    }
    if (stream.codexWait) subscriber({ event: 'codex_wait', data: stream.codexWait })

    if (stream.terminal) {
      stream.subscribers.delete(subscriber)
      this.scheduleCleanupIfIdle(stream)
      return () => undefined
    }

    return () => {
      stream.subscribers.delete(subscriber)
      this.scheduleCleanupIfIdle(stream)
    }
  }

  // Global read-only mirror of every stream: the remote monitor observes all
  // sessions at once here, while per-card renderer consumers keep using
  // subscribe(streamId, ...).
  tapAll(listener: (event: ChatStreamTapEvent) => void) {
    return this.tapRegistry.tap(listener)
  }

  listActiveStreams(): ActiveStreamView[] {
    return buildActiveStreamViews(this.streams.values())
  }

  // 回合中插话：把用户新消息直接写进正在跑的回合，不打断（子代理因此不会被 CLI 杀掉）。
  // 返回 false 时调用方必须退回原有的排队路径，消息不能丢。
  async injectMessage(streamId: string, message: { prompt: string; attachments: ImageAttachment[]; liveEffort?: string }) {
    const stream = this.streams.get(streamId)
    if (!stream || stream.terminal || stream.stopRequested) {
      return { injected: false }
    }
    // 症状：2026-11-29 用户——「发消息还是会把会话的子 agent 全停掉，子 agent 列表 UI 直接没了」。
    // 根因：后台任务完成通知唤醒的自发轮次没有 managed child，这里过去见 stopHook 就回 false，
    //   渲染端退回「排队 + 软打断」，CLI 的 interrupt 杀光在跑的子代理（现场卡 916f71c1，
    //   09:38:11 通知唤醒、09:39:43 发消息即 [Request interrupted by user]，同类 3 例/2 天）。
    // 为什么不能换写法：派了后台子代理的会话，之后几乎每一轮都是这种通知唤醒的轮次，
    //   恰好是最需要「不打断」的场景；自发轮次只能靠池里的轮次序号定位，所以走 injectHook。
    let injected = false
    if (stream.stopHook && (message.liveEffort !== undefined || message.attachments.some(a => a.mimeType === 'audio/wav' || a.id.endsWith('.wav')))) return { injected: false }
    if (stream.stopHook) {
      try {
        injected = (await stream.injectHook?.(message)) === true
      } catch {
        injected = false
      }
    } else {
      injected = await tryInjectProviderTurnMessage(stream.child, message)
    }
    void writeServerLog('INFO', '[chat-inject]', {
      streamId,
      cardId: stream.cardId,
      injected,
      ageMs: Date.now() - stream.startedAt,
      attachments: message.attachments.length,
    })
    return { injected }
  }

  // `settlingWithinMs` 是给渲染进程的时序契约：> 0 表示终态被刻意推迟，最长这么久。
  // 渲染端的本地兜底必须据此放宽，否则会提前关闭订阅，丢掉收尾改动卡。
  stop(streamId: string, origin?: string): ChatStreamStopResult {
    const stream = this.streams.get(streamId)

    if (!stream || stream.terminal) {
      logChatStop({
        streamId,
        cardId: stream?.cardId,
        origin,
        outcome: stream ? 'already-terminal' : 'unknown-stream',
        ageMs: stream ? Date.now() - stream.startedAt : undefined,
      })
      return { stopped: false, settlingWithinMs: 0 }
    }

    // 症状：软中断成功后追问仍冷启动（seeded），常驻进程与上下文被丢。
    // 根因：收尾 diff 挂起的窗口里（最长 12s）流仍是非终态，重复 stop（渲染兜底 / 手机监工 /
    //   连点）会把「软中断 → 硬杀」整套再跑一遍；此时 managed handle 的控制通道早已随
    //   onSettled 撤掉，softInterrupted 被覆写成 false，终态 done 变成 interrupted:false，
    //   渲染端按硬杀年代的 #118 清掉 sessionId。
    // 为什么不能只在渲染端去重：stop 桥（HTTP / IPC）是纯透传，服务端必须自己幂等——
    //   第一次 stop 决定这一轮怎么停，后面的只回报结果，不再碰进程。
    // 点击后到 IPC 送达前，CLI 可能已有新进展。只有仍在等待的同一条流才能被这次重连打断。
    if (origin === 'codex-wait-retry' && stream.codexWait?.stage !== 'retry') {
      return { stopped: false, settlingWithinMs: 0 }
    }
    this.clearCodexWait(stream)
    const repeat = stream.stopRequested
    stream.stopRequested = true
    if (!repeat) {
      // 症状：软中断后追问仍冷启动。2026-09-11 审计：done 早于停止响应，renderer 先清会话。
      // 结果必须随终态信封发送（含延迟 diff / 自发 turn），不能只塞 HTTP 响应，见 #369。
      // 控制通道只保住主会话，不保住被 CLI 主动中断的子代理；写入失败仍硬杀兜底。
      stream.softInterrupted = tryInterruptProviderTurn(stream.child)
      if (!stream.softInterrupted) {
        if (stream.stopHook) {
          stream.softInterrupted = stream.stopHook()
        } else {
          stream.child?.kill()
        }
      }
    }

    // 每次 stop 留一行：事后要回答「是谁、在这条流跑了多久时停的它」。渲染端的 run-stopped
    // 原因缺省就是 'manual'，光看它分不清「用户真点了」和「某条代码路径替用户停的」。
    logChatStop({
      streamId,
      cardId: stream.cardId,
      origin,
      outcome: 'stopping',
      ageMs: Date.now() - stream.startedAt,
      kind: stream.stopHook ? 'unsolicited' : stream.child ? 'run' : 'launching',
      repeat,
      softInterrupted: stream.softInterrupted === true,
      diffInFlight: stream.workspaceDiffInFlight === true,
    })

    // 症状：turn 已 onDone、收尾 workspace diff 还挂在 await 上时用户点停止，
    // done 先落地、edits 改动卡后到；renderer onDone 已 close 掉 EventSource，
    // 改动卡和文件清单整个丢失，backlog 里还留下 activity-after-done 的错序，
    // 任何重放路径（SSE 重 attach / subscribe / 手机监工 tapAll）都会看到。
    // 被否决：await 之后直接丢弃 edits——文件确实被改了，丢了用户就无从得知。
    // 这里让停止把终态 done 交给那次 in-flight settle 顺序发出；kill 仍是同步
    // 立即的，只有终态信封被推迟。终态一定会来：那次 settle 自己带硬超时
    // （workspaceDiffHardTimeoutMs），所以这里不需要、也不该再挂第二个竞速定时器。
    if (stream.workspaceDiffInFlight) {
      return { stopped: true, interrupted: stream.softInterrupted, settlingWithinMs: workspaceDiffHardTimeoutMs }
    }

    // 症状（2026-12-09 审计 P2-1）：Gemini 回合被停止时，最后一条 CLI 已写入的 tokens 补读不出，
    //   卡片回到空闲后占用圈仍是空/上一轮值。根因：provider 的 onDone/onError 补读都被
    //   stopRequested 挡掉，这次又同步落终态。
    // 做法：终态前等一次 provider 的补读钩子（仅在本轮确有输出时返回 promise，无输出停止不受影响），
    //   超时即放弃（读不到最多这一轮没有占用圈），与 finalizeWithWorkspaceEdits 的 pendingUsage 同口径。
    const flushContextUsage = (
      stream.child as (ChildProcess & { flushContextUsage?: () => Promise<void> | undefined }) | undefined
    )?.flushContextUsage?.()
    if (flushContextUsage) {
      void Promise.race([
        flushContextUsage.catch(() => undefined),
        new Promise<void>((resolve) => setTimeout(resolve, pendingUsageWaitMs).unref?.()),
      ]).finally(() => {
        this.finalize(stream, 'done', { stopped: true, interrupted: stream.softInterrupted })
      })
      return { stopped: true, interrupted: stream.softInterrupted, settlingWithinMs: pendingUsageWaitMs }
    }

    this.finalize(stream, 'done', { stopped: true, interrupted: stream.softInterrupted })
    return { stopped: true, interrupted: stream.softInterrupted, settlingWithinMs: 0 }
  }

  closeAll() {
    this.closed = true
    this.claudePool?.closeAll()
    for (const stream of this.streams.values()) {
      if (stream.cleanupTimer) {
        clearTimeout(stream.cleanupTimer)
        stream.cleanupTimer = undefined
      }
      stream.child?.kill()
      stream.listeners.forEach((response) => response.end())
      stream.listeners.clear()
      stream.subscribers.clear()
    }
    this.streams.clear()
  }

  // An idle pooled Claude process produced output on its own: a background
  // task finished and the CLI re-invoked the agent. Wrap the new turn in a
  // fresh stream and tell the host so the renderer can attach the card to it.
  private async handleUnsolicitedClaudeTurn(
    entry: ClaudeSessionPoolEntryView,
    attach: (attachment: ClaudeTurnAttachment) => number,
  ) {
    const streamId = crypto.randomUUID()
    // 这一轮在池里的轮次序号，attach 时才拿得到（之前是 null）。stopHook 只认它。
    let turnSerial: number | null = null
    const record: StreamRecord = {
      id: streamId,
      cardId: entry.key,
      backlog: [],
      listeners: new Set(),
      subscribers: new Set(),
      startedAt: Date.now(),
      // 症状：点「继续」后 0.5~4.6 秒又被停下，得再点一次（16 天 48 例，每例都紧跟上一轮被停止）。
      // 根因：这个钩子过去是进程作用域（key + child），不认轮次。后台任务唤醒的这一轮早已收尾、
      //   流还挂在收尾 diff 上（最长 12s）时，用户在同一张卡上发的下一轮已经复用了同一个常驻进程：
      //   迟到的 stop 于是把 interrupt 写进下一轮，或者在进程空闲时 releaseEntry 把健康进程整个
      //   杀掉（还顺手 invalidatePendingAcquire，掐掉别人正在进行的 acquire）。
      // 为什么不能换写法：这条流此刻确实还没终态（在等 diff），判 stream 终态挡不住；
      //   唯一稳的锚点是池里的轮次序号：attach 时取到，之后中断/硬杀只对这一轮生效。
      stopHook: () => {
        const pool = this.claudePool
        if (!pool) {
          return false
        }
        // 还没 attach：进程上只有这一轮在等宿主接管（pendingUnsolicited 会挡住任何复用），
        // 按 child 硬杀不会误伤别的轮次。这是原有行为，窗口只有 workspace 基线那一小段。
        if (turnSerial === null) {
          pool.releaseEntry(entry.key, entry.child)
          return false
        }
        // 这一轮已经结束（序号被下一轮顶掉，或进程已回到 idle）：没有东西可停。什么都不碰，
        // 进程与会话原样保留，所以回报 true，渲染端不必为此清 sessionId 走 seeded 冷启动。
        if (
          pool.getTurnSerial(entry.key, entry.child) !== turnSerial ||
          !pool.isTurnActive(entry.key)
        ) {
          void writeServerLog('WARN', '[chat-stop] stale unsolicited stop ignored', {
            streamId,
            cardId: entry.key,
            turnSerial,
            currentTurnSerial: pool.getTurnSerial(entry.key, entry.child),
            turnActive: pool.isTurnActive(entry.key),
          })
          return true
        }
        if (pool.interruptTurn(entry.key, entry.child, turnSerial)) {
          return true
        }
        // 这一轮还在跑、控制通道却写不进去：软中断的前提不成立，才退回硬杀兜底。
        pool.releaseEntry(entry.key, entry.child)
        return false
      },
      // 回合中插话（不打断）。还没 attach（序号未知）或这一轮已被顶掉 / 回到 idle 时如实回 false：
      // 空闲进程收到 user 帧会被 CLI 当成新回合跑，渲染端不在听（见 ClaudeSessionPool.injectUserMessage）。
      injectHook: async (message) => {
        const pool = this.claudePool
        if (!pool || turnSerial === null) {
          return false
        }
        const frame = await buildClaudeMidTurnUserFrame(message)
        if (!frame || record.terminal || record.stopRequested) {
          return false
        }
        return pool.injectUserMessage(entry.key, frame, entry.child, turnSerial)
      },
      latestSessionId: normalizeSessionId(entry.sessionId),
      terminal: false,
      stopRequested: false,
    }
    this.streams.set(streamId, record)

    const workspacePath =
      typeof entry.meta.workspacePath === 'string' ? entry.meta.workspacePath : ''

    let workspaceSnapshot = null
    try {
      workspaceSnapshot = workspacePath ? await this.workspaceSnapshotter(workspacePath) : null
    } catch {
      workspaceSnapshot = null
    }

    const touchedPaths = new Set<string>()

    const attachment = createClaudeUnsolicitedTurnAttachment({
      entry,
      // 自发轮次的插话同样可能跨 result 边界（pitfall #525）：只认这一轮自己的插话标记。
      hasUnconsumedInjectedMessage: () => turnSerial !== null &&
        (this.claudePool?.hasUnconsumedInject(entry.key, entry.child, turnSerial) ?? false),
      sink: {
        onSession: (sessionId) => {
          record.latestSessionId = normalizeSessionId(sessionId) ?? record.latestSessionId
          this.emit(record, 'session', { sessionId })
        },
        onDelta: (content, itemId) => this.emit(record, 'delta', {
          content,
          ...(itemId ? { itemId } : {}),
        }),
        onLog: (message) => this.emit(record, 'log', { message }),
        onAssistantMessage: (message) => this.emit(record, 'assistant_message', message),
        onActivity: (activity) => {
          if (activity.kind === 'edits' && 'files' in activity) {
            for (const file of activity.files) {
              touchedPaths.add(file.path)
            }
          }
          this.emit(record, 'activity', activity)
        },
        onContextUsage: (event) => this.emit(record, 'context_usage', event),
        onStats: (event) => this.emit(record, 'stats', event),
        onDone: (payload, pendingUsage) => {
          if (!record.stopRequested) {
            void this.finalizeWithWorkspaceEdits(
              record,
              workspacePath,
              workspaceSnapshot,
              touchedPaths,
              'done',
              payload ?? {},
              pendingUsage,
            )
          }
        },
        onError: (message, hint, recovery) => {
          if (record.stopRequested) {
            return
          }

          this.claudePool?.updateMeta(
            entry.key,
            { backgroundWorkPending: false },
            entry.child,
          )

          void this.finalizeWithWorkspaceEdits(
            record,
            workspacePath,
            workspaceSnapshot,
            touchedPaths,
            'error',
            buildStreamErrorPayload(message, hint, recovery, record.latestSessionId),
          )
        },
      },
      killChild: () => this.claudePool?.releaseEntry(entry.key, entry.child),
      onSettled: () => this.claudePool?.endTurn(entry.key, entry.child),
      onCompletionBoundary: (boundary) => this.claudePool?.updateMeta(
        entry.key,
        { backgroundWorkPending: boundary === 'background-pending' },
        entry.child,
      ),
    })

    turnSerial = attach(attachment)
    this.onUnsolicitedStream?.({ cardId: entry.key, streamId })
  }

  private async handleIdleClaudeBackgroundClose(entry: ClaudeSessionPoolEntryView) {
    const knownCardStreamIds = new Set(
      [...this.streams.values()]
        .filter((stream) => stream.cardId === entry.key)
        .map((stream) => stream.id),
    )
    const blockingStreamIds = [...this.streams.values()]
      .filter((stream) => stream.cardId === entry.key && !stream.terminal)
      .map((stream) => stream.id)
    const deadline = Date.now() + 30_000

    while (
      !this.closed &&
      Date.now() < deadline &&
      blockingStreamIds.some((streamId) => this.streams.get(streamId)?.terminal === false)
    ) {
      await new Promise((resolve) => setTimeout(resolve, 25))
    }

    // Let the preceding pending-done envelope reach the renderer before the
    // separate terminal-loss notification. A genuinely new stream on the same
    // card means the user already superseded this dead background chain.
    await new Promise((resolve) => setTimeout(resolve, 100))
    if (
      this.closed ||
      [...this.streams.values()].some(
        (stream) => stream.cardId === entry.key && !knownCardStreamIds.has(stream.id),
      )
    ) {
      return
    }

    const language = entry.meta.language === 'en' ? 'en' : 'zh-CN'
    const streamId = crypto.randomUUID()
    const record: StreamRecord = {
      id: streamId,
      cardId: entry.key,
      backlog: [],
      listeners: new Set(),
      subscribers: new Set(),
      startedAt: Date.now(),
      latestSessionId: normalizeSessionId(entry.sessionId),
      terminal: false,
      stopRequested: false,
    }
    this.streams.set(streamId, record)

    // 症状：Claude 已进入后台等待后若空闲进程崩溃/超时回收，卡片会永久显示“仍在工作”。
    // 根因：此时没有活动 transport stream，旧 close 路径没有任何事件可送回 renderer。
    // 被否决：只靠重启清状态会无限误报；用一次终端 error stream 收尾，见 native completion SPEC。
    this.finalize(record, 'error', {
      message: language === 'en'
        ? 'The Claude background session ended unexpectedly, so its pending background work cannot continue.'
        : 'Claude 后台会话已意外结束，等待中的后台工作无法继续。',
      recoverable: false,
    })
    this.onUnsolicitedStream?.({ cardId: entry.key, streamId })
  }

  private startProviderDirectly(stream: StreamRecord, request: ChatRequest) {
    void this.startProvider(stream, request).catch((error) => {
      if (stream.stopRequested || stream.terminal) {
        return
      }
      this.finalize(stream, 'error', {
        message: formatProviderStartError(request.language, error),
      })
    })
  }

  private async startProvider(stream: StreamRecord, request: ChatRequest) {
    const skipWorkspaceDiff = request.readOnly === true && request.disableSubagents === true
    let workspaceSnapshot = null

    if (!skipWorkspaceDiff) {
      try {
        // 这条跑在**每次发消息之前**。超时必须是安静降级（没有基线 = 这轮少一张兜底
        // 改动卡），绝不能让一个慢 git status 把发送整个卡住。
        workspaceSnapshot = await this.workspaceSnapshotter(request.workspacePath, {
          timeoutMs: this.workspaceSnapshotTimeoutMs,
        })
      } catch {
        workspaceSnapshot = null
      }
    }

    // 症状：发出消息后在快照阶段点停止，已取消的 prompt 仍被写进常驻 Claude 进程的原生转录，
    //   随后整个常驻进程连同它的后台任务 / 闹钟被硬杀。
    // 根因（2026-11-20 审查）：这段 await 里 stream.child 还是空的，stop() 只能直接收尾；
    //   launcher 却照常 acquire + 写入消息，返回后才在下面被 kill()。
    // 为什么不能只靠下面那次检查：它在 launcher 返回之后，消息那时已经发给 CLI 了。
    if (stream.stopRequested || stream.terminal) {
      return
    }

    const touchedPaths = new Set<string>()

    const child = await this.providerLauncher(request, {
      onAccount: id => {
        stream.accountIds ??= new Set()
        stream.accountIds.add(id)
      },
      onSession: (sessionId) => {
        stream.latestSessionId = normalizeSessionId(sessionId) ?? stream.latestSessionId
        this.emit(stream, 'session', { sessionId })
      },
      onDelta: (content, itemId) => this.emit(stream, 'delta', {
        content,
        ...(itemId ? { itemId } : {}),
      }),
      onLog: (message) => this.emit(stream, 'log', { message }),
      onAssistantMessage: (message) => this.emit(stream, 'assistant_message', message),
      onActivity: (activity) => {
        if (activity.kind === 'edits' && 'files' in activity) {
          for (const file of activity.files) {
            touchedPaths.add(file.path)
          }
        }
        this.emit(stream, 'activity', activity)
      },
      onContextUsage: (event) => this.emit(stream, 'context_usage', event),
      onCodexWait: (event) => {
        if (request.provider !== 'codex' || stream.terminal || stream.stopRequested || stream.workspaceDiffInFlight) return
        stream.codexWait = event.stage === 'clear' ? undefined : event
        this.emit(stream, 'codex_wait', event)
      },
      onStats: (event) => this.emit(stream, 'stats', event),
      onDone: (payload, pendingUsage) => {
        this.clearCodexWait(stream)
        if (!stream.stopRequested) {
          void this.finalizeWithWorkspaceEdits(
            stream,
            request.workspacePath,
            workspaceSnapshot,
            touchedPaths,
            'done',
            payload ?? {},
            pendingUsage,
            skipWorkspaceDiff,
          )
        }
      },
      onError: (message, hint, recovery, pendingUsage) => {
        this.clearCodexWait(stream)
        if (stream.stopRequested) {
          return
        }

        void this.finalizeWithWorkspaceEdits(
          stream,
          request.workspacePath,
          workspaceSnapshot,
          touchedPaths,
          'error',
          buildStreamErrorPayload(
            message,
            hint,
            recovery,
            stream.latestSessionId ?? request.sessionId,
            request.language,
          ),
          pendingUsage,
          skipWorkspaceDiff,
        )
      },
    }, { claudeSessionPool: this.claudePool })

    if (!child) {
      return
    }

    if (stream.stopRequested || stream.terminal) {
      child.kill()
      return
    }

    stream.child = child
  }

  private clearCodexWait(stream: StreamRecord) {
    if (!stream.codexWait) return
    stream.codexWait = undefined
    this.emit(stream, 'codex_wait', { stage: 'clear' })
  }

  private emit<T extends StreamName>(
    stream: StreamRecord,
    event: T,
    data: StreamEventMap[T],
    options?: { terminalEnvelope?: boolean },
  ) {
    // done/error 之后不再放行任何事件。迟到者主要有两类：收尾 workspace diff，
    // 以及被 kill 的子进程最后一段 stdout flush 出来的 delta/activity。renderer
    // 在 onDone 里已经 removeEventListener + close，这些事件谁也收不到，却会在
    // backlog 里留下 activity-after-done 的错序，污染所有重放路径。
    // finalize 先置 terminal 再 emit，所以它自己那一次必须显式放行。
    if (stream.terminal && !options?.terminalEnvelope) {
      return
    }

    const payload = recordStreamEvent(stream, { event, data } as StreamEnvelope)

    for (const listener of stream.listeners) {
      writeEvent(listener, payload.event, payload.data)
    }

    for (const subscriber of stream.subscribers) {
      subscriber(payload)
    }

    this.tapRegistry.broadcast({
      streamId: stream.id,
      cardId: stream.cardId,
      ...(stream.requestOrigin ? { origin: stream.requestOrigin } : {}),
      envelope: payload,
    })
  }

  private finalize<T extends Extract<StreamName, 'done' | 'error'>>(
    stream: StreamRecord,
    event: T,
    data: StreamEventMap[T],
  ) {
    if (stream.terminal) {
      return
    }

    this.clearCodexWait(stream)
    stream.terminal = true
    this.emit(stream, event, data, { terminalEnvelope: true })

    for (const listener of stream.listeners) {
      listener.end()
    }

    stream.listeners.clear()
    this.scheduleCleanupIfIdle(stream)
  }

  private async finalizeWithWorkspaceEdits<T extends Extract<StreamName, 'done' | 'error'>>(
    stream: StreamRecord,
    workspacePath: string,
    snapshot: Awaited<ReturnType<typeof captureWorkspaceSnapshot>>,
    touchedPaths: Set<string>,
    event: T,
    data: StreamEventMap[T],
    pendingUsage?: Promise<void>,
    skipWorkspaceDiff = false,
  ) {
    if (stream.terminal) {
      return
    }

    stream.workspaceDiffInFlight = true

    // 占用读取跟 diff 一起等，但有自己的上限：读不到最多这一轮没有占用圈，不能拖住 done。
    // 症状（2026-11-30）：占用并行读、不被等，读得比 diff 慢就被终态守卫丢掉，占用圈时有时无。
    const usageSettled = pendingUsage
      ? Promise.race([
          pendingUsage.catch(() => undefined),
          new Promise<void>((resolve) => setTimeout(resolve, pendingUsageWaitMs).unref?.()),
        ]).then(() => undefined)
      : undefined

    try {
      // 硬超时必须套在 diff **自己**身上，而不是让等待方另起一个定时器去竞速它。
      // 前者只有一个决策点（拿到结果 / 放弃），后者会产生"diff 完成了但结果被扔掉"
      // 的中间态——那正是上一版丢 edits 改动卡的根因。
      const diff = skipWorkspaceDiff
        ? null
        : await withHardTimeout(
            (signal) => this.workspaceDiffer(snapshot, workspacePath, touchedPaths, { signal }),
            this.workspaceDiffTimeoutMs,
          )

      // 终态守卫必须在 await **之后**再查一次：函数入口那次检查早已过期。
      // 只看 terminal（不看 stopRequested）是有意的——被 stop 推迟的流此时仍非
      // 终态，正是要让它的 edits 先发出去；只有 done 真的落地了才闭嘴。
      await usageSettled

      if (diff && diff.files.length > 0 && !stream.terminal) {
        this.emit(stream, 'activity', {
          itemId: `workspace_edits:${stream.id}`,
          kind: 'edits',
          status: 'completed',
          files: diff.files,
        })
      }
    } finally {
      stream.workspaceDiffInFlight = false
    }

    // 停止在 diff 途中到达过：接管终态，用 stop 的语义收尾而不是这一轮的 payload。
    // 判据用 stopRequested（stop() 入口就置好的既有字段），不再需要一个专门的
    // 定时器句柄来记"停止来过"——少一个字段、少两处清理点、也少一条竞速。
    if (stream.stopRequested) {
      this.finalize(stream, 'done', { stopped: true, interrupted: stream.softInterrupted })
      return
    }

    this.finalize(stream, event, data)
  }

  private scheduleCleanup(stream: StreamRecord) {
    if (stream.cleanupTimer) {
      clearTimeout(stream.cleanupTimer)
    }

    stream.cleanupTimer = setTimeout(() => {
      this.streams.delete(stream.id)
    }, cleanupDelayMs)
  }

  private scheduleCleanupIfIdle(stream: StreamRecord) {
    if (!stream.terminal) {
      return
    }

    if (stream.listeners.size > 0 || stream.subscribers.size > 0) {
      return
    }

    this.scheduleCleanup(stream)
  }
}

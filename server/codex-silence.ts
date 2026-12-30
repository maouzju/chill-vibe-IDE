import type { CodexWaitEvent } from '../shared/schema.js'

const toolInputDeltas = new Set(['response.custom_tool_call_input.delta', 'response.function_call_arguments.delta'])

// 2026-12-18 实测 16 秒内有 495 个片段。静默时钟逐片重置，界面只收合并后的数字。
const createToolInputProgress = (emit?: (event: CodexWaitEvent) => void) => {
  let fragments = 0
  let first = 0
  let latest = 0
  let lastSent = 0
  let pending: ReturnType<typeof setTimeout> | undefined
  let expiry: ReturnType<typeof setTimeout> | undefined
  const hide = () => {
    if (!expiry) return
    clearTimeout(pending)
    clearTimeout(expiry)
    pending = undefined
    expiry = undefined
    emit?.({ stage: 'clear' })
  }
  const clear = () => {
    hide()
    fragments = 0
  }
  const publish = () => {
    pending = undefined
    lastSent = Date.now()
    emit?.({ stage: 'tool-input', fragments, elapsedSeconds: Math.max(0, Math.floor((latest - first) / 1000)) })
  }
  const receive = (now: number) => {
    if (!emit) return
    latest = now
    if (!fragments) first = now
    fragments++
    clearTimeout(expiry)
    expiry = setTimeout(hide, 5000)
    if (pending) return
    const delay = lastSent + 500 - now
    if (fragments === 1 || delay <= 0) publish()
    else pending = setTimeout(publish, delay)
  }
  return { receive, clear, hide }
}

export const createCodexSilenceTimer = (callbacks: {
  diagnose: (elapsedMs: number) => void
  onWait?: (event: CodexWaitEvent) => void
  completed: () => Promise<boolean>
  settle: (completed: boolean, reconnectTimeout: boolean) => void
}) => {
  let generation = 0
  let timer: ReturnType<typeof setTimeout> | undefined
  let showing = false
  let reconnecting: ((waitMs: number) => void) | undefined
  const toolInput = createToolInputProgress(callbacks.onWait)
  const resetDeadline = () => {
    generation++
    reconnecting = undefined
    clearTimeout(timer)
    if (showing) callbacks.onWait?.({ stage: 'clear' })
    showing = false
  }
  const clear = () => {
    resetDeadline()
    toolInput.clear()
  }
  const restart = (limit: number, executing = false, kind = '') => {
    resetDeadline()
    const current = generation
    const start = Date.now()
    if (toolInputDeltas.has(kind)) toolInput.receive(start)
    else toolInput.clear()
    const schedule = (at: number, action: () => void) => {
      timer = setTimeout(action, Math.max(0, start + at - Date.now()))
    }
    let reconnectTimeout = false
    const expire = async () => {
      reconnecting = undefined
      // 原生完成核验要读磁盘，期间若已有新进展，旧检查不得结束当前流。
      const done = await callbacks.completed().catch(() => false)
      if (current === generation) callbacks.settle(done, reconnectTimeout)
    }
    if (executing) {
      schedule(limit, expire)
      return
    }
    // Codex 0.177.3 在 503 后会先报重连，下一次请求可能挂满普通思考时限。
    // 只缩短第一次断线后的剩余等待。重复通知不能续期，也不能跳过原生完成核验。
    reconnecting = waitMs => {
      reconnecting = undefined
      // 即使原截止时间更早，也要保留断线原因，避免部分回答后的超时误触发会话分叉。
      reconnectTimeout = true
      const remaining = start + limit - Date.now()
      if (remaining <= waitMs) return
      clearTimeout(timer)
      timer = setTimeout(expire, waitMs)
    }
    const scale = Math.min(1, limit / 600_000)
    schedule(90_000 * scale, () => {
      callbacks.diagnose(Date.now() - start)
      schedule(180_000 * scale, () => {
        toolInput.hide()
        showing = true
        callbacks.onWait?.({ stage: 'slow' })
        schedule(300_000 * scale, () => {
          callbacks.onWait?.({ stage: 'retry' })
          schedule(limit, expire)
        })
      })
    })
  }
  return { restart, clear, clearToolInput: toolInput.clear, reconnecting: (waitMs: number) => reconnecting?.(waitMs) }
}

const cliDeltas = new Set([
  'item/reasoning/summaryTextDelta', 'item/reasoning/textDelta', 'item/plan/delta',
  'item/fileChange/outputDelta', 'item/commandExecution/outputDelta',
])

export const isCodexGenerationProgress = (method: string, params: Record<string, unknown>) => {
  if (cliDeltas.has(method)) return typeof params.delta === 'string' && !!params.delta.trim()
  if (method === 'item/mcpToolCall/progress') return typeof params.message === 'string' && !!params.message.trim()
  if (method !== 'item/started' && method !== 'item/completed') return false
  const item = params.item as { type?: string; id?: string } | undefined
  return item?.type === 'reasoning' && !!item.id
}

// 0.179.0 真实回合中 444 个工具参数增量没有一条到达 app-server 客户端。
// 复用代理已解码的 Responses 事件，按线程和回合隔离，只通知事件种类。
const listeners = new Map<string, (kind: string) => void>()
const keyFor = (thread: string, turn: string) => JSON.stringify([thread, turn])
export const observeCodexTurn = (thread: string, turn: string, listener: (kind: string) => void) => {
  const key = keyFor(thread, turn)
  listeners.set(key, listener)
  return () => {
    if (listeners.get(key) === listener) listeners.delete(key)
  }
}

const wireDeltas = new Set([
  ...toolInputDeltas,
  'response.reasoning_summary_text.delta', 'response.reasoning_text.delta',
])
export const readCodexTurnReporter = (metadata: string | string[] | undefined) => {
  if (typeof metadata !== 'string') return
  try {
    const { thread_id, turn_id } = JSON.parse(metadata)
    if (typeof thread_id !== 'string' || typeof turn_id !== 'string') return
    const key = keyFor(thread_id, turn_id)
    return (kind: string, delta: unknown) => {
      if (wireDeltas.has(kind) && typeof delta === 'string' && delta.trim()) listeners.get(key)?.(kind)
    }
  } catch {
    return
  }
}

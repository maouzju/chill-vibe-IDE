import { open, readdir, readFile, stat } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import type { StreamContextUsageEvent } from '../shared/schema.js'

// Gemini 卡的上下文占用（docs/specs/context-usage-auto-compact 的「只用 CLI 自己报的数」）。
//
// 症状：Gemini 卡输入框旁没有上下文占用圈（2026-11-29 用户报）；回合进行中（streaming）
//   与被停止/报错收尾后依然不显示（2026-12-09 实测：正常完成 150 次 0 缺失，停止/报错 30 次全部缺失）。
// 根因：stream-json 的 result.stats.input_tokens 是整轮所有请求的累加（uiTelemetryService），
//   不是当前上下文；CLI 唯一按请求记录 promptTokenCount 的地方是它自己的会话文件
//   ~/.gemini/tmp/<项目目录>/chats/session-<时间>-<会话号前 8 位>.json(l) 里每条 gemini 消息的 tokens。
//   gemini-cli 的 chatRecordingService.recordMessageTokens 会在每一步模型调用完成后同步 appendFileSync
//   写盘，之前只在 onDone 才读一次，导致流式进行中与停止/报错分支拿不到任何占用。
// 窗口：gemini-cli 0.24.5+ core/tokenLimits.js 对所有现行型号都用 DEFAULT_TOKEN_LIMIT = 1_048_576，
//   它的自动压缩阈值也按这个数算，所以这里跟 CLI 用同一个数，而不是另维护一张型号窗口表。
export const GEMINI_CLI_TOKEN_LIMIT = 1_048_576

const JSONL_HEADER_PROBE_BYTES = 4 * 1024
const JSONL_INITIAL_TAIL_BYTES = 64 * 1024

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const readTokenCount = (record: Record<string, unknown>, key: string) => {
  const value = record[key]
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined
}

const extractGeminiMessageTokens = (
  record: Record<string, unknown>,
): StreamContextUsageEvent | undefined => {
  if (record.type !== 'gemini' || !isRecord(record.tokens)) {
    return undefined
  }
  const input = readTokenCount(record.tokens, 'input')
  if (input === undefined || input <= 0) {
    return undefined
  }
  const output = readTokenCount(record.tokens, 'output') ?? 0
  return { used: input + output, size: GEMINI_CLI_TOKEN_LIMIT }
}

export const extractGeminiSessionContextUsage = (
  session: unknown,
  sessionId: string,
): StreamContextUsageEvent | undefined => {
  if (!isRecord(session) || session.sessionId !== sessionId || !Array.isArray(session.messages)) {
    return undefined
  }
  for (let index = session.messages.length - 1; index >= 0; index -= 1) {
    const message = session.messages[index]
    if (!isRecord(message)) {
      continue
    }
    const usage = extractGeminiMessageTokens(message)
    if (usage) {
      return usage
    }
  }
  return undefined
}

export const readGeminiJsonlMessages = (
  raw: string,
  sessionId: string,
) => {
  let detectedSessionId = ''
  const messages = new Map<string, Record<string, unknown>>()
  let fallbackIndex = 0

  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim()
    if (!trimmed) continue
    let record: unknown
    try {
      record = JSON.parse(trimmed)
    } catch {
      continue
    }
    if (!isRecord(record)) continue
    if (typeof record.sessionId === 'string') {
      detectedSessionId = record.sessionId
    }
    if (typeof record.$rewindTo === 'string') {
      let found = false
      const toDelete: string[] = []
      for (const id of messages.keys()) {
        if (id === record.$rewindTo) found = true
        if (found) toDelete.push(id)
      }
      if (found) {
        for (const id of toDelete) messages.delete(id)
      } else {
        messages.clear()
      }
      continue
    }
    if (isRecord(record.$set) && Array.isArray(record.$set.messages)) {
      messages.clear()
      for (const entry of record.$set.messages) {
        if (!isRecord(entry)) continue
        const key = typeof entry.id === 'string' ? entry.id : `__m_${fallbackIndex++}`
        messages.set(key, entry)
      }
      continue
    }
    if (typeof record.id === 'string' && !('$patch' in record)) {
      messages.set(record.id, record)
    }
  }

  if (detectedSessionId !== sessionId) {
    return undefined
  }
  return Array.from(messages.values())
}

export const extractGeminiJsonlSessionContextUsage = (raw: string, sessionId: string) => {
  const messages = readGeminiJsonlMessages(raw, sessionId)
  return messages ? extractGeminiSessionContextUsage({ sessionId, messages }, sessionId) : undefined
}

// 症状（2026-12-09）：真实长会话 .jsonl 可达 30–53 MB，全量 readFile + 逐行 JSON.parse 耗时过百毫秒，
//   在高负载或流式轮询时既吃 I/O 又可能撞 pendingUsageWaitMs 上限。
// 做法：首行校验 sessionId，再按 64KiB → 256KiB → 1MiB → 4MiB 扩窗从文件尾部倒扫（pitfall #240）；
//   遇到 $rewindTo 或 $set.messages 立刻回退全量解析以保精确语义。
const readGeminiJsonlFileContextUsage = async (
  filePath: string,
  sessionId: string,
): Promise<StreamContextUsageEvent | undefined> => {
  let handle: Awaited<ReturnType<typeof open>> | null = null
  try {
    handle = await open(filePath, 'r')
    const { size } = await handle.stat()
    if (size === 0) {
      return undefined
    }
    if (size <= JSONL_INITIAL_TAIL_BYTES) {
      const buf = Buffer.allocUnsafe(size)
      const { bytesRead } = await handle.read(buf, 0, size, 0)
      return extractGeminiJsonlSessionContextUsage(buf.subarray(0, bytesRead).toString('utf8'), sessionId)
    }

    const headerLen = Math.min(size, JSONL_HEADER_PROBE_BYTES)
    const headerBuf = Buffer.allocUnsafe(headerLen)
    const { bytesRead: headerRead } = await handle.read(headerBuf, 0, headerLen, 0)
    const headerText = headerBuf.subarray(0, headerRead).toString('utf8')
    const firstNewline = headerText.indexOf('\n')
    if (firstNewline < 0) {
      const full = await readFile(filePath, 'utf8')
      return extractGeminiJsonlSessionContextUsage(full, sessionId)
    }
    let headerRecord: unknown
    try {
      headerRecord = JSON.parse(headerText.slice(0, firstNewline).trim())
    } catch {
      const full = await readFile(filePath, 'utf8')
      return extractGeminiJsonlSessionContextUsage(full, sessionId)
    }
    if (!isRecord(headerRecord) || headerRecord.sessionId !== sessionId) {
      // 首行 sessionId 对不上时不要直接判空：其它解析失败分支都回退全量，
      // 而全量解析认的是「最后一条带 sessionId 的记录」，比只看首行更宽松。
      // 同一份文件跨过 64KiB 边界后语义不能翻转（审计 #2）。
      const full = await readFile(filePath, 'utf8')
      return extractGeminiJsonlSessionContextUsage(full, sessionId)
    }

    let windowBytes = JSONL_INITIAL_TAIL_BYTES
    while (true) {
      const start = Math.max(0, size - windowBytes)
      const length = size - start
      const tailBuf = Buffer.allocUnsafe(length)
      const { bytesRead } = await handle.read(tailBuf, 0, length, start)
      let chunk = tailBuf.subarray(0, bytesRead).toString('utf8')
      if (start > 0) {
        const cut = chunk.indexOf('\n')
        chunk = cut >= 0 ? chunk.slice(cut + 1) : ''
      }

      const lines = chunk.split(/\r?\n/)
      const seenMessageIds = new Set<string>()
      let requiresFullParse = false

      for (let index = lines.length - 1; index >= 0; index -= 1) {
        const trimmed = lines[index]!.trim()
        if (!trimmed) continue
        let record: unknown
        try {
          record = JSON.parse(trimmed)
        } catch {
          continue
        }
        if (!isRecord(record)) continue
        if (
          typeof record.$rewindTo === 'string' ||
          (isRecord(record.$set) && Array.isArray(record.$set.messages))
        ) {
          requiresFullParse = true
          break
        }
        if (typeof record.id === 'string' && !('$patch' in record)) {
          if (seenMessageIds.has(record.id)) {
            continue
          }
          seenMessageIds.add(record.id)
          const usage = extractGeminiMessageTokens(record)
          if (usage) {
            return usage
          }
        }
      }

      if (requiresFullParse) {
        const full = await readFile(filePath, 'utf8')
        return extractGeminiJsonlSessionContextUsage(full, sessionId)
      }
      if (start === 0) {
        return undefined
      }
      windowBytes = Math.min(size, windowBytes * 4)
    }
  } catch {
    return undefined
  } finally {
    await handle?.close().catch(() => undefined)
  }
}

const readGeminiCandidateContextUsage = async (
  candidate: { file: string; isJsonl: boolean },
  sessionId: string,
): Promise<StreamContextUsageEvent | undefined> => {
  if (candidate.isJsonl) {
    return readGeminiJsonlFileContextUsage(candidate.file, sessionId)
  }
  const raw = await readFile(candidate.file, 'utf8').catch(() => null)
  if (raw === null) return undefined
  try {
    return extractGeminiSessionContextUsage(JSON.parse(raw) as unknown, sessionId)
  } catch {
    return undefined
  }
}

const resolveGeminiTmpDir = (env: NodeJS.ProcessEnv) =>
  path.join(env.GEMINI_CLI_HOME?.trim() || os.homedir(), '.gemini', 'tmp')

type GeminiSessionCandidate = { file: string; mtimeMs: number; size: number; isJsonl: boolean }

export const findGeminiSessionCandidates = async (
  id: string,
  env: NodeJS.ProcessEnv,
): Promise<GeminiSessionCandidate[]> => {
  const shortId = id.slice(0, 8)
  const jsonSuffix = `-${shortId}.json`
  const jsonlSuffix = `-${shortId}.jsonl`
  const tmpDir = resolveGeminiTmpDir(env)
  const projects = await readdir(tmpDir).catch(() => [] as string[])
  const candidates: GeminiSessionCandidate[] = []
  await Promise.all(
    projects.map(async (project) => {
      const chatsDir = path.join(tmpDir, project, 'chats')
      const files = await readdir(chatsDir).catch(() => [] as string[])
      for (const name of files) {
        if (!name.startsWith('session-')) continue
        const isJsonl = name.endsWith(jsonlSuffix)
        if (!isJsonl && !name.endsWith(jsonSuffix)) continue
        const file = path.join(chatsDir, name)
        const info = await stat(file).catch(() => null)
        if (info && info.isFile()) {
          candidates.push({ file, mtimeMs: info.mtimeMs, size: info.size, isJsonl })
        }
      }
    }),
  )
  candidates.sort((a, b) => b.mtimeMs - a.mtimeMs)
  return candidates
}

// 不复刻 CLI 的项目哈希算法：按会话号前 8 位在所有项目目录里找，取最新修改的那个。
// 0.24.5 写 .json，0.72.0+ 写 .jsonl，两种都认。
export const readGeminiSessionContextUsage = async (
  sessionId: string,
  env: NodeJS.ProcessEnv = process.env,
): Promise<StreamContextUsageEvent | undefined> => {
  const id = sessionId.trim()
  if (id.length < 8) {
    return undefined
  }
  const candidates = await findGeminiSessionCandidates(id, env)
  for (const candidate of candidates) {
    const usage = await readGeminiCandidateContextUsage(candidate, id)
    if (usage) return usage
  }
  return undefined
}

export type GeminiSessionUsageReadOptions = {
  bypassStatCache?: boolean
}

// 单回合内复用已定位的会话文件路径并按 stat(mtimeMs, size) 跳过未变化的文件：
// 避免流式进行中每次轮询都扫描全部项目目录或重复读盘。
export const createGeminiSessionUsageReader = (
  env: NodeJS.ProcessEnv = process.env,
) => {
  let cached:
    | {
        sessionId: string
        file: string
        isJsonl: boolean
        mtimeMs: number
        size: number
        usage: StreamContextUsageEvent | undefined
      }
    | undefined

  return async (
    sessionId: string,
    options?: GeminiSessionUsageReadOptions,
  ): Promise<StreamContextUsageEvent | undefined> => {
    const id = sessionId.trim()
    if (id.length < 8) {
      return undefined
    }

    if (cached && cached.sessionId === id) {
      const info = await stat(cached.file).catch(() => null)
      if (info && info.isFile()) {
        if (!options?.bypassStatCache && info.mtimeMs === cached.mtimeMs && info.size === cached.size) {
          return cached.usage
        }
        const usage = await readGeminiCandidateContextUsage(cached, id)
        cached = {
          ...cached,
          mtimeMs: info.mtimeMs,
          size: info.size,
          usage,
        }
        return usage
      }
      cached = undefined
    }

    const candidates = await findGeminiSessionCandidates(id, env)
    for (const candidate of candidates) {
      const usage = await readGeminiCandidateContextUsage(candidate, id)
      if (usage) {
        cached = {
          sessionId: id,
          file: candidate.file,
          isJsonl: candidate.isJsonl,
          mtimeMs: candidate.mtimeMs,
          size: candidate.size,
          usage,
        }
        return usage
      }
    }
    return undefined
  }
}

// Gemini 回合进行中与结束时的上下文占用追踪（来源见上）。
// 症状（2026-11-30 审查）：旧写法先等最长 1.5s 读会话文件再交 done，空窗里流不是终态，
//   用户点停止就按 stopped 收尾，迟到的 done 被 chat-manager 的 stopRequested 挡掉，改动卡和用量全丢。
// 症状（2026-11-30 用户再报）：改成「读文件与收尾 diff 并行」后，读得比 diff 慢就被终态守卫丢掉，
//   一张卡 5 个回合只有 1 个记到占用，占用圈时有时无。
// 症状（2026-12-09 用户再报）：流式进行中从不读盘，长任务首轮/切换后全程无上下文 UI；
//   回合中途被停止或报错后，onDone 从未执行，卡片回到空闲后上下文 UI 依然消失。
// 做法：流式有输出/工具活动时按节流节奏从尾部快读会话文件实时上报；onDone 与 onError
//   都在收尾窗口内补读一次，且 onError 仅在本轮确实有过输出时才补读，防止首字前报错误记上一轮占用（pitfall #534）。
export const GEMINI_USAGE_RETRY_DELAY_MS = 300
export const GEMINI_LIVE_USAGE_DEBOUNCE_MS = 150
export const GEMINI_LIVE_USAGE_MIN_INTERVAL_MS = 1_500

const isSameContextUsage = (
  a: StreamContextUsageEvent | undefined,
  b: StreamContextUsageEvent | undefined,
) => a?.used === b?.used && a?.size === b?.size && a?.reset === b?.reset

export const createGeminiLiveUsageTracker = (deps: {
  getSessionId: () => string
  readUsage: (
    sessionId: string,
    options?: GeminiSessionUsageReadOptions,
  ) => Promise<StreamContextUsageEvent | undefined>
  onContextUsage?: (event: StreamContextUsageEvent) => void
  debounceMs?: number
  minIntervalMs?: number
  retryDelayMs?: number
}) => {
  const debounceMs = deps.debounceMs ?? GEMINI_LIVE_USAGE_DEBOUNCE_MS
  const minIntervalMs = deps.minIntervalMs ?? GEMINI_LIVE_USAGE_MIN_INTERVAL_MS
  const retryDelayMs = deps.retryDelayMs ?? GEMINI_USAGE_RETRY_DELAY_MS

  let disposed = false
  let sawTurnOutput = false
  let timer: ReturnType<typeof setTimeout> | undefined
  let inFlight = false
  let pendingAfterFlight = false
  let lastReadAt = 0
  let lastEmitted: StreamContextUsageEvent | undefined

  const clearTimer = () => {
    if (timer !== undefined) {
      clearTimeout(timer)
      timer = undefined
    }
  }

  const emitIfChanged = (usage: StreamContextUsageEvent | undefined) => {
    if (!usage || isSameContextUsage(lastEmitted, usage)) {
      return
    }
    lastEmitted = usage
    deps.onContextUsage?.(usage)
  }

  const scheduleLivePoll = () => {
    if (disposed || timer !== undefined) {
      return
    }
    const elapsed = lastReadAt === 0 ? minIntervalMs : Date.now() - lastReadAt
    const delay = Math.max(debounceMs, minIntervalMs - elapsed)
    timer = setTimeout(() => {
      timer = undefined
      void runLivePoll()
    }, delay)
    timer.unref?.()
  }

  const runLivePoll = async () => {
    if (disposed) {
      return
    }
    if (inFlight) {
      pendingAfterFlight = true
      return
    }
    const sessionId = deps.getSessionId()
    if (!sessionId) {
      return
    }
    inFlight = true
    pendingAfterFlight = false
    lastReadAt = Date.now()
    try {
      const usage = await deps.readUsage(sessionId).catch(() => undefined)
      if (!disposed) {
        emitIfChanged(usage)
      }
    } finally {
      inFlight = false
      if (!disposed && pendingAfterFlight) {
        pendingAfterFlight = false
        scheduleLivePoll()
      }
    }
  }

  return {
    poke: () => {
      sawTurnOutput = true
      if (disposed) {
        return
      }
      if (inFlight) {
        pendingAfterFlight = true
        return
      }
      scheduleLivePoll()
    },
    flushForDone: (): Promise<void> | undefined => {
      disposed = true
      clearTimer()
      const sessionId = deps.getSessionId()
      if (!sessionId) {
        return undefined
      }
      const readOnce = () => deps.readUsage(sessionId, { bypassStatCache: true }).catch(() => undefined)
      return readOnce()
        .then(async (usage) => {
          if (usage) return usage
          await new Promise((resolve) => setTimeout(resolve, retryDelayMs))
          return readOnce()
        })
        .then((usage) => {
          emitIfChanged(usage)
        })
    },
    flushForError: (): Promise<void> | undefined => {
      disposed = true
      clearTimer()
      if (!sawTurnOutput) {
        return undefined
      }
      const sessionId = deps.getSessionId()
      if (!sessionId) {
        return undefined
      }
      return deps
        .readUsage(sessionId, { bypassStatCache: true })
        .catch(() => undefined)
        .then((usage) => {
          emitIfChanged(usage)
        })
    },
    dispose: () => {
      disposed = true
      clearTimer()
    },
  }
}

export const createGeminiDoneHandler = <P>(deps: {
  getSessionId: () => string
  readUsage: (sessionId: string) => Promise<StreamContextUsageEvent | undefined>
  onContextUsage?: (event: StreamContextUsageEvent) => void
  onDone: (payload?: P, pendingUsage?: Promise<void>) => void
  retryDelayMs?: number
}) => (payload?: P) => {
  const sessionId = deps.getSessionId()
  let pendingUsage: Promise<void> | undefined
  if (sessionId) {
    const retryDelayMs = deps.retryDelayMs ?? GEMINI_USAGE_RETRY_DELAY_MS
    // CLI 写会话文件可能比 result 事件晚一点：第一次没读到（文件还没出现）就隔一小会儿再读一次。
    const readOnce = () => deps.readUsage(sessionId).catch(() => undefined)
    pendingUsage = readOnce()
      .then(async (usage) => {
        if (usage) return usage
        await new Promise((resolve) => setTimeout(resolve, retryDelayMs))
        return readOnce()
      })
      .then((usage) => {
        if (usage) deps.onContextUsage?.(usage)
      })
  }
  deps.onDone(payload, pendingUsage)
}

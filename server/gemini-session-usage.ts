import { readdir, readFile, stat } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import type { StreamContextUsageEvent } from '../shared/schema.js'

// Gemini 卡的上下文占用（docs/specs/context-usage-auto-compact 的「只用 CLI 自己报的数」）。
//
// 症状：Gemini 卡输入框旁没有上下文占用圈（2026-11-29 用户报）。
// 根因：stream-json 的 result.stats.input_tokens 是整轮所有请求的累加（uiTelemetryService），
//   不是当前上下文；CLI 唯一按请求记录 promptTokenCount 的地方是它自己的会话文件
//   ~/.gemini/tmp/<项目哈希>/chats/session-<时间>-<会话号前 8 位>.json 里每条 gemini 消息的 tokens。
// 窗口：gemini-cli 0.24.5 core/tokenLimits.js 对所有现行型号都用 DEFAULT_TOKEN_LIMIT = 1_048_576，
//   它的自动压缩阈值也按这个数算，所以这里跟 CLI 用同一个数，而不是另维护一张型号窗口表。
export const GEMINI_CLI_TOKEN_LIMIT = 1_048_576

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const readTokenCount = (record: Record<string, unknown>, key: string) => {
  const value = record[key]
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined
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
    if (!isRecord(message) || message.type !== 'gemini' || !isRecord(message.tokens)) {
      continue
    }
    const input = readTokenCount(message.tokens, 'input')
    if (input === undefined || input <= 0) {
      continue
    }
    const output = readTokenCount(message.tokens, 'output') ?? 0
    return { used: input + output, size: GEMINI_CLI_TOKEN_LIMIT }
  }
  return undefined
}

export const extractGeminiJsonlSessionContextUsage = (
  raw: string,
  sessionId: string,
): StreamContextUsageEvent | undefined => {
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
  return extractGeminiSessionContextUsage(
    { sessionId: detectedSessionId, messages: Array.from(messages.values()) },
    sessionId,
  )
}

const resolveGeminiTmpDir = (env: NodeJS.ProcessEnv) =>
  path.join(env.GEMINI_CLI_HOME?.trim() || os.homedir(), '.gemini', 'tmp')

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
  const shortId = id.slice(0, 8)
  const jsonSuffix = `-${shortId}.json`
  const jsonlSuffix = `-${shortId}.jsonl`
  const tmpDir = resolveGeminiTmpDir(env)
  const projects = await readdir(tmpDir).catch(() => [] as string[])
  const candidates: { file: string; mtimeMs: number; isJsonl: boolean }[] = []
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
        if (info) candidates.push({ file, mtimeMs: info.mtimeMs, isJsonl })
      }
    }),
  )
  candidates.sort((a, b) => b.mtimeMs - a.mtimeMs)
  for (const candidate of candidates) {
    const raw = await readFile(candidate.file, 'utf8').catch(() => null)
    if (raw === null) continue
    try {
      const usage = candidate.isJsonl
        ? extractGeminiJsonlSessionContextUsage(raw, id)
        : extractGeminiSessionContextUsage(JSON.parse(raw) as unknown, id)
      if (usage) return usage
    } catch {
      // 写到一半或坏文件：看下一个候选。
    }
  }
  return undefined
}

// Gemini 回合结束时补一条上下文占用（来源见上）。
// 症状（2026-11-30 审查）：旧写法先等最长 1.5s 读会话文件再交 done，空窗里流不是终态，
//   用户点停止就按 stopped 收尾，迟到的 done 被 chat-manager 的 stopRequested 挡掉，改动卡和用量全丢。
// 症状（2026-11-30 用户再报）：改成「读文件与收尾 diff 并行」后，读得比 diff 慢就被终态守卫丢掉，
//   一张卡 5 个回合只有 1 个记到占用，占用圈时有时无。
// 为什么不能换回「读完再交」：done 必须立刻交给 chat-manager 进入收尾窗口，停止才会等这次收尾。
//   所以把读取做成 promise 作为 onDone 的第二个参数递出去：chat-manager 在收尾 diff 的同一个 await 里等它
//   （有上限，读不到最多这一轮没有占用圈）。
export const GEMINI_USAGE_RETRY_DELAY_MS = 300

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

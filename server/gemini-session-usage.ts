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

const resolveGeminiTmpDir = (env: NodeJS.ProcessEnv) =>
  path.join(env.GEMINI_CLI_HOME?.trim() || os.homedir(), '.gemini', 'tmp')

// 不复刻 CLI 的项目哈希算法：按会话号前 8 位在所有项目目录里找，取最新修改的那个。
export const readGeminiSessionContextUsage = async (
  sessionId: string,
  env: NodeJS.ProcessEnv = process.env,
): Promise<StreamContextUsageEvent | undefined> => {
  const id = sessionId.trim()
  if (id.length < 8) {
    return undefined
  }
  const suffix = `-${id.slice(0, 8)}.json`
  const tmpDir = resolveGeminiTmpDir(env)
  const projects = await readdir(tmpDir).catch(() => [] as string[])
  const candidates: { file: string; mtimeMs: number }[] = []
  await Promise.all(
    projects.map(async (project) => {
      const chatsDir = path.join(tmpDir, project, 'chats')
      const files = await readdir(chatsDir).catch(() => [] as string[])
      for (const name of files) {
        if (name.startsWith('session-') && name.endsWith(suffix)) {
          const file = path.join(chatsDir, name)
          const info = await stat(file).catch(() => null)
          if (info) candidates.push({ file, mtimeMs: info.mtimeMs })
        }
      }
    }),
  )
  candidates.sort((a, b) => b.mtimeMs - a.mtimeMs)
  for (const candidate of candidates) {
    const raw = await readFile(candidate.file, 'utf8').catch(() => null)
    if (raw === null) continue
    try {
      const usage = extractGeminiSessionContextUsage(JSON.parse(raw) as unknown, id)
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
// 为什么不能换回「读完再交」：done 必须立刻交给 chat-manager 进入收尾 diff，停止才会等这次收尾。
//   读文件与收尾 diff 并行，结果在终态信封前到就显示，晚到被 chat-manager 丢弃，最多这一轮没有占用圈。
export const createGeminiDoneHandler = <P>(deps: {
  getSessionId: () => string
  readUsage: (sessionId: string) => Promise<StreamContextUsageEvent | undefined>
  onContextUsage?: (event: StreamContextUsageEvent) => void
  onDone: (payload?: P) => void
}) => (payload?: P) => {
  const sessionId = deps.getSessionId()
  if (sessionId) {
    void deps.readUsage(sessionId).then(
      (usage) => {
        if (usage) deps.onContextUsage?.(usage)
      },
      () => undefined,
    )
  }
  deps.onDone(payload)
}

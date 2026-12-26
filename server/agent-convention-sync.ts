// 「会话未完成」「自信关闭」约定对已有会话的补带（docs/specs/confident-close「已有会话」，tmp/review C1）。
//
// 症状：设置里开 / 关「自信关闭」后，已有的 Gemini 卡照旧按开会话时的约定走，要新开会话才生效。
// 根因：gemini-cli 没有 append-system-prompt，系统提示只在新会话首回合拼进 stdin，`--resume` 不再带。
//   Codex 0.177.3 续聊会重放原 developer，复用摘要存储，按需补发（chat-context-overhead）。
// 被否决：每轮都带约定——浪费 token 还每轮改动消息前缀；记在卡片上——要改 schema / 渲染层，服务端按会话号记一份就够。
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import path from 'node:path'

import { buildAgentPendingInstruction } from '../shared/agent-pending-marker.js'
import { buildConfidentCloseInstruction, CONFIDENT_CLOSE_TAG } from '../shared/confident-close-marker.js'
import { normalizeLanguage } from '../shared/i18n.js'
import type { ChatRequest } from '../shared/schema.js'
import { getAppDataDir } from './app-paths.js'
import { writeStickyNoteFileAtomically } from './sticky-note-store.js'

type ConventionRequest = Pick<ChatRequest, 'language' | 'confidentCloseEnabled'>

/** 会话里最近一次生效的约定指纹：文本哈希，自信关闭关着时为 'off'。 */
export type AgentConventionState = { pending: string; confidentClose: string; codexInstructions?: string; codexLegacyBase?: boolean }

const CONFIDENT_CLOSE_OFF = 'off'

const fingerprint = (text: string) => createHash('sha256').update(text).digest('hex').slice(0, 16)

const pendingInstructionOf = (request: ConventionRequest) =>
  buildAgentPendingInstruction(normalizeLanguage(request.language))

const confidentCloseInstructionOf = (request: ConventionRequest) =>
  request.confidentCloseEnabled === true ? buildConfidentCloseInstruction(normalizeLanguage(request.language)) : null

export const buildAgentConventionState = (request: ConventionRequest): AgentConventionState => {
  const confident = confidentCloseInstructionOf(request)
  return {
    pending: fingerprint(pendingInstructionOf(request)),
    confidentClose: confident === null ? CONFIDENT_CLOSE_OFF : fingerprint(confident),
  }
}

/**
 * 已有会话这一轮要补带的约定；没变化返回 null。
 * 没有记录的会话（本功能上线前开的、或记录被挤掉）按「会话未完成约定是当前版本、自信关闭关着」处理：
 * 开着就补一次，关着什么都不带——宁可多带一次，也不对从没开过的会话说「已停用」。
 */
export const buildAgentConventionSupplement = (
  previous: AgentConventionState | undefined,
  request: ConventionRequest,
): string | null => {
  const current = buildAgentConventionState(request)
  const before = previous ?? { pending: current.pending, confidentClose: CONFIDENT_CLOSE_OFF }
  if (before.pending === current.pending && before.confidentClose === current.confidentClose) {
    return null
  }

  const en = normalizeLanguage(request.language) === 'en'
  const confident = confidentCloseInstructionOf(request)
  const parts: string[] = []
  if (confident !== null) {
    // 打开（或约定文本变了）：两段约定一起完整重发，「自信关闭」依赖「会话未完成」标记的判定。
    parts.push(pendingInstructionOf(request), confident)
  } else {
    if (before.pending !== current.pending) {
      parts.push(pendingInstructionOf(request))
    }
    if (before.confidentClose !== CONFIDENT_CLOSE_OFF) {
      parts.push(
        en
          ? `Confident close has been turned off by the user; this convention is no longer in effect. Do not write the <${CONFIDENT_CLOSE_TAG}> marker anymore.`
          : `「自信关闭」已被用户关闭，此约定已停用：不要再写 <${CONFIDENT_CLOSE_TAG}> 标记。`,
      )
    }
  }
  if (parts.length === 0) {
    return null
  }

  const heading = en
    ? 'Chill Vibe convention update (this replaces the same-named conventions from the start of this session):'
    : 'Chill Vibe 约定更新（以此为准，替换本会话开头系统指令里的同名约定）：'
  return [heading, ...parts].join('\n\n')
}

type PersistedConventionSessions = {
  version: 1
  sessions: Record<string, AgentConventionState & { at: number }>
}

export type AgentConventionSessionStore = {
  get: (sessionId: string) => Promise<AgentConventionState | undefined>
  remember: (sessionId: string, state: AgentConventionState) => Promise<void>
}

export const getAgentConventionSessionsFilePath = () => path.join(getAppDataDir(), 'agent-convention-sessions.json')

const DEFAULT_SESSION_LIMIT = 1000

export const createAgentConventionSessionStore = (
  resolvePath: () => string = getAgentConventionSessionsFilePath,
  options: { limit?: number } = {},
): AgentConventionSessionStore => {
  const limit = Math.max(1, options.limit ?? DEFAULT_SESSION_LIMIT)
  let loaded: Promise<Map<string, AgentConventionState & { at: number }>> | null = null
  let writeChain: Promise<void> = Promise.resolve()
  let clock = 0

  const load = () => {
    loaded ??= readFile(resolvePath(), 'utf8')
      .then((raw) => {
        const parsed = JSON.parse(raw) as PersistedConventionSessions
        const entries =
          parsed && parsed.version === 1 && parsed.sessions && typeof parsed.sessions === 'object'
            ? Object.entries(parsed.sessions).filter(
                ([, value]) =>
                  value && typeof value.pending === 'string' && typeof value.confidentClose === 'string',
              )
            : []
        for (const [, value] of entries) {
          clock = Math.max(clock, Number(value.at) || 0)
        }
        return new Map(entries)
      })
      // 没有文件 / 文件坏了：当作都不知道，最多给开着自信关闭的会话多补一次。
      .catch(() => new Map())
    return loaded
  }

  return {
    async get(sessionId) {
      const entry = (await load()).get(sessionId)
      if (!entry) return
      const { pending, confidentClose, codexInstructions, codexLegacyBase } = entry
      return {
        pending, confidentClose,
        ...(typeof codexInstructions === 'string' ? { codexInstructions } : {}),
        ...(typeof codexLegacyBase === 'boolean' ? { codexLegacyBase } : {}),
      }
    },
    async remember(sessionId, state) {
      const id = sessionId.trim()
      if (!id) return
      const sessions = await load()
      const existing = sessions.get(id)
      if (existing && existing.pending === state.pending && existing.confidentClose === state.confidentClose &&
          existing.codexInstructions === state.codexInstructions && existing.codexLegacyBase === state.codexLegacyBase) {
        return
      }
      // 单调计数而不是时间戳：同一毫秒里连记几条也能分出先后。
      clock = Math.max(clock + 1, Date.now())
      sessions.delete(id)
      sessions.set(id, { ...state, at: clock })
      if (sessions.size > limit) {
        const oldest = [...sessions.entries()].sort((a, b) => a[1].at - b[1].at).slice(0, sessions.size - limit)
        for (const [key] of oldest) sessions.delete(key)
      }
      const snapshot: PersistedConventionSessions = { version: 1, sessions: Object.fromEntries(sessions) }
      writeChain = writeChain
        .catch(() => {})
        .then(() => writeStickyNoteFileAtomically(resolvePath(), `${JSON.stringify(snapshot)}\n`))
      await writeChain.catch((error: unknown) => {
        console.warn(`[agent-convention-sync] save failed: ${error instanceof Error ? error.message : String(error)}`)
      })
    },
  }
}

let defaultStore: { file: string; store: AgentConventionSessionStore } | undefined
// 懒建：数据目录要等 Electron 配好 CHILL_VIBE_DATA_DIR 之后才算数（pitfall 77 / 79）。
export const getAgentConventionSessionStore = () => {
  const file = getAgentConventionSessionsFilePath()
  if (defaultStore?.file !== file) defaultStore = { file, store: createAgentConventionSessionStore(() => file) }
  return defaultStore.store
}

/**
 * 一轮 Gemini 发送前调用：续聊时算出要补带的约定；回合正常结束后用 `remember(实际会话号)` 记下已生效的指纹。
 * 失败的回合不记，下一轮会再补一次。
 */
export const planAgentConventionSync = async (
  request: ConventionRequest & Pick<ChatRequest, 'sessionId'>,
  store: AgentConventionSessionStore = getAgentConventionSessionStore(),
) => {
  const current = buildAgentConventionState(request)
  const sessionId = request.sessionId?.trim()
  const supplement = sessionId ? buildAgentConventionSupplement(await store.get(sessionId), request) : null
  return {
    supplement,
    remember: async (actualSessionId: string | undefined) => {
      const id = actualSessionId?.trim()
      if (id) await store.remember(id, current)
    },
  }
}

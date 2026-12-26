import os from 'node:os'
import path from 'node:path'

import type {
  ClaudeUsageModelFamily,
  ClaudeUsageProject,
  ClaudeUsageRequest,
  ClaudeUsageResponse,
  UsageProvider,
} from '../shared/schema.js'
import { usageProviders } from '../shared/schema.js'
import {
  attributeClaudeProject,
  getClaudeUsageLedger,
  type ClaudeProjectAttribution,
  type ClaudeUsageLedger,
} from './claude-usage-ledger.js'
import { getCodexUsageLedger, type CodexUsageLedger } from './codex-usage-ledger.js'
import { createPiUsageReader } from './pi-usage.js'
import { getExternalHistoryHomeDirs } from './external-history.js'
import { geminiProjectHash, getGeminiUsageLedger, type GeminiUsageLedger } from './gemini-usage-ledger.js'
import type { UsageRow, UsageScanState } from './usage-ledger-common.js'

/**
 * 多来源用量合并（docs/specs/claude-usage-ledger「扩展：Codex / Gemini」EX-3）。
 * 三个账本各管各的缓存与扫描；这里只做「并行触发 → 按所选来源查询 → 按项目合并」。
 * 传输层仍叫 claude-usage（`/api/claude-usage`、`desktop:claude-usage`）：全链路改名没有用户收益，
 * 却会碰十几个文件和一串测试。
 */

const OTHER_PROJECTS_IN_COLOR_ORDER = 7

type AllUsageDeps = {
  piDir?: string
  claude?: ClaudeUsageLedger
  codex?: CodexUsageLedger
  gemini?: GeminiUsageLedger
  homeDirs?: () => string[]
  tmpDir?: string
}

type ProjectAccumulator = {
  id: string
  path: string | null
  costUsd: number
  tokens: number
  outputTokens: number
  costByFamily: Partial<Record<ClaudeUsageModelFamily, number>>
  tokensByProvider: Partial<Record<UsageProvider, number>>
  /** 不同来源的会话 id 互不相同，所以 Claude 之外的会话直接放进一个集合；Claude 的数来自它自己的响应。 */
  claudeSessions: number
  otherSessions: Set<string>
  prompts: number
  promptChars: number
  lastUsedMs: number
}

export const mergeScanStates = (states: readonly UsageScanState[]): UsageScanState => {
  const lastScans = states.map((state) => state.lastScanAt)
  return {
    scanning: states.some((state) => state.scanning),
    done: states.reduce((sum, state) => sum + state.done, 0),
    total: states.reduce((sum, state) => sum + state.total, 0),
    // 任何一路从没扫过就当「还没扫过」；都扫过取最早的一次（最保守的新鲜度）
    lastScanAt: lastScans.some((value) => value === null)
      ? null
      : (lastScans as string[]).reduce((earliest, value) => (value < earliest ? value : earliest)),
    error: states.find((state) => state.error)?.error ?? null,
  }
}

const emptyClaudePart = (request: ClaudeUsageRequest): ClaudeUsageResponse => ({
  from: request.from,
  to: request.to,
  kpi: {
    totalCostUsd: 0,
    activeDays: 0,
    dailyAverageCostUsd: 0,
    totalTokens: 0,
    outputTokens: 0,
    sessions: 0,
    projects: 0,
    topProject: null,
    topProjectShare: 0,
  },
  daily: { cost: {}, tokens: {}, prompts: {}, promptChars: {} },
  projects: [],
  shareBasis: 'cost',
  byProvider: {},
  colorOrder: [],
  span: null,
  scan: { scanning: false, done: 0, total: 0, lastScanAt: null, error: null },
})

/** 上级目录链：Gemini 的项目根可能是 Claude / Codex 见过的 cwd 的某一级父目录。 */
const withAncestors = (candidate: string): string[] => {
  const result = [candidate]
  let current = candidate
  for (let guard = 0; guard < 12; guard += 1) {
    const parent = path.win32.dirname(current)
    if (!parent || parent === current) break
    result.push(parent)
    current = parent
  }
  return result
}

const buildHashResolver = (candidates: Iterable<string>) => {
  const byHash = new Map<string, string>()
  for (const candidate of candidates) {
    for (const variant of withAncestors(candidate)) {
      if (!variant || /^[A-Za-z]:\\?$/.test(variant)) continue
      byHash.set(geminiProjectHash(variant), variant)
    }
  }
  return (projectHash: string) => byHash.get(projectHash) ?? null
}

export const createAllUsage = (deps: AllUsageDeps = {}) => {
  const claude = deps.claude ?? getClaudeUsageLedger()
  const codex = deps.codex ?? getCodexUsageLedger()
  const gemini = deps.gemini ?? getGeminiUsageLedger()
  const pi = createPiUsageReader(deps.piDir)
  const homeDirs = deps.homeDirs ?? getExternalHistoryHomeDirs
  const tmpDir = deps.tmpDir ?? os.tmpdir()

  const scanStates = () => mergeScanStates([claude.getScanState(), codex.getScanState(), gemini.getScanState()])

  const query = async (request: ClaudeUsageRequest): Promise<ClaudeUsageResponse> => {
    const selected = new Set<UsageProvider>(request.providers.length > 0 ? request.providers : usageProviders)
    await Promise.all([claude.ready(), codex.ready(), gemini.ready()])

    const claudeDetailed = selected.has('claude') ? await claude.queryDetailed(request) : null
    const base = claudeDetailed?.response ?? emptyClaudePart(request)
    const scan = scanStates()
    const piRows = await pi().catch(() => {
      scan.error ??= 'Pi usage is unavailable.'
      return []
    })
    const piInfo = piRows.length ? {hasPiUsage:true as const} : {}

    // 只选 Claude：账本自己的响应原样返回，旧行为一字不动
    if (selected.size === 1 && selected.has('claude')) {
      return { ...base, ...piInfo, scan }
    }

    const homes = homeDirs()
    const attributionCache = new Map<string, ClaudeProjectAttribution>()
    const attribute = (row: UsageRow): ClaudeProjectAttribution => {
      if (!row.cwd && row.projectHash) {
        return { id: `gemini:${row.projectHash.slice(0, 8)}`, path: null }
      }
      let hit = attributionCache.get(row.cwd)
      if (!hit) {
        hit = attributeClaudeProject(row.cwd, { workspaces: request.workspaces, home: homes, tmp: tmpDir })
        attributionCache.set(row.cwd, hit)
      }
      return hit
    }

    const resolveHash = buildHashResolver([...request.workspaces, ...claude.knownCwds(), ...codex.knownCwds()])
    const otherRows: Array<{ provider: UsageProvider; row: UsageRow }> = []
    if (selected.has('codex')) for (const row of codex.rows()) otherRows.push({ provider: 'codex', row })
    if (selected.has('gemini')) for (const row of gemini.rows(resolveHash)) otherRows.push({ provider: 'gemini', row })

    if (selected.has('pi')) for (const row of piRows) otherRows.push({provider:'pi',row})

    const projects = new Map<string, ProjectAccumulator>()
    const getProject = (attribution: ClaudeProjectAttribution) => {
      let project = projects.get(attribution.id)
      if (!project) {
        project = {
          id: attribution.id,
          path: attribution.path,
          costUsd: 0,
          tokens: 0,
          outputTokens: 0,
          costByFamily: {},
          tokensByProvider: {},
          claudeSessions: 0,
          otherSessions: new Set(),
          prompts: 0,
          promptChars: 0,
          lastUsedMs: 0,
        }
        projects.set(attribution.id, project)
      }
      return project
    }

    for (const claudeProject of base.projects) {
      const project = getProject({ id: claudeProject.id, path: claudeProject.path })
      project.costUsd += claudeProject.costUsd
      project.tokens += claudeProject.tokens
      project.outputTokens += claudeProject.outputTokens
      for (const [family, cost] of Object.entries(claudeProject.costByFamily)) {
        const key = family as ClaudeUsageModelFamily
        project.costByFamily[key] = (project.costByFamily[key] ?? 0) + (cost ?? 0)
      }
      for (const [provider, tokens] of Object.entries(claudeProject.tokensByProvider)) {
        const key = provider as UsageProvider
        project.tokensByProvider[key] = (project.tokensByProvider[key] ?? 0) + (tokens ?? 0)
      }
      project.claudeSessions += claudeProject.sessions
      project.prompts += claudeProject.prompts
      project.promptChars += claudeProject.promptChars
      const lastUsed = claudeProject.lastUsedAt ? Date.parse(claudeProject.lastUsedAt) : 0
      if (lastUsed > project.lastUsedMs) project.lastUsedMs = lastUsed
    }

    const dailyTokens: Record<string, Record<string, number>> = {}
    for (const [day, perProject] of Object.entries(base.daily.tokens)) dailyTokens[day] = { ...perProject }

    const allTimeTokens = new Map<string, number>(claudeDetailed?.allTimeTokens ?? [])
    const byProvider: ClaudeUsageResponse['byProvider'] = { ...base.byProvider }
    const providerSessions: Record<UsageProvider, Set<string>> = { claude: new Set(), codex: new Set(), gemini: new Set(), pi: new Set() }
    let spanFrom = base.span?.from ?? null
    let spanTo = base.span?.to ?? null

    for (const { provider, row } of otherRows) {
      const attribution = attribute(row)
      allTimeTokens.set(attribution.id, (allTimeTokens.get(attribution.id) ?? 0) + row.tokens)
      if (spanFrom === null || row.day < spanFrom) spanFrom = row.day
      if (spanTo === null || row.day > spanTo) spanTo = row.day
      if (row.day < request.from || row.day > request.to) continue

      const project = getProject(attribution)
      project.tokens += row.tokens
      project.outputTokens += row.outputTokens
      project.tokensByProvider[provider] = (project.tokensByProvider[provider] ?? 0) + row.tokens
      project.otherSessions.add(`${provider}:${row.sessionId}`)
      if (row.lastTsMs > project.lastUsedMs) project.lastUsedMs = row.lastTsMs
      const dayBucket = (dailyTokens[row.day] ??= {})
      dayBucket[attribution.id] = (dayBucket[attribution.id] ?? 0) + row.tokens

      providerSessions[provider].add(`${attribution.id}|${row.sessionId}`)
      const summary = (byProvider[provider] ??= { tokens: 0, outputTokens: 0, costUsd: 0, sessions: 0 })
      summary.tokens += row.tokens
      summary.outputTokens += row.outputTokens
    }
    for (const provider of ['codex', 'gemini', 'pi'] as const) {
      const summary = byProvider[provider]
      if (summary) summary.sessions = new Set(Array.from(providerSessions[provider], (key) => key.slice(key.indexOf('|') + 1))).size
    }

    const totalTokens = Array.from(projects.values()).reduce((sum, project) => sum + project.tokens, 0)
    const rows: ClaudeUsageProject[] = Array.from(projects.values())
      .map((project) => ({
        id: project.id,
        path: project.path,
        costUsd: project.costUsd,
        share: totalTokens > 0 ? project.tokens / totalTokens : 0,
        tokens: project.tokens,
        outputTokens: project.outputTokens,
        costByFamily: project.costByFamily,
        tokensByProvider: project.tokensByProvider,
        sessions: project.claudeSessions + project.otherSessions.size,
        prompts: project.prompts,
        promptChars: project.promptChars,
        lastUsedAt: project.lastUsedMs > 0 ? new Date(project.lastUsedMs).toISOString() : null,
      }))
      .sort((left, right) => right.tokens - left.tokens || left.id.localeCompare(right.id))

    const totalCostUsd = rows.reduce((sum, row) => sum + row.costUsd, 0)
    const costDays = Object.values(base.daily.cost).filter((bucket) => Object.values(bucket).some((value) => value > 0)).length
    const activeDays = Object.values(dailyTokens).filter((bucket) => Object.values(bucket).some((value) => value > 0)).length
    const top = rows[0]
    // 会话总数：Claude 的数直接加，其余按「来源:会话号」去重
    const otherSessionsInRange = new Set<string>()
    for (const { provider, row } of otherRows) {
      if (row.day >= request.from && row.day <= request.to) otherSessionsInRange.add(`${provider}:${row.sessionId}`)
    }

    return {
      from: request.from,
      to: request.to,
      kpi: {
        totalCostUsd,
        activeDays,
        dailyAverageCostUsd: costDays > 0 ? totalCostUsd / costDays : 0,
        totalTokens,
        outputTokens: rows.reduce((sum, row) => sum + row.outputTokens, 0),
        sessions: base.kpi.sessions + otherSessionsInRange.size,
        projects: rows.length,
        topProject: top?.id ?? null,
        topProjectShare: top ? top.share : 0,
      },
      daily: { ...base.daily, tokens: dailyTokens },
      projects: rows,
      shareBasis: 'tokens',
      byProvider,
      ...piInfo,
      colorOrder: Array.from(allTimeTokens.entries())
        .sort((left, right) => right[1] - left[1] || left[0].localeCompare(right[0]))
        .slice(0, OTHER_PROJECTS_IN_COLOR_ORDER)
        .map(([id]) => id),
      span: spanFrom && spanTo ? { from: spanFrom, to: spanTo } : null,
      scan,
    }
  }

  return {
    /** 请求入口：三路各自按需在后台启动扫描（不等），立刻用已有数据作答（FR-6）。 */
    async get(request: ClaudeUsageRequest) {
      await Promise.all([
        claude.touch(request),
        codex.touch(request.refresh),
        gemini.touch(request.refresh),
      ])
      return query(request)
    },
    query,
  }
}

export type AllUsage = ReturnType<typeof createAllUsage>

let sharedAllUsage: AllUsage | null = null

/** 懒建：账本数据目录要等 Electron 配好 CHILL_VIBE_DATA_DIR 之后才算数（pitfall 77 / 79）。 */
export const getAllUsage = (request: ClaudeUsageRequest) => {
  sharedAllUsage ??= createAllUsage()
  return sharedAllUsage.get(request)
}

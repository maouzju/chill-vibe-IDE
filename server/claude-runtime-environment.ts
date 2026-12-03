import { access } from 'node:fs/promises'
import path from 'node:path'

type ResolveClaudeRuntimeEnvironmentOptions = {
  env?: NodeJS.ProcessEnv
  platform?: NodeJS.Platform
}

const splitPathEntries = (value: string | undefined) =>
  (value ?? '')
    .split(path.delimiter)
    .map((entry) => entry.trim().replace(/^"(.*)"$/, '$1'))
    .filter(Boolean)

const windowsAbsolutePathPattern = /^[A-Za-z]:[\\/]/
const uncPathPattern = /^\\\\/

const isWindowsLikePath = (value: string) =>
  windowsAbsolutePathPattern.test(value) || uncPathPattern.test(value)

const getPathModuleForEntry = (value: string) =>
  isWindowsLikePath(value) ? path.win32 : path.posix

const normalizeCandidatePath = (value: string) => getPathModuleForEntry(value).normalize(value)

const collectPortableGitDriveLetters = (entries: string[]) => {
  const letters = new Set<string>(['C'])

  for (const entry of entries) {
    const match = entry.match(/^([A-Za-z]):[\\/]/)
    if (match?.[1]) {
      letters.add(match[1].toUpperCase())
    }
  }

  return [...letters]
}

const buildPathDerivedCandidates = (entries: string[]) =>
  entries.flatMap((entry) => {
    const pathModule = getPathModuleForEntry(entry)
    const normalized = pathModule.normalize(entry)
    const basename = pathModule.basename(normalized).toLowerCase()

    if (basename === 'bash.exe') {
      return [normalized]
    }

    if (basename === 'bin') {
      return [pathModule.join(normalized, 'bash.exe')]
    }

    if (basename === 'cmd') {
      return [pathModule.join(normalized, '..', 'bin', 'bash.exe')]
    }

    return []
  })

const buildCommonInstallCandidates = (env: NodeJS.ProcessEnv, entries: string[]) => {
  const candidates = [
    env.ProgramFiles ? path.win32.join(env.ProgramFiles, 'Git', 'bin', 'bash.exe') : null,
    env['ProgramFiles(x86)']
      ? path.win32.join(env['ProgramFiles(x86)'], 'Git', 'bin', 'bash.exe')
      : null,
    env.LOCALAPPDATA ? path.win32.join(env.LOCALAPPDATA, 'Programs', 'Git', 'bin', 'bash.exe') : null,
  ]

  for (const driveLetter of collectPortableGitDriveLetters(entries)) {
    candidates.push(`${driveLetter}:\\PortableGit\\bin\\bash.exe`)
  }

  return candidates.filter((candidate): candidate is string => Boolean(candidate))
}

const dedupeWindowsPaths = (paths: string[]) => {
  const seen = new Set<string>()

  return paths.filter((candidate) => {
    const key = normalizeCandidatePath(candidate).toLowerCase()
    if (seen.has(key)) {
      return false
    }

    seen.add(key)
    return true
  })
}

const resolveExistingPath = async (candidates: string[]) => {
  for (const candidate of dedupeWindowsPaths(candidates)) {
    try {
      await access(candidate)
      return normalizeCandidatePath(candidate)
    } catch {
      // Try the next candidate.
    }
  }

  return null
}

// 症状：断网恢复后别的卡都好了，某张卡仍「一直连不上」，自动续传白转近半小时。
// 根因：2026-11-29 现场 + 钉住的 CLI 2.1.322 实测 —— 流式请求中途失败后 CLI 会降级成非流式请求
//   （max_tokens 压到 64000）并在同一轮里重试到底。非流式要等整段回复生成完才回第一个字节，
//   走中转站时约 3 分钟必被掐断：近 7 天 257 次降级只成 68 次，成功的没有一次超过 170 秒；
//   长回合每次必死，9 次重试共 27 分钟。它还绕开断线续传代理的重试（只有流式请求走那条路）。
// 为什么不改成「让代理给非流式请求也加重试」：重试救不了一条注定超时的请求，只会把同一段回复
//   反复生成、反复计费。流式失败后直接报错，由上层断线续传重发流式请求才是通的那条路。
//   Known Pitfalls #498，守卫 tests/provider-routing-runtime.test.ts。
export const claudeStreamingOnlyEnv: Readonly<Record<string, string>> = {
  CLAUDE_CODE_DISABLE_NONSTREAMING_FALLBACK: '1',
}

// 症状：Claude 卡上从来不出现任务清单视图，看着像「有视图但出 bug 不显示」。
// 根因：2026-11-30 拆钉住的 CLI 2.1.322 + 读 init 事件工具表实测 —— CLI 只对老模型（sonnet-4-6、
//   haiku-4-5 等）默认给任务工具，Opus 5.5 这类新模型一个都不给；设了 ENABLE_TODO_TOOLS 后默认
//   给的是新版 TaskCreate/TaskUpdate/TaskList，前端只会渲染 TodoWrite。
// 为什么不改前端去认 TaskCreate：新版工具一次只动一条、要拼全量清单，旧视图直接吃 TodoWrite 的整表。
//   Known Pitfalls #505，守卫 tests/provider-routing-runtime.test.ts。
export const claudeTodoToolsEnv: Readonly<Record<string, string>> = {
  CLAUDE_CODE_ENABLE_TODO_TOOLS: '1',
  CLAUDE_CODE_ENABLE_TASKS: '0',
}

// 症状：卡上满屏「正在核对…/正在确认…」一句一工具的废话汇报，用户以为是中转站在反复重连（2026-12-03）。
// 根因：CLI 2.1.322 的「沉默提醒」对 Fable / Opus 走计时模式（沉默 60 秒就塞一句 The user hasn't heard
//   from you，没有按轮模式的每段 3 次上限），模型被逼着每步报一句。实测隔离配置下不设变量 4 次、设 0 后 0 次。
// 为什么不改成调大 _SECONDS：卡上本来就有实时流式输出和子 agent 面板，用户不需要模型额外汇报。
//   Known Pitfalls #523，守卫 tests/provider-routing-runtime.test.ts。
export const claudeSilentTurnReminderOffEnv: Readonly<Record<string, string>> = {
  CLAUDE_CODE_SILENT_TURN_REMINDER: '0',
}

// 症状：父 agent 一次最多只能同时跑 20 个子 agent，用户要求放开并做成设置项、默认 50（2026-12-02）。
// 根因：拆钉住的 CLI 2.1.322 —— `CLAUDE_CODE_MAX_CONCURRENT_SUBAGENTS ?? 20`，解析规则 int({min:1})，
//   没有「0=不限」，0 / 空串 / 非数字都会被当非法值回落 20。ultracode 档位 CLI 本来就跳过这道闸。
// 为什么不顺手放开 Workflow 的 CLAUDE_CODE_WORKFLOW_MAX_CONCURRENT_AGENTS：那是工作流内部的并发闸，
//   本机中转站 16 并发就限流，放开只会换来成片 429。
//   Known Pitfalls #518，守卫 tests/provider-routing-runtime.test.ts。
export const buildClaudeSubagentConcurrencyEnv = (cap: number): Record<string, string> => ({
  CLAUDE_CODE_MAX_CONCURRENT_SUBAGENTS: String(Math.max(1, Math.round(Number.isFinite(cap) ? cap : 50))),
})

export const resolveClaudeRuntimeEnvironment = async ({
  env = process.env,
  platform = process.platform,
}: ResolveClaudeRuntimeEnvironmentOptions = {}): Promise<NodeJS.ProcessEnv> => {
  if (platform !== 'win32') {
    return env
  }

  const pathEntries = splitPathEntries(env.PATH)
  const candidates = [
    env.CLAUDE_CODE_GIT_BASH_PATH?.trim(),
    env.SHELL?.trim(),
    ...buildPathDerivedCandidates(pathEntries),
    ...buildCommonInstallCandidates(env, pathEntries),
  ].filter((candidate): candidate is string => Boolean(candidate))

  const bashPath = await resolveExistingPath(candidates)
  if (!bashPath) {
    return env
  }

  return {
    ...env,
    CLAUDE_CODE_GIT_BASH_PATH: bashPath,
    SHELL: env.SHELL?.trim() || bashPath,
  }
}

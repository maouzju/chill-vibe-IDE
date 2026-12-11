import { createHash } from 'node:crypto'
import { statSync } from 'node:fs'
import { copyFile, mkdir, readFile, stat } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { getAppDataDir } from './app-paths.js'
import { getClaudeProjectsDirs } from './external-history.js'

import {
  CLAUDE_EMPTY_CONTINUE_PROMPT,
  CLAUDE_EMPTY_CONTINUE_PROMPT_ZH,
} from '../shared/claude-prompt-markers.js'
import { resolveReportedModelLabel } from '../shared/models.js'
import type {
  AppLanguage,
  ChatRequest,
  ProviderTurnUsage,
  StreamActivity,
  StreamAgentEntry,
  StreamAgentsActivity,
  StreamTodoItem,
} from '../shared/schema.js'
import { detectShellAgentDispatch } from './claude-agent-status.js'
import { buildClaudeEditedFiles, extractToolInput, summarizeClaudeToolUse } from './claude-structured-output.js'
import { classifyProviderStreamErrorRecovery } from './provider-stream-recovery.js'

// Gemini CLI headless 运行（docs/specs/gemini-cli-provider）。
// 纯函数部分独立成模块：providers.ts 只负责起进程，参数与 stream-json 事件映射在这里可单测。

// 只读回合用 default：无头模式下 gemini-cli 会把需要审批的 shell / 编辑 / 写文件工具整个排除。
// 粘贴图片：Gemini CLI 在提示词里认 `@路径` 来读文件（含图片，模型是多模态的）；
// 但 @ 只允许读工作区内的目录，附件在应用数据目录里，所以要 --include-directories 放行。
// 路径统一正斜杠，空格用反斜杠转义（CLI 的 @ 语法以空白分词）。
const toGeminiPath = (path: string) => path.replace(/\\/g, '/')

const geminiAttachmentDirectories = (attachmentPaths: string[]) => [
  ...new Set(
    attachmentPaths
      .map((attachmentPath) => toGeminiPath(attachmentPath.trim()))
      .filter(Boolean)
      .map((attachmentPath) => attachmentPath.slice(0, Math.max(attachmentPath.lastIndexOf('/'), 0)))
      .filter(Boolean),
  ),
]

const isPathWithinDirectory = (targetPath: string, rootDir: string) => {
  const resolvedRoot = path.resolve(rootDir)
  const resolvedTarget = path.resolve(targetPath)
  if (process.platform === 'win32') {
    const lowerRoot = resolvedRoot.toLowerCase()
    const lowerTarget = resolvedTarget.toLowerCase()
    return lowerTarget === lowerRoot || lowerTarget.startsWith(lowerRoot + path.sep)
  }
  const relative = path.relative(resolvedRoot, resolvedTarget)
  return relative === '' || (!relative.startsWith(`..${path.sep}`) && relative !== '..' && !path.isAbsolute(relative))
}

// 症状：Gemini 会话里粘贴截图后模型报「当前工具权限无法读取工作区外的截图文件」（2026-11-30 用户反馈）。
// 根因：2026-11-30 实测 gemini-cli 0.24.5——`--include-directories` 在 Config 里只塞进
//   `pendingIncludeDirectories`，消费它的 `useIncludeDirsTrust` 是交互 TUI 的 React hook，无头模式
//   （`nonInteractiveCli.js`）从未消费它；结果 `handleAtCommand` 静默跳过工作区外的 `@路径`，模型转调
//   `read_file` 时又被 workspaceContext 拦住。`read-file.js` 额外放行的唯一目录是 CLI 的 project temp dir
//   （`~/.gemini/tmp/<sha256(path.resolve(workspacePath))>`）。
// 被否决：把截图拷进用户工作区（会污染 git status 甚至被 agent 误提交）；只靠 `--include-directories`
//   （在无头模式实测无效）。暂存到 CLI 自带的项目临时目录，既不污染工作区又能直接被 `read_file` 读取。
export const resolveGeminiProjectTempDir = (
  workspacePath: string,
  homeDir = os.homedir(),
) => {
  const resolvedWorkspace = path.resolve(workspacePath)
  const hash = createHash('sha256').update(resolvedWorkspace).digest('hex')
  const geminiDir = homeDir ? path.join(homeDir, '.gemini') : path.join(os.tmpdir(), '.gemini')
  return path.join(geminiDir, 'tmp', hash)
}

const resolveGeminiHomeDir = (env?: NodeJS.ProcessEnv) => {
  const fromGeminiHome = env?.GEMINI_CLI_HOME?.trim()
  if (fromGeminiHome) return fromGeminiHome
  const configured =
    process.platform === 'win32'
      ? env?.USERPROFILE?.trim() || env?.HOME?.trim()
      : env?.HOME?.trim()
  return configured || os.homedir()
}

const resolveGeminiProjectSlugFromRegistry = async (
  workspacePath: string,
  homeDir: string,
): Promise<string | null> => {
  const registryPath = path.join(homeDir || os.tmpdir(), '.gemini', 'projects.json')
  const raw = await readFile(registryPath, 'utf8').catch(() => null)
  if (!raw) return null
  try {
    const parsed = JSON.parse(raw) as { projects?: Record<string, unknown> }
    if (!parsed || typeof parsed !== 'object' || !parsed.projects || typeof parsed.projects !== 'object') {
      return null
    }
    const resolved = path.resolve(workspacePath)
    const key = process.platform === 'win32' ? resolved.toLowerCase() : resolved
    const slug = parsed.projects[key] ?? parsed.projects[resolved]
    return typeof slug === 'string' && /^[a-z0-9-]+$/.test(slug) ? slug : null
  } catch {
    return null
  }
}

export const stageGeminiAttachmentPaths = async (
  workspacePath: string,
  attachmentPaths: string[],
  options: { homeDir?: string; env?: NodeJS.ProcessEnv; useProjectSlug?: boolean } = {},
): Promise<string[]> => {
  if (attachmentPaths.length === 0 || !workspacePath.trim()) {
    return attachmentPaths
  }
  const homeDir = options.homeDir ?? resolveGeminiHomeDir(options.env)
  // 症状：本机装过 0.72+ 留下 ~/.gemini/projects.json 后，切回 0.24.5 粘贴截图仍被暂存到 tmp/<slug>/attachments，
  // 而 0.24.5 只放行 tmp/<sha256>，read_file 直接报路径越界（2026-12-03 实证）。
  // 做法：调用方按 CLI 版本传 useProjectSlug（0.24.x 传 false 强制走 sha256 目录）。
  const slug =
    options.useProjectSlug === false ? null : await resolveGeminiProjectSlugFromRegistry(workspacePath, homeDir)
  const projectTempDir = slug
    ? path.join(homeDir ? path.join(homeDir, '.gemini') : path.join(os.tmpdir(), '.gemini'), 'tmp', slug)
    : resolveGeminiProjectTempDir(workspacePath, homeDir)
  const stagingDir = path.join(projectTempDir, 'attachments')
  let ensuredStagingDir = false

  return Promise.all(
    attachmentPaths.map(async (sourcePath) => {
      const trimmed = sourcePath.trim()
      if (!trimmed || isPathWithinDirectory(trimmed, workspacePath) || isPathWithinDirectory(trimmed, stagingDir)) {
        return sourcePath
      }
      try {
        const sourceStat = await stat(trimmed)
        if (!sourceStat.isFile()) {
          return sourcePath
        }
        if (!ensuredStagingDir) {
          await mkdir(stagingDir, { recursive: true })
          ensuredStagingDir = true
        }
        const ext = path.extname(trimmed)
        const base = path.basename(trimmed, ext).replace(/[^\w.-]/g, '_').slice(0, 64) || 'attachment'
        const pathHash = createHash('sha256').update(trimmed).digest('hex').slice(0, 12)
        const targetPath = path.join(stagingDir, `${base}-${pathHash}${ext}`)
        const existing = await stat(targetPath).catch(() => null)
        if (!existing || existing.size !== sourceStat.size || existing.mtimeMs < sourceStat.mtimeMs) {
          await copyFile(trimmed, targetPath)
        }
        return targetPath
      } catch {
        return sourcePath
      }
    }),
  )
}

// 症状（2026-12-09）：Gemini 卡查 server.log / ~/.claude 转录时回「当前环境无法访问你的本地代码库与会话日志」。
// 根因：gemini-cli 的 read_file 只放行工作区与项目临时目录（错误原文 `Path not in workspace ...`），
//   这两类文件都在工作区外；以前靠 run_shell_command 绕过，模型这次只用了 read_file 就直接放弃。
// 做法：把应用日志目录与 Claude 转录目录一起塞进 `--include-directories`（0.72.0 实测对 read_file 生效）。
// 被否决：放行整个数据目录——state.json 里有 providerProfiles.apiKey；只放日志子目录，够用且不泄露密钥。
export const resolveGeminiReadableDirectories = (
  options: {
    dataDir?: string
    claudeProjectsDirs?: string[]
    isDirectory?: (candidate: string) => boolean
  } = {},
): string[] => {
  const dataDir = options.dataDir ?? getAppDataDir()
  const claudeProjectsDirs = options.claudeProjectsDirs ?? getClaudeProjectsDirs()
  const isDirectory =
    options.isDirectory ??
    ((candidate: string) => {
      try {
        return statSync(candidate).isDirectory()
      } catch {
        return false
      }
    })
  return [...new Set([path.join(dataDir, 'logs'), ...claudeProjectsDirs])].filter(isDirectory)
}

export const buildGeminiArgs = (
  request: Pick<ChatRequest, 'model' | 'sessionId' | 'readOnly'>,
  attachmentPaths: string[] = [],
  extraIncludeDirectories: string[] = [],
) => {
  const args = [
    '--output-format',
    'stream-json',
    '--approval-mode',
    request.readOnly === true ? 'default' : 'yolo',
  ]
  const includeDirectories = [
    ...new Set([
      ...geminiAttachmentDirectories(attachmentPaths),
      ...extraIncludeDirectories.map((dir) => toGeminiPath(dir.trim())).filter(Boolean),
    ]),
  ]
  if (includeDirectories.length > 0) {
    args.push('--include-directories', includeDirectories.join(','))
  }
  const model = request.model?.trim()
  if (model) {
    args.push('--model', model)
  }
  const sessionId = request.sessionId?.trim()
  if (sessionId) {
    args.push('--resume', sessionId)
  }
  return args
}

// Gemini CLI 没有 append-system-prompt 参数；GEMINI_SYSTEM_MD 会整段替换内置提示词（连工具说明一起丢），
// 所以系统提示词作为前导块拼进 stdin。续聊（--resume）时 CLI 已带着历史，不重复注入。
//
// 症状：Gemini 卡报「No input provided via stdin. Input can be provided by piping data into gemini…」。
// 根因：2026-11-26 实证——已有会话的卡上空发送（续聊不注入系统提示词）时 stdin 是空串，
//   gemini-cli 0.24.5 在 `if (!input)` 处以退出码 42 直接退出，连会话文件都不写。
// 被否决：只在有 sessionId 时兜底（像 getClaudePrompt）——新会话空发送只剩系统提示词块，
//   模型拿不到任何用户输入；这里的不变量是「stdin 里一定有一句用户的话」。
export const buildGeminiPrompt = (
  request: Pick<ChatRequest, 'prompt' | 'systemPrompt' | 'sessionId'> &
    Partial<Pick<ChatRequest, 'language'>> & {
      /** 续聊时补带的约定更新（server/agent-convention-sync.ts）；新会话忽略，首回合系统提示里已经有。 */
      resumeInstructions?: string | null
    },
  attachmentPaths: string[] = [],
) => {
  const refs = attachmentPaths
    .map((path) => toGeminiPath(path.trim()).replace(/ /g, '\\ '))
    .filter(Boolean)
    .map((path) => `@${path}`)
  const userPrompt =
    request.prompt.trim() || refs.length > 0
      ? request.prompt
      : request.language === 'en'
        ? CLAUDE_EMPTY_CONTINUE_PROMPT
        : CLAUDE_EMPTY_CONTINUE_PROMPT_ZH
  const prompt = refs.length > 0 ? `${userPrompt}\n\n${refs.join('\n')}` : userPrompt
  if (request.sessionId?.trim()) {
    const resumeInstructions = request.resumeInstructions?.trim()
    return resumeInstructions
      ? `<system_instructions>\n${resumeInstructions}\n</system_instructions>\n\n${prompt}`
      : prompt
  }
  const systemPrompt = request.systemPrompt.trim()
  if (!systemPrompt) {
    return prompt
  }
  return `<system_instructions>\n${systemPrompt}\n</system_instructions>\n\n${prompt}`
}

// 症状：Gemini 卡红出 `[API Error: Resource not found]` 等中转站瞬时错后停在终态，要等前端慢节奏
//   兜底续传（几分钟起）或用户手点，看着像「重开后一直卡着」（2026-11-30 截图）。
// 根因：Gemini 解析器报错时不带续传分类，服务端从没把任何 Gemini 错误标成可续传；Claude / Codex
//   路径都在出错处跑 classifyProviderStreamErrorRecovery。
// 被否决：在解析器里逐条手判——续传名单、敏感词 / 被屏蔽会话等护栏要和其它 provider 共用一份。
export const classifyGeminiErrorRecovery = (sessionId: string | undefined, message: string) =>
  classifyProviderStreamErrorRecovery({ sessionId }, message)

// 症状（2026-12-03）：Gemini 保留 user-interrupt 后的 sessionId 时，若首轮在发完 init 尚未落盘
//   即被打断，下一次 --resume 会以 exit 42 报 Invalid session identifier / No previous sessions found。
// 做法：识别 gemini-cli 恢复不到会话文件的报错，由 launchGeminiRun 去掉 --resume 自动重开新会话。
export const isGeminiStaleResumedSession = (message: string) => {
  const normalized = message.toLowerCase()
  return (
    normalized.includes('invalid session identifier') ||
    normalized.includes('no previous sessions found') ||
    normalized.includes('error resuming session') ||
    (
      normalized.includes('session') &&
      normalized.includes('not found') &&
      !normalized.includes('resource not found')
    )
  )
}

type GeminiSink = {
  onSession: (sessionId: string) => void
  onDelta: (content: string, itemId?: string) => void
  onLog: (message: string) => void
  onActivity: (activity: StreamActivity) => void
  onDone: (payload?: { usage?: ProviderTurnUsage }) => void
  onError: (message: string) => void
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const readString = (record: Record<string, unknown>, key: string) =>
  typeof record[key] === 'string' ? (record[key] as string) : ''

const readNumber = (record: Record<string, unknown>, key: string) =>
  typeof record[key] === 'number' && Number.isFinite(record[key]) ? (record[key] as number) : undefined

const describeToolCall = (toolName: string, parameters: unknown) => {
  if (isRecord(parameters) && typeof parameters.command === 'string') {
    return parameters.command
  }
  const serialized = parameters === undefined ? '' : JSON.stringify(parameters)
  const detail = serialized && serialized !== '{}' ? ` ${serialized.length > 240 ? `${serialized.slice(0, 240)}...` : serialized}` : ''
  return `${toolName || 'tool'}${detail}`
}

// CLI 启动时往 stderr 打的提示行不是错误，别让它们挤进失败摘要。
// 「Invalid hook event name: enabled/disabled/notifications」是 CLI 0.24.5 自己的告警：它把 hooks 下的
// 开关键也当事件名遍历（hookRegistry.processHooksConfiguration），钩子照常注册，与报错无关。
const isGeminiStderrNoise = (line: string) =>
  /^YOLO mode is enabled/i.test(line) ||
  /^Shell cwd was reset/i.test(line) ||
  /^Loaded cached credentials/i.test(line) ||
  /^Invalid hook event name:/i.test(line) ||
  /^Hook registry initialized/i.test(line)

// CLI 没登录/没配 key 时的固定文案；给它补一句人话怎么登录。
const isGeminiAuthMissing = (text: string) => /please set an auth method/i.test(text)

// CLI 把上游报错包成「[API Error: {"error":{"message":"<再一层 JSON>"}}]」，最内层 message 才是人话。
const parseJsonLoose = (text: string): unknown => {
  try {
    return JSON.parse(text)
  } catch {
    return undefined
  }
}

const unwrapGeminiApiError = (raw: string, depth = 0): string => {
  const start = raw.indexOf('{')
  const end = raw.lastIndexOf('}')
  if (depth > 4 || start < 0 || end <= start) {
    return raw.trim()
  }
  const parsed = parseJsonLoose(raw.slice(start, end + 1))
  const error = isRecord(parsed) && isRecord(parsed.error) ? parsed.error : undefined
  const message = error ? readString(error, 'message') : ''
  if (!error || !message) {
    return raw.trim()
  }
  const nested = unwrapGeminiApiError(message, depth + 1)
  if (nested !== message.trim()) {
    return nested
  }
  const code = readNumber(error, 'code')
  const status = readString(error, 'status')
  const suffix = [code, status].filter((part) => part !== undefined && part !== '').join(' ')
  return suffix && depth > 0 ? `${message} (${suffix})` : message
}

const isStackTraceLine = (line: string) => /^at\s/.test(line)

// 症状：Gemini 卡改文件只显示一串「终端 Write_File 命令」，看不到改动卡片（2026-11-29 用户截图）。
// 根因：解析器把 stream-json 的每个 tool_use 都当 shell 命令发 command 活动。
// 做法：按 gemini-cli 0.24.5 的工具名翻成 Claude 同义工具，复用 Claude 那套改动 / 工具 / 待办渲染；
//   只有 run_shell_command 和不认识的工具才走终端命令。改动等 tool_result 成功才发，失败按失败命令显示。
const geminiToolAliases: Record<string, string> = {
  read_file: 'Read',
  read_many_files: 'Read',
  glob: 'Glob',
  search_file_content: 'Grep',
  list_directory: 'Glob',
  web_fetch: 'WebFetch',
  google_web_search: 'WebSearch',
}

const readParamString = (params: Record<string, unknown>, ...keys: string[]) => {
  for (const key of keys) {
    const value = params[key]
    if (typeof value === 'string' && value) return value
  }
  return undefined
}

// gemini-cli 的 read_file 用 start_line/end_line（1 起、含两端）；offset/limit 是 Claude 的叫法，留作兜底。
const geminiLineRange = (params: Record<string, unknown>): { start: number; end?: number } | undefined => {
  const startLine = typeof params.start_line === 'number' ? params.start_line : undefined
  const endLine = typeof params.end_line === 'number' ? params.end_line : undefined
  if (startLine !== undefined) {
    const start = Math.max(1, Math.trunc(startLine))
    return { start, end: endLine !== undefined ? Math.max(start, Math.trunc(endLine)) : undefined }
  }
  const offset = typeof params.offset === 'number' ? params.offset : undefined
  if (offset === undefined) return undefined
  const limit = typeof params.limit === 'number' ? params.limit : undefined
  const start = Math.max(1, Math.trunc(offset) + 1)
  return { start, end: limit !== undefined && limit > 0 ? start + Math.trunc(limit) - 1 : undefined }
}

// 把 Gemini 的参数名换成 Claude 同义工具的参数名，好让摘要 / 详情一致。
// 症状（2026-12-11 用户截图）：同一回合分段读 engine.js 9 次，界面每行都只写「读取 engine.js」，看着像死循环。
// 根因：这里只认 Claude 的 offset/limit，gemini-cli 0.72.0 实际只传 start_line/end_line，行号永远 undefined。
const toClaudeToolInput = (geminiTool: string, params: Record<string, unknown>): Record<string, unknown> => {
  switch (geminiTool) {
    case 'read_file': {
      const range = geminiLineRange(params)
      return {
        file_path: readParamString(params, 'file_path', 'absolute_path', 'path'),
        offset: range ? range.start - 1 : params.offset,
        limit: range?.end !== undefined ? range.end - range.start + 1 : params.limit,
      }
    }
    case 'read_many_files': {
      // gemini-cli 0.24.5 把路径列表放在 include；paths 是旧名，留作兜底。
      const rawPaths = Array.isArray(params.include) ? params.include : params.paths
      const paths = Array.isArray(rawPaths) ? rawPaths.filter((entry) => typeof entry === 'string') : []
      return { file_path: paths.length === 1 ? paths[0] : paths.join(', ') }
    }
    case 'glob':
      return { pattern: readParamString(params, 'pattern'), path: readParamString(params, 'dir_path', 'path') }
    case 'list_directory':
      return { pattern: readParamString(params, 'dir_path', 'path') ?? '.', path: readParamString(params, 'dir_path', 'path') }
    case 'search_file_content':
      return {
        pattern: readParamString(params, 'pattern'),
        glob: readParamString(params, 'include'),
        path: readParamString(params, 'dir_path', 'path'),
      }
    case 'web_fetch':
      return { url: readParamString(params, 'url', 'prompt') }
    case 'google_web_search':
      return { query: readParamString(params, 'query') }
    default:
      return params
  }
}

const buildGeminiEditedFiles = (toolName: string, params: Record<string, unknown>) => {
  const filePath = readParamString(params, 'file_path', 'absolute_path', 'path')
  if (!filePath) return []
  if (toolName === 'write_file') {
    return buildClaudeEditedFiles('Write', { file_path: filePath, content: params.content })
  }
  if (toolName === 'replace') {
    return buildClaudeEditedFiles('Edit', {
      file_path: filePath,
      old_string: params.old_string,
      new_string: params.new_string,
    })
  }
  return []
}

const geminiTodoStatuses = new Set(['pending', 'in_progress', 'completed'])

const parseGeminiTodos = (params: Record<string, unknown>): StreamTodoItem[] | null => {
  if (!Array.isArray(params.todos)) return null
  return params.todos.flatMap((entry, index): StreamTodoItem[] => {
    if (!isRecord(entry)) return []
    const content = readParamString(entry, 'description', 'content')?.trim()
    if (!content) return []
    const rawStatus = readString(entry, 'status')
    // cancelled 在界面上没有对应状态，算作已结束。
    const status = geminiTodoStatuses.has(rawStatus)
      ? (rawStatus as StreamTodoItem['status'])
      : rawStatus === 'cancelled'
        ? 'completed'
        : 'pending'
    return [{ id: `todo-${index + 1}`, content, status }]
  })
}

// 症状：Gemini 卡反复读同几段代码，一跑两个多小时、几百次工具调用，直到手动停（2026-12-02 截图）。
// 根因：中转站不回 thoughtSignature，模型退化成无思考工具循环、在几处之间轮流 read_file；CLI 自带检测
//   只认「连续相同调用」，认不出轮流读。全量会话实测：正常回合同一调用最多重复 9 次，出事回合 18~74 次。
// 做法：同一回合内一模一样的调用（工具名+参数）到第 12 次就停进程、按正常收尾。被否决：报错收尾——
//   终态报错会被兜底续传接着跑，又进同一个循环；成功改过文件后重读是正当的，所以计数清零。
export const GEMINI_REPEATED_TOOL_CALL_LIMIT = 12

// read_file 摘要在末尾补「第 N-M 行」：分段读大文件时每行都只写文件名，看着像在反复读同一个文件。
const withReadLineRange = (
  language: AppLanguage,
  toolName: string,
  params: Record<string, unknown>,
  summary: string,
) => {
  const range = toolName === 'read_file' ? geminiLineRange(params) : undefined
  if (!range) return summary
  const label = range.end !== undefined ? `${range.start}-${range.end}` : `${range.start}`
  return language === 'en' ? `${summary}, lines ${label}` : `${summary} 第 ${label} 行`
}

const describeLoopedCall = (language: AppLanguage, toolName: string, params: Record<string, unknown>) => {
  const alias = geminiToolAliases[toolName]
  if (!alias) return describeToolCall(toolName, params)
  const summary = summarizeClaudeToolUse(language, alias, toClaudeToolInput(toolName, params))
  return withReadLineRange(language, toolName, params, summary)
}

const formatLoopGuardMessage = (language: AppLanguage, call: string, count: number) =>
  language === 'en'
    ? `Stopped automatically: Gemini repeated the same call ${count} times in this turn (${call}) and looks stuck in a loop. Rephrase the request or switch this card to another model.`
    : `已自动停下：Gemini 这一轮把同一个操作重复了 ${count} 次（${call}），像是在原地打转。可以换个说法重新提，或把这张卡换成别的模型。`

// 症状：Gemini 卡「胡言乱语」，正文里满是「[Tool result for run_shell_command]: Command: … Exit Code: 0」
//   「[Assistant]:」，最后写「已解决」（2026-12-04 用户截图）。
// 根因：出事的第三方中转站把工具调用历史压平成纯文本再喂给模型（2026-12-04 实测：同一请求 prompt token
//   翻倍，模型能逐字复述出「[Tool result for read_file]:」「[Assistant]:」这两个标签；换一家中转站 10/10 无），
//   gemini-4-neon 照着这个格式在正文里自己续写整段对话：
//   一条 62K 字回复 0 个真工具调用、伪造 7 段执行结果（测试全过、截图全白），核对仓库一行没改。
// 做法：正文行首出现「[Tool result for <工具名>]:」即判定编造，截掉之后的内容、打日志、按正常收尾、停进程
//   （同防空转护栏：报错会被兜底续传接着跑）。只认行首+工具名+冒号，正文里用反引号举例不会误伤。
const FABRICATED_TOOL_RESULT_MARKER = '[Tool result for '
const FABRICATED_TOOL_RESULT_PATTERN = /(^|\n)\[Tool result for ([A-Za-z_][\w.-]*)\]:/

const formatFabricatedToolResultMessage = (language: AppLanguage, toolName: string) =>
  language === 'en'
    ? `Stopped automatically: Gemini did not actually run any tool — it wrote a made-up "tool result" (${toolName}) into its reply, so this turn's conclusions can't be trusted. The relay most likely flattens tool history into plain text, which the model then imitates; switch Gemini to another relay or switch this card to another model.`
    : `已自动停下：Gemini 没有真的运行工具，而是在回复里自己编造了一段「执行结果」（${toolName}），这一轮的结论不可信。多半是中转站把工具调用记录压成了纯文本、模型照着续写，建议把 Gemini 换到别的中转站，或把这张卡换成别的模型。`

// 症状：Gemini 卡用自带子 agent（codebase_investigator 等）时子 agent 面板什么都不显示，
//   只多一条「delegate_to_agent {…}」终端命令（2026-12-04 用户反馈）。
// 根因：stream-json 把子 agent 当普通 tool_use/tool_result 上报，解析器只认 shell 派发的 agent CLI。
//   三代工具名都要认：0.24.x `delegate_to_agent {agent_name, objective}`；上游现行 `invoke_agent {agent_name, prompt}`；
//   中间版本把每个子 agent 直接注册成同名工具（SubagentToolWrapper）。stream-json 不给子 agent 中间进度，只能给起止。
const geminiAgentDispatchTools = new Set(['delegate_to_agent', 'invoke_agent'])
const geminiBuiltInAgentTools = new Set([
  'codebase_investigator',
  'cli_help',
  'generalist',
  'introspection_agent',
  'browser_agent',
  'skill_extraction_agent',
])

const readGeminiNativeAgentCall = (toolName: string, params: Record<string, unknown>) => {
  const firstString = (record: Record<string, unknown>, keys: string[]) => {
    for (const key of keys) {
      const value = record[key]
      if (typeof value === 'string' && value.trim()) return value.trim()
    }
    return ''
  }
  const briefKeys = ['objective', 'prompt', 'query', 'question', 'task', 'request']
  if (geminiAgentDispatchTools.has(toolName)) {
    const name = firstString(params, ['agent_name', 'agentName', 'name'])
    if (!name) return undefined
    const brief = firstString(params, briefKeys)
    return { name, brief: brief.slice(0, 200) }
  }
  if (geminiBuiltInAgentTools.has(toolName)) {
    const brief = firstString(params, briefKeys)
      || Object.values(params).find((value): value is string => typeof value === 'string' && value.trim() !== '')?.trim()
      || ''
    return { name: toolName, brief: brief.slice(0, 200) }
  }
  return undefined
}

export const createGeminiStreamParser = (
  sink: GeminiSink,
  options: {
    formatExit?: (code: number | null) => string
    describeAuthMissing?: (raw: string) => string
    language?: AppLanguage
    // 防空转护栏触发时调用：停掉 CLI 进程（解析器已按正常收尾结算，进程退出码不再影响结果）。
    onLoopAbort?: () => void
  } = {},
) => {
  const language = options.language ?? 'zh-CN'
  let settled = false
  let sawOutput = false
  const repeatedCalls = new Map<string, number>()
  const stderrLines: string[] = []
  const tools = new Map<string, string>()
  const pendingEdits = new Map<string, { toolName: string; params: Record<string, unknown> }>()
  // 只读工具在 tool_use 时就发成「完成」的 tool 活动（schema 里 tool 只有 completed）；记下来，
  // 结果报错时用同一 itemId 换成失败命令，否则读失败也显示成成功的 Read。
  const readOnlyTools = new Map<string, { toolName: string; params: Record<string, unknown> }>()
  const shellAgents = new Map<string, StreamAgentEntry>()
  const nativeAgentCalls = new Set<string>()

  const publishShellAgents = () => {
    if (shellAgents.size === 0) {
      return
    }
    const agents = Array.from(shellAgents.values())
    const activity: StreamAgentsActivity = {
      itemId: 'agent-status:gemini',
      kind: 'agents',
      status: 'completed',
      view: 'status',
      agents,
    }
    sink.onActivity(activity)
  }

  const settleRunningShellAgents = (finalStatus: 'completed' | 'interrupted' | 'errored') => {
    let changed = false
    for (const [id, entry] of shellAgents) {
      if (entry.status === 'running') {
        shellAgents.set(id, { ...entry, status: finalStatus })
        changed = true
      }
    }
    if (changed) {
      publishShellAgents()
    }
  }

  // 正文行首可能是编造标记的半截（分块边界切在「[Tool result for run_」），先扣住不发，等下一块再判。
  let heldText = ''
  let emittedAtLineStart = true
  const flushHeldText = () => {
    if (!heldText) return
    sink.onDelta(heldText)
    emittedAtLineStart = heldText.endsWith('\n')
    heldText = ''
  }
  const emitAssistantText = (content: string) => {
    const combined = heldText + content
    heldText = ''
    const probe = (emittedAtLineStart ? '\n' : '') + combined
    const match = FABRICATED_TOOL_RESULT_PATTERN.exec(probe)
    if (match) {
      const cut = match.index + match[1].length - (emittedAtLineStart ? 1 : 0)
      const before = combined.slice(0, Math.max(0, cut))
      if (before.trim()) sink.onDelta(before)
      sink.onLog(formatFabricatedToolResultMessage(language, match[2]))
      settle(() => sink.onDone(), 'interrupted')
      options.onLoopAbort?.()
      return
    }
    const lastBreak = combined.lastIndexOf('\n')
    const tailStart = lastBreak >= 0 ? lastBreak + 1 : emittedAtLineStart ? 0 : -1
    let emit = combined
    if (tailStart >= 0) {
      const tail = combined.slice(tailStart)
      const mayBeMarker = tail.length > 0 && tail.length < 120 && !tail.includes(']')
        && (FABRICATED_TOOL_RESULT_MARKER.startsWith(tail) || tail.startsWith(FABRICATED_TOOL_RESULT_MARKER))
      if (mayBeMarker) {
        heldText = tail
        emit = combined.slice(0, tailStart)
      }
    }
    if (emit) {
      sink.onDelta(emit)
      emittedAtLineStart = emit.endsWith('\n')
    }
  }

  const settle = (finish: () => void, agentFinalStatus: 'completed' | 'interrupted' | 'errored' = 'completed') => {
    if (settled) {
      return
    }
    settled = true
    flushHeldText()
    settleRunningShellAgents(agentFinalStatus)
    finish()
  }

  const handleEvent = (event: Record<string, unknown>) => {
    switch (event.type) {
      case 'init': {
        const sessionId = readString(event, 'session_id').trim()
        if (sessionId) {
          sink.onSession(sessionId)
        }
        return
      }
      case 'message': {
        const content = readString(event, 'content')
        if (event.role === 'assistant' && content && !settled) {
          sawOutput = true
          emitAssistantText(content)
        }
        return
      }
      case 'tool_use': {
        sawOutput = true
        flushHeldText()
        const itemId = readString(event, 'tool_id') || `gemini-tool-${tools.size + pendingEdits.size + 1}`
        const toolName = readString(event, 'tool_name')
        const params = isRecord(event.parameters) ? event.parameters : {}
        const callKey = `${toolName}\u0000${JSON.stringify(params)}`
        const repeats = (repeatedCalls.get(callKey) ?? 0) + 1
        repeatedCalls.set(callKey, repeats)
        if (repeats >= GEMINI_REPEATED_TOOL_CALL_LIMIT) {
          sink.onLog(formatLoopGuardMessage(language, describeLoopedCall(language, toolName, params), repeats))
          settle(() => sink.onDone(), 'interrupted')
          options.onLoopAbort?.()
          return
        }
        if (toolName === 'write_file' || toolName === 'replace') {
          pendingEdits.set(itemId, { toolName, params })
          return
        }
        if (toolName === 'write_todos') {
          const items = parseGeminiTodos(params)
          if (items) {
            sink.onActivity({ itemId, kind: 'todo', status: 'completed', items })
            return
          }
        }
        const nativeAgent = readGeminiNativeAgentCall(toolName, params)
        if (nativeAgent) {
          nativeAgentCalls.add(itemId)
          shellAgents.set(itemId, {
            threadId: `gemini-agent:${itemId}`,
            nickname: nativeAgent.name,
            role: 'Gemini',
            status: 'running',
            ...(nativeAgent.brief ? { activity: [nativeAgent.brief] } : { activity: [] }),
          })
          publishShellAgents()
          return
        }
        const alias = geminiToolAliases[toolName]
        if (alias) {
          const input = toClaudeToolInput(toolName, params)
          const toolInput = extractToolInput(alias, input)
          readOnlyTools.set(itemId, { toolName, params })
          sink.onActivity({
            itemId,
            kind: 'tool',
            status: 'completed',
            toolName: alias,
            summary: withReadLineRange(language, toolName, params, summarizeClaudeToolUse(language, alias, input)),
            ...(toolInput ? { toolInput } : {}),
          })
          return
        }
        const command = describeToolCall(toolName, event.parameters)
        tools.set(itemId, command)
        sink.onActivity({ itemId, kind: 'command', status: 'in_progress', command, output: '', exitCode: null })
        if (toolName === 'run_shell_command') {
          const dispatch = detectShellAgentDispatch(command)
          if (dispatch) {
            const label = command.trim().slice(0, 120)
            const modelLabel = dispatch.model ? resolveReportedModelLabel(dispatch.model) : undefined
            shellAgents.set(itemId, {
              threadId: `shell:${itemId}`,
              nickname: dispatch.title ?? dispatch.role,
              role: dispatch.role,
              status: 'running',
              ...(modelLabel ? { model: modelLabel } : {}),
              activity: [label],
            })
            publishShellAgents()
          }
        }
        return
      }
      case 'tool_result': {
        const itemId = readString(event, 'tool_id')
        if (!itemId) {
          return
        }
        const failed = event.status !== 'success'
        const errorMessage = isRecord(event.error) ? readString(event.error, 'message') : ''
        const edit = pendingEdits.get(itemId)
        if (edit) {
          pendingEdits.delete(itemId)
          if (!failed) {
            repeatedCalls.clear()
          }
          const files = failed ? [] : buildGeminiEditedFiles(edit.toolName, edit.params)
          if (files.length > 0) {
            sink.onActivity({ itemId, kind: 'edits', status: 'completed', files })
          } else {
            sink.onActivity({
              itemId,
              kind: 'command',
              status: failed ? 'failed' : 'completed',
              command: describeToolCall(edit.toolName, { file_path: edit.params.file_path }),
              output: readString(event, 'output') || errorMessage,
              exitCode: failed ? 1 : 0,
            })
          }
          return
        }
        // 只读类工具已作为 tool 活动发完：成功的结果不再补一条终端命令，失败的换成失败命令。
        const readOnly = readOnlyTools.get(itemId)
        if (readOnly) {
          readOnlyTools.delete(itemId)
          if (failed) {
            sink.onActivity({
              itemId,
              kind: 'command',
              status: 'failed',
              command: describeToolCall(readOnly.toolName, readOnly.params),
              output: errorMessage || readString(event, 'output'),
              exitCode: 1,
            })
          }
          return
        }
        if (nativeAgentCalls.has(itemId)) {
          nativeAgentCalls.delete(itemId)
          const agent = shellAgents.get(itemId)
          const message = (failed ? errorMessage || readString(event, 'output') : readString(event, 'output') || errorMessage).trim()
          if (agent) {
            shellAgents.set(itemId, {
              ...agent,
              status: failed ? 'errored' : 'completed',
              ...(message ? { message: message.slice(0, 300) } : {}),
            })
            publishShellAgents()
          }
          return
        }
        if (!tools.has(itemId)) {
          return
        }
        const output = readString(event, 'output') || errorMessage
        sink.onActivity({
          itemId,
          kind: 'command',
          status: failed ? 'failed' : 'completed',
          command: tools.get(itemId) ?? itemId,
          output,
          exitCode: failed ? 1 : 0,
        })
        const trackedAgent = shellAgents.get(itemId)
        if (trackedAgent) {
          shellAgents.set(itemId, {
            ...trackedAgent,
            status: failed ? 'errored' : 'completed',
            ...(output.trim() ? { message: output.trim().slice(0, 300) } : {}),
          })
          publishShellAgents()
        }
        return
      }
      case 'error': {
        const message = readString(event, 'message')
        if (message) {
          sink.onLog(message)
        }
        return
      }
      case 'result': {
        if (event.status === 'success') {
          const stats = isRecord(event.stats) ? event.stats : {}
          const inputTokens = readNumber(stats, 'input_tokens')
          const outputTokens = readNumber(stats, 'output_tokens')
          const cached = readNumber(stats, 'cached')
          const usage: ProviderTurnUsage | undefined =
            inputTokens === undefined && outputTokens === undefined
              ? undefined
              : {
                  used: inputTokens ?? 0,
                  ...(inputTokens !== undefined ? { inputTokens } : {}),
                  ...(outputTokens !== undefined ? { outputTokens } : {}),
                  ...(cached !== undefined ? { cacheReadTokens: cached } : {}),
                }
          settle(() => sink.onDone(usage ? { usage } : undefined))
          return
        }
        const error = isRecord(event.error) ? event.error : {}
        const rawMessage = readString(error, 'message') || readString(event, 'message')
        const message = rawMessage ? unwrapGeminiApiError(rawMessage) : 'Gemini CLI reported an error.'
        settle(() => sink.onError(message), 'interrupted')
        return
      }
      default:
    }
  }

  const getDiagnostics = () => {
    const apiLine = [...stderrLines].reverse().find((line) => /ApiError:|\[API Error:/.test(line))
    return apiLine
      ? unwrapGeminiApiError(apiLine.slice(apiLine.search(/ApiError:|\[API Error:/)))
      : stderrLines.filter((line) => !isStackTraceLine(line)).slice(-6).join('\n')
  }

  return {
    handleLine: (line: string) => {
      const trimmed = line.trim()
      if (!trimmed || settled) {
        return
      }
      let event: unknown
      try {
        event = JSON.parse(trimmed)
      } catch {
        return
      }
      if (isRecord(event)) {
        handleEvent(event)
      }
    },
    handleStderrLine: (line: string) => {
      const trimmed = line.trim()
      if (trimmed && !isGeminiStderrNoise(trimmed)) {
        stderrLines.push(trimmed)
      }
    },
    handleProcessClosed: (code: number | null) => {
      if (code === 0) {
        settle(() => sink.onDone())
        return
      }
      const diagnostics = getDiagnostics()
      if (diagnostics && options.describeAuthMissing && isGeminiAuthMissing(diagnostics)) {
        const described = options.describeAuthMissing(diagnostics)
        settle(() => sink.onError(described), 'interrupted')
        return
      }
      settle(
        () =>
          sink.onError(diagnostics || options.formatExit?.(code) || `Gemini CLI exited with code ${code ?? 'unknown'}.`),
        'interrupted',
      )
    },
    handleSpawnError: (error: Error) => {
      settle(() => sink.onError(error.message), 'interrupted')
    },
    cancel: () => {
      settled = true
    },
    getDiagnostics,
    sawStreamOutput: () => sawOutput,
    settled: () => settled,
  }
}

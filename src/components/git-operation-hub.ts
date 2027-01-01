import { projectProfileId } from '../../shared/default-state'
import {
  commitGitChanges as apiCommitGitChanges,
  fetchGitStatus as apiFetchGitStatus,
  flashWindowOnce as apiFlashWindowOnce,
  openChatStream as apiOpenChatStream,
  pullGitChanges as apiPullGitChanges,
  pushGitChanges as apiPushGitChanges,
  requestChat as apiRequestChat,
  setGitStage as apiSetGitStage,
  stopChat as apiStopChat,
} from '../api'
import type { AppLanguage, GitStatus, ModelPromptRule, Provider } from '../../shared/schema'
import {
  buildCodexChatRequestOverrides,
  defaultCodexChatSettings,
  type CodexChatSettings,
} from '../../shared/codex-chat-settings'
import { getGitLocaleText } from '../../shared/i18n'
import { inferProviderFromModel, resolveSlashModel } from '../../shared/models'
import { getReasoningOptions, normalizeReasoningEffortForModel } from '../../shared/reasoning'
import { buildSystemPromptForModel } from '../../shared/system-prompt'
import { errorMessage } from './git-utils'
import {
  getGitAgentAnalysisTimeouts,
  refreshGitAgentAnalysisTimeout,
} from './git-agent-stream'
import {
  buildAnalysisPrompt,
  parseAnalysisResult,
  scopeStrategyCommitPaths,
  type AnalysisResult,
  type CommitStrategy,
} from './git-agent-panel-utils'
import { getGitChangesSinceLastSnapshot, rememberGitChangeSnapshot } from './git-change-tracker'

// Git 卡片的长操作（AI 分析、策略执行、pull/push 同步、快速提交）必须在组件外存活：
// 卡片被拖到别的 pane / 列会 unmount 整个组件树，任何存在组件本地 state 里的进行中
// 状态都会被重置，挂在组件 cleanup 上的流也会被误关。这个 hub 按 workspacePath 持有
// 操作生命周期，组件只负责订阅渲染，unmount 不中断操作，remount 直接恢复画面。

export type GitAgentPhase =
  | { kind: 'idle' }
  | { kind: 'analyzing'; streamId: string }
  | { kind: 'result'; data: AnalysisResult }
  | { kind: 'executing'; strategyIndex: number; progress: string }
  | { kind: 'done'; success: boolean; message: string }
  | { kind: 'error'; message: string }

// 同步成功没有 `done` 态：push 一成功面板就收起，结果只以自动消失的飘字呈现
// （SPEC docs/specs/git-sync-success-toast）。error 仍然留面板，因为失败要用户决策。
export type GitSyncStep =
  | { kind: 'idle' }
  | { kind: 'pull' }
  | { kind: 'push' }
  | { kind: 'error'; message: string }

export type GitOperationNotice = {
  tone: 'info' | 'success' | 'error'
  title?: string
  message: string
  /** true = 飘字：渲染成不占布局的浮层，并由 hub 在 TRANSIENT_NOTICE_MS 后自动清掉。 */
  transient?: boolean
}

export const commitFailureNotice = (error: unknown, language: AppLanguage): GitOperationNotice => ({
  tone: 'error',
  title: getGitLocaleText(language).commitFailed,
  message: errorMessage(error, ''),
})

export type GitOperationSnapshot = {
  agentPanelOpen: boolean
  agentPhase: GitAgentPhase
  syncPanelOpen: boolean
  syncStep: GitSyncStep
  blockedFiles: string[] | null
  commitingBlocked: boolean
  commitNewPending: boolean
  lastStatus: GitStatus | null
  notice: GitOperationNotice | null
}

/** 交给宿主新开一个可见会话 tab 并立即发出第一条消息（SPEC git-sync-conflict-session）。 */
export type GitAgentSessionRequest = {
  title: string
  prompt: string
  provider: Provider
  model?: string
  reasoningEffort?: string
}

/** 宿主对已开会话的只读探针：卡还在（tab 没被关 / 卡没被删）就是 open。 */
export type GitAgentSessionHandle = {
  isOpen: () => boolean
}

export type GitOperationContext = {
  workspacePath: string
  language: AppLanguage
  gitAgentModel: string
  systemPrompt: string
  modelPromptRules: ModelPromptRule[]
  codexChatSettings?: CodexChatSettings
  crossProviderSkillReuseEnabled: boolean
  /** true = 开了但宿主无法追踪（视为一直开着）；handle = 可查询会话是否还在。 */
  openAgentSession?: (request: GitAgentSessionRequest) => boolean | GitAgentSessionHandle
}

type ChatStreamHandlers = {
  onSession?: (payload: unknown) => void
  onDelta?: (payload: { content: string }) => void
  onAssistantMessage?: (payload: { content: string }) => void
  onActivity?: (payload: unknown) => void
  onLog?: (payload: unknown) => void
  onDone?: () => void
  onError?: (payload: { message: string }) => void
}

export type GitOperationHubDeps = {
  requestChat: (request: Record<string, unknown>) => Promise<{ streamId: string }>
  openChatStream: (streamId: string, handlers: ChatStreamHandlers) => { close: () => void }
  stopChat: (streamId: string) => Promise<unknown>
  fetchGitStatus: (workspacePath: string) => Promise<GitStatus>
  setGitStage: (request: {
    workspacePath: string
    paths: string[]
    staged: boolean
  }) => Promise<GitStatus>
  commitGitChanges: (request: {
    workspacePath: string
    summary: string
    description: string
    paths?: string[]
  }) => Promise<{ status: GitStatus; commit: { shortHash: string; summary: string } }>
  pullGitChanges: (request: {
    workspacePath: string
  }) => Promise<{ status: GitStatus; blockedFiles?: string[] }>
  pushGitChanges: (request: { workspacePath: string }) => Promise<{ status: GitStatus }>
  flashWindowOnce: () => Promise<unknown>
}

const createEmptySnapshot = (): GitOperationSnapshot => ({
  agentPanelOpen: false,
  agentPhase: { kind: 'idle' },
  syncPanelOpen: false,
  syncStep: { kind: 'idle' },
  blockedFiles: null,
  commitingBlocked: false,
  commitNewPending: false,
  lastStatus: null,
  notice: null,
})

type WorkspaceSession = {
  snapshot: GitOperationSnapshot
  listeners: Set<() => void>
  analysisStream: { close: () => void } | null
  analysisTimeout: ReturnType<typeof setTimeout> | null
  analysisDone: boolean
  analysisRunId: number
  syncRunId: number
  conflictSession: GitAgentSessionHandle | null
  noticeTimeout: ReturnType<typeof setTimeout> | null
  noticeToken: number
}

/** 飘字停留时长：够看清一行"同步完成。"，又不至于挡住用户接下来的操作。 */
const TRANSIENT_NOTICE_MS = 2600

const getCommitNewVerb = (change: GitStatus['changes'][number]) => {
  switch (change.kind) {
    case 'added':
    case 'untracked':
      return { zh: '新增', en: 'Add' }
    case 'deleted':
      return { zh: '删除', en: 'Delete' }
    case 'renamed':
      return { zh: '重命名', en: 'Rename' }
    default:
      return { zh: '更新', en: 'Update' }
  }
}

const getFileLabel = (relativePath: string) =>
  relativePath.split(/[\\/]/).filter(Boolean).at(-1) ?? relativePath

export const buildCommitNewSummary = (
  language: AppLanguage,
  changes: GitStatus['changes'],
) => {
  const relevantChanges = changes.filter((change) => !change.conflicted)

  if (relevantChanges.length === 0) {
    return language === 'zh-CN' ? '提交新增改动' : 'Commit new changes'
  }

  if (relevantChanges.length === 1) {
    const change = relevantChanges[0]!
    const verb = getCommitNewVerb(change)
    return language === 'zh-CN'
      ? `${verb.zh} ${getFileLabel(change.path)}`
      : `${verb.en} ${getFileLabel(change.path)}`
  }

  const primaryVerb = getCommitNewVerb(relevantChanges[0]!)
  const mixedKinds = relevantChanges.some((change) => {
    const verb = getCommitNewVerb(change)
    return verb.zh !== primaryVerb.zh
  })

  if (language === 'zh-CN') {
    return `${mixedKinds ? '更新' : primaryVerb.zh} ${relevantChanges.length} 个文件`
  }

  return `${mixedKinds ? 'Update' : primaryVerb.en} ${relevantChanges.length} files`
}

// 「Git 卡片 AI 模型」是一行自由文本 `<模型> [推理强度]`，归属哪个 CLI 由模型名推断
// （2026-10-17 用户填 claude-sonnet-5-5 却被写死发给 Codex）。认不出归属的自定义名维持旧行为走 Codex。
// 没写强度、或强度写错时用 medium：Git 分析是轻活，不跟各 CLI 聊天卡的默认档（Claude 是 max）。
const GIT_AGENT_DEFAULT_EFFORT = 'medium'
const GIT_AGENT_EFFORT_TOKENS = new Set<string>(
  (['codex', 'claude', 'gemini'] as const).flatMap((provider) =>
    getReasoningOptions(provider).map((option) => option.value),
  ),
)

// 目录命中（正式 id / 选择器标签 / 别名）必须发规范 id：CLI 不认 `--model luna`、`--model flash`。
// 只写 CLI 名命中的是「跟随配置默认」项（model ''），交给该 CLI 自己的默认模型。
const resolveGitAgentModelPhrase = (phrase: string) => {
  const provider = inferProviderFromModel(phrase)
  const model = provider ? resolveSlashModel(provider, phrase) : null
  return provider && model !== null ? { provider, model } : null
}

export const resolveGitAgentModel = (gitAgentModel: string) => {
  const tokens = gitAgentModel.trim().split(/\s+/).filter(Boolean)
  const lastToken = tokens.at(-1)?.toLowerCase() ?? ''
  const rawEffort = tokens.length > 1 && GIT_AGENT_EFFORT_TOKENS.has(lastToken) ? lastToken : ''
  const modelTokens = rawEffort ? tokens.slice(0, -1) : tokens
  const [firstToken = '', ...restTokens] = modelTokens
  const cliName = restTokens.length > 0 ? resolveGitAgentModelPhrase(firstToken) : null
  // 先整段认（标签「Sonnet 5.5」「GPT-6 Luna」），再认去掉打头 CLI 名的部分（「Claude Sonnet 5.5」），
  // 最后退回旧格式只取第一个词；目录外的名字原样透传。
  const { provider, model }: { provider: Provider; model: string } =
    resolveGitAgentModelPhrase(modelTokens.join(' ')) ??
    (cliName?.model === ''
      ? (resolveGitAgentModelPhrase(restTokens.join(' ')) ?? {
          provider: cliName.provider,
          model: restTokens.join(' '),
        })
      : null) ??
    resolveGitAgentModelPhrase(firstToken) ?? {
      provider: inferProviderFromModel(firstToken) ?? 'codex',
      model: firstToken,
    }
  // Gemini 没写强度时用 auto（不覆盖 thinking，交给 CLI 默认）：Gemini 档位是 thinkingConfig 覆盖，
  // medium 会强塞思考预算；用户显式写了合法档位（如 `gemini-3.8-flash high`）才照用。
  const effort = rawEffort || (provider === 'gemini' ? 'auto' : GIT_AGENT_DEFAULT_EFFORT)
  return {
    provider,
    model,
    // Codex 档位原样透传（旧行为，服务端按型号再规范化）：按目录夹紧会把中转站自定义型号的
    // max / ultra 静默降成 xhigh。Claude / Gemini 没有 Codex 的档位，必须落到该 CLI 的合法档。
    reasoningEffort:
      provider === 'codex' ? effort : normalizeReasoningEffortForModel(provider, model, effort),
  }
}

// 新会话是一张白纸：提示词必须自带全部上下文（冲突来自哪一步、要做到哪一步才算完）。
export const buildConflictSessionPrompt = (language: AppLanguage, conflictPaths: string[]) => {
  const fileList = conflictPaths.map((path) => `- ${path}`).join('\n')
  return language === 'zh-CN'
    ? [
        '我在 Chill Vibe 的 Git 卡片点了「同步」，`git pull --no-rebase` 后出现了合并冲突，请接手把这次同步做完：',
        '1. 逐个解决下面文件的冲突，保留双方有意义的改动；拿不准取舍时先停下来问我。',
        '2. 确认文件里不再有 `<<<<<<<` / `=======` / `>>>>>>>` 冲突标记，再 `git add` 暂存。',
        '3. 如果 Git 仍处于合并中，完成合并提交。',
        '4. 执行 `git push` 推送到远端，完成同步。',
        '最后简要说明每个文件是怎么取舍的。',
        '',
        '冲突文件：',
        fileList,
      ].join('\n')
    : [
        'I clicked "Sync" on the Chill Vibe Git card and `git pull --no-rebase` produced merge conflicts. Please take over and finish this sync:',
        '1. Resolve the conflicts in the files below one by one, keeping the meaningful changes from both sides; stop and ask me when a choice is unclear.',
        '2. Make sure no `<<<<<<<` / `=======` / `>>>>>>>` markers remain, then `git add` the resolved files.',
        '3. If Git is still mid-merge, complete the merge commit.',
        '4. Run `git push` to publish the result and finish the sync.',
        'Finally, briefly explain how each file was resolved.',
        '',
        'Conflict files:',
        fileList,
      ].join('\n')
}

export const createGitOperationHub = (deps: GitOperationHubDeps) => {
  const sessions = new Map<string, WorkspaceSession>()

  const getSession = (workspacePath: string): WorkspaceSession => {
    let session = sessions.get(workspacePath)
    if (!session) {
      session = {
        snapshot: createEmptySnapshot(),
        listeners: new Set(),
        analysisStream: null,
        analysisTimeout: null,
        analysisDone: false,
        analysisRunId: 0,
        syncRunId: 0,
        conflictSession: null,
        noticeTimeout: null,
        noticeToken: 0,
      }
      sessions.set(workspacePath, session)
    }
    return session
  }

  const patch = (workspacePath: string, changes: Partial<GitOperationSnapshot>) => {
    const session = getSession(workspacePath)
    session.snapshot = { ...session.snapshot, ...changes }
    for (const listener of session.listeners) {
      listener()
    }
  }

  const cancelNoticeExpiry = (session: WorkspaceSession) => {
    if (session.noticeTimeout) {
      clearTimeout(session.noticeTimeout)
      session.noticeTimeout = null
    }
  }

  // 过期计时器挂在 hub（模块级 store）而不是组件上：卡片切到后台会被 unmount，
  // 组件里的 setTimeout 就不再执行，用户切回来会看到一条永不消失的旧飘字。
  const showTransientNotice = (workspacePath: string, notice: GitOperationNotice) => {
    const session = getSession(workspacePath)
    cancelNoticeExpiry(session)
    session.noticeToken += 1
    const token = session.noticeToken
    patch(workspacePath, { notice: { ...notice, transient: true } })
    session.noticeTimeout = setTimeout(() => {
      session.noticeTimeout = null
      // 期间若有新的 notice（尤其是 error）写进来，token 已经变了，不能替它做主清掉
      if (session.noticeToken !== token) return
      patch(workspacePath, { notice: null })
    }, TRANSIENT_NOTICE_MS)
  }

  const settleAnalysisStream = (session: WorkspaceSession) => {
    session.analysisDone = true
    if (session.analysisTimeout) {
      clearTimeout(session.analysisTimeout)
      session.analysisTimeout = null
    }
    session.analysisStream?.close()
    session.analysisStream = null
  }

  const buildAgentRequest = (
    context: GitOperationContext,
    prompt: string,
    { readOnly = false }: { readOnly?: boolean } = {},
  ) => {
    const { provider, model, reasoningEffort } = resolveGitAgentModel(context.gitAgentModel)
    return {
      provider,
      // 只读由服务端按各 CLI 原生方式落实（Codex 只读沙箱 / Claude dontAsk / Gemini default 审批）；
      // sandboxMode 是 Codex 专属字段，照旧只发给 Codex。
      ...(readOnly ? { readOnly: true } : {}),
      ...(readOnly && provider === 'codex' ? { sandboxMode: 'read-only' as const } : {}),
      profileId: projectProfileId(context.codexChatSettings ?? {}, context.workspacePath, provider),
      ...buildCodexChatRequestOverrides(
        provider,
        context.codexChatSettings ?? defaultCodexChatSettings,
      ),
      workspacePath: context.workspacePath,
      language: context.language,
      systemPrompt: buildSystemPromptForModel(context.systemPrompt, model, context.modelPromptRules),
      modelPromptRules: context.modelPromptRules,
      crossProviderSkillReuseEnabled: context.crossProviderSkillReuseEnabled,
      prompt,
      model,
      reasoningEffort,
      thinkingEnabled: true,
      planMode: false,
      attachments: [],
    }
  }

  const openAgentAnalysis = async (context: GitOperationContext, gitStatus: GitStatus) => {
    const { workspacePath, language } = context
    if (!workspacePath.trim()) return
    const session = getSession(workspacePath)
    const text = getGitLocaleText(language)

    settleAnalysisStream(session)
    session.analysisDone = false
    const runId = session.analysisRunId + 1
    session.analysisRunId = runId

    patch(workspacePath, { agentPanelOpen: true, agentPhase: { kind: 'idle' } })

    let accumulated = ''

    try {
      const prompt = buildAnalysisPrompt(gitStatus, language)
      const result = await deps.requestChat(
        buildAgentRequest(context, prompt, { readOnly: true }),
      )

      if (session.analysisRunId !== runId) {
        // 期间被关闭或重开，本次结果不再属于当前面板
        void deps.stopChat(result.streamId).catch(() => {})
        return
      }

      patch(workspacePath, { agentPhase: { kind: 'analyzing', streamId: result.streamId } })

      const { firstByteTimeoutMs, stallTimeoutMs } = getGitAgentAnalysisTimeouts(
        gitStatus.changes.length,
      )
      const timeoutRef = {
        get current() {
          return session.analysisTimeout
        },
        set current(value: ReturnType<typeof setTimeout> | null) {
          session.analysisTimeout = value
        },
      }
      const doneRef = {
        get current() {
          return session.analysisDone
        },
        set current(value: boolean) {
          session.analysisDone = value
        },
      }
      const handleAnalysisTimeout = () => {
        if (session.analysisDone || session.analysisRunId !== runId) return
        settleAnalysisStream(session)
        void deps.stopChat(result.streamId).catch(() => {})
        patch(workspacePath, {
          agentPhase: {
            kind: 'error',
            message: language === 'zh-CN' ? '分析超时，请重试。' : 'Analysis timed out. Please try again.',
          },
        })
      }
      const refreshTimeout = (timeoutMs: number) => {
        refreshGitAgentAnalysisTimeout({
          timeoutRef,
          doneRef,
          timeoutMs,
          onTimeout: handleAnalysisTimeout,
        })
      }

      refreshTimeout(firstByteTimeoutMs)

      session.analysisStream = deps.openChatStream(result.streamId, {
        onSession: () => refreshTimeout(firstByteTimeoutMs),
        onDelta: (payload) => {
          accumulated += payload.content
          refreshTimeout(stallTimeoutMs)
        },
        onAssistantMessage: (payload) => {
          accumulated = payload.content
          refreshTimeout(stallTimeoutMs)
        },
        onActivity: () => refreshTimeout(stallTimeoutMs),
        onLog: () => refreshTimeout(stallTimeoutMs),
        onDone: () => {
          if (session.analysisRunId !== runId) return
          settleAnalysisStream(session)
          void deps.flashWindowOnce().catch(() => undefined)

          const data = parseAnalysisResult(accumulated)
          if (data) {
            patch(workspacePath, { agentPhase: { kind: 'result', data } })
            return
          }

          patch(workspacePath, {
            agentPhase: {
              kind: 'error',
              message:
                language === 'zh-CN'
                  ? '无法解析 Agent 返回的结果，请手动操作。'
                  : 'Could not parse agent result. Please commit manually.',
            },
          })
        },
        onError: (payload) => {
          if (session.analysisRunId !== runId) return
          settleAnalysisStream(session)
          patch(workspacePath, {
            agentPhase: { kind: 'error', message: payload.message || text.commitError },
          })
        },
      })
    } catch (error) {
      if (session.analysisRunId !== runId) return
      settleAnalysisStream(session)
      patch(workspacePath, {
        agentPhase: {
          kind: 'error',
          message: errorMessage(
            error,
            language === 'zh-CN' ? '无法启动分析。' : 'Unable to start analysis.',
          ),
        },
      })
    }
  }

  const closeAgentPanel = (workspacePath: string) => {
    const session = getSession(workspacePath)
    const phase = session.snapshot.agentPhase
    session.analysisRunId += 1
    if (phase.kind === 'analyzing') {
      void deps.stopChat(phase.streamId).catch(() => {})
    }
    settleAnalysisStream(session)
    patch(workspacePath, { agentPanelOpen: false, agentPhase: { kind: 'idle' } })
  }

  const executeAgentStrategy = async (
    context: GitOperationContext,
    strategy: CommitStrategy,
    strategyIndex: number,
  ) => {
    const { workspacePath, language } = context
    if (!workspacePath.trim()) return

    patch(workspacePath, {
      agentPhase: { kind: 'executing', strategyIndex, progress: '' },
    })

    let latestStatus = getSession(workspacePath).snapshot.lastStatus

    try {
      // 症状：AI 给的路径（含 "." 这种通配）被原样 git add，且提交时不带路径，第一笔就把整个 index 卷走。
      // 根因：策略执行完全信任模型输出，既不与真实改动求交，也没走服务端已有的 `commit --only` 子集能力。
      // 被否决的替代方案：只在服务端拦截 —— 不带 paths 提交整个 index 是 commitAllGitWorkspace 依赖的合法语义，改不得。
      if (!latestStatus) {
        latestStatus = await deps.fetchGitStatus(workspacePath)
      }

      let executedCommits = 0
      let skippedCommits = 0

      for (let i = 0; i < strategy.commits.length; i += 1) {
        const commit = strategy.commits[i]!
        const allowedPaths = (latestStatus?.changes ?? [])
          .filter((change) => !change.conflicted)
          .map((change) => change.path)
        const scopedPaths = scopeStrategyCommitPaths(commit.paths ?? [], allowedPaths)

        if (scopedPaths.length === 0) {
          skippedCommits += 1
          continue
        }

        patch(workspacePath, {
          agentPhase: {
            kind: 'executing',
            strategyIndex,
            progress: `${i + 1}/${strategy.commits.length}: ${commit.summary}`,
          },
        })

        latestStatus = await deps.setGitStage({
          workspacePath,
          paths: scopedPaths,
          staged: true,
        })

        const result = await deps.commitGitChanges({
          workspacePath,
          summary: commit.summary,
          description: '',
          paths: scopedPaths,
        })
        latestStatus = result.status
        executedCommits += 1
      }

      if (executedCommits === 0) {
        throw new Error(
          language === 'zh-CN'
            ? '策略里的文件路径都不在当前改动中，没有执行任何提交。'
            : 'None of the strategy paths match the current changes; nothing was committed.',
        )
      }

      const skippedNote =
        skippedCommits > 0
          ? language === 'zh-CN'
            ? `（跳过 ${skippedCommits} 个：路径已不在当前改动中）`
            : ` (skipped ${skippedCommits}: paths no longer changed)`
          : ''

      patch(workspacePath, {
        lastStatus: latestStatus,
        agentPhase: {
          kind: 'done',
          success: true,
          message:
            language === 'zh-CN'
              ? `已按策略完成 ${executedCommits} 个提交。${skippedNote}`
              : `Completed ${executedCommits} commits per strategy.${skippedNote}`,
        },
      })
    } catch (error) {
      patch(workspacePath, {
        lastStatus: latestStatus,
        agentPhase: {
          kind: 'error',
          message: errorMessage(
            error,
            language === 'zh-CN' ? '执行策略时出错。' : 'Error executing strategy.',
          ),
        },
      })
    }
  }

  const runSyncPipeline = async (
    context: GitOperationContext,
    initialStatus: GitStatus,
    pullAlreadyDone: boolean,
  ) => {
    const { workspacePath, language } = context
    const session = getSession(workspacePath)
    const runId = session.syncRunId + 1
    session.syncRunId = runId
    const text = getGitLocaleText(language)
    let latestStatus = initialStatus

    const stillCurrent = () => session.syncRunId === runId

    if (!pullAlreadyDone) {
      patch(workspacePath, { syncStep: { kind: 'pull' } })
      let pullFailedMessage = ''

      try {
        const pullResult = await deps.pullGitChanges({ workspacePath })
        latestStatus = pullResult.status
        if (!stillCurrent()) return
        // 重试与 beginSync 同一套判断：被本地改动挡住时服务端什么都没拉，继续 push 会谎报「同步完成」。
        if (pullResult.blockedFiles && pullResult.blockedFiles.length > 0) {
          patch(workspacePath, {
            lastStatus: latestStatus,
            blockedFiles: pullResult.blockedFiles,
            syncPanelOpen: false,
            syncStep: { kind: 'idle' },
          })
          return
        }
        patch(workspacePath, { lastStatus: latestStatus })
      } catch (error) {
        pullFailedMessage = errorMessage(error, text.pullError)

        try {
          latestStatus = await deps.fetchGitStatus(workspacePath)
          if (!stillCurrent()) return
          patch(workspacePath, { lastStatus: latestStatus })
        } catch {
          if (!stillCurrent()) return
          patch(workspacePath, { syncStep: { kind: 'error', message: pullFailedMessage } })
          return
        }

        if (!latestStatus.hasConflicts) {
          patch(workspacePath, { syncStep: { kind: 'error', message: pullFailedMessage } })
          return
        }
      }
    }

    if (latestStatus.hasConflicts) {
      if (!stillCurrent()) return
      // 症状：冲突时面板只剩一行「正在调用 Codex 解决...」，Agent 在后台静默取舍两边改动后直接 push。
      // 根因：2026-10-13 用户明确要求冲突必须显式打开一个 Chill Vibe 会话继续干，过程可见、可纠正。
      // 被否决：保留后台流并加个"查看过程"入口 —— 仍是用户没看过就 push；push 改由会话里的 Agent 完成。
      // 症状：冲突会话 tab 被关掉后，之后每次同步都报「会话仍在进行」，只能重启应用。
      // 根因（2026-11-20 审查）：原先只存一个 boolean，与会话卡的生命周期无关。
      // 被否决：轮询 / 定时器监听关闭 —— 只在下一次同步时问宿主「卡还在不在」就够了。
      if (session.conflictSession?.isOpen()) {
        patch(workspacePath, { syncStep: { kind: 'error', message: text.syncConflictPending } })
        return
      }

      const conflictPaths = latestStatus.changes
        .filter((change) => change.conflicted)
        .map((change) => change.path)
      const { provider, model, reasoningEffort } = resolveGitAgentModel(context.gitAgentModel)
      const opened =
        context.openAgentSession?.({
          title: text.syncConflictSessionTitle,
          prompt: buildConflictSessionPrompt(language, conflictPaths),
          provider,
          ...(model ? { model } : {}),
          reasoningEffort,
        }) ?? false
      if (!opened) {
        patch(workspacePath, { syncStep: { kind: 'error', message: text.syncConflictNoSession } })
        return
      }
      session.conflictSession = opened === true ? { isOpen: () => true } : opened
      patch(workspacePath, { syncPanelOpen: false, syncStep: { kind: 'idle' } })
      showTransientNotice(workspacePath, { tone: 'info', message: text.syncConflictHandedOff })
      return
    }

    session.conflictSession = null
    patch(workspacePath, { syncStep: { kind: 'push' } })
    try {
      const pushResult = await deps.pushGitChanges({ workspacePath })
      latestStatus = pushResult.status
      if (!stillCurrent()) return
      // 成功不留窗口：面板当场收起，结果交给自动消失的飘字（SPEC git-sync-success-toast）
      patch(workspacePath, {
        lastStatus: latestStatus,
        syncPanelOpen: false,
        syncStep: { kind: 'idle' },
      })
      showTransientNotice(workspacePath, { tone: 'success', message: text.syncSuccess })
    } catch (error) {
      if (!stillCurrent()) return
      patch(workspacePath, {
        syncStep: { kind: 'error', message: errorMessage(error, text.pushError) },
      })
    }
  }

  const beginSync = async (context: GitOperationContext) => {
    const { workspacePath, language } = context
    if (!workspacePath.trim()) return
    const text = getGitLocaleText(language)

    // pull 走远程网络可能耗时数秒到数十秒，面板必须在点击瞬间就打开显示进度，
    // 否则用户看到的就是"点了同步没反应"。blocked 分支再把面板收回去。
    patch(workspacePath, { syncPanelOpen: true, syncStep: { kind: 'pull' } })

    try {
      const result = await deps.pullGitChanges({ workspacePath })
      if (result.blockedFiles && result.blockedFiles.length > 0) {
        patch(workspacePath, {
          lastStatus: result.status,
          blockedFiles: result.blockedFiles,
          syncPanelOpen: false,
          syncStep: { kind: 'idle' },
        })
        return
      }

      patch(workspacePath, { lastStatus: result.status, syncPanelOpen: true })
      await runSyncPipeline(context, result.status, true)
    } catch (error) {
      // pull 失败也交给同步面板的状态机接管（冲突解决 / 错误展示）
      patch(workspacePath, { syncPanelOpen: true })

      let latestStatus: GitStatus
      try {
        latestStatus = await deps.fetchGitStatus(workspacePath)
      } catch {
        patch(workspacePath, {
          syncStep: { kind: 'error', message: errorMessage(error, text.pullError) },
        })
        return
      }

      patch(workspacePath, { lastStatus: latestStatus })

      if (!latestStatus.hasConflicts) {
        patch(workspacePath, {
          syncStep: { kind: 'error', message: errorMessage(error, text.pullError) },
        })
        return
      }

      await runSyncPipeline(context, latestStatus, true)
    }
  }

  const retrySync = async (context: GitOperationContext) => {
    const session = getSession(context.workspacePath)
    const latestStatus = session.snapshot.lastStatus
    if (!latestStatus) {
      await beginSync(context)
      return
    }
    patch(context.workspacePath, { syncPanelOpen: true, syncStep: { kind: 'pull' } })
    await runSyncPipeline(context, latestStatus, false)
  }

  const closeSyncPanel = (workspacePath: string) => {
    const session = getSession(workspacePath)
    session.syncRunId += 1
    patch(workspacePath, { syncPanelOpen: false, syncStep: { kind: 'idle' } })
  }

  const confirmBlockedCommit = async (context: GitOperationContext) => {
    const { workspacePath, language } = context
    const session = getSession(workspacePath)
    const blockedFiles = session.snapshot.blockedFiles
    if (!blockedFiles || blockedFiles.length === 0) return

    patch(workspacePath, { commitingBlocked: true })

    try {
      await deps.setGitStage({ workspacePath, paths: blockedFiles, staged: true })
      const summary =
        language === 'zh-CN' ? '同步前自动提交冲突文件' : 'Auto-commit conflicting files before sync'
      // 症状：用户另外暂存的文件没出现在弹窗里，却被这笔「同步前自动提交」带走并紧接着 push。
      // 根因（2026-11-20 审查）：不带 paths 时服务端提交整个 index；弹窗只承诺提交这 N 个冲突文件。
      // 被否决：改服务端默认加 --only —— 不带 paths 提交整个 index 是 commitAll 依赖的合法语义。
      await deps.commitGitChanges({ workspacePath, summary, description: '', paths: blockedFiles })
      const updated = await deps.fetchGitStatus(workspacePath)
      patch(workspacePath, {
        lastStatus: updated,
        commitingBlocked: false,
        blockedFiles: null,
      })
    } catch (error) {
      patch(workspacePath, {
        commitingBlocked: false,
        blockedFiles: null,
        notice: commitFailureNotice(error, language),
      })
      return
    }

    await beginSync(context)
  }

  const dismissBlockedFiles = (workspacePath: string) => {
    patch(workspacePath, { blockedFiles: null })
  }

  const runCommitNew = async (context: GitOperationContext) => {
    const { workspacePath, language } = context
    const nextWorkspacePath = workspacePath.trim()
    if (!nextWorkspacePath) return
    const session = getSession(nextWorkspacePath)
    if (session.snapshot.commitNewPending) return
    const text = getGitLocaleText(language)

    patch(nextWorkspacePath, { commitNewPending: true })

    // 2026-12-29 复现：部分文件已在外部提交，下一次提交被拒，旧预览晚到又显示全部文件。
    // 失败也交回最近一次成功读取的状态，和成功路径一样使更早的刷新失效。
    let latestStatus: GitStatus | undefined
    try {
      latestStatus = await deps.fetchGitStatus(nextWorkspacePath)
      const { changedPaths, autoStagePaths } = getGitChangesSinceLastSnapshot(
        nextWorkspacePath,
        latestStatus.changes,
      )

      if (changedPaths.length === 0) {
        rememberGitChangeSnapshot(nextWorkspacePath, latestStatus.changes)
        patch(nextWorkspacePath, {
          lastStatus: latestStatus,
          notice: { tone: 'info', message: text.commitNewEmptyCopy },
        })
        return
      }

      const changedPathSet = new Set(changedPaths)
      const stagedStatus =
        autoStagePaths.length > 0
          ? await deps.setGitStage({
              workspacePath: nextWorkspacePath,
              paths: autoStagePaths,
              staged: true,
            })
          : latestStatus
      latestStatus = stagedStatus
      const scopedChanges = stagedStatus.changes.filter((change) => changedPathSet.has(change.path))
      const commitPaths = scopedChanges
        .filter((change) => !change.conflicted)
        .map((change) => change.path)

      if (commitPaths.length === 0) {
        rememberGitChangeSnapshot(nextWorkspacePath, stagedStatus.changes)
        patch(nextWorkspacePath, {
          lastStatus: stagedStatus,
          notice: { tone: 'info', message: text.commitNewEmptyCopy },
        })
        return
      }

      const result = await deps.commitGitChanges({
        workspacePath: nextWorkspacePath,
        summary: buildCommitNewSummary(language, scopedChanges),
        description: '',
        paths: commitPaths,
      })

      rememberGitChangeSnapshot(nextWorkspacePath, result.status.changes)
      patch(nextWorkspacePath, {
        lastStatus: result.status,
        notice: {
          tone: 'success',
          message: text.commitSuccess(result.commit.shortHash, result.commit.summary),
        },
      })
    } catch (error) {
      patch(nextWorkspacePath, {
        ...(latestStatus && { lastStatus: latestStatus }),
        notice: commitFailureNotice(error, language),
      })
    } finally {
      patch(nextWorkspacePath, { commitNewPending: false })
    }
  }

  return {
    subscribe: (workspacePath: string, listener: () => void) => {
      const session = getSession(workspacePath)
      session.listeners.add(listener)
      return () => {
        session.listeners.delete(listener)
      }
    },
    getSnapshot: (workspacePath: string): GitOperationSnapshot =>
      getSession(workspacePath).snapshot,
    reportStatus: (workspacePath: string, status: GitStatus) => {
      const session = getSession(workspacePath)
      if (session.snapshot.lastStatus === status) return
      session.snapshot = { ...session.snapshot, lastStatus: status }
      // 状态回写来自订阅组件自身的刷新，不需要回声通知
    },
    clearNotice: (workspacePath: string) => {
      const session = getSession(workspacePath)
      cancelNoticeExpiry(session)
      if (!session.snapshot.notice) return
      patch(workspacePath, { notice: null })
    },
    openAgentAnalysis,
    closeAgentPanel,
    executeAgentStrategy,
    beginSync,
    retrySync,
    closeSyncPanel,
    confirmBlockedCommit,
    dismissBlockedFiles,
    runCommitNew,
  }
}

export type GitOperationHub = ReturnType<typeof createGitOperationHub>

export const gitOperationHub: GitOperationHub = createGitOperationHub({
  requestChat: apiRequestChat as unknown as GitOperationHubDeps['requestChat'],
  openChatStream: apiOpenChatStream as unknown as GitOperationHubDeps['openChatStream'],
  stopChat: apiStopChat,
  fetchGitStatus: apiFetchGitStatus,
  setGitStage: apiSetGitStage,
  commitGitChanges: apiCommitGitChanges,
  pullGitChanges: apiPullGitChanges,
  pushGitChanges: apiPushGitChanges,
  flashWindowOnce: apiFlashWindowOnce,
})

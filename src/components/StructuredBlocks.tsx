import { delegationCopy } from '../../shared/i18n'
import { memo, useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { createPortal } from 'react-dom'

import { isLiveStreamAgentStatus, type AppLanguage, type StreamEditedFile } from '../../shared/schema'
import type {
  StructuredAskUserMessage,
  StructuredAgentsMessage,
  StructuredCommandMessage,
  StructuredEditsMessage,
  StructuredTodoMessage,
  StructuredToolGroupItem,
  StructuredToolMessage,
} from './chat-card-parsing'
import { buildCommandPreview, cleanCommandDisplay, buildToolGroupSummary, getStructuredLabels, isFailedAgentCall, summarizeCommandDisplay, useFileReferenceOpener } from './chat-card-rendering'
import { isMessageImageReferencePath } from './message-file-reference'
import { resolveReportedModelLabel } from '../../shared/models'
import { resolveOpenableFilePath } from './structured-file-paths'
import { SubagentDetailAnchor } from './SubagentDetailTooltip'
import { buildReadLinePresentation, buildToolDetails } from './structured-tool-details'
import type { SkillFilePathLookup, ToolDetail } from './structured-tool-details'
import {
  clearAskUserDraft,
  getAskUserDraft,
  setAskUserDraft,
} from './ask-user-draft-cache'
import {
  isAskUserKeyTargetEditable,
  pickAskUserKeyboardOwnerIndex,
  shouldAskUserIgnoreKey,
} from './ask-user-answer-state'
import { useDialogFocus } from './dialog-focus'
import { ChevronDownIcon, CloseIcon } from './Icons'
import {
  getStructuredToolGroupRenderWindow,
  structuredToolGroupRevealBatchCount,
} from './structured-tool-group-window'
import { buildStructuredDiffPreviewLines } from './structured-diff-preview'

const StructuredDialog = ({
  language,
  titleId,
  dialogTitle,
  onClose,
  children,
}: {
  language: AppLanguage
  titleId: string
  dialogTitle: string
  onClose: () => void
  children: ReactNode
}) => {
  const labels = getStructuredLabels(language)
  const dialogRef = useDialogFocus<HTMLElement>({ isOpen: true, onClose })

  useEffect(() => {
    const prev = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    return () => { document.body.style.overflow = prev }
  }, [])

  const dialogLayer = (
    <div className="structured-preview-layer">
      <div
        className="structured-preview-backdrop"
        onClick={onClose}
      />
      <section
        ref={dialogRef}
        className="structured-preview-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
      >
        <div className="structured-preview-card">
          <div className="structured-preview-header">
            <div className="structured-preview-copy">
              <h3 id={titleId}>{dialogTitle}</h3>
            </div>

            <button
              type="button"
              className="btn btn-ghost structured-preview-close"
              onClick={onClose}
              aria-label={labels.closeDetails}
            >
              <CloseIcon />
            </button>
          </div>

          <div className="structured-preview-body">{children}</div>
        </div>
      </section>
    </div>
  )

  return typeof document !== 'undefined'
    ? createPortal(dialogLayer, document.body)
    : dialogLayer
}

export const StructuredPreviewBlock = ({
  language,
  previewText,
  dialogTitle,
  variant,
  renderDialogContent,
  renderPreviewContent,
  actionPlacement = 'overlay',
}: {
  language: AppLanguage
  previewText: string
  dialogTitle: string
  variant: 'code' | 'prose'
  renderDialogContent: () => ReactNode
  renderPreviewContent?: () => ReactNode
  actionPlacement?: 'overlay' | 'footer'
}) => {
  const labels = getStructuredLabels(language)
  const titleId = useId()
  const previewRef = useRef<HTMLDivElement>(null)
  const [isOverflowing, setIsOverflowing] = useState(false)
  const [isDialogOpen, setIsDialogOpen] = useState(false)

  const measureOverflow = useCallback(() => {
    const node = previewRef.current

    if (!node) {
      return
    }

    const nextOverflowing = node.scrollHeight > node.clientHeight + 1 || node.scrollWidth > node.clientWidth + 1
    setIsOverflowing((current) => (current === nextOverflowing ? current : nextOverflowing))
  }, [])

  useLayoutEffect(() => {
    const node = previewRef.current

    if (!node) {
      return
    }

    let frame: number | null = window.requestAnimationFrame(() => {
      frame = null
      measureOverflow()
    })

    let resizeObserver: ResizeObserver | null = null

    if (typeof ResizeObserver !== 'undefined') {
      resizeObserver = new ResizeObserver(() => {
        measureOverflow()
      })
      resizeObserver.observe(node)
    }

    window.addEventListener('resize', measureOverflow)

    return () => {
      if (frame !== null) {
        window.cancelAnimationFrame(frame)
      }
      resizeObserver?.disconnect()
      window.removeEventListener('resize', measureOverflow)
    }
  }, [measureOverflow, previewText])

  useEffect(() => {
    if (!isDialogOpen) {
      return
    }

    const handleKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape') {
        setIsDialogOpen(false)
      }
    }

    window.addEventListener('keydown', handleKeyDown)

    return () => {
      window.removeEventListener('keydown', handleKeyDown)
    }
  }, [isDialogOpen])

  const dialogLayer = isDialogOpen ? (
    <StructuredDialog
      language={language}
      titleId={titleId}
      dialogTitle={dialogTitle}
      onClose={() => setIsDialogOpen(false)}
    >
      {renderDialogContent()}
    </StructuredDialog>
  ) : null

  return (
    <>
      <div
        className={`structured-preview-shell${actionPlacement === 'footer' ? ' is-action-footer' : ''}`}
        role="button"
        tabIndex={0}
        onClick={() => setIsDialogOpen(true)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault()
            setIsDialogOpen(true)
          }
        }}
      >
        <div
          ref={previewRef}
          className={`structured-preview-text is-${variant}${renderPreviewContent ? ' has-custom-content' : ''}${renderPreviewContent && variant === 'code' ? ' is-diff-preview' : ''}`}
          aria-label={dialogTitle}
        >
          {renderPreviewContent ? renderPreviewContent() : previewText}
        </div>

        {isOverflowing && actionPlacement === 'overlay' ? (
          <button
            type="button"
            className="btn btn-ghost structured-preview-trigger"
            aria-label={labels.openDetails(dialogTitle)}
            onClick={(e) => { e.stopPropagation(); setIsDialogOpen(true) }}
          >
            {labels.viewDetails}
          </button>
        ) : null}
      </div>
      {dialogLayer}
    </>
  )
}


export const StructuredCommandCard = ({
  language,
  data,
}: {
  language: AppLanguage
  data: StructuredCommandMessage
}) => {
  const labels = getStructuredLabels(language)
  const titleId = useId()
  const [isDialogOpen, setIsDialogOpen] = useState(false)
  const commandSummary = summarizeCommandDisplay(data.command, language)
  const commandText = cleanCommandDisplay(data.command) || data.command || labels.shell
  // 长 / 多行命令也要露出真实命令的首行，不能只剩类别（Gemini 卡 50 条同款标签看不出在干啥）
  const inlinePreview = buildCommandPreview(data.command)

  useEffect(() => {
    if (!isDialogOpen) {
      return
    }

    const handleKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape') {
        setIsDialogOpen(false)
      }
    }

    window.addEventListener('keydown', handleKeyDown)

    return () => {
      window.removeEventListener('keydown', handleKeyDown)
    }
  }, [isDialogOpen])

  return (
    <>
      <section className={`structured-command-inline is-${data.status}`}>
        <div
          className="structured-command-inline-row"
          role="button"
          tabIndex={0}
          aria-label={labels.openDetails(commandSummary)}
          onClick={() => setIsDialogOpen(true)}
          onKeyDown={(event) => {
            if (event.key === 'Enter' || event.key === ' ') {
              event.preventDefault()
              setIsDialogOpen(true)
            }
          }}
        >
          <div className="structured-command-main">
            <strong className="structured-command-label">{commandSummary}</strong>
            {inlinePreview ? <span className="structured-command-text">{inlinePreview}</span> : null}
          </div>
          {data.exitCode !== null && data.exitCode !== 0 ? (
            <span className="structured-command-exit is-inline">{labels.exitCode(data.exitCode)}</span>
          ) : null}
          {data.status === 'in_progress' ? (
            <span
              className="structured-command-running-indicator"
              role="status"
              aria-label={labels.commandRunning}
              title={labels.commandRunning}
            >
              <span className="structured-command-running-dots" aria-hidden="true">
                <span />
                <span />
                <span />
              </span>
            </span>
          ) : null}
        </div>
      </section>

      {isDialogOpen ? (
        <StructuredDialog
          language={language}
          titleId={titleId}
          dialogTitle={commandSummary}
          onClose={() => setIsDialogOpen(false)}
        >
          <div className="structured-command-detail-shell">
            <section className="structured-command-detail-section">
              <span className="structured-block-label">{labels.command}</span>
              <pre className="structured-command-output is-dialog">{commandText}</pre>
            </section>
            {data.output ? (
              <section className="structured-command-detail-section">
                <span className="structured-block-label">{labels.shellOutput}</span>
                <pre className="structured-command-output is-dialog">{data.output}</pre>
              </section>
            ) : null}
            {data.exitCode !== null ? (
              <div className="structured-command-exit">{labels.exitCode(data.exitCode)}</div>
            ) : null}
          </div>
        </StructuredDialog>
      ) : null}
    </>
  )
}

const buildToolSummary = (
  language: AppLanguage,
  toolName: string,
  summary: string,
  toolInput?: Record<string, string>,
) => {
  if (toolName !== 'Read') {
    return summary
  }

  const trimmedSummary = summary.trim()

  if (!trimmedSummary) {
    return summary
  }

  // \u6458\u8981\u91CC\u5DF2\u7ECF\u6709\u884C\u6BB5\u5C31\u4E0D\u518D\u8FFD\u52A0\u3002\u65E7\u683C\u5F0F\u5E26\u62EC\u53F7\uFF08`(lines ` / `\uFF08\u7B2C `\uFF09\uFF0C
  // \u65B0\u670D\u52A1\u7AEF\u683C\u5F0F\u662F `Read x, lines N-M` / `\u8BFB\u53D6 x \u7B2C N-M \u884C`\uFF0C\u4E09\u79CD\u90FD\u8981\u8BA4\uFF0C
  // \u5426\u5219\u4F1A\u628A\u884C\u53F7\u62FC\u4E24\u904D\uFF0C\u800C\u4E14\u524D\u7AEF\u6309 1-based\u3001\u670D\u52A1\u7AEF\u6309 0-based\uFF0C\u4E24\u904D\u6570\u5B57\u8FD8\u5DEE 1\u3002
  if (
    trimmedSummary.includes('(lines ') ||
    trimmedSummary.includes('\uFF08\u7B2C ') ||
    /, lines \d/.test(trimmedSummary) ||
    /\u7B2C \d+(?:-\d+)? \u884C/.test(trimmedSummary)
  ) {
    return summary
  }

  const readLinePresentation = buildReadLinePresentation(language, toolInput)

  return readLinePresentation
    ? `${summary}${readLinePresentation.summarySuffix}`
    : summary
}

const getVisibleToolName = (language: AppLanguage, toolName: string) => {
  const normalized = toolName.trim().toLowerCase()

  if (normalized === 'call') {
    return language === 'en' ? 'Tool' : '工具'
  }

  return toolName
}

export const StructuredToolDetailRow = ({
  language,
  detail,
  workspacePath,
  onOpenFile,
}: {
  language: AppLanguage
  detail: ToolDetail
  workspacePath?: string
  onOpenFile?: (relativePath: string, options?: { line?: number }) => void
}) => {
  const { label, value, openPath, openLine } = detail
  const labels = getStructuredLabels(language)
  const openFileReference = useFileReferenceOpener(workspacePath, onOpenFile)

  return (
    <div className="structured-tool-detail-row">
      <span className="structured-tool-detail-label">{label}</span>
      {openPath && onOpenFile ? (
        isMessageImageReferencePath(openPath) ? (
          <code className="structured-tool-detail-value message-file-reference" title={value}>
            <button
              type="button"
              data-open-file-path={openPath}
              data-open-file-line={openLine}
              aria-label={labels.openFile(openPath)}
              onClick={(event) => {
                // The row's ancestor toggles the details panel; opening a file must
                // not collapse the panel out from under the click.
                event.stopPropagation()
                openFileReference(openPath, { line: openLine }, event.currentTarget)
              }}
            >
              {value}
            </button>
          </code>
        ) : (
          // 文本文件引用左键不再开 tab（2026-12-08 ADE 口径），右键菜单打开；
          // 这里仍带 data-open-file-path，让右键菜单能找到目标。
          <code
            className="structured-tool-detail-value"
            title={value}
            data-open-file-path={openPath}
            data-open-file-line={openLine}
          >
            {value}
          </code>
        )
      ) : (
        <code className="structured-tool-detail-value" title={value}>{value}</code>
      )}
    </div>
  )
}

export const StructuredToolCard = ({
  language,
  data,
  workspacePath,
  onOpenFile,
  skillPaths,
}: {
  language: AppLanguage
  data: StructuredToolMessage
  workspacePath?: string
  onOpenFile?: (relativePath: string, options?: { line?: number }) => void
  skillPaths?: SkillFilePathLookup
}) => {
  const details = buildToolDetails(language, data.toolName, data.toolInput, workspacePath, skillPaths)
  const action = /^mcp_{1,2}chill_vibe_agents_{1,2}(delegate|wait)$/.exec(data.toolName)?.[1]
  const generic = action && [data.toolName, '使用工具: ' + data.toolName, 'Use tool: ' + data.toolName].includes(data.summary)
  const summary = generic
    ? delegationCopy[language][action === 'wait' ? 'wait' : 'delegate']
    : buildToolSummary(language, data.toolName, data.summary, data.toolInput)
  const visibleToolName = action ? delegationCopy[language].title : getVisibleToolName(language, data.toolName)
  const [collapsed, setCollapsed] = useState(true)
  const hasDetails = details.length > 0

  return (
    <section className={`structured-tool-card${data.inline ? ' is-inline' : ''}${data.status === 'failed' ? ' is-failed' : ''}`}>
      <div
        className={`structured-command-inline-row${hasDetails ? '' : ' no-expand'}`}
        role={hasDetails ? 'button' : undefined}
        aria-expanded={hasDetails ? !collapsed : undefined}
        tabIndex={hasDetails ? 0 : undefined}
        onClick={hasDetails ? () => setCollapsed(!collapsed) : undefined}
        onKeyDown={hasDetails ? (e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault()
            setCollapsed(!collapsed)
          }
        } : undefined}
      >
        <div className="structured-command-main">
          <strong className="structured-command-label">{visibleToolName}</strong>
          <span className="structured-command-text" title={data.inline ? summary : undefined}>{summary}</span>
        </div>
        {hasDetails ? (
          <span className={`structured-tool-chevron${collapsed ? '' : ' is-open'}`} aria-hidden="true">&#x25B8;</span>
        ) : null}
      </div>
      {!collapsed && details.length > 0 ? (
        <div className="structured-tool-details">
          {details.map((detail) => (
            <StructuredToolDetailRow
              key={detail.label}
              language={language}
              detail={detail}
              workspacePath={workspacePath}
              onOpenFile={onOpenFile}
            />
          ))}
        </div>
      ) : null}
    </section>
  )
}

const formatAgentName = (agent: StructuredAgentsMessage['agents'][number]) => {
  // 同时创建的 Codex 线程常有相同的时间前缀，详情保留随机尾段以便区分。
  const shortId = agent.threadId.length > 12 ? `${agent.threadId.slice(0, 4)}…${agent.threadId.slice(-6)}` : agent.threadId
  const name = agent.nickname || shortId || 'agent'
  // shell 派发没写 description 时昵称就是角色名，别显示成「Codex [Codex]」。
  return agent.role && agent.role !== name ? `${name} [${agent.role}]` : name
}

export const StructuredAgentsCard = ({
  language,
  data,
  childTabs = [],
  onOpenChildTab,
}: {
  language: AppLanguage
  data: StructuredAgentsMessage
  childTabs?: Array<{ id: string; title: string }>
  onOpenChildTab?: (cardId: string) => void
}) => {
  const labels = getStructuredLabels(language)
  const [collapsed, setCollapsed] = useState(false)
  if (data.view === 'status') {
    const firstAgent = data.agents[0] ?? null
    const delegated = data.agents.some(a => a.threadId.startsWith('delegate:'))
    const running = data.agents.filter(a => isLiveStreamAgentStatus(a.status)).length
    const title = delegated ? delegationCopy[language].title : labels.subAgentsRunning
    const summary = delegated ? [...new Set(data.agents.map(a => a.status))].map(status =>
      `${labels.agentStatus[status]} ${data.agents.filter(a => a.status === status).length}`).join(' · ') : ''
    const collapsedSummary = firstAgent ? (firstAgent.path || formatAgentName(firstAgent)) : ''
    const toggleLabel = collapsed ? labels.expandSubAgents : labels.collapseSubAgents
    const childLaunchers = onOpenChildTab && childTabs.length > 0 ? (
      <div className="structured-agent-launchers">
        {childTabs.map((child) => (
          <button key={child.id} type="button" className="structured-agent-launcher" onClick={() => onOpenChildTab(child.id)}>
            {child.title || child.id}
          </button>
        ))}
      </div>
    ) : null
    return (
      <section
        className={`structured-agents-card is-status${collapsed ? ' is-collapsed' : ''}`}
        aria-label={title}
      >
        <button
          type="button"
          className="structured-agents-header structured-agents-header-toggle"
          aria-expanded={!collapsed}
          aria-label={toggleLabel}
          title={toggleLabel}
          onClick={() => setCollapsed((value) => !value)}
        >
          <span className="structured-agents-icon" aria-hidden="true">•</span>
          <span className="structured-agents-title">{title}</span>
          {data.batch ? (
            <span className="structured-agents-batch">{labels.subAgentsBatchReturned(data.batch.returned, data.batch.total)}</span>
          ) : null}
          <span className="structured-agents-summary">{summary || (collapsed ? collapsedSummary : '')}</span>
          {data.agents.length > 0 && (!delegated || running > 0) ? (
            <span className="structured-agents-count">{running || data.agents.length}</span>
          ) : null}
          <ChevronDownIcon className="structured-agents-chevron" aria-hidden="true" />
        </button>
        {collapsed ? null : (
          <div className="structured-agents-status-body">
            {childLaunchers}
            {data.batch?.detached ? (
              <div className="structured-agents-batch-note">{labels.subAgentsBatchDetached}</div>
            ) : null}
            {data.agents.length === 0 ? (
              <div className="structured-agents-empty">{labels.noSubAgentsRunning}</div>
            ) : (
              <div className="structured-agents-status-list">
                {data.agents.map((agent) => {
                  const agentLabel = agent.path || formatAgentName(agent)
                  const activity = (agent.activity ?? []).slice(-3)
                  return (
                    <SubagentDetailAnchor key={agent.threadId} className="structured-agent-status-entry" language={language} agent={agent}>
                      <div className="structured-agent-status-title-row">
                        <code className="structured-agent-path" title={agentLabel}>{agentLabel}</code>
                        {agent.model ? (
                          <span className="structured-agent-model">
                            {agent.reasoningEffort ? `${resolveReportedModelLabel(agent.model)} · ${agent.reasoningEffort}` : resolveReportedModelLabel(agent.model)}
                          </span>
                        ) : null}
                        <span className={`structured-agent-status is-${agent.status}`}>
                          {labels.agentStatus[agent.status]}
                        </span>
                      </div>
                      {activity.length > 0 ? (
                        <div className="structured-agent-activity">
                          {activity.map((entry, index) => (
                            <div key={`${agent.threadId}:${index}`} className="structured-agent-activity-line">
                              {entry}
                            </div>
                          ))}
                        </div>
                      ) : agent.threadId.startsWith('delegate:') ? null : (
                        <div className="structured-agent-no-activity">{labels.noRecentAgentActivity}</div>
                      )}
                    </SubagentDetailAnchor>
                  )
                })}
              </div>
            )}
          </div>
        )}
      </section>
    )
  }

  const tool = data.tool ?? 'wait'
  const callStatus = data.callStatus ?? 'completed'
  const isSend = tool === 'sendInput' || tool === 'sendMessage'
  const delivered = isSend && callStatus === 'completed'
  const count = data.agents.length
  let title: string
  if (delivered) {
    title = language === 'en'
      ? (count ? `Message sent to ${count} sub-agent${count === 1 ? '' : 's'}` : 'Message sent')
      : (count ? `消息已发给 ${count} 个子智能体` : '消息已发送')
  } else if (isSend) {
    title = language === 'en' ? 'Send message' : '发送消息'
  } else if (tool === 'wait') {
    title = count ? labels.agentsCount(count) : labels.agents
  } else {
    title = `${labels.agentTool[tool]} ${count === 1 ? formatAgentName(data.agents[0]!) : labels.agents}`
  }

  return (
    <section className="structured-agents-card">
      <div className="structured-agents-header">
        <span className="structured-agents-icon" aria-hidden="true">☷</span>
        <div className="structured-agents-heading">
          <div className="structured-agents-title-row">
            <span className="structured-agents-title">{title}</span>
            {!delivered && (
              <span className={`structured-agents-call-status is-${callStatus}`}>
                {labels.agentCallStatus[callStatus]}
              </span>
            )}
          </div>
        </div>
      </div>

      {data.prompt ? (
        <div className="structured-agents-prompt">
          {data.prompt}
        </div>
      ) : null}

      {data.agents.length > 0 ? (
        <div className="structured-agents-list">
          {data.agents.map((agent) => {
            const agentName = formatAgentName(agent)
            const statusLabel = labels.agentStatus[agent.status]
            return (
              <div key={agent.threadId} className={`structured-agent-row is-${agent.status}`}>
                <div className="structured-agent-main">
                  <span className="structured-agent-name" title={agent.threadId}>{agentName}</span>
                  {tool === 'spawnAgent' && agent.status === 'pendingInit' ? null : (
                    <span className="structured-agent-status">{statusLabel}</span>
                  )}
                  {agent.message ? (
                    <span className="structured-agent-message">{agent.message}</span>
                  ) : null}
                </div>
              </div>
            )
          })}
        </div>
      ) : null}
    </section>
  )
}

// 只合并展开窗口内发给不同收件人的同一条指令。原始调用保留用于计数、定位及重发记录。
const groupAgentSends = (items: StructuredToolGroupItem[]) => {
  const result: StructuredToolGroupItem[] = []
  for (const item of items) {
    const last = result.at(-1)
    if (last?.kind === 'agents' && item.kind === 'agents') {
      const prior = last.data
      const call = item.data
      const target = call.agents[0]
      if (target && call.agents.length === 1 && prior.agents.length &&
        (call.tool === 'sendInput' || call.tool === 'sendMessage') && prior.tool === call.tool &&
        call.prompt?.trim() && prior.prompt === call.prompt &&
        prior.model === call.model && prior.reasoningEffort === call.reasoningEffort &&
        prior.callStatus === 'completed' && call.callStatus === 'completed' &&
        !isFailedAgentCall(prior) && !isFailedAgentCall(call) &&
        !prior.agents.some(agent => agent.threadId === target.threadId)) {
        result[result.length - 1] = {
          ...last, data: { ...prior, agents: [...prior.agents, target] },
        }
        continue
      }
    }
    result.push(item)
  }
  return result
}

const StructuredToolGroupCardView = ({
  language,
  items,
  collapsed: groupCollapsed,
  readingItemCount,
  onToggle: toggleGroup,
  entryId,
  entryRef,
  workspacePath,
  onOpenFile,
  skillPaths,
}: {
  language: AppLanguage
  items: StructuredToolGroupItem[]
  readingItemCount?: number
  collapsed: boolean
  onToggle: () => void
  entryId?: string
  entryRef?: (node: HTMLElement | null) => void
  workspacePath: string
  onOpenFile?: (relativePath: string, options?: { line?: number }) => void
  skillPaths?: SkillFilePathLookup
}) => {
  // 普通命令在流式尾部强制展开，子智能体已有实时面板，历史仅在用户点击时展开。
  const isAgentGroup = items[0]?.kind === 'agents'
  const singleRow = items.length === 1 && items[0]?.kind === 'tool' && items[0].data.inline
  const hasFailure = items.some(item => item.kind === 'agents' ? isFailedAgentCall(item.data)
    : item.kind === 'tool' && item.data.status === 'failed')
  const [showAgents, setShowAgents] = useState(false)
  const collapsed = isAgentGroup ? !showAgents : !singleRow && groupCollapsed
  const onToggle = isAgentGroup ? () => setShowAgents(open => !open) : toggleGroup
  const summary = buildToolGroupSummary(items, language)
  const labels = getStructuredLabels(language)
  const [revealedOlderItemCount, setRevealedOlderItemCount] = useState(0)
  const { hiddenItemCount, visibleItems } = getStructuredToolGroupRenderWindow(
    items,
    revealedOlderItemCount + Math.max(0, items.length - (readingItemCount ?? items.length)),
  )
  const nextRevealCount = Math.min(structuredToolGroupRevealBatchCount, hiddenItemCount)

  const header = singleRow ? null : (
    <div className="structured-group-header">
      <div
        className={`structured-group-summary-row${isAgentGroup ? ' is-agents' : ''}${hasFailure ? ' is-failed' : ''}`}
        aria-expanded={!collapsed}
        role="button"
        tabIndex={0}
        onClick={onToggle}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault()
            onToggle()
          }
        }}
      >
        <span className="structured-group-summary-leading">
          <span className={`structured-group-chevron${collapsed ? '' : ' is-open'}`}>&#x25B6;</span>
          <span className="structured-group-summary-text">{summary}</span>
        </span>
        <span className="structured-group-summary-count" aria-hidden="true">{items.length}</span>
      </div>
    </div>
  )

  if (collapsed) {
    return (
      <article
        ref={entryRef}
        className="message message-assistant structured-command-group"
        data-renderable-id={entryId}
      >
        {header}
      </article>
    )
  }

  return (
    <article
      ref={entryRef}
      className="message message-assistant structured-command-group"
      data-renderable-id={entryId}
    >
      {header}
      {hiddenItemCount > 0 ? (
        <div className="structured-group-window-note">
          <span>{labels.olderActivityHidden(hiddenItemCount)}</span>
          <button
            type="button"
            className="structured-group-reveal-button"
            onClick={() => {
              setRevealedOlderItemCount((current) => current + structuredToolGroupRevealBatchCount)
            }}
          >
            {labels.revealOlderActivity(nextRevealCount)}
          </button>
        </div>
      ) : null}
      <div className="structured-command-stack">
        {(isAgentGroup ? groupAgentSends(visibleItems) : visibleItems).map((item) =>
          item.kind === 'agents' ? (
            <StructuredAgentsCard key={item.message.id} language={language} data={item.data} />
          ) : item.kind === 'command' ? (
            <StructuredCommandCard
              key={item.message.id}
              language={language}
              data={item.data}
            />
          ) : item.kind === 'edits' ? (
            <StructuredEditsCard
              key={item.message.id}
              language={language}
              data={item.data}
              workspacePath={workspacePath}
              onOpenFile={onOpenFile}
            />
          ) : (
            <StructuredToolCard
              key={item.message.id}
              language={language}
              data={item.data}
              workspacePath={workspacePath}
              onOpenFile={onOpenFile}
              skillPaths={skillPaths}
            />
          ),
        )}
      </div>
    </article>
  )
}

const getStructuredDiffLineClass = (line: string) => {
  if (line.startsWith('@@')) {
    return 'structured-diff-line is-hunk'
  }

  if (line.startsWith('+') && !line.startsWith('+++')) {
    return 'structured-diff-line is-added'
  }

  if (line.startsWith('-') && !line.startsWith('---')) {
    return 'structured-diff-line is-removed'
  }

  return 'structured-diff-line is-context'
}

export const StructuredDiffBlock = ({ patch }: { patch: string }) => {
  const lines = patch.split(/\r?\n/)

  return (
    <div className="structured-diff-block">
      {lines.map((line, index) => (
        <div key={`${index}:${line}`} className={getStructuredDiffLineClass(line)}>
          {line || ' '}
        </div>
      ))}
    </div>
  )
}

const StructuredInlineDiffPreview = ({ patch }: { patch: string }) => {
  const rows = buildStructuredDiffPreviewLines(patch)

  return (
    <div className="structured-inline-diff-preview" aria-hidden="true">
      {rows.map((row) => (
        <div
          key={row.key}
          className={`structured-inline-diff-row is-${row.kind}`}
        >
          <span className="structured-inline-diff-marker">{row.marker}</span>
          <code className="structured-inline-diff-code">{row.content || ' '}</code>
        </div>
      ))}
    </div>
  )
}

const splitStructuredEditPath = (path: string) => {
  const lastSlashIndex = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\'))

  if (lastSlashIndex < 0) {
    return {
      directory: null,
      fileName: path,
    }
  }

  return {
    directory: path.slice(0, lastSlashIndex + 1),
    fileName: path.slice(lastSlashIndex + 1),
  }
}

export const StructuredEditsCard = ({
  language,
  data,
  workspacePath,
  onOpenFile,
}: {
  language: AppLanguage
  data: StructuredEditsMessage
  workspacePath: string
  onOpenFile?: (relativePath: string, options?: { line?: number }) => void
}) => {
  const labels = getStructuredLabels(language)
  const openFileReference = useFileReferenceOpener(workspacePath, onOpenFile)

  return (
    <section className="structured-edits-card">
      <div className="structured-edits-list">
        {data.files.map((file) => {
          const { directory, fileName } = splitStructuredEditPath(file.path)
          const openPath = onOpenFile ? resolveOpenableFilePath(workspacePath, file.path) : null
          const summaryContent = (
            <>
              <div className="structured-edits-copy">
                <div className="structured-edits-title-row">
                  <div className="structured-edits-title">
                    <code
                      className="structured-edits-path structured-edits-path-name"
                      title={fileName}
                    >
                      {fileName}
                    </code>
                    {directory ? (
                      <span className="structured-edits-paths" title={directory}>
                        <span className="structured-edits-path-directory">{directory}</span>
                      </span>
                    ) : null}
                  </div>
                  {(file.addedLines > 0 || file.removedLines > 0) ? (
                    <div className="structured-edits-stats">
                      {file.addedLines > 0 ? (
                        <span className="structured-diff-stat is-added">{`+${file.addedLines}`}</span>
                      ) : null}
                      {file.removedLines > 0 ? (
                        <span className="structured-diff-stat is-removed">{`-${file.removedLines}`}</span>
                      ) : null}
                    </div>
                  ) : null}
                </div>
                {file.originalPath && file.originalPath !== file.path ? (
                  <div className="structured-edits-meta-row">
                    <span className="structured-edits-origin" title={file.originalPath}>
                      <span className="structured-edits-arrow" aria-hidden="true">←</span>
                      <code className="structured-edits-path is-original">{file.originalPath}</code>
                    </span>
                  </div>
                ) : null}
              </div>
            </>
          )

          return (
            <article key={`${file.path}:${file.kind}`} className="structured-edits-file">
              {openPath && isMessageImageReferencePath(openPath) ? (
                <button
                  type="button"
                  className="structured-edits-summary structured-edits-summary-button"
                  title={file.path}
                  aria-label={labels.openFile(file.path)}
                  data-open-file-path={openPath}
                  onClick={(event) => openFileReference(openPath, undefined, event.currentTarget)}
                >
                  {summaryContent}
                </button>
              ) : (
                // 文本文件行左键不再开 tab（2026-12-08 ADE 口径）；右键菜单照常能打开。
                <div
                  className="structured-edits-summary"
                  title={file.path}
                  data-open-file-path={openPath ?? undefined}
                >
                  {summaryContent}
                </div>
              )}
              {file.patchOmittedReason ? (
                <div className="structured-edits-omitted" role="note">
                  {labels.patchOmitted(file.patchOmittedReason)}
                </div>
              ) : (
                <StructuredPreviewBlock
                  language={language}
                  previewText={file.patch}
                  dialogTitle={labels.filePatch(file.path)}
                  variant="code"
                  actionPlacement="footer"
                  renderPreviewContent={() => <StructuredInlineDiffPreview patch={file.patch} />}
                  renderDialogContent={() => <StructuredDiffBlock patch={file.patch} />}
                />
              )}
            </article>
          )
        })}
      </div>
    </section>
  )
}

const areStructuredToolGroupCardPropsEqual = (
  previous: Parameters<typeof StructuredToolGroupCardView>[0],
  next: Parameters<typeof StructuredToolGroupCardView>[0],
) => {
  if (
    previous.language !== next.language ||
    previous.collapsed !== next.collapsed ||
    previous.readingItemCount !== next.readingItemCount ||
    previous.entryId !== next.entryId ||
    previous.workspacePath !== next.workspacePath ||
    previous.skillPaths !== next.skillPaths ||
    Boolean(previous.onOpenFile) !== Boolean(next.onOpenFile) ||
    previous.items.length !== next.items.length
  ) {
    return false
  }

  for (let index = 0; index < next.items.length; index += 1) {
    const previousItem = previous.items[index]
    const nextItem = next.items[index]
    if (!previousItem || !nextItem) {
      return false
    }

    if (previousItem.kind !== nextItem.kind || previousItem.message !== nextItem.message) {
      return false
    }
  }

  return true
}

export const StructuredToolGroupCard = memo(
  StructuredToolGroupCardView,
  areStructuredToolGroupCardPropsEqual,
)
StructuredToolGroupCard.displayName = 'StructuredToolGroupCard'

const getTodoPriorityLabel = (
  labels: ReturnType<typeof getStructuredLabels>,
  priority: StructuredTodoMessage['items'][number]['priority'],
) => {
  switch (priority) {
    case 'high':
      return labels.priorityHigh
    case 'medium':
      return labels.priorityMedium
    case 'low':
      return labels.priorityLow
    default:
      return ''
  }
}

export const StructuredTodoCard = ({
  language,
  data,
}: {
  language: AppLanguage
  data: StructuredTodoMessage
}) => {
  const labels = getStructuredLabels(language)
  const completedCount = data.items.filter((item) => item.status === 'completed').length
  const previousItemsRef = useRef<StructuredTodoMessage['items'] | null>(null)
  useEffect(() => {
    previousItemsRef.current = data.items
  }, [data.items])

  return (
    <section className="structured-todo-card">
      <div className="structured-todo-header">
        <span className="structured-block-label">{labels.tasks}</span>
        <span className="structured-todo-summary">
          {labels.tasksCompleted(completedCount, data.items.length)}
        </span>
      </div>

      {data.items.length === 0 ? (
        <div className="structured-todo-empty">{labels.noTasks}</div>
      ) : (
        <div className="structured-todo-list">
          {data.items.map((item) => {
            const priorityLabel = getTodoPriorityLabel(labels, item.priority)
            const detail =
              item.status === 'in_progress' && item.activeForm && item.activeForm !== item.content
                ? item.activeForm
                : null
            return (
              <article
                key={item.id}
                className={`structured-todo-item is-${item.status}`}
              >
                <div className="structured-todo-main">
                  <span className={`structured-todo-status is-${item.status}`} aria-hidden="true">
                    {item.status === 'completed' ? '\u2713' : item.status === 'in_progress' ? '\u25CF' : ''}
                  </span>

                  <div className="structured-todo-copy">
                    <div className="structured-todo-title-row">
                      <span className="structured-todo-title">{item.content}</span>
                      {priorityLabel ? (
                        <span className={`structured-todo-badge is-priority is-${item.priority}`}>
                          {priorityLabel}
                        </span>
                      ) : null}
                    </div>

                    {detail ? <div className="structured-todo-detail">{detail}</div> : null}
                  </div>
                </div>
              </article>
            )
          })}
        </div>
      )}
    </section>
  )
}

// 会话底部的沉底任务面板：比转录里的任务卡更紧凑，点标题行收起 / 展开。
// 收起后只剩一行「任务 · 当前在做的那一项 · 1/5」（2026-11-30 用户要求「悬停在会话底部、小一些、可收起」）。
export const StructuredTodoDock = ({
  language,
  data,
}: {
  language: AppLanguage
  data: StructuredTodoMessage
}) => {
  const labels = getStructuredLabels(language)
  const [collapsed, setCollapsed] = useState(false)
  const completedCount = data.items.filter((item) => item.status === 'completed').length
  const allDone = completedCount === data.items.length
  const currentItem =
    data.items.find((item) => item.status === 'in_progress') ??
    data.items.find((item) => item.status === 'pending') ??
    null
  const currentText = allDone
    ? labels.tasksAllDone
    : currentItem
      ? currentItem.status === 'in_progress' && currentItem.activeForm
        ? currentItem.activeForm
        : currentItem.content
      : ''
  const toggleLabel = collapsed ? labels.expandTasks : labels.collapseTasks

  return (
    <section
      className={`structured-todo-dock${collapsed ? ' is-collapsed' : ''}${allDone ? ' is-all-done' : ''}`}
      data-testid="todo-dock"
    >
      <button
        type="button"
        className="structured-todo-dock-toggle"
        aria-expanded={!collapsed}
        aria-label={toggleLabel}
        title={toggleLabel}
        onClick={() => setCollapsed((value) => !value)}
      >
        <span className="structured-todo-dock-label">{labels.tasks}</span>
        <span className="structured-todo-dock-current">{collapsed || allDone ? currentText : ''}</span>
        <span className="structured-todo-dock-progress">
          {completedCount}/{data.items.length}
        </span>
        <ChevronDownIcon className="structured-todo-dock-chevron" aria-hidden="true" />
      </button>

      {collapsed ? null : (
        <ol className="structured-todo-dock-list">
          {data.items.map((item) => (
            <li key={item.id} className={`structured-todo-dock-item is-${item.status}`}>
              <span className={`structured-todo-dock-status is-${item.status}`} aria-hidden="true">
                {item.status === 'completed' ? '✓' : item.status === 'in_progress' ? '●' : ''}
              </span>
              <span className="structured-todo-dock-title" title={item.content}>
                {item.status === 'in_progress' && item.activeForm ? item.activeForm : item.content}
              </span>
            </li>
          ))}
        </ol>
      )}
    </section>
  )
}

export const AskUserQuestionCard = ({
  data,
  answerKey,
  answeredOption,
  onSelectOption,
  language,
}: {
  data: StructuredAskUserMessage
  answerKey: string
  answeredOption: string | null
  onSelectOption: (label: string) => void
  language: AppLanguage
}) => {
  const isAnswered = answeredOption !== null
  const OTHER_LABEL = 'Other'
  const totalQuestions = data.questions.length
  const isMulti = totalQuestions > 1

  const cachedDraft = isAnswered ? null : getAskUserDraft(answerKey)
  // selections[i] holds the chosen label (or Other) for question i; null = unanswered.
  const [selections, setSelections] = useState<(string | null)[]>(() => {
    if (isAnswered && !isMulti) {
      return [answeredOption]
    }
    const base = new Array(totalQuestions).fill(null) as (string | null)[]
    if (cachedDraft?.selected != null) {
      base[0] = cachedDraft.selected
    }
    return base
  })
  const [otherTexts, setOtherTexts] = useState<string[]>(() => {
    const base = new Array(totalQuestions).fill('') as string[]
    if (cachedDraft?.otherText) {
      base[0] = cachedDraft.otherText
    }
    return base
  })
  const [currentIndex, setCurrentIndex] = useState(0)
  const [lastSubmittedItemId, setLastSubmittedItemId] = useState<string | null>(null)
  const otherInputRef = useRef<HTMLInputElement>(null)
  const cardRef = useRef<HTMLElement>(null)
  const submitStartedRef = useRef<string | null>(null)
  const isSubmitting = !isAnswered && lastSubmittedItemId === answerKey

  const current = data.questions[currentIndex] ?? data.questions[0]!
  const selected = selections[currentIndex] ?? null
  const otherText = otherTexts[currentIndex] ?? ''

  const setSelected = (value: string | null) => {
    setSelections((prev) => {
      const next = prev.slice()
      next[currentIndex] = value
      return next
    })
    if (!isAnswered && !isMulti) {
      setAskUserDraft(answerKey, { selected: value, otherText })
    }
  }

  const setOtherText = (value: string) => {
    setOtherTexts((prev) => {
      const next = prev.slice()
      next[currentIndex] = value
      return next
    })
    if (!isAnswered && !isMulti) {
      setAskUserDraft(answerKey, { selected, otherText: value })
    }
  }

  const labels = language === 'en'
    ? {
        submit: 'Submit answers',
        submitted: 'Submitted',
        escHint: 'Esc to cancel',
        lockedHint: 'Selection locked',
        other: 'Other',
        prev: 'Previous',
        next: 'Next',
      }
    : {
        submit: '提交回答',
        submitted: '已提交',
        escHint: 'Esc 取消',
        lockedHint: '选择已锁定',
        other: '其他',
        prev: '上一题',
        next: '下一题',
      }

  const allAnswered = data.questions.every((_, idx) => selections[idx] !== null)

  const resolveAnswerLabel = (idx: number): string => {
    const sel = selections[idx]
    if (sel === null) return ''
    if (sel === OTHER_LABEL) return (otherTexts[idx] ?? '').trim() || OTHER_LABEL
    return sel
  }

  const handleSubmit = () => {
    if (isAnswered || submitStartedRef.current === answerKey) return
    if (!allAnswered) return

    submitStartedRef.current = answerKey
    setLastSubmittedItemId(answerKey)

    if (isMulti) {
      const combined = data.questions
        .map((q, idx) => `[${idx + 1}] ${q.question} → ${resolveAnswerLabel(idx)}`)
        .join('\n')
      onSelectOption(combined)
    } else {
      onSelectOption(resolveAnswerLabel(0))
    }
    clearAskUserDraft(answerKey)
  }

  useEffect(() => {
    if (answeredOption !== null) {
      submitStartedRef.current = null
    }
  }, [answerKey, answeredOption, isAnswered])

  useEffect(() => {
    if (!isAnswered) {
      const handler = (e: KeyboardEvent) => {
        if (e.key !== 'Enter' && e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return
        // 症状：在输入框按 Enter 发消息会连带提交选中的选项、Shift+Enter 换行被吞、方向键翻题不移光标；
        //   同屏多张未答卡一起响应。根因（2026-11-20 审查）：window 监听不看事件目标、不分卡。
        // 决策：不改挂到卡片根节点——焦点离开卡片（点了消息区空白、落在 body）时原本也能按 Enter 提交，挂根节点会丢掉这一体验。
        const target = e.target instanceof HTMLElement ? e.target : null
        if (shouldAskUserIgnoreKey({
          key: e.key,
          isComposing: e.isComposing,
          targetEditable: isAskUserKeyTargetEditable(target),
          targetIsOwnOtherInput: target !== null && target === otherInputRef.current,
        })) return
        const cardNodes = Array.from(document.querySelectorAll<HTMLElement>('.ask-user-card'))
        const ownerIndex = pickAskUserKeyboardOwnerIndex(cardNodes.map((node) => ({
          answered: node.classList.contains('is-answered'),
          hidden: node.closest('.pane-tab-panel:not(.is-active)') !== null,
          containsTarget: target !== null && node.contains(target),
        })))
        if (ownerIndex < 0 || cardNodes[ownerIndex] !== cardRef.current) return
        if (e.key === 'Enter' && allAnswered) {
          e.preventDefault()
          handleSubmit()
        } else if (isMulti && e.key === 'ArrowLeft' && currentIndex > 0) {
          e.preventDefault()
          setCurrentIndex(currentIndex - 1)
        } else if (isMulti && e.key === 'ArrowRight' && currentIndex < totalQuestions - 1) {
          e.preventDefault()
          setCurrentIndex(currentIndex + 1)
        }
      }
      window.addEventListener('keydown', handler)
      return () => window.removeEventListener('keydown', handler)
    }
  })

  const goPrev = () => {
    if (currentIndex > 0) setCurrentIndex(currentIndex - 1)
  }
  const goNext = () => {
    if (currentIndex < totalQuestions - 1) setCurrentIndex(currentIndex + 1)
  }

  const answeredForRadio = isAnswered && !isMulti ? answeredOption : selected

  return (
    <section ref={cardRef} className={`ask-user-card${isAnswered ? ' is-answered' : ''}`}>
      <div className="ask-user-title-bar">
        <span className="ask-user-title">{current.header || labels.other}</span>
        {isMulti ? (
          <span className="ask-user-pager">
            <button
              type="button"
              className="ask-user-nav-btn"
              disabled={currentIndex === 0}
              onClick={goPrev}
              aria-label={labels.prev}
              title={labels.prev}
            >
              ‹
            </button>
            <span className="ask-user-counter">
              {currentIndex + 1} / {totalQuestions}
              {selections[currentIndex] !== null ? ' ✓' : ''}
            </span>
            <button
              type="button"
              className="ask-user-nav-btn"
              disabled={currentIndex === totalQuestions - 1}
              onClick={goNext}
              aria-label={labels.next}
              title={labels.next}
            >
              ›
            </button>
          </span>
        ) : null}
      </div>

      <div className="ask-user-question">{current.question}</div>

      <div className="ask-user-options">
        {current.options.map((option) => {
          const isChecked = answeredForRadio === option.label
          const isDimmed = isAnswered && !isMulti && answeredOption !== option.label
          return (
            <label
              key={option.label}
              className={`ask-user-option${isChecked ? ' is-selected' : ''}${isDimmed ? ' is-dimmed' : ''}`}
            >
              <span className={`ask-user-radio${isChecked ? ' is-checked' : ''}`} />
              <span className="ask-user-option-body">
                <span className="ask-user-option-label">{option.label}</span>
                {option.description ? (
                  <span className="ask-user-option-desc">{option.description}</span>
                ) : null}
              </span>
              <input
                type="radio"
                name={`ask-user-${answerKey}-${currentIndex}`}
                className="ask-user-radio-input"
                checked={isChecked}
                disabled={isAnswered || isSubmitting}
                onChange={() => setSelected(option.label)}
              />
            </label>
          )
        })}

        {/* Other option */}
        <label
          className={`ask-user-option${selected === OTHER_LABEL ? ' is-selected' : ''}${isAnswered && !isMulti && answeredOption !== OTHER_LABEL ? ' is-dimmed' : ''}`}
        >
          <span className={`ask-user-radio${selected === OTHER_LABEL ? ' is-checked' : ''}`} />
          <span className="ask-user-option-body">
            <span className="ask-user-option-label">{labels.other}</span>
          </span>
          <input
            type="radio"
            name={`ask-user-${answerKey}-${currentIndex}`}
            className="ask-user-radio-input"
            checked={selected === OTHER_LABEL}
            disabled={isAnswered || isSubmitting}
            onChange={() => {
              setSelected(OTHER_LABEL)
              requestAnimationFrame(() => otherInputRef.current?.focus())
            }}
          />
        </label>

        {selected === OTHER_LABEL && !isAnswered ? (
          <input
            ref={otherInputRef}
            type="text"
            className="ask-user-other-input"
            value={otherText}
            disabled={isSubmitting}
            onChange={(e) => setOtherText(e.target.value)}
            placeholder="..."
          />
        ) : null}
      </div>

      <div className={`ask-user-footer${isAnswered ? ' is-answered' : ''}`}>
        <button
          type="button"
          className="ask-user-submit"
          disabled={isAnswered || !allAnswered || isSubmitting}
          onClick={handleSubmit}
        >
          {isAnswered ? labels.submitted : labels.submit}
        </button>
        <span className="ask-user-esc-hint">
          {isAnswered ? labels.lockedHint : labels.escHint}
        </span>
      </div>
    </section>
  )
}

export type ChangesSummaryFile = {
  path: string
  addedLines: number
  removedLines: number
  patchOmittedReason?: StreamEditedFile['patchOmittedReason']
}

const splitChangesSummaryPath = (path: string) => {
  const trimmedPath = path.replace(/[\\/]+$/, '')

  if (!trimmedPath) {
    return {
      fileName: path,
      directory: '',
    }
  }

  const separatorIndex = Math.max(trimmedPath.lastIndexOf('/'), trimmedPath.lastIndexOf('\\'))

  if (separatorIndex < 0) {
    return {
      fileName: trimmedPath,
      directory: '',
    }
  }

  return {
    fileName: trimmedPath.slice(separatorIndex + 1) || trimmedPath,
    directory: trimmedPath.slice(0, separatorIndex),
  }
}

const CHANGE_PREVIEW_LIMIT = 5

export const ChangesSummaryCard = ({
  language,
  files,
  workspacePath,
  onOpenFile,
}: {
  language: AppLanguage
  files: ChangesSummaryFile[]
  workspacePath: string
  onOpenFile?: (relativePath: string, options?: { line?: number }) => void
}) => {
  const labels = getStructuredLabels(language)
  const openFileReference = useFileReferenceOpener(workspacePath, onOpenFile)
  const [expanded, setExpanded] = useState(false)
  const listId = useId()
  const listRef = useRef<HTMLDivElement>(null)
  const remaining = files.length - CHANGE_PREVIEW_LIMIT
  const visibleFiles = expanded ? files : files.slice(0, CHANGE_PREVIEW_LIMIT)
  const totalAdded = files.reduce((sum, f) => sum + f.addedLines, 0)
  const totalRemoved = files.reduce((sum, f) => sum + f.removedLines, 0)
  const omittedFileCount = files.filter((file) => file.patchOmittedReason).length

  return (
    <section className="changes-summary-card">
      <div className="changes-summary-header">
        <span className="changes-summary-total">
          {labels.totalChanges(files.length, totalAdded, totalRemoved, omittedFileCount)}
        </span>
      </div>
      <div ref={listRef} id={listId} className="changes-summary-list" data-expanded={expanded}>
        {visibleFiles.map((file) => {
          const { fileName, directory } = splitChangesSummaryPath(file.path)
          const openPath = onOpenFile ? resolveOpenableFilePath(workspacePath, file.path) : null
          const fileContent = (
            <>
              <div className="changes-summary-file-copy" title={file.path}>
                <span className="changes-summary-name">{fileName}</span>
                {directory ? <span className="changes-summary-path">{directory}</span> : null}
              </div>
              <div className="changes-summary-stats">
                {file.patchOmittedReason ? (
                  <span className="changes-summary-omitted" title={labels.patchOmitted(file.patchOmittedReason)}>
                    {labels.patchOmittedShort}
                  </span>
                ) : null}
                {!file.patchOmittedReason && file.addedLines > 0 && (
                  <span className="structured-diff-stat is-added">{`+${file.addedLines}`}</span>
                )}
                {!file.patchOmittedReason && file.removedLines > 0 && (
                  <span className="structured-diff-stat is-removed">{`-${file.removedLines}`}</span>
                )}
              </div>
            </>
          )

          return openPath && isMessageImageReferencePath(openPath) ? (
            <button
              key={file.path}
              type="button"
              className="changes-summary-file changes-summary-file-button"
              title={file.path}
              aria-label={labels.openFile(file.path)}
              data-open-file-path={openPath}
              onClick={(event) => openFileReference(openPath, undefined, event.currentTarget)}
            >
              {fileContent}
            </button>
          ) : (
            // 文本文件行左键不再开 tab（2026-12-08 ADE 口径）；右键菜单照常能打开。
            <div
              key={file.path}
              className="changes-summary-file"
              title={file.path}
              data-open-file-path={openPath ?? undefined}
            >
              {fileContent}
            </div>
          )
        })}
      </div>
      {remaining > 0 && (
        <button
          type="button"
          className="changes-summary-toggle"
          aria-expanded={expanded}
          aria-controls={listId}
          onClick={() => {
            if (expanded && listRef.current) listRef.current.scrollTop = 0
            setExpanded(!expanded)
          }}
        >
          <ChevronDownIcon aria-hidden="true" />
          {expanded ? labels.collapseFiles : labels.showMoreFiles(remaining)}
        </button>
      )}
    </section>
  )
}

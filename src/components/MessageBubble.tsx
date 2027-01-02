import { memo, useState } from 'react'
import { assistantBody } from '../../shared/assistant-control-markers'

import {
  getChatMessageAttachments,
  getImageAttachmentUrl,
} from '../../shared/chat-attachments'
import {
  formatLocalizedTime,
  formatMessageHoverTimestamp,
  getLocaleText,
  getMessageLabel,
} from '../../shared/i18n'
import type { AppLanguage, ChatMessage, ImageAttachment } from '../../shared/schema'
import { isReflectionPrompt, reflectionNotice } from '../../shared/reflection'
import type { CardRecoveryStatus } from '../stream-recovery-feedback'
import { formatRunDuration, readRunDurationMs } from '../run-duration-summary'
import { dispatchOpenSettings, resolveSystemErrorActions } from '../onboarding-guidance'
import { isContextExcludedMessage } from '../stream-recovery'
import {
  getAskUserAnswerKey,
  parseStructuredAgentsMessage,
  parseStructuredAskUserMessage,
  parseStructuredCommandMessage,
  parseStructuredEditsMessage,
  parseStructuredReasoningMessage,
  parseStructuredTodoMessage,
  parseStructuredToolMessage,
} from './chat-card-parsing'
import {
  getStreamingLabel,
  getStructuredLabels,
  renderMarkdown,
  renderMessageMarkdown,
  summarizeReasoningPreview,
} from './chat-card-rendering'
import { describeTurnWaste, describeTurnWasteInline, readTurnWasteMeta } from './turn-waste'
import { GitBranchIcon } from './Icons'
import { GifStillImage } from './GifStillImage'
import { ImageLightbox } from './ImageLightbox'
import {
  AskUserQuestionCard,
  ChangesSummaryCard,
  StructuredAgentsCard,
  StructuredCommandCard,
  StructuredEditsCard,
  StructuredPreviewBlock,
  StructuredTodoCard,
  StructuredToolCard,
} from './StructuredBlocks'
import { MessageImageSnapshotContext } from './message-image-snapshot-context'
import type { ChangesSummaryFile } from './StructuredBlocks'
import {
  areMessageBubblePropsEqual,
  shouldUsePlainStreamingAssistantRender,
  type MessageBubbleProps,
} from './message-bubble-memo'

const parseChangesSummaryFiles = (raw: string | undefined): ChangesSummaryFile[] => {
  try {
    const parsed = JSON.parse(raw ?? '[]')
    return Array.isArray(parsed) ? parsed as ChangesSummaryFile[] : []
  } catch {
    return []
  }
}

const MessageAttachments = ({
  language,
  attachments,
}: {
  language: AppLanguage
  attachments: ImageAttachment[]
}) => {
  const text = getLocaleText(language)
  const labels = getStructuredLabels(language)
  const [previewIndex, setPreviewIndex] = useState<number | null>(null)
  const pictures = attachments.filter(file => file.mimeType !== 'audio/wav')
  const images = pictures.map((attachment, index) => ({
    src: getImageAttachmentUrl(attachment.id),
    alt: attachment.fileName || text.pastedImageAlt(index + 1),
  }))

  return (
    <>
      <div className="message-attachment-list">
        {attachments.filter(file => file.mimeType === 'audio/wav').map(file => (
          <span className="wav-attachment" key={file.id} title={file.fileName}>♪ {file.fileName}</span>
        ))}
        {pictures.map((attachment, index) => {
          const altText = images[index]!.alt

          return (
            <button
              key={attachment.id}
              type="button"
              className="message-attachment-frame"
              aria-label={labels.openDetails(altText)}
              onClick={() => setPreviewIndex(index)}
            >
              <GifStillImage
                className="message-attachment-image"
                src={images[index]!.src}
                mimeType={attachment.mimeType}
                alt={altText}
                loading="lazy"
              />
            </button>
          )
        })}
      </div>
      {previewIndex !== null ? (
        <ImageLightbox
          images={images}
          initialIndex={previewIndex}
          onClose={() => setPreviewIndex(null)}
        />
      ) : null}
    </>
  )
}

export const StreamingIndicator = ({
  messages,
  language,
  recoveryStatus,
  onManualRecoverStream,
}: {
  messages: ChatMessage[]
  language: AppLanguage
  recoveryStatus?: CardRecoveryStatus
  onManualRecoverStream?: () => void
}) => {
  const locale = getLocaleText(language)
  const defaultLabel = getStreamingLabel(messages, language)
  const wait = recoveryStatus?.kind === 'codex-wait' ? recoveryStatus : undefined
  const recover = wait ? wait.retry : onManualRecoverStream
  let label = defaultLabel
  let recoveryClass: string | null = null
  if (wait?.toolInput) {
    label = locale.codexToolInput
  } else if (wait) {
    label = wait.retrying
      ? locale.streamRecoveryNativeReconnecting
      : wait.retry ? locale.codexWaitRetry : locale.codexWaitSlow
  } else if (recoveryStatus?.kind === 'reconnecting') {
    label = locale.streamRecoveryReconnecting(recoveryStatus.attempt, recoveryStatus.max)
    recoveryClass = 'is-reconnecting'
  } else if (recoveryStatus?.kind === 'native-reconnecting') {
    label = locale.streamRecoveryNativeReconnecting
    recoveryClass = 'is-reconnecting'
  } else if (recoveryStatus?.kind === 'resumed') {
    label = locale.streamRecoveryResumed
    recoveryClass = 'is-resumed'
  } else if (recoveryStatus?.kind === 'failed') {
    label =
      recoveryStatus.autoRetryAt !== undefined
        ? locale.streamRecoveryAutoRetryScheduled(
            new Date(recoveryStatus.autoRetryAt).toLocaleTimeString(language === 'en' ? 'en-US' : 'zh-CN', {
              hour: '2-digit',
              minute: '2-digit',
            }),
            recoveryStatus.autoRetryAttempt ?? 1,
          )
        : locale.streamRecoveryFailed
    recoveryClass = 'is-failed'
  }
  const className = recoveryClass
    ? `streaming-indicator streaming-recovery ${recoveryClass}`
    : 'streaming-indicator'
  return (
    <div className={className} role="status" aria-live="polite">
      <span className="streaming-dots" aria-hidden="true">
        <span />
        <span />
        <span />
      </span>
      <span className="streaming-label">
        {label}
        {wait?.toolInput ? (
          <span className="streaming-tool-input" aria-live="off">
            {` · ${locale.codexToolInputProgress(wait.toolInput.fragments, wait.toolInput.elapsedSeconds)}`}
          </span>
        ) : null}
      </span>
      {recover ? (
        <button
          type="button"
          className="streaming-manual-recover-button"
          onClick={recover}
        >
          {wait ? locale.codexWaitReconnect : locale.streamRecoveryManualResume}
        </button>
      ) : null}
    </div>
  )
}

const MessageContent = ({
  language,
  message,
  workspacePath,
  answeredOption,
  onSelectAskUserOption,
  onOpenFile,
  skillPaths,
  isStickyPreview = false,
  isStreamingTail = false,
}: {
  language: AppLanguage
  message: ChatMessage
  workspacePath: string
  answeredOption: string | null
  onSelectAskUserOption: (answerKey: string, label: string) => void
  onOpenFile?: (relativePath: string, options?: { line?: number }) => void
  skillPaths?: MessageBubbleProps['skillPaths']
  isStickyPreview?: boolean
  isStreamingTail?: boolean
}) => {
  if (message.meta?.kind === 'log') {
    return <pre className="message-log-text">{message.content}</pre>
  }

  if (message.meta?.kind === 'changes-summary') {
    const files = parseChangesSummaryFiles(message.meta.structuredData)
    if (files.length > 0) {
      return (
        <div className="message-content">
          <ChangesSummaryCard
            language={language}
            files={files}
            workspacePath={workspacePath}
            onOpenFile={onOpenFile}
          />
        </div>
      )
    }
  }

  const askUser = parseStructuredAskUserMessage(message)
  if (askUser) {
    const answerKey = getAskUserAnswerKey(message)
    return (
      <div className="message-content">
        <AskUserQuestionCard
          key={answerKey}
          data={askUser}
          answerKey={answerKey}
          answeredOption={answeredOption}
          onSelectOption={(label) => onSelectAskUserOption(answerKey, label)}
          language={language}
        />
      </div>
    )
  }

  const reasoning = parseStructuredReasoningMessage(message)
  if (reasoning) {
    const labels = getStructuredLabels(language)

    return (
      <div className="message-content">
        <section className="structured-reasoning-card structured-reasoning-minimal">
          <span className="structured-block-label structured-reasoning-label">{labels.thinking}</span>
          <StructuredPreviewBlock
            language={language}
            previewText={summarizeReasoningPreview(reasoning.text)}
            dialogTitle={labels.thinking}
            variant="prose"
            renderDialogContent={() => (
              <div className="structured-block-body structured-preview-prose">{renderMarkdown(reasoning.text, workspacePath, language)}</div>
            )}
          />
        </section>
      </div>
    )
  }

  const edits = parseStructuredEditsMessage(message)
  if (edits) {
    return (
      <div className="message-content">
        <StructuredEditsCard
          language={language}
          data={edits}
          workspacePath={workspacePath}
          onOpenFile={onOpenFile}
        />
      </div>
    )
  }

  const todo = parseStructuredTodoMessage(message)
  if (todo) {
    return (
      <div className="message-content">
        <StructuredTodoCard language={language} data={todo} />
      </div>
    )
  }

  const agents = parseStructuredAgentsMessage(message)
  if (agents) {
    return (
      <div className="message-content">
        <StructuredAgentsCard language={language} data={agents} />
      </div>
    )
  }

  const tool = parseStructuredToolMessage(message)
  if (tool) {
    return (
      <div className="message-content">
        <StructuredToolCard
          language={language}
          data={tool}
          workspacePath={workspacePath}
          onOpenFile={onOpenFile}
          skillPaths={skillPaths}
        />
      </div>
    )
  }

  const command = parseStructuredCommandMessage(message)
  if (command) {
    return (
      <div className="message-content">
        <StructuredCommandCard language={language} data={command} />
      </div>
    )
  }

  const attachments = getChatMessageAttachments(message)
  const previewText = message.content.trim()
  const hasTextContent = previewText.length > 0

  return (
    <div className={`message-content${isStickyPreview ? ' is-sticky-preview' : ''}`}>
      {attachments.length > 0 ? <MessageAttachments language={language} attachments={attachments} /> : null}
      {hasTextContent ? (
        isStickyPreview ? (
          <div className="message-sticky-preview-text">{previewText}</div>
        ) : message.role === 'user' ? (
          <p className="message-literal-text">{message.content}</p>
        ) : shouldUsePlainStreamingAssistantRender(message, isStreamingTail) ? (
          <p className="message-streaming-plain">{assistantBody(message)}</p>
        ) : (
          <MessageImageSnapshotContext.Provider value={message.id}>
            {renderMessageMarkdown(message, workspacePath, language)}
          </MessageImageSnapshotContext.Provider>
        )
      ) : null}
    </div>
  )
}

const MessageBubbleView = ({
  language,
  message,
  workspacePath,
  answeredOption,
  onSelectAskUserOption,
  onOpenFile,
  skillPaths,
  isStickyToTop = false,
  onForkFromHere,
  entryRef,
  isStreamingTail = false,
}: MessageBubbleProps) => {
  if (isReflectionPrompt(message)) {
    return (
      <div ref={entryRef} className="message-entry message-entry-system" data-renderable-id={message.id}>
        <div className="message-reflection-notice" role="note">
          {reflectionNotice(language, message.meta?.quickMessageName)}
        </div>
      </div>
    )
  }
  if (message.meta?.kind === 'log' && message.meta.driver === 'light') {
    return (
      <div ref={entryRef} className="message-entry message-entry-system" data-renderable-id={message.id}>
        <div className="message-driver-note" role="note">{message.content}</div>
      </div>
    )
  }
  const runDurationMs = readRunDurationMs(message)
  if (runDurationMs !== null) {
    // 这一轮有额外消耗（回合收尾记在同一条消息的 meta 上）就在耗时后面追加一小段，悬停看完整说明；
    // 没有就和以前一模一样（docs/specs/token-waste-indicator）。
    const waste = readTurnWasteMeta(message.meta)
    const wasteInline = describeTurnWasteInline(waste, language)
    return (
      <div
        ref={entryRef}
        className="message-entry message-entry-system message-entry-run-duration"
        data-renderable-id={message.id}
      >
        <div
          className="message-run-duration"
          role="note"
          title={wasteInline ? describeTurnWaste(waste, language)?.tooltip : undefined}
        >
          {formatRunDuration(runDurationMs, language)}
          {wasteInline ? <span className="message-run-duration-waste">{` · ${wasteInline}`}</span> : null}
        </div>
      </div>
    )
  }

  const structuredKind = message.meta?.kind
  const text = getLocaleText(language)
  const showForkAction = Boolean(onForkFromHere) && message.role === 'user'
  const systemErrorActions = resolveSystemErrorActions(message, language)
  const actualModel = message.role === 'assistant' && !structuredKind
    ? message.meta?.model?.trim()
    : ''

  const contextExcluded = isContextExcludedMessage(message)

  const article = (
    <article
      title={contextExcluded ? text.messageExcludedFromContext : undefined}
      className={`message message-${message.role}${contextExcluded ? ' message-context-excluded' : ''}${structuredKind === 'log' ? ' message-is-log' : ''}${structuredKind && structuredKind !== 'log' ? ` message-is-structured message-is-${structuredKind}` : ''}${isStickyToTop ? ' is-sticky-anchor' : ''}`}
      data-message-id={message.id}
    >
      <div className="message-topline">
        <span className="message-role">{getMessageLabel(language, message)}</span>
        {actualModel ? <span className="message-model-pill">实际模型：{actualModel}</span> : null}
        <time dateTime={message.createdAt} title={formatMessageHoverTimestamp(language, message.createdAt)}>{formatLocalizedTime(language, message.createdAt)}</time>
      </div>
      <MessageContent
        language={language}
        message={message}
        workspacePath={workspacePath}
        answeredOption={answeredOption}
        onSelectAskUserOption={onSelectAskUserOption}
        onOpenFile={onOpenFile}
        skillPaths={skillPaths}
        isStickyPreview={isStickyToTop && message.role === 'user'}
        isStreamingTail={isStreamingTail}
      />
      {systemErrorActions.length > 0 ? (
        <div className="message-system-actions">
          {systemErrorActions.map((item) => (
            <button
              key={item.id}
              type="button"
              className="btn btn-ghost message-system-action-btn"
              onClick={() => dispatchOpenSettings(item.target)}
            >
              {item.label}
            </button>
          ))}
        </div>
      ) : null}
    </article>
  )

  const action = showForkAction ? (
    <div className="message-actions message-actions-outside">
      <button
        type="button"
        className="message-fork-btn"
        title={text.forkConversation}
        aria-label={text.forkConversation}
        onClick={onForkFromHere}
      >
        <GitBranchIcon />
      </button>
    </div>
  ) : null

  const content = (
    <>
      {article}
      {action}
    </>
  )

  return (
    <div
      ref={entryRef}
      className={`message-entry message-entry-${message.role}`}
      data-renderable-id={message.id}
    >
      <div
        className={`message-entry-shell${isStickyToTop ? ' message-sticky-shell' : ''}`}
        data-sticky-message-id={isStickyToTop ? message.id : undefined}
      >
        {content}
      </div>
    </div>
  )
}

export const MessageBubble = memo(MessageBubbleView, areMessageBubblePropsEqual)
MessageBubble.displayName = 'MessageBubble'

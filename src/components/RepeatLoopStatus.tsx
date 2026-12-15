import { useState } from 'react'
import { getLocaleText } from '../../shared/i18n'
import type { AppLanguage, ChatCard, RepeatLoopBatch } from '../../shared/schema'
import { loadSessionHistoryEntry } from '../api'
import { latestTurnEndedByManualStop } from './chat-auto-urge'
import { renderMarkdown, summarizeReasoningPreview } from './chat-card-rendering'
import { groupRepeatLoopResults } from './repeat-loop'
import { ChevronDownIcon, RefreshIcon } from './Icons'

type ReportProps = {
  card: ChatCard
  language: AppLanguage
  workspacePath: string
}
type Result = RepeatLoopBatch['results'][number]

const RoundReply = ({ card, language, workspacePath, result, label }: ReportProps & {
  result: Result
  label: string
}) => {
  const [open, setOpen] = useState(false)
  const [fullReply, setFullReply] = useState<string | null>()
  const text = getLocaleText(language)
  const preview = summarizeReasoningPreview(result.reply)
  const canExpand = result.truncated || preview !== result.reply || preview.length > 48
  const toggle = async () => {
    setOpen(!open)
    if (open || !result.truncated || fullReply) return
    try {
      const messages = result.archiveEntryId
        ? (await loadSessionHistoryEntry({ entryId: result.archiveEntryId })).entry.messages
        : card.messages
      setFullReply(messages.find(message => message.id === result.messageId)?.content ?? null)
    } catch {
      setFullReply(null)
    }
  }
  const content = (
    <>
      <span className="repeat-loop-number">{label}</span>
      <span className="repeat-loop-preview">{preview || text.repeatLoopEmpty}{result.truncated && '…'}</span>
      {canExpand && <ChevronDownIcon aria-hidden="true" />}
    </>
  )
  return (
    <li>
      {canExpand ? (
        <button type="button" className="repeat-loop-row" aria-expanded={open} onClick={toggle}>
          {content}
        </button>
      ) : <div className="repeat-loop-row">{content}</div>}
      {open && (
        <div className="repeat-loop-reply message-content">
          {renderMarkdown(fullReply || result.reply, workspacePath, language)}
          {result.truncated && !fullReply && <small>{fullReply === null ? text.repeatLoopUnavailable : '…'}</small>}
        </div>
      )}
    </li>
  )
}

const Report = ({ card, language, workspacePath, expanded, title, caption, batch }: ReportProps & {
  expanded: boolean
  title: string
  caption: string
  batch: RepeatLoopBatch
}) => {
  const [open, setOpen] = useState(expanded)
  const text = getLocaleText(language)
  return (
    <section className="repeat-loop-status repeat-loop-report">
      <button type="button" className="repeat-loop-heading" aria-expanded={open} onClick={() => setOpen(!open)}>
        <RefreshIcon aria-hidden="true" />
        <strong>{title}</strong>
        <span>{caption}</span>
        <ChevronDownIcon aria-hidden="true" />
      </button>
      {open && (
        <ol className="repeat-loop-results" aria-label={text.repeatLoopReport}>
          {groupRepeatLoopResults(batch).map(({ first, last, result }) => (
            <RoundReply
              key={first}
              result={result}
              label={first === last ? text.repeatLoopRun(first) : text.repeatLoopRange(first, last)}
              card={card}
              language={language}
              workspacePath={workspacePath}
            />
          ))}
          {batch.completed > batch.results.length && <li className="repeat-loop-earlier">{text.repeatLoopRecent(batch.results.length)}</li>}
        </ol>
      )}
    </section>
  )
}

export const RepeatLoopStatus = ({ card, active, language, workspacePath }: ReportProps & { active: boolean }) => {
  const text = getLocaleText(language)
  const batch = card.repeatLoopBatch
  if (!batch || (batch.finished && active)) {
    return (
      <div className="repeat-loop-status" role="status">
        <span className="repeat-loop-status-icon" aria-hidden="true"><RefreshIcon /></span>
        <span className="repeat-loop-status-copy">
          <strong>
            {text.repeatLoopStatusLabel}
            {card.repeatLoopRemaining !== undefined && ' · ' + text.repeatLoopRun(1, 1 + card.repeatLoopRemaining)}
          </strong>
          <span>{text.repeatLoopStatusHint}</span>
        </span>
      </div>
    )
  }
  const run = batch.completed + 1
  const total = card.repeatLoopRemaining === undefined ? undefined : run + card.repeatLoopRemaining
  const stopped = !batch.finished && card.status === 'idle' && latestTurnEndedByManualStop(card.messages)
  const failed = !batch.finished && card.status === 'error'
  const last = !batch.finished && (!active || card.repeatLoopRemaining === 0)
  const caption = failed ? text.repeatLoopError
    : stopped ? text.repeatLoopStopped
    : last ? text.repeatLoopLast
    : text.repeatLoopCompleted(batch.completed)
  const expanded = batch.finished || stopped || failed
  return (
    <Report
      key={expanded ? 'settled' : 'running'}
      card={card}
      language={language}
      workspacePath={workspacePath}
      batch={batch}
      title={batch.finished ? text.repeatLoopReport : text.repeatLoopRun(run, total)}
      caption={caption}
      expanded={expanded}
    />
  )
}

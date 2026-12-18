import { useState } from 'react'
import { getLocaleText } from '../../shared/i18n'
import type { AppLanguage, ChatCard, RepeatLoopBatch } from '../../shared/schema'
import { loadSessionHistoryEntry } from '../api'
import { latestTurnEndedByManualStop } from './chat-auto-urge'
import { renderMarkdown, summarizeReasoningPreview } from './chat-card-rendering'
import { getRepeatLoopProgress, getRepeatLoopReply, groupRepeatLoopResults, type ContinueLoopRun } from './repeat-loop'
import { ChevronDownIcon, GitBranchIcon, RefreshIcon } from './Icons'

type ReportProps = {
  card: ChatCard
  language: AppLanguage
  workspacePath: string
  onContinueLoopRun?: ContinueLoopRun
}
type Result = RepeatLoopBatch['results'][number]

// 展开列表底部的轮次时只滚动汇总本身，不能带动外层工作台或聊天记录。
const revealActions = (actions: HTMLDivElement | null) => {
  const list = actions?.closest('.repeat-loop-results')
  if (!actions || !list) return
  const overflow = actions.getBoundingClientRect().bottom - list.getBoundingClientRect().bottom
  if (overflow > 0) list.scrollTop += Math.ceil(overflow)
}

const RoundReply = ({ card, language, workspacePath, result, first, last, onContinueLoopRun }: ReportProps & {
  result: Result
  first: number
  last: number
}) => {
  const [open, setOpen] = useState(false)
  const [fullReply, setFullReply] = useState<string | null>()
  const [selection, setSelection] = useState('')
  const [status, setStatus] = useState<'idle' | 'opening' | 'failed'>('idle')
  const text = getLocaleText(language)
  const grouped = first !== last
  const run = grouped ? Number(selection) : first
  const opening = status === 'opening'
  const preview = summarizeReasoningPreview(result.reply)
  const showDetails = open && (result.truncated || preview !== result.reply || preview.length > 48)
  const continueRun = async () => {
    if (!onContinueLoopRun || opening || !run) return
    setStatus('opening')
    const opened = await onContinueLoopRun(card, run).catch(() => false)
    setStatus(opened ? 'idle' : 'failed')
  }
  const toggle = async () => {
    setOpen(!open)
    if (open || !result.truncated || fullReply) return
    try {
      const messages = result.archiveEntryId
        ? (await loadSessionHistoryEntry({ entryId: result.archiveEntryId })).entry.messages
        : card.messages
      const message = messages.find(entry => entry.id === result.messageId)
      setFullReply(message ? getRepeatLoopReply([message]).reply : null)
    } catch {
      setFullReply(null)
    }
  }
  return (
    <li className={showDetails ? 'repeat-loop-expanded' : undefined}>
      <button type="button" className="repeat-loop-row" aria-expanded={open} onClick={toggle}>
        <span className="repeat-loop-number">{grouped ? text.repeatLoopRange(first, last) : text.repeatLoopRun(first)}</span>
        {!showDetails && <span className="repeat-loop-preview">{preview || text.repeatLoopEmpty}{result.truncated && '…'}</span>}
        <ChevronDownIcon aria-hidden="true" />
      </button>
      {open && onContinueLoopRun && (
        <div className="repeat-loop-actions" ref={revealActions}>
          {grouped && (
            <select
              aria-label={text.repeatLoopChooseRun}
              value={selection}
              disabled={opening}
              onChange={event => { setSelection(event.target.value); setStatus('idle') }}
            >
              <option value="" disabled>{text.repeatLoopChooseRun}</option>
              {Array.from({ length: last - first + 1 }, (_, i) =>
                <option key={first + i} value={first + i}>{text.repeatLoopRun(first + i)}</option>,
              )}
            </select>
          )}
          <button type="button" disabled={!run || opening} onClick={continueRun}>
            <GitBranchIcon aria-hidden="true" />
            {opening ? text.repeatLoopOpening : text.repeatLoopContinue}
          </button>
          {status === 'failed' && <span role="alert">{text.repeatLoopOpenFailed}</span>}
        </div>
      )}
      {showDetails && (
        <div className="repeat-loop-reply message-content">
          {/* 摘要与全文均已经按原消息判断过控制标记，不对丢失上下文的结果再解析。 */}
          {renderMarkdown(fullReply || result.reply, workspacePath, language, false)}
          {result.truncated && !fullReply && <small>{fullReply === null ? text.repeatLoopUnavailable : '…'}</small>}
        </div>
      )}
    </li>
  )
}

const Report = ({ card, language, workspacePath, expanded, title, caption, batch, onContinueLoopRun }: ReportProps & {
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
              first={first}
              last={last}
              onContinueLoopRun={onContinueLoopRun}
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

export const RepeatLoopStatus = ({ card, active, language, workspacePath, onContinueLoopRun }: ReportProps & { active: boolean }) => {
  const text = getLocaleText(language)
  const batch = card.repeatLoopBatch
  const { run, total } = getRepeatLoopProgress(card)
  if (!batch || (batch.finished && active)) {
    return (
      <div className="repeat-loop-status" role="status">
        <span className="repeat-loop-status-icon" aria-hidden="true"><RefreshIcon /></span>
        <span className="repeat-loop-status-copy">
          <strong>
            {text.repeatLoopStatusLabel}
            {total !== undefined && ' · ' + text.repeatLoopRun(run, total)}
          </strong>
          <span>{text.repeatLoopStatusHint}</span>
        </span>
      </div>
    )
  }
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
      onContinueLoopRun={onContinueLoopRun}
      language={language}
      workspacePath={workspacePath}
      batch={batch}
      title={batch.finished ? text.repeatLoopReport : text.repeatLoopRun(run, total)}
      caption={caption}
      expanded={expanded}
    />
  )
}

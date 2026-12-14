import { useLayoutEffect, useRef, useState } from 'react'
import { getLocaleText } from '../../shared/i18n'
import type { AppLanguage, QueuedSendRequest } from '../../shared/schema'
import type { QueuedSendHandler, QueuedSendSummary } from './deferred-send-queue'

type Props = {
  cardId: string
  queue: readonly QueuedSendRequest[]
  summary: QueuedSendSummary
  language: AppLanguage
  onChange?: QueuedSendHandler
  onSendNow?: () => void
  onCancel?: () => void
}

export const QueuedSendNotice = ({
  cardId, queue, summary, language, onChange, onSendNow, onCancel,
}: Props) => {
  const text = getLocaleText(language)
  const [expanded, setExpanded] = useState(false)
  const [edit, setEdit] = useState<{ id: string; prompt: string } | null>(null)
  const editingId = useRef<string | null>(null)
  const disclosure = useRef<HTMLButtonElement>(null)
  const preview = text.queuedSendSummary(summary.count, summary.nextPreview, summary.nextAttachmentCount)

  useLayoutEffect(() => () => {
    const id = editingId.current
    if (id) onChange?.(cardId, { type: 'discard', id })
  }, [cardId, onChange])

  const finish = (save: boolean) => {
    if (!edit) return
    editingId.current = null
    setEdit(null)
    onChange?.(cardId, save
      ? { type: 'save', id: edit.id, prompt: edit.prompt }
      : { type: 'discard', id: edit.id })
    disclosure.current?.focus({ preventScroll: true })
  }

  return (
    <div className="composer-queued-send composer-queue">
      <div className="composer-queue-header">
        <button
          ref={disclosure}
          type="button"
          className="composer-queued-send-action composer-queue-toggle"
          aria-expanded={expanded}
          onClick={() => {
            if (expanded) finish(false)
            setExpanded(!expanded)
          }}
        >
          {text.queuedSendCount(summary.count)}
        </button>
        {!expanded ? (
          <span className="composer-queued-send-text" role="status" title={preview}>
            {text.wakeTimerQueuePreview(summary.nextPreview, summary.nextAttachmentCount)}
          </span>
        ) : null}
        <button
          type="button"
          className="composer-queued-send-action composer-queue-now"
          disabled={!onSendNow || edit?.id === queue[0]?.id}
          onClick={onSendNow}
        >
          {expanded && summary.count > 1 ? text.queuedSendFirstNow : text.queuedSendNow}
        </button>
        <button type="button" className="composer-queued-send-action" onClick={onCancel} disabled={!onCancel}>
          {expanded ? text.queuedSendWithdrawAll : text.queuedSendCancel}
        </button>
      </div>
      {expanded ? (
        <ol className="composer-queue-list">
          {queue.map((item, index) => {
            const editing = edit?.id === item.id
            const names = item.attachments.map((attachment) => attachment.fileName).join(', ')
            const canSave = editing && (edit.prompt.trim() !== '' || item.attachments.length > 0)
            return (
              <li key={item.id} className="composer-queue-entry">
                <span aria-hidden="true">{index + 1}</span>
                {editing ? (
                  <div className="composer-queue-edit">
                    <textarea
                      autoFocus
                      rows={2}
                      aria-label={text.queuedSendEdit}
                      value={edit.prompt}
                      onChange={(event) => setEdit({ id: item.id, prompt: event.currentTarget.value })}
                      onKeyDown={(event) => {
                        if (event.nativeEvent.isComposing) return
                        if (event.key === 'Escape' || (event.key === 'Enter' && (event.ctrlKey || event.metaKey))) {
                          event.preventDefault()
                          event.stopPropagation()
                          if (event.key === 'Escape') finish(false)
                          else if (canSave) finish(true)
                        }
                      }}
                    />
                    {names && <span className="composer-queued-send-text" title={names}>{names}</span>}
                    <div className="composer-queue-buttons">
                      <button type="button" className="composer-queued-send-action" disabled={!canSave} onClick={() => finish(true)}>
                        {text.queuedSendSave}
                      </button>
                      <button type="button" className="composer-queued-send-action" onClick={() => finish(false)}>
                        {text.queuedSendDiscard}
                      </button>
                    </div>
                  </div>
                ) : (
                  <>
                    <span className="composer-queued-send-text" title={[item.prompt, names].filter(Boolean).join('\n')}>
                      {item.prompt || names}
                      {item.prompt && names ? <span className="composer-queue-files"> · {names}</span> : null}
                    </span>
                    <div className="composer-queue-buttons">
                      <button
                        type="button"
                        className="composer-queued-send-action"
                        disabled={!onChange || !!edit}
                        onClick={() => {
                          if (!onChange?.(cardId, { type: 'begin', id: item.id })) return
                          editingId.current = item.id
                          setEdit({ id: item.id, prompt: item.prompt })
                        }}
                      >
                        {text.queuedSendEdit}
                      </button>
                      <button
                        type="button"
                        className="composer-queued-send-action"
                        disabled={!onChange}
                        onClick={() => onChange?.(cardId, { type: 'withdraw', id: item.id })}
                      >
                        {text.queuedSendWithdraw}
                      </button>
                    </div>
                  </>
                )}
              </li>
            )
          })}
        </ol>
      ) : null}
    </div>
  )
}

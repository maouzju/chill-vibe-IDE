import type { ChatMessage, SessionHistoryHit } from './schema.js'
import { isReflectionPrompt } from './reflection.js'

// A lower-case mapping can expand (İ → i + combining dot). Only walk code points in
// that uncommon case: the offsets for highlighting must still address the original.
const originalRange = (body: string, start: number, end: number) => {
  let source = 0
  let folded = 0
  let from = 0
  for (const char of body) {
    if (folded <= start) from = source
    source += char.length
    folded += char.toLocaleLowerCase().length
    if (folded >= end) break
  }
  return [from, source] as const
}

// Detach short excerpts: V8 slices can otherwise retain entire message bodies during a broad search.
const excerpt = (body: string, start: number, end: number) =>
  Array.from(body.slice(start, end)).join('')

// Match literal input (including code punctuation). Slice before touching whitespace so a
// multi-megabyte message cannot wind up in a search result. CSS folds newlines into one line.
export const findSessionHistoryHit = (
  messages: readonly { id?: unknown; createdAt?: unknown; content?: unknown }[],
  normalizedQuery: string,
): SessionHistoryHit | undefined => {
  if (!normalizedQuery) return
  for (const message of messages) {
    const body = message?.content
    if (typeof body !== 'string' || isReflectionPrompt(message)) continue
    const lower = body.toLocaleLowerCase()
    const index = lower.indexOf(normalizedQuery)
    if (index < 0) continue
    const last = index + normalizedQuery.length
    const [start, end] = lower.length === body.length ? [index, last] : originalRange(body, index, last)
    const left = Math.max(start - 24, 0)
    const right = Math.min(end + 72, body.length)
    return {
      messageId: typeof message.id === 'string' ? message.id.slice(0, 256) : '',
      createdAt: typeof message.createdAt === 'string' ? message.createdAt.slice(0, 64) : '',
      before: (left ? '…' : '') + excerpt(body, left, start),
      match: excerpt(body, start, Math.min(start + 96, end)),
      after: end - start > 96 ? '…' : excerpt(body, end, right) + (right < body.length ? '…' : ''),
    }
  }
}

export const resolveSessionHistoryHit = (messages: ChatMessage[], hit: SessionHistoryHit) => {
  const original = hit.before.replace(/^…/, '') + hit.match + hit.after.replace(/…$/, '')
  return messages.find(message => message.id === hit.messageId && message.content.includes(hit.match))
    ?? messages.find(message => message.createdAt === hit.createdAt && message.content.includes(original))
}

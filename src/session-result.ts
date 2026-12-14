import type { ChatMessage } from '../shared/schema'
import { parseConfidentCloseMarker, stripConfidentCloseMarkers } from '../shared/confident-close-marker'
import { stripAgentPendingMarkers } from '../shared/agent-pending-marker'

const sentences = new Intl.Segmenter(undefined, { granularity: 'sentence' })

/** No previous turn, tool output or hidden control text in one-line result previews. */
export const latestResultSummary = (messages: readonly ChatMessage[]): string => {
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i]!
    if (message.role === 'user') break
    if (message.role !== 'assistant' || !message.content.trim() || message.meta?.kind) continue
    const tail = message.content.slice(-4096)
    const summary = parseConfidentCloseMarker(tail)?.summary
    const lines = stripAgentPendingMarkers(stripConfidentCloseMarkers(tail)).split(/\r?\n/)
    const line = lines.reverse().find(item => item.trim() && !/^\s*(?:\*\*)?已解决[。！!]?(?:\*\*)?\s*$/u.test(item))
    const text = (summary || line || lines[0] || '')
      .replace(/!?\[([^\]]*)\]\([^)]+\)/g, '$1')
      .replace(/^[\s#>*-]+|\*\*|\x60/g, '')
      .replace(/\s+/g, ' ').trim()
    let result = text
    if (!summary) {
      for (const sentence of sentences.segment(text)) result = sentence.segment.trim()
    }
    if (result) return result.length > 120 ? result.slice(0, 119) + '…' : result
  }
  return ''
}

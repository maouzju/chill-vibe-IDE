import type { ChatMessage } from '../shared/schema'
import { parseConfidentCloseMarker, stripConfidentCloseMarkers } from '../shared/confident-close-marker'
import { stripAgentPendingMarkers } from '../shared/agent-pending-marker'

/** No previous turn, tool output or hidden control text in one-line result previews. */
export const latestResultSummary = (messages: readonly ChatMessage[]): string => {
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i]!
    if (message.role === 'user') break
    if (message.role !== 'assistant' || !message.content.trim() || message.meta?.kind) continue
    const summary = parseConfidentCloseMarker(message.content)?.summary
    const lines = stripAgentPendingMarkers(stripConfidentCloseMarkers(message.content)).split(/\r?\n/)
    const meaningful = lines.map(line => line.trim()).filter(line =>
      line && !/^已解决[。！!]?$/u.test(line) && !/^\x60\x60\x60/.test(line),
    )
    const result = (summary || meaningful.at(-1) || lines.at(-1) || '')
      .replace(/!?\[([^\]]*)\]\([^)]+\)/g, '$1')
      .replace(/^[\s#>*-]+|\*\*|\x60/g, '')
      .replace(/\s+/g, ' ').trim()
    if (result) return result.length > 120 ? result.slice(0, 119) + '…' : result
  }
  return ''
}

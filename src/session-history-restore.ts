import type {
  AppState,
  ChatMessage,
  InternalSessionHistoryLoadRequest,
  InternalSessionHistoryLoadResponse,
  SessionHistoryEntry,
  SessionHistoryHit,
} from '../shared/schema'
import { resolveSessionHistoryHit } from '../shared/session-history-hit'
import { retireUntrackedClaudeAgents } from '../shared/claude-agent-push'

type RestoreState = Pick<AppState, 'sessionHistory'>

type ResolveSessionHistoryEntryOptions = {
  entryId: string
  hit?: SessionHistoryHit
  state: RestoreState
  loadEntry: (request: InternalSessionHistoryLoadRequest) => Promise<InternalSessionHistoryLoadResponse>
}

const isCompleteSessionHistoryEntry = (entry: SessionHistoryEntry) => {
  const expectedMessageCount = Math.max(
    typeof entry.messageCount === 'number' ? entry.messageCount : 0,
    entry.messages.length,
  )

  return !entry.compactedFromCardId && !entry.messagesPreview && entry.messages.length >= expectedMessageCount
}

// App dispatches each import to two reducers; the generated card IDs can differ. The
// imported message array survives both passes, and this association never crosses IPC.
const historyFocus = new WeakMap<ChatMessage[], ChatMessage>()
export const getHistoryFocus = (messages: ChatMessage[]) => historyFocus.get(messages)
export const clearHistoryFocus = (messages: ChatMessage[]) => historyFocus.delete(messages)

export const resolveSessionHistoryEntryForRestore = async ({
  entryId,
  hit,
  state,
  loadEntry,
}: ResolveSessionHistoryEntryOptions): Promise<SessionHistoryEntry> => {
  const localEntry = state.sessionHistory.find((entry) => entry.id === entryId)

  const response: InternalSessionHistoryLoadResponse = localEntry && isCompleteSessionHistoryEntry(localEntry)
    ? { entry: localEntry }
    : await loadEntry(hit ? { entryId, hit } : { entryId })
  if (!hit) return response.entry
  const messages = retireUntrackedClaudeAgents(response.entry.messages.slice())
  const focus = response.focusMessage ?? resolveSessionHistoryHit(messages, hit)
  if (focus) historyFocus.set(messages, focus)
  return { ...response.entry, messages }
}

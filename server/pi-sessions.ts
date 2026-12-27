import path from 'node:path'
import type { Provider } from '../shared/schema.js'
import { getAppDataDir } from './app-paths.js'

export const sessionRoot = () => path.join(getAppDataDir(), 'pi-sessions')
const piIdPattern = /^pi-(codex|claude|gemini)-(?:chat-)?[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/

export const piSessionFile = (id: string, provider: Provider) =>
  piIdPattern.exec(id)?.[1] === provider ? path.join(sessionRoot(), id + '.jsonl') : undefined

// An output-limited answer with text already ended in the live stream. Recovery
// must not silently start another paid turn for the same answer.
export const piAnswerEnded = (reason: unknown, text: string) =>
  (reason === 'stop' || reason === 'length') && Boolean(text.trim())

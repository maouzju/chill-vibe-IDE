import { open } from 'node:fs/promises'
import { basename, isAbsolute } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'

type Completion = { threadId: string; turnId: string; itemId: string }

// Codex 0.177.3 reports audio eviction as ContextCompaction too. The wire item only
// has an id. Match its persisted completion, not the last compaction in the file:
// several can share one turn. Never parse a whole replacement history (51 MB observed).
export function readAudioEvictionEvidence(tail: Buffer, { threadId, turnId, itemId }: Completion, partial = false) {
  const item = tail.lastIndexOf(`"item":{"type":"ContextCompaction","id":${JSON.stringify(itemId)}}`)
  if (item < 0 || tail.indexOf(10, item) < 0) return undefined
  let end = tail.lastIndexOf(10, item)
  const identity = `"thread_id":${JSON.stringify(threadId)},"turn_id":${JSON.stringify(turnId)}`
  if (!tail.subarray(end + 1, item).includes(`"type":"event_msg","payload":{"type":"item_completed",${identity},`)) {
    return false
  }
  while (end > 0) {
    const start = tail.lastIndexOf(10, end - 1) + 1
    const row = tail.subarray(start, end)
    const header = row.subarray(0, 160)
    // CLI refreshes the environment and usage between replacing history and completing the item.
    if (header.includes('"type":"world_state",') || header.includes('"type":"turn_context",') ||
        header.includes('"type":"thread_settings_applied",') || header.includes('"type":"event_msg","payload":{"type":"token_count",')) {
      end = start - 1
      continue
    }
    if ((start > 0 || !partial) && !header.includes('"type":"compacted","payload":{"message":"","replacement_history":[')) return false
    const usage = row.lastIndexOf(`"compaction_response_id":null,"latest_token_usage_record":{${identity},`)
    if (usage < 0) return false
    const history = row.lastIndexOf('],"replacement_history_metadata":[{"history_sequence":1,', usage)
    if (history < 0) return false
    // Old audio anywhere in the history isn't evidence. Check only the final tool
    // result of this turn, optionally followed by CLI developer reminders.
    const output = Math.max(
      row.lastIndexOf('{"type":"custom_tool_call_output",', history),
      row.lastIndexOf('{"type":"function_call_output",', history),
    )
    if (output < 0) return false
    try {
      const [tool, ...rest] = JSON.parse(`[${row.toString('utf8', output, history)}]`)
      return tool.internal_chat_message_metadata_passthrough?.turn_id === turnId &&
        Array.isArray(tool.output) && tool.output.some((part: { type?: string; audio_url?: string }) =>
          part.type === 'input_audio' && part.audio_url?.startsWith('data:audio/')) &&
        rest.every((item: { type?: string; role?: string }) => item.type === 'message' && item.role === 'developer')
    } catch {
      return false
    }
  }
  return false
}

export async function isCodexAudioEviction(file: string, completion: Completion): Promise<boolean> {
  if (!isAbsolute(file) || !basename(file).startsWith('rollout-') ||
      !file.endsWith(`-${completion.threadId}.jsonl`)) return false

  // stdout can beat the rollout writer. Bound both the read and the wait; inaccessible
  // or unfamiliar rollouts must not disable normal compaction.
  const signal = AbortSignal.timeout(400)
  const probe = async () => {
    for (const wait of [0, 50, 150]) {
      if (wait) await delay(wait, undefined, { signal })
      const handle = await open(file, 'r').catch(() => null)
      if (!handle) continue
      try {
        const { size } = await handle.stat()
        const length = Math.min(size, 2 * 1024 * 1024)
        const tail = Buffer.allocUnsafe(length)
        const { bytesRead } = await handle.read(tail, 0, length, size - length)
        const result = readAudioEvictionEvidence(tail.subarray(0, bytesRead), completion, size > length)
        if (result !== undefined) return result
      } finally {
        await handle.close()
      }
    }
    return false
  }
  return Promise.race([
    probe().catch(() => false),
    new Promise<false>(resolve => signal.addEventListener('abort', () => resolve(false), { once: true })),
  ])
}

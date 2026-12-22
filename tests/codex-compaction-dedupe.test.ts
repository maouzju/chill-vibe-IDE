import assert from 'node:assert/strict'
import test from 'node:test'

import { createCodexCompactionActivityDeduper } from '../server/codex-compaction-dedupe.ts'
import { readAudioEvictionEvidence } from '../server/codex-audio-eviction.ts'

test('old audio in a real summary, another turn or incomplete evidence cannot hide compaction', () => {
  const ids = { threadId: 'root', turnId: 'turn', itemId: 'item' }
  const identity = { thread_id: 'root', turn_id: 'turn' }
  const audio = {
    type: 'custom_tool_call_output',
    output: [{ type: 'input_audio', audio_url: 'data:audio/mpeg;base64,YQ==' }],
    internal_chat_message_metadata_passthrough: { turn_id: 'turn' },
  }
  const payload = {
    message: '', replacement_history: [audio],
    replacement_history_metadata: [{ history_sequence: 1, sampled_through_sequence: 9 }],
    compaction_response_id: null,
    latest_token_usage_record: { ...identity, session_id: 'root' },
  }
  const tail = (override: Record<string, unknown>) => Buffer.from([
    { type: 'compacted', payload: { ...payload, ...override } },
    { type: 'event_msg', payload: { type: 'token_count', info: {} } },
    { type: 'event_msg', payload: { type: 'item_completed', ...identity, item: { type: 'ContextCompaction', id: 'item' } } },
  ].map(row => JSON.stringify(row) + '\n').join(''))

  assert.equal(readAudioEvictionEvidence(tail({}), ids), true)
  assert.equal(readAudioEvictionEvidence(tail({ message: 'real summary' }), ids), false)
  assert.equal(readAudioEvictionEvidence(tail({ replacement_history_metadata: [{ history_sequence: 10 }] }), ids), false)
  assert.equal(readAudioEvictionEvidence(tail({ replacement_history: [audio, { type: 'message', role: 'assistant' }] }), ids), false)
  assert.equal(readAudioEvictionEvidence(tail({ replacement_history: [
    { ...audio, internal_chat_message_metadata_passthrough: { turn_id: 'old' } },
  ] }), ids), false)
  assert.equal(readAudioEvictionEvidence(tail({}), { ...ids, threadId: 'child' }), false)
  assert.equal(readAudioEvictionEvidence(tail({}), { ...ids, itemId: 'new' }), undefined)
  assert.equal(readAudioEvictionEvidence(tail({}).subarray(0, -1), ids), undefined)
})

const createCompactionActivity = (itemId: string) => ({
  itemId,
  kind: 'compaction' as const,
  status: 'completed' as const,
  trigger: 'auto' as const,
})

test('suppresses a thread/compacted notification that immediately follows a contextCompaction item', () => {
  const deduper = createCodexCompactionActivityDeduper()

  assert.equal(
    deduper.shouldEmit(
      {
        method: 'item/completed',
        params: {
          item: {
            id: 'compact-item-1',
            type: 'contextCompaction',
          },
        },
      },
      createCompactionActivity('compact-item-1'),
    ),
    true,
  )

  assert.equal(
    deduper.shouldEmit(
      {
        method: 'thread/compacted',
        params: {
          turnId: 'turn-1',
        },
      },
      createCompactionActivity('turn-1'),
    ),
    false,
  )
})

test('suppresses the reverse duplicate ordering too', () => {
  const deduper = createCodexCompactionActivityDeduper()

  assert.equal(
    deduper.shouldEmit(
      {
        method: 'thread/compacted',
        params: {
          turnId: 'turn-1',
        },
      },
      createCompactionActivity('turn-1'),
    ),
    true,
  )

  assert.equal(
    deduper.shouldEmit(
      {
        method: 'item/completed',
        params: {
          item: {
            id: 'compact-item-1',
            type: 'contextCompaction',
          },
        },
      },
      createCompactionActivity('compact-item-1'),
    ),
    false,
  )
})

test('allows a later compaction again after the stream moves on', () => {
  const deduper = createCodexCompactionActivityDeduper()

  assert.equal(
    deduper.shouldEmit(
      {
        method: 'item/completed',
        params: {
          item: {
            id: 'compact-item-1',
            type: 'contextCompaction',
          },
        },
      },
      createCompactionActivity('compact-item-1'),
    ),
    true,
  )

  deduper.reset()

  assert.equal(
    deduper.shouldEmit(
      {
        method: 'thread/compacted',
        params: {
          turnId: 'turn-2',
        },
      },
      createCompactionActivity('turn-2'),
    ),
    true,
  )
})

test('suppresses an exact duplicate compaction event with the same source and item id', () => {
  const deduper = createCodexCompactionActivityDeduper()

  assert.equal(
    deduper.shouldEmit(
      {
        method: 'item/completed',
        params: {
          item: {
            id: 'compact-item-1',
            type: 'contextCompaction',
          },
        },
      },
      createCompactionActivity('compact-item-1'),
    ),
    true,
  )

  assert.equal(
    deduper.shouldEmit(
      {
        method: 'item/completed',
        params: {
          item: {
            id: 'compact-item-1',
            type: 'contextCompaction',
          },
        },
      },
      createCompactionActivity('compact-item-1'),
    ),
    false,
  )
})

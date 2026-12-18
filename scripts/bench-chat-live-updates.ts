// node --import tsx scripts/bench-chat-live-updates.ts
// Only synthetic data. Run this same file in both checkouts; timings exclude
// fixture construction, model/IPC latency, React rendering and painting.
import assert from 'node:assert/strict'
import {
  createChatStreamStressState,
  getChatStreamStressForegroundCardId,
  getPercentile,
} from '../tests/chat-stream-performance-fixture.ts'
import { createStructuredMessageId, resolveStreamedAssistantMessageTarget } from '../src/app-helpers.ts'
import { ideReducer } from '../src/state.ts'
import { getCompactMessageWindow } from '../src/components/chat-card-compaction.ts'
import { buildRenderableMessages, getRenderableEntryStructureKey } from '../src/components/chat-card-parsing.ts'
import type { ChatMessage } from '../shared/schema.ts'

const bench = (label: string, run: () => number, expected: number) => {
  const samples: number[] = []
  for (let i = 0; i < 30; i++) {
    const start = performance.now()
    const result = run()
    const time = performance.now() - start
    assert.equal(result, expected)
    if (i >= 5) samples.push(time)
  }
  console.log(label, 'median', getPercentile(samples, 0.5).toFixed(3),
    'ms p95', getPercentile(samples, 0.95).toFixed(3), 'ms checksum', expected)
}

const createdAt = '2026-12-17T00:00:00Z'
const board = (turns: number) => {
  const base = createChatStreamStressState('synthetic-workspace')
  const cards = base.columns.map(({ id: columnId, cards }, i) => {
    const cardId = getChatStreamStressForegroundCardId(i + 1)
    const card = cards[cardId]!
    const streamId = 'stream-' + i
    const itemId = 'reply'
    const messageId = createStructuredMessageId('codex', streamId, itemId)
    if (turns) {
      card.messages = Array.from({ length: turns * 2 }, (_, j): ChatMessage => ({
        id: 'history-' + i + '-' + j,
        role: j % 2 ? 'assistant' : 'user',
        content: i + ':' + j + (j % 2 ? '\n记录代码变更，并解释验证结果。'.repeat(36) : ' 请继续。'),
        createdAt,
        meta: { provider: 'codex' },
      }))
    }
    card.status = 'streaming'
    card.streamId = streamId
    card.messages.push({ id: messageId, role: 'assistant', createdAt, content: '', meta: { provider: 'codex', itemId } })
    return {
      i, cardId, columnId, messages: card.messages,
      target: { provider: 'codex' as const, streamId, itemId, activeMessageId: messageId, activeItemId: itemId },
    }
  })
  return { base, cards }
}

const commands = board(0)
const { base, cards } = commands
bench('route 1000 chunks x 6 panes', () => {
  let matched = 0
  for (let i = 0; i < 1000; i++) {
    for (const { target, messages } of cards) {
      const result = resolveStreamedAssistantMessageTarget({ ...target, messages })
      if (!result.messageToAppend && result.messageId === target.activeMessageId) matched++
    }
  }
  return matched
}, 1000 * cards.length)

const replays = cards.map(({ messages }) => messages.filter(m => m.meta?.kind === 'command').map(m => ({
  ...m, createdAt, meta: { ...m.meta, replay: 'true' },
})))
bench('apply replayed command statuses across 6 panes', () => {
  let state = base
  for (const { i, columnId, cardId } of cards) {
    state = ideReducer(state, { type: 'upsertMessages', columnId, cardId, messages: replays[i]! })
  }
  return cards.reduce((sum, { cardId }, i) => sum +
    state.columns[i]!.cards[cardId]!.messages.filter(m => m.meta?.replay === 'true').length, 0)
}, replays.flat().length)

// Include the actual reducer, window selection, grouping and scroll key, not
// just a cache lookup. Each delta creates a new message with growing text.
const updates = ({ base, cards }: ReturnType<typeof board>, label: string) => {
  const delta = '答复内容逐步增加。'
  const steps = 10
  bench(label, () => {
    let state = base
    let visible = 0
    for (let step = 1; step <= steps; step++) {
      for (const { target, columnId, cardId, i } of cards) {
        const messages = state.columns[i]!.cards[cardId]!.messages
        const { messageId } = resolveStreamedAssistantMessageTarget({ ...target, messages })
        state = ideReducer(state, { type: 'appendAssistantDelta', columnId, cardId, messageId, delta })
        const next = state.columns[i]!.cards[cardId]!
        const window = getCompactMessageWindow(next.messages, next.provider, next.status)
        const rendered = buildRenderableMessages(window.visibleMessages)
        const tail = rendered.at(-1)!
        if (tail.type === 'message' && getRenderableEntryStructureKey(rendered).endsWith(messageId)) {
          visible += tail.message.content.length
        }
      }
    }
    return visible
  }, cards.length * delta.length * steps * (steps + 1) / 2)
}

updates(commands, '10 updates x 6 panes with 920 commands')
updates(board(80), '10 updates x 6 panes with 80 turns each')

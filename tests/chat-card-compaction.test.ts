import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { createMessage } from '../shared/default-state.ts'
import type { CardStatus, ChatMessage, Provider } from '../shared/schema.ts'
import {
  clearPendingCompactBoundaryMessage,
  finalizePendingCompactBoundaryMessage,
  getCompactBoundaryTrigger,
  getCompactMessageWindow,
  getPendingCompactBoundaryMessage,
  isAppAutoCompactRun,
  isAppAutoCompactRunOnCard,
  isHiddenCompactBoundaryMessage,
  markAppAutoCompactRun,
  markCompactBoundaryMessage,
  mergeCompactedHistoryForDisplay,
  settlePendingCompactBoundary,
  shouldAutoCompactCodexConversation,
  shouldWaitForCompactionBeforeSending,
} from '../src/components/chat-card-compaction.ts'

const makeMessage = (
  id: string,
  role: ChatMessage['role'],
  content: string,
  meta?: ChatMessage['meta'],
): ChatMessage => ({
  id,
  role,
  content,
  createdAt: new Date(`2026-04-11T00:00:0${id.length % 10}.000Z`).toISOString(),
  meta,
})

const getWindow = (
  messages: ChatMessage[],
  provider: Provider = 'claude',
  status: CardStatus = 'idle',
  revealedHiddenMessageCount = 0,
) =>
  getCompactMessageWindow(messages, provider, status, {
    revealedHiddenMessageCount,
  })

describe('chat card compaction window', () => {
  it('prepends archived compacted history that the persisted live-card window no longer carries', () => {
    const archivedOnly = makeMessage('archived-only', 'user', 'earliest preserved question')
    const sharedMessage = makeMessage('shared', 'assistant', 'still present in both sources')
    const compactBoundary = makeMessage('compact', 'user', '/compact', {
      compactBoundary: 'true',
      compactTrigger: 'auto',
      compactHidden: 'true',
    })
    const liveMessages = [sharedMessage, compactBoundary, makeMessage('latest', 'assistant', 'latest reply')]

    assert.deepEqual(
      mergeCompactedHistoryForDisplay([archivedOnly, sharedMessage], liveMessages),
      {
        messages: [archivedOnly, ...liveMessages],
        prependedMessageCount: 1,
      },
    )
  })

  it('ignores stale archived duplicates that no longer form a prefix before live-card messages', () => {
    const liveMessages = [
      makeMessage('live-1', 'user', 'current question'),
      makeMessage('live-2', 'assistant', 'current answer'),
    ]

    assert.deepEqual(
      mergeCompactedHistoryForDisplay([
        makeMessage('live-2', 'assistant', 'stale archived copy'),
        makeMessage('archive-late', 'assistant', 'must not be appended after live history'),
      ], liveMessages),
      {
        messages: liveMessages,
        prependedMessageCount: 0,
      },
    )
  })

  it('reconstructs a compact boundary when persistence trimmed the boundary out of the live-card window', () => {
    const archivedMessages = [
      makeMessage('archived-only', 'user', 'earliest preserved question'),
      makeMessage('shared', 'assistant', 'last archived message still present live'),
    ]
    const liveMessages = [
      makeMessage('shared', 'assistant', 'last archived message still present live'),
      makeMessage('latest-user', 'user', 'current question'),
      makeMessage('latest-assistant', 'assistant', 'current reply'),
    ]
    const merged = mergeCompactedHistoryForDisplay(archivedMessages, liveMessages)
    const window = getCompactMessageWindow(merged.messages, 'codex', 'idle', {
      archivedHiddenMessageCount: merged.prependedMessageCount,
    })

    assert.equal(window.hiddenReason, 'compact')
    assert.equal(window.hiddenMessageCount, 1)
    assert.equal(window.compactMessageId, 'shared')
    assert.deepEqual(window.visibleMessages.map((message) => message.id), [
      'shared',
      'latest-user',
      'latest-assistant',
    ])
  })

  it('does not hide live messages when an archived snapshot has no overlap with the current card', () => {
    const liveMessages = [
      makeMessage('live-user', 'user', 'new conversation'),
      makeMessage('live-assistant', 'assistant', 'new answer'),
    ]
    const merged = mergeCompactedHistoryForDisplay([
      makeMessage('stale-user', 'user', 'old conversation'),
    ], liveMessages)
    const window = getCompactMessageWindow(merged.messages, 'codex', 'idle', {
      archivedHiddenMessageCount: merged.prependedMessageCount,
    })

    assert.equal(window.hiddenMessageCount, 0)
    assert.deepEqual(window.visibleMessages, liveMessages)
  })

  it('restores an unanchored archive when the persisted message count proves the compact boundary was trimmed', () => {
    const archivedMessages = [
      makeMessage('archived-user', 'user', 'question before compact'),
      makeMessage('archived-assistant', 'assistant', 'answer before compact'),
    ]
    const liveMessages = [
      makeMessage('live-user', 'user', 'question after the trimmed compact boundary'),
      makeMessage('live-assistant', 'assistant', 'current answer'),
    ]
    const merged = mergeCompactedHistoryForDisplay(archivedMessages, liveMessages, {
      allowUnanchoredArchive: true,
    })
    const window = getCompactMessageWindow(merged.messages, 'codex', 'idle', {
      archivedHiddenMessageCount: merged.prependedMessageCount,
    })

    assert.deepEqual(merged.messages, [...archivedMessages, ...liveMessages])
    assert.equal(merged.prependedMessageCount, archivedMessages.length)
    assert.equal(window.hiddenReason, 'compact')
    assert.equal(window.hiddenMessageCount, archivedMessages.length)
    assert.deepEqual(window.visibleMessages, liveMessages)
  })

  it('does not synthesize an archived compact window while a compact request is pending', () => {
    const pendingBoundary = makeMessage('pending', 'user', '/compact', {
      compactBoundary: 'true',
      compactPending: 'true',
    })
    const messages = [
      makeMessage('shared', 'assistant', 'still visible'),
      pendingBoundary,
    ]

    assert.equal(getPendingCompactBoundaryMessage(messages)?.id, 'pending')
    const window = getCompactMessageWindow(messages, 'codex', 'streaming', {
      archivedHiddenMessageCount: 1,
    })

    assert.equal(window.hiddenReason, null)
    assert.deepEqual(window.visibleMessages, messages)
  })

  it('deduplicates repeated IDs inside an archived snapshot before display merge', () => {
    const duplicate = makeMessage('duplicate', 'user', 'same old prompt')
    const shared = makeMessage('shared', 'assistant', 'shared tail')

    assert.deepEqual(
      mergeCompactedHistoryForDisplay([duplicate, duplicate, shared], [shared]),
      {
        messages: [duplicate, shared],
        prependedMessageCount: 1,
      },
    )
  })

  it('keeps the full history when no compact command exists', () => {
    const messages = [
      makeMessage('m1', 'user', 'hello'),
      makeMessage('m2', 'assistant', 'hi'),
    ]

    assert.deepEqual(getWindow(messages), {
      hiddenMessageCount: 0,
      compactMessageId: null,
      hiddenReason: null,
      compactTrigger: null,
      visibleMessages: messages,
    })
  })

  it('shows only the latest compact segment by default once compact has completed', () => {
    const messages = [
      makeMessage('m1', 'user', 'first question'),
      makeMessage('m2', 'assistant', 'first answer'),
      makeMessage('m3', 'user', '/compact'),
      makeMessage('m4', 'assistant', 'compacted'),
      makeMessage('m5', 'user', 'follow-up'),
    ]

    assert.deepEqual(getWindow(messages, 'claude'), {
      hiddenMessageCount: 2,
      compactMessageId: 'm3',
      hiddenReason: 'compact',
      compactTrigger: 'manual',
      visibleMessages: messages.slice(2),
    })
  })

  it('does not hide earlier messages while the latest compact request is still streaming', () => {
    const messages = [
      makeMessage('m1', 'user', 'first question'),
      makeMessage('m2', 'assistant', 'first answer'),
      makeMessage('m3', 'user', '/compact'),
    ]

    assert.deepEqual(getWindow(messages, 'claude', 'streaming'), {
      hiddenMessageCount: 0,
      compactMessageId: null,
      hiddenReason: null,
      compactTrigger: null,
      visibleMessages: messages,
    })
  })

  it('restores the full history when the compact segment is fully revealed', () => {
    const messages = [
      makeMessage('m1', 'user', 'first question'),
      makeMessage('m2', 'assistant', 'first answer'),
      makeMessage('m3', 'user', '/compact'),
      makeMessage('m4', 'assistant', 'compacted'),
    ]

    assert.deepEqual(getWindow(messages, 'claude', 'idle', Number.POSITIVE_INFINITY), {
      hiddenMessageCount: 0,
      compactMessageId: 'm3',
      hiddenReason: 'compact',
      compactTrigger: 'manual',
      visibleMessages: messages,
    })
  })

  it('does not treat /compact text inside a codex chat as a compaction boundary', () => {
    const messages = [
      makeMessage('m1', 'user', 'first question'),
      makeMessage('m2', 'assistant', 'first answer'),
      makeMessage('m3', 'user', '/compact'),
      makeMessage('m4', 'assistant', 'literal response'),
    ]

    assert.deepEqual(getWindow(messages, 'codex'), {
      hiddenMessageCount: 0,
      compactMessageId: null,
      hiddenReason: null,
      compactTrigger: null,
      visibleMessages: messages,
    })
  })

  it('folds codex history when a message carries an explicit compaction marker', () => {
    const messages = [
      makeMessage('m1', 'user', 'first question'),
      makeMessage('m2', 'assistant', 'first answer'),
      makeMessage('m3', 'user', '/compact', { compactBoundary: 'true' }),
      makeMessage('m4', 'assistant', 'compacted'),
      makeMessage('m5', 'user', 'follow-up'),
    ]

    assert.deepEqual(getWindow(messages, 'codex'), {
      hiddenMessageCount: 2,
      compactMessageId: 'm3',
      hiddenReason: 'compact',
      compactTrigger: 'manual',
      visibleMessages: messages.slice(2),
    })
  })

  it('marks auto-compacted codex history distinctly from manual /compact boundaries', () => {
    const messages = [
      makeMessage('m1', 'user', 'first question'),
      makeMessage('m2', 'assistant', 'first answer'),
      makeMessage('m3', 'user', '/compact', {
        compactBoundary: 'true',
        compactTrigger: 'auto',
        compactHidden: 'true',
      }),
      makeMessage('m4', 'assistant', 'automatic compaction summary'),
      makeMessage('m5', 'user', 'follow-up'),
    ]

    assert.deepEqual(getWindow(messages, 'codex'), {
      hiddenMessageCount: 2,
      compactMessageId: 'm3',
      hiddenReason: 'compact',
      compactTrigger: 'auto',
      visibleMessages: messages.slice(2),
    })
  })

  it('reveals compacted history in smaller batches before the full transcript is restored', () => {
    const messages = [
      makeMessage('m1', 'user', 'first question'),
      makeMessage('m2', 'assistant', 'first answer'),
      makeMessage('m3', 'user', '/compact'),
      makeMessage('m4', 'assistant', 'compacted'),
      makeMessage('m5', 'user', 'follow-up'),
    ]

    assert.deepEqual(
      getCompactMessageWindow(messages, 'claude', 'idle', {
        revealedHiddenMessageCount: 1,
      }),
      {
        hiddenMessageCount: 1,
        compactMessageId: 'm3',
        hiddenReason: 'compact',
        compactTrigger: 'manual',
        visibleMessages: messages.slice(1),
      },
    )
  })

  it('temporarily hides older messages only when chats hit the emergency fallback size', () => {
    const messages = Array.from({ length: 1200 }, (_, index) =>
      makeMessage(`m${index + 1}`, index % 2 === 0 ? 'user' : 'assistant', `message ${index + 1}`),
    )

    assert.deepEqual(getWindow(messages, 'codex'), {
      hiddenMessageCount: 840,
      compactMessageId: 'm841',
      hiddenReason: 'performance',
      compactTrigger: null,
      visibleMessages: messages.slice(840),
    })
  })

  it('windows sustained command-heavy chats before they make the active pane sluggish', () => {
    const messages = Array.from({ length: 300 }, (_, index) =>
      makeMessage(
        `m${index + 1}`,
        'assistant',
        '',
        { kind: 'command', structuredData: '{"itemId":"cmd","status":"completed"}' },
      ),
    )

    assert.deepEqual(getWindow(messages, 'codex'), {
      hiddenMessageCount: 140,
      compactMessageId: 'm141',
      hiddenReason: 'performance',
      compactTrigger: null,
      visibleMessages: messages.slice(140),
    })
  })

  it('restores the full transcript when a performance-windowed long chat is fully revealed', () => {
    const messages = Array.from({ length: 1200 }, (_, index) =>
      makeMessage(`m${index + 1}`, index % 2 === 0 ? 'user' : 'assistant', `message ${index + 1}`),
    )

    assert.deepEqual(getWindow(messages, 'codex', 'idle', Number.POSITIVE_INFINITY), {
      hiddenMessageCount: 0,
      compactMessageId: 'm841',
      hiddenReason: 'performance',
      compactTrigger: null,
      visibleMessages: messages,
    })
  })

  it('keeps an explicit compact boundary when only the pre-compact history is content-heavy', () => {
    const messages = [
      ...Array.from({ length: 60 }, (_, index) =>
        makeMessage(
          `old-${index + 1}`,
          index % 2 === 0 ? 'user' : 'assistant',
          `older heavy context ${index + 1} ${'x'.repeat(2_200)}`,
        ),
      ),
      makeMessage('compact-1', 'user', '/compact'),
      makeMessage('summary-1', 'assistant', 'Compacted summary.'),
      makeMessage('follow-up-1', 'user', 'Small follow-up after compact.'),
    ]

    assert.deepEqual(getWindow(messages, 'claude'), {
      hiddenMessageCount: 60,
      compactMessageId: 'compact-1',
      hiddenReason: 'compact',
      compactTrigger: 'manual',
      visibleMessages: messages.slice(60),
    })
  })

  it('continues auto-folding only when the post-compact segment hits the emergency fallback size', () => {
    const messages = [
      makeMessage('m1', 'user', 'first question'),
      makeMessage('m2', 'assistant', 'first answer'),
      makeMessage('m3', 'user', '/compact'),
      ...Array.from({ length: 1200 }, (_, index) =>
        makeMessage(
          `follow-up-${index + 1}`,
          index % 2 === 0 ? 'user' : 'assistant',
          `follow-up message ${index + 1}`,
        ),
      ),
    ]

    const compactWindow = getWindow(messages, 'claude')

    assert.equal(compactWindow.hiddenReason, 'performance')
    assert.equal(compactWindow.compactTrigger, null)
    assert.ok(compactWindow.hiddenMessageCount > 2)
    assert.deepEqual(compactWindow.visibleMessages, messages.slice(compactWindow.hiddenMessageCount))
  })

  it('keeps compact-window semantics when performance windowing is disabled', () => {
    const messages = [
      makeMessage('m1', 'user', 'first question'),
      makeMessage('m2', 'assistant', 'first answer'),
      makeMessage('m3', 'user', '/compact'),
      ...Array.from({ length: 260 }, (_, index) =>
        makeMessage(
          `follow-up-${index + 1}`,
          index % 2 === 0 ? 'user' : 'assistant',
          `follow-up message ${index + 1}`,
        ),
      ),
    ]

    assert.deepEqual(
      getCompactMessageWindow(messages, 'claude', 'idle', {
        allowPerformanceWindowing: false,
      }),
      {
        hiddenMessageCount: 2,
        compactMessageId: 'm3',
        hiddenReason: 'compact',
        compactTrigger: 'manual',
        visibleMessages: messages.slice(2),
      },
    )
  })

  it('fully reveals a performance window stacked on top of a compact boundary', () => {
    const messages = [
      makeMessage('m1', 'user', 'first question'),
      makeMessage('m2', 'assistant', 'first answer'),
      makeMessage('m3', 'user', '/compact'),
      ...Array.from({ length: 1200 }, (_, index) =>
        makeMessage(
          `follow-up-${index + 1}`,
          index % 2 === 0 ? 'user' : 'assistant',
          `follow-up message ${index + 1}`,
        ),
      ),
    ]

    const compactWindow = getCompactMessageWindow(messages, 'claude', 'idle', {
      revealedHiddenMessageCount: Number.POSITIVE_INFINITY,
    })

    assert.equal(compactWindow.hiddenMessageCount, 0)
    assert.equal(compactWindow.hiddenReason, 'performance')
    assert.deepEqual(compactWindow.visibleMessages, messages)
  })

  it('keeps short chats visible even when a single command payload is content-heavy', () => {
    const messages = [
      makeMessage('m1', 'user', 'Can you inspect this quickly?'),
      makeMessage('m2', 'assistant', 'I will check the repo.'),
      makeMessage('m3', 'assistant', '', {
        kind: 'command',
        structuredData: JSON.stringify({
          itemId: 'cmd-heavy',
          status: 'completed',
          output: 'x'.repeat(160_000),
        }),
      }),
      makeMessage('m4', 'user', 'Please keep the earlier context visible.'),
      makeMessage('m5', 'assistant', 'Continuing from the visible context.'),
      makeMessage('m6', 'assistant', 'Done.'),
    ]

    assert.deepEqual(getWindow(messages, 'codex'), {
      hiddenMessageCount: 0,
      compactMessageId: null,
      hiddenReason: null,
      compactTrigger: null,
      visibleMessages: messages,
    })
  })

  it('keeps a moderately heavy latest turn visible instead of treating it as an emergency', () => {
    const messages = [
      ...Array.from({ length: 38 }, (_, index) =>
        makeMessage(`old-${index + 1}`, index % 2 === 0 ? 'user' : 'assistant', `older context ${index + 1}`),
      ),
      makeMessage('latest-user', 'user', 'This is the question the command output is answering.'),
      makeMessage('latest-command', 'assistant', '', {
        kind: 'command',
        structuredData: JSON.stringify({
          itemId: 'cmd-tail-heavy',
          status: 'completed',
          output: 'x'.repeat(160_000),
        }),
      }),
    ]

    assert.deepEqual(getWindow(messages, 'codex'), {
      hiddenMessageCount: 0,
      compactMessageId: null,
      hiddenReason: null,
      compactTrigger: null,
      visibleMessages: messages,
    })
  })

  it('keeps the latest user turn visible when emergency content windowing triggers', () => {
    const messages = [
      ...Array.from({ length: 170 }, (_, index) =>
        makeMessage(`old-${index + 1}`, index % 2 === 0 ? 'user' : 'assistant', `older context ${index + 1}`),
      ),
      makeMessage('latest-user', 'user', 'This is the question the huge command output is answering.'),
      makeMessage('latest-command', 'assistant', '', {
        kind: 'command',
        structuredData: JSON.stringify({
          itemId: 'cmd-emergency-tail',
          status: 'completed',
          output: 'x'.repeat(2_200_000),
        }),
      }),
    ]

    assert.deepEqual(getWindow(messages, 'codex'), {
      hiddenMessageCount: 170,
      compactMessageId: 'latest-user',
      hiddenReason: 'performance',
      compactTrigger: null,
      visibleMessages: messages.slice(170),
    })
  })

  it('does not auto-fold merely content-heavy chats before emergency size', () => {
    const messages = Array.from({ length: 80 }, (_, index) =>
      makeMessage(
        `m${index + 1}`,
        index % 2 === 0 ? 'user' : 'assistant',
        `message ${index + 1} ${'x'.repeat(2_000)}`,
      ),
    )

    assert.deepEqual(getWindow(messages, 'codex'), {
      hiddenMessageCount: 0,
      compactMessageId: null,
      hiddenReason: null,
      compactTrigger: null,
      visibleMessages: messages,
    })
  })

  it('auto-folds content-heavy chats only at emergency payload size', () => {
    const messages = Array.from({ length: 180 }, (_, index) =>
      makeMessage(
        `m${index + 1}`,
        index % 2 === 0 ? 'user' : 'assistant',
        `message ${index + 1} ${'x'.repeat(12_000)}`,
      ),
    )

    const compactWindow = getWindow(messages, 'codex')

    assert.equal(compactWindow.hiddenReason, 'performance')
    assert.ok(compactWindow.hiddenMessageCount > 0)
    assert.ok(compactWindow.hiddenMessageCount < messages.length)
    assert.deepEqual(compactWindow.visibleMessages, messages.slice(compactWindow.hiddenMessageCount))
  })

  it('reuses unchanged metadata weights without ignoring updated payloads or growing text', () => {
    let reads = 0
    const messages = Array.from({ length: 180 }, (_, i) =>
      makeMessage('m' + i, 'assistant', '', {
        kind: 'command', get structuredData() { reads++; return 'x'.repeat(100) },
      }),
    )
    assert.equal(getWindow(messages, 'codex').hiddenMessageCount, 0)
    reads = 0
    const updated = messages.slice()
    updated[0] = { ...messages[0]!, meta: { structuredData: 'x'.repeat(2_000_000) } }
    assert.ok(getWindow(updated, 'codex').hiddenMessageCount > 0)
    assert.equal(reads, 0)
    updated[0] = { ...messages[0]!, content: 'x'.repeat(2_000_000) }
    assert.ok(getWindow(updated, 'codex').hiddenMessageCount > 0)
    assert.equal(getWindow(messages, 'codex').hiddenMessageCount, 0)
  })

  it('does not auto-fold moderately metadata-heavy structured chats', () => {
    const messages = Array.from({ length: 40 }, (_, index) =>
      makeMessage(`m${index + 1}`, 'assistant', '', {
        kind: 'command',
        structuredData: JSON.stringify({
          itemId: `cmd-${index + 1}`,
          status: 'completed',
          output: 'x'.repeat(4_000),
        }),
      }),
    )

    assert.deepEqual(getWindow(messages, 'codex'), {
      hiddenMessageCount: 0,
      compactMessageId: null,
      hiddenReason: null,
      compactTrigger: null,
      visibleMessages: messages,
    })
  })

  it('auto-folds metadata-heavy structured chats only at emergency payload size', () => {
    const messages = Array.from({ length: 180 }, (_, index) =>
      makeMessage(`m${index + 1}`, 'assistant', '', {
        kind: 'command',
        structuredData: JSON.stringify({
          itemId: `cmd-${index + 1}`,
          status: 'completed',
          output: 'x'.repeat(12_000),
        }),
      }),
    )

    const compactWindow = getWindow(messages, 'codex')

    assert.equal(compactWindow.hiddenReason, 'performance')
    assert.ok(compactWindow.hiddenMessageCount > 0)
    assert.ok(compactWindow.hiddenMessageCount < messages.length)
    assert.deepEqual(compactWindow.visibleMessages, messages.slice(compactWindow.hiddenMessageCount))
  })

  it('can disable performance-only windowing for request seeding and archive derivation', () => {
    const messages = Array.from({ length: 1200 }, (_, index) =>
      makeMessage(`m${index + 1}`, index % 2 === 0 ? 'user' : 'assistant', `message ${index + 1}`),
    )

    assert.deepEqual(
      getCompactMessageWindow(messages, 'codex', 'idle', {
        allowPerformanceWindowing: false,
      }),
      {
        hiddenMessageCount: 0,
        compactMessageId: null,
        hiddenReason: null,
        compactTrigger: null,
        visibleMessages: messages,
      },
    )
  })

  it('reveals only part of a performance window until the user asks for more history', () => {
    const messages = Array.from({ length: 1200 }, (_, index) =>
      makeMessage(`m${index + 1}`, index % 2 === 0 ? 'user' : 'assistant', `message ${index + 1}`),
    )

    assert.deepEqual(
      getCompactMessageWindow(messages, 'codex', 'idle', {
        revealedHiddenMessageCount: 32,
      }),
      {
        hiddenMessageCount: 808,
        compactMessageId: 'm841',
        hiddenReason: 'performance',
        compactTrigger: null,
        visibleMessages: messages.slice(808),
      },
    )
  })

  it('does not request automatic compaction for long resumed codex sessions anymore', () => {
    const messages = Array.from({ length: 170 }, (_, index) =>
      makeMessage(`m${index + 1}`, index % 2 === 0 ? 'user' : 'assistant', `message ${index + 1}`),
    )

    assert.equal(
      shouldAutoCompactCodexConversation({
        provider: 'codex',
        sessionId: 'codex-session-1',
        messages,
      }),
      false,
    )
  })

  it('does not request automatic compaction for seeded codex chats without a live session', () => {
    const messages = Array.from({ length: 220 }, (_, index) =>
      makeMessage(`m${index + 1}`, index % 2 === 0 ? 'user' : 'assistant', `message ${index + 1}`),
    )

    assert.equal(
      shouldAutoCompactCodexConversation({
        provider: 'codex',
        sessionId: undefined,
        messages,
      }),
      false,
    )
  })

  it('keeps automatic compaction disabled even after an older compact boundary exists', () => {
    const messages = [
      ...Array.from({ length: 170 }, (_, index) =>
        makeMessage(`old-${index + 1}`, index % 2 === 0 ? 'user' : 'assistant', `older ${index + 1}`),
      ),
      makeMessage('compact-1', 'user', '/compact', {
        compactBoundary: 'true',
        compactTrigger: 'auto',
        compactHidden: 'true',
      }),
      makeMessage('summary-1', 'assistant', 'Automatic compaction summary.'),
      makeMessage('follow-up-1', 'user', 'Fresh work after the compact boundary.'),
      makeMessage('follow-up-2', 'assistant', 'Fresh answer after the compact boundary.'),
    ]

    assert.equal(
      shouldAutoCompactCodexConversation({
        provider: 'codex',
        sessionId: 'codex-session-1',
        messages,
      }),
      false,
    )
  })

  it('marks outgoing compact prompts with an explicit boundary while preserving existing meta', () => {
    const original = createMessage('user', '/compact', {
      imageAttachments: '[{"id":"img-1"}]',
    })

    assert.deepEqual(markCompactBoundaryMessage(original), {
      ...original,
      meta: {
        imageAttachments: '[{"id":"img-1"}]',
        compactBoundary: 'true',
        compactTrigger: 'manual',
      },
    })
  })

  it('can mark an auto-compaction boundary without rendering the raw slash command', () => {
    const original = createMessage('user', '/compact', {
      imageAttachments: '[{"id":"img-1"}]',
    })

    assert.deepEqual(markCompactBoundaryMessage(original, { trigger: 'auto', hidden: true }), {
      ...original,
      meta: {
        imageAttachments: '[{"id":"img-1"}]',
        compactBoundary: 'true',
        compactTrigger: 'auto',
        compactHidden: 'true',
      },
    })
  })
})

describe('waiting for compaction before an ordinary follow-up', () => {
  const manualClaudeCompact = makeMessage('m1', 'user', '/compact')
  const manualCodexCompact = markCompactBoundaryMessage(
    makeMessage('m2', 'user', '/compact'),
    { pending: true },
  )
  const autoCompactBoundary = markCompactBoundaryMessage(
    makeMessage('m3', 'user', '/compact'),
    { trigger: 'auto', hidden: true },
  )

  it('waits while the user asked for compaction themselves', () => {
    assert.equal(shouldWaitForCompactionBeforeSending(manualClaudeCompact, 'claude'), true)
    assert.equal(shouldWaitForCompactionBeforeSending(manualCodexCompact, 'codex'), true)
  })

  it('never waits on an auto-compaction boundary the app injected mid-stream', () => {
    // 症状：长会话 streaming 久了以后，用户输入的消息全部自动变成「已延后」。
    // 根因：自动压缩往消息流里塞了一条隐藏的 `/compact` user 消息，它此后一直是
    // latest user message，于是整轮 streaming 里每一次普通发送都被判成"要等压缩"。
    assert.equal(shouldWaitForCompactionBeforeSending(autoCompactBoundary, 'claude'), false)
    assert.equal(shouldWaitForCompactionBeforeSending(autoCompactBoundary, 'codex'), false)
  })

  it('never waits on ordinary messages or an empty transcript', () => {
    assert.equal(shouldWaitForCompactionBeforeSending(makeMessage('m4', 'user', '继续'), 'claude'), false)
    assert.equal(shouldWaitForCompactionBeforeSending(undefined, 'claude'), false)
  })
})

describe('compaction the app starts on its own before sending a message', () => {
  // 上下文快满时，App 先发一条隐藏的 /compact，用户那条消息排在它后面
  // （docs/specs/context-usage-auto-compact）。
  const appCompact = markAppAutoCompactRun(
    markCompactBoundaryMessage(makeMessage('m5', 'user', '/compact'), { trigger: 'auto', hidden: true }),
    'stream-1',
  )

  it('is a hidden auto boundary that remembers which turn runs it', () => {
    assert.equal(getCompactBoundaryTrigger(appCompact, 'claude'), 'auto')
    assert.equal(getCompactBoundaryTrigger(appCompact, 'codex'), 'auto')
    assert.equal(isHiddenCompactBoundaryMessage(appCompact), true)
    assert.equal(isAppAutoCompactRun(appCompact, 'stream-1'), true)
  })

  it('holds follow-ups while its own turn is still running', () => {
    // 压缩途中用户又追加一句：要排在压缩后面，不能把压缩打断
    // （打断了等于白压，下一条照样撞上「快满了」）。
    assert.equal(shouldWaitForCompactionBeforeSending(appCompact, 'claude', 'stream-1'), true)
    assert.equal(shouldWaitForCompactionBeforeSending(appCompact, 'codex', 'stream-1'), true)
  })

  it('stops holding as soon as that turn is over', () => {
    // 这条隐藏边界之后可能很久都是 latest user message（比如紧跟着的是自动续跑），
    // 不能重蹈「streaming 久了消息全变延后」的覆辙：只在它自己的回合里算数。
    assert.equal(shouldWaitForCompactionBeforeSending(appCompact, 'claude', 'stream-2'), false)
    assert.equal(shouldWaitForCompactionBeforeSending(appCompact, 'claude', undefined), false)
    assert.equal(shouldWaitForCompactionBeforeSending(appCompact, 'claude'), false)
    assert.equal(isAppAutoCompactRun(appCompact, 'stream-2'), false)
    assert.equal(isAppAutoCompactRun(appCompact, undefined), false)
    assert.equal(isAppAutoCompactRun(appCompact, ''), false)
    assert.equal(isAppAutoCompactRun(undefined, 'stream-1'), false)
  })

  it('only tags a message that is a compaction boundary', () => {
    const ordinary = makeMessage('m6', 'user', '继续')
    assert.equal(markAppAutoCompactRun(ordinary, 'stream-1'), ordinary)
    assert.equal(isAppAutoCompactRun(ordinary, 'stream-1'), false)

    // 没有回合 id 就不打标。
    const boundary = markCompactBoundaryMessage(makeMessage('m7', 'user', '/compact'), {
      trigger: 'auto',
      hidden: true,
    })
    assert.equal(markAppAutoCompactRun(boundary, ''), boundary)
  })

  it('keeps identifying the turn after a Codex boundary is finalized or cleared', () => {
    // Codex 的边界先是 pending，压缩完成后 finalize、失败时 clear；
    // 回合收尾（静默、不重试）还要认得出「这一回合是自动压缩」。
    const pendingCodex = markAppAutoCompactRun(
      markCompactBoundaryMessage(makeMessage('m8', 'user', '/compact'), {
        trigger: 'auto',
        hidden: true,
        pending: true,
      }),
      'stream-3',
    )

    assert.equal(isAppAutoCompactRun(finalizePendingCompactBoundaryMessage(pendingCodex), 'stream-3'), true)
    assert.equal(isAppAutoCompactRun(clearPendingCompactBoundaryMessage(pendingCodex), 'stream-3'), true)
    // 清掉之后它不再是边界，但仍然是隐藏的，不会冒出一条用户没发过的 /compact。
    assert.equal(getCompactBoundaryTrigger(clearPendingCompactBoundaryMessage(pendingCodex), 'codex'), null)
    assert.equal(isHiddenCompactBoundaryMessage(clearPendingCompactBoundaryMessage(pendingCodex)), true)
  })

  it('leaves no boundary behind when a Claude compaction it started never happened', () => {
    // 症状（要防的）：自动压缩被停止 / 失败后，更早的历史照样被折叠、重放历史时也被截掉，
    // 而 CLI 那边其实根本没压缩过。
    // 根因：Claude 的手动 /compact 靠消息内容识别，清掉边界标记后又被内容规则认回了边界。
    const pendingClaude = markAppAutoCompactRun(
      markCompactBoundaryMessage(makeMessage('m9', 'user', '/compact'), {
        trigger: 'auto',
        hidden: true,
        pending: true,
      }),
      'stream-4',
    )
    const cleared = clearPendingCompactBoundaryMessage(pendingClaude)

    assert.equal(getCompactBoundaryTrigger(cleared, 'claude'), null)
    assert.equal(isHiddenCompactBoundaryMessage(cleared), true)

    const window = getCompactMessageWindow(
      [
        makeMessage('m1', 'user', '第一条'),
        makeMessage('m2', 'assistant', '回答'),
        cleared,
        makeMessage('m10', 'user', '继续'),
      ],
      'claude',
      'idle',
    )
    assert.equal(window.hiddenMessageCount, 0)
    assert.equal(window.compactMessageId, null)

    // 用户自己发的 /compact 不受影响：照旧靠内容认。
    assert.equal(getCompactBoundaryTrigger(makeMessage('m11', 'user', '/compact'), 'claude'), 'manual')
    // 压缩成功（finalize）后是正常的自动边界。
    assert.equal(
      getCompactBoundaryTrigger(finalizePendingCompactBoundaryMessage(pendingClaude), 'claude'),
      'auto',
    )
  })

  it('only lets its pending boundary take effect once the CLI reported the compaction', () => {
    const pendingAuto = markAppAutoCompactRun(
      markCompactBoundaryMessage(makeMessage('m12', 'user', '/compact'), {
        trigger: 'auto',
        hidden: true,
        pending: true,
      }),
      'stream-5',
    )

    for (const provider of ['claude', 'codex'] as const) {
      // 压成了：边界生效。哪怕用户随后按了停止，CLI 那边也已经压过了。
      for (const stopped of [false, true]) {
        const settled = settlePendingCompactBoundary(pendingAuto, { stopped, compactionObserved: true })
        assert.equal(getCompactBoundaryTrigger(settled, provider), 'auto')
        assert.equal(getPendingCompactBoundaryMessage([settled]), null)
      }

      // 回合「正常结束」但 CLI 没报压缩（比如 /compact 被当成普通文本回答了）：撤销，
      // 否则更早的历史会被折叠掉，而 CLI 的上下文一个字都没少。
      for (const stopped of [false, true]) {
        const settled = settlePendingCompactBoundary(pendingAuto, { stopped, compactionObserved: false })
        assert.equal(getCompactBoundaryTrigger(settled, provider), null)
        assert.equal(isHiddenCompactBoundaryMessage(settled), true)
      }
    }
  })

  it('keeps settling a /compact the user typed the way it always did', () => {
    const pendingManual = markCompactBoundaryMessage(makeMessage('m13', 'user', '/compact'), {
      pending: true,
    })

    // 用户自己敲的 Codex /compact：没被停止就生效，不看 CLI 报没报。
    assert.equal(
      getCompactBoundaryTrigger(
        settlePendingCompactBoundary(pendingManual, { stopped: false, compactionObserved: false }),
        'codex',
      ),
      'manual',
    )
    assert.equal(
      getCompactBoundaryTrigger(
        settlePendingCompactBoundary(pendingManual, { stopped: true, compactionObserved: true }),
        'codex',
      ),
      null,
    )
  })

  it('recognizes its own turn from the card messages when that turn ends', () => {
    // 回合收尾（done、出错、等不到确认的停止）都要先认出「刚结束的这个回合是不是自动压缩」：
    // 看最新一条 user 消息是不是这个回合发起的那条 /compact。
    const pendingAuto = markAppAutoCompactRun(
      markCompactBoundaryMessage(makeMessage('m14', 'user', '/compact'), {
        trigger: 'auto',
        hidden: true,
        pending: true,
      }),
      'stream-6',
    )
    const note = makeMessage('m15', 'system', '上下文已用 85%，先自动压缩，再发送你的消息。', {
      kind: 'log',
    })
    const earlier = makeMessage('m1', 'user', '第一条')

    assert.equal(isAppAutoCompactRunOnCard([earlier, pendingAuto, note], 'stream-6'), true)
    // 边界撤销之后（没压成）仍然认得：收尾的几步不是同时发生的。
    assert.equal(
      isAppAutoCompactRunOnCard(
        [earlier, clearPendingCompactBoundaryMessage(pendingAuto), note],
        'stream-6',
      ),
      true,
    )

    // 别的回合：这条 /compact 只是历史。
    assert.equal(isAppAutoCompactRunOnCard([earlier, pendingAuto, note], 'stream-7'), false)
    // 它后面已经有新的用户消息：现在跑的是那条消息的回合。
    assert.equal(
      isAppAutoCompactRunOnCard(
        [earlier, pendingAuto, note, makeMessage('m16', 'user', '继续')],
        'stream-6',
      ),
      false,
    )
    // 用户自己敲的 /compact 不是。
    assert.equal(
      isAppAutoCompactRunOnCard([earlier, makeMessage('m17', 'user', '/compact')], 'stream-6'),
      false,
    )
    // 卡片没了 / 没有消息 / 回合 id 不知道。
    assert.equal(isAppAutoCompactRunOnCard(undefined, 'stream-6'), false)
    assert.equal(isAppAutoCompactRunOnCard([], 'stream-6'), false)
    assert.equal(isAppAutoCompactRunOnCard([earlier, pendingAuto, note], undefined), false)
  })
})

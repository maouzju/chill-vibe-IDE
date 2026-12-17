import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { attachImagesToMessageMeta } from '../shared/chat-attachments.ts'
import { providerSchema, type ChatMessage, type ImageAttachment } from '../shared/schema.ts'
import { buildArchiveRecallSnapshot, supportsArchiveRecall } from '../src/archive-recall.ts'
import {
  buildSeededChatPrompt,
  buildSeededChatPromptForCard,
  collectSeededChatAttachments,
  hasSeededChatTranscript,
  resolveChatReplayMode,
  resolveChatRequestPayloadForCard,
  resolveMissingSessionReplay,
  shouldProbeNativeSessionExists,
} from '../src/chat-request-seeding.ts'
import { ROUTE_SYNC_FROM_START } from '../src/route-session-sync.ts'

const timestamp = '2026-04-11T10:00:00.000Z'

const createMessage = (
  id: string,
  role: ChatMessage['role'],
  content: string,
  meta?: ChatMessage['meta'],
): ChatMessage => ({
  id,
  role,
  content,
  createdAt: timestamp,
  meta,
})

const imageAttachment: ImageAttachment = {
  id: 'attachment-1.png',
  fileName: 'wireframe.png',
  mimeType: 'image/png',
  sizeBytes: 1024,
}

const secondImageAttachment: ImageAttachment = {
  id: 'attachment-2.png',
  fileName: 'state-machine.png',
  mimeType: 'image/png',
  sizeBytes: 2048,
}

describe('chat request seeding', () => {
  it('replays a lost thread with the current question exactly once and previous images, or refuses an empty task', () => {
    const base = { provider: 'codex' as const, model: 'gpt-6.3-astra', status: 'streaming' as const, providerSessions: {} }
    const messages = [
      createMessage('first', 'user', 'Original requirement', attachImagesToMessageMeta([imageAttachment])),
      createMessage('work', 'assistant', 'Prior result: ' + 'a'.repeat(9000)),
      createMessage('last', 'user', '/persistent new request', attachImagesToMessageMeta([secondImageAttachment])),
    ]
    const replay = resolveMissingSessionReplay({ ...base, messages }, 'en')
    assert.ok(replay)
    assert.match(replay.prompt, /^\/persistent /)
    assert.match(replay.prompt, /Original requirement/)
    assert.ok(replay.prompt.includes('a'.repeat(9000)))
    assert.equal(replay.prompt.split('new request').length, 2)
    assert.deepEqual(replay.attachments, [imageAttachment, secondImageAttachment])
    assert.equal(resolveMissingSessionReplay({ ...base, messages: [createMessage('error', 'system', 'Error')] }, 'en'), null)
    assert.equal(resolveMissingSessionReplay({ ...base, messages: [] }, 'en'), null)
  })

  it('detects when a transcript needs to be replayed into a fresh session', () => {
    assert.equal(
      hasSeededChatTranscript({
        sessionId: undefined,
        messages: [createMessage('user-1', 'user', 'Walk me through the reducer.')],
      }),
      true,
    )

    assert.equal(
      hasSeededChatTranscript({
        sessionId: 'session-123',
        messages: [createMessage('user-1', 'user', 'Walk me through the reducer.')],
      }),
      false,
    )

    assert.equal(
      hasSeededChatTranscript({
        sessionId: undefined,
        messages: [createMessage('sys-1', 'system', 'Local CLI unavailable.')],
      }),
      false,
    )
  })

  it('never probes the native session while the card is still streaming', () => {
    // Codex gives an authoritative answer on thread/resume. An extra HTTP existence check
    // cannot distinguish a not-yet-flushed file, and the packaged renderer has no HTTP origin.
    assert.equal(
      shouldProbeNativeSessionExists({ provider: 'codex', resumeSessionId: 'sess-123', messageCount: 3, streaming: false }),
      false,
    )
    // 2026-12-11：Gemini 在 init 里先认领会话号、会话文件晚 1-3 秒才落盘。若本回合还在流式
    // 输出时又发一条（插话 / 延后发送），探测会扫不到文件并清掉仍然存活的会话号，
    // 之后队列 dispatch 只能按 6000 字符全量重放。流式期间一律不探测。
    assert.equal(
      shouldProbeNativeSessionExists({ resumeSessionId: 'sess-123', messageCount: 3, streaming: false }),
      true,
    )
    assert.equal(
      shouldProbeNativeSessionExists({ resumeSessionId: 'sess-123', messageCount: 3, streaming: true }),
      false,
    )
    assert.equal(
      shouldProbeNativeSessionExists({ resumeSessionId: undefined, messageCount: 3, streaming: false }),
      false,
    )
    assert.equal(
      shouldProbeNativeSessionExists({ resumeSessionId: 'sess-123', messageCount: 0, streaming: false }),
      false,
    )
  })

  it('replays user and assistant turns while skipping system noise and keeping structured activity', () => {
    const prompt = buildSeededChatPrompt({
      language: 'en',
      prompt: 'Now fork from the assistant answer and add tests.',
      attachments: [],
      messages: [
        createMessage('user-1', 'user', 'Find the reducer bug.'),
        createMessage('assistant-1', 'assistant', 'The stale tab history lives in state.ts.'),
        createMessage('log-1', 'assistant', 'pnpm test', { kind: 'log', provider: 'codex' }),
        createMessage('tool-1', 'assistant', '', {
          kind: 'tool',
          provider: 'codex',
          structuredData: '{"tool":"Read"}',
        }),
        createMessage('system-1', 'system', 'The local CLI is unavailable.'),
      ],
    })

    assert.match(prompt, /Continue this conversation in a new session/i)
    assert.match(prompt, /User:\s+Find the reducer bug\./i)
    assert.match(prompt, /Assistant:\s+The stale tab history lives in state\.ts\./i)
    assert.match(prompt, /Latest user message:\s+Now fork from the assistant answer and add tests\./i)
    assert.doesNotMatch(prompt, /Local CLI unavailable/i)
    assert.doesNotMatch(prompt, /pnpm test/i)
    assert.match(prompt, /Structured tool data:/i)
    assert.match(prompt, /Read/i)
  })

  it('includes attachment context for replayed turns and image-only latest turns', () => {
    const prompt = buildSeededChatPrompt({
      language: 'en',
      prompt: '',
      attachments: [imageAttachment],
      messages: [
        createMessage(
          'user-1',
          'user',
          'Compare this sketch with the current layout.',
          attachImagesToMessageMeta([imageAttachment]),
        ),
      ],
    })

    assert.match(prompt, /wireframe\.png/i)
    assert.match(prompt, /latest user turn includes 1 attached image/i)
  })

  it('turns a blank continuation into an explicit continue instruction instead of "no text"', () => {
    const messages = [
      createMessage('user-1', 'user', 'Fix the reducer bug.'),
      createMessage('assistant-1', 'assistant', 'I found the bug but have not verified the fix yet.'),
    ]

    const englishPrompt = buildSeededChatPrompt({
      language: 'en',
      prompt: '',
      attachments: [],
      messages,
    })
    assert.doesNotMatch(englishPrompt, /includes no text/i)
    assert.match(englishPrompt, /Please continue\./)

    const chinesePrompt = buildSeededChatPrompt({
      language: 'zh-CN',
      prompt: '',
      attachments: [],
      messages,
    })
    assert.doesNotMatch(chinesePrompt, /没有文本内容/)
    assert.match(chinesePrompt, /请继续。/)
  })

  // 2026-12-03 现场：断线后被清会话重开的卡里，有一批模型几乎不再思考（思考轮 0%–15%），
  // 照着 transcript「一句话 + 工具行」的流水账格式，每调一次工具就汇报一句（pitfall #523）。
  it('tells the reseeded model the transcript is a log, not a reply style to imitate', () => {
    const messages = [
      createMessage('user-1', 'user', 'Add a restart button.'),
      createMessage('assistant-1', 'assistant', '正在核对按钮位置。'),
    ]
    for (const language of ['zh-CN', 'en'] as const) {
      const prompt = buildSeededChatPrompt({ language, prompt: 'continue', attachments: [], messages })
      const tail = prompt.slice(prompt.lastIndexOf(language === 'en' ? 'Latest user message:' : '当前用户消息：'))
      assert.match(tail, language === 'en' ? /not a reply style/ : /不是回复风格/)
      assert.match(tail, language === 'en' ? /think as usual/ : /照常思考/)
    }
  })

  it('replays historical image attachments into the first forked request', () => {
    const attachments = collectSeededChatAttachments({
      messages: [
        createMessage(
          'user-1',
          'user',
          'Compare this earlier sketch with the live board.',
          attachImagesToMessageMeta([imageAttachment]),
        ),
        createMessage(
          'assistant-1',
          'assistant',
          'The earlier sketch is calmer.',
          attachImagesToMessageMeta([secondImageAttachment]),
        ),
      ],
      attachments: [secondImageAttachment],
    })

    assert.deepEqual(
      attachments.map((attachment) => attachment.id),
      ['attachment-1.png', 'attachment-2.png'],
    )
  })

  it('keeps only visible-segment attachments after a compact boundary', () => {
    const attachments = collectSeededChatAttachments({
      provider: 'codex',
      status: 'idle',
      messages: [
        createMessage(
          'user-1',
          'user',
          'Older hidden image context.',
          attachImagesToMessageMeta([imageAttachment]),
        ),
        createMessage('compact-1', 'user', '/compact', {
          provider: 'codex',
          compactBoundary: 'true',
        }),
        createMessage(
          'assistant-1',
          'assistant',
          'Visible image context after compact.',
          attachImagesToMessageMeta([secondImageAttachment]),
        ),
      ],
      attachments: [],
    })

    assert.deepEqual(
      attachments.map((attachment) => attachment.id),
      ['attachment-2.png'],
    )
  })

  it('replays structured agent activity with its full details', () => {
    const prompt = buildSeededChatPrompt({
      language: 'en',
      prompt: 'Continue from that branch and finish the fix.',
      attachments: [],
      messages: [
        createMessage('user-1', 'user', 'Please inspect the failing reducer path.'),
        createMessage('tool-1', 'assistant', '', {
          kind: 'tool',
          provider: 'codex',
          structuredData: JSON.stringify({
            itemId: 'tool-1',
            kind: 'tool',
            status: 'completed',
            toolName: 'Read',
            summary: 'Inspected src/state.ts',
            toolInput: {
              file_path: 'src/state.ts',
              offset: '1740',
              limit: '80',
            },
          }),
        }),
        createMessage('command-1', 'assistant', '', {
          kind: 'command',
          provider: 'codex',
          structuredData: JSON.stringify({
            itemId: 'command-1',
            status: 'completed',
            command: 'pnpm test -- --test-name-pattern forkConversation',
            output: '9 tests passed',
            exitCode: 0,
          }),
        }),
        createMessage('reasoning-1', 'assistant', '', {
          kind: 'reasoning',
          provider: 'codex',
          structuredData: JSON.stringify({
            itemId: 'reasoning-1',
            text: 'The reducer already forks the card, but the next request loses tool context.',
          }),
        }),
        createMessage('todo-1', 'assistant', '', {
          kind: 'todo',
          provider: 'codex',
          structuredData: JSON.stringify({
            itemId: 'todo-1',
            status: 'completed',
            items: [
              {
                id: 'todo-item-1',
                content: 'Carry structured tool history into the fork seed',
                activeForm: 'Carrying structured tool history into the fork seed',
                status: 'in_progress',
                priority: 'high',
              },
            ],
          }),
        }),
        createMessage('edits-1', 'assistant', '', {
          kind: 'edits',
          provider: 'codex',
          structuredData: JSON.stringify({
            itemId: 'edits-1',
            status: 'completed',
            files: [
              {
                path: 'src/App.tsx',
                kind: 'modified',
                addedLines: 12,
                removedLines: 1,
                patch: '@@ -2330,6 +2330,17 @@\n+const requestPrompt = buildSeededChatPrompt(...)',
              },
            ],
          }),
        }),
        createMessage('ask-user-1', 'assistant', '', {
          kind: 'ask-user',
          provider: 'codex',
          structuredData: JSON.stringify({
            itemId: 'ask-user-1',
            question: 'Should the fork inherit the full tool transcript?',
            options: [
              { label: 'Yes, full context', description: 'Keep the full structured history.' },
              { label: 'No, text only', description: 'Only replay visible prose.' },
            ],
          }),
        }),
      ],
    })

    assert.match(prompt, /Tool: Read/i)
    assert.match(prompt, /file_path: src\/state\.ts/i)
    assert.match(prompt, /Command: pnpm test -- --test-name-pattern forkConversation/i)
    assert.match(prompt, /9 tests passed/i)
    assert.match(prompt, /Exit code: 0/i)
    assert.match(prompt, /Reasoning:/i)
    assert.match(prompt, /loses tool context/i)
    assert.match(prompt, /Todo:/i)
    assert.match(prompt, /Carry structured tool history into the fork seed/i)
    assert.match(prompt, /Edits:/i)
    assert.match(prompt, /src\/App\.tsx/i)
    assert.match(prompt, /buildSeededChatPrompt/i)
    assert.match(prompt, /Ask user:/i)
    assert.match(prompt, /Yes, full context/i)
  })

  it('prefers the latest compacted transcript segment when a compact boundary exists', () => {
    const prompt = buildSeededChatPrompt({
      language: 'en',
      provider: 'codex',
      status: 'idle',
      prompt: 'Keep going from the compacted branch.',
      attachments: [],
      messages: [
        createMessage('user-1', 'user', 'Older context that should stay hidden after compact.'),
        createMessage('assistant-1', 'assistant', 'Older answer that should stay hidden after compact.'),
        createMessage('compact-1', 'user', '/compact', {
          provider: 'codex',
          compactBoundary: 'true',
        }),
        createMessage('assistant-2', 'assistant', 'Compacted summary of the earlier work.'),
        createMessage('user-2', 'user', 'Visible follow-up after compact.'),
      ],
    })

    assert.doesNotMatch(prompt, /Older context that should stay hidden/i)
    assert.doesNotMatch(prompt, /Older answer that should stay hidden/i)
    assert.match(prompt, /Compacted summary of the earlier work\./i)
    assert.match(prompt, /Visible follow-up after compact\./i)
  })

  it('does not replay hidden auto-compact boundary commands into seeded prompts', () => {
    const prompt = buildSeededChatPrompt({
      language: 'en',
      provider: 'codex',
      status: 'idle',
      prompt: 'Continue from the compacted branch.',
      attachments: [],
      messages: [
        createMessage('user-1', 'user', 'Older context that should stay hidden after compact.'),
        createMessage('assistant-1', 'assistant', 'Older answer that should stay hidden after compact.'),
        createMessage('compact-1', 'user', '/compact', {
          provider: 'codex',
          compactBoundary: 'true',
          compactTrigger: 'auto',
          compactHidden: 'true',
        }),
        createMessage('assistant-2', 'assistant', 'Compacted summary of the earlier work.'),
        createMessage('user-2', 'user', 'Visible follow-up after compact.'),
      ],
    })

    assert.doesNotMatch(prompt, /User:\s+Content:\s+\/compact/i)
    assert.match(prompt, /Compacted summary of the earlier work\./i)
    assert.match(prompt, /Visible follow-up after compact\./i)
  })

  // 压缩之后「带着历史另开新会话」（换 provider、硬打断后会话被清、恢复流时清会话）：
  // 新会话里既没有 CLI 那份压缩摘要，也没有原文。Codex 靠归档回查兜底，其它 provider 没有。
  const compactedConversation = [
    createMessage('user-1', 'user', 'Original task: migrate the billing reducer. PRE_COMPACT_REQUEST'),
    createMessage('assistant-1', 'assistant', 'Decision: keep the legacy adapter. PRE_COMPACT_DECISION'),
    createMessage('compact-1', 'user', '/compact', {
      compactBoundary: 'true',
      compactTrigger: 'auto',
      compactHidden: 'true',
      compactRunStreamId: 'stream-compact',
    }),
    createMessage('assistant-2', 'assistant', 'Continuing after the compaction. POST_COMPACT_NOTE'),
    createMessage('user-2', 'user', 'Visible follow-up after compact.'),
  ]

  it('replays the conversation from before a compaction when the provider has no archive recall', () => {
    for (const provider of ['claude', 'gemini'] as const) {
      const prompt = buildSeededChatPrompt({
        language: 'en',
        provider,
        status: 'idle',
        prompt: 'Keep going.',
        attachments: [],
        messages: compactedConversation,
      })

      assert.match(prompt, /PRE_COMPACT_REQUEST/, provider)
      assert.match(prompt, /PRE_COMPACT_DECISION/, provider)
      assert.match(prompt, /POST_COMPACT_NOTE/, provider)
      assert.doesNotMatch(prompt, /User:\s+Content:\s+\/compact/i, provider)
    }
  })

  it('re-attaches images from before a compaction when the provider has no archive recall', () => {
    const attachments = collectSeededChatAttachments({
      provider: 'claude',
      status: 'idle',
      messages: [
        createMessage(
          'user-1',
          'user',
          'Image context from before the compaction.',
          attachImagesToMessageMeta([imageAttachment]),
        ),
        createMessage('compact-1', 'user', '/compact'),
        createMessage(
          'assistant-1',
          'assistant',
          'Image context after the compaction.',
          attachImagesToMessageMeta([secondImageAttachment]),
        ),
      ],
      attachments: [],
    })

    assert.deepEqual(
      attachments.map((attachment) => attachment.id),
      ['attachment-1.png', 'attachment-2.png'],
    )
  })

  it('never lets pre-compaction history fall between the seeded transcript and the archive recall', () => {
    for (const provider of providerSchema.options) {
      const archived =
        buildArchiveRecallSnapshot({ messages: compactedConversation, provider, status: 'idle' })
          ?.messages.some((message) => message.id === 'user-1') ?? false
      const replayed = /PRE_COMPACT_REQUEST/.test(
        buildSeededChatPrompt({
          language: 'en',
          provider,
          status: 'idle',
          prompt: 'Keep going.',
          attachments: [],
          messages: compactedConversation,
        }),
      )

      // 恰好一处：两处都没有就是丢历史；两处都有就是同一段历史付两遍 token。
      assert.deepEqual({ provider, archived, replayed }, { provider, archived: !replayed, replayed })
      assert.equal(archived, supportsArchiveRecall(provider), provider)
    }
  })

  it('skips transient reconnect placeholders when replaying a fresh-session prompt', () => {
    const prompt = buildSeededChatPrompt({
      language: 'en',
      provider: 'codex',
      status: 'streaming',
      prompt: 'Please continue.',
      attachments: [],
      messages: [
        createMessage('user-1', 'user', 'Finish the repair.'),
        createMessage('assistant-1', 'assistant', 'Reconnecting... 1/5'),
        createMessage('assistant-2', 'assistant', 'Reconnecting 2/5'),
      ],
    })

    assert.match(prompt, /Finish the repair\./i)
    assert.doesNotMatch(prompt, /Reconnecting/i)
  })

  it('drops provider API error lines from the replay so they cannot crowd out the original request', () => {
    const apiError =
      'API Error: API returned an empty or malformed response (HTTP 200) — check for a proxy or gateway intercepting the request'
    const prompt = buildSeededChatPrompt({
      language: 'zh-CN',
      provider: 'claude',
      status: 'streaming',
      prompt: '请继续。',
      attachments: [],
      messages: [
        createMessage('user-1', 'user', '为当下节点的确切的真实的中国环境进行政治分析'),
        createMessage('assistant-1', 'assistant', '我先通过网络检索最新动态，再给出分析。'),
        ...Array.from({ length: 45 }, (_, index) =>
          createMessage(`api-error-${index}`, 'assistant', apiError),
        ),
      ],
    })

    assert.match(prompt, /为当下节点的确切的真实的中国环境进行政治分析/)
    assert.match(prompt, /我先通过网络检索最新动态/)
    assert.doesNotMatch(prompt, /API Error/)
  })

  it('still replays a user message that happens to start with API Error', () => {
    const prompt = buildSeededChatPrompt({
      language: 'zh-CN',
      provider: 'claude',
      status: 'streaming',
      prompt: '请继续。',
      attachments: [],
      messages: [
        createMessage('user-1', 'user', 'API Error: 429 rate limited 这个报错怎么解决？USER_QUESTION_SENTINEL'),
        createMessage('assistant-1', 'assistant', '这是限流，稍后重试即可。'),
      ],
    })

    assert.match(prompt, /USER_QUESTION_SENTINEL/)
  })

  it('always keeps the opening user request when later assistant output exhausts the budget', () => {
    const prompt = buildSeededChatPrompt({
      language: 'en',
      provider: 'claude',
      status: 'streaming',
      prompt: 'Please continue.',
      attachments: [],
      messages: [
        createMessage('user-1', 'user', 'Write a political analysis of the current situation. OPENING_REQUEST_SENTINEL'),
        ...Array.from({ length: 12 }, (_, index) =>
          createMessage(`assistant-${index}`, 'assistant', `Progress note ${index}: ${'z'.repeat(900)}`),
        ),
      ],
    })

    assert.match(prompt, /OPENING_REQUEST_SENTINEL/)
    assert.match(prompt, /Progress note 11/)
  })

  it('keeps the opening user request when the newest assistant reply alone exceeds the budget', () => {
    const prompt = buildSeededChatPrompt({
      language: 'en',
      provider: 'claude',
      status: 'idle',
      prompt: 'Please continue.',
      attachments: [],
      messages: [
        createMessage('user-1', 'user', 'Short task. OPENING_REQUEST_SENTINEL'),
        createMessage('assistant-1', 'assistant', `Middle note ${'m'.repeat(300)}`),
        createMessage('assistant-2', 'assistant', `LATEST_REPLY_HEAD ${'z'.repeat(8_000)}`),
      ],
    })

    assert.match(prompt, /OPENING_REQUEST_SENTINEL/)
    assert.match(prompt, /LATEST_REPLY_HEAD/)
    assert.match(prompt, /Earlier transcript omitted:/i)
    assert.ok(prompt.length <= 6_500, `expected seeded prompt to stay bounded, got ${prompt.length}`)
  })

  // 用 Codex：只有带归档回查的 provider 才按压缩边界截断回放（见上面
  // 'replays the conversation from before a compaction…'），这条要测的是「截断 + 界面性能窗口」叠在一起。
  it('keeps post-compact history available for seeded requests when the UI adds a performance window', () => {
    const prompt = buildSeededChatPrompt({
      language: 'en',
      provider: 'codex',
      status: 'idle',
      prompt: 'Continue from the visible branch.',
      attachments: [],
      messages: [
        createMessage('old-user', 'user', 'Older context that should stay hidden after compact.'),
        createMessage('old-assistant', 'assistant', 'Older answer that should stay hidden after compact.'),
        createMessage('compact-1', 'user', '/compact', {
          provider: 'codex',
          compactBoundary: 'true',
        }),
        ...Array.from({ length: 260 }, (_, index) =>
          createMessage(
            `follow-up-${index + 1}`,
            index % 2 === 0 ? 'user' : 'assistant',
            index === 0
              ? 'First post-compact detail must stay available for seeded requests.'
              : index === 259
                ? 'Latest post-compact detail stays available too.'
                : '',
          ),
        ),
      ],
    })

    assert.doesNotMatch(prompt, /Older context that should stay hidden after compact\./i)
    assert.match(prompt, /First post-compact detail must stay available for seeded requests\./i)
    assert.match(prompt, /Latest post-compact detail stays available too\./i)
  })

  it('keeps long-chat history available for seeded requests when UI hides older messages for performance', () => {
    const prompt = buildSeededChatPrompt({
      language: 'en',
      provider: 'codex',
      status: 'idle',
      prompt: 'Continue from the existing work.',
      attachments: [],
      messages: Array.from({ length: 260 }, (_, index) =>
        createMessage(
          `message-${index + 1}`,
          index % 2 === 0 ? 'user' : 'assistant',
          index === 0
            ? 'Older context should still be replayed into the seeded request.'
            : index === 259
              ? 'Most recent context remains visible.'
              : '',
        ),
      ),
    })

    assert.match(prompt, /Older context should still be replayed into the seeded request\./i)
    assert.match(prompt, /Most recent context remains visible\./i)
  })

  it('compacts long fork transcripts to stay under the Windows command-line limit', () => {
    const prompt = buildSeededChatPrompt({
      language: 'en',
      prompt: 'Retry from the user prompt with a different solution.',
      attachments: [],
      messages: Array.from({ length: 18 }, (_, index) =>
        createMessage(
          `assistant-${index}`,
          index % 2 === 0 ? 'user' : 'assistant',
          `Transcript chunk ${index}: ${'x'.repeat(620)}`,
        ),
      ),
    })

    assert.ok(prompt.length <= 6_000, `expected seeded prompt to stay compact, got ${prompt.length}`)
    assert.match(prompt, /Latest user message:\s+Retry from the user prompt with a different solution\./i)
    assert.match(prompt, /Transcript chunk 17/i)
    assert.doesNotMatch(prompt, /Transcript chunk 1:/i)
  })

  it('keeps the full latest historical user prompt when seeding a fresh session', () => {
    const longPrompt = Array.from({ length: 1000 }, (_, index) =>
      index === 999
        ? 'line 1000: KEEP_THIS_TAIL_SENTINEL'
        : `line ${index + 1}: context detail`,
    ).join('\n')

    const prompt = buildSeededChatPrompt({
      language: 'en',
      prompt: 'What did I ask at the very end of my previous message?',
      attachments: [],
      messages: [
        createMessage('user-long', 'user', longPrompt),
        createMessage('assistant-ack', 'assistant', 'I will use the full request as context.'),
      ],
    })

    for (let index = 1; index <= 1000; index += 1) {
      const expectedLine = index === 1000
        ? 'line 1000: KEEP_THIS_TAIL_SENTINEL'
        : `line ${index}: context detail`
      assert.ok(prompt.includes(expectedLine), `missing replayed prompt line ${index}`)
    }
    assert.doesNotMatch(prompt, /Fork transcript truncated/i)
  })

  it('keeps a protected long user prompt even when earlier omitted messages need a notice', () => {
    const longPrompt = Array.from({ length: 1000 }, (_, index) =>
      index === 999
        ? 'line 1000: KEEP_PROTECTED_WITH_OMISSION_NOTICE'
        : `line ${index + 1}: protected context detail`,
    ).join('\n')

    const prompt = buildSeededChatPrompt({
      language: 'en',
      prompt: 'Continue from the preserved long request.',
      attachments: [],
      messages: [
        createMessage('older-assistant-1', 'assistant', `older assistant context ${'x'.repeat(3500)}`),
        createMessage('older-assistant-2', 'assistant', `another older assistant context ${'y'.repeat(3500)}`),
        createMessage('user-long', 'user', longPrompt),
      ],
    })

    assert.match(prompt, /Earlier transcript omitted:/i)
    assert.match(prompt, /line 1: protected context detail/i)
    assert.match(prompt, /line 1000: KEEP_PROTECTED_WITH_OMISSION_NOTICE/i)
    assert.doesNotMatch(prompt, /Fork transcript truncated/i)
  })

  it('keeps the full meaningful dialogue when transferring a long conversation to another model', () => {
    const messages: ChatMessage[] = [
      createMessage('foundational-user', 'user', 'FOUNDATIONAL GOAL: preserve the simulation design pillars.'),
      createMessage(
        'foundational-assistant',
        'assistant',
        `FOUNDATIONAL DECISION: the city simulation must stay event-driven. ${'decision-detail '.repeat(120)}`,
      ),
      ...Array.from({ length: 80 }, (_, index) =>
        createMessage(`command-${index + 1}`, 'assistant', '', {
          kind: 'command',
          structuredData: JSON.stringify({
            itemId: `command-${index + 1}`,
            kind: 'command',
            status: 'completed',
            command: `inspect-${index + 1}`,
            output: `late command output ${index + 1} ${'x'.repeat(900)}`,
            exitCode: 0,
          }),
        }),
      ),
      createMessage('latest-user', 'user', 'Continue from every decision above.'),
    ]

    const fallbackPrompt = buildSeededChatPrompt({
      language: 'en',
      prompt: 'Continue.',
      attachments: [],
      messages,
      provider: 'claude',
      status: 'idle',
    })
    const transferPrompt = buildSeededChatPrompt({
      language: 'en',
      prompt: 'Continue.',
      attachments: [],
      messages,
      provider: 'claude',
      status: 'idle',
      mode: 'model-transfer',
    })

    assert.doesNotMatch(fallbackPrompt, /FOUNDATIONAL DECISION/)
    assert.match(transferPrompt, /FOUNDATIONAL GOAL/)
    assert.match(transferPrompt, /FOUNDATIONAL DECISION/)
    assert.match(transferPrompt, /Continue from every decision above/)
  })

  it('keeps the opening request when a Codex conversation is switched to Claude', () => {
    const messages: ChatMessage[] = [
      createMessage('opening-user', 'user', 'ORIGINAL TASK: build the offline sync queue with retry backoff.'),
      ...Array.from({ length: 60 }, (_, index) =>
        createMessage(`command-${index + 1}`, 'assistant', '', {
          kind: 'command',
          structuredData: JSON.stringify({
            itemId: `command-${index + 1}`,
            kind: 'command',
            status: 'completed',
            command: `inspect-${index + 1}`,
            output: `noisy command output ${index + 1} ${'x'.repeat(900)}`,
            exitCode: 0,
          }),
        }),
      ),
      createMessage('recent-assistant', 'assistant', 'Retry backoff is wired into the queue drain loop.'),
    ]

    // The card just moved Codex -> Claude, so there is no resumable session and
    // `contextTransfer` still holds the Codex anchor. The replay mode resolved
    // here is exactly what App.tsx feeds into the seeded prompt.
    const mode = resolveChatReplayMode(
      {
        provider: 'claude',
        contextTransfer: {
          sourceProvider: 'codex',
          sourceModel: 'gpt-5-codex',
          sourceSessionId: 'codex-session',
        },
      },
      undefined,
    )

    const prompt = buildSeededChatPrompt({
      language: 'en',
      prompt: 'Keep going.',
      attachments: [],
      messages,
      provider: 'claude',
      status: 'idle',
      mode,
    })

    assert.equal(mode, 'model-transfer')
    assert.match(prompt, /ORIGINAL TASK: build the offline sync queue with retry backoff\./)
    assert.match(prompt, /Retry backoff is wired into the queue drain loop\./)
  })

  it('model transfer keeps a long tool-heavy session visible instead of one omitted counter', () => {
    const messages: ChatMessage[] = [
      createMessage('opening-user', 'user', 'ORIGINAL TASK: fix battle settlement.'),
      ...Array.from({ length: 200 }, (_, index) =>
        createMessage(`command-${index + 1}`, 'assistant', '', {
          kind: 'command',
          structuredData: JSON.stringify({
            itemId: `command-${index + 1}`,
            kind: 'command',
            status: 'completed',
            command: `inspect-step-${index + 1}`,
            output: `output ${index + 1} ${'x'.repeat(900)}`,
            exitCode: 0,
          }),
        }),
      ),
      createMessage('recent-assistant', 'assistant', 'Settlement now happens once.'),
    ]
    const prompt = buildSeededChatPrompt({
      language: 'en',
      prompt: 'Continue.',
      attachments: [],
      messages,
      provider: 'claude',
      status: 'idle',
      mode: 'model-transfer',
    })

    assert.match(prompt, /inspect-step-1/)
    assert.match(prompt, /inspect-step-100/)
    assert.match(prompt, /inspect-step-200/)
    assert.doesNotMatch(prompt, /Earlier transcript omitted/)
  })

  it('model transfer keeps the newest command digests when digests alone overflow their cap', () => {
    const messages: ChatMessage[] = [
      createMessage('opening-user', 'user', 'ORIGINAL TASK: fix battle settlement.'),
      ...Array.from({ length: 300 }, (_, index) =>
        createMessage(`command-${index + 1}`, 'assistant', '', {
          kind: 'command',
          structuredData: JSON.stringify({
            itemId: `command-${index + 1}`,
            kind: 'command',
            status: 'completed',
            command: `inspect-step-${index + 1} ${'y'.repeat(150)}`,
            output: `output ${index + 1} ${'x'.repeat(900)}`,
            exitCode: 0,
          }),
        }),
      ),
      createMessage('recent-assistant', 'assistant', 'Settlement now happens once.'),
    ]
    const prompt = buildSeededChatPrompt({
      language: 'en',
      prompt: 'Continue.',
      attachments: [],
      messages,
      provider: 'claude',
      status: 'idle',
      mode: 'model-transfer',
    })

    // 摘要超过总量上限后，只该丢最旧的摘要；收尾循环不能把摘要整批删光。
    const digestLines = prompt.match(/- Ran: inspect-step-\d+/g) ?? []
    assert.ok(digestLines.length >= 100, `expected >=100 digest lines, got ${digestLines.length}`)
    assert.match(prompt, /inspect-step-300/)
    assert.match(prompt, /ORIGINAL TASK: fix battle settlement\./)
  })

  // 症状：换完模型后第一轮流断/被拒，恢复会清会话重放；这条路径之前手写了
  //   buildSeededChatPrompt 却忘了传 mode，落回 6000 字符预算，最早的需求被挤掉。
  // 根因：mode 由每个调用点自己推，恢复路径漏了一处（2026-11-18 审查发现）。
  // 决策：App 不再自己推 mode，统一走 buildSeededChatPromptForCard；本测试守住
  //   「同一张卡、同一份消息，不管从哪条路径重放，结果都按卡上的 contextTransfer 定档」。
  it('buildSeededChatPromptForCard replays with model transfer whenever the card carries a transfer anchor', () => {
    const messages: ChatMessage[] = [
      createMessage('opening-user', 'user', 'ORIGINAL TASK: keep the daily report stable.'),
      ...Array.from({ length: 60 }, (_, index) =>
        createMessage(`command-${index + 1}`, 'assistant', '', {
          kind: 'command',
          structuredData: JSON.stringify({
            itemId: `command-${index + 1}`,
            kind: 'command',
            status: 'completed',
            command: `inspect-${index + 1}`,
            output: `noisy output ${index + 1} ${'x'.repeat(900)}`,
            exitCode: 0,
          }),
        }),
      ),
      createMessage('recent-assistant', 'assistant', 'Report pipeline is stable now.'),
    ]
    const transferredCard = {
      provider: 'claude' as const,
      status: 'idle' as const,
      messages,
      contextTransfer: {
        sourceProvider: 'codex' as const,
        sourceModel: 'gpt-5-codex',
        sourceSessionId: 'codex-session',
      },
    }

    // 恢复路径（清会话重放）调用时不带 resumeSessionId，结果必须和正常发送一致：
    // 整段对话按换模型档位回放，不出现「N 条被省略」的计数器。
    const recoveryPrompt = buildSeededChatPromptForCard({
      card: transferredCard,
      resumeSessionId: undefined,
      language: 'en',
      prompt: 'Please continue.',
      attachments: [],
    })
    assert.match(recoveryPrompt, /ORIGINAL TASK: keep the daily report stable\./)
    assert.doesNotMatch(recoveryPrompt, /Earlier transcript omitted/)

    // 没有锚点的卡照旧走紧凑预算：结构化输出被截成摘要/截断块，完整输出不再出现。
    const plainPrompt = buildSeededChatPromptForCard({
      card: { ...transferredCard, contextTransfer: undefined },
      resumeSessionId: undefined,
      language: 'en',
      prompt: 'Please continue.',
      attachments: [],
    })
    assert.match(plainPrompt, /ORIGINAL TASK: keep the daily report stable\./)
    assert.match(recoveryPrompt, /noisy output 1 x{900}/)
    assert.doesNotMatch(plainPrompt, /noisy output 1 x{900}/)
  })

  it('appends only delta turns and attachments when resuming a restored route session with a sync cursor', () => {
    const messages: ChatMessage[] = [
      {
        ...createMessage('msg-a1', 'user', 'Earlier turn on Relay A', attachImagesToMessageMeta([imageAttachment])),
        createdAt: '2026-12-05T01:00:00.000Z',
      },
      {
        ...createMessage('msg-a2', 'assistant', 'Reply from Relay A'),
        createdAt: '2026-12-05T01:01:00.000Z',
      },
      {
        ...createMessage('msg-b1', 'user', 'Follow-up turn on Relay B', attachImagesToMessageMeta([secondImageAttachment])),
        createdAt: '2026-12-05T01:02:00.000Z',
      },
      {
        ...createMessage('msg-b2', 'assistant', 'Reply from Relay B'),
        createdAt: '2026-12-05T01:03:00.000Z',
      },
    ]

    const result = resolveChatRequestPayloadForCard({
      card: {
        provider: 'claude',
        status: 'idle',
        messages,
        providerSessions: {
          'claude@sync-after': 'msg-a2',
          'claude@sync-after-at': '2026-12-05T01:01:00.000Z',
        },
      },
      resumeSessionId: 'sess-relay-a',
      language: 'en',
      prompt: 'Now finish the remaining step.',
      attachments: [],
    })

    assert.equal(result.seedsTranscript, false)
    assert.equal(result.usedRouteCatchUp, true)
    assert.doesNotMatch(result.prompt, /Earlier turn on Relay A/)
    assert.doesNotMatch(result.prompt, /Reply from Relay A/)
    assert.match(result.prompt, /Follow-up turn on Relay B/)
    assert.match(result.prompt, /Reply from Relay B/)
    assert.match(result.prompt, /Now finish the remaining step\./)
    assert.deepEqual(
      result.attachments.map((item) => item.id),
      [secondImageAttachment.id],
    )

    // `/compact` 等控制请求跳过增量包装，保持原样透传
    const compactResult = resolveChatRequestPayloadForCard({
      card: {
        provider: 'claude',
        status: 'idle',
        messages,
        providerSessions: { 'claude@sync-after': 'msg-a2' },
      },
      resumeSessionId: 'sess-relay-a',
      language: 'en',
      prompt: '/compact',
      attachments: [],
      skipCatchUp: true,
    })
    assert.equal(compactResult.usedRouteCatchUp, false)
    assert.equal(compactResult.prompt, '/compact')
  })

  it('falls back to afterCreatedAt when the sync anchor message was trimmed out, and supports start sentinel', () => {
    const trimmedWindow: ChatMessage[] = [
      {
        ...createMessage('msg-old', 'user', 'Before switch'),
        createdAt: '2026-12-05T01:00:30.000Z',
      },
      {
        ...createMessage('msg-b1', 'user', 'Delta turn after switch'),
        createdAt: '2026-12-05T01:02:00.000Z',
      },
    ]

    const byTimestamp = resolveChatRequestPayloadForCard({
      card: {
        provider: 'claude',
        status: 'idle',
        messages: trimmedWindow,
        providerSessions: {
          'claude@sync-after': 'msg-trimmed-away',
          'claude@sync-after-at': '2026-12-05T01:01:00.000Z',
        },
      },
      resumeSessionId: 'sess-relay-a',
      language: 'zh-CN',
      prompt: '继续',
      attachments: [],
    })
    assert.equal(byTimestamp.usedRouteCatchUp, true)
    assert.doesNotMatch(byTimestamp.prompt, /Before switch/)
    assert.match(byTimestamp.prompt, /Delta turn after switch/)

    const fromStart = resolveChatRequestPayloadForCard({
      card: {
        provider: 'claude',
        status: 'idle',
        messages: trimmedWindow,
        providerSessions: {
          'claude@sync-after': ROUTE_SYNC_FROM_START,
        },
      },
      resumeSessionId: 'sess-relay-a',
      language: 'zh-CN',
      prompt: '继续',
      attachments: [],
    })
    assert.equal(fromStart.usedRouteCatchUp, true)
    assert.match(fromStart.prompt, /Before switch/)
    assert.match(fromStart.prompt, /Delta turn after switch/)
  })

})

describe('lost native session replay (2026-12-10)', () => {
  it('uses the model-transfer budget so a dead session does not shrink the transcript to 6k chars', () => {
    // 现场：Gemini 卡点「继续」时卡上的会话号在 CLI 那边没有文件，兜底开了空会话，
    // 整段历史丢失。探测到会话已失效后必须按大预算重放，不能退回 fallback 的 6000 字符。
    const longTail = 'x'.repeat(20_000)
    const messages: ChatMessage[] = [
      createMessage('m1', 'user', 'Opening requirement: keep the respawn logic in one place'),
      createMessage('m2', 'assistant', longTail),
      createMessage('m3', 'user', 'and make the border case pass'),
    ]

    const card = {
      provider: providerSchema.parse('gemini'),
      status: 'idle' as const,
      messages,
      providerSessions: {},
    }

    const lost = resolveChatRequestPayloadForCard({
      card,
      resumeSessionId: undefined,
      language: 'zh-CN',
      prompt: '继续',
      attachments: [],
      lostNativeSession: true,
    })
    const plain = resolveChatRequestPayloadForCard({
      card,
      resumeSessionId: undefined,
      language: 'zh-CN',
      prompt: '继续',
      attachments: [],
    })

    assert.equal(lost.seedsTranscript, true)
    assert.match(lost.prompt, /Opening requirement/)
    // 大预算下 2 万字符的助手回合仍在；fallback 的 6000 字符预算会把它整条挤掉。
    assert.ok(lost.prompt.length > plain.prompt.length)
    assert.match(plain.prompt, /Opening requirement/)
  })
})

it('preserves explicit Astra long tasks across transcript seeding without replaying old WAV files', () => {
  const wav = { ...imageAttachment, id: 'take.wav', fileName: 'take.wav', mimeType: 'audio/wav' as const }
  const messages = [
    createMessage('u', 'user', 'listen', attachImagesToMessageMeta([wav, imageAttachment])),
    createMessage('a', 'assistant', 'ok'),
  ]
  const result = resolveChatRequestPayloadForCard({
    card: { messages, providerSessions: {}, status: 'idle', provider: 'codex' }, model: 'gpt-6.3-astra',
    resumeSessionId: undefined, language: 'en', prompt: '/persistent review', attachments: [],
  })
  assert.match(result.prompt, /^\/persistent /)
  assert.equal(result.prompt.match(/\/persistent/g)?.length, 1)
  assert.deepEqual(result.attachments, [imageAttachment])
  const switched = resolveChatRequestPayloadForCard({
    card: { messages, providerSessions: {}, status: 'idle', provider: 'claude' }, resumeSessionId: undefined,
    language: 'en', prompt: 'continue', attachments: [],
  })
  assert.deepEqual(switched.attachments, [imageAttachment])
})

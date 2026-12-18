import assert from 'node:assert/strict'
import test from 'node:test'

import type { ChatMessage, ChatRequest } from '../shared/schema.ts'
import { createClaudeTurnParser } from '../server/providers.ts'
import { resolveStreamedAssistantMessageTarget } from '../src/app-helpers.ts'

// Regression guard for the "Opus 输出流被切碎" report: a single Claude text
// content block streams as many `text_delta` chunks, and the CLI can interleave
// tool/command activity events between those chunks (parallel agents, background
// tool results). The renderer keys streamed prose by the delta's `itemId`; when
// Claude deltas carried no id at all, an activity arriving mid-sentence made the
// renderer start a brand new bubble, splitting one sentence into two ("哪些是空"
// + tool card + "壳。").
const createRecordingSink = () => {
  const record = {
    deltas: [] as { content: string; itemId?: string }[],
    activities: [] as unknown[],
    errors: [] as string[],
    done: false,
  }

  return {
    record,
    sink: {
      onSession: () => {},
      onDelta: (content: string, itemId?: string) => record.deltas.push({ content, itemId }),
      onLog: () => {},
      onAssistantMessage: () => {},
      onActivity: (activity: unknown) => record.activities.push(activity),
      onDone: () => {
        record.done = true
      },
      onError: (message: string) => {
        record.errors.push(message)
      },
    },
  }
}

const createParser = () => {
  const { record, sink } = createRecordingSink()
  const parser = createClaudeTurnParser({
    request: { prompt: 'go', provider: 'claude' } as ChatRequest,
    sink,
    language: 'zh-CN',
    killChild: () => {},
  })
  return { record, parser }
}

const line = (value: unknown) => JSON.stringify(value)

const startText = (id: string, text: string) => [
  { type: 'message_start', message: { id } },
  { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
  { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } },
]

for (const completed of [true, false]) {
  test(`a ${completed ? 'closed' : 'retried'} Claude block cannot own the following message's text or quoting state`, () => {
    for (const tail of ['<in', '<invoke name="Read">', '<ask-user-question>{', '`', '工具调用失败，重试。']) {
      const { parser, record } = createParser()
      for (const event of [
        ...startText('old', tail),
        ...(completed ? [{ type: 'content_block_stop', index: 0 }] : []),
        ...startText('new', '新回答。<invoke name="Read">hidden</invoke>完成。'),
        { type: 'content_block_stop', index: 0 },
      ]) parser.handleLine(line({ type: 'stream_event', event }))
      const visible = record.deltas.filter(d => d.itemId === 'new:text:0').map(d => d.content).join('')
      parser.cancel()
      assert.equal(visible, '新回答。完成。', tail)
      if (tail === '<in') {
        assert.equal(record.deltas.filter(d => d.itemId === 'old:text:0').map(d => d.content).join(''), completed ? tail : '')
      }
    }
  })
}

test('a short retry phrase cannot hold an entire long answer until the end of the stream', () => {
  const { parser, record } = createParser()
  const text = '工具调用失败的原因如下。' + '这里是具体分析。'.repeat(600)
  for (const event of startText('msg', text)) parser.handleLine(line({ type: 'stream_event', event }))
  parser.cancel()
  assert.equal(record.deltas.map(d => d.content).join('').length, text.length)
})

test('a short final answer after a real tool is not the tool marker of the previous block', () => {
  for (const answer of ['Yes', '好', 'Done', 'The answer is\nblue']) {
    const { parser, record } = createParser()
    parser.handleLine(line({ type: 'assistant', message: {
      id: 'tool', content: [{ type: 'tool_use', id: 'id', name: 'Read', input: { file_path: 'file.ts' } }],
    } }))
    for (const event of [...startText('new', answer), { type: 'content_block_stop', index: 0 }]) {
      parser.handleLine(line({ type: 'stream_event', event }))
    }
    parser.handleLine(line({ type: 'result', subtype: 'success', is_error: false }))
    assert.equal(record.deltas.map(d => d.content).join(''), answer)
  }
})

test('two legacy text blocks without a start still own separate residual prefixes', () => {
  const { parser, record } = createParser()
  for (const [index, text] of ['1<in', '2<ask'].entries()) {
    parser.handleLine(line({ type: 'stream_event', event: {
      type: 'content_block_delta', index, delta: { type: 'text_delta', text },
    } }))
    parser.handleLine(line({ type: 'stream_event', event: { type: 'content_block_stop', index } }))
  }
  parser.cancel()
  const keys = [...new Set(record.deltas.map(d => d.itemId))]
  assert.deepEqual(keys.map(id => record.deltas.filter(d => d.itemId === id).map(d => d.content).join('')), ['1<in', '2<ask'])
})

test('whole assistant messages cannot carry a previous tool retry into a valid answer', () => {
  const { parser, record } = createParser()
  for (const [id, text] of [
    ['bad', '工具调用格式坏了，重新发。<invoke name="Read">hidden</invoke>'],
    ['real', '真正的回答。'],
  ]) {
    parser.handleLine(line({ type: 'assistant', message: { id, content: [{ type: 'text', text }] } }))
  }
  parser.handleLine(line({ type: 'result', subtype: 'success', is_error: false }))
  assert.deepEqual(record.deltas, [{ itemId: 'real:text', content: '真正的回答。' }])
})

test('a tool prefix cannot remove the last word of the prose after its closing tag', () => {
  const { parser, record } = createParser()
  for (const event of [...startText('msg', '<invoke name="Read">hidden</invoke>Done'), { type: 'content_block_stop', index: 0 }]) {
    parser.handleLine(line({ type: 'stream_event', event }))
  }
  parser.handleLine(line({ type: 'result', subtype: 'success', is_error: false }))
  assert.deepEqual(record.deltas, [{ itemId: 'msg:text:0', content: 'Done' }])
})

test('Claude text deltas in one content block keep a stable itemId across interleaved activity', () => {
  const { record, parser } = createParser()

  parser.handleLine(line({ type: 'system', subtype: 'init', session_id: 'sess-1' }))
  parser.handleLine(
    line({ type: 'stream_event', event: { type: 'message_start', message: { id: 'msg_1' } } }),
  )
  parser.handleLine(
    line({
      type: 'stream_event',
      event: { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
    }),
  )
  parser.handleLine(
    line({
      type: 'stream_event',
      event: {
        type: 'content_block_delta',
        index: 0,
        delta: { type: 'text_delta', text: '我自己核一下"哪些包是真代码、哪些是空' },
      },
    }),
  )

  // A tool result from an earlier, still-open tool lands mid-sentence.
  parser.handleLine(
    line({
      type: 'assistant',
      message: {
        content: [
          { type: 'tool_use', id: 'toolu_mid', name: 'Read', input: { file_path: 'session.ts' } },
        ],
      },
    }),
  )

  parser.handleLine(
    line({
      type: 'stream_event',
      event: {
        type: 'content_block_delta',
        index: 0,
        delta: { type: 'text_delta', text: '壳"。' },
      },
    }),
  )

  const textDeltas = record.deltas.filter((entry) => entry.content.trim())
  assert.equal(textDeltas.length, 2, 'both halves of the sentence should reach the renderer')
  assert.ok(
    textDeltas[0].itemId,
    'Claude text deltas must carry a content-block item id so the renderer can keep appending to one bubble',
  )
  assert.equal(
    textDeltas[0].itemId,
    textDeltas[1].itemId,
    'deltas from the same content block must share one itemId even when activity interleaves',
  )
})

test('Claude text deltas from different content blocks get different itemIds', () => {
  const { record, parser } = createParser()

  parser.handleLine(line({ type: 'system', subtype: 'init', session_id: 'sess-2' }))
  parser.handleLine(
    line({ type: 'stream_event', event: { type: 'message_start', message: { id: 'msg_a' } } }),
  )
  parser.handleLine(
    line({
      type: 'stream_event',
      event: { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
    }),
  )
  parser.handleLine(
    line({
      type: 'stream_event',
      event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: '先看代码。' } },
    }),
  )
  parser.handleLine(line({ type: 'stream_event', event: { type: 'content_block_stop', index: 0 } }))

  // Second assistant message after the tool round-trip: a genuinely new bubble.
  parser.handleLine(
    line({ type: 'stream_event', event: { type: 'message_start', message: { id: 'msg_b' } } }),
  )
  parser.handleLine(
    line({
      type: 'stream_event',
      event: { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
    }),
  )
  parser.handleLine(
    line({
      type: 'stream_event',
      event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: '结论如下。' } },
    }),
  )

  const textDeltas = record.deltas.filter((entry) => entry.content.trim())
  assert.equal(textDeltas.length, 2)
  assert.ok(textDeltas[0].itemId && textDeltas[1].itemId)
  assert.notEqual(
    textDeltas[0].itemId,
    textDeltas[1].itemId,
    'separate assistant messages must stay separate bubbles',
  )
})

test('an itemId keeps resolving to the same bubble after activity cleared the active message', () => {
  const itemId = 'msg_1:text:0'
  const first = resolveStreamedAssistantMessageTarget({
    messages: [],
    provider: 'claude',
    streamId: 'stream-1',
    itemId,
    model: 'claude-opus-5',
  })
  assert.ok(first.messageToAppend, 'the first delta of a block opens a bubble')

  const messages: ChatMessage[] = [
    first.messageToAppend as ChatMessage,
    {
      id: 'claude:stream-1:item:toolu_mid',
      role: 'assistant',
      content: '',
      createdAt: new Date().toISOString(),
    },
  ]

  // onActivity clears activeMessageId/activeItemId so that post-tool prose opens
  // a new bubble. A delta that still carries its block id must ignore that reset
  // and keep appending to the bubble it started.
  const second = resolveStreamedAssistantMessageTarget({
    messages,
    provider: 'claude',
    streamId: 'stream-1',
    itemId,
    activeMessageId: undefined,
    activeItemId: undefined,
    model: 'claude-opus-5',
  })

  assert.equal(second.messageId, first.messageId)
  assert.equal(second.messageToAppend, undefined, 'no second bubble for the same block')
})

// 症状：气泡「完成。末」下面紧跟一条完整的「已完成。……」（2026-09-16 用户截图，
// 会话 a2621231）。原生 jsonl 里根本没有 msg_011Cf6phFS：上游流吐了几个字就断，
// CLI 在进程内静默重试开了新 message（msg_011Cf6pkDY），旧半截既没有
// content_block_stop 也没有 `assistant` 落盘事件。IDE 按 message_start 正确开了新气泡，
// 却没人收回被重试替代的那半截。
test('a message_start arriving while the previous text block is still open retracts the orphaned partial bubble', () => {
  const retracted: { itemId: string; content: string }[] = []
  const sinkWithRetract = createRecordingSink()
  const retractingParser = createClaudeTurnParser({
    request: { prompt: 'go', provider: 'claude' } as ChatRequest,
    sink: {
      ...sinkWithRetract.sink,
      onAssistantMessage: (message: { itemId: string; content: string }) => retracted.push(message),
    },
    language: 'zh-CN',
    killChild: () => {},
  })

  retractingParser.handleLine(line({ type: 'system', subtype: 'init', session_id: 'sess-3' }))
  retractingParser.handleLine(
    line({ type: 'stream_event', event: { type: 'message_start', message: { id: 'msg_dead' } } }),
  )
  retractingParser.handleLine(
    line({
      type: 'stream_event',
      event: { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
    }),
  )
  retractingParser.handleLine(
    line({
      type: 'stream_event',
      event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: '完成。末' } },
    }),
  )
  // No content_block_stop / assistant event: upstream died, CLI retried in-process.
  retractingParser.handleLine(
    line({ type: 'stream_event', event: { type: 'message_start', message: { id: 'msg_alive' } } }),
  )
  retractingParser.handleLine(
    line({
      type: 'stream_event',
      event: { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
    }),
  )
  retractingParser.handleLine(
    line({
      type: 'stream_event',
      event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: '已完成。' } },
    }),
  )

  const deadItemId = sinkWithRetract.record.deltas.find((d) => d.content === '完成。末')?.itemId
  assert.ok(deadItemId, 'the partial text was streamed under an itemId')
  assert.deepEqual(
    retracted,
    [{ itemId: deadItemId, content: '' }],
    'the orphaned block must be retracted exactly once when the retry message starts',
  )
})

test('a properly closed message followed by a new message_start is NOT retracted', () => {
  const retracted: { itemId: string; content: string }[] = []
  const { sink } = createRecordingSink()
  const parser = createClaudeTurnParser({
    request: { prompt: 'go', provider: 'claude' } as ChatRequest,
    sink: {
      ...sink,
      onAssistantMessage: (message: { itemId: string; content: string }) => retracted.push(message),
    },
    language: 'zh-CN',
    killChild: () => {},
  })
  parser.handleLine(line({ type: 'system', subtype: 'init', session_id: 'sess-4' }))
  parser.handleLine(
    line({ type: 'stream_event', event: { type: 'message_start', message: { id: 'msg_a' } } }),
  )
  parser.handleLine(
    line({
      type: 'stream_event',
      event: { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
    }),
  )
  parser.handleLine(
    line({
      type: 'stream_event',
      event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: '先看代码。' } },
    }),
  )
  parser.handleLine(line({ type: 'stream_event', event: { type: 'content_block_stop', index: 0 } }))
  parser.handleLine(
    line({ type: 'stream_event', event: { type: 'message_start', message: { id: 'msg_b' } } }),
  )
  assert.deepEqual(retracted, [])
})

// 症状：卡片永久留着一条把 [SYSTEM NOTIFICATION]/<task-notification> 原样复读的垃圾气泡
//   （2026-10-17，CLI 2.1.280，msg_011Cg88kjJLt3hXn6nVKQbmd:text:0）。
// 根因：CLI 判定该回复无效、不落盘，注入 meta user「The previous response failed to produce
//   a valid tool call. Please retry the tool call now.」让模型重来；IDE 已流出的气泡没人收回。
for (const contentShape of ['string', 'text-blocks'] as const) {
  test(`CLI "failed to produce a valid tool call" retry (${contentShape}) retracts the discarded message bubbles`, () => {
    const retracted: { itemId: string; content: string }[] = []
    const logs: string[] = []
    const base = createRecordingSink()
    const parser = createClaudeTurnParser({
      request: { prompt: 'go', provider: 'claude' } as ChatRequest,
      sink: {
        ...base.sink,
        onLog: (message: string) => logs.push(message),
        onAssistantMessage: (message: { itemId: string; content: string }) => retracted.push(message),
      },
      language: 'zh-CN',
      killChild: () => {},
    })
    parser.handleLine(line({ type: 'system', subtype: 'init', session_id: 'sess-5' }))
    parser.handleLine(
      line({ type: 'stream_event', event: { type: 'message_start', message: { id: 'msg_bad' } } }),
    )
    parser.handleLine(
      line({
        type: 'stream_event',
        event: { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
      }),
    )
    parser.handleLine(
      line({
        type: 'stream_event',
        event: {
          type: 'content_block_delta',
          index: 0,
          delta: { type: 'text_delta', text: '[SYSTEM NOTIFICATION - NOT USER INPUT] <task-notification>' },
        },
      }),
    )
    parser.handleLine(line({ type: 'stream_event', event: { type: 'content_block_stop', index: 0 } }))
    parser.handleLine(
      line({
        type: 'stream_event',
        event: { type: 'message_delta', delta: { stop_reason: 'end_turn' } },
      }),
    )
    parser.handleLine(line({ type: 'stream_event', event: { type: 'message_stop' } }))
    const retryText =
      'The previous response failed to produce a valid tool call. Please retry the tool call now.'
    parser.handleLine(
      line({
        type: 'user',
        isMeta: true,
        message: {
          role: 'user',
          content: contentShape === 'string' ? retryText : [{ type: 'text', text: retryText }],
        },
      }),
    )
    const badItemId = base.record.deltas[0]?.itemId
    assert.equal(badItemId, 'msg_bad:text:0')
    assert.deepEqual(retracted, [{ itemId: badItemId, content: '' }])
    assert.ok(!logs.some((entry) => entry.includes('failed to produce a valid tool call')))
    assert.ok(!base.record.deltas.some((d) => d.content.includes('failed to produce')))
    assert.ok(
      !JSON.stringify(base.record.activities).includes('failed to produce'),
      'retry nudge must not surface as an activity',
    )
  })
}

test('a real reply after the CLI retry is not swallowed by a half-open tool-call block of the discarded message', () => {
  const base = createRecordingSink()
  const parser = createClaudeTurnParser({
    request: { prompt: 'go', provider: 'claude' } as ChatRequest,
    sink: base.sink,
    language: 'zh-CN',
    killChild: () => {},
  })
  parser.handleLine(line({ type: 'system', subtype: 'init', session_id: 'sess-6' }))
  parser.handleLine(line({ type: 'stream_event', event: { type: 'message_start', message: { id: 'msg_bad' } } }))
  parser.handleLine(
    line({
      type: 'stream_event',
      event: { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
    }),
  )
  parser.handleLine(
    line({
      type: 'stream_event',
      event: {
        type: 'content_block_delta',
        index: 0,
        delta: { type: 'text_delta', text: '<function_calls>\n<invoke name="AskUserQuestion">' },
      },
    }),
  )
  parser.handleLine(line({ type: 'stream_event', event: { type: 'content_block_stop', index: 0 } }))
  parser.handleLine(line({ type: 'stream_event', event: { type: 'message_stop' } }))
  parser.handleLine(
    line({
      type: 'user',
      isMeta: true,
      message: {
        role: 'user',
        content:
          'The previous response failed to produce a valid tool call. Please retry the tool call now.',
      },
    }),
  )
  parser.handleLine(line({ type: 'stream_event', event: { type: 'message_start', message: { id: 'msg_real' } } }))
  parser.handleLine(
    line({
      type: 'stream_event',
      event: { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
    }),
  )
  parser.handleLine(
    line({
      type: 'stream_event',
      event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: '真正的回复' } },
    }),
  )
  parser.handleLine(line({ type: 'stream_event', event: { type: 'content_block_stop', index: 0 } }))
  parser.handleLine(line({ type: 'stream_event', event: { type: 'message_stop' } }))
  parser.handleLine(line({ type: 'result', subtype: 'success', is_error: false, session_id: 'sess-6' }))

  const visible = base.record.deltas.map((d) => d.content).join('')
  assert.ok(visible.includes('真正的回复'), `real reply was swallowed; visible=${JSON.stringify(visible)}`)
})

test('a streamed Claude message does not mute a later whole reply or duplicate its own echo', () => {
  const { parser, record } = createParser()
  const whole = (id: string, text: string) => parser.handleLine(line({
    type: 'assistant', message: { id, content: [{ type: 'text', text }] },
  }))
  for (const event of [...startText('first', '第一段。'), { type: 'content_block_stop', index: 0 }]) {
    parser.handleLine(line({ type: 'stream_event', event }))
  }
  whole('first', '第一段。')
  whole('next', '第二段。')
  whole('first', '第一段。')
  parser.handleLine(line({ type: 'result', subtype: 'success' }))
  assert.deepEqual(record.deltas.map(d => d.content), ['第一段。', '第二段。'])
})

test('a whole assistant envelope cannot join independent text blocks before stripping protocol', () => {
  for (const broken of ['<invoke name="Read">hidden', '<ask-user-question>{', '<function_calls><invoke>']) {
    const { parser, record } = createParser()
    parser.handleLine(line({ type: 'assistant', message: {
      id: 'whole', content: [
        { type: 'text', text: '前言。' + broken }, { type: 'text', text: '真正的回答。' },
      ],
    } }))
    parser.handleLine(line({ type: 'result', subtype: 'success' }))
    assert.equal(record.deltas.map(d => d.content).join(''), '前言。真正的回答。', broken)
  }
})

test('a Claude transport failure releases the pending text but never half a tool payload', () => {
  for (const [text, expected] of [['最后一个字\n好', '最后一个字\n好'], ['Done', 'Done'], ['看这里。<invoke name="Read">secret', '看这里。']]) {
    const { parser, record } = createParser()
    for (const event of startText('msg', text)) parser.handleLine(line({ type: 'stream_event', event }))
    parser.handleProcessClosed(1)
    assert.equal(record.errors.length, 1)
    assert.equal(record.deltas.map(d => d.content).join(''), expected)
  }
})

test('a typed tool without a real activity still resumes whether earlier prose was committed or retracted', () => {
  for (const keepPriorAnswer of [false, true]) {
    const { parser, record } = createParser()
    parser.handleLine(line({ type: 'system', subtype: 'init', session_id: 'session' }))
    const stream = (events: unknown[]) => {
      for (const event of events) parser.handleLine(line({ type: 'stream_event', event }))
    }
    if (keepPriorAnswer) stream([...startText('ok', '已确认的答复。'), { type: 'content_block_stop', index: 0 }])
    stream(startText('old', '不再有效的残句。'))
    stream([...startText('new', '<invoke name="Read">ignored</invoke>'), { type: 'content_block_stop', index: 0 }])
    parser.handleLine(line({ type: 'result', subtype: 'success' }))
    assert.equal(record.done, false)
    assert.equal(record.errors.length, 1)
  }
})

test('a tool event from another message cannot commit the current interrupted text block', () => {
  const { record, sink } = createRecordingSink()
  const retracted: string[] = []
  const parser = createClaudeTurnParser({
    request: { prompt: 'go', provider: 'claude' } as ChatRequest, language: 'zh-CN', killChild() {},
    sink: { ...sink, onAssistantMessage: item => retracted.push(item.itemId) },
  })
  for (const event of startText('partial', '这是一段残句。')) parser.handleLine(line({ type: 'stream_event', event }))
  parser.handleLine(line({ type: 'assistant', message: { id: 'other', content: [
    { type: 'tool_use', id: 'tool', name: 'Read', input: {} },
  ] } }))
  for (const event of startText('retry', '完整的答复。')) parser.handleLine(line({ type: 'stream_event', event }))
  parser.handleLine(line({ type: 'result', subtype: 'success' }))
  assert.equal(record.activities.length, 1)
  assert.deepEqual(retracted, ['partial:text:0'])
})

test('a retry nudge retracts only the last complete unstreamed answer', () => {
  const { record, sink } = createRecordingSink()
  const retracted: string[] = []
  const parser = createClaudeTurnParser({
    request: { prompt: 'go', provider: 'claude' } as ChatRequest, language: 'zh-CN', killChild() {},
    sink: { ...sink, onAssistantMessage: item => retracted.push(item.itemId) },
  })
  for (const id of ['good', 'discard']) {
    parser.handleLine(line({ type: 'assistant', message: { id, content: [{ type: 'text', text: id + ' answer.' }] } }))
  }
  parser.handleLine(line({ type: 'user', isMeta: true, message: {
    role: 'user', content: 'The previous response failed to produce a valid tool call. Please retry the tool call now.',
  } }))
  parser.handleLine(line({ type: 'result', subtype: 'success' }))
  assert.equal(record.deltas.length, 2)
  assert.deepEqual(retracted, ['discard:text'])
})

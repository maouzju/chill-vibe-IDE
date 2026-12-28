import assert from 'node:assert/strict'
import test from 'node:test'
import * as React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

import { MessageBubble, StreamingIndicator } from '../src/components/MessageBubble.tsx'
import { areMessageBubblePropsEqual } from '../src/components/message-bubble-memo.ts'

;(globalThis as typeof globalThis & { React: typeof React }).React = React

test('native reconnect labels do not borrow the IDE retry count in either language', () => {
  for (const language of ['en', 'zh-CN'] as const) {
    const markup = renderToStaticMarkup(
      <StreamingIndicator messages={[]} language={language} recoveryStatus={{ kind: 'native-reconnecting' }} />,
    )
    assert.match(markup, /streaming-recovery is-reconnecting/)
    assert.ok(markup.includes(language === 'en' ? 'Reconnecting\u2026' : '正在重连\u2026'))
    assert.doesNotMatch(markup, /\d+\//)
  }
})

test('MessageBubble wraps sticky user prompts in a top-anchor shell', () => {
  const markup = renderToStaticMarkup(
    <MessageBubble
      language="en"
      message={{
        id: 'user-sticky-1',
        role: 'user',
        content: 'Keep this prompt visible while the reply streams.',
        createdAt: '2026-04-11T10:00:00.000Z',
      }}
      workspacePath="D:\\Git\\chill-vibe"
      answeredOption={null}
      onSelectAskUserOption={() => undefined}
      isStickyToTop
    />,
  )

  assert.match(markup, /class="message-entry message-entry-user"/)
  assert.match(markup, /class="message-entry-shell message-sticky-shell"/)
  assert.match(markup, /data-sticky-message-id="user-sticky-1"/)
  assert.match(markup, /class="message message-user is-sticky-anchor"/)
})

test('MessageBubble renders an external icon-only fork action for user prompts', () => {
  const markup = renderToStaticMarkup(
    <MessageBubble
      language="en"
      message={{
        id: 'user-fork-1',
        role: 'user',
        content: 'Branch from this prompt.',
        createdAt: '2026-04-11T10:05:00.000Z',
      }}
      workspacePath="D:\\Git\\chill-vibe"
      answeredOption={null}
      onSelectAskUserOption={() => undefined}
      onForkFromHere={() => undefined}
    />,
  )

  assert.match(markup, /class="message-entry message-entry-user"/)
  assert.match(markup, /class="message-actions message-actions-outside"/)
  assert.match(markup, /class="message-fork-btn"/)
  assert.match(markup, /title="Fork from here"/)
  assert.doesNotMatch(markup, /message-fork-label/)
  assert.match(markup, /<\/article><div class="message-actions message-actions-outside">/)
})

test('MessageBubble preserves literal Windows path separators in user prompts', () => {
  const pathPrompt = 'C:\\Example\\gpt-image-studio\\ref_images\\_by_preset_name\\'
  const markup = renderToStaticMarkup(
    <MessageBubble
      language="zh-CN"
      message={{
        id: 'user-path-1',
        role: 'user',
        content: pathPrompt,
        createdAt: '2026-04-11T10:06:00.000Z',
      }}
      workspacePath="D:/workspace"
      answeredOption={null}
      onSelectAskUserOption={() => undefined}
    />,
  )

  assert.ok(markup.includes(pathPrompt))
  assert.doesNotMatch(markup, /ref_images_by_preset_name/)
  assert.doesNotMatch(markup, /<br\/>/)
})

test('MessageBubble surfaces the actual requested assistant model from metadata', () => {
  const markup = renderToStaticMarkup(
    <MessageBubble
      language="zh-CN"
      message={{
        id: 'assistant-model-1',
        role: 'assistant',
        content: '我是 Claude Opus 4.7。',
        createdAt: '2026-05-29T10:00:00.000Z',
        meta: {
          provider: 'claude',
          model: 'claude-opus-4-8',
        },
      }}
      workspacePath="D:/workspace"
      answeredOption={null}
      onSelectAskUserOption={() => undefined}
    />,
  )

  assert.match(markup, /实际模型：claude-opus-4-8/)
})

test('MessageBubble keeps very long live assistant output on the cheap plain-text path until completion', () => {
  const longStreamingContent = `live **markdown** ${'streaming output '.repeat(2_000)}`
  const baseProps = {
    language: 'en' as const,
    message: {
      id: 'assistant-long-stream-1',
      role: 'assistant' as const,
      content: longStreamingContent,
      createdAt: '2026-07-23T10:00:00.000Z',
    },
    workspacePath: 'D:\\Git\\chill-vibe',
    answeredOption: null,
    onSelectAskUserOption: () => undefined,
  }

  const streamingMarkup = renderToStaticMarkup(
    <MessageBubble {...baseProps} isStreamingTail />,
  )
  const withReply = renderToStaticMarkup(
    <MessageBubble {...baseProps} isStreamingTail message={{
      ...baseProps.message, content: longStreamingContent + '\n<chill-vibe-reply>Follow up</chill-vibe-reply>',
    }} />,
  )
  assert.doesNotMatch(withReply, /chill-vibe-reply|Follow up/)
  const completedMarkup = renderToStaticMarkup(<MessageBubble {...baseProps} />)
  const shortStreamingMarkup = renderToStaticMarkup(
    <MessageBubble
      {...baseProps}
      message={{ ...baseProps.message, content: 'live **markdown**' }}
      isStreamingTail
    />,
  )

  assert.match(streamingMarkup, /class="message-streaming-plain"/)
  assert.match(streamingMarkup, /live \*\*markdown\*\*/)
  assert.doesNotMatch(streamingMarkup, /<strong>markdown<\/strong>/)
  assert.doesNotMatch(completedMarkup, /message-streaming-plain/)
  assert.match(completedMarkup, /<strong>markdown<\/strong>/)
  assert.doesNotMatch(shortStreamingMarkup, /message-streaming-plain/)
  assert.match(shortStreamingMarkup, /<strong>markdown<\/strong>/)
})

test('MessageBubble hides fork actions on structured assistant messages', () => {
  const markup = renderToStaticMarkup(
    <MessageBubble
      language="en"
      message={{
        id: 'assistant-todo-1',
        role: 'assistant',
        content: '',
        createdAt: '2026-04-11T10:05:00.000Z',
        meta: {
          kind: 'todo',
          provider: 'codex',
          structuredData: JSON.stringify({
            itemId: 'todo-1',
            status: 'completed',
            items: [
              {
                id: 'task-1',
                content: 'Carry forward the full fork transcript',
                status: 'completed',
              },
            ],
          }),
        },
      }}
      workspacePath="D:\\Git\\chill-vibe"
      answeredOption={null}
      onSelectAskUserOption={() => undefined}
      onForkFromHere={() => undefined}
    />,
  )

  assert.doesNotMatch(markup, /message-fork-btn/)
})

test('MessageBubble renders safe raw HTML color tables as visible swatches', () => {
  const markup = renderToStaticMarkup(
    <MessageBubble
      language="zh-CN"
      message={{
        id: 'assistant-color-table-1',
        role: 'assistant',
        content: [
          '下面是角色提炼出的颜色色卡：',
          '',
          '<table>',
          '<tr><td style="background:#9B4A87;width:80px;height:32px;"> </td><td><b>#9B4A87</b></td><td>葡萄紫</td></tr>',
          '<tr><td style="background:#7FA64E;width:80px;height:32px;"> </td><td><b>#7FA64E</b></td><td>草木绿</td></tr>',
          '</table>',
        ].join('\n'),
        createdAt: '2026-04-11T10:08:00.000Z',
      }}
      workspacePath="D:\\Git\\chill-vibe"
      answeredOption={null}
      onSelectAskUserOption={() => undefined}
    />,
  )

  assert.match(markup, /<table>/)
  assert.match(markup, /style="background-color:#9B4A87;width:80px;height:32px"/)
  assert.match(markup, /<strong>#9B4A87<\/strong>/)
  assert.match(markup, /葡萄紫/)
  assert.doesNotMatch(markup, /&lt;table&gt;/)
})

test('MessageBubble sanitizes unsupported raw HTML inside parsed tables', () => {
  const markup = renderToStaticMarkup(
    <MessageBubble
      language="en"
      message={{
        id: 'assistant-safe-table-1',
        role: 'assistant',
        content: [
          '<table>',
          '<tr><td style="background:url(javascript:alert(1));width:80px" onclick="alert(1)"><script>alert(1)</script><img src=x onerror=alert(1)>Safe</td></tr>',
          '</table>',
        ].join('\n'),
        createdAt: '2026-04-11T10:09:00.000Z',
      }}
      workspacePath="D:\\Git\\chill-vibe"
      answeredOption={null}
      onSelectAskUserOption={() => undefined}
    />,
  )

  assert.match(markup, /<table>/)
  assert.match(markup, />Safe</)
  assert.match(markup, /style="width:80px"/)
  assert.doesNotMatch(markup, /script|onclick|onerror|javascript|<img/i)
})

test('MessageBubble memo comparator ignores callback churn for unchanged message payloads', () => {
  const sharedMessage = {
    id: 'user-memo-1',
    role: 'user' as const,
    content: 'Stable message payload',
    createdAt: '2026-04-11T10:10:00.000Z',
  }

  const previousProps = {
    language: 'en' as const,
    message: sharedMessage,
    workspacePath: 'D:\\Git\\chill-vibe',
    answeredOption: null,
    onSelectAskUserOption: () => undefined,
    onForkFromHere: () => undefined,
    entryRef: () => undefined,
    isStickyToTop: false,
  }

  const nextProps = {
    ...previousProps,
    onSelectAskUserOption: () => undefined,
    onForkFromHere: () => undefined,
    entryRef: () => undefined,
  }

  assert.equal(areMessageBubblePropsEqual(previousProps, nextProps), true)
  assert.equal(
    areMessageBubblePropsEqual(previousProps, {
      ...nextProps,
      onOpenFile: () => undefined,
    }),
    false,
  )
  assert.equal(
    areMessageBubblePropsEqual(previousProps, {
      ...nextProps,
      message: {
        ...sharedMessage,
        content: 'Updated payload',
      },
    }),
    false,
  )
  assert.equal(
    areMessageBubblePropsEqual(previousProps, {
      ...nextProps,
      isStickyToTop: true,
    }),
    false,
  )
  assert.equal(
    areMessageBubblePropsEqual(previousProps, {
      ...nextProps,
      isStreamingTail: true,
    }),
    false,
  )
})

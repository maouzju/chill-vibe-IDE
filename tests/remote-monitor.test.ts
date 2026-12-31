import assert from 'node:assert/strict'
import { once } from 'node:events'
import net from 'node:net'
import test from 'node:test'

import {
  buildRemoteMonitorCardHistory,
  buildRemoteMonitorSnapshot,
  createRemoteMonitorManager,
  pickLanIPv4,
  type RemoteMonitorSnapshot,
} from '../server/remote-monitor.ts'
import type { ChatStreamTapEvent } from '../server/chat-stream-tap.ts'
import type { RemoteMonitorCommand } from '../shared/schema.ts'

const sampleSnapshot: RemoteMonitorSnapshot = {
  generatedAt: 1,
  columns: [
    {
      id: 'col-1',
      title: '工作区 A',
      cards: [
        {
          id: 'card-1',
          title: '修复登录',
          provider: 'claude',
          model: 'claude-fable-5',
          status: 'streaming',
          streamId: 's-1',
          lastMessagePreview: '正在修…',
        },
      ],
    },
  ],
}

type Harness = {
  manager: ReturnType<typeof createRemoteMonitorManager>
  emitTap: (event: ChatStreamTapEvent) => void
  tapCount: () => number
  dispatchedCommands: RemoteMonitorCommand[]
}

const createHarness = (options?: {
  activeStreams?: Array<{
    streamId: string
    cardId?: string
    origin?: 'auto-compact'
    backlog: Array<{ event: string; data: unknown }>
  }>
  dispatchResult?: boolean
  dispatch?: (command: RemoteMonitorCommand) => boolean | Promise<boolean>
  cardHistory?: Record<string, ReturnType<typeof buildRemoteMonitorCardHistory>>
  onListActiveStreams?: () => void
}): Harness => {
  const listeners = new Set<(event: ChatStreamTapEvent) => void>()
  const dispatchedCommands: RemoteMonitorCommand[] = []

  const manager = createRemoteMonitorManager({
    loadSnapshot: async () => sampleSnapshot,
    loadCardHistory: async (cardId) => options?.cardHistory?.[cardId] ?? null,
    tapStreams: (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    listActiveStreams: () => {
      options?.onListActiveStreams?.()
      return (options?.activeStreams ?? []).map((stream) => ({
        streamId: stream.streamId,
        cardId: stream.cardId,
        ...(stream.origin ? { origin: stream.origin } : {}),
        backlog: stream.backlog as ChatStreamTapEvent['envelope'][],
      }))
    },
    dispatchCommand: (command) => {
      dispatchedCommands.push(command)
      if (options?.dispatch) {
        return options.dispatch(command)
      }
      return options?.dispatchResult ?? true
    },
  })

  return {
    manager,
    emitTap: (event) => {
      for (const listener of listeners) {
        listener(event)
      }
    },
    tapCount: () => listeners.size,
    dispatchedCommands,
  }
}

const startOnLoopback = (harness: Harness) =>
  harness.manager.start({ host: '127.0.0.1', port: 0 })

const readSseEvents = async (
  response: Response,
  expectedCount: number,
  timeoutMs = 5000,
): Promise<Array<{ streamId: string; cardId?: string; origin?: string; event: string; data: unknown }>> => {
  assert.ok(response.body, 'SSE response should expose a body stream')
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  const events: Array<{ streamId: string; cardId?: string; origin?: string; event: string; data: unknown }> = []
  let buffer = ''
  const deadline = Date.now() + timeoutMs

  while (events.length < expectedCount) {
    if (Date.now() > deadline) {
      throw new Error(`Timed out waiting for ${expectedCount} SSE events, got ${events.length}`)
    }

    const { done, value } = await reader.read()
    if (done) {
      break
    }

    buffer += decoder.decode(value, { stream: true })

    let separatorIndex = buffer.indexOf('\n\n')
    while (separatorIndex >= 0) {
      const frame = buffer.slice(0, separatorIndex)
      buffer = buffer.slice(separatorIndex + 2)

      const dataLines = frame
        .split('\n')
        .filter((line) => line.startsWith('data: '))
        .map((line) => line.slice('data: '.length))

      if (dataLines.length > 0 && frame.includes('event: stream')) {
        events.push(JSON.parse(dataLines.join('\n')))
      }

      separatorIndex = buffer.indexOf('\n\n')
    }
  }

  void reader.cancel().catch(() => undefined)
  return events
}

test('remote monitor rejects missing or wrong tokens and non-GET methods', async () => {
  const harness = createHarness()
  const info = await startOnLoopback(harness)

  try {
    const noToken = await fetch(`http://127.0.0.1:${info.port}/api/snapshot`)
    assert.equal(noToken.status, 401)

    const wrongToken = await fetch(`http://127.0.0.1:${info.port}/api/snapshot?token=nope`)
    assert.equal(wrongToken.status, 401)

    const post = await fetch(`http://127.0.0.1:${info.port}/api/snapshot?token=${info.token}`, {
      method: 'POST',
    })
    assert.equal(post.status, 405)
  } finally {
    await harness.manager.stop()
  }
})

test('remote monitor serves the read-only snapshot with a valid token', async () => {
  const harness = createHarness()
  const info = await startOnLoopback(harness)

  try {
    const response = await fetch(`http://127.0.0.1:${info.port}/api/snapshot?token=${info.token}`)
    assert.equal(response.status, 200)
    const payload = (await response.json()) as RemoteMonitorSnapshot
    assert.deepEqual(payload, sampleSnapshot)
  } finally {
    await harness.manager.stop()
  }
})

test('remote monitor serves the mobile page shell with a valid token', async () => {
  const harness = createHarness()
  const info = await startOnLoopback(harness)

  try {
    const response = await fetch(`http://127.0.0.1:${info.port}/?token=${info.token}`)
    assert.equal(response.status, 200)
    assert.match(response.headers.get('content-type') ?? '', /text\/html/)
    const html = await response.text()
    assert.match(html, /Chill Vibe/)
    assert.match(html, /api\/events/)
    // 2026-12-02 起和电脑端一样是 tab + 分栏：页面是一屏高的应用外壳，每个分栏的对话区自己滚。
    assert.match(html, /html, body \{ height: 100%; \}/, 'the page is a fixed app shell like the desktop UI')
    assert.match(html, /\.pane-body \{[^}]*overflow-y: auto/, 'each pane scrolls its own transcript')
    assert.match(html, /tab-close/, 'every tab carries a close button')
    assert.match(html, /split-handle/, 'panes can be split and resized')
    assert.match(
      html,
      /option\.dataset\.provider/,
      'the model picker must dispatch the provider carried by the selected mixed-provider option',
    )
  } finally {
    await harness.manager.stop()
  }
})

test('remote monitor page renders every activity kind with real content, not a bare kind label', async () => {
  // 截图实锤：tool 活动全部掉进 '⚙️ kind' 兜底，满屏只有 "tool" 三个字母。
  // 页面是内联脚本，直接断言各 kind 的渲染分支引用了对应数据字段。
  const harness = createHarness()
  const info = await startOnLoopback(harness)

  try {
    const response = await fetch(`http://127.0.0.1:${info.port}/?token=${info.token}`)
    const html = await response.text()

    // tool：必须展示服务端算好的 summary（含工具语义），并可展开 toolInput。
    assert.match(html, /act\.toolName/, 'tool activity must render toolName')
    assert.match(html, /act\.summary/, 'tool activity must render its summary')
    assert.match(html, /act\.toolInput/, 'tool activity must expose toolInput details')
    // todo：渲染任务清单条目而不是光板。
    assert.match(html, /act\.items/, 'todo activity must render its checklist items')
    // agents：渲染子代理状态。
    assert.match(html, /act\.agents/, 'agents activity must render sub-agent entries')
    assert.match(html, /agentEntry\.path/, 'agent status must prefer the canonical agent path')
    assert.match(html, /agentEntry\.activity/, 'agent status must render bounded recent activity')
    assert.match(html, /没有正在运行的子智能体/, 'agent status must render the empty running state')
    // ask-user：把问题展示出来，手机端才知道电脑在等什么输入。
    assert.match(html, /act\.question/, 'ask-user activity must render the question')
    // reasoning：schema 字段是 text，读 content/summary 会永远空白。
    assert.match(html, /act\.text/, 'reasoning activity must read the schema text field')
    // 工具活动默认折叠成组（对齐 PC 端）：摘要头 + 展开看明细。
    assert.match(html, /tool-group/, 'consecutive tool activities must collapse into a group')
    assert.match(html, /条命令/, 'group summary must count commands like the desktop UI')
    assert.match(html, /使用了 /, 'group summary must count tool calls like the desktop UI')
    // 转录格式对齐电脑端：助手正文走 Markdown、组头不带条数徽章、思考块收成一行摘要。
    assert.match(html, /monitorRenderer\.render\(entry\.node, text, address/, 'assistant text must render markdown like the desktop UI')
    assert.doesNotMatch(html, /tool-group-count/, 'group header must not show the desktop-hidden count badge')
    assert.match(html, /reasoningPreview\(/, 'reasoning must collapse to a one-line preview')
    // 阅读历史时新输出不得强制拉回底部：nearBottom 判定必须发生在清空
    // DOM 之前（清空瞬间 scrollY 被 clamp 会让判定恒真），且要有回到底部按钮。
    assert.match(html, /jump-bottom/, 'detail view needs a jump-to-bottom button')
    const renderBodyAt = html.indexOf('function renderBody(view)')
    assert.ok(renderBodyAt > 0)
    assert.ok(
      html.indexOf('var nearBottom = isNearBottom(view)', renderBodyAt) <
        html.indexOf("view.body.textContent = ''", renderBodyAt),
      'nearBottom must be captured before the DOM rebuild clears the body',
    )
    // 手机端/电脑端发出的需求要实时出现在详情页消息流：页面必须消费
    // user_message 流事件，并与落库历史里的同文 user 消息去重（退出重进
    // 详情页后 history 已含这条消息，不能双份）。
    assert.match(html, /user_message/, 'page must consume the user_message stream event')
    // 去重的行为本身在 tests/remote-monitor-page.test.ts 里真跑页面脚本来守。
    assert.match(html, /tailUsers/, 'user prompts must dedupe against persisted history entries')
  } finally {
    await harness.manager.stop()
  }
})

test('monitor history carries only a valid replay gap, not arbitrary message metadata', () => {
  const history = buildRemoteMonitorCardHistory(['80', '-2', 'NaN'].map((gap, i) => ({
    id: String(i), role: 'assistant', createdAt: new Date().toISOString(), content: '尾段',
    meta: { streamGap: gap, privateNote: 'not for the monitor' },
  })))
  assert.deepEqual(history.map(item => Reflect.get(item, 'streamGap')), [80, undefined, undefined])
  assert.ok(!JSON.stringify(history).includes('privateNote'))
})

test('buildRemoteMonitorCardHistory maps persisted messages into renderable history entries', () => {
  const bigOutput = 'x'.repeat(9_000)
  const history = buildRemoteMonitorCardHistory([
    { id: 'm-1', role: 'user', content: '修一下登录', createdAt: '2026-07-10T10:00:00.000Z' },
    {
      id: 'm-2',
      role: 'assistant',
      content: '',
      createdAt: '2026-07-10T10:00:05.000Z',
      meta: {
        kind: 'tool',
        itemId: 'it-1',
        structuredData: JSON.stringify({
          itemId: 'it-1', kind: 'tool', status: 'completed', toolName: 'Read', summary: '读取 login.ts',
        }),
      },
    },
    {
      id: 'm-3',
      role: 'assistant',
      content: '',
      createdAt: '2026-07-10T10:00:06.000Z',
      meta: {
        kind: 'command',
        itemId: 'it-2',
        structuredData: JSON.stringify({
          itemId: 'it-2', kind: 'command', status: 'completed', command: 'pnpm test', output: bigOutput, exitCode: 0,
        }),
      },
    },
    { id: 'm-4', role: 'assistant', content: '修好了。', createdAt: '2026-07-10T10:01:00.000Z' },
    // 空文本且无活动的消息是渲染噪音，不出门。
    { id: 'm-5', role: 'assistant', content: '', createdAt: '2026-07-10T10:01:01.000Z' },
  ])

  assert.equal(history.length, 4)
  assert.deepEqual(
    history.map((entry) => entry.role),
    ['user', 'assistant', 'assistant', 'assistant'],
  )
  assert.equal(history[0]?.content, '修一下登录')
  const toolEntry = history[1]
  assert.ok(toolEntry?.activity)
  assert.equal((toolEntry.activity as { summary?: string }).summary, '读取 login.ts')
  assert.equal(toolEntry.itemId, 'it-1')
  // 巨型命令输出必须被 transfer 压缩截断，绝不全量出门（pitfall 183）。
  const commandEntry = history[2]
  const commandOutput = (commandEntry?.activity as { output?: string })?.output ?? ''
  assert.ok(commandOutput.length < 2_000, `command output should be compacted, got ${commandOutput.length}`)
  assert.equal(history[3]?.content, '修好了。')
})

// 电脑端把自动压缩的 /compact 存成隐藏消息（meta.compactHidden）、只显示一行 system 日志；
// 手机历史要同口径：隐藏的不出门，日志和用户自己敲的 /compact 照常出门。
test('buildRemoteMonitorCardHistory drops the hidden auto-compact prompt the desktop never shows', () => {
  const history = buildRemoteMonitorCardHistory([
    { id: 'm-1', role: 'user', content: '修一下登录', createdAt: '2026-11-12T10:00:00.000Z' },
    { id: 'm-2', role: 'assistant', content: '修好了。', createdAt: '2026-11-12T10:00:05.000Z' },
    {
      id: 'm-3',
      role: 'user',
      content: '/compact',
      createdAt: '2026-11-12T10:10:00.000Z',
      meta: {
        compactBoundary: 'true',
        compactTrigger: 'auto',
        compactHidden: 'true',
        compactRunStreamId: 's-compact',
      },
    },
    {
      id: 'm-4',
      role: 'system',
      content: '上下文已用 85%，先自动压缩一下再发',
      createdAt: '2026-11-12T10:10:00.000Z',
      meta: { kind: 'log', provider: 'claude' },
    },
    { id: 'm-5', role: 'user', content: '/compact', createdAt: '2026-11-12T10:20:00.000Z' },
    { id: 'm-6', role: 'assistant', content: '压缩完了。', createdAt: '2026-11-12T10:20:05.000Z' },
  ])

  assert.deepEqual(
    history.map((entry) => entry.id),
    ['m-1', 'm-2', 'm-4', 'm-5', 'm-6'],
  )
})

test('remote monitor serves compacted card history with a valid token', async () => {
  const harness = createHarness({
    cardHistory: {
      'card-1': [
        { id: 'm-1', role: 'user', content: '开始', itemId: undefined, kind: undefined, activity: undefined },
      ],
    },
  })
  const info = await startOnLoopback(harness)
  const base = `http://127.0.0.1:${info.port}`

  try {
    const noToken = await fetch(`${base}/api/history?cardId=card-1`)
    assert.equal(noToken.status, 401)

    const ok = await fetch(`${base}/api/history?cardId=card-1&token=${info.token}`)
    assert.equal(ok.status, 200)
    const payload = (await ok.json()) as { messages: Array<{ role: string; content: string }> }
    assert.equal(payload.messages.length, 1)
    assert.equal(payload.messages[0]?.content, '开始')

    const missing = await fetch(`${base}/api/history?cardId=nope&token=${info.token}`)
    assert.equal(missing.status, 404)

    const noCard = await fetch(`${base}/api/history?token=${info.token}`)
    assert.equal(noCard.status, 400)
  } finally {
    await harness.manager.stop()
  }
})

test('remote monitor page loads card history into the detail view', async () => {
  const harness = createHarness()
  const info = await startOnLoopback(harness)

  try {
    const response = await fetch(`http://127.0.0.1:${info.port}/?token=${info.token}`)
    const html = await response.text()
    // 详情页必须请求历史端点，并按 itemId/文本内容对实时流去重。
    assert.match(html, /\/api\/history/, 'detail view must fetch the card history endpoint')
    assert.match(html, /historyByCard|cardHistory/, 'page must keep per-card history state')
  } finally {
    await harness.manager.stop()
  }
})

test('remote monitor SSE replays active stream backlog before forwarding live tap events', async () => {
  const harness = createHarness({
    activeStreams: [
      {
        streamId: 's-1',
        cardId: 'card-1',
        backlog: [
          { event: 'delta', data: { content: 'earlier ' } },
          { event: 'delta', data: { content: 'text' } },
        ],
      },
    ],
  })
  const info = await startOnLoopback(harness)

  try {
    const response = await fetch(`http://127.0.0.1:${info.port}/api/events?token=${info.token}`)
    assert.equal(response.status, 200)
    assert.match(response.headers.get('content-type') ?? '', /text\/event-stream/)

    // Live events raced against connection setup are the SSE writer's problem,
    // not the test's: emit only after the server has registered the client.
    const waitForClient = async () => {
      const deadline = Date.now() + 5000
      while (harness.manager.getStatus().clientCount < 1) {
        if (Date.now() > deadline) {
          throw new Error('SSE client never registered')
        }
        await new Promise((resolve) => setTimeout(resolve, 10))
      }
    }

    const eventsPromise = readSseEvents(response, 4)
    await waitForClient()
    harness.emitTap({
      streamId: 's-1',
      cardId: 'card-1',
      envelope: { event: 'delta', data: { content: ' live' } },
    })
    harness.emitTap({
      streamId: 's-1',
      cardId: 'card-1',
      envelope: { event: 'done', data: {} },
    })

    const events = await eventsPromise
    assert.deepEqual(
      events.map((entry) => ({ streamId: entry.streamId, event: entry.event })),
      [
        { streamId: 's-1', event: 'delta' },
        { streamId: 's-1', event: 'delta' },
        { streamId: 's-1', event: 'delta' },
        { streamId: 's-1', event: 'done' },
      ],
    )
    assert.deepEqual(events[0]?.data, { content: 'earlier ' })
    assert.deepEqual(events[2]?.data, { content: ' live' })
  } finally {
    await harness.manager.stop()
  }
})

// 上下文快满时 App 替用户发的 /compact（docs/specs/context-usage-auto-compact）照常镜像给手机
// （不镜像的话压缩期间那张卡在手机上像是闲着），但每条推送都要带来源，手机页才能不为它
// 响铃、不弹「跑完了」。迟到的手机（重放 backlog）和在线的手机（实时 tap）都得拿到。
test('remote monitor SSE tags auto-compact streams with their origin on replay and live', async () => {
  const harness = createHarness({
    activeStreams: [
      {
        streamId: 's-compact',
        cardId: 'card-1',
        origin: 'auto-compact',
        backlog: [{ event: 'delta', data: { content: '压缩中' } }],
      },
      {
        streamId: 's-user',
        cardId: 'card-2',
        backlog: [{ event: 'delta', data: { content: '好的' } }],
      },
    ],
  })
  const info = await startOnLoopback(harness)

  try {
    const response = await fetch(`http://127.0.0.1:${info.port}/api/events?token=${info.token}`)
    assert.equal(response.status, 200)

    const eventsPromise = readSseEvents(response, 4)
    const deadline = Date.now() + 5000
    while (harness.manager.getStatus().clientCount < 1) {
      if (Date.now() > deadline) {
        throw new Error('SSE client never registered')
      }
      await new Promise((resolve) => setTimeout(resolve, 10))
    }
    harness.emitTap({
      streamId: 's-compact',
      cardId: 'card-1',
      origin: 'auto-compact',
      envelope: { event: 'done', data: {} },
    })
    harness.emitTap({
      streamId: 's-user',
      cardId: 'card-2',
      envelope: { event: 'done', data: {} },
    })

    const events = await eventsPromise
    assert.deepEqual(
      events.map((entry) => ({ streamId: entry.streamId, event: entry.event, origin: entry.origin })),
      [
        { streamId: 's-compact', event: 'delta', origin: 'auto-compact' },
        { streamId: 's-user', event: 'delta', origin: undefined },
        { streamId: 's-compact', event: 'done', origin: 'auto-compact' },
        { streamId: 's-user', event: 'done', origin: undefined },
      ],
    )
    assert.ok(
      events.filter((entry) => entry.streamId === 's-user').every((entry) => !('origin' in entry)),
      '普通回合的推送不该多出 origin 键',
    )
  } finally {
    await harness.manager.stop()
  }
})

const waitForClientCount = async (harness: Harness, expected: number, timeoutMs = 5000) => {
  const deadline = Date.now() + timeoutMs
  while (harness.manager.getStatus().clientCount !== expected) {
    if (Date.now() > deadline) {
      throw new Error(`SSE client count never reached ${expected}`)
    }
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
}

test('remote monitor drops an SSE client that stopped reading instead of buffering events without bound', async () => {
  const harness = createHarness()
  const info = await startOnLoopback(harness)
  // 模拟手机锁屏 / 浏览器切后台：连接还在，但对端不再读。
  const socket = net.connect(info.port, '127.0.0.1')
  socket.pause()
  socket.on('error', () => undefined)

  try {
    await once(socket, 'connect')
    socket.write(`GET /api/events?token=${info.token} HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n`)
    await waitForClientCount(harness, 1)

    const chunk = 'x'.repeat(256 * 1024)
    const maxEmittedBytes = 96 * 1024 * 1024
    let emittedBytes = 0
    while (harness.manager.getStatus().clientCount > 0 && emittedBytes < maxEmittedBytes) {
      harness.emitTap({
        streamId: 's-1',
        cardId: 'card-1',
        envelope: { event: 'delta', data: { content: chunk } },
      })
      emittedBytes += chunk.length
      // 让出事件循环，socket 才有机会把能写的写进内核缓冲。
      await new Promise((resolve) => setImmediate(resolve))
    }

    assert.equal(
      harness.manager.getStatus().clientCount,
      0,
      `a client that never reads was still attached after ${emittedBytes} bytes were queued for it`,
    )

    // 断开的是连接本身，不是只把它从名单里划掉：对端恢复读取后必须看到连接已关。
    const closed = once(socket, 'close')
    socket.resume()
    await closed
  } finally {
    socket.destroy()
    await harness.manager.stop()
  }
})

test('remote monitor keeps a reading SSE client through a backlog replay far larger than the slow-client cap', async () => {
  const bigChunk = 'y'.repeat(1024 * 1024)
  const backlogEvents = 24
  const harness: Harness = createHarness({
    // 重放是同步一口气写完的（24MB，远超上限），紧跟着就来一条实时事件：这个客户端一点都不慢，不能被踢。
    // 注意：Windows 上内核会把这一大口整个收下，待发字节当场归零，所以去掉重放豁免这条测试在
    // Windows 上照样过；它在「内核只收一部分」的平台（Linux / macOS）上才是红的。
    onListActiveStreams: () => {
      process.nextTick(() => {
        harness.emitTap({
          streamId: 's-1',
          cardId: 'card-1',
          envelope: { event: 'done', data: {} },
        })
      })
    },
    activeStreams: [
      {
        streamId: 's-1',
        cardId: 'card-1',
        backlog: Array.from({ length: backlogEvents }, () => ({ event: 'delta', data: { content: bigChunk } })),
      },
    ],
  })
  const info = await startOnLoopback(harness)

  try {
    const response = await fetch(`http://127.0.0.1:${info.port}/api/events?token=${info.token}`)
    const events = await readSseEvents(response, backlogEvents + 1, 20_000)
    assert.equal(events.length, backlogEvents + 1)
    assert.equal(events.at(-1)?.event, 'done')
    assert.equal(harness.manager.getStatus().clientCount, 1)
  } finally {
    await harness.manager.stop()
  }
})

test('remote monitor stop closes the server and releases the stream tap', async () => {
  const harness = createHarness()
  const info = await startOnLoopback(harness)
  assert.equal(harness.tapCount(), 1)

  await harness.manager.stop()

  assert.equal(harness.tapCount(), 0)
  assert.equal(harness.manager.getStatus().running, false)
  await assert.rejects(fetch(`http://127.0.0.1:${info.port}/api/snapshot?token=${info.token}`))
})

test('buildRemoteMonitorSnapshot maps cards to a lightweight preview without full transcripts', () => {
  const snapshot = buildRemoteMonitorSnapshot({
    columns: [
      {
        id: 'col-1',
        title: '工作区',
        cards: {
          'card-1': {
            id: 'card-1',
            title: '长任务',
            provider: 'claude',
            model: 'claude-fable-5',
            status: 'streaming',
            streamId: 's-9',
            messages: [
              { role: 'user', content: '开始干活' },
              { role: 'assistant', content: `好的，${'字'.repeat(500)}` },
              { role: 'system', content: '内部噪音不应成为预览' },
            ],
          },
        },
      },
    ],
  })

  assert.equal(snapshot.columns.length, 1)
  const card = snapshot.columns[0]?.cards[0]
  assert.ok(card)
  assert.equal(card.id, 'card-1')
  assert.equal(card.streamId, 's-9')
  assert.ok(card.lastMessagePreview?.startsWith('好的，'))
  assert.ok((card.lastMessagePreview?.length ?? 0) <= 200)
  assert.ok(!('messages' in card), 'snapshot cards must not carry full transcripts')
  assert.ok(snapshot.generatedAt > 0)
})

test('buildRemoteMonitorSnapshot never previews the hidden auto-compact prompt', () => {
  const snapshot = buildRemoteMonitorSnapshot({
    columns: [
      {
        id: 'col-1',
        title: '工作区',
        cards: {
          'card-1': {
            id: 'card-1',
            title: '长任务',
            provider: 'claude',
            model: 'claude-fable-5',
            status: 'streaming',
            streamId: 's-compact',
            messages: [
              { role: 'user', content: '修一下登录' },
              { role: 'assistant', content: '修好了。' },
              {
                role: 'user',
                content: '/compact',
                meta: { compactBoundary: 'true', compactTrigger: 'auto', compactHidden: 'true' },
              },
              { role: 'system', content: '上下文已用 85%，先自动压缩一下再发' },
            ],
          },
        },
      },
    ],
  })

  assert.equal(snapshot.columns[0]?.cards[0]?.lastMessagePreview, '修好了。')
})

test('buildRemoteMonitorSnapshot titles columns by workspace folder name like the desktop header', () => {
  // 电脑端列头显示的是 workspacePath 最后一段目录名（WorkspaceColumn 的
  // workspaceLabel），不是创建时默认的 column.title（"工作区 4"）。
  const snapshot = buildRemoteMonitorSnapshot({
    columns: [
      {
        id: 'col-1',
        title: '工作区 4',
        workspacePath: 'D:\\Git\\chill-vibe',
        cards: {},
      },
      {
        id: 'col-2',
        title: '工作区 5',
        workspacePath: '/home/demo/projects/my-app/',
        cards: {},
      },
      {
        id: 'col-3',
        title: '工作区 6',
        workspacePath: '',
        cards: {},
      },
    ],
  })

  assert.equal(snapshot.columns[0]?.title, 'chill-vibe')
  assert.equal(snapshot.columns[1]?.title, 'my-app')
  // 没设路径时回退到 column.title，至少不是空白。
  assert.equal(snapshot.columns[2]?.title, '工作区 6')
})

test('pickLanIPv4 prefers real private LAN addresses over VPN/benchmark ranges', () => {
  // Clash/代理 TUN 网卡常占用 198.18.0.0/15 保留段，真机扫码连不上它。
  const withVpnFirst = {
    'Clash Tunnel': [{ family: 'IPv4' as const, internal: false, address: '198.18.0.1' }],
    WLAN: [{ family: 'IPv4' as const, internal: false, address: '192.168.31.25' }],
  }
  assert.equal(pickLanIPv4(withVpnFirst), '192.168.31.25')

  const linkLocalOnlyPlusTen = {
    Ethernet: [{ family: 'IPv4' as const, internal: false, address: '169.254.10.9' }],
    Corp: [{ family: 'IPv4' as const, internal: false, address: '10.4.2.8' }],
  }
  assert.equal(pickLanIPv4(linkLocalOnlyPlusTen), '10.4.2.8')

  const vpnOnly = {
    'Clash Tunnel': [{ family: 'IPv4' as const, internal: false, address: '198.18.0.1' }],
  }
  // 没有更好的选择时仍然返回它（好过直接退回 127.0.0.1）。
  assert.equal(pickLanIPv4(vpnOnly), '198.18.0.1')

  assert.equal(pickLanIPv4({}), null)
})

test('remote monitor actions endpoint validates, dispatches, and stays token-guarded', async () => {
  const harness = createHarness()
  const info = await startOnLoopback(harness)
  const base = `http://127.0.0.1:${info.port}`

  try {
    const noToken = await fetch(`${base}/api/actions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ type: 'stop-stream', cardId: 'card-1' }),
    })
    assert.equal(noToken.status, 401)

    const valid = await fetch(`${base}/api/actions?token=${info.token}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ type: 'send-message', cardId: 'card-1', prompt: '继续' }),
    })
    assert.equal(valid.status, 202)
    assert.deepEqual(harness.dispatchedCommands, [
      { type: 'send-message', cardId: 'card-1', prompt: '继续' },
    ])

    const invalid = await fetch(`${base}/api/actions?token=${info.token}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ type: 'send-message', cardId: 'card-1', prompt: '' }),
    })
    assert.equal(invalid.status, 400)

    const notJson = await fetch(`${base}/api/actions?token=${info.token}`, {
      method: 'POST',
      body: 'not json',
    })
    assert.equal(notJson.status, 400)

    const wrongMethod = await fetch(`${base}/api/actions?token=${info.token}`)
    assert.equal(wrongMethod.status, 405)

    // Non-action routes stay read-only.
    const postElsewhere = await fetch(`${base}/api/snapshot?token=${info.token}`, {
      method: 'POST',
    })
    assert.equal(postElsewhere.status, 405)

    assert.equal(harness.dispatchedCommands.length, 1)
  } finally {
    await harness.manager.stop()
  }
})

// 后端搬进 utilityProcess 后，"有没有窗口收下这条命令" 只有主进程知道，
// 所以 dispatchCommand 必然变成跨进程的异步调用。下面三条钉住 async 语义：
// 送不到仍是 503、送到了仍是 202、dispatcher 抛错必须有明确响应而不是挂死。
test('remote monitor actions endpoint awaits an async dispatcher before answering', async () => {
  const harness = createHarness({
    dispatch: async (command) => {
      await new Promise((resolve) => setTimeout(resolve, 5))
      return command.type !== 'stop-stream'
    },
  })
  const info = await startOnLoopback(harness)
  const base = `http://127.0.0.1:${info.port}/api/actions?token=${info.token}`

  try {
    const delivered = await fetch(base, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ type: 'send-message', cardId: 'card-1', prompt: '继续' }),
      signal: AbortSignal.timeout(5000),
    })
    assert.equal(delivered.status, 202, 'a promise that resolves true must still mean accepted')
    assert.deepEqual(await delivered.json(), { accepted: true })

    const undelivered = await fetch(base, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ type: 'stop-stream', cardId: 'card-1' }),
      signal: AbortSignal.timeout(5000),
    })
    assert.equal(undelivered.status, 503, 'a promise that resolves false must still mean 503')
  } finally {
    await harness.manager.stop()
  }
})

test('remote monitor actions endpoint answers when the dispatcher rejects', async () => {
  const harness = createHarness({
    dispatch: async () => {
      throw new Error('the desktop bridge is gone')
    },
  })
  const info = await startOnLoopback(harness)

  try {
    const response = await fetch(`http://127.0.0.1:${info.port}/api/actions?token=${info.token}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ type: 'stop-stream', cardId: 'card-1' }),
      signal: AbortSignal.timeout(5000),
    })

    assert.equal(response.status, 503, 'a failed dispatch is an undelivered command, not a 202')
    const payload = (await response.json()) as { message?: string; accepted?: boolean }
    assert.notEqual(payload.accepted, true)
    assert.equal(typeof payload.message, 'string')
  } finally {
    await harness.manager.stop()
  }
})

test('remote monitor actions endpoint reports 503 when no renderer can execute', async () => {
  const harness = createHarness({ dispatchResult: false })
  const info = await startOnLoopback(harness)

  try {
    const response = await fetch(`http://127.0.0.1:${info.port}/api/actions?token=${info.token}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ type: 'stop-stream', cardId: 'card-1' }),
    })
    assert.equal(response.status, 503)
  } finally {
    await harness.manager.stop()
  }
})

test('buildRemoteMonitorSnapshot attaches model and reasoning options per card', () => {
  const snapshot = buildRemoteMonitorSnapshot({
    columns: [
      {
        id: 'col-1',
        title: '工作区',
        provider: 'claude',
        cards: {
          'card-1': {
            id: 'card-1',
            title: '长任务',
            provider: 'claude',
            model: 'claude-fable-5',
            status: 'idle',
            reasoningEffort: 'max',
            messages: [],
          },
        },
      },
    ],
  })

  const card = snapshot.columns[0]?.cards[0]
  assert.ok(card)
  assert.equal(card.reasoningEffort, 'max')
  assert.ok((card.modelOptions?.length ?? 0) > 0, 'card should list selectable models')
  // model 允许空串（电脑端选择器的"跟随 provider 默认"选项），label 必须有。
  assert.ok(
    card.modelOptions?.every(
      (option) =>
        (option.provider === 'codex' || option.provider === 'claude' || option.provider === 'gemini') &&
        typeof option.model === 'string' &&
        option.label,
    ),
    'model options need provider + model + label',
  )
  assert.deepEqual(
    new Set(card.modelOptions?.map((option) => option.provider)),
    new Set(['codex', 'claude', 'gemini']),
    'mobile model picker should combine Codex and Claude in one list',
  )
  assert.ok((card.reasoningOptions?.length ?? 0) > 0, 'card should list reasoning tiers')
  // Fable 5 是常思考模型，auto 档必须被模型感知过滤掉（和电脑端选择器一致）。
  assert.ok(card.reasoningOptions?.every((option) => option.value !== 'auto'))
})

test('remote monitor start is idempotent and reports status', async () => {
  const harness = createHarness()
  const first = await startOnLoopback(harness)
  const second = await startOnLoopback(harness)

  try {
    assert.equal(first.port, second.port)
    assert.equal(first.token, second.token)
    assert.equal(harness.tapCount(), 1)
    const status = harness.manager.getStatus()
    assert.equal(status.running, true)
    assert.equal(status.port, first.port)
  } finally {
    await harness.manager.stop()
  }
})

test('remote monitor start still works after a failed startup restore', async () => {
  // 盘上有 ownerToken 时 restore 会去开服务；绑定到本机不存在的地址必然失败。
  // 失败只应影响这一次恢复，用户之后手动「开启监工」必须照常成功，不能永远抛同一个错误。
  const manager = createRemoteMonitorManager({
    loadSnapshot: async () => sampleSnapshot,
    loadCardHistory: async () => null,
    tapStreams: () => () => undefined,
    listActiveStreams: () => [],
    dispatchCommand: () => true,
    persistence: {
      load: async () => ({ version: 1, ownerToken: 'owner-token-restore', port: 0, links: [] }),
      save: async () => undefined,
    },
  })

  await assert.rejects(manager.restore({ host: '192.0.2.1', port: 0 }))

  try {
    const info = await manager.start({ host: '127.0.0.1', port: 0 })
    assert.ok(info.port > 0)
    assert.equal(manager.getStatus().running, true)
  } finally {
    await manager.stop()
  }
})

test('a failed startup restore never overwrites the saved dispatch links on disk', async () => {
  // 症状：盘上有派发链接，启动恢复因端口失败；之后手动开启监工时 persistLinks 用空 links 覆盖磁盘，链接永久丢失。
  const savedLink = {
    id: 'link-saved-1',
    token: 'token-saved-1',
    columnId: 'column-1',
    projectName: 'project',
    access: 'own' as const,
    createdAt: 1,
    cardIds: ['card-1'],
    closedCardIds: [],
    selfClosedCardIds: [],
  }
  const savedRecords: unknown[] = []
  const manager = createRemoteMonitorManager({
    loadSnapshot: async () => sampleSnapshot,
    loadCardHistory: async () => null,
    tapStreams: () => () => undefined,
    listActiveStreams: () => [],
    dispatchCommand: () => true,
    persistence: {
      load: async () => ({ version: 1, ownerToken: 'owner-token-restore', port: 0, links: [savedLink] }),
      save: async (data: unknown) => {
        savedRecords.push(data)
      },
    },
  })

  await assert.rejects(manager.restore({ host: '192.0.2.1', port: 0 }))

  try {
    await manager.start({ host: '127.0.0.1', port: 0 })
  } finally {
    await manager.stop()
  }

  const wipedRecords = savedRecords.filter((data) => (data as { links: unknown[] }).links.length === 0)
  assert.deepEqual(wipedRecords, [])
})

// 症状：2026-12-02 用户——远程网页更新不及时，有时要刷新才看到最新状态。
// 根因：页面只在收到流事件时重拉快照；电脑端新建 / 关会话、改名、换模型、正在跑时插话等
//   只落盘、不起新流，页面一个事件都收不到。这里要求主机落盘后、快照相关内容变了就推 state。
test('remote monitor pushes a state event after a saved host change, and stays quiet when nothing visible changed', async () => {
  const harness = createHarness()
  const info = await startOnLoopback(harness)
  const baseState = {
    columns: [
      {
        id: 'col-1',
        title: '工作区 A',
        cards: {
          'card-1': {
            id: 'card-1',
            title: '修复登录',
            provider: 'claude',
            model: 'claude-fable-5',
            status: 'idle',
            messages: [{ id: 'm1', role: 'user', content: '你好' }],
          },
        },
      },
    ],
  }

  try {
    const controller = new AbortController()
    const response = await fetch(`http://127.0.0.1:${info.port}/api/events?token=${info.token}`, {
      signal: controller.signal,
    })
    const deadline = Date.now() + 5000
    while (harness.manager.getStatus().clientCount < 1) {
      if (Date.now() > deadline) throw new Error('SSE client never registered')
      await new Promise((resolve) => setTimeout(resolve, 10))
    }

    assert.ok(response.body)
    const reader = response.body.getReader()
    const decoder = new TextDecoder()
    let received = ''
    // 超时那一刻还挂着的 read 不能丢：留到下一轮接着等，否则它读到的数据就没了。
    let pendingRead: ReturnType<typeof reader.read> | null = null
    const readFor = async (ms: number) => {
      const until = Date.now() + ms
      while (Date.now() < until) {
        pendingRead ??= reader.read()
        const result = await Promise.race([
          pendingRead,
          new Promise<null>((resolve) => setTimeout(() => resolve(null), until - Date.now())),
        ])
        if (!result) break
        pendingRead = null
        if (result.done) break
        received += decoder.decode(result.value, { stream: true })
      }
    }
    const stateEvents = () => received.split('event: state\n').length - 1

    harness.manager.noteHostStateSaved(baseState)
    await readFor(1500)
    assert.equal(stateEvents(), 1, '第一次拿到主机状态就推一次')

    harness.manager.noteHostStateSaved(structuredClone(baseState))
    await readFor(1200)
    assert.equal(stateEvents(), 1, '内容没变不推')

    const renamed = structuredClone(baseState)
    renamed.columns[0].cards['card-1'].title = '修复登录（电脑端改名）'
    harness.manager.noteHostStateSaved(renamed)
    await readFor(1500)
    assert.equal(stateEvents(), 2, '电脑端改名要推')

    // 正在跑的卡：助手输出变长由实时流负责，不为它推；电脑端插话（多一条 user）要推。
    const streaming = structuredClone(renamed)
    const card = streaming.columns[0].cards['card-1']
    card.status = 'streaming'
    card.messages.push({ id: 'a1', role: 'assistant', content: '好' })
    harness.manager.noteHostStateSaved(streaming)
    await readFor(1500)
    assert.equal(stateEvents(), 3, '开跑要推')
    card.messages[1].content = '好的，正在看代码……'
    card.messages.push({ id: 'a2', role: 'assistant', content: '再看一处' })
    harness.manager.noteHostStateSaved(structuredClone(streaming))
    await readFor(1200)
    assert.equal(stateEvents(), 3, '跑的过程中助手输出变化不推')
    card.messages.push({ id: 'u2', role: 'user', content: '顺便看下样式' })
    harness.manager.noteHostStateSaved(structuredClone(streaming))
    await readFor(1500)
    assert.equal(stateEvents(), 4, '电脑端插话要推')

    controller.abort()
  } finally {
    await harness.manager.stop()
  }
})

// 2026-12-02 用户要求远程网页每个 tab 带 × 关会话。全权链接（主机本人的手机监工）能关任意会话，
// 命令上由服务端盖 byOwner 戳，电脑端只认这个戳放行主机自己的会话。
test('remote monitor owner close-tab is stamped byOwner by the server', async () => {
  const harness = createHarness()
  const info = await startOnLoopback(harness)
  try {
    const response = await fetch(`http://127.0.0.1:${info.port}/api/actions?token=${info.token}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ type: 'close-tab', cardId: 'card-1' }),
    })
    assert.equal(response.status, 202)
    assert.deepEqual(harness.dispatchedCommands, [{ type: 'close-tab', cardId: 'card-1', byOwner: true }])
  } finally {
    await harness.manager.stop()
  }
})


test('assistant resources follow the message, historical snapshot and current project access', async (t) => {
  const { mkdtemp, writeFile, rm, mkdir } = await import('node:fs/promises')
  const { tmpdir } = await import('node:os')
  const path = await import('node:path')
  const root = await mkdtemp(path.join(tmpdir(), 'monitor-output-'))
  const workspacePath = path.join(root, 'project')
  await mkdir(workspacePath)
  const gif = path.join(workspacePath, '对比 (1).gif')
  await writeFile(gif, 'GIF89a-original')
  await writeFile(path.join(root, 'other.png'), 'outside')
  await writeFile(path.join(workspacePath, 'example.png'), 'example')
  await writeFile(path.join(workspacePath, 'index.html'), '<button>选稿</button><script>document.title="ok"</script>')
  const content = '![对比](<' + gif + '>)\n[选稿](index.html#all)\n![工作区外](../other.png)\n\n' +
    '\x60\x60\x60md\n![示例](example.png)\n\x60\x60\x60'
  const messages = [{ id: 'a', role: 'assistant', content }, { id: 'u', role: 'user', content: '![示例](example.png)' }]
  const manager = createRemoteMonitorManager({
    loadSnapshot: async () => sampleSnapshot,
    loadCardHistory: async () => messages,
    loadResourceCard: async (id) => id === 'card-1' ? { workspacePath, columnId: 'col-1', messages } : null,
    snapshotDir: path.join(root, 'snapshots'),
    tapStreams: () => () => {},
    listActiveStreams: () => [],
    dispatchCommand: () => false,
  })
  t.after(async () => {
    await manager.stop()
    await rm(root, { recursive: true, force: true })
  })
  const info = await manager.start({ host: '127.0.0.1', port: 0 })
  const resource = (src: string, token = info.token, messageId = 'a') =>
    fetch('http://127.0.0.1:' + info.port + '/api/chat-resource?' +
      new URLSearchParams({ token, cardId: 'card-1', messageId, src }))
  const image = await resource(encodeURI(gif.replaceAll('\\', '/')))
  assert.equal(image.status, 200)
  assert.equal(image.headers.get('content-type'), 'image/gif')
  assert.equal(await image.text(), 'GIF89a-original')
  await rm(gif)
  assert.equal(await (await resource(encodeURI(gif.replaceAll('\\', '/')))).text(), 'GIF89a-original')
  const html = await resource('index.html#all')
  assert.equal(html.status, 200)
  assert.match(await html.text(), /选稿/)
  assert.equal((await resource('example.png')).status, 404)
  assert.equal((await resource('example.png', info.token, 'u')).status, 404)
  assert.equal((await resource('index.html#all', '')).status, 401)
  const link = await manager.createDispatchLink({ columnId: 'col-1', access: 'project' })
  const token = new URL(link.url).searchParams.get('token')!
  assert.equal((await resource('index.html#all', token)).status, 200)
  assert.equal((await resource('../other.png', token)).status, 404)
  manager.setDispatchLinkAccess(link.id, 'own')
  assert.equal((await resource('index.html#all', token)).status, 404)
})

test('monitor page uses desktop Markdown and does not substitute image labels for local images', async (t) => {
  const harness = createHarness()
  const info = await startOnLoopback(harness)
  t.after(() => harness.manager.stop())
  const page = await (await fetch('http://127.0.0.1:' + info.port + '/?token=' + info.token)).text()
  assert.ok(page.includes('/api/monitor-renderer.js'))
  assert.equal(page.includes('md-img-note'), false)
  const script = await fetch('http://127.0.0.1:' + info.port + '/api/monitor-renderer.js?token=' + info.token)
  assert.equal(script.status, 200)
  assert.match(await script.text(), /message-zoomable-image/)
})

test('remote streams resolve split image references before history catches up and stop when retracted', async t => {
  const { mkdtemp, writeFile, rm } = await import('node:fs/promises')
  const { tmpdir } = await import('node:os')
  const path = await import('node:path')
  const workspacePath = await mkdtemp(path.join(tmpdir(), 'monitor-stream-'))
  const backlog = [
    { event: 'delta', data: { itemId: 'img', content: '![对比](lo' } },
    { event: 'delta', data: { itemId: 'img', content: 'op.gif)' } },
  ] as ChatStreamTapEvent['envelope'][]
  await writeFile(path.join(workspacePath, 'loop.gif'), 'GIF89a-loop')
  const manager = createRemoteMonitorManager({
    loadSnapshot: async () => sampleSnapshot,
    loadCardHistory: async () => [],
    loadResourceCard: async () => ({ workspacePath, provider: 'codex', columnId: 'col-1', messages: [] }),
    tapStreams: () => () => {},
    listActiveStreams: () => [{ streamId: 's-1', cardId: 'card-1', backlog }],
    dispatchCommand: () => false,
  })
  t.after(async () => {
    await manager.stop()
    await rm(workspacePath, { recursive: true, force: true })
  })
  const { token, port } = await manager.start({ host: '127.0.0.1', port: 0 })
  const image = (key = 'item:img') => fetch('http://127.0.0.1:' + port + '/api/chat-resource?' +
    new URLSearchParams({ token, cardId: 'card-1', streamId: 's-1', key, src: 'loop.gif' }))
  assert.equal(await (await image()).text(), 'GIF89a-loop')
  assert.equal((await image('item:other')).status, 404)
  backlog.push({ event: 'assistant_message', data: { itemId: 'img', content: '' } })
  assert.equal((await image()).status, 404)
})

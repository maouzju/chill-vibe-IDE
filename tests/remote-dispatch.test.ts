// 局域网远程派发（docs/specs/lan-remote-dispatch）：同一个监工服务上的「按链接限定范围」。
// 守的是三条红线：默认看不到也碰不到主机的会话、放开权限也越不出绑定的项目、作废立刻失效。
import assert from 'node:assert/strict'
import http from 'node:http'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test, { after } from 'node:test'

import {
  createRemoteMonitorManager,
  type PersistedRemoteLinks,
  type RemoteMonitorPersistence,
  type RemoteMonitorSnapshot,
} from '../server/remote-monitor.ts'
import type { ChatStreamTapEvent } from '../server/chat-stream-tap.ts'
import type { ImageAttachment, RemoteMonitorCommand } from '../shared/schema.ts'

// 1x1 透明 PNG。
const tinyPngBase64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=='

const attachmentRoots: string[] = []
after(() => {
  for (const root of attachmentRoots) {
    rmSync(root, { recursive: true, force: true })
  }
})

type SnapshotCard = RemoteMonitorSnapshot['columns'][number]['cards'][number]

const makeCard = (id: string, title = id): SnapshotCard => ({
  id,
  title,
  provider: 'claude',
  model: 'claude-fable-5',
  status: 'idle',
})

const createHarness = (options?: { dispatchResult?: boolean; persistence?: RemoteMonitorPersistence }) => {
  const listeners = new Set<(event: ChatStreamTapEvent) => void>()
  const dispatchedCommands: RemoteMonitorCommand[] = []
  const snapshot: RemoteMonitorSnapshot = {
    generatedAt: 1,
    columns: [
      { id: 'col-a', title: 'project-a', cards: [makeCard('host-a1', '主机的会话')] },
      { id: 'col-b', title: 'project-b', cards: [makeCard('host-b1', '别的项目')] },
    ],
  }
  const activeStreams: Array<{ streamId: string; cardId?: string; backlog: ChatStreamTapEvent['envelope'][] }> = []

  // 假附件仓库：真的落到临时目录，/api/attachment 才有文件可读。
  const attachmentDir = mkdtempSync(path.join(tmpdir(), 'cv-dispatch-att-'))
  attachmentRoots.push(attachmentDir)
  let attachmentSeq = 0
  const storeAttachment = async (request: { fileName?: string; mimeType: ImageAttachment['mimeType']; dataBase64: string }) => {
    attachmentSeq += 1
    const id = `att-${attachmentSeq}.png`
    const bytes = Buffer.from(request.dataBase64, 'base64')
    writeFileSync(path.join(attachmentDir, id), bytes)
    return { id, fileName: request.fileName ?? 'pasted-image.png', mimeType: request.mimeType, sizeBytes: bytes.byteLength }
  }
  // 主机自己早先贴在会话 host-a1 里的图。
  const hostAttachment: ImageAttachment = { id: 'host-img.png', fileName: 'host.png', mimeType: 'image/png', sizeBytes: 68 }
  writeFileSync(path.join(attachmentDir, hostAttachment.id), Buffer.from(tinyPngBase64, 'base64'))

  const manager = createRemoteMonitorManager({
    loadSnapshot: async () => snapshot,
    loadCardHistory: async (cardId) =>
      snapshot.columns.some((column) => column.cards.some((card) => card.id === cardId))
        ? [
            {
              id: `m-${cardId}`,
              role: 'user',
              content: `history of ${cardId}`,
              ...(cardId === 'host-a1' ? { attachments: [hostAttachment] } : {}),
            },
          ]
        : null,
    storeAttachment,
    resolveAttachmentPath: async (id) => path.join(attachmentDir, path.basename(id)),
    tapStreams: (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    listActiveStreams: () => activeStreams,
    dispatchCommand: (command) => {
      dispatchedCommands.push(command)
      return options?.dispatchResult ?? true
    },
    persistence: options?.persistence,
  })

  return {
    manager,
    snapshot,
    activeStreams,
    dispatchedCommands,
    tapCount: () => listeners.size,
    emit: (cardId: string, content: string) => {
      for (const listener of listeners) {
        listener({
          streamId: `s-${cardId}`,
          cardId,
          envelope: { event: 'delta', data: { content } } as ChatStreamTapEvent['envelope'],
        })
      }
    },
    emitEvent: (cardId: string, envelope: { event: string; data: unknown }) => {
      for (const listener of listeners) {
        listener({ streamId: `s-${cardId}`, cardId, envelope: envelope as ChatStreamTapEvent['envelope'] })
      }
    },
    // 模拟渲染进程执行了 add-tab：新卡出现在列里。
    materialize: (columnId: string, cardId: string) => {
      snapshot.columns.find((column) => column.id === columnId)?.cards.push(makeCard(cardId))
    },
    // 模拟主机把这张卡关了，且已经落盘。
    remove: (cardId: string) => {
      for (const column of snapshot.columns) {
        column.cards = column.cards.filter((card) => card.id !== cardId)
      }
    },
    liveCardIds: () => new Set(snapshot.columns.flatMap((column) => column.cards.map((card) => card.id))),
  }
}

type Harness = ReturnType<typeof createHarness>

const createLink = (harness: Harness, columnId = 'col-a') =>
  harness.manager.createDispatchLink({ columnId }, { host: '127.0.0.1', port: 0 })

const tokenOf = (url: string) => new URL(url).searchParams.get('token') ?? ''
const baseOf = (url: string) => new URL(url).origin

const postAction = (url: string, command: unknown) =>
  fetch(`${baseOf(url)}/api/actions?token=${tokenOf(url)}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(command),
  })

const getSnapshot = async (url: string) => {
  const response = await fetch(`${baseOf(url)}/api/snapshot?token=${tokenOf(url)}`)
  assert.equal(response.status, 200)
  return (await response.json()) as RemoteMonitorSnapshot & {
    scope?: { kind: string; projectName: string; access: string; closedCardIds?: string[] }
  }
}

const addTab = async (harness: Harness, url: string) => {
  const response = await postAction(url, { type: 'add-tab', columnId: 'col-a' })
  assert.equal(response.status, 202)
  const { cardId } = (await response.json()) as { cardId: string }
  assert.ok(cardId, 'add-tab 必须把服务端生成的 cardId 回给页面')
  harness.materialize('col-a', cardId)
  return cardId
}

type SseFrame = { name: string; data: string }

// 持续读一条 SSE 连接；frames 随到随加，closed 在服务端断开时置真。
const openSse = async (url: string) => {
  const controller = new AbortController()
  const response = await fetch(`${baseOf(url)}/api/events?token=${tokenOf(url)}`, {
    signal: controller.signal,
  })
  const frames: SseFrame[] = []
  const state = { closed: false }

  if (response.status === 200 && response.body) {
    const reader = response.body.getReader()
    const decoder = new TextDecoder()
    let buffer = ''
    void (async () => {
      try {
        for (;;) {
          const { done, value } = await reader.read()
          if (done) {
            break
          }
          buffer += decoder.decode(value, { stream: true })
          let separator = buffer.indexOf('\n\n')
          while (separator >= 0) {
            const frame = buffer.slice(0, separator)
            buffer = buffer.slice(separator + 2)
            const name = /^event: (.+)$/m.exec(frame)?.[1]
            const data = frame
              .split('\n')
              .filter((line) => line.startsWith('data: '))
              .map((line) => line.slice(6))
              .join('\n')
            if (name) {
              frames.push({ name, data })
            }
            separator = buffer.indexOf('\n\n')
          }
        }
      } catch {
        // aborted / reset
      }
      state.closed = true
    })()
  }

  return {
    status: response.status,
    frames,
    state,
    contents: () =>
      frames
        .filter((frame) => frame.name === 'stream')
        .map((frame) => (JSON.parse(frame.data) as { data: { content: string } }).data.content),
    close: () => controller.abort(),
  }
}

const waitFor = async (predicate: () => boolean, label: string, timeoutMs = 3000) => {
  const deadline = Date.now() + timeoutMs
  while (!predicate()) {
    if (Date.now() > deadline) {
      throw new Error(`Timed out waiting for: ${label}`)
    }
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
}

test('dispatch link url carries the project name and its own token', async () => {
  const harness = createHarness()
  try {
    const link = await createLink(harness)
    const url = new URL(link.url)
    assert.equal(decodeURIComponent(url.pathname), '/p/project-a')
    assert.equal(link.projectName, 'project-a')
    assert.equal(link.access, 'own')
    assert.match(tokenOf(link.url), /^[0-9a-f]{32}$/)

    const page = await fetch(link.url)
    assert.equal(page.status, 200)
    assert.match(page.headers.get('content-type') ?? '', /text\/html/)

    // 没开手机监工：全权链接不存在。
    assert.equal(harness.manager.getStatus().running, false)
    assert.deepEqual(
      harness.manager.listDispatchLinks().map((entry) => entry.id),
      [link.id],
    )
  } finally {
    await harness.manager.stop()
  }
})

test('creating a dispatch link for an unknown project fails without leaving a server behind', async () => {
  const harness = createHarness()
  try {
    await assert.rejects(createLink(harness, 'col-missing'))
    assert.equal(harness.manager.listDispatchLinks().length, 0)
    assert.equal(harness.tapCount(), 0)
  } finally {
    await harness.manager.stop()
  }
})

test('dispatch link by default only sees the sessions it created', async () => {
  const harness = createHarness()
  try {
    const link = await createLink(harness)

    const empty = await getSnapshot(link.url)
    assert.deepEqual(empty.scope, { kind: 'dispatch', projectName: 'project-a', access: 'own', closedCardIds: [] })
    assert.deepEqual(empty.columns.map((column) => column.id), ['col-a'])
    assert.deepEqual(empty.columns[0].cards, [])

    const cardId = await addTab(harness, link.url)
    // 客户端给的列和卡 id 都不作数：列强制为链接绑定的项目，卡 id 服务端生成。
    assert.deepEqual(harness.dispatchedCommands, [{ type: 'add-tab', columnId: 'col-a', cardId }])

    const after = await getSnapshot(link.url)
    assert.deepEqual(after.columns[0].cards.map((card) => card.id), [cardId])

    const ownHistory = await fetch(`${baseOf(link.url)}/api/history?cardId=${cardId}&token=${tokenOf(link.url)}`)
    assert.equal(ownHistory.status, 200)
    for (const foreign of ['host-a1', 'host-b1']) {
      const denied = await fetch(`${baseOf(link.url)}/api/history?cardId=${foreign}&token=${tokenOf(link.url)}`)
      assert.equal(denied.status, 404)
    }

    assert.equal(harness.manager.listDispatchLinks()[0].cardCount, 1)
  } finally {
    await harness.manager.stop()
  }
})

test('dispatch link cannot create sessions outside its project or act on sessions it does not own', async () => {
  const harness = createHarness()
  try {
    const link = await createLink(harness)

    const hijack = await postAction(link.url, { type: 'add-tab', columnId: 'col-b', cardId: 'host-a1' })
    assert.equal(hijack.status, 202)
    const created = harness.dispatchedCommands[0]
    assert.equal(created.type, 'add-tab')
    assert.equal(created.type === 'add-tab' && created.columnId, 'col-a')
    assert.notEqual(created.type === 'add-tab' && created.cardId, 'host-a1')

    const before = harness.dispatchedCommands.length
    for (const command of [
      { type: 'send-message', cardId: 'host-a1', prompt: 'rm -rf' },
      { type: 'stop-stream', cardId: 'host-a1' },
      { type: 'set-card-model', cardId: 'host-b1', provider: 'claude', model: '' },
      { type: 'set-card-reasoning-effort', cardId: 'host-a1', reasoningEffort: 'high' },
    ]) {
      const response = await postAction(link.url, command)
      assert.equal(response.status, 403, `${command.type} 必须被拒`)
    }
    assert.equal(harness.dispatchedCommands.length, before, '被拒的命令不能转发给渲染进程')

    const ownCardId = created.type === 'add-tab' ? created.cardId : undefined
    const own = await postAction(link.url, { type: 'send-message', cardId: ownCardId, prompt: '开始' })
    assert.equal(own.status, 202)
    assert.deepEqual(harness.dispatchedCommands.at(-1), {
      type: 'send-message',
      cardId: ownCardId,
      prompt: '开始',
    })
  } finally {
    await harness.manager.stop()
  }
})

test('a failed add-tab dispatch does not leave a phantom session owned by the link', async () => {
  const harness = createHarness({ dispatchResult: false })
  try {
    const link = await createLink(harness)
    const response = await postAction(link.url, { type: 'add-tab', columnId: 'col-a' })
    assert.equal(response.status, 503)
    assert.equal(harness.manager.listDispatchLinks()[0].cardCount, 0)
  } finally {
    await harness.manager.stop()
  }
})

test('dispatch link event stream only carries its own sessions, on replay and live', async () => {
  const harness = createHarness()
  try {
    const link = await createLink(harness)
    const cardId = await addTab(harness, link.url)

    harness.activeStreams.push(
      {
        streamId: 's-host-a1',
        cardId: 'host-a1',
        backlog: [{ event: 'delta', data: { content: 'host-backlog' } } as ChatStreamTapEvent['envelope']],
      },
      {
        streamId: `s-${cardId}`,
        cardId,
        backlog: [{ event: 'delta', data: { content: 'own-backlog' } } as ChatStreamTapEvent['envelope']],
      },
    )

    const sse = await openSse(link.url)
    assert.equal(sse.status, 200)
    await waitFor(() => sse.contents().length >= 1, 'own backlog replay')
    await waitFor(() => harness.manager.listDispatchLinks()[0].clientCount === 1, 'client registered')

    harness.emit('host-a1', 'host-live')
    harness.emit('host-b1', 'other-project-live')
    harness.emit(cardId, 'own-live')
    await waitFor(() => sse.contents().includes('own-live'), 'own live event')

    assert.deepEqual(sse.contents(), ['own-backlog', 'own-live'])
    sse.close()
  } finally {
    await harness.manager.stop()
  }
})

test('granting project access opens the bound project only, and it can be taken back', async () => {
  const harness = createHarness()
  try {
    const link = await createLink(harness)
    const cardId = await addTab(harness, link.url)
    const sse = await openSse(link.url)
    await waitFor(() => harness.manager.listDispatchLinks()[0].clientCount === 1, 'client registered')

    const granted = harness.manager.setDispatchLinkAccess(link.id, 'project')
    assert.equal(granted?.access, 'project')
    await waitFor(() => sse.frames.some((frame) => frame.name === 'scope'), 'scope event on grant')

    const open = await getSnapshot(link.url)
    assert.equal(open.scope?.access, 'project')
    assert.deepEqual(open.columns.map((column) => column.id), ['col-a'])
    assert.deepEqual(open.columns[0].cards.map((card) => card.id).sort(), ['host-a1', cardId].sort())

    assert.equal((await postAction(link.url, { type: 'send-message', cardId: 'host-a1', prompt: '帮你看看' })).status, 202)
    assert.equal((await postAction(link.url, { type: 'send-message', cardId: 'host-b1', prompt: '越界' })).status, 403)
    assert.equal(
      (await fetch(`${baseOf(link.url)}/api/history?cardId=host-a1&token=${tokenOf(link.url)}`)).status,
      200,
    )
    assert.equal(
      (await fetch(`${baseOf(link.url)}/api/history?cardId=host-b1&token=${tokenOf(link.url)}`)).status,
      404,
    )

    harness.emit('host-b1', 'other-project')
    harness.emit('host-a1', 'host-visible')
    await waitFor(() => sse.contents().includes('host-visible'), 'host event after grant')
    assert.equal(sse.contents().includes('other-project'), false)

    // 主机在放开权限之后才新建的会话：列成员是按需刷新的，事件不能丢也不能乱序。
    harness.materialize('col-a', 'host-a2')
    harness.emit('host-a2', 'new-1')
    harness.emit('host-a2', 'new-2')
    await waitFor(() => sse.contents().includes('new-2'), 'events of a session created after the grant')
    const seen = sse.contents()
    assert.ok(seen.indexOf('new-1') >= 0 && seen.indexOf('new-1') < seen.indexOf('new-2'))

    harness.manager.setDispatchLinkAccess(link.id, 'own')
    const closed = await getSnapshot(link.url)
    assert.deepEqual(closed.columns[0].cards.map((card) => card.id), [cardId])
    assert.equal((await postAction(link.url, { type: 'stop-stream', cardId: 'host-a1' })).status, 403)

    harness.emit('host-a1', 'host-hidden-again')
    harness.emit(cardId, 'own-still-visible')
    await waitFor(() => sse.contents().includes('own-still-visible'), 'own event after revoke of access')
    assert.equal(sse.contents().includes('host-hidden-again'), false)
    sse.close()
  } finally {
    await harness.manager.stop()
  }
})

test('revoking a dispatch link kills its token and disconnects its viewers', async () => {
  const harness = createHarness()
  try {
    const link = await createLink(harness)
    const other = await createLink(harness, 'col-b')
    const sse = await openSse(link.url)
    await waitFor(() => harness.manager.listDispatchLinks()[0].clientCount === 1, 'client registered')

    assert.equal(await harness.manager.revokeDispatchLink(link.id), true)
    await waitFor(() => sse.state.closed, 'server closes the revoked viewer')
    assert.ok(sse.frames.some((frame) => frame.name === 'revoked'))

    assert.equal((await fetch(`${baseOf(link.url)}/api/snapshot?token=${tokenOf(link.url)}`)).status, 401)
    assert.equal((await postAction(link.url, { type: 'add-tab', columnId: 'col-a' })).status, 401)
    assert.equal((await fetch(link.url)).status, 401)

    // 另一条链接不受影响。
    assert.equal((await getSnapshot(other.url)).columns[0].id, 'col-b')
    assert.equal(await harness.manager.revokeDispatchLink(link.id), false)

    // 最后一条也作废、手机监工也没开 → 服务整个关掉。
    await harness.manager.revokeDispatchLink(other.id)
    assert.equal(harness.tapCount(), 0)
    await assert.rejects(fetch(`${baseOf(other.url)}/api/snapshot?token=${tokenOf(other.url)}`))
  } finally {
    await harness.manager.stop()
  }
})

test('a write command whose body is still in flight when its link is revoked is never dispatched', async () => {
  // 症状：作废后，正在途中（请求头已到、请求体未发完）的写命令仍被转发给渲染进程。
  // 根因：令牌只在请求开头校验一次，读请求体与范围快照是异步等待，中间没有再确认链接有效。
  const harness = createHarness()
  try {
    const link = await createLink(harness)
    // 另留一条链接，服务不因作废而整体关闭，在途请求才能收到 401。
    await createLink(harness, 'col-b')
    const url = new URL(link.url)
    // 先开一个它自己的会话：只有自有会话的命令在范围内，才能走到「读完请求体→转发」这一步。
    assert.equal((await postAction(link.url, { type: 'add-tab', columnId: 'col-a' })).status, 202)
    const ownCardId = harness.dispatchedCommands[0].type === 'add-tab' ? harness.dispatchedCommands[0].cardId : undefined
    assert.ok(ownCardId)
    const before = harness.dispatchedCommands.length
    const body = JSON.stringify({ type: 'send-message', cardId: ownCardId, prompt: '作废后不该送到' })

    const status = await new Promise<number>((resolve, reject) => {
      const request = http.request(
        {
          host: url.hostname,
          port: url.port,
          method: 'POST',
          path: `/api/actions?token=${tokenOf(link.url)}`,
          headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) },
        },
        (response) => {
          response.resume()
          resolve(response.statusCode ?? 0)
        },
      )
      request.on('error', reject)
      request.write(body.slice(0, 8))
      // 等服务端已经收到请求头、进入读请求体的等待，再作废；否则会在入口就被 401，测不到竞态。
      void new Promise((done) => setTimeout(done, 150))
        .then(() => harness.manager.revokeDispatchLink(link.id))
        .then(() => {
          request.end(body.slice(8))
        })
    })

    assert.equal(status, 401)
    assert.equal(harness.dispatchedCommands.length, before, '作废之后的命令不能转发给渲染进程')
  } finally {
    await harness.manager.stop()
  }
})

test('dispatch tokens and the phone-monitor token are separate, and stopping the monitor keeps links alive', async () => {
  const harness = createHarness()
  try {
    const owner = await harness.manager.start({ host: '127.0.0.1', port: 0 })
    const link = await createLink(harness)
    assert.equal(new URL(link.url).port, String(owner.port))
    assert.notEqual(tokenOf(link.url), owner.token)

    const full = await getSnapshot(owner.url)
    assert.equal(full.columns.length, 2)
    assert.equal(full.scope, undefined)

    await harness.manager.stopOwnerAccess()
    assert.equal(harness.manager.getStatus().running, false)
    assert.equal((await fetch(`${baseOf(owner.url)}/api/snapshot?token=${owner.token}`)).status, 401)
    assert.equal((await getSnapshot(link.url)).columns[0].id, 'col-a')

    // 重新开监工：换新令牌，旧的仍然无效。
    const again = await harness.manager.start({ host: '127.0.0.1', port: 0 })
    assert.notEqual(again.token, owner.token)
    assert.equal(again.port, owner.port)
    assert.equal(harness.manager.getStatus().running, true)

    await harness.manager.revokeDispatchLink(link.id)
    assert.equal((await getSnapshot(again.url)).columns.length, 2, '作废链接不能连带关掉还开着的监工')

    await harness.manager.stopOwnerAccess()
    assert.equal(harness.tapCount(), 0, '没有链接时停止监工 = 整个服务关掉')
  } finally {
    await harness.manager.stop()
  }
})

const uploadImage = (url: string) =>
  fetch(`${baseOf(url)}/api/attachments?token=${tokenOf(url)}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ fileName: 'shot.png', mimeType: 'image/png', dataBase64: tinyPngBase64 }),
  })

const getAttachment = (url: string, id: string) =>
  fetch(`${baseOf(url)}/api/attachment?id=${encodeURIComponent(id)}&token=${tokenOf(url)}`)

test('dispatch link can paste an image and send it with a message', async () => {
  const harness = createHarness()
  try {
    const link = await createLink(harness)
    const cardId = await addTab(harness, link.url)

    assert.equal((await fetch(`${baseOf(link.url)}/api/attachments`, { method: 'POST' })).status, 401)
    const notImage = await fetch(`${baseOf(link.url)}/api/attachments?token=${tokenOf(link.url)}`, {
      method: 'POST',
      body: JSON.stringify({ mimeType: 'text/html', dataBase64: 'PGI+' }),
    })
    assert.equal(notImage.status, 400)

    const uploaded = await uploadImage(link.url)
    assert.equal(uploaded.status, 201)
    const { attachment } = (await uploaded.json()) as { attachment: ImageAttachment }
    assert.equal(attachment.mimeType, 'image/png')

    // 发的人自己看得到刚贴的图。
    const own = await getAttachment(link.url, attachment.id)
    assert.equal(own.status, 200)
    assert.equal(own.headers.get('content-type'), 'image/png')
    assert.equal((await own.arrayBuffer()).byteLength, attachment.sizeBytes)

    // 附件信息以服务端登记的为准：客户端改名、改大小都不作数。
    const sent = await postAction(link.url, {
      type: 'send-message',
      cardId,
      prompt: '看这张图',
      attachments: [{ ...attachment, fileName: '../../evil.png', sizeBytes: 1 }],
    })
    assert.equal(sent.status, 202)
    assert.deepEqual(harness.dispatchedCommands.at(-1), {
      type: 'send-message',
      cardId,
      prompt: '看这张图',
      attachments: [attachment],
    })

    // 只有图、没有字也能发。
    const imageOnly = await postAction(link.url, { type: 'send-message', cardId, prompt: '', attachments: [attachment] })
    assert.equal(imageOnly.status, 202)

    // 既没字也没图：拒绝。
    const before = harness.dispatchedCommands.length
    assert.equal((await postAction(link.url, { type: 'send-message', cardId, prompt: '  ' })).status, 400)

    // 没经过本链接上传的附件 id（比如猜主机的图片 id）：拒绝，且不转发。
    const forged = await postAction(link.url, {
      type: 'send-message',
      cardId,
      prompt: '偷看',
      attachments: [{ id: 'host-img.png', fileName: 'x.png', mimeType: 'image/png', sizeBytes: 68 }],
    })
    assert.equal(forged.status, 400)
    assert.equal(harness.dispatchedCommands.length, before)
  } finally {
    await harness.manager.stop()
  }
})

test('uploads are private to the link that made them', async () => {
  const harness = createHarness()
  try {
    const owner = await harness.manager.start({ host: '127.0.0.1', port: 0 })
    const linkA = await createLink(harness)
    const linkB = await createLink(harness)
    const cardB = await addTab(harness, linkB.url)

    const { attachment } = (await (await uploadImage(linkA.url)).json()) as { attachment: ImageAttachment }

    assert.equal((await getAttachment(linkB.url, attachment.id)).status, 404)
    const stolen = await postAction(linkB.url, {
      type: 'send-message',
      cardId: cardB,
      prompt: '用别人的图',
      attachments: [attachment],
    })
    assert.equal(stolen.status, 400)

    // 手机监工是主机自己的全权链接：看得到任何图，自己也能贴。
    assert.equal((await getAttachment(owner.url, attachment.id)).status, 200)
    const ownerUpload = await uploadImage(owner.url)
    assert.equal(ownerUpload.status, 201)
    const ownerAttachment = ((await ownerUpload.json()) as { attachment: ImageAttachment }).attachment
    const ownerSend = await postAction(owner.url, {
      type: 'send-message',
      cardId: 'host-a1',
      prompt: '',
      attachments: [ownerAttachment],
    })
    assert.equal(ownerSend.status, 202)
  } finally {
    await harness.manager.stop()
  }
})

test('images in the host sessions are only readable while project access is granted', async () => {
  const harness = createHarness()
  try {
    const link = await createLink(harness)

    // 默认权限：主机会话里的图读不到，哪怕猜中了 id。
    assert.equal((await getAttachment(link.url, 'host-img.png')).status, 404)

    harness.manager.setDispatchLinkAccess(link.id, 'project')
    // 放开了也得先通过历史接口看到这条消息，图才可读 —— 不能凭 id 乱翻附件目录。
    assert.equal((await getAttachment(link.url, 'host-img.png')).status, 404)

    const history = await fetch(`${baseOf(link.url)}/api/history?cardId=host-a1&token=${tokenOf(link.url)}`)
    const { messages } = (await history.json()) as { messages: Array<{ attachments?: ImageAttachment[] }> }
    assert.equal(messages[0].attachments?.[0]?.id, 'host-img.png')
    assert.equal((await getAttachment(link.url, 'host-img.png')).status, 200)
    assert.equal((await getAttachment(link.url, 'no-such.png')).status, 404)

    harness.manager.setDispatchLinkAccess(link.id, 'own')
    assert.equal((await getAttachment(link.url, 'host-img.png')).status, 404)
  } finally {
    await harness.manager.stop()
  }
})

// 用户 2026-12-01 现场：主机以为是自己开的，把对方经链接开的会话关了；对方接着发消息，
// 页面照样提示「已发送」，命令被渲染端静默丢掉（找不到这张卡），两边都没有任何反应。
test('a session the host closed stops accepting commands and is reported as closed', async () => {
  const harness = createHarness()
  try {
    const link = await createLink(harness)
    const cardId = await addTab(harness, link.url)
    assert.deepEqual((await getSnapshot(link.url)).columns[0].cards.map((card) => card.id), [cardId])

    harness.remove(cardId)
    const before = harness.dispatchedCommands.length
    const response = await postAction(link.url, { type: 'send-message', cardId, prompt: '还在吗' })
    assert.equal(response.status, 410, '会话已被主机关闭：不能回 202 假装送到了')
    assert.equal(harness.dispatchedCommands.length, before, '关掉的会话的命令不转发')

    const snapshot = await getSnapshot(link.url)
    assert.deepEqual(snapshot.columns[0].cards, [])
    assert.deepEqual(snapshot.scope?.closedCardIds, [cardId])
    assert.equal(harness.manager.listDispatchLinks()[0].cardCount, 0)
  } finally {
    await harness.manager.stop()
  }
})

test('viewers hear about a closed session as soon as the host saves, before it reaches disk', async () => {
  const harness = createHarness()
  try {
    const link = await createLink(harness)
    const cardId = await addTab(harness, link.url)
    harness.manager.noteHostCards(harness.liveCardIds())
    const sse = await openSse(link.url)
    await waitFor(() => harness.manager.listDispatchLinks()[0].clientCount === 1, 'client registered')

    // 主机关了这张卡：渲染进程交来的最新状态里已经没有它，落盘的快照还没跟上。
    const live = harness.liveCardIds()
    live.delete(cardId)
    harness.manager.noteHostCards(live)

    await waitFor(() => sse.frames.some((frame) => frame.name === 'scope'), 'viewer told to refresh')
    const snapshot = await getSnapshot(link.url)
    assert.deepEqual(snapshot.columns[0].cards, [], '落盘态还留着这张卡，也不能再发给对方')
    assert.deepEqual(snapshot.scope?.closedCardIds, [cardId])
    assert.equal((await postAction(link.url, { type: 'stop-stream', cardId })).status, 410)
    sse.close()
  } finally {
    await harness.manager.stop()
  }
})

test('a session that has not reached the host state yet is not mistaken for a closed one', async () => {
  const harness = createHarness()
  try {
    const link = await createLink(harness)
    const response = await postAction(link.url, { type: 'add-tab', columnId: 'col-a' })
    const { cardId } = (await response.json()) as { cardId: string }

    // 渲染进程还没来得及建卡，先到了一次不含它的保存和一次快照。
    harness.manager.noteHostCards(harness.liveCardIds())
    assert.deepEqual((await getSnapshot(link.url)).scope?.closedCardIds, [])

    harness.materialize('col-a', cardId)
    assert.equal((await postAction(link.url, { type: 'send-message', cardId, prompt: '开工' })).status, 202)
    assert.deepEqual((await getSnapshot(link.url)).columns[0].cards.map((card) => card.id), [cardId])
  } finally {
    await harness.manager.stop()
  }
})

// 用户 2026-12-01：对方不用了的会话，主机这边最好也跟着关掉。
test('a dispatch link can close the sessions it created, and only those', async () => {
  const harness = createHarness()
  try {
    const link = await createLink(harness)
    const cardId = await addTab(harness, link.url)
    const snapshot = await getSnapshot(link.url)
    assert.equal(
      (snapshot.columns[0].cards[0] as { closable?: boolean }).closable,
      true,
      '页面靠这个标记决定给不给「关闭会话」',
    )

    // 放开了权限也只能关自己开的：主机的会话看得到、发得了消息，但关不掉。
    harness.manager.setDispatchLinkAccess(link.id, 'project')
    const hostCard = (await getSnapshot(link.url)).columns[0].cards.find((card) => card.id === 'host-a1')
    assert.equal((hostCard as { closable?: boolean } | undefined)?.closable, false)
    const before = harness.dispatchedCommands.length
    assert.equal((await postAction(link.url, { type: 'close-tab', cardId: 'host-a1' })).status, 403)
    assert.equal(harness.dispatchedCommands.length, before)
    harness.manager.setDispatchLinkAccess(link.id, 'own')

    const sse = await openSse(link.url)
    await waitFor(() => harness.manager.listDispatchLinks()[0].clientCount === 1, 'client registered')
    // 客户端自报「我是全权」不作数：派发链接的关闭命令一律不带 byOwner。
    assert.equal((await postAction(link.url, { type: 'close-tab', cardId, byOwner: true })).status, 202)
    assert.deepEqual(harness.dispatchedCommands.at(-1), { type: 'close-tab', cardId })
    // 同一条链接上的其他查看者也要刷新列表。
    await waitFor(() => sse.frames.some((frame) => frame.name === 'scope'), 'other viewers told to refresh')

    // 主机照做之后：会话从对方列表里消失，但这是对方自己关的，不能说成「被主机关闭」。
    harness.remove(cardId)
    harness.manager.noteHostCards(harness.liveCardIds())
    const after = await getSnapshot(link.url)
    assert.deepEqual(after.columns[0].cards, [])
    assert.deepEqual(after.scope?.closedCardIds, [])
    assert.equal((await postAction(link.url, { type: 'send-message', cardId, prompt: '还在吗' })).status, 403)
    sse.close()
  } finally {
    await harness.manager.stop()
  }
})

test('a session the dispatch link closed itself is refused even before the host state drops it', async () => {
  const harness = createHarness()
  try {
    const link = await createLink(harness)
    const cardId = await addTab(harness, link.url)
    await getSnapshot(link.url)
    assert.equal((await postAction(link.url, { type: 'close-tab', cardId })).status, 202)

    // 主机那边的落盘态还没来得及去掉这张卡：放开项目权限后也不能再往它里面发消息，
    // 否则服务端回 202，命令却被渲染进程静默丢掉。
    harness.manager.setDispatchLinkAccess(link.id, 'project')
    const before = harness.dispatchedCommands.length
    assert.equal((await postAction(link.url, { type: 'send-message', cardId, prompt: '还在吗' })).status, 403)
    assert.equal(harness.dispatchedCommands.length, before)
  } finally {
    await harness.manager.stop()
  }
})

// ── 链接永久有效（2026-12-02）：重启应用 = 换一个新 manager 读同一份盘上记录 ─────────────

const createMemoryPersistence = () => {
  const store: { data: PersistedRemoteLinks | null; saves: number } = { data: null, saves: 0 }
  const persistence: RemoteMonitorPersistence = {
    load: async () => (store.data ? structuredClone(store.data) : null),
    save: async (data) => {
      store.saves += 1
      store.data = structuredClone(data)
    },
  }
  return { store, persistence }
}

test('links survive an app restart: same token, same sessions, same access, closed sessions still closed', async () => {
  const { store, persistence } = createMemoryPersistence()
  const before = createHarness({ persistence })
  let ownerUrl = ''
  let linkUrl = ''
  let ownCard = ''
  let closedCard = ''
  try {
    ownerUrl = (await before.manager.start({ host: '127.0.0.1', port: 0 })).url
    const link = await createLink(before)
    linkUrl = link.url
    ownCard = await addTab(before, link.url)
    closedCard = await addTab(before, link.url)
    before.manager.setDispatchLinkAccess(link.id, 'project')
    before.manager.noteHostCards(before.liveCardIds())
    before.remove(closedCard)
    before.manager.noteHostCards(before.liveCardIds())
  } finally {
    await before.manager.stop()
  }
  assert.ok(store.data, '链接必须落盘')

  // 重启：落盘态里对方开的那张会话还在，被主机关掉的那张不在。
  const after = createHarness({ persistence })
  after.materialize('col-a', ownCard)
  try {
    await after.manager.restore({ host: '127.0.0.1' })
    assert.equal(after.manager.getStatus().running, true, '上次开着的手机监工重启后照样开着')
    assert.equal(after.manager.listDispatchLinks().length, 1)
    // 同端口换了一个新服务：测试进程的 fetch 连接池里还挂着旧服务的 keep-alive 连接，第一次会被重置。
    await fetch(`${baseOf(linkUrl)}/`).catch(() => undefined)

    const snapshot = await getSnapshot(linkUrl)
    assert.equal(snapshot.scope?.access, 'project', '放开的权限重启后不变')
    assert.ok(
      snapshot.columns[0].cards.some((card) => card.id === ownCard),
      '对方开的会话重启后仍归这条链接',
    )
    assert.deepEqual(snapshot.scope?.closedCardIds, [closedCard])

    const send = await postAction(linkUrl, { type: 'send-message', cardId: ownCard, prompt: '重启后还能发吗' })
    assert.equal(send.status, 202)
    const toClosed = await postAction(linkUrl, { type: 'send-message', cardId: closedCard, prompt: '这条该被拒' })
    assert.equal(toClosed.status, 410)

    assert.equal((await getSnapshot(ownerUrl)).columns.length, 2, '手机监工旧链接重启后照样能用')

    // 弹窗打开时调 start()：不能换掉已恢复的令牌。
    const reopened = await after.manager.start({ host: '127.0.0.1', port: 0 })
    assert.equal(reopened.url, ownerUrl)
  } finally {
    await after.manager.stop()
  }
})

test('revoked links and a stopped monitor stay dead after a restart, and nothing listens', async () => {
  const { store, persistence } = createMemoryPersistence()
  const before = createHarness({ persistence })
  let ownerUrl = ''
  let linkUrl = ''
  try {
    ownerUrl = (await before.manager.start({ host: '127.0.0.1', port: 0 })).url
    const link = await createLink(before)
    linkUrl = link.url
    await before.manager.revokeDispatchLink(link.id)
    await before.manager.stopOwnerAccess()
  } finally {
    await before.manager.stop()
  }
  assert.equal(store.data?.ownerToken ?? null, null)
  assert.deepEqual(store.data?.links ?? [], [])

  const after = createHarness({ persistence })
  try {
    await after.manager.restore({ host: '127.0.0.1' })
    assert.equal(after.manager.getStatus().running, false)
    assert.equal(after.tapCount(), 0, '盘上没有有效链接时启动不占端口')
    await assert.rejects(fetch(`${baseOf(linkUrl)}/api/snapshot?token=${tokenOf(linkUrl)}`))
    await assert.rejects(fetch(`${baseOf(ownerUrl)}/api/snapshot?token=${tokenOf(ownerUrl)}`))
  } finally {
    await after.manager.stop()
  }
})

test('quitting the app does not wipe the saved links', async () => {
  const { store, persistence } = createMemoryPersistence()
  const harness = createHarness({ persistence })
  try {
    await createLink(harness)
  } finally {
    await harness.manager.stop()
  }
  assert.equal(store.data?.links.length, 1, 'stop()（应用退出）只关服务，不能把盘上的链接清掉')
})

test('the file store round-trips the saved links and treats a missing or broken file as no links', async () => {
  const { createRemoteLinksFileStore } = await import('../server/remote-links-store.ts')
  const dir = mkdtempSync(path.join(tmpdir(), 'cv-remote-links-'))
  attachmentRoots.push(dir)
  const file = path.join(dir, 'nested', 'remote-links.json')
  const store = createRemoteLinksFileStore(() => file)

  assert.equal(await store.load(), null)
  const data: PersistedRemoteLinks = { version: 1, port: 8791, ownerToken: 'abc', links: [] }
  await store.save(data)
  assert.deepEqual(await store.load(), data)

  writeFileSync(file, '{ broken')
  assert.equal(await store.load(), null)
})

// A5（2026-12-03 用户确认）：链接发给别人用，token 是主机出的——每条链接要看得到对方开了几个会话、
// 累计烧了多少 token、最近什么时候在用，免得被悄悄用光。只算本链接开的会话；主机自己的会话
// （放开项目权限后对方也看得到的那些）不算到对方头上。重启后累计值还在。
test('each link tallies the tokens its own sessions burned and when they were last active, across a restart', async () => {
  const { persistence } = createMemoryPersistence()
  const harness = createHarness({ persistence })
  const emitDone = (cardId: string, usage?: Record<string, number>) => {
    harness.emitEvent(cardId, { event: 'done', data: usage ? { usage } : {} })
  }
  let linkId = ''
  try {
    const link = await createLink(harness)
    linkId = link.id
    assert.equal(link.usageTokens, 0)
    assert.equal(link.lastActiveAt, null, '还没人用过就没有「最近活跃」')

    const beforeAdd = Date.now()
    const cardId = await addTab(harness, link.url)
    const afterAdd = harness.manager.listDispatchLinks()[0]
    assert.ok((afterAdd.lastActiveAt ?? 0) >= beforeAdd, '对方新建会话就算活跃')

    // Claude 一回合：输入 + 输出 + 缓存读写，与统计卡同一口径。
    emitDone(cardId, { used: 1500, inputTokens: 100, outputTokens: 400, cacheReadTokens: 1000, cacheCreationTokens: 0 })
    emitDone(cardId)
    emitDone(cardId, { used: 500 })
    // 主机自己的会话：不算到对方头上。
    emitDone('host-a1', { used: 9_000_000, inputTokens: 9_000_000 })

    const tallied = harness.manager.listDispatchLinks()[0]
    assert.equal(tallied.cardCount, 1)
    assert.equal(tallied.usageTokens, 2000)
    assert.ok((tallied.lastActiveAt ?? 0) >= (afterAdd.lastActiveAt ?? 0))
  } finally {
    await harness.manager.stop()
  }

  const restarted = createHarness({ persistence })
  try {
    await restarted.manager.restore({ host: '127.0.0.1' })
    const [link] = restarted.manager.listDispatchLinks()
    assert.equal(link?.id, linkId)
    assert.equal(link.usageTokens, 2000, '累计用量重启后不能清零')
    assert.ok(link.lastActiveAt !== null)
  } finally {
    await restarted.manager.stop()
  }
})

// 2026-12-04 用户：「局域网那个远程，模型和思考度应该默认上次用过的那个」。
// 页面把对方上次用的模型/档位随 add-tab 带上；服务端只放行合法组合，非法的丢掉回退主机默认。
test('add-tab carries the remote side last-used model and effort; invalid picks are dropped', async () => {
  const harness = createHarness()
  try {
    const link = await createLink(harness)

    const ok = await postAction(link.url, {
      type: 'add-tab',
      columnId: 'col-a',
      provider: 'claude',
      model: 'claude-sonnet-5-5',
      reasoningEffort: 'high',
    })
    assert.equal(ok.status, 202)
    const created = harness.dispatchedCommands.at(-1)
    assert.ok(created && created.type === 'add-tab')
    assert.equal(created.type === 'add-tab' && created.provider, 'claude')
    assert.equal(created.type === 'add-tab' && created.model, 'claude-sonnet-5-5')
    assert.equal(created.type === 'add-tab' && created.reasoningEffort, 'high')

    const badEffort = await postAction(link.url, {
      type: 'add-tab',
      columnId: 'col-a',
      provider: 'claude',
      model: 'claude-sonnet-5-5',
      reasoningEffort: 'ultra-mega',
    })
    assert.equal(badEffort.status, 202)
    const second = harness.dispatchedCommands.at(-1)
    assert.ok(second && second.type === 'add-tab')
    assert.equal(second.type === 'add-tab' && second.model, 'claude-sonnet-5-5')
    assert.equal(second.type === 'add-tab' && second.reasoningEffort, undefined, '不认识的档位不能转发')

    const badModel = await postAction(link.url, {
      type: 'add-tab',
      columnId: 'col-a',
      provider: 'claude',
      model: 'not-a-real-model',
      reasoningEffort: 'high',
    })
    assert.equal(badModel.status, 202)
    const third = harness.dispatchedCommands.at(-1)
    assert.ok(third && third.type === 'add-tab')
    assert.equal(third.type === 'add-tab' && third.provider, undefined, '不认识的模型整组丢掉，回退主机默认')
    assert.equal(third.type === 'add-tab' && third.model, undefined)
    assert.equal(third.type === 'add-tab' && third.reasoningEffort, undefined)
  } finally {
    await harness.manager.stop()
  }
})

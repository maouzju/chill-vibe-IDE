import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import type { ChildProcess } from 'node:child_process'
import test from 'node:test'

import { ChatManager, type StreamEnvelope } from '../server/chat-manager.ts'
import { createGeminiDoneHandler } from '../server/gemini-session-usage.ts'
import type { ChatRequest } from '../shared/schema.ts'

const waitFor = async (predicate: () => boolean, message: string, timeoutMs = 2_000) => {
  const deadline = Date.now() + timeoutMs
  while (!predicate() && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
  assert.equal(predicate(), true, message)
}

test('stop kills a provider child that resolves after stop was requested', async (t) => {
  const workspacePath = await mkdtemp(path.join(os.tmpdir(), 'chill-vibe-stop-race-'))
  t.after(async () => {
    await rm(workspacePath, { recursive: true, force: true })
  })
  let resolveLaunch!: (child: ChildProcess) => void
  let killed = false
  let launchStarted = false
  const launchPromise = new Promise<ChildProcess>((resolve) => {
    resolveLaunch = resolve
  })
  const manager = new ChatManager({
    // 这条用例只关心"迟到的 child 仍被 kill"。不注入的话 startProvider 会先跑真实
    // git 快照，实测（2026-08-02）74ms~3.5s 波动，能吃掉下面 2s 的等待预算并假红。
    workspaceSnapshotter: async () => null,
    workspaceDiffer: async () => ({ files: [] }),
    providerLauncher: async (_, sink) => {
      sink.onAccount?.('selected')
      launchStarted = true
      return await launchPromise
    },
  })
  const request = {
    streamId: 'stop-before-child',
    provider: 'codex',
    prompt: 'test',
    workspacePath,
    attachments: [],
    model: '',
    reasoningEffort: 'max',
    thinkingEnabled: true,
    planMode: false,
    language: 'zh-CN',
    systemPrompt: '',
    modelPromptRules: [],
    crossProviderSkillReuseEnabled: true,
  } satisfies ChatRequest

  manager.createStream(request)
  // 停止落在「launcher 已被调用、child 还没回来」的窗口；更早（快照阶段）的停止根本不会启动，见下一条。
  await waitFor(() => launchStarted, 'provider launch should be in flight before stop')
  assert.equal(await manager.releaseAccount('selected', 'selected-home'), false)
  assert.equal(await manager.releaseAccount('other', 'other-home'), true)
  assert.equal(manager.stop('stop-before-child').stopped, true)
  resolveLaunch({
    kill: () => {
      killed = true
      return true
    },
  } as unknown as ChildProcess)
  const deadline = Date.now() + 2_000
  while (!killed && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 10))
  }

  assert.equal(killed, true)
  manager.closeAll()
})

// 2026-11-20 审查：发送后 git status 慢（本机单次最坏 6.9s），用户在快照阶段就点了停止。旧实现照样调用
// launcher：已取消的 prompt 被写进常驻 Claude 进程的原生转录，随后整个常驻进程（连同后台任务）被硬杀。
test('stop during the pre-launch workspace snapshot never launches the provider', async (t) => {
  const workspacePath = await mkdtemp(path.join(os.tmpdir(), 'chill-vibe-stop-snapshot-'))
  t.after(async () => {
    await rm(workspacePath, { recursive: true, force: true })
  })

  let snapshotStarted = false
  let releaseSnapshot!: () => void
  const snapshotGate = new Promise<void>((resolve) => {
    releaseSnapshot = resolve
  })
  let launchCount = 0
  let killed = false

  const manager = new ChatManager({
    workspaceSnapshotter: async () => {
      snapshotStarted = true
      await snapshotGate
      return null
    },
    workspaceDiffer: async () => ({ files: [] }),
    providerLauncher: async () => {
      launchCount += 1
      return {
        kill: () => {
          killed = true
          return true
        },
      } as unknown as ChildProcess
    },
  })
  t.after(() => manager.closeAll())

  const request = {
    streamId: 'stop-during-snapshot',
    cardId: 'card-stop-during-snapshot',
    provider: 'claude',
    prompt: 'test',
    workspacePath,
    attachments: [],
    model: '',
    reasoningEffort: 'max',
    thinkingEnabled: true,
    planMode: false,
    language: 'zh-CN',
    systemPrompt: '',
    modelPromptRules: [],
    crossProviderSkillReuseEnabled: true,
  } satisfies ChatRequest

  const events: StreamEnvelope[] = []
  manager.createStream(request)
  manager.subscribe('stop-during-snapshot', (payload) => {
    events.push(payload)
  })

  await waitFor(() => snapshotStarted, 'workspace snapshot should be in flight before stop')
  assert.equal(manager.stop('stop-during-snapshot').stopped, true)
  assert.equal(events.filter((item) => item.event === 'done').length, 1, 'stop still settles the stream immediately')

  releaseSnapshot()
  await new Promise((resolve) => setTimeout(resolve, 50))

  assert.equal(launchCount, 0, 'a stream stopped before launch must never reach the provider launcher')
  assert.equal(killed, false)
  assert.equal(events.filter((item) => item.event === 'done' || item.event === 'error').length, 1)
})

// 症状：turn 已 onDone、工作区 diff 还在 await 时用户点停止 → edits 改动卡被排在
// done 之后，renderer 的 onDone 已经 close 掉 EventSource，改动卡与文件清单整个丢失。
// 这里用一个手动 resolve 的 workspaceDiffer 把那个窗口钉死复现。
test('stop during an in-flight workspace diff keeps the edits activity ahead of done', async (t) => {
  const workspacePath = await mkdtemp(path.join(os.tmpdir(), 'chill-vibe-stop-diff-'))
  t.after(async () => {
    await rm(workspacePath, { recursive: true, force: true })
  })

  let releaseDiff!: () => void
  const diffGate = new Promise<void>((resolve) => {
    releaseDiff = resolve
  })
  let diffStarted = false
  let killed = false

  const manager = new ChatManager({
    workspaceSnapshotter: async () => ({}) as never,
    workspaceDiffer: async () => {
      diffStarted = true
      await diffGate
      return {
        files: [
          {
            path: 'server/chat-manager.ts',
            kind: 'modified' as const,
            addedLines: 3,
            removedLines: 1,
            patch: '@@ -1 +1 @@',
          },
        ],
      }
    },
    providerLauncher: async (_request, sink) => {
      // 回合已经真的结束了，只是收尾 diff 还没回来——这正是竞态窗口。
      sink.onDone({})
      return {
        kill: () => {
          killed = true
          return true
        },
      } as unknown as ChildProcess
    },
  })
  t.after(() => manager.closeAll())

  const request = {
    streamId: 'stop-during-workspace-diff',
    cardId: 'card-stop-during-workspace-diff',
    provider: 'codex',
    prompt: 'test',
    workspacePath,
    attachments: [],
    model: '',
    reasoningEffort: 'max',
    thinkingEnabled: true,
    planMode: false,
    language: 'zh-CN',
    systemPrompt: '',
    modelPromptRules: [],
    crossProviderSkillReuseEnabled: true,
  } satisfies ChatRequest

  const events: StreamEnvelope[] = []
  manager.createStream(request)
  manager.subscribe('stop-during-workspace-diff', (payload) => {
    events.push(payload)
  })

  await waitFor(() => diffStarted, 'workspace diff should be in flight before stop')

  const stopStartedAt = Date.now()
  const stopResult = manager.stop('stop-during-workspace-diff')
  const stopDurationMs = Date.now() - stopStartedAt

  // stop 必须仍然立即生效：同步返回 + 子进程已被 kill，不允许被 diff 拖住。
  assert.equal(stopResult.stopped, true)
  assert.ok(stopDurationMs < 200, `stop() must stay immediate, took ${stopDurationMs}ms`)
  assert.equal(killed, true, 'stop must kill the provider child immediately')
  // 终态被刻意推迟时必须把上限告诉渲染进程，否则它的本地兜底会抢跑。
  assert.ok(
    stopResult.settlingWithinMs > 0,
    'stop must report that the terminal envelope is deliberately deferred',
  )

  releaseDiff()

  await waitFor(
    () => events.some((item) => item.event === 'done'),
    'the stopped stream should still settle with a terminal done',
  )
  await new Promise((resolve) => setTimeout(resolve, 50))

  const doneIndex = events.findIndex((item) => item.event === 'done')
  const editsIndex = events.findIndex(
    (item) => item.event === 'activity' && (item.data as { kind?: string }).kind === 'edits',
  )

  assert.ok(editsIndex >= 0, 'the workspace edits activity must not be silently dropped')
  assert.ok(
    editsIndex < doneIndex,
    `edits activity must never arrive after done (edits=${editsIndex}, done=${doneIndex})`,
  )
  assert.equal(
    events.slice(doneIndex + 1).length,
    0,
    'no stream event may follow the terminal done envelope',
  )
})

// 症状：diff 比停止宽限期慢时，edits 改动卡照样被静默丢弃 —— 结果与修复前一模一样，
// 且没有任何日志。上一版把宽限期写死成 3s，而这个文件自己的注释记着真实 workspace
// diff 实测 74ms~3.5s，也就是说这个"兜底"落在正常耗时分布中间，正常波动就会触发。
// 根因：宽限定时器与 diff 完成是两个独立竞速，存在"diff 明明完成了、结果却被扔掉"的
// 窗口 —— 定时器回调先置 terminal，await 之后的 `!stream.terminal` 守卫随即挡掉 emit。
test('a workspace diff slower than the stop grace period still delivers its edits', async (t) => {
  const workspacePath = await mkdtemp(path.join(os.tmpdir(), 'chill-vibe-slow-diff-'))
  t.after(async () => {
    await rm(workspacePath, { recursive: true, force: true })
  })

  let diffStarted = false
  const manager = new ChatManager({
    workspaceSnapshotter: async () => ({}) as never,
    workspaceDiffer: async () => {
      diffStarted = true
      // 慢于旧的 3s 写死宽限期，但仍在真实 diff 的正常耗时范围内。
      await new Promise((resolve) => setTimeout(resolve, 3_200))
      return {
        files: [
          {
            path: 'server/chat-manager.ts',
            kind: 'modified' as const,
            addedLines: 3,
            removedLines: 1,
            patch: '@@ -1 +1 @@',
          },
        ],
      }
    },
    providerLauncher: async (_request, sink) => {
      sink.onDone({})
      return { kill: () => true } as unknown as ChildProcess
    },
  })
  t.after(() => manager.closeAll())

  const request = {
    streamId: 'stop-during-slow-workspace-diff',
    cardId: 'card-stop-during-slow-workspace-diff',
    provider: 'codex',
    prompt: 'test',
    workspacePath,
    attachments: [],
    model: '',
    reasoningEffort: 'max',
    thinkingEnabled: true,
    planMode: false,
    language: 'zh-CN',
    systemPrompt: '',
    modelPromptRules: [],
    crossProviderSkillReuseEnabled: true,
  } satisfies ChatRequest

  const events: StreamEnvelope[] = []
  manager.createStream(request)
  manager.subscribe('stop-during-slow-workspace-diff', (payload) => {
    events.push(payload)
  })

  await waitFor(() => diffStarted, 'workspace diff should be in flight before stop')
  manager.stop('stop-during-slow-workspace-diff')

  await waitFor(
    () => events.some((item) => item.event === 'done'),
    'the stopped stream should still settle with a terminal done',
    8_000,
  )
  await new Promise((resolve) => setTimeout(resolve, 100))

  const doneIndex = events.findIndex((item) => item.event === 'done')
  const editsIndex = events.findIndex(
    (item) => item.event === 'activity' && (item.data as { kind?: string }).kind === 'edits',
  )

  assert.ok(
    editsIndex >= 0,
    'a diff that completed must not have its edits thrown away just for being slow',
  )
  assert.ok(
    editsIndex < doneIndex,
    `edits activity must never arrive after done (edits=${editsIndex}, done=${doneIndex})`,
  )
})

// 硬超时那一侧的守卫：git 真的卡死时流仍然必须收尾，而且既然放弃了 diff，就绝不能
// 在 done 之后再冒出一条 edits —— "拿到结果"与"放弃"是同一个决策点的两个出口。
test('a wedged workspace diff still settles the stream and never emits edits after done', async (t) => {
  const workspacePath = await mkdtemp(path.join(os.tmpdir(), 'chill-vibe-wedged-diff-'))
  t.after(async () => {
    await rm(workspacePath, { recursive: true, force: true })
  })

  let diffStarted = false
  let releaseDiff!: () => void
  const diffGate = new Promise<void>((resolve) => {
    releaseDiff = resolve
  })

  const manager = new ChatManager({
    workspaceDiffTimeoutMs: 120,
    workspaceSnapshotter: async () => ({}) as never,
    workspaceDiffer: async () => {
      diffStarted = true
      await diffGate
      return {
        files: [
          {
            path: 'server/chat-manager.ts',
            kind: 'modified' as const,
            addedLines: 1,
            removedLines: 0,
            patch: '@@ -1 +1 @@',
          },
        ],
      }
    },
    providerLauncher: async (_request, sink) => {
      sink.onDone({})
      return { kill: () => true } as unknown as ChildProcess
    },
  })
  t.after(() => manager.closeAll())

  const request = {
    streamId: 'wedged-workspace-diff',
    cardId: 'card-wedged-workspace-diff',
    provider: 'codex',
    prompt: 'test',
    workspacePath,
    attachments: [],
    model: '',
    reasoningEffort: 'max',
    thinkingEnabled: true,
    planMode: false,
    language: 'zh-CN',
    systemPrompt: '',
    modelPromptRules: [],
    crossProviderSkillReuseEnabled: true,
  } satisfies ChatRequest

  const events: StreamEnvelope[] = []
  manager.createStream(request)
  manager.subscribe('wedged-workspace-diff', (payload) => {
    events.push(payload)
  })

  await waitFor(() => diffStarted, 'workspace diff should be in flight')

  // diff 永远不回来，流必须靠自己的硬超时收尾。
  await waitFor(
    () => events.some((item) => item.event === 'done'),
    'a wedged workspace diff must not leave the card stuck in streaming',
  )

  const doneIndex = events.findIndex((item) => item.event === 'done')
  assert.equal(
    events.slice(doneIndex + 1).length,
    0,
    'no stream event may follow the terminal done envelope',
  )

  // 迟到的 diff 结果必须被彻底丢弃，不能在 done 之后补一条 edits。
  releaseDiff()
  await new Promise((resolve) => setTimeout(resolve, 80))
  assert.equal(
    events.slice(doneIndex + 1).length,
    0,
    'a diff that lands after the give-up point must never emit anything',
  )
})

// 症状（2026-11-30 审查 54c4da2）：Gemini 回合结束后先等最长 1.5s 读 CLI 会话文件拿上下文占用，
// 才把 done 交给 chat-manager；这段空窗里流不是终态，用户点停止就直接按 stopped 收尾，
// 随后迟到的 onDone 被 stopRequested 挡掉，工作区改动卡和用量一起丢失。
test('stop while the Gemini context-usage read is pending still keeps the workspace edits', async (t) => {
  const workspacePath = await mkdtemp(path.join(os.tmpdir(), 'chill-vibe-gemini-usage-stop-'))
  t.after(async () => {
    await rm(workspacePath, { recursive: true, force: true })
  })

  let releaseUsage!: () => void
  const usageGate = new Promise<void>((resolve) => {
    releaseUsage = resolve
  })
  let releaseDiff!: () => void
  const diffGate = new Promise<void>((resolve) => {
    releaseDiff = resolve
  })
  let usageReadStarted = false

  const manager = new ChatManager({
    workspaceSnapshotter: async () => ({}) as never,
    workspaceDiffer: async () => {
      await diffGate
      return {
        files: [
          { path: 'src/app.ts', kind: 'modified' as const, addedLines: 1, removedLines: 0, patch: '@@ -1 +1 @@' },
        ],
      }
    },
    providerLauncher: async (_request, sink) => {
      const onDone = createGeminiDoneHandler({
        getSessionId: () => 'abcdef12-3456',
        readUsage: async () => {
          usageReadStarted = true
          await usageGate
          return { used: 1234, size: 1_048_576 }
        },
        onContextUsage: sink.onContextUsage,
        onDone: sink.onDone,
      })
      onDone({})
      return { kill: () => true } as unknown as ChildProcess
    },
  })
  t.after(() => manager.closeAll())

  const request = {
    streamId: 'gemini-usage-read-stop',
    cardId: 'card-gemini-usage-read-stop',
    provider: 'gemini',
    prompt: 'test',
    workspacePath,
    attachments: [],
    model: 'gemini-3.8-flash',
    reasoningEffort: 'auto',
    thinkingEnabled: true,
    planMode: false,
    language: 'zh-CN',
    systemPrompt: '',
    modelPromptRules: [],
    crossProviderSkillReuseEnabled: true,
  } satisfies ChatRequest

  const events: StreamEnvelope[] = []
  manager.createStream(request)
  manager.subscribe('gemini-usage-read-stop', (payload) => {
    events.push(payload)
  })

  await waitFor(() => usageReadStarted, 'the Gemini context-usage read should be in flight before stop')
  manager.stop('gemini-usage-read-stop')
  releaseUsage()
  await new Promise((resolve) => setTimeout(resolve, 20))
  releaseDiff()

  await waitFor(() => events.some((item) => item.event === 'done'), 'the stream should settle')
  await new Promise((resolve) => setTimeout(resolve, 50))

  const doneIndex = events.findIndex((item) => item.event === 'done')
  const editsIndex = events.findIndex(
    (item) => item.event === 'activity' && (item.data as { kind?: string }).kind === 'edits',
  )
  const usageIndex = events.findIndex((item) => item.event === 'context_usage')
  assert.ok(editsIndex >= 0 && editsIndex < doneIndex, `workspace edits must land before done (edits=${editsIndex}, done=${doneIndex})`)
  assert.ok(usageIndex >= 0 && usageIndex < doneIndex, `context usage read before the diff settles must not be dropped (usage=${usageIndex})`)
  assert.equal(events.slice(doneIndex + 1).length, 0, 'no stream event may follow the terminal done envelope')
})

// 症状（2026-11-30 用户再报「Gemini 上下文百分比依然不显示」）：真实状态里一张卡 5 个回合只有 1 个记到占用。
// 根因：读会话文件与收尾 diff 并行，diff 先结束就把 done 落地，之后才到的占用被终态守卫丢掉；
//   读文件要扫几十个项目目录、解析几 MB 的 JSON，经常比一次干净仓库的 diff 慢。
// 为什么不能换回「读完再交 done」：见上一条用例（停止会在空窗里按 stopped 收尾）。
//   所以让占用读取成为收尾窗口的一部分：done 照旧立刻交出，chat-manager 在同一个 await 里等 diff 和占用。
test('Gemini context usage that is slower than the workspace diff still lands before done', async (t) => {
  const workspacePath = await mkdtemp(path.join(os.tmpdir(), 'chill-vibe-gemini-usage-slow-'))
  t.after(async () => {
    await rm(workspacePath, { recursive: true, force: true })
  })

  const manager = new ChatManager({
    workspaceSnapshotter: async () => ({}) as never,
    workspaceDiffer: async () => ({ files: [] }),
    providerLauncher: async (_request, sink) => {
      const onDone = createGeminiDoneHandler({
        getSessionId: () => 'abcdef12-3456',
        readUsage: async () => {
          await new Promise((resolve) => setTimeout(resolve, 80))
          return { used: 4321, size: 1_048_576 }
        },
        onContextUsage: sink.onContextUsage,
        onDone: sink.onDone,
      })
      onDone({})
      return { kill: () => true } as unknown as ChildProcess
    },
  })
  t.after(() => manager.closeAll())

  const request = {
    streamId: 'gemini-usage-slower-than-diff',
    cardId: 'card-gemini-usage-slower-than-diff',
    provider: 'gemini',
    prompt: 'test',
    workspacePath,
    attachments: [],
    model: 'gemini-3.8-flash',
    reasoningEffort: 'auto',
    thinkingEnabled: true,
    planMode: false,
    language: 'zh-CN',
    systemPrompt: '',
    modelPromptRules: [],
    crossProviderSkillReuseEnabled: true,
  } satisfies ChatRequest

  const events: StreamEnvelope[] = []
  manager.createStream(request)
  manager.subscribe('gemini-usage-slower-than-diff', (payload) => {
    events.push(payload)
  })

  await waitFor(() => events.some((item) => item.event === 'done'), 'the stream should settle')
  await new Promise((resolve) => setTimeout(resolve, 50))

  const doneIndex = events.findIndex((item) => item.event === 'done')
  const usageIndex = events.findIndex((item) => item.event === 'context_usage')
  assert.ok(usageIndex >= 0 && usageIndex < doneIndex, `slow usage read must land before done (usage=${usageIndex}, done=${doneIndex})`)
})

// 症状（2026-12-09）：Gemini 回合中途报错或被停止时上下文 UI 消失（正常完成 150 次 0 缺失，停止/报错 30 次全部缺失）。
// 根因：之前只在 onDone 才读会话文件，onError 未传 pendingUsage，流式进行中也从不更新。
test('Gemini context usage on error lands before the terminal error envelope', async (t) => {
  const workspacePath = await mkdtemp(path.join(os.tmpdir(), 'chill-vibe-gemini-usage-error-'))
  t.after(async () => {
    await rm(workspacePath, { recursive: true, force: true })
  })

  const { createGeminiLiveUsageTracker } = await import('../server/gemini-session-usage.ts')

  const manager = new ChatManager({
    workspaceSnapshotter: async () => ({}) as never,
    workspaceDiffer: async () => ({ files: [] }),
    providerLauncher: async (_request, sink) => {
      const tracker = createGeminiLiveUsageTracker({
        getSessionId: () => 'abcdef12-9999',
        readUsage: async () => {
          await new Promise((resolve) => setTimeout(resolve, 60))
          return { used: 77_000, size: 1_048_576 }
        },
        onContextUsage: sink.onContextUsage,
        debounceMs: 500,
        minIntervalMs: 500,
      })
      // Simulate real mid-turn output followed by an API error before live timer fires.
      tracker.poke()
      sink.onDelta('partial output')
      const pendingUsage = tracker.flushForError()
      sink.onError('[API Error: 503 overloaded]', undefined, undefined, pendingUsage)
      return { kill: () => true } as unknown as ChildProcess
    },
  })
  t.after(() => manager.closeAll())

  const request = {
    streamId: 'gemini-usage-on-error',
    cardId: 'card-gemini-usage-on-error',
    provider: 'gemini',
    prompt: 'test',
    workspacePath,
    attachments: [],
    model: 'gemini-4-neon',
    reasoningEffort: 'auto',
    thinkingEnabled: true,
    planMode: false,
    language: 'zh-CN',
    systemPrompt: '',
    modelPromptRules: [],
    crossProviderSkillReuseEnabled: true,
  } satisfies ChatRequest

  const events: StreamEnvelope[] = []
  manager.createStream(request)
  manager.subscribe('gemini-usage-on-error', (payload) => {
    events.push(payload)
  })

  await waitFor(() => events.some((item) => item.event === 'error'), 'the stream should settle with error')
  await new Promise((resolve) => setTimeout(resolve, 40))

  const errorIndex = events.findIndex((item) => item.event === 'error')
  const usageIndex = events.findIndex((item) => item.event === 'context_usage')
  assert.ok(usageIndex >= 0 && usageIndex < errorIndex, `usage read on error must land before error (usage=${usageIndex}, error=${errorIndex})`)
  assert.deepEqual(events[usageIndex]!.data, { used: 77_000, size: 1_048_576 })
})

// 症状（2026-12-09 审计 P2-1）：用户在流式途中点停止，最后一次写入的 tokens 永远不显示。
// 根因：没有收尾 diff 时 stop() 同步落终态，provider 的 onDone/onError 补读被 stopRequested 挡掉。
// 修法：child 暴露 flushContextUsage，stop() 在终态前等它（有上限），让补读先于 done 落地。
test('stop defers the terminal done until the provider flushes the final context usage', async (t) => {
  const workspacePath = await mkdtemp(path.join(os.tmpdir(), 'chill-vibe-stop-flush-usage-'))
  t.after(async () => {
    await rm(workspacePath, { recursive: true, force: true })
  })

  let launched = false
  const manager = new ChatManager({
    workspaceSnapshotter: async () => null,
    workspaceDiffer: async () => ({ files: [] }),
    providerLauncher: async (_request, sink) => {
      launched = true
      return {
        kill: () => true,
        flushContextUsage: async () => {
          await Promise.resolve()
          sink.onContextUsage?.({ used: 123_456, size: 1_048_576 })
        },
      } as unknown as ChildProcess
    },
  })
  t.after(() => manager.closeAll())

  const request = {
    streamId: 'gemini-stop-flush-usage',
    cardId: 'card-gemini-stop-flush-usage',
    provider: 'gemini',
    prompt: 'test',
    workspacePath,
    attachments: [],
    model: 'gemini-4-neon',
    reasoningEffort: 'auto',
    thinkingEnabled: true,
    planMode: false,
    language: 'zh-CN',
    systemPrompt: '',
    modelPromptRules: [],
    crossProviderSkillReuseEnabled: true,
  } satisfies ChatRequest

  const events: StreamEnvelope[] = []
  manager.createStream(request)
  manager.subscribe('gemini-stop-flush-usage', (payload) => {
    events.push(payload)
  })

  await waitFor(() => launched, 'provider launcher should run')
  await new Promise((resolve) => setTimeout(resolve, 20))

  const result = manager.stop('gemini-stop-flush-usage')
  assert.equal(result.stopped, true)
  assert.ok(result.settlingWithinMs > 0, 'stop must defer the terminal so the flush can land first')

  await waitFor(() => events.some((item) => item.event === 'done'), 'the stream should settle')
  const doneIndex = events.findIndex((item) => item.event === 'done')
  const usageIndex = events.findIndex((item) => item.event === 'context_usage')
  assert.ok(usageIndex >= 0 && usageIndex < doneIndex, `flushed usage must land before done (usage=${usageIndex}, done=${doneIndex})`)
  assert.deepEqual(events[usageIndex]!.data, { used: 123_456, size: 1_048_576 })
})


import {
  isLiveStreamAgentStatus,
  type StreamAgentEntry,
  type StreamAgentsActivity,
  type StreamAgentStatus,
} from '../shared/schema.js'

const maxPreviewItems = 6
const maxPreviewGraphemes = 240

type JsonRecord = Record<string, unknown>

type TrackedAgent = StreamAgentEntry & {
  parentThreadId?: string
  previewOrder: string[]
  previewByItemId: Map<string, string>
}

export type CodexAgentTrackerUpdate = {
  handled: boolean
  activity?: StreamAgentsActivity
  releaseDeferredRootCompletion?: boolean
}

const isRecord = (value: unknown): value is JsonRecord =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const readString = (record: JsonRecord | null | undefined, key: string) => {
  const value = record?.[key]
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined
}

const readStringAny = (record: JsonRecord | null | undefined, keys: readonly string[]) => {
  for (const key of keys) {
    const value = readString(record, key)
    if (value) return value
  }
  return undefined
}

const readArrayAny = (record: JsonRecord | null | undefined, keys: readonly string[]) => {
  for (const key of keys) {
    const value = record?.[key]
    if (Array.isArray(value)) return value
  }
  return []
}

const readStringPreserveWhitespace = (record: JsonRecord | null | undefined, key: string) => {
  const value = record?.[key]
  return typeof value === 'string' ? value : undefined
}

const readRecord = (record: JsonRecord | null | undefined, key: string) => {
  const value = record?.[key]
  return isRecord(value) ? value : undefined
}

const normalizeWhitespace = (value: string) => value.split(/\s+/u).filter(Boolean).join(' ')

const graphemeSegmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' })

const truncateUnicode = (value: string, limit = maxPreviewGraphemes) =>
  [...graphemeSegmenter.segment(value)]
    .slice(0, limit)
    .map((entry) => entry.segment)
    .join('')

const boundedSummary = (value: string) => {
  const normalized = normalizeWhitespace(truncateUnicode(value))
  return normalized || null
}

const readItemType = (item: JsonRecord) => readString(item, 'type')

const readPathForUi = (value: unknown): string | undefined => {
  if (typeof value === 'string') {
    return value
  }
  if (!isRecord(value)) {
    return undefined
  }
  return readString(value, 'path') ?? readString(value, 'value') ?? readString(value, 'display')
}

export const summarizeCodexAgentActivityItem = (value: unknown): string | null => {
  if (!isRecord(value)) {
    return null
  }

  const itemType = readItemType(value)
  switch (itemType) {
    case 'agentMessage':
    case 'plan':
      return boundedSummary(readStringPreserveWhitespace(value, 'text') ?? '')
    case 'reasoning': {
      const summary = Array.isArray(value.summary)
        ? value.summary.filter((entry): entry is string => typeof entry === 'string')
        : []
      return boundedSummary(summary.at(-1) ?? '')
    }
    case 'commandExecution': {
      const command = boundedSummary(readStringPreserveWhitespace(value, 'command') ?? '')
      return command ? boundedSummary(`$ ${command}`) : null
    }
    case 'fileChange':
      return boundedSummary(`Updated ${Array.isArray(value.changes) ? value.changes.length : 0} file(s)`)
    case 'mcpToolCall': {
      const server = readString(value, 'server')
      const tool = readString(value, 'tool')
      return server && tool ? boundedSummary(`MCP ${server}/${tool}`) : null
    }
    case 'dynamicToolCall': {
      const namespace = readString(value, 'namespace')
      const tool = readString(value, 'tool')
      return tool ? boundedSummary(`Tool ${namespace ? `${namespace}/` : ''}${tool}`) : null
    }
    case 'collabAgentToolCall': {
      const tool = readString(value, 'tool')
      const actions: Record<string, string> = {
        spawnAgent: 'Spawned an agent',
        sendInput: 'Sent input to an agent',
        resumeAgent: 'Resumed an agent',
        wait: 'Waited for an agent',
        followupTask: 'Followed up',
        sendMessage: 'Sent message',
        interruptAgent: 'Interrupted',
        listAgents: 'Listed agents',
        closeAgent: 'Closed an agent',
      }
      return tool ? actions[tool] ?? null : null
    }
    case 'subAgentActivity': {
      const kind = readString(value, 'kind')
      const path = readString(value, 'agentPath')
      const actions: Record<string, string> = {
        started: 'Started',
        interacted: 'Contacted',
        interrupted: 'Interrupted',
        completed: 'Completed',
      }
      return kind && path && actions[kind] ? boundedSummary(`${actions[kind]} ${path}`) : null
    }
    case 'webSearch': {
      const query = readString(value, 'query') ?? readString(readRecord(value, 'item'), 'query')
      return query ? boundedSummary(`Web search: ${query}`) : null
    }
    case 'imageView': {
      const path = readPathForUi(value.path)
      return path ? boundedSummary(`Viewed ${path}`) : null
    }
    case 'imageGeneration':
      return 'Generated an image'
    case 'enteredReviewMode':
      return 'Entered review mode'
    case 'exitedReviewMode':
      return 'Exited review mode'
    case 'contextCompaction':
      return 'Compacted context'
    case 'userMessage':
    case 'hookPrompt':
    case 'sleep':
    default:
      return null
  }
}

const isRunningStatus = (status: StreamAgentStatus) => isLiveStreamAgentStatus(status)

const mapTurnStatus = (turn: JsonRecord | undefined): StreamAgentStatus => {
  switch (readString(turn, 'status')) {
    case 'failed':
      return 'errored'
    case 'interrupted':
      return 'interrupted'
    case 'inProgress':
      return 'running'
    case 'completed':
    default:
      return 'completed'
  }
}

const mapThreadStatus = (status: JsonRecord | undefined): StreamAgentStatus => {
  switch (readString(status, 'type')) {
    case 'active':
      return 'running'
    case 'systemError':
      return 'errored'
    case 'notLoaded':
      return 'shutdown'
    case 'idle':
    default:
      return 'completed'
  }
}

export const createCodexAgentStatusTracker = ({
  rootThreadId: initialRootThreadId,
}: {
  rootThreadId?: string | null
} = {}) => {
  let rootThreadId = initialRootThreadId?.trim() || null
  let rootCompletionDeferred = false
  const order: string[] = []
  const agents = new Map<string, TrackedAgent>()
  const spawnModels = new Map<string, { model?: string; reasoningEffort?: string }>()
  const earlyChildStatus = new Map<string, StreamAgentStatus>()

  const ensureAgent = (
    threadId: string,
    patch: Partial<Pick<TrackedAgent, 'nickname' | 'role' | 'path' | 'parentThreadId' | 'status' | 'model' | 'reasoningEffort'>> = {},
  ) => {
    let agent = agents.get(threadId)
    if (!agent) {
      order.push(threadId)
      agent = {
        threadId,
        status: 'pendingInit',
        previewOrder: [],
        previewByItemId: new Map(),
        ...spawnModels.get(threadId),
      }
      agents.set(threadId, agent)
    }

    if (patch.nickname) agent.nickname = patch.nickname
    if (patch.role) agent.role = patch.role
    if (patch.path) agent.path = patch.path
    if (patch.parentThreadId) agent.parentThreadId = patch.parentThreadId
    if (patch.model) agent.model = patch.model
    if (patch.reasoningEffort) agent.reasoningEffort = patch.reasoningEffort
    if (patch.status) agent.status = patch.status
    return agent
  }

  const publicAgent = (agent: TrackedAgent): StreamAgentEntry => ({
    threadId: agent.threadId,
    ...(agent.nickname ? { nickname: agent.nickname } : {}),
    ...(agent.role ? { role: agent.role } : {}),
    ...(agent.path ? { path: agent.path } : {}),
    ...(agent.model ? { model: agent.model } : {}),
    ...(agent.reasoningEffort ? { reasoningEffort: agent.reasoningEffort } : {}),
    status: agent.status,
    ...(agent.message !== undefined ? { message: agent.message } : {}),
    activity: agent.previewOrder
      .map((itemId) => agent.previewByItemId.get(itemId))
      .filter((entry): entry is string => Boolean(entry)),
  })

  const snapshot = (): StreamAgentsActivity => ({
    itemId: `agent-status:${rootThreadId ?? 'pending'}`,
    kind: 'agents',
    status: 'completed',
    view: 'status',
    agents: order
      .map((threadId) => agents.get(threadId))
      // 症状：长程会话刚调度子 Agent 时，面板会误报“没有正在运行的子智能体”。
      // 根因：2026-08-04 实测 thread/started 先给昵称/角色，canonical path 要等后续 subAgentActivity；旧过滤提前隐藏了它。
      // 不等待 path 再展示，渲染器已有 nickname/role/threadId 回退，符合 codex-multi-agent-ui SPEC。
      .filter((agent): agent is TrackedAgent =>
        agent !== undefined && isRunningStatus(agent.status))
      .map(publicAgent),
  })

  const hasRunningAgents = () =>
    order.some((threadId) => {
      const agent = agents.get(threadId)
      return Boolean(agent && isRunningStatus(agent.status))
    })

  // 发送方是否是目标线程的后代（子/孙/...）。先走 parentThreadId 链；孙线程若没收到
  // thread/started（拿不到 parentThreadId），退化为 canonical path 前缀判定。
  const isDescendantOf = (senderThreadId: string, targetThreadId: string, targetPath?: string) => {
    const seen = new Set<string>()
    let cursor: string | undefined = agents.get(senderThreadId)?.parentThreadId
    while (cursor && !seen.has(cursor)) {
      if (cursor === targetThreadId) return true
      seen.add(cursor)
      cursor = agents.get(cursor)?.parentThreadId
    }
    const senderPath = agents.get(senderThreadId)?.path
    const parentPath = targetPath ?? agents.get(targetThreadId)?.path
    return Boolean(senderPath && parentPath && senderPath.startsWith(`${parentPath}/`))
  }

  const clearRetryPreviewForAgent = (agent: TrackedAgent) => {
    if (!agent.previewByItemId.delete('__retry__')) return
    agent.previewOrder = agent.previewOrder.filter((candidate) => candidate !== '__retry__')
  }

  // 运行结束（done / error / 硬上限）时把仍在跑的条目收成给定终态，让快照清空面板。
  // 这里不发明"已完成"：默认 interrupted，只有调用方确知回合正常结束才传 completed。
  const settleRunningAgents = (status: StreamAgentStatus = 'interrupted'): StreamAgentsActivity => {
    for (const agent of agents.values()) {
      if (isRunningStatus(agent.status)) {
        agent.status = status
        clearRetryPreviewForAgent(agent)
      }
    }
    rootCompletionDeferred = false
    return snapshot()
  }

  const updatePreview = (agent: TrackedAgent, item: JsonRecord) => {
    const itemId = readString(item, 'id')
    const summary = summarizeCodexAgentActivityItem(item)
    if (!itemId || !summary) {
      return false
    }

    agent.previewOrder = agent.previewOrder.filter((candidate) => candidate !== itemId)
    agent.previewOrder.push(itemId)
    agent.previewByItemId.set(itemId, summary)
    while (agent.previewOrder.length > maxPreviewItems) {
      const removed = agent.previewOrder.shift()
      if (removed) agent.previewByItemId.delete(removed)
    }
    return true
  }

  const settleUpdate = (handled: boolean, changed: boolean): CodexAgentTrackerUpdate => {
    const releaseDeferredRootCompletion = rootCompletionDeferred && !hasRunningAgents()
    if (releaseDeferredRootCompletion) {
      rootCompletionDeferred = false
    }
    return {
      handled,
      ...(changed ? { activity: snapshot() } : {}),
      ...(releaseDeferredRootCompletion ? { releaseDeferredRootCompletion: true } : {}),
    }
  }

  const handleNotification = (value: unknown): CodexAgentTrackerUpdate => {
    if (!isRecord(value)) {
      return { handled: false }
    }

    const method = readString(value, 'method')
    const params = readRecord(value, 'params')
    if (!method || !params) {
      return { handled: false }
    }

    if (method === 'thread/started') {
      const thread = readRecord(params, 'thread')
      const threadId = readString(thread, 'id')
      const parentThreadId = readString(thread, 'parentThreadId')
      if (!threadId) {
        return { handled: false }
      }

      if (!parentThreadId) {
        rootThreadId ??= threadId
        return { handled: false }
      }

      if (parentThreadId !== rootThreadId && !agents.has(parentThreadId)) {
        return { handled: false }
      }

      const status = readRecord(thread, 'status')
      const early = earlyChildStatus.get(threadId)
      // 子线程的终态可能先于 thread/started 到达；不要让初始 active 元数据把它重新标成 running。
      ensureAgent(threadId, {
        parentThreadId,
        nickname: readString(thread, 'agentNickname'),
        role: readString(thread, 'agentRole'),
        // app-server v2 的 Thread 自带 model / reasoningEffort（含继承父模型的情况），
        // 是子 agent 实际模型的唯一权威来源（SPEC subagent-model-badge）。
        model: readString(thread, 'model'),
        reasoningEffort: readString(thread, 'reasoningEffort'),
        status: early ?? (status ? mapThreadStatus(status) : 'pendingInit'),
      })
      earlyChildStatus.delete(threadId)
      return settleUpdate(true, true)
    }

    const sourceThreadId = readString(params, 'threadId')
    const item = readRecord(params, 'item')
    const itemType = item ? readItemType(item) : undefined

    // 症状：Codex 子 agent 面板只有路径和"运行中"，看不到派的是什么模型（2026-09-25，v0.20.27）。
    // 根因：模型原来只从 thread/started 读，实测子 agent 常只经 subAgentActivity 入表；
    //   而父线程的 collabAgentToolCall(spawnAgent) 自带 model/reasoningEffort（spawn_agent 参数原样）。
    // 为什么不删 thread/started 那路：它反映继承父模型的情况，两路都是权威来源，谁先到都记下。
    if (item && itemType === 'collabAgentToolCall' && readString(item, 'tool') === 'spawnAgent') {
      const model = readString(item, 'model')
      const reasoningEffort = readStringAny(item, ['reasoningEffort', 'reasoning_effort'])
      const receivers = readArrayAny(item, ['receiverThreadIds', 'receiver_thread_ids'])
      let changed = false
      // 症状：Codex 子 agent 跑着，沉底面板却从不出现，只剩派生卡永远写"待启动"（2026-10-01）。
      // 根因：CLI 0.156.1 实测不再给子线程发 thread/started，也不发 subAgentActivity，只有父线程的
      //   collabAgentToolCall(spawnAgent, receiverThreadIds / receiver_thread_ids) + 子线程自己的 turn/thread 通知，
      //   旧代码只靠前两者建表，子 agent 永远进不了 agents，快照永远为空。
      // 为什么不删旧路径：老 CLI 仍走 thread/started，两路并存，谁先到都登记。
      // 子线程通知可能先于本条到达（那时还不在表里），所以用 earlyChildStatus 回放终态，避免卡成 running。
      const registerFromSpawn = readString(item, 'status') === 'completed'
      const senderThreadId = readStringAny(item, ['senderThreadId', 'sender_thread_id']) ?? sourceThreadId
      for (const receiver of receivers) {
        if (typeof receiver !== 'string' || !receiver) continue
        if (model || reasoningEffort) spawnModels.set(receiver, { model, reasoningEffort })
        const known = agents.get(receiver)
        if (known) {
          if (model || reasoningEffort) {
            ensureAgent(receiver, { model, reasoningEffort })
            changed = true
          }
        } else if (registerFromSpawn) {
          const early = earlyChildStatus.get(receiver)
          ensureAgent(receiver, {
            model,
            reasoningEffort,
            ...(senderThreadId ? { parentThreadId: senderThreadId } : {}),
            ...(early ? { status: early } : {}),
          })
          earlyChildStatus.delete(receiver)
          changed = true
        }
      }
      if (changed) {
        return settleUpdate(sourceThreadId !== rootThreadId, true)
      }
    }

    if (item && itemType === 'subAgentActivity') {
      const agentThreadId = readString(item, 'agentThreadId')
      const path = readString(item, 'agentPath')
      const kind = readString(item, 'kind')
      if (!agentThreadId) {
        return { handled: sourceThreadId !== rootThreadId }
      }

      if (
        sourceThreadId &&
        sourceThreadId !== rootThreadId &&
        !agents.has(sourceThreadId)
      ) {
        return { handled: true }
      }

      // 症状：Codex 派了子 agent 的回合，卡片在子 agent 回报后再也不显示任何命令/最终回复，
      //   转满 30 分钟硬上限才静默结束；用户追问"怎么说"模型答"我的意思是已经修好了"。
      // 根因：2026-09-02 实测 codex 0.144.1，子线程给父线程发消息时 app-server 从子线程视角推
      //   subAgentActivity{agentThreadId: <root>, agentPath: "/root", kind: "interacted"}；旧代码
      //   无条件 ensureAgent 把根线程登记成 running 子 agent，之后 agents.get(root) 命中，根线程
      //   的 item/*、agentMessage/delta、turn/completed 全部 handled:true 被吞（pitfall #355）。
      // 为什么不改成"只信 sourceThreadId === root 的 subAgentActivity"：嵌套子 agent 的
      //   started/interacted 只从子线程视角发，那样会丢掉整棵嵌套树。这里只把"目标是根线程"
      //   的交互归到发送方子 agent 的预览里，根线程本身永远不入表。
      const targetsRoot = agentThreadId === rootThreadId || path === '/root'
      if (targetsRoot) {
        const sender = sourceThreadId ? agents.get(sourceThreadId) : undefined
        return settleUpdate(sourceThreadId !== rootThreadId, sender ? updatePreview(sender, item) : false)
      }

      // 症状：/root/skills_logic 已完成，面板却一直显示它"运行中"并堆满 "Contacted /root/skills_logic"，
      //   根线程 task_complete 后卡片再转 30 分钟硬上限才结束（2026-09-12 实测 codex 0.153.4，
      //   run-duration 8364872ms = 原生 17:01:49 完成 + 1_800_000ms）。
      // 根因：#355 只挡了"目标是根线程"的回报；孙线程给父线程 send_message 时 app-server 同样从
      //   发送方视角推 subAgentActivity{agentThreadId: <父>, agentPath: <父路径>, kind: 'interacted'}，
      //   旧代码把它当成"父被联系 → 父在跑"重新 ensureAgent(running)。父线程 idle 时收到消息并不会
      //   开新回合（子 rollout 16:07 task_complete 之后再无 task_started），这条 running 永远等不到终态。
      // 为什么不按 kind==='interacted' 一律不复活：父 → 子 的 followup_task/send_message 是真的
      //   让子线程开新回合（同日 root → /root/visual_ui 15:45:17 → 子 task_started 15:45:17.977），
      //   只有"发送方是目标的后代"这个方向才是纯回报。判定用 parentThreadId 链，退化用 canonical
      //   path 前缀（孙线程没有 thread/started 时拿不到 parentThreadId）。见 pitfall #370。
      const senderReportsUpward =
        kind === 'interacted' &&
        sourceThreadId !== undefined &&
        sourceThreadId !== rootThreadId &&
        isDescendantOf(sourceThreadId, agentThreadId, path)
      if (senderReportsUpward) {
        const sender = agents.get(sourceThreadId)
        return settleUpdate(true, sender ? updatePreview(sender, item) : false)
      }

      const agent = ensureAgent(agentThreadId, {
        path,
        // 症状：主任务已答完，卡片仍等待一个已结束的子任务（2026-09-06 实证）。
        // Codex 0.153.4 增加 completed；不能再把所有非 interrupted 活动都视为 running。
        // 复用现有完成收敛，不缩短真实子任务的等待上限；见 codex-multi-agent-ui SPEC。
        status: kind === 'completed' ? 'completed' : kind === 'interrupted' ? 'interrupted' : 'running',
      })
      updatePreview(agent, item)
      return settleUpdate(sourceThreadId !== rootThreadId, true)
    }

    const isNonRootThread = Boolean(sourceThreadId && rootThreadId && sourceThreadId !== rootThreadId)
    const trackedAgent = sourceThreadId ? agents.get(sourceThreadId) : undefined
    if (!trackedAgent) {
      if (isNonRootThread && sourceThreadId) {
        if (method === 'turn/completed') {
          earlyChildStatus.set(sourceThreadId, mapTurnStatus(readRecord(params, 'turn')))
        } else if (method === 'thread/status/changed') {
          earlyChildStatus.set(sourceThreadId, mapThreadStatus(readRecord(params, 'status')))
        } else if (method === 'thread/closed') {
          earlyChildStatus.set(sourceThreadId, 'shutdown')
        } else if (method === 'turn/started') {
          earlyChildStatus.set(sourceThreadId, 'running')
        } else if (method === 'error') {
          earlyChildStatus.set(sourceThreadId, params.willRetry === true ? 'reconnecting' : 'errored')
        }
      }
      return { handled: isNonRootThread }
    }
    const agent = trackedAgent

    const clearRetryPreview = () => clearRetryPreviewForAgent(agent)

    switch (method) {
      case 'turn/started':
        clearRetryPreview()
        agent.status = 'running'
        return settleUpdate(true, true)
      case 'turn/completed': {
        clearRetryPreview()
        const turn = readRecord(params, 'turn')
        agent.status = mapTurnStatus(turn)
        agent.message = readString(readRecord(turn, 'error'), 'message') ?? null
        return settleUpdate(true, true)
      }
      case 'thread/status/changed':
        clearRetryPreview()
        agent.status = mapThreadStatus(readRecord(params, 'status'))
        return settleUpdate(true, true)
      case 'thread/closed':
        clearRetryPreview()
        agent.status = 'shutdown'
        return settleUpdate(true, true)
      case 'error': {
        const errorObj = readRecord(params, 'error')
        const headline = readString(errorObj, 'message') ?? readString(params, 'message')
        const details = readString(errorObj, 'additionalDetails') ?? readString(params, 'additionalDetails')
        if (params.willRetry === true) {
          agent.status = 'reconnecting'
          const retryLine = boundedSummary(
            headline && details && details !== headline
              ? `${headline} · ${details}`
              : (headline ?? details ?? 'Reconnecting...'),
          )
          if (retryLine) {
            agent.previewOrder = agent.previewOrder.filter((candidate) => candidate !== '__retry__')
            agent.previewOrder.push('__retry__')
            agent.previewByItemId.set('__retry__', retryLine)
            while (agent.previewOrder.length > maxPreviewItems) {
              const removed = agent.previewOrder.shift()
              if (removed) agent.previewByItemId.delete(removed)
            }
          }
          return settleUpdate(true, true)
        }
        clearRetryPreview()
        agent.status = 'errored'
        agent.message = details ?? headline ?? null
        return settleUpdate(true, true)
      }
      case 'item/started':
      case 'item/completed': {
        const wasReconnecting = agent.status === 'reconnecting'
        if (wasReconnecting) clearRetryPreview()
        agent.status = 'running'
        const previewChanged = item ? updatePreview(agent, item) : false
        return settleUpdate(true, wasReconnecting || previewChanged)
      }
      default:
        return { handled: true }
    }
  }

  return {
    handleNotification,
    snapshot,
    hasRunningAgents,
    settleRunningAgents,
    setRootThreadId(threadId: string) {
      if (threadId.trim()) rootThreadId = threadId.trim()
    },
    getRootThreadId: () => rootThreadId,
    getAgent: (threadId: string) => {
      const agent = agents.get(threadId)
      return agent ? publicAgent(agent) : undefined
    },
    isChildThread: (threadId: string | null | undefined) => Boolean(threadId && agents.has(threadId)),
    markRootTurnStarted() {
      rootCompletionDeferred = false
    },
    markRootTurnCompleted: (): 'finish' | 'defer' => {
      if (!hasRunningAgents()) {
        rootCompletionDeferred = false
        return 'finish'
      }
      rootCompletionDeferred = true
      return 'defer'
    },
  }
}

export type CodexAgentStatusTracker = ReturnType<typeof createCodexAgentStatusTracker>

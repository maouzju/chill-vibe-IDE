import { randomUUID } from 'node:crypto'
import { z } from 'zod'

import { MODEL_OPTIONS, isModelPickerOptionVisible } from '../shared/models.js'
import { getDefaultReasoningEffortForModel, getReasoningOptionsForModel } from '../shared/reasoning.js'
import type { ChatRequest, Provider, StreamAgentEntry, StreamAgentsActivity } from '../shared/schema.js'
import { buildSystemPromptForModel } from '../shared/system-prompt.js'
import type { StreamSink } from './providers.js'

// Each slot is a full CLI process, not a lightweight native agent thread.
const maxConcurrent = 8
const taskSchema = z.strictObject({
  model: z.string().trim().min(1).max(120).describe('Exact target model ID from the list'),
  prompt: z.string().trim().min(1).max(12000).describe('Self-contained task; no parent conversation is forwarded'),
  name: z.string().trim().min(1).max(80).optional(),
  reasoning_effort: z.string().trim().min(1).max(20).optional(),
})
const delegateSchema = z.strictObject({ tasks: z.array(taskSchema).min(1).max(maxConcurrent) })
const waitSchema = z.strictObject({ batchId: z.string().min(1).max(64) })
const models = MODEL_OPTIONS.filter(o => o.model && !o.usesConfiguredDefault && isModelPickerOptionVisible(o))
const key = (s: string) => s.toLowerCase().replace(/[\s_-]/g, '')
type Task = z.infer<typeof taskSchema>

export type ChildLauncher = (request: ChatRequest, sink: StreamSink) => Promise<{ kill(): boolean } | null>

export const canDelegate = (request: ChatRequest) =>
  Boolean(request.cardId?.trim()) && !request.readOnly && !request.planMode && !request.disableSubagents &&
  !request.adminAccess && !request.origin && request.networkAccessEnabled !== false &&
  request.approvalPolicy !== 'on-request' && (!request.sandboxMode || request.sandboxMode === 'danger-full-access') &&
  !(request.provider === 'codex' && request.agentOutsideWorkspaceWriteEnabled === false)

const catalogFor = (provider: Provider) =>
  [...new Set(models.map(o => o.provider))].filter(p => p !== provider)
    .map(p => p + ': ' + models.filter(o => o.provider === p).map(o => o.model).join(', ')).join('; ')

export const delegationInstruction = (parent: ChatRequest) => {
  const list = catalogFor(parent.provider)
  const en = parent.language === 'en'
  const search = { claude: 'ToolSearch', codex: 'ALL_TOOLS / tool_search', gemini: '' }[parent.provider]
  const lookup = !search ? '' : en ? ' If deferred, find chill_vibe_agents with ' + search + '.'
    : ' 工具未列出时，用 ' + search + ' 搜 chill_vibe_agents。'
  return (en
    ? 'Native agents only cover this provider. When the user or project requests a different provider, use chill_vibe_agents.delegate with tasks: [{model, prompt}] in parallel. Never substitute another model. Only send necessary task context. If running, repeat chill_vibe_agents.wait with batchId until done. Check each result for errors. Targets: '
    : '原生子代理工具只管同一类模型。用户或项目要求跨类型派发时，用 chill_vibe_agents 的 delegate，参数 tasks: [{model, prompt}]，可一次并行多项。按指定型号派发，不能擅自替换。只传必要的任务信息。返回 running 就用 batchId 调同一服务的 wait，等到结束再逐项核对错误。可选目标：'
  ) + list + (en ? '.' : '。') + lookup
}

const childRequest = (parent: ChatRequest, task: Task): ChatRequest => {
  const matches = models.filter(o => [o.model, o.label, ...(o.aliases ?? [])].some(s => key(s) === key(task.model)))
  if (matches.length !== 1 || matches[0].provider === parent.provider) {
    throw new Error('Use native agents for the same provider. Cross-provider targets: ' + catalogFor(parent.provider))
  }
  const { model, provider } = matches[0]
  const reasoningEffort = task.reasoning_effort ?? getDefaultReasoningEffortForModel(provider, model)
  const efforts = getReasoningOptionsForModel(provider, model).map(o => o.value).filter(v => v !== 'ultracode')
  if (!efforts.some(e => e === reasoningEffort)) throw new Error(model + ' reasoning_effort: ' + efforts.join(', '))
  // Allowlist, not {...parent}: session/profile IDs, privileged MCPs and archives belong to the parent.
  return {
    provider, model, reasoningEffort, thinkingEnabled: true, planMode: false, disableSubagents: true,
    prompt: task.prompt, workspacePath: parent.workspacePath, attachments: [], language: parent.language,
    systemPrompt: buildSystemPromptForModel(parent.systemPrompt, model, parent.modelPromptRules),
    modelPromptRules: parent.modelPromptRules, crossProviderSkillReuseEnabled: parent.crossProviderSkillReuseEnabled,
    agentOutsideWorkspaceWriteEnabled: parent.agentOutsideWorkspaceWriteEnabled,
    codexDestructiveCommandProtectionEnabled: parent.codexDestructiveCommandProtectionEnabled,
    attackPatternProtectionEnabled: parent.attackPatternProtectionEnabled,
    codexIsolatedHomeEnabled: parent.codexIsolatedHomeEnabled ?? true, memoryBudget: parent.memoryBudget,
  }
}

// The renderer shows only the latest status snapshot. Keep one publisher even when
// a native Workflow and delegated CLIs are running side by side.
export const createAgentPanel = (publish: (activity: StreamAgentsActivity) => void) => {
  let native: StreamAgentsActivity | undefined
  let delegated: StreamAgentEntry[] = []
  const emit = (base: StreamAgentsActivity) => publish(delegated.length
    ? { ...base, agents: [...base.agents, ...delegated] }
    : base)
  return {
    native(activity: StreamAgentsActivity) {
      native = activity
      emit(activity)
    },
    delegated(agents: StreamAgentEntry[], itemId: string) {
      delegated = agents
      emit(native ?? { kind: 'agents', view: 'status', status: 'completed', itemId, agents: [] })
      if (!agents.some(a => a.status === 'running')) delegated = []
    },
  }
}

export type AgentPanel = ReturnType<typeof createAgentPanel>
type Outcome = { model: string; provider: Provider; answer?: string; error?: string }
type Job = { entry: StreamAgentEntry; stop: () => void }
const limit = (text: string, n: number) => text.length > n ? '…[truncated]\n' + text.slice(-n) : text
const childError = (error: unknown) => limit(String(error || 'Child CLI failed')
  .replace(/\b(?:authorization|x-api-key|[\w-]*(?:api[_-]?key|auth[_-]?token))["']?\s*[:=][^\r\n]*/gi, '[redacted]')
  .replace(/\b(?:Bearer\s+|sk-)[\w./+=-]+/gi, '[redacted]'), 1000)

export const createDelegations = (
  parent: ChatRequest, launch: ChildLauncher, publish: (entries: StreamAgentEntry[]) => void,
  { waitMs = 40_000, concurrency = maxConcurrent } = {},
) => {
  const jobs = new Set<Job>()
  const batches = new Map<string, Promise<Outcome[]>>()
  let disposed = false
  const update = () => publish([...jobs].map(j => j.entry))
  const start = (request: ChatRequest, task: Task, answerLimit: number) => new Promise<Outcome>(resolve => {
    const { model, provider } = request
    let child: Awaited<ReturnType<ChildLauncher>> = null
    let stopped = false
    const job: Job = {
      entry: {
        threadId: 'delegate:' + randomUUID(), model, role: provider, reasoningEffort: request.reasoningEffort,
        nickname: task.name || request.prompt.replace(/\s+/g, ' ').slice(0, 64), status: 'running', startedAt: Date.now(),
      },
      stop: () => finish({ error: 'Interrupted' }, true),
    }
    const finish = (result: Pick<Outcome, 'answer' | 'error'>, cancel = false) => {
      if (job.entry.status !== 'running') return
      clearTimeout(timeout)
      stopped = cancel
      job.entry = { ...job.entry, status: cancel ? 'interrupted' : result.error ? 'errored' : 'completed' }
      if (cancel) child?.kill()
      child = null
      update()
      resolve({ model, provider, ...result })
    }
    const timeout = setTimeout(() => finish({ error: 'Child CLI timed out' }, true), 30 * 60_000)
    timeout.unref()
    jobs.add(job)
    update()
    let text = ''
    let item: string | undefined
    // Claude assigns one ID per text block, not per answer. Keep siblings
    // together, but never mix progress from an earlier assistant message.
    const blocks = new Map<string, string>()
    let trimmed = false
    const record = (content: string, id: string | undefined, snapshot: boolean) => {
      const message = provider === 'claude' && id ? /^(.+):text:\d+$/.exec(id)?.[1] : undefined
      if (!message || !id) {
        if (snapshot || (id && item !== id)) text = ''
        if (id || snapshot) item = id
        text = limit(text + content, answerLimit)
        return
      }
      if (message !== item) {
        if (snapshot && !content) return
        blocks.clear()
        trimmed = false
        item = message
      }
      if (snapshot && !content) blocks.delete(id)
      else blocks.set(id, limit((snapshot ? '' : blocks.get(id) ?? '') + content, answerLimit))
      text = [...blocks.values()].join('\n')
      while (text.length > answerLimit && blocks.size > 1) {
        trimmed = true
        const first = blocks.keys().next().value!
        const value = blocks.get(first)!
        const excess = text.length - answerLimit
        if (value.length <= excess) blocks.delete(first)
        else blocks.set(first, value.slice(excess))
        text = [...blocks.values()].join('\n')
      }
      if (trimmed && text && !text.startsWith('…[truncated]\n')) text = '…[truncated]\n' + text
    }
    const fail = (error: unknown) => finish({ error: childError(error) })
    const tools = new Set<string>()
    // Codex emits both deltas and the full final item. Claude can retract an
    // empty block. Never concatenate the final snapshot onto its own deltas.
    void launch(request, {
      onSession() {}, onLog() {},
      onActivity(activity) {
        if (job.entry.status !== 'running') return
        timeout.refresh()
        if (activity.kind !== 'command' && activity.kind !== 'edits' && activity.kind !== 'tool') return
        if (tools.has(activity.itemId)) return
        tools.add(activity.itemId)
        job.entry = { ...job.entry, usage: { toolUses: tools.size } }
        update()
      },
      onDelta(delta, itemId) {
        if (job.entry.status !== 'running') return
        timeout.refresh()
        record(delta, itemId, false)
      },
      onAssistantMessage(message) {
        record(message.content, message.itemId, true)
      },
      onError: fail,
      onDone(payload) {
        const reason = payload?.turnStopReason
        if (payload?.completion === 'background-pending' || (reason && reason !== 'end_turn')) {
          fail(reason ?? 'Non-terminal child turn')
        } else if (!text.trim()) fail('Child CLI returned no answer')
        else finish({ answer: text.trim() })
      },
    }).then(handle => {
      if (stopped) handle?.kill()
      else if (!handle) fail('Child CLI did not start')
      else if (job.entry.status === 'running') child = handle
    }).catch(fail)
  })
  const wait = async (batchId: string) => {
    const batch = batches.get(batchId)
    if (!batch) throw new Error('Unknown batchId for this turn')
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      const results = await Promise.race([batch, new Promise<null>(resolve => {
        timer = setTimeout(() => resolve(null), waitMs)
      })])
      return results ? { status: 'done', batchId, results } : { status: 'running', batchId }
    } finally {
      clearTimeout(timer)
    }
  }
  return {
    tools: [
      {
        name: 'delegate', description: 'Run independent tasks via other local CLIs. If running, call wait; never resubmit. Targets: ' + catalogFor(parent.provider),
        inputSchema: z.toJSONSchema(delegateSchema),
      },
      {
        name: 'wait', description: 'Wait for a running delegate batch. Repeat while running. Returns results in task order.',
        inputSchema: z.toJSONSchema(waitSchema),
      },
    ],
    async call(name: string, args: unknown) {
      if (disposed) throw new Error('Parent turn ended')
      if (name === 'wait') return wait(waitSchema.parse(args).batchId)
      if (name !== 'delegate') throw new Error('Unknown tool')
      const { tasks } = delegateSchema.parse(args)
      const requests = tasks.map(task => childRequest(parent, task))
      const active = [...jobs].filter(j => j.entry.status === 'running')
      const cap = Math.min(maxConcurrent, concurrency)
      if (active.length + tasks.length > cap) throw new Error('Concurrent CLI limit: ' + cap + '. Wait or use a smaller batch.')
      if (jobs.size + tasks.length > 64) throw new Error('Delegation limit reached for this turn')
      const id = randomUUID()
      const perAnswer = Math.floor(16000 / tasks.length)
      batches.set(id, Promise.all(requests.map((req, i) => start(req, tasks[i], perAnswer))))
      return wait(id)
    },
    dispose() {
      disposed = true
      for (const job of jobs) job.stop()
      jobs.clear()
      batches.clear()
    },
  }
}

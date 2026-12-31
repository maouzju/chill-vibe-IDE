import crypto from 'node:crypto'
import { createReadStream } from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import type { AddressInfo } from 'node:net'

import { MODEL_OPTIONS, isModelPickerOptionVisible } from '../shared/models.js'
import { getReasoningOptionsForModel } from '../shared/reasoning.js'
import { getChatMessageAttachments } from '../shared/chat-attachments.js'
import {
  attachmentUploadRequestSchema,
  remoteMonitorCommandSchema,
  type RemoteMonitorCommand,
} from '../shared/schema.js'
import type { AttachmentUploadRequest, ChatMessage, ImageAttachment, Provider, ProviderTurnUsage } from '../shared/schema.js'
import type { ActiveStreamView, ChatStreamTapEvent } from './chat-stream-tap.js'
import { compactSessionHistoryMessagesForTransfer } from './session-history-compaction.js'
import { readFile } from 'node:fs/promises'
import { serveChatResource, type ResourceCard } from './remote-chat-resource.js'
import { renderRemoteMonitorPage } from './remote-monitor-page.js'

// 手机远程监工模式：主进程内的 HTTP/SSE 服务。手机浏览器扫码打开后实时
// 镜像所有会话的流式输出与改动卡；V2 起支持有限的写命令（发需求/停止/
// 建 tab/调模型），但命令一律经 dispatchCommand 转发给渲染进程复用电脑端
// 同一条 handler 路径执行 —— 本服务自身仍不直接改任何 state。
export type RemoteMonitorCardSnapshot = {
  id: string
  title: string
  provider: string
  model: string
  status: string
  streamId?: string
  lastMessagePreview?: string
  // 落库转录的指纹（条数 + 最后一条的 id 与长度）：页面发现它变了就重新拉历史。
  revision?: string
  reasoningEffort?: string
  modelOptions?: Array<{ provider: Provider; model: string; label: string }>
  reasoningOptions?: Array<{ value: string; label: string }>
  // 只有派发链接的快照才带：这张卡是不是本链接开的。页面据此给不给「关闭会话」。
  closable?: boolean
}

export type RemoteMonitorSnapshot = {
  appearance?: { theme: string; fontFamily: string; fontScale: number; lineHeightScale: number }
  generatedAt: number
  columns: Array<{
    id: string
    title: string
    provider?: string
    cards: RemoteMonitorCardSnapshot[]
  }>
  // 只有派发链接的快照才带：页面据此显示项目名、知道自己看到的是哪个范围。
  // closedCardIds = 这条链接建过、后来被主机关掉的会话：页面据此告诉对方「已被主机关闭」，
  // 而不是让会话凭空消失。
  scope?: { kind: 'dispatch'; projectName: string; access: 'own' | 'project'; closedCardIds: string[] }
}

// 手机详情页的历史转录条目：落库消息经 transfer 压缩后的轻量映射。
// activity 就是持久化的 StreamActivity 形状，手机页面 renderActivity 直接吃。
export type RemoteMonitorHistoryEntry = {
  id: string
  role: string
  content: string
  streamGap?: number
  itemId?: string
  kind?: string
  activity?: unknown
  // 这条消息带的图片；页面用 GET /api/attachment?id= 取图。
  attachments?: ImageAttachment[]
}

export type RemoteMonitorDeps = {
  loadResourceCard?: (cardId: string) => Promise<ResourceCard | null>
  snapshotDir?: string
  loadSnapshot: () => Promise<RemoteMonitorSnapshot>
  // 返回 null 表示卡不存在（HTTP 层回 404）。
  loadCardHistory: (cardId: string) => Promise<RemoteMonitorHistoryEntry[] | null>
  tapStreams: (listener: (event: ChatStreamTapEvent) => void) => () => void
  listActiveStreams: () => ActiveStreamView[]
  // 把手机写命令递给渲染进程执行；返回 false 表示当前没有任何渲染窗口
  // 能接收（HTTP 层回 503 让手机端稍后重试）。
  // 允许返回 Promise：宿主把后端搬进 utilityProcess 后，"哪个窗口收下了"
  // 只有主进程知道，投递结果只能异步回来（同步实现继续原样可用）。
  dispatchCommand: (command: RemoteMonitorCommand) => boolean | Promise<boolean>
  // 远程页面贴图：存进主机的附件目录 / 按 id 找回文件路径。缺省 = 这台宿主不支持贴图（端点回 404）。
  storeAttachment?: (request: AttachmentUploadRequest) => Promise<ImageAttachment>
  resolveAttachmentPath?: (attachmentId: string) => Promise<string>
  // 链接落盘（2026-12-02 起链接一直有效到主机手动作废）。缺省 = 只在内存里，重启即失效。
  persistence?: RemoteMonitorPersistence
}

// 盘上记录：令牌、链接和归属。运行期信息（在线连接、上传登记、列成员缓存）不入盘。
export type PersistedRemoteLink = {
  id: string
  token: string
  columnId: string
  projectName: string
  access: 'own' | 'project'
  createdAt: number
  cardIds: string[]
  closedCardIds: string[]
  selfClosedCardIds: string[]
  // 对方用量（A5，2026-12-03 追加）。旧记录没有这两项，按 0 / 没用过恢复。
  usageTokens?: number
  lastActiveAt?: number | null
}

export type PersistedRemoteLinks = {
  version: 1
  port: number | null
  ownerToken: string | null
  links: PersistedRemoteLink[]
}

export type RemoteMonitorPersistence = {
  load: () => Promise<PersistedRemoteLinks | null>
  save: (data: PersistedRemoteLinks) => Promise<void>
}

// 「被关掉的会话」只用来回 410 / 提示对方，旧的没必要永远留着。
const maxPersistedClosedCardIds = 200

export type RemoteMonitorRuntimeInfo = {
  url: string
  port: number
  token: string
  // True when no LAN IPv4 could be resolved and the advertised URL fell back
  // to a loopback address (reachable from this machine only).
  lanFallback: boolean
}

export type RemoteMonitorStatus = {
  running: boolean
  url?: string
  port?: number
  clientCount: number
}

// 快照来源是 loadStateForRenderer() 的轻量渲染态；这里再压一层，只留卡片
// 元信息 + 最后一条对话文本的前 200 字符 —— 绝不把整段转录发去手机
// （pitfall 183：任何全量转录出程序边界的路径都是事故源）。
type SnapshotSourceCard = {
  id: string
  title: string
  provider: string
  model: string
  status: string
  streamId?: string
  reasoningEffort?: string
  messages: Array<{ id?: string; role: string; content: string; meta?: Record<string, string> }>
}

// AppState 的 column.cards 是 Record<cardId, card>，不是数组。
type SnapshotSourceState = {
  settings?: RemoteMonitorSnapshot['appearance']
  columns: Array<{
    id: string
    title: string
    provider?: string
    workspacePath?: string
    cards: Record<string, SnapshotSourceCard>
  }>
}

// 与电脑端 WorkspaceColumn 的 workspaceLabel 同源：列头显示 workspacePath
// 最后一段目录名；没设路径时退回创建时的 column.title。
const columnDisplayTitle = (column: { title: string; workspacePath?: string }) =>
  column.workspacePath?.split(/[/\\]/).filter(Boolean).at(-1) ?? column.title

const previewMaxChars = 200

// 上下文快满时 App 替用户发的 /compact（以及 CLI 自己压缩时补的边界）在电脑端是隐藏
// 消息，只显示一行 system 日志；手机的历史和预览同口径，不把它当成用户说的话。
// 与 src/components/chat-card-compaction.ts 的 isHiddenCompactBoundaryMessage 同一判定，
// 服务端编译范围不含 src，这里照写字面量（先例：compacted-card-history.ts）。
const isHiddenCompactBoundaryMessage = (message: {
  role: string
  meta?: Record<string, string>
}) => message.role === 'user' && message.meta?.compactHidden === 'true'

// 手机端的模型/档位选择器数据在服务端算好随快照下发，过滤逻辑与电脑端
// 选择器同源（picker-visible 模型 + 模型感知档位，如 Fable 5 无 auto）。
const buildCardPickerOptions = (provider: string, model: string) => {
  const typedProvider = provider as Provider

  return {
    modelOptions: MODEL_OPTIONS
      .filter((option) => isModelPickerOptionVisible(option))
      .map((option) => ({
        provider: option.provider,
        model: option.model,
        label: option.label,
      })),
    reasoningOptions: getReasoningOptionsForModel(typedProvider, model, 'zh-CN').map((option) => ({
      value: option.value,
      label: option.label,
    })),
  }
}

// 新建会话带来的模型/档位与手机端选择器同源校验：模型必须是选择器里看得到的（空串 = provider 默认），
// 档位必须是该模型的合法档位。模型不认识 → 整组丢；只有档位不认识 → 只丢档位。
const sanitizeAddTabModelPick = (command: {
  provider?: Provider
  model?: string
  reasoningEffort?: string
}): { provider?: Provider; model?: string; reasoningEffort?: string } => {
  const { provider, model, reasoningEffort } = command
  if (!provider || model === undefined) {
    return {}
  }
  const modelKnown =
    model === '' ||
    MODEL_OPTIONS.some(
      (option) => option.provider === provider && option.model === model && isModelPickerOptionVisible(option),
    )
  if (!modelKnown) {
    return {}
  }
  const effortKnown =
    reasoningEffort !== undefined &&
    getReasoningOptionsForModel(provider, model).some((option) => option.value === reasoningEffort)
  return { provider, model, ...(effortKnown ? { reasoningEffort } : {}) }
}

const appearanceOf = ({ settings }: SnapshotSourceState) => settings && ({
  theme: settings.theme, fontFamily: settings.fontFamily, fontScale: settings.fontScale, lineHeightScale: settings.lineHeightScale,
})

export const buildRemoteMonitorSnapshot = (state: SnapshotSourceState): RemoteMonitorSnapshot => ({
  appearance: appearanceOf(state),
  generatedAt: Date.now(),
  columns: state.columns.map((column) => ({
    id: column.id,
    title: columnDisplayTitle(column),
    provider: column.provider,
    cards: Object.values(column.cards).map((card) => {
      const lastConversationMessage = card.messages.findLast(
        (message) =>
          (message.role === 'assistant' || message.role === 'user') &&
          !isHiddenCompactBoundaryMessage(message) &&
          message.content.trim().length > 0,
      )

      return {
        id: card.id,
        title: card.title,
        provider: card.provider,
        model: card.model,
        status: card.status,
        streamId: card.streamId,
        revision: `${card.messages.length}:${card.messages.at(-1)?.id ?? ''}:${card.messages.at(-1)?.content.length ?? 0}`,
        reasoningEffort: card.reasoningEffort,
        ...buildCardPickerOptions(card.provider, card.model),
        lastMessagePreview: lastConversationMessage
          ? lastConversationMessage.content.slice(0, previewMaxChars)
          : undefined,
      }
    }),
  })),
})

// 主机状态里「手机页看得见」的部分的指纹：变了才推 state 事件让页面重拉快照。
// 正在跑的卡只记用户消息条数（电脑端插话）——助手输出的增长已由实时流推送，
// 不为它反复让手机整份重拉。
export const buildRemoteMonitorStateFingerprint = (state: SnapshotSourceState) =>
  JSON.stringify(
    [appearanceOf(state), state.columns.map((column) => {
      const cards = Object.values(column.cards).map((card) => {
        const last = card.messages.at(-1)
        const progress =
          card.status === 'streaming'
            ? `u${card.messages.filter((message) => message.role === 'user').length}`
            : `${card.messages.length}:${last?.id ?? ''}:${last?.content.length ?? 0}`
        return [card.id, card.title, card.status, card.model, card.reasoningEffort ?? '', card.streamId ?? '', progress]
      })
      return [column.id, columnDisplayTitle(column), ...cards]
    })],
  )

// 历史转录出门前统一走 session-history-compaction 的 transfer 压缩（消息数
// 上限 + command/structuredData 字段级截断），再映射成手机端可直接渲染的
// 轻量条目 —— 与快照同一条红线：绝不把全量转录发出程序边界（pitfall 183）。
// 隐藏的 /compact 要在压缩之前滤掉，否则它白占条数上限的名额。
export const buildRemoteMonitorCardHistory = (
  messages: ChatMessage[],
): RemoteMonitorHistoryEntry[] =>
  compactSessionHistoryMessagesForTransfer(
    messages.filter((message) => !isHiddenCompactBoundaryMessage(message)),
  )
    .map((message) => {
      let activity: unknown
      if (message.meta?.structuredData) {
        try {
          activity = JSON.parse(message.meta.structuredData)
        } catch {
          activity = undefined
        }
      }

      const attachments = getChatMessageAttachments(message)
      const gap = Number(message.meta?.streamGap)

      return {
        id: message.id,
        role: message.role,
        content: message.content,
        ...(Number.isSafeInteger(gap) && gap > 0 ? { streamGap: gap } : {}),
        itemId: message.meta?.itemId,
        kind: message.meta?.kind,
        activity,
        ...(attachments.length > 0 ? { attachments } : {}),
      }
    })
    // 只有图没有字的消息也要留下。
    .filter((entry) => entry.content.trim().length > 0 || entry.activity !== undefined || entry.attachments !== undefined)

const maxActionBodyBytes = 64 * 1024
// 单张图上限 10MB（server/attachments.ts），base64 后约 13.4MB，留出 JSON 外壳的余量。
const maxAttachmentBodyBytes = 15 * 1024 * 1024
// 一条派发链接最多登记这么多张上传：防止对方把主机磁盘当网盘灌。数值是实现时定的，可调。
const maxUploadsPerLink = 300

const attachmentContentTypes: Record<string, string> = {
  'image/png': 'image/png',
  'image/jpeg': 'image/jpeg',
  'image/webp': 'image/webp',
  'image/gif': 'image/gif',
}

const readRequestBody = (request: http.IncomingMessage, maxBytes = maxActionBodyBytes) =>
  new Promise<string>((resolve, reject) => {
    const chunks: Buffer[] = []
    let total = 0

    request.on('data', (chunk: Buffer) => {
      total += chunk.length
      if (total > maxBytes) {
        reject(new Error('Request body too large.'))
        request.destroy()
        return
      }
      chunks.push(chunk)
    })
    request.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
    request.on('error', reject)
  })

const defaultPort = 8791
const sseHeartbeatIntervalMs = 15_000
// 主机落盘很密（流式期间每次交状态都落）：state 事件合并后最多这么久推一次。
const stateChangeBroadcastDelayMs = 400
// 症状：手机锁屏 / 浏览器切后台后连接不断、只是不读，电脑上所有会话的流式事件在本进程里无限堆积。
// 根因：2026-11-20 审查。response.write 的返回值没人看，内核缓冲满后数据全留在 socket 的用户态写队列，
//   要等 TCP 自己超时才释放（实测一个不读的连接能攒下 96MB 还挂着）。
// 不做「超限就跳过这条事件、连接留着」：手机端会缺中间一段还以为是连续的；断开后 EventSource
//   2 秒自动重连，由 backlog 重放补齐。
const maxSsePendingBytes = 8 * 1024 * 1024

const resolvePreferredPort = (requested?: number) => {
  if (typeof requested === 'number' && Number.isInteger(requested) && requested >= 0) {
    return requested
  }

  const fromEnv = Number.parseInt(process.env.CHILL_VIBE_REMOTE_MONITOR_PORT ?? '', 10)
  if (Number.isInteger(fromEnv) && fromEnv > 0 && fromEnv < 65_536) {
    return fromEnv
  }

  return defaultPort
}

type LanCandidateEntry = { family: string; internal: boolean; address: string }

// 给非 internal IPv4 地址打分挑"手机真能连上"的那一个：
// 家用/办公私有段优先，Clash/VPN 的 TUN 虚拟段（198.18.0.0/15）和
// link-local（169.254.0.0/16）垫底——它们在 os.networkInterfaces() 里
// 常排在真网卡前面，实测会让二维码指向手机根本路由不到的地址。
const scoreLanAddress = (address: string) => {
  if (address.startsWith('192.168.')) {
    return 4
  }
  if (address.startsWith('10.')) {
    return 3
  }
  const octets = address.split('.')
  const second = Number.parseInt(octets[1] ?? '', 10)
  if (octets[0] === '172' && second >= 16 && second <= 31) {
    return 2
  }
  if (address.startsWith('169.254.') || address.startsWith('198.18.') || address.startsWith('198.19.')) {
    return 0
  }
  return 1
}

export const pickLanIPv4 = (
  interfaces: Record<string, LanCandidateEntry[] | undefined>,
): string | null => {
  let best: { address: string; score: number } | null = null

  for (const entries of Object.values(interfaces)) {
    for (const entry of entries ?? []) {
      if (entry.family !== 'IPv4' || entry.internal) {
        continue
      }

      const score = scoreLanAddress(entry.address)
      if (!best || score > best.score) {
        best = { address: entry.address, score }
      }
    }
  }

  return best?.address ?? null
}

export const resolveLanIPv4 = () => pickLanIPv4(os.networkInterfaces())

const isTokenValid = (candidate: string | null, expected: string) => {
  if (!candidate || candidate.length !== expected.length) {
    return false
  }

  return crypto.timingSafeEqual(Buffer.from(candidate), Buffer.from(expected))
}

const listenOnce = (server: http.Server, port: number, host: string) =>
  new Promise<void>((resolve, reject) => {
    const onError = (error: Error) => {
      server.removeListener('listening', onListening)
      reject(error)
    }
    const onListening = () => {
      server.removeListener('error', onError)
      resolve()
    }

    server.once('error', onError)
    server.once('listening', onListening)
    server.listen(port, host)
  })

// ── 局域网远程派发（docs/specs/lan-remote-dispatch）──────────────────────────
// 同一个服务上的第二类令牌：范围限定在一个项目（工作区列）里。默认 own = 只看得到、
// 只碰得到本链接自己创建的会话；project = 放开到该项目的全部会话。
export type RemoteDispatchAccess = 'own' | 'project'

export type RemoteDispatchLinkInfo = {
  id: string
  columnId: string
  projectName: string
  url: string
  access: RemoteDispatchAccess
  createdAt: number
  cardCount: number
  clientCount: number
  // 本链接开的会话累计烧了多少 token、最近一次有动静是什么时候（null = 还没人用过）。
  usageTokens: number
  lastActiveAt: number | null
  lanFallback: boolean
}

type DispatchLink = {
  id: string
  token: string
  columnId: string
  projectName: string
  access: RemoteDispatchAccess
  createdAt: number
  // 本链接创建的卡。卡 id 由服务端生成，所以归属不依赖任何客户端自报的信息。
  cardIds: Set<string>
  // 本链接的卡里，确实在主机上出现过的那些 —— 「出现过又没了」才算被主机关掉；刚建、主机还没
  // 来得及建卡的不算。两个来源各记各的，不能混：渲染进程交来的最新状态比落盘早一拍，拿前者
  // 见过的卡去对后者，会把还没落盘的新会话误判成已关闭。
  seenLiveCardIds: Set<string>
  seenSavedCardIds: Set<string>
  // 本链接建过、已被主机关掉的会话。
  closedCardIds: Set<string>
  // 对方自己关掉的会话：不算「被主机关闭」，但落盘态跟上之前同样不能再发给对方。
  selfClosedCardIds: Set<string>
  // 最近一次快照里绑定列的全部卡，只在 project 权限下用来判定范围。
  columnCardIds: Set<string>
  // 这条链接能读的主机图片：只有经历史接口下发过的消息里的图才进来，权限收回时清空。
  viewableAttachmentIds: Set<string>
  uploadCount: number
  // 对方用量（A5）：本链接开的会话每跑完一轮把 done.usage 加进来；对方发命令 / 会话有输出都算活跃。
  usageTokens: number
  lastActiveAt: number | null
  // 判定为「不在绑定列」的卡 → 判定时间。快照来自落盘态，可能比渲染进程晚一拍，
  // 所以否定结论只缓存一小会儿，不做永久否定（否则主机刚建的会话永远推不过去）。
  foreignCardIds: Map<string, number>
  clients: Set<http.ServerResponse>
  deferredEvents: ChatStreamTapEvent[]
  flushScheduled: boolean
  refreshing: Promise<void> | null
}

type AccessScope = { kind: 'owner' } | { kind: 'dispatch'; link: DispatchLink }

// 一回合的 token：输入 + 输出 + 缓存读写，与统计卡同一口径（src/stats-card-metrics.ts）。
// 没有分项时退回 used（Claude 的 used 本来就是这四项之和）。
const readTurnTokens = (usage: ProviderTurnUsage | undefined): number => {
  if (!usage) {
    return 0
  }
  const parts = [usage.inputTokens, usage.outputTokens, usage.cacheReadTokens, usage.cacheCreationTokens]
  const total = parts.some((part) => typeof part === 'number')
    ? parts.reduce<number>((sum, part) => sum + (typeof part === 'number' && Number.isFinite(part) && part > 0 ? part : 0), 0)
    : usage.used
  return typeof total === 'number' && Number.isFinite(total) && total > 0 ? total : 0
}

const foreignCardTtlMs = 15_000
const maxDeferredDispatchEvents = 2_000

const writeJson = (response: http.ServerResponse, status: number, body: unknown, headers?: http.OutgoingHttpHeaders) => {
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', ...headers })
  response.end(JSON.stringify(body))
}

export const createRemoteMonitorManager = (deps: RemoteMonitorDeps) => {
  let server: http.Server | null = null
  let ensuring: Promise<void> | null = null
  let listening: { port: number; advertisedHost: string; lanFallback: boolean } | null = null
  let untap: (() => void) | null = null
  // 手机监工的全权令牌；null = 监工没开（服务可能仍为派发链接开着）。
  let ownerToken: string | null = null
  let runtimeInfo: RemoteMonitorRuntimeInfo | null = null
  const links = new Map<string, DispatchLink>()
  // SSE 连接 → 它所属的派发链接；null = 全权（手机监工）连接。
  const sseClients = new Map<http.ServerResponse, DispatchLink | null>()
  const heartbeatTimers = new Map<http.ServerResponse, ReturnType<typeof setInterval>>()
  // 刚连上时的 backlog 重放是同步一口气写完的，可以远大于上限；这部分排空之前不算进「慢」。
  const sseReplayPendingBytes = new WeakMap<http.ServerResponse, number>()
  // 经本服务上传的图 → 是谁传的（null = 全权链接）。发消息时附件只认这里登记过、且是自己传的：
  // 附件 id 就是主机附件目录里的文件名，不能让对方凭一个猜来的 id 把主机的图塞进自己的消息再读回去。
  const uploads = new Map<string, { attachment: ImageAttachment; link: DispatchLink | null }>()
  // 宿主有没有把渲染进程的最新卡片名单喂进来过（noteHostCards）。喂过就不必为了确认
  // 「这张卡还在不在」再去整份读盘。
  let hostFeedsCards = false
  // ── 链接落盘（docs/specs/lan-remote-dispatch 2026-12-02 追加）──────────────
  // 症状：每次重启应用 / 换新包，对方打开链接就是「链接已失效」，得找主机重新要一条。
  // 根因：令牌和链接只活在内存（2026-12-01 版有意如此），用户 12-02 明确要求改成永久链接。
  // 注意：stop()（应用退出）只关服务、不改盘；只有停止监工 / 作废链接才把令牌从盘上去掉。
  let lastPort: number | null = null
  let restoring: Promise<void> | null = null
  // 症状：盘上有派发链接，启动恢复失败（端口被系统保留等）后手动开启监工，链接被 links: [] 覆盖、永久丢失。
  // 根因：恢复失败时内存里没有这些链接，任何一次写盘都会用空快照整份覆盖。这里一旦恢复失败就冻结写盘，直到下次启动恢复成功。
  let keepSavedRecord = false
  let saveChain: Promise<void> = Promise.resolve()
  // 症状：2026-12-02 用户——远程网页更新不及时，有时要刷新才看到最新状态。
  // 根因：页面只在收到流事件时重拉快照；电脑端新建 / 关会话、改名、换模型、跑着时插话
  //   只落盘不起新流，页面收不到任何事件。改为主机落盘后、看得见的内容变了就推 state。
  // 必须在落盘之后推：快照接口读的是盘，早推一拍手机拉到的还是旧的。
  let lastStateFingerprint: string | null = null
  let stateBroadcastTimer: ReturnType<typeof setTimeout> | null = null

  const snapshotForDisk = (): PersistedRemoteLinks => ({
    version: 1,
    port: listening?.port ?? lastPort,
    ownerToken,
    links: [...links.values()].map((link) => ({
      id: link.id,
      token: link.token,
      columnId: link.columnId,
      projectName: link.projectName,
      access: link.access,
      createdAt: link.createdAt,
      cardIds: [...link.cardIds],
      closedCardIds: [...link.closedCardIds].slice(-maxPersistedClosedCardIds),
      selfClosedCardIds: [...link.selfClosedCardIds].slice(-maxPersistedClosedCardIds),
      usageTokens: link.usageTokens,
      lastActiveAt: link.lastActiveAt,
    })),
  })

  // 调用当下就取快照（之后 links.clear() 也不影响这次要写的内容），按顺序串行写，后写覆盖先写。
  const persistLinks = () => {
    const persistence = deps.persistence
    if (!persistence || keepSavedRecord) {
      return
    }
    const data = snapshotForDisk()
    saveChain = saveChain.then(() => persistence.save(data)).catch(() => undefined)
  }

  const formatStreamEvent = (event: ChatStreamTapEvent) => {
    const payload = {
      streamId: event.streamId,
      cardId: event.cardId,
      // 只有 App 自己发起的回合才有；JSON.stringify 会省掉 undefined，普通回合不多键。
      origin: event.origin,
      event: event.envelope.event,
      data: event.envelope.data,
    }
    return `event: stream\ndata: ${JSON.stringify(payload)}\n\n`
  }

  const closeSseClient = (response: http.ServerResponse) => {
    const timer = heartbeatTimers.get(response)
    if (timer) {
      clearInterval(timer)
      heartbeatTimers.delete(response)
    }
    sseClients.get(response)?.clients.delete(response)
    sseClients.delete(response)
  }

  /** Live writes only (tap events, heartbeats). Severs the client once its unread backlog passes the cap. */
  const writeLiveSseChunk = (response: http.ServerResponse, chunk: string) => {
    const allowedPendingBytes = maxSsePendingBytes + (sseReplayPendingBytes.get(response) ?? 0)
    if (response.writableLength > allowedPendingBytes) {
      closeSseClient(response)
      response.destroy()
      return
    }

    response.write(chunk)
  }

  const resolveAccess = (candidate: string | null): AccessScope | null => {
    if (ownerToken && isTokenValid(candidate, ownerToken)) {
      return { kind: 'owner' }
    }
    for (const link of links.values()) {
      if (isTokenValid(candidate, link.token)) {
        return { kind: 'dispatch', link }
      }
    }
    return null
  }

  const buildUrl = (pathname: string, token: string) =>
    `http://${listening?.advertisedHost ?? '127.0.0.1'}:${listening?.port ?? 0}${pathname}?token=${token}`

  const describeLink = (link: DispatchLink): RemoteDispatchLinkInfo => ({
    id: link.id,
    columnId: link.columnId,
    projectName: link.projectName,
    url: buildUrl(`/p/${encodeURIComponent(link.projectName)}`, link.token),
    access: link.access,
    createdAt: link.createdAt,
    cardCount: link.cardIds.size,
    clientCount: link.clients.size,
    usageTokens: link.usageTokens,
    lastActiveAt: link.lastActiveAt,
    lanFallback: listening?.lanFallback ?? false,
  })

  // ── 派发范围判定 ──────────────────────────────────────────────────────────
  // 症状：主机关掉了对方经链接开的会话，对方接着发消息，页面照样提示「已发送」，两边都没反应。
  // 根因：2026-12-01 用户现场 —— 卡的归属只进不出，关掉的卡仍被当成「本链接的会话」放行，
  //       命令转给渲染进程后因为找不到卡被静默丢掉。
  // 被否决：让渲染进程回执「执行了没有」—— 写命令是广播给所有窗口的，没有单一应答方。
  const reconcileOwnCards = (link: DispatchLink, presentCardIds: ReadonlySet<string>, seen: Set<string>) => {
    let closedAny = false
    for (const cardId of [...link.cardIds]) {
      if (presentCardIds.has(cardId)) {
        seen.add(cardId)
      } else if (seen.has(cardId)) {
        link.cardIds.delete(cardId)
        link.closedCardIds.add(cardId)
        closedAny = true
      }
    }
    if (closedAny) {
      persistLinks()
    }
    return closedAny
  }

  const applyColumnMembers = (link: DispatchLink, snapshot: RemoteMonitorSnapshot) => {
    const column = snapshot.columns.find((entry) => entry.id === link.columnId)
    link.columnCardIds = new Set(column?.cards.map((card) => card.id) ?? [])
    reconcileOwnCards(
      link,
      new Set(snapshot.columns.flatMap((entry) => entry.cards.map((card) => card.id))),
      link.seenSavedCardIds,
    )

    const now = Date.now()
    for (const [cardId, judgedAt] of link.foreignCardIds) {
      if (link.columnCardIds.has(cardId) || now - judgedAt >= foreignCardTtlMs) {
        link.foreignCardIds.delete(cardId)
      }
    }
  }

  const refreshColumnMembers = (link: DispatchLink): Promise<void> => {
    if (!link.refreshing) {
      link.refreshing = deps
        .loadSnapshot()
        .then((snapshot) => applyColumnMembers(link, snapshot))
        .catch(() => undefined)
        .finally(() => {
          link.refreshing = null
        })
    }
    return link.refreshing
  }

  const cardVerdict = (link: DispatchLink, cardId: string): 'allow' | 'deny' | 'unknown' => {
    // 对方自己关掉的卡：主机落盘态还没去掉它时，project 权限下也不能再放行（否则 202 却被静默丢掉）。
    if (link.selfClosedCardIds.has(cardId)) {
      return 'deny'
    }
    if (link.cardIds.has(cardId)) {
      return 'allow'
    }
    if (link.access !== 'project') {
      return 'deny'
    }
    if (link.columnCardIds.has(cardId)) {
      return 'allow'
    }
    const judgedAt = link.foreignCardIds.get(cardId)
    if (judgedAt !== undefined && Date.now() - judgedAt < foreignCardTtlMs) {
      return 'deny'
    }
    return 'unknown'
  }

  const isCardInScope = async (link: DispatchLink, cardId: string) => {
    let verdict = cardVerdict(link, cardId)
    if (verdict === 'unknown') {
      await refreshColumnMembers(link)
      verdict = cardVerdict(link, cardId)
      if (verdict === 'unknown') {
        link.foreignCardIds.set(cardId, Date.now())
      }
    }
    return verdict === 'allow'
  }

  const scopeSnapshot = (link: DispatchLink, snapshot: RemoteMonitorSnapshot): RemoteMonitorSnapshot => {
    const column = snapshot.columns.find((entry) => entry.id === link.columnId)
    return {
      generatedAt: snapshot.generatedAt,
      appearance: snapshot.appearance,
      columns: column
        ? [
            {
              ...column,
              // 刚关掉的卡在落盘态里还会多留一拍，project 权限下也不再发给对方。
              cards: (link.access === 'project'
                ? column.cards.filter(
                    (card) => !link.closedCardIds.has(card.id) && !link.selfClosedCardIds.has(card.id),
                  )
                : column.cards.filter((card) => link.cardIds.has(card.id))
              ).map((card) => ({ ...card, closable: link.cardIds.has(card.id) })),
            },
          ]
        : [],
      scope: {
        kind: 'dispatch',
        projectName: link.projectName,
        access: link.access,
        closedCardIds: [...link.closedCardIds],
      },
    }
  }

  const deliverToLink = (link: DispatchLink, event: ChatStreamTapEvent) => {
    const chunk = formatStreamEvent(event)
    for (const client of [...link.clients]) {
      writeLiveSseChunk(client, chunk)
    }
  }

  // 症状：放开权限后，主机新建的会话在对方页面上缺开头几条事件，或者前后颠倒。
  // 根因：2026-12-01 设计时确认 —— 「这张卡在不在绑定的项目里」只有快照知道，而快照是异步的。
  // 所以未知卡的事件一律先挂起，刷新列成员后按到达顺序统一放行或丢弃；同一张卡在结论出来
  // 之前的所有事件都在同一个队列里，顺序不会乱。
  // 不做「先放行、事后发现不该看再撤回」：发出去的内容撤不回，这是权限边界。
  const routeEventToLink = (link: DispatchLink, event: ChatStreamTapEvent) => {
    if (!event.cardId || link.clients.size === 0) {
      return
    }

    const verdict = cardVerdict(link, event.cardId)
    if (verdict === 'allow') {
      deliverToLink(link, event)
      return
    }
    if (verdict === 'deny') {
      return
    }

    if (link.deferredEvents.length < maxDeferredDispatchEvents) {
      link.deferredEvents.push(event)
    }
    if (link.flushScheduled) {
      return
    }

    link.flushScheduled = true
    // 已经在飞的那次刷新可能早于这张卡出现，拿它的结果会把新卡误判成「不在本列」；
    // 等它落地后再刷一次。
    const inFlight = link.refreshing
    const fresh = inFlight ? inFlight.then(() => refreshColumnMembers(link)) : refreshColumnMembers(link)
    void fresh.then(() => {
      link.flushScheduled = false
      const queued = link.deferredEvents
      link.deferredEvents = []
      for (const queuedEvent of queued) {
        const cardId = queuedEvent.cardId
        if (!cardId) {
          continue
        }
        const settled = cardVerdict(link, cardId)
        if (settled === 'allow') {
          deliverToLink(link, queuedEvent)
        } else if (settled === 'unknown') {
          link.foreignCardIds.set(cardId, Date.now())
        }
      }
    })
  }

  // 对方用量（A5，2026-12-03）：用户把链接发给别人，token 是主机出的，要看得到每条链接烧了多少。
  // 只认本链接开的会话（cardIds）；放开项目权限后对方看得到的主机会话不算到对方头上。
  // 从实时流记账而不是事后去读会话转录：对方关掉的会话进了历史就对不上卡 id 了（pitfall #521），
  // 而 done.usage 每轮只发一次（重放 backlog 不走这里），不会重复计。
  const tallyLinkUsage = (link: DispatchLink, event: ChatStreamTapEvent) => {
    if (!event.cardId || !link.cardIds.has(event.cardId)) {
      return
    }
    link.lastActiveAt = Date.now()
    const name = event.envelope.event
    if (name === 'done') {
      link.usageTokens += readTurnTokens((event.envelope.data as { usage?: ProviderTurnUsage } | undefined)?.usage)
    }
    // 只在一轮结束时落盘：流式输出逐字都会过这里，不能每次整份重写。
    if (name === 'done' || name === 'error') {
      persistLinks()
    }
  }

  const routeTapEvent = (event: ChatStreamTapEvent) => {
    let ownerChunk: string | null = null
    for (const [client, link] of [...sseClients]) {
      if (link === null) {
        ownerChunk ??= formatStreamEvent(event)
        writeLiveSseChunk(client, ownerChunk)
      }
    }
    for (const link of links.values()) {
      tallyLinkUsage(link, event)
      routeEventToLink(link, event)
    }
  }

  const disconnectClients = (predicate: (link: DispatchLink | null) => boolean, farewellEvent?: string) => {
    for (const [client, link] of [...sseClients]) {
      if (!predicate(link)) {
        continue
      }
      closeSseClient(client)
      if (farewellEvent) {
        client.write(`event: ${farewellEvent}\ndata: {}\n\n`)
      }
      client.end()
    }
  }

  // 症状：写命令送不到时手机端仍收到 202「已接受」，用户以为发出去了其实没有。
  // 根因：2026-08-12 —— 后端要整体搬进 utilityProcess（同一批 git 操作跑主进程时
  //       窗口单次停摆 6827ms / 11 次超 1s / 2 次超 5s，搬进 utilityProcess 只剩 58ms），
  //       跨进程后 dispatchCommand 只能返回 Promise，而 `!promise` 恒为 false → 恒 202。
  // 被否决：让主进程预推"当前有没有窗口"的缓存标志、保住同步签名 —— 那是猜测不是
  //         投递事实，窗口刚崩的一瞬会把 503 静默说成 202，正是要根除的静默错分支。
  const handleActionCommand = async (
    request: http.IncomingMessage,
    response: http.ServerResponse,
    scope: AccessScope,
    token: string | null,
  ) => {
    // 令牌在请求开头已校验过一次；读请求体、范围快照都是异步等待，期间可能被作废或关掉监工。
    // 派发前用同一令牌再验一次，否则作废后的在途命令仍会送进主机的 agent。
    const stillAuthorized = () => {
      const current = resolveAccess(token)
      if (!current) return false
      if (scope.kind === 'owner') return current.kind === 'owner'
      return current.kind === 'dispatch' && current.link === scope.link
    }

    let body: string
    try {
      body = await readRequestBody(request)
    } catch {
      writeJson(response, 400, { message: 'Unreadable request body.' })
      return
    }

    let parsedBody: unknown
    try {
      parsedBody = JSON.parse(body)
    } catch {
      writeJson(response, 400, { message: 'Invalid JSON body.' })
      return
    }

    const parsedCommand = remoteMonitorCommandSchema.safeParse(parsedBody)
    if (!parsedCommand.success) {
      writeJson(response, 400, { message: 'Invalid command payload.' })
      return
    }

    let command: RemoteMonitorCommand = parsedCommand.data
    let createdCardId: string | undefined
    const link = scope.kind === 'dispatch' ? scope.link : null

    if (command.type === 'send-message' && command.attachments) {
      // 文件名、大小以上传时登记的为准，客户端回传的只当 id 用。
      const trusted: ImageAttachment[] = []
      for (const claimed of command.attachments) {
        const record = uploads.get(claimed.id)
        if (!record || record.link !== link) {
          writeJson(response, 400, { message: 'Unknown attachment.' })
          return
        }
        trusted.push(record.attachment)
      }
      command = { ...command, attachments: trusted }
      if (trusted.length === 0) {
        delete command.attachments
      }
    }

    if (command.type === 'close-tab') {
      // byOwner 只认令牌：全权链接盖戳，派发链接自报的丢掉。
      command = link ? { type: 'close-tab', cardId: command.cardId } : { type: 'close-tab', cardId: command.cardId, byOwner: true }
    }

    // 对方上次用过的模型/档位：只放行选择器里看得到的组合，其余整组（或档位）丢掉回退主机默认。
    const lastUsedPick = command.type === 'add-tab' ? sanitizeAddTabModelPick(command) : {}

    if (!link && command.type === 'add-tab') {
      // 卡 id 只有服务端替派发链接生成这一个来源；全权链接自报的一律丢掉，
      // 免得拿一张已有卡的 id 去撞 addTab。
      command = { type: 'add-tab', columnId: command.columnId, ...lastUsedPick }
    }

    if (link) {
      if (command.type === 'add-tab') {
        // 客户端自报的列和卡 id 都不作数：列强制为链接绑定的项目，卡 id 服务端生成，
        // 归属在转发之前就登记好 —— 新卡的第一条事件到来时范围判定必须已经认得它。
        createdCardId = crypto.randomUUID()
        command = { type: 'add-tab', columnId: link.columnId, cardId: createdCardId, ...lastUsedPick }
        link.cardIds.add(createdCardId)
      } else {
        // 宿主没喂过最新名单时，自己的卡要对一次落盘态才知道还在不在。
        if (!hostFeedsCards && link.cardIds.has(command.cardId)) {
          await refreshColumnMembers(link)
        }
        if (link.closedCardIds.has(command.cardId)) {
          writeJson(response, 410, { message: 'This session was closed by the host.' })
          return
        }
        // 关会话只能关本链接开的：放开了项目权限，主机的会话看得到、说得上话，但关不掉。
        if (command.type === 'close-tab' && !link.cardIds.has(command.cardId)) {
          writeJson(response, 403, { message: 'Only sessions opened through this link can be closed.' })
          return
        }
        if (!(await isCardInScope(link, command.cardId))) {
          writeJson(response, 403, { message: 'This session is outside the shared scope.' })
          return
        }
      }
    }

    if (!stillAuthorized()) {
      // 作废发生在等待期间：撤销为本次 add-tab 登记的归属，免得留下一张无主的幽灵会话。
      if (link && createdCardId) {
        link.cardIds.delete(createdCardId)
      }
      writeJson(response, 401, { message: 'Unauthorized.' })
      return
    }

    let dispatched = false
    try {
      dispatched = await deps.dispatchCommand(command)
    } catch {
      // 投递本身失败＝命令没送到，与"没有窗口"同一类，仍回 503 让手机端重试；
      // 关键是必须有响应——跨进程调用 reject 时绝不能让这个请求挂死。
      if (link && createdCardId) {
        link.cardIds.delete(createdCardId)
      }
      writeJson(response, 503, { message: 'Command dispatch failed.' })
      return
    }

    if (!dispatched) {
      if (link && createdCardId) {
        link.cardIds.delete(createdCardId)
      }
      writeJson(response, 503, { message: 'No desktop window can execute commands right now.' })
      return
    }

    if (link && command.type === 'close-tab') {
      // 对方自己关的：直接从归属里拿掉，不走「出现过又没了 = 被主机关闭」那条判定；
      // 同一条链接上的其他页面刷新一下列表。
      link.cardIds.delete(command.cardId)
      link.selfClosedCardIds.add(command.cardId)
      for (const client of [...link.clients]) {
        writeLiveSseChunk(client, 'event: scope\ndata: {}\n\n')
      }
    }
    if (link) {
      // 对方发来的每条命令都算「最近活跃」（A5）。命令是人手点出来的，频率低，每次落盘不贵。
      link.lastActiveAt = Date.now()
      persistLinks()
    }

    writeJson(response, 202, createdCardId ? { accepted: true, cardId: createdCardId } : { accepted: true })
  }

  const handleAttachmentUpload = async (
    request: http.IncomingMessage,
    response: http.ServerResponse,
    link: DispatchLink | null,
  ) => {
    if (!deps.storeAttachment) {
      writeJson(response, 404, { message: 'Not found.' })
      return
    }
    if (link && link.uploadCount >= maxUploadsPerLink) {
      writeJson(response, 429, { message: 'Too many uploads on this link.' })
      return
    }

    let parsed: ReturnType<typeof attachmentUploadRequestSchema.safeParse>
    try {
      parsed = attachmentUploadRequestSchema.safeParse(
        JSON.parse(await readRequestBody(request, maxAttachmentBodyBytes)),
      )
    } catch {
      writeJson(response, 400, { message: 'Unreadable upload.' })
      return
    }
    if (!parsed.success) {
      writeJson(response, 400, { message: 'Only PNG, JPEG, WebP and GIF images are accepted.' })
      return
    }

    let attachment: ImageAttachment
    try {
      attachment = await deps.storeAttachment(parsed.data)
    } catch (error) {
      writeJson(response, 400, { message: error instanceof Error ? error.message : 'Upload failed.' })
      return
    }

    // 上传期间链接可能刚被作废：文件已经落盘，但不登记，谁也用不了它。
    if (link && links.get(link.id) !== link) {
      writeJson(response, 401, { message: 'Unauthorized.' })
      return
    }

    uploads.set(attachment.id, { attachment, link })
    if (link) {
      link.uploadCount += 1
    }
    writeJson(response, 201, { attachment })
  }

  const serveAttachment = async (response: http.ServerResponse, link: DispatchLink | null, attachmentId: string) => {
    const allowed =
      !link || uploads.get(attachmentId)?.link === link || link.viewableAttachmentIds.has(attachmentId)
    if (!allowed || !deps.resolveAttachmentPath) {
      writeJson(response, 404, { message: 'Not found.' })
      return
    }

    let filePath: string
    try {
      filePath = await deps.resolveAttachmentPath(attachmentId)
    } catch {
      writeJson(response, 404, { message: 'Not found.' })
      return
    }

    const extension = attachmentId.split('.').pop()?.toLowerCase() ?? ''
    const contentType =
      attachmentContentTypes[`image/${extension === 'jpg' ? 'jpeg' : extension}`] ?? 'application/octet-stream'
    const stream = createReadStream(filePath)
    stream.once('open', () => {
      response.writeHead(200, {
        'Content-Type': contentType,
        'Cache-Control': 'private, max-age=3600',
        'X-Content-Type-Options': 'nosniff',
      })
      stream.pipe(response)
    })
    stream.once('error', () => {
      if (!response.headersSent) {
        writeJson(response, 404, { message: 'Not found.' })
        return
      }
      response.destroy()
    })
  }

  const beginSseStream = (
    request: http.IncomingMessage,
    response: http.ServerResponse,
    link: DispatchLink | null,
  ) => {
    response.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
    })
    response.write('retry: 2000\n\n')

    // Late joiners get the picture so far before live forwarding starts.
    for (const stream of deps.listActiveStreams()) {
      if (link && (!stream.cardId || cardVerdict(link, stream.cardId) !== 'allow')) {
        continue
      }
      for (const envelope of stream.backlog) {
        response.write(
          formatStreamEvent({
            streamId: stream.streamId,
            cardId: stream.cardId,
            origin: stream.origin,
            envelope,
          }),
        )
      }
    }

    if (response.writableNeedDrain) {
      sseReplayPendingBytes.set(response, response.writableLength)
      response.once('drain', () => sseReplayPendingBytes.delete(response))
    }

    sseClients.set(response, link)
    link?.clients.add(response)
    const heartbeat = setInterval(() => {
      writeLiveSseChunk(response, ': heartbeat\n\n')
    }, sseHeartbeatIntervalMs)
    heartbeatTimers.set(response, heartbeat)

    request.on('close', () => closeSseClient(response))
  }

  let renderer: Promise<string> | undefined
  const loadRenderer = async () => {
    // tsx runs directly from source. Installed builds ship the offline bundle beside this module.
    if (import.meta.url.endsWith('.ts')) {
      const builder = new URL('../scripts/build-monitor.mjs', import.meta.url)
      return (await import(builder.href)).buildMonitorRenderer() as Promise<string>
    }
    return readFile(new URL('./monitor-renderer.js', import.meta.url), 'utf8')
  }

  const handleRequest = (request: http.IncomingMessage, response: http.ServerResponse) => {
    const url = new URL(request.url ?? '/', 'http://localhost')

    const scope = resolveAccess(url.searchParams.get('token'))
    if (!scope) {
      writeJson(response, 401, { message: 'Unauthorized.' })
      return
    }
    const link = scope.kind === 'dispatch' ? scope.link : null

    // 写命令只有这一个入口；其余端点保持 GET-only。
    if (url.pathname === '/api/actions') {
      if (request.method !== 'POST') {
        writeJson(response, 405, { message: 'Actions endpoint accepts POST only.' }, { Allow: 'POST' })
        return
      }

      void handleActionCommand(request, response, scope, url.searchParams.get('token')).catch(() => {
        // 最后一道兜底：无论如何都要把这个请求结掉，不留悬挂连接。
        if (!response.headersSent) {
          writeJson(response, 500, { message: 'Command handling failed.' })
          return
        }
        response.end()
      })
      return
    }

    // 贴图上传：第二个（也是最后一个）接受 POST 的端点。
    if (url.pathname === '/api/attachments') {
      if (request.method !== 'POST') {
        writeJson(response, 405, { message: 'Attachments endpoint accepts POST only.' }, { Allow: 'POST' })
        return
      }

      void handleAttachmentUpload(request, response, link).catch(() => {
        if (!response.headersSent) {
          writeJson(response, 500, { message: 'Upload failed.' })
          return
        }
        response.end()
      })
      return
    }

    if (request.method !== 'GET') {
      writeJson(response, 405, { message: 'Only GET is allowed outside /api/actions.' }, { Allow: 'GET' })
      return
    }

    if (url.pathname === '/api/monitor-renderer.js') {
      renderer ??= loadRenderer()
      void renderer.then(script => {
        response.writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8', 'Cache-Control': 'no-store' })
        response.end(script)
      }).catch(() => {
        renderer = undefined
        writeJson(response, 500, { message: 'Renderer unavailable.' })
      })
      return
    }

    if (url.pathname === '/api/chat-resource') {
      const cardId = url.searchParams.get('cardId')
      const stillAllowed = () => {
        const current = resolveAccess(url.searchParams.get('token'))
        return link ? current?.kind === 'dispatch' && current.link === link && !!cardId && cardVerdict(link, cardId) === 'allow'
          : current?.kind === 'owner'
      }
      void (async () => {
        if (!cardId || !deps.loadResourceCard || (link && !(await isCardInScope(link, cardId)))) return false
        const card = await deps.loadResourceCard(cardId)
        if (!card || (link && card.columnId !== link.columnId) || !stillAllowed()) return false
        const streamId = url.searchParams.get('streamId')
        const stream = streamId ? deps.listActiveStreams().find(s => s.streamId === streamId && s.cardId === cardId) : undefined
        return serveChatResource(request, response, url.searchParams, card, stream, deps.snapshotDir, !!link, stillAllowed)
      })().catch(() => false).then(served => {
        if (!served && !response.headersSent) writeJson(response, 404, { message: 'Not found.' })
      })
      return
    }

    if (url.pathname === '/api/attachment') {
      void serveAttachment(response, link, url.searchParams.get('id') ?? '').catch(() => {
        if (!response.headersSent) {
          writeJson(response, 404, { message: 'Not found.' })
          return
        }
        response.destroy()
      })
      return
    }

    // 派发链接的路径带项目名（/p/<项目名>），页面本身是同一张。
    if (url.pathname === '/' || url.pathname.startsWith('/p/')) {
      response.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Referrer-Policy': 'no-referrer',
        'Cache-Control': 'no-store',
      })
      response.end(renderRemoteMonitorPage(url.searchParams.get('token')!))
      return
    }

    if (url.pathname === '/api/snapshot') {
      void deps
        .loadSnapshot()
        .then((snapshot) => {
          if (link) {
            applyColumnMembers(link, snapshot)
          }
          writeJson(response, 200, link ? scopeSnapshot(link, snapshot) : snapshot, {
            'Cache-Control': 'no-store',
          })
        })
        .catch(() => {
          writeJson(response, 500, { message: 'Snapshot unavailable.' })
        })
      return
    }

    if (url.pathname === '/api/history') {
      const cardId = url.searchParams.get('cardId')
      if (!cardId) {
        writeJson(response, 400, { message: 'cardId is required.' })
        return
      }

      void (async () => {
        // 范围外的卡与不存在的卡同码，不向对方泄露「这张卡存在」。
        if (link && !(await isCardInScope(link, cardId))) {
          return null
        }
        return deps.loadCardHistory(cardId)
      })()
        .then((messages) => {
          if (!messages) {
            writeJson(response, 404, { message: 'Card not found.' })
            return
          }
          if (link) {
            // 这条链接有权看这段历史，里面的图也就可读了。
            for (const entry of messages) {
              for (const attachment of entry.attachments ?? []) {
                link.viewableAttachmentIds.add(attachment.id)
              }
            }
          }
          writeJson(response, 200, { messages }, { 'Cache-Control': 'no-store' })
        })
        .catch(() => {
          writeJson(response, 500, { message: 'History unavailable.' })
        })
      return
    }

    if (url.pathname === '/api/events') {
      if (!link || link.access !== 'project') {
        beginSseStream(request, response, link)
        return
      }

      // project 权限下回放要先知道绑定列里有哪些卡。
      void refreshColumnMembers(link).then(() => {
        if (response.destroyed) {
          return
        }
        if (links.get(link.id) !== link) {
          writeJson(response, 401, { message: 'Unauthorized.' })
          return
        }
        beginSseStream(request, response, link)
      })
      return
    }

    writeJson(response, 404, { message: 'Not found.' })
  }

  const ensureServer = (options?: { port?: number; host?: string }): Promise<void> => {
    if (server && listening) {
      return Promise.resolve()
    }
    if (ensuring) {
      return ensuring
    }

    ensuring = (async () => {
      const host = options?.host ?? '0.0.0.0'
      const preferredPort = resolvePreferredPort(options?.port)
      const nextServer = http.createServer(handleRequest)

      try {
        await listenOnce(nextServer, preferredPort, host)
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code
        if (code !== 'EADDRINUSE' || preferredPort === 0) {
          throw error
        }
        // The preferred port belongs to someone else — any free port works,
        // the QR code carries whatever we actually got.
        await listenOnce(nextServer, 0, host)
      }

      const port = (nextServer.address() as AddressInfo).port
      lastPort = port
      const lanAddress = host === '0.0.0.0' ? resolveLanIPv4() : null

      server = nextServer
      listening = {
        port,
        advertisedHost: host === '0.0.0.0' ? lanAddress ?? '127.0.0.1' : host,
        lanFallback: host === '0.0.0.0' && !lanAddress,
      }
      untap = deps.tapStreams(routeTapEvent)
    })().finally(() => {
      ensuring = null
    })

    return ensuring
  }

  const stopServer = async () => {
    if (stateBroadcastTimer) {
      clearTimeout(stateBroadcastTimer)
      stateBroadcastTimer = null
    }
    untap?.()
    untap = null
    ownerToken = null
    runtimeInfo = null
    links.clear()
    uploads.clear()

    disconnectClients(() => true)

    const closingServer = server
    server = null
    listening = null

    if (closingServer) {
      await new Promise<void>((resolve) => {
        closingServer.close(() => resolve())
        // close() waits for idle keep-alive sockets; sever them so stop()
        // settles promptly.
        closingServer.closeAllConnections?.()
      })
    }
  }

  // 服务只为「监工开着」或「还有有效派发链接」而存在；两者都没了就不留监听端口。
  const stopServerIfIdle = async () => {
    if (!ownerToken && links.size === 0) {
      await stopServer()
    }
  }

  return {
    /** 开手机监工（全权链接）。幂等：已开着就返回现状。 */
    async start(options?: { port?: number; host?: string }): Promise<RemoteMonitorRuntimeInfo> {
      // 启动恢复还没跑完时先等它：否则这里会抢先生成新令牌，把对方手里的旧链接顶掉。
      // 恢复失败只影响那一次自动恢复，不能让之后每次手动开启都抛同一个错误。
      await restoring?.catch(() => undefined)
      if (server && runtimeInfo) {
        return runtimeInfo
      }

      await ensureServer(options)
      if (!listening) {
        throw new Error('Remote monitor server is not listening.')
      }

      if (!ownerToken) {
        ownerToken = crypto.randomBytes(16).toString('hex')
        persistLinks()
      }
      runtimeInfo = {
        url: buildUrl('/', ownerToken),
        port: listening.port,
        token: ownerToken,
        lanFallback: listening.lanFallback,
      }

      return runtimeInfo
    },

    /** 全停：监工、所有派发链接、监听端口。应用退出走这里 —— 盘上的链接原样保留，下次启动恢复。 */
    async stop() {
      await restoring?.catch(() => undefined)
      await stopServer()
      await saveChain
    },

    /**
     * 应用启动后由宿主调用一次：盘上还有有效令牌就把服务开起来，端口优先用上次的。
     * 没有有效令牌就什么都不做，不占端口。幂等。
     */
    restore(options?: { port?: number; host?: string }): Promise<void> {
      if (restoring) {
        return restoring
      }
      restoring = (async () => {
        const saved = await deps.persistence?.load().catch(() => null)
        if (!saved || saved.version !== 1) {
          return
        }
        if (typeof saved.port === 'number' && saved.port > 0) {
          lastPort = saved.port
        }
        const savedLinks = Array.isArray(saved.links) ? saved.links : []
        if (!saved.ownerToken && savedLinks.length === 0) {
          return
        }

        try {
          await ensureServer({ host: options?.host, port: options?.port ?? lastPort ?? undefined })
        } catch (error) {
          keepSavedRecord = true
          throw error
        }
        if (!listening) {
          keepSavedRecord = true
          return
        }

        for (const entry of savedLinks) {
          if (!entry?.id || !entry.token || !entry.columnId || links.has(entry.id)) {
            continue
          }
          const cardIds = new Set(entry.cardIds ?? [])
          links.set(entry.id, {
            id: entry.id,
            token: entry.token,
            columnId: entry.columnId,
            projectName: entry.projectName,
            access: entry.access === 'project' ? 'project' : 'own',
            createdAt: entry.createdAt,
            cardIds,
            seenLiveCardIds: new Set(),
            // 重启后落盘态就是权威：盘上已经没有的卡，直接判为被主机关掉。
            seenSavedCardIds: new Set(cardIds),
            closedCardIds: new Set(entry.closedCardIds ?? []),
            selfClosedCardIds: new Set(entry.selfClosedCardIds ?? []),
            columnCardIds: new Set(),
            viewableAttachmentIds: new Set(),
            uploadCount: 0,
            usageTokens:
              typeof entry.usageTokens === 'number' && Number.isFinite(entry.usageTokens) && entry.usageTokens > 0
                ? entry.usageTokens
                : 0,
            lastActiveAt: typeof entry.lastActiveAt === 'number' ? entry.lastActiveAt : null,
            foreignCardIds: new Map(),
            clients: new Set(),
            deferredEvents: [],
            flushScheduled: false,
            refreshing: null,
          })
        }

        if (saved.ownerToken && !ownerToken) {
          ownerToken = saved.ownerToken
          runtimeInfo = {
            url: buildUrl('/', ownerToken),
            port: listening.port,
            token: ownerToken,
            lanFallback: listening.lanFallback,
          }
        }
        // 端口变了（上次的被占）也写回去，下次启动接着用这个。
        persistLinks()
      })()
      return restoring
    },

    /** 只关手机监工的全权链接；还有派发链接时服务继续为它们开着。 */
    async stopOwnerAccess() {
      await restoring?.catch(() => undefined)
      ownerToken = null
      runtimeInfo = null
      persistLinks()
      disconnectClients((link) => link === null)
      await stopServerIfIdle()
    },

    getStatus(): RemoteMonitorStatus {
      let ownerClientCount = 0
      for (const link of sseClients.values()) {
        if (link === null) {
          ownerClientCount += 1
        }
      }

      return {
        running: server !== null && ownerToken !== null,
        url: runtimeInfo?.url,
        port: runtimeInfo?.port,
        clientCount: ownerClientCount,
      }
    },

    async createDispatchLink(
      input: { columnId: string; access?: RemoteDispatchAccess },
      options?: { port?: number; host?: string },
    ): Promise<RemoteDispatchLinkInfo> {
      await restoring?.catch(() => undefined)
      // 先确认项目存在再开端口：选了个已经关掉的项目不该留下一个空转的监听。
      const snapshot = await deps.loadSnapshot()
      const column = snapshot.columns.find((entry) => entry.id === input.columnId)
      if (!column) {
        throw new Error('Project not found.')
      }

      await ensureServer(options)

      const link: DispatchLink = {
        id: crypto.randomUUID(),
        token: crypto.randomBytes(16).toString('hex'),
        columnId: column.id,
        projectName: column.title,
        access: input.access ?? 'own',
        createdAt: Date.now(),
        cardIds: new Set(),
        seenLiveCardIds: new Set(),
        seenSavedCardIds: new Set(),
        closedCardIds: new Set(),
        selfClosedCardIds: new Set(),
        columnCardIds: new Set(column.cards.map((card) => card.id)),
        viewableAttachmentIds: new Set(),
        uploadCount: 0,
        usageTokens: 0,
        lastActiveAt: null,
        foreignCardIds: new Map(),
        clients: new Set(),
        deferredEvents: [],
        flushScheduled: false,
        refreshing: null,
      }
      links.set(link.id, link)
      persistLinks()

      return describeLink(link)
    },

    /** 作废一条派发链接：令牌立刻失效，已连上的页面被断开。返回 false = 没有这条链接。 */
    async revokeDispatchLink(id: string): Promise<boolean> {
      const link = links.get(id)
      if (!link) {
        return false
      }

      links.delete(id)
      persistLinks()
      link.deferredEvents = []
      for (const [attachmentId, record] of uploads) {
        if (record.link === link) {
          uploads.delete(attachmentId)
        }
      }
      disconnectClients((owner) => owner === link, 'revoked')
      await stopServerIfIdle()
      return true
    },

    setDispatchLinkAccess(id: string, access: RemoteDispatchAccess): RemoteDispatchLinkInfo | null {
      const link = links.get(id)
      if (!link) {
        return null
      }

      if (link.access !== access) {
        link.access = access
        persistLinks()
        // 收回权限时，挂起等判定的只可能是主机的卡，一并丢掉。
        link.deferredEvents = []
        // 之前看过的主机图片不再可读；自己会话里的图下次拉历史时会重新登记。
        link.viewableAttachmentIds.clear()
        for (const client of [...link.clients]) {
          writeLiveSseChunk(client, 'event: scope\ndata: {}\n\n')
        }
      }

      return describeLink(link)
    },

    listDispatchLinks(): RemoteDispatchLinkInfo[] {
      return [...links.values()].map(describeLink)
    },

    /** 宿主在主机状态落盘之后调用：手机页看得见的内容变了，就通知所有连着的页面重拉快照。 */
    noteHostStateSaved(state: SnapshotSourceState) {
      const fingerprint = buildRemoteMonitorStateFingerprint(state)
      if (fingerprint === lastStateFingerprint) {
        return
      }
      lastStateFingerprint = fingerprint
      if (stateBroadcastTimer || sseClients.size === 0) {
        return
      }
      stateBroadcastTimer = setTimeout(() => {
        stateBroadcastTimer = null
        for (const client of [...sseClients.keys()]) {
          writeLiveSseChunk(client, 'event: state\ndata: {}\n\n')
        }
      }, stateChangeBroadcastDelayMs)
      stateBroadcastTimer.unref?.()
    },

    /**
     * 宿主每次收到渲染进程交来的状态就喂一次全部卡 id（比落盘早一拍）。对方经链接开的会话
     * 被主机关掉时，连着的页面当场收到通知，不用等到下次操作才发现。
     */
    noteHostCards(liveCardIds: ReadonlySet<string>) {
      hostFeedsCards = true
      for (const link of links.values()) {
        if (!reconcileOwnCards(link, liveCardIds, link.seenLiveCardIds)) {
          continue
        }
        for (const client of [...link.clients]) {
          writeLiveSseChunk(client, 'event: scope\ndata: {}\n\n')
        }
      }
    },
  }
}

export type RemoteMonitorManager = ReturnType<typeof createRemoteMonitorManager>

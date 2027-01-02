import { z } from 'zod'

import {
  DEFAULT_BRAINSTORM_ANSWER_COUNT,
  MAX_BRAINSTORM_ANSWER_COUNT,
  MIN_BRAINSTORM_ANSWER_COUNT,
} from './brainstorm.js'
import { DEFAULT_CLAUDE_MODEL, DEFAULT_CODEX_MODEL, DEFAULT_GEMINI_MODEL, DEFAULT_GIT_AGENT_MODEL } from './models.js'
import { defaultSystemPrompt } from './system-prompt.js'

export const providerSchema = z.enum(['codex', 'claude', 'gemini'])
// 本地模型条目只能挂在 codex/claude 两个 harness 上（Gemini CLI 不走本地推理路径）。
// Only non-native choices are persisted. A missing field keeps old cards on their own CLI.
export const agentEngineSchema = z.enum(['pi', 'pi-chat'])
export type AgentEngine = z.infer<typeof agentEngineSchema>
export const localModelHarnessSchema = z.enum(['codex', 'claude'])
export type Provider = z.infer<typeof providerSchema>

// Reserve even malformed IDs so a missing or invalid pin never falls through to another login.
export const isProviderAccount = (id?: string | null) => /^(claude|codex|gemini)-account-/.test(id ?? '')
export const providerAccountSchema = z.string().regex(/^(claude|codex|gemini)-account-[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/)
export const matchesProviderAccount = ({ provider, accountId }: { provider: Provider; accountId?: string }) =>
  accountId === undefined || accountId.startsWith(provider + '-account-')
export const loginAccountSchema = z.object({ provider: providerSchema, accountId: providerAccountSchema.optional() })
  .refine(matchesProviderAccount)

export const clearAccountSchema = z.object({ provider: providerSchema, accountId: providerAccountSchema })
  .refine(matchesProviderAccount)
export const clearAccountResultSchema = z.enum(['cleared', 'busy', 'failed'])
export type ClearAccountResult = z.infer<typeof clearAccountResultSchema>

export const providerLoginStateSchema = z.object({
  accountHint: z.string().optional(),
  provider: providerSchema,
  supported: z.boolean(),
  loggedIn: z.boolean(),
  mode: z.enum(['chatgpt', 'oauth', 'api-key', 'none', 'unknown']),
  message: z.string(),
  checkedAt: z.string(),
})

export type ProviderLoginState = z.infer<typeof providerLoginStateSchema>

export const providerLoginRunSchema = z.object({
  state: z.enum(['idle', 'running', 'success', 'error', 'unsupported']),
  reason: z.enum(['missing', 'timeout', 'failed', 'unsupported']).optional(),
  url: z.string().optional(),
  message: z.string().optional(),
  startedAt: z.string().optional(),
  finishedAt: z.string().optional(),
})

export type ProviderLoginRun = z.infer<typeof providerLoginRunSchema>

export const accountQuotaSchema = z.array(z.object({
  minutes: z.number().int().positive(),
  remaining: z.number().min(0).max(100),
  resetAt: z.number().nullable(),
  label: z.string().optional(),
}))
export type AccountQuota = z.infer<typeof accountQuotaSchema>

export const providerLoginStatusSchema = z.object({
  login: providerLoginStateSchema,
  run: providerLoginRunSchema,
})

export type ProviderLoginStatus = z.infer<typeof providerLoginStatusSchema>

export const streamErrorHintSchema = z.enum(['switch-config', 'env-setup'])
export type StreamErrorHint = z.infer<typeof streamErrorHintSchema>

export const chatActivityKindSchema = z.enum(['command', 'reasoning', 'tool', 'edits', 'todo', 'ask-user', 'agents'])
export type ChatActivityKind = z.infer<typeof chatActivityKindSchema>

export const chatCommandActivityStatusSchema = z.enum(['in_progress', 'completed', 'failed', 'declined'])
export type ChatCommandActivityStatus = z.infer<typeof chatCommandActivityStatusSchema>

export const slashCommandSourceSchema = z.enum(['app', 'native', 'skill'])
export type SlashCommandSource = z.infer<typeof slashCommandSourceSchema>

export const slashCommandSchema = z.object({
  name: z.string().min(1),
  description: z.string().optional(),
  source: slashCommandSourceSchema.default('native'),
  skillProvider: providerSchema.optional(),
  skillPath: z.string().optional(),
})
export type SlashCommand = z.infer<typeof slashCommandSchema>

export const themeSchema = z.enum(['light', 'dark', 'system', 'custom'])
export type AppTheme = z.infer<typeof themeSchema>

export const customThemeBaseSchema = z.enum(['light', 'dark'])
export type CustomThemeBase = z.infer<typeof customThemeBaseSchema>

export const fontFamilySchema = z.enum(['default', 'system', 'aptos', 'segoe-ui', 'arial', 'microsoft-yahei', 'dengxian', 'simsun', 'simhei', 'kaiti', 'fangsong', 'serif', 'georgia', 'times-new-roman', 'mono', 'cascadia-code', 'consolas'])
export type AppFontFamily = z.infer<typeof fontFamilySchema>

export const appLanguageSchema = z.enum(['zh-CN', 'en'])
export type AppLanguage = z.infer<typeof appLanguageSchema>

export const topTabNameSchema = z.enum(['ambience', 'routing', 'settings'])
export type TopTabName = z.infer<typeof topTabNameSchema>

export const cardStatusSchema = z.enum(['idle', 'streaming', 'error'])
export type CardStatus = z.infer<typeof cardStatusSchema>

export const codexApprovalPolicySchema = z.enum(['never', 'on-request'])
export type CodexApprovalPolicy = z.infer<typeof codexApprovalPolicySchema>

export const chatRoleSchema = z.enum(['user', 'assistant', 'system'])
export type ChatRole = z.infer<typeof chatRoleSchema>

export const chatMessageSchema = z.object({
  id: z.string().min(1),
  role: chatRoleSchema,
  content: z.string(),
  createdAt: z.string().datetime(),
  meta: z.record(z.string(), z.string()).optional(),
})
export type ChatMessage = z.infer<typeof chatMessageSchema>

export const imageAttachmentMimeTypeSchema = z.enum([
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/gif',
  'audio/wav',
])
export type ImageAttachmentMimeType = z.infer<typeof imageAttachmentMimeTypeSchema>

export const imageAttachmentSchema = z.object({
  id: z.string().min(1),
  fileName: z.string().min(1),
  mimeType: imageAttachmentMimeTypeSchema,
  sizeBytes: z.number().int().positive(),
})
export type ImageAttachment = z.infer<typeof imageAttachmentSchema>

// 回合中插话请求（渲染端 → 服务端）：见 ChatManager.injectMessage。
export const injectChatMessageRequestSchema = z.object({
  liveEffort: z.enum(['low', 'medium', 'high', 'xhigh', 'max', 'ultra']).optional(),
  prompt: z.string(),
  attachments: z.array(imageAttachmentSchema).default([]),
})

export const queuedSendRequestSchema = z.object({
  id: z.string().min(1),
  prompt: z.string(),
  attachments: z.array(imageAttachmentSchema).default([]),
  isContinuation: z.literal(true).optional(),
}).refine(
  (request) =>
    request.prompt.trim().length > 0 ||
    request.attachments.length > 0 ||
    request.isContinuation === true,
  { message: 'Queued send must include a prompt, attachment, or explicit continuation.' },
)
export type QueuedSendRequest = z.infer<typeof queuedSendRequestSchema>

// A plain queue entry that carries neither prompt nor attachment is meaningless,
// but on 2026-07-26 one reached state.json and made every later save fatal. The
// only valid empty entry is an explicit "continue from here" intent, marked by
// isContinuation; recovery must still drop every unmarked empty entry.
export const persistedQueuedSendsSchema = z.preprocess(
  (value) =>
    Array.isArray(value)
      ? value.filter((entry) => queuedSendRequestSchema.safeParse(entry).success)
      : value,
  z.array(queuedSendRequestSchema),
)

export const wakeTimerModes = ['workspace-agents', 'left-tab', 'duration'] as const
export const wakeTimerModeSchema = z.enum(wakeTimerModes)
export type WakeTimerMode = z.infer<typeof wakeTimerModeSchema>
export const minWakeTimerDurationMinutes = 1
export const maxWakeTimerDurationMinutes = 7 * 24 * 60
export const defaultWakeTimerDurationMinutes = 30

export const brainstormAnswerStatusSchema = z.enum(['streaming', 'done', 'error'])
export type BrainstormAnswerStatus = z.infer<typeof brainstormAnswerStatusSchema>

export const brainstormAnswerSchema = z.object({
  id: z.string().min(1),
  content: z.string().default(''),
  status: brainstormAnswerStatusSchema.default('streaming'),
  streamId: z.string().min(1).optional(),
  error: z.string().default(''),
})
export type BrainstormAnswer = z.infer<typeof brainstormAnswerSchema>

export const brainstormStateSchema = z.object({
  prompt: z.string().default(''),
  provider: providerSchema.default('codex'),
  model: z.string().default(DEFAULT_CODEX_MODEL),
  answerCount: z
    .number()
    .int()
    .min(MIN_BRAINSTORM_ANSWER_COUNT)
    .max(MAX_BRAINSTORM_ANSWER_COUNT)
    .default(DEFAULT_BRAINSTORM_ANSWER_COUNT),
  answers: z.array(brainstormAnswerSchema).default([]),
  failedAnswers: z.array(z.string()).default([]),
})
export type BrainstormState = z.infer<typeof brainstormStateSchema>

export const pmStateSchema = z.object({
  provider: providerSchema.default('codex'),
  model: z.string().default(DEFAULT_CODEX_MODEL),
})
export type PmState = z.infer<typeof pmStateSchema>

export const contextTransferSchema = z.object({
  sourceProvider: providerSchema,
  sourceAccountId: providerAccountSchema.optional(),
  sourceModel: z.string().min(1),
  sourceSessionId: z.string().min(1).optional(),
})
export type ContextTransfer = z.infer<typeof contextTransferSchema>

export const automationBoardLanes = ['standby', 'running', 'done'] as const
export const automationBoardLaneSchema = z.enum(automationBoardLanes)
export type AutomationBoardLane = z.infer<typeof automationBoardLaneSchema>

export const automationBoardRequirementMaxChars = 4000

export const automationBoardItemSchema = z.object({
  cardId: z.string().min(1),
  lane: automationBoardLaneSchema,
  // 冗余存一份原始需求是刻意的：监工要"检查每个原始需求"，而
  // card.messages[0] 会被 /compact、消息裁剪和 sidecar 归档拿走。
  requirement: z.string().default(''),
  // 由哪个模板实例化而来（手动新建的项为空串）。这是模板触发器**防自触发**
  // 的唯一依据：一个模板触发出来的项跑完时不能再把同一个模板叫起来。
  templateId: z.string().default(''),
  createdAt: z.string().datetime().optional(),
  // 进入 running 道的时刻，供监工判断"超过半小时没下文"。
  startedAt: z.string().datetime().optional(),
  completedAt: z.string().datetime().optional(),
})
export type AutomationBoardItem = z.infer<typeof automationBoardItemSchema>

// 用户拖出来的泳道宽度。存的是**比例**不是像素：看板宽度由外层列宽与 pane 分屏
// 决定、随时在变，像素值第二天就对不上。三个数只有相对大小有意义，渲染时转成 fr。
export const automationBoardLaneWidthsSchema = z.object({
  standby: z.number().finite().positive(),
  running: z.number().finite().positive(),
  done: z.number().finite().positive(),
})
export type AutomationBoardLaneWidths = z.infer<typeof automationBoardLaneWidthsSchema>

// 「加入待命」输入区上次选的执行参数。v2.0 把它放在组件 useState 里，理由是
// "落盘会让用户被上次的一次性选择绑住"；实际使用推翻了这条 —— 连着加十个需求项
// 要重选十次，切走再回来又回到列默认。绑住是想象的成本，重选是真实的成本。
//
// reasoningEffort 默认空串而不是 'max'：空串的语义是"跟着 provider/model 的默认
// 走"，渲染时经 normalizeReasoningEffortForModel 解析。写死 'max' 会让不支持该
// 档位的 Codex 老模型一开箱就带一个非法档。
export const automationBoardComposeDefaultsSchema = z.object({
  provider: providerSchema.default('codex'),
  model: z.string().default(''),
  reasoningEffort: z.string().default(''),
  thinkingEnabled: z.boolean().default(true),
  planMode: z.boolean().default(false),
  adminAccess: z.boolean().default(false),
})
export type AutomationBoardComposeDefaults = z.infer<typeof automationBoardComposeDefaultsSchema>

export const automationBoardSchema = z.object({
  // 泳道内顺序 = 本数组内的相对顺序（按 lane 过滤后保序）。
  items: z.array(automationBoardItemSchema).default([]),
  // optional 而非 default：没调过宽度的看板不该往 state.json 里塞一份等于默认值
  // 的对象，"从没调过"与"调回均分"在磁盘上也该是同一种状态。
  laneWidths: automationBoardLaneWidthsSchema.optional(),
  // 同样 optional 同样的理由：没动过设置的看板不该凭空长出这个字段。
  composeDefaults: automationBoardComposeDefaultsSchema.optional(),
  /**
   * 「加入待命」输入框里还没提交的文本。
   *
   * 症状：写了半页需求，切一下同 pane 的别的 tab 回来就空了，重启更空。
   * 根因：它只活在组件 useState 里，而看板不在 `cardKeepsPaneRuntimeWhenInactive`
   *   的白名单里（只有 Git 卡在），tab 一切走整棵子树就卸载 —— 普通聊天卡靠
   *   `card.draft` 扛住的那件事，这里一点都没有。
   * 为什么不用看板卡自己闲着的 `card.draft`：那份随卡片一起消失，而看板的编排
   *   现在是工作区级的（FR13），草稿跟着编排走才不会"关掉 tab 再开，项都回来了
   *   只有正在写的那句没了"。
   */
  // optional 而非 default('')：和上面两个字段同一条规矩 —— 没写过草稿的看板不该
  // 在 state.json 里多一个空串。
  draft: z.string().optional(),
})
export type AutomationBoard = z.infer<typeof automationBoardSchema>

export const repeatLoopResultLimit = 50
export const repeatLoopReplyLimit = 600
export const repeatLoopBatchSchema = z.object({
  // 每轮更换压缩历史键，标签本身的 id 不变。
  historyKey: z.string().min(1),
  completed: z.number().int().positive(),
  finished: z.boolean(),
  results: z.array(z.object({
    reply: z.string().max(repeatLoopReplyLimit),
    messageId: z.string().optional(),
    archiveEntryId: z.string().optional(),
    truncated: z.boolean().optional(),
  })).max(repeatLoopResultLimit),
})
export type RepeatLoopBatch = z.infer<typeof repeatLoopBatchSchema>

export const chatCardSchema = z.object({
  id: z.string().min(1),
  title: z.string(),
  sessionId: z.string().optional(),
  sessionModel: z.string().optional(),
  providerSessions: z.record(z.string(), z.string()).default({}),
  contextTransfer: contextTransferSchema.optional(),
  // 这张卡单独钉住的供应商配置（docs/specs/per-card-provider-profile）。缺省 = 跟随全局启用项；
  // profile 被删或没有密钥时运行时按缺省处理。
  profileId: z.string().optional(),
  agentEngine: agentEngineSchema.optional(),
  streamId: z.string().min(1).optional(),
  status: cardStatusSchema,
  size: z.number().positive().optional(),
  provider: providerSchema.default('codex'),
  model: z.string().default(''),
  reasoningEffort: z.string().default('max'),
  thinkingEnabled: z.boolean().default(true),
  planMode: z.boolean().default(false),
  reflectionModel: z.string().optional(),
  manualReflectionModel: z.string().optional(),
  autoUrgeActive: z.boolean().default(false),
  autoUrgeProfileId: z.string().default('auto-urge-default'),
  repeatLoopBatch: repeatLoopBatchSchema.optional(),
  repeatLoopActive: z.boolean().optional(),
  repeatLoopRemaining: z.number().int().min(0).optional(),
  collapsed: z.boolean().default(false),
  unread: z.boolean().default(false),
  completionGlow: z.boolean().optional(),
  backgroundWorkPending: z.boolean().optional(),
  // agent 用 <chill-vibe-pending> 显式声明的「未完成」：在等什么、几点自查。只在
  // backgroundWorkPending === true 时有意义，reducer 的 updateCard 会随它一起清（见 agent-declared-pending SPEC）。
  agentPendingReason: z.string().optional(),
  agentPendingUntil: z.string().optional(),
  // 已连续自动自查几次；不随 backgroundWorkPending 清（自查回合进行中也要留着），由发送/完成路径显式归零。
  agentPendingCheckIns: z.number().int().min(0).optional(),
  draft: z.string().default(''),
  draftAttachments: z.array(imageAttachmentSchema).default([]),
  queuedSends: z.array(queuedSendRequestSchema).default([]),
  wakeTimerActive: z.boolean().optional(),
  // 这次的开关是右键发送替用户打开的，不是用户自己在设置里开的。
  // 刻意跟 wakeTimerActive 一样保持 optional：旧存档缺这个字段时读成 undefined，
  // 判定按 `=== true` 走，也就是当作用户显式开启，绝不自动关。
  wakeTimerAutoActivated: z.boolean().optional(),
  wakeTimerMode: wakeTimerModeSchema.optional(),
  wakeTimerDurationMinutes: z.number().finite().min(minWakeTimerDurationMinutes).max(maxWakeTimerDurationMinutes).optional(),
  wakeTimerQueuedSends: persistedQueuedSendsSchema.optional(),
  wakeTimerArmedAt: z.string().datetime().optional(),
  wakeTimerWakeAt: z.string().datetime().optional(),
  wakeTimerPendingTargetIds: z.array(z.string().min(1)).optional(),
  // 当前回合已正常完成且通过稳定窗口；晚到的点名等待不能只靠一次性广播。
  wakeTimerCompleted: z.boolean().optional(),
  // 这批等待目标是被**显式点名**的（超管 MCP 的 `wake_me_when_sessions_finish`），
  // 不是从当前拓扑推出来的。
  //
  // 为什么是一个布尔而不是第四种 `wakeTimerMode`：新增枚举成员会顺着
  // `wakeTimerDefaultMode`（每张新卡都盖这个章）和看板模板的 `wakeTimerMode`
  // 一路泄漏出去，让普通卡拿到一个自己永远算不出等待名单的模式；而两个模式
  // 下拉是硬编码三项的 `<select>`，值对不上会渲染成空白选中项，用户随手一点
  // 就把名单擦了。布尔是纯附加的：旧包读到只是忽略它，退回原有的拓扑判据。
  wakeTimerExplicitTargets: z.boolean().optional(),
  // 用户 / 超管在这张卡上**配置**的等待名单（「指定会话」条件）。非空时每一批
  // 新入队的消息都按名单 arm 成显式等待（见 armWakeTimerBatch.targetCardIds），
  // 而不是"等这一列没人在跑" —— 那条会被用户自己正在聊的窗口无限压住
  // （2026-09-20 用户反馈）。与 `wakeTimerExplicitTargets` 的分工：这条是配置，
  // 批次结束后仍留着；那条是当前批次的标记，批次一结束就清。
  wakeTimerTargetCardIds: z.array(z.string().min(1)).optional(),
  stickyNote: z.string().default(''),
  stickyNoteId: z.string().min(1).optional(),
  stickyNoteViewState: z.object({
    scrollTop: z.number().nonnegative().default(0),
    selectionStart: z.number().int().nonnegative().default(0),
    selectionEnd: z.number().int().nonnegative().default(0),
  }).optional(),
  brainstorm: brainstormStateSchema.default({
    prompt: '',
    provider: 'codex',
    model: DEFAULT_CODEX_MODEL,
    answerCount: DEFAULT_BRAINSTORM_ANSWER_COUNT,
    answers: [],
    failedAnswers: [],
  }),
  pm: pmStateSchema.optional(),
  pmTaskCardId: z.string().default('').optional(),
  pmOwnerCardId: z.string().default('').optional(),
  // Only present on `__automationboard_tool__` cards. Deliberately optional
  // rather than defaulted: every ordinary card would otherwise carry an empty
  // object into state.json for no benefit.
  automationBoard: automationBoardSchema.optional(),
  // 超管权限：这个会话可以读写**同一工作区列里的其他会话**（列出/鞭策/换道/
  // 挂唤醒）。任何卡片都能开，默认关。optional 而非 default 的理由同上。
  // 关闭时 provider 启动里完全没有这组 MCP —— 这是权限边界，不只是优化。
  adminAccess: z.boolean().optional(),
  // 未设置时实时跟随全局；false 明确关闭。
  codexFastMode: z.boolean().optional(),
  replySuggestions: z.boolean().optional(),
  // Ultracode 勾选项（Claude CLI 2.1.322 起与思考档位正交：任意档位 + 常驻
  // dynamic workflow 编排）。旧卡片的 reasoningEffort === 'ultracode' 仍按
  // 「超高 + ultracode」兼容解释，见 shared/reasoning.ts isClaudeUltracodeActive。
  ultracode: z.boolean().optional(),
  // Codex persistent 长任务长期勾选（GPT-6.3 Astra）：勾上后每轮都以 persistent
  // effort 发送；旧的一次性 `/persistent 任务` 指令仍兼容。optional：旧卡没有它。
  persistentMode: z.boolean().optional(),
  // 这个会话是超管 agent 通过 create_session 派发的，不是用户亲手建的。只在派发
  // 那一刻写一次，之后不再变；tab 图标据此显示机器人而不是 provider 图标，
  // 让用户一眼分清哪些 tab 是自己开的、哪些是 agent 替自己开的。
  spawnedByAgent: z.boolean().optional(),
  // 这个会话是别人经局域网派发链接开的，不是主机亲手建的（lan-remote-dispatch SPEC）。只在建卡
  // 那一刻写一次。主机据此在 tab 上给出区别标识，并在关闭前确认 —— 2026-12-01 用户把对方开的
  // 会话当成自己的关掉，对方那边就此用不了。
  remoteDispatched: z.boolean().optional(),
  // tab 右键「固定」：只显示图标、不显示关闭按钮，也不会被关闭/中键/批量关闭关掉（2026-12-04 用户要求）。
  tabPinned: z.boolean().optional(),
  // 工具标签的自定义显示名，独立于文件名、便签首行等自动标题。
  toolTabTitle: z.string().optional(),
  lastViewedAt: z.number().int().nonnegative().optional(),
  parentCardId: z.string().min(1).optional(),
  // 症状（要防的）：监工被「拖出为独立 tab」再拖回泳道之后，每答完一轮就把自己
  //   再叫起来一轮，无限自触发烧钱。
  // 根因：防自触发认的是 `board.items[].templateId`，而拖出会把整条项删掉；拖回
  //   时只能补一个空 templateId，血缘就断在中间那段"它只是一张普通 tab"里。
  // 为什么不能换写法：血缘必须活在**卡片**上才能跨越那段没有项的时期。搬运两端
  //   都不改卡（对象身份不变是无缝性的硬要求），所以只在拖出那一刻写一次。
  automationBoardTemplateId: z.string().optional(),
  messages: z.array(chatMessageSchema).default([]),
  messageCount: z.number().int().nonnegative().optional(),
  // 读档预裁剪过窗口（首条可能已进归档）。持久标记：messageCount 不随追加更新，
  // 只靠 messageCount > messages.length 推断会在窗口涨过旧计数后失效（2026-11-27 审计）。
  messageWindowTrimmed: z.boolean().optional(),
})
export type ChatCard = z.infer<typeof chatCardSchema>

export type SplitDirection = 'horizontal' | 'vertical'

export type PaneNode = {
  type: 'pane'
  id: string
  tabs: string[]
  activeTabId: string
  tabHistory?: string[]
}

export type SplitNode = {
  type: 'split'
  id: string
  direction: SplitDirection
  children: LayoutNode[]
  ratios: number[]
}

export type LayoutNode = PaneNode | SplitNode

export const splitDirectionSchema = z.enum(['horizontal', 'vertical'])
export type SplitDirectionSchema = z.infer<typeof splitDirectionSchema>

export const paneNodeSchema: z.ZodType<PaneNode> = z.object({
  type: z.literal('pane'),
  id: z.string().min(1),
  tabs: z.array(z.string().min(1)).default([]),
  activeTabId: z.string().default(''),
  tabHistory: z.array(z.string().min(1)).default([]),
})

export const layoutNodeSchema: z.ZodType<LayoutNode> = z.lazy(() =>
  z.union([splitNodeSchema, paneNodeSchema]),
)

export const splitNodeSchema: z.ZodType<SplitNode> = z
  .object({
    type: z.literal('split'),
    id: z.string().min(1),
    direction: splitDirectionSchema,
    children: z.array(layoutNodeSchema).min(2),
    ratios: z.array(z.number().finite().positive()).min(2),
  })
  .superRefine((value, ctx) => {
    if (value.children.length !== value.ratios.length) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['ratios'],
        message: 'Split ratios must match the number of children.',
      })
    }
  })

export const boardColumnSchema = z.object({
  id: z.string().min(1),
  title: z.string().min(1),
  provider: providerSchema,
  workspacePath: z.string(),
  model: z.string(),
  width: z.number().finite().positive().optional(),
  // 停靠到顶栏的列：只在 true 时写入，未停靠时不带这个键，
  // 旧存档与各处 fixture 的形状因此不变。见 docs/specs/workspace-column-dock。
  docked: z.boolean().optional(),
  // 顶栏 chip 顺序：停靠时取 max+1（新收起的排最后），拖拽重排时重新编号。
  dockedOrder: z.number().finite().optional(),
  layout: layoutNodeSchema,
  cards: z.record(z.string(), chatCardSchema),
})
export type BoardColumn = z.infer<typeof boardColumnSchema>
export const dockArchiveSchema = z.object({
  key: z.string().regex(/^[a-f0-9]{64}$/),
  columnId: z.string().min(1),
  workspacePath: z.string().min(1),
  cardCount: z.number().int().nonnegative(),
  archivedAt: z.string().datetime(),
  lastUsedAt: z.number().int().nonnegative(),
  position: z.number().int().nonnegative(),
})
export type DockArchive = z.infer<typeof dockArchiveSchema>

export const requestModelSettingsSchema = z.object({
  codex: z.string().default(DEFAULT_CODEX_MODEL),
  claude: z.string().default(DEFAULT_CLAUDE_MODEL),
  gemini: z.string().default(DEFAULT_GEMINI_MODEL),
})
export type RequestModelSettings = z.infer<typeof requestModelSettingsSchema>

export const modelPromptRuleSchema = z.object({
  id: z.string().min(1),
  modelMatch: z.string().min(1),
  prompt: z.string().min(1),
})
const quickMessageSchema = modelPromptRuleSchema.extend({ name: z.string().optional() })
export type QuickMessage = z.infer<typeof quickMessageSchema>
export type ModelPromptRule = z.infer<typeof modelPromptRuleSchema>

export const modelReasoningEffortsSchema = z.object({
  codex: z.record(z.string(), z.string()).default({}),
  claude: z.record(z.string(), z.string()).default({}),
  gemini: z.record(z.string(), z.string()).default({}),
})
export type ModelReasoningEfforts = z.infer<typeof modelReasoningEffortsSchema>

export const providerProfileSchema = z.object({
  id: z.string().min(1),
  name: z.string().default(''),
  apiKey: z.string().default(''),
  baseUrl: z.string().default(''),
  // 'cli-login'：用 CLI 自己登录的官方会员账号，忽略 apiKey/baseUrl，并压掉全局配置里的
  // 中转站凭据（docs/specs/cli-official-login-profile）。缺省即 API key，老数据零迁移。
  authMode: z.enum(['api-key', 'cli-login']).optional(),
  // 备用接口：单个会话兜底续传超过 providerFailoverMinutes 仍失败时，只把这张卡切过去
  // （docs/specs/provider-profile-failover）。缺省 false，老数据零迁移。
  failover: z.boolean().optional(),
})
export type ProviderProfile = z.infer<typeof providerProfileSchema>

export const routingProviders = ['claude', 'codex', 'gemini'] as const

// 逐服务商开关的纯逻辑：只算 updateSettings 的 patch，便于单测覆盖「总开关关着时只开一个」这个边界。
// 症状：总开关关着时 UI 把每个服务商都画成关闭，但 cliRoutingEnabled=false 本身不记录"谁被关"；
//   若开某一个时只把它从 disabled 列表移除再置 true，其余从未进过列表的服务商会被一起打开。
export const setProviderRouting = (
  settings: Pick<AppSettings, 'cliRoutingEnabled' | 'cliRoutingDisabledProviders'>,
  provider: Provider,
  enabled: boolean,
): Pick<AppSettings, 'cliRoutingEnabled' | 'cliRoutingDisabledProviders'> => {
  const rest = (settings.cliRoutingDisabledProviders ?? []).filter((item) => item !== provider)
  if (!enabled) {
    return {
      cliRoutingEnabled: settings.cliRoutingEnabled,
      cliRoutingDisabledProviders: [...rest, provider],
    }
  }
  return settings.cliRoutingEnabled
    ? { cliRoutingEnabled: true, cliRoutingDisabledProviders: rest }
    : {
        cliRoutingEnabled: true,
        cliRoutingDisabledProviders: routingProviders.filter((item) => item !== provider),
      }
}

export const isCliRoutingEnabledFor = (
  settings: { cliRoutingEnabled: boolean; cliRoutingDisabledProviders?: readonly string[] },
  provider: string,
) => settings.cliRoutingEnabled && !(settings.cliRoutingDisabledProviders ?? []).includes(provider)

export function selectedAccountId(settings: AppSettings, provider: Provider, profileId?: string) {
  const id = profileId || (isCliRoutingEnabledFor(settings, provider) ? settings.providerProfiles[provider].activeProfileId : undefined)
  return isProviderAccount(id) ? id : undefined
}

export const isCliLoginProfile = (profile: Pick<ProviderProfile, 'authMode'> | null | undefined) =>
  profile?.authMode === 'cli-login'

export const providerProfileCollectionSchema = z.object({
  activeProfileId: z.string().default(''),
  profiles: z.array(providerProfileSchema).default([]),
})
export type ProviderProfileCollection = z.infer<typeof providerProfileCollectionSchema>

export const providerProfilesSchema = z.object({
  codex: providerProfileCollectionSchema.default({
    activeProfileId: '',
    profiles: [],
  }),
  claude: providerProfileCollectionSchema.default({
    activeProfileId: '',
    profiles: [],
  }),
  gemini: providerProfileCollectionSchema.default({
    activeProfileId: '',
    profiles: [],
  }),
})
export type ProviderProfiles = z.infer<typeof providerProfilesSchema>

// 本地模型条目：把「本机推理服务 + 用哪个 CLI 当 harness」打包成一个可在模型选择器里
// 直接选中的选项。刻意复用 providerSchema 当 harness 而不是新增第三个 provider —— 本仓库
// 的 provider 差异散落在 30+ 文件的分支与 Record<Provider,X> 表里，新增枚举值的成本远高于
// 复用现有 CLI（两个 harness 都能连本机 Ollama，差别只在协议：codex 走 /v1/responses，
// claude 走 /v1/messages）。
// 默认值是 codex 而不是 claude：同机同模型实测一句「OK」，claude harness 吃 27k token / 299s，
// codex 只要 9k；且 Claude CLI 没有关思考的开关，IDE 的「关闭思考」对本地模型形同虚设。
// 完整实测数据与被否决的替代方案见 docs/specs/local-model-entries/design.md。
export const localModelEntrySchema = z.object({
  id: z.string().min(1),
  label: z.string().default(''),
  harness: localModelHarnessSchema.default('codex'),
  baseUrl: z.string().default(''),
  apiKey: z.string().default(''),
  model: z.string().default(''),
})
export type LocalModelEntry = z.infer<typeof localModelEntrySchema>

// 模型下拉里用户额外加的一项（SPEC model-picker-customization）：只是同一条路由下多一个
// 模型名，选中后与 `/model <自定义名>` 同形写进 card.model；带端点的另见 localModelEntrySchema。
export const modelPickerCustomModelSchema = z.object({
  id: z.string().min(1),
  provider: providerSchema,
  model: z.string().min(1),
  label: z.string().default(''),
  // 绑定「路由 → 供应商配置」里的某一个 profile：这个模型走该配置的接口，而不是全局 active。
  // 缺省 = 跟随全局；profile 被删后按缺省处理（运行时回落 active）。
  profileId: z.string().optional(),
})
export type ModelPickerCustomModel = z.infer<typeof modelPickerCustomModelSchema>

export const recentWorkspaceSchema = z.object({
  path: z.string().min(1),
  openedAt: z.string().datetime(),
})
export type RecentWorkspace = z.infer<typeof recentWorkspaceSchema>

/**
 * 一整段会话的 token 用量汇总。
 *
 * 症状：统计卡的 token / 花费只算得出「当前打开着的会话」，关掉标签页那段用量就从
 *   统计里消失，卡片上因此挂着一句「归档会话不保留用量数据」的免责声明。
 * 根因：用量存在每条消息的 `meta` 上，而 `renderSessionHistoryForRenderer` 为了不让
 *   渲染进程扛下全部历史转录，把归档条目的消息裁成预览并剥掉了 `meta`。
 * 被否决的替代：让统计卡去磁盘扫 sidecar 或 `~/.claude` / `~/.codex` 的 jsonl —— 那正是
 *   长期 bug「用久了卡死」的形状（AGENTS.md pitfall 48 / 54 / 55），见 stats-card SPEC FR-3。
 * 现在的做法：归档发生在 reducer 里，那一刻 `meta` 还完整，直接汇总成这 8 个标量存进
 *   索引条目。体积与消息条数无关，裁消息也带不走它。
 */
export const sessionUsageTotalsSchema = z.object({
  input: z.number().finite().nonnegative().default(0),
  output: z.number().finite().nonnegative().default(0),
  cacheRead: z.number().finite().nonnegative().default(0),
  cacheCreation: z.number().finite().nonnegative().default(0),
  /** 带 usage 的回合数。 */
  turns: z.number().int().nonnegative().default(0),
  /** 单轮上下文占用的峰值。 */
  peakUsed: z.number().finite().nonnegative().default(0),
  /** 峰值那一轮对应的上下文窗口大小；未知为 0。 */
  peakSize: z.number().finite().nonnegative().default(0),
  costUsd: z.number().finite().nonnegative().default(0),
})
export type SessionUsageTotals = z.infer<typeof sessionUsageTotalsSchema>

export const sessionHistoryPendingWakeSchema = z.object({
  prompt: z.string(),
  attachments: z.array(imageAttachmentSchema).default([]),
})

export const sessionHistoryEntrySchema = z.object({
  spawnedByAgent: z.boolean().optional(),
  compactedFromCardId: z.string().min(1).optional(),
  archiveKind: z.enum(['manual', 'idle']).optional(),
  id: z.string().min(1),
  title: z.string().min(1),
  sessionId: z.string().optional(),
  sessionModel: z.string().optional(),
  contextTransfer: contextTransferSchema.optional(),
  providerSessions: z.record(z.string(), z.string()).optional(),
  provider: providerSchema,
  model: z.string().default(''),
  // 卡片钉住的接口跟着归档走，从历史重开仍走原接口、接回原会话（docs/specs/per-card-provider-profile）。
  agentEngine: agentEngineSchema.optional(),
  profileId: z.string().optional(),
  workspacePath: z.string().min(1),
  messages: z.array(chatMessageSchema).default([]),
  messageCount: z.number().int().nonnegative().optional(),
  messagesPreview: z.boolean().optional(),
  usageTotals: sessionUsageTotalsSchema.optional(),
  repeatLoopBatch: repeatLoopBatchSchema.optional(),
  // 症状：关掉还挂着「待唤醒」的卡后，排队消息随卡消失，历史里找不回（误关就丢）。
  // 根因：归档只存 messages，wakeTimerQueuedSends 不在其中；零消息的卡连归档都跳过。
  // 为什么不塞进 messages：那会让没真正发出的话混进会话转录，恢复后被模型当成已说过。
  pendingWake: sessionHistoryPendingWakeSchema.optional(),
  archivedDraft: sessionHistoryPendingWakeSchema.optional(),
  lastUsedAt: z.number().int().nonnegative().optional(),
  workspaceCloseId: z.string().min(1).optional(),
  archivedAt: z.string().datetime(),
})
export type SessionHistoryEntry = z.infer<typeof sessionHistoryEntrySchema>

export const closedWorkspaceSnapshotSchema = z.object({
  closeId: z.string().min(1),
  closedAt: z.string().datetime(),
  column: boardColumnSchema,
})
export type ClosedWorkspaceSnapshot = z.infer<typeof closedWorkspaceSnapshotSchema>

export const closedWorkspaceLoadRequestSchema = z.object({
  workspacePath: z.string().trim().min(1),
})
export type ClosedWorkspaceLoadRequest = z.infer<typeof closedWorkspaceLoadRequestSchema>

export const closedWorkspaceLoadResponseSchema = z.object({
  snapshot: closedWorkspaceSnapshotSchema.nullable(),
  legacyEntryIds: z.array(z.string().min(1)).default([]),
})
export type ClosedWorkspaceLoadResponse = z.infer<typeof closedWorkspaceLoadResponseSchema>

// Only search and explicit restore carry a hit. Keep it out of SessionHistoryEntry and AppState.
const sessionHistoryHitSchema = z.object({
  messageId: z.string().max(256),
  createdAt: z.string().max(64),
  before: z.string().max(32),
  match: z.string().min(1).max(96),
  after: z.string().max(96),
})
export type SessionHistoryHit = z.infer<typeof sessionHistoryHitSchema>
const sessionHistoryResultSchema = sessionHistoryEntrySchema.extend({ hit: sessionHistoryHitSchema.optional() })
export type SessionHistoryResult = z.infer<typeof sessionHistoryResultSchema>

export const internalSessionHistoryLoadRequestSchema = z.object({
  entryId: z.string().min(1),
  restoreCardId: z.string().uuid().optional(),
  hit: sessionHistoryHitSchema.optional(),
})
export type InternalSessionHistoryLoadRequest = z.infer<typeof internalSessionHistoryLoadRequestSchema>

export const internalSessionHistoryLoadResponseSchema = z.object({
  entry: sessionHistoryEntrySchema,
  focusMessage: chatMessageSchema.optional(),
})
export type InternalSessionHistoryLoadResponse = z.infer<typeof internalSessionHistoryLoadResponseSchema>

export const dataMaintenancePhaseSchema = z.enum(['idle', 'running', 'complete', 'degraded'])
export type DataMaintenancePhase = z.infer<typeof dataMaintenancePhaseSchema>

export const dataMaintenanceStatusSchema = z.object({
  phase: dataMaintenancePhaseSchema,
  processed: z.number().int().nonnegative().default(0),
  skipped: z.number().int().nonnegative().default(0),
  total: z.number().int().nonnegative().optional(),
  lastError: z.string().optional(),
})
export type DataMaintenanceStatus = z.infer<typeof dataMaintenanceStatusSchema>

export const internalSessionHistoryListRequestSchema = z.object({
  candidateOffset: z.number().int().nonnegative().optional(),
  includeArchived: z.boolean().optional(),
  archiveOffset: z.number().int().nonnegative().optional(),
  idleOnly: z.boolean().optional(),
  workspacePath: z.string().min(1),
  query: z.string().default(''),
})
export type InternalSessionHistoryListRequest = z.infer<typeof internalSessionHistoryListRequestSchema>

export const internalSessionHistoryListResponseSchema = z.object({
  archivedSessionKeys: z.array(z.string()).optional(),
  nextCandidateOffset: z.number().int().nonnegative().optional(),
  entries: z.array(sessionHistoryResultSchema),
  total: z.number().int().nonnegative(),
  maintenance: dataMaintenanceStatusSchema,
})
export type InternalSessionHistoryListResponse = z.infer<typeof internalSessionHistoryListResponseSchema>

export const archiveRestoreReceiptSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('chat'), entryId: z.string().min(1), cardId: z.string().min(1) }),
  z.object({ kind: z.literal('dock'), key: dockArchiveSchema.shape.key }),
])
export type ArchiveRestoreReceipt = z.infer<typeof archiveRestoreReceiptSchema>

export const internalSessionHistoryHideRequestSchema = z.object({
  entryId: z.string().min(1),
  provider: providerSchema,
  sessionId: z.string().optional(),
})
export type InternalSessionHistoryHideRequest = z.infer<typeof internalSessionHistoryHideRequestSchema>

// 与 hide 同形状但刻意不复用同一个 schema：hide 是「从列表里藏起来」的可逆动作，
// delete 会真的删掉 sidecar 正文。两者共用一个类型时，任何一方将来加字段都会
// 悄悄放宽另一方的入参校验，而这一侧的误放宽等于误删用户归档。
export const internalSessionHistoryDeleteRequestSchema = z.object({
  entryId: z.string().min(1),
  provider: providerSchema,
  sessionId: z.string().optional(),
})
export type InternalSessionHistoryDeleteRequest = z.infer<typeof internalSessionHistoryDeleteRequestSchema>

export const idleArchiveRequestSchema = z.object({
  card: chatCardSchema,
  workspacePath: z.string().trim().min(1),
  language: appLanguageSchema,
})
export type IdleArchiveRequest = z.infer<typeof idleArchiveRequestSchema>

export const archiveRecallHiddenReasonSchema = z.enum(['compact'])
export type ArchiveRecallHiddenReason = z.infer<typeof archiveRecallHiddenReasonSchema>

export const archiveRecallSnapshotSchema = z.object({
  hiddenReason: archiveRecallHiddenReasonSchema,
  hiddenMessageCount: z.number().int().nonnegative(),
  messages: z.array(chatMessageSchema).default([]),
})
export type ArchiveRecallSnapshot = z.infer<typeof archiveRecallSnapshotSchema>

export const compactedCardHistoryLoadRequestSchema = z.object({
  cardId: z.string().min(1),
})
export type CompactedCardHistoryLoadRequest = z.infer<typeof compactedCardHistoryLoadRequestSchema>

export const compactedCardHistoryLoadResponseSchema = z.object({
  snapshot: archiveRecallSnapshotSchema.nullable(),
})
export type CompactedCardHistoryLoadResponse = z.infer<typeof compactedCardHistoryLoadResponseSchema>

// ── External history import ──────────────────────────────────────────────────

export const externalSessionSummarySchema = z.object({
  id: z.string().min(1),
  provider: providerSchema,
  title: z.string().min(1),
  model: z.string().default(''),
  workspacePath: z.string().min(1),
  messageCount: z.number().int().nonnegative(),
  startedAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
})
export type ExternalSessionSummary = z.infer<typeof externalSessionSummarySchema>

export const externalHistoryListRequestSchema = z.object({
  workspacePath: z.string().min(1),
})
export type ExternalHistoryListRequest = z.infer<typeof externalHistoryListRequestSchema>

export const externalHistoryListResponseSchema = z.object({
  sessions: z.array(externalSessionSummarySchema),
})
export type ExternalHistoryListResponse = z.infer<typeof externalHistoryListResponseSchema>

export const externalSessionLoadRequestSchema = z.object({
  provider: providerSchema,
  sessionId: z.string().min(1),
  workspacePath: z.string().min(1),
})
export type ExternalSessionLoadRequest = z.infer<typeof externalSessionLoadRequestSchema>

export const externalSessionLoadResponseSchema = z.object({
  entry: sessionHistoryEntrySchema,
})
export type ExternalSessionLoadResponse = z.infer<typeof externalSessionLoadResponseSchema>

// ── Weather ambient ─────────────────────────────────────────────────────────

export const weatherConditionSchema = z.enum([
  'sunny',
  'partly-cloudy',
  'cloudy',
  'overcast',
  'rainy',
  'drizzle',
  'thunderstorm',
  'snowy',
  'foggy',
  'windy',
  'clear-night',
])
export type WeatherCondition = z.infer<typeof weatherConditionSchema>

export const weatherDataSchema = z.object({
  condition: weatherConditionSchema,
  city: z.string(),
  temperature: z.number(),
  isDay: z.boolean(),
  fetchedAt: z.string().datetime(),
})
export type WeatherData = z.infer<typeof weatherDataSchema>

// ── App settings ─────────────────────────────────────────────────────────────

export const defaultAutoUrgeProfileId = 'auto-urge-default'
export const defaultAutoUrgeProfileName = '默认鞭策'
export const defaultAutoUrgeMessage =
  '你必须百分百验证通过你要解决的问题，才能结束回答，如果确定解决了，回复YES，否则不准停下来'
export const defaultAutoUrgeSuccessKeyword = 'YES'

export const autoUrgeJudgeModes = ['keyword', 'local-model'] as const
export const autoUrgeJudgeModeSchema = z.enum(autoUrgeJudgeModes)
export type AutoUrgeJudgeMode = z.infer<typeof autoUrgeJudgeModeSchema>

export const autoUrgeProfileSchema = z.object({
  id: z.string().default(defaultAutoUrgeProfileId),
  name: z.string().default(defaultAutoUrgeProfileName),
  message: z.string().default(defaultAutoUrgeMessage),
  successKeyword: z.string().default(defaultAutoUrgeSuccessKeyword),
  judgeMode: autoUrgeJudgeModeSchema.default('keyword'),
  judgeModel: z.string().default(''),
})
export type AutoUrgeProfile = z.infer<typeof autoUrgeProfileSchema>

// ── Local Ollama integration ─────────────────────────────────────────────────

export const ollamaTaskSchema = z.object({
  state: z.enum(['idle', 'running', 'success', 'error']),
  kind: z.enum(['install-ollama', 'start-service', 'pull-model']).optional(),
  model: z.string().optional(),
  logs: z
    .array(
      z.object({
        createdAt: z.string(),
        level: z.enum(['info', 'error']),
        message: z.string(),
      }),
    )
    .default([]),
})
export type OllamaTask = z.infer<typeof ollamaTaskSchema>

export const ollamaStatusSchema = z.object({
  installed: z.boolean(),
  running: z.boolean(),
  version: z.string().default(''),
  models: z
    .array(
      z.object({
        name: z.string(),
        sizeBytes: z.number().optional(),
      }),
    )
    .default([]),
  recommendedModel: z.object({
    name: z.string(),
    totalMemoryGb: z.number(),
  }),
  task: ollamaTaskSchema,
})
export type OllamaStatus = z.infer<typeof ollamaStatusSchema>

export const ollamaPullRequestSchema = z.object({
  model: z.string().trim().min(1),
})
export type OllamaPullRequest = z.infer<typeof ollamaPullRequestSchema>

export const ollamaJudgeRequestSchema = z.object({
  model: z.string().trim().min(1),
  text: z.string(),
})
export type OllamaJudgeRequest = z.infer<typeof ollamaJudgeRequestSchema>

export const ollamaJudgeResponseSchema = z.object({
  ok: z.boolean(),
  shouldContinue: z.boolean().optional(),
  error: z.string().optional(),
})
export type OllamaJudgeResponse = z.infer<typeof ollamaJudgeResponseSchema>

export const editorSettingsSchema = z.object({
  fontSize: z.number().finite().min(10).max(24).default(13),
  wordWrap: z.boolean().default(false),
  minimap: z.boolean().default(false),
  tabSize: z.union([z.literal(2), z.literal(4)]).default(2),
})
export type EditorSettings = z.infer<typeof editorSettingsSchema>

export const codexPersonalitySettingSchema = z.enum(['default', 'none', 'friendly', 'pragmatic'])
export type CodexPersonalitySetting = z.infer<typeof codexPersonalitySettingSchema>

export const codexPersonalitySchema = z.enum(['none', 'friendly', 'pragmatic'])
export type CodexPersonality = z.infer<typeof codexPersonalitySchema>

/**
 * 点窗口关闭按钮时做什么。
 * - `quit`：走刷盘退出流程（历史默认）。
 * - `minimize`：最小化，任务栏仍保留入口。
 * - `tray`：隐藏窗口并从任务栏移除，只留系统托盘图标。
 */
export const closeBehaviorSchema = z.enum(['quit', 'minimize', 'tray'])
export type CloseBehavior = z.infer<typeof closeBehaviorSchema>

const scheduleTimeSchema = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/)

export const MAX_PROJECT_LAUNCH_TRIGGERS = 48

export const projectScheduleSchema = z.object({
  agent: z.object({
    provider: providerSchema,
    model: z.string().trim().min(1),
    reasoningEffort: z.string().min(1).optional(),
  }).optional(),
  planMode: z.boolean().optional(),
  duration: z.object({
    days: z.number().int().min(1).max(36500),
    until: z.iso.date(),
  }).optional(),
  id: z.string().min(1),
  path: z.string().trim().min(1),
  prompt: z.string().trim().min(1).max(12000),
  time: scheduleTimeSchema,
  extraTimes: z.array(scheduleTimeSchema).optional(),
  days: z.array(z.number().int().min(0).max(6)).min(1).max(7),
  enabled: z.boolean(),
  idle: z.boolean(),
  launch: z.boolean(),
  next: z.number().int().positive(),
  last: z.number().optional(),
  // last 是派发时间，不是完成证明。旧任务没有可核验的关联，不能用同名标题代替。
  lastRun: z.object({
    cardId: z.string().min(1),
    entryId: z.string().min(1).optional(),
    outcome: z.enum(['completed', 'failed', 'stopped']).optional(),
    summary: z.string().max(120).optional(),
  }).optional(),
})
export type ProjectSchedule = z.infer<typeof projectScheduleSchema>

export const appSettingsSchema = z.object({
  projectPreferences: z.array(z.object({
    path: z.string().trim().min(1),
    codexFastMode: z.boolean().optional(),
    replySuggestions: z.boolean().optional(),
  })).optional(),
  projectProfiles: z.array(z.object({
    path: z.string().trim().min(1), provider: providerSchema, profileId: z.string().trim().min(1),
  })).optional(),
  projectSchedules: z.array(projectScheduleSchema).optional(),
  defaultAdminAccess: z.boolean().default(false),
  // 开 = 卡上换模型 / 拧档位只管那一张，新会话一律用设置里的默认（SPEC pin-new-session-defaults）。
  pinNewSessionDefaults: z.boolean().default(false),
  language: appLanguageSchema.default('zh-CN'),
  theme: themeSchema.default('dark'),
  customThemeBase: customThemeBaseSchema.catch('dark').default('dark'),
  customBaseColor: z.string().nullable().catch(null).default(null),
  accentColor: z.string().nullable().catch(null).default(null),
  activeTopTab: topTabNameSchema.default('ambience'),
  editor: editorSettingsSchema.default({ fontSize: 13, wordWrap: false, minimap: false, tabSize: 2 }),
  uiScale: z.number().finite().default(1),
  fontFamily: fontFamilySchema.default('default'),
  fontScale: z.number().finite().default(1),
  lineHeightScale: z.number().finite().default(1),
  resilientProxyEnabled: z.boolean().default(true),
  // 兜底自动重试（src/fallback-retry.ts）：流/连接彻底失败后按 5～30 分钟退避自动续传。
  // 默认开；关掉后卡片直接停在「重连失败」等用户手动续传。
  fallbackRetryEnabled: z.boolean().default(true),
  cliRoutingEnabled: z.boolean().default(true),
  // 逐服务商关掉接口路由（2026-11-20 用户要求接口能单独启用，原来只有一个全开/全关总开关）。
  cliRoutingDisabledProviders: z.array(providerSchema).default([]),
  resilientProxyStallTimeoutSec: z.number().finite().min(10).max(300).default(60),
  codexSilenceTimeoutMinutes: z.number().int().min(1).max(30).default(10),
  resilientProxyMaxRetries: z.number().int().min(-1).max(50).default(6),
  resilientProxyFirstByteTimeoutSec: z.number().finite().min(30).max(600).default(90),
  musicAlbumCoverEnabled: z.boolean().default(false),
  gitCardEnabled: z.boolean().default(true),
  fileTreeCardEnabled: z.boolean().default(true),
  stickyNoteCardEnabled: z.boolean().default(true),
  automationBoardCardEnabled: z.boolean().default(true),
  /**
   * 自动化看板从实验性(默认关)转正为默认开时的一次性迁移标记。
   * 老存档里 `automationBoardCardEnabled: false` 既可能是用户关的、也可能只是旧默认值被写回，
   * 事后无法区分，所以用这个标记把"默认开"补发一次，之后完全尊重用户选择。
   */
  automationBoardCardDefaultApplied: z.boolean().default(true),
  pmCardEnabled: z.boolean().default(true),
  brainstormCardEnabled: z.boolean().default(false),
  experimentalMusicEnabled: z.boolean().default(false),
  experimentalWhiteNoiseEnabled: z.boolean().default(false),
  experimentalWeatherEnabled: z.boolean().default(false),
  experimentalStatsEnabled: z.boolean().default(false),
  agentDoneSoundEnabled: z.boolean().default(false),
  agentDoneSoundVolume: z.number().min(0).max(1).default(0.7),
  allAgentsDoneSoundEnabled: z.boolean().default(false),
  allAgentsDoneSoundVolume: z.number().min(0).max(1).default(0.7),
  workspaceDoneSoundEnabled: z.boolean().default(false),
  workspaceDoneSoundVolume: z.number().min(0).max(1).default(0.7),
  crossProviderSkillReuseEnabled: z.boolean().default(true),
  accessibilitySupportEnabled: z.boolean().default(false),
  closeBehavior: closeBehaviorSchema.default('quit'),
  /**
   * @deprecated v0.20.6 起由 `closeBehavior` 取代，只保留读取能力，供旧存档迁移用。
   * 详见 `normalizeAppSettings`：新字段缺失时才回落到这个布尔值。
   */
  minimizeToTaskbarOnCloseEnabled: z.boolean().optional(),
  autoUrgeEnabled: z.boolean().default(false),
  autoUrgeProfiles: z.array(autoUrgeProfileSchema).default([
    {
      id: defaultAutoUrgeProfileId,
      name: defaultAutoUrgeProfileName,
      message: defaultAutoUrgeMessage,
      successKeyword: defaultAutoUrgeSuccessKeyword,
      judgeMode: 'keyword' as const,
      judgeModel: '',
    },
  ]),
  autoUrgeActiveProfileId: z.string().default(defaultAutoUrgeProfileId),
  autoUrgeMessage: z.string().default(defaultAutoUrgeMessage),
  autoUrgeSuccessKeyword: z.string().default(defaultAutoUrgeSuccessKeyword),
  autoUrgeGlobalControlEnabled: z.boolean().default(false),
  autoUrgeGlobalActive: z.boolean().default(false),
  autoUrgeGlobalProfileId: z.string().default(defaultAutoUrgeProfileId),
  repeatLoopEnabled: z.boolean().default(false),
  // 上下文快满时发送前先自动 /compact（docs/specs/context-usage-auto-compact）。
  autoCompactEnabled: z.boolean().default(true),
  autoCompactThresholdPercent: z.number().finite().min(50).max(95).default(80),
  wakeTimerEnabled: z.boolean().default(true),
  // 新会话的唤醒方式种子：用户上次选的条件/时长。只喂新 Tab，不回溯改写已开的卡，
  // 与默认模型的 per-card 语义一致（AGENTS.md pitfall #40）。
  wakeTimerDefaultMode: wakeTimerModeSchema.default('workspace-agents'),
  wakeTimerDefaultDurationMinutes: z
    .number()
    .finite()
    .min(minWakeTimerDurationMinutes)
    .max(maxWakeTimerDurationMinutes)
    .default(defaultWakeTimerDurationMinutes),
  weatherCity: z.string().default(''),
  // 用户对某一份提示词存档点过「忽略」后记下它的 savedAt，同一份不再提示。
  promptVaultDismissedAt: z.string().default(''),
  // 已弹过「默认模型有更强新型号」提示的 provider:旧>新 键（shared/models.ts MODEL_SUCCESSORS），每条只弹一次。
  acknowledgedModelUpgrades: z.array(z.string()).default([]),
  // 新模型自动发现：已经问过用户（加入或忽略）的 provider:model 键，每个型号只问一次（shared/model-discovery.ts）。
  seenDiscoveredModels: z.array(z.string()).default([]),
  systemPrompt: z.string().default(defaultSystemPrompt),
  modelPromptRules: z.array(modelPromptRuleSchema).default([]),
  reflectionEnabled: z.union([z.boolean(), z.literal('manual')]).default(false),
  reflectionRules: z.array(quickMessageSchema).optional(),
  autoReflectionId: z.string().optional(),
  codexPersonality: codexPersonalitySettingSchema.default('default'),
  codexFastMode: z.boolean().default(false),
  replySuggestions: z.boolean().default(true),
  agentOutsideWorkspaceWriteEnabled: z.boolean().default(true),
  codexDestructiveCommandProtectionEnabled: z.boolean().default(true),
  attackPatternProtectionEnabled: z.boolean().default(false),
  // AI 内存预算（docs/specs/agent-memory-budget）：agent 跑重任务 shell 命令前检查整机资源，超标拒绝。默认开。
  memoryBudgetEnabled: z.boolean().default(false),
  memoryBudgetMinFreeGb: z.number().finite().min(0).max(256).default(8),
  memoryBudgetMinCommitGb: z.number().finite().min(0).max(256).default(8),
  // 整机 CPU 占用上限（%），0 = 不检查 CPU（2026-12-04 加，同一开关）。
  memoryBudgetMaxCpuPercent: z.number().finite().min(0).max(100).default(90),
  // 单个会话连续兜底续传多少分钟仍失败就切到下一个备用接口（docs/specs/provider-profile-failover）。
  providerFailoverEnabled: z.boolean().catch(true).default(true),
  providerFailoverMinutes: z.number().int().min(5).max(240).catch(30).default(30),
  // Claude 父 agent 同时运行子 agent 的上限，注入 CLI 的 CLAUDE_CODE_MAX_CONCURRENT_SUBAGENTS（pitfall #518）。
  claudeMaxConcurrentSubagents: z.number().int().min(1).max(1000).catch(50).default(50),
  codexIsolatedHomeEnabled: z.boolean().default(true),
  // 允许 Agent 使用浏览器（computer use）。默认关：会以用户身份操作已登录网站。
  computerUseEnabled: z.boolean().default(false),
  // 允许 Agent 操控 Windows 桌面（docs/specs/desktop-control-toggle）。默认关：会动真实鼠标键盘。
  desktopControlEnabled: z.boolean().default(false),
  // 自信关闭（docs/specs/confident-close）：Agent 非常确定已解决时自动关会话。默认关。
  confidentCloseEnabled: z.boolean().default(false),
  idleArchiveEnabled: z.boolean().default(false),
  idleArchiveIncludeDrafts: z.boolean().default(false),
  // JEV 快速判断 MCP（docs/specs/jev-mcp-toggle）。默认关；key 只在服务端读，不进 ChatRequest。
  jevEnabled: z.boolean().default(false),
  jevApiKey: z.string().default(''),
  // 留空时按 key 前缀自动选择 JEV 服务地址。
  jevApiUrl: z.string().default(''),
  requestModels: requestModelSettingsSchema.default({
    codex: DEFAULT_CODEX_MODEL,
    claude: DEFAULT_CLAUDE_MODEL,
    gemini: DEFAULT_GEMINI_MODEL,
  }),
  modelReasoningEfforts: modelReasoningEffortsSchema.default({
    codex: {},
    claude: {},
    gemini: {},
  }),
  providerProfiles: providerProfilesSchema.default({
    codex: {
      activeProfileId: '',
      profiles: [],
    },
    claude: {
      activeProfileId: '',
      profiles: [],
    },
    gemini: {
      activeProfileId: '',
      profiles: [],
    },
  }),
  localModelEntries: z.array(localModelEntrySchema).default([]),
  // 模型下拉的可见性覆盖表，键 `${provider}:${model}`；只记用户改过的项，没碰过的跟随内置
  // hiddenFromPicker（存「可见名单」会让以后新上架的型号对存过名单的人永远不出现）。
  modelPickerVisibility: z.record(z.string(), z.boolean()).default({}),
  modelPickerCustomModels: z.array(modelPickerCustomModelSchema).default([]),
  gitAgentModel: z.string().default(DEFAULT_GIT_AGENT_MODEL),
  lastModel: z.object({
    provider: providerSchema,
    model: z.string(),
  }).optional(),
  recentWorkspaces: z.array(recentWorkspaceSchema).default([]),
})
export type AppSettings = z.infer<typeof appSettingsSchema>

export const stickyNoteViewStateSchema = z.object({
  scrollTop: z.number().nonnegative().default(0),
  selectionStart: z.number().int().nonnegative().default(0),
  selectionEnd: z.number().int().nonnegative().default(0),
})
export type StickyNoteViewState = z.infer<typeof stickyNoteViewStateSchema>

export const stickyNoteArchiveEntrySchema = z.object({
  content: z.string().default(''),
  updatedAt: z.string().datetime(),
  viewState: stickyNoteViewStateSchema.optional(),
})
export type StickyNoteArchiveEntry = z.infer<typeof stickyNoteArchiveEntrySchema>

// 监工的默认需求文本。server 与 client 共用，所以放 schema 而不是 i18n：
// 它是一段会被持久化进用户配置的可编辑数据，不是界面文案。
export const defaultAutomationBoardSupervisorRequirement =
  '检查当前看板每个原始需求，以及 agent 结尾交付情况，自行决定是否进行鞭策还是将其移动到已完成列。'
  + '如果是 agent 正在等子任务，就过段时间再看看情况，如果他超过半小时没下文，就训斥一下他让他接着做。'

export const automationBoardTriggerKinds = ['last-item-settled'] as const
export const automationBoardTriggerKindSchema = z.enum(automationBoardTriggerKinds)
export type AutomationBoardTriggerKind = z.infer<typeof automationBoardTriggerKindSchema>

// 触发器是**模板的一个字段**，不是工作区的全局配置（v1 曾经是）。
// 触发一次 = 自动执行一次"把这个模板拖进目标泳道"，不引入任何新的执行语义。
export const automationBoardTemplateTriggerSchema = z.object({
  enabled: z.boolean().default(false),
  kind: automationBoardTriggerKindSchema.default('last-item-settled'),
  // 触发时实例落到哪条道。默认 running = 立即执行。
  lane: automationBoardLaneSchema.default('running'),
  // 同一个模板两次触发之间的最小间隔，防抖。
  minIntervalMinutes: z.number().finite().min(0).max(24 * 60).default(1),
})
export type AutomationBoardTemplateTrigger = z.infer<typeof automationBoardTemplateTriggerSchema>

export const createDefaultAutomationBoardTemplateTrigger =
  (): AutomationBoardTemplateTrigger => ({
    enabled: false,
    kind: 'last-item-settled',
    lane: 'running',
    minIntervalMinutes: 1,
  })

export const automationBoardTemplateSchema = z.object({
  id: z.string().min(1),
  name: z.string().default(''),
  requirement: z.string().default(''),
  provider: providerSchema.default('codex'),
  model: z.string().default(''),
  // 空串 = 跟随设置里该模型记住的默认档位，见 resolveAutomationBoardReasoningEffort。
  reasoningEffort: z.string().default(''),
  // 内置监工旧版写死 'max'，加载时一次性改回空串后打上这个标记 —— 没有它就分不清
  // "旧默认"和"用户后来自己选的最高"，每次加载都会把后者洗掉。
  reasoningEffortFollowsDefaultMigrated: z.boolean().optional(),
  thinkingEnabled: z.boolean().default(true),
  planMode: z.boolean().default(false),
  // 由本模板实例化出来的卡片是否带超管权限（= 能读写本工作区其他会话）。
  // 内置的"看板监工"模板默认为 true，这就是它全部的"监工性"。
  adminAccess: z.boolean().default(false),
  // 随工作区自动种入的默认模板。用户仍可编辑与删除，只是多一个"恢复默认文案"。
  builtIn: z.boolean().default(false),
  trigger: automationBoardTemplateTriggerSchema.default(
    createDefaultAutomationBoardTemplateTrigger(),
  ),
  // 上一次由本模板触发生成、仍活在看板上的实例卡。复用它是为了让监工保有
  // 跨轮上下文；那张卡被删或被拖出看板后这里就作废，下次触发新建一张。
  instanceCardId: z.string().default(''),
  wakeTimerActive: z.boolean().default(false),
  wakeTimerMode: wakeTimerModeSchema.optional(),
  wakeTimerDurationMinutes: z
    .number()
    .finite()
    .min(minWakeTimerDurationMinutes)
    .max(maxWakeTimerDurationMinutes)
    .optional(),
  repeatLoopActive: z.boolean().default(false),
  repeatLoopRemaining: z.number().int().min(0).optional(),
  createdAt: z.string().datetime().optional(),
})
export type AutomationBoardTemplate = z.infer<typeof automationBoardTemplateSchema>

// 模板的生命周期必须长于看板卡片本身（删掉看板 tab 不能丢），所以按
// workspacePath 挂在 AppState 上，与既有 stickyNoteArchive 同构。
export const automationBoardWorkspaceStateSchema = z.object({
  templates: z.array(automationBoardTemplateSchema).default([]),
  /**
   * 看板本身的编排（项 / 泳道宽度 / composer 参数），与模板同级存活。
   *
   * 症状：关掉看板 tab（含右键「关闭其他标签页」这种顺手误伤），整块看板零痕迹
   *   消失 —— 看板卡没有消息，`archiveCardToHistory` 直接返回 null，连一条会话
   *   归档都不留；而项对应的 agent 卡片因为刻意不在 `pane.tabs` 里，就地变成
   *   看不见也删不掉的孤儿（2026-08-13 用户机器现场：10 张孤儿卡 + 0 张看板卡）。
   * 根因：v2 只把**模板**提到了工作区级，items 仍然只挂在卡片上，FR6 立的规矩
   *   "生命周期长于看板卡片"只兑现了一半。
   * 被否决：在 closeTab 里给看板卡加确认弹窗。那既拦不住 moveTab / 换模型 /
   *   崩溃恢复这些同样会带走卡片的路径，也没解决存量孤儿。
   *
   * 卡片上的 `card.automationBoard` 仍是渲染入口，这里是它的持久层真相，
   * 由 reducer 出口的 `mirrorAutomationBoardsToWorkspaces` 单点同步。
   */
  board: automationBoardSchema.optional(),
})
export type AutomationBoardWorkspaceState = z.infer<typeof automationBoardWorkspaceStateSchema>

// v1 的工作区级自动触发配置。已被 template.trigger 取代，这里只保留一个
// **宽松的**解析形状供 state-store 的一次性迁移读取旧存档，绝不再写入。
export const legacyAutomationBoardAutoTriggerSchema = z
  .object({
    enabled: z.boolean().optional(),
    provider: providerSchema.optional(),
    model: z.string().optional(),
    reasoningEffort: z.string().optional(),
    requirement: z.string().optional(),
    minIntervalMinutes: z.number().finite().optional(),
  })
  .passthrough()
export type LegacyAutomationBoardAutoTrigger = z.infer<
  typeof legacyAutomationBoardAutoTriggerSchema
>

export const stickyNoteRequestSchema = z.object({
  workspacePath: z.string().min(1),
  noteId: z.string().min(1),
})
export type StickyNoteRequest = z.infer<typeof stickyNoteRequestSchema>

export const stickyNoteListRequestSchema = z.object({
  workspacePath: z.string().min(1),
})
export type StickyNoteListRequest = z.infer<typeof stickyNoteListRequestSchema>

export const stickyNoteSearchRequestSchema = stickyNoteListRequestSchema.extend({
  query: z.string().max(200).default(''),
})
export type StickyNoteSearchRequest = z.infer<typeof stickyNoteSearchRequestSchema>

export const stickyNoteAttachmentsSchema = z.array(imageAttachmentSchema).max(50).default([])
export type StickyNoteAttachments = z.infer<typeof stickyNoteAttachmentsSchema>

export const stickyNoteSaveRequestSchema = stickyNoteRequestSchema.extend({
  title: z.string(),
  content: z.string(),
  // 旧客户端传整份文档。新客户端声明实际改动，失焦检查点不能覆盖别的卡刚保存的内容。
  changes: z.object({
    content: z.boolean().optional(),
    title: z.boolean().optional(),
    attachments: z.boolean().optional(),
    appendImages: z.boolean().optional(),
    baseUpdatedAt: z.string().optional(),
  }).optional(),
  attachments: stickyNoteAttachmentsSchema,
  checkpoint: z.boolean().default(false),
})
export type StickyNoteSaveRequest = z.infer<typeof stickyNoteSaveRequestSchema>

export const stickyNoteVersionRequestSchema = stickyNoteRequestSchema.extend({
  versionId: z.string().min(1),
})
export type StickyNoteVersionRequest = z.infer<typeof stickyNoteVersionRequestSchema>

export const stickyNoteVersionSummarySchema = z.object({
  id: z.string().min(1),
  createdAt: z.string().datetime(),
  title: z.string(),
  preview: z.string(),
})
export type StickyNoteVersionSummary = z.infer<typeof stickyNoteVersionSummarySchema>

export const stickyNoteSummarySchema = z.object({
  noteId: z.string().min(1),
  title: z.string(),
  fileName: z.string().min(1),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
  preview: z.string(),
})
export type StickyNoteSummary = z.infer<typeof stickyNoteSummarySchema>

export const stickyNoteListResponseSchema = z.object({
  notes: z.array(stickyNoteSummarySchema).default([]),
})
export type StickyNoteListResponse = z.infer<typeof stickyNoteListResponseSchema>

export const stickyNoteDocumentSchema = stickyNoteSummarySchema.extend({
  content: z.string(),
  attachments: stickyNoteAttachmentsSchema,
  versions: z.array(stickyNoteVersionSummarySchema).default([]),
})
export type StickyNoteDocument = z.infer<typeof stickyNoteDocumentSchema>

export const stickyNoteVersionDocumentSchema = z.object({
  version: z.literal(1),
  id: z.string().min(1),
  createdAt: z.string().datetime(),
  title: z.string(),
  content: z.string(),
  attachments: stickyNoteAttachmentsSchema,
})
export type StickyNoteVersionDocument = z.infer<typeof stickyNoteVersionDocumentSchema>

export const appStateSchema = z.object({
  version: z.literal(1),
  settings: appSettingsSchema.default({
    defaultAdminAccess: false,
    pinNewSessionDefaults: false,
    language: 'zh-CN',
    theme: 'dark',
    customThemeBase: 'dark',
    customBaseColor: null,
    accentColor: null,
    activeTopTab: 'ambience',
    editor: { fontSize: 13, wordWrap: false, minimap: false, tabSize: 2 },
    uiScale: 1,
    fontFamily: 'default',
    fontScale: 1,
    lineHeightScale: 1,
    resilientProxyEnabled: true,
    fallbackRetryEnabled: true,
    cliRoutingEnabled: true,
    cliRoutingDisabledProviders: [],
    resilientProxyStallTimeoutSec: 60,
    codexSilenceTimeoutMinutes: 10,
    resilientProxyMaxRetries: 6,
    resilientProxyFirstByteTimeoutSec: 90,
    musicAlbumCoverEnabled: false,
    gitCardEnabled: true,
    fileTreeCardEnabled: true,
    stickyNoteCardEnabled: true,
    automationBoardCardEnabled: true,
    automationBoardCardDefaultApplied: true,
    pmCardEnabled: true,
    brainstormCardEnabled: false,
    experimentalMusicEnabled: false,
    experimentalWhiteNoiseEnabled: false,
    experimentalWeatherEnabled: false,
    experimentalStatsEnabled: false,
    agentDoneSoundEnabled: false,
    agentDoneSoundVolume: 0.7,
    allAgentsDoneSoundEnabled: false,
    allAgentsDoneSoundVolume: 0.7,
    workspaceDoneSoundEnabled: false,
    workspaceDoneSoundVolume: 0.7,
    crossProviderSkillReuseEnabled: true,
    accessibilitySupportEnabled: false,
    closeBehavior: 'quit',
    autoUrgeEnabled: false,
    autoUrgeProfiles: [
      {
        id: defaultAutoUrgeProfileId,
        name: defaultAutoUrgeProfileName,
        message: defaultAutoUrgeMessage,
        successKeyword: defaultAutoUrgeSuccessKeyword,
        judgeMode: 'keyword' as const,
        judgeModel: '',
      },
    ],
    autoUrgeActiveProfileId: defaultAutoUrgeProfileId,
    autoUrgeMessage: defaultAutoUrgeMessage,
    autoUrgeSuccessKeyword: defaultAutoUrgeSuccessKeyword,
    autoUrgeGlobalControlEnabled: false,
    autoUrgeGlobalActive: false,
    autoUrgeGlobalProfileId: defaultAutoUrgeProfileId,
    repeatLoopEnabled: false,
    autoCompactEnabled: true,
    autoCompactThresholdPercent: 80,
    wakeTimerEnabled: true,
    wakeTimerDefaultMode: 'workspace-agents' as const,
    wakeTimerDefaultDurationMinutes: defaultWakeTimerDurationMinutes,
    weatherCity: '',
    promptVaultDismissedAt: '',
    acknowledgedModelUpgrades: [],
    seenDiscoveredModels: [],
    systemPrompt: defaultSystemPrompt,
    modelPromptRules: [],
    reflectionEnabled: false,
    codexPersonality: 'default',
    codexFastMode: false,
    replySuggestions: true,
    agentOutsideWorkspaceWriteEnabled: true,
    codexDestructiveCommandProtectionEnabled: true,
    attackPatternProtectionEnabled: false,
    memoryBudgetEnabled: false,
    memoryBudgetMinFreeGb: 8,
    memoryBudgetMinCommitGb: 8,
    memoryBudgetMaxCpuPercent: 90,
    providerFailoverEnabled: true,
    providerFailoverMinutes: 30,
    claudeMaxConcurrentSubagents: 50,
    codexIsolatedHomeEnabled: true,
    computerUseEnabled: false,
    desktopControlEnabled: false,
    confidentCloseEnabled: false,
    idleArchiveEnabled: false,
    idleArchiveIncludeDrafts: false,
    jevEnabled: false,
    jevApiKey: '',
    jevApiUrl: '',
    requestModels: {
      codex: DEFAULT_CODEX_MODEL,
      claude: DEFAULT_CLAUDE_MODEL,
      gemini: DEFAULT_GEMINI_MODEL,
    },
    modelReasoningEfforts: {
      codex: {},
      claude: {},
      gemini: {},
    },
    providerProfiles: {
      codex: {
        activeProfileId: '',
        profiles: [],
      },
      claude: {
        activeProfileId: '',
        profiles: [],
      },
      gemini: {
        activeProfileId: '',
        profiles: [],
      },
    },
    localModelEntries: [],
    modelPickerVisibility: {},
    modelPickerCustomModels: [],
    gitAgentModel: DEFAULT_GIT_AGENT_MODEL,
    recentWorkspaces: [],
  }),
  columns: z.array(boardColumnSchema),
  archivedDocks: z.array(dockArchiveSchema).optional(),
  // Renderer-only intent carried through the save that follows restoreDock.
  // It is cleared before this field is written to disk.
  restoredDockKeys: z.array(z.string()).optional(),
  sessionHistory: z.array(sessionHistoryEntrySchema).default([]),
  stickyNoteArchive: z.record(z.string(), stickyNoteArchiveEntrySchema).default({}),
  // Keyed by workspacePath, like stickyNoteArchive above.
  automationBoards: z.record(z.string(), automationBoardWorkspaceStateSchema).default({}),
  updatedAt: z.string().datetime(),
})
export type AppState = z.infer<typeof appStateSchema>

export const stateRecoveryIssueKindSchema = z.enum(['corrupted-wal', 'newer-temp-state'])
export type StateRecoveryIssueKind = z.infer<typeof stateRecoveryIssueKindSchema>

export const stateRecoveryOptionSourceSchema = z.enum(['current-state', 'snapshot', 'temp-state'])
export type StateRecoveryOptionSource = z.infer<typeof stateRecoveryOptionSourceSchema>

export const stateRecoveryIssueSchema = z.object({
  kind: stateRecoveryIssueKindSchema,
  fileName: z.string().min(1),
  updatedAt: z.string().datetime().optional(),
  details: z.string().default(''),
})
export type StateRecoveryIssue = z.infer<typeof stateRecoveryIssueSchema>

export const stateRecoveryOptionSchema = z.object({
  id: z.string().min(1),
  source: stateRecoveryOptionSourceSchema,
  fileName: z.string().min(1),
  updatedAt: z.string().datetime().optional(),
  recommended: z.boolean().default(false),
})
export type StateRecoveryOption = z.infer<typeof stateRecoveryOptionSchema>

export const startupStateRecoverySchema = z.object({
  issues: z.array(stateRecoveryIssueSchema).min(1),
  options: z.array(stateRecoveryOptionSchema).min(1),
  currentOptionId: z.string().min(1),
})
export type StartupStateRecovery = z.infer<typeof startupStateRecoverySchema>

export const desktopRuntimeKindSchema = z.enum(['dev', 'release'])
export type DesktopRuntimeKind = z.infer<typeof desktopRuntimeKindSchema>

export const recentCrashRecoverySchema = z.object({
  crashedAt: z.string().datetime(),
  errorSummary: z.string().default(''),
  sessionHistoryEntryIds: z.array(z.string().min(1)).default([]),
  runtimeKind: desktopRuntimeKindSchema.optional(),
})
export type RecentCrashRecovery = z.infer<typeof recentCrashRecoverySchema>

export const interruptedSessionResumeModeSchema = z.enum(['resume', 'retry-last-user-message'])
export type InterruptedSessionResumeMode = z.infer<typeof interruptedSessionResumeModeSchema>

export const interruptedSessionEntrySchema = z.object({
  columnId: z.string().min(1),
  cardId: z.string().min(1),
  title: z.string().default(''),
  provider: providerSchema,
  sessionId: z.string().optional(),
  sessionModel: z.string().optional(),
  recoverable: z.boolean().default(false),
  resumeMode: interruptedSessionResumeModeSchema.default('resume'),
  resumePrompt: z.string().default(''),
  resumeAttachments: z.array(imageAttachmentSchema).default([]),
  // 关 IDE 时还在跑的子 agent（取最新 status 快照里的 running/pendingInit），续跑时点名让模型原地续上。
  interruptedAgents: z
    .array(
      z.object({
        threadId: z.string().min(1),
        nickname: z.string().optional(),
        role: z.string().optional(),
        model: z.string().optional(),
        message: z.string().optional(),
        workflowRunId: z.string().optional(),
        workflowScriptPath: z.string().optional(),
      }),
    )
    .default([]),
})
export type InterruptedSessionEntry = z.infer<typeof interruptedSessionEntrySchema>

export const interruptedSessionRecoverySchema = z.object({
  entries: z.array(interruptedSessionEntrySchema).min(1),
})
export type InterruptedSessionRecovery = z.infer<typeof interruptedSessionRecoverySchema>

// 最近一次自定义的系统提示词，存在 state.json 之外。只在当前设置已回落到默认时才随启动下发，
// 让用户一键找回；见 server/prompt-vault.ts。
export const promptVaultEntrySchema = z.object({
  systemPrompt: z.string(),
  modelPromptRules: z.array(modelPromptRuleSchema).default([]),
  savedAt: z.string(),
})
export type PromptVaultEntry = z.infer<typeof promptVaultEntrySchema>

export const appStateRecoverySchema = z.object({
  startup: startupStateRecoverySchema.nullable().default(null),
  recentCrash: recentCrashRecoverySchema.nullable().default(null),
  interruptedSessions: interruptedSessionRecoverySchema.nullable().default(null),
  promptVault: promptVaultEntrySchema.nullable().default(null),
})
export type AppStateRecovery = z.infer<typeof appStateRecoverySchema>

export const appStateLoadResponseSchema = z.object({
  state: appStateSchema,
  recovery: appStateRecoverySchema.default({
    startup: null,
    recentCrash: null,
    interruptedSessions: null,
    promptVault: null,
  }),
})
export type AppStateLoadResponse = z.infer<typeof appStateLoadResponseSchema>

export const stateRecoverySelectionSchema = z.object({
  optionId: z.string().min(1),
})
export type StateRecoverySelection = z.infer<typeof stateRecoverySelectionSchema>

export const rendererCrashSourceSchema = z.enum(['window-error', 'unhandled-rejection', 'react-boundary'])
export type RendererCrashSource = z.infer<typeof rendererCrashSourceSchema>

export const rendererCrashCaptureRequestSchema = z.object({
  source: rendererCrashSourceSchema,
  message: z.string().min(1),
  stack: z.string().default(''),
  state: appStateSchema,
})
export type RendererCrashCaptureRequest = z.infer<typeof rendererCrashCaptureRequestSchema>

export const providerStatusSchema = z.object({
  provider: providerSchema,
  available: z.boolean(),
  command: z.string().optional(),
  note: z.string().optional(),
})
export type ProviderStatus = z.infer<typeof providerStatusSchema>

export const setupLogSchema = z.object({
  createdAt: z.string().datetime(),
  level: z.enum(['info', 'error']).default('info'),
  message: z.string(),
})
export type SetupLog = z.infer<typeof setupLogSchema>

export const setupStatusSchema = z.object({
  state: z.enum(['idle', 'running', 'success', 'error', 'unsupported']),
  message: z.string().optional(),
  startedAt: z.string().datetime().optional(),
  finishedAt: z.string().datetime().optional(),
  logs: z.array(setupLogSchema).default([]),
})
export type SetupStatus = z.infer<typeof setupStatusSchema>

export const setupRunRequestSchema = z.object({
  mode: z.enum(['install-missing', 'update-cli']).default('install-missing'),
  cli: z.enum(['all', 'claude', 'codex', 'gemini']).default('all'),
  version: z.string().default('latest'),
})
export type SetupRunRequestInput = z.input<typeof setupRunRequestSchema>
export type SetupRunRequest = z.infer<typeof setupRunRequestSchema>

export const environmentCheckIdSchema = z.enum(['git', 'node', 'claude', 'codex', 'gemini'])
export type EnvironmentCheckId = z.infer<typeof environmentCheckIdSchema>

export const environmentCheckSchema = z.object({
  id: environmentCheckIdSchema,
  label: z.string().min(1),
  available: z.boolean(),
  // 可选 provider（Gemini）：缺失只做提示，不计入 environment.ready、不触发引导弹窗。
  optional: z.boolean().optional(),
})
export type EnvironmentCheck = z.infer<typeof environmentCheckSchema>

export const onboardingStatusSchema = z.object({
  environment: z.object({
    ready: z.boolean(),
    checks: z.array(environmentCheckSchema).default([]),
  }),
  ccSwitch: z.object({
    available: z.boolean(),
    source: z.string().min(1).optional(),
  }),
})
export type OnboardingStatus = z.infer<typeof onboardingStatusSchema>

export const codexSandboxModeSchema = z.enum(['read-only', 'workspace-write', 'danger-full-access'])
export type CodexSandboxMode = z.infer<typeof codexSandboxModeSchema>

export const chatRequestSchema = z.object({
  provider: providerSchema,
  workspacePath: z.string().min(1),
  model: z.string().optional().default(''),
  // 卡片钉住的供应商配置 id（docs/specs/per-card-provider-profile）；省略 = 跟随全局。
  profileId: z.string().optional(),
  agentEngine: agentEngineSchema.optional(),
  reasoningEffort: z.string().default('max'),
  thinkingEnabled: z.boolean().default(true),
  planMode: z.boolean().default(false),
  // 卡片上的 Ultracode 勾选项，与 reasoningEffort 正交（仅 Claude 生效）。
  ultracode: z.boolean().optional(),
  // 卡片上长期勾选的 Codex persistent 长任务（仅 GPT-6.3 Astra 生效）。
  persistentMode: z.boolean().optional(),
  streamId: z.string().min(1).optional(),
  sessionId: z.string().optional(),
  // Card identity lets the Claude keepalive pool key long-lived CLI processes
  // and route unsolicited turns (background-task wake-ups) back to the card.
  cardId: z.string().min(1).optional(),
  // A poisoned upstream turn may be a keepalive-specific compatibility failure.
  // Recovery can explicitly use a fresh one-shot CLI process without changing
  // the normal per-card keepalive behavior.
  forceClaudeSingleShot: z.boolean().optional(),
  // 只请求检查原生失败尾巴；不能单靠这个标志换号、回滚或清空会话。
  recoverClaudeFailedTip: z.literal(true).optional(),
  language: appLanguageSchema.default('zh-CN'),
  systemPrompt: z.string().default(defaultSystemPrompt),
  modelPromptRules: z.array(modelPromptRuleSchema).default([]),
  crossProviderSkillReuseEnabled: z.boolean().default(true),
  prompt: z.string().default(''),
  attachments: z.array(imageAttachmentSchema).default([]),
  archiveRecallCardId: z.string().min(1).optional(),
  repeatLoopRound: z.object({
    run: z.number().int().positive(),
    total: z.number().int().positive().optional(),
  }).refine(({ run, total }) => total === undefined || run <= total).optional(),
  archiveRecall: archiveRecallSnapshotSchema.optional(),
  // One-shot handoff or the unseen suffix on return. Native results stay on the backend.
  modelTransfer: z.object({
    source: contextTransferSchema,
    otherSources: z.array(contextTransferSchema).max(3).optional(),
    messages: z.array(chatMessageSchema),
    latestTurn: z.string(),
    after: z.object({ afterMessageId: z.string().min(1), afterCreatedAt: z.string().optional() }).optional(),
    priorUsage: z.object({ used: z.number().nonnegative(), size: z.number().positive() }).optional(),
  }).optional(),
  sandboxMode: codexSandboxModeSchema.optional(),
  // 只读回合（Git 卡 AI 分析）：各 CLI 用原生方式落实——Codex 只读沙箱、Claude dontAsk、
  // Gemini 无头 default 审批（自动排除 shell/编辑/写文件）。2026-10-17 Git 卡可走 Claude/Gemini 后，
  // 只给 Codex 的 sandboxMode 守不住别的 CLI。optional：服务端只认 === true。
  readOnly: z.boolean().optional(),
  // 禁止派发子 Agent（接口页「智能对比」等单模型评测场景，docs/specs/routing-smart-compare）。
  // 三家 CLI 均在工具/特性与系统提示两层落实。optional：服务端只认 === true。
  disableSubagents: z.boolean().optional(),
  approvalPolicy: codexApprovalPolicySchema.optional(),
  networkAccessEnabled: z.boolean().optional(),
  agentOutsideWorkspaceWriteEnabled: z.boolean().default(true),
  codexDestructiveCommandProtectionEnabled: z.boolean().default(true),
  attackPatternProtectionEnabled: z.boolean().default(false),
  codexIsolatedHomeEnabled: z.boolean().default(true),
  // AI 内存预算（docs/specs/agent-memory-budget）：只在设置开启时带；省略 = 关闭。
  // 阈值经环境变量交给 PreToolUse 钩子，钩子命令文本保持各卡一致（pitfall #206）。
  memoryBudget: z
    .object({
      minFreeGb: z.number().finite().min(0).max(256),
      minCommitGb: z.number().finite().min(0).max(256),
      // optional：旧渲染进程不带，钩子按默认 90% 检查。
      maxCpuPercent: z.number().finite().min(0).max(100).optional(),
    })
    .optional(),
  // 这一回合是否注入浏览器控制 MCP（两条 provider 共用，见 docs/specs/computer-use-toggle）。
  // optional 而非 default(false)：renderer 侧 ChatRequest 是输出类型，default 会让所有
  // 请求构造点（Brainstorm / Git Agent / 白噪音…）都被迫补这个字段；服务端只认 === true。
  computerUseEnabled: z.boolean().optional(),
  // 同上：注入 Windows 桌面操控 MCP（docs/specs/desktop-control-toggle）。
  desktopControlEnabled: z.boolean().optional(),
  // 同上：系统提示里带不带「自信关闭」约定（docs/specs/confident-close）。
  confidentCloseEnabled: z.boolean().optional(),
  replySuggestions: z.boolean().optional(),
  // 同上：只在设置打开时带，服务端只认 === true；key 由服务端从 state 读取。
  jevEnabled: z.boolean().optional(),
  jevApiUrl: z.string().optional(),
  personality: codexPersonalitySchema.optional(),
  serviceTier: z.literal('priority').optional(),
  // 这一回合不是用户发起、而是 App 自己发的：目前只有上下文快满时的自动 /compact
  // （docs/specs/context-usage-auto-compact）。只给手机监工用——不把它当用户消息镜像、
  // 不为它响铃 / 弹「跑完了」。普通回合不带；只认这一个值，别的来源一律拒收。
  origin: z.literal('auto-compact').optional(),
  // 只用于诊断：这一回合是哪个入口发出的（composer / auto-urge / stream-recovery …）。
  // 症状：已答完的空闲卡十几分钟后被塞一条「Please continue.」，agent 当成用户批准
  //   擅自动手（2026-12-04 会话 bc119f06、11-18 会话 5a1321e6 两例）。
  // 根因查不出：空发送有七八个入口，服务端从不记来源。服务端只在空发送时把它写进日志。
  sendSource: z.string().max(64).optional(),
  // 这一回合带超管权限（card.adminAccess === true），是唯一会把工作区 MCP
  // 接进 provider 启动的回合。`selfCardId` 让 MCP 侧把请求方自己从会话清单里
  // 滤掉 —— 否则模型会把自己列出来再给自己发消息。
  adminAccess: z
    .object({
      columnId: z.string().min(1),
      selfCardId: z.string().min(1),
    })
    .optional(),
}).refine((value) => {
  const hasPrompt = value.prompt.trim().length > 0
  const hasAttachments = value.attachments.length > 0
  const hasResumeSession = typeof value.sessionId === 'string' && value.sessionId.trim().length > 0

  return hasPrompt || hasAttachments || hasResumeSession
}, {
  message: 'A prompt or image attachment is required.',
})
type ParsedChatRequest = z.infer<typeof chatRequestSchema>
export type ChatRequest = Omit<
  ParsedChatRequest,
  | 'agentOutsideWorkspaceWriteEnabled'
  | 'codexDestructiveCommandProtectionEnabled'
  | 'attackPatternProtectionEnabled'
  | 'codexIsolatedHomeEnabled'
> & Partial<
  Pick<
    ParsedChatRequest,
    | 'agentOutsideWorkspaceWriteEnabled'
    | 'codexDestructiveCommandProtectionEnabled'
    | 'attackPatternProtectionEnabled'
    | 'codexIsolatedHomeEnabled'
  >
>

// 手机远程监工的写命令：由手机页面 POST 到主进程的监工服务，再转发进渲染
// 进程复用电脑端同一条 handler 路径执行（渲染进程是 board state 唯一主人）。
export const remoteMonitorCommandSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('send-message'),
    cardId: z.string().min(1),
    // 可以只发图不写字；「字和图都没有」由下面的 superRefine 拦。
    prompt: z.string(),
    // 远程页面贴的图：先经 POST /api/attachments 存进主机的附件目录，这里只带回执。
    attachments: z.array(imageAttachmentSchema).max(16).optional(),
  }),
  z.object({
    type: z.literal('stop-stream'),
    cardId: z.string().min(1),
  }),
  // 对方关掉自己经派发链接开的会话；主机这边对应的 tab 跟着关（进历史会话，可恢复）。
  // 服务端只放行「本链接创建的卡」，放开了项目权限也关不了主机的会话。
  // 2026-12-02 起全权链接（主机本人的手机监工）也能关任意会话：byOwner 只由服务端按令牌盖戳，
  // 客户端自报的一律被覆盖；电脑端没有这个戳时仍只关对方经派发链接开的会话。
  z.object({
    type: z.literal('close-tab'),
    cardId: z.string().min(1),
    byOwner: z.boolean().optional(),
  }),
  z.object({
    type: z.literal('add-tab'),
    columnId: z.string().min(1),
    // 派发链接建会话时由服务端生成并登记归属（lan-remote-dispatch SPEC）；手机监工不传。
    cardId: z.string().min(1).optional(),
    // 2026-12-04：新会话默认用对方这台设备上次用过的模型/档位（页面 localStorage 记的）。
    // 服务端按选择器同源名单校验，不合法就整组丢掉，回退主机默认。
    provider: providerSchema.optional(),
    model: z.string().optional(),
    reasoningEffort: z.string().min(1).optional(),
  }),
  z.object({
    type: z.literal('set-card-model'),
    cardId: z.string().min(1),
    provider: providerSchema,
    // 空串 = "跟随 provider 默认模型"，与电脑端选择器的第一个选项一致。
    model: z.string(),
  }),
  z.object({
    type: z.literal('set-card-reasoning-effort'),
    cardId: z.string().min(1),
    reasoningEffort: z.string().min(1),
  }),
]).superRefine((command, ctx) => {
  if (
    command.type === 'send-message' &&
    command.prompt.trim().length === 0 &&
    (command.attachments?.length ?? 0) === 0
  ) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'A message needs text or an image.' })
  }
})
export type RemoteMonitorCommand = z.infer<typeof remoteMonitorCommandSchema>

// 局域网远程派发（docs/specs/lan-remote-dispatch）：own = 对方只看得到自己建的会话；
// project = 放开到绑定项目的全部会话。
export const remoteDispatchAccessSchema = z.enum(['own', 'project'])
export type RemoteDispatchAccess = z.infer<typeof remoteDispatchAccessSchema>

export const remoteDispatchCreateRequestSchema = z.object({
  columnId: z.string().min(1),
  access: remoteDispatchAccessSchema.optional(),
})

export const remoteDispatchAccessRequestSchema = z.object({
  id: z.string().min(1),
  access: remoteDispatchAccessSchema,
})

export const remoteDispatchLinkSchema = z.object({
  id: z.string().min(1),
  columnId: z.string().min(1),
  projectName: z.string(),
  url: z.string().min(1),
  access: remoteDispatchAccessSchema,
  createdAt: z.number(),
  cardCount: z.number().int(),
  clientCount: z.number().int(),
  // 对方用量（A5）：本链接开的会话累计 token、最近活跃时间（epoch ms，null = 还没人用过）。
  // 带默认值：主进程还是旧后端时弹窗照样能解析。
  usageTokens: z.number().nonnegative().default(0),
  lastActiveAt: z.number().nullable().default(null),
  lanFallback: z.boolean(),
})
export type RemoteDispatchLink = z.infer<typeof remoteDispatchLinkSchema>

// 超管权限 MCP 的写命令。与手机监工同一条规矩：桥接服务自身绝不改 state，
// 命令一律转发进渲染进程复用电脑端 handler（"移到某道"因此自动带上正确的
// 中断/执行语义，而不是绕过 resolveAutomationBoardTransition 自己实现一遍）。
//
// 命令只带 `columnId` 而不带 `boardCardId`：目标看板由渲染端解析（该卡已在
// 某个看板里就用那个，否则用本列第一张看板卡），因为"哪张看板"是 state 的
// 事实，模型不该也无法知道。
// 新建会话只能落在这两道里。`done` 被刻意排除：一张刚建出来、一句话没说的卡
// 不可能"已交付"，而超管看不到 UI，只能靠返回文本理解发生了什么 —— 静默把
// `done` 降级成 `standby` 会让它带着错误的世界模型继续决策，所以宁可报错。
export const workspaceAdminCreatableLanes = ['standby', 'running'] as const
export const workspaceAdminCreatableLaneSchema = z.enum(workspaceAdminCreatableLanes)

export const workspaceAdminCommandSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('admin-move-session-to-lane'),
    columnId: z.string().min(1),
    cardId: z.string().min(1),
    lane: automationBoardLaneSchema,
  }),
  z.object({
    type: z.literal('admin-send-session-message'),
    columnId: z.string().min(1),
    cardId: z.string().min(1),
    message: z.string().min(1),
  }),
  z.object({
    type: z.literal('admin-set-session-wake-timer'),
    columnId: z.string().min(1),
    cardId: z.string().min(1),
    mode: wakeTimerModeSchema,
    durationMinutes: z
      .number()
      .finite()
      .min(minWakeTimerDurationMinutes)
      .max(maxWakeTimerDurationMinutes)
      .optional(),
    // 点名等待：非空时写进目标卡的 `wakeTimerTargetCardIds`，`durationMinutes`
    // 这时是兜底上限而不是"干等 N 分钟"。省略 = 按 mode 走老路并清掉旧名单。
    targetCardIds: z.array(z.string().min(1)).optional(),
  }),
  // 唯一一条目标卡还不存在的命令，因此没有 `cardId`。落位同样由渲染端解析：
  // 本列有看板就建成看板项，没有就建成普通 tab 会话 —— 空工作区（一张卡都没有，
  // 因此也没有看板卡）正是这个工具存在的理由，那种情况下失败就等于没做。
  //
  // 刻意不带 `adminAccess`：超管权限一旦能由超管自己授予就会自我复制，
  // 而用户在界面上只授权过一次。授予点必须留在用户手里。
  z.object({
    type: z.literal('admin-create-session'),
    columnId: z.string().min(1),
    requirement: z.string().min(1),
    lane: workspaceAdminCreatableLaneSchema,
    provider: providerSchema.optional(),
    model: z.string().min(1).optional(),
  }),
  // 唯一一条把**调用者自己**当目标的命令：超管注册「等这些会话跑完再叫醒我」。
  //
  // `cardId` 是超管自己，取自 MCP 子进程的 SELF_CARD_ID 环境变量而**不是模型入参** ——
  // 允许模型指定"叫醒谁"就等于给了它替别的会话安排唤醒的能力，而那是
  // `set_session_wake_timer` 的地盘，两者混在一起会让"谁被唤醒"不可预测。
  //
  // `targetCardIds` 为空数组 = "本工作区当前所有其它 agent 会话"，由渲染端解析：
  // 哪些卡算 agent 是 state 的事实，模型手里的镜像随时可能已经过期。
  //
  // `timeoutMinutes` 不是可有可无的保险：被打断、报错、或从没开跑的目标卡
  // **永远不会发出完成广播**（`scheduleStableWakeTimerCompletion` 只在正常
  // terminal 完成时被调用），没有上界就是一次永久挂起。
  z.object({
    type: z.literal('admin-await-sessions'),
    columnId: z.string().min(1),
    cardId: z.string().min(1),
    targetCardIds: z.array(z.string().min(1)),
    note: z.string().min(1),
    timeoutMinutes: z
      .number()
      .finite()
      .min(minWakeTimerDurationMinutes)
      .max(maxWakeTimerDurationMinutes),
  }),
])
export type WorkspaceAdminCommand = z.infer<typeof workspaceAdminCommandSchema>

export const workspaceAdminAwaitDefaultTimeoutMinutes = 60

// 渲染进程主动推给主进程的实时工作区镜像。读盘快照在流式期间被刻意节流
// （pitfall 54/114），对超管会话太旧；这份镜像极小且有界，几 KB 级。
//
// 作用域是**一整个工作区列**，不只是某张看板：超管权限的语义是"操作其他
// 会话"，普通 tab 里的会话同样在内。
export const workspaceSessionMirrorItemSchema = z.object({
  cardId: z.string().min(1),
  title: z.string().default(''),
  provider: z.string().default(''),
  model: z.string().default(''),
  status: z.string().default('idle'),
  backgroundWorkPending: z.boolean().default(false),
  // 这张卡在某张看板里的位置。普通 tab 会话没有这一段。
  board: z
    .object({
      boardCardId: z.string().min(1),
      lane: automationBoardLaneSchema,
      requirement: z.string().default(''),
      startedAt: z.string().optional(),
      completedAt: z.string().optional(),
    })
    .optional(),
  // 是否作为一个真正的 pane tab 展现。与 board 互斥（一张卡只可能是其中之一）。
  isTab: z.boolean().default(false),
  wakeTimerActive: z.boolean().default(false),
  wakeTimerWakeAt: z.string().optional(),
  repeatLoopActive: z.boolean().default(false),
  // 最后一条消息的 createdAt —— 判断"超过半小时没下文"的依据。
  lastActivityAt: z.string().optional(),
  lastMessagePreview: z.string().default(''),
  messageCount: z.number().int().nonnegative().default(0),
  // 最近若干条转录，供 read_session 直接读。刻意随镜像一起推而不是另开一条
  // 请求/应答通道：载荷有界（条数 × 单条字符都封顶），2 秒级的陈旧无影响。
  recentEntries: z
    .array(
      z.object({
        id: z.string().min(1),
        role: z.string().default(''),
        content: z.string().default(''),
        kind: z.string().optional(),
        createdAt: z.string().optional(),
      }),
    )
    .default([]),
})
export type WorkspaceSessionMirrorItem = z.infer<typeof workspaceSessionMirrorItemSchema>

// 镜像的硬预算。发送端（渲染进程）与接收端（server session 的 publish）**各跑
// 一遍**，这样新增一个调用方也无法绕过上限把整段转录送出程序边界（pitfall 183）。
export const workspaceMirrorRequirementMaxChars = 2000
export const workspaceMirrorPreviewMaxChars = 400
export const workspaceMirrorEntryMaxChars = 600
export const workspaceMirrorEntryLimit = 12

export const workspaceSessionMirrorSchema = z.object({
  columnId: z.string().min(1),
  // 工作区列标题（如 "brain"）。超管跨工作区后靠它认出模型嘴里的"那个工作区"。
  // 默认空串：旧镜像载荷照样能过校验。
  title: z.string().default(''),
  workspacePath: z.string().default(''),
  generatedAt: z.string().datetime(),
  // 本列所有看板容器卡的 id，供 MCP 侧解释"换道会落到哪张看板"。
  boardCardIds: z.array(z.string().min(1)).default([]),
  sessions: z.array(workspaceSessionMirrorItemSchema).default([]),
})
export type WorkspaceSessionMirror = z.infer<typeof workspaceSessionMirrorSchema>

// Lossless conversation fork: ask the backend to copy the provider's native
// session file cut before a user message or through a loop answer. A null sessionId
// response means "no native fork was possible" and the renderer falls back to
// the seeded-transcript replay path.
export const forkSessionRequestSchema = z.object({
  accountId: providerAccountSchema.optional(),
  provider: providerSchema,
  workspacePath: z.string().min(1),
  sessionId: z.string().min(1),
  forkPoint: z.object({
    content: z.string(),
    createdAt: z.string().datetime().optional(),
    // 循环续聊保留指定助手答复；普通分叉仍在用户提问前截断。
    afterAssistant: z.literal(true).optional(),
  }),
}).refine(matchesProviderAccount)
export type ForkSessionRequest = z.infer<typeof forkSessionRequestSchema>

export const forkSessionResponseSchema = z.object({
  sessionId: z.string().nullable(),
})
export type ForkSessionResponse = z.infer<typeof forkSessionResponseSchema>

// Fact-check before stream recovery auto-resume: ask the provider's native
// on-disk session transcript whether the last turn actually finished. Only
// Claude is supported for now; other providers report 'unknown' (fail-open,
// caller keeps the existing resume behavior).
export const nativeTurnCompletionRequestSchema = z.object({
  accountId: providerAccountSchema.optional(),
  provider: providerSchema,
  sessionId: z.string().min(1),
}).refine(matchesProviderAccount)
export type NativeTurnCompletionRequest = z.infer<typeof nativeTurnCompletionRequestSchema>

export const nativeTurnCompletionResponseSchema = z.object({
  completion: z.enum(['completed', 'incomplete', 'unknown']),
})
export type NativeTurnCompletionResponse = z.infer<typeof nativeTurnCompletionResponseSchema>

export const attachmentUploadRequestSchema = z.object({
  fileName: z.string().min(1).optional(),
  mimeType: imageAttachmentMimeTypeSchema,
  dataBase64: z.string().min(1),
})
export type AttachmentUploadRequest = z.infer<typeof attachmentUploadRequestSchema>

export const ccSwitchImportRequestSchema = z
  .object({
    mode: z.enum(['default', 'upload']),
    fileName: z.string().min(1).optional(),
    dataBase64: z.string().min(1).optional(),
  })
  .superRefine((value, ctx) => {
    if (value.mode === 'upload') {
      if (!value.fileName) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['fileName'],
          message: 'A file name is required when importing an uploaded file.',
        })
      }

      if (!value.dataBase64) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['dataBase64'],
          message: 'File contents are required when importing an uploaded file.',
        })
      }
    }
  })
export type CcSwitchImportRequest = z.infer<typeof ccSwitchImportRequestSchema>

export const ccSwitchImportProfileSchema = z.object({
  sourceId: z.string().min(1),
  provider: providerSchema,
  name: z.string().default(''),
  apiKey: z.string().default(''),
  baseUrl: z.string().default(''),
  active: z.boolean().default(false),
})
export type CcSwitchImportProfile = z.infer<typeof ccSwitchImportProfileSchema>

export const ccSwitchImportResponseSchema = z.object({
  source: z.string().min(1),
  importedProfiles: z.array(ccSwitchImportProfileSchema).default([]),
})
export type CcSwitchImportResponse = z.infer<typeof ccSwitchImportResponseSchema>

export const slashCommandRequestSchema = z.object({
  provider: providerSchema,
  workspacePath: z.string().min(1),
  language: appLanguageSchema.default('zh-CN'),
  crossProviderSkillReuseEnabled: z.boolean().default(true),
})
export type SlashCommandRequest = z.infer<typeof slashCommandRequestSchema>

export const chatStartResponseSchema = z.object({
  streamId: z.string().min(1),
})
export type ChatStartResponse = z.infer<typeof chatStartResponseSchema>

export const workspaceValidationRequestSchema = z.object({
  path: z.string().min(1),
})

export const workspaceValidationResponseSchema = z.object({
  valid: z.boolean(),
  reason: z.string().optional(),
})

export const gitChangeKindSchema = z.enum([
  'modified',
  'added',
  'deleted',
  'renamed',
  'copied',
  'typechange',
  'untracked',
  'conflicted',
])
export type GitChangeKind = z.infer<typeof gitChangeKindSchema>

export const gitChangeSchema = z.object({
  path: z.string().min(1),
  originalPath: z.string().min(1).optional(),
  kind: gitChangeKindSchema,
  stagedStatus: z.string().length(1),
  workingTreeStatus: z.string().length(1),
  staged: z.boolean(),
  conflicted: z.boolean(),
  addedLines: z.number().int().nonnegative().optional(),
  removedLines: z.number().int().nonnegative().optional(),
  patch: z.string().optional(),
  /**
   * size:mtime fingerprint attached to every non-deleted change, independent of whether a
   * diff preview was produced — a budget-skipped file has an empty patch and no line counts,
   * so this is the only thing that still tells "edited again" apart from "already seen".
   */
  contentSignature: z.string().optional(),
})
export type GitChange = z.infer<typeof gitChangeSchema>

export const gitSummarySchema = z.object({
  staged: z.number().int().nonnegative(),
  unstaged: z.number().int().nonnegative(),
  untracked: z.number().int().nonnegative(),
  conflicted: z.number().int().nonnegative(),
})
export type GitSummary = z.infer<typeof gitSummarySchema>

export const gitCommitSchema = z.object({
  hash: z.string().min(7),
  shortHash: z.string().min(7),
  summary: z.string(),
  description: z.string(),
  authorName: z.string(),
  authoredAt: z.string().datetime({ offset: true }),
})
export type GitCommit = z.infer<typeof gitCommitSchema>

export const gitStatusSchema = z.object({
  workspacePath: z.string().min(1),
  isRepository: z.boolean(),
  gitMissing: z.boolean().optional(),
  repoRoot: z.string().default(''),
  branch: z.string().default(''),
  upstream: z.string().min(1).optional(),
  // tracking 已配置但远端上没有这条分支（`git status -sb` 的 `[gone]`）：远端刚建好还没推过，
  // 或远端分支被删。upstream 仍保留名字供 UI 显示与 push 使用；见 AGENTS.md pitfall #368。
  upstreamGone: z.boolean().optional(),
  ahead: z.number().int().nonnegative().default(0),
  behind: z.number().int().nonnegative().default(0),
  hasConflicts: z.boolean().default(false),
  clean: z.boolean().default(false),
  summary: gitSummarySchema,
  changes: z.array(gitChangeSchema).default([]),
  lastCommit: gitCommitSchema.nullable().optional(),
  description: z.string().default(''),
  note: z.string().optional(),
})
export type GitStatus = z.infer<typeof gitStatusSchema>

export const gitStageRequestSchema = z.object({
  workspacePath: z.string().min(1),
  paths: z.array(z.string().min(1)).min(1),
  staged: z.boolean(),
})
export type GitStageRequest = z.infer<typeof gitStageRequestSchema>

export const gitDiscardRequestSchema = z.object({
  workspacePath: z.string().min(1),
  paths: z.array(z.string().min(1)).min(1),
})
export type GitDiscardRequest = z.infer<typeof gitDiscardRequestSchema>

export const gitCommitRequestSchema = z.object({
  workspacePath: z.string().min(1),
  summary: z.string().min(1),
  description: z.string().default(''),
  paths: z.array(z.string().min(1)).min(1).optional(),
})
export type GitCommitRequest = z.infer<typeof gitCommitRequestSchema>

export const gitPullRequestSchema = z.object({
  workspacePath: z.string().min(1),
})
export type GitPullRequest = z.infer<typeof gitPullRequestSchema>

export const gitPushRequestSchema = z.object({
  workspacePath: z.string().min(1),
})
export type GitPushRequest = z.infer<typeof gitPushRequestSchema>

export const gitCommitAllRequestSchema = z.object({
  workspacePath: z.string().min(1),
  summary: z.string().min(1),
  description: z.string().default(''),
})
export type GitCommitAllRequest = z.infer<typeof gitCommitAllRequestSchema>

export const gitLogRequestSchema = z.object({
  workspacePath: z.string().min(1),
  limit: z.number().int().positive().default(20),
  skip: z.number().int().nonnegative().default(0),
})
export type GitLogRequest = z.infer<typeof gitLogRequestSchema>

export const gitLogResponseSchema = z.object({
  commits: z.array(gitCommitSchema),
  hasMore: z.boolean(),
})
export type GitLogResponse = z.infer<typeof gitLogResponseSchema>

export const gitCommitDiffRequestSchema = z.object({
  workspacePath: z.string().min(1),
  hash: z.string().min(7),
})
export type GitCommitDiffRequest = z.infer<typeof gitCommitDiffRequestSchema>

export const gitCommitDiffResponseSchema = z.object({
  patch: z.string(),
})
export type GitCommitDiffResponse = z.infer<typeof gitCommitDiffResponseSchema>

export const gitOperationResponseSchema = z.object({
  status: gitStatusSchema,
  message: z.string().optional(),
  blockedFiles: z.array(z.string()).optional(),
})
export type GitOperationResponse = z.infer<typeof gitOperationResponseSchema>

export const gitCommitResponseSchema = z.object({
  status: gitStatusSchema,
  commit: gitCommitSchema,
})
export type GitCommitResponse = z.infer<typeof gitCommitResponseSchema>

export const streamAssistantMessageSchema = z.object({
  itemId: z.string().min(1),
  content: z.string(),
  segmentId: z.string().min(1).optional(), // 晚编号或撤回后复用编号时的独立气泡 ID，仅用于投递
})
export type StreamAssistantMessage = z.infer<typeof streamAssistantMessageSchema>

export const streamCommandActivitySchema = z.object({
  itemId: z.string().min(1),
  kind: z.literal('command'),
  status: chatCommandActivityStatusSchema,
  command: z.string(),
  output: z.string(),
  exitCode: z.number().int().nullable(),
})
export type StreamCommandActivity = z.infer<typeof streamCommandActivitySchema>

export const streamReasoningActivitySchema = z.object({
  itemId: z.string().min(1),
  kind: z.literal('reasoning'),
  // in_progress 是 2026-08-16 放宽的：Claude 的 thinking 此前累积到
  // content_block_stop 才一次性发出，长思考期间界面全程静默。这是**放宽**不是
  // 改写——旧存档里的 reasoning 一律是 completed，仍然合法。
  status: z.enum(['in_progress', 'completed']),
  text: z.string(),
})
export type StreamReasoningActivity = z.infer<typeof streamReasoningActivitySchema>

export const streamToolActivitySchema = z.object({
  itemId: z.string().min(1),
  kind: z.literal('tool'),
  status: z.literal('completed'),
  toolName: z.string().min(1),
  summary: z.string(),
  toolInput: z.record(z.string(), z.string()).optional(),
})
export type StreamToolActivity = z.infer<typeof streamToolActivitySchema>

export const streamEditedFileSchema = z.object({
  path: z.string().min(1),
  originalPath: z.string().min(1).optional(),
  kind: gitChangeKindSchema,
  addedLines: z.number().int().nonnegative(),
  removedLines: z.number().int().nonnegative(),
  patch: z.string(),
  patchOmittedReason: z.enum([
    'file-too-large',
    'baseline-unavailable',
    'detail-file-limit',
    'patch-budget',
  ]).optional(),
})
export type StreamEditedFile = z.infer<typeof streamEditedFileSchema>

export const streamEditsActivitySchema = z.object({
  itemId: z.string().min(1),
  kind: z.literal('edits'),
  status: z.literal('completed'),
  files: z.array(streamEditedFileSchema).default([]),
})
export type StreamEditsActivity = z.infer<typeof streamEditsActivitySchema>

export const streamTodoStatusSchema = z.enum(['pending', 'in_progress', 'completed'])
export type StreamTodoStatus = z.infer<typeof streamTodoStatusSchema>

export const streamTodoPrioritySchema = z.enum(['low', 'medium', 'high'])
export type StreamTodoPriority = z.infer<typeof streamTodoPrioritySchema>

export const streamTodoItemSchema = z.object({
  id: z.string().min(1),
  content: z.string().min(1),
  activeForm: z.string().min(1).optional(),
  status: streamTodoStatusSchema,
  priority: streamTodoPrioritySchema.optional(),
})
export type StreamTodoItem = z.infer<typeof streamTodoItemSchema>

export const streamTodoActivitySchema = z.object({
  itemId: z.string().min(1),
  kind: z.literal('todo'),
  status: z.literal('completed'),
  items: z.array(streamTodoItemSchema).default([]),
})
export type StreamTodoActivity = z.infer<typeof streamTodoActivitySchema>

export const streamCompactionActivitySchema = z.object({
  itemId: z.string().min(1),
  kind: z.literal('compaction'),
  status: z.literal('completed'),
  trigger: z.enum(['manual', 'auto']).default('auto'),
})
export type StreamCompactionActivity = z.infer<typeof streamCompactionActivitySchema>

export const streamAgentStatusSchema = z.enum([
  'pendingInit',
  'running',
  'reconnecting',
  'interrupted',
  'completed',
  'errored',
  'shutdown',
  'notFound',
])
export type StreamAgentStatus = z.infer<typeof streamAgentStatusSchema>

export const isLiveStreamAgentStatus = (status: unknown): boolean =>
  status === 'running' || status === 'pendingInit' || status === 'reconnecting'

export const streamAgentToolSchema = z.enum(['spawnAgent', 'sendInput', 'resumeAgent', 'wait', 'closeAgent', 'followupTask', 'sendMessage', 'interruptAgent', 'listAgents'])
export type StreamAgentTool = z.infer<typeof streamAgentToolSchema>

export const streamAgentToolCallStatusSchema = z.enum(['inProgress', 'completed', 'failed'])
export type StreamAgentToolCallStatus = z.infer<typeof streamAgentToolCallStatusSchema>

export const streamAgentEntrySchema = z.object({
  threadId: z.string().min(1),
  nickname: z.string().optional(),
  role: z.string().optional(),
  path: z.string().optional(),
  // 子 agent 实际运行的模型 / 思考档位（SPEC subagent-model-badge）；老快照没有这两个键，保持可选。
  model: z.string().optional(),
  reasoningEffort: z.string().optional(),
  status: streamAgentStatusSchema.default('pendingInit'),
  message: z.string().nullable().optional(),
  // Claude Workflow 条目专用：后台回执里的 Run ID / Script file。关 IDE 重开续跑时交给模型做
  //   Workflow({scriptPath, resumeFromRunId})，已完成的 agent 走缓存不重跑。老快照没有，保持可选。
  workflowRunId: z.string().optional(),
  workflowScriptPath: z.string().optional(),
  activity: z.array(z.string()).optional(),
  // 悬停细节（SPEC subagent-dock-details）：只抄 CLI 已给的数，拿不到就不出现；老快照没有，保持可选。
  usage: z.object({
    totalTokens: z.number().nonnegative().optional(),
    toolUses: z.number().nonnegative().optional(),
    durationMs: z.number().nonnegative().optional(),
  }).optional(),
  retryCount: z.number().int().nonnegative().optional(),
  // 条目开始时间（epoch ms）：悬停时现算耗时，免得每张快照都改一个字段。
  startedAt: z.number().optional(),
  // Workflow 条目在跑时的结构化计数（与 📋 汇总行同源）；渲染端据此判断"子 agent 灾难性失败"去叫醒父卡。
  workflowCounts: z.object({
    done: z.number().int().nonnegative(),
    running: z.number().int().nonnegative(),
    failed: z.number().int().nonnegative(),
    queued: z.number().int().nonnegative(),
    total: z.number().int().nonnegative(),
    // failed 里撞上 429 / 过载 / 5xx / 超时 / 断网这类基础设施错误的个数；为 0 时不出现（老快照也没有）。
    catastrophic: z.number().int().nonnegative().optional(),
    // 最近一条灾难性错误原文（截断），叫醒父卡时带上，免得它再去翻 journal。
    catastrophicSample: z.string().optional(),
  }).optional(),
})
export type StreamAgentEntry = z.infer<typeof streamAgentEntrySchema>

export const streamAgentsActivitySchema = z.object({
  itemId: z.string().min(1),
  kind: z.literal('agents'),
  status: z.literal('completed'),
  view: z.enum(['toolCall', 'status']).optional(),
  tool: streamAgentToolSchema.optional(),
  callStatus: streamAgentToolCallStatusSchema.optional(),
  prompt: z.string().nullable().optional(),
  model: z.string().nullable().optional(),
  reasoningEffort: z.string().nullable().optional(),
  agents: z.array(streamAgentEntrySchema).default([]),
  // 统一回收批次（同一条消息前台派发 ≥2 个子 agent）：面板标题「已回来 returned/total」；
  //   detached = 用户插话把这批转了后台（pitfall #517），仍会全部结束后一次交回。
  batch: z.object({
    total: z.number().int().positive(),
    returned: z.number().int().nonnegative(),
    detached: z.boolean().optional(),
  }).optional(),
})
export type StreamAgentsActivity = z.infer<typeof streamAgentsActivitySchema>

export const claudeAgentStatusPushSchema = z.object({
  cardId: z.string().min(1),
  streamId: z.string().min(1),
  sessionId: z.string().nullable(),
  agentStatus: streamAgentsActivitySchema,
})
export type ClaudeAgentStatusPush = z.infer<typeof claudeAgentStatusPushSchema>

export const askUserOptionSchema = z.object({
  label: z.string().min(1),
  description: z.string().default(''),
})
export type AskUserOption = z.infer<typeof askUserOptionSchema>

export const askUserQuestionItemSchema = z.object({
  question: z.string().min(1),
  header: z.string().default(''),
  multiSelect: z.boolean().default(false),
  options: z.array(askUserOptionSchema).default([]),
})
export type AskUserQuestionItem = z.infer<typeof askUserQuestionItemSchema>

export const streamAskUserActivitySchema = z.object({
  itemId: z.string().min(1),
  kind: z.literal('ask-user'),
  status: z.literal('completed'),
  question: z.string().min(1),
  header: z.string().default(''),
  multiSelect: z.boolean().default(false),
  options: z.array(askUserOptionSchema).default([]),
  questions: z.array(askUserQuestionItemSchema).optional(),
  planFile: z.string().optional(),
  // True when the question came from a native CLI tool call (AskUserQuestion /
  // ExitPlanMode). The headless CLI auto-answers those tools immediately, so
  // the renderer must stop the stream until the user actually answers.
  nativeTool: z.boolean().optional(),
  asyncDelivery: z.literal(true).optional(),
  // True only for ExitPlanMode approval cards. Approving one must also flip the
  // card out of plan mode before the follow-up send; resuming with
  // `--permission-mode plan` would intercept the next ExitPlanMode again.
  planApproval: z.boolean().optional(),
})
export type StreamAskUserActivity = z.infer<typeof streamAskUserActivitySchema>

export const streamActivitySchema = z.union([
  streamCommandActivitySchema,
  streamReasoningActivitySchema,
  streamToolActivitySchema,
  streamEditsActivitySchema,
  streamTodoActivitySchema,
  streamCompactionActivitySchema,
  streamAskUserActivitySchema,
  streamAgentsActivitySchema,
])
export type StreamActivity = z.infer<typeof streamActivitySchema>

export type StreamStatsEvent = {
  event: 'request' | 'disconnect' | 'recovery_success' | 'recovery_fail'
  endpoint: string
  attempt?: number
  errorType?: string
  alreadyRecorded?: boolean
}

// The CLI rejected this exact thread before turn/start. Only the owning card can replay its history.
export type StreamErrorRecoveryMode = 'reattach-stream' | 'resume-session' | 'replay-history'

export type StreamErrorEvent = {
  message: string
  hint?: StreamErrorHint
  recoverable?: boolean
  recoveryMode?: StreamErrorRecoveryMode
  transientOnly?: boolean
  sessionId?: string
}

export type StreamCompletion = 'terminal' | 'background-pending'

// 回合"为什么结束"，取值对齐 ACP v1 的 StopReason（schema v1.20.0）。
// 症状 — 分不清「模型自然收尾」「输出被 max_tokens 截断」「模型拒答」「轮次上限」，
//   一族诊断（空 200、幽灵续跑、输出残缺）全靠事后翻日志猜。
// 根因 — Claude 的 result 事件一直带 stop_reason，但它只被读进 providers.ts 的
//   诊断对象写 server.log，从不进事件流、不落盘（2026-08-16 对照 ACP 时发现）。
// 为什么不叫 stopReason — `message.meta.stopReason` 已被 StoppedRunReason
//   （manual / user-interrupt / ask-user-answer，即"用户为什么停"）占用，同名会
//   让两个不同语义在持久化层撞车。
export type ProviderTurnStopReason =
  | 'end_turn'
  | 'max_tokens'
  | 'max_turn_requests'
  | 'refusal'
  | 'cancelled'

// 上下文占用，字段语义对齐 ACP v1 的 UsageUpdate（used / size）。
// used = 本回合真正占用的上下文 token；size = 该模型的上下文窗口。
// 二者都由 CLI 自己报（Claude result 的 usage + modelUsage[*].contextWindow），
// 不依赖我们维护任何模型窗口表——那种表迟早和上游漂移（见 pitfall #293）。
export type ProviderTurnUsage = {
  used: number
  size?: number
  inputTokens?: number
  outputTokens?: number
  cacheReadTokens?: number
  cacheCreationTokens?: number
  costUsd?: number
  // 这条流里「整段上下文被重新写进缓存」的次数和写入 token（docs/specs/token-waste-indicator）。
  // 只在 > 0 时出现：没有时 done 的形状和以前一致。
  cacheRewriteCount?: number
  cacheRewriteTokens?: number
}

// 「当前上下文占了多少」的实时信号（docs/specs/context-usage-auto-compact）。
// used = 最近一次**主线程**请求的输入侧（含缓存读写）+ 输出 token —— 不是 done.usage.used
// 那种一回合所有请求之和（pitfall #322）。size = CLI 自报的上下文窗口。
// reset = 刚压缩过：占用清成未知，等下一次请求的真值，不拿压缩摘要的估算冒充。
export type ContextCompactionReason = 'before-send' | 'manual' | 'cli-auto'
export type ContextUsageReading = { used: number; size?: number }
export type ContextUsageDrop = { before: ContextUsageReading; after: ContextUsageReading }

export type StreamContextUsageEvent = {
  used?: number
  size?: number
  reset?: true
  compaction?: ContextCompactionReason
  // 只给悬停比较用，不参与占用/基线/计费。回放将多次增量折叠时，保留关键的实测读数。
  comparison?: {
    first?: ContextUsageReading
    reset?: { before?: ContextUsageReading; after?: ContextUsageReading; allowPrevious?: true }
    drop?: ContextUsageDrop
  }
  // 额外消耗（docs/specs/token-waste-indicator）：都是**这条流到目前为止的累计值**，只增不减。
  // 渲染端按 streamId 记上次见到的值、只加增量，backlog 重放同一个累计值不会重复计数。
  retryCount?: number
  cacheRewriteCount?: number
  cacheRewriteTokens?: number
}

export type CodexWaitEvent =
  | { stage: 'slow' | 'retry' | 'clear' }
  | { stage: 'tool-input'; fragments: number; elapsedSeconds: number }

export type StreamEventMap = {
  session: { sessionId: string }
  delta: {
    content: string
    itemId?: string
    segmentId?: string // 气泡的跨订阅身份，与可重复使用的原生 itemId 不同
    replayOffset?: number // 仅回放：此片之前的 UTF-16 长度
    replayLeading?: number // 上述长度中属于开头空白的部分，供去过首空白的存档对齐
  }
  log: { message: string; messageId?: string }
  context_usage: StreamContextUsageEvent
  codex_wait: CodexWaitEvent
  // 开流即广播的用户需求原文：手机监工靠它把"谁发了什么"实时镜像到
  // 详情页消息流（电脑端渲染器自己维护 user 消息，收到后忽略）。
  user_message: { content: string }
  assistant_message: StreamAssistantMessage
  activity: StreamActivity
  stats: StreamStatsEvent
  // turnStopReason / usage 是纯增量遥测：老渲染端读不到就是 undefined，
  // 既有的 stopped / completion 语义一个字节都没动。
  done: {
    stopped?: boolean
    // 已通过 Claude keepalive 控制通道提交软中断；不等同于 CLI 已吐完收尾 result。
    interrupted?: boolean
    completion?: StreamCompletion
    turnStopReason?: ProviderTurnStopReason
    usage?: ProviderTurnUsage
  }
  error: StreamErrorEvent
}

// File system API schemas

export const fileListRequestSchema = z.object({
  workspacePath: z.string().min(1),
  relativePath: z.string().default(''),
})
export type FileListRequest = z.infer<typeof fileListRequestSchema>

export const fileEntrySchema = z.object({
  name: z.string(),
  isDirectory: z.boolean(),
})
export type FileEntry = z.infer<typeof fileEntrySchema>

export const fileListResponseSchema = z.object({
  entries: z.array(fileEntrySchema),
})
export type FileListResponse = z.infer<typeof fileListResponseSchema>

export const fileSearchRequestSchema = z.object({
  workspacePath: z.string().min(1),
  query: z.string().min(1),
  limit: z.number().int().positive().max(500).default(200),
})
export type FileSearchRequest = z.infer<typeof fileSearchRequestSchema>

export const fileSearchEntrySchema = z.object({
  path: z.string().min(1),
  name: z.string().min(1),
  isDirectory: z.boolean(),
})
export type FileSearchEntry = z.infer<typeof fileSearchEntrySchema>

export const fileSearchResponseSchema = z.object({
  entries: z.array(fileSearchEntrySchema),
})
export type FileSearchResponse = z.infer<typeof fileSearchResponseSchema>

export const fileCreateRequestSchema = z.object({
  workspacePath: z.string().min(1),
  parentRelativePath: z.string().default(''),
  name: z.string().min(1),
})
export type FileCreateRequest = z.infer<typeof fileCreateRequestSchema>

export const fileRenameRequestSchema = z.object({
  workspacePath: z.string().min(1),
  relativePath: z.string().min(1),
  nextName: z.string().min(1),
})
export type FileRenameRequest = z.infer<typeof fileRenameRequestSchema>

export const fileMoveRequestSchema = z.object({
  workspacePath: z.string().min(1),
  relativePath: z.string().min(1),
  destinationParentRelativePath: z.string().default(''),
})
export type FileMoveRequest = z.infer<typeof fileMoveRequestSchema>

export const fileDeleteRequestSchema = z.object({
  workspacePath: z.string().min(1),
  relativePath: z.string().min(1),
})
export type FileDeleteRequest = z.infer<typeof fileDeleteRequestSchema>

export const fileReadRequestSchema = z.object({
  workspacePath: z.string().min(1),
  relativePath: z.string().min(1),
})
export type FileReadRequest = z.infer<typeof fileReadRequestSchema>

export const fileReadResponseSchema = z.object({
  content: z.string(),
  language: z.string(),
  /** Content fingerprint used for optimistic-lock saves. Absent for binary/oversized reads. */
  revision: z.string().optional(),
  /** File size in bytes, present whenever the file was stat-ed successfully. */
  size: z.number().optional(),
  /** Editable but big enough that the editor should degrade (no folding, no polling). */
  large: z.boolean().optional(),
  /** Over the hard limit — content is omitted and the file must not be edited. */
  tooLarge: z.boolean().optional(),
  /** Binary sniffed (NUL bytes) — content is omitted and the file must not be edited. */
  binary: z.boolean().optional(),
  /** Base64 payload for supported image previews. */
  dataBase64: z.string().optional(),
  /** MIME type for supported image previews. */
  mimeType: z.string().optional(),
  /** Detected text encoding id ('utf8', 'utf8bom', 'utf16le', 'gb18030', ...). Echo it back on writes. */
  encoding: z.string().optional(),
})
export type FileReadResponse = z.infer<typeof fileReadResponseSchema>

export const fileWriteRequestSchema = z.object({
  workspacePath: z.string().min(1),
  relativePath: z.string().min(1),
  content: z.string(),
  /**
   * Optimistic lock: when present, the write is rejected if the on-disk content
   * no longer matches this revision. Absent keeps the legacy overwrite behavior.
   */
  expectedRevision: z.string().optional(),
  /** Encoding id from the matching read; content is written back in these bytes. Absent = utf8. */
  encoding: z.string().optional(),
})
export type FileWriteRequest = z.infer<typeof fileWriteRequestSchema>

export const fileWriteResponseSchema = z.object({
  /** Revision of the freshly written content; becomes the client's next expectedRevision. */
  revision: z.string().optional(),
  /** True when the write was rejected because the file changed on disk. */
  conflict: z.boolean().optional(),
})
export type FileWriteResponse = z.infer<typeof fileWriteResponseSchema>

export const gitFilePathRequestSchema = z.object({
  workspacePath: z.string().min(1),
  relativePath: z.string().min(1),
})
export type GitFilePathRequest = z.infer<typeof gitFilePathRequestSchema>

export const gitFileHeadStateSchema = z.object({
  isRepository: z.boolean(),
  headContent: z.string().nullable(),
})
export type GitFileHeadStateResponse = z.infer<typeof gitFileHeadStateSchema>

const gitLineDiffRangeSchema = z.object({
  start: z.number(),
  end: z.number(),
})

export const gitFileLineDiffSchema = z.object({
  isRepository: z.boolean(),
  tracked: z.boolean(),
  added: z.array(gitLineDiffRangeSchema),
  modified: z.array(gitLineDiffRangeSchema),
  removed: z.array(z.number()),
})
export type GitFileLineDiffResponse = z.infer<typeof gitFileLineDiffSchema>

// ── Claude usage ledger（docs/specs/claude-usage-ledger）────────────────────────

const usageDayKeySchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/)

/** 用量来源。费用估算只有 claude 有（docs/specs/claude-usage-ledger EX-2）。 */
export const usageProviderSchema = z.enum(['claude', 'codex', 'gemini', 'pi'])
export type UsageProvider = z.infer<typeof usageProviderSchema>
export const usageProviders = usageProviderSchema.options

export const claudeUsageRequestSchema = z.object({
  from: usageDayKeySchema,
  to: usageDayKeySchema,
  /** 要统计哪些来源；默认全部来源（EX-3）。 */
  providers: z.array(usageProviderSchema).default([...usageProviders]),
  /** Chill Vibe 已配置的工作区路径；cwd 落在其下的会话归该工作区（FR-4）。 */
  workspaces: z.array(z.string()).default([]),
  /** 用户设置里的自动鞭策文案；提示词统计要把它们剔除（FR-5）。 */
  urgeMessages: z.array(z.string()).default([]),
  /** 为 true 时后台重新扫描新增文件；响应不等扫描结束。 */
  refresh: z.boolean().default(false),
})
export type ClaudeUsageRequest = z.infer<typeof claudeUsageRequestSchema>

export const claudeUsageModelFamilySchema = z.enum(['fable', 'opus', 'sonnet', 'haiku'])
export type ClaudeUsageModelFamily = z.infer<typeof claudeUsageModelFamilySchema>

export const claudeUsageProjectSchema = z.object({
  /** 项目 id：工作区 / Git 目录名，或 `(temp)` 这类特殊桶（前端翻译显示名）。 */
  id: z.string(),
  path: z.string().nullable(),
  costUsd: z.number(),
  share: z.number(),
  tokens: z.number(),
  outputTokens: z.number(),
  // zod 4 的 z.record(enum) 要求键穷举；一个项目通常只用过其中一两族，必须是 partialRecord
  costByFamily: z.partialRecord(claudeUsageModelFamilySchema, z.number()),
  /** 各来源贡献的 token（同样必须是 partialRecord）；旧响应没有这个字段时按空处理。 */
  tokensByProvider: z.partialRecord(usageProviderSchema, z.number()).default({}),
  sessions: z.number().int(),
  prompts: z.number().int(),
  promptChars: z.number().int(),
  lastUsedAt: z.string().nullable(),
})
export type ClaudeUsageProject = z.infer<typeof claudeUsageProjectSchema>

const usageDailyMetricSchema = z.record(z.string(), z.record(z.string(), z.number()))

export const claudeUsageResponseSchema = z.object({
  from: usageDayKeySchema,
  to: usageDayKeySchema,
  kpi: z.object({
    totalCostUsd: z.number(),
    activeDays: z.number().int(),
    dailyAverageCostUsd: z.number(),
    totalTokens: z.number(),
    outputTokens: z.number(),
    sessions: z.number().int(),
    projects: z.number().int(),
    topProject: z.string().nullable(),
    topProjectShare: z.number(),
  }),
  /** `daily.cost['2026-10-27']['kubi'] = 12.3`，四个口径同形。 */
  daily: z.object({
    cost: usageDailyMetricSchema,
    tokens: usageDailyMetricSchema,
    prompts: usageDailyMetricSchema,
    promptChars: usageDailyMetricSchema,
  }),
  projects: z.array(claudeUsageProjectSchema),
  /**
   * 项目 `share` / 排序 / 最大头项目按什么算：只选 Claude 时按费用（旧行为），
   * 含 Codex / Gemini 时按 token（费用只有 Claude 有，跨来源不可比）。
   */
  shareBasis: z.enum(['cost', 'tokens']).default('cost'),
  hasPiUsage: z.literal(true).optional(),
  /** 每个来源在所选时段内的合计；没数据的来源不出现。 */
  byProvider: z
    .partialRecord(
      usageProviderSchema,
      z.object({
        tokens: z.number(),
        outputTokens: z.number(),
        costUsd: z.number(),
        sessions: z.number().int(),
      }),
    )
    .default({}),
  /** 全时段排名前 7 的项目 id，决定着色；筛时段不换色。只选 Claude 按费用，多来源按 token。 */
  colorOrder: z.array(z.string()),
  span: z.object({ from: usageDayKeySchema, to: usageDayKeySchema }).nullable(),
  scan: z.object({
    scanning: z.boolean(),
    done: z.number().int(),
    total: z.number().int(),
    lastScanAt: z.string().nullable(),
    error: z.string().nullable(),
  }),
})
export type ClaudeUsageResponse = z.infer<typeof claudeUsageResponseSchema>

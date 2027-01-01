import { archiveCopy, reflectionCopy } from '../../../shared/i18n'
import { cliCompatBehindRecommended, cliCompatNeedsAction, type CliCompatStatus } from '../../../shared/cli-compat'
import {
  isCliLoginProfile,
  isCliRoutingEnabledFor,
  type AppLanguage,
  type AppSettings,
  type OnboardingStatus,
  type Provider,
  type ProviderStatus,
} from '../../../shared/schema'

// 设置面板的「目录」：每一项归哪个分类、算基础还是高级、叫什么、用人话怎么解释。
// App.tsx 只负责生产控件 JSX，排版/分层/搜索全部看这里——所以这里是纯数据，能用 Node 测试钉住。
// 见 docs/specs/settings-beginner-redesign/design.md。

export const settingsCategoryIds = [
  'get-started',
  'models',
  'appearance',
  'automation',
  'network',
  'system',
] as const

export type SettingsCategoryId = (typeof settingsCategoryIds)[number]
export type SettingsTier = 'basic' | 'advanced'
export type LocalizedText = Record<AppLanguage, string>

export type SettingsItemMeta = {
  id: string
  category: SettingsCategoryId
  tier: SettingsTier
  label: LocalizedText
  /** 一句人话：做什么；拿不准就保持默认。 */
  hint?: LocalizedText
  /** 额外搜索词，中英混放。 */
  keywords?: string[]
  experimental?: boolean
  danger?: boolean
}

const keepDefault: LocalizedText = {
  'zh-CN': '拿不准就保持默认。',
  en: 'If unsure, keep the default.',
}

const hint = (zh: string, en: string): LocalizedText => ({
  'zh-CN': `${zh}${keepDefault['zh-CN']}`,
  en: `${en} ${keepDefault.en}`,
})

export const settingsItemCatalog: readonly SettingsItemMeta[] = [
  // ---- 开始使用 ----
  {
    id: 'account',
    category: 'get-started',
    tier: 'basic',
    label: { 'zh-CN': '连接账号', en: 'Connect account' },
    hint: hint(
      '填 API key、中转站地址、cc-switch 导入和断线重连代理都在「接口」选项卡；这里只显示当前用的是哪个；',
      'API keys, relay URLs, cc-switch import and the resilient proxy live in the Routing tab; this only shows what is in use.',
    ),
    // 接口选项卡里的东西不在设置重复摆（09-23 用户反馈），但搜这些词要能落到这张跳转卡上。
    keywords: [
      'api key', 'apikey', '密钥', 'base url', '中转', 'provider', 'profile', '账号', 'account', 'login', '登录',
      'routing', '路由', 'cli routing', 'inject', '注入', 'cc-switch', 'import', '导入',
      'proxy', '代理', 'reconnect', '重连', '断线', 'retry', '重试', 'stall', 'timeout', '超时', 'network', '网络',
      'stats', '统计', 'disconnect', 'recovery',
    ],
  },
  {
    id: 'environment',
    category: 'get-started',
    tier: 'basic',
    label: { 'zh-CN': '环境设置', en: 'Environment' },
    hint: hint(
      '检查并一键安装 Git、Node、Claude CLI、Codex CLI，也能把 CLI 更新到指定版本；',
      'Checks and one-click installs Git, Node, Claude CLI and Codex CLI, and can update a CLI to a chosen version.',
    ),
    keywords: ['install', '安装', 'cli', 'git', 'node', 'update cli', '更新 cli', 'setup', '环境'],
  },
  {
    id: 'cli-compat',
    category: 'get-started',
    tier: 'advanced',
    label: { 'zh-CN': 'CLI 兼容版本', en: 'CLI compatibility' },
    hint: hint(
      '这个 IDE 版本验证过的 CLI 版本；一键下载装在应用目录，不动你系统里的 CLI；',
      'The CLI versions this IDE build was verified against; one click installs them privately without touching your system CLI.',
    ),
    keywords: ['compat', '兼容', 'version', '版本', 'cli', 'pi', '执行引擎'],
  },

  // ---- 模型与对话 ----
  {
    // 每次 AI 运行前都会附加，影响所有会话的回答风格——09-29 用户点名它是最重要的设置项。
    id: 'system-prompt',
    category: 'models',
    tier: 'basic',
    label: { 'zh-CN': '系统提示词', en: 'System prompt' },
    hint: {
      'zh-CN': '每次 AI 运行前都会附加的要求，对所有会话生效；还能按模型再追加规则。',
      en: 'Instructions appended before every AI run, for all chats; per-model rules can add more.',
    },
    keywords: ['harness', 'prompt', '提示词', 'system prompt', '系统提示词', 'instructions', '指令', 'rules', '规则', 'append'],
  },
  {
    id: 'models',
    category: 'models',
    tier: 'basic',
    label: { 'zh-CN': '默认模型', en: 'Default model' },
    hint: hint(
      '新开的会话默认用哪个模型；',
      'Which model new chats start with.',
    ),
    keywords: ['model', '模型', 'claude', 'codex', 'default'],
  },
  {
    // 11-06 群友：卡上为特定任务调高档位，之后新会话全被带偏（docs/specs/pin-new-session-defaults）。
    id: 'reasoning-defaults',
    category: 'models',
    tier: 'basic',
    label: { 'zh-CN': '默认思考档位', en: 'Default reasoning effort' },
    hint: hint(
      '新开会话时每个模型用哪个思考档位，以及卡上改的模型和档位要不要记成默认；',
      'Which reasoning effort each model starts with in new chats, and whether picks on a card become the default.',
    ),
    keywords: [
      'effort', 'reasoning', 'thinking', '思考', '档位', '深度', '默认', 'default',
      'pin', '固定', '覆盖', 'override', '新会话', '新窗口', 'new chat', 'new tab',
    ],
  },
  {
    id: 'model-behavior',
    category: 'models',
    tier: 'basic',
    label: { 'zh-CN': '对话行为', en: 'Chat behavior' },
    hint: hint(
      'Agent 的性格、Codex 加速、Git 分析用的模型、Skill 互相复用；',
      'Agent personality, Codex Fast mode, the model used for Git analysis and cross-provider skill reuse.',
    ),
    keywords: ['harness', 'personality', '人格', 'fast', '自动补全', 'reply suggestions', 'autocomplete', 'skill', 'git agent'],
  },
  {
    // 11-12：会话没处看上下文占用，快满也只能等 CLI 回合中途自己压（docs/specs/context-usage-auto-compact）。
    id: 'auto-compact',
    category: 'models',
    tier: 'basic',
    label: { 'zh-CN': '上下文自动压缩', en: 'Auto compact' },
    hint: hint(
      '对话快把上下文占满时，在你下一条消息发出前先自动压缩一次；输入框旁的小圆环显示当前占了多少；',
      'When a chat is close to filling its context window, it is compacted before your next message goes out. The ring next to the composer shows how full it is.',
    ),
    keywords: [
      'harness',
      'compact', '压缩', 'context', '上下文', 'token', 'window', '窗口', '占用', 'usage',
      'threshold', '阈值', 'auto', '自动', 'summarize', '总结',
    ],
  },
  {
    // 10-17 用户：下拉里关掉不用的默认项、加自己的模型名（docs/specs/model-picker-customization）。
    id: 'model-picker',
    category: 'models',
    tier: 'basic',
    label: { 'zh-CN': '模型下拉菜单', en: 'Model picker' },
    hint: hint(
      '会话卡上的模型下拉里出现哪些模型：关掉不用的，也能加自己的模型名；悬停按钮滚滚轮可以上下切换；',
      'Which models the chat model picker lists: hide ones you never use or add your own model names. Scroll over the button to step through them.',
    ),
    keywords: ['picker', '下拉', 'dropdown', '菜单', 'menu', 'wheel', '滚轮', 'hide', '隐藏', 'custom', '自定义', 'model list', '模型列表'],
  },
  {
    // 09-30 用户：设置里打开才有、上下文要精简、要讲清 MCP 与 JEV 是什么（docs/specs/jev-mcp-toggle）。
    id: 'jev',
    category: 'models',
    tier: 'basic',
    label: { 'zh-CN': 'JEV 快速判断（MCP 工具）', en: 'JEV quick judgments (MCP tool)' },
    hint: hint(
      '给 AI 加一个只做判断的便宜小模型，批量筛文件更快；需要 OpenRouter 或 TypeSafe 的 key；',
      'Gives the AI a cheap judgment-only model for fast bulk file triage; needs an OpenRouter or TypeSafe key.',
    ),
    keywords: ['harness', 'jev', 'typesafe', 'mcp', 'openrouter', '判断', '筛选', 'triage', 'classify', '分类', '提速', 'speed', 'tool', '工具'],
  },
  {
    id: 'local-models',
    category: 'models',
    tier: 'advanced',
    label: { 'zh-CN': '本地模型', en: 'Local models' },
    hint: hint(
      '把 Ollama / LM Studio 这类跑在自己电脑上的模型接进来，不走云端；',
      'Plug in models running on this machine (Ollama, LM Studio, …) instead of a cloud endpoint.',
    ),
    keywords: ['ollama', 'local', '本地', 'lm studio', 'vllm', 'llama'],
  },

  // ---- 外观与编辑 ----
  {
    id: 'language-theme',
    category: 'appearance',
    tier: 'basic',
    label: { 'zh-CN': '语言与主题', en: 'Language & theme' },
    keywords: ['language', '语言', 'theme', '主题', 'dark', 'light', '深色', '浅色', 'custom', 'accent'],
  },
  {
    id: 'typography',
    category: 'appearance',
    tier: 'basic',
    label: { 'zh-CN': '字体与缩放', en: 'Font & scale' },
    keywords: ['font', '字体', 'scale', '缩放', 'line height', '行高', 'ui scale', 'zoom'],
  },
  {
    id: 'editor',
    category: 'appearance',
    tier: 'basic',
    label: { 'zh-CN': '编辑器', en: 'Editor' },
    keywords: ['editor', '编辑器', 'word wrap', '换行', 'minimap', 'tab size', 'font size'],
  },

  // ---- 自动化与工具 ----
  {
    id: 'wake-timer',
    category: 'automation',
    tier: 'basic',
    label: { 'zh-CN': '计划唤醒', en: 'Wake timer' },
    hint: hint(
      '让会话在别的会话干完、或过一段时间后自动醒来继续；',
      'Lets a chat wake up on its own after other chats finish or after a delay.',
    ),
    keywords: ['harness', 'wake', '唤醒', 'timer', '定时', 'schedule'],
  },
  {
    id: 'quick-messages',
    category: 'automation',
    tier: 'basic',
    label: { 'zh-CN': reflectionCopy['zh-CN'].section, en: reflectionCopy.en.section },
    hint: hint(
      reflectionCopy['zh-CN'].sectionHint,
      reflectionCopy.en.sectionHint,
    ),
    keywords: ['自动反思', 'auto reflection', 'gpt', '快捷消息', 'harness'],
  },
  {
    id: 'auto-urge',
    category: 'automation',
    tier: 'basic',
    label: { 'zh-CN': '自动鞭策', en: 'Auto urge' },
    hint: hint('任务没完成时，按条件提醒 AI 继续。', 'Prompt the agent to continue until the task is complete.'),
    keywords: ['harness', 'urge', '鞭策', '催', 'continue', 'auto'],
  },
  {
    id: 'repeat-loop',
    category: 'automation',
    tier: 'advanced',
    label: { 'zh-CN': '循环执行', en: 'Repeat loop' },
    hint: hint('重复执行同一条需求，在原标签查看各轮结果；', 'Repeat a task and review all runs in one tab.'),
    keywords: ['harness', 'repeat', '循环', 'loop'],
  },
  {
    id: 'idle-archive',
    category: 'automation',
    tier: 'basic',
    label: { 'zh-CN': archiveCopy['zh-CN'].section, en: archiveCopy.en.section },
    hint: { 'zh-CN': archiveCopy['zh-CN'].hint, en: archiveCopy.en.hint },
    keywords: ['闲置', '自动归档', '历史', '已归档', '挂起分区', '已关闭', '草稿', '未读', 'auto archive', 'idle', 'drafts', 'unread', 'docked', 'closed'],
  },
  {
    id: 'confident-close',
    category: 'automation',
    tier: 'basic',
    label: { 'zh-CN': '自信关闭', en: 'Confident close' },
    hint: hint(
      'Agent 非常确定已解决时自动关闭会话，关掉后收进顶栏数字徽标，点开可恢复；',
      'Closes a chat on its own when the agent is certain it is solved; a top-bar badge lists them for restore.',
    ),
    keywords: ['harness', 'confident close', '自信关闭', '自动关闭', 'auto close', 'close', '关闭会话', '已解决', 'resolved', '最近自动关闭', '自动关闭记录', 'recently closed', 'history'],
  },
  {
    id: 'tool-cards',
    category: 'automation',
    tier: 'basic',
    label: { 'zh-CN': '卡片类型', en: 'Card Type' },
    hint: hint(
      '决定工作区里能开哪些工具卡：Git、文件树、便签、自动化看板……；',
      'Which tool cards can be opened in a workspace: Git, files, sticky notes, the automation board…',
    ),
    keywords: ['git', 'files', '文件', 'sticky', '便签', 'board', '看板', 'card', '卡片', 'automation', 'tool'],
  },

  // ---- 网络与安全 ----
  {
    id: 'codex-safety',
    category: 'network',
    tier: 'basic',
    label: { 'zh-CN': 'Agent 安全防护', en: 'Agent Safety' },
    hint: hint(
      '限制 Agent 能改哪些目录、能不能跑删库式命令、能不能操作浏览器；',
      'Limits which folders the agent may write, whether it can run destructive commands, and whether it may drive a browser.',
    ),
    keywords: [
      'harness',
      'safety', '安全', 'sandbox', '沙箱', 'policy', '策略', 'admin', '超管', 'destructive', 'computer use', '浏览器', 'browser', 'isolated', '隔离', 'workspace', 'permission', '权限', 'memory', '内存', 'budget', '预算',
      'desktop control', '操控电脑', '桌面',
      'subagent', 'sub-agent', '子 agent', '子agent', 'concurrent', '并发', '同时运行', '上限',
    ],
  },

  // ---- 系统 ----
  {
    id: 'update',
    category: 'system',
    tier: 'basic',
    label: { 'zh-CN': '应用更新', en: 'App Update' },
    keywords: ['update', '更新', 'version', '版本', 'upgrade'],
  },
  {
    id: 'general',
    category: 'system',
    tier: 'basic',
    label: { 'zh-CN': '通用行为', en: 'General' },
    keywords: ['close', '关闭', 'sound', '提示音', '声音', 'accessibility', '无障碍', '读屏', 'tray', '托盘'],
  },
  {
    id: 'experimental',
    category: 'system',
    tier: 'advanced',
    label: { 'zh-CN': '实验功能', en: 'Experimental' },
    hint: hint('还在打磨的附加卡片：天气、音乐、白噪音；', 'Extras still being polished: weather, music, white noise.'),
    keywords: ['experimental', '实验', 'weather', '天气', 'music', '音乐', 'white noise', '白噪音'],
    experimental: true,
  },
  {
    id: 'data',
    category: 'system',
    tier: 'advanced',
    label: { 'zh-CN': '本地数据', en: 'Local Data' },
    keywords: ['clear', '清空', 'reset', '重置', 'data', '数据', 'backup', '备份', 'danger'],
    danger: true,
  },
]

const orderRank = (item: SettingsItemMeta) => (item.danger ? 2 : item.experimental ? 1 : 0)

/** 分类内顺序：普通项 → 实验项 → 危险项；同档保持目录声明顺序。 */
export const orderSettingsItems = <T extends SettingsItemMeta>(items: readonly T[]): T[] =>
  items
    .map((item, index) => ({ item, index }))
    .sort((a, b) => orderRank(a.item) - orderRank(b.item) || a.index - b.index)
    .map(({ item }) => item)

export const getSettingsCategoryItems = (category: SettingsCategoryId): SettingsItemMeta[] =>
  orderSettingsItems(settingsItemCatalog.filter((item) => item.category === category))

/** 「基础」视图：系统提示词置顶（最常改、影响所有会话），其余按新手的操作顺序排。 */
const basicViewOrder = ['system-prompt', 'language-theme', 'account', 'models', 'update'] as const

export const getBasicSettingsItems = (): SettingsItemMeta[] =>
  basicViewOrder
    .map((id) => settingsItemCatalog.find((item) => item.id === id && item.tier === 'basic'))
    .filter((item): item is SettingsItemMeta => Boolean(item))

export const getSettingsItemMeta = (id: string): SettingsItemMeta | undefined =>
  settingsItemCatalog.find((item) => item.id === id)

const normalizeQuery = (value: string) => value.trim().toLowerCase()

/** 搜索匹配 label / hint / keywords 的两种语言：用户在中文界面里搜 "proxy" 也要命中。 */
export const filterSettingsItems = <T extends SettingsItemMeta>(items: readonly T[], query: string): T[] => {
  const needle = normalizeQuery(query)
  if (!needle) {
    return [...items]
  }

  return items.filter((item) => {
    const haystack = [
      item.id,
      item.label['zh-CN'],
      item.label.en,
      item.hint?.['zh-CN'] ?? '',
      item.hint?.en ?? '',
      ...(item.keywords ?? []),
    ]
      .join('\n')
      .toLowerCase()
    return haystack.includes(needle)
  })
}

// ---- 环境健康灯 ----

export type HealthState = 'ok' | 'warn' | 'error' | 'unknown'

export type HealthFix =
  | { kind: 'install-cli' }
  | { kind: 'connect-account' }
  | { kind: 'install-compat'; provider: CliCompatStatus['entries'][number]['provider'] }
  | { kind: 'activate-compat'; provider: CliCompatStatus['entries'][number]['provider'] }

export type HealthLight = {
  state: HealthState
  fix: HealthFix | null
  /** 供 UI 组句的细节：可用的 provider 列表 / 出问题的 provider。 */
  providers: Provider[]
  /** 账号灯：绿是因为关了路由、走 CLI 自己的登录。 */
  viaCliLogin?: boolean
  /** 版本灯：兼容版后台下载任务，UI 据此显示「下载中」/失败原因，否则点了像没反应。 */
  task?: { status: 'running' | 'succeeded' | 'failed'; message: string } | null
  /** 版本灯：在兼容区间内但低于推荐版本（建议对齐推荐版，不是不可用）。 */
  recommended?: boolean
  /** 版本灯：建议/需要对齐到的推荐版本号。 */
  recommendedVersion?: string
}

export type EnvironmentHealth = {
  cli: HealthLight
  account: HealthLight
  version: HealthLight
}

/** 三盏灯全绿：健康卡折叠成一行结论，不再占满设置页顶部。 */
export const isEnvironmentHealthAllOk = (health: EnvironmentHealth) =>
  health.cli.state === 'ok' && health.account.state === 'ok' && health.version.state === 'ok'

export type EnvironmentHealthInput = {
  onboardingStatus: OnboardingStatus | null
  providers: readonly ProviderStatus[]
  cliCompatStatus: CliCompatStatus | null
  settings: Pick<AppSettings, 'providerProfiles' | 'cliRoutingEnabled' | 'cliRoutingDisabledProviders'>
}

const allProviders: readonly Provider[] = ['claude', 'codex']

const resolveAvailableProviders = (input: EnvironmentHealthInput): Provider[] | null => {
  const checks = input.onboardingStatus?.environment.checks ?? []
  const statuses = input.providers
  if (checks.length === 0 && statuses.length === 0) {
    return null
  }

  return allProviders.filter((provider) => {
    const check = checks.find((entry) => entry.id === provider)
    const status = statuses.find((entry) => entry.provider === provider)
    return Boolean(check?.available) || Boolean(status?.available)
  })
}

const hasKeyedActiveProfile = (settings: EnvironmentHealthInput['settings'], provider: Provider) => {
  const collection = settings.providerProfiles[provider]
  const active = collection.profiles.find((profile) => profile.id === collection.activeProfileId)
  return Boolean(active && (isCliLoginProfile(active) || active.apiKey.trim()))
}

export const deriveEnvironmentHealth = (input: EnvironmentHealthInput): EnvironmentHealth => {
  const available = resolveAvailableProviders(input)

  const cli: HealthLight =
    available === null
      ? { state: 'unknown', fix: null, providers: [] }
      : available.length === allProviders.length
        ? { state: 'ok', fix: null, providers: available }
        : {
            state: available.length === 0 ? 'error' : 'warn',
            fix: { kind: 'install-cli' },
            providers: available,
          }

  const account: HealthLight = (() => {
    if (available === null) {
      return { state: 'unknown', fix: null, providers: [] }
    }
    if (!allProviders.some((provider) => isCliRoutingEnabledFor(input.settings, provider))) {
      return { state: 'ok', fix: null, providers: available, viaCliLogin: true }
    }
    const keyed = allProviders.filter((provider) => !isCliRoutingEnabledFor(input.settings, provider) || hasKeyedActiveProfile(input.settings, provider))
    if (keyed.length > 0) {
      return { state: 'ok', fix: null, providers: keyed }
    }
    return { state: 'warn', fix: { kind: 'connect-account' }, providers: [] }
  })()

  const version: HealthLight = (() => {
    const entries = input.cliCompatStatus?.entries.filter(
      (entry): entry is typeof entry & { provider: Provider } => entry.provider !== 'pi',
    )
    if (!entries || available === null) {
      return { state: 'unknown', fix: null, providers: [] }
    }
    const fixFor = (entry: (typeof entries)[number]): HealthFix =>
      entry.installed
        ? { kind: 'activate-compat', provider: entry.provider }
        : { kind: 'install-compat', provider: entry.provider }
    let behind: (typeof entries)[number] | null = null
    for (const entry of entries) {
      // 没装的 provider 不算版本问题：那是 CLI 灯的事。
      if (!available.includes(entry.provider) && !entry.systemVersion && !entry.active) {
        continue
      }
      if (cliCompatNeedsAction(entry)) {
        return {
          state: 'warn',
          fix: fixFor(entry),
          providers: [entry.provider],
          task: entry.task ?? null,
          recommendedVersion: entry.compatibleVersion,
        }
      }
      // 区间内但低于推荐版：不阻塞，但升级 IDE 后建议对齐推荐版本；超出区间的问题优先。
      if (!behind && cliCompatBehindRecommended(entry)) {
        behind = entry
      }
    }
    if (behind) {
      return {
        state: 'warn',
        fix: fixFor(behind),
        providers: [behind.provider],
        task: behind.task ?? null,
        recommended: true,
        recommendedVersion: behind.compatibleVersion,
      }
    }
    return { state: 'ok', fix: null, providers: available }
  })()

  return { cli, account, version }
}

// ---- 首启向导步进 ----

export type OnboardingWizardStage = 'loading' | 'setup' | 'account' | 'model' | 'complete'

export type OnboardingWizardInput = {
  statusLoaded: boolean
  environmentReady: boolean
  setupSkipped: boolean
  importState: 'idle' | 'imported' | 'skipped'
  accountState: 'idle' | 'connected' | 'skipped'
  hasUsableAccount: boolean
  modelState: 'idle' | 'confirmed'
}

export const resolveOnboardingWizardStage = (input: OnboardingWizardInput): OnboardingWizardStage => {
  if (!input.statusLoaded) {
    return 'loading'
  }
  if (!input.environmentReady && !input.setupSkipped) {
    return 'setup'
  }
  const accountDone =
    input.importState !== 'idle' || input.accountState !== 'idle' || input.hasUsableAccount
  if (!accountDone) {
    return 'account'
  }
  if (input.modelState !== 'confirmed') {
    return 'model'
  }
  return 'complete'
}

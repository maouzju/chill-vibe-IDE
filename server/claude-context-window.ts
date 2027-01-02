import { buildClaudeAgentAliasModelEnv } from '../shared/models.js'
import { isCliLoginProfile, type ProviderProfile } from '../shared/schema.js'
import { discoveredClaudeWindow, readClaudeUserEnv } from './model-discovery.js'

// 2.1.322 实测：未收录的 claude-opus-5-6 固定报 200k，MAX_CONTEXT_TOKENS
// 对 claude-* 也不生效；[1m] 才同时改变 CLI 压缩阈值和 result 读数。
// 只修界面的百分比挡不住 CLI 提前压缩。见 claude-window-inference。
const million = 1_000_000
const positive = (value: number) => Number.isSafeInteger(value) && value > 0 ? value : undefined

export const inferClaudeWindow = (model: string, env: NodeJS.ProcessEnv, discovered?: number) => {
  const id = model.trim().toLowerCase()
  const disabled = /^(1|true|yes|on)$/i.test(env.CLAUDE_CODE_DISABLE_1M_CONTEXT?.trim() ?? '')
  const configured = positive(Number(env.CLAUDE_CODE_MAX_CONTEXT_TOKENS))
  const hint = /(?:^|[-_:/\s])(\d+(?:\.\d+)?)([km])(?:-context)?$/.exec(id)
  // 125M/350M 等通常是模型参数量，并非上下文容量。
  const tokens = hint && positive(Number(hint[1]) * (hint[2] === 'm' ? million : 1000))
  const named = tokens && tokens <= 10 * million ? tokens : undefined
  // Only versioned Claude IDs: no substring matches on arbitrary gateway aliases or dates.
  const version = /^(?:[\w.-]+\/)?(?:claude-)?(opus|sonnet|fable|haiku)-(\d{1,2})(?:[.-](\d{1,2}))?(?:-\d{8})?$/.exec(id)
  const major = Number(version?.[2])
  const minor = Number(version?.[3] ?? 0)
  const nativeLong = version && (major > 5 || (major === 5 && (version[1] !== 'haiku' || minor >= 5)) ||
    (version[1] === 'opus' && major === 4 && minor >= 7))
  const inferred = configured ?? (id.endsWith('[1m]') ? million : discovered ?? named ??
    (nativeLong || id === 'opus' || id === 'sonnet' ? million : undefined))
  return disabled && (inferred ?? million) >= million ? 200_000 : inferred
}

export const claudeLaunchModel = (model: string, size?: number) => {
  if (!size) return model
  const base = model.trim().replace(/\[1m\]$/i, '')
  return size === million ? base + '[1m]' : base
}

export const claudeCliModel = (model: string, env: NodeJS.ProcessEnv) =>
  claudeLaunchModel(model, inferClaudeWindow(model, env))

// 和模型发现共用真实上游（不是本地代理地址）与账户。先确定别名，再应用主模型专属
// 容量，避免例如 custom-512k 影响 Opus 子代理的启动参数。
export const applyClaudeWindowEnv = async (
  env: NodeJS.ProcessEnv, model: string, profile?: Pick<ProviderProfile, 'baseUrl' | 'apiKey' | 'authMode'> | null,
  servedWindow?: number,
) => {
  const pick = await readClaudeUserEnv()
  for (const name of ['CLAUDE_CODE_DISABLE_1M_CONTEXT', 'CLAUDE_CODE_MAX_CONTEXT_TOKENS']) {
    const value = pick(name)
    if (value) env[name] = value
  }
  const profileKey = profile?.apiKey.trim()
  const key = isCliLoginProfile(profile) ? '' :
    profileKey || pick('ANTHROPIC_AUTH_TOKEN') || pick('ANTHROPIC_API_KEY')
  const base = profile && profileKey ? profile.baseUrl : pick('ANTHROPIC_BASE_URL')
  const lookup = (id: string) => key ? discoveredClaudeWindow(base, key, id) : undefined
  for (const [name, id] of Object.entries(buildClaudeAgentAliasModelEnv())) {
    if (!pick(name) && inferClaudeWindow(id, env, lookup(id)) === million) env[name] = id + '[1m]'
  }
  const discovered = servedWindow ?? lookup(model)
  const inferred = inferClaudeWindow(model, env, discovered)
  const size = servedWindow ? Math.min(inferred ?? servedWindow, servedWindow) : inferred
  // 2.1.357 实测：[1m] 只选容量，原生压缩仍按 400k。让 CLI 自留输出余量，
  // 用启动环境而非 --autocompact，避免旧 CLI 因未知参数拒绝续聊。最低支持 100k。
  const compact = pick('CLAUDE_CODE_AUTO_COMPACT_WINDOW')
  if (servedWindow && size && Number(compact) > size) {
    if (size >= 100_000) env.CLAUDE_CODE_AUTO_COMPACT_WINDOW = String(size)
    else delete env.CLAUDE_CODE_AUTO_COMPACT_WINDOW
  } else if (compact) env.CLAUDE_CODE_AUTO_COMPACT_WINDOW = compact
  else if (size && size >= 100_000) env.CLAUDE_CODE_AUTO_COMPACT_WINDOW = String(size)
  if (size && (size !== million || discovered)) env.CLAUDE_CODE_MAX_CONTEXT_TOKENS = String(size)
}

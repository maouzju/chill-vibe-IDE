import fs from 'fs'

import { writeServerLog } from './crash-logger.js'
import { findClaudeSessionFile } from './session-fork.js'

// 症状：会话"被诅咒"——停止过一次之后，再怎么继续都是
//   `API Error: 400 messages.N: system content must contain at least one block`，重试永远一样。
// 根因（2026-09-28 实测坐实）：用户停止后 CLI 往原生 jsonl 写一条 model="<synthetic>"、
//   正文「No response requested.」的假回复；之后任何新进程 --resume 这份存档，CLI 2.1.280
//   和 2.1.283 都会在它前面拼出一条 content=[] 的 system 消息，API 确定性 400。
//   全机扫描 34 个此类坏会话里 20 个带这条假回复；摘掉它后 3D-CONCEPT、rogue-td 两个
//   稳定复现的会话当场恢复。其余 14 个是停止后秒发时两个 CLI 并发写同一存档的瞬时竞态，
//   重放即可恢复，由 claude-session-pool 的"等旧进程退出再 --resume"处理。
// 为什么修存档而不是在代理层剔除空 system：cliRoutingEnabled 关着时流量直连中转，
//   不经本地代理；而且这条假回复本身没有任何信息量，摘掉不丢上下文。
// 只能在 spawn 之前调用：那时没有别的 CLI 进程在写这份文件。

const SYNTHETIC_MARKER = 'No response requested.'

const isSyntheticNoResponse = (entry: Record<string, unknown>) => {
  if (entry.type !== 'assistant') {
    return false
  }
  const message = entry.message as Record<string, unknown> | undefined
  if (!message || message.model !== '<synthetic>' || !Array.isArray(message.content)) {
    return false
  }
  return message.content.length > 0 && message.content.every((block) =>
    block && typeof block === 'object' &&
    (block as Record<string, unknown>).type === 'text' &&
    ((block as Record<string, unknown>).text as string | undefined)?.trim() === SYNTHETIC_MARKER)
}

export const stripSyntheticNoResponseEntries = (content: string) => {
  const lines = content.split('\n')
  const parsed = lines.map((raw) => {
    if (!raw.includes(SYNTHETIC_MARKER) && !raw.includes('"parentUuid"')) {
      return null
    }
    try {
      const value = JSON.parse(raw) as unknown
      return value && typeof value === 'object' ? value as Record<string, unknown> : null
    } catch {
      return null
    }
  })

  const replacedParent = new Map<string, unknown>()
  for (const entry of parsed) {
    if (entry && isSyntheticNoResponse(entry) && typeof entry.uuid === 'string') {
      replacedParent.set(entry.uuid, entry.parentUuid ?? null)
    }
  }
  if (replacedParent.size === 0) {
    return { content, removed: 0 }
  }

  const resolveParent = (parent: unknown) => {
    let current = parent
    const seen = new Set<string>()
    while (typeof current === 'string' && replacedParent.has(current) && !seen.has(current)) {
      seen.add(current)
      current = replacedParent.get(current)
    }
    return current
  }

  const output: string[] = []
  lines.forEach((raw, index) => {
    const entry = parsed[index]
    if (!entry) {
      output.push(raw)
      return
    }
    if (typeof entry.uuid === 'string' && replacedParent.has(entry.uuid)) {
      return
    }
    if (typeof entry.parentUuid === 'string' && replacedParent.has(entry.parentUuid)) {
      output.push(JSON.stringify({ ...entry, parentUuid: resolveParent(entry.parentUuid) }))
      return
    }
    output.push(raw)
  })

  return { content: output.join('\n'), removed: replacedParent.size }
}

// 症状：v0.20.32 起「停止后继续」反而更常红 `400 messages.N: system content must contain at least
//   one block`，续传自愈一轮轮重试仍是同一条（2026-09-29 另一台电脑现场，本机 30+ 个存档同型）。
// 根因（2026-09-29 抓包 + 反查 CLI 2.1.280 源码坐实）：CLI 的 per-turn-control beta 按每条回复
//   存下的 effort/perTurnEffort 推算「这一轮的档位」，档位与上一轮不同就在用户消息后塞一条
//   output_config 声明；紧跟的是 system 就合并进去，紧跟的是 assistant 就单独插一条 content=[]
//   的 system——中转站直接 400。--resume 时存档尾巴若是用户消息（停止留下的
//   「[Request interrupted by user]」、没回完的工具结果），CLI 会在它后面补一条不带 effort 的
//   合成回复，于是只要本次档位和历史不同（max→xhigh、开关 ultracode）就必中。上面摘合成回复
//   反而把尾巴还原成用户消息，自愈重起进程后原样复现——这就是"新版更严重"。
// 修法：只在尾巴悬空时摘掉历史回复上的档位戳，整段历史按本次档位算，不再有中途切换。
//   抓包验证 xhigh/max/low 三档恢复；尾巴是正常回复时不动（保住档位切换时的前缀缓存）。
// 为什么不设 CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS：它连 prompt-caching-scope、
//   context-management 一起关，代价远大于摘几个元数据字段。
const TURN_EFFORT_KEYS = ['effort', 'perTurnEffort'] as const

const parseEntry = (raw: string) => {
  try {
    const value = JSON.parse(raw) as unknown
    return value && typeof value === 'object' ? value as Record<string, unknown> : null
  } catch {
    return null
  }
}

const hasToolUse = (entry: Record<string, unknown>) => {
  const content = (entry.message as Record<string, unknown> | undefined)?.content
  return Array.isArray(content) && content.some((block) =>
    block && typeof block === 'object' && (block as Record<string, unknown>).type === 'tool_use')
}

// 主链最后一条对话条目是用户消息、或是等不到结果的 tool_use 时，CLI resume 会替它补回复。
const transcriptTailDangles = (lines: string[]) => {
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    const raw = lines[index]
    if (!raw.trim()) {
      continue
    }
    const entry = parseEntry(raw)
    if (!entry || entry.isSidechain === true || (entry.type !== 'user' && entry.type !== 'assistant')) {
      continue
    }
    return entry.type === 'user' || hasToolUse(entry)
  }
  return false
}

export const stripTurnEffortsWhenTailDangles = (content: string) => {
  if (!content.includes('"perTurnEffort"') && !content.includes('"effort"')) {
    return { content, stripped: 0 }
  }
  const lines = content.split('\n')
  if (!transcriptTailDangles(lines)) {
    return { content, stripped: 0 }
  }

  let stripped = 0
  const output = lines.map((raw) => {
    if (!raw.includes('"effort"') && !raw.includes('"perTurnEffort"')) {
      return raw
    }
    const entry = parseEntry(raw)
    if (!entry || entry.type !== 'assistant' || !TURN_EFFORT_KEYS.some((key) => key in entry)) {
      return raw
    }
    const rest = { ...entry }
    for (const key of TURN_EFFORT_KEYS) {
      delete rest[key]
    }
    stripped += 1
    return JSON.stringify(rest)
  })

  return stripped === 0 ? { content, stripped: 0 } : { content: output.join('\n'), stripped }
}

// 2026-12-23：CLI 2.1.322 换档时会回传空正文的签名块，预先摘除会改写正常历史。
// 旧上游可能明确拒收这种块（400）；仅授权同会话紧接着的一次恢复，不按 CLI 版本猜。
// 摘光后保留非空占位以免断 parentUuid 链，不能用会被模型照抄的英文句子。
const pendingThinkingRepairs = new Map<string, NodeJS.Timeout>()
export const registerRejectedThinkingRepair = (sessionId: string) => {
  clearTimeout(pendingThinkingRepairs.get(sessionId))
  const expiry = setTimeout(() => pendingThinkingRepairs.delete(sessionId), 60_000)
  pendingThinkingRepairs.set(sessionId, expiry.unref())
}

const EMPTY_THINKING_PLACEHOLDER = '…'
// 2026-10-10 之前的修复把占位写成了英文句子，已经落盘的存档里仍带着它，模型会照抄成可见文字。
const LEGACY_THINKING_PLACEHOLDER = '(thinking content unavailable)'

const isEmptyThinkingBlock = (block: unknown, rejected: boolean) => {
  const record = block as Record<string, unknown> | null
  return !!record && record.type === 'thinking' && typeof record.thinking === 'string' &&
    record.thinking.trim() === '' &&
    (rejected || typeof record.signature !== 'string' || !record.signature.trim())
}

const isLegacyPlaceholderBlock = (block: unknown) => {
  const record = block as Record<string, unknown> | null
  return !!record && record.type === 'text' && record.text === LEGACY_THINKING_PLACEHOLDER
}

const stripThinkingPass = (content: string, rejected: boolean) => {
  if (!content.includes('"thinking"') && !content.includes(LEGACY_THINKING_PLACEHOLDER)) {
    return { content, removed: 0 }
  }
  let removed = 0
  const output = content.split('\n').map((raw) => {
    if (!raw.includes('"thinking"') && !raw.includes(LEGACY_THINKING_PLACEHOLDER)) {
      return raw
    }
    const entry = parseEntry(raw)
    const message = entry?.message as Record<string, unknown> | undefined
    const blocks = message?.content
    if (entry?.type !== 'assistant' || entry.isSidechain === true || !message || !Array.isArray(blocks)) {
      return raw
    }
    const previousRemoved = removed
    const kept = blocks.flatMap((block) => {
      if (isLegacyPlaceholderBlock(block)) {
        removed += 1
        return [{ type: 'text', text: EMPTY_THINKING_PLACEHOLDER }]
      }
      return isEmptyThinkingBlock(block, rejected) ? [] : [block]
    })
    removed += blocks.length - kept.length
    if (removed === previousRemoved) return raw
    if (kept.length === 0) {
      kept.push({ type: 'text', text: EMPTY_THINKING_PLACEHOLDER })
    }
    return JSON.stringify({ ...entry, message: { ...message, content: kept } }) + (raw.endsWith('\r') ? '\r' : '')
  })
  return removed === 0 ? { content, removed: 0 } : { content: output.join('\n'), removed }
}

export const stripEmptyThinkingBlocks = (content: string, rejected = false) => {
  // 400 不一定点名具体块。先排除整份存档里的无签名坏块，不能因后面一条坏记录抹掉前面所有签名。
  const safe = stripThinkingPass(content, false)
  return rejected && safe.removed === 0 ? stripThinkingPass(content, true) : safe
}

// 中转站敏感词拦截（见 shared/sensitive-word-rejection.ts）：报错点名的词在存档里逐字打码。
// 合成报错气泡（isApiErrorMessage）本身也回显了这个词，一并打码，但不算「历史里还有」——
// 只有它的话说明词来自系统提示词/规则文件，打码续传也没用。
const SENSITIVE_WORD_MASK = '****'

const escapeRegExp = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

// 症状：打码后 --resume 每轮 400（thinking 签名校验失败），或某一行变成非法 JSON 被 CLI 跳过、
//   parentUuid 链断开丢历史。
// 根因（2026-11-20 审查）：旧实现对整行原始 JSON 做 raw.replace，thinking 正文被改而 signature 还是
//   原文的签名；词的首字母恰好是转义字母（`\t` + word）时还会替换出 `\****` 这种非法转义。
// 为什么不连签名一起摘掉 thinking 块：那是另一种有损修档，且词只在 thinking 里时本来就不该续传
//   （maskedInHistory 不计它 → 调用方停在终态）。所以只改解析后的字符串值，thinking 块整个跳过；
//   解析失败的行原样保留。
const SIGNED_BLOCK_TYPES = new Set(['thinking', 'redacted_thinking'])

const maskStringsOutsideSignedBlocks = (value: unknown, pattern: RegExp, onHits: (hits: number) => void): unknown => {
  if (typeof value === 'string') {
    const hits = value.match(pattern)?.length ?? 0
    if (hits === 0) {
      return value
    }
    onHits(hits)
    return value.replace(pattern, SENSITIVE_WORD_MASK)
  }
  if (Array.isArray(value)) {
    return value.map((item) => maskStringsOutsideSignedBlocks(item, pattern, onHits))
  }
  if (!value || typeof value !== 'object') {
    return value
  }
  const record = value as Record<string, unknown>
  if (typeof record.type === 'string' && SIGNED_BLOCK_TYPES.has(record.type)) {
    return value
  }
  return Object.fromEntries(Object.entries(record).map(([key, item]) =>
    [key, key === 'signature' ? item : maskStringsOutsideSignedBlocks(item, pattern, onHits)]))
}

export const maskSensitiveWordsInTranscript = (content: string, words: string[]) => {
  const usable = words.filter((word) => word && content.includes(word))
  if (usable.length === 0) {
    return { content, masked: 0, maskedInHistory: 0 }
  }
  const pattern = new RegExp(usable.map(escapeRegExp).join('|'), 'g')
  let masked = 0
  let maskedInHistory = 0
  const output = content.split('\n').map((raw) => {
    if (!usable.some((word) => raw.includes(word))) {
      return raw
    }
    const entry = parseEntry(raw)
    if (!entry) {
      return raw
    }
    let hits = 0
    const maskedEntry = maskStringsOutsideSignedBlocks(entry, pattern, (count) => {
      hits += count
    })
    if (hits === 0) {
      return raw
    }
    masked += hits
    if (entry.isApiErrorMessage !== true) {
      maskedInHistory += hits
    }
    return JSON.stringify(maskedEntry)
  })
  return masked === 0 ? { content, masked: 0, maskedInHistory: 0 } : { content: output.join('\n'), masked, maskedInHistory }
}

// 待打码的词按会话登记，下一次 spawn 前的 repair 里落盘后清掉。
const pendingSensitiveWordScrubs = new Map<string, Set<string>>()

export const registerSensitiveWordScrub = (sessionId: string, words: string[]) => {
  const pending = pendingSensitiveWordScrubs.get(sessionId) ?? new Set<string>()
  for (const word of words) pending.add(word)
  pendingSensitiveWordScrubs.set(sessionId, pending)
}

// 同步读：只在报错那一刻判断「存档里还有没有这个词」，决定要不要续传。
export const countSensitiveWordsInClaudeSession = (
  sessionId: string,
  words: string[],
  findSessionFile: (sessionId: string) => string | null = findClaudeSessionFile,
) => {
  try {
    const filePath = findSessionFile(sessionId)
    if (!filePath) {
      return 0
    }
    return maskSensitiveWordsInTranscript(fs.readFileSync(filePath, 'utf8'), words).maskedInHistory
  } catch {
    return 0
  }
}

// 返回修掉的条数（合成回复 + 档位戳 + 空 thinking 块 + 敏感词）；任何读写失败都 fail-open 返回 0，照常 --resume。
export const repairClaudeSessionForResume = async (
  sessionId: string,
  findSessionFile: (sessionId: string) => string | null = findClaudeSessionFile,
): Promise<number> => {
  // 先消费再查找：文件暂缺、读失败或并发启动都不能把本次授权留给下一轮。
  const rejection = pendingThinkingRepairs.get(sessionId)
  pendingThinkingRepairs.delete(sessionId)
  clearTimeout(rejection)
  try {
    const filePath = findSessionFile(sessionId)
    if (!filePath) {
      return 0
    }
    const original = await fs.promises.readFile(filePath, 'utf8')
    const synthetic = original.includes(SYNTHETIC_MARKER)
      ? stripSyntheticNoResponseEntries(original)
      : { content: original, removed: 0 }
    const efforts = stripTurnEffortsWhenTailDangles(synthetic.content)
    const thinking = stripEmptyThinkingBlocks(efforts.content, Boolean(rejection))
    const scrubWords = pendingSensitiveWordScrubs.get(sessionId)
    pendingSensitiveWordScrubs.delete(sessionId)
    const sensitive = scrubWords
      ? maskSensitiveWordsInTranscript(thinking.content, [...scrubWords])
      : { content: thinking.content, masked: 0 }
    if (synthetic.removed === 0 && efforts.stripped === 0 && thinking.removed === 0 && sensitive.masked === 0) {
      return 0
    }
    const tempPath = `${filePath}.chill-vibe-repair.tmp`
    await fs.promises.writeFile(tempPath, sensitive.content, 'utf8')
    await fs.promises.rename(tempPath, filePath)
    // 日志只记个数不记词本身：server.log 常被贴进会话里取证，带词又会被拦。
    const summary = {
      sessionId,
      syntheticRemoved: synthetic.removed,
      effortStripped: efforts.stripped,
      emptyThinkingRemoved: thinking.removed,
      sensitiveWordsMasked: sensitive.masked,
    }
    // 症状：2026-10-14 取证「续传到底有没有修过存档」只能去数 jsonl 里剩几个空块。
    // 根因：打包版后端无控制台，console.warn 不落盘（同 providers.ts 的 [claude-result]）。
    console.warn(`[claude-session-repair] removed. ${JSON.stringify(summary)}`)
    void writeServerLog('INFO', '[claude-session-repair] removed.', summary)
    return synthetic.removed + efforts.stripped + thinking.removed + sensitive.masked
  } catch (error) {
    void writeServerLog('WARN', '[claude-session-repair] repair skipped.', {
      sessionId,
      error: error instanceof Error ? error.message : String(error),
    })
    return 0
  }
}

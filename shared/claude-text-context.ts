import { canCloseMarkdownFence, markdownFenceContainer, markdownFencePrefix } from './markdown-code-ranges.js'

// 协议标签可能出现在行内代码或代码围栏中。仅跟踪已经读过的正文，不把历史
// 与新分片拼起来重扫，也不让已丢弃的工具载荷里的反引号改变正文的引用状态。
export const createClaudeTextContext = () => {
  let inline = 0
  let fence = ''
  let fenceSize = 0
  let container = markdownFenceContainer('')
  let prefix: string | undefined = ''
  let afterCR = false
  let hasProse = false
  let questionWrapper = false
  let inFenceHeader = false
  let closing = false
  let indent = 0
  let run = ''
  let size = 0

  const finishRun = () => {
    if (!size) return
    // 容器和围栏可能被拆在不同分片。只记候选前缀，不缓存整行或已剥离的工具载荷。
    if (size >= 3 && !fence && prefix !== undefined && markdownFencePrefix.test(prefix + run.repeat(3))) {
      fence = run
      fenceSize = size
      container = markdownFenceContainer(prefix)
      questionWrapper = !hasProse && indent <= 3
      inFenceHeader = true
      inline = 0
    } else if (fence) {
      closing = run === fence && size >= fenceSize && prefix !== undefined && canCloseMarkdownFence(container, prefix)
    } else if (run === '`' && (!inline || inline === size)) {
      inline = inline ? 0 : size
    }
    indent = Infinity
    prefix = undefined
    hasProse = true
    size = 0
  }

  const leaveContainer = (first: string) => {
    if (fence && indent !== Infinity && ((container.quoted && first !== '>') || (container.indented && indent < 4))) {
      fence = ''
    }
  }

  return {
    read(text: string) {
      for (let i = 0; i < text.length; i++) {
        const ch = text[i]!
        if (afterCR && ch === '\n') {
          afterCR = false
          continue
        }
        afterCR = ch === '\r'
        if (size && ch !== run) finishRun()
        if (!size && fence && indent !== Infinity && !/[ \t\r\n]/.test(ch)) leaveContainer(ch)
        if (ch === '`' || ch === '~') {
          run = ch
          size++
        } else if (ch === '\n' || ch === '\r') {
          inFenceHeader = false
          if (closing) fence = ''
          if (indent !== Infinity) inline = 0
          closing = false
          indent = 0
          prefix = ''
        } else {
          if (prefix !== undefined) {
            prefix = prefix.length < 128 && /[ \t>0-9.)*+-]/.test(ch) ? prefix + ch : undefined
          }
          if (ch === ' ' || ch === '\t') {
            indent += ch === '\t' ? 4 : 1
            continue
          }
          hasProse = true
          if (!inFenceHeader) questionWrapper = false
          closing = false
          indent = Infinity
        }
      }
    },
    quotesTag(toolCall: boolean) {
      // 下一个字符是标签起点，不会继续反引号。兼容模型将真正的提问包在 XML 围栏中。
      finishRun()
      leaveContainer('<')
      return inline !== 0 || (!!fence && (toolCall || !questionWrapper))
    },
  }
}

export const askUserOpen = '<ask-user-question>'
export const askUserClose = '</ask-user-question>'

// Tag pairs that must never reach the chat UI as raw text. `ask-user-question`
// is our own convention for rendering choice cards. `function_calls` is the
// container Claude wraps a real tool invocation in, and `invoke` is the tool
// call itself — the model sometimes emits the bare `<invoke …>…</invoke>`
// *without* the outer `<function_calls>` wrapper, so that form must be stripped
// on its own too. When a tool call is typed as prose instead of a structured
// tool_use block, this raw XML (with nested invoke/parameter tags) would
// otherwise leak verbatim and then fail to parse in the chat bubble.
//
// `bodyStartsWith` lists the byte sequences that legitimately follow the open
// tag in a *real* block: an ask-user card is always `<ask-user-question>{...`,
// a wrapped tool call is always `<function_calls><invoke ...`, and a bare
// invoke is always `<invoke …>` (an attribute space) or `<invoke>` (immediate
// close). When the open tag is instead followed by anything else — a backtick,
// punctuation, prose — the model is merely *talking about* the tag, so it must
// pass through untouched rather than swallow the surrounding explanation.
const invokeStarts = [' ', '>', '\t', '\n', '\r'] as const
const namespacedInvoke = {
  open: 'antml:invoke',
  close: '</invoke>',
  bodyStartsWith: [' name'],
  toolCall: true,
  allowLeadingWhitespace: false,
} as const
const STRIPPED_TAG_PAIRS = [
  {
    open: askUserOpen,
    close: askUserClose,
    bodyStartsWith: ['{', '```'],
    toolCall: false,
    allowLeadingWhitespace: true,
  },
  {
    open: '<function_calls>',
    close: '</function_calls>',
    bodyStartsWith: invokeStarts.map(ch => '<invoke' + ch),
    toolCall: true,
    // Real Claude output pretty-prints the wrapper, e.g.
    // `<function_calls>\n  <invoke …>`, so the `<invoke` body marker is not
    // flush against the container. Tolerate whitespace between the two or the
    // wrapper leaks (and the inner `<parameter>` text with it).
    allowLeadingWhitespace: true,
  },
  {
    open: '<invoke',
    close: '</invoke>',
    bodyStartsWith: invokeStarts,
    toolCall: true,
    allowLeadingWhitespace: false,
  },
  {
    // Gateway-mangled typed tool call: a bad proxy node can eat the leading `<`
    // and expose the internal namespace, leaving `antml:invoke name="...">`.
    // The close tag may arrive intact or mangled (`</invoke">`); a mangled
    // close never matches, so the block is held and dropped on flush like any
    // truncated real tool call. Body is pinned to ` name` so prose that merely
    // mentions antml:invoke (e.g. discussing this very bug) passes through.
    ...namespacedInvoke,
    open: '<' + namespacedInvoke.open,
  },
  namespacedInvoke,
  {
    // If Claude's malformed text loses the outer wrapper/invoke tag, the nested
    // parameter can still leak by itself. ReactMarkdown hides `<parameter ...>`
    // but renders the inner value (`count`), so strip attribute-bearing
    // parameter blocks as tool-call internals too. A plain `<parameter>` mention
    // is not treated as a real block unless it is backtick-prefixed prose, so
    // ordinary explanations are not swallowed just for naming the tag.
    open: '<parameter',
    close: '</parameter>',
    bodyStartsWith: [' ', '\t', '\n', '\r'],
    toolCall: true,
    allowLeadingWhitespace: false,
  },
] as const

export type StrippedTagPair = (typeof STRIPPED_TAG_PAIRS)[number]

const escapeRegExp = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

// 单个交替匹配器按顺序找起点。2026-12-17 实测：每次对五个标签分别
// indexOf，2 万个反引号示例会反复扫描整个后缀，单次 push 卡住后台 3.8 秒。
const openTagPattern = new RegExp(STRIPPED_TAG_PAIRS.map(pair => escapeRegExp(pair.open)).join('|'), 'gi')
const pairsByOpen = new Map<string, StrippedTagPair>(STRIPPED_TAG_PAIRS.map(pair => [pair.open, pair]))

export const nextClaudeTag = (text: string, from: number) => {
  openTagPattern.lastIndex = from
  let match: RegExpExecArray | null
  while ((match = openTagPattern.exec(text))) {
    const actual = match[0]
    const pair = pairsByOpen.get(actual) ??
      (actual.toLowerCase() === askUserOpen ? STRIPPED_TAG_PAIRS[0] : undefined)
    if (pair) return { pair, actual, index: match.index, end: openTagPattern.lastIndex }
  }
}

const questionEnd = /<\/ask-user-question>/gi
export const findClaudeClose = (pair: StrippedTagPair, text: string, from: number) => {
  if (pair.toolCall) return text.indexOf(pair.close, from)
  questionEnd.lastIndex = from
  return questionEnd.exec(text)?.index ?? -1
}

export const isClaudeClosePrefix = (pair: StrippedTagPair, suffix: string) =>
  suffix.length < pair.close.length && pair.close.startsWith(pair.toolCall ? suffix : suffix.toLowerCase())

// Returns the index at which a *partial* open tag (for any stripped tag pair)
// begins at the very end of `text`, or -1 when the tail cannot be the start of
// one. This lets the incremental stripper hold back a few trailing characters
// that might still grow into an opening tag instead of leaking e.g. `<ask` or
// `<function` to the UI. When several tags could match, the earliest start
// index wins so the longest possible prefix is retained.
export const findTrailingOpenTagPrefix = (text: string): number => {
  let earliest = -1

  for (const { open } of STRIPPED_TAG_PAIRS) {
    const maxLen = Math.min(open.length - 1, text.length)

    for (let len = maxLen; len > 0; len -= 1) {
      const prefix = open.slice(0, len)
      if (open === askUserOpen ? text.slice(-len).toLowerCase() === prefix : text.endsWith(prefix)) {
        const start = text.length - len
        if (earliest === -1 || start < earliest) {
          earliest = start
        }
        break
      }
    }
  }

  return earliest
}

// 2026-12-17：写文件的参数里也可能有可解析的提问甚至反引号。只搜提问会
// 误弹窗或漏掉后面的真问题；从外向内一次跳过整个载荷，引用状态只读正文。
export function* claudeProtocolBlocks(text: string) {
  const context = createClaudeTextContext()
  let cursor = 0
  let scanned = 0
  for (;;) {
    const tag = nextClaudeTag(text, cursor)
    if (!tag) break
    const { pair, index, end } = tag
    context.read(text.slice(scanned, index))
    scanned = index
    cursor = end
    if (context.quotesTag(pair.toolCall)) continue

    let start = end
    if (pair.allowLeadingWhitespace) {
      while (start < text.length && /\s/.test(text[start]!)) start++
    }
    if (!pair.bodyStartsWith.some(prefix => text.startsWith(prefix, start) || prefix.startsWith(text.slice(start)))) continue
    const close = findClaudeClose(pair, text, start)
    const to = close < 0 ? text.length : close + pair.close.length
    yield { from: index, body: end, bodyEnd: close < 0 ? undefined : close, to, toolCall: pair.toolCall }
    scanned = cursor = to
  }
}

export function* claudeQuestionBlocks(text: string) {
  for (const block of claudeProtocolBlocks(text)) {
    if (!block.toolCall) yield block
  }
}

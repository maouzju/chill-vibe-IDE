import { findMarkdownCodeRanges, trimMarkdownProse } from './markdown-code-ranges.js'
import type { ChatMessage } from './schema.js'

// 2026-12-18：回放挤掉开围栏后，代码示例会真的关卡或挂起。
// 缺失的部分也可能在已存前缀之后，不能从剩余文字猜上下文。整条覆盖会清掉缺口。
export const canInterpretAssistantMarkers = (message: Pick<ChatMessage, 'meta'>) => {
  const gap = Number(message.meta?.streamGap)
  return !(Number.isSafeInteger(gap) && gap > 0)
}

// 2026-12-17：1.8 万个未闭合起点加行内空白让两条显示/结算路径各卡约 2s，
// 波浪线围栏里的示例还会真的关掉会话。只向前读标签，共用转录的代码范围；
// 不先删除代码块再配对，避免两边正文拼出原本不存在的指令。
const patterns = {
  pending: {
    token: /<chill-vibe-pending\b([^<>]*)>|<\/chill-vibe-pending\s*>/gi,
    tail: /^[ \t]*<chill-vibe-pending\b/i,
  },
  reply: {
    token: /^[ \t]*<chill-vibe-reply()>|<\/chill-vibe-reply>[ \t]*$/gim,
    tail: /^[ \t]*<chill-vibe-reply>/i,
  },
  close: {
    token: /^[ \t]*<chill-vibe-confident-close\b([^<>]*)>|<\/chill-vibe-confident-close\s*>[ \t]*$/gim,
    tail: /^[ \t]*<chill-vibe-confident-close\b/i,
  },
}

export const readAssistantMarkers = (text: string, kind: keyof typeof patterns) => {
  const { token, tail } = patterns[kind]
  const ranges = findMarkdownCodeRanges(text, true)
  let range = 0
  const inCode = (offset: number) => {
    while (ranges[range] && ranges[range]![1] <= offset) range++
    return ranges[range] !== undefined && ranges[range]![0] <= offset
  }
  let opening: RegExpMatchArray | undefined
  let last: { attributes: string; body: string; end: number } | undefined
  let visible = ''
  let cursor = 0
  for (const match of text.matchAll(token)) {
    if (inCode(match.index)) continue
    if (match[1] !== undefined) {
      opening = match
    } else if (opening) {
      const start = opening.index!
      const body = text.slice(start + opening[0].length, match.index)
      if (kind !== 'pending' && /[\r\n]/.test(body)) {
        opening = undefined
        continue
      }
      last = { attributes: opening[1]!, body, end: match.index + match[0].length }
      visible += text.slice(cursor, start)
      cursor = match.index + match[0].length
      opening = undefined
    }
  }
  // 只有最后一行还可能是没写完的标记，不能从一段举例文字截到回复末尾。
  const line = Math.max(text.lastIndexOf('\n'), text.lastIndexOf('\r')) + 1
  const incomplete = line >= cursor && tail.test(text.slice(line)) &&
    !(kind === 'close' && /<\/chill-vibe-confident-close\s*>/i.test(text.slice(line))) &&
    !(kind === 'reply' && /<\/chill-vibe-reply>/i.test(text.slice(line))) &&
    !ranges.some(([start, end]) => start <= line && line < end)
  if (!last && !incomplete) return { last, visible: text }
  visible += text.slice(cursor, incomplete ? line : text.length)
  return {
    last,
    visible: trimMarkdownProse(visible.replace(/(?<![ \t])[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n')),
  }
}

export const splitReplySuggestion = (content: string) => {
  if (!content.includes('<chill-vibe-reply>')) return { visible: content, suggestion: '' }
  const { visible, last } = readAssistantMarkers(content, 'reply')
  const body = last?.body.trim() ?? ''
  const valid = last && !content.slice(last.end).trim() &&
    body.length <= 100 && !/^[!/]|[<>\p{Cc}\p{Bidi_Control}]/u.test(body)
  return { visible, suggestion: valid ? body : '' }
}

export const assistantBody = (message: Pick<ChatMessage, 'content' | 'meta'>) =>
  canInterpretAssistantMarkers(message) ? splitReplySuggestion(message.content).visible : message.content

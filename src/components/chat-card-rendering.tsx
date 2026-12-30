import type { ComponentProps, CSSProperties, MouseEvent as ReactMouseEvent, ReactNode } from 'react'
import { createContext, useContext } from 'react'
import ReactMarkdown, { defaultUrlTransform } from 'react-markdown'
import { stripAgentPendingMarkers } from '../../shared/agent-pending-marker'
import { stripConfidentCloseMarkers } from '../../shared/confident-close-marker'
import { findMarkdownCodeRanges, markdownFencePrefix } from '../../shared/markdown-code-ranges'
import { canInterpretAssistantMarkers, splitReplySuggestion } from '../../shared/assistant-control-markers'
import remarkGfm from 'remark-gfm'

import type { AppLanguage, ChatMessage, StreamEditedFile } from '../../shared/schema'
import { chatMediaSource } from '../../shared/chat-media'
import { resolveMarkdownImageSrc } from '../../shared/local-image-protocol'
import { MessageImageSnapshotContext } from './message-image-snapshot-context'
import { MarkdownZoomableImage } from './ImageLightbox'
import { collectSiblingLightboxImageReferences } from './image-lightbox-math'
import { openExternalLink, openMessageLocalLink } from '../api'
import { describeFileActionError } from './file-action-errors'
import { previewLinkLabels } from '../markdown-preview'
import { parseStructuredAgentsMessage, readStructuredData, stripLeakedClaudeToolXml } from './chat-card-parsing'
import type { StructuredAgentsMessage, StructuredToolGroupItem } from './chat-card-parsing'
import { MessageFileOpenContext } from './message-file-open-context'
import type {
  MessageFileOpenHandler,
  MessageImagePreviewHandler,
} from './message-file-open-context'
import {
  isLocalMessageLinkHref,
  isMessageImageReferencePath,
  resolveFileReferenceClickAction,
  resolveMessageFileTarget,
  resolveMessageLinkAction,
} from './message-file-reference'

// Module-level constants prevent ReactMarkdown from re-initializing its plugin
// pipeline on every render (new array identity = new pipeline).
const REMARK_PLUGINS = [remarkGfm]
// 2026-12-18：未闭合 [ 后跟 187 行日志，每行只有 702 字，逐词回查整段仍卡住 8 秒以上。
// 长段只跳过 micromark 逐词探测，保留 GFM 在语法树上识别网址和邮箱的第二遍处理；
// 不能靠截断日志或移除整个 GFM（会丢表格和任务列表）。
function deferLiteralAutolinks(this: { data(): object }) {
  const data = this.data()
  if (!('micromarkExtensions' in data) || !Array.isArray(data.micromarkExtensions)) return
  data.micromarkExtensions.push({
    disable: { null: ['emailAutolink', 'wwwAutolink', 'protocolAutolink'] },
  })
}
const LONG_MARKDOWN_PLUGINS = [remarkGfm, deferLiteralAutolinks]

const hasLongMarkdownLabel = (text: string) => {
  const limit = 16_000
  if (text.length < limit || !text.includes('[')) return false
  let start = 0
  let depth = 0
  for (const token of text.matchAll(/\\.|[[\]]/g)) {
    if (token[0].length > 1) continue
    if (depth && token.index - start >= limit) return true
    if (token[0] === '[') {
      if (!depth) start = token.index
      depth++
    } else if (depth) depth--
  }
  return depth > 0 && text.length - start >= limit
}
const markdownComponentsCache = new Map<string, ReturnType<typeof createMarkdownComponents>>()

const normalizeLooseStrongMarkersInSegment = (segment: string) =>
  segment.replace(/\*\*\s+([^\s*\n][^*\n]*?\S)\s+\*\*/g, (_match, body: string) => `**${body}**`)

const getBacktickRunEnd = (line: string, start: number) => {
  let end = start
  while (line[end] === '`') {
    end += 1
  }
  return end
}

const transformMarkdownLineOutsideInlineCode = (
  line: string,
  transformSegment: (segment: string) => string,
) => {
  let nextLine = ''
  let cursor = 0

  while (cursor < line.length) {
    const openerStart = line.indexOf('`', cursor)
    if (openerStart < 0) {
      nextLine += transformSegment(line.slice(cursor))
      break
    }

    const openerEnd = getBacktickRunEnd(line, openerStart)
    const openerLength = openerEnd - openerStart
    let searchFrom = openerEnd
    let closerEnd = -1

    while (searchFrom < line.length) {
      const candidateStart = line.indexOf('`', searchFrom)
      if (candidateStart < 0) {
        break
      }

      const candidateEnd = getBacktickRunEnd(line, candidateStart)
      if (candidateEnd - candidateStart === openerLength) {
        closerEnd = candidateEnd
        break
      }
      searchFrom = candidateEnd
    }

    nextLine += transformSegment(line.slice(cursor, openerStart))
    if (closerEnd < 0) {
      nextLine += line.slice(openerStart)
      break
    }

    nextLine += line.slice(openerStart, closerEnd)
    cursor = closerEnd
  }

  return nextLine
}

const transformMarkdownOutsideCode = (
  content: string,
  transformSegment: (segment: string) => string,
) => {
  const lines = content.split('\n')
  let fenceOpen = false
  let fenceMarker = '```'

  return lines
    .map((line) => {
      const fenceMatch = line.match(/^\s{0,3}(`{3,}|~{3,})/)
      if (fenceMatch) {
        const marker = fenceMatch[1]!
        if (!fenceOpen) {
          fenceOpen = true
          fenceMarker = marker
        } else if (marker[0] === fenceMarker[0] && marker.length >= fenceMarker.length) {
          fenceOpen = false
        }
        return line
      }

      if (fenceOpen) {
        return line
      }

      return line.includes('`')
        ? transformMarkdownLineOutsideInlineCode(line, transformSegment)
        : transformSegment(line)
    })
    .join('\n')
}

// CommonMark treats backslashes in link destinations as escapes and silently
// drops them, so `[file](D:\proj\note.md)` reaches the <a> as `D:projnote.md`
// and `![preview](D:\proj\shot.png)` breaks the same way. Rewrite Windows-style
// destinations to forward slashes before parsing; path.win32 resolution in the
// main process accepts both separators.
const MARKDOWN_REFERENCE_LINK_PREFIX_PATTERN = /^(\s{0,3}\[[^\]\n]+\]:\s*)/

const normalizeWindowsLinkDestination = (destination: string) => {
  const isAngleWrapped = destination.startsWith('<') && destination.endsWith('>')
  const pathValue = isAngleWrapped ? destination.slice(1, -1) : destination

  if (
    !pathValue.includes('\\')
    || pathValue.startsWith('#')
    || pathValue.startsWith('?')
  ) {
    return destination
  }

  const isWindowsDrivePath = /^[a-z]:\\/i.test(pathValue)
  const hasExplicitScheme = /^[a-z][a-z\d+.-]*:/i.test(pathValue)
  if (!isWindowsDrivePath && hasExplicitScheme) {
    return destination
  }

  const normalizedPath = pathValue.replace(/\\/g, '/')
  return isAngleWrapped ? `<${normalizedPath}>` : normalizedPath
}

type InlineMarkdownDestination = {
  destinationEnd: number
  closingParenIndex: number
}

const findLineClosingParen = (segment: string, searchFrom: number) => {
  const closingParenIndex = segment.indexOf(')', searchFrom)
  const newlineIndex = segment.indexOf('\n', searchFrom)
  return closingParenIndex >= 0 && (newlineIndex < 0 || closingParenIndex < newlineIndex)
    ? closingParenIndex
    : -1
}

const findInlineMarkdownDestination = (
  segment: string,
  destinationStart: number,
): InlineMarkdownDestination | null => {
  if (segment[destinationStart] === '<') {
    const angleEnd = segment.indexOf('>', destinationStart + 1)
    if (angleEnd < 0 || segment.slice(destinationStart, angleEnd).includes('\n')) {
      return null
    }
    const closingParenIndex = findLineClosingParen(segment, angleEnd + 1)
    return closingParenIndex < 0
      ? null
      : { destinationEnd: angleEnd + 1, closingParenIndex }
  }

  let nestedParenDepth = 0
  for (let index = destinationStart; index < segment.length; index += 1) {
    const char = segment[index]!
    if (char === '\n') {
      return null
    }
    if (char === '(') {
      nestedParenDepth += 1
      continue
    }
    if (char === ')') {
      if (nestedParenDepth === 0) {
        return { destinationEnd: index, closingParenIndex: index }
      }
      nestedParenDepth -= 1
      continue
    }
    if (/\s/u.test(char) && nestedParenDepth === 0) {
      const closingParenIndex = findLineClosingParen(segment, index)
      return closingParenIndex < 0
        ? null
        : { destinationEnd: index, closingParenIndex }
    }
  }

  return null
}

const findReferenceMarkdownDestinationEnd = (segment: string, destinationStart: number) => {
  if (segment[destinationStart] === '<') {
    const angleEnd = segment.indexOf('>', destinationStart + 1)
    return angleEnd < 0 ? null : angleEnd + 1
  }

  let nestedParenDepth = 0
  for (let index = destinationStart; index < segment.length; index += 1) {
    const char = segment[index]!
    if (char === '(') {
      nestedParenDepth += 1
      continue
    }
    if (char === ')') {
      if (nestedParenDepth === 0) {
        return index
      }
      nestedParenDepth -= 1
      continue
    }
    if (/\s/u.test(char) && nestedParenDepth === 0) {
      return index
    }
  }

  return segment.length
}

const normalizeWindowsLinkPathsInSegment = (segment: string) => {
  let normalized = ''
  let copiedThrough = 0
  let searchFrom = 0

  // 症状：流式输出一个尚未闭合的长 Windows Markdown 路径时，renderer 会整窗卡死。
  // 根因（2026-08-01 两份 native dump）：旧嵌套量词正则进入 V8 RegExp 指数回溯。
  // 不再微调正则；按字符线性找边界，见 Known Pitfall #234。
  while (searchFrom < segment.length) {
    const labelEnd = segment.indexOf('](', searchFrom)
    if (labelEnd < 0) {
      break
    }
    const labelStart = segment.lastIndexOf('[', labelEnd)
    if (labelStart < 0 || segment.indexOf(']', labelStart) !== labelEnd) {
      searchFrom = labelEnd + 2
      continue
    }

    let destinationStart = labelEnd + 2
    while (destinationStart < segment.length && /\s/u.test(segment[destinationStart]!)) {
      destinationStart += 1
    }
    const parsed = findInlineMarkdownDestination(segment, destinationStart)
    if (!parsed) {
      searchFrom = labelEnd + 2
      continue
    }

    const destination = segment.slice(destinationStart, parsed.destinationEnd)
    const nextDestination = normalizeWindowsLinkDestination(destination)
    if (nextDestination !== destination) {
      normalized += segment.slice(copiedThrough, destinationStart)
      normalized += nextDestination
      copiedThrough = parsed.destinationEnd
    }
    searchFrom = parsed.closingParenIndex + 1
  }

  normalized += segment.slice(copiedThrough)

  const referenceMatch = normalized.match(MARKDOWN_REFERENCE_LINK_PREFIX_PATTERN)
  if (!referenceMatch) {
    return normalized
  }
  const destinationStart = referenceMatch[0].length
  const destinationEnd = findReferenceMarkdownDestinationEnd(normalized, destinationStart)
  if (destinationEnd === null) {
    return normalized
  }
  const destination = normalized.slice(destinationStart, destinationEnd)
  const nextDestination = normalizeWindowsLinkDestination(destination)
  return nextDestination === destination
    ? normalized
    : `${normalized.slice(0, destinationStart)}${nextDestination}${normalized.slice(destinationEnd)}`
}

const normalizeWindowsLinkPaths = (content: string) =>
  content.includes('\\')
    ? transformMarkdownOutsideCode(content, normalizeWindowsLinkPathsInSegment)
    : content

const normalizeLooseStrongMarkers = (content: string) =>
  content.includes('**')
    ? transformMarkdownOutsideCode(content, normalizeLooseStrongMarkersInSegment)
    : content

const hasOddStandaloneInlineBacktickCount = (line: string) =>
  ((line.match(/(?<![\\`])`(?!`)/g) ?? []).length % 2) === 1

// Inline code cannot legally span a CommonMark block boundary. Providers can
// still emit exactly that while streaming or after a retry, for example:
//
//   - 卧`
//
//   室同时塞入床 ... PowerHandset.gd`
//
// ReactMarkdown then renders both backticks literally and splits one sentence
// into separate blocks. Join the next non-empty text line back onto the line
// holding the opener, but only when that later line already contains the
// matching close marker. This repairs the broken span without inventing a
// close marker for content that is still streaming.
const normalizeInlineCodeAcrossBlankLines = (content: string) => {
  if (!/`\r?\n/.test(content)) {
    return content
  }

  const lines = content.split('\n')
  let fenceOpen = false
  let fenceMarker = '```'

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index]!
    const fenceMatch = line.match(/^\s*(`{3,})/)
    if (fenceMatch) {
      const marker = fenceMatch[1]!
      if (!fenceOpen) {
        fenceOpen = true
        fenceMarker = marker
      } else if (marker.length >= fenceMarker.length) {
        fenceOpen = false
      }
      continue
    }

    if (
      fenceOpen ||
      !/(?<!`)`\s*$/.test(line) ||
      !hasOddStandaloneInlineBacktickCount(line)
    ) {
      continue
    }

    let nextContentLineIndex = index + 1
    while (
      nextContentLineIndex < lines.length &&
      lines[nextContentLineIndex]!.trim() === ''
    ) {
      nextContentLineIndex += 1
    }

    if (nextContentLineIndex === index + 1) {
      continue
    }

    const nextLine = lines[nextContentLineIndex]
    if (!nextLine || !hasOddStandaloneInlineBacktickCount(nextLine)) {
      continue
    }

    lines[index] = `${line.trimEnd()}${nextLine.trimStart()}`
    lines.splice(index + 1, nextContentLineIndex - index)
  }

  return lines.join('\n')
}

// GFM autolink-literal trims only ASCII trailing punctuation, so a bare URL
// followed by `**` or CJK fullwidth punctuation swallows those characters into
// the href (e.g. `**http://127.0.0.1:5273**（dev` → href `…5273**（dev`), which
// later fails `new URL()` in the main process and the click silently does
// nothing. Cut the URL at the first such character and rewrite it as an
// explicit [url](url) link so the href stays clean and `**` keeps working as a
// strong delimiter. CJK ideographs are NOT cut points — they are legal in URL
// paths (e.g. zh.wikipedia.org/wiki/中文); only fullwidth/CJK punctuation is.
const BARE_URL_PATTERN = /https?:\/\/[^\s<>]+/g
const BARE_URL_CUT_PATTERN = /\*\*|[\u2000-\u206F\u3000-\u303F\uFF00-\uFFEF]/
const BARE_URL_TRAILING_ASCII_PUNCTUATION = /[?!.,:;*_~'"]+$/

const normalizeBareUrlBoundariesInSegment = (segment: string) =>
  segment.replace(BARE_URL_PATTERN, (match: string, offset: number) => {
    // Skip URLs already inside explicit links `[text](url)`, link texts
    // `[http://…]`, plain parentheses, or `<autolinks>`.
    const prevChar = offset > 0 ? segment[offset - 1] : undefined
    if (prevChar === '<' || prevChar === '[' || prevChar === '(') {
      return match
    }

    const cut = match.match(BARE_URL_CUT_PATTERN)
    if (!cut || cut.index === undefined) {
      return match
    }

    const url = match.slice(0, cut.index).replace(BARE_URL_TRAILING_ASCII_PUNCTUATION, '')
    if (!/^https?:\/\/[^\s/]/.test(url)) {
      return match
    }

    return `[${url}](${url})${match.slice(cut.index)}`
  })

export const normalizeBareUrlBoundaries = (content: string) =>
  /https?:\/\//.test(content)
    ? transformMarkdownOutsideCode(content, normalizeBareUrlBoundariesInSegment)
    : content

const isMarkdownWhitespace = (char: string | undefined) => !char || /\s/.test(char)
const isMarkdownDelimiterBoundary = (char: string | undefined) =>
  !char || isMarkdownWhitespace(char) || /[a-z0-9]/i.test(char) === false

const maskInlineCodeContent = (line: string) => {
  let masked = ''
  let cursor = 0

  while (cursor < line.length) {
    const openerStart = line.indexOf('`', cursor)
    if (openerStart < 0) {
      masked += line.slice(cursor)
      break
    }

    const openerEnd = getBacktickRunEnd(line, openerStart)
    const openerLength = openerEnd - openerStart
    let searchFrom = openerEnd
    let closerStart = -1
    let closerEnd = -1

    while (searchFrom < line.length) {
      const candidateStart = line.indexOf('`', searchFrom)
      if (candidateStart < 0) {
        break
      }

      const candidateEnd = getBacktickRunEnd(line, candidateStart)
      if (candidateEnd - candidateStart === openerLength) {
        closerStart = candidateStart
        closerEnd = candidateEnd
        break
      }
      searchFrom = candidateEnd
    }

    masked += line.slice(cursor, openerEnd)
    if (closerStart < 0) {
      masked += line.slice(openerEnd)
      break
    }

    masked += ' '.repeat(closerStart - openerEnd)
    masked += line.slice(closerStart, closerEnd)
    cursor = closerEnd
  }

  return masked
}

const closeDanglingStrongSpan = (content: string) => {
  if (!content.includes('**')) {
    return content
  }

  let openStrongSpans = 0

  const countSegment = (segment: string) => {
    for (let index = 0; index < segment.length - 1; index += 1) {
      if (segment[index] !== '*' || segment[index + 1] !== '*') {
        continue
      }

      const prev = index > 0 ? segment[index - 1] : undefined
      const next = index + 2 < segment.length ? segment[index + 2] : undefined
      const partOfLongerRun = prev === '*' || next === '*'
      if (partOfLongerRun) {
        continue
      }

      const canOpen = !isMarkdownWhitespace(next) && next !== '/' && isMarkdownDelimiterBoundary(prev)
      const canClose = !isMarkdownWhitespace(prev) && isMarkdownDelimiterBoundary(next)

      if (canClose && openStrongSpans > 0) {
        openStrongSpans -= 1
      } else if (canOpen) {
        openStrongSpans += 1
      }

      index += 1
    }

    return segment
  }

  let fenceOpen = false
  let fenceMarker = '```'

  for (const line of content.split('\n')) {
    const fenceMatch = line.match(/^\s{0,3}(`{3,}|~{3,})/)
    if (fenceMatch) {
      const marker = fenceMatch[1]!
      if (!fenceOpen) {
        fenceOpen = true
        fenceMarker = marker
      } else if (marker[0] === fenceMarker[0] && marker.length >= fenceMarker.length) {
        fenceOpen = false
      }
      continue
    }

    if (!fenceOpen) {
      countSegment(line.includes('`') ? maskInlineCodeContent(line) : line)
    }
  }

  return openStrongSpans > 0 ? `${content}${'**'.repeat(openStrongSpans)}` : content
}

// 症状：整个窗口卡死、8 秒后被自动重置，反复发生（2026-12-04 一下午 4 次）。
// 根因：中转站把整页 Cloudflare 拦截网页当报错返回（1,306,758 字符，单行最长 478,592 的压缩 JS）。
//   remark-gfm 的自动识别网址在「前面有没闭合的 `[`」时每个词都往回扫一遍，单行越长越接近平方：
//   实测同一行 2 万字符 75ms、4 万 381ms、16 万 16.5s，整条消息 106s（Known Pitfall #536）。
// 决策：只截围栏外超过 2 万字符的单行，留开头 2000 字符并写明省略了多少；其余内容照常走 Markdown。
// 被否决：按整条消息长度降级成纯文本——正常长回复有 38 万字符（多行），那样会连它们的排版一起丢；
//   拆掉 remark-gfm 的自动链接——表格、任务列表也在同一个插件里，且裸网址识别是日常在用的功能。
const oversizedMarkdownLineChars = 20_000
const oversizedMarkdownLineKeptChars = 2_000
const markdownFencePattern = /^ {0,3}(`{3,}|~{3,})/

export const clampOversizedMarkdownLines = (content: string, language: AppLanguage = 'zh-CN'): string => {
  if (content.length <= oversizedMarkdownLineChars) {
    return content
  }

  const numberFormat = new Intl.NumberFormat('en-US')
  let output: string[] | null = null
  let openFence: { marker: string; length: number } | null = null
  let lineStart = 0
  let lineIndex = 0

  while (lineStart <= content.length) {
    const newlineIndex = content.indexOf('\n', lineStart)
    const lineEnd = newlineIndex < 0 ? content.length : newlineIndex
    const lineLength = lineEnd - lineStart
    // 围栏判断只看行首几个字符，别为它把几十万字符的行整行切出来。
    const fenceMatch = markdownFencePattern.exec(content.slice(lineStart, Math.min(lineEnd, lineStart + 16)))
    const fence = fenceMatch?.[1]

    let replacement: string | null = null
    if (fence && !openFence) {
      openFence = { marker: fence[0]!, length: fence.length }
    } else if (fence && openFence && fence[0] === openFence.marker && fence.length >= openFence.length) {
      openFence = null
    } else if (!openFence && lineLength > oversizedMarkdownLineChars) {
      const line = content.slice(lineStart, lineEnd)
      // 内嵌图片的 base64 没有方括号，不会触发回扫；截断它反而会丢图。
      if (!/data:image\//i.test(line)) {
        const omitted = numberFormat.format(lineLength - oversizedMarkdownLineKeptChars)
        replacement = line.slice(0, oversizedMarkdownLineKeptChars) + (language === 'en'
          ? ` … (line too long, ${omitted} characters omitted)`
          : ` …（此行过长，已省略 ${omitted} 个字符）`)
      }
    }

    if (replacement !== null) {
      output ??= lineIndex === 0 ? [] : content.slice(0, lineStart - 1).split('\n')
      output.push(replacement)
    } else {
      output?.push(content.slice(lineStart, lineEnd))
    }

    if (newlineIndex < 0) {
      break
    }
    lineStart = newlineIndex + 1
    lineIndex += 1
  }

  return output ? output.join('\n') : content
}

// While a reply is still streaming, the text can end mid-markdown: a lone
// opening backtick (the closing one has not arrived yet) or an unterminated
// ``` fenced block. CommonMark then keeps the trailing prose inside an
// unterminated code context, which can make the tail of the bubble disappear
// until the closing marker streams in — surfacing as a reply that looks
// truncated at the backtick. Auto-closing these dangling spans before handing
// the text to ReactMarkdown keeps every character visible during streaming
// without changing already-balanced content.
export const closeUnclosedMarkdownSpans = (content: string): string => {
  if (!content || (!content.includes('`') && !content.includes('**'))) {
    return content
  }

  const lines = content.split('\n')
  let fenceOpen = false
  let fenceMarker = '```'
  let fenceStartLine = -1

  for (let i = 0; i < lines.length; i += 1) {
    const fenceMatch = lines[i]!.match(markdownFencePrefix)
    if (fenceMatch) {
      const marker = fenceMatch[1]!
      if (!fenceOpen) {
        fenceOpen = true
        fenceMarker = marker
        fenceStartLine = i
      } else if (marker[0] === fenceMarker[0] && marker.length >= fenceMarker.length) {
        fenceOpen = false
        fenceStartLine = -1
      }
    }
  }

  if (fenceOpen) {
    // An unterminated fenced block. If real prose already follows the fenced
    // content (a blank line, then a non-fence non-empty line), the author has
    // moved on past the code: closing the fence at the very end would swallow
    // that prose into one giant code block (the screenshot regression). So look
    // for the first "blank line + content" boundary after the fence and close
    // it there, leaving the trailing prose to render as normal paragraphs.
    // While text is still streaming the tail code, no such boundary exists yet,
    // so we fall back to appending the closing fence at the end.
    for (let i = fenceStartLine + 2; i < lines.length; i += 1) {
      const prevBlank = lines[i - 1]!.trim() === ''
      const current = lines[i]!
      const isContent = current.trim() !== '' && !/^\s*(`{3,})/.test(current)
      if (prevBlank && isContent) {
        const head = lines.slice(0, i - 1)
        const tail = lines.slice(i - 1)
        return [...head, fenceMarker, ...tail].join('\n')
      }
    }
    const needsNewline = content.endsWith('\n') ? '' : '\n'
    return `${content}${needsNewline}${fenceMarker}`
  }

  const normalizedContent = normalizeLooseStrongMarkers(content)
  const normalizedLines = normalizedContent === content ? lines : normalizedContent.split('\n')

  // Outside fences, count inline-code backticks that are not part of a ``` fence
  // marker. An odd count means a single inline span is still open.
  let inlineTicks = 0
  let lineFenceOpen = false
  let lineFenceMarker = '```'
  for (const line of normalizedLines) {
    const fenceMatch = line.match(markdownFencePrefix)
    if (fenceMatch) {
      const marker = fenceMatch[1]!
      if (!lineFenceOpen) {
        lineFenceOpen = true
        lineFenceMarker = marker
      } else if (marker[0] === lineFenceMarker[0] && marker.length >= lineFenceMarker.length) {
        lineFenceOpen = false
      }
      continue
    }
    if (lineFenceOpen) {
      continue
    }
    inlineTicks += (line.match(/`/g) ?? []).length
  }

  if (inlineTicks % 2 === 1) {
    return `${normalizedContent}\``
  }

  return closeDanglingStrongSpan(normalizedContent)
}

// Single source of truth moved to message-file-reference.ts so the click router
// and the href classifier cannot drift apart; the old export name stays for callers.
export { isLocalMessageLinkHref }

type LinkClickEvent = {
  preventDefault: () => void
  altKey?: boolean
}

type SafeInlineNode =
  | string
  | {
      kind: 'strong' | 'em' | 'code'
      children: SafeInlineNode[]
    }
  | {
      kind: 'br'
    }

type SafeHtmlTableCell = {
  kind: 'td' | 'th'
  style?: CSSProperties
  children: SafeInlineNode[]
}

type SafeHtmlTable = SafeHtmlTableCell[][]

type MarkdownRenderChunk =
  | {
      kind: 'markdown'
      content: string
    }
  | {
      kind: 'table'
      table: SafeHtmlTable
    }

const HTML_ENTITY_MAP: Record<string, string> = {
  amp: '&',
  apos: "'",
  gt: '>',
  lt: '<',
  nbsp: '\u00A0',
  quot: '"',
}

const MAX_SAFE_HTML_TABLE_ROWS = 80
const MAX_SAFE_HTML_TABLE_CELLS = 12
const MAX_SAFE_INLINE_DEPTH = 32

// 症状：回复里出现 `&#x110000;` 这类越界数字实体时整个渲染进程白屏，消息已落盘重载照样崩。
// 根因（2026-11-20 审查）：String.fromCodePoint 对 >0x10FFFF 抛 RangeError，渲染期同步调用且只有顶层错误边界。
// 决策：越界原样保留实体文本；只判 Number.isFinite 不够，别改回去。
const decodeNumericEntity = (entity: string, codePoint: number) =>
  Number.isInteger(codePoint) && codePoint >= 0 && codePoint <= 0x10ffff
    ? String.fromCodePoint(codePoint)
    : entity

const decodeHtmlEntities = (value: string) =>
  value.replace(/&(#x[\da-f]+|#\d+|[a-z][\da-z]+);/gi, (entity, body: string) => {
    const normalizedBody = body.toLowerCase()

    if (normalizedBody.startsWith('#x')) {
      return decodeNumericEntity(entity, Number.parseInt(normalizedBody.slice(2), 16))
    }

    if (normalizedBody.startsWith('#')) {
      return decodeNumericEntity(entity, Number.parseInt(normalizedBody.slice(1), 10))
    }

    return HTML_ENTITY_MAP[normalizedBody] ?? entity
  })

const extractHtmlAttribute = (attributes: string, name: string) => {
  const escapedName = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const pattern = `(?:^|\\s)${escapedName}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'<>` + '`' + '=]+))'
  const match = attributes.match(new RegExp(pattern, 'i'))

  return match ? decodeHtmlEntities(match[1] ?? match[2] ?? match[3] ?? '') : null
}

const readSafeCssColor = (rawValue: string | null) => {
  const value = rawValue?.trim() ?? ''

  if (/^#[\da-f]{3,4}$/i.test(value) || /^#[\da-f]{6}(?:[\da-f]{2})?$/i.test(value)) {
    return value
  }

  const rgbMatch = value.match(/^rgba?\(([^)]+)\)$/i)
  if (rgbMatch) {
    const parts = rgbMatch[1]?.split(',').map((part) => part.trim()) ?? []
    const expectedLength = value.toLowerCase().startsWith('rgba') ? 4 : 3
    const rgbParts = parts.slice(0, 3).map((part) => Number.parseInt(part, 10))
    const alphaPart = parts[3]

    if (
      parts.length === expectedLength &&
      rgbParts.every((part) => Number.isInteger(part) && part >= 0 && part <= 255) &&
      (alphaPart === undefined || /^(?:0(?:\.\d+)?|1(?:\.0+)?)$/.test(alphaPart))
    ) {
      return value
    }
  }

  return null
}

const readSafeCssLength = (rawValue: string | null) => {
  const value = rawValue?.trim() ?? ''

  if (
    /^(?:0|[1-9]\d{0,3})(?:\.\d{1,2})?px$/i.test(value) ||
    /^(?:0|[1-9]\d{0,2})(?:\.\d{1,2})?(?:rem|em)$/i.test(value) ||
    /^(?:100|[1-9]?\d)(?:\.\d{1,2})?%$/.test(value)
  ) {
    return value
  }

  if (/^(?:0|[1-9]\d{0,3})$/.test(value)) {
    return `${value}px`
  }

  return null
}

const parseSafeTableCellStyle = (attributes: string): CSSProperties | undefined => {
  const styleAttribute = extractHtmlAttribute(attributes, 'style')
  const nextStyle: CSSProperties = {}

  if (styleAttribute) {
    for (const declaration of styleAttribute.split(';')) {
      const separatorIndex = declaration.indexOf(':')
      if (separatorIndex < 0) {
        continue
      }

      const property = declaration.slice(0, separatorIndex).trim().toLowerCase()
      const value = declaration.slice(separatorIndex + 1).trim()

      if (property === 'background' || property === 'background-color') {
        const color = readSafeCssColor(value)
        if (color) {
          nextStyle.backgroundColor = color
        }
      } else if (property === 'color') {
        const color = readSafeCssColor(value)
        if (color) {
          nextStyle.color = color
        }
      } else if (property === 'width') {
        const width = readSafeCssLength(value)
        if (width) {
          nextStyle.width = width
        }
      } else if (property === 'height') {
        const height = readSafeCssLength(value)
        if (height) {
          nextStyle.height = height
        }
      }
    }
  }

  const backgroundAttribute = readSafeCssColor(extractHtmlAttribute(attributes, 'bgcolor'))
  const widthAttribute = readSafeCssLength(extractHtmlAttribute(attributes, 'width'))
  const heightAttribute = readSafeCssLength(extractHtmlAttribute(attributes, 'height'))

  if (backgroundAttribute) {
    nextStyle.backgroundColor = nextStyle.backgroundColor ?? backgroundAttribute
  }

  if (widthAttribute) {
    nextStyle.width = nextStyle.width ?? widthAttribute
  }

  if (heightAttribute) {
    nextStyle.height = nextStyle.height ?? heightAttribute
  }

  return Object.keys(nextStyle).length > 0 ? nextStyle : undefined
}

const pushSafeInlineText = (target: SafeInlineNode[], text: string) => {
  if (!text) {
    return
  }

  target.push(decodeHtmlEntities(text))
}

// 2026-12-18：未闭合的表格、行、单元格和脚本会从每个起点重扫到末尾。
// 同类起点共享下一个闭合标记；找不到时整段保留给原有的纯文本处理。
const removeClosedBlocks = (html: string, pattern: RegExp) =>
  html.replace(pattern, (raw, close: string) => close ? '' : raw)

const parseSafeInlineHtml = (html: string): SafeInlineNode[] => {
  const withoutScripts = removeClosedBlocks(html, /<script\b[\s\S]*?(<\/script>|$)/gi)
  const cleanedHtml = removeClosedBlocks(withoutScripts, /<style\b[\s\S]*?(<\/style>|$)/gi)
  const root: SafeInlineNode[] = []
  const stack: Array<{ kind: 'root' | 'strong' | 'em' | 'code'; children: SafeInlineNode[] }> = [
    { kind: 'root', children: root },
  ]
  const tagPattern = /<[^>]+(>|$)/g
  let flattenedDepth = 0
  let cursor = 0
  let match: RegExpExecArray | null

  while ((match = tagPattern.exec(cleanedHtml)) !== null && match[1]) {
    pushSafeInlineText(stack.at(-1)!.children, cleanedHtml.slice(cursor, match.index))

    const tag = match[0]
    const tagName = tag.match(/^<\/?\s*([a-z][\da-z-]*)/i)?.[1]?.toLowerCase()
    const isClosingTag = /^<\//.test(tag)
    const isAllowedTag = tagName && ['b', 'strong', 'i', 'em', 'code', 'br'].includes(tagName)

    if (isAllowedTag && tagName === 'br' && !isClosingTag) {
      stack.at(-1)!.children.push({ kind: 'br' })
    } else if (isAllowedTag && tagName !== 'br' && (flattenedDepth || (!isClosingTag && stack.length > MAX_SAFE_INLINE_DEPTH))) {
      // 每深一层都会递归一次 React 渲染。超深时只展平样式，正文和换行仍进当前节点。
      flattenedDepth += isClosingTag ? -1 : 1
    } else if (isAllowedTag && !isClosingTag) {
      const kind = tagName === 'b' || tagName === 'strong'
        ? 'strong'
        : tagName === 'i' || tagName === 'em'
          ? 'em'
          : 'code'
      const node: Extract<SafeInlineNode, { children: SafeInlineNode[] }> = { kind, children: [] }
      stack.at(-1)!.children.push(node)
      stack.push(node)
    } else if (isAllowedTag && isClosingTag) {
      const kind = tagName === 'b' || tagName === 'strong'
        ? 'strong'
        : tagName === 'i' || tagName === 'em'
          ? 'em'
          : tagName === 'code'
            ? 'code'
            : null
      const matchingIndex = kind
        ? stack.findLastIndex((entry) => entry.kind === kind)
        : -1

      if (matchingIndex > 0) {
        stack.length = matchingIndex
      }
    }

    cursor = tagPattern.lastIndex
  }

  pushSafeInlineText(stack.at(-1)!.children, cleanedHtml.slice(cursor))

  return root
}

const parseSafeHtmlTable = (html: string): SafeHtmlTable | null => {
  if (!/^<table\b/i.test(html.trim())) {
    return null
  }

  const rows: SafeHtmlTable = []
  const rowPattern = /<tr\b[^>]*>([\s\S]*?)(<\/tr>|$)/gi
  let rowMatch: RegExpExecArray | null

  while (rows.length < MAX_SAFE_HTML_TABLE_ROWS && (rowMatch = rowPattern.exec(html)) !== null && rowMatch[2]) {
    const rowHtml = rowMatch[1] ?? ''
    const cells: SafeHtmlTableCell[] = []
    // 属性值里允许有小于号。缺少 > 时直接读到行末，不从内层的 <td 重新扫描。
    const cellPattern = /<(td|th)\b([^>]*)(?:>|$)/gi
    const closers = { td: /<\/td>/gi, th: /<\/th>/gi }
    let unfinished: SafeHtmlTableCell['kind'] | undefined
    let cellMatch: RegExpExecArray | null

    while (cells.length < MAX_SAFE_HTML_TABLE_CELLS && (cellMatch = cellPattern.exec(rowHtml)) !== null) {
      const kind = cellMatch[1]?.toLowerCase() === 'th' ? 'th' : 'td'
      if (kind === unfinished) continue
      const close = closers[kind]
      close.lastIndex = cellPattern.lastIndex
      const end = close.exec(rowHtml)
      if (!end) {
        if (unfinished) break
        unfinished = kind
        continue
      }
      const attributes = cellMatch[2] ?? ''
      const children = parseSafeInlineHtml(rowHtml.slice(cellPattern.lastIndex, end.index))
      cellPattern.lastIndex = close.lastIndex

      cells.push({
        kind,
        style: parseSafeTableCellStyle(attributes),
        children: children.length > 0 ? children : ['\u00A0'],
      })
    }

    if (cells.length > 0) {
      rows.push(cells)
    }
  }

  return rows.length > 0 ? rows : null
}

const splitMarkdownAndSafeHtmlTables = (content: string): MarkdownRenderChunk[] => {
  const chunks: MarkdownRenderChunk[] = []
  const tablePattern = /<table\b/gi
  const close = /<\/table>/gi
  let ranges: ReturnType<typeof findMarkdownCodeRanges> | undefined
  let rangeIndex = 0
  let cursor = 0
  let match: RegExpExecArray | null

  while ((match = tablePattern.exec(content)) !== null) {
    // 先排除代码示例再找结束位置，否则示例里的半截 <table> 会吃掉下一张真表。
    ranges ??= findMarkdownCodeRanges(content, true)
    while (ranges[rangeIndex] && ranges[rangeIndex]![1] <= match.index) rangeIndex++
    const range = ranges[rangeIndex]
    if (range && range[0] <= match.index) {
      tablePattern.lastIndex = range[1]
      continue
    }
    close.lastIndex = tablePattern.lastIndex
    if (!close.test(content)) break
    tablePattern.lastIndex = close.lastIndex
    const table = parseSafeHtmlTable(content.slice(match.index, close.lastIndex))

    if (!table) {
      continue
    }

    if (match.index > cursor) {
      chunks.push({ kind: 'markdown', content: content.slice(cursor, match.index) })
    }

    chunks.push({ kind: 'table', table })
    cursor = tablePattern.lastIndex
  }

  if (cursor < content.length) {
    chunks.push({ kind: 'markdown', content: content.slice(cursor) })
  }

  return chunks.length > 0 ? chunks : [{ kind: 'markdown', content }]
}

const renderSafeInlineNodes = (nodes: SafeInlineNode[], keyPrefix: string): ReactNode[] =>
  nodes.map((node, index) => {
    const key = `${keyPrefix}-${index}`

    if (typeof node === 'string') {
      return node
    }

    if (node.kind === 'br') {
      return <br key={key} />
    }

    if (node.kind === 'strong') {
      return <strong key={key}>{renderSafeInlineNodes(node.children, key)}</strong>
    }

    if (node.kind === 'em') {
      return <em key={key}>{renderSafeInlineNodes(node.children, key)}</em>
    }

    return <code key={key}>{renderSafeInlineNodes(node.children, key)}</code>
  })

const renderSafeHtmlTable = (table: SafeHtmlTable, keyPrefix: string) => (
  <table key={keyPrefix}>
    <tbody>
      {table.map((row, rowIndex) => (
        <tr key={`${keyPrefix}-row-${rowIndex}`}>
          {row.map((cell, cellIndex) => {
            const key = `${keyPrefix}-cell-${rowIndex}-${cellIndex}`
            const children = renderSafeInlineNodes(cell.children, key)

            return cell.kind === 'th' ? (
              <th key={key} style={cell.style}>{children}</th>
            ) : (
              <td key={key} style={cell.style}>{children}</td>
            )
          })}
        </tr>
      ))}
    </tbody>
  </table>
)

export const handleMessageLinkClick = async (
  event: LinkClickEvent,
  href: string | undefined,
  workspacePath?: string,
  openFile?: MessageFileOpenHandler,
  previewImage?: (openPath: string) => void,
) => {
  const action = resolveMessageLinkAction({
    href,
    workspacePath,
    canOpenInEditor: Boolean(openFile),
    canPreviewImage: Boolean(previewImage),
    altKey: event.altKey === true,
  })

  if (action.kind === 'preview-image') {
    event.preventDefault()
    previewImage?.(action.openPath)
    return true
  }

  // 文本文件引用：只吞掉默认跳转，不开编辑器 tab；打开走右键菜单。
  if (action.kind === 'file-reference') {
    event.preventDefault()
    return true
  }

  if (action.kind === 'open-html') {
    event.preventDefault()
    await openMessageLocalLink(action.href, workspacePath, true)
    return true
  }

  if (action.kind === 'reveal') {
    event.preventDefault()
    await openMessageLocalLink(action.href, workspacePath)
    return true
  }

  if (
    action.kind === 'external'
    && typeof window !== 'undefined'
    && typeof window.electronAPI?.openExternalLink === 'function'
  ) {
    event.preventDefault()
    await openExternalLink(action.href)
    return true
  }

  return false
}

// react-markdown's default transform strips every non-http(s) URL to an empty
// string, which turns local-path / data / app-protocol images into broken
// icons. Keep the values our own components know how to handle, and fall back
// to the default sanitizer for everything else (javascript: etc. stays dead).
const messageMarkdownUrlTransform = (value: string, key?: string) => {
  const trimmed = value.trim()

  if (
    isLocalMessageLinkHref(trimmed)
    || /^(file:|data:image\/|chill-vibe-[a-z-]+:)/i.test(trimmed)
    || (/^sandbox:/i.test(trimmed) && chatMediaSource(trimmed))
    || (key === 'src' && /^sandbox:/i.test(trimmed))
  ) {
    return value
  }

  return defaultUrlTransform(value)
}

// react-markdown 9+ stopped passing `inline` to the code component, and a fenced
// block is only distinguishable by its <pre> ancestor. Fenced code must never
// become clickable — a code listing is full of path-shaped tokens and every one
// of them would turn into a misfire target while the user is reading or copying.
const InsideCodeBlockContext = createContext(false)

// Overlay scrollbars and headless Chromium take no space. Measure the same
// scrollbar once per document instead of assuming its CSS height is occupied.
const measureCodeScrollbar = (block: HTMLPreElement) => {
  const doc = block.ownerDocument
  const style = doc.documentElement.style
  if (style.getPropertyValue('--code-scrollbar-space')) return
  const probe = doc.createElement('div')
  probe.className = 'code-scrollbar-probe'
  doc.body.append(probe)
  const space = probe.offsetHeight - probe.clientHeight
  probe.remove()
  style.setProperty('--code-scrollbar-space', space + 'px')
}

// Watch both widths: a pane can resize without new text, and a streamed
// line can grow without resizing its pane. Share one observer across history.
let codeWidthObserver: ResizeObserver | undefined
const observeCodeOverflow = (block: HTMLPreElement | null) => {
  const code = block?.firstElementChild
  if (!block || !code || typeof ResizeObserver === 'undefined') return
  measureCodeScrollbar(block)
  codeWidthObserver ??= new ResizeObserver(entries => {
    const blocks = new Set(entries.map(({ target }) => target.closest('pre')))
    const changes = new Map<HTMLPreElement, boolean>()
    for (const pre of blocks) {
      if (!pre || !pre.clientWidth) continue
      const wide = pre.scrollWidth > pre.clientWidth
      if (wide !== pre.hasAttribute('tabindex')) changes.set(pre, wide)
    }
    // Applying the scrollbar gutter before finishing the reads forces layout per block.
    for (const [pre, wide] of changes) {
      if (wide) pre.tabIndex = 0
      else pre.removeAttribute('tabindex')
    }
  })
  const observer = codeWidthObserver
  observer.observe(block)
  observer.observe(code)
  return () => {
    observer.unobserve(block)
    observer.unobserve(code)
  }
}

// react-markdown hands every custom component the hast `node`, and spreading it
// onto the DOM element leaks `node="[object Object]"` into the markup. Strip it
// in each override instead of forwarding blindly.
type WithMarkdownNode<T> = T & { node?: unknown }

const omitMarkdownNode = <T extends object>(props: WithMarkdownNode<T>): T => {
  const rest = { ...props }
  delete rest.node
  return rest
}

const withFileReferenceClass = (className: string | undefined, marker: string) =>
  className ? `${className} ${marker}` : marker

// 把一个「图片文件引用」元素（Markdown 链接 / 行内代码 / 工具卡文件行）交给灯箱：
// 同一条消息里的其它图片引用一并收进来，支持 ←/→ 切换。
const openImageReferenceInLightboxFor = (
  element: Element,
  openPath: string,
  previewImage: MessageImagePreviewHandler,
  workspacePath: string | undefined,
  snapshotKey: string | null,
) => {
  const collected = collectSiblingLightboxImageReferences(element, workspacePath, snapshotKey)
  if (collected.images.length > 0) {
    previewImage(collected.images, collected.index)
    return
  }
  const fallbackSrc = resolveMarkdownImageSrc(openPath, workspacePath, snapshotKey ?? undefined)
  if (fallbackSrc) {
    previewImage([{ src: fallbackSrc, alt: element.textContent?.trim() || openPath }], 0)
  }
}

// 症状：工具卡「Read xxx.png」、改动汇总、编辑列表里的 PNG 点了仍新开看图 tab，只有 Markdown
// 链接走灯箱。这些行拿到的是已解析路径，用这个 hook 统一分流；没有灯箱宿主（previewImage 缺失）
// 时退回 onOpenFile，行为与旧版一致。
export const useFileReferenceOpener = (
  workspacePath: string | undefined,
  onOpenFile: ((openPath: string, options?: { line?: number }) => void) | undefined,
) => {
  const fileOpener = useContext(MessageFileOpenContext)
  const snapshotKey = useContext(MessageImageSnapshotContext)
  const previewImage = fileOpener?.previewImage

  return (
    openPath: string,
    options: { line?: number } | undefined,
    element: Element,
  ) => {
    if (
      previewImage
      && resolveFileReferenceClickAction({ openPath, canPreviewImage: true }) === 'preview-image'
    ) {
      openImageReferenceInLightboxFor(element, openPath, previewImage, workspacePath, snapshotKey)
      return
    }
    onOpenFile?.(openPath, options)
  }
}

const InsideLinkContext = createContext(false)

const isStandalonePath = (value: string) =>
  !/[\r\n]/.test(value) && (!/\s/.test(value) || /^(?:[a-z]:[\\/]|\.{0,2}\/|file:\/\/)/i.test(value))

const renderChatMedia = (raw?: string, workspace?: string, label?: string) => {
  const media = chatMediaSource(raw, workspace)
  if (!media) return null
  const Player = media.kind
  return (
    <Player
      className="message-media"
      aria-label={label || raw}
      src={media.src}
      controls
      playsInline
      preload="none"
      onPlay={({ currentTarget }) => {
        for (const other of document.querySelectorAll<HTMLMediaElement>('.message-media')) {
          if (other !== currentTarget && !other.paused) other.pause()
        }
      }}
    />
  )
}

const createMarkdownComponents = (workspacePath?: string) => {
  const MarkdownImage = (props: WithMarkdownNode<ComponentProps<'img'>>) => {
    const snapshotKey = useContext(MessageImageSnapshotContext)
    const { src, ...rest } = omitMarkdownNode(props)
    const player = renderChatMedia(typeof src === 'string' ? src : undefined, workspacePath, rest.alt)
    const insideLink = useContext(InsideLinkContext)
    if (player) return insideLink ? <>{rest.alt || src}</> : player
    const resolvedSrc = resolveMarkdownImageSrc(
      typeof src === 'string' ? src : undefined,
      workspacePath,
      snapshotKey ?? undefined,
    )

    if (!resolvedSrc) {
      return null
    }

    // 带快照键的图必须在消息挂载时就请求，否则懒加载会把"展示那一刻"推迟到滚动进视口。
    return <MarkdownZoomableImage {...rest} src={resolvedSrc} loading={snapshotKey ? undefined : 'lazy'} />
  }

  const openImageReferenceInLightbox = (
    element: Element,
    openPath: string,
    previewImage: MessageImagePreviewHandler,
    snapshotKey: string | null,
  ) => openImageReferenceInLightboxFor(element, openPath, previewImage, workspacePath, snapshotKey)

  const MarkdownAnchor = (props: WithMarkdownNode<ComponentProps<'a'>>) => {
    const fileOpener = useContext(MessageFileOpenContext)
    const snapshotKey = useContext(MessageImageSnapshotContext)
    const { href, ...rest } = omitMarkdownNode(props)
    const isLocalLink = isLocalMessageLinkHref(href)
    const editorAction = resolveMessageLinkAction({
      href,
      workspacePath,
      canOpenInEditor: Boolean(fileOpener),
      canPreviewImage: Boolean(fileOpener?.previewImage),
    })
    const openableTarget =
      editorAction.kind === 'file-reference' || editorAction.kind === 'preview-image' || editorAction.kind === 'open-html'
        ? editorAction
        : null
    const openableLine = editorAction.kind === 'file-reference' ? editorAction.line : undefined
    // A local link that has no editor route (directory, extension-less file, no
    // file-open host) still gets tagged so the transcript's right-click menu can
    // find it — otherwise "show file location" is unreachable for exactly the
    // links whose only useful action is showing the file location.
    const htmlAction = editorAction.kind === 'open-html' ? editorAction : null
    const revealTarget = !openableTarget?.openPath && isLocalLink ? htmlAction?.fileHref ?? href?.trim() : undefined

    // 文本文件引用去掉 href：左键、Ctrl+中键、拖拽都不会把窗口导航到本地路径，
    // 鼠标也不会显示成可点的链接。要打开就在右键菜单里点「打开文件」。
    const textFileReference = openableTarget?.kind === 'file-reference'
    const activate = (event: ReactMouseEvent<HTMLAnchorElement>) => {
      const anchorEl = event.currentTarget
      const previewImage = fileOpener?.previewImage
      void handleMessageLinkClick(
        event,
        href,
        workspacePath,
        fileOpener?.open,
        previewImage
          ? (openPath) => openImageReferenceInLightbox(anchorEl, openPath, previewImage, snapshotKey)
          : undefined,
      ).catch((error) => {
        if (htmlAction) {
          window.alert(describeFileActionError(error, fileOpener?.language ?? 'en'))
        }
      })
    }

    const link = (
      <a
        {...rest}
        href={textFileReference ? undefined : href}
        className={
          openableTarget?.kind === 'preview-image'
            ? withFileReferenceClass(rest.className, 'message-file-reference-link')
            : textFileReference
              ? withFileReferenceClass(rest.className, 'message-file-reference-text')
              : rest.className
        }
        data-open-file-path={openableTarget?.openPath ?? revealTarget}
        data-open-file-line={openableLine}
        data-open-file-reveal-only={revealTarget ? 'true' : undefined}
        target={isLocalLink ? undefined : '_blank'}
        rel={isLocalLink ? undefined : 'noreferrer'}
        draggable={htmlAction ? false : rest.draggable}
        onClick={activate}
        onAuxClick={htmlAction ? (event) => {
          if (event.button === 1) activate(event)
        } : rest.onAuxClick}
      />
    )
    const player = renderChatMedia(href, workspacePath, typeof rest.children === 'string' ? rest.children : undefined)
    return <InsideLinkContext.Provider value={true}>{link}{player}</InsideLinkContext.Provider>
  }

  const MarkdownPre = (props: WithMarkdownNode<ComponentProps<'pre'>>) => (
    <InsideCodeBlockContext.Provider value={true}>
      <pre {...omitMarkdownNode(props)} ref={observeCodeOverflow} />
    </InsideCodeBlockContext.Provider>
  )

  const MarkdownCode = (props: WithMarkdownNode<ComponentProps<'code'>>) => {
    const insideCodeBlock = useContext(InsideCodeBlockContext)
    const fileOpener = useContext(MessageFileOpenContext)
    const snapshotKey = useContext(MessageImageSnapshotContext)
    const { children, ...rest } = omitMarkdownNode(props)
    const rawText = typeof children === 'string' ? children : null
    const insideLink = useContext(InsideLinkContext)
    if (insideLink) return <code {...rest}>{children}</code>
    if (!insideCodeBlock && rawText && isStandalonePath(rawText)) {
      const player = renderChatMedia(rawText, workspacePath)
      if (player) return <><code {...rest}>{children}</code>{player}</>
    }
    const target = insideCodeBlock || !fileOpener || !rawText
      ? null
      : resolveMessageFileTarget(workspacePath, rawText)

    if (!target || !fileOpener) {
      return <code {...rest}>{children}</code>
    }

    // 文本文件引用：渲染成普通行内代码，左键不再是打开 tab 的按钮（ADE 口径，
    // 2026-12-08）。data-open-file-path 留着，右键菜单照常能打开。
    if (!isMessageImageReferencePath(target.openPath)) {
      return (
        <code
          {...rest}
          data-open-file-path={target.openPath}
          data-open-file-line={target.line}
        >
          {children}
        </code>
      )
    }

    const labels = getStructuredLabels(fileOpener.language)

    return (
      <code {...rest} className={withFileReferenceClass(rest.className, 'message-file-reference')}>
        <button
          type="button"
          data-open-file-path={target.openPath}
          data-open-file-line={target.line}
          aria-label={labels.openFile(target.openPath)}
          onClick={(event) => {
            if (event.altKey) {
              void openMessageLocalLink(target.openPath, workspacePath).catch(() => undefined)
              return
            }

            if (fileOpener.previewImage) {
              openImageReferenceInLightbox(
                event.currentTarget,
                target.openPath,
                fileOpener.previewImage,
                snapshotKey,
              )
              return
            }

            fileOpener.open(target.openPath, { line: target.line })
          }}
        >
          {children}
        </button>
      </code>
    )
  }

  return {
    p: (props: WithMarkdownNode<ComponentProps<'p'>>) => {
      const { children, ...rest } = omitMarkdownNode(props)
      const player = typeof children === 'string' && isStandalonePath(children)
        ? renderChatMedia(children, workspacePath)
        : null
      return <p {...rest}>{children}{player}</p>
    },
    img: MarkdownImage,
    a: MarkdownAnchor,
    pre: MarkdownPre,
    code: MarkdownCode,
  }
}

const getMarkdownComponents = (workspacePath?: string) => {
  const cacheKey = workspacePath ?? ''
  const cached = markdownComponentsCache.get(cacheKey)
  if (cached) {
    return cached
  }

  const components = createMarkdownComponents(workspacePath)
  markdownComponentsCache.set(cacheKey, components)
  return components
}

const renderMarkdownBlock = (content: string, workspacePath: string | undefined, key?: string) => (
  <ReactMarkdown
    key={key}
    remarkPlugins={hasLongMarkdownLabel(content) ? LONG_MARKDOWN_PLUGINS : REMARK_PLUGINS}
    components={getMarkdownComponents(workspacePath)}
    urlTransform={messageMarkdownUrlTransform}
  >
    {normalizeWindowsLinkPaths(
      normalizeBareUrlBoundaries(
        closeUnclosedMarkdownSpans(normalizeInlineCodeAcrossBlankLines(content)),
      ),
    )}
  </ReactMarkdown>
)

// 极深列表、引用会在 Markdown 转 HTML 时栈溢出。连续未闭合的 ]( 还会让路径规范化
// 和 Markdown 解析器各自反复重扫。只将异常行原样展示，不改变代码示例和上下段的排版。
const needsLiteralMarkdownLine = (line: string) => {
  if (line.length < 64) return false
  if (/^(?:[ \t]*(?:>|(?:[-*+]|\d{1,9}[.)])(?=[ \t]))){64}/.test(line)) return true
  if (/(?:\*{128}|_{128})/.test(line) && !/^\s*(?:\*+|_+)\s*$/.test(line)) return true
  if (!line.includes('](')) return false
  let depth = 0
  for (const token of line.matchAll(/\]\(|\)/g)) {
    if (token[0] === ')') depth = Math.max(0, depth - 1)
    else if (++depth > 64) return true
  }
  return false
}

const renderPlainMarkdown = (content: string, workspacePath: string | undefined, key?: string) => {
  if (content.length < 64) return renderMarkdownBlock(content, workspacePath, key)
  let ranges: ReturnType<typeof findMarkdownCodeRanges> | undefined
  let rangeIndex = 0
  const chunks: ReactNode[] = []
  let cursor = 0
  for (const line of content.matchAll(/[^\r\n]+/g)) {
    if (!needsLiteralMarkdownLine(line[0])) continue
    ranges ??= findMarkdownCodeRanges(content, true)
    while (ranges[rangeIndex] && ranges[rangeIndex]![1] <= line.index) rangeIndex++
    if (ranges[rangeIndex] && ranges[rangeIndex]![0] <= line.index) continue
    if (cursor < line.index) chunks.push(renderMarkdownBlock(content.slice(cursor, line.index), workspacePath, key + ':' + cursor))
    chunks.push(<p key={key + ':literal:' + line.index} className="message-streaming-plain">{line[0]}</p>)
    cursor = line.index + line[0].length
  }
  if (!chunks.length) return renderMarkdownBlock(content, workspacePath, key)
  if (cursor < content.length) chunks.push(renderMarkdownBlock(content.slice(cursor), workspacePath, key + ':' + cursor))
  return chunks
}

// Single source of truth lives in chat-card-parsing.ts (shared with the
// message sanitize chain); keep the old export name for existing callers.
export const stripLeakedClaudeToolXmlFromMarkdown = stripLeakedClaudeToolXml

export const renderMessageMarkdown = (message: ChatMessage, workspacePath?: string, language?: AppLanguage) =>
  renderMarkdown(message.content, workspacePath, language, canInterpretAssistantMarkers(message))

export const renderMarkdown = (content: string, workspacePath?: string, language?: AppLanguage, interpretMarkers = true) => {
  // <chill-vibe-pending> 是给 Chill Vibe 看的「未完成」标记，状态条已经展示了，正文里藏起来。
  // 超长单行最先截：后面每一步（含这几条正则）都不该再碰几十万字符的行。
  const cleaned = stripLeakedClaudeToolXmlFromMarkdown(clampOversizedMarkdownLines(content, language))
  const safeContent = interpretMarkers ? stripConfidentCloseMarkers(stripAgentPendingMarkers(splitReplySuggestion(cleaned).visible)) : cleaned
  const chunks = splitMarkdownAndSafeHtmlTables(safeContent)

  if (chunks.length === 1 && chunks[0]?.kind === 'markdown') {
    return renderPlainMarkdown(chunks[0].content, workspacePath)
  }

  return (
    <>
      {chunks.map((chunk, index) => {
        const key = `markdown-chunk-${index}`

        if (chunk.kind === 'markdown') {
          return chunk.content ? renderPlainMarkdown(chunk.content, workspacePath, key) : null
        }

        return renderSafeHtmlTable(chunk.table, key)
      })}
    </>
  )
}

const collapsePreviewWhitespace = (text: string) =>
  text
    .replace(/\r?\n+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()

export const summarizeReasoningPreview = (text: string) => {
  const prose = text
    .replace(/```([\s\S]*?)```/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
  const normalized = collapsePreviewWhitespace(
    previewLinkLabels(prose, 'reasoning')
      .replace(/^#{1,6}\s+/gm, '')
      .replace(/^[^\S\r\n\u2028\u2029]*>\s?/gm, '')
      .replace(/^[^\S\r\n\u2028\u2029]*[-*+]\s+/gm, '')
      .replace(/\*\*([^*]+)\*\*/g, '$1')
      .replace(/__([^_]+)__/g, '$1')
      .replace(/\*([^*]+)\*/g, '$1')
      .replace(/_([^_]+)_/g, '$1')
      .replace(/~~([^~]+)~~/g, '$1'),
  )

  return normalized || collapsePreviewWhitespace(text)
}

export const getStructuredLabels = (language: AppLanguage) => {
  if (language === 'en') {
    return {
      shell: 'Shell',
      command: 'Command',
      shellOutput: 'Shell output',
      thinking: 'Thinking',
      details: 'Details',
      ranCommands: (count: number) => `Ran ${count} command${count === 1 ? '' : 's'}`,
      usedTools: (count: number) => `Used ${count} tool${count === 1 ? '' : 's'}`,
      changedFiles: (count: number) => `${count} file${count === 1 ? '' : 's'} changed`,
      olderActivityHidden: (count: number) => `${count} earlier activities hidden`,
      revealOlderActivity: (count: number) => `Show ${count} earlier`,
      running: 'Running',
      completed: 'Completed',
      declined: 'Declined',
      commandRunning: 'Running command',
      viewDetails: 'View details',
      closeDetails: 'Close details',
      toolSummary: (toolName: string) => `${toolName} summary`,
      filePatch: (path: string) => `${path} patch`,
      collapseFiles: 'Collapse file list',
      showMoreFiles: (count: number) => `Show ${count} more file${count === 1 ? '' : 's'}`,
      patchOmittedShort: 'Diff omitted',
      patchOmitted: (reason: NonNullable<StreamEditedFile['patchOmittedReason']>) => ({
        'file-too-large': 'Diff omitted because this file is too large.',
        'baseline-unavailable': 'Diff omitted because the turn-start baseline was not retained.',
        'detail-file-limit': 'Filename kept; the detailed diff file limit was reached.',
        'patch-budget': 'Filename kept; the diff content budget was reached.',
      })[reason],
      openFile: (path: string) => `Open ${path}`,
      openDetails: (section: string) => `Open full ${section}`,
      exitCode: (code: number) => `Exit code ${code}`,
      changesSummary: 'Changes summary',
      tasks: 'Tasks',
      agents: 'Background agents',
      subAgentsRunning: 'Sub-agents running',
      noSubAgentsRunning: 'No sub-agents running.',
      subAgentsBatchReturned: (returned: number, total: number) => `${returned}/${total} back`,
      subAgentsBatchDetached: 'This batch moved to the background; results come back together when all finish.',
      collapseSubAgents: 'Collapse sub-agents list',
      expandSubAgents: 'Expand sub-agents list',
      noRecentAgentActivity: 'No recent activity yet.',
      agentsCount: (count: number) => `${count} background agent${count === 1 ? '' : 's'}`,
      mentionAgentsHint: 'use @ to mention agents',
      openAgent: 'Open',
      openAgentUnavailable: 'Agent thread opening is not wired yet',
      agentTool: {
        spawnAgent: 'Spawned',
        sendInput: 'Sent input',
        resumeAgent: 'Resumed',
        wait: 'Waiting',
        followupTask: 'Followed up',
        sendMessage: 'Sent message',
        interruptAgent: 'Interrupted',
        listAgents: 'Listed agents',
        closeAgent: 'Closed',
      },
      agentCallStatus: {
        inProgress: 'In progress',
        completed: 'Completed',
        failed: 'Failed',
      },
      agentStatus: {
        pendingInit: 'Pending',
        running: 'Running',
        reconnecting: 'Reconnecting',
        interrupted: 'Interrupted',
        completed: 'Completed',
        errored: 'Error',
        shutdown: 'Closed',
        notFound: 'Not found',
      },
      tasksCompleted: (completed: number, total: number) => `${completed} of ${total} completed`,
      noTasks: 'No active tasks',
      tasksAllDone: 'All tasks done',
      collapseTasks: 'Collapse task list',
      expandTasks: 'Expand task list',
      taskPending: 'Pending',
      taskInProgress: 'In progress',
      taskCompleted: 'Completed',
      priorityHigh: 'High priority',
      priorityMedium: 'Medium priority',
      priorityLow: 'Low priority',
      totalChanges: (files: number, added: number, removed: number, omitted = 0) =>
        omitted > 0
          ? `${files} file${files === 1 ? '' : 's'} changed · ${omitted} without diff details`
          : `${files} file${files === 1 ? '' : 's'} changed, ${added} insertion${added === 1 ? '' : 's'}(+), ${removed} deletion${removed === 1 ? '' : 's'}(-)`,
    }
  }

  return {
    shell: '\u7EC8\u7AEF',
    command: '\u547D\u4EE4',
    shellOutput: '\u7EC8\u7AEF\u8F93\u51FA',
    thinking: '\u601D\u8003\u4E2D',
    details: '\u8BE6\u60C5',
    ranCommands: (count: number) => `\u6267\u884C\u4E86 ${count} \u6761\u547D\u4EE4`,
    usedTools: (count: number) => `\u4F7F\u7528\u4E86 ${count} \u4E2A\u5DE5\u5177`,
    changedFiles: (count: number) => `\u5DF2\u53D8\u66F4 ${count} \u4E2A\u6587\u4EF6`,
    olderActivityHidden: (count: number) => `\u5DF2\u6536\u8D77\u8F83\u65E9\u7684 ${count} \u6761\u6D3B\u52A8`,
    revealOlderActivity: (count: number) => `\u518D\u663E\u793A ${count} \u6761`,
    running: '\u8FDB\u884C\u4E2D',
    completed: '\u5DF2\u5B8C\u6210',
    declined: '\u5DF2\u62D2\u7EDD',
    commandRunning: '\u547D\u4EE4\u6267\u884C\u4E2D',
    viewDetails: '\u67E5\u770B\u5168\u90E8',
    closeDetails: '\u5173\u95ED\u8BE6\u60C5',
      toolSummary: (toolName: string) => `${toolName} \u6458\u8981`,
      filePatch: (path: string) => `${path} \u8865\u4E01`,
    collapseFiles: '收起文件列表',
    showMoreFiles: (count: number) => `展开其余 ${count} 个文件`,
      patchOmittedShort: '\u5DEE\u5F02\u5DF2\u7701\u7565',
      patchOmitted: (reason: NonNullable<StreamEditedFile['patchOmittedReason']>) => ({
        'file-too-large': '\u6587\u4EF6\u8FC7\u5927\uFF0C\u5DF2\u4FDD\u7559\u6587\u4EF6\u540D\uFF0C\u672A\u751F\u6210\u5DEE\u5F02\u3002',
        'baseline-unavailable': '\u672A\u4FDD\u7559\u4F1A\u8BDD\u5F00\u59CB\u65F6\u7684\u57FA\u7EBF\uFF0C\u65E0\u6CD5\u751F\u6210\u672C\u8F6E\u5DEE\u5F02\u3002',
        'detail-file-limit': '\u5DF2\u4FDD\u7559\u6587\u4EF6\u540D\uFF0C\u4F46\u8BE6\u7EC6\u5DEE\u5F02\u6587\u4EF6\u6570\u5DF2\u8FBE\u4E0A\u9650\u3002',
        'patch-budget': '\u5DF2\u4FDD\u7559\u6587\u4EF6\u540D\uFF0C\u4F46\u5DEE\u5F02\u5185\u5BB9\u9884\u7B97\u5DF2\u7528\u5B8C\u3002',
      })[reason],
      openFile: (path: string) => `\u6253\u5F00 ${path}`,
      openDetails: (section: string) => `\u6253\u5F00${section}\u5168\u91CF\u8BE6\u60C5`,
    exitCode: (code: number) => `\u9000\u51FA\u7801 ${code}`,
    changesSummary: '\u53D8\u66F4\u6C47\u603B',
    tasks: '\u4EFB\u52A1',
    agents: '\u540E\u53F0\u667A\u80FD\u4F53',
    subAgentsRunning: '\u6B63\u5728\u8FD0\u884C\u7684\u5B50\u667A\u80FD\u4F53',
    noSubAgentsRunning: '\u6CA1\u6709\u6B63\u5728\u8FD0\u884C\u7684\u5B50\u667A\u80FD\u4F53\u3002',
    subAgentsBatchReturned: (returned: number, total: number) => `已回来 ${returned}/${total}`,
    subAgentsBatchDetached: '这批已转后台，全部结束后一次交回',
    collapseSubAgents: '\u6536\u8D77\u5B50\u667A\u80FD\u4F53\u5217\u8868',
    expandSubAgents: '\u5C55\u5F00\u5B50\u667A\u80FD\u4F53\u5217\u8868',
    noRecentAgentActivity: '\u6682\u65E0\u8FD1\u671F\u6D3B\u52A8\u3002',
    agentsCount: (count: number) => `${count} \u4E2A\u540E\u53F0\u667A\u80FD\u4F53`,
    mentionAgentsHint: '\u4F7F\u7528 @ \u6807\u8BB0\u667A\u80FD\u4F53',
    openAgent: '\u6253\u5F00',
    openAgentUnavailable: '\u6682\u672A\u63A5\u5165\u667A\u80FD\u4F53\u7EBF\u7A0B\u6253\u5F00',
    agentTool: {
      spawnAgent: '\u5DF2\u521B\u5EFA',
      sendInput: '\u5DF2\u53D1\u9001',
      resumeAgent: '\u5DF2\u6062\u590D',
      wait: '\u7B49\u5F85\u4E2D',
      followupTask: '继续任务',
      sendMessage: '已发消息',
      interruptAgent: '已中断',
      listAgents: '查看子任务',
      closeAgent: '\u5DF2\u5173\u95ED',
    },
    agentCallStatus: {
      inProgress: '\u8FDB\u884C\u4E2D',
      completed: '\u5DF2\u5B8C\u6210',
      failed: '\u5931\u8D25',
    },
    agentStatus: {
      pendingInit: '\u5F85\u542F\u52A8',
      running: '\u8FD0\u884C\u4E2D',
      reconnecting: '\u65AD\u7EBF\u7EED\u4F20',
      interrupted: '\u5DF2\u4E2D\u65AD',
      completed: '\u5DF2\u5B8C\u6210',
      errored: '\u9519\u8BEF',
      shutdown: '\u5DF2\u5173\u95ED',
      notFound: '\u672A\u627E\u5230',
    },
    tasksCompleted: (completed: number, total: number) => `\u5DF2\u5B8C\u6210 ${completed}/${total}`,
    noTasks: '\u6682\u65E0\u4EFB\u52A1',
    tasksAllDone: '\u5168\u90E8\u5B8C\u6210',
    collapseTasks: '\u6536\u8D77\u4EFB\u52A1\u6E05\u5355',
    expandTasks: '\u5C55\u5F00\u4EFB\u52A1\u6E05\u5355',
    taskPending: '\u5F85\u529E',
    taskInProgress: '\u8FDB\u884C\u4E2D',
    taskCompleted: '\u5DF2\u5B8C\u6210',
    priorityHigh: '\u9AD8\u4F18\u5148\u7EA7',
    priorityMedium: '\u4E2D\u4F18\u5148\u7EA7',
    priorityLow: '\u4F4E\u4F18\u5148\u7EA7',
    totalChanges: (files: number, added: number, removed: number, omitted = 0) =>
      omitted > 0
        ? `\u5171\u53D8\u66F4 ${files} \u4E2A\u6587\u4EF6 \u00B7 ${omitted} \u4E2A\u672A\u751F\u6210\u5DEE\u5F02\u8BE6\u60C5`
        : `\u5171\u53D8\u66F4 ${files} \u4E2A\u6587\u4EF6\uFF0C${added} \u884C\u63D2\u5165(+)\uFF0C${removed} \u884C\u5220\u9664(-)`,
  }
}

export type StructuredLabels = ReturnType<typeof getStructuredLabels>

const getStreamingActivityLabel = (kind: string, language: AppLanguage): string | null => {
  if (language === 'en') {
    switch (kind) {
      case 'reasoning': return 'Thinking'
      case 'command': return 'Running command'
      case 'tool': return 'Using tools'
      case 'edits': return 'Editing files'
      case 'todo': return 'Updating tasks'
      case 'agents': return 'Coordinating agents'
      case 'ask-user': return 'Waiting for input'
      default: return null
    }
  }

  switch (kind) {
    case 'reasoning': return '\u601D\u8003\u4E2D'
    case 'command': return '\u6267\u884C\u547D\u4EE4\u4E2D'
    case 'tool': return '\u4F7F\u7528\u5DE5\u5177\u4E2D'
    case 'edits': return '\u7F16\u8F91\u6587\u4EF6\u4E2D'
    case 'todo': return '\u66F4\u65B0\u4EFB\u52A1\u4E2D'
    case 'agents': return '\u534F\u8C03\u667A\u80FD\u4F53\u4E2D'
    case 'ask-user': return '\u7B49\u5F85\u8F93\u5165'
    default: return null
  }
}

export const getStreamingLabel = (messages: ChatMessage[], language: AppLanguage): string => {
  const lastUserIndex = messages.findLastIndex((message) => message.role === 'user')
  const currentTurnMessages = lastUserIndex >= 0 ? messages.slice(lastUserIndex + 1) : messages
  const currentAgentStatus = currentTurnMessages.findLast((message) =>
    message.role === 'assistant'
    && message.meta?.kind === 'agents'
    && parseStructuredAgentsMessage(message)?.view === 'status')
  let hasNewerActivity = false
  let hasNewerAgentSnapshot = false

  // 症状：回复已结束，尾部仍显示“执行命令中”；2026-09-06 现场命令已 completed。
  // 根因：仅倒查 kind 会复活历史活动，见 stream-recovery-feedback。
  // 不在普通回复处直接停查，否则会隐藏仍在运行的并行命令；只让它淘汰无状态旧格式。
  for (let i = currentTurnMessages.length - 1; i >= 0; i--) {
    const message = currentTurnMessages[i]
    if (message.role !== 'assistant') continue
    const kind = message.meta?.kind
    if (!kind) {
      if (message.content.trim()) hasNewerActivity = true
      continue
    }
    const label = getStreamingActivityLabel(kind, language)
    if (!label) continue

    const isLatestActivity = !hasNewerActivity
    hasNewerActivity = true
    const payload = readStructuredData(message)

    if (kind === 'agents') {
      // 实时 status 行会原位更新，不能被位置更晚的历史 toolCall 快照覆盖。
      if (currentAgentStatus && message !== currentAgentStatus) continue
      const agents = parseStructuredAgentsMessage(message)
      if (agents) {
        if (hasNewerAgentSnapshot) continue
        hasNewerAgentSnapshot = true
        if (agents.callStatus === 'inProgress'
          || agents.agents.some((agent) => agent.status === 'running' || agent.status === 'pendingInit' || agent.status === 'reconnecting')) {
          return label
        }
        continue
      }
    }

    if (kind === 'ask-user') {
      if (isLatestActivity) return label
      continue
    }

    if (payload?.status === 'in_progress') return label
    if (payload?.status == null && isLatestActivity) return label
  }

  return language === 'en' ? 'Writing' : '\u751F\u6210\u4E2D'
}

export const cleanCommandDisplay = (command: string) => {
  // Strip PowerShell wrapper: "...powershell.exe" -Command '...' or "..."
  const psMatchSingle = command.match(
    /^"[^"]*powershell(?:\.exe)?"[\s]+-(?:Command|c)\s+'([\s\S]+)'$/i,
  )
  if (psMatchSingle) return psMatchSingle[1]

  const psMatchDouble = command.match(
    /^"[^"]*powershell(?:\.exe)?"[\s]+-(?:Command|c)\s+"([\s\S]+)"$/i,
  )
  if (psMatchDouble) return psMatchDouble[1]

  // Strip cmd.exe wrapper: "...cmd.exe" /c "..."
  const cmdMatch = command.match(
    /^"[^"]*cmd(?:\.exe)?"[\s]+\/c\s+"([\s\S]+)"$/i,
  )
  if (cmdMatch) return cmdMatch[1]

  // Strip bash wrapper: /bin/bash -c "..." or bash -c "..."
  const bashMatch = command.match(
    /^(?:\/[^\s]*)?bash[\s]+-c\s+"([\s\S]+)"$/i,
  )
  if (bashMatch) return bashMatch[1]

  return command
}

// 症状（2026-11-30）：Gemini 每条 PowerShell 命令都先写 `[Console]::OutputEncoding = ...;`，
//   摘要取首个 token，50 条全显示成「[console]::outputencoding 命令」。
// 做法：归类和预览前先剥掉开头的编码设置语句；弹窗里的完整命令仍保留原文。
const SHELL_PREAMBLE_PATTERN =
  /^\s*(?:\[console\]::(?:output|input)encoding\s*=|\$outputencoding\s*=|chcp\s+\d+)[^;\n]*(?:;|\n|&&|$)\s*/i

export const stripShellPreamble = (command: string) => {
  let rest = command.trim()
  for (let i = 0; i < 6; i += 1) {
    const next = rest.replace(SHELL_PREAMBLE_PATTERN, '')
    if (next === rest) break
    rest = next
  }
  return rest
}

const COMMAND_PREVIEW_MAX = 96

export const buildCommandPreview = (command: string) => {
  const lines = stripShellPreamble(cleanCommandDisplay(command))
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
  const first = lines[0] ?? ''
  const truncated = first.length > COMMAND_PREVIEW_MAX
  const head = truncated ? first.slice(0, COMMAND_PREVIEW_MAX) : first
  return truncated || lines.length > 1 ? `${head} …` : head
}

const readLeadingCommandToken = (command: string) => {
  const match = command.trim().match(/^"([^"]+)"|'([^']+)'|([^\s]+)/)

  if (!match) {
    return ''
  }

  return match[1] ?? match[2] ?? match[3] ?? ''
}

const normalizeCommandToken = (token: string) =>
  token
    .split(/[\\/]/)
    .pop()
    ?.replace(/\.(?:exe|cmd|bat|ps1)$/i, '')
    .toLowerCase() ?? ''

const formatCommandName = (token: string) =>
  token.replace(/(^|[-_])([a-z])/g, (_match, boundary: string, letter: string) => `${boundary}${letter.toUpperCase()}`)

const hasCommandInvocation = (command: string, tokenPattern: string) =>
  new RegExp(`(?:^|[\\s;|&(){}\\[\\]=])(?:${tokenPattern})(?=$|[\\s;|&(){}\\[\\]=])`, 'i').test(command)

export const summarizeCommandDisplay = (command: string, language: AppLanguage) => {
  const cleanedCommand = stripShellPreamble(cleanCommandDisplay(command))
  const baseCommand = normalizeCommandToken(readLeadingCommandToken(cleanedCommand))
  const en = language === 'en'
  const isRipgrepFileSearch = /(?:^|\s)--files(?:\s|$)/.test(cleanedCommand)

  if (hasCommandInvocation(cleanedCommand, 'git(?:\\.exe)?')) {
    return en ? 'Git command' : 'Git \u547D\u4EE4'
  }

  if (hasCommandInvocation(cleanedCommand, 'get-content|cat|type')) {
    return en ? 'Read file' : '\u8BFB\u53D6\u6587\u4EF6'
  }

  if (hasCommandInvocation(cleanedCommand, 'get-childitem|ls|dir')) {
    return en ? 'List files' : '\u67E5\u770B\u6587\u4EF6\u5217\u8868'
  }

  if (hasCommandInvocation(cleanedCommand, 'grep|findstr|select-string')) {
    return en ? 'Search text' : '\u641C\u7D22\u6587\u672C'
  }

  if (hasCommandInvocation(cleanedCommand, 'rg(?:\\.exe)?')) {
    return isRipgrepFileSearch
      ? en
        ? 'Search files'
        : '\u641C\u7D22\u6587\u4EF6'
      : en
        ? 'Search text'
        : '\u641C\u7D22\u6587\u672C'
  }

  if (hasCommandInvocation(cleanedCommand, 'pnpm|npm|yarn|bun')) {
    return en ? 'Package script' : '\u5305\u7BA1\u7406\u547D\u4EE4'
  }

  if (!baseCommand) {
    return en ? 'Shell command' : '\u7EC8\u7AEF\u547D\u4EE4'
  }

  const commandName = formatCommandName(baseCommand)
  return en ? `${commandName} command` : `${commandName} \u547D\u4EE4`
}

export const isFailedAgentCall = (call: StructuredAgentsMessage) =>
  call.callStatus === 'failed' ||
  call.agents.some(agent => agent.status === 'errored' || agent.status === 'notFound')

export const buildToolGroupSummary = (
  items: StructuredToolGroupItem[],
  language: AppLanguage,
): string => {
  const labels = getStructuredLabels(language)
  if (items[0]?.kind === 'agents') {
    const calls = items.filter(item => item.kind === 'agents').map(item => item.data)
    const en = language === 'en'
    const count = new Set(calls.flatMap(call => call.agents.map(agent => agent.threadId))).size
    const subject = count
      ? (en ? `${count} sub-agent${count === 1 ? '' : 's'}` : `${count} 个子智能体`)
      : (en ? 'Sub-agents' : '子智能体')
    const failed = calls.filter(isFailedAgentCall).length
    if (failed) return en
      ? `Sub-agents · Failed ${failed}/${calls.length}`
      : `子智能体 · ${calls.length} 次操作，${failed} 次失败`
    if (calls.some(call => call.callStatus === 'inProgress')) {
      return `${subject} · ${labels.agentCallStatus.inProgress}`
    }
    if (calls.every(call => call.tool === 'spawnAgent') && count) {
      return en ? `Spawned ${subject}` : `已派发 ${subject}`
    }
    if (count && calls.every(call => call.tool === 'sendMessage' || call.tool === 'sendInput')) {
      return en ? `Sent ${calls.length} message${calls.length === 1 ? '' : 's'} to ${subject}`
        : `向 ${subject}发送了 ${calls.length} 条消息`
    }
    const action = calls.length === 1 && calls[0]?.tool
      ? (calls[0].tool === 'wait' ? (en ? 'Wait finished' : '等待结束') : labels.agentTool[calls[0].tool])
      : (en ? `${calls.length} actions` : `${calls.length} 次操作`)
    return `${subject} · ${action}`
  }

  let commandCount = 0
  let toolCount = 0
  let editsFileCount = 0

  for (const item of items) {
    switch (item.kind) {
      case 'command':
        commandCount++
        break
      case 'tool':
        toolCount++
        break
      case 'edits':
        editsFileCount += item.data.files.length
        break
    }
  }

  const fragments: string[] = []
  if (commandCount > 0) fragments.push(labels.ranCommands(commandCount))
  if (editsFileCount > 0) fragments.push(labels.changedFiles(editsFileCount))
  if (toolCount > 0) fragments.push(labels.usedTools(toolCount))

  return fragments.join(language === 'en' ? ', ' : '\uFF0C')
}

import { trimMarkdownProse } from './markdown-code-ranges.js'

// 2026-12-17：23 行带尾空格的 count 后还有正文，旧正则在界面、读档、流处理
// 三处都回溯到超时；只修显示层仍会卡在启动。标记只可能在末尾，逐行向前消费，
// 不让相邻重复分支争抢同一段空白。三种调用场景的词表和换行规则不相同。
const plainMarker = /^[ \t]*(?:call:?|court)[ \t]*$/iu
const ambiguousMarker = /^[ \t]*(?:call:?|court|course|card|课){1,3}[ \t]*$/iu
const typedToolMarker = /^[ \t]*(?:call:?|court|course|count|card|课){1,3}[ \t]*$/iu
const countMarker = /^[ \t]*count[ \t]*$/i

const beforeNewline = (text: string, lf: number) =>
  text[lf - 1] === '\r' ? lf - 1 : lf

const stripMarkerSuffix = (text: string, marker: RegExp, allowTrailingNewline: boolean) => {
  let end = text.length
  while (end > 0) {
    const lineEnd = allowTrailingNewline && text[end - 1] === '\n'
      ? beforeNewline(text, end - 1)
      : end
    if (!lineEnd) break
    const lf = text.lastIndexOf('\n', lineEnd - 1)
    if (!marker.test(text.slice(lf + 1, lineEnd))) break
    end = lf < 0 ? 0 : beforeNewline(text, lf)
    while (end > 0 && (text[end - 1] === ' ' || text[end - 1] === '\t')) end--
  }
  return text.slice(0, end)
}

export const stripClaudeProtocolTail = (
  text: string,
  mode: 'plain' | 'ambiguous' | 'typed-tool',
) => {
  // 流增量不能 trim：紧接着的下一段正文可能需要前面的空格或换行。
  if (mode === 'typed-tool') return stripMarkerSuffix(text, typedToolMarker, false)
  const first = stripMarkerSuffix(text, mode === 'ambiguous' ? ambiguousMarker : plainMarker, true)
  return trimMarkdownProse(stripMarkerSuffix(first, countMarker, true))
}

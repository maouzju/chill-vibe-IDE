// 2026-12-18：列表里的「- ~~~xml」漏掉开头，示例被当成关卡指令，结尾又遮住下一张真表。
// 只读行首的容器和标记，不匹配余下正文。长度和缩进都按原串计，不能先 trim 再换算偏移。
export const markdownFencePrefix = /^(?:[ \t]*(?:>|(?:[-*+]|\d{1,9}[.)])(?=[ \t])))*[ \t]*(`{3,}|~{3,})/
const codeIndent = /^(?: {4}| {0,3}\t)/

export const markdownFenceContainer = (prefix: string) => ({
  quoted: prefix.includes('>'),
  indented: codeIndent.test(prefix),
  closingIndent: (prefix.length > 3 || /\S/.test(prefix) ? prefix.length : 0) + 3,
})

export const canCloseMarkdownFence = (container: ReturnType<typeof markdownFenceContainer>, prefix: string) =>
  prefix.length <= container.closingIndent && prefix.includes('>') === container.quoted &&
  (container.closingIndent > 3 || !codeIndent.test(prefix)) && /^[> \t]*$/.test(prefix)

// Markdown 首行的四空格、制表符属于代码。恢复、清洗和隐藏控制标记都不能把它削成普通指令。
export const trimMarkdownProse = (content: string) => {
  const endTrimmed = content.trimEnd()
  if (!endTrimmed || !/^\s/.test(endTrimmed)) return endTrimmed
  const trimmed = endTrimmed.trimStart()
  const start = endTrimmed.length - trimmed.length
  const indent = endTrimmed.slice(Math.max(endTrimmed.lastIndexOf('\n', start), endTrimmed.lastIndexOf('\r', start)) + 1, start)
  return codeIndent.test(indent) ? endTrimmed : trimmed
}

export const findMarkdownBlocks = (content: string, includeIndentedCode = false) => {
  const fenceRanges: Array<[number, number]> = []
  let fence: ({ char: string; length: number; start: number } & ReturnType<typeof markdownFenceContainer>) | null = null
  let offset = 0
  let canIndent = true
  for (const line of content.split(/\r\n?|\n/)) {
    const lineEnd = offset + line.length
    if ((fence?.quoted && !/^[ \t]*>/.test(line)) ||
      (fence?.indented && !codeIndent.test(line) && line.trim())) {
      fenceRanges.push([fence.start, offset])
      fence = null
    }
    // 控制指令也要排除 Markdown 缩进代码；工具 XML 本身允许缩进，不能改变它的过滤规则。
    const indented: boolean = !fence && canIndent && codeIndent.test(line)
    canIndent = indented || !line.trim()
    if (indented) {
      if (includeIndentedCode) fenceRanges.push([offset, lineEnd])
    } else if (fence) {
      const close = line.match(markdownFencePrefix)
      if (close && close[1][0] === fence.char && close[1].length >= fence.length &&
        canCloseMarkdownFence(fence, close[0].slice(0, -close[1].length)) &&
        !line.slice(close[0].length).trim()) {
        fenceRanges.push([fence.start, lineEnd])
        fence = null
      }
    } else {
      const open = line.match(markdownFencePrefix)
      if (open && !(open[1][0] === '`' && line.slice(open[0].length).includes('`'))) {
        const prefix = open[0].slice(0, -open[1].length)
        fence = { char: open[1][0], length: open[1].length, start: offset, ...markdownFenceContainer(prefix) }
      }
    }
    offset = lineEnd + (content.startsWith('\r\n', lineEnd) ? 2 : 1)
  }
  if (fence) fenceRanges.push([fence.start, content.length])
  return { fenceRanges, unclosedStart: fence?.start }
}

// [start, end) offsets of fenced code blocks (``` / ~~~, unclosed runs to the
// end) and inline code spans (matching backtick runs within one paragraph).
export const findMarkdownCodeRanges = (content: string, includeIndentedCode = false): Array<[number, number]> => {
  const { fenceRanges } = findMarkdownBlocks(content, includeIndentedCode)
  const ranges: Array<[number, number]> = []
  let gapStart = 0
  const collectInlineSpans = (gapEnd: number) => {
    const gap = content.slice(gapStart, gapEnd)
    // Pair each run with the next equally long run in its paragraph. This
    // also avoids compiling a RegExp whose length comes from model output.
    const runs: { start: number; end?: number }[] = []
    const lastRun = new Map<number, number>()
    for (const match of gap.matchAll(/`+|(?:\r\n|\r(?!\n)|\n)[ \t]*[\r\n]/g)) {
      if (match[0][0] !== '`') {
        lastRun.clear()
        continue
      }
      const length = match[0].length
      const previous = lastRun.get(length)
      if (previous !== undefined) runs[previous]!.end = match.index + length
      lastRun.set(length, runs.length)
      runs.push({ start: match.index })
    }
    let consumed = 0
    for (const { start, end } of runs) {
      if (end === undefined || start < consumed) continue
      ranges.push([gapStart + start, gapStart + end])
      consumed = end
    }
  }
  for (const [start, end] of fenceRanges) {
    collectInlineSpans(start)
    ranges.push([start, end])
    gapStart = end
  }
  collectInlineSpans(content.length)
  return ranges
}

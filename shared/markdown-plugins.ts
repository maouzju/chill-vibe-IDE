import remarkGfm from 'remark-gfm'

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
export const messageMarkdownPlugins = (content: string) =>
  hasLongMarkdownLabel(content) ? LONG_MARKDOWN_PLUGINS : REMARK_PLUGINS

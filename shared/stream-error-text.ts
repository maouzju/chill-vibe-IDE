// 症状：整个窗口卡死、8 秒后被自动重置，一下午 4 次（2026-12-04）。
// 根因：Gemini 中转站被 Cloudflare 拦截，CLI 把整页拦截网页（1,306,758 字符）当报错交上来，
//   这段文字原样进了卡片消息：渲染一次要 106 秒，state.json 也跟着每 15 秒多写 1.3MB（Known Pitfall #536）。
// 决策：报错在出服务端之前封顶。网页不是给人读的，只留页面标题；其它超长报错留开头并写明省略了多少。
// 被否决：只在渲染端截——落盘、IPC、会话历史照样背着 1.3MB；对小网页也改写——几百字的 502 页里
//   有续传判定要认的原文，改了会让续传名单失配。
export const maxStreamErrorMessageChars = 4_000

// The same prefix can wrap permanent errors. Only a transport ending or an explicit
// retryable gateway status warrants resuming in place, even on consecutive failures.
export const isRetryableStreamDisconnect = (message: string) =>
  /^stream disconnected before completion:(?:[^\r\n]*:)?[ \t]*(?:(?:unexpected )?EOF(?: \(50[0234]: you can retry your request\))?|upstream stream ended without a terminal event)\.?$/i.test(message.trim())

export const activeWriterThread = (message: string) =>
  /^thread ([\w-]+) already has an active writer\.?$/i.exec(message.trim())?.[1]

const htmlDocumentPattern = /^\s*(?:<!doctype\s+html|<html[\s>])/i
const htmlTitlePattern = /<title[^>]*>([^<]{1,200})<\/title>/i
const numberFormat = new Intl.NumberFormat('en-US')

// 2026-12-17：旧归档的长空白和截断的 request id 使逐条去重超过 8 秒。
// 正则反复从每个空格或未闭合标记重扫尾部；先定界再去空白，没闭合就保留原文。
// 分类时保留原间距，只有比较两次报错时才忽略编号前的空白。
export const stripRequestIds = (text: string, trimPadding = false) => {
  const open = /\(request id:/gi
  let cursor = 0
  let output = ''
  let match: RegExpExecArray | null
  while ((match = open.exec(text))) {
    const end = text.indexOf(')', open.lastIndex)
    if (end === -1) break
    const prefix = text.slice(cursor, match.index)
    output += trimPadding ? prefix.trimEnd() : prefix
    cursor = open.lastIndex = end + 1
  }
  return cursor ? output + text.slice(cursor) : text
}

export const compactStreamErrorMessage = (message: string, language: 'zh-CN' | 'en' = 'zh-CN'): string => {
  if (message.length <= maxStreamErrorMessageChars) {
    return message
  }

  const total = numberFormat.format(message.length)

  if (htmlDocumentPattern.test(message.slice(0, 512))) {
    // 标题只在开头找：别让正则扫完 1MB 的压缩脚本。
    const title = htmlTitlePattern.exec(message.slice(0, 20_000))?.[1]?.replace(/\s+/g, ' ').trim()
    if (language === 'en') {
      return `The upstream returned a web page instead of an API response${title ? ` (page title: ${title})` : ''}. `
        + `This usually means the relay or its protection page blocked the request. The ${total}-character page was dropped.`
    }
    return `上游返回的是一个网页，不是 API 响应${title ? `（页面标题：${title}）` : ''}。`
      + `通常是中转站或它的防护页拦截了这次请求。这个 ${total} 字符的网页没有保留。`
  }

  const omitted = numberFormat.format(message.length - maxStreamErrorMessageChars)
  return message.slice(0, maxStreamErrorMessageChars) + (language === 'en'
    ? ` … (error too long, ${omitted} characters omitted)`
    : ` …（报错过长，已省略 ${omitted} 个字符）`)
}

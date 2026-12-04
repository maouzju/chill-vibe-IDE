// 症状：整个窗口卡死、8 秒后被自动重置，一下午 4 次（2026-12-04）。
// 根因：Gemini 中转站被 Cloudflare 拦截，CLI 把整页拦截网页（1,306,758 字符）当报错交上来，
//   这段文字原样进了卡片消息：渲染一次要 106 秒，state.json 也跟着每 15 秒多写 1.3MB（Known Pitfall #536）。
// 决策：报错在出服务端之前封顶。网页不是给人读的，只留页面标题；其它超长报错留开头并写明省略了多少。
// 被否决：只在渲染端截——落盘、IPC、会话历史照样背着 1.3MB；对小网页也改写——几百字的 502 页里
//   有续传判定要认的原文，改了会让续传名单失配。
export const maxStreamErrorMessageChars = 4_000

const htmlDocumentPattern = /^\s*(?:<!doctype\s+html|<html[\s>])/i
const htmlTitlePattern = /<title[^>]*>([^<]{1,200})<\/title>/i
const numberFormat = new Intl.NumberFormat('en-US')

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

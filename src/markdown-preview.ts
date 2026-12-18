// 2026-12-18：单条思考中的残缺链接卡住约 1 秒，结果摘要即使限长 4,096 字，
// 84 张卡也会累计超过半秒。一次消费到 ] 或 )，不从每个内层左括号重试。
// 只替换完整目标；思考预览仍先解开图片再解开链接，结果摘要保持原来的一次替换。
const keepLabel = (raw: string, label: string, target?: string, close?: string) =>
  close && target ? label : raw

export const previewLinkLabels = (text: string, mode: 'result' | 'reasoning') => {
  if (!text.includes('](') || !text.includes(')')) return text
  if (mode === 'result') return text.replace(/!?\[([^\]]*)(?:\]\(([^)]*)(\))?)?/g, keepLabel)
  return text
    .replace(/!\[([^\]]*)(?:\]\(([^)]*)(\))?)?/g, keepLabel)
    .replace(/\[([^\]]+)(?:\]\(([^)]*)(\))?)?/g, keepLabel)
}

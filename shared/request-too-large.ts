// 413 也可能只是本机端口或请求编号；只匹配 HTTP 状态或明确的请求体超限文案。
export const isRequestTooLarge = (message: string) =>
  /\b(?:http(?:\/[\d.]+)?|status(?: code)?|api error)(?:\s+|\s*[:=]\s*)413\b|\b413 (?:payload|content|request entity) too large\b|\brequest body too large\b/i.test(message)

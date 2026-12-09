// 症状：2026-12-08～09 实测 4 天 65 次 Anthropic 安全审查拒答里，42 次（65%）是兜底重试
//   对同一已拒答会话每 5~30 分钟自动补发 "Please continue." 造成的，单卡一夜连撞 16 次。
// 根因：safeguards flagged / can't help with this 未被识别为不可重试终态，既未拦住前端的
//   delayed fallback retry，也未释放池内仍握着拒答上下文的常驻 CLI 进程。
// 被否决：不拿裸 `safeguards` / `aup` / `start a new session` 单个词当判据，避免误伤普通
//   回复或其它错误；也不自动清空原会话重开（遵守 pitfall #540「永远别丢原会话」）。
const modelSafeguardRefusalPatterns = [
  /\bsafeguards flagged this message\b/i,
  /\bcan't help with this\.\s*start a new session to continue\b/i,
  /\boutput blocked by content filtering policy\b/i,
] as const

export const isModelSafeguardRefusal = (message: string) =>
  modelSafeguardRefusalPatterns.some((pattern) => pattern.test(message))

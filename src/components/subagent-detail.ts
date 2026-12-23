import { isLiveStreamAgentStatus, type AppLanguage, type StreamAgentEntry } from '../../shared/schema'
import { resolveReportedModelLabel } from '../../shared/models'

export type SubagentDetailRow = { label: string; value: string }

export const formatSubagentTokenCount = (tokens: number) => {
  if (tokens < 1000) return String(Math.round(tokens))
  if (tokens < 1_000_000) return `${(tokens / 1000).toFixed(1)}k`
  return `${(tokens / 1_000_000).toFixed(1)}M`
}

const formatElapsed = (language: AppLanguage, elapsedMs: number) => {
  const totalSeconds = Math.max(0, Math.floor(elapsedMs / 1000))
  const hours = Math.floor(totalSeconds / 3600)
  const minutes = Math.floor((totalSeconds % 3600) / 60)
  const seconds = totalSeconds % 60
  if (language === 'en') {
    return `${hours > 0 ? `${hours}h` : ''}${hours > 0 || minutes > 0 ? `${minutes}m` : ''}${seconds}s`
  }
  return `${hours > 0 ? `${hours}小时` : ''}${hours > 0 || minutes > 0 ? `${minutes}分` : ''}${seconds}秒`
}

// SPEC subagent-dock-details：用户要「悬停显示细节」，行里不加字。只列真拿到的数——Codex 没有逐个
//   子 agent 的用量，就只剩型号 / 耗时这类已有项，一项都没有就不弹气泡。
export const buildSubagentDetailRows = (
  language: AppLanguage,
  agent: Pick<StreamAgentEntry, 'status' | 'threadId'> & Partial<StreamAgentEntry>,
  nowMs: number,
): SubagentDetailRow[] => {
  const en = language === 'en'
  const times = (count: number) => (en ? String(count) : `${count} 次`)
  const rows: SubagentDetailRow[] = []
  const usage = agent.usage
  if (usage?.totalTokens !== undefined) {
    rows.push({ label: en ? 'Tokens used' : '已用 token', value: formatSubagentTokenCount(usage.totalTokens) })
  }
  if (usage?.toolUses !== undefined) {
    rows.push({ label: en ? 'Tool calls' : '工具调用', value: times(usage.toolUses) })
  }
  const elapsedMs = agent.startedAt !== undefined && isLiveStreamAgentStatus(agent.status)
    ? nowMs - agent.startedAt : usage?.durationMs
  if (elapsedMs !== undefined && elapsedMs >= 0) {
    rows.push({ label: en ? 'Elapsed' : '耗时', value: formatElapsed(language, elapsedMs) })
  }
  if (agent.retryCount) {
    rows.push({ label: en ? 'Reconnects' : '断线续传', value: times(agent.retryCount) })
  }
  if (agent.model) {
    const model = resolveReportedModelLabel(agent.model)
    rows.push({ label: en ? 'Model' : '型号', value: agent.reasoningEffort ? `${model} · ${agent.reasoningEffort}` : model })
  }
  return rows
}

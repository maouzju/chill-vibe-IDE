import { getLocaleText } from '../../../shared/i18n'
import { MODEL_PICKER_HIDDEN_TOOL_MODELS } from '../../../shared/models'
import type { AppSettings, BoardColumn, ChatCard } from '../../../shared/schema'
import { getPanelText } from '../../app-panel-text'
import { isRemoteTabsHidden } from '../../remote-tabs-visibility'
import { findPaneInLayout } from '../../state'
import { getSettingsItemMeta } from './settings-model'

const zh = getLocaleText('zh-CN')
const en = getLocaleText('en')

// 目录用于找分组；这里用真实控件的双语名称定位行。整组是同一项的设置直接复用组节点。
export const controlSearch = [
  { id: 'fast', group: 'model-behavior', session: true,
    names: [zh.codexFastModeLabel, en.codexFastModeLabel, zh.sessionFastLabel, en.sessionFastLabel, '加速', 'fast', '快速', 'fast mode'] },
  { id: 'reply', group: 'model-behavior', session: true,
    names: [zh.replyLabel, en.replyLabel, '补全', 'autocomplete', 'Tab'] },
  { id: 'reasoning-defaults', group: 'reasoning-defaults', session: true,
    names: [zh.thinkingDepthLabel, en.thinkingDepthLabel, '思考度', '思考强度', '推理强度', '思考档位', 'reasoning effort', 'effort'] },
  { id: 'retry', group: 'account', session: false,
    names: [getPanelText('zh-CN').fallbackRetryLabel, getPanelText('en').fallbackRetryLabel, '自动重试', 'auto retry', 'retry', '重试'] },
  { id: 'admin', group: 'codex-safety', session: true,
    names: [zh.defaultAdminAccessLabel, en.defaultAdminAccessLabel, zh.adminAccessLabel, en.adminAccessLabel, '超管', 'admin'] },
  { id: 'wake-timer', group: 'wake-timer', session: true, names: [zh.wakeTimerLabel, en.wakeTimerLabel] },
  { id: 'repeat-loop', group: 'repeat-loop', session: true, names: [zh.repeatLoopLabel, en.repeatLoopLabel] },
  { id: 'auto-urge', group: 'auto-urge', session: true, names: [zh.autoUrgeLabel, en.autoUrgeLabel] },
  { id: 'personality', group: 'model-behavior', session: false,
    names: [zh.codexPersonalityLabel, en.codexPersonalityLabel, '人格', 'personality'] },
  { id: 'git-agent', group: 'model-behavior', session: false,
    names: [zh.gitAgentModel, en.gitAgentModel, 'git agent'] },
  { id: 'skill-reuse', group: 'model-behavior', session: false,
    names: [zh.crossProviderSkillReuseLabel, en.crossProviderSkillReuseLabel, 'skill', '技能复用'] },
] as const

type Control = (typeof controlSearch)[number]
export type SessionSetting = Extract<Control, { session: true }>['id']
export type StandaloneControl = Exclude<Control['id'], Control['group']>
export const isStandaloneControl = (control: Control): control is Extract<Control, { id: StandaloneControl }> =>
  control.id !== control.group

const normalize = (text: string) => text.toLowerCase().replace(/[\s_-]+/g, '')

export function findSettingControl(query: string) {
  const term = normalize(query)
  if (!term) return
  return controlSearch.find(({ id, group, names }) => {
    const label = id === group ? getSettingsItemMeta(group)?.label : undefined
    return [...names, label?.en, label?.['zh-CN']].some(name => name && normalize(name) === term)
  })
}

export function resolveSettingsChat(
  columns: readonly BoardColumn[],
  target: { columnId: string; paneId: string } | null,
) {
  // 多栏没有最近操作记录时不能把第一栏冒充当前会话。
  const column = target ? columns.find(c => c.id === target.columnId) : columns.length === 1 ? columns[0] : null
  if (!column || column.docked) return null
  const pane = target ? findPaneInLayout(column.layout, target.paneId) : column.layout
  if (!pane || pane.type !== 'pane' || !pane.activeTabId) return null
  const card = column.cards[pane.activeTabId]
  if (!card || MODEL_PICKER_HIDDEN_TOOL_MODELS.has(card.model)) return null
  if (card.remoteDispatched && isRemoteTabsHidden(column.id)) return null
  return card
}

export const supportsSessionSetting = (id: SessionSetting, card: ChatCard, settings: AppSettings) => {
  switch (id) {
    case 'reply':
    case 'fast': return !card.agentEngine && card.provider === 'codex'
    case 'repeat-loop': return settings.repeatLoopEnabled
    case 'wake-timer': return settings.wakeTimerEnabled
    default: return true
  }
}

export const openSessionSettingEvent = 'chill-vibe:open-session-setting'
export type SessionSettingRequest = { cardId: string; setting: SessionSetting }

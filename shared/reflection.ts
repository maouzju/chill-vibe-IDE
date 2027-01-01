import { reflectionCopy } from './i18n.js'
import type { AppLanguage, ChatCard, ChatMessage, QuickMessage } from './schema.js'

export const isAgentSession = (card: Pick<ChatCard, 'spawnedByAgent' | 'parentCardId'>) =>
  card.spawnedByAgent === true || Boolean(card.parentCardId)

// 历史搜索会直接读旧归档，不能假设已经过消息 schema 校验。
export const isReflectionPrompt = (message: unknown) =>
  typeof message === 'object' && message !== null && 'role' in message && message.role === 'user' &&
  'meta' in message && typeof message.meta === 'object' && message.meta !== null &&
  'sendOrigin' in message.meta && message.meta.sendOrigin === 'reflection'

// 反思是同一用户轮的附加检查，不得把它的简短回复当作循环成果或鞭策判据。
export const beforeReflection = (messages: ChatMessage[]) => {
  let end = messages.length
  for (let i = end - 1; i >= 0; i--) {
    if (messages[i]?.role !== 'user') continue
    if (!isReflectionPrompt(messages[i])) break
    end = i
  }
  return end === messages.length ? messages : messages.slice(0, end)
}

export const quickMessageName = (rule: QuickMessage, language: AppLanguage) =>
  rule.name || reflectionCopy[language].action

export const reflectionNotice = (language: AppLanguage, name?: string) =>
  name ? (language === 'zh-CN' ? '已发送「' + name + '」' : 'Sent “' + name + '”') : reflectionCopy[language].notice

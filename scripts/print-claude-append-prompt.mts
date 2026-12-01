// 打印 Chill Vibe 给 Claude 会话追加的系统提示原文，供探针用 --append-system-prompt-file 带上。
// 用法：node --import tsx scripts/print-claude-append-prompt.mts [zh-CN|en] > prompt.txt
import { buildClaudeArgs } from '../server/providers.ts'

const language = process.argv[2] === 'en' ? 'en' : 'zh-CN'
const args = buildClaudeArgs(
  {
    provider: 'claude',
    workspacePath: process.cwd(),
    model: 'claude-haiku-5-5',
    reasoningEffort: 'medium',
    thinkingEnabled: true,
    planMode: false,
    language,
    systemPrompt: '',
    modelPromptRules: [],
    crossProviderSkillReuseEnabled: false,
    prompt: 'probe',
    attachments: [],
  },
  [],
)
process.stdout.write(args[args.indexOf('--append-system-prompt') + 1] ?? '')

import type { Provider, ProviderStatus } from '../shared/schema'

// 新手常见卡点（2026-12-03 用户反馈）：配好接口后才发现本机没装对应 CLI，
// 输入框只写「命令行不可用」，不知道下一步。这里统一决定「要不要弹安装引导」和弹窗文案。
export const CLI_MISSING_EVENT = 'chill-vibe:cli-missing'

export type CliMissingEventDetail = { provider: Provider; trigger: 'focus' | 'send' }

export const dispatchCliMissing = (provider: Provider, trigger: 'focus' | 'send' = 'focus') => {
  if (typeof window === 'undefined') return
  window.dispatchEvent(new CustomEvent<CliMissingEventDetail>(CLI_MISSING_EVENT, { detail: { provider, trigger } }))
}

/** 只有「明确检测到没装」才弹；状态未知（还在加载）不打扰。focus 触发的每个 provider 每次启动只弹一次，发送触发总是弹。 */
export const shouldPromptCliMissing = (input: {
  status: ProviderStatus | undefined
  trigger: 'focus' | 'send'
  alreadyPrompted: boolean
}) => input.status?.available === false && (input.trigger === 'send' || !input.alreadyPrompted)

const cliNames: Record<Provider, { name: string; pkg: string }> = {
  claude: { name: 'Claude', pkg: '@anthropic-ai/claude-code' },
  codex: { name: 'Codex', pkg: '@openai/codex' },
  gemini: { name: 'Gemini', pkg: '@google/gemini-cli' },
}

export const getCliMissingCopy = (language: string, provider: Provider) => {
  const cli = cliNames[provider] ?? { name: provider, pkg: provider }
  const manual = `npm install -g ${cli.pkg}`
  if (language === 'zh-CN') {
    return {
      eyebrow: '还差一步',
      title: `需要先安装 ${cli.name} 命令行工具`,
      description: `这台电脑上还没装 ${cli.name} CLI，对话要靠它来跑。点「一键安装」会自动装好所有缺的工具（需要几分钟，期间可以继续做别的）。`,
      manualHint: `也可以自己在终端里运行：${manual}`,
      install: '一键安装',
      installing: '正在安装…',
      openSettings: '去设置查看',
      later: '稍后再说',
      success: '安装好了。已连接账号的话，回到对话里重新发送消息即可。',
      failed: '安装没成功，可以去「设置 → 环境」看日志，或者按上面的命令手动装。',
      placeholder: `还没安装 ${cli.name} CLI，点这里看怎么装`,
      systemMessage: `这台电脑上还没装 ${cli.name} CLI，这条消息没发出去。装好后（设置 → 环境 → 一键安装，或运行 ${manual}）再发一次就行。`,
    }
  }
  return {
    eyebrow: 'One more step',
    title: `Install the ${cli.name} CLI first`,
    description: `The ${cli.name} CLI is not installed on this computer, and chats run through it. "Install now" installs every missing tool automatically (takes a few minutes).`,
    manualHint: `Or run this in a terminal: ${manual}`,
    install: 'Install now',
    installing: 'Installing…',
    openSettings: 'Open settings',
    later: 'Later',
    success: 'Installed. If your account is connected, return to the chat and send your message again.',
    failed: 'Install failed. Check Settings → Environment for logs, or run the command above manually.',
    placeholder: `${cli.name} CLI not installed — click to see how to install`,
    systemMessage: `The ${cli.name} CLI is not installed on this computer, so this message was not sent. Install it (Settings → Environment → Install, or run ${manual}) and send again.`,
  }
}

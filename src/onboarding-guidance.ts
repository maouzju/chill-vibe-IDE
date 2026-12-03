import type { AppLanguage, ChatMessage } from '../shared/schema'

// 新手引导统一动作桥（2026-12-03）：
// 卡片子树（GitToolCard / BrainstormCard / MessageBubble）在 WorkspaceColumn → LayoutRenderer → PaneView
// 多层 memo 下运行，经自定义事件通知 App 跳转设置或触发选文件夹，避免为了低频按钮污染各层 memo props。
export const OPEN_SETTINGS_EVENT = 'chill-vibe:open-settings'
export const PICK_WORKSPACE_EVENT = 'chill-vibe:pick-workspace'

export type OpenSettingsTarget =
  | { tab: 'settings'; itemId?: 'environment' | 'models' | 'account' }
  | { tab: 'routing' }

export type PickWorkspaceEventDetail = { columnId: string }

export const dispatchOpenSettings = (target: OpenSettingsTarget) => {
  if (typeof window === 'undefined') return
  window.dispatchEvent(new CustomEvent<OpenSettingsTarget>(OPEN_SETTINGS_EVENT, { detail: target }))
}

export const dispatchPickWorkspace = (columnId: string) => {
  if (typeof window === 'undefined' || !columnId.trim()) return
  window.dispatchEvent(
    new CustomEvent<PickWorkspaceEventDetail>(PICK_WORKSPACE_EVENT, { detail: { columnId } }),
  )
}

export const findEnclosingColumnId = (element: HTMLElement | null): string =>
  element?.closest<HTMLElement>('.workspace-column')?.dataset.columnId?.trim() ?? ''

export const getGitMissingCopy = (language: AppLanguage) => {
  if (language === 'en') {
    return {
      kicker: 'Git required',
      title: 'Git is not installed',
      description:
        'Git was not found on this computer. The Git card needs it to inspect changes, commit, and sync. Open Environment Settings to install it automatically, then refresh.',
      openEnvironment: 'Open Environment Settings',
    }
  }

  return {
    kicker: '需要 Git',
    title: '还没有安装 Git',
    description:
      '这台电脑上没有检测到 Git，Git 卡片需要它来查看改动、提交和同步。点「去环境设置安装」可以一键安装，装好后点刷新即可。',
    openEnvironment: '去环境设置安装',
  }
}

export const getSelectWorkspaceButtonLabel = (language: AppLanguage) =>
  language === 'en' ? 'Choose project folder' : '选择项目文件夹'

export const getInstallGuideButtonLabel = (language: AppLanguage) =>
  language === 'en' ? 'How to install' : '查看安装方式'

export type SystemErrorAction = {
  id: 'open-environment' | 'open-models' | 'open-routing'
  label: string
  target: OpenSettingsTarget
}

const modelUnavailableTextPatterns = [
  /设置\s*→\s*模型/,
  /无可用渠道/,
  /没有.*可用渠道/,
  /模型不可用/,
  /open settings and set the\b/i,
  /unknown provider for model\b/i,
  /\bmodel_not_found\b/i,
  /no available channel\b/i,
  /model unsupported\b/i,
  /does not exist or you do not have access/i,
  /is not supported by any configured account/i,
]

const cliMissingTextPatterns = [
  /还没装\s+\S+\s+CLI/,
  /CLI\s*当前不可用/,
  /本地\s*CLI\s*不可用/,
  /CLI is not installed\b/i,
  /local CLI is not available/i,
  /CLI is currently unavailable/i,
]

export const resolveSystemErrorActions = (
  message: Pick<ChatMessage, 'role' | 'content' | 'meta'>,
  language: AppLanguage,
): SystemErrorAction[] => {
  if (message.role !== 'system') {
    return []
  }

  // 结构化消息、运行日志、耗时条都不是给用户看的终态报错。
  if (message.meta?.kind) {
    return []
  }

  const content = message.content.trim()
  if (!content) {
    return []
  }

  const errorHint = message.meta?.errorHint
  const isEn = language === 'en'

  if (errorHint === 'env-setup' || cliMissingTextPatterns.some((pattern) => pattern.test(content))) {
    return [
      {
        id: 'open-environment',
        label: isEn ? 'Open Environment Settings' : '去设置安装',
        target: { tab: 'settings', itemId: 'environment' },
      },
    ]
  }

  const isModelUnavailable = modelUnavailableTextPatterns.some((pattern) => pattern.test(content))
  if (isModelUnavailable) {
    return [
      {
        id: 'open-models',
        label: isEn ? 'Model settings' : '去改模型',
        target: { tab: 'settings', itemId: 'models' },
      },
      {
        id: 'open-routing',
        label: isEn ? 'API routing' : '检查接口配置',
        target: { tab: 'routing' },
      },
    ]
  }

  if (errorHint === 'switch-config') {
    return [
      {
        id: 'open-routing',
        label: isEn ? 'Open API routing' : '检查接口配置',
        target: { tab: 'routing' },
      },
    ]
  }

  return []
}

import { normalizeWorkspaceRoot } from './workspace-path-key.js'
import type { AppSettings, ChatCard, ChatRequest, Provider } from './schema.js'

export type CodexChatSettings = Pick<
  AppSettings,
  | 'codexPersonality'
  | 'codexFastMode'
  | 'agentOutsideWorkspaceWriteEnabled'
  | 'codexDestructiveCommandProtectionEnabled'
  | 'codexIsolatedHomeEnabled'
  | 'attackPatternProtectionEnabled'
  | 'computerUseEnabled'
> &
  Partial<
    Pick<
      AppSettings,
      | 'replySuggestions'
      | 'projectPreferences'
      | 'projectProfiles'
      | 'memoryBudgetEnabled'
      | 'memoryBudgetMinFreeGb'
      | 'memoryBudgetMinCommitGb'
      | 'memoryBudgetMaxCpuPercent'
    >
  > &
  Partial<Pick<AppSettings, 'desktopControlEnabled' | 'confidentCloseEnabled' | 'jevEnabled' | 'jevApiUrl'>>
type CodexChatRequestOverrides = Pick<
  ChatRequest,
  | 'personality'
  | 'serviceTier'
  | 'agentOutsideWorkspaceWriteEnabled'
  | 'codexDestructiveCommandProtectionEnabled'
  | 'codexIsolatedHomeEnabled'
  | 'attackPatternProtectionEnabled'
  | 'computerUseEnabled'
  | 'desktopControlEnabled'
  | 'confidentCloseEnabled'
  | 'jevEnabled'
  | 'jevApiUrl'
  | 'memoryBudget'
>

export const defaultCodexChatSettings: CodexChatSettings = {
  codexPersonality: 'default',
  codexFastMode: false,
  replySuggestions: true,
  agentOutsideWorkspaceWriteEnabled: true,
  codexDestructiveCommandProtectionEnabled: true,
  attackPatternProtectionEnabled: false,
  codexIsolatedHomeEnabled: true,
  computerUseEnabled: false,
  desktopControlEnabled: false,
  confidentCloseEnabled: false,
  jevEnabled: false,
  jevApiUrl: '',
  memoryBudgetEnabled: false,
  memoryBudgetMinFreeGb: 8,
  memoryBudgetMinCommitGb: 8,
  memoryBudgetMaxCpuPercent: 90,
}

export const projectPreferencesFor = (settings: Pick<CodexChatSettings, 'projectPreferences'>, path: string) =>
  settings.projectPreferences?.find(entry => normalizeWorkspaceRoot(entry.path) === normalizeWorkspaceRoot(path))

export function projectChatSettings(settings: CodexChatSettings, path: string): CodexChatSettings {
  const prefs = projectPreferencesFor(settings, path)
  return prefs ? {
    ...settings,
    codexFastMode: prefs.codexFastMode ?? settings.codexFastMode,
    replySuggestions: prefs.replySuggestions ?? settings.replySuggestions,
  } : settings
}

export const resolveReplySuggestions = (
  card: Pick<ChatCard, 'provider' | 'agentEngine' | 'replySuggestions'>,
  settings: Pick<CodexChatSettings, 'replySuggestions'>,
) => card.provider === 'codex' && !card.agentEngine && (card.replySuggestions ?? settings.replySuggestions ?? true)

// AI 内存预算对三个 provider 都生效（docs/specs/agent-memory-budget）；只在开启时带字段，省略 = 关闭。
// 设置里默认关（2026-11-29 改，新用户自己打开），这里只认显式 true，调用方不带字段就不下发。
const buildMemoryBudgetOverride = (settings: CodexChatSettings) =>
  settings.memoryBudgetEnabled !== true
    ? {}
    : {
        memoryBudget: {
          minFreeGb: settings.memoryBudgetMinFreeGb ?? 8,
          minCommitGb: settings.memoryBudgetMinCommitGb ?? 8,
          maxCpuPercent: settings.memoryBudgetMaxCpuPercent ?? 90,
        },
      }

export const buildCodexChatRequestOverrides = (
  provider: Provider,
  settings: CodexChatSettings,
  sessionFastMode?: boolean,
): Partial<CodexChatRequestOverrides> => {
  if (provider === 'claude') {
    return {
      agentOutsideWorkspaceWriteEnabled: settings.agentOutsideWorkspaceWriteEnabled,
      codexDestructiveCommandProtectionEnabled:
        settings.codexDestructiveCommandProtectionEnabled,
      attackPatternProtectionEnabled: settings.attackPatternProtectionEnabled,
      ...buildMemoryBudgetOverride(settings),
      ...(settings.computerUseEnabled ? { computerUseEnabled: true as const } : {}),
      ...(settings.desktopControlEnabled ? { desktopControlEnabled: true as const } : {}),
      ...(settings.confidentCloseEnabled ? { confidentCloseEnabled: true as const } : {}),
      ...(settings.jevEnabled ? { jevEnabled: true as const, ...(settings.jevApiUrl ? { jevApiUrl: settings.jevApiUrl } : {}) } : {}),
    }
  }

  return {
    agentOutsideWorkspaceWriteEnabled: settings.agentOutsideWorkspaceWriteEnabled,
    codexDestructiveCommandProtectionEnabled: settings.codexDestructiveCommandProtectionEnabled,
    attackPatternProtectionEnabled: settings.attackPatternProtectionEnabled,
    codexIsolatedHomeEnabled: settings.codexIsolatedHomeEnabled,
    ...buildMemoryBudgetOverride(settings),
    // 只在打开时带字段：请求 schema 默认 false，省略即关闭，旧断言的默认形状不变。
    ...(settings.computerUseEnabled ? { computerUseEnabled: true as const } : {}),
    ...(settings.desktopControlEnabled ? { desktopControlEnabled: true as const } : {}),
    ...(settings.confidentCloseEnabled ? { confidentCloseEnabled: true as const } : {}),
    ...(settings.jevEnabled ? { jevEnabled: true as const, ...(settings.jevApiUrl ? { jevApiUrl: settings.jevApiUrl } : {}) } : {}),
    ...(settings.codexPersonality === 'default'
      ? {}
      : { personality: settings.codexPersonality }),
    ...((sessionFastMode ?? settings.codexFastMode) ? { serviceTier: 'priority' as const } : {}),
  }
}


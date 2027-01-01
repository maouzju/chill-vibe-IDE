import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, it } from 'node:test'

import {
  archiveCardToHistory,
  createCard,
  createColumn,
  appFontFamilyOptions,
  createDefaultState,
  createDefaultSettings,
  getAvailableQuickToolModels,
  getCardDefaultSize,
  getCardMinimumSize,
  getPreferredReasoningEffort,
  maxFontScale,
  maxUiScale,
  minColumnWidth,
  minLineHeightScale,
  normalizeAppSettings,
  normalizeCardSize,
  normalizeColumnWidth,
  resolveAppFontFamilyCss,
  rememberModelReasoningEffort,
  titleFromPrompt,
} from '../shared/default-state.ts'
import {
  AUTOMATIONBOARD_TOOL_MODEL,
  DEFAULT_CLAUDE_MODEL,
  DEFAULT_CODEX_MODEL,
  FILETREE_TOOL_MODEL,
  GIT_TOOL_MODEL,
  MUSIC_TOOL_MODEL,
  STATS_TOOL_MODEL,
  STICKYNOTE_TOOL_MODEL,
  WEATHER_TOOL_MODEL,
  WHITENOISE_TOOL_MODEL,
} from '../shared/models.ts'
import { appSettingsSchema, type PaneNode } from '../shared/schema.ts'
import { defaultSystemPrompt } from '../shared/system-prompt.ts'
import { resolveAppTheme } from '../shared/theme.ts'

describe('default-state helpers', () => {
  it('defaults Codex silence to ten minutes and restores only whole minutes from 1 through 30', () => {
    assert.equal(appSettingsSchema.parse({}).codexSilenceTimeoutMinutes, 10)
    assert.equal(createDefaultSettings().codexSilenceTimeoutMinutes, 10)
    assert.equal(normalizeAppSettings({}).codexSilenceTimeoutMinutes, 10)
    for (const minutes of [1, 3, 5, 7, 10, 15, 30]) {
      const settings = normalizeAppSettings({ codexSilenceTimeoutMinutes: minutes })
      assert.equal(appSettingsSchema.parse(settings).codexSilenceTimeoutMinutes, minutes)
    }
    for (const minutes of [0, 31, 1.5, NaN, Infinity]) {
      const settings = { codexSilenceTimeoutMinutes: minutes }
      assert.equal(appSettingsSchema.safeParse(settings).success, false)
      assert.equal(normalizeAppSettings(settings).codexSilenceTimeoutMinutes, 10)
    }
  })

  it('ships the automation board enabled by default', () => {
    assert.equal(createDefaultSettings().automationBoardCardEnabled, true)
    assert.equal(normalizeAppSettings({}).automationBoardCardEnabled, true)
    assert.equal(appSettingsSchema.parse({}).automationBoardCardEnabled, true)
    assert.equal(
      getAvailableQuickToolModels(createDefaultSettings()).includes(AUTOMATIONBOARD_TOOL_MODEL),
      true,
    )
  })

  it('turns the automation board on once for profiles saved under the old default-off rule', () => {
    // 症状：把 default 从 false 改成 true 对已安装用户无效——normalizeAppSettings 每次保存都会把
    // 旧默认值 false 写回 state.json，之后就再也分不清"用户关的"和"旧默认"。
    // 方案：一次性迁移标记 automationBoardCardDefaultApplied，只在缺标记的老存档上强制开一次。
    const migrated = normalizeAppSettings({ automationBoardCardEnabled: false } as never)
    assert.equal(migrated.automationBoardCardEnabled, true)
    assert.equal(migrated.automationBoardCardDefaultApplied, true)

    // 迁移跑过之后，用户手动关闭必须被尊重，不能每次启动都被翻回来。
    const userDisabled = normalizeAppSettings({
      automationBoardCardEnabled: false,
      automationBoardCardDefaultApplied: true,
    } as never)
    assert.equal(userDisabled.automationBoardCardEnabled, false)
  })

  it('fills missing editor settings with defaults and clamps invalid values', () => {
    const missing = normalizeAppSettings({})
    assert.deepEqual(missing.editor, { fontSize: 13, wordWrap: false, minimap: false, tabSize: 2 })

    const invalid = normalizeAppSettings({
      editor: { fontSize: 99, wordWrap: 'yes', minimap: 1, tabSize: 3 } as never,
    })
    assert.deepEqual(invalid.editor, { fontSize: 24, wordWrap: false, minimap: false, tabSize: 2 })

    const valid = normalizeAppSettings({
      editor: { fontSize: 16, wordWrap: true, minimap: true, tabSize: 4 },
    })
    assert.deepEqual(valid.editor, { fontSize: 16, wordWrap: true, minimap: true, tabSize: 4 })
  })

  it('normalizes font family settings with the current app font as the default', () => {
    const defaults = createDefaultSettings()
    assert.equal(defaults.fontFamily, 'default')

    const missing = normalizeAppSettings({})
    assert.equal(missing.fontFamily, 'default')

    const invalid = normalizeAppSettings({ fontFamily: 'papyrus' } as never)
    assert.equal(invalid.fontFamily, 'default')

    const valid = normalizeAppSettings({ fontFamily: 'mono' } as never)
    assert.equal(valid.fontFamily, 'mono')

    const songti = normalizeAppSettings({ fontFamily: 'simsun' } as never)
    assert.equal(songti.fontFamily, 'simsun')

    const yahei = normalizeAppSettings({ fontFamily: 'microsoft-yahei' } as never)
    assert.equal(yahei.fontFamily, 'microsoft-yahei')

    const expectedFontValues = [
      'default',
      'system',
      'aptos',
      'segoe-ui',
      'arial',
      'microsoft-yahei',
      'dengxian',
      'simsun',
      'simhei',
      'kaiti',
      'fangsong',
      'serif',
      'georgia',
      'times-new-roman',
      'mono',
      'cascadia-code',
      'consolas',
    ]
    assert.deepEqual(
      expectedFontValues.filter((value) => !appFontFamilyOptions.some((option) => option.value === value)),
      [],
    )

    assert.match(resolveAppFontFamilyCss('simsun'), /SimSun/)
    assert.match(resolveAppFontFamilyCss('microsoft-yahei'), /Microsoft YaHei/)
    assert.match(resolveAppFontFamilyCss('kaiti'), /KaiTi/)
    assert.match(resolveAppFontFamilyCss('cascadia-code'), /Cascadia Code/)
  })

  it('keeps a CJK-capable fallback in every app font option', () => {
    // 症状：设置面板选 Arial / Consolas / Cascadia Code / 等宽后，整个界面中文变成问号，
    //       ASCII（路径、数字）却正常 —— 问号个数与中文字数一一对应（2026-09-10 用户截图实证）。
    // 根因：字体链末端是 sans-serif / monospace 这类通用族，Chromium 在 Windows 上把它们解析成
    //       Arial / Courier New 等纯西文字体，没有任何 CJK 字形，于是 tofu 化。同表里的
    //       serif/georgia/times-new-roman 都写了 SimSun 兜底，唯独这几项漏了。
    // 为什么不能换写法：不能只靠 system-ui —— 它在 Windows 上解析为 Segoe UI，同样不含汉字。
    //       必须显式写出一个确定存在的 CJK 字族。
    const cjkCapable = /Microsoft YaHei|SimSun|SimHei|DengXian|KaiTi|FangSong|PingFang|Noto Sans (SC|CJK)|Source Han/i
    const missing = appFontFamilyOptions
      .filter((option) => !cjkCapable.test(option.css))
      .map((option) => option.value)
    assert.deepEqual(missing, [])
  })

  it('normalizes custom accent colors without breaking older settings', () => {
    assert.equal(createDefaultSettings().accentColor, null)
    assert.equal(normalizeAppSettings({}).accentColor, null)
    assert.equal(normalizeAppSettings({ accentColor: '#AbC' } as never).accentColor, '#aabbcc')
    assert.equal(normalizeAppSettings({ accentColor: '  #12aBcF  ' } as never).accentColor, '#12abcf')
    assert.equal(normalizeAppSettings({ accentColor: '#12xz90' } as never).accentColor, null)
    assert.equal(normalizeAppSettings({ accentColor: '' } as never).accentColor, null)
  })

  it('keeps a malformed persisted accent color from rejecting the whole settings object', () => {
    const parsed = appSettingsSchema.parse({ accentColor: 42 })

    assert.equal(parsed.accentColor, null)
  })

  it('supports the custom theme and normalizes its base appearance', () => {
    assert.equal(createDefaultSettings().customThemeBase, 'dark')
    assert.equal(normalizeAppSettings({ theme: 'custom' } as never).theme, 'custom')
    assert.equal(
      normalizeAppSettings({ theme: 'custom', customThemeBase: 'light' } as never).customThemeBase,
      'light',
    )
    assert.equal(normalizeAppSettings({ customThemeBase: 'weird' } as never).customThemeBase, 'dark')
    assert.equal(normalizeAppSettings({}).customThemeBase, 'dark')
  })

  it('keeps a malformed persisted custom theme base from rejecting the whole settings object', () => {
    const parsed = appSettingsSchema.parse({ theme: 'custom', customThemeBase: 42 })

    assert.equal(parsed.theme, 'custom')
    assert.equal(parsed.customThemeBase, 'dark')
  })

  it('normalizes the custom base color like the accent color', () => {
    assert.equal(createDefaultSettings().customBaseColor, null)
    assert.equal(normalizeAppSettings({}).customBaseColor, null)
    assert.equal(
      normalizeAppSettings({ customBaseColor: '#1A2B1E' } as never).customBaseColor,
      '#1a2b1e',
    )
    assert.equal(normalizeAppSettings({ customBaseColor: 'oops' } as never).customBaseColor, null)
    assert.equal(appSettingsSchema.parse({ customBaseColor: 42 }).customBaseColor, null)
  })

  it('normalizes settings into safe persisted values', () => {
    const defaults = createDefaultSettings()
    const next = normalizeAppSettings({
      theme: 'light',
      uiScale: 9,
      fontScale: 9,
      lineHeightScale: 0.1,
      requestModels: {
        codex: 'gpt-4.5',
        claude: '  claude-sonnet-4-6  ',
        gemini: 'gemini-3.8-flash',
      },
    })

    assert.deepEqual(next, {
      ...defaults,
      theme: 'light',
      activeTopTab: 'ambience',
      uiScale: maxUiScale,
      fontScale: maxFontScale,
      lineHeightScale: minLineHeightScale,
      resilientProxyEnabled: true,
      cliRoutingEnabled: true,
      resilientProxyStallTimeoutSec: 60,
      resilientProxyMaxRetries: 6,
      resilientProxyFirstByteTimeoutSec: 90,
      musicAlbumCoverEnabled: false,
      gitCardEnabled: true,
      fileTreeCardEnabled: true,
      stickyNoteCardEnabled: true,
      pmCardEnabled: true,
      brainstormCardEnabled: false,
      experimentalMusicEnabled: false,
      experimentalWhiteNoiseEnabled: false,
      experimentalWeatherEnabled: false,
      agentDoneSoundEnabled: false,
      agentDoneSoundVolume: 0.7,
      allAgentsDoneSoundEnabled: false,
      allAgentsDoneSoundVolume: 0.7,
      workspaceDoneSoundEnabled: false,
      workspaceDoneSoundVolume: 0.7,
      crossProviderSkillReuseEnabled: true,
      autoUrgeEnabled: false,
      autoUrgeMessage: '你必须百分百验证通过你要解决的问题，才能结束回答，如果确定解决了，回复YES，否则不准停下来',
      autoUrgeSuccessKeyword: 'YES',
      weatherCity: '',
      acknowledgedModelUpgrades: [],
      systemPrompt: defaultSystemPrompt,
      modelPromptRules: [],
      codexPersonality: 'default',
      codexFastMode: false,
      replySuggestions: true,
      gitAgentModel: 'gpt-6-luna medium',
      lastModel: undefined,
      requestModels: {
        codex: DEFAULT_CODEX_MODEL,
        claude: 'claude-sonnet-4-6',
        gemini: 'gemini-3.8-flash',
      },
      modelReasoningEfforts: {
        codex: {},
        claude: {},
        gemini: {},
      },
      providerProfiles: {
        codex: {
          activeProfileId: '',
          profiles: [],
        },
        claude: {
          activeProfileId: '',
          profiles: [],
        },
        gemini: {
          activeProfileId: '',
          profiles: [],
        },
      },
      recentWorkspaces: [],
    })
  })

  it('preserves explicit Codex 5.4 settings while migrating older retired defaults', () => {
    const migrated = normalizeAppSettings({
      requestModels: {
        codex: 'gpt-5.4',
        claude: DEFAULT_CLAUDE_MODEL,
        gemini: 'gemini-3.8-flash',
      },
      gitAgentModel: 'gpt-5.4 high',
      lastModel: { provider: 'codex', model: 'gpt-5.4' },
    })

    assert.equal(migrated.gitAgentModel, 'gpt-5.4 high')
    assert.equal(migrated.requestModels.codex, 'gpt-5.4')
    assert.deepEqual(migrated.lastModel, { provider: 'codex', model: 'gpt-5.4' })
    assert.equal(createCard('Chat', 440, 'codex', 'gpt-5.4').model, 'gpt-5.4')
    assert.equal(createColumn({ provider: 'codex', model: 'gpt-5.4' }).model, 'gpt-5.4')
    assert.equal(normalizeAppSettings({ gitAgentModel: 'gpt-4.5 high' }).gitAgentModel, `${DEFAULT_CODEX_MODEL} high`)
  })

  it('uses the configured provider defaults and preserves explicit default selections on cards', () => {
    assert.equal(createDefaultSettings().language, 'zh-CN')
    assert.equal(createDefaultSettings('en').language, 'en')
    assert.equal(createDefaultSettings().requestModels.claude, DEFAULT_CLAUDE_MODEL)
    assert.deepEqual(createDefaultSettings().modelReasoningEfforts, {
      codex: {},
      claude: {},
      gemini: {},
    })
    assert.equal(createCard('Chat', 440, 'codex', '').model, '')
    assert.equal(createCard('Chat', 440, 'claude', '').model, '')
  })

  it('stores reasoning preferences by actual model and reuses them for configured defaults', () => {
    const settings = createDefaultSettings()
    const savedPreferences = rememberModelReasoningEffort(settings, 'codex', '', 'high')

    assert.deepEqual(savedPreferences, {
      codex: {
        [DEFAULT_CODEX_MODEL]: 'high',
      },
      claude: {},
      gemini: {},
    })

    const next = normalizeAppSettings({
      ...settings,
      modelReasoningEfforts: savedPreferences,
    })

    assert.equal(getPreferredReasoningEffort(next, 'codex', ''), 'high')
    assert.equal(getPreferredReasoningEffort(next, 'codex', DEFAULT_CODEX_MODEL), 'high')
    assert.equal(getPreferredReasoningEffort(next, 'claude', DEFAULT_CLAUDE_MODEL), 'max')
  })

  it('preserves lower supported line-height settings', () => {
    assert.equal(normalizeAppSettings({ lineHeightScale: minLineHeightScale }).lineHeightScale, minLineHeightScale)
  })

  it('preserves an overall UI scale setting', () => {
    const next = normalizeAppSettings({ uiScale: 1.2 } as never) as { uiScale?: number }

    assert.equal(next.uiScale, 1.2)
  })

  it('preserves the system theme preference and resolves it against the OS theme', () => {
    assert.equal(normalizeAppSettings({ theme: 'system' }).theme, 'system')
    assert.equal(resolveAppTheme('system', true), 'dark')
    assert.equal(resolveAppTheme('system', false), 'light')
    assert.equal(resolveAppTheme('light', true), 'light')
  })

  it('normalizes gitAgentModel with default fallback', () => {
    assert.equal(normalizeAppSettings({}).gitAgentModel, 'gpt-6-luna medium')
    assert.equal(normalizeAppSettings({ gitAgentModel: '  o3-pro high  ' }).gitAgentModel, 'o3-pro high')
    assert.equal(normalizeAppSettings({ gitAgentModel: '' }).gitAgentModel, 'gpt-6-luna medium')
  })

  it('normalizes the computer use toggle with an off default', () => {
    const defaults = normalizeAppSettings({}) as ReturnType<typeof normalizeAppSettings> & {
      computerUseEnabled: boolean
    }
    assert.equal(defaults.computerUseEnabled, false)
    const enabled = normalizeAppSettings({ computerUseEnabled: true } as never) as typeof defaults
    assert.equal(enabled.computerUseEnabled, true)
    const garbage = normalizeAppSettings({ computerUseEnabled: 'yes' } as never) as typeof defaults
    assert.equal(garbage.computerUseEnabled, false)
  })

  it('normalizes the desktop control toggle with an off default', () => {
    assert.equal(normalizeAppSettings({}).desktopControlEnabled, false)
    assert.equal(normalizeAppSettings({ desktopControlEnabled: true } as never).desktopControlEnabled, true)
    assert.equal(normalizeAppSettings({ desktopControlEnabled: 'yes' } as never).desktopControlEnabled, false)
  })

  it('normalizes the JEV toggle and key with safe defaults', () => {
    const defaults = normalizeAppSettings({})
    assert.equal(defaults.jevEnabled, false)
    assert.equal(defaults.jevApiKey, '')
    assert.equal(defaults.jevApiUrl, '')
    const enabled = normalizeAppSettings({ jevEnabled: true, jevApiKey: ' sk-or-x ', jevApiUrl: ' https://example.test/j ' } as never)
    assert.equal(enabled.jevEnabled, true)
    assert.equal(enabled.jevApiKey, 'sk-or-x')
    assert.equal(enabled.jevApiUrl, 'https://example.test/j')
    const garbage = normalizeAppSettings({ jevEnabled: 'yes', jevApiKey: 42, jevApiUrl: 42 } as never)
    assert.equal(garbage.jevEnabled, false)
    assert.equal(garbage.jevApiKey, '')
    assert.equal(garbage.jevApiUrl, '')
  })

  it('normalizes Codex agent personality and Fast mode settings', () => {
    const defaults = normalizeAppSettings({}) as ReturnType<typeof normalizeAppSettings> & {
      codexPersonality: string
      codexFastMode: boolean
    }
    assert.equal(defaults.codexPersonality, 'default')
    assert.equal(defaults.codexFastMode, false)

    const configured = normalizeAppSettings({
      codexPersonality: 'pragmatic',
      codexFastMode: true,
    } as never) as typeof defaults
    assert.equal(configured.codexPersonality, 'pragmatic')
    assert.equal(configured.codexFastMode, true)

    const invalid = normalizeAppSettings({
      codexPersonality: 'verbose',
      codexFastMode: 'yes',
    } as never) as typeof defaults
    assert.equal(invalid.codexPersonality, 'default')
    assert.equal(invalid.codexFastMode, false)
  })

  it('enables cross-provider skill reuse by default and preserves explicit opt-out', () => {
    assert.equal(createDefaultSettings().crossProviderSkillReuseEnabled, true)
    assert.equal(normalizeAppSettings({}).crossProviderSkillReuseEnabled, true)
    assert.equal(normalizeAppSettings({ crossProviderSkillReuseEnabled: false }).crossProviderSkillReuseEnabled, false)
  })

  it('keeps accessibility support off by default so old profiles upgrade without the extra a11y tree', () => {
    assert.equal(createDefaultSettings().accessibilitySupportEnabled, false)
    assert.equal(normalizeAppSettings({}).accessibilitySupportEnabled, false)
    assert.equal(
      normalizeAppSettings({ accessibilitySupportEnabled: true }).accessibilitySupportEnabled,
      true,
    )
    assert.equal(
      normalizeAppSettings({ accessibilitySupportEnabled: 'yes' as unknown as boolean })
        .accessibilitySupportEnabled,
      false,
    )
  })

  it('keeps close-behavior opt-in and rejects unknown values', () => {
    assert.equal(createDefaultSettings().closeBehavior, 'quit')
    assert.equal(normalizeAppSettings({}).closeBehavior, 'quit')
    assert.equal(normalizeAppSettings({ closeBehavior: 'minimize' }).closeBehavior, 'minimize')
    assert.equal(normalizeAppSettings({ closeBehavior: 'tray' }).closeBehavior, 'tray')
    assert.equal(
      normalizeAppSettings({ closeBehavior: 'hide' as never }).closeBehavior,
      'quit',
    )
  })

  // 存档里可能还带着 v0.20.5 之前的布尔开关。丢掉它等于把用户设过的“别退出”
  // 静默翻回“点 X 就退出”，正在跑的 Agent 会跟着一起没。
  it('migrates the legacy minimize-to-taskbar boolean into closeBehavior', () => {
    assert.equal(
      normalizeAppSettings({ minimizeToTaskbarOnCloseEnabled: true } as never).closeBehavior,
      'minimize',
    )
    assert.equal(
      normalizeAppSettings({ minimizeToTaskbarOnCloseEnabled: false } as never).closeBehavior,
      'quit',
    )
    assert.equal(
      normalizeAppSettings({ minimizeToTaskbarOnCloseEnabled: 'yes' } as never).closeBehavior,
      'quit',
    )
    // 新字段一旦存在就说明用户在新 UI 里选过，旧布尔不得再覆盖它。
    assert.equal(
      normalizeAppSettings({
        closeBehavior: 'tray',
        minimizeToTaskbarOnCloseEnabled: true,
      } as never).closeBehavior,
      'tray',
    )
  })

  it('keeps outside-workspace writes enabled by default and preserves all Agent safety opt-outs', () => {
    const defaults = createDefaultSettings()

    assert.equal(defaults.agentOutsideWorkspaceWriteEnabled, true)
    assert.equal(defaults.codexDestructiveCommandProtectionEnabled, true)
    assert.equal(defaults.codexIsolatedHomeEnabled, true)
    assert.equal(normalizeAppSettings({}).agentOutsideWorkspaceWriteEnabled, true)
    assert.equal(normalizeAppSettings({}).codexDestructiveCommandProtectionEnabled, true)
    assert.equal(normalizeAppSettings({}).codexIsolatedHomeEnabled, true)

    const disabled = normalizeAppSettings({
      agentOutsideWorkspaceWriteEnabled: false,
      codexDestructiveCommandProtectionEnabled: false,
      codexIsolatedHomeEnabled: false,
    } as never) as typeof defaults
    assert.equal(disabled.agentOutsideWorkspaceWriteEnabled, false)
    assert.equal(disabled.codexDestructiveCommandProtectionEnabled, false)
    assert.equal(disabled.codexIsolatedHomeEnabled, false)
  })

  it('keeps the all-agents-done sound opt-in across normalization', () => {
    assert.equal(normalizeAppSettings({}).allAgentsDoneSoundEnabled, false)
    assert.equal(
      normalizeAppSettings({ allAgentsDoneSoundEnabled: true } as never).allAgentsDoneSoundEnabled,
      true,
    )
  })

  it('keeps the workspace-done sound opt-in across normalization', () => {
    assert.equal(normalizeAppSettings({}).workspaceDoneSoundEnabled, false)
    assert.equal(
      normalizeAppSettings({ workspaceDoneSoundEnabled: true } as never).workspaceDoneSoundEnabled,
      true,
    )
  })

  it('normalizes the all-agents-done sound volume independently', () => {
    assert.equal(normalizeAppSettings({}).allAgentsDoneSoundVolume, 0.7)
    assert.equal(
      normalizeAppSettings({ allAgentsDoneSoundVolume: 0.35 } as never).allAgentsDoneSoundVolume,
      0.35,
    )
    assert.equal(
      normalizeAppSettings({ allAgentsDoneSoundVolume: 2 } as never).allAgentsDoneSoundVolume,
      1,
    )
  })

  it('normalizes the workspace-done sound volume independently', () => {
    assert.equal(normalizeAppSettings({}).workspaceDoneSoundVolume, 0.7)
    assert.equal(
      normalizeAppSettings({ workspaceDoneSoundVolume: 0.25 } as never).workspaceDoneSoundVolume,
      0.25,
    )
    assert.equal(
      normalizeAppSettings({ workspaceDoneSoundVolume: -1 } as never).workspaceDoneSoundVolume,
      0,
    )
  })

  it('normalizes the system prompt with the built-in default fallback', () => {
    assert.equal(createDefaultSettings().systemPrompt, defaultSystemPrompt)
    assert.equal(normalizeAppSettings({}).systemPrompt, defaultSystemPrompt)
    assert.equal(normalizeAppSettings({ systemPrompt: '' }).systemPrompt, defaultSystemPrompt)
    assert.equal(
      normalizeAppSettings({ systemPrompt: '  Always verify before claiming success.  ' }).systemPrompt,
      '  Always verify before claiming success.  ',
    )
  })

  it('keeps names consistent across model filters for multiple legacy quick messages', () => {
    const old = normalizeAppSettings({ language: 'zh-CN', reflectionEnabled: true, reflectionRules: [
      { id: 'x', modelMatch: 'claude', prompt: 'review' },
      { id: 'y', modelMatch: 'gpt', prompt: 'check' },
    ] })
    assert.deepEqual(old.reflectionRules?.map(rule => rule.name), ['反思 1', '反思 2'])
    assert.equal(old.autoReflectionId, 'x')
    assert.deepEqual(normalizeAppSettings(old).reflectionRules, old.reflectionRules)
  })

  it('keeps named quick messages and the automatic selection through schema and restore', () => {
    const reflectionRules = [
      { id: 'a', name: 'Review', modelMatch: 'gpt', prompt: 'check' },
      { id: 'b', name: 'Summary', modelMatch: 'gpt', prompt: 'sum' },
    ]
    const saved = normalizeAppSettings(appSettingsSchema.parse({ reflectionEnabled: true, reflectionRules, autoReflectionId: 'b' }))
    assert.deepEqual(saved.reflectionRules, reflectionRules)
    assert.equal(saved.autoReflectionId, 'b')
    assert.equal(normalizeAppSettings({ ...saved, reflectionRules: reflectionRules.slice(0, 1) }).reflectionEnabled, false)
  })

  it('keeps model prompt rules empty by default and trims valid saved rules', () => {
    assert.equal(normalizeAppSettings({}).reflectionEnabled, false)
    for (const mode of [false, 'manual', true] as const) {
      const parsed = appSettingsSchema.parse({ reflectionEnabled: mode })
      assert.equal(normalizeAppSettings(parsed).reflectionEnabled, mode)
    }
    assert.equal(createDefaultSettings().reflectionRules?.[0]?.modelMatch, 'gpt')
    assert.deepEqual(normalizeAppSettings({ reflectionRules: [
      { id: 'a', modelMatch: ' GPT ', prompt: ' review ' },
      { id: 'b', modelMatch: '', prompt: 'ignore' },
    ] }).reflectionRules, [{ id: 'a', modelMatch: 'GPT', prompt: 'review' }])
    assert.deepEqual(createDefaultSettings().modelPromptRules, [])
    assert.deepEqual(normalizeAppSettings({}).modelPromptRules, [])
    assert.deepEqual(
      normalizeAppSettings({
        modelPromptRules: [
          {
            id: 'rule-claude',
            modelMatch: '  claude  ',
            prompt: '  Use concise review bullets.  ',
          },
          {
            id: 'rule-empty',
            modelMatch: '   ',
            prompt: 'Should be ignored.',
          },
        ],
      }).modelPromptRules,
      [
        {
          id: 'rule-claude',
          modelMatch: 'claude',
          prompt: 'Use concise review bullets.',
        },
      ],
    )
  })

  it('exposes the default quick tool cards, keeps optional ambience cards opt-in, and leaves archived brainstorm hidden', () => {
    const defaults = createDefaultSettings()

    assert.deepEqual(getAvailableQuickToolModels(defaults), [
      GIT_TOOL_MODEL,
      FILETREE_TOOL_MODEL,
      STICKYNOTE_TOOL_MODEL,
      AUTOMATIONBOARD_TOOL_MODEL,
      STATS_TOOL_MODEL,
    ])
    assert.deepEqual(
      getAvailableQuickToolModels(
        normalizeAppSettings({
          gitCardEnabled: false,
          automationBoardCardEnabled: true,
          brainstormCardEnabled: true,
          experimentalWeatherEnabled: true,
          experimentalMusicEnabled: true,
        }),
      ),
      [
        FILETREE_TOOL_MODEL,
        STICKYNOTE_TOOL_MODEL,
        AUTOMATIONBOARD_TOOL_MODEL,
        STATS_TOOL_MODEL,
        WEATHER_TOOL_MODEL,
        MUSIC_TOOL_MODEL,
      ],
    )
  })

  it('hides ambience quick tool cards once an ambience tool card is already open', () => {
    const settings = normalizeAppSettings({
      experimentalWeatherEnabled: true,
      experimentalMusicEnabled: true,
      experimentalWhiteNoiseEnabled: true,
    })
    const chatCard = createCard('Chat', undefined, 'codex', DEFAULT_CODEX_MODEL, undefined, 'en')
    const weatherCard = createCard('Weather', undefined, 'codex', WEATHER_TOOL_MODEL, undefined, 'en')
    const column = createColumn({
      cards: {
        [chatCard.id]: chatCard,
        [weatherCard.id]: weatherCard,
      },
      layout: {
        type: 'pane',
        id: 'pane-ambience',
        tabs: [chatCard.id, weatherCard.id],
        activeTabId: chatCard.id,
      },
    }, 'en')

    assert.deepEqual(getAvailableQuickToolModels(settings, [column]), [
      GIT_TOOL_MODEL,
      FILETREE_TOOL_MODEL,
      STICKYNOTE_TOOL_MODEL,
      AUTOMATIONBOARD_TOOL_MODEL,
      STATS_TOOL_MODEL,
    ])
  })

  it('returns a stable quick tool array when column churn does not change availability', () => {
    const settings = normalizeAppSettings({
      experimentalWeatherEnabled: true,
      experimentalMusicEnabled: true,
      experimentalWhiteNoiseEnabled: true,
    })
    const chatCard = createCard('Chat', undefined, 'codex', DEFAULT_CODEX_MODEL, undefined, 'en')
    const nextChatCard = { ...chatCard, draft: 'still thinking' }
    const layout = {
      type: 'pane' as const,
      id: 'pane-quick-tools',
      tabs: [chatCard.id],
      activeTabId: chatCard.id,
    }
    const columnsBefore = [createColumn({
      cards: {
        [chatCard.id]: chatCard,
      },
      layout,
    }, 'en')]
    const columnsAfter = [createColumn({
      cards: {
        [nextChatCard.id]: nextChatCard,
      },
      layout,
    }, 'en')]

    const quickToolsBefore = getAvailableQuickToolModels(settings, columnsBefore)
    const quickToolsAfter = getAvailableQuickToolModels(settings, columnsAfter)

    assert.equal(
      quickToolsAfter,
      quickToolsBefore,
      'availability did not change, so callers should be able to reuse the same quick-tool array reference',
    )
  })

  it('converts legacy relative card sizes and keeps modern pixel values', () => {
    assert.equal(normalizeCardSize(40), 380)
    assert.equal(normalizeCardSize(520), 520)
    assert.equal(normalizeCardSize(undefined), 440)
  })

  it('uses a reduced default and minimum height for Git cards', () => {
    assert.equal(getCardDefaultSize(GIT_TOOL_MODEL), 100)
    assert.equal(getCardMinimumSize(GIT_TOOL_MODEL), 1)
    assert.equal(
      normalizeCardSize(80, getCardMinimumSize(GIT_TOOL_MODEL), getCardDefaultSize(GIT_TOOL_MODEL)),
      80,
    )
    assert.equal(createCard('Git', undefined, 'codex', GIT_TOOL_MODEL).size, 100)
    assert.equal(createCard('Git', 80, 'codex', GIT_TOOL_MODEL).size, 80)
  })

  it('uses reduced min/default height for white noise cards (35% smaller)', () => {
    assert.equal(getCardMinimumSize(WHITENOISE_TOOL_MODEL), 208)
    assert.equal(normalizeCardSize(150, getCardMinimumSize(WHITENOISE_TOOL_MODEL)), 208)
    assert.equal(createCard('WhiteNoise', undefined, 'codex', WHITENOISE_TOOL_MODEL).size, 286)
  })

  it('normalizes persisted column widths and leaves unset columns flexible', () => {
    assert.equal(minColumnWidth, 130)
    assert.equal(normalizeColumnWidth(100), minColumnWidth)
    assert.equal(normalizeColumnWidth(180), 180)
    assert.equal(normalizeColumnWidth(520.4), 520)
    assert.equal(normalizeColumnWidth(undefined), undefined)
  })

  it('keeps the workspace column CSS minimum in sync with the persisted width minimum', () => {
    const css = readFileSync(fileURLToPath(new URL('../src/index.css', import.meta.url)), 'utf8')
    const rule = css.match(/\n\.workspace-column\s*\{[^}]*\}/)

    assert.ok(rule, 'workspace column CSS rule should exist')
    assert.match(rule[0], new RegExp(`min-width:\\s*${minColumnWidth}px`))
  })

  it('builds compact chat titles from prompts', () => {
    assert.equal(titleFromPrompt('   hello   chill   vibe   '), 'hello chill vibe')
    assert.equal(titleFromPrompt('x'.repeat(80)), `${'x'.repeat(38)}...`)
    assert.equal(titleFromPrompt('   ', 'Fallback title'), 'Fallback title')
    assert.equal(
      titleFromPrompt('<command-name>/cost</command-name> <command-message>cost</command-message>'),
      '/cost cost',
    )
  })

  it('creates empty titles before a prompt arrives', () => {
    const zhState = createDefaultState('', 'zh-CN')
    const enState = createDefaultState('', 'en')

    assert.deepEqual(
      zhState.columns.flatMap((column) => Object.values(column.cards).map((card) => card.title)),
      ['', '', ''],
    )
    assert.deepEqual(
      enState.columns.flatMap((column) => Object.values(column.cards).map((card) => card.title)),
      ['', '', ''],
    )
  })

  it('creates each workspace as a single pane whose tabs point into the flat card map', () => {
    const state = createDefaultState('D:/repo')

    for (const column of state.columns) {
      const pane = column.layout as PaneNode
      assert.equal(pane.type, 'pane')
      assert.deepEqual(pane.tabs, Object.keys(column.cards))
      assert.equal(pane.activeTabId, pane.tabs[0] ?? '')
      assert.ok(pane.tabs.every((tabId) => tabId in column.cards))
    }
  })

  it('keys every default card map entry by the underlying card id', () => {
    const state = createDefaultState('D:/repo')

    for (const column of state.columns) {
      assert.deepEqual(
        Object.entries(column.cards).map(([cardId, card]) => cardId === card.id),
        Object.keys(column.cards).map(() => true),
      )
    }
  })
})

describe('archiveCardToHistory usage totals', () => {
  const usageMessage = (id: string, meta: Record<string, string>) => ({
    id,
    role: 'assistant' as const,
    content: 'answer',
    createdAt: new Date(2026, 7, 16, 12, 0, 0, 0).toISOString(),
    meta,
  })

  const archivableCard = (messages: ReturnType<typeof usageMessage>[]) => ({
    ...createCard('Archived Chat', undefined, 'codex', DEFAULT_CODEX_MODEL),
    title: 'Archived Chat',
    messages,
  })

  it('folds every turn usage into the entry so archiving does not lose the numbers', () => {
    const entries = archiveCardToHistory(
      [],
      archivableCard([
        usageMessage('m-1', {
          turnUsageUsed: '12000',
          turnUsageSize: '200000',
          turnUsageInput: '9000',
          turnUsageOutput: '3000',
          turnUsageCacheRead: '500',
          turnUsageCacheCreation: '250',
          turnUsageCostUsd: '0.12',
        }),
        usageMessage('m-2', {
          turnUsageUsed: '45000',
          turnUsageSize: '200000',
          turnUsageInput: '40000',
          turnUsageOutput: '5000',
        }),
        usageMessage('m-3', {}),
      ]),
      'D:/repo/one',
    )

    assert.equal(entries.length, 1)
    const totals = entries[0]?.usageTotals
    assert.ok(totals, 'archived entry should carry usage totals')
    assert.equal(totals?.turns, 2)
    assert.equal(totals?.input, 49000)
    assert.equal(totals?.output, 8000)
    assert.equal(totals?.cacheRead, 500)
    assert.equal(totals?.cacheCreation, 250)
    assert.equal(totals?.peakUsed, 45000)
    assert.equal(totals?.peakSize, 200000)
    assert.ok(Math.abs((totals?.costUsd ?? 0) - 0.12) < 1e-9)
  })

  it('leaves usage totals unset when no turn ever reported usage', () => {
    const entries = archiveCardToHistory(
      [],
      archivableCard([usageMessage('m-1', { turnStopReason: 'end_turn' })]),
      'D:/repo/one',
    )

    assert.equal(entries.length, 1)
    assert.equal(entries[0]?.usageTotals, undefined)
  })
})

// 官方会员登录配置没有 key；归一化若丢掉 authMode，重启后它会变成一条空 key 的普通配置，
// 会员登录静默失效、回落全局中转站（docs/specs/cli-official-login-profile）。
it('normalizeAppSettings keeps the cli-login auth mode on provider profiles', () => {
  const settings = normalizeAppSettings({
    cliRoutingEnabled: true,
    providerProfiles: {
      claude: {
        activeProfileId: 'login',
        profiles: [
          { id: 'login', name: '官方会员登录', apiKey: '', baseUrl: '', authMode: 'cli-login' },
          { id: 'relay', name: 'Relay', apiKey: 'sk-relay', baseUrl: '' },
        ],
      },
      codex: { activeProfileId: '', profiles: [] },
      gemini: { activeProfileId: '', profiles: [] },
    },
  })

  assert.equal(settings.providerProfiles.claude.profiles[0]?.authMode, 'cli-login')
  assert.equal(settings.providerProfiles.claude.profiles[1]?.authMode, undefined)
  assert.equal(settings.providerProfiles.claude.activeProfileId, 'login')
})

describe('archiveCardToHistory pending wake messages', () => {
  const baseCard = () => ({
    ...createCard('Wake Chat', undefined, 'codex', DEFAULT_CODEX_MODEL),
    title: 'Wake Chat',
  })

  it('keeps queued wake-timer prompts on the archived entry even when the card has no messages', () => {
    const entries = archiveCardToHistory(
      [],
      {
        ...baseCard(),
        wakeTimerQueuedSends: [
          { id: 'q1', prompt: '等构建完再跑回归', attachments: [] },
          { id: 'q2', prompt: '顺便看下日志', attachments: [] },
        ],
      },
      'D:/Git/demo',
    )

    assert.equal(entries.length, 1)
    assert.equal(entries[0].pendingWake?.prompt, '等构建完再跑回归\n\n顺便看下日志')
  })

  it('does not add pendingWake when nothing is queued', () => {
    const entries = archiveCardToHistory([], { ...baseCard(), messages: [
      { id: 'm1', role: 'user' as const, content: 'hi', createdAt: new Date().toISOString() },
    ] }, 'D:/Git/demo')

    assert.equal(entries[0].pendingWake, undefined)
  })
})

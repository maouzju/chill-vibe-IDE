import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { createCard, createDefaultSettings, getPreferredReasoningEffort } from '../shared/default-state.ts'
import { chatCardSchema, chatRequestSchema } from '../shared/schema.ts'
import {
  getDefaultReasoningEffortForModel,
  getReasoningOptions,
  getReasoningOptionsForModel,
  getReasoningShortLabel,
  isClaudeAlwaysThinkingModel,
  normalizeReasoningEffort,
  normalizeReasoningEffortForModel,
  shouldEnableThinkingForDepthChange,
  stepReasoningEffort,
  toClaudeEffortFlagValue,
  toCodexEffortValue,
  toGeminiThinkingConfig,
} from '../shared/reasoning.ts'

describe('reasoning helpers', () => {
  it('defaults new Codex cards to the official balanced reasoning effort', () => {
    assert.equal(createCard(undefined, undefined, 'codex').reasoningEffort, 'medium')
    assert.equal(createCard(undefined, undefined, 'claude').reasoningEffort, 'max')
  })

  it('lists provider-specific reasoning options with full Claude tiers plus ultracode', () => {
    assert.deepEqual(
      getReasoningOptions('codex').map((option) => option.value),
      ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'],
    )
    assert.deepEqual(
      getReasoningOptions('claude').map((option) => option.value),
      ['auto', 'low', 'medium', 'high', 'xhigh', 'max', 'ultracode'],
    )
  })

  it('normalizes empty and cross-provider effort values', () => {
    assert.equal(normalizeReasoningEffort('codex', ''), 'medium')
    assert.equal(normalizeReasoningEffort('codex', 'max'), 'max')
    // xhigh is now a real, distinct Claude tier (no longer aliased to max).
    assert.equal(normalizeReasoningEffort('claude', 'xhigh'), 'xhigh')
    assert.equal(normalizeReasoningEffort('claude', 'unknown'), 'max')
  })

  it('keeps provider-specific top-level orchestration names distinct', () => {
    assert.equal(normalizeReasoningEffort('claude', 'ultracode'), 'ultracode')
    assert.equal(normalizeReasoningEffort('codex', 'ultra'), 'ultra')
    assert.equal(normalizeReasoningEffort('codex', 'ultracode'), 'ultra')
  })

  it('normalizes unsupported Codex auto to the default while keeping Claude auto', () => {
    assert.equal(normalizeReasoningEffort('codex', 'auto'), 'medium')
    assert.equal(normalizeReasoningEffort('claude', 'auto'), 'auto')
  })

  it('keeps schema fallbacks provider-neutral while createCard applies model defaults', () => {
    assert.equal(
      chatCardSchema.parse({
        id: 'card-1',
        title: '',
        status: 'idle',
        messages: [],
      }).reasoningEffort,
      'max',
    )
    assert.equal(
      chatRequestSchema.parse({
        provider: 'codex',
        workspacePath: 'D:/repo',
        prompt: 'hello',
      }).reasoningEffort,
      'max',
    )
  })

  it('includes localized label for supported auto option only', () => {
    const codexZh = getReasoningOptions('codex', 'zh-CN')
    const claudeEn = getReasoningOptions('claude', 'en')
    assert.equal(codexZh.find((o) => o.value === 'auto'), undefined)
    assert.equal(claudeEn.find((o) => o.value === 'auto')?.label, 'Auto')
  })

  it('identifies Fable ids and aliases as always-thinking models across generations', () => {
    // 判定不带代际号：新一代 Fable 上线时不能靠改这里才生效（见 shared/models.ts）。
    assert.equal(isClaudeAlwaysThinkingModel('claude-fable-5-1'), true)
    assert.equal(isClaudeAlwaysThinkingModel('claude-fable-5'), true)
    assert.equal(isClaudeAlwaysThinkingModel('fable'), true)
    assert.equal(isClaudeAlwaysThinkingModel('fable-5.1'), true)
    assert.equal(isClaudeAlwaysThinkingModel('fable-5'), true)
    assert.equal(isClaudeAlwaysThinkingModel('claude-opus-4-8'), false)
    assert.equal(isClaudeAlwaysThinkingModel(''), false)
    assert.equal(isClaudeAlwaysThinkingModel(undefined), false)
  })

  it('Sonnet 5.6 supports automatic effort without allowing thinking to be disabled', () => {
    for (const id of ['sonnet','sonnet-5.6','claude-sonnet-5-6','claude-sonnet-5-6[1m]']) {
      assert.equal(isClaudeAlwaysThinkingModel(id), true)
      assert.equal(toClaudeEffortFlagValue(id,'auto',false), null)
      assert.equal(toClaudeEffortFlagValue(id,'high',true), 'high')
    }
    assert.equal(isClaudeAlwaysThinkingModel('claude-sonnet-5-5'), false)
  })

  it('Opus 5.6 always thinks but still supports automatic effort and the Opus default', () => {
    assert.equal(isClaudeAlwaysThinkingModel('claude-opus-5-6'), true)
    assert.equal(getDefaultReasoningEffortForModel('claude','claude-opus-5-6'), 'max')
    assert.equal(toClaudeEffortFlagValue('claude-opus-5-6','auto',false), null)
    assert.equal(toClaudeEffortFlagValue('claude-opus-5-6','xhigh',true), 'xhigh')
    assert.equal(normalizeReasoningEffortForModel('claude','claude-opus-5-6','auto'), 'auto')
  })

  it('defaults Fable to high while other models keep their provider default', () => {
    // Fable's official default is high; max is prone to overthinking there.
    assert.equal(getDefaultReasoningEffortForModel('claude', 'claude-fable-5-1'), 'high')
    assert.equal(getDefaultReasoningEffortForModel('claude', 'claude-fable-5'), 'high')
    assert.equal(getDefaultReasoningEffortForModel('claude', 'claude-opus-4-8'), 'max')
    assert.equal(getDefaultReasoningEffortForModel('claude', ''), 'max')
    assert.equal(getDefaultReasoningEffortForModel('codex', 'gpt-5.6-sol'), 'medium')
    assert.equal(getDefaultReasoningEffortForModel('codex', 'gpt-5.5'), 'medium')
  })

  it('hides auto from the Fable tier menu because thinking cannot be turned off', () => {
    assert.deepEqual(
      getReasoningOptionsForModel('claude', 'claude-fable-5-1').map((option) => option.value),
      ['low', 'medium', 'high', 'xhigh', 'max', 'ultracode'],
    )
    assert.deepEqual(
      getReasoningOptionsForModel('claude', 'claude-fable-5').map((option) => option.value),
      ['low', 'medium', 'high', 'xhigh', 'max', 'ultracode'],
    )
    assert.deepEqual(
      getReasoningOptionsForModel('claude', 'claude-opus-4-8').map((option) => option.value),
      ['auto', 'low', 'medium', 'high', 'xhigh', 'max', 'ultracode'],
    )
    assert.deepEqual(
      getReasoningOptionsForModel('codex', 'gpt-6.3-astra').map((option) => option.value),
      ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'],
    )
    assert.deepEqual(
      getReasoningOptionsForModel('codex', 'gpt-6.1-sol').map((option) => option.value),
      ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'],
    )
    assert.deepEqual(
      getReasoningOptionsForModel('codex', 'gpt-5.6-sol').map((option) => option.value),
      ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'],
    )
    assert.deepEqual(
      getReasoningOptionsForModel('codex', 'gpt-5.6-terra').map((option) => option.value),
      ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'],
    )
    assert.deepEqual(
      getReasoningOptionsForModel('codex', 'gpt-5.6-luna').map((option) => option.value),
      ['low', 'medium', 'high', 'xhigh', 'max'],
    )
    // Codex CLI 0.156.1 spawn_agent 目录：gpt-6-sol 顶到 ultra、gpt-6-luna 顶到 max
    assert.deepEqual(
      getReasoningOptionsForModel('codex', 'gpt-6-sol').map((option) => option.value),
      ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'],
    )
    assert.deepEqual(
      getReasoningOptionsForModel('codex', 'gpt-6-luna').map((option) => option.value),
      ['low', 'medium', 'high', 'xhigh', 'max'],
    )
    assert.deepEqual(
      getReasoningOptionsForModel('codex', 'gpt-5.5').map((option) => option.value),
      ['low', 'medium', 'high', 'xhigh'],
    )
  })

  it('clamps saved Codex 5.6 tiers to each model capability', () => {
    assert.equal(normalizeReasoningEffortForModel('codex', 'gpt-6.3-astra', 'ultra'), 'ultra')
    assert.equal(normalizeReasoningEffortForModel('codex', 'gpt-6-astra', 'max'), 'max')
    assert.equal(normalizeReasoningEffortForModel('codex', 'gpt-5.6-sol', 'ultra'), 'ultra')
    assert.equal(normalizeReasoningEffortForModel('codex', 'gpt-5.6-terra', 'max'), 'max')
    assert.equal(normalizeReasoningEffortForModel('codex', 'gpt-5.6-luna', 'ultra'), 'max')
    assert.equal(normalizeReasoningEffortForModel('codex', 'gpt-5.5', 'max'), 'xhigh')
  })

  it('normalizes persisted auto and empty tiers to high on Fable', () => {
    assert.equal(normalizeReasoningEffortForModel('claude', 'claude-fable-5-1', 'auto'), 'high')
    assert.equal(normalizeReasoningEffortForModel('claude', 'claude-fable-5-1', ''), 'high')
    assert.equal(normalizeReasoningEffortForModel('claude', 'claude-fable-5', 'auto'), 'high')
    assert.equal(normalizeReasoningEffortForModel('claude', 'claude-fable-5', ''), 'high')
    assert.equal(normalizeReasoningEffortForModel('claude', 'claude-fable-5', 'max'), 'max')
    assert.equal(normalizeReasoningEffortForModel('claude', 'claude-opus-4-8', 'auto'), 'auto')
    assert.equal(normalizeReasoningEffortForModel('claude', 'claude-opus-4-8', ''), 'max')
  })

  it('never emits an --effort value the CLI rejects', () => {
    // 症状：选「自动」或关掉思考后，Claude CLI 每轮都打
    //   Warning: Unknown --effort value 'none' — ignoring it and using the default effort.
    // 两档因此双双失效，用户的档位选择被静默丢弃。
    // 根因：`none` 是本仓库自造的值。2026-08-13 实测 `claude --effort none` 与
    // `claude --effort bogus` 输出完全相同的警告并同样回落默认档；`claude --help`
    // 只承认 low/medium/high/xhigh/max，且 CLI 没有任何关闭思考的开关。
    // 为什么不能继续传 none：它与拼错的值完全等价，等于没传。auto 改为省略 flag
    // （null）才是真正的「跟随 CLI 默认」；关思考改为 low —— 合法值里唯一忠实于
    // 「别想太多」意图的档，省略 flag 会让默认档反而更深，背离用户的选择。
    const CLI_ACCEPTED = new Set(['low', 'medium', 'high', 'xhigh', 'max'])

    // auto = 跟随 CLI 默认 → 必须省略 flag，而不是传一个 CLI 不认的假值
    assert.equal(toClaudeEffortFlagValue('claude-opus-5', 'auto', false), null)
    // 关闭思考 → 合法值里的最低档
    assert.equal(toClaudeEffortFlagValue('claude-opus-5', 'max', true), 'low')
    // 明确选择的档位原样透传；ultracode 仍走 xhigh + settings 开关
    assert.equal(toClaudeEffortFlagValue('claude-opus-5', 'max', false), 'max')
    assert.equal(toClaudeEffortFlagValue('claude-opus-5', 'ultracode', false), 'xhigh')
    assert.equal(toClaudeEffortFlagValue('claude-opus-4-8', 'auto', false), null)
    assert.equal(toClaudeEffortFlagValue('claude-opus-4-8', 'max', true), 'low')

    // Fable 5 关不掉思考：auto 与关思考都退回它的 high 默认（本次改动不影响）
    assert.equal(toClaudeEffortFlagValue('claude-fable-5', 'auto', false), 'high')
    assert.equal(toClaudeEffortFlagValue('claude-fable-5', 'max', true), 'high')
    assert.equal(toClaudeEffortFlagValue('claude-fable-5', 'ultracode', false), 'xhigh')
    assert.equal(toClaudeEffortFlagValue('claude-fable-5', 'xhigh', false), 'xhigh')

    // 守卫：穷举档位 × 思考开关 × 模型，产出要么省略、要么是 CLI 真正接受的值。
    // 这条断言的全部意义就是让任何新的自造值（none / auto / ultracode …）当场变红。
    for (const model of ['claude-opus-5', 'claude-opus-4-8', 'claude-fable-5']) {
      for (const option of getReasoningOptions('claude')) {
        for (const thinkingDisabled of [true, false]) {
          const flag = toClaudeEffortFlagValue(model, option.value, thinkingDisabled)
          if (flag !== null) {
            assert.ok(
              CLI_ACCEPTED.has(flag),
              `${model} / ${option.value} / thinkingDisabled=${thinkingDisabled} produced --effort ${flag}, which the CLI rejects`,
            )
          }
        }
      }
    }
  })

  it('prefers the Fable 5 high default when no tier was remembered for it', () => {
    const settings = createDefaultSettings()
    assert.equal(getPreferredReasoningEffort(settings, 'claude', 'claude-fable-5'), 'high')
    assert.equal(getPreferredReasoningEffort(settings, 'claude', 'claude-opus-4-8'), 'max')
  })

  it('defaults Astra to low without changing saved efforts or other model defaults', () => {
    assert.equal(getDefaultReasoningEffortForModel('codex', 'gpt-6.3-astra'), 'low')
    assert.equal(createCard(undefined, undefined, 'codex', 'gpt-6.3-astra').reasoningEffort, 'low')
    assert.equal(getPreferredReasoningEffort(createDefaultSettings(), 'codex', 'gpt-6.3-astra'), 'low')
    assert.equal(normalizeReasoningEffortForModel('codex', 'gpt-6-astra', 'medium'), 'medium')
    assert.equal(normalizeReasoningEffortForModel('codex', ' GPT-6-ASTRA ', ''), 'low')
  })

  // 症状（2026-09-30 真实中转站探针）：gpt-6.1-sol + effort=none → 整轮 400
  //   `gpt-6.1-sol does not support reasoning effort 'none'`；同一探针换 gpt-6-sol / gpt-6-luna 则正常。
  // 所以「不收 none」是逐型号性质，判定只能来自 shared/models.ts 的单一谓词，不能在出口各写一份名单。
  it('treats GPT-6.1 Sol like Astra: default low, six tiers, no none', () => {
    assert.equal(getDefaultReasoningEffortForModel('codex', 'gpt-6.1-sol'), 'low')
    assert.equal(createCard(undefined, undefined, 'codex', 'gpt-6.1-sol').reasoningEffort, 'low')
    assert.equal(getPreferredReasoningEffort(createDefaultSettings(), 'codex', 'gpt-6.1-sol'), 'low')
    assert.equal(normalizeReasoningEffortForModel('codex', 'gpt-6.1-sol', 'ultra'), 'ultra')
    assert.equal(normalizeReasoningEffortForModel('codex', ' GPT-6.1-SOL ', ''), 'low')
    assert.equal(normalizeReasoningEffortForModel('codex', 'gpt-6.1-sol', 'medium'), 'medium')
    // 相邻代际不受牵连：GPT-6 Sol 仍是 provider 默认 medium，且接受 none。
    assert.equal(getDefaultReasoningEffortForModel('codex', 'gpt-6-sol'), 'medium')
    assert.equal(getDefaultReasoningEffortForModel('codex', 'gpt-6-luna'), 'medium')
  })

  it('maps thinking-off to low for models that reject none and keeps none elsewhere', () => {
    for (const model of ['gpt-6-astra', 'gpt-6.1-sol', 'gpt-6.3-astra', ' GPT-6.1-Sol ']) {
      assert.equal(toCodexEffortValue(model, 'max', false), 'low', `${model} must never receive none`)
      assert.equal(toCodexEffortValue(model, 'ultra', true), 'ultra')
      assert.equal(toCodexEffortValue(model, '', true), 'low')
    }
    for (const model of ['gpt-6-sol', 'gpt-6-luna', 'gpt-5.6-sol', 'gpt-5.5', '', undefined]) {
      assert.equal(toCodexEffortValue(model, 'max', false), 'none', `${String(model)} keeps none`)
    }
  })

  it('creates Fable 5 cards with the high default tier', () => {
    assert.equal(
      createCard(undefined, undefined, 'claude', 'claude-fable-5').reasoningEffort,
      'high',
    )
    // The default Claude model (Opus) keeps its max default.
    assert.equal(createCard(undefined, undefined, 'claude').reasoningEffort, 'max')
  })

  it('gives xhigh, max and ultracode distinct Claude labels', () => {
    const en = getReasoningOptions('claude', 'en')
    const zh = getReasoningOptions('claude', 'zh-CN')
    const labelOf = (opts: typeof en, value: string) => opts.find((o) => o.value === value)?.label
    // The three top tiers must be visually distinguishable, not all "Max".
    assert.notEqual(labelOf(en, 'xhigh'), labelOf(en, 'max'))
    assert.notEqual(labelOf(en, 'max'), labelOf(en, 'ultracode'))
    assert.notEqual(labelOf(en, 'xhigh'), labelOf(en, 'ultracode'))
    assert.notEqual(labelOf(zh, 'xhigh'), labelOf(zh, 'max'))
    assert.notEqual(labelOf(zh, 'max'), labelOf(zh, 'ultracode'))
  })

  // 选一个思考深度就是在说"我要思考"。这条语义有两个渲染点（聊天 composer 与
  // 看板模板面板），必须共用一个出口，否则以后只改一处就是静默漂移。
  it('turns thinking back on when a depth is picked while thinking is off', () => {
    assert.equal(shouldEnableThinkingForDepthChange(false, false), true)
    // 已经开着就不该再翻一次开关（ChatCard 侧是 toggle 语义，多调一次等于关掉）。
    assert.equal(shouldEnableThinkingForDepthChange(true, false), false)
    assert.equal(shouldEnableThinkingForDepthChange(undefined, false), false)
    // 强制思考的模型本来就没有关着的状态，不需要也不该去动它的开关。
    assert.equal(shouldEnableThinkingForDepthChange(false, true), false)
    assert.equal(shouldEnableThinkingForDepthChange(true, true), false)
  })

  // 输入框旋钮悬停滚轮调档：一格一档，到头停住不回绕。
  it('steps the reasoning tier one rung per wheel notch and clamps at both ends', () => {
    const options = getReasoningOptionsForModel('codex', 'gpt-6-luna')
    assert.equal(stepReasoningEffort(options, 'medium', 1), 'high')
    assert.equal(stepReasoningEffort(options, 'medium', -1), 'low')
    assert.equal(stepReasoningEffort(options, 'low', -1), null)
    assert.equal(stepReasoningEffort(options, 'max', 1), null)
    // 当前值不在列表里（存量脏值）时从最近的合法档位起步，而不是卡死。
    assert.equal(stepReasoningEffort(options, 'ultra', -1), 'max')
    // Gemini 有 低/中/高 三档（2026-11-29 起），自动出发向上一格落到「高」。
    assert.equal(stepReasoningEffort(getReasoningOptionsForModel('gemini', ''), 'auto', 1), 'high')
    assert.equal(stepReasoningEffort(getReasoningOptionsForModel('gemini', ''), 'high', 1), null)
    // auto = 跟随 CLI 默认（比 low 深），不能是刻度最左端：滚轮永不进入 auto。
    const claude = getReasoningOptionsForModel('claude', 'claude-opus-5-5')
    assert.equal(stepReasoningEffort(claude, 'low', -1), null)
    assert.equal(stepReasoningEffort(claude, 'auto', 1), 'high')
    assert.equal(stepReasoningEffort(claude, 'auto', -1), 'medium')
    assert.equal(stepReasoningEffort(claude, 'max', 1), 'ultracode')
  })

  it('gives every reasoning tier a distinct 1-2 letter knob code', () => {
    const expected = {
      auto: 'A',
      low: 'L',
      medium: 'M',
      high: 'H',
      xhigh: 'XH',
      max: 'MX',
      ultra: 'U',
      ultracode: 'UC',
    } as const
    for (const [effort, code] of Object.entries(expected)) {
      assert.equal(getReasoningShortLabel(effort as keyof typeof expected), code)
    }
    assert.equal(new Set(Object.values(expected)).size, Object.keys(expected).length)
  })
})

// 症状：Gemini 卡没有思考档位可选（2026-11-29 用户报）。CLI 无档位参数，档位经 settings 覆盖 thinkingConfig；
// 中转站实测 MINIMAL 被拒（400 use low），所以只开 低/中/高。
describe('gemini reasoning tiers', () => {
  it('offers auto/low/medium/high and maps them to thinkingConfig', () => {
    assert.deepEqual(
      getReasoningOptionsForModel('gemini', 'gemini-4-neon').map((option) => option.value),
      ['auto', 'low', 'medium', 'high'],
    )
    assert.equal(normalizeReasoningEffort('gemini', 'xhigh'), 'auto')
    assert.equal(toGeminiThinkingConfig('gemini-4-neon', 'auto'), undefined)
    assert.deepEqual(toGeminiThinkingConfig('gemini-4-neon', 'low'), { thinkingLevel: 'LOW' })
    assert.deepEqual(toGeminiThinkingConfig('gemini-3.8-flash', 'medium'), { thinkingLevel: 'MEDIUM' })
    assert.deepEqual(toGeminiThinkingConfig('gemini-3.1-pro-preview', 'high'), { thinkingLevel: 'HIGH' })
    // 2.x 只认 thinkingBudget。
    assert.deepEqual(toGeminiThinkingConfig('gemini-2.5-pro', 'low'), { thinkingBudget: 1024 })
    assert.deepEqual(toGeminiThinkingConfig('gemini-2.5-flash', 'high'), { thinkingBudget: 24576 })
  })
})

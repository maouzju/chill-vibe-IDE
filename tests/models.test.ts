import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import {
  AUTOMATIONBOARD_TOOL_MODEL,
  BRAINSTORM_TOOL_MODEL,
  DEFAULT_CLAUDE_MODEL,
  DEFAULT_CODEX_MODEL,
  DEFAULT_GIT_AGENT_MODEL,
  FILETREE_TOOL_MODEL,
  GIT_TOOL_MODEL,
  IMAGEEDITOR_TOOL_MODEL,
  MODEL_OPTIONS,
  MUSIC_TOOL_MODEL,
  STATS_TOOL_MODEL,
  buildClaudeAgentAliasModelEnv,
  STICKYNOTE_TOOL_MODEL,
  TEXTEDITOR_TOOL_MODEL,
  WEATHER_TOOL_MODEL,
  WHITENOISE_TOOL_MODEL,
  getModelOptions,
  inferProviderFromModel,
  isBrainstormRequestModelVisible,
  isCodexNoneEffortUnsupportedModel,
  isModelPickerOptionVisible,
  isToolCardModel,
  normalizeModel,
  normalizeStoredModel,
  resolveModelDisplayLabel,
  resolveSlashModel,
  resolveSlashModelInput,
} from '../shared/models.ts'

describe('model helpers', () => {
  it('uses the current GPT-6 defaults for new agent and Git chats', () => {
    assert.equal(DEFAULT_CODEX_MODEL, 'gpt-6-sol')
    assert.equal(DEFAULT_GIT_AGENT_MODEL, 'gpt-6-luna medium')
  })

  it('uses Opus 5.6 as the Claude default', () => {
    assert.equal(DEFAULT_CLAUDE_MODEL, 'claude-opus-5-6')
  })

  it('resolves configured defaults and preserves stored default selections', () => {
    assert.equal(normalizeStoredModel('codex', ''), '')
    assert.equal(normalizeModel('codex', ''), DEFAULT_CODEX_MODEL)
    assert.equal(normalizeModel('codex', 'gpt-4.5'), DEFAULT_CODEX_MODEL)
    assert.equal(normalizeModel('codex', 'gpt-5.4'), 'gpt-5.4')
    assert.equal(normalizeStoredModel('codex', '__dream_tool__'), DEFAULT_CODEX_MODEL)
    assert.equal(normalizeStoredModel('codex', '__spec_tool__'), DEFAULT_CODEX_MODEL)
    assert.equal(normalizeStoredModel('claude', ''), '')
    assert.equal(normalizeModel('claude', ''), DEFAULT_CLAUDE_MODEL)
    assert.equal(normalizeModel('claude', ' claude-opus-4-7 '), 'claude-opus-4-7')
    // Opus 4.8 is still a live model: an explicitly stored value must not be
    // migrated onto the newer default (Pitfall #119).
    assert.equal(normalizeModel('claude', ' claude-opus-4-8 '), 'claude-opus-4-8')
    assert.equal(normalizeModel('claude', ' claude-opus-5 '), 'claude-opus-5')
  })

  it('lists Git tool first among codex model options', () => {
    const codexOptions = getModelOptions('codex')
    assert.equal(codexOptions[0].model, GIT_TOOL_MODEL, 'Git tool option must be first')
  })

  it('lists configured-default entries before provider-specific model options', () => {
    assert.deepEqual(
      getModelOptions('codex').map((option) => option.model),
      [
        GIT_TOOL_MODEL,
        MUSIC_TOOL_MODEL,
        WHITENOISE_TOOL_MODEL,
        WEATHER_TOOL_MODEL,
        STICKYNOTE_TOOL_MODEL,
        FILETREE_TOOL_MODEL,
        BRAINSTORM_TOOL_MODEL,
        TEXTEDITOR_TOOL_MODEL,
        IMAGEEDITOR_TOOL_MODEL,
        AUTOMATIONBOARD_TOOL_MODEL,
        STATS_TOOL_MODEL,
        '',
        'gpt-6.2-sol',
        'gpt-6.3-astra',
        'gpt-6.2-astra',
        'gpt-6.1-sol',
        DEFAULT_CODEX_MODEL,
        'gpt-6-luna',
        'gpt-5.6-sol',
        'gpt-6-astra',
        'gpt-5.6-terra',
        'gpt-5.6-luna',
        'gpt-5.5',
      ],
    )
    assert.deepEqual(
      getModelOptions('claude').map((option) => option.model),
      [
        '',
        'claude-fable-5-2',
        'claude-fable-5-1',
        'claude-fable-5',
        DEFAULT_CLAUDE_MODEL,
        'claude-opus-5-5',
        'claude-opus-5',
        'claude-sonnet-5-6',
        'claude-sonnet-5-5',
        'claude-sonnet-5',
        'claude-sonnet-4-6',
        'claude-haiku-5-5',
        'claude-haiku-4-5-20251001',
      ],
    )
  })

  // Haiku 5.5（2026-10-07，API id 为 claude-haiku-5-5，2026-10-09 实测真实可用）接管裸 `haiku`，
  // Haiku 4.5 下架但精确 id/别名仍可解析，已保存的卡片不被静默改写（Pitfall #119）。
  it('resolves Haiku 5.5 aliases while keeping Haiku 4.5 ids usable', () => {
    assert.equal(resolveSlashModel('claude', 'haiku'), 'claude-haiku-5-5')
    assert.equal(resolveSlashModel('claude', 'haiku-5.5'), 'claude-haiku-5-5')
    assert.equal(resolveSlashModel('claude', 'claude-haiku-5-5'), 'claude-haiku-5-5')
    assert.equal(resolveSlashModel('claude', 'Haiku 5.5'), 'claude-haiku-5-5')
    assert.equal(resolveSlashModel('claude', 'haiku-4.5'), 'claude-haiku-4-5-20251001')
    assert.equal(resolveSlashModel('claude', 'claude-haiku-4-5-20251001'), 'claude-haiku-4-5-20251001')
    assert.equal(normalizeModel('claude', 'claude-haiku-4-5-20251001'), 'claude-haiku-4-5-20251001')
  })

  it('resolves Fable 5.2 and Sonnet 5.6 aliases while keeping stored legacy ids usable', () => {
    // 裸别名跟随最新一代（与官方 `sonnet` 别名语义一致）。
    assert.equal(resolveSlashModel('claude', 'fable'), 'claude-fable-5-2')
    assert.equal(resolveSlashModel('claude', 'fable-5.2'), 'claude-fable-5-2')
    assert.equal(resolveSlashModel('claude', 'claude-fable-5-2'), 'claude-fable-5-2')
    assert.equal(resolveSlashModel('claude', 'fable-5.1'), 'claude-fable-5-1')
    assert.equal(resolveSlashModel('claude', 'claude-fable-5-1'), 'claude-fable-5-1')
    assert.equal(normalizeModel('claude', 'claude-fable-5-1'), 'claude-fable-5-1')
    // 精确的旧别名仍解析到旧 id，已保存的卡片不被静默改写（Pitfall #119）。
    assert.equal(resolveSlashModel('claude', 'fable-5'), 'claude-fable-5')
    assert.equal(resolveSlashModel('claude', 'claude-fable-5'), 'claude-fable-5')
    assert.equal(normalizeModel('claude', 'claude-fable-5'), 'claude-fable-5')
    for (const alias of ['sonnet','sonnet-5.6','sonnet-5-6','Sonnet 5.6','claude-sonnet-5-6']) {
      assert.equal(resolveSlashModel('claude', alias), 'claude-sonnet-5-6')
    }
    assert.equal(normalizeModel('claude', 'claude-sonnet-5-5'), 'claude-sonnet-5-5')
    assert.equal(resolveSlashModel('claude', 'sonnet-5.5'), 'claude-sonnet-5-5')
    assert.equal(resolveSlashModel('claude', 'claude-sonnet-5-5'), 'claude-sonnet-5-5')
    // Sonnet 5 leaves the picker but exact legacy ids stay usable (Pitfall #119).
    assert.equal(resolveSlashModel('claude', 'sonnet-5'), 'claude-sonnet-5')
    assert.equal(resolveSlashModel('claude', 'claude-sonnet-5'), 'claude-sonnet-5')
    assert.equal(normalizeModel('claude', 'claude-sonnet-5'), 'claude-sonnet-5')
    // Retiring the picker entry must not rewrite historical sessions or make
    // an explicit legacy model id impossible to recover.
    assert.equal(resolveSlashModel('claude', 'sonnet-4.6'), 'claude-sonnet-4-6')
    assert.equal(resolveSlashModel('claude', 'claude-sonnet-4-6'), 'claude-sonnet-4-6')
    assert.equal(normalizeModel('claude', 'claude-sonnet-4-6'), 'claude-sonnet-4-6')
  })

  it('resolves GPT-6 Astra aliases; bare astra follows 6.3', () => {
    assert.equal(resolveSlashModel('codex', 'gpt-6-astra'), 'gpt-6-astra')
    assert.equal(resolveSlashModel('codex', 'astra'), 'gpt-6.3-astra')
    for (const alias of ['gpt-6.3-astra', '6.3-astra', 'astra-6.3', 'astra6.3', 'gpt63astra', '6.3']) {
      assert.equal(resolveSlashModel('codex', alias), 'gpt-6.3-astra', alias)
    }
  })

  // GPT-6.2（2026-11-17）：none 不被拒（真实中转站探针），所以不进 none 不支持名单；
  // 裸 sol/6 仍归默认 GPT-6 Sol。下架（2026-12-11）不改变这条已实测行为。
  it('resolves GPT-6.2 aliases and keeps them out of the none-unsupported list', () => {
    for (const alias of ['gpt-6.2-sol', '6.2-sol', 'sol-6.2', 'sol6.2', 'gpt62sol', 'GPT-6.2 Sol']) {
      assert.equal(resolveSlashModel('codex', alias), 'gpt-6.2-sol', alias)
    }
    for (const alias of ['gpt-6.2-astra', '6.2-astra', 'astra-6.2', 'gpt62astra', '6.2']) {
      assert.equal(resolveSlashModel('codex', alias), 'gpt-6.2-astra', alias)
    }
    assert.equal(resolveSlashModel('codex', 'sol'), DEFAULT_CODEX_MODEL)
    assert.equal(isCodexNoneEffortUnsupportedModel('gpt-6.2-sol'), false)
    assert.equal(isCodexNoneEffortUnsupportedModel('gpt-6.2-astra'), false)
    assert.equal(isCodexNoneEffortUnsupportedModel('gpt-6.3-astra'), true)
  })

  // GPT-6.1 Sol（2026-09-29）用显式别名；裸 `sol`/`6` 跟随默认模型 GPT-6 Sol，
  // 否则 `/model sol` 会在用户不知情时换一代（默认模型刻意没动，见 SPEC gpt-6-1-sol-support）。
  it('resolves GPT-6.1 Sol aliases without stealing the bare sol alias', () => {
    for (const alias of ['gpt-6.1-sol', '6.1', '6.1-sol', 'sol-6.1', 'sol6.1', 'gpt61sol', 'GPT-6.1 Sol']) {
      assert.equal(resolveSlashModel('codex', alias), 'gpt-6.1-sol', alias)
    }
    assert.equal(resolveSlashModel('codex', 'sol'), DEFAULT_CODEX_MODEL)
    assert.equal(resolveSlashModel('codex', '6'), DEFAULT_CODEX_MODEL)
    assert.equal(resolveSlashModel('codex', 'gpt-6-sol'), DEFAULT_CODEX_MODEL)
    assert.deepEqual(resolveSlashModelInput('codex', '6.1'), { model: 'gpt-6.1-sol', custom: false })
    assert.equal(DEFAULT_CODEX_MODEL, 'gpt-6-sol')
  })

  it('keeps retired Codex models out of the ordinary model picker', () => {
    assert.deepEqual(
      getModelOptions('codex')
        .filter(isModelPickerOptionVisible)
        .map((option) => option.model),
      ['', 'gpt-6.2-sol', 'gpt-6.3-astra', 'gpt-6-luna'],
    )
    for (const model of ['gpt-6-sol', 'gpt-6.1-sol', 'gpt-6-astra', 'gpt-6.2-astra', 'gpt-5.6-sol', 'gpt-5.6-terra', 'gpt-5.6-luna', 'gpt-5.5']) {
      const option = MODEL_OPTIONS.find((candidate) => candidate.model === model)
      assert.ok(option, `${model} must remain in the catalog for legacy compatibility`)
      assert.equal(isModelPickerOptionVisible(option), false, `${model} must stay out of the picker`)
    }
  })

  // Astra 与 6.1 Sol 共享「不收 none / 不收 personality」的性质，判定必须来自同一个谓词。
  it('recognizes the models that reject none from a single predicate', () => {
    for (const model of ['gpt-6-astra', 'gpt-6.1-sol', 'gpt-6.3-astra', ' GPT-6.1-Sol ']) {
      assert.equal(isCodexNoneEffortUnsupportedModel(model), true, model)
    }
    for (const model of ['gpt-6-sol', 'gpt-6-luna', 'gpt-5.6-sol', 'gpt-5.5', 'gpt-6.1-sol-openai-compact', '', null, undefined]) {
      assert.equal(isCodexNoneEffortUnsupportedModel(model), false, String(model))
    }
  })

  // 头脑风暴的请求模型选单曾另抄一份「排掉工具卡」的过滤，漏掉 hiddenFromPicker，
  // 于是已下架的型号只在普通选择器里消失，在这里仍然可选。
  it('keeps retired models out of the brainstorm request model picker too', () => {
    const visible = MODEL_OPTIONS.filter(isBrainstormRequestModelVisible).map((option) => option.model)

    for (const model of ['gpt-6-sol', 'gpt-5.6-sol', 'gpt-5.6-terra', 'gpt-5.6-luna', 'gpt-5.5']) {
      assert.equal(visible.includes(model), false, `${model} must stay out of the brainstorm picker`)
      assert.equal(normalizeStoredModel('codex', model), model, `${model} stored cards must remain unchanged`)
      assert.equal(resolveSlashModel('codex', model), model, `${model} explicit commands must remain usable`)
    }
    assert.equal(visible.includes('claude-fable-5'), false)
    assert.equal(visible.includes('claude-sonnet-4-6'), false)
    assert.equal(visible.includes('claude-fable-5-1'), false)
    assert.equal(visible.includes('claude-fable-5-2'), true)
    assert.equal(visible.includes('gpt-6.3-astra'), true)
    assert.equal(visible.includes('gpt-6.2-astra'), false)
    assert.equal(visible.includes('gpt-6-astra'), false)
    // 与普通选择器的唯一差别：头脑风暴请求必须指名具体模型，没有「用默认模型」项。
    assert.equal(visible.includes(''), false)
    assert.equal(visible.includes(GIT_TOOL_MODEL), false)
  })

  it('keeps retired Sonnet 4.6, Fable 5 and Haiku 4.5 out of the ordinary model picker', () => {
    assert.deepEqual(
      getModelOptions('claude')
        .filter(isModelPickerOptionVisible)
        .map((option) => option.model),
      ['', 'claude-fable-5-2', DEFAULT_CLAUDE_MODEL, 'claude-sonnet-5-6', 'claude-haiku-5-5'],
    )
  })

  // 症状（2026-09-29 实测 CLI 2.1.280）：Sonnet 5.5 已发布，但 CLI 自带的 `sonnet` 别名仍解析到
  //   claude-sonnet-5；子 agent 的 Agent 工具只收别名，提示词却按目录宣称 sonnet = Sonnet 5.5。
  // 所以别名落点必须由同一份目录经 ANTHROPIC_DEFAULT_*_MODEL 钉给 CLI。
  it('pins every Claude Agent-tool alias to the newest visible catalog model', () => {
    assert.deepEqual(buildClaudeAgentAliasModelEnv(), {
      ANTHROPIC_DEFAULT_HAIKU_MODEL: 'claude-haiku-5-5',
      ANTHROPIC_DEFAULT_SONNET_MODEL: 'claude-sonnet-5-6',
      ANTHROPIC_DEFAULT_OPUS_MODEL: DEFAULT_CLAUDE_MODEL,
      ANTHROPIC_DEFAULT_FABLE_MODEL: 'claude-fable-5-2',
    })
  })

  // 症状（要防的）：打开某张工具卡后，之后新建的每一张卡都变成那张工具卡且一片空白。
  // 根因：新工具模型漏进 TOOL_CARD_MODELS 时，"切到该卡"会被当成用户选了一个真模型，
  //   写进 settings.requestModels / column.model，新建 tab 再原样继承回来（pitfall 263）。
  // 所以每个工具模型都必须同时满足这三条，加一个工具卡就在这里加一行。
  it('treats every tool model as a tool card, not as a real model', () => {
    for (const model of [
      GIT_TOOL_MODEL,
      MUSIC_TOOL_MODEL,
      WHITENOISE_TOOL_MODEL,
      WEATHER_TOOL_MODEL,
      STICKYNOTE_TOOL_MODEL,
      FILETREE_TOOL_MODEL,
      BRAINSTORM_TOOL_MODEL,
      TEXTEDITOR_TOOL_MODEL,
      IMAGEEDITOR_TOOL_MODEL,
      AUTOMATIONBOARD_TOOL_MODEL,
      STATS_TOOL_MODEL,
    ]) {
      assert.equal(isToolCardModel(model), true, `${model} must be in TOOL_CARD_MODELS`)
      assert.equal(isModelPickerOptionVisible({ model }), false, `${model} must stay out of the picker`)
      // 白名单命中是合法的（`/model git` 就该切到 Git 卡）；要防的是它被当成
      // 用户自定义的真模型名，那条路才会把令牌写进 settings/column 造出空壳卡。
      assert.notEqual(
        resolveSlashModelInput('codex', model)?.custom,
        true,
        `/model ${model} must never resolve through the custom path`,
      )
    }
  })

  it('resolves slash-command aliases to canonical model names', () => {
    assert.equal(resolveSlashModel('codex', 'gpt'), '')
    assert.equal(resolveSlashModel('codex', '5.6'), 'gpt-5.6-sol')
    assert.equal(resolveSlashModel('codex', 'terra'), 'gpt-5.6-terra')
    assert.equal(resolveSlashModel('codex', 'luna'), 'gpt-6-luna')
    assert.equal(resolveSlashModel('codex', '5.5'), 'gpt-5.5')
    assert.equal(resolveSlashModel('codex', 'git'), GIT_TOOL_MODEL)
    assert.equal(resolveSlashModel('codex', 'files'), FILETREE_TOOL_MODEL)
    assert.equal(resolveSlashModel('codex', 'brainstorm'), BRAINSTORM_TOOL_MODEL)
    assert.equal(resolveSlashModel('codex', 'ideas'), BRAINSTORM_TOOL_MODEL)
    assert.equal(resolveSlashModel('codex', 'dream'), null)
    assert.equal(resolveSlashModel('codex', 'reflection'), null)
    assert.equal(resolveSlashModel('codex', 'editor'), TEXTEDITOR_TOOL_MODEL)
    assert.equal(resolveSlashModel('codex', 'image'), IMAGEEDITOR_TOOL_MODEL)
    assert.equal(resolveSlashModel('codex', 'spec'), null)
    assert.equal(resolveSlashModel('codex', 'spec-first'), null)
    assert.equal(resolveSlashModel('codex', 'whitenoise'), WHITENOISE_TOOL_MODEL)
    assert.equal(resolveSlashModel('codex', 'ambient'), WHITENOISE_TOOL_MODEL)
    assert.equal(resolveSlashModel('claude', 'claude'), '')
    // Bare "opus" follows the newest Opus tier, the same way bare "sonnet"
    // moved to Sonnet 5.5.
    assert.equal(resolveSlashModel('claude', 'opus'), DEFAULT_CLAUDE_MODEL)
    assert.equal(resolveSlashModel('claude', 'opus 5'), 'claude-opus-5')
    assert.equal(resolveSlashModel('claude', 'claude-opus-5'), 'claude-opus-5')
    assert.equal(resolveSlashModel('claude', 'opus 5.6'), DEFAULT_CLAUDE_MODEL)
    assert.equal(resolveSlashModel('claude', 'opus 5.5'), 'claude-opus-5-5')
    assert.equal(normalizeModel('claude', 'claude-opus-5-5'), 'claude-opus-5-5')
    assert.equal(resolveSlashModel('claude', 'opus 4.8'), null)
    assert.equal(resolveSlashModel('claude', 'claude-opus-4-8'), null)
    assert.equal(resolveSlashModel('claude', 'unknown-model'), null)
  })

  // 症状：2026-08-14 用户的两名同事「很久都用不了 codex」，报错是服务商回的
  //   `unknown provider for model gpt-5.6-sol`——那正是本应用硬编码的默认模型。
  // 根因：内置模型列表是我们维护的几个官方模型，而绝大多数用户接的是中转站，模型名由
  //   服务商决定。旧实现下 `/model gpt-5.4` 被判「未知模型」直接拒掉，下拉里也只有
  //   5.6 三兄弟 + 5.5，于是服务商不上架这几个的用户开箱即死、且无路可走。
  // 为什么不能因为"怕拼错"继续拒：拼错的代价是发出去后服务商报一句错，而拒绝的代价是
  //   这个人永远用不了。两者不对称。
  it('accepts a provider-specific model name that is not in the built-in list', () => {
    assert.deepEqual(resolveSlashModelInput('codex', 'gpt-5.4'), { model: 'gpt-5.4', custom: true })
    assert.deepEqual(resolveSlashModelInput('codex', ' gpt-5-codex '), {
      model: 'gpt-5-codex',
      custom: true,
    })
    assert.deepEqual(resolveSlashModelInput('claude', 'claude-opus-4-8'), {
      model: 'claude-opus-4-8',
      custom: true,
    })
  })

  // 工具卡令牌走的是白名单命中（`/model git` 一直合法，切到 Git 工具卡），自定义那条路
  // 则绝不能产出工具卡模型——否则会造出空壳卡，见 TOOL_CARD_MODELS 上方的注释。
  it('never invents a tool-card model through the custom path', () => {
    assert.deepEqual(resolveSlashModelInput('codex', GIT_TOOL_MODEL), {
      model: GIT_TOOL_MODEL,
      custom: false,
    })
  })

  it('still resolves built-in aliases without flagging them as custom', () => {
    assert.deepEqual(resolveSlashModelInput('codex', 'sol'), {
      model: DEFAULT_CODEX_MODEL,
      custom: false,
    })
    assert.deepEqual(resolveSlashModelInput('codex', 'codex'), { model: '', custom: false })
    assert.deepEqual(resolveSlashModelInput('claude', 'opus'), {
      model: DEFAULT_CLAUDE_MODEL,
      custom: false,
    })
  })

  // 2026-10-17 用户在「Git 卡片 AI 模型」里填 claude-sonnet-5-5，Git 卡仍写死走 Codex。
  it('infers which CLI owns a free-text model name', () => {
    // 目录里的正式 id
    assert.equal(inferProviderFromModel('claude-sonnet-5-5'), 'claude')
    assert.equal(inferProviderFromModel('gpt-6-luna'), 'codex')
    assert.equal(inferProviderFromModel('gemini-3.8-flash'), 'gemini')
    // 目录别名（大小写、首尾空白不敏感）
    assert.equal(inferProviderFromModel(' Sonnet '), 'claude')
    assert.equal(inferProviderFromModel('opus'), 'claude')
    assert.equal(inferProviderFromModel('luna'), 'codex')
    assert.equal(inferProviderFromModel('flash'), 'gemini')
    assert.equal(inferProviderFromModel('claude'), 'claude')
    assert.equal(inferProviderFromModel('gpt'), 'codex')
    // 目录外的中转站 / 自定义名按家族关键字归属
    assert.equal(inferProviderFromModel('anthropic/claude-sonnet-4.5'), 'claude')
    assert.equal(inferProviderFromModel('Claude-Opus-4-1-20250805'), 'claude')
    assert.equal(inferProviderFromModel('gpt-5.4-codex'), 'codex')
    assert.equal(inferProviderFromModel('o3-pro'), 'codex')
    assert.equal(inferProviderFromModel('openai/gpt-4.1'), 'codex')
    assert.equal(inferProviderFromModel('google/gemini-2.5-pro'), 'gemini')
    // 认不出来的交给调用方兜底，不瞎猜
    assert.equal(inferProviderFromModel('deepseek-v3'), null)
    assert.equal(inferProviderFromModel('pro-max'), null)
    assert.equal(inferProviderFromModel('claude-gpt-merge'), null)
    assert.equal(inferProviderFromModel(''), null)
    assert.equal(inferProviderFromModel('   '), null)
    assert.equal(inferProviderFromModel(undefined), null)
    assert.equal(inferProviderFromModel(GIT_TOOL_MODEL), null)
  })

  // 空输入命中的是 `model: ''` 的「跟随配置默认」项，这是既有行为；App.tsx 的 'model'
  // 分支也先用 `!parsed.args` 拦掉了空参数走列表提示，所以这里只钉"形状明显不是模型名"。
  it('refuses input that cannot be a model name', () => {
    assert.equal(resolveSlashModelInput('codex', 'a'), null)
    assert.equal(resolveSlashModelInput('codex', 'model name with spaces'), null)
    assert.equal(resolveSlashModelInput('codex', 'rm -rf /'), null)
    assert.equal(resolveSlashModelInput('codex', 'x'.repeat(200)), null)
  })
})

it('子代理徽章：别名/真实 id 显示具体型号，未知串原样', () => {
  assert.equal(resolveModelDisplayLabel('claude-opus-5-6[1m]'), 'Opus 5.6')
  assert.equal(resolveModelDisplayLabel('claude-opus-5-5[1m]'), 'Opus 5.5')
  assert.equal(resolveModelDisplayLabel('my-custom[1m]'), 'my-custom[1m]')
  assert.equal(resolveModelDisplayLabel('fable'), 'Fable 5.2')
  assert.equal(resolveModelDisplayLabel('claude-fable-5-2'), 'Fable 5.2')
  assert.equal(resolveModelDisplayLabel('haiku'), 'Haiku 5.5')
  assert.equal(resolveModelDisplayLabel('haiku×2 / opus'), 'haiku×2 / opus')
})

import assert from 'node:assert/strict'
import { mkdir, readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { createDefaultSettings, createDefaultState, createLocalModelEntry } from '../shared/default-state.ts'
import { buildLocalModelToken } from '../shared/models.ts'
import { chatRequestSchema, type ChatRequest, type StreamActivity, type StreamErrorEvent } from '../shared/schema.ts'
import { defaultSystemPrompt } from '../shared/system-prompt.ts'
import {
  buildClaudeArgs,
  buildClaudeKeepaliveSignature,
  buildCodexAppServerBaseInstructions,
  buildCodexArgs,
  buildGeminiSystemPrompt,
  buildProviderSystemPrompt,
  isCodexNativeReconnectPlaceholderForTesting,
  launchProviderRun,
  normalizeProviderExitCode,
  resolveCommand,
  setProviderRuntimeSettingsOverride,
  tryInjectProviderTurnMessage,
  tryInterruptProviderTurn,
} from '../server/providers.ts'
import { ClaudeSessionPool } from '../server/claude-session-pool.ts'
import { ChatManager, type StreamEnvelope } from '../server/chat-manager.ts'
import { prependPathEntry, writeNodeEntrypointShim } from './test-shell-helpers.ts'

test('Claude CLI gets the inferred window even before the catalog knows a user model', () => {
  const cliModel = (model: string, env: NodeJS.ProcessEnv = {}) => {
    const args = buildClaudeArgs(createRequest({provider:'claude', model}), [], {env})
    return args[args.indexOf('--model') + 1]
  }
  for (const model of ['claude-opus-5-6', 'claude-opus-6', 'claude-sonnet-5-7', 'gateway-1m']) {
    assert.equal(cliModel(model), model + '[1m]')
    assert.equal(cliModel(model, {CLAUDE_CODE_DISABLE_1M_CONTEXT:'1'}), model)
    assert.equal(cliModel(model + '[1m]', { CLAUDE_CODE_DISABLE_1M_CONTEXT: '1' }), model)
    assert.equal(cliModel(model + '[1M]', { CLAUDE_CODE_MAX_CONTEXT_TOKENS: '64000' }), model)
  }
  for (const model of ['my-opus-6-lite', 'claude-opus-4-1', 'unknown', 'custom[1m]', 'tiny-128k']) {
    assert.equal(cliModel(model), model)
  }
})

const createRequest = (overrides: Partial<ChatRequest> = {}): ChatRequest => ({
  provider: overrides.provider ?? 'codex',
  workspacePath: overrides.workspacePath ?? 'D:/Git/chill-vibe',
  model: overrides.model ?? 'gpt-5.5',
  reasoningEffort: overrides.reasoningEffort ?? 'medium',
  thinkingEnabled: overrides.thinkingEnabled ?? true,
  planMode: overrides.planMode ?? false,
  ultracode: overrides.ultracode,
  persistentMode: overrides.persistentMode,
  streamId: overrides.streamId,
  sessionId: overrides.sessionId,
  repeatLoopRound: overrides.repeatLoopRound,
  language: overrides.language ?? 'zh-CN',
  systemPrompt: overrides.systemPrompt ?? defaultSystemPrompt,
  modelPromptRules: overrides.modelPromptRules ?? [],
  crossProviderSkillReuseEnabled: overrides.crossProviderSkillReuseEnabled ?? true,
  prompt: overrides.prompt ?? '修复这个问题',
  attachments: overrides.attachments ?? [],
  archiveRecall: overrides.archiveRecall,
  sandboxMode: overrides.sandboxMode,
  readOnly: overrides.readOnly,
  approvalPolicy: overrides.approvalPolicy,
  networkAccessEnabled: overrides.networkAccessEnabled,
  agentOutsideWorkspaceWriteEnabled: overrides.agentOutsideWorkspaceWriteEnabled,
  codexDestructiveCommandProtectionEnabled: overrides.codexDestructiveCommandProtectionEnabled,
  codexIsolatedHomeEnabled: overrides.codexIsolatedHomeEnabled,
  personality: (overrides as Partial<ChatRequest> & { personality?: 'none' | 'friendly' | 'pragmatic' }).personality,
  serviceTier: (overrides as Partial<ChatRequest> & { serviceTier?: 'priority' }).serviceTier,
})

test('repeat loop round reaches every system instruction path without replaying prior answers', () => {
  const request = chatRequestSchema.parse({
    ...createRequest({ language: 'zh-CN', prompt: '检查保存' }),
    repeatLoopRound: { run: 4, total: 9, reply: 'PRIVATE_PRIOR_REPLY' },
  })
  const prompts = (r: ChatRequest) => {
    const claude = buildClaudeArgs({ ...r, provider: 'claude', model: 'claude-sonnet-4-6' }, [])
    return [
      buildCodexAppServerBaseInstructions(r),
      buildCodexArgs(r, []).find(arg => arg.startsWith('instructions='))!,
      claude[claude.indexOf('--append-system-prompt') + 1]!,
      buildGeminiSystemPrompt(r),
    ]
  }
  for (const text of prompts(request)) {
    assert.match(text, /第 4 轮，共 9 轮/)
    assert.doesNotMatch(text, /PRIVATE_PRIOR_REPLY/)
  }
  assert.deepEqual(request.repeatLoopRound, { run: 4, total: 9 })
  assert.equal(request.prompt, '检查保存')
  for (const text of prompts({ ...request, language: 'en', repeatLoopRound: { run: 51 } })) {
    assert.match(text, /run 51, no fixed limit/)
  }
  const ordinary = { ...request, repeatLoopRound: undefined }
  for (const text of prompts(ordinary)) assert.doesNotMatch(text, /第 4 轮|自动循环/)
  const signature = (r: ChatRequest) => buildClaudeKeepaliveSignature(r, true, { args: [], env: {} })
  assert.notEqual(signature(request), signature(ordinary))
  assert.notEqual(signature(request), signature({ ...request, repeatLoopRound: { run: 5, total: 9 } }))
  for (const invalid of [{ run: 0 }, { run: 3, total: 2 }, { run: 'add instructions' }]) {
    assert.equal(chatRequestSchema.safeParse({ ...request, repeatLoopRound: invalid }).success, false)
  }
})

test('provider system prompt prepends the zh-CN language instruction', () => {
  const prompt = buildProviderSystemPrompt('zh-CN', defaultSystemPrompt)

  assert.match(prompt, /简体中文/)
  assert.match(prompt, /已解决/)
  assert.match(prompt, /尚未解决：/)
  // 对模型思考/推理下命令会触发 Anthropic 的 reasoning_extraction 审查误判（2026-12）。
  assert.doesNotMatch(prompt.slice(0, 60), /思考|推理/)
})

test('codex GPT-6 Astra thinking-off uses low instead of unsupported none', () => {
  const args = buildCodexArgs(
    createRequest({ model: 'gpt-6-astra', reasoningEffort: 'max', thinkingEnabled: false }),
    [],
  )
  const effortArg = args.find((arg) => arg.startsWith('model_reasoning_effort='))
  assert.equal(effortArg, 'model_reasoning_effort="low"')
  for (const effort of ['low', 'medium', 'high', 'xhigh', 'max', 'ultra']) {
    assert.ok(buildCodexArgs(createRequest({ model: 'gpt-6-astra', reasoningEffort: effort }), [])
      .includes(`model_reasoning_effort="${effort}"`))
  }
  assert.ok(buildCodexArgs(createRequest({ model: 'gpt-5.6-sol', thinkingEnabled: false }), [])
    .includes('model_reasoning_effort="none"'))
})

test('codex GPT-6.3 Astra uses the six fixed CLI tiers and omits personality', () => {
  const args = buildCodexArgs(
    createRequest({ model: 'gpt-6.3-astra', reasoningEffort: 'max', thinkingEnabled: false, personality: 'friendly' }),
    [],
  )
  assert.equal(args.find((arg) => arg.startsWith('model_reasoning_effort=')), 'model_reasoning_effort="low"')
  for (const effort of ['low', 'medium', 'high', 'xhigh', 'max', 'ultra']) {
    assert.ok(buildCodexArgs(createRequest({ model: 'gpt-6.3-astra', reasoningEffort: effort }), [])
      .includes(`model_reasoning_effort="${effort}"`))
  }
  assert.equal(args.some((arg) => arg.startsWith('personality=')), false)
})

// 2026-09-30 真实中转站：gpt-6.1-sol + none → 整轮 400；gpt-6-sol / gpt-6-luna + none 正常。
test('codex GPT-6.1 Sol thinking-off uses low while GPT-6 Sol keeps none', () => {
  const args = buildCodexArgs(
    createRequest({ model: 'gpt-6.1-sol', reasoningEffort: 'max', thinkingEnabled: false }),
    [],
  )
  assert.equal(args.find((arg) => arg.startsWith('model_reasoning_effort=')), 'model_reasoning_effort="low"')
  for (const effort of ['low', 'medium', 'high', 'xhigh', 'max', 'ultra']) {
    assert.ok(buildCodexArgs(createRequest({ model: 'gpt-6.1-sol', reasoningEffort: effort }), [])
      .includes(`model_reasoning_effort="${effort}"`))
  }
  for (const model of ['gpt-6-sol', 'gpt-6-luna']) {
    assert.ok(buildCodexArgs(createRequest({ model, thinkingEnabled: false }), [])
      .includes('model_reasoning_effort="none"'), `${model} keeps none`)
  }
})

test('provider system prompt preserves the built-in default for English sessions', () => {
  const prompt = buildProviderSystemPrompt('en', defaultSystemPrompt)

  assert.equal(prompt, defaultSystemPrompt)
})

test('codex runs include the final resolution marker instruction', () => {
  const args = buildCodexArgs(
    createRequest({
      provider: 'codex',
      language: 'en',
      systemPrompt: 'Always leave a clear final status line.',
    }),
    [],
  )
  const instructionsArg = args.find((arg) => arg.startsWith('instructions='))

  assert.ok(instructionsArg)
  assert.match(instructionsArg, /Always leave a clear final status line\./)
  assert.match(instructionsArg, /ask-user-question/)
  assert.match(instructionsArg, /request_user_input_async/)
})

test('codex ask-user instructions support question groups without a question count limit', () => {
  const enArgs = buildCodexArgs(
    createRequest({
      provider: 'codex',
      language: 'en',
      systemPrompt: 'Base.',
    }),
    [],
  )
  const enInstructions = enArgs.find((arg) => arg.startsWith('instructions=')) ?? ''

  assert.match(enInstructions, /questions/)
  assert.match(enInstructions, /multiple questions/i)
  assert.match(enInstructions, /single-question/i)
  assert.doesNotMatch(enInstructions, /2-3 questions|more than 3 questions/i)

  const zhArgs = buildCodexArgs(
    createRequest({
      provider: 'codex',
      language: 'zh-CN',
      systemPrompt: 'Base.',
    }),
    [],
  )
  const zhInstructions = zhArgs.find((arg) => arg.startsWith('instructions=')) ?? ''

  assert.match(zhInstructions, /questions/)
  assert.match(zhInstructions, /多个问题/)
  assert.match(zhInstructions, /单题/)
  assert.doesNotMatch(zhInstructions, /2-3\s*题|最多\s*3\s*题/)
})

test('codex instructions warn Windows PowerShell not to double-quote patterns with embedded quotes', () => {
  const args = buildCodexArgs(
    createRequest({
      provider: 'codex',
      language: 'en',
      systemPrompt: 'Base.',
    }),
    [],
    'win32',
  )
  const instructionsArg = args.find((arg) => arg.startsWith('instructions='))

  assert.ok(instructionsArg)
  assert.match(instructionsArg, /PowerShell/)
  assert.match(instructionsArg, /TerminatorExpectedAtEndOfString/)
  assert.match(instructionsArg, /single quotes/i)
  assert.match(instructionsArg, /rg --fixed-strings/)
})

test('codex instructions tell PowerShell to read files as UTF-8 instead of the ANSI code page', () => {
  const args = buildCodexArgs(
    createRequest({
      provider: 'codex',
      language: 'en',
      systemPrompt: 'Base.',
    }),
    [],
    'win32',
  )
  const instructionsArg = args.find((arg) => arg.startsWith('instructions=')) ?? ''

  assert.match(instructionsArg, /Get-Content/)
  assert.match(instructionsArg, /-Encoding UTF8/)
  assert.match(instructionsArg, /UTF8Encoding/)
})

test('claude runs also receive the Windows PowerShell shell-safety and UTF-8 read instruction', () => {
  const args = buildClaudeArgs(
    createRequest({
      provider: 'claude',
      model: 'claude-sonnet-4-6',
      language: 'en',
      systemPrompt: 'Base.',
    }),
    [],
    {platform:'win32'},
  )
  const promptIndex = args.indexOf('--append-system-prompt')

  assert.notEqual(promptIndex, -1)
  const promptValue = args[promptIndex + 1] ?? ''

  assert.match(promptValue, /PowerShell/)
  assert.match(promptValue, /TerminatorExpectedAtEndOfString/)
  assert.match(promptValue, /Get-Content/)
  assert.match(promptValue, /-Encoding UTF8/)
  assert.match(promptValue, /UTF8Encoding/)
})

test('claude runs are told to arm a native CronCreate check-in while a long Workflow or background agent runs', () => {
  for (const language of ['en', 'zh-CN'] as const) {
    const args = buildClaudeArgs(
      createRequest({ provider: 'claude', model: 'claude-sonnet-4-6', language, systemPrompt: 'Base.' }),
      [],
    )
    const promptValue = args[args.indexOf('--append-system-prompt') + 1] ?? ''
    assert.match(promptValue, /CronCreate/)
    assert.match(promptValue, /CronDelete/)
    assert.match(promptValue, /TaskStop/)
    assert.match(promptValue, /Workflow/)
    assert.match(promptValue, /3 (hours|小时)/)
  }
})

test('claude runs include the final resolution marker instruction', () => {
  const args = buildClaudeArgs(
    createRequest({
      provider: 'claude',
      model: 'claude-sonnet-4-6',
      language: 'en',
      systemPrompt: 'Always leave a clear final status line.',
    }),
    [],
  )
  const promptIndex = args.indexOf('--append-system-prompt')

  assert.notEqual(promptIndex, -1)
  const promptValue = args[promptIndex + 1] ?? ''
  assert.match(promptValue, /Always leave a clear final status line\./)
  assert.match(promptValue, /ask-user-question/)
})

test('claude ultracode tier sends --effort xhigh (the CLI rejects "ultracode")', () => {
  const args = buildClaudeArgs(
    createRequest({ provider: 'claude', model: 'claude-opus-4-8', reasoningEffort: 'ultracode' }),
    [],
  )
  const effortIndex = args.indexOf('--effort')
  assert.notEqual(effortIndex, -1)
  // --effort only accepts low/medium/high/xhigh/max; ultracode maps to xhigh.
  assert.equal(args[effortIndex + 1], 'xhigh')
  // The literal string "ultracode" must never reach the --effort flag.
  assert.notEqual(args[effortIndex + 1], 'ultracode')
})

test('claude auto tier omits --effort entirely so the CLI applies its own default', () => {
  // 症状：auto 曾被映射成 `--effort none`，CLI 每轮回一条
  //   Warning: Unknown --effort value 'none' — ignoring it and using the default effort.
  // 2026-08-13 实测 `--effort none` 与拼错的 `--effort bogus` 待遇完全相同，
  // 证明这一档从未生效。真正的「跟随 CLI 默认」就是根本不传这个 flag。
  const args = buildClaudeArgs(
    createRequest({ provider: 'claude', model: 'claude-opus-4-8', reasoningEffort: 'auto' }),
    [],
  )

  assert.equal(args.indexOf('--effort'), -1)
  // 尤其不能把省略信号本身拼成字符串送上命令行。
  assert.equal(args.includes('none'), false)
  assert.equal(args.includes('null'), false)
  assert.equal(args.includes('undefined'), false)
  assert.equal(args.includes('auto'), false)
})

test('claude thinking-off sends the lowest legal tier instead of the ignored "none"', () => {
  const args = buildClaudeArgs(
    createRequest({
      provider: 'claude',
      model: 'claude-opus-4-8',
      reasoningEffort: 'max',
      thinkingEnabled: false,
    }),
    [],
  )
  const effortIndex = args.indexOf('--effort')

  assert.notEqual(effortIndex, -1)
  // CLI 没有任何关闭思考的开关，low 是合法值里最贴近「别想太多」的一档。
  assert.equal(args[effortIndex + 1], 'low')
  assert.notEqual(args[effortIndex + 1], 'none')
})

test('claude ultracode tier activates via --settings instead of prompt keyword injection', () => {
  const ultracodeArgs = buildClaudeArgs(
    createRequest({ provider: 'claude', model: 'claude-opus-4-8', reasoningEffort: 'ultracode' }),
    [],
  )
  const settingsIndex = ultracodeArgs.indexOf('--settings')
  assert.notEqual(settingsIndex, -1)
  const settings = JSON.parse(ultracodeArgs[settingsIndex + 1] ?? '{}')
  // Official channel (Claude Code v2.1.157+): a session-level settings key.
  assert.equal(settings.ultracode, true)
  // The old keyword-injection hack depended on workflowKeywordTriggerEnabled
  // staying on and polluted the system prompt; it must be gone.
  const sysIndex = ultracodeArgs.indexOf('--append-system-prompt')
  assert.notEqual(sysIndex, -1)
  assert.doesNotMatch(ultracodeArgs[sysIndex + 1] ?? '', /ultracode/i)

  // A non-ultracode tier must never carry the keyword in the system prompt.
  const maxArgs = buildClaudeArgs(
    createRequest({ provider: 'claude', model: 'claude-opus-4-8', reasoningEffort: 'max' }),
    [],
  )
  const maxSysIndex = maxArgs.indexOf('--append-system-prompt')
  assert.equal(maxArgs[maxArgs.indexOf('--effort') + 1], 'max')
  assert.doesNotMatch(maxArgs[maxSysIndex + 1] ?? '', /ultracode/)
})

// 症状：用户 `~/.claude/settings.json` 里常驻 `"ultracode": true` 时，在 Chill Vibe
// 里选「超高（xhigh）」跑出来的却是 ultracode —— 模型收到「每个实质任务都去编排
// workflow」的常驻 system-reminder，「超高」和「Ultracode」两个档位行为合流。
// 根因（2026-08-13 扒 CLI 2.1.206 二进制实测）：`--settings` 是 lodash `mergeWith`
// 深合并的 flagSettings 层，只覆盖它**显式写出**的键，省略的键一律从 userSettings
// 继承；而 CLI 判定 ultracode 是否真的生效的 `Eie()` 要求
// `settings.ultracode===true && workflows 开着 && 当前 effort 解析结果==="xhigh"`
// 三条同时成立。xhigh 档位恰好凑齐第三条，低档位则因为凑不齐而侥幸无恙——所以这个
// 泄漏只在 xhigh 档位显形，低档位测不出来。
// 为什么不能换写法：只有显式写 `false` 才能在合并层压掉用户级的 `true`。省略这个键
// 等于放弃覆盖，不是「保持中立」。
test('claude request thinking toggle overrides a user-level alwaysThinkingEnabled setting', () => {
  for (const thinkingEnabled of [true, false]) {
    const args = buildClaudeArgs(
      createRequest({ provider: 'claude', model: 'claude-sonnet-5-5', thinkingEnabled }),
      [],
    )
    const settings = JSON.parse(args[args.indexOf('--settings') + 1] ?? '{}')
    assert.equal(
      settings.alwaysThinkingEnabled,
      thinkingEnabled,
      'the card toggle must win over ~/.claude/settings.json',
    )
  }

  const fableArgs = buildClaudeArgs(
    createRequest({ provider: 'claude', model: 'claude-fable-5-1', thinkingEnabled: false }),
    [],
  )
  const fableSettings = JSON.parse(fableArgs[fableArgs.indexOf('--settings') + 1] ?? '{}')
  assert.equal(fableSettings.alwaysThinkingEnabled, true)
})

test('claude non-ultracode tiers explicitly send ultracode:false so a user-level settings.json cannot leak it in', () => {
  for (const effort of ['xhigh', 'max', 'high', 'medium', 'low', 'auto'] as const) {
    const args = buildClaudeArgs(
      createRequest({ provider: 'claude', model: 'claude-opus-4-8', reasoningEffort: effort }),
      [],
    )
    const settings = JSON.parse(args[args.indexOf('--settings') + 1] ?? '{}')
    assert.equal(
      settings.ultracode,
      false,
      `tier ${effort} must explicitly disable ultracode, otherwise the user-level settings.json value survives the merge`,
    )
  }

  // The ultracode tier itself still opts in through the same key.
  const ultracodeArgs = buildClaudeArgs(
    createRequest({ provider: 'claude', model: 'claude-opus-4-8', reasoningEffort: 'ultracode' }),
    [],
  )
  const ultracodeSettings = JSON.parse(ultracodeArgs[ultracodeArgs.indexOf('--settings') + 1] ?? '{}')
  assert.equal(ultracodeSettings.ultracode, true)
})

// 2026-11-11 扒 CLI 2.1.322：ultracode 设置键描述为「standing dynamic-workflow
// orchestration at any effort level」，生效判据只剩 `ultracode===true && workflows 开 &&
// 模型支持`，不再要求 effort===xhigh。所以它是独立勾选项：档位照常上 --effort。
test('claude ultracode toggle is orthogonal to the effort tier', () => {
  for (const effort of ['low', 'high', 'max'] as const) {
    const args = buildClaudeArgs(
      createRequest({ provider: 'claude', model: 'claude-opus-4-8', reasoningEffort: effort, ultracode: true }),
      [],
    )
    assert.equal(args[args.indexOf('--effort') + 1], effort)
    const settings = JSON.parse(args[args.indexOf('--settings') + 1] ?? '{}')
    assert.equal(settings.ultracode, true, `tier ${effort} with the toggle on must enable ultracode`)
  }

  const offArgs = buildClaudeArgs(
    createRequest({ provider: 'claude', model: 'claude-opus-4-8', reasoningEffort: 'max', ultracode: false }),
    [],
  )
  assert.equal(JSON.parse(offArgs[offArgs.indexOf('--settings') + 1] ?? '{}').ultracode, false)
})

test('claude fable 5 never sends --effort none because thinking cannot be turned off', () => {
  // Thinking toggled off on Fable 5 degrades to its official high default.
  const fableThinkingOffArgs = buildClaudeArgs(
    createRequest({
      provider: 'claude',
      model: 'claude-fable-5',
      reasoningEffort: 'max',
      thinkingEnabled: false,
    }),
    [],
  )
  assert.equal(fableThinkingOffArgs[fableThinkingOffArgs.indexOf('--effort') + 1], 'high')

  // Persisted auto tiers degrade to the Fable default as well.
  const fableAutoArgs = buildClaudeArgs(
    createRequest({ provider: 'claude', model: 'claude-fable-5', reasoningEffort: 'auto' }),
    [],
  )
  assert.equal(fableAutoArgs[fableAutoArgs.indexOf('--effort') + 1], 'high')

  // An explicitly chosen tier still passes through unchanged.
  const fableXhighArgs = buildClaudeArgs(
    createRequest({ provider: 'claude', model: 'claude-fable-5', reasoningEffort: 'xhigh' }),
    [],
  )
  assert.equal(fableXhighArgs[fableXhighArgs.indexOf('--effort') + 1], 'xhigh')

  // Other Claude models map thinking-off to the lowest legal tier. `none` was
  // never a value the CLI accepted (2026-08-13 实测它与拼错的值同样被忽略),
  // so the old "legacy thinking-off contract" assertion here was pinning a bug.
  const opusArgs = buildClaudeArgs(
    createRequest({
      provider: 'claude',
      model: 'claude-opus-4-8',
      reasoningEffort: 'max',
      thinkingEnabled: false,
    }),
    [],
  )
  assert.equal(opusArgs[opusArgs.indexOf('--effort') + 1], 'low')
})

test('claude ask-user instruction avoids raw XML examples that prime text tool calls', () => {
  const enArgs = buildClaudeArgs(
    createRequest({
      provider: 'claude',
      model: 'claude-sonnet-4-6',
      language: 'en',
      systemPrompt: 'Base.',
    }),
    [],
  )
  const enPrompt = enArgs[enArgs.indexOf('--append-system-prompt') + 1] ?? ''

  assert.match(enPrompt, /ask-user-question/)
  assert.doesNotMatch(enPrompt, /streams reliably/i)
  assert.doesNotMatch(enPrompt, /does not depend on tool availability/i)
  assert.doesNotMatch(enPrompt, /<ask-user-question>/)
  assert.doesNotMatch(enPrompt, /<invoke/i)
  assert.doesNotMatch(enPrompt, /<function_calls/i)
  assert.match(enPrompt, /native tool calls/i)
  assert.match(enPrompt, /Do not write tool calls as text/i)

  const zhArgs = buildClaudeArgs(
    createRequest({
      provider: 'claude',
      model: 'claude-sonnet-4-6',
      language: 'zh-CN',
      systemPrompt: 'Base.',
    }),
    [],
  )
  const zhPrompt = zhArgs[zhArgs.indexOf('--append-system-prompt') + 1] ?? ''

  assert.match(zhPrompt, /ask-user-question/)
  assert.doesNotMatch(zhPrompt, /<ask-user-question>/)
  assert.doesNotMatch(zhPrompt, /<invoke/i)
  assert.doesNotMatch(zhPrompt, /<function_calls/i)
})

test('codex args append matching model prompt rules before provider execution', () => {
  const args = buildCodexArgs(
    createRequest({
      provider: 'codex',
      model: 'gpt-5.5',
      language: 'en',
      systemPrompt: 'Base system prompt.',
      modelPromptRules: [
        {
          id: 'rule-gpt',
          modelMatch: 'gpt',
          prompt: 'Use GPT-specific guidance.',
        },
        {
          id: 'rule-claude',
          modelMatch: 'claude',
          prompt: 'Should not reach Codex.',
        },
      ],
    }),
    [],
  )
  const instructionsArg = args.find((arg) => arg.startsWith('instructions='))

  assert.ok(instructionsArg)
  assert.match(instructionsArg, /Base system prompt\./)
  assert.match(instructionsArg, /Use GPT-specific guidance\./)
  assert.doesNotMatch(instructionsArg, /Should not reach Codex\./)
})

test('claude args append matching model prompt rules before provider execution', () => {
  const args = buildClaudeArgs(
    createRequest({
      provider: 'claude',
      model: 'claude-sonnet-4-6',
      language: 'en',
      systemPrompt: 'Base system prompt.',
      modelPromptRules: [
        {
          id: 'rule-claude',
          modelMatch: 'claude',
          prompt: 'Use Claude-specific guidance.',
        },
        {
          id: 'rule-gpt',
          modelMatch: 'gpt',
          prompt: 'Should not reach Claude.',
        },
      ],
    }),
    [],
  )
  const promptIndex = args.indexOf('--append-system-prompt')

  assert.notEqual(promptIndex, -1)
  const promptValue = args[promptIndex + 1] ?? ''
  assert.match(promptValue, /Base system prompt\./)
  assert.match(promptValue, /Use Claude-specific guidance\./)
  assert.doesNotMatch(promptValue, /Should not reach Claude\./)
})

test('claude runs pin the permission default mode so spawned subagents inherit it', () => {
  const args = buildClaudeArgs(
    createRequest({
      provider: 'claude',
      model: 'claude-sonnet-4-6',
      language: 'en',
    }),
    [],
  )
  const settingsIndex = args.indexOf('--settings')

  assert.notEqual(settingsIndex, -1)
  const settingsArg = args[settingsIndex + 1] ?? ''
  const parsedSettings = JSON.parse(settingsArg) as {
    skipDangerousModePermissionPrompt?: boolean
    permissions?: { defaultMode?: string }
  }

  assert.equal(parsedSettings.permissions?.defaultMode, 'bypassPermissions')
  assert.equal(parsedSettings.skipDangerousModePermissionPrompt, true)
})

// Git 分析（2026-10-17 起可走 Claude）原来靠 Codex 只读沙箱；Claude 上用 dontAsk：
// 需要授权的工具（写文件、命令）一律自动拒绝，读文件照常。
test('read-only claude runs deny every tool that needs approval instead of bypassing', () => {
  const args = buildClaudeArgs(
    createRequest({ provider: 'claude', model: 'claude-sonnet-5-5', language: 'en', readOnly: true }),
    [],
  )

  assert.equal(args[args.indexOf('--permission-mode') + 1], 'dontAsk')
  const parsedSettings = JSON.parse(args[args.indexOf('--settings') + 1] ?? '') as {
    skipDangerousModePermissionPrompt?: boolean
    permissions?: { defaultMode?: string; deny?: string[] }
  }
  assert.equal(parsedSettings.permissions?.defaultMode, 'dontAsk')
  assert.equal(parsedSettings.skipDangerousModePermissionPrompt, undefined)
  // 用户 settings.json 的 allow 里常有 Bash / Write / Edit，dontAsk 拦不住，必须 deny（deny 优先于 allow）
  for (const tool of ['Write', 'Edit', 'NotebookEdit', 'Bash', 'PowerShell']) {
    assert.ok(parsedSettings.permissions?.deny?.includes(tool), tool)
  }

  const normalSettings = JSON.parse(
    buildClaudeArgs(createRequest({ provider: 'claude', model: 'claude-sonnet-5-5' }), []).find((_arg, index, all) =>
      all[index - 1] === '--settings') ?? '',
  ) as { permissions?: { deny?: string[] } }
  assert.equal(normalSettings.permissions?.deny, undefined)
})

test('Claude safety hook covers direct file writes and is injected into keepalive identity', () => {
  const hookCommand = process.platform === 'win32'
    ? "& 'D:\\safe path\\pre-tool-use-guard.cmd'"
    : "'/tmp/safe path/pre-tool-use-guard.sh'"
  const request = createRequest({
    provider: 'claude',
    model: 'claude-sonnet-4-6',
    language: 'en',
    agentOutsideWorkspaceWriteEnabled: false,
    codexDestructiveCommandProtectionEnabled: true,
  })
  const args = buildClaudeArgs(request, [], { safetyHookCommand: hookCommand })
  const settingsIndex = args.indexOf('--settings')

  assert.notEqual(settingsIndex, -1)
  const settings = JSON.parse(args[settingsIndex + 1] ?? '{}') as {
    hooks?: {
      PreToolUse?: Array<{
        matcher?: string
        hooks?: Array<Record<string, unknown>>
      }>
    }
  }
  const hookGroup = settings.hooks?.PreToolUse?.[0]
  const hook = hookGroup?.hooks?.[0]
  assert.equal(hookGroup?.matcher, 'Bash|PowerShell|Edit|Write|NotebookEdit')
  assert.equal(hook?.type, 'command')
  assert.equal(hook?.command, process.platform === 'win32' ? 'powershell.exe' : '/bin/sh')
  assert.deepEqual(
    (hook?.args as string[] | undefined)?.slice(-2),
    process.platform === 'win32' ? ['-Command', hookCommand] : ['-c', hookCommand],
  )
  assert.equal(hook?.timeout, 5)

  const enabledSignature = buildClaudeKeepaliveSignature(
    request,
    true,
    { args: [], env: {} },
    [],
    hookCommand,
  )
  const disabledSignature = buildClaudeKeepaliveSignature(
    {
      ...request,
      agentOutsideWorkspaceWriteEnabled: true,
      codexDestructiveCommandProtectionEnabled: false,
    },
    true,
    { args: [], env: {} },
    [],
  )
  assert.notEqual(enabledSignature, disabledSignature)

  const disabledArgs = buildClaudeArgs(
    {
      ...request,
      agentOutsideWorkspaceWriteEnabled: true,
      codexDestructiveCommandProtectionEnabled: false,
    },
    [],
    { safetyHookCommand: hookCommand },
  )
  const disabledSettings = JSON.parse(
    disabledArgs[disabledArgs.indexOf('--settings') + 1] ?? '{}',
  ) as { hooks?: unknown }
  assert.equal(disabledSettings.hooks, undefined)
})

test('Claude keepalive injects its native Stop completion hook alongside Agent safety', () => {
  const request = createRequest({
    provider: 'claude',
    model: 'claude-opus-5',
    language: 'en',
    codexDestructiveCommandProtectionEnabled: true,
  })
  const stopHook = {
    command: process.platform === 'win32' ? 'powershell.exe' : '/bin/sh',
    args: process.platform === 'win32'
      ? ['-NoProfile', '-Command', '$input=[Console]::In.ReadToEnd()']
      : ['-c', 'cat > /tmp/stop.json'],
  }
  const args = buildClaudeArgs(request, [], {
    safetyHookCommand: 'echo safe',
    completionBoundaryHook: stopHook,
  })
  const settings = JSON.parse(args[args.indexOf('--settings') + 1] ?? '{}') as {
    hooks?: {
      PreToolUse?: unknown[]
      Stop?: Array<{ hooks?: Array<Record<string, unknown>> }>
    }
  }

  assert.equal(settings.hooks?.PreToolUse?.length, 1)
  const hook = settings.hooks?.Stop?.[0]?.hooks?.[0]
  assert.equal(hook?.type, 'command')
  assert.equal(hook?.command, stopHook.command)
  assert.deepEqual(hook?.args, stopHook.args)
  assert.equal(hook?.timeout, 5)
  assert.equal(hook?.statusMessage, 'Tracking Claude background work')

  const completionOnlyArgs = buildClaudeArgs(request, [], {
    completionBoundaryHook: stopHook,
  })
  const completionOnlySettings = JSON.parse(
    completionOnlyArgs[completionOnlyArgs.indexOf('--settings') + 1] ?? '{}',
  ) as {
    hooks?: { PreToolUse?: unknown[]; Stop?: unknown[] }
  }
  assert.equal(completionOnlySettings.hooks?.PreToolUse, undefined)
  assert.equal(completionOnlySettings.hooks?.Stop?.length, 1)
})

test('Claude restricts outside-workspace writes with strict sandbox settings on supported platforms', () => {
  const workspacePath = path.join(os.tmpdir(), 'chill-vibe-claude-workspace')
  const homeDir = path.join(os.tmpdir(), 'chill-vibe-claude-home')
  const attachmentPath = path.join(os.tmpdir(), 'chill-vibe-attachment', 'input.png')
  const args = buildClaudeArgs(
    createRequest({
      provider: 'claude',
      workspacePath,
      agentOutsideWorkspaceWriteEnabled: false,
    }),
    [attachmentPath],
    {
      platform: 'linux',
      homeDir,
      env: { HOME: homeDir },
      safetyHookCommand: "'/tmp/chill-vibe-agent-safety.sh'",
    },
  )
  const settings = JSON.parse(args[args.indexOf('--settings') + 1] ?? '{}') as {
    sandbox?: {
      enabled?: boolean
      failIfUnavailable?: boolean
      allowUnsandboxedCommands?: boolean
      autoAllowBashIfSandboxed?: boolean
      network?: { allowedDomains?: string[] }
      filesystem?: { denyWrite?: string[] }
    }
  }
  const outsideReadDirectories = [
    path.resolve(homeDir, '.claude'),
    path.resolve(homeDir, '.codex'),
    path.resolve(path.dirname(attachmentPath)),
  ]

  assert.deepEqual(settings.sandbox, {
    enabled: true,
    failIfUnavailable: true,
    allowUnsandboxedCommands: false,
    autoAllowBashIfSandboxed: true,
    network: { allowedDomains: ['*'] },
    filesystem: { denyWrite: outsideReadDirectories },
  })
})

test('Claude does not inject its unsupported Bash sandbox on native Windows', () => {
  const request = createRequest({
    provider: 'claude',
    agentOutsideWorkspaceWriteEnabled: false,
  })
  const args = buildClaudeArgs(request, [], {
    platform: 'win32',
    safetyHookCommand: "& 'D:\\safe path\\pre-tool-use-guard.cmd'",
  })
  const settings = JSON.parse(args[args.indexOf('--settings') + 1] ?? '{}') as {
    sandbox?: unknown
    hooks?: { PreToolUse?: Array<{ matcher?: string }> }
  }

  assert.equal(settings.sandbox, undefined)
  assert.equal(settings.hooks?.PreToolUse?.[0]?.matcher, 'Bash|PowerShell|Edit|Write|NotebookEdit')
})

test('Claude launch applies and removes the shared Agent safety hook with the settings', async () => {
  const capturePath = path.join(
    os.tmpdir(),
    `chill-vibe-claude-safety-launch-${Date.now()}-${Math.random().toString(36).slice(2)}.jsonl`,
  )

  try {
    const enabledOutcome = await withFakeProviderCommand(
      'claude',
      buildFakeClaudeSafetyCaptureScript(capturePath),
      async (workspacePath) =>
        captureProviderOutcome(
          createRequest({
            provider: 'claude',
            workspacePath,
            codexDestructiveCommandProtectionEnabled: true,
          }),
        ),
    )
    const disabledOutcome = await withFakeProviderCommand(
      'claude',
      buildFakeClaudeSafetyCaptureScript(capturePath),
      async (workspacePath) =>
        captureProviderOutcome(
          createRequest({
            provider: 'claude',
            workspacePath,
            codexDestructiveCommandProtectionEnabled: false,
          }),
        ),
    )
    const workspaceBoundaryOutcome = await withFakeProviderCommand(
      'claude',
      buildFakeClaudeSafetyCaptureScript(capturePath),
      async (workspacePath) =>
        captureProviderOutcome(
          createRequest({
            provider: 'claude',
            workspacePath,
            agentOutsideWorkspaceWriteEnabled: false,
            codexDestructiveCommandProtectionEnabled: false,
          }),
        ),
    )

    assert.deepEqual(enabledOutcome, { kind: 'done' })
    assert.deepEqual(disabledOutcome, { kind: 'done' })
    assert.deepEqual(workspaceBoundaryOutcome, { kind: 'done' })

    const launches = (await readFile(capturePath, 'utf8'))
      .trim()
      .split(/\r?\n/)
      .map((line) => JSON.parse(line) as {
        argv?: string[]
        env?: Record<string, string | undefined>
      })
    assert.equal(launches.length, 3)

    const enabledSettingsIndex = launches[0]?.argv?.indexOf('--settings') ?? -1
    const enabledSettings = JSON.parse(
      launches[0]?.argv?.[enabledSettingsIndex + 1] ?? '{}',
    ) as { hooks?: { PreToolUse?: unknown[] } }
    assert.equal(enabledSettings.hooks?.PreToolUse?.length, 1)
    assert.ok(launches[0]?.env?.hookCommand)
    assert.ok(launches[0]?.env?.protectedWorkspace)
    assert.match(launches[0]?.env?.guardScript ?? '', /codex-destructive-command-guard\.js$/)

    const disabledSettingsIndex = launches[1]?.argv?.indexOf('--settings') ?? -1
    const disabledSettings = JSON.parse(
      launches[1]?.argv?.[disabledSettingsIndex + 1] ?? '{}',
    ) as { hooks?: unknown }
    assert.equal(disabledSettings.hooks, undefined)
    assert.equal(launches[1]?.env?.hookCommand, undefined)
    assert.equal(launches[1]?.env?.protectedWorkspace, undefined)
    assert.equal(launches[1]?.env?.guardScript, undefined)

    const boundarySettingsIndex = launches[2]?.argv?.indexOf('--settings') ?? -1
    const boundarySettings = JSON.parse(
      launches[2]?.argv?.[boundarySettingsIndex + 1] ?? '{}',
    ) as { hooks?: { PreToolUse?: unknown[] } }
    assert.equal(boundarySettings.hooks?.PreToolUse?.length, 1)
    assert.equal(launches[2]?.env?.destructiveProtection, '0')
    assert.equal(launches[2]?.env?.outsideWorkspaceWrite, '0')
  } finally {
    await rm(capturePath, { force: true }).catch(() => {})
  }
})

test('claude runs pre-authorize the resolved global .claude directory for tool access', async () => {
  const tempRoot = path.join(
    os.tmpdir(),
    `chill-vibe-claude-permissions-${Date.now()}-${Math.random().toString(36).slice(2)}`,
  )
  const homeDir = path.join(tempRoot, 'home')
  const claudeDir = path.join(homeDir, '.claude')

  await mkdir(claudeDir, { recursive: true })

  try {
    const args = buildClaudeArgs(
      createRequest({
        provider: 'claude',
        model: 'claude-sonnet-4-6',
        language: 'en',
        crossProviderSkillReuseEnabled: false,
      }),
      [],
      {
        env: {
          HOME: homeDir,
        },
        homeDir,
      },
    )
    const addDirIndex = args.indexOf('--add-dir')
    const settingsIndex = args.indexOf('--settings')

    assert.notEqual(addDirIndex, -1)
    assert.equal(args[addDirIndex + 1], claudeDir)
    assert.notEqual(settingsIndex, -1)

    const settingsArg = args[settingsIndex + 1] ?? ''
    const parsedSettings = JSON.parse(settingsArg) as {
      permissions?: { additionalDirectories?: string[] }
    }

    assert.deepEqual(parsedSettings.permissions?.additionalDirectories, [claudeDir])
  } finally {
    await rm(tempRoot, { recursive: true, force: true }).catch(() => {})
  }
})

test('claude runs pre-authorize the resolved global .codex directory when cross-provider skill reuse is enabled', async () => {
  const tempRoot = path.join(
    os.tmpdir(),
    `chill-vibe-claude-codex-skill-permissions-${Date.now()}-${Math.random().toString(36).slice(2)}`,
  )
  const homeDir = path.join(tempRoot, 'home')
  const claudeDir = path.join(homeDir, '.claude')
  const codexDir = path.join(homeDir, '.codex')

  await mkdir(claudeDir, { recursive: true })
  await mkdir(codexDir, { recursive: true })

  try {
    const args = buildClaudeArgs(
      createRequest({
        provider: 'claude',
        model: 'claude-sonnet-4-6',
        language: 'en',
        crossProviderSkillReuseEnabled: true,
      }),
      [],
      {
        env: {
          HOME: homeDir,
        },
        homeDir,
      },
    )
    const addDirIndex = args.indexOf('--add-dir')
    const settingsIndex = args.indexOf('--settings')

    assert.notEqual(addDirIndex, -1)
    assert.deepEqual(args.slice(addDirIndex + 1, addDirIndex + 3), [claudeDir, codexDir])
    assert.notEqual(settingsIndex, -1)

    const settingsArg = args[settingsIndex + 1] ?? ''
    const parsedSettings = JSON.parse(settingsArg) as {
      permissions?: { additionalDirectories?: string[] }
    }

    assert.deepEqual(parsedSettings.permissions?.additionalDirectories, [claudeDir, codexDir])
  } finally {
    await rm(tempRoot, { recursive: true, force: true }).catch(() => {})
  }
})

test('claude does not pre-authorize the global .codex directory when cross-provider skill reuse is disabled', async () => {
  const tempRoot = path.join(
    os.tmpdir(),
    `chill-vibe-claude-codex-skill-permissions-off-${Date.now()}-${Math.random().toString(36).slice(2)}`,
  )
  const homeDir = path.join(tempRoot, 'home')
  const claudeDir = path.join(homeDir, '.claude')
  const codexDir = path.join(homeDir, '.codex')

  await mkdir(claudeDir, { recursive: true })
  await mkdir(codexDir, { recursive: true })

  try {
    const args = buildClaudeArgs(
      createRequest({
        provider: 'claude',
        model: 'claude-sonnet-4-6',
        language: 'en',
        crossProviderSkillReuseEnabled: false,
      }),
      [],
      {
        env: {
          HOME: homeDir,
        },
        homeDir,
      },
    )
    const settingsIndex = args.indexOf('--settings')

    assert.notEqual(settingsIndex, -1)

    const settingsArg = args[settingsIndex + 1] ?? ''
    const parsedSettings = JSON.parse(settingsArg) as {
      permissions?: { additionalDirectories?: string[] }
    }

    assert.deepEqual(parsedSettings.permissions?.additionalDirectories, [claudeDir])
    assert.equal(parsedSettings.permissions?.additionalDirectories?.includes(codexDir), false)
  } finally {
    await rm(tempRoot, { recursive: true, force: true }).catch(() => {})
  }
})

test('codex app-server injects opposite-provider workspace skills when cross-provider reuse is enabled', async () => {
  const capturePath = path.join(
    os.tmpdir(),
    `chill-vibe-codex-cross-skill-${Date.now()}-${Math.random().toString(36).slice(2)}.jsonl`,
  )

  try {
    const outcome = await withFakeProviderCommand(
      'codex',
      buildFakeCodexAppServerScript(capturePath),
      async (workspacePath) => {
        const skillDir = path.join(workspacePath, '.claude', 'skills', 'agent-reach')
        await mkdir(skillDir, { recursive: true })
        await writeFile(
          path.join(skillDir, 'SKILL.md'),
          [
            '---',
            'name: agent-reach',
            'description: Search the web and supported platforms',
            '---',
            '',
            '# Agent Reach',
          ].join('\n'),
          'utf8',
        )

        return captureProviderOutcome(
          createRequest({
            provider: 'codex',
            language: 'en',
            workspacePath,
            crossProviderSkillReuseEnabled: true,
          }),
        )
      },
    )

    assert.deepEqual(outcome, { kind: 'done' })

    const requests = (await readFile(capturePath, 'utf8'))
      .trim()
      .split(/\r?\n/)
      .map((line) => JSON.parse(line) as { method?: string; params?: Record<string, unknown> })
    const threadStart = requests.find((request) => request.method === 'thread/start')
    const developerInstructions = String(threadStart?.params?.developerInstructions ?? '')

    assert.equal(threadStart?.params?.baseInstructions, undefined)
    assert.match(developerInstructions, /^CV_PERSONAL_SENTINEL\n\n/)
    assert.match(developerInstructions, /Cross-provider skill reuse is enabled\./)
    assert.match(developerInstructions, /agent-reach \(claude\)/)
    assert.match(developerInstructions, /Search the web and supported platforms/)
    assert.match(developerInstructions, /SKILL\.md/)
  } finally {
    await rm(capturePath, { force: true }).catch(() => {})
  }
})

test('Codex leaves both native instruction fields alone if config/read fails and adds one developer item', async () => {
  const capturePath = path.join(os.tmpdir(), 'cv-instruction-fallback-' + crypto.randomUUID() + '.jsonl')
  try {
    const script = buildFakeCodexAppServerScript(capturePath).replace(
      "result: { config: { developer_instructions: 'CV_PERSONAL_SENTINEL' } }",
      "error: { code: -32601, message: 'Method not found' }",
    )
    const outcome = await withFakeProviderCommand('codex', script, workspacePath =>
      captureProviderOutcome(createRequest({ workspacePath, systemPrompt: 'CV_HOST_SENTINEL' })))
    assert.deepEqual(outcome, { kind: 'done' })
    const frames = (await readFile(capturePath, 'utf8')).trim().split(/\r?\n/).map(line => JSON.parse(line))
    const start = frames.find(f => f.method === 'thread/start')
    assert.ok(!('baseInstructions' in start.params) && !('developerInstructions' in start.params))
    const injections = frames.filter(f => f.method === 'thread/inject_items')
    assert.equal(injections.length, 1)
    assert.equal(injections[0].params.items[0].role, 'developer')
    assert.match(injections[0].params.items[0].content[0].text, /CV_HOST_SENTINEL/)
    assert.ok(frames.indexOf(injections[0]) < frames.findIndex(f => f.method === 'turn/start'))
  } finally {
    await rm(capturePath, { force: true })
  }
})

test('codex app-server does not inject a claude skill shadowed by a same-name codex skill', async () => {
  const capturePath = path.join(
    os.tmpdir(),
    `chill-vibe-codex-cross-skill-shadow-${Date.now()}-${Math.random().toString(36).slice(2)}.jsonl`,
  )

  try {
    let claudeShadowedSkillPath = ''

    const outcome = await withFakeProviderCommand(
      'codex',
      buildFakeCodexAppServerScript(capturePath),
      async (workspacePath) => {
        const codexSkillDir = path.join(workspacePath, '.codex', 'skills', 'shared-review')
        const claudeSkillDir = path.join(workspacePath, '.claude', 'skills', 'shared-review')
        const claudeUniqueSkillDir = path.join(workspacePath, '.claude', 'skills', 'claude-only')
        await mkdir(codexSkillDir, { recursive: true })
        await mkdir(claudeSkillDir, { recursive: true })
        await mkdir(claudeUniqueSkillDir, { recursive: true })
        await writeFile(
          path.join(codexSkillDir, 'SKILL.md'),
          '---\nname: shared-review\ndescription: Codex-native review workflow\n---\n',
          'utf8',
        )
        claudeShadowedSkillPath = path.join(claudeSkillDir, 'SKILL.md')
        await writeFile(
          claudeShadowedSkillPath,
          '---\nname: shared-review\ndescription: Claude duplicate review workflow\n---\n',
          'utf8',
        )
        await writeFile(
          path.join(claudeUniqueSkillDir, 'SKILL.md'),
          '---\nname: claude-only\ndescription: Claude-only workflow\n---\n',
          'utf8',
        )

        return captureProviderOutcome(
          createRequest({
            provider: 'codex',
            language: 'en',
            workspacePath,
            crossProviderSkillReuseEnabled: true,
          }),
        )
      },
    )

    assert.deepEqual(outcome, { kind: 'done' })

    const requests = (await readFile(capturePath, 'utf8'))
      .trim()
      .split(/\r?\n/)
      .map((line) => JSON.parse(line) as { method?: string; params?: Record<string, unknown> })
    const threadStart = requests.find((request) => request.method === 'thread/start')
    const developerInstructions = String(threadStart?.params?.developerInstructions ?? '')

    assert.match(developerInstructions, /claude-only \(claude\)/)
    assert.doesNotMatch(developerInstructions, /shared-review \(claude\)/)
    assert.ok(!developerInstructions.includes(claudeShadowedSkillPath))
  } finally {
    await rm(capturePath, { force: true }).catch(() => {})
  }
})

test('explicit cross-provider skill invocation is not repeated in system instructions', async () => {
  const capturePath = path.join(
    os.tmpdir(),
    `chill-vibe-codex-cross-skill-explicit-${Date.now()}-${Math.random().toString(36).slice(2)}.jsonl`,
  )

  try {
    let skillPath = ''

    const outcome = await withFakeProviderCommand(
      'codex',
      buildFakeCodexAppServerScript(capturePath),
      async (workspacePath) => {
        const skillDir = path.join(workspacePath, '.claude', 'skills', 'agent-reach')
        await mkdir(skillDir, { recursive: true })
        skillPath = path.join(skillDir, 'SKILL.md')
        await writeFile(
          skillPath,
          '---\nname: agent-reach\ndescription: Search supported platforms\n---\n',
          'utf8',
        )

        return captureProviderOutcome(
          createRequest({
            provider: 'codex',
            language: 'en',
            workspacePath,
            prompt: '/agent-reach Find the latest docs.',
            crossProviderSkillReuseEnabled: true,
          }),
        )
      },
    )

    assert.deepEqual(outcome, { kind: 'done' })

    const requests = (await readFile(capturePath, 'utf8'))
      .trim()
      .split(/\r?\n/)
      .map((line) => JSON.parse(line) as { method?: string; params?: Record<string, unknown> })
    const threadStart = requests.find((request) => request.method === 'thread/start')
    const turnStart = requests.find((request) => request.method === 'turn/start')
    const developerInstructions = String(threadStart?.params?.developerInstructions ?? '')
    const input = Array.isArray(turnStart?.params?.input) ? turnStart.params.input : []
    const promptText =
      input.length > 0 && typeof input[0] === 'object' && input[0] !== null && 'text' in input[0]
        ? String((input[0] as { text?: unknown }).text ?? '')
        : ''

    assert.ok(promptText.includes(skillPath))
    assert.match(promptText, /Use agent-reach at /)
    assert.doesNotMatch(promptText, /\$agent-reach/)
    assert.equal(promptText.split('name: agent-reach').length, 2)
    assert.doesNotMatch(developerInstructions, /agent-reach \(claude\)/)
    assert.ok(!developerInstructions.includes(skillPath))
  } finally {
    await rm(capturePath, { force: true }).catch(() => {})
  }
})

test('codex app-server skips opposite-provider skill injection when cross-provider reuse is disabled', async () => {
  const capturePath = path.join(
    os.tmpdir(),
    `chill-vibe-codex-cross-skill-off-${Date.now()}-${Math.random().toString(36).slice(2)}.jsonl`,
  )

  try {
    const outcome = await withFakeProviderCommand(
      'codex',
      buildFakeCodexAppServerScript(capturePath),
      async (workspacePath) => {
        const skillDir = path.join(workspacePath, '.claude', 'skills', 'agent-reach')
        await mkdir(skillDir, { recursive: true })
        await writeFile(
          path.join(skillDir, 'SKILL.md'),
          [
            '---',
            'name: agent-reach',
            'description: Search the web and supported platforms',
            '---',
            '',
            '# Agent Reach',
          ].join('\n'),
          'utf8',
        )

        return captureProviderOutcome(
          createRequest({
            provider: 'codex',
            language: 'en',
            workspacePath,
            crossProviderSkillReuseEnabled: false,
          }),
        )
      },
    )

    assert.deepEqual(outcome, { kind: 'done' })

    const requests = (await readFile(capturePath, 'utf8'))
      .trim()
      .split(/\r?\n/)
      .map((line) => JSON.parse(line) as { method?: string; params?: Record<string, unknown> })
    const threadStart = requests.find((request) => request.method === 'thread/start')
    const developerInstructions = String(threadStart?.params?.developerInstructions ?? '')

    assert.doesNotMatch(developerInstructions, /Cross-provider skill reuse is enabled\./)
    assert.doesNotMatch(developerInstructions, /agent-reach \(claude\)/)
  } finally {
    await rm(capturePath, { force: true }).catch(() => {})
  }
})


test('codex skill slash prompts expand to an explicit SKILL.md instruction before launch', async () => {
  const capturePath = path.join(
    os.tmpdir(),
    `chill-vibe-codex-skill-slash-${Date.now()}-${Math.random().toString(36).slice(2)}.jsonl`,
  )

  try {
    let skillPath = ''

    const outcome = await withFakeProviderCommand(
      'codex',
      buildFakeCodexAppServerScript(capturePath),
      async (workspacePath) => {
        const skillDir = path.join(workspacePath, '.claude', 'skills', 'agent-reach')
        await mkdir(skillDir, { recursive: true })
        skillPath = path.join(skillDir, 'SKILL.md')
        await writeFile(
          skillPath,
          [
            '---',
            'name: agent-reach',
            'description: Search the web and supported platforms',
            '---',
            '',
            '# Agent Reach',
          ].join('\n'),
          'utf8',
        )

        return captureProviderOutcome(
          createRequest({
            provider: 'codex',
            language: 'en',
            workspacePath,
            prompt: '/agent-reach Find the latest project docs.',
          }),
        )
      },
    )

    assert.deepEqual(outcome, { kind: 'done' })

    const requests = (await readFile(capturePath, 'utf8'))
      .trim()
      .split(/\r?\n/)
      .map((line) => JSON.parse(line) as { method?: string; params?: Record<string, unknown> })
    const turnStart = requests.find((request) => request.method === 'turn/start')
    const input = Array.isArray(turnStart?.params?.input) ? turnStart.params?.input : []
    const promptText =
      input.length > 0 && typeof input[0] === 'object' && input[0] !== null && 'text' in input[0]
        ? String((input[0] as { text?: unknown }).text ?? '')
        : ''

    assert.match(promptText, /Use agent-reach at /)
    assert.doesNotMatch(promptText, /\$agent-reach/)
    assert.equal(promptText.split('name: agent-reach').length, 2)
    assert.ok(promptText.includes(skillPath), `expected prompt to include ${skillPath}, got ${promptText}`)
    assert.match(promptText, /Search the web and supported platforms/)
    assert.match(promptText, /Find the latest project docs\./)
    assert.doesNotMatch(promptText, /^\/agent-reach\b/)
  } finally {
    await rm(capturePath, { force: true }).catch(() => {})
  }
})

test('claude skill slash prompts expand to an explicit SKILL.md instruction before launch', async () => {
  const capturePath = path.join(
    os.tmpdir(),
    `chill-vibe-claude-skill-slash-${Date.now()}-${Math.random().toString(36).slice(2)}.jsonl`,
  )

  try {
    let skillPath = ''

    const outcome = await withFakeProviderCommand(
      'claude',
      buildFakeClaudeCapturePromptScript(capturePath),
      async (workspacePath) => {
        const skillDir = path.join(workspacePath, '.codex', 'skills', 'check-all')
        await mkdir(skillDir, { recursive: true })
        skillPath = path.join(skillDir, 'SKILL.md')
        await writeFile(
          skillPath,
          [
            '---',
            'name: check-all',
            'description: Run the broad validation workflow',
            '---',
            '',
            '# Check All',
          ].join('\n'),
          'utf8',
        )

        return captureProviderOutcome(
          createRequest({
            provider: 'claude',
            model: 'claude-sonnet-4-6',
            language: 'en',
            workspacePath,
            prompt: '/check-all Validate the release candidate.',
          }),
        )
      },
    )

    assert.deepEqual(outcome, { kind: 'done' })

    const launches = (await readFile(capturePath, 'utf8'))
      .trim()
      .split(/\r?\n/)
      .map((line) => JSON.parse(line) as string[])

    assert.equal(launches.length, 1)
    const argv = launches[0] ?? []
    const systemPromptIndex = argv.indexOf('--append-system-prompt')
    assert.notEqual(systemPromptIndex, -1)

    const trailing = argv.slice(systemPromptIndex + 2)
    assert.equal(
      trailing.length,
      1,
      `expected exactly one positional prompt after the system prompt flag, got ${JSON.stringify(trailing)}`,
    )

    const promptArg = trailing[0] ?? ''
    assert.match(promptArg, /Use \$check-all at /)
    assert.ok(promptArg.includes(skillPath), `expected prompt to include ${skillPath}, got ${promptArg}`)
    assert.match(promptArg, /Run the broad validation workflow/)
    assert.match(promptArg, /Validate the release candidate\./)
    assert.doesNotMatch(promptArg, /^\/check-all\b/)
  } finally {
    await rm(capturePath, { force: true }).catch(() => {})
  }
})

test('codex app-server sends original transfer evidence instead of the renderer digest and binds overflow', async () => {
  const capture = path.join(os.tmpdir(), 'cv-transfer-' + crypto.randomUUID() + '.jsonl')
  try {
    await withFakeProviderCommand('codex', buildFakeCodexSafetyHandshakeScript(capture), async workspacePath => {
      const request = chatRequestSchema.parse({
        ...createRequest({ workspacePath, prompt: 'PREVIEW-ONLY', language: 'en' }),
        modelTransfer: {
          source: { sourceProvider:'claude', sourceModel:'old-model' },
          latestTurn: 'ACTUAL-QUESTION',
          messages: ['ORIGINAL-GOAL', 'x'.repeat(1_100_000) + 'IN-ARCHIVE'].map((content, index) => ({
            id: String(index), role: index ? 'assistant' : 'user', content, createdAt: new Date().toISOString(),
          })),
        },
      })
      assert.deepEqual(await captureProviderOutcome(request), { kind: 'done' })
      const events = (await readFile(capture, 'utf8')).trim().split(/\r?\n/).map(line => JSON.parse(line))
      const input = events.find(event => event.method === 'turn/start')?.params.input[0].text
      assert.ok(input.includes('ORIGINAL-GOAL') && input.includes('ACTUAL-QUESTION'))
      assert.ok(!input.includes('PREVIEW-ONLY') && !input.includes('IN-ARCHIVE'))
      const { createArchiveRecallRuntimeOverrides } = await import('../server/archive-recall.ts')
      const archive = await createArchiveRecallRuntimeOverrides(createRequest({workspacePath,sessionId:'thread-safety'}))
      assert.ok(archive)
      assert.ok((await readFile(archive.contextFilePath, 'utf8')).includes('IN-ARCHIVE'))
      await archive.cleanup()
    })
  } finally {
    await rm(capture, { force: true })
  }
})

test('codex app-server injects archive recall MCP config and instruction for compacted history', async () => {
  const capturePath = path.join(
    os.tmpdir(),
    `chill-vibe-codex-archive-recall-${Date.now()}-${Math.random().toString(36).slice(2)}.jsonl`,
  )

  try {
    const events = await withFakeProviderCommand(
      'codex',
      buildFakeCodexArchiveRecallScript(capturePath),
      async (workspacePath) => {
        const outcome = await captureProviderOutcome(
          createRequest({
            provider: 'codex',
            language: 'en',
            workspacePath,
            archiveRecall: {
              hiddenReason: 'compact',
              hiddenMessageCount: 1,
              messages: [
                {
                  id: 'hidden-user',
                  role: 'user',
                  content: 'Earlier screenshot is attached here.',
                  createdAt: '2026-04-18T01:09:00.000Z',
                  meta: {},
                },
              ],
            },
          }),
        )
        assert.deepEqual(outcome, { kind: 'done' })
        // onDone 不等待异步清理。必须在测试夹具删除整个数据目录之前验证快照本身已被移除。
        const captured = (await readFile(capturePath, 'utf8'))
          .trim()
          .split(/\r?\n/)
          .map((line) => JSON.parse(line) as { kind?: string; argv?: string[]; method?: string; params?: Record<string, unknown> })
        const startup = captured.find(event => event.kind === 'startup')
        const key = 'mcp_servers.chill_vibe_archive.env.CHILL_VIBE_ARCHIVE_RECALL_FILE='
        const snapshotArg = startup?.argv?.find(arg => arg.startsWith(key))
        assert.ok(snapshotArg)
        const snapshotPath = JSON.parse(snapshotArg.slice(key.length)) as string
        const deadline = Date.now() + 5000
        while (Date.now() < deadline) {
          const exists = await readFile(snapshotPath).then(() => true, (error: NodeJS.ErrnoException) => {
            if (error.code === 'ENOENT') return false
            throw error
          })
          if (!exists) return captured
          await new Promise(resolve => setTimeout(resolve, 25))
        }
        assert.fail('Codex archive snapshot was not cleaned up after completion')
      },
    )

    const startup = events.find((event) => event.kind === 'startup')
    const argv = startup?.argv ?? []
    const joinedArgs = argv.join(' ')

    assert.match(joinedArgs, /mcp_servers\.chill_vibe_archive\.command=/)
    assert.match(joinedArgs, /archive-recall-mcp\.js/)
    assert.match(joinedArgs, /CHILL_VIBE_ARCHIVE_RECALL_FILE=/)

    const threadStart = events.find((event) => event.method === 'thread/start')
    const developerInstructions = String(threadStart?.params?.developerInstructions ?? '')
    assert.match(developerInstructions, /search_compacted_history/)
    assert.match(developerInstructions, /Do not say an older attachment is unavailable/)
  } finally {
    await rm(capturePath, { force: true }).catch(() => {})
  }
})

test('chat requests allow resuming a saved session without a new prompt', () => {
  const parsed = chatRequestSchema.safeParse({
    ...createRequest({
      provider: 'codex',
      language: 'en',
      prompt: '',
      attachments: [],
      sessionId: 'resume-session-1',
    }),
  })

  assert.equal(parsed.success, true)
})

test('resume args omit an empty prompt when continuing a codex session', () => {
  const args = buildCodexArgs(
    createRequest({
      provider: 'codex',
      language: 'en',
      sessionId: 'resume-session-1',
      prompt: '',
      attachments: [],
    }),
    [],
  )

  assert.deepEqual(args.slice(0, 4), [
    'exec',
    'resume',
    '--json',
    '--skip-git-repo-check',
  ])
  assert.ok(args.includes('resume-session-1'))
  assert.ok(!args.includes(''))
})

test('claude streaming-input args keep the user prompt off argv', () => {
  const longPrompt = 'line\n'.repeat(2000)
  const args = buildClaudeArgs(
    createRequest({
      provider: 'claude',
      model: 'claude-sonnet-4-6',
      language: 'en',
      prompt: longPrompt,
      attachments: [],
    }),
    [],
    { streamingInput: true },
  )

  assert.ok(args.includes('--input-format'))
  assert.ok(args.includes('stream-json'))
  assert.ok(!args.includes(longPrompt), 'streaming-input prompt must be sent over stdin, not argv')
  const systemPromptIndex = args.indexOf('--append-system-prompt')
  assert.notEqual(systemPromptIndex, -1)
  assert.deepEqual(args.slice(systemPromptIndex + 2), [])
})

test('resume args include a fallback prompt when continuing a claude session with no new input', () => {
  const args = buildClaudeArgs(
    createRequest({
      provider: 'claude',
      model: 'claude-sonnet-4-6',
      language: 'en',
      sessionId: 'resume-session-1',
      prompt: '',
      attachments: [],
    }),
    [],
  )

  assert.equal(args[0], '-r')
  assert.equal(args[1], 'resume-session-1')
  assert.ok(!args.includes(''))
  // The Claude CLI treats the trailing positional argument as the user prompt.
  // When resuming a session with no new input we must still pass a non-empty
  // fallback prompt so the CLI has something to continue with — otherwise it
  // errors out with "No deferred tool marker found in the resumed session."
  const systemPromptIndex = args.indexOf('--append-system-prompt')
  assert.notEqual(systemPromptIndex, -1)
  const trailing = args.slice(systemPromptIndex + 2)
  assert.equal(
    trailing.length,
    1,
    `expected exactly one positional prompt after the system prompt flag, got ${JSON.stringify(trailing)}`,
  )
  assert.ok(trailing[0].trim().length > 0, 'fallback prompt must be non-empty')
})

test('claude image attachment prompts follow the documented image-path format', () => {
  const attachmentPath = path.join('D:/tmp', 'screenshots', 'claude image.png')
  const args = buildClaudeArgs(
    createRequest({
      provider: 'claude',
      model: 'claude-sonnet-4-6',
      language: 'en',
      prompt: 'Please inspect the image.',
    }),
    [attachmentPath],
  )
  const promptArg = args.at(-1) ?? ''

  assert.match(promptArg, /^Analyze this image:\n/)
  assert.match(promptArg, /Please inspect the image\./)
  assert.ok(promptArg.includes(attachmentPath))
  assert.ok(!promptArg.includes('Read tool'))
  assert.ok(!promptArg.includes('[Attached image:'))
})

test('claude image runs pre-authorize the attachment directory for native vision reads', () => {
  const attachmentPath = path.join(os.tmpdir(), 'chill-vibe-data', 'attachments', 'claude image.png')
  const args = buildClaudeArgs(
    createRequest({
      provider: 'claude',
      model: 'claude-sonnet-4-6',
      language: 'en',
      prompt: 'Please inspect the image.',
    }),
    [attachmentPath],
    {
      env: {
        HOME: path.join(os.tmpdir(), 'chill-vibe-home'),
      },
      homeDir: path.join(os.tmpdir(), 'chill-vibe-home'),
    },
  )
  const addDirIndex = args.indexOf('--add-dir')
  const settingsIndex = args.indexOf('--settings')

  assert.notEqual(addDirIndex, -1)
  assert.ok(args.includes(path.dirname(attachmentPath)))
  assert.notEqual(settingsIndex, -1)

  const settingsArg = args[settingsIndex + 1] ?? ''
  const parsedSettings = JSON.parse(settingsArg) as {
    permissions?: { additionalDirectories?: string[] }
  }

  assert.ok(parsedSettings.permissions?.additionalDirectories?.includes(path.dirname(attachmentPath)))
})

test('codex exec args default to danger-full-access sandbox for normal chats', () => {
  const args = buildCodexArgs(
    createRequest({
      provider: 'codex',
      language: 'en',
    }),
    [],
  )

  assert.ok(!args.includes('--dangerously-bypass-approvals-and-sandbox'))
  assert.match(args.join(' '), /-c approval_policy="never" --sandbox danger-full-access/)
})

test('codex exec args use workspace-write when outside-workspace writes are disabled', () => {
  const args = buildCodexArgs(
    createRequest({
      provider: 'codex',
      language: 'en',
      agentOutsideWorkspaceWriteEnabled: false,
    }),
    [],
  )

  assert.match(args.join(' '), /-c approval_policy="never" --sandbox workspace-write/)
})

test('normalizes Windows unsigned exit codes back to signed values', () => {
  assert.equal(normalizeProviderExitCode(4294967295), -1)
  assert.equal(normalizeProviderExitCode(1), 1)
  assert.equal(normalizeProviderExitCode(null), null)
})

const writeTestState = async (dataDir: string, workspacePath: string) => {
  const state = createDefaultState(workspacePath, 'en')
  state.settings.cliRoutingEnabled = false
  await writeFile(path.join(dataDir, 'state.json'), JSON.stringify(state, null, 2), 'utf8')
}

const withFakeProviderCommand = async <T>(
  provider: 'codex' | 'claude' | 'gemini',
  scriptSource: string,
  run: (workspacePath: string) => Promise<T>,
) => {
  const tempRoot = path.join(
    os.tmpdir(),
    `chill-vibe-provider-run-${provider}-${Date.now()}-${Math.random().toString(36).slice(2)}`,
  )
  const binDir = path.join(tempRoot, 'bin')
  const dataDir = path.join(tempRoot, 'data')
  const workspacePath = path.join(tempRoot, 'workspace')
  const entrypointPath = path.join(binDir, `${provider}-cli.js`)
  const originalPath = process.env.PATH
  const originalDataDir = process.env.CHILL_VIBE_DATA_DIR
  const originalPlaceholderTimeout = process.env.CHILL_VIBE_TRANSIENT_PLACEHOLDER_TIMEOUT_MS
  const originalLocalFirstByteTimeout = process.env.CHILL_VIBE_LOCAL_PROVIDER_FIRST_BYTE_TIMEOUT_MS
  const originalLocalStallTimeout = process.env.CHILL_VIBE_LOCAL_PROVIDER_STALL_TIMEOUT_MS
  const originalLocalAbsoluteHardCap = process.env.CHILL_VIBE_LOCAL_PROVIDER_ABSOLUTE_HARD_CAP_MS

  await mkdir(binDir, { recursive: true })
  await mkdir(dataDir, { recursive: true })
  await mkdir(workspacePath, { recursive: true })
  await writeTestState(dataDir, workspacePath)
  // 能力探测（server/claude-capabilities.ts）会额外跑一次 `<cli> --help`，
  // 每个后端进程一次。若假 CLI 把它也当成一次真实回合记进 capture，"启动了
  // 几次"的断言就会莫名其妙多一次——而被污染的是**哪条**测试取决于执行顺序，
  // 因为探测结果是进程级缓存的。所以在 shim 层统一短路，让所有假 CLI 免疫。
  const helpGuardedSource = [
    "if (process.argv.slice(2).includes('--help')) {",
    "  process.stdout.write('Usage: fake-cli [options]\\nOptions:\\n  -p, --print   Print response and exit\\n')",
    '  process.exit(0)',
    '}',
    // Don't attach stdin readers to exit-only fixtures. Keep captures of all RPCs intact.
    provider === 'codex' && scriptSource.includes('readline')
      ? [
          "require('node:readline').createInterface({ input: process.stdin }).on('line', line => {",
          "  const { id, method } = JSON.parse(line)",
          "  if (!id) return",
          ...['config/read', 'thread/read', 'thread/inject_items']
            .filter(method => !scriptSource.includes(method))
            .map(method => `  if (method === '${method}') process.stdout.write(JSON.stringify({ id, result: { config: {} } })+'\\n')`),
          "})",
        ].join('\n')
      : '',
    scriptSource,
  ].join('\n')
  await writeFile(entrypointPath, helpGuardedSource, 'utf8')
  await writeNodeEntrypointShim({
    dir: binDir,
    name: provider,
    entrypointPath,
  })

  // where.exe 展开 Windows 的 8.3 短路径。用同一形式排优先级，避免误选真实 CLI。
  const shimDir = await realpath(binDir)
  process.env.PATH = prependPathEntry(shimDir, originalPath ?? '')
  process.env.CHILL_VIBE_DATA_DIR = dataDir

  try {
    assert.equal(path.dirname(await resolveCommand(provider) ?? ''), shimDir, 'expected an isolated test CLI')
    return await run(workspacePath)
  } finally {
    if (typeof originalPath === 'string') {
      process.env.PATH = originalPath
    } else {
      delete process.env.PATH
    }

    if (typeof originalDataDir === 'string') {
      process.env.CHILL_VIBE_DATA_DIR = originalDataDir
    } else {
      delete process.env.CHILL_VIBE_DATA_DIR
    }

    if (typeof originalPlaceholderTimeout === 'string') {
      process.env.CHILL_VIBE_TRANSIENT_PLACEHOLDER_TIMEOUT_MS = originalPlaceholderTimeout
    } else {
      delete process.env.CHILL_VIBE_TRANSIENT_PLACEHOLDER_TIMEOUT_MS
    }

    if (typeof originalLocalFirstByteTimeout === 'string') {
      process.env.CHILL_VIBE_LOCAL_PROVIDER_FIRST_BYTE_TIMEOUT_MS = originalLocalFirstByteTimeout
    } else {
      delete process.env.CHILL_VIBE_LOCAL_PROVIDER_FIRST_BYTE_TIMEOUT_MS
    }

    if (typeof originalLocalStallTimeout === 'string') {
      process.env.CHILL_VIBE_LOCAL_PROVIDER_STALL_TIMEOUT_MS = originalLocalStallTimeout
    } else {
      delete process.env.CHILL_VIBE_LOCAL_PROVIDER_STALL_TIMEOUT_MS
    }

    if (typeof originalLocalAbsoluteHardCap === 'string') {
      process.env.CHILL_VIBE_LOCAL_PROVIDER_ABSOLUTE_HARD_CAP_MS = originalLocalAbsoluteHardCap
    } else {
      delete process.env.CHILL_VIBE_LOCAL_PROVIDER_ABSOLUTE_HARD_CAP_MS
    }

    setProviderRuntimeSettingsOverride(null)

    await rm(tempRoot, { recursive: true, force: true }).catch(() => {})
  }
}

const captureProviderOutcome = async (request: ChatRequest) =>
  new Promise<{ kind: 'done' } | { kind: 'error'; message: string }>((resolve, reject) => {
    void launchProviderRun(request, {
      onSession: () => undefined,
      onDelta: () => undefined,
      onLog: () => undefined,
      onAssistantMessage: () => undefined,
      onActivity: () => undefined,
      onDone: () => resolve({ kind: 'done' }),
      onError: (message) => resolve({ kind: 'error', message }),
    }).then((child) => {
      if (!child) {
        reject(new Error('Expected fake provider command to launch.'))
      }
    }).catch(reject)
  })

const captureProviderEvents = async (request: ChatRequest) =>
  new Promise<
    Array<
      | { kind: 'delta'; content: string; itemId?: string }
      | { kind: 'assistant_message'; itemId: string; content: string }
      | { kind: 'activity'; activity: StreamActivity }
      | { kind: 'done' }
      | { kind: 'error'; message: string }
    >
  >((resolve, reject) => {
    const events: Array<
      | { kind: 'delta'; content: string; itemId?: string }
      | { kind: 'assistant_message'; itemId: string; content: string }
      | { kind: 'activity'; activity: StreamActivity }
      | { kind: 'done' }
      | { kind: 'error'; message: string }
    > = []

    void launchProviderRun(request, {
      onSession: () => undefined,
      onDelta: (content, itemId?: string) => {
        events.push({ kind: 'delta', content, ...(itemId ? { itemId } : {}) })
      },
      onLog: () => undefined,
      onAssistantMessage: (message) => {
        events.push({
          kind: 'assistant_message',
          itemId: message.itemId,
          content: message.content,
        })
      },
      onActivity: (activity) => {
        events.push({ kind: 'activity', activity })
      },
      onDone: () => {
        events.push({ kind: 'done' })
        resolve(events)
      },
      onError: (message) => {
        events.push({ kind: 'error', message })
        resolve(events)
      },
    }).then((child) => {
      if (!child) {
        reject(new Error('Expected fake provider command to launch.'))
      }
    }).catch(reject)
  })

const captureProviderActivities = async (request: ChatRequest) =>
  new Promise<
    Array<
      | { kind: 'activity'; activity: StreamActivity }
      | { kind: 'done' }
      | { kind: 'error'; message: string }
    >
  >((resolve, reject) => {
    const events: Array<
      | { kind: 'activity'; activity: StreamActivity }
      | { kind: 'done' }
      | { kind: 'error'; message: string }
    > = []

    void launchProviderRun(request, {
      onSession: () => undefined,
      onDelta: () => undefined,
      onLog: () => undefined,
      onAssistantMessage: () => undefined,
      onActivity: (activity) => {
        events.push({ kind: 'activity', activity })
      },
      onDone: () => {
        events.push({ kind: 'done' })
        resolve(events)
      },
      onError: (message) => {
        events.push({ kind: 'error', message })
        resolve(events)
      },
    }).then((child) => {
      if (!child) {
        reject(new Error('Expected fake provider command to launch.'))
      }
    }).catch(reject)
  })


/**
 * 这些 Windows 下限只是"别把测试挂死"的护栏，不是被断言的时限。
 *
 * 症状（要防的）：只在 `pnpm test` 全量里红、单跑必绿，且失败是 `kind: 'timeout'`
 *   而不是断言到错误的值 —— 很容易被读成"原生完成判定回归"，把人引去查完全
 *   无辜的模块（AGENTS.md pitfall 249/255 各栽过一次）。
 * 根因：原来的 10s 下限贴着空载耗时（2026-08-11 实测本机单跑 4.4s / 8.1s），
 *   全量并发下磁盘和 CPU 被其它用例占着就窜过去了（同一批实测 18.4s / 33s）。
 * 被否决：把断言改成容忍 timeout —— 那等于把护栏变成"永远绿"，真挂死也发现不了。
 *   按 pitfall 255 给 5 倍余量，真正的挂死仍会在 45s 被兜住。
 */
const providerCaptureWindowsFloorMs = 45_000

const captureProviderStatsWithin = async (request: ChatRequest, timeoutMs = 500) =>
  new Promise<
    | { kind: 'stats'; event: string; endpoint?: string; errorType?: string; alreadyRecorded?: boolean }
    | { kind: 'timeout' }
  >((resolve, reject) => {
    let settled = false
    let child: Awaited<ReturnType<typeof launchProviderRun>> | null = null
    const effectiveTimeoutMs =
      process.platform === 'win32' ? Math.max(timeoutMs, providerCaptureWindowsFloorMs) : timeoutMs
    let timer: ReturnType<typeof setTimeout> | undefined
    const armTimer = () => {
      timer = setTimeout(() => {
        if (settled) return
        settled = true
        child?.kill()
        resolve({ kind: 'timeout' })
      }, effectiveTimeoutMs)
    }

    void launchProviderRun(request, {
      onSession: () => undefined,
      onDelta: () => undefined,
      onLog: () => undefined,
      onAssistantMessage: () => undefined,
      onActivity: () => undefined,
      onStats: (payload: { event: string; endpoint?: string; errorType?: string; alreadyRecorded?: boolean }) => {
        if (settled) return
        settled = true
        if (timer) clearTimeout(timer)
        child?.kill()
        resolve({ kind: 'stats', ...payload })
      },
      onDone: () => {
        if (settled) return
        settled = true
        if (timer) clearTimeout(timer)
        reject(new Error('Expected provider run to emit a stats event.'))
      },
      onError: (message) => {
        if (settled) return
        settled = true
        if (timer) clearTimeout(timer)
        reject(new Error(`Expected stats before provider error: ${message}`))
      },
    } as Parameters<typeof launchProviderRun>[1] & {
      onStats: (payload: {
        event: string
        endpoint?: string
        errorType?: string
        alreadyRecorded?: boolean
      }) => void
    }).then((launchedChild) => {
      child = launchedChild
      if (!launchedChild && !settled) {
        settled = true
        if (timer) clearTimeout(timer)
        reject(new Error('Expected fake provider command to launch.'))
      } else if (launchedChild && !settled) {
        armTimer()
      }
    }).catch((error) => {
      if (settled) return
      settled = true
      if (timer) clearTimeout(timer)
      reject(error)
    })
  })

const captureProviderRecoveryFailureWithin = async (request: ChatRequest, timeoutMs = 500) =>
  new Promise<
    | { kind: 'error'; message: string; recovery: Pick<StreamErrorEvent, 'recoverable' | 'recoveryMode' | 'transientOnly'> }
    | { kind: 'timeout' }
  >((resolve, reject) => {
    let settled = false
    let child: Awaited<ReturnType<typeof launchProviderRun>> | null = null
    const effectiveTimeoutMs =
      process.platform === 'win32' ? Math.max(timeoutMs, providerCaptureWindowsFloorMs) : timeoutMs
    let timer: ReturnType<typeof setTimeout> | undefined
    const armTimer = () => {
      timer = setTimeout(() => {
        if (settled) return
        settled = true
        child?.kill()
        resolve({ kind: 'timeout' })
      }, effectiveTimeoutMs)
    }

    void launchProviderRun(request, {
      onSession: () => undefined,
      onDelta: () => undefined,
      onLog: () => undefined,
      onAssistantMessage: () => undefined,
      onActivity: () => undefined,
      onDone: () => {
        if (settled) return
        settled = true
        if (timer) clearTimeout(timer)
        reject(new Error('Expected provider run to fail.'))
      },
      onError: (message, _hint, recovery) => {
        if (settled) return
        settled = true
        if (timer) clearTimeout(timer)
        resolve({ kind: 'error', message, recovery: recovery ?? {} })
      },
    }).then((launchedChild) => {
      child = launchedChild
      if (!launchedChild && !settled) {
        settled = true
        if (timer) clearTimeout(timer)
        reject(new Error('Expected fake provider command to launch.'))
      } else if (launchedChild && !settled) {
        armTimer()
      }
    }).catch((error) => {
      if (settled) return
      settled = true
      if (timer) clearTimeout(timer)
      reject(error)
    })
  })

const captureProviderRecoveryFailure = async (request: ChatRequest) =>
  new Promise<{
    kind: 'error'
    message: string
    recovery: Pick<StreamErrorEvent, 'recoverable' | 'recoveryMode' | 'transientOnly'>
  }>((resolve, reject) => {
    void launchProviderRun(request, {
      onSession: () => undefined,
      onDelta: () => undefined,
      onLog: () => undefined,
      onAssistantMessage: () => undefined,
      onActivity: () => undefined,
      onDone: () => reject(new Error('Expected provider run to fail.')),
      onError: (message, _hint, recovery) => resolve({ kind: 'error', message, recovery: recovery ?? {} }),
    }).then((child) => {
      if (!child) {
        reject(new Error('Expected fake provider command to launch.'))
      }
    }).catch(reject)
  })

const captureProviderLogs = async (
  request: ChatRequest,
  observer: Partial<Pick<Parameters<typeof launchProviderRun>[1], 'onStats' | 'onDelta' | 'onError' | 'onSession'>> = {},
) =>
  new Promise<
    Array<
      | { kind: 'log'; message: string }
      | { kind: 'done' }
      | { kind: 'error'; message: string }
    >
  >((resolve, reject) => {
    const events: Array<
      | { kind: 'log'; message: string }
      | { kind: 'done' }
      | { kind: 'error'; message: string }
    > = []

    void launchProviderRun(request, {
      onSession: () => undefined,
      onDelta: () => undefined,
      ...observer,
      onLog: (message) => {
        events.push({ kind: 'log', message })
      },
      onAssistantMessage: () => undefined,
      onActivity: () => undefined,
      onDone: () => {
        events.push({ kind: 'done' })
        resolve(events)
      },
      onError: (message, hint, recovery) => {
        observer.onError?.(message, hint, recovery)
        events.push({ kind: 'error', message })
        resolve(events)
      },
    }).then((child) => {
      if (!child) {
        reject(new Error('Expected fake provider command to launch.'))
      }
    }).catch(reject)
  })

const buildFakeCodexAppServerScript = (capturePath: string) =>
  [
    "const fs = require('node:fs')",
    "const readline = require('node:readline')",
    `const capturePath = ${JSON.stringify(capturePath)}`,
    'const appendMessage = (message) => fs.appendFileSync(capturePath, `${JSON.stringify(message)}\\n`, "utf8")',
    "const hasOwn = (value, key) => Object.prototype.hasOwnProperty.call(value ?? {}, key)",
    "const reply = (message) => process.stdout.write(`${JSON.stringify(message)}\\n`)",
    'const rejectUnsupported = (request, keys) => {',
    '  if (keys.some((key) => hasOwn(request.params, key))) {',
    "    reply({ id: request.id, error: { message: 'thread/start.persistFullHistory requires experimentalApi capability' } })",
    '    return true',
    '  }',
    '  return false',
    '}',
    "const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity })",
    "rl.on('line', (line) => {",
    '  if (!line.trim()) {',
    '    return',
    '  }',
    '  const request = JSON.parse(line)',
    '  appendMessage(request)',
    "  if (request.method === 'initialize' && request.id) {",
    '    reply({ id: request.id, result: {} })',
    '    return',
    '  }',
    "  if (request.method === 'config/read') { reply({ id: request.id, result: { config: { developer_instructions: 'CV_PERSONAL_SENTINEL' } } }); return }",
    "  if (request.method === 'thread/start' && request.id) {",
    "    if (rejectUnsupported(request, ['persistExtendedHistory', 'experimentalRawEvents'])) {",
    '      return',
    '    }',
    "    reply({ id: request.id, result: { thread: { id: 'thread-1', status: { type: 'active' } } } })",
    '    return',
    '  }',
    "  if (request.method === 'thread/resume' && request.id) {",
    "    if (rejectUnsupported(request, ['persistExtendedHistory'])) {",
    '      return',
    '    }',
    "    reply({ id: request.id, result: { thread: { id: request.params.threadId, status: { type: 'active' } } } })",
    '    return',
    '  }',
    "  if (request.method === 'turn/start' && request.id) {",
    '    reply({ id: request.id, result: {} })',
    "    reply({ method: 'turn/completed', params: {} })",
    '  }',
    '})',
  ].join('\n')

const buildFakeCodexManagedSandboxScript = (capturePath: string) =>
  [
    "const fs = require('node:fs')",
    "const readline = require('node:readline')",
    `const capturePath = ${JSON.stringify(capturePath)}`,
    'const appendMessage = (message) => fs.appendFileSync(capturePath, `${JSON.stringify(message)}\\n`, "utf8")',
    "const reply = (message) => process.stdout.write(`${JSON.stringify(message)}\\n`)",
    "const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity })",
    "rl.on('line', async (line) => {",
    "  if (!line.trim()) return",
    "  const request = JSON.parse(line)",
    "  appendMessage(request)",
    "  if (request.method === 'initialize' && request.id) { reply({ id: request.id, result: {} }); return }",
    "  if (request.method === 'configRequirements/read' && request.id) {",
    "    reply({ id: request.id, result: { requirements: { allowedApprovalPolicies: ['never'], allowedSandboxModes: ['read-only', 'workspace-write'], allowedPermissionProfiles: { ':read-only': true, ':workspace': true } } } })",
    "    return",
    "  }",
    "  if (request.method === 'thread/start' && request.id) {",
    "    const bridge = process.argv.find(arg => arg.startsWith('mcp_servers.chill_vibe_agents='))",
    "    if (bridge) {",
    "      const url = bridge.split('url=\"')[1].split('\"')[0]",
    "      const response = await fetch(url, { method: 'POST', headers: { authorization: 'Bearer ' + process.env.CHILL_VIBE_AGENT_TOKEN, 'content-type': 'application/json' }, body: JSON.stringify({ id: 1, method: 'tools/list' }) })",
    "      appendMessage({ method: 'delegateAccess', params: { status: response.status } })",
    "    }",
    "    if (request.params.sandbox === 'danger-full-access') {",
    "      reply({ id: request.id, error: { message: 'failed to load configuration: approval_policy = \\\"never\\\" cannot be used because requirements do not allow sandbox_mode = \\\"danger-full-access\\\"; Codex would fall back to read-only permissions with approvals disabled.' } })",
    "      return",
    "    }",
    "    reply({ id: request.id, result: { thread: { id: 'thread-managed-sandbox', status: { type: 'active' } } } })",
    "    return",
    "  }",
    "  if (request.method === 'turn/start' && request.id) {",
    "    reply({ id: request.id, result: {} })",
    "    reply({ method: 'turn/completed', params: {} })",
    "  }",
    "})",
  ].join('\n')

const buildFakeCodexSafetyHandshakeScript = (capturePath: string, persistTrust = true) =>
  [
    "const fs = require('node:fs')",
    "const readline = require('node:readline')",
    `const capturePath = ${JSON.stringify(capturePath)}`,
    'const appendMessage = (message) => fs.appendFileSync(capturePath, `${JSON.stringify(message)}\\n`, "utf8")',
    "const reply = (message) => process.stdout.write(`${JSON.stringify(message)}\\n`)",
    "let trusted = false",
    "appendMessage({ kind: 'startup', argv: process.argv.slice(2), env: { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE, CODEX_HOME: process.env.CODEX_HOME, hookCommand: process.env.CHILL_VIBE_CODEX_SAFETY_HOOK_COMMAND, protectedWorkspace: process.env.CHILL_VIBE_PROTECTED_WORKSPACE, guardExecutable: process.env.CHILL_VIBE_CODEX_GUARD_EXECUTABLE, guardScript: process.env.CHILL_VIBE_CODEX_GUARD_SCRIPT } })",
    "const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity })",
    "rl.on('line', (line) => {",
    "  if (!line.trim()) return",
    "  const request = JSON.parse(line)",
    "  appendMessage(request)",
    "  if (request.method === 'initialize' && request.id) { reply({ id: request.id, result: {} }); return }",
    "  if (request.method === 'hooks/list' && request.id) {",
    "    reply({ id: request.id, result: { data: [{ cwd: request.params.cwds[0], hooks: [{ key: '<session-flags>/config.toml:pre_tool_use:0:0', eventName: 'pre_tool_use', handlerType: 'command', isManaged: false, matcher: 'Bash|apply_patch|Edit|Write|NotebookEdit', command: process.env.CHILL_VIBE_CODEX_SAFETY_HOOK_COMMAND, timeoutSec: 5, statusMessage: 'Chill Vibe safety check', sourcePath: '<session-flags>/config.toml', source: 'sessionFlags', pluginId: null, displayOrder: 0, enabled: true, currentHash: 'sha256:chill-vibe-safety', trustStatus: trusted ? 'trusted' : 'untrusted' }], warnings: [], errors: [] }] } })",
    "    return",
    "  }",
    `  if (request.method === 'config/batchWrite' && request.id) { trusted = ${persistTrust ? 'true' : 'false'}; reply({ id: request.id, result: { status: 'ok' } }); return }`,
    "  if (request.method === 'thread/start' && request.id) { reply({ id: request.id, result: { thread: { id: 'thread-safety', status: { type: 'active' } } } }); return }",
    "  if (request.method === 'turn/start' && request.id) { reply({ id: request.id, result: {} }); reply({ method: 'turn/completed', params: {} }) }",
    "})",
  ].join('\n')

const buildFakeCodexArchiveRecallScript = (capturePath: string) =>
  [
    "const fs = require('node:fs')",
    "const readline = require('node:readline')",
    `const capturePath = ${JSON.stringify(capturePath)}`,
    'const appendMessage = (message) => fs.appendFileSync(capturePath, `${JSON.stringify(message)}\\n`, "utf8")',
    "const reply = (message) => process.stdout.write(`${JSON.stringify(message)}\\n`)",
    "appendMessage({ kind: 'startup', argv: process.argv.slice(2) })",
    "const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity })",
    "rl.on('line', (line) => {",
    '  if (!line.trim()) {',
    '    return',
    '  }',
    '  const request = JSON.parse(line)',
    '  appendMessage(request)',
    "  if (request.method === 'initialize' && request.id) {",
    '    reply({ id: request.id, result: {} })',
    '    return',
    '  }',
    "  if (request.method === 'thread/start' && request.id) {",
    "    reply({ id: request.id, result: { thread: { id: 'thread-1', status: { type: 'active' } } } })",
    '    return',
    '  }',
    "  if (request.method === 'turn/start' && request.id) {",
    '    reply({ id: request.id, result: {} })',
    "    reply({ method: 'turn/completed', params: {} })",
    '  }',
    '})',
  ].join('\n')

const buildFakeCodexIdleResumeScript = (capturePath: string) =>
  [
    "const fs = require('node:fs')",
    "const readline = require('node:readline')",
    `const capturePath = ${JSON.stringify(capturePath)}`,
    'const appendMessage = (message) => fs.appendFileSync(capturePath, `${JSON.stringify(message)}\\n`, "utf8")',
    "const reply = (message) => process.stdout.write(`${JSON.stringify(message)}\\n`)",
    "const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity })",
    "rl.on('line', (line) => {",
    '  if (!line.trim()) {',
    '    return',
    '  }',
    '  const request = JSON.parse(line)',
    '  appendMessage(request)',
    "  if (request.method === 'initialize' && request.id) {",
    '    reply({ id: request.id, result: {} })',
    '    return',
    '  }',
    "  if (request.method === 'thread/resume' && request.id) {",
    "    reply({ id: request.id, result: { thread: { id: request.params.threadId, status: { type: 'idle' } } } })",
    '    return',
    '  }',
    "  if (request.method === 'turn/start' && request.id) {",
    '    reply({ id: request.id, result: { turn: { id: "turn-1", status: "inProgress", items: [], error: null } } })',
    "    reply({ method: 'turn/completed', params: {} })",
    '  }',
    '})',
  ].join('\n')

const buildFakeCodexActiveResumeScript = (capturePath: string) =>
  [
    "const fs = require('node:fs')",
    "const readline = require('node:readline')",
    `const capturePath = ${JSON.stringify(capturePath)}`,
    'const appendMessage = (message) => fs.appendFileSync(capturePath, `${JSON.stringify(message)}\\n`, "utf8")',
    "const reply = (message) => process.stdout.write(`${JSON.stringify(message)}\\n`)",
    "const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity })",
    "rl.on('line', (line) => {",
    '  if (!line.trim()) {',
    '    return',
    '  }',
    '  const request = JSON.parse(line)',
    '  appendMessage(request)',
    "  if (request.method === 'initialize' && request.id) {",
    '    reply({ id: request.id, result: {} })',
    '    return',
    '  }',
    "  if (request.method === 'thread/resume' && request.id) {",
    "    reply({ id: request.id, result: { thread: { id: request.params.threadId, status: { type: 'active' } } } })",
    '    return',
    '  }',
    "  if (request.method === 'turn/start' && request.id) {",
    '    reply({ id: request.id, result: { turn: { id: "turn-1", status: "inProgress", items: [], error: null } } })',
    "    reply({ method: 'turn/completed', params: {} })",
    '  }',
    '})',
  ].join('\n')

const buildFakeCodexEmptyRolloutResumeScript = (
  capturePath: string,
  resumeError = 'failed to load rollout C:\\Users\\tester\\.codex\\sessions\\2026\\04\\17\\rollout-stale.jsonl: empty session file',
  busyAttempts = Infinity,
) =>
  [
    "const fs = require('node:fs')",
    "const readline = require('node:readline')",
    `const capturePath = ${JSON.stringify(capturePath)}`,
    'const appendMessage = (message) => fs.appendFileSync(capturePath, `${JSON.stringify(message)}\\n`, "utf8")',
    "const reply = (message) => process.stdout.write(`${JSON.stringify(message)}\\n`)",
    "const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity })",
    "rl.on('line', (line) => {",
    '  if (!line.trim()) {',
    '    return',
    '  }',
    '  const request = JSON.parse(line)',
    '  appendMessage(request)',
    "  if (request.method === 'initialize' && request.id) {",
    '    reply({ id: request.id, result: {} })',
    '    return',
    '  }',
    "  if (request.method === 'thread/resume' && request.id) {",
    `    if ((rl.attempts = (rl.attempts || 0) + 1) > ${busyAttempts}) {`,
    '      reply({ id: request.id, result: { thread: { id: request.params.threadId } } })',
    '      return',
    '    }',
    `    reply({ id: request.id, error: { message: ${JSON.stringify(resumeError)} } })`,
    '    return',
    '  }',
    "  if (request.method === 'thread/fork' && request.id) {",
    "    reply({ id: request.id, result: { thread: { id: 'thread-fork' } } })",
    '    return',
    '  }',
    "  if (request.method === 'thread/compact/start' && request.id) {",
    '    reply({ id: request.id, result: {} })',
    "    reply({ method: 'item/completed', params: { item: { id: 'compact-item', type: 'contextCompaction' } } })",
    '    return',
    '  }',
    "  if (request.method === 'thread/start' && request.id) {",
    "    reply({ id: request.id, result: { thread: { id: 'thread-fresh', status: { type: 'active' } } } })",
    '    return',
    '  }',
    "  if (request.method === 'turn/start' && request.id) {",
    '    reply({ id: request.id, result: { turn: { id: "turn-1", status: "inProgress", items: [], error: null } } })',
    "    reply({ method: 'turn/completed', params: {} })",
    '  }',
    '})',
  ].join('\n')


// 回放 2026-08-14 用 scripts/probe-codex-app-server.mjs 对真实上游抓到的事件序列：
// codex 对 5xx 自动重连 5 次，每次一条 willRetry:true 的 error（message 只是「Reconnecting
// N/5」，真因藏在 additionalDetails），耗尽后才发 willRetry:false 的终态。
const upstreamNoChannelDetail =
  'unexpected status 503 Service Unavailable: No available channel for model gpt-9.9-nonexistent under group CodeX-Sale (distributor), url: https://relay-a.example/v1/responses'

const buildFakeCodexRetryingUpstreamErrorScript = (
  capturePath: string,
  options: { recover?: boolean; repeatDisconnect?: boolean; detail?: string } = {},
) =>
  [
    "const fs = require('node:fs')",
    "const readline = require('node:readline')",
    `const capturePath = ${JSON.stringify(capturePath)}`,
    'const appendMessage = (message) => fs.appendFileSync(capturePath, `${JSON.stringify(message)}\\n`, "utf8")',
    "const reply = (message) => process.stdout.write(`${JSON.stringify(message)}\\n`)",
    `const detail = ${JSON.stringify(options.detail ?? upstreamNoChannelDetail)}`,
    "const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity })",
    "rl.on('line', (line) => {",
    '  if (!line.trim()) {',
    '    return',
    '  }',
    '  const request = JSON.parse(line)',
    '  appendMessage(request)',
    "  if (request.method === 'initialize' && request.id) {",
    '    reply({ id: request.id, result: {} })',
    '    return',
    '  }',
    "  if (request.method === 'thread/start' && request.id) {",
    "    reply({ id: request.id, result: { thread: { id: 'thread-1', status: { type: 'active' } } } })",
    '    return',
    '  }',
    "  if (request.method === 'turn/start' && request.id) {",
    '    reply({ id: request.id, result: { turn: { id: "turn-1", status: "inProgress", items: [], error: null } } })',
    '    for (let attempt = 1; attempt <= 5; attempt += 1) {',
    "      reply({ method: 'error', params: { error: { message: `Reconnecting... ${attempt}/5`, codexErrorInfo: { responseStreamDisconnected: { httpStatusCode: 503 } }, additionalDetails: detail }, willRetry: true, threadId: 'thread-1', turnId: 'turn-1' } })",
    '    }',
    ...(options.recover ? [
      "    reply({ method: 'item/agentMessage/delta', params: { itemId: 'retry-placeholder', delta: 'Reconnecting... 5/5' } })",
      "    reply({ method: 'item/agentMessage/delta', params: { itemId: 'reply-1', delta: 'Recovered answer.' } })",
      ...(options.repeatDisconnect ? [
        "    reply({ method: 'error', params: { error: { message: detail }, willRetry: true, threadId: 'thread-1', turnId: 'turn-1' } })",
        "    reply({ method: 'item/agentMessage/delta', params: { itemId: 'reply-2', delta: 'Recovered again.' } })",
      ] : []),
      "    reply({ method: 'turn/completed', params: {} })",
    ] : [
      "    reply({ method: 'error', params: { error: { message: detail, codexErrorInfo: 'other', additionalDetails: null }, willRetry: false, threadId: 'thread-1', turnId: 'turn-1' } })",
    ]),
    '  }',
    '})',
  ].join('\n')

const buildFakeCodexMissingSessionPathResumeScript = (capturePath: string) =>
  [
    "const fs = require('node:fs')",
    "const readline = require('node:readline')",
    `const capturePath = ${JSON.stringify(capturePath)}`,
    'const appendMessage = (message) => fs.appendFileSync(capturePath, `${JSON.stringify(message)}\n`, "utf8")',
    "const reply = (message) => process.stdout.write(`${JSON.stringify(message)}\n`)",
    "const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity })",
    "rl.on('line', (line) => {",
    '  if (!line.trim()) {',
    '    return',
    '  }',
    '  const request = JSON.parse(line)',
    '  appendMessage(request)',
    "  if (request.method === 'initialize' && request.id) {",
    '    reply({ id: request.id, result: {} })',
    '    return',
    '  }',
    "  if (request.method === 'thread/resume' && request.id) {",
    "    reply({ id: request.id, error: { message: 'No session path found for thread id stale-rollout-session' } })",
    '    return',
    '  }',
    "  if (request.method === 'thread/start' && request.id) {",
    "    reply({ id: request.id, result: { thread: { id: 'thread-fresh', status: { type: 'active' } } } })",
    '    return',
    '  }',
    "  if (request.method === 'turn/start' && request.id) {",
    '    reply({ id: request.id, result: { turn: { id: "turn-1", status: "inProgress", items: [], error: null } } })',
    "    reply({ method: 'turn/completed', params: {} })",
    '  }',
    '})',
  ].join('\n')

const buildFakeCodexNoRolloutFoundResumeScript = (capturePath: string) =>
  [
    "const fs = require('node:fs')",
    "const readline = require('node:readline')",
    `const capturePath = ${JSON.stringify(capturePath)}`,
    'const appendMessage = (message) => fs.appendFileSync(capturePath, `${JSON.stringify(message)}\\n`, "utf8")',
    "const reply = (message) => process.stdout.write(`${JSON.stringify(message)}\\n`)",
    "const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity })",
    "rl.on('line', (line) => {",
    '  if (!line.trim()) {',
    '    return',
    '  }',
    '  const request = JSON.parse(line)',
    '  appendMessage(request)',
    "  if (request.method === 'initialize' && request.id) {",
    '    reply({ id: request.id, result: {} })',
    '    return',
    '  }',
    "  if (request.method === 'thread/resume' && request.id) {",
    "    reply({ id: request.id, error: { message: 'no rollout found for thread id 082eba38-c11f-4a90-b577-54bc312faac3' } })",
    '    return',
    '  }',
    "  if (request.method === 'thread/start' && request.id) {",
    "    reply({ id: request.id, result: { thread: { id: 'thread-fresh', status: { type: 'active' } } } })",
    '    return',
    '  }',
    "  if (request.method === 'turn/start' && request.id) {",
    '    reply({ id: request.id, result: { turn: { id: "turn-1", status: "inProgress", items: [], error: null } } })',
    "    reply({ method: 'turn/completed', params: {} })",
    '  }',
    '})',
  ].join('\n')

const buildFakeCodexImageItemsScript = (savedPath = 'C:/Users/demo/.codex/generated_images/s/exec-gen-1.png') =>
  [
    "const readline = require('node:readline')",
    "const reply = (message) => process.stdout.write(`${JSON.stringify(message)}\\n`)",
    "const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity })",
    "rl.on('line', (line) => {",
    '  if (!line.trim()) {',
    '    return',
    '  }',
    '  const request = JSON.parse(line)',
    "  if (request.method === 'initialize' && request.id) {",
    '    reply({ id: request.id, result: {} })',
    '    return',
    '  }',
    "  if (request.method === 'thread/start' && request.id) {",
    "    reply({ id: request.id, result: { thread: { id: 'thread-1', status: { type: 'active' } } } })",
    '    return',
    '  }',
    "  if (request.method === 'turn/start' && request.id) {",
    '    reply({ id: request.id, result: {} })',
    `    reply({ method: 'item/completed', params: { item: { id: 'exec-gen-1', type: 'imageGeneration', status: 'completed', result: 'iVBORw0KGgo=', savedPath: ${JSON.stringify(savedPath)} } } })`,
    "    for (const id of ['view-1', 'view-2']) reply({ method: 'item/completed', params: { item: { id, type: 'imageView', path: 'C:/Users/demo/view.png' } } })",
    "    reply({ method: 'item/completed', params: { item: { id: 'result', type: 'agentMessage', text: '![result](C:/Users/demo/view.png)' } } })",
    "    reply({ method: 'turn/completed', params: {} })",
    '  }',
    '})',
  ].join('\n')

const buildFakeCodexInlineImageScript = (result = 'iVBORw0KGgo=') =>
  [
    "const readline = require('node:readline')",
    "const reply = (message) => process.stdout.write(`${JSON.stringify(message)}\\n`)",
    "const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity })",
    "rl.on('line', (line) => {",
    '  if (!line.trim()) {',
    '    return',
    '  }',
    '  const request = JSON.parse(line)',
    "  if (request.method === 'initialize' && request.id) {",
    '    reply({ id: request.id, result: {} })',
    '    return',
    '  }',
    "  if (request.method === 'thread/start' && request.id) {",
    "    reply({ id: request.id, result: { thread: { id: 'thread-1', status: { type: 'active' } } } })",
    '    return',
    '  }',
    "  if (request.method === 'turn/start' && request.id) {",
    '    reply({ id: request.id, result: {} })',
    `    reply({ method: 'item/completed', params: { item: { id: 'exec-inline-1', type: 'imageGeneration', status: 'completed', result: ${JSON.stringify(result)} } } })`,
    "    reply({ method: 'turn/completed', params: {} })",
    '  }',
    '})',
  ].join('\n')

const buildFakeCodexDeltaThenAssistantMessageScript = () =>
  [
    "const readline = require('node:readline')",
    "const reply = (message) => process.stdout.write(`${JSON.stringify(message)}\\n`)",
    "const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity })",
    "rl.on('line', (line) => {",
    '  if (!line.trim()) {',
    '    return',
    '  }',
    '  const request = JSON.parse(line)',
    "  if (request.method === 'initialize' && request.id) {",
    '    reply({ id: request.id, result: {} })',
    '    return',
    '  }',
    "  if (request.method === 'thread/start' && request.id) {",
    "    reply({ id: request.id, result: { thread: { id: 'thread-1', status: { type: 'active' } } } })",
    '    return',
    '  }',
    "  if (request.method === 'turn/start' && request.id) {",
    '    reply({ id: request.id, result: {} })',
    "    reply({ method: 'item/agentMessage/delta', params: { itemId: 'assistant-item-1', delta: 'First paragraph Second paragraph' } })",
    "    reply({ method: 'item/completed', params: { item: { id: 'assistant-item-1', type: 'agentMessage', text: 'First paragraph\\n\\nSecond paragraph' } } })",
    "    reply({ method: 'turn/completed', params: {} })",
    '  }',
    '})',
  ].join('\n')

const buildFakeCodexDeltaWhitespaceChunksScript = () =>
  [
    "const readline = require('node:readline')",
    "const reply = (message) => process.stdout.write(`${JSON.stringify(message)}\\n`)",
    "const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity })",
    "rl.on('line', (line) => {",
    '  if (!line.trim()) {',
    '    return',
    '  }',
    '  const request = JSON.parse(line)',
    "  if (request.method === 'initialize' && request.id) {",
    '    reply({ id: request.id, result: {} })',
    '    return',
    '  }',
    "  if (request.method === 'thread/start' && request.id) {",
    "    reply({ id: request.id, result: { thread: { id: 'thread-1', status: { type: 'active' } } } })",
    '    return',
    '  }',
    "  if (request.method === 'turn/start' && request.id) {",
    '    reply({ id: request.id, result: {} })',
    "    reply({ method: 'item/agentMessage/delta', params: { itemId: 'assistant-item-1', delta: 'First paragraph' } })",
    "    reply({ method: 'item/agentMessage/delta', params: { itemId: 'assistant-item-1', delta: '\\n\\n' } })",
    "    reply({ method: 'item/agentMessage/delta', params: { itemId: 'assistant-item-1', delta: 'Second paragraph' } })",
    "    reply({ method: 'item/completed', params: { item: { id: 'assistant-item-1', type: 'agentMessage', text: 'First paragraph\\n\\nSecond paragraph' } } })",
    "    reply({ method: 'turn/completed', params: {} })",
    '  }',
    '})',
  ].join('\n')

const buildFakeCodexCommentaryDeltaScript = () =>
  [
    "const readline = require('node:readline')",
    "const reply = (message) => process.stdout.write(`${JSON.stringify(message)}\\n`)",
    "const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity })",
    "rl.on('line', (line) => {",
    '  if (!line.trim()) {',
    '    return',
    '  }',
    '  const request = JSON.parse(line)',
    "  if (request.method === 'initialize' && request.id) {",
    '    reply({ id: request.id, result: {} })',
    '    return',
    '  }',
    "  if (request.method === 'thread/start' && request.id) {",
    "    reply({ id: request.id, result: { thread: { id: 'thread-1', status: { type: 'active' } } } })",
    '    return',
    '  }',
    "  if (request.method === 'turn/start' && request.id) {",
    '    reply({ id: request.id, result: {} })',
    `    reply({ method: 'item/agentMessage/delta', params: { itemId: 'assistant-item-1', delta: ${JSON.stringify('{"commentary":[{"text":"先确认 JSON 结构，再精确读取锻炉和候选效果。"}]}')} } })`,
    `    reply({ method: 'item/completed', params: { item: { id: 'assistant-item-1', type: 'agentMessage', text: ${JSON.stringify('{"commentary":[{"text":"先确认 JSON 结构，再精确读取锻炉和候选效果。"}]}')} } } })`,
    "    reply({ method: 'turn/completed', params: {} })",
    '  }',
    '})',
  ].join('\n')

const buildFakeCodexDuplicateCompactionScript = () =>
  [
    "const readline = require('node:readline')",
    "const reply = (message) => process.stdout.write(`${JSON.stringify(message)}\\n`)",
    "const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity })",
    "rl.on('line', (line) => {",
    '  if (!line.trim()) {',
    '    return',
    '  }',
    '  const request = JSON.parse(line)',
    "  if (request.method === 'initialize' && request.id) {",
    '    reply({ id: request.id, result: {} })',
    '    return',
    '  }',
    "  if (request.method === 'thread/start' && request.id) {",
    "    reply({ id: request.id, result: { thread: { id: 'thread-1', status: { type: 'active' } } } })",
    '    return',
    '  }',
    "  if (request.method === 'turn/start' && request.id) {",
    '    reply({ id: request.id, result: {} })',
    "    reply({ method: 'item/completed', params: { item: { id: 'compact-item-1', type: 'contextCompaction' } } })",
    "    reply({ method: 'thread/compacted', params: { turnId: 'turn-1' } })",
    "    reply({ method: 'turn/completed', params: {} })",
    '  }',
    '})',
  ].join('\n')

const buildFakeCodexSubAgentStatusScript = (completionViaActivity = false, childCompletesFirst = false) =>
  [
    "const readline = require('node:readline')",
    "const reply = (message) => process.stdout.write(`${JSON.stringify(message)}\\n`)",
    "const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity })",
    "rl.on('line', (line) => {",
    "  if (!line.trim()) return",
    "  const request = JSON.parse(line)",
    "  if (request.method === 'initialize' && request.id) { reply({ id: request.id, result: {} }); return }",
    "  if (request.method === 'thread/start' && request.id) {",
    "    reply({ id: request.id, result: { thread: { id: 'thread-root', parentThreadId: null, status: { type: 'active' } } } })",
    "    return",
    "  }",
    "  if (request.method === 'turn/start' && request.id) {",
    "    reply({ id: request.id, result: { turn: { id: 'turn-root', status: 'inProgress', items: [] } } })",
    "    reply({ method: 'thread/started', params: { thread: { id: 'thread-child', parentThreadId: 'thread-root', agentNickname: 'Robie', agentRole: 'explorer', status: { type: 'active', activeFlags: [] } } } })",
    "    reply({ method: 'item/completed', params: { threadId: 'thread-root', turnId: 'turn-root', item: { id: 'spawn-child', type: 'subAgentActivity', kind: 'started', agentThreadId: 'thread-child', agentPath: '/root/reviewer' } } })",
    "    reply({ method: 'item/agentMessage/delta', params: { threadId: 'thread-child', turnId: 'turn-child', itemId: 'child-message', delta: 'CHILD DELTA MUST NOT LEAK' } })",
    "    reply({ method: 'item/started', params: { threadId: 'thread-child', turnId: 'turn-child', item: { id: 'child-command', type: 'commandExecution', command: 'pnpm test', aggregatedOutput: 'CHILD OUTPUT MUST NOT LEAK' } } })",
    "    reply({ method: 'item/completed', params: { threadId: 'thread-root', turnId: 'turn-root', item: { id: 'parent-message', type: 'agentMessage', text: 'Parent answer' } } })",
    ...(!childCompletesFirst ? ["    reply({ method: 'turn/completed', params: { threadId: 'thread-root', turn: { id: 'turn-root', status: 'completed', items: [] } } })"] : []),
    "    setTimeout(() => {",
    "      reply({ method: 'item/completed', params: { threadId: 'thread-child', turnId: 'turn-child', item: { id: 'child-command', type: 'commandExecution', command: 'pnpm test', aggregatedOutput: 'CHILD OUTPUT MUST NOT LEAK', exitCode: 0 } } })",
    completionViaActivity
      ? "      reply({ method: 'item/completed', params: { threadId: 'thread-root', turnId: 'turn-root', item: { id: 'child-completed', type: 'subAgentActivity', kind: 'completed', agentThreadId: 'thread-child', agentPath: '/root/reviewer' } } })"
      : "      reply({ method: 'turn/completed', params: { threadId: 'thread-child', turn: { id: 'turn-child', status: 'completed', items: [] } } })",
    ...(childCompletesFirst ? ["      reply({ method: 'turn/completed', params: { threadId: 'thread-root', turn: { id: 'turn-root', status: 'completed', items: [] } } })"] : []),
    ...(completionViaActivity ? ["      setTimeout(() => { reply({ method: 'error', params: { threadId: 'thread-root', message: 'Completed child still blocks root', willRetry: false } }) }, 150)"] : []),
    "    }, 25)",
    "  }",
    "})",
  ].join('\n')

const buildFakeCodexSilentSubAgentAfterRootCompletionScript = (afterCompletion = '', onRequest = '') =>
  [
    'let started = false',
    "const readline = require('node:readline')",
    "const reply = (message) => process.stdout.write(`${JSON.stringify(message)}\\n`)",
    "const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity })",
    "rl.on('line', (line) => {",
    "  if (!line.trim()) return",
    "  const request = JSON.parse(line)",
    "  if (request.method === 'initialize' && request.id) { reply({ id: request.id, result: {} }); return }",
    "  if (request.method === 'thread/start' && request.id) {",
    "    reply({ id: request.id, result: { thread: { id: 'thread-root', parentThreadId: null, status: { type: 'active' } } } })",
    "    return",
    "  }",
    onRequest,
    "  if (request.method === 'turn/start' && request.id) {",
    '    started = true',
    "    reply({ id: request.id, result: { turn: { id: 'turn-root', status: 'inProgress', items: [] } } })",
    "    reply({ method: 'thread/started', params: { thread: { id: 'thread-child', parentThreadId: 'thread-root', status: { type: 'active' } } } })",
    "    reply({ method: 'item/completed', params: { threadId: 'thread-root', item: { id: 'spawn-child', type: 'subAgentActivity', kind: 'started', agentThreadId: 'thread-child', agentPath: '/root/worker' } } })",
    "    reply({ method: 'turn/completed', params: { threadId: 'thread-root', turn: { id: 'turn-root', status: 'completed', items: [] } } })",
    afterCompletion,
    "    setInterval(() => {}, 1000)",
    "  }",
    "})",
  ].join('\n')

// 子代理仍在运行时 app-server 进程提前退出，模拟真实 CLI 丢失终态通知的收尾路径。
const buildFakeCodexSubAgentProcessCloseScript = () =>
  [
    "const readline = require('node:readline')",
    "const reply = (message) => process.stdout.write(`${JSON.stringify(message)}\\n`)",
    "const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity })",
    "rl.on('line', (line) => {",
    "  if (!line.trim()) return",
    "  const request = JSON.parse(line)",
    "  if (request.method === 'initialize' && request.id) { reply({ id: request.id, result: {} }); return }",
    "  if (request.method === 'thread/start' && request.id) {",
    "    reply({ id: request.id, result: { thread: { id: 'thread-root', parentThreadId: null, status: { type: 'active' } } } })",
    "    return",
    "  }",
    "  if (request.method === 'turn/start' && request.id) {",
    "    reply({ id: request.id, result: { turn: { id: 'turn-root', status: 'inProgress', items: [] } } })",
    "    reply({ method: 'thread/started', params: { thread: { id: 'thread-child', parentThreadId: 'thread-root', agentNickname: 'Robie', agentRole: 'explorer', status: { type: 'active' } } } })",
    "    reply({ method: 'item/completed', params: { threadId: 'thread-root', turnId: 'turn-root', item: { id: 'spawn-child', type: 'subAgentActivity', kind: 'started', agentThreadId: 'thread-child', agentPath: '/root/reviewer' } } })",
    "    reply({ method: 'item/completed', params: { threadId: 'thread-root', turnId: 'turn-root', item: { id: 'parent-message', type: 'agentMessage', text: 'Parent answer' } } })",
    "    setTimeout(() => process.exit(0), 25)",
    "  }",
    "})",
  ].join('\n')

const buildFakeCodexSilentOpenCommandScript = () =>
  [
    "const readline = require('node:readline')",
    "const reply = (message) => process.stdout.write(`${JSON.stringify(message)}\\n`)",
    "const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity })",
    "rl.on('line', (line) => {",
    "  if (!line.trim()) return",
    "  const request = JSON.parse(line)",
    "  if (request.method === 'initialize' && request.id) { reply({ id: request.id, result: {} }); return }",
    "  if (request.method === 'thread/start' && request.id) {",
    "    reply({ id: request.id, result: { thread: { id: 'thread-root', parentThreadId: null, status: { type: 'active' } } } })",
    "    return",
    "  }",
    "  if (request.method === 'turn/start' && request.id) {",
    "    reply({ id: request.id, result: { turn: { id: 'turn-root', status: 'inProgress', items: [] } } })",
    "    reply({ method: 'item/started', params: { threadId: 'thread-root', turnId: 'turn-root', item: { id: 'command-1', type: 'commandExecution', status: 'inProgress', command: 'long-running command' } } })",
    "    setInterval(() => {}, 1000)",
    "  }",
    "})",
  ].join('\n')

const buildFakeCodexLegacyAppServerScript = (capturePath: string) =>
  [
    "const fs = require('node:fs')",
    "const readline = require('node:readline')",
    `const capturePath = ${JSON.stringify(capturePath)}`,
    "const argv = process.argv.slice(2)",
    'const appendMessage = (message) => fs.appendFileSync(capturePath, `${JSON.stringify(message)}\\n`, "utf8")',
    "const reply = (message) => process.stdout.write(`${JSON.stringify(message)}\\n`)",
    "if (argv.includes('--listen')) {",
    "  process.stderr.write(\"error: unexpected argument '--listen' found\\n\")",
    "  process.exit(2)",
    '}',
    "const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity })",
    "rl.on('line', (line) => {",
    '  if (!line.trim()) {',
    '    return',
    '  }',
    '  const request = JSON.parse(line)',
    '  appendMessage(request)',
    "  if (request.method === 'initialize' && request.id) {",
    '    reply({ id: request.id, result: {} })',
    '    return',
    '  }',
    "  if (request.method === 'thread/start' && request.id) {",
    "    reply({ id: request.id, result: { thread: { id: 'thread-legacy', status: { type: 'active' } } } })",
    '    return',
    '  }',
    "  if (request.method === 'turn/start' && request.id) {",
    '    reply({ id: request.id, result: {} })',
    "    reply({ method: 'turn/completed', params: {} })",
    '  }',
    '})',
  ].join('\n')

const buildFakeCodexLegacyTurnEffortScript = (capturePath: string) =>
  [
    "const fs = require('node:fs')",
    "const readline = require('node:readline')",
    `const capturePath = ${JSON.stringify(capturePath)}`,
    'const appendMessage = (message) => fs.appendFileSync(capturePath, `${JSON.stringify(message)}\\n`, "utf8")',
    "const hasOwn = (value, key) => Object.prototype.hasOwnProperty.call(value ?? {}, key)",
    "const reply = (message) => process.stdout.write(`${JSON.stringify(message)}\\n`)",
    "const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity })",
    "rl.on('line', (line) => {",
    '  if (!line.trim()) {',
    '    return',
    '  }',
    '  const request = JSON.parse(line)',
    '  appendMessage(request)',
    "  if (request.method === 'initialize' && request.id) {",
    '    reply({ id: request.id, result: {} })',
    '    return',
    '  }',
    "  if (request.method === 'thread/start' && request.id) {",
    "    reply({ id: request.id, result: { thread: { id: 'thread-turn-effort-legacy', status: { type: 'active' } } } })",
    '    return',
    '  }',
    "  if (request.method === 'turn/start' && request.id) {",
    "    if (hasOwn(request.params, 'effort')) {",
    "      reply({ id: request.id, error: { message: 'turn/start.effort requires newer Codex CLI support' } })",
    '      return',
    '    }',
    '    reply({ id: request.id, result: { turn: { id: "turn-1", status: "inProgress", items: [], error: null } } })',
    "    reply({ method: 'turn/completed', params: {} })",
    '  }',
    '})',
  ].join('\n')

const buildFakeCodexLegacyAgentParamsScript = (capturePath: string) =>
  [
    "const fs = require('node:fs')",
    "const readline = require('node:readline')",
    `const capturePath = ${JSON.stringify(capturePath)}`,
    'const appendMessage = (message) => fs.appendFileSync(capturePath, `${JSON.stringify(message)}\\n`, "utf8")',
    "const hasOwn = (value, key) => Object.prototype.hasOwnProperty.call(value ?? {}, key)",
    "const reply = (message) => process.stdout.write(`${JSON.stringify(message)}\\n`)",
    "const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity })",
    "rl.on('line', (line) => {",
    '  if (!line.trim()) return',
    '  const request = JSON.parse(line)',
    '  appendMessage(request)',
    "  if (request.method === 'initialize' && request.id) {",
    '    reply({ id: request.id, result: {} })',
    '    return',
    '  }',
    "  if (request.method === 'thread/start' && request.id) {",
    "    reply({ id: request.id, result: { thread: { id: 'thread-1', status: { type: 'active' } } } })",
    '    return',
    '  }',
    "  if (request.method === 'turn/start' && request.id) {",
    "    if (hasOwn(request.params, 'personality') || hasOwn(request.params, 'serviceTier')) {",
    "      reply({ id: request.id, error: { message: 'turn/start.personality requires newer Codex CLI support' } })",
    '      return',
    '    }',
    '    reply({ id: request.id, result: {} })',
    "    reply({ method: 'turn/completed', params: {} })",
    '  }',
    '})',
  ].join('\n')

const buildFakeClaudeLegacyEffortScript = (capturePath: string) =>
  [
    "const fs = require('node:fs')",
    `const capturePath = ${JSON.stringify(capturePath)}`,
    "const argv = process.argv.slice(2)",
    "fs.appendFileSync(capturePath, `${JSON.stringify(argv)}\\n`, 'utf8')",
    "const reply = (message) => process.stdout.write(`${JSON.stringify(message)}\\n`)",
    "if (argv.includes('--effort')) {",
    "  process.stderr.write(\"error: unknown option '--effort'\\n\")",
    '  process.exit(1)',
    '}',
    "reply({ type: 'assistant', message: { content: [{ type: 'text', text: 'Legacy fallback reply' }] } })",
    "reply({ type: 'result', is_error: false, result: 'ok' })",
  ].join('\n')

const buildFakeClaudeStaleSessionScript = (capturePath: string) =>
  [
    "const fs = require('node:fs')",
    `const capturePath = ${JSON.stringify(capturePath)}`,
    "const argv = process.argv.slice(2)",
    "fs.appendFileSync(capturePath, `${JSON.stringify(argv)}\\n`, 'utf8')",
    "const reply = (message) => process.stdout.write(`${JSON.stringify(message)}\\n`)",
    "if (argv.includes('-r')) {",
    "  process.stderr.write('Error: No deferred tool marker found in the resumed session. Either the session was not deferred, the marker is stale (tool already ran), or it exceeds the tail-scan window. Provide a prompt to continue the conversation.\\n')",
    '  process.exit(1)',
    '}',
    "reply({ type: 'system', subtype: 'init', session_id: 'claude-session-recovered' })",
    "reply({ type: 'assistant', message: { content: [{ type: 'text', text: 'Recovered reply' }] } })",
    "reply({ type: 'result', is_error: false, result: 'ok' })",
  ].join('\n')


const buildFakeClaudeCapturePromptScript = (capturePath: string) =>
  [
    "const fs = require('node:fs')",
    `const capturePath = ${JSON.stringify(capturePath)}`,
    "const argv = process.argv.slice(2)",
    "fs.appendFileSync(capturePath, `${JSON.stringify(argv)}\\n`, 'utf8')",
    "const reply = (message) => process.stdout.write(`${JSON.stringify(message)}\\n`)",
    "reply({ type: 'system', subtype: 'init', session_id: 'claude-session-capture' })",
    "reply({ type: 'assistant', message: { content: [{ type: 'text', text: 'Captured prompt' }] } })",
    "reply({ type: 'result', is_error: false, result: 'ok' })",
  ].join('\n')

const buildFakeClaudeSafetyCaptureScript = (capturePath: string) =>
  [
    "const fs = require('node:fs')",
    `const capturePath = ${JSON.stringify(capturePath)}`,
    "fs.appendFileSync(capturePath, `${JSON.stringify({ argv: process.argv.slice(2), env: { hookCommand: process.env.CHILL_VIBE_CODEX_SAFETY_HOOK_COMMAND, protectedWorkspace: process.env.CHILL_VIBE_PROTECTED_WORKSPACE, guardScript: process.env.CHILL_VIBE_CODEX_GUARD_SCRIPT, destructiveProtection: process.env.CHILL_VIBE_DESTRUCTIVE_COMMAND_PROTECTION_ENABLED, outsideWorkspaceWrite: process.env.CHILL_VIBE_OUTSIDE_WORKSPACE_WRITE_ENABLED } })}\\n`, 'utf8')",
    "const reply = (message) => process.stdout.write(`${JSON.stringify(message)}\\n`)",
    "reply({ type: 'system', subtype: 'init', session_id: 'claude-session-safety-capture' })",
    "reply({ type: 'assistant', message: { content: [{ type: 'text', text: 'Safety capture complete' }] } })",
    "reply({ type: 'result', is_error: false, result: 'ok' })",
  ].join('\n')

const buildFakeClaudeAskUserToolWithProseScript = () =>
  [
    "const reply = (message) => process.stdout.write(`${JSON.stringify(message)}\n`)",
    "reply({",
    "  type: 'assistant',",
    "  message: {",
    "    id: 'msg_ask_user_tool_prose',",
    "    content: [",
    "      { type: 'text', text: 'I reviewed the previous work and found the risky path.' },",
    "      {",
    "        type: 'tool_use',",
    "        id: 'toolu_ask_user_prose',",
    "        name: 'AskUserQuestion',",
    "        input: {",
    "          questions: [",
    "            {",
    "              header: 'Confirmation',",
    "              question: 'Which path should I use?',",
    "              multiSelect: false,",
    "              options: [",
    "                { label: 'Patch now', description: 'Keep the smallest diff.' },",
    "                { label: 'Refactor first', description: 'Clean the flow before patching.' },",
    "              ],",
    "            },",
    "          ],",
    "        },",
    "      },",
    "    ],",
    "  },",
    "})",
    "reply({ type: 'result', is_error: false, result: 'ok' })",
  ].join('\n')

const buildFakeClaudeAskUserXmlScript = () =>
  [
    "const reply = (message) => process.stdout.write(`${JSON.stringify(message)}\\n`)",
    "reply({",
    "  type: 'assistant',",
    "  message: {",
    "    id: 'msg_ask_user_xml',",
    "    content: [",
    "      {",
    "        type: 'text',",
    "        text: '<ask-user-question>{\"header\":\"Confirmation\",\"question\":\"Which path should I use?\",\"multiSelect\":false,\"options\":[{\"label\":\"Delete normally\",\"description\":\"Delete only the current skill.\"},{\"label\":\"Check impact first\",\"description\":\"Inspect remotes and refs before deciding.\"}]}</ask-user-question>'",
    '      },',
    '    ],',
    '  },',
    '})',
    "reply({ type: 'result', is_error: false, result: 'ok' })",
  ].join('\n')

const buildFakeClaudeAskUserXmlPartialStreamScript = () => {
  const fullXml =
    '<ask-user-question>{"header":"Confirmation","question":"Which path should I use?","multiSelect":false,"options":[{"label":"Delete normally","description":"Delete only the current skill."},{"label":"Check impact first","description":"Inspect remotes and refs before deciding."}]}</ask-user-question>'
  // Split the XML into uneven chunks to mimic real char-by-char partial-message
  // streaming where the tag boundaries land mid-chunk.
  const chunks = [
    fullXml.slice(0, 5),
    fullXml.slice(5, 18),
    fullXml.slice(18, 60),
    fullXml.slice(60, fullXml.length - 12),
    fullXml.slice(fullXml.length - 12),
  ]

  return [
    "const reply = (message) => process.stdout.write(`${JSON.stringify(message)}\\n`)",
    `const chunks = ${JSON.stringify(chunks)}`,
    `const fullXml = ${JSON.stringify(fullXml)}`,
    "for (const text of chunks) {",
    "  reply({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text } } })",
    '}',
    // Real Claude CLI follows partial-message deltas with the complete assistant
    // message carrying the same text; the ask-user card is parsed from it.
    "reply({ type: 'assistant', message: { id: 'msg_ask_user', content: [{ type: 'text', text: fullXml }] } })",
    "reply({ type: 'result', is_error: false, result: 'ok' })",
  ].join('\n')
}

const buildFakeClaudeProseThenAskUserXmlPartialStreamScript = () => {
  const prose = 'Here is the context before I ask. '
  const fullXml =
    '<ask-user-question>{"header":"Confirmation","question":"Which path should I use?","multiSelect":false,"options":[{"label":"Delete normally","description":"Delete only the current skill."},{"label":"Check impact first","description":"Inspect remotes and refs before deciding."}]}</ask-user-question>'
  const combined = `${prose}${fullXml}`
  const chunks = [
    combined.slice(0, 12),
    combined.slice(12, prose.length + 4),
    combined.slice(prose.length + 4, prose.length + 50),
    combined.slice(prose.length + 50, combined.length - 8),
    combined.slice(combined.length - 8),
  ]

  return [
    "const reply = (message) => process.stdout.write(`${JSON.stringify(message)}\\n`)",
    `const chunks = ${JSON.stringify(chunks)}`,
    `const combined = ${JSON.stringify(combined)}`,
    "for (const text of chunks) {",
    "  reply({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text } } })",
    '}',
    "reply({ type: 'assistant', message: { id: 'msg_ask_user', content: [{ type: 'text', text: combined }] } })",
    "reply({ type: 'result', is_error: false, result: 'ok' })",
  ].join('\n')
}

const buildFakeCodexRecoverableDisconnectScript = () =>
  [
    "const readline = require('node:readline')",
    "const reply = (message) => process.stdout.write(`${JSON.stringify(message)}\\n`)",
    "const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity })",
    "rl.on('line', (line) => {",
    '  if (!line.trim()) {',
    '    return',
    '  }',
    '  const request = JSON.parse(line)',
    "  if (request.method === 'initialize' && request.id) {",
    '    reply({ id: request.id, result: {} })',
    '    return',
    '  }',
    "  if (request.method === 'thread/start' && request.id) {",
    "    reply({ id: request.id, result: { thread: { id: 'thread-recoverable', status: { type: 'active' } } } })",
    '    return',
    '  }',
    "  if (request.method === 'turn/start' && request.id) {",
    '    reply({ id: request.id, result: { turn: { id: "turn-1", status: "inProgress", items: [], error: null } } })',
    "    reply({ method: 'item/agentMessage/delta', params: { itemId: 'assistant-item-1', delta: 'Reconnecting 1/5' } })",
    '    process.exit(0)',
    '  }',
    '})',
  ].join('\n')

const buildFakeCodexSilentAfterTurnStartScript = () =>
  [
    "const readline = require('node:readline')",
    "const reply = (message) => process.stdout.write(`${JSON.stringify(message)}\\n`)",
    "const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity })",
    "rl.on('line', (line) => {",
    '  if (!line.trim()) {',
    '    return',
    '  }',
    '  const request = JSON.parse(line)',
    "  if (request.method === 'initialize' && request.id) {",
    '    reply({ id: request.id, result: {} })',
    '    return',
    '  }',
    "  if (request.method === 'thread/start' && request.id) {",
    "    reply({ id: request.id, result: { thread: { id: 'thread-silent-stall', status: { type: 'active' } } } })",
    '    return',
    '  }',
    "  if (request.method === 'turn/start' && request.id) {",
    '    reply({ id: request.id, result: { turn: { id: "turn-1", status: "inProgress", items: [], error: null } } })',
    '    setInterval(() => {}, 1000)',
    '  }',
    '})',
  ].join('\n')

const buildFakeCodexRecoverableReconnectLoopScript = (capturePath: string, exitCode = 0) =>
  [
    "const fs = require('node:fs')",
    "const readline = require('node:readline')",
    `const capturePath = ${JSON.stringify(capturePath)}`,
    `const exitCode = ${JSON.stringify(exitCode)}`,
    'const appendMessage = (message) => fs.appendFileSync(capturePath, `${JSON.stringify(message)}\\n`, "utf8")',
    "const reply = (message) => process.stdout.write(`${JSON.stringify(message)}\\n`)",
    "const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity })",
    "rl.on('line', (line) => {",
    '  if (!line.trim()) {',
    '    return',
    '  }',
    '  const request = JSON.parse(line)',
    '  appendMessage(request)',
    "  if (request.method === 'initialize' && request.id) {",
    '    reply({ id: request.id, result: {} })',
    '    return',
    '  }',
    "  if (request.method === 'thread/start' && request.id) {",
    "    reply({ id: request.id, result: { thread: { id: 'thread-loop', status: { type: 'active' } } } })",
    '    return',
    '  }',
    "  if (request.method === 'turn/start' && request.id) {",
    '    reply({ id: request.id, result: { turn: { id: "turn-1", status: "inProgress", items: [], error: null } } })',
    "    reply({ method: 'item/agentMessage/delta', params: { itemId: 'assistant-item-1', delta: 'Reconnecting... 1/5' } })",
    "    reply({ method: 'item/agentMessage/delta', params: { itemId: 'assistant-item-1', delta: 'Reconnecting... 2/5' } })",
    '    process.exit(exitCode)',
    '  }',
    '})',
  ].join('\n')


const buildFakeCodexReconnectPlaceholderCompletedScript = () =>
  [
    "const readline = require('node:readline')",
    "const reply = (message) => process.stdout.write(`${JSON.stringify(message)}\\n`)",
    "const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity })",
    "rl.on('line', (line) => {",
    '  if (!line.trim()) {',
    '    return',
    '  }',
    '  const request = JSON.parse(line)',
    "  if (request.method === 'initialize' && request.id) {",
    '    reply({ id: request.id, result: {} })',
    '    return',
    '  }',
    "  if (request.method === 'thread/start' && request.id) {",
    "    reply({ id: request.id, result: { thread: { id: 'thread-placeholder-done', status: { type: 'active' } } } })",
    '    return',
    '  }',
    "  if (request.method === 'turn/start' && request.id) {",
    '    reply({ id: request.id, result: { turn: { id: "turn-1", status: "inProgress", items: [], error: null } } })',
    "    reply({ method: 'item/agentMessage/delta', params: { itemId: 'assistant-item-1', delta: 'Reconnecting... 1/5' } })",
    "    reply({ method: 'turn/completed', params: { turn: { id: 'turn-1', status: 'completed' } } })",
    '    return',
    '  }',
    '})',
  ].join('\n')



const buildFakeCodexChunkedReconnectPlaceholderCompletedScript = () =>
  [
    "const readline = require('node:readline')",
    "const reply = (message) => process.stdout.write(`${JSON.stringify(message)}\\n`)",
    "const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity })",
    "rl.on('line', (line) => {",
    '  if (!line.trim()) {',
    '    return',
    '  }',
    '  const request = JSON.parse(line)',
    "  if (request.method === 'initialize' && request.id) {",
    '    reply({ id: request.id, result: {} })',
    '    return',
    '  }',
    "  if (request.method === 'thread/start' && request.id) {",
    "    reply({ id: request.id, result: { thread: { id: 'thread-placeholder-chunked-done', status: { type: 'active' } } } })",
    '    return',
    '  }',
    "  if (request.method === 'turn/start' && request.id) {",
    '    reply({ id: request.id, result: { turn: { id: "turn-1", status: "inProgress", items: [], error: null } } })',
    "    for (const delta of ['Reconnect', 'ing', '... ', '1', '/', '5']) {",
    "      reply({ method: 'item/agentMessage/delta', params: { itemId: 'assistant-item-1', delta } })",
    '    }',
    "    reply({ method: 'turn/completed', params: { turn: { id: 'turn-1', status: 'completed' } } })",
    '    return',
    '  }',
    '})',
  ].join('\n')


const buildFakeCodexReconnectPlaceholderItemCompletedScript = () =>
  [
    "const readline = require('node:readline')",
    "const reply = (message) => process.stdout.write(`${JSON.stringify(message)}\\n`)",
    "const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity })",
    "rl.on('line', (line) => {",
    '  if (!line.trim()) {',
    '    return',
    '  }',
    '  const request = JSON.parse(line)',
    "  if (request.method === 'initialize' && request.id) {",
    '    reply({ id: request.id, result: {} })',
    '    return',
    '  }',
    "  if (request.method === 'thread/start' && request.id) {",
    "    reply({ id: request.id, result: { thread: { id: 'thread-placeholder-item-done', status: { type: 'active' } } } })",
    '    return',
    '  }',
    "  if (request.method === 'turn/start' && request.id) {",
    '    reply({ id: request.id, result: { turn: { id: "turn-1", status: "inProgress", items: [], error: null } } })',
    "    reply({ method: 'item/completed', params: { item: { id: 'assistant-item-1', type: 'agentMessage', text: 'Reconnecting... 1/5' } } })",
    "    reply({ method: 'turn/completed', params: { turn: { id: 'turn-1', status: 'completed' } } })",
    '    return',
    '  }',
    '})',
  ].join('\n')

const buildFakeCodexReconnectPlaceholderStallScript = () =>
  [
    "const readline = require('node:readline')",
    "const reply = (message) => process.stdout.write(`${JSON.stringify(message)}\\n`)",
    "const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity })",
    "rl.on('line', (line) => {",
    '  if (!line.trim()) {',
    '    return',
    '  }',
    '  const request = JSON.parse(line)',
    "  if (request.method === 'initialize' && request.id) {",
    '    reply({ id: request.id, result: {} })',
    '    return',
    '  }',
    "  if (request.method === 'thread/start' && request.id) {",
    "    reply({ id: request.id, result: { thread: { id: 'thread-placeholder-stall', status: { type: 'active' } } } })",
    '    return',
    '  }',
    "  if (request.method === 'turn/start' && request.id) {",
    '    reply({ id: request.id, result: { turn: { id: "turn-1", status: "inProgress", items: [], error: null } } })',
    "    reply({ method: 'item/agentMessage/delta', params: { itemId: 'assistant-item-1', delta: 'Reconnecting... 1/5' } })",
    '    return',
    '  }',
    '})',
  ].join('\n')

const buildFakeCodexCommandThenReconnectPlaceholderScript = (terminalError?: string) =>
  [
    "const readline = require('node:readline')",
    "const reply = (message) => process.stdout.write(`${JSON.stringify(message)}\\n`)",
    "const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity })",
    "rl.on('line', (line) => {",
    '  if (!line.trim()) {',
    '    return',
    '  }',
    '  const request = JSON.parse(line)',
    "  if (request.method === 'initialize' && request.id) {",
    '    reply({ id: request.id, result: {} })',
    '    return',
    '  }',
    "  if (request.method === 'thread/start' && request.id) {",
    "    reply({ id: request.id, result: { thread: { id: 'thread-command-reconnect', status: { type: 'active' } } } })",
    '    return',
    '  }',
    "  if (request.method === 'turn/start' && request.id) {",
    "    reply({ id: request.id, result: { turn: { id: 'turn-1', status: 'inProgress', items: [], error: null } } })",
    "    reply({ method: 'item/started', params: { item: { id: 'cmd-1', type: 'command_execution', status: 'in_progress', command: 'pnpm test' } } })",
    "    reply({ method: 'item/agentMessage/delta', params: { itemId: 'assistant-item-1', delta: 'Reconnecting... 1/5' } })",
    ...(terminalError ? [
      `    reply({ method: 'error', params: { willRetry: false, error: { message: ${JSON.stringify(terminalError)} } } })`,
    ] : []),
    '    setInterval(() => {}, 1000)',
    '    return',
    '  }',
    '})',
  ].join('\n')

const buildFakeCodexAssistantThenReconnectPlaceholderScript = () =>
  [
    "const readline = require('node:readline')",
    "const reply = (message) => process.stdout.write(`${JSON.stringify(message)}\\n`)",
    "const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity })",
    "rl.on('line', (line) => {",
    '  if (!line.trim()) {',
    '    return',
    '  }',
    '  const request = JSON.parse(line)',
    "  if (request.method === 'initialize' && request.id) {",
    '    reply({ id: request.id, result: {} })',
    '    return',
    '  }',
    "  if (request.method === 'thread/start' && request.id) {",
    "    reply({ id: request.id, result: { thread: { id: 'thread-assistant-reconnect', status: { type: 'active' } } } })",
    '    return',
    '  }',
    "  if (request.method === 'turn/start' && request.id) {",
    "    reply({ id: request.id, result: { turn: { id: 'turn-1', status: 'inProgress', items: [], error: null } } })",
    "    reply({ method: 'item/agentMessage/delta', params: { itemId: 'assistant-item-1', delta: 'I started real work.' } })",
    "    reply({ method: 'item/completed', params: { item: { id: 'assistant-item-1', type: 'agentMessage', text: 'I started real work.' } } })",
    "    reply({ method: 'item/agentMessage/delta', params: { itemId: 'assistant-item-2', delta: 'Reconnecting... 1/5' } })",
    '    setInterval(() => {}, 1000)',
    '    return',
    '  }',
    '})',
  ].join('\n')

const buildFakeCodexStderrOnlyReconnectPlaceholderScript = () =>
  [
    "const readline = require('node:readline')",
    "const reply = (message) => process.stdout.write(`${JSON.stringify(message)}\\n`)",
    "const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity })",
    "rl.on('line', (line) => {",
    '  if (!line.trim()) {',
    '    return',
    '  }',
    '  const request = JSON.parse(line)',
    "  if (request.method === 'initialize' && request.id) {",
    '    reply({ id: request.id, result: {} })',
    '    return',
    '  }',
    "  if (request.method === 'thread/start' && request.id) {",
    "    reply({ id: request.id, result: { thread: { id: 'thread-stderr-placeholder', status: { type: 'active' } } } })",
    '    return',
    '  }',
    "  if (request.method === 'turn/start' && request.id) {",
    "    reply({ id: request.id, result: { turn: { id: 'turn-1', status: 'inProgress', items: [], error: null } } })",
    "    process.stderr.write('Reconnecting... 1/5\\n')",
    '    process.exit(0)',
    '  }',
    '})',
  ].join('\n')

const buildFakeCodexJsonRpcReconnectPlaceholderErrorScript = () =>
  [
    "const readline = require('node:readline')",
    "const reply = (message) => process.stdout.write(`${JSON.stringify(message)}\\n`)",
    "const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity })",
    "rl.on('line', (line) => {",
    '  if (!line.trim()) {',
    '    return',
    '  }',
    '  const request = JSON.parse(line)',
    "  if (request.method === 'initialize' && request.id) {",
    '    reply({ id: request.id, result: {} })',
    '    return',
    '  }',
    "  if (request.method === 'thread/start' && request.id) {",
    "    reply({ id: request.id, result: { thread: { id: 'thread-jsonrpc-placeholder', status: { type: 'active' } } } })",
    '    return',
    '  }',
    "  if (request.method === 'turn/start' && request.id) {",
    "    reply({ id: request.id, error: { code: -32000, message: 'Reconnecting... 1/5' } })",
    '  }',
    '})',
  ].join('\n')


const buildFakeCodexCapacityErrorAfterSessionScript = () =>
  [
    "const readline = require('node:readline')",
    "const reply = (message) => process.stdout.write(`${JSON.stringify(message)}\n`)",
    "const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity })",
    "rl.on('line', (line) => {",
    '  if (!line.trim()) {',
    '    return',
    '  }',
    '  const request = JSON.parse(line)',
    "  if (request.method === 'initialize' && request.id) {",
    '    reply({ id: request.id, result: {} })',
    '    return',
    '  }',
    "  if (request.method === 'thread/start' && request.id) {",
    "    reply({ id: request.id, result: { thread: { id: 'thread-capacity', status: { type: 'active' } } } })",
    '    return',
    '  }',
    "  if (request.method === 'turn/start' && request.id) {",
    "    reply({ id: request.id, error: { code: -32000, message: 'Selected model is at capacity. Please try a different model.' } })",
    '  }',
    '})',
  ].join('\n')

const buildFakeCodexThirdPartyExtraUsage403AfterSessionScript = () =>
  [
    "const readline = require('node:readline')",
    "const reply = (message) => process.stdout.write(`${JSON.stringify(message)}\\n`)",
    "const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity })",
    "rl.on('line', (line) => {",
    '  if (!line.trim()) {',
    '    return',
    '  }',
    '  const request = JSON.parse(line)',
    "  if (request.method === 'initialize' && request.id) {",
    '    reply({ id: request.id, result: {} })',
    '    return',
    '  }',
    "  if (request.method === 'thread/start' && request.id) {",
    "    reply({ id: request.id, result: { thread: { id: 'thread-extra-usage-403', status: { type: 'active' } } } })",
    '    return',
    '  }',
    "  if (request.method === 'turn/start' && request.id) {",
    "    reply({ id: request.id, error: { code: -32000, message: 'Failed to authenticate. API Error: 403 {\"error\":{\"message\":\"Third-party apps now draw from your extra usage, not your plan limits. We\\'ve added a $200 credit to get you started. Claim it at ***.ai/settings/usage and keep going.\",\"type\":\"<nil>\"},\"type\":\"error\"}' } })",
    '  }',
    '})',
  ].join('\n')


const buildFakeClaudeCapacityErrorAfterSessionScript = () =>
  [
    "const reply = (message) => process.stdout.write(`${JSON.stringify(message)}\n`)",
    "reply({ type: 'system', subtype: 'init', session_id: 'claude-session-capacity' })",
    "reply({ type: 'result', is_error: true, result: 'Selected model is at capacity. Please try a different model.' })",
  ].join('\n')

const buildFakeClaudeRecoverableDisconnectScript = () =>
  [
    "const reply = (message) => process.stdout.write(`${JSON.stringify(message)}\\n`)",
    "reply({ type: 'system', subtype: 'init', session_id: 'claude-session-recoverable' })",
    "reply({ type: 'assistant', message: { content: [{ type: 'text', text: 'Reconnecting 1/5' }] } })",
    'process.exit(0)',
  ].join('\n')



test('codex app-server capacity errors after session creation are resumable', async () => {
  const outcome = await withFakeProviderCommand(
    'codex',
    buildFakeCodexCapacityErrorAfterSessionScript(),
    async (workspacePath) =>
      captureProviderRecoveryFailure(
        createRequest({
          provider: 'codex',
          language: 'en',
          workspacePath,
        }),
      ),
  )

  assert.deepEqual(outcome, {
    kind: 'error',
    message: 'Selected model is at capacity. Please try a different model.',
    recovery: {
      recoverable: true,
      recoveryMode: 'resume-session',
    },
  })
})

test('codex app-server third-party extra-usage 403 after session creation is resumable', async () => {
  const outcome = await withFakeProviderCommand(
    'codex',
    buildFakeCodexThirdPartyExtraUsage403AfterSessionScript(),
    async (workspacePath) =>
      captureProviderRecoveryFailure(
        createRequest({
          provider: 'codex',
          language: 'en',
          workspacePath,
        }),
      ),
  )

  assert.deepEqual(outcome, {
    kind: 'error',
    message:
      'Failed to authenticate. API Error: 403 {"error":{"message":"Third-party apps now draw from your extra usage, not your plan limits. We\'ve added a $200 credit to get you started. Claim it at ***.ai/settings/usage and keep going.","type":"<nil>"},"type":"error"}',
    recovery: {
      recoverable: true,
      recoveryMode: 'resume-session',
    },
  })
})

test('codex app-server placeholder-only turn completion is recoverable instead of done', async () => {
  const outcome = await withFakeProviderCommand(
    'codex',
    buildFakeCodexReconnectPlaceholderCompletedScript(),
    async (workspacePath) =>
      captureProviderRecoveryFailure(
        createRequest({
          provider: 'codex',
          language: 'en',
          workspacePath,
        }),
      ),
  )

  assert.deepEqual(outcome, {
    kind: 'error',
    message: 'Codex produced only transient reconnect placeholders before completion.',
    recovery: {
      recoverable: true,
      recoveryMode: 'resume-session',
      transientOnly: true,
    },
  })
})



test('codex app-server chunked placeholder-only turn completion is recoverable instead of done', async () => {
  const outcome = await withFakeProviderCommand(
    'codex',
    buildFakeCodexChunkedReconnectPlaceholderCompletedScript(),
    async (workspacePath) =>
      captureProviderRecoveryFailure(
        createRequest({
          provider: 'codex',
          language: 'en',
          workspacePath,
        }),
      ),
  )

  assert.deepEqual(outcome, {
    kind: 'error',
    message: 'Codex produced only transient reconnect placeholders before completion.',
    recovery: {
      recoverable: true,
      recoveryMode: 'resume-session',
      transientOnly: true,
    },
  })
})

test('codex app-server placeholder-only stalls are failed fast as recoverable transient resumes', async () => {
  const originalPlaceholderTimeout = process.env.CHILL_VIBE_TRANSIENT_PLACEHOLDER_TIMEOUT_MS
  process.env.CHILL_VIBE_TRANSIENT_PLACEHOLDER_TIMEOUT_MS = '60'

  try {
    const outcome = await withFakeProviderCommand(
      'codex',
      buildFakeCodexReconnectPlaceholderStallScript(),
      async (workspacePath) =>
        captureProviderRecoveryFailure(
          createRequest({
            provider: 'codex',
            language: 'en',
            workspacePath,
          }),
        ),
    )

    assert.deepEqual(outcome, {
      kind: 'error',
      message: 'Codex stalled after producing only transient reconnect placeholders.',
      recovery: {
        recoverable: true,
        recoveryMode: 'resume-session',
        transientOnly: true,
      },
    })
  } finally {
    if (typeof originalPlaceholderTimeout === 'string') {
      process.env.CHILL_VIBE_TRANSIENT_PLACEHOLDER_TIMEOUT_MS = originalPlaceholderTimeout
    } else {
      delete process.env.CHILL_VIBE_TRANSIENT_PLACEHOLDER_TIMEOUT_MS
    }
  }
})

test('codex app-server silent stalls fail fast as recoverable resumes', async () => {
  const originalLocalFirstByteTimeout = process.env.CHILL_VIBE_LOCAL_PROVIDER_FIRST_BYTE_TIMEOUT_MS
  const originalLocalStallTimeout = process.env.CHILL_VIBE_LOCAL_PROVIDER_STALL_TIMEOUT_MS
  process.env.CHILL_VIBE_LOCAL_PROVIDER_FIRST_BYTE_TIMEOUT_MS = '200'
  process.env.CHILL_VIBE_LOCAL_PROVIDER_STALL_TIMEOUT_MS = '200'

  try {
    const outcome = await withFakeProviderCommand(
      'codex',
      buildFakeCodexSilentAfterTurnStartScript(),
      async (workspacePath) =>
        captureProviderRecoveryFailureWithin(
          createRequest({
            provider: 'codex',
            language: 'en',
            workspacePath,
          }),
          1000,
        ),
    )

    assert.deepEqual(outcome, {
      kind: 'error',
      message: 'Codex stalled without emitting stream output.',
      recovery: {
        recoverable: true,
        recoveryMode: 'resume-session',
      },
    })
  } finally {
    if (typeof originalLocalFirstByteTimeout === 'string') {
      process.env.CHILL_VIBE_LOCAL_PROVIDER_FIRST_BYTE_TIMEOUT_MS = originalLocalFirstByteTimeout
    } else {
      delete process.env.CHILL_VIBE_LOCAL_PROVIDER_FIRST_BYTE_TIMEOUT_MS
    }

    if (typeof originalLocalStallTimeout === 'string') {
      process.env.CHILL_VIBE_LOCAL_PROVIDER_STALL_TIMEOUT_MS = originalLocalStallTimeout
    } else {
      delete process.env.CHILL_VIBE_LOCAL_PROVIDER_STALL_TIMEOUT_MS
    }
  }
})


test('codex app-server emits a local disconnect stats event when native reconnect placeholders appear', async () => {
  const originalPlaceholderTimeout = process.env.CHILL_VIBE_TRANSIENT_PLACEHOLDER_TIMEOUT_MS
  process.env.CHILL_VIBE_TRANSIENT_PLACEHOLDER_TIMEOUT_MS = '1000'

  try {
    const outcome = await withFakeProviderCommand(
      'codex',
      buildFakeCodexCommandThenReconnectPlaceholderScript(),
      async (workspacePath) =>
        captureProviderStatsWithin(
          createRequest({
            provider: 'codex',
            language: 'en',
            workspacePath,
          }),
          2000,
        ),
    )

    assert.deepEqual(outcome, {
      kind: 'stats',
      event: 'disconnect',
      endpoint: '/cli/local-stream',
      errorType: 'native-reconnect-placeholder',
      alreadyRecorded: true,
    })
  } finally {
    if (typeof originalPlaceholderTimeout === 'string') {
      process.env.CHILL_VIBE_TRANSIENT_PLACEHOLDER_TIMEOUT_MS = originalPlaceholderTimeout
    } else {
      delete process.env.CHILL_VIBE_TRANSIENT_PLACEHOLDER_TIMEOUT_MS
    }
  }
})

test('codex app-server counts native reconnect placeholders after real assistant output', async () => {
  const originalPlaceholderTimeout = process.env.CHILL_VIBE_TRANSIENT_PLACEHOLDER_TIMEOUT_MS
  process.env.CHILL_VIBE_TRANSIENT_PLACEHOLDER_TIMEOUT_MS = '1000'

  try {
    const outcome = await withFakeProviderCommand(
      'codex',
      buildFakeCodexAssistantThenReconnectPlaceholderScript(),
      async (workspacePath) =>
        captureProviderStatsWithin(
          createRequest({
            provider: 'codex',
            language: 'en',
            workspacePath,
          }),
          2000,
        ),
    )

    assert.deepEqual(outcome, {
      kind: 'stats',
      event: 'disconnect',
      endpoint: '/cli/local-stream',
      errorType: 'native-reconnect-placeholder',
      alreadyRecorded: true,
    })
  } finally {
    if (typeof originalPlaceholderTimeout === 'string') {
      process.env.CHILL_VIBE_TRANSIENT_PLACEHOLDER_TIMEOUT_MS = originalPlaceholderTimeout
    } else {
      delete process.env.CHILL_VIBE_TRANSIENT_PLACEHOLDER_TIMEOUT_MS
    }
  }
})

test('codex app-server auto-recovers when native reconnect stalls after real assistant output', async () => {
  const originalPlaceholderTimeout = process.env.CHILL_VIBE_TRANSIENT_PLACEHOLDER_TIMEOUT_MS
  process.env.CHILL_VIBE_TRANSIENT_PLACEHOLDER_TIMEOUT_MS = '60'

  try {
    const outcome = await withFakeProviderCommand(
      'codex',
      buildFakeCodexAssistantThenReconnectPlaceholderScript(),
      async (workspacePath) =>
        captureProviderRecoveryFailureWithin(
          createRequest({
            provider: 'codex',
            language: 'en',
            workspacePath,
          }),
          1000,
        ),
    )

    assert.deepEqual(outcome, {
      kind: 'error',
      message: 'Codex stalled after native reconnect placeholders interrupted the stream.',
      recovery: {
        recoverable: true,
        recoveryMode: 'resume-session',
      },
    })
  } finally {
    if (typeof originalPlaceholderTimeout === 'string') {
      process.env.CHILL_VIBE_TRANSIENT_PLACEHOLDER_TIMEOUT_MS = originalPlaceholderTimeout
    } else {
      delete process.env.CHILL_VIBE_TRANSIENT_PLACEHOLDER_TIMEOUT_MS
    }
  }
})


test('codex app-server suppresses native reconnect placeholder assistant messages', async () => {
  const events = await withFakeProviderCommand(
    'codex',
    buildFakeCodexReconnectPlaceholderItemCompletedScript(),
    async (workspacePath) =>
      captureProviderEvents(
        createRequest({
          provider: 'codex',
          language: 'en',
          workspacePath,
        }),
      ),
  )

  assert.equal(events.some((event) => event.kind === 'delta' && /Reconnecting/i.test(event.content)), false)
  assert.equal(events.some((event) => event.kind === 'assistant_message' && /Reconnecting/i.test(event.content)), false)
  assert.deepEqual(events.at(-1), {
    kind: 'error',
    message: 'Codex produced only transient reconnect placeholders before completion.',
  })
})

test('codex app-server does not surface stderr-only native reconnect placeholders as final errors', async () => {
  const outcome = await withFakeProviderCommand(
    'codex',
    buildFakeCodexStderrOnlyReconnectPlaceholderScript(),
    async (workspacePath) =>
      captureProviderRecoveryFailureWithin(
        createRequest({
          provider: 'codex',
          language: 'en',
          workspacePath,
        }),
        1000,
      ),
  )

  assert.notEqual(outcome.kind, 'timeout')
  if (outcome.kind === 'error') {
    assert.doesNotMatch(outcome.message, /Reconnecting/i)
    assert.equal(outcome.recovery.recoverable, true)
  }
})

test('codex app-server suppresses native reconnect placeholders from visible deltas', async () => {
  const events = await withFakeProviderCommand(
    'codex',
    buildFakeCodexReconnectPlaceholderCompletedScript(),
    async (workspacePath) =>
      captureProviderEvents(
        createRequest({
          provider: 'codex',
          language: 'en',
          workspacePath,
        }),
      ),
  )

  assert.equal(events.some((event) => event.kind === 'delta' && /Reconnecting/i.test(event.content)), false)
  assert.equal(events.some((event) => event.kind === 'assistant_message' && /Reconnecting/i.test(event.content)), false)
})

test('codex native reconnect detector covers the exact screenshot placeholder', () => {
  assert.equal(isCodexNativeReconnectPlaceholderForTesting('Reconnecting... 1/5'), true)
  assert.equal(isCodexNativeReconnectPlaceholderForTesting('Reconnecting\u2026 1/5'), true)
  assert.equal(isCodexNativeReconnectPlaceholderForTesting('Reconnecting 1/5'), true)
  assert.equal(isCodexNativeReconnectPlaceholderForTesting('Reconnecting because the network is down'), false)
})

test('codex app-server stops on HTTP 413 even after a reconnect placeholder', async () => {
  const message = 'unexpected status 413 Payload Too Large: Request body too large.'
  const outcome = await withFakeProviderCommand(
    'codex',
    buildFakeCodexCommandThenReconnectPlaceholderScript(message),
    async (workspacePath) => captureProviderRecoveryFailureWithin(
      createRequest({ provider: 'codex', language: 'en', workspacePath }), 5000,
    ),
  )
  assert.deepEqual(outcome, { kind: 'error', message, recovery: {} })
})

test('codex app-server does not surface JSON-RPC reconnect placeholder errors as final errors', async () => {
  const outcome = await withFakeProviderCommand(
    'codex',
    buildFakeCodexJsonRpcReconnectPlaceholderErrorScript(),
    async (workspacePath) =>
      captureProviderRecoveryFailure(
        createRequest({
          provider: 'codex',
          language: 'en',
          workspacePath,
        }),
      ),
  )

  assert.deepEqual(outcome, {
    kind: 'error',
    message: 'Codex produced only transient reconnect placeholders before completion.',
    recovery: {
      recoverable: true,
      recoveryMode: 'resume-session',
      transientOnly: true,
    },
  })
})

test('codex app-server suppresses JSON-RPC reconnect placeholder errors from all visible events', async () => {
  const events = await withFakeProviderCommand(
    'codex',
    buildFakeCodexJsonRpcReconnectPlaceholderErrorScript(),
    async (workspacePath) =>
      captureProviderEvents(
        createRequest({
          provider: 'codex',
          language: 'en',
          workspacePath,
        }),
      ),
  )

  assert.equal(events.some((event) => event.kind === 'delta' && /Reconnecting/i.test(event.content)), false)
  assert.equal(events.some((event) => event.kind === 'assistant_message' && /Reconnecting/i.test(event.content)), false)
  const finalError = events.find((event) => event.kind === 'error')
  assert.ok(finalError)
  assert.doesNotMatch(finalError.message, /Reconnecting/i)
})

test('codex app-server records JSON-RPC reconnect placeholder errors as disconnect stats', async () => {
  const outcome = await withFakeProviderCommand(
    'codex',
    buildFakeCodexJsonRpcReconnectPlaceholderErrorScript(),
    async (workspacePath) => {
      const { proxyStats } = await import('../server/proxy-stats-store.ts')
      proxyStats.reset()

      const statsEvent = await captureProviderStatsWithin(
        createRequest({
          provider: 'codex',
          language: 'en',
          workspacePath,
        }),
        2000,
      )

      return {
        statsEvent,
        stats: proxyStats.getStats(),
      }
    },
  )

  assert.deepEqual(outcome.statsEvent, {
    kind: 'stats',
    event: 'disconnect',
    endpoint: '/cli/local-stream',
    errorType: 'native-reconnect-placeholder',
    alreadyRecorded: true,
  })
  assert.equal(outcome.stats.history.disconnects, 1)
  assert.equal(outcome.stats.currentSession.disconnects, 1)
})

test('codex app-server records stderr-only native reconnect placeholders as disconnect stats', async () => {
  const originalPlaceholderTimeout = process.env.CHILL_VIBE_TRANSIENT_PLACEHOLDER_TIMEOUT_MS
  process.env.CHILL_VIBE_TRANSIENT_PLACEHOLDER_TIMEOUT_MS = '1000'

  try {
    const outcome = await withFakeProviderCommand(
      'codex',
      buildFakeCodexStderrOnlyReconnectPlaceholderScript(),
      async (workspacePath) => {
        const { proxyStats } = await import('../server/proxy-stats-store.ts')
        proxyStats.reset()

        const statsEvent = await captureProviderStatsWithin(
          createRequest({
            provider: 'codex',
            language: 'en',
            workspacePath,
          }),
          2000,
        )

        return {
          statsEvent,
          stats: proxyStats.getStats(),
        }
      },
    )

    assert.deepEqual(outcome.statsEvent, {
      kind: 'stats',
      event: 'disconnect',
      endpoint: '/cli/local-stream',
      errorType: 'native-reconnect-placeholder',
      alreadyRecorded: true,
    })
    assert.equal(outcome.stats.history.disconnects, 1)
    assert.equal(outcome.stats.currentSession.disconnects, 1)
  } finally {
    if (typeof originalPlaceholderTimeout === 'string') {
      process.env.CHILL_VIBE_TRANSIENT_PLACEHOLDER_TIMEOUT_MS = originalPlaceholderTimeout
    } else {
      delete process.env.CHILL_VIBE_TRANSIENT_PLACEHOLDER_TIMEOUT_MS
    }
  }
})

test('codex app-server records native reconnect stats in the backend store immediately', async () => {
  const originalPlaceholderTimeout = process.env.CHILL_VIBE_TRANSIENT_PLACEHOLDER_TIMEOUT_MS
  process.env.CHILL_VIBE_TRANSIENT_PLACEHOLDER_TIMEOUT_MS = '1000'

  try {
    const outcome = await withFakeProviderCommand(
      'codex',
      buildFakeCodexCommandThenReconnectPlaceholderScript(),
      async (workspacePath) => {
        const { proxyStats } = await import('../server/proxy-stats-store.ts')
        proxyStats.reset()

        const statsEvent = await captureProviderStatsWithin(
          createRequest({
            provider: 'codex',
            language: 'en',
            workspacePath,
          }),
          2000,
        )

        return {
          statsEvent,
          stats: proxyStats.getStats(),
        }
      },
    )

    assert.deepEqual(outcome.statsEvent, {
      kind: 'stats',
      event: 'disconnect',
      endpoint: '/cli/local-stream',
      errorType: 'native-reconnect-placeholder',
      alreadyRecorded: true,
    })
    assert.equal(outcome.stats.history.disconnects, 1)
    assert.equal(outcome.stats.currentSession.disconnects, 1)
    assert.equal(outcome.stats.entries.at(-1)?.event, 'disconnect')
    assert.equal(outcome.stats.entries.at(-1)?.errorType, 'native-reconnect-placeholder')
  } finally {
    if (typeof originalPlaceholderTimeout === 'string') {
      process.env.CHILL_VIBE_TRANSIENT_PLACEHOLDER_TIMEOUT_MS = originalPlaceholderTimeout
    } else {
      delete process.env.CHILL_VIBE_TRANSIENT_PLACEHOLDER_TIMEOUT_MS
    }
  }
})

test('codex app-server treats native reconnect placeholders as recoverable even after command activity', async () => {
  const originalPlaceholderTimeout = process.env.CHILL_VIBE_TRANSIENT_PLACEHOLDER_TIMEOUT_MS
  process.env.CHILL_VIBE_TRANSIENT_PLACEHOLDER_TIMEOUT_MS = '60'

  try {
    const outcome = await withFakeProviderCommand(
      'codex',
      buildFakeCodexCommandThenReconnectPlaceholderScript(),
      async (workspacePath) =>
        captureProviderRecoveryFailureWithin(
          createRequest({
            provider: 'codex',
            language: 'en',
            workspacePath,
          }),
          1000,
        ),
    )

    assert.deepEqual(outcome, {
      kind: 'error',
      message: 'Codex stalled after producing only transient reconnect placeholders.',
      recovery: {
        recoverable: true,
        recoveryMode: 'resume-session',
        transientOnly: true,
      },
    })
  } finally {
    if (typeof originalPlaceholderTimeout === 'string') {
      process.env.CHILL_VIBE_TRANSIENT_PLACEHOLDER_TIMEOUT_MS = originalPlaceholderTimeout
    } else {
      delete process.env.CHILL_VIBE_TRANSIENT_PLACEHOLDER_TIMEOUT_MS
    }
  }
})

test('codex zero-exit without turn.completed is treated as a failed run', async () => {
  const outcome = await withFakeProviderCommand(
    'codex',
    `process.stdout.write('${JSON.stringify({
      type: 'item.completed',
      item: {
        id: 'item_1',
        type: 'command_execution',
        command: 'git status --short',
        aggregated_output: 'M src/App.tsx',
        exit_code: 0,
        status: 'completed',
      },
    })}\\n')`,
    async (workspacePath) =>
      captureProviderOutcome(
        createRequest({
          provider: 'codex',
          language: 'en',
          workspacePath,
        }),
      ),
  )

  assert.deepEqual(outcome, {
    kind: 'error',
    message: 'Codex ended without emitting a terminal completion event.',
  })
})

test('codex zero-exit after emitting a live session is still marked recoverable', async () => {
  const outcome = await withFakeProviderCommand(
    'codex',
    buildFakeCodexRecoverableDisconnectScript(),
    async (workspacePath) =>
      captureProviderRecoveryFailure(
        createRequest({
          provider: 'codex',
          language: 'en',
          workspacePath,
        }),
      ),
  )

  assert.deepEqual(outcome, {
    kind: 'error',
    message: 'Codex ended without emitting a terminal completion event.',
    recovery: {
      recoverable: true,
      recoveryMode: 'resume-session',
      transientOnly: true,
    },
  })
})

test('codex app-server reconnect-only zero-exit stays recoverable after CLI retries are exhausted', async () => {
  const capturePath = path.join(
    os.tmpdir(),
    `chill-vibe-codex-reconnect-loop-${Date.now()}-${Math.random().toString(36).slice(2)}.jsonl`,
  )

  try {
    const events = await withFakeProviderCommand(
      'codex',
      buildFakeCodexRecoverableReconnectLoopScript(capturePath),
      async (workspacePath) =>
        captureProviderRecoveryFailure(
          createRequest({
            provider: 'codex',
            language: 'en',
            workspacePath,
          }),
        ),
    )

    assert.deepEqual(events, {
      kind: 'error',
      message: 'Codex ended without emitting a terminal completion event.',
      recovery: {
        recoverable: true,
        recoveryMode: 'resume-session',
        transientOnly: true,
      },
    })

    const requests = (await readFile(capturePath, 'utf8'))
      .trim()
      .split(/\r?\n/)
      .map((line) => JSON.parse(line) as { method?: string; params?: Record<string, unknown> })
      .filter((request) => request.method === 'turn/start')

    assert.equal(requests.length, 1)
  } finally {
    await rm(capturePath, { force: true }).catch(() => {})
  }
})


test('codex app-server reconnect-only nonzero exit is recoverable and transient-only', async () => {
  const capturePath = path.join(
    os.tmpdir(),
    `chill-vibe-codex-reconnect-nonzero-${Date.now()}-${Math.random().toString(36).slice(2)}.jsonl`,
  )

  try {
    const events = await withFakeProviderCommand(
      'codex',
      buildFakeCodexRecoverableReconnectLoopScript(capturePath, 1),
      async (workspacePath) =>
        captureProviderRecoveryFailure(
          createRequest({
            provider: 'codex',
            language: 'en',
            workspacePath,
          }),
        ),
    )

    assert.deepEqual(events, {
      kind: 'error',
      message: 'Codex exited with status code: 1',
      recovery: {
        recoverable: true,
        recoveryMode: 'resume-session',
        transientOnly: true,
      },
    })
  } finally {
    await rm(capturePath, { force: true }).catch(() => {})
  }
})

test('claude zero-exit without result is treated as a failed run', async () => {
  const outcome = await withFakeProviderCommand(
    'claude',
    `process.stdout.write('${JSON.stringify({
      type: 'assistant',
      message: {
        content: [{ type: 'text', text: 'Partial answer' }],
      },
    })}\\n')`,
    async (workspacePath) =>
      captureProviderOutcome(
        createRequest({
          provider: 'claude',
          model: 'claude-sonnet-4-6',
          language: 'en',
          workspacePath,
        }),
      ),
  )

  assert.deepEqual(outcome, {
    kind: 'error',
    message: 'Claude ended without emitting a terminal completion event.',
  })
})


test('claude capacity errors after session creation are resumable', async () => {
  const outcome = await withFakeProviderCommand(
    'claude',
    buildFakeClaudeCapacityErrorAfterSessionScript(),
    async (workspacePath) =>
      captureProviderRecoveryFailure(
        createRequest({
          provider: 'claude',
          model: 'claude-sonnet-4-6',
          language: 'en',
          workspacePath,
        }),
      ),
  )

  assert.deepEqual(outcome, {
    kind: 'error',
    message: 'Selected model is at capacity. Please try a different model.',
    recovery: {
      recoverable: true,
      recoveryMode: 'resume-session',
    },
  })
})

test('claude zero-exit after emitting a live session is still marked recoverable', async () => {
  const outcome = await withFakeProviderCommand(
    'claude',
    buildFakeClaudeRecoverableDisconnectScript(),
    async (workspacePath) =>
      captureProviderRecoveryFailure(
        createRequest({
          provider: 'claude',
          model: 'claude-sonnet-4-6',
          language: 'en',
          workspacePath,
        }),
      ),
  )

  assert.deepEqual(outcome, {
    kind: 'error',
    message: 'Claude ended without emitting a terminal completion event.',
    recovery: {
      recoverable: true,
      recoveryMode: 'resume-session',
    },
  })
})

test('claude automatically retries without --effort for older CLIs and logs the upgrade hint', async () => {
  const capturePath = path.join(
    os.tmpdir(),
    `chill-vibe-claude-effort-legacy-${Date.now()}-${Math.random().toString(36).slice(2)}.jsonl`,
  )

  try {
    const events = await withFakeProviderCommand(
      'claude',
      buildFakeClaudeLegacyEffortScript(capturePath),
      async (workspacePath) =>
        captureProviderLogs(
          createRequest({
            provider: 'claude',
            model: 'claude-sonnet-4-6',
            language: 'en',
            workspacePath,
          }),
        ),
    )

    assert.deepEqual(events, [
      {
        kind: 'log',
        message:
          'Detected an older local Claude CLI that does not support --effort. Chill Vibe retried automatically without that flag. Please upgrade Claude CLI with: npm update -g @anthropic-ai/claude-code',
      },
      { kind: 'done' },
    ])

    const launches = (await readFile(capturePath, 'utf8'))
      .trim()
      .split(/\r?\n/)
      .map((line) => JSON.parse(line) as string[])

    assert.equal(launches.length, 2)
    assert.ok(launches[0].includes('--effort'))
    assert.ok(!launches[1].includes('--effort'))
  } finally {
    await rm(capturePath, { force: true }).catch(() => {})
  }
})

test('a stale Claude recovery with only a continuation must never start an empty session', async () => {
  const capture = path.join(os.tmpdir(), 'cv-empty-resume-' + crypto.randomUUID() + '.jsonl')
  try {
    const events = await withFakeProviderCommand('claude', buildFakeClaudeStaleSessionScript(capture),
      async workspacePath => captureProviderLogs({
        ...createRequest({ provider: 'claude', workspacePath, sessionId: 'stale-session-id', prompt: '' }),
        recoverClaudeFailedTip: true,
      }))
    assert.equal(events.at(-1)?.kind, 'error')
    assert.equal((await readFile(capture, 'utf8')).trim().split('\n').length, 1)
  } finally {
    await rm(capture, { force: true })
  }
})

test('claude automatically retries without -r when the resumed session is stale and logs the recovery hint', async () => {
  const capturePath = path.join(
    os.tmpdir(),
    `chill-vibe-claude-stale-session-${Date.now()}-${Math.random().toString(36).slice(2)}.jsonl`,
  )

  try {
    const events = await withFakeProviderCommand(
      'claude',
      buildFakeClaudeStaleSessionScript(capturePath),
      async (workspacePath) =>
        captureProviderLogs(
          createRequest({
            provider: 'claude',
            model: 'claude-sonnet-4-6',
            language: 'en',
            workspacePath,
            sessionId: 'stale-session-id',
            prompt: 'Analyze this image.',
          }),
        ),
    )

    const doneIndex = events.findIndex((event) => event.kind === 'done')
    assert.notEqual(doneIndex, -1, `expected a terminal done event, got ${JSON.stringify(events)}`)
    assert.ok(
      events.some(
        (event) => event.kind === 'log' && /stale|resumed session|new session/i.test(event.message),
      ),
      `expected a stale-session recovery log, got ${JSON.stringify(events)}`,
    )

    const launches = (await readFile(capturePath, 'utf8'))
      .trim()
      .split(/\r?\n/)
      .map((line) => JSON.parse(line) as string[])

    assert.equal(launches.length, 2, `expected two CLI launches (initial + retry), got ${launches.length}`)
    assert.ok(launches[0].includes('-r'), 'initial launch should resume the session')
    assert.ok(launches[0].includes('stale-session-id'), 'initial launch should carry the stale id')
    assert.ok(!launches[1].includes('-r'), 'retry launch must drop -r to fork a fresh session')
    assert.ok(!launches[1].includes('stale-session-id'), 'retry launch must not reuse the stale id')
    // prompt and attachment intent must survive into the retry
    assert.ok(
      launches[1].some((arg) => typeof arg === 'string' && arg.includes('Analyze this image.')),
      `retry launch must preserve the original prompt, got ${JSON.stringify(launches[1])}`,
    )
  } finally {
    await rm(capturePath, { force: true }).catch(() => {})
  }
})

// 2026-11-20 审查：首次尝试失败后的自动重试要先 await 命令解析 / 修档 / spawn。这段空窗里 handle 上
// 没有活动进程，停止是空操作；旧实现的重试进程会在「已停止」之后照常起来并跑完整轮。
// 这里在重试提示那条 log 之后的下一个事件循环 tick 执行 ChatManager.stop 的同一套动作，正落在空窗里。
const stopDuringClaudeRetryGap = async (
  request: ChatRequest,
  retryNoticePattern: RegExp,
  options?: Parameters<typeof launchProviderRun>[2],
) => {
  type Handle = NonNullable<Awaited<ReturnType<typeof launchProviderRun>>>
  const terminalEvents: string[] = []
  let resolveHandle!: (handle: Handle) => void
  const handleReady = new Promise<Handle>((resolve) => {
    resolveHandle = resolve
  })
  let resolveStopped!: () => void
  const stopped = new Promise<void>((resolve) => {
    resolveStopped = resolve
  })

  const handle = await launchProviderRun(request, {
    onSession: () => undefined,
    onDelta: () => undefined,
    onLog: (message) => {
      if (!retryNoticePattern.test(message)) {
        return
      }
      void handleReady.then((launched) => setImmediate(() => {
        if (!tryInterruptProviderTurn(launched)) {
          launched.kill()
        }
        resolveStopped()
      }))
    },
    onAssistantMessage: () => undefined,
    onActivity: () => undefined,
    onDone: () => terminalEvents.push('done'),
    onError: (message) => terminalEvents.push(`error:${message}`),
  }, options)
  assert.ok(handle, 'Expected fake provider command to launch.')
  resolveHandle(handle)
  await stopped

  // 给「本该被拦下的重试」留足时间真的跑起来：再走一遍同样的命令解析，外加假 CLI 的启动时间。
  await resolveCommand('claude')
  await new Promise((resolve) => setTimeout(resolve, 1_500))
  return terminalEvents
}

const readCaptureLines = async (capturePath: string) =>
  (await readFile(capturePath, 'utf8'))
    .trim()
    .split(/\r?\n/)
    .map((line) => JSON.parse(line) as unknown)

test('claude single-shot: stopping during the stale-session retry gap does not launch the retry', async () => {
  const capturePath = path.join(
    os.tmpdir(),
    `chill-vibe-claude-stale-stop-${Date.now()}-${Math.random().toString(36).slice(2)}.jsonl`,
  )

  try {
    const terminalEvents = await withFakeProviderCommand(
      'claude',
      buildFakeClaudeStaleSessionScript(capturePath),
      async (workspacePath) =>
        stopDuringClaudeRetryGap(
          createRequest({
            provider: 'claude',
            model: 'claude-sonnet-4-6',
            language: 'en',
            workspacePath,
            sessionId: 'stale-session-id',
            prompt: 'Cancelled prompt.',
          }),
          /stale|resumed session|new session/i,
        ),
    )

    const launches = await readCaptureLines(capturePath)
    assert.equal(launches.length, 1, `a stopped run must not relaunch, got ${JSON.stringify(launches)}`)
    assert.deepEqual(terminalEvents, [])
  } finally {
    await rm(capturePath, { force: true }).catch(() => {})
  }
})

test('claude single-shot: stopping during the --effort fallback retry gap does not launch the retry', async () => {
  const capturePath = path.join(
    os.tmpdir(),
    `chill-vibe-claude-effort-stop-${Date.now()}-${Math.random().toString(36).slice(2)}.jsonl`,
  )

  try {
    const terminalEvents = await withFakeProviderCommand(
      'claude',
      buildFakeClaudeLegacyEffortScript(capturePath),
      async (workspacePath) =>
        stopDuringClaudeRetryGap(
          createRequest({
            provider: 'claude',
            model: 'claude-sonnet-4-6',
            language: 'en',
            workspacePath,
            prompt: 'Cancelled prompt.',
          }),
          /--effort/,
        ),
    )

    const launches = await readCaptureLines(capturePath)
    assert.equal(launches.length, 1, `a stopped run must not relaunch, got ${JSON.stringify(launches)}`)
    assert.deepEqual(terminalEvents, [])
  } finally {
    await rm(capturePath, { force: true }).catch(() => {})
  }
})

const buildFakeClaudeKeepaliveStaleSessionScript = (capturePath: string) =>
  [
    "const fs = require('node:fs')",
    "const readline = require('node:readline')",
    `const capturePath = ${JSON.stringify(capturePath)}`,
    "const argv = process.argv.slice(2)",
    "const capture = (entry) => fs.appendFileSync(capturePath, `${JSON.stringify(entry)}\\n`, 'utf8')",
    "capture({ kind: 'launch', resumed: argv.includes('-r') })",
    "const reply = (message) => process.stdout.write(`${JSON.stringify(message)}\\n`)",
    "if (argv.includes('-r')) {",
    "  process.stderr.write('Error: No deferred tool marker found in the resumed session. Either the session was not deferred, the marker is stale (tool already ran), or it exceeds the tail-scan window. Provide a prompt to continue the conversation.\\n')",
    '  process.exit(1)',
    '}',
    "const rl = readline.createInterface({ input: process.stdin })",
    "rl.on('line', (line) => {",
    '  let message',
    '  try { message = JSON.parse(line) } catch { return }',
    "  if (!message || message.type !== 'user') return",
    "  capture({ kind: 'user-message' })",
    "  reply({ type: 'system', subtype: 'init', session_id: 'claude-session-recovered' })",
    "  reply({ type: 'assistant', message: { content: [{ type: 'text', text: 'Recovered reply' }] } })",
    "  reply({ type: 'result', is_error: false, result: 'ok' })",
    '})',
    "rl.on('close', () => process.exit(0))",
  ].join('\n')

test('claude keepalive: stopping during the stale-session retry gap neither respawns nor writes the prompt', async () => {
  const capturePath = path.join(
    os.tmpdir(),
    `chill-vibe-claude-keepalive-stale-stop-${Date.now()}-${Math.random().toString(36).slice(2)}.jsonl`,
  )
  const pool = new ClaudeSessionPool({ onUnsolicited: () => {} })

  try {
    const terminalEvents = await withFakeProviderCommand(
      'claude',
      buildFakeClaudeKeepaliveStaleSessionScript(capturePath),
      async (workspacePath) => {
        try {
          return await stopDuringClaudeRetryGap(
            {
              ...createRequest({
                provider: 'claude',
                model: 'claude-sonnet-4-6',
                language: 'en',
                workspacePath,
                sessionId: 'stale-session-id',
                prompt: 'Cancelled prompt.',
              }),
              cardId: 'card-keepalive-retry-gap',
            },
            /stale|resumed session|new session/i,
            { claudeSessionPool: pool },
          )
        } finally {
          pool.dispose()
        }
      },
    )

    const captured = await readCaptureLines(capturePath)
    assert.deepEqual(
      captured,
      [{ kind: 'launch', resumed: true }],
      'a stopped run must not respawn the pooled CLI or hand it the cancelled prompt',
    )
    assert.deepEqual(terminalEvents, [])
    assert.equal(pool.hasEntry('card-keepalive-retry-gap'), false)
  } finally {
    pool.dispose()
    await rm(capturePath, { force: true }).catch(() => {})
  }
})


test('claude assistant tool_use messages do not leak bare call protocol markers as deltas', async () => {
  const script = [
    "const reply = (message) => process.stdout.write(`${JSON.stringify(message)}\\n`)",
    "reply({ type: 'system', subtype: 'init', session_id: 'claude-session-tool-call-marker' })",
    "reply({",
    "  type: 'assistant',",
    "  message: {",
    "    id: 'msg_tool_call_marker',",
    "    content: [",
    "      { type: 'text', text: 'call:' },",
    "      {",
    "        type: 'tool_use',",
    "        id: 'toolu_read_marker',",
    "        name: 'Read',",
    "        input: { file_path: 'src/App.tsx' },",
    "      },",
    "    ],",
    "  },",
    "})",
    "reply({ type: 'result', is_error: false, result: 'ok' })",
  ].join('\n')

  const events = await withFakeProviderCommand(
    'claude',
    script,
    async (workspacePath) =>
      captureProviderEvents(
        createRequest({
          provider: 'claude',
          language: 'en',
          workspacePath,
        }),
      ),
  )

  assert.equal(
    events.some((event) => event.kind === 'delta' && /call\s*:/i.test(event.content)),
    false,
    `bare call marker leaked as delta: ${JSON.stringify(events)}`,
  )
  assert.ok(
    events.some(
      (event) =>
        event.kind === 'activity' &&
        event.activity.kind === 'tool' &&
        event.activity.toolName === 'Read',
    ),
    `expected native Read tool activity, got ${JSON.stringify(events)}`,
  )
})

test('claude final assistant text tool-call XML is stripped and resumes instead of ending on count', async () => {
  const script = [
    "const reply = (message) => process.stdout.write(`${JSON.stringify(message)}\\n`)",
    "reply({ type: 'system', subtype: 'init', session_id: 'claude-session-final-typed-tool' })",
    "reply({",
    "  type: 'assistant',",
    "  message: {",
    "    id: 'msg_final_typed_tool',",
    "    content: [",
    "      {",
    "        type: 'text',",
    "        text: 'Inspect first.\\n\\n<function_calls>\\n  <invoke name=\"Grep\">\\n    <parameter name=\"output_mode\">count',",
    "      },",
    "    ],",
    "  },",
    "})",
    "reply({ type: 'result', is_error: false, result: 'ok' })",
  ].join('\n')

  const events = await withFakeProviderCommand(
    'claude',
    script,
    async (workspacePath) =>
      captureProviderEvents(
        createRequest({
          provider: 'claude',
          language: 'en',
          workspacePath,
        }),
      ),
  )

  const visibleText = events
    .filter((event) => event.kind === 'delta')
    .map((event) => event.content)
    .join('')

  assert.match(visibleText, /Inspect first\./)
  assert.doesNotMatch(visibleText, /count|parameter|function_calls|invoke/i)
  assert.ok(
    events.some(
      (event) =>
        event.kind === 'error' &&
        /without running its tool call/i.test(event.message),
    ),
    `expected resumable typed-tool-call error, got ${JSON.stringify(events)}`,
  )
  assert.equal(
    events.some((event) => event.kind === 'done'),
    false,
    `typed tool-call turn should not end cleanly: ${JSON.stringify(events)}`,
  )
})

test('claude malformed tool-call retry chatter is hidden while the session auto-resumes', async () => {
  const script = [
    "const reply = (message) => process.stdout.write(`${JSON.stringify(message)}\\n`)",
    "reply({ type: 'system', subtype: 'init', session_id: 'claude-session-hidden-typed-tool-chatter' })",
    "reply({",
    "  type: 'assistant',",
    "  message: {",
    "    id: 'msg_hidden_typed_tool_chatter',",
    "    content: [",
    "      {",
    "        type: 'text',",
    "        text: '工具调用格式坏了,我重新发。\\n\\n<invoke name=\"Grep\"><parameter name=\"output_mode\">count',",
    "      },",
    "    ],",
    "  },",
    "})",
    "reply({ type: 'result', is_error: false, result: 'ok' })",
  ].join('\n')

  const events = await withFakeProviderCommand(
    'claude',
    script,
    async (workspacePath) =>
      Promise.all([
        captureProviderEvents(
          createRequest({
            provider: 'claude',
            language: 'zh-CN',
            workspacePath,
          }),
        ),
        captureProviderRecoveryFailure(
          createRequest({
            provider: 'claude',
            language: 'zh-CN',
            workspacePath,
          }),
        ),
      ]).then(([visibleEvents, recoveryFailure]) => ({ visibleEvents, recoveryFailure })),
  )

  const visibleText = events.visibleEvents
    .filter((event) => event.kind === 'delta')
    .map((event) => event.content)
    .join('')

  assert.doesNotMatch(visibleText, /工具调用|重新发|count|parameter|invoke/i)
  assert.deepEqual(events.recoveryFailure.recovery, {
    recoverable: true,
    recoveryMode: 'resume-session',
  })
})

test('claude malformed tool-call retry chatter remains hidden in ordinary event capture', async () => {
  const script = [
    "const reply = (message) => process.stdout.write(`${JSON.stringify(message)}\\n`)",
    "reply({ type: 'system', subtype: 'init', session_id: 'claude-session-hidden-typed-tool-chatter-events' })",
    "reply({",
    "  type: 'assistant',",
    "  message: {",
    "    id: 'msg_hidden_typed_tool_chatter_events',",
    "    content: [",
    "      {",
    "        type: 'text',",
    "        text: '工具调用格式坏了,我重新发。\\n\\n<invoke name=\"Grep\"><parameter name=\"output_mode\">count',",
    "      },",
    "    ],",
    "  },",
    "})",
    "reply({ type: 'result', is_error: false, result: 'ok' })",
  ].join('\n')

  const events = await withFakeProviderCommand(
    'claude',
    script,
    async (workspacePath) =>
      captureProviderEvents(
        createRequest({
          provider: 'claude',
          language: 'zh-CN',
          workspacePath,
        }),
      ),
  )

  const visibleText = events
    .filter((event) => event.kind === 'delta')
    .map((event) => event.content)
    .join('')

  assert.doesNotMatch(visibleText, /工具调用|重新发|count|parameter|invoke/i)
  assert.ok(
    events.some(
      (event) =>
        event.kind === 'error',
    ),
    `expected typed-tool-call error, got ${JSON.stringify(events)}`,
  )
})

test('claude malformed tool-call marker court is hidden with typed XML tool call', async () => {
  const script = [
    "const reply = (message) => process.stdout.write(`${JSON.stringify(message)}\\n`)",
    "reply({ type: 'system', subtype: 'init', session_id: 'claude-session-hidden-court-marker' })",
    "reply({",
    "  type: 'assistant',",
    "  message: {",
    "    id: 'msg_hidden_court_marker',",
    "    content: [",
    "      {",
    "        type: 'text',",
    "        text: 'grep 没匹配到,可能 types 是多行格式。换个方式查。\\n\\ncourt\\n<invoke name=\"Bash\"><parameter name=\"command\">echo ok</parameter><parameter name=\"description\">提取所有types数组的值并统计</parameter></invoke>',",
    "      },",
    "    ],",
    "  },",
    "})",
    "reply({ type: 'result', is_error: false, result: 'ok' })",
  ].join('\n')

  const events = await withFakeProviderCommand(
    'claude',
    script,
    async (workspacePath) =>
      captureProviderEvents(
        createRequest({
          provider: 'claude',
          language: 'zh-CN',
          workspacePath,
        }),
      ),
  )

  const visibleText = events
    .filter((event) => event.kind === 'delta')
    .map((event) => event.content)
    .join('')

  assert.doesNotMatch(visibleText, /\bcourt\b/i)
  assert.doesNotMatch(visibleText, /parameter|invoke/i)
  assert.ok(
    events.some((event) => event.kind === 'error'),
    `expected typed-tool-call recovery error, got ${JSON.stringify(events)}`,
  )
})

test('claude streamed malformed tool-call marker court is buffered until XML disambiguates', async () => {
  const streamedText =
    'grep 没匹配到,可能 types 是多行格式。换个方式查。\n\n' +
    'court\n' +
    '<invoke name="Bash"><parameter name="command">echo ok</parameter></invoke>'
  const chunks = [
    streamedText.slice(0, 32),
    streamedText.slice(32, 50),
    streamedText.slice(50, 58),
    streamedText.slice(58),
  ]
  const script = [
    "const reply = (message) => process.stdout.write(`${JSON.stringify(message)}\\n`)",
    "reply({ type: 'system', subtype: 'init', session_id: 'claude-session-streamed-hidden-court-marker' })",
    `const chunks = ${JSON.stringify(chunks)}`,
    "for (const text of chunks) {",
    "  reply({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text } } })",
    "}",
    "reply({ type: 'result', is_error: false, result: 'ok' })",
  ].join('\n')

  const events = await withFakeProviderCommand(
    'claude',
    script,
    async (workspacePath) =>
      captureProviderEvents(
        createRequest({
          provider: 'claude',
          language: 'zh-CN',
          workspacePath,
        }),
      ),
  )

  const visibleText = events
    .filter((event) => event.kind === 'delta')
    .map((event) => event.content)
    .join('')

  assert.doesNotMatch(visibleText, /\bcourt\b/i)
  assert.doesNotMatch(visibleText, /parameter|invoke/i)
  assert.ok(
    events.some((event) => event.kind === 'error'),
    `expected typed-tool-call recovery error, got ${JSON.stringify(events)}`,
  )
})

test('claude ask-user tool use keeps prose before the question and then emits the structured activity', async () => {
  const events = await withFakeProviderCommand(
    'claude',
    buildFakeClaudeAskUserToolWithProseScript(),
    async (workspacePath) =>
      captureProviderEvents(
        createRequest({
          provider: 'claude',
          model: 'claude-sonnet-4-6',
          language: 'en',
          workspacePath,
        }),
      ),
  )

  assert.deepEqual(events, [
    {
      kind: 'delta',
      content: 'I reviewed the previous work and found the risky path.',
      itemId: 'msg_ask_user_tool_prose:text',
    },
    {
      kind: 'activity',
      activity: {
        itemId: 'toolu_ask_user_prose',
        kind: 'ask-user',
        status: 'completed',
        header: 'Confirmation',
        question: 'Which path should I use?',
        multiSelect: false,
        nativeTool: true,
        options: [
          { label: 'Patch now', description: 'Keep the smallest diff.' },
          { label: 'Refactor first', description: 'Clean the flow before patching.' },
        ],
      },
    },
    { kind: 'done' },
  ])
})

test('claude ask-user XML emits the interactive activity without leaking the raw XML as a delta', async () => {
  const events = await withFakeProviderCommand(
    'claude',
    buildFakeClaudeAskUserXmlScript(),
    async (workspacePath) =>
      captureProviderEvents(
        createRequest({
          provider: 'claude',
          model: 'claude-sonnet-4-6',
          language: 'en',
          workspacePath,
        }),
      ),
  )

  assert.deepEqual(events, [
    {
      kind: 'activity',
      activity: {
        itemId: 'msg_ask_user_xml',
        kind: 'ask-user',
        status: 'completed',
        header: 'Confirmation',
        question: 'Which path should I use?',
        multiSelect: false,
        options: [
          { label: 'Delete normally', description: 'Delete only the current skill.' },
          { label: 'Check impact first', description: 'Inspect remotes and refs before deciding.' },
        ],
      },
    },
    { kind: 'done' },
  ])
})

test('claude ask-user XML streamed as partial-message deltas does not leak raw XML', async () => {
  const events = await withFakeProviderCommand(
    'claude',
    buildFakeClaudeAskUserXmlPartialStreamScript(),
    async (workspacePath) =>
      captureProviderEvents(
        createRequest({
          provider: 'claude',
          model: 'claude-sonnet-4-6',
          language: 'en',
          workspacePath,
        }),
      ),
  )

  const deltaText = events
    .filter((event): event is { kind: 'delta'; content: string } => event.kind === 'delta')
    .map((event) => event.content)
    .join('')

  assert.equal(
    deltaText.includes('ask-user-question'),
    false,
    `raw ask-user XML leaked into deltas: ${JSON.stringify(deltaText)}`,
  )
  assert.equal(deltaText.includes('<ask-user'), false)
  assert.equal(deltaText.trim(), '')

  const askUserActivity = events.find(
    (event) => event.kind === 'activity' && event.activity.kind === 'ask-user',
  )
  assert.ok(askUserActivity, 'expected an ask-user activity to be emitted')
})

test('claude prose before ask-user XML keeps the prose delta and strips only the XML', async () => {
  const events = await withFakeProviderCommand(
    'claude',
    buildFakeClaudeProseThenAskUserXmlPartialStreamScript(),
    async (workspacePath) =>
      captureProviderEvents(
        createRequest({
          provider: 'claude',
          model: 'claude-sonnet-4-6',
          language: 'en',
          workspacePath,
        }),
      ),
  )

  const deltaText = events
    .filter((event): event is { kind: 'delta'; content: string } => event.kind === 'delta')
    .map((event) => event.content)
    .join('')

  assert.equal(deltaText.includes('ask-user-question'), false)
  assert.equal(deltaText.includes('<ask-user'), false)
  assert.equal(deltaText.trim(), 'Here is the context before I ask.')

  const askUserActivity = events.find(
    (event) => event.kind === 'activity' && event.activity.kind === 'ask-user',
  )
  assert.ok(askUserActivity, 'expected an ask-user activity to be emitted')
})

test('codex app-server retries turn/start without effort when an older CLI rejects that field', async () => {
  const capturePath = path.join(
    os.tmpdir(),
    `chill-vibe-codex-turn-effort-legacy-${Date.now()}-${Math.random().toString(36).slice(2)}.jsonl`,
  )

  try {
    const events = await withFakeProviderCommand(
      'codex',
      buildFakeCodexLegacyTurnEffortScript(capturePath),
      async (workspacePath) =>
        captureProviderLogs(
          createRequest({
            provider: 'codex',
            language: 'en',
            workspacePath,
          }),
        ),
    )

    assert.deepEqual(events, [
      {
        kind: 'log',
        message:
          'Detected an older local Codex CLI that does not support app-server reasoning effort. Chill Vibe retried automatically without that field for this run.',
      },
      { kind: 'done' },
    ])

    const requests = (await readFile(capturePath, 'utf8'))
      .trim()
      .split(/\r?\n/)
      .map((line) => JSON.parse(line) as { method?: string; params?: Record<string, unknown> })
      .filter((request) => request.method === 'turn/start')

    assert.equal(requests.length, 2)
    assert.ok(Object.prototype.hasOwnProperty.call(requests[0]?.params ?? {}, 'effort'))
    assert.ok(!Object.prototype.hasOwnProperty.call(requests[1]?.params ?? {}, 'effort'))
  } finally {
    await rm(capturePath, { force: true }).catch(() => {})
  }
})

const expectedCodexImageReview = [
  ...['view-1', 'view-2'].map(itemId => ({
    kind: 'activity',
    activity: {
      itemId,
      kind: 'tool',
      status: 'completed',
      toolName: 'Read',
      summary: 'view.png',
      toolInput: { file_path: 'C:/Users/demo/view.png' },
    },
  })),
  { kind: 'assistant_message', itemId: 'result', content: '![result](C:/Users/demo/view.png)' },
]

test('codex app-server keeps repeated image views in tools and links generated files without changing explicit images', async () => {
  const events = await withFakeProviderCommand(
    'codex',
    buildFakeCodexImageItemsScript(),
    async (workspacePath) =>
      captureProviderEvents(
        createRequest({
          provider: 'codex',
          language: 'zh-CN',
          workspacePath,
        }),
      ),
  )

  assert.deepEqual(events, [
    {
      kind: 'assistant_message',
      itemId: 'exec-gen-1',
      content: '[已生成图片](C:/Users/demo/.codex/generated_images/s/exec-gen-1.png)',
    },
    ...expectedCodexImageReview,
    { kind: 'done' },
  ])
})

test('codex app-server localizes the generated image link for English UI', async () => {
  const events = await withFakeProviderCommand(
    'codex',
    buildFakeCodexImageItemsScript(),
    async (workspacePath) =>
      captureProviderEvents(
        createRequest({
          provider: 'codex',
          language: 'en',
          workspacePath,
        }),
      ),
  )

  assert.deepEqual(events, [
    {
      kind: 'assistant_message',
      itemId: 'exec-gen-1',
      content: '[Image generated](C:/Users/demo/.codex/generated_images/s/exec-gen-1.png)',
    },
    ...expectedCodexImageReview,
    { kind: 'done' },
  ])
})

test('codex app-server drops inline imageGeneration payloads that are not valid base64', async () => {
  const events = await withFakeProviderCommand(
    'codex',
    buildFakeCodexInlineImageScript('not base64 at all!!!'),
    async (workspacePath) =>
      captureProviderEvents(
        createRequest({
          provider: 'codex',
          language: 'zh-CN',
          workspacePath,
        }),
      ),
  )

  assert.deepEqual(events, [{ kind: 'done' }])
})

test('codex app-server escapes angle brackets in image markdown destinations', async () => {
  const events = await withFakeProviderCommand(
    'codex',
    buildFakeCodexImageItemsScript('C:/Users/demo/a<b.png'),
    async (workspacePath) =>
      captureProviderEvents(
        createRequest({
          provider: 'codex',
          language: 'zh-CN',
          workspacePath,
        }),
      ),
  )

  assert.deepEqual(events, [
    {
      kind: 'assistant_message',
      itemId: 'exec-gen-1',
      content: '[已生成图片](<C:/Users/demo/a%3Cb.png>)',
    },
    ...expectedCodexImageReview,
    { kind: 'done' },
  ])
})

test('codex app-server persists inline imageGeneration base64 into the attachments directory', async () => {
  const events = await withFakeProviderCommand(
    'codex',
    buildFakeCodexInlineImageScript(),
    async (workspacePath) => {
      const captured = await captureProviderEvents(
        createRequest({
          provider: 'codex',
          language: 'zh-CN',
          workspacePath,
        }),
      )
      const message = captured.find((event) => event.kind === 'assistant_message')
      const content = message?.kind === 'assistant_message' ? message.content : ''
      const match = content.match(/^\[已生成图片\]\((.+)\)$/)
      assert.ok(match?.[1], `expected a generated image link, got: ${content}`)
      const dataDir = process.env.CHILL_VIBE_DATA_DIR ?? ''
      const written = await readdir(path.join(dataDir, 'attachments'))
      assert.ok(written.some((name) => name.startsWith('codex-image-') && name.endsWith('.png')), `expected an image attachment, got: ${written.join(', ')}`)
      assert.ok(match[1]!.replace(/\\/g, '/').endsWith(written.find((name) => name.startsWith('codex-image-'))!))
      return captured
    },
  )

  assert.equal(events.at(-1)?.kind, 'done')
})

test('codex app-server forwards the final assistant message even after delta streaming', async () => {
  const events = await withFakeProviderCommand(
    'codex',
    buildFakeCodexDeltaThenAssistantMessageScript(),
    async (workspacePath) =>
      captureProviderEvents(
        createRequest({
          provider: 'codex',
          language: 'en',
          workspacePath,
        }),
      ),
  )

  assert.deepEqual(events, [
    {
      kind: 'delta',
      content: 'First paragraph Second paragraph',
      itemId: 'assistant-item-1',
    },
    {
      kind: 'assistant_message',
      itemId: 'assistant-item-1',
      content: 'First paragraph\n\nSecond paragraph',
    },
    { kind: 'done' },
  ])
})

test('codex app-server preserves newline-only delta chunks during streaming', async () => {
  const events = await withFakeProviderCommand(
    'codex',
    buildFakeCodexDeltaWhitespaceChunksScript(),
    async (workspacePath) =>
      captureProviderEvents(
        createRequest({
          provider: 'codex',
          language: 'en',
          workspacePath,
        }),
      ),
  )

  assert.deepEqual(events, [
    { kind: 'delta', content: 'First paragraph', itemId: 'assistant-item-1' },
    { kind: 'delta', content: '\n\n', itemId: 'assistant-item-1' },
    { kind: 'delta', content: 'Second paragraph', itemId: 'assistant-item-1' },
    {
      kind: 'assistant_message',
      itemId: 'assistant-item-1',
      content: 'First paragraph\n\nSecond paragraph',
    },
    { kind: 'done' },
  ])
})

test('codex app-server suppresses raw commentary JSON deltas and emits reasoning activity instead', async () => {
  const events = await withFakeProviderCommand(
    'codex',
    buildFakeCodexCommentaryDeltaScript(),
    async (workspacePath) =>
      captureProviderEvents(
        createRequest({
          provider: 'codex',
          language: 'zh-CN',
          workspacePath,
        }),
      ),
  )

  assert.deepEqual(events, [
    {
      kind: 'activity',
      activity: {
        itemId: 'assistant-item-1',
        kind: 'reasoning',
        status: 'completed',
        text: '先确认 JSON 结构，再精确读取锻炉和候选效果。',
      },
    },
    { kind: 'done' },
  ])
})

test('codex app-server stays compatible when an older CLI rejects the --listen flag', async () => {
  const capturePath = path.join(
    os.tmpdir(),
    `chill-vibe-codex-app-server-legacy-listen-${Date.now()}-${Math.random().toString(36).slice(2)}.jsonl`,
  )

  try {
    const outcome = await withFakeProviderCommand(
      'codex',
      buildFakeCodexLegacyAppServerScript(capturePath),
      async (workspacePath) =>
        captureProviderOutcome(
          createRequest({
            provider: 'codex',
            language: 'en',
            workspacePath,
          }),
        ),
    )

    assert.deepEqual(outcome, { kind: 'done' })

    const requests = (await readFile(capturePath, 'utf8'))
      .trim()
      .split(/\r?\n/)
      .map((line) => JSON.parse(line) as { method?: string })

    assert.ok(requests.some((request) => request.method === 'initialize'))
    assert.ok(requests.some((request) => request.method === 'thread/start'))
    assert.ok(requests.some((request) => request.method === 'turn/start'))
  } finally {
    await rm(capturePath, { force: true }).catch(() => {})
  }
})

test('codex audio eviction is silent, without swallowing a later real compaction or reordering usage', async () => {
  const script = `
    const fs = require('node:fs')
    const file = require('node:path').resolve('rollout-test-thread-1.jsonl')
    const reply = message => process.stdout.write(JSON.stringify(message) + '\\n')
    const ids = { threadId: 'thread-1', turnId: 'turn-1' }
    const compact = (id, response) => {
      const rows = [
        {type:'compacted',payload:{message:'',replacement_history:[
          {type:'custom_tool_call_output',output:[{type:'input_audio',audio_url:'data:audio/mpeg;base64,YQ=='}],
            internal_chat_message_metadata_passthrough:{turn_id:ids.turnId}}
        ],replacement_history_metadata:[{history_sequence:1,sampled_through_sequence:27}],compaction_response_id:response,
          latest_token_usage_record:{thread_id:ids.threadId,turn_id:ids.turnId,session_id:ids.threadId}}},
        {type:'event_msg',payload:{type:'item_completed',thread_id:ids.threadId,turn_id:ids.turnId,
          item:{type:'ContextCompaction',id}}}
      ]
      reply({method:'item/completed',params:{...ids,item:{type:'contextCompaction',id}}})
      reply({method:'thread/compacted',params:ids})
      setTimeout(() => fs.appendFileSync(file,rows.map(r => JSON.stringify(r)+'\\n').join('')),25)
    }
    require('node:readline').createInterface({input:process.stdin}).on('line', line => {
      const {method,id} = JSON.parse(line)
      if (!id) return
      reply({id,result:method === 'thread/start' ? {thread:{id:ids.threadId,path:file}} : {}})
      if (method !== 'turn/start') return
      compact('audio-1',null)
      reply({method:'thread/tokenUsage/updated',params:{...ids,tokenUsage:{last:{totalTokens:286117},modelContextWindow:828400}}})
      compact('audio-2',null)
      compact('summary','resp_real')
      reply({method:'turn/completed',params:ids})
    })
  `
  const events = await withFakeProviderCommand('codex', script, workspacePath => new Promise<unknown[]>((resolve, reject) => {
    const seen: unknown[] = []
    void launchProviderRun(createRequest({workspacePath}), {
      onSession() {}, onLog() {}, onDelta() {}, onAssistantMessage() {},
      onContextUsage: usage => seen.push(usage),
      onActivity: activity => seen.push(activity.itemId),
      onDone: () => resolve(seen),
      onError: message => reject(new Error(message)),
    }).catch(reject)
  }))
  assert.deepEqual(events, [{used:286117,size:828400}, 'summary', {reset:true,compaction:'cli-auto'}])
})

test('codex app-server collapses duplicate compaction notifications into one activity', async () => {
  const events = await withFakeProviderCommand(
    'codex',
    buildFakeCodexDuplicateCompactionScript(),
    async (workspacePath) =>
      captureProviderActivities(
        createRequest({
          provider: 'codex',
          language: 'en',
          workspacePath,
          prompt: 'Continue after compaction',
        }),
      ),
  )

  assert.deepEqual(events, [
    {
      kind: 'activity',
      activity: {
        itemId: 'compact-item-1',
        kind: 'compaction',
        status: 'completed',
        trigger: 'auto',
      },
    },
    { kind: 'done' },
  ])
})

test('codex app-server isolates child output and waits for active sub-agents after root completion', async () => {
  const events = await withFakeProviderCommand(
    'codex',
    buildFakeCodexSubAgentStatusScript(),
    async (workspacePath) =>
      captureProviderEvents(
        createRequest({
          provider: 'codex',
          language: 'en',
          workspacePath,
        }),
      ),
  )

  const deltaText = events
    .filter((event): event is { kind: 'delta'; content: string; itemId?: string } => event.kind === 'delta')
    .map((event) => event.content)
    .join('')
  assert.doesNotMatch(deltaText, /CHILD DELTA MUST NOT LEAK/)
  assert.doesNotMatch(JSON.stringify(events), /CHILD OUTPUT MUST NOT LEAK/)

  const parentMessage = events.find(
    (event) => event.kind === 'assistant_message' && event.itemId === 'parent-message',
  )
  assert.deepEqual(parentMessage, {
    kind: 'assistant_message',
    itemId: 'parent-message',
    content: 'Parent answer',
  })

  type CapturedEvent = (typeof events)[number]
  type AgentStatusEvent = Extract<CapturedEvent, { kind: 'activity' }> & {
    activity: Extract<StreamActivity, { kind: 'agents' }>
  }
  const isAgentStatusEvent = (event: CapturedEvent): event is AgentStatusEvent =>
      event.kind === 'activity' &&
      event.activity.kind === 'agents' &&
      event.activity.view === 'status'
  const statusActivities = events.filter(isAgentStatusEvent)
  assert.ok(statusActivities.length >= 2)
  assert.ok(statusActivities.some(
    (event) =>
      event.kind === 'activity' &&
      event.activity.kind === 'agents' &&
      event.activity.agents.some(
        (agent) => agent.path === '/root/reviewer' && agent.activity?.includes('$ pnpm test'),
      ),
  ))
  assert.deepEqual(statusActivities.at(-1)?.activity.agents, [])
  assert.equal(events.at(-1)?.kind, 'done')
})

test('codex app-server finishes on completed sub-agent activities in either root completion order', async () => {
  for (const childCompletesFirst of [true, false]) {
    const events = await withFakeProviderCommand(
      'codex',
      buildFakeCodexSubAgentStatusScript(true, childCompletesFirst),
      async (workspacePath) => captureProviderEvents(createRequest({ provider: 'codex', language: 'en', workspacePath })),
    )
    assert.equal(events.at(-1)?.kind, 'done', `childCompletesFirst=${childCompletesFirst}`)
    assert.equal(events.filter((event) => event.kind === 'done').length, 1)
    const lastStatus = events.findLast((event) => event.kind === 'activity' && event.activity.kind === 'agents' && event.activity.view === 'status')
    assert.ok(lastStatus?.kind === 'activity' && lastStatus.activity.kind === 'agents')
    assert.deepEqual(lastStatus.activity.agents, [])
  }
})

test('Codex continues on the same root while agents work and survives the last child finishing', async () => {
  const script = buildFakeCodexSilentSubAgentAfterRootCompletionScript(
    "reply({ method: 'thread/tokenUsage/updated', params: { threadId: 'thread-root', tokenUsage: { last: { totalTokens: 583074 } } } })",
    `if (started) {
      const { method, params, id } = request
      if (method === 'turn/start' && params.input[0].text === 'reject') {
        reply({ id, error: { message: 'refused' } })
      } else if (method === 'turn/start' && params.input[0].text === 'quick') {
        reply({ method: 'turn/started', params: { threadId: 'thread-root', turn: { id: 'quick' } } })
        reply({ method: 'turn/completed', params: { threadId: 'thread-root', turn: { id: 'quick', status: 'completed' } } })
        reply({ id, result: { turn: { id: 'quick' } } })
      } else if (method === 'turn/start' && params.input[0].text === 'before') {
        reply({ id, result: { turn: { id: 'before' } } })
      } else if (method === 'turn/steer' && params.expectedTurnId === 'before' && params.input[0].text === 'race') {
        reply({ method: 'turn/completed', params: { threadId: 'thread-root', turn: { id: 'before', status: 'completed' } } })
        reply({ id, error: { message: 'no active turn' } })
      } else if (method === 'turn/start' && params.input[0].text === 'invalid') {
        reply({ id, result: { turn: { id: 'must-not-start' } } })
      } else if (method === 'turn/start' && params.input[0].text === 'race') {
        reply({ id, result: { turn: { id: 'ending' } } })
        reply({ method: 'turn/started', params: { threadId: 'thread-root', turn: { id: 'ending' } } })
      } else if (method === 'turn/steer' && params.expectedTurnId === 'ending' && params.input[0].text === 'first') {
        reply({ id, error: { message: 'no active turn' } })
        setTimeout(() => reply({ method: 'turn/completed', params: { threadId: 'thread-root', turn: { id: 'ending', status: 'completed' } } }), 20)
      } else if (method === 'turn/start' && params.threadId === 'thread-root' && params.input.length === 1 && params.input[0].text === 'first') {
        reply({ method: 'turn/completed', params: { threadId: 'thread-child', turn: { id: 'child', status: 'completed' } } })
        reply({ id, result: { turn: { id: 'next' } } })
        reply({ method: 'turn/started', params: { threadId: 'thread-root', turn: { id: 'next' } } })
      } else if (method === 'turn/steer' && params.expectedTurnId === 'next' && params.input[0].text === 'second') {
        reply({ id, result: { turnId: 'next' } })
        reply({ method: 'item/completed', params: { threadId: 'thread-root', turnId: 'next', item: { id: 'answer', type: 'agentMessage', text: 'Still here' } } })
        reply({ method: 'turn/completed', params: { threadId: 'thread-root', turn: { id: 'next', status: 'completed' } } })
      } else reply({ id, error: { message: 'unexpected request' } })
      return
    }`,
  )
  await withFakeProviderCommand('codex', script, async (workspacePath) => {
    let ready!: () => void
    let done!: () => void
    const barrier = new Promise<void>((resolve) => { ready = resolve })
    const completed = new Promise<void>((resolve) => { done = resolve })
    const errors: string[] = []
    const answers: string[] = []
    const child = await launchProviderRun(createRequest({ provider: 'codex', workspacePath }), {
      onSession: () => undefined,
      onContextUsage: ({ used }) => { if (used === 583074) ready() },
      onDelta: () => undefined,
      onLog: () => undefined,
      onAssistantMessage: ({ content }) => { answers.push(content) },
      onActivity: () => undefined,
      onDone: done,
      onError: (message) => { errors.push(message); done() },
    })
    assert.ok(child)
    const timeout = new Promise<never>((_, reject) => {
      setTimeout(() => reject(new Error('timeout waiting for codex')), 5000).unref()
    })
    try {
      await Promise.race([barrier, timeout])
      const send = (prompt: string) => tryInjectProviderTurnMessage(child, { prompt, attachments: [] })
      assert.equal(await Promise.race([send('reject'), timeout]), false)
      // A delayed acknowledgement must not reactivate a turn that already ended.
      assert.equal(await Promise.race([send('quick'), timeout]), true)
      // The turn can finish after we write steer but before Codex accepts the input.
      assert.equal(await Promise.race([send('before'), timeout]), true)
      // Rejection alone cannot authorize a second delivery while the turn is still running.
      assert.equal(await Promise.race([send('invalid'), timeout]), false)
      assert.equal(await Promise.race([send('race'), timeout]), true)
      assert.deepEqual(await Promise.race([Promise.all([send('first'), send('second')]), timeout]), [true, true])
      await Promise.race([completed, timeout])
      assert.deepEqual(errors, [])
      assert.deepEqual(answers, ['Still here'])
    } finally {
      if (!child.killed) child.kill()
    }
  })
})

test('codex stop preserves a completed root session while waiting for a silent sub-agent', async () => {
  const script = buildFakeCodexSilentSubAgentAfterRootCompletionScript(
    // A protocol barrier: stop only after the provider has consumed turn/completed.
    "    reply({ method: 'thread/tokenUsage/updated', params: { threadId: 'thread-root', tokenUsage: { last: { totalTokens: 583074 } } } })",
  )
  await withFakeProviderCommand('codex', script, async (workspacePath) => {
    let session = ''
    let done = 0
    const snapshots: string[][] = []
    const errors: string[] = []
    let ready!: () => void
    const barrier = new Promise<void>((resolve) => { ready = resolve })
    const child = await launchProviderRun(createRequest({ provider: 'codex', workspacePath }), {
      onSession: (id) => { session = id },
      onContextUsage: ({ used }) => { if (used === 583074) ready() },
      onDelta: () => undefined,
      onLog: () => undefined,
      onAssistantMessage: () => undefined,
      onActivity: (activity) => {
        if (activity.kind === 'agents') snapshots.push(activity.agents.map((agent) => agent.status))
      },
      onDone: () => { done++ },
      onError: (message) => { errors.push(message) },
    })
    assert.ok(child)
    const timeout = new Promise<never>((_, reject) => {
      setTimeout(() => reject(new Error('timeout waiting for codex')), 5000).unref()
    })
    try {
      await Promise.race([barrier, timeout])
      assert.equal(session, 'thread-root')
      assert.equal(done, 0)
      assert.deepEqual(snapshots.at(-1), ['running'])
      const closed = new Promise<void>((resolve) => child.once('close', () => resolve()))
      assert.equal(tryInterruptProviderTurn(child), true, 'completed root must remain resumable')
      await Promise.race([closed, timeout])
      assert.equal(done, 1)
      assert.deepEqual(errors, [])
      assert.deepEqual(snapshots.at(-1), [])
    } finally {
      if (!child.killed) child.kill()
    }
  })
})

for (const startReply of ['ack', 'notification', 'rejection'] as const) {
  test(`codex stop waits for the ID of a continuation already sent (${startReply})`, async () => {
    const usage = (used: number) => JSON.stringify({
      method: 'thread/tokenUsage/updated',
      params: { threadId: 'thread-root', tokenUsage: { last: { totalTokens: used } } },
    })
    const script = 'let continuationRequestId\n' + buildFakeCodexSilentSubAgentAfterRootCompletionScript(
      `reply(${usage(583074)})`,
      `if (started) {
        const { method, params, id } = request
        if (method === 'turn/start') {
          continuationRequestId = id
          reply(${usage(583075)})
          setTimeout(() => {
            if (${JSON.stringify(startReply)} === 'rejection') {
              reply({ id, error: { message: 'refused' } })
              return
            }
            if (${JSON.stringify(startReply)} === 'notification') {
              reply({ method: 'turn/started', params: { threadId: 'thread-root', turn: { id: 'next' } } })
            } else {
              reply({ id, result: { turn: { id: 'next' } } })
            }
          }, 500)
        } else if (method === 'turn/interrupt' && params.turnId === 'next') {
          if (${JSON.stringify(startReply)} === 'notification') {
            reply({ id: continuationRequestId, result: { turn: { id: 'next' } } })
          }
          reply({ id, result: {} })
          reply({ method: 'turn/completed', params: { threadId: 'thread-root', turn: { id: 'next', status: 'interrupted' } } })
          reply({ method: 'turn/completed', params: { threadId: 'thread-child', turn: { id: 'child', status: 'completed' } } })
        } else reply({ id, error: { message: 'unexpected request' } })
        return
      }`,
    )
    await withFakeProviderCommand('codex', script, async (workspacePath) => {
      let ready!: () => void
      let startReceived!: () => void
      let done!: () => void
      const idle = new Promise<void>((resolve) => { ready = resolve })
      const awaitingAck = new Promise<void>((resolve) => { startReceived = resolve })
      const completed = new Promise<void>((resolve) => { done = resolve })
      const errors: string[] = []
      const child = await launchProviderRun(createRequest({ provider: 'codex', workspacePath }), {
        onSession: () => undefined,
        onContextUsage: ({ used }) => {
          if (used === 583074) ready()
          if (used === 583075) startReceived()
        },
        onDelta: () => undefined,
        onLog: () => undefined,
        onAssistantMessage: () => undefined,
        onActivity: () => undefined,
        onDone: done,
        onError: (message) => { errors.push(message); done() },
      })
      assert.ok(child)
      const timeout = new Promise<never>((_, reject) => {
        setTimeout(() => reject(new Error('timeout waiting for codex')), 5000).unref()
      })
      try {
        await Promise.race([idle, timeout])
        const injected = tryInjectProviderTurnMessage(child, { prompt: 'continue', attachments: [] })
        await Promise.race([awaitingAck, timeout])
        assert.equal(tryInterruptProviderTurn(child), true)
        assert.equal(await Promise.race([injected, timeout]), startReply !== 'rejection')
        await Promise.race([completed, timeout])
        assert.deepEqual(errors, [])
      } finally {
        if (!child.killed) child.kill()
      }
    })
  })
}

// 2026-12-13 审查：provider 层用例断言的是 onDone，但生产 stop 路径会被 stopRequested 吞掉这个回调，
// 真正决定 sessionId 去留的是终态信封里的 interrupted 标志。这里从 ChatManager.stop() 进入钉住这条契约。
test('chat-manager stop keeps a completed codex root session resumable', async (t) => {
  const script = buildFakeCodexSilentSubAgentAfterRootCompletionScript(
    "    reply({ method: 'thread/tokenUsage/updated', params: { threadId: 'thread-root', tokenUsage: { last: { totalTokens: 583074 } } } })",
  )
  await withFakeProviderCommand('codex', script, async (workspacePath) => {
    const streamId = 'codex-stop-preserve'
    const manager = new ChatManager({
      workspaceSnapshotter: async () => null,
      workspaceDiffer: async () => ({ files: [] }),
      providerLauncher: launchProviderRun,
    })
    t.after(() => manager.closeAll())
    const envelopes: StreamEnvelope[] = []
    let ready!: () => void
    const barrier = new Promise<void>((resolve) => { ready = resolve })
    manager.createStream(createRequest({ provider: 'codex', workspacePath, streamId }))
    manager.subscribe(streamId, (payload) => {
      envelopes.push(payload)
      if (payload.event === 'context_usage' && (payload.data as { used?: number } | undefined)?.used === 583074) {
        ready()
      }
    })
    const timeout = new Promise<never>((_, reject) => {
      setTimeout(() => reject(new Error('timeout waiting for codex')), 10000).unref()
    })
    await Promise.race([barrier, timeout])
    const session = envelopes.find((item) => item.event === 'session')
    assert.equal((session?.data as { sessionId?: string } | undefined)?.sessionId, 'thread-root')
    const result = manager.stop(streamId)
    assert.equal(result.stopped, true)
    assert.equal(result.interrupted, true, 'completed root must stay resumable through stop()')
    const done = envelopes.find((item) => item.event === 'done')
    assert.deepEqual(done?.data, { stopped: true, interrupted: true })
  })
})

test('codex silence respects matching reasoning deltas without emitting synthetic text or recovery', { timeout: 15000 }, async () => {
  const script = buildFakeCodexSilentAfterTurnStartScript().replace('setInterval(() => {}, 1000)', `
    const ids = { threadId: 'thread-silent-stall', turnId: 'turn-1' }
    reply({ method: 'turn/started', params: { ...ids, turn: { id: ids.turnId } } })
    const beat = setInterval(() => reply({method: 'item/reasoning/summaryTextDelta',
      params: {...ids, itemId: 'reasoning', delta: 'step'}}), 65)
    setTimeout(() => {
      clearInterval(beat)
      reply({method: 'turn/completed', params: {...ids, turn: {id: ids.turnId, status: 'completed'}}})
    }, 1150)
  `)
  await withFakeProviderCommand('codex', script, async workspacePath => {
    process.env.CHILL_VIBE_LOCAL_PROVIDER_FIRST_BYTE_TIMEOUT_MS = '600'
    process.env.CHILL_VIBE_LOCAL_PROVIDER_STALL_TIMEOUT_MS = '600'
    const events: string[] = []
    await new Promise<void>((resolve, reject) => {
      void launchProviderRun(createRequest({ provider: 'codex', language: 'en', workspacePath }), {
        onSession() {}, onLog() {},
        onDelta: () => events.push('text'), onAssistantMessage: () => events.push('message'),
        onActivity: () => events.push('activity'), onStats: () => events.push('stats'),
        onCodexWait: event => events.push(event.stage),
        onDone: () => resolve(), onError: message => reject(new Error(message)),
      }).catch(reject)
    })
    assert.deepEqual(events, [])
  })
})

test('codex silence ignores other turns, blank deltas, keepalives and native retry noise', { timeout: 15000 }, async () => {
  const script = buildFakeCodexSilentAfterTurnStartScript().replace('setInterval(() => {}, 1000)', `
    const ids = { threadId: 'thread-silent-stall', turnId: 'turn-1' }
    reply({method:'turn/started', params:{...ids,turn:{id:ids.turnId}}})
    reply({method:'turn/started', params:{threadId:ids.threadId,turn:{id:'old'}}})
    setInterval(() => {
      for(const more of [{threadId:'other'}, {turnId:'old'}, {delta:' '}]) {
        reply({method:'item/reasoning/textDelta', params:{...ids, itemId:'abc',delta:'step',...more}})
      }
      reply({method:'item/agentMessage/delta',params:{...ids,itemId:'previous',turnId:'old',delta:'late'}})
      reply({method:'thread/status/changed',params:ids})
      reply({method:'error',params:{...ids,willRetry:true,error:{message:'Reconnecting... 1/5'}}})
    }, 60)
    setTimeout(() => reply({method:'turn/completed', params:{...ids, turn:{id:ids.turnId}}}), 1300)
  `)
  await withFakeProviderCommand('codex', script, async workspacePath => {
    process.env.CHILL_VIBE_LOCAL_PROVIDER_FIRST_BYTE_TIMEOUT_MS = '500'
    process.env.CHILL_VIBE_LOCAL_PROVIDER_STALL_TIMEOUT_MS = '500'
    const events: string[] = []
    await new Promise<void>((resolve, reject) => {
      void launchProviderRun(createRequest({ provider: 'codex', language: 'en', workspacePath }), {
        onSession() {}, onLog() {}, onActivity() {}, onAssistantMessage() {},
        onDelta: () => events.push('late text'), onCodexWait: event => events.push(event.stage),
        onDone: () => reject(new Error('noise kept the turn alive')),
        onError: (message, _, recovery) => { events.push(message, recovery?.recoveryMode ?? ''); resolve() },
      }).catch(reject)
    })
    assert.deepEqual(events, ['slow', 'retry', 'clear', 'Codex stalled without emitting stream output after native reconnect.', 'resume-session'])
  })
})

test('codex app-server keeps the stall watchdog armed after root completion with a silent sub-agent', async () => {
  const originalLocalAbsoluteHardCap = process.env.CHILL_VIBE_LOCAL_PROVIDER_ABSOLUTE_HARD_CAP_MS
  process.env.CHILL_VIBE_LOCAL_PROVIDER_ABSOLUTE_HARD_CAP_MS = '200'

  try {
    const outcome = await withFakeProviderCommand(
      'codex',
      buildFakeCodexSilentSubAgentAfterRootCompletionScript(),
      async (workspacePath) =>
        captureProviderRecoveryFailureWithin(
          createRequest({ provider: 'codex', language: 'en', workspacePath }),
          1000,
        ),
    )

    assert.deepEqual(outcome, {
      kind: 'error',
      message: 'Codex stalled after emitting stream output.',
      recovery: {
        recoverable: true,
        recoveryMode: 'resume-session',
      },
    })
  } finally {
    if (typeof originalLocalAbsoluteHardCap === 'string') {
      process.env.CHILL_VIBE_LOCAL_PROVIDER_ABSOLUTE_HARD_CAP_MS = originalLocalAbsoluteHardCap
    } else {
      delete process.env.CHILL_VIBE_LOCAL_PROVIDER_ABSOLUTE_HARD_CAP_MS
    }

    if (typeof originalLocalAbsoluteHardCap === 'string') {
      process.env.CHILL_VIBE_LOCAL_PROVIDER_ABSOLUTE_HARD_CAP_MS = originalLocalAbsoluteHardCap
    } else {
      delete process.env.CHILL_VIBE_LOCAL_PROVIDER_ABSOLUTE_HARD_CAP_MS
    }
  }
})

test('codex app-server bounds an open command that never emits a terminal event', async () => {
  const originalLocalAbsoluteHardCap = process.env.CHILL_VIBE_LOCAL_PROVIDER_ABSOLUTE_HARD_CAP_MS
  process.env.CHILL_VIBE_LOCAL_PROVIDER_ABSOLUTE_HARD_CAP_MS = '200'

  try {
    const outcome = await withFakeProviderCommand(
      'codex',
      buildFakeCodexSilentOpenCommandScript(),
      async (workspacePath) =>
        captureProviderRecoveryFailureWithin(
          createRequest({ provider: 'codex', language: 'en', workspacePath }),
          1000,
        ),
    )

    assert.deepEqual(outcome, {
      kind: 'error',
      message: 'Codex stalled after emitting stream output.',
      recovery: {
        recoverable: true,
        recoveryMode: 'resume-session',
      },
    })
  } finally {
    if (typeof originalLocalAbsoluteHardCap === 'string') {
      process.env.CHILL_VIBE_LOCAL_PROVIDER_ABSOLUTE_HARD_CAP_MS = originalLocalAbsoluteHardCap
    } else {
      delete process.env.CHILL_VIBE_LOCAL_PROVIDER_ABSOLUTE_HARD_CAP_MS
    }
  }
})

test('codex stall finalizes done when the native rollout already completed', async () => {
  const originalLocalAbsoluteHardCap = process.env.CHILL_VIBE_LOCAL_PROVIDER_ABSOLUTE_HARD_CAP_MS
  const originalCodexHome = process.env.CODEX_HOME
  process.env.CHILL_VIBE_LOCAL_PROVIDER_ABSOLUTE_HARD_CAP_MS = '200'

  try {
    const outcome = await withFakeProviderCommand(
      'codex',
      buildFakeCodexSilentOpenCommandScript(),
      async (workspacePath) => {
        const homeDir = path.dirname(workspacePath)
        const rolloutDir = path.join(homeDir, '.codex', 'sessions', '2026', '07', '28')
        await mkdir(rolloutDir, { recursive: true })
        await writeFile(
          path.join(rolloutDir, 'rollout-test-thread-root.jsonl'),
          `${JSON.stringify({
            type: 'event_msg',
            payload: { type: 'task_complete', turn_id: 'turn-root' },
          })}\n`,
          'utf8',
        )
        process.env.CODEX_HOME = path.join(homeDir, '.codex')

        return await Promise.race([
          captureProviderOutcome(createRequest({ provider: 'codex', language: 'en', workspacePath })),
          // 这个 race 只是"别把测试挂死"的护栏，不是被断言的时限。2026-08-02 实测本用例
          // 空载耗时约 2.5s，旧的 5s 阈值只有不到 2 倍余量，跑全量套件时（磁盘与 CPU 被
          // 其他用例占着）会窜到 5s 以上假红一次，看上去像原生完成判定回归。给到 6 倍余量。
          new Promise<{ kind: 'timeout' }>((resolve) => setTimeout(() => resolve({ kind: 'timeout' }), 15_000)),
        ])
      },
    )

    assert.deepEqual(outcome, { kind: 'done' })
  } finally {
    if (typeof originalLocalAbsoluteHardCap === 'string') {
      process.env.CHILL_VIBE_LOCAL_PROVIDER_ABSOLUTE_HARD_CAP_MS = originalLocalAbsoluteHardCap
    } else {
      delete process.env.CHILL_VIBE_LOCAL_PROVIDER_ABSOLUTE_HARD_CAP_MS
    }
    if (typeof originalCodexHome === 'string') {
      process.env.CODEX_HOME = originalCodexHome
    } else {
      delete process.env.CODEX_HOME
    }
  }
})

test('codex settles a still-running sub-agent panel before finalizing done from the native rollout', async () => {
  // 症状：2026-09-12 用户截图——Codex 卡已 idle 半小时，底部仍挂着 "/root/skills_logic 运行中"。
  // 根因之二：done 路径只结算 transport，最后一张 agents 快照里的 running 条目没人收尾，
  //   渲染端 selectDockedAgentStatus 取"最新快照"于是永远显示运行中（Claude 侧 finishTurn 有收尾，Codex 没有）。
  const originalLocalAbsoluteHardCap = process.env.CHILL_VIBE_LOCAL_PROVIDER_ABSOLUTE_HARD_CAP_MS
  const originalCodexHome = process.env.CODEX_HOME
  process.env.CHILL_VIBE_LOCAL_PROVIDER_ABSOLUTE_HARD_CAP_MS = '200'

  try {
    const events = await withFakeProviderCommand(
      'codex',
      buildFakeCodexSilentSubAgentAfterRootCompletionScript(),
      async (workspacePath) => {
        const homeDir = path.dirname(workspacePath)
        const rolloutDir = path.join(homeDir, '.codex', 'sessions', '2026', '09', '12')
        await mkdir(rolloutDir, { recursive: true })
        await writeFile(
          path.join(rolloutDir, 'rollout-test-thread-root.jsonl'),
          `${JSON.stringify({
            type: 'event_msg',
            payload: { type: 'task_complete', turn_id: 'turn-root' },
          })}\n`,
          'utf8',
        )
        process.env.CODEX_HOME = path.join(homeDir, '.codex')

        return await Promise.race([
          captureProviderEvents(createRequest({ provider: 'codex', language: 'en', workspacePath })),
          new Promise<'timeout'>((resolve) => setTimeout(() => resolve('timeout'), 15_000)),
        ])
      },
    )

    assert.notEqual(events, 'timeout', 'the run must finalize via the native rollout')
    if (events === 'timeout') return

    const agentSnapshots = events.flatMap((event) =>
      event.kind === 'activity' && event.activity.kind === 'agents' && event.activity.view === 'status'
        ? [event.activity]
        : [],
    )
    assert.ok(
      agentSnapshots.some((snapshot) => snapshot.agents.some((agent) => agent.status === 'running')),
      'the child must have been shown as running while the run was alive',
    )
    assert.deepEqual(
      agentSnapshots.at(-1)?.agents,
      [],
      'the final snapshot before done must leave no running sub-agent for the docked panel',
    )
    assert.equal(events.at(-1)?.kind, 'done')
    assert.ok(
      events.findIndex((event) => event.kind === 'done') >
        events.lastIndexOf(events.filter((event) => event.kind === 'activity').at(-1)!),
      'the settled snapshot must be pushed before done',
    )
  } finally {
    if (typeof originalLocalAbsoluteHardCap === 'string') {
      process.env.CHILL_VIBE_LOCAL_PROVIDER_ABSOLUTE_HARD_CAP_MS = originalLocalAbsoluteHardCap
    } else {
      delete process.env.CHILL_VIBE_LOCAL_PROVIDER_ABSOLUTE_HARD_CAP_MS
    }
    if (typeof originalCodexHome === 'string') {
      process.env.CODEX_HOME = originalCodexHome
    } else {
      delete process.env.CODEX_HOME
    }
  }
})

test('codex settles a still-running sub-agent panel when app-server closes before child completion', async () => {
  const events = await withFakeProviderCommand(
    'codex',
    buildFakeCodexSubAgentProcessCloseScript(),
    async (workspacePath) =>
      captureProviderEvents(createRequest({ provider: 'codex', language: 'en', workspacePath })),
  )

  const agentSnapshots = events.flatMap((event) =>
    event.kind === 'activity' && event.activity.kind === 'agents' && event.activity.view === 'status'
      ? [event.activity]
      : [],
  )
  assert.ok(
    agentSnapshots.some((snapshot) => snapshot.agents.some((agent) => agent.status === 'running')),
    'the child must be shown as running while the process is alive',
  )
  assert.deepEqual(
    agentSnapshots.at(-1)?.agents,
    [],
    'a transport close must publish a settled snapshot so the dock cannot keep a stale running child',
  )
  assert.equal(events.at(-1)?.kind, 'error')
})

test('codex app-server never replaces the root session with a child thread id', async () => {
  const sessions: string[] = []

  await withFakeProviderCommand(
    'codex',
    buildFakeCodexSubAgentStatusScript(),
    async (workspacePath) =>
      new Promise<void>((resolve, reject) => {
        void launchProviderRun(
          createRequest({ provider: 'codex', language: 'en', workspacePath }),
          {
            onSession: (sessionId) => sessions.push(sessionId),
            onDelta: () => undefined,
            onLog: () => undefined,
            onAssistantMessage: () => undefined,
            onActivity: () => undefined,
            onDone: () => resolve(),
            onError: (message) => reject(new Error(message)),
          },
        ).then((child) => {
          if (!child) reject(new Error('Expected fake provider command to launch.'))
        }).catch(reject)
      }),
  )

  assert.deepEqual(sessions, ['thread-root'])
})

test('codex app-server omits unsupported experimental history fields on thread/start', async () => {
  const capturePath = path.join(
    os.tmpdir(),
    `chill-vibe-codex-app-server-start-${Date.now()}-${Math.random().toString(36).slice(2)}.jsonl`,
  )

  try {
    const outcome = await withFakeProviderCommand(
      'codex',
      buildFakeCodexAppServerScript(capturePath),
      async (workspacePath) =>
        captureProviderOutcome(
          createRequest({
            provider: 'codex',
            language: 'en',
            workspacePath,
          }),
        ),
    )

    assert.deepEqual(outcome, { kind: 'done' })

    const requests = (await readFile(capturePath, 'utf8'))
      .trim()
      .split(/\r?\n/)
      .map((line) => JSON.parse(line) as { method?: string; params?: Record<string, unknown> })
    const threadStart = requests.find((request) => request.method === 'thread/start')

    assert.ok(threadStart)
    assert.equal(Object.hasOwn(threadStart.params ?? {}, 'persistExtendedHistory'), false)
    assert.equal(Object.hasOwn(threadStart.params ?? {}, 'experimentalRawEvents'), false)
  } finally {
    await rm(capturePath, { force: true }).catch(() => {})
  }
})

test('codex app-server defaults to danger-full-access sandbox for normal chats', async () => {
  const capturePath = path.join(
    os.tmpdir(),
    `chill-vibe-codex-app-server-sandbox-${Date.now()}-${Math.random().toString(36).slice(2)}.jsonl`,
  )

  try {
    const outcome = await withFakeProviderCommand(
      'codex',
      buildFakeCodexAppServerScript(capturePath),
      async (workspacePath) =>
        captureProviderOutcome(
          createRequest({
            provider: 'codex',
            language: 'en',
            workspacePath,
          }),
        ),
    )

    assert.deepEqual(outcome, { kind: 'done' })

    const requests = (await readFile(capturePath, 'utf8'))
      .trim()
      .split(/\r?\n/)
      .map((line) => JSON.parse(line) as { method?: string; params?: Record<string, unknown> })
    const threadStart = requests.find((request) => request.method === 'thread/start')
    const turnStart = requests.find((request) => request.method === 'turn/start')

    assert.ok(threadStart)
    assert.equal(threadStart.params?.sandbox, 'danger-full-access')
    assert.ok(turnStart)
    assert.deepEqual(turnStart.params?.sandboxPolicy, {
      type: 'dangerFullAccess',
    })
  } finally {
    await rm(capturePath, { force: true }).catch(() => {})
  }
})

test('codex app-server confines normal chats to workspace-write when outside writes are disabled', async () => {
  const capturePath = path.join(
    os.tmpdir(),
    `chill-vibe-codex-app-server-workspace-boundary-${Date.now()}-${Math.random().toString(36).slice(2)}.jsonl`,
  )

  try {
    const outcome = await withFakeProviderCommand(
      'codex',
      buildFakeCodexSafetyHandshakeScript(capturePath),
      async (workspacePath) =>
        captureProviderOutcome(
          createRequest({
            provider: 'codex',
            language: 'en',
            workspacePath,
            cardId: 'workspace-boundary-card',
            agentOutsideWorkspaceWriteEnabled: false,
            codexDestructiveCommandProtectionEnabled: false,
            codexIsolatedHomeEnabled: false,
          }),
        ),
    )

    assert.deepEqual(outcome, { kind: 'done' })

    const requests = (await readFile(capturePath, 'utf8'))
      .trim()
      .split(/\r?\n/)
      .map((line) => JSON.parse(line) as { method?: string; params?: Record<string, unknown> })
    const threadStart = requests.find((request) => request.method === 'thread/start')
    const turnStart = requests.find((request) => request.method === 'turn/start')

    assert.equal(threadStart?.params?.sandbox, 'workspace-write')
    assert.deepEqual(turnStart?.params?.sandboxPolicy, {
      type: 'workspaceWrite',
      networkAccess: false,
      writableRoots: [threadStart?.params?.cwd],
    })
  } finally {
    await rm(capturePath, { force: true }).catch(() => {})
  }
})

// 症状 — Codex 发来任何带 `id` 的反向请求（审批、elicitation、将来新增的调用），
//   旧实现 finishWithError 把整条流判死，回合当场失败；`approvalPolicy: 'on-request'`
//   因此从来不可用。
// 这里用假 app-server 在 turn/start 之后主动发一条入站 request，钉住两件事：
//   ①回合照常跑到 done；②我们按 JSON-RPC 规范回了 -32601 而不是装死。
const buildFakeCodexInboundRequestScript = (capturePath: string) =>
  [
    "const fs = require('node:fs')",
    "const readline = require('node:readline')",
    `const capturePath = ${JSON.stringify(capturePath)}`,
    'const appendMessage = (message) => fs.appendFileSync(capturePath, `${JSON.stringify(message)}\\n`, "utf8")',
    "const reply = (message) => process.stdout.write(`${JSON.stringify(message)}\\n`)",
    "const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity })",
    "rl.on('line', (line) => {",
    '  if (!line.trim()) return',
    '  const request = JSON.parse(line)',
    '  appendMessage(request)',
    "  if (request.method === 'initialize' && request.id) { reply({ id: request.id, result: {} }); return }",
    "  if (request.method === 'thread/start' && request.id) {",
    "    reply({ id: request.id, result: { thread: { id: 'thread-inbound', status: { type: 'active' } } } })",
    '    return',
    '  }',
    "  if (request.method === 'turn/start' && request.id) {",
    '    reply({ id: request.id, result: {} })',
    '    // 反向请求：对面主动发起、期待我们响应。',
    "    reply({ id: 'codex-inbound-1', method: 'execCommandApproval', params: { command: 'rm -rf /' } })",
    "    setTimeout(() => reply({ method: 'turn/completed', params: {} }), 50)",
    '  }',
    '})',
  ].join('\n')

test('codex app-server inbound requests are rejected without killing the turn', async () => {
  const capturePath = path.join(
    os.tmpdir(),
    `chill-vibe-codex-inbound-${Date.now()}-${Math.random().toString(36).slice(2)}.jsonl`,
  )

  try {
    const events = await withFakeProviderCommand(
      'codex',
      buildFakeCodexInboundRequestScript(capturePath),
      async (workspacePath) =>
        captureProviderLogs(
          createRequest({
            provider: 'codex',
            language: 'en',
            workspacePath,
          }),
        ),
    )

    // ① 回合活下来了。旧实现这里是 ['error']。
    assert.equal(
      events.some((event) => event.kind === 'done'),
      true,
      `expected the turn to survive an inbound request, got ${JSON.stringify(events.map((event) => event.kind))}`,
    )
    assert.equal(events.some((event) => event.kind === 'error'), false)

    // ② 方法名进了日志，这是下次真要实现它时唯一的线索来源。
    assert.equal(
      events.some((event) => event.kind === 'log' && /execCommandApproval/.test(event.message)),
      true,
    )

    // ③ 我们确实按规范回了响应，而不是让对面干等。
    const sent = (await readFile(capturePath, 'utf8'))
      .trim()
      .split(/\r?\n/)
      .map((line) => JSON.parse(line) as Record<string, unknown>)
    const rejection = sent.find((message) => message.id === 'codex-inbound-1' && 'error' in message)
    assert.ok(rejection, 'expected a JSON-RPC error response for the inbound request')
    assert.equal((rejection?.error as { code?: number })?.code, -32601)
  } finally {
    await rm(capturePath, { force: true }).catch(() => {})
  }
})

test('codex app-server applies managed sandbox requirements before starting the thread', async () => {
  const capturePath = path.join(
    os.tmpdir(),
    `chill-vibe-codex-managed-sandbox-${Date.now()}-${Math.random().toString(36).slice(2)}.jsonl`,
  )

  try {
    const events = await withFakeProviderCommand(
      'codex',
      buildFakeCodexManagedSandboxScript(capturePath),
      async (workspacePath) =>
        captureProviderLogs({
          cardId: 'managed-card',
          ...createRequest({
            provider: 'codex',
            language: 'en',
            workspacePath,
            agentOutsideWorkspaceWriteEnabled: true,
          }),
        }),
    )

    assert.deepEqual(events.map((event) => event.kind), ['done'])
    assert.equal(events.some((event) => event.kind === 'log' && /workspace-write/i.test(event.message)), false)

    const requests = (await readFile(capturePath, 'utf8'))
      .trim()
      .split(/\r?\n/)
      .map((line) => JSON.parse(line) as { method?: string; params?: Record<string, unknown> })
    const threadStarts = requests.filter((request) => request.method === 'thread/start')
    const turnStart = requests.find((request) => request.method === 'turn/start')

    assert.deepEqual(threadStarts.map((request) => request.params?.sandbox), ['workspace-write'])
    assert.equal(requests.find(r => r.method === 'delegateAccess')?.params?.status, 403)
    assert.doesNotMatch(String(threadStarts[0]?.params?.developerInstructions), /chill_vibe_agents/)
    assert.equal(threadStarts[0]?.params?.approvalPolicy, 'never')
    assert.deepEqual(turnStart?.params?.sandboxPolicy, {
      type: 'workspaceWrite',
      networkAccess: false,
      writableRoots: [threadStarts[0]?.params?.cwd],
    })
    assert.equal(requests.some((request) => request.method === 'config/batchWrite'), false)
  } finally {
    await rm(capturePath, { force: true }).catch(() => {})
  }
})

test('codex app-server installs and precisely trusts the Chill Vibe safety hook before starting a protected thread', async () => {
  const capturePath = path.join(
    os.tmpdir(),
    `chill-vibe-codex-safety-hook-${Date.now()}-${Math.random().toString(36).slice(2)}.jsonl`,
  )
  let expectedWorkspacePath = ''

  try {
    const outcome = await withFakeProviderCommand(
      'codex',
      buildFakeCodexSafetyHandshakeScript(capturePath),
      async (workspacePath) => {
        expectedWorkspacePath = workspacePath
        return captureProviderOutcome(
          createRequest({
            provider: 'codex',
            language: 'en',
            workspacePath,
            cardId: 'safety-card',
            codexDestructiveCommandProtectionEnabled: true,
            codexIsolatedHomeEnabled: true,
          }),
        )
      },
    )

    assert.deepEqual(outcome, { kind: 'done' })

    const messages = (await readFile(capturePath, 'utf8'))
      .trim()
      .split(/\r?\n/)
      .map((line) => JSON.parse(line) as {
        kind?: string
        argv?: string[]
        env?: Record<string, string | undefined>
        method?: string
        params?: Record<string, unknown>
      })
    const startup = messages.find((message) => message.kind === 'startup')
    const methods = messages.flatMap((message) => message.method ? [message.method] : [])

    assert.ok(startup)
    assert.match(startup.argv?.join(' ') ?? '', /hooks\.PreToolUse/)
    assert.doesNotMatch(startup.argv?.join(' ') ?? '', /dangerously-bypass-hook-trust/)
    assert.ok(startup.env?.hookCommand)
    assert.equal(path.resolve(startup.env?.protectedWorkspace ?? ''), path.resolve(expectedWorkspacePath))
    assert.ok(startup.env?.guardExecutable)
    assert.match(startup.env?.guardScript ?? '', /codex-destructive-command-guard\.js$/)
    assert.notEqual(path.resolve(startup.env?.USERPROFILE ?? ''), path.resolve(os.homedir()))
    if (process.platform === 'win32') {
      assert.equal(startup.env?.HOME, process.env.HOME ?? os.homedir())
    } else {
      assert.notEqual(path.resolve(startup.env?.HOME ?? ''), path.resolve(os.homedir()))
    }
    assert.equal(
      path.resolve(startup.env?.CODEX_HOME ?? ''),
      path.resolve(process.env.CODEX_HOME ?? path.join(os.homedir(), '.codex')),
    )
    assert.deepEqual(methods, [
      'initialize',
      'initialized',
      'configRequirements/read',
      'config/read',
      'hooks/list',
      'config/batchWrite',
      'hooks/list',
      'thread/start',
      'turn/start',
    ])

    const trustWrite = messages.find((message) => message.method === 'config/batchWrite')
    assert.deepEqual(trustWrite?.params, {
      edits: [
        {
          keyPath: 'hooks.state',
          value: {
            '<session-flags>/config.toml:pre_tool_use:0:0': {
              trusted_hash: 'sha256:chill-vibe-safety',
            },
          },
          mergeStrategy: 'upsert',
        },
      ],
      filePath: null,
      expectedVersion: null,
      reloadUserConfig: true,
    })
  } finally {
    await rm(capturePath, { force: true }).catch(() => {})
  }
})

test('codex app-server treats a non-persisting safety hook trust write as a fatal env setup error', async () => {
  const capturePath = path.join(
    os.tmpdir(),
    `chill-vibe-codex-safety-trust-failure-${Date.now()}-${Math.random().toString(36).slice(2)}.jsonl`,
  )

  try {
    const outcome = await withFakeProviderCommand(
      'codex',
      buildFakeCodexSafetyHandshakeScript(capturePath, false),
      async (workspacePath) =>
        new Promise<{
          message: string
          hint?: string
          recovery?: { recoverable?: boolean; recoveryMode?: string }
        }>((resolve, reject) => {
          void launchProviderRun(
            createRequest({
              provider: 'codex',
              language: 'en',
              workspacePath,
              cardId: 'safety-failure-card',
              codexDestructiveCommandProtectionEnabled: true,
              codexIsolatedHomeEnabled: true,
            }),
            {
              onSession: () => undefined,
              onDelta: () => undefined,
              onLog: () => undefined,
              onAssistantMessage: () => undefined,
              onActivity: () => undefined,
              onDone: () => reject(new Error('Safety initialization failure must not complete or continue.')),
              onError: (message, hint, recovery) => resolve({ message, hint, recovery }),
            },
          ).then((child) => {
            if (!child) {
              reject(new Error('Expected fake provider command to launch before trust verification.'))
            }
          }).catch(reject)
        }),
    )

    assert.match(outcome.message, /trust verification did not persist/i)
    assert.equal(outcome.hint, 'env-setup')
    assert.notEqual(outcome.recovery?.recoverable, true)

    const methods = (await readFile(capturePath, 'utf8'))
      .trim()
      .split(/\r?\n/)
      .map((line) => JSON.parse(line) as { method?: string })
      .flatMap((message) => message.method ? [message.method] : [])
    assert.deepEqual(methods, [
      'initialize',
      'initialized',
      'configRequirements/read',
      'config/read',
      'hooks/list',
      'config/batchWrite',
      'hooks/list',
    ])
  } finally {
    await rm(capturePath, { force: true }).catch(() => {})
  }
})

test('codex app-server leaves hook args and home environment unchanged when both safety switches are off', async () => {
  const capturePath = path.join(
    os.tmpdir(),
    `chill-vibe-codex-safety-disabled-${Date.now()}-${Math.random().toString(36).slice(2)}.jsonl`,
  )

  try {
    const outcome = await withFakeProviderCommand(
      'codex',
      buildFakeCodexSafetyHandshakeScript(capturePath),
      async (workspacePath) =>
        captureProviderOutcome(
          createRequest({
            provider: 'codex',
            language: 'en',
            workspacePath,
            agentOutsideWorkspaceWriteEnabled: true,
            codexDestructiveCommandProtectionEnabled: false,
            codexIsolatedHomeEnabled: false,
          }),
        ),
    )

    assert.deepEqual(outcome, { kind: 'done' })

    const messages = (await readFile(capturePath, 'utf8'))
      .trim()
      .split(/\r?\n/)
      .map((line) => JSON.parse(line) as {
        kind?: string
        argv?: string[]
        env?: Record<string, string | undefined>
        method?: string
      })
    const startup = messages.find((message) => message.kind === 'startup')
    const methods = messages.flatMap((message) => message.method ? [message.method] : [])

    assert.ok(startup)
    assert.doesNotMatch(startup.argv?.join(' ') ?? '', /hooks\.PreToolUse/)
    assert.equal(startup.env?.hookCommand, undefined)
    assert.equal(startup.env?.HOME, process.env.HOME)
    assert.equal(startup.env?.USERPROFILE, process.env.USERPROFILE)
    assert.equal(startup.env?.CODEX_HOME, process.env.CODEX_HOME)
    assert.deepEqual(methods, [
      'initialize',
      'initialized',
      'configRequirements/read',
      'config/read',
      'thread/start',
      'turn/start',
    ])
  } finally {
    await rm(capturePath, { force: true }).catch(() => {})
  }
})

test('codex app-server honors a read-only sandbox override', async () => {
  const capturePath = path.join(
    os.tmpdir(),
    `chill-vibe-codex-app-server-readonly-${Date.now()}-${Math.random().toString(36).slice(2)}.jsonl`,
  )

  try {
    const outcome = await withFakeProviderCommand(
      'codex',
      buildFakeCodexAppServerScript(capturePath),
      async (workspacePath) =>
        captureProviderOutcome(
          createRequest({
            provider: 'codex',
            language: 'en',
            workspacePath,
            sandboxMode: 'read-only',
          }),
        ),
    )

    assert.deepEqual(outcome, { kind: 'done' })

    const requests = (await readFile(capturePath, 'utf8'))
      .trim()
      .split(/\r?\n/)
      .map((line) => JSON.parse(line) as { method?: string; params?: Record<string, unknown> })
    const threadStart = requests.find((request) => request.method === 'thread/start')
    const turnStart = requests.find((request) => request.method === 'turn/start')

    assert.ok(threadStart)
    assert.equal(threadStart.params?.sandbox, 'read-only')
    assert.ok(turnStart)
    assert.deepEqual(turnStart.params?.sandboxPolicy, {
      type: 'readOnly',
      networkAccess: false,
    })
  } finally {
    await rm(capturePath, { force: true }).catch(() => {})
  }
})

test('codex app-server forwards on-request approvals and workspace-write network access', async () => {
  const capturePath = path.join(
    os.tmpdir(),
    `chill-vibe-codex-app-server-approval-network-${Date.now()}-${Math.random().toString(36).slice(2)}.jsonl`,
  )

  try {
    let capturedWorkspacePath = ''
    const outcome = await withFakeProviderCommand(
      'codex',
      buildFakeCodexAppServerScript(capturePath),
      async (workspacePath) => {
        capturedWorkspacePath = workspacePath
        return captureProviderOutcome(
          createRequest({
            provider: 'codex',
            language: 'en',
            workspacePath,
            sandboxMode: 'workspace-write',
            approvalPolicy: 'on-request',
            networkAccessEnabled: true,
          }),
        )
      },
    )

    assert.deepEqual(outcome, { kind: 'done' })

    const requests = (await readFile(capturePath, 'utf8'))
      .trim()
      .split(/\r?\n/)
      .map((line) => JSON.parse(line) as { method?: string; params?: Record<string, unknown> })
    const threadStart = requests.find((request) => request.method === 'thread/start')
    const turnStart = requests.find((request) => request.method === 'turn/start')

    assert.ok(threadStart)
    assert.equal(threadStart.params?.approvalPolicy, 'on-request')
    assert.equal(threadStart.params?.sandbox, 'workspace-write')
    assert.ok(turnStart)
    assert.equal(turnStart.params?.approvalPolicy, 'on-request')
    assert.deepEqual(turnStart.params?.sandboxPolicy, {
      type: 'workspaceWrite',
      networkAccess: true,
      writableRoots: [capturedWorkspacePath],
    })
  } finally {
    await rm(capturePath, { force: true }).catch(() => {})
  }
})

test('codex app-server retries without optional agent params when an older CLI rejects them', async () => {
  const capturePath = path.join(
    os.tmpdir(),
    `chill-vibe-codex-turn-agent-params-legacy-${Date.now()}-${Math.random().toString(36).slice(2)}.jsonl`,
  )

  try {
    const events = await withFakeProviderCommand(
      'codex',
      buildFakeCodexLegacyAgentParamsScript(capturePath),
      async (workspacePath) =>
        captureProviderLogs(
          createRequest({
            provider: 'codex',
            language: 'en',
            workspacePath,
            personality: 'friendly',
            serviceTier: 'priority',
          } as Partial<ChatRequest>),
        ),
    )

    assert.deepEqual(events, [
      {
        kind: 'log',
        message:
          'Detected an older local Codex CLI that does not support Agent personality or Fast mode. Chill Vibe retried automatically without those optional fields for this run.',
      },
      { kind: 'done' },
    ])

    const requests = (await readFile(capturePath, 'utf8'))
      .trim()
      .split(/\r?\n/)
      .map((line) => JSON.parse(line) as { method?: string; params?: Record<string, unknown> })
      .filter((request) => request.method === 'turn/start')

    assert.equal(requests.length, 2)
    assert.equal(requests[0]?.params?.personality, 'friendly')
    assert.equal(requests[0]?.params?.serviceTier, 'priority')
    assert.ok(Object.hasOwn(requests[1]?.params ?? {}, 'effort'))
    assert.equal(Object.hasOwn(requests[1]?.params ?? {}, 'personality'), false)
    assert.equal(Object.hasOwn(requests[1]?.params ?? {}, 'serviceTier'), false)
  } finally {
    await rm(capturePath, { force: true }).catch(() => {})
  }
})

for (const noneRejectingModel of ['gpt-6-astra', 'gpt-6.1-sol']) {
  test(`codex ${noneRejectingModel} app-server omits personality and preserves model, effort, Fast on fresh and resumed turns`, async () => {
    for (const sessionId of [undefined, 'thread-1']) {
      for (const thinkingEnabled of [false, true]) {
        const capturePath = path.join(os.tmpdir(), `chill-vibe-none-rejecting-${Date.now()}-${Math.random().toString(36).slice(2)}.jsonl`)
        try {
          const outcome = await withFakeProviderCommand('codex', buildFakeCodexAppServerScript(capturePath),
            async (workspacePath) => captureProviderOutcome(createRequest({
              workspacePath, sessionId, model: noneRejectingModel, reasoningEffort: 'ultra', thinkingEnabled,
              personality: 'friendly', serviceTier: 'priority',
            })))
          assert.deepEqual(outcome, { kind: 'done' })
          const requests = (await readFile(capturePath, 'utf8')).trim().split(/\r?\n/)
            .map((line) => JSON.parse(line) as { method?: string; params?: Record<string, unknown> })
          const thread = requests.find((request) => request.method === (sessionId ? 'thread/resume' : 'thread/start'))
          const turn = requests.find((request) => request.method === 'turn/start')
          assert.equal(thread?.params?.model, noneRejectingModel)
          assert.equal(turn?.params?.model, noneRejectingModel)
          assert.equal(turn?.params?.effort, thinkingEnabled ? 'ultra' : 'low')
          assert.equal(turn?.params?.serviceTier, 'priority')
          assert.equal(Object.hasOwn(turn?.params ?? {}, 'personality'), false)
        } finally {
          await rm(capturePath, { force: true })
        }
      }
    }
  })
}

// 对照组：只有目录里明确不收 none / personality 的型号才被特殊处理，GPT-6 Sol 逐字不变。
test('codex GPT-6 Sol app-server still sends none and personality when thinking is off', async () => {
  const capturePath = path.join(os.tmpdir(), `chill-vibe-sol-control-${Date.now()}-${Math.random().toString(36).slice(2)}.jsonl`)
  try {
    const outcome = await withFakeProviderCommand('codex', buildFakeCodexAppServerScript(capturePath),
      async (workspacePath) => captureProviderOutcome(createRequest({
        workspacePath, model: 'gpt-6-sol', reasoningEffort: 'max', thinkingEnabled: false,
        personality: 'friendly', serviceTier: 'priority',
      })))
    assert.deepEqual(outcome, { kind: 'done' })
    const turn = (await readFile(capturePath, 'utf8')).trim().split(/\r?\n/)
      .map((line) => JSON.parse(line) as { method?: string; params?: Record<string, unknown> })
      .find((request) => request.method === 'turn/start')
    assert.equal(turn?.params?.effort, 'none')
    assert.equal(turn?.params?.personality, 'friendly')
  } finally {
    await rm(capturePath, { force: true })
  }
})

test('codex app-server forwards personality and Fast service tier on turn/start', async () => {
  const capturePath = path.join(
    os.tmpdir(),
    `chill-vibe-codex-app-server-agent-params-${Date.now()}-${Math.random().toString(36).slice(2)}.jsonl`,
  )

  try {
    const outcome = await withFakeProviderCommand(
      'codex',
      buildFakeCodexAppServerScript(capturePath),
      async (workspacePath) =>
        captureProviderOutcome(
          createRequest({
            provider: 'codex',
            language: 'en',
            workspacePath,
            personality: 'pragmatic',
            serviceTier: 'priority',
          } as Partial<ChatRequest>),
        ),
    )

    assert.deepEqual(outcome, { kind: 'done' })

    const requests = (await readFile(capturePath, 'utf8'))
      .trim()
      .split(/\r?\n/)
      .map((line) => JSON.parse(line) as { method?: string; params?: Record<string, unknown> })
    const turnStart = requests.find((request) => request.method === 'turn/start')

    assert.ok(turnStart)
    assert.equal(turnStart.params?.personality, 'pragmatic')
    assert.equal(turnStart.params?.serviceTier, 'priority')
  } finally {
    await rm(capturePath, { force: true }).catch(() => {})
  }
})

test('codex app-server omits unsupported experimental history fields on thread/resume', async () => {
  const capturePath = path.join(
    os.tmpdir(),
    `chill-vibe-codex-app-server-resume-${Date.now()}-${Math.random().toString(36).slice(2)}.jsonl`,
  )

  try {
    const outcome = await withFakeProviderCommand(
      'codex',
      buildFakeCodexAppServerScript(capturePath),
      async (workspacePath) =>
        captureProviderOutcome(
          createRequest({
            provider: 'codex',
            language: 'en',
            workspacePath,
            sessionId: 'thread-1',
          }),
        ),
    )

    assert.deepEqual(outcome, { kind: 'done' })

    const requests = (await readFile(capturePath, 'utf8'))
      .trim()
      .split(/\r?\n/)
      .map((line) => JSON.parse(line) as { method?: string; params?: Record<string, unknown> })
    const threadResume = requests.find((request) => request.method === 'thread/resume')

    assert.ok(threadResume)
    assert.equal(Object.hasOwn(threadResume.params ?? {}, 'persistExtendedHistory'), false)
  } finally {
    await rm(capturePath, { force: true }).catch(() => {})
  }
})

test('codex app-server continues an idle resumed thread with a neutral continue nudge', async () => {
  const capturePath = path.join(
    os.tmpdir(),
    `chill-vibe-codex-app-server-resume-idle-${Date.now()}-${Math.random().toString(36).slice(2)}.jsonl`,
  )

  try {
    const outcome = await withFakeProviderCommand(
      'codex',
      buildFakeCodexIdleResumeScript(capturePath),
      async (workspacePath) =>
        captureProviderOutcome(
          createRequest({
            provider: 'codex',
            language: 'en',
            workspacePath,
            sessionId: 'thread-1',
            prompt: '',
            attachments: [],
          }),
        ),
    )

    assert.deepEqual(outcome, { kind: 'done' })

    const requests = (await readFile(capturePath, 'utf8'))
      .trim()
      .split(/\r?\n/)
      .map((line) => JSON.parse(line) as { method?: string; params?: Record<string, unknown> })
    const turnStart = requests.find((request) => request.method === 'turn/start')

    assert.ok(turnStart, 'expected idle session resume to start a follow-up turn')
    assert.deepEqual(turnStart.params?.input, [
      {
        type: 'text',
        text: 'Please continue.',
        text_elements: [],
      },
    ])
  } finally {
    await rm(capturePath, { force: true }).catch(() => {})
  }
})

test('codex app-server continues an active resumed thread with a neutral continue nudge', async () => {
  const capturePath = path.join(
    os.tmpdir(),
    `chill-vibe-codex-app-server-resume-active-${Date.now()}-${Math.random().toString(36).slice(2)}.jsonl`,
  )

  try {
    const outcome = await withFakeProviderCommand(
      'codex',
      buildFakeCodexActiveResumeScript(capturePath),
      async (workspacePath) =>
        captureProviderOutcome(
          createRequest({
            provider: 'codex',
            language: 'en',
            workspacePath,
            sessionId: 'thread-1',
            prompt: '',
            attachments: [],
          }),
        ),
    )

    assert.deepEqual(outcome, { kind: 'done' })

    const requests = (await readFile(capturePath, 'utf8'))
      .trim()
      .split(/\r?\n/)
      .map((line) => JSON.parse(line) as { method?: string; params?: Record<string, unknown> })
    const turnStart = requests.find((request) => request.method === 'turn/start')

    assert.ok(turnStart, 'expected active session resume to start a follow-up turn')
    assert.deepEqual(turnStart.params?.input, [
      {
        type: 'text',
        text: 'Please continue.',
        text_elements: [],
      },
    ])
  } finally {
    await rm(capturePath, { force: true }).catch(() => {})
  }
})

test('codex app-server survives upstream reconnects and reports the real reason once', async () => {
  let recordedDisconnects = 0
  const stats: Array<Parameters<NonNullable<Parameters<typeof launchProviderRun>[1]['onStats']>>[0]> = []
  const capturePath = path.join(
    os.tmpdir(),
    `chill-vibe-codex-app-server-upstream-retry-${Date.now()}-${Math.random().toString(36).slice(2)}.jsonl`,
  )

  try {
    const events = await withFakeProviderCommand(
      'codex',
      buildFakeCodexRetryingUpstreamErrorScript(capturePath),
      async (workspacePath) => {
        const { proxyStats } = await import('../server/proxy-stats-store.ts')
        const previousDisconnects = proxyStats.getStats().currentSession.disconnects
        const result = await captureProviderLogs(
          createRequest({
            provider: 'codex',
            language: 'en',
            workspacePath,
            model: 'gpt-9.9-nonexistent',
            prompt: 'Say ok.',
          }),
          { onStats: (event) => stats.push(event) },
        )
        recordedDisconnects = proxyStats.getStats().currentSession.disconnects - previousDisconnects
        return result
      },
    )

    // 旧实现在第一条「Reconnecting... 1/5」上就 finishWithError，用户看到的错误正文
    // 就是那句重连计数，且回合被判死。中间错误只更新重连状态，不刷屏。
    const errors = events.filter((event) => event.kind === 'error')
    assert.equal(errors.length, 1, 'a retrying turn must fail exactly once, at the terminal error')
    assert.ok(
      !errors[0].message.includes('Reconnecting'),
      'the reconnect counter must never be the reported failure',
    )
    assert.ok(
      errors[0].message.includes('gpt-9.9-nonexistent'),
      'the unusable model name must reach the user',
    )
    assert.match(errors[0].message, /settings/i, 'the failure must say where to fix it')

    const logs = events.filter((event) => event.kind === 'log')
    assert.equal(logs.length, 0, 'native retries must not append raw error logs')
    assert.deepEqual(stats, [{
      event: 'disconnect',
      endpoint: '/cli/local-stream',
      errorType: 'native-reconnect-placeholder',
      alreadyRecorded: true,
    }])
    assert.equal(recordedDisconnects, 1)
  } finally {
    await rm(capturePath, { force: true }).catch(() => {})
  }
})

test('codex native retries resume output without duplicate logs or disconnect stats', async () => {
  const capturePath = path.join(os.tmpdir(), `chill-vibe-codex-native-retry-success-${Date.now()}.jsonl`)
  const stats: Array<Parameters<NonNullable<Parameters<typeof launchProviderRun>[1]['onStats']>>[0]> = []
  const deltas: string[] = []
  try {
    const events = await withFakeProviderCommand(
      'codex',
      buildFakeCodexRetryingUpstreamErrorScript(capturePath, { recover: true }),
      async (workspacePath) => captureProviderLogs(createRequest({ workspacePath }), {
        onStats: (event) => stats.push(event),
        onDelta: (delta) => deltas.push(delta),
      }),
    )
    assert.deepEqual(events, [{ kind: 'done' }])
    assert.deepEqual(deltas, ['Recovered answer.'])
    assert.equal(stats.length, 1, 'retry notifications and placeholders describe the same disconnect')
    assert.equal(stats[0].event, 'disconnect')
    assert.equal(stats[0].alreadyRecorded, true)
  } finally {
    await rm(capturePath, { force: true }).catch(() => {})
  }
})

test('codex second native disconnect after output emits fresh feedback without recounting the run', async () => {
  const capturePath = path.join(os.tmpdir(), `chill-vibe-codex-second-disconnect-${Date.now()}.jsonl`)
  const signals: string[] = []
  try {
    const outcome = await withFakeProviderCommand(
      'codex',
      buildFakeCodexRetryingUpstreamErrorScript(capturePath, { recover: true, repeatDisconnect: true }),
      async (workspacePath) => {
        const { proxyStats } = await import('../server/proxy-stats-store.ts')
        const before = proxyStats.getStats().currentSession.disconnects
        const events = await captureProviderLogs(createRequest({ workspacePath }), {
          onStats: (event) => signals.push(event.event),
          onDelta: (delta) => signals.push(delta),
        })
        return { events, disconnects: proxyStats.getStats().currentSession.disconnects - before }
      },
    )
    assert.deepEqual(signals, ['disconnect', 'Recovered answer.', 'disconnect', 'Recovered again.'])
    assert.deepEqual(outcome.events, [{ kind: 'done' }])
    assert.equal(outcome.disconnects, 1)
  } finally {
    await rm(capturePath, { force: true }).catch(() => {})
  }
})

test('codex native retry exhaustion preserves real error details and finite-budget recovery', async () => {
  const capturePath = path.join(os.tmpdir(), `chill-vibe-codex-native-retry-failure-${Date.now()}.jsonl`)
  const detail = 'stream disconnected before completion: Our servers are currently overloaded. Please try again later.'
  let recovery: Parameters<Parameters<typeof launchProviderRun>[1]['onError']>[2]
  try {
    const events = await withFakeProviderCommand(
      'codex',
      buildFakeCodexRetryingUpstreamErrorScript(capturePath, { detail }),
      async (workspacePath) => captureProviderLogs(createRequest({ workspacePath }), {
        onError: (_message, _hint, event) => { recovery = event },
      }),
    )
    assert.deepEqual(events, [{ kind: 'error', message: detail }])
    assert.equal(recovery?.recoverable, true)
    assert.equal(recovery?.recoveryMode, 'resume-session')
    assert.notEqual(recovery?.transientOnly, true, 'raw retry errors must still consume the finite retry budget')
  } finally {
    await rm(capturePath, { force: true }).catch(() => {})
  }
})

test('codex returns the failed resume to the card before minting an empty replacement thread', async () => {
  const capturePath = path.join(os.tmpdir(), `cv-card-resume-${crypto.randomUUID()}.jsonl`)
  try {
    for (const [prompt, reason] of [
      ['', 'failed to read session metadata: rollout at saved.jsonl is empty'],
      ['还有这里', 'no rollout found for thread id stale-session'],
      ['/compact', 'no session path found for thread id stale-session'],
    ] as const) {
      const result = await withFakeProviderCommand(
        'codex', buildFakeCodexEmptyRolloutResumeScript(capturePath, reason),
        workspacePath => captureProviderRecoveryFailure({
          ...createRequest({ workspacePath, sessionId: 'stale-session', prompt }), cardId: 'card-1',
        }),
      )
      assert.deepEqual(result.recovery, { recoverable: prompt !== '/compact', recoveryMode: 'replay-history' })
      assert.doesNotMatch(result.message, /已自动开启|终止完成事件/)
    }
    const methods = (await readFile(capturePath, 'utf8')).trim().split(/\r?\n/).map(line => JSON.parse(line).method)
    assert.equal(methods.filter(method => method === 'thread/resume').length, 3)
    assert.ok(!methods.includes('thread/start') && !methods.includes('turn/start'))
  } finally {
    await rm(capturePath, { force: true })
  }
})

test('codex forks only a missing IDE routing provider and sends the pending prompt once', async () => {
  for (const provider of ['chill_vibe_switch', 'chill_vibe_switch_backup', 'external']) {
    const capturePath = path.join(os.tmpdir(), `cv-route-${crypto.randomUUID()}.jsonl`)
    const detail = `This chat uses model provider “${provider}”, which is no longer configured. Restore this provider’s configuration to continue.`
    const sessions: string[] = []
    try {
      const events = await withFakeProviderCommand(
        'codex', buildFakeCodexEmptyRolloutResumeScript(capturePath, detail),
        workspacePath => captureProviderLogs(createRequest({
          workspacePath, sessionId: 'original', cardId: 'history', prompt: 'keep this turn',
        }), { onSession: id => { sessions.push(id) } }),
      )
      const frames = (await readFile(capturePath, 'utf8')).trim().split(/\r?\n/).map(line => JSON.parse(line))
        .filter(f => /^(thread|turn)\//.test(f.method))
      if (provider !== 'chill_vibe_switch') {
        assert.deepEqual(events, [{ kind: 'error', message: detail }])
        assert.deepEqual(frames.map(f => f.method), ['thread/read', 'thread/resume'])
        assert.deepEqual(sessions, [])
        continue
      }
      assert.deepEqual(events, [{ kind: 'done' }])
      assert.deepEqual(sessions, ['thread-fork'])
      assert.deepEqual(frames.map(f => f.method), ['thread/read', 'thread/resume', 'thread/fork', 'thread/inject_items', 'turn/start'])
      const [, resume, fork, update, turn] = frames
      assert.deepEqual(fork.params, resume.params)
      assert.equal(fork.params.threadId, 'original')
      assert.equal(fork.params.baseInstructions, undefined)
      assert.equal(update.params.threadId, 'thread-fork')
      assert.equal(update.params.items[0].role, 'developer')
      assert.equal(turn.params.threadId, 'thread-fork')
      assert.equal(turn.params.input[0].text, 'keep this turn')
    } finally {
      await rm(capturePath, { force: true })
    }
  }
})

test('codex keeps the original thread bound if a fork announces a thread but fails', async () => {
  const capturePath = path.join(os.tmpdir(), `cv-route-failed-${crypto.randomUUID()}.jsonl`)
  const detail = 'This chat uses model provider “chill_vibe_switch”, which is no longer configured.'
  const script = buildFakeCodexEmptyRolloutResumeScript(capturePath, detail).replace(
    "reply({ id: request.id, result: { thread: { id: 'thread-fork' } } })",
    "reply({ method: 'thread/started', params: { thread: { id: 'thread-fork' } } }); reply({ id: request.id, error: { message: 'fork failed' } })",
  )
  const sessions: string[] = []
  try {
    const events = await withFakeProviderCommand(
      'codex', script,
      workspacePath => captureProviderLogs(createRequest({
        workspacePath, sessionId: 'original', prompt: 'keep this turn',
      }), { onSession: id => { sessions.push(id) } }),
    )
    assert.deepEqual(events, [{ kind: 'error', message: 'fork failed' }])
    assert.deepEqual(sessions, [])
    assert.doesNotMatch(await readFile(capturePath, 'utf8'), /turn\/start/)
  } finally {
    await rm(capturePath, { force: true })
  }
})

test('codex compacts only the validated routing fork and does not send a prompt', async () => {
  const capturePath = path.join(os.tmpdir(), `cv-route-compact-${crypto.randomUUID()}.jsonl`)
  const detail = 'This chat uses model provider “chill_vibe_switch”, which is no longer configured.'
  const sessions: string[] = []
  try {
    const events = await withFakeProviderCommand(
      'codex', buildFakeCodexEmptyRolloutResumeScript(capturePath, detail),
      workspacePath => captureProviderLogs(createRequest({
        workspacePath, sessionId: 'original', prompt: '/compact',
      }), { onSession: id => { sessions.push(id) } }),
    )
    const frames = (await readFile(capturePath, 'utf8')).trim().split(/\r?\n/).map(line => JSON.parse(line))
      .filter(f => /^(thread|turn)\//.test(f.method))
    assert.deepEqual(events, [{ kind: 'done' }])
    assert.deepEqual(sessions, ['thread-fork'])
    assert.deepEqual(frames.map(f => f.method), ['thread/read', 'thread/resume', 'thread/fork', 'thread/compact/start'])
    assert.equal(frames[3].params.threadId, 'thread-fork')
  } finally {
    await rm(capturePath, { force: true })
  }
})

test('codex waits for an active writer on resume before submitting the original prompt exactly once', async () => {
  const capturePath = path.join(os.tmpdir(), `cv-writer-${crypto.randomUUID()}.jsonl`)
  try {
    const events = await withFakeProviderCommand(
      'codex', buildFakeCodexEmptyRolloutResumeScript(capturePath, 'thread existing already has an active writer', 2),
      workspacePath => captureProviderLogs(createRequest({ workspacePath, sessionId: 'existing', prompt: 'keep this turn' })),
    )
    assert.deepEqual(events, [{ kind: 'done' }])
    const frames = (await readFile(capturePath, 'utf8')).trim().split(/\r?\n/).map(line => JSON.parse(line))
    assert.deepEqual(frames.filter(f => f.method === 'thread/resume').map(f => f.params.threadId),
      ['existing', 'existing', 'existing'])
    assert.ok(!frames.some(f => f.method === 'thread/start'))
    const turns = frames.filter(f => f.method === 'turn/start')
    assert.equal(turns.length, 1)
    assert.equal(turns[0].params.input[0].text, 'keep this turn')
  } finally {
    await rm(capturePath, { force: true })
  }
})

test('restart continuation outlasts the interrupt grace without duplicating the turn', async () => {
  const capturePath = path.join(os.tmpdir(), `cv-restart-${crypto.randomUUID()}.jsonl`)
  try {
    const events = await withFakeProviderCommand(
      'codex', buildFakeCodexEmptyRolloutResumeScript(capturePath, 'thread existing already has an active writer', 12),
      workspacePath => captureProviderLogs(createRequest({ workspacePath, cardId: 'restored', sessionId: 'existing', prompt: '' })),
    )
    assert.equal(events.at(-1)?.kind, 'done')
    const frames = (await readFile(capturePath, 'utf8')).trim().split(/\r?\n/).map(line => JSON.parse(line))
    assert.deepEqual(frames.filter(f => f.method === 'turn/start').map(f => f.params.input[0].text), ['Please continue.'])
    assert.ok(!frames.some(f => f.method === 'thread/start' || f.method === 'thread/fork'))
    assert.ok(frames.filter(f => f.method === 'thread/resume').every(f => f.params.threadId === 'existing'))
  } finally {
    await rm(capturePath, { force: true })
  }
})

test('restart continuation does not wait for an active writer on a different thread', async () => {
  const capturePath = path.join(os.tmpdir(), `cv-other-writer-${crypto.randomUUID()}.jsonl`)
  const detail = 'thread other already has an active writer'
  try {
    const events = await withFakeProviderCommand(
      'codex', buildFakeCodexEmptyRolloutResumeScript(capturePath, detail, 1),
      workspacePath => captureProviderLogs(createRequest({ workspacePath, sessionId: 'existing', prompt: '' })),
    )
    assert.deepEqual(events.at(-1), { kind: 'error', message: detail })
    const frames = await readFile(capturePath, 'utf8')
    assert.equal(frames.match(/thread\/resume/g)?.length, 1)
    assert.doesNotMatch(frames, /thread\/start|thread\/fork|turn\/start/)
  } finally {
    await rm(capturePath, { force: true })
  }
})

test('a persistent active writer never starts a replacement thread or submits the turn', { timeout: 30_000 }, async () => {
  const capturePath = path.join(os.tmpdir(), `cv-locked-${crypto.randomUUID()}.jsonl`)
  const detail = 'thread existing already has an active writer'
  try {
    const result = await withFakeProviderCommand('codex', buildFakeCodexEmptyRolloutResumeScript(capturePath, detail),
      workspacePath => captureProviderRecoveryFailure(createRequest({ workspacePath, sessionId: 'existing' })))
    assert.equal(result.message, detail)
    assert.equal(result.recovery.recoverable, undefined)
    const frames = await readFile(capturePath, 'utf8')
    assert.ok((frames.match(/thread\/resume/g)?.length ?? 0) > 1)
    assert.doesNotMatch(frames, /thread\/start|turn\/start/)
  } finally {
    await rm(capturePath, { force: true })
  }
})

test('stopping while waiting for a routing fork preserves the saved thread and sends nothing', async () => {
  const capturePath = path.join(os.tmpdir(), `cv-fork-stop-${crypto.randomUUID()}.jsonl`)
  const script = buildFakeCodexEmptyRolloutResumeScript(
    capturePath, 'This chat uses model provider “chill_vibe_switch”, which is no longer configured.',
  ).replace("reply({ id: request.id, result: { thread: { id: 'thread-fork' } } })", 'void request')
  try {
    await withFakeProviderCommand('codex', script, async workspacePath => {
      const sessions: string[] = []
      const child = await launchProviderRun(createRequest({ workspacePath, sessionId: 'existing' }), {
        onSession(id) { sessions.push(id) }, onDelta() {}, onLog() {}, onAssistantMessage() {}, onActivity() {},
        onDone() {}, onError() {},
      })
      assert.ok(child)
      try {
        const start = Date.now()
        while (!/thread\/fork/.test(await readFile(capturePath, 'utf8').catch(() => ''))) {
          assert.ok(Date.now() - start < 10_000)
          await new Promise(resolve => setTimeout(resolve, 20))
        }
        assert.equal(tryInterruptProviderTurn(child), true)
        await new Promise<void>(resolve => child.once('close', () => resolve()))
        assert.deepEqual(sessions, [])
        assert.doesNotMatch(await readFile(capturePath, 'utf8'), /thread\/start|turn\/start/)
      } finally {
        if (!child.killed) child.kill()
      }
    })
  } finally {
    await rm(capturePath, { force: true })
  }
})

test('stopping while waiting for the active writer preserves the saved thread and sends nothing', async () => {
  const capturePath = path.join(os.tmpdir(), `cv-locked-stop-${crypto.randomUUID()}.jsonl`)
  const script = buildFakeCodexEmptyRolloutResumeScript(capturePath, 'thread existing already has an active writer')
  try {
    await withFakeProviderCommand('codex', script, async workspacePath => {
      const child = await launchProviderRun(createRequest({ workspacePath, sessionId: 'existing' }), {
        onSession() {}, onDelta() {}, onLog() {}, onAssistantMessage() {}, onActivity() {},
        onDone() {}, onError() {},
      })
      assert.ok(child)
      try {
        const start = Date.now()
        while (true) {
          const frames = await readFile(capturePath, 'utf8').catch(() => '')
          if ((frames.match(/thread\/resume/g)?.length ?? 0) >= 3) break
          assert.ok(Date.now() - start < 10_000)
          await new Promise(resolve => setTimeout(resolve, 20))
        }
        assert.equal(tryInterruptProviderTurn(child), true)
        await new Promise<void>(resolve => child.once('close', () => resolve()))
        assert.doesNotMatch(await readFile(capturePath, 'utf8'), /thread\/start|turn\/start/)
      } finally {
        if (!child.killed) child.kill()
      }
    })
  } finally {
    await rm(capturePath, { force: true })
  }
})

test('codex does not replace a possibly valid rollout on permission errors', async () => {
  const capturePath = path.join(os.tmpdir(), `cv-card-permission-${crypto.randomUUID()}.jsonl`)
  try {
    const result = await withFakeProviderCommand(
      'codex', buildFakeCodexEmptyRolloutResumeScript(capturePath, 'failed to load rollout: Access is denied (os error 5)'),
      workspacePath => captureProviderRecoveryFailure({
        ...createRequest({ workspacePath, sessionId: 'existing' }), cardId: 'card-1',
      }),
    )
    assert.match(result.message, /Access is denied/)
    assert.equal(result.recovery.recoveryMode, undefined)
    assert.doesNotMatch(await readFile(capturePath, 'utf8'), /thread\/start/)
  } finally {
    await rm(capturePath, { force: true })
  }
})

test('codex app-server retries with a fresh thread when the resumed rollout file is empty', async () => {
  const capturePath = path.join(
    os.tmpdir(),
    `chill-vibe-codex-app-server-resume-empty-rollout-${Date.now()}-${Math.random().toString(36).slice(2)}.jsonl`,
  )

  try {
    const events = await withFakeProviderCommand(
      'codex',
      buildFakeCodexEmptyRolloutResumeScript(capturePath),
      async (workspacePath) =>
        captureProviderLogs(
          createRequest({
            provider: 'codex',
            language: 'en',
            workspacePath,
            sessionId: 'stale-rollout-session',
            prompt: 'Retry with this updated instruction.',
          }),
        ),
    )

    assert.deepEqual(events, [
      {
        kind: 'log',
        message:
          'The resumed Codex session could not be loaded from its rollout file. Chill Vibe started a new session automatically so your latest prompt and attachments are not lost.',
      },
      { kind: 'done' },
    ])

    const requests = (await readFile(capturePath, 'utf8'))
      .trim()
      .split(/\r?\n/)
      .map((line) => JSON.parse(line) as { method?: string; params?: Record<string, unknown> })

    assert.equal(requests.filter((request) => request.method === 'thread/resume').length, 1)
    assert.equal(requests.filter((request) => request.method === 'thread/start').length, 1)
    assert.equal(requests.filter((request) => request.method === 'turn/start').length, 1)
  } finally {
    await rm(capturePath, { force: true }).catch(() => {})
  }
})

test('codex app-server retries with a fresh thread when thread store reports empty rollout metadata', async () => {
  const capturePath = path.join(
    os.tmpdir(),
    `chill-vibe-codex-app-server-resume-empty-rollout-metadata-${Date.now()}-${Math.random().toString(36).slice(2)}.jsonl`,
  )

  try {
    const events = await withFakeProviderCommand(
      'codex',
      buildFakeCodexEmptyRolloutResumeScript(
        capturePath,
        'failed to read thread: thread store internal error: failed to read session metadata C:\\Users\\tester\\.codex\\sessions\\2026\\07\\21\\rollout-stale.jsonl: rollout at C:\\Users\\tester\\.codex\\sessions\\2026\\07\\21\\rollout-stale.jsonl is empty',
      ),
      async (workspacePath) =>
        captureProviderLogs(
          createRequest({
            provider: 'codex',
            language: 'en',
            workspacePath,
            sessionId: 'stale-rollout-session',
            prompt: 'Continue with my second instruction.',
          }),
        ),
    )

    assert.deepEqual(events, [
      {
        kind: 'log',
        message:
          'The resumed Codex session could not be loaded from its rollout file. Chill Vibe started a new session automatically so your latest prompt and attachments are not lost.',
      },
      { kind: 'done' },
    ])

    const requests = (await readFile(capturePath, 'utf8'))
      .trim()
      .split(/\r?\n/)
      .map((line) => JSON.parse(line) as { method?: string; params?: Record<string, unknown> })

    assert.equal(requests.filter((request) => request.method === 'thread/resume').length, 1)
    assert.equal(requests.filter((request) => request.method === 'thread/start').length, 1)
    assert.equal(requests.filter((request) => request.method === 'turn/start').length, 1)
  } finally {
    await rm(capturePath, { force: true }).catch(() => {})
  }
})


test('codex app-server retries with a fresh thread when the resumed session path is missing', async () => {
  const capturePath = path.join(
    os.tmpdir(),
    `chill-vibe-codex-app-server-resume-missing-session-path-${Date.now()}-${Math.random().toString(36).slice(2)}.jsonl`,
  )

  try {
    const events = await withFakeProviderCommand(
      'codex',
      buildFakeCodexMissingSessionPathResumeScript(capturePath),
      async (workspacePath) =>
        captureProviderLogs(
          createRequest({
            provider: 'codex',
            language: 'en',
            workspacePath,
            sessionId: 'stale-rollout-session',
            prompt: 'Retry with this updated instruction.',
          }),
        ),
    )

    assert.deepEqual(events, [
      {
        kind: 'log',
        message:
          'The resumed Codex session could not be loaded from its rollout file. Chill Vibe started a new session automatically so your latest prompt and attachments are not lost.',
      },
      { kind: 'done' },
    ])

    const requests = (await readFile(capturePath, 'utf8'))
      .trim()
      .split(/\r?\n/)
      .map((line) => JSON.parse(line) as { method?: string; params?: Record<string, unknown> })

    assert.equal(requests.filter((request) => request.method === 'thread/resume').length, 1)
    assert.equal(requests.filter((request) => request.method === 'thread/start').length, 1)
    assert.equal(requests.filter((request) => request.method === 'turn/start').length, 1)
  } finally {
    await rm(capturePath, { force: true }).catch(() => {})
  }
})

test('codex app-server retries with a fresh thread when no rollout is found for the session', async () => {
  const capturePath = path.join(
    os.tmpdir(),
    `chill-vibe-codex-app-server-resume-missing-rollout-${Date.now()}-${Math.random().toString(36).slice(2)}.jsonl`,
  )

  try {
    const events = await withFakeProviderCommand(
      'codex',
      buildFakeCodexNoRolloutFoundResumeScript(capturePath),
      async (workspacePath) =>
        captureProviderLogs(
          createRequest({
            provider: 'codex',
            language: 'en',
            workspacePath,
            sessionId: '082eba38-c11f-4a90-b577-54bc312faac3',
            prompt: 'Retry with this updated instruction.',
          }),
        ),
    )

    assert.deepEqual(events, [
      {
        kind: 'log',
        message:
          'The resumed Codex session could not be loaded from its rollout file. Chill Vibe started a new session automatically so your latest prompt and attachments are not lost.',
      },
      { kind: 'done' },
    ])

    const requests = (await readFile(capturePath, 'utf8'))
      .trim()
      .split(/\r?\n/)
      .map((line) => JSON.parse(line) as { method?: string; params?: Record<string, unknown> })

    assert.equal(requests.filter((request) => request.method === 'thread/resume').length, 1)
    assert.equal(requests.filter((request) => request.method === 'thread/start').length, 1)
    assert.equal(requests.filter((request) => request.method === 'turn/start').length, 1)
  } finally {
    await rm(capturePath, { force: true }).catch(() => {})
  }
})

// 停止时 Codex 只能硬杀 → reducer 按 #118 清 sessionId → 下一条消息 seeded 冷启动丢上下文。
// 这里的假 app-server 在 turn/start 后只推 turn/started、不结束回合，收到 turn/interrupt 才补
// turn/completed(interrupted)，钉住"停止 = 软中断当前 turn，线程与进程都不硬杀"。见 pitfall #382。
const buildFakeCodexInterruptibleAppServerScript = (capturePath: string) =>
  [
    "const fs = require('node:fs')",
    "const readline = require('node:readline')",
    `const capturePath = ${JSON.stringify(capturePath)}`,
    'const appendMessage = (message) => fs.appendFileSync(capturePath, `${JSON.stringify(message)}\n`, "utf8")',
    "const reply = (message) => process.stdout.write(`${JSON.stringify(message)}\n`)",
    "const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity })",
    "rl.on('line', (line) => {",
    '  if (!line.trim()) return',
    '  const request = JSON.parse(line)',
    '  appendMessage(request)',
    "  if (request.method === 'initialize' && request.id) { reply({ id: request.id, result: {} }); return }",
    "  if (request.method === 'model/list') { reply({ id: request.id, result: { data: [{ model: 'gpt-6.3-astra', supportedReasoningEfforts: [{ reasoningEffort: 'persistent' }] }] } }); return }",
    "  if (request.method === 'thread/start' && request.id) {",
    "    reply({ id: request.id, result: { thread: { id: 'thread-1', status: { type: 'active' } } } })",
    '    return',
    '  }',
    "  if (request.method === 'turn/start' && request.id) {",
    '    reply({ id: request.id, result: {} })',
    "    reply({ method: 'turn/started', params: { threadId: 'thread-1', turn: { id: 'turn-1', status: 'inProgress', items: [] } } })",
    '    return',
    '  }',
    "  if (request.method === 'turn/interrupt' && request.id) {",
    '    reply({ id: request.id, result: {} })',
    "    reply({ method: 'turn/completed', params: { threadId: 'thread-1', turn: { id: 'turn-1', status: 'interrupted', items: [] } } })",
    '  }',
    '})',
  ].join('\n')

// 流式中发消息不能杀子 agent（2026-11-20 用户，pitfall #488）：Codex 走 turn/steer 插进活动回合，
// 绝不发 turn/interrupt；回合被中断后再插话必须如实返回 false 让渲染端退回排队。
test('codex app-server injects a mid-turn message with turn/steer instead of interrupting', async () => {
  const capturePath = path.join(
    os.tmpdir(),
    `chill-vibe-codex-steer-${Date.now()}-${Math.random().toString(36).slice(2)}.jsonl`,
  )
  const readCaptured = async () =>
    (await readFile(capturePath, 'utf8').catch(() => ''))
      .trim()
      .split(/\r?\n/)
      .filter(Boolean)
      .map((line) => JSON.parse(line) as { method?: string; params?: Record<string, unknown> })
  const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
  const script = buildFakeCodexInterruptibleAppServerScript(capturePath).replace(
    "  if (request.method === 'turn/interrupt' && request.id) {",
    "  if (request.method === 'turn/settings/update') { reply({ id: request.id, result: { status: 'applied' } }); return }\n  if (request.method === 'turn/steer' && request.id) { reply({ id: request.id, result: { turnId: 'turn-1' } }); return }\n  if (request.method === 'turn/interrupt' && request.id) {",
  )

  try {
    const outcome = await withFakeProviderCommand('codex', script, async (workspacePath) => {
      const child = await launchProviderRun(
        createRequest({ provider: 'codex', model: 'gpt-6.3-astra', prompt: '/persistent audit', language: 'en', workspacePath }),
        {
          onSession: () => undefined,
          onDelta: () => undefined,
          onLog: () => undefined,
          onAssistantMessage: () => undefined,
          onActivity: () => undefined,
          onDone: () => undefined,
          onError: () => undefined,
        },
      )
      assert.ok(child)
      const handle = child as typeof child & {
        injectUserMessage?: (m: { prompt: string; attachments: [] }) => Promise<boolean>
        updateLiveEffort?: (effort: string) => Promise<boolean>
        interruptTurn?: () => boolean
      }
      assert.equal(typeof handle.injectUserMessage, 'function')
      assert.equal(await handle.injectUserMessage?.({ prompt: 'early', attachments: [] }), false, 'no active turn yet')

      const deadline = Date.now() + 5_000
      let injected = false
      while (Date.now() < deadline && !injected) {
        injected = (await handle.injectUserMessage?.({ prompt: 'Mid-turn follow-up', attachments: [] })) === true
        if (!injected) await sleep(20)
      }
      const updated = await handle.updateLiveEffort?.('high')
      const requestsAfterSteer = await readCaptured()
      handle.interruptTurn?.()
      const afterInterrupt = await handle.injectUserMessage?.({ prompt: 'late', attachments: [] })
      await sleep(300)
      child.kill()
      return { updated, injected, requestsAfterSteer, afterInterrupt }
    })

    assert.equal(outcome.injected, true)
    assert.equal(outcome.updated, true)
    assert.ok(outcome.requestsAfterSteer.some(r => r.method === 'model/list'))
    const start = outcome.requestsAfterSteer.find(r => r.method === 'turn/start')
    assert.equal(start?.params?.effort, 'persistent')
    assert.deepEqual(start?.params?.input, [{ type: 'text', text: 'audit', text_elements: [] }])
    assert.deepEqual(outcome.requestsAfterSteer.find(r => r.method === 'turn/settings/update')?.params,
      { threadId: 'thread-1', turnId: 'turn-1', effort: 'high' })
    const steer = outcome.requestsAfterSteer.find((request) => request.method === 'turn/steer')
    assert.deepEqual(steer?.params, {
      threadId: 'thread-1',
      expectedTurnId: 'turn-1',
      input: [{ type: 'text', text: 'Mid-turn follow-up', text_elements: [] }],
    })
    assert.equal(
      outcome.requestsAfterSteer.some((request) => request.method === 'turn/interrupt'),
      false,
      'injecting must never interrupt the turn',
    )
    assert.equal(outcome.afterInterrupt, false, 'an interrupted turn no longer accepts injected messages')
  } finally {
    await rm(capturePath, { force: true }).catch(() => {})
  }
})

// 2026-11-21 审计：turn/steer 曾复用 5 秒确认超时。超时不等于服务端拒收——请求早已写进 stdin，
// 渲染端却按失败退回「排队+打断」，同一条消息到达模型两次、子 agent 被打断。慢回执也必须算成功。
// 2026-12-24: Codex persistent 改为卡片长期勾选（persistentMode）。勾选后每轮都用
// persistent effort，提示词原样发送，不再要求用户每条消息手写 /persistent。
test('codex app-server runs a card-persistent request with persistent effort and a plain prompt', async () => {
  const capturePath = path.join(
    os.tmpdir(),
    `chill-vibe-codex-persistent-mode-${Date.now()}-${Math.random().toString(36).slice(2)}.jsonl`,
  )
  const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

  try {
    const requests = await withFakeProviderCommand(
      'codex',
      buildFakeCodexInterruptibleAppServerScript(capturePath),
      async (workspacePath) => {
        const child = await launchProviderRun(
          createRequest({
            provider: 'codex',
            model: 'gpt-6.3-astra',
            prompt: 'audit the release',
            persistentMode: true,
            language: 'en',
            workspacePath,
          }),
          {
            onSession: () => undefined,
            onDelta: () => undefined,
            onLog: () => undefined,
            onAssistantMessage: () => undefined,
            onActivity: () => undefined,
            onDone: () => undefined,
            onError: () => undefined,
          },
        )
        assert.ok(child)
        const deadline = Date.now() + 5_000
        let captured: Array<{ method?: string; params?: Record<string, unknown> }> = []
        while (Date.now() < deadline) {
          captured = (await readFile(capturePath, 'utf8').catch(() => ''))
            .trim()
            .split(/\r?\n/)
            .filter(Boolean)
            .map((line) => JSON.parse(line) as { method?: string; params?: Record<string, unknown> })
          if (captured.some((request) => request.method === 'turn/start')) break
          await sleep(20)
        }
        child.kill()
        return captured
      },
    )

    const start = requests.find((request) => request.method === 'turn/start')
    assert.equal(start?.params?.effort, 'persistent')
    assert.deepEqual(start?.params?.input, [{ type: 'text', text: 'audit the release', text_elements: [] }])
  } finally {
    await rm(capturePath, { force: true }).catch(() => {})
  }
})

test('codex app-server treats a slow turn/steer acknowledgement as delivered, not as a failure', async () => {
  const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
  const capturePath = path.join(
    os.tmpdir(),
    `chill-vibe-codex-slow-steer-${Date.now()}-${Math.random().toString(36).slice(2)}.jsonl`,
  )
  const script = buildFakeCodexInterruptibleAppServerScript(capturePath).replace(
    "  if (request.method === 'turn/interrupt' && request.id) {",
    "  if (request.method === 'turn/steer' && request.id) { setTimeout(() => reply({ id: request.id, result: { turnId: 'turn-1' } }), 6500); return }\n  if (request.method === 'turn/interrupt' && request.id) {",
  )

  try {
    const injected = await withFakeProviderCommand('codex', script, async (workspacePath) => {
      const child = await launchProviderRun(
        createRequest({ provider: 'codex', language: 'en', workspacePath }),
        {
          onSession: () => undefined,
          onDelta: () => undefined,
          onLog: () => undefined,
          onAssistantMessage: () => undefined,
          onActivity: () => undefined,
          onDone: () => undefined,
          onError: () => undefined,
        },
      )
      assert.ok(child)
      const handle = child as typeof child & {
        injectUserMessage?: (m: { prompt: string; attachments: [] }) => Promise<boolean>
      }
      // Wait until the turn is active (an early call returns false immediately, without a request).
      const deadline = Date.now() + 5_000
      let result: boolean | undefined
      while (Date.now() < deadline) {
        const started = Date.now()
        result = await handle.injectUserMessage?.({ prompt: 'Slow follow-up', attachments: [] })
        if (result === true || Date.now() - started > 1_000) break
        await sleep(20)
      }
      child.kill()
      return result
    })

    assert.equal(injected, true, 'a steer acknowledged after the old 5 s timeout was still delivered')
  } finally {
    await rm(capturePath, { force: true }).catch(() => {})
  }
})

test('codex app-server soft-interrupts the active turn with turn/interrupt instead of killing the process', async () => {
  const capturePath = path.join(
    os.tmpdir(),
    `chill-vibe-codex-interrupt-${Date.now()}-${Math.random().toString(36).slice(2)}.jsonl`,
  )
  const readCaptured = async () =>
    (await readFile(capturePath, 'utf8').catch(() => ''))
      .trim()
      .split(/\r?\n/)
      .filter(Boolean)
      .map((line) => JSON.parse(line) as { method?: string; params?: Record<string, unknown> })
  const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

  try {
    const outcome = await withFakeProviderCommand(
      'codex',
      buildFakeCodexInterruptibleAppServerScript(capturePath),
      async (workspacePath) => {
        let resolveOutcome!: (value: { kind: 'done' } | { kind: 'error'; message: string }) => void
        const outcomePromise = new Promise<{ kind: 'done' } | { kind: 'error'; message: string }>(
          (resolve) => {
            resolveOutcome = resolve
          },
        )
        const child = await launchProviderRun(
          createRequest({ provider: 'codex', language: 'en', workspacePath }),
          {
            onSession: () => undefined,
            onDelta: () => undefined,
            onLog: () => undefined,
            onAssistantMessage: () => undefined,
            onActivity: () => undefined,
            onDone: () => resolveOutcome({ kind: 'done' }),
            onError: (message) => resolveOutcome({ kind: 'error', message }),
          },
        )
        assert.ok(child, 'Expected fake codex app-server to launch.')
        const interruptible = child as typeof child & { interruptTurn?: () => boolean }
        assert.equal(typeof interruptible.interruptTurn, 'function')
        assert.equal(interruptible.interruptTurn?.(), false, 'no active turn to interrupt yet')

        const deadline = Date.now() + 5_000
        let interrupted = false
        while (Date.now() < deadline) {
          if (interruptible.interruptTurn?.() === true) {
            interrupted = true
            break
          }
          await sleep(20)
        }
        assert.equal(interrupted, true, 'turn/started should make the turn interruptible')

        const result = await Promise.race([
          outcomePromise,
          sleep(5_000).then(() => ({ kind: 'error' as const, message: 'timed out waiting for done' })),
        ])
        const exitDeadline = Date.now() + 5_000
        while (child.exitCode === null && child.signalCode === null && Date.now() < exitDeadline) {
          await sleep(20)
        }
        return {
          result,
          exited: child.exitCode !== null || child.signalCode !== null,
          requests: await readCaptured(),
        }
      },
    )

    assert.deepEqual(outcome.result, { kind: 'done' })
    const interrupt = outcome.requests.find((request) => request.method === 'turn/interrupt')
    assert.deepEqual(interrupt?.params, { threadId: 'thread-1', turnId: 'turn-1' })
    assert.equal(outcome.exited, true, 'app-server process is released once the interrupted turn completes')
  } finally {
    await rm(capturePath, { force: true }).catch(() => {})
  }
})

// ---------------------------------------------------------------------------
// 派发子 agent 时的模型自选指令（SPEC agent-model-choice AC1–AC3）
// ---------------------------------------------------------------------------

import * as providersModule from '../server/providers.ts'

test('codex exec instructions authorise the agent to pick spawn_agent models from the catalog', () => {
  for (const language of ['en', 'zh-CN'] as const) {
    const args = buildCodexArgs(createRequest({ provider: 'codex', language, systemPrompt: 'Base.' }), [])
    const instructions = args.find((arg) => arg.startsWith('instructions=')) ?? ''

    assert.match(instructions, /spawn_agent/)
    assert.match(instructions, /reasoning_effort/)
    // 目录里 Codex 可见的模型都要列出来，agent 才知道自己能选什么。
    for (const model of ['gpt-6.2-sol', 'gpt-6.3-astra', 'gpt-6-luna']) {
      assert.match(instructions, new RegExp(model.replace(/\./g, '[.]')), `${language} must list ${model}`)
    }
    for (const retiredModel of ['gpt-6-sol', 'gpt-5.6-sol', 'gpt-5.6-terra', 'gpt-5.6-luna', 'gpt-5.5']) {
      assert.ok(!instructions.includes(`\`${retiredModel}\``), `${language} must not recommend ${retiredModel}`)
    }
    assert.doesNotMatch(instructions, /Terra/)
    // 工具卡与"用默认模型"占位项绝不能混进去。
    assert.doesNotMatch(instructions, /__git_tool__/)
    assert.match(instructions, language === 'en' ? /inherit/i : /继承/)
  }
})

test('codex app-server base instructions carry the same spawn_agent model choice', () => {
  const build = (providersModule as Record<string, unknown>).buildCodexAppServerBaseInstructions as
    | ((request: ChatRequest, platform?: NodeJS.Platform) => string)
    | undefined
  assert.equal(typeof build, 'function', 'buildCodexAppServerBaseInstructions must be exported')
  const instructions = build!(createRequest({ provider: 'codex', language: 'en', systemPrompt: 'Base.' }), 'win32')

  assert.match(instructions, /spawn_agent/)
  assert.match(instructions, /gpt-6-luna/)
  // 顺序：既有 ask-user 指令在前，shell 安全指令仍在最后。
  assert.ok(instructions.indexOf('ask-user-question') < instructions.indexOf('spawn_agent'))
  assert.ok(instructions.indexOf('spawn_agent') < instructions.indexOf('Windows shell safety'))
})

test('sub-agent prompts tell the agent to resume a sub-agent that died of network/API errors', () => {
  for (const language of ['en', 'zh-CN'] as const) {
    const codexArgs = buildCodexArgs(createRequest({ provider: 'codex', language, systemPrompt: 'Base.' }), [])
    const codexInstructions = codexArgs.find((arg) => arg.startsWith('instructions=')) ?? ''
    assert.match(codexInstructions, /followup_task/)
    assert.match(codexInstructions, /send_input/, `${language} codex must name send_input`)
    assert.match(codexInstructions, /resume_agent/, `${language} codex must name resume_agent`)
    assert.match(codexInstructions, /429/, `${language} codex must name the error kinds`)

    const claudeArgs = buildClaudeArgs(
      createRequest({ provider: 'claude', model: 'claude-opus-5', language, systemPrompt: 'Base.' }),
      [],
    )
    const claudePrompt = claudeArgs[claudeArgs.indexOf('--append-system-prompt') + 1] ?? ''
    assert.match(claudePrompt, /SendMessage/, `${language} claude must name SendMessage`)
    assert.match(claudePrompt, /429/, `${language} claude must name the error kinds`)
  }
})

test('claude append prompt maps the Agent tool aliases onto this environment and allows self-selection', () => {
  for (const language of ['en', 'zh-CN'] as const) {
    const args = buildClaudeArgs(
      createRequest({ provider: 'claude', model: 'claude-opus-5', language, systemPrompt: 'Base.' }),
      [],
    )
    const prompt = args[args.indexOf('--append-system-prompt') + 1] ?? ''

    for (const alias of ['haiku', 'sonnet', 'opus', 'fable']) {
      assert.match(prompt, new RegExp('(^|[^a-z])' + alias + '([^a-z]|$)'), `${language} must list alias ${alias}`)
    }
    for (const label of ['Haiku 5.5', 'Sonnet 5.6', 'Opus 5.6', 'Fable 5.2']) {
      assert.match(prompt, new RegExp(label.replace(/\./g, '[.]')), `${language} must map to ${label}`)
    }
    assert.doesNotMatch(prompt, /Haiku 4[.]5/, `${language} must not advertise the retired Haiku 4.5`)
    assert.match(prompt, language === 'en' ? /inherit/i : /继承/)
  }
})

// 症状（2026-12-01 用户原话）：每个子节点返回都通知父节点，上下文反复重载，token 白花。
// 约定与被否决方案见 docs/specs/subagent-batch-return；实测数字见 scripts/probe-claude-subagent-batch-return.mjs
// （后台派发 3 个子 agent 父被叫醒 3 次，同一条消息前台并行 0 次）。
test('claude append prompt offers sub-agent batch return as an agent-side option a skill can name', () => {
  for (const language of ['en', 'zh-CN'] as const) {
    const args = buildClaudeArgs(
      createRequest({ provider: 'claude', model: 'claude-opus-5', language, systemPrompt: 'Base.' }),
      [],
    )
    const prompt = args[args.indexOf('--append-system-prompt') + 1] ?? ''

    // 中文名两种语言都要在：用户的 skill 是中文写的，英文会话也得认得「统一回收」这四个字。
    assert.match(prompt, /统一回收/, `${language} must carry the name a skill can cite`)
    if (language === 'en') assert.match(prompt, /batch return/i)
    assert.match(prompt, /skill/i, `${language} must say a skill can require it`)
    // 做法：同一条消息 + 每个都前台。少了任何一半都会退化成串行或逐个通知。
    assert.match(prompt, /run_in_background: false/, `${language} must name the exact parameter`)
    assert.match(prompt, language === 'en' ? /one message/i : /同一条消息/, `${language} must require one message`)
    // 语义：没有还在跑的才交还，报错 / 被停也算结束——用户点名要兜住出错的情况。
    assert.match(prompt, language === 'en' ? /still running/i : /还在跑/, `${language} must state the hand-back condition`)
    assert.match(prompt, language === 'en' ? /errored/i : /报错/, `${language} must count failures as ended`)
    // 代价与退路：等待期间干不了别的，要边等边干活仍用后台派发。
    assert.match(prompt, language === 'en' ? /background launches/i : /后台派发/, `${language} must keep the background path`)
    // 2026-12-02 用户：等待中插话 1.5 小时没反应。现在插话会把这批转后台、马上看到消息，结果仍一次交回
    //   （pitfall #517）。提示词不能再说「用户消息要等这批结束」，也要防模型去等 / 轮询 / 重派。
    assert.doesNotMatch(prompt, language === 'en' ? /only seen after the batch ends/i : /新消息也要等这批结束/)
    assert.match(prompt, language === 'en' ? /see the message right away/i : /马上看到这条消息/, `${language} must say interjections are seen at once`)
    assert.match(prompt, language === 'en' ? /do not wait for, poll or relaunch/i : /不要去等、轮询或重派/, `${language} must forbid waiting on the detached batch`)
    assert.match(prompt, language === 'en' ? /together in one batch/i : /一次交还给你。代价/, `${language} must keep the batch promise`)

    // 三段子 agent 约定挨在一起：模型自选 / 断线恢复 → 统一回收 → 后台自查闹钟。
    const batchIndex = prompt.indexOf('统一回收')
    assert.ok(prompt.indexOf('SendMessage') < batchIndex, `${language} batch return follows the recovery rule it refers to`)
    assert.ok(batchIndex < prompt.indexOf('CronCreate'), `${language} batch return precedes the check-in rule`)
  }
})

test('codex instructions do not advertise batch return: wait_agent can only wait for whichever finishes first', () => {
  for (const language of ['en', 'zh-CN'] as const) {
    const args = buildCodexArgs(createRequest({ provider: 'codex', language, systemPrompt: 'Base.' }), [])
    const instructions = args.find((arg) => arg.startsWith('instructions=')) ?? ''
    assert.doesNotMatch(instructions, /统一回收/)
    assert.doesNotMatch(instructions, /run_in_background/)
  }
})

test('launchProviderRun for Gemini falls back to a fresh session when --resume fails with a missing session identifier', async () => {
  const capturePath = path.join(os.tmpdir(), `chill-vibe-gemini-stale-resume-${Date.now()}-${Math.random().toString(16).slice(2)}.jsonl`)
  const fakeScript = [
    "const fs = require('node:fs')",
    `const capturePath = ${JSON.stringify(capturePath)}`,
    'const args = process.argv.slice(2)',
    "if (args.includes('--version')) { process.stdout.write('0.24.5\\n'); process.exit(0) }",
    "let stdinText = ''",
    "process.stdin.setEncoding('utf8')",
    "process.stdin.on('data', (chunk) => { stdinText += chunk })",
    "process.stdin.on('end', () => {",
    "  fs.appendFileSync(capturePath, JSON.stringify({ args, stdin: stdinText }) + '\\n')",
    "  const resumeIdx = args.indexOf('--resume')",
    '  if (resumeIdx !== -1) {',
    "    process.stderr.write('Error resuming session: Invalid session identifier \"' + args[resumeIdx + 1] + '\".\\n')",
    '    process.exit(42)',
    '    return',
    '  }',
    "  process.stdout.write(JSON.stringify({ type: 'init', session_id: 'fresh-gemini-session' }) + '\\n')",
    "  process.stdout.write(JSON.stringify({ type: 'message', role: 'assistant', content: 'Recovered ok' }) + '\\n')",
    "  process.stdout.write(JSON.stringify({ type: 'result', status: 'success' }) + '\\n')",
    '  process.exit(0)',
    '})',
    'process.stdin.resume()',
  ].join('\n')

  try {
    const sessions: string[] = []
    const deltas: string[] = []
    const events = await withFakeProviderCommand('gemini', fakeScript, async (workspacePath) =>
      new Promise<Array<{ kind: 'log'; message: string } | { kind: 'done' } | { kind: 'error'; message: string }>>(
        (resolve, reject) => {
          const collected: Array<{ kind: 'log'; message: string } | { kind: 'done' } | { kind: 'error'; message: string }> = []
          void launchProviderRun(
            createRequest({
              provider: 'gemini',
              model: 'gemini-4-neon',
              language: 'zh-CN',
              workspacePath,
              sessionId: 'unflushed-gemini-session',
              repeatLoopRound: { run: 2, total: 3 },
              prompt: '补加一条新需求',
              systemPrompt: 'Base system instructions.',
            }),
            {
              onSession: (sessionId) => sessions.push(sessionId),
              onDelta: (content) => deltas.push(content),
              onLog: (message) => collected.push({ kind: 'log', message }),
              onAssistantMessage: () => undefined,
              onActivity: () => undefined,
              onDone: () => {
                collected.push({ kind: 'done' })
                resolve(collected)
              },
              onError: (message) => {
                collected.push({ kind: 'error', message })
                resolve(collected)
              },
            },
          ).then((child) => {
            if (!child) {
              reject(new Error('Expected fake gemini command to launch.'))
            }
          }).catch(reject)
        },
      ),
    )

    assert.ok(
      events.some((event) => event.kind === 'done'),
      `expected a terminal done event after fallback, got ${JSON.stringify(events)}`,
    )
    assert.deepEqual(sessions, ['fresh-gemini-session'])
    assert.equal(deltas.join(''), 'Recovered ok')
    assert.ok(
      events.some((event) => event.kind === 'log' && /新会话|new session/i.test(event.message)),
      `expected stale-session fallback notice, got ${JSON.stringify(events)}`,
    )

    const launches = (await readFile(capturePath, 'utf8'))
      .trim()
      .split(/\r?\n/)
      .map((line) => JSON.parse(line) as { args: string[]; stdin: string })

    assert.equal(launches.length, 2, `expected 2 launches, got ${launches.length}`)
    assert.ok(launches[0]!.args.includes('--resume'))
    assert.ok(launches[0]!.args.includes('unflushed-gemini-session'))
    for (const launch of launches) {
      assert.equal(launch.stdin.match(/第 2 轮，共 3 轮/g)?.length, 1)
      assert.ok(launch.stdin.endsWith('补加一条新需求'))
    }
    assert.ok(!launches[1]!.args.includes('--resume'))
    assert.match(launches[1]!.stdin, /Base system instructions\./)
    assert.match(launches[1]!.stdin, /补加一条新需求/)
  } finally {
    await rm(capturePath, { force: true }).catch(() => {})
  }
})


test('codex native retry after partial output stays a transport failure even with a shorter silence deadline', async () => {
  const script = buildFakeCodexSilentAfterTurnStartScript().replace('setInterval(() => {}, 1000)', `
    const ids = { threadId: 'thread-silent-stall', turnId: 'turn-1' }
    reply({method:'turn/started', params:{...ids,turn:{id:ids.turnId}}})
    reply({method:'item/agentMessage/delta',params:{...ids,itemId:'m1',delta:'partial answer'}})
    reply({method:'error',params:{...ids,willRetry:true,error:{message:'Reconnecting... 1/5'}}})
    setInterval(() => {}, 1000)
  `)
  const outcome = await withFakeProviderCommand('codex', script, async workspacePath => {
    process.env.CHILL_VIBE_LOCAL_PROVIDER_STALL_TIMEOUT_MS = '400'
    return captureProviderRecoveryFailureWithin(createRequest({ provider: 'codex', language: 'en', workspacePath }), 3000)
  })
  assert.equal(outcome.kind, 'error')
  assert.equal(outcome.recovery.recoveryMode, 'resume-session')
  const { resolveNextFailedResumeSessionAttempt } = await import('../src/stream-recovery.ts')
  assert.equal(resolveNextFailedResumeSessionAttempt({
    previousAttempt: 1, madeMeaningfulProgress: true, message: outcome.message,
  }), 1, outcome.message)
})


test('local Codex interrupts repeated policy denials without retrying or losing the native session', async () => {
  const fake = `
    const fs = require('node:fs')
    const file = require('node:path').join(process.cwd(), 'rollout-local-thread.jsonl')
    const threadId = 'thread', turnId = 'turn'
    const reply = msg => console.log(JSON.stringify(msg))
    const send = (method, params) => reply({method,params:{threadId,turnId,...params}})
    require('node:readline').createInterface({input:process.stdin}).on('line', line => {
      const { id, method } = JSON.parse(line)
      if (!id) return
      if (method === 'config/read') return reply({id,result:{config:{}}})
      if (method === 'thread/start') return reply({id,result:{thread:{id:threadId,path:file}}})
      reply({id,result:{}})
      if (method === 'turn/start') {
        send('turn/started', {turn:{id:turnId}})
        const record = payload => JSON.stringify({type:'response_item',payload:{...payload,
          internal_chat_message_metadata_passthrough:{turn_id:turnId}}})
        for(let i=0;i<6;i++) {
          fs.appendFileSync(file,[
            record({type:'function_call',name:'exec_command',call_id:'id'+i}),
            record({type:'function_call_output',call_id:'id'+i,output:'exec_command failed: CreateProcess { message: "Rejected(read rejected: blocked by policy)" }'}),
            JSON.stringify({type:'event_msg',payload:{type:'token_count'}}),
          ].join('\\n')+'\\n')
          send('thread/tokenUsage/updated',{tokenUsage:{last:{totalTokens:100+i}}})
        }
        setTimeout(()=>send('turn/completed',{turn:{id:turnId,status:'completed'}}), 600)
      }
      if (method === 'turn/interrupt') {
        fs.writeFileSync('interrupted','yes')
        send('turn/completed',{turn:{id:turnId,status:'interrupted'}})
      }
    })
  `
  await withFakeProviderCommand('codex', fake, async workspacePath => {
    const settings = createDefaultState('').settings
    settings.localModelEntries = [{ id: 'small', label: '', model: 'small', harness: 'codex', baseUrl: 'http://127.0.0.1:1', apiKey: '' }]
    setProviderRuntimeSettingsOverride(settings)
    const request = createRequest({ workspacePath, model: '__local__:small', language: 'en', disableSubagents: true })
    let session = ''
    await new Promise<void>((resolve, reject) => {
      void launchProviderRun(request, {
        onSession: id => { session = id }, onLog() {}, onActivity() {}, onDelta() {}, onAssistantMessage() {},
        onDone: () => reject(new Error('loop silently completed')),
        onError: (message, _, recovery) => {
          if (recovery?.recoverable !== false || !/policy/i.test(message)) reject(new Error(message))
          else resolve()
        },
      }).catch(reject)
    })
    assert.equal(session, 'thread')
    assert.equal(await readFile(path.join(workspacePath, 'interrupted'), 'utf8'), 'yes')
  })
})

// 2027-01-02 红灯：带思考输出的本地 Codex 每个采样都会发 reasoning 活动。
// 策略拒绝熔断若被这些活动清零，循环永远到不了阈值，回合会一直转下去。
const buildFakeCodexPolicyLoopWithReasoningScript = (rollout: string) => {
  const rejectedText = 'exec_command failed: CreateProcess { message: "Rejected(\\"read rejected: blocked by policy\\")" }'
  return [
    "const fs = require('node:fs')",
    "const readline = require('node:readline')",
    `const rollout = ${JSON.stringify(rollout)}`,
    `const rejected = ${JSON.stringify(rejectedText)}`,
    "const reply = (message) => process.stdout.write(`${JSON.stringify(message)}\\n`)",
    "const record = (payload) => JSON.stringify({ type: 'response_item', payload: { internal_chat_message_metadata_passthrough: { turn_id: 'turn-root' }, ...payload } })",
    "const rows = []",
    "for (let i = 1; i <= 5; i++) rows.push(record({ type: 'function_call', name: 'exec_command', call_id: String(i) }), record({ type: 'function_call_output', call_id: String(i), output: rejected }), JSON.stringify({ type: 'event_msg', payload: { type: 'token_count' } }))",
    "fs.writeFileSync(rollout, rows.join('\\n') + '\\n')",
    "let samples = 0",
    "let stopped = false",
    "const turnCompleted = (status) => reply({ method: 'turn/completed', params: { threadId: 'thread-root', turn: { id: 'turn-root', status, items: [] } } })",
    "const sample = () => {",
    "  if (stopped) return",
    "  if (samples >= 40) { turnCompleted('completed'); return }",
    "  samples += 1",
    "  reply({ method: 'item/completed', params: { threadId: 'thread-root', turnId: 'turn-root', item: { id: `reasoning-${samples}`, type: 'reasoning', text: `thinking ${samples}` } } })",
    "  reply({ method: 'thread/tokenUsage/updated', params: { threadId: 'thread-root', turnId: 'turn-root', tokenUsage: { last: { totalTokens: 1000 + samples }, modelContextWindow: 8192 } } })",
    "  setTimeout(sample, 20)",
    "}",
    "readline.createInterface({ input: process.stdin, crlfDelay: Infinity }).on('line', (line) => {",
    "  if (!line.trim()) return",
    "  const request = JSON.parse(line)",
    "  if (request.method === 'initialize' && request.id) { reply({ id: request.id, result: {} }); return }",
    "  if (request.method === 'thread/start' && request.id) { reply({ id: request.id, result: { thread: { id: 'thread-root', path: rollout, parentThreadId: null, status: { type: 'active' } } } }); return }",
    "  if (request.method === 'turn/start' && request.id) { reply({ id: request.id, result: { turn: { id: 'turn-root', status: 'inProgress', items: [] } } }); reply({ method: 'turn/started', params: { threadId: 'thread-root', turn: { id: 'turn-root', status: 'inProgress', items: [] } } }); sample(); return }",
    "  if (request.method === 'turn/interrupt') { stopped = true; fs.writeFileSync(rollout + '.interrupted', String(samples)); if (request.id) reply({ id: request.id, result: {} }); turnCompleted('interrupted'); return }",
    "})",
    "setInterval(() => {}, 1000)",
  ].join('\n')
}

test('local codex policy breaker still fires when every sample carries reasoning', async (t) => {
  // 会话文件名必须是 rollout-*-<threadId>.jsonl，熔断判定才会读取它。
  const dir = path.join(os.tmpdir(), `chill-vibe-policy-loop-${Date.now()}-${Math.random().toString(36).slice(2)}`)
  const rollout = path.join(dir, 'rollout-2027-01-02T00-00-00-thread-root.jsonl')
  await mkdir(dir, { recursive: true })
  t.after(() => rm(dir, { recursive: true, force: true }))
  const entry = createLocalModelEntry({
    id: 'policy-loop-local', harness: 'codex', model: 'tiny', baseUrl: 'http://127.0.0.1:9', apiKey: 'test-token', contextSize: 8192,
  })
  setProviderRuntimeSettingsOverride({
    ...createDefaultSettings(), localModelEntries: [entry], cliRoutingEnabled: false, resilientProxyEnabled: false,
  })
  t.after(() => setProviderRuntimeSettingsOverride(null))
  await withFakeProviderCommand('codex', buildFakeCodexPolicyLoopWithReasoningScript(rollout), async (workspacePath) => {
    const streamId = 'codex-policy-loop-reasoning'
    const manager = new ChatManager({
      workspaceSnapshotter: async () => null,
      workspaceDiffer: async () => ({ files: [] }),
      providerLauncher: launchProviderRun,
    })
    t.after(() => manager.closeAll())
    manager.createStream(createRequest({ provider: 'codex', workspacePath, streamId, model: buildLocalModelToken(entry.id) }))
    // 熔断生效时假 CLI 会收到 turn/interrupt 并写下标记；没生效则回合跑满 40 个采样后正常结束，标记不存在。
    const deadline = Date.now() + 10000
    while (Date.now() < deadline && !(await readFile(rollout + '.interrupted', 'utf8').catch(() => null))) {
      await new Promise(resolve => setTimeout(resolve, 50))
    }
    manager.closeAll()
  })
  const marker = await readFile(rollout + '.interrupted', 'utf8').catch(() => null)
  assert.notEqual(marker, null, 'the policy breaker must interrupt the looping local turn')
  assert.ok(Number(marker) <= 12, `breaker fired too late, after ${marker} samples`)
})

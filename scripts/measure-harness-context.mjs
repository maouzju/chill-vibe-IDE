// node --import tsx scripts/measure-harness-context.mjs
// Text sent by the host, not repo AGENTS.md or CLI-defined schemas. No network or saved settings.
import { delegationInstruction } from '../server/cross-provider-subagents.ts'
import { getComputerUseInstruction } from '../server/computer-use-runtime.ts'
import { getDesktopControlInstruction } from '../server/desktop-control-runtime.ts'
import { buildCodexAppServerBaseInstructions, buildClaudeArgs, buildGeminiSystemPrompt } from '../server/providers.ts'
import { chatRequestSchema } from '../shared/schema.ts'
import { prepareProviderSkillReuse } from '../server/provider-skills.ts'

console.log('UTF-8 bytes, ordinary chat; no user prompt, model rules, project files or native CLI tool definitions.')
const controls = process.argv.includes('--controls')
const close = process.argv.includes('--close')
for (const [provider, model] of [
  ['codex', 'gpt-6.3-astra'],
  ['claude', 'claude-opus-5-6'],
  ['gemini', 'gemini-4-carbon'],
]) {
  for (const language of ['zh-CN', 'en']) {
    const request = chatRequestSchema.parse({
      provider,
      model,
      language,
      prompt: 'hello',
      workspacePath: process.cwd(),
      cardId: 'measure',
      confidentCloseEnabled: close,
    })
    const args = provider === 'claude' ? buildClaudeArgs(request) : []
    const prompt =
      provider === 'claude'
        ? args[args.indexOf('--append-system-prompt') + 1]
        : provider === 'codex'
          ? buildCodexAppServerBaseInstructions(request)
          : buildGeminiSystemPrompt(request)
    const skills = await prepareProviderSkillReuse(request)
    const optional = controls ? [
      getComputerUseInstruction(language, provider),
      ...(process.platform === 'win32' ? [getDesktopControlInstruction(language, provider)] : []),
    ] : []
    const fixed = Buffer.byteLength(prompt + '\n\n' + delegationInstruction(request))
    const skillIndex = skills.systemInstructions ? Buffer.byteLength('\n\n' + skills.systemInstructions) : 0
    const controlHints = optional.reduce((sum, text) => sum + Buffer.byteLength('\n\n' + text), 0)
    console.log(provider, language, { fixedIncludingDefault: fixed, skillIndex, controlHints, total: fixed + skillIndex + controlHints })
  }
}

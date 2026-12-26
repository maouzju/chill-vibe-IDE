// node --import tsx scripts/measure-harness-context.mjs
// Counts only the IDE's instructions. No CLI startup, network or access to saved settings.
import { readFile } from 'node:fs/promises'
import { buildCodexAppServerBaseInstructions, buildClaudeArgs, buildGeminiSystemPrompt } from '../server/providers.ts'
import { chatRequestSchema } from '../shared/schema.ts'
import { prepareProviderSkillReuse } from '../server/provider-skills.ts'

console.log('Repo instructions (separate from IDE):', (await readFile('AGENTS.md')).length, 'UTF-8 bytes')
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
      confidentCloseEnabled: true,
    })
    const args = provider === 'claude' ? buildClaudeArgs(request) : []
    const prompt =
      provider === 'claude'
        ? args[args.indexOf('--append-system-prompt') + 1]
        : provider === 'codex'
          ? buildCodexAppServerBaseInstructions(request)
          : buildGeminiSystemPrompt(request)
    const skills = await prepareProviderSkillReuse(request)
    console.log(provider, language, {
      automatic: Buffer.byteLength(prompt) - Buffer.byteLength(request.systemPrompt),
      skillIndex: Buffer.byteLength(skills.systemInstructions),
    })
  }
}

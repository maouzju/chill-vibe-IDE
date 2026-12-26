import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { buildCodexAppServerBaseInstructions, buildClaudeArgs, buildGeminiSystemPrompt } from '../server/providers.ts'
import { delegationInstruction } from '../server/cross-provider-subagents.ts'
import { prepareProviderSkillReuse } from '../server/provider-skills.ts'
import { chatRequestSchema } from '../shared/schema.ts'

test('keep operating rules within a 32 KiB project instruction budget, archive incidents separately', async () => {
  const instructions = await readFile('AGENTS.md', 'utf8')
  assert.ok(Buffer.byteLength(instructions) < 32 * 1024)
  assert.match(instructions, /Worktree Policy/)
  assert.match(instructions, /docs\/known-pitfalls.md/)
  const archive = await readFile('docs/known-pitfalls.md', 'utf8')
  assert.match(archive, /\| 1 \| Running bare/)
  assert.match(archive, /\| 575 \|/)
})

test('automatic IDE conventions stay lean without budgeting or clipping user instructions', () => {
  const systemPrompt = 'user'.repeat(5000) + '末尾'
  for (const [provider, budget] of [
    ['codex', 3600],
    ['claude', 5100],
    ['gemini', 2500],
  ] as const) {
    for (const language of ['zh-CN', 'en']) {
      const req = chatRequestSchema.parse({
        provider,
        language,
        model: provider === 'codex' ? 'gpt-6.3-astra' : '',
        workspacePath: process.cwd(),
        prompt: 'x',
        systemPrompt,
        confidentCloseEnabled: true,
      })
      const args = provider === 'claude' ? buildClaudeArgs(req) : []
      const result =
        provider === 'claude'
          ? args[args.indexOf('--append-system-prompt') + 1]
          : provider === 'codex'
            ? buildCodexAppServerBaseInstructions(req)
            : buildGeminiSystemPrompt(req)
      assert.equal(result.split(systemPrompt).length, 2)
      for (const tag of [
        'chill-vibe-pending',
        'chill-vibe-confident-close',
        ...(process.platform === 'win32' ? ['-Encoding UTF8'] : []),
      ])
        assert.ok(result.includes(tag))
      const overhead = Buffer.byteLength(result) - Buffer.byteLength(systemPrompt)
      assert.ok(overhead < budget, provider + ' ' + language + ' ' + overhead)
    }
  }
})

test('large skill indexes share roots without losing descriptions or mismatched folder names', async () => {
  const workspacePath = await mkdtemp(path.join(tmpdir(), 'cv-context-'))
  const root = path.join(workspacePath, '.claude', 'skills')
  try {
    for (let i = 0; i < 8; i++) {
      const dir = path.join(root, 'cv-folder-' + i)
      await mkdir(dir, { recursive: true })
      await writeFile(
        path.join(dir, 'SKILL.md'),
        '---\nname: cv-skill-' + i + '\ndescription: 示例' + i + '\n---\nsecret body',
      )
    }
    const { systemInstructions } = await prepareProviderSkillReuse({
      provider: 'codex',
      workspacePath,
      language: 'zh-CN',
      prompt: 'hi',
    })
    assert.equal(systemInstructions.split(root).length, 2)
    for (let i = 0; i < 8; i++) {
      assert.ok(systemInstructions.includes('cv-skill-' + i + ' (claude)'))
      assert.ok(systemInstructions.includes('示例' + i))
      assert.ok(systemInstructions.includes(path.join('cv-folder-' + i, 'SKILL.md')))
    }
    assert.ok(!systemInstructions.includes('secret body'))
  } finally {
    await rm(workspacePath, { recursive: true, force: true })
  }
})

test('skill discovery does not reread unchanged bodies, and sees edits without a TTL', async (t) => {
  const { syncBuiltinESMExports } = await import('node:module')
  const fs = (await import('node:fs/promises')).default
  const workspacePath = await mkdtemp(path.join(tmpdir(), 'cv-skill-io-'))
  const root = path.join(workspacePath, '.claude', 'skills', 'cv-local')
  const file = path.join(root, 'SKILL.md')
  const request = { provider: 'codex' as const, workspacePath, language: 'zh-CN' as const, prompt: 'hi' }
  const original = fs.readFile
  const spy = t.mock.method(fs, 'readFile', original)
  syncBuiltinESMExports()
  const reads = () => spy.mock.calls.filter((call) => String(call.arguments[0]) === file).length
  try {
    await mkdir(root, { recursive: true })
    const make = (label: string) => '---\nname: cv-local\ndescription: ' + label + '\n---\n' + 'body'.repeat(10000)
    await writeFile(file, make('first label'))
    assert.match((await prepareProviderSkillReuse(request)).systemInstructions, /first label/)
    const cold = reads()
    await prepareProviderSkillReuse(request)
    assert.equal(reads(), cold)
    await writeFile(file, make('changed immediately'))
    assert.match((await prepareProviderSkillReuse(request)).systemInstructions, /changed immediately/)
    await rm(file)
    assert.doesNotMatch((await prepareProviderSkillReuse(request)).systemInstructions, /cv-local/)
  } finally {
    spy.mock.restore()
    syncBuiltinESMExports()
    await rm(workspacePath, { recursive: true, force: true })
  }
})

for (const [provider, model, limit] of [
  ['codex', 'gpt-6.3-astra', 2500],
  ['codex', 'gpt-6.2-sol', 2700],
  ['claude', 'claude-opus-5-6', 3200],
  ['gemini', 'gemini-4-carbon', 1800],
] as const) {
  test('normal chat includes cross-provider discovery within the fixed budget: ' + model, () => {
    for (const language of ['zh-CN', 'en'] as const) {
      const req = chatRequestSchema.parse({
        provider,
        model,
        language,
        cardId: 'ordinary',
        workspacePath: '.',
        prompt: 'hi',
      })
      const args = provider === 'claude' ? buildClaudeArgs(req) : []
      const prompt =
        provider === 'codex'
          ? buildCodexAppServerBaseInstructions(req)
          : provider === 'claude'
            ? args[args.indexOf('--append-system-prompt') + 1]
            : buildGeminiSystemPrompt(req)
      const cross = delegationInstruction(req)
      for (const token of ['chill_vibe_agents', 'delegate', 'list_profiles', 'profileId', 'wait', 'batchId'])
        assert.ok(cross.includes(token), token)
      assert.ok(prompt.includes(req.systemPrompt))
      assert.match(prompt, /chill-vibe-pending/)
      assert.doesNotMatch(prompt, /chill-vibe-confident-close/)
      if (provider === 'codex') assert.equal(prompt.split('<ask-user-question>').length, 2)
      const bytes = Buffer.byteLength(prompt + '\n\n' + cross)
      assert.ok(bytes <= limit, language + ' ' + model + ': ' + bytes + ' bytes')
    }
  })
}

test('skill paths share a template only when folder and skill names agree, retaining even late trigger details', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'cv-context-template-'))
  const skills = path.join(root, '.claude', 'skills')
  try {
    for (const [name, folder] of [
      ['alpha-test', 'alpha-test'],
      ['beta-test', 'beta-test'],
      ['gamma-test', 'gamma-test'],
      ['alias-test', 'real-dir'],
    ]) {
      const dir = path.join(skills, folder)
      await mkdir(dir, { recursive: true })
      await writeFile(
        path.join(dir, 'SKILL.md'),
        '---\nname: ' + name + '\ndescription: ' + '很长的描述'.repeat(100) + '触发条件在最后\n---\nDO_NOT_LOAD',
      )
    }
    for (const language of ['zh-CN', 'en'] as const) {
      const { systemInstructions: index } = await prepareProviderSkillReuse({
        provider: 'codex',
        workspacePath: root,
        language,
        prompt: 'hi',
      })
      assert.equal(index.split('alpha-test').length, 2)
      assert.equal(index.split('触发条件在最后').length, 5)
      assert.equal(index.split(skills).length, 2)
      assert.ok(index.includes(path.join('<name>', 'SKILL.md')))
      assert.ok(index.includes('alias-test') && index.includes(path.join('real-dir', 'SKILL.md')))
      assert.ok(!index.includes('DO_NOT_LOAD'))
    }
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('optional control cues keep consent, takeover and discovery; descriptions stay with the tools', async () => {
  const { getComputerUseInstruction } = await import('../server/computer-use-runtime.ts')
  const { getDesktopControlInstruction } = await import('../server/desktop-control-runtime.ts')
  for (const lang of ['zh-CN', 'en'] as const) {
    for (const provider of ['codex', 'claude', 'gemini'] as const) {
      const browser = getComputerUseInstruction(lang, provider)
      const desktop = getDesktopControlInstruction(lang, provider)
      for (const text of [browser, desktop]) {
        assert.match(text, lang === 'en' ? /confirm/i : /确认/)
        assert.match(text, lang === 'en' ? /pay/i : /支付/)
      }
      assert.match(browser, /browser_snapshot/)
      assert.match(desktop, /Snapshot/)
      assert.match(desktop, lang === 'en' ? /mouse/i : /鼠标/)
      assert.ok(Buffer.byteLength(browser + desktop) < 670)
      if (provider === 'claude') assert.match(browser, /mcp__claude-in-chrome__/)
    }
    assert.match(getComputerUseInstruction(lang, 'pi'), /tool_search/)
    assert.match(getDesktopControlInstruction(lang, 'pi'), /tool_search/)
  }
})

import assert from 'node:assert/strict'
import { mkdtemp, mkdir, rm, symlink, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { prepareProviderSkillReuse, resolvePromptSkill } from '../server/provider-skills.ts'
import { getProviderSlashCommands } from '../server/providers.ts'

const skillHomeEnvKeys = ['HOME', 'USERPROFILE', 'CODEX_HOME', 'CLAUDE_HOME', 'CLAUDE_CONFIG_DIR'] as const

const writeSkill = async (
  root: string,
  provider: 'codex' | 'claude',
  name: string,
  description: string,
) => {
  const skillDir = path.join(root, `.${provider}`, 'skills', name)
  await mkdir(skillDir, { recursive: true })
  const skillPath = path.join(skillDir, 'SKILL.md')
  await writeFile(
    skillPath,
    `---\nname: ${name}\ndescription: ${description}\n---\n\n# ${name}\n`,
    'utf8',
  )
  return skillPath
}

const withTemporarySkillHome = async <T>(homePath: string, callback: () => Promise<T>) => {
  const originalEnv = new Map<(typeof skillHomeEnvKeys)[number], string | undefined>(
    skillHomeEnvKeys.map((key) => [key, process.env[key]]),
  )

  process.env.HOME = homePath
  process.env.USERPROFILE = homePath
  delete process.env.CODEX_HOME
  delete process.env.CLAUDE_HOME
  delete process.env.CLAUDE_CONFIG_DIR

  try {
    return await callback()
  } finally {
    for (const key of skillHomeEnvKeys) {
      const originalValue = originalEnv.get(key)
      if (originalValue === undefined) {
        delete process.env[key]
      } else {
        process.env[key] = originalValue
      }
    }
  }
}

test('codex slash commands include current-provider and cross-provider skills when reuse is enabled', async () => {
  const workspacePath = await mkdtemp(path.join(os.tmpdir(), 'chill-vibe-skill-discovery-'))

  try {
    const codexSkillPath = await writeSkill(
      workspacePath,
      'codex',
      'check-all',
      'Run the broad validation workflow',
    )
    const claudeSkillPath = await writeSkill(
      workspacePath,
      'claude',
      'agent-reach',
      'Search the web and supported platforms',
    )

    const commands = await getProviderSlashCommands({
      provider: 'codex',
      workspacePath,
      language: 'en',
      crossProviderSkillReuseEnabled: true,
    })

    assert.equal(commands.some((command) => command.name === 'init' && command.source === 'native'), true)
    assert.equal(commands.some((command) => command.name === 'plan' && command.source === 'native'), true)

    const checkAll = commands.find((command) => command.name === 'check-all')
    const agentReach = commands.find((command) => command.name === 'agent-reach')

    assert.equal(checkAll?.source, 'skill')
    assert.equal(checkAll?.skillProvider, 'codex')
    assert.equal(checkAll?.skillPath, codexSkillPath)
    assert.equal(checkAll?.description, 'Run the broad validation workflow')

    assert.equal(agentReach?.source, 'skill')
    assert.equal(agentReach?.skillProvider, 'claude')
    assert.equal(agentReach?.skillPath, claudeSkillPath)
    assert.equal(agentReach?.description, 'Search the web and supported platforms')
  } finally {
    await rm(workspacePath, { recursive: true, force: true })
  }
})

test('codex slash commands include current-provider and cross-provider skills from the user home', async () => {
  const workspacePath = await mkdtemp(path.join(os.tmpdir(), 'chill-vibe-skill-home-workspace-'))
  const homePath = await mkdtemp(path.join(os.tmpdir(), 'chill-vibe-skill-home-'))

  try {
    const codexSkillPath = await writeSkill(
      homePath,
      'codex',
      'home-codex-skill',
      'Run a Codex home skill',
    )
    const claudeSkillPath = await writeSkill(
      homePath,
      'claude',
      'home-claude-skill',
      'Run a Claude home skill',
    )

    await withTemporarySkillHome(homePath, async () => {
      const commands = await getProviderSlashCommands({
        provider: 'codex',
        workspacePath,
        language: 'en',
        crossProviderSkillReuseEnabled: true,
      })

      const codexSkill = commands.find((command) => command.name === 'home-codex-skill')
      const claudeSkill = commands.find((command) => command.name === 'home-claude-skill')

      assert.equal(codexSkill?.source, 'skill')
      assert.equal(codexSkill?.skillProvider, 'codex')
      assert.equal(codexSkill?.skillPath, codexSkillPath)
      assert.equal(codexSkill?.description, 'Run a Codex home skill')

      assert.equal(claudeSkill?.source, 'skill')
      assert.equal(claudeSkill?.skillProvider, 'claude')
      assert.equal(claudeSkill?.skillPath, claudeSkillPath)
      assert.equal(claudeSkill?.description, 'Run a Claude home skill')
    })
  } finally {
    await rm(workspacePath, { recursive: true, force: true })
    await rm(homePath, { recursive: true, force: true })
  }
})

test('same-name skills win over native slash commands in completion metadata', async () => {
  const workspacePath = await mkdtemp(path.join(os.tmpdir(), 'chill-vibe-skill-priority-'))
  const homePath = await mkdtemp(path.join(os.tmpdir(), 'chill-vibe-skill-priority-home-'))

  try {
    const skillPath = await writeSkill(workspacePath, 'codex', 'plan', 'Run the plan skill workflow')

    await withTemporarySkillHome(homePath, async () => {
      const commands = await getProviderSlashCommands({
        provider: 'codex',
        workspacePath,
        language: 'en',
        crossProviderSkillReuseEnabled: true,
      })

      const planCommands = commands.filter((command) => command.name === 'plan')
      assert.equal(planCommands.length, 1)
      assert.equal(planCommands[0]?.source, 'skill')
      assert.equal(planCommands[0]?.skillPath, skillPath)
      assert.equal(planCommands[0]?.description, 'Run the plan skill workflow')
    })
  } finally {
    await rm(workspacePath, { recursive: true, force: true })
    await rm(homePath, { recursive: true, force: true })
  }
})

test('same-name cross-provider skills map to the current codex version for codex runs', async () => {
  const workspacePath = await mkdtemp(path.join(os.tmpdir(), 'chill-vibe-skill-provider-priority-'))
  const homePath = await mkdtemp(path.join(os.tmpdir(), 'chill-vibe-skill-provider-priority-home-'))

  try {
    const codexSkillPath = await writeSkill(
      workspacePath,
      'codex',
      'shared-review',
      'Codex-native review workflow',
    )
    const claudeSkillPath = await writeSkill(
      workspacePath,
      'claude',
      'shared-review',
      'Claude-native review workflow',
    )

    await withTemporarySkillHome(homePath, async () => {
      const codexCommands = await getProviderSlashCommands({
        provider: 'codex',
        workspacePath,
        language: 'en',
        crossProviderSkillReuseEnabled: true,
      })
      const codexMatches = codexCommands.filter((command) => command.name === 'shared-review')

      assert.equal(codexMatches.length, 1)
      assert.equal(codexMatches[0]?.skillProvider, 'codex')
      assert.equal(codexMatches[0]?.skillPath, codexSkillPath)
      assert.notEqual(codexMatches[0]?.skillPath, claudeSkillPath)
    })
  } finally {
    await rm(workspacePath, { recursive: true, force: true })
    await rm(homePath, { recursive: true, force: true })
  }
})

test('cross-provider instructions map same-name skills to the current claude version', async () => {
  const workspacePath = await mkdtemp(path.join(os.tmpdir(), 'chill-vibe-skill-claude-priority-'))
  const homePath = await mkdtemp(path.join(os.tmpdir(), 'chill-vibe-skill-claude-priority-home-'))

  try {
    await writeSkill(workspacePath, 'claude', 'shared-review', 'Claude-native review workflow')
    const codexShadowedSkillPath = await writeSkill(
      workspacePath,
      'codex',
      'shared-review',
      'Codex duplicate review workflow',
    )
    const codexOnlySkillPath = await writeSkill(
      workspacePath,
      'codex',
      'codex-only',
      'Codex-only workflow',
    )

    await withTemporarySkillHome(homePath, async () => {
      const prepared = await prepareProviderSkillReuse({
        provider: 'claude',
        workspacePath,
        language: 'en',
        prompt: 'Review this change.',
        crossProviderSkillReuseEnabled: true,
      })

      assert.match(prepared.systemInstructions, /codex-only \(codex\)/)
      assert.ok(prepared.systemInstructions.includes(codexOnlySkillPath))
      assert.doesNotMatch(prepared.systemInstructions, /shared-review \(codex\)/)
      assert.ok(!prepared.systemInstructions.includes(codexShadowedSkillPath))
    })
  } finally {
    await rm(workspacePath, { recursive: true, force: true })
    await rm(homePath, { recursive: true, force: true })
  }
})

test('an explicitly named skill inlines its SKILL.md body so the agent never shell-reads it', async () => {
  const workspacePath = await mkdtemp(path.join(os.tmpdir(), 'chill-vibe-skill-inline-'))
  const homePath = await mkdtemp(path.join(os.tmpdir(), 'chill-vibe-skill-inline-home-'))

  try {
    const skillDir = path.join(workspacePath, '.codex', 'skills', 'mechanic-brainstorm')
    await mkdir(skillDir, { recursive: true })
    const skillPath = path.join(skillDir, 'SKILL.md')
    const skillBody = '# 机制头脑风暴\n\n先列出三个可玩性方向，再逐一评估权衡。'
    await writeFile(
      skillPath,
      `---\nname: mechanic-brainstorm\ndescription: 为玩法机制做结构化头脑风暴\n---\n\n${skillBody}\n`,
      'utf8',
    )

    await withTemporarySkillHome(homePath, async () => {
      const prepared = await prepareProviderSkillReuse({
        provider: 'claude',
        workspacePath,
        language: 'zh-CN',
        prompt: '/mechanic-brainstorm 帮我想想战斗手感',
        crossProviderSkillReuseEnabled: true,
      })

      // The whole point: the body travels in the prompt, decoded server-side as
      // UTF-8, so Windows PowerShell never gets a chance to mojibake it.
      assert.ok(prepared.prompt.includes('先列出三个可玩性方向，再逐一评估权衡。'))
      assert.ok(prepared.prompt.includes('# 机制头脑风暴'))
      assert.ok(prepared.prompt.includes('帮我想想战斗手感'))
      assert.doesNotMatch(prepared.prompt, /请先读取这个 SKILL\.md/)
    })
  } finally {
    await rm(workspacePath, { recursive: true, force: true })
    await rm(homePath, { recursive: true, force: true })
  }
})

test('an oversized skill falls back to the path plus an explicit UTF-8 read instruction', async () => {
  const workspacePath = await mkdtemp(path.join(os.tmpdir(), 'chill-vibe-skill-oversize-'))
  const homePath = await mkdtemp(path.join(os.tmpdir(), 'chill-vibe-skill-oversize-home-'))

  try {
    const skillDir = path.join(workspacePath, '.codex', 'skills', 'huge-skill')
    await mkdir(skillDir, { recursive: true })
    const skillPath = path.join(skillDir, 'SKILL.md')
    await writeFile(
      skillPath,
      `---\nname: huge-skill\ndescription: 超长技能\n---\n\n${'去重复的正文段落。'.repeat(4000)}\n`,
      'utf8',
    )

    await withTemporarySkillHome(homePath, async () => {
      const prepared = await prepareProviderSkillReuse({
        provider: 'claude',
        workspacePath,
        language: 'zh-CN',
        prompt: '/huge-skill',
        crossProviderSkillReuseEnabled: true,
      })

      assert.ok(prepared.prompt.includes(skillPath))
      assert.match(prepared.prompt, /UTF-8/)
      assert.match(prepared.prompt, /-Encoding UTF8/)

      const native = await prepareProviderSkillReuse({
        provider: 'codex', workspacePath, language: 'en', prompt: '/huge-skill',
        crossProviderSkillReuseEnabled: false,
      })
      assert.ok(native.prompt.includes('$huge-skill'))
      assert.ok(native.prompt.includes(skillPath))
      assert.doesNotMatch(native.prompt, /去重复的正文段落/)
    })
  } finally {
    await rm(workspacePath, { recursive: true, force: true })
    await rm(homePath, { recursive: true, force: true })
  }
})

test('cross-provider skill listing warns that PowerShell must read SKILL.md as UTF-8', async () => {
  const workspacePath = await mkdtemp(path.join(os.tmpdir(), 'chill-vibe-skill-listing-utf8-'))
  const homePath = await mkdtemp(path.join(os.tmpdir(), 'chill-vibe-skill-listing-utf8-home-'))

  try {
    await writeSkill(workspacePath, 'codex', 'codex-only', 'Codex-only workflow')

    await withTemporarySkillHome(homePath, async () => {
      const prepared = await prepareProviderSkillReuse({
        provider: 'claude',
        workspacePath,
        language: 'zh-CN',
        prompt: '随便问点什么。',
        crossProviderSkillReuseEnabled: true,
      })

      assert.match(prepared.systemInstructions, /UTF-8/)
      assert.match(prepared.systemInstructions, /-Encoding UTF8/)
    })
  } finally {
    await rm(workspacePath, { recursive: true, force: true })
    await rm(homePath, { recursive: true, force: true })
  }
})

test('a SKILL.md written with a UTF-8 BOM still yields its frontmatter name and description', async () => {
  const workspacePath = await mkdtemp(path.join(os.tmpdir(), 'chill-vibe-skill-bom-'))
  const homePath = await mkdtemp(path.join(os.tmpdir(), 'chill-vibe-skill-bom-home-'))

  try {
    const skillDir = path.join(workspacePath, '.codex', 'skills', 'bom-skill')
    await mkdir(skillDir, { recursive: true })
    await writeFile(
      path.join(skillDir, 'SKILL.md'),
      `\uFEFF---\nname: bom-skill\ndescription: 带 BOM 的技能说明\n---\n\n# 标题\n`,
      'utf8',
    )

    await withTemporarySkillHome(homePath, async () => {
      const commands = await getProviderSlashCommands({
        provider: 'codex',
        workspacePath,
        language: 'zh-CN',
        crossProviderSkillReuseEnabled: true,
      })

      const bomSkill = commands.find((command) => command.name === 'bom-skill')
      assert.equal(bomSkill?.source, 'skill')
      assert.equal(bomSkill?.description, '带 BOM 的技能说明')
    })
  } finally {
    await rm(workspacePath, { recursive: true, force: true })
    await rm(homePath, { recursive: true, force: true })
  }
})

test('Codex slash discovery includes the native /agent and /subagents status commands', async () => {
  const workspacePath = await mkdtemp(path.join(os.tmpdir(), 'chill-vibe-codex-agent-slash-'))
  const homePath = await mkdtemp(path.join(os.tmpdir(), 'chill-vibe-codex-agent-slash-home-'))

  try {
    await withTemporarySkillHome(homePath, async () => {
      const commands = await getProviderSlashCommands({
        provider: 'codex',
        workspacePath,
        language: 'en',
        crossProviderSkillReuseEnabled: false,
      })

      assert.deepEqual(
        commands
          .filter((command) => command.name === 'agent' || command.name === 'subagents')
          .map((command) => ({ name: command.name, source: command.source })),
        [
          { name: 'agent', source: 'native' },
          { name: 'subagents', source: 'native' },
        ],
      )
    })
  } finally {
    await rm(workspacePath, { recursive: true, force: true })
    await rm(homePath, { recursive: true, force: true })
  }
})

test('codex slash commands do not import opposite-provider skills when reuse is disabled', async () => {
  const workspacePath = await mkdtemp(path.join(os.tmpdir(), 'chill-vibe-skill-isolation-'))

  try {
    await writeSkill(workspacePath, 'codex', 'check-all', 'Run the broad validation workflow')
    await writeSkill(workspacePath, 'claude', 'agent-reach', 'Search the web and supported platforms')

    const commands = await getProviderSlashCommands({
      provider: 'codex',
      workspacePath,
      language: 'en',
      crossProviderSkillReuseEnabled: false,
    })

    assert.equal(commands.some((command) => command.name === 'check-all' && command.source === 'skill'), true)
    assert.equal(commands.some((command) => command.name === 'agent-reach' && command.source === 'skill'), false)
  } finally {
    await rm(workspacePath, { recursive: true, force: true })
  }
})

test('cross-provider skill reuse connects all three providers and surfaces external skill directories for Gemini', async () => {
  const workspacePath = await mkdtemp(path.join(os.tmpdir(), 'chill-vibe-skill-three-way-'))
  const homePath = await mkdtemp(path.join(os.tmpdir(), 'chill-vibe-skill-three-way-home-'))

  try {
    const claudeHomeSkillPath = await writeSkill(
      homePath,
      'claude',
      'predict-needs',
      'Distill user needs from recent sessions',
    )
    const codexWorkspaceSkillPath = await writeSkill(
      workspacePath,
      'codex',
      'check-all',
      'Run full repo verification',
    )
    const geminiDir = path.join(workspacePath, '.gemini', 'skills', 'gemini-only')
    await mkdir(geminiDir, { recursive: true })
    await writeFile(
      path.join(geminiDir, 'SKILL.md'),
      '---\nname: gemini-only\ndescription: Gemini-native workflow\n---\n\n# gemini-only\n',
      'utf8',
    )

    await withTemporarySkillHome(homePath, async () => {
      const prepared = await prepareProviderSkillReuse({
        provider: 'gemini',
        workspacePath,
        language: 'zh-CN',
        prompt: '预测需求',
        crossProviderSkillReuseEnabled: true,
      })

      // Gemini 应该同时看到 Claude 和 Codex 的技能，不再漏掉 Claude。
      assert.match(prepared.systemInstructions, /predict-needs \(claude\)/)
      assert.ok(prepared.systemInstructions.includes(claudeHomeSkillPath))
      assert.match(prepared.systemInstructions, /check-all \(codex\)/)
      assert.ok(prepared.systemInstructions.includes(codexWorkspaceSkillPath))
      assert.doesNotMatch(prepared.systemInstructions, /gemini-only \(gemini\)/)

      // 用户目录里的外部技能目录要返出来给 Gemini CLI 的 --include-directories 放行；工作区内的不用重复放行。
      const expectedClaudeHomeRoot = path.resolve(path.join(homePath, '.claude', 'skills'))
      assert.ok(
        prepared.externalSkillDirectories.some(
          (dir) => path.resolve(dir).toLowerCase() === expectedClaudeHomeRoot.toLowerCase(),
        ),
        `expected ${expectedClaudeHomeRoot} in ${JSON.stringify(prepared.externalSkillDirectories)}`,
      )

      // 反向：Claude 也应能发现 Gemini 的技能。
      const claudePrepared = await prepareProviderSkillReuse({
        provider: 'claude',
        workspacePath,
        language: 'en',
        prompt: 'Run something',
        crossProviderSkillReuseEnabled: true,
      })
      assert.match(claudePrepared.systemInstructions, /gemini-only \(gemini\)/)
    })
  } finally {
    await rm(workspacePath, { recursive: true, force: true })
    await rm(homePath, { recursive: true, force: true })
  }
})

test('Pi advertises the selected family skills without promising other families or a native CLI when reuse is off', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'cv-pi-skills-'))
  try {
    await withTemporarySkillHome(root, async () => {
      await writeSkill(root,'codex','my-own','本地技能')
      await writeSkill(root,'claude','hidden','Do not advertise')
      const request = {provider:'codex' as const, agentEngine:'pi' as const,language:'en' as const,
        workspacePath:root,prompt:'hi',crossProviderSkillReuseEnabled:false}
      const listed = await prepareProviderSkillReuse(request)
      assert.match(listed.systemInstructions,/my-own/)
      assert.match(listed.systemInstructions,/Pi/)
      assert.doesNotMatch(listed.systemInstructions,/hidden|reuse is enabled|Stay on codex/)
      const explicit = await prepareProviderSkillReuse({...request,prompt:'/my-own help'})
      assert.match(explicit.prompt,/# my-own/)
      assert.equal(explicit.prompt.split('本地技能').length,2)
      assert.equal(explicit.systemInstructions,'')
    })
  } finally { await rm(root,{recursive:true,force:true}) }
})

test('project skill roots and user junctions resolve without duplicate or broken entries', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'skill-roots-'))
  const home = path.join(root, 'home')
  const ws = path.join(root, 'project')
  try {
    await withTemporarySkillHome(home, async () => {
      const lookup = (name: string) =>
        resolvePromptSkill({ provider: 'codex', workspacePath: ws, prompt: '/' + name })
      await writeSkill(home, 'codex', 'local-case', 'old')
      for (const [dir, name] of [['skills', 'local-case'], ['.agents/skills', 'agent-case']]) {
        const folder = path.join(ws, dir, name)
        await mkdir(folder, { recursive: true })
        const filename = path.join(folder, 'SKILL.md')
        await writeFile(filename, '---\nname: ' + name + '\ndescription: current\n---\n')
        assert.equal((await lookup(name))?.skillPath, filename)
      }
      const native = await writeSkill(ws, 'codex', 'local-case', 'first')
      assert.equal((await lookup('local-case'))?.skillPath, native)
      const src = await writeSkill(root, 'codex', 'linked-case', 'linked')
      const link = path.join(home, '.codex', 'skills', 'linked-case')
      await symlink(path.dirname(src), link, 'junction')
      await symlink(path.join(root, 'missing'), link + '-broken', 'junction')
      assert.equal((await lookup('linked-case'))?.skillPath, path.join(link, 'SKILL.md'))
      const external = await writeSkill(root, 'codex', 'outside-case', 'outside')
      await symlink(path.dirname(external), path.join(ws, '.codex', 'skills', 'outside-case'), 'junction')
      assert.equal(await lookup('outside-case'), null)
      const list = await getProviderSlashCommands({
        provider: 'codex', workspacePath: ws, language: 'en', crossProviderSkillReuseEnabled: true,
      })
      for (const name of ['local-case', 'agent-case', 'linked-case']) {
        assert.equal(list.filter(s => s.name === name).length, 1)
      }
    })
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('Codex inline slash requests carry the selected file without asking Codex to inject it again', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'chill-vibe-inline-once-'))
  try {
    const workspacePath = path.join(root, 'project')
    await withTemporarySkillHome(root, async () => {
      await writeSkill(root, 'codex', 'paint', 'Home workflow')
      const selected = await writeSkill(workspacePath, 'codex', 'paint', '项目专用流程')
      const imported = await writeSkill(workspacePath, 'claude', 'sketch', '外部流程')
      for (const language of ['zh-CN', 'en'] as const) {
        for (const [name, file, body] of [
          ['paint', selected, '项目专用流程'],
          ['sketch', imported, '外部流程'],
        ]) {
          const prepared = await prepareProviderSkillReuse({
            provider: 'codex', workspacePath, language, prompt: '/' + name + ' 保留 $other',
          })
          assert.ok(prepared.prompt.includes(file))
          assert.equal(prepared.prompt.split(body).length, 2)
          assert.ok(prepared.prompt.endsWith('保留 $other'))
          assert.ok(!prepared.prompt.includes('$' + name), prepared.prompt)
          assert.doesNotMatch(prepared.prompt, /Home workflow/)
        }
      }
    })
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

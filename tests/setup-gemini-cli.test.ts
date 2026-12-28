import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'

import { summarizeEnvironmentChecks } from '../server/onboarding-status.ts'
import { setupRunRequestSchema } from '../shared/schema.ts'

// 2026-10-15：Gemini CLI 接入后，一键配置/更新 CLI 仍只认 Claude/Codex（docs/specs/gemini-cli-provider）。
// Gemini 是可选 provider：缺了它不能让「环境就绪」变红、不能触发引导弹窗。

const scriptPath = path.resolve(fileURLToPath(new URL('../scripts/setup-ai-cli.ps1', import.meta.url)))

describe('gemini in environment setup', () => {
  it('accepts gemini as an update-cli target', () => {
    assert.equal(setupRunRequestSchema.parse({ mode: 'update-cli', cli: 'gemini' }).cli, 'gemini')
  })

  it('reports a missing Gemini CLI without blocking environment readiness', () => {
    const status = summarizeEnvironmentChecks([
      { id: 'git', available: true },
      { id: 'node', available: true },
      { id: 'claude', available: true },
      { id: 'codex', available: true },
      { id: 'gemini', available: false },
    ])
    assert.equal(status.ready, true)
    const gemini = status.checks.find((check) => check.id === 'gemini')
    assert.deepEqual(gemini, { id: 'gemini', label: 'Gemini CLI', available: false, optional: true })

    const missingRequired = summarizeEnvironmentChecks([
      { id: 'git', available: true },
      { id: 'node', available: true },
      { id: 'claude', available: false },
      { id: 'codex', available: true },
      { id: 'gemini', available: true },
    ])
    assert.equal(missingRequired.ready, false)
  })

  it(
    'update-cli -Cli gemini installs @google/gemini-cli through npm',
    { skip: process.platform !== 'win32' },
    () => {
      const stubDir = mkdtempSync(path.join(tmpdir(), 'cv-setup-gemini-'))
      try {
        writeFileSync(
          path.join(stubDir, 'npm.cmd'),
          '@echo off\r\necho npm-argv: %*\r\necho changed 1 package in 2s\r\nexit /b 0\r\n',
          'utf8',
        )
        writeFileSync(path.join(stubDir, 'gemini.cmd'), '@echo off\r\necho 0.24.5\r\nexit /b 0\r\n', 'utf8')
        const result = spawnSync(
          'powershell.exe',
          ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', scriptPath, '-Mode', 'update-cli', '-Cli', 'gemini', '-Version', 'latest'],
          { encoding: 'utf8', env: { ...process.env, CHILL_VIBE_EXTRA_PATH: stubDir } },
        )
        assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`)
        assert.match(result.stdout, /npm-argv: install -g @google\/gemini-cli@latest/)
        assert.doesNotMatch(result.stdout, /claude-code|@openai\/codex/)
      } finally {
        rmSync(stubDir, { recursive: true, force: true })
      }
    },
  )

  it(
    'update-cli -Cli all -Version compatible installs each CLI at its respective compatible version',
    { skip: process.platform !== 'win32' },
    () => {
      const stubDir = mkdtempSync(path.join(tmpdir(), 'cv-setup-compat-all-'))
      try {
        writeFileSync(
          path.join(stubDir, 'npm.cmd'),
          '@echo off\r\necho npm-argv: %*\r\necho changed 1 package in 2s\r\nexit /b 0\r\n',
          'utf8',
        )
        writeFileSync(path.join(stubDir, 'claude.cmd'), '@echo off\r\necho 2.1.322\r\nexit /b 0\r\n', 'utf8')
        writeFileSync(path.join(stubDir, 'codex.cmd'), '@echo off\r\necho 0.158.0\r\nexit /b 0\r\n', 'utf8')
        writeFileSync(path.join(stubDir, 'gemini.cmd'), '@echo off\r\necho 0.72.0\r\nexit /b 0\r\n', 'utf8')
        const result = spawnSync(
          'powershell.exe',
          [
            '-NoProfile',
            '-ExecutionPolicy',
            'Bypass',
            '-File',
            scriptPath,
            '-Mode',
            'update-cli',
            '-Cli',
            'all',
            '-Version',
            'compatible',
            '-ClaudeVersion',
            '2.1.322',
            '-CodexVersion',
            '0.158.0',
            '-GeminiVersion',
            '0.72.0',
          ],
          { encoding: 'utf8', env: { ...process.env, CHILL_VIBE_EXTRA_PATH: stubDir } },
        )
        assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`)
        assert.match(result.stdout, /npm-argv: install -g @anthropic-ai\/claude-code@2\.1\.322/)
        assert.match(result.stdout, /npm-argv: install -g @openai\/codex@0\.158\.0/)
        assert.match(result.stdout, /npm-argv: install -g @google\/gemini-cli@0\.72\.0/)
      } finally {
        rmSync(stubDir, { recursive: true, force: true })
      }
    },
  )
})

// Run the real entrypoint with an isolated PATH. Never touch user Git settings or a live registry.
const isolatedSetup = (cli: string, hasGit = false, installed: string[] = []) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'cv-target-cli-'))
  try {
    const source = readFileSync(scriptPath, 'utf8')
      .replace(/function Refresh-Path \{[\s\S]*?\n\}/, 'function Refresh-Path { $env:Path = $PSScriptRoot }')
      .replace(/function Configure-GitBashPath \{[\s\S]*?\n\}/, 'function Configure-GitBashPath { Write-Step "configured bash" }')
    assert.ok(!source.includes('SetEnvironmentVariable') && source.includes('$env:Path = $PSScriptRoot'))
    const isolated = path.join(dir, 'setup.ps1')
    writeFileSync(isolated, source)
    for (const tool of ['node', ...(hasGit ? ['git'] : []), ...installed]) {
      writeFileSync(path.join(dir, tool + '.cmd'), '@echo off\r\necho 1.0\r\n')
    }
    writeFileSync(path.join(dir, 'npm.cmd'), [
      '@echo off',
      'if "%1"=="--version" exit /b 0',
      'echo package: %3',
      'if not "%3"=="@openai/codex@latest" exit /b 1',
      'echo @echo 1.0 > "%~dp0codex.cmd"',
      'exit /b 0',
    ].join('\r\n'))
    const shell = path.join(process.env.SystemRoot!, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
    return spawnSync(shell, ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', isolated,
      '-Mode', 'install-missing', '-Cli', cli], {
      encoding: 'utf8', env: { ...process.env, Path: dir }, timeout: 15000,
    })
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

it('Codex setup works without Git or Claude, but Claude still requires Git', { skip: process.platform !== 'win32' }, () => {
  const codex = isolatedSetup('codex')
  assert.equal(codex.status, 0, codex.stdout + codex.stderr)
  assert.match(codex.stdout, /package: @openai\/codex@latest/)
  assert.doesNotMatch(codex.stdout, /configured bash|@google|@anthropic-ai/)
  assert.match(isolatedSetup('claude').stderr, /winget is required to install Git/)
})

it('direct Gemini failure is reported even though it is optional for full setup', { skip: process.platform !== 'win32' }, () => {
  const gemini = isolatedSetup('gemini', true)
  assert.equal(gemini.status, 1)
  assert.match(gemini.stdout, /package: @google\/gemini-cli/)
  assert.doesNotMatch(gemini.stdout, /configured bash|@openai|@anthropic-ai/)
})

it('full setup keeps installing independent tools and reports the original blocker', { skip: process.platform !== 'win32' }, () => {
  const full = isolatedSetup('all')
  assert.equal(full.status, 1)
  assert.match(full.stdout, /Codex CLI installed/)
  assert.match(full.stderr, /winget is required to install Git/)
  const noClaude = isolatedSetup('all', true)
  assert.equal(noClaude.status, 1)
  assert.match(noClaude.stdout, /Codex CLI installed/)
  assert.match(noClaude.stderr, /Claude CLI installation failed/)
})

it('reruns skip installed tools and tolerate an optional Gemini failure', { skip: process.platform !== 'win32' }, () => {
  const result = isolatedSetup('all', true, ['claude', 'codex'])
  assert.equal(result.status, 0, result.stdout + result.stderr)
  assert.doesNotMatch(result.stdout, /@anthropic-ai|@openai/)
  assert.match(result.stdout, /optional, skipped/)
})

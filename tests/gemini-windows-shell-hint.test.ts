import assert from 'node:assert/strict'
import test from 'node:test'

import { buildGeminiSystemPrompt } from '../server/providers.ts'

// 症状（2026-11-30 用户截图）：Gemini 卡说「Shell 工具当前被策略禁用（denied by policy）」，就此放弃读 skill。
// 根因：gemini-cli 0.24.5 policy-engine 用 Windows PowerShell 5.1 解析 shell 命令；5.1 不认 `&&` / `||`，
//   splitCommands 解析失败 → ASK_USER → 无头模式转 DENY。同一会话里 `node -v` 这类单条命令是放行的。
//   Claude / Codex 系统提示都带 Windows shell 安全提示，Gemini 这条从没带过。
test('gemini system prompt warns that && is rejected as "denied by policy" on PowerShell 5.1', () => {
  for (const language of ['zh-CN', 'en'] as const) {
    const prompt = buildGeminiSystemPrompt({ systemPrompt: 'be brief', language }, 'win32')
    assert.match(prompt, /be brief/)
    assert.match(prompt, /&&/)
    assert.match(prompt, /denied by policy/)
    assert.match(prompt, /Get-Content -Encoding UTF8|-Encoding UTF8/)
  }
})

test('non-Windows sessions never get Windows-only shell instructions', async () => {
  const { buildClaudeArgs, buildCodexAppServerBaseInstructions, buildCodexArgs } =
    await import('../server/providers.ts')
  const { chatRequestSchema } = await import('../shared/schema.ts')
  const req = chatRequestSchema.parse({ prompt: 'hello', workspacePath: '/tmp/sample', provider: 'codex' })
  const args = buildClaudeArgs({ ...req, provider: 'claude' }, [], { platform: 'linux' })
  for (const value of [
    buildGeminiSystemPrompt(req, 'linux'),
    buildCodexAppServerBaseInstructions(req, 'darwin'),
    buildCodexArgs(req, [], 'linux').find((a) => a.startsWith('instructions=')),
    args[args.indexOf('--append-system-prompt') + 1],
  ]) {
    assert.ok(value)
    assert.doesNotMatch(value, /Windows shell safety|PowerShell 5.1|denied by policy/)
  }
})

import assert from 'node:assert/strict'
import test from 'node:test'

import { summarizeCommandDisplay, buildCommandPreview } from '../src/components/chat-card-rendering.tsx'

// 症状（2026-11-30 用户截图）：Gemini 卡 50 条终端命令全显示成「终端 [console]::outputencoding 命令」，
//   看不出每条在干什么。
// 根因：Gemini 在 Windows 上每条 PowerShell 命令都先写 `[Console]::OutputEncoding = ...;` 再接真命令，
//   摘要只取首个 token；而且命令一长/多行，内联预览整段被藏掉，只剩类别。
const preamble = '[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false); '

test('summary skips the encoding preamble and classifies the real command', () => {
  assert.equal(summarizeCommandDisplay(`${preamble}Get-Content -Encoding UTF8 a.ts`, 'zh-CN'), '读取文件')
  assert.equal(summarizeCommandDisplay(`${preamble}git status`, 'en'), 'Git command')
  assert.equal(summarizeCommandDisplay(`${preamble}node -v`, 'en'), 'Node command')
  assert.equal(summarizeCommandDisplay('$OutputEncoding = [Text.Encoding]::UTF8; chcp 65001 > $null; node a.js', 'en'), 'Node command')
  assert.equal(summarizeCommandDisplay(`${preamble}`, 'en'), 'Shell command')
})

test('preview shows the real command even when it is long or multi-line', () => {
  assert.equal(buildCommandPreview(`${preamble}node -v`), 'node -v')
  assert.equal(buildCommandPreview(`${preamble}node a.js\nnode b.js`), 'node a.js …')
  const long = buildCommandPreview(`${preamble}node ${'x'.repeat(200)}`)
  assert.ok(long.length <= 98 && long.endsWith('…'))
})

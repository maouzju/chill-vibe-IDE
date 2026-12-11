import assert from 'node:assert/strict'
import test from 'node:test'

import { buildSyntheticPatch, countStructuredPatchLines } from '../server/structured-edits.ts'

// 症状（2026-12-11 用户截图）：Gemini 改一行，界面上的改动卡片把整段（上百行）都标成删除+新增。
// 根因：buildSyntheticPatch 不做行级比对，old_string 原样全标 '-'、new_string 原样全标 '+'。
//   Claude 的 Edit 通常只传几行 old_string，看着正常；Gemini 的 replace 习惯把整个条目当 old_string 传，
//   于是整段都变成「改了」。
test('synthetic patch keeps only the changed line when a large block is replaced', () => {
  const oldLines = Array.from({ length: 120 }, (_, index) => `line ${index + 1}`)
  const newLines = oldLines.map((line, index) => (index === 60 ? 'line 61 changed' : line))

  const patch = buildSyntheticPatch(oldLines.join('\n'), newLines.join('\n'))
  const summary = countStructuredPatchLines(patch)

  assert.equal(summary.removedLines, 1, `expected 1 removed line, got ${summary.removedLines}\n${patch}`)
  assert.equal(summary.addedLines, 1, `expected 1 added line, got ${summary.addedLines}\n${patch}`)
  assert.ok(patch.includes('-line 61\n'), 'changed line should be shown as removed')
  assert.ok(patch.includes('+line 61 changed'), 'changed line should be shown as added')
})

test('synthetic patch shows context lines around the change instead of the whole block', () => {
  const oldLines = Array.from({ length: 120 }, (_, index) => `line ${index + 1}`)
  const newLines = oldLines.map((line, index) => (index === 60 ? 'line 61 changed' : line))

  const patch = buildSyntheticPatch(oldLines.join('\n'), newLines.join('\n'))
  const lines = patch.split('\n')

  assert.ok(lines.length < 20, `patch should stay small, got ${lines.length} lines\n${patch}`)
  assert.ok(lines[0].startsWith('@@'), 'patch should start with a hunk header')
  assert.ok(patch.includes(' line 58\n'), 'expected 3 lines of leading context')
  assert.ok(!patch.includes('line 1\n'), 'unchanged far-away lines must not be shown')
})

test('synthetic patch reports the correct hunk line numbers', () => {
  const oldLines = Array.from({ length: 40 }, (_, index) => `line ${index + 1}`)
  const newLines = oldLines.slice()
  newLines.splice(20, 1, 'line 21 changed')

  const patch = buildSyntheticPatch(oldLines.join('\n'), newLines.join('\n'))
  const header = patch.split('\n')[0]

  assert.equal(header, '@@ -18,7 +18,7 @@')
})

test('synthetic patch still renders whole-file writes as pure additions', () => {
  const patch = buildSyntheticPatch(null, 'a\nb\nc')

  assert.deepEqual(countStructuredPatchLines(patch), { addedLines: 3, removedLines: 0 })
  assert.ok(patch.startsWith('@@ -0,0 +1,3 @@'))
})

test('synthetic patch returns nothing when old and new content match', () => {
  assert.equal(buildSyntheticPatch('x\ny', 'x\ny'), '')
})

// 症状：内容里本来就有以 `--` / `++` 开头的行（CSS 变量、diff 文档），补丁里它们会变成
// `---foo` / `+++foo`，旧实现按「文件头」跳过，导致改动行数少算。
test('changed lines that begin with -- or ++ still count', () => {
  const patch = ['@@ -1,2 +1,2 @@', ' keep', '---old-css-var', '+++new-css-var'].join('\n')

  assert.deepEqual(countStructuredPatchLines(patch), { addedLines: 1, removedLines: 1 })
})

test('real file headers before the first hunk are still skipped', () => {
  const patch = ['--- a/file.ts', '+++ b/file.ts', '@@ -1,1 +1,1 @@', '-a', '+b'].join('\n')

  assert.deepEqual(countStructuredPatchLines(patch), { addedLines: 1, removedLines: 1 })
})

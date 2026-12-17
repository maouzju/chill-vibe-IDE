import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import test from 'node:test'

import { createClaudeAskUserDeltaStripper } from '../server/claude-structured-output.ts'

test('probing a tag name cannot consume the preceding word if it turns out to be prose', () => {
  for (const input of ['word<invoke-like', 'text<parameterized>', 'tag<function_calls>  <invalid>', 'card\nantml:invoke label']) {
    for (let split = 0; split <= input.length; split++) {
      const stream = createClaudeAskUserDeltaStripper()
      const output = stream.push(input.slice(0, split)) + stream.push(input.slice(split)) + stream.flush()
      assert.equal(output, input, `split at ${split}: ${input}`)
      assert.equal(stream.consumedToolCallBlockCount(), 0)
    }
  }
})

test('quoted examples survive every split, including a split immediately after the backtick', () => {
  for (const example of ['<invoke name="x">', '<parameter name="x">', 'antml:invoke name="x">', '<ask-user-question>{}']) {
    const line = '示例：`' + example + '`，保留后文。'
    const input = line + '<invoke name="real">hidden</invoke>done'
    for (let split = 0; split <= input.length; split++) {
      const stream = createClaudeAskUserDeltaStripper()
      const output = stream.push(input.slice(0, split)) + stream.push(input.slice(split)) + stream.flush()
      assert.equal(output, line + 'done', `split at ${split}: ${example}`)
      assert.equal(stream.consumedToolCallBlockCount(), 1)
    }
  }
})

// A timeout in the blocked JS event loop cannot catch a synchronous stall.
// Measure only the parse, not imports or child process startup.
const coldParse = (imports: string, body: string) => {
  const child = spawnSync(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', `
    import assert from 'node:assert/strict'
    ${imports}
    const start = performance.now()
    ${body}
    console.log(performance.now() - start)
  `], { encoding: 'utf8', timeout: 8_000, windowsHide: true })
  assert.ifError(child.error)
  assert.equal(child.status, 0, child.stderr)
  assert.ok(Number(child.stdout) < 500, `cold parse stalled for ${child.stdout.trim()} ms`)
}

test('a long fence followed by a bare CR does not block the first render', () => {
  coldParse("import { buildRenderableMessages } from './src/components/chat-card-parsing.ts'", `
    const content = '~'.repeat(42_000) + '\\rrest\\nmore'
    const result = buildRenderableMessages([{ id: 'm', role: 'assistant', content, meta: { provider: 'claude' } }])
    assert.equal(result[0].message.content, content)
  `)
})

test('the provider scans repeated quoted tags and truncated tool blocks only once', () => {
  coldParse(`import { createClaudeAskUserDeltaStripper, stripClaudeAskUserXmlBlocks } from './server/claude-structured-output.ts'`, `
    const s = createClaudeAskUserDeltaStripper()
    const quoted = ('\\x60<invoke name="A">\\x60 ').repeat(15_000)
    assert.equal(s.push(quoted), quoted)
    const broken = '<invoke '.repeat(24_000)
    assert.equal(stripClaudeAskUserXmlBlocks(broken), broken)
    assert.equal(s.push(broken) + s.flush(), '')
    assert.equal(s.consumedToolCallBlockCount(), 1)
    s.push('<function_calls>\\n <invoke name="A">')
    for (let i = 0; i < 12_000; i++) assert.equal(s.push('x'.repeat(32)), '')
    assert.equal(s.push('</invoke></function_') + s.push('calls>ok') + s.flush(), 'ok')
    assert.equal(s.consumedToolCallBlockCount(), 2)
  `)
})

for (const provider of ['claude', 'codex']) {
  test(`${provider} can finish a truncated whitespace-padded question without blocking`, () => {
    coldParse(`
      import { createClaudeStructuredOutputParser } from './server/claude-structured-output.ts'
      import { parseCodexAgentMessageContent } from './server/codex-structured-output.ts'
    `, `
      const text = '<ask-user-question>' + ' '.repeat(4_000) + '{'
      const result = '${provider}' === 'claude'
        ? createClaudeStructuredOutputParser('en')({ type: 'assistant', message: { id: 'm', content: [{ type: 'text', text }] } })
        : parseCodexAgentMessageContent('m', text)
      assert.equal(result.some(r => r.kind === 'ask-user'), false)
    `)
  })
}

test('live question replacement preserves prose around completed and truncated blocks', () => {
  coldParse("import { finalizeStructuredActivityMessage } from './src/app-helpers.ts'", `
    const content = 'before<ASK-USER-QUESTION>{}</ASK-USER-QUESTION>after' +
      ' '.repeat(42_000) + 'x<ask-user-question>' + ' '.repeat(60_000)
    const result = finalizeStructuredActivityMessage([{ id: 'a', role: 'assistant', content }], 'a', 'claude', 's',
      { kind: 'ask-user', itemId: 'q', question: 'Go?', options: [] })
    assert.equal(result[0].content, 'beforeafter' + ' '.repeat(42_000) + 'x')
    assert.equal(result[1].meta.kind, 'ask-user')
  `)
})

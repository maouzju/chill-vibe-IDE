import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import test from 'node:test'

import {
  createClaudeAskUserDeltaStripper, createClaudeStructuredOutputParser, stripClaudeAskUserXmlBlocks,
} from '../server/claude-structured-output.ts'
import { finalizeStructuredActivityMessage } from '../src/app-helpers.ts'
import { parseAgentPendingMarker, stripAgentPendingMarkers } from '../shared/agent-pending-marker.ts'
import { parseConfidentCloseMarker, stripConfidentCloseMarkers } from '../shared/confident-close-marker.ts'

const checkCuts = (text: string, expected: string, tools: number) => {
  const check = (chunks: string[], label: string) => {
    const stream = createClaudeAskUserDeltaStripper()
    assert.equal(chunks.map(chunk => stream.push(chunk)).join('') + stream.flush(), expected, label)
    assert.equal(stream.consumedToolCallBlockCount(), tools, label)
  }
  for (let split = 0; split <= text.length; split++) check([text.slice(0, split), text.slice(split)], 'cut ' + split)
  check(Array.from(text), 'single characters')
}

const toolXml = '<invoke name="Edit"><parameter name="x">doc</parameter></invoke>'
const questionXml = '<ask-user-question>\n {"question":"Example?","options":[{"label":"Yes"}]}</ask-user-question>'

test('a chunk boundary in the middle of a sentence is not a marker line boundary', () => {
  for (const prefix of ['We will inspect', '保留这句话', 'Next: read file', 'Check the card']) {
    checkCuts(prefix + toolXml + ' done.', prefix + ' done.', 1)
  }
})

test('quoted nested tools, fences and actual calls have different effects at every split', () => {
  for (const sample of ['`' + toolXml + '`', '`show ' + toolXml + '`', '```xml\n' + toolXml + '\n```', '~~~\n' + toolXml + '\n~~~']) {
    const prose = 'Example:\n' + sample + '\nEnd.'
    checkCuts(prose + toolXml + 'Done.', prose + 'Done.', 1)
    assert.equal(stripClaudeAskUserXmlBlocks(prose + toolXml), prose)
  }
})

test('tool lookalikes and padded real opening tags are classified consistently', () => {
  const prose = 'Not a tool: <function_calls> <invoke-like>keep this'
  checkCuts(prose, prose, 0)
  for (const raw of [toolXml.replace('invoke ', 'invoke\t'), toolXml.replace('invoke ', 'invoke\n'), '<antml:invoke name="X">data</invoke>']) {
    checkCuts('Before.' + raw + 'After.', 'Before.After.', 1)
    assert.equal(stripClaudeAskUserXmlBlocks(raw), '')
  }
})

test('quoted question examples neither open cards nor disappear when a real question follows', () => {
  const prose = 'Example: `' + questionXml.replace('\n ', '') + '`.\nAnswer:'
  const parse = (text: string) => createClaudeStructuredOutputParser('en')({
    type: 'assistant', message: { id: 'm', content: [{ type: 'text', text }] },
  })
  assert.deepEqual(parse(prose), [])
  const text = prose + questionXml.replace('Example?', 'Continue?')
  const questions = parse(text)
  assert.equal(questions.length, 1)
  const question = questions[0]!
  assert.ok(question.kind === 'ask-user')
  assert.equal(question.question, 'Continue?')
  checkCuts(text, prose, 0)
  assert.equal(stripClaudeAskUserXmlBlocks(text), prose)
  const result = finalizeStructuredActivityMessage(
    [{ id: 'a', role: 'assistant', content: text, createdAt: '' }], 'a', 'claude', 's', question,
  )
  assert.equal(result[0]?.content, prose)
})

test('a documented question in a fenced example is not a standalone fenced question', () => {
  const fenced = '```xml\n' + questionXml + '\n```'
  const example = 'Here is an example:\n' + fenced + '\nThe preceding XML is an example.'
  const parse = (text: string) => createClaudeStructuredOutputParser('en')({
    type: 'assistant', message: { id: 'm', content: [{ type: 'text', text }] },
  })
  assert.equal(parse(fenced).length, 1)
  assert.deepEqual(parse(example), [])
  checkCuts(example, example, 0)
})

test('a stray marker line is removed independent of chunking, without swallowing the line above', () => {
  for (const eol of ['\n', '\r\n']) {
    const prefix = 'Prose.' + eol
    checkCuts(prefix + 'cart' + eol + toolXml + 'Next.', prefix + 'Next.', 1)
  }
})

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

for (const [name, unit, count] of [
  ['open labels', '[', 50_000],
  ['open destinations', '![x](', 12_000],
  ['blank lines', '\n', 45_000],
] as const) {
  test('reasoning and round previews stay responsive with repeated ' + name, () => {
    coldParse("import { summarizeReasoningPreview } from './src/components/chat-card-rendering.tsx'", `
      const text = ${JSON.stringify(unit)}.repeat(${count})
      const expected = text.trim() || ' '
      assert.equal(summarizeReasoningPreview('[first](a)' + text + 'end'), 'first' + expected + 'end')
      assert.equal(summarizeReasoningPreview('![a [b](img) **yes**'), 'a [b yes')
      assert.equal(summarizeReasoningPreview('[a [b](url) **yes**'), 'a [b yes')
    `)
  })
}

test('result summaries stay responsive across many cards ending in incomplete links', () => {
  coldParse("import { latestResultSummary } from './src/session-result.ts'", `
    for (let i = 0; i < 84; i++) {
      const content = i + '['.repeat(4090)
      const result = latestResultSummary([{ id: String(i), role: 'assistant', content }])
      assert.equal(result, content.slice(0, 119) + '…')
    }
    assert.equal(latestResultSummary([{ role: 'assistant', content: '[kept](x) ![image](y) [](/z)' }]), 'kept image')
  `)
})

test('unfinished HTML tables cannot stall the Markdown entry before it reaches React', () => {
  coldParse(`
    import * as React from 'react'
    import { renderMarkdown } from './src/components/chat-card-rendering.tsx'
    globalThis.React = React
  `, `
    for (const input of [
      '<table>\\n'.repeat(24000),
      '<table>' + '<tr>\\n'.repeat(24000) + '</table>',
      '<table><tr>' + '<td>\\n'.repeat(24000) + '</tr></table>',
      '<table><tr>' + '<td \\n'.repeat(24000) + '</tr></table>',
      '<table><tr><td>' + '<script>\\n'.repeat(24000) + '</td></tr></table>',
    ]) assert.ok(renderMarkdown(input))
  `)
})

const renderImports = `
  import * as React from 'react'
  import { renderToStaticMarkup } from 'react-dom/server'
  import { renderMarkdown } from './src/components/chat-card-rendering.tsx'
  globalThis.React = React
  const show = text => renderToStaticMarkup(renderMarkdown(text))
`

test('a multi-line log with an unfinished label renders through React, not just element creation', () => {
  coldParse(renderImports, `
    const log = '[WARN ' + ('word id=123. '.repeat(54).trimEnd() + '\\n').repeat(187) + '完整结尾'
    const rich = '\\n\\n[说明](https://example.test) www.example.org a@example.test\\n\\n| A | B |\\n|---|---|\\n|1|2|\\n\\n- [x] done'
    const html = show(log + rich)
    assert.ok(html.includes(log))
    for (const part of ['href="https://example.test"', 'href="http://www.example.org"', 'mailto:a@example.test', '<table>', 'type="checkbox"'])
      assert.ok(html.includes(part), part)
  `)
})

test('repeated unfinished local paths do not rescan the line or block subsequent links', () => {
  coldParse(renderImports, `
    const line = '[附件](D:\\\\'.repeat(2100) + '结尾'
    const html = show((line + '\\n').repeat(5) + '\\n[说明](https://example.test)')
    assert.equal(html.split('结尾').length - 1, 5)
    assert.ok(html.includes('href="https://example.test"'))
  `)
})

test('a padded provider log cannot block a live update while trimming line endings', () => {
  coldParse("import { createLogMessages } from './src/app-helpers.ts'", `
    const line = 'start' + ' '.repeat(80000) + 'end'
    const [message] = createLogMessages('claude', line + '  \\r\\n  next  ')
    assert.equal(message.content, line + '\\n  next')
  `)
})

test('a truncated local command stream cannot stall Claude or swallow the other output channel', () => {
  coldParse("import { createClaudeStructuredOutputParser } from './server/claude-structured-output.ts'", `
    const parse = createClaudeStructuredOutputParser('en')
    const command = content => parse({ type: 'user', message: { role: 'user', content } })
    const broken = '<local-command-stdout>'.repeat(24000)
    const begin = () => parse({ type: 'assistant', message: { content: [
      { type: 'tool_use', name: 'Bash', id: 'cmd', input: { command: 'echo hi' } }
    ] } })
    begin()
    assert.equal(command(broken)[0].output, '')
    begin()
    assert.equal(command(broken + '<local-command-stderr>kept</local-command-stderr>')[0].output, 'kept')
    assert.deepEqual(command(broken), [])
  `)
})

for (const [name, parse, strip] of [
  ['pending', parseAgentPendingMarker, stripAgentPendingMarkers],
  ['confident-close', parseConfidentCloseMarker, stripConfidentCloseMarkers],
] as const) {
  test(`quoted ${name} markers remain examples in both the transcript and turn processing`, () => {
    const marker = `<chill-vibe-${name}>example</chill-vibe-${name}>`
    for (const text of ['参考：\x60' + marker + '\x60', '~~~xml\n' + marker + '\n~~~', '\x60\x60\x60xml\n' + marker + '\n\x60\x60\x60']) {
      assert.equal(parse(text), null)
      assert.equal(strip(text), text)
      assert.ok(parse(text + '\n' + marker))
      assert.equal(strip(text + '\n' + marker), text)
    }
  })

  test(`nested and CR-only fences keep ${name} examples inert without swallowing the real instruction`, () => {
    const sample = `<chill-vibe-${name}>sample</chill-vibe-${name}>`
    const actual = sample.replace('sample', 'real')
    for (const text of [
      '    ' + sample,
      '- ~~~xml\n  ' + sample + '\n  ~~~',
      '10. Example:\n    ~~~xml\n    ' + sample + '\n    ~~~',
      '> ~~~xml\n> ' + sample + '\n> ~~~',
      'Example:\r~~~xml\r' + sample + '\r~~~',
    ]) {
      assert.equal(parse(text), null, text)
      assert.equal(strip(text), text)
      assert.deepEqual(parse(text + '\n\n' + actual), parse(actual), text)
      assert.equal(strip(text + '\n\n' + actual), text)
    }
  })

  test(`cold ${name} marker processing is bounded on repeated unfinished lines and padding`, () => {
    coldParse(`
      import { parseAgentPendingMarker, stripAgentPendingMarkers } from './shared/agent-pending-marker.ts'
      import { parseConfidentCloseMarker, stripConfidentCloseMarkers } from './shared/confident-close-marker.ts'
    `, `
      const partial = 'before\\n' + '<chill-vibe-${name}>\\n'.repeat(18000) + 'after'
      assert.equal(${parse.name}(partial), null)
      const padded = 'text ' + ' '.repeat(60000) + 'kept'
      assert.equal(${strip.name}(padded + '\\n<chill-vibe-${name}>done</chill-vibe-${name}>'), padded)
    `)
  })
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

test('quoted tools and questions inside list and quote fences are data at every cut', () => {
  for (const [before, indent, eol] of [
    ['- ~~~xml', '  ', '\n'],
    ['> ~~~xml', '> ', '\r\n'],
    ['10. Example:\n    ~~~xml', '    ', '\n'],
    ['Example:\r~~~xml', '', '\r'],
  ] as const) {
    const example = [before, indent + toolXml, indent + questionXml, indent + '~~~'].join(eol)
    const input = example + eol + 'After.' + toolXml + ' Done.'
    const shown = example + eol + 'After. Done.'
    assert.equal(stripClaudeAskUserXmlBlocks(input), shown)
    checkCuts(input, shown, 1)
    assert.deepEqual(createClaudeStructuredOutputParser('en')({
      type: 'assistant', message: { id: 'm', content: [{ type: 'text', text: example }] },
    }), [])
  }
})

test('leaving a quoted or indented sample restores real tool handling without a closing fence', () => {
  for (const example of ['> ~~~xml\n> example\n', '\t~~~xml\n\texample\n', '    ~~~xml\n    example\n']) {
    const text = example + 'Outside.' + toolXml + 'kept'
    assert.equal(stripClaudeAskUserXmlBlocks(text), example + 'Outside.kept')
    checkCuts(text, example + 'Outside.kept', 1)
  }
})

test('a closing fence indented as code is not the end of an outer block', () => {
  for (const indent of ['    ', '\t']) {
    const sample = '~~~xml\n' + indent + '~~~\n<chill-vibe-confident-close>example</chill-vibe-confident-close>\n~~~'
    assert.equal(parseConfidentCloseMarker(sample), null)
    assert.equal(stripConfidentCloseMarkers(sample), sample)
    const text = '~~~xml\n' + indent + '~~~\n' + toolXml + '\n~~~'
    checkCuts(text, text, 0)
  }
})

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

test('tool arguments containing question XML are data, not interactive prompts or quotation context', () => {
  const visible = '说明。'
  const ask = questionXml.replace('Example?', 'Real?')
  for (const embedded of [questionXml, '`' + questionXml]) {
    const tool = '<invoke name="Write"><parameter name="content">' + embedded + '</parameter></invoke>'
    const parse = (text: string) => createClaudeStructuredOutputParser('en')({
      type: 'assistant', message: { id: 'm', content: [{ type: 'text', text }] },
    }).map(item => item.kind === 'ask-user' ? item.question : item.kind)
    assert.deepEqual(parse(visible + tool), [])
    assert.deepEqual(parse(visible + tool + ask), ['Real?'])
    assert.equal(stripClaudeAskUserXmlBlocks(visible + tool + ask), visible)
    checkCuts(visible + tool + ask, visible, 1)
  }
})

test('case-insensitive questions are replaced consistently across delivery modes', () => {
  const xml = questionXml.replaceAll('ask-user-question', 'ASK-User-Question')
  const text = '保留前文。' + xml + '保留后文。'
  const parse = createClaudeStructuredOutputParser('en')
  const activities = parse({ type: 'assistant', message: { id: 'm', content: [{ type: 'text', text }] } })
  assert.equal(activities[0]?.kind, 'ask-user')
  checkCuts(text, '保留前文。保留后文。', 0)
  assert.equal(stripClaudeAskUserXmlBlocks(text), '保留前文。保留后文。')
})

test('indented code examples and closing markers followed by prose are not commands', () => {
  for (const [name, parse, strip] of [
    ['pending', parseAgentPendingMarker, stripAgentPendingMarkers],
    ['confident-close', parseConfidentCloseMarker, stripConfidentCloseMarkers],
  ] as const) {
    const tag = '<chill-vibe-' + name + '>sample</chill-vibe-' + name + '>'
    for (const indent of ['    ', '\t']) {
      const example = 'Example:\n\n' + indent + tag
      assert.equal(parse(example), null)
      assert.equal(strip(example), example)
      assert.ok(parse(example + '\n\n' + tag))
      assert.equal(strip(example + '\n\n' + tag), example)
    }
  }
  const mention = 'Here:\n<chill-vibe-confident-close>sample</chill-vibe-confident-close> is an example.'
  assert.equal(stripConfidentCloseMarkers(mention), mention)
  const split = '<chill-vibe-confident-close>\nnot a standalone marker\n</chill-vibe-confident-close>'
  assert.equal(parseConfidentCloseMarker(split), null)
  assert.equal(stripConfidentCloseMarkers(split), split)
})

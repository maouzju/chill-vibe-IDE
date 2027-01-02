import assert from 'node:assert/strict'
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, test } from 'node:test'
import { pathToFileURL } from 'node:url'
import * as React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

import { createMessage } from '../shared/default-state.ts'
import { openMessageLocalLink } from '../src/api.ts'
import { resolveMessageLinkAction } from '../src/components/message-file-reference.ts'
import {
  getStreamingLabel,
  handleMessageLinkClick,
  isLocalMessageLinkHref,
  renderMarkdown,
} from '../src/components/chat-card-rendering.tsx'
import {
  openMessageLocalHtmlLink,
  resolveMessageLocalLinkTarget,
  revealMessageLocalLinkTarget,
} from '../electron/message-local-link.ts'

type ElectronBridgeWindow = Window & typeof globalThis & {
  electronAPI?: {
    openMessageLocalLink?: (href: string, workspacePath?: string, openInBrowser?: boolean) => Promise<void>
    openExternalLink?: (href: string) => Promise<void>
  }
}

const originalWindow = Object.getOwnPropertyDescriptor(globalThis, 'window')

;(globalThis as typeof globalThis & { React: typeof React }).React = React

const restoreGlobals = () => {
  if (originalWindow) {
    Object.defineProperty(globalThis, 'window', originalWindow)
  } else {
    Reflect.deleteProperty(globalThis, 'window')
  }
}

const setWindow = (value: ElectronBridgeWindow | undefined) => {
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    writable: true,
    value: value as unknown,
  })
}

beforeEach(() => {
  setWindow(undefined)
})

afterEach(() => {
  restoreGlobals()
})

test('classifies workspace file links as local message links', () => {
  assert.equal(isLocalMessageLinkHref('dist/release-20260410-234915'), true)
  assert.equal(isLocalMessageLinkHref('win-unpacked'), true)
  assert.equal(isLocalMessageLinkHref('Chill Vibe-0.1.0-win.zip'), true)
  assert.equal(isLocalMessageLinkHref('D:/Git/chill-vibe/dist/release-20260410-234915'), true)
  assert.equal(isLocalMessageLinkHref('file:///D:/Git/chill-vibe/dist/release-20260410-234915'), true)
  assert.equal(isLocalMessageLinkHref('https://example.com/releases/latest'), false)
  assert.equal(isLocalMessageLinkHref('mailto:dev@example.com'), false)
  assert.equal(isLocalMessageLinkHref('#details'), false)
})

test('renders Windows backslash file destinations as local message links', () => {
  const targetPath = String.raw`D:\Git\example-wiki\example-wiki\docs\sample-note.md`
  const markup = renderToStaticMarkup(
    React.createElement(
      React.Fragment,
      null,
      renderMarkdown(
        `新文章已生成并写入：[sample-note.md](${targetPath})`,
        String.raw`D:\Git\example-wiki`,
      ),
    ),
  )

  const renderedHref = markup.match(/href="([^"]+)"/)?.[1]
  assert.equal(
    renderedHref ? decodeURIComponent(renderedHref) : renderedHref,
    'D:/Git/example-wiki/example-wiki/docs/sample-note.md',
  )
  assert.equal(
    resolveMessageLocalLinkTarget(renderedHref ?? '', String.raw`D:\Git\example-wiki`),
    path.win32.normalize(targetPath),
  )
  assert.doesNotMatch(markup, /href=""/)
  assert.doesNotMatch(markup, /target="_blank"/)
})

const renderChatLink = (markdown: string) => renderToStaticMarkup(
  React.createElement(React.Fragment, null, renderMarkdown(markdown, 'C:/Users/demo/文档')),
)

test('Windows paths with spaces stay clickable, including parentheses, titles and page anchors', () => {
  for (const markdown of [
    '[查看](C:/Users/demo/文档/审核 页面/关卡 (2).html?view=all#细节 "说明")',
    '[查看](C:\\Users\\demo\\文档\\审核 页面\\关卡 (2).html?view=all#细节 "说明")',
    '[查看][页]\n\n[页]: C:/Users/demo/文档/审核 页面/关卡 (2).html?view=all#细节 "说明"',
  ]) {
    const markup = renderChatLink(markdown)
    assert.equal(decodeURIComponent(markup.match(/href="([^"]+)"/)?.[1] ?? ''),
      'C:/Users/demo/文档/审核 页面/关卡 (2).html?view=all#细节')
    assert.match(markup, /title="说明"/)
  }
  const titled = renderChatLink('[查看](C:/Users/demo/notes/a.html (说明))')
  assert.match(titled, /href="C:\/Users\/demo\/notes\/a.html"/)
  assert.match(titled, /title="说明"/)
})

test('preserves literal Windows HTML filename hashes without changing anchors, examples or external URLs', () => {
  const markup = renderChatLink('[查看](C:/Users/demo/notes/card#2.html?view=all#details)')
  assert.match(markup, /href="C:\/Users\/demo\/notes\/card%232.html\?view=all#details"/)
  for (const link of ['C:/Users/demo/notes/card.html#next.html', 'C:/Users/demo/notes/launch.cmd#preview.html', 'https://example.com/card#2.html']) {
    assert.ok(renderChatLink('[查看](' + link + ')').includes('href="' + link + '"'))
  }
  assert.match(renderChatLink('`[查看](C:/Users/demo/notes/card #2.html)`'), /card #2\.html/)
})

test('a percent-encoded leading hash resolves as a local filename, while a literal hash starts a fragment', async (t) => {
  const workspace = await mkdtemp(path.join(tmpdir(), 'chill-vibe-html-'))
  t.after(() => rm(workspace, { recursive: true, force: true }))
  const file = path.join(workspace, '#清单.html')
  await writeFile(file, '')
  const opened: string[] = []
  await openMessageLocalHtmlLink('%23清单.html#section', workspace, {
    openExternal: async (url) => { opened.push(url) },
  })
  assert.deepEqual(opened, [pathToFileURL(await realpath(file)).href + '#section'])
  assert.equal(resolveMessageLocalLinkTarget('#清单.html', workspace), null)
})

test('file URLs resolve to the same filename for the browser and the file context menu', () => {
  const href = 'file:///C:/Users/demo/notes/100%25%20%232%2520.html#section'
  const action = resolveMessageLinkAction({ href, workspacePath: 'C:/Users/demo/notes', canOpenInEditor: true })
  assert.equal(action.kind, 'open-html')
  assert.equal(action.openPath, '100% #2%20.html')
  assert.equal(resolveMessageLocalLinkTarget(action.fileHref), path.win32.normalize('C:/Users/demo/notes/' + action.openPath))
})

test('leaves Windows-looking links inside Markdown code unchanged', () => {
  const codeLink = String.raw`[file](D:\Git\notes\draft.md)`
  const markup = renderToStaticMarkup(
    React.createElement(
      React.Fragment,
      null,
      renderMarkdown([
        '~~~md',
        codeLink,
        '~~~',
        '',
        `\`\`${codeLink}\`\``,
      ].join('\n')),
    ),
  )

  assert.equal(markup.match(/D:\\Git\\notes\\draft\.md/g)?.length, 2)
  assert.doesNotMatch(markup, /D:\/Git\/notes\/draft\.md/)
})

test('normalizes Windows destinations without changing link titles', () => {
  const render = (content: string) => renderToStaticMarkup(
    React.createElement(React.Fragment, null, renderMarkdown(content)),
  )

  const parenthesized = render(String.raw`[file](D:\Git\notes\draft(1).md)`)
  assert.equal(
    decodeURIComponent(parenthesized.match(/href="([^"]+)"/)?.[1] ?? ''),
    'D:/Git/notes/draft(1).md',
  )

  const titled = render(String.raw`[file](D:\Git\notes\draft.md "C:\title")`)
  assert.match(titled, /href="D:\/Git\/notes\/draft\.md"/)
  assert.match(titled, /title="C:\\title"/)

  const referenced = render([
    '[file][draft]',
    '',
    String.raw`[draft]: D:\Git\notes\draft.md`,
  ].join('\n'))
  assert.match(referenced, /href="D:\/Git\/notes\/draft\.md"/)
})

// Drive-letter workspaces always take the path.win32 branch in production,
// so the expected values must use path.win32 too or they diverge on Linux CI.
test('resolves relative message links against the active workspace', () => {
  assert.equal(
    resolveMessageLocalLinkTarget('dist/release-20260410-234915', 'D:/Git/chill-vibe'),
    path.win32.resolve('D:/Git/chill-vibe', 'dist/release-20260410-234915'),
  )
  assert.equal(
    resolveMessageLocalLinkTarget('win-unpacked', 'D:/Git/chill-vibe'),
    path.win32.resolve('D:/Git/chill-vibe', 'win-unpacked'),
  )
  assert.equal(
    resolveMessageLocalLinkTarget(
      'file:///D:/Git/chill-vibe/dist/release-20260410-234915',
      'D:/Git/chill-vibe',
    ),
    path.win32.resolve('D:/Git/chill-vibe', 'dist/release-20260410-234915'),
  )
  assert.equal(
    resolveMessageLocalLinkTarget('https://example.com/releases/latest', 'D:/Git/chill-vibe'),
    null,
  )
})

test('resolves slash-prefixed Windows file links and ignores line fragments', () => {
  assert.equal(
    resolveMessageLocalLinkTarget('/D:/Git/chill-vibe/AGENTS.md', 'D:/Git/chill-vibe'),
    path.win32.normalize('D:/Git/chill-vibe/AGENTS.md'),
  )
  assert.equal(
    resolveMessageLocalLinkTarget('/D:/Git/chill-vibe/AGENTS.md#L74', 'D:/Git/chill-vibe'),
    path.win32.normalize('D:/Git/chill-vibe/AGENTS.md'),
  )
  assert.equal(
    resolveMessageLocalLinkTarget('D:/Git/chill-vibe/report%23L12', 'D:/Git/chill-vibe'),
    path.win32.normalize('D:/Git/chill-vibe/report#L12'),
  )
  assert.equal(
    resolveMessageLocalLinkTarget('D:/Git/chill-vibe/report%23draft.md#L12', 'D:/Git/chill-vibe'),
    path.win32.normalize('D:/Git/chill-vibe/report#draft.md'),
  )
})

test('reveals local directories through the system file manager on Windows', async () => {
  const revealedPaths: string[] = []
  const openedPaths: string[] = []

  await revealMessageLocalLinkTarget('D:/Git/chill-vibe/wiki', {
    platform: 'win32',
    shellAdapter: {
      showItemInFolder: (targetPath) => {
        revealedPaths.push(targetPath)
      },
      openPath: async (targetPath) => {
        openedPaths.push(targetPath)
        return ''
      },
    },
    statPath: async () => ({
      isDirectory: () => true,
    }),
  })

  assert.deepEqual(revealedPaths, ['D:/Git/chill-vibe/wiki'])
  assert.deepEqual(openedPaths, [])
})

// 2026-12-08 ADE 口径：正文文本文件引用左键只吞掉默认跳转，不开编辑器 tab；
// 打开文件走右键菜单（data-open-file-path 已带好目标）。
test('swallows text file reference clicks without opening an editor tab', async () => {
  const openedFiles: Array<{ openPath: string; line?: number }> = []
  let prevented = 0

  const handled = await handleMessageLinkClick(
    {
      preventDefault: () => {
        prevented += 1
      },
    },
    'src/state.ts#L42',
    'D:/Git/chill-vibe',
    (openPath, options) => {
      openedFiles.push({ openPath, line: options?.line })
    },
  )

  assert.equal(handled, true)
  assert.equal(prevented, 1)
  assert.deepEqual(openedFiles, [])
})

test('routes local message link clicks through the Electron bridge', async () => {
  const opened: Array<{ href: string; workspacePath?: string }> = []
  let prevented = 0

  setWindow({
    electronAPI: {
      openMessageLocalLink: async (href, workspacePath) => {
        opened.push({ href, workspacePath })
      },
    },
  } as ElectronBridgeWindow)

  const handled = await handleMessageLinkClick(
    {
      preventDefault: () => {
        prevented += 1
      },
    },
    'dist/release-20260410-234915',
    'D:/Git/chill-vibe',
  )

  assert.equal(handled, true)
  assert.equal(prevented, 1)
  assert.deepEqual(opened, [
    {
      href: 'dist/release-20260410-234915',
      workspacePath: 'D:/Git/chill-vibe',
    },
  ])
})

test('opens the card review webpage directly and preserves its section', async () => {
  const workspacePath = 'D:/Git/game'
  const href = './TestResults/CaptainReview/index.html#icons'
  const opened: unknown[][] = []
  let prevented = 0
  setWindow({
    electronAPI: {
      openMessageLocalLink: async (...args) => { opened.push(args) },
    },
  } as ElectronBridgeWindow)

  const handled = await handleMessageLinkClick(
    { preventDefault: () => { prevented += 1 } },
    href,
    workspacePath,
    () => assert.fail('A webpage should not open an editor tab'),
  )
  assert.equal(handled, true)
  assert.equal(prevented, 1)
  assert.deepEqual(opened, [[href, workspacePath, true]])
  await handleMessageLinkClick({ preventDefault: () => undefined, altKey: true }, href, workspacePath)
  assert.deepEqual(opened[1], ['./TestResults/CaptainReview/index.html', workspacePath, undefined])
})

test('reveal preserves an already-resolved HTML filename containing a hash', () => {
  const file = path.resolve('index.html#draft.html')
  assert.equal(resolveMessageLocalLinkTarget(file), file)
})

test('opens a real HTML file with encoded separators and rejects non-pages before handing off', async (t) => {
  const directory = await mkdtemp(path.join(tmpdir(), 'chill-vibe-html-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const filename = 'draft #2.HTM'
  const file = path.join(directory, filename)
  await writeFile(file, '<h1 id="icons">Card review</h1>')
  await writeFile(path.join(directory, 'launch.cmd'), '')
  await mkdir(path.join(directory, 'directory.html'))
  const opened: string[] = []
  const shell = { openExternal: async (url: string) => { opened.push(url) } }

  await openMessageLocalHtmlLink('draft%20%232.HTM?mode=grid#icons', directory, shell)
  await openMessageLocalHtmlLink(`${pathToFileURL(file).href}#L9`, undefined, shell)
  const fileUrl = pathToFileURL(await realpath(file)).href
  assert.deepEqual(opened, [`${fileUrl}?mode=grid#icons`, `${fileUrl}#L9`])

  for (const href of ['launch.cmd#preview.html', 'directory.html', 'missing.html', 'https://example.com/index.html']) {
    await assert.rejects(openMessageLocalHtmlLink(href, directory, shell))
  }
  assert.equal(opened.length, 2)
})

test('relative browser links stay within the workspace and explicit local file URLs remain supported', async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), 'chill-vibe-html-workspace-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const workspace = path.join(root, 'project')
  await mkdir(workspace)
  const local = path.join(workspace, 'report.html')
  const neighboring = path.join(root, 'other-report.html')
  await writeFile(local, '')
  await writeFile(neighboring, '')
  const opened: string[] = []
  const shell = { openExternal: async (url: string) => { opened.push(url) } }

  await assert.rejects(openMessageLocalHtmlLink(path.relative(workspace, neighboring), workspace, shell))
  await assert.rejects(openMessageLocalHtmlLink('report.html', undefined, shell))
  assert.deepEqual(opened, [])
  await openMessageLocalHtmlLink('report.html#summary', workspace, shell)
  await openMessageLocalHtmlLink(`${pathToFileURL(neighboring).href}#summary`, workspace, shell)
  assert.deepEqual(opened, [
    `${pathToFileURL(await realpath(local)).href}#summary`,
    `${pathToFileURL(await realpath(neighboring)).href}#summary`,
  ])
})

test('leaves normal web links to the default anchor behavior', async () => {
  let prevented = 0

  const handled = await handleMessageLinkClick(
    {
      preventDefault: () => {
        prevented += 1
      },
    },
    'https://example.com/releases/latest',
    'D:/Git/chill-vibe',
  )

  assert.equal(handled, false)
  assert.equal(prevented, 0)
})

test('routes external message link clicks through the Electron bridge', async () => {
  const opened: string[] = []
  let prevented = 0

  setWindow({
    electronAPI: {
      openExternalLink: async (href) => {
        opened.push(href)
      },
    },
  } as ElectronBridgeWindow)

  const handled = await handleMessageLinkClick(
    {
      preventDefault: () => {
        prevented += 1
      },
    },
    'https://example.com/releases/latest',
    'D:/Git/chill-vibe',
  )

  assert.equal(handled, true)
  assert.equal(prevented, 1)
  assert.deepEqual(opened, ['https://example.com/releases/latest'])
})

test('openMessageLocalLink requires the Electron bridge', async () => {
  await assert.rejects(
    () => openMessageLocalLink('win-unpacked', 'D:/Git/chill-vibe'),
    /Electron desktop bridge is unavailable/,
  )
})

test('shows generic writing copy before the current turn emits new activity', () => {
  const messages = [
    createMessage('user', 'first turn'),
    createMessage('assistant', '', { kind: 'command', provider: 'codex', itemId: 'old', structuredData: '{}' }),
    createMessage('user', 'follow up'),
  ]

  assert.equal(getStreamingLabel(messages, 'zh-CN'), '生成中')
  assert.equal(getStreamingLabel(messages, 'en'), 'Writing')
})

test('uses only current-turn activity when choosing the streaming label', () => {
  const messages = [
    createMessage('user', 'first turn'),
    createMessage('assistant', '', { kind: 'command', provider: 'codex', itemId: 'old', structuredData: '{}' }),
    createMessage('user', 'follow up'),
    createMessage('assistant', 'drafting reply'),
  ]

  assert.equal(getStreamingLabel(messages, 'zh-CN'), '生成中')
  assert.equal(getStreamingLabel(messages, 'en'), 'Writing')
})

test('prefers current-turn structured activity over the generic writing placeholder', () => {
  const messages = [
    createMessage('user', 'first turn'),
    createMessage('assistant', '', { kind: 'command', provider: 'codex', itemId: 'old', structuredData: '{}' }),
    createMessage('user', 'follow up'),
    createMessage('assistant', '', { kind: 'reasoning', provider: 'codex', itemId: 'new', structuredData: '{}' }),
  ]

  assert.equal(getStreamingLabel(messages, 'zh-CN'), '思考中')
  assert.equal(getStreamingLabel(messages, 'en'), 'Thinking')
})

test('does not keep a completed command as the streaming label after the assistant reply', () => {
  const messages = [
    createMessage('user', 'run checks'),
    createMessage('assistant', '', {
      kind: 'command',
      provider: 'codex',
      itemId: 'done-command',
      structuredData: JSON.stringify({
        itemId: 'done-command',
        status: 'completed',
        command: 'pnpm test',
        output: 'ok',
        exitCode: 0,
      }),
    }),
    createMessage('assistant', 'All checks passed.'),
  ]

  assert.equal(getStreamingLabel(messages, 'zh-CN'), '生成中')
  assert.equal(getStreamingLabel(messages, 'en'), 'Writing')
})

test('keeps an in-progress command visible even when a parallel command completed later', () => {
  const messages = [
    createMessage('user', 'run checks'),
    createMessage('assistant', '', {
      kind: 'command',
      provider: 'codex',
      itemId: 'active-command',
      structuredData: JSON.stringify({
        itemId: 'active-command',
        status: 'in_progress',
        command: 'pnpm test',
        output: '',
        exitCode: null,
      }),
    }),
    createMessage('assistant', '', {
      kind: 'command',
      provider: 'codex',
      itemId: 'done-command',
      structuredData: JSON.stringify({
        itemId: 'done-command',
        status: 'completed',
        command: 'pnpm lint',
        output: 'ok',
        exitCode: 0,
      }),
    }),
  ]

  assert.equal(getStreamingLabel(messages, 'zh-CN'), '执行命令中')
  assert.equal(getStreamingLabel(messages, 'en'), 'Running command')
})

test('treats a legacy status-less empty activity as active, but plain output takes precedence', () => {
  const activeLegacy = [
    createMessage('user', 'legacy turn'),
    createMessage('assistant', '', {
      kind: 'command',
      provider: 'codex',
      itemId: 'legacy-command',
      structuredData: '{}',
    }),
  ]
  assert.equal(getStreamingLabel(activeLegacy, 'en'), 'Running command')

  const finishedLegacy = [...activeLegacy, createMessage('assistant', 'Finished.')]
  assert.equal(getStreamingLabel(finishedLegacy, 'en'), 'Writing')
})

for (const status of ['completed', 'failed', 'declined']) {
  test(`does not advertise a ${status} command as running without a following reply`, () => {
    const messages = [
      createMessage('user', 'run checks'),
      createMessage('assistant', '', {
        kind: 'command',
        provider: 'codex',
        itemId: 'command',
        structuredData: JSON.stringify({ itemId: 'command', status }),
      }),
    ]

    assert.equal(getStreamingLabel(messages, 'zh-CN'), '生成中')
    assert.equal(getStreamingLabel(messages, 'en'), 'Writing')
  })
}

test('does not revive legacy activity when the latest activity is already completed', () => {
  const messages = [
    createMessage('user', 'run checks'),
    createMessage('assistant', '', {
      kind: 'reasoning',
      provider: 'codex',
      structuredData: '{}',
    }),
    createMessage('assistant', '', {
      kind: 'command',
      provider: 'codex',
      structuredData: JSON.stringify({ itemId: 'command', status: 'completed' }),
    }),
  ]

  assert.equal(getStreamingLabel(messages, 'en'), 'Writing')
})

test('keeps explicit in-progress work visible after assistant commentary', () => {
  const messages = [
    createMessage('user', 'run checks'),
    createMessage('assistant', '', {
      kind: 'command',
      provider: 'codex',
      structuredData: JSON.stringify({ itemId: 'command', status: 'in_progress' }),
    }),
    createMessage('assistant', 'The long-running check is still in progress.'),
  ]

  assert.equal(getStreamingLabel(messages, 'en'), 'Running command')
})

test('uses reasoning status without reviving an explicitly completed thought', () => {
  const reasoning = (status: string) => createMessage('assistant', '', {
    kind: 'reasoning',
    provider: 'claude',
    structuredData: JSON.stringify({ itemId: 'reasoning', status, text: 'Checking the result' }),
  })

  assert.equal(getStreamingLabel([reasoning('in_progress')], 'en'), 'Thinking')
  assert.equal(getStreamingLabel([reasoning('completed')], 'en'), 'Writing')
})

test('keeps active agents and unanswered questions distinct from completed command payloads', () => {
  const messages = [
    createMessage('assistant', '', {
      kind: 'agents',
      provider: 'codex',
      structuredData: JSON.stringify({
        itemId: 'agents',
        status: 'completed',
        view: 'status',
        agents: [{ threadId: 'child', status: 'running' }],
      }),
    }),
  ]

  assert.equal(getStreamingLabel(messages, 'en'), 'Coordinating agents')
  assert.equal(getStreamingLabel([
    createMessage('assistant', '', {
      kind: 'ask-user',
      provider: 'claude',
      structuredData: JSON.stringify({
        itemId: 'question',
        status: 'completed',
        question: 'Continue?',
        options: [{ label: 'Yes', description: '' }],
      }),
    }),
  ], 'en'), 'Waiting for input')
})

test('uses the live agent status snapshot instead of a later historical tool-call snapshot', () => {
  const statusSnapshot = (status: string) => createMessage('assistant', '', {
    kind: 'agents',
    provider: 'codex',
    structuredData: JSON.stringify({
      itemId: 'agent-status:root',
      status: 'completed',
      view: 'status',
      agents: [{ threadId: 'child', status }],
    }),
  })
  const toolCallSnapshot = (status: string) => createMessage('assistant', '', {
    kind: 'agents',
    provider: 'codex',
    structuredData: JSON.stringify({
      itemId: 'agent-call',
      status: 'completed',
      view: 'toolCall',
      tool: 'wait',
      callStatus: 'completed',
      agents: [{ threadId: 'child', status }],
    }),
  })

  assert.equal(getStreamingLabel([
    statusSnapshot('completed'),
    toolCallSnapshot('running'),
  ], 'en'), 'Writing')
  assert.equal(getStreamingLabel([
    statusSnapshot('running'),
    toolCallSnapshot('completed'),
  ], 'en'), 'Coordinating agents')
})

test('Windows sends local HTML directly to the default browser, including encoded names and anchors', async (t) => {
  const directory = await mkdtemp(path.join(tmpdir(), 'chill-vibe-html-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const file = path.join(directory, '预览 #2.html')
  await writeFile(file, '<h1 id="details">Details</h1>')
  const fileUrl = pathToFileURL(await realpath(file)).href
  const opened: string[] = []
  const windows = {
    openExternal: async () => { throw new Error('Failed to open: (0x2)') },
    openBrowser: async (url: string) => { opened.push(url) },
    openPath: async () => { throw new Error('unexpected fallback') },
  }

  await openMessageLocalHtmlLink('预览%20%232.html', directory, windows)
  await openMessageLocalHtmlLink(fileUrl + '?view=1&sort=2#details', undefined, windows)
  await assert.rejects(openMessageLocalHtmlLink('missing.html', directory, windows))
  assert.deepEqual(opened, [fileUrl, fileUrl + '?view=1&sort=2#details'])
})

test('Windows fallback uses the real path only for plain HTML and surfaces launch errors', async (t) => {
  const directory = await mkdtemp(path.join(tmpdir(), 'chill-vibe-html-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const file = path.join(directory, '页面.html')
  await writeFile(file, '')
  const paths: string[] = []
  const windows = {
    openExternal: async () => { throw new Error('Failed to open: (0x2)') },
    openBrowser: async () => { throw new Error('browser unavailable') },
    openPath: async (target: string) => { paths.push(target); return '' },
  }
  await openMessageLocalHtmlLink(file, undefined, windows)
  await assert.rejects(openMessageLocalHtmlLink(file + '#details', undefined, windows), /browser unavailable/)
  assert.deepEqual(paths, [await realpath(file)])
  await assert.rejects(openMessageLocalHtmlLink(file, undefined, {
    ...windows, openPath: async () => 'no association',
  }), /no association/)
})

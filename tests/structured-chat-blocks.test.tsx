import assert from 'node:assert/strict'
import test from 'node:test'
import * as React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

import { createDefaultBrainstormState } from '../shared/brainstorm.ts'
import type { ChatCard as ChatCardModel, ImageAttachment } from '../shared/schema.ts'
import { defaultSystemPrompt } from '../shared/system-prompt.ts'
import { ChatCard } from '../src/components/ChatCard.tsx'
import {
  cleanCommandDisplay,
  getStructuredLabels,
  summarizeCommandDisplay,
} from '../src/components/chat-card-rendering.tsx'
import { StructuredAgentsCard, StructuredToolCard } from '../src/components/StructuredBlocks.tsx'
import { buildSubagentDetailRows } from '../src/components/subagent-detail.ts'
import { getStructuredToolGroupRenderWindow } from '../src/components/structured-tool-group-window.ts'
import { buildRenderableMessages, parseStructuredAgentsMessage, parseStructuredToolMessage } from '../src/components/chat-card-parsing.ts'

;(globalThis as typeof globalThis & { React: typeof React }).React = React

const createCard = (): ChatCardModel => ({
  id: 'card-1',
  title: 'Feature Chat',
  status: 'streaming',
  size: 560,
  provider: 'codex',
  model: 'gpt-5.5',
  reasoningEffort: 'medium',
  thinkingEnabled: true,
  planMode: false,
  autoUrgeActive: false,
  autoUrgeProfileId: 'auto-urge-default',
  collapsed: false,
  unread: false,
  draft: '',
  draftAttachments: [],
  queuedSends: [],
  stickyNote: '',
  brainstorm: createDefaultBrainstormState(),
  providerSessions: {},
  messages: [
    {
      id: 'msg-a',
      role: 'assistant',
      content: 'I checked the project entrypoints first.',
      createdAt: '2026-04-05T12:00:00.000Z',
      meta: {
        provider: 'codex',
      },
    },
    {
      id: 'cmd-1',
      role: 'assistant',
      content: '',
      createdAt: '2026-04-05T12:00:02.000Z',
      meta: {
        kind: 'command',
        provider: 'codex',
        structuredData: JSON.stringify({
          itemId: 'item_1',
          status: 'completed',
          command: 'pnpm test',
          output: '2 passed',
          exitCode: 0,
        }),
      },
    },
    {
      id: 'cmd-2',
      role: 'assistant',
      content: '',
      createdAt: '2026-04-05T12:00:03.000Z',
      meta: {
        kind: 'command',
        provider: 'codex',
        structuredData: JSON.stringify({
          itemId: 'item_2',
          status: 'completed',
          command: 'pnpm build',
          output: 'done',
          exitCode: 0,
        }),
      },
    },
    {
      id: 'reasoning-1',
      role: 'assistant',
      content: '',
      createdAt: '2026-04-05T12:00:04.000Z',
      meta: {
        kind: 'reasoning',
        provider: 'codex',
        structuredData: JSON.stringify({
          itemId: 'item_3',
          status: 'completed',
          text: '**Planning**\n\nCheck the renderer bridge next.',
        }),
      },
    },
  ],
})

const createClaudeToolCard = (): ChatCardModel => ({
  id: 'card-2',
  title: 'Review Chat',
  status: 'idle',
  size: 560,
  provider: 'claude',
  model: 'claude-opus-4-7',
  reasoningEffort: 'medium',
  thinkingEnabled: true,
  planMode: false,
  autoUrgeActive: false,
  autoUrgeProfileId: 'auto-urge-default',
  collapsed: false,
  unread: false,
  draft: '',
  draftAttachments: [],
  queuedSends: [],
  stickyNote: '',
  brainstorm: createDefaultBrainstormState(),
  providerSessions: {},
  messages: [
    {
      id: 'tool-1',
      role: 'assistant',
      content: '',
      createdAt: '2026-04-05T12:01:00.000Z',
      meta: {
        kind: 'tool',
        provider: 'claude',
        structuredData: JSON.stringify({
          itemId: 'toolu_read',
          status: 'completed',
          toolName: 'Read',
          summary: 'Read App.tsx',
          toolInput: {
            file_path: 'src/App.tsx',
            offset: '471',
            limit: '50',
          },
        }),
      },
    },
  ],
})

const createEditedFilesCard = (): ChatCardModel => ({
  id: 'card-3',
  title: 'Edit Chat',
  status: 'idle',
  size: 560,
  provider: 'codex',
  model: 'gpt-5.5',
  reasoningEffort: 'medium',
  thinkingEnabled: true,
  planMode: false,
  autoUrgeActive: false,
  autoUrgeProfileId: 'auto-urge-default',
  collapsed: false,
  unread: false,
  draft: '',
  draftAttachments: [],
  queuedSends: [],
  stickyNote: '',
  brainstorm: createDefaultBrainstormState(),
  providerSessions: {},
  messages: [
    {
      id: 'edits-1',
      role: 'assistant',
      content: '',
      createdAt: '2026-04-05T12:02:00.000Z',
      meta: {
        kind: 'edits',
        provider: 'codex',
        structuredData: JSON.stringify({
          itemId: 'workspace_edits',
          status: 'completed',
          files: [
            {
              path: 'shared/schema.ts',
              kind: 'modified',
              addedLines: 11,
              removedLines: 1,
              patch: '@@ -8,1 +8,1 @@\n-export const oldLine = true\n+export const newLine = true',
            },
          ],
        }),
      },
    },
  ],
})

const createChangesSummaryCard = (): ChatCardModel => ({
  id: 'card-5',
  title: 'Summary Chat',
  status: 'idle',
  size: 560,
  provider: 'codex',
  model: 'gpt-5.5',
  reasoningEffort: 'medium',
  thinkingEnabled: true,
  planMode: false,
  autoUrgeActive: false,
  autoUrgeProfileId: 'auto-urge-default',
  collapsed: false,
  unread: false,
  draft: '',
  draftAttachments: [],
  queuedSends: [],
  stickyNote: '',
  brainstorm: createDefaultBrainstormState(),
  providerSessions: {},
  messages: [
    {
      id: 'summary-1',
      role: 'assistant',
      content: '',
      createdAt: '2026-04-05T12:02:30.000Z',
      meta: {
        kind: 'changes-summary',
        provider: 'codex',
        structuredData: JSON.stringify([
          {
            path: 'D:/Git/chill-vibe/docs/release-notes.md',
            addedLines: 0,
            removedLines: 57,
          },
        ]),
      },
    },
  ],
})

const createTodoCard = (): ChatCardModel => ({
  id: 'card-4',
  title: 'Task Chat',
  status: 'streaming',
  size: 560,
  provider: 'claude',
  model: 'claude-opus-4-7',
  reasoningEffort: 'medium',
  thinkingEnabled: true,
  planMode: false,
  autoUrgeActive: false,
  autoUrgeProfileId: 'auto-urge-default',
  collapsed: false,
  unread: false,
  draft: '',
  draftAttachments: [],
  queuedSends: [],
  stickyNote: '',
  brainstorm: createDefaultBrainstormState(),
  providerSessions: {},
  messages: [
    {
      id: 'todo-1',
      role: 'assistant',
      content: '',
      createdAt: '2026-04-05T12:03:00.000Z',
      meta: {
        kind: 'todo',
        provider: 'claude',
        structuredData: JSON.stringify({
          itemId: 'todo_update',
          status: 'completed',
          items: [
            {
              id: 'task-1',
              content: 'Inspect the activity pipeline',
              status: 'completed',
            },
            {
              id: 'task-2',
              content: 'Render the VS Code-like task list',
              activeForm: 'Rendering the VS Code-like task list',
              status: 'in_progress',
              priority: 'high',
            },
            {
              id: 'task-3',
              content: 'Verify both themes',
              status: 'pending',
            },
          ],
        }),
      },
    },
  ],
})

const renderCard = (
  card: ChatCardModel,
  {
    onForkConversation,
    onOpenFile,
  }: {
    onForkConversation?: (messageId: string) => void
    onOpenFile?: (relativePath: string) => void
  } = {},
) =>
  renderToStaticMarkup(
    <ChatCard
      card={card}
      providerReady={true}
      workspacePath="d:\\Git\\chill-vibe"
      language="en"
      systemPrompt={defaultSystemPrompt}
      modelPromptRules={[]}
      crossProviderSkillReuseEnabled={true}
      musicAlbumCoverEnabled={false}
      weatherCity=""
      gitAgentModel="gpt-5.5 low"
      brainstormRequestModel="gpt-5.5"
      availableQuickToolModels={[]}
      autoUrgeEnabled={false}
      globalUrgeActive={false}
      globalUrgeProfileId="auto-urge-default"
      autoUrgeMessage=""
      autoUrgeSuccessKeyword=""
      onSetAutoUrgeEnabled={() => undefined}
      onRemove={() => undefined}
      onSend={async (_prompt: string, _attachments: ImageAttachment[]) => undefined}
      onStop={async () => undefined}
      onDraftChange={() => undefined}
      onChangeModel={() => undefined}
      onChangeReasoningEffort={() => undefined}
      onTogglePlanMode={() => undefined}
      onToggleThinking={() => undefined}
      onToggleCollapsed={() => undefined}
      onMarkRead={() => undefined}
      onStickyNoteChange={() => undefined}
      onPatchCard={() => undefined}
      onChangeTitle={() => undefined}
      onOpenFile={onOpenFile}
      onForkConversation={onForkConversation}
      isRestored={false}
    />,
  )

const createLongCommandCard = (commandCount = 300): ChatCardModel => {
  const card = createCard()
  card.messages = [
    {
      id: 'long-run-user',
      role: 'user',
      content: 'Run the long task.',
      createdAt: '2026-07-16T00:00:00.000Z',
    },
    ...Array.from({ length: commandCount }, (_, index) => ({
      id: `long-run-command-${index}`,
      role: 'assistant' as const,
      content: '',
      createdAt: new Date(index + 1).toISOString(),
      meta: {
        kind: 'command' as const,
        provider: 'codex' as const,
        structuredData: JSON.stringify({
          itemId: `long-run-command-${index}`,
          status: index === commandCount - 1 ? 'in_progress' : 'completed',
          command: `echo command-${index}`,
          output: '',
          exitCode: index === commandCount - 1 ? null : 0,
        }),
      },
    })),
  ]
  return card
}

test('renders inline structured command summaries and reasoning blocks', () => {
  const markup = renderCard(createCard())

  assert.match(markup, /Package script/)
  assert.match(markup, /pnpm test/)
  assert.match(markup, /pnpm build/)
  assert.match(markup, /structured-command-inline-row/)
  assert.match(markup, /Thinking/)
  assert.match(markup, /Check the renderer bridge next/)
})

test('renders reasoning previews without raw markdown markers', () => {
  const markup = renderCard(createCard())

  assert.doesNotMatch(markup, /\*\*Planning\*\*/)
  assert.match(markup, /Planning/)
  assert.match(markup, /Check the renderer bridge next/)
})

test('hides exit code 0 (success) from command blocks', () => {
  const markup = renderCard(createCard())

  assert.doesNotMatch(markup, /Exit code 0/)
  assert.doesNotMatch(markup, /structured-command-exit/)
})

test('shows non-zero exit code for failed commands', () => {
  const card = createCard()
  card.messages[1] = {
    ...card.messages[1],
    meta: {
      ...card.messages[1].meta,
      structuredData: JSON.stringify({
        itemId: 'item_1',
        status: 'in_progress',
        command: 'pnpm test',
        output: '1 failed',
        exitCode: 1,
      }),
    },
  }

  const markup = renderCard(card)

  assert.match(markup, /Exit code 1/)
})

test('shows a running indicator on an in-progress command card', () => {
  const card = createCard()
  card.messages[1] = {
    ...card.messages[1],
    meta: {
      ...card.messages[1].meta,
      structuredData: JSON.stringify({
        itemId: 'item_1',
        status: 'in_progress',
        command: 'pnpm test:full',
        output: '',
        exitCode: null,
      }),
    },
  }

  const markup = renderCard(card)

  assert.match(markup, /structured-command-running-indicator/)
})

test('does not show a running indicator on a completed command card', () => {
  // createCard()'s first command (item_1) is already completed with exit 0.
  const markup = renderCard(createCard())

  assert.doesNotMatch(markup, /structured-command-running-indicator/)
})

test('renders failed command details without a running indicator', () => {
  const card = createCard()
  card.messages[1] = {
    ...card.messages[1],
    meta: {
      ...card.messages[1].meta,
      structuredData: JSON.stringify({
        itemId: 'item_1',
        status: 'failed',
        command: 'pnpm test',
        output: '1 test failed',
        exitCode: 1,
      }),
    },
  }

  const markup = renderCard(card)

  assert.match(markup, /pnpm test/)
  assert.match(markup, /Exit code 1/)
  assert.doesNotMatch(markup, /structured-command-running-indicator/)
})

test('strips shell wrapper from command display', () => {
  assert.equal(
    cleanCommandDisplay(
      '"C:\\\\WINDOWS\\\\System32\\\\WindowsPowerShell\\\\v1.0\\\\powershell.exe" -Command \'Get-ChildItem -Force\'',
    ),
    'Get-ChildItem -Force',
  )
})

test('renders command type summaries inline while suppressing verbose command output', () => {
  const card = createCard()
  card.messages[1] = {
    ...card.messages[1],
    meta: {
      ...card.messages[1].meta,
      structuredData: JSON.stringify({
        itemId: 'item_1',
        status: 'completed',
        command: 'git status --short',
        output: 'M src/App.tsx',
        exitCode: 0,
      }),
    },
  }
  card.messages[2] = {
    ...card.messages[2],
    meta: {
      ...card.messages[2].meta,
      structuredData: JSON.stringify({
        itemId: 'item_2',
        status: 'completed',
        command: 'Get-Content C:\\Users\\demo\\.codex\\skills\\chill-vibe-full-regression\\SKILL.md',
        output: 'name: chill-vibe-full-regression',
        exitCode: 0,
      }),
    },
  }

  const markup = renderCard(card)

  assert.match(markup, /Git command/)
  assert.match(markup, /Read file/)
  assert.match(markup, /git status --short/)
  assert.match(markup, /Get-Content C:\\Users\\demo\\\.codex\\skills\\chill-vibe-full-regression\\SKILL\.md/)
  assert.doesNotMatch(markup, /name: chill-vibe-full-regression/)
})

test('summarizes grep-style commands as text search like VS Code', () => {
  assert.equal(
    summarizeCommandDisplay(
      'grep -r "export.*memo\\|React\\.memo" /d/Git/chill-vibe/src/components --include="*.tsx" | head -10',
      'en',
    ),
    'Search text',
  )

  assert.equal(
    summarizeCommandDisplay(
      'grep -r "export.*memo\\|React\\.memo" /d/Git/chill-vibe/src/components --include="*.tsx" | head -10',
      'zh-CN',
    ),
    '搜索文本',
  )
})

test('keeps rg --files summarized as file search', () => {
  assert.equal(summarizeCommandDisplay('rg --files src/components', 'en'), 'Search files')
  assert.equal(summarizeCommandDisplay('rg --files src/components', 'zh-CN'), '搜索文件')
})

test('summarizes multi-statement PowerShell file reads by the dominant command', () => {
  const command = '$content = Get-Content -Path src/components/ChatCard.tsx; $content[1638..1698]'

  assert.equal(summarizeCommandDisplay(command, 'en'), 'Read file')
  assert.equal(summarizeCommandDisplay(command, 'zh-CN'), '读取文件')
})

test('renders structured Claude tool blocks', () => {
  const markup = renderCard(createClaudeToolCard())

  assert.match(markup, />Read</)
  assert.match(markup, /Read App\.tsx \(lines 471-520\)/)
})

test('skill tool cards are expandable so the SKILL.md file can be opened', () => {
  const data = parseStructuredToolMessage({
    id: 'skill-1',
    role: 'assistant',
    content: '',
    createdAt: '2026-12-26T00:00:00.000Z',
    meta: {
      kind: 'tool',
      provider: 'claude',
      structuredData: JSON.stringify({
        itemId: 'toolu_skill',
        status: 'completed',
        toolName: 'Skill',
        summary: '调用技能: predict-needs',
        toolInput: { skill: 'predict-needs' },
      }),
    },
  } as ChatCardModel['messages'][number])

  assert.ok(data, 'expected a structured tool message')
  const markup = renderToStaticMarkup(
    <StructuredToolCard
      language="zh-CN"
      data={data}
      workspacePath="D:/Git/chill-vibe"
      onOpenFile={() => undefined}
      skillPaths={{ 'predict-needs': 'C:/Users/demo/.claude/skills/predict-needs/SKILL.md' }}
    />,
  )

  assert.doesNotMatch(markup, /no-expand/)
  assert.match(markup, /调用技能: predict-needs/)
})

test('does not append a second line range when the server summary already carries one', () => {
  // 2026-12-11：服务端摘要改成 `Read x, lines N-M` / `读取 x 第 N-M 行` 之后，前端
  // buildToolSummary 的旧判重串（全角括号 / `(lines `）匹配不上，会把行号再拼一遍，
  // 而且前端按 1-based、服务端按 0-based，两遍数字还差 1。
  for (const summary of ['Read App.tsx, lines 472-521', '读取 App.tsx 第 472-521 行']) {
    const card = createClaudeToolCard()
    card.messages[0].meta = {
      kind: 'tool',
      provider: 'claude',
      structuredData: JSON.stringify({
        itemId: 'toolu_read',
        status: 'completed',
        toolName: 'Read',
        summary,
        toolInput: {
          file_path: 'src/App.tsx',
          offset: '471',
          limit: '50',
        },
      }),
    }

    const markup = renderCard(card)

    assert.ok(markup.includes(summary), markup)
    assert.ok(!markup.includes('471-520'), markup)
  }
})

test('does not render fork actions for structured tool groups', () => {
  const markup = renderCard(createClaudeToolCard(), {
    onForkConversation: () => undefined,
  })

  assert.match(markup, /structured-command-group/)
  assert.doesNotMatch(markup, /message-fork-btn/)
})

test('windows long structured tool groups to the newest 20 items without mutating source data', () => {
  const items = Array.from({ length: 300 }, (_, index) => `item-${index}`)
  const original = [...items]

  const initial = getStructuredToolGroupRenderWindow(items)
  assert.equal(initial.hiddenItemCount, 280)
  assert.deepEqual(initial.visibleItems, items.slice(-20))

  const revealed = getStructuredToolGroupRenderWindow(items, 60)
  assert.equal(revealed.hiddenItemCount, 220)
  assert.deepEqual(revealed.visibleItems, items.slice(-80))

  const all = getStructuredToolGroupRenderWindow(items, Number.POSITIVE_INFINITY)
  assert.equal(all.hiddenItemCount, 0)
  assert.deepEqual(all.visibleItems, items)
  assert.deepEqual(items, original)
})

test('localizes structured group window copy for zh-CN', () => {
  const labels = getStructuredLabels('zh-CN')

  assert.equal(labels.olderActivityHidden(240), '\u5df2\u6536\u8d77\u8f83\u65e9\u7684 240 \u6761\u6d3b\u52a8')
  assert.equal(labels.revealOlderActivity(60), '\u518d\u663e\u793a 60 \u6761')
})

test('renders only the recent tail of a 300-command live group', () => {
  const markup = renderCard(createLongCommandCard())
  const renderedCommandCount = markup.match(/class="structured-command-inline /g)?.length ?? 0

  assert.equal(renderedCommandCount, 20)
  assert.match(markup, /280 earlier activities hidden/)
  assert.match(markup, /Show 60 earlier/)
  assert.match(markup, /echo command-299/)
  assert.doesNotMatch(markup, /echo command-0</)
})

test('renders tool card with toolInput details', () => {
  const card = createClaudeToolCard()
  card.messages[0] = {
    ...card.messages[0],
    meta: {
      kind: 'tool',
      provider: 'claude',
      structuredData: JSON.stringify({
        itemId: 'toolu_glob',
        status: 'completed',
        toolName: 'Glob',
        summary: 'Search files: **/*.ts',
        toolInput: { pattern: '**/*.ts', path: 'src/' },
      }),
    },
  }

  const markup = renderCard(card)

  assert.match(markup, />Glob</)
  assert.match(markup, /Search files/)
  assert.match(markup, /structured-tool-chevron/)
})

test('renders an expandable PowerShell tool card when only toolInput details are available', () => {
  const card = createClaudeToolCard()
  card.messages[0] = {
    ...card.messages[0],
    meta: {
      kind: 'tool',
      provider: 'claude',
      structuredData: JSON.stringify({
        itemId: 'toolu_pwsh',
        status: 'completed',
        toolName: 'PowerShell',
        summary: '使用工具: PowerShell',
        toolInput: { command: 'Get-ChildItem src', description: 'List files in src' },
      }),
    },
  }

  const markup = renderCard(card)

  assert.match(markup, />PowerShell</)
  assert.match(markup, /structured-tool-chevron/)
})

test('renders tool card without toolInput (backward compatible)', () => {
  const card = createClaudeToolCard()
  card.messages[0] = {
    ...card.messages[0],
    meta: {
      ...card.messages[0].meta,
      structuredData: JSON.stringify({
        itemId: 'toolu_read',
        status: 'completed',
        toolName: 'Read',
        summary: 'Read App.tsx',
      }),
    },
  }
  const markup = renderCard(card)

  assert.match(markup, />Read</)
  assert.match(markup, /Read App\.tsx/)
  assert.doesNotMatch(markup, /structured-tool-chevron/)
  assert.doesNotMatch(markup, /structured-tool-details/)
})

test('delegation tools show a readable action instead of repeating the MCP name', () => {
  for (const action of ['delegate', 'wait']) {
    const card = createClaudeToolCard()
    const name = 'mcp__chill_vibe_agents__' + action
    card.messages[0]!.meta!.structuredData = JSON.stringify({
      itemId: action, status: 'completed', toolName: name, summary: '使用工具: ' + name,
    })
    const markup = renderCard(card)
    assert.doesNotMatch(markup, /mcp__chill_vibe_agents__/)
    assert.match(markup, /Sub-agents/)
  }
})

test('hides generic Claude tool-call labels like call from the visible chat card', () => {
  const card = createClaudeToolCard()
  card.messages[0] = {
    ...card.messages[0],
    meta: {
      kind: 'tool',
      provider: 'claude',
      structuredData: JSON.stringify({
        itemId: 'toolu_generic_call',
        status: 'completed',
        toolName: 'call',
        summary: 'Read App.tsx',
        toolInput: {
          file_path: 'src/App.tsx',
        },
      }),
    },
  }

  const markup = renderCard(card)

  assert.doesNotMatch(markup, />call</)
  assert.match(markup, /Read App\.tsx/)
})


test('hides leaked Claude call marker bubbles with a trailing colon', () => {
  const card = createClaudeToolCard()
  card.messages = [
    {
      id: 'leaked-call-marker-colon',
      role: 'assistant',
      content: 'call:',
      createdAt: '2026-04-05T12:00:58.000Z',
      meta: {
        provider: 'claude',
      },
    },
    ...card.messages,
  ]

  const markup = renderCard(card)

  assert.doesNotMatch(markup, />call:</)
  assert.match(markup, /Used 1 tool/)
  assert.match(markup, /Read App\.tsx/)
})

test('hides leaked Claude call marker bubbles next to structured tool groups', () => {
  const card = createClaudeToolCard()
  card.messages = [
    {
      id: 'leaked-call-marker',
      role: 'assistant',
      content: 'call',
      createdAt: '2026-04-05T12:00:59.000Z',
      meta: {
        provider: 'claude',
      },
    },
    ...card.messages,
  ]

  const markup = renderCard(card)

  assert.doesNotMatch(markup, />call</)
  assert.match(markup, /Used 1 tool/)
  assert.match(markup, /Read App\.tsx/)
})

test('hides leaked Claude call marker lines inside assistant text bubbles', () => {
  const card = createClaudeToolCard()
  card.messages = [
    {
      id: 'assistant-with-call-lines',
      role: 'assistant',
      content: 'call\nEdit failed, retrying with PowerShell.\n\ncall\nNow checking the file.',
      createdAt: '2026-04-05T12:00:59.000Z',
      meta: {
        provider: 'claude',
      },
    },
  ]

  const markup = renderCard(card)

  assert.doesNotMatch(markup, />call</)
  assert.match(markup, /Edit failed, retrying with PowerShell/)
  assert.match(markup, /Now checking the file/)
})

test('renders structured edited-file diff blocks', () => {
  const markup = renderCard(createEditedFilesCard())

  // Header badge ("Edited files"), the "N files changed" summary, and the per-file
  // "Modified" kind chip were removed for a VSCode-style compact layout: just the
  // file name, +/- stats, and the clickable diff preview.
  assert.doesNotMatch(markup, /Edited files/)
  assert.doesNotMatch(markup, /structured-edits-header/)
  assert.doesNotMatch(markup, /structured-edits-kind/)
  assert.match(markup, /shared\/schema\.ts/)
  assert.match(markup, /\+11/)
  assert.match(markup, /-1/)
  assert.match(markup, /structured-inline-diff-row is-removed/)
  assert.match(markup, /structured-inline-diff-row is-added/)
  assert.match(markup, /export const newLine = true/)
})

test('renders an explanation instead of a blank diff preview when patch details are omitted', () => {
  const card = createEditedFilesCard()
  card.messages[0]!.meta!.structuredData = JSON.stringify({
    itemId: 'workspace_edits',
    status: 'completed',
    files: [
      {
        path: 'artifacts/large-output.bin',
        kind: 'untracked',
        addedLines: 0,
        removedLines: 0,
        patch: '',
        patchOmittedReason: 'file-too-large',
      },
    ],
  })

  const markup = renderCard(card)

  assert.match(markup, /large-output\.bin/)
  assert.match(markup, /Diff omitted because this file is too large/)
  assert.match(markup, /structured-edits-omitted/)
  assert.doesNotMatch(markup, /structured-preview-shell/)
})

test('renders streaming ask-user cards inside the normal chat shell', () => {
  const card = createCard()
  card.messages = [
    {
      id: 'user-ask-user',
      role: 'user',
      content: 'Please choose the next path.',
      createdAt: '2026-04-20T08:00:00.000Z',
    },
    {
      id: 'ask-user-1',
      role: 'assistant',
      content: '',
      createdAt: '2026-04-20T08:00:01.000Z',
      meta: {
        kind: 'ask-user',
        provider: 'codex',
        itemId: 'ask-user-1',
        structuredData: JSON.stringify({
          itemId: 'ask-user-1',
          kind: 'ask-user',
          status: 'completed',
          header: 'Need direction',
          question: 'Which approach should I take?',
          multiSelect: false,
          options: [
            { label: 'Fast path', description: 'Keep the current shape.' },
            { label: 'Safer refactor', description: 'Clean up first.' },
          ],
        }),
      },
    },
  ]

  const markup = renderCard(card)

  assert.match(markup, /class="card-shell[^"]*is-streaming/)
  assert.match(markup, /class="ask-user-card/)
  assert.match(markup, /Need direction/)
  assert.match(markup, /Which approach should I take\?/)
})

// 2026-12-08 ADE 口径：文件行左键不再开 tab，改成普通行 + data-open-file-path
// 交给右键菜单；按钮样式与 aria-label 一并消失。
test('renders right-clickable file rows for structured edited files when file opening is available', () => {
  const markup = renderCard(createEditedFilesCard(), {
    onOpenFile: () => undefined,
  })

  assert.match(markup, /structured-edits-summary/)
  assert.doesNotMatch(markup, /structured-edits-summary-button/)
  assert.match(markup, /data-open-file-path="shared\/schema\.ts"/)
})

test('renders right-clickable rows for absolute changes-summary paths inside the workspace', () => {
  const markup = renderCard(createChangesSummaryCard(), {
    onOpenFile: () => undefined,
  })

  assert.match(markup, /changes-summary-file/)
  assert.doesNotMatch(markup, /changes-summary-file-button/)
  assert.match(markup, /data-open-file-path="docs\/release-notes\.md"/)
})

test('renders right-clickable rows for changes-summary paths outside the workspace', () => {
  const card = createChangesSummaryCard()
  card.messages[0]!.meta!.structuredData = JSON.stringify([
    {
      path: 'C:\\Users\\demo\\.claude\\projects\\demo\\MEMORY.md',
      addedLines: 2,
      removedLines: 1,
    },
  ])

  const markup = renderCard(card, {
    onOpenFile: () => undefined,
  })

  assert.doesNotMatch(markup, /changes-summary-file-button/)
  assert.match(markup, /data-open-file-path="C:\/Users\/demo\/\.claude\/projects\/demo\/MEMORY\.md"/)
})

test('changes summary only folds past five files and counts hidden files without diffs', () => {
  const card = createChangesSummaryCard()
  const files = Array.from({ length: 5 }, (_, i) => ({
    path: `src/file-${i}.ts`,
    addedLines: 1,
    removedLines: 0,
  }))
  card.messages[0]!.meta!.structuredData = JSON.stringify(files)
  const short = renderCard(card)
  assert.match(short, /file-4\.ts/)
  assert.doesNotMatch(short, /changes-summary-toggle/)

  card.messages[0]!.meta!.structuredData = JSON.stringify([
    ...files,
    { path: 'large.bin', addedLines: 0, removedLines: 0, patchOmittedReason: 'file-too-large' },
  ])
  const long = renderCard(card)
  assert.match(long, /6 files changed · 1 without diff details/)
  assert.match(long, /Show 1 more file</)
  assert.doesNotMatch(long, /large\.bin/)
})

test('changes summary keeps filename-only edits without claiming zero changed lines', () => {
  const card = createChangesSummaryCard()
  card.messages[0]!.meta!.structuredData = JSON.stringify([
    {
      path: 'artifacts/large-output.bin',
      addedLines: 0,
      removedLines: 0,
      patchOmittedReason: 'file-too-large',
    },
  ])

  const markup = renderCard(card)

  assert.match(markup, /large-output\.bin/)
  assert.match(markup, /1 file changed · 1 without diff details/)
  assert.doesNotMatch(markup, /0 insertions/)
  assert.match(markup, /Diff omitted/)
})

// 2026-11-30：任务清单改为卡片底部的紧凑沉底面板，不再作为转录里的大卡。
test('renders the todo list as a compact docked panel below the transcript', () => {
  const markup = renderCard(createTodoCard())

  assert.doesNotMatch(markup, /structured-todo-card/)
  assert.match(markup, /data-testid="todo-dock"/)
  assert.match(markup, /aria-expanded="true"/)
  assert.match(markup, /Tasks/)
  assert.match(markup, />1\/3</)
  assert.match(markup, /Inspect the activity pipeline/)
  assert.match(markup, /Rendering the VS Code-like task list/)
  assert.match(markup, /Verify both themes/)
  assert.match(markup, /structured-todo-dock-item is-in_progress/)
  assert.match(markup, /structured-todo-dock-item is-pending/)
  assert.match(markup, /structured-todo-dock-item is-completed/)
  // 面板在转录之后、输入区之前。
  assert.ok(markup.indexOf('message-transcript-shell') < markup.indexOf('todo-dock'))
  assert.ok(markup.indexOf('todo-dock') < markup.indexOf('card-footer'))
})

test('renders Codex multi-agent activity as a compact agent list', () => {
  const card = createCard()
  card.status = 'idle'
  card.messages = [
    {
      id: 'agents-1',
      role: 'assistant',
      content: '',
      createdAt: '2026-05-15T08:00:00.000Z',
      meta: {
        kind: 'agents',
        provider: 'codex',
        structuredData: JSON.stringify({
          itemId: 'call-wait',
          kind: 'agents',
          status: 'completed',
          tool: 'wait',
          callStatus: 'completed',
          agents: [
            {
              threadId: 'thread-lorentz',
              nickname: 'Lorentz',
              role: 'explorer',
              status: 'completed',
              message: 'Done',
            },
            {
              threadId: 'thread-bernoulli',
              nickname: 'Bernoulli',
              role: 'explorer',
              status: 'completed',
              message: 'Done',
            },
            {
              threadId: 'thread-maxwell',
              nickname: 'Maxwell',
              role: 'explorer',
              status: 'running',
              message: null,
            },
          ],
        }),
      },
    },
  ]

  const summary = renderCard(card)
  assert.match(summary, /aria-expanded="false"/)
  assert.doesNotMatch(summary, /structured-agents-card/)
  assert.match(summary, /3 sub-agents/)
  const markup = renderToStaticMarkup(
    <StructuredAgentsCard language="en" data={parseStructuredAgentsMessage(card.messages[0]!)!} />,
  )
  assert.match(markup, /3 background agents/)
  assert.doesNotMatch(markup, /mention agents/)
  assert.match(markup, /Lorentz \[explorer\]/)
  assert.match(markup, /Bernoulli \[explorer\]/)
  assert.match(markup, /Maxwell \[explorer\]/)
  assert.match(markup, /Completed/)
  assert.match(markup, /Running/)
  assert.doesNotMatch(markup, />Open</)
})

const createEmptyAgentWaitCard = (overrides: Record<string, unknown> = {}) => {
  const card = createCard()
  card.status = 'idle'
  card.messages = [{
    id: 'agents-empty-wait',
    role: 'assistant',
    content: '',
    createdAt: '2026-09-06T12:00:00.000Z',
    meta: {
      kind: 'agents',
      provider: 'codex',
      structuredData: JSON.stringify({
        itemId: 'call-empty-wait',
        kind: 'agents',
        status: 'completed',
        tool: 'wait',
        callStatus: 'completed',
        agents: [],
        ...overrides,
      }),
    },
  }]
  return card
}

test('omits saved empty completed agent waits without leaving empty transcript rows', () => {
  for (const overrides of [
    {},
    { view: 'toolCall' },
    { prompt: '  \n ', model: '', reasoningEffort: null },
    { agents: [null, { threadId: '', status: 'completed' }] },
  ]) {
    const card = createEmptyAgentWaitCard(overrides)
    assert.equal(parseStructuredAgentsMessage(card.messages[0]!), null)
    assert.deepEqual(buildRenderableMessages(card.messages), [])
    assert.doesNotMatch(renderCard(card), /structured-agents-card|0 background agents/)
  }
})

test('keeps empty failed and running waits visible without claiming a zero-agent result', () => {
  for (const callStatus of ['failed', 'inProgress']) {
    const card = createEmptyAgentWaitCard({ callStatus })
    const markup = renderCard(card)
    assert.equal(buildRenderableMessages(card.messages).length, 1)
    assert.match(markup, callStatus === 'failed' ? /Failed/ : /In progress/)
    assert.doesNotMatch(markup, /structured-agents-card/)
    assert.doesNotMatch(markup, /0 background agents/)
  }
})

test('keeps meaningful empty agent waits and non-wait calls visible', () => {
  for (const overrides of [
    { prompt: 'The review timed out before an agent responded.' },
    { model: 'gpt-6-astra' },
    { reasoningEffort: 'high' },
    { tool: 'spawnAgent' },
    { tool: 'sendInput' },
    { tool: 'resumeAgent' },
    { tool: 'closeAgent' },
  ]) {
    const card = createEmptyAgentWaitCard(overrides)
    const markup = renderCard(card)
    assert.notEqual(parseStructuredAgentsMessage(card.messages[0]!), null)
    assert.match(markup, /Sub-agents/)
    assert.doesNotMatch(markup, /structured-agents-card|0 background agents|The review timed out/)
  }
})

test('renders the Codex live sub-agent status panel without unsupported controls', () => {
  const card = createCard()
  card.status = 'streaming'
  card.messages = [
    {
      id: 'agents-status',
      role: 'assistant',
      content: '',
      createdAt: '2026-07-23T08:00:00.000Z',
      meta: {
        kind: 'agents',
        provider: 'codex',
        structuredData: JSON.stringify({
          itemId: 'agent-status:root',
          kind: 'agents',
          status: 'completed',
          view: 'status',
          agents: [
            {
              threadId: 'thread-reviewer',
              path: '/root/reviewer',
              status: 'running',
              activity: [
                '$ pnpm test -p codex-tui',
                'Finished checking the focused TUI tests.',
              ],
            },
          ],
        }),
      },
    },
  ]

  const markup = renderCard(card)

  assert.match(markup, /Sub-agents running/)
  assert.match(markup, /\/root\/reviewer/)
  assert.match(markup, /\$ pnpm test -p codex-tui/)
  assert.match(markup, /Finished checking the focused TUI tests/)
  assert.doesNotMatch(markup, />Open</)
  assert.doesNotMatch(markup, /mention agents/)
})

test('keeps the Codex live sub-agent status quiet when nothing is running', () => {
  const card = createCard()
  card.messages = [
    {
      id: 'agents-status-empty',
      role: 'assistant',
      content: '',
      createdAt: '2026-07-23T08:00:00.000Z',
      meta: {
        kind: 'agents',
        provider: 'codex',
        structuredData: JSON.stringify({
          itemId: 'agent-status:root',
          kind: 'agents',
          status: 'completed',
          view: 'status',
          agents: [],
        }),
      },
    },
  ]

  const markup = renderCard(card)

  // 2026-09-10：没有运行中的子代理时沉底面板整个不渲染，也不再往转录里放空态卡。
  // 卡片本身仍要渲染出来，否则"整页空白"也会让下面两条 doesNotMatch 通过。
  assert.match(markup, /class="card-shell/)
  assert.doesNotMatch(markup, /subagent-dock/)
  assert.doesNotMatch(markup, /Sub-agents running/)
})

test('the live sub-agent status panel shows each agent model and reasoning effort when known', () => {
  const card = createCard()
  card.status = 'streaming'
  card.messages = [
    {
      id: 'agents-status-model',
      role: 'assistant',
      content: '',
      createdAt: '2026-09-21T08:00:00.000Z',
      meta: {
        kind: 'agents',
        provider: 'codex',
        structuredData: JSON.stringify({
          itemId: 'agent-status:root',
          kind: 'agents',
          status: 'completed',
          view: 'status',
          agents: [
            {
              threadId: 'thread-reviewer',
              path: '/root/reviewer',
              status: 'running',
              model: 'gpt-5.6-luna',
              reasoningEffort: 'medium',
              activity: ['Reviewing the diff.'],
            },
            {
              threadId: 'thread-tester',
              path: '/root/tester',
              status: 'running',
              model: 'claude-haiku-4-5-20251001',
              activity: ['Running tests.'],
            },
            {
              threadId: 'thread-legacy',
              path: '/root/legacy',
              status: 'running',
              activity: ['Old snapshot without model.'],
            },
          ],
        }),
      },
    },
  ]

  const markup = renderCard(card)

  // 徽章显示人类可读的型号名，而不是 CLI 内部 id（2026-11-24 用户截图：claude-fable-5×10 看不出是 5.2）。
  assert.match(markup, /structured-agent-model[^>]*>GPT-5\.6 Luna · medium</)
  assert.match(markup, /structured-agent-model[^>]*>Haiku 4\.5</)
  // 没有模型信息的老条目不渲染徽标，也不能出现 undefined。
  assert.equal((markup.match(/structured-agent-model/g) ?? []).length, 2)
  assert.doesNotMatch(markup, /undefined/)
})

test('renders child session launchers once even when the status snapshot has no active agents', () => {
  const markup = renderToStaticMarkup(
    <StructuredAgentsCard
      language="en"
      data={{ itemId: 'agent-status:done', status: 'completed', view: 'status', agents: [] }}
      childTabs={[{ id: 'child-a', title: 'Finished review' }]}
      onOpenChildTab={() => undefined}
    />,
  )

  assert.equal((markup.match(/class="structured-agent-launcher"/g) ?? []).length, 1)
  assert.match(markup, /Finished review/)
})

test('does not repeat child session launchers for each active agent row', () => {
  const markup = renderToStaticMarkup(
    <StructuredAgentsCard
      language="en"
      data={{
        itemId: 'agent-status:running',
        status: 'completed',
        view: 'status',
        agents: [
          { threadId: 'thread-a', status: 'running' },
          { threadId: 'thread-b', status: 'running' },
        ],
      }}
      childTabs={[{ id: 'child-a', title: 'Review' }, { id: 'child-b', title: 'Tests' }]}
      onOpenChildTab={() => undefined}
    />,
  )

  assert.equal((markup.match(/class="structured-agent-launcher"/g) ?? []).length, 2)
  assert.match(markup, /class="structured-agents-header structured-agents-header-toggle"/)
  assert.match(markup, /aria-expanded="true"/)
  assert.match(markup, /class="structured-agents-count">2</)
})

test('spawnAgent inline row does not freeze the call-time pendingInit chip', () => {
  const data = parseStructuredAgentsMessage({
    id: 'spawn',
    role: 'assistant',
    content: '',
    createdAt: '2026-10-01T02:43:00.000Z',
    meta: {
      kind: 'agents',
      provider: 'codex',
      structuredData: JSON.stringify({
        itemId: 'call_spawn',
        kind: 'agents',
        status: 'completed',
        tool: 'spawnAgent',
        callStatus: 'completed',
        agents: [{ threadId: '01a0f558-58fe', nickname: 'Sagan', status: 'pendingInit', message: null }],
      }),
    },
  })!
  const markup = renderToStaticMarkup(<StructuredAgentsCard language="zh-CN" data={data} />)
  assert.match(markup, /Sagan/)
  assert.doesNotMatch(markup, /待启动/)
})

test('status panel renders reconnecting sub-agents with localized label and retry detail', () => {
  const data = {
    itemId: 'agent-status:claude',
    status: 'completed' as const,
    view: 'status' as const,
    agents: [
      {
        threadId: 'a-1',
        nickname: 'Audit API routes',
        role: 'Explore',
        status: 'reconnecting' as const,
        activity: ['Reading routes.ts · Read', '断线续传 2/10 · 429 限流 · 4.0s 后重试', '⏳ 已运行 1分12秒'],
      },
    ],
  }
  const zhMarkup = renderToStaticMarkup(<StructuredAgentsCard language="zh-CN" data={data} />)
  assert.match(zhMarkup, /structured-agent-status is-reconnecting/)
  assert.match(zhMarkup, /断线续传/)
  assert.match(zhMarkup, /429 限流/)

  const enMarkup = renderToStaticMarkup(<StructuredAgentsCard language="en" data={data} />)
  assert.match(enMarkup, /structured-agent-status is-reconnecting/)
  assert.match(enMarkup, /Reconnecting/)
})

test('status panel shows batch return progress and the detached note, and keeps hover details off the row', () => {
  const data = parseStructuredAgentsMessage({
    id: 'batch',
    role: 'assistant',
    content: '',
    createdAt: '2026-12-03T08:00:00.000Z',
    meta: {
      kind: 'agents',
      provider: 'claude',
      structuredData: JSON.stringify({
        itemId: 'agent-status:claude',
        kind: 'agents',
        status: 'completed',
        view: 'status',
        batch: { total: 5, returned: 3, detached: true },
        agents: [{
          threadId: 'a-1',
          nickname: 'Audit API routes',
          role: 'Explore',
          model: 'claude-sonnet-5-5',
          status: 'running',
          startedAt: 1_000,
          usage: { totalTokens: 12_345, toolUses: 7, durationMs: 60_000 },
          retryCount: 2,
          activity: ['Reading routes.ts · Read · 7 tools · 1m0s'],
        }],
      }),
    },
  })!
  assert.deepEqual(data.batch, { total: 5, returned: 3, detached: true })
  assert.deepEqual(data.agents[0]?.usage, { totalTokens: 12_345, toolUses: 7, durationMs: 60_000 })
  assert.equal(data.agents[0]?.retryCount, 2)
  assert.equal(data.agents[0]?.startedAt, 1_000)

  const zh = renderToStaticMarkup(<StructuredAgentsCard language="zh-CN" data={data} />)
  assert.match(zh, /class="structured-agents-batch"[^>]*>已回来 3\/5</)
  assert.match(zh, /这批已转后台，全部结束后一次交回/)
  assert.doesNotMatch(zh, /12\.3k/, 'token 只在悬停气泡里，静态行不出现')

  const en = renderToStaticMarkup(<StructuredAgentsCard language="en" data={{ ...data, batch: { total: 5, returned: 3 } }} />)
  assert.match(en, /3\/5 back/)
  assert.doesNotMatch(en, /structured-agents-batch-note/)
})

test('settled sub-agent elapsed time freezes and old snapshots do not invent a duration', () => {
  const agent = { status: 'interrupted' as const, threadId: 'delegate:old', startedAt: 1000 }
  assert.deepEqual(buildSubagentDetailRows('en', agent, 500000), [])
  assert.deepEqual(buildSubagentDetailRows('en', { ...agent, usage: { durationMs: 4200 } }, 500000),
    [{ label: 'Elapsed', value: '4s' }])
})

test('sub-agent hover details list only the values that exist', () => {
  const zh = buildSubagentDetailRows('zh-CN', {
    threadId: 'a-1',
    status: 'running',
    model: 'claude-sonnet-5-5',
    reasoningEffort: 'high',
    startedAt: 1_000,
    usage: { totalTokens: 12_345, toolUses: 7 },
    retryCount: 2,
  }, 1_000 + 192_000)
  assert.deepEqual(zh.map((row) => row.label), ['已用 token', '工具调用', '耗时', '断线续传', '型号'])
  assert.equal(zh[0]?.value, '12.3k')
  assert.equal(zh[1]?.value, '7 次')
  assert.equal(zh[2]?.value, '3分12秒')
  assert.equal(zh[3]?.value, '2 次')
  assert.match(zh[4]?.value ?? '', /high$/)

  // Codex 拿不到逐个 agent 的用量：不写假数，只剩已有项。
  const codex = buildSubagentDetailRows('en', { threadId: 'c-1', status: 'running', model: 'gpt-6.2-astra' }, 0)
  assert.deepEqual(codex.map((row) => row.label), ['Model'])
  assert.deepEqual(buildSubagentDetailRows('en', { threadId: 'c-2', status: 'running' }, 0), [])
  assert.equal(buildSubagentDetailRows('en', { threadId: 'm', status: 'running', usage: { totalTokens: 2_500_000 } }, 0)[0]?.value, '2.5M')
})

test('a delivered message does not mark the recipient as completed', () => {
  const card = createEmptyAgentWaitCard({
    tool: 'sendInput', prompt: 'Check this', agents: [{ threadId: 'child', status: 'running' }],
  })
  const data = parseStructuredAgentsMessage(card.messages[0]!)!
  const html = renderToStaticMarkup(<StructuredAgentsCard language="en" data={data} />)
  assert.match(html, /Message sent to 1 sub-agent</)
  assert.doesNotMatch(html, /Completed/)
  assert.match(html, /Running/)
  const failed = renderToStaticMarkup(<StructuredAgentsCard language="en" data={{ ...data, callStatus: 'failed' }} />)
  assert.doesNotMatch(failed, /Message sent|Sent input/)
  assert.match(failed, /Failed/)
})

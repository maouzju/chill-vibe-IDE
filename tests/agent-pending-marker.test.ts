import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import {
  AGENT_PENDING_DEFAULT_MINUTES,
  AGENT_PENDING_MAX_MINUTES,
  AGENT_PENDING_MIN_MINUTES,
  buildAgentPendingCheckInPrompt,
  buildAgentPendingInstruction,
  isAgentDeclaredPending,
  parseAgentPendingMarker,
  planAgentPendingDeadlines,
  resolveAgentPendingCheckIn,
  stripAgentPendingMarkers,
} from '../shared/agent-pending-marker.ts'
import { createCard, createDefaultSettings } from '../shared/default-state.ts'
import { DEFAULT_CODEX_MODEL } from '../shared/models.ts'
import { chatCardSchema } from '../shared/schema.ts'
import type { AppState, ChatCard, ChatRequest } from '../shared/schema.ts'
import { defaultSystemPrompt } from '../shared/system-prompt.ts'
import { ideReducer, selectDockedColumnStatus } from '../src/state.ts'
import { isWakeTimerPeerBackgroundBusy } from '../src/components/wake-timer.ts'
import {
  buildClaudeArgs,
  buildCodexAppServerBaseInstructions,
  buildCodexArgs,
  buildGeminiSystemPrompt,
} from '../server/providers.ts'

const card = (id: string, overrides: Partial<ChatCard> = {}): ChatCard => ({
  ...createCard(`Card ${id}`, undefined, 'codex', DEFAULT_CODEX_MODEL),
  id,
  ...overrides,
})

const buildState = (cards: Record<string, ChatCard>): AppState => ({
  version: 1,
  updatedAt: '2026-11-27T00:00:00.000Z',
  settings: createDefaultSettings(),
  sessionHistory: [],
  stickyNoteArchive: {},
  automationBoards: {},
  columns: [
    {
      id: 'column-1',
      title: 'Workspace',
      provider: 'codex',
      workspacePath: 'repo/one',
      model: DEFAULT_CODEX_MODEL,
      width: undefined,
      layout: {
        type: 'pane',
        id: 'pane-1',
        tabs: Object.keys(cards),
        activeTabId: Object.keys(cards)[0] ?? '',
        tabHistory: Object.keys(cards),
      },
      cards,
    },
  ],
} as unknown as AppState)

describe('parseAgentPendingMarker', () => {
  it('reads the reason and minutes from the last marker', () => {
    const text = [
      '构建已经在后台起来了。',
      '<chill-vibe-pending minutes="5">旧的</chill-vibe-pending>',
      '<chill-vibe-pending minutes="20">等 GitHub CI 跑完 release 构建</chill-vibe-pending>',
    ].join('\n')
    assert.deepEqual(parseAgentPendingMarker(text), {
      reason: '等 GitHub CI 跑完 release 构建',
      minutes: 20,
    })
  })

  it('defaults and clamps minutes', () => {
    assert.equal(
      parseAgentPendingMarker('<chill-vibe-pending>x</chill-vibe-pending>')?.minutes,
      AGENT_PENDING_DEFAULT_MINUTES,
    )
    assert.equal(
      parseAgentPendingMarker('<chill-vibe-pending minutes="0">x</chill-vibe-pending>')?.minutes,
      AGENT_PENDING_MIN_MINUTES,
    )
    assert.equal(
      parseAgentPendingMarker('<chill-vibe-pending minutes="9999">x</chill-vibe-pending>')?.minutes,
      AGENT_PENDING_MAX_MINUTES,
    )
    assert.equal(
      parseAgentPendingMarker("<chill-vibe-pending minutes='abc'>x</chill-vibe-pending>")?.minutes,
      AGENT_PENDING_DEFAULT_MINUTES,
    )
  })

  it('falls back to a generic reason for an empty body', () => {
    assert.ok(parseAgentPendingMarker('<chill-vibe-pending minutes="3">  </chill-vibe-pending>')?.reason)
  })

  it('returns null without a marker', () => {
    assert.equal(parseAgentPendingMarker('全部做完了。'), null)
    assert.equal(parseAgentPendingMarker(''), null)
  })

  it('ignores a marker inside a fenced code block', () => {
    const text = '约定长这样：\n```\n<chill-vibe-pending minutes="5">示例</chill-vibe-pending>\n```\n已完成。'
    assert.equal(parseAgentPendingMarker(text), null)
  })
})

describe('stripAgentPendingMarkers', () => {
  it('removes closed markers and an unclosed streaming tail', () => {
    assert.equal(
      stripAgentPendingMarkers('构建在跑。\n\n<chill-vibe-pending minutes="20">等 CI</chill-vibe-pending>\n'),
      '构建在跑。',
    )
    assert.equal(stripAgentPendingMarkers('构建在跑。\n<chill-vibe-pending minutes="2'), '构建在跑。')
    assert.equal(stripAgentPendingMarkers('没有标记'), '没有标记')
  })

  it('keeps the rest of a reply that merely mentions the tag name', () => {
    // 2026-11-30 实证（state.json）：两条回复都在「带 `<chill-vibe-pending>` 挂起」处被吃到结尾。
    const midLine = '- 未完成：正在 `streaming`、带 `<chill-vibe-pending>` 挂起、或还有待发队列。\n- 已确认干完：走到正常终态。'
    assert.equal(stripAgentPendingMarkers(midLine), midLine)

    const lastLine = '子会话带 `<chill-vibe-pending>` 就继续等。'
    assert.equal(stripAgentPendingMarkers(lastLine), lastLine)

    const bareMention = '带 <chill-vibe-pending> 的会话继续等。\n\n下一段还在。'
    assert.equal(stripAgentPendingMarkers(bareMention), bareMention)

    const streamingInlineCode = '带 `<chill-vibe-pending'
    assert.equal(stripAgentPendingMarkers(streamingInlineCode), streamingInlineCode)

    // 审计 P3：最后一行正文里讲约定（标签在行中间、带属性样式）也不能被吞掉
    const lastLineAttr = '约定是在末尾写 <chill-vibe-pending minutes="N"> 这一行即可'
    assert.equal(stripAgentPendingMarkers(lastLineAttr), lastLineAttr)
  })
})

describe('isAgentDeclaredPending / planAgentPendingDeadlines', () => {
  const now = Date.parse('2026-11-27T10:00:00.000Z')

  it('only counts idle cards that still carry backgroundWorkPending and a deadline', () => {
    assert.equal(
      isAgentDeclaredPending({ status: 'idle', backgroundWorkPending: true, agentPendingUntil: '2026-11-27T10:10:00.000Z' }),
      true,
    )
    assert.equal(isAgentDeclaredPending({ status: 'idle', backgroundWorkPending: true }), false)
    assert.equal(
      isAgentDeclaredPending({ status: 'idle', backgroundWorkPending: false, agentPendingUntil: '2026-11-27T10:10:00.000Z' }),
      false,
    )
  })

  it('returns due cards and the next future deadline', () => {
    const plan = planAgentPendingDeadlines(
      [
        { id: 'due', status: 'idle', backgroundWorkPending: true, agentPendingUntil: '2026-11-27T09:59:00.000Z' },
        { id: 'later', status: 'idle', backgroundWorkPending: true, agentPendingUntil: '2026-11-27T10:05:00.000Z' },
        { id: 'streaming', status: 'streaming', backgroundWorkPending: true, agentPendingUntil: '2026-11-27T09:00:00.000Z' },
        { id: 'plain', status: 'idle' },
      ],
      now,
    )
    assert.deepEqual(plan.due, ['due'])
    assert.equal(plan.nextAt, Date.parse('2026-11-27T10:05:00.000Z'))
  })
})

describe('reducer keeps declared pending fields tied to backgroundWorkPending', () => {
  it('drops agentPendingReason/Until whenever backgroundWorkPending stops being true', () => {
    const state = buildState({
      a: card('a', {
        backgroundWorkPending: true,
        agentPendingReason: '等 CI',
        agentPendingUntil: '2026-11-27T10:10:00.000Z',
      }),
    })
    const next = ideReducer(state, {
      type: 'updateCard',
      columnId: 'column-1',
      cardId: 'a',
      patch: { status: 'idle', backgroundWorkPending: false },
    })
    const updated = next.columns[0]!.cards.a!
    assert.equal(updated.agentPendingReason, undefined)
    assert.equal(updated.agentPendingUntil, undefined)
  })

  it('docked chip treats an agent-declared pending card as running', () => {
    const status = selectDockedColumnStatus({
      cards: {
        a: card('a', {
          backgroundWorkPending: true,
          agentPendingReason: '等 CI',
          agentPendingUntil: '2026-11-27T10:10:00.000Z',
        }),
      },
      layout: { type: 'pane', id: 'p', tabs: ['a'], activeTabId: 'a', tabHistory: ['a'] },
    } as never)
    assert.equal(status.running, true)
  })
})

describe('wake timer peer busy', () => {
  it('counts a peer with an agent-declared pending marker as busy', () => {
    assert.equal(
      isWakeTimerPeerBackgroundBusy({
        messages: [],
        backgroundWorkPending: true,
        agentPendingUntil: '2026-11-27T10:10:00.000Z',
      }),
      true,
    )
    assert.equal(isWakeTimerPeerBackgroundBusy({ messages: [], backgroundWorkPending: true }), false)
  })
})

describe('system prompts carry the convention for every provider', () => {
  const request = (provider: ChatRequest['provider']): ChatRequest => ({
    provider,
    workspacePath: 'repo/one',
    model: provider === 'claude' ? 'claude-opus-5' : DEFAULT_CODEX_MODEL,
    reasoningEffort: 'medium',
    thinkingEnabled: true,
    planMode: false,
    language: 'zh-CN',
    systemPrompt: defaultSystemPrompt,
    modelPromptRules: [],
    crossProviderSkillReuseEnabled: true,
    prompt: 'hi',
    attachments: [],
  } as ChatRequest)

  it('includes the marker tag in Claude, Codex exec, Codex app-server and Gemini prompts', () => {
    assert.match(buildClaudeArgs(request('claude'), [], {}).join(' '), /chill-vibe-pending/)
    assert.match(buildCodexArgs(request('codex'), []).join(' '), /chill-vibe-pending/)
    assert.match(buildCodexAppServerBaseInstructions(request('codex')), /chill-vibe-pending/)
    assert.match(buildGeminiSystemPrompt(request('gemini')), /chill-vibe-pending/)
  })

  it('has both languages and a check-in prompt naming the reason', () => {
    assert.match(buildAgentPendingInstruction('en'), /chill-vibe-pending/)
    assert.match(buildAgentPendingInstruction('zh-CN'), /chill-vibe-pending/)
    assert.match(buildAgentPendingCheckInPrompt('等 CI', 'zh-CN'), /等 CI/)
  })
})

// 2026-12-01 token 审计：连续自查次数原先只记在渲染进程内存里，重启应用就清零，
// 8 次上限形同虚设（每次自查隔 30 分钟，基本都要整段重写缓存）。
describe('consecutive check-in budget lives on the card', () => {
  it('counts up from the persisted value and gives up at the cap', () => {
    assert.deepEqual(resolveAgentPendingCheckIn(undefined), { kind: 'check-in', nextCount: 1 })
    assert.deepEqual(resolveAgentPendingCheckIn(7), { kind: 'check-in', nextCount: 8 })
    assert.deepEqual(resolveAgentPendingCheckIn(8), { kind: 'give-up' })
    assert.deepEqual(resolveAgentPendingCheckIn(99), { kind: 'give-up' })
  })

  it('survives a save/load round trip', () => {
    const parsed = chatCardSchema.parse({ ...card('a'), agentPendingCheckIns: 5 })
    assert.equal(parsed.agentPendingCheckIns, 5)
  })

  it('survives the check-in turn itself (backgroundWorkPending drops while it runs)', () => {
    const state = buildState({
      a: card('a', {
        backgroundWorkPending: true,
        agentPendingReason: '等 CI',
        agentPendingUntil: '2026-11-27T10:10:00.000Z',
        agentPendingCheckIns: 3,
      }),
    })
    const next = ideReducer(state, {
      type: 'updateCard',
      columnId: 'column-1',
      cardId: 'a',
      patch: { status: 'streaming', backgroundWorkPending: false },
    })
    assert.equal(next.columns[0]!.cards.a!.agentPendingCheckIns, 3)
  })
})

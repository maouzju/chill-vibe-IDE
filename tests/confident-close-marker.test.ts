import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { buildCodexChatRequestOverrides, defaultCodexChatSettings } from '../shared/codex-chat-settings.ts'
import {
  buildConfidentCloseInstruction,
  parseConfidentCloseMarker,
  resolveConfidentClose,
  stripConfidentCloseMarkers,
} from '../shared/confident-close-marker.ts'
import { createCard, normalizeAppSettings } from '../shared/default-state.ts'
import { DEFAULT_CODEX_MODEL } from '../shared/models.ts'
import type { ChatCard, ChatRequest } from '../shared/schema.ts'
import { defaultSystemPrompt } from '../shared/system-prompt.ts'
import {
  buildClaudeArgs,
  buildClaudeKeepaliveSignature,
  buildCodexAppServerBaseInstructions,
  buildCodexArgs,
  buildGeminiSystemPrompt,
} from '../server/providers.ts'

const marker = (summary: string) => `<chill-vibe-confident-close>${summary}</chill-vibe-confident-close>`

describe('parseConfidentCloseMarker', () => {
  it('reads the one-line summary from a marker on its own line', () => {
    const text = ['修好了，回归测试通过。', '', marker('修了导出按钮点两次才生效，测试已通过并提交'), '', '已解决'].join('\n')
    assert.deepEqual(parseConfidentCloseMarker(text), { summary: '修了导出按钮点两次才生效，测试已通过并提交' })
  })

  it('takes the last marker and falls back to an empty summary', () => {
    assert.deepEqual(parseConfidentCloseMarker(`${marker('旧的')}\n${marker('新的')}`), { summary: '新的' })
    assert.deepEqual(parseConfidentCloseMarker(marker('   ')), { summary: '' })
  })

  it('returns null without a marker, and "已解决" alone is never a close request', () => {
    assert.equal(parseConfidentCloseMarker('全部做完了。\n\n已解决'), null)
    assert.equal(parseConfidentCloseMarker(''), null)
    assert.equal(parseConfidentCloseMarker(undefined), null)
  })

  it('ignores markers that are only being talked about', () => {
    // 代码块里
    assert.equal(parseConfidentCloseMarker(`约定长这样：\n\`\`\`\n${marker('示例')}\n\`\`\`\n已完成。`), null)
    // 行中间 / 行内代码里
    assert.equal(parseConfidentCloseMarker(`做完就写 ${marker('一句话')} 这一行。`), null)
    assert.equal(parseConfidentCloseMarker(`\`${marker('一句话')}\``), null)
    // 没闭合
    assert.equal(parseConfidentCloseMarker('<chill-vibe-confident-close>写到一半'), null)
  })
})

describe('stripConfidentCloseMarkers', () => {
  it('removes closed markers and an unclosed streaming tail', () => {
    assert.equal(stripConfidentCloseMarkers(`修好了。\n\n${marker('修了 X')}\n\n已解决`), '修好了。\n\n已解决')
    assert.equal(stripConfidentCloseMarkers('修好了。\n<chill-vibe-confident-close>修了'), '修好了。')
    assert.equal(stripConfidentCloseMarkers('没有标记'), '没有标记')
  })

  it('keeps the rest of a reply that merely mentions the tag name', () => {
    const midLine = '- 带 `<chill-vibe-confident-close>` 的会话会自动关。\n- 下一条还在。'
    assert.equal(stripConfidentCloseMarkers(midLine), midLine)
    const lastLine = '约定是末尾写 <chill-vibe-confident-close> 这一行'
    assert.equal(stripConfidentCloseMarkers(lastLine), lastLine)
  })
})

describe('resolveConfidentClose', () => {
  const settled = (overrides: Partial<ChatCard> = {}): ChatCard => ({
    ...createCard('Card', undefined, 'codex', DEFAULT_CODEX_MODEL),
    status: 'idle',
    ...overrides,
  })
  const input = (overrides: Partial<Parameters<typeof resolveConfidentClose>[0]> = {}) => ({
    enabled: true,
    finalText: `修好了。\n${marker('修了 X，测试通过')}`,
    card: settled(),
    queuedSendCount: 0,
    awaitedByOtherCards: false,
    ...overrides,
  })
  const reasonOf = (overrides: Partial<Parameters<typeof resolveConfidentClose>[0]>) => {
    const result = resolveConfidentClose(input(overrides))
    return result.close ? 'close' : result.reason
  }

  it('closes a settled card whose final reply carries the marker', () => {
    assert.deepEqual(resolveConfidentClose(input()), { close: true, summary: '修了 X，测试通过' })
  })

  it('never auto-closes a card the user pinned to the tab bar, even with a valid marker', () => {
    assert.equal(reasonOf({ card: settled({ tabPinned: true }) }), 'pinned')
  })

  it('never closes when the setting is off or the marker is missing', () => {
    assert.equal(reasonOf({ enabled: false }), 'disabled')
    assert.equal(reasonOf({ finalText: '修好了。\n\n已解决' }), 'no-marker')
  })

  it('never closes a card that is gone, running, or still has background work', () => {
    assert.equal(reasonOf({ card: undefined }), 'card-missing')
    assert.equal(reasonOf({ card: settled({ status: 'streaming' }) }), 'not-settled')
    assert.equal(reasonOf({ card: settled({ status: 'error' }) }), 'not-settled')
    assert.equal(reasonOf({ card: settled({ streamId: 'stream-1' }) }), 'not-settled')
    assert.equal(reasonOf({ card: settled({ backgroundWorkPending: true }) }), 'not-settled')
  })

  it('never closes when the same reply also declares unfinished background work', () => {
    assert.equal(
      reasonOf({
        finalText: `${marker('修了 X')}\n<chill-vibe-pending minutes="5">等 CI</chill-vibe-pending>`,
      }),
      'declared-pending',
    )
  })

  it('never closes over something the user has typed or queued', () => {
    assert.equal(reasonOf({ card: settled({ draft: '等等，还有' }) }), 'user-input-pending')
    assert.equal(
      reasonOf({
        card: settled({ draftAttachments: [{ id: 'a', fileName: 'a.png', mimeType: 'image/png', sizeBytes: 1 }] }),
      }),
      'user-input-pending',
    )
    assert.equal(reasonOf({ queuedSendCount: 1 }), 'user-input-pending')
    assert.equal(
      reasonOf({ card: settled({ queuedSends: [{ id: 'q1', prompt: 'next', attachments: [] }] }) }),
      'user-input-pending',
    )
    assert.equal(
      reasonOf({
        card: settled({ wakeTimerQueuedSends: [{ id: 'w1', prompt: 'later', attachments: [] }] }),
      }),
      'user-input-pending',
    )
  })

  it('never closes a card other machinery still needs', () => {
    assert.equal(reasonOf({ awaitedByOtherCards: true }), 'awaited')
    assert.equal(reasonOf({ card: settled({ autoUrgeActive: true }) }), 'automation')
    assert.equal(reasonOf({ card: settled({ repeatLoopActive: true }) }), 'automation')
    assert.equal(reasonOf({ card: settled({ pmOwnerCardId: 'pm-1' }) }), 'automation')
    assert.equal(reasonOf({ card: settled({ pmTaskCardId: 'task-1' }) }), 'automation')
    assert.equal(reasonOf({ card: settled({ remoteDispatched: true }) }), 'remote-dispatched')
  })
})

describe('setting and request plumbing', () => {
  it('defaults off and normalizes junk', () => {
    assert.equal(normalizeAppSettings({}).confidentCloseEnabled, false)
    assert.equal(normalizeAppSettings({ confidentCloseEnabled: true } as never).confidentCloseEnabled, true)
    assert.equal(normalizeAppSettings({ confidentCloseEnabled: 'yes' } as never).confidentCloseEnabled, false)
  })

  it('only sends the request field when the setting is on', () => {
    for (const provider of ['claude', 'codex', 'gemini'] as const) {
      assert.equal(
        buildCodexChatRequestOverrides(provider, { ...defaultCodexChatSettings, confidentCloseEnabled: true })
          .confidentCloseEnabled,
        true,
      )
      assert.equal(
        'confidentCloseEnabled' in buildCodexChatRequestOverrides(provider, defaultCodexChatSettings),
        false,
      )
    }
  })
})

describe('system prompts carry the convention only when the setting is on', () => {
  const request = (provider: ChatRequest['provider'], confidentCloseEnabled?: boolean): ChatRequest =>
    ({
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
      ...(confidentCloseEnabled === undefined ? {} : { confidentCloseEnabled }),
    }) as ChatRequest

  it('requests reply suggestions only for opted-in Codex turns', () => {
    const base = request('codex')
    assert.doesNotMatch(buildCodexAppServerBaseInstructions(base), /chill-vibe-reply/)
    const enabled = buildCodexAppServerBaseInstructions({ ...base, replySuggestions: true })
    assert.match(enabled, /chill-vibe-reply/)
    assert.doesNotMatch(enabled, /this turn only.*chill-vibe-reply/i)
    assert.doesNotMatch(buildGeminiSystemPrompt({ ...request('gemini'), replySuggestions: true }), /chill-vibe-reply/)
  })

  const builders: Array<[string, (enabled?: boolean) => string]> = [
    ['claude', (enabled) => buildClaudeArgs(request('claude', enabled), [], {}).join(' ')],
    ['codex exec', (enabled) => buildCodexArgs(request('codex', enabled), []).join(' ')],
    ['codex app-server', (enabled) => buildCodexAppServerBaseInstructions(request('codex', enabled))],
    ['gemini', (enabled) => buildGeminiSystemPrompt(request('gemini', enabled))],
  ]

  for (const [name, build] of builders) {
    it(`${name}: present when on, absent when off or omitted`, () => {
      assert.match(build(true), /chill-vibe-confident-close/)
      assert.doesNotMatch(build(false), /chill-vibe-confident-close/)
      assert.doesNotMatch(build(), /chill-vibe-confident-close/)
    })
  }

  it('spells out that it is a higher bar than "resolved" and excludes anything needing the user to judge quality', () => {
    const zh = buildConfidentCloseInstruction('zh-CN')
    assert.match(zh, /chill-vibe-confident-close/)
    assert.match(zh, /已解决/)
    assert.match(zh, /验收/)
    assert.match(buildConfidentCloseInstruction('en'), /chill-vibe-confident-close/)
  })

  it('a kept-alive Claude process is not reused across a toggle', () => {
    const runtime = { args: [], env: {} }
    assert.notEqual(
      buildClaudeKeepaliveSignature(request('claude', true), true, runtime),
      buildClaudeKeepaliveSignature(request('claude'), true, runtime),
    )
  })
})
import { splitReplySuggestion } from '../shared/assistant-control-markers.ts'

it('keeps inline explanations after a reply example', () => {
  const text = '<chill-vibe-reply>Example</chill-vibe-reply> is a marker.'
  assert.equal(splitReplySuggestion(text).visible, text)
})

it('ignores reply examples and command-like suggestions', () => {
  const tag = '<chill-vibe-reply>Show more</chill-vibe-reply>'
  const code = ['~~~', tag, '~~~'].join('\n')
  assert.deepEqual(splitReplySuggestion(code), { visible: code, suggestion: '' })
  assert.equal(splitReplySuggestion(tag + '\n~~~\n' + tag).suggestion, '')
  assert.equal(splitReplySuggestion(tag.replace('Show more', '/clear')).suggestion, '')
  assert.equal(splitReplySuggestion(tag + '\nNext turn').suggestion, '')
})

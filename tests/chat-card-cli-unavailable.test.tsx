import assert from 'node:assert/strict'
import test from 'node:test'
import * as React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

import { createDefaultBrainstormState } from '../shared/brainstorm.ts'
import type { ChatCard as ChatCardModel, ImageAttachment } from '../shared/schema.ts'
import { defaultSystemPrompt } from '../shared/system-prompt.ts'
import { ChatCard } from '../src/components/ChatCard.tsx'

;(globalThis as typeof globalThis & { React: typeof React }).React = React

const createCard = (): ChatCardModel => ({
  id: 'card-cli-unavailable',
  title: 'Feature Chat',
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
  draft: 'Please help with this task',
  draftAttachments: [],
  queuedSends: [],
  stickyNote: '',
  brainstorm: createDefaultBrainstormState(),
  providerSessions: {},
  messages: [],
})

test('chat composer keeps send clickable when the provider CLI is unavailable so App can append a visible hint', () => {
  const markup = renderToStaticMarkup(
    <ChatCard
      card={createCard()}
      providerReady={false}
      workspacePath="D:/workspace"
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
      isRestored={false}
    />,
  )
  assert.match(markup, /placeholder="Codex CLI not installed — click to see how to install"/)
  assert.match(markup, /aria-label="Send message"/)
  assert.doesNotMatch(markup, /aria-label="Send message"[^>]*disabled/)
})

test('running chat composer keeps left-click as send-now and exposes right-click queue controls', () => {
  const markup = renderToStaticMarkup(
    <ChatCard
      card={{
        ...createCard(),
        status: 'streaming',
        streamId: 'stream-1',
        draft: 'Please queue this',
      }}
      providerReady={true}
      workspacePath="D:/workspace"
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
      queuedSendSummary={{
        count: 1,
        nextPreview: 'Queued follow-up',
        nextAttachmentCount: 0,
      }}
      onSetAutoUrgeEnabled={() => undefined}
      onRemove={() => undefined}
      onSend={async (_prompt: string, _attachments: ImageAttachment[]) => undefined}
      onStop={async () => undefined}
      onCancelQueuedSends={() => undefined}
      onSendNextQueuedNow={() => undefined}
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
      isRestored={false}
    />,
  )
  assert.match(markup, /aria-label="Send message"/)
  assert.match(markup, /Left-click sends now and stops the current answer\. Right-click sends later\./)
  assert.match(markup, /1 queued: Queued follow-up/)
  assert.match(markup, />Send now</)
  assert.match(markup, />Cancel</)
})

test('idle unread chat cards render a completion glow until they are read', () => {
  const baseCard = createCard()
  const renderShell = (card: ChatCardModel) => renderToStaticMarkup(
    <ChatCard
      card={card}
      providerReady={true}
      workspacePath="D:/workspace"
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
      isRestored={false}
    />,
  )
  assert.match(renderShell({ ...baseCard, completionGlow: true }), /card-shell[^"']*is-complete-unread/)
  assert.doesNotMatch(renderShell({ ...baseCard, completionGlow: false }), /is-complete-unread/)
  assert.doesNotMatch(renderShell({ ...baseCard, status: 'streaming', completionGlow: true }), /is-complete-unread/)
  assert.doesNotMatch(renderShell({ ...baseCard, status: 'error', completionGlow: true }), /is-complete-unread/)
  // The glow is now its own state, decoupled from the unread dot: an unread card
  // that is being looked at no longer implies a completion glow.
  assert.doesNotMatch(renderShell({ ...baseCard, unread: true }), /is-complete-unread/)
})

test('repeat loop control is feature-gated, stays checked while streaming, and suppresses auto urge chrome', () => {
  const renderRepeatCard = (repeatLoopEnabled: boolean) => renderToStaticMarkup(
    <ChatCard
      card={{
        ...createCard(),
        status: 'streaming',
        streamId: 'repeat-stream-1',
        autoUrgeActive: true,
        repeatLoopActive: true,
      }}
      providerReady={true}
      workspacePath="D:/workspace"
      language="en"
      systemPrompt={defaultSystemPrompt}
      modelPromptRules={[]}
      crossProviderSkillReuseEnabled={true}
      musicAlbumCoverEnabled={false}
      weatherCity=""
      gitAgentModel="gpt-5.5 low"
      brainstormRequestModel="gpt-5.5"
      availableQuickToolModels={[]}
      autoUrgeEnabled={true}
      globalUrgeActive={true}
      globalUrgeProfileId="auto-urge-default"
      autoUrgeMessage="keep going"
      autoUrgeSuccessKeyword="DONE"
      repeatLoopEnabled={repeatLoopEnabled}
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
      isRestored={false}
    />,
  )

  const hiddenMarkup = renderRepeatCard(false)
  assert.doesNotMatch(hiddenMarkup, /repeat-loop-bar|repeat-loop-status/)

  const visibleMarkup = renderRepeatCard(true)
  assert.match(visibleMarkup, /repeat-loop-status/)
  assert.match(visibleMarkup, /Repeat loop is on/)
  assert.match(visibleMarkup, /A new tab will open and rerun the first user prompt when this run finishes\./)
  // The checkbox now lives in the closed composer settings portal, not in the
  // transcript body. This keeps the body as a clear status surface while the
  // input-side controls remain the only place to change the setting.
  assert.doesNotMatch(visibleMarkup, /repeat-loop-bar/)
  assert.doesNotMatch(visibleMarkup, /Urging\.\.\./)
})

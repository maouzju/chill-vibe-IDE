import assert from 'node:assert/strict'
import test from 'node:test'

import {
  buildPendingRouteSwitchNotice,
  detectPendingRouteSwitch,
} from '../src/components/chat-route-switch-notice.ts'

const makeMessage = () => ({
  id: 'm1',
  role: 'user' as const,
  content: 'hello',
  createdAt: '2026-12-23T00:00:00.000Z',
})

const makeCard = (overrides: Record<string, unknown> = {}) => ({
  provider: 'claude' as const,
  status: 'idle' as const,
  sessionId: undefined as string | undefined,
  model: 'claude-opus-4-7',
  sessionModel: undefined as string | undefined,
  providerSessions: {} as Record<string, string>,
  messages: [makeMessage()],
  ...overrides,
})

test('detectPendingRouteSwitch flags a card whose old-interface session was stashed', () => {
  const card = makeCard({
    providerSessions: { 'claude@route:1234abcd': 'sess-old' },
  })
  assert.equal(detectPendingRouteSwitch(card), 'new-session')
})

test('detectPendingRouteSwitch ignores cards that never had a stashed route', () => {
  assert.equal(detectPendingRouteSwitch(makeCard()), null)
  assert.equal(
    detectPendingRouteSwitch(makeCard({ sessionId: 'sess-current', providerSessions: {} })),
    null,
  )
})

test('detectPendingRouteSwitch ignores stashes belonging to another provider', () => {
  const card = makeCard({
    providerSessions: { 'codex@route:1234abcd': 'sess-codex' },
  })
  assert.equal(detectPendingRouteSwitch(card), null)
})

test('detectPendingRouteSwitch skips empty cards and streaming cards', () => {
  assert.equal(
    detectPendingRouteSwitch(
      makeCard({ messages: [], providerSessions: { 'claude@route:1234abcd': 'sess-old' } }),
    ),
    null,
  )
  assert.equal(
    detectPendingRouteSwitch(
      makeCard({
        status: 'streaming',
        providerSessions: { 'claude@route:1234abcd': 'sess-old' },
      }),
    ),
    null,
  )
})

test('detectPendingRouteSwitch flags a restored session waiting for catch-up', () => {
  const card = makeCard({
    sessionId: 'sess-original',
    model: 'claude-opus-4-7',
    sessionModel: 'claude-opus-4-7',
    providerSessions: {
      'claude@route:1234abcd': 'sess-b',
      'claude@sync-after': 'm1',
    },
  })
  assert.equal(detectPendingRouteSwitch(card), 'resume-catchup')
})

test('detectPendingRouteSwitch ignores catch-up when the session model no longer matches', () => {
  const mismatched = makeCard({
    sessionId: 'sess-original',
    model: 'claude-sonnet-4-6',
    sessionModel: 'claude-opus-4-7',
    providerSessions: {
      'claude@route:1234abcd': 'sess-b',
      'claude@sync-after': 'm1',
    },
  })
  assert.equal(detectPendingRouteSwitch(mismatched), null)

  const withoutSessionModel = makeCard({
    sessionId: 'sess-original',
    model: 'claude-opus-4-7',
    providerSessions: {
      'claude@route:1234abcd': 'sess-b',
      'claude@sync-after': 'm1',
    },
  })
  assert.equal(detectPendingRouteSwitch(withoutSessionModel), null)
})

test('buildPendingRouteSwitchNotice explains both modes in Chinese and English', () => {
  const zhNew = buildPendingRouteSwitchNotice('new-session', 'Relay-B', 'zh-CN')
  assert.match(zhNew, /接口已切换为「Relay-B」/)
  assert.match(zhNew, /开启新会话/)

  const enNew = buildPendingRouteSwitchNotice('new-session', 'Relay-B', 'en')
  assert.match(enNew, /Interface switched to "Relay-B"/)

  const zhCatchUp = buildPendingRouteSwitchNotice('resume-catchup', 'Relay-A', 'zh-CN')
  assert.match(zhCatchUp, /接回原会话/)

  const enCatchUp = buildPendingRouteSwitchNotice('resume-catchup', '', 'en')
  assert.match(enCatchUp, /resumes the original session/)
})

test('an engine switch does not claim that the account has changed',()=>{
  const text=buildPendingRouteSwitchNotice('new-session','my account','zh-CN','Pi')
  assert.ok(text.includes('Pi'))
  assert.ok(!text.includes('接口已切换'))
})

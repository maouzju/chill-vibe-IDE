import assert from 'node:assert/strict'
import { afterEach, describe, it } from 'node:test'

import { createMessage } from '../shared/default-state.ts'
import {
  noteTurnWaste,
  resetContextUsageStoreForTests,
  setTurnWasteRecorder,
  settleRunEndForCard,
} from '../src/components/context-usage-store.ts'
import type { TurnWaste } from '../src/components/turn-waste.ts'

// docs/specs/relay-health-and-waste B1：回合收尾写进 run-duration 消息的同一份消耗，也要交给账本记账，
// 否则卡一关、会话一归档，统计卡就看不到了。
describe('turn waste recorder', () => {
  afterEach(() => {
    setTurnWasteRecorder(undefined)
    resetContextUsageStoreForTests()
  })

  const settle = (durationMessage = true) =>
    settleRunEndForCard({
      cardId: 'card-1',
      messages: [],
      provider: 'claude',
      isAutoCompactRun: false,
      boundary: { stopped: false },
      durationMessage: durationMessage
        ? createMessage('assistant', '', { kind: 'run-duration' })
        : undefined,
    })

  it('hands the settled waste to the ledger recorder exactly once', () => {
    const recorded: Array<{ cardId: string; provider: string; waste: TurnWaste }> = []
    setTurnWasteRecorder((cardId, provider, waste) => recorded.push({ cardId, provider, waste }))

    noteTurnWaste('card-1', { turnResends: 1, disconnects: 2 })
    const result = settle()

    assert.equal(result.durationMessage?.meta?.wasteTurnResends, '1')
    assert.equal(recorded.length, 1)
    assert.equal(recorded[0]?.cardId, 'card-1')
    assert.equal(recorded[0]?.provider, 'claude')
    assert.equal(recorded[0]?.waste.turnResends, 1)
    assert.equal(recorded[0]?.waste.disconnects, 2)

    // 同一份待记账已经清零：再收尾一次不能重复记账。
    settle()
    assert.equal(recorded.length, 1)
  })

  it('keeps the waste pending (and unrecorded) while the turn has no run-duration message yet', () => {
    const recorded: unknown[] = []
    setTurnWasteRecorder((...args) => recorded.push(args))

    noteTurnWaste('card-1', { sessionRestarts: 1 })
    settle(false)
    assert.equal(recorded.length, 0)

    settle(true)
    assert.equal(recorded.length, 1)
  })

  it('never lets a failing recorder break the turn settlement', () => {
    setTurnWasteRecorder(() => {
      throw new Error('ledger down')
    })
    noteTurnWaste('card-1', { disconnects: 1 })
    assert.equal(settle().durationMessage?.meta?.wasteDisconnects, '1')
  })
})

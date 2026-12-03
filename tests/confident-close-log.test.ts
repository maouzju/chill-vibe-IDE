import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { createDefaultState, createMessage } from '../shared/default-state.ts'
import {
  CONFIDENT_CLOSE_LOG_LIMIT,
  appendConfidentCloseLog,
  markConfidentCloseLogRestored,
  parseConfidentCloseLog,
  resolveConfidentCloseHistoryEntryId,
  type ConfidentCloseLogEntry,
} from '../src/confident-close-log.ts'
import { ideReducer } from '../src/state.ts'

const entry = (id: string, extra: Partial<ConfidentCloseLogEntry> = {}): ConfidentCloseLogEntry => ({
  id,
  closedAt: '2026-12-02T02:00:00.000Z',
  title: `Session ${id}`,
  summary: `Fixed ${id}`,
  workspacePath: 'D:/repo',
  columnId: 'col-1',
  entryId: `history-${id}`,
  ...extra,
})

describe('confident close log', () => {
  it('keeps the newest entry first and caps the length', () => {
    let log: ConfidentCloseLogEntry[] = []
    for (let index = 0; index < CONFIDENT_CLOSE_LOG_LIMIT + 5; index += 1) {
      log = appendConfidentCloseLog(log, entry(String(index)))
    }
    assert.equal(log.length, CONFIDENT_CLOSE_LOG_LIMIT)
    assert.equal(log[0]?.id, String(CONFIDENT_CLOSE_LOG_LIMIT + 4))
  })

  it('round-trips through JSON and drops malformed records', () => {
    const raw = JSON.stringify([entry('a'), { id: 'broken' }, 42, entry('b', { entryId: undefined })])
    const parsed = parseConfidentCloseLog(raw)
    assert.deepEqual(
      parsed.map((item) => item.id),
      ['a', 'b'],
    )
    assert.equal(parsed[1]?.entryId, undefined)
  })

  it('treats missing or corrupt storage as an empty log', () => {
    assert.deepEqual(parseConfidentCloseLog(null), [])
    assert.deepEqual(parseConfidentCloseLog('{not json'), [])
    assert.deepEqual(parseConfidentCloseLog('{"a":1}'), [])
  })

  it('marks only the restored session and keeps the first restore time', () => {
    const log = [entry('a'), entry('b')]
    const once = markConfidentCloseLogRestored(log, 'history-a', '2026-12-02T03:00:00.000Z')
    assert.equal(once[0]?.restoredAt, '2026-12-02T03:00:00.000Z')
    assert.equal(once[1]?.restoredAt, undefined)
    const twice = markConfidentCloseLogRestored(once, 'history-a', '2026-12-02T04:00:00.000Z')
    assert.equal(twice[0]?.restoredAt, '2026-12-02T03:00:00.000Z')
  })

  // 症状（2026-12-03 截图）：自动关闭记录里每一条都显示「已不在会话历史」，恢复按钮点不了，可会话明明还在历史里。
  // 根因：关闭时从 appStateRef 抄下的归档 id，在 React 把 reducer 重跑一遍并回写 ref 后就换成了另一个 id
  //   （reducer 里 createId() 每次不同），记录里存的那个 id 从诞生起就不在历史里。
  // 所以按 id 找不到时，必须靠 工作区 + sessionId + 归档时间 认回真正的那条。
  describe('resolveConfidentCloseHistoryEntryId', () => {
    const history = (id: string, extra: Record<string, unknown> = {}) => ({
      id,
      title: 'Shop buy',
      workspacePath: 'D:\\repo',
      sessionId: 'sess-1',
      archivedAt: '2026-12-02T02:00:01.000Z',
      ...extra,
    })

    it('keeps the recorded id when it really is in history', () => {
      const target = entry('a', { entryId: 'h1', sessionId: 'sess-1' })
      assert.equal(resolveConfidentCloseHistoryEntryId([history('h1')], target), 'h1')
    })

    it('finds the real entry by workspace + sessionId when the recorded id is a dead render-time id', () => {
      const target = entry('a', { entryId: 'dead-id', sessionId: 'sess-1', workspacePath: 'd:/repo' })
      const real = history('real-id')
      const other = history('other', { sessionId: 'sess-2' })
      assert.equal(resolveConfidentCloseHistoryEntryId([other, real], target), 'real-id')
    })

    it('picks the newest archive of the same session closed after the record', () => {
      const target = entry('a', { entryId: 'dead-id', sessionId: 'sess-1', workspacePath: 'D:\\repo' })
      const older = history('older', { archivedAt: '2026-12-02T01:00:00.000Z' })
      const newer = history('newer', { archivedAt: '2026-12-02T02:00:30.000Z' })
      assert.equal(resolveConfidentCloseHistoryEntryId([older, newer], target), 'newer')
    })

    it('falls back to title + time window when the card had no sessionId', () => {
      const target = entry('a', {
        entryId: 'dead-id',
        title: 'Shop buy',
        sessionId: undefined,
        workspacePath: 'D:\\repo',
      })
      assert.equal(resolveConfidentCloseHistoryEntryId([history('h', { sessionId: undefined })], target), 'h')
      assert.equal(
        resolveConfidentCloseHistoryEntryId(
          [history('far', { sessionId: undefined, archivedAt: '2026-12-02T09:00:00.000Z' })],
          target,
        ),
        undefined,
      )
    })

    it('returns undefined when the session is genuinely gone from history', () => {
      const target = entry('a', { entryId: 'dead-id', sessionId: 'sess-1', workspacePath: 'D:\\repo' })
      assert.equal(resolveConfidentCloseHistoryEntryId([history('x', { sessionId: 'nope' })], target), undefined)
      assert.equal(resolveConfidentCloseHistoryEntryId([], target), undefined)
    })

    it('marks a log entry restored even when resolved through a fallback history id', () => {
      const log = [entry('a', { entryId: 'dead-id', sessionId: 'sess-1' }), entry('b')]
      const updated = markConfidentCloseLogRestored(log, 'real-id', '2026-12-02T03:00:00.000Z', 'a')
      assert.equal(updated[0]?.restoredAt, '2026-12-02T03:00:00.000Z')
      assert.equal(updated[0]?.entryId, 'real-id')
      assert.equal(updated[1]?.restoredAt, undefined)
    })
  })

  it('produces the same archived history id across repeated closeTab reducer invocations', () => {
    const initial = createDefaultState('D:/repo')
    const column = initial.columns[0]!
    const pane = column.layout.type === 'pane' ? column.layout : null
    assert.ok(pane)
    const tabId = pane.activeTabId
    const card = column.cards[tabId]!
    const seeded = {
      ...initial,
      columns: [
        {
          ...column,
          cards: {
            ...column.cards,
            [tabId]: {
              ...card,
              title: 'Shop buy',
              messages: [createMessage('user', 'buy into bag')],
            },
          },
        },
      ],
    }

    const action = {
      type: 'closeTab' as const,
      columnId: column.id,
      paneId: pane.id,
      tabId,
      archiveEntryId: 'fixed-archive-id',
    }
    const first = ideReducer(seeded, action)
    const second = ideReducer(seeded, action)
    assert.equal(first.sessionHistory[0]?.id, 'fixed-archive-id')
    assert.equal(second.sessionHistory[0]?.id, 'fixed-archive-id')
  })
})

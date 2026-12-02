import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import {
  CONFIDENT_CLOSE_LOG_LIMIT,
  appendConfidentCloseLog,
  markConfidentCloseLogRestored,
  parseConfidentCloseLog,
  type ConfidentCloseLogEntry,
} from '../src/confident-close-log.ts'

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
})

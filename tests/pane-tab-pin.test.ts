import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { GIT_TOOL_MODEL, IMAGEEDITOR_TOOL_MODEL, STICKYNOTE_TOOL_MODEL, TEXTEDITOR_TOOL_MODEL } from '../shared/models.ts'
import { isPaneTabPinned, resolveTogglePinPatch } from '../src/components/pane-tab-pin.ts'

const cards = {
  chat: { model: 'gpt-5.5' },
  git: { model: GIT_TOOL_MODEL },
  note1: { model: STICKYNOTE_TOOL_MODEL },
  note2: { model: STICKYNOTE_TOOL_MODEL },
}
const tabs = ['chat', 'git', 'note1', 'note2']

describe('isPaneTabPinned — 工具窗口默认固定', () => {
  it('pins tool cards by default and leaves chat sessions titled', () => {
    assert.equal(isPaneTabPinned('chat', tabs, cards), false)
    assert.equal(isPaneTabPinned('git', tabs, cards), true)
  })

  it('file editors (text/image) are not pinned by default so they keep title and close button', () => {
    const c = { t: { model: TEXTEDITOR_TOOL_MODEL }, i: { model: IMAGEEDITOR_TOOL_MODEL } }
    assert.equal(isPaneTabPinned('t', ['t', 'i'], c), false)
    assert.equal(isPaneTabPinned('i', ['t', 'i'], c), false)
  })

  it('only the first sticky note in a pane is pinned; extra notes keep their title', () => {
    assert.equal(isPaneTabPinned('note1', tabs, cards), true)
    assert.equal(isPaneTabPinned('note2', tabs, cards), false)
    assert.equal(isPaneTabPinned('note2', ['chat', 'note2'], cards), true)
  })

  it('explicit choices win over the default', () => {
    const next = { ...cards, git: { ...cards.git, tabPinned: false }, chat: { ...cards.chat, tabPinned: true } }
    assert.equal(isPaneTabPinned('git', tabs, next), false)
    assert.equal(isPaneTabPinned('chat', tabs, next), true)
  })

  it('toggling writes false/true only when it departs from the default', () => {
    assert.equal(resolveTogglePinPatch('git', tabs, cards), false)
    assert.equal(resolveTogglePinPatch('git', tabs, { ...cards, git: { ...cards.git, tabPinned: false } }), undefined)
    assert.equal(resolveTogglePinPatch('chat', tabs, cards), true)
    assert.equal(resolveTogglePinPatch('chat', tabs, { ...cards, chat: { ...cards.chat, tabPinned: true } }), undefined)
  })
})

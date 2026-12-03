import assert from 'node:assert/strict'
import test from 'node:test'

import { resolvePaneTabCloseTargets } from '../src/components/pane-tab-close-targets.ts'
import {
  countRemoteCards,
  isLayoutNodeAllRemote,
  isRemoteTabsHidden,
  resolveActiveTabFallbacks,
  resolveVisiblePaneTabIds,
  resolveVisibleSplitFlexes,
  setRemoteTabsHidden,
} from '../src/remote-tabs-visibility.ts'

const cards = {
  a: { id: 'a' },
  b: { id: 'b', remoteDispatched: true },
  c: { id: 'c' },
  r1: { id: 'r1', remoteDispatched: true },
  r2: { id: 'r2', remoteDispatched: true },
} as never

const pane = (id: string, tabs: string[], activeTabId: string) => ({ type: 'pane', id, tabs, activeTabId }) as never

test('expanded shows every tab untouched', () => {
  const tabs = ['a', 'b', 'c']
  assert.equal(resolveVisiblePaneTabIds(tabs, 'a', cards, false), tabs)
})

test('collapsed drops remote tabs but keeps the active one', () => {
  assert.deepEqual(resolveVisiblePaneTabIds(['a', 'b', 'c', 'r1'], 'a', cards, true), ['a', 'c'])
  assert.deepEqual(resolveVisiblePaneTabIds(['a', 'b', 'c'], 'b', cards, true), ['a', 'b', 'c'])
})

test('a pane made only of remote tabs keeps them (nothing else would be left)', () => {
  assert.deepEqual(resolveVisiblePaneTabIds(['r1', 'r2'], 'r1', cards, true), ['r1', 'r2'])
})

test('all-remote detection walks split subtrees', () => {
  assert.equal(isLayoutNodeAllRemote(pane('p', ['r1', 'r2'], 'r1'), cards), true)
  assert.equal(isLayoutNodeAllRemote(pane('p', [], ''), cards), false)
  const split = { type: 'split', id: 's', direction: 'horizontal', ratios: [1, 1], children: [pane('p1', ['r1'], 'r1'), pane('p2', ['a'], 'a')] } as never
  assert.equal(isLayoutNodeAllRemote(split, cards), false)
})

test('collapsing moves the selection off a remote tab to the nearest own tab', () => {
  assert.deepEqual(resolveActiveTabFallbacks(pane('p', ['a', 'b', 'c'], 'b'), cards), [['p', 'a']])
  assert.deepEqual(resolveActiveTabFallbacks(pane('p', ['b', 'r1', 'c'], 'r1'), cards), [['p', 'c']])
  assert.deepEqual(resolveActiveTabFallbacks(pane('p', ['a', 'b'], 'a'), cards), [])
  assert.deepEqual(resolveActiveTabFallbacks(pane('p', ['r1', 'r2'], 'r1'), cards), [])
})

test('counts remote cards in a column', () => {
  assert.equal(countRemoteCards(cards), 3)
})

test('toggles hidden state per column independently', () => {
  setRemoteTabsHidden('col-toggle-a', false)
  setRemoteTabsHidden('col-toggle-b', false)
  assert.equal(isRemoteTabsHidden('col-toggle-a'), false)
  setRemoteTabsHidden('col-toggle-a', true)
  assert.equal(isRemoteTabsHidden('col-toggle-a'), true)
  assert.equal(isRemoteTabsHidden('col-toggle-b'), false)
  setRemoteTabsHidden('col-toggle-a', false)
  assert.equal(isRemoteTabsHidden('col-toggle-a'), false)
})

test('close-other / left / right targets computed on visible strip skip hidden remote tabs', () => {
  const visible = resolveVisiblePaneTabIds(['a', 'b', 'c', 'r1'], 'a', cards, true)
  assert.deepEqual(resolvePaneTabCloseTargets(visible, 'a'), {
    others: ['c'],
    toTheLeft: [],
    toTheRight: ['c'],
  })
})

test('normalizes visible split flex ratios so hiding a remote split leaves no empty gap', () => {
  // Two-way split [0.58, 0.42] with the second pane hidden: remaining flex must be 1, not 0.58.
  assert.deepEqual(resolveVisibleSplitFlexes([0.58, 0.42], [false, true]), [1, 0])
  // Three-way split [0.25, 0.5, 0.25] with middle hidden: remaining two split 50/50 and sum to 1.
  assert.deepEqual(resolveVisibleSplitFlexes([0.25, 0.5, 0.25], [false, true, false]), [0.5, 0, 0.5])
  // Nothing hidden: original ratios preserved.
  assert.deepEqual(resolveVisibleSplitFlexes([0.58, 0.42], [false, false]), [0.58, 0.42])
})

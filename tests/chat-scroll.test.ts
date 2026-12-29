import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import {
  didUserInterruptProgrammaticScroll,
  getAutoScrollStateAfterCardUpdate,
  getAutoScrollStateAfterObservedScroll,
  getAutoScrollStateAfterUserScroll,
  getAutoScrollStateDuringProgrammaticScroll,
  getCompactedHistoryAutoRevealMode,
  getRestoredMessageListScrollPlan,
  getScrollTopToRevealChild,
  getScrollTopToRevealChildWithTopClearance,
  getScrollTopAfterCompactedHistoryReveal,
  getProgrammaticBottomScrollTarget,
  shouldIgnoreHiddenLayoutScrollReset,
  shouldAutoRevealCompactedHistoryImmediately,
  shouldPinToBottomAfterContentGrowth,
} from '../src/components/chat-scroll.ts'

describe('chat scroll helpers', () => {
  it('tracks the real bottom position when auto-scroll snaps the message list', () => {
    const target = getProgrammaticBottomScrollTarget({
      scrollHeight: 1080,
      clientHeight: 420,
    })

    assert.equal(target, 660)
  })

  it('disables auto-scroll when the first user scroll-up starts from the synced bottom edge', () => {
    const bottomScrollTop = getProgrammaticBottomScrollTarget({
      scrollHeight: 1080,
      clientHeight: 420,
    })

    const next = getAutoScrollStateAfterUserScroll(bottomScrollTop, {
      scrollTop: bottomScrollTop - 10,
      scrollHeight: 1080,
      clientHeight: 420,
    })

    assert.equal(next.lastScrollTop, bottomScrollTop - 10)
    assert.equal(next.shouldAutoScroll, false)
  })

  it('resumes following only at the bottom, even after repeated observations', () => {
    for (const previous of [0, 650, 660]) {
      const metrics = { scrollTop: 650, scrollHeight: 1080, clientHeight: 420 }
      assert.equal(getAutoScrollStateAfterUserScroll(previous, metrics).shouldAutoScroll, false)
      assert.equal(getAutoScrollStateAfterUserScroll(previous, { ...metrics, scrollTop: 660 }).shouldAutoScroll, true)
    }
  })

  it('requires downward movement to resume after a clamp or a repeated bottom observation', () => {
    for (const previousScrollTop of [700, 660, 620]) {
      for (const previousShouldAutoScroll of [false, true]) {
        const next = getAutoScrollStateAfterObservedScroll({
          previousScrollTop,
          previousShouldAutoScroll,
          currentMetrics: { scrollTop: 660, scrollHeight: 1080, clientHeight: 420 },
          isVisible: true,
        })
        assert.equal(next.shouldAutoScroll, previousShouldAutoScroll || previousScrollTop < 660)
      }
    }
  })

  it('keeps following when layout clamps an instant jump before the scroll event', () => {
    const intent = { startScrollTop: 340, targetScrollTop: 660, behavior: 'instant' as const }
    const follow = (top: number) => getAutoScrollStateDuringProgrammaticScroll(intent, top, true, undefined, 560)
    assert.equal(follow(560).shouldAutoScroll, true)
    assert.equal(follow(548).shouldAutoScroll, false)
  })

  it('respects a scroll back inside the distance already covered by an instant jump', () => {
    const intent = { startScrollTop: 340, targetScrollTop: 660, behavior: 'instant' as const }
    assert.equal(getAutoScrollStateDuringProgrammaticScroll(intent, 480, true).shouldAutoScroll, false)
    assert.equal(getAutoScrollStateDuringProgrammaticScroll(intent, 660, true).shouldAutoScroll, true)
  })

  it('keeps auto-scroll armed when layout shrink clamps the list to a new bottom', () => {
    const next = getAutoScrollStateAfterUserScroll(660, {
      scrollTop: 580,
      scrollHeight: 1000,
      clientHeight: 420,
    })

    assert.equal(next.lastScrollTop, 580)
    assert.equal(next.shouldAutoScroll, true)
  })

  it('preserves a disabled auto-scroll preference when the same card starts streaming', () => {
    const next = getAutoScrollStateAfterCardUpdate({
      previousCardId: 'card-1',
      currentCardId: 'card-1',
      previousShouldAutoScroll: false,
      shouldStartPinnedToBottom: true,
      isRestoredAnchorLocked: false,
    })

    assert.equal(next, false)
  })

  it('re-arms auto-scroll when switching to a different streaming card', () => {
    const next = getAutoScrollStateAfterCardUpdate({
      previousCardId: 'card-1',
      currentCardId: 'card-2',
      previousShouldAutoScroll: false,
      shouldStartPinnedToBottom: true,
      isRestoredAnchorLocked: false,
    })

    assert.equal(next, true)
  })

  it('does not treat an in-flight programmatic scroll toward the bottom as a user escape', () => {
    assert.equal(
      didUserInterruptProgrammaticScroll(
        {
          behavior: 'smooth',
          startScrollTop: 340,
          targetScrollTop: 660,
        },
        480,
      ),
      false,
    )
  })

  it('still lets an explicit user scroll in the opposite direction break auto-scroll during a guard window', () => {
    assert.equal(
      didUserInterruptProgrammaticScroll(
        {
          behavior: 'smooth',
          startScrollTop: 340,
          targetScrollTop: 660,
        },
        300,
      ),
      true,
    )
  })

  it('keeps auto-scroll armed while a programmatic scroll toward the streaming bottom is still in flight', () => {
    const next = getAutoScrollStateDuringProgrammaticScroll(
      {
        behavior: 'smooth',
        startScrollTop: 340,
        targetScrollTop: 660,
      },
      480,
      true,
    )

    assert.deepEqual(next, {
      interrupted: false,
      shouldAutoScroll: true,
      lastScrollTop: 480,
    })
  })

  it('turns off auto-scroll when the user scrolls opposite to the guarded programmatic bottom scroll', () => {
    const next = getAutoScrollStateDuringProgrammaticScroll(
      {
        behavior: 'smooth',
        startScrollTop: 340,
        targetScrollTop: 660,
      },
      300,
      true,
    )

    assert.deepEqual(next, {
      interrupted: true,
      shouldAutoScroll: false,
      lastScrollTop: 300,
    })
  })

  it('turns off auto-scroll when the user scrolls up during a guarded no-op bottom sync', () => {
    const next = getAutoScrollStateDuringProgrammaticScroll(
      {
        behavior: 'instant',
        startScrollTop: 660,
        targetScrollTop: 660,
      },
      620,
      true,
    )

    assert.deepEqual(next, {
      interrupted: true,
      shouldAutoScroll: false,
      lastScrollTop: 620,
    })
  })

  it('keeps the current scroll position when the child is already visible inside the menu viewport', () => {
    const next = getScrollTopToRevealChild(
      {
        scrollTop: 120,
        clientHeight: 240,
      },
      {
        offsetTop: 180,
        offsetHeight: 40,
      },
    )

    assert.equal(next, 120)
  })

  it('scrolls upward only enough to reveal a child above the current menu viewport', () => {
    const next = getScrollTopToRevealChild(
      {
        scrollTop: 180,
        clientHeight: 220,
      },
      {
        offsetTop: 120,
        offsetHeight: 36,
      },
    )

    assert.equal(next, 120)
  })

  it('scrolls downward only enough to reveal a child below the current menu viewport', () => {
    const next = getScrollTopToRevealChild(
      {
        scrollTop: 40,
        clientHeight: 180,
      },
      {
        offsetTop: 190,
        offsetHeight: 48,
      },
    )

    assert.equal(next, 58)
  })

  it('reveals a child above the viewport while preserving sticky-preview clearance', () => {
    const next = getScrollTopToRevealChildWithTopClearance(
      {
        scrollTop: 320,
        clientHeight: 320,
      },
      {
        offsetTop: 290,
        offsetHeight: 48,
      },
      84,
    )

    assert.equal(next, 206)
  })

  it('does not move when the child is already visible below the sticky-preview clearance', () => {
    const next = getScrollTopToRevealChildWithTopClearance(
      {
        scrollTop: 240,
        clientHeight: 320,
      },
      {
        offsetTop: 340,
        offsetHeight: 56,
      },
      72,
    )

    assert.equal(next, 240)
  })

  it('clamps sticky-preview reveal scroll positions at the top of the list', () => {
    const next = getScrollTopToRevealChildWithTopClearance(
      {
        scrollTop: 120,
        clientHeight: 300,
      },
      {
        offsetTop: 36,
        offsetHeight: 40,
      },
      96,
    )

    assert.equal(next, 0)
  })

  it('does not treat a hidden transcript as an unfilled viewport', () => {
    for (const scrollHeight of [0, 1200]) {
      assert.equal(getCompactedHistoryAutoRevealMode({ scrollTop: 0, scrollHeight, clientHeight: 0 }), 'none')
    }
  })

  it('marks compacted history as auto-revealable when the list has no scrollbar yet', () => {
    const mode = getCompactedHistoryAutoRevealMode({
      scrollTop: 0,
      scrollHeight: 320,
      clientHeight: 320,
    })

    assert.equal(mode, 'unscrollable')
  })

  it('auto-reveals compacted history immediately when the list is already near the top', () => {
    const mode = getCompactedHistoryAutoRevealMode({
      scrollTop: 40,
      scrollHeight: 1280,
      clientHeight: 640,
    })

    assert.equal(mode, 'near-top')
    assert.equal(shouldAutoRevealCompactedHistoryImmediately(mode), true)
  })

  it('keeps the previously visible message anchored when older compacted history is inserted', () => {
    assert.equal(
      getScrollTopAfterCompactedHistoryReveal({
        previousScrollTop: 420,
        previousScrollHeight: 1800,
        nextScrollHeight: 2360,
      }),
      980,
    )
  })

  it('never produces a negative scroll position when the list shrinks during reveal', () => {
    assert.equal(
      getScrollTopAfterCompactedHistoryReveal({
        previousScrollTop: 12,
        previousScrollHeight: 900,
        nextScrollHeight: 600,
      }),
      0,
    )
  })

  it('prefers the previous user prompt anchor when the latest reply is still close to the bottom', () => {
    assert.deepEqual(
      getRestoredMessageListScrollPlan({
        scrollHeight: 1880,
        clientHeight: 520,
        anchorScrollTop: 980,
      }),
      {
        mode: 'anchor',
        scrollTop: 980,
        bottomSpacerPx: 0,
      },
    )
  })

  it('falls back to the latest message when the restored anchor would jump too far away from the bottom', () => {
    assert.deepEqual(
      getRestoredMessageListScrollPlan({
        scrollHeight: 3600,
        clientHeight: 520,
        anchorScrollTop: 760,
      }),
      {
        mode: 'bottom',
        scrollTop: 3080,
        bottomSpacerPx: 0,
      },
    )
  })

  it('adds temporary bottom space when the last reply is too short to push the final user prompt into sticky mode by itself', () => {
    assert.deepEqual(
      getRestoredMessageListScrollPlan({
        scrollHeight: 828,
        clientHeight: 561,
        anchorScrollTop: 794,
      }),
      {
        mode: 'anchor',
        scrollTop: 794,
        bottomSpacerPx: 527,
      },
    )
  })

  it('re-pins to the new bottom when async content growth happens while the user was pinned and idle', () => {
    // Scenario: stream finished, scrollTop was at the previous bottom (580).
    // Afterwards an async block (image / code highlight / mermaid) expands the
    // list from scrollHeight=1000 to 1100. scrollTop stays at 580 because the
    // browser did not move it, but the real bottom is now 680. Since the user
    // did not scroll, auto-scroll must still want to follow.
    assert.equal(
      shouldPinToBottomAfterContentGrowth({
        previousBottomScrollTop: 580,
        currentMetrics: {
          scrollTop: 580,
          scrollHeight: 1100,
          clientHeight: 420,
        },
        wasPinned: true,
      }),
      true,
    )
  })

  it('does not re-pin after content growth if the user had already scrolled up before the growth', () => {
    assert.equal(
      shouldPinToBottomAfterContentGrowth({
        previousBottomScrollTop: 580,
        currentMetrics: {
          scrollTop: 200,
          scrollHeight: 1100,
          clientHeight: 420,
        },
        wasPinned: false,
      }),
      false,
    )
  })

  it('does not re-pin when there was no actual content growth', () => {
    assert.equal(
      shouldPinToBottomAfterContentGrowth({
        previousBottomScrollTop: 580,
        currentMetrics: {
          scrollTop: 580,
          scrollHeight: 1000,
          clientHeight: 420,
        },
        wasPinned: true,
      }),
      false,
    )
  })

  it('tolerates sub-pixel drift between previousBottomScrollTop and the old bottom position', () => {
    // The user was effectively pinned (within 1px of the bottom) when growth
    // started; we should still follow the new bottom.
    assert.equal(
      shouldPinToBottomAfterContentGrowth({
        previousBottomScrollTop: 579.4,
        currentMetrics: {
          scrollTop: 579.4,
          scrollHeight: 1100,
          clientHeight: 420,
        },
        wasPinned: true,
      }),
      true,
    )
  })

  it('identifies browser scrollTop resets caused by hidden zero-height layout instead of user scrolling', () => {
    assert.equal(
      shouldIgnoreHiddenLayoutScrollReset({
        previousScrollTop: 620,
        previousMetrics: {
          scrollHeight: 1180,
          clientHeight: 560,
        },
        currentMetrics: {
          scrollTop: 0,
          scrollHeight: 0,
          clientHeight: 0,
        },
        isVisible: false,
      }),
      true,
    )
  })

  it('does not ignore a real visible scroll back to the top', () => {
    assert.equal(
      shouldIgnoreHiddenLayoutScrollReset({
        previousScrollTop: 620,
        previousMetrics: {
          scrollHeight: 1180,
          clientHeight: 560,
        },
        currentMetrics: {
          scrollTop: 0,
          scrollHeight: 1180,
          clientHeight: 560,
        },
        isVisible: true,
      }),
      false,
    )
  })

  it('preserves auto-scroll when a hidden layout clamp reports scrollTop zero', () => {
    assert.deepEqual(
      getAutoScrollStateAfterObservedScroll({
        previousScrollTop: 620,
        currentMetrics: {
          scrollTop: 0,
          scrollHeight: 0,
          clientHeight: 0,
        },
        previousMetrics: {
          scrollHeight: 1180,
          clientHeight: 560,
        },
        previousShouldAutoScroll: true,
        isVisible: false,
      }),
      {
        lastScrollTop: 620,
        shouldAutoScroll: true,
        ignored: true,
      },
    )
  })
})

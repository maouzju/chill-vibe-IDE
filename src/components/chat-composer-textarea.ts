const readPixelValue = (value: string) => {
  const parsed = Number.parseFloat(value)
  return Number.isFinite(parsed) ? parsed : 0
}

type TextareaMetrics = {
  minHeight: number
  maxHeight: number
  maxVisibleLines: number
}

type AppliedTextareaLayout = {
  alignGrowth: boolean
  growth: number
  value: string
  clientWidth: number
  metrics: TextareaMetrics | null
  maxHeightStyle: string
  heightStyle: string
  overflowY: 'auto' | 'hidden'
}

const appliedTextareaLayouts = new WeakMap<HTMLTextAreaElement, AppliedTextareaLayout>()

const readTextareaMetrics = (
  node: HTMLTextAreaElement,
  maxVisibleLines: number,
) => {
  const computed = window.getComputedStyle(node)
  const lineHeight = readPixelValue(computed.lineHeight)
  const paddingY = readPixelValue(computed.paddingTop) + readPixelValue(computed.paddingBottom)
  const minHeight = Math.max(
    readPixelValue(computed.minHeight),
    lineHeight + paddingY,
    0,
  )
  const maxHeight = Math.max(minHeight, lineHeight * maxVisibleLines + paddingY)
  return {
    minHeight,
    maxHeight,
    maxVisibleLines,
  }
}

export const getAutoSizedTextareaLayout = ({
  scrollHeight,
  minHeight,
  maxHeight,
}: {
  scrollHeight: number
  minHeight: number
  maxHeight: number
}) => {
  const height = Math.min(Math.max(scrollHeight, minHeight), maxHeight)

  return {
    height,
    overflowY: scrollHeight > maxHeight + 1 ? 'auto' : 'hidden',
  } as const
}

export const syncComposerTextareaHeight = (
  node: HTMLTextAreaElement | null,
  options?: {
    maxVisibleLines?: number
    alignGrowth?: boolean
  },
) => {
  if (!node) {
    return 0
  }

  const clientWidth = node.clientWidth
  const previous = appliedTextareaLayouts.get(node)
  // Settings hides the board but retains its textareas. A zero-width reading
  // cannot size a draft, and even the same width can return with a new font.
  if (clientWidth === 0) {
    if (previous) previous.metrics = null
    return previous?.growth ?? 0
  }
  const maxVisibleLines = Math.max(options?.maxVisibleLines ?? 8, 1)
  const alignGrowth = options?.alignGrowth === true
  const currentValue = node.value

  if (
    previous &&
    previous.alignGrowth === alignGrowth &&
    previous.value === currentValue &&
    previous.clientWidth === clientWidth &&
    previous.metrics?.maxVisibleLines === maxVisibleLines &&
    node.style.maxHeight === previous.maxHeightStyle &&
    node.style.height === previous.heightStyle &&
    node.style.overflowY === previous.overflowY
  ) {
    return previous.growth
  }

  const metrics = previous?.metrics?.maxVisibleLines === maxVisibleLines
    ? previous.metrics
    : readTextareaMetrics(node, maxVisibleLines)
  const { minHeight, maxHeight: limit } = metrics
  // Blink rounded the field and its negative margin differently (854.15625 →
  // 854.1484375 px), moving the transcript by half a pixel on the next key.
  // Preserve the fractional baseline, including when the field reaches its cap.
  const maxHeight = alignGrowth ? minHeight + Math.ceil(limit - minHeight) : limit
  const nextMaxHeight = `${maxHeight}px`
  if (node.style.maxHeight !== nextMaxHeight) {
    node.style.maxHeight = nextMaxHeight
  }

  if (node.style.height !== 'auto') {
    node.style.height = 'auto'
  }

  // Reading scrollHeight forces layout while height is auto. At 150% DPI that
  // temporary collapse clamped the transcript's scrollTop before the next
  // height was applied. Reserve the old growth only for this measurement.
  const reserve = currentValue && alignGrowth && previous?.growth
  const margin = node.style.marginBottom ?? ''
  if (reserve) node.style.marginBottom = `${reserve}px`
  const scrollHeight = currentValue ? node.scrollHeight : 0
  if (reserve) node.style.marginBottom = margin

  // Empty drafts can report stale heights while resizing. On desktop the
  // first line also has to tolerate integer scrollHeight (34.65 → 35):
  // rounding that difference up again would move the whole footer by 1px.
  const layout =
    currentValue === '' || (alignGrowth && scrollHeight <= Math.ceil(minHeight))
      ? ({ height: minHeight, overflowY: 'hidden' } as const)
      : getAutoSizedTextareaLayout({
          scrollHeight,
          minHeight,
          maxHeight: limit,
        })

  const growth = alignGrowth ? Math.ceil(layout.height - minHeight) : layout.height - minHeight
  const nextHeight = `${alignGrowth ? minHeight + growth : layout.height}px`
  if (node.style.height !== nextHeight) {
    node.style.height = nextHeight
  }
  if (node.style.overflowY !== layout.overflowY) {
    node.style.overflowY = layout.overflowY
  }

  appliedTextareaLayouts.set(node, {
    alignGrowth,
    growth,
    value: currentValue,
    clientWidth,
    metrics,
    maxHeightStyle: nextMaxHeight,
    heightStyle: nextHeight,
    overflowY: layout.overflowY,
  })
  return growth
}

export const syncComposerLayout = (node: HTMLTextAreaElement | null, transcript?: HTMLElement | null) => {
  if (!node) return
  const alignGrowth = node.ownerDocument.documentElement.hasAttribute('data-shared-scroll-paint')
  const growth = syncComposerTextareaHeight(node, { alignGrowth })
  if (!transcript || !alignGrowth) return
  const value = growth > 0 ? `${growth}px` : ''
  if (transcript.style.getPropertyValue('--composer-growth') !== value) {
    transcript.style.setProperty('--composer-growth', value)
  }
}

export const refreshBoardComposers = (board: HTMLElement) => {
  for (const node of board.querySelectorAll<HTMLTextAreaElement>('textarea[data-composer-card-id]')) {
    const prior = appliedTextareaLayouts.get(node)
    if (prior) prior.metrics = null
    const transcript = node.closest('.card-shell')?.querySelector<HTMLElement>(':scope > .message-transcript-shell')
    syncComposerLayout(node, transcript)
  }
}

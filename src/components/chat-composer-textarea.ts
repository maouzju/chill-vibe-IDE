const readPixelValue = (value: string) => {
  const parsed = Number.parseFloat(value)
  return Number.isFinite(parsed) ? parsed : 0
}

type CachedTextareaLayout = {
  minHeight: number
  maxHeight: number
  maxVisibleLines: number
}

const cachedTextareaLayouts = new WeakMap<HTMLTextAreaElement, CachedTextareaLayout>()

type AppliedTextareaLayout = {
  alignGrowth: boolean
  growth: number
  value: string
  clientWidth: number
  maxVisibleLines: number
  maxHeightStyle: string
  heightStyle: string
  overflowY: 'auto' | 'hidden'
}

const appliedTextareaLayouts = new WeakMap<HTMLTextAreaElement, AppliedTextareaLayout>()

const readCachedTextareaLayout = (
  node: HTMLTextAreaElement,
  maxVisibleLines: number,
) => {
  const cached = cachedTextareaLayouts.get(node)
  if (cached && cached.maxVisibleLines === maxVisibleLines) {
    return cached
  }

  const computed = window.getComputedStyle(node)
  const lineHeight = readPixelValue(computed.lineHeight)
  const paddingY = readPixelValue(computed.paddingTop) + readPixelValue(computed.paddingBottom)
  const minHeight = Math.max(
    readPixelValue(computed.minHeight),
    lineHeight + paddingY,
    0,
  )
  const maxHeight = Math.max(minHeight, lineHeight * maxVisibleLines + paddingY)
  const next = {
    minHeight,
    maxHeight,
    maxVisibleLines,
  }

  cachedTextareaLayouts.set(node, next)
  return next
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

  const maxVisibleLines = Math.max(options?.maxVisibleLines ?? 8, 1)
  const { minHeight, maxHeight: limit } = readCachedTextareaLayout(node, maxVisibleLines)
  // Blink rounded the field and its negative margin differently (854.15625 →
  // 854.1484375 px), moving the transcript by half a pixel on the next key.
  // Preserve the fractional baseline, including when the field reaches its cap.
  const alignGrowth = options?.alignGrowth === true
  const maxHeight = alignGrowth ? minHeight + Math.ceil(limit - minHeight) : limit
  const currentValue = node.value
  const clientWidth = node.clientWidth
  const previous = appliedTextareaLayouts.get(node)

  if (
    previous &&
    previous.alignGrowth === alignGrowth &&
    previous.value === currentValue &&
    previous.clientWidth === clientWidth &&
    previous.maxVisibleLines === maxVisibleLines &&
    node.style.maxHeight === previous.maxHeightStyle &&
    node.style.height === previous.heightStyle &&
    node.style.overflowY === previous.overflowY
  ) {
    return previous.growth
  }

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

  // 空草稿不信 scrollHeight：瞬态布局（面板拖拽/隐藏期/拉伸对齐）可以让空
  // textarea 报出多行高度，而 (value, clientWidth) 记忆化会把这次误测永久锁住。
  const layout =
    currentValue === ''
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
    maxVisibleLines,
    maxHeightStyle: nextMaxHeight,
    heightStyle: nextHeight,
    overflowY: layout.overflowY,
  })
  return growth
}

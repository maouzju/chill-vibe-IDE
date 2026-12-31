import assert from 'node:assert/strict'
import test from 'node:test'

import { getAutoSizedTextareaLayout, syncComposerTextareaHeight } from '../src/components/chat-composer-textarea.ts'

test('multiline chat drafts grow the composer instead of forcing an internal scrollbar', () => {
  const layout = getAutoSizedTextareaLayout({
    scrollHeight: 118,
    minHeight: 32,
    maxHeight: 160,
  })

  assert.deepEqual(layout, {
    height: 118,
    overflowY: 'hidden',
  })
})

test('chat composer falls back to an internal scrollbar only after hitting its max height', () => {
  const layout = getAutoSizedTextareaLayout({
    scrollHeight: 224,
    minHeight: 32,
    maxHeight: 160,
  })

  assert.deepEqual(layout, {
    height: 160,
    overflowY: 'auto',
  })
})

test('chat composer shrinks back to its minimum height after multiline content is cleared', () => {
  const globalWithWindow = globalThis as typeof globalThis & {
    window?: Window & typeof globalThis
  }
  const originalWindow = globalWithWindow.window
  let scrollHeight = 118
  const fakeNode = {
    style: {
      height: '',
      maxHeight: '',
      overflowY: '',
    },
    value: 'initial multiline draft',
    clientWidth: 320,
  } as unknown as HTMLTextAreaElement

  Object.defineProperty(fakeNode, 'scrollHeight', {
    configurable: true,
    get: () => scrollHeight,
  })

  globalWithWindow.window = {
    getComputedStyle: () =>
      ({
        minHeight: '32px',
        height: fakeNode.style.height || '32px',
        lineHeight: '18px',
        paddingTop: '7px',
        paddingBottom: '7px',
      }) as CSSStyleDeclaration,
  } as unknown as Window & typeof globalThis

  try {
    assert.equal(syncComposerTextareaHeight(fakeNode), 86)
    assert.equal(syncComposerTextareaHeight(fakeNode), 86, 'cached drafts retain their scroll allowance')
    assert.equal(fakeNode.style.height, '118px')

    scrollHeight = 32
    fakeNode.value = ''
    assert.equal(syncComposerTextareaHeight(fakeNode), 0)

    assert.equal(fakeNode.style.height, '32px')
    assert.equal(fakeNode.style.overflowY, 'hidden')
  } finally {
    globalWithWindow.window = originalWindow
  }
})

test('an empty composer ignores a stale inflated scrollHeight and pins to its minimum height', () => {
  const globalWithWindow = globalThis as typeof globalThis & {
    window?: Window & typeof globalThis
  }
  const originalWindow = globalWithWindow.window
  const fakeNode = {
    style: {
      height: '',
      maxHeight: '',
      overflowY: '',
    },
    value: '',
    clientWidth: 320,
  } as unknown as HTMLTextAreaElement

  Object.defineProperty(fakeNode, 'scrollHeight', {
    configurable: true,
    // 瞬态布局（面板拖拽/隐藏期测量）可以让空 textarea 报出虚高 scrollHeight
    get: () => 118,
  })

  globalWithWindow.window = {
    getComputedStyle: () =>
      ({
        minHeight: '32px',
        height: fakeNode.style.height || '32px',
        lineHeight: '18px',
        paddingTop: '7px',
        paddingBottom: '7px',
      }) as CSSStyleDeclaration,
  } as unknown as Window & typeof globalThis

  try {
    syncComposerTextareaHeight(fakeNode)

    assert.equal(fakeNode.style.height, '32px')
    assert.equal(fakeNode.style.overflowY, 'hidden')
  } finally {
    globalWithWindow.window = originalWindow
  }
})

test('chat composer reuses cached metrics for repeated height syncs on the same textarea', () => {
  const globalWithWindow = globalThis as typeof globalThis & {
    window?: Window & typeof globalThis
  }
  const originalWindow = globalWithWindow.window
  let scrollHeight = 52
  let computedStyleReads = 0
  const fakeNode = {
    style: {
      height: '',
      maxHeight: '',
      overflowY: '',
    },
    value: 'short',
    clientWidth: 320,
  } as unknown as HTMLTextAreaElement

  Object.defineProperty(fakeNode, 'scrollHeight', {
    configurable: true,
    get: () => scrollHeight,
  })

  globalWithWindow.window = {
    getComputedStyle: () => {
      computedStyleReads += 1
      return ({
        minHeight: '32px',
        height: fakeNode.style.height || '32px',
        lineHeight: '18px',
        paddingTop: '7px',
        paddingBottom: '7px',
      }) as CSSStyleDeclaration
    },
  } as unknown as Window & typeof globalThis

  try {
    syncComposerTextareaHeight(fakeNode)
    scrollHeight = 84
    fakeNode.value = 'short\nand longer'
    syncComposerTextareaHeight(fakeNode)

    assert.equal(computedStyleReads, 1)
    assert.equal(fakeNode.style.height, '84px')
  } finally {
    globalWithWindow.window = originalWindow
  }
})

test('chat composer skips DOM writes when autosize layout is already current', () => {
  const globalWithWindow = globalThis as typeof globalThis & {
    window?: Window & typeof globalThis
  }
  const originalWindow = globalWithWindow.window
  const fakeStyleValues = {
    height: '',
    maxHeight: '',
    overflowY: '',
  }
  const styleWrites: string[] = []
  const style = {} as CSSStyleDeclaration

  Object.defineProperty(style, 'height', {
    configurable: true,
    get: () => fakeStyleValues.height,
    set: (value) => {
      fakeStyleValues.height = value
      styleWrites.push(`height:${value}`)
    },
  })
  Object.defineProperty(style, 'maxHeight', {
    configurable: true,
    get: () => fakeStyleValues.maxHeight,
    set: (value) => {
      fakeStyleValues.maxHeight = value
      styleWrites.push(`maxHeight:${value}`)
    },
  })
  Object.defineProperty(style, 'overflowY', {
    configurable: true,
    get: () => fakeStyleValues.overflowY,
    set: (value) => {
      fakeStyleValues.overflowY = value
      styleWrites.push(`overflowY:${value}`)
    },
  })

  const fakeNode = {
    style,
    value: 'stable draft',
    clientWidth: 320,
    scrollHeight: 52,
  } as unknown as HTMLTextAreaElement

  globalWithWindow.window = {
    getComputedStyle: () =>
      ({
        minHeight: '32px',
        height: fakeStyleValues.height || '32px',
        lineHeight: '18px',
        paddingTop: '7px',
        paddingBottom: '7px',
      }) as CSSStyleDeclaration,
  } as unknown as Window & typeof globalThis

  try {
    syncComposerTextareaHeight(fakeNode)
    styleWrites.length = 0

    syncComposerTextareaHeight(fakeNode)

    assert.deepEqual(styleWrites, [])
  } finally {
    globalWithWindow.window = originalWindow
  }
})

test('desktop growth stays in whole pixels even at a fractional one-line height and cap', () => {
  const original = globalThis.window
  const node = {
    style: { height: '', maxHeight: '', overflowY: '' },
    value: 'wrapped',
    clientWidth: 400,
    scrollHeight: 47,
  }
  const field = node as unknown as HTMLTextAreaElement
  try {
    globalThis.window = {
      getComputedStyle: () => ({ minHeight: '30.4px', lineHeight: '18.56px', paddingTop: '4.8px', paddingBottom: '4.8px' }),
    } as unknown as typeof window
    assert.equal(syncComposerTextareaHeight(field, { alignGrowth: true }), 17)
    assert.equal(node.style.height, '47.4px')
    node.value = 'long'
    Object.defineProperty(node, 'scrollHeight', {
      get: () => {
        assert.equal(field.style.height, 'auto')
        assert.equal(field.style.marginBottom, '17px', 'measurement must not collapse the previous row')
        return 301
      },
      configurable: true,
    })
    assert.equal(syncComposerTextareaHeight(field, { alignGrowth: true }), 128)
    assert.equal(field.style.marginBottom, '')
    Object.defineProperty(node, 'scrollHeight', { value: 301 })
    assert.equal(node.style.height, '158.4px')
    assert.equal(node.style.maxHeight, node.style.height)
    assert.equal(node.style.overflowY, 'auto')
    syncComposerTextareaHeight(field)
    assert.equal(Number.parseFloat(node.style.height).toFixed(2), '158.08')
  } finally {
    globalThis.window = original
  }
})

test('a hidden board preserves its last draft size and remeasures on return at the same width', () => {
  const original = globalThis.window
  const node = {
    style: { height: '', maxHeight: '', overflowY: '' },
    value: 'unchanged draft', clientWidth: 350, scrollHeight: 300,
  }
  const field = node as unknown as HTMLTextAreaElement
  let lineHeight = '18px'
  try {
    globalThis.window = {
      getComputedStyle: () => ({ minHeight: '32px', lineHeight, paddingTop: '7px', paddingBottom: '7px' }),
    } as unknown as typeof window
    assert.equal(syncComposerTextareaHeight(field), 126)
    node.clientWidth = 0
    node.scrollHeight = 0
    lineHeight = '24px'
    assert.equal(syncComposerTextareaHeight(field), 126)
    assert.equal(node.style.height, '158px')
    node.clientWidth = 350
    node.scrollHeight = 300
    assert.equal(syncComposerTextareaHeight(field), 168)
    assert.equal(node.style.height, '206px')
  } finally {
    globalThis.window = original
  }
})

test('rounded scrollHeight does not add a pixel to the first line on desktop', () => {
  const original = globalThis.window
  const node = {
    style: { height: '', maxHeight: '', overflowY: '', marginBottom: '' },
    value: '', clientWidth: 350, scrollHeight: 35,
  }
  const field = node as unknown as HTMLTextAreaElement
  try {
    globalThis.window = {
      getComputedStyle: () => ({ minHeight: '30px', lineHeight: '24.75px', paddingTop: '5px', paddingBottom: '5px' }),
    } as unknown as typeof window
    const sync = () => syncComposerTextareaHeight(field, { alignGrowth: true })
    assert.equal(sync(), 0)
    node.value = '字'
    assert.equal(sync(), 0)
    assert.equal(node.style.height, '34.75px')
    node.value = '字\n字'
    node.scrollHeight = 60
    assert.equal(sync(), 26)
    node.value = '字'
    node.scrollHeight = 35
    assert.equal(sync(), 0)
  } finally {
    globalThis.window = original
  }
})

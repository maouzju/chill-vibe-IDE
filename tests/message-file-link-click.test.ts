import assert from 'node:assert/strict'
import test from 'node:test'

import {
  isMessageImageReferencePath,
  resolveFileReferenceClickAction,
  resolveMessageLinkAction,
} from '../src/components/message-file-reference.ts'

const WORKSPACE = 'D:/Git/chill-vibe'

// 2026-12-08 用户要求：我们是 ADE，不是 IDE。正文里的文本文件引用左键不再打开
// 编辑器 tab（左键常误触），改成纯展示 + 右键菜单里「打开文件」。
test('tags workspace file links without opening an editor tab on left click', () => {
  assert.deepEqual(
    resolveMessageLinkAction({ href: 'src/state.ts', workspacePath: WORKSPACE, canOpenInEditor: true }),
    { kind: 'file-reference', openPath: 'src/state.ts', line: undefined },
  )
  assert.deepEqual(
    resolveMessageLinkAction({
      href: 'D:\\Git\\chill-vibe\\src\\state.ts#L42',
      workspacePath: WORKSPACE,
      canOpenInEditor: true,
    }),
    { kind: 'file-reference', openPath: 'src/state.ts', line: 42 },
  )
})

test('opens local image links in the lightbox instead of a new editor tab when image preview is available', () => {
  assert.equal(isMessageImageReferencePath('tools/out/settings.png'), true)
  assert.equal(isMessageImageReferencePath('assets/logo.SVG'), true)
  assert.equal(isMessageImageReferencePath('src/state.ts'), false)

  assert.deepEqual(
    resolveMessageLinkAction({
      href: 'tools/out/settings.png',
      workspacePath: WORKSPACE,
      canOpenInEditor: true,
      canPreviewImage: true,
    }),
    { kind: 'preview-image', openPath: 'tools/out/settings.png' },
  )
  assert.deepEqual(
    resolveMessageLinkAction({
      href: 'D:\\Git\\chill-vibe\\tools\\out\\settings-pt.png',
      workspacePath: WORKSPACE,
      canOpenInEditor: true,
      canPreviewImage: true,
    }),
    { kind: 'preview-image', openPath: 'tools/out/settings-pt.png' },
  )
  assert.deepEqual(
    resolveMessageLinkAction({
      href: 'tools/out/settings.png',
      workspacePath: WORKSPACE,
      canOpenInEditor: true,
      canPreviewImage: true,
      altKey: true,
    }),
    { kind: 'reveal', href: 'tools/out/settings.png' },
  )
})

test('alt-click keeps the reveal-in-explorer escape hatch', () => {
  assert.deepEqual(
    resolveMessageLinkAction({
      href: 'src/state.ts',
      workspacePath: WORKSPACE,
      canOpenInEditor: true,
      altKey: true,
    }),
    { kind: 'reveal', href: 'src/state.ts' },
  )
})

test('falls back to reveal when the target is not an openable file', () => {
  assert.deepEqual(
    resolveMessageLinkAction({ href: 'docs/specs', workspacePath: WORKSPACE, canOpenInEditor: true }),
    { kind: 'reveal', href: 'docs/specs' },
  )
  assert.deepEqual(
    resolveMessageLinkAction({ href: 'src/state.ts', workspacePath: '', canOpenInEditor: true }),
    { kind: 'reveal', href: 'src/state.ts' },
  )
})

test('keeps the current reveal behaviour when no editor handler is mounted', () => {
  assert.deepEqual(
    resolveMessageLinkAction({ href: 'src/state.ts', workspacePath: WORKSPACE, canOpenInEditor: false }),
    { kind: 'reveal', href: 'src/state.ts' },
  )
})

test('routes external links and ignores empty or anchor-only hrefs', () => {
  assert.deepEqual(
    resolveMessageLinkAction({ href: 'https://example.com', workspacePath: WORKSPACE, canOpenInEditor: true }),
    { kind: 'external', href: 'https://example.com' },
  )
  assert.deepEqual(
    resolveMessageLinkAction({ href: '  ', workspacePath: WORKSPACE, canOpenInEditor: true }),
    { kind: 'none' },
  )
  assert.deepEqual(
    resolveMessageLinkAction({ href: '#section', workspacePath: WORKSPACE, canOpenInEditor: true }),
    { kind: 'none' },
  )
})

// 症状（2026-12-01）：Markdown 里的 PNG 链接已走灯箱，但工具卡 / 改动汇总 / 编辑列表里的
// 同一张 PNG 仍然新开一个看图 tab。这些行不经过 resolveMessageLinkAction，统一用这个判定。
test('file rows in tool cards and change summaries open images in the lightbox, other files in the editor', () => {
  assert.equal(
    resolveFileReferenceClickAction({ openPath: 'tools/out/settings.png', canPreviewImage: true }),
    'preview-image',
  )
  assert.equal(
    resolveFileReferenceClickAction({ openPath: 'D:/Git/other/shot.PNG', canPreviewImage: true }),
    'preview-image',
  )
  assert.equal(
    resolveFileReferenceClickAction({ openPath: 'src/state.ts', canPreviewImage: true }),
    'open-editor',
  )
  // 没有灯箱宿主时保持旧行为：交给编辑器 tab。
  assert.equal(
    resolveFileReferenceClickAction({ openPath: 'tools/out/settings.png', canPreviewImage: false }),
    'open-editor',
  )
})

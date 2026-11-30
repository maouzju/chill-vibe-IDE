import assert from 'node:assert/strict'
import test from 'node:test'

import {
  isMessageImageReferencePath,
  resolveMessageLinkAction,
} from '../src/components/message-file-reference.ts'

const WORKSPACE = 'D:/Git/chill-vibe'

test('opens workspace files in the built-in editor when a handler is available', () => {
  assert.deepEqual(
    resolveMessageLinkAction({ href: 'src/state.ts', workspacePath: WORKSPACE, canOpenInEditor: true }),
    { kind: 'open-editor', openPath: 'src/state.ts', line: undefined },
  )
  assert.deepEqual(
    resolveMessageLinkAction({
      href: 'D:\\Git\\chill-vibe\\src\\state.ts#L42',
      workspacePath: WORKSPACE,
      canOpenInEditor: true,
    }),
    { kind: 'open-editor', openPath: 'src/state.ts', line: 42 },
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

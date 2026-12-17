import assert from 'node:assert/strict'
import { readdir, readFile } from 'node:fs/promises'
import test from 'node:test'

import {
  createNodeTestArgs,
  detectNodeTestForceExitSupport,
  parseRegisteredTestFiles,
  resolveDefaultConcurrency,
  resolveFocusedTestFiles,
} from '../scripts/run-node-tests.mjs'

test('each test file is registered exactly once across the Node and Electron runners', async () => {
  const [files, manifest, runtime, performance] = await Promise.all([
    readdir('tests', { recursive: true }),
    readFile('tests/index.test.ts', 'utf8'),
    readFile('scripts/run-electron-runtime-tests.ps1', 'utf8'),
    readFile('scripts/run-electron-chat-performance.ps1', 'utf8'),
  ])
  const expected = files
    .filter(file => file !== 'index.test.ts' && /\.test\.[cm]?[jt]sx?$/u.test(file))
    .map(file => 'tests/' + file.replaceAll('\\', '/'))
  const desktop = [runtime, performance].flatMap(script =>
    [...script.replace(/^\s*#.*$/gmu, '').matchAll(/['"](tests\/[^'"]+\.test\.[cm]?[jt]sx?)['"]/gu)]
      .map(match => match[1]),
  )
  assert.deepEqual([...parseRegisteredTestFiles(manifest), ...desktop].sort(), expected.sort())
})

test('node test runner parses the index manifest in registration order', () => {
  const source = `
import './alpha.test.ts'
import './nested-name.test.tsx'
import './legacy.test.js'
import './not-a-test.ts'
`

  assert.deepEqual(parseRegisteredTestFiles(source), [
    'tests/alpha.test.ts',
    'tests/nested-name.test.tsx',
    'tests/legacy.test.js',
  ])
})

test('node test runner only accepts focused files registered by the manifest', () => {
  const registered = ['tests/alpha.test.ts', 'tests/beta.test.ts']

  assert.deepEqual(resolveFocusedTestFiles(registered, ['alpha.test.ts']), ['tests/alpha.test.ts'])
  assert.deepEqual(resolveFocusedTestFiles(registered, ['tests/beta.test.ts']), [
    'tests/beta.test.ts',
  ])
  assert.deepEqual(resolveFocusedTestFiles(registered, ['alpha.test.ts beta.test.ts']), [
    'tests/alpha.test.ts',
    'tests/beta.test.ts',
  ])
  assert.throws(
    () => resolveFocusedTestFiles(registered, ['missing.test.ts']),
    /not registered/u,
  )
})

test('node test runner enables bounded file-level concurrency and supported force-exit cleanup', () => {
  assert.equal(resolveDefaultConcurrency('win32', 16), 2)
  assert.equal(resolveDefaultConcurrency('linux', 16), 4)
  assert.equal(resolveDefaultConcurrency('win32', 1), 1)
  assert.deepEqual(createNodeTestArgs(['tests/alpha.test.ts'], 3, true), [
    '--import',
    'tsx',
    '--test',
    '--test-force-exit',
    '--test-concurrency=3',
    'tests/alpha.test.ts',
  ])
  assert.equal(createNodeTestArgs(['tests/alpha.test.ts'], 3, false).includes('--test-force-exit'), false)
  assert.equal(
    detectNodeTestForceExitSupport('node', () => ({ status: 0, error: undefined })),
    true,
  )
  assert.equal(
    detectNodeTestForceExitSupport('node', () => ({ status: 9, error: undefined })),
    false,
  )
})

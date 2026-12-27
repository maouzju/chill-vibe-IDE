import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import test from 'node:test'

import {
  createElectronBuilderArgs,
  createProductionStagingPackageJson,
  isDirectExecution,
  shouldUseProductionDependencyStaging,
  selectReleaseDirsToPrune,
} from '../scripts/build-timestamped-release.mjs'

test('stable rendering is an explicit ZIP variant and cannot silently affect other targets', () => {
  const run = (...args: string[]) => spawnSync(process.execPath, [
    'scripts/build-timestamped-release.mjs', '--dry-run', ...args,
  ], { encoding: 'utf8' })
  const stable = run('--stable-rendering')
  assert.equal(stable.status, 0, stable.stderr)
  assert.match(stable.stdout, /release-\d{8}-\d{6}-stable\b/)
  assert.match(stable.stdout, /-win-stable\.zip/)
  const normal = run()
  assert.equal(normal.status, 0, normal.stderr)
  assert.doesNotMatch(normal.stdout, /-stable\b/)
  for (const target of ['nsis', 'portable']) {
    const other = run('--stable-rendering', '--target', target)
    assert.notEqual(other.status, 0)
    assert.match(other.stderr, /ZIP/)
  }
})

// dist/ accumulated 49 release-* dirs / 31GB (2026-07-07) because each ~636MB
// build was never cleaned up. These pin the pruning decision: keep the newest N,
// delete the rest, never touch the just-built dir, and fail safe (keep all) on a
// bad keep value so an accidental 0 cannot wipe every build.

test('keeps the newest N release dirs and prunes the rest', () => {
  const dirs = [
    'release-20260625-093005',
    'release-20260706-115623',
    'release-20260707-165148',
    'release-20260707-230900',
  ]
  const pruned = selectReleaseDirsToPrune(dirs, 2)
  assert.deepEqual(pruned, ['release-20260625-093005', 'release-20260706-115623'])
})

test('never prunes protected dirs (e.g. the just-built one)', () => {
  const dirs = [
    'release-20260625-093005',
    'release-20260706-115623',
    'release-20260707-230900',
  ]
  // keep=1 would normally drop everything but the newest, but the protected
  // just-built dir must survive regardless.
  const pruned = selectReleaseDirsToPrune(dirs, 1, ['release-20260625-093005'])
  assert.ok(!pruned.includes('release-20260625-093005'))
})

test('keep < 1 disables pruning (fail safe against an accidental 0)', () => {
  const dirs = ['release-20260625-093005', 'release-20260707-230900']
  assert.deepEqual(selectReleaseDirsToPrune(dirs, 0), [])
  assert.deepEqual(selectReleaseDirsToPrune(dirs, -3), [])
  assert.deepEqual(selectReleaseDirsToPrune(dirs, Number.NaN), [])
})

test('ignores non-release directories entirely', () => {
  const dirs = ['win-unpacked', 'builder-debug', 'release-20260707-230900', 'node_modules']
  const pruned = selectReleaseDirsToPrune(dirs, 1)
  assert.deepEqual(pruned, [])
})

test('sorts chronologically by timestamped name, not insertion order', () => {
  const dirs = [
    'release-20260707-230900',
    'release-20260625-093005',
    'release-20260707-165148',
  ]
  const pruned = selectReleaseDirsToPrune(dirs, 1)
  // newest is 20260707-230900; the two older ones are pruned
  assert.deepEqual(pruned.sort(), ['release-20260625-093005', 'release-20260707-165148'])
})

test('handles suffixed release dir names', () => {
  const dirs = [
    'release-20260707-120000-demo',
    'release-20260707-230900',
  ]
  const pruned = selectReleaseDirsToPrune(dirs, 1)
  assert.deepEqual(pruned, ['release-20260707-120000-demo'])
})

test('packaging module only executes its CLI for the direct entrypoint', () => {
  const moduleUrl = new URL('../scripts/build-timestamped-release.mjs', import.meta.url)
  const modulePath = fileURLToPath(moduleUrl)

  assert.equal(isDirectExecution(moduleUrl.href, modulePath), true)
  assert.equal(isDirectExecution(moduleUrl.href, fileURLToPath(import.meta.url)), false)
  assert.equal(isDirectExecution(moduleUrl.href, undefined), false)
})

test('zip packaging asks electron-builder for an unpacked directory only', () => {
  const zipArgs = createElectronBuilderArgs('zip', 'dist/release-example')
  const installerArgs = createElectronBuilderArgs('nsis', 'dist/release-example', '36.9.5')

  assert.deepEqual(zipArgs.slice(0, 3), [
    'node_modules/electron-builder/cli.js',
    '--win',
    '--dir',
  ])
  assert.equal(zipArgs.includes('zip'), false)
  assert.deepEqual(installerArgs.slice(0, 3), [
    'node_modules/electron-builder/cli.js',
    '--win',
    'nsis',
  ])
  assert.equal(installerArgs.includes('--config.electronVersion=36.9.5'), true)
})

test('production staging metadata forces npm collection after the frozen pnpm install', () => {
  const rootPackageJson = {
    name: 'fixture',
    version: '1.0.0',
    scripts: { build: 'ignored in staging' },
    devDependencies: { electron: '^36.0.0' },
    dependencies: { strtok3: '^7.0.0' },
    build: {
      afterPack: 'scripts/electron-builder-after-pack.cjs',
      files: ['dist/**/*'],
    },
  }

  const staged = createProductionStagingPackageJson(rootPackageJson, '36.9.5')
  const stagedBuild = staged.build as Record<string, unknown>

  assert.equal(staged.packageManager, 'npm@10')
  assert.equal('scripts' in staged, false)
  assert.equal('devDependencies' in staged, false)
  assert.deepEqual(staged.dependencies, rootPackageJson.dependencies)
  assert.equal(stagedBuild.afterPack, undefined)
  assert.equal(stagedBuild.electronVersion, '36.9.5')
  // The helper must not mutate the full package metadata used by pnpm's
  // frozen-lockfile install.
  assert.equal(rootPackageJson.build.afterPack, 'scripts/electron-builder-after-pack.cjs')
  assert.equal(rootPackageJson.devDependencies.electron, '^36.0.0')
})

test('production dependency staging is limited to zip builds so installer hooks run before packaging', () => {
  assert.equal(shouldUseProductionDependencyStaging('zip', false), true)
  assert.equal(shouldUseProductionDependencyStaging('nsis', false), false)
  assert.equal(shouldUseProductionDependencyStaging('portable', false), false)
  assert.equal(shouldUseProductionDependencyStaging('zip', true), false)
})

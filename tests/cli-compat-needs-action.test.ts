import assert from 'node:assert/strict'
import test from 'node:test'

import {
  cliCompatBehindRecommended,
  cliCompatNeedsAction,
  cliCompatNeedsPrompt,
  compareCliVersions,
  isCliVersionInRange,
  compatibleCliVersions,
  type CliCompatEntry,
} from '../shared/cli-compat.ts'

// 2026-09-23 用户截图：系统 CLI 已经就是兼容版本，还在提示「下载兼容版并切换」。
const base: CliCompatEntry = {
  provider: 'claude',
  compatibleVersion: '2.1.280',
  installed: false,
  active: false,
  activeVersion: null,
  systemVersion: '2.1.280',
  task: null,
}

test('system CLI already on the compatible version needs no switch', () => {
  assert.equal(cliCompatNeedsAction(base), false)
})

test('mismatched system CLI or stale compat copy still needs action', () => {
  assert.equal(cliCompatNeedsAction({ ...base, systemVersion: '2.1.200' }), true)
  assert.equal(cliCompatNeedsAction({ ...base, systemVersion: null }), true)
  assert.equal(
    cliCompatNeedsAction({ ...base, systemVersion: '2.1.200', installed: true, active: true, activeVersion: '2.1.100' }),
    true,
  )
})

test('using the compatible private copy needs no action', () => {
  assert.equal(
    cliCompatNeedsAction({ ...base, systemVersion: '2.1.200', installed: true, active: true, activeVersion: '2.1.280' }),
    false,
  )
})

// 2026-09-29：每个 IDE 版本兼容一个 CLI 区间 [minCompatibleVersion, compatibleVersion]，
// IDE 升级抬了推荐版本后，系统 CLI 或旧兼容副本只要还在区间内就不催用户更新。
const ranged: CliCompatEntry = { ...base, compatibleVersion: '2.1.284', minCompatibleVersion: '2.1.280' }

test('system CLI inside the verified range needs no action', () => {
  assert.equal(cliCompatNeedsAction({ ...ranged, systemVersion: '2.1.280' }), false)
  assert.equal(cliCompatNeedsAction({ ...ranged, systemVersion: '2.1.282' }), false)
  assert.equal(cliCompatNeedsAction({ ...ranged, systemVersion: '2.1.284' }), false)
})

test('system CLI outside the verified range still needs action', () => {
  assert.equal(cliCompatNeedsAction({ ...ranged, systemVersion: '2.1.279' }), true)
  assert.equal(cliCompatNeedsAction({ ...ranged, systemVersion: '2.1.285' }), true)
  assert.equal(cliCompatNeedsAction({ ...ranged, systemVersion: '2.2.0' }), true)
})

test('an older compat copy still inside the range keeps working without re-download', () => {
  assert.equal(
    cliCompatNeedsAction({ ...ranged, systemVersion: null, installed: false, active: false, activeVersion: '2.1.280' }),
    false,
  )
  assert.equal(
    cliCompatNeedsAction({ ...ranged, systemVersion: '2.1.284', installed: false, active: false, activeVersion: '2.1.100' }),
    true,
  )
})

test('versions compare numerically, not lexically', () => {
  assert.equal(compareCliVersions('0.158.0', '0.156.1') > 0, true)
  assert.equal(compareCliVersions('2.1.100', '2.1.99') > 0, true)
  assert.equal(compareCliVersions('0.158.0', '0.158.0'), 0)
  assert.equal(isCliVersionInRange('0.157.2', '0.156.1', '0.158.0'), true)
  assert.equal(isCliVersionInRange(null, '0.156.1', '0.158.0'), false)
})

// 2026-11-10 用户实测：默认模型 claude-fable-5-2 在 CLI 2.1.280 上直接 400
//   「Claude Code 2.1.280 does not support this model; version 2.1.290 or newer is required」，
//   而 2.1.280 当时还在兼容区间里，设置面板和健康灯都不提示升级。
test('claude compat floor covers the CLI version the default Fable 5.2 model requires', () => {
  const { version, minVersion } = compatibleCliVersions.claude
  assert.equal(compareCliVersions(minVersion, '2.1.290') >= 0, true)
  assert.equal(compareCliVersions(version, minVersion) >= 0, true)
  assert.equal(
    cliCompatNeedsAction({ ...base, compatibleVersion: version, minCompatibleVersion: minVersion, systemVersion: '2.1.280' }),
    true,
  )
})

// 2026-12-24 官方发布说明：Opus 5.6 / Sonnet 5.6 自 CLI 2.1.354 起成为默认模型，官方建议 2.1.354+。
//   默认卡就是 Opus 5.6，Sonnet 5.6 也在主/子代理列表里；2.1.322 旧兼容副本必须被提示升级。
test('claude compat floor covers the CLI version Opus 5.6 and Sonnet 5.6 require', () => {
  const { version, minVersion } = compatibleCliVersions.claude
  assert.equal(compareCliVersions(minVersion, '2.1.354') >= 0, true)
  assert.equal(compareCliVersions(version, minVersion) >= 0, true)
  assert.equal(
    cliCompatNeedsAction({ ...base, compatibleVersion: version, minCompatibleVersion: minVersion, systemVersion: '2.1.322' }),
    true,
  )
  assert.equal(
    cliCompatNeedsAction({ ...base, compatibleVersion: version, minCompatibleVersion: minVersion, systemVersion: '2.1.354' }),
    false,
    '2.1.354 stays usable inside the range',
  )
  // 但 2.1.354 低于推荐版，升级 IDE 后要建议对齐推荐版（2026-12-24 用户要求）。
  assert.equal(
    cliCompatBehindRecommended({ ...base, compatibleVersion: version, minCompatibleVersion: minVersion, systemVersion: '2.1.354' }),
    true,
  )
  assert.equal(
    cliCompatBehindRecommended({ ...base, compatibleVersion: version, minCompatibleVersion: minVersion, systemVersion: version }),
    false,
  )
  assert.equal(
    cliCompatNeedsPrompt({ ...base, compatibleVersion: version, minCompatibleVersion: minVersion, systemVersion: '2.1.354' }),
    true,
  )
})

test('behind-recommended covers in-range older CLI but never out-of-range or missing ones', () => {
  const older = { ...ranged, systemVersion: '2.1.280' }
  assert.equal(cliCompatBehindRecommended(older), true)
  assert.equal(cliCompatBehindRecommended({ ...ranged, systemVersion: '2.1.284' }), false)
  assert.equal(cliCompatBehindRecommended({ ...ranged, systemVersion: '2.1.279' }), false)
  assert.equal(cliCompatBehindRecommended({ ...ranged, systemVersion: '2.1.285' }), false)
  assert.equal(cliCompatBehindRecommended({ ...ranged, systemVersion: null }), false)
  // 旧兼容副本在区间内同理。
  assert.equal(cliCompatBehindRecommended({ ...ranged, activeVersion: '2.1.282', systemVersion: null }), true)
  assert.equal(cliCompatBehindRecommended({ ...ranged, activeVersion: '2.1.284', systemVersion: '2.1.280' }), false)
})

import { reminderKey, shouldRemind } from '../src/cli-compat-reminder.ts'

test('compat reminder requires a known mismatch and expires only temporary dismissal', () => {
  const old = { ...base, systemVersion: '1.0.0' }
  assert.equal(shouldRemind(old, null, 100), true)
  assert.equal(shouldRemind(old, '101', 100), false)
  assert.equal(shouldRemind(old, '101', 101), true)
  assert.equal(shouldRemind(old, 'confirmed', 999999999), false)
  assert.equal(shouldRemind(base, null, 100), false)
  // 区间内但低于推荐版本也要提醒；换了推荐版本号后旧的「不再提醒」不再压住它。
  const behind = { ...ranged, systemVersion: '2.1.280' }
  assert.equal(shouldRemind(behind, null, 100), true)
  assert.notEqual(reminderKey(behind), reminderKey({ ...behind, compatibleVersion: '2.1.300' }))
  assert.equal(shouldRemind(behind, 'confirmed', 100), false)
  assert.equal(shouldRemind({ ...old, systemVersion: null }, null, 100), false)
  assert.equal(shouldRemind({ ...old, active: true, activeVersion: base.compatibleVersion }, null, 100), false)
  assert.equal(shouldRemind({ ...old, task: { status: 'running', message: '' } }, null, 100), false)
  assert.notEqual(reminderKey(old), reminderKey({ ...old, systemVersion: '1.1.0' }))
  assert.notEqual(reminderKey(old), reminderKey({ ...old, compatibleVersion: '2.2.0' }))
  assert.notEqual(reminderKey(old), reminderKey({ ...old, provider: 'codex' }))
})

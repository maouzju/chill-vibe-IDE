import assert from 'node:assert/strict'
import test from 'node:test'

import { buildCodexAppServerArgs } from '../server/providers.ts'

test('codex app-server launch args omit the optional --listen flag for legacy CLI compatibility', () => {
  const args = buildCodexAppServerArgs(['-c', 'model_provider="switch"'])

  assert.deepEqual(args, ['-c', 'model_provider="switch"', 'app-server'])
  assert.equal(args.includes('--listen'), false)
})

test('Astra keeps the user-configured Codex context window instead of forcing one', () => {
  // 2026-12-12 真机：用户 config.toml 顶部 model_context_window=1000000，CLI 上报 828400。
  // 这里只证明 app-server 启动参数原样透传，没有追加任何窗口覆盖值。
  const runtimeArgs = ['-c', 'model_context_window=1000000']
  assert.deepEqual(buildCodexAppServerArgs(runtimeArgs), [...runtimeArgs, 'app-server'])
  assert.equal(buildCodexAppServerArgs(runtimeArgs).some((arg) => /model_context_window=(?!1000000)/.test(arg)), false)
  assert.deepEqual(buildCodexAppServerArgs(), ['app-server'])
})

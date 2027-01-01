import assert from 'node:assert/strict'
import test from 'node:test'
import { getModelOptions, isToolCardModel } from '../shared/models.ts'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { prepareCodexInstructions } from '../server/codex-instructions.ts'
import type { ChatRequest } from '../shared/schema.ts'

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

test('Codex defaults start and resume to the exact account model maximum unless explicitly configured', async t => {
  const home = await mkdtemp(path.join(os.tmpdir(), 'cv-window-'))
  t.after(() => rm(home, { recursive: true, force: true }))
  const model = 'example'
  const cache = path.join(home, 'models_cache.json')
  const resolve = async (config: Record<string, unknown> | null) => {
    const prepare = await prepareCodexInstructions(
      { model, workspacePath: home } as ChatRequest, '', async () => ({ config }),
      async () => undefined, { CODEX_HOME: home }, () => {},
    )
    const { start, resume } = prepare('host')
    return [start, resume].map(params => Reflect.get(params, 'config'))
  }
  await writeFile(cache, JSON.stringify({ models: [
    { slug: 'example-alt', context_window: 100, max_context_window: 900 },
    { slug: model, context_window: 200, max_context_window: 615, effective_context_window_percent: 80 },
  ] }))
  assert.deepEqual(await resolve({ model_context_window: null }), Array(2).fill({ model_context_window: 615 }))
  assert.deepEqual(await resolve({ model_context_window: 300 }), [undefined, undefined])
  assert.deepEqual(await resolve({ model_provider: 'custom' }), [undefined, undefined])
  assert.deepEqual(await resolve(null), [undefined, undefined])
  await writeFile(cache, JSON.stringify({ models: [{ slug: model, context_window: 200 }] }))
  assert.deepEqual(await resolve({}), [undefined, undefined])
})

test('all Codex families including configured and CLI defaults use their own cap', async t => {
  const home = await mkdtemp(path.join(os.tmpdir(), 'cv-families-'))
  t.after(() => rm(home, { recursive: true, force: true }))
  const ids = getModelOptions('codex').map(o => o.model).filter(id => id && !isToolCardModel(id))
  const models = [...ids, 'future-model'].map((slug, i) => ({ slug, max_context_window: 300000 + i * 10000 }))
  await writeFile(path.join(home, 'models_cache.json'), JSON.stringify({ models }))
  const resolve = async (model: string, configured?: string, available = true) => {
    const prepare = await prepareCodexInstructions(
      { model, workspacePath: home } as ChatRequest, '', async method => {
        if (method === 'config/read') return { config: { model: configured } }
        if (!available) throw new Error('list unavailable')
        return { data: [{ model: ids[0], isDefault: false }, { model: 'future-model', isDefault: true }] }
      }, async () => undefined, { CODEX_HOME: home }, () => {},
    )
    const { start, resume } = prepare('host')
    return [start.config?.model_context_window, resume.config?.model_context_window]
  }
  for (const { slug, max_context_window: max } of models) {
    assert.deepEqual(await resolve(slug, 'future-model'), [max, max], slug)
    assert.deepEqual(await resolve('', slug), [max, max], slug)
  }
  assert.deepEqual(await resolve(''), Array(2).fill(models.at(-1)?.max_context_window))
  assert.deepEqual(await resolve('', undefined, false), [undefined, undefined])
})

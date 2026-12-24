import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { describe, it } from 'node:test'

import { normalizeAppSettings } from '../shared/default-state.ts'
import { getProviderLabel } from '../shared/i18n.ts'
import {
  DEFAULT_GEMINI_MODEL,
  getDefaultModel,
  getModelOptions,
  isModelPickerOptionVisible,
  resolveSlashModel,
} from '../shared/models.ts'
import { appSettingsSchema } from '../shared/schema.ts'
import {
  buildGeminiArgs,
  buildGeminiPrompt,
  classifyGeminiErrorRecovery,
  createGeminiStreamParser,
  isGeminiStaleResumedSession,
  resolveGeminiProjectTempDir,
  resolveGeminiReadableDirectories,
  stageGeminiAttachmentPaths,
} from '../server/gemini-runtime.ts'
import { extractGeminiSessionContextUsage, GEMINI_CLI_TOKEN_LIMIT } from '../server/gemini-session-usage.ts'

const baseRequest = {
  provider: 'gemini' as const,
  workspacePath: 'D:/tmp',
  model: 'gemini-3.8-flash',
  prompt: 'hello',
  systemPrompt: '',
  attachments: [],
  language: 'zh-CN' as const,
}

const createSink = () => {
  const calls: Array<[string, unknown]> = []
  return {
    calls,
    sink: {
      onSession: (sessionId: string) => calls.push(['session', sessionId]),
      onDelta: (content: string) => calls.push(['delta', content]),
      onLog: (message: string) => calls.push(['log', message]),
      onAssistantMessage: (message: unknown) => calls.push(['assistant', message]),
      onActivity: (activity: unknown) => calls.push(['activity', activity]),
      onDone: (payload?: unknown) => calls.push(['done', payload]),
      onError: (message: string) => calls.push(['error', message]),
    },
  }
}

describe('gemini provider catalog', () => {
  it('lists the latest Gemini models in the picker and defaults to 3.8 Flash', () => {
    const visible = getModelOptions('gemini')
      .filter((option) => isModelPickerOptionVisible(option) && option.model)
      .map((option) => option.model)
    assert.deepEqual(visible, [
      'gemini-4-carbon',
      'gemini-4-hydrogen',
      'gemini-4-argon',
      'gemini-4-neon',
      'gemini-3.1-pro-preview',
      'gemini-3.8-flash',
      'gemini-3-flash-preview',
      'gemini-3.5-flash-lite',
      'gemini-3.1-flash-lite',
    ])
    assert.equal(DEFAULT_GEMINI_MODEL, 'gemini-3.8-flash')
    assert.equal(getDefaultModel('gemini'), 'gemini-3.8-flash')
    assert.equal(resolveSlashModel('gemini', 'carbon'), 'gemini-4-carbon')
    assert.equal(resolveSlashModel('gemini', 'hydrogen'), 'gemini-4-hydrogen')
    assert.equal(resolveSlashModel('gemini', 'argon'), 'gemini-4-argon')
    assert.equal(resolveSlashModel('gemini', 'neon'), 'gemini-4-neon')
    assert.equal(resolveSlashModel('gemini', '3-flash'), 'gemini-3-flash-preview')
    assert.equal(resolveSlashModel('gemini', 'flash'), 'gemini-3.8-flash')
    assert.equal(getProviderLabel('en', 'gemini'), 'Gemini')
  })

  it('upgrades saved settings without a gemini key', () => {
    const legacy = appSettingsSchema.parse({
      requestModels: { codex: 'gpt-6.1-sol', claude: 'claude-opus-5-5' },
    })
    assert.equal(legacy.requestModels.gemini, DEFAULT_GEMINI_MODEL)
    const normalized = normalizeAppSettings({
      requestModels: { codex: 'gpt-6.1-sol', claude: 'claude-opus-5-5' } as never,
    })
    assert.equal(normalized.requestModels.gemini, DEFAULT_GEMINI_MODEL)
    assert.ok(normalized.providerProfiles.gemini)
  })
})

describe('gemini runtime', () => {
  it('builds headless stream-json args with model and resume', () => {
    assert.deepEqual(buildGeminiArgs({ ...baseRequest, sessionId: 'abc-123' }), [
      '--output-format',
      'stream-json',
      '--approval-mode',
      'yolo',
      '--model',
      'gemini-3.8-flash',
      '--resume',
      'abc-123',
    ])
    assert.deepEqual(buildGeminiArgs({ ...baseRequest, model: '' }), [
      '--output-format',
      'stream-json',
      '--approval-mode',
      'yolo',
    ])
  })

  // 症状（2026-12-09）：Gemini 卡去查 server.log 与 Claude 转录时说「当前环境无法访问你的本地代码库与会话日志」。
  // 根因：Gemini CLI 的 read_file 只放行 workspace 与项目临时目录（Path not in workspace），这两个目录都在工作区外；
  //   以前靠 shell 绕过，模型这次只用 read_file 就直接放弃。做法：把应用日志目录与 Claude 转录目录一并放行
  //   （gemini-cli 0.72.0 实测 --include-directories 对 read_file 生效，0.24.5 无头模式不生效）。
  it('includes app log and Claude transcript directories so read_file can reach them', () => {
    const dirs = resolveGeminiReadableDirectories({
      dataDir: 'appdata/data',
      claudeProjectsDirs: ['home/.claude/projects', 'alt/.claude/projects'],
      isDirectory: (candidate) => !candidate.includes('alt/') && !candidate.includes('alt\\'),
    })
    assert.deepEqual(dirs, [
      path.join('appdata/data', 'logs'),
      'home/.claude/projects',
    ])

    const args = buildGeminiArgs(baseRequest, [], dirs)
    const index = args.indexOf('--include-directories')
    assert.ok(index >= 0)
    assert.equal(
      args[index + 1],
      'appdata/data/logs,home/.claude/projects',
    )
    // 与附件目录、skill 目录同一条参数，不能重复出现
    assert.equal(args.filter((arg) => arg === '--include-directories').length, 1)
  })

  // 无头模式下 default 审批会把 shell / 编辑 / 写文件工具整个排除（gemini-cli config.js
  // 「In non-interactive mode, exclude tools that require a prompt」），即只读。Git 分析用它。
  it('runs read-only requests without yolo approval', () => {
    assert.deepEqual(buildGeminiArgs({ ...baseRequest, readOnly: true }), [
      '--output-format',
      'stream-json',
      '--approval-mode',
      'default',
      '--model',
      'gemini-3.8-flash',
    ])
  })

  // 粘贴图片：Gemini CLI 靠提示词里的 @路径 读图，路径所在目录要用 --include-directories 放行。
  it('passes pasted images as @path refs and includes their directory', () => {
    const paths = ['C:\\Users\\demo\\a b\\data\\attachments\\one.png', 'C:\\Users\\demo\\a b\\data\\attachments\\two.png']
    const args = buildGeminiArgs(baseRequest, paths)
    const index = args.indexOf('--include-directories')
    assert.ok(index >= 0)
    assert.equal(args[index + 1], 'C:/Users/demo/a b/data/attachments')
    assert.equal(args.filter((arg) => arg === '--include-directories').length, 1)
    const prompt = buildGeminiPrompt(baseRequest, paths)
    assert.ok(prompt.startsWith('hello'))
    assert.ok(prompt.includes('@C:/Users/demo/a\\ b/data/attachments/one.png'))
    assert.ok(prompt.includes('@C:/Users/demo/a\\ b/data/attachments/two.png'))
    assert.equal(buildGeminiPrompt(baseRequest), 'hello')
  })

  // 2026-11-26 实证：Gemini 卡在已有会话上空发送（续聊，不重复注入系统提示词），stdin 是空串，
  // CLI 直接退出并报「No input provided via stdin」。Claude 有同样的占位兜底（getClaudePrompt）。
  it('never hands the CLI an empty stdin when the user sends nothing', () => {
    const resumed = { ...baseRequest, sessionId: 'abc-123', systemPrompt: 'be brief' }
    assert.equal(buildGeminiPrompt({ ...resumed, prompt: '', language: 'zh-CN' }), '请继续。')
    assert.equal(buildGeminiPrompt({ ...resumed, prompt: '  \n', language: 'en' }), 'Please continue.')
    // 新会话也一样：系统提示词之后必须跟着一句真正的用户输入。
    assert.equal(
      buildGeminiPrompt({ ...baseRequest, systemPrompt: 'be brief', prompt: '', language: 'en' }),
      '<system_instructions>\nbe brief\n</system_instructions>\n\nPlease continue.',
    )
    // 只贴图不打字不算空：@路径 本身就是输入，不加占位。
    const imageOnly = buildGeminiPrompt({ ...resumed, prompt: '', language: 'en' }, ['shots/one.png'])
    assert.ok(imageOnly.includes('@shots/one.png'))
    assert.ok(!imageOnly.includes('Please continue.'))
  })

  it('maps stream-json events to sink calls', () => {
    const { calls, sink } = createSink()
    const parser = createGeminiStreamParser(sink)
    parser.handleLine(JSON.stringify({ type: 'init', session_id: 's-1', model: 'gemini-3.8-flash' }))
    parser.handleLine(JSON.stringify({ type: 'message', role: 'user', content: 'hello' }))
    parser.handleLine(JSON.stringify({ type: 'message', role: 'assistant', content: 'Hi', delta: true }))
    parser.handleLine(
      JSON.stringify({ type: 'tool_use', tool_name: 'run_shell_command', tool_id: 't1', parameters: { command: 'ls' } }),
    )
    parser.handleLine(JSON.stringify({ type: 'tool_result', tool_id: 't1', status: 'success', output: 'a.txt' }))
    parser.handleLine('not json')
    parser.handleLine(
      JSON.stringify({
        type: 'result',
        status: 'success',
        stats: { total_tokens: 30, input_tokens: 20, output_tokens: 10, cached: 5, input: 15, duration_ms: 1, tool_calls: 1, models: {} },
      }),
    )

    assert.deepEqual(calls[0], ['session', 's-1'])
    assert.deepEqual(calls[1], ['delta', 'Hi'])
    assert.deepEqual(calls[2], [
      'activity',
      { itemId: 't1', kind: 'command', status: 'in_progress', command: 'ls', output: '', exitCode: null },
    ])
    assert.deepEqual(calls[3], [
      'activity',
      { itemId: 't1', kind: 'command', status: 'completed', command: 'ls', output: 'a.txt', exitCode: 0 },
    ])
    const done = calls.find(([kind]) => kind === 'done')
    assert.ok(done)
    assert.deepEqual((done[1] as { usage: unknown }).usage, {
      used: 20,
      inputTokens: 20,
      outputTokens: 10,
      cacheReadTokens: 5,
    })
    assert.equal(parser.settled(), true)
  })

  // 2026-12-02 实证：中转站不回 thoughtSignature 时 gemini-4-neon 退化成无思考工具循环，在 4 处之间轮流
  // read_file，CLI 自带的「连续相同调用」检测认不出，空转 2h33m / 350 次调用。全量会话统计：正常回合同一调用
  // 最多重复 9 次，出事回合 18~74 次。
  it('stops the run when the same tool call repeats in one turn', () => {
    const readCall = (id: string, offset: number) =>
      JSON.stringify({
        type: 'tool_use',
        tool_name: 'read_file',
        tool_id: id,
        parameters: { file_path: 'src/core/battle.js', offset, limit: 30 },
      })
    const ok = (id: string) => JSON.stringify({ type: 'tool_result', tool_id: id, status: 'success', output: '' })
    const { calls, sink } = createSink()
    let aborted = 0
    const parser = createGeminiStreamParser(sink, { onLoopAbort: () => (aborted += 1) })
    let n = 0
    const rotate = (times: number) => {
      for (let i = 0; i < times; i += 1) {
        for (const offset of [330, 450, 520]) {
          n += 1
          parser.handleLine(readCall(`r${n}`, offset))
          parser.handleLine(ok(`r${n}`))
        }
      }
    }

    rotate(11)
    // 中间成功改过文件，重读是正当的：计数清零。
    parser.handleLine(
      JSON.stringify({ type: 'tool_use', tool_name: 'replace', tool_id: 'e1', parameters: { file_path: 'src/a.js', old_string: 'a', new_string: 'b' } }),
    )
    parser.handleLine(ok('e1'))
    rotate(11)
    assert.equal(parser.settled(), false)
    assert.equal(aborted, 0)

    rotate(1)
    assert.equal(parser.settled(), true)
    assert.equal(aborted, 1)
    const log = calls.find(([kind, message]) => kind === 'log' && /battle\.js/.test(String(message)))
    assert.ok(log, 'explains which call looped')
    assert.match(String(log[1]), /12 次/)
    assert.match(String(log[1]), /第 331-360 行/)
    // 正常收尾而不是报错：报错会被兜底续传接着跑，又进同一个循环。
    assert.equal(calls.at(-1)?.[0], 'done')
    assert.equal(calls.filter(([kind]) => kind === 'error').length, 0)
    parser.handleProcessClosed(1)
    assert.equal(calls.filter(([kind]) => kind === 'error').length, 0)
  })

  // 2026-12-04 实证：走一家把工具历史压平成文本的中转站时 gemini-4-neon 会不再真调工具，而是在正文里
  // 自己写「[Tool result for run_shell_command]: Command: npm test … Exit Code: 0」，一条 62K 字回复里伪造 7 段
  // 执行结果（测试全过、截图全白），最后写「已解决」；核对仓库其实一行没改。
  it('stops the run when Gemini fabricates tool results in its reply', () => {
    const say = (content: string) => JSON.stringify({ type: 'message', role: 'assistant', content, delta: true })
    const { calls, sink } = createSink()
    let aborted = 0
    const parser = createGeminiStreamParser(sink, { onLoopAbort: () => (aborted += 1) })

    parser.handleLine(say('让我跑一下测试。\n\n日志里的 `[Tool result for x]` 只是举例，'))
    parser.handleLine(say('不算。\n\n[Tool result for run_'))
    assert.equal(parser.settled(), false)
    parser.handleLine(say('shell_command]: Command: npm test\nOutput: 144 passed\nExit Code: 0\n'))

    assert.equal(parser.settled(), true)
    assert.equal(aborted, 1)
    const text = calls.filter(([kind]) => kind === 'delta').map(([, value]) => String(value)).join('')
    assert.doesNotMatch(text, /144 passed/, 'fabricated output is not shown')
    const log = calls.find(([kind, message]) => kind === 'log' && /编造/.test(String(message)))
    assert.ok(log, 'explains that the reply fabricated tool results')
    assert.equal(calls.at(-1)?.[0], 'done')
    assert.equal(calls.filter(([kind]) => kind === 'error').length, 0)
    parser.handleLine(say('[Assistant]: 已解决'))
    assert.doesNotMatch(calls.filter(([kind]) => kind === 'delta').map(([, v]) => String(v)).join(''), /已解决/)
  })

  it('reports a result error and an unexpected exit', () => {
    const failed = createSink()
    const parser = createGeminiStreamParser(failed.sink)
    parser.handleLine(JSON.stringify({ type: 'result', status: 'error', error: { type: 'Auth', message: 'no key' } }))
    assert.deepEqual(failed.calls.at(-1), ['error', 'no key'])

    const crashed = createSink()
    const crashParser = createGeminiStreamParser(crashed.sink)
    crashParser.handleStderrLine('Please set an Auth method')
    crashParser.handleProcessClosed(1)
    assert.equal(crashed.calls.at(-1)?.[0], 'error')
    assert.match(String(crashed.calls.at(-1)?.[1]), /Auth method/)
  })

  // 2026-10-14 真机：假 key 时 result.error.message 是两层转义的 API JSON，原样上屏用户看不懂。
  it('unwraps the nested API error JSON into the real message', () => {
    const inner = JSON.stringify({ error: { code: 400, message: 'API key not valid. Please pass a valid API key.', status: 'INVALID_ARGUMENT' } }, null, 2)
    const wrapped = `[API Error: ${JSON.stringify({ error: { message: inner, code: 400, status: 'Bad Request' } })}]`
    const failed = createSink()
    const parser = createGeminiStreamParser(failed.sink)
    parser.handleLine(JSON.stringify({ type: 'result', status: 'error', error: { type: 'Error', message: wrapped } }))
    assert.deepEqual(failed.calls.at(-1), ['error', 'API key not valid. Please pass a valid API key. (400 INVALID_ARGUMENT)'])
  })

  it('prefers the API message line over stack traces on a crash exit', () => {
    const crashed = createSink()
    const parser = createGeminiStreamParser(crashed.sink)
    parser.handleStderrLine('Error when talking to Gemini API Full report available at: <workspace>/error.json ApiError: {"error":{"message":"quota exceeded"}}')
    parser.handleStderrLine('    at throwErrorIfNotOK (file:///x/index.mjs:1:1)')
    parser.handleStderrLine('    at process.processTicksAndRejections (node:internal/process/task_queues:103:5)')
    parser.handleProcessClosed(1)
    assert.deepEqual(crashed.calls.at(-1), ['error', 'quota exceeded'])
  })

  // 2026-11-20 用户截图：本机 Gemini CLI 没登录，卡片红字前三行是 CLI 0.24.5 自己的
  // 「Invalid hook event name: enabled/disabled/notifications」（它把 hooks 下的开关键也当事件名遍历），
  // 真正原因埋在最后一句英文里，用户只问出「用不了 gemini 吗」。
  it('drops hook-registry noise and leads with login guidance when Gemini is not signed in', () => {
    const crashed = createSink()
    const parser = createGeminiStreamParser(crashed.sink, {
      describeAuthMissing: (raw) => `Gemini 还没登录。\n${raw}`,
    })
    parser.handleStderrLine('Invalid hook event name: enabled')
    parser.handleStderrLine('Invalid hook event name: disabled')
    parser.handleStderrLine('Invalid hook event name: notifications')
    parser.handleStderrLine('Hook registry initialized with 1 hook entries')
    parser.handleStderrLine(
      'Please set an Auth method in your C:\\Users\\u\\.gemini\\settings.json or specify one of the following environment variables before running: GEMINI_API_KEY, GOOGLE_GENAI_USE_VERTEXAI, GOOGLE_GENAI_USE_GCA',
    )
    parser.handleProcessClosed(1)
    const message = String(crashed.calls.at(-1)?.[1])
    assert.doesNotMatch(message, /Invalid hook event name|Hook registry initialized/)
    assert.match(message, /^Gemini 还没登录。\nPlease set an Auth method/)
  })
})

// 症状：Gemini 卡改文件只显示一串「终端 Write_File 命令」，没有改动卡片（2026-11-29 用户截图）。
describe('gemini tool activities', () => {
  const tool = (tool_name: string, tool_id: string, parameters: Record<string, unknown>) =>
    JSON.stringify({ type: 'tool_use', tool_name, tool_id, parameters })
  const result = (tool_id: string, status: 'success' | 'error', output = '') =>
    JSON.stringify({ type: 'tool_result', tool_id, status, output, ...(status === 'error' ? { error: { type: 'x', message: 'boom' } } : {}) })

  it('turns write_file / replace into edits once the tool succeeds', () => {
    const { calls, sink } = createSink()
    const parser = createGeminiStreamParser(sink)
    parser.handleLine(tool('write_file', 'w1', { file_path: 'repo/a.ts', content: 'one\ntwo\n' }))
    assert.equal(calls.length, 0)
    parser.handleLine(result('w1', 'success', 'ok'))
    parser.handleLine(tool('replace', 'r1', { file_path: 'repo/b.ts', old_string: 'x', new_string: 'y', instruction: 'i' }))
    parser.handleLine(result('r1', 'success'))
    const activities = calls.map(([, activity]) => activity as { kind: string; files?: Array<{ path: string; kind: string; addedLines: number; removedLines: number }> })
    assert.deepEqual(activities.map((activity) => activity.kind), ['edits', 'edits'])
    assert.equal(activities[0]!.files![0]!.path, 'repo/a.ts')
    assert.equal(activities[0]!.files![0]!.kind, 'added')
    assert.equal(activities[0]!.files![0]!.addedLines, 2)
    assert.equal(activities[1]!.files![0]!.kind, 'modified')
    assert.equal(activities[1]!.files![0]!.removedLines, 1)
  })

  it('shows a failed write as a failed command instead of a fake edit', () => {
    const { calls, sink } = createSink()
    const parser = createGeminiStreamParser(sink)
    parser.handleLine(tool('write_file', 'w1', { file_path: 'repo/a.ts', content: 'x' }))
    parser.handleLine(result('w1', 'error'))
    const [, activity] = calls[0] as [string, { kind: string; status: string; output: string }]
    assert.equal(activity.kind, 'command')
    assert.equal(activity.status, 'failed')
    assert.equal(activity.output, 'boom')
  })

  it('maps read/search tools to tool activities and write_todos to a todo list', () => {
    const { calls, sink } = createSink()
    const parser = createGeminiStreamParser(sink, { language: 'zh-CN' })
    parser.handleLine(tool('read_file', 'a', { file_path: 'repo/src/app.ts', start_line: 826, end_line: 830 }))
    parser.handleLine(result('a', 'success', 'content'))
    parser.handleLine(tool('search_file_content', 'b', { pattern: 'foo', dir_path: 'src' }))
    parser.handleLine(tool('write_todos', 'c', { todos: [{ description: '改文件', status: 'in_progress' }, { description: '跑测试', status: 'cancelled' }] }))
    const activities = calls.map(([, activity]) => activity as Record<string, unknown>)
    assert.equal(activities.length, 3)
    assert.equal(activities[0]!.kind, 'tool')
    assert.equal(activities[0]!.toolName, 'Read')
    // 症状（2026-12-11 用户截图）：同一回合分段读 engine.js 9 次，界面每行都只写「读取 engine.js」，看起来像死循环。
    // 根因：这里按 Claude 的 offset/limit 取行号，而 gemini-cli 实际传 start_line/end_line（0.72.0 实测），
    //   行号永远是 undefined，摘要里从来不带范围。做法：两种参数都认，摘要补「第 N-M 行」。
    assert.equal(activities[0]!.summary, '读取 app.ts 第 826-830 行')
    assert.equal(activities[1]!.toolName, 'Grep')
    assert.equal(activities[1]!.summary, '搜索文本: foo')
    assert.deepEqual(activities[2], {
      itemId: 'c',
      kind: 'todo',
      status: 'completed',
      items: [
        { id: 'todo-1', content: '改文件', status: 'in_progress' },
        { id: 'todo-2', content: '跑测试', status: 'completed' },
      ],
    })
  })

  // gemini-cli 0.24.5 的 read_many_files 路径参数叫 include，不叫 paths，读 paths 会让 Read 行空白。
  it('reads read_many_files paths from the include argument', () => {
    const { calls, sink } = createSink()
    const parser = createGeminiStreamParser(sink, { language: 'en' })
    parser.handleLine(tool('read_many_files', 'm1', { include: ['src/**/*.ts'] }))
    const [, activity] = calls[0] as [string, { kind: string; toolName: string; summary: string; toolInput?: Record<string, string> }]
    assert.equal(activity.kind, 'tool')
    assert.equal(activity.toolName, 'Read')
    assert.ok(
      activity.summary.includes('src/**/*.ts') || Object.values(activity.toolInput ?? {}).some((value) => value.includes('src/**/*.ts')),
      JSON.stringify(activity),
    )
  })

  // 只读工具在 tool_use 时就标成完成；之后报错的 tool_result 被丢掉，失败的读取仍显示成成功的 Read。
  it('marks a read-only tool as failed when its tool_result reports an error', () => {
    const { calls, sink } = createSink()
    const parser = createGeminiStreamParser(sink)
    parser.handleLine(tool('read_file', 'r1', { file_path: 'repo/missing.ts' }))
    parser.handleLine(result('r1', 'error'))
    const activities = calls.map(([, activity]) => activity as { itemId: string; status: string; output?: string })
    const last = activities.at(-1)!
    assert.equal(last.itemId, 'r1')
    assert.equal(last.status, 'failed')
    assert.equal(last.output, 'boom')
  })

  it('leaves a successful read-only tool as a single completed activity', () => {
    const { calls, sink } = createSink()
    const parser = createGeminiStreamParser(sink)
    parser.handleLine(tool('read_file', 'r1', { file_path: 'repo/a.ts' }))
    parser.handleLine(result('r1', 'success', 'text'))
    assert.equal(calls.length, 1)
  })

  it('tracks Codex/Claude/Gemini CLIs launched via run_shell_command in the sub-agent panel', () => {
    const { calls, sink } = createSink()
    const parser = createGeminiStreamParser(sink)
    parser.handleLine(
      tool('run_shell_command', 's1', { command: 'codex exec -m gpt-6.2 "review the diff"' }),
    )
    const agentsStart = calls.find(
      ([kind, value]) => kind === 'activity' && (value as { kind?: string }).kind === 'agents',
    )
    assert.ok(agentsStart, 'expected an agents activity when dispatching codex exec via shell')
    const running = (agentsStart[1] as {
      itemId: string
      status: string
      view?: string
      agents: Array<{ threadId: string; role: string; status: string; model?: string }>
    })
    assert.equal(running.itemId, 'agent-status:gemini')
    assert.equal(running.status, 'completed')
    assert.equal(running.view, 'status')
    assert.equal(running.agents.length, 1)
    assert.equal(running.agents[0]?.role, 'Codex')
    assert.equal(running.agents[0]?.status, 'running')
    assert.ok(running.agents[0]?.model)

    parser.handleLine(result('s1', 'success', 'looks good'))
    const agentsDone = [...calls]
      .reverse()
      .find(([kind, value]) => kind === 'activity' && (value as { kind?: string }).kind === 'agents')
    assert.ok(agentsDone)
    const finished = agentsDone[1] as {
      status: string
      agents: Array<{ status: string }>
    }
    assert.equal(finished.status, 'completed')
    assert.equal(finished.agents[0]?.status, 'completed')
  })

  // 症状：Gemini 卡用自带子 agent（codebase_investigator 等）时子 agent 面板什么都不显示，
  //   只多一条「delegate_to_agent …」终端命令（2026-12-04 用户反馈）。
  const lastAgents = (calls: Array<[string, unknown]>) => {
    const hit = [...calls]
      .reverse()
      .find(([kind, value]) => kind === 'activity' && (value as { kind?: string }).kind === 'agents')
    return hit?.[1] as
      | { itemId: string; agents: Array<{ threadId: string; nickname?: string; role?: string; status: string; message?: string; activity?: string[] }> }
      | undefined
  }

  it('tracks Gemini native sub-agents (delegate_to_agent / invoke_agent / direct agent tools)', () => {
    const { calls, sink } = createSink()
    const parser = createGeminiStreamParser(sink)
    parser.handleLine(tool('delegate_to_agent', 'd1', { agent_name: 'codebase_investigator', objective: 'map the auth flow' }))
    parser.handleLine(tool('invoke_agent', 'd2', { agent_name: 'generalist', prompt: 'refactor utils' }))
    parser.handleLine(tool('cli_help', 'd3', { question: 'how do hooks work?' }))

    const running = lastAgents(calls as Array<[string, unknown]>)
    assert.ok(running, 'expected an agents activity for native Gemini sub-agents')
    assert.equal(running.itemId, 'agent-status:gemini')
    assert.deepEqual(running.agents.map((agent) => agent.nickname), ['codebase_investigator', 'generalist', 'cli_help'])
    assert.ok(running.agents.every((agent) => agent.role === 'Gemini' && agent.status === 'running'))
    assert.equal(running.agents[0]?.activity?.[0], 'map the auth flow')
    assert.equal(running.agents[1]?.activity?.[0], 'refactor utils')
    assert.equal(running.agents[2]?.activity?.[0], 'how do hooks work?')
    // 不再额外刷一条「delegate_to_agent …」终端命令
    assert.equal(
      calls.filter(([kind, value]) => kind === 'activity' && (value as { kind?: string }).kind === 'command').length,
      0,
    )

    parser.handleLine(result('d1', 'success', 'auth lives in server/auth.ts'))
    parser.handleLine(result('d2', 'error'))
    const settled = lastAgents(calls as Array<[string, unknown]>)
    assert.equal(settled?.agents[0]?.status, 'completed')
    assert.equal(settled?.agents[0]?.message, 'auth lives in server/auth.ts')
    assert.equal(settled?.agents[1]?.status, 'errored')
    assert.equal(settled?.agents[1]?.message, 'boom')
    assert.equal(settled?.agents[2]?.status, 'running')
  })

  it('tracks Gemini CLIs launched headless without -p (positional prompt + stream-json / yolo)', () => {
    for (const command of [
      'gemini -m gemini-4-neon -o stream-json "review the diff"',
      'gemini --yolo "fix the test"',
      'Get-Content brief.md | gemini --approval-mode yolo',
    ]) {
      const { calls, sink } = createSink()
      const parser = createGeminiStreamParser(sink)
      parser.handleLine(tool('run_shell_command', 's1', { command }))
      assert.equal(lastAgents(calls as Array<[string, unknown]>)?.agents[0]?.role, 'Gemini', command)
    }
    for (const command of ['gemini --version', 'gemini mcp list', 'rg "gemini -o stream-json" src']) {
      const { calls, sink } = createSink()
      const parser = createGeminiStreamParser(sink)
      parser.handleLine(tool('run_shell_command', 's1', { command }))
      assert.equal(lastAgents(calls as Array<[string, unknown]>), undefined, command)
    }
  })
})

// 症状：Gemini 卡没有上下文占用圈。result.stats 是整轮累加，真实占用只在 CLI 会话文件里。
describe('gemini session context usage', () => {
  it('reads the last gemini message tokens from the CLI session file', () => {
    const session = {
      sessionId: 'abcdef12-3456',
      messages: [
        { type: 'user', content: 'hi' },
        { type: 'gemini', tokens: { input: 1000, output: 10 } },
        { type: 'gemini', tokens: { input: 91259, output: 461, cached: 73585 } },
        { type: 'gemini', content: 'tail without tokens' },
      ],
    }
    assert.deepEqual(extractGeminiSessionContextUsage(session, 'abcdef12-3456'), {
      used: 91720,
      size: GEMINI_CLI_TOKEN_LIMIT,
    })
    assert.equal(extractGeminiSessionContextUsage(session, 'other'), undefined)
    assert.equal(extractGeminiSessionContextUsage({ sessionId: 'x', messages: [] }, 'x'), undefined)
  })

  it('reads the last gemini message tokens from a gemini-cli 0.72+ .jsonl session file', async () => {
    const { readGeminiSessionContextUsage } = await import('../server/gemini-session-usage.ts')
    const root = await mkdtemp(path.join(os.tmpdir(), 'chill-vibe-gemini-jsonl-usage-'))
    try {
      const chatsDir = path.join(root, '.gemini', 'tmp', 'my-slug', 'chats')
      const { mkdir } = await import('node:fs/promises')
      await mkdir(chatsDir, { recursive: true })
      const sessionId = '12345678-aaaa-bbbb-cccc-000000000001'
      const lines = [
        JSON.stringify({ sessionId, projectHash: 'abc', startTime: '2026-12-03T01:00:00.000Z' }),
        JSON.stringify({ id: 'u1', type: 'user', content: 'hi' }),
        JSON.stringify({ id: 'g1', type: 'gemini', content: 'hello', tokens: { input: 1200, output: 30 } }),
        JSON.stringify({ id: 'g2', type: 'gemini', content: 'thinking' }),
        // 0.72.0 writes an updated line with the same id once tokens arrive
        JSON.stringify({ id: 'g2', type: 'gemini', content: 'done', tokens: { input: 5400, output: 120 } }),
      ]
      await writeFile(path.join(chatsDir, 'session-2026-12-03T01-00-12345678.jsonl'), `${lines.join('\n')}\n`, 'utf8')
      const usage = await readGeminiSessionContextUsage(sessionId, { GEMINI_CLI_HOME: root })
      assert.deepEqual(usage, { used: 5520, size: GEMINI_CLI_TOKEN_LIMIT })
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it('tail-reads large .jsonl session files accurately and respects $rewindTo', async () => {
    const { readGeminiSessionContextUsage } = await import('../server/gemini-session-usage.ts')
    const root = await mkdtemp(path.join(os.tmpdir(), 'chill-vibe-gemini-large-jsonl-'))
    try {
      const chatsDir = path.join(root, '.gemini', 'tmp', 'my-slug', 'chats')
      const { mkdir } = await import('node:fs/promises')
      await mkdir(chatsDir, { recursive: true })
      const sessionId = '87654321-aaaa-bbbb-cccc-000000000002'
      const filePath = path.join(chatsDir, 'session-2026-12-09T01-00-87654321.jsonl')
      // Build > 150 KiB so the file exceeds the initial tail window and exercises expanding/tail reads.
      const bigBlob = 'x'.repeat(80 * 1024)
      // u3 把最新的 gemini 记录 g2 推到距 EOF 远超初始 64KiB 尾窗的位置，
      // 这样读取必须真正经过 windowBytes *= 4 的扩窗分支（审计：旧布局 g2 落在首窗、扩窗从没跑过）。
      const tailBlob = 'y'.repeat(120 * 1024)
      const lines = [
        JSON.stringify({ sessionId, projectHash: 'abc', startTime: '2026-12-09T01:00:00.000Z' }),
        JSON.stringify({ id: 'u1', type: 'user', content: 'start' }),
        JSON.stringify({ id: 'g1', type: 'gemini', content: bigBlob, tokens: { input: 10_000, output: 200 } }),
        JSON.stringify({ id: 'u2', type: 'user', content: bigBlob }),
        JSON.stringify({ id: 'g2', type: 'gemini', content: 'latest reply', tokens: { input: 88_000, output: 1_500 } }),
        JSON.stringify({ id: 'u3', type: 'user', content: tailBlob }),
        JSON.stringify({ $set: { lastUpdated: '2026-12-09T01:05:00.000Z' } }),
      ]
      await writeFile(filePath, `${lines.join('\n')}\n`, 'utf8')
      assert.deepEqual(await readGeminiSessionContextUsage(sessionId, { GEMINI_CLI_HOME: root }), {
        used: 89_500,
        size: GEMINI_CLI_TOKEN_LIMIT,
      })

      // Appending $rewindTo g2 must revert the effective usage back to g1 even on a large file.
      const rewound = [...lines, JSON.stringify({ $rewindTo: 'g2' })]
      await writeFile(filePath, `${rewound.join('\n')}\n`, 'utf8')
      assert.deepEqual(await readGeminiSessionContextUsage(sessionId, { GEMINI_CLI_HOME: root }), {
        used: 10_200,
        size: GEMINI_CLI_TOKEN_LIMIT,
      })
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it('falls back to a full parse when a >64KiB .jsonl has no sessionId on its first line', async () => {
    const { readGeminiSessionContextUsage } = await import('../server/gemini-session-usage.ts')
    const root = await mkdtemp(path.join(os.tmpdir(), 'chill-vibe-gemini-jsonl-header-mismatch-'))
    try {
      const chatsDir = path.join(root, '.gemini', 'tmp', 'my-slug', 'chats')
      const { mkdir } = await import('node:fs/promises')
      await mkdir(chatsDir, { recursive: true })
      const sessionId = 'mmaaaa11-aaaa-bbbb-cccc-000000000004'
      const filePath = path.join(chatsDir, 'session-2026-12-09T03-00-mmaaaa11.jsonl')
      const bigBlob = 'z'.repeat(90 * 1024)
      const lines = [
        // 首行没有 sessionId（只按记录会话号归属的部分实现会误判空文件）。
        JSON.stringify({ id: 'u0', type: 'user', content: bigBlob }),
        // sessionId 出现在后续记录里，全量解析据此确认归属。
        JSON.stringify({ sessionId, projectHash: 'abc' }),
        JSON.stringify({ id: 'g1', type: 'gemini', content: 'hi', tokens: { input: 5_000, output: 10 } }),
      ]
      await writeFile(filePath, `${lines.join('\n')}\n`, 'utf8')
      assert.deepEqual(await readGeminiSessionContextUsage(sessionId, { GEMINI_CLI_HOME: root }), {
        used: 5_010,
        size: GEMINI_CLI_TOKEN_LIMIT,
      })
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it('emits live mid-turn context usage updates and tracks error-path flushing safely', async () => {
    const {
      createGeminiLiveUsageTracker,
      createGeminiSessionUsageReader,
    } = await import('../server/gemini-session-usage.ts')
    const root = await mkdtemp(path.join(os.tmpdir(), 'chill-vibe-gemini-live-usage-'))
    try {
      const chatsDir = path.join(root, '.gemini', 'tmp', 'my-slug', 'chats')
      const { mkdir } = await import('node:fs/promises')
      await mkdir(chatsDir, { recursive: true })
      const sessionId = 'abcdef99-aaaa-bbbb-cccc-000000000003'
      const filePath = path.join(chatsDir, 'session-2026-12-09T02-00-abcdef99.jsonl')

      const emitted: Array<{ used?: number; size?: number }> = []
      const readUsage = createGeminiSessionUsageReader({ GEMINI_CLI_HOME: root })
      const tracker = createGeminiLiveUsageTracker({
        getSessionId: () => sessionId,
        readUsage,
        onContextUsage: (event) => emitted.push(event),
        debounceMs: 15,
        minIntervalMs: 30,
        retryDelayMs: 15,
      })

      // Step 1 writes tokens to disk during an active turn (before onDone).
      const step1 = [
        JSON.stringify({ sessionId, projectHash: 'abc', startTime: '2026-12-09T02:00:00.000Z' }),
        JSON.stringify({ id: 'u1', type: 'user', content: 'hi' }),
        JSON.stringify({ id: 'g1', type: 'gemini', content: 'step1', tokens: { input: 12_000, output: 300 } }),
      ]
      await writeFile(filePath, `${step1.join('\n')}\n`, 'utf8')
      tracker.poke()
      await new Promise((resolve) => setTimeout(resolve, 80))
      assert.deepEqual(emitted, [{ used: 12_300, size: GEMINI_CLI_TOKEN_LIMIT }])

      // Another poke with no file change must not emit a duplicate event.
      tracker.poke()
      await new Promise((resolve) => setTimeout(resolve, 60))
      assert.equal(emitted.length, 1)

      // Step 2 appends new tokens, then the turn fails with an error before onDone.
      const step2 = [
        ...step1,
        JSON.stringify({ id: 'g2', type: 'gemini', content: 'step2', tokens: { input: 24_000, output: 600 } }),
      ]
      await writeFile(filePath, `${step2.join('\n')}\n`, 'utf8')
      await tracker.flushForError()
      assert.deepEqual(emitted, [
        { used: 12_300, size: GEMINI_CLI_TOKEN_LIMIT },
        { used: 24_600, size: GEMINI_CLI_TOKEN_LIMIT },
      ])

      // A resumed turn that errors BEFORE any output (no poke) must NOT emit stale previous-turn usage
      // (preserves pitfall #534: zero-output failures must not mark the turn as billed).
      const staleEmitted: Array<{ used?: number; size?: number }> = []
      const preOutputTracker = createGeminiLiveUsageTracker({
        getSessionId: () => sessionId,
        readUsage: createGeminiSessionUsageReader({ GEMINI_CLI_HOME: root }),
        onContextUsage: (event) => staleEmitted.push(event),
        debounceMs: 15,
        minIntervalMs: 30,
        retryDelayMs: 15,
      })
      await preOutputTracker.flushForError()
      assert.deepEqual(staleEmitted, [])
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })
})

// 2026-11-30：中转站间歇 404 `Resource not found`，Gemini 卡停在终态不自动续传——Gemini 报错从没带续传分类。
it('Gemini relay errors carry the shared recovery classification', () => {
  assert.deepEqual(classifyGeminiErrorRecovery('session-1', '[API Error: Resource not found]'), {
    recoverable: true,
    recoveryMode: 'resume-session',
  })
  assert.deepEqual(classifyGeminiErrorRecovery(undefined, '[API Error: Resource not found]'), {})
  assert.deepEqual(
    classifyGeminiErrorRecovery('session-1', 'Gemini CLI 还没登录：在终端运行一次 `gemini` 用 Google 账号登录\nPlease set an Auth method'),
    {},
  )
})

// 症状：Gemini 无头模式下无法读取工作区外的粘贴截图（read_file 报 File path must be within one of the
// workspace directories or within the project temp directory，2026-11-30 用户截图）。
// 根因：gemini-cli 0.24.5 无头模式从不消费 pendingIncludeDirectories，只有 workspace 与 projectTempDir
// 放行 read_file。将附件暂存到 ~/.gemini/tmp/<sha256(workspacePath)>/attachments 后即可直接读取。
describe('gemini attachment staging', () => {
  it('stages out-of-workspace attachments into the Gemini project temp directory', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'chill-vibe-gemini-img-'))
    try {
      const fakeHome = path.join(root, 'home')
      const workspace = path.join(root, 'workspace')
      const externalDir = path.join(root, 'external-attachments')
      const { mkdir } = await import('node:fs/promises')
      await mkdir(fakeHome, { recursive: true })
      await mkdir(workspace, { recursive: true })
      await mkdir(externalDir, { recursive: true })

      const sourceImage = path.join(externalDir, 'shot-1.png')
      await writeFile(sourceImage, Buffer.from([0x89, 0x50, 0x4e, 0x47]))

      const staged = await stageGeminiAttachmentPaths(workspace, [sourceImage], {
        homeDir: fakeHome,
      })
      assert.equal(staged.length, 1)
      const expectedTempDir = resolveGeminiProjectTempDir(workspace, fakeHome)
      assert.ok(
        staged[0]!.startsWith(path.join(expectedTempDir, 'attachments') + path.sep),
        `expected ${staged[0]} to live under ${path.join(expectedTempDir, 'attachments')}`,
      )
      assert.deepEqual(await readFile(staged[0]!), Buffer.from([0x89, 0x50, 0x4e, 0x47]))
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it('prefers the projects.json slug directory when gemini-cli 0.72+ registered the workspace', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'chill-vibe-gemini-slug-img-'))
    try {
      const fakeHome = path.join(root, 'home')
      const workspace = path.join(root, 'MyWorkspace')
      const externalDir = path.join(root, 'external')
      const { mkdir } = await import('node:fs/promises')
      await mkdir(path.join(fakeHome, '.gemini'), { recursive: true })
      await mkdir(workspace, { recursive: true })
      await mkdir(externalDir, { recursive: true })
      const key = process.platform === 'win32' ? path.resolve(workspace).toLowerCase() : path.resolve(workspace)
      await writeFile(
        path.join(fakeHome, '.gemini', 'projects.json'),
        JSON.stringify({ projects: { [key]: 'my-workspace-slug' } }),
        'utf8',
      )
      const sourceImage = path.join(externalDir, 'shot.png')
      await writeFile(sourceImage, Buffer.from([0x89, 0x50, 0x4e, 0x47]))

      const staged = await stageGeminiAttachmentPaths(workspace, [sourceImage], { homeDir: fakeHome })
      const expectedDir = path.join(fakeHome, '.gemini', 'tmp', 'my-workspace-slug', 'attachments')
      assert.ok(
        staged[0]!.startsWith(expectedDir + path.sep),
        `expected ${staged[0]} to live under ${expectedDir}`,
      )
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it('ignores projects.json slug and uses the sha256 temp dir when useProjectSlug is false (gemini-cli 0.24.x)', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'chill-vibe-gemini-legacy-img-'))
    try {
      const fakeHome = path.join(root, 'home')
      const workspace = path.join(root, 'MyWorkspace')
      const externalDir = path.join(root, 'external')
      const { mkdir } = await import('node:fs/promises')
      await mkdir(path.join(fakeHome, '.gemini'), { recursive: true })
      await mkdir(workspace, { recursive: true })
      await mkdir(externalDir, { recursive: true })
      const key = process.platform === 'win32' ? path.resolve(workspace).toLowerCase() : path.resolve(workspace)
      await writeFile(
        path.join(fakeHome, '.gemini', 'projects.json'),
        JSON.stringify({ projects: { [key]: 'my-workspace-slug' } }),
        'utf8',
      )
      const sourceImage = path.join(externalDir, 'shot.png')
      await writeFile(sourceImage, Buffer.from([0x89, 0x50, 0x4e, 0x47]))

      const staged = await stageGeminiAttachmentPaths(workspace, [sourceImage], {
        homeDir: fakeHome,
        useProjectSlug: false,
      })
      const expectedDir = path.join(resolveGeminiProjectTempDir(workspace, fakeHome), 'attachments')
      assert.ok(
        staged[0]!.startsWith(expectedDir + path.sep),
        `expected ${staged[0]} to live under ${expectedDir}`,
      )
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it('keeps paths already inside the workspace untouched and falls back if a source file is missing', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'chill-vibe-gemini-img-'))
    try {
      const fakeHome = path.join(root, 'home')
      const workspace = path.join(root, 'workspace')
      const { mkdir } = await import('node:fs/promises')
      await mkdir(fakeHome, { recursive: true })
      await mkdir(workspace, { recursive: true })

      const inWorkspace = path.join(workspace, 'local.png')
      await writeFile(inWorkspace, Buffer.from([1, 2, 3]))
      const missingExternal = path.join(root, 'does-not-exist.png')

      const staged = await stageGeminiAttachmentPaths(workspace, [inWorkspace, missingExternal], {
        homeDir: fakeHome,
      })
      assert.equal(staged[0], inWorkspace)
      assert.equal(staged[1], missingExternal)
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })
})

describe('gemini stale resumed session detection', () => {
  it('matches gemini-cli resume-not-found errors and ignores ordinary API/auth errors', () => {
    assert.equal(
      isGeminiStaleResumedSession(
        'Error resuming session: Invalid session identifier "00000000-0000-0000-0000-000000000000".',
      ),
      true,
    )
    assert.equal(
      isGeminiStaleResumedSession('Error resuming session: No previous sessions found for this project.'),
      true,
    )
    assert.equal(isGeminiStaleResumedSession('Session "abc-123" not found.'), true)
    assert.equal(isGeminiStaleResumedSession('API Error: Resource not found'), false)
    assert.equal(isGeminiStaleResumedSession('Please set an Auth method'), false)
  })

  it('tracks stream output and allows cancelling before emitting an error on fallback', () => {
    const { calls, sink } = createSink()
    const parser = createGeminiStreamParser(sink)

    parser.handleStderrLine('Error resuming session: Invalid session identifier "abc-123".')
    assert.equal(parser.sawStreamOutput(), false)
    assert.match(parser.getDiagnostics(), /Invalid session identifier/)

    parser.cancel()
    parser.handleProcessClosed(42)
    assert.deepEqual(calls, [])

    const second = createSink()
    const parserWithOutput = createGeminiStreamParser(second.sink)
    parserWithOutput.handleLine(JSON.stringify({ type: 'init', session_id: 'abc-123' }))
    assert.equal(parserWithOutput.sawStreamOutput(), false)
    parserWithOutput.handleLine(JSON.stringify({ type: 'message', role: 'assistant', content: 'hi' }))
    assert.equal(parserWithOutput.sawStreamOutput(), true)
  })
})



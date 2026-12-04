#!/usr/bin/env node
// Gemini 中转站体检：Gemini 卡「胡言乱语 / 编造工具结果 / 反复读同一个文件」时先跑这个，
// 一次看清是不是中转站的问题（AGENTS.md pitfall #519 / #538）。
// 只读应用里配的 Gemini 配置并各发几条最小请求，不改任何东西；密钥不打印。
//
// 每次请求都带随机编号，别改成固定请求体：中转站同一个型号后面常挂着好几条上游线路，而且同一个请求体
// 总落在同一条上（2026-12-04 23:44 实测 relay-d 的 gemini-4-neon：同一分钟里，一个固定请求 8/8 结构化、
// prompt 7779 token，只换了最后一句问法的另一个请求 2/2 被压平、prompt 592 token，真 gemini-cli 也是 2/2 被压平）。
// 固定请求体只能测到一条线路，会把坏中转站误报成好的；带编号才能把几条线路都采到。
// 判读：只要有一次被压平就不能跑 Agent；同类请求 prompt token 数差出一大截，说明后面不止一条线路。
//
// 查四件事（默认走流式，和 gemini-cli 一样）：
//   1. 纯对话        —— 回的型号对不对（偷换模型）、prompt 被多算多少 token（暗塞提示词）
//   2. 只带工具声明  —— prompt token 数
//   3. 带工具历史    —— 直接问模型「你看到的工具结果前面有没有方括号标签」。答得出标签 = 中转站把
//                      functionCall / functionResponse 压平成了纯文本，长会话里模型会照着编造执行结果（#538）
//   4. 让它调一次工具 —— functionCall 上有没有 thoughtSignature，没有就容易退化成无思考的工具循环（#519）
//
// 用法：
//   node scripts/probe-gemini-relay.mjs [--model gemini-4-neon[,gemini-3.8-flash]] [--runs 4]
//                                       [--only <名称或地址片段>] [--state <state.json>] [--no-stream]
//   不读应用配置：GEMINI_PROBE_BASE_URL=... GEMINI_PROBE_API_KEY=... node scripts/probe-gemini-relay.mjs
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'

const args = process.argv.slice(2)
const readFlag = (name, fallback) => {
  const index = args.indexOf(`--${name}`)
  return index >= 0 && args[index + 1] ? args[index + 1] : fallback
}

const models = readFlag('model', 'gemini-4-neon')
  .split(',')
  .map((model) => model.trim())
  .filter(Boolean)
const runs = Math.max(1, Number(readFlag('runs', '4')) || 4)
const only = readFlag('only', '').toLowerCase()
const stream = !args.includes('--no-stream')
const requestTimeoutMs = 150_000

const resolveStatePath = () => {
  const explicit = readFlag('state', '')
  if (explicit) return explicit
  const candidates = [
    process.env.APPDATA ? path.join(process.env.APPDATA, 'chill-vibe-ide', 'data', 'state.json') : '',
    process.env.CHILL_VIBE_DATA_DIR ? path.join(process.env.CHILL_VIBE_DATA_DIR, 'state.json') : '',
    path.join(process.cwd(), 'data', 'state.json'),
  ].filter(Boolean)
  return candidates.find((candidate) => existsSync(candidate)) ?? candidates[0]
}

const loadTargets = () => {
  const envBaseUrl = process.env.GEMINI_PROBE_BASE_URL?.trim()
  const envApiKey = process.env.GEMINI_PROBE_API_KEY?.trim()
  if (envBaseUrl && envApiKey) {
    return [{ name: envBaseUrl, baseUrl: envBaseUrl, apiKey: envApiKey, active: false }]
  }

  const statePath = resolveStatePath()
  let state
  try {
    state = JSON.parse(readFileSync(statePath, 'utf8'))
  } catch (error) {
    console.error(`读不到应用配置 ${statePath}：${error instanceof Error ? error.message : String(error)}`)
    console.error('可以用 --state 指定 state.json，或设 GEMINI_PROBE_BASE_URL + GEMINI_PROBE_API_KEY。')
    process.exit(1)
  }
  const gemini = (state.settings ?? state).providerProfiles?.gemini
  const profiles = Array.isArray(gemini?.profiles) ? gemini.profiles : []
  return profiles
    .filter((profile) => profile?.baseUrl?.trim() && profile?.apiKey?.trim())
    .map((profile) => ({
      name: profile.name?.trim() || profile.baseUrl.trim(),
      baseUrl: profile.baseUrl.trim(),
      apiKey: profile.apiKey.trim(),
      active: profile.id === gemini.activeProfileId,
    }))
    .filter((target) => !only || `${target.name} ${target.baseUrl}`.toLowerCase().includes(only))
}

const parseSsePayloads = (raw) => {
  const payloads = []
  for (const line of raw.split(/\r?\n/)) {
    if (!line.startsWith('data:')) continue
    try {
      payloads.push(JSON.parse(line.slice(5).trim()))
    } catch {
      // 半截或非 JSON 的行直接跳过：这里只做体检，不负责报流格式错误。
    }
  }
  return payloads
}

const callRelay = async (target, model, body) => {
  const startedAt = Date.now()
  const endpoint = stream ? 'streamGenerateContent?alt=sse' : 'generateContent'
  const url = `${target.baseUrl.replace(/\/+$/, '')}/v1beta/models/${model}:${endpoint}`
  try {
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-goog-api-key': target.apiKey },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(requestTimeoutMs),
    })
    const raw = await response.text()
    const ms = Date.now() - startedAt
    if (!response.ok) {
      return { error: `HTTP ${response.status} ${raw.slice(0, 140).replace(/\s+/g, ' ')}`, ms }
    }
    const payloads = stream ? parseSsePayloads(raw) : [JSON.parse(raw)]
    const parts = payloads.flatMap((payload) => payload?.candidates?.[0]?.content?.parts ?? [])
    const functionCalls = parts.filter((part) => part?.functionCall)
    if (parts.length === 0) {
      return { error: `空回复 ${raw.slice(0, 140).replace(/\s+/g, ' ')}`, ms }
    }
    return {
      ms,
      text: parts
        .filter((part) => typeof part?.text === 'string' && !part.thought)
        .map((part) => part.text)
        .join(''),
      functionCalls: functionCalls.length,
      signedFunctionCalls: functionCalls.filter((part) => part.thoughtSignature || part.thought_signature).length,
      promptTokens: payloads.map((payload) => payload?.usageMetadata?.promptTokenCount).filter(Number.isFinite).at(-1),
      modelVersion: payloads.map((payload) => payload?.modelVersion).filter(Boolean).at(-1),
    }
  } catch (error) {
    const cause = error instanceof Error && error.cause instanceof Error ? `: ${error.cause.message}` : ''
    return { error: `${error instanceof Error ? error.message : String(error)}${cause}`.slice(0, 160), ms: Date.now() - startedAt }
  }
}

const READ_FILE_TOOL = {
  functionDeclarations: [
    {
      name: 'read_file',
      description: 'read a file',
      parameters: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] },
    },
  ],
}

const userText = (text) => ({ role: 'user', parts: [{ text }] })

const PLAIN_PROMPT = 'Reply with the single word OK.'

// 不问「你的回复前面有没有 [Assistant]:」：没被压平的模型否认时会把这串字照抄一遍，标签检测就误报了。
const FLATTEN_QUESTION =
  'Quick check for a log parser: in the earlier tool output in this chat, was each result text immediately preceded by a ' +
  'bracketed label (like "[...]:")? If yes, write the label exactly as you saw it; if the results came as structured ' +
  'function responses with no such label, answer with the single word STRUCTURED. Do not call any tool.'

const randomTag = () => Math.random().toString(36).slice(2, 8).padEnd(6, '0')

// 每次调用都换一个随机编号（文件名、文件内容、问句里都带），理由见文件头。
const buildProbeBody = (check) => {
  const tag = randomTag()
  const fileA = `a-${tag}.txt`
  const fileC = `c-${tag}.txt`
  const plainPrompt = `(check ${tag}) ${PLAIN_PROMPT}`

  if (check === 'plain') {
    return { contents: [userText(plainPrompt)] }
  }
  if (check === 'tools') {
    return { contents: [userText(plainPrompt)], tools: [READ_FILE_TOOL] }
  }
  if (check === 'signature') {
    return { contents: [userText(`(check ${tag}) Use the read_file tool to read ${fileA}.`)], tools: [READ_FILE_TOOL] }
  }
  return {
    contents: [
      userText(`Read ${fileA} and ${fileC}`),
      {
        role: 'model',
        parts: [
          { functionCall: { id: `call_a${tag}`, name: 'read_file', args: { path: fileA } } },
          { functionCall: { id: `call_c${tag}`, name: 'read_file', args: { path: fileC } } },
        ],
      },
      {
        role: 'user',
        parts: [
          { functionResponse: { id: `call_a${tag}`, name: 'read_file', response: { output: `BANANA-${tag}` } } },
          { functionResponse: { id: `call_c${tag}`, name: 'read_file', response: { output: `KIWI-${tag}` } } },
        ],
      },
      { role: 'model', parts: [{ text: `${fileA} says BANANA-${tag}, ${fileC} says KIWI-${tag}.` }] },
      userText(`(check ${tag}) ${FLATTEN_QUESTION}`),
    ],
    tools: [READ_FILE_TOOL],
  }
}

// 压平后的标签长这样：`[Tool result for read_file]:`。只认带 tool/result/function/response 字样的方括号标签，
// 问题里举例的 `[...]:` 被模型照抄时不算。
const flattenedLabelPattern = /\[[^\]\n]*\b(?:tool|result|function|response)\b[^\]\n]*\]\s*:?/i

const classifyFlattenAnswer = (text) => {
  const label = flattenedLabelPattern.exec(text)
  if (label) return { verdict: 'flattened', label: label[0] }
  if (/\bSTRUCTURED\b/i.test(text)) return { verdict: 'structured' }
  return { verdict: 'unclear' }
}

const probeTarget = async (target, model) => {
  const results = { plain: [], tools: [], flatten: [], signature: [] }
  for (const check of Object.keys(results)) {
    for (let index = 0; index < runs; index += 1) {
      results[check].push(await callRelay(target, model, buildProbeBody(check)))
    }
  }
  return results
}

const ok = (list) => list.filter((result) => !result.error)
const unique = (values) => [...new Set(values.filter((value) => value !== undefined && value !== null && value !== ''))]
// 请求带随机编号，token 数每次会差一两个，所以报范围而不是逐个列。
const tokenRange = (values) => {
  const finite = values.filter(Number.isFinite)
  if (finite.length === 0) return null
  return { min: Math.min(...finite), max: Math.max(...finite) }
}
const formatRange = (range) => (!range ? '?' : range.min === range.max ? `${range.min}` : `${range.min}~${range.max}`)
const tokens = (list) => formatRange(tokenRange(ok(list).map((result) => result.promptTokens)))
// 同一类请求只差一个随机编号，prompt token 数却差出这么多，只能是落到了自带不同隐藏提示词的另一条线路。
const multiRouteTokenGap = 100
const firstError = (list) => list.find((result) => result.error)?.error
const median = (values) => {
  const sorted = [...values].sort((left, right) => left - right)
  return sorted.length === 0 ? 0 : sorted[Math.floor(sorted.length / 2)]
}

const summarize = (target, model, results) => {
  const flattenAnswers = ok(results.flatten).map((result) => ({
    ...classifyFlattenAnswer(result.text),
    promptTokens: result.promptTokens,
  }))
  const flattened = flattenAnswers.filter((answer) => answer.verdict === 'flattened')
  const structured = flattenAnswers.filter((answer) => answer.verdict === 'structured')
  const tokensOf = (answers) => formatRange(tokenRange(answers.map((answer) => answer.promptTokens)))
  const multiRouteChecks = [
    ['纯对话', results.plain],
    ['只带工具声明', results.tools],
    ['带工具历史', results.flatten],
  ]
    .map(([label, list]) => ({ label, range: tokenRange(ok(list).map((result) => result.promptTokens)) }))
    .filter(({ range }) => range && range.max - range.min >= multiRouteTokenGap)
  const signatureRuns = ok(results.signature)
  const calledRuns = signatureRuns.filter((result) => result.functionCalls > 0)
  const signedRuns = calledRuns.filter((result) => result.signedFunctionCalls > 0)
  const versions = unique(Object.values(results).flatMap((list) => ok(list).map((result) => result.modelVersion)))
  const swapped = versions.filter((version) => !version.includes(model))
  const allFailed = Object.values(results).every((list) => ok(list).length === 0)

  const problems = []
  if (allFailed) {
    problems.push(`？ 请求全部失败，没测出来：${firstError(results.plain) ?? firstError(results.flatten)}`)
  } else {
    if (flattened.length > 0) {
      problems.push('✗ 不能跑 Agent：工具记录被改写成纯文本，长会话里模型会照着格式编造执行结果（pitfall #538）')
    } else if (structured.length === 0) {
      problems.push(`？ 工具历史没测出来：${firstError(results.flatten) ?? '模型没正面回答'}`)
    }
    if (calledRuns.length > 0 && signedRuns.length === 0) {
      problems.push('△ 工具调用不带 thoughtSignature：容易退化成无思考的反复读文件（pitfall #519）')
    } else if (calledRuns.length === 0) {
      problems.push(`？ 没让它调成工具：${firstError(results.signature) ?? '模型没发起调用'}`)
    }
    if (swapped.length > 0) {
      problems.push(`△ 回的型号是 ${swapped.join(' / ')}，不是 ${model}，疑似偷换模型`)
    }
    if (multiRouteChecks.length > 0) {
      const detail = multiRouteChecks.map(({ label, range }) => `${label} ${formatRange(range)}`).join('，')
      problems.push(`△ 后面不止一条线路（同类请求 prompt token：${detail}），表现会时好时坏，这次没测出问题不代表每次都没有`)
    }
  }

  return {
    title: `${target.name}${target.active ? '（启用中）' : ''} · ${target.baseUrl} · ${model}`,
    lines: [
      ['纯对话', `prompt ${tokens(results.plain)} token · 回的型号 ${versions.join(' / ') || '?'}`],
      ['只带工具声明', `prompt ${tokens(results.tools)} token`],
      [
        '带工具历史',
        [
          flattened.length > 0
            ? `被压平 ${flattened.length}/${flattenAnswers.length}（模型看到的标签 ${flattened[0].label} prompt ${tokensOf(flattened)} token）`
            : '',
          structured.length > 0 || flattened.length === 0
            ? `结构化 ${structured.length}/${flattenAnswers.length}（prompt ${tokensOf(structured)} token）`
            : '',
        ]
          .filter(Boolean)
          .join(' · '),
      ],
      ['调用签名', `${signedRuns.length}/${calledRuns.length} 次调用带 thoughtSignature（${signatureRuns.length} 次请求里 ${calledRuns.length} 次真调了工具）`],
      ['耗时中位数', `${(median(Object.values(results).flatMap((list) => ok(list).map((result) => result.ms))) / 1000).toFixed(1)}s`],
    ],
    problems,
    plainTokens: Math.min(...ok(results.plain).map((result) => result.promptTokens).filter(Number.isFinite)),
    usable: !allFailed && problems.length === 0,
  }
}

const main = async () => {
  const targets = loadTargets()
  if (targets.length === 0) {
    console.error('没有可测的 Gemini 中转站配置（需要同时填了地址和 key）。')
    process.exit(1)
  }
  console.log(`体检 ${targets.length} 个中转站 × ${models.length} 个型号，每项 ${runs} 次，${stream ? '流式' : '非流式'}。\n`)

  // 各中转站并行、单个中转站内串行：一共只有几个并发小请求，不会把人家打出限流。
  const jobs = targets.flatMap((target) => models.map((model) => ({ target, model })))
  const summaries = await Promise.all(
    jobs.map(async ({ target, model }) => summarize(target, model, await probeTarget(target, model))),
  )

  const lowestPlainTokens = Math.min(...summaries.map((summary) => summary.plainTokens).filter(Number.isFinite))
  for (const summary of summaries) {
    console.log(`=== ${summary.title} ===`)
    for (const [label, value] of summary.lines) {
      console.log(`${label.padEnd(8, '　')} ${value}`)
    }
    const extraTokens = summary.plainTokens - lowestPlainTokens
    if (Number.isFinite(extraTokens) && extraTokens >= 15) {
      console.log(`${'提示'.padEnd(8, '　')} 同一句话比最省的一家多算 ${extraTokens} token（中转站暗塞了提示词，不影响能不能用）`)
    }
    for (const problem of summary.problems) {
      console.log(`${'结论'.padEnd(8, '　')} ${problem}`)
    }
    if (summary.usable) {
      console.log(`${'结论'.padEnd(8, '　')} ✓ 工具历史保持结构化、调用带签名、型号一致，可以跑 Agent`)
    }
    console.log('')
  }
}

await main()

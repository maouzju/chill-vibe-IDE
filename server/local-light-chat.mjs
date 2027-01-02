import { createInterface } from 'node:readline'
import { Readable } from 'node:stream'

export class ModelError extends Error {}

export function functions(web) {
  const descriptions = {
    list: 'Relative directory, . for root',
    find: 'Filename substring',
    read: 'Relative file path; offset in bytes',
    prune: 'Comma-separated history IDs to forget',
    compact: 'Summary replacing history, keeping the request',
    ...(web && { web_search: 'Public search terms', web_read: 'Public HTTPS URL; offset in characters' }),
  }
  return Object.entries(descriptions).map(([name, description]) => ({
    type: 'function', function: { name, description, parameters: {
      type: 'object', required: ['arg'], properties: {
        arg: { type: 'string' },
        ...(['read','web_read'].includes(name) && { offset: { type: 'integer', minimum: 0 } }),
      },
    } },
  }))
}

async function* events(response) {
  if (!response.headers.get('content-type')?.includes('text/event-stream')) {
    yield await response.json()
    return
  }
  const input = Readable.fromWeb(response.body)
  const lines = createInterface({ input, crlfDelay: Infinity })
  let ended = false
  try {
    for await (const line of lines) {
      if (!line.startsWith('data:')) continue
      const data = line.slice(5).trim()
      if (!data) continue
      if (data === '[DONE]') return
      const frame = JSON.parse(data)
      if (frame.choices?.[0]?.finish_reason) ended = true
      yield frame
    }
    if (!ended) throw new ModelError('Incomplete model stream')
  } finally {
    lines.close()
    input.destroy()
  }
}

const prefix = 'CV_TOOL '
async function parse(response, delta, fallback) {
  let text = '', finish, usage, visible = false
  let pending = '', start = true, thinking = false
  const calls = new Map()
  for await (const frame of events(response)) {
    if (frame.error) throw new ModelError('Model stream error')
    usage = frame.usage ?? usage
    const choice = frame.choices?.[0]
    if (!choice) continue
    finish = choice.finish_reason ?? finish
    const part = choice.delta ?? choice.message
    for (const [i, item] of (part?.tool_calls ?? []).entries()) {
      const index = item.index ?? i
      if (!Number.isSafeInteger(index) || index < 0 || index > 7) throw new ModelError('Invalid tool index')
      const call = calls.get(index) ?? { type: 'function', function: { name: '', arguments: '' } }
      if (item.id) call.id = item.id
      const args = item.function?.arguments
      call.function.name += item.function?.name ?? ''
      if (args != null) call.function.arguments += typeof args === 'string' ? args : JSON.stringify(args)
      calls.set(index, call)
    }
    if (typeof part?.content === 'string' && part.content) {
      let chunk = part.content
      // Only a leading reasoning block is special. Preserve literal examples inside the answer.
      if (start) {
        pending += chunk
        if ('<think>'.startsWith(pending.trimStart())) continue
        start = false
        thinking = pending.trimStart().startsWith('<think>')
        chunk = pending
        pending = ''
      }
      if (thinking) {
        pending += chunk
        const end = pending.indexOf('</think>')
        if (end < 0) {
          pending = pending.slice(-7)
          continue
        }
        chunk = pending.slice(end + 8)
        pending = ''
        thinking = false
      }
      text += chunk
      if (visible) delta(chunk)
      else if (!fallback || (!prefix.startsWith(text.trimStart()) && !text.trimStart().startsWith(prefix))) {
        visible = true
        delta(text)
      }
    }
  }
  if (start && pending.trim() && !pending.trimStart().startsWith('<think>')) text = pending
  if (calls.size && !['stop', 'tool_calls'].includes(finish)) throw new ModelError('Incomplete tool call')
  if (finish === 'content_filter') throw new ModelError('Content filtered')
  if (fallback && text.trimStart().startsWith(prefix) && finish !== 'length') {
    const { tool, arg, offset } = JSON.parse(text.trimStart().slice(prefix.length))
    calls.set(0, { type: 'function', function: { name: tool, arguments: JSON.stringify({ arg, offset }) } })
    text = ''
  }
  if (!calls.size && (!text.trim() || finish === 'tool_calls')) throw new ModelError('Empty model response')
  if (!visible && text) delta(text)
  const ids = new Set()
  for (const [index, call] of calls) {
    call.id ||= 'call_' + index
    if (typeof call.function.name !== 'string' || !call.function.name || typeof call.id !== 'string' || ids.has(call.id)) throw new ModelError('Invalid tool call')
    ids.add(call.id)
  }
  return { text, calls: [...calls.values()], finish, usage }
}

export function chat(entry, thinking, tools, emit, en) {
  let stream = true
  let native = true
  const options = thinking ? {} : { reasoning_effort: 'none', chat_template_kwargs: { enable_thinking: false } }
  const fallback = '\nTo call a tool, reply only CV_TOOL {"tool":"NAME","arg":"VALUE","offset":0}. Tools: ' +
    tools.map(t => t.function.name + ': ' + t.function.description).join('; ')

  return async function complete(messages, max_tokens, summary = false) {
    for (;;) {
      const body = { model: entry.model, messages, max_tokens, stream: stream && !summary, ...options }
      if (!summary && native) body.tools = tools
      if (!summary && !native) body.messages = [{ role: 'system', content: messages[0].content + fallback }, ...messages.slice(1)]
      const response = await fetch(entry.baseUrl + '/chat/completions', {
        method: 'POST', redirect: 'error', signal: AbortSignal.timeout(600000),
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + entry.apiKey },
        body: JSON.stringify(body),
      })
      if (response.ok) {
        const result = await parse(response, text => { if (!summary) emit({ delta: text }) }, !native && !summary)
        return { ...result, native }
      }
      const detail = await response.text()
      if (response.status === 413) throw new ModelError('context overflow')
      if ([400, 422].includes(response.status)) {
        if (/context (?:length|window|size|overflow|too long)|too many tokens|exceeds? (?:the )?context|context_length_exceeded/i.test(detail))
          throw new ModelError('context overflow')
        // Never replay partial output, authorization errors or an arbitrary backend failure.
        if (/unsupported|not supported|does not support|unknown|unexpected|extra_forbidden|not permitted|invalid|requires?/i.test(detail)) {
          const option = Object.keys(options).find(key => detail.includes(key))
          if (option) {
            delete options[option]
            if (!Object.keys(options).length) emit({ log: en ? 'Server controls thinking.' : '服务不支持关闭思考，已沿用服务端设置。' })
            continue
          }
          if (body.tools && /\btools?\b|tool_choice|tool.call/i.test(detail) && !messages.some(m => m.role === 'tool')) {
            native = false
            emit({ log: en ? 'Using text tool protocol.' : '模型不支持原生工具，已使用文本调用。' })
            continue
          }
          if (body.stream && /\bstream(ing)?\b/i.test(detail)) {
            stream = false
            continue
          }
        }
      }
      const hint = {
        401: en ? 'Check the API key.' : '请检查本地模型的接口密钥。',
        403: en ? 'Check model access.' : '请检查该接口是否允许访问这个模型。',
        404: en ? 'Check the model name and endpoint.' : '请检查模型名和接口地址，确认服务已加载该模型。',
        429: en ? 'Server busy. Try again later.' : '服务繁忙，请稍后再试。',
      }[response.status]
      throw new ModelError('Chat Completions HTTP ' + response.status + (hint ? ' · ' + hint : ''))
    }
  }
}

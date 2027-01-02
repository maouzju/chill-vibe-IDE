import { createInterface } from 'node:readline'
import { Readable } from 'node:stream'

export class ModelError extends Error {}

export function functions(web) {
  const descriptions = {
    list: 'Relative directory, . for root',
    find: 'Filename substring',
    read: 'Relative file path; offset in bytes',
    prune: 'Forget earlier messages by position, oldest first (1,2,...)',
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

class StreamRejection extends Error {}
const overflow = /context (?:length|window|size|overflow|too long)|too many tokens|exceeds? (?:the )?context|context_length_exceeded/i
const prefix = 'CV_TOOL '
async function parse(response, delta, fallback) {
  let text = '', finish, usage, visible = false
  let pending = '', start = true, thinking = false
  const calls = new Map()
  for await (const frame of events(response)) {
    if (frame.error) {
      // Some local gateways have already sent HTTP 200 before the model rejects the prompt.
      if (!visible && !calls.size && !text.trim()) throw new StreamRejection(JSON.stringify(frame.error))
      throw new ModelError('Model stream error')
    }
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
  const textCall = fallback && text.trimStart().startsWith(prefix)
  if ((calls.size || textCall) && !['stop', 'tool_calls'].includes(finish)) throw new ModelError('Incomplete tool call')
  if (finish === 'content_filter') throw new ModelError('Content filtered')
  if (textCall) {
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

export function chat(entry, thinking, tools, emit, copy) {
  let stream = true
  let native = true
  const options = thinking ? {} : { reasoning_effort: 'none', chat_template_kwargs: { enable_thinking: false } }
  const fallback = '\nTo call a tool, reply only CV_TOOL {"tool":"NAME","arg":"VALUE","offset":0}. Tools: ' +
    tools.map(t => t.function.name + ': ' + t.function.description).join('; ')

  return async function complete(messages, max_tokens, summary = false, final = false) {
    for (;;) {
      const body = { model: entry.model, messages, max_tokens, stream: stream && !summary, ...options }
      if (final) body.messages = [{ role: 'system', content: messages[0].content +
        '\nNo more tools. Answer now using available evidence. Explain any missing information.' }, ...messages.slice(1)]
      else if (!summary && native) body.tools = tools
      else if (!summary && !native) body.messages = [{ role: 'system', content: messages[0].content + fallback }, ...messages.slice(1)]
      const response = await fetch(entry.baseUrl + '/chat/completions', {
        method: 'POST', redirect: 'error', signal: AbortSignal.timeout(600000),
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + entry.apiKey },
        body: JSON.stringify(body),
      })
      let detail
      if (response.ok) {
        try {
          const result = await parse(response, text => { if (!summary) emit({ delta: text }) }, !native && !summary)
          return { ...result, native }
        } catch (error) {
          if (!(error instanceof StreamRejection)) throw error
          detail = error.message
        }
      } else detail = await response.text()
      if (response.status === 413) throw new ModelError('context overflow')
      if (response.ok || [400, 422].includes(response.status)) {
        if (overflow.test(detail)) {
          const error = new ModelError('context overflow')
          const limit = /available context size\s*\(([\d,]+) tokens?\)|maximum context length is\s*([\d,]+)|"n_ctx"\s*:\s*(\d+)/i.exec(detail)
          if (limit) error.window = Number((limit[1] ?? limit[2] ?? limit[3]).replaceAll(',', ''))
          throw error
        }
        // Never replay partial output, authorization errors or an arbitrary backend failure.
        if (/unsupported|not supported|does not support|unknown|unexpected|extra_forbidden|not permitted|invalid|requires?/i.test(detail)) {
          const option = Object.keys(options).find(key => detail.includes(key))
          if (option) {
            delete options[option]
            if (!Object.keys(options).length) emit({ log: copy.thinking })
            continue
          }
          if (body.tools && /\btools?\b|tool_choice|tool.call/i.test(detail) && !messages.some(m => m.role === 'tool')) {
            native = false
            emit({ log: copy.fallback })
            continue
          }
          if (body.stream && /\bstream(ing)?\b/i.test(detail)) {
            stream = false
            continue
          }
        }
      }
      if (response.ok) throw new ModelError('Model stream error')
      const hint = {
        401: copy.key,
        403: copy.access,
        404: copy.model,
        429: copy.busy,
      }[response.status]
      throw new ModelError('Chat Completions HTTP ' + response.status + (hint ? ' · ' + hint : ''))
    }
  }
}

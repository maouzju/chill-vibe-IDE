const size = value => Number.isSafeInteger(value) && value > 0 && value <= 10_000_000 ? value : undefined
const rows = value => Array.isArray(value) ? value : []
const minimum = (...values) => {
  const valid = values.filter(size)
  return valid.length ? Math.min(...valid) : undefined
}

export async function modelWindow({ model, apiKey, baseUrl, contextSize, anthropic = false }) {
  if (contextSize) return { tokens: contextSize, source: 'manual' }
  const root = baseUrl.replace(/\/v1$/i, '')
  const local = ['127.0.0.1', 'localhost', '[::1]'].includes(new URL(root).hostname)
  const deadline = AbortSignal.timeout(2000)
  async function metadata(path, body) {
    try {
      const response = await fetch(root + path, {
        signal: AbortSignal.any([deadline, AbortSignal.timeout(900)]), redirect: 'error',
        headers: { Authorization: 'Bearer ' + apiKey, 'Content-Type': 'application/json',
          ...(anthropic ? { 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' } : {}) },
        ...(body ? { method: 'POST', body: JSON.stringify(body) } : {}),
      })
      if (response.ok) return await response.json()
      await response.body?.cancel()
    } catch { /* Model metadata is optional. */ }
  }

  // A model's advertised maximum may greatly exceed the KV cache loaded on this GPU.
  const ps = await metadata('/api/ps')
  if (Array.isArray(ps?.models)) {
    const name = model.replace(/:latest$/, '')
    const active = ps.models.find(row => [row?.name, row?.model].some(id =>
      typeof id === 'string' && id.replace(/:latest$/, '') === name))
    if (size(active?.context_length)) return { tokens: active.context_length, source: 'Ollama /api/ps' }
    const info = await metadata('/api/show', { model })
    const configured = size(Number(/^\s*num_ctx\s+(\d+)\s*$/m.exec(info?.parameters)?.[1]))
    const ceiling = size(Object.entries(info?.model_info ?? {}).find(([key]) => key.endsWith('.context_length'))?.[1])
    const env = local ? size(Number(process.env.OLLAMA_CONTEXT_LENGTH)) : undefined
    const tokens = minimum(configured ?? env, ceiling)
    // A cold model's training maximum does not tell us how much KV cache will be allocated.
    if (tokens && (configured || env)) return { tokens, source: 'Ollama ' + (tokens === configured ? 'num_ctx' :
      tokens === env ? 'OLLAMA_CONTEXT_LENGTH' : 'model_info') }
    return { ceiling }
  }

  const catalog = await metadata('/api/v1/models')
  const models = rows(catalog?.models)
  const instance = models.flatMap(row => rows(row?.loaded_instances)).find(item => item?.id === model)
  const lm = models.find(row => row?.key === model)
  const loaded = size(instance?.config?.context_length) ??
    minimum(...rows(lm?.loaded_instances).map(item => item?.config?.context_length))
  if (loaded) return { tokens: loaded, source: 'LM Studio' }
  const list = await metadata('/v1/models')
  const row = rows(list?.data).find(item => item?.id === model)
  if (row && list.data.length === 1) {
    const props = await metadata('/props')
    const tokens = size(props?.default_generation_settings?.n_ctx)
    if (tokens) return { tokens, source: 'llama.cpp' }
  }
  const limit = minimum(row?.context_length, row?.context_window, row?.contextWindow,
    row?.max_model_len, row?.max_context_length, row?.max_input_tokens, lm?.max_context_length)
  if (limit) return { tokens: limit, source: limit === lm?.max_context_length ? 'LM Studio max' : '/v1/models' }
  return {}
}

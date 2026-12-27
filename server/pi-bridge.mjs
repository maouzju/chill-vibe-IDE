// Copied to the turn's private agent directory. Imports are provided by Pi,
// not bundled in Chill Vibe. No per-turn data or credentials in this file.
import { getBuiltinModel } from '@earendil-works/pi-ai/providers/all'

export default function bridge(pi) {
  const { route, model, contextWindow, catalog, servers, binding, resume } = JSON.parse(process.env.CHILL_VIBE_PI_BOOTSTRAP)
  delete process.env.CHILL_VIBE_PI_BOOTSTRAP
  const builtin = getBuiltinModel(catalog, model)
  const known = builtin?.api === route.api ? builtin : undefined
  // Copy capabilities, never the catalog's original endpoint or headers.
  pi.registerProvider('chill-vibe', {
    ...route,
    models: [
      {
        id: model,
        name: model,
        input: known?.input ?? ['text', 'image'],
        reasoning: known?.reasoning ?? false,
        thinkingLevelMap: known?.thinkingLevelMap,
        contextWindow: contextWindow ?? known?.contextWindow ?? 128000,
        maxTokens: known?.maxTokens ?? 8192,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      },
    ],
  })
  for (const [name, server] of Object.entries(servers)) pi.registerMcpServer(name, server)

  // Pi persists error messages before the host can redact its UI. Some gateways
  // echo submitted credentials on 403/503; scrub those *before* appendMessage.
  pi.on('message_end', ({ message }) => {
    if (message.role === 'assistant' && message.errorMessage) {
      return { message: { ...message, errorMessage: message.errorMessage.replaceAll(route.apiKey, '[redacted]') } }
    }
  })

  // RPC confirmation is an internal gate, never a model- or user-supplied decision.
  pi.on('tool_call', async (event, ctx) => {
    try {
      const reply = await ctx.ui.input(
        'chill-vibe-guard',
        JSON.stringify({
          name: event.toolName,
          args: event.input,
        }),
        { timeout: 15000 },
      )
      if (reply === 'allow') return
      return { block: true, reason: reply || 'Tool check timed out.' }
    } catch {
      return { block: true, reason: 'Tool check unavailable.' }
    }
  })
  // A restored card may race a profile update. Check ownership inside the
  // actual session, independent of the UI's parking keys. Not sent to the model.
  pi.on('session_start', (_event, ctx) => {
    const tag = 'chill-vibe-route'
    if (resume) {
      const previous = ctx.sessionManager.getEntries().find((e) => e.type === 'custom' && e.customType === tag)
      if (previous?.data !== binding) {
        ctx.ui.notify('chill-vibe-wrong-route')
        return
      }
    } else {
      pi.appendEntry(tag, binding)
    }
    ctx.ui.notify('chill-vibe-ready')
  })
}

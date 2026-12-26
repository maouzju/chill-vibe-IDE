import { z } from 'zod'

// Codex owns authentication. Decode only the metadata needed to keep a rotated
// token on the same Pi session. The service validates the token itself.
const claimsSchema = z.object({
  exp: z.number().int().positive(),
  sub: z.string().trim().min(1).optional(),
  'https://api.openai.com/auth': z.object({
    chatgpt_account_id: z.string().trim().min(1),
    chatgpt_user_id: z.string().trim().min(1).optional(),
  }),
})

const parseLogin = (status: Record<string, unknown> | null) => {
  if (status?.authMethod !== 'chatgpt' || typeof status.authToken !== 'string') return null
  const apiKey = status.authToken
  if (!/^[a-zA-Z0-9_-]+\.[a-zA-Z0-9_-]+\.[a-zA-Z0-9_-]+$/.test(apiKey)) return null
  try {
    const claims = claimsSchema.parse(JSON.parse(Buffer.from(apiKey.split('.')[1]!, 'base64url').toString('utf8')))
    const auth = claims['https://api.openai.com/auth']
    const user = auth.chatgpt_user_id ?? claims.sub
    if (!user) return null
    const identity = JSON.stringify([auth.chatgpt_account_id, user])
    return { apiKey, identity, expires: claims.exp * 1000 }
  } catch {
    return null
  }
}

export const resolvePiCodexLogin = async (
  read: (refresh: boolean) => Promise<Record<string, unknown> | null>,
) => {
  const login = parseLogin(await read(false))
  if (!login || login.expires > Date.now() + 60_000) return login
  const renewed = parseLogin(await read(true))
  return renewed && renewed.identity === login.identity && renewed.expires > Date.now() ? renewed : null
}

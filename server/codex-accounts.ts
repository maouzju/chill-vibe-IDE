import path from 'node:path'
import os from 'node:os'
import { codexAccountSchema, type Provider } from '../shared/schema.js'
import { getAppDataDir } from './app-paths.js'

export function accountHome(provider: Provider, accountId?: string) {
  if (accountId === undefined) return undefined
  if (provider !== 'codex') throw new Error('Invalid account provider')
  // The web fallback data dir may be inside a repository. Never place OAuth credentials there.
  const root = process.env.CHILL_VIBE_DATA_DIR?.trim() ? getAppDataDir() : path.join(os.homedir(), '.chill-vibe')
  return path.join(root, 'codex-accounts', codexAccountSchema.parse(accountId))
}

export function useAccountHome(runtime: { env: NodeJS.ProcessEnv; args: string[] }, home: string) {
  runtime.env.CODEX_HOME = home
  delete runtime.env.CODEX_API_KEY
  delete runtime.env.CODEX_ACCESS_TOKEN
  runtime.args.push('-c', 'cli_auth_credentials_store="file"')
}

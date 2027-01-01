import path from 'node:path'
import os from 'node:os'
import { loginAccountSchema, type Provider } from '../shared/schema.js'
import { getAppDataDir } from './app-paths.js'

export function accountHome(provider: Provider, accountId?: string) {
  if (accountId === undefined) return undefined
  loginAccountSchema.parse({ provider, accountId })
  // The web fallback data dir may be inside a repository. Never place OAuth credentials there.
  const root = process.env.CHILL_VIBE_DATA_DIR?.trim() ? getAppDataDir() : path.join(os.homedir(), '.chill-vibe')
  return path.join(root, provider + '-accounts', accountId)
}

export function useAccountHome(provider: Provider, runtime: { env: NodeJS.ProcessEnv; args: string[] }, home: string) {
  const { env } = runtime
  if (provider === 'claude') {
    env.CLAUDE_CONFIG_DIR = home
    delete env.CLAUDE_HOME
    delete env.CLAUDE_CODE_OAUTH_TOKEN
    delete env.CLAUDE_CODE_OAUTH_TOKEN_FILE_DESCRIPTOR
    delete env.CLAUDE_CODE_USE_BEDROCK
    delete env.CLAUDE_CODE_USE_VERTEX
    delete env.CLAUDE_CODE_USE_FOUNDRY
    return
  }
  if (provider === 'gemini') {
    env.GEMINI_CLI_HOME = home
    delete env.GOOGLE_GENAI_USE_VERTEXAI
    delete env.GOOGLE_GENAI_USE_GCA
    delete env.GOOGLE_APPLICATION_CREDENTIALS
    delete env.GOOGLE_CLOUD_ACCESS_TOKEN
    return
  }
  runtime.env.CODEX_HOME = home
  delete runtime.env.CODEX_API_KEY
  delete runtime.env.CODEX_ACCESS_TOKEN
  runtime.args.push('-c', 'cli_auth_credentials_store="file"')
}

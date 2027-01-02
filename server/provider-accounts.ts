import { lstat, mkdir, readFile, readdir, rename, unlink, writeFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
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

async function localEntry(file: string, directory: boolean) {
  const info = await lstat(file).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') throw error
  })
  if (!info) return false
  if (info.isSymbolicLink() || !(directory ? info.isDirectory() : info.isFile())) throw Error('Unexpected account path')
  return true
}

export async function prepareAccountHome(provider: Provider, runtime: Parameters<typeof useAccountHome>[1], home: string) {
  const temp = path.join(home, 'runtime-tmp')
  const cache = path.join(home, 'runtime-cache')
  for (const dir of [path.dirname(home), home, temp, cache]) {
    if (!await localEntry(dir, true)) await mkdir(dir, { recursive: true, mode: 0o700 })
  }
  useAccountHome(provider, runtime, home)
  Object.assign(runtime.env, { TEMP: temp, TMP: temp, TMPDIR: temp, XDG_CACHE_HOME: cache })
}

// A CLI home also owns conversations and databases. Never delete the home or enumerate
// arbitrary descendants. Replace mixed settings atomically without editing hard links in place.
async function stripFields(file: string, fields: string[]) {
  if (!await localEntry(file, false)) return
  const data = JSON.parse(await readFile(file, 'utf8'))
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw Error('Invalid account settings')
  if (!fields.some(key => Object.hasOwn(data, key))) return
  for (const key of fields) delete data[key]
  if (!Object.keys(data).length) return unlink(file)
  const temp = file + '.' + randomUUID()
  try {
    await writeFile(temp, JSON.stringify(data, null, 2), {flag:'wx', mode:0o600})
    await rename(temp, file)
  } finally {
    await unlink(temp).catch(() => {})
  }
}

export async function signOutLocally(provider: Provider, id: string) {
  const home = accountHome(provider, id)
  if (!home) throw Error('Missing account')
  if (!await localEntry(path.dirname(home), true) || !await localEntry(home, true)) return
  if (provider === 'claude') {
    await stripFields(path.join(home, '.claude.json'), ['oauthAccount', 'userID'])
    await stripFields(path.join(home, '.credentials.json'), ['claudeAiOauth'])
    return
  }
  const dirs: string[] = []
  if (provider === 'gemini') {
    const overlays = path.join(home, 'gemini-home-overlay')
    if (await localEntry(overlays, true)) {
      for (const key of await readdir(overlays)) {
        const root = path.join(overlays,key)
        if (/^[a-f0-9]{16}$/.test(key) && await localEntry(root,true)) dirs.push(path.join(root,'.gemini'))
      }
    }
    dirs.push(path.join(home,'.gemini'))
  } else dirs.push(home)
  const names = provider === 'codex' ? ['installation_id','auth.json'] :
    ['installation_id','google_accounts.json','oauth_creds.json']
  const targets: string[] = []
  for (const dir of dirs) {
    if (!await localEntry(dir, true)) continue
    for (const name of names) {
      const file = path.join(dir, name)
      if (await localEntry(file, false)) targets.push(file)
    }
  }
  for (const file of targets) await unlink(file)
}

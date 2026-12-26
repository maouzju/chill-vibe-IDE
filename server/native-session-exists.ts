import { piSessionFile } from './pi-sessions.js'
import { readdir, stat } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

// 原生会话存活探测：发请求之前先确认「卡上挂的那个会话号在 CLI 那边真的有文件」。
//
// 症状（2026-12-10 现场）：Gemini 卡点「继续」后模型说没承接到上文，用户一轮需求白丢。
// 根因：上一轮只跑了 2 秒就被停掉（`[chat-stop] origin=manual ageMs=1987`），CLI 还没把会话
//   写盘，但卡片已经从 init 事件里认领了这个会话号；下一次 `--resume <死号>` 报会话不存在，
//   providers 的兜底会开新会话、却只把「请继续。」三个字发过去，整段历史留在原地。
// 做法：不知道就返回 undefined（绝不因为扫不到而误判），确定文件不存在才返回 false，
//   调用方据此放弃续传、走 seeding 全量重放。
//
// Codex 的 rollout 按 ~/.codex/sessions/<年>/<月>/<日>/ 分层，扫描成本与收益不成比例，
// 这一档先不判（undefined = 不阻塞发送）。

export type NativeSessionProvider = 'claude' | 'codex' | 'gemini'

export type NativeSessionExists = boolean | undefined

export const resolveNativeSessionHomes = (env: NodeJS.ProcessEnv): string[] => {
  const configured = env.CHILL_VIBE_EXTERNAL_HISTORY_HOME?.trim()
  if (configured) {
    return [path.resolve(configured)]
  }
  const candidates = [
    env.HOME?.trim(),
    env.USERPROFILE?.trim(),
    env.HOMEDRIVE && env.HOMEPATH ? path.join(env.HOMEDRIVE, env.HOMEPATH) : undefined,
    os.homedir(),
  ]
  const unique = new Set<string>()
  for (const candidate of candidates) {
    if (candidate) {
      unique.add(path.resolve(candidate))
    }
  }
  return Array.from(unique)
}

// 与 server/gemini-session-usage.ts 同口径：设了 GEMINI_CLI_HOME 就只认它。
const resolveGeminiTmpDirs = (env: NodeJS.ProcessEnv): string[] => {
  const configured = env.GEMINI_CLI_HOME?.trim()
  const homes = configured ? [path.resolve(configured)] : resolveNativeSessionHomes(env)
  return homes.map((homeDir) => path.join(homeDir, '.gemini', 'tmp'))
}

// 与 server/provider-skills.ts 同口径：claude 的配置家目录可由 CLAUDE_CONFIG_DIR / CLAUDE_HOME 指定，
// 设了之后 claude 会把整个配置目录（含 projects/）搬过去。若还只看 ~/.claude/projects，
// 这类用户的每条会话都会被误判成「不存在」，于是每条消息都退化成 6k 全量重放。
const resolveClaudeProjectsDirs = (env: NodeJS.ProcessEnv): string[] => {
  const configured = [env.CLAUDE_CONFIG_DIR, env.CLAUDE_HOME]
    .map((value) => value?.trim())
    .filter((value): value is string => Boolean(value))
  if (configured.length > 0) {
    return configured.map((dir) => path.join(path.resolve(dir), 'projects'))
  }
  return resolveNativeSessionHomes(env).map((homeDir) => path.join(homeDir, '.claude', 'projects'))
}

const listDirNames = async (dir: string): Promise<string[] | null> => {
  try {
    return await readdir(dir)
  } catch {
    return null
  }
}

const geminiSessionExists = async (
  sessionId: string,
  env: NodeJS.ProcessEnv,
): Promise<NativeSessionExists> => {
  const shortId = sessionId.slice(0, 8)
  const jsonSuffix = `-${shortId}.json`
  const jsonlSuffix = `-${shortId}.jsonl`
  let scannedRoots = 0

  for (const tmpDir of resolveGeminiTmpDirs(env)) {
    const projects = await listDirNames(tmpDir)
    if (!projects) continue
    scannedRoots += 1
    for (const project of projects) {
      const files = await listDirNames(path.join(tmpDir, project, 'chats'))
      if (!files) continue
      for (const name of files) {
        if (!name.startsWith('session-')) continue
        // 0.24.5 写 .json，0.72.0+ 写 .jsonl，两种都认。
        if (name.endsWith(jsonlSuffix) || name.endsWith(jsonSuffix)) {
          return true
        }
      }
    }
  }

  return scannedRoots > 0 ? false : undefined
}

// A missing/unreadable root is inconclusive, just as it is for the resume probe.
export const locateClaudeSession = async (
  sessionId: string,
  env: NodeJS.ProcessEnv,
): Promise<string | false | undefined> => {
  if (!/^[\w-]+$/.test(sessionId)) return undefined
  const fileName = `${sessionId}.jsonl`
  let scannedRoots = 0

  for (const projectsDir of resolveClaudeProjectsDirs(env)) {
    const projects = await listDirNames(projectsDir)
    if (!projects) continue
    scannedRoots += 1
    for (const project of projects) {
      const candidate = path.join(projectsDir, project, fileName)
      if (await stat(candidate).then(info => info.isFile(), () => false)) return candidate
    }
  }

  return scannedRoots > 0 ? false : undefined
}

export const checkNativeSessionExists = async ({
  provider,
  sessionId,
  env = process.env,
}: {
  provider: NativeSessionProvider
  sessionId: string
  env?: NodeJS.ProcessEnv
}): Promise<NativeSessionExists> => {
  const id = sessionId.trim()
  if (id.startsWith('pi-')) {
    const file = piSessionFile(id, provider)
    if (!file) return undefined
    return stat(file).then(info => info.isFile() && info.size > 0,
      (e: NodeJS.ErrnoException) => e.code === 'ENOENT' ? false : undefined)
  }
  // 只有一个 8 位短号（或更短、或空）时无从区分是哪条会话，交给调用方按原样发。
  if (id.length <= 8) {
    return undefined
  }
  if (provider === 'gemini') {
    return geminiSessionExists(id, env)
  }
  if (provider === 'claude') {
    const file = await locateClaudeSession(id, env)
    return file === undefined ? undefined : Boolean(file)
  }
  return undefined
}

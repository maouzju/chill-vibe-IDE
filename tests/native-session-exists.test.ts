import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { checkNativeSessionExists } from '../server/native-session-exists.ts'

// 需求（2026-12-10）：Gemini 卡点「继续」时，如果卡上挂的会话号在 CLI 那边根本没有文件
// （上一轮 2 秒就被停掉、CLI 还没落盘），现在会照发「--resume 死会话号」，CLI 报会话不存在后
// 兜底自动开一个空会话、只把「请继续。」发过去——整段上下文丢失。发之前先确认会话真的存在，
// 不存在就不能再拿它当续传目标，交给 seeding 全量重放。

const makeHome = async (prefix: string) => mkdtemp(path.join(os.tmpdir(), prefix))

test('gemini: missing session file is reported as gone, existing one as present', async () => {
  const home = await makeHome('chill-vibe-native-session-')
  try {
    const chats = path.join(home, '.gemini', 'tmp', 'jingang', 'chats')
    await mkdir(chats, { recursive: true })
    await writeFile(path.join(chats, 'session-2026-12-10T10-43-903c9739.jsonl'), '{}\n')

    const env = { CHILL_VIBE_EXTERNAL_HISTORY_HOME: home }

    assert.equal(
      await checkNativeSessionExists({
        provider: 'gemini',
        sessionId: '903c9739-f753-4f51-9adb-b6d3cc7c89a2',
        env,
      }),
      true,
    )
    // 2026-12-10 现场：卡上挂着 f81e6613-…，全部项目目录里一个文件都没有。
    assert.equal(
      await checkNativeSessionExists({
        provider: 'gemini',
        sessionId: 'f81e6613-bb94-4a8a-ab18-5caecea20aec',
        env,
      }),
      false,
    )
  } finally {
    await rm(home, { recursive: true, force: true })
  }
})

test('gemini: a home without any gemini tmp dir is inconclusive, never "gone"', async () => {
  const home = await makeHome('chill-vibe-native-session-empty-')
  try {
    // 扫不到任何会话根目录时不能断言会话已丢：可能是用户换了家目录 / 首次安装，
    // 误判会把一条本来还能续的会话强行重放。
    assert.equal(
      await checkNativeSessionExists({
        provider: 'gemini',
        sessionId: '903c9739-f753-4f51-9adb-b6d3cc7c89a2',
        env: { CHILL_VIBE_EXTERNAL_HISTORY_HOME: home },
      }),
      undefined,
    )
  } finally {
    await rm(home, { recursive: true, force: true })
  }
})

test('claude: session transcript file decides, unknown provider is inconclusive', async () => {
  const home = await makeHome('chill-vibe-native-session-claude-')
  try {
    const projectDir = path.join(home, '.claude', 'projects', 'D--Git-jingang')
    await mkdir(projectDir, { recursive: true })
    await writeFile(path.join(projectDir, '9ef0e398-2c8f-4a3e-8ee5-e4556c544e6c.jsonl'), '')

    const env = { CHILL_VIBE_EXTERNAL_HISTORY_HOME: home }

    assert.equal(
      await checkNativeSessionExists({
        provider: 'claude',
        sessionId: '9ef0e398-2c8f-4a3e-8ee5-e4556c544e6c',
        env,
      }),
      true,
    )
    assert.equal(
      await checkNativeSessionExists({
        provider: 'claude',
        sessionId: '11111111-2222-4333-8444-555555555555',
        env,
      }),
      false,
    )
    // Codex rollout 目录按日期分层，扫描代价与收益不成比例，这一档先不判（不阻塞发送）。
    assert.equal(
      await checkNativeSessionExists({
        provider: 'codex',
        sessionId: '9ef0e398-2c8f-4a3e-8ee5-e4556c544e6c',
        env,
      }),
      undefined,
    )
  } finally {
    await rm(home, { recursive: true, force: true })
  }
})

test('claude: CLAUDE_CONFIG_DIR overrides the default home transcript root', async () => {
  const home = await makeHome('chill-vibe-native-session-home-')
  const configDir = await makeHome('chill-vibe-native-session-cfg-')
  try {
    // 用户设了 CLAUDE_CONFIG_DIR 后，claude 会把整个配置目录（含 projects/）搬过去；
    // 默认家目录的 projects/ 仍在但已经没有新会话，不能再用它判断存活。
    const defaultProjects = path.join(home, '.claude', 'projects', 'D--Git-default')
    await mkdir(defaultProjects, { recursive: true })
    const staleId = 'deadbeef-1111-4222-8333-444444444444'
    await writeFile(path.join(defaultProjects, `${staleId}.jsonl`), '')

    const liveId = 'c0ffee00-1111-4222-8333-444444444444'
    const configuredProjects = path.join(configDir, 'projects', 'D--Git-configured')
    await mkdir(configuredProjects, { recursive: true })
    await writeFile(path.join(configuredProjects, `${liveId}.jsonl`), '')

    const env = { CHILL_VIBE_EXTERNAL_HISTORY_HOME: home, CLAUDE_CONFIG_DIR: configDir }

    assert.equal(
      await checkNativeSessionExists({ provider: 'claude', sessionId: liveId, env }),
      true,
    )
    // 只存在于默认家目录的会话，在设置了 config dir 之后不算数。
    assert.equal(
      await checkNativeSessionExists({ provider: 'claude', sessionId: staleId, env }),
      false,
    )
  } finally {
    await rm(home, { recursive: true, force: true })
    await rm(configDir, { recursive: true, force: true })
  }
})

test('a too-short id is never treated as a session', async () => {  const home = await makeHome('chill-vibe-native-session-short-')
  try {
    const chats = path.join(home, '.gemini', 'tmp', 'jingang', 'chats')
    await mkdir(chats, { recursive: true })
    await writeFile(path.join(chats, 'session-2026-12-10T10-43-903c9739.jsonl'), '{}\n')

    assert.equal(
      await checkNativeSessionExists({
        provider: 'gemini',
        sessionId: '903c9739',
        env: { CHILL_VIBE_EXTERNAL_HISTORY_HOME: home },
      }),
      undefined,
    )
  } finally {
    await rm(home, { recursive: true, force: true })
  }
})

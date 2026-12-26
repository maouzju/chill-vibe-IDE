import { spawn } from 'node:child_process'
import { existsSync, statSync } from 'node:fs'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import path from 'node:path'

import {
  compatibleCliVersions,
  isCliVersionInRange,
  cliCompatProviderSchema,
  type CliCommand,
  type CliCompatEntry,
  type CliCompatStatus,
} from '../shared/cli-compat.js'
import { getAppDataDir } from './app-paths.js'
import { writeServerLog } from './crash-logger.js'
import { decodeConsoleOutput } from './file-encoding.js'
import { resolveProviderCommandLaunch } from './provider-command-launch.js'

// 兼容包 = 用 npm --prefix 把「本 IDE 版本验证过的 CLI 版本」装进数据目录，互不干扰系统全局 CLI。
// 「切换使用」只是往 active.json 记一个版本号，resolveCommand 优先读它；
// 为什么不写进 state.json 的 settings：旧包会用旧 schema 重写 state.json 把新字段剥掉
// （见 memory stale-packaged-build-strips-new-settings），独立文件不受影响。
const providers = cliCompatProviderSchema.options

export const getCliCompatRoot = () => path.join(getAppDataDir(), 'cli-compat')

const getActiveFilePath = (root: string) => path.join(root, 'active.json')

export const getCompatInstallPrefix = (provider: CliCommand, version: string, root = getCliCompatRoot()) =>
  path.join(root, provider, version)

export const getCompatBinPath = (provider: CliCommand, version: string, root = getCliCompatRoot()) =>
  path.join(
    getCompatInstallPrefix(provider, version, root),
    'node_modules',
    '.bin',
    process.platform === 'win32' ? `${provider}.cmd` : provider,
  )

export const readActiveCompatVersions = async (
  root = getCliCompatRoot(),
): Promise<Partial<Record<CliCommand, string>>> => {
  try {
    const parsed = JSON.parse(await readFile(getActiveFilePath(root), 'utf8')) as unknown
    if (!parsed || typeof parsed !== 'object') {
      return {}
    }

    const result: Partial<Record<CliCommand, string>> = {}
    for (const provider of providers) {
      const value = (parsed as Record<string, unknown>)[provider]
      if (typeof value === 'string' && value.trim()) {
        result[provider] = value.trim()
      }
    }
    return result
  } catch {
    return {}
  }
}

// 2026-12-26: unique temporary filenames prevented rename collisions but three
// concurrent installs still overwrote two choices. Serialize the read/modify/write.
let activeMutation = Promise.resolve()
export const writeActiveCompatVersion = (provider: CliCommand, version: string | null, root = getCliCompatRoot()) => {
  const result = activeMutation.then(() => writeActiveVersion(provider, version, root))
  activeMutation = result.catch(() => {})
  return result
}

const writeActiveVersion = async (
  provider: CliCommand,
  version: string | null,
  root = getCliCompatRoot(),
) => {
  const current = await readActiveCompatVersions(root)
  if (version) {
    current[provider] = version
  } else {
    delete current[provider]
  }

  await mkdir(root, { recursive: true })
  const target = getActiveFilePath(root)
  // 多张卡同时启动会并发修正 active.json，共用同名临时文件会让后到的 rename 抛 ENOENT。
  const temp = `${target}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`
  await writeFile(temp, JSON.stringify(current, null, 2), 'utf8')
  await rename(temp, target)
}

// 症状（2026-09-26 用户实测）：另一台电脑点过「兼容版 CLI」后，Claude 与 Codex 同时只剩
//   `spawn UNKNOWN`，重装系统 CLI 无效；把 active.json 挪走立刻恢复。
// 根因：激活后 resolveCommand 只看兼容包文件在不在，不看能不能启动 —— 装完后被杀软隔离/
//   损坏的包照样被优先选中，系统 CLI 再健康也轮不到。
// 做法：首次选中前真跑一次 `--version`，失败就回落系统 CLI 并记日志；结果按「路径+mtime」缓存，
//   不让每条消息多付一次进程启动。被否决：只在 spawn 报错后重试 —— 启动点有 6 处，收口在这里最省。
// 症状（2026-11-11 实测）：兼容包从 2.1.284 升到 2.1.322 后，旧 active.json 仍指向旧版，新版已安装却继续启动旧 CLI。
// 根因：active.json 是跨版本持久指针，升级兼容区间后不会自动失效。
// 做法：激活版本越界时优先切到当前已安装且可启动的 pinned 版本；没有就回落系统 CLI。
export type CompatLaunchProbe = (bin: string) => Promise<boolean>
const compatLaunchProbeCache = new Map<string, boolean>()
const defaultCompatLaunchProbe: CompatLaunchProbe = async (bin) => (await readCliVersion(bin)) !== null

export const resolveCompatCommand = async (
  provider: CliCommand,
  root = getCliCompatRoot(),
  probe: CompatLaunchProbe = defaultCompatLaunchProbe,
) => {
  const activeVersion = (await readActiveCompatVersions(root))[provider]
  if (!activeVersion) {
    return null
  }

  const { version: pinnedVersion, minVersion } = compatibleCliVersions[provider]
  const version = isCliVersionInRange(activeVersion, minVersion, pinnedVersion) ? activeVersion : pinnedVersion
  const bin = getCompatBinPath(provider, version, root)
  if (!existsSync(bin)) {
    return null
  }

  const cacheKey = `${bin}|${statSync(bin).mtimeMs}`
  const seen = compatLaunchProbeCache.has(cacheKey)
  const launchable = await isCompatLaunchable(bin, probe)
  if (!seen && !launchable) {
    void writeServerLog('WARN', '[cli-compat] compat CLI failed to launch; falling back to system CLI.', {
      provider,
      version,
      bin,
    })
  }
  if (!launchable) {
    return null
  }

  if (version !== activeVersion) {
    // 修正指针只是顺手优化，写失败不能让本轮启动报错。
    await writeActiveCompatVersion(provider, version, root).catch(() => undefined)
  }

  return bin
}

const cliVersionCache = new Map<string, string | null>()

export const readCachedCliVersion = async (
  command: string,
  readVersion: (command: string) => Promise<string | null> = readCliVersion,
): Promise<string | null> => {
  try {
    const info = statSync(command)
    const cacheKey = `${command}|${info.mtimeMs}|${info.size}`
    const cached = cliVersionCache.get(cacheKey)
    if (cached) {
      return cached
    }
    const version = await readVersion(command)
    // 探测失败（超时/崩溃）不缓存：缓存 null 会让这个 CLI 在整个进程生命周期里都当「版本未知」。
    if (version) {
      cliVersionCache.set(cacheKey, version)
    }
    return version
  } catch {
    return readVersion(command)
  }
}

export const readCliVersion = async (command: string) => {
  const launch = await resolveProviderCommandLaunch({ command, args: ['--version'] })

  return new Promise<string | null>((resolve) => {
    // Windows 上 EINVAL/UNKNOWN 这类启动失败是 spawn 同步抛出的，不走 'error' 事件。
    let child: ReturnType<typeof spawn>
    try {
      child = spawn(launch.command, launch.args, {
        stdio: ['ignore', 'pipe', 'ignore'],
        windowsHide: true,
      })
    } catch {
      resolve(null)
      return
    }
    const chunks: Buffer[] = []
    const timer = setTimeout(() => {
      child.kill()
      resolve(null)
    }, 15_000)
    child.stdout?.on('data', (chunk: Buffer) => chunks.push(chunk))
    child.on('error', () => {
      clearTimeout(timer)
      resolve(null)
    })
    child.on('close', () => {
      clearTimeout(timer)
      const match = decodeConsoleOutput(chunks).match(/\d+\.\d+\.\d+[\w.-]*/)
      resolve(match?.[0] ?? null)
    })
  })
}

type Task = NonNullable<CliCompatEntry['task']>

// 症状（2026-09-29 用户截图）：「切换到兼容版」点了没反应，也没有报错。
// 根因：installed 只看文件在不在；包装在但起不来（隔离/损坏）时激活照写 active.json，
//   resolveCompatCommand 探测失败回落系统 CLI，状态原样返回，按钮原地不动。
// 做法：installed 同样要求能启动 —— 坏包显示成「下载兼容版」，点一下就重装修好；setActive 也显式报错。
const isCompatLaunchable = async (bin: string, probe: CompatLaunchProbe) => {
  if (!existsSync(bin)) {
    return false
  }
  const cacheKey = `${bin}|${statSync(bin).mtimeMs}`
  const cached = compatLaunchProbeCache.get(cacheKey)
  if (cached !== undefined) {
    return cached
  }
  const launchable = await probe(bin)
  compatLaunchProbeCache.set(cacheKey, launchable)
  return launchable
}

export class CliCompatManager {
  private readonly tasks = new Map<CliCommand, Task>()
  private readonly resolveSystemCommand: (provider: CliCommand) => Promise<string | null | undefined>
  private readonly readSystemVersion: (command: string) => Promise<string | null>
  private readonly root: string | undefined
  private readonly probe: CompatLaunchProbe

  constructor(
    resolveSystemCommand: (provider: CliCommand) => Promise<string | null | undefined>,
    readSystemVersion: (command: string) => Promise<string | null> = readCliVersion,
    options: { root?: string; probe?: CompatLaunchProbe } = {},
  ) {
    this.resolveSystemCommand = resolveSystemCommand
    this.readSystemVersion = readSystemVersion
    this.root = options.root
    this.probe = options.probe ?? defaultCompatLaunchProbe
  }

  private getRoot() {
    return this.root ?? getCliCompatRoot()
  }

  async getStatus(): Promise<CliCompatStatus> {
    const root = this.getRoot()
    const entries = await Promise.all(
      providers.map(async (provider): Promise<CliCompatEntry> => {
        const { version: compatibleVersion, minVersion: minCompatibleVersion } = compatibleCliVersions[provider]
        // Snapshot the task *before* probing. Returning succeeded alongside a
        // stale inactive pointer stops the UI poll one tick too early.
        const task = this.tasks.get(provider) ?? null
        const systemCommand = await this.resolveSystemCommand(provider).catch(() => null)
        const systemVersion = systemCommand ? await this.readSystemVersion(systemCommand) : null
        const installed = await isCompatLaunchable(getCompatBinPath(provider, compatibleVersion, root), this.probe)
        const resolvedCompat = await resolveCompatCommand(provider, root, this.probe)
        const activeVersion = resolvedCompat ? (await readActiveCompatVersions(root))[provider] ?? null : null

        return {
          provider,
          compatibleVersion,
          minCompatibleVersion,
          installed,
          active: activeVersion === compatibleVersion,
          activeVersion,
          systemVersion,
          task,
        }
      }),
    )

    return { entries }
  }

  async setActive(provider: CliCommand, active: boolean) {
    const version = compatibleCliVersions[provider].version
    const root = this.getRoot()
    const bin = getCompatBinPath(provider, version, root)
    if (active && !existsSync(bin)) {
      throw new Error(`Compatible ${provider} CLI ${version} is not installed.`)
    }
    if (active && !(await isCompatLaunchable(bin, this.probe))) {
      throw new Error(`Compatible ${provider} CLI ${version} cannot launch; please re-download it.`)
    }

    await writeActiveCompatVersion(provider, active ? version : null, root)
    return this.getStatus()
  }

  // 下载完成后自动切换到兼容版，这就是「一个按钮」的全部语义。
  async install(provider: CliCommand) {
    if (this.tasks.get(provider)?.status !== 'running') {
      const { version, npmPackage } = compatibleCliVersions[provider]
      this.tasks.set(provider, { status: 'running', message: `${npmPackage}@${version}` })
      void this.runInstall(provider, version, npmPackage)
    }

    return this.getStatus()
  }

  private async runInstall(provider: CliCommand, version: string, npmPackage: string) {
    const root = this.getRoot()
    const prefix = getCompatInstallPrefix(provider, version, root)
    const tail: string[] = []

    try {
      await mkdir(prefix, { recursive: true })
      const exitCode = await new Promise<number | null>((resolve) => {
        // npm 在 Windows 上是 npm.cmd，只能走 shell；参数全是本文件里的常量，没有注入面。
        const child = spawn(
          `npm install --prefix "${prefix}" --no-save --no-audit --no-fund ${npmPackage}@${version}`,
          { shell: true, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] },
        )
        const collect = (chunk: Buffer) => {
          tail.push(...decodeConsoleOutput([chunk]).split(/\r?\n/).filter(Boolean))
          tail.splice(0, Math.max(0, tail.length - 20))
        }
        child.stdout.on('data', collect)
        child.stderr.on('data', collect)
        child.on('error', () => resolve(null))
        child.on('close', resolve)
      })

      const bin = getCompatBinPath(provider, version, root)
      const installedVersion = existsSync(bin) ? await readCliVersion(bin) : null
      if (exitCode !== 0 || installedVersion !== version) {
        throw new Error(
          `npm exit ${exitCode}, installed version ${installedVersion ?? 'none'}\n${tail.slice(-8).join('\n')}`,
        )
      }

      compatLaunchProbeCache.set(`${bin}|${statSync(bin).mtimeMs}`, true)
      await writeActiveCompatVersion(provider, version, root)
      this.tasks.set(provider, { status: 'succeeded', message: version })
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      void writeServerLog('WARN', '[cli-compat] install failed.', { provider, version, message })
      this.tasks.set(provider, { status: 'failed', message })
    }
  }
}

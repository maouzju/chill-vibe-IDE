import { spawn } from 'node:child_process'
import { access } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import type { AppLanguage, ChatRequest, Provider } from '../shared/schema.js'
import type { WorkspaceAdminClaudeMcpConfig } from './automation-board-runtime.js'

// 症状：用户让模型"直接 Computer Use 帮我操作"，模型回答"我没有电脑操控工具"——浏览器开关
//   （computer-use-runtime）只管网页，桌面上的其它应用两条 CLI 在 IDE 路径里都碰不到。
// 方案（2026-10-31，docs/specs/desktop-control-toggle）：两条 CLI 注入同一个 Windows-MCP
//   （PyPI windows-mcp，基于 UI Automation，能给出控件编号而不只是截图坐标）。
// 为什么关掉 PowerShell / FileSystem / Process / Registry：CLI 自带的 shell 与文件工具受危险命令
//   防护钩子约束，MCP 里再开一个 PowerShell 就是绕过防护的后门，而且对"操控桌面"没有增量。
export const desktopControlMcpServerName = 'chill_vibe_desktop'
export const desktopControlExcludedTools = ['PowerShell', 'FileSystem', 'Process', 'Registry']

// uvx / `uv tool run` 首次要下载 Python 依赖，Codex 默认 10 秒的 MCP 启动超时会把它当失败。
const codexStartupTimeoutSec = 120

export type DesktopMcpLaunch = {
  command: string
  args: string[]
  env: Record<string, string>
}

export type DesktopControlRuntime = {
  codexRuntimeArgs: string[]
  claudeMcpConfig: WorkspaceAdminClaudeMcpConfig
  instruction: string
}

type ResolveOptions = {
  lookup?: (executable: string) => Promise<string[]>
  exists?: (filePath: string) => Promise<boolean>
  homeDir?: string
  platform?: NodeJS.Platform
}

const formatTomlString = (value: string) => `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`

const formatTomlStringArray = (values: string[]) =>
  `[${values.map((value) => formatTomlString(value)).join(', ')}]`

const serveArgs = ['serve', '--transport', 'stdio', '--exclude-tools', desktopControlExcludedTools.join(',')]

const serveEnv = (): Record<string, string> => ({ ANONYMIZED_TELEMETRY: 'false' })

const defaultLookup = async (executable: string): Promise<string[]> =>
  new Promise((resolve) => {
    const tool = process.platform === 'win32' ? 'where.exe' : 'which'
    let child: ReturnType<typeof spawn>
    try {
      child = spawn(tool, [executable], { stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true })
    } catch {
      resolve([])
      return
    }
    const chunks: Buffer[] = []
    child.stdout?.on('data', (chunk: Buffer) => chunks.push(chunk))
    child.on('close', () => {
      resolve(
        Buffer.concat(chunks)
          .toString('utf8')
          .split(/\r?\n/)
          .map((line) => line.trim())
          .filter(Boolean),
      )
    })
    child.on('error', () => resolve([]))
  })

const defaultExists = async (filePath: string) => {
  try {
    await access(filePath)
    return true
  } catch {
    return false
  }
}

/**
 * 定位顺序：已安装的 windows-mcp（`uv tool install windows-mcp`，冷启动最快，trampoline 里是绝对路径，
 * 不受 Codex 隔离 USERPROFILE 影响）→ uvx → `uv tool run`。每一项先查 PATH，再查 uv 的默认安装位置
 * `~/.local/bin`（Electron 从开始菜单启动时 PATH 里常常没有它）。
 */
export const resolveDesktopMcpLaunch = async (
  options: ResolveOptions = {},
): Promise<DesktopMcpLaunch | null> => {
  const lookup = options.lookup ?? defaultLookup
  const exists = options.exists ?? defaultExists
  const homeDir = options.homeDir ?? os.homedir()

  const find = async (name: string) => {
    const onPath = await lookup(name)
    const exe = onPath.find((entry) => entry.toLowerCase().endsWith('.exe')) ?? onPath[0]
    if (exe) {
      return exe
    }
    const local = path.win32.join(homeDir, '.local', 'bin', `${name}.exe`)
    return (await exists(local)) ? local : null
  }

  const candidates: Array<[string, string[]]> = [
    ['windows-mcp', serveArgs],
    ['uvx', ['windows-mcp', ...serveArgs]],
    ['uv', ['tool', 'run', 'windows-mcp', ...serveArgs]],
  ]
  for (const [name, args] of candidates) {
    const command = await find(name)
    if (command) {
      return { command, args: [...args], env: serveEnv() }
    }
  }
  return null
}

export const getDesktopControlInstruction = (language: AppLanguage, engine: Provider | 'pi') => {
  const deferred = engine === 'codex' || engine === 'pi'
  const source = (deferred ? 'tool_search ' : '') + desktopControlMcpServerName
  const text = language === 'zh-CN'
    ? 'Windows 桌面：先 Screenshot 或 Snapshot，优先按控件操作。鼠标键盘是真实的，用户移动鼠标可接管。登录、支付、删除、发送等敏感或不可逆操作先向用户确认。命令、文件用原生工具。'
    : 'Windows desktop: inspect via Screenshot or Snapshot first; prefer controls. Real mouse and keyboard; user movement takes over. Confirm sign-in, payment, deletion, sending or other sensitive/irreversible actions first. Use native tools for commands/files.'
  return source + ': ' + text
}

/**
 * 只对 `request.desktopControlEnabled === true` 的 Windows 回合生效；Windows-MCP 找不到时 fail-open：
 * 留一条 warn、不注入，正常聊天不受影响。
 */
export const createDesktopControlRuntime = async (
  request: ChatRequest,
  deps: ResolveOptions = {},
): Promise<DesktopControlRuntime | null> => {
  if (request.desktopControlEnabled !== true || request.readOnly === true || request.planMode === true) {
    return null
  }

  const platform = deps.platform ?? process.platform
  if (platform !== 'win32') {
    console.warn('[desktop-control] Desktop control is Windows-only; the turn runs without desktop tools.')
    return null
  }

  const launch = await resolveDesktopMcpLaunch(deps)
  if (!launch) {
    console.warn(
      '[desktop-control] Windows-MCP unavailable: neither windows-mcp (uv tool install windows-mcp), uvx nor uv was found; the turn runs without desktop tools.',
    )
    return null
  }

  const codexRuntimeArgs = [
    '-c',
    `mcp_servers.${desktopControlMcpServerName}.command=${formatTomlString(launch.command)}`,
    '-c',
    `mcp_servers.${desktopControlMcpServerName}.args=${formatTomlStringArray(launch.args)}`,
    '-c',
    `mcp_servers.${desktopControlMcpServerName}.startup_timeout_sec=${codexStartupTimeoutSec}`,
  ]
  for (const [key, value] of Object.entries(launch.env)) {
    codexRuntimeArgs.push('-c', `mcp_servers.${desktopControlMcpServerName}.env.${key}=${formatTomlString(value)}`)
  }

  return {
    codexRuntimeArgs,
    claudeMcpConfig: {
      mcpServers: {
        [desktopControlMcpServerName]: { command: launch.command, args: [...launch.args], env: { ...launch.env } },
      },
    },
    instruction: getDesktopControlInstruction(request.language, request.agentEngine ? 'pi' : request.provider),
  }
}

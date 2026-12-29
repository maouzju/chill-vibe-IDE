import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import type { BigIntStats } from 'node:fs'
import { lstat, mkdir, readdir, readFile, realpath, rename, rm, stat, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { decodeWithEncoding, detectAndDecode, encodeForWrite, sniffBomEncoding } from './file-encoding.js'

import type {
  FileCreateRequest,
  FileDeleteRequest,
  FileEntry,
  FileListRequest,
  FileMoveRequest,
  FileReadRequest,
  FileRenameRequest,
  FileWriteRequest,
  FileReadResponse,
  FileSearchEntry,
  FileSearchRequest,
  FileWriteResponse,
} from '../shared/schema.js'

const extensionLanguageMap: Record<string, string> = {
  '.ts': 'typescript',
  '.tsx': 'typescriptreact',
  '.js': 'javascript',
  '.jsx': 'javascriptreact',
  '.json': 'json',
  '.md': 'markdown',
  '.css': 'css',
  '.scss': 'scss',
  '.html': 'html',
  '.xml': 'xml',
  '.yaml': 'yaml',
  '.yml': 'yaml',
  '.toml': 'toml',
  '.py': 'python',
  '.rs': 'rust',
  '.go': 'go',
  '.java': 'java',
  '.c': 'c',
  '.cpp': 'cpp',
  '.h': 'c',
  '.hpp': 'cpp',
  '.sh': 'shellscript',
  '.bash': 'shellscript',
  '.ps1': 'powershell',
  '.sql': 'sql',
  '.graphql': 'graphql',
  '.vue': 'vue',
  '.svelte': 'svelte',
  '.txt': 'plaintext',
  '.env': 'dotenv',
  '.gitignore': 'ignore',
  '.dockerignore': 'ignore',
  '.dockerfile': 'dockerfile',
}

const getLanguageFromPath = (filePath: string): string => {
  const basename = path.basename(filePath).toLowerCase()
  if (basename === 'dockerfile') return 'dockerfile'
  if (basename === 'makefile') return 'makefile'
  return extensionLanguageMap[path.extname(filePath).toLowerCase()] ?? 'plaintext'
}

const ignoredFileTreeEntryNames = new Set(['.git', 'node_modules'])
const imageMimeTypesByExtension = new Map([
  ['.png', 'image/png'],
  ['.jpg', 'image/jpeg'],
  ['.jpeg', 'image/jpeg'],
  ['.webp', 'image/webp'],
  ['.gif', 'image/gif'],
  ['.svg', 'image/svg+xml'],
])

const isIgnoredTreeEntry = (name: string) => ignoredFileTreeEntryNames.has(name.toLowerCase())

const compareTreeEntries = (
  a: { name: string; isDirectory: boolean },
  b: { name: string; isDirectory: boolean },
) => {
  if (a.isDirectory !== b.isDirectory) {
    return a.isDirectory ? -1 : 1
  }

  return a.name.localeCompare(b.name)
}

const normalizeSearchValue = (value: string) => value.replace(/\\/g, '/').trim().toLowerCase()

const windowsReservedNameCharacters = /[<>:"|?*]/
// Per learn.microsoft.com "Naming Files": COM0/LPT0 are not reserved, the ISO-8859-1 superscripts are.
const windowsReservedDeviceNames = new Set([
  'CON',
  'PRN',
  'AUX',
  'NUL',
  ...['1', '2', '3', '4', '5', '6', '7', '8', '9', '¹', '²', '³'].flatMap((digit) => [
    `COM${digit}`,
    `LPT${digit}`,
  ]),
])

const hasControlCharacter = (value: string) => {
  for (let index = 0; index < value.length; index += 1) {
    if (value.charCodeAt(index) < 0x20) {
      return true
    }
  }
  return false
}

// 症状 (2026-10-14): 文件树新建/重命名在 Windows 上输入 `CON`、`notes.` 会真的建出资源管理器打不开也删不掉的
//   条目；`x.md:evil` 静默写进 x.md 的 NTFS 备用数据流 (树里什么都不出现)；`a:b.md` 报误导性的
//   "Path traversal is not allowed."。
// 根因: 2026-10-14 实测 Node 在 Windows 上以 `\\?\` 命名空间路径调用文件 API，跳过了 Win32 的尾点/尾空格裁剪
//   与保留设备名解析，文件系统不会替我们拒绝这些名字，只能在这里拦。
// 为什么只在 win32 拦: 这些名字在 Linux/macOS 上合法；platform 可注入只是为了让 Linux CI 也覆盖这张规则表。
export const normalizeEntryName = (value: string, platform: NodeJS.Platform = process.platform) => {
  const trimmed = value.trim()

  if (!trimmed) {
    throw new Error('Entry name is required.')
  }

  if (trimmed === '.' || trimmed === '..' || trimmed.includes('/') || trimmed.includes('\\')) {
    throw new Error('Entry names must not contain path separators.')
  }

  if (platform !== 'win32') {
    return trimmed
  }

  if (hasControlCharacter(trimmed)) {
    throw new Error('Entry names must not contain control characters.')
  }

  if (windowsReservedNameCharacters.test(trimmed)) {
    throw new Error('Entry names must not contain any of these characters on Windows: < > : " | ? *')
  }

  if (trimmed.endsWith('.') || trimmed.endsWith(' ')) {
    throw new Error('Entry names must not end with a dot or a space on Windows.')
  }

  // NUL.txt and NUL.tar.gz are both the NUL device, so only the part before the first dot matters.
  const deviceStem = trimmed.split('.')[0].trimEnd()
  if (windowsReservedDeviceNames.has(deviceStem.toUpperCase())) {
    throw new Error(`"${deviceStem}" is a reserved device name on Windows.`)
  }

  return trimmed
}

const joinRelativePath = (parentRelativePath: string, name: string) =>
  parentRelativePath ? `${parentRelativePath}/${name}` : name

const normalizeRelativePath = (value: string) =>
  value.replace(/\\/g, '/').replace(/^\.\/+/, '').replace(/^\/+|\/+$/g, '')

const scoreSearchEntry = (entry: FileSearchEntry, normalizedQuery: string) => {
  const normalizedName = normalizeSearchValue(entry.name)
  const normalizedPath = normalizeSearchValue(entry.path)

  if (normalizedName === normalizedQuery) {
    return 0
  }

  if (normalizedName.startsWith(normalizedQuery)) {
    return 1
  }

  if (normalizedName.includes(normalizedQuery)) {
    return 2
  }

  if (normalizedPath.includes(`/${normalizedQuery}`)) {
    return 3
  }

  return 4
}

// Windows paths are case-insensitive, and renderer-normalized paths can arrive
// with a lowercase drive letter that a case-sensitive prefix check would miss.
const toPathComparisonKey = (value: string) =>
  process.platform === 'win32' ? value.toLowerCase() : value

export type WorkspacePathGuardOptions = {
  /**
   * Only the Electron desktop IPC channel sets this (see electron/backend.ts).
   * HTTP routes must never forward it — see the decision comment below.
   */
  allowOutsideWorkspace?: boolean
}

// 症状 (2026-08-14): agent 改了工作区外的文件后，改动卡里点它开出的编辑器是空的 —— 用户看到的
//   其实是本函数抛出的裸英文 "Path traversal is not allowed."。
// 根因: 渲染侧 resolveOpenableFilePath (src/components/structured-file-paths.ts:162) 故意放行
//   工作区外的绝对路径，注释写明「服务端白名单是最终闸门」；而这里的白名单只有 workspace、
//   ~/.claude、~/.codex 三个根，这个场景的闸门从来没开过。
// 为什么不能直接无条件放开: 主 Express 的 127.0.0.1 只是默认值，HOST 环境变量能改成 0.0.0.0
//   (server/index.ts:115)，那样任意局域网设备就能读整盘。放行因此挂在**通道**上而不是路径上：
//   桌面 IPC (仅本机渲染进程可达) 显式 opt-in，HTTP 路由不传，请求体里也没有对应字段可被构造。
// 为什么只放绝对路径: 绝对路径是用户在 UI 上真的看见并点击的那个文件；相对路径是「在工作区里
//   寻址」的语义，`../../etc/passwd` 与逃逸链接在任何通道下都没有正当用途。
export const ensureWithinWorkspace = (
  workspacePath: string,
  relativePath: string,
  options?: WorkspacePathGuardOptions,
): string => {
  const resolved = path.resolve(workspacePath, relativePath)
  const normalizedWorkspace = path.resolve(workspacePath)
  const resolvedKey = toPathComparisonKey(resolved)

  if (options?.allowOutsideWorkspace && path.isAbsolute(relativePath)) {
    return resolved
  }

  if (
    resolvedKey.startsWith(toPathComparisonKey(normalizedWorkspace + path.sep)) ||
    resolvedKey === toPathComparisonKey(normalizedWorkspace)
  ) {
    return resolved
  }

  // Allow files under the user's agent home directories (e.g. plan files, agent memory)
  for (const agentDirName of ['.claude', '.codex']) {
    const agentDir = path.join(os.homedir(), agentDirName)
    if (resolvedKey.startsWith(toPathComparisonKey(agentDir + path.sep))) {
      return resolved
    }
  }

  throw new Error('Path traversal is not allowed.')
}

const isPathInsideRoot = (candidatePath: string, rootPath: string) => {
  const candidateKey = toPathComparisonKey(path.resolve(candidatePath))
  const rootKey = toPathComparisonKey(path.resolve(rootPath))
  return candidateKey === rootKey || candidateKey.startsWith(`${rootKey}${path.sep}`)
}

// Resolve links in the nearest existing ancestor. This also works for create/write
// targets that do not exist yet while still exposing a junction or symlink in any
// parent directory before the filesystem mutation happens.
const resolveCanonicalPath = async (targetPath: string): Promise<string> => {
  const missingSegments: string[] = []
  let candidate = path.resolve(targetPath)

  for (;;) {
    try {
      const canonicalAncestor = await realpath(candidate)
      return path.resolve(canonicalAncestor, ...missingSegments.reverse())
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code
      if (code !== 'ENOENT') {
        throw error
      }

      const parent = path.dirname(candidate)
      if (parent === candidate) {
        throw error
      }
      missingSegments.push(path.basename(candidate))
      candidate = parent
    }
  }
}

const ensureCanonicalPathWithinWorkspace = async (workspacePath: string, canonicalTarget: string) => {
  const allowedRoots = [
    workspacePath,
    path.join(os.homedir(), '.claude'),
    path.join(os.homedir(), '.codex'),
  ]

  for (const allowedRoot of allowedRoots) {
    const canonicalRoot = await resolveCanonicalPath(allowedRoot)
    if (isPathInsideRoot(canonicalTarget, canonicalRoot)) return
  }

  throw new Error('Path traversal is not allowed.')
}

export const resolveExistingWorkspacePath = async (workspacePath: string, targetPath: string) => {
  const lexicalTarget = ensureWithinWorkspace(workspacePath, targetPath)
  const canonicalTarget = await realpath(lexicalTarget)
  await ensureCanonicalPathWithinWorkspace(workspacePath, canonicalTarget)
  return canonicalTarget
}

const ensureWithinWorkspaceCanonical = async (
  workspacePath: string,
  relativePath: string,
  options?: WorkspacePathGuardOptions,
) => {
  const lexicalTarget = ensureWithinWorkspace(workspacePath, relativePath, options)

  // An opted-in absolute path is already the exact file the user clicked, so there
  // is no workspace boundary left for realpath to defend. Relative paths still go
  // through the link check below, which is what keeps escaping junctions rejected.
  if (options?.allowOutsideWorkspace && path.isAbsolute(relativePath)) {
    return lexicalTarget
  }

  const canonicalTarget = await resolveCanonicalPath(lexicalTarget)
  await ensureCanonicalPathWithinWorkspace(workspacePath, canonicalTarget)
  return lexicalTarget
}

export const listFiles = async (request: FileListRequest): Promise<{ entries: FileEntry[] }> => {
  const targetPath = await ensureWithinWorkspaceCanonical(request.workspacePath, request.relativePath)
  const dirEntries = await readdir(targetPath, { withFileTypes: true })

  const entries: FileEntry[] = dirEntries
    .filter((entry) => !isIgnoredTreeEntry(entry.name))
    .map((entry) => ({
      name: entry.name,
      isDirectory: entry.isDirectory(),
    }))
    .sort(compareTreeEntries)

  return { entries }
}

export const searchWorkspaceFiles = async (
  request: FileSearchRequest,
): Promise<{ entries: FileSearchEntry[] }> => {
  const workspacePath = await ensureWithinWorkspaceCanonical(request.workspacePath, '')
  const query = normalizeSearchValue(request.query)

  if (query.length === 0) {
    return { entries: [] }
  }

  const entries: FileSearchEntry[] = []

  const walkDirectory = async (directoryPath: string, relativeDirectory = ''): Promise<void> => {
    const dirEntries = await readdir(directoryPath, { withFileTypes: true })
    const visibleEntries = dirEntries
      .filter((entry) => !isIgnoredTreeEntry(entry.name))
      .map((entry) => ({
        entry,
        isDirectory: entry.isDirectory(),
      }))
      .sort((a, b) =>
        compareTreeEntries(
          { name: a.entry.name, isDirectory: a.isDirectory },
          { name: b.entry.name, isDirectory: b.isDirectory },
        ),
      )

    for (const { entry, isDirectory } of visibleEntries) {
      const relativePath = relativeDirectory ? `${relativeDirectory}/${entry.name}` : entry.name

      if (isDirectory) {
        await walkDirectory(path.join(directoryPath, entry.name), relativePath)
        continue
      }

      const searchTarget = normalizeSearchValue(`${entry.name} ${relativePath}`)

      if (!searchTarget.includes(query)) {
        continue
      }

      entries.push({
        path: relativePath,
        name: entry.name,
        isDirectory: false,
      })
    }
  }

  await walkDirectory(workspacePath)
  entries.sort((a, b) => {
    const scoreDifference = scoreSearchEntry(a, query) - scoreSearchEntry(b, query)

    if (scoreDifference !== 0) {
      return scoreDifference
    }

    return a.path.localeCompare(b.path)
  })

  return { entries: entries.slice(0, request.limit) }
}

export const createWorkspaceFile = async (request: FileCreateRequest): Promise<void> => {
  const entryName = normalizeEntryName(request.name)
  const parentPath = await ensureWithinWorkspaceCanonical(request.workspacePath, request.parentRelativePath)
  const parentStats = await stat(parentPath)

  if (!parentStats.isDirectory()) {
    throw new Error('Parent path must be a directory.')
  }

  const targetPath = await ensureWithinWorkspaceCanonical(
    request.workspacePath,
    joinRelativePath(request.parentRelativePath, entryName),
  )
  await writeFile(targetPath, '', { encoding: 'utf8', flag: 'wx' })
}

export const createWorkspaceDirectory = async (request: FileCreateRequest): Promise<void> => {
  const entryName = normalizeEntryName(request.name)
  const parentPath = await ensureWithinWorkspaceCanonical(request.workspacePath, request.parentRelativePath)
  const parentStats = await stat(parentPath)

  if (!parentStats.isDirectory()) {
    throw new Error('Parent path must be a directory.')
  }

  const targetPath = await ensureWithinWorkspaceCanonical(
    request.workspacePath,
    joinRelativePath(request.parentRelativePath, entryName),
  )
  await mkdir(targetPath)
}

export const renameWorkspaceEntry = async (request: FileRenameRequest): Promise<void> => {
  const nextName = normalizeEntryName(request.nextName)
  const sourcePath = await ensureWithinWorkspaceCanonical(request.workspacePath, request.relativePath)
  await statExistingEntry(sourcePath)

  const relativeParentPath = path.dirname(request.relativePath)
  const targetRelativePath =
    relativeParentPath === '.'
      ? nextName
      : joinRelativePath(relativeParentPath.replace(/\\/g, '/'), nextName)
  const targetPath = await ensureWithinWorkspaceCanonical(request.workspacePath, targetRelativePath)
  // lstat, not stat: a dangling link is still an existing entry. stat reported it as missing, so
  // rename then failed with a raw EPERM on Windows and silently replaced the link on POSIX.
  const targetStats = await lstatIfExists(targetPath)

  if (targetStats && !(await isCaseOnlyRenameOfSameEntry(sourcePath, targetPath, targetStats))) {
    throw new Error('Target already exists.')
  }

  await rename(sourcePath, targetPath)
}

const lstatIfExists = async (targetPath: string): Promise<BigIntStats | null> => {
  try {
    return await lstat(targetPath, { bigint: true })
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return null
    }
    throw error
  }
}

// 症状 (2026-10-14): 文件树里的条目已被外部删掉/挪走后再改名、移动或删除，弹出带本机绝对路径的
//   "ENOENT: no such file or directory, stat '<workspace>'"。
// 根因: 2026-10-14 读码确认 `const s = await stat(p); if (!s) throw 'Path not found.'` 是死代码——stat 对缺失
//   路径是 reject 而不是返回空值，守卫从没生效过。
// 为什么只转 ENOENT: EACCES/EPERM 等是真实的权限/占用问题，必须原样上抛给前端去区分提示。
const statExistingEntry = async (entryPath: string) => {
  try {
    return await stat(entryPath)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      throw new Error('Path not found.')
    }
    throw error
  }
}

const foldEntryName = (name: string) => name.normalize('NFC').toLowerCase()

// 症状 (2026-10-14): Windows/macOS 上把 readme.md 重命名为 README.md 被拒，弹 "Target already exists."。
// 根因: 大小写不敏感卷上 lstat('README.md') 命中的就是源条目自己。2026-10-14 实测 NTFS 上 fs.rename 能直接
//   完成纯大小写改名 (文件与目录，readdir 立即显示新大小写)，所以不需要临时名中转。
// 为什么不能只比「同 dev+ino」或「小写后相同」: 硬链接 / 大小写敏感卷上的 readme.md -> README.md 软链同样满足，
//   放行会让 rename 覆盖掉另一个真实目录项，所以还要求父目录里不存在两个独立条目。直接去掉存在性检查更不行，
//   Windows 的 rename 会静默覆盖目标。
const isCaseOnlyRenameOfSameEntry = async (
  sourcePath: string,
  targetPath: string,
  targetStats: BigIntStats,
) => {
  const sourceName = path.basename(sourcePath)
  const targetName = path.basename(targetPath)

  if (sourceName === targetName || foldEntryName(sourceName) !== foldEntryName(targetName)) {
    return false
  }

  // bigint: NTFS file IDs exceed 2^53, so number inodes can collide after rounding.
  const sourceStats = await lstat(sourcePath, { bigint: true })
  if (sourceStats.dev !== targetStats.dev || sourceStats.ino !== targetStats.ino) {
    return false
  }

  const siblingNames = await readdir(path.dirname(sourcePath))
  return !(siblingNames.includes(sourceName) && siblingNames.includes(targetName))
}

export const moveWorkspaceEntry = async (request: FileMoveRequest): Promise<void> => {
  const sourceRelativePath = normalizeRelativePath(request.relativePath)
  const destinationParentRelativePath = normalizeRelativePath(request.destinationParentRelativePath)
  const sourcePath = await ensureWithinWorkspaceCanonical(request.workspacePath, sourceRelativePath)
  const sourceStats = await statExistingEntry(sourcePath)

  const sourceParentRelativePath = path.posix.dirname(sourceRelativePath) === '.'
    ? ''
    : path.posix.dirname(sourceRelativePath)

  if (destinationParentRelativePath === sourceParentRelativePath) {
    return
  }

  if (
    sourceStats.isDirectory() &&
    (
      destinationParentRelativePath === sourceRelativePath ||
      destinationParentRelativePath.startsWith(`${sourceRelativePath}/`)
    )
  ) {
    throw new Error('Cannot move a directory into its own descendant.')
  }

  const destinationParentPath = await ensureWithinWorkspaceCanonical(request.workspacePath, destinationParentRelativePath)
  const destinationParentStats = await stat(destinationParentPath)

  if (!destinationParentStats.isDirectory()) {
    throw new Error('Destination parent path must be a directory.')
  }

  const entryName = path.posix.basename(sourceRelativePath)
  const targetRelativePath = joinRelativePath(destinationParentRelativePath, entryName)
  const targetPath = await ensureWithinWorkspaceCanonical(request.workspacePath, targetRelativePath)
  const targetStats = await stat(targetPath).catch(() => null)

  if (targetStats) {
    throw new Error('Target already exists.')
  }

  await rename(sourcePath, targetPath)
}

export const deleteWorkspaceEntry = async (request: FileDeleteRequest): Promise<void> => {
  const targetPath = await ensureWithinWorkspaceCanonical(request.workspacePath, request.relativePath)
  await statExistingEntry(targetPath)
  await rm(targetPath, { recursive: true, force: false })
}

export type ClipboardCopyInvocation = { command: string; args: string[] }

type ClipboardCopyRunner = (command: string, args: string[]) => Promise<{ exitCode: number; stderr: string }>

type ClipboardCopyOptions = WorkspacePathGuardOptions & {
  platform?: NodeJS.Platform
  run?: ClipboardCopyRunner
}

const runClipboardCommand: ClipboardCopyRunner = (command, args) =>
  new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true })
    let stderr = ''
    child.stderr?.on('data', (chunk) => {
      stderr += String(chunk)
    })
    child.on('error', reject)
    child.on('close', (code) => resolve({ exitCode: code ?? 1, stderr }))
  })

// pwsh 7 dropped Set-Clipboard -LiteralPath, so target Windows PowerShell 5.1 explicitly.
const resolveWindowsPowerShellPath = (): string => {
  const systemRoot = process.env.SystemRoot ?? process.env.windir
  return systemRoot
    ? path.join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
    : 'powershell.exe'
}

const buildClipboardCopyInvocation = (platform: NodeJS.Platform, filePath: string): ClipboardCopyInvocation => {
  if (platform === 'win32') {
    // 症状：文件名 `a’;Start-Process calc;’.txt` 右键「复制文件」会执行 calc（2026-11-20 审查）。
    // 根因：PowerShell 把 U+2018~U+201B 弯引号也当单引号定界符，只加倍 ASCII ' 挡不住。
    // 每个单引号类字符都原样重复一遍；不要退回只转义 ASCII 单引号。
    const escapedPath = filePath.replace(/['‘’‚‛]/g, '$&$&')
    return {
      command: resolveWindowsPowerShellPath(),
      args: ['-NoProfile', '-NonInteractive', '-Command', `Set-Clipboard -LiteralPath '${escapedPath}'`],
    }
  }

  if (platform === 'darwin') {
    const escapedPath = filePath.replace(/\\/g, '\\\\').replace(/"/g, '\\"')
    return {
      command: 'osascript',
      args: ['-e', `set the clipboard to (POSIX file "${escapedPath}")`],
    }
  }

  throw new Error(`Copying files to the clipboard is not supported on ${platform}.`)
}

/** Places the file itself (not its text) on the OS clipboard, like Ctrl+C in Explorer/Finder. */
export const copyWorkspaceFileToClipboard = async (
  request: FileReadRequest,
  options: ClipboardCopyOptions = {},
): Promise<void> => {
  const filePath = await ensureWithinWorkspaceCanonical(
    request.workspacePath,
    request.relativePath,
    options,
  )
  const stats = await stat(filePath)

  if (!stats.isFile()) {
    throw new Error('The selected path is not a file.')
  }

  const invocation = buildClipboardCopyInvocation(options.platform ?? process.platform, filePath)
  const run = options.run ?? runClipboardCommand
  const result = await run(invocation.command, invocation.args)

  if (result.exitCode !== 0) {
    const detail = result.stderr.trim()
    throw new Error(detail.length > 0 ? `Unable to copy file to clipboard: ${detail}` : 'Unable to copy file to clipboard.')
  }
}

// Reads above the hard limit never load content; between the thresholds the editor degrades.
const FILE_READ_HARD_LIMIT_BYTES = 10 * 1024 * 1024
const FILE_READ_LARGE_THRESHOLD_BYTES = 1.5 * 1024 * 1024
const BINARY_SNIFF_BYTES = 8192

export const computeFileRevision = (content: string): string =>
  createHash('sha1').update(content, 'utf8').digest('hex')

const looksBinary = (buffer: Buffer): boolean => {
  const sniffLength = Math.min(buffer.length, BINARY_SNIFF_BYTES)
  for (let index = 0; index < sniffLength; index += 1) {
    if (buffer[index] === 0) {
      return true
    }
  }
  return false
}

export class FileRevisionConflictError extends Error {
  readonly conflict = true

  constructor() {
    super('File changed on disk since it was loaded.')
    this.name = 'FileRevisionConflictError'
  }
}

export const readWorkspaceFile = async (
  request: FileReadRequest,
  options?: WorkspacePathGuardOptions,
): Promise<FileReadResponse> => {
  const targetPath = await ensureWithinWorkspaceCanonical(
    request.workspacePath,
    request.relativePath,
    options,
  )
  const language = getLanguageFromPath(request.relativePath)
  const stats = await stat(targetPath)

  if (stats.size > FILE_READ_HARD_LIMIT_BYTES) {
    return { content: '', language, size: stats.size, tooLarge: true }
  }

  const buffer = await readFile(targetPath)

  // A BOM proves text; UTF-16 ASCII would otherwise trip the NUL sniffer.
  if (!sniffBomEncoding(buffer) && looksBinary(buffer)) {
    const mimeType = imageMimeTypesByExtension.get(path.extname(request.relativePath).toLowerCase())
    return {
      content: '',
      language,
      size: stats.size,
      binary: true,
      ...(mimeType ? { dataBase64: buffer.toString('base64'), mimeType } : {}),
    }
  }

  const { content, encoding } = detectAndDecode(buffer)
  const response: FileReadResponse = {
    content,
    language,
    size: stats.size,
    encoding,
    revision: computeFileRevision(content),
  }

  if (stats.size > FILE_READ_LARGE_THRESHOLD_BYTES) {
    response.large = true
  }

  return response
}

// 2026-12-29 并写实测：两个请求能同时通过版本检查，短稿和长稿拼接。
// 按真实路径锁住检查和写入，保留原文件的权限与链接，独立文件仍可并行。
const workspaceWrites = new Map<string, Promise<void>>()

export const writeWorkspaceFile = async (
  request: FileWriteRequest,
  options?: WorkspacePathGuardOptions,
): Promise<FileWriteResponse> => {
  const targetPath = await ensureWithinWorkspaceCanonical(
    request.workspacePath,
    request.relativePath,
    options,
  )

  const info = await stat(targetPath, { bigint: true }).catch(error => {
    if (error.code === 'ENOENT') return null
    throw error
  })
  // 硬链接有不同的真实路径。普通文件沿用路径键，覆盖文件刚创建时的并发请求。
  const key = info && info.nlink > 1n && info.ino !== 0n
    ? 'file:' + info.dev + ':' + info.ino
    : await resolveCanonicalPath(targetPath).then(file => process.platform === 'win32' ? file.toLowerCase() : file)
  const previous = workspaceWrites.get(key)
  const write = (previous ?? Promise.resolve()).then(() => writeCheckedFile(targetPath, request))
  const tail = write.then(() => undefined, () => undefined)
  workspaceWrites.set(key, tail)
  try {
    return await write
  } finally {
    if (workspaceWrites.get(key) === tail) workspaceWrites.delete(key)
  }
}

const writeCheckedFile = async (targetPath: string, request: FileWriteRequest) => {
  let writeEncoding = request.encoding

  if (request.expectedRevision) {
    const currentBuffer = await readFile(targetPath).catch((error: NodeJS.ErrnoException) => {
      // A deleted file cannot lose anyone's edits, so restoring it is not a conflict.
      if (error?.code === 'ENOENT') {
        return null
      }
      throw error
    })

    if (currentBuffer !== null) {
      // Decode with the same encoding the read used, or non-UTF-8 files would
      // always look conflicted against their own revision.
      const currentContent = decodeWithEncoding(currentBuffer, request.encoding)
      if (computeFileRevision(currentContent) !== request.expectedRevision) {
        // encodeForWrite may have upgraded a legacy-encoded file to UTF-8 on the
        // previous save while the editor still holds the old encoding id. If the
        // disk is exactly our last save as UTF-8, it is not a conflict — and the
        // file stays UTF-8 instead of flipping back.
        const detected = detectAndDecode(currentBuffer)
        if (
          detected.encoding !== 'utf8' ||
          computeFileRevision(detected.content) !== request.expectedRevision
        ) {
          throw new FileRevisionConflictError()
        }
        writeEncoding = 'utf8'
      }
    }
  }

  await writeFile(targetPath, encodeForWrite(request.content, writeEncoding))
  return { revision: computeFileRevision(request.content) }
}

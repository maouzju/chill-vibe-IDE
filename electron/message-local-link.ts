import path from 'node:path'
import { fileURLToPath, pathToFileURL, URL } from 'node:url'
import type { shell } from 'electron'
import { realpath, stat } from 'node:fs/promises'
import { resolveExistingWorkspacePath } from '../server/file-system.js'
import { splitLocalHtmlLink } from '../shared/local-html-link.js'

const explicitSchemePattern = /^[a-z][a-z\d+.-]*:/i
const windowsDrivePathPattern = /^[a-z]:[\\/]/i
const slashPrefixedWindowsDrivePathPattern = /^\/[a-z]:[\\/]/i
const fileLineAnchorPattern = /#L\d+(?:C\d+)?$/i

const isFileUrl = (href: string) => /^file:\/\//i.test(href)

const normalizePortablePath = (value: string) =>
  windowsDrivePathPattern.test(value) ? path.win32.normalize(value) : path.normalize(value)

const resolvePortablePath = (basePath: string, relativePath: string) =>
  windowsDrivePathPattern.test(basePath)
    ? path.win32.resolve(basePath, relativePath)
    : path.resolve(basePath, relativePath)

const fileUrlToPortablePath = (href: string) => {
  const url = new URL(href)
  const decodedPathname = decodeURIComponent(url.pathname)

  if (slashPrefixedWindowsDrivePathPattern.test(decodedPathname)) {
    return path.win32.normalize(decodedPathname.slice(1))
  }

  return path.normalize(fileURLToPath(url))
}

const decodeLocalPathHref = (href: string) => {
  if (isFileUrl(href)) {
    return href
  }

  try {
    return decodeURIComponent(href)
  } catch {
    return href
  }
}

const normalizeMessageLocalHref = (href: string) => {
  const withoutFileAnchor = href.replace(fileLineAnchorPattern, '')
  const decodedHref = decodeLocalPathHref(withoutFileAnchor)

  // An encoded leading '#' is part of a relative filename, not a fragment.
  if (decodedHref.startsWith('#') && !href.startsWith('#')) return './' + decodedHref

  if (slashPrefixedWindowsDrivePathPattern.test(decodedHref)) {
    return decodedHref.slice(1)
  }

  return decodedHref
}

export const isLocalMessageLinkHref = (href: string | null | undefined) => {
  const value = href?.trim() ?? ''

  if (!value || value.startsWith('#') || value.startsWith('?')) {
    return false
  }

  if (isFileUrl(value)) {
    return true
  }

  if (windowsDrivePathPattern.test(value)) {
    return true
  }

  return !explicitSchemePattern.test(value)
}

export const resolveMessageLocalLinkTarget = (
  href: string,
  workspacePath?: string,
) => {
  const trimmedHref = normalizeMessageLocalHref(href.trim())

  if (!isLocalMessageLinkHref(trimmedHref)) {
    return null
  }

  if (isFileUrl(trimmedHref)) {
    return fileUrlToPortablePath(trimmedHref)
  }

  if (windowsDrivePathPattern.test(trimmedHref)) {
    return path.win32.normalize(trimmedHref)
  }

  if (path.isAbsolute(trimmedHref)) {
    return normalizePortablePath(trimmedHref)
  }

  const basePath = workspacePath?.trim() ? workspacePath : process.cwd()
  return resolvePortablePath(basePath, trimmedHref)
}

type HtmlLinkOpener =
  | Pick<typeof shell, 'openExternal'>
  | (Pick<typeof shell, 'openPath'> & { openBrowser: (url: string) => Promise<void> })

// 2026-12-27：聊天里的 HTML 产物需要交给系统浏览器，并把 #section 带过去。
// 只从已验证的本地 HTML 路径构造 file URL，避免把聊天原文或脚本交给系统打开。
export const openMessageLocalHtmlLink = async (
  href: string,
  workspacePath: string | undefined,
  shellAdapter: HtmlLinkOpener,
) => {
  const link = splitLocalHtmlLink(href.trim())
  const targetPath = link && resolveMessageLocalLinkTarget(link.fileHref, workspacePath)
  if (
    !link || !targetPath || /^[\\/]{2}/.test(targetPath)
    || (isFileUrl(link.fileHref) && new URL(link.fileHref).host)
  ) {
    throw new Error('Only local HTML pages can be opened in the browser.')
  }
  const explicitFile = isFileUrl(link.fileHref) || windowsDrivePathPattern.test(link.fileHref) || path.isAbsolute(link.fileHref)
  const workspace = workspacePath?.trim() ?? ''
  if (!explicitFile && !workspace) throw new Error('A relative HTML link requires a workspace.')
  const resolvedPath = explicitFile ? await realpath(targetPath) : await resolveExistingWorkspacePath(workspace, targetPath)
  if (/^[\\/]{2}/.test(resolvedPath) || !/\.html?$/i.test(resolvedPath) || !(await stat(resolvedPath)).isFile()) {
    throw new Error('Only local HTML pages can be opened in the browser.')
  }
  const url = pathToFileURL(resolvedPath)
  const fragmentStart = link.suffix.indexOf('#')
  url.search = fragmentStart === -1 ? link.suffix : link.suffix.slice(0, fragmentStart)
  if (fragmentStart !== -1) url.hash = link.suffix.slice(fragmentStart)
  if (!('openBrowser' in shellAdapter)) {
    return shellAdapter.openExternal(url.href)
  }
  // 2027-01-02 实测：Windows openExternal(file:///…/%E4…html) 对存在的中文文件报 0x2。
  // 直接交给默认浏览器。文件关联只接受原生路径，不能用它悄悄丢掉查询参数和锚点。
  try {
    await shellAdapter.openBrowser(url.href)
  } catch (error) {
    if (link.suffix) throw error
    const openError = await shellAdapter.openPath(resolvedPath)
    if (openError) throw new Error(openError)
  }
}

type RevealMessageLocalLinkShellAdapter = Pick<typeof shell, 'openPath' | 'showItemInFolder'>
type RevealMessageLocalLinkStats = Pick<Awaited<ReturnType<typeof stat>>, 'isDirectory'>
type RevealMessageLocalLinkStatPath = (
  targetPath: string,
) => Promise<RevealMessageLocalLinkStats>

type RevealMessageLocalLinkTargetOptions = {
  platform?: NodeJS.Platform
  shellAdapter: RevealMessageLocalLinkShellAdapter
  statPath?: RevealMessageLocalLinkStatPath
}

export const revealMessageLocalLinkTarget = async (
  targetPath: string,
  options: RevealMessageLocalLinkTargetOptions,
) => {
  const statPath = options.statPath ?? stat
  const targetStats = await statPath(targetPath).catch(() => null)

  if (!targetStats) {
    throw new Error(`Path not found: ${targetPath}`)
  }

  const platform = options.platform ?? process.platform

  if (platform === 'win32') {
    options.shellAdapter.showItemInFolder(targetPath)
    return
  }

  if (targetStats.isDirectory()) {
    const openError = await options.shellAdapter.openPath(targetPath)

    if (openError) {
      throw new Error(openError)
    }

    return
  }

  options.shellAdapter.showItemInFolder(targetPath)
}

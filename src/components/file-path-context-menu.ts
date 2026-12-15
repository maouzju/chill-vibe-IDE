import type { AppLanguage } from '../../shared/schema'

// Every openable file surface in a chat transcript already tags itself with this
// attribute so the click handler can find its target: changes-summary rows,
// structured-edits rows, tool detail rows, inline markdown file references.
// The right-click menu reuses the same tag instead of re-plumbing a callback
// through each of those components.
export const FILE_PATH_CONTEXT_MENU_SELECTOR = '[data-open-file-path]'

export type FilePathContextMenuTarget = {
  openPath: string
  line?: number
  // A local markdown link can point at a directory, an extension-less file, or a
  // path this card has no editor for. Those still deserve "show file location",
  // so they get tagged instead of silently dropping out of the menu entirely.
  revealOnly?: true
}

export type FilePathContextMenuActionKey = 'run' | 'open-default' | 'open' | 'reveal' | 'copy-path'

const RUNNABLE_FILE_EXTENSIONS = new Set(['bat', 'cmd', 'com', 'exe', 'lnk', 'msi', 'vbs'])

export const isRunnableFilePath = (filePath: string) => {
  const name = filePath.split(/[\\/]/).pop() ?? ''
  const dotIndex = name.lastIndexOf('.')
  return dotIndex > 0 && RUNNABLE_FILE_EXTENSIONS.has(name.slice(dotIndex + 1).toLowerCase())
}

// 「用默认应用打开」走和「直接运行」同一条 start 通道，所以 mp3/html/pdf 这类文档能直接开；
// 但脚本/安装包类扩展名 start 会真的执行，这类仍要走运行确认框，不能免确认放行。
const EXECUTING_DEFAULT_OPEN_EXTENSIONS = new Set([
  'bat', 'cmd', 'com', 'exe', 'lnk', 'msi', 'vbs', 'vbe', 'js', 'jse', 'wsf', 'wsh',
  'ps1', 'hta', 'reg', 'scr', 'pif', 'msc', 'jar', 'cpl', 'gadget', 'appx', 'msix',
])

export const isExecutingDefaultOpenPath = (filePath: string) => {
  const name = filePath.split(/[\\/]/).pop() ?? ''
  const dotIndex = name.lastIndexOf('.')
  return dotIndex > 0 && EXECUTING_DEFAULT_OPEN_EXTENSIONS.has(name.slice(dotIndex + 1).toLowerCase())
}

export type FilePathContextMenuAction = {
  key: FilePathContextMenuActionKey
  label: string
}

type ClosestCapableNode = {
  closest?: (selector: string) => { getAttribute?: (name: string) => string | null } | null
}

const absolutePathPattern = /^(?:[a-z]:[\\/]|\\\\|\/|file:\/\/)/i

export const resolveFilePathContextMenuTarget = (node: unknown): FilePathContextMenuTarget | null => {
  const host = (node as ClosestCapableNode | null)?.closest?.(FILE_PATH_CONTEXT_MENU_SELECTOR) ?? null

  if (!host) {
    return null
  }

  const openPath = host.getAttribute?.('data-open-file-path')?.trim()

  if (!openPath) {
    return null
  }

  if (host.getAttribute?.('data-open-file-reveal-only') === 'true') {
    return { openPath, revealOnly: true }
  }

  const rawLine = host.getAttribute?.('data-open-file-line')?.trim()
  const line = rawLine ? Number.parseInt(rawLine, 10) : Number.NaN

  return Number.isFinite(line) && line > 0 ? { openPath, line } : { openPath }
}

export const getFilePathContextMenuLabels = (language: AppLanguage) =>
  language === 'en'
    ? {
        run: 'Run',
        openDefault: 'Open with Default App',
        open: 'Open File',
        reveal: 'Show File Location',
        copyPath: 'Copy Path',
      }
    : {
        run: '直接运行',
        openDefault: '用默认应用打开',
        open: '打开文件',
        reveal: '打开文件位置',
        copyPath: '复制路径',
      }

export const buildFilePathContextMenuActions = ({
  language,
  canOpenInEditor,
  revealOnly = false,
  runnable = false,
  defaultOpen = false,
}: {
  language: AppLanguage
  canOpenInEditor: boolean
  revealOnly?: boolean
  runnable?: boolean
  // 文档/媒体这类不该塞进代码编辑器的文件（html/pdf/mp3…）交给系统默认应用。
  // 调用方负责排除会被 start 直接执行的脚本类，这个菜单不做二次确认。
  defaultOpen?: boolean
}): FilePathContextMenuAction[] => {
  const labels = getFilePathContextMenuLabels(language)
  const actions: FilePathContextMenuAction[] = []

  if (runnable && !revealOnly) {
    actions.push({ key: 'run', label: labels.run })
  }

  if (defaultOpen && !revealOnly && !runnable) {
    actions.push({ key: 'open-default', label: labels.openDefault })
  }

  if (canOpenInEditor && !revealOnly) {
    actions.push({ key: 'open', label: labels.open })
  }

  actions.push({ key: 'reveal', label: labels.reveal })
  actions.push({ key: 'copy-path', label: labels.copyPath })

  return actions
}

export type ImageContextMenuTarget = { src: string }

export type ImageContextMenuAction = { key: 'copy-image'; label: string }

export const resolveImageContextMenuTarget = (node: unknown): ImageContextMenuTarget | null => {
  const img = (node as ClosestCapableNode | null)?.closest?.('img[src]') ?? null
  const src = img?.getAttribute?.('data-lightbox-src')?.trim() || img?.getAttribute?.('src')?.trim()

  return src ? { src } : null
}

export const buildImageContextMenuActions = (language: AppLanguage): ImageContextMenuAction[] => [
  { key: 'copy-image', label: language === 'en' ? 'Copy Image' : '复制图片' },
]

const CONTEXT_MENU_VIEWPORT_MARGIN = 8

export const clampFilePathContextMenuPosition = ({
  x,
  y,
  width,
  height,
  viewportWidth,
  viewportHeight,
}: {
  x: number
  y: number
  width: number
  height: number
  viewportWidth: number
  viewportHeight: number
}) => ({
  left: Math.min(
    Math.max(x, CONTEXT_MENU_VIEWPORT_MARGIN),
    Math.max(CONTEXT_MENU_VIEWPORT_MARGIN, viewportWidth - width - CONTEXT_MENU_VIEWPORT_MARGIN),
  ),
  top: Math.min(
    Math.max(y, CONTEXT_MENU_VIEWPORT_MARGIN),
    Math.max(CONTEXT_MENU_VIEWPORT_MARGIN, viewportHeight - height - CONTEXT_MENU_VIEWPORT_MARGIN),
  ),
})

// "Copy path" is only useful if the copied text can be pasted somewhere else, so
// workspace-relative rows get expanded back into an absolute path.
export const resolveFilePathContextMenuCopyValue = (workspacePath: string, openPath: string) => {
  if (absolutePathPattern.test(openPath)) {
    return openPath
  }

  const workspaceRoot = workspacePath.trim().replace(/[\\/]+$/, '')

  if (!workspaceRoot) {
    return openPath
  }

  const separator = workspaceRoot.includes('\\') ? '\\' : '/'

  return `${workspaceRoot}${separator}${openPath.split('/').join(separator)}`
}

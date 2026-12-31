import { flushSync } from 'react-dom'
import { createRoot, type Root } from 'react-dom/client'
import { resolveAppFontFamilyCss } from '../shared/default-state'
import type { AppSettings } from '../shared/schema'
import { monitorMarkdown } from './monitor-markdown'
import styles from './message-content.css?inline'

const sheet = document.createElement('style')
sheet.textContent = styles
document.head.append(sheet)

const roots = new WeakMap<Element, Root>()

export function render(node: Element, ...args: Parameters<typeof monitorMarkdown>) {
  let root = roots.get(node)
  if (!root) {
    root = createRoot(node)
    roots.set(node, root)
  }
  flushSync(() => root.render(monitorMarkdown(...args)))
}

export function dispose(node: Element) {
  roots.get(node)?.unmount()
  roots.delete(node)
}

export function appearance(settings?: Pick<AppSettings, 'theme' | 'fontFamily' | 'fontScale' | 'lineHeightScale'>) {
  if (!settings) return
  const root = document.documentElement
  root.dataset.theme = settings.theme === 'light' || (settings.theme === 'system' && matchMedia('(prefers-color-scheme: light)').matches)
    ? 'light' : 'dark'
  root.style.setProperty('--ui-line-height-scale', String(settings.lineHeightScale))
  root.style.fontSize = 16 * settings.fontScale + 'px'
  root.style.fontFamily = resolveAppFontFamilyCss(settings.fontFamily)
}

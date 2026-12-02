// 远程链接（手机监工 + 局域网派发）的盘上记录：数据目录下 remote-links.json。
// docs/specs/lan-remote-dispatch 2026-12-02 追加：链接一直有效到主机手动作废，重启 / 换包不失效。
// 路径在调用时才解析（pitfall 79：构造期不能读数据目录）。
import { readFile } from 'node:fs/promises'
import path from 'node:path'

import { getAppDataDir } from './app-paths.js'
import type { PersistedRemoteLinks, RemoteMonitorPersistence } from './remote-monitor.js'
import { writeStickyNoteFileAtomically } from './sticky-note-store.js'

export const getRemoteLinksFilePath = () => path.join(getAppDataDir(), 'remote-links.json')

export const createRemoteLinksFileStore = (
  resolvePath: () => string = getRemoteLinksFilePath,
): RemoteMonitorPersistence => ({
  async load() {
    try {
      const parsed = JSON.parse(await readFile(resolvePath(), 'utf8')) as PersistedRemoteLinks
      return parsed && typeof parsed === 'object' && parsed.version === 1 ? parsed : null
    } catch {
      // 没有文件 / 文件坏了：当作没有链接，大不了对方重新要一条。
      return null
    }
  },
  async save(data) {
    await writeStickyNoteFileAtomically(resolvePath(), `${JSON.stringify(data, null, 2)}\n`)
  },
})

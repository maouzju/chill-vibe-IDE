import { randomUUID } from 'node:crypto'
import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { hasGifSignature } from '../shared/local-image-protocol.js'
import type { FileReadRequest } from '../shared/schema.js'
import { pruneImageSnapshots } from './local-image-snapshot.js'

export const prepareImageCopy = async (
  data: Uint8Array,
  mimeType: string,
  directory: string,
  copyFile: (request: FileReadRequest) => Promise<void>,
  platform = process.platform,
) => {
  if (!hasGifSignature(data)) return { data, mimeType }
  if (platform !== 'win32' && platform !== 'darwin') return { data, mimeType: 'image/gif' }

  // 2026-12-15：两帧 GIF 经 canvas 复制后剪贴板只有 image/png。
  // 用协议实际返回的快照，不重读可能已被覆盖的工作区文件。系统粘贴时才读文件，不能立即删。
  await mkdir(directory, { recursive: true })
  void pruneImageSnapshots(directory, 24 * 60 * 60 * 1000)
  const relativePath = `${randomUUID()}.gif`
  await writeFile(path.join(directory, relativePath), data, { flag: 'wx' })
  await copyFile({ workspacePath: directory, relativePath })
  return { copied: true } as const
}

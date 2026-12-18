import type { WebContents } from 'electron'
import type { ChatStreamBatcher } from './chat-stream-batcher.js'

let nextRequestId = 0

// 2026-12-17 隐藏窗口：关闭时渲染线程忙 1.6s，固定等 750ms 后后台先退，磁盘草稿为空。
// 让同一窗口的流批次、收集请求依次投递，反向则是保存 IPC 在前、回执在后。
// 不能只延长休眠：空闲退出白等，重载仍然会抢跑。系统注销不保证还有时间等回执。
export const requestRendererSnapshots = async (
  batcher: Pick<ChatStreamBatcher, 'flushNow'>,
  renderers: WebContents[],
  timeoutMs: number,
) => {
  batcher.flushNow()
  const requestId = ++nextRequestId
  const results = await Promise.all(renderers.map(contents => {
    if (contents.isDestroyed() || contents.isCrashed()) return false
    const notify = () => {
      try {
        contents.send('app:flush-state-before-quit', timeoutMs ? requestId : undefined)
        return true
      } catch {
        return false
      }
    }
    if (!timeoutMs) return notify()
    return new Promise<boolean>(resolve => {
      const ipc = contents.ipc
      const finish = (received: boolean) => {
        clearTimeout(timeout)
        ipc.removeListener('app:state-collected', onCollected)
        contents.removeListener('destroyed', onGone)
        contents.removeListener('render-process-gone', onGone)
        resolve(received)
      }
      const onGone = () => finish(false)
      const onCollected = (_event: unknown, id: number) => {
        if (id === requestId) finish(true)
      }
      const timeout = setTimeout(onGone, timeoutMs)
      ipc.on('app:state-collected', onCollected)
      contents.once('destroyed', onGone)
      contents.once('render-process-gone', onGone)
      if (!notify()) onGone()
    })
  }))
  return results.every(Boolean)
}

import { useCallback, useEffect, useRef, type KeyboardEvent } from 'react'

// 选词期间可保存的是之前的整段（包含空串）。compositionend 时内容已确认，
// 但有些输入法还会在同一轮事件补发一个不带 isComposing 的回车。
export function useComposerIme() {
  const beforeComposition = useRef<string | null>(null)
  const unlock = useRef<number | null>(null)
  const getConfirmedPrefix = useCallback(() => beforeComposition.current, [])
  // 失焦可能早于 compositionend。解除按键锁，保留快照边界，不能用旧快照覆盖选区。
  const interrupted = useRef(false)
  const interrupt = useCallback(() => {
    interrupted.current = beforeComposition.current !== null
  }, [])
  const resumeEditing = useCallback(() => {
    if (!interrupted.current) return
    interrupted.current = false
    beforeComposition.current = null
  }, [])

  useEffect(() => () => {
    if (unlock.current !== null) window.clearTimeout(unlock.current)
  }, [])

  const begin = (draft: string) => {
    if (unlock.current !== null) window.clearTimeout(unlock.current)
    unlock.current = null
    resumeEditing()
    if (beforeComposition.current !== null) return false
    beforeComposition.current = draft
    return true
  }

  const end = (afterCommit?: () => void) => {
    interrupted.current = false
    beforeComposition.current = null
    if (unlock.current !== null) window.clearTimeout(unlock.current)
    unlock.current = window.setTimeout(() => {
      unlock.current = null
      afterCommit?.()
    }, 0)
  }

  const consumesKey = (event: KeyboardEvent<HTMLTextAreaElement | HTMLInputElement>) => {
    const key = event.nativeEvent
    const composing = (beforeComposition.current !== null && !interrupted.current) ||
      key.isComposing || key.keyCode === 229 || key.which === 229
    if (!composing && !(event.key === 'Enter' && unlock.current !== null)) return false
    if (event.key === 'Enter') event.preventDefault()
    return true
  }

  return { getConfirmedPrefix, begin, end, interrupt, resumeEditing, consumesKey }
}

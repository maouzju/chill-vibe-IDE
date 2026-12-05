import { useEffect, useLayoutEffect, useRef, useState } from 'react'

import { AppButton } from './AppButton'

// 自信关闭的右下角通知：停留 4 秒自动消失（2026-12-02 用户要求；原先不消失要手动点掉）。
// 鼠标停在通知上时暂停计时，移开后重新计满 4 秒——否则伸手去点「恢复」的路上它就没了。
// 错过了也不要紧：关过的会话收进顶栏的数字徽标，点开能查看、恢复和清空。
export const CONFIDENT_CLOSE_NOTICE_DURATION_MS = 4000
// 到点或点「知道了」时先滑出再移除，不要一帧消失（2026-12-05 用户：关闭要有动画，不要突兀地没掉）。
export const CONFIDENT_CLOSE_NOTICE_LEAVE_MS = 240

type ConfidentCloseNoticeProps = {
  title: string
  summary: string
  label: string
  restoreLabel: string
  dismissLabel: string
  canRestore: boolean
  onRestore: () => void
  onDismiss: () => void
}

export function ConfidentCloseNotice({
  title,
  summary,
  label,
  restoreLabel,
  dismissLabel,
  canRestore,
  onRestore,
  onDismiss,
}: ConfidentCloseNoticeProps) {
  const [hovered, setHovered] = useState(false)
  const onDismissRef = useRef(onDismiss)
  useLayoutEffect(() => {
    onDismissRef.current = onDismiss
  }, [onDismiss])

  const [leaving, setLeaving] = useState(false)

  useEffect(() => {
    if (hovered || leaving) {
      return
    }
    const timer = window.setTimeout(() => setLeaving(true), CONFIDENT_CLOSE_NOTICE_DURATION_MS)
    return () => window.clearTimeout(timer)
  }, [hovered, leaving])

  useEffect(() => {
    if (!leaving) {
      return
    }
    const timer = window.setTimeout(() => onDismissRef.current(), CONFIDENT_CLOSE_NOTICE_LEAVE_MS)
    return () => window.clearTimeout(timer)
  }, [leaving])

  return (
    <div
      className={`confident-close-notice${leaving ? ' is-leaving' : ''}`}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      onFocus={() => setHovered(true)}
      onBlur={() => setHovered(false)}
    >
      <div className="confident-close-notice-copy">
        <span className="confident-close-notice-label">{label}</span>
        <strong className="confident-close-notice-title" title={title}>
          {title}
        </strong>
        {summary ? <p className="confident-close-notice-summary">{summary}</p> : null}
      </div>
      <div className="confident-close-notice-actions">
        {canRestore ? (
          <AppButton type="button" onClick={onRestore}>
            {restoreLabel}
          </AppButton>
        ) : null}
        <AppButton type="button" onClick={() => setLeaving(true)}>
          {dismissLabel}
        </AppButton>
      </div>
    </div>
  )
}

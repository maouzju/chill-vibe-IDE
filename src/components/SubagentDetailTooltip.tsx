import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react'
import { createPortal } from 'react-dom'

import type { AppLanguage, StreamAgentEntry } from '../../shared/schema'
import { buildSubagentDetailRows } from './subagent-detail'

const openDelayMs = 250
const viewportInset = 8
const anchorGap = 6

// 气泡挂到 body、position: fixed：子 agent 面板 .subagent-dock 是 overflow-y: auto 的滚动区，卡片又是
//   overflow: hidden，挂在条目里的 absolute 气泡（HoverTooltip 那种）在面板只有一两行时会被整个裁掉。
export const SubagentDetailAnchor = ({
  language,
  agent,
  className,
  children,
}: {
  language: AppLanguage
  agent: StreamAgentEntry
  className: string
  children: ReactNode
}) => {
  const [open, setOpen] = useState(false)
  const [nowMs, setNowMs] = useState(() => Date.now())
  const anchorRef = useRef<HTMLDivElement | null>(null)
  const tooltipRef = useRef<HTMLDivElement | null>(null)
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const tooltipId = useId()
  const rows = buildSubagentDetailRows(language, agent, nowMs)
  const hasDetails = rows.length > 0

  const clearTimer = () => {
    if (timerRef.current !== null) clearTimeout(timerRef.current)
    timerRef.current = null
  }
  const scheduleOpen = () => {
    clearTimer()
    timerRef.current = setTimeout(() => {
      timerRef.current = null
      setNowMs(Date.now())
      setOpen(true)
    }, openDelayMs)
  }
  const hide = () => {
    clearTimer()
    setOpen(false)
  }

  useEffect(() => clearTimer, [])

  // 开着时每秒走一次耗时；面板滚动 / 窗口缩放时收起，免得气泡停在旧位置。
  useEffect(() => {
    if (!open) return
    const tick = setInterval(() => setNowMs(Date.now()), 1000)
    const close = () => setOpen(false)
    window.addEventListener('scroll', close, true)
    window.addEventListener('resize', close)
    return () => {
      clearInterval(tick)
      window.removeEventListener('scroll', close, true)
      window.removeEventListener('resize', close)
    }
  }, [open])

  useLayoutEffect(() => {
    const anchor = anchorRef.current
    const tooltip = tooltipRef.current
    if (!open || !anchor || !tooltip) return
    const anchorBox = anchor.getBoundingClientRect()
    const tipBox = tooltip.getBoundingClientRect()
    let top = anchorBox.top - tipBox.height - anchorGap
    if (top < viewportInset) top = Math.min(anchorBox.bottom + anchorGap, window.innerHeight - tipBox.height - viewportInset)
    const left = Math.min(
      Math.max(viewportInset, anchorBox.left),
      Math.max(viewportInset, window.innerWidth - tipBox.width - viewportInset),
    )
    tooltip.style.top = `${Math.max(viewportInset, top)}px`
    tooltip.style.left = `${left}px`
    tooltip.style.visibility = 'visible'
  }, [open, rows.length])

  return (
    <div
      ref={anchorRef}
      className={className}
      tabIndex={hasDetails ? 0 : undefined}
      aria-describedby={open && hasDetails ? tooltipId : undefined}
      onMouseEnter={hasDetails ? scheduleOpen : undefined}
      onMouseLeave={hide}
      onFocus={hasDetails ? scheduleOpen : undefined}
      onBlur={hide}
    >
      {children}
      {open && hasDetails && typeof document !== 'undefined'
        ? createPortal(
            <div
              id={tooltipId}
              ref={tooltipRef}
              role="tooltip"
              className="subagent-detail-tooltip"
              data-testid="subagent-detail-tooltip"
              style={{ visibility: 'hidden' }}
            >
              {rows.map((row) => (
                <div key={row.label} className="subagent-detail-tooltip-row">
                  <span>{row.label}</span>
                  <b>{row.value}</b>
                </div>
              ))}
            </div>,
            document.body,
          )
        : null}
    </div>
  )
}

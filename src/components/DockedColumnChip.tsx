import { useEffect, useId, useLayoutEffect, useRef, useState, type ComponentPropsWithoutRef } from 'react'
import { createPortal } from 'react-dom'
import { getLocaleText } from '../../shared/i18n'
import type { AppLanguage, ChatCard } from '../../shared/schema'
import { resolvePaneTabTitle } from '../app-helpers'
import { latestResultSummary } from '../session-result'

type Props = ComponentPropsWithoutRef<'button'> & {
  language: AppLanguage
  unread: readonly ChatCard[]
  dragging: boolean
  onPick: (id: string) => void
}

export function DockedColumnChip({ language, unread, dragging, onPick, ...button }: Props) {
  const chip = useRef<HTMLButtonElement>(null)
  const menu = useRef<HTMLDivElement>(null)
  const menuId = useId()
  const closeTimer = useRef<number | undefined>(undefined)
  const pendingFocus = useRef<number | null>(null)
  const [anchor, setAnchor] = useState<DOMRect | null>(null)
  const available = !dragging && unread.length > 0
  const open = available && !!anchor
  const above = open && anchor.top > window.innerHeight - anchor.bottom
  const text = getLocaleText(language)

  const cancelClose = () => window.clearTimeout(closeTimer.current)
  const show = (index: number | null = null) => {
    cancelClose()
    if (!available || !chip.current) return
    pendingFocus.current = index
    setAnchor(chip.current.getBoundingClientRect())
  }
  const closeSoon = () => {
    cancelClose()
    closeTimer.current = window.setTimeout(() => setAnchor(null), 150)
  }

  useLayoutEffect(() => {
    if (pendingFocus.current !== null && menu.current) {
      menu.current.querySelectorAll('button')[pendingFocus.current]?.focus()
      pendingFocus.current = null
    }
  }, [anchor])

  useEffect(() => {
    if (!open) return
    const close = () => setAnchor(null)
    const outside = (event: Event) => {
      if (event.target instanceof Node && !chip.current?.contains(event.target) && !menu.current?.contains(event.target)) {
        close()
      }
    }
    const otherChip = (event: PointerEvent) => {
      if (event.target instanceof Element && event.target.closest('.app-topbar-docked-column')) outside(event)
    }
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      event.stopPropagation()
      if (menu.current?.contains(document.activeElement)) chip.current?.focus({ preventScroll: true })
      close()
    }
    document.addEventListener('keydown', escape, true)
    document.addEventListener('pointerdown', outside, true)
    document.addEventListener('pointerover', otherChip, true)
    document.addEventListener('focusin', outside, true)
    document.addEventListener('dragstart', close, true)
    window.addEventListener('resize', close)
    window.addEventListener('blur', close)
    return () => {
      cancelClose()
      document.removeEventListener('keydown', escape, true)
      document.removeEventListener('pointerdown', outside, true)
      document.removeEventListener('pointerover', otherChip, true)
      document.removeEventListener('focusin', outside, true)
      document.removeEventListener('dragstart', close, true)
      window.removeEventListener('resize', close)
      window.removeEventListener('blur', close)
    }
  }, [open])

  return (
    <>
      <button
        {...button}
        ref={chip}
        aria-haspopup={available ? 'menu' : undefined}
        aria-expanded={available ? open : undefined}
        aria-controls={open ? menuId : undefined}
        onMouseEnter={() => show()}
        onMouseLeave={open ? closeSoon : undefined}
        onFocus={() => show()}
        onKeyDown={(event) => {
          if (!available) return
          if (event.key === 'ArrowDown' || event.key === 'ArrowUp' || (open && event.key === 'Tab' && !event.shiftKey)) {
            event.preventDefault()
            show(event.key === 'ArrowUp' ? unread.length - 1 : 0)
          }
        }}
      />
      {open && createPortal(
        <div
          id={menuId}
          className="docked-result-menu"
          ref={menu}
          role="menu"
          aria-label={text.dockedColumnNewResult}
          style={{
            left: `clamp(0.5rem, ${anchor.left}px, 100vw - var(--menu-width) - 0.5rem)`,
            top: above ? undefined : anchor.bottom + 4,
            bottom: above ? window.innerHeight - anchor.top + 4 : undefined,
            maxHeight: `min(24rem, ${(above ? anchor.top : window.innerHeight - anchor.bottom) - 12}px)`,
          }}
          onMouseEnter={cancelClose}
          onMouseLeave={closeSoon}
          onKeyDown={(event) => {
            const items = Array.from(event.currentTarget.querySelectorAll('button'))
            const index = items.indexOf(document.activeElement as HTMLButtonElement)
            if (event.key === 'Tab') {
              chip.current?.focus({ preventScroll: true })
              setAnchor(null)
              if (event.shiftKey) event.preventDefault()
              return
            }
            const next = event.key === 'ArrowDown' ? (index + 1) % items.length
              : event.key === 'ArrowUp' ? (index + items.length - 1) % items.length
              : event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1 : null
            if (next !== null) {
              event.preventDefault()
              items[next]?.focus()
            }
          }}
        >
          {unread.map((card) => {
            const title = resolvePaneTabTitle(card, { fallbackTitle: text.newChat, pendingWakeTitle: text.wakeTimerPendingStatus })
            const result = latestResultSummary(card.messages)
            return (
              <button
                key={card.id}
                type="button"
                role="menuitem"
                tabIndex={-1}
                title={[title, result].filter(Boolean).join('\n')}
                onClick={() => onPick(card.id)}
              >
                <strong>{title}</strong>
                {result ? <span>{result}</span> : null}
              </button>
            )
          })}
        </div>,
        document.body,
      )}
    </>
  )
}

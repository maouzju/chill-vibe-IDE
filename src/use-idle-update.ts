import { useEffect, useEffectEvent, useState } from 'react'

const quietMs = 60_000
const activityEvents = ['pointerdown', 'pointermove', 'keydown', 'input', 'wheel', 'focus', 'paste']

export function useIdleUpdate({
  target, ready, isBusy, save, install,
}: {
  target?: string
  ready: boolean
  isBusy: () => boolean
  save: () => Promise<boolean>
  install: () => void
}) {
  const [reservation, reserve] = useState<string>()
  if (reservation && reservation !== target) reserve(undefined)
  const scheduled = !!reservation && reservation === target
  const busy = useEffectEvent(isBusy)
  const saveNow = useEffectEvent(save)
  const installNow = useEffectEvent(() => {
    if (scheduled && ready && !isBusy()) install()
  })

  useEffect(() => {
    if (!scheduled || !ready) return
    let lastActivity = Date.now()
    let disposed = false
    let saving = false
    const reset = () => { lastActivity = Date.now() }
    const check = async () => {
      if (saving) return
      if (busy()) return reset()
      if (Date.now() - lastActivity < quietMs) return
      saving = true
      // A user can resume typing or cancel while the final save is in flight.
      const started = lastActivity
      try {
        const saved = await saveNow()
        if (!disposed && saved && started === lastActivity) installNow()
      } finally {
        reset()
        saving = false
      }
    }
    for (const event of activityEvents) window.addEventListener(event, reset, true)
    const timer = window.setInterval(() => void check(), 2000)
    return () => {
      disposed = true
      window.clearInterval(timer)
      for (const event of activityEvents) window.removeEventListener(event, reset, true)
    }
  }, [scheduled, ready, target])

  return { scheduled, toggle: () => reserve(scheduled ? undefined : target) }
}

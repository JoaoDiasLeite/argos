import { useCallback, useEffect, useRef, useState } from 'react'

/** How long a "Copied" or "Saved" stays before the control goes back (SYSTEM-DESIGN.md §11). */
export const CONFIRM_MS = 1500

/**
 * The short confirmation after a copy or a save: `confirm(what)` sets it, and it clears
 * itself after `ms`. `what` says which of several controls was confirmed; a lone control
 * passes nothing and reads the value as a boolean. Confirming again restarts the time,
 * and the timer dies with the component.
 */
export function useConfirmed<T = true>(ms: number = CONFIRM_MS): [T | null, (what?: T) => void] {
  const [confirmed, setConfirmed] = useState<T | null>(null)
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  // A clipboard write can resolve after the control is gone; confirming then must not
  // start a timer nobody clears.
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
      if (timer.current) clearTimeout(timer.current)
    }
  }, [])
  const confirm = useCallback(
    (what?: T) => {
      if (!mounted.current) return
      if (timer.current) clearTimeout(timer.current)
      setConfirmed(what === undefined ? (true as T) : what)
      timer.current = setTimeout(() => {
        timer.current = null
        setConfirmed(null)
      }, ms)
    },
    [ms]
  )
  return [confirmed, confirm]
}

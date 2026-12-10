import { useCallback, useEffect, useRef, useState } from 'react'
import { ARM_DELAY_MS, allowAccepted } from '../lib/approval-arming-pure'

export { ARM_DELAY_MS }

/**
 * Whether the actions of the request `id` are armed: false for the first `ms` after the id
 * appears, true after. Re-arms (starts unarmed again) whenever `id` changes, including when
 * the next request takes the same spot without remounting. Derived from the id the timer
 * armed, so the render right after a change is already unarmed.
 */
export function useArmedAfter(id: string, ms: number = ARM_DELAY_MS): boolean {
  const [armedFor, setArmedFor] = useState<string | null>(null)
  useEffect(() => {
    const timer = setTimeout(() => setArmedFor(id), ms)
    return () => clearTimeout(timer)
  }, [id, ms])
  return armedFor === id
}

/**
 * The guard every approval surface uses for "allow", so a click and a key behave the same:
 * `armed` drives the disabled state of the button, `acceptAllow(e)` is the check for a key
 * handler or a click handler (pass the event, or nothing). It is false while the request is
 * younger than `ms` and for any auto-repeated key. Refusing must not call it.
 */
export function useApprovalGuard(id: string, ms: number = ARM_DELAY_MS) {
  const armed = useArmedAfter(id, ms)
  const shown = useRef({ id, at: Date.now() })
  if (shown.current.id !== id) shown.current = { id, at: Date.now() }
  const acceptAllow = useCallback(
    (e?: { repeat?: boolean }) => allowAccepted(e ?? {}, shown.current.at, Date.now(), ms),
    [ms]
  )
  return { armed, acceptAllow }
}

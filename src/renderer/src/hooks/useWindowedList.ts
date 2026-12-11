import { useCallback, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { listSpan, listWindow, type ListSpan, type ListWindow } from '../lib/list-window-pure'

/**
 * Mounts only the rows of a long fixed-height list that are near its viewport. The caller
 * puts `ref` and `onScroll` on the scrolling element, draws one block `totalHeight` tall as
 * its first child, and places each row in `indices` at `index * pitch` inside it.
 *
 * While `enabled` is false the hook does nothing at all (no measuring, no renders on
 * scroll) and the caller draws its plain list. Switching between the two starts the list
 * from the top, so no scroll position or span from the other mode carries over.
 *
 * State is the visible span, not the scroll offset, so scrolling within a row costs no
 * render. The viewport is re-measured when the pane is resized and when the row count
 * changes (a shorter listing pulls the scroll position back on its own); the scroll
 * position itself is left alone, as an unwindowed list would leave it.
 */
export function useWindowedList<T extends HTMLElement>(opts: {
  enabled: boolean
  count: number
  pitch: number
  rowHeight: number
  overscan?: number
  pinned?: ReadonlyArray<number>
}): ListWindow & { ref: RefObject<T | null>; onScroll: () => void } {
  const { enabled, count, pitch, rowHeight, overscan = 8, pinned } = opts
  const ref = useRef<T | null>(null)
  const [span, setSpan] = useState<ListSpan>(() => listSpan(0, 0, pitch))
  const enabledRef = useRef(enabled)

  const measure = useCallback(() => {
    const el = ref.current
    if (!el || !enabledRef.current) return
    const next = listSpan(el.scrollTop, el.clientHeight, pitch)
    setSpan((prev) => (prev.first === next.first && prev.rows === next.rows ? prev : next))
  }, [pitch])

  useLayoutEffect(() => {
    if (enabledRef.current === enabled) return
    enabledRef.current = enabled
    if (ref.current) ref.current.scrollTop = 0
    setSpan(listSpan(0, 0, pitch))
    measure()
  }, [enabled, measure, pitch])

  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    measure()
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    return () => ro.disconnect()
  }, [measure])

  useLayoutEffect(measure, [count, measure])

  const win = enabled ? listWindow({ count, span, pitch, rowHeight, overscan, pinned }) : { indices: [], totalHeight: 0 }
  return { ...win, ref, onScroll: measure }
}

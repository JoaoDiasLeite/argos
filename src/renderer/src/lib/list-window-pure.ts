/**
 * The arithmetic behind a windowed list: a long list of fixed-height rows where only the
 * rows near the viewport are mounted, each placed at its own offset inside a block as tall
 * as the whole list. Kept apart from the hook so every edge (nothing measured yet, a list
 * that shrank under the scroll position, a row that must stay mounted) has a test.
 */

/** Lists longer than this are windowed; shorter ones mount every row, exactly as a plain
 *  list does. A thousand rows still render without a noticeable stall; the folders that
 *  froze the pane hold tens of thousands. */
export const WINDOW_MIN_ROWS = 1000

/** Whether a list of `count` rows is drawn through the window. */
export function shouldWindow(count: number, min: number = WINDOW_MIN_ROWS): boolean {
  return count > min
}

/** Rows assumed visible before the viewport has been measured: enough to fill a tall pane,
 *  far short of mounting a whole directory. */
export const FALLBACK_VISIBLE_ROWS = 30

/** What the viewport currently shows, in rows: the first one at least partly in view and
 *  how many fit. Only this is kept as state, so scrolling within one row renders nothing. */
export interface ListSpan {
  first: number
  rows: number
}

/** The span for a scroll position and viewport height, with rows `pitch` px apart (the
 *  row's height plus any gap). A viewport not yet measured (0) gets the fallback. */
export function listSpan(scrollTop: number, viewportHeight: number, pitch: number): ListSpan {
  if (pitch <= 0) return { first: 0, rows: FALLBACK_VISIBLE_ROWS }
  const first = Math.max(0, Math.floor(Math.max(0, scrollTop) / pitch))
  const rows = viewportHeight > 0 ? Math.ceil(viewportHeight / pitch) + 1 : FALLBACK_VISIBLE_ROWS
  return { first, rows }
}

export interface ListWindow {
  /** Indices to mount, ascending, so the DOM (and Tab) order follows the list's. */
  indices: number[]
  /** Height of the whole list: `count` rows of `rowHeight` with `pitch - rowHeight` between. */
  totalHeight: number
}

/**
 * The rows to mount for a span: the visible ones plus `overscan` on either side, clamped to
 * the list. A span past the end (the list shrank while scrolled down) is pulled back so the
 * last screenful still shows. `pinned` rows are mounted wherever they are, so a row holding
 * an open editor or a confirmation is never torn down by scrolling past it.
 */
export function listWindow(opts: {
  count: number
  span: ListSpan
  pitch: number
  rowHeight: number
  overscan: number
  pinned?: ReadonlyArray<number>
}): ListWindow {
  const { count, span, pitch, rowHeight, overscan } = opts
  if (count <= 0) return { indices: [], totalHeight: 0 }
  const rows = Math.max(1, span.rows)
  const first = Math.min(Math.max(0, span.first), Math.max(0, count - rows))
  const start = Math.max(0, first - overscan)
  const end = Math.min(count, first + rows + overscan)
  const set = new Set<number>()
  for (let i = start; i < end; i++) set.add(i)
  for (const p of opts.pinned ?? []) if (Number.isInteger(p) && p >= 0 && p < count) set.add(p)
  const indices = [...set].sort((a, b) => a - b)
  return { indices, totalHeight: count * pitch - (pitch - rowHeight) }
}

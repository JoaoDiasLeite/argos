// Where a conversation dragged from the sidebar is going to land.
//
// Kept out of the handlers on purpose, and without React/DOM, for the same reason as
// `lib/panes.ts`: "left third of pane 1 with three panes open" is a rule that
// has to be testable without mounting a grid or simulating a drag.
// The handlers keep only what only they can do — read the mouse and the rect.

import { paneCell, tracks, type LayoutId } from './panes'
import type { TFunction } from '../../../shared/i18n'

/**
 * The MIME type of the drag. Custom on purpose: `Chat` accepts files
 * dropped on the composer and tells them apart by `dataTransfer.types` containing
 * 'Files'. With a type of our own, a conversation drag never gets confused with a
 * file one — not even while it's passing over the composer on its way to the pane.
 */
export const SESSION_DRAG_TYPE = 'application/x-argos-session'

/**
 * Set alongside `SESSION_DRAG_TYPE` when the drag started on a pane's own header: the
 * chat is already on screen and is being moved, not opened. A type rather than data
 * because `dragover` can read the types but never the data.
 */
export const PANE_DRAG_TYPE = 'application/x-argos-pane'

/**
 * Which zone of the pane the cursor is in. 'center' = replace the pane's session;
 * 'left'/'right' add a column; 'top'/'bottom' stack, which is what makes the grid
 * layouts reachable by dragging.
 */
export type DropKind = 'left' | 'center' | 'right' | 'top' | 'bottom'

/**
 * What the drop means for pane state. Deliberately described
 * in terms of the `lib/panes.ts` model (pane indices), not in terms of the
 * gesture: whoever applies this composes the lib's functions, and from this point
 * on it no longer matters which third it came from.
 */
export type DropPlan =
  /** Already in this pane: do nothing. */
  | { type: 'none' }
  /** Already in another pane: just move focus. Never duplicate (two terminals on one pty). */
  | { type: 'focus'; sessionId: string }
  /** "Open here": swaps the session of pane `index`. */
  | { type: 'replace'; index: number }
  /**
   * "Open in split view": a new pane for `sessionId`. `order` is every pane afterwards, in
   * the order `layout` draws them. The layout and the order travel with the plan because the
   * gesture is what chooses them; `arrangePanes` in `lib/panes.ts` applies both.
   */
  | { type: 'insert'; sessionId: string; order: string[]; layout: LayoutId }
  /** A pane dragged by its header to another pane's edge. Same shape: it lands beside it. */
  | { type: 'move'; sessionId: string; order: string[]; layout: LayoutId }
  /** A pane dragged by its header onto another pane's centre: the two trade places. */
  | { type: 'swap'; sessionId: string; withSessionId: string }

/** Width of each side zone, as a fraction of the pane. The center takes the rest. */
const SIDE_FRACTION = 1 / 3

/**
 * Height of the top and bottom zones, as a fraction of the pane — but only inside
 * the central band, never across the full width (see `dropKindAt`).
 */
const STACK_FRACTION = 1 / 3

/**
 * Which zone of the pane the cursor falls into.
 *
 * The split, and why it is asymmetric:
 *
 *     ┌────────┬────────┬────────┐
 *     │        │  top   │        │   columns: outer thirds, full height
 *     │  left  ├────────┤ right  │   stack:   middle third only, outer thirds of it
 *     │        │ center │        │
 *     │        ├────────┤        │
 *     │        │ bottom │        │
 *     └────────┴────────┴────────┘
 *
 * The vertical zones live *inside* the central band instead of spanning the pane,
 * so the side zones keep exactly the hit area they always had. Columns are the
 * common case and have to stay easy to hit with a moving cursor; the grid costs
 * height, which is the scarce resource (a quadrant of a 1080p screen leaves the
 * CLI's TUI about 27 lines), so it should be somewhere you aim at and never
 * somewhere you land by accident. That also keeps the centre — "replace" — from
 * shrinking to a sliver: it still owns the middle of the middle.
 *
 * `clientY` is optional because a caller that only deals in columns can leave it
 * out and never see a vertical zone; without it (or without a height) the pane is
 * read as one horizontal band, exactly as before. `PaneGrid` uses that to stop offering the
 * vertical zones on a full `rows-2` stack: a third stacked pane is not a shape it draws.
 *
 * `canSplit` false (no more capacity for panes) collapses everything into the
 * center — vertical zones included: better a whole pane lit up saying "Open here"
 * than zones that light up and then don't deliver on what they promised.
 */
export function dropKindAt(
  clientX: number,
  rect: { left: number; width: number; top?: number; height?: number },
  canSplit: boolean,
  clientY?: number
): DropKind {
  if (!canSplit || rect.width <= 0) return 'center'
  // Compared in pixels, not fractions: `1 - 1/3` is not `2/3` in floating point, and the
  // right edge of a 300px pane was landing on the wrong side by a 1e-16 error.
  const side = rect.width * SIDE_FRACTION
  if (clientX < rect.left + side) return 'left'
  if (clientX >= rect.left + rect.width - side) return 'right'

  const height = rect.height ?? 0
  if (clientY === undefined || height <= 0) return 'center'
  // Same pixel comparison as above, for the same reason.
  const band = height * STACK_FRACTION
  const top = rect.top ?? 0
  if (clientY < top + band) return 'top'
  if (clientY >= top + height - band) return 'bottom'
  return 'center'
}

/** A rectangle as fractions (0..1) of the whole pane grid. */
export interface GridRect {
  left: number
  width: number
  top: number
  height: number
}

/** The fractions of an axis when they fit its number of tracks, equal ones otherwise. */
function fractions(sizes: number[] | undefined, count: number): number[] {
  return sizes?.length === count ? sizes : Array.from({ length: count }, () => 1 / count)
}

/** Where pane `index` is drawn. The dividers' few pixels are ignored. */
export function paneRect(
  layout: LayoutId,
  paneCount: number,
  index: number,
  sizes?: { cols?: number[]; rows?: number[] }
): GridRect {
  const count = tracks(layout, paneCount)
  const cell = paneCell(layout, paneCount, index)
  const sum = (values: number[], from: number, to: number) => values.slice(from, to).reduce((a, b) => a + b, 0)
  const cols = fractions(sizes?.cols, count.cols)
  const rows = fractions(sizes?.rows, count.rows)
  return {
    left: sum(cols, 0, cell.col),
    width: sum(cols, cell.col, cell.col + cell.colSpan),
    top: sum(rows, 0, cell.row),
    height: sum(rows, cell.row, cell.row + cell.rowSpan)
  }
}

/**
 * The area the highlight covers: where the dragged chat will be after the drop, read off the
 * plan itself. Not the zone that was hit, and not half of the pane under the cursor: with
 * three or four panes the result is a rearrangement, and only the plan knows its place.
 *
 * `sizes` are the fractions on screen. An insert starts from equal panes; a move keeps them
 * when the shape does not change (`dropStaleSizes` in `lib/panes.ts`).
 */
export function dropPreview(
  plan: DropPlan,
  current: { paneIds: string[]; layout: LayoutId; sizes?: { cols?: number[]; rows?: number[] } }
): GridRect | null {
  const { paneIds, layout, sizes } = current
  const at = (index: number) => paneRect(layout, paneIds.length, index, sizes)
  if (plan.type === 'none') return null
  if (plan.type === 'focus') return at(paneIds.indexOf(plan.sessionId))
  if (plan.type === 'replace') return at(plan.index)
  if (plan.type === 'swap') return at(paneIds.indexOf(plan.withSessionId))
  const index = plan.order.indexOf(plan.sessionId)
  return paneRect(plan.layout, plan.order.length, index, plan.type === 'move' ? sizes : undefined)
}

/** Says what the drop will do. '' for a plan that does nothing. */
export function dropLabel(plan: DropPlan, t: TFunction): string {
  if (plan.type === 'none') return ''
  if (plan.type === 'focus') return t('chat.pane.alreadyOpen')
  if (plan.type === 'replace') return t('chat.drop.openHere')
  if (plan.type === 'swap') return t('chat.drop.swap')
  // The grid gets a label of its own: it is the layout that spends height, so it is worth
  // naming before the drop instead of after it. Two stacked panes are a split like any other.
  const grid = plan.layout === 'grid-2x2' || plan.layout === 'main-side' || plan.layout === 'side-main'
  if (plan.type === 'move') return grid ? t('chat.drop.moveIntoGrid') : t('chat.drop.moveHere')
  return grid ? t('chat.drop.openInGrid') : t('chat.drop.openInSplit')
}

/**
 * The arrangement that puts `sessionId` on the `kind` side of `target`.
 *
 * The rule every case keeps: the dropped chat ends up directly beside the pane that was aimed
 * at, on the side that was aimed at, and the other panes give way around that pair. Up to
 * three panes the pair fits without moving anyone else. In the 2x2 it takes one column (top
 * or bottom) or one row (left or right), as near as possible to where the target was, and the
 * remaining two fill the other one in the order they were on screen.
 *
 * `paneIds`/`layout` are what is on screen now, so the target's place is read from there and
 * not from its position in the list: the two differ in every layout but the columns.
 */
function beside(
  paneIds: string[],
  layout: LayoutId,
  sessionId: string,
  target: string,
  kind: Exclude<DropKind, 'center'>
): { order: string[]; layout: LayoutId } {
  const cellOf = (id: string) => paneCell(layout, paneIds.length, paneIds.indexOf(id))
  const others = paneIds.filter((id) => id !== sessionId && id !== target)
  const vertical = kind === 'top' || kind === 'bottom'
  const pair = kind === 'top' || kind === 'left' ? [sessionId, target] : [target, sessionId]
  const cell = cellOf(target)

  if (others.length === 0) return { order: pair, layout: vertical ? 'rows-2' : 'cols-2' }

  if (others.length === 1) {
    const [other] = others
    const o = cellOf(other)
    // The two that stay are one above the other when their columns overlap.
    const stacked = cell.col < o.col + o.colSpan && o.col < cell.col + cell.colSpan
    if (vertical) {
      // side-main stacks the pair on the left, main-side on the right.
      const pairOnLeft = cell.colSpan > 1 ? o.col > 0 : stacked ? cell.col === 0 : cell.col < o.col
      return pairOnLeft
        ? { order: [...pair, other], layout: 'side-main' }
        : { order: [other, ...pair], layout: 'main-side' }
    }
    if (stacked) {
      // Beside a stack the third pane is the big full-height one, so the stack survives as
      // the side column instead of being flattened into three columns.
      const stack = cell.row < o.row ? [target, other] : [other, target]
      return kind === 'left'
        ? { order: [sessionId, ...stack], layout: 'main-side' }
        : { order: [...stack, sessionId], layout: 'side-main' }
    }
    return { order: cell.col < o.col ? [...pair, other] : [other, ...pair], layout: 'cols-3' }
  }

  const [p, q] = pair
  const [o1, o2] = others
  if (vertical) {
    const onLeft = cell.col === 0 && cell.colSpan === 1
    return { order: onLeft ? [p, o1, q, o2] : [o1, p, o2, q], layout: 'grid-2x2' }
  }
  // A pane that spans the full height has no row of its own: the first one goes up, any
  // other down, which is where the row-major order already has them.
  const fullHeight = cell.rowSpan > 1 || tracks(layout, paneIds.length).rows === 1
  const onTop = fullHeight ? paneIds[0] === target : cell.row === 0
  return { order: onTop ? [p, q, o1, o2] : [o1, o2, p, q], layout: 'grid-2x2' }
}

/**
 * The whole rule: given what's open, where it was dropped and in which zone, what to do.
 *
 * `maxPanes` is the capacity of the widest layout `PaneGrid` knows how to draw, not the
 * current layout's. A drop with no room falls back to 'replace' instead of getting lost: the
 * UI no longer offers it (see `dropKindAt`), but the rule can't depend on the UI getting it
 * right. A vertical drop onto a full `rows-2` stack falls back too: a third stacked pane is
 * not a layout.
 */
export function planDrop(args: {
  /** The panes' sessions, in on-screen order. */
  paneIds: string[]
  /** The index of the pane it was dropped on. */
  targetIndex: number
  /** The dragged session. */
  sessionId: string
  kind: DropKind
  maxPanes: number
  /** The layout on screen now: where each pane is depends on it, not on its index alone. */
  layout: LayoutId
  /** The drag started on the pane's own header (`PANE_DRAG_TYPE`): a move, not an open. */
  fromPane?: boolean
}): DropPlan {
  const { paneIds, targetIndex, sessionId, kind, maxPanes, layout, fromPane } = args
  const target = paneIds[targetIndex]
  if (fromPane) {
    // Dropping a pane on itself does nothing, on another's centre the two swap, and on an
    // edge it lands beside that pane. The pane count never changes, so every edge has room.
    if (!paneIds.includes(sessionId) || target === undefined || target === sessionId) return { type: 'none' }
    if (kind === 'center') return { type: 'swap', sessionId, withSessionId: target }
    return { type: 'move', sessionId, ...beside(paneIds, layout, sessionId, target, kind) }
  }

  if (paneIds.length === 0) {
    // Empty state (welcome pane): nothing to replace, and no zone to speak of.
    return { type: 'insert', sessionId, order: [sessionId], layout: 'single' }
  }

  const openIndex = paneIds.indexOf(sessionId)
  if (openIndex !== -1) {
    // Hard invariant: a session lives in at most one pane. Dropping it again
    // is a request for attention, not a copy.
    return openIndex === targetIndex ? { type: 'none' } : { type: 'focus', sessionId }
  }

  const fullStack = layout === 'rows-2' && paneIds.length >= 2 && (kind === 'top' || kind === 'bottom')
  if (kind === 'center' || paneIds.length >= maxPanes || fullStack) {
    return { type: 'replace', index: targetIndex }
  }
  return { type: 'insert', sessionId, ...beside(paneIds, layout, sessionId, target, kind) }
}

// Pane state model (split/grid) and the pure functions that manipulate it.
//
// Deliberately kept without React, DOM, or localStorage: whoever persists it and
// wires it to the UI lives in another file (the `usePanes` hook, still to be
// written), so this module can be tested and reasoned about without mounting anything.

export type LayoutId =
  | 'single'
  | 'cols-2'
  | 'cols-3'
  | 'rows-2'
  | 'grid-2x2'
  | 'main-side'
  | 'side-main'

export interface Pane {
  sessionId: string
  /** Reserved: per-pane mode override. Not used yet — exists so we don't have to
   *  migrate the persisted key once we want a chat next to a terminal. */
  mode?: 'chat' | 'terminal'
}

export interface PaneState {
  v: 1
  layout: LayoutId
  /** Invariant: sessionId unique across all panes; length <= capacity(layout). */
  panes: Pane[]
  /** sessionId of the focused pane; '' when there are no panes. */
  focused: string
  /** Fractions per axis, normalized to sum to 1. Absent = equal panes. */
  sizes?: { cols?: number[]; rows?: number[] }
}

// Layout "step up" order used by openInNewPane — not plain capacity order
// (grid-2x2 and main-side tie at 4/3... actually main-side is left out
// because it isn't an automatic step, it's an explicit user choice).
//
// `main-side` pane order (see `paneCell`; `planDrop` in `lib/pane-drop.ts` builds its orders on it):
// index 0 is the BIG pane — it owns a full-height column of its own — and indices
// 1 and 2 stack inside the side column, top to bottom. Index 0 was chosen because
// it is the one every other operation already privileges: `normalize` truncates
// from the end, `closePane` falls back towards the front, and a dropped-at-the-start
// insert lands there, so "first in the array" and "the one you are working in"
// already coincide.
//
// `side-main` is its mirror, for a stack on the LEFT: indices 0 and 1 stack in the first
// column, top to bottom, and index 2 is the big pane in the second. It exists so a drop on
// the top or bottom of the left pane of two splits that pane, as its highlight promises,
// instead of making the new chat the big pane or sending it to the right.
//
// `rows-2` is one column of two stacked panes, 0 above 1: the vertical twin of `cols-2`.
// It is reached by a drop on the top or bottom of a lone pane, or by closing the big pane
// of a three-pane `main-side`/`side-main`, which leaves exactly such a stack behind.
//
// `grid-2x2` is row-major: 0 1 / 2 3.
const CAPACITY: Record<LayoutId, number> = {
  single: 1,
  'cols-2': 2,
  'cols-3': 3,
  'rows-2': 2,
  'grid-2x2': 4,
  'main-side': 3,
  'side-main': 3
}

// Steps openInNewPane climbs on its own when it runs out of space. main-side is
// not among them: it also fits 3 panes like cols-3, but it's a layout with a shape
// of its own (one big pane + a side column) that only makes sense as an explicit choice.
// rows-2 is left out for the same reason: a stack spends height, so it is only ever aimed at.
const AUTO_GROW: LayoutId[] = ['single', 'cols-2', 'cols-3', 'grid-2x2']

export function capacity(layout: LayoutId): number {
  return CAPACITY[layout]
}

export function emptyState(): PaneState {
  return { v: 1, layout: 'single', panes: [], focused: '' }
}

export function openInFocused(state: PaneState, sessionId: string): PaneState {
  // Rule 1: an empty sessionId is the signal to "close everything", not a real session.
  if (sessionId === '') {
    return { ...state, panes: [], focused: '' }
  }

  const existingIndex = state.panes.findIndex((p) => p.sessionId === sessionId)
  if (existingIndex !== -1) {
    // Rule 2: already open in another pane — don't duplicate, just focus it.
    return { ...state, focused: sessionId }
  }

  if (state.panes.length === 0) {
    // Rule 3: no panes, this is the first one.
    return { ...state, panes: [{ sessionId }], focused: sessionId }
  }

  // Rule 4: replace the focused pane's session, preserving its position.
  const focusedIndex = state.panes.findIndex((p) => p.sessionId === state.focused)
  const targetIndex = focusedIndex === -1 ? 0 : focusedIndex
  const panes = state.panes.map((p, i) => (i === targetIndex ? { ...p, sessionId } : p))
  return { ...state, panes, focused: sessionId }
}

export function openInNewPane(state: PaneState, sessionId: string): PaneState {
  const existingIndex = state.panes.findIndex((p) => p.sessionId === sessionId)
  if (existingIndex !== -1) {
    // Same non-duplication rule as openInFocused: moving the focus is enough.
    return { ...state, focused: sessionId }
  }

  const before = shape(state)
  const cap = capacity(state.layout)
  if (state.panes.length < cap) {
    // The pane count changes: the stored fractions no longer describe this
    // layout, so there's no point trying to rescale them (see comment on dropStaleSizes).
    return dropStaleSizes(before, {
      ...state,
      panes: [...state.panes, { sessionId }],
      focused: sessionId
    })
  }

  // No room in the current layout: try climbing a step instead of sacrificing an
  // existing pane — that's what the user expects from "open in a new pane".
  const next = grown(state, { sessionId })
  if (next) return dropStaleSizes(before, { ...state, ...next, focused: sessionId })

  // Already at the max: there's nowhere to grow, so fall back to the same behavior as
  // openInFocused.
  return openInFocused(state, sessionId)
}

/**
 * The next layout up with `pane` added, or null at the top. The stacked layouts are off the
 * AUTO_GROW ladder but still have somewhere to go: the new pane takes a free place and the
 * ones on screen stay in the column they are in.
 */
function grown(state: PaneState, pane: Pane): { layout: LayoutId; panes: Pane[] } | null {
  const [a, b, c] = state.panes
  if (state.layout === 'rows-2') return { layout: 'side-main', panes: [a, b, pane] }
  if (state.layout === 'main-side') return { layout: 'grid-2x2', panes: [a, b, pane, c] }
  if (state.layout === 'side-main') return { layout: 'grid-2x2', panes: [a, c, b, pane] }
  const step = AUTO_GROW.indexOf(state.layout)
  if (step === -1 || step + 1 >= AUTO_GROW.length) return null
  return { layout: AUTO_GROW[step + 1], panes: [...state.panes, pane] }
}

/**
 * Puts the panes in `order` under `layout`, with `sessionId` focused. `sessionId` is the chat
 * that was dropped: a new pane, or one already open that moves.
 *
 * This is the drag-and-drop sibling of `openInNewPane`. The difference is who decides the
 * shape: a drop says which edge of which pane was aimed at, so it brings the whole
 * arrangement (see `planDrop` in `lib/pane-drop.ts`) and this function only applies it. The
 * order is the full list because a single index cannot say it: splitting one pane of three
 * into a 2x2 also decides which place each of the other two takes.
 *
 * An order that no longer matches what is open (a pane closed since it was planned), or a
 * layout too small for it, leaves the state alone.
 */
export function arrangePanes(
  state: PaneState,
  sessionId: string,
  order: string[],
  layout: LayoutId
): PaneState {
  const open = new Map(state.panes.map((p) => [p.sessionId, p]))
  const expected = open.has(sessionId) ? open.size : open.size + 1
  const wanted = new Set(order)
  const matches =
    order.length === expected &&
    wanted.size === order.length &&
    wanted.has(sessionId) &&
    state.panes.every((p) => wanted.has(p.sessionId))
  if (!matches || order.length > capacity(layout)) return state
  const panes = order.map((id) => open.get(id) ?? { sessionId: id })
  return dropStaleSizes(shape(state), { ...state, layout, panes, focused: sessionId })
}

/** Swaps two open panes' places; layout and sizes stay, the first one takes focus. */
export function swapPanes(state: PaneState, a: string, b: string): PaneState {
  const i = state.panes.findIndex((p) => p.sessionId === a)
  const j = state.panes.findIndex((p) => p.sessionId === b)
  if (i === -1 || j === -1 || i === j) return state
  const panes = [...state.panes]
  ;[panes[i], panes[j]] = [panes[j], panes[i]]
  return { ...state, panes, focused: a }
}

/**
 * The panes and layout left when pane `index` goes. The ones that stay keep the side they
 * were on: only the pane next to the hole grows into it.
 */
function without(state: PaneState, index: number): { layout: LayoutId; panes: Pane[] } {
  const panes = state.panes.filter((_, i) => i !== index)
  const count = state.panes.length
  if (count === 3) {
    // Closing the big pane of a main-side/side-main leaves the two that were stacked beside
    // it, and closing a top pane of a three-pane grid leaves one above the other. Keeping
    // the layout would draw the pair as two columns, turning it sideways under the user.
    const leavesStack =
      state.layout === 'main-side' ? index === 0
      : state.layout === 'side-main' ? index === 2
      : state.layout === 'grid-2x2' ? index !== 2
      : false
    if (leavesStack) return { layout: 'rows-2', panes }
  }
  if (count === 4) {
    // Row-major, so dropping a top pane out of the list would shift the others across to the
    // other column. The pane below it takes the whole column instead.
    const [a, b, c, d] = state.panes
    if (index === 0) return { layout: 'main-side', panes: [c, b, d] }
    if (index === 1) return { layout: 'side-main', panes: [a, c, d] }
  }
  return { layout: state.layout, panes }
}

export function closePane(state: PaneState, sessionId: string): PaneState {
  const index = state.panes.findIndex((p) => p.sessionId === sessionId)
  if (index === -1) {
    return state
  }

  const before = shape(state)
  const { layout, panes } = without(state, index)

  if (panes.length === 0) {
    // Back to single: no panes left to justify a bigger layout.
    return dropStaleSizes(before, { ...state, panes, focused: '', layout: 'single' })
  }

  if (state.focused !== sessionId) {
    // The focus wasn't here, so there's nothing to recompute — but the pane count
    // still changed, and with it the number of tracks on both axes.
    return dropStaleSizes(before, { ...state, layout, panes })
  }

  // The adjacent pane is the one before the removed one, or the first if it was index 0.
  const adjacentIndex = index === 0 ? 0 : index - 1
  return dropStaleSizes(before, { ...state, layout, panes, focused: panes[adjacentIndex].sessionId })
}

export function setFocus(state: PaneState, sessionId: string): PaneState {
  const isOpen = state.panes.some((p) => p.sessionId === sessionId)
  if (!isOpen) {
    return state
  }
  return { ...state, focused: sessionId }
}

export function setLayout(state: PaneState, layout: LayoutId): PaneState {
  const before = shape(state)
  const cap = capacity(layout)
  if (state.panes.length <= cap) {
    // The number of visible panes doesn't change (only the layout around them can
    // grow), but the *shape* can: cols-3 → main-side keeps the three panes and
    // goes from one row to two. dropStaleSizes is the one that decides that, which
    // is why this is no longer a direct return.
    return dropStaleSizes(before, { ...state, layout })
  }

  const focusedIndex = state.panes.findIndex((p) => p.sessionId === state.focused)
  let panes: Pane[]
  if (focusedIndex !== -1 && focusedIndex >= cap) {
    // A plain truncation would leave the focused pane out — swap it with the last
    // pane that survives the truncation so it stays visible.
    panes = state.panes.slice(0, cap)
    panes[cap - 1] = state.panes[focusedIndex]
  } else {
    panes = state.panes.slice(0, cap)
  }

  const focused = panes.some((p) => p.sessionId === state.focused)
    ? state.focused
    : panes[0].sessionId

  // Here the pane count does change (truncation): the old fractions no longer
  // correspond to the new layout's number of tracks.
  return dropStaleSizes(before, { ...state, layout, panes, focused })
}

type Axis = keyof NonNullable<PaneState['sizes']>

const AXES: Axis[] = ['cols', 'rows']

/** The (layout, pane count) pair the grid's shape depends on. */
function shape(state: PaneState): { layout: LayoutId; paneCount: number } {
  return { layout: state.layout, paneCount: state.panes.length }
}

/**
 * How many tracks a layout has on each axis, for a given pane count.
 *
 * Column layouts are one column per pane and a single row, `rows-2` is their transpose
 * (one column, one row per pane); the grid family folds the panes into two columns and
 * grows downwards. It decides whether a transition invalidates stored fractions, and it is
 * what `PaneGrid` builds its template from.
 */
export function tracks(layout: LayoutId, paneCount: number): Record<Axis, number> {
  if (paneCount <= 0) return { cols: 0, rows: 0 }
  if (layout === 'rows-2') return { cols: 1, rows: paneCount }
  if (layout === 'grid-2x2') {
    // Row-major, so the third pane is the one that opens the second row.
    return { cols: Math.min(paneCount, 2), rows: Math.ceil(paneCount / 2) }
  }
  if (layout === 'main-side' || layout === 'side-main') {
    // One pane owns a full-height column; the others stack in the other one.
    return { cols: Math.min(paneCount, 2), rows: Math.max(1, paneCount - 1) }
  }
  return { cols: paneCount, rows: 1 }
}

/** A pane's place on the grid, in 0-based tracks. */
export interface PaneCell {
  col: number
  row: number
  colSpan: number
  rowSpan: number
}

/** Where pane `index` sits with `paneCount` panes on screen. */
export function paneCell(layout: LayoutId, paneCount: number, index: number): PaneCell {
  const at = (col: number, row: number, colSpan = 1, rowSpan = 1): PaneCell => ({ col, row, colSpan, rowSpan })
  if (layout === 'rows-2') return at(0, index)
  if (layout === 'grid-2x2') {
    // Three panes in a 2×2 would leave a hole beside the last one. Letting it span the
    // whole bottom row keeps the grid full without inventing a layout: it collapses back
    // into its quadrant the moment a fourth pane arrives.
    if (paneCount === 3 && index === 2) return at(0, 1, 2)
    return at(index % 2, Math.floor(index / 2))
  }
  // Below three panes neither of these has a stack yet: they are plain columns.
  if (paneCount >= 3 && layout === 'main-side') return index === 0 ? at(0, 0, 1, 2) : at(1, index - 1)
  if (paneCount >= 3 && layout === 'side-main') return index === 2 ? at(1, 0, 1, 2) : at(0, index)
  return at(index, 0)
}

/**
 * Discards, immutably, the axes of `sizes` a transition has invalidated.
 *
 * Two independent reasons to discard, either one enough:
 *  - the pane count changed — `normalize` only accepts an axis whose length
 *    matches the pane count, so a kept axis would be dropped on the next reload
 *    anyway, and until then the live state would disagree with the persisted one;
 *  - the number of tracks on that axis changed although the pane count did not,
 *    which is what the grid family introduced: cols-3 → main-side keeps the three
 *    panes but goes from three columns and one row to two columns and two rows.
 *
 * Discarding means "back to equal panes", never rescaling: rescaled fractions are
 * sizes nobody ever chose.
 */
function dropStaleSizes(
  before: { layout: LayoutId; paneCount: number },
  next: PaneState
): PaneState {
  if (!next.sizes) return next
  const from = tracks(before.layout, before.paneCount)
  const to = tracks(next.layout, next.panes.length)
  const countChanged = before.paneCount !== next.panes.length
  return dropAxes(
    next,
    AXES.filter((axis) => countChanged || from[axis] !== to[axis])
  )
}

function dropAxes(state: PaneState, axes: Axis[]): PaneState {
  if (!state.sizes || axes.length === 0) return state
  const rest = { ...state.sizes }
  let changed = false
  for (const axis of axes) {
    if (axis in rest) {
      delete rest[axis]
      changed = true
    }
  }
  if (!changed) return state
  if (Object.keys(rest).length === 0) {
    const { sizes: _sizes, ...withoutSizes } = state
    return withoutSizes
  }
  return { ...state, sizes: rest }
}

/** A valid axis: only finite numbers, all > 0, with the right length. */
function isValidAxis(value: unknown, expectedLength: number): value is number[] {
  return (
    Array.isArray(value) &&
    value.length === expectedLength &&
    value.length > 0 &&
    value.every((n) => typeof n === 'number' && Number.isFinite(n) && n > 0)
  )
}

/** Normalizes an axis's sum to 1, preserving relative proportions. */
function normalizeAxis(values: number[]): number[] {
  const sum = values.reduce((a, b) => a + b, 0)
  return values.map((n) => n / sum)
}

/**
 * Pure and immutable: sets/replaces the fractions of one or both axes. Each
 * axis passed in is renormalized to sum to 1; an empty or absent axis is
 * removed instead of stored as `[]`, so that `normalize` doesn't have to
 * distinguish "no axis" from "empty axis" when restoring.
 */
export function setSizes(
  state: PaneState,
  sizes: { cols?: number[]; rows?: number[] }
): PaneState {
  const cols = sizes.cols && sizes.cols.length > 0 ? normalizeAxis(sizes.cols) : undefined
  const rows = sizes.rows && sizes.rows.length > 0 ? normalizeAxis(sizes.rows) : undefined
  const next: NonNullable<PaneState['sizes']> = {
    ...(cols ? { cols } : {}),
    ...(rows ? { rows } : {})
  }
  if (Object.keys(next).length === 0) {
    const { sizes: _sizes, ...withoutSizes } = state
    return withoutSizes
  }
  return { ...state, sizes: next }
}

/**
 * The layout once the saved one has been read at startup. A chat opened while the window
 * was still loading (a folder launch, a New chat) is on screen already: it stays, added
 * beside the saved panes as "open in a new pane" would add it, and keeps the focus. With
 * nothing open and nothing saved, `fallbackId` (when given) gets the one pane.
 */
export function restoreOver(current: PaneState, saved: PaneState, fallbackId?: string): PaneState {
  if (current.panes.length > 0) {
    if (saved.panes.length === 0) return current
    let next = saved
    for (const p of current.panes) next = openInNewPane(next, p.sessionId)
    return current.focused ? setFocus(next, current.focused) : next
  }
  if (saved.panes.length > 0 || !fallbackId) return saved
  return openInFocused(saved, fallbackId)
}

export function normalize(state: unknown, knownSessionIds: string[]): PaneState {
  // Comes from localStorage: treat everything as potentially hostile and never throw.
  if (typeof state !== 'object' || state === null) {
    return emptyState()
  }

  const raw = state as Partial<PaneState>
  const layout: LayoutId = CAPACITY[raw.layout as LayoutId] ? (raw.layout as LayoutId) : 'single'
  const known = new Set(knownSessionIds)

  const rawPanes = Array.isArray(raw.panes) ? raw.panes : []
  const seen = new Set<string>()
  const panes: Pane[] = []
  for (const entry of rawPanes) {
    const sessionId = (entry as Partial<Pane> | null)?.sessionId
    if (typeof sessionId !== 'string' || sessionId === '') continue
    if (!known.has(sessionId)) continue
    if (seen.has(sessionId)) continue
    seen.add(sessionId)
    panes.push({ sessionId })
    if (panes.length >= capacity(layout)) break
  }

  if (panes.length === 0) {
    return emptyState()
  }

  const focused =
    typeof raw.focused === 'string' && panes.some((p) => p.sessionId === raw.focused)
      ? raw.focused
      : panes[0].sessionId

  // The axis is only accepted if it matches the pane count *after* the sanitizing
  // above (dedup, unknown sessions, capacity truncation) — validating against the
  // original `raw.panes.length` would let a misaligned axis through whenever the
  // sanitizing had dropped an entry. When it doesn't match, the axis is discarded
  // instead of guessed at: back to equal panes, the safe default behavior.
  const rawSizes = raw.sizes as Partial<{ cols: unknown; rows: unknown }> | null | undefined
  let sizes: PaneState['sizes'] | undefined
  if (rawSizes && typeof rawSizes === 'object') {
    // Against the TRACK count, not the pane count: in a grid four panes share two
    // columns, so validating against panes.length threw away every fraction a grid
    // layout had saved, and the splitters silently reset to equal on every restart.
    const trackCount = tracks(layout, panes.length)
    const cols = isValidAxis(rawSizes.cols, trackCount.cols)
      ? normalizeAxis(rawSizes.cols)
      : undefined
    const rows = isValidAxis(rawSizes.rows, trackCount.rows)
      ? normalizeAxis(rawSizes.rows)
      : undefined
    if (cols || rows) {
      sizes = { ...(cols ? { cols } : {}), ...(rows ? { rows } : {}) }
    }
  }

  return sizes ? { v: 1, layout, panes, focused, sizes } : { v: 1, layout, panes, focused }
}

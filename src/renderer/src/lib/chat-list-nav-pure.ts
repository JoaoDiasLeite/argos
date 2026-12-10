// Keyboard behaviour of the sidebar's chat list, as plain functions over the ids of the rows
// that are on screen right now (in the order they are drawn). The component only has to feed
// them the ids and move DOM focus to whatever they answer.

export type ChatRowAction =
  | { type: 'move'; key: 'ArrowDown' | 'ArrowUp' | 'Home' | 'End' }
  | { type: 'open' }
  | { type: 'rename' }
  | { type: 'delete' }

// What a key press on a focused row means. A key held with Ctrl, Alt or Meta belongs to
// something else (a global shortcut, the palette), and Shift+Delete is not "delete a chat".
export function chatRowAction(
  key: string,
  mods: { ctrl?: boolean; alt?: boolean; meta?: boolean; shift?: boolean } = {}
): ChatRowAction | null {
  if (mods.ctrl || mods.alt || mods.meta || mods.shift) return null
  switch (key) {
    case 'ArrowDown':
    case 'ArrowUp':
    case 'Home':
    case 'End':
      return { type: 'move', key }
    case 'Enter':
    case ' ':
      return { type: 'open' }
    case 'F2':
      return { type: 'rename' }
    case 'Delete':
      return { type: 'delete' }
    default:
      return null
  }
}

export type VisibleGroup = { key: string; ids: string[] }

// The ids of the rows the list draws, in order. A search flattens the list (every match, no
// groups); otherwise a collapsed group contributes nothing — except the one holding the
// active chat, which is always drawn open — and a group not yet expanded shows only its
// first `cap` rows.
export function visibleRowIds(opts: {
  searching: boolean
  flat: string[]
  groups: VisibleGroup[]
  collapsed: ReadonlySet<string>
  expanded: ReadonlySet<string>
  activeGroupKey: string | null
  cap: number
}): string[] {
  if (opts.searching) return [...opts.flat]
  const out: string[] = []
  for (const g of opts.groups) {
    if (opts.collapsed.has(g.key) && g.key !== opts.activeGroupKey) continue
    out.push(...(opts.expanded.has(g.key) ? g.ids : g.ids.slice(0, opts.cap)))
  }
  return out
}

// Where focus goes on an arrow, Home or End press. The ends do not wrap: pressing Down on
// the last chat stays on it. With nothing focused yet (or the focused row gone), Down and
// Home land on the first row and Up and End on the last.
export function navTarget(
  ids: string[],
  currentId: string | null,
  key: 'ArrowDown' | 'ArrowUp' | 'Home' | 'End'
): string | null {
  if (ids.length === 0) return null
  if (key === 'Home') return ids[0]
  if (key === 'End') return ids[ids.length - 1]
  const i = currentId === null ? -1 : ids.indexOf(currentId)
  if (i < 0) return key === 'ArrowDown' ? ids[0] : ids[ids.length - 1]
  return key === 'ArrowDown' ? ids[Math.min(i + 1, ids.length - 1)] : ids[Math.max(i - 1, 0)]
}

// The one row that is in the tab order (roving tabindex): the one that last had focus, else
// the open chat, else the first row. Always a row that is on screen, so the list is never
// left without a way in.
export function tabStopId(ids: string[], focusedId: string | null, activeId: string | null): string | null {
  if (focusedId !== null && ids.includes(focusedId)) return focusedId
  if (activeId !== null && ids.includes(activeId)) return activeId
  return ids[0] ?? null
}

// Where focus lands once a row is deleted: the row that takes its place (the next one), or
// the one above when it was the last, or nothing when it was the only row.
export function focusAfterRemoval(ids: string[], removedId: string): string | null {
  const i = ids.indexOf(removedId)
  if (i < 0) return null
  return ids[i + 1] ?? ids[i - 1] ?? null
}

// Deleting a chat that is working or waiting on you also kills its terminal, so that asks
// first; a chat sitting idle just goes.
export function deleteNeedsConfirm(running: boolean, attention: boolean): boolean {
  return running || attention
}

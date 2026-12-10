// The Planner's and the sprint board's own edits, kept pure so they can be tested: adding a
// task to a week, and handing a sprint item from one sprint to another.

/** The longest title a Planner task takes (the Companion's title field uses the same). */
export const TODO_TITLE_MAX = 500

/**
 * A title as it may be saved: one line, spaces collapsed, trimmed, not empty, at most
 * TODO_TITLE_MAX characters. Null for anything else (too long is refused, not cut).
 */
export function cleanPlannerTitle(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  // Control characters and line breaks (a pasted tab, a newline, and the line separators
  // \s matches) become one space: a title is one line.
  const title = raw.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim()
  if (!title || title.length > TODO_TITLE_MAX) return null
  return title
}

interface TaskLike {
  id: string
  title: string
  day: number | null
  done: boolean
  effort?: string | null
}

/**
 * The week with one more task, as the Planner's "add a task" makes it: not done, medium
 * effort, on `day` or in the backlog. Null for a title the Planner would not take or a day
 * that is not one.
 */
export function withPlannerTask<W extends { tasks: TaskLike[] }>(week: W, add: { title: string; day: number | null }, id: string): W | null {
  const title = cleanPlannerTitle(add.title)
  if (!title) return null
  if (add.day !== null && !(Number.isInteger(add.day) && add.day >= 0 && add.day <= 6)) return null
  const task: TaskLike = { id, title, day: add.day, done: false, effort: 'medium' }
  return { ...week, tasks: [...week.tasks, task] } as W
}

interface ItemLike {
  id: string
  completedAt?: number | null
  prevStatus?: unknown
}
interface SprintLike<I extends ItemLike> {
  id: string
  status: string
  items: I[]
  updatedAt: number
}

/**
 * One item handed from one sprint to another, as the sprint board's "move" makes it: gone
 * from the first, at the end of the second, starting over there like a carried item. Null
 * when it cannot be: the same sprint, either one completed (a closed record), or the item no
 * longer in the first.
 */
export function moveSprintItem<I extends ItemLike, S extends SprintLike<I>>(from: S, to: S, itemId: string, now: number): { from: S; to: S } | null {
  if (from.id === to.id || from.status === 'completed' || to.status === 'completed') return null
  const item = from.items.find((i) => i.id === itemId)
  if (!item) return null
  return {
    from: { ...from, items: from.items.filter((i) => i.id !== itemId), updatedAt: now },
    to: { ...to, items: [...to.items, { ...item, completedAt: null, prevStatus: null }], updatedAt: now }
  }
}

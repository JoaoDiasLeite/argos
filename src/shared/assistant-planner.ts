// What a Planner or sprint card of Argos, the assistant (labs), may hold, and the two edits
// a confirmed card makes, shared by main (which checks and runs them) and the Planner's own
// views (which run the same edits from their own controls). The model never writes any of
// this: it picks a day from the enum below or a position, the title comes from the user's
// own words (main), then from the user's own edit on the card.

import { cleanTodoTitle } from './assistant-todo'

/** Which day of this week's plan a task Argos proposes goes on, or none (the backlog). */
export const PLANNER_DAY_CHOICES = ['unscheduled', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'] as const
export type PlannerDayChoice = (typeof PLANNER_DAY_CHOICES)[number]

export const isPlannerDayChoice = (v: unknown): v is PlannerDayChoice =>
  typeof v === 'string' && (PLANNER_DAY_CHOICES as readonly string[]).includes(v)

/** The Planner's day index (0 = Monday … 6 = Sunday), or null for the backlog. */
export function plannerDayIndex(choice: PlannerDayChoice): number | null {
  const i = PLANNER_DAY_CHOICES.indexOf(choice)
  return i <= 0 ? null : i - 1
}

/** The choice for a Planner day index; anything else is the backlog. */
export function plannerDayChoice(index: number | null): PlannerDayChoice {
  return typeof index === 'number' && Number.isInteger(index) && index >= 0 && index <= 6 ? PLANNER_DAY_CHOICES[index + 1] : 'unscheduled'
}

/** A task title as it may be saved: the same rule as a todo's (one line, not empty, at most 500). */
export const cleanPlannerTitle = cleanTodoTitle

// ─── The edits ──────────────────────────────────────────────────────────────

interface TaskLike {
  id: string
  title: string
  day: number | null
  done: boolean
  effort?: string | null
}

/**
 * The week with one more task, as the Planner's own "add a task" makes it (PlannerView):
 * not done, medium effort, on `day` or in the backlog. Null for a title the Planner would
 * not take or a day that is not one.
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
 * One item handed from one sprint to another, as the sprint board's own "move" makes it
 * (SprintBoard): gone from the first, at the end of the second, starting over there like a
 * carried item. Null when it cannot be: the same sprint, either one completed (a closed
 * record), or the item no longer in the first.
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

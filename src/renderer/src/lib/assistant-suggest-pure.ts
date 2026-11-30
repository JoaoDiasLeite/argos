import type { AssistantGlance } from '../types'

// The suggested questions under Argos's line to ask. Fixed rules over the day's counts (the
// glance main computes): no model runs to pick them, and none carries a name, so what they
// show is safe on a shared screen. Each key has its fixed question in the dictionaries.

export type SuggestKey = 'waiting' | 'lastEnded' | 'running' | 'due' | 'today' | 'week'

/** How many chips at most. */
export const SUGGEST_MAX = 3

/** The Friday that closes the week (0 is Sunday). */
const WEEK_REVIEW_WEEKDAY = 5

export function suggest(g: Pick<AssistantGlance, 'waiting' | 'running' | 'endedRecently' | 'dueToday' | 'askedToday' | 'weekday'>): SuggestKey[] {
  const out: SuggestKey[] = []
  // Fixed priority: what needs the user first, then what just happened, then what is open.
  if (g.waiting > 0) out.push('waiting')
  if (g.endedRecently) out.push('lastEnded')
  if (g.running > 0) out.push('running')
  if (g.dueToday > 0) out.push('due')
  // A day nothing was asked yet: what was done so far. The week, on the day it closes.
  if (g.askedToday === 0) out.push('today')
  if (g.weekday === WEEK_REVIEW_WEEKDAY) out.push('week')
  // A quiet day still offers something.
  for (const k of ['today', 'week'] as const) if (out.length < 2 && !out.includes(k)) out.push(k)
  return out.slice(0, SUGGEST_MAX)
}

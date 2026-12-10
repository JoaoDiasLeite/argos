import type { DailyStandup, Sprint } from '../types'

export type StandupPatch = Partial<Omit<DailyStandup, 'date'>>

/**
 * The sprint with one day's standup written or updated, everything else as it is in the
 * sprint given. Generating a standup waits on a model for a while; its result must be put
 * on the sprint as it is when the answer arrives, not on the copy taken when it was asked
 * for, or the board edits made meanwhile would be written back to what they were.
 */
export function upsertStandup(sprint: Sprint, date: string, patch: StandupPatch, now: number): Sprint {
  const existing = sprint.standups.find((st) => st.date === date)
  const merged: DailyStandup = {
    ...(existing ?? { date, yesterday: '', today: '', blockers: '', updatedAt: 0 }),
    ...patch,
    date,
    updatedAt: now
  }
  const standups = existing
    ? sprint.standups.map((st) => (st.date === date ? merged : st))
    : [...sprint.standups, merged]
  return { ...sprint, standups }
}

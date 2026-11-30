import type { AssistantGlance } from '../types'

// The day's first line, said once per local day when the app opens on the assistant. Fixed
// text from the day's counts (no model, no names). The day it was last said is kept per
// viewer, in localStorage.

export const MORNING_STORAGE_KEY = 'argos.assistant.morning'

/** One part of the line: a dictionary key (a plural base when `n` is there) and its count. */
export type MorningPart =
  | {
      key:
        | 'app.assistant.morning.hello'
        | 'app.assistant.morning.helloAfternoon'
        | 'app.assistant.morning.helloEvening'
        | 'app.assistant.morning.nothing'
      n?: undefined
    }
  | { key: 'app.assistant.morning.waiting' | 'app.assistant.morning.ended' | 'app.assistant.morning.due'; n: number }

/** The greeting, then each count that is not zero; "nothing waits" when all are zero. */
/** The greeting for the local hour: morning until noon, afternoon until 19:00, then evening. */
type GreetingKey = 'app.assistant.morning.hello' | 'app.assistant.morning.helloAfternoon' | 'app.assistant.morning.helloEvening'

export function greetingKey(hour: number): GreetingKey {
  if (hour < 12) return 'app.assistant.morning.hello'
  if (hour < 19) return 'app.assistant.morning.helloAfternoon'
  return 'app.assistant.morning.helloEvening'
}

export function morningLine(
  g: Pick<AssistantGlance, 'waiting' | 'endedOvernight' | 'dueToday'>,
  hour: number = new Date().getHours()
): MorningPart[] {
  const parts: MorningPart[] = [{ key: greetingKey(hour) }]
  if (g.waiting > 0) parts.push({ key: 'app.assistant.morning.waiting', n: g.waiting })
  if (g.endedOvernight > 0) parts.push({ key: 'app.assistant.morning.ended', n: g.endedOvernight })
  if (g.dueToday > 0) parts.push({ key: 'app.assistant.morning.due', n: g.dueToday })
  if (parts.length === 1) parts.push({ key: 'app.assistant.morning.nothing' })
  return parts
}

/** Said once per day: not when the stored day is the day of the counts. */
export function morningDue(day: string, lastSaid: string | null): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(day) && lastSaid !== day
}

export function lastMorningSaid(): string | null {
  try {
    return localStorage.getItem(MORNING_STORAGE_KEY)
  } catch {
    return null
  }
}

export function markMorningSaid(day: string): void {
  try {
    localStorage.setItem(MORNING_STORAGE_KEY, day)
  } catch {
    // Without storage the line may come again on the next open: harmless.
  }
}

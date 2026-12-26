/** The bars of the usage chart: a value per day, or per week over a long range. */

export interface Bucket {
  key: string
  value: number
  from: string
  to: string
}

const pad2 = (n: number): string => String(n).padStart(2, '0')
export const ymd = (dt: Date): string => `${dt.getFullYear()}-${pad2(dt.getMonth() + 1)}-${pad2(dt.getDate())}`
export const dayDate = (d: string): Date => new Date(`${d}T00:00:00`)

const shifted = (dt: Date, days: number): Date => new Date(dt.getFullYear(), dt.getMonth(), dt.getDate() + days)

/** Whether a day is one of the last `days`, today included; null is all time. */
export function inRange(day: string, days: number | null, today = new Date()): boolean {
  return days === null || day >= ymd(shifted(today, -(days - 1)))
}

/**
 * A CONTINUOUS timeline (empty days at 0) over the range, clamped to the first active day;
 * past 92 days it goes by week, from Monday, to stay legible.
 */
export function bucketsFor(
  byDay: Map<string, number>,
  days: number | null,
  now = new Date()
): { buckets: Bucket[]; max: number; weekly: boolean; tickEvery: number } {
  const today = shifted(now, 0)
  const firstDay = [...byDay.keys()].sort()[0]
  const first = firstDay ? dayDate(firstDay) : today
  let start = days ? shifted(today, -(days - 1)) : first
  if (first > start) start = first
  if (start > today) start = today
  const spanDays = Math.round((today.getTime() - start.getTime()) / 86_400_000) + 1
  const weekly = spanDays > 92
  const step = weekly ? 7 : 1
  if (weekly) start = shifted(start, -((start.getDay() + 6) % 7))

  const buckets: Bucket[] = []
  for (let cur = start; cur <= today; cur = shifted(cur, step)) {
    let value = 0
    for (let i = 0; i < step; i++) value += byDay.get(ymd(shifted(cur, i))) ?? 0
    buckets.push({ key: ymd(cur), value, from: ymd(cur), to: ymd(shifted(cur, step - 1)) })
  }
  return {
    buckets,
    max: Math.max(...buckets.map((b) => b.value), 0.0001),
    weekly,
    tickEvery: Math.max(1, Math.ceil(buckets.length / 8))
  }
}

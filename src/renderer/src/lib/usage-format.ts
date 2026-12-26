import type { TFunction } from '../../../shared/i18n'

/** Day and time formatting stays British English unless the user picked another language. */
export const dateLocale = (locale: string | undefined): string => locale ?? 'en-GB'

export function relTime(t: TFunction, locale: string | undefined, ts: number): string {
  const m = Math.floor((Date.now() - ts) / 60000)
  if (m < 1) return t('usage.rel.justNow')
  if (m < 60) return t('usage.rel.minutes', { n: m })
  const h = Math.floor(m / 60)
  if (h < 24) return t('usage.rel.hours', { n: h })
  return new Date(ts).toLocaleString(locale)
}

/**
 * A moment as its time, with the day when it is not today: a weekday inside the coming
 * week, a date past that (a 30-day window's "Mon" would not say which Monday).
 */
export function clockOf(locale: string | undefined, ms: number, now: number): { time: string; day?: string } {
  const loc = dateLocale(locale)
  const d = new Date(ms)
  const time = d.toLocaleTimeString(loc, { hour: '2-digit', minute: '2-digit' })
  if (d.toDateString() === new Date(now).toDateString()) return { time }
  const near = Math.abs(ms - now) < 6 * 86400_000
  return { time, day: d.toLocaleDateString(loc, near ? { weekday: 'short' } : { day: 'numeric', month: 'short' }) }
}

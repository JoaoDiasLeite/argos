/** Formatting and thresholds for the Status pane. Pure, so they are tested without a DOM. */

export type StatusTone = '' | 'warn' | 'alert'

/** Where a meter or the load turns to a warning. Disks use the same 80 % (remote-status-pure). */
export const USAGE_WARN_PERCENT = 80
export const LOAD_WARN_PER_CPU = 0.7

/** kB (1024 bytes, as /proc and df give them) in binary units: whole numbers below a GiB,
 *  one decimal from there up. */
export function formatKb(kb: number): string {
  if (!Number.isFinite(kb) || kb < 0) return '0 KiB'
  if (kb < 1024) return `${Math.round(kb)} KiB`
  const mib = kb / 1024
  if (mib < 1024) return `${Math.round(mib)} MiB`
  const gib = mib / 1024
  if (gib < 1024) return `${gib.toFixed(1)} GiB`
  return `${(gib / 1024).toFixed(1)} TiB`
}

/** "12 d 4 h", "4 h 12 min", "8 min"; under a minute, "< 1 min". */
export function formatUptime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 60) return '< 1 min'
  const minutes = Math.floor(seconds / 60)
  const days = Math.floor(minutes / 1440)
  const hours = Math.floor((minutes % 1440) / 60)
  const mins = minutes % 60
  if (days > 0) return `${days} d ${hours} h`
  if (hours > 0) return `${hours} h ${mins} min`
  return `${mins} min`
}

/** The 1-minute load against the CPU count: warn from 0.7 per CPU, alert from 1. With no
 *  count there is nothing to compare against, so no colour. */
export function loadTone(load: number, cpus: number | null): StatusTone {
  if (cpus === null || cpus <= 0) return ''
  const per = load / cpus
  if (per >= 1) return 'alert'
  if (per >= LOAD_WARN_PER_CPU) return 'warn'
  return ''
}

/** Percent of a total, clamped to 0..100 (a meter never overflows its track). */
export function percentOf(part: number, total: number): number {
  if (!(total > 0)) return 0
  return Math.min(100, Math.max(0, (part / total) * 100))
}

/** A memory or swap meter: warn from 80 % used, alert from 90 %. */
export function usageTone(percent: number): StatusTone {
  if (percent >= 90) return 'alert'
  if (percent >= USAGE_WARN_PERCENT) return 'warn'
  return ''
}

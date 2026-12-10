/**
 * Whether two reads of the live-sessions registry say the same thing: same rows, in the
 * same order, every field equal. The registry is polled every few seconds and nearly every
 * read repeats the last one; keeping the old list then saves a render of the whole window.
 * Rows are compared field by field (one level deep), so a field the registry adds later
 * counts without this having to learn its name.
 */
export function sameLiveSessions<T extends object>(a: readonly T[], b: readonly T[]): boolean {
  if (a === b) return true
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) {
    const x = a[i] as Record<string, unknown>
    const y = b[i] as Record<string, unknown>
    const keys = Object.keys(x)
    if (keys.length !== Object.keys(y).length) return false
    for (const k of keys) if (x[k] !== y[k]) return false
  }
  return true
}

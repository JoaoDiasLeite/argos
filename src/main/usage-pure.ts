/**
 * Pure helpers for the usage report (claude-data.ts `getUsage`): whether a stored report
 * can still be shown, and a guard so only one full transcript sweep runs at a time.
 */

export interface StoredUsage<T> {
  report: T
  at: number
  v?: number | string
}

/** A stored report is reusable when it was built by the current computation and is within the TTL. */
export function isUsageCacheFresh(
  cached: StoredUsage<unknown> | null | undefined,
  now: number,
  ttlMs: number,
  version: number | string
): boolean {
  return !!cached && cached.v === version && now - cached.at < ttlMs
}

/**
 * Single-flight for one job: while a run is in progress every caller gets that same promise,
 * so a second request (a re-opened view, a double click) joins it instead of starting another
 * sweep. The slot is released when the run settles, success or failure, so the next call
 * after that starts fresh.
 */
export class InFlight<T> {
  private current: Promise<T> | null = null

  run(job: () => Promise<T>): Promise<T> {
    if (this.current) return this.current
    const p = Promise.resolve()
      .then(job)
      .finally(() => {
        if (this.current === p) this.current = null
      })
    this.current = p
    return p
  }

  /**
   * Let the next caller start a fresh run instead of joining the one in progress. For
   * when the data changed under that run: it keeps going for whoever already holds it,
   * but nobody new is handed an answer read before the change.
   */
  invalidate(): void {
    this.current = null
  }
}

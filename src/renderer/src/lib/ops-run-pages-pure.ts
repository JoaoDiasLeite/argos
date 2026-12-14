import type { OpsRunListItem, OpsRunsCursor } from '../types'

/** The history as loaded so far: every page read, and where the next one starts. */
export interface OpsRunPages {
  ok: true
  runs: OpsRunListItem[]
  /** Absent once the ledger has nothing older. */
  next?: OpsRunsCursor
}

/**
 * An older page added after the runs already shown. A run that started on the cursor's day
 * after the first page was read can come back on the next one: it is kept once, as first
 * seen. The next cursor is always the new page's, so the end of the ledger is reached.
 */
export function appendRunPage(prev: OpsRunPages, page: { runs: OpsRunListItem[]; next?: OpsRunsCursor }): OpsRunPages {
  const seen = new Set(prev.runs.map((r) => r.runId))
  const runs = [...prev.runs, ...page.runs.filter((r) => !seen.has(r.runId))]
  return { ok: true, runs, ...(page.next ? { next: page.next } : {}) }
}

/**
 * Run an async job one pass at a time. A request that arrives while a pass is running is
 * not run in parallel and not dropped: it is remembered, and exactly one more pass runs
 * once the current one ends, so the last change before the request is always seen.
 * Any number of requests during a pass collapse into that one follow-up.
 */
export function singleFlight(job: () => Promise<void>): () => Promise<void> {
  let running = false
  let pending = false
  return async function request(): Promise<void> {
    if (running) {
      pending = true
      return
    }
    running = true
    try {
      do {
        pending = false
        try {
          await job()
        } catch {
          // A failed pass must not wedge the guard; the next request starts clean.
        }
      } while (pending)
    } finally {
      running = false
    }
  }
}

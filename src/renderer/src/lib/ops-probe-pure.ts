/**
 * When the Interventions start screen may log in to a server to paint its status dot.
 * Each probe is a full authenticated SSH login on a client server, so none runs on its own:
 * only choosing a server or pressing its Check button asks for one, a recent answer is
 * reused, and few run at once. Pure, so the rules are tested without a server.
 */

/** idle: never checked, the neutral grey dot. */
export type ProbeState = 'idle' | 'checking' | 'ok' | 'error'
export interface ProbeEntry {
  state: ProbeState
  /** When the last answer arrived (ms); unset until one has. */
  at?: number
}
/** select: the operator chose the server; check: the operator pressed its Check button. */
export type ProbeReason = 'select' | 'check'

/** A good answer is reused for this long, so reselecting a server does not log in again. */
export const PROBE_OK_TTL_MS = 60_000
/** A failed answer is reused for less, so a fix (VPN up, key added) can be retried soon. */
export const PROBE_FAIL_TTL_MS = 10_000
/** At most this many logins at once, however fast servers are chosen. */
export const PROBE_MAX_CONCURRENT = 3

/** Whether a probe should start now. Never while one is queued or running for the server
 *  (that would be a second login for it); a Check press always asks again; a selection only
 *  when there is no answer or the answer has outlived its TTL. */
export function shouldProbe(now: number, cached: ProbeEntry | undefined, reason: ProbeReason): boolean {
  if (cached?.state === 'checking') return false
  if (reason === 'check') return true
  if (!cached || cached.at === undefined || (cached.state !== 'ok' && cached.state !== 'error')) return true
  const ttl = cached.state === 'ok' ? PROBE_OK_TTL_MS : PROBE_FAIL_TTL_MS
  return now - cached.at >= ttl
}

export type ProbeEvent = { type: 'start' } | { type: 'done'; ok: boolean; now: number }

/** idle/ok/error → checking → ok/error. A result with nothing checking is ignored. */
export function nextProbe(entry: ProbeEntry | undefined, ev: ProbeEvent): ProbeEntry {
  if (ev.type === 'start') return { state: 'checking', ...(entry?.at !== undefined ? { at: entry.at } : {}) }
  if (entry?.state !== 'checking') return entry ?? { state: 'idle' }
  return { state: ev.ok ? 'ok' : 'error', at: ev.now }
}

/** From the queue, the servers to start now (respecting the cap and skipping any already
 *  running) and what stays queued. */
export function takeProbes(
  queue: readonly string[],
  running: ReadonlySet<string>,
  cap: number = PROBE_MAX_CONCURRENT
): { start: string[]; rest: string[] } {
  const start: string[] = []
  const rest: string[] = []
  const seen = new Set(running)
  for (const id of queue) {
    if (seen.has(id)) continue
    if (running.size + start.length < cap) {
      start.push(id)
      seen.add(id)
    } else if (!rest.includes(id)) rest.push(id)
  }
  return { start, rest }
}

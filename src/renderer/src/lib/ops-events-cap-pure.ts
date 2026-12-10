import type { OpsLiveEvent } from '../types'

/** Above this many events a session's buffer is trimmed, down to KEEP_EVENTS. The gap means
 *  the O(n) trim runs once per ~1000 events rather than on every one. */
export const MAX_OPS_EVENTS = 4000
export const KEEP_EVENTS = 3000

const ALWAYS_KEPT = /^(run\.start|run\.end|plan\.|host\.)/

/**
 * Trims one session's event buffer, oldest first, once it passes `max`.
 *
 * What the timeline still needs is never dropped: a run's start and end, plan and host
 * decisions, and anything still waiting on the operator (a tool call that was asked but not
 * answered, or has started but not finished, and an operator question not yet answered).
 * Everything else is history the ledger still holds. If those alone exceed the target, they
 * all stay.
 */
export function trimOpsEvents(
  events: OpsLiveEvent[],
  max = MAX_OPS_EVENTS,
  keep = KEEP_EVENTS
): OpsLiveEvent[] {
  if (events.length <= max) return events

  const openCalls = new Set<string>()
  const openAsks = new Set<string>()
  for (const ev of events) {
    const e = ev.line?.event
    if (!e) continue
    const call = `${e.runId}|${e.callId ?? ''}`
    switch (e.kind) {
      case 'call.asked':
      case 'call.started':
        if (e.callId) openCalls.add(call)
        break
      case 'call.answered':
        // A denied or stopped call never starts, so an answer other than allow closes it.
        if (e.callId && e.answer !== 'allow') openCalls.delete(call)
        break
      case 'call.finished':
        if (e.callId) openCalls.delete(call)
        break
      case 'operator.asked':
        if (typeof e.askId === 'string') openAsks.add(`${e.runId}|${e.askId}`)
        break
      case 'operator.answered':
        if (typeof e.askId === 'string') openAsks.delete(`${e.runId}|${e.askId}`)
        break
    }
  }

  const protectedEvent = (ev: OpsLiveEvent): boolean => {
    const e = ev.line?.event
    if (!e) return false
    if (typeof e.kind === 'string' && ALWAYS_KEPT.test(e.kind)) return true
    if (e.callId && openCalls.has(`${e.runId}|${e.callId}`)) return true
    if (typeof e.askId === 'string' && openAsks.has(`${e.runId}|${e.askId}`)) return true
    return false
  }

  let toDrop = events.length - keep
  const out: OpsLiveEvent[] = []
  for (const ev of events) {
    if (toDrop > 0 && !protectedEvent(ev)) {
      toDrop--
      continue
    }
    out.push(ev)
  }
  return out
}

import type { OpsIntervention, OpsLiveIntervention } from '../types'
import { OPS_TERMINAL_PREFIX, opsTerminalIdFor } from './ops-terminal'

/**
 * Which interventions are running, for the rail's indicator. An intervention is an ops
 * terminal whose pty outlives the workspace view, so the set is kept by App: the workspace
 * says a terminal came up, and App hears every terminal's exit itself, because by then the
 * workspace may not be mounted.
 *
 * Both updates hand back the same set when nothing changes, so a state setter given them
 * does not re-render the app for a chat's terminal exiting.
 */

export type OpsRunningSet = ReadonlySet<string>

export const isOpsTerminalId = (id: string): boolean => id.startsWith(OPS_TERMINAL_PREFIX)

/** `running` plus `id`, if it is an ops terminal. */
export function markOpsRunning(running: OpsRunningSet, id: string): OpsRunningSet {
  if (!isOpsTerminalId(id) || running.has(id)) return running
  return new Set(running).add(id)
}

/** `running` without `id`. */
export function markOpsEnded(running: OpsRunningSet, id: string): OpsRunningSet {
  if (!running.has(id)) return running
  const next = new Set(running)
  next.delete(id)
  return next
}

export interface OpsRunningSummary {
  count: number
  /** A running intervention has an approval waiting on the operator. */
  needsYou: boolean
}

/** What the rail shows: how many are running, and whether any is waiting on a decision. */
export function summarizeOpsRunning(
  running: OpsRunningSet,
  approvals: readonly { appSessionId: string; ops?: unknown }[]
): OpsRunningSummary {
  return {
    count: running.size,
    needsYou: approvals.some((a) => a.ops !== undefined && running.has(a.appSessionId))
  }
}

/**
 * The interventions main still runs that this window can reopen after a reload. Left out:
 * one whose end this window heard after it asked (`endedSince`: its exit, or the operator
 * closing it), and one whose intervention no longer names its terminal (main keeps the
 * intervention as it checked it, trimmed), since its workspace would open another terminal
 * and its prompts would not reach it.
 */
export function restorableOps(live: readonly OpsLiveIntervention[], endedSince: ReadonlySet<string>): OpsLiveIntervention[] {
  return live.filter(
    (l) => isOpsTerminalId(l.terminalId) && !endedSince.has(l.terminalId) && opsTerminalIdFor(l.intervention) === l.terminalId
  )
}

/** `open` plus each restorable intervention it does not hold yet (by terminal), after it;
 *  one already open stays as it is. The same array when nothing is added. */
export function restoreOpsOpen(open: OpsIntervention[], restorable: readonly OpsLiveIntervention[]): OpsIntervention[] {
  const have = new Set(open.map(opsTerminalIdFor))
  const added = restorable.filter((l) => !have.has(l.terminalId) && have.add(l.terminalId)).map((l) => l.intervention)
  return added.length ? [...open, ...added] : open
}

/** `running` plus every restorable intervention's terminal. */
export function restoreOpsRunning(running: OpsRunningSet, restorable: readonly OpsLiveIntervention[]): OpsRunningSet {
  return restorable.reduce((set, l) => markOpsRunning(set, l.terminalId), running)
}

/**
 * Whether a workspace that found its terminal alive after a reload may reattach to it: main
 * still runs that terminal's intervention, and asking for its session again handed back
 * that same run. Anything else (no live run, a refusal, a run opened anew) is not a
 * reattach, and the old terminal is ended as before.
 */
export function reattachesLiveRun<R extends { ok: true; runId: string } | { ok: false }>(
  live: { runId: string } | undefined,
  res: R
): res is Extract<R, { ok: true }> {
  const r = res as { ok: boolean; runId?: string }
  return !!live && r.ok && r.runId === live.runId
}

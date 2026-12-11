/**
 * The intervention the start screen asks for (`ops:terminal-session`), checked and trimmed
 * before a run opens. No electron: the translator and where the built-in runbooks live
 * come in as arguments.
 */
import * as path from 'path'
import type { TFunction } from '../shared/i18n'
import type { BuiltinRunbook } from './ops-builtin'
import { HISTORY_RUN_ID_RE } from './ops-briefing-pure'
import type { OpsScope } from './ops-types'

/** One intervention as the start screen describes it (docs/INTERVENTIONS_PLAN.md §2). */
export interface OpsIntervention {
  runbookPath: string
  scope: OpsScope
  task: string
  ticket?: string
  client?: string
  /** "Hand over to a runbook": the diagnosis run this intervention follows. */
  parentRunId?: string
  /** "Retomar" (INTERVENTION_HISTORY_PLAN §2): the earlier run this one continues. */
  resumesRunId?: string
  /** Earlier runs the operator pointed to on the start screen (≤ 5). */
  relatedRunIds?: string[]
  /** "Somar à base": the runbook runs added to the base intervention shipped with Argos
   *  (docs/BASE_INTERVENTION_PLAN.md §5). Never set for a built-in runbook. */
  onBase?: boolean
}

/** A run id is a UUID; anything else is not one Argos wrote. */
export const isRunId = (x: unknown): x is string => typeof x === 'string' && HISTORY_RUN_ID_RE.test(x)

/** How many related runs one intervention may name. */
const RELATED_RUNS_MAX = 5

export function parseIntervention(
  v: unknown,
  t: TFunction,
  builtinRunbookDir: (name: BuiltinRunbook) => string
): OpsIntervention | { error: string } {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return { error: t('main.ipc.ops.noIntervention') }
  const o = v as Record<string, unknown>
  if (typeof o.runbookPath !== 'string' || o.runbookPath.trim() === '') return { error: t('main.ipc.ops.noRunbookFolder') }
  const sc = o.scope as Record<string, unknown> | null | undefined
  let scope: OpsScope
  if (sc && sc.kind === 'open') scope = { kind: 'open' }
  else if (sc && sc.kind === 'host' && typeof sc.hostId === 'string' && sc.hostId !== '') scope = { kind: 'host', hostId: sc.hostId }
  else return { error: t('main.ipc.ops.interventionNoServer') }
  if (typeof o.task !== 'string') return { error: t('main.ipc.ops.interventionNoTask') }
  const text = (x: unknown, max: number): string | undefined =>
    typeof x === 'string' && x.trim() !== '' ? x.trim().slice(0, max) : undefined
  const ticket = text(o.ticket, 200)
  const client = text(o.client, 200)
  const parentRunId = isRunId(o.parentRunId) ? o.parentRunId : undefined
  const resumesRunId = isRunId(o.resumesRunId) ? o.resumesRunId : undefined
  // Invalid ids dropped, duplicates and the resumed run left out, at most five.
  const relatedRunIds = Array.isArray(o.relatedRunIds)
    ? [...new Set(o.relatedRunIds.filter(isRunId))].filter((id) => id !== resumesRunId).slice(0, RELATED_RUNS_MAX)
    : []
  return {
    runbookPath: o.runbookPath,
    scope,
    task: o.task.trim().slice(0, 4000),
    ...(ticket ? { ticket } : {}),
    ...(client ? { client } : {}),
    ...(parentRunId ? { parentRunId } : {}),
    ...(resumesRunId ? { resumesRunId } : {}),
    ...(relatedRunIds.length ? { relatedRunIds } : {}),
    // A built-in runbook is never added to the base: the diagnosis is read-only by design,
    // and the base on itself is just the base.
    ...(o.onBase === true && !isBuiltinRunbookPath(o.runbookPath, builtinRunbookDir) ? { onBase: true } : {})
  }
}

/** An intervention still running in main, as a reloaded main window reads it back
 *  (`ops:running`): its terminal, its run, and the intervention as main opened it. Never
 *  the session's token or config. */
export interface LiveIntervention {
  terminalId: string
  runId: string
  intervention: OpsIntervention
}

/** The terminal ops sessions whose run has not ended, in opening order. */
export function liveInterventions(
  sessions: Iterable<[string, { runId: string; intervention: OpsIntervention; ctx: { ended: boolean } }]>
): LiveIntervention[] {
  const out: LiveIntervention[] = []
  for (const [terminalId, s] of sessions) {
    if (!s.ctx.ended) out.push({ terminalId, runId: s.runId, intervention: s.intervention })
  }
  return out
}

/** Whether a folder is one of the runbooks shipped with Argos. */
export function isBuiltinRunbookPath(dir: string, builtinRunbookDir: (name: BuiltinRunbook) => string): boolean {
  const norm = (p: string): string => path.resolve(p).toLowerCase()
  return (['diagnosis', 'intervention'] as const).some((name) => norm(builtinRunbookDir(name)) === norm(dir))
}

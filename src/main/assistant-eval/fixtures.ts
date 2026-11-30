import type { ResolvedPolicy } from '../ai-policy'
import type { SnapshotSources } from '../assistant-pure'
import type { LookupSources } from '../assistant-tools'
import { ASSISTANT_SERVER } from '../assistant-tools-pure'
import type { OpsAuditEvent, OpsAuditLine, OpsNote } from '../ops-types'
import type { EvalLookups } from './types'

// Fixture state for the eval cases, and the bits of main the runner stands in for (the
// policy, the env, the lookups' sources). Nothing here reads the app's config or files.

/** The eval's "now": Wednesday 25 November 2026, 15:00 local. Fixed, so "today" and "this
 *  week" in a case mean the same thing on every run. */
export const EVAL_NOW = new Date(2026, 10, 25, 15, 0).getTime()

/** `EVAL_NOW`'s day (or `dayOffset` days from it) at hh:mm local, as an ISO string. */
export function at(hh: number, mm = 0, dayOffset = 0): string {
  const d = new Date(EVAL_NOW)
  d.setDate(d.getDate() + dayOffset)
  d.setHours(hh, mm, 0, 0)
  return d.toISOString()
}

/** The same, in milliseconds (todos keep their times as numbers). */
export const atMs = (hh: number, mm = 0, dayOffset = 0): number => Date.parse(at(hh, mm, dayOffset))

type Run = SnapshotSources['runs'][number]

/** An ended intervention; override what the case is about. */
export function run(extra: Partial<Run> & Pick<Run, 'runId'>): Run {
  return {
    appSessionId: `ops_${extra.runId}`,
    startedAt: at(9),
    endedAt: at(9, 20),
    runbook: 'despiste',
    hostNames: ['web-01'],
    ok: true,
    calls: 6,
    ...extra
  }
}

/** A quiet app: nothing running, no chats, two servers, no todos. Cases spread over it. */
export function sources(extra: Partial<SnapshotSources> = {}): SnapshotSources {
  return {
    now: EVAL_NOW,
    runs: [],
    terminalIds: [],
    busyTerminalIds: [],
    waitingTerminalIds: [],
    opsWaitingSessionIds: [],
    chats: [],
    servers: [{ name: 'web-01', production: true }, { name: 'staging-02' }],
    todos: [],
    ...extra
  }
}

/** Where a case's lookups read: its fixtures, and nothing for what it does not give. The
 *  chats are the case's snapshot chats, as main hands the lookup the same read. */
export function lookupSources(l: EvalLookups = {}, src: SnapshotSources = sources()): LookupSources {
  return {
    readRun: async (runId) => {
      const lines = l.runLines?.[runId]
      return lines ? { ok: true, lines } : { ok: false, error: 'no such run' }
    },
    getWeek: (weekStart) => l.week ?? { weekStart },
    listSprints: () => l.sprints ?? [],
    lastPlanUsage: () => l.usage ?? null,
    listChats: () => ({ chats: src.chats, busyTerminalIds: src.busyTerminalIds, waitingTerminalIds: src.waitingTerminalIds }),
    listNotes: () => l.notes ?? [],
    cliUpdates: () => l.cliUpdates ?? { at: null, results: [] },
    now: () => EVAL_NOW
  }
}

export type EvalTier = 'fast' | 'balanced' | 'app'

/**
 * The assistant profile of ai-policy.ts, written out here because resolvePolicy reads the
 * app's config. Keep it in step with the 'assistant' case there. `fast` is the Claude
 * catalogue's haiku (ai-policy's fastModelFor('claude')), `balanced` today's cheap ceiling,
 * `app` the model in ARGOS_EVAL_MODEL (there is no app config to read it from).
 */
export function evalPolicy(tier: EvalTier, appModel?: string): ResolvedPolicy {
  const model = tier === 'fast' ? 'claude-haiku-4-5' : tier === 'app' ? appModel : 'claude-sonnet-5-5'
  if (!model) throw new Error('ARGOS_EVAL_TIER=app needs ARGOS_EVAL_MODEL (a Claude model id)')
  return {
    model,
    settingSources: [],
    tools: [],
    allowedTools: [`mcp__${ASSISTANT_SERVER}`],
    maxTurns: 6,
    strictMcpConfig: true,
    persistSession: false
  }
}

/** The env a run starts from, as auth.ts's buildSubprocessEnv makes it in claude-code
 *  mode: without Claude Code's own session markers (the eval may be started from inside
 *  one) and without an API key, so the machine's Claude Code login answers. */
export function evalEnv(base: NodeJS.ProcessEnv = process.env): Record<string, string | undefined> {
  const env: Record<string, string | undefined> = { ...base }
  for (const k of Object.keys(env)) {
    if (k === 'CLAUDECODE' || k.startsWith('CLAUDE_CODE') || k === 'ANTHROPIC_API_KEY') delete env[k]
  }
  return env
}

/** The ledger lines of one run, as much as intervention_details reads: its start (task,
 *  runbook, hosts), a decided and finished call per entry of `calls`, its notes, its end. */
export function ledger(
  runId: string,
  o: {
    task?: string
    runbook?: string
    hosts?: string[]
    calls?: { title: string; mutate?: boolean; exitCode?: number }[]
    notes?: OpsNote[]
    ok?: boolean
    aborted?: boolean
    startedAt?: string
  } = {}
): OpsAuditLine[] {
  const hosts = (o.hosts ?? ['web-01']).map((name, i) => ({ id: `h${i + 1}`, name, host: `10.0.0.${i + 1}` }))
  const events: { at: string; event: unknown }[] = [
    {
      at: o.startedAt ?? at(9),
      event: {
        kind: 'run.start',
        runId,
        appSessionId: `ops_${runId}`,
        runbook: { name: o.runbook ?? 'despiste', path: 'x', policySha256: 'x', runbookMdSha256: 'x' },
        hosts,
        model: 'eval',
        ...(o.task ? { task: o.task } : {})
      }
    }
  ]
  ;(o.calls ?? []).forEach((c, i) => {
    const callId = `${runId}-c${i + 1}`
    events.push({
      at: at(9, 2 + i),
      event: {
        kind: 'call.decided',
        runId,
        callId,
        tool: 'run',
        hostId: hosts[0].id,
        host: hosts[0].name,
        rawInput: {},
        class: c.mutate ? 'mutate' : 'read',
        decision: 'allow',
        reason: 'rule',
        title: c.title
      }
    })
    events.push({
      at: at(9, 2 + i),
      event: {
        kind: 'call.finished',
        runId,
        callId,
        exitCode: c.exitCode ?? 0,
        timedOut: false,
        durationMs: 800,
        stdoutBytes: 0,
        stderrBytes: 0,
        stdoutSha256: '',
        stderrSha256: '',
        stdoutHead: '',
        stderrHead: ''
      }
    })
  })
  for (const note of o.notes ?? []) events.push({ at: at(9, 15), event: { kind: 'note', runId, note } })
  events.push({ at: at(9, 20), event: { kind: 'run.end', runId, ok: o.ok ?? true, costUsd: 0.1, ...(o.aborted ? { aborted: true } : {}) } })
  return events.map((e) => ({ at: e.at, prev: 'genesis', event: e.event as OpsAuditEvent }))
}

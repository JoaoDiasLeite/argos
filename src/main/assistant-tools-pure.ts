// What Argos, the assistant (labs), may look up beyond its snapshot: one intervention in
// detail, the week's plan, the sprints, and how much of the plan's usage is spent. Pure:
// each function takes what main read and returns what the model is shown.
//
// Like the snapshot, each is an allowlist, field by field. A lookup widens what the model
// sees, so what it leaves out is the point: no command line, no output, no path, no host
// address, no URL, no account name, and nothing written by a third party (a forge's issue
// text). A lookup only ever reads what Argos already holds; none of them reaches a server.

import { clip, stamp } from './assistant-pure'

const TITLE_MAX = 160
const NOTE_MAX = 500
const SUMMARY_MAX = 1500
const CALLS_MAX = 30
const NOTES_MAX = 20
const TASKS_MAX = 60
const ITEMS_MAX = 60

/** The lookups, by the name the model calls them. */
export const ASSISTANT_TOOLS = ['intervention_details', 'week_plan', 'sprints', 'plan_usage'] as const
export type AssistantToolName = (typeof ASSISTANT_TOOLS)[number]

/** The MCP server's name, and so the prefix of every tool the run may hold. */
export const ASSISTANT_SERVER = 'argos'
export const assistantToolId = (name: AssistantToolName): string => `mcp__${ASSISTANT_SERVER}__${name}`

/** Every lookup's id as the engine reports it: what a run may hold unless told otherwise. */
export const ASSISTANT_TOOL_IDS: ReadonlySet<string> = new Set<string>(ASSISTANT_TOOLS.map(assistantToolId))

/**
 * The tools a run was started with that are not Argos's own lookups. Anything here means
 * the run could do more than look things up, and it runs with permissions bypassed, so
 * the caller stops it: this check, not the prompt, is what makes "it cannot act" true.
 * `allowed` widens or narrows the set a run may hold; it defaults to the lookups.
 */
export function foreignTools(tools: readonly string[], allowed?: ReadonlySet<string>): string[] {
  const own = allowed ?? ASSISTANT_TOOL_IDS
  return tools.filter((t) => !own.has(t))
}

/** The short name of one of Argos's tools as the engine reports it, or null. */
export function toolNameOf(id: string): AssistantToolName | null {
  const prefix = `mcp__${ASSISTANT_SERVER}__`
  if (!id.startsWith(prefix)) return null
  const name = id.slice(prefix.length)
  return (ASSISTANT_TOOLS as readonly string[]).includes(name) ? (name as AssistantToolName) : null
}

// ─── One intervention ───────────────────────────────────────────────────────

/** A run as the ledger sums it up, as far as this reads it. */
export interface RunSource {
  startedAt: string
  endedAt?: string
  runbook: { name?: unknown }
  hosts: readonly { id: string; name: string }[]
  task?: unknown
  planDecision?: 'approved' | 'rejected'
  planSteps?: readonly { title?: unknown; skipped?: boolean }[]
  calls: readonly {
    hostId: string
    tool: string
    class: string
    decision: string
    title?: unknown
    rule?: unknown
    answer?: string
    exitCode?: number | null
    timedOut?: boolean
    durationMs?: number
  }[]
  ok?: boolean
  aborted?: boolean
}

/** A `note` event's note, as logged. */
export interface NoteSource {
  kind?: unknown
  text?: unknown
  id?: unknown
  status?: unknown
  at?: unknown
  when?: unknown
}

export interface RunDetails {
  servers: string[]
  runbook: string
  started: string
  ended?: string
  status: 'not ended' | 'finished' | 'failed' | 'stopped'
  task?: string
  plan?: { decision: 'approved' | 'rejected'; steps: string[] }
  commands: {
    what: string
    server?: string
    kind: 'read' | 'change'
    /** 'ran', or why it did not. */
    outcome: 'ran' | 'failed' | 'timed out' | 'denied' | 'not run'
    exitCode?: number
    seconds?: number
  }[]
  commandsNotShown?: number
  summary?: string
  hypotheses: { text: string; status: string }[]
  findings: string[]
  timeline: { at?: string; text: string }[]
  recommended: { text: string; when?: string }[]
}

/**
 * One intervention in detail. A command is named by its rule's title (what the runbook
 * calls it), never by its argv, and its output is not here at all; a note's `evidence`,
 * which may quote output, is left out for the same reason.
 */
export function runDetails(run: RunSource, notes: readonly NoteSource[]): RunDetails {
  const hostName = new Map(run.hosts.map((h) => [h.id, clip(h.name, 80)]))
  const started = Date.parse(run.startedAt)
  const ended = run.endedAt ? Date.parse(run.endedAt) : NaN
  const out: RunDetails = {
    servers: run.hosts.map((h) => clip(h.name, 80)).filter((n): n is string => !!n),
    runbook: clip(run.runbook.name, 80) ?? '?',
    started: Number.isFinite(started) ? stamp(started) : '?',
    status: !run.endedAt ? 'not ended' : run.aborted ? 'stopped' : run.ok === true ? 'finished' : 'failed',
    commands: [],
    hypotheses: [],
    findings: [],
    timeline: [],
    recommended: []
  }
  if (Number.isFinite(ended)) out.ended = stamp(ended)
  const task = clip(run.task, 300)
  if (task) out.task = task
  if (run.planDecision) {
    out.plan = {
      decision: run.planDecision,
      steps: (run.planSteps ?? [])
        .filter((s) => !s.skipped)
        .map((s) => clip(s.title, TITLE_MAX))
        .filter((s): s is string => !!s)
        .slice(0, CALLS_MAX)
    }
  }

  for (const c of run.calls.slice(0, CALLS_MAX)) {
    const ran = typeof c.durationMs === 'number' || c.exitCode !== undefined
    const outcome: RunDetails['commands'][number]['outcome'] =
      c.decision === 'deny' || c.answer === 'deny' || c.answer === 'stop'
        ? 'denied'
        : c.timedOut
          ? 'timed out'
          : !ran
            ? 'not run'
            : c.exitCode === 0
              ? 'ran'
              : 'failed'
    const item: RunDetails['commands'][number] = {
      // The runbook's own name for it; a call with no rule says only what kind of call it was.
      what: clip(c.title, TITLE_MAX) ?? clip(c.rule, TITLE_MAX) ?? `(${clip(c.tool, 20) ?? 'call'})`,
      kind: c.class === 'mutate' ? 'change' : 'read',
      outcome
    }
    const server = hostName.get(c.hostId)
    if (server) item.server = server
    if (typeof c.exitCode === 'number') item.exitCode = c.exitCode
    if (typeof c.durationMs === 'number') item.seconds = Math.round(c.durationMs / 100) / 10
    out.commands.push(item)
  }
  if (run.calls.length > CALLS_MAX) out.commandsNotShown = run.calls.length - CALLS_MAX

  // A later hypothesis note with the same id replaces its status; a later summary replaces
  // the earlier one (ops-types.ts): fold them the way the reports do.
  const hypotheses = new Map<string, { text: string; status: string }>()
  for (const n of notes) {
    const text = clip(n.text, n.kind === 'summary' ? SUMMARY_MAX : NOTE_MAX)
    if (!text) continue
    if (n.kind === 'summary') out.summary = text
    else if (n.kind === 'hypothesis') {
      const status = n.status === 'confirmed' || n.status === 'ruled_out' ? n.status : 'open'
      hypotheses.set(typeof n.id === 'string' ? n.id : `#${hypotheses.size}`, { text, status })
    } else if (n.kind === 'finding') out.findings.push(text)
    else if (n.kind === 'event') {
      const at = clip(n.at, 60)
      out.timeline.push(at ? { at, text } : { text })
    } else if (n.kind === 'action') {
      out.recommended.push(n.when === 'now' || n.when === 'later' ? { text, when: n.when } : { text })
    }
  }
  out.hypotheses = [...hypotheses.values()].slice(0, NOTES_MAX)
  out.findings = out.findings.slice(-NOTES_MAX)
  out.timeline = out.timeline.slice(-NOTES_MAX)
  out.recommended = out.recommended.slice(-NOTES_MAX)
  return out
}

// ─── The week's plan ────────────────────────────────────────────────────────

export interface WeekSource {
  weekStart: string
  intention?: unknown
  priorities?: readonly { id: string; title?: unknown }[]
  tasks?: readonly {
    title?: unknown
    day: number | null
    done?: boolean
    priorityId?: string | null
    timeOfDay?: unknown
    endTime?: unknown
  }[]
}

const DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday']

export interface WeekView {
  weekStart: string
  intention?: string
  priorities: string[]
  tasks: { title: string; day: string; time?: string; done: boolean; priority?: string }[]
  tasksNotShown?: number
}

/** The Monday (local) of the week `ms` falls in, as the planner keys its weeks. */
export function weekStartOf(ms: number): string {
  const d = new Date(ms)
  d.setHours(0, 0, 0, 0)
  d.setDate(d.getDate() - ((d.getDay() + 6) % 7))
  return stamp(d.getTime(), true)
}

export function weekView(week: WeekSource): WeekView {
  const priorities = new Map((week.priorities ?? []).map((p) => [p.id, clip(p.title, TITLE_MAX)]))
  const tasks = (week.tasks ?? []).flatMap((t) => {
    const title = clip(t.title, TITLE_MAX)
    if (!title) return []
    const task: WeekView['tasks'][number] = {
      title,
      day: typeof t.day === 'number' && DAYS[t.day] ? DAYS[t.day] : 'unscheduled',
      done: t.done === true
    }
    const from = clip(t.timeOfDay, 5)
    const to = clip(t.endTime, 5)
    if (from) task.time = to ? `${from}-${to}` : from
    const priority = t.priorityId ? priorities.get(t.priorityId) : undefined
    if (priority) task.priority = priority
    return [task]
  })
  const view: WeekView = {
    weekStart: clip(week.weekStart, 10) ?? '?',
    priorities: [...priorities.values()].filter((p): p is string => !!p),
    tasks: tasks.slice(0, TASKS_MAX)
  }
  const intention = clip(week.intention, 300)
  if (intention) view.intention = intention
  if (tasks.length > TASKS_MAX) view.tasksNotShown = tasks.length - TASKS_MAX
  return view
}

// ─── Sprints ────────────────────────────────────────────────────────────────

export interface SprintSource {
  name?: unknown
  goal?: unknown
  startDate?: unknown
  endDate?: unknown
  status: string
  items?: readonly { title?: unknown; status: string; points?: number | null }[]
  updatedAt?: number
}

export interface SprintView {
  name: string
  status: string
  goal?: string
  start?: string
  end?: string
  items: { title: string; status: string; points?: number }[]
  itemsNotShown?: number
  totals: { todo: number; inProgress: number; done: number }
}

/**
 * The sprints that are not over: active first, then planning. Titles and states only; an
 * item's notes, its forge link and the cached forge import are other people's text.
 */
export function sprintsView(sprints: readonly SprintSource[]): SprintView[] {
  const rank = (s: SprintSource): number => (s.status === 'active' ? 0 : s.status === 'planning' ? 1 : 2)
  return [...sprints]
    .filter((s) => rank(s) < 2)
    .sort((a, b) => rank(a) - rank(b) || (b.updatedAt ?? 0) - (a.updatedAt ?? 0))
    .slice(0, 3)
    .map((s) => {
      const all = (s.items ?? []).flatMap((i) => {
        const title = clip(i.title, TITLE_MAX)
        if (!title) return []
        const status = i.status === 'in-progress' || i.status === 'done' ? i.status : 'todo'
        return [typeof i.points === 'number' ? { title, status, points: i.points } : { title, status }]
      })
      const view: SprintView = {
        name: clip(s.name, 80) ?? '?',
        status: s.status === 'active' ? 'active' : 'planning',
        items: all.slice(0, ITEMS_MAX),
        totals: {
          todo: all.filter((i) => i.status === 'todo').length,
          inProgress: all.filter((i) => i.status === 'in-progress').length,
          done: all.filter((i) => i.status === 'done').length
        }
      }
      const goal = clip(s.goal, 300)
      if (goal) view.goal = goal
      const start = clip(s.startDate, 10)
      if (start) view.start = start
      const end = clip(s.endDate, 10)
      if (end) view.end = end
      if (all.length > ITEMS_MAX) view.itemsNotShown = all.length - ITEMS_MAX
      return view
    })
}

// ─── Plan usage ─────────────────────────────────────────────────────────────

export interface UsageSource {
  accounts: readonly {
    isDefault?: boolean
    status: string
    windows?: readonly { label?: unknown; utilization: number; resetsAt?: unknown }[]
  }[]
  generatedAt: number
}

export interface UsageView {
  asOf: string
  accounts: {
    /** Never the account's name or email: the default one, or its position among the rest. */
    account: string
    status: string
    windows: { window: string; usedPercent: number; resets?: string }[]
  }[]
}

/** How much of each plan window is used, per account, from the last report main holds. */
export function usageView(report: UsageSource | null): UsageView | { unknown: true } {
  if (!report) return { unknown: true }
  let other = 0
  return {
    asOf: stamp(report.generatedAt),
    accounts: report.accounts.slice(0, 8).map((a) => ({
      account: a.isDefault ? 'default account' : `other account ${++other}`,
      status: a.status === 'ok' ? 'ok' : 'unavailable',
      windows: (a.windows ?? []).slice(0, 6).flatMap((w) => {
        const window = clip(w.label, 60)
        if (!window || !Number.isFinite(w.utilization)) return []
        const resetsMs = typeof w.resetsAt === 'string' ? Date.parse(w.resetsAt) : NaN
        const item = { window, usedPercent: Math.round(w.utilization) }
        return [Number.isFinite(resetsMs) ? { ...item, resets: stamp(resetsMs) } : item]
      })
    }))
  }
}

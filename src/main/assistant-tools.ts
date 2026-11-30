import { z } from 'zod'
import type { OpsLedger } from './ops-audit'
import { summarizeRun } from './ops-audit-pure'
import { loadClaudeSdk } from './providers/claude'
import {
  ASSISTANT_SERVER,
  runDetails,
  sprintsView,
  usageView,
  weekStartOf,
  weekView,
  type NoteSource,
  type SprintSource,
  type UsageSource,
  type WeekSource
} from './assistant-tools-pure'

// The lookups Argos, the assistant (labs), is given for one question: an in-process MCP
// server whose tools read what Argos already holds and return what assistant-tools-pure.ts
// lets through. Built per question, so "intervention 2" means the second of the list that
// question's snapshot showed, whatever has started or ended since.
//
// Every input is a position or nothing at all: no tool takes an id, a path, a date or
// free text, so there is nothing for the model to aim. None of them opens a connection,
// reads a file by name, or reads what was said in a chat.

/**
 * Where the lookups read from, handed in by the caller (main wires the ledger, the
 * Planner, the sprints and the last plan-usage check), so this module reaches nothing on
 * its own and an eval or a test can hand it fixtures.
 */
export interface LookupSources {
  readRun: OpsLedger['readRun']
  /** The week that starts on `weekStart` (YYYY-MM-DD), as the Planner keeps it. */
  getWeek: (weekStart: string) => WeekSource
  listSprints: () => readonly SprintSource[]
  lastPlanUsage: () => UsageSource | null
  now: () => number
}

const text = (value: unknown): { content: { type: 'text'; text: string }[] } => ({
  content: [{ type: 'text', text: JSON.stringify(value) }]
})

/**
 * The server for one question. `runIds` are the interventions of that question's
 * snapshot, in the order it numbered them; `sources` is where each lookup reads.
 */
export async function assistantToolServer(runIds: readonly string[], sources: LookupSources): Promise<unknown> {
  const sdk = await loadClaudeSdk()
  return sdk.createSdkMcpServer({
    name: ASSISTANT_SERVER,
    tools: [
      sdk.tool(
        'intervention_details',
        'One intervention from STATE in detail: its task, its plan, each command by name with how it went, and the notes the ops agent wrote (summary, hypotheses, findings, timeline, recommended actions). `n` is the intervention\'s "n" in STATE.',
        { n: z.number().int().min(1).max(Math.max(1, runIds.length)) },
        async ({ n }) => {
          const runId = runIds[n - 1]
          if (!runId) return text({ error: 'no such intervention in STATE' })
          const r = await sources.readRun(runId)
          if (!r.ok) return text({ error: 'that intervention could not be read' })
          const summary = summarizeRun(r.lines, runId)
          if (!summary) return text({ error: 'that intervention could not be read' })
          const notes: NoteSource[] = r.lines.flatMap((l) => (l.event.kind === 'note' ? [l.event.note] : []))
          return text(runDetails(summary, notes))
        }
      ),
      sdk.tool(
        'week_plan',
        "This week's plan from the Planner: the intention, the priorities, and each task with its day, time and whether it is done.",
        {},
        async () => text(weekView(sources.getWeek(weekStartOf(sources.now()))))
      ),
      sdk.tool(
        'sprints',
        'The sprints that are not over (active first): goal, dates, and each item with its status and points.',
        {},
        async () => text(sprintsView(sources.listSprints()))
      ),
      sdk.tool(
        'plan_usage',
        "How much of each Claude plan window is used, per account, as of the app's last check.",
        {},
        async () => text(usageView(sources.lastPlanUsage()))
      )
    ]
  })
}

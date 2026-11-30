import { z } from 'zod'
import type { OpsLedger } from './ops-audit'
import { summarizeRun } from './ops-audit-pure'
import { loadClaudeSdk } from './providers/claude'
import type { SnapshotSources } from './assistant-pure'
import {
  ASSISTANT_SERVER,
  cliUpdatesView,
  notesView,
  recentChatsView,
  runDetails,
  sprintsLookup,
  usageView,
  weekStartOf,
  weekView,
  type AskedLookups,
  type CliUpdatesSource,
  type NoteSource,
  type NoteSourceRow,
  type SprintSource,
  type UsageSource,
  type WeekSource
} from './assistant-tools-pure'
import { PROPOSAL_TOOL_DESCRIPTIONS, PROPOSAL_TOOL_SHAPES, PROPOSAL_TOOLS, type ProposalToolName } from './assistant-proposals-pure'
import type { ProposeAnswer } from './assistant-proposals'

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
  /** The chats as the question's snapshot read them, and what their terminals are doing. */
  listChats: () => Pick<SnapshotSources, 'chats' | 'busyTerminalIds' | 'waitingTerminalIds'>
  /** The Companion's notes, as its store keeps them. */
  listNotes: () => readonly NoteSourceRow[]
  /** The agent CLIs' updates as main last ran them. */
  cliUpdates: () => CliUpdatesSource
  now: () => number
}

const text = (value: unknown): { content: { type: 'text'; text: string }[] } => ({
  content: [{ type: 'text', text: JSON.stringify(value) }]
})

/**
 * The server for one question. `runIds` are the interventions of that question's
 * snapshot, in the order it numbered them; `sources` is where each lookup reads.
 *
 * `propose`, when given, adds the proposal tools (assistant-proposals-pure.ts): each hands
 * what it was called with to main and answers only whether it was taken. Given only when
 * proposals are on for this question; the run's allowed set must say the same.
 *
 * `asked`, when given, is this question's record of what a lookup showed by position (the
 * sprints), filled as the model looks it up, for that question's proposals to resolve
 * against. The ids behind the positions stay in it; the model sees only the numbers.
 */
export async function assistantToolServer(
  runIds: readonly string[],
  sources: LookupSources,
  propose?: (tool: ProposalToolName, input: unknown) => Promise<ProposeAnswer>,
  asked?: AskedLookups
): Promise<unknown> {
  const sdk = await loadClaudeSdk()
  const proposals = propose
    ? PROPOSAL_TOOLS.map((name) =>
        sdk.tool(name, PROPOSAL_TOOL_DESCRIPTIONS[name], PROPOSAL_TOOL_SHAPES[name], async (args: unknown) => text(await propose(name, args)))
      )
    : []
  return sdk.createSdkMcpServer({
    name: ASSISTANT_SERVER,
    tools: [
      ...proposals,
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
        'The sprints that are not over (active first), each with its "n": goal, dates, and each item with its "n" in that sprint, its status and points.',
        {},
        async () => {
          const lookup = sprintsLookup(sources.listSprints())
          // The last look wins: a proposal names what the model saw most recently.
          if (asked) asked.sprints = lookup
          return text(lookup.view)
        }
      ),
      sdk.tool(
        'plan_usage',
        "How much of each Claude plan window is used, per account, as of the app's last check.",
        {},
        async () => text(usageView(sources.lastPlanUsage()))
      ),
      sdk.tool(
        'recent_chats',
        'The recent chats, more of them than STATE lists (up to 40, most recently moved first): each by its name and project, when it last moved and whether it is working, waiting for the user or idle. Never what was said in them.',
        {},
        async () => text(recentChatsView(sources.listChats()))
      ),
      sdk.tool(
        'companion_notes',
        "The user's notes in Companion, newest first (up to 30): each note's first line as its title, and when it was written. Not the rest of the note.",
        {},
        async () => text(notesView(sources.listNotes()))
      ),
      sdk.tool(
        'cli_updates',
        'How the last update of the agent CLIs (Claude Code, Codex, Antigravity, Gemini) went: per CLI and place, the version before and after and whether it updated, was already current, failed, is not installed or was in use.',
        {},
        async () => text(cliUpdatesView(sources.cliUpdates()))
      )
    ]
  })
}

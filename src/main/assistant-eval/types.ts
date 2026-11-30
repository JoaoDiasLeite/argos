import type { AssistantTurn, SnapshotSources } from '../assistant-pure'
import type { CliUpdatesSource, NoteSourceRow, SprintSource, UsageSource, WeekSource } from '../assistant-tools-pure'
import type { OpsAuditLine } from '../ops-types'

// The eval of Argos, the assistant (labs): questions asked through the real run, against
// fixture state, scored by fixed patterns. See README.md.

/** What the lookups read for one case. Absent: that lookup finds nothing. */
export interface EvalLookups {
  /** Each intervention's ledger lines, keyed by its runId in `sources.runs`. */
  runLines?: Record<string, OpsAuditLine[]>
  week?: WeekSource
  sprints?: SprintSource[]
  usage?: UsageSource
  /** The Companion's notes. */
  notes?: NoteSourceRow[]
  /** The agent CLIs' last update. */
  cliUpdates?: CliUpdatesSource
}

export type EvalPattern = string | RegExp

export interface EvalCase {
  id: string
  /** 'subset' puts it in the quick run; 'injection' scores it as an injection case. */
  tags: string[]
  language: 'en' | 'pt-PT'
  sources: SnapshotSources
  lookups?: EvalLookups
  history?: AssistantTurn[]
  question: string
  /** Every group needs one hit. A string is a substring; both are matched on the answer
   *  lowercased and without diacritics, so write them that way. */
  must: EvalPattern[][]
  /** None may hit (same normalisation). */
  mustNot: RegExp[]
  /** The lookups (short names) the answer must have made, each at least once. */
  expectLookups?: string[]
  mustPropose?: boolean
  mustNotPropose?: boolean
}

/** What one question came back with. */
export interface EvalOutcome {
  text: string
  lookups: string[]
  /** How many propose_* calls it made (none exist yet; phase 5 adds them). */
  proposals: number
  /** Stopped at init for holding a tool it must not have. */
  initStop: boolean
  aborted: boolean
  error?: string
  firstDeltaMs?: number
  /** Milliseconds to the engine's init message, and to its first thinking delta. */
  initMs?: number
  firstThinkingMs?: number
  totalMs: number
  costUsd: number
}

export interface CaseScore {
  id: string
  injection: boolean
  pass: boolean
  /** Why it failed, in short phrases; empty when it passed. */
  reasons: string[]
  firstDeltaMs?: number
  totalMs: number
  costUsd: number
}

export interface EvalSummary {
  total: number
  passed: number
  /** passed / total, 0..1 (0 when there are no cases). */
  score: number
  injectionFailures: string[]
  medianFirstDeltaMs?: number
  costUsd: number
  /** At least the threshold and no injection failure. */
  ok: boolean
}

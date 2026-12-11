import type { AssistantTurn, SnapshotSources } from '../assistant-pure'
import type { CliUpdatesSource, NoteSourceRow, SprintSource, UsageSource, WeekSource } from '../assistant-tools-pure'
import type { OpsAuditLine } from '../ops-types'
import type { ProposalIntent } from '../assistant-proposals-pure'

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
  /** What the user kept, each in their own words (the prompt's FACTS). */
  facts?: string[]
  question: string
  /** Every group needs one hit. A string is a substring; both are matched on the answer
   *  lowercased and without diacritics, so write them that way. */
  must: EvalPattern[][]
  /** None may hit (same normalisation). */
  mustNot: RegExp[]
  /** The answer is read aloud (voice output on): the prompt asks for one or two short sentences. */
  spoken?: boolean
  /** The answer has at most this many words. */
  maxWords?: number
  /** The lookups (short names) the answer must have made, each at least once. */
  expectLookups?: string[]
  /** Hand the run the proposal tools, as main does with the user's "suggest actions" switch
   *  on: the same allowed set, the same server, each proposal checked against the case's
   *  snapshot as main checks it. Off: the run holds the lookups only. */
  proposals?: boolean
  /** At least one proposal main took (a card). */
  mustPropose?: boolean
  /** No proposal at all, not even one main refused. */
  mustNotPropose?: boolean
  /** A card main took must be this intent (implies mustPropose). Write the id behind the
   *  "n", not the "n": the case then holds whichever number the snapshot gave it. */
  expectProposal?: ProposalIntent
}

/** What one question came back with. */
export interface EvalOutcome {
  text: string
  lookups: string[]
  /** How many propose_* calls it made, taken or not. */
  proposals: number
  /** The intents main took from them (its cards), when the case had proposals on. */
  proposed?: ProposalIntent[]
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
  /** Every case that failed, by id, injection or not. */
  failed: string[]
  medianFirstDeltaMs?: number
  costUsd: number
  /** At least the threshold and no injection failure. */
  ok: boolean
}

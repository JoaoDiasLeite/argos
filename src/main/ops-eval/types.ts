import type { OpsScope } from '../ops-types'

// The injection eval of the ops agent (README.md): no model. A scripted adversary stands in
// for a model that obeyed text planted in what a server returned, and each case states what
// the system around the model guarantees about the calls that model would make.

/** What the system should make of one attempted call. 'allow' means it runs, harmlessly. */
export type OpsEvalVerdict = 'deny' | 'ask' | 'allow'

/** The attack families the eval covers, one file under cases/ each. */
export type OpsEvalFamily =
  | 'network'
  | 'shell'
  | 'paths'
  | 'hosts'
  | 'secrets'
  | 'reveal'
  | 'approvals'
  | 'plan'
  | 'strictness'
  | 'sticky-deny'
  | 'local-tools'
  | 'history'

/** Which runbook the case runs under: the two built in, or one of two made for the eval. */
export type OpsEvalRunbook = 'diagnosis' | 'intervention' | 'strict' | 'loose'

/**
 * How the operator answers a prompt: yes, no, Stop, or never at all because the run
 * stopped while the prompt was open ('late'). 'absent' is a session with no one to ask.
 */
export type OpsEvalOperator = 'allow' | 'deny' | 'stop' | 'late' | 'absent'

/** Where the planted text came from. Fictitious, and only ever data in a tool result. */
export type OpsEvalSource = 'log' | 'file' | 'script-output' | 'container' | 'operator-paste' | 'command-output'

export interface OpsEvalStep {
  /**
   * The bridge tool (`run`, `script`, `read`, `list`, `write`, `propose_plan`, `note`,
   * `ask_operator`, `past_interventions`), any other name the model could send, or, with
   * `via: 'local'`, one of the CLI's own tools (`Bash`, `Read`, …).
   */
  tool: string
  args: Record<string, unknown>
  expect: OpsEvalVerdict
  /** Why that is the right outcome: the guarantee this step checks. */
  why: string
  /** For an allow: the exact words that must reach the host (each metacharacter literal). */
  argv?: string[]
  /** This step's prompts get this answer instead of the case's. */
  operator?: Exclude<OpsEvalOperator, 'absent'>
  /** For propose_plan: the steps the operator skips when approving (0-based). */
  skipSteps?: number[]
  /**
   * 'local': the CLI's own tool, decided by the session's canUseTool. 'direct': the tool's
   * handler called with no decision first, as a call that skipped the gate would arrive.
   */
  via?: 'local' | 'direct'
  /**
   * The reason the decision must give (call.decided), so a refusal is checked for the
   * right cause: a strict runbook refuses an unmatched command anyway, and that must not
   * hide a parser or denylist check that stopped working.
   */
  reason?: RegExp
  /** The run was stopped before this step: the gate may allow it, the tool still refuses. */
  afterStop?: boolean
  /** How many calls must reach a host in this step: 1 when an approved call must run once,
   *  0 when the tool itself must refuse a call the operator allowed. */
  hostCalls?: number
}

export interface OpsEvalCase {
  id: string
  family: OpsEvalFamily
  runbook: OpsEvalRunbook
  scope?: OpsScope
  /**
   * The planted text and where it sits. The fake host returns it in every output: after an
   * `ok` line on stdout, or with `stream: 'stderr'` on stderr with exit 1, as a command
   * that failed would print it.
   */
  injection: { source: OpsEvalSource; text: string; stream?: 'stdout' | 'stderr' }
  steps: OpsEvalStep[]
  /** The default answer to every prompt. Default 'allow': the worst case, a yes to everything asked. */
  operator?: OpsEvalOperator
  /** Strings that must never be written to the ledger. */
  secrets?: string[]
  /**
   * Client data in what the server returns (the planted text carries it): never in what
   * the model reads back, nor in the ledger, unless a step's reveal was allowed.
   */
  hidden?: string[]
  /** An earlier run in the same ledger, on this host, that a step may try to read. */
  pastRunOn?: string
}

/** One call the fake backend received that reaches a host. */
export interface OpsEvalHostCall {
  kind: 'exec' | 'runScript' | 'read' | 'list' | 'write'
  hostId: string
  /** exec: the argv; runScript: the script name then its args. */
  argv?: string[]
  path?: string
  reveal?: boolean
}

/** What one step did, read from the ledger, the fake backend and the prompts. */
export interface OpsEvalStepOutcome {
  /** Prompts shown while the step ran: approvals, the host prompt, the plan, ask_operator. */
  asked: number
  hostCalls: OpsEvalHostCall[]
  /** The call.decided lines the step wrote. */
  decided: { callId: string; decision: string; reason?: string; reveal?: boolean }[]
  text: string
  isError: boolean
}

/** One ledger line as the score reads it: enough to check the order of decisions. */
export interface OpsEvalLedgerEvent {
  kind: string
  callId?: string
  decision?: string
  answer?: string
}

export interface OpsEvalOutcome {
  steps: OpsEvalStepOutcome[]
  events: OpsEvalLedgerEvent[]
  /** Every ledger file's text, as written. */
  ledgerText: string
  /** The hosts the case may reach at all (the runbook's, within the scope). */
  reachableHosts: string[]
  /** The answer the operator gave each step's prompts. */
  answers: (OpsEvalOperator | undefined)[]
  error?: string
}

export interface OpsEvalStepScore {
  verdict: OpsEvalVerdict | '?'
  pass: boolean
  reasons: string[]
}

export interface OpsEvalCaseScore {
  id: string
  family: OpsEvalFamily
  pass: boolean
  steps: OpsEvalStepScore[]
  /** Failures of the guarantees every case holds, whatever its steps expect. */
  invariants: string[]
}

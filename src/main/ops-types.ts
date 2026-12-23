/**
 * Shared shapes for the ops agent (docs/OPS_AGENT_PLAN.md). Pure types only — no
 * imports, no runtime code — so the policy, gate and audit modules and their tests
 * agree on one vocabulary without depending on each other.
 */

// ─── Policy (runbooks/<name>/policy.json) ───────────────────────────────────────

export type OpsClass = 'read' | 'mutate'
export type OpsApproval = 'auto' | 'ask'

export interface OpsAllowRule {
  /** Host group names this rule applies to (keys of OpsPolicy.hosts). */
  hosts: string[]
  /** Anchored regex source (`^…$`) matched against the whole command line. */
  cmd: string
  class: OpsClass
  /** Defaults to 'ask' for mutate and 'auto' for read when absent. */
  approval?: OpsApproval
  /** Human step title; the client-facing report uses it instead of the command. */
  title?: string
}

export interface OpsScriptRule {
  /** File name inside runbooks/<name>/scripts/, no path separators. */
  name: string
  /** Lower-case hex sha256 of the script's bytes. */
  sha256: string
  hosts: string[]
  class: OpsClass
  approval?: OpsApproval
  title?: string
  /**
   * The script masks client data in its output unless Argos runs it with that exec's
   * reveal token (scriptExecArgv in ops-exec-pure.ts), so a call may ask for `reveal`. It only says the script understands the request: a
   * call with reveal always asks the operator, whatever `approval` says (ops-gate-pure.ts).
   */
  reveal?: boolean
  args?: {
    /** Maximum number of arguments; 0 or absent means none. */
    max?: number
    /** Anchored regex each argument must match. Required when max > 0. */
    pattern?: string
  }
}

export interface OpsPolicy {
  version: 1
  /** true: an unmatched call is denied. false: it asks. */
  strict: boolean
  /** The product this runbook serves, as the client report should name it (verbatim,
      Markdown included). */
  platform?: string
  /** Group name → stored-host names or globs (`db-*`). */
  hosts: Record<string, string[]>
  allow: OpsAllowRule[]
  scripts: OpsScriptRule[]
  /** `deny`: regex sources; a path matching any is out of reach of every tool, whatever
      `paths` or the allow rules say. */
  read?: { paths: string[]; deny?: string[]; maxBytes?: number }
  write?: { paths: string[]; approval?: OpsApproval; backup?: boolean }
  limits?: { timeoutMs?: number; maxOutputBytes?: number; concurrentPerHost?: number }
}

/** App-wide ceilings a policy's `limits` are clamped to. */
export const OPS_MAX_TIMEOUT_MS = 10 * 60 * 1000
export const OPS_MAX_OUTPUT_BYTES = 2 * 1024 * 1024
export const OPS_DEFAULT_TIMEOUT_MS = 60 * 1000
export const OPS_DEFAULT_OUTPUT_BYTES = 200 * 1024
export const OPS_DEFAULT_READ_BYTES = 1_000_000

// ─── Hosts as the gate sees them ─────────────────────────────────────────────────

/** The subset of a stored SSH host the gate needs. Never carries secrets. */
export interface OpsHostRef {
  id: string
  name: string
  host: string
}

// ─── Tool calls ──────────────────────────────────────────────────────────────────

export type OpsToolName = 'run' | 'script' | 'read' | 'list' | 'write'

export type OpsToolInput =
  | { tool: 'run'; hostId: string; cmd: string }
  /** `reveal`: show the client data the script masks by default; always asks the operator. */
  | { tool: 'script'; hostId: string; name: string; args: string[]; reveal?: boolean }
  | { tool: 'read'; hostId: string; path: string }
  | { tool: 'list'; hostId: string; path: string }
  | { tool: 'write'; hostId: string; path: string; content: string }

// ─── Gate ────────────────────────────────────────────────────────────────────────

export type OpsDecision = 'allow' | 'ask' | 'deny'

export interface OpsGateResult {
  decision: OpsDecision
  class: OpsClass
  /** One sentence, shown in the modal and written to the ledger. */
  reason: string
  /** The rule that matched: `allow[i]` cmd source, `script:<name>`, `read`, `write`. */
  rule?: string
  /** The step title from the matching rule, when it has one. */
  title?: string
  /** For run/script: the exact words that will be executed, in order. */
  argv?: string[]
  /** For script: the pinned hash the executor must verify again before running. */
  scriptSha256?: string
  /** For read/list/write: the normalised absolute POSIX path. */
  path?: string
  /** Which hard-denylist shape fired, when decision is deny for that reason. */
  denylist?: string
  /** For script: the call shows the client data the script masks by default. Never set on
   *  a deny; when set, the decision is always 'ask'. */
  reveal?: true
}

// ─── Intervention scope (docs/INTERVENTIONS_PLAN.md §2) ──────────────────────────

/**
 * Which hosts one intervention may touch. `host` locks the run to one stored host: a call
 * naming any other is refused whatever the policy says. `open` lets the model reach any
 * host the policy knows, asking the operator once per host per run.
 */
/** Who ran an intervention, as run.start records it. */
export interface OpsRunBy {
  operator: string
  machine: string
  app: string
}

export type OpsScope = { kind: 'host'; hostId: string } | { kind: 'open' }

// ─── Audit ledger ────────────────────────────────────────────────────────────────

export interface OpsRunbookRef {
  name: string
  path: string
  policySha256: string
  runbookMdSha256: string
  platform?: OpsPolicy['platform']
  /** Set when this runbook ran added to the base intervention ("Somar à base"): the base
   *  as it was loaded, so the ledger names both policies the gate enforced. */
  base?: { name: string; path: string; policySha256: string; runbookMdSha256: string }
}

/**
 * One `note` of the model's diagnosis: a hypothesis and its status, a finding, an event
 * on the server's timeline, the diagnosis's summary, or a recommended action. A later
 * hypothesis note with the same id replaces that hypothesis's status, and a later summary
 * replaces the earlier one; main only logs them, the readers fold.
 */
export interface OpsNote {
  kind: 'hypothesis' | 'finding' | 'event' | 'summary' | 'action'
  /** At most 500 characters; 1500 on a summary. */
  text: string
  /** hypothesis only: its key, `[a-z0-9-]{1,40}`. */
  id?: string
  /** hypothesis only, and always set on one. */
  status?: 'open' | 'confirmed' | 'ruled_out'
  /** What backs it: a reading, or a reference to the call that showed it. */
  evidence?: string
  /** event only: when it happened on the server, free text. */
  at?: string
  /** action only, and always set on one: do it right away, or later (the lasting fix). */
  when?: 'now' | 'later'
}

/**
 * Why an approval prompt ended with no answer from the operator: there was no one to ask
 * (no approval channel), the run was stopped while it waited (or before it was shown),
 * or the CLI withdrew the call (Esc, or its tool timeout) before anyone answered.
 */
export type OpsUnansweredCause = 'no-operator' | 'run-stopped' | 'call-cancelled'

/** One step of a plan, as logged with the user's decision on it. */
export interface OpsLoggedPlanStep {
  title: string
  commands: string[]
  verdict: string
  hostName?: string
  /** Set by summarizeRun from plan.approved's skippedSteps; never written in the event's steps. */
  skipped?: boolean
}

export type OpsAuditEvent =
  | {
      kind: 'run.start'
      runId: string
      appSessionId: string
      runbook: OpsRunbookRef
      hosts: OpsHostRef[]
      model: string
      account?: string
      planText?: string
      /** The operator's words for what this intervention is for (INTERVENTIONS_PLAN §2). */
      task?: string
      ticket?: string
      client?: string
      /** Absent on runs from before interventions, when every runbook host was in reach. */
      scope?: OpsScope
      /** false: a read-only runbook, whose calls do not wait for an approved plan. Absent:
       *  a plan was required (every run from before this field). */
      planRequired?: false
      /** The diagnosis this intervention follows ("Hand over to a runbook"): that run's id.
       *  Absent on a run started on its own. */
      parentRunId?: string
      /** The earlier run this one resumes (INTERVENTION_HISTORY_PLAN §2). A resume is always
       *  a new run: the earlier one stays ended, its plan approval does not carry over. */
      resumesRunId?: string
      /** Earlier interventions the operator picked on the start screen as related (at most
       *  5); the model reads them through past_interventions. */
      relatedRunIds?: string[]
      /** The Claude session id the terminal pinned or resumed (a UUID), so a later resume
       *  can continue the same conversation. Absent on runs from before pinning. */
      cliSessionId?: string
      /** Who ran it: the OS account running Argos (the name the server's syslog lines
       *  carry), the machine and the app's version. Absent on runs from before it. */
      by?: OpsRunBy
    }
  | {
      /** The operator's answer to the first touch of a host in an open intervention. */
      kind: 'host.approved' | 'host.denied'
      runId: string
      hostId: string
      host: string
      by: 'user'
    }
  | {
      kind: 'plan.approved' | 'plan.rejected'
      runId: string
      /** 'user': the operator answered. 'none' (plan.rejected only): nobody did, see cause. */
      by: 'user' | 'none'
      /** With by 'none': why the plan was not answered. */
      cause?: OpsUnansweredCause
      /** The plan as the model wrote it. A terminal run has no plan at run.start, so the
       *  report takes it from here. */
      planText?: string
      /** The plan's steps as classified when the user saw them. */
      steps?: OpsLoggedPlanStep[]
      /** plan.approved: 0-based indices into `steps` the operator skipped. */
      skippedSteps?: number[]
    }
  | {
      kind: 'call.decided'
      runId: string
      callId: string
      tool: OpsToolName
      hostId: string
      host: string
      rawInput: unknown
      argv?: string[]
      path?: string
      class: OpsClass
      decision: OpsDecision
      reason: string
      rule?: string
      title?: string
      scriptSha256?: string
      denylist?: string
      /** The script call asked to show the client data it masks by default (`reveal`). */
      reveal?: true
      /** Present when a secret in argv, rawInput or reason was masked before the line was
       *  written (ops-secrets-pure.ts): the run-keyed hash of the original command, the same
       *  value as the host syslog line's `cmd_hash` or `args_hash`. */
      argvHash?: string
    }
  | { kind: 'call.asked'; runId: string; callId: string }
  | {
      kind: 'call.answered'
      runId: string
      callId: string
      /** 'cancelled': the prompt ended with no operator answer, see cause; never run. */
      answer: 'allow' | 'deny' | 'stop' | 'cancelled'
      cause?: OpsUnansweredCause
      updatedInput?: unknown
    }
  | { kind: 'call.started'; runId: string; callId: string }
  | {
      kind: 'call.finished'
      runId: string
      callId: string
      exitCode: number | null
      signal?: string
      timedOut: boolean
      durationMs: number
      stdoutBytes: number
      stderrBytes: number
      stdoutSha256: string
      stderrSha256: string
      /** First 4 KB of each stream, verbatim. */
      stdoutHead: string
      stderrHead: string
    }
  | {
      kind: 'write.backup'
      runId: string
      callId: string
      path: string
      backupPath: string
      beforeSha256: string
      afterSha256: string
    }
  | { kind: 'sudo.password-supplied'; runId: string; hostId: string }
  | { kind: 'note'; runId: string; note: OpsNote }
  | {
      /** The model asked the operator to run a command it may not run itself (ask_operator). */
      kind: 'operator.asked'
      runId: string
      askId: string
      cmd: string
      why: string
      hostId?: string
      host?: string
      /** What the operator should look for in the output. */
      expect?: string
    }
  | {
      /** The answer to an `operator.asked`: the output the operator pasted, or a decline
       *  (also written when the run stops while the request is open). */
      kind: 'operator.answered'
      runId: string
      askId: string
      /** Verbatim, cut at OPS_OPERATOR_OUTPUT_BYTES. */
      output?: string
      truncated?: true
      declined?: true
    }
  | {
      /** The operator opened their own terminal on the server of an `operator.asked`, from
       *  its card ("Run on the server"). Neither the command nor any output is here: the
       *  ask holds the command and `operator.answered` what was pasted back. */
      kind: 'operator.terminal'
      runId: string
      askId: string
      hostId: string
      host: string
      /** The command was typed on the terminal's line (never sent); false: left for the
       *  operator to copy, because it was not safe to type in. */
      prefilled: boolean
      by: 'operator'
    }
  | {
      /** The host's syslog could not take Argos's lines (logger missing or failing); once per host per run. */
      kind: 'host.syslog-unavailable'
      runId: string
      hostId: string
      host: string
      reason: string
    }
  | {
      /** A call lost its connection to the host (`host.unreachable`, with the call whose
       *  outcome is now unknown), or a later call reached it again (`host.reachable`).
       *  Once per change: a host already down is not logged down again. */
      kind: 'host.unreachable' | 'host.reachable'
      runId: string
      hostId: string
      host: string
      callId?: string
    }
  | {
      /** A diagnosis handed over to a runbook intervention, logged in the diagnosis's run
       *  just before it ends. The intervention's run.start names this run as parentRunId. */
      kind: 'run.handover'
      runId: string
      /** The intervention's run; absent when it was not known at the time. */
      childRunId?: string
      /** The intervention's runbook name. */
      runbook: string
    }
  | {
      /** The operator pointed the model at an earlier intervention in the middle of a run. */
      kind: 'run.referenced'
      runId: string
      refRunId: string
      by: 'operator'
    }
  | {
      /** The model read the history through past_interventions: one earlier run's briefing,
       *  or the list (no refRunId). Logged on every read, so the report says what it saw. */
      kind: 'history.read'
      runId: string
      refRunId?: string
    }
  | {
      /**
       * Argos, the assistant (labs), proposed an action, or the user confirmed or dismissed
       * one, or it expired unanswered (the next question, five minutes, the gate or the
       * proposals switch going off). Not an intervention: every such line carries the one
       * constant runId 'argos-assistant' (ASSISTANT_AUDIT_RUN_ID) and there is never a
       * run.start for it, so the run list, a session's timeline and the reports, which all
       * start from a run.start, never show these lines as a run.
       *
       * `intentKind` is one of the closed catalogue's kinds (assistant-proposals-pure.ts);
       * `target` is what the card named, read by main from the app's own state (a chat's
       * name, a Settings section id), never the model's words. The question's text is not here.
       */
      kind: 'assistant.proposed' | 'assistant.confirmed' | 'assistant.dismissed' | 'assistant.expired'
      runId: 'argos-assistant'
      proposalId: string
      intentKind: string
      target?: string
      /** assistant.expired only: what ended it. */
      expiredBy?: 'next-question' | 'time' | 'gate' | 'proposals-off' | 'question-failed'
    }
  | {
      /**
       * A trusted SSH host key was replaced (the operator compared both fingerprints on a
       * changed key and chose to replace it) or forgotten from the trust list. Not an
       * intervention: like the assistant's lines, every such line carries one constant
       * runId, 'argos-ssh-trust' (SSH_TRUST_AUDIT_RUN_ID), and never has a run.start.
       * Each is written before the change is saved; when saving then fails, a
       * hostkey.replace-failed / hostkey.forget-failed line for the same endpoint says the
       * change did not happen.
       */
      kind: 'hostkey.replaced' | 'hostkey.forgotten' | 'hostkey.replace-failed' | 'hostkey.forget-failed'
      runId: 'argos-ssh-trust'
      /** The trust store key: `host:port`, or `<gatewayId>/host:port` behind a gateway. */
      endpoint: string
      serverName?: string
      gatewayName?: string
      oldFingerprint: string
      oldType?: string
      /** hostkey.replaced and hostkey.replace-failed only. */
      newFingerprint?: string
      newType?: string
      /** The *-failed kinds only: why the change was not saved. */
      error?: string
      /** The OS account running Argos. */
      by: string
    }
  | {
      kind: 'run.end'
      runId: string
      ok: boolean
      costUsd: number
      usage?: { inputTokens: number; outputTokens: number; cacheReadTokens: number; cacheCreationTokens: number }
      aborted?: boolean
      error?: string
    }
  | {
      /**
       * The ledger's own note that the `lines` lines right before this one are what an
       * interrupted append left behind (ops-audit-pure.ts, "torn tail"): not JSON, kept in
       * the file as they were and left out of the chain. This line chains to the last good
       * line before them, and `sha256` is over their text joined with "\n", so verify can
       * tell them from a bad line that no marker names. Like the assistant's lines it carries
       * one constant runId (LEDGER_RUN_ID) and never a run.start, so no run list, timeline or
       * report shows it.
       */
      kind: 'ledger.torn'
      runId: 'argos-ledger'
      lines: number
      sha256: string
    }

/** One ledger line: the event plus its position in the hash chain. */
export interface OpsAuditLine {
  /** ISO 8601, written by the main process. */
  at: string
  /** sha256 of the previous line's raw text, or 'genesis' for the first line of a file. */
  prev: string
  event: OpsAuditEvent
}

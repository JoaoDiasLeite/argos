/**
 * The handlers of the `ops` tools (docs/OPS_AGENT_PLAN.md §1.2): propose_plan, run, script,
 * read, list and write, the model's only reach to a server, plus note and ask_operator,
 * which only write to the ledger and ask the operator. A terminal CLI reaches them
 * through the stdio relay (ops-relay.ts) and the bridge (ops-bridge.ts → callOpsTool). The gate's decision was
 * already taken and logged in canUseTool (ops-session.ts); each handler here runs the same
 * deterministic classify again and refuses a deny, so a call that somehow skipped
 * canUseTool still cannot run. Then it executes through the executor's per-host queue
 * and logs `call.started` before and `call.finished` after. With `ctx.syslog`, every run,
 * script and write also leaves a start and an end line in the host's own syslog
 * (ops-syslog-pure.ts); a host that cannot take them gets one warning in the ledger and
 * the call runs anyway.
 *
 * Handlers never throw: a throw would reach the model as a tool error with a stack, and
 * the ledger would miss the call's end. Every path returns a CallToolResult.
 *
 * No Electron here.
 */
import { classify } from './ops-gate-pure'
import { effectiveLimits } from './ops-policy-pure'
import {
  execIsError,
  finishedEventFrom,
  isConnectionFailure,
  listResultText,
  mcpInputToOpsInput,
  callKey,
  NOTE_ACK,
  noteFrom,
  OPERATOR_NO_CHANNEL,
  operatorAnswerText,
  operatorAskFrom,
  operatorOutput,
  planApprovedText,
  PLAN_FIRST_REASON,
  readResultText,
  refusedFinishedEvent,
  SUDO_ASK_OPERATOR_NOTE,
  SUDO_DECLINED_NOTE,
  SUDO_MAX_REFUSALS,
  SUDO_PASSWORD_NOTE,
  SUDO_REFUSED_AGAIN_NOTE,
  SUDO_UNCLEAR_NOTE,
  sudoNeedsPassword,
  sudoNonInteractive,
  sudoRefusedBeforeRunning,
  sudoNonInteractiveRefused,
  toolResultText,
  UNANSWERED_MESSAGES,
  withSudoStdin,
  writeResultText
} from './ops-run-pure'
import { anySignal, failedExec, type ExecOpts, type ExecResult } from './ops-exec-pure'
import { sha256Hex, type OpsRunListItem } from './ops-audit-pure'
import { maskedOutputNote, maskExecResult, maskOutputText, SECRET_MASK } from './ops-secrets-pure'
import { RUN_LIST_MAX } from './ops-audit'
import {
  BRIEFING_MAX_ANCESTORS,
  HISTORY_LIST_MAX,
  HISTORY_RUN_ID_RE,
  historyListText,
  historyScopeHosts,
  mergeRunLists,
  renderBriefing,
  resumedByOf
} from './ops-briefing-pure'
import {
  LOGGER_PROBE_ARGV,
  loggerArgv,
  loggerFailureReason,
  loggerMissingReason,
  syslogMessage,
  syslogPriority,
  type SyslogCall,
  type SyslogEvent,
  type SyslogTarget
} from './ops-syslog-pure'
import type { OpsRunContext } from './ops-session'
import type { OpsToolHost } from './ops-tool-defs-pure'
import type { OpsAuditEvent, OpsAuditLine, OpsGateResult, OpsToolInput, OpsToolName } from './ops-types'
import { makeT } from '../shared/i18n'

/** The MCP tool result shape, kept local so this file needs no @modelcontextprotocol import. */
export interface OpsToolResult {
  content: { type: 'text'; text: string }[]
  isError?: boolean
  [key: string]: unknown
}

/** `signal`: the CLI withdrew this call; one that has not reached the host yet does not, and a running exec is aborted as on a stop. */
type OpsHandler = (args: Record<string, unknown>, call?: { signal?: AbortSignal }) => Promise<OpsToolResult>

/** The five gated tools, plus propose_plan, which canUseTool alone decides, and note,
 *  ask_operator and past_interventions, which never reach a host. */
export type OpsToolHandlers = Record<OpsToolName, OpsHandler> & {
  propose_plan: OpsHandler
  operatorScript: OpsHandler
  note: OpsHandler
  ask_operator: OpsHandler
  past_interventions: OpsHandler
}

/** How many runs per scope host past_interventions looks at before it cuts the list to HISTORY_LIST_MAX. */
const HISTORY_SCAN_LIMIT = 100

const message = (e: unknown): string => (e instanceof Error ? e.message : String(e))

/** The call.finished error of an allowed call the CLI withdrew before it reached the host. */
const CALL_WITHDRAWN = 'the call was withdrawn by the client before it ran'

/** How long one logger exec (or the probe for it) may take. */
const LOGGER_TIMEOUT_MS = 10_000

/** Not tied to the run's abort, so the end line of a command the operator stopped still lands. */
const loggerOpts = (): ExecOpts => ({ timeoutMs: LOGGER_TIMEOUT_MS, maxOutputBytes: 4096, signal: new AbortController().signal })

const text = (t: string, isError = false): OpsToolResult => ({ content: [{ type: 'text', text: t }], isError })

/**
 * An exec as the model reads it and the ledger keeps it: secrets and personal data masked
 * (ops-secrets-pure.ts), unless the operator approved a reveal for this exact call. `note`
 * tells the model when something was masked. Whatever reads the real streams (the sudo
 * checks) reads them before this.
 */
function shownExec(r: ExecResult, reveal?: boolean): { result: ExecResult; note: string } {
  if (reveal) return { result: r, note: '' }
  const m = maskExecResult(r)
  return { result: m.value, note: m.count > 0 ? `\n${maskedOutputNote(m.count)}` : '' }
}

/** A write that would put back the mask of a file this run only saw masked. */
export const MASKED_WRITE_REFUSED =
  `the file was shown to you with values replaced by ${SECRET_MASK}, and this content still holds ${SECRET_MASK}: writing it would replace the real values. Ask the operator to make this change in their own session`

/**
 * Added to the result of a call that ran but whose outcome (call.finished, write.backup)
 * the ledger could not take (ARCH-16). The call cannot be taken back, so the model is told,
 * and asked to tell the operator, rather than the gap staying silent.
 */
export function outcomeNotLoggedNote(error: string): string {
  return `Warning: this call ran, but the ops ledger could not record its outcome (${error}). Tell the operator that the audit log is missing this result.`
}

/** An ExecResult for a file operation, so read/list/write log the same call.finished shape as a command. */
function fileExec(ok: boolean, out: string, err: string, durationMs: number): ExecResult {
  return {
    ok: true,
    exitCode: ok ? 0 : 1,
    timedOut: false,
    durationMs,
    stdout: out,
    stderr: err,
    stdoutBytes: Buffer.byteLength(out, 'utf-8'),
    stderrBytes: Buffer.byteLength(err, 'utf-8'),
    truncated: false
  }
}

/**
 * The earlier runs a run may read or be pointed to, newest first, without itself: those
 * that touched one of its scope hosts, by the same test the start screen's history uses
 * (listRuns' hostId filter), merged over the scope hosts. Shared by past_interventions
 * and the operator's mid-run reference (`ops:reference`).
 */
export async function earlierRunsInScope(
  ctx: Pick<OpsRunContext, 'runId' | 'scope' | 'hosts' | 'ledger'>,
  limit: number
): Promise<{ ok: true; runs: OpsRunListItem[] } | { ok: false; error: string }> {
  const lists: OpsRunListItem[][] = []
  for (const hostId of historyScopeHosts(ctx)) {
    const r = await ctx.ledger.listRuns({ hostId, limit })
    if (!r.ok) return r
    lists.push(r.runs)
  }
  return { ok: true, runs: mergeRunLists(lists, ctx.runId) }
}

/**
 * The five handlers as plain functions over a run context. Kept apart from the SDK
 * server so the whole gate + tool + ledger path is testable against the fake backend.
 */
export function createOpsToolHandlers(ctx: OpsRunContext): OpsToolHandlers {
  const { runId } = ctx
  const limits = effectiveLimits(ctx.runbook.policy)

  const t = ctx.t ?? makeT('en')

  /**
   * After every call that tried to reach a host: a connection failure tells the operator
   * (onHostUnreachable, and a host.unreachable line naming the call whose outcome is now
   * unknown, which the workspace shows), once per host until a later call reaches it
   * again, which logs host.reachable. The model is told in the result itself
   * (HOST_UNREACHABLE_NOTE).
   */
  async function reachability(hostId: string, hostName: string, error: string | undefined, callId: string): Promise<void> {
    const down = (ctx.unreachableHosts ??= new Set())
    if (!isConnectionFailure(error)) {
      if (down.delete(hostId)) await ctx.log({ kind: 'host.reachable', runId, hostId, host: hostName, callId })
      return
    }
    if (down.has(hostId)) return
    down.add(hostId)
    // The call's own line records what failed; this one is only the notice, so a ledger
    // that cannot take it changes nothing about the call.
    await ctx.log({ kind: 'host.unreachable', runId, hostId, host: hostName, callId })
    try {
      ctx.onHostUnreachable?.(hostName)
    } catch {
      // A notice that cannot be shown must not change the call's own outcome.
    }
  }

  /** Log what a call that already ran did: '' when written, else a line for its result. */
  async function logOutcome(event: OpsAuditEvent): Promise<string> {
    const r = await ctx.log(event)
    return r.ok ? '' : `\n${outcomeNotLoggedNote(r.error)}`
  }

  // ── The host's syslog ──

  /** One warning per host in the ledger; the report shows it. */
  async function syslogWarn(hostId: string, host: string, reason: string): Promise<void> {
    const s = ctx.syslog
    if (!s || s.warned.has(hostId)) return
    s.warned.add(hostId)
    await ctx.log({ kind: 'host.syslog-unavailable', runId, hostId, host, reason })
  }

  /** `command -v logger`, once per host for the run: why the host cannot log, or null. */
  function syslogProbe(hostId: string): Promise<string | null> {
    const s = ctx.syslog!
    let probe = s.probes.get(hostId)
    if (!probe) {
      probe = ctx.executor.backend
        .exec(hostId, [...LOGGER_PROBE_ARGV], loggerOpts())
        .then(loggerMissingReason, (e) => `could not check for logger: ${message(e)}`)
      s.probes.set(hostId, probe)
    }
    return probe
  }

  /** One line in the host's syslog. Never throws and never stops the call it describes. */
  async function hostLog(hostId: string, hostName: string, call: SyslogCall, ev: SyslogEvent): Promise<void> {
    const s = ctx.syslog
    if (!s) return
    try {
      const missing = await syslogProbe(hostId)
      if (missing) return await syslogWarn(hostId, hostName, missing)
      const msg = syslogMessage(
        {
          intervention: runId,
          runbook: ctx.runbook.ref.name,
          operator: s.operator,
          host: hostName,
          user: s.sshUser(hostId),
          hashKey: ctx.secretKey
        },
        call,
        ev
      )
      const failed = loggerFailureReason(await ctx.executor.backend.exec(hostId, loggerArgv(syslogPriority(ev), msg), loggerOpts()))
      if (failed) await syslogWarn(hostId, hostName, failed)
    } catch (e) {
      await syslogWarn(hostId, hostName, `logger failed: ${message(e)}`).catch(() => undefined)
    }
  }

  /** What the syslog lines say about a call: the gate's view of it, never the sudo password or a file's content. */
  function syslogCall(input: OpsToolInput, gate: OpsGateResult, callId: string): SyslogCall {
    const target: SyslogTarget =
      input.tool === 'script'
        ? { kind: 'script', name: input.name, sha256: gate.scriptSha256 ?? '', args: input.args }
        : input.tool === 'write'
          ? { kind: 'write', path: gate.path ?? input.path, sha256: sha256Hex(input.content) }
          : { kind: 'cmd', argv: gate.argv ?? [] }
    const asked = gate.decision === 'ask'
    return {
      callId,
      tool: input.tool,
      class: gate.class,
      approval: asked ? 'ask' : 'auto',
      ...(asked && ctx.syslog ? { approvedBy: ctx.syslog.operator } : {}),
      ...(gate.title ? { title: gate.title } : {}),
      target
    }
  }

  /** An exec between its start and end lines. */
  async function loggedExec(hostId: string, hostName: string, call: SyslogCall, run: () => Promise<ExecResult>): Promise<ExecResult> {
    await hostLog(hostId, hostName, call, { event: 'start' })
    const r = await run()
    await hostLog(hostId, hostName, call, { event: 'end', result: r })
    return r
  }

  /** `operator`: the operator's own click on a script; there is no plan it could have been decided under. */
  async function handle(tool: OpsToolName, args: Record<string, unknown>, operator = false, signal?: AbortSignal): Promise<OpsToolResult> {
    try {
      const input = mcpInputToOpsInput(tool, args)
      if ('error' in input) return text(`Refused: ${input.error}.`, true)

      const callId = ctx.calls.take(callKey(input))
      const entry = ctx.hosts.byId.get(input.hostId)
      const gate = classify(input, ctx.runbook.policy, entry?.host ?? null, entry?.groups ?? [])

      if (!callId) {
        // canUseTool decides and logs every call first; one that arrives here without that
        // record is not run, and the refusal is itself logged.
        const id = ctx.calls.fresh()
        await ctx.log({
          kind: 'call.decided',
          runId,
          callId: id,
          tool,
          hostId: input.hostId,
          host: entry?.host.name ?? input.hostId,
          rawInput: args,
          ...(gate.argv ? { argv: gate.argv } : {}),
          ...(gate.path ? { path: gate.path } : {}),
          class: gate.class,
          decision: 'deny',
          reason: 'the call reached the tool without a permission decision'
        })
        return text('Refused: this call was not approved through the ops gate.', true)
      }
      if (gate.decision === 'deny' || !entry) {
        await ctx.log(refusedFinishedEvent(runId, callId, `refused at execution: ${gate.reason}`))
        return text(`Refused: ${gate.reason}.`, true)
      }
      if (ctx.planRequired && !ctx.planApproved && !operator) {
        // Decided under a plan the operator has since rejected.
        await ctx.log(refusedFinishedEvent(runId, callId, `refused at execution: ${PLAN_FIRST_REASON}`))
        return text(`Refused: ${PLAN_FIRST_REASON}.`, true)
      }
      if (ctx.abort.signal.aborted) {
        await ctx.log(refusedFinishedEvent(runId, callId, 'the run was stopped'))
        return text('Refused: the run was stopped.', true)
      }
      if (signal?.aborted) {
        await ctx.log(refusedFinishedEvent(runId, callId, CALL_WITHDRAWN))
        return text(UNANSWERED_MESSAGES['call-cancelled'], true)
      }

      return await ctx.executor.run(input.hostId, () => execute(input, gate, callId, args, entry.host.name, signal))
    } catch (e) {
      return text(`The ops tool failed: ${message(e)}`, true)
    }
  }

  /**
   * A `run` under sudo (plan §4). A plain attempt runs first; when sudo answers that it
   * needs a password, the host's password kept for this run is used, or else the
   * operator is asked once for the host and the answer is kept for the run, and the
   * command runs once more with it, logged as its own call `<callId>-retry` under a copy
   * of the decision.
   */
  async function runSudo(
    input: Extract<OpsToolInput, { tool: 'run' }>,
    gate: OpsGateResult,
    argv: string[],
    callId: string,
    rawInput: Record<string, unknown>,
    hostName: string,
    opts: { timeoutMs: number; maxOutputBytes: number; signal: AbortSignal }
  ): Promise<OpsToolResult> {
    const backend = ctx.executor.backend
    // The gate's argv, not the -S form: the password goes on stdin and never into a line.
    const call = syslogCall(input, gate, callId)
    if (sudoNonInteractive(argv)) {
      // `sudo -n` runs as sent, never with a password: one that sudo refuses goes to the
      // operator's own session through ask_operator instead.
      const r = await loggedExec(input.hostId, hostName, call, () => backend.exec(input.hostId, argv, opts))
      await reachability(input.hostId, hostName, r.error, callId)
      const shown = shownExec(r)
      const lost = await logOutcome(finishedEventFrom(shown.result, runId, callId))
      const note = sudoNonInteractiveRefused(argv, r) ? `\n${SUDO_ASK_OPERATOR_NOTE}` : ''
      return text(toolResultText(shown.result) + shown.note + note + lost, execIsError(r))
    }
    // Always the plain attempt first, even with the host's password already kept: when
    // sudo needs none (NOPASSWD, or a cached timestamp), a password sent on stdin would be
    // read by the command itself. Only once sudo has said it wants one does the password
    // go out, and then with -k (withSudoStdin), so sudo reads it rather than skip the prompt.
    const first = await loggedExec(input.hostId, hostName, call, () => backend.exec(input.hostId, argv, opts))
    await reachability(input.hostId, hostName, first.error, callId)
    const firstShown = shownExec(first)
    const lostFirst = await logOutcome(finishedEventFrom(firstShown.result, runId, callId))
    // The first attempt's text, with the warning when its outcome went unrecorded.
    const firstText = (): string => toolResultText(firstShown.result) + firstShown.note + lostFirst
    // An approved call runs once: only a sudo that refused before the command started is
    // tried again with a password. sudo's words amid other output are not that refusal.
    if (!sudoRefusedBeforeRunning(argv, first)) {
      const note = sudoNeedsPassword(argv, first) ? `\n${SUDO_UNCLEAR_NOTE}` : ''
      return text(firstText() + note, execIsError(first))
    }

    let password = ctx.sudoPasswords.get(input.hostId)
    // How many passwords sudo refused on this host in this run: the next prompt says so,
    // and after SUDO_MAX_REFUSALS none is asked, so a typo cannot lock the account.
    const refusals = (ctx.sudoRefusals ??= new Map())
    if (password === undefined) {
      if (!ctx.askSecret) return text(`${firstText()}\n${SUDO_PASSWORD_NOTE}`, true)
      const refused = refusals.get(input.hostId) ?? 0
      if (refused >= SUDO_MAX_REFUSALS) return text(`${firstText()}\n${SUDO_REFUSED_AGAIN_NOTE}`, true)
      const words = { host: hostName, command: argv.join(' ') }
      const given = ctx.abort.signal.aborted
        ? null
        : await ctx.askSecret({
            hostId: input.hostId,
            hostName,
            prompt: refused > 0 ? t('runbook.sudo.promptRefused', words) : t('runbook.sudo.prompt', words)
          })
      if (given === null || ctx.abort.signal.aborted) {
        return text(`${firstText()}\n${SUDO_DECLINED_NOTE}`, true)
      }
      password = given
      ctx.sudoPasswords.set(input.hostId, password)
      await ctx.log({ kind: 'sudo.password-supplied', runId, hostId: input.hostId })
    } else if (opts.signal.aborted) {
      return text(`${firstText()}\nRefused: the run was stopped or the call withdrawn, so it was not retried with the password.`, true)
    }

    const retryId = `${callId}-retry`
    const decided = await ctx.log({
      ...decidedEvent(input, gate, callId, rawInput, hostName),
      callId: retryId,
      reason: 'retry with sudo password'
    })
    const started = decided.ok ? await ctx.log({ kind: 'call.started', runId, callId: retryId }) : decided
    if (!started.ok) return text(`${firstText()}\nThe ops ledger is unavailable, so the retry with the password did not run.`, true)
    const retry = await loggedExec(input.hostId, hostName, { ...call, callId: retryId }, () =>
      backend.exec(input.hostId, withSudoStdin(argv), { ...opts, stdin: `${password}\n` })
    )
    await reachability(input.hostId, hostName, retry.error, retryId)
    const retryShown = shownExec(retry)
    const lostRetry = await logOutcome(finishedEventFrom(retryShown.result, runId, retryId))
    // Refused again: the password is wrong (or was changed), so the next sudo asks anew,
    // saying the last one was refused.
    if (sudoNeedsPassword(argv, retry)) {
      ctx.sudoPasswords.delete(input.hostId)
      refusals.set(input.hostId, (refusals.get(input.hostId) ?? 0) + 1)
    } else {
      refusals.delete(input.hostId)
    }
    return text(toolResultText(retryShown.result) + retryShown.note + lostFirst + lostRetry, execIsError(retry))
  }

  /** The `call.decided` canUseTool logged for this call, rebuilt from the same gate result. */
  function decidedEvent(
    input: OpsToolInput,
    gate: OpsGateResult,
    callId: string,
    rawInput: Record<string, unknown>,
    hostName: string
  ): Extract<OpsAuditEvent, { kind: 'call.decided' }> {
    return {
      kind: 'call.decided',
      runId,
      callId,
      tool: input.tool,
      hostId: input.hostId,
      host: hostName,
      rawInput,
      ...(gate.argv ? { argv: gate.argv } : {}),
      ...(gate.path ? { path: gate.path } : {}),
      class: gate.class,
      decision: gate.decision,
      reason: gate.reason,
      ...(gate.rule !== undefined ? { rule: gate.rule } : {}),
      ...(gate.title !== undefined ? { title: gate.title } : {}),
      ...(gate.scriptSha256 !== undefined ? { scriptSha256: gate.scriptSha256 } : {}),
      ...(gate.denylist !== undefined ? { denylist: gate.denylist } : {}),
      ...(gate.reveal ? { reveal: true as const } : {})
    }
  }

  async function execute(
    input: OpsToolInput,
    gate: OpsGateResult,
    callId: string,
    rawInput: Record<string, unknown>,
    hostName: string,
    callSignal?: AbortSignal
  ): Promise<OpsToolResult> {
    // The run's stop and this call's withdrawal both end the exec, the same way.
    const linked = callSignal ? anySignal([ctx.abort.signal, callSignal]) : null
    try {
      // A call whose start cannot be recorded does not start.
      const started = await ctx.log({ kind: 'call.started', runId, callId })
      if (!started.ok) return text('Refused: the ops ledger is unavailable, so nothing was run.', true)
      if (ctx.abort.signal.aborted) {
        await ctx.log(refusedFinishedEvent(runId, callId, 'the run was stopped'))
        return text('Refused: the run was stopped.', true)
      }
      // Withdrawn while it waited in the host's queue.
      if (callSignal?.aborted) {
        await ctx.log(refusedFinishedEvent(runId, callId, CALL_WITHDRAWN))
        return text(UNANSWERED_MESSAGES['call-cancelled'], true)
      }

      const opts = { timeoutMs: limits.timeoutMs, maxOutputBytes: limits.maxOutputBytes, signal: linked?.signal ?? ctx.abort.signal }
      const backend = ctx.executor.backend
      const t0 = Date.now()

      switch (input.tool) {
        case 'run':
        case 'script': {
          if (!gate.argv || gate.argv.length === 0) {
            await ctx.log(refusedFinishedEvent(runId, callId, 'the gate produced no argv'))
            return text('Refused: the gate produced no command to run.', true)
          }
          if (input.tool === 'run' && gate.argv[0] === 'sudo') {
            return await runSudo(input, gate, gate.argv, callId, rawInput, hostName, opts)
          }
          let result: ExecResult
          const call = syslogCall(input, gate, callId)
          if (input.tool === 'run') {
            const argv = gate.argv
            result = await loggedExec(input.hostId, hostName, call, () => backend.exec(input.hostId, argv, opts))
          } else {
            // Re-read and re-hash right before it runs: the load-time hash only proves what
            // the file was when the run started.
            const script = await ctx.readScript(ctx.runbook, input.name)
            if (!script.ok) {
              await ctx.log(refusedFinishedEvent(runId, callId, script.error, Date.now() - t0))
              return text(`Refused: ${script.error}`, true)
            }
            if (gate.scriptSha256 && script.sha256.toLowerCase() !== gate.scriptSha256.toLowerCase()) {
              const err = `Script ${input.name} changed: the gate approved ${gate.scriptSha256}, the file on disk is ${script.sha256}.`
              await ctx.log(refusedFinishedEvent(runId, callId, err, Date.now() - t0))
              return text(`Refused: ${err}`, true)
            }
            // start, upload, end, remove: the end line is written before the file goes.
            let ended = false
            await hostLog(input.hostId, hostName, call, { event: 'start' })
            // Reveal comes from the gate's result for this exact input, which canUseTool
            // already sent to the operator: a reveal call is never decided 'allow'.
            const runOpts = gate.reveal ? { ...opts, reveal: true } : opts
            result = await backend.runScript(input.hostId, input.name, script.content, input.args, runOpts, {
              uploaded: (file) => hostLog(input.hostId, hostName, call, { event: 'upload', file }),
              finished: async (r) => {
                ended = true
                await hostLog(input.hostId, hostName, call, { event: 'end', result: r })
              },
              removed: (file) => hostLog(input.hostId, hostName, call, { event: 'remove', file })
            })
            if (!ended) await hostLog(input.hostId, hostName, call, { event: 'end', result })
          }
          await reachability(input.hostId, hostName, result.error, callId)
          const shown = shownExec(result, gate.reveal)
          const lost = await logOutcome(finishedEventFrom(shown.result, runId, callId))
          // A script that runs sudo inside gets no password: the model gets the stderr and
          // a plain instruction to stop.
          const note = sudoNeedsPassword(gate.argv, result) ? `\n${SUDO_PASSWORD_NOTE}` : ''
          return text(toolResultText(shown.result) + shown.note + note + lost, execIsError(result))
        }

        case 'read': {
          const p = gate.path ?? input.path
          const r = await backend.read(input.hostId, p, limits.readMaxBytes, opts.signal)
          await reachability(input.hostId, hostName, r.ok ? undefined : r.error, callId)
          const raw = readResultText(r)
          const masked = raw.isError ? { value: raw.text, count: 0 } : maskOutputText(raw.text)
          // Remembered, so a write of this file that still holds the mask is refused.
          if (masked.count > 0) (ctx.maskedReads ??= new Set()).add(`${input.hostId}\0${p}`)
          const shown = { text: masked.value, isError: raw.isError }
          const note = masked.count > 0 ? `\n${maskedOutputNote(masked.count)}` : ''
          const lost = await logOutcome(
            finishedEventFrom(
              shown.isError ? fileExec(false, '', shown.text, Date.now() - t0) : fileExec(true, shown.text, '', Date.now() - t0),
              runId,
              callId
            )
          )
          return text(shown.text + note + lost, shown.isError)
        }

        case 'list': {
          const r = await backend.list(input.hostId, gate.path ?? input.path, opts.signal)
          await reachability(input.hostId, hostName, r.ok ? undefined : r.error, callId)
          const shown = listResultText(r)
          const lost = await logOutcome(
            finishedEventFrom(
              shown.isError ? fileExec(false, '', shown.text, Date.now() - t0) : fileExec(true, shown.text, '', Date.now() - t0),
              runId,
              callId
            )
          )
          return text(shown.text + lost, shown.isError)
        }

        case 'write': {
          const p = gate.path ?? input.path
          if (input.content.includes(SECRET_MASK) && ctx.maskedReads?.has(`${input.hostId}\0${p}`)) {
            await ctx.log(refusedFinishedEvent(runId, callId, `refused at execution: ${MASKED_WRITE_REFUSED}`))
            return text(`Refused: ${MASKED_WRITE_REFUSED}.`, true)
          }
          const backup = ctx.runbook.policy.write?.backup === true
          const call = syslogCall(input, gate, callId)
          await hostLog(input.hostId, hostName, call, { event: 'start' })
          const r = await backend.write(input.hostId, p, input.content, backup, opts.signal)
          await reachability(input.hostId, hostName, r.ok ? undefined : r.error, callId)
          await hostLog(input.hostId, hostName, call, {
            event: 'end',
            result: { ok: r.ok, exitCode: r.ok ? 0 : 1, timedOut: false, durationMs: Date.now() - t0, ...(r.ok ? {} : { error: r.error }) }
          })
          const lostBackup =
            r.ok && r.backupPath
              ? await logOutcome({
                  kind: 'write.backup',
                  runId,
                  callId,
                  path: p,
                  backupPath: r.backupPath,
                  beforeSha256: r.beforeSha256 ?? '',
                  afterSha256: r.afterSha256
                })
              : ''
          const shown = writeResultText(r, p)
          const lost = await logOutcome(
            finishedEventFrom(
              shown.isError ? fileExec(false, '', shown.text, Date.now() - t0) : fileExec(true, shown.text, '', Date.now() - t0),
              runId,
              callId
            )
          )
          // One warning is enough when both lines were lost.
          return text(shown.text + (lost || lostBackup), shown.isError)
        }
      }
      return text('Refused: unknown ops tool.', true)
    } catch (e) {
      const err = failedExec(message(e))
      await ctx.log(finishedEventFrom(err, runId, callId)).catch(() => undefined)
      return text(`The ops tool failed: ${message(e)}`, true)
    } finally {
      linked?.dispose()
    }
  }

  /** `note`: one line of the diagnosis in the ledger. An invalid note is refused and not logged. */
  async function note(args: Record<string, unknown>): Promise<OpsToolResult> {
    try {
      const n = noteFrom(args)
      if ('error' in n) return text(`Refused: ${n.error}.`, true)
      if (ctx.abort.signal.aborted) return text('Refused: the run was stopped.', true)
      const logged = await ctx.log({ kind: 'note', runId, note: n })
      return logged.ok ? text(NOTE_ACK) : text('Refused: the ops ledger is unavailable, so the note was not kept.', true)
    } catch (e) {
      return text(`The ops tool failed: ${message(e)}`, true)
    }
  }

  let askSeq = 0

  /**
   * `ask_operator`: the operator runs the command in their own session and pastes the
   * output back, while this call waits. The ask is logged before the operator sees it,
   * and the answer (or the decline, or the stop that ends the wait) after.
   */
  async function askOperator(args: Record<string, unknown>): Promise<OpsToolResult> {
    try {
      const a = operatorAskFrom(args)
      if ('error' in a) return text(`Refused: ${a.error}.`, true)
      const entry = a.hostId !== undefined ? ctx.hosts.byId.get(a.hostId) : undefined
      if (a.hostId !== undefined && !entry) return text(`Refused: unknown hostId ${a.hostId}.`, true)
      if (!ctx.askOperator) return text(OPERATOR_NO_CHANNEL, true)
      if (ctx.abort.signal.aborted) return text('Refused: the run was stopped.', true)

      askSeq += 1
      const askId = `${runId}-ask-${askSeq}`
      const host = entry?.host.name
      const asked = await ctx.log({
        kind: 'operator.asked',
        runId,
        askId,
        cmd: a.cmd,
        why: a.why,
        ...(a.hostId !== undefined ? { hostId: a.hostId } : {}),
        ...(host !== undefined ? { host } : {}),
        ...(a.expect !== undefined ? { expect: a.expect } : {})
      })
      if (!asked.ok) return text('Refused: the ops ledger is unavailable, so the operator was not asked.', true)

      const raw = await ctx.askOperator({
        runId,
        askId,
        cmd: a.cmd,
        why: a.why,
        ...(a.hostId !== undefined ? { hostId: a.hostId } : {}),
        ...(host !== undefined ? { hostName: host } : {}),
        ...(a.expect !== undefined ? { expect: a.expect } : {})
      })
      // An answer that lands after a stop is not taken.
      const answer = raw === null || ctx.abort.signal.aborted ? null : operatorOutput(raw)
      await ctx.log({ kind: 'operator.answered', runId, askId, ...(answer ?? { declined: true as const }) })
      return text(operatorAnswerText(answer), answer === null)
    } catch (e) {
      return text(`The ops tool failed: ${message(e)}`, true)
    }
  }

  const runsInScope = (limit: number): ReturnType<typeof earlierRunsInScope> => earlierRunsInScope(ctx, limit)

  /**
   * `past_interventions` (INTERVENTION_HISTORY_PLAN §2, §4): the list of earlier runs in
   * scope, or one of them as a briefing. Reads the local ledger only. A read is logged as
   * `history.read` before the model sees it, and one that cannot be logged is not shown,
   * so the ledger holds everything the model read. A refusal (bad id, out of scope) shows
   * nothing, so it is not logged.
   */
  async function pastInterventions(args: Record<string, unknown>): Promise<OpsToolResult> {
    try {
      const ref = args.runId
      if (ref !== undefined && (typeof ref !== 'string' || !HISTORY_RUN_ID_RE.test(ref))) {
        return text('Refused: runId must be a run id (letters, digits, _ and -, at most 64).', true)
      }
      if (ctx.abort.signal.aborted) return text('Refused: the run was stopped.', true)

      const unavailable = (error: string): OpsToolResult => text(`The ops ledger could not be read: ${error}`, true)
      const shown = async (body: string, refRunId?: string): Promise<OpsToolResult> => {
        const logged = await ctx.log({ kind: 'history.read', runId, ...(refRunId !== undefined ? { refRunId } : {}) })
        return logged.ok ? text(body) : text('Refused: the ops ledger is unavailable, so the history read was not recorded or shown.', true)
      }

      if (ref === undefined) {
        const r = await runsInScope(HISTORY_SCAN_LIMIT)
        if (!r.ok) return unavailable(r.error)
        return await shown(historyListText(r.runs.slice(0, HISTORY_LIST_MAX)))
      }

      // In scope means listed: the same runs the list offers, looked up further back.
      const all = await runsInScope(RUN_LIST_MAX)
      if (!all.ok) return unavailable(all.error)
      const item = all.runs.find((r) => r.runId === ref)
      if (!item) return text(`Run ${ref} is not an earlier intervention on a host this run may reach.`, true)

      const run = await ctx.ledger.readRun(ref, new Date(item.startedAt))
      if (!run.ok) return unavailable(run.error)

      // The runs it itself resumed, nearest first; one line each in the briefing.
      const ancestors: OpsAuditLine[][] = []
      const seen = new Set([ref, runId])
      let next = item.resumesRunId
      let around = new Date(item.startedAt)
      while (next !== undefined && !seen.has(next) && ancestors.length < BRIEFING_MAX_ANCESTORS) {
        seen.add(next)
        const a = await ctx.ledger.readRun(next, around)
        const start = a.ok ? a.lines.find((l) => l.event.kind === 'run.start') : undefined
        if (!a.ok || start?.event.kind !== 'run.start') break
        ancestors.push(a.lines)
        next = start.event.resumesRunId
        around = new Date(start.at)
      }

      return await shown(renderBriefing(run.lines, ancestors, { resumedBy: resumedByOf(all.runs, ref) }), ref)
    } catch (e) {
      return text(`The ops tool failed: ${message(e)}`, true)
    }
  }

  return {
    note,
    ask_operator: askOperator,
    past_interventions: pastInterventions,
    run: (a, c) => handle('run', a, false, c?.signal),
    script: (a, c) => handle('script', a, false, c?.signal),
    operatorScript: (a) => handle('script', a, true),
    read: (a, c) => handle('read', a, false, c?.signal),
    list: (a, c) => handle('list', a, false, c?.signal),
    write: (a, c) => handle('write', a, false, c?.signal),
    // canUseTool asked the operator and logged plan.approved before this can run.
    propose_plan: async () =>
      ctx.planApproved ? text(planApprovedText(ctx.planSteps ?? [], ctx.skippedSteps)) : text(`Refused: ${PLAN_FIRST_REASON}.`, true)
  }
}

// ─── Hosts ──────────────────────────────────────────────────────────────────────

/** The run's hosts as the shared tool definitions list them: only its own host when the
 *  intervention is locked to one, so the model is not offered hosts it would be refused. */
export function opsToolHosts(ctx: OpsRunContext): OpsToolHost[] {
  const scope = ctx.scope
  return [...ctx.hosts.byId.values()]
    .filter((h) => scope?.kind !== 'host' || h.host.id === scope.hostId)
    .map((h) => ({ id: h.host.id, name: h.host.name, groups: [...h.groups] }))
}

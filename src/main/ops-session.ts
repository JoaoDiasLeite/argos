/**
 * One ops session (docs/OPS_AGENT_PLAN.md §1, §4, §5, §9 Phase 5): a terminal CLI reaches
 * it through ops-bridge.ts (a stdio relay over a local socket). One code path for runbook
 * load, reachability, `run.start`, the gate-and-log decision, the plan-first rule, the
 * sudo password, the approval and `run.end`.
 *
 * - `canUseTool` is the decision: it runs the gate and logs it BEFORE anything executes.
 *   The bridge calls it through `callOpsTool`.
 * - `tools` are the handlers that execute an allowed call and log its start and end.
 *
 * No Electron here: loading the runbook and re-reading scripts touch the stored-host
 * list (ssh.ts → electron), so index.ts injects them. The tests drive whole runs against
 * the fake backend and a ledger in a temp folder.
 */
import { randomBytes, randomUUID } from 'crypto'
import { classify } from './ops-gate-pure'
import {
  callKey,
  localToolVerdict,
  makeCallBook,
  mcpInputToOpsInput,
  OPS_ASK_OPERATOR_TOOL,
  OPS_NOTE_TOOL,
  OPS_PAST_INTERVENTIONS_TOOL,
  OPS_PLAN_TOOL,
  opsHostsFor,
  planRequired,
  opsToolFromSdkName,
  PLAN_FIRST_REASON,
  PLAN_REJECTED_MESSAGE,
  classifyPlanSteps,
  planApprovalContext,
  planStepsFrom,
  type OpsPlanStep,
  planTextFor,
  callPlanLine,
  callWhy,
  planInputWithoutSkips,
  planSkips,
  skippedCommandLines,
  STEP_SKIPPED_REASON,
  toApprovalContext,
  UNANSWERED_MESSAGES,
  unansweredCause,
  type ApprovalOpsContext,
  type CallBook
} from './ops-run-pure'
import { createOpsToolHandlers, opsToolHosts, type OpsToolHandlers } from './ops-tools'
import { OPS_BRIDGE_TOOLS, type OpsBridgeTool } from './ops-tool-defs-pure'
import type { LoadedRunbook, LoadRunbookResult } from './ops-runbook-pure'
import type { OpsExecutor } from './ops-exec-pure'
import type { OpsLedger } from './ops-audit'
import { hostApprovalContext, hostDeniedReason, outOfScopeReason, scopeVerdict } from './ops-scope-pure'
import { opsRunHold } from './ssh-holds-pure'
import { maskAuditEvent } from './ops-secrets-pure'
import type { OpsAuditEvent, OpsAuditLine, OpsHostRef, OpsLoggedPlanStep, OpsRunBy, OpsScope, OpsToolName } from './ops-types'
import { makeT, type TFunction } from '../shared/i18n'

export type { ApprovalOpsContext } from './ops-run-pure'

/** The gate's verdict on one tool call. */
export type CanUseToolResult =
  | { behavior: 'allow'; updatedInput: Record<string, unknown> }
  | { behavior: 'deny'; message: string }

/** `signal`: the CLI withdrew this one call (Esc, its tool timeout); the prompt it waits on ends as cancelled. */
export type CanUseTool = (toolName: string, input: Record<string, unknown>, call?: { signal?: AbortSignal }) => Promise<CanUseToolResult>

/** How long each host gets to answer before the run refuses to start (plan §4). */
export const OPS_REACH_TIMEOUT_MS = 15_000

export type ReadScriptFn = (
  runbook: LoadedRunbook,
  name: string
) => Promise<{ ok: true; content: Buffer; sha256: string } | { ok: false; error: string }>

/**
 * The approval prompt. `signal` aborts when the call it is for is withdrawn; the prompt
 * then goes away as on a stop. `unanswered`: the prompt ended without the operator's
 * answer (a stop or a withdrawal resolved it), so its `allow: false` is nobody's refusal.
 */
export type OpsAskFn = (
  req: {
    tool: string
    input: Record<string, unknown>
    ops: ApprovalOpsContext
  },
  signal?: AbortSignal
) => Promise<{ allow: boolean; stop?: boolean; skipSteps?: number[]; unanswered?: boolean }>

/** Ask the operator for a secret (the sudo password of a host). null = declined or stopped. */
export type OpsAskSecretFn = (req: { hostId: string; hostName: string; prompt: string }) => Promise<string | null>

/**
 * Ask the operator to run a command in their own SSH session and paste its output
 * (ask_operator). Resolves with the output, or null when declined or the run stops.
 */
export type OpsAskOperatorFn = (req: {
  runId: string
  askId: string
  cmd: string
  why: string
  hostId?: string
  hostName?: string
  expect?: string
}) => Promise<string | null>

/** Who runs the intervention and as whom it reaches each host, for the host's syslog lines. */
export interface OpsSyslogOptions {
  /** The operator at the Argos machine. */
  operator: string
  /** The SSH user a host is reached as. */
  sshUser: (hostId: string) => string
}

/** The run's syslog bookkeeping: the logger probe per host, and the hosts already warned about. */
export interface OpsSyslogState extends OpsSyslogOptions {
  /** hostId → why the host cannot take lines, or null when it can. Probed once per host. */
  probes: Map<string, Promise<string | null>>
  warned: Set<string>
}

export interface OpsRunContext {
  runId: string
  appSessionId: string
  runbook: LoadedRunbook
  executor: OpsExecutor
  ledger: OpsLedger
  hosts: ReturnType<typeof opsHostsFor>
  abort: AbortController
  /**
   * Per-host sudo passwords for this run, in memory only (plan §4, "Session-level
   * sudo"): asked once per host through `askSecret`, used on stdin with `sudo -S`, and
   * cleared by finishOpsRun. Never logged.
   */
  sudoPasswords: Map<string, string>
  /** The masked prompt for a sudo password. Absent → a sudo that wants one tells the model to stop. */
  askSecret?: OpsAskSecretFn
  /** The operator's own terminal for a command the model may not run. Absent → the model is told to list it in its reply. */
  askOperator?: OpsAskOperatorFn
  /**
   * false for a read-only runbook (planRequired in ops-run-pure.ts): its calls do not wait
   * for a plan, though a propose_plan still goes to the operator the same way.
   */
  planRequired: boolean
  /**
   * Set once the operator approves a `propose_plan` (plan §1.7). Until then every other
   * ops call is refused when a plan is required; a rejected later plan clears it again.
   */
  planApproved: boolean
  /** The last approved plan's steps, one per line. */
  planText?: string
  /**
   * The steps the operator skipped when approving the last plan (0-based), and their
   * canonical command lines: a run or script matching one is refused. Replaced by the
   * next approved plan.
   */
  skippedSteps: number[]
  skippedCommands: Set<string>
  /** Hosts whose sudo refused the operator's password in this run, and how many times
   *  (ops-tools.ts): the next prompt says so, and after SUDO_MAX_REFUSALS none is asked. */
  sudoRefusals?: Map<string, number>
  /** Hosts the operator was told are unreachable, until a call reaches them again. */
  unreachableHosts?: Set<string>
  /** A call found a host unreachable: for the operator (the model is told in the result). */
  onHostUnreachable?: (hostName: string) => void
  /** Words what the operator reads (the sudo prompt). Absent: English. */
  t?: TFunction
  /** Files (`hostId\0path`) this run read with values masked: a write of one that still
   *  holds the mask is refused (ops-tools.ts). Created on first use. */
  maskedReads?: Set<string>
  /** The last approved plan as classified, so the approval text can name steps by title. */
  planSteps?: OpsPlanStep[]
  /** canUseTool parks each decided call's id here; the tool handler takes it. */
  calls: CallBook
  readScript: ReadScriptFn
  /** Append to the ledger and tell the live timeline. Never throws. The common secret
   *  forms in commands, tool inputs and plans are masked first (ops-secrets-pure.ts). */
  log: (event: OpsAuditEvent) => Promise<{ ok: true } | { ok: false; error: string }>
  /**
   * The key of the hash that stands in for a masked command, in the ledger and in the
   * host's syslog line. Made fresh for each run and never written, so the hash cannot be
   * reversed by trying passwords against the masked line.
   */
  secretKey: Uint8Array
  /** Set once run.end is written, so a result and a later catch do not both log it. */
  ended: boolean
  /** The intervention's scope (INTERVENTIONS_PLAN §2). Absent: every runbook host, no host prompt. */
  scope?: OpsScope
  /** Open scope: hosts the operator allowed or refused for this run, by id. */
  approvedHosts: Set<string>
  deniedHosts: Set<string>
  /** Open scope: the host prompt in flight per host, so two calls on a new host ask once. */
  hostAsks: Map<string, Promise<HostVerdict>>
  /** Present: every execution also leaves start/end lines in the host's syslog. */
  syslog?: OpsSyslogState
}

export interface OpsSessionOptions {
  /** The terminal's id: what `ops:event` and the ledger key on. */
  appSessionId: string
  runbookPath: string
  /** Which hosts this intervention may touch. Absent: every runbook host, as before interventions. */
  scope?: OpsScope
  /** The operator's description of the intervention, and its ticket and client; logged on run.start. */
  task?: string
  ticket?: string
  client?: string
  /** The diagnosis run this intervention follows (a handover); logged on run.start. */
  parentRunId?: string
  /** The earlier run this one resumes, the ones picked as related, and the Claude session
   *  the terminal pinned or resumed; all logged on run.start (INTERVENTION_HISTORY_PLAN §3). */
  resumesRunId?: string
  relatedRunIds?: string[]
  cliSessionId?: string
  /** The CLI that runs the session (the ledger's `run.start.model`). */
  model: string
  /** Who runs it, logged on run.start. */
  by?: OpsRunBy
  account?: string
  ledger: OpsLedger
  executor: OpsExecutor
  abort: AbortController
  loadRunbook: (dir: string) => Promise<LoadRunbookResult>
  readScript: ReadScriptFn
  /** The approval pipeline for `ask` decisions. Absent → every ask is a deny. */
  ask?: OpsAskFn
  /** The masked prompt for a host's sudo password. Absent → never asked. */
  askSecret?: OpsAskSecretFn
  /** The "run this for me" card of ask_operator. Absent → no operator channel. */
  askOperator?: OpsAskOperatorFn
  /** `user@host:port` for the modal header. Default: the host's address. */
  hostAddress?: (hostId: string) => string
  /** Every ledger line written for this run, for the live `ops:event` timeline. */
  onEvent?: (line: OpsAuditLine) => void
  /**
   * A ledger line of this run could not be written (ARCH-16): for the operator, since a
   * call that already ran cannot be taken back and its record is now missing. Calls whose
   * record must come first are refused either way.
   */
  onLedgerError?: (error: string) => void
  /** A call found a host unreachable mid-run: for the operator, once per host until it answers again. */
  onHostUnreachable?: (hostName: string) => void
  runId?: string
  /** Leave a syslog line on the host for every execution. Absent: the ledger is the only record. */
  syslog?: OpsSyslogOptions
  /**
   * Words what the operator reads (a refused start, the plan preview's reasons). Absent:
   * English. What goes to the model or the ledger is English either way.
   */
  t?: TFunction
}

export interface OpsSession {
  ctx: OpsRunContext
  /** The gate's decision for one tool call, by its SDK name (`mcp__ops__run`, …). Logs before anything runs. */
  canUseTool: CanUseTool
  /** The same gate for the operator's own script run: no plan to wait for. */
  operatorCanUseTool: CanUseTool
  /** The functions that execute an allowed call; callOpsTool runs these after an allow. */
  tools: OpsToolHandlers
}

export type OpenOpsSessionResult = ({ ok: true } & OpsSession) | { ok: false; error: string }

/** The client-facing step title of a file call whose gate gave none (pt-PT, like the report). */
export const DEFAULT_FILE_TITLES: Partial<Record<OpsToolName, string>> = {
  read: 'Leitura de um ficheiro de configuração',
  list: 'Listagem de uma pasta',
  write: 'Alteração de um ficheiro de configuração'
}

const message = (e: unknown): string => (e instanceof Error ? e.message : String(e))

/** Why a call is refused when a line that must come before it could not be written. */
const LEDGER_UNAVAILABLE_REASON = 'the ops ledger is unavailable, so no call can run'

/** The open-scope host prompt's outcome for a call (hostVerdict). */
type HostVerdict = 'allow' | 'deny' | 'stop' | 'none' | 'unlogged'

/** `p`, or `onAbort` as soon as `signal` aborts (p keeps running; its result is dropped). */
function untilAborted<T, U>(p: Promise<T>, signal: AbortSignal | undefined, onAbort: U): Promise<T | U> {
  if (!signal) return p
  if (signal.aborted) return Promise.resolve(onAbort)
  return new Promise<T | U>((resolve, reject) => {
    const done = (): void => resolve(onAbort)
    signal.addEventListener('abort', done, { once: true })
    p.then(
      (v) => {
        signal.removeEventListener('abort', done)
        resolve(v)
      },
      (e) => {
        signal.removeEventListener('abort', done)
        reject(e)
      }
    )
  })
}

const tEn = makeT('en')
const tOf = (opts: OpsSessionOptions): TFunction => opts.t ?? tEn

/**
 * Load the runbook, check every host answers, and log `run.start`. A refusal comes back
 * as `{ ok: false }`; a host that does not answer is refused before anything is logged.
 */
export async function openOpsSession(opts: OpsSessionOptions): Promise<OpenOpsSessionResult> {
  const t = tOf(opts)
  try {
    const loaded = await opts.loadRunbook(opts.runbookPath)
    if (!loaded.ok) {
      const list = loaded.errors?.length ? `\n${loaded.errors.map((e) => `- ${e}`).join('\n')}` : ''
      return { ok: false, error: `${loaded.error}${list}` }
    }
    const runbook = loaded.runbook
    if (runbook.hosts.length === 0) {
      return { ok: false, error: t('runbook.session.noHosts', { name: runbook.ref.name }) }
    }
    // A locked intervention reaches and records only its host; the others stay known to
    // the gate so a call naming one is refused with the scope's reason, not as unknown.
    const scope = opts.scope
    const inReach = scope?.kind === 'host' ? runbook.hosts.filter((h) => h.host.id === scope.hostId) : runbook.hosts
    if (scope?.kind === 'host' && inReach.length === 0) {
      return { ok: false, error: t('runbook.session.hostNotInRunbook', { name: runbook.ref.name }) }
    }

    // Reachability before anything is logged or the model is called. Once, no retry: on a
    // client VPN a retry loop is a lockout waiting to happen.
    const reach = await Promise.all(
      inReach.map(async (h) => {
        try {
          return { h, r: await opts.executor.backend.reachable(h.host.id, OPS_REACH_TIMEOUT_MS) }
        } catch (e) {
          return { h, r: { ok: false, message: message(e) } }
        }
      })
    )
    const down = reach.find((x) => !x.r.ok)
    if (down) return { ok: false, error: t('runbook.session.unreachable', { host: down.h.host.name, error: down.r.message }) }

    const runId = opts.runId ?? randomUUID()
    const needsPlan = planRequired(runbook.policy)
    const failed = (error: string): { ok: false; error: string } => {
      try {
        opts.onLedgerError?.(error)
      } catch {
        // Telling the operator must never stop the gate from refusing.
      }
      return { ok: false, error }
    }
    const secretKey = randomBytes(32)
    const log: OpsRunContext['log'] = async (event) => {
      try {
        const r = await opts.ledger.append(maskAuditEvent(event, secretKey))
        if (!r.ok) return failed(r.error)
        if (opts.onEvent) {
          try {
            opts.onEvent(JSON.parse(r.raw) as OpsAuditLine)
          } catch {
            // The timeline is a view; the ledger line is already on disk.
          }
        }
        return { ok: true }
      } catch (e) {
        return failed(message(e))
      }
    }

    const started = await log({
      kind: 'run.start',
      runId,
      appSessionId: opts.appSessionId,
      runbook: runbook.ref,
      hosts: inReach.map((h) => h.host),
      model: opts.model,
      ...(opts.account ? { account: opts.account } : {}),
      ...(opts.task?.trim() ? { task: opts.task.trim() } : {}),
      ...(opts.ticket?.trim() ? { ticket: opts.ticket.trim() } : {}),
      ...(opts.client?.trim() ? { client: opts.client.trim() } : {}),
      ...(scope ? { scope } : {}),
      ...(needsPlan ? {} : { planRequired: false as const }),
      ...(opts.parentRunId ? { parentRunId: opts.parentRunId } : {}),
      ...(opts.resumesRunId ? { resumesRunId: opts.resumesRunId } : {}),
      ...(opts.relatedRunIds?.length ? { relatedRunIds: opts.relatedRunIds } : {}),
      ...(opts.cliSessionId ? { cliSessionId: opts.cliSessionId } : {}),
      ...(opts.by ? { by: opts.by } : {})
    })
    if (!started.ok) return { ok: false, error: t('runbook.session.ledgerUnavailable', { error: started.error }) }

    const ctx: OpsRunContext = {
      runId,
      appSessionId: opts.appSessionId,
      runbook,
      executor: opts.executor,
      ledger: opts.ledger,
      hosts: opsHostsFor(runbook),
      abort: opts.abort,
      sudoPasswords: new Map(),
      ...(opts.askSecret ? { askSecret: opts.askSecret } : {}),
      ...(opts.askOperator ? { askOperator: opts.askOperator } : {}),
      planRequired: needsPlan,
      planApproved: false,
      skippedSteps: [],
      skippedCommands: new Set(),
      calls: makeCallBook(runId),
      readScript: opts.readScript,
      log,
      secretKey,
      ended: false,
      ...(scope ? { scope } : {}),
      approvedHosts: new Set(),
      deniedHosts: new Set(),
      hostAsks: new Map(),
      ...(opts.syslog ? { syslog: { ...opts.syslog, probes: new Map(), warned: new Set() } } : {}),
      ...(opts.onHostUnreachable ? { onHostUnreachable: opts.onHostUnreachable } : {}),
      t
    }

    const canUseTool = makeOpsCanUseTool(ctx, opts)
    const operatorCanUseTool = makeOpsCanUseTool(ctx, opts, true)
    const tools = createOpsToolHandlers(ctx)
    // The run holds the pooled connection of every host it may reach until finishOpsRun, so a
    // Remote Session tab closing on one of them does not end it under a command (ARCH-17).
    // Taken last: from here the caller has the ctx, and every end of a run goes through
    // finishOpsRun, which lets go.
    for (const h of inReach) opts.executor.backend.hold?.(h.host.id, opsRunHold(runId))
    return { ok: true, ctx, canUseTool, operatorCanUseTool, tools }
  } catch (e) {
    return { ok: false, error: t('runbook.session.startFailed', { error: message(e) }) }
  }
}

/**
 * One tool call from the terminal bridge: canUseTool's decision, then, when it allows,
 * the handler on the same input. `tool` is the bare name (`run`, `propose_plan`, …).
 */
export async function callOpsTool(
  session: OpsSession,
  tool: string,
  args: Record<string, unknown> | undefined,
  signal?: AbortSignal
): Promise<{ text: string; isError: boolean }> {
  if (!(OPS_BRIDGE_TOOLS as readonly string[]).includes(tool)) return { text: `Refused: unknown ops tool ${tool}.`, isError: true }
  const name = tool as OpsBridgeTool
  const input = args && typeof args === 'object' && !Array.isArray(args) ? args : {}
  try {
    const verdict = await session.canUseTool(`mcp__ops__${name}`, input, { signal })
    if (verdict.behavior !== 'allow') return { text: verdict.message, isError: true }
    // The plan tool's allow carries the plan minus the skipped steps; the others pass the input through.
    const r = await session.tools[name](verdict.updatedInput, { signal })
    return { text: r.content.map((c) => c.text).join('\n'), isError: r.isError === true }
  } catch (e) {
    return { text: `The ops tool failed: ${message(e)}`, isError: true }
  }
}

/** A runbook script as the Scripts list shows it. */
export interface OpsScriptInfo {
  name: string
  title: string
  class: 'read' | 'mutate'
  /** Names of the hosts it can run on in this intervention. */
  hosts: { id: string; name: string }[]
  /** 0 when the script takes no arguments. */
  maxArgs: number
  argPattern?: string
}

/** The policy's scripts, each with the hosts of this run that its groups reach (scope honoured). */
export function listOperatorScripts(ctx: OpsRunContext): OpsScriptInfo[] {
  const scope = ctx.scope
  return (ctx.runbook.policy.scripts ?? []).map((s) => {
    const hosts = [...ctx.hosts.byId.values()]
      .filter((h) => (scope?.kind !== 'host' || h.host.id === scope.hostId) && h.groups.some((g) => s.hosts.includes(g)))
      .map((h) => ({ id: h.host.id, name: h.host.name }))
    return {
      name: s.name,
      title: s.title ?? s.name,
      class: s.class,
      hosts,
      maxArgs: s.args?.max ?? 0,
      ...(s.args?.pattern ? { argPattern: s.args.pattern } : {})
    }
  })
}

/**
 * The operator's click on a script: the same gate, approvals and ledger lines as a call
 * from the model, minus the plan the model must propose first.
 */
export async function runOperatorScript(
  session: OpsSession,
  name: string,
  hostId: string,
  args: string[]
): Promise<{ text: string; isError: boolean }> {
  try {
    const input = { hostId, name, args }
    const verdict = await session.operatorCanUseTool('mcp__ops__script', input)
    if (verdict.behavior !== 'allow') return { text: verdict.message, isError: true }
    const r = await session.tools.operatorScript(verdict.updatedInput)
    return { text: r.content.map((c) => c.text).join('\n'), isError: r.isError === true }
  } catch (e) {
    return { text: `The ops tool failed: ${message(e)}`, isError: true }
  }
}

/**
 * The session as the terminal bridge sees it: what `hello` tells the relay (enough to
 * describe the tools) and the call pipeline.
 */
export function bridgeSessionFor(session: OpsSession): {
  hello(): { runbook: string; hosts: { id: string; name: string; groups: string[] }[]; tools: string[]; planRequired: boolean }
  call(tool: string, args: Record<string, unknown> | undefined, signal?: AbortSignal): Promise<{ text: string; isError: boolean }>
} {
  return {
    hello: () => ({
      runbook: session.ctx.runbook.ref.name,
      hosts: opsToolHosts(session.ctx),
      tools: [...OPS_BRIDGE_TOOLS],
      planRequired: session.ctx.planRequired
    }),
    call: (tool, args, signal) => callOpsTool(session, tool, args, signal)
  }
}

/**
 * `operator`: the call is the operator's own click (a script run from the Scripts list),
 * so there is no model whose plan the operator has yet to see. Everything else about the
 * gate (policy, scope, approvals, the ledger) is unchanged.
 */
function makeOpsCanUseTool(ctx: OpsRunContext, opts: OpsSessionOptions, operator = false): CanUseTool {
  const { runId } = ctx
  const deny = (msg: string) => ({ behavior: 'deny' as const, message: msg })

  return async (toolName, input, call) => {
    const signal = call?.signal
    try {
      if (toolName === OPS_PLAN_TOOL) return await decidePlan(ctx, opts, toolName, input, signal)
      // None of these reaches a host: no gate, no plan, no scope. Their handlers check the
      // input (past_interventions holds itself to the run's scope) and write their own
      // ledger lines.
      if (toolName === OPS_NOTE_TOOL || toolName === OPS_ASK_OPERATOR_TOOL || toolName === OPS_PAST_INTERVENTIONS_TOOL) {
        return operator ? deny(`${toolName} is not an operator action.`) : { behavior: 'allow' as const, updatedInput: input }
      }

      const tool = opsToolFromSdkName(toolName)
      if (!tool) {
        const v = localToolVerdict(toolName, input, ctx.runbook.ref.path)
        return v.allow ? { behavior: 'allow' as const, updatedInput: input } : deny(v.reason)
      }

      const parsed = mcpInputToOpsInput(tool, input)
      if ('error' in parsed) {
        // Still logged in full: a malformed call is also something the model tried.
        const callId = ctx.calls.fresh()
        const hostId = typeof input?.hostId === 'string' ? input.hostId : ''
        await ctx.log({
          kind: 'call.decided',
          runId,
          callId,
          tool,
          hostId,
          host: ctx.hosts.byId.get(hostId)?.host.name ?? hostId,
          rawInput: input,
          class: 'mutate',
          decision: 'deny',
          reason: parsed.error
        })
        return deny(`Refused: ${parsed.error}.`)
      }

      const entry = ctx.hosts.byId.get(parsed.hostId)
      // A locked scope is absolute, so it comes before the gate: another host is refused
      // whatever the policy says. A host outside the policy is left to the gate.
      if (entry && ctx.scope?.kind === 'host' && scopeVerdict(ctx.scope, parsed.hostId, ctx.approvedHosts) === 'deny') {
        const reason = outOfScopeReason(entry.host.name)
        await ctx.log({
          kind: 'call.decided',
          runId,
          callId: ctx.calls.fresh(),
          tool,
          hostId: parsed.hostId,
          host: entry.host.name,
          rawInput: input,
          class: 'mutate',
          decision: 'deny',
          reason
        })
        return deny(`Refused: ${reason}.`)
      }
      const gate = classify(parsed, ctx.runbook.policy, entry?.host ?? null, entry?.groups ?? [])

      if (ctx.planRequired && !ctx.planApproved && !operator) {
        // Plan first (§1.7): nothing reaches a host before the operator has seen the
        // whole plan. Logged like any deny, with what the gate would have run. A read-only
        // runbook skips this: every call is still gated and logged on its own.
        await ctx.log({
          kind: 'call.decided',
          runId,
          callId: ctx.calls.fresh(),
          tool,
          hostId: parsed.hostId,
          host: entry?.host.name ?? parsed.hostId,
          rawInput: input,
          ...(gate.argv ? { argv: gate.argv } : {}),
          ...(gate.path ? { path: gate.path } : {}),
          class: gate.class,
          decision: 'deny',
          reason: PLAN_FIRST_REASON
        })
        return deny(`Refused: ${PLAN_FIRST_REASON}.`)
      }

      // A step the operator skipped stays skipped, whatever the rules would allow.
      const line = callPlanLine(parsed, gate)
      if (!operator && line !== undefined && ctx.skippedCommands.has(line)) {
        await ctx.log({
          kind: 'call.decided',
          runId,
          callId: ctx.calls.fresh(),
          tool,
          hostId: parsed.hostId,
          host: entry?.host.name ?? parsed.hostId,
          rawInput: input,
          ...(gate.argv ? { argv: gate.argv } : {}),
          class: gate.class,
          decision: 'deny',
          reason: STEP_SKIPPED_REASON
        })
        return deny(`Refused: ${STEP_SKIPPED_REASON}.`)
      }

      // Open scope: the first call on a host asks the operator once for the run. Not for a
      // call the gate refuses anyway, and not before the plan is approved (above).
      if (entry && ctx.scope?.kind === 'open' && gate.decision !== 'deny') {
        // The host prompt is the run's, shared by every call on that host: a withdrawn
        // call stops waiting for it, and the prompt stays for the run to answer.
        const verdict = await untilAborted(hostVerdict(ctx, opts, entry.host, parsed.hostId), signal, 'cancelled' as const)
        if (verdict !== 'allow') {
          const reason =
            verdict === 'none'
              ? 'no operator is available to allow this host'
              : verdict === 'cancelled'
                ? 'the call was withdrawn while the host prompt was open'
                : verdict === 'unlogged'
                  ? LEDGER_UNAVAILABLE_REASON
                  : hostDeniedReason(entry.host.name)
          await ctx.log({
            kind: 'call.decided',
            runId,
            callId: ctx.calls.fresh(),
            tool,
            hostId: parsed.hostId,
            host: entry.host.name,
            rawInput: input,
            ...(gate.argv ? { argv: gate.argv } : {}),
            ...(gate.path ? { path: gate.path } : {}),
            class: gate.class,
            decision: 'deny',
            reason
          })
          if (verdict === 'stop') {
            ctx.abort.abort()
            return deny('Denied by the operator, who stopped the run.')
          }
          if (verdict === 'cancelled') return deny(UNANSWERED_MESSAGES['call-cancelled'])
          return deny(`Refused: ${reason}.`)
        }
      }

      const key = callKey(parsed)
      const callId = ctx.calls.open(key)
      // read/list/write rules carry no title, so the client report would have nothing but
      // a path to show; these say what the step is without naming it.
      const title = gate.title ?? DEFAULT_FILE_TITLES[tool]

      // Logged before anything runs, so a crash mid-call still leaves the intent on disk.
      const decided = await ctx.log({
        kind: 'call.decided',
        runId,
        callId,
        tool,
        hostId: parsed.hostId,
        host: entry?.host.name ?? parsed.hostId,
        rawInput: input,
        ...(gate.argv ? { argv: gate.argv } : {}),
        ...(gate.path ? { path: gate.path } : {}),
        class: gate.class,
        decision: gate.decision,
        reason: gate.reason,
        ...(gate.rule !== undefined ? { rule: gate.rule } : {}),
        ...(title !== undefined ? { title } : {}),
        ...(gate.scriptSha256 !== undefined ? { scriptSha256: gate.scriptSha256 } : {}),
        ...(gate.denylist !== undefined ? { denylist: gate.denylist } : {}),
        ...(gate.reveal ? { reveal: true as const } : {})
      })
      if (!decided.ok) {
        ctx.calls.take(key)
        return deny(`Refused: ${LEDGER_UNAVAILABLE_REASON}.`)
      }

      if (gate.decision === 'deny' || !entry) {
        ctx.calls.take(key)
        return deny(`Refused by the runbook policy: ${gate.reason}.`)
      }
      if (gate.decision === 'allow') return { behavior: 'allow' as const, updatedInput: input }

      // ask. Every line up to the operator's allow is written before the call may run: one
      // that cannot be refuses the call, as call.decided does (ARCH-16).
      if (!(await ctx.log({ kind: 'call.asked', runId, callId })).ok) {
        ctx.calls.take(key)
        return deny(`Refused: ${LEDGER_UNAVAILABLE_REASON}.`)
      }
      let answer: { allow: boolean; stop?: boolean; unanswered?: boolean } = { allow: false }
      let shown = false
      if (opts.ask && !ctx.abort.signal.aborted && !signal?.aborted) {
        shown = true
        const address = opts.hostAddress ? opts.hostAddress(parsed.hostId) : entry.host.host
        answer = await opts.ask(
          {
            tool: toolName,
            input,
            ops: toApprovalContext(
              gate,
              entry.host,
              address,
              tool,
              ctx.runbook.ref.name,
              ctx.executor.queuedBehind(parsed.hostId),
              callWhy(input)
            )
          },
          signal
        )
      }
      // The modal may not edit an ops call: the gate decided on this exact input, so
      // whatever runs is this input, and updatedInput is never taken.
      if (answer.allow && !ctx.abort.signal.aborted && !signal?.aborted) {
        // The operator's yes is the call's authority: unrecorded, the call does not run.
        if (!(await ctx.log({ kind: 'call.answered', runId, callId, answer: 'allow' })).ok) {
          ctx.calls.take(key)
          return deny(`Refused: ${LEDGER_UNAVAILABLE_REASON}.`)
        }
        return { behavior: 'allow' as const, updatedInput: input }
      }
      ctx.calls.take(key)
      // Only a real answer is the operator's: a prompt never shown, or ended by a stop or
      // a withdrawal, is recorded as cancelled with why, not as a refusal.
      const cause = unansweredCause({
        answered: shown && !answer.unanswered,
        allow: answer.allow,
        runStopped: ctx.abort.signal.aborted,
        callCancelled: signal?.aborted === true
      })
      if (cause) {
        await ctx.log({ kind: 'call.answered', runId, callId, answer: 'cancelled', cause })
        return deny(UNANSWERED_MESSAGES[cause])
      }
      if (answer.stop) {
        await ctx.log({ kind: 'call.answered', runId, callId, answer: 'stop' })
        ctx.abort.abort()
        return deny('Denied by the operator, who stopped the run.')
      }
      await ctx.log({ kind: 'call.answered', runId, callId, answer: 'deny' })
      return deny('Denied by the operator.')
    } catch (e) {
      return deny(`Refused: the ops gate failed: ${message(e)}`)
    }
  }
}

/**
 * Open scope: whether this run may touch a host, asking the operator the first time and
 * logging the answer (`host.approved` / `host.denied`). A refusal holds for the rest of
 * the run; a stop is a refusal that also ends the run. 'none': nobody to ask (no ask hook,
 * or the run is already stopping), which refuses this call without recording an answer.
 * 'unlogged': the operator allowed the host but host.approved could not be written, so
 * the host stays unapproved and this call is refused (ARCH-16); the next call asks again.
 * Calls that arrive while the prompt is open wait for the same answer.
 */
async function hostVerdict(
  ctx: OpsRunContext,
  opts: OpsSessionOptions,
  host: OpsHostRef,
  hostId: string
): Promise<HostVerdict> {
  if (!ctx.scope) return 'allow'
  const v = scopeVerdict(ctx.scope, hostId, ctx.approvedHosts, ctx.deniedHosts)
  if (v !== 'ask') return v
  const ask = opts.ask
  if (!ask || ctx.abort.signal.aborted) return 'none'
  let pending = ctx.hostAsks.get(hostId)
  if (!pending) {
    pending = (async () => {
      const address = opts.hostAddress ? opts.hostAddress(hostId) : host.host
      const answer = await ask({
        tool: 'mcp__ops__host',
        input: { hostId },
        ops: hostApprovalContext(host, address, ctx.runbook.ref.name)
      })
      // An answer that lands after a stop is not an approval, and a prompt a stop ended is no answer.
      if ((ctx.abort.signal.aborted || answer.unanswered) && !answer.stop) return 'none' as const
      const allowed = answer.allow
      const logged = await ctx.log({ kind: allowed ? 'host.approved' : 'host.denied', runId: ctx.runId, hostId, host: host.name, by: 'user' })
      // A refusal holds whether or not it reached the ledger; an approval only once it did.
      if (allowed && !logged.ok) return 'unlogged' as const
      ;(allowed ? ctx.approvedHosts : ctx.deniedHosts).add(hostId)
      return allowed ? ('allow' as const) : answer.stop ? ('stop' as const) : ('deny' as const)
    })().finally(() => ctx.hostAsks.delete(hostId))
    ctx.hostAsks.set(hostId, pending)
  }
  return pending
}

/**
 * `mcp__ops__propose_plan` (plan §1.7): the whole plan goes to the operator through the
 * same approval pipeline as an `ask`. Approved → `plan.approved` and the other ops tools
 * open; rejected → `plan.rejected`, and they stay (or become) closed until a plan is
 * approved. A second proposal goes through the same path.
 */
async function decidePlan(
  ctx: OpsRunContext,
  opts: OpsSessionOptions,
  toolName: string,
  input: Record<string, unknown>,
  signal?: AbortSignal
): Promise<CanUseToolResult> {
  const deny = (msg: string) => ({ behavior: 'deny' as const, message: msg })
  const steps = planStepsFrom(input)
  if (!Array.isArray(steps)) return deny(`Refused: ${steps.error}.`)
  // A preview of what the gate would say for each step: nothing runs or is logged here,
  // and every later call is still classified on its own.
  const plan = classifyPlanSteps(
    steps,
    ctx.runbook.policy,
    ctx.hosts.byId,
    tOf(opts),
    ctx.scope ? { scope: ctx.scope, approvedHosts: ctx.approvedHosts, deniedHosts: ctx.deniedHosts } : undefined
  )

  let answer: { allow: boolean; stop?: boolean; skipSteps?: number[]; unanswered?: boolean } = { allow: false }
  let shown = false
  if (opts.ask && !ctx.abort.signal.aborted && !signal?.aborted) {
    shown = true
    answer = await opts.ask({ tool: toolName, input, ops: planApprovalContext(plan, ctx.runbook.ref.name) }, signal)
  }
  const runStopped = (): boolean => ctx.abort.signal.aborted || signal?.aborted === true
  // The steps as the operator saw them go into the ledger with the decision, so the report
  // can show the plan (a terminal run has none at run.start).
  const planText = planTextFor(plan.steps)
  const logged: OpsLoggedPlanStep[] = plan.steps.map((s) => ({
    title: s.title,
    commands: [...s.commands],
    verdict: s.verdict,
    ...(s.hostName !== undefined ? { hostName: s.hostName } : {})
  }))
  if (answer.allow && !runStopped()) {
    const skips = planSkips(plan, answer.skipSteps)
    const ok = await ctx.log({
      kind: 'plan.approved',
      runId: ctx.runId,
      by: 'user',
      planText,
      steps: logged,
      ...(skips.length ? { skippedSteps: skips } : {})
    })
    if (!ok.ok) return deny('Refused: the ops ledger is unavailable, so the plan cannot be approved.')
    ctx.planApproved = true
    ctx.planText = planText
    // A new plan, new decisions: the earlier plan's skips go with it.
    ctx.skippedSteps = skips
    ctx.skippedCommands = skippedCommandLines(plan, skips)
    ctx.planSteps = plan.steps
    return { behavior: 'allow' as const, updatedInput: planInputWithoutSkips(input, skips) }
  }
  // A rejected revision does not leave the earlier plan standing: the operator has just
  // said no to where the run was going.
  ctx.planApproved = false
  // by 'user' only for the operator's own answer; a plan nobody answered says why.
  const cause = unansweredCause({
    answered: shown && !answer.unanswered,
    allow: answer.allow,
    runStopped: ctx.abort.signal.aborted,
    callCancelled: signal?.aborted === true
  })
  await ctx.log({ kind: 'plan.rejected', runId: ctx.runId, ...(cause ? { by: 'none' as const, cause } : { by: 'user' as const }), planText, steps: logged })
  if (cause) return deny(UNANSWERED_MESSAGES[cause])
  if (answer.stop) {
    ctx.abort.abort()
    return deny('Denied by the operator, who stopped the run.')
  }
  return deny(PLAN_REJECTED_MESSAGE)
}

/** Log `run.end` once. Safe to call from both the result and the error path. */
export async function finishOpsRun(
  ctx: OpsRunContext,
  result: {
    ok: boolean
    costUsd: number
    usage?: { inputTokens: number; outputTokens: number; cacheReadTokens: number; cacheCreationTokens: number }
    aborted?: boolean
    error?: string
  }
): Promise<{ ok: true } | { ok: false; error: string }> {
  // The run's sudo passwords live no longer than the run.
  ctx.sudoPasswords.clear()
  if (ctx.ended) return { ok: true }
  ctx.ended = true
  try {
    const logged = await ctx.log({
      kind: 'run.end',
      runId: ctx.runId,
      ok: result.ok,
      costUsd: result.costUsd,
      ...(result.usage ? { usage: result.usage } : {}),
      ...(result.aborted ? { aborted: true } : {}),
      ...(result.error ? { error: result.error } : {})
    })
    await removeRunUploads(ctx)
    return logged
  } finally {
    // After the sweep, which needs the connection. A host no tab holds is disconnected now:
    // before, a run with no tab open left its connections open until the app quit.
    ctx.executor.backend.release?.(opsRunHold(ctx.runId))
  }
}

/**
 * Nothing of the run stays on its hosts: any script upload a call could not remove (Stop
 * mid-upload, a dropped connection) gets one more try. Argos's own housekeeping, so it
 * goes past the gate and the model cannot name what it removes. Queued behind the host's
 * in-flight call, which the run's abort has already ended. Best effort, never throws.
 */
async function removeRunUploads(ctx: OpsRunContext): Promise<void> {
  await Promise.all(
    [...ctx.hosts.byId.keys()].map((hostId) =>
      ctx.executor.run(hostId, () => ctx.executor.backend.removeUploads(hostId)).catch(() => undefined)
    )
  )
}

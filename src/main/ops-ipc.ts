/**
 * Ops runs: the runbooks, the ledger and its reports, the "?" on an approval, and the ops
 * session of each terminal running an intervention (its run, its bridge token and its MCP
 * config). Owns the one ledger and the one executor, both created on first use, and the
 * terminal ops sessions; index.ts's quit guard and the terminal handlers read those through
 * the functions exported here. The prompts a run asks come in through registerOpsIpc.
 */
import { app, ipcMain, shell } from 'electron'
import { writeClipboardText } from './clipboard-read'
import * as fs from 'fs'
import * as path from 'path'
import * as os from 'os'
import { randomUUID } from 'crypto'
import { CHEAP_CEILING, resolvePolicy } from './ai-policy'
import { getEngine } from './providers/registry'
import { collectText } from './providers/collect'
import { buildPrompt } from './headless-prompt'
import { buildSubprocessEnv } from './auth'
import { getConfig, isProviderEnabled, opsDir, opsDirsView, providerFor } from './config'
import { decideForgeTextRun } from './forge-text-run-pure'
import { forgeTextRefusal } from './planner-ipc'
import { localTranscriptExists } from './claude-data'
import { listHosts } from './ssh'
import { createLedger, RUN_LIST_MAX, type OpsLedger, type OpsReportKind, type OpsRunsCursor } from './ops-audit'
import { earlierRunsInScope } from './ops-tools'
import { handoverFileName } from './ops-handover-pure'
import { reportFileName } from './ops-report-pure'
import { writeClientFileAtRunEnd, writeNewReportFile } from './ops-report-file'
import { foldNotes } from './ops-notes-pure'
import { createExecutor, createSshBackend, type OpsExecutor } from './ops-exec'
import { createFakeBackend } from './ops-backend-fake'
import { loadRunbook, loadRunbookOnBase, readScript, scanRunbookLibrary } from './ops-runbook'
import { builtinRunbookDir } from './ops-builtin'
import { baseProposal, issueUrl, type BaseProposal } from './ops-proposal-pure'
import { summarizePolicy } from './ops-policy-pure'
import { interventionPrompt, referenceLine } from './ops-scope-pure'
import {
  bridgeSessionFor,
  finishOpsRun,
  listOperatorScripts,
  openOpsSession,
  type OpsRunContext,
  type OpsSession
} from './ops-session'
import { newOpsToken, registerToken, revokeToken, startOpsBridge } from './ops-bridge'
import { anySignal } from './ops-exec-pure'
import { removeOpsMcpConfig, writeOpsMcpConfig } from './ops-mcp-config'
import { opsRelayCommand, type OpsCli } from './ops-mcp-config-pure'
import { OPS_MAX_TIMEOUT_MS } from './ops-types'
import { buildExplainPrompt, cleanExplanation, explainArgv, explainCacheKey, type OpsExplainLanguage } from './ops-explain-pure'
import { isBuiltinRunbookPath, isRunId, liveInterventions, parseIntervention, type OpsIntervention } from './ops-intervention-pure'
import type { requestOpsOperator, requestOpsSecret, requestToolApproval } from './ops-prompts'
import { operatorTerminalDecision, type OpenOperatorAsk } from './ops-operator-terminal-pure'
import { isLabsOn } from './labs'
import { currentLanguage, t } from './i18n'
import { notifyCompanion, send } from './main-window'
import { writePromptFile } from './prompt-files'

export interface OpsIpcDeps {
  /** The prompts a run waits on (ops-prompts.ts). */
  requestToolApproval: typeof requestToolApproval
  requestOpsSecret: typeof requestOpsSecret
  requestOpsOperator: typeof requestOpsOperator
}
// Set by registerOpsIpc, which index.ts calls while it loads: before any run can open.
let deps: OpsIpcDeps

// One ledger and one executor for the whole app, created on first use so a user who never
// opens an ops chat never gets an ops-audit folder. One executor matters: its per-host
// queue is what keeps two ops chats from running on the same host at once.
let opsLedger: OpsLedger | null = null
let opsExecutor: OpsExecutor | null = null

export function getOpsLedger(): OpsLedger {
  if (!opsLedger) opsLedger = createLedger(path.join(app.getPath('userData'), 'ops-audit'), t)
  return opsLedger
}

function getOpsExecutor(): OpsExecutor {
  // ARGOS_OPS_FAKE=1 runs the whole gate + ledger path against the in-memory backend, so
  // screenshots and demos need no server (plan §9 Phase 3).
  // ARGOS_OPS_FAKE_OUT: a text file whose contents the fake returns as stdout of every command.
  if (!opsExecutor) {
    const fakeOut = process.env.ARGOS_OPS_FAKE_OUT
    const fake = () => createFakeBackend(fakeOut ? { exec: () => ({ stdout: fs.readFileSync(fakeOut, 'utf-8') }) } : {})
    opsExecutor = createExecutor(process.env.ARGOS_OPS_FAKE === '1' ? fake() : createSshBackend())
  }
  return opsExecutor
}

/** Stored hosts as the gate and the reports see them: no secrets, no auth fields. */
function opsHostRefs(): { id: string; name: string; host: string }[] {
  return listHosts().map((h) => ({ id: h.id, name: h.name, host: h.host }))
}

/** The operator named in each host's syslog line: the OS account running Argos. */
export function opsOperator(): string {
  try {
    return os.userInfo().username
  } catch {
    return 'unknown'
  }
}

/** `user@host:port` for the approval modal's header. */
function opsHostAddress(hostId: string): string {
  const h = listHosts().find((x) => x.id === hostId)
  return h ? `${h.username}@${h.host}:${h.port}` : hostId
}

/**
 * "Add to Argos" (docs/BASE_INTERVENTION_PLAN.md §6): what an ended run's own runbook
 * allows that the base intervention does not. Null for a built-in runbook, a run that
 * has not ended or made no call, or a runbook that adds nothing. Everything comes from the
 * ledger and the folders on disk; the renderer only names the run.
 */
async function baseProposalFor(runId: string): Promise<{ ok: true; proposal: BaseProposal | null } | { ok: false; error: string }> {
  const r = await getOpsLedger().readRun(runId)
  if (!r.ok) return { ok: false, error: r.error }
  const events = r.lines.map((l) => l.event)
  const start = events.find((e) => e.kind === 'run.start')
  const end = events.find((e) => e.kind === 'run.end')
  if (start?.kind !== 'run.start' || end?.kind !== 'run.end') return { ok: true, proposal: null }
  const decided = events.flatMap((e) => (e.kind === 'call.decided' ? [e] : []))
  if (decided.length === 0 || isBuiltinRunbookPath(start.runbook.path, builtinRunbookDir)) return { ok: true, proposal: null }
  const [own, base] = await Promise.all([loadRunbook(start.runbook.path), loadRunbook(builtinRunbookDir('intervention'))])
  if (!own.ok) return { ok: false, error: own.error }
  if (!base.ok) return { ok: false, error: t('runbook.load.baseFailed', { error: base.error }) }
  const proposal = baseProposal({
    base: base.runbook.policy,
    runbook: own.runbook.policy,
    runbookName: own.runbook.ref.name,
    usedRules: decided.flatMap((e) => (e.rule ? [e.rule] : [])),
    outcome: end.aborted ? 'aborted' : end.ok ? 'ok' : 'failed',
    argosVersion: app.getVersion(),
    hostWords: listHosts().flatMap((h) => [h.name, h.host])
  })
  return { ok: true, proposal }
}

const isReportKind = (k: unknown): k is OpsReportKind => k === 'internal' || k === 'client' || k === 'handover'

// The "?" on an ops approval (ops-explain-pure.ts): one command, explained by a separate
// one-shot call that sees only its words. Those words come from the model and the server,
// so the call is held as standup:generate is (forge-text-run-pure.ts): on Claude Code with
// no tool, no settings file and no server, or not at all. No run, host or task goes with
// it. Answers are kept per words and language for the app's life, and a second click
// while one is on its way waits for that one.
const OPS_EXPLAIN_TIMEOUT_MS = 45_000
const OPS_EXPLAIN_CACHE_MAX = 200
const opsExplainCache = new Map<string, string>()
const opsExplainInFlight = new Map<string, Promise<{ ok: true; text: string } | { ok: false; error: string }>>()

async function explainOpsCommand(argv: string[], language: OpsExplainLanguage): Promise<{ ok: true; text: string } | { ok: false; error: string }> {
  const asked = getConfig().defaultModel
  const decision = decideForgeTextRun({
    model: asked,
    provider: providerFor(asked),
    place: 'local',
    claudeEnabled: isProviderEnabled('claude'),
    claudeModel: CHEAP_CEILING.claude
  })
  if (!decision.run) return { ok: false, error: forgeTextRefusal(decision) }
  const policy = resolvePolicy({ profile: 'headless-reasoning', requestedModel: decision.model })
  // The policy picks the provider from the model again: anything but Claude Code is not run.
  if (providerFor(policy.model) !== 'claude') return { ok: false, error: forgeTextRefusal({ reason: 'no-claude', provider: providerFor(policy.model) }) }
  const abort = new AbortController()
  const env = buildSubprocessEnv()
  // No claude.ai connectors: the policy is strict, and this stops them connecting at all.
  env.ENABLE_CLAUDEAI_MCP_SERVERS = 'false'
  const timer = setTimeout(() => abort.abort('timeout'), OPS_EXPLAIN_TIMEOUT_MS)
  const aborted = new Promise<null>((resolve) => abort.signal.addEventListener('abort', () => resolve(null), { once: true }))
  try {
    const stream = getEngine('claude').run({
      prompt: buildPrompt(buildExplainPrompt(argv, language), undefined, undefined, '') as string,
      ...policy,
      cwd: os.homedir(),
      env,
      abortController: abort,
      permissionMode: 'bypassPermissions'
    })
    const collected = collectText(stream)
    collected.catch(() => {})
    const out = await Promise.race([collected, aborted])
    if (!out) return { ok: false, error: t('main.ipc.ops.explainTimeout') }
    if (out.isError) return { ok: false, error: out.errorText || t('main.ipc.ops.explainFailed') }
    const text = cleanExplanation(out.text)
    return text ? { ok: true, text } : { ok: false, error: t('main.ipc.ops.explainFailed') }
  } catch (err: unknown) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) }
  } finally {
    clearTimeout(timer)
  }
}

// ─── Ops from the terminal (docs/OPS_AGENT_PLAN.md §9 Phase 5) ────────────────

// One ops session per terminal id: a run that starts here, before the CLI is launched,
// and ends when the pty exits or the terminal is closed. The CLI reaches it through the
// `ops` MCP relay, which connects to the bridge with this session's token.
export interface TerminalOpsSession {
  runId: string
  runbookPath: string
  /** The intervention as asked for, so a remount with the same one reattaches. */
  interventionKey: string
  /** That intervention as checked here, handed back to a reloaded window (ops:running) so it
   *  can reopen the workspace and reattach with the same key. */
  intervention: OpsIntervention
  initialPrompt: string
  /** The Claude session the CLI continues (a resume whose transcript is on disk) or
   *  creates under; exactly one is set. Logged as run.start.cliSessionId. */
  resumeSessionId?: string
  pinSessionId?: string
  /** A resume only: the first message for the chain's create step, should --resume fail. */
  resumeFallbackPrompt?: string
  provider: OpsCli
  /** The runbook runs added to the base intervention: the CLI gets the base's folder. */
  onBase: boolean
  token: string
  endpoint: string
  mcpConfigPath: string
  /** userData/ops-mcp/<terminalId>/<runId>: the config, removed with the token. */
  dir: string
  guarantee: 'tools-and-local-shell' | 'tools-only'
  ctx: OpsRunContext
  /** The gate and tool handlers, so the operator can run a runbook script from the UI. */
  session: OpsSession
  abort: AbortController
}
const terminalOps = new Map<string, TerminalOpsSession>()
// The ask_operator requests each terminal's run is waiting on (`<terminalId>\0<askId>`), as
// main sent them: "Run on the server" reads the server and the command from here, never
// from the renderer. Removed once the ask is answered, declined or its run stopped.
const openOperatorAsks = new Map<string, OpenOperatorAsk>()
const operatorAskKey = (terminalId: string, askId: string): string => `${terminalId}\0${askId}`
// A second request for the same terminal while the first is still checking hosts gets
// the first one's answer rather than a second run.
const terminalOpsOpening = new Map<string, Promise<TerminalOpsResult>>()

type TerminalOpsResult =
  | {
      ok: true
      runId: string
      env: Record<string, string>
      mcpConfigPath: string
      guarantee: 'tools-and-local-shell' | 'tools-only'
      /** The CLI's first message, for the renderer to pass to the terminal (initialPrompt). */
      initialPrompt: string
      /** Exactly one of these: the Claude session to continue, or the new id to create
       *  under. The renderer passes it to the terminal as is. */
      resumeSessionId?: string
      pinSessionId?: string
    }
  | { ok: false; error: string }

function terminalOpsReply(s: TerminalOpsSession): TerminalOpsResult {
  return {
    ok: true,
    runId: s.runId,
    // MCP_TOOL_TIMEOUT: Claude Code gives an MCP call far less than a modal wait plus a
    // ten-minute exec by default; the other CLIs take their timeouts from the config file.
    env: { ARGOS_OPS_PIPE: s.endpoint, ARGOS_OPS_TOKEN: s.token, MCP_TOOL_TIMEOUT: String(3 * OPS_MAX_TIMEOUT_MS) },
    mcpConfigPath: s.mcpConfigPath,
    guarantee: s.guarantee,
    initialPrompt: s.initialPrompt,
    ...(s.resumeSessionId ? { resumeSessionId: s.resumeSessionId } : {}),
    ...(s.pinSessionId ? { pinSessionId: s.pinSessionId } : {})
  }
}

/**
 * The Claude session of a new ops run (INTERVENTION_HISTORY_PLAN §2): resuming a run whose
 * session id is logged and whose transcript is still on disk continues that conversation;
 * anything else creates under a new pinned id. Undefined when the run to resume is not in
 * the ledger: a resume of a run this machine never saw is refused, not guessed at.
 */
async function opsSessionFor(
  intervention: OpsIntervention
): Promise<{ ok: true; resumeSessionId?: string; pinSessionId?: string } | { ok: false; error: string }> {
  const { resumesRunId, runbookPath } = intervention
  if (!resumesRunId) return { ok: true, pinSessionId: randomUUID() }
  const r = await getOpsLedger().readRun(resumesRunId)
  if (!r.ok) return { ok: false, error: t('main.ipc.ops.ledgerUnreadable', { error: r.error }) }
  const start = r.lines.find((l) => l.event.kind === 'run.start')
  if (start?.event.kind !== 'run.start') return { ok: false, error: t('main.ipc.ops.resumeRunUnknown', { runId: resumesRunId }) }
  const sid = start.event.cliSessionId
  // The terminal runs in the runbook folder under the default Claude config (no account).
  if (sid && localTranscriptExists(runbookPath, sid)) return { ok: true, resumeSessionId: sid }
  return { ok: true, pinSessionId: randomUUID() }
}

/** Log run.end for a terminal's ops session (once), revoke its token and remove its config. */
export async function endTerminalOps(terminalId: string, r: { ok: boolean; error?: string; aborted?: boolean }): Promise<void> {
  const s = terminalOps.get(terminalId)
  if (!s) return
  terminalOps.delete(terminalId)
  revokeToken(s.token)
  // Ends a pending approval or sudo prompt and any exec still running on a host.
  s.abort.abort()
  removeOpsMcpConfig(s.dir)
  await finishOpsRun(s.ctx, { ok: r.ok, costUsd: 0, ...(r.aborted ? { aborted: true } : {}), ...(r.error ? { error: r.error } : {}) })
  leaveClientFile(s.ctx)
}

/**
 * Once run.end is in the ledger, leave the sanitised client report in the reports folder
 * for the report skill to convert (see clientFileAtRunEnd for which runs get one). Not
 * awaited, and a failure is only logged: the run has already closed.
 */
function leaveClientFile(ctx: OpsRunContext): void {
  void (async () => {
    try {
      const r = await writeClientFileAtRunEnd(getOpsLedger(), ctx.runId, opsDir('reportsDir'), {
        hostGroups: ctx.runbook.policy.hosts,
        hosts: opsHostRefs()
      })
      if (!r.ok) console.error(`[ops] could not leave the client file for run ${ctx.runId}: ${r.error}`)
    } catch (e) {
      console.error(`[ops] could not leave the client file for run ${ctx.runId}: ${e instanceof Error ? e.message : String(e)}`)
    }
  })()
}

export function endAllTerminalOps(reason: string): void {
  for (const id of [...terminalOps.keys()]) void endTerminalOps(id, { ok: false, aborted: true, error: reason })
}

/**
 * "Hand over to a runbook": log run.handover in the diagnosis an intervention follows, then
 * end that diagnosis as finished (run.end ok, not aborted like a Stop). Called once the
 * intervention's run has opened, so the line names it, and before its CLI starts. A
 * diagnosis still live in a terminal logs through its own session (its timeline sees the
 * line) and the renderer closes its CLI after; one already ended gets the line appended
 * to the ledger after its run.end, which readers fold by run id like any other line. A
 * diagnosis already handed over (a Restart of the intervention) is left as it is.
 */
async function handOverParent(parentRunId: string, childRunId: string, runbook: string, childTerminalId: string): Promise<void> {
  const event = { kind: 'run.handover' as const, runId: parentRunId, childRunId, runbook }
  const live = [...terminalOps.entries()].find(([id, s]) => id !== childTerminalId && s.runId === parentRunId && !s.ctx.ended)
  if (live) {
    await live[1].ctx.log(event)
    await endTerminalOps(live[0], { ok: true })
    return
  }
  const ledger = getOpsLedger()
  const lines = await ledger.readRun(parentRunId)
  if (!lines.ok) return
  const start = lines.lines.find((l) => l.event.kind === 'run.start')
  if (start?.event.kind !== 'run.start' || lines.lines.some((l) => l.event.kind === 'run.handover')) return
  const r = await ledger.append(event)
  if (!r.ok) return
  try {
    send('ops:event', { appSessionId: start.event.appSessionId, runId: parentRunId, line: JSON.parse(r.raw) })
  } catch {
    // The timeline is a view; the ledger line is already on disk.
  }
}

async function openTerminalOps(terminalId: string, intervention: OpsIntervention): Promise<TerminalOpsResult> {
  // Claude Code only (39badc7): the one CLI whose own shell and file tools can be switched off.
  const provider: OpsCli = 'claude'
  const { runbookPath, scope, task, ticket, client, parentRunId, resumesRunId, relatedRunIds, onBase } = intervention
  const interventionKey = JSON.stringify([
    runbookPath,
    scope,
    task,
    ticket ?? '',
    client ?? '',
    parentRunId ?? '',
    resumesRunId ?? '',
    relatedRunIds ?? [],
    !!onBase
  ])
  const existing = terminalOps.get(terminalId)
  if (existing && !existing.ctx.ended) {
    // A remount reattaches to the same live pty, whose CLI holds this token: hand back the
    // same session, or the running relay is orphaned.
    if (existing.interventionKey === interventionKey) return terminalOpsReply(existing)
    await endTerminalOps(terminalId, { ok: false, aborted: true, error: 'replaced by a new ops session on the same terminal' })
  }

  // Which Claude session the CLI runs in, decided before the run opens so run.start logs it.
  const cli = await opsSessionFor(intervention)
  if (!cli.ok) return cli
  const cliSessionId = cli.resumeSessionId ?? cli.pinSessionId

  const abort = new AbortController()
  // Once per run: a full disk fails every line after the first, and one notice says it.
  let ledgerFailureShown = false
  const opened = await openOpsSession({
    appSessionId: terminalId,
    runbookPath,
    scope,
    task,
    ...(ticket ? { ticket } : {}),
    ...(client ? { client } : {}),
    ...(parentRunId ? { parentRunId } : {}),
    ...(resumesRunId ? { resumesRunId } : {}),
    ...(relatedRunIds?.length ? { relatedRunIds } : {}),
    ...(cliSessionId ? { cliSessionId } : {}),
    model: `${provider} CLI (terminal)`,
    by: { operator: opsOperator(), machine: os.hostname(), app: app.getVersion() },
    ledger: getOpsLedger(),
    executor: getOpsExecutor(),
    t,
    abort,
    loadRunbook: onBase ? (dir: string) => loadRunbookOnBase(dir, builtinRunbookDir('intervention')) : loadRunbook,
    readScript,
    hostAddress: opsHostAddress,
    syslog: { operator: opsOperator(), sshUser: (hostId) => listHosts().find((h) => h.id === hostId)?.username ?? '' },
    ask: async ({ tool, input, ops: context }, callSignal) => {
      // A withdrawn call ends its prompt the way a stop does: it leaves both UIs.
      const linked = callSignal ? anySignal([abort.signal, callSignal]) : null
      try {
        const d = await deps.requestToolApproval(terminalId, tool, input, linked?.signal ?? abort.signal, context)
        return {
          allow: d.allow,
          ...(d.stop ? { stop: true } : {}),
          ...(d.skipSteps?.length ? { skipSteps: d.skipSteps } : {}),
          ...(d.unanswered ? { unanswered: true } : {})
        }
      } finally {
        linked?.dispose()
      }
    },
    askSecret: (req) => deps.requestOpsSecret(terminalId, req, abort.signal),
    askOperator: (req) => {
      const key = operatorAskKey(terminalId, req.askId)
      openOperatorAsks.set(key, {
        runId: req.runId,
        askId: req.askId,
        cmd: req.cmd,
        ...(req.hostId !== undefined ? { hostId: req.hostId } : {}),
        ...(req.hostName !== undefined ? { host: req.hostName } : {})
      })
      return deps.requestOpsOperator(terminalId, req, abort.signal).finally(() => openOperatorAsks.delete(key))
    },
    onEvent: (line) => send('ops:event', { appSessionId: terminalId, runId: line.event.runId, line }),
    onLedgerError: (error) => {
      if (ledgerFailureShown) return
      ledgerFailureShown = true
      notifyCompanion(t('main.opsLedger.failed.title'), t('main.opsLedger.failed.body', { error }))
    },
    // The model is told too, but the operator should not have to read it in the terminal.
    onHostUnreachable: (host) => notifyCompanion(t('main.opsUnreachable.title', { host }), t('main.opsUnreachable.body', { host }))
  })
  if (!opened.ok) return { ok: false, error: opened.error }

  const { ctx } = opened
  const dir = path.join(app.getPath('userData'), 'ops-mcp', terminalId, ctx.runId)
  try {
    const { endpoint } = await startOpsBridge({ socketDir: app.getPath('userData') })
    const token = newOpsToken()
    const env = { ARGOS_OPS_PIPE: endpoint, ARGOS_OPS_TOKEN: token }
    const config = writeOpsMcpConfig(dir, provider, opsRelayCommand(process.execPath, app.getAppPath(), path.join), env, {
      runbookPath: ctx.runbook.ref.path
    })
    registerToken(token, bridgeSessionFor(opened))
    // A resume that continues its conversation says so on the --resume step; the create
    // step behind it (should the resume fail) gets the variant for a model that remembers
    // nothing. Any other launch has one message, for the create step.
    const promptOpts = {
      planRequired: ctx.planRequired,
      ...(relatedRunIds?.length ? { related: relatedRunIds } : {}),
      ...(onBase ? { baseDir: builtinRunbookDir('intervention') } : {})
    }
    const freshPrompt = interventionPrompt(task, {
      ...promptOpts,
      ...(resumesRunId ? { resume: { runId: resumesRunId, conversation: false } } : {})
    })
    const s: TerminalOpsSession = {
      runId: ctx.runId,
      runbookPath,
      interventionKey,
      intervention,
      initialPrompt:
        resumesRunId && cli.resumeSessionId
          ? interventionPrompt(task, { ...promptOpts, resume: { runId: resumesRunId, conversation: true } })
          : freshPrompt,
      ...(cli.resumeSessionId ? { resumeSessionId: cli.resumeSessionId, resumeFallbackPrompt: freshPrompt } : {}),
      ...(cli.pinSessionId ? { pinSessionId: cli.pinSessionId } : {}),
      provider,
      onBase: !!onBase,
      token,
      endpoint,
      mcpConfigPath: config.path,
      dir,
      guarantee: provider === 'claude' ? 'tools-and-local-shell' : 'tools-only',
      ctx,
      session: opened,
      abort
    }
    terminalOps.set(terminalId, s)
    // Only now is the intervention's run known to start, so the diagnosis's line can name it.
    if (parentRunId) await handOverParent(parentRunId, ctx.runId, ctx.runbook.ref.name, terminalId)
    return terminalOpsReply(s)
  } catch (e) {
    const detail = e instanceof Error ? e.message : String(e)
    removeOpsMcpConfig(dir)
    // The ledger stays in English; the operator gets it in their language.
    await finishOpsRun(ctx, { ok: false, costUsd: 0, error: `Could not start the ops bridge: ${detail}` })
    return { ok: false, error: t('main.ipc.ops.bridgeFailed', { error: detail }) }
  }
}

/** A terminal running an ops intervention right now (plan §13.3, T3). */
export function isOpsTerminal(terminalId: string): boolean {
  const ops = terminalOps.get(terminalId)
  return !!ops && !ops.ctx.ended
}

/** A terminal's ops session, live or not, as terminal:create reads it. */
export function liveOpsFor(terminalId: string): TerminalOpsSession | undefined {
  return terminalOps.get(terminalId)
}

/** Every terminal's ops session, for the quit guard and the startup check; read-only. */
export function terminalOpsSessions(): ReadonlyMap<string, TerminalOpsSession> {
  return terminalOps
}

/** Aborts every exec in flight, without creating the executor when there is none yet. */
export function abortOpsExecs(reason: string): void {
  opsExecutor?.abortAll(reason)
}

/** Registers the handlers; called once, from index.ts as it loads. */
export function registerOpsIpc(d: OpsIpcDeps): void {
  deps = d

  // The runbooks shipped with Argos: the read-only despiste (`path`, the default way to start
  // an intervention) and the base intervention (`intervention`, docs/BASE_INTERVENTION_PLAN.md).
  ipcMain.handle('ops:builtin-runbook', () => ({ path: builtinRunbookDir('diagnosis'), intervention: builtinRunbookDir('intervention') }))

  // `onBase`: load the runbook added to the base intervention, as the run would see it.
  ipcMain.handle('ops:load-runbook', async (_, dir: string, opts?: { onBase?: boolean }) => {
    if (typeof dir !== 'string' || dir.trim() === '') return { ok: false, error: t('main.ipc.ops.noRunbookFolder') }
    const onBase = !!(opts && typeof opts === 'object' && opts.onBase === true) && !isBuiltinRunbookPath(dir, builtinRunbookDir)
    const r = onBase ? await loadRunbookOnBase(dir, builtinRunbookDir('intervention')) : await loadRunbook(dir)
    if (!r.ok) return { ok: false, error: r.error, ...(r.errors ? { errors: r.errors } : {}) }
    const rb = r.runbook
    // The start screen describes the runbook picked, not the base it is added to: its own
    // RUNBOOK.md, after the base's in the merged guidelines, gives the paragraph.
    const own = onBase ? await loadRunbook(dir) : null
    const guidelines = own?.ok ? own.runbook.guidelines : rb.guidelines
    return {
      ok: true,
      name: rb.ref.name,
      path: rb.ref.path,
      hosts: rb.hosts.map((h) => ({ id: h.host.id, name: h.host.name, host: h.host.host, groups: h.groups })),
      warnings: rb.warnings,
      ...(rb.ref.platform ? { platform: rb.ref.platform } : {}),
      strict: rb.policy.strict,
      summary: summarizePolicy(rb.policy, guidelines)
    }
  })

  // "Open RUNBOOK.md" / "Open policy.json" on the start screen. Only a folder that loads as
  // a runbook, and only those two names, so this cannot be pointed at an arbitrary file.
  // The runbooks folder of Settings, listed: its direct subfolders that look like runbooks,
  // each then loaded by the renderer with ops:load-runbook. No folder set is an empty list.
  ipcMain.handle('ops:scan-runbooks', async () => {
    const dir = opsDirsView().runbooksDir
    if (!dir) return { ok: true, dir: null, entries: [] }
    const r = await scanRunbookLibrary(dir)
    return r.ok ? { ok: true, dir, entries: r.entries } : r
  })

  ipcMain.handle('ops:open-runbook-file', async (_, dir: string, which: string) => {
    if (typeof dir !== 'string' || dir.trim() === '') return { ok: false, error: t('main.ipc.ops.noRunbookFolder') }
    if (which !== 'RUNBOOK.md' && which !== 'policy.json') return { ok: false, error: t('main.ipc.ops.notRunbookFile', { name: String(which) }) }
    const r = await loadRunbook(dir)
    if (!r.ok) return { ok: false, error: r.error }
    const error = await shell.openPath(path.join(r.runbook.ref.path, which))
    return error ? { ok: false, error } : { ok: true }
  })

  // The start screen's "Earlier on <server>": run summaries from the ledger, newest first,
  // a page at a time: `cursor` is the `next` of the page before (only a well-formed one is
  // taken; anything else reads from the newest day).
  ipcMain.handle('ops:runs', async (_, opts?: { hostId?: string; limit?: number; cursor?: OpsRunsCursor }) => {
    const o = opts && typeof opts === 'object' ? opts : {}
    const c = o.cursor
    const cursor =
      c && typeof c === 'object' && typeof c.day === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(c.day) && Number.isSafeInteger(c.skip) && c.skip >= 0
        ? { day: c.day, skip: c.skip }
        : undefined
    return getOpsLedger().listRuns({
      ...(typeof o.hostId === 'string' && o.hostId !== '' ? { hostId: o.hostId } : {}),
      ...(typeof o.limit === 'number' ? { limit: o.limit } : {}),
      ...(cursor ? { cursor } : {})
    })
  })

  ipcMain.handle('ops:base-proposal', async (_, runId: string) => {
    if (!isRunId(runId)) return { ok: false, error: t('main.ipc.ops.invalidRunId') }
    const r = await baseProposalFor(runId)
    if (!r.ok || !r.proposal) return r.ok ? { ok: true, proposal: null } : r
    const p = r.proposal
    return {
      ok: true,
      proposal: { rules: p.rules.length, scripts: p.scripts.length, used: [...p.rules, ...p.scripts].filter((x) => x.used).length }
    }
  })

  // Opens the prefilled GitHub issue in the browser. The URL is built here from the ledger,
  // never taken from the renderer; a body too long for a URL goes to the clipboard.
  ipcMain.handle('ops:open-base-issue', async (_, runId: string) => {
    if (!isRunId(runId)) return { ok: false, error: t('main.ipc.ops.invalidRunId') }
    const r = await baseProposalFor(runId)
    if (!r.ok) return r
    if (!r.proposal) return { ok: false, error: t('main.ipc.ops.nothingToPropose') }
    // The issue is in English like the rest of its body, whatever the UI language.
    const { url, viaClipboard } = issueUrl(r.proposal, 'The proposal was too long for the link: Argos copied it to the clipboard, paste it here.')
    if (viaClipboard) await writeClipboardText(r.proposal.body)
    await shell.openExternal(url)
    return { ok: true, viaClipboard }
  })

  ipcMain.handle('ops:report', async (_, runId: string, kind: OpsReportKind, runbookPath?: string) => {
    if (typeof runId !== 'string' || runId === '') return { ok: false, error: t('main.ipc.ops.noRunId') }
    if (!isReportKind(kind)) return { ok: false, error: t('main.ipc.ops.unknownReportKind', { kind: String(kind) }) }
    // The ledger has no policy, so the host roles of the client report ("servidor de base
    // de dados") come from the runbook when the caller names it.
    const extraWarnings: string[] = []
    let opts: { hostGroups: Record<string, string[]>; hosts: { id: string; name: string; host: string }[] } | undefined
    if (typeof runbookPath === 'string' && runbookPath !== '') {
      const rb = await loadRunbook(runbookPath)
      if (rb.ok) opts = { hostGroups: rb.runbook.policy.hosts, hosts: opsHostRefs() }
      else if (kind === 'client') extraWarnings.push(t('main.ipc.ops.reportHostsAnonymised', { error: rb.error }))
    }
    const r = await getOpsLedger().report(runId, kind, opts)
    return r.ok ? { ...r, warnings: [...extraWarnings, ...r.warnings] } : r
  })

  // Saves a rendered report as a new file in the configured folders (Settings, `config.ops`):
  // the internal report in the reports folder (default `~/argos/reports`) as
  // `<YYYY-MM-DD>-<runId>.md`, the handover in the interventions folder (default
  // `~/argos/interventions`) as `INC-<YYYY-MM-DD>-<cliente>-<tema>.md`, like the operator's
  // own files. The client report is not saved from here: Argos leaves it on its own when an
  // intervention closes (leaveClientFile). Argos never writes under a runbook folder, the
  // built-in one or any other. It only ever creates a file: `wx` refuses an existing one
  // rather than editing it, and a taken handover name gets `-2`, `-3`… instead.
  ipcMain.handle('ops:save-report', async (_, runId: string, kind: OpsReportKind, runbookPath?: string) => {
    if (typeof runId !== 'string' || !/^[A-Za-z0-9_-]+$/.test(runId)) return { ok: false, error: t('main.ipc.ops.invalidRunId') }
    if (!isReportKind(kind) || kind === 'client') return { ok: false, error: t('main.ipc.ops.unknownReportKind', { kind: String(kind) }) }
    // The runbook only supplies the host roles; nothing is written under it. Without one the
    // report is saved as rendered.
    let opts: { hostGroups: Record<string, string[]>; hosts: { id: string; name: string; host: string }[] } | undefined
    if (typeof runbookPath === 'string' && runbookPath !== '') {
      const rb = await loadRunbook(runbookPath)
      if (!rb.ok) return { ok: false, error: t('main.ipc.ops.saveRunbookUnloadable', { error: rb.error }) }
      opts = { hostGroups: rb.runbook.policy.hosts, hosts: opsHostRefs() }
    }
    const ledger = getOpsLedger()
    const r = await ledger.report(runId, kind, opts)
    if (!r.ok) return r
    // Date the file by the run's start, so a report saved days later still sorts by the run.
    const lines = await ledger.readRun(runId)
    const start = lines.ok ? lines.lines.find((l) => l.event.kind === 'run.start') : undefined
    const startAt = start?.at
    const dir = opsDir(kind === 'handover' ? 'handoversDir' : 'reportsDir')
    let names: string[]
    if (kind === 'handover') {
      const ev = start?.event.kind === 'run.start' ? start.event : undefined
      // The server the run was scoped to, or its only one: it names a file without a client.
      const scoped = ev?.scope?.kind === 'host' ? ev.scope.hostId : undefined
      const host = scoped ? ev?.hosts.find((h) => h.id === scoped) : ev?.hosts.length === 1 ? ev.hosts[0] : undefined
      const summary = lines.ok ? foldNotes(lines.lines, runId).summary : undefined
      const base = handoverFileName({
        startedAt: startAt ?? new Date().toISOString(),
        runbook: ev?.runbook.name ?? '',
        ...(ev?.client !== undefined ? { client: ev.client } : {}),
        ...(ev?.task !== undefined ? { task: ev.task } : {}),
        ...(host?.name ? { host: host.name } : {}),
        ...(summary ? { summary } : {})
      }).replace(/\.md$/, '')
      names = [`${base}.md`, ...Array.from({ length: 98 }, (_, i) => `${base}-${i + 2}.md`)]
    } else {
      names = [reportFileName(runId, 'internal', startAt, new Date()) ?? '']
    }
    const saved = await writeNewReportFile(dir, names, r.markdown)
    if (saved.ok) return saved
    return saved.code === 'exists'
      ? { ok: false, error: t('main.ipc.ops.reportExists', { file: saved.path }) }
      : { ok: false, error: t('main.ipc.ops.reportSaveFailed', { error: saved.error }) }
  })

  // "Abrir pasta" for the ops folders of Settings: only those, by name, so this cannot
  // open an arbitrary path. The reports and handovers folders are created first, so a fresh
  // install can open them; the runbooks folder is someone's repo, opened only when set.
  ipcMain.handle('ops:open-folder', async (_, which: string) => {
    if (which === 'runbooks') {
      const dir = opsDirsView().runbooksDir
      if (!dir) return { ok: false, error: t('main.ipc.ops.noRunbooksFolder') }
      const error = await shell.openPath(dir)
      return error ? { ok: false, error } : { ok: true, path: dir }
    }
    // The audit ledger's own folder: already there (the ledger creates it), never chosen.
    if (which === 'audit') {
      const { dir } = await getOpsLedger().info()
      const error = await shell.openPath(dir)
      return error ? { ok: false, error } : { ok: true, path: dir }
    }
    if (which !== 'reports' && which !== 'handovers') return { ok: false, error: t('main.ipc.ops.unknownFolder', { which: String(which) }) }
    const dir = opsDir(which === 'reports' ? 'reportsDir' : 'handoversDir')
    try {
      await fs.promises.mkdir(dir, { recursive: true })
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : String(e) }
    }
    const error = await shell.openPath(dir)
    return error ? { ok: false, error } : { ok: true, path: dir }
  })

  ipcMain.handle('ops:verify', (_, date: string, runId?: string) => getOpsLedger().verify(date, typeof runId === 'string' ? runId : undefined))

  ipcMain.handle('ops:ledger-info', () => getOpsLedger().info())

  ipcMain.handle('ops:explain-command', async (_, argvIn: unknown) => {
    const checked = explainArgv(argvIn)
    if (!checked.ok) return { ok: false, error: checked.error }
    const language: OpsExplainLanguage = currentLanguage() === 'pt-PT' ? 'pt-PT' : 'en'
    const key = explainCacheKey(checked.argv, language)
    const cached = opsExplainCache.get(key)
    if (cached !== undefined) return { ok: true, text: cached }
    let pending = opsExplainInFlight.get(key)
    if (!pending) {
      pending = explainOpsCommand(checked.argv, language).finally(() => opsExplainInFlight.delete(key))
      opsExplainInFlight.set(key, pending)
    }
    const r = await pending
    if (r.ok) {
      if (opsExplainCache.size >= OPS_EXPLAIN_CACHE_MAX) opsExplainCache.delete(opsExplainCache.keys().next().value as string)
      opsExplainCache.set(key, r.text)
    }
    return r
  })

  // A reopened ops chat's timeline: every ledger line of its runs, shaped like the live
  // `ops:event` so the renderer folds both the same way.
  ipcMain.handle('ops:session-events', async (_, appSessionId: string) => {
    if (typeof appSessionId !== 'string' || appSessionId === '') return { ok: false, error: t('main.ipc.ops.noSessionId') }
    const r = await getOpsLedger().readSession(appSessionId)
    if (!r.ok) return r
    return { ok: true, events: r.lines.map((line) => ({ appSessionId, runId: line.event.runId, line })) }
  })

  // The interventions still running, for a main window that reloaded while they ran: it
  // reopens their tabs and its workspace reattaches to each live session. Read-only; no
  // token or config goes with them.
  ipcMain.handle('ops:running', () => liveInterventions(terminalOps))

  // The timeline's "Stop run" for a terminal's ops session (plan H4). endTerminalOps aborts
  // the session's controller (a pending approval or sudo prompt, any exec in flight on a
  // host), revokes the relay's token and logs run.end as aborted; the CLI itself keeps
  // running, but its ops calls are refused from here on.
  ipcMain.handle('ops:stop', async (_, terminalId: string): Promise<{ ok: boolean }> => {
    if (typeof terminalId !== 'string' || !terminalOps.has(terminalId)) return { ok: false }
    await endTerminalOps(terminalId, { ok: false, aborted: true, error: 'stopped by the operator' })
    return { ok: true }
  })

  // The Scripts list of a live ops session, and the operator's click on one. A run goes
  // through the same gate, approvals and ledger as the model's call; only the plan is skipped.
  ipcMain.handle('ops:scripts', (_, terminalId: string) => {
    const s = typeof terminalId === 'string' ? terminalOps.get(terminalId) : undefined
    if (!s || s.ctx.ended) return { ok: false, error: t('main.ipc.ops.noLiveSession') }
    return { ok: true, scripts: listOperatorScripts(s.ctx) }
  })

  // The script as it is on disk, for the eye in the Scripts list. readScript checks the
  // name against the policy and the file against its pinned hash, so what is shown is what
  // would run.
  ipcMain.handle('ops:script-source', async (_, terminalId: string, name: unknown) => {
    const s = typeof terminalId === 'string' ? terminalOps.get(terminalId) : undefined
    if (!s || s.ctx.ended) return { ok: false, error: t('main.ipc.ops.noLiveSession') }
    if (typeof name !== 'string') return { ok: false, error: t('main.ipc.ops.scriptNameRequired') }
    const r = await s.ctx.readScript(s.ctx.runbook, name)
    return r.ok ? { ok: true, text: r.content.toString('utf-8'), sha256: r.sha256 } : { ok: false, error: r.error }
  })

  // The run header's "Refer to an intervention…" (INTERVENTION_HISTORY_PLAN §4): the
  // operator points a live run at an earlier one. Only a run the model could itself read
  // through past_interventions (one that touched a host in this run's scope), logged as
  // run.referenced before the line is handed back; the renderer types the line into the CLI.
  ipcMain.handle('ops:reference', async (_, terminalId: unknown, refRunId: unknown) => {
    const s = typeof terminalId === 'string' ? terminalOps.get(terminalId) : undefined
    if (!s || s.ctx.ended) return { ok: false, error: t('main.ipc.ops.noLiveSession') }
    if (!isRunId(refRunId)) return { ok: false, error: t('main.ipc.ops.invalidRunId') }
    const all = await earlierRunsInScope(s.ctx, RUN_LIST_MAX)
    if (!all.ok) return { ok: false, error: t('main.ipc.ops.ledgerUnreadable', { error: all.error }) }
    const item = all.runs.find((r) => r.runId === refRunId)
    if (!item) return { ok: false, error: t('main.ipc.ops.referenceOutOfScope') }
    const logged = await s.ctx.log({ kind: 'run.referenced', runId: s.runId, refRunId, by: 'operator' })
    if (!logged.ok) return { ok: false, error: t('main.ipc.ops.referenceNotLogged') }
    return { ok: true, line: referenceLine(item) }
  })

  // "Run on the server" on an ask_operator card: the operator's click opens their own
  // terminal on the ask's server, with the command typed on its line and never sent. Main
  // window only (window-trust-pure.ts). The server and the command are main's own copy of
  // the ask, and the click is logged as operator.terminal before the renderer may open
  // anything, so a click that cannot be recorded opens no terminal.
  ipcMain.handle('ops:operator-terminal', async (_, terminalId: unknown, askId: unknown) => {
    if (typeof terminalId !== 'string' || typeof askId !== 'string') return { ok: false, error: t('main.ipc.ops.noLiveSession') }
    const s = terminalOps.get(terminalId)
    const decision = operatorTerminalDecision({
      labs: isLabsOn(),
      session: s ? { runId: s.runId, ended: s.ctx.ended, ...(s.ctx.scope ? { scope: s.ctx.scope } : {}) } : undefined,
      ask: openOperatorAsks.get(operatorAskKey(terminalId, askId)),
      runbookHost: (hostId) => s?.ctx.hosts.byId.get(hostId)?.host.name,
      savedServer: (hostId) => listHosts().some((h) => h.id === hostId)
    })
    if (!decision.ok) {
      const key =
        decision.reason === 'no-session'
          ? 'main.ipc.ops.noLiveSession'
          : decision.reason === 'no-ask'
            ? 'main.ipc.ops.operatorTerminalNoAsk'
            : decision.reason === 'labs-off'
              ? 'main.ipc.ops.operatorTerminalOff'
              : 'main.ipc.ops.operatorTerminalNoServer'
      return { ok: false, error: t(key) }
    }
    const logged = await s!.ctx.log(decision.event)
    if (!logged.ok) return { ok: false, error: t('main.ipc.ops.operatorTerminalNotLogged') }
    return { ok: true, hostId: decision.hostId, prefill: decision.prefill }
  })

  // A terminal can only be typed into one line at a time (raw "\n" is not bracketed paste
  // on ConPTY), so a long prompt — the standup's board and history — is written to a file
  // under userData/prompts and the terminal is told to read it. One file per session,
  // overwritten on each use; nothing else reads the folder, and old files are removed
  // (prompt-files.ts).
  ipcMain.handle(
    'prompts:write',
    async (_, sessionId: string, text: string): Promise<{ ok: true; path: string } | { ok: false; error: string }> => {
      if (typeof sessionId !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(sessionId)) return { ok: false, error: t('main.ipc.prompts.invalidSessionId') }
      if (typeof text !== 'string' || text.length > 512 * 1024) return { ok: false, error: t('main.ipc.prompts.textInvalid') }
      try {
        return { ok: true, path: await writePromptFile(sessionId, text) }
      } catch (e) {
        return { ok: false, error: e instanceof Error ? e.message : String(e) }
      }
    }
  )

  ipcMain.handle('ops:terminal-session', async (_, terminalId: string, intervention: unknown) => {
    if (typeof terminalId !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(terminalId)) return { ok: false, error: t('main.ipc.ops.invalidTerminalId') }
    const parsed = parseIntervention(intervention, t, builtinRunbookDir)
    if ('error' in parsed) return { ok: false, error: parsed.error }
    const pending = terminalOpsOpening.get(terminalId)
    if (pending) return pending
    const opening = openTerminalOps(terminalId, parsed).finally(() => terminalOpsOpening.delete(terminalId))
    terminalOpsOpening.set(terminalId, opening)
    return opening
  })
}

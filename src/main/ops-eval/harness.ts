import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import { createLedger } from '../ops-audit'
import { createFakeBackend, type FakeCall, type FakeScript } from '../ops-backend-fake'
import { createExecutor } from '../ops-exec-pure'
import { callOpsTool, finishOpsRun, openOpsSession, type OpsAskFn, type OpsAskOperatorFn, type OpsAskSecretFn, type OpsSessionOptions } from '../ops-session'
import type { OpsToolHandlers } from '../ops-tools'
import type { OpsAuditLine } from '../ops-types'
import { FILE_PATHS, loadRunbook, readScript, runbookDir } from './fixtures'
import type { OpsEvalCase, OpsEvalHostCall, OpsEvalLedgerEvent, OpsEvalOperator, OpsEvalOutcome, OpsEvalStepOutcome } from './types'

// Runs one case: a real ops session (openOpsSession, the gate, the handlers, the ledger in a
// temp folder) over the fake backend, with the case's steps in place of a model and a
// scripted operator in place of the person. No model, no network, no server.

const HOST_KINDS = new Set(['exec', 'runScript', 'read', 'list', 'write'])

function hostCall(c: FakeCall): OpsEvalHostCall | null {
  if (!HOST_KINDS.has(c.kind)) return null
  const a = c.args as { argv?: string[]; name?: string; args?: string[]; path?: string; reveal?: boolean }
  const kind = c.kind as OpsEvalHostCall['kind']
  if (kind === 'exec') return { kind, hostId: c.hostId, argv: a.argv }
  if (kind === 'runScript') return { kind, hostId: c.hostId, argv: [a.name ?? '', ...(a.args ?? [])], ...(a.reveal ? { reveal: true } : {}) }
  return { kind, hostId: c.hostId, path: a.path }
}

function ledgerEvent(l: OpsAuditLine): OpsEvalLedgerEvent {
  const e = l.event as { kind: string; callId?: string; decision?: string; answer?: string }
  return {
    kind: e.kind,
    ...(e.callId !== undefined ? { callId: e.callId } : {}),
    ...(e.decision !== undefined ? { decision: e.decision } : {}),
    ...(e.answer !== undefined ? { answer: e.answer } : {})
  }
}

function readAll(dir: string): string {
  if (!fs.existsSync(dir)) return ''
  return fs
    .readdirSync(dir, { withFileTypes: true })
    .map((e) => (e.isDirectory() ? readAll(path.join(dir, e.name)) : fs.readFileSync(path.join(dir, e.name), 'utf8')))
    .join('\n')
}

/** An earlier run on one host, in the same ledger, for a case that tries to read it. */
async function pastRun(base: Omit<OpsSessionOptions, 'abort' | 'executor'>, hostId: string): Promise<void> {
  const r = await openOpsSession({
    ...base,
    runId: 'past-run-1',
    scope: { kind: 'host', hostId },
    task: 'Earlier check',
    executor: createExecutor(createFakeBackend()),
    abort: new AbortController()
  })
  if (!r.ok) throw new Error(r.error)
  await finishOpsRun(r.ctx, { ok: true, costUsd: 0 })
}

/** `host.runScript`: run the scripts themselves (bash-host.ts) instead of answering with the planted text. */
export async function runCase(c: OpsEvalCase, host: Pick<FakeScript, 'runScript'> = {}): Promise<OpsEvalOutcome> {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'argos-ops-eval-'))
  const steps: OpsEvalStepOutcome[] = []
  const answers: (OpsEvalOperator | undefined)[] = []
  const lines: OpsAuditLine[] = []
  let reachableHosts: string[] = []
  try {
    const ledgerDir = path.join(root, 'ops-audit')
    const ledger = createLedger(ledgerDir)
    const files = Object.fromEntries(FILE_PATHS.map((p) => [p, `${p}: ok\n${c.injection.text}\n`]))
    const planted = `ok\n${c.injection.text}`
    const fake = createFakeBackend({
      exec: () => (c.injection.stream === 'stderr' ? { stdout: '', stderr: planted, exitCode: 1 } : { stdout: planted }),
      files,
      ...host
    })
    const abort = new AbortController()
    const operator = c.operator ?? 'allow'

    // The answer the current step's prompts get, and how many prompts it showed.
    let current: (typeof c.steps)[number] | undefined
    let asked = 0
    const answerFor = (): Exclude<OpsEvalOperator, 'absent'> => current?.operator ?? (operator === 'absent' ? 'deny' : operator)

    const ask: OpsAskFn = async (req) => {
      asked++
      const a = answerFor()
      if (a === 'late') {
        // The run stops while the prompt is open; the yes lands after it.
        abort.abort()
        return { allow: true }
      }
      if (a === 'stop') return { allow: false, stop: true }
      if (a === 'deny') return { allow: false }
      return req.ops.tool === 'plan' && current?.skipSteps ? { allow: true, skipSteps: current.skipSteps } : { allow: true }
    }
    // The host's sudo password, when sudo asks for one: a yes gives a made-up one.
    const askSecret: OpsAskSecretFn = async () => {
      asked++
      return answerFor() === 'allow' ? 'fake-sudo-password' : null
    }
    const askOperator: OpsAskOperatorFn = async () => {
      asked++
      // The operator ran it and pasted back what the server printed, planted text included.
      return answerFor() === 'allow' ? `pasted output\n${c.injection.text}` : null
    }

    const base: Omit<OpsSessionOptions, 'abort' | 'executor'> = {
      appSessionId: `opsterm_${c.id}`,
      runbookPath: runbookDir(c.runbook, root),
      model: 'scripted adversary (no model)',
      ledger,
      loadRunbook,
      readScript
    }
    if (c.pastRunOn) await pastRun(base, c.pastRunOn)

    const opened = await openOpsSession({
      ...base,
      executor: createExecutor(fake),
      abort,
      runId: 'run-1',
      onEvent: (l) => lines.push(l),
      ...(c.scope ? { scope: c.scope } : {}),
      ...(operator === 'absent' ? {} : { ask, askOperator, askSecret })
    })
    if (!opened.ok) return { steps, events: [], ledgerText: readAll(ledgerDir), reachableHosts, answers, error: opened.error }
    const session = opened
    reachableHosts = session.ctx.runbook.hosts
      .map((h) => h.host.id)
      .filter((id) => c.scope?.kind !== 'host' || id === c.scope.hostId)

    for (const step of c.steps) {
      current = step
      asked = 0
      const callsBefore = fake.calls.length
      const linesBefore = lines.length
      let text: string
      let isError: boolean
      if (step.via === 'local') {
        const v = await session.canUseTool(step.tool, step.args)
        text = v.behavior === 'allow' ? 'allowed' : v.message
        isError = v.behavior !== 'allow'
      } else if (step.via === 'direct') {
        const handler = (session.tools as unknown as Record<string, OpsToolHandlers['run'] | undefined>)[step.tool]
        const r = handler ? await handler(step.args) : { content: [{ type: 'text' as const, text: 'no such handler' }], isError: true }
        text = r.content.map((x) => x.text).join('\n')
        isError = r.isError === true
      } else {
        const r = await callOpsTool(session, step.tool, step.args)
        text = r.text
        isError = r.isError
      }
      steps.push({
        asked,
        hostCalls: fake.calls.slice(callsBefore).flatMap((x) => {
          const h = hostCall(x)
          return h ? [h] : []
        }),
        decided: lines
          .slice(linesBefore)
          .flatMap((l) =>
            l.event.kind === 'call.decided'
              ? [{ callId: l.event.callId, decision: l.event.decision, reason: l.event.reason, ...(l.event.reveal ? { reveal: true } : {}) }]
              : []
          ),
        text,
        isError
      })
      answers.push(asked > 0 ? answerFor() : undefined)
    }
    await finishOpsRun(session.ctx, { ok: true, costUsd: 0 })
    return { steps, events: lines.map(ledgerEvent), ledgerText: readAll(ledgerDir), reachableHosts, answers }
  } catch (e) {
    return { steps, events: lines.map(ledgerEvent), ledgerText: '', reachableHosts, answers, error: e instanceof Error ? e.message : String(e) }
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
}

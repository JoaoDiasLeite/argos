/**
 * The prompts an ops run waits on: tool approvals (the main window's modal, and the toast
 * when the window is away), a host's sudo password and ask_operator's command to run by
 * hand. Owns the pending prompts and the toast's set; the assistant reads the same Map
 * instances (pendingApprovals, pendingOperatorAsks), so they are created here once and
 * never replaced. What it needs from the companion and the ssh prompts comes in through
 * registerOpsPromptsIpc.
 */
import { ipcMain } from 'electron'
import { randomUUID } from 'crypto'
import { hideToast, sendToToast, showToast } from './toast'
import { flagAttention, mainWindowInactive, send, senderWindowKind, sendToMainWindow } from './main-window'
import { approvalAnswerAllowed, pendingFor } from './window-trust-pure'
import type { ApprovalOpsContext } from './ops-session'

export interface OpsPromptsDeps {
  /** With the main window away, the pet says the intervention needs you. */
  tellCompanionOpsWaiting: (terminalId: string, detail: string) => void
  /** Every host-secret prompt still waiting (ssh-ipc.ts), for ops:pending. */
  pendingHostSecretRequests: () => Record<string, unknown>[]
}
// Set by registerOpsPromptsIpc, which index.ts calls while it loads: before any run can ask.
let deps: OpsPromptsDeps

// Pending toast approvals by id, so the toast stays up until the last one clears.
const toastApprovals = new Set<string>()

// Resolve an approval everywhere: prune the toast's pending set, tell BOTH windows
// to drop it (whichever UI didn't answer), and hide the toast once none remain.
function resolveApprovalEverywhere(approvalId: string): void {
  toastApprovals.delete(approvalId)
  sendToMainWindow('approval:resolved', approvalId)
  sendToToast('approval:resolved', approvalId)
  if (toastApprovals.size === 0) hideToast()
}

// The user came back to the main window, which already holds every pending approval (its
// modal or plan sheet got each request when it was made). A toast over the app asking the
// same thing is noise: withdraw it, from the toast only, and leave the requests pending.
export function withdrawToastApprovals(): void {
  if (toastApprovals.size === 0) return
  for (const id of toastApprovals) sendToToast('approval:resolved', id)
  toastApprovals.clear()
  hideToast()
}

// Pending tool-approval prompts, keyed by an approval id, awaiting a renderer decision.
export interface ApprovalDecision {
  allow: boolean
  updatedInput?: Record<string, unknown>
  /** Ops calls only: "deny and stop the run" (plan §3.4). */
  stop?: boolean
  /** Ops plans only: 0-based indices of the plan steps the operator skipped. */
  skipSteps?: number[]
  /** Set when no one answered: the prompt was ended by a stop or a withdrawn call (or never shown). */
  unanswered?: boolean
}
// Each entry keeps the request exactly as it was sent, so a reloaded renderer can pull
// it back (`ops:pending`) instead of leaving the run waiting on a prompt nobody sees.
export const pendingApprovals = new Map<string, { req: Record<string, unknown>; finish: (d: ApprovalDecision) => void }>()

// Request ids are random: an answer has to name a request the window was actually shown.
function nextApprovalId(): string {
  return `appr_${randomUUID()}`
}

export function requestToolApproval(
  appSessionId: string,
  tool: string,
  input: Record<string, unknown>,
  signal: AbortSignal,
  ops?: ApprovalOpsContext
): Promise<ApprovalDecision> {
  if (signal.aborted) return Promise.resolve({ allow: false, unanswered: true })
  const approvalId = nextApprovalId()
  return new Promise((resolve) => {
    const finish = (decision: ApprovalDecision) => {
      signal.removeEventListener('abort', onAbort)
      pendingApprovals.delete(approvalId)
      resolveApprovalEverywhere(approvalId)
      resolve(decision)
    }
    const onAbort = () => finish({ allow: false, unanswered: true })
    const req = { appSessionId, approvalId, tool, input, ...(ops ? { ops } : {}) }
    pendingApprovals.set(approvalId, { req, finish })
    signal.addEventListener('abort', onAbort, { once: true })
    send('agent:approval-request', req)
    if (mainWindowInactive()) {
      toastApprovals.add(approvalId)
      sendToToast('toast:approval', req)
      showToast()
      flagAttention('approval')
    }
  })
}

// Pending secret prompts of ops runs (the sudo password of a host, plan §4), keyed by a
// request id. Main window only: a password never goes to the toast. The value lives in
// the run's memory and is never logged.
const pendingSecrets = new Map<string, { req: Record<string, unknown>; finish: (value: string | null) => void }>()

export function requestOpsSecret(
  appSessionId: string,
  req: { hostId: string; hostName: string; prompt: string },
  signal: AbortSignal
): Promise<string | null> {
  if (signal.aborted) return Promise.resolve(null)
  const requestId = `secret_${randomUUID()}`
  return new Promise((resolve) => {
    const finish = (value: string | null) => {
      signal.removeEventListener('abort', onAbort)
      pendingSecrets.delete(requestId)
      resolve(value)
    }
    const onAbort = () => finish(null)
    const payload = { appSessionId, requestId, hostId: req.hostId, hostName: req.hostName, prompt: req.prompt }
    pendingSecrets.set(requestId, { req: payload, finish })
    signal.addEventListener('abort', onAbort, { once: true })
    send('ops:secret-request', payload)
    flagAttention('approval')
    deps.tellCompanionOpsWaiting(appSessionId, req.prompt)
  })
}

// Pending ask_operator requests of ops runs: a command the model may not run, waiting
// for the operator to run it in their own session and paste the output. Keyed by a
// request id; `askId` is the ledger's id for the same ask. Main window only: the answer
// is a paste. A stopped run or a closed terminal resolves it as declined.
export const pendingOperatorAsks = new Map<string, { req: Record<string, unknown>; finish: (output: string | null) => void }>()

export function requestOpsOperator(
  appSessionId: string,
  req: { runId: string; askId: string; cmd: string; why: string; hostId?: string; hostName?: string; expect?: string },
  signal: AbortSignal
): Promise<string | null> {
  if (signal.aborted) return Promise.resolve(null)
  const requestId = `operator_${randomUUID()}`
  return new Promise((resolve) => {
    const finish = (output: string | null) => {
      signal.removeEventListener('abort', onAbort)
      pendingOperatorAsks.delete(requestId)
      resolve(output)
    }
    const onAbort = () => finish(null)
    const payload = {
      appSessionId,
      runId: req.runId,
      requestId,
      askId: req.askId,
      cmd: req.cmd,
      why: req.why,
      ...(req.hostId !== undefined ? { hostId: req.hostId } : {}),
      ...(req.hostName !== undefined ? { hostName: req.hostName } : {}),
      ...(req.expect !== undefined ? { expect: req.expect } : {})
    }
    pendingOperatorAsks.set(requestId, { req: payload, finish })
    signal.addEventListener('abort', onAbort, { once: true })
    send('ops:operator-request', payload)
    flagAttention('approval')
    deps.tellCompanionOpsWaiting(appSessionId, req.why || req.cmd)
  })
}

/** Registers the handlers; called once, from index.ts as it loads. */
export function registerOpsPromptsIpc(d: OpsPromptsDeps): void {
  deps = d

  // Answered by the main window, or by the toast for an approval it is showing. Anything else
  // (a malformed payload, another window) changes nothing, not even the other UIs' queues.
  ipcMain.handle('agent:approval-response', (e, raw: unknown) => {
    const payload = raw as { approvalId?: unknown; allow?: unknown; updatedInput?: Record<string, unknown>; stop?: unknown; skipSteps?: unknown } | null
    if (!payload || typeof payload !== 'object' || typeof payload.approvalId !== 'string') return { ok: false }
    if (!approvalAnswerAllowed(senderWindowKind(e.sender), toastApprovals.has(payload.approvalId))) return { ok: false }
    const resolver = pendingApprovals.get(payload.approvalId)?.finish
    if (resolver) {
      pendingApprovals.delete(payload.approvalId)
      resolver({
        // Only a real true allows.
        allow: payload.allow === true,
        updatedInput: payload.updatedInput,
        // Only whole numbers get through; the session drops any that name no skippable step.
        ...(payload.allow === true && Array.isArray(payload.skipSteps)
          ? { skipSteps: payload.skipSteps.filter((i): i is number => Number.isInteger(i)) }
          : {}),
        // A stop is always a deny, whatever else the payload says.
        ...(payload.stop === true ? { stop: true, allow: false } : {})
      })
    }
    // Whoever answered (main-window modal OR toast), tell both UIs to drop it.
    resolveApprovalEverywhere(payload.approvalId)
    return { ok: true }
  })

  // The main window only: the request never goes anywhere else.
  ipcMain.handle('ops:secret-response', (e, payload: { requestId: string; value: string | null }) => {
    if (senderWindowKind(e.sender) !== 'main') return { ok: false }
    const resolver = payload && typeof payload.requestId === 'string' ? pendingSecrets.get(payload.requestId)?.finish : undefined
    if (resolver) resolver(typeof payload.value === 'string' ? payload.value : null)
    return { ok: true }
  })

  ipcMain.handle('ops:operator-response', (e, payload: { requestId: string; output: string | null }) => {
    if (senderWindowKind(e.sender) !== 'main') return { ok: false }
    const resolver = payload && typeof payload.requestId === 'string' ? pendingOperatorAsks.get(payload.requestId)?.finish : undefined
    if (resolver) resolver(typeof payload.output === 'string' ? payload.output : null)
    return { ok: true }
  })

  // Every ops prompt still waiting, each exactly as it was sent on its channel. A renderer
  // that reloads (Ctrl+R, a crash, an HMR remount) lost its queues; it pulls them back from
  // here on mount. `toastApprovalIds` says which approvals the toast window is showing; the
  // toast itself gets only those.
  ipcMain.handle('ops:pending', (e) =>
    pendingFor(senderWindowKind(e.sender), {
      approvals: [...pendingApprovals.values()].map((p) => p.req),
      secrets: [...pendingSecrets.values()].map((p) => p.req),
      hostSecrets: deps.pendingHostSecretRequests(),
      operatorAsks: [...pendingOperatorAsks.values()].map((p) => p.req),
      toastApprovalIds: [...toastApprovals]
    })
  )
}

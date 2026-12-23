/**
 * The ops prompts as a window reaches them over IPC: the real handlers of ops-prompts.ts,
 * registered behind the app's trust guard (test-support/ipc-harness.ts).
 */
import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest'
import * as fs from 'fs'

const { dir } = vi.hoisted(() => ({
  dir: require('fs').mkdtempSync(require('path').join(require('os').tmpdir(), 'argos-ops-prompts-ipc-')) as string
}))

vi.mock('electron', async () => (await import('./test-support/ipc-harness')).fakeElectron({ userData: dir }))
vi.mock('./main-window', async () => (await import('./test-support/ipc-harness')).fakeMainWindow())
vi.mock('./toast', async () => (await import('./test-support/ipc-harness')).fakeToast())

import { from, invoke, windows, windowState } from './test-support/ipc-harness'
import { REFUSED_MESSAGE } from './window-trust-pure'
import { registerOpsPromptsIpc, requestOpsOperator, requestOpsSecret, requestToolApproval } from './ops-prompts'

const hostSecrets: Record<string, unknown>[] = []

beforeAll(() => {
  registerOpsPromptsIpc({ tellCompanionOpsWaiting: () => undefined, pendingHostSecretRequests: () => hostSecrets })
})

afterAll(() => fs.rmSync(dir, { recursive: true, force: true }))

/** Lets the handlers' promise chains settle, with no timer. */
const settle = async (): Promise<void> => {
  for (let i = 0; i < 5; i++) await Promise.resolve()
}

/** The requestId of the last operator ask the main window was shown. */
function lastOperatorRequestId(): string {
  const asks = windows.main.webContents.received('ops:operator-request') as { requestId: string }[]
  return asks[asks.length - 1].requestId
}

function track<T>(p: Promise<T>): { done: boolean; value?: T } {
  const state: { done: boolean; value?: T } = { done: false }
  void p.then((v) => {
    state.done = true
    state.value = v
  })
  return state
}

describe('an operator ask, answered over IPC', () => {
  it('reaches the main window, which alone can answer it', async () => {
    const abort = new AbortController()
    const asked = requestOpsOperator('session-1', { runId: 'r1', askId: 'a1', cmd: 'uptime', why: 'load' }, abort.signal)
    const answer = track(asked)
    const requestId = lastOperatorRequestId()

    await expect(from(windows.toast).invoke('ops:operator-response', { requestId, output: 'from toast' })).rejects.toThrow(REFUSED_MESSAGE)
    await expect(from(windows.other).invoke('ops:operator-response', { requestId, output: 'from pet' })).rejects.toThrow(REFUSED_MESSAGE)
    await settle()
    expect(answer.done, 'a refused answer leaves the ask waiting').toBe(false)

    expect(await invoke('ops:operator-response', { requestId, output: 'up 3 days' })).toEqual({ ok: true })
    expect(await asked).toBe('up 3 days')
  })

  it('goes to the ask it names and leaves the others waiting', async () => {
    const abort = new AbortController()
    const firstAsk = requestOpsOperator('session-1', { runId: 'r1', askId: 'a1', cmd: 'df -h', why: 'disk' }, abort.signal)
    const first = track(firstAsk)
    const firstId = lastOperatorRequestId()
    const secondAsk = requestOpsOperator('session-1', { runId: 'r1', askId: 'a2', cmd: 'free -m', why: 'memory' }, abort.signal)
    const secondId = lastOperatorRequestId()

    await invoke('ops:operator-response', { requestId: secondId, output: 'Mem: 1024' })
    expect(await secondAsk).toBe('Mem: 1024')
    await settle()
    expect(first.done).toBe(false)

    // A declined ask (no output) resolves as null, never as some other text.
    await invoke('ops:operator-response', { requestId: firstId, output: { not: 'text' } })
    expect(await firstAsk).toBeNull()
  })

  it('answers ok for an id it does not know, and resolves nothing', async () => {
    const abort = new AbortController()
    const pending = track(requestOpsOperator('session-1', { runId: 'r1', askId: 'a3', cmd: 'w', why: 'who' }, abort.signal))
    expect(await invoke('ops:operator-response', { requestId: 'operator_unknown', output: 'x' })).toEqual({ ok: true })
    await settle()
    expect(pending.done).toBe(false)
    abort.abort()
    await settle()
    expect(pending).toEqual({ done: true, value: null })
  })
})

describe('a host password, answered over IPC', () => {
  it('is taken from the main window only', async () => {
    const abort = new AbortController()
    const asked = requestOpsSecret('session-1', { hostId: 'h1', hostName: 'web-1', prompt: 'sudo password' }, abort.signal)
    const value = track(asked)
    const reqs = windows.main.webContents.received('ops:secret-request') as { requestId: string }[]
    const requestId = reqs[reqs.length - 1].requestId
    expect(windows.toast.webContents.received('ops:secret-request'), 'a password prompt never goes to the toast').toEqual([])

    await expect(from(windows.toast).invoke('ops:secret-response', { requestId, value: 'x' })).rejects.toThrow(REFUSED_MESSAGE)
    await settle()
    expect(value.done).toBe(false)

    await invoke('ops:secret-response', { requestId, value: 's3cret' })
    expect(await asked).toBe('s3cret')
  })
})

describe('ops:pending per window', () => {
  it('hands the main window every prompt, the toast only the approvals it shows, and refuses any other', async () => {
    const abort = new AbortController()
    windowState.mainWindowInactive = true
    const approval = requestToolApproval('session-2', 'run_command', { cmd: 'ls' }, abort.signal)
    windowState.mainWindowInactive = false
    void requestOpsSecret('session-2', { hostId: 'h2', hostName: 'db-1', prompt: 'sudo password' }, abort.signal)
    void requestOpsOperator('session-2', { runId: 'r2', askId: 'a9', cmd: 'id', why: 'user' }, abort.signal)
    hostSecrets.push({ requestId: 'host-1' })
    const shown = windows.toast.webContents.received('toast:approval') as { approvalId: string }[]
    const approvalId = shown[shown.length - 1].approvalId

    const toMain = (await invoke('ops:pending')) as Record<string, unknown[]>
    expect(toMain.approvals.map((a) => (a as { approvalId: string }).approvalId)).toContain(approvalId)
    expect(toMain.secrets.length).toBeGreaterThan(0)
    expect(toMain.operatorAsks.length).toBeGreaterThan(0)
    expect(toMain.hostSecrets).toEqual([{ requestId: 'host-1' }])

    const toToast = (await from(windows.toast).invoke('ops:pending')) as Record<string, unknown[]>
    expect(toToast.approvals.map((a) => (a as { approvalId: string }).approvalId)).toEqual([approvalId])
    expect(toToast.secrets).toEqual([])
    expect(toToast.hostSecrets).toEqual([])
    expect(toToast.operatorAsks).toEqual([])

    await expect(from(windows.other).invoke('ops:pending')).rejects.toThrow(REFUSED_MESSAGE)

    // The toast answers the approval it shows; both windows are told to drop it.
    expect(await from(windows.toast).invoke('agent:approval-response', { approvalId, allow: true })).toEqual({ ok: true })
    expect(await approval).toEqual({ allow: true, updatedInput: undefined })
    expect(windows.main.webContents.received('approval:resolved')).toContain(approvalId)
    expect(windows.toast.webContents.received('approval:resolved')).toContain(approvalId)
    expect(windowState.toastShown).toBe(false)
    abort.abort()
  })

  it('does not let the toast answer an approval it is not showing', async () => {
    const abort = new AbortController()
    const asked = requestToolApproval('session-3', 'run_command', { cmd: 'ls' }, abort.signal)
    const approval = track(asked)
    const reqs = windows.main.webContents.received('agent:approval-request') as { approvalId: string }[]
    const approvalId = reqs[reqs.length - 1].approvalId

    expect(await from(windows.toast).invoke('agent:approval-response', { approvalId, allow: true })).toEqual({ ok: false })
    await settle()
    expect(approval.done).toBe(false)

    // A stop is a deny, whatever else the answer says.
    await invoke('agent:approval-response', { approvalId, allow: true, stop: true })
    expect(await asked).toMatchObject({ allow: false, stop: true })
  })
})

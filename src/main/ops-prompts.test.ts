import { describe, it, expect, vi, beforeAll, beforeEach } from 'vitest'

// The handlers ops-prompts.ts registers, the windows it sends to and which window a call
// comes from, all faked: no electron here.
const h = vi.hoisted(() => ({
  handlers: new Map<string, (event: { sender: unknown }, ...args: unknown[]) => unknown>(),
  sent: [] as { to: string; channel: string; payload: unknown }[],
  inactive: false,
  MAIN: { id: 'main' },
  TOAST: { id: 'toast' },
  PET: { id: 'pet' }
}))

vi.mock('electron', () => ({
  ipcMain: {
    handle: (channel: string, fn: (event: { sender: unknown }, ...args: unknown[]) => unknown) => h.handlers.set(channel, fn)
  }
}))
vi.mock('./toast', () => ({
  hideToast: () => {},
  showToast: () => {},
  sendToToast: (channel: string, payload: unknown) => h.sent.push({ to: 'toast', channel, payload })
}))
vi.mock('./main-window', () => ({
  flagAttention: () => {},
  mainWindowInactive: () => h.inactive,
  send: (channel: string, payload: unknown) => h.sent.push({ to: 'main', channel, payload }),
  sendToMainWindow: (channel: string, payload: unknown) => h.sent.push({ to: 'main', channel, payload }),
  senderWindowKind: (sender: unknown) => (sender === h.MAIN ? 'main' : sender === h.TOAST ? 'toast' : 'other')
}))

import {
  pendingApprovals,
  pendingOperatorAsks,
  registerOpsPromptsIpc,
  requestOpsOperator,
  requestOpsSecret,
  requestToolApproval
} from './ops-prompts'

const call = (channel: string, sender: unknown, ...args: unknown[]): unknown => h.handlers.get(channel)!({ sender }, ...args)

/** Asks for an approval and returns its id, as the main window received it. */
function ask(signal = new AbortController().signal): { id: string; answer: Promise<unknown> } {
  const answer = requestToolApproval('s1', 'Bash', { command: 'ls' }, signal)
  const req = h.sent.filter((m) => m.channel === 'agent:approval-request').at(-1)!.payload as { approvalId: string }
  return { id: req.approvalId, answer }
}

beforeAll(() => {
  registerOpsPromptsIpc({ tellCompanionOpsWaiting: () => {}, pendingHostSecretRequests: () => [] })
})

beforeEach(() => {
  h.sent.length = 0
  h.inactive = false
  for (const p of [...pendingApprovals.values()]) p.finish({ allow: false, unanswered: true })
  for (const p of [...pendingOperatorAsks.values()]) p.finish(null)
})

describe('approval answers', () => {
  it('takes the main window’s answer', async () => {
    const { id, answer } = ask()
    expect(call('agent:approval-response', h.MAIN, { approvalId: id, allow: true })).toEqual({ ok: true })
    expect(await answer).toMatchObject({ allow: true })
  })

  it('refuses another window, and changes nothing for the other windows', () => {
    const { id } = ask()
    h.sent.length = 0
    expect(call('agent:approval-response', h.PET, { approvalId: id, allow: true })).toEqual({ ok: false })
    expect(pendingApprovals.has(id)).toBe(true)
    expect(h.sent).toEqual([])
  })

  it('takes the toast’s answer only while the toast shows that approval', async () => {
    h.inactive = true
    const shown = ask()
    h.inactive = false
    const notShown = ask()
    expect(call('agent:approval-response', h.TOAST, { approvalId: notShown.id, allow: true })).toEqual({ ok: false })
    expect(pendingApprovals.has(notShown.id)).toBe(true)
    expect(call('agent:approval-response', h.TOAST, { approvalId: shown.id, allow: true })).toEqual({ ok: true })
    expect(await shown.answer).toMatchObject({ allow: true })
  })

  it('allows only on a real true', async () => {
    for (const allow of [1, 'true', {}]) {
      const { id, answer } = ask()
      call('agent:approval-response', h.MAIN, { approvalId: id, allow })
      expect(await answer).toMatchObject({ allow: false })
    }
  })

  it('answers a malformed payload with a refusal, not an exception', () => {
    expect(call('agent:approval-response', h.MAIN, null)).toEqual({ ok: false })
    expect(call('agent:approval-response', h.MAIN, { allow: true })).toEqual({ ok: false })
  })

  it('names requests with ids that do not follow from one another', () => {
    const a = ask().id
    const b = ask().id
    expect(a).toMatch(/^appr_[0-9a-f-]{36}$/)
    expect(b).toMatch(/^appr_[0-9a-f-]{36}$/)
    expect(a).not.toBe(b)
  })
})

describe('passwords and operator asks', () => {
  it('takes a password only from the main window', async () => {
    const value = requestOpsSecret('s1', { hostId: 'h1', hostName: 'web-01', prompt: 'sudo' }, new AbortController().signal)
    const req = h.sent.find((m) => m.channel === 'ops:secret-request')!.payload as { requestId: string }
    expect(req.requestId).toMatch(/^secret_[0-9a-f-]{36}$/)
    expect(call('ops:secret-response', h.TOAST, { requestId: req.requestId, value: 'fake' })).toEqual({ ok: false })
    expect(call('ops:secret-response', h.PET, { requestId: req.requestId, value: 'fake' })).toEqual({ ok: false })
    expect(call('ops:secret-response', h.MAIN, { requestId: req.requestId, value: 'fake' })).toEqual({ ok: true })
    expect(await value).toBe('fake')
  })

  it('takes an operator’s output only from the main window', async () => {
    const out = requestOpsOperator('s1', { runId: 'r1', askId: 'a1', cmd: 'df -h', why: 'disk' }, new AbortController().signal)
    const req = h.sent.find((m) => m.channel === 'ops:operator-request')!.payload as { requestId: string }
    expect(req.requestId).toMatch(/^operator_[0-9a-f-]{36}$/)
    expect(call('ops:operator-response', h.PET, { requestId: req.requestId, output: 'x' })).toEqual({ ok: false })
    expect(pendingOperatorAsks.has(req.requestId)).toBe(true)
    expect(call('ops:operator-response', h.MAIN, { requestId: req.requestId, output: 'ok' })).toEqual({ ok: true })
    expect(await out).toBe('ok')
  })
})

describe('ops:pending', () => {
  it('hands the toast only the approvals it shows, and other windows nothing', () => {
    h.inactive = true
    const onToast = ask()
    h.inactive = false
    ask()
    void requestOpsSecret('s1', { hostId: 'h1', hostName: 'web-01', prompt: 'sudo' }, new AbortController().signal)
    const toast = call('ops:pending', h.TOAST) as { approvals: { approvalId: string }[]; secrets: unknown[] }
    expect(toast.approvals.map((a) => a.approvalId)).toEqual([onToast.id])
    expect(toast.secrets).toEqual([])
    expect((call('ops:pending', h.PET) as { approvals: unknown[] }).approvals).toEqual([])
    expect((call('ops:pending', h.MAIN) as { approvals: unknown[]; secrets: unknown[] }).approvals.length).toBe(2)
  })
})

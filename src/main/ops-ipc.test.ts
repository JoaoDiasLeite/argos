/**
 * Interventions as a window reaches them over IPC: the real handlers of ops-ipc.ts and
 * ops-prompts.ts, registered as index.ts registers them, behind the app's trust guard
 * (test-support/ipc-harness.ts). Runs open on a runbook in a temp folder, the ledger and
 * userData are temp folders, the home folder (where reports and handovers go by default)
 * is a temp folder, and every command goes to the in-memory backend (ops-backend-fake.ts):
 * nothing reaches a server, a socket or a model. The CLI's side of a run is played by
 * calling the session's tools directly (callOpsTool), as the bridge would.
 */
import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest'
import { opsLaunchFromWindow } from './terminal-ops-pure'
import * as fs from 'fs'
import * as path from 'path'

const { dir, home, rbRoot, backend, shellCalls, bridge, engine } = vi.hoisted(() => {
  const fs = require('fs') as typeof import('fs')
  const path = require('path') as typeof import('path')
  const os = require('os') as typeof import('os')
  type Exec = (argv: string[]) => { stdout?: string; stderr?: string; exitCode?: number }
  return {
    dir: fs.mkdtempSync(path.join(os.tmpdir(), 'argos-ops-ipc-')),
    home: fs.mkdtempSync(path.join(os.tmpdir(), 'argos-ops-ipc-home-')),
    rbRoot: fs.mkdtempSync(path.join(os.tmpdir(), 'argos-ops-ipc-runbooks-')),
    /** The one fake backend the app's executor gets, and what its commands answer. */
    backend: {
      fake: null as null | { calls: { kind: string; hostId: string; args: unknown }[] },
      exec: ((): { stdout: string } => ({ stdout: 'ok' })) as Exec
    },
    /** What shell.openPath and shell.openExternal were asked to open. */
    shellCalls: { opened: [] as string[], external: [] as string[] },
    /** The tokens the bridge was told to forget. */
    bridge: { revoked: [] as string[] },
    engine: { started: 0 }
  }
})

vi.mock('os', async (importOriginal) => {
  const actual = await importOriginal<typeof import('os')>()
  const homedir = (): string => home
  return { ...actual, homedir, default: { ...actual, homedir } }
})
vi.mock('electron', async () => ({
  ...(await import('./test-support/ipc-harness')).fakeElectron({ userData: dir }),
  shell: {
    openPath: async (p: string) => {
      shellCalls.opened.push(p)
      return ''
    },
    openExternal: async (u: string) => {
      shellCalls.external.push(u)
    }
  }
}))
vi.mock('./main-window', async () => ({
  ...(await import('./test-support/ipc-harness')).fakeMainWindow(),
  notifyCompanion: () => undefined
}))
vi.mock('./toast', async () => (await import('./test-support/ipc-harness')).fakeToast())
// The saved servers, as the runbook and the approval header see them; no secrets, no store.
vi.mock('./ssh', () => ({
  listHosts: () => [{ id: 'h1', name: 'web-01', host: '10.0.0.11', port: 22, username: 'ops' }],
  testConnection: async () => ({ ok: true })
}))
vi.mock('./sftp', () => ({}))
// The executor's backend is the in-memory one: no ssh connection is ever made.
vi.mock('./ops-exec', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./ops-exec')>()
  const { createFakeBackend } = await import('./ops-backend-fake')
  return {
    ...actual,
    createSshBackend: () => {
      const fake = createFakeBackend({ exec: (argv) => backend.exec(argv) })
      backend.fake = fake
      return fake
    }
  }
})
// The relay's socket is not under test here (ops-bridge.test.ts drives it): no pipe is opened.
vi.mock('./ops-bridge', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./ops-bridge')>()
  return {
    ...actual,
    startOpsBridge: async () => ({ endpoint: 'test-endpoint' }),
    registerToken: () => undefined,
    revokeToken: (token: string) => {
      bridge.revoked.push(token)
    }
  }
})
vi.mock('./claude-data', () => ({ localTranscriptExists: () => false }))
vi.mock('./planner-ipc', () => ({ forgeTextRefusal: () => 'refused' }))
vi.mock('./providers/registry', () => ({
  getEngine: () => {
    engine.started++
    throw new Error('no model runs in this test')
  }
}))
vi.mock('./auth', () => ({ buildSubprocessEnv: () => ({}) }))
vi.mock('./clipboard-read', () => ({ writeClipboardText: async () => undefined }))

import * as os from 'os'
import { from, invoke, windows } from './test-support/ipc-harness'
import { REFUSED_MESSAGE } from './window-trust-pure'
import { loadConfig, opsDir } from './config'
import { t } from './i18n'
import { sha256Hex } from './ops-audit-pure'
import { callOpsTool } from './ops-session'
import { liveOpsFor, registerOpsIpc } from './ops-ipc'
import { registerOpsPromptsIpc, requestOpsOperator, requestOpsSecret, requestToolApproval } from './ops-prompts'

const CHECK_SH = '#!/bin/sh\nnginx -t\n'
const rbDir = path.join(rbRoot, 'nginx-reload')
const PLAN = {
  steps: [
    { title: 'check nginx', hostId: 'h1', cmd: 'systemctl status nginx' },
    { title: 'reload nginx', hostId: 'h1', cmd: 'sudo systemctl reload nginx' }
  ]
}
const RELOAD = { hostId: 'h1', cmd: 'sudo systemctl reload nginx' }
const OTHER_RUN_ID = '0b1f6a52-5d1e-4c8a-9c55-3f2b7a8e9d10'

beforeAll(() => {
  // Never write to a real home: refuse to run if the redirect did not take.
  expect(os.homedir()).toBe(home)
  // The dev flags would swap in a backend of their own, past the one this file scripts.
  delete process.env.ARGOS_OPS_FAKE
  delete process.env.ARGOS_OPS_FAKE_OUT
  fs.mkdirSync(path.join(rbDir, 'scripts'), { recursive: true })
  fs.writeFileSync(path.join(rbDir, 'scripts', 'check.sh'), CHECK_SH)
  fs.writeFileSync(path.join(rbDir, 'RUNBOOK.md'), '# Reload nginx\n1. Check the config.\n')
  fs.writeFileSync(
    path.join(rbDir, 'policy.json'),
    JSON.stringify({
      version: 1,
      strict: true,
      hosts: { web: ['web-01'] },
      allow: [
        { hosts: ['web'], cmd: '^systemctl status nginx$', class: 'read', title: 'Web service status' },
        { hosts: ['web'], cmd: '^sudo systemctl reload nginx$', class: 'mutate', approval: 'ask', title: 'Reload' }
      ],
      scripts: [{ name: 'check.sh', sha256: sha256Hex(CHECK_SH), hosts: ['web'], class: 'read', title: 'Check' }],
      read: { paths: ['^/etc/nginx/.*$'] }
    })
  )
  loadConfig()
  registerOpsIpc({ requestToolApproval, requestOpsSecret, requestOpsOperator })
  registerOpsPromptsIpc({ tellCompanionOpsWaiting: () => undefined, pendingHostSecretRequests: () => [] })
})

afterAll(async () => {
  // Every run still open is stopped, and the client files they leave are let land first.
  for (const s of (await invoke('ops:running')) as { terminalId: string }[]) await invoke('ops:stop', s.terminalId)
  await new Promise((r) => setTimeout(r, 50))
  for (const d of [dir, home, rbRoot]) fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
})

// ─── Helpers ─────────────────────────────────────────────────────────────────

let terminalSeq = 0
const nextTerminalId = (): string => `opsterm_${++terminalSeq}`

const sentCount = (channel: string): number => windows.main.webContents.received(channel).length

/** The first push on `channel` to the main window after the `before`-th one. */
async function nextPush<T>(channel: string, before: number): Promise<T> {
  await vi.waitFor(() => expect(sentCount(channel)).toBeGreaterThan(before), { timeout: 4000 })
  return windows.main.webContents.received(channel)[before] as T
}

interface Run {
  id: string
  runId: string
  call: (tool: string, args?: Record<string, unknown>) => Promise<{ text: string; isError: boolean }>
}

/** Opens an intervention on a new terminal over IPC, as the start screen does. */
async function open(over: Record<string, unknown> = {}, id = nextTerminalId()): Promise<Run> {
  const r = (await invoke('ops:terminal-session', id, {
    runbookPath: rbDir,
    scope: { kind: 'host', hostId: 'h1' },
    task: 'reload nginx',
    ...over
  })) as { ok: boolean; runId: string; error?: string }
  expect(r.ok, r.error).toBe(true)
  const s = liveOpsFor(id)!
  return { id, runId: r.runId, call: (tool, args) => callOpsTool(s.session, tool, args) }
}

/** The kinds of the ledger lines of a terminal's runs, as a reopened chat reads them. */
async function kinds(terminalId: string): Promise<string[]> {
  const r = (await invoke('ops:session-events', terminalId)) as { ok: true; events: { line: { event: { kind: string } } }[] }
  return r.events.map((e) => e.line.event.kind)
}

/** Proposes the plan and approves it from the main window. */
async function approvePlan(run: Run): Promise<void> {
  const before = sentCount('agent:approval-request')
  const planning = run.call('propose_plan', PLAN)
  const req = await nextPush<{ approvalId: string }>('agent:approval-request', before)
  await invoke('agent:approval-response', { approvalId: req.approvalId, allow: true })
  expect((await planning).isError).toBe(false)
}

async function pending(): Promise<{ approvals: { approvalId: string }[]; secrets: { requestId: string }[]; operatorAsks: { requestId: string }[] }> {
  return (await invoke('ops:pending')) as never
}

/** The commands that reached the fake server, leaving out the syslog line each run writes there. */
const execs = (): { argv: string[]; stdin?: string }[] =>
  (backend.fake?.calls ?? [])
    .filter((c) => c.kind === 'exec')
    .map((c) => c.args as { argv: string[]; stdin?: string })
    .filter((c) => !c.argv.includes('logger'))

/** Every file under `root`, relative, with its content: to show a call wrote nothing. */
function snapshot(root: string): Record<string, string> {
  const out: Record<string, string> = {}
  const walk = (d: string): void => {
    if (!fs.existsSync(d)) return
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name)
      if (e.isDirectory()) walk(p)
      else out[path.relative(root, p)] = fs.readFileSync(p, 'utf-8')
    }
  }
  walk(root)
  return out
}

// ─── Decisions ───────────────────────────────────────────────────────────────

describe('a tool approval of a live intervention', () => {
  it('is answered from the main window only, once, and a malformed answer changes nothing', async () => {
    const run = await open()
    const before = sentCount('agent:approval-request')
    const planning = run.call('propose_plan', PLAN)
    const req = await nextPush<{ approvalId: string; appSessionId: string }>('agent:approval-request', before)
    expect(req.appSessionId).toBe(run.id)
    const { approvalId } = req

    await expect(from(windows.other).invoke('agent:approval-response', { approvalId, allow: true })).rejects.toThrow(REFUSED_MESSAGE)
    // The toast may answer only the approvals it is showing; this one it never got.
    expect(await from(windows.toast).invoke('agent:approval-response', { approvalId, allow: true })).toEqual({ ok: false })
    for (const bad of [null, undefined, 'yes', 42, [], {}, { allow: true }, { approvalId: 7, allow: true }]) {
      expect(await invoke('agent:approval-response', bad)).toEqual({ ok: false })
    }
    expect((await pending()).approvals.map((a) => a.approvalId)).toContain(approvalId)
    expect(await kinds(run.id)).toEqual(['run.start'])

    expect(await invoke('agent:approval-response', { approvalId, allow: true })).toEqual({ ok: true })
    expect(await planning).toEqual({ text: 'Plan approved. Proceed step by step.', isError: false })
    expect((await pending()).approvals.map((a) => a.approvalId)).not.toContain(approvalId)

    // A second answer to the same approval, even a stop, does not reach the run.
    await invoke('agent:approval-response', { approvalId, allow: false, stop: true })
    expect(await kinds(run.id)).toEqual(['run.start', 'plan.approved'])
    expect(liveOpsFor(run.id)!.ctx.ended).toBe(false)
    expect(await invoke('ops:stop', run.id)).toEqual({ ok: true })
  })

  it('takes only a real true as a yes', async () => {
    for (const allow of ['true', 1, {}, null]) {
      const run = await open()
      const before = sentCount('agent:approval-request')
      const planning = run.call('propose_plan', PLAN)
      const { approvalId } = await nextPush<{ approvalId: string }>('agent:approval-request', before)
      await invoke('agent:approval-response', { approvalId, allow })
      expect((await planning).isError).toBe(true)
      expect(await kinds(run.id)).toEqual(['run.start', 'plan.rejected'])
      await invoke('ops:stop', run.id)
    }
  })

  it('runs the command that was asked, whatever input the answer carries', async () => {
    backend.exec = () => ({ stdout: 'reloaded' })
    const run = await open()
    await approvePlan(run)
    const before = sentCount('agent:approval-request')
    const calling = run.call('run', RELOAD)
    const { approvalId } = await nextPush<{ approvalId: string }>('agent:approval-request', before)
    const execsBefore = execs().length
    await invoke('agent:approval-response', { approvalId, allow: true, updatedInput: { hostId: 'h1', cmd: 'systemctl stop nginx' } })
    expect((await calling).isError).toBe(false)
    expect(execs().slice(execsBefore).map((e) => e.argv)).toEqual([['sudo', 'systemctl', 'reload', 'nginx']])
    await invoke('ops:stop', run.id)
  })

  it('is withdrawn from every window when the run is stopped, and a late answer runs nothing', async () => {
    const run = await open()
    await approvePlan(run)
    const before = sentCount('agent:approval-request')
    const execsBefore = execs().length
    const calling = run.call('run', RELOAD)
    const { approvalId } = await nextPush<{ approvalId: string }>('agent:approval-request', before)
    const { token, mcpConfigPath } = liveOpsFor(run.id)!
    // The run's MCP config (it carries the token) lives under userData, in the terminal's own folder.
    expect(path.dirname(path.dirname(mcpConfigPath))).toBe(path.join(dir, 'ops-mcp', run.id))
    expect(fs.existsSync(mcpConfigPath)).toBe(true)

    expect(await invoke('ops:stop', run.id)).toEqual({ ok: true })
    expect((await calling).isError).toBe(true)
    expect(windows.main.webContents.received('approval:resolved')).toContain(approvalId)
    expect((await pending()).approvals.map((a) => a.approvalId)).not.toContain(approvalId)
    expect(bridge.revoked).toContain(token)
    expect(fs.existsSync(mcpConfigPath)).toBe(false)
    expect(((await invoke('ops:running')) as { terminalId: string }[]).map((r) => r.terminalId)).not.toContain(run.id)

    await invoke('agent:approval-response', { approvalId, allow: true })
    expect(execs().length).toBe(execsBefore)
    const events = ((await invoke('ops:session-events', run.id)) as { events: { line: { event: Record<string, unknown> } }[] }).events.map(
      (e) => e.line.event
    )
    expect(events.map((e) => e.kind)).toContain('run.end')
    expect(events.map((e) => e.kind)).not.toContain('call.started')
    // The call is recorded once, as ended with no answer: neither a yes nor the operator's no.
    const answered = events.filter((e) => e.kind === 'call.answered')
    expect(answered).toHaveLength(1)
    expect(answered[0]).toMatchObject({ answer: 'cancelled' })
    // A second stop has nothing to stop.
    expect(await invoke('ops:stop', run.id)).toEqual({ ok: false })
  })
})

describe('a sudo password asked by a live intervention', () => {
  const PASSWORD = 'correct-horse-battery'

  /** Opens a run whose sudo wants a password, approves the reload, and waits for the prompt. */
  async function askedForPassword(): Promise<{ run: Run; calling: Promise<{ text: string; isError: boolean }>; requestId: string }> {
    backend.exec = (argv) =>
      argv[0] === 'sudo' && argv[1] !== '-S' ? { exitCode: 1, stdout: '', stderr: 'sudo: a password is required' } : { stdout: 'reloaded' }
    const run = await open()
    await approvePlan(run)
    const approvals = sentCount('agent:approval-request')
    const secrets = sentCount('ops:secret-request')
    const calling = run.call('run', RELOAD)
    const { approvalId } = await nextPush<{ approvalId: string }>('agent:approval-request', approvals)
    await invoke('agent:approval-response', { approvalId, allow: true })
    const { requestId } = await nextPush<{ requestId: string }>('ops:secret-request', secrets)
    return { run, calling, requestId }
  }

  it('is taken from the main window only, once, and is never logged or pushed to a window', async () => {
    const { run, calling, requestId } = await askedForPassword()
    expect(windows.toast.webContents.received('ops:secret-request')).toEqual([])

    await expect(from(windows.toast).invoke('ops:secret-response', { requestId, value: 'x' })).rejects.toThrow(REFUSED_MESSAGE)
    await expect(from(windows.other).invoke('ops:secret-response', { requestId, value: 'x' })).rejects.toThrow(REFUSED_MESSAGE)
    for (const bad of [null, undefined, 'x', { value: 'x' }, { requestId: 5, value: 'x' }]) await invoke('ops:secret-response', bad)
    expect((await pending()).secrets.map((s) => s.requestId)).toContain(requestId)

    const execsBefore = execs().length
    await invoke('ops:secret-response', { requestId, value: PASSWORD })
    expect((await calling).isError).toBe(false)
    const ran = execs().slice(execsBefore)
    expect(ran).toEqual([{ argv: ['sudo', '-S', '-k', '-p', '', 'systemctl', 'reload', 'nginx'], stdin: `${PASSWORD}\n`, timeoutMs: 60_000 }])

    // A second answer to the same prompt changes nothing and runs nothing.
    await invoke('ops:secret-response', { requestId, value: 'another' })
    expect(execs().length).toBe(execsBefore + 1)
    expect((await pending()).secrets.map((s) => s.requestId)).not.toContain(requestId)

    const ledgerDir = path.join(dir, 'ops-audit')
    expect(JSON.stringify(snapshot(ledgerDir))).not.toContain(PASSWORD)
    for (const w of [windows.main, windows.toast, windows.other]) expect(JSON.stringify(w.webContents.sent)).not.toContain(PASSWORD)
    await invoke('ops:stop', run.id)
  })

  it('treats an answer that is not text as no password', async () => {
    const { run, calling, requestId } = await askedForPassword()
    const execsBefore = execs().length
    await invoke('ops:secret-response', { requestId, value: { text: PASSWORD } })
    expect((await calling).isError).toBe(true)
    expect(execs().slice(execsBefore)).toEqual([])
    await invoke('ops:stop', run.id)
  })
})

describe("an operator ask of a live intervention", () => {
  it('is answered from the main window only, once, and a malformed answer changes nothing', async () => {
    const run = await open()
    const before = sentCount('ops:operator-request')
    const asking = run.call('ask_operator', { cmd: 'id', why: 'which user', hostId: 'h1' })
    const req = await nextPush<{ requestId: string; askId: string; appSessionId: string }>('ops:operator-request', before)
    expect(req.appSessionId).toBe(run.id)
    expect(windows.toast.webContents.received('ops:operator-request')).toEqual([])

    await expect(from(windows.toast).invoke('ops:operator-response', { requestId: req.requestId, output: 'x' })).rejects.toThrow(REFUSED_MESSAGE)
    await expect(from(windows.other).invoke('ops:operator-response', { requestId: req.requestId, output: 'x' })).rejects.toThrow(REFUSED_MESSAGE)
    await expect(from(windows.toast).invoke('ops:operator-terminal', run.id, req.askId)).rejects.toThrow(REFUSED_MESSAGE)
    for (const bad of [null, undefined, 'x', { output: 'x' }, { requestId: 5, output: 'x' }]) await invoke('ops:operator-response', bad)
    expect((await pending()).operatorAsks.map((a) => a.requestId)).toContain(req.requestId)

    await invoke('ops:operator-response', { requestId: req.requestId, output: 'uid=1000(ops)' })
    expect((await asking).text).toContain('uid=1000(ops)')
    await invoke('ops:operator-response', { requestId: req.requestId, output: 'uid=0(root)' })
    expect((await kinds(run.id)).filter((k) => k === 'operator.answered')).toHaveLength(1)
    expect((await pending()).operatorAsks.map((a) => a.requestId)).not.toContain(req.requestId)
    await invoke('ops:stop', run.id)
  })

  it('opens no terminal on the server with the experimental features off', async () => {
    const run = await open()
    const before = sentCount('ops:operator-request')
    const asking = run.call('ask_operator', { cmd: 'id', why: 'which user', hostId: 'h1' })
    const req = await nextPush<{ requestId: string; askId: string }>('ops:operator-request', before)
    expect(await invoke('ops:operator-terminal', run.id, req.askId)).toEqual({ ok: false, error: t('main.ipc.ops.operatorTerminalOff') })
    expect(await invoke('ops:operator-terminal', 42, null)).toEqual({ ok: false, error: t('main.ipc.ops.noLiveSession') })
    expect(await kinds(run.id)).not.toContain('operator.terminal')
    await invoke('ops:stop', run.id)
    expect((await asking).isError).toBe(true)
  })
})

// ─── Starting, stopping and listing runs ─────────────────────────────────────

describe('ops:terminal-session', () => {
  it('refuses a terminal id that is not a plain name, and opens nothing', async () => {
    const intervention = { runbookPath: rbDir, scope: { kind: 'host', hostId: 'h1' }, task: 'x' }
    const running = await invoke('ops:running')
    for (const id of [42, null, '', '../x', 'a/b', 'a\\b', 'a b', 'x'.repeat(129)]) {
      expect(await invoke('ops:terminal-session', id, intervention)).toEqual({ ok: false, error: t('main.ipc.ops.invalidTerminalId') })
    }
    expect(fs.existsSync(path.join(dir, 'x'))).toBe(false)
    expect(await invoke('ops:running')).toEqual(running)
  })

  it('refuses a malformed intervention, and opens nothing', async () => {
    const ok = { runbookPath: rbDir, scope: { kind: 'host', hostId: 'h1' }, task: 'x' }
    const cases: [unknown, string][] = [
      [null, t('main.ipc.ops.noIntervention')],
      ['x', t('main.ipc.ops.noIntervention')],
      [[ok], t('main.ipc.ops.noIntervention')],
      [{ ...ok, runbookPath: '' }, t('main.ipc.ops.noRunbookFolder')],
      [{ ...ok, runbookPath: 42 }, t('main.ipc.ops.noRunbookFolder')],
      [{ ...ok, scope: undefined }, t('main.ipc.ops.interventionNoServer')],
      [{ ...ok, scope: { kind: 'host' } }, t('main.ipc.ops.interventionNoServer')],
      [{ ...ok, scope: { kind: 'host', hostId: '' } }, t('main.ipc.ops.interventionNoServer')],
      [{ ...ok, scope: { kind: 'everywhere' } }, t('main.ipc.ops.interventionNoServer')],
      [{ ...ok, task: 42 }, t('main.ipc.ops.interventionNoTask')]
    ]
    for (const [intervention, error] of cases) {
      const id = nextTerminalId()
      expect(await invoke('ops:terminal-session', id, intervention)).toEqual({ ok: false, error })
      expect(liveOpsFor(id)).toBeUndefined()
    }
  })

  it('opens no run on a folder that is not a runbook', async () => {
    const id = nextTerminalId()
    const empty = fs.mkdtempSync(path.join(rbRoot, 'empty-'))
    const r = (await invoke('ops:terminal-session', id, { runbookPath: empty, scope: { kind: 'open' }, task: 'x' })) as { ok: boolean }
    expect(r.ok).toBe(false)
    expect(liveOpsFor(id)).toBeUndefined()
    expect(fs.existsSync(path.join(dir, 'ops-mcp', id))).toBe(false)
    expect(await kinds(id)).toEqual([])
  })

  // The window relays this answer to terminal:create, which lets through only a launch
  // main wrote for that terminal: the two handlers have to agree on where that is.
  it('answers with a launch that the terminal of the same id is allowed to start', async () => {
    const id = nextTerminalId()
    const res = (await invoke('ops:terminal-session', id, { runbookPath: rbDir, scope: { kind: 'host', hostId: 'h1' }, task: 'reload nginx' })) as {
      ok: boolean
      env: Record<string, string>
      mcpConfigPath: string
    }
    expect(res.ok).toBe(true)
    const root = path.join(dir, 'ops-mcp')
    const launch = opsLaunchFromWindow({ env: res.env, mcpConfigPath: res.mcpConfigPath }, id, root)
    expect(launch).toEqual({ env: res.env, mcpConfigPath: res.mcpConfigPath })
    expect(Object.keys(res.env).length).toBeGreaterThan(0)
    // Another terminal cannot start with it.
    expect(opsLaunchFromWindow({ env: res.env, mcpConfigPath: res.mcpConfigPath }, nextTerminalId(), root)).toBeNull()
    await invoke('ops:stop', id)
  })

  it('opens one run for two requests at once, and hands a remount the same run', async () => {
    const id = nextTerminalId()
    const intervention = { runbookPath: rbDir, scope: { kind: 'host', hostId: 'h1' }, task: 'reload nginx' }
    const [a, b] = (await Promise.all([invoke('ops:terminal-session', id, intervention), invoke('ops:terminal-session', id, intervention)])) as {
      runId: string
    }[]
    expect(a.runId).toBe(b.runId)
    const again = (await invoke('ops:terminal-session', id, intervention)) as { runId: string }
    expect(again.runId).toBe(a.runId)
    expect((await kinds(id)).filter((k) => k === 'run.start')).toHaveLength(1)

    // Another intervention on the same terminal ends the first run before it opens its own.
    const other = (await invoke('ops:terminal-session', id, { ...intervention, task: 'something else' })) as { runId: string }
    expect(other.runId).not.toBe(a.runId)
    expect(await kinds(id)).toEqual(['run.start', 'run.end', 'run.start'])
    await invoke('ops:stop', id)
  })

  it('hands a reloaded window the live interventions without their token or config', async () => {
    const run = await open()
    const s = liveOpsFor(run.id)!
    const running = (await invoke('ops:running')) as { terminalId: string; runId: string }[]
    expect(running.find((r) => r.terminalId === run.id)?.runId).toBe(run.runId)
    const text = JSON.stringify(running)
    expect(text).not.toContain(s.token)
    expect(text).not.toContain(s.mcpConfigPath.replace(/\\/g, '\\\\'))
    await expect(from(windows.toast).invoke('ops:running')).rejects.toThrow(REFUSED_MESSAGE)
    await expect(from(windows.other).invoke('ops:running')).rejects.toThrow(REFUSED_MESSAGE)
    await invoke('ops:stop', run.id)
  })
})

describe('ops:stop', () => {
  it('stops only a live intervention named by its terminal', async () => {
    for (const id of [42, null, '', 'opsterm_unknown', { id: 'x' }]) expect(await invoke('ops:stop', id)).toEqual({ ok: false })
  })
})

describe('ops:runs', () => {
  type Page = { ok: true; runs: { runId: string }[]; next?: { day: string; skip: number } }

  it('reads from the newest day for any cursor or limit it cannot use', async () => {
    // Two runs at least, so a page of one has a next page.
    for (let i = 0; i < 2; i++) await invoke('ops:stop', (await open()).id)
    const newest = (await invoke('ops:runs', {})) as Page
    expect(newest.ok).toBe(true)
    expect(newest.runs.length).toBeGreaterThanOrEqual(2)

    // What a well-formed request does, so the fallbacks below are told apart from it.
    const first = (await invoke('ops:runs', { limit: 1 })) as Page
    expect(first.runs).toHaveLength(1)
    const next = first.next!
    expect(next).toBeDefined()
    const second = (await invoke('ops:runs', { cursor: next })) as Page
    expect(second.runs[0].runId).toBe(newest.runs[1].runId)
    expect(await invoke('ops:runs', { hostId: 'no-such-server' })).toMatchObject({ ok: true, runs: [] })

    const cursors = ['x', 42, { ...next, day: `../${next.day}` }, { ...next, skip: -1 }, { ...next, skip: 1.5 }, { ...next, skip: '1' }, { ...next, day: 20260101 }]
    for (const cursor of cursors) expect(await invoke('ops:runs', { cursor })).toEqual(newest)
    for (const limit of [Number.NaN, -1, 0, Number.POSITIVE_INFINITY, '1']) expect(await invoke('ops:runs', { limit })).toEqual(newest)
    for (const opts of ['x', 42, null, [], { hostId: 42 }, { hostId: '' }]) expect(await invoke('ops:runs', opts)).toEqual(newest)
  })
})

describe('the channels that name a run, a session or a script', () => {
  it('refuse an id Argos did not write, and open nothing', async () => {
    const bad = [42, null, '', '../x', 'a.b', 'x'.repeat(65), `${OTHER_RUN_ID}/..`]
    for (const id of bad) {
      expect(await invoke('ops:base-proposal', id)).toEqual({ ok: false, error: t('main.ipc.ops.invalidRunId') })
      expect(await invoke('ops:open-base-issue', id)).toEqual({ ok: false, error: t('main.ipc.ops.invalidRunId') })
    }
    expect(shellCalls.external).toEqual([])
    for (const id of [42, null, '']) {
      expect(await invoke('ops:report', id, 'internal')).toEqual({ ok: false, error: t('main.ipc.ops.noRunId') })
      expect(await invoke('ops:session-events', id)).toEqual({ ok: false, error: t('main.ipc.ops.noSessionId') })
    }
    expect(await invoke('ops:report', OTHER_RUN_ID, 'secret')).toEqual({ ok: false, error: t('main.ipc.ops.unknownReportKind', { kind: 'secret' }) })
    for (const date of ['../../x', '2026-1-1', 42]) expect(await invoke('ops:verify', date)).toMatchObject({ ok: false })
  })

  it('read a live session only, and a script only as the policy names it', async () => {
    for (const id of [42, '', 'opsterm_unknown']) {
      expect(await invoke('ops:scripts', id)).toEqual({ ok: false, error: t('main.ipc.ops.noLiveSession') })
      expect(await invoke('ops:script-source', id, 'check.sh')).toEqual({ ok: false, error: t('main.ipc.ops.noLiveSession') })
      expect(await invoke('ops:reference', id, OTHER_RUN_ID)).toEqual({ ok: false, error: t('main.ipc.ops.noLiveSession') })
    }
    const run = await open()
    expect(await invoke('ops:script-source', run.id, 42)).toEqual({ ok: false, error: t('main.ipc.ops.scriptNameRequired') })
    for (const name of ['../policy.json', '../RUNBOOK.md', 'other.sh']) {
      expect(await invoke('ops:script-source', run.id, name)).toMatchObject({ ok: false })
    }
    expect(await invoke('ops:script-source', run.id, 'check.sh')).toEqual({ ok: true, text: CHECK_SH, sha256: sha256Hex(CHECK_SH) })
    await invoke('ops:stop', run.id)
  })

  it('refer a live run only to an earlier run in its scope, and log nothing otherwise', async () => {
    const run = await open()
    expect(await invoke('ops:reference', run.id, '../x')).toEqual({ ok: false, error: t('main.ipc.ops.invalidRunId') })
    expect(await invoke('ops:reference', run.id, OTHER_RUN_ID)).toEqual({ ok: false, error: t('main.ipc.ops.referenceOutOfScope') })
    expect(await kinds(run.id)).toEqual(['run.start'])
    await invoke('ops:stop', run.id)
  })

  it('never start a model for a command it cannot explain', async () => {
    for (const argv of [42, null, 'ls -la', [], [1, 2]]) expect(await invoke('ops:explain-command', argv)).toMatchObject({ ok: false })
    expect(engine.started).toBe(0)
  })
})

describe('the channels that open a file or a folder', () => {
  it('open only the two files of a folder that loads as a runbook', async () => {
    shellCalls.opened.length = 0
    for (const which of ['secrets.txt', '../policy.json', 'scripts/check.sh', 42]) {
      expect(await invoke('ops:open-runbook-file', rbDir, which)).toMatchObject({ ok: false })
    }
    for (const d of [42, '', path.join(rbRoot, 'missing')]) expect(await invoke('ops:open-runbook-file', d, 'RUNBOOK.md')).toMatchObject({ ok: false })
    expect(shellCalls.opened).toEqual([])
    expect(await invoke('ops:open-runbook-file', rbDir, 'RUNBOOK.md')).toEqual({ ok: true })
    expect(shellCalls.opened).toEqual([path.join(rbDir, 'RUNBOOK.md')])
  })

  it('open only the ops folders it knows by name', async () => {
    shellCalls.opened.length = 0
    for (const which of ['x', '../', 42, null, 'runbooks']) expect(await invoke('ops:open-folder', which)).toMatchObject({ ok: false })
    expect(shellCalls.opened).toEqual([])
    expect(await invoke('ops:open-folder', 'reports')).toEqual({ ok: true, path: opsDir('reportsDir') })
    expect(shellCalls.opened).toEqual([opsDir('reportsDir')])
  })
})

// ─── Files written ───────────────────────────────────────────────────────────

describe('ops:save-report', () => {
  it('writes nothing for a run id that is not a plain name, or for the client report', async () => {
    const before = snapshot(home)
    for (const id of [42, null, '', '../x', 'a/b', 'a\\b', '..', 'a.b']) {
      expect(await invoke('ops:save-report', id, 'internal')).toEqual({ ok: false, error: t('main.ipc.ops.invalidRunId') })
    }
    expect(await invoke('ops:save-report', OTHER_RUN_ID, 'client')).toEqual({ ok: false, error: t('main.ipc.ops.unknownReportKind', { kind: 'client' }) })
    expect(await invoke('ops:save-report', OTHER_RUN_ID, '../x')).toMatchObject({ ok: false })
    expect(snapshot(home)).toEqual(before)
  })

  it('saves a report as a new file in its own folder only, whatever the run was named after', async () => {
    const runbookBefore = snapshot(rbRoot)
    const run = await open({ client: '../../outside\\up', task: '../.. /etc/passwd C:\\Windows' })
    await invoke('ops:stop', run.id)

    const reports = opsDir('reportsDir')
    const handovers = opsDir('handoversDir')
    const internal = (await invoke('ops:save-report', run.runId, 'internal')) as { ok: true; path: string }
    expect(internal.ok).toBe(true)
    expect(path.dirname(internal.path)).toBe(reports)
    const written = fs.readFileSync(internal.path, 'utf-8')

    // A second save never edits the first.
    expect(await invoke('ops:save-report', run.runId, 'internal')).toEqual({
      ok: false,
      error: t('main.ipc.ops.reportExists', { file: internal.path })
    })
    expect(fs.readFileSync(internal.path, 'utf-8')).toBe(written)

    const first = (await invoke('ops:save-report', run.runId, 'handover')) as { ok: true; path: string }
    const second = (await invoke('ops:save-report', run.runId, 'handover')) as { ok: true; path: string }
    expect(path.dirname(first.path)).toBe(handovers)
    expect(path.dirname(second.path)).toBe(handovers)
    expect(second.path).toBe(first.path.replace(/\.md$/, '-2.md'))

    // Nothing lands outside the two folders, and the runbook is left as it was.
    const files = Object.keys(snapshot(home)).map((f) => path.dirname(path.join(home, f)))
    expect(new Set(files)).toEqual(new Set([reports, handovers]))
    expect(snapshot(rbRoot)).toEqual(runbookBefore)
  })

  it('refuses a runbook folder it cannot load rather than saving without it', async () => {
    const run = await open()
    await invoke('ops:stop', run.id)
    const before = snapshot(home)
    expect(await invoke('ops:save-report', run.runId, 'internal', path.join(rbRoot, 'missing'))).toMatchObject({ ok: false })
    expect(snapshot(home)).toEqual(before)
  })
})

describe('the client file left when an intervention that changed something ends', () => {
  it('lands in the reports folder only', async () => {
    backend.exec = () => ({ stdout: 'reloaded' })
    const run = await open()
    await approvePlan(run)
    const before = sentCount('agent:approval-request')
    const calling = run.call('run', RELOAD)
    const { approvalId } = await nextPush<{ approvalId: string }>('agent:approval-request', before)
    await invoke('agent:approval-response', { approvalId, allow: true })
    expect((await calling).isError).toBe(false)
    const runbookBefore = snapshot(rbRoot)
    await invoke('ops:stop', run.id)

    const reports = opsDir('reportsDir')
    await vi.waitFor(() => expect(fs.readdirSync(reports).some((f) => f.endsWith(`${run.runId}-cliente.md`))).toBe(true), { timeout: 4000 })
    expect(snapshot(rbRoot)).toEqual(runbookBefore)
  })
})

describe('prompts:write', () => {
  it('writes a prompt file under the prompts folder only, for a plain session id and a bounded text', async () => {
    const before = snapshot(dir)
    for (const id of [42, null, '', '../x', 'a/b', 'a\\b', 'a.b', 'x'.repeat(129)]) {
      expect(await invoke('prompts:write', id, 'hello')).toEqual({ ok: false, error: t('main.ipc.prompts.invalidSessionId') })
    }
    for (const text of [42, null, { text: 'x' }, 'x'.repeat(512 * 1024 + 1)]) {
      expect(await invoke('prompts:write', 'session-1', text)).toEqual({ ok: false, error: t('main.ipc.prompts.textInvalid') })
    }
    expect(snapshot(dir)).toEqual(before)

    const r = (await invoke('prompts:write', 'session-1', 'the board')) as { ok: true; path: string }
    expect(r).toEqual({ ok: true, path: path.join(dir, 'prompts', 'session-1.md') })
    expect(fs.readFileSync(r.path, 'utf-8')).toBe('the board')
  })
})

// ─── Which windows reach the interventions ───────────────────────────────────

describe('the intervention channels, by window', () => {
  // Each channel with a call that, from the main window, is served (an answer, even a refusal
  // of the arguments) rather than refused for the window it came from.
  const mainCalls: [string, unknown[]][] = [
    ['ops:terminal-session', ['', {}]],
    ['ops:stop', ['opsterm_unknown']],
    ['ops:scripts', ['opsterm_unknown']],
    ['ops:script-source', ['opsterm_unknown', 'check.sh']],
    ['ops:reference', ['opsterm_unknown', OTHER_RUN_ID]],
    ['ops:explain-command', [42]],
    ['ops:builtin-runbook', []],
    ['ops:load-runbook', ['']],
    ['ops:scan-runbooks', []],
    ['ops:open-runbook-file', ['', 'RUNBOOK.md']],
    ['ops:open-folder', ['x']],
    ['ops:runs', [{}]],
    ['ops:session-events', ['']],
    ['ops:report', ['', 'internal']],
    ['ops:save-report', ['', 'internal']],
    ['ops:verify', ['x']],
    ['ops:ledger-info', []],
    ['ops:base-proposal', ['']],
    ['ops:open-base-issue', ['']],
    ['prompts:write', ['', 'x']]
  ]

  for (const [channel, args] of mainCalls) {
    it(`serves ${channel} to the main window and refuses it to the toast and any other window`, async () => {
      await expect(invoke(channel, ...args)).resolves.toBeDefined()
      await expect(from(windows.toast).invoke(channel, ...args)).rejects.toThrow(REFUSED_MESSAGE)
      await expect(from(windows.other).invoke(channel, ...args)).rejects.toThrow(REFUSED_MESSAGE)
    })
  }

  it('opens no run for another window, and leaves a live one to the main window', async () => {
    const id = nextTerminalId()
    const intervention = { runbookPath: rbDir, scope: { kind: 'host', hostId: 'h1' }, task: 'reload nginx' }
    await expect(from(windows.other).invoke('ops:terminal-session', id, intervention)).rejects.toThrow(REFUSED_MESSAGE)
    expect(liveOpsFor(id)).toBeUndefined()
    expect(await kinds(id)).toEqual([])

    const run = await open()
    for (const w of [windows.toast, windows.other]) {
      await expect(from(w).invoke('ops:stop', run.id)).rejects.toThrow(REFUSED_MESSAGE)
      await expect(from(w).invoke('ops:scripts', run.id)).rejects.toThrow(REFUSED_MESSAGE)
      await expect(from(w).invoke('ops:script-source', run.id, 'check.sh')).rejects.toThrow(REFUSED_MESSAGE)
      await expect(from(w).invoke('ops:reference', run.id, OTHER_RUN_ID)).rejects.toThrow(REFUSED_MESSAGE)
    }
    expect(liveOpsFor(run.id)!.ctx.ended).toBe(false)
    expect(await kinds(run.id)).toEqual(['run.start'])
    expect(await invoke('ops:stop', run.id)).toEqual({ ok: true })
  })

  it('writes, opens and asks nothing for another window', async () => {
    const run = await open()
    await invoke('ops:stop', run.id)
    shellCalls.opened.length = 0
    shellCalls.external.length = 0
    const homeBefore = snapshot(home)
    const prompts = path.join(dir, 'prompts')
    const promptsBefore = snapshot(prompts)
    const started = engine.started
    for (const w of [windows.toast, windows.other]) {
      const call = from(w)
      await expect(call.invoke('ops:save-report', run.runId, 'internal')).rejects.toThrow(REFUSED_MESSAGE)
      await expect(call.invoke('prompts:write', 'session-1', 'the board')).rejects.toThrow(REFUSED_MESSAGE)
      await expect(call.invoke('ops:open-folder', 'reports')).rejects.toThrow(REFUSED_MESSAGE)
      await expect(call.invoke('ops:open-runbook-file', rbDir, 'RUNBOOK.md')).rejects.toThrow(REFUSED_MESSAGE)
      await expect(call.invoke('ops:open-base-issue', run.runId)).rejects.toThrow(REFUSED_MESSAGE)
      await expect(call.invoke('ops:explain-command', ['ls', '-la'])).rejects.toThrow(REFUSED_MESSAGE)
    }
    expect(snapshot(home)).toEqual(homeBefore)
    expect(snapshot(prompts)).toEqual(promptsBefore)
    expect(shellCalls.opened).toEqual([])
    expect(shellCalls.external).toEqual([])
    expect(engine.started).toBe(started)
  })
})

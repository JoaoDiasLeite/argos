/**
 * The Planner as a window reaches it over IPC: the real handlers of planner-ipc.ts, the real
 * week and sprint stores in a temp folder, behind the app's trust guard
 * (test-support/ipc-harness.ts). The model is a fake engine: nothing is ever started.
 */
import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest'
import * as fs from 'fs'
import * as path from 'path'

const { dir, home, engine } = vi.hoisted(() => {
  const fs = require('fs') as typeof import('fs')
  const path = require('path') as typeof import('path')
  const os = require('os') as typeof import('os')
  return {
    dir: fs.mkdtempSync(path.join(os.tmpdir(), 'argos-planner-ipc-')),
    home: fs.mkdtempSync(path.join(os.tmpdir(), 'argos-planner-ipc-home-')),
    /** What the fake engine answers each run with; null holds the run until it is stopped.
     *  The controller of each run it was handed, the forge servers found, and the stop
     *  signal each WSL run was given. */
    engine: {
      reply: null as string | null,
      started: 0,
      controllers: [] as AbortController[],
      servers: [] as { name: string; source: string; config?: Record<string, unknown> }[],
      wslSignals: [] as (AbortSignal | undefined)[]
    }
  }
})

vi.mock('os', async (importOriginal) => {
  const actual = await importOriginal<typeof import('os')>()
  const homedir = (): string => home
  return { ...actual, homedir, default: { ...actual, homedir } }
})
vi.mock('electron', async () => (await import('./test-support/ipc-harness')).fakeElectron({ userData: dir }))
vi.mock('./main-window', async () => (await import('./test-support/ipc-harness')).fakeMainWindow())
vi.mock('./providers/registry', () => ({
  getEngine: () => ({
    run: (opts: { abortController: AbortController }) => {
      engine.started++
      engine.controllers.push(opts.abortController)
      const reply = engine.reply
      return (async function* () {
        if (reply !== null) {
          yield { type: 'text-delta', text: reply }
          yield { type: 'result', isError: false, costUsd: 0.01 }
          return
        }
        // Held until stopped, as a model still thinking.
        await new Promise<void>((resolve) => opts.abortController.signal.addEventListener('abort', () => resolve(), { once: true }))
        throw new Error('aborted')
      })()
    }
  })
}))
vi.mock('./auth', () => ({ buildSubprocessEnv: () => ({}) }))
vi.mock('./accounts', () => ({ accountConfigDir: () => undefined }))
vi.mock('./provider-accounts', () => ({ providerAccountEnv: () => ({}) }))
vi.mock('./mcp', () => ({ listMcpServers: async () => engine.servers, mcpServersForProject: () => ({}) }))
vi.mock('./git', () => ({ getLog: async () => [], getRemoteUrl: async () => null }))
vi.mock('./wsl', () => ({
  // Held until stopped, as a WSL run still reading the forge.
  runWslOneShot: (_distro: string, _prompt: string, opts: { signal?: AbortSignal }) => {
    engine.wslSignals.push(opts.signal)
    return new Promise((resolve) => opts.signal?.addEventListener('abort', () => resolve({ ok: false, text: '' }), { once: true }))
  },
  wslClaudeConfinesRun: async () => true
}))

import { from, invoke, windows } from './test-support/ipc-harness'
import { REFUSED_MESSAGE } from './window-trust-pure'
import { loadConfig, setUiPrefs } from './config'
import { registerPlannerIpc } from './planner-ipc'

const WEEK = '2026-12-07'
const plannerDir = path.join(dir, 'planner')
const companionSprintChanged = vi.fn()

/** Lets the handlers' promise chains settle, with no timer. */
const settle = async (): Promise<void> => {
  for (let i = 0; i < 10; i++) await Promise.resolve()
}

function track<T>(p: Promise<T>): { done: boolean; value?: T } {
  const state: { done: boolean; value?: T } = { done: false }
  void p.then((v) => {
    state.done = true
    state.value = v
  })
  return state
}

const week = (title: string) => ({
  weekStart: WEEK,
  priorities: [],
  tasks: [{ id: 't1', title, day: 0, done: false }],
  createdAt: 1,
  updatedAt: 1
})

beforeAll(() => {
  loadConfig()
  registerPlannerIpc({ companionSprintChanged })
})

afterAll(() => {
  fs.rmSync(dir, { recursive: true, force: true })
  fs.rmSync(home, { recursive: true, force: true })
})

describe('the week', () => {
  it('reads back what was saved, from disk', async () => {
    await invoke('planner:save', week('Write the report'))
    expect(fs.readdirSync(plannerDir)).toEqual([`${WEEK}.json`])
    const read = (await invoke('planner:get', WEEK)) as { tasks: { title: string }[] }
    expect(read.tasks.map((t) => t.title)).toEqual(['Write the report'])
  })

  it("says why a damaged week could not be read, in the operator's language, and leaves it on disk", async () => {
    const damaged = path.join(plannerDir, '2026-11-30.json')
    fs.mkdirSync(plannerDir, { recursive: true })
    fs.writeFileSync(damaged, '{ not json')
    setUiPrefs({ language: 'pt-PT' })
    try {
      await expect(invoke('planner:get', '2026-11-30')).rejects.toThrow(
        'O plano da semana de 2026-11-30 está danificado e não foi possível lê-lo'
      )
      expect(fs.readFileSync(damaged, 'utf8')).toBe('{ not json')
    } finally {
      setUiPrefs({ language: 'en' })
      // The folder goes back to the one saved week the other tests count on.
      for (const f of fs.readdirSync(plannerDir)) if (f.startsWith('2026-11-30.json')) fs.rmSync(path.join(plannerDir, f))
    }
  })

  it('tells the companion when a sprint is saved or deleted', async () => {
    companionSprintChanged.mockClear()
    const sprint = { id: 's1', name: 'Sprint 1', goal: '', startDate: '2026-12-07', endDate: '2026-12-18', status: 'active', items: [], createdAt: 1, updatedAt: 1 }
    await invoke('sprint:save', sprint)
    const listed = (await invoke('sprint:list')) as { sprints: { id: string }[] }
    expect(listed.sprints.map((s) => s.id)).toContain('s1')
    // A delete answers with the sprints left.
    const left = (await invoke('sprint:delete', 's1')) as { id: string }[]
    expect(left.map((s) => s.id)).not.toContain('s1')
    expect(((await invoke('sprint:list')) as { sprints: { id: string }[] }).sprints).toEqual([])
    expect(companionSprintChanged).toHaveBeenCalledTimes(2)
  })
})

describe('stopping a model run', () => {
  it('is served to the main window only, and a stopped run answers cancelled without saving', async () => {
    await invoke('planner:save', week('Write the report'))
    const before = fs.readFileSync(path.join(plannerDir, `${WEEK}.json`), 'utf8')
    engine.reply = null
    const pending = invoke('planner:assist', { mode: 'review', week: week('Something else'), runId: 'run-a' })
    const run = track(pending)
    await settle()
    expect(engine.started).toBe(1)

    await expect(from(windows.toast).invoke('planner:cancel', 'run-a')).rejects.toThrow(REFUSED_MESSAGE)
    await expect(from(windows.other).invoke('planner:cancel', 'run-a')).rejects.toThrow(REFUSED_MESSAGE)
    await settle()
    expect(run.done, 'a refused stop leaves the run going').toBe(false)

    expect(await invoke('planner:cancel', 'run-a')).toBe(true)
    expect(await pending).toEqual({ ok: false, cancelled: true, costUsd: 0 })
    expect(fs.readFileSync(path.join(plannerDir, `${WEEK}.json`), 'utf8')).toBe(before)
    expect(fs.readdirSync(plannerDir)).toEqual([`${WEEK}.json`])

    // The run is over: stopping it again finds nothing.
    expect(await invoke('planner:cancel', 'run-a')).toBe(false)
  })

  it('stops only the run it names', async () => {
    engine.reply = null
    const heldRun = invoke('planner:assist', { mode: 'review', week: week('x'), runId: 'run-b' })
    const held = track(heldRun)
    await settle()
    engine.reply = '{"score": 7}'
    const answered = await invoke('planner:assist', { mode: 'review', week: week('x'), runId: 'run-c' })
    expect(answered).toEqual({ ok: true, data: { score: 7 }, costUsd: 0.01 })
    expect(await invoke('planner:cancel', 'run-c'), 'a finished run is not there to stop').toBe(false)
    await settle()
    expect(held.done).toBe(false)

    expect(await invoke('planner:cancel', 'run-b')).toBe(true)
    expect(await heldRun).toMatchObject({ cancelled: true })
  })

  it('ignores a stop that does not name a run', async () => {
    expect(await invoke('planner:cancel', 42)).toBe(false)
    expect(await invoke('planner:cancel', 'no-such-run')).toBe(false)
  })
})

describe('a stopped run stops its process', () => {
  // The engine is handed the run's controller, and the stop aborts it: that abort is what
  // ends the CLI and what it started (the SDK for Claude Code, stop-on-abort for the others).
  it('aborts the controller the Planner help gave the engine', async () => {
    engine.reply = null
    engine.controllers = []
    const pending = invoke('planner:assist', { mode: 'review', week: week('x'), runId: 'stop-assist' })
    await settle()
    expect(engine.controllers).toHaveLength(1)
    expect(engine.controllers[0].signal.aborted).toBe(false)
    expect(await invoke('planner:cancel', 'stop-assist')).toBe(true)
    expect(await pending).toMatchObject({ cancelled: true })
    expect(engine.controllers[0].signal.aborted).toBe(true)
  })

  it('aborts the controller the standup draft gave the engine', async () => {
    engine.reply = null
    engine.controllers = []
    const pending = invoke('standup:generate', { date: '2026-12-08', runId: 'stop-standup' })
    await vi.waitFor(() => expect(engine.controllers).toHaveLength(1))
    expect(await invoke('planner:cancel', 'stop-standup')).toBe(true)
    expect(await pending).toMatchObject({ cancelled: true })
    expect(engine.controllers[0].signal.aborted).toBe(true)
  })

  it('aborts the controller a local backlog import gave the engine', async () => {
    engine.reply = null
    engine.controllers = []
    engine.servers = [{ name: 'gitlab', source: 'local', config: { command: 'gitlab-mcp' } }]
    const pending = invoke('sprint:backfill', { forge: 'gitlab', runId: 'stop-local' })
    await vi.waitFor(() => expect(engine.controllers).toHaveLength(1))
    expect(await invoke('planner:cancel', 'stop-local')).toBe(true)
    expect(await pending).toMatchObject({ cancelled: true })
    expect(engine.controllers[0].signal.aborted).toBe(true)
    engine.servers = []
  })

  it('hands a WSL backlog import the stop signal, and aborts it', async () => {
    engine.wslSignals = []
    engine.servers = [{ name: 'gitlab', source: 'Ubuntu', config: { command: 'gitlab-mcp' } }]
    const pending = invoke('sprint:backfill', { forge: 'gitlab', runId: 'stop-wsl' })
    await vi.waitFor(() => expect(engine.wslSignals).toHaveLength(1))
    expect(engine.wslSignals[0]?.aborted).toBe(false)
    expect(await invoke('planner:cancel', 'stop-wsl')).toBe(true)
    expect(await pending).toMatchObject({ cancelled: true })
    expect(engine.wslSignals[0]?.aborted).toBe(true)
    engine.servers = []
  })
})

describe('which windows reach the Planner', () => {
  it('starts a model run, and saves a week or a sprint, for the main window only', async () => {
    engine.started = 0
    const sprint = { id: 's-guard', name: 'S', goal: '', startDate: '2026-12-07', endDate: '2026-12-18', status: 'active', items: [], createdAt: 1, updatedAt: 1 }
    for (const w of [windows.toast, windows.other]) {
      await expect(from(w).invoke('planner:assist', { mode: 'review', week: week('x') })).rejects.toThrow(REFUSED_MESSAGE)
      await expect(from(w).invoke('standup:generate', { date: '2026-12-08' })).rejects.toThrow(REFUSED_MESSAGE)
      await expect(from(w).invoke('sprint:backfill', { forge: 'gitlab' })).rejects.toThrow(REFUSED_MESSAGE)
      await expect(from(w).invoke('planner:save', week('from elsewhere'))).rejects.toThrow(REFUSED_MESSAGE)
      await expect(from(w).invoke('sprint:save', sprint)).rejects.toThrow(REFUSED_MESSAGE)
      await expect(from(w).invoke('sprint:delete', 's-guard')).rejects.toThrow(REFUSED_MESSAGE)
    }
    expect(engine.started).toBe(0)
    // Reading stays open: nothing changes by it.
    expect(await from(windows.other).invoke('sprint:list')).toBeTruthy()
    const read = (await invoke('planner:get', WEEK)) as { tasks: { title: string }[] }
    expect(read.tasks.map((t) => t.title)).not.toContain('from elsewhere')
  })
})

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
    /** What the fake engine answers each run with; null holds the run until it is stopped. */
    engine: { reply: null as string | null, started: 0 }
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
vi.mock('./mcp', () => ({ listMcpServers: () => [], mcpServersForProject: () => [] }))
vi.mock('./git', () => ({ getLog: async () => [], getRemoteUrl: async () => null }))
vi.mock('./wsl', () => ({ runWslOneShot: async () => ({}), wslClaudeConfinesRun: () => false }))

import { from, invoke, windows } from './test-support/ipc-harness'
import { REFUSED_MESSAGE } from './window-trust-pure'
import { loadConfig } from './config'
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

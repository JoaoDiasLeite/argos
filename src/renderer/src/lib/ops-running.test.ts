import { describe, it, expect } from 'vitest'
import type { OpsIntervention, OpsLiveIntervention } from '../types'
import { opsTerminalIdFor } from './ops-terminal'
import {
  isOpsTerminalId,
  markOpsEnded,
  markOpsRunning,
  reattachesLiveRun,
  restorableOps,
  restoreOpsOpen,
  restoreOpsRunning,
  summarizeOpsRunning
} from './ops-running'

describe('markOpsRunning', () => {
  it('adds an ops terminal', () => {
    expect([...markOpsRunning(new Set(), 'opsterm_abc')]).toEqual(['opsterm_abc'])
  })

  it('ignores a terminal that is not an ops one', () => {
    const none = new Set<string>()
    expect(markOpsRunning(none, 'chat-1')).toBe(none)
  })

  it('returns the same set when the id is already there', () => {
    const one = new Set(['opsterm_abc'])
    expect(markOpsRunning(one, 'opsterm_abc')).toBe(one)
  })

  it('does not mutate the set it was given', () => {
    const before = new Set(['opsterm_a'])
    markOpsRunning(before, 'opsterm_b')
    expect([...before]).toEqual(['opsterm_a'])
  })
})

describe('markOpsEnded', () => {
  it('removes a running terminal', () => {
    expect([...markOpsEnded(new Set(['opsterm_a', 'opsterm_b']), 'opsterm_a')]).toEqual(['opsterm_b'])
  })

  it('returns the same set for a terminal it never had, such as a chat exiting', () => {
    const one = new Set(['opsterm_a'])
    expect(markOpsEnded(one, 'chat-1')).toBe(one)
  })
})

describe('summarizeOpsRunning', () => {
  const running = new Set(['opsterm_a'])

  it('counts the running interventions', () => {
    expect(summarizeOpsRunning(running, [])).toEqual({ count: 1, needsYou: false })
    expect(summarizeOpsRunning(new Set(), [])).toEqual({ count: 0, needsYou: false })
  })

  it('needs you when an ops approval waits on a running intervention', () => {
    expect(summarizeOpsRunning(running, [{ appSessionId: 'opsterm_a', ops: {} }]).needsYou).toBe(true)
  })

  it('does not need you for a chat approval, or an ops one from a terminal that is not running', () => {
    expect(summarizeOpsRunning(running, [{ appSessionId: 'chat-1' }]).needsYou).toBe(false)
    expect(summarizeOpsRunning(running, [{ appSessionId: 'opsterm_gone', ops: {} }]).needsYou).toBe(false)
  })
})

describe('isOpsTerminalId', () => {
  it('matches only the ops prefix', () => {
    expect(isOpsTerminalId('opsterm_x1')).toBe(true)
    expect(isOpsTerminalId('chat-opsterm_x1')).toBe(false)
  })
})

describe('restoring the interventions after a reload', () => {
  const iv = (task: string): OpsIntervention => ({ runbookPath: '/runbooks/web', scope: { kind: 'host', hostId: 'h1' }, task })
  const live = (i: OpsIntervention, runId = 'r'): OpsLiveIntervention => ({ terminalId: opsTerminalIdFor(i), runId, intervention: i })
  const a = iv('restart nginx')
  const b = iv('check disk')

  it('reopens every intervention main still runs, as running', () => {
    const r = restorableOps([live(a), live(b)], new Set())
    expect(restoreOpsOpen([], r)).toEqual([a, b])
    expect([...restoreOpsRunning(new Set(), r)]).toEqual([opsTerminalIdFor(a), opsTerminalIdFor(b)])
  })

  it('keeps one already open as it is, and does not add it twice', () => {
    const open = [a]
    const r = restorableOps([live({ ...a, relatedRunIds: ['run_1'] }), live(b)], new Set())
    const next = restoreOpsOpen(open, r)
    expect(next).toEqual([a, b])
    expect(next[0]).toBe(a)
    expect(restoreOpsOpen([a, b], r)).toEqual([a, b])
  })

  it('hands back the same array and set when there is nothing to add', () => {
    const open = [a]
    const running = new Set([opsTerminalIdFor(a)])
    const r = restorableOps([live(a)], new Set())
    expect(restoreOpsOpen(open, r)).toBe(open)
    expect(restoreOpsRunning(running, r)).toBe(running)
  })

  it('does not reopen one whose end was heard after the list was asked for', () => {
    const r = restorableOps([live(a), live(b)], new Set([opsTerminalIdFor(a)]))
    expect(r.map((l) => l.intervention)).toEqual([b])
  })

  it('leaves out one whose intervention no longer names its terminal', () => {
    // Main trims the task: the workspace would compute another terminal for it.
    const asked = iv('  restart nginx  ')
    const stored = { terminalId: opsTerminalIdFor(asked), runId: 'r', intervention: { ...asked, task: 'restart nginx' } }
    expect(restorableOps([stored], new Set())).toEqual([])
  })

  it('leaves out a terminal that is not an ops one', () => {
    expect(restorableOps([{ terminalId: 'chat-1', runId: 'r', intervention: a }], new Set())).toEqual([])
  })
})

describe('reattachesLiveRun', () => {
  const live = { runId: 'r1' }
  it('reattaches when main hands back the same run', () => {
    expect(reattachesLiveRun(live, { ok: true, runId: 'r1' })).toBe(true)
  })
  it('does not when main opened another run', () => {
    expect(reattachesLiveRun(live, { ok: true, runId: 'r2' })).toBe(false)
  })
  it('does not when main refused', () => {
    expect(reattachesLiveRun(live, { ok: false })).toBe(false)
  })
  it('does not when main runs nothing on that terminal', () => {
    expect(reattachesLiveRun(undefined, { ok: true, runId: 'r1' })).toBe(false)
  })
})

import { describe, it, expect } from 'vitest'
import { orbFocus, orbView, pendingForOrb, speakMs, type OrbEventLine } from './assistant-orb-pure'

const T0 = Date.parse('2026-11-27T10:00:00Z')
const at = (s: number): string => new Date(T0 + s * 1000).toISOString()
const line = (s: number, event: Record<string, unknown> & { kind: string }): OrbEventLine => ({
  line: { at: at(s), event: { runId: 'r1', ...event } }
})

const decided = (s: number, callId: string, extra: Record<string, unknown> = {}) =>
  line(s, { kind: 'call.decided', callId, host: 'vm-testes', argv: ['systemctl', 'status', 'sidekiq'], ...extra })

describe('orbView', () => {
  it('rests when nothing runs, whatever the events say', () => {
    const events = [line(0, { kind: 'run.start' }), decided(1, 'c1'), line(2, { kind: 'call.started', callId: 'c1' })]
    expect(orbView({ running: false, working: false, waiting: null, events, now: T0 })).toEqual({ state: 'idle', caption: { kind: 'none' } })
  })

  it('says how the last run ended, with its summary', () => {
    const events = [
      line(0, { kind: 'run.start' }),
      line(1, { kind: 'note', note: { kind: 'finding', text: 'disk at 40%' } }),
      line(2, { kind: 'note', note: { kind: 'summary', text: 'Tudo normal.' } }),
      line(3, { kind: 'run.end', ok: true })
    ]
    expect(orbView({ running: false, working: false, waiting: null, events, now: T0 })).toEqual({
      state: 'idle',
      caption: { kind: 'ended', outcome: 'ok', text: 'Tudo normal.' }
    })
  })

  it('tells a failed run from a stopped one', () => {
    const ended = (extra: Record<string, unknown>) =>
      orbView({ running: false, working: false, waiting: null, events: [line(0, { kind: 'run.end', ...extra })], now: T0 }).caption
    expect(ended({ ok: false, error: 'boom' })).toEqual({ kind: 'ended', outcome: 'failed', text: undefined })
    expect(ended({ ok: false, aborted: true })).toEqual({ kind: 'ended', outcome: 'stopped', text: undefined })
  })

  it('claims nothing about a run that logged no end, nor about an earlier one', () => {
    const events = [
      line(0, { kind: 'run.start', runId: 'r0' }),
      line(1, { kind: 'run.end', runId: 'r0', ok: true }),
      line(5, { kind: 'run.start', runId: 'r1' })
    ]
    expect(orbView({ running: false, working: false, waiting: null, events, now: T0 }).caption).toEqual({ kind: 'none' })
  })

  it('listens while the run waits on the operator', () => {
    const v = orbView({ running: true, working: true, waiting: { text: 'systemctl restart sidekiq', host: 'vm-testes' }, events: [], now: T0 })
    expect(v).toEqual({ state: 'listen', caption: { kind: 'waiting', text: 'systemctl restart sidekiq', host: 'vm-testes' } })
  })

  it('listens with no text for a plan prompt', () => {
    expect(orbView({ running: true, working: true, waiting: {}, events: [], now: T0 }).caption).toEqual({ kind: 'waiting', text: undefined, host: undefined })
  })

  it('thinks with no caption text before the model says anything', () => {
    const v = orbView({ running: true, working: true, waiting: null, events: [line(0, { kind: 'run.start' })], now: T0 })
    expect(v).toEqual({ state: 'think', caption: { kind: 'thinking' } })
  })

  it('shows the call in flight, by argv, with its host', () => {
    const events = [line(0, { kind: 'run.start' }), decided(1, 'c1'), line(2, { kind: 'call.started', callId: 'c1' })]
    expect(orbView({ running: true, working: true, waiting: null, events, now: T0 + 3000 })).toEqual({
      state: 'think',
      caption: { kind: 'call', text: 'systemctl status sidekiq', host: 'vm-testes' }
    })
  })

  it("prefers a rule's title over the argv", () => {
    const events = [decided(1, 'c1', { title: 'Estado do Sidekiq' }), line(2, { kind: 'call.started', callId: 'c1' })]
    expect(orbView({ running: true, working: true, waiting: null, events, now: T0 }).caption).toMatchObject({ text: 'Estado do Sidekiq' })
  })

  it('drops a call once it finished', () => {
    const events = [
      decided(1, 'c1'),
      line(2, { kind: 'call.started', callId: 'c1' }),
      line(3, { kind: 'call.finished', callId: 'c1' })
    ]
    expect(orbView({ running: true, working: true, waiting: null, events, now: T0 + 4000 }).caption).toEqual({ kind: 'thinking' })
  })

  it('speaks a fresh note, then keeps it quiet once read', () => {
    const text = 'Tudo normal. O disco tem espaço e os serviços estão ativos.'
    const events = [line(0, { kind: 'run.start' }), line(10, { kind: 'note', note: { kind: 'summary', text } })]
    const fresh = orbView({ running: true, working: true, waiting: null, events, now: T0 + 11_000 })
    expect(fresh).toEqual({ state: 'speak', caption: { kind: 'note', text, fresh: true } })
    const later = orbView({ running: true, working: true, waiting: null, events, now: T0 + 10_000 + speakMs(text) + 1 })
    expect(later).toEqual({ state: 'think', caption: { kind: 'note', text, fresh: false } })
  })

  it('is ready, not thinking, while the CLI sits at its prompt', () => {
    const start = [line(0, { kind: 'run.start' })]
    expect(orbView({ running: true, working: false, waiting: null, events: start, now: T0 })).toEqual({
      state: 'idle',
      caption: { kind: 'ready', text: undefined }
    })
    const text = 'Servidor saudável.'
    const events = [...start, line(10, { kind: 'note', note: { kind: 'summary', text } })]
    // The summary lands as the turn ends: still spoken, then kept while it waits.
    expect(orbView({ running: true, working: false, waiting: null, events, now: T0 + 11_000 }).state).toBe('speak')
    expect(orbView({ running: true, working: false, waiting: null, events, now: T0 + 60_000 })).toEqual({
      state: 'idle',
      caption: { kind: 'ready', text }
    })
  })

  it('marks a command asked of the operator as an ask, not an approval', () => {
    const v = orbView({ running: true, working: true, waiting: { text: 'sudo dmesg', host: 'vm', ask: true }, events: [], now: T0 })
    expect(v.caption).toEqual({ kind: 'waiting', text: 'sudo dmesg', host: 'vm', ask: true })
  })

  it('reads only the latest run', () => {
    const events = [
      line(0, { kind: 'run.start', runId: 'r0' }),
      line(1, { kind: 'note', runId: 'r0', note: { kind: 'summary', text: 'old' } }),
      line(5, { kind: 'run.start', runId: 'r1' })
    ]
    expect(orbView({ running: true, working: true, waiting: null, events, now: T0 + 6000 }).caption).toEqual({ kind: 'thinking' })
  })

  it('ignores a note with no text', () => {
    const events = [line(1, { kind: 'note', note: { kind: 'finding', text: '  ' } })]
    expect(orbView({ running: true, working: true, waiting: null, events, now: T0 }).caption).toEqual({ kind: 'thinking' })
  })
})

describe('speakMs', () => {
  it('grows with the text and stops at 12 s', () => {
    expect(speakMs('')).toBe(2500)
    expect(speakMs('x'.repeat(10))).toBe(2950)
    expect(speakMs('x'.repeat(1000))).toBe(12_000)
  })
})

describe('pendingForOrb', () => {
  const approval = (tool: string, extra: Record<string, unknown> = {}) => ({
    appSessionId: 'a',
    ops: { tool, hostName: 'vm-testes', ...extra }
  })

  it('is null with nothing followed or nothing pending', () => {
    expect(pendingForOrb(null, [approval('run')], [])).toBeNull()
    expect(pendingForOrb('a', [], [])).toBeNull()
  })
  it("names a call's command and host", () => {
    expect(pendingForOrb('a', [approval('run', { argv: ['systemctl', 'restart', 'sidekiq'] })], [])).toEqual({
      text: 'systemctl restart sidekiq',
      host: 'vm-testes'
    })
  })
  it('has no text for a plan', () => {
    expect(pendingForOrb('a', [approval('plan')], [])).toEqual({})
  })
  it('names the host on its first touch', () => {
    expect(pendingForOrb('a', [approval('host')], [])).toEqual({ text: 'vm-testes' })
  })
  it("ignores another intervention's and non-ops approvals", () => {
    expect(pendingForOrb('a', [{ appSessionId: 'b', ops: approval('run').ops }, { appSessionId: 'a' }], [])).toBeNull()
  })
  it('falls back to a command asked of the operator', () => {
    expect(pendingForOrb('a', [], [{ appSessionId: 'a', cmd: 'df -h', hostName: 'db1' }])).toEqual({ text: 'df -h', host: 'db1', ask: true })
  })
})

describe('orbFocus', () => {
  it('follows the one waiting on the operator', () => {
    expect(orbFocus(['a', 'b', 'c'], new Set(['b']))).toBe('b')
  })
  it('else the most recently started', () => {
    expect(orbFocus(['a', 'b'], new Set())).toBe('b')
  })
  it('is null when nothing runs', () => {
    expect(orbFocus([], new Set(['x']))).toBeNull()
  })
})

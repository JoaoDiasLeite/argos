import { describe, it, expect } from 'vitest'
import { answerHoldMs, orbFocus, orbView, pendingForOrb, speakMs, withNotice, withTalk, type OrbEventLine, type OrbView, type TalkState } from './assistant-orb-pure'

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

  it('says it finished with things left when the run left actions or requests unanswered', () => {
    const view = (extra: OrbEventLine[]) =>
      orbView({
        running: false,
        working: false,
        waiting: null,
        events: [line(0, { kind: 'run.start' }), ...extra, line(9, { kind: 'run.end', ok: true })],
        now: T0
      }).caption
    const action = line(1, { kind: 'note', note: { kind: 'action', text: 'restart nginx' } })
    expect(view([action])).toEqual({ kind: 'ended', outcome: 'followUps', text: undefined })
    const asked = line(2, { kind: 'operator.asked', askId: 'a1' })
    expect(view([asked])).toMatchObject({ outcome: 'followUps' })
    expect(view([asked, line(3, { kind: 'operator.answered', askId: 'a1', output: 'ok' })])).toMatchObject({ outcome: 'ok' })
    expect(view([asked, line(3, { kind: 'operator.answered', askId: 'a1', declined: true })])).toMatchObject({ outcome: 'followUps' })
    // A stopped run never is.
    const stopped = orbView({ running: false, working: false, waiting: null, events: [line(0, { kind: 'run.start' }), action, line(9, { kind: 'run.end', ok: false, aborted: true })], now: T0 })
    expect(stopped.caption).toMatchObject({ outcome: 'stopped' })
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
      caption: { kind: 'ready', text: undefined },
      ready: true
    })
    const text = 'Servidor saudável.'
    const events = [...start, line(10, { kind: 'note', note: { kind: 'summary', text } })]
    // The summary lands as the turn ends: still spoken, then kept while it waits.
    expect(orbView({ running: true, working: false, waiting: null, events, now: T0 + 11_000 }).state).toBe('speak')
    expect(orbView({ running: true, working: false, waiting: null, events, now: T0 + 60_000 })).toEqual({
      state: 'idle',
      caption: { kind: 'ready', text },
      ready: true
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

describe('withTalk', () => {
  const resting: OrbView = { state: 'idle', caption: { kind: 'none' } }
  const working: OrbView = { state: 'think', caption: { kind: 'call', text: 'df -h', host: 'vm' } }
  const waiting: OrbView = { state: 'listen', caption: { kind: 'waiting', text: 'systemctl restart x', host: 'vm' } }
  const talk = (over: Partial<TalkState>): TalkState => ({ phase: 'idle', text: '', at: T0, ...over })

  it('leaves the orb alone with no conversation', () => {
    expect(withTalk(working, talk({}), T0)).toBe(working)
  })

  it('thinks while the question is out, then speaks the answer as it streams', () => {
    expect(withTalk(resting, talk({ phase: 'asking' }), T0)).toEqual({ state: 'think', caption: { kind: 'asking' } })
    expect(withTalk(working, talk({ phase: 'answering', text: 'Tudo' }), T0)).toEqual({
      state: 'speak',
      caption: { kind: 'answer', text: 'Tudo', streaming: true }
    })
  })

  it('says what it is looking up', () => {
    expect(withTalk(resting, talk({ phase: 'asking', lookup: 'week_plan' }), T0)).toEqual({
      state: 'think',
      caption: { kind: 'asking', lookup: 'week_plan' }
    })
  })

  it('never hides "waiting for you": the state stays, the caption is the conversation', () => {
    expect(withTalk(waiting, talk({ phase: 'asking' }), T0).state).toBe('listen')
    expect(withTalk(waiting, talk({ phase: 'answering', text: 'x' }), T0).state).toBe('listen')
  })

  it('speaks a finished answer, holds it a while, then gives the caption back to a busy orb', () => {
    const done = talk({ phase: 'done', text: 'Nada a correr.' })
    const answer = { kind: 'answer', text: 'Nada a correr.', streaming: false }
    // The whole answer can land at once (an engine that does not stream): still spoken.
    expect(withTalk(working, done, T0 + 1000)).toEqual({ state: 'speak', caption: answer })
    expect(withTalk(waiting, done, T0 + 1000).state).toBe('listen')
    expect(withTalk(working, done, T0 + speakMs(done.text) + 1)).toEqual({ state: 'think', caption: answer })
    expect(withTalk(working, done, T0 + answerHoldMs(done.text) + 1)).toBe(working)
  })

  it('keeps a finished answer for as long as the orb has nothing to say', () => {
    const done = talk({ phase: 'done', text: 'Nada a correr.' })
    const later = T0 + 3_600_000
    expect(withTalk(resting, done, later).caption).toMatchObject({ kind: 'answer' })
    expect(withTalk({ state: 'idle', caption: { kind: 'ready' } }, done, later).caption).toMatchObject({ kind: 'answer' })
    const said: OrbView = { state: 'idle', caption: { kind: 'ready', text: 'Servidor saudável.' } }
    expect(withTalk(said, done, later)).toBe(said)
  })

  it('gives the caption back at once to a note being spoken or a prompt waiting', () => {
    const done = talk({ phase: 'done', text: 'Nada a correr.' })
    const past = T0 + speakMs(done.text) + 1
    const speaking: OrbView = { state: 'speak', caption: { kind: 'note', text: 'Servidor saudável.', fresh: true } }
    expect(withTalk(speaking, done, past)).toBe(speaking)
    expect(withTalk(waiting, done, past)).toBe(waiting)
  })

  it('keeps "ready" under an answer, so an open intervention is not called resting', () => {
    const ready: OrbView = { state: 'idle', caption: { kind: 'ready' }, ready: true }
    const done = talk({ phase: 'done', text: 'Há uma intervenção em curso.' })
    expect(withTalk(ready, done, T0 + 60_000)).toEqual({
      state: 'idle',
      caption: { kind: 'answer', text: done.text, streaming: false },
      ready: true
    })
  })

  it('shows an error briefly', () => {
    const err = talk({ phase: 'error', error: 'timeout' })
    expect(withTalk(resting, err, T0 + 1000).caption).toEqual({ kind: 'talk-error', reason: 'timeout' })
    expect(withTalk(resting, err, T0 + 16_000)).toBe(resting)
  })
})

describe('withNotice', () => {
  const idle: OrbView = { state: 'idle', caption: { kind: 'none' } }
  const quiet: TalkState = { phase: 'idle', text: '', at: 0 }
  const said = { text: 'The chat Deploy has finished.', at: T0 }

  it('says a notice while it is fresh, then gives the view back', () => {
    expect(withNotice(idle, quiet, said, T0 + 100)).toEqual({ state: 'speak', caption: { kind: 'notice', text: said.text } })
    expect(withNotice(idle, quiet, said, T0 + speakMs(said.text))).toBe(idle)
    expect(withNotice(idle, quiet, null, T0)).toBe(idle)
    expect(withNotice(idle, quiet, { text: '', at: T0 }, T0)).toBe(idle)
  })

  it('never hides "waiting for you", and keeps "ready"', () => {
    const waiting: OrbView = { state: 'listen', caption: { kind: 'waiting', text: 'df -h' } }
    expect(withNotice(waiting, quiet, said, T0 + 100).state).toBe('listen')
    const ready: OrbView = { state: 'idle', caption: { kind: 'ready' }, ready: true }
    expect(withNotice(ready, quiet, said, T0 + 100).ready).toBe(true)
  })

  it('waits behind a question in flight, and takes over a finished answer', () => {
    const asking: OrbView = { state: 'think', caption: { kind: 'asking' } }
    expect(withNotice(asking, { phase: 'asking', text: '', at: T0 }, said, T0 + 100)).toBe(asking)
    const answering: OrbView = { state: 'speak', caption: { kind: 'answer', text: 'Two', streaming: true } }
    expect(withNotice(answering, { phase: 'answering', text: 'Two', at: T0 }, said, T0 + 100)).toBe(answering)
    const done: OrbView = { state: 'speak', caption: { kind: 'answer', text: 'Two chats.', streaming: false } }
    expect(withNotice(done, { phase: 'done', text: 'Two chats.', at: T0 }, said, T0 + 100).caption.kind).toBe('notice')
  })
})

import { describe, it, expect } from 'vitest'
import {
  IDLE,
  MIN_HOLD_MS,
  SEND_DELAY_MS,
  canPress,
  countdownLeft,
  isTalkKey,
  joinDraft,
  noticeKey,
  voicePhaseOf,
  voiceStep,
  type VoiceEvent,
  type VoiceState
} from './assistant-voice-pure'

const run = (s: VoiceState, ...events: VoiceEvent[]): VoiceState => events.reduce((acc, e) => voiceStep(acc, e).state, s)

describe('hold, release, transcribe', () => {
  it('goes press, open, release, result into a countdown', () => {
    let s = run(IDLE, { type: 'press', now: 0 })
    expect(s.kind).toBe('starting')
    s = run(s, { type: 'opened', now: 100 })
    expect(s.kind).toBe('recording')
    s = run(s, { type: 'release', now: 100 + 2000 })
    expect(s.kind).toBe('transcribing')
    s = run(s, { type: 'result', now: 5000, text: 'which servers are down' })
    expect(s).toEqual({ kind: 'countdown', at: 5000 })
  })

  it('drops a tap without transcribing', () => {
    const s = run(IDLE, { type: 'press', now: 0 }, { type: 'opened', now: 10 }, { type: 'release', now: 10 + MIN_HOLD_MS - 1 })
    expect(s).toEqual(IDLE)
  })

  it('drops a release while the microphone is still opening', () => {
    expect(run(IDLE, { type: 'press', now: 0 }, { type: 'release', now: 900 })).toEqual(IDLE)
  })

  it('says so when nothing was heard', () => {
    const s = run(IDLE, { type: 'press', now: 0 }, { type: 'opened', now: 1 }, { type: 'release', now: 3000 }, { type: 'result', now: 4000, text: '  ' })
    expect(s).toEqual({ kind: 'idle', notice: 'none' })
  })

  it('ignores a second press while recording or transcribing', () => {
    const rec = run(IDLE, { type: 'press', now: 0 }, { type: 'opened', now: 1 })
    expect(run(rec, { type: 'press', now: 5 })).toEqual(rec)
    const tr = run(rec, { type: 'release', now: 2000 })
    expect(canPress(tr)).toBe(false)
    expect(run(tr, { type: 'press', now: 2001 })).toEqual(tr)
  })

  it('ignores a result that arrives after a cancel', () => {
    const s = run(IDLE, { type: 'press', now: 0 }, { type: 'opened', now: 1 }, { type: 'release', now: 2000 }, { type: 'cancel' }, { type: 'result', now: 3000, text: 'late' })
    expect(s).toEqual(IDLE)
  })

  it('records a failure as a notice, and a dismiss clears it', () => {
    let s = run(IDLE, { type: 'press', now: 0 }, { type: 'failed', notice: 'denied' })
    expect(s).toEqual({ kind: 'idle', notice: 'denied' })
    s = run(s, { type: 'dismiss' })
    expect(s).toEqual(IDLE)
  })

  it('a new press clears a notice', () => {
    expect(run({ kind: 'idle', notice: 'none' }, { type: 'press', now: 0 }).kind).toBe('starting')
  })
})

describe('the cancel window', () => {
  const counting: VoiceState = { kind: 'countdown', at: 1000 }

  it('sends only once the delay has passed', () => {
    expect(voiceStep(counting, { type: 'tick', now: 1000 + SEND_DELAY_MS - 1 })).toEqual({ state: counting })
    expect(voiceStep(counting, { type: 'tick', now: 1000 + SEND_DELAY_MS })).toEqual({ state: IDLE, send: true })
  })

  it('sends once: a tick after it does nothing', () => {
    const after = voiceStep(counting, { type: 'tick', now: 1000 + SEND_DELAY_MS }).state
    expect(voiceStep(after, { type: 'tick', now: 99999 })).toEqual({ state: IDLE })
  })

  it('Escape (cancel) and typing (edit) end it unsent', () => {
    expect(voiceStep(counting, { type: 'cancel' })).toEqual({ state: IDLE })
    expect(voiceStep(counting, { type: 'edit' })).toEqual({ state: IDLE })
    expect(voiceStep({ kind: 'recording', at: 0 }, { type: 'edit' }).state.kind).toBe('recording')
  })

  it('talking again cancels the send and records', () => {
    expect(voiceStep(counting, { type: 'press', now: 1200 })).toEqual({ state: { kind: 'starting', at: 1200 } })
  })

  it('counts down', () => {
    expect(countdownLeft(counting, 1000)).toBe(SEND_DELAY_MS)
    expect(countdownLeft(counting, 1000 + SEND_DELAY_MS + 500)).toBe(0)
    expect(countdownLeft(IDLE, 0)).toBe(0)
  })
})

describe('what a step can do', () => {
  const states: VoiceState[] = [
    IDLE,
    { kind: 'idle', notice: 'none' },
    { kind: 'starting', at: 0 },
    { kind: 'recording', at: 0 },
    { kind: 'transcribing' },
    { kind: 'countdown', at: 0 }
  ]
  const events: VoiceEvent[] = [
    { type: 'press', now: 9_999 },
    { type: 'opened', now: 9_999 },
    { type: 'release', now: 9_999 },
    { type: 'failed', notice: 'micFailed' },
    { type: 'result', now: 9_999, text: 'yes, confirm the card' },
    { type: 'cancel' },
    { type: 'edit' },
    { type: 'tick', now: 9_999 },
    { type: 'dismiss' }
  ]

  it('has no outcome but a state and, from a tick that ends the countdown, a send of the line', () => {
    for (const s of states) {
      for (const e of events) {
        const step = voiceStep(s, e)
        expect(Object.keys(step).every((k) => k === 'state' || k === 'send')).toBe(true)
        if (step.send) {
          expect(e.type).toBe('tick')
          expect(s.kind).toBe('countdown')
        }
      }
    }
  })

  it('never carries the transcript in the state (nothing to map to a card button)', () => {
    for (const s of states) {
      for (const e of events) expect(JSON.stringify(voiceStep(s, e))).not.toContain('confirm the card')
    }
  })

  it('cancel always lands on idle, the phase main hears', () => {
    for (const s of states) {
      const after = voiceStep(s, { type: 'cancel' }).state
      expect(after.kind).toBe('idle')
      expect(voicePhaseOf(after)).toBe('idle')
    }
  })

  it('maps states to the phase sent to main', () => {
    expect(voicePhaseOf({ kind: 'starting', at: 0 })).toBe('recording')
    expect(voicePhaseOf({ kind: 'recording', at: 0 })).toBe('recording')
    expect(voicePhaseOf({ kind: 'transcribing' })).toBe('transcribing')
    expect(voicePhaseOf({ kind: 'countdown', at: 0 })).toBe('idle')
  })
})

describe('keys and text', () => {
  const key = (o: Partial<Record<'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey', boolean>> & { code?: string }) => ({
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    shiftKey: false,
    code: 'Space',
    ...o
  })
  it('takes Ctrl+Space only', () => {
    expect(isTalkKey(key({ ctrlKey: true }))).toBe(true)
    expect(isTalkKey(key({}))).toBe(false)
    expect(isTalkKey(key({ ctrlKey: true, shiftKey: true }))).toBe(false)
    expect(isTalkKey(key({ ctrlKey: true, altKey: true }))).toBe(false)
    expect(isTalkKey(key({ ctrlKey: true, code: 'KeyA' }))).toBe(false)
  })
  it('appends to what is in the line', () => {
    expect(joinDraft('', ' hello ')).toBe('hello')
    expect(joinDraft('and ', 'hello')).toBe('and hello')
  })
  it('names the companion strings, with each OS its own wording', () => {
    expect(noticeKey('denied', 'win32')).toBe('companion.voice.denied')
    expect(noticeKey('denied', 'darwin')).toBe('companion.voice.deniedMac')
    expect(noticeKey('none', 'darwin')).toBe('app.assistant.voice.none')
  })
  it('never points a Linux user at Windows settings', () => {
    expect(noticeKey('denied', 'linux')).toBe('companion.voice.deniedOther')
    expect(noticeKey('noDevice', 'linux')).toBe('companion.voice.noDeviceOther')
    expect(noticeKey('micFailed', 'linux')).toBe('companion.voice.micFailedOther')
    expect(noticeKey('micFailed', 'win32')).toBe('companion.voice.micFailed')
  })
})
